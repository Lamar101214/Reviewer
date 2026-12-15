const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, saveDB } = require('../storage/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Helper: Determine if currentUser has unlocked/owns a reviewer
function canAccessReviewerContent(db, user, reviewer) {
  if (user.role === 'admin') return true;
  if (reviewer.ownerId === user.id) return true;
  if (!reviewer.isDistributed) return false;
  const userUnlocks = db.unlockedAccess[user.id] || {};
  return Boolean(userUnlocks[reviewer.id]);
}

// Helper: Sanitize reviewer object for list view (NEVER leak questions or password hash if locked!)
function formatReviewerSummary(db, user, reviewer) {
  const unlocked = canAccessReviewerContent(db, user, reviewer);
  const userScores = db.scores[user.id] || {};
  return {
    id: reviewer.id,
    title: reviewer.title,
    subject: reviewer.subject,
    ownerId: reviewer.ownerId,
    ownerUsername: reviewer.ownerUsername,
    isDistributed: Boolean(reviewer.isDistributed),
    isUnlocked: unlocked,
    questionCount: Array.isArray(reviewer.questions) ? reviewer.questions.length : 0,
    bestScore: userScores[reviewer.id] || null,
    createdAt: reviewer.createdAt,
    updatedAt: reviewer.updatedAt
  };
}

// GET /api/reviewers — List user's personal reviewers & Admin Distributed Vault metadata
router.get('/', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;

  const myReviewers = db.reviewers
    .filter(r => r.ownerId === user.id)
    .map(r => formatReviewerSummary(db, user, r));

  const distributedReviewers = db.reviewers
    .filter(r => r.isDistributed === true)
    .map(r => formatReviewerSummary(db, user, r));

  res.json({ myReviewers, distributedReviewers });
});

// GET /api/reviewers/:id — Fetch full questions ONLY if owner, admin, or server-side unlocked
router.get('/:id', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;
  const reviewer = db.reviewers.find(r => r.id === req.params.id);

  if (!reviewer) {
    return res.status(404).json({ error: 'Reviewer not found.' });
  }

  if (!canAccessReviewerContent(db, user, reviewer)) {
    return res.status(403).json({
      error: 'REVIEWER_LOCKED',
      message: 'This distributed reviewer is password-locked. Enter the admin password to unlock.'
    });
  }

  const userScores = db.scores[user.id] || {};
  res.json({
    reviewer: {
      id: reviewer.id,
      title: reviewer.title,
      subject: reviewer.subject,
      ownerId: reviewer.ownerId,
      ownerUsername: reviewer.ownerUsername,
      isDistributed: Boolean(reviewer.isDistributed),
      isUnlocked: true,
      questions: reviewer.questions,
      bestScore: userScores[reviewer.id] || null,
      createdAt: reviewer.createdAt
    }
  });
});

// POST /api/reviewers/:id/unlock — Verify reviewer-specific admin password and unlock for this user
router.post('/:id/unlock', requireAuth, async (req, res) => {
  try {
    const { password } = req.body || {};
    if (!password) {
      return res.status(400).json({ error: 'Please enter the reviewer password.' });
    }

    const db = loadDB();
    const user = req.currentUser;
    const reviewer = db.reviewers.find(r => r.id === req.params.id);

    if (!reviewer || !reviewer.isDistributed) {
      return res.status(404).json({ error: 'Distributed reviewer not found.' });
    }

    if (!reviewer.distributionPasswordHash || !bcrypt.compareSync(password, reviewer.distributionPasswordHash)) {
      return res.status(401).json({ error: 'Incorrect password for this distributed reviewer.' });
    }

    if (!db.unlockedAccess[user.id]) {
      db.unlockedAccess[user.id] = {};
    }
    db.unlockedAccess[user.id][reviewer.id] = new Date().toISOString();
    await saveDB(db);

    res.json({ ok: true, message: 'Reviewer unlocked!' });
  } catch (err) {
    console.error('Unlock reviewer error:', err);
    res.status(500).json({ error: err.message || 'Failed to unlock reviewer.' });
  }
});

// POST /api/reviewers — Create new reviewer (Manual or AI); Admin can optionally distribute with password
router.post('/', requireAuth, async (req, res) => {
  try {
    const { title, subject, questions, isDistributed, distributionPassword } = req.body || {};
    const user = req.currentUser;

    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Reviewer title is required.' });
    }
    if (!Array.isArray(questions) || questions.length === 0) {
      return res.status(400).json({ error: 'At least one valid question is required.' });
    }

    // Validate & sanitize questions
    const cleanQuestions = questions.map((q, idx) => ({
      number: Number(q.number) || idx + 1,
      question: String(q.question || '').trim(),
      options: {
        A: String(q.options?.A || '').trim(),
        B: String(q.options?.B || '').trim(),
        C: String(q.options?.C || '').trim(),
        D: String(q.options?.D || '').trim()
      },
      answer: ['A', 'B', 'C', 'D'].includes(String(q.answer).toUpperCase())
        ? String(q.answer).toUpperCase()
        : 'A'
    }));

    let allowDistribute = false;
    let passwordHash = null;

    if (user.role === 'admin' && Boolean(isDistributed)) {
      const cleanPass = String(distributionPassword || '').trim();
      if (cleanPass.length < 4) {
        return res.status(400).json({
          error: 'A distribution password of at least 4 characters is required when distributing to users.'
        });
      }
      allowDistribute = true;
      passwordHash = bcrypt.hashSync(cleanPass, 10);
    }

    const db = loadDB();
    const now = new Date().toISOString();
    const newReviewer = {
      id: 'rev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      title: String(title).trim(),
      subject: String(subject || 'General').trim(),
      ownerId: user.id,
      ownerUsername: user.displayName || user.username,
      isDistributed: allowDistribute,
      distributionPasswordHash: passwordHash,
      createdAt: now,
      updatedAt: now,
      questions: cleanQuestions
    };

    db.reviewers.unshift(newReviewer);
    await saveDB(db);

    res.status(201).json({
      reviewer: formatReviewerSummary(db, user, newReviewer)
    });
  } catch (err) {
    console.error('Create reviewer error:', err);
    res.status(500).json({ error: err.message || 'Failed to save reviewer.' });
  }
});

// PATCH /api/reviewers/:id/distribute — Admin: Distribute, update password, or revoke distribution
router.patch('/:id/distribute', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { isDistributed, distributionPassword, resetUnlocks } = req.body || {};
    const db = loadDB();
    const reviewer = db.reviewers.find(r => r.id === req.params.id);

    if (!reviewer) {
      return res.status(404).json({ error: 'Reviewer not found.' });
    }

    if (Boolean(isDistributed)) {
      const cleanPass = String(distributionPassword || '').trim();
      if (!cleanPass && !reviewer.distributionPasswordHash) {
        return res.status(400).json({ error: 'Please set a password (min 4 chars) to distribute this reviewer.' });
      }
      if (cleanPass) {
        if (cleanPass.length < 4) {
          return res.status(400).json({ error: 'Distribution password must be at least 4 characters.' });
        }
        reviewer.distributionPasswordHash = bcrypt.hashSync(cleanPass, 10);
        // If password changed or resetUnlocks requested, revoke previous user unlocks
        if (resetUnlocks !== false) {
          for (const uid of Object.keys(db.unlockedAccess)) {
            delete db.unlockedAccess[uid][reviewer.id];
          }
        }
      }
      reviewer.isDistributed = true;
    } else {
      reviewer.isDistributed = false;
    }

    reviewer.updatedAt = new Date().toISOString();
    await saveDB(db);

    res.json({
      reviewer: formatReviewerSummary(db, req.currentUser, reviewer)
    });
  } catch (err) {
    console.error('Distribute reviewer error:', err);
    res.status(500).json({ error: err.message || 'Failed to update reviewer distribution.' });
  }
});

// DELETE /api/reviewers/:id — Owner or Admin can delete
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const db = loadDB();
    const idx = db.reviewers.findIndex(r => r.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Reviewer not found.' });
    }

    const target = db.reviewers[idx];
    if (target.ownerId !== req.currentUser.id && req.currentUser.role !== 'admin') {
      return res.status(403).json({ error: 'Permission denied.' });
    }

    db.reviewers.splice(idx, 1);
    for (const uid of Object.keys(db.unlockedAccess)) {
      delete db.unlockedAccess[uid][target.id];
    }
    await saveDB(db);

    res.json({ ok: true });
  } catch (err) {
    console.error('Delete reviewer error:', err);
    res.status(500).json({ error: err.message || 'Failed to delete reviewer.' });
  }
});

// POST /api/reviewers/:id/score — Save best quiz attempt score
router.post('/:id/score', requireAuth, async (req, res) => {
  try {
    const { score, total } = req.body || {};
    const db = loadDB();
    const user = req.currentUser;
    const reviewer = db.reviewers.find(r => r.id === req.params.id);

    if (!reviewer || !canAccessReviewerContent(db, user, reviewer)) {
      return res.status(403).json({ error: 'Access denied.' });
    }

    if (!db.scores[user.id]) db.scores[user.id] = {};
    const pct = total > 0 ? Math.round((score / total) * 100) : 0;
    const prev = db.scores[user.id][reviewer.id];

    if (!prev || pct >= prev.pct) {
      db.scores[user.id][reviewer.id] = {
        score: Number(score),
        total: Number(total),
        pct,
        updatedAt: new Date().toISOString()
      };
      await saveDB(db);
    }

    res.json({ bestScore: db.scores[user.id][reviewer.id] });
  } catch (err) {
    console.error('Save score error:', err);
    res.status(500).json({ error: err.message || 'Failed to save score.' });
  }
});

module.exports = router;