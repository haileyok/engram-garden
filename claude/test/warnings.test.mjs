// What the person is told when memory stops working, with pi's fake
// engram-mcp playing the failures. Nothing outside a temporary directory is used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const memory = { space: "test", uri: "at://m/1", author: "did:x", text: "widgets deploy on Tuesdays", tags: [], createdAt: "2026-01-01T00:00:00Z" };

function sandbox(extra = {}) {
	const dir = mkdtempSync(join(tmpdir(), "claude-engram-"));
	const mcp = join(dir, "engram-mcp");
	writeFileSync(mcp, `#!/bin/sh\nexec "${process.execPath}" "${at("../../pi/test/fake-engram-mcp.ts")}"\n`);
	chmodSync(mcp, 0o755);
	chmodSync(at("fake-claude.mjs"), 0o755);
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		XDG_STATE_HOME: join(dir, "state"),
		XDG_CACHE_HOME: join(dir, "cache"),
		CLAUDE_CONFIG_DIR: join(dir, "config"),
		CLAUDE_ENGRAM_MCP: mcp,
		CLAUDE_ENGRAM_CLAUDE: at("fake-claude.mjs"),
		FAKE_MEMORIES: JSON.stringify([memory]),
		CLAUDE_PID: String(process.pid),
		CLAUDE_CODE_SESSION_ID: "s1",
		CLAUDE_PROJECT_DIR: dir,
		CLAUDE_CODE_ENTRYPOINT: "cli",
		...extra,
	};
	const run = (script, args, input, more = {}) =>
		execFileSync(process.execPath, [at(`../${script}`), ...args], { input, env: { ...env, ...more }, encoding: "utf8", timeout: 30_000 });
	/** Runs a hook and returns the lines it shows the person. */
	const hook = (event, name, fields = {}, more = {}) => {
		const input = { session_id: "s1", cwd: dir, hook_event_name: name, ...fields };
		const out = run("hook.mjs", [event], JSON.stringify(input), more);
		return out ? (JSON.parse(out).systemMessage?.split("\n") ?? []) : [];
	};
	const start = (more, fields) => hook("session-start", "SessionStart", { source: "startup", ...fields }, more);
	const prompt = (more, fields) => hook("prompt", "UserPromptSubmit", { prompt: "when do widgets deploy on Tuesdays?", ...fields }, more);
	const stop = (fields) => hook("stop", "Stop", fields, { CLAUDE_ENGRAM: "0" });
	return { dir, run, start, prompt, stop };
}

const warnings = (lines) => lines.filter((l) => l.startsWith("◆ engram: "));
function only(lines, pattern) {
	assert.equal(warnings(lines).length, 1, lines.join("\n"));
	assert.match(warnings(lines)[0], pattern);
}

test("a healthy session is told nothing", () => {
	const { start, prompt } = sandbox();
	assert.deepEqual(warnings(start()), []);
	assert.deepEqual(warnings(prompt()), []);
});

test("an expired sign-in is told once a session", () => {
	const { start, prompt } = sandbox({
		FAKE_FAIL_START: "1",
		FAKE_STDERR: 'level=ERROR msg=exiting err="signing in: the agent\'s sign-in has expired or was revoked: run `engram login`"',
	});
	only(start(), /sign-in has expired or was revoked.*`engram login`/);
	assert.deepEqual(prompt(), []);
	only(prompt({}, { session_id: "s2" }), /sign-in has expired/);
});

test("being signed out is told", () => {
	only(sandbox({ FAKE_FAIL_START: "1" }).prompt(), /not signed in.*`engram login`/);
});

test("a sign-in that expires mid-session is told when a recall fails", () => {
	const { prompt } = sandbox();
	only(prompt({ FAKE_RECALL_ERROR: "the agent's sign-in has expired or was revoked: run `engram login`" }), /expired or was revoked/);
});

test("a sign-in that ends soon is told", () => {
	const ends = new Date(Date.now() + 1.5 * 86_400_000).toISOString();
	const { start, prompt } = sandbox({ FAKE_STDERR: `time=x level=WARN msg="the agent's sign-in ends soon; run \`engram login\` to renew it" ends=${ends}` });
	only(start(), /ends in 2 days.*`engram login`/);
	assert.deepEqual(warnings(prompt()), []);
});

test("a space that isn't indexed is told, and who can fix it", () => {
	const spaces = [
		{ name: "mine", setUp: true, indexing: "missing", warning: "This account governs it" },
		{ name: "theirs", setUp: true, indexing: "lapsed", warning: "Its authority, did:x, must approve indexing" },
		{ name: "fine", setUp: true, indexing: "granted" },
	];
	const { start } = sandbox({ FAKE_SPACES: JSON.stringify({ spaces }) });
	const lines = warnings(start());
	assert.equal(lines.length, 2);
	assert.match(lines[0], /space mine isn't indexed \(missing\).*engram index --space mine/);
	assert.match(lines[1], /space theirs isn't indexed \(lapsed\).*owner/);
	assert.deepEqual(warnings(start({}, { source: "compact" })), []);
});

test("a missing engram-mcp is told", () => {
	const { dir, start } = sandbox();
	only(start({ CLAUDE_ENGRAM_MCP: join(dir, "nowhere") }), /isn't on PATH/);
});

test("an engram-mcp that exits is told, with its reason", () => {
	const { dir, prompt } = sandbox();
	const mcp = join(dir, "broken");
	writeFileSync(mcp, `#!/bin/sh\necho 'level=ERROR msg=exiting err="the settings file is broken"' >&2\nexit 1\n`);
	chmodSync(mcp, 0o755);
	only(prompt({ CLAUDE_ENGRAM_MCP: mcp }), /couldn't start.*\(the settings file is broken\).*`engram status`/);
});

const refused = 'checking the local model: Get \\"http://localhost:11434/api/tags\\": dial tcp 127.0.0.1:11434: connect: connection refused';

test("Ollama being down is told, from a failed recall or engram-mcp's startup check", () => {
	const recall = sandbox();
	only(recall.prompt({ FAKE_RECALL_ERROR: "recall failed in every space: a (embedding: embeddings request: dial tcp: connection refused)" }), /Ollama/);
	const startup = sandbox({ FAKE_STDERR: `level=WARN msg="the local embedding model doesn't match the space's" space=a err="${refused}"` });
	only(startup.start(), /Ollama is running/);
});

test("a missing embedding model is told with the command", () => {
	const { prompt } = sandbox();
	const err = "the space uses nomic-embed-text, but the local nomic-embed-text has digest sha256:0; pull the declared model (for Ollama: ollama pull nomic-embed-text)";
	only(prompt({ FAKE_RECALL_ERROR: err }), /`ollama pull nomic-embed-text`/);
});

test("the memory model is only mentioned after failing three times running", () => {
	// Three close matches: one or two would be used without asking the model.
	const { prompt } = sandbox({ FAKE_MEMORIES: JSON.stringify([1, 2, 3].map((n) => ({ ...memory, uri: `at://m/${n}` }))) });
	const down = { CLAUDE_ENGRAM_CLAUDE: "/bin/false" };
	const fresh = (session_id, more) => prompt(more, { session_id });
	assert.deepEqual(warnings(fresh("a", down)), []);
	assert.deepEqual(warnings(fresh("b", down)), []);
	// An answer in between starts the count again.
	assert.deepEqual(warnings(fresh("c")), []);
	assert.deepEqual(warnings(fresh("d", down)), []);
	assert.deepEqual(warnings(fresh("e", down)), []);
	only(fresh("f", down), /claude -p\) has failed 3 times in a row/);
});

function transcript(dir) {
	const path = join(dir, "t.jsonl");
	const line = (type, uuid, content) => JSON.stringify({ type, uuid, entrypoint: "cli", message: { role: type, content } });
	writeFileSync(path, [line("user", "u1", "widgets deploy only on Tuesdays"), line("assistant", "a1", [{ type: "text", text: "Noted." }])].join("\n"));
	return path;
}

test("a failed background capture is told at the next hook", () => {
	const { dir, run, stop } = sandbox();
	run("hook.mjs", ["capture", "s1", transcript(dir), dir, "10"], "", { FAKE_RECALL_ERROR: "embedding: embeddings request: connection refused" });
	only(stop(), /Ollama/);
	assert.deepEqual(stop(), []);
});

test("a failed tool call is told under the session /clear moved to", () => {
	const { dir, run, start, stop } = sandbox();
	start({}, { session_id: "s2", source: "clear" });
	const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recall", arguments: { query: "widgets" } } };
	const out = run("proxy.mjs", [], `${JSON.stringify(call)}\n`, { FAKE_RECALL_ERROR: "token refresh failed" });
	assert.equal(JSON.parse(out).result.isError, true);
	only(stop({ session_id: "s2" }), /expired or was revoked/);
	assert.match(readFileSync(join(dir, "state/claude-engram/current", String(process.pid)), "utf8"), /s2/);
});
