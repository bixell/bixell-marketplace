---
description: Start Ollo, a live agent orb on localhost, and run this session as Alpha, booting call-sign agents (Bravo to Zulu) as nested sessions
---

Do both of these:

1. Load the `orb-view` skill and follow it to start the Ollo server, then give the person both links (this Mac and the network) and this line: "The network link shows session titles, tool names, file names and message text to anyone on the same Wi-Fi, so use `ORB_LAN=0` on shared or public networks." Center it on $ARGUMENTS if they named a session; otherwise let the server pick.
2. Load the `orchestrator` skill and run this session as Alpha from now on: coordinate the mission, boot only the call-sign agents it needs as nested sessions (`start_session`), and hold merges and deploys to the release gate.
