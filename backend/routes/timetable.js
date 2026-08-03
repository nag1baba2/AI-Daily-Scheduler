// routes/timetable.js — CRUD for fixed weekly timetable blocks (protected, user-scoped)

const express       = require('express');
const { pool }       = require('../db');
const authMiddleware = require('../middleware/auth');
const { checkOverlap } = require('../scheduleOverlap');

const router = express.Router();

router.use(authMiddleware);

const VALID_DAYS  = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const VALID_TYPES = ['class', 'break', 'sleep', 'travel', 'study', 'other'];

// ─────────────────────────────────────────────
// GET /api/timetable
// Returns all fixed blocks, ordered by day then start time
// ─────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const [blocks] = await pool.query(
      `SELECT id, day_of_week, start_time, end_time, label, block_type, created_at
       FROM timetable_blocks
       WHERE user_id = ?
       ORDER BY FIELD(day_of_week, 'mon','tue','wed','thu','fri','sat','sun'), start_time ASC`,
      [req.user.id]
    );
    return res.json(blocks);
  } catch (err) {
    console.error('Get timetable error:', err);
    return res.status(500).json({ message: 'Could not fetch timetable.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/timetable
// Body: { day_of_week, start_time, end_time, label, block_type? }
// ─────────────────────────────────────────────
router.post('/', async (req, res) => {
  const { day_of_week, start_time, end_time, label, block_type } = req.body;

  if (!day_of_week || !start_time || !end_time || !label) {
    return res.status(400).json({ message: 'Day, start time, end time and label are required.' });
  }
  if (!VALID_DAYS.includes(day_of_week)) {
    return res.status(400).json({ message: 'Invalid day of week.' });
  }
  if (start_time === end_time) {
    return res.status(400).json({ message: 'Start and end time can\'t be the same.' });
  }

  const finalType = VALID_TYPES.includes(block_type) ? block_type : 'other';

  try {
    const conflict = await checkOverlap(req.user.id, { day_of_week, start_time, end_time });
    if (conflict) {
      return res.status(409).json({ message: `That overlaps with "${conflict.label}" (${conflict.start_time}–${conflict.end_time}${conflict.day ? '' : ' — a fixed routine block'}).` });
    }

    const [result] = await pool.query(
      'INSERT INTO timetable_blocks (user_id, day_of_week, start_time, end_time, label, block_type) VALUES (?, ?, ?, ?, ?, ?)',
      [req.user.id, day_of_week, start_time, end_time, label.trim(), finalType]
    );
    return res.status(201).json({ message: 'Timetable block created.', blockId: result.insertId });
  } catch (err) {
    console.error('Create timetable block error:', err);
    return res.status(500).json({ message: 'Could not create timetable block.' });
  }
});

// ─────────────────────────────────────────────
// PUT /api/timetable/:id
// Body: any subset of { day_of_week, start_time, end_time, label, block_type }
// ─────────────────────────────────────────────
router.put('/:id', async (req, res) => {
  const { day_of_week, start_time, end_time, label, block_type } = req.body;

  if (day_of_week !== undefined && !VALID_DAYS.includes(day_of_week)) {
    return res.status(400).json({ message: 'Invalid day of week.' });
  }

  const fields = [];
  const values = [];

  if (day_of_week !== undefined) { fields.push('day_of_week = ?'); values.push(day_of_week); }
  if (start_time  !== undefined) { fields.push('start_time = ?');  values.push(start_time); }
  if (end_time    !== undefined) { fields.push('end_time = ?');    values.push(end_time); }
  if (label       !== undefined) { fields.push('label = ?');       values.push(label.trim()); }
  if (block_type  !== undefined) { fields.push('block_type = ?');  values.push(block_type); }

  if (fields.length === 0) {
    return res.status(400).json({ message: 'No fields to update.' });
  }

  try {
    if (day_of_week !== undefined || start_time !== undefined || end_time !== undefined) {
      const [[existing]] = await pool.query(
        'SELECT day_of_week, start_time, end_time FROM timetable_blocks WHERE id = ? AND user_id = ?',
        [req.params.id, req.user.id]
      );
      if (!existing) return res.status(404).json({ message: 'Timetable block not found or not yours.' });

      const newDay   = day_of_week !== undefined ? day_of_week : existing.day_of_week;
      const newStart = start_time  !== undefined ? start_time  : existing.start_time;
      const newEnd   = end_time    !== undefined ? end_time    : existing.end_time;
      if (newStart === newEnd) return res.status(400).json({ message: 'Start and end time can\'t be the same.' });

      const conflict = await checkOverlap(req.user.id, {
        day_of_week: newDay, start_time: newStart, end_time: newEnd, excludeBlockId: req.params.id,
      });
      if (conflict) {
        return res.status(409).json({ message: `That overlaps with "${conflict.label}" (${conflict.start_time}–${conflict.end_time}).` });
      }
    }

    values.push(req.params.id, req.user.id);
    const [result] = await pool.query(
      `UPDATE timetable_blocks SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`,
      values
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Timetable block not found or not yours.' });
    }
    return res.json({ message: 'Timetable block updated.' });
  } catch (err) {
    console.error('Update timetable block error:', err);
    return res.status(500).json({ message: 'Could not update timetable block.' });
  }
});

// ─────────────────────────────────────────────
// DELETE /api/timetable/:id
// ─────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM timetable_blocks WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Timetable block not found or not yours.' });
    }
    return res.json({ message: 'Timetable block deleted.' });
  } catch (err) {
    console.error('Delete timetable block error:', err);
    return res.status(500).json({ message: 'Could not delete timetable block.' });
  }
});

module.exports = router;
