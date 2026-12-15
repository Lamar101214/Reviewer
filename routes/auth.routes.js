const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, saveDB } = require('../storage/db');
const config = require('../config/env');

const router = express.Router();

function hasAnyServerAiKey() {
  return Boolean(
    config.SERVER_GROQ_API_KEY ||
    config.SERVER_GEMINI_API_KEY ||
    config.SERVER_OPENROUTER_API_KEY ||
    config.SERVER_OPENAI_API_KEY
  );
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

router.post('/auth/register', async (req, res) => {
  try {
    const { username, displayName, password } = req.body || {};
    const cleanUsername = (username || '').trim().toLowerCase();
    const cleanDisplay = (displayName || '').trim();

    if (!cleanUsername || cleanUsername.length < 3 || !/^[a-z0-9_.-]+$/.test(cleanUsername)) {
      return res.status(400).json({ error: 'Username must be at least 3 characters (letters, numbers, _, ., -).' });
    }
    if (!cleanDisplay || cleanDisplay.length < 2) {
      return res.status(400).json({ error: 'Display name is required.' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const db = loadDB();
    if (db.users.some(u => u.username === cleanUsername)) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const newUser = {
      id: 'usr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      username: cleanUsername,
      displayName: cleanDisplay,
      passwordHash: bcrypt.hashSync(password, 10),
      role: 'user',
      status: 'approved', // Admin can suspend, demote, or moderate accounts anytime
      createdAt: new Date().toISOString()
    };

    db.users.push(newUser);
    await saveDB(db);

    req.session.userId = newUser.id;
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
    console.error('Registration error:', err);
    res.status(500).json({ error: err.message || 'Failed to save account to database.' });
  }
});

router.post('/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const cleanUsername = (username || '').trim().toLowerCase();
  const db = loadDB();
  const user = db.users.find(u => u.username === cleanUsername);

  if (!user || !bcrypt.compareSync(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid username or password.' });
  }
  if (user.status === 'suspended') {
    return res.status(403).json({ error: 'Account suspended. Contact the Administrator.' });
  }
  if (user.status === 'pending') {
    return res.status(403).json({ error: 'Account pending Administrator approval.' });
  }

  req.session.userId = user.id;
  res.json({
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      status: user.status
    }
  });
});

router.post('/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

module.exports = router;