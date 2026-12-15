const express = require('express');
const session = require('express-session');
const path = require('path');
const config = require('./config/env');
const { initDB } = require('./storage/db');

const app = express();

// Required for secure session cookies behind Render's HTTPS reverse proxy
app.set('trust proxy', 1);

// Core Middleware
app.use(express.json({ limit: '35mb' }));
app.use(session({
  name: 'syntax_error_3b_sid',
  secret: config.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 24 * 7 // 7 days
  }
}));

// Modular API Routes
app.use('/api', require('./routes/auth.routes'));
app.use('/api/reviewers', require('./routes/reviewers.routes'));
app.use('/api/admin', require('./routes/admin.routes'));
app.use('/api/extract', require('./routes/extract.routes'));

// Static Frontend (ES Modules & Doctor Doom CSS)
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function startServer() {
  try {
    await initDB();
    app.listen(config.PORT, () => {
      console.log('===========================================================');
      console.log(`  SYNTAX ERROR SA 3B — Sovereign RBAC Reviewer Hub`);
      console.log(`  Running at    : http://localhost:${config.PORT}`);
      console.log(`  Admin Login   : ${config.ADMIN_USERNAME} / ${config.ADMIN_PASSWORD}`);
      console.log(`  Sample Vault  : IT1814 Final Exam (Unlock Key: DOOM3B)`);
      console.log('===========================================================');
    });
  } catch (err) {
    console.error('Failed to initialize database and start server:', err);
    process.exit(1);
  }
}

startServer();