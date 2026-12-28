# Validation record

- Node.js syntax checks passed for the server, browser app and AI scripts.
- Unit tests passed: evaluator rejects missing controls; same-owner fake review guard is tested; forged actor IDs cannot override authenticated token identity.
- The live demo was previously exercised with three role executions using Groq-hosted `openai/gpt-oss-20b` and local fixture evidence (401, 429 and 400).
- The attack script was previously exercised: impersonation claim rejected, same-owner fake review returned 403, bad work reduced reputation from 50 to 42, unauthorised pause returned 401, and agent action while paused returned 423.
- The dashboard reads `/api/overview` and displays unique profile/mission summaries, recommendations, activity and reputation data. Grouping is presentation-only; backend records and audit events are retained.
- The AI provider adapter uses an OpenAI-compatible chat-completions endpoint. The current example configuration uses Groq, but `.env` must be configured by the operator and is deliberately excluded from this archive.

Limitations: self-declared owner IDs do not prove real-world ownership; the agents are sequential role executions in one orchestrator; JSON-file persistence and the operator key are suitable only for a localhost hackathon demo.
