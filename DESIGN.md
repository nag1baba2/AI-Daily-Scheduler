# DoIt — Universal Planner Design (locked)

Supersedes the student-only model. Recorded so decisions aren't re-litigated.

---

## 1. Core abstraction

The app is no longer academia-specific. Three concepts:

| Concept | Definition | Example |
|---|---|---|
| **Event** | A dated commitment, may carry a prep plan | Physics exam · 12 Aug |
| **Task** | Anything actionable | "Study waves and thermo" |
| **Session** | A task that works on a prep topic | Manual or auto-generated |

Manual todos and generated prep work are **both tasks** — never two separate lists.

---

## 2. Preparation archetypes

Every event type maps to one archetype, which decides how it gets scheduled.

| Archetype | Examples | Prep shape | Docs | Urgency |
|---|---|---|---|---|
| **Study** | Exam, certification | Many areas × many topics | Syllabus, past papers | Ramps over weeks |
| **Performance** | Interview, viva, presentation | One target, few skills | Resume, JD, deck | Spikes last 3–5 days |
| **Deliverable** | Assignment, report, project | Produce an artifact | Brief, spec | Steady to deadline |
| **Logistics** | Handover, appointment, errand | No prep | Rarely | Flat, hard cutoff |
| **Routine** | Gym, daily reading | Recurring | No | No deadline |

Event types are **config records**, not `if/else` branches. Each defines: archetype,
allowed doc types, urgency curve, default session length, and a prompt hint that keeps
AI output specific rather than generic.

---

## 3. Documents

- **Upload from the todo** is the primary flow (auto-creates the link).
- **Documents page** becomes a reusable library.
- Relationship is **many-to-many** via `todo_documents` — one syllabus serves many tasks.
- Docs may exist with no task at all (timetable, general notes).

---

## 4. Prep plans

```
prep_plan
  ├─ type: exam | interview | other
  ├─ linked event/todo
  ├─ areas[]              subjects (exam) / skills (interview)
  │    ├─ date            per-subject exam date
  │    ├─ weight          interview: AI-proposed, user-adjustable
  │    └─ items[]         topics — source: syllabus | manual
  └─ status: active | archived
```

**Decisions:**

| Question | Locked answer |
|---|---|
| Topic marked "done" | **Both** — auto after N sessions, and manual override |
| Two exams same week | **Block-schedule** one subject at a time (nearest date first, with a guard so a later exam isn't starved) |
| After the event passes | **Auto-archive** the prep plan |
| Interview time split | Equal is the *default*; AI proposes weights, user adjusts |

**Prep section visibility:** always visible with a teaching empty state — never a
greyed-out dead end.

**Completion is measured from _completed_ sessions, never from planned ones.**

---

## 5. Coverage (avoiding double-planning)

Topics are the single source of truth.

> The planner only generates sessions for topics **not already covered** by an existing task.

Coverage is **time-aware** (decision: option b):

| Trigger | Effect |
|---|---|
| Linked task is `missed` (past due) | Stops counting as coverage — immediately |
| Pressure rule: `days_remaining < topics_uncovered` | Re-plan the topic even if a task is open |
| Re-planned | Must be visibly explained, or it reads as a duplicate bug |
| Both manual todo and generated session exist | Completing **either** credits the topic once |

**Task → topic linking** uses suggest-and-confirm (same pattern as document
interpretation). Silent auto-matching is unsafe: mislabelling a topic "done" means the
user never studies it.

---

## 6. Routine

- Week grid; per-day time ranges; `+` to add.
- **Global anchors** (sleep, breakfast, lunch, dinner) — same every day (locked: "same").
- Anchors should be *shiftable*, not immovable — better a late dinner than a missed exam.
- Overlapping ranges rejected on save.
- Whatever is left is available for tasks (`find_free_time_slots`, already built).

---

## 7. Daily schedule rendering

**Data stays exact; only the display is hourly.**

| Layer | Design |
|---|---|
| Data | Exact start/end times (unchanged) |
| Display | Hourly grid, blocks positioned and sized proportionally (calendar-style) |

Hour *buckets* were rejected: a 20-min errand and a 90-min revision don't fit them, and
"multiple todos per hour each with a duration" is minute-level scheduling described the
long way.

---

## 8. Dashboard

```
UPCOMING EVENTS
  Physics exam · 11 days · ▓▓▓░░ 60%
  Interview    ·  3 days · ▓▓▓▓░ 80%

TASKS
  ○ Study waves and thermo   [Physics]   ← badge shows the link
  ○ Buy notebook                          ← standalone
```

---

## 9. Build order

Each step ships something working.

| Step | Work | Fixes |
|---|---|---|
| **1** | `event_type` + archetype on tasks; type picker with adaptive fields; `todo_documents`; expose task **description** to the agent | The interview/resume failure |
| **2** | Prep plan entity; extraction into areas + topics | Multi-exam / multi-prep support |
| **3** | Prep pages (exam and interview views) | Progress visibility |
| **4** | Coverage rules + planner filter | Double-planning |
| **5** | Routine grid + global anchors | Universal routine |
| **6** | Hourly calendar rendering | Readable day view |
| **7** | Rename `subjects`/`syllabus` → `prep_areas`/`prep_items` | Cosmetic — last, riskiest |

---

## 10. Known accepted trade-offs

- No weekend sleep-in (global anchors).
- Generalisation risks vaguer AI output — mitigated by per-type `prompt_hint`.
- A topic may briefly be scheduled twice under the re-plan rule; must be explained in the UI.
- OCR / vision for handwritten and photographed documents remains **out of scope**.
