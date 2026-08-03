// documentInterpreter.js — turns extracted document text into structured data.
//
// The user's own note about the upload is passed to the model alongside the
// file text, because the note often carries intent the file can't ("Unit 2 was
// dropped", "these dates replace the old ones").
//
// Nothing here writes to the database — the interpretation is returned to the
// user for confirmation first, since a misread document would otherwise
// silently corrupt their real planner data.

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Keeps the prompt within context limits for long syllabus PDFs
const MAX_TEXT_CHARS = 12000;

const SYSTEM_PROMPT = `You extract structured academic data from documents.
Return ONLY a JSON object. Never invent dates, topics or subjects that are not present in the document.
If a field is not stated in the document, omit it or use null. It is correct to return empty arrays.`;

function buildPrompt({ docType, subjectName, userNote, updateMode, text, today }) {
  return `Read this ${docType.replace('_', ' ')} document and extract its academic data.

Today's date is ${today} (use this to resolve dates written without a year).
${subjectName ? `The user says this document is for the subject: ${subjectName}.` : 'No subject was specified.'}
The user is uploading this as: ${updateMode} (new = first upload, update = replaces earlier info, extra = additional material, correction = fixes earlier info).
${userNote ? `The user's own note about this file: "${userNote}"\nTreat this note as authoritative — it may override or clarify what the document says.` : ''}

DOCUMENT TEXT:
"""
${text}
"""

Respond with ONLY this JSON shape (omit arrays that don't apply):
{
  "summary": "one sentence describing what this document is",
  "detected_type": "syllabus | exam_schedule | timetable | assignment | notes | other",
  "exams": [{"subject": "Physics", "exam_date": "2026-08-12", "importance": "low|medium|high", "notes": "optional"}],
  "topics": [{"subject": "Physics", "topic_name": "Thermodynamics", "priority_note": "optional, e.g. high weightage"}],
  "timetable_blocks": [{"day_of_week": "mon", "start_time": "09:00", "end_time": "16:00", "label": "College", "block_type": "class|break|sleep|travel|study|other"}],
  "notes_for_user": "anything ambiguous the user should double-check, or null"
}

Rules:
- exam_date must be YYYY-MM-DD. Times must be HH:MM (24-hour).
- day_of_week must be one of: mon, tue, wed, thu, fri, sat, sun.
- Only include items actually supported by the document text or the user's note.`;
}

async function interpretDocument({ docType, subjectName, userNote, updateMode, text }) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const err = new Error('GROQ_API_KEY is not set in backend/.env');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const truncated = text.length > MAX_TEXT_CHARS
    ? text.slice(0, MAX_TEXT_CHARS) + '\n…[document truncated]'
    : text;

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildPrompt({
            docType, subjectName, userNote, updateMode,
            text: truncated,
            today: new Date().toISOString().slice(0, 10),
          })
        },
      ],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Groq API error (${res.status}): ${body}`);
    err.code = 'GROQ_ERROR';
    throw err;
  }

  const data = await res.json();
  let parsed;
  try {
    parsed = JSON.parse(data.choices?.[0]?.message?.content);
  } catch {
    const err = new Error('The AI response was not valid JSON.');
    err.code = 'BAD_AI_RESPONSE';
    throw err;
  }

  return sanitize(parsed);
}

const DAYS   = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const LEVELS = ['low', 'medium', 'high'];
const BLOCK_TYPES = ['class', 'break', 'sleep', 'travel', 'study', 'other'];

const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

// Drops anything malformed so a hallucinated field can't reach the database
function sanitize(raw) {
  const arr = v => (Array.isArray(v) ? v : []);

  return {
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    detected_type: typeof raw.detected_type === 'string' ? raw.detected_type : 'other',
    notes_for_user: typeof raw.notes_for_user === 'string' ? raw.notes_for_user : null,

    exams: arr(raw.exams)
      .filter(e => e && isDate(e.exam_date))
      .map(e => ({
        subject: typeof e.subject === 'string' ? e.subject.trim() : null,
        exam_date: e.exam_date,
        importance: LEVELS.includes(e.importance) ? e.importance : 'medium',
        notes: typeof e.notes === 'string' ? e.notes.trim() : null,
      })),

    topics: arr(raw.topics)
      .filter(t => t && typeof t.topic_name === 'string' && t.topic_name.trim())
      .map(t => ({
        subject: typeof t.subject === 'string' ? t.subject.trim() : null,
        topic_name: t.topic_name.trim().slice(0, 255),
        priority_note: typeof t.priority_note === 'string' ? t.priority_note.trim().slice(0, 255) : null,
      })),

    timetable_blocks: arr(raw.timetable_blocks)
      .filter(b => b && DAYS.includes(b.day_of_week) && isTime(b.start_time) && isTime(b.end_time)
                   && b.start_time < b.end_time && typeof b.label === 'string' && b.label.trim())
      .map(b => ({
        day_of_week: b.day_of_week,
        start_time: b.start_time,
        end_time: b.end_time,
        label: b.label.trim().slice(0, 100),
        block_type: BLOCK_TYPES.includes(b.block_type) ? b.block_type : 'other',
      })),
  };
}

module.exports = { interpretDocument, sanitize };
