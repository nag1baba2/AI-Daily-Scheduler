// priorityEngine.js — pure scoring logic for ranking tasks
//
// final_priority = base priority + deadline urgency + exam closeness
//                  + missed penalty + syllabus remaining
//
// Kept as plain functions (no DB access) so the scoring rules can be
// tested/tuned independently of how the data is fetched.

const BASE_PRIORITY = { high: 30, medium: 20, low: 10 };

function daysBetween(fromDate, toDate) {
  const MS_PER_DAY = 86400000;
  const from = new Date(new Date(fromDate).toDateString());
  const to   = new Date(new Date(toDate).toDateString());
  return Math.round((to - from) / MS_PER_DAY);
}

function urgencyScore(dueDate, today) {
  if (!dueDate) return 0;
  const days = daysBetween(today, dueDate);
  if (days <= 0) return 25;   // due today or overdue
  if (days <= 2) return 18;
  if (days <= 5) return 10;
  if (days <= 10) return 5;
  return 0;
}

function examClosenessScore(nearestExamDays) {
  if (nearestExamDays === null || nearestExamDays === undefined) return 0;
  if (nearestExamDays < 0) return 0;      // exam already passed
  if (nearestExamDays <= 3) return 25;
  if (nearestExamDays <= 7) return 15;
  if (nearestExamDays <= 14) return 8;
  return 0;
}

function missedPenaltyScore(missedCount) {
  return Math.min((missedCount || 0) * 5, 20);
}

function syllabusRemainingScore(pendingRatio) {
  if (pendingRatio === null || pendingRatio === undefined) return 0;
  if (pendingRatio >= 0.7) return 10;
  if (pendingRatio >= 0.4) return 5;
  return 0;
}

// task: { priority, due_date, missed_count }
// context: { today, nearestExamDays, syllabusPendingRatio }
function calculateTaskPriority(task, context = {}) {
  const today = context.today || new Date();

  const breakdown = {
    basePriority:      BASE_PRIORITY[task.priority] || BASE_PRIORITY.medium,
    urgency:            urgencyScore(task.due_date, today),
    examCloseness:      examClosenessScore(context.nearestExamDays),
    missedPenalty:      missedPenaltyScore(task.missed_count),
    syllabusRemaining:  syllabusRemainingScore(context.syllabusPendingRatio),
  };

  const score = Object.values(breakdown).reduce((sum, v) => sum + v, 0);

  return { score, breakdown };
}

module.exports = { calculateTaskPriority, daysBetween };
