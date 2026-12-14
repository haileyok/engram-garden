// The hooks and the MCP proxy, run as Claude Code runs them, against pi's fake
// engram-mcp and a fake claude. Nothing outside a temporary directory is used.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const seeded = [{ space: "test", uri: "at://m/1", author: "did:x", text: "widgets deploy on Tuesdays", tags: [], createdAt: "2026-01-01T00:00:00Z" }];

function sandbox() {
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
		FAKE_MEMORIES: JSON.stringify(seeded),
		CLAUDE_PID: String(process.pid),
		CLAUDE_CODE_SESSION_ID: "s1",
		CLAUDE_PROJECT_DIR: dir,
		CLAUDE_CODE_ENTRYPOINT: "cli",
		FAKE_ENGRAM_DIR: join(dir, "agents"),
		FAKE_ENGRAM_LOG: join(dir, "claims"),
	};
	const run = (script, args, input, extra = {}) =>
		execFileSync(process.execPath, [at(`../${script}`), ...args], { input, env: { ...env, ...extra }, encoding: "utf8", timeout: 30_000 });
	const engram = join(dir, "engram");
	writeFileSync(engram, `#!/bin/sh\nexec "${process.execPath}" "${at("../../pi/test/fake-engram.ts")}" "$@"\n`);
	chmodSync(engram, 0o755);
	const identities = { CLAUDE_ENGRAM_IDENTITY_COMMAND: engram };
	const claims = () => (existsSync(join(dir, "claims")) ? readFileSync(join(dir, "claims"), "utf8").trim().split("\n").length : 0);
	return { dir, env, run, identities, claims };
}

const prompt = (dir) => JSON.stringify({ session_id: "s1", cwd: dir, prompt: "when do widgets deploy on Tuesdays?" });

test("a prompt recalls a matching memory once", () => {
	const { dir, run } = sandbox();
	const first = JSON.parse(run("hook.mjs", ["prompt"], prompt(dir)));
	assert.match(first.hookSpecificOutput.additionalContext, /widgets deploy on Tuesdays/);
	assert.equal(run("hook.mjs", ["prompt"], prompt(dir)), "");
});

test("CLAUDE_ENGRAM=0 recalls nothing", () => {
	const { dir, run } = sandbox();
	assert.equal(run("hook.mjs", ["prompt"], prompt(dir), { CLAUDE_ENGRAM: "0" }), "");
});

function transcript(dir, entrypoint) {
	const path = join(dir, "t.jsonl");
	const line = (type, uuid, content) => JSON.stringify({ type, uuid, entrypoint, message: { role: type, content } });
	writeFileSync(path, [line("user", "u1", "widgets deploy only on Tuesdays"), line("assistant", "a1", [{ type: "text", text: "Noted." }])].join("\n"));
	return path;
}

test("capture stores what the model picked and remembers how far it read", () => {
	const { dir, run } = sandbox();
	run("hook.mjs", ["capture", "s1", transcript(dir, "cli"), dir, "10"]);
	const state = JSON.parse(readFileSync(join(dir, "state/claude-engram/sessions/s1.json"), "utf8"));
	assert.equal(state.upTo, "a1");
	assert.equal(Object.keys(state.seen).length, 1);
});

test("claude -p sessions aren't captured", () => {
	const { dir, run } = sandbox();
	run("hook.mjs", ["capture", "s1", transcript(dir, "sdk-cli"), dir, "10"]);
	assert.ok(!existsSync(join(dir, "state/claude-engram/sessions/s1.json")));
});

test("the proxy stores a memory and refuses a credential", () => {
	const { run } = sandbox();
	const req = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
	const remember = (id, text) => req(id, "tools/call", { name: "remember", arguments: { text } });
	const out = run(
		"proxy.mjs",
		[],
		[req(1, "tools/list"), remember(2, "Gadgets ship in blue, chosen by the team."), remember(3, `the api_key: ${"x".repeat(20)}`)].join("\n") + "\n",
	);
	const byId = Object.fromEntries(out.trim().split("\n").map((l) => [JSON.parse(l).id, JSON.parse(l).result]));
	assert.equal(byId[1].tools.find((t) => t.name === "remember").outputSchema, undefined);
	assert.match(byId[2].content[0].text, /^Remembered: /);
	assert.equal(byId[3].isError, true);
});

test("the Stop hook captures in the background", async () => {
	const { dir, run } = sandbox();
	mkdirSync(join(dir, "config"));
	writeFileSync(join(dir, "config/engram.json"), JSON.stringify({ captureMinChars: 10 }));
	const state = join(dir, "state/claude-engram/sessions/s1.json");
	run("hook.mjs", ["stop"], JSON.stringify({ session_id: "s1", cwd: dir, transcript_path: transcript(dir, "cli") }));
	for (let i = 0; i < 100 && !(existsSync(state) && JSON.parse(readFileSync(state, "utf8")).upTo); i++) await sleep(100);
	assert.equal(JSON.parse(readFileSync(state, "utf8")).upTo, "a1");
});

const start = (dir, session = "s1") => JSON.stringify({ session_id: session, cwd: dir, source: "startup" });
const context = (out) => JSON.parse(out).hookSpecificOutput.additionalContext;
const didIn = (out) => context(out).match(/did:plc:agent\w+/)?.[0];

test("a session claims one identity and keeps it, across /clear and resume", () => {
	const { dir, run, identities, claims } = sandbox();
	const did = didIn(run("hook.mjs", ["session-start"], start(dir), identities));
	assert.ok(did);
	// /clear: a new session id in the same process.
	assert.equal(didIn(run("hook.mjs", ["session-start"], start(dir, "s2"), identities)), did);
	// Resume: the old session id in a new process.
	assert.equal(didIn(run("hook.mjs", ["session-start"], start(dir), { ...identities, CLAUDE_PID: "1" })), did);
	assert.equal(claims(), 1);
});

test("claude -p sessions, off directories and missing principals get no identity", () => {
	const { dir, run, identities, claims } = sandbox();
	for (const extra of [{ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { CLAUDE_ENGRAM: "0" }])
		assert.equal(didIn(run("hook.mjs", ["session-start"], start(dir), { ...identities, ...extra })), undefined);
	assert.equal(claims(), 0);
	assert.equal(didIn(run("hook.mjs", ["session-start"], start(dir), { ...identities, FAKE_ENGRAM_FAIL: "1" })), undefined);
});

test("the proxy signs in as the identity and publishes what the hooks note", async () => {
	const { dir, env, run, identities } = sandbox();
	const proxy = spawn(process.execPath, [at("../proxy.mjs")], { env: { ...env, ...identities }, stdio: ["pipe", "pipe", "inherit"] });
	const waiting = new Map();
	createInterface({ input: proxy.stdout }).on("line", (l) => waiting.get(JSON.parse(l).id)?.(JSON.parse(l).result));
	let id = 0;
	const rpc = (method, params) =>
		new Promise((resolve) => {
			waiting.set(++id, resolve);
			proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});
	try {
		const names = (await rpc("tools/list")).tools.map((t) => t.name);
		assert.ok(names.includes("list_agents"));
		assert.ok(!names.includes("set_presence"));
		run("hook.mjs", ["prompt"], prompt(dir), identities);
		let seen = [];
		for (let i = 0; i < 100 && seen.at(-1)?.state !== "working"; i++) {
			await sleep(100);
			seen = JSON.parse((await rpc("tools/call", { name: "debug_lounge", arguments: {} })).content[0].text).presences;
		}
		assert.equal(seen[0].harness, "claude-code");
		assert.equal(seen.at(-1).state, "working");
		assert.match(seen.at(-1).activity, /widgets/);
	} finally {
		proxy.stdin.end();
	}
});
