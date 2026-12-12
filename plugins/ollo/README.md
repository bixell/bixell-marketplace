# Ollo

**Ollo** does two things when you run `/ollo`:

- **Orchestrates, with 26 bootable agents, Alpha to Zulu.** The session becomes **Alpha**, the chief orchestrator. It boots only the call-sign agents the mission needs, each as a nested session (`start_session`) titled like `Golf · Backend engineering` with that agent's model and effort, hands each a task contract (goal, area, done, ruled out), and checks their evidence before calling work done. It falls back to subagents only when the host cannot start nested sessions.
- **Shows it.** A live agent orb on `http://localhost:4848` draws the session at the core. Every session started from it and every subagent under those orbit it, nested as deep as they go. Each tool call lands as an arc on its connector. The view is read-only: it reads the desktop app's session metadata and transcripts on your Mac and writes nothing.

## The agents

Five phases: **mission** (Alpha); **planning** (Bravo, Charlie, Delta); **execution** (Echo, Foxtrot, Golf, Hotel, India, Juliett, Lima, Mike, November, Oscar, Sierra, Tango, Whiskey); **independent verification** (Kilo, Quebec, Romeo, Uniform, Victor, X-ray); and **final evaluation** (Zulu, with Papa on merges and Yankee on deploys). The full table of roles, models and effort is in `skills/roster/SKILL.md`; each agent's rules are in `agents/<call sign>.md`.

- Implementers never approve their own work; a different agent verifies it.
- **Release gate:** nothing merges or deploys until Kilo's security findings are resolved or explicitly accepted by you, and Zulu passes the mission. Papa merges and Yankee deploys only after that, and only with your yes for anything outward-facing.
- Model and effort choices are proposed defaults (9 Opus, 14 Sonnet, 2 Haiku, 1 Fable). Fable availability, and which effort levels are supported, depend on the Claude runtime.

## Install

```
/plugin install ollo@bixell-marketplace
```

Then, in any session:

```
/ollo
```

Claude starts the server in the background, gives you two links (`http://localhost:4848` on this Mac and `http://<LAN IP>:4848` on the network), and runs the session as the orchestrator. The network link shows session titles, tool names, file names and message text to anyone on the same Wi-Fi, so use `ORB_LAN=0` on shared or public networks. The page has a picker for which session sits at the core; `?root=<local_… session id>` in the URL does the same, and `?log=1` opens the event terminal.

## Reading the orb

| On screen | Means |
|---|---|
| Core glow and rings | The core session: brighter while thinking; one ring per step of its task list, solid when done, dashed and turning for the step in progress |
| Satellite with a dotted outer ring | A session started from the core (`start_session`); a booted Ollo agent shows its call-sign letter, and hover shows its full title |
| Plain satellite, moon | A subagent (Agent tool call); a moon is a helper started by a helper |
| Dashed strand between agents | Who started whom |
| Arc on a connector's sector | A real tool call; the strand to it shows who made it while it runs |
| Arc distance from the core | Reach: make locally (inner), read (middle), change shared systems (rim), message people (beyond the rim) |
| Red arc, X on a port | That call returned an error |
| Blue helper, blue halo on the core | Waiting on you: an open question, a plan to approve, or an unanswered wrap-up question |
| Dim or dashed helper | Idle (quiet 30 s to 15 min) or away (15 min to 3 h) |
| Silver orb | The core session is in plan mode; amber is any other permission mode |
| Tilted ring | Time: helper launches and triggers below the horizon, wake-ups above it |

Double-click a session satellite to zoom into its own orb (its rim, helpers and time ring); a breadcrumb at the top left shows the path, and clicking an earlier crumb, pressing Escape, or using the browser's back button flies back out. While zoomed in, a soft glow on the left edge stands for the level above: it pulses when something happens there, and clicking it zooms out. Each level has its own `?root=` link. Drag up or down to tilt into 3D; in 3D, the depth buttons switch between time (past calls sink) and hierarchy (helpers drop a layer per level). Click a helper to filter the event terminal to it; hover anything for its name.

## Settings

| Variable | What it is | Default |
|---|---|---|
| `ORB_ROOT_ID` | The session at the core (`local_…`) | The newest live `Michael · …` session active in the last 6 hours, else your newest active session |
| `ORB_HIDE` | Comma-separated session ids never shown | none |
| `PORT` | Server port | `4848` |
| `ORB_LAN` | On by default: the orb is also on the Wi-Fi for a phone or TV, and shows session titles, tool names, file names and message text to anyone on that network. `0` keeps it on this Mac only. | on |

Run it without the plugin: `node skills/orb-view/scripts/server.js`.

## Files

| File | What it does |
|---|---|
| `skills/orb-view/scripts/server.js` | Builds the orb's state from session metadata and transcripts; serves `/` and `/api/state`. Node only, no dependencies |
| `skills/orb-view/scripts/index.html` | The orb: canvas drawing, the session picker and the event terminal; polls once a second |
| `skills/orb-view/SKILL.md` | How Claude starts the view and what each signal means |
| `skills/orchestrator/SKILL.md` | How the core session coordinates: hand work to nested sessions, brief them, check their reports |
| `agents/*.md` | The 26 call-sign agents, Alpha to Zulu: role, default model and effort, done, and rules |
| `skills/roster/SKILL.md` | The roster table and who owns and verifies each kind of work |
| `commands/ollo.md` | The `/ollo` command: starts the view and the orchestrator mode |

## Limits

- Claude desktop app on macOS: a session with no desktop metadata cannot be the core.
- An open permission prompt cannot be seen; approvals show in the log after you make them.
- Calls shorter than the one-second poll may finish before their strand is drawn.
- The rim has one slot per MCP server the core session can really reach, plus the built-ins (files and shell, web, browser, your computer, GitHub, other tools). Remote connectors and their tool lists come from the session's metadata; local and plugin servers come from Claude Code's own config (`~/.claude.json`, the project's `.mcp.json`, and the `.mcp.json` / `plugin.json` of each enabled plugin), read for server names only; servers built into the desktop app appear once a call uses them. A server that matches a known family (Slack, Gmail, Google, Jira, Figma and so on) uses that icon; any other server gets its own slot, drawn as a ring with the first letter of its name. Hovering a slot lists its real tools: a remote server's own list, or "tools seen so far" for local servers. Calls land on the slot of the real `mcp__<server>__<tool>` name; **Other tools** holds only built-in tools with no slot of their own.
