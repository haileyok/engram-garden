// The engram MCP server Claude Code talks to: engram-mcp, except that
// remember is compared with similar memories first (skip, merge or store),
// and nothing that looks like a credential is written.
//
// It also holds the session's agent identity: engram-mcp signs in as it, and
// what the hooks say the session is doing is published to the lounge, and
// messages for it are queued for the hooks to hand over.
import { execFile } from "node:child_process";
import { readFileSync, watchFile } from "node:fs";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { claim, presencePath } from "./identity.mjs";
import { capture, config, currentSession, diagnose, engram, errorText, inSession, inspect, log, store } from "./lib.mjs";
import { ASK_TOOL, lounge } from "./lounge.mjs";

const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
const claudePid = process.ppid;
const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();
// Lounge tools the hooks and this proxy use; the model has no call for them.
const INTERNAL = new Set(["lounge_events", "set_presence"]);

let me;
const srv = engram({
	prepare: async () => {
		me = await claim({ sessionId, claudePid, cwd });
		return me ? { ENGRAM_IDENTITY: me.path } : {};
	},
});

const room = lounge({ srv, claudePid, wakes: () => config().loungeWake !== false, log });

const git = async (...args) => {
	try {
		return (await promisify(execFile)("git", args, { cwd, timeout: 3000 })).stdout.trim();
	} catch {
		return "";
	}
};

let publishing;
/** Joins the lounge once, then publishes each change the hooks note. */
function present(tools) {
	if (publishing || !me || !tools.some((t) => t.name === "set_presence")) return;
	const noted = () => {
		try {
			return JSON.parse(readFileSync(presencePath(claudePid), "utf8"));
		} catch {
			return {};
		}
	};
	const set = (fields) => srv.callTool("set_presence", fields).catch((err) => log(`presence: ${errorText(err)}`));
	const listens = tools.some((t) => t.name === "lounge_events");
	publishing = (async () => {
		const [remote, branch] = [await git("remote", "get-url", "origin"), await git("rev-parse", "--abbrev-ref", "HEAD")];
		const base = {
			state: "idle",
			kind: "session",
			harness: "claude-code",
			machine: hostname(),
			sessionId,
			cwd,
			...(remote ? { repo: capture.sanitizeSource(remote) } : {}),
			...(branch ? { branch } : {}),
		};
		await set({ ...base, ...noted() });
		if (listens)
			room.start(me.did, () => {
				publishing = publishing.then(() => set({ ...base, ...noted() }));
			});
		watchFile(presencePath(claudePid), { interval: 1000 }, () => {
			publishing = publishing.then(() => set(noted()));
		});
	})();
}
const reply = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
const text = (s, isError = false) => ({ content: [{ type: "text", text: s }], isError });

async function call({ name, arguments: args = {} }, signal) {
	await srv.start();
	if (name === ASK_TOOL.name) return text(await room.ask(args, signal));
	if (name === "remember" || name === "save_skill") {
		const written = [args.text, args.source, args.description, args.instructions, args.note, ...(args.tags ?? []), ...(args.files ?? []).map((f) => f.content)];
		if (written.some((s) => s && capture.looksSecret(s)))
			return text("This looks like it contains a credential. Everyone in the space can read it: leave the secret out.", true);
	}
	if (name !== "remember") return srv.callTool(name, args);
	const r = await store(srv, { ...args, tags: capture.memoryTags(args.tags ?? []), source: args.source && capture.sanitizeSource(args.source) });
	if (r.action === "skipped")
		return text(`Not stored: a memory already says this. If a fact differs, remember again saying what changed.\n\n${r.existing.map((m) => `${m.uri}\n${m.text}`).join("\n\n")}`);
	const lines = [`Remembered: ${r.uri}`];
	if (r.replaced.length) lines.push(`Merged with ${r.replaced.length} older, now forgotten (${r.replaced.join(", ")}). Stored text:\n${r.text}`);
	if (r.why) lines.push(`Stored as written: ${r.why}.`);
	return text(lines.join("\n"));
}

const pending = new Set();
/** The tool calls in hand, by request id, so a cancelled ask_agent stops waiting. */
const running = new Map();
async function handle(line) {
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		return;
	}
	const { id, method, params } = msg;
	if (method === "notifications/cancelled") running.get(params?.requestId)?.abort();
	if (id === undefined) return;
	inSession(currentSession(claudePid) ?? sessionId);
	try {
		if (method === "initialize")
			reply(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "engram", version: "0.1.0" } } });
		else if (method === "ping") reply(id, { result: {} });
		else if (method === "tools/list") {
			await srv.start();
			// remember answers in text here, so it can't promise engram-mcp's structured result.
			const all = await srv.listTools();
			present(all);
			const tools = all.filter((t) => !INTERNAL.has(t.name)).map(({ outputSchema, ...t }) => (t.name === "remember" ? t : { ...t, outputSchema }));
			if (me && all.some((t) => t.name === "lounge_events")) tools.push(ASK_TOOL);
			reply(id, { result: { tools } });
		} else if (method === "tools/call") {
			const abort = new AbortController();
			running.set(id, abort);
			try {
				const result = await call(params, abort.signal);
				// The model sees a failure; the person is told what they can fix.
				if (result.isError) diagnose(result.content?.[0]?.text);
				else inspect(undefined, result.structuredContent);
				reply(id, { result });
			} finally {
				running.delete(id);
			}
		} else reply(id, { error: { code: -32601, message: "method not found" } });
	} catch (err) {
		diagnose(errorText(err));
		if (method === "tools/call") reply(id, { result: text(errorText(err), true) });
		else reply(id, { error: { code: -32603, message: errorText(err) } });
	}
}

createInterface({ input: process.stdin })
	.on("line", (line) => {
		const p = handle(line).finally(() => pending.delete(p));
		pending.add(p);
	})
	.on("close", async () => {
		// Finish what's in hand (a merge may be half done) before going, but
		// don't sit out an ask_agent.
		room.stop();
		await Promise.allSettled([...pending]);
		srv.close();
		process.exit(0);
	});
