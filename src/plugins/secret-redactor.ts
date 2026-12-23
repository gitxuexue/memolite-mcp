/**
 * Deterministic, local secret hygiene for all user-authored memory fields.
 * Heuristics are intentionally conservative; this is not a credential scanner
 * or a guarantee that all possible secrets are recognized.
 */
export type RedactionPolicy = "redact" | "reject";

/** Explicitly supplied exact synthetic literals for assignment-heuristic false positives.
 * Never bypasses private spans, recognizable credential patterns or credential fields.
 */
export interface RedactionOptions {
	allowlist?: readonly string[];
}

function validateAllowlist(options: RedactionOptions): ReadonlySet<string> {
	const values = options.allowlist ?? [];
	if (
		!Array.isArray(values) ||
		values.length > 32 ||
		values.some(
			(value) =>
				typeof value !== "string" ||
				!/^(?:fixture|example|test_placeholder)_[A-Za-z0-9][A-Za-z0-9_-]{1,48}$/.test(value) ||
				/(?:gh[pousr]_|github_pat_|sk-|AKIA|ASIA|xox[baprs]-|eyJ)/i.test(value),
		)
	) {
		throw new Error(
			"Redaction allowlist permits at most 32 exact, synthetic placeholder literals.",
		);
	}
	return new Set(values);
}

export interface RedactionWarning {
	readonly code: "SECRET_REDACTED";
	/** Structural path only, never a copy of a supplied field value. */
	readonly path: string;
	readonly type: string;
	readonly count: number;
}

export interface RedactionResult<T> {
	value: T;
	warnings: RedactionWarning[];
}

export class SecretRedactionError extends Error {
	readonly code = "SECRET_DETECTED";
	constructor(readonly warnings: readonly RedactionWarning[]) {
		super("Memory contains probable credentials or explicitly private content.");
		this.name = "SecretRedactionError";
	}
}

const makeReplacement = (type: string): string => `[REDACTED:${type}]`;
const sensitiveKey =
	/^(?:api[_-]?key|token|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|authorization|password|passwd|secret|client[_-]?secret|private[_-]?key|aws[_-]?secret[_-]?access[_-]?key|database[_-]?password)$/i;
const safePathSegment =
	/^(?:content|title|category|scope|namespace|tags|source_ref|file_path|git_commit|metadata|session_id|summary|query|agent_name|workspace|confidence|valid_from|valid_until|id|importance|expected_revision)$/;

/** Strip nested private spans, including an unclosed opening marker. */
function stripPrivateBlocks(text: string, onMatch: () => void): string {
	const markers = /<\/?private\b(?:\s[^<>]*)?>/gi;
	let result = "";
	let start = 0;
	let depth = 0;
	for (const match of text.matchAll(markers)) {
		const offset = match.index;
		const isClosing = /^<\//.test(match[0]);
		if (!isClosing) {
			if (depth === 0) result += text.slice(start, offset);
			depth++;
		} else if (depth > 0) {
			depth--;
			if (depth === 0) {
				result += makeReplacement("PRIVATE");
				onMatch();
				start = offset + match[0].length;
			}
		}
	}
	if (depth > 0) {
		result += makeReplacement("PRIVATE");
		onMatch();
	} else {
		result += text.slice(start);
	}
	return result;
}

const namedPatterns: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
	[
		"PEM_PRIVATE_KEY",
		/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
	],
	[
		"GITHUB_TOKEN",
		/\b(?:ghs_\d+_eyJ[A-Za-z0-9_-]{6,2048}\.[A-Za-z0-9_-]{6,8192}\.[A-Za-z0-9_-]{6,4096}|gh[pousr]_[A-Za-z0-9_.-]{16,512}|github_pat_[A-Za-z0-9_]{20,512})(?=$|[^A-Za-z0-9_.-])/g,
	],
	["OPENAI_KEY", /\bsk-(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{16,512}(?=$|[^A-Za-z0-9_-])/g],
	["AWS_ACCESS_KEY", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
	["SLACK_TOKEN", /\bxox[baprs]-[A-Za-z0-9-]{10,256}\b/g],
	[
		"JWT",
		/\beyJ[A-Za-z0-9_-]{6,2048}\.[A-Za-z0-9_-]{6,8192}\.[A-Za-z0-9_-]{6,4096}(?=$|[^A-Za-z0-9_-])/g,
	],
	["BEARER_TOKEN", /\bBearer\s+[A-Za-z0-9._~+/-]{12,4096}={0,2}(?=$|[^A-Za-z0-9._~+/-])/gi],
	// Only redact URI passwords, preserving the scheme and hostname. Usernames are not secrets by default.
	["URI_PASSWORD", /(?<=\b[A-Za-z][A-Za-z0-9+.-]{1,24}:\/\/[^\s/@:]{1,256}:)[^\s/@]{1,1024}(?=@)/g],
];

// Shannon entropy in bits per character. Used only on assignments to credential-like names,
// never on arbitrary strings (Git hashes, UUIDs and serialized data are common legitimate data).
function entropy(text: string): number {
	const counts = new Map<string, number>();
	for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
	let total = 0;
	for (const count of counts.values()) {
		const probability = count / text.length;
		total -= probability * Math.log2(probability);
	}
	return total;
}

const assignment =
	/(\b(?:api[_-]?key|token|access[_-]?token|refresh[_-]?token|secret(?:[_-]?key)?|client[_-]?secret|password|passwd|aws[_-]?secret[_-]?access[_-]?key)\b\s*[:=]\s*["']?)([A-Za-z0-9+/_~.=-]{8,512})(?=$|[^A-Za-z0-9+/_~.=-])/gi;

function isProbableAssignedSecret(value: string, prefix: string): boolean {
	// Do not redact conventional placeholders or variable names. Password-like literals
	// with punctuation/digits are sensitive even if a short string has modest entropy.
	if (
		/^(?:changeme|example|placeholder|your[_-]?(?:api[_-]?key|token|password)|redacted|undefined|null|<[^>]*>)$/i.test(
			value,
		)
	)
		return false;
	if (/^(?:\$?\{?[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\}?)$/.test(value)) return false;
	return (
		(value.length >= 16 && entropy(value) >= 3.2) ||
		(/password|passwd/i.test(prefix) && /[0-9+/_~.=-]/.test(value))
	);
}

export function redactText(
	text: string,
	path = "$",
	policy: RedactionPolicy = "redact",
	options: RedactionOptions = {},
): RedactionResult<string> {
	const allowlist = validateAllowlist(options);
	const findings = new Map<string, number>();
	const note = (type: string): void => {
		findings.set(type, (findings.get(type) ?? 0) + 1);
	};
	let value = stripPrivateBlocks(text, () => note("PRIVATE"));
	// Anthropic is distinguished before the general sk- matcher.
	value = value.replace(/\bsk-ant-[A-Za-z0-9_-]{16,512}(?=$|[^A-Za-z0-9_-])/g, () => {
		note("ANTHROPIC_KEY");
		return makeReplacement("ANTHROPIC_KEY");
	});
	for (const [type, pattern] of namedPatterns) {
		value = value.replace(pattern, () => {
			note(type);
			return makeReplacement(type);
		});
	}
	value = value.replace(assignment, (match, prefix: string, candidate: string) => {
		if (!isProbableAssignedSecret(candidate, prefix)) return match;
		// Never allow even a synthetic fixture literal in a password assignment.
		if (allowlist.has(candidate) && !/password|passwd/i.test(prefix)) return match;
		note("CREDENTIAL_ASSIGNMENT");
		return prefix + makeReplacement("CREDENTIAL_ASSIGNMENT");
	});
	const warnings: RedactionWarning[] = [...findings].map(([type, count]) => ({
		code: "SECRET_REDACTED",
		type,
		path,
		count,
	}));
	if (policy === "reject" && warnings.length) throw new SecretRedactionError(warnings);
	return { value, warnings };
}

/**
 * Clone an acyclic JSON-like payload, recursively redacting every string before
 * schema parsing, hashing, embedding or persistence. Never call object getters.
 */
export function redactInput<T>(
	input: T,
	policy: RedactionPolicy = "redact",
	options: RedactionOptions = {},
): RedactionResult<T> {
	validateAllowlist(options);
	const warnings: RedactionWarning[] = [];
	const visited = new WeakSet<object>();
	let nodes = 0;

	function walk(value: unknown, path: string, depth: number): unknown {
		if (++nodes > 10000 || depth > 30) throw new Error("Memory payload exceeds structural limit.");
		if (typeof value === "string") {
			if (value.length > 1_000_000) throw new Error("Memory text exceeds safety limit.");
			const redacted = redactText(value, path, "redact", options);
			warnings.push(...redacted.warnings);
			return redacted.value;
		}
		if (value === null || typeof value !== "object") return value;
		if (visited.has(value)) throw new Error("Memory payload cannot contain cycles.");
		visited.add(value);
		try {
			if (Array.isArray(value)) {
				if (value.length > 10000) throw new Error("Memory array exceeds structural limit.");
				const output: unknown[] = [];
				for (let index = 0; index < value.length; index++) {
					const item = Object.getOwnPropertyDescriptor(value, String(index));
					if (item && !("value" in item))
						throw new Error("Memory payload cannot contain accessors.");
					output.push(walk(item?.value ?? null, `${path}[${index}]`, depth + 1));
				}
				return output;
			}
			const prototype = Object.getPrototypeOf(value);
			if (prototype !== null && prototype !== Object.prototype)
				throw new Error("Memory payload must be JSON-compatible.");
			const output: Record<string, unknown> = Object.create(null);
			for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
				if (!descriptor.enumerable) continue;
				const keyPath = `${path}.${safePathSegment.test(key) ? key : "[field]"}`;
				if (!("value" in descriptor)) throw new Error("Memory payload cannot contain accessors.");
				// A secret value in a known credential field is sensitive even if its
				// string lacks recognizable format or sufficient Shannon entropy.
				if (
					sensitiveKey.test(key) &&
					typeof descriptor.value === "string" &&
					descriptor.value.trim().length > 0
				) {
					if (descriptor.value !== makeReplacement("CREDENTIAL_FIELD")) {
						warnings.push({
							code: "SECRET_REDACTED",
							path: keyPath,
							type: "CREDENTIAL_FIELD",
							count: 1,
						});
					}
					output[key] = makeReplacement("CREDENTIAL_FIELD");
					continue;
				}
				// Redact-on-key would change metadata identity or cause collisions;
				// reject a credential embedded in a key without exposing its value.
				const cleanKey = redactText(key, keyPath);
				if (cleanKey.warnings.length) throw new SecretRedactionError(cleanKey.warnings);
				output[key] = walk(descriptor.value, keyPath, depth + 1);
			}
			return output;
		} finally {
			visited.delete(value);
		}
	}
	const value = walk(input, "$", 0) as T;
	if (policy === "reject" && warnings.length) throw new SecretRedactionError(warnings);
	return { value, warnings };
}
