AgentBus by David Kaulig, MIT licensed.

Vendored runtime from the supplied agentbus-main archive, reviewed September 6, 2026.
Original LICENSE retained. Installers, remote package descriptors, setup scripts and documentation are excluded.
AgentPier adapters bind peers to private launch records, scope buses to canonical project directories, and use target-profile wake settings.

The OpenCode plugin adapter, its wake socket (`agentpier/socket.js`) and the `oc-sock` wake are removed: AgentPier registers an OpenCode 2 session from the host and wakes it through its server.

AgentPier wake hints carry message references so delayed nudges can be correlated with already acknowledged batched inbox reads without replaying messages.

AgentPier send budgets read sender, pair and reply-chain counts from the queue (`sentSince`, `replyDepth`, sender index), and wake hints ask every runtime to reply only when needed.
The legacy vendored send path (`core/send.js`, used by `mcp/tools.js` and the standalone `agentpier/mcp.js` server) is not budgeted; only pre-broker processes use it. Current sessions send through the AgentPier broker.

AgentPier Claude wakes attest the sending session's permission class (`from-mode` `bypass` or `prompting`) instead of a fixed `prompting`, because Claude Code holds cross-session messages whose class differs from its own.

The AgentPier broker no longer wakes peers through the vendored `trustedNudge` (`agentpier/runtime.js`), which reads the Codex binary, the Codex home and the Claude sessions folder from the launch record in the project's bus folder. It uses its own `trustedNudge` in `server/features/agentbus/agentbus-runtime.js` with the launch the server keeps for itself (`sessions/<id>/active.json`). The vendored function is unchanged and only the legacy in-session helpers use it.
