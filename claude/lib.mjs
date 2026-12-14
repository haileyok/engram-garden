// Shared by the hooks and the MCP proxy. The prompts, parsers, safety checks,
// MCP client and skill cache are pi-engram's own modules, loaded from the
// installed package, so they update with it.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STATE } from "./paths.mjs";

// A checkout has them beside this directory; an installed plugin is copied out
// of the repository, so it uses the ones the Nix package ships.
const beside = fileURLToPath(new URL("../pi/engram", import.meta.url));
export const PKG = process.env.CLAUDE_ENGRAM_PKG || (existsSync(beside) ? beside : join(homedir(), ".nix-profile/share/pi-engram/engram"));
const load = (m) => import(join(PKG, `${m}.ts`));
export const capture = await load("capture");
export const judge = await load("judge");
export const format = await load("format");
export const skills = await load("skills");
const { McpServer, errorText } = await load("mcp");
export { errorText };

export { STATE };

const readJSON = (path, fallback) => {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return fallback;
	}
};

export const config = () => ({
	autoRecall: true,
	/** Have the model pick what bears on the prompt; false goes by similarity alone. */
	recallFilter: true,
	autoCapture: true,
	model: "haiku",
	captureSpace: undefined,
	/** Directories (and everything under them) where nothing is recalled or captured. */
	offDirs: [],
	/** Give each session an agent identity, when a principal is set up. */
	identities: true,
	identityCommand: undefined,
	/** Let messages from your other agents wake an idle session. */
	loungeWake: true,
	captureMinChars: 40_000,
	captureExitMinChars: 3_000,
	captureMax: 3,
	...readJSON(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "engram.json"), {}),
});

export function isOff(cwd, cfg = config()) {
	if (process.env.CLAUDE_ENGRAM === "0") return true;
	return cfg.offDirs.some((d) => {
		const dir = d.replace(/^~(?=\/|$)/, homedir()).replace(/\/+$/, "");
		return cwd === dir || cwd.startsWith(`${dir}/`);
	});
}

export function log(line) {
	try {
		mkdirSync(STATE, { recursive: true, mode: 0o700 });
		appendFileSync(join(STATE, "log"), `${new Date().toISOString()} ${line}\n`);
	} catch {}
}

const statePath = (id) => join(STATE, "sessions", `${String(id).replace(/[^\w-]/g, "")}.json`);
export const readState = (id) => ({ upTo: "", seen: {}, ...readJSON(statePath(id), {}) });
/** Re-reads before writing: recall and a background capture both update it. */
export function updateState(id, change) {
	const s = readState(id);
	change(s);
	mkdirSync(join(STATE, "sessions"), { recursive: true, mode: 0o700 });
	writeFileSync(`${statePath(id)}.${process.pid}`, JSON.stringify(s), { mode: 0o600 });
	renameSync(`${statePath(id)}.${process.pid}`, statePath(id));
}

const noticePath = () => join(STATE, "notices.jsonl");
// Undelivered notices are dropped after a week, and only the newest are kept.
const NOTICE_AGE_MS = 7 * 24 * 60 * 60_000;
const NOTICE_MAX = 20;
/** How long a notice for any session waits for one in its own directory. */
const NOTICE_ELSEWHERE_MS = 60 * 60_000;

/**
 * notice queues a line for the person, shown by whichever hook next runs for
 * this session. Without a sessionId it goes to whichever session runs next,
 * preferring one in cwd.
 */
export function notice(sessionId, text, { cwd } = {}) {
	mkdirSync(STATE, { recursive: true, mode: 0o700 });
	appendFileSync(noticePath(), `${JSON.stringify({ sessionId, cwd, text, at: Date.now() })}\n`, { mode: 0o600 });
}

function queuedNotices() {
	let raw;
	try {
		raw = readFileSync(noticePath(), "utf8");
	} catch {
		return [];
	}
	return raw.split("\n").flatMap((l) => {
		try {
			return [JSON.parse(l)];
		} catch {
			return [];
		}
	});
}

function writeNotices(lines) {
	const tmp = `${noticePath()}.${process.pid}`;
	writeFileSync(tmp, lines.map((n) => `${JSON.stringify(n)}\n`).join(""), { mode: 0o600 });
	renameSync(tmp, noticePath());
}

/** takeNotices returns and removes the session's queued lines, and those for any session (no id). */
export function takeNotices(sessionId, cwd) {
	const all = queuedNotices();
	const fresh = all.filter((n) => !(Date.now() - n.at > NOTICE_AGE_MS)).slice(-NOTICE_MAX);
	// Nobody reads a claude -p or SDK run's messages: leave the unaddressed ones.
	const headless = process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk");
	const mine = fresh.filter((n) =>
		n.sessionId ? n.sessionId === sessionId : !headless && (!n.cwd || n.cwd === cwd || Date.now() - n.at > NOTICE_ELSEWHERE_MS),
	);
	if (mine.length || fresh.length < all.length) writeNotices(fresh.filter((n) => !mine.includes(n)));
	return mine.map((n) => n.text);
}

/** releaseNotices hands an ended session's undelivered lines to whichever session runs next. */
export function releaseNotices(sessionId, cwd) {
	const all = queuedNotices();
	if (!all.some((n) => n.sessionId === sessionId)) return;
	writeNotices(all.map((n) => (n.sessionId === sessionId ? { ...n, sessionId: undefined, cwd: n.cwd ?? cwd, at: Date.now() } : n)));
}

// Problems the person can fix are said to them, once a session each; the rest
// only reach the log.
const safe = (s) => String(s).replace(/[^\w-]/g, "");
let session;
/** Which session the warnings from here on are for. */
export const inSession = (id) => (session = id);

/** /clear changes the session but not engram's MCP server, which asks here. */
export function setCurrentSession(claudePid, id) {
	if (!claudePid || !id) return;
	try {
		mkdirSync(join(STATE, "current"), { recursive: true, mode: 0o700 });
		writeFileSync(join(STATE, "current", safe(claudePid)), id, { mode: 0o600 });
	} catch {}
}
export function currentSession(claudePid) {
	try {
		return readFileSync(join(STATE, "current", safe(claudePid)), "utf8");
	} catch {
		return undefined;
	}
}

function warn(problem, text) {
	if (!session) return;
	try {
		mkdirSync(join(STATE, "warned"), { recursive: true, mode: 0o700 });
		// Fails when it has been said already, whichever process said it.
		writeFileSync(join(STATE, "warned", `${safe(session)}.${safe(problem)}`), "", { flag: "wx" });
		notice(session, `◆ engram: ${text}`);
	} catch {}
}

/** diagnose warns about an error from engram-mcp, if it's one the person can act on. */
export function diagnose(error) {
	const s = String(error);
	if (/sign-in has expired or was revoked|token refresh failed|session: not found/.test(s))
		warn("signin", "your sign-in has expired or was revoked, so memory is off: run `engram login`");
	else if (/not signed in|signing in: no account/.test(s)) warn("signin", "not signed in, so memory is off: run `engram login`");
	else if (/^can't run .*ENOENT/.test(s)) warn("start", "engram-mcp isn't on PATH, so memory is off: install it (see the engram-garden README)");
	else if (/^can't run |exited \((\d+|SIG\w+)\)|didn't start within/.test(s)) {
		// engram-mcp's last err="…" says more than how it exited.
		const why = [...s.matchAll(/\berr="((?:\\.|[^"\\])*)"/g)].at(-1)?.[1] .replace(/\\(.)/g, "$1") ?? s;
		warn("start", `engram-mcp couldn't start, so memory is off (${format.shorten(why.replace(/\s+/g, " "), 160)}): run \`engram status\``);
	} else if (/digest couldn't be checked locally|but the local .* has digest/.test(s)) {
		const pull = s.match(/ollama pull ([^\s)"\\]+)/)?.[1];
		warn("embed-model", `the space's embedding model isn't the one in Ollama, so recall and remember fail there: run ${pull ? `\`ollama pull ${pull}\`` : "`engram status`"}`);
	} else if (/checking the local model:|embeddings? (request|response)|embedding: /.test(s))
		warn("embed", "embedding failed, so recall and remember won't work: check that Ollama is running (`ollama serve`)");
}

// engram-mcp's warnings that mean something is wrong for the person. Others
// (the lounge, a model the space is only moving to) leave memory working.
const LOGGED = /msg="(the agent's sign-in ends soon|can't read the space's model yet|the local embedding model doesn't match)/;

/** inspect looks for trouble that isn't an error: what engram-mcp logged, and what its answers note. */
export function inspect(srv, result) {
	for (const line of srv?.stderrTail ?? []) {
		if (!LOGGED.test(line)) continue;
		const ends = line.includes("sign-in ends soon") && Date.parse(line.match(/\bends=(\S+)/)?.[1]);
		if (!ends) diagnose(line);
		else if (ends <= Date.now()) diagnose("sign-in has expired or was revoked");
		else {
			const days = Math.ceil((ends - Date.now()) / 86_400_000);
			warn("signin-soon", `your sign-in ends ${days <= 1 ? "within a day" : `in ${days} days`}: run \`engram login\` to renew it`);
		}
	}
	if (result?.note) diagnose(result.note);
	for (const s of result?.spaces ?? []) {
		if (s.error) diagnose(s.error);
		if (s.setUp && s.indexing && s.indexing !== "granted") {
			const fix = s.warning?.includes("Its authority, ") ? "ask the space's owner to approve indexing" : `run \`engram index --space ${s.name}\``;
			warn(`index-${s.name}`, `space ${s.name} isn't indexed (${s.indexing}), so its memories can't be searched: ${fix}`);
		}
	}
}

/** A single failure of the memory model is a blip; this many in a row is told. */
const MODEL_FAILURES = 3;
const modelFailures = () => join(STATE, "model-failures");
function modelAnswered(ok) {
	try {
		if (ok) return rmSync(modelFailures(), { force: true });
		const n = readJSON(modelFailures(), 0) + 1;
		mkdirSync(STATE, { recursive: true, mode: 0o700 });
		writeFileSync(modelFailures(), String(n), { mode: 0o600 });
		if (n >= MODEL_FAILURES)
			warn("model", `the memory model (claude -p) has failed ${n} times in a row, so recall is unfiltered and capture may miss things: see ${join(STATE, "log")}`);
	} catch {}
}

export const engram = ({ env = {}, prepare, startTimeoutMs } = {}) =>
	new McpServer({ command: process.env.CLAUDE_ENGRAM_MCP || "engram-mcp", args: [], env, prepare, startTimeoutMs });

/**
 * ask puts one question to a small model through Claude Code itself, so it
 * uses the same sign-in. --safe-mode keeps hooks and plugins (this one too)
 * out of the child.
 */
export function ask(system, user, timeoutMs, thinkingTokens = 0) {
	const answer = new Promise((resolve, reject) => {
		const child = spawn(
			process.env.CLAUDE_ENGRAM_CLAUDE || "claude",
			["-p", "--safe-mode", "--tools", "", "--no-session-persistence", "--model", config().model, "--system-prompt", system, "--output-format", "json"],
			{ cwd: tmpdir(), env: { ...process.env, CLAUDE_ENGRAM_CHILD: "1", MAX_THINKING_TOKENS: String(thinkingTokens) }, timeout: timeoutMs, stdio: ["pipe", "pipe", "ignore"] },
		);
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.on("error", reject);
		child.on("close", () => {
			try {
				const r = JSON.parse(out);
				if (r.is_error || typeof r.result !== "string") throw new Error(String(r.result ?? r.subtype));
				resolve(r.result);
			} catch (err) {
				reject(new Error(`the memory model didn't answer: ${errorText(err)}`));
			}
		});
		child.stdin.on("error", () => {});
		child.stdin.end(user);
	});
	return answer.then(
		(text) => {
			modelAnswered(true);
			return text;
		},
		(err) => {
			modelAnswered(false);
			throw err;
		},
	);
}

/**
 * store is pi-engram's storeConsolidated: skip a memory that's already
 * there, merge it with your own ones it updates, else store it as written.
 */
export async function store(srv, m, { quickSkip = false } = {}) {
	const { looksSecret, memoryTags } = capture;
	const spaces = (await srv.call("list_spaces", {})).spaces;
	const given = m.space && format.canonicalSpaceURI(m.space);
	const space = given ? spaces.find((x) => x.name === m.space || x.uri === given)?.name : spaces.find((x) => x.default)?.name;
	const plain = async (why) => {
		const args = { text: m.text, tags: m.tags };
		if (m.source) args.source = m.source;
		if (m.space || space) args.space = m.space || space;
		const out = await srv.call("remember", args);
		return { action: "stored", uri: out.uri, text: m.text, replaced: [], why };
	};
	if (!space) return plain("couldn't tell which space it goes to, so it wasn't compared");
	const near = (await srv.call("recall", { query: m.text, limit: 5, mode: "vector", space })).memories.filter(
		(x) => (x.similarity ?? 0) >= 720 && x.space === space,
	);
	if (quickSkip) {
		const same = near.filter((x) => (x.similarity ?? 0) >= 860);
		if (same.length) return { action: "skipped", existing: same };
	}
	if (!near.length) return plain();
	let decision;
	try {
		const numbered = near.map((x, i) => ({ id: i, text: x.text, createdAt: x.createdAt, space: x.space }));
		const today = new Date().toISOString().slice(0, 10);
		const answer = await ask(judge.CONSOLIDATE_PROMPT, judge.consolidatePrompt(m.text, numbered, today), 30_000, 1024);
		decision = judge.parseDecision(answer, numbered.map((x) => x.id));
	} catch (err) {
		return plain(`comparing it with similar memories failed: ${errorText(err)}`);
	}
	if (decision.action === "skip") return { action: "skipped", existing: decision.existing.map((i) => near[i]) };
	if (decision.action === "new") return plain();
	const body = decision.text;
	if (looksSecret(body)) return plain("the merged text looked like it held a secret");
	const unchanged = decision.replaces.map((i) => near[i]).find((o) => judge.sameMemory(body, o.text));
	if (unchanged)
		return judge.ungrounded(m.text, unchanged.text).length
			? plain("the merge left out what the new memory names")
			: { action: "skipped", existing: [unchanged] };
	const chosen = decision.replaces.map((i) => near[i]);
	const source = [m.text, ...chosen.map((o) => `${o.text}\n${o.createdAt ?? ""}`), new Date().toISOString()].join("\n");
	const madeUp = judge.ungrounded(body, source);
	if (madeUp.length) return plain(`the merge named things none of the memories do (${madeUp.join(", ")})`);
	const olds = chosen.filter((o) => judge.keepsFacts(body, o.text));
	if (!olds.length) return plain("the merge would have lost facts from the memories it replaced");
	const args = { text: body, tags: memoryTags([...m.tags, ...olds.flatMap((o) => o.tags ?? [])]), space };
	const sources = [...new Set([m.source, ...olds.map((o) => o.source)].filter(Boolean))];
	if (sources.length) args.source = format.shorten(sources.join(" ; "), 1900);
	const out = await srv.call("remember", args);
	const replaced = [];
	for (const o of olds) {
		// Logged in full first, so a bad merge can be undone.
		mkdirSync(STATE, { recursive: true, mode: 0o700 });
		appendFileSync(join(STATE, "forgotten.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), mergedInto: out.uri, memory: o })}\n`, { mode: 0o600 });
		try {
			await srv.call("forget", { uri: o.uri });
			replaced.push(o.uri);
		} catch (err) {
			log(`couldn't forget ${o.uri}: ${errorText(err)}`);
		}
	}
	return { action: "stored", uri: out.uri, text: body, replaced };
}

/**
 * entries reads a Claude Code transcript into the conversation's messages.
 * The format is internal to Claude Code: if it changes, this is what breaks.
 */
export function entries(path) {
	if (!path || !existsSync(path)) return [];
	const clip = (s) => (s.length > 2000 ? `${s.slice(0, 2000)} […]` : s);
	const out = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		let e;
		try {
			e = JSON.parse(line);
		} catch {
			continue;
		}
		if ((e.type !== "user" && e.type !== "assistant") || e.isMeta || e.isSidechain || e.isCompactSummary) continue;
		const who = e.type === "assistant" ? "Assistant" : e.origin?.kind && e.origin.kind !== "human" ? "Notification" : "User";
		const c = e.message?.content;
		const blocks = typeof c === "string" ? [{ type: "text", text: c }] : (c ?? []);
		const lines = [];
		let said = "";
		for (const b of blocks) {
			if (b.type === "text" && b.text.trim()) {
				lines.push(`[${who}]: ${b.text}`);
				if (who !== "Notification") said += `${b.text}\n`;
			} else if (b.type === "tool_use") lines.push(`[Tool call]: ${b.name} ${clip(JSON.stringify(b.input))}`);
			else if (b.type === "tool_result") {
				const t = typeof b.content === "string" ? b.content : (b.content ?? []).map((x) => x.text ?? "").join("\n");
				lines.push(`[Tool result]: ${clip(t)}`);
			}
		}
		if (lines.length)
			out.push({ uuid: e.uuid, entrypoint: e.entrypoint, text: lines.join("\n"), type: "message", message: { role: e.type, content: said.trim() } });
	}
	return out;
}
