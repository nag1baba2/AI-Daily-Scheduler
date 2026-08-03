// routes/tasks.js — Full CRUD for tasks (protected, user-scoped)

const express        = require('express');
const { pool }       = require('../db');
const authMiddleware = require('../middleware/auth');
const { calculateTaskPriority, daysBetween } = require('../priorityEngine');
const { isValidEventType, DEFAULT_KEY } = require('../eventTypes');
const { documentsForTasks } = require('./documents');

const router = express.Router();

// All task routes require a valid JWT
router.use(authMiddleware);

// Adds each task's attached documents in one extra query, rather than one per task
async function withAttachedDocuments(userId, tasks) {
  if (tasks.length === 0) return tasks;
  const byTask = await documentsForTasks(userId, tasks.map(t => t.id));
  return tasks.map(t => ({ ...t, documents: byTask[t.id] || [] }));
}

// Flips any past-due, still-pending task to 'missed' for this user
async function markOverdueAsMissed(userId) {
  await pool.query(
    `UPDATE tasks SET status = 'missed', missed_count = missed_count + 1
     WHERE user_id = ? AND status = 'pending' AND due_date < CURDATE()`,
    [userId]
  );
}

// ─────────────────────────────────────────────
// GET /api/tasks
// Returns all tasks belonging to the logged-in user
// ─────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    await markOverdueAsMissed(req.user.id);

    const [tasks] = await pool.query(
      `SELECT id, title, description, due_date, priority, status, category,
              estimated_duration, start_time, end_time, completed_at, missed_count, prep_area_id, event_type, created_at
       FROM tasks
       WHERE user_id = ?
       ORDER BY
         FIELD(status, 'pending', 'missed', 'completed'),
         FIELD(priority, 'high', 'medium', 'low'),
         due_date ASC`,
      [req.user.id]
    );
    return res.json(await withAttachedDocuments(req.user.id, tasks));
  } catch (err) {
    console.error('Get tasks error:', err);
    return res.status(500).json({ message: 'Could not fetch tasks.' });
  }
});

// ─────────────────────────────────────────────
// GET /api/tasks/today
// Returns today's tasks ordered by their scheduled time block
// (tasks without a start_time are listed last, as "unscheduled")
// ─────────────────────────────────────────────
router.get('/today', async (req, res) => {
  try {
    await markOverdueAsMissed(req.user.id);

    const [tasks] = await pool.query(
      `SELECT id, title, description, due_date, priority, status, category,
              estimated_duration, start_time, end_time, completed_at, missed_count, prep_area_id, event_type, created_at
       FROM tasks
       WHERE user_id = ? AND due_date = CURDATE()
       ORDER BY (start_time IS NULL), start_time ASC`,
      [req.user.id]
    );
    return res.json(await withAttachedDocuments(req.user.id, tasks));
  } catch (err) {
    console.error('Get today tasks error:', err);
    return res.status(500).json({ message: 'Could not fetch today\'s schedule.' });
  }
});

// ─────────────────────────────────────────────
// GET /api/tasks/priority
// Returns pending/missed tasks ranked by computed priority score:
// base priority + deadline urgency + area closeness + missed penalty + prep remaining
// ─────────────────────────────────────────────
router.get('/priority', async (req, res) => {
  try {
    await markOverdueAsMissed(req.user.id);

    const [tasks] = await pool.query(
      `SELECT id, title, description, due_date, priority, status, category,
              estimated_duration, start_time, end_time, prep_area_id, missed_count
       FROM tasks
       WHERE user_id = ? AND status IN ('pending', 'missed')`,
      [req.user.id]
    );

    const [areas] = await pool.query(
      `SELECT a.id, a.target_date FROM prep_areas a
       JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE p.user_id = ? AND p.status = 'active' AND a.target_date >= CURDATE()`,
      [req.user.id]
    );
    const [items] = await pool.query(
      `SELECT i.prep_area_id, i.status FROM prep_items i
       JOIN prep_areas a ON a.id = i.prep_area_id
       JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE p.user_id = ?`,
      [req.user.id]
    );

    const today = new Date();

    // Days to each area's deadline (one target_date per area, so no min() needed)
    const nearestExamDaysByArea = {};
    for (const area of areas) {
      if (area.target_date == null) continue;
      nearestExamDaysByArea[area.id] = daysBetween(today, area.target_date);
    }

    // Pending-topic ratio per area
    const itemCountsByArea = {};
    for (const item of items) {
      if (!itemCountsByArea[item.prep_area_id]) {
        itemCountsByArea[item.prep_area_id] = { total: 0, pending: 0 };
      }
      itemCountsByArea[item.prep_area_id].total += 1;
      if (item.status !== 'completed') itemCountsByArea[item.prep_area_id].pending += 1;
    }
    const pendingRatioByArea = {};
    for (const [areaId, counts] of Object.entries(itemCountsByArea)) {
      pendingRatioByArea[areaId] = counts.pending / counts.total;
    }

    const ranked = tasks.map(task => {
      const { score, breakdown } = calculateTaskPriority(task, {
        today,
        nearestExamDays: task.prep_area_id != null ? nearestExamDaysByArea[task.prep_area_id] : undefined,
        syllabusPendingRatio: task.prep_area_id != null ? pendingRatioByArea[task.prep_area_id] : undefined,
      });
      return { ...task, priority_score: score, priority_breakdown: breakdown };
    });

    ranked.sort((a, b) => b.priority_score - a.priority_score);

    return res.json(ranked);
  } catch (err) {
    console.error('Get priority-ranked tasks error:', err);
    return res.status(500).json({ message: 'Could not compute task priorities.' });
  }
});

// ─────────────────────────────────────────────
// GET /api/tasks/:id
// Get single task (must belong to user)
// ─────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM tasks WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ message: 'Task not found.' });
    }
    return res.json(rows[0]);
  } catch (err) {
    console.error('Get task error:', err);
    return res.status(500).json({ message: 'Could not fetch task.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/tasks
// Create a new task
// Body: { title, description?, due_date, priority?, status? }
// ─────────────────────────────────────────────
router.post('/', async (req, res) => {
  const {
    title, description, due_date, priority, status,
    category, estimated_duration, start_time, end_time, prep_area_id, event_type
  } = req.body;

  if (!title || !due_date) {
    return res.status(400).json({ message: 'Title and due date are required.' });
  }

  const validPriorities = ['low', 'medium', 'high'];
  const validStatuses   = ['pending', 'completed', 'missed'];

  const finalPriority  = validPriorities.includes(priority) ? priority : 'medium';
  const finalStatus    = validStatuses.includes(status) ? status : 'pending';
  const completedAt    = finalStatus === 'completed' ? new Date() : null;
  const finalEventType = isValidEventType(event_type) ? event_type : DEFAULT_KEY;

  try {
    const [result] = await pool.query(
      `INSERT INTO tasks
         (user_id, title, description, due_date, priority, status,
          category, estimated_duration, start_time, end_time, completed_at, prep_area_id, event_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id, title.trim(), description || null, due_date, finalPriority, finalStatus,
        category || null, estimated_duration || null, start_time || null, end_time || null, completedAt,
        prep_area_id || null, finalEventType
      ]
    );

    return res.status(201).json({
      message: 'Task created.',
      taskId: result.insertId
    });
  } catch (err) {
    console.error('Create task error:', err);
    return res.status(500).json({ message: 'Could not create task.' });
  }
});

// ─────────────────────────────────────────────
// PUT /api/tasks/:id
// Update a task (must belong to user)
// Body: any subset of { title, description, due_date, priority, status }
// ─────────────────────────────────────────────
router.put('/:id', async (req, res) => {
  const {
    title, description, due_date, priority, status,
    category, estimated_duration, start_time, end_time, prep_area_id, event_type
  } = req.body;

  if (event_type !== undefined && !isValidEventType(event_type)) {
    return res.status(400).json({ message: 'Unknown task type.' });
  }

  // Build dynamic update query — only update provided fields
  const fields = [];
  const values = [];

  if (title              !== undefined) { fields.push('title = ?');              values.push(title.trim()); }
  if (description        !== undefined) { fields.push('description = ?');        values.push(description || null); }
  if (due_date           !== undefined) { fields.push('due_date = ?');           values.push(due_date); }
  if (priority           !== undefined) { fields.push('priority = ?');           values.push(priority); }
  if (category           !== undefined) { fields.push('category = ?');           values.push(category || null); }
  if (estimated_duration !== undefined) { fields.push('estimated_duration = ?'); values.push(estimated_duration || null); }
  if (start_time         !== undefined) { fields.push('start_time = ?');         values.push(start_time || null); }
  if (end_time           !== undefined) { fields.push('end_time = ?');           values.push(end_time || null); }
  if (prep_area_id       !== undefined) { fields.push('prep_area_id = ?');       values.push(prep_area_id || null); }
  if (event_type         !== undefined) { fields.push('event_type = ?');         values.push(event_type); }
  if (status             !== undefined) {
    fields.push('status = ?');
    values.push(status);
    fields.push('completed_at = ?');
    values.push(status === 'completed' ? new Date() : null);
  }

  if (fields.length === 0) {
    return res.status(400).json({ message: 'No fields to update.' });
  }

  values.push(req.params.id, req.user.id); // for WHERE clause

  try {
    const [result] = await pool.query(
      `UPDATE tasks SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`,
      values
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Task not found or not yours.' });
    }

    // Finishing a task credits a session to every prep topic it covers, which
    // is how syllabus progress advances — from work done, not work planned.
    let topicsCredited = 0;
    if (status === 'completed') {
      const { creditSessionsForTask } = require('./prep');
      topicsCredited = await creditSessionsForTask(req.user.id, Number(req.params.id));
    }

    return res.json({ message: 'Task updated.', topics_credited: topicsCredited });
  } catch (err) {
    console.error('Update task error:', err);
    return res.status(500).json({ message: 'Could not update task.' });
  }
});

// ─────────────────────────────────────────────
// DELETE /api/tasks/:id
// Delete a task (must belong to user)
// ─────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM tasks WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Task not found or not yours.' });
    }

    return res.json({ message: 'Task deleted.' });
  } catch (err) {
    console.error('Delete task error:', err);
    return res.status(500).json({ message: 'Could not delete task.' });
  }
});

module.exports = router;
