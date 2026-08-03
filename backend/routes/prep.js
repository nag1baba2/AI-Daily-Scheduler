// routes/prep.js — preparation plans: the work behind a dated commitment.
//
// One plan per event. An exam plan holds subjects (each with its own date);
// an interview plan holds weighted skill areas. Under both sit topics, whose
// progress is what the planner reads to decide what still needs studying.
//
// Same rule as everywhere else in this app: extraction only ever *proposes*.
// Nothing is written until the user confirms it.

const express        = require('express');
const { pool }        = require('../db');
const authMiddleware  = require('../middleware/auth');
const { extractPrepPlan } = require('../prepExtractor');

const router = express.Router();

router.use(authMiddleware);

const VALID_PLAN_TYPES  = ['exam', 'interview', 'other'];
const VALID_ITEM_STATUS = ['pending', 'in_progress', 'completed'];

// Plans whose date has passed stop cluttering the active list. Runs on read
// rather than on a schedule, same approach as overdue tasks.
async function archivePastPlans(userId) {
  await pool.query(
    `UPDATE prep_plans SET status = 'archived'
     WHERE user_id = ? AND status = 'active'
       AND target_date IS NOT NULL AND target_date < CURDATE()`,
    [userId]
  );
}

// ─────────────────────────────────────────────
// GET /api/prep?include_archived=1
// Full plan tree with progress, in one round trip.
// ─────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    await archivePastPlans(req.user.id);

    const includeArchived = req.query.include_archived === '1';
    const [plans] = await pool.query(
      `SELECT p.id, p.task_id, p.plan_type, p.title, p.target_date, p.status, p.created_at,
              t.title AS task_title
       FROM prep_plans p
       LEFT JOIN tasks t ON t.id = p.task_id
       WHERE p.user_id = ? ${includeArchived ? '' : "AND p.status = 'active'"}
       ORDER BY (p.target_date IS NULL), p.target_date ASC`,
      [req.user.id]
    );

    if (plans.length === 0) return res.json([]);

    const planIds = plans.map(p => p.id);
    const [areas] = await pool.query(
      `SELECT id, prep_plan_id, name, target_date, weight
       FROM prep_areas WHERE prep_plan_id IN (?)
       ORDER BY (target_date IS NULL), target_date ASC, id ASC`,
      [planIds]
    );

    const areaIds = areas.map(a => a.id);
    const [items] = areaIds.length
      ? await pool.query(
          `SELECT id, prep_area_id, name, note, status, sessions_done, sessions_target,
                  manual_override, source
           FROM prep_items WHERE prep_area_id IN (?) ORDER BY id ASC`,
          [areaIds]
        )
      : [[]];

    const itemsByArea = {};
    for (const it of items) (itemsByArea[it.prep_area_id] = itemsByArea[it.prep_area_id] || []).push(it);

    const areasByPlan = {};
    for (const a of areas) {
      const areaItems = itemsByArea[a.id] || [];
      const done = areaItems.filter(i => i.status === 'completed').length;
      (areasByPlan[a.prep_plan_id] = areasByPlan[a.prep_plan_id] || []).push({
        ...a,
        items: areaItems,
        progress: { total: areaItems.length, completed: done },
      });
    }

    return res.json(plans.map(p => {
      const planAreas = areasByPlan[p.id] || [];
      const total     = planAreas.reduce((s, a) => s + a.progress.total, 0);
      const completed = planAreas.reduce((s, a) => s + a.progress.completed, 0);
      return {
        ...p,
        areas: planAreas,
        progress: { total, completed, percent: total ? Math.round((completed / total) * 100) : 0 },
      };
    }));
  } catch (err) {
    console.error('Get prep plans error:', err);
    return res.status(500).json({ message: 'Could not fetch preparation plans.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/prep/extract
// Body: { plan_type, title, target_date?, task_id?, user_note?, document_ids[] }
// Reads the documents and proposes a plan. Saves nothing.
// ─────────────────────────────────────────────
router.post('/extract', async (req, res) => {
  const { plan_type, title, target_date, task_id, user_note, document_ids } = req.body;

  if (!VALID_PLAN_TYPES.includes(plan_type)) {
    return res.status(400).json({ message: 'Choose whether this is exam, interview or other preparation.' });
  }
  if (!title || !String(title).trim()) {
    return res.status(400).json({ message: 'A title is required.' });
  }
  if (!Array.isArray(document_ids) || document_ids.length === 0) {
    return res.status(400).json({ message: 'Attach at least one document to build a plan from.' });
  }

  try {
    // Only the user's own documents, so an id from elsewhere reads nothing
    const [docs] = await pool.query(
      `SELECT id, filename, doc_type, extracted_text FROM documents
       WHERE user_id = ? AND id IN (?)`,
      [req.user.id, document_ids]
    );
    if (docs.length === 0) {
      return res.status(404).json({ message: 'Those documents were not found.' });
    }

    const proposal = await extractPrepPlan({
      planType: plan_type,
      title: String(title).trim(),
      targetDate: target_date || null,
      userNote: user_note || null,
      documents: docs.map(d => ({ filename: d.filename, doc_type: d.doc_type, text: d.extracted_text || '' })),
    });

    return res.json({
      proposal,
      meta: {
        plan_type,
        title: String(title).trim(),
        target_date: target_date || null,
        task_id: task_id ? Number(task_id) : null,
        document_ids: docs.map(d => d.id),
      },
    });
  } catch (err) {
    if (err.code === 'NO_API_KEY') {
      return res.status(503).json({ message: 'AI is not configured — add GROQ_API_KEY to backend/.env.' });
    }
    if (err.code === 'RATE_LIMITED') {
      return res.status(429).json({ message: 'The AI is rate limited right now. Try again in a minute.' });
    }
    console.error('Prep extract error:', err);
    return res.status(500).json({ message: 'Could not build a plan from those documents.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/prep/confirm
// Body: { meta, proposal }
// Saves a proposal the user has reviewed.
// ─────────────────────────────────────────────
router.post('/confirm', async (req, res) => {
  const { meta, proposal } = req.body;

  if (!meta || !proposal || !Array.isArray(proposal.areas)) {
    return res.status(400).json({ message: 'Nothing to save.' });
  }
  if (!VALID_PLAN_TYPES.includes(meta.plan_type)) {
    return res.status(400).json({ message: 'Invalid plan type.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // A task the plan hangs off must be the user's own
    let taskId = null;
    if (meta.task_id) {
      const [[owned]] = await conn.query(
        'SELECT id FROM tasks WHERE id = ? AND user_id = ?', [meta.task_id, req.user.id]
      );
      taskId = owned ? owned.id : null;
    }

    const sourceDocId = Array.isArray(meta.document_ids) && meta.document_ids.length
      ? meta.document_ids[0] : null;

    const [planResult] = await conn.query(
      `INSERT INTO prep_plans (user_id, task_id, plan_type, title, target_date)
       VALUES (?, ?, ?, ?, ?)`,
      [req.user.id, taskId, meta.plan_type, String(meta.title || 'Preparation').slice(0, 150), meta.target_date || null]
    );
    const planId = planResult.insertId;

    let areaCount = 0;
    let itemCount = 0;

    for (const area of proposal.areas) {
      if (!area || !area.name) continue;
      const [areaResult] = await conn.query(
        `INSERT INTO prep_areas (prep_plan_id, name, target_date, weight, source_document_id)
         VALUES (?, ?, ?, ?, ?)`,
        [planId, String(area.name).slice(0, 150), area.target_date || null,
         Number.isFinite(area.weight) && area.weight > 0 ? Math.round(area.weight) : 1, sourceDocId]
      );
      areaCount++;

      for (const item of (area.items || [])) {
        if (!item || !item.name) continue;
        await conn.query(
          `INSERT INTO prep_items (prep_area_id, name, note, source, source_document_id)
           VALUES (?, ?, ?, 'document', ?)`,
          [areaResult.insertId, String(item.name).slice(0, 255),
           item.note ? String(item.note).slice(0, 255) : null, sourceDocId]
        );
        itemCount++;
      }
    }

    await conn.commit();
    return res.status(201).json({
      message: 'Preparation plan saved.',
      planId,
      created: { areas: areaCount, items: itemCount },
    });
  } catch (err) {
    await conn.rollback();
    console.error('Prep confirm error:', err);
    return res.status(500).json({ message: 'Could not save that plan.' });
  } finally {
    conn.release();
  }
});

// ─────────────────────────────────────────────
// PUT /api/prep/:id   — rename, re-date or archive a plan
// DELETE /api/prep/:id
// ─────────────────────────────────────────────
router.put('/:id', async (req, res) => {
  const { title, target_date, status } = req.body;
  const fields = [];
  const values = [];

  if (title       !== undefined) { fields.push('title = ?');       values.push(String(title).slice(0, 150)); }
  if (target_date !== undefined) { fields.push('target_date = ?'); values.push(target_date || null); }
  if (status      !== undefined) {
    if (!['active', 'archived'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status.' });
    }
    fields.push('status = ?'); values.push(status);
  }
  if (fields.length === 0) return res.status(400).json({ message: 'No fields to update.' });

  values.push(req.params.id, req.user.id);
  try {
    const [result] = await pool.query(
      `UPDATE prep_plans SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, values
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Plan not found.' });
    return res.json({ message: 'Plan updated.' });
  } catch (err) {
    console.error('Update prep plan error:', err);
    return res.status(500).json({ message: 'Could not update that plan.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM prep_plans WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Plan not found.' });
    return res.json({ message: 'Plan deleted.' });
  } catch (err) {
    console.error('Delete prep plan error:', err);
    return res.status(500).json({ message: 'Could not delete that plan.' });
  }
});

// ─────────────────────────────────────────────
// Areas
// ─────────────────────────────────────────────
router.post('/:id/areas', async (req, res) => {
  const { name, target_date, weight } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ message: 'A name is required.' });
  }
  try {
    const [[plan]] = await pool.query(
      'SELECT id FROM prep_plans WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]
    );
    if (!plan) return res.status(404).json({ message: 'Plan not found.' });

    const [result] = await pool.query(
      'INSERT INTO prep_areas (prep_plan_id, name, target_date, weight) VALUES (?, ?, ?, ?)',
      [plan.id, String(name).trim().slice(0, 150), target_date || null, Number(weight) > 0 ? Math.round(weight) : 1]
    );
    return res.status(201).json({ message: 'Area added.', areaId: result.insertId });
  } catch (err) {
    console.error('Create prep area error:', err);
    return res.status(500).json({ message: 'Could not add that area.' });
  }
});

router.put('/areas/:areaId', async (req, res) => {
  const { name, target_date, weight } = req.body;
  const fields = [];
  const values = [];
  // Columns are qualified because prep_areas and prep_plans share column names
  // (target_date exists on both) — an unqualified SET is ambiguous in a join.
  if (name        !== undefined) { fields.push('a.name = ?');        values.push(String(name).trim().slice(0, 150)); }
  if (target_date !== undefined) { fields.push('a.target_date = ?'); values.push(target_date || null); }
  if (weight      !== undefined) { fields.push('a.weight = ?');      values.push(Number(weight) > 0 ? Math.round(weight) : 1); }
  if (fields.length === 0) return res.status(400).json({ message: 'No fields to update.' });

  values.push(req.params.areaId, req.user.id);
  try {
    const [result] = await pool.query(
      `UPDATE prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
       SET ${fields.join(', ')} WHERE a.id = ? AND p.user_id = ?`, values
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Area not found.' });
    return res.json({ message: 'Area updated.' });
  } catch (err) {
    console.error('Update prep area error:', err);
    return res.status(500).json({ message: 'Could not update that area.' });
  }
});

router.delete('/areas/:areaId', async (req, res) => {
  try {
    const [result] = await pool.query(
      `DELETE a FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE a.id = ? AND p.user_id = ?`, [req.params.areaId, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Area not found.' });
    return res.json({ message: 'Area deleted.' });
  } catch (err) {
    console.error('Delete prep area error:', err);
    return res.status(500).json({ message: 'Could not delete that area.' });
  }
});

// ─────────────────────────────────────────────
// Items (topics)
// Extra topics outside the syllabus are added here, tagged source='manual'.
// ─────────────────────────────────────────────
router.post('/areas/:areaId/items', async (req, res) => {
  const { name, note, sessions_target } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ message: 'A topic name is required.' });
  }
  try {
    const [[area]] = await pool.query(
      `SELECT a.id FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE a.id = ? AND p.user_id = ?`, [req.params.areaId, req.user.id]
    );
    if (!area) return res.status(404).json({ message: 'Area not found.' });

    const [result] = await pool.query(
      `INSERT INTO prep_items (prep_area_id, name, note, sessions_target, source)
       VALUES (?, ?, ?, ?, 'manual')`,
      [area.id, String(name).trim().slice(0, 255), note ? String(note).slice(0, 255) : null,
       Number(sessions_target) > 0 ? Math.round(sessions_target) : 2]
    );
    return res.status(201).json({ message: 'Topic added.', itemId: result.insertId });
  } catch (err) {
    console.error('Create prep item error:', err);
    return res.status(500).json({ message: 'Could not add that topic.' });
  }
});

// Setting status by hand sets manual_override, so automatic session counting
// can never undo a decision the user made deliberately.
router.put('/items/:itemId', async (req, res) => {
  const { name, note, status, sessions_target } = req.body;
  const fields = [];
  const values = [];

  // Qualified with i. because prep_items and prep_plans both have a `status`
  // column — an unqualified SET is ambiguous across the join.
  if (name            !== undefined) { fields.push('i.name = ?'); values.push(String(name).trim().slice(0, 255)); }
  if (note            !== undefined) { fields.push('i.note = ?'); values.push(note ? String(note).slice(0, 255) : null); }
  if (sessions_target !== undefined) { fields.push('i.sessions_target = ?'); values.push(Number(sessions_target) > 0 ? Math.round(sessions_target) : 2); }
  if (status          !== undefined) {
    if (!VALID_ITEM_STATUS.includes(status)) {
      return res.status(400).json({ message: 'Invalid status.' });
    }
    fields.push('i.status = ?', 'i.manual_override = 1');
    values.push(status);
  }
  if (fields.length === 0) return res.status(400).json({ message: 'No fields to update.' });

  values.push(req.params.itemId, req.user.id);
  try {
    const [result] = await pool.query(
      `UPDATE prep_items i
       JOIN prep_areas a ON a.id = i.prep_area_id
       JOIN prep_plans p ON p.id = a.prep_plan_id
       SET ${fields.join(', ')} WHERE i.id = ? AND p.user_id = ?`, values
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Topic not found.' });
    return res.json({ message: 'Topic updated.' });
  } catch (err) {
    console.error('Update prep item error:', err);
    return res.status(500).json({ message: 'Could not update that topic.' });
  }
});

router.delete('/items/:itemId', async (req, res) => {
  try {
    const [result] = await pool.query(
      `DELETE i FROM prep_items i
       JOIN prep_areas a ON a.id = i.prep_area_id
       JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE i.id = ? AND p.user_id = ?`, [req.params.itemId, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Topic not found.' });
    return res.json({ message: 'Topic deleted.' });
  } catch (err) {
    console.error('Delete prep item error:', err);
    return res.status(500).json({ message: 'Could not delete that topic.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/prep/suggest-links
// Body: { task_id }
// Matches a task against the user's topics and returns ranked suggestions.
//
// Deliberately suggest-only. Auto-linking would be dangerous: "waves" could
// mean Waves or Wave Optics, and silently marking the wrong topic as covered
// means the user never studies it. The user confirms, then we link.
// ─────────────────────────────────────────────
router.post('/suggest-links', async (req, res) => {
  const { task_id } = req.body;
  if (!task_id) return res.status(400).json({ message: 'task_id is required.' });

  try {
    const [[task]] = await pool.query(
      'SELECT id, title, description FROM tasks WHERE id = ? AND user_id = ?',
      [task_id, req.user.id]
    );
    if (!task) return res.status(404).json({ message: 'Task not found.' });

    const [topics] = await pool.query(
      `SELECT i.id, i.name, a.name AS area_name, p.title AS plan_title
       FROM prep_items i
       JOIN prep_areas a ON a.id = i.prep_area_id
       JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE p.user_id = ? AND p.status = 'active' AND i.status != 'completed'`,
      [req.user.id]
    );
    if (topics.length === 0) return res.json([]);

    const [linked] = await pool.query(
      'SELECT prep_item_id FROM task_prep_items WHERE task_id = ?', [task_id]
    );
    const alreadyLinked = new Set(linked.map(l => l.prep_item_id));

    // Same local sentence-transformer used for document search, so a task
    // phrased differently from the syllabus still matches on meaning.
    const { embed, cosineSimilarity } = require('../embeddings');
    const queryVector = await embed([task.title, task.description].filter(Boolean).join('. '));

    const scored = [];
    for (const t of topics) {
      if (alreadyLinked.has(t.id)) continue;
      const vector = await embed(`${t.name} (${t.area_name})`);
      scored.push({
        topic_id: t.id,
        topic: t.name,
        area: t.area_name,
        plan: t.plan_title,
        similarity: Number(cosineSimilarity(queryVector, vector).toFixed(4)),
      });
    }

    // Below this the matches are noise rather than genuine candidates
    return res.json(
      scored.filter(s => s.similarity >= 0.35)
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 6)
    );
  } catch (err) {
    console.error('Suggest links error:', err);
    return res.status(500).json({ message: 'Could not suggest topics for that task.' });
  }
});

// ─────────────────────────────────────────────
// GET /api/prep/tasks/:taskId/topics
// Topics already linked to a task.
// ─────────────────────────────────────────────
router.get('/tasks/:taskId/topics', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT i.id AS topic_id, i.name AS topic, i.status, a.name AS area, p.title AS plan
       FROM task_prep_items tpi
       JOIN prep_items i ON i.id = tpi.prep_item_id
       JOIN prep_areas a ON a.id = i.prep_area_id
       JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE tpi.task_id = ? AND p.user_id = ?`,
      [req.params.taskId, req.user.id]
    );
    return res.json(rows);
  } catch (err) {
    console.error('Get task topics error:', err);
    return res.status(500).json({ message: 'Could not fetch linked topics.' });
  }
});

// ─────────────────────────────────────────────
// GET /api/prep/coverage
// Every outstanding topic with whether it still needs planning, and why.
// ─────────────────────────────────────────────
router.get('/coverage', async (req, res) => {
  try {
    const { getTopicCoverage } = require('../coverage');
    return res.json(await getTopicCoverage(req.user.id));
  } catch (err) {
    console.error('Coverage error:', err);
    return res.status(500).json({ message: 'Could not compute coverage.' });
  }
});

// ─────────────────────────────────────────────
// Task ↔ topic links
// POST/DELETE /api/prep/items/:itemId/tasks  Body: { task_id }
// ─────────────────────────────────────────────
router.post('/items/:itemId/tasks', async (req, res) => {
  const { task_id } = req.body;
  if (!task_id) return res.status(400).json({ message: 'task_id is required.' });
  try {
    const [[owned]] = await pool.query(
      `SELECT
         (SELECT COUNT(*) FROM tasks WHERE id = ? AND user_id = ?) AS task_ok,
         (SELECT COUNT(*) FROM prep_items i
            JOIN prep_areas a ON a.id = i.prep_area_id
            JOIN prep_plans p ON p.id = a.prep_plan_id
          WHERE i.id = ? AND p.user_id = ?) AS item_ok`,
      [task_id, req.user.id, req.params.itemId, req.user.id]
    );
    if (!owned.task_ok || !owned.item_ok) {
      return res.status(404).json({ message: 'Task or topic not found.' });
    }
    await pool.query(
      'INSERT IGNORE INTO task_prep_items (task_id, prep_item_id) VALUES (?, ?)',
      [task_id, req.params.itemId]
    );
    return res.json({ message: 'Task linked to topic.' });
  } catch (err) {
    console.error('Link task to topic error:', err);
    return res.status(500).json({ message: 'Could not link that task.' });
  }
});

router.delete('/items/:itemId/tasks', async (req, res) => {
  const { task_id } = req.body;
  if (!task_id) return res.status(400).json({ message: 'task_id is required.' });
  try {
    const [result] = await pool.query(
      `DELETE tpi FROM task_prep_items tpi
       JOIN tasks t ON t.id = tpi.task_id
       WHERE tpi.task_id = ? AND tpi.prep_item_id = ? AND t.user_id = ?`,
      [task_id, req.params.itemId, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'That link does not exist.' });
    return res.json({ message: 'Task unlinked from topic.' });
  } catch (err) {
    console.error('Unlink task from topic error:', err);
    return res.status(500).json({ message: 'Could not unlink that task.' });
  }
});

// Called when a task is completed: credits a session to every topic it covers.
// Progress therefore reflects work actually finished, never work merely planned.
// A topic the user has judged by hand is left alone.
async function creditSessionsForTask(userId, taskId) {
  const [items] = await pool.query(
    `SELECT i.id FROM task_prep_items tpi
     JOIN prep_items i ON i.id = tpi.prep_item_id
     JOIN prep_areas a ON a.id = i.prep_area_id
     JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE tpi.task_id = ? AND p.user_id = ?`,
    [taskId, userId]
  );
  if (items.length === 0) return 0;

  const ids = items.map(i => i.id);
  // MySQL evaluates SET left-to-right against already-updated values, so the
  // status CASE below sees the incremented sessions_done — compare against it
  // directly rather than adding 1 again.
  await pool.query(
    `UPDATE prep_items
     SET sessions_done = sessions_done + 1,
         status = CASE
           WHEN manual_override = 1 THEN status
           WHEN sessions_done >= sessions_target THEN 'completed'
           ELSE 'in_progress'
         END
     WHERE id IN (?)`,
    [ids]
  );
  return ids.length;
}

module.exports = router;
module.exports.creditSessionsForTask = creditSessionsForTask;
