// routes/schedule.js — AI-generated daily schedule (protected, user-scoped)
//
// /generate reads the user's real data and asks the AI planner for a proposed
// layout. Nothing is saved until the user reviews it and calls /apply.

const express        = require('express');
const { pool }        = require('../db');
const authMiddleware  = require('../middleware/auth');
const { generateSchedule } = require('../aiPlanner');
const { calculateTaskPriority, daysBetween } = require('../priorityEngine');
const { searchChunks } = require('./documents');

const router = express.Router();

router.use(authMiddleware);

const DAY_CODES  = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_LABELS = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

// ─────────────────────────────────────────────
// POST /api/schedule/generate
// Gathers today's timetable + pending/overdue tasks (with priority scores)
// + upcoming exams, asks the AI planner to place tasks into free slots.
// Read-only — does not write anything to the DB.
// ─────────────────────────────────────────────
// Exported as a function so the agent route can fall back to it when
// tool-calling fails — this path needs no tool calls, so it's far more reliable.
async function buildSingleShotPlan(userId) {
  const today    = new Date();
  const dayCode  = DAY_CODES[today.getDay()];
  const dayLabel = DAY_LABELS[dayCode];

  const [fixedBlocks] = await pool.query(
    `SELECT start_time, end_time, label, block_type FROM timetable_blocks
     WHERE user_id = ? AND day_of_week = ? ORDER BY start_time ASC`,
    [userId, dayCode]
  );
  // Routine anchors (sleep, meals) apply to every day, so they're merged in
  // alongside the day's fixed blocks. A wraparound anchor (sleep crossing
  // midnight) becomes two same-day segments.
  const [anchors] = await pool.query(
    'SELECT label, start_time, end_time FROM routine_anchors WHERE user_id = ?', [userId]
  );
  const anchorBlocks = anchors.flatMap(a => {
    const start = a.start_time.slice(0, 5), end = a.end_time.slice(0, 5);
    return end > start
      ? [{ start_time: start, end_time: end, label: a.label, block_type: 'anchor' }]
      : [
          { start_time: '00:00', end_time: end, label: a.label, block_type: 'anchor' },
          { start_time: start, end_time: '23:59', label: a.label, block_type: 'anchor' },
        ];
  });
  const timetableBlocks = [...fixedBlocks, ...anchorBlocks]
    .sort((a, b) => a.start_time.localeCompare(b.start_time));

  const [rawTasks] = await pool.query(
    `SELECT t.id, t.title, t.description, t.priority, t.due_date, t.estimated_duration, t.missed_count, t.prep_area_id, a.name AS area_name
     FROM tasks t
     LEFT JOIN prep_areas a ON a.id = t.prep_area_id
     WHERE t.user_id = ? AND t.status IN ('pending', 'missed') AND t.due_date <= CURDATE()`,
    [userId]
  );

  const [deadlines] = await pool.query(
    `SELECT a.id AS prep_area_id, a.name AS area_name, a.target_date
     FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE p.user_id = ? AND p.status = 'active' AND a.target_date >= CURDATE()
     ORDER BY a.target_date ASC LIMIT 10`,
    [userId]
  );
  const [items] = await pool.query(
    `SELECT i.prep_area_id, i.status FROM prep_items i
     JOIN prep_areas a ON a.id = i.prep_area_id
     JOIN prep_plans p ON p.id = a.prep_plan_id WHERE p.user_id = ?`,
    [userId]
  );

  if (rawTasks.length === 0) {
    return { blocks: [], tasks: [], sources: [], message: 'No pending tasks to schedule today.' };
  }

  // Same scoring context as GET /api/tasks/priority
  const nearestExamDaysByArea = {};
  for (const d of deadlines) {
    nearestExamDaysByArea[d.prep_area_id] = daysBetween(today, d.target_date);
  }
  const itemCountsByArea = {};
  for (const item of items) {
    if (!itemCountsByArea[item.prep_area_id]) itemCountsByArea[item.prep_area_id] = { total: 0, pending: 0 };
    itemCountsByArea[item.prep_area_id].total += 1;
    if (item.status !== 'completed') itemCountsByArea[item.prep_area_id].pending += 1;
  }
  const pendingRatioByArea = {};
  for (const [areaId, counts] of Object.entries(itemCountsByArea)) {
    pendingRatioByArea[areaId] = counts.pending / counts.total;
  }

  const tasks = rawTasks.map(task => {
    const { score } = calculateTaskPriority(task, {
      today,
      nearestExamDays: task.prep_area_id != null ? nearestExamDaysByArea[task.prep_area_id] : undefined,
      syllabusPendingRatio: task.prep_area_id != null ? pendingRatioByArea[task.prep_area_id] : undefined,
    });
    return { ...task, priority_score: score };
  }).sort((a, b) => b.priority_score - a.priority_score);

  // RAG: pull the few document chunks most relevant to what's being scheduled,
  // so the plan's reasoning can cite the user's actual syllabus/notes.
  const documentContext = await retrieveDocumentContext(userId, tasks);

  const blocks = await generateSchedule({ dayLabel, timetableBlocks, tasks, deadlines, documentContext });

  return { blocks, tasks, sources: documentContext.map(c => c.filename) };
}

router.post('/generate', async (req, res) => {
  try {
    return res.json(await buildSingleShotPlan(req.user.id));
  } catch (err) {
    console.error('Generate schedule error:', err);
    if (err.code === 'NO_API_KEY') {
      return res.status(503).json({ message: 'AI planner is not configured — add GROQ_API_KEY to backend/.env.' });
    }
    return res.status(500).json({ message: 'Could not generate a schedule right now.' });
  }
});

// Builds a semantic query from the day's top tasks and retrieves matching
// chunks from the syllabus/exam_schedule/notes sections. Failure here is
// non-fatal — a plan without document context is better than no plan.
async function retrieveDocumentContext(userId, tasks) {
  try {
    const topTasks = tasks.slice(0, 5);
    if (topTasks.length === 0) return [];

    // The description matters as much as the title — "my interview" retrieves
    // almost nothing, while "my interview, plan it from my resume" retrieves
    // the resume. Measured: 0.27 vs 0.35 similarity on the same corpus.
    const query = topTasks
      .map(t => [t.title, t.description, t.area_name].filter(Boolean).join('. '))
      .join('. ');

    const results = [];
    for (const section of ['syllabus', 'exam_schedule', 'notes']) {
      const hits = await searchChunks({ userId, query, section, prepAreaId: null, limit: 2 });
      results.push(...hits.filter(h => h.similarity > 0.25));
    }

    return results.sort((a, b) => b.similarity - a.similarity).slice(0, 4);
  } catch (err) {
    console.error('Document retrieval for planner failed (continuing without it):', err.message);
    return [];
  }
}

// ─────────────────────────────────────────────
// POST /api/schedule/apply
// Body: { blocks: [{ task_id, start_time, end_time }] }
// Writes the confirmed blocks onto the user's own tasks.
// ─────────────────────────────────────────────
router.post('/apply', async (req, res) => {
  const { blocks } = req.body;

  if (!Array.isArray(blocks) || blocks.length === 0) {
    return res.status(400).json({ message: 'No blocks to apply.' });
  }

  try {
    let applied = 0;
    let created = 0;

    for (const b of blocks) {
      if (b.topic_id) {
        // A topic the planner wants worked on that has no task yet. Creating it
        // here — only once the user has approved the plan — is what turns a
        // suggested topic into something that shows up on their schedule.
        const [[topic]] = await pool.query(
          `SELECT i.id, i.name, a.target_date
           FROM prep_items i
           JOIN prep_areas a ON a.id = i.prep_area_id
           JOIN prep_plans p ON p.id = a.prep_plan_id
           WHERE i.id = ? AND p.user_id = ?`,
          [b.topic_id, req.user.id]
        );
        if (!topic) continue;

        const [result] = await pool.query(
          `INSERT INTO tasks (user_id, title, due_date, priority, status, start_time, end_time, event_type, category)
           VALUES (?, ?, CURDATE(), 'medium', 'pending', ?, ?, 'exam', 'Study')`,
          [req.user.id, (b.title || `Study ${topic.name}`).slice(0, 255), b.start_time, b.end_time]
        );

        // Link it so the topic counts as covered and gets credited on completion
        await pool.query(
          'INSERT IGNORE INTO task_prep_items (task_id, prep_item_id) VALUES (?, ?)',
          [result.insertId, topic.id]
        );
        created++;
        applied++;
        continue;
      }

      const [result] = await pool.query(
        `UPDATE tasks
         SET start_time = ?, end_time = ?, due_date = CURDATE(),
             status = IF(status = 'missed', 'pending', status)
         WHERE id = ? AND user_id = ?`,
        [b.start_time, b.end_time, b.task_id, req.user.id]
      );
      applied += result.affectedRows;
    }

    return res.json({
      message: `Applied ${applied} block(s) to today's schedule.`,
      applied,
      created_tasks: created,
    });
  } catch (err) {
    console.error('Apply schedule error:', err);
    return res.status(500).json({ message: 'Could not apply the schedule.' });
  }
});

module.exports = router;
module.exports.buildSingleShotPlan = buildSingleShotPlan;
