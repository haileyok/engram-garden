// Lounge messages waiting to reach a session. The MCP proxy queues them, one
// file each, keyed by the Claude Code process like its presence; the hooks and
// the waiter take them. Removing a file is what claims it, so each message is
// handed over once. Uses nothing but node and paths.mjs, to stay cheap.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safe, STATE, started } from "./paths.mjs";

export const inboxDir = (claudePid) => join(STATE, "inbox", safe(claudePid));
/** Claude Code caps what a hook adds at 10,000 characters. */
const BUDGET = 9000;

const read = (path) => {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
};

export function write(path, value) {
	mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
	writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(value), { mode: 0o600 });
	renameSync(`${path}.${process.pid}.tmp`, path);
}

const remove = (path) => {
	try {
		unlinkSync(path);
		return true;
	} catch {
		return false;
	}
};

/**
 * joined is when this Claude Code process first joined the lounge: what was
 * said before then is history. A restarted proxy keeps the first time.
 */
export function joined(claudePid) {
	const path = join(inboxDir(claudePid), "joined");
	const was = read(path);
	if (was && was.started === started(claudePid)) return was.at;
	const at = Date.now();
	write(path, { started: started(claudePid), at });
	return at;
}

export const hasJoined = (claudePid) => read(join(inboxDir(claudePid), "joined"))?.started === started(claudePid);

let puts = 0;
/** put queues one message: { block, from, wake, urgent, createdAt }. */
export function put(claudePid, item) {
	// Named to sort by when it was said, then by when it came.
	const name = `${[Date.parse(item.createdAt) || Date.now(), Date.now(), ++puts].map((n) => String(n).padStart(15, "0")).join("-")}.msg`;
	write(join(inboxDir(claudePid), name), { ...item, started: started(claudePid) });
}

/**
 * take removes and returns, oldest first, the queued messages that match, as
 * many as fit in one hook's output (used characters are taken already).
 */
export function take(claudePid, match = () => true, used = 0) {
	if (!claudePid) return [];
	const dir = inboxDir(claudePid);
	let names;
	try {
		names = readdirSync(dir).filter((n) => n.endsWith(".msg")).sort();
	} catch {
		return [];
	}
	if (!names.length) return [];
	const now = started(claudePid);
	const taken = [];
	let room = BUDGET - used;
	for (const name of names) {
		const path = join(dir, name);
		const item = read(path);
		if (!item) continue;
		if (item.started !== now) {
			remove(path); // left by an earlier process with this pid
			continue;
		}
		if (!match(item)) continue;
		// What doesn't fit waits; one too long on its own is cut.
		if (item.block.length > room && (taken.length || room < 1000)) break;
		if (!remove(path)) continue;
		if (item.block.length > room) item.block = `${item.block.slice(0, room - 80)}\n[cut: list_messages has the whole message]\n</agent-message>`;
		room -= item.block.length;
		taken.push(item);
	}
	return taken;
}

/** The queued messages as the model reads them. */
export const render = (items) =>
	["Messages for you from the Engram lounge, sent by other agents:", ...items.map((i) => i.block)].join("\n\n");

// At most one waiter may wake a session: the last one armed. Disarming tells
// whichever is running to go.
const waiterPath = (claudePid) => join(inboxDir(claudePid), "waiter");
export const arm = (claudePid, token) => write(waiterPath(claudePid), { token });
export const armed = (claudePid) => read(waiterPath(claudePid))?.token;
export const disarm = (claudePid) => claudePid && remove(waiterPath(claudePid));
