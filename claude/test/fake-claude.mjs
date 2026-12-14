#!/usr/bin/env node
// A stand-in for `claude -p`: answers the three memory prompts.
let user = "";
for await (const c of process.stdin) user += c;
const system = process.argv[process.argv.indexOf("--system-prompt") + 1];
let answer;
if (system.startsWith("You choose")) answer = { keep: [{ id: 0, relevant: "" }] };
else if (system.startsWith("A memory is about")) answer = process.env.FAKE_DECISION ? JSON.parse(process.env.FAKE_DECISION) : { action: "new", ids: [] };
else if (process.env.FAKE_CAPTURE) answer = JSON.parse(process.env.FAKE_CAPTURE);
else answer = { memories: [{ text: "The widgets project deploys only on Tuesdays, a decision the team made.", tags: ["widgets"] }] };
process.stdout.write(JSON.stringify({ result: JSON.stringify(answer) }));
