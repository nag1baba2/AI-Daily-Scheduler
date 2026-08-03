// prepExtractor.js — turns the user's documents into a prep plan proposal.
//
// An exam and an interview both need preparation, but they decompose
// differently: an exam splits into subjects (each with its own date) full of
// syllabus topics, while an interview is one target broken into skill areas
// weighted by what the job actually asks for.
//
// Nothing here writes to the database. The proposal goes back to the user for
// confirmation first, because a misread document would otherwise quietly
// decide what they study for the next three weeks.

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

const MAX_TEXT_CHARS = 14000;

const SYSTEM_PROMPT = `You turn study and preparation material into a structured plan.
Return ONLY a JSON object. Never invent subjects, topics or dates that aren't supported by the documents.
It is correct to return fewer areas than expected if the documents don't mention them.`;

// Each plan type decomposes differently, so the instructions differ — but the
// output shape is identical, which keeps the rest of the code type-agnostic.
const STRATEGIES = {
  exam: {
    areaLabel: 'subject',
    itemLabel: 'topic',
    instructions: `This is exam preparation.
- Each AREA is a subject (Physics, Maths…).
- CRITICAL: each subject gets ITS OWN target_date. Exam timetables list a different date per
  subject — read the date that belongs to that subject, not the overall date. Only use null
  if the documents genuinely give no date for that subject. Do not copy one subject's date
  onto another.
- Each ITEM is a syllabus topic within that subject.
- Leave weights at 1 — exam subjects are ordered by their dates, not by importance.
- If a topic is flagged as high weightage or important, put that in the topic's note.`,
  },
  interview: {
    areaLabel: 'skill area',
    itemLabel: 'topic',
    instructions: `This is interview preparation.
- There is normally ONE target role. Each AREA is a skill area the interview will cover
  (e.g. Data Structures, System Design, Machine Learning, Behavioural).
- Derive areas from what the JOB DESCRIPTION asks for; use the RESUME to judge what the
  candidate already has and what needs the most work.
- Each ITEM is a specific thing to revise or rehearse — name real technologies, projects
  or concepts from the documents, not generic advice.
- Set WEIGHTS out of 100 across areas, based on how heavily the job description emphasises
  each one. Weights should sum to roughly 100.
- Give every area the same target date as the interview.`,
  },
  other: {
    areaLabel: 'area',
    itemLabel: 'task',
    instructions: `This is general preparation.
- Break the work into a few sensible AREAS, each containing concrete ITEMS.
- Leave weights at 1 unless the documents clearly imply some parts matter more.`,
  },
};

function buildPrompt({ planType, title, targetDate, userNote, documents, today }) {
  const strategy = STRATEGIES[planType] || STRATEGIES.other;

  const docBlocks = documents
    .map(d => `--- ${d.filename} (${d.doc_type}) ---\n${d.text}`)
    .join('\n\n');

  return `Build a preparation plan for: "${title}".

Today is ${today}.${targetDate ? ` The target date is ${targetDate}.` : ''}
${userNote ? `The user says: "${userNote}"\nTreat this as authoritative.` : ''}

${strategy.instructions}

DOCUMENTS:
"""
${docBlocks}
"""

Respond with ONLY this JSON:
{
  "summary": "one sentence describing the plan",
  "areas": [
    {
      "name": "${planType === 'exam' ? 'Physics' : 'System Design'}",
      "target_date": "YYYY-MM-DD or null",
      "weight": ${planType === 'interview' ? '30' : '1'},
      "items": [
        {"name": "specific ${strategy.itemLabel}", "note": "optional, or null"}
      ]
    }
  ],
  "notes_for_user": "anything ambiguous worth checking, or null"
}

Rules:
- Dates must be YYYY-MM-DD, or null if the documents don't state one.
- Every area needs at least one item.
- Keep names short enough to read in a list.`;
}

async function extractPrepPlan({ planType, title, targetDate, userNote, documents }) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const err = new Error('GROQ_API_KEY is not set in backend/.env');
    err.code = 'NO_API_KEY';
    throw err;
  }
  if (!documents || documents.length === 0) {
    const err = new Error('No documents to build a plan from.');
    err.code = 'NO_DOCUMENTS';
    throw err;
  }

  // Share the budget across documents so one long syllabus can't crowd out a JD
  const perDoc = Math.floor(MAX_TEXT_CHARS / documents.length);
  const trimmed = documents.map(d => ({
    ...d,
    text: d.text.length > perDoc ? d.text.slice(0, perDoc) + '\n…[truncated]' : d.text,
  }));

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildPrompt({
            planType, title, targetDate, userNote,
            documents: trimmed,
            today: new Date().toISOString().slice(0, 10),
          }) },
      ],
      temperature: 0.15,
      response_format: { type: 'json_object' },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Groq API error (${res.status}): ${body}`);
    err.code = res.status === 429 ? 'RATE_LIMITED' : 'GROQ_ERROR';
    throw err;
  }

  const data = await res.json();
  let parsed;
  try {
    parsed = JSON.parse(data.choices?.[0]?.message?.content);
  } catch {
    throw Object.assign(new Error('The AI response was not valid JSON.'), { code: 'BAD_AI_RESPONSE' });
  }

  return sanitizePlan(parsed, planType);
}

const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

// Drops anything malformed, and normalises interview weights so the UI can
// show a meaningful split even when the model's numbers don't add up.
function sanitizePlan(raw, planType) {
  const areas = (Array.isArray(raw.areas) ? raw.areas : [])
    .filter(a => a && typeof a.name === 'string' && a.name.trim())
    .map(a => ({
      name: a.name.trim().slice(0, 150),
      target_date: isDate(a.target_date) ? a.target_date : null,
      weight: Number.isFinite(a.weight) && a.weight > 0 ? Math.round(a.weight) : 1,
      items: (Array.isArray(a.items) ? a.items : [])
        .filter(i => i && typeof i.name === 'string' && i.name.trim())
        .map(i => ({
          name: i.name.trim().slice(0, 255),
          note: typeof i.note === 'string' && i.note.trim() ? i.note.trim().slice(0, 255) : null,
        })),
    }))
    .filter(a => a.items.length > 0);

  // Interview weights are a percentage split; anything else is weighted evenly
  // and gets its priority from dates instead.
  if (planType === 'interview' && areas.length > 0) {
    const total = areas.reduce((sum, a) => sum + a.weight, 0);
    if (total > 0 && Math.abs(total - 100) > 1) {
      areas.forEach(a => { a.weight = Math.max(1, Math.round((a.weight / total) * 100)); });
    }
  }

  return {
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    notes_for_user: typeof raw.notes_for_user === 'string' ? raw.notes_for_user : null,
    areas,
  };
}

module.exports = { extractPrepPlan, sanitizePlan, STRATEGIES };
