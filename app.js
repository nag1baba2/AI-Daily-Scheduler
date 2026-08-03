// =============================================
//  DoIt — app.js
//  Handles auth, API calls, and UI rendering
// =============================================

const API = 'http://localhost:3000/api';

// ─── Token Helpers ─────────────────────────────────────────────────────────
function getToken() { return localStorage.getItem('doit_token'); }
function setToken(t) { localStorage.setItem('doit_token', t); }
function getUser()  { return JSON.parse(localStorage.getItem('doit_user') || 'null'); }
function setUser(u) { localStorage.setItem('doit_user', JSON.stringify(u)); }

function clearAuth() {
  localStorage.removeItem('doit_token');
  localStorage.removeItem('doit_user');
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${getToken()}`
  };
}

// ─── Guard: only redirect if on a protected page ───────────────────────────
function requireAuth() {
  if (!getToken()) {
    window.location.replace('login.html');
  }
}

// ─── Set sidebar user info ─────────────────────────────────────────────────
function initUserSidebar() {
  const user = getUser();
  if (!user) return;
  const nameEl    = document.getElementById('user-name-display');
  const initialEl = document.getElementById('user-initial');
  if (nameEl)    nameEl.textContent    = user.name || user.email;
  if (initialEl) initialEl.textContent = (user.name || user.email || 'U')[0].toUpperCase();
}

// ─── AUTH: Login ───────────────────────────────────────────────────────────
async function login() {
  const email    = document.getElementById('email').value.trim();
  const password = document.getElementById('password').value;
  const errEl    = document.getElementById('error-msg');

  errEl.classList.add('hidden');

  if (!email || !password) { 
    errEl.textContent = '⚠ Please fill in both fields';
    errEl.classList.remove('hidden');
    return; //return if any field of login is unfilled
  }

  try {
    const res  = await fetch(`${API}/auth/login`, { //backened server is called at login route and metadata is been send
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();

    if (!res.ok) throw new Error(data.message || 'Login failed'); //if this condition execute "throw" immediately throws an exception, so execution exits the "try" block right there and jumps to the catch block. 

    setToken(data.token);
    setUser(data.user);
    window.location.replace('dashboard.html'); //switch to dashboard

  } catch (err) {  // "err" comes from a try block above this catch — whatever "throws" inside that block lands here.
    errEl.textContent = `⚠ ${err.message}`;
    errEl.classList.remove('hidden');
  }
}

// ─── AUTH: Register ────────────────────────────────────────────────────────
async function register() {
  const name      = document.getElementById('name').value.trim();
  const email     = document.getElementById('email').value.trim();
  const password  = document.getElementById('password').value;
  const errEl     = document.getElementById('error-msg');
  const errText   = document.getElementById('error-text');
  const successEl = document.getElementById('success-msg');

  errEl.classList.add('hidden');
  successEl.classList.add('hidden');

  if (!name || !email || !password) {
    errText.textContent = 'Please fill in all fields';
    errEl.classList.remove('hidden');
    return;
  }
  if (password.length < 6) {
    errText.textContent = 'Password must be at least 6 characters';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    const res  = await fetch(`${API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password })
    });
    const data = await res.json();

    if (!res.ok) throw new Error(data.message || 'Registration failed');

    successEl.classList.remove('hidden');
    setTimeout(() => { window.location.replace('login.html'); }, 1500);

  } catch (err) {
    errText.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

// ─── AUTH: Logout ──────────────────────────────────────────────────────────
function logout() {
  clearAuth();
  window.location.replace('login.html');
}

// Task cards render before the event-type catalogue is fetched on some pages,
// so fall back to a readable version of the key rather than showing nothing.
const EVENT_TYPE_LABELS = {
  exam: 'Exam', certification: 'Certification', interview: 'Interview',
  presentation: 'Presentation', viva: 'Viva', assignment: 'Assignment',
  project: 'Project', report: 'Report', appointment: 'Appointment',
  errand: 'Errand', social: 'Personal', routine: 'Routine', other: 'Other',
};
function eventTypeLabel(key) {
  return EVENT_TYPE_LABELS[key] || key.replace(/_/g, ' ');
}

// ─── TASKS: State ──────────────────────────────────────────────────────────
let allTasks = [];
let smartPriorityOn = false;

async function loadTasks() {
  initUserSidebar();

  const listEl = document.getElementById('task-list');

  try {
    const res = await fetch(`${API}/tasks`, { headers: authHeaders() });

    if (res.status === 401) { logout(); return; }

    const data = await res.json();
    allTasks   = data;

    updateStats();
    renderTasks(allTasks);

  } catch (err) {
    if (listEl) listEl.innerHTML = `<p style="color:#e03d0e;padding:24px">Could not load tasks. Is the backend running on port 3000?</p>`;
  }
}

// ─── TASKS: Smart Priority ranking ────────────────────────────────────────
async function toggleSmartPriority() {
  smartPriorityOn = !smartPriorityOn;
  const btn = document.getElementById('smart-priority-btn');
  if (btn) btn.classList.toggle('active', smartPriorityOn);

  if (smartPriorityOn) {
    await loadSmartPriority();
  } else {
    await loadTasks();
  }
}

async function loadSmartPriority() {
  const listEl = document.getElementById('task-list');
  try {
    const res = await fetch(`${API}/tasks/priority`, { headers: authHeaders() });
    if (res.status === 401) { logout(); return; }
    const data = await res.json();
    allTasks   = data;
    updateStats();
    renderTasks(allTasks);
  } catch (err) {
    if (listEl) listEl.innerHTML = `<p style="color:#e03d0e;padding:24px">Could not load smart priority. Is the backend running on port 3000?</p>`;
  }
}

function updateStats() {
  const total   = allTasks.length;
  const done    = allTasks.filter(t => t.status === 'completed').length;
  const missed  = allTasks.filter(t => t.status === 'missed').length;
  const pending = total - done - missed;

  const countEl = document.getElementById('task-count');
  if (countEl) countEl.textContent = `${total} task${total !== 1 ? 's' : ''} total`;

  const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setEl('stat-total',   total);
  setEl('stat-pending', pending);
  setEl('stat-done',    done);
  setEl('stat-missed',  missed);
}

function filterTasks() {
  const val      = document.getElementById('filter-status')?.value || 'all'; 
  //"?" checks if document.getElementById('filter-status') returns null or undefined before trying to access ".value". 
  const filtered = val === 'all' ? allTasks : allTasks.filter(t => t.status === val);
  renderTasks(filtered);
}

function renderTasks(tasks) {
  const listEl = document.getElementById('task-list');
  if (!listEl) return;

  if (tasks.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="3" y="3" width="18" height="18" rx="3"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="13" x2="13" y2="13"/>
        </svg>
        <h3>No tasks here</h3>
        <p>Add your first task using the button above</p>
      </div>`;
    return;
  }

  listEl.innerHTML = tasks.map(task => {
    const due       = task.due_date ? new Date(task.due_date) : null;
    const isOverdue = due && due < new Date() && task.status !== 'completed';
    const dateStr   = due ? due.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No due date';
    const priority  = task.priority || 'medium';

    return `
    <div class="task-card ${task.status === 'completed' ? 'completed' : ''} ${task.status === 'missed' ? 'missed' : ''}" id="task-${task.id}">
      <div class="task-check ${task.status === 'completed' ? 'checked' : ''}" onclick="toggleTask(${task.id}, '${task.status}')"></div>
      <div class="task-body">
        <div class="task-title">${escHtml(task.title)}</div>
        ${task.description ? `<div class="task-desc">${escHtml(task.description)}</div>` : ''}
        <div class="task-meta">
          <span class="task-date ${isOverdue ? 'overdue' : ''}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
            </svg>
            ${isOverdue ? 'Overdue · ' : ''}${dateStr}
          </span>
          <span class="priority-badge ${priority}">${priority}</span>
          ${task.status === 'missed' ? `<span class="status-badge missed">missed</span>` : ''}
          ${task.category ? `<span class="category-badge">${escHtml(task.category)}</span>` : ''}
          ${task.priority_score !== undefined ? `<span class="score-badge" title="base ${task.priority_breakdown.basePriority} + urgency ${task.priority_breakdown.urgency} + exam ${task.priority_breakdown.examCloseness} + missed ${task.priority_breakdown.missedPenalty} + syllabus ${task.priority_breakdown.syllabusRemaining}">⚡ ${task.priority_score}</span>` : ''}
          ${task.event_type && task.event_type !== 'other' ? `<span class="type-badge">${escHtml(eventTypeLabel(task.event_type))}</span>` : ''}
          ${(task.documents || []).map(d => `<span class="source-tag" title="${escHtml(d.doc_type)}">📎 ${escHtml(d.filename)}</span>`).join('')}
        </div>
      </div>
      <div class="task-actions">
        <button class="icon-btn" title="Edit" onclick="window.location.href='task.html?id=${task.id}'">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
        <button class="icon-btn delete" title="Delete" onclick="deleteTask(${task.id})">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>
          </svg>
        </button>
      </div>
    </div>`;
  }).join('');
}

// ─── TASKS: Toggle complete ────────────────────────────────────────────────
async function toggleTask(id, currentStatus) {
  const newStatus = currentStatus === 'completed' ? 'pending' : 'completed';
  try {
    const res = await fetch(`${API}/tasks/${id}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ status: newStatus })
    });
    if (!res.ok) throw new Error();
    const idx = allTasks.findIndex(t => t.id === id);
    if (idx !== -1) allTasks[idx].status = newStatus;
    updateStats();
    filterTasks();
  } catch {}
}
// ─── TASKS: Delete ─────────────────────────────────────────────────────────
async function deleteTask(id) {
  if (!confirm('Delete this task?')) return;
  try {
    const res = await fetch(`${API}/tasks/${id}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    if (!res.ok) throw new Error();
    allTasks = allTasks.filter(t => t.id !== id);
    updateStats();
    filterTasks();
  } catch {}
}

// ─── SCHEDULE: Today's time-blocked plan ──────────────────────────────────
async function loadSchedule() {
  initUserSidebar();

  const dateEl = document.getElementById('schedule-date');
  if (dateEl) {
    dateEl.textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  const listEl = document.getElementById('schedule-list');

  try {
    const res = await fetch(`${API}/tasks/today`, { headers: authHeaders() });

    if (res.status === 401) { logout(); return; }

    const tasks = await res.json();
    renderSchedule(tasks);

  } catch (err) {
    if (listEl) listEl.innerHTML = `<p style="color:#e03d0e;padding:24px">Could not load today's schedule. Is the backend running on port 3000?</p>`;
  }
}

function formatTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

function scheduleItemHtml(task, compact) {
  return `
    <div class="schedule-item ${compact ? 'schedule-item-compact' : ''} ${task.status === 'completed' ? 'completed' : ''} ${task.status === 'missed' ? 'missed' : ''}">
      <div class="task-check ${task.status === 'completed' ? 'checked' : ''}" onclick="toggleTask(${task.id}, '${task.status}')"></div>
      <div class="task-body">
        <div class="task-title">${escHtml(task.title)}</div>
        <div class="task-meta">
          ${task.status === 'missed' ? `<span class="status-badge missed">missed</span>` : ''}
          <span class="priority-badge ${task.priority || 'medium'}">${task.priority || 'medium'}</span>
          ${task.category ? `<span class="category-badge">${escHtml(task.category)}</span>` : ''}
          ${compact ? '' : (task.estimated_duration ? `<span class="task-date">${task.estimated_duration} min</span>` : '')}
        </div>
      </div>
      <div class="task-actions">
        <button class="icon-btn" title="Edit" onclick="window.location.href='task.html?id=${task.id}'">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
      </div>
    </div>`;
}

function timeToMinutes(t) {
  if (!t) return 0;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function formatHourLabel(mins) {
  const h = Math.floor(mins / 60) % 24;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12} ${period}`;
}

// Interval-graph-coloring: overlapping blocks share the row, sitting side by
// side instead of stacking, like a real calendar. Non-overlapping blocks each
// get the full width.
function assignCalendarColumns(items) {
  const sorted = [...items].sort((a, b) => a.start - b.start || a.end - b.end);
  let cluster = [];
  let clusterEnd = -Infinity;
  const clusters = [];

  sorted.forEach(item => {
    if (cluster.length && item.start >= clusterEnd) {
      clusters.push(cluster);
      cluster = [];
      clusterEnd = -Infinity;
    }
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.end);
  });
  if (cluster.length) clusters.push(cluster);

  clusters.forEach(group => {
    const colEnds = [];
    group.forEach(item => {
      let col = colEnds.findIndex(end => item.start >= end);
      if (col === -1) { col = colEnds.length; colEnds.push(item.end); }
      else { colEnds[col] = item.end; }
      item.col = col;
    });
    group.forEach(item => { item.colCount = colEnds.length; });
  });

  return items;
}

const CAL_PX_PER_MIN = 1;   // 60px per hour
const CAL_MIN_BLOCK_HEIGHT = 40;

function renderCalendarGrid(tasks) {
  const items = tasks.map(task => {
    const start = timeToMinutes(task.start_time);
    let end = task.end_time ? timeToMinutes(task.end_time) : start + (task.estimated_duration || 30);
    if (end <= start) end = start + 30;
    return { task, start, end };
  });

  assignCalendarColumns(items);

  let rangeStart = Math.min(...items.map(i => i.start));
  let rangeEnd   = Math.max(...items.map(i => i.end));
  rangeStart = Math.max(0, Math.floor(rangeStart / 60) * 60 - 60);
  rangeEnd   = Math.min(24 * 60, Math.ceil(rangeEnd / 60) * 60 + 60);
  if (rangeEnd - rangeStart < 8 * 60) rangeEnd = Math.min(24 * 60, rangeStart + 8 * 60);

  const hourRows = [];
  for (let m = rangeStart; m < rangeEnd; m += 60) {
    hourRows.push(`<div class="cal-hour-row" style="height:${60 * CAL_PX_PER_MIN}px"><span class="cal-hour-label">${formatHourLabel(m)}</span></div>`);
  }

  const blocksHtml = items.map(i => {
    const top = (i.start - rangeStart) * CAL_PX_PER_MIN;
    const height = Math.max(CAL_MIN_BLOCK_HEIGHT, (i.end - i.start) * CAL_PX_PER_MIN);
    const widthPct = 100 / i.colCount;
    const leftPct = i.col * widthPct;
    return `<div class="cal-block-wrap" style="top:${top}px;height:${height}px;left:${leftPct}%;width:calc(${widthPct}% - 6px)">
      ${scheduleItemHtml(i.task, true)}
    </div>`;
  }).join('');

  const totalHeight = (rangeEnd - rangeStart) * CAL_PX_PER_MIN;

  return `
    <div class="cal-grid" style="height:${totalHeight}px">
      <div class="cal-hours">${hourRows.join('')}</div>
      <div class="cal-blocks" style="background-size:100% ${60 * CAL_PX_PER_MIN}px">${blocksHtml}</div>
    </div>`;
}

function renderSchedule(tasks) {
  const listEl = document.getElementById('schedule-list');
  if (!listEl) return;

  if (tasks.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
        </svg>
        <h3>Nothing due today</h3>
        <p>Add a task with today's due date to see it here</p>
      </div>`;
    return;
  }

  const scheduled   = tasks.filter(t => t.start_time);
  const unscheduled = tasks.filter(t => !t.start_time);

  let html = '';

  if (scheduled.length > 0) {
    html += renderCalendarGrid(scheduled);
  }

  if (unscheduled.length > 0) {
    html += `<h3 class="schedule-subhead">Unscheduled today</h3>` +
      `<div class="schedule-list">` + unscheduled.map(t => scheduleItemHtml(t, false)).join('') + `</div>`;
  }

  listEl.innerHTML = html;
}

// ─── Shared: prep area dropdown (used by the task form and document upload) ──
async function fetchPrepAreas() {
  const res = await fetch(`${API}/prep`, { headers: authHeaders() });
  if (res.status === 401) { logout(); return []; }
  const plans = await res.json();
  const areas = [];
  for (const p of plans) {
    for (const a of (p.areas || [])) {
      areas.push({ id: a.id, name: a.name, plan_title: p.title });
    }
  }
  return areas;
}

async function populatePrepAreaDropdown(selectId) {
  const selectEl = document.getElementById(selectId);
  if (!selectEl) return;
  const areas = await fetchPrepAreas();
  if (areas.length === 0) {
    selectEl.innerHTML = `<option value="">No prep areas yet — create a prep plan first</option>`;
    return;
  }
  selectEl.innerHTML = areas.map(a =>
    `<option value="${a.id}">${escHtml(a.name)}${a.plan_title && a.plan_title !== a.name ? ` (${escHtml(a.plan_title)})` : ''}</option>`
  ).join('');
}

// ─── TIMETABLE: week grid + daily anchors ─────────────────────────────────
const DAY_LABELS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const DAY_ORDER  = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

async function loadTimetable() {
  initUserSidebar();
  await Promise.all([loadAnchors(), loadWeekGrid()]);
}

// ── Anchors (sleep, meals) — one set applied to every day ──
async function loadAnchors() {
  const listEl = document.getElementById('anchor-list');
  if (!listEl) return;
  try {
    const res = await fetch(`${API}/routine/anchors`, { headers: authHeaders() });
    if (res.status === 401) { logout(); return; }
    renderAnchors(await res.json());
  } catch {
    listEl.innerHTML = `<p style="color:#e03d0e;padding:16px">Could not load anchors.</p>`;
  }
}

function renderAnchors(anchors) {
  const listEl = document.getElementById('anchor-list');
  if (!listEl) return;

  if (anchors.length === 0) {
    listEl.innerHTML = `<p class="field-hint" style="padding:8px 0">No anchors yet — add Sleep and your meal times so the planner knows when you're unavailable.</p>`;
    return;
  }

  listEl.innerHTML = `<div class="anchor-chips">` + anchors.map(a => `
    <div class="anchor-chip">
      <span class="anchor-dot ${a.anchor_type}"></span>
      <span class="attached-doc-name">${escHtml(a.label)}</span>
      <span class="task-date">${formatTime(a.start_time)}–${formatTime(a.end_time)}</span>
      ${a.shiftable ? `<span class="category-badge">shiftable</span>` : `<span class="status-badge missed">fixed</span>`}
      <button type="button" class="icon-btn delete" title="Delete" onclick="deleteAnchor(${a.id})">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>`).join('') + `</div>`;
}

function toggleAnchorForm() {
  document.getElementById('anchor-form').classList.toggle('hidden');
}

async function createAnchor() {
  const label      = document.getElementById('anchor-label').value.trim();
  const anchorType = document.getElementById('anchor-type').value;
  const start_time = document.getElementById('anchor-start').value;
  const end_time   = document.getElementById('anchor-end').value;
  const shiftable  = document.getElementById('anchor-shiftable').checked;
  const errEl      = document.getElementById('anchor-error');
  const errText    = document.getElementById('anchor-error-text');
  errEl.classList.add('hidden');

  if (!label || !start_time || !end_time) {
    errText.textContent = 'Label, start time and end time are required';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    const res = await fetch(`${API}/routine/anchors`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ label, anchor_type: anchorType, start_time, end_time, shiftable }),
    });
    if (!res.ok) { const d = await res.json(); throw new Error(d.message || 'Failed to add anchor'); }
    document.getElementById('anchor-label').value = '';
    document.getElementById('anchor-form').classList.add('hidden');
    loadAnchors();
    loadWeekGrid(); // anchors show inside the grid too
  } catch (err) {
    errText.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

async function deleteAnchor(id) {
  if (!confirm('Delete this anchor?')) return;
  try {
    const res = await fetch(`${API}/routine/anchors/${id}`, { method: 'DELETE', headers: authHeaders() });
    if (!res.ok) throw new Error();
    loadAnchors();
    loadWeekGrid();
  } catch {}
}

// ── Week grid: 7 columns, one per day, anchors + that day's blocks merged ──
async function loadWeekGrid() {
  const listEl = document.getElementById('timetable-list');
  if (!listEl) return;
  try {
    const [blocksRes, anchorsRes] = await Promise.all([
      fetch(`${API}/timetable`, { headers: authHeaders() }),
      fetch(`${API}/routine/anchors`, { headers: authHeaders() }),
    ]);
    if (blocksRes.status === 401) { logout(); return; }
    renderWeekGrid(await blocksRes.json(), await anchorsRes.json());
  } catch {
    listEl.innerHTML = `<p style="color:#e03d0e;padding:24px">Could not load timetable. Is the backend running on port 3000?</p>`;
  }
}

// An overnight anchor (sleep) contributes to two same-day segments so every
// day's column shows it correctly, without the caller worrying about wraparound.
function anchorSegmentsForDay(anchor) {
  const start = anchor.start_time, end = anchor.end_time;
  if (end > start) return [{ start_time: start, end_time: end }];
  return [{ start_time: '00:00', end_time: end }, { start_time: start, end_time: '23:59' }];
}

function renderWeekGrid(blocks, anchors) {
  const listEl = document.getElementById('timetable-list');
  if (!listEl) return;

  const byDay = {};
  DAY_ORDER.forEach(d => { byDay[d] = []; });

  blocks.forEach(b => byDay[b.day_of_week]?.push({ ...b, isAnchor: false }));
  DAY_ORDER.forEach(day => {
    anchors.forEach(a => {
      anchorSegmentsForDay(a).forEach(seg => {
        byDay[day].push({ ...seg, label: a.label, block_type: a.anchor_type, isAnchor: true, anchorId: a.id });
      });
    });
  });
  DAY_ORDER.forEach(d => byDay[d].sort((x, y) => x.start_time.localeCompare(y.start_time)));

  listEl.innerHTML = DAY_ORDER.map(day => `
    <div class="day-col">
      <div class="day-col-head">${DAY_LABELS[day]}</div>
      <div class="day-col-body">
        ${byDay[day].length === 0
          ? `<p class="field-hint" style="padding:6px 2px">Free</p>`
          : byDay[day].map(b => `
            <div class="day-block ${b.isAnchor ? 'anchor' : ''}">
              <span class="day-block-time">${formatTime(b.start_time)}–${formatTime(b.end_time)}</span>
              <span class="day-block-label">${escHtml(b.label)}</span>
              ${!b.isAnchor ? `
                <button type="button" class="icon-btn delete" title="Delete" onclick="deleteBlock(${b.id})">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>` : ''}
            </div>`).join('')}
      </div>
    </div>`).join('');
}

function toggleBlockForm() {
  document.getElementById('block-form').classList.toggle('hidden');
}

async function createBlock() {
  const day_of_week = document.getElementById('block-day').value;
  const block_type  = document.getElementById('block-type').value;
  const start_time  = document.getElementById('block-start').value;
  const end_time    = document.getElementById('block-end').value;
  const labelEl     = document.getElementById('block-label');
  const label       = labelEl.value.trim();
  const errEl       = document.getElementById('form-error');
  const errText     = document.getElementById('form-error-text');

  errEl.classList.add('hidden');
  if (!start_time || !end_time || !label) {
    errText.textContent = 'Start time, end time and label are required';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    const res = await fetch(`${API}/timetable`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ day_of_week, start_time, end_time, label, block_type })
    });
    if (!res.ok) { const d = await res.json(); throw new Error(d.message || 'Failed to add block'); }
    labelEl.value = '';
    document.getElementById('block-form').classList.add('hidden');
    loadWeekGrid();
  } catch (err) {
    errText.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

async function deleteBlock(id) {
  if (!confirm('Delete this timetable block?')) return;
  try {
    const res = await fetch(`${API}/timetable/${id}`, { method: 'DELETE', headers: authHeaders() });
    if (!res.ok) throw new Error();
    loadWeekGrid();
  } catch {}
}

// ─── PREP PLANS ───────────────────────────────────────────────────────────
// An exam plan and an interview plan share one shape but read differently:
// exam areas are ordered by their own dates, interview areas by weight.
let prepPlans      = [];
let showArchived   = false;
let pendingPlan    = null;

const PLAN_LABELS = {
  exam:      { area: 'Subject',    item: 'Topic',  showWeight: false, showAreaDate: true  },
  interview: { area: 'Skill area', item: 'Topic',  showWeight: true,  showAreaDate: false },
  other:     { area: 'Area',       item: 'Step',   showWeight: false, showAreaDate: true  },
};
const planLabels = type => PLAN_LABELS[type] || PLAN_LABELS.other;

async function loadPrep() {
  initUserSidebar();
  const listEl = document.getElementById('prep-list');

  try {
    const res = await fetch(`${API}/prep${showArchived ? '?include_archived=1' : ''}`, { headers: authHeaders() });
    if (res.status === 401) { logout(); return; }
    prepPlans = await res.json();
    renderPrep();
  } catch {
    if (listEl) listEl.innerHTML = `<p style="color:#e03d0e;padding:24px">Could not load plans. Is the backend running on port 3000?</p>`;
  }
}

function renderPrep() {
  const listEl = document.getElementById('prep-list');
  if (!listEl) return;

  if (prepPlans.length === 0) {
    // A teaching empty state rather than a disabled dead end — the section is
    // always reachable, it just explains how to fill it.
    listEl.innerHTML = `
      <div class="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
        </svg>
        <h3>${showArchived ? 'Nothing here yet' : 'No preparation plans yet'}</h3>
        <p>Upload a syllabus, exam timetable, resume or job description on the
           Documents page, then press <strong>New Plan</strong> to turn it into
           subjects and topics you can work through.</p>
      </div>`;
    return;
  }

  listEl.innerHTML = prepPlans.map(renderPlanCard).join('');
}

function renderPlanCard(plan) {
  const L = planLabels(plan.plan_type);
  const daysLeft = plan.target_date
    ? Math.ceil((new Date(plan.target_date) - new Date(new Date().toDateString())) / 86400000)
    : null;

  return `
    <div class="prep-card ${plan.status === 'archived' ? 'archived' : ''}">
      <div class="prep-card-head">
        <div>
          <h3 class="prep-title">${escHtml(plan.title)}</h3>
          <div class="task-meta">
            <span class="type-badge">${escHtml(plan.plan_type)}</span>
            ${plan.target_date ? `<span class="task-date">${fmtDayMonth(plan.target_date)}${
              daysLeft !== null && plan.status === 'active'
                ? ` · ${daysLeft >= 0 ? daysLeft + ' day' + (daysLeft !== 1 ? 's' : '') + ' left' : 'past'}` : ''
            }</span>` : ''}
            ${plan.task_title ? `<span class="source-tag">for “${escHtml(plan.task_title)}”</span>` : ''}
            ${plan.status === 'archived' ? `<span class="status-badge missed">archived</span>` : ''}
          </div>
        </div>
        <div class="task-actions">
          <button class="icon-btn delete" title="Delete plan" onclick="deletePlan(${plan.id})">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>
            </svg>
          </button>
        </div>
      </div>

      <div class="prep-progress">
        <div class="progress-bar"><div class="progress-fill" style="width:${plan.progress.percent}%"></div></div>
        <span class="progress-label">${plan.progress.completed}/${plan.progress.total} ${L.item.toLowerCase()}s done</span>
      </div>

      <div class="prep-areas">
        ${plan.areas.map(a => renderArea(plan, a, L)).join('')}
      </div>
    </div>`;
}

function renderArea(plan, area, L) {
  const pct = area.progress.total ? Math.round((area.progress.completed / area.progress.total) * 100) : 0;

  return `
    <div class="prep-area">
      <div class="prep-area-head">
        <span class="prep-area-name">${escHtml(area.name)}</span>
        ${L.showAreaDate && area.target_date ? `<span class="task-date">${fmtDayMonth(area.target_date)}</span>` : ''}
        ${L.showWeight ? `<span class="weight-chip" title="share of preparation time">${area.weight}%</span>` : ''}
        <span class="progress-label">${area.progress.completed}/${area.progress.total}</span>
      </div>
      <div class="progress-bar thin"><div class="progress-fill" style="width:${pct}%"></div></div>

      <div class="prep-items">
        ${area.items.map(i => `
          <div class="prep-item ${i.status === 'completed' ? 'done' : ''}">
            <div class="task-check ${i.status === 'completed' ? 'checked' : ''}"
                 title="${i.status === 'completed' ? 'Mark as not done' : 'Mark as done'}"
                 onclick="toggleTopic(${i.id}, '${i.status}')"></div>
            <div class="prep-item-body">
              <span class="prep-item-name">${escHtml(i.name)}</span>
              ${i.note ? `<span class="interp-note">${escHtml(i.note)}</span>` : ''}
            </div>
            <span class="sessions-chip" title="completed study sessions">${i.sessions_done}/${i.sessions_target}</span>
            ${i.source === 'manual' ? `<span class="source-tag">added by you</span>` : ''}
            <button class="icon-btn delete" title="Remove topic" onclick="deleteTopic(${i.id})">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>`).join('')}
      </div>

      <div class="add-topic-row">
        <input type="text" placeholder="Add a ${L.item.toLowerCase()} outside the syllabus…"
               id="add-topic-${area.id}"
               onkeydown="if(event.key==='Enter')addTopic(${area.id})"/>
        <button class="btn-ghost" onclick="addTopic(${area.id})">Add</button>
      </div>
    </div>`;
}

function fmtDayMonth(d) {
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

// ─── Prep: creating a plan ────────────────────────────────────────────────
function toggleNewPlanForm() {
  const form = document.getElementById('new-plan-form');
  const opening = form.classList.contains('hidden');
  form.classList.toggle('hidden');
  if (opening) {
    populatePlanDocuments();
    populatePlanTasks();
    onPlanTypeChange();
  }
}

function onPlanTypeChange() {
  const type  = document.getElementById('plan-type').value;
  const hint  = document.getElementById('plan-doc-hint');
  if (!hint) return;
  hint.textContent = type === 'exam'
    ? 'Pick your syllabus and exam timetable — each subject keeps its own exam date.'
    : type === 'interview'
      ? 'Pick your resume and the job description — areas are weighted by what the role asks for.'
      : 'Pick whatever describes the work.';
}

async function populatePlanDocuments() {
  const box = document.getElementById('plan-docs');
  if (!box) return;
  try {
    const res  = await fetch(`${API}/documents`, { headers: authHeaders() });
    const docs = await res.json();
    box.innerHTML = docs.length
      ? docs.map(d => `
          <label class="doc-check">
            <input type="checkbox" value="${d.id}"/>
            <span>${escHtml(d.filename)}</span>
            <span class="category-badge">${escHtml((d.doc_type || '').replace(/_/g, ' '))}</span>
          </label>`).join('')
      : `<p class="field-hint">No documents yet — <a href="documents.html">upload one first</a>.</p>`;
  } catch {
    box.innerHTML = `<p class="field-hint">Could not load documents.</p>`;
  }
}

async function populatePlanTasks() {
  const sel = document.getElementById('plan-task');
  if (!sel) return;
  try {
    const res   = await fetch(`${API}/tasks`, { headers: authHeaders() });
    const tasks = (await res.json()).filter(t => t.status !== 'completed');
    sel.innerHTML = `<option value="">Not linked to a task</option>` +
      tasks.map(t => `<option value="${t.id}">${escHtml(t.title)}</option>`).join('');
  } catch {}
}

async function buildPlan() {
  const errEl   = document.getElementById('form-error');
  const errText = document.getElementById('form-error-text');
  const btn     = document.getElementById('build-plan-btn');
  const label   = document.getElementById('build-plan-label');
  errEl.classList.add('hidden');

  const plan_type = document.getElementById('plan-type').value;
  const title     = document.getElementById('plan-title').value.trim();
  const date      = document.getElementById('plan-date').value || null;
  const taskId    = document.getElementById('plan-task').value || null;
  const note      = document.getElementById('plan-note').value.trim() || null;
  const docIds    = [...document.querySelectorAll('#plan-docs input:checked')].map(c => Number(c.value));

  if (!title)          return showPlanError('Give the plan a title');
  if (!docIds.length)  return showPlanError('Choose at least one document to build from');

  btn.disabled = true;
  label.textContent = 'Reading your documents…';

  try {
    const res = await fetch(`${API}/prep/extract`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({
        plan_type, title, target_date: date, task_id: taskId,
        user_note: note, document_ids: docIds,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Could not build a plan');

    pendingPlan = data;
    renderProposal(data);
  } catch (err) {
    showPlanError(err.message);
  } finally {
    btn.disabled = false;
    label.textContent = 'Build Plan';
  }

  function showPlanError(msg) {
    errText.textContent = msg;
    errEl.classList.remove('hidden');
  }
}

function renderProposal({ proposal, meta }) {
  const el = document.getElementById('plan-proposal');
  const L  = planLabels(meta.plan_type);

  el.innerHTML = `
    <h3 class="schedule-subhead">Here's the plan I built — check it before saving</h3>
    ${proposal.summary ? `<p class="plan-summary">${escHtml(proposal.summary)}</p>` : ''}

    ${proposal.areas.map(a => `
      <div class="interp-section">
        <h4>${escHtml(a.name)}
          ${L.showAreaDate && a.target_date ? `— ${escHtml(a.target_date)}` : ''}
          ${L.showWeight ? `<span class="weight-chip">${a.weight}%</span>` : ''}
        </h4>
        <ul class="interp-list">
          ${a.items.map(i => `<li>${escHtml(i.name)}${i.note ? `<span class="interp-note">${escHtml(i.note)}</span>` : ''}</li>`).join('')}
        </ul>
      </div>`).join('')}

    ${proposal.notes_for_user ? `<div class="interp-warning">⚠ ${escHtml(proposal.notes_for_user)}</div>` : ''}

    <div class="form-actions" style="max-width:420px;">
      <button class="btn-ghost" onclick="discardProposal()">Discard</button>
      <button class="btn-primary" onclick="savePlan()">
        <span id="save-plan-label">Save this plan</span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
    </div>`;

  el.classList.remove('hidden');
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function discardProposal() {
  pendingPlan = null;
  const el = document.getElementById('plan-proposal');
  el.classList.add('hidden');
  el.innerHTML = '';
}

async function savePlan() {
  if (!pendingPlan) return;
  const label = document.getElementById('save-plan-label');
  if (label) label.textContent = 'Saving…';

  try {
    const res = await fetch(`${API}/prep/confirm`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ meta: pendingPlan.meta, proposal: pendingPlan.proposal }),
    });
    if (!res.ok) {
      const d = await res.json();
      throw new Error(d.message || 'Could not save');
    }
    discardProposal();
    document.getElementById('new-plan-form').classList.add('hidden');
    document.getElementById('plan-title').value = '';
    document.getElementById('plan-note').value  = '';
    loadPrep();
  } catch (err) {
    if (label) label.textContent = 'Save this plan';
    alert(err.message);
  }
}

// ─── Prep: topics ─────────────────────────────────────────────────────────
async function toggleTopic(itemId, currentStatus) {
  const next = currentStatus === 'completed' ? 'pending' : 'completed';
  try {
    const res = await fetch(`${API}/prep/items/${itemId}`, {
      method: 'PUT', headers: authHeaders(), body: JSON.stringify({ status: next }),
    });
    if (!res.ok) throw new Error();
    loadPrep();
  } catch {}
}

async function addTopic(areaId) {
  const input = document.getElementById(`add-topic-${areaId}`);
  const name  = input?.value.trim();
  if (!name) return;
  try {
    const res = await fetch(`${API}/prep/areas/${areaId}/items`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error();
    loadPrep();
  } catch {
    alert('Could not add that topic.');
  }
}

async function deleteTopic(itemId) {
  if (!confirm('Remove this topic from the plan?')) return;
  try {
    const res = await fetch(`${API}/prep/items/${itemId}`, { method: 'DELETE', headers: authHeaders() });
    if (!res.ok) throw new Error();
    loadPrep();
  } catch {}
}

async function deletePlan(planId) {
  if (!confirm('Delete this plan? Its subjects and topics go with it.')) return;
  try {
    const res = await fetch(`${API}/prep/${planId}`, { method: 'DELETE', headers: authHeaders() });
    if (!res.ok) throw new Error();
    loadPrep();
  } catch {}
}

function toggleArchived() {
  showArchived = !showArchived;
  const btn = document.getElementById('archive-toggle');
  if (btn) btn.textContent = showArchived ? 'Hide archived' : 'Show archived';
  loadPrep();
}

// ─── DOCUMENTS: upload → interpret → confirm ──────────────────────────────
// Nothing reaches the planner until the user approves what was read, because a
// misread document would silently corrupt their real exam/syllabus data.
let pendingUpload = null;

const DOC_TYPE_OPTIONS = {
  syllabus: 'Syllabus', exam_schedule: 'Exam / Test Schedule', timetable: 'College Timetable',
  assignment: 'Assignment', brief: 'Brief / Spec', resume: 'Resume / CV',
  job_description: 'Job Description', notes: 'Notes', other: 'Other',
};

async function loadDocuments() {
  initUserSidebar();
  await populatePrepAreaDropdown('doc-subject');
  await applyTaskContextToUpload();

  // A document doesn't have to belong to a prep area
  const subjectEl = document.getElementById('doc-subject');
  if (subjectEl) {
    subjectEl.insertAdjacentHTML('afterbegin', '<option value="">No specific area</option>');
    subjectEl.value = '';
  }

  const listEl = document.getElementById('document-list');
  try {
    const res = await fetch(`${API}/documents`, { headers: authHeaders() });
    if (res.status === 401) { logout(); return; }
    renderDocuments(await res.json());
  } catch {
    if (listEl) listEl.innerHTML = `<p style="color:#e03d0e;padding:24px">Could not load documents. Is the backend running on port 3000?</p>`;
  }
}

const DOC_TYPE_LABELS = {
  syllabus: 'Syllabus', exam_schedule: 'Exam Schedule', timetable: 'Timetable',
  assignment: 'Assignment', brief: 'Brief', resume: 'Resume',
  job_description: 'Job Description', notes: 'Notes', other: 'Other',
};

// When arriving from a task, narrow the document types to the ones that type
// actually uses — an interview offers resume and JD, not a syllabus.
async function applyTaskContextToUpload() {
  const taskId = new URLSearchParams(window.location.search).get('task_id');
  const typeEl = document.getElementById('doc-type');
  if (!taskId || !typeEl) return;

  try {
    const [taskRes, typesRes] = await Promise.all([
      fetch(`${API}/tasks/${taskId}`, { headers: authHeaders() }),
      fetch(`${API}/event-types`),
    ]);
    if (!taskRes.ok) return;
    const task  = await taskRes.json();
    const types = await typesRes.json();
    const type  = types.find(t => t.key === (task.event_type || 'other'));
    if (!type) return;

    typeEl.innerHTML = type.doc_types
      .map(k => `<option value="${k}">${escHtml(DOC_TYPE_OPTIONS[k] || k)}</option>`)
      .join('');

    const banner = document.getElementById('task-context-banner');
    if (banner) {
      banner.innerHTML = `Uploading for <strong>${escHtml(task.title)}</strong> — it will be attached automatically. ` +
                         `<a href="task.html?id=${taskId}">Back to task →</a>`;
      banner.classList.remove('hidden');
    }
  } catch {}
}

function renderDocuments(docs) {
  const listEl = document.getElementById('document-list');
  if (!listEl) return;

  if (docs.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <h3>No documents yet</h3>
        <p>Upload a syllabus or exam schedule above and the planner will start using it</p>
      </div>`;
    return;
  }

  listEl.innerHTML = docs.map(d => `
    <div class="schedule-item">
      <div class="task-body">
        <div class="task-title">${escHtml(d.filename)}</div>
        ${d.user_note ? `<div class="task-desc">“${escHtml(d.user_note)}”</div>` : ''}
        <div class="task-meta">
          <span class="category-badge">${DOC_TYPE_LABELS[d.doc_type] || d.doc_type}</span>
          ${d.area_name ? `<span class="priority-badge low">${escHtml(d.area_name)}</span>` : ''}
          <span class="status-badge version">v${d.version}</span>
          <span class="task-date">${d.chunk_count} chunk${d.chunk_count !== 1 ? 's' : ''} indexed</span>
        </div>
      </div>
      <div class="task-actions">
        <button class="icon-btn delete" title="Delete" onclick="deleteDocument(${d.id})">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>
          </svg>
        </button>
      </div>
    </div>`).join('');
}

async function uploadDocument() {
  const fileEl   = document.getElementById('doc-file');
  const errEl    = document.getElementById('form-error');
  const errText  = document.getElementById('form-error-text');
  const btn      = document.getElementById('upload-btn');
  const label    = document.getElementById('upload-label');
  const preview  = document.getElementById('interpretation-preview');

  errEl.classList.add('hidden');
  preview.classList.add('hidden');

  if (!fileEl.files || fileEl.files.length === 0) {
    errText.textContent = 'Please choose a file first';
    errEl.classList.remove('hidden');
    return;
  }

  const form = new FormData();
  form.append('file', fileEl.files[0]);
  form.append('doc_type', document.getElementById('doc-type').value);
  form.append('update_mode', document.getElementById('doc-update-mode').value);
  form.append('user_note', document.getElementById('doc-note').value.trim());
  const areaId = document.getElementById('doc-subject').value;
  if (areaId) form.append('prep_area_id', areaId);

  // Arriving from a task (documents.html?task_id=…) links the two on confirm,
  // so the planner knows this document belongs to that task with no guessing.
  const forTaskId = new URLSearchParams(window.location.search).get('task_id');
  if (forTaskId) form.append('task_id', forTaskId);

  btn.disabled = true;
  label.textContent = 'Reading document…';

  try {
    // Note: no Content-Type header — the browser sets the multipart boundary
    const res = await fetch(`${API}/documents/upload`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${getToken()}` },
      body: form,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Could not read that document');

    pendingUpload = data;
    renderInterpretation(data);

  } catch (err) {
    errText.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    label.textContent = 'Read Document';
  }
}

function renderInterpretation(data) {
  const preview = document.getElementById('interpretation-preview');
  const { interpretation: i, diff, meta } = data;

  const list = (items, render) =>
    items.length ? `<ul class="interp-list">${items.map(render).join('')}</ul>` : '<p class="interp-empty">None found</p>';

  preview.innerHTML = `
    <h3 class="schedule-subhead">I understood this as:</h3>

    <div class="interp-summary">
      <strong>${escHtml(i.summary || 'Document')}</strong>
      <span class="category-badge">${DOC_TYPE_LABELS[i.detected_type] || i.detected_type}</span>
      ${meta.area_name ? `<span class="priority-badge low">${escHtml(meta.area_name)}</span>` : ''}
    </div>

    <div class="interp-section">
      <h4>Exams (${i.exams.length})</h4>
      ${list(i.exams, e => `<li><strong>${escHtml(e.subject || meta.area_name || 'Unknown subject')}</strong> — ${escHtml(e.exam_date)}
        <span class="priority-badge ${e.importance}">${e.importance}</span>
        ${e.notes ? `<span class="interp-note">${escHtml(e.notes)}</span>` : ''}</li>`)}
    </div>

    <div class="interp-section">
      <h4>Syllabus topics (${i.topics.length})</h4>
      ${list(i.topics, t => `<li>${escHtml(t.topic_name)}
        ${t.priority_note ? `<span class="interp-note">${escHtml(t.priority_note)}</span>` : ''}</li>`)}
    </div>

    ${i.timetable_blocks.length ? `
    <div class="interp-section">
      <h4>Timetable blocks (${i.timetable_blocks.length})</h4>
      ${list(i.timetable_blocks, b => `<li>${b.day_of_week.toUpperCase()} ${formatTime(b.start_time)}–${formatTime(b.end_time)} — ${escHtml(b.label)}</li>`)}
    </div>` : ''}

    ${(diff.added_topics.length || diff.removed_topics.length) ? `
    <div class="interp-section">
      <h4>Changes vs what you already have</h4>
      ${diff.added_topics.length ? `<p class="diff-added">+ Newly added: ${diff.added_topics.map(escHtml).join(', ')}</p>` : ''}
      ${diff.unchanged_topics.length ? `<p class="diff-same">= Already tracked: ${diff.unchanged_topics.map(escHtml).join(', ')}</p>` : ''}
      ${diff.removed_topics.length ? `<p class="diff-removed">− Not in this document (kept, not deleted): ${diff.removed_topics.map(escHtml).join(', ')}</p>` : ''}
    </div>` : ''}

    ${i.notes_for_user ? `<div class="interp-warning">⚠ ${escHtml(i.notes_for_user)}</div>` : ''}

    <div class="form-actions" style="max-width:420px;">
      <button class="btn-ghost" onclick="discardInterpretation()">Discard</button>
      <button class="btn-primary" onclick="confirmDocument()">
        <span id="confirm-label">Save this</span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
    </div>`;

  preview.classList.remove('hidden');
  preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function discardInterpretation() {
  pendingUpload = null;
  const preview = document.getElementById('interpretation-preview');
  preview.classList.add('hidden');
  preview.innerHTML = '';
}

async function confirmDocument() {
  if (!pendingUpload) return;

  const labelEl = document.getElementById('confirm-label');
  const errEl   = document.getElementById('form-error');
  const errText = document.getElementById('form-error-text');
  if (labelEl) labelEl.textContent = 'Saving & indexing…';

  try {
    const res = await fetch(`${API}/documents/confirm`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        meta: pendingUpload.meta,
        extracted_text: pendingUpload.extracted_text,
        interpretation: pendingUpload.interpretation,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Could not save');

    discardInterpretation();
    document.getElementById('doc-file').value = '';
    document.getElementById('doc-note').value = '';
    loadDocuments();

  } catch (err) {
    errText.textContent = err.message;
    errEl.classList.remove('hidden');
    if (labelEl) labelEl.textContent = 'Save this';
  }
}

async function deleteDocument(id) {
  if (!confirm('Delete this document? Exams and topics it created will stay, but lose their source link.')) return;
  try {
    const res = await fetch(`${API}/documents/${id}`, { method: 'DELETE', headers: authHeaders() });
    if (!res.ok) throw new Error();
    loadDocuments();
  } catch {}
}

// ─── SCHEDULE: AI-generated daily plan ────────────────────────────────────
let proposedBlocks = [];

async function generateTodayPlan() {
  const btn = document.getElementById('generate-plan-btn');
  const labelEl = document.getElementById('generate-plan-label');
  const previewEl = document.getElementById('plan-preview');
  if (btn) { btn.disabled = true; if (labelEl) labelEl.textContent = 'Thinking…'; }

  try {
    // The agent picks its own tools; it falls back to the single-shot planner
    // server-side if tool calling fails, so this always returns a usable plan.
    const res = await fetch(`${API}/agent/plan`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Could not generate a plan');

    proposedBlocks = data.blocks || [];

    if (proposedBlocks.length === 0) {
      previewEl.innerHTML = `<div class="empty-state" style="padding:32px"><p>${escHtml(data.message || 'Nothing to schedule right now.')}</p></div>`;
      previewEl.classList.remove('hidden');
      return;
    }

    const taskById = {};
    (data.tasks || []).forEach(t => { taskById[t.id] = t; });

    const sources = data.sources || [];
    const tools   = [...new Set(data.tools_used || [])];
    previewEl.innerHTML = `
      <h3 class="schedule-subhead">Proposed plan — review before applying</h3>
      ${data.summary ? `<p class="plan-summary">${escHtml(data.summary)}</p>` : ''}
      ${tools.length ? `<p class="source-tag" style="margin-bottom:12px">Agent checked: ${tools.map(t => escHtml(t.replace(/_/g, ' '))).join(' · ')}</p>` : ''}
      ${data.mode === 'fallback' ? `<p class="source-tag" style="margin-bottom:12px">Built with the basic planner (the agent was unavailable)</p>` : ''}
      ${sources.length ? `<p class="source-tag" style="margin-bottom:12px">Informed by your documents: ${[...new Set(sources)].map(escHtml).join(', ')}</p>` : ''}
      <div class="schedule-list">
        ${proposedBlocks.map(b => {
          // A topic block has no task yet — applying the plan creates one.
          const isNew = !b.task_id;
          const title = isNew
            ? (b.title || `Study ${b.topic_name || ''}`)
            : (taskById[b.task_id] || {}).title || `Task #${b.task_id}`;
          return `
          <div class="schedule-item">
            <div class="task-body">
              <div class="task-title">${escHtml(title)}
                ${isNew ? `<span class="type-badge">new</span>` : ''}
                ${isNew && b.area_name ? `<span class="category-badge">${escHtml(b.area_name)}</span>` : ''}
              </div>
              ${b.reason ? `<div class="task-desc">${escHtml(b.reason)}</div>` : ''}
              <div class="task-meta">
                <span class="task-date">${formatTime(b.start_time)} – ${formatTime(b.end_time)}</span>
              </div>
            </div>
          </div>`;
        }).join('')}
      </div>
      <div class="form-actions" style="max-width:400px;">
        <button class="btn-ghost" onclick="discardPlan()">Discard</button>
        <button class="btn-primary" onclick="applyGeneratedPlan()">
          <span>Apply Plan</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
        </button>
      </div>`;
    previewEl.classList.remove('hidden');

  } catch (err) {
    previewEl.innerHTML = `<p style="color:#e03d0e;padding:24px">⚠ ${escHtml(err.message)}</p>`;
    previewEl.classList.remove('hidden');
  } finally {
    if (btn) { btn.disabled = false; if (labelEl) labelEl.textContent = "Generate Today's Plan"; }
  }
}

// ─── SCHEDULE: ask the agent an open-ended question ───────────────────────
async function askAgent() {
  const inputEl  = document.getElementById('ask-input');
  const answerEl = document.getElementById('ask-answer');
  const btn      = document.getElementById('ask-btn');
  const label    = document.getElementById('ask-label');

  const question = inputEl.value.trim();
  if (!question) return;

  btn.disabled = true;
  label.textContent = 'Thinking…';
  answerEl.classList.remove('hidden');
  answerEl.innerHTML = `<div class="loading-state" style="padding:20px"><div class="spinner"></div><p>Checking your data…</p></div>`;

  try {
    const res = await fetch(`${API}/agent/ask`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ question }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Could not answer that');

    const tools = [...new Set(data.tools_used || [])];
    answerEl.innerHTML = `
      ${tools.length ? `<p class="source-tag">Checked: ${tools.map(t => escHtml(t.replace(/_/g, ' '))).join(' · ')}</p>` : ''}
      <div class="ask-answer-body">${renderBasicMarkdown(data.answer || '')}</div>
      <button class="btn-ghost" style="margin-top:14px" onclick="clearAsk()">Close</button>`;
  } catch (err) {
    answerEl.innerHTML = `<p style="color:#e03d0e">⚠ ${escHtml(err.message)}</p>`;
  } finally {
    btn.disabled = false;
    label.textContent = 'Ask';
  }
}

function clearAsk() {
  const answerEl = document.getElementById('ask-answer');
  answerEl.classList.add('hidden');
  answerEl.innerHTML = '';
  document.getElementById('ask-input').value = '';
}

// The model replies in light markdown; escape first, then allow only bold,
// italics and line breaks so a response can never inject markup.
function renderBasicMarkdown(text) {
  return escHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\n/g, '<br>');
}

function discardPlan() {
  proposedBlocks = [];
  const previewEl = document.getElementById('plan-preview');
  previewEl.classList.add('hidden');
  previewEl.innerHTML = '';
}

async function applyGeneratedPlan() {
  if (proposedBlocks.length === 0) return;
  try {
    const res = await fetch(`${API}/schedule/apply`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ blocks: proposedBlocks })
    });
    if (!res.ok) throw new Error();
    discardPlan();
    loadSchedule();
  } catch {
    alert('Could not apply the plan. Please try again.');
  }
}

// ─── TASK FORM: event types drive which fields make sense ─────────────────
// The catalogue comes from the backend so the list lives in exactly one place.
let eventTypes = [];

async function loadEventTypes() {
  try {
    const res = await fetch(`${API}/event-types`);
    eventTypes = await res.json();
  } catch {
    eventTypes = [{ key: 'other', label: 'Other', needs_prep: false, default_session_minutes: 45 }];
  }

  const sel = document.getElementById('event_type');
  if (!sel) return;
  sel.innerHTML = eventTypes
    .map(t => `<option value="${t.key}">${escHtml(t.label)}</option>`)
    .join('');
}

function currentEventType() {
  const key = document.getElementById('event_type')?.value;
  return eventTypes.find(t => t.key === key) || eventTypes.find(t => t.key === 'other') || null;
}

// Shows only the fields that make sense for the chosen type — a doctor's
// appointment has no subject, and a habit has no deadline pressure.
function onEventTypeChange() {
  const type = currentEventType();
  if (!type) return;

  const hintEl = document.getElementById('type-hint');
  if (hintEl) {
    hintEl.textContent = type.needs_prep
      ? `${type.archetype_label} — the planner will break this into ${type.item_label?.toLowerCase() || 'topic'} sessions.`
      : `${type.archetype_label} — no preparation, just scheduled at its time.`;
  }

  // Study work is the only kind that hangs off a subject
  toggleField('subject-field', type.archetype === 'study');

  // Prefill a sensible session length, but never overwrite what the user typed
  const durationEl = document.getElementById('estimated_duration');
  if (durationEl && !durationEl.value) durationEl.value = type.default_session_minutes || '';
}

function toggleField(id, show) {
  const el = document.getElementById(id);
  if (el) el.style.display = show ? '' : 'none';
}

// ─── TASK FORM: prep topic links ──────────────────────────────────────────
// Matching is suggested, never applied automatically: "waves" could mean Waves
// or Wave Optics, and silently marking the wrong topic covered would mean the
// user never studies it.
async function loadTopicLinks(taskId) {
  const linkedEl = document.getElementById('linked-topics');
  if (!linkedEl) return;

  try {
    const res    = await fetch(`${API}/prep/tasks/${taskId}/topics`, { headers: authHeaders() });
    const linked = await res.json();
    renderLinkedTopics(taskId, linked);
    loadTopicSuggestions(taskId);
  } catch {
    linkedEl.innerHTML = `<p class="field-hint">Could not load topics.</p>`;
  }
}

function renderLinkedTopics(taskId, topics) {
  const el = document.getElementById('linked-topics');
  if (!el) return;
  el.innerHTML = topics.length
    ? topics.map(t => `
        <div class="attached-doc">
          <span class="attached-doc-name">${escHtml(t.topic)}</span>
          <span class="category-badge">${escHtml(t.area)}</span>
          <button type="button" class="icon-btn delete" title="Unlink"
                  onclick="unlinkTopic(${taskId}, ${t.topic_id})">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>`).join('')
    : `<p class="field-hint">No topics linked yet.</p>`;
}

async function loadTopicSuggestions(taskId) {
  const el = document.getElementById('topic-suggestions');
  if (!el) return;
  el.innerHTML = `<p class="field-hint">Looking for matching topics…</p>`;

  try {
    const res = await fetch(`${API}/prep/suggest-links`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ task_id: Number(taskId) }),
    });
    const suggestions = await res.json();

    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      el.innerHTML = '';
      return;
    }

    el.innerHTML = `
      <div class="suggestion-box">
        <p class="suggestion-head">Does this task cover any of these?</p>
        ${suggestions.map(s => `
          <label class="doc-check">
            <input type="checkbox" value="${s.topic_id}"/>
            <span>${escHtml(s.topic)}</span>
            <span class="category-badge">${escHtml(s.area)}</span>
            <span class="sessions-chip">${Math.round(s.similarity * 100)}% match</span>
          </label>`).join('')}
        <button type="button" class="btn-ghost" style="margin-top:10px"
                onclick="confirmTopicLinks(${taskId})">Link selected</button>
      </div>`;
  } catch {
    el.innerHTML = '';
  }
}

async function confirmTopicLinks(taskId) {
  const checked = [...document.querySelectorAll('#topic-suggestions input:checked')].map(c => Number(c.value));
  if (checked.length === 0) return;

  try {
    for (const topicId of checked) {
      await fetch(`${API}/prep/items/${topicId}/tasks`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ task_id: Number(taskId) }),
      });
    }
    loadTopicLinks(taskId);
  } catch {
    alert('Could not link those topics.');
  }
}

async function unlinkTopic(taskId, topicId) {
  try {
    const res = await fetch(`${API}/prep/items/${topicId}/tasks`, {
      method: 'DELETE', headers: authHeaders(), body: JSON.stringify({ task_id: Number(taskId) }),
    });
    if (!res.ok) throw new Error();
    loadTopicLinks(taskId);
  } catch {
    alert('Could not unlink that topic.');
  }
}

// ─── TASK FORM: attached documents ────────────────────────────────────────
async function loadAttachedDocuments(taskId) {
  const listEl   = document.getElementById('attached-docs');
  const pickerEl = document.getElementById('attach-picker');
  if (!listEl) return;

  try {
    const [taskRes, libRes] = await Promise.all([
      fetch(`${API}/tasks/${taskId}`, { headers: authHeaders() }),
      fetch(`${API}/documents`, { headers: authHeaders() }),
    ]);
    const task    = await taskRes.json();
    const library = await libRes.json();

    // GET /tasks/:id returns the row itself, so read links from the list endpoint
    const listRes = await fetch(`${API}/tasks`, { headers: authHeaders() });
    const allTasks = await listRes.json();
    const attached = (allTasks.find(t => t.id === Number(taskId)) || {}).documents || [];

    renderAttachedDocs(taskId, attached);

    const attachedIds = new Set(attached.map(d => d.id));
    const available   = library.filter(d => !attachedIds.has(d.id));
    if (pickerEl) {
      pickerEl.innerHTML = available.length
        ? `<option value="">Attach from your library…</option>` +
          available.map(d => `<option value="${d.id}">${escHtml(d.filename)}</option>`).join('')
        : `<option value="">No other documents in your library</option>`;
    }
  } catch {
    listEl.innerHTML = `<p class="field-hint">Could not load attachments.</p>`;
  }
}

function renderAttachedDocs(taskId, docs) {
  const listEl = document.getElementById('attached-docs');
  if (!listEl) return;

  listEl.innerHTML = docs.length
    ? docs.map(d => `
        <div class="attached-doc">
          <span class="attached-doc-name">${escHtml(d.filename)}</span>
          <span class="category-badge">${escHtml((d.doc_type || '').replace(/_/g, ' '))}</span>
          <button type="button" class="icon-btn delete" title="Detach"
                  onclick="detachDocument(${taskId}, ${d.id})">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>`).join('')
    : `<p class="field-hint">Nothing attached yet.</p>`;
}

async function attachSelectedDocument() {
  const params   = new URLSearchParams(window.location.search);
  const taskId   = params.get('id');
  const pickerEl = document.getElementById('attach-picker');
  const docId    = pickerEl?.value;
  if (!taskId || !docId) return;

  try {
    const res = await fetch(`${API}/documents/link`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ task_id: Number(taskId), document_id: Number(docId) }),
    });
    if (!res.ok) throw new Error();
    loadAttachedDocuments(taskId);
  } catch {
    alert('Could not attach that document.');
  }
}

async function detachDocument(taskId, documentId) {
  try {
    const res = await fetch(`${API}/documents/link`, {
      method: 'DELETE', headers: authHeaders(),
      body: JSON.stringify({ task_id: Number(taskId), document_id: Number(documentId) }),
    });
    if (!res.ok) throw new Error();
    loadAttachedDocuments(taskId);
  } catch {
    alert('Could not detach that document.');
  }
}

// ─── TASK FORM: Load existing task if editing ─────────────────────────────
async function initTaskForm() {
  initUserSidebar();
  await loadEventTypes();

  await populatePrepAreaDropdown('prep_area_id');
  const areaEl = document.getElementById('prep_area_id');
  if (areaEl) {
    areaEl.insertAdjacentHTML('afterbegin', '<option value="">No specific area</option>');
    areaEl.value = '';
  }

  const params = new URLSearchParams(window.location.search);
  const id     = params.get('id');

  if (id) {
    document.getElementById('page-title').textContent = 'Edit Task';
    document.getElementById('save-label').textContent = 'Save Changes';
    document.getElementById('status-field').style.display = 'block';

    try {
      const res  = await fetch(`${API}/tasks/${id}`, { headers: authHeaders() });
      const task = await res.json();

      document.getElementById('title').value              = task.title || '';
      document.getElementById('description').value        = task.description || '';
      document.getElementById('priority').value           = task.priority || 'medium';
      document.getElementById('status').value              = task.status || 'pending';
      document.getElementById('category').value            = task.category || '';
      document.getElementById('estimated_duration').value  = task.estimated_duration || '';
      document.getElementById('start_time').value           = task.start_time ? task.start_time.slice(0, 5) : '';
      document.getElementById('end_time').value             = task.end_time ? task.end_time.slice(0, 5) : '';
      document.getElementById('event_type').value           = task.event_type || 'other';
      document.getElementById('prep_area_id').value          = task.prep_area_id || '';
      if (task.due_date) {
        document.getElementById('due_date').value = task.due_date.slice(0, 10);
      }
      onEventTypeChange();

      // Documents and topic links both need a saved task to point at
      toggleField('documents-field', true);
      toggleField('topics-field', true);
      const uploadLink = document.getElementById('upload-for-task');
      if (uploadLink) uploadLink.href = `documents.html?task_id=${id}`;
      loadAttachedDocuments(id);
      loadTopicLinks(id);
    } catch {}
  } else {
    onEventTypeChange();
  }
}

// ─── TASK FORM: Save ──────────────────────────────────────────────────────
async function saveTask() {
  const params             = new URLSearchParams(window.location.search);
  const id                 = params.get('id');
  const title              = document.getElementById('title').value.trim();
  const description        = document.getElementById('description').value.trim();
  const due_date           = document.getElementById('due_date').value;
  const priority           = document.getElementById('priority').value;
  const status             = document.getElementById('status')?.value || 'pending';
  const category           = document.getElementById('category').value.trim();
  const estimated_duration = document.getElementById('estimated_duration').value || null;
  const start_time         = document.getElementById('start_time').value || null;
  const end_time           = document.getElementById('end_time').value || null;
  const event_type         = document.getElementById('event_type').value;
  const prep_area_id       = document.getElementById('prep_area_id').value || null;
  const errEl       = document.getElementById('form-error');
  const errText     = document.getElementById('form-error-text');
  const okEl        = document.getElementById('form-success');

  errEl.classList.add('hidden');
  okEl.classList.add('hidden');

  if (!title || !due_date) {
    errText.textContent = 'Title and due date are required';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    const res = await fetch(
      id ? `${API}/tasks/${id}` : `${API}/tasks`,
      {
        method: id ? 'PUT' : 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          title, description, due_date, priority, status,
          category, estimated_duration, start_time, end_time, event_type, prep_area_id
        })
      }
    );

    if (!res.ok) {
      const d = await res.json();
      throw new Error(d.message || 'Failed to save');
    }

    okEl.classList.remove('hidden');
    setTimeout(() => { window.location.replace('dashboard.html'); }, 1000);

  } catch (err) {
    errText.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

// ─── Utility ──────────────────────────────────────────────────────────────
function escHtml(str) { //suppose you send a example html code in quotes "", in an html page, (eg: el.innerHTML = '<script>alert("hi")</script>'), so to prevent html to acess it as HTML code we use this function
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Auto-init based on current page ──────────────────────────────────────
(function init() {
  // Some static servers (e.g. `serve`) strip the .html extension from the
  // address bar, so match by basename with the extension normalized away.
  const page = window.location.pathname.split('/').pop().replace(/\.html$/, '');

  // Public pages — no auth needed
  if (page === 'login' || page === 'register') return;

  // Protected pages — check token first
  requireAuth();

  if (page === 'dashboard' || page === '') loadTasks();
  if (page === 'schedule') loadSchedule();
  if (page === 'prep') loadPrep();
  if (page === 'documents') loadDocuments();
  if (page === 'timetable') loadTimetable();
  if (page === 'task') initTaskForm();
})();
