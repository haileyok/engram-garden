// When auto-recall asks the model to pick, against pi's fake engram-mcp and a
// fake claude that records its calls. Nothing outside a temporary directory is
// used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const words = "alpha bravo charlie delta echo foxtrot golf hotel india juliet".split(" ");

/** Memories as alike to the prompt as asked: the fake scores n shared words of ten as n * 100. */
const memories = (...similarities) =>
	similarities.map((s, i) => ({
		space: "test",
		uri: `at://m/${i}`,
		author: "did:x",
		text: [...words.slice(0, s / 100), ...words.slice(s / 100).map((w) => `${w}${i}`)].join(" "),
		tags: [],
		createdAt: "2026-01-01T00:00:00Z",
	}));

/** One prompt's recall: the uris added to the conversation, the block, and whether claude ran. */
function recall(seeded, settings) {
	const dir = mkdtempSync(join(tmpdir(), "claude-engram-recall-"));
	const script = (name, body) => {
		const path = join(dir, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	};
	const called = join(dir, "called");
	const answer = JSON.stringify({ result: JSON.stringify({ keep: [{ id: 0, relevant: "" }] }) });
	if (settings) {
		mkdirSync(join(dir, "config"));
		writeFileSync(join(dir, "config/engram.json"), JSON.stringify(settings));
	}
	const out = execFileSync(process.execPath, [at("../hook.mjs"), "prompt"], {
		input: JSON.stringify({ session_id: "s1", cwd: dir, prompt: words.join(" ") }),
		env: {
			PATH: process.env.PATH,
			HOME: dir,
			XDG_STATE_HOME: join(dir, "state"),
			XDG_CACHE_HOME: join(dir, "cache"),
			CLAUDE_CONFIG_DIR: join(dir, "config"),
			CLAUDE_ENGRAM_MCP: script("engram-mcp", `exec "${process.execPath}" "${at("../../pi/test/fake-engram-mcp.ts")}"`),
			CLAUDE_ENGRAM_CLAUDE: script("claude", `: > "${called}"\ncat > /dev/null\necho '${answer}'`),
			FAKE_MEMORIES: JSON.stringify(seeded),
		},
		encoding: "utf8",
		timeout: 30_000,
	});
	const block = out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
	const uris = [...block.matchAll(/uri: (\S+)/g)].map((m) => m[1]);
	const state = join(dir, "state/claude-engram/sessions/s1.json");
	const seen = existsSync(state) ? Object.keys(JSON.parse(readFileSync(state, "utf8")).seen) : [];
	return { uris, seen, block, asked: existsSync(called) };
}

test("one or two close candidates are used without asking the model", () => {
	for (const similarities of [[800], [900, 800]]) {
		const r = recall(memories(...similarities));
		const all = similarities.map((_, i) => `at://m/${i}`);
		assert.equal(r.asked, false);
		assert.deepEqual(r.uris, all);
		assert.deepEqual(r.seen, all);
		assert.match(r.block, /picked as relevant/);
	}
});

test("the model is asked when a candidate is less close, or there are more than two", () => {
	for (const similarities of [[700], [900, 700], [900, 900, 900]]) {
		const r = recall(memories(...similarities));
		assert.equal(r.asked, true, `${similarities}`);
		assert.deepEqual(r.uris, ["at://m/0"]);
		assert.match(r.block, /picked as relevant/);
	}
});

test("recallFilter false picks by similarity alone", () => {
	const off = { recallFilter: false };
	// Within 80 of the best.
	const near = recall(memories(900, 900, 800, 700), off);
	assert.equal(near.asked, false);
	assert.deepEqual(near.uris, ["at://m/0", "at://m/1"]);
	assert.doesNotMatch(near.block, /picked as relevant/);
	// Never under 650, even when that's within 80 of the best.
	const floor = recall(memories(700, 600, 600), off);
	assert.equal(floor.asked, false);
	assert.deepEqual(floor.uris, ["at://m/0"]);
	// At most 6.
	const many = recall(memories(...Array(8).fill(900)), off);
	assert.equal(many.asked, false);
	assert.equal(many.uris.length, 6);
});
