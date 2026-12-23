# Local lifecycle hooks

MemoLite lifecycle hooks are **opt-in and deterministic**. They use the project's local state, never reads transcripts, retains command output or invokes a network request or embedding model. Hook invocation accepts at most 64 KiB of JSON on stdin. Capture events require `--apply`; session start is read-only and injects at most 400 estimated tokens of active, project-scoped memory.

## Supported wire adapters

| Adapter | Session context | Explicit remember | Failure → success | Configuration |
|---|---|---|---|---|
| `claude-code` | `SessionStart` | `UserPromptSubmit` | `PostToolUseFailure` → `PostToolUse`, Bash | detected project's `.claude/settings.local.json` |
| `cursor` | `sessionStart` | `beforeSubmitPrompt` | `postToolUseFailure` → `postToolUse`, Shell with structured zero exit code | detected project's `.cursor/hooks.json`, version 1 |
| `generic` | `session-start` | `user-prompt` | `post-tool-failure` → `post-tool-success` | manual explicit JSON invocation |

Native contracts: [Claude Code hooks](https://code.claude.com/docs/en/hooks) and [Cursor hooks](https://cursor.com/docs/hooks) (current official redirect: [Agents Window hooks](https://docs.grok.com/build/agents-window/hooks)). These adapters have documented-payload fixtures and real CLI subprocess tests; they have not been exercised inside a live editor. Other clients may use the generic adapter; native settings are not written for unsupported clients. Cursor's `afterShellExecution` schema does not document a numeric exit code and is not used for inferred learning. Multi-root workspaces, interrupted or permission-denied Shell events, and success results without a structured zero exit code are ignored.

## Enable a detected project

Install the MemoLite CLI locally on PATH first. From the project root:

```sh
memolite-mcp init --hooks --client claude-code
memolite-mcp init --hooks --client claude-code --apply
# Or use Cursor-compatible project hooks:
memolite-mcp init --hooks --client cursor
memolite-mcp init --hooks --client cursor --apply
```

Preview makes no changes. Apply appends only known hook entries, preserving unrelated event handlers and saving an exact backup of any existing file under `.memolite/`. Repeat application is idempotent; malformed, conflicting and symlinked settings are not overwritten. The installer never downloads or invokes another package. Review project hook files before sharing them, keep backups and local settings out of Git, and restart or review hook settings in the client where necessary. Native responses fail open rather than interrupting the host.

## Generic contract

Use an explicit command invocation in a trusted project-local integration. All event names are kebab-case. Each payload needs a `kind` equal to the CLI event and a stable `sessionId`. Optional `workspace` and `projectRoot` fields are absolute paths; when provided, the resolved workspace must lie inside the selected root and the resolved project root must match it. A native adapter validates its own wire identity.

```sh
printf '%s' '{"kind":"post-tool-failure","sessionId":"demo","command":"npm test","exitStatus":1}' | memolite-mcp hook generic post-tool-failure --root . --apply --no-embedding
printf '%s' '{"kind":"post-tool-success","sessionId":"demo","command":"npm test","exitStatus":0}' | memolite-mcp hook generic post-tool-success --root . --apply --no-embedding
printf '%s' '{"kind":"user-prompt","sessionId":"demo","prompt":"Remember: use transactions."}' | memolite-mcp hook generic user-prompt --root . --apply --no-embedding
printf '%s' '{"kind":"session-start","sessionId":"demo"}' | memolite-mcp hook generic session-start --root . --no-embedding
```

The generic adapter accepts an optional integer `exitStatus` (0 indicates success, nonzero indicates failure). Contradictory or invalid status values are rejected. If the host reports only the event outcome, the resulting draft explicitly says that no numeric exit status was provided.

Explicit `Remember:` or `记住：` prompts create redacted active memory. An exact secret-checked command hash, matched within the same isolated session after an earlier failure, creates a **draft**, confidence 0.6, for human review; this is an observation, not a determination of cause. The state file `.memolite/lifecycle.json` retains only bounded hashed session/command identifiers, timestamps and optional nonzero exit status (128 events, expiry 24 hours). It stores neither transcripts nor raw command text. Draft text uses a bounded presentation signature from known local tool families, standard verbs, relative test paths and recognized flags. Arbitrary parameters, executable paths, credential-like arguments, shell expansions and command stdout/stderr are excluded. An unknown command can be identified only as a local tool.

## Performance

A failure event alone does not open the memory database or initialize an embedding backend. To measure cold startup plus project state I/O:

```sh
npm run build
node benchmarks/hook-cold-v31.mjs
```

One Linux x64 / Node v24.24.0 run (30 fresh processes with fresh temporary projects): median **79.68 ms**, p95 **97.13 ms**, maximum **171.78 ms**. The benchmark checks no SQLite database is created. This is an observed fixture measurement, not a latency guarantee.
