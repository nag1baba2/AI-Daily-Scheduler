// eventTypes.js — what kind of thing a task is, and how that changes planning.
//
// The app started out assuming every user was a student with exams. It isn't:
// the same planner has to serve an interview, a report deadline, a doctor's
// appointment and a gym routine. Rather than branching on type all over the
// codebase, each type is a config record here, and the rest of the app reads
// from it — the priority engine, the agent prompt, the document picker and the
// task form all adapt from this one file.

// Every type maps to one of five archetypes, which is what actually determines
// how work gets scheduled.
const ARCHETYPES = {
  study: {
    label: 'Study',
    // Many areas, many topics — spread sessions out over days.
    scheduling: 'spread',
    needsPrep: true,
    areaLabel: 'Subject',
    itemLabel: 'Topic',
  },
  performance: {
    label: 'Performance',
    // One target you have to perform on a given day — cluster prep near it.
    scheduling: 'cluster',
    needsPrep: true,
    areaLabel: 'Skill area',
    itemLabel: 'Topic',
  },
  deliverable: {
    label: 'Deliverable',
    // Produce an artifact — steady chunks up to the deadline.
    scheduling: 'steady',
    needsPrep: true,
    areaLabel: 'Part',
    itemLabel: 'Step',
  },
  logistics: {
    label: 'Logistics',
    // Nothing to prepare; just be there. Hard cutoff, no ramp.
    scheduling: 'none',
    needsPrep: false,
    areaLabel: null,
    itemLabel: null,
  },
  routine: {
    label: 'Routine',
    // Recurring, no deadline — the urgency model doesn't apply at all.
    scheduling: 'recurring',
    needsPrep: false,
    areaLabel: null,
    itemLabel: null,
  },
};

// urgency: how priority should build as the date approaches (used by the
// priority engine). 'ramp' rises steadily, 'spike' stays low then jumps,
// 'steady' is flat-but-present, 'cutoff' only matters on the day, 'none' never.
const EVENT_TYPES = [
  {
    key: 'exam',
    label: 'Exam',
    archetype: 'study',
    docTypes: ['syllabus', 'exam_schedule', 'notes', 'other'],
    defaultSessionMinutes: 90,
    urgency: 'ramp',
    promptHint: 'Cover pending syllabus topics, weighting by exam scope and how soon each subject is examined.',
  },
  {
    key: 'certification',
    label: 'Certification / Test',
    archetype: 'study',
    docTypes: ['syllabus', 'notes', 'other'],
    defaultSessionMinutes: 90,
    urgency: 'ramp',
    promptHint: 'Work through the certification syllabus, prioritising untouched areas.',
  },
  {
    key: 'interview',
    label: 'Interview',
    archetype: 'performance',
    docTypes: ['resume', 'job_description', 'notes', 'other'],
    defaultSessionMinutes: 60,
    urgency: 'spike',
    promptHint: 'Rehearse answers and review the projects and skills on the resume against what the job description asks for.',
  },
  {
    key: 'presentation',
    label: 'Presentation / Talk',
    archetype: 'performance',
    docTypes: ['brief', 'notes', 'other'],
    defaultSessionMinutes: 60,
    urgency: 'spike',
    promptHint: 'Build the material first, then leave time to rehearse it out loud before the date.',
  },
  {
    key: 'viva',
    label: 'Viva / Oral exam',
    archetype: 'performance',
    docTypes: ['syllabus', 'notes', 'other'],
    defaultSessionMinutes: 60,
    urgency: 'spike',
    promptHint: 'Focus on being able to explain topics aloud, not just recognise them.',
  },
  {
    key: 'assignment',
    label: 'Assignment / Homework',
    archetype: 'deliverable',
    docTypes: ['brief', 'notes', 'other'],
    defaultSessionMinutes: 60,
    urgency: 'steady',
    promptHint: 'Break the work into chunks and finish before the due date, not on it.',
  },
  {
    key: 'project',
    label: 'Project',
    archetype: 'deliverable',
    docTypes: ['brief', 'notes', 'other'],
    defaultSessionMinutes: 90,
    urgency: 'steady',
    promptHint: 'Schedule regular substantial blocks; short sessions rarely move a project forward.',
  },
  {
    key: 'report',
    label: 'Report / Document',
    archetype: 'deliverable',
    docTypes: ['brief', 'notes', 'other'],
    defaultSessionMinutes: 60,
    urgency: 'steady',
    promptHint: 'Draft first, then leave a separate later session for revising.',
  },
  {
    key: 'appointment',
    label: 'Appointment',
    archetype: 'logistics',
    docTypes: ['notes', 'other'],
    defaultSessionMinutes: 30,
    urgency: 'cutoff',
    promptHint: 'This is a fixed commitment, not work — schedule it at its time and allow travel around it.',
  },
  {
    key: 'errand',
    label: 'Errand / Handover',
    archetype: 'logistics',
    docTypes: ['notes', 'other'],
    defaultSessionMinutes: 30,
    urgency: 'cutoff',
    promptHint: 'A short one-off action. Place it in any convenient gap before its deadline.',
  },
  {
    key: 'social',
    label: 'Social / Personal',
    archetype: 'logistics',
    docTypes: ['notes', 'other'],
    defaultSessionMinutes: 60,
    urgency: 'cutoff',
    promptHint: 'Personal time. Protect it — do not schedule work over it.',
  },
  {
    key: 'routine',
    label: 'Routine / Habit',
    archetype: 'routine',
    docTypes: ['notes', 'other'],
    defaultSessionMinutes: 30,
    urgency: 'none',
    promptHint: 'A recurring habit with no deadline. Keep it consistent rather than urgent.',
  },
  {
    key: 'other',
    label: 'Other',
    archetype: 'logistics',
    docTypes: ['notes', 'other'],
    defaultSessionMinutes: 45,
    urgency: 'cutoff',
    promptHint: null,
  },
];

const BY_KEY = Object.fromEntries(EVENT_TYPES.map(t => [t.key, t]));
const VALID_KEYS = EVENT_TYPES.map(t => t.key);
const DEFAULT_KEY = 'other';

function getEventType(key) {
  return BY_KEY[key] || BY_KEY[DEFAULT_KEY];
}

function getArchetype(key) {
  return ARCHETYPES[getEventType(key).archetype];
}

function isValidEventType(key) {
  return Object.prototype.hasOwnProperty.call(BY_KEY, key);
}

// Does this type involve preparation work that can be broken into topics?
function needsPrep(key) {
  return getArchetype(key).needsPrep;
}

// Shape sent to the browser so the task form can build itself from config
// rather than hardcoding the same list a second time.
function publicEventTypes() {
  return EVENT_TYPES.map(t => {
    const archetype = ARCHETYPES[t.archetype];
    return {
      key: t.key,
      label: t.label,
      archetype: t.archetype,
      archetype_label: archetype.label,
      needs_prep: archetype.needsPrep,
      area_label: archetype.areaLabel,
      item_label: archetype.itemLabel,
      doc_types: t.docTypes,
      default_session_minutes: t.defaultSessionMinutes,
      urgency: t.urgency,
    };
  });
}

module.exports = {
  ARCHETYPES,
  EVENT_TYPES,
  VALID_KEYS,
  DEFAULT_KEY,
  getEventType,
  getArchetype,
  isValidEventType,
  needsPrep,
  publicEventTypes,
};
