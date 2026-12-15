# Ollo

**Ollo** does two things when you run `/ollo`:

- **Orchestrates, with 26 bootable agents, Alpha to Zulu.** The session becomes **Alpha**, the chief orchestrator. It boots only the call-sign agents the mission needs, each as a nested session (`start_session`) titled like `Golf · Backend engineering` with that agent's model and effort, hands each a task contract (goal, area, done, ruled out), and checks their evidence before calling work done. It falls back to subagents only when the host cannot start nested sessions.
- **Shows it.** A live agent orb on `http://localhost:4848` draws the session at the core. Every session started from it and every subagent under those orbit it, nested as deep as they go. Each tool call lands as an arc on its connector: work on this Mac on the inner ring, work that reaches the world on the outer one. The view is read-only: it reads the desktop app's session metadata and transcripts on your Mac and writes nothing.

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
| Sphere in the middle | The core session: it turns faster and glows while it thinks or works |
| Inner ring | Tools that stay on this Mac: files, shell, builds, the iPhone simulator, schedules, servers that only run here |
| Outer ring | Tools that reach the world: GitHub, web, browsers, artifacts, and every connector your account provides |
| Arc beside a connector | A real tool call while it runs; longer means it has run longer |
| Arc sinking below its connector (3D) | A finished call. Depth is how long ago it ended; it fades after 90 seconds |
| A connector's icon | That tool is in use now, or you tapped it |
| Small orb with a letter | A call-sign agent, standing beside the tool it uses. Hoops show its model: one for Haiku up to four for Fable |
| Small orb with a dot | Any other session or subagent; one beside another agent was started by it |
| Wire cage with a letter | That agent is inside the tool, using it. Its outline unwinds into the cage on the way in and winds back up on the way out |
| Small bead on the left, near the core | An agent on standby: quiet for two minutes or more; dashed once it has been away |
| Dim or dashed agent | Idle, or away for longer |
| Blue | Waiting on you: an open question, a plan to approve, or an unanswered wrap-up question |
| Red with an X | That call or agent failed |
| Ring around the sphere | Remote Control is connected |
| Whole orb dim and still | Ollo's server has stopped answering; it wakes up again by itself |
| Silver orb | The core session is in plan mode; amber is any other permission mode |
| Tilted ring | Time: what just happened on one side of now, wake-ups and schedules on the other |

There is no text on the orb at rest. Tap or hover anything for its name.

**Moving around.** The view moves only under your hand: pinch or scroll to zoom, drag to pan, two fingers up or down to tilt, double-tap to reset. The buttons open the event log, switch between flat and 3D, and turn layers on or off. Tap a session to open its own orb; Escape, the breadcrumb or the back button comes back out.

## Settings

| Variable | What it is | Default |
|---|---|---|
| `ORB_ROOT_ID` | The session at the core (`local_…`) | The newest live `Michael · …` session active in the last 6 hours, else your newest active session |
| `ORB_HIDE` | Comma-separated session ids never shown | none |
| `PORT` | Server port | `4848` |
| `ORB_LAN` | On by default: the orb is also on the Wi-Fi for a phone or TV, and shows session titles, tool names, file names and message text to anyone on that network. `0` keeps it on this Mac only. | on |
| `ORB_IMAGES_LAN` | `1` also serves images that sessions show on the network link | off |

Run it without the plugin: `node skills/orb-view/scripts/server.js`.

## Showing things and moving the view from a session

The plugin starts a small local MCP server with two tools. They change nothing: the call itself, in the session's transcript, is what the orb reads.

- `ollo_view` moves the view: 2D or 3D, into a helper's orb and back up, layers on or off, the event log open or closed. Only the session at the core, or one above it, can move it, and a touch on the orb always wins.
- `ollo_show` puts an image in front of you: it strikes in at the front of the orb, then settles as a pin on the tool that made it. Tap the pin to see it again. Images a session sends you appear by themselves.

As Alpha, the orchestrator uses both on your behalf: it shows the visual results its agents bring back, and takes the view into an agent whose work is worth watching, then back up. You can also just ask any session: "show me that on the orb", "go into Golf", "switch to 3D".

New connectors and skills that appear mid-session get the same entrance as a shown image.

## Files

| File | What it does |
|---|---|
| `skills/orb-view/scripts/server.js` | Builds the orb's state from session metadata and transcripts; serves the page and `/api/state`. Node only, no dependencies |
| `skills/orb-view/scripts/ring.js` | Decides which ring each connector belongs to, where it sits and which icon it gets |
| `skills/orb-view/scripts/mcp.js` | The `ollo_view` and `ollo_show` tools, started by Claude Code with the plugin (`.mcp.json`). Node only, no dependencies |
| `skills/orb-view/scripts/public/` | The page: the orb, the session picker, the event log and the icons; polls once a second |
| `skills/orb-view/SKILL.md` | How Claude starts the view and what each signal means |
| `skills/orchestrator/SKILL.md` | How the core session coordinates: hand work to nested sessions, brief them, check their reports |
| `agents/*.md` | The 26 call-sign agents, Alpha to Zulu: role, default model and effort, done, and rules |
| `skills/roster/SKILL.md` | The roster table and who owns and verifies each kind of work |
| `commands/ollo.md` | The `/ollo` command: starts the view and the orchestrator mode |

## Limits

- Claude desktop app on macOS: a session with no desktop metadata cannot be the core.
- An open permission prompt cannot be seen; approvals show in the log after you make them.
- Calls shorter than the one-second poll may finish before their strand is drawn.
- Connectors come from what the session really has: remote connectors and their tools from the session's metadata, local and plugin servers from Claude Code's own config (names only), and anything else once a call uses it. A local server whose name is not a known service counts as "this Mac".
- Shown images stay on this Mac unless `ORB_IMAGES_LAN=1`, and only images in the session's working folder or Claude's temp folders, outside hidden folders, can be shown.
- The network link has no login: anyone on the same Wi-Fi who opens it sees the orb. Text that looks like a password, key or token is blanked, but titles, file names and messages are not.
