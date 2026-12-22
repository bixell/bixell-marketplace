# Ollo

**Ollo** does two things when you run `/ollo`:

- **Orchestrates, with 26 bootable agents, Alpha to Zulu.** The session becomes **Alpha**, the chief orchestrator. It boots only the call-sign agents the mission needs, each as a nested session (`start_session`) titled like `Golf · Backend engineering` with that agent's model and effort, hands each a task contract (goal, area, done, ruled out), and checks their evidence before calling work done. It falls back to subagents only when the host cannot start nested sessions.
- **Shows it.** A live agent orb on `http://localhost:4848` draws the session at the core. Every session started from it and every subagent under those orbit it, nested as deep as they go. Each tool call lands as an arc on its connector: work on this Mac on the inner ring, work that reaches the world on the outer one. The view only watches: it reads the desktop app's session metadata and transcripts on your Mac and never writes to a session. The only files it ever writes are its own two, and only if you use hands control (below): a screenshot of the orb, and whether hands control is switched on.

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
| Small open hand beside the view buttons | A phone or watch is linked through hands control (below), which is off unless you switched it on |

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
| `ORB_HANDS` | Hands control (below). Unset: off until you switch it on in Layers, on the Mac's own orb page. `0`: off, and no switch. `1`: always on, and no switch. | unset |
| `ORB_DATA` | The folder Ollo saves in: screenshots and the hands switch | `~/Library/Application Support/Ollo` |

Run it without the plugin: `node skills/orb-view/scripts/server.js`.

## Showing things and moving the view from a session

The plugin starts a small local MCP server with two tools. They change nothing: the call itself, in the session's transcript, is what the orb reads.

- `ollo_view` moves the view: 2D or 3D, into a helper's orb and back up, layers on or off, the event log open or closed. Any session or agent in the tree can move it, and a touch on the orb always wins.
- `ollo_show` puts an image in front of you: it strikes in at the front of the orb, then settles as a pin on the tool that made it. Tap the pin to see it again. Images a session sends you appear by themselves.

As Alpha, the orchestrator uses both on your behalf: it shows the visual results its agents bring back, and takes the view into an agent whose work is worth watching, then back up. You can also just ask any session: "show me that on the orb", "go into Golf", "switch to 3D".

New connectors and skills that appear mid-session get the same entrance as a shown image.

## Hands control (off until you switch it on)

Ollo can take view commands from a phone or watch on the same Wi-Fi: a companion app watches your hands through the phone's camera and moves the orb as you gesture. **The companion phone app is not publicly available**, so for nearly everyone this stays off, and nothing else in Ollo needs it.

- **Off until you switch it on.** While it is off, a device that asks learns only that Ollo is there (its version and this Mac's name) and that hands control is off; every other hands address answers "not found". Nothing appears on the orb when something asks: the request could be from anything on the Wi-Fi.
- **Switching it on.** Open the orb on the Mac itself (`http://localhost:4848`), open **Layers**, and turn on **Hands control**. It works at once, with no restart, and it is remembered across restarts and plugin updates. The server takes the switch only from a request that reaches it over the Mac's own loopback address, names `localhost` as the page it comes from, and carries none of the headers a proxy adds. That refuses a device on the Wi-Fi, the network link, a page of another site, and a reverse proxy or HTTP tunnel that names itself in such a header. It is not proof that the request is yours. Anything that runs on the Mac can imitate the page: a program of yours, one under another account, a sandboxed app, a container that reaches the Mac's loopback. So can a client behind a plain TCP forward set up on the Mac (`ssh -L` or `-R`, `socat`), which adds no header. If the Mac is shared, or you forward this port anywhere, the switch is open to whoever is at the other end. If your choice cannot be saved, the switch still works until Ollo stops, the answer saved before is removed so that the next start comes up off, and the page tells you whenever the next start will not be what you just chose.
- **What a phone on the same Wi-Fi can do while it is on:** see the list of sessions the orb offers (their titles, which the network link shows anyway) and link to one; switch between 2D and 3D; go into a helper and back out; open and close the layers and log panels; zoom; turn the scene; ask for a screenshot of the orb; and send what its camera makes of your hands and face (joint positions and a few numbers, never a picture), of which only the latest is kept, in memory. It can be read only over the Mac's loopback address, by the same rule as the switch, with the same limits to what that keeps out.
- **What it cannot do:** anything to a session. Nothing a device sends is passed to Claude, written to a transcript, used as a file name or run. It cannot answer or approve anything, start or stop anything, or read a file. It cannot supply the picture for a screenshot: the orb page open on the Mac itself takes it, and with no such page open there is no screenshot. It cannot switch hands control on or off.
- **There is no login.** While it is on, any device on the same Wi-Fi can do the above, not only your phone, so leave it off on shared or public networks. `ORB_LAN=0` keeps everything on this Mac.
- **Screenshots** are saved as `ollo-<date>-<time>.png` in `~/Library/Application Support/Ollo/shots`, because the plugin's own folder is replaced on every update. `ORB_DATA=<folder>` names another place. At most 50 are kept: past that the oldest are deleted, but never one younger than a day. While 50 from the last day are there, a new screenshot is refused and the device is told so, until the oldest of them is a day old or you clear some out; so a device that keeps asking cannot push your recent screenshots out. Whether hands control is switched on is kept in the same Ollo folder, as `hands-plugin-<port>.json`. Those two are the only things Ollo ever writes.
- `ORB_HANDS=0` turns hands control off and removes the switch; `ORB_HANDS=1` keeps it on.

Limits the server enforces:

| What | Limit |
|---|---|
| A command | 8 KB of JSON; 60 a second for a device and 240 a second for an address; a command sent twice within 10 seconds counts once |
| A device's name for itself | 1 to 40 characters and 200 bytes; control characters are removed, and it is never taken for your word |
| A link | Ends 6 seconds after the device's last command (its "hello", sent every 2 seconds, counts); at most 8 devices on one session |
| Hand tracking | 16 KB a frame; 15 a second for a device (120 for an address); only the latest frame is kept, in memory |
| A screenshot | Asked for at most once every 2 seconds and 20 times in 10 minutes; a real PNG of at most 8 MB; taken and sent by the orb page on the Mac itself, never by a device on the Wi-Fi; 50 are kept, none younger than a day is deleted, and a new one is refused while 50 from the last day are there |
| Event streams | 12 for a session and 48 in all; from other addresses 4 each, 8 for a session and 32 in all, so the Mac's own pages always find one; a stream nobody reads is dropped once 64 KB waits for it |
| Kept in memory | The last 50 commands and the latest frame for a session; gone when Ollo stops, and at once when hands control is switched off |
| The switch | Only over the Mac's loopback address, as the orb's own page (above: what that does and does not keep out); 5 a second, counted apart from everything devices send, so no flood of devices can hold it up |
| Connections (to Ollo as a whole, hands control on or off) | 160 at once; from addresses other than the Mac's loopback 32 each and 96 together. When all 160 are taken, a new connection takes the place of the oldest one that has made no request Ollo accepts, so neither the Wi-Fi nor a page of another site open in a browser on the Mac can keep the orb's own page, or its switch, out; a program on the Mac that makes accepted requests on every connection still can; one on which nothing moves for 10 seconds is closed (an answer that stopped being taken: within 20), and one that keeps asking without taking its answers is closed at once |
| Other sites | A page of another site can neither post to it nor read from it: there are no cross-site headers, a request that a browser marks as another site's is refused, and bodies must be JSON (a screenshot: PNG) |

## Files

| File | What it does |
|---|---|
| `skills/orb-view/scripts/server.js` | Builds the orb's state from session metadata and transcripts; serves the page and `/api/state`, and takes hands commands when hands control is switched on. Node only, no dependencies |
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
- Hands control has no login either: while it is switched on, any device on the same Wi-Fi can move the view and ask for a screenshot. It is off until you switch it on, it never reaches a session, and its phone app is not publicly available.
- A screenshot is only taken while the orb is open on the Mac itself at `http://localhost:4848`; the same page opened by the Mac's network address takes none and shows no switch.
- "On the Mac itself" means over the Mac's loopback address with no proxy header, and no more than that. A program under another account, a sandboxed app, a container, or a client behind a plain TCP forward set up on the Mac (`ssh -L` or `-R`, `socat`) counts as the Mac: it can use the hands switch, send the picture for a screenshot that was asked for, and read the latest hand tracking.
