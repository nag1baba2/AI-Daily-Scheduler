// agent.js — the tool-calling loop.
//
// Unlike the Phase 4 planner (which was handed a fixed context), the agent
// decides for itself which data it needs: it asks for a tool, we run that tool
// against the logged-in user's data, hand back the result, and repeat until it
// answers. That makes it able to handle open-ended requests, not just "plan my day".
//
// The model only ever names a tool — it never supplies a user id and never sees
// raw SQL, so it cannot reach beyond the session's own data.

const { TOOL_SCHEMAS, runTool } = require('./agentTools');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Each turn is one model call; the cap stops a loop from running away
const MAX_TURNS = 8;

const PLANNER_SYSTEM = `You are the user's planning agent.

You have tools to inspect their tasks, preparation deadlines, timetable, prep progress, past completion rate, and their own uploaded documents. Call whatever tools you need before answering — don't guess at data you could look up.

Work in two rounds, and never call the same tool twice with the same arguments:

ROUND 1 — batch the lookups that don't depend on anything: get_pending_todos, find_free_time_slots, get_topics_to_study and get_upcoming_prep_deadlines together.

get_topics_to_study returns the actual study topics that still need work. It has already excluded anything the user has an open task for, and already put the nearest deadline first — so schedule those topics in the order given, and do not second-guess the filtering. When a topic's "why" says it was re-planned, put that reason in the block so the user understands why it came back rather than thinking it's a duplicate.

ROUND 2 — now look at what came back. Every task has a "description" (the user's own instructions) and may list "attached_documents". If any task has attachments, or its description mentions a resume, job description, syllabus, brief or notes, you MUST call search_documents in this round before you plan that task. Query it with what the task is actually about, and set section to match the attachment's section.

Use what you find to make the session concrete. "Prepare for interview" is a useless plan. "Review the RAG and LLM projects on your resume against the JD" is a useful one — it names what the person actually has to do.

Each task also has a "type" and often a "type_hint" describing how that kind of work should be approached. Follow the hint.

If a task's estimated duration is longer than any free slot, schedule as much as fits and say so in the reason — never stretch one task across the entire day.

When building a daily schedule:
- Check the fixed timetable and free slots before placing anything.
- Schedule higher priority_score tasks first, and in earlier free slots.
- Respect each task's estimated_duration_min; assume 45 minutes if it's missing.
- Never overlap two tasks or place work inside a fixed commitment.
- It's fine to leave low-priority tasks unscheduled if the day is full.
- Cite concrete reasons — an exam date, a syllabus note, a repeatedly missed task.

Be concise and specific. Never invent tasks, dates or documents.`;

const SCHEDULE_FORMAT = `
When you have gathered enough information, reply with ONLY a JSON object (no prose, no markdown fences):
{"blocks":[
  {"task_id":12,"start_time":"17:00","end_time":"17:45","reason":"why this task, here"},
  {"topic_id":34,"title":"Revise Optics","start_time":"18:00","end_time":"19:00","reason":"why this topic, here"}
],"summary":"one sentence about the plan"}

Use task_id for something already on the user's task list (from get_pending_todos).
Use topic_id for a study topic from get_topics_to_study that has no task yet — a task
will be created for it automatically, so give it a short, concrete title.
Never put both ids on one block. Times must be HH:MM 24-hour.`;

async function callGroq(messages, { useTools = true, jsonMode = false } = {}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const err = new Error('GROQ_API_KEY is not set in backend/.env');
    err.code = 'NO_API_KEY';
    throw err;
  }

  // Deliberately a different model from GROQ_MODEL: llama-3.3-70b emits
  // malformed tool-call syntax with this tool set (measured 0/4 success),
  // while gpt-oss-120b handles it reliably (4/4). The Llama model is still
  // used elsewhere for plain generation, where it's fine.
  const body = {
    model: process.env.GROQ_AGENT_MODEL || 'openai/gpt-oss-120b',
    messages,
    temperature: 0.2,
    // gpt-oss are reasoning models; low effort is plenty for picking tools and
    // keeps completion tokens down, which matters against Groq's 8k/min cap.
    reasoning_effort: 'low',
  };
  if (useTools) {
    body.tools = TOOL_SCHEMAS;
    body.tool_choice = 'auto';
  }
  // Groq rejects tools + json_object together, so JSON mode is only used on the
  // final turn once the agent has stopped calling tools.
  if (jsonMode && !useTools) {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Groq API error (${res.status}): ${text}`);

    if (res.status === 429) {
      // Groq's free tier is token-per-minute limited, and an agent loop resends
      // the whole conversation each turn, so this is easy to hit.
      err.code = 'RATE_LIMITED';
      const match = text.match(/try again in ([\d.]+)s/);
      err.retryAfterMs = match ? Math.ceil(parseFloat(match[1]) * 1000) + 500 : 5000;
    } else if (text.includes('tool_use_failed')) {
      // Some models emit malformed tool-call syntax (name and arguments run
      // together), which Groq rejects server-side. Re-rolling often fixes it.
      err.code = 'TOOL_CALL_MALFORMED';
    } else {
      err.code = 'GROQ_ERROR';
    }
    throw err;
  }
  return res.json();
}

// Retries the two recoverable failures: a malformed tool call (re-roll) and a
// rate limit (wait the period Groq tells us to wait).
async function callGroqWithRetry(messages, options = {}, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await callGroq(messages, options);
    } catch (err) {
      if (err.code !== 'TOOL_CALL_MALFORMED' && err.code !== 'RATE_LIMITED') throw err;
      lastErr = err;

      if (err.code === 'RATE_LIMITED') {
        const wait = Math.min(err.retryAfterMs, 25000);
        console.warn(`Agent: rate limited, waiting ${(wait / 1000).toFixed(1)}s (attempt ${i + 1}/${attempts})…`);
        await new Promise(r => setTimeout(r, wait));
      } else {
        console.warn(`Agent: malformed tool call (attempt ${i + 1}/${attempts}), retrying…`);
        await new Promise(r => setTimeout(r, 300 * (i + 1)));
      }
    }
  }
  throw lastErr;
}

// Runs the loop until the model stops asking for tools (or we hit the cap).
// Returns the final text plus a trace of what it looked at.
async function runAgent({ userId, userMessage, systemPrompt = PLANNER_SYSTEM, jsonFinal = false }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userMessage },
  ];

  const toolsUsed = [];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const data = await callGroqWithRetry(messages);
    const choice = data.choices?.[0];
    const message = choice?.message;
    if (!message) throw Object.assign(new Error('Empty response from model'), { code: 'BAD_AI_RESPONSE' });

    const calls = message.tool_calls;
    if (!calls || calls.length === 0) {
      const content = message.content || '';

      // In planning mode the format is already in the system prompt, so the
      // reply is usually valid JSON as-is. Only if it isn't do we spend an
      // extra round-trip re-asking in JSON mode — each turn resends the whole
      // conversation, and Groq's free tier is token-per-minute limited.
      if (jsonFinal && !looksLikeJson(content)) {
        messages.push(message);
        messages.push({ role: 'user', content: SCHEDULE_FORMAT });
        const final = await callGroqWithRetry(messages, { useTools: false, jsonMode: true });
        return { content: final.choices?.[0]?.message?.content || '', toolsUsed, turns: turn + 2 };
      }
      return { content, toolsUsed, turns: turn + 1 };
    }

    messages.push(message);

    for (const call of calls) {
      const name = call.function?.name;
      let args = {};
      try {
        args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        args = {}; // a malformed argument blob shouldn't kill the run
      }

      let result;
      try {
        result = await runTool(name, userId, args);
      } catch (err) {
        console.error(`Agent tool ${name} failed:`, err.message);
        result = { error: `Tool ${name} failed.` };
      }

      toolsUsed.push({ name, args });

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result ?? null),
      });
    }
  }

  // Ran out of turns — ask for a final answer with tools disabled
  messages.push({ role: 'user', content: jsonFinal ? SCHEDULE_FORMAT : 'Answer now with what you have.' });
  const final = await callGroqWithRetry(messages, { useTools: false, jsonMode: jsonFinal });
  return { content: final.choices?.[0]?.message?.content || '', toolsUsed, turns: MAX_TURNS, hitTurnLimit: true };
}

// Asks the agent to build today's plan, and validates what comes back
async function agentPlanDay({ userId, instruction }) {
  const dayLabel = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

  const userMessage = instruction
    ? `Plan my day for ${dayLabel}. Extra instruction from me: "${instruction}"`
    : `Plan my day for ${dayLabel}. Look up what I need to do, when I'm busy, and what's coming up.`;

  const { content, toolsUsed, turns, hitTurnLimit } = await runAgent({
    userId,
    userMessage,
    // Stating the output format upfront means the agent's first non-tool reply
    // is already the JSON we want, saving a whole extra round-trip.
    systemPrompt: PLANNER_SYSTEM + '\n' + SCHEDULE_FORMAT,
    jsonFinal: true,
  });

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw Object.assign(new Error('Agent did not return valid JSON'), { code: 'BAD_AI_RESPONSE' });
  }

  return {
    blocks: validateBlocks(parsed.blocks),
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    toolsUsed,
    turns,
    hitTurnLimit: !!hitTurnLimit,
  };
}

// Open-ended question answering — same tools, plain-language answer
async function agentAsk({ userId, question }) {
  const { content, toolsUsed, turns } = await runAgent({
    userId,
    userMessage: question,
    systemPrompt: PLANNER_SYSTEM + '\n\nAnswer the user\'s question directly in plain language. Do not return JSON.',
  });
  return { answer: content, toolsUsed, turns };
}

// Cheap check so we only pay for a re-ask when the reply clearly isn't JSON
function looksLikeJson(text) {
  const t = (text || '').trim();
  if (!t.startsWith('{')) return false;
  try { JSON.parse(t); return true; } catch { return false; }
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// No single session should swallow the day. A task with a nonsense duration
// (a 24-hour estimate, say) would otherwise crowd out everything else, and the
// prompt alone doesn't reliably prevent it. Four hours is long enough for
// genuine deep work and short enough to leave room for the rest of the plan.
const MAX_BLOCK_MINUTES = 240;

const toMinutes = t => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
const toClock = n =>
  `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

function capBlockLength(block) {
  const start = toMinutes(block.start_time);
  const end   = toMinutes(block.end_time);
  if (end - start <= MAX_BLOCK_MINUTES) return block;

  const cappedEnd = start + MAX_BLOCK_MINUTES;
  return {
    ...block,
    end_time: toClock(cappedEnd),
    reason: `${block.reason} (shortened to ${MAX_BLOCK_MINUTES / 60}h — the full estimate doesn't fit in one sitting)`.trim(),
  };
}

// The route layer re-checks task ownership; this drops structurally bad blocks
function validateBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks
    .filter(b => b
      // Exactly one of the two: an existing task, or a topic that needs one
      && (Number.isInteger(b.task_id) !== Number.isInteger(b.topic_id))
      && TIME_RE.test(b.start_time) && TIME_RE.test(b.end_time)
      && b.start_time < b.end_time)
    .map(b => capBlockLength({
      ...(Number.isInteger(b.task_id) ? { task_id: b.task_id } : { topic_id: b.topic_id }),
      title: typeof b.title === 'string' ? b.title.trim().slice(0, 255) : null,
      start_time: b.start_time,
      end_time: b.end_time,
      reason: typeof b.reason === 'string' ? b.reason.slice(0, 300) : '',
    }));
}

module.exports = { runAgent, agentPlanDay, agentAsk, validateBlocks };
