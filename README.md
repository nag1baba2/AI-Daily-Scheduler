# DoIt — AI Daily Scheduler

A task and exam-prep planner with an AI agent that plans your schedule, tracks
syllabus coverage, and answers questions about your uploaded documents.

## What it does

- **Tasks & events** — one unified task list; events (exams, interviews,
  deliverables, routines) can carry a full prep plan.
- **AI agent** — a tool-calling agent (Groq `gpt-oss-120b`) that reads your
  pending tasks, free time, and prep coverage, then proposes or answers
  questions about your schedule. It decides which tools to call rather than
  following a fixed script.
- **Document intelligence** — upload a syllabus, timetable, or assignment
  (PDF/DOCX/TXT/CSV/XLSX); it's parsed, embedded locally, and searchable by
  the agent via RAG — nothing is saved until you confirm what was read.
- **Coverage-aware scheduling** — tracks which syllabus topics are actually
  covered by completed sessions (not just planned ones) so the planner
  doesn't double-schedule or silently skip material.
- **Timetable & routine support** — recurring commitments factor into free-time
  detection so generated plans don't collide with fixed obligations.

## Stack

| Layer | Tech |
|---|---|
| Backend | Node.js, Express, MySQL (`mysql2`) |
| Auth | JWT, bcrypt |
| AI | Groq API (chat + tool-calling), local embedding model (`@huggingface/transformers`) |
| Documents | `pdf-parse`, `mammoth` (.docx), `xlsx` |
| Frontend | Static HTML/CSS/JS (no framework) |

## Project structure

```
backend/
  server.js            Express entry point, route mounts
  db.js                 Schema + migrations (auto-run on boot)
  agent.js               Tool-calling agent loop
  agentTools.js         Tool definitions the agent can call
  aiPlanner.js           Single-shot plan generation (non-agentic fallback)
  coverage.js            Syllabus coverage tracking
  documentExtractor.js  File → text extraction
  documentInterpreter.js Text → structured prep data
  embeddings.js          Local embedding + RAG search
  routes/                 REST endpoints (auth, tasks, schedule, documents, agent, prep, routine, timetable)
*.html, app.js, style.css   Frontend
```

## Setup

1. **Install dependencies**
   ```bash
   cd backend
   npm install
   ```

2. **Configure environment** — create `backend/.env`:
   ```env
   PORT=3000

   DB_HOST=localhost
   DB_USER=root
   DB_PASSWORD=your_mysql_password
   DB_NAME=doit_app

   JWT_SECRET=a_long_random_secret_string
   JWT_EXPIRES_IN=7d

   GROQ_API_KEY=your_groq_api_key
   GROQ_MODEL=llama-3.3-70b-versatile
   GROQ_AGENT_MODEL=openai/gpt-oss-120b
   ```

3. **Run**
   ```bash
   npm start        # or: npm run dev (nodemon)
   ```
   Tables are created/migrated automatically on boot. The app serves on
   `http://localhost:3000`; open `login.html` / `register.html` to get started.

## Notes

- `GROQ_AGENT_MODEL` matters: `llama-3.3-70b` emitted malformed tool calls
  with this tool set in testing; `gpt-oss-120b` was reliable. Use a different
  model for plain-text generation vs. tool-calling if you swap providers.
- The embedding model downloads locally on first run (~25MB) — no external
  API calls for document search.
