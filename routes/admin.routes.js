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

      // Remove user's section memberships and stats without deleting any section or reviewer
      if (Array.isArray(draft.sectionMembers)) {
        draft.sectionMembers = draft.sectionMembers.filter(m => m.userId !== removedId);
      }
      if (draft.userStats && typeof draft.userStats === 'object') {
        delete draft.userStats[removedId];
      }
    });

    res.json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin delete user error:', err);
    res.status(status).json({ error: err.message || 'Failed to delete user account.' });
  }
});

// GET /api/admin/backup — Export sanitized Admin Vault & reviewers backup JSON (never leaks password hashes or sessions)
router.get('/backup', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const users = Array.isArray(db.users) ? db.users : [];
  const rawReviewers = Array.isArray(db.reviewers) ? db.reviewers : [];
  const rawSections = Array.isArray(db.sections) ? db.sections : [];
  const rawMembers = Array.isArray(db.sectionMembers) ? db.sectionMembers : [];
  const rawSettings = db.settings && typeof db.settings === 'object' ? db.settings : {};

  const reviewers = rawReviewers.map(r => {
    const questions = Array.isArray(r.questions) ? r.questions : [];
    return {
      id: r.id,
      title: r.title,
      subject: r.subject,
      ownerId: r.ownerId,
      ownerUsername: r.ownerUsername,
      sectionId: r.sectionId || null,
      category: r.category || 'General',
      isPinned: Boolean(r.isPinned),
      isDistributed: Boolean(r.isDistributed),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      questions
    };
  });

  const sections = rawSections.map(s => ({
    id: s.id,
    name: s.name,
    school: s.school || '',
    description: s.description || '',
    announcement: s.announcement || '',
    inviteCode: s.inviteCode,
    requireApproval: Boolean(s.requireApproval),
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt || s.createdAt
  }));

  const settings = {
    allowUserSectionCreation: rawSettings.allowUserSectionCreation !== false,
    maxSectionsPerUser:
      Number.isInteger(rawSettings.maxSectionsPerUser) &&
      rawSettings.maxSectionsPerUser >= 1 &&
      rawSettings.maxSectionsPerUser <= 50
        ? rawSettings.maxSectionsPerUser
        : 5
  };

  const distributedCount = reviewers.filter(r => r.isDistributed).length;
  const totalQuestions = reviewers.reduce((sum, r) => sum + r.questions.length, 0);

  res.status(200).json({
    exportedAt: new Date().toISOString(),
    version: 1,
    stats: {
      userCount: users.length,
      reviewerCount: reviewers.length,
      distributedCount,
      totalQuestions,
      sectionCount: sections.length,
      sectionMemberCount: rawMembers.length
    },
    settings,
    sections,
    sectionMemberCount: rawMembers.length,
    reviewers
  });
});

// GET /api/admin/settings — Read platform-wide section creation settings
router.get('/settings', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const raw = db.settings && typeof db.settings === 'object' ? db.settings : {};

  res.json({
    settings: {
      allowUserSectionCreation: raw.allowUserSectionCreation !== false,
      maxSectionsPerUser:
        Number.isInteger(raw.maxSectionsPerUser) &&
        raw.maxSectionsPerUser >= 1 &&
        raw.maxSectionsPerUser <= 50
          ? raw.maxSectionsPerUser
          : 5
    }
  });
});

// PATCH /api/admin/settings — Update platform-wide section creation settings
router.patch('/settings', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { allowUserSectionCreation, maxSectionsPerUser } = req.body || {};

    if (allowUserSectionCreation !== undefined && typeof allowUserSectionCreation !== 'boolean') {
      return res.status(400).json({ error: 'allowUserSectionCreation must be a boolean.' });
    }
    if (
      maxSectionsPerUser !== undefined &&
      (typeof maxSectionsPerUser !== 'number' ||
        !Number.isInteger(maxSectionsPerUser) ||
        maxSectionsPerUser < 1 ||
        maxSectionsPerUser > 50)
    ) {
      return res.status(400).json({ error: 'maxSectionsPerUser must be an integer between 1 and 50.' });
    }
    if (allowUserSectionCreation === undefined && maxSectionsPerUser === undefined) {
      return res.status(400).json({ error: 'Please specify at least one setting to update.' });
    }

    const settings = await updateDB((draft) => {
      if (!draft.settings || typeof draft.settings !== 'object' || Array.isArray(draft.settings)) {
        draft.settings = { allowUserSectionCreation: true, maxSectionsPerUser: 5 };
      }
      if (allowUserSectionCreation !== undefined) {
        draft.settings.allowUserSectionCreation = allowUserSectionCreation;
      }
      if (maxSectionsPerUser !== undefined) {
        draft.settings.maxSectionsPerUser = maxSectionsPerUser;
      }

      return {
        allowUserSectionCreation: draft.settings.allowUserSectionCreation !== false,
        maxSectionsPerUser:
          Number.isInteger(draft.settings.maxSectionsPerUser) &&
          draft.settings.maxSectionsPerUser >= 1 &&
          draft.settings.maxSectionsPerUser <= 50
            ? draft.settings.maxSectionsPerUser
            : 5
      };
    });

    res.json({ settings });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin update settings error:', err);
    res.status(status).json({ error: err.message || 'Failed to update platform settings.' });
  }
});

// GET /api/admin/sections — List all sections across the platform with counts and creator info
router.get('/sections', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const usersById = new Map((db.users || []).map(u => [u.id, u]));
  const members = Array.isArray(db.sectionMembers) ? db.sectionMembers : [];
  const reviewers = Array.isArray(db.reviewers) ? db.reviewers : [];

  const sections = (db.sections || []).map(s => {
    const secMembers = members.filter(m => m.sectionId === s.id);
    const memberCount = secMembers.filter(m => m.status === 'approved').length;
    const pendingMemberCount = secMembers.filter(m => m.status === 'pending').length;
    const officerCount = secMembers.filter(m => m.status === 'approved' && m.role === 'officer').length;
    const reviewerCount = reviewers.filter(r => r.sectionId === s.id).length;
    const creator = usersById.get(s.createdBy) || null;

    return {
      id: s.id,
      name: s.name,
      school: s.school || '',
      description: s.description || '',
      announcement: s.announcement || '',
      inviteCode: s.inviteCode,
      requireApproval: Boolean(s.requireApproval),
      createdBy: s.createdBy,
      creatorUsername: creator ? creator.username : null,
      creatorDisplayName: creator ? (creator.displayName || creator.username) : null,
      memberCount,
      pendingMemberCount,
      officerCount,
      reviewerCount,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt || s.createdAt
    };
  });

  res.json({ sections });
});

module.exports = router;
