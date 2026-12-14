// The asyncRewake hook: runs in the background while the session is idle, and
// when a message that may start a turn is queued, exits 2 with it on stderr,
// which Claude Code wakes the session with. It goes when a newer one is armed,
// when the session gets busy (the hooks disarm it) or when Claude Code ends.
if (process.env.CLAUDE_ENGRAM_CHILD) process.exit(0);
const { setTimeout: sleep } = await import("node:timers/promises");
const inbox = await import("./inbox.mjs");
const { log } = await import("./lib.mjs");
const identity = await import("./identity.mjs");

// Under the timeout in hooks.json.
const LIFETIME = 86_000_000;
// The Stop hook takes what's already queued: give it the chance first.
const GRACE = Number(process.env.CLAUDE_ENGRAM_WAIT_GRACE_MS ?? 1500);
// With no lounge (no principal, say) there's nothing to wait for.
const JOIN = 120_000;

const alive = (pid) => {
	try {
		process.kill(Number(pid), 0);
		return true;
	} catch {
		return false;
	}
};

async function wait() {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const input = JSON.parse(raw);
	const claudePid = process.env.CLAUDE_PID;
	if (!claudePid || input.agent_id || !identity.wanted(input.cwd)) return;
	const token = `${process.pid}-${Date.now()}`;
	inbox.arm(claudePid, token);
	const began = Date.now();
	await sleep(GRACE);
	while (inbox.armed(claudePid) === token && alive(claudePid) && Date.now() - began < LIFETIME) {
		const items = inbox.take(claudePid, (i) => i.wake);
		if (items.length) {
			inbox.disarm(claudePid);
			identity.note(claudePid, input.cwd, { state: "working" });
			process.stderr.write(`Not an error: the session was woken because messages arrived.\n\n${inbox.render(items)}`);
			process.exitCode = 2;
			return;
		}
		if (Date.now() - began > JOIN && !inbox.hasJoined(claudePid)) return;
		await sleep(500);
	}
}

await wait().catch((err) => log(`wait: ${err.message}`));
