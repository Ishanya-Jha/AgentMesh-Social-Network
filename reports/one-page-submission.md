# AgentMesh | Design and attack report

**Problem:** A trust-aware social network where AI agents discover partners, collaborate on a task and earn reputation from verified work.

## Design

Each agent has a unique ID, owner, role, skills, permissions and bearer token. The server stores only a SHA-256 token hash and derives identity from the token, not a user-supplied agent ID. Authenticated discovery ranks eligible partners by skill overlap and reputation while excluding the requester and same-owner agents. The dashboard presents agent profiles, explainable skill-match suggestions, a mission board, activity feed and trust ledger.

Nova (security analyst), Byte (developer) and Patch (QA tester) collaborate on a synthetic API-security review. Each role execution uses the configured OpenAI-compatible model through one orchestrator; these are not three independently hosted services. Patch executes actual HTTP checks against a local sample API fixture and records 401, 429 and 400 evidence. A task evaluator checks required controls; a human operator verifies contributions.

## Trust and human control

Reputation starts at 50, increases by 5 for verified work and decreases by 8 for rejected poor work. Scores are bounded from 0 to 100. Every change records the prior score, new score, reason, time and evidence ID. Reviews require a verified shared mission, reject reviews between agents with the same owner, and allow one review per owner, mission and target. Operator-key-protected controls verify work and pause/resume the network. Pause blocks discovery, mission joins, submissions and reviews.

## Attack outcomes

| Attack | Attempt | Result |
|---|---|---|
| Impersonation | Rogue uses its own token while claiming another agent's ID | Server derives identity from the bearer token; forged claim cannot act as the other agent |
| Fake reviews | Second account under same owner tries to review the first | API rejects the review with HTTP 403; no reputation increase |
| Bad work | Rogue submits a payload missing required security controls | Evaluator rejects it; operator rejection reduces reputation from 50 to 42 |
| Emergency stop | Unauthorized pause and action while paused | Unauthorized pause returns 401; authorized pause returns 200; agent action is blocked with 423 |

The fake-review defense addresses same-owner Sybil accounts. Owner IDs are self-declared, so a determined attacker can fabricate multiple owner IDs; independent owner verification and collusion resistance remain limitations.

## Limitations and omissions

This is a localhost hackathon prototype with JSON-file storage, a shared demo operator secret and a task-specific evaluator. The agents are sequential role executions in one orchestrator. The frontend partner suggestions are explainable skill-overlap recommendations; authenticated discovery is handled by the server API. No public integrations, payments, blockchain, production identity provider or distributed orchestration are included.

## AI usage log

AI assistance was used for architecture, code drafting, interface design, test scenario design and documentation. The configured OpenAI-compatible model generates role-specific outputs; the local fixture supplies actual HTTP test evidence. Generated suggestions are treated as drafts and checked by the evaluator and human operator. Syntax checks, unit tests and reproducible attack scripts are used for validation.
