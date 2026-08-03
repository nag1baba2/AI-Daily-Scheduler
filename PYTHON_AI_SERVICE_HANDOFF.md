# Handoff: split AI logic into a Python service

Paste this whole file into a new conversation to continue. It's the context needed to
build a Python microservice that takes over the AI/LLM logic in the DoIt app, while
Node keeps auth/CRUD/DB.

## Read this first: do NOT start with the Python split

**Also read `DESIGN.md` in this repo before touching anything.** It has the full
locked architecture and a build order (section 9) that is at **Step 5 of 7**:

- ✅ Step 1 — event types, adaptive task form, document attachment
- ✅ Step 2 — prep plan entity (exam/interview extraction)
- ✅ Step 3 — prep pages
- ✅ Step 4 — coverage rules (no double-planning)
- ✅ Step 5 — routine anchors (sleep/meals) + overlap validation
- ⬜ **Step 6 — hourly calendar rendering** (data stays exact times; display becomes
  an hourly grid with proportional block sizing)
- ⬜ **Step 7 — rename `subjects`/`syllabus_topics` → `prep_areas`/`prep_items`**
  (cosmetic, deliberately last, touches Phases 3–6's tables)

**Decision made: do Step 6 and Step 7 first, in Node, before starting the Python
split described below.** Reason: Step 7 renames tables that the Python port would
otherwise reference by their old names, and Step 6 changes rendering logic that
would need porting twice if done after the split. Only start the Python work once
Steps 6 and 7 are done and verified.

There's also a **Phase 7 ("Learning")** from the original phase roadmap — deferred
indefinitely, not written up anywhere, needs real usage history to be worth
building. Don't start it unless the user explicitly asks.

---

## Once Steps 6–7 are done: the Python split

## What DoIt is

A universal task planner (originally a student exam planner, generalized to also
handle interviews, deliverables, appointments, etc. — see `DESIGN.md` in this repo
for the full locked design). Stack: Node/Express + MySQL backend, vanilla JS
frontend, Groq for LLM calls, local sentence-transformers for embeddings.

Everything through Phase 6 + Steps 1–5 of the universal redesign is built and
verified. `DESIGN.md` has the full architecture; this doc is scoped specifically to
the Python split.

## The decision already made

User wants **all AI logic** (embeddings, document interpretation, prep extraction,
agent tool-calling loop) moved to a Python microservice. Node keeps auth, CRUD, and
all database access. This was a deliberate choice, explicitly reversing an earlier
decision to keep embeddings Node-native (`@huggingface/transformers`) to avoid a
two-process setup — the user now wants the split anyway.

## Architecture: Python = brain, Node = hands

The agent's tools (`get_pending_todos`, `find_free_time_slots`, etc.) all run SQL
against MySQL. Since Node keeps the DB, the Python agent loop can't execute tools
itself — it has to ask Node to run them and get JSON back. So:

- Python decides *what* to call (talks to Groq, parses tool_calls)
- Node executes tools against MySQL and returns results
- Python feeds results back to Groq, repeats, returns the final plan/answer to Node
- Node's public API is unchanged from the frontend's point of view — it just proxies
  the AI-related endpoints to Python internally

## File plan

### New: `ai-service/` (Python, FastAPI)
```
ai-service/
  main.py                    FastAPI app, mounts routers
  requirements.txt           fastapi, uvicorn, sentence-transformers, torch, httpx
  embeddings.py              ports backend/embeddings.js
  document_interpreter.py    ports backend/documentInterpreter.js
  prep_extractor.py          ports backend/prepExtractor.js
  agent.py                   ports backend/agent.js (the tool-calling loop)
  tools_client.py            HTTP client that calls back into Node to run a tool
  .env                       GROQ_API_KEY, NODE_INTERNAL_URL, INTERNAL_SECRET
```

### Node — modified
| File | Change |
|---|---|
| `backend/routes/documents.js` | Keep text extraction (file parsing, not AI) in Node. Interpretation + embedding calls become `fetch()` to the Python service |
| `backend/routes/prep.js` | `/extract` and `/suggest-links` call Python instead of local modules |
| `backend/routes/agent.js` | `/plan` and `/ask` call Python's `/agent/plan`, `/agent/ask` |
| `backend/routes/schedule.js` | Document-context retrieval calls Python's `/embed` |
| `backend/agentTools.js` | Schemas move to Python; implementations stay in Node but become HTTP-callable |
| **new** `backend/routes/internalTools.js` | Exposes each tool as an internal endpoint, protected by a shared secret (not a user JWT) |
| `backend/server.js` | Mounts `internalTools.js` |
| `backend/package.json` | Remove `@huggingface/transformers` |
| `backend/.env` | Add `AI_SERVICE_URL`, `INTERNAL_API_SECRET` |

### Node — deleted (logic moves to Python)
`backend/embeddings.js`, `backend/agent.js`, `backend/documentInterpreter.js`,
`backend/prepExtractor.js`

### Unchanged
- `backend/priorityEngine.js`, `backend/coverage.js` — pure logic, no LLM
- `backend/documentExtractor.js` — PDF/docx parsing, not AI
- All CRUD routes (auth, tasks, subjects, exams, syllabus, timetable, routine)
- Entire frontend — only talks to Node's public API, never knows Python exists

## Known bugs already found and fixed once in the Node version — port the fixes, not just the logic

These were each found by actually testing, not by inspection. The Python port needs
the same fixes or the same bugs will reappear:

1. **Groq rejects `tools` + `response_format: json_object` together.** Put the JSON
   schema in the system prompt instead, only fall back to a second JSON-mode call if
   the reply isn't valid JSON.
2. **`llama-3.3-70b` fails tool-calling with this tool set (0/4 in testing).**
   `openai/gpt-oss-120b` works reliably (4/4). Use different models for tool-calling
   vs plain generation.
3. **Optional tool parameters must accept `null` explicitly** (`type: ["string",
   "null"]`) — models routinely pass null for unused optional args, and Groq
   validates strictly.
4. **Malformed tool-call syntax is stochastic** (`<function=name {...}>` instead of
   proper JSON) — retry 2-3 times rather than failing.
5. **Groq free tier is 8000 tokens/min** for tool-capable models — expect 429s under
   repeated testing, need retry-with-backoff using the `Retry-After` the API gives.
6. **No single schedule block should exceed ~4 hours** — a bad `estimated_duration`
   on a task (e.g. 1440 minutes) will otherwise consume the whole day even when told
   not to in the prompt. Enforce this in code, not just the prompt.
7. **MySQL `UPDATE ... SET a = a + 1, b = CASE WHEN a >= x` evaluates left-to-right
   against already-updated values** — don't add 1 twice.
8. **Ambiguous column names in joined UPDATEs** — qualify every column
   (`i.status`, not `status`) when two joined tables share a column name.
9. **Time ranges crossing midnight** (sleep 23:00–06:30) break naive string
   comparison — expand into two same-day segments before comparing.

## Cost/complexity already flagged to the user

- 4 processes in dev now (MySQL + Node + Python + static server)
- Extra network hop per tool call (Python → Node → MySQL → Node → Python)
- Python service down = all AI features down even if Node/MySQL are fine
- This is a real, valid production pattern — just not free

## Suggested build order

1. Python service skeleton + `/embed` only, Node's `embeddings.js` calls it — smallest
   possible slice, proves the wiring works
2. Port `document_interpreter.py`, wire `routes/documents.js` to it
3. Port `prep_extractor.py`, wire `routes/prep.js` to it
4. Build `internalTools.js` in Node + `tools_client.py` in Python, port `agent.py`,
   wire `routes/agent.js` to it — the biggest and riskiest piece, do it last
5. Re-run every verification from Steps 4–6 of the original build through the new
   Python path (coverage rules, rate-limit handling, malformed tool calls, the
   4-hour cap) — don't assume porting the code ported the behavior
