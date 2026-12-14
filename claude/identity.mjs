// The session's own identity: an ATProto account from `engram agent new`, used
// for the lounge and recorded in the memories the session writes (via). One per
// Claude Code process, and a resumed session gets its old one back. The
// SessionStart hook and the MCP proxy both ask; whichever is first claims it.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { config, errorText, isOff, log, STATE } from "./lib.mjs";

const dir = () => join(STATE, "identities");
const safe = (s) => String(s).replace(/[^\w-]/g, "");

const read = (path) => {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
};

function write(path, value) {
	mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
	writeFileSync(`${path}.${process.pid}`, JSON.stringify(value), { mode: 0o600 });
	renameSync(`${path}.${process.pid}`, path);
}

/** When a process started, so a reused pid isn't taken for the old one (Linux). */
function started(pid) {
	try {
		const stat = readFileSync(`/proc/${Number(pid)}/stat`, "utf8");
		return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
	} catch {
		return "";
	}
}

/**
 * Whether this session takes part in the lounge at all. Throwaway runs
 * (claude -p, the SDK) never do: every identity is a permanent account.
 */
export function wanted(cwd) {
	const cfg = config();
	return cfg.identities !== false && !isOff(cwd, cfg) && !process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk");
}

// With a stand-in engram-mcp (tests), never fall back to the real engram.
const command = () =>
	config().identityCommand || process.env.CLAUDE_ENGRAM_IDENTITY_COMMAND || (process.env.CLAUDE_ENGRAM_MCP ? undefined : "engram");

export const sessionIdentity = (sessionId) => read(join(dir(), `${safe(sessionId)}.json`));

/** The identity this Claude Code process is signed in as, claiming one if need be. */
export async function claim({ sessionId, claudePid, cwd, timeoutMs = 20_000 }) {
	const cmd = command();
	if (!sessionId || !claudePid || !cmd || !wanted(cwd)) return undefined;
	const forProcess = join(dir(), `process-${safe(claudePid)}.json`);
	const usable = (id) => id?.path && existsSync(id.path);
	const current = () => {
		const p = read(forProcess);
		return p && p.started === started(claudePid) && usable(p.identity) ? p.identity : undefined;
	};
	const keep = (identity) => {
		write(forProcess, { started: started(claudePid), identity });
		write(join(dir(), `${safe(sessionId)}.json`), identity);
		return identity;
	};
	if (current()) return keep(current());

	mkdirSync(dir(), { recursive: true, mode: 0o700 });
	const lock = join(dir(), `${safe(claudePid)}.lock`);
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 2 * 60_000) rmdirSync(lock);
			} catch {}
			if (Date.now() > deadline) return current();
			await sleep(200);
		}
	}
	try {
		if (current()) return keep(current());
		const before = sessionIdentity(sessionId);
		if (usable(before)) return keep(before);
		const args = ["agent", "new", "--json", "--kind", "session", "--session", sessionId];
		const { stdout } = await promisify(execFile)(cmd, args, { timeout: timeoutMs });
		const j = JSON.parse(stdout);
		if (!j.did || !j.path) throw new Error("engram agent new returned no identity");
		return keep({ did: j.did, handle: j.handle ?? "", path: j.path });
	} catch (err) {
		let why = errorText(err);
		try {
			why = JSON.parse(err.stdout).error || why;
		} catch {}
		// Without a principal set up, identities are simply off.
		if (!/no principal is set up/.test(why)) log(`no agent identity: ${why}`);
		return undefined;
	} finally {
		rmdirSync(lock);
	}
}

export const presencePath = (claudePid) => join(STATE, "presence", `${safe(claudePid)}.json`);

/** Hooks say what the session is doing; the proxy, which holds the identity, publishes it. */
export function note(claudePid, cwd, fields) {
	if (!claudePid || !wanted(cwd)) return;
	const path = presencePath(claudePid);
	write(path, { ...read(path), ...fields });
}
