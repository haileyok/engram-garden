// The engram MCP server Claude Code talks to: engram-mcp, except that
// remember is compared with similar memories first (skip, merge or store),
// and nothing that looks like a credential is written.
import { createInterface } from "node:readline";
import { capture, engram, errorText, store } from "./lib.mjs";

const srv = engram();
const reply = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
const text = (s, isError = false) => ({ content: [{ type: "text", text: s }], isError });

async function call({ name, arguments: args = {} }) {
	await srv.start();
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
async function handle(line) {
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		return;
	}
	const { id, method, params } = msg;
	if (id === undefined) return;
	try {
		if (method === "initialize")
			reply(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "engram", version: "0.1.0" } } });
		else if (method === "ping") reply(id, { result: {} });
		else if (method === "tools/list") {
			await srv.start();
			// remember answers in text here, so it can't promise engram-mcp's structured result.
			const tools = (await srv.listTools()).map(({ outputSchema, ...t }) => (t.name === "remember" ? t : { ...t, outputSchema }));
			reply(id, { result: { tools } });
		} else if (method === "tools/call") reply(id, { result: await call(params) });
		else reply(id, { error: { code: -32601, message: "method not found" } });
	} catch (err) {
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
		// Finish what's in hand (a merge may be half done) before going.
		await Promise.allSettled([...pending]);
		srv.close();
		process.exit(0);
	});
