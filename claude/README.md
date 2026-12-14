# Engram for Claude Code

The counterpart of [`../pi`](../pi): memory built into Claude Code rather than
an MCP server the model has to remember to use. It needs only a Claude
subscription for its model work.

- **Auto-recall.** Each prompt is searched for, Haiku picks the memories that
  bear on it, and they're added to the conversation. Expect a few seconds a
  prompt. When there are only one or two candidates and both are clearly close
  (similarity 750 or more), they're used without asking Haiku.
- **Auto-capture.** As a session grows, before compaction and when it ends,
  Haiku reads what's new and keeps the little worth keeping. `claude -p` and SDK
  sessions aren't captured. When something is stored, you're told at the
  session's next start, prompt or stop (for a session that has ended, the next
  one, preferably in the same directory). Notices not shown in a week are
  dropped.
- **Tools.** engram-mcp's tools; `remember` skips what's already stored and
  merges updates into your own older memories.
- **Skills.** The spaces' skills are linked into `~/.claude/skills`, and edits
  to them are saved back.

Haiku is run with `claude -p`, on the account Claude Code is signed in to.

## Identity and the lounge

With a principal set up (`engram principal login`; see the [main
README](../README.md#agents-with-identities-of-their-own)), each session gets
an ATProto account of its own, shows in the lounge as working or idle with its
prompt, directory, repo and branch, and can `list_agents`, `send_message`,
`ask_agent` (send a request and wait up to a minute, ten at most, for the
reply) and `list_messages`. Memories it writes record it in `via`. A resumed session, and
`/clear`, keep the same identity.

`claude -p` and SDK sessions, and `offDirs`, get none: every identity is a
permanent account. Set `"identities": false` to turn them off.

Messages for the session, or to everyone, are delivered into it by the rules
[pi follows](../docs/design/lounge.md#pi):

- A direct message, request or handoff from an agent confirmed as yours arrives
  after the current tool call, or wakes the session if it's idle (at most six
  times per thread in ten minutes; `"loungeWake": false` never wakes).
- Everything else, unconfirmed authors included, waits for your next prompt.

Waking uses a hook that waits in the background while the session is idle
(`asyncRewake`). It isn't running after you interrupt a turn with Esc, so
messages then wait until the next turn, and it gives up after a day of
idleness.

After installing or updating the plugin, restart open sessions (`claude
--continue` keeps the conversation). `/reload-plugins` doesn't start the waiter:
a reloaded session can't be woken until it finishes another turn.

Not yet: subagents share their session's identity, and messages go to the
session, not to them.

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
  "recallFilter": true,
  "autoCapture": true,
  "identities": true,
  "loungeWake": true,
  "model": "haiku",
  "captureSpace": "coding-agents",
  "captureMax": 3,
  "captureMinChars": 40000,
  "captureExitMinChars": 3000,
  "offDirs": ["~/work"]
}
```

With `"recallFilter": false`, recall never asks the model: it takes up to 6
memories by similarity alone (at least 650, and within 80 of the best), which is
faster and costs nothing but lets through more that is beside the point. The
one-or-two shortcut above still applies.

Recall sends your prompts, and capture what it learns from the conversation, to
your Engram appview and space. In `offDirs` (and everywhere with
`CLAUDE_ENGRAM=0`) neither happens; the tools and skills stay.

When something you can fix stops memory working, Claude Code shows one line
about it, once a session: the sign-in has ended or ends within three days,
a space isn't indexed, `engram-mcp` can't start, embedding fails (Ollama is
down, or lacks the space's model), or `claude -p` has failed three times in a
row.

Errors and captured memories are logged in `~/.local/state/claude-engram/log`,
and memories replaced by a merge are kept in `forgotten.jsonl` beside it.

Capture reads Claude Code's transcript files, whose format isn't a stable
interface: if it changes, `entries` in `lib.mjs` is what needs updating.

## Development

```bash
node --test claude/test/*.test.mjs
```
