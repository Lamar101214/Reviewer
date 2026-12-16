const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, updateDB } = require('../storage/db');
const config = require('../config/env');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many login attempts. Please wait 15 minutes and try again.'
});

const registerLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many registration attempts. Please try again later.'
});

function hasAnyServerAiKey() {
  return Boolean(
    config.SERVER_GROQ_API_KEY ||
    config.SERVER_GEMINI_API_KEY ||
    config.SERVER_OPENROUTER_API_KEY ||
    config.SERVER_OPENAI_API_KEY
  );
}

function regenerateSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      req.session.save((saveErr) => {
        if (saveErr) return reject(saveErr);
        resolve();
      });
    });
  });
}

router.get('/session', (req, res) => {
  if (!req.session || !req.session.userId) {
    return res.json({
      user: null,
      hasServerGeminiKey: hasAnyServerAiKey()
    });
  }
  const db = loadDB();
  const user = db.users.find(u => u.id === req.session.userId);
  if (!user || user.status !== 'approved') {
    req.session.userId = null;
    return res.json({
      user: null,
      hasServerGeminiKey: hasAnyServerAiKey()
    });
  }
  res.json({
    hasServerGeminiKey: hasAnyServerAiKey(),
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      status: user.status
    }
  });
});

router.post('/auth/register', registerLimiter, async (req, res) => {
  try {
    const { username, displayName, password } = req.body || {};
    const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const cleanDisplay = typeof displayName === 'string' ? displayName.trim() : '';
    const rawPassword = typeof password === 'string' ? password : '';

    if (
      !cleanUsername ||
      cleanUsername.length < 3 ||
      cleanUsername.length > 50 ||
      !/^[a-z0-9_.-]+$/.test(cleanUsername)
    ) {
      return res.status(400).json({
        error: 'Username must be 3–50 characters (letters, numbers, _, ., -).'
      });
    }
    if (!cleanDisplay || cleanDisplay.length < 2 || cleanDisplay.length > 80) {
      return res.status(400).json({ error: 'Display name must be 2–80 characters.' });
    }
    if (
      rawPassword.length < 6 ||
      rawPassword.length > 72 ||
      Buffer.byteLength(rawPassword, 'utf8') > 72
    ) {
      return res.status(400).json({ error: 'Password must be between 6 and 72 characters.' });
    }

    const currentDb = loadDB();
    if (currentDb.users.some(u => u.username === cleanUsername)) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const passwordHash = await bcrypt.hash(rawPassword, 10);

    const newUser = await updateDB((draft) => {
      if (draft.users.some(u => u.username === cleanUsername)) {
        const err = new Error('Username is already taken.');
        err.status = 409;
        throw err;
      }

      const created = {
        id: 'usr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        username: cleanUsername,
        displayName: cleanDisplay,
        passwordHash,
        role: 'user',
        status: 'approved', // Admin can suspend, demote, or moderate accounts anytime
        createdAt: new Date().toISOString()
      };

      draft.users.push(created);
      return created;
    });

    await regenerateSession(req, newUser.id);
    res.status(201).json({
      user: {
        id: newUser.id,
        username: newUser.username,
        displayName: newUser.displayName,
        role: newUser.role,
        status: newUser.status
      }
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Registration error:', err);
    res.status(status).json({ error: err.message || 'Failed to save account to database.' });
  }
});

router.post('/auth/login', loginLimiter, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const rawPassword = typeof password === 'string' ? password : '';

    const db = loadDB();
    const user = db.users.find(u => u.username === cleanUsername);

    const passwordValid =
      Boolean(user && user.passwordHash && rawPassword) &&
      (await bcrypt.compare(rawPassword, user.passwordHash));

    if (!passwordValid) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    if (user.status === 'suspended') {
      return res.status(403).json({ error: 'Account suspended. Contact the Administrator.' });
    }
    if (user.status === 'pending') {
      return res.status(403).json({ error: 'Account pending Administrator approval.' });
    }
    if (user.status && user.status !== 'approved') {
      return res.status(403).json({ error: 'Account access is restricted. Contact the Administrator.' });
    }

    await regenerateSession(req, user.id);
    res.json({
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        status: user.status
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed. Please try again.' });
  }
});

router.post('/auth/logout', (req, res) => {
  const clearCookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/'
  };

  if (!req.session) {
    res.clearCookie('syntax_error_3b_sid', clearCookieOptions);
    return res.json({ ok: true });
  }

  req.session.destroy((err) => {
    res.clearCookie('syntax_error_3b_sid', clearCookieOptions);
    if (err) {
      console.error('Logout session destroy error:', err);
      return res.status(500).json({ error: 'Failed to destroy session cleanly.' });
    }
    return res.json({ ok: true });
  });
});

module.exports = router;
