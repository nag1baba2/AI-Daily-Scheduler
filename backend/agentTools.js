// agentTools.js — the tools the planner agent is allowed to call.
//
// Every implementation takes userId from the authenticated session, never from
// the model. The model chooses *which* tool to call and with what arguments,
// but it can't widen the scope beyond the logged-in user's own data — there is
// no tool that accepts a user id, and none that runs arbitrary SQL.

const { pool } = require('./db');
const { calculateTaskPriority, daysBetween } = require('./priorityEngine');
const { searchChunks, documentsForTasks } = require('./routes/documents');
const { getTopicsToPlan } = require('./coverage');
const { getEventType } = require('./eventTypes');

const DAY_CODES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// Models routinely pass null for an optional argument they've decided not to
// use. Groq validates tool arguments strictly, so every optional parameter has
// to declare null as an acceptable type or the whole call is rejected.
const optional = (type, description, extra = {}) => ({
  type: [type, 'null'],
  description,
  ...extra,
});
const optionalEnum = (values, description) => ({
  type: ['string', 'null'],
  enum: [...values, null],
  description,
});

// ─── Tool schemas advertised to the model ─────────────────────────────────
const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'get_pending_todos',
      description: 'Get the user\'s pending and missed tasks with priority scores. Each task may include a description containing the user\'s own instructions, and attached_documents listing files they attached to it. Always read both — they often say how the task should be approached.',
      parameters: {
        type: 'object',
        properties: {
          due_today_only: optional('boolean', 'Only tasks due today or overdue. Default false.'),
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_upcoming_prep_deadlines',
      description: 'Get upcoming preparation deadlines — the dated areas within active prep plans (exam subjects, interview skill areas, etc.) — with how many days away each is.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_timetable',
      description: 'Get the user\'s fixed commitments for a given day: weekly timetable blocks (classes, travel) plus their routine anchors (sleep, meals). Each block has shiftable: false for hard commitments that cannot move, or shiftable: true for a routine anchor that can be nudged by up to ~30 minutes if it genuinely helps (e.g. a slightly later dinner before an exam) — never remove one entirely.',
      parameters: {
        type: 'object',
        properties: {
          day: optionalEnum(DAY_CODES, 'Day code. Omit for today.'),
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_free_time_slots',
      description: 'Get the gaps between fixed timetable commitments AND routine anchors (sleep, meals) today — the windows actually available for scheduling work. Sleep and meals are already excluded, so do not schedule over the returned slots\' edges.',
      parameters: {
        type: 'object',
        properties: {
          day: optionalEnum(DAY_CODES, 'Day code. Omit for today.'),
          day_start: optional('string', 'Earliest hour to consider, HH:MM. Default 06:00.'),
          day_end:   optional('string', 'Latest hour to consider, HH:MM. Default 23:00.'),
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_topics_to_study',
      description: 'Get the specific preparation topics that still need scheduling, already filtered so topics the user has an open task for are excluded, and already ordered so the nearest deadline is worked through first. Prefer this over guessing what to study. Each topic carries a reason — if it says "re-planned", include that reason in your block so the user understands why it reappeared.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_prep_progress',
      description: 'Get preparation topics per area with their completion status, to see what is still unfinished.',
      parameters: {
        type: 'object',
        properties: { area: optional('string', 'Optional area name to filter by.') },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_documents',
      description: 'Semantic search over the user\'s own uploaded documents (syllabus, exam schedules, notes). Use this to find what a syllabus actually says about a topic, e.g. weightage or scope.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for, in natural language.' },
          section: optionalEnum(
            ['syllabus', 'exam_schedule', 'timetable', 'assignments', 'notes'],
            'Which kind of document to search. Omit to search all.'
          ),
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recent_progress',
      description: 'Get how many tasks the user completed vs missed over recent days, to judge a realistic workload.',
      parameters: {
        type: 'object',
        properties: { days: optional('integer', 'How many days back. Default 7.') },
        required: [],
      },
    },
  },
];

// ─── Implementations ──────────────────────────────────────────────────────

async function getPendingTodos(userId, { due_today_only = false } = {}) {
  const [tasks] = await pool.query(
    `SELECT t.id, t.title, t.description, t.priority, t.due_date, t.estimated_duration,
            t.missed_count, t.prep_area_id, t.start_time, t.end_time, t.event_type,
            a.name AS area_name
     FROM tasks t
     LEFT JOIN prep_areas a ON a.id = t.prep_area_id
     WHERE t.user_id = ? AND t.status IN ('pending','missed')
     ${due_today_only ? 'AND t.due_date <= CURDATE()' : ''}`,
    [userId]
  );
  if (tasks.length === 0) return [];

  const context  = await scoringContext(userId);
  const docsByTask = await documentsForTasks(userId, tasks.map(t => t.id));

  return tasks
    .map(t => {
      const { score } = calculateTaskPriority(t, {
        today: context.today,
        nearestExamDays: t.prep_area_id != null ? context.nearestExamDays[t.prep_area_id] : undefined,
        syllabusPendingRatio: t.prep_area_id != null ? context.pendingRatio[t.prep_area_id] : undefined,
      });
      const type = getEventType(t.event_type);
      const attached = docsByTask[t.id] || [];

      return {
        id: t.id,
        title: t.title,
        // The user's instructions often live here ("plan this from my resume"),
        // so the agent has to see it — without this it plans blind.
        description: t.description || null,
        type: type.key,
        type_hint: type.promptHint || undefined,
        priority: t.priority,
        priority_score: score,
        due_date: fmtDate(t.due_date),
        estimated_duration_min: t.estimated_duration || null,
        area: t.area_name || null,
        times_missed: t.missed_count || 0,
        already_scheduled: t.start_time ? `${hhmm(t.start_time)}-${hhmm(t.end_time)}` : null,
        // Named so the agent knows exactly what to pass to search_documents
        attached_documents: attached.length
          ? attached.map(d => ({ filename: d.filename, doc_type: d.doc_type, section: d.section }))
          : undefined,
      };
    })
    .sort((a, b) => b.priority_score - a.priority_score);
}

async function getUpcomingPrepDeadlines(userId) {
  const [areas] = await pool.query(
    `SELECT a.name AS area, a.target_date, a.weight, p.title AS plan, p.plan_type
     FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE p.user_id = ? AND p.status = 'active' AND a.target_date >= CURDATE()
     ORDER BY a.target_date ASC LIMIT 20`,
    [userId]
  );
  const today = new Date();
  return areas.map(a => ({
    area: a.area,
    plan: a.plan,
    plan_type: a.plan_type,
    target_date: fmtDate(a.target_date),
    days_away: daysBetween(today, a.target_date),
    weight: a.weight,
  }));
}

// Anchors apply to every day and are stored as a single time-of-day range that
// may cross midnight (sleep, typically). Splitting a wraparound anchor into
// two same-day segments lets it merge into the ordinary block list below
// without any caller needing to reason about wraparound itself.
function anchorsAsBlocks(anchors) {
  const blocks = [];
  for (const a of anchors) {
    const start = hhmm(a.start_time), end = hhmm(a.end_time);
    if (end > start) {
      blocks.push({ start, end, label: a.label, type: 'anchor', shiftable: !!a.shiftable });
    } else {
      blocks.push({ start: '00:00', end, label: a.label, type: 'anchor', shiftable: !!a.shiftable });
      blocks.push({ start, end: '23:59', label: a.label, type: 'anchor', shiftable: !!a.shiftable });
    }
  }
  return blocks;
}

async function getTimetable(userId, { day } = {}) {
  const dayCode = DAY_CODES.includes(day) ? day : DAY_CODES[new Date().getDay()];
  const [blocks] = await pool.query(
    `SELECT day_of_week, start_time, end_time, label, block_type
     FROM timetable_blocks WHERE user_id = ? AND day_of_week = ?
     ORDER BY start_time ASC`,
    [userId, dayCode]
  );
  const [anchors] = await pool.query(
    `SELECT label, start_time, end_time, shiftable FROM routine_anchors WHERE user_id = ?`,
    [userId]
  );

  const allBlocks = [
    ...blocks.map(b => ({ start: hhmm(b.start_time), end: hhmm(b.end_time), label: b.label, type: b.block_type, shiftable: false })),
    ...anchorsAsBlocks(anchors),
  ].sort((a, b) => a.start.localeCompare(b.start));

  return { day: dayCode, blocks: allBlocks };
}

async function findFreeTimeSlots(userId, { day, day_start = '06:00', day_end = '23:00' } = {}) {
  const { day: dayCode, blocks } = await getTimetable(userId, { day });

  const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const toHHMM = n => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

  const windowStart = toMin(/^\d{2}:\d{2}$/.test(day_start) ? day_start : '06:00');
  const windowEnd   = toMin(/^\d{2}:\d{2}$/.test(day_end) ? day_end : '23:00');

  // Merge overlapping busy blocks, then take the gaps between them
  const busy = blocks
    .map(b => [toMin(b.start), toMin(b.end)])
    .sort((a, b) => a[0] - b[0])
    .reduce((merged, cur) => {
      const last = merged[merged.length - 1];
      if (last && cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
      else merged.push([...cur]);
      return merged;
    }, []);

  const free = [];
  let cursor = windowStart;
  for (const [start, end] of busy) {
    if (start > cursor) free.push([cursor, Math.min(start, windowEnd)]);
    cursor = Math.max(cursor, end);
    if (cursor >= windowEnd) break;
  }
  if (cursor < windowEnd) free.push([cursor, windowEnd]);

  return {
    day: dayCode,
    free_slots: free
      .filter(([s, e]) => e - s >= 15)
      .map(([s, e]) => ({ start: toHHMM(s), end: toHHMM(e), minutes: e - s })),
  };
}

// Topics still needing work, with covered ones already removed. The filtering
// happens here rather than in the prompt so the model can't accidentally
// schedule something the user already has a task for.
async function getTopicsToStudy(userId) {
  const topics = await getTopicsToPlan(userId);
  return topics.map(t => ({
    // The id is what the model puts in a schedule block for a topic that has
    // no task yet — without it there's no way to reference the topic.
    topic_id: t.topic_id,
    topic: t.topic,
    area: t.area,
    plan: t.plan,
    target_date: t.target_date,
    days_away: t.days_away,
    sessions: t.sessions,
    weight: t.plan_type === 'interview' ? t.weight : undefined,
    order: t.block_order,
    why: t.reason,
    note: t.block_note,
  }));
}

async function getPrepProgress(userId, { area } = {}) {
  const params = [userId];
  let filter = '';
  if (area) { filter = 'AND LOWER(a.name) = LOWER(?)'; params.push(area); }

  const [items] = await pool.query(
    `SELECT a.name AS area, i.name AS topic_name, i.status, i.note
     FROM prep_items i
     JOIN prep_areas a ON a.id = i.prep_area_id
     JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE p.user_id = ? AND p.status = 'active' ${filter}
     ORDER BY a.name, i.created_at`,
    params
  );

  const byArea = {};
  for (const t of items) {
    if (!byArea[t.area]) byArea[t.area] = { area: t.area, total: 0, completed: 0, topics: [] };
    const g = byArea[t.area];
    g.total++;
    if (t.status === 'completed') g.completed++;
    g.topics.push({ name: t.topic_name, status: t.status, note: t.note || undefined });
  }
  return Object.values(byArea);
}

async function searchDocuments(userId, { query, section } = {}) {
  if (!query) return [];
  const hits = await searchChunks({ userId, query, section: section || null, prepAreaId: null, limit: 4 });
  return hits.map(h => ({
    source: h.filename,
    doc_type: h.doc_type,
    relevance: h.similarity,
    excerpt: h.chunk_text.slice(0, 500),
  }));
}

async function getRecentProgress(userId, { days = 7 } = {}) {
  const window = Math.min(Math.max(Number(days) || 7, 1), 60);
  const [[stats]] = await pool.query(
    `SELECT
       SUM(status = 'completed') AS completed,
       SUM(status = 'missed')    AS missed,
       SUM(status = 'pending')   AS still_pending
     FROM tasks
     WHERE user_id = ? AND due_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)`,
    [userId, window]
  );
  const completed = Number(stats.completed) || 0;
  const missed    = Number(stats.missed) || 0;
  const total     = completed + missed;
  return {
    days_considered: window,
    completed,
    missed,
    still_pending: Number(stats.still_pending) || 0,
    completion_rate: total > 0 ? Number((completed / total).toFixed(2)) : null,
  };
}

// Shared scoring inputs, so tool results match GET /api/tasks/priority
async function scoringContext(userId) {
  const today = new Date();

  const [areas] = await pool.query(
    `SELECT a.id, a.target_date FROM prep_areas a
     JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE p.user_id = ? AND p.status = 'active' AND a.target_date >= CURDATE()`, [userId]
  );
  const [items] = await pool.query(
    `SELECT i.prep_area_id, i.status FROM prep_items i
     JOIN prep_areas a ON a.id = i.prep_area_id
     JOIN prep_plans p ON p.id = a.prep_plan_id WHERE p.user_id = ?`, [userId]
  );

  const nearestExamDays = {};
  for (const a of areas) {
    if (a.target_date == null) continue;
    nearestExamDays[a.id] = daysBetween(today, a.target_date);
  }

  const counts = {};
  for (const t of items) {
    counts[t.prep_area_id] = counts[t.prep_area_id] || { total: 0, pending: 0 };
    counts[t.prep_area_id].total++;
    if (t.status !== 'completed') counts[t.prep_area_id].pending++;
  }
  const pendingRatio = {};
  for (const [id, c] of Object.entries(counts)) pendingRatio[id] = c.pending / c.total;

  return { today, nearestExamDays, pendingRatio };
}

const fmtDate = d => (d instanceof Date
  ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  : d);
const hhmm = t => (typeof t === 'string' ? t.slice(0, 5) : t);

// Dispatch table — the only tools the agent can reach
const TOOL_IMPLEMENTATIONS = {
  get_pending_todos:          getPendingTodos,
  get_upcoming_prep_deadlines: getUpcomingPrepDeadlines,
  get_timetable:              getTimetable,
  find_free_time_slots:       findFreeTimeSlots,
  get_topics_to_study:        getTopicsToStudy,
  get_prep_progress:          getPrepProgress,
  search_documents:           searchDocuments,
  get_recent_progress:        getRecentProgress,
};

async function runTool(name, userId, args) {
  const impl = TOOL_IMPLEMENTATIONS[name];
  if (!impl) return { error: `Unknown tool: ${name}` };
  return impl(userId, args || {});
}

module.exports = { TOOL_SCHEMAS, runTool, TOOL_IMPLEMENTATIONS, findFreeTimeSlots };
