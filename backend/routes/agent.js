// routes/agent.js — agentic planning endpoints.
//
// Same confirm-before-save principle as everywhere else: /plan only proposes,
// the existing POST /api/schedule/apply is what actually writes.

const express        = require('express');
const { pool }        = require('../db');
const authMiddleware  = require('../middleware/auth');
const { agentPlanDay, agentAsk } = require('../agent');
const { buildSingleShotPlan } = require('./schedule');

const router = express.Router();

router.use(authMiddleware);

// ─────────────────────────────────────────────
// POST /api/agent/plan
// Body: { instruction? }
// The agent chooses which tools to call, then proposes a schedule.
// Writes nothing.
// ─────────────────────────────────────────────
router.post('/plan', async (req, res) => {
  try {
    const instruction = typeof req.body?.instruction === 'string'
      ? req.body.instruction.trim().slice(0, 500)
      : null;

    const result = await agentPlanDay({ userId: req.user.id, instruction });

    // The agent picks task ids out of tool results, but they still get checked
    // against this user's own tasks before being shown as a proposal.
    const { blocks, tasks } = await attachOwnedTasks(req.user.id, result.blocks);

    return res.json({
      blocks,
      tasks,
      summary: result.summary,
      tools_used: result.toolsUsed.map(t => t.name),
      turns: result.turns,
      hit_turn_limit: result.hitTurnLimit,
      mode: 'agent',
    });
  } catch (err) {
    if (err.code === 'NO_API_KEY') {
      return res.status(503).json({ message: 'AI is not configured — add GROQ_API_KEY to backend/.env.' });
    }

    // The agent can fail stochastically (malformed tool calls, bad JSON). The
    // Phase 4 single-shot planner needs no tool calling, so it's a safe fallback
    // rather than leaving the user with nothing.
    console.error('Agent plan failed, falling back to single-shot planner:', err.message);
    try {
      const fallback = await buildSingleShotPlan(req.user.id);
      return res.json({ ...fallback, mode: 'fallback', tools_used: [] });
    } catch (fallbackErr) {
      console.error('Fallback planner also failed:', fallbackErr.message);
      return res.status(500).json({ message: 'The planner could not produce a schedule. Try again.' });
    }
  }
});

// ─────────────────────────────────────────────
// POST /api/agent/ask
// Body: { question }
// Open-ended question answered using the same tools.
// ─────────────────────────────────────────────
router.post('/ask', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';

  if (!question) {
    return res.status(400).json({ message: 'Please type a question.' });
  }

  try {
    const result = await agentAsk({ userId: req.user.id, question: question.slice(0, 1000) });
    return res.json({
      answer: result.answer,
      tools_used: result.toolsUsed.map(t => t.name),
      turns: result.turns,
    });
  } catch (err) {
    if (err.code === 'NO_API_KEY') {
      return res.status(503).json({ message: 'AI is not configured — add GROQ_API_KEY to backend/.env.' });
    }
    console.error('Agent ask error:', err);
    return res.status(500).json({ message: 'Could not answer that right now.' });
  }
});

// Drops any block whose task isn't this user's, and returns the task details
// the UI needs to render the proposal.
async function attachOwnedTasks(userId, blocks) {
  if (blocks.length === 0) return { blocks: [], tasks: [] };

  const taskBlocks  = blocks.filter(b => b.task_id);
  const topicBlocks = blocks.filter(b => b.topic_id);

  let rows = [];
  let ownedTaskIds = new Set();
  if (taskBlocks.length) {
    const ids = [...new Set(taskBlocks.map(b => b.task_id))];
    [rows] = await pool.query(
      `SELECT t.id, t.title, t.priority, t.estimated_duration, a.name AS area_name
       FROM tasks t LEFT JOIN prep_areas a ON a.id = t.prep_area_id
       WHERE t.user_id = ? AND t.id IN (?)`,
      [userId, ids]
    );
    ownedTaskIds = new Set(rows.map(r => r.id));
  }

  // Topic blocks have no task yet, so validate the topic instead and carry its
  // name through for display. The task itself is created on apply, not here —
  // generating one now would write to the database before the user agreed.
  let ownedTopics = [];
  if (topicBlocks.length) {
    const ids = [...new Set(topicBlocks.map(b => b.topic_id))];
    const [t] = await pool.query(
      `SELECT i.id, i.name, a.name AS area_name
       FROM prep_items i
       JOIN prep_areas a ON a.id = i.prep_area_id
       JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE p.user_id = ? AND i.id IN (?)`,
      [userId, ids]
    );
    ownedTopics = t;
  }
  const topicById = Object.fromEntries(ownedTopics.map(t => [t.id, t]));

  return {
    blocks: blocks
      .filter(b => (b.task_id ? ownedTaskIds.has(b.task_id) : !!topicById[b.topic_id]))
      .map(b => b.topic_id
        ? { ...b, title: b.title || `Study ${topicById[b.topic_id].name}`,
            topic_name: topicById[b.topic_id].name, area_name: topicById[b.topic_id].area_name }
        : b),
    tasks: rows,
  };
}

module.exports = router;
