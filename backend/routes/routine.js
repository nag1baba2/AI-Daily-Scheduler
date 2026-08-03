// routes/routine.js — global routine anchors (sleep, meals) applied to every day.
//
// Unlike timetable_blocks (which are per-day and represent hard external
// commitments like a lecture), an anchor is a default that applies uniformly
// across the week and is shiftable — the planner can move dinner by 30
// minutes for an exam, but it can't move a lecture at all.

const express        = require('express');
const { pool }        = require('../db');
const authMiddleware  = require('../middleware/auth');
const { checkOverlap } = require('../scheduleOverlap');

const router = express.Router();

router.use(authMiddleware);

const VALID_ANCHOR_TYPES = ['sleep', 'meal', 'other'];

// ─────────────────────────────────────────────
// GET /api/routine/anchors
// ─────────────────────────────────────────────
router.get('/anchors', async (req, res) => {
  try {
    const [anchors] = await pool.query(
      `SELECT id, label, anchor_type, start_time, end_time, shiftable
       FROM routine_anchors WHERE user_id = ? ORDER BY start_time ASC`,
      [req.user.id]
    );
    return res.json(anchors);
  } catch (err) {
    console.error('Get anchors error:', err);
    return res.status(500).json({ message: 'Could not fetch your routine.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/routine/anchors
// Body: { label, anchor_type?, start_time, end_time, shiftable? }
// An anchor applies to every day, so it's checked against every day's
// timetable blocks, not just one.
// ─────────────────────────────────────────────
router.post('/anchors', async (req, res) => {
  const { label, anchor_type, start_time, end_time, shiftable } = req.body;

  if (!label || !start_time || !end_time) {
    return res.status(400).json({ message: 'Label, start time and end time are required.' });
  }
  // end <= start is allowed and means the range crosses midnight (sleep is the
  // obvious case) — only a zero-length range is actually invalid.
  if (start_time === end_time) {
    return res.status(400).json({ message: 'Start and end time can\'t be the same.' });
  }

  try {
    const conflict = await checkOverlap(req.user.id, { start_time, end_time, appliesToAllDays: true });
    if (conflict) {
      return res.status(409).json({ message: `That overlaps with "${conflict.label}" (${conflict.start_time}–${conflict.end_time}${conflict.day ? ' on ' + conflict.day : ''}).` });
    }

    const [result] = await pool.query(
      `INSERT INTO routine_anchors (user_id, label, anchor_type, start_time, end_time, shiftable)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.user.id, label.trim().slice(0, 100), VALID_ANCHOR_TYPES.includes(anchor_type) ? anchor_type : 'other',
       start_time, end_time, shiftable === false ? 0 : 1]
    );
    return res.status(201).json({ message: 'Anchor added.', anchorId: result.insertId });
  } catch (err) {
    console.error('Create anchor error:', err);
    return res.status(500).json({ message: 'Could not add that anchor.' });
  }
});

router.put('/anchors/:id', async (req, res) => {
  const { label, anchor_type, start_time, end_time, shiftable } = req.body;
  const fields = [];
  const values = [];

  if (label      !== undefined) { fields.push('label = ?');      values.push(String(label).trim().slice(0, 100)); }
  if (anchor_type !== undefined) { fields.push('anchor_type = ?'); values.push(VALID_ANCHOR_TYPES.includes(anchor_type) ? anchor_type : 'other'); }
  if (start_time !== undefined) { fields.push('start_time = ?'); values.push(start_time); }
  if (end_time   !== undefined) { fields.push('end_time = ?');   values.push(end_time); }
  if (shiftable  !== undefined) { fields.push('shiftable = ?');  values.push(shiftable ? 1 : 0); }

  if (fields.length === 0) return res.status(400).json({ message: 'No fields to update.' });

  try {
    if (start_time !== undefined || end_time !== undefined) {
      const [[existing]] = await pool.query(
        'SELECT start_time, end_time FROM routine_anchors WHERE id = ? AND user_id = ?',
        [req.params.id, req.user.id]
      );
      if (!existing) return res.status(404).json({ message: 'Anchor not found.' });

      const newStart = start_time !== undefined ? start_time : existing.start_time;
      const newEnd   = end_time   !== undefined ? end_time   : existing.end_time;
      if (newStart === newEnd) return res.status(400).json({ message: 'Start and end time can\'t be the same.' });

      const conflict = await checkOverlap(req.user.id, {
        start_time: newStart, end_time: newEnd, appliesToAllDays: true, excludeAnchorId: req.params.id,
      });
      if (conflict) {
        return res.status(409).json({ message: `That overlaps with "${conflict.label}" (${conflict.start_time}–${conflict.end_time}${conflict.day ? ' on ' + conflict.day : ''}).` });
      }
    }

    values.push(req.params.id, req.user.id);
    const [result] = await pool.query(
      `UPDATE routine_anchors SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, values
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Anchor not found.' });
    return res.json({ message: 'Anchor updated.' });
  } catch (err) {
    console.error('Update anchor error:', err);
    return res.status(500).json({ message: 'Could not update that anchor.' });
  }
});

router.delete('/anchors/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM routine_anchors WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Anchor not found.' });
    return res.json({ message: 'Anchor deleted.' });
  } catch (err) {
    console.error('Delete anchor error:', err);
    return res.status(500).json({ message: 'Could not delete that anchor.' });
  }
});

module.exports = router;
