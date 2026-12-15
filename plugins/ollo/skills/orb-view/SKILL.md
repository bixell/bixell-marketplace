---
name: orb-view
description: Start Ollo, a live, read-only localhost page that draws one Claude Code session as an amber agent orb. The session sits at the core, nested sessions and subagents orbit it as satellites and moons, every tool call lands as an arc on its connector, and an event terminal streams what happened. Use when the person runs /ollo, asks to watch their agents, wants a live visual of the Office or of nested agents, or asks to open the orb. Claude desktop app on macOS.
---

# Ollo

A zero-dependency Node server (`scripts/server.js`, with `scripts/ring.js` for the connectors) and one page (`scripts/public/`). It opens flat; the 3D button tilts it.

The server only **reads**:
- the desktop app's session metadata in `~/Library/Application Support/Claude/claude-code-sessions` (titles, nesting, permission mode, connector names);
- each session's transcript tail in `~/.claude/projects`;
- each session's subagent transcripts and their `.meta.json` in `~/.claude/projects/<project>/<session>/subagents`;
- MCP server **names only** from Claude Code's config: `~/.claude.json` (`mcpServers`, top level and for the session's folder), the session folder's `.mcp.json`, `~/.claude/settings.json` and the folder's `.claude/settings.json` (`enabledPlugins`), `~/.claude/plugins/installed_plugins.json`, and each enabled plugin's `.mcp.json` / `.claude-plugin/plugin.json`. Env values, headers, args, tokens and URLs are dropped as soon as a file is parsed and are never kept or sent.

It never writes anything, never messages anyone, and never approves anything. Text that looks like a password, key or token is blanked before it reaches the page, and the rows that hold full prompts are skipped.

## Start it

1. Work out the settings:
   | Variable | What it is | Default |
   |---|---|---|
   | `ORB_ROOT_ID` | The session at the core (`local_…`) | the newest live `Michael · …` session active in the last 6 hours, else the newest active session |
   | `ORB_HIDE` | Comma-separated session ids never shown | none |
   | `PORT` | Server port | `4848` |
   | `ORB_LAN` | On by default: it also listens on the Wi-Fi (phone or TV). `0` keeps it on this Mac only. | on |
   | `ORB_IMAGES_LAN` | `1` also serves shown images on the network link | off |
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
5. Moving around: the view moves under the person's hand, or when any session or agent in the tree asks with `ollo_view` (below); a touch always wins. Pinch or scroll to zoom, drag to pan, two fingers up or down to tilt, double-tap to reset. Tapping a session satellite opens its own orb; the breadcrumb, Escape or the browser's back button comes out again. A `?root=` link to a nested session opens zoomed in, with the breadcrumb built from its parents.

## Moving the view and showing images from a session

The plugin also starts a small local MCP server (`scripts/mcp.js`, no dependencies) with two tools. They change nothing; the call itself, in the session's transcript, is what Ollo reads.
- `ollo_view` — `do`: `2d`, `3d`, `dive` (with `target`: a call-sign letter, helper name or session id), `up`, `top`, `layers` (with `on` / `off`), `log` (with `open`). Any session or agent in the tree can move the view; keep it rare (at most one change per hand-off). A touch on the orb wins.
- `ollo_show` — `kind: "image"`, `path` (png, jpg, gif or webp in the working folder or Claude's temp folder), `title`, `from` (the tool that made it), `seconds` (how long it holds large at the front: 3 to 120, default 15; longer for detail, and a touch on the orb sends it on early), `size` (`small` a thumbnail, `normal` the default large slot, `full` centred at about 90% of the screen with the orb dimmed behind it, one at a time). The image strikes in at the front of the orb, holds, and settles as a pin on that connector (else Files); tapping the pin shows it again.

Use them when the person asks ("show me that on the orb", "go into Golf"). An image a session sends the person with SendUserFile appears on the orb by itself. Shown images stay on this Mac; `ORB_IMAGES_LAN=1` also puts them on the network link, where anyone on the same Wi-Fi could see them.

## Who appears

The core is the chosen session. In orbit:
- **Session satellites**: sessions started from it (`start_session`, Office hires), down the chain. A hire's own subagents and hires orbit it as moons.
- **Plain satellites and moons**: subagents (Agent tool calls) of any of those sessions, nested as deep as they go.

Archived sessions, `ORB_HIDE` ids and sessions quiet for over 3 hours leave the orb. A finished subagent reports back and leaves.

Agents stand side by side next to the tool they use and make room for each other. A call-sign agent shows its letter; names appear only on a tap or hover.

## What the orb means (keep it truthful)

| On screen | Means |
|---|---|
| Inner ring of connectors | this Mac: files, shell, builds, the simulator, servers that only run here |
| Outer ring of connectors | the world: GitHub, web, browsers, artifacts, every connector the account provides |
| Arc beside a connector | a real tool call, live until its result comes back; longer means it ran longer |
| Wire cage with a letter | that agent is inside the tool, using it |
| Plain arc on the quiet ring, just inside the time ring | an agent on standby, quiet for two minutes or more |
| Arc sinking under its connector (3D) | a finished call; depth is how long ago it ended, gone after 90 seconds |
| A connector's icon | it is in use now (or was tapped) |
| Red arc with an X, X on a connector | that call returned an error |
| Hoops on an agent, one to four | its model: Haiku, Sonnet, Opus, Fable |
| Agent with three turning ticks | it is working |
| Dim agent, dashed agent | idle (quiet for a while), away (longer) |
| Blue agent, blue core | waiting on the person: an open question, a plan to approve, or an unanswered wrap-up question |
| Ring around the core sphere | Remote Control is connected |
| Whole orb dim and still | the server has stopped answering; start it again |
| Silver orb | the core session is in plan mode (read only); amber is any other permission mode |
| Tilted ring | time: what happened on one side of now, wake-ups and schedules on the other |
| `you` lines in the log | approvals the person gave by hand, read after the fact |

The server cannot see a permission prompt while it is open, only the decision once made. Approvals happen in the app, never in the orb.
