import type Database from "better-sqlite3";
import type { Session, SessionInput } from "../ports/storage.js";

/** Session identity and ordered memory membership; no embedding or ranking dependency. */
export class SessionRepository {
	constructor(private readonly db: Database.Database) {}
	ensureSession(input: SessionInput): Session {
		if (!input.id.trim() || !input.workspace.trim() || !input.agent_name.trim())
			throw new Error("Session requires id, workspace and agent");
		this.db
			.prepare(`INSERT INTO sessions(id,agent_name,workspace,summary,started_at,ended_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET summary=COALESCE(excluded.summary,sessions.summary), ended_at=COALESCE(excluded.ended_at,sessions.ended_at)
      WHERE sessions.agent_name=excluded.agent_name AND sessions.workspace=excluded.workspace`)
			.run(
				input.id,
				input.agent_name,
				input.workspace,
				input.summary ?? null,
				input.started_at ?? Date.now(),
				input.ended_at ?? null,
			);
		const session = this.db.prepare("SELECT * FROM sessions WHERE id=?").get(input.id) as Session;
		if (session.agent_name !== input.agent_name || session.workspace !== input.workspace)
			throw new Error("Session identity conflict");
		return session;
	}

	attachSession(sessionId: string, memoryId: string): void {
		this.db
			.prepare(`INSERT OR IGNORE INTO session_memories(session_id,memory_id,seq)
      VALUES(?,?,(SELECT COALESCE(MAX(seq),0)+1 FROM session_memories WHERE session_id=?))`)
			.run(sessionId, memoryId, sessionId);
	}

	sessions(limit = 100, scope?: "project" | "global" | "all"): Session[] {
		const bounded = Math.min(Math.max(1, limit), 1000);
		if (!scope || scope === "all")
			return this.db
				.prepare("SELECT * FROM sessions ORDER BY started_at DESC,id LIMIT ?")
				.all(bounded) as Session[];
		// A mixed-scope or unassociated session isn't exported from the shared
		// global DB, avoiding accidental disclosure of a local workspace summary.
		return this.db
			.prepare(`SELECT s.* FROM sessions s WHERE
			EXISTS(SELECT 1 FROM session_memories sm JOIN memories m ON m.id=sm.memory_id WHERE sm.session_id=s.id AND m.scope=?)
			AND NOT EXISTS(SELECT 1 FROM session_memories sm JOIN memories m ON m.id=sm.memory_id WHERE sm.session_id=s.id AND m.scope<>?)
			ORDER BY s.started_at DESC,s.id LIMIT ?`)
			.all(scope, scope, bounded) as Session[];
	}
}
