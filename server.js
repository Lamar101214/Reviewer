const express = require('express');
const session = require('express-session');
const path = require('path');
const config = require('./config/env');
const { initDB, hasSupabase } = require('./storage/db');
const { AppSessionStore } = require('./middleware/sessionStore');
const { createRateLimiter } = require('./middleware/rateLimit');

const app = express();

// Required for secure session cookies behind Render's HTTPS reverse proxy
app.set('trust proxy', 1);

// Security Response Headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Session Middleware (persistent zero-dependency store backed by storage/db.js)
app.use(session({
  name: 'syntax_error_3b_sid',
  store: new AppSessionStore(),
  secret: config.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 24 * 7 // 7 days
  }
}));

// Route-specific body limit (35mb) and rate limiter ONLY for /api/extract
const extractLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many AI extraction requests. Please try again in a few minutes.',
  keyGenerator: (req) =>
    req.session && req.session.userId
      ? `user:${req.session.userId}`
      : `ip:${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}`
});
app.use(
  '/api/extract',
  extractLimiter,
  express.json({ limit: '35mb' }),
  require('./routes/extract.routes')
);
app.use(
  '/api/generate',
  extractLimiter,
  express.json({ limit: '40mb' }),
  require('./routes/generate.routes')
);

// Standard JSON body limit for all other routes
app.use(express.json({ limit: '2mb' }));

// Public Health Check endpoint (no auth required; never exposes secrets, URLs, or passwords)
app.get('/api/health', (req, res) => {
  res.status(200).json({
    ok: true,
    storage: hasSupabase ? 'supabase' : 'local',
    uptimeSeconds: Math.floor(process.uptime())
  });
});

// Modular API Routes
app.use('/api', require('./routes/auth.routes'));
app.use('/api/sections', require('./routes/sections.routes'));
app.use('/api/dashboard', require('./routes/dashboard.routes'));
app.use('/api/reviewers', require('./routes/reviewers.routes'));
app.use('/api/reports', require('./routes/reports.routes'));
app.use('/api/admin', require('./routes/admin.routes'));

// Return JSON 404 for unknown API endpoints before static/SPA fallback
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Static Frontend (ES Modules & Doctor Doom CSS)
app.use(
  express.static(path.join(__dirname, 'public'), {
    etag: true,
    maxAge: 0,
    setHeaders: (res, filePath) => {
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.html' || ext === '.js' || ext === '.css') {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(svg|png|jpe?g|gif|webp|ico)$/i.test(ext)) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      }
    }
  })
);
app.get('*', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Consistent JSON error responses for body-parser / API errors
app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload is too large.' });
  }
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  if (req.path && req.path.startsWith('/api')) {
    console.error('Unhandled API error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Internal server error.' });
  }
  return next(err);
});

async function startServer() {
  try {
    await initDB();
    app.listen(config.PORT, () => {
      console.log('===========================================================');
      console.log('  SYNTAX ERROR — Sovereign RBAC Reviewer Hub');
      console.log(`  Running at    : http://localhost:${config.PORT}`);
      console.log(`  Admin Account : ${config.ADMIN_USERNAME} (password hidden)`);
      console.log('  Sample Vault  : IT1814 Final Exam (Unlock Key: DOOM3B)');
      console.log('===========================================================');

      if (config.NODE_ENV === 'production') {
        if (config.IS_DEFAULT_SESSION_SECRET) {
          console.warn(
            '[SECURITY WARNING] Running in production with the default SESSION_SECRET. Set a strong, unique SESSION_SECRET environment variable!'
          );
        }
        if (config.IS_DEFAULT_ADMIN_PASSWORD) {
          console.warn(
            '[SECURITY WARNING] Running in production with the default ADMIN_PASSWORD. Set a strong ADMIN_PASSWORD environment variable!'
          );
        }
      }
    });
  } catch (err) {
    console.error('Failed to initialize database and start server:', err);
    process.exit(1);
  }
}

startServer();
