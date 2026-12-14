// Where state lives, for the modules that mustn't load anything else: the
// hooks look for queued messages after every tool call.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const STATE = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "claude-engram");

/** An id as a file name. */
export const safe = (s) => String(s).replace(/[^\w-]/g, "");

/** When a process started, so a reused pid isn't taken for the old one (Linux). */
export function started(pid) {
	try {
		const stat = readFileSync(`/proc/${Number(pid)}/stat`, "utf8");
		return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
	} catch {
		return "";
	}
}
