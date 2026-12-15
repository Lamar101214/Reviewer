const express = require('express');
const { loadDB, saveDB } = require('../storage/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// GET /api/admin/users — List all accounts for moderation
router.get('/users', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const users = db.users.map(u => {
    const ownedCount = db.reviewers.filter(r => r.ownerId === u.id).length;
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      status: u.status || 'approved',
      ownedReviewers: ownedCount,
      createdAt: u.createdAt
    };
  });
  res.json({ users });
});

// PATCH /api/admin/users/:id — Moderate account status (approved/suspended/pending) or role (admin/user)
router.patch('/users/:id', requireAuth, requireAdmin, (req, res) => {
  const { role, status } = req.body || {};
  const db = loadDB();
  const target = db.users.find(u => u.id === req.params.id);

  if (!target) {
    return res.status(404).json({ error: 'User account not found.' });
  }

  if (target.id === req.currentUser.id) {
    if (role && role !== 'admin') {
      return res.status(400).json({ error: 'You cannot demote your own active admin account.' });
    }
    if (status && status !== 'approved') {
      return res.status(400).json({ error: 'You cannot suspend your own active admin account.' });
    }
  }

  if (role) {
    if (!['admin', 'user'].includes(role)) {
      return res.status(400).json({ error: 'Role must be admin or user.' });
    }
    target.role = role;
  }

  if (status) {
    if (!['approved', 'suspended', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'Status must be approved, suspended, or pending.' });
    }
    target.status = status;
  }

  saveDB(db);
  res.json({
    user: {
      id: target.id,
      username: target.username,
      displayName: target.displayName,
      role: target.role,
      status: target.status
    }
  });
});

// DELETE /api/admin/users/:id — Delete user account
router.delete('/users/:id', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const idx = db.users.findIndex(u => u.id === req.params.id);

  if (idx === -1) {
    return res.status(404).json({ error: 'User account not found.' });
  }
  if (db.users[idx].id === req.currentUser.id) {
    return res.status(400).json({ error: 'You cannot delete your own active admin account.' });
  }

  const removedId = db.users[idx].id;
  db.users.splice(idx, 1);
  delete db.unlockedAccess[removedId];
  delete db.scores[removedId];
  saveDB(db);

  res.json({ ok: true });
});

module.exports = router;
