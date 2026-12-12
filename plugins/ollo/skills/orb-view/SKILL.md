---
name: orb-view
description: Start Ollo, a live, read-only localhost page that draws one Claude Code session as an amber agent orb. The session sits at the core, nested sessions and subagents orbit it as satellites and moons, every tool call lands as an arc on its connector, and an event terminal streams what happened. Use when the person runs /ollo, asks to watch their agents, wants a live visual of the Office or of nested agents, or asks to open the orb. Claude desktop app on macOS.
---

# Ollo

A zero-dependency Node server (`scripts/server.js`) and one page (`scripts/index.html`), built the same way as the Office View.

The server only **reads**:
- the desktop app's session metadata in `~/Library/Application Support/Claude/claude-code-sessions` (titles, nesting, permission mode, connector names);
- each session's transcript tail in `~/.claude/projects`;
- each session's subagent transcripts and their `.meta.json` in `~/.claude/projects/<project>/<session>/subagents`;
- MCP server **names only** from Claude Code's config: `~/.claude.json` (`mcpServers`, top level and for the session's folder), the session folder's `.mcp.json`, `~/.claude/settings.json` and the folder's `.claude/settings.json` (`enabledPlugins`), `~/.claude/plugins/installed_plugins.json`, and each enabled plugin's `.mcp.json` / `.claude-plugin/plugin.json`. Env values, headers, args, tokens and URLs are dropped as soon as a file is parsed and are never kept or sent.

It never writes anything, never messages anyone, and never approves anything.

## Start it

1. Work out the settings:
   | Variable | What it is | Default |
   |---|---|---|
   | `ORB_ROOT_ID` | The session at the core (`local_…`) | the newest live `Michael · …` session active in the last 6 hours, else the newest active session |
   | `ORB_HIDE` | Comma-separated session ids never shown | none |
   | `PORT` | Server port | `4848` |
   | `ORB_LAN` | On by default: it also listens on the Wi-Fi (phone or TV). `0` keeps it on this Mac only. | on |
2. If something already answers on the port (`curl -s -o /dev/null -w '%{http_code}' http://localhost:4848/api/state`), reuse it. Otherwise run the server in the background, never in the foreground:
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/orb-view/scripts/server.js"
   ```
   To center it on the session you are in, pass its id: `ORB_ROOT_ID=<local_… id> node …`. The page also has a picker for every live top-level session, and `?root=<local_… id>` in the URL does the same.
3. Every time it starts, give the person both links and the one-line notice, with no asking step:
   - on the Mac: `http://localhost:4848`
   - on the network: `http://<LAN IP>:4848`. The server prints it on start; if you reused a running server, get the IP with `ipconfig getifaddr en0` (or `en1`).
   - then this line, as is: "The network link shows session titles, tool names, file names and message text to anyone on the same Wi-Fi, so use `ORB_LAN=0` on shared or public networks."

   If the server was started with `ORB_LAN=0`, give only the Mac link.
4. Optional URL parameters: `?root=<session id>` picks the core; `?log=1` opens the event terminal.
5. Zooming: the person can double-click a session satellite to zoom into its own orb, then use the breadcrumb, Escape or the browser's back button to come out. A `?root=` link to a nested session opens zoomed in, with the breadcrumb built from its parents.

## Who appears

The core is the chosen session. In orbit:
- **Satellites with a dotted outer ring**: sessions started from it (`start_session`, Office hires), down the chain. A hire's own subagents and hires orbit it as moons.
- **Plain satellites and moons**: subagents (Agent tool calls) of any of those sessions, nested as deep as they go.

Archived sessions, `ORB_HIDE` ids and sessions quiet for over 3 hours leave the orb. A finished subagent reports back with a pulse and disappears.

## What the orb means (keep it truthful)

| On screen | Means |
|---|---|
| Arc on a connector's sector | a real tool call, live until its result comes back |
| Arc distance from the core | reach: make locally, read, change shared systems, message people |
| Red arc with an X, X on a port | that call returned an error |
| Helper with three turning ticks | its transcript was written in the last 30 s (sessions) or 90 s (subagents) |
| Dim helper, dashed helper | idle (quiet 30 s to 15 min), away (15 min to 3 h) |
| Blue helper, blue core halo | waiting on the person: an open AskUserQuestion or ExitPlanMode, or a wrap-up question nobody has answered |
| Plan rings in the core | the core session's own task list (`update_plan`), steps done and in progress |
| Silver orb | the core session is in plan mode (read only); amber is any other permission mode |
| Beads on the time ring | helper launches and triggers below the horizon (past), wake-ups above it (future) |
| `you` lines in the terminal | approvals the person gave by hand, read after the fact |

The server cannot see a permission prompt while it is open, only the decision once made. Approvals happen in the app, never in the orb.
