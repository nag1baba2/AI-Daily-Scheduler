// server.js — DoIt App Entry Point

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const express   = require('express');
const cors      = require('cors');
const { initDB } = require('./db');

const authRoutes      = require('./routes/auth');
const taskRoutes      = require('./routes/tasks');
const timetableRoutes = require('./routes/timetable');
const scheduleRoutes  = require('./routes/schedule');
const documentRoutes  = require('./routes/documents');
const agentRoutes     = require('./routes/agent');
const prepRoutes      = require('./routes/prep');
const routineRoutes   = require('./routes/routine');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── Middleware ────────────────────────────────────────────────────────────
app.use(cors({
  origin: '*', // In production, replace * with your frontend URL
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json()); //express.json() is built-in middleware that parses incoming requests with a Content-Type: application/json header and makes the parsed data available as req.body.

//above code only handles JSON bodies. For "form submissions" (Content-Type: application/x-www-form-urlencoded), you'd need "express.urlencoded({ extended: true })""
app.use(express.urlencoded({ extended: true }));

// ─── Routes ────────────────────────────────────────────────────────────────
app.use('/api/auth',      authRoutes);
app.use('/api/tasks',     taskRoutes);
app.use('/api/timetable', timetableRoutes);
app.use('/api/schedule', scheduleRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/prep', prepRoutes);
app.use('/api/routine', routineRoutes);

//for here fallback happens, if non of the middleware above haven't send any response then the below code will run.

// Event type catalogue — the task form builds itself from this rather than
// hardcoding the same list a second time on the frontend. Public: it's config,
// not user data.
const { publicEventTypes } = require('./eventTypes');
app.get('/api/event-types', (req, res) => {
  res.json(publicEventTypes());
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'DoIt API is running 🚀' });
});

// 404 fallback
app.use((req, res) => {
  res.status(404).json({ message: `Route ${req.method} ${req.url} not found.` });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ message: 'Something went wrong on the server.' });
});

// ─── Start Server ──────────────────────────────────────────────────────────
async function start() {
  try {
    await initDB();           // Auto-create tables
    app.listen(PORT, () => {
      console.log(`\n🚀  DoIt API running at http://localhost:${PORT}`);
      console.log(`📋  Health check: http://localhost:${PORT}/api/health\n`);
    });
  } catch (err) {
    console.error('❌  Failed to start server:', err.message);
    process.exit(1);
  }
}

start();
