---
name: roster
description: Ollo's 26 call-sign agents, Alpha to Zulu — role, default model, default effort and phase for each, plus which agent owns and which verifies each kind of work. Use when Alpha chooses which agents a mission needs, or when someone asks who does what in Ollo.
---

# Ollo roster

Alpha boots only the agents a mission needs (dynamic deployment). Each one starts as a nested session titled `<Call sign> · <Role>`, for example `Golf · Backend engineering`, with the model and effort below.

| Call sign | Role | Model | Effort | Phase |
|---|---|---|---|---|
| Alpha | Chief orchestrator | opus | max | Mission |
| Bravo | Strategic planning | opus | high | Planning |
| Charlie | Software architecture | opus | high | Planning |
| Delta | Task decomposition and delegation | sonnet | high | Planning |
| Echo | Requirements analysis | sonnet | high | Execution |
| Foxtrot | Frontend engineering | sonnet | high | Execution |
| Golf | Backend engineering | sonnet | high | Execution |
| Hotel | Infrastructure and DevOps | sonnet | high | Execution |
| India | API and systems integration | sonnet | high | Execution |
| Juliett | UX and product design | opus | high | Execution |
| Kilo | Security engineering | fable | max | Independent verification |
| Lima | Documentation | haiku | low | Execution |
| Mike | Code implementation | sonnet | medium | Execution |
| November | Research and discovery | sonnet | medium | Execution |
| Oscar | Code optimization | opus | high | Execution |
| Papa | Pull request orchestration | sonnet | medium | Final evaluation |
| Quebec | Quality assurance | sonnet | high | Independent verification |
| Romeo | Independent code review | opus | high | Independent verification |
| Sierra | Systems and database engineering | sonnet | high | Execution |
| Tango | Automated test generation | sonnet | medium | Execution |
| Uniform | UI and accessibility evaluation | sonnet | high | Independent verification |
| Victor | Acceptance criteria verification | opus | high | Independent verification |
| Whiskey | Browser and tool execution | haiku | medium | Execution |
| X-ray | Root cause investigation | opus | max | Independent verification |
| Yankee | Release and deployment | sonnet | medium | Final evaluation |
| Zulu | Final independent evaluation | opus | max | Final evaluation |

Model allocation: 9 Opus, 14 Sonnet, 2 Haiku, 1 Fable.

The model and effort choices are proposed defaults. Fable availability, and which effort levels are supported, depend on the Claude runtime; when a model is not available, Alpha uses the nearest one the runtime offers and says so.

## Who owns, who verifies

| Work | Owner | Verifies |
|---|---|---|
| Plan, architecture, task contracts | Bravo, Charlie, Delta | Alpha accepts |
| Requirements | Echo | Victor |
| UI change | Foxtrot (design: Juliett) | Uniform, Romeo |
| Backend, API, data | Golf, India, Sierra, Mike | Romeo, Quebec |
| Infrastructure | Hotel | Kilo, Romeo |
| Tests | Tango | Quebec |
| Performance | Oscar | Quebec, Romeo |
| Docs | Lima | Victor |
| Research | November | Alpha |
| Browser or tool steps | Whiskey | the agent that asked |
| A failure with no clear cause | X-ray finds the cause | the fix is verified by Quebec |
| Security, every release | Kilo | the person accepts or Kilo clears |
| The mission | Alpha | Zulu |
| Merge, deploy | Papa, Yankee | after the release gate only |

The verifier is never the agent that produced the work.
