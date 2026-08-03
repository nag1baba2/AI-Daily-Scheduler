// aiPlanner.js — builds a prompt from the user's real data and asks Groq
// to lay out today's tasks into free time slots around the fixed timetable.
//
// The model never writes to the DB directly — it only returns a proposed
// JSON schedule, which the route layer validates before anything is applied.

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

function buildPrompt({ dayLabel, timetableBlocks, tasks, deadlines, documentContext }) {
  const busy = timetableBlocks.length
    ? timetableBlocks.map(b => `${b.start_time.slice(0,5)}-${b.end_time.slice(0,5)} ${b.label} (${b.block_type})`).join('\n')
    : '(none — the whole day is free)';

  const taskLines = tasks.length
    ? tasks.map(t =>
        `- id=${t.id} "${t.title}" priority=${t.priority} score=${t.priority_score}` +
        (t.estimated_duration ? ` duration=${t.estimated_duration}min` : ' duration=unknown(assume 45min)') +
        (t.prep_area_id ? ` area=${t.area_name || t.prep_area_id}` : '')
      ).join('\n')
    : '(no pending tasks today)';

  const examLines = deadlines.length
    ? deadlines.map(d => `- ${d.area_name} due ${d.target_date}`).join('\n')
    : '(none upcoming)';

  const docSection = documentContext && documentContext.length
    ? `\nFROM THE USER'S OWN UPLOADED DOCUMENTS (cite these in your reasons when relevant):\n` +
      documentContext.map(c => `- [${c.filename}] ${c.chunk_text.slice(0, 400)}`).join('\n')
    : '';

  return `You are a scheduling assistant. Fit today's tasks into the free time slots around a fixed timetable.

Today is ${dayLabel}.

FIXED TIMETABLE (do not schedule anything inside these):
${busy}

TASKS TO SCHEDULE (higher score = higher priority, schedule those first, in earlier free slots):
${taskLines}

UPCOMING PREP DEADLINES (for context only):
${examLines}
${docSection}

Rules:
- Only use time slots between 06:00 and 23:00 that are NOT inside the fixed timetable.
- Do not overlap two tasks, and do not overlap a task with a fixed timetable block.
- Use each task's duration if given, otherwise assume 45 minutes.
- Not every task has to be scheduled if there isn't enough free time — skip the lowest-score ones first.
- Respond with ONLY a JSON object, no prose, no markdown fences, in this exact shape:
{"blocks": [{"task_id": 12, "start_time": "17:00", "end_time": "17:45", "reason": "short reason tied to priority/exam/deadline"}]}`;
}

async function generateSchedule(context) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const err = new Error('GROQ_API_KEY is not set in backend/.env');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const prompt = buildPrompt(context);

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
      response_format: { type: 'json_object' }
    })
  });

  if (!res.ok) {
    const errBody = await res.text();
    const err = new Error(`Groq API error (${res.status}): ${errBody}`);
    err.code = 'GROQ_ERROR';
    throw err;
  }

  const data = await res.json();
  const raw  = data.choices?.[0]?.message?.content;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const err = new Error('AI response was not valid JSON');
    err.code = 'BAD_AI_RESPONSE';
    throw err;
  }

  return validateBlocks(parsed.blocks, context);
}

// Drops any block the model hallucinated that doesn't hold up against the real data
function validateBlocks(blocks, context) {
  if (!Array.isArray(blocks)) return [];

  const validTaskIds = new Set(context.tasks.map(t => t.id));
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

  return blocks.filter(b =>
    b && validTaskIds.has(b.task_id) &&
    timeRe.test(b.start_time) && timeRe.test(b.end_time) &&
    b.start_time < b.end_time
  );
}

module.exports = { generateSchedule, buildPrompt };
