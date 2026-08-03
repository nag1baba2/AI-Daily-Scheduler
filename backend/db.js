// db.js — MySQL connection pool using mysql2/promise

const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host:     process.env.DB_HOST     || 'localhost',
  user:     process.env.DB_USER     || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME     || 'doit_app',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Auto-create tables if they don't exist
async function initDB() {
  const conn = await pool.getConnection();
  try {
    // Users table
    await conn.query(`
      CREATE TABLE IF NOT EXISTS users (
        id         INT AUTO_INCREMENT PRIMARY KEY,
        name       VARCHAR(100)        NOT NULL,
        email      VARCHAR(150) UNIQUE NOT NULL,
        password   VARCHAR(255)        NOT NULL,
        created_at TIMESTAMP           DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Tasks table
    await conn.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id                 INT AUTO_INCREMENT PRIMARY KEY,
        user_id            INT          NOT NULL,
        title              VARCHAR(255) NOT NULL,
        description        TEXT,
        due_date           DATE,
        priority           ENUM('low','medium','high') DEFAULT 'medium',
        status             ENUM('pending','completed','missed') DEFAULT 'pending',
        category           VARCHAR(50),
        estimated_duration INT,
        start_time         TIME,
        end_time           TIME,
        completed_at       TIMESTAMP NULL,
        missed_count       INT DEFAULT 0,
        event_type         VARCHAR(30) DEFAULT 'other',
        created_at         TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
        updated_at         TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    // Timetable blocks table (fixed weekly routine)
    await conn.query(`
      CREATE TABLE IF NOT EXISTS timetable_blocks (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        user_id       INT NOT NULL,
        day_of_week   ENUM('mon','tue','wed','thu','fri','sat','sun') NOT NULL,
        start_time    TIME NOT NULL,
        end_time      TIME NOT NULL,
        label         VARCHAR(100) NOT NULL,
        block_type    ENUM('class','break','sleep','travel','study','other') DEFAULT 'other',
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    // Documents table (uploaded syllabus / exam schedule / notes …)
    await conn.query(`
      CREATE TABLE IF NOT EXISTS documents (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        user_id       INT NOT NULL,
        filename      VARCHAR(255) NOT NULL,
        doc_type      ENUM('syllabus','exam_schedule','timetable','assignment','notes','other') NOT NULL,
        section       VARCHAR(50) NOT NULL,
        user_note     TEXT,
        update_mode   ENUM('new','update','extra','correction') DEFAULT 'new',
        version       INT DEFAULT 1,
        extracted_text MEDIUMTEXT,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    // Document chunks + their embeddings (384-dim vector stored as JSON)
    await conn.query(`
      CREATE TABLE IF NOT EXISTS document_chunks (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        document_id INT NOT NULL,
        user_id     INT NOT NULL,
        section     VARCHAR(50) NOT NULL,
        chunk_index INT NOT NULL,
        chunk_text  TEXT NOT NULL,
        embedding   JSON NOT NULL,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        INDEX idx_chunk_lookup (user_id, section)
      )
    `);

    // Global routine anchors (sleep, meals) — one set applied to every day,
    // per the locked decision. Shiftable by default: a late dinner beats a
    // missed exam, so these are defaults the planner can move, not hard walls
    // like timetable_blocks (a lecture can't be rescheduled; dinner can).
    await conn.query(`
      CREATE TABLE IF NOT EXISTS routine_anchors (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        user_id     INT NOT NULL,
        label       VARCHAR(100) NOT NULL,
        anchor_type ENUM('sleep','meal','other') DEFAULT 'other',
        start_time  TIME NOT NULL,
        end_time    TIME NOT NULL,
        shiftable   TINYINT(1) DEFAULT 1,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    // ── Prep plans ────────────────────────────────────────────────────────
    // A prep plan is the work behind one dated commitment. An exam plan has
    // several subjects, each with its own date; an interview plan has skill
    // areas with weights. Same shape, different labels — see eventTypes.js.
    await conn.query(`
      CREATE TABLE IF NOT EXISTS prep_plans (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        user_id     INT NOT NULL,
        task_id     INT NULL,
        plan_type   VARCHAR(30) NOT NULL DEFAULT 'other',
        title       VARCHAR(150) NOT NULL,
        target_date DATE NULL,
        status      ENUM('active','archived') DEFAULT 'active',
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
      )
    `);

    // Subjects (exam) or skill areas (interview). target_date is per-area
    // because real exam timetables give each subject its own date.
    await conn.query(`
      CREATE TABLE IF NOT EXISTS prep_areas (
        id                 INT AUTO_INCREMENT PRIMARY KEY,
        prep_plan_id       INT NOT NULL,
        name               VARCHAR(150) NOT NULL,
        target_date        DATE NULL,
        weight             INT DEFAULT 1,
        source_document_id INT NULL,
        created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (prep_plan_id) REFERENCES prep_plans(id) ON DELETE CASCADE,
        FOREIGN KEY (source_document_id) REFERENCES documents(id) ON DELETE SET NULL
      )
    `);

    // Individual topics. sessions_done counts only COMPLETED work — a topic
    // auto-completes at sessions_target, but the user can always override.
    await conn.query(`
      CREATE TABLE IF NOT EXISTS prep_items (
        id                 INT AUTO_INCREMENT PRIMARY KEY,
        prep_area_id       INT NOT NULL,
        name               VARCHAR(255) NOT NULL,
        note               VARCHAR(255) NULL,
        status             ENUM('pending','in_progress','completed') DEFAULT 'pending',
        sessions_done      INT DEFAULT 0,
        sessions_target    INT DEFAULT 2,
        manual_override    TINYINT(1) DEFAULT 0,
        source             ENUM('document','manual','ai') DEFAULT 'document',
        source_document_id INT NULL,
        created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (prep_area_id) REFERENCES prep_areas(id) ON DELETE CASCADE,
        FOREIGN KEY (source_document_id) REFERENCES documents(id) ON DELETE SET NULL
      )
    `);

    // Which tasks work on which topics. Both hand-written todos and generated
    // sessions land here, which is what lets the planner skip covered topics.
    await conn.query(`
      CREATE TABLE IF NOT EXISTS task_prep_items (
        id           INT AUTO_INCREMENT PRIMARY KEY,
        task_id      INT NOT NULL,
        prep_item_id INT NOT NULL,
        created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_task_item (task_id, prep_item_id),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (prep_item_id) REFERENCES prep_items(id) ON DELETE CASCADE
      )
    `);

    // Links tasks to documents. Many-to-many on purpose: one syllabus serves
    // several study tasks, and one interview task needs both a resume and a JD.
    await conn.query(`
      CREATE TABLE IF NOT EXISTS todo_documents (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        task_id     INT NOT NULL,
        document_id INT NOT NULL,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_task_document (task_id, document_id),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
      )
    `);

    // Migrate tasks tables created before Phase 1/2 (adds columns/enum values if missing)
    await migrateTasksTable(conn);

    // Phase 5 shipped with academic document types only; non-academic event
    // types need resume / job description / brief as well.
    await conn.query(`
      ALTER TABLE documents MODIFY doc_type
        ENUM('syllabus','exam_schedule','timetable','assignment','notes',
             'resume','job_description','brief','other') NOT NULL
    `);

    // Step 7: prep_areas is now the one place a task/document can be scoped
    // to a subject/area — added via ALTER (not the CREATE TABLE above) because
    // prep_areas depends on prep_plans, and documents.prep_area_id would
    // otherwise create a circular table-creation order with prep_areas'
    // own source_document_id -> documents FK.
    await addColumnIfMissing(conn, 'tasks', 'prep_area_id',
      'ADD COLUMN prep_area_id INT NULL, ADD FOREIGN KEY (prep_area_id) REFERENCES prep_areas(id) ON DELETE SET NULL');
    await addColumnIfMissing(conn, 'documents', 'prep_area_id',
      'ADD COLUMN prep_area_id INT NULL, ADD FOREIGN KEY (prep_area_id) REFERENCES prep_areas(id) ON DELETE SET NULL');
    await addColumnIfMissing(conn, 'document_chunks', 'prep_area_id',
      'ADD COLUMN prep_area_id INT NULL');

    // Step 7: fold the legacy subjects/syllabus_topics/exams tables into
    // prep_plans/prep_areas/prep_items, then drop them. No-op once migrated.
    await migrateLegacySubjectsToPrep(conn);

    console.log('✅  Database tables ready');
  } finally {
    conn.release();
  }
}

// Runs an ALTER only when the column isn't already there, so startup stays idempotent
async function addColumnIfMissing(conn, table, column, alterClause) {
  const [rows] = await conn.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (rows.length === 0) {
    await conn.query(`ALTER TABLE ${table} ${alterClause}`);
  }
}

// Adds Phase-1/2/3 planner columns to a tasks table that predates them
async function migrateTasksTable(conn) {
  const wanted = [
    ['category',           "ADD COLUMN category VARCHAR(50)"],
    ['estimated_duration', "ADD COLUMN estimated_duration INT"],
    ['start_time',         "ADD COLUMN start_time TIME"],
    ['end_time',           "ADD COLUMN end_time TIME"],
    ['completed_at',       "ADD COLUMN completed_at TIMESTAMP NULL"],
    ['missed_count',       "ADD COLUMN missed_count INT DEFAULT 0"],
    ['event_type',         "ADD COLUMN event_type VARCHAR(30) DEFAULT 'other'"],
  ];

  for (const [col, clause] of wanted) {
    await addColumnIfMissing(conn, 'tasks', col, clause);
  }

  await conn.query(
    `ALTER TABLE tasks MODIFY status ENUM('pending','completed','missed') DEFAULT 'pending'`
  );
}

// Drops a column (and its FK constraint, if any) only if it's actually there —
// MySQL requires the FK dropped before the column it's on.
async function dropColumnIfExists(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (rows.length === 0) return;

  const [fks] = await conn.query(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
       AND REFERENCED_TABLE_NAME IS NOT NULL`,
    [table, column]
  );
  for (const fk of fks) {
    await conn.query(`ALTER TABLE ${table} DROP FOREIGN KEY ${fk.CONSTRAINT_NAME}`);
  }
  await conn.query(`ALTER TABLE ${table} DROP COLUMN ${column}`);
}

// Step 7 (one-time): the app used to have a standalone academic model —
// subjects, syllabus_topics, exams — that predates and duplicates the generic
// prep_plans/prep_areas/prep_items model. This folds every subject into a
// prep_plan + one prep_area (plan_type 'exam'), every syllabus topic into a
// prep_item, and every subject-scoped exam date onto that area's target_date.
// Re-points tasks/documents/document_chunks from subject_id to prep_area_id,
// then drops the old tables/columns — so on the next restart the `subjects`
// table no longer exists and this whole function is skipped.
async function migrateLegacySubjectsToPrep(conn) {
  const [[{ cnt }]] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'subjects'`
  );
  if (cnt === 0) return;

  console.log('🔄  Migrating legacy subjects/syllabus/exams into prep plans…');

  const [subjects] = await conn.query('SELECT id, user_id, name FROM subjects');

  for (const subj of subjects) {
    // Nearest upcoming exam date for this subject; falls back to the most
    // recent past one so an already-sat exam doesn't leave the area undated.
    const [examRows] = await conn.query(
      `SELECT exam_date FROM exams WHERE subject_id = ?
       ORDER BY (exam_date < CURDATE()), exam_date ASC LIMIT 1`,
      [subj.id]
    );
    const targetDate = examRows.length ? examRows[0].exam_date : null;

    const [planResult] = await conn.query(
      `INSERT INTO prep_plans (user_id, plan_type, title, target_date) VALUES (?, 'exam', ?, ?)`,
      [subj.user_id, subj.name, targetDate]
    );
    const [areaResult] = await conn.query(
      `INSERT INTO prep_areas (prep_plan_id, name, target_date) VALUES (?, ?, ?)`,
      [planResult.insertId, subj.name, targetDate]
    );
    const areaId = areaResult.insertId;

    const [topics] = await conn.query(
      `SELECT topic_name, status, priority_note, source_document_id
       FROM syllabus_topics WHERE subject_id = ?`,
      [subj.id]
    );
    for (const t of topics) {
      await conn.query(
        `INSERT INTO prep_items (prep_area_id, name, note, status, source, source_document_id)
         VALUES (?, ?, ?, ?, 'document', ?)`,
        [areaId, t.topic_name, t.priority_note, t.status, t.source_document_id]
      );
    }

    await conn.query('UPDATE tasks SET prep_area_id = ? WHERE subject_id = ?', [areaId, subj.id]);
    await conn.query('UPDATE documents SET prep_area_id = ? WHERE subject_id = ?', [areaId, subj.id]);
    await conn.query('UPDATE document_chunks SET prep_area_id = ? WHERE subject_id = ?', [areaId, subj.id]);
  }

  // Satellite tables (FK to subjects) first, then the FK columns pointing at
  // subjects, then subjects itself.
  await conn.query('DROP TABLE IF EXISTS syllabus_topics');
  await conn.query('DROP TABLE IF EXISTS exams');
  await dropColumnIfExists(conn, 'tasks', 'subject_id');
  await dropColumnIfExists(conn, 'documents', 'subject_id');
  await dropColumnIfExists(conn, 'document_chunks', 'subject_id');
  await conn.query('DROP TABLE IF EXISTS subjects');

  console.log(`✅  Migrated ${subjects.length} subject(s) into prep plans; legacy tables dropped`);
}

module.exports = { pool, initDB };
