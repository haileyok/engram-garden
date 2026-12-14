// What the person is told about auto-capture, against the same fakes as
// plugin.test.mjs. Nothing outside a temporary directory is used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const TUESDAYS = "The widgets project deploys only on Tuesdays, a decision the team made.";
const HOUR = 60 * 60_000;

function sandbox(memories = []) {
	const dir = mkdtempSync(join(tmpdir(), "claude-engram-"));
	const mcp = join(dir, "engram-mcp");
	writeFileSync(mcp, `#!/bin/sh\nexec "${process.execPath}" "${at("../../pi/test/fake-engram-mcp.ts")}"\n`);
	chmodSync(mcp, 0o755);
	chmodSync(at("fake-claude.mjs"), 0o755);
	mkdirSync(join(dir, "config"));
	writeFileSync(join(dir, "config/engram.json"), JSON.stringify({ captureMinChars: 10, captureExitMinChars: 10, identities: false }));
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		XDG_STATE_HOME: join(dir, "state"),
		XDG_CACHE_HOME: join(dir, "cache"),
		CLAUDE_CONFIG_DIR: join(dir, "config"),
		CLAUDE_ENGRAM_MCP: mcp,
		CLAUDE_ENGRAM_CLAUDE: at("fake-claude.mjs"),
		FAKE_MEMORIES: JSON.stringify(memories),
		CLAUDE_CODE_ENTRYPOINT: "cli",
	};
	const widgets = join(dir, "widgets");
	const other = join(dir, "other");
	mkdirSync(widgets);
	mkdirSync(other);
	const transcript = join(dir, "t.jsonl");
	const line = (type, uuid, content) => JSON.stringify({ type, uuid, entrypoint: "cli", message: { role: type, content } });
	writeFileSync(transcript, [line("user", "u1", "widgets deploy only on Tuesdays"), line("assistant", "a1", [{ type: "text", text: "Noted." }])].join("\n"));
	const run = (args, input, extra = {}) =>
		execFileSync(process.execPath, [at("../hook.mjs"), ...args], { input, env: { ...env, ...extra }, encoding: "utf8", timeout: 30_000 });
	const capture = (session = "s1", extra = {}) => run(["capture", session, transcript, widgets, "10"], "", extra);
	const EVENTS = { stop: "Stop", flush: "SessionEnd", prompt: "UserPromptSubmit" };
	/** Runs a hook and returns what it told the person. */
	const hook = (event, session, cwd = widgets, { extra, ...input } = {}) => {
		const out = run([event], JSON.stringify({ session_id: session, cwd, hook_event_name: EVENTS[event], ...input }), extra);
		return out ? (JSON.parse(out).systemMessage ?? "") : "";
	};
	const state = join(dir, "state/claude-engram");
	const queued = () =>
		existsSync(join(state, "notices.jsonl")) ? readFileSync(join(state, "notices.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	const queue = (notices) => {
		mkdirSync(state, { recursive: true });
		writeFileSync(join(state, "notices.jsonl"), notices.map((n) => `${JSON.stringify(n)}\n`).join(""));
	};
	return { dir, widgets, other, transcript, capture, hook, queued, queue };
}

const candidates = (...texts) => ({ FAKE_CAPTURE: JSON.stringify({ memories: texts.map((text) => ({ text, tags: [] })) }) });

test("a capture's notice is shown once, to its own session", () => {
	const { capture, hook } = sandbox();
	capture();
	assert.equal(hook("stop", "s2"), "");
	assert.equal(
		hook("stop", "s1"),
		`◆ engram remembered 1 memory from a session in widgets: "${TUESDAYS}". See ~/state/claude-engram/log`,
	);
	assert.equal(hook("stop", "s1"), "");
});

test("the notice counts, previews and mentions what was dropped", () => {
	const { capture, hook } = sandbox();
	capture("s1", candidates(
		"The widgets project deploys only on Tuesdays, a decision the whole team made together after some long discussion.",
		"Widgets reviewers prefer small changes, according to the person who runs them.",
		"The widgets project was released as v9.9.9 from commit deadbeef1234.",
	));
	const said = hook("stop", "s1");
	assert.match(said, /remembered 2 memories .*"The widgets project deploys only on Tuesdays, [^"]*…" and 1 more; dropped 1 that named things not in the conversation\. See /);
});

test("the notice mentions merges", () => {
	const old = { space: "coding-agents", uri: "at://m/1", author: "did:plc:a", text: TUESDAYS, tags: [], createdAt: "2026-01-01T00:00:00Z" };
	const { capture, hook } = sandbox([old]);
	// Alike enough to compare, not enough to skip as already known.
	const text = `${TUESDAYS} Weekend support is thin, so this avoids risk.`;
	capture("s1", { ...candidates(text), FAKE_DECISION: JSON.stringify({ action: "merge", ids: [0], text }) });
	assert.match(hook("stop", "s1"), /remembered 1 memory .*; merged in 1 older memory \(originals in forgotten\.jsonl beside the log\)\. See /);
});

test("nothing stored, nothing said", () => {
	const { capture, hook, queued } = sandbox();
	capture("s1", candidates());
	capture("s2", candidates("The widgets project was released as v9.9.9 from commit deadbeef1234."));
	assert.deepEqual(queued(), []);
	assert.equal(hook("stop", "s1"), "");
});

test("a SessionEnd capture is announced in the next session, in the same directory first", async () => {
	const { widgets, other, transcript, hook, queued } = sandbox();
	hook("flush", "s1", widgets, { transcript_path: transcript });
	for (let i = 0; i < 100 && !queued().length; i++) await sleep(100);
	assert.equal(hook("stop", "s2", other), "");
	assert.equal(hook("stop", "s3", widgets, { extra: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }), "");
	assert.match(hook("stop", "s4", widgets), /remembered 1 memory/);
	assert.deepEqual(queued(), []);
});

test("a notice not yet shown when its session ends is passed on", () => {
	const { capture, hook, widgets, queued } = sandbox();
	capture();
	assert.equal(queued()[0].sessionId, "s1");
	hook("flush", "s1", widgets);
	assert.match(hook("stop", "s2"), /remembered 1 memory/);
});

test("a capture that outlives its session isn't addressed to it, until it's resumed", () => {
	const { capture, hook, widgets, transcript, queued } = sandbox();
	hook("flush", "s1", widgets);
	capture();
	assert.equal(queued()[0].sessionId, undefined);
	assert.match(hook("stop", "s2"), /remembered 1 memory/);
	// Resumed: its next Stop takes it back.
	hook("stop", "s1", widgets);
	appendFileSync(transcript, `\n${JSON.stringify({ type: "user", uuid: "u2", message: { content: "widgets reviewers prefer small changes" } })}`);
	capture("s1", candidates("Widgets reviewers prefer small changes, according to the person who runs them."));
	assert.equal(queued()[0].sessionId, "s1");
});

test("undelivered notices don't pile up", () => {
	const { hook, queued, queue, widgets, other } = sandbox();
	const now = Date.now();
	queue([
		{ sessionId: "gone", text: "stale", at: now - 8 * 24 * HOUR },
		...Array.from({ length: 30 }, (_, i) => ({ sessionId: "gone", text: `n${i}`, at: now })),
	]);
	assert.equal(hook("stop", "s1"), "");
	assert.deepEqual(queued().map((n) => n.text), Array.from({ length: 20 }, (_, i) => `n${i + 10}`));
	// After an hour, any directory will do.
	queue([{ cwd: widgets, text: "waited", at: now - 2 * HOUR }]);
	assert.equal(hook("stop", "s1", other), "waited");
});
