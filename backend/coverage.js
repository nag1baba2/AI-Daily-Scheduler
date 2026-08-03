// coverage.js — decides which prep topics still need to be scheduled.
//
// The problem this solves: if you write your own todo "study waves and thermo",
// the planner must not also generate sessions for Waves and Thermodynamics —
// otherwise you get told to do the same work twice.
//
// Topics are the single source of truth. Both hand-written todos and generated
// sessions are just tasks linked to a topic, so "is this covered?" is simply
// "does an open task point at it?".
//
// Coverage is deliberately time-aware. An open task counts as coverage until
// either (a) it's been missed, or (b) the deadline is close enough that
// trusting an unfinished intention would cost you the topic. A silently
// un-studied topic before an exam is a much worse failure than being shown a
// topic twice — so when in doubt, it gets re-planned, with a visible reason.

const { pool } = require('./db');

const MS_PER_DAY = 86400000;

function daysUntil(date, today = new Date()) {
  if (!date) return null;
  const from = new Date(new Date(today).toDateString());
  const to   = new Date(new Date(date).toDateString());
  return Math.round((to - from) / MS_PER_DAY);
}

// Returns every not-yet-finished topic across the user's active plans, each
// annotated with whether it still needs planning and why.
async function getTopicCoverage(userId, { today = new Date() } = {}) {
  const [rows] = await pool.query(
    `SELECT
       i.id, i.name, i.status, i.sessions_done, i.sessions_target,
       a.id  AS area_id,   a.name AS area_name, a.target_date AS area_date, a.weight,
       p.id  AS plan_id,   p.title AS plan_title, p.plan_type, p.target_date AS plan_date
     FROM prep_items i
     JOIN prep_areas a ON a.id = i.prep_area_id
     JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE p.user_id = ? AND p.status = 'active'
     ORDER BY (a.target_date IS NULL), a.target_date ASC, a.id ASC, i.id ASC`,
    [userId]
  );

  if (rows.length === 0) return [];

  // Open tasks pointing at each topic. A completed task isn't coverage (the
  // work is done, the topic advances by session count instead), and a missed
  // task isn't coverage either — that intention already failed once.
  const [links] = await pool.query(
    `SELECT tpi.prep_item_id, t.id AS task_id, t.title, t.status, t.due_date
     FROM task_prep_items tpi
     JOIN tasks t ON t.id = tpi.task_id
     WHERE t.user_id = ?`,
    [userId]
  );

  const linksByItem = {};
  for (const l of links) (linksByItem[l.prep_item_id] = linksByItem[l.prep_item_id] || []).push(l);

  // Deadline pressure is judged per area: if there are fewer days left than
  // topics still outstanding, there's no slack to rely on an unfinished task.
  const outstandingByArea = {};
  for (const r of rows) {
    if (r.status !== 'completed') {
      outstandingByArea[r.area_id] = (outstandingByArea[r.area_id] || 0) + 1;
    }
  }

  return rows
    .filter(r => r.status !== 'completed')
    .map(r => {
      const taskLinks   = linksByItem[r.id] || [];
      const openTasks   = taskLinks.filter(t => t.status === 'pending');
      const missedTasks = taskLinks.filter(t => t.status === 'missed');

      const deadline    = r.area_date || r.plan_date;
      const daysLeft    = daysUntil(deadline, today);
      const outstanding = outstandingByArea[r.area_id] || 0;

      // Fewer days than topics means every remaining day is spoken for
      const underPressure = daysLeft !== null && daysLeft < outstanding;

      let needsPlanning = true;
      let reason        = 'not yet covered by any task';

      if (openTasks.length > 0) {
        if (underPressure) {
          needsPlanning = true;
          reason = `re-planned: "${openTasks[0].title}" is still open and only ${daysLeft} day${daysLeft === 1 ? '' : 's'} remain for ${outstanding} topic${outstanding === 1 ? '' : 's'}`;
        } else {
          needsPlanning = false;
          reason = `already covered by your task "${openTasks[0].title}"`;
        }
      } else if (missedTasks.length > 0) {
        reason = `re-planned: your task "${missedTasks[0].title}" was missed`;
      }

      return {
        topic_id: r.id,
        topic: r.name,
        area: r.area_name,
        area_id: r.area_id,
        plan: r.plan_title,
        plan_type: r.plan_type,
        weight: r.weight,
        target_date: deadline ? new Date(deadline).toISOString().slice(0, 10) : null,
        days_away: daysLeft,
        status: r.status,
        sessions: `${r.sessions_done}/${r.sessions_target}`,
        needs_planning: needsPlanning,
        reason,
        covered_by: openTasks.map(t => t.title),
      };
    });
}

// Their locked answer for two exams in one week was block scheduling: finish one
// subject before starting the next, nearest deadline first. The guard stops a
// later exam being starved — any area whose own deadline is within a week is
// allowed through even if an earlier block isn't finished.
const STARVATION_GUARD_DAYS = 7;

function orderForBlockScheduling(topics) {
  const byArea = {};
  for (const t of topics) (byArea[t.area_id] = byArea[t.area_id] || []).push(t);

  const areas = Object.values(byArea).sort((a, b) => {
    const da = a[0].days_away, db = b[0].days_away;
    if (da === null) return 1;
    if (db === null) return -1;
    return da - db;
  });

  const ordered = [];
  areas.forEach((areaTopics, index) => {
    const daysAway = areaTopics[0].days_away;
    const urgent   = daysAway !== null && daysAway <= STARVATION_GUARD_DAYS;
    areaTopics.forEach(t => {
      ordered.push({
        ...t,
        // Nearest block first; a soon-to-be-examined area jumps the queue so it
        // isn't starved by an earlier block that hasn't finished yet.
        block_order: urgent ? 0 : index + 1,
        block_note: urgent && index > 0
          ? 'brought forward — its own deadline is close'
          : undefined,
      });
    });
  });

  return ordered.sort((a, b) =>
    a.block_order - b.block_order ||
    (a.days_away ?? 9999) - (b.days_away ?? 9999)
  );
}

// What the planner should actually schedule, in the order it should do it.
async function getTopicsToPlan(userId, options = {}) {
  const all = await getTopicCoverage(userId, options);
  return orderForBlockScheduling(all.filter(t => t.needs_planning));
}

module.exports = { getTopicCoverage, getTopicsToPlan, orderForBlockScheduling, daysUntil };
