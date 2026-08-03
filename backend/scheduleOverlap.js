// scheduleOverlap.js — shared overlap check for timetable blocks and routine
// anchors, since both represent "unavailable" time and can't be validated
// independently: an anchor spans every day, so adding one has to check against
// blocks on every day, not just one.

const { pool } = require('./db');

// A range where end <= start (e.g. 23:00–06:30) crosses midnight — sleep is
// the obvious case. Expand it into up to two same-day segments so overlap
// checking doesn't need to reason about wraparound directly.
function expandRange(start, end) {
  if (end > start) return [[start, end]];
  return [['00:00', end], [start, '23:59:59']];
}

function rangesOverlap(startA, endA, startB, endB) {
  for (const [s1, e1] of expandRange(startA, endA)) {
    for (const [s2, e2] of expandRange(startB, endB)) {
      if (s1 < e2 && s2 < e1) return true;
    }
  }
  return false;
}

// Returns the first conflicting item, or null. A day-specific range (a
// timetable block) is checked against same-day blocks plus all anchors.
// An every-day range (an anchor) is checked against all blocks on every day
// plus all other anchors.
async function checkOverlap(userId, { day_of_week, start_time, end_time, appliesToAllDays = false, excludeBlockId = null, excludeAnchorId = null }) {
  const [anchors] = await pool.query(
    `SELECT id, label, start_time, end_time FROM routine_anchors
     WHERE user_id = ? ${excludeAnchorId ? 'AND id != ?' : ''}`,
    excludeAnchorId ? [userId, excludeAnchorId] : [userId]
  );
  for (const a of anchors) {
    if (rangesOverlap(start_time, end_time, a.start_time, a.end_time)) {
      return { label: a.label, start_time: a.start_time.slice(0, 5), end_time: a.end_time.slice(0, 5), day: null };
    }
  }

  const dayFilter = appliesToAllDays ? '' : 'AND day_of_week = ?';
  const params = appliesToAllDays ? [userId] : [userId, day_of_week];
  const [blocks] = await pool.query(
    `SELECT id, label, day_of_week, start_time, end_time FROM timetable_blocks
     WHERE user_id = ? ${dayFilter} ${excludeBlockId ? 'AND id != ?' : ''}`,
    excludeBlockId ? [...params, excludeBlockId] : params
  );
  for (const b of blocks) {
    if (rangesOverlap(start_time, end_time, b.start_time, b.end_time)) {
      return { label: b.label, start_time: b.start_time.slice(0, 5), end_time: b.end_time.slice(0, 5), day: b.day_of_week };
    }
  }

  return null;
}

module.exports = { checkOverlap, rangesOverlap };
