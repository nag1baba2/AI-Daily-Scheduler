// routes/documents.js — document upload, interpretation, confirmation and RAG search.
//
// Upload never writes to the planner. The flow is deliberately two-step:
//   POST /upload   -> extract text, interpret, diff against existing data, return a preview
//   POST /confirm  -> only now save the document, embed its chunks, and create exams/topics
// A misread document would otherwise silently corrupt real planner data, and
// the user is the only one who can tell whether the interpretation is right.

const express        = require('express');
const multer         = require('multer');
const { pool }       = require('../db');
const authMiddleware = require('../middleware/auth');
const { extractText, UnsupportedFileError, ALLOWED_EXTENSIONS } = require('../documentExtractor');
const { interpretDocument, sanitize } = require('../documentInterpreter');
const { embed, chunkText, rankBySimilarity } = require('../embeddings');

const router = express.Router();

router.use(authMiddleware);

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES },
});

// multer runs before the route handler, so its errors would otherwise bypass
// the handler's try/catch and surface as a generic 500.
function receiveFile(req, res, next) {
  upload.single('file')(req, res, err => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'That file is larger than 10MB.' });
    }
    console.error('Upload middleware error:', err);
    return res.status(400).json({ message: 'Could not receive that file.' });
  });
}

// Which RAG section a document's chunks belong to
const SECTION_BY_TYPE = {
  syllabus:        'syllabus',
  exam_schedule:   'exam_schedule',
  timetable:       'timetable',
  assignment:      'assignments',
  notes:           'notes',
  // Non-academic types get their own sections so retrieval stays scoped —
  // searching a résumé shouldn't surface syllabus chunks and vice versa.
  resume:          'resume',
  job_description: 'job_description',
  brief:           'assignments',
  other:           'notes',
};

const VALID_DOC_TYPES    = Object.keys(SECTION_BY_TYPE);
const VALID_UPDATE_MODES = ['new', 'update', 'extra', 'correction'];

// ─────────────────────────────────────────────
// POST /api/documents/upload
// Multipart: file + { doc_type, prep_area_id?, user_note?, update_mode }
// Extracts, interprets, diffs — saves nothing.
// ─────────────────────────────────────────────
router.post('/upload', receiveFile, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file was uploaded.' });
    }

    const { doc_type, prep_area_id, user_note, update_mode, task_id } = req.body;

    if (!VALID_DOC_TYPES.includes(doc_type)) {
      return res.status(400).json({ message: 'Please choose what kind of document this is.' });
    }
    const updateMode = VALID_UPDATE_MODES.includes(update_mode) ? update_mode : 'new';

    // Confirm the area is actually this user's before using it
    let areaName = null;
    let areaId   = prep_area_id ? Number(prep_area_id) : null;
    if (areaId) {
      const [rows] = await pool.query(
        `SELECT a.name FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
         WHERE a.id = ? AND p.user_id = ?`, [areaId, req.user.id]
      );
      if (rows.length === 0) {
        return res.status(400).json({ message: 'Invalid area.' });
      }
      areaName = rows[0].name;
    }

    // Throws UnsupportedFileError for images, scanned PDFs, and disallowed types
    const text = await extractText(req.file.buffer, req.file.originalname, req.file.mimetype);

    const interpretation = await interpretDocument({
      docType: doc_type,
      subjectName: areaName,
      userNote: user_note || null,
      updateMode,
      text,
    });

    const diff = await buildDiff(req.user.id, areaId, interpretation);

    return res.json({
      interpretation,
      diff,
      extracted_text: text,
      meta: {
        filename: req.file.originalname,
        doc_type,
        prep_area_id: areaId,
        area_name: areaName,
        user_note: user_note || null,
        update_mode: updateMode,
        text_length: text.length,
        // Carried through so /confirm can link the saved document to the task
        // it was uploaded from, with no guessing or semantic matching needed.
        task_id: task_id ? Number(task_id) : null,
      },
    });
  } catch (err) {
    if (err instanceof UnsupportedFileError) {
      return res.status(400).json({ message: err.message });
    }
    if (err.code === 'NO_API_KEY') {
      return res.status(503).json({ message: 'AI is not configured — add GROQ_API_KEY to backend/.env.' });
    }
    console.error('Document upload error:', err);
    return res.status(500).json({ message: 'Could not read that document.' });
  }
});

// Shows what would change, so an update never silently overwrites existing work
async function buildDiff(userId, areaId, interpretation) {
  if (!areaId || interpretation.topics.length === 0) {
    return { added_topics: interpretation.topics.map(t => t.topic_name), removed_topics: [], unchanged_topics: [] };
  }

  const [existing] = await pool.query(
    `SELECT i.name AS topic_name FROM prep_items i
     JOIN prep_areas a ON a.id = i.prep_area_id
     JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE i.prep_area_id = ? AND p.user_id = ?`,
    [areaId, userId]
  );

  const existingNames = existing.map(r => r.topic_name);
  const existingLower = new Set(existingNames.map(n => n.toLowerCase()));
  const incomingLower = new Set(interpretation.topics.map(t => t.topic_name.toLowerCase()));

  return {
    added_topics:     interpretation.topics.filter(t => !existingLower.has(t.topic_name.toLowerCase())).map(t => t.topic_name),
    unchanged_topics: interpretation.topics.filter(t =>  existingLower.has(t.topic_name.toLowerCase())).map(t => t.topic_name),
    // Reported, never auto-deleted — the user decides what to do about these
    removed_topics:   existingNames.filter(n => !incomingLower.has(n.toLowerCase())),
  };
}

// ─────────────────────────────────────────────
// POST /api/documents/confirm
// Body: { meta, extracted_text, interpretation }
// Saves the document, embeds its chunks, and creates the approved records.
// ─────────────────────────────────────────────
router.post('/confirm', async (req, res) => {
  const { meta, extracted_text, interpretation } = req.body;

  if (!meta || !extracted_text || !interpretation) {
    return res.status(400).json({ message: 'Nothing to save — re-upload the document.' });
  }
  if (!VALID_DOC_TYPES.includes(meta.doc_type)) {
    return res.status(400).json({ message: 'Invalid document type.' });
  }

  // Re-validate: the interpretation came back through the browser and may have
  // been edited, so it gets the same filtering the AI's own output got.
  const clean   = sanitize(interpretation);
  const section = SECTION_BY_TYPE[meta.doc_type];

  let areaId = meta.prep_area_id ? Number(meta.prep_area_id) : null;
  if (areaId) {
    const [rows] = await pool.query(
      `SELECT a.id FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
       WHERE a.id = ? AND p.user_id = ?`, [areaId, req.user.id]
    );
    if (rows.length === 0) return res.status(400).json({ message: 'Invalid area.' });
  }

  try {
    // Version bumps per area + document type, so syllabus v1/v2 stay distinguishable
    const [[{ next_version }]] = await pool.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM documents
       WHERE user_id = ? AND doc_type = ? AND (prep_area_id <=> ?)`,
      [req.user.id, meta.doc_type, areaId]
    );

    const [docResult] = await pool.query(
      `INSERT INTO documents
         (user_id, prep_area_id, filename, doc_type, section, user_note, update_mode, version, extracted_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id, areaId, String(meta.filename || 'document').slice(0, 255),
        meta.doc_type, section, meta.user_note || null,
        VALID_UPDATE_MODES.includes(meta.update_mode) ? meta.update_mode : 'new',
        next_version, extracted_text,
      ]
    );
    const documentId = docResult.insertId;

    // ── Embed chunks into the correct RAG section ──
    const chunks = chunkText(extracted_text);
    for (let i = 0; i < chunks.length; i++) {
      const vector = await embed(chunks[i]);
      await pool.query(
        `INSERT INTO document_chunks
           (document_id, user_id, section, prep_area_id, chunk_index, chunk_text, embedding)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [documentId, req.user.id, section, areaId, i, chunks[i], JSON.stringify(vector)]
      );
    }

    // ── Create the approved planner records ──
    // Exams/topics only land somewhere if they resolve to an existing prep
    // area (by the form's choice, or by matching the AI's subject name) — this
    // never silently creates a new prep plan on the user's behalf.
    const created = { exams: 0, topics: 0, timetable_blocks: 0, chunks: chunks.length };

    for (const exam of clean.exams) {
      const examAreaId = await resolvePrepAreaId(req.user.id, exam.subject, areaId);
      if (!examAreaId || !exam.exam_date) continue;
      await pool.query(
        `UPDATE prep_areas SET target_date = ?
         WHERE id = ? AND (target_date IS NULL OR ? < target_date)`,
        [exam.exam_date, examAreaId, exam.exam_date]
      );
      created.exams++;
    }

    for (const topic of clean.topics) {
      const topicAreaId = await resolvePrepAreaId(req.user.id, topic.subject, areaId);
      if (!topicAreaId) continue;

      // Don't duplicate a topic that's already tracked for this area
      const [dupe] = await pool.query(
        'SELECT id FROM prep_items WHERE prep_area_id = ? AND LOWER(name) = LOWER(?)',
        [topicAreaId, topic.topic_name]
      );
      if (dupe.length > 0) continue;

      await pool.query(
        `INSERT INTO prep_items (prep_area_id, name, note, source, source_document_id)
         VALUES (?, ?, ?, 'document', ?)`,
        [topicAreaId, topic.topic_name, topic.priority_note, documentId]
      );
      created.topics++;
    }

    for (const block of clean.timetable_blocks) {
      await pool.query(
        `INSERT INTO timetable_blocks (user_id, day_of_week, start_time, end_time, label, block_type)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [req.user.id, block.day_of_week, block.start_time, block.end_time, block.label, block.block_type]
      );
      created.timetable_blocks++;
    }

    // If this was uploaded from a task, link the two now that the document exists
    let linkedToTask = false;
    if (meta.task_id) {
      linkedToTask = await linkDocumentToTask(req.user.id, Number(meta.task_id), documentId);
    }

    return res.status(201).json({
      message: 'Document saved.',
      documentId,
      version: next_version,
      created,
      linked_to_task: linkedToTask,
    });
  } catch (err) {
    console.error('Document confirm error:', err);
    return res.status(500).json({ message: 'Could not save that document.' });
  }
});

// Prefers the area the user picked on the form; otherwise matches the AI's
// subject name against existing prep areas. Never creates areas silently.
async function resolvePrepAreaId(userId, areaName, formAreaId) {
  if (formAreaId) return formAreaId;
  if (!areaName) return null;

  const [rows] = await pool.query(
    `SELECT a.id FROM prep_areas a JOIN prep_plans p ON p.id = a.prep_plan_id
     WHERE p.user_id = ? AND LOWER(a.name) = LOWER(?)`,
    [userId, areaName]
  );
  return rows.length > 0 ? rows[0].id : null;
}

// Links a task to a document, verifying the user owns both. Returns false if
// either isn't theirs, so a bad id can't create a cross-account link.
async function linkDocumentToTask(userId, taskId, documentId) {
  const [[owned]] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM tasks WHERE id = ? AND user_id = ?) AS task_ok,
       (SELECT COUNT(*) FROM documents WHERE id = ? AND user_id = ?) AS doc_ok`,
    [taskId, userId, documentId, userId]
  );
  if (!owned.task_ok || !owned.doc_ok) return false;

  // Re-attaching the same document is a no-op rather than an error
  await pool.query(
    'INSERT IGNORE INTO todo_documents (task_id, document_id) VALUES (?, ?)',
    [taskId, documentId]
  );
  return true;
}

// ─────────────────────────────────────────────
// POST /api/documents/link
// Body: { task_id, document_id }
// Attaches an existing library document to a task.
// ─────────────────────────────────────────────
router.post('/link', async (req, res) => {
  const { task_id, document_id } = req.body;
  if (!task_id || !document_id) {
    return res.status(400).json({ message: 'task_id and document_id are required.' });
  }
  try {
    const ok = await linkDocumentToTask(req.user.id, Number(task_id), Number(document_id));
    if (!ok) return res.status(404).json({ message: 'Task or document not found.' });
    return res.json({ message: 'Document attached.' });
  } catch (err) {
    console.error('Link document error:', err);
    return res.status(500).json({ message: 'Could not attach that document.' });
  }
});

// ─────────────────────────────────────────────
// DELETE /api/documents/link
// Body: { task_id, document_id }
// Detaches without deleting the document itself.
// ─────────────────────────────────────────────
router.delete('/link', async (req, res) => {
  const { task_id, document_id } = req.body;
  if (!task_id || !document_id) {
    return res.status(400).json({ message: 'task_id and document_id are required.' });
  }
  try {
    const [result] = await pool.query(
      `DELETE td FROM todo_documents td
       JOIN tasks t ON t.id = td.task_id
       WHERE td.task_id = ? AND td.document_id = ? AND t.user_id = ?`,
      [task_id, document_id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'That document is not attached to this task.' });
    }
    return res.json({ message: 'Document detached.' });
  } catch (err) {
    console.error('Unlink document error:', err);
    return res.status(500).json({ message: 'Could not detach that document.' });
  }
});

// Documents attached to a set of tasks, keyed by task id
async function documentsForTasks(userId, taskIds) {
  if (!taskIds || taskIds.length === 0) return {};
  const [rows] = await pool.query(
    `SELECT td.task_id, d.id, d.filename, d.doc_type, d.section, d.version
     FROM todo_documents td
     JOIN documents d ON d.id = td.document_id
     WHERE d.user_id = ? AND td.task_id IN (?)`,
    [userId, taskIds]
  );
  const byTask = {};
  for (const r of rows) {
    (byTask[r.task_id] = byTask[r.task_id] || []).push({
      id: r.id, filename: r.filename, doc_type: r.doc_type, section: r.section, version: r.version,
    });
  }
  return byTask;
}

// ─────────────────────────────────────────────
// GET /api/documents
// ─────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const [docs] = await pool.query(
      `SELECT d.id, d.filename, d.doc_type, d.section, d.user_note, d.update_mode,
              d.version, d.prep_area_id, a.name AS area_name, d.created_at,
              (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id) AS chunk_count
       FROM documents d
       LEFT JOIN prep_areas a ON a.id = d.prep_area_id
       WHERE d.user_id = ?
       ORDER BY d.created_at DESC`,
      [req.user.id]
    );
    return res.json(docs);
  } catch (err) {
    console.error('List documents error:', err);
    return res.status(500).json({ message: 'Could not fetch documents.' });
  }
});

// ─────────────────────────────────────────────
// DELETE /api/documents/:id
// Chunks cascade; derived exams/topics keep their data but lose the source link.
// ─────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM documents WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Document not found or not yours.' });
    }
    return res.json({ message: 'Document deleted.' });
  } catch (err) {
    console.error('Delete document error:', err);
    return res.status(500).json({ message: 'Could not delete that document.' });
  }
});

// ─────────────────────────────────────────────
// POST /api/documents/search
// Body: { query, section?, prep_area_id?, limit? }
// Semantic search over the user's own chunks, scoped to a RAG section.
// ─────────────────────────────────────────────
router.post('/search', async (req, res) => {
  const { query, section, prep_area_id, limit } = req.body;

  if (!query || !String(query).trim()) {
    return res.status(400).json({ message: 'Search query is required.' });
  }

  try {
    const results = await searchChunks({
      userId: req.user.id,
      query: String(query),
      section: section || null,
      prepAreaId: prep_area_id ? Number(prep_area_id) : null,
      limit: Math.min(Number(limit) || 5, 20),
    });
    return res.json(results);
  } catch (err) {
    console.error('Document search error:', err);
    return res.status(500).json({ message: 'Could not search documents.' });
  }
});

// Retrieval lives behind this one function — swapping MySQL+cosine for a vector
// DB later means changing only what's inside here.
async function searchChunks({ userId, query, section, prepAreaId, limit = 5 }) {
  const conditions = ['c.user_id = ?'];
  const params     = [userId];

  if (section)    { conditions.push('c.section = ?');       params.push(section); }
  if (prepAreaId) { conditions.push('c.prep_area_id = ?');  params.push(prepAreaId); }

  const [rows] = await pool.query(
    `SELECT c.id, c.chunk_text, c.embedding, c.section, c.prep_area_id,
            d.filename, d.doc_type, d.version
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE ${conditions.join(' AND ')}`,
    params
  );

  if (rows.length === 0) return [];

  const queryVector = await embed(query);

  return rankBySimilarity(queryVector, rows, limit).map(r => ({
    chunk_text: r.chunk_text,
    similarity: Number(r.similarity.toFixed(4)),
    section: r.section,
    filename: r.filename,
    doc_type: r.doc_type,
    version: r.version,
  }));
}

module.exports = router;
module.exports.searchChunks = searchChunks;
module.exports.documentsForTasks = documentsForTasks;
module.exports.ALLOWED_EXTENSIONS = ALLOWED_EXTENSIONS;
