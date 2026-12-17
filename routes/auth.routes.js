const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, updateDB } = require('../storage/db');
const config = require('../config/env');
const { requireAuth } = require('../middleware/auth');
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

const changePasswordLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many password change attempts. Please try again later.',
  keyGenerator: (req) =>
    req.currentUser
      ? `user:${req.currentUser.id}`
      : `ip:${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}`
});

function isValidPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 6 &&
    password.length <= 72 &&
    Buffer.byteLength(password, 'utf8') <= 72
  );
}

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
  const db = loadDB();
  const settings = {
    allowUserSectionCreation: db.settings?.allowUserSectionCreation !== false,
    maxSectionsPerUser: db.settings?.maxSectionsPerUser || 5,
    requireAccountApproval: Boolean(db.settings?.requireAccountApproval),
    globalAnnouncement:
      typeof db.settings?.globalAnnouncement === 'string' ? db.settings.globalAnnouncement : ''
  };

  if (!req.session || !req.session.userId) {
    return res.json({
      user: null,
      hasServerGeminiKey: hasAnyServerAiKey(),
      settings
    });
  }
  const user = db.users.find(u => u.id === req.session.userId);
  if (!user || user.status !== 'approved') {
    req.session.userId = null;
    return res.json({
      user: null,
      hasServerGeminiKey: hasAnyServerAiKey(),
      settings
    });
  }
  const existingSectionIds = new Set(
    (db.sections || []).map(s => s && s.id).filter(Boolean)
  );
  const isSectionOfficer =
    user.role === 'admin' ||
    (db.sectionMembers || []).some(
      m => m.userId === user.id && m.status === 'approved' && m.role === 'officer'
    );
  const canPostAnySection =
    user.role === 'admin' ||
    (db.sections || []).some(s => s && s.createdBy === user.id) ||
    (db.sectionMembers || []).some(
      m =>
        m &&
        m.userId === user.id &&
        m.status === 'approved' &&
        existingSectionIds.has(m.sectionId) &&
        (m.role === 'officer' || m.role === 'contributor')
    );
  res.json({
    hasServerGeminiKey: hasAnyServerAiKey(),
    settings,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      status: user.status,
      isSectionOfficer,
      canPostAnySection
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
    if (!isValidPassword(rawPassword)) {
      return res.status(400).json({ error: 'Password must be between 6 and 72 characters.' });
    }

    const currentDb = loadDB();
    if (currentDb.users.some(u => u.username === cleanUsername)) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const passwordHash = await bcrypt.hash(rawPassword, 10);

    const { created: newUser, pendingApproval } = await updateDB((draft) => {
      if (draft.users.some(u => u.username === cleanUsername)) {
        const err = new Error('Username is already taken.');
        err.status = 409;
        throw err;
      }

      const requireApproval = Boolean(draft.settings?.requireAccountApproval);
      const created = {
        id: 'usr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        username: cleanUsername,
        displayName: cleanDisplay,
        passwordHash,
        role: 'user',
        status: requireApproval ? 'pending' : 'approved',
        createdAt: new Date().toISOString()
      };

      draft.users.push(created);
      return { created, pendingApproval: requireApproval };
    });

    const userPayload = {
      id: newUser.id,
      username: newUser.username,
      displayName: newUser.displayName,
      role: newUser.role,
      status: newUser.status
    };

    if (pendingApproval) {
      return res.status(201).json({
        user: userPayload,
        pendingApproval: true,
        message: 'Account created! Waiting for Administrator approval before sign-in.'
      });
    }

    await regenerateSession(req, newUser.id);
    res.status(201).json({
      user: userPayload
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

router.post('/auth/change-password', requireAuth, changePasswordLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }

    const user = req.currentUser;
    const checkedHash = user.passwordHash;
    const currentValid =
      Boolean(checkedHash) && (await bcrypt.compare(currentPassword, checkedHash));

    if (!currentValid) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    if (!isValidPassword(newPassword)) {
      return res.status(400).json({ error: 'Password must be between 6 and 72 characters.' });
    }

    if (newPassword === currentPassword) {
      return res.status(400).json({
        error: 'New password must be different from your current password.'
      });
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);

    await updateDB((draft) => {
      const target = draft.users.find(u => u.id === user.id);
      if (!target) {
        const err = new Error('User account not found.');
        err.status = 404;
        throw err;
      }
      if (target.status && target.status !== 'approved') {
        const err = new Error('Account access is restricted. Contact the Administrator.');
        err.status = 403;
        throw err;
      }
      if (target.passwordHash !== checkedHash) {
        const err = new Error('Password was recently updated. Please try again.');
        err.status = 409;
        throw err;
      }

      target.passwordHash = newPasswordHash;
    });

    await regenerateSession(req, user.id);
    return res.status(200).json({ ok: true, message: 'Password updated successfully.' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Change password error:', err);
    return res.status(status).json({ error: err.message || 'Failed to update password.' });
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
