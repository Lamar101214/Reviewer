const express = require('express');
const { loadDB, updateDB } = require('../storage/db');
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
router.patch('/users/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { role, status } = req.body || {};

    if (role !== undefined && !['admin', 'user'].includes(role)) {
      return res.status(400).json({ error: 'Role must be admin or user.' });
    }
    if (status !== undefined && !['approved', 'suspended', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'Status must be approved, suspended, or pending.' });
    }

    const updatedUser = await updateDB((draft) => {
      const target = draft.users.find(u => u.id === req.params.id);
      if (!target) {
        const err = new Error('User account not found.');
        err.status = 404;
        throw err;
      }

      if (target.id === req.currentUser.id) {
        if (role && role !== 'admin') {
          const err = new Error('You cannot demote your own active admin account.');
          err.status = 400;
          throw err;
        }
        if (status && status !== 'approved') {
          const err = new Error('You cannot suspend your own active admin account.');
          err.status = 400;
          throw err;
        }
      }

      if (role) {
        target.role = role;
      }
      if (status) {
        target.status = status;
      }

      return {
        id: target.id,
        username: target.username,
        displayName: target.displayName,
        role: target.role,
        status: target.status
      };
    });

    res.json({ user: updatedUser });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin update user error:', err);
    res.status(status).json({ error: err.message || 'Failed to update user account.' });
  }
});

// DELETE /api/admin/users/:id — Delete user account while preserving all owned reviewers & Q&As
router.delete('/users/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    await updateDB((draft) => {
      const idx = draft.users.findIndex(u => u.id === req.params.id);

      if (idx === -1) {
        const err = new Error('User account not found.');
        err.status = 404;
        throw err;
      }
      if (draft.users[idx].id === req.currentUser.id) {
        const err = new Error('You cannot delete your own active admin account.');
        err.status = 400;
        throw err;
      }

      const removedId = draft.users[idx].id;
      draft.users.splice(idx, 1);

      // Reassign owned reviewers to the current admin so zero reviewers or Q&As are deleted or orphaned
      for (const reviewer of draft.reviewers) {
        if (reviewer.ownerId === removedId) {
          reviewer.ownerId = req.currentUser.id;
        }
      }

      delete draft.unlockedAccess[removedId];
      delete draft.scores[removedId];
    });

    res.json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin delete user error:', err);
    res.status(status).json({ error: err.message || 'Failed to delete user account.' });
  }
});

// GET /api/admin/backup — Export sanitized Admin Vault & reviewers backup JSON (never leaks password hashes)
router.get('/backup', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const users = Array.isArray(db.users) ? db.users : [];
  const rawReviewers = Array.isArray(db.reviewers) ? db.reviewers : [];

  const reviewers = rawReviewers.map(r => {
    const questions = Array.isArray(r.questions) ? r.questions : [];
    return {
      id: r.id,
      title: r.title,
      subject: r.subject,
      ownerId: r.ownerId,
      ownerUsername: r.ownerUsername,
      isDistributed: Boolean(r.isDistributed),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      questions
    };
  });

  const distributedCount = reviewers.filter(r => r.isDistributed).length;
  const totalQuestions = reviewers.reduce((sum, r) => sum + r.questions.length, 0);

  res.status(200).json({
    exportedAt: new Date().toISOString(),
    version: 1,
    stats: {
      userCount: users.length,
      reviewerCount: reviewers.length,
      distributedCount,
      totalQuestions
    },
    reviewers
  });
});

module.exports = router;
