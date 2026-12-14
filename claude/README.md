# Engram for Claude Code

The counterpart of [`../pi`](../pi): memory built into Claude Code rather than
an MCP server the model has to remember to use. It needs only a Claude
subscription for its model work.

- **Auto-recall.** Each prompt is searched for, Haiku picks the memories that
  bear on it, and they're added to the conversation. Expect a few seconds a
  prompt.
- **Auto-capture.** As a session grows, before compaction and when it ends,
  Haiku reads what's new and keeps the little worth keeping. `claude -p` and SDK
  sessions aren't captured.
- **Tools.** engram-mcp's tools; `remember` skips what's already stored and
  merges updates into your own older memories.
- **Skills.** The spaces' skills are linked into `~/.claude/skills`, and edits
  to them are saved back.

Haiku is run with `claude -p`, on the account Claude Code is signed in to.
Agent identities and the lounge aren't supported yet.

## Install

Set up engram first (see the [main README](../README.md)): `engram login`, and
Ollama with your space's embedding model, which engram-mcp uses to embed
memories and searches. Node 22.18 or later is needed.

```bash
nix profile install github:haileyok/engram-garden
claude plugin marketplace add haileyok/engram-garden
claude plugin install engram@engram-garden
```

The plugin shares code with `pi-engram`, and finds it in the Nix profile (pi
itself isn't needed). Without Nix, set `CLAUDE_ENGRAM_PKG` to the `pi/engram`
directory of a checkout.

If `engram` is also configured as an MCP server, or the Engram connector is on
in claude.ai, turn it off: this replaces it.

## Settings

`~/.claude/engram.json`, every field optional:

```json
{
  "autoRecall": true,
  "autoCapture": true,
  "model": "haiku",
  "captureSpace": "coding-agents",
  "captureMax": 3,
  "captureMinChars": 40000,
  "captureExitMinChars": 3000,
  "offDirs": ["~/work"]
}
```

Recall sends your prompts, and capture what it learns from the conversation, to
your Engram appview and space. In `offDirs` (and everywhere with
`CLAUDE_ENGRAM=0`) neither happens; the tools and skills stay.

Errors and captured memories are logged in `~/.local/state/claude-engram/log`,
and memories replaced by a merge are kept in `forgotten.jsonl` beside it.

Capture reads Claude Code's transcript files, whose format isn't a stable
interface: if it changes, `entries` in `lib.mjs` is what needs updating.

## Development

```bash
node --test claude/test/*.test.mjs
```
