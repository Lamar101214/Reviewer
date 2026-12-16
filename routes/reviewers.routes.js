const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, updateDB } = require('../storage/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const unlockLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many unlock attempts for this reviewer. Please try again later.',
  keyGenerator: (req) =>
    `${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}:${req.currentUser ? req.currentUser.id : 'anon'}:${req.params.id || ''}`
});

function toTrimmedString(val) {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).trim();
  return '';
}

// Helper: Validate & sanitize reviewer title, subject, and questions (shared by POST and PUT)
function validateReviewerContent({ title, subject, questions }) {
  const cleanTitle = toTrimmedString(title);
  const cleanSubject = toTrimmedString(subject) || 'General';

  if (!cleanTitle) {
    return { error: 'Reviewer title is required.' };
  }
  if (cleanTitle.length > 200) {
    return { error: 'Reviewer title must be 200 characters or fewer.' };
  }
  if (cleanSubject.length > 120) {
    return { error: 'Reviewer subject must be 120 characters or fewer.' };
  }
  if (!Array.isArray(questions) || questions.length === 0) {
    return { error: 'At least one valid question is required.' };
  }
  if (questions.length > 1000) {
    return { error: 'A reviewer cannot exceed 1000 questions.' };
  }

  // Validate & sanitize every question strictly
  const cleanQuestions = [];
  for (let idx = 0; idx < questions.length; idx++) {
    const q = questions[idx];
    const fallbackNum = idx + 1;
    if (!q || typeof q !== 'object') {
      return { error: `Question #${fallbackNum} is invalid.` };
    }

    const parsedNum = Number(q.number);
    const displayNum = Number.isInteger(parsedNum) && parsedNum > 0 ? parsedNum : fallbackNum;

    const questionText = toTrimmedString(q.question);
    if (!questionText) {
      return { error: `Question #${displayNum} is missing question text.` };
    }

    const opts = q.options && typeof q.options === 'object' ? q.options : {};
    const optA = toTrimmedString(opts.A);
    const optB = toTrimmedString(opts.B);
    const optC = toTrimmedString(opts.C);
    const optD = toTrimmedString(opts.D);

    const missingOpts = [];
    if (!optA) missingOpts.push('A');
    if (!optB) missingOpts.push('B');
    if (!optC) missingOpts.push('C');
    if (!optD) missingOpts.push('D');

    if (missingOpts.length > 0) {
      return {
        error: `Question #${displayNum} is missing option(s): ${missingOpts.join(', ')}.`
      };
    }

    const answer = typeof q.answer === 'string' ? q.answer.trim().toUpperCase() : '';
    if (!['A', 'B', 'C', 'D'].includes(answer)) {
      return {
        error: `Question #${displayNum} has an invalid answer. Answer must be A, B, C, or D.`
      };
    }

    cleanQuestions.push({
      number: displayNum,
      question: questionText,
      options: { A: optA, B: optB, C: optC, D: optD },
      answer
    });
  }

  return {
    title: cleanTitle,
    subject: cleanSubject,
    questions: cleanQuestions
  };
}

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
router.post('/:id/unlock', requireAuth, unlockLimiter, async (req, res) => {
  try {
    const { password } = req.body || {};
    if (typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Please enter the reviewer password.' });
    }

    const db = loadDB();
    const user = req.currentUser;
    const reviewer = db.reviewers.find(r => r.id === req.params.id);

    if (!reviewer || !reviewer.isDistributed) {
      return res.status(404).json({ error: 'Distributed reviewer not found.' });
    }

    const checkedHash = reviewer.distributionPasswordHash;
    const passwordMatches =
      Boolean(checkedHash) && (await bcrypt.compare(password, checkedHash));
    if (!passwordMatches) {
      return res.status(401).json({ error: 'Incorrect password for this distributed reviewer.' });
    }

    await updateDB((draft) => {
      const target = draft.reviewers.find(r => r.id === req.params.id);
      if (!target || !target.isDistributed) {
        const err = new Error('Distributed reviewer not found.');
        err.status = 404;
        throw err;
      }
      if (target.distributionPasswordHash !== checkedHash) {
        const err = new Error('Reviewer password was recently updated. Please try again.');
        err.status = 401;
        throw err;
      }

      if (!draft.unlockedAccess[user.id] || typeof draft.unlockedAccess[user.id] !== 'object') {
        draft.unlockedAccess[user.id] = {};
      }
      draft.unlockedAccess[user.id][target.id] = new Date().toISOString();
    });

    res.json({ ok: true, message: 'Reviewer unlocked!' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Unlock reviewer error:', err);
    res.status(status).json({ error: err.message || 'Failed to unlock reviewer.' });
  }
});

// POST /api/reviewers — Create new reviewer (Manual or AI); Admin can optionally distribute with password
router.post('/', requireAuth, async (req, res) => {
  try {
    const { title, subject, questions, isDistributed, distributionPassword } = req.body || {};
    const user = req.currentUser;

    const validated = validateReviewerContent({ title, subject, questions });
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }
    const { title: cleanTitle, subject: cleanSubject, questions: cleanQuestions } = validated;

    let allowDistribute = false;
    let passwordHash = null;

    if (user.role === 'admin' && Boolean(isDistributed)) {
      const cleanPass = typeof distributionPassword === 'string' ? distributionPassword.trim() : '';
      if (cleanPass.length < 4 || Buffer.byteLength(cleanPass, 'utf8') > 72) {
        return res.status(400).json({
          error: 'A distribution password of 4–72 characters is required when distributing to users.'
        });
      }
      allowDistribute = true;
      passwordHash = await bcrypt.hash(cleanPass, 10);
    }

    const now = new Date().toISOString();
    const newReviewer = {
      id: 'rev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      title: cleanTitle,
      subject: cleanSubject,
      ownerId: user.id,
      ownerUsername: user.displayName || user.username,
      isDistributed: allowDistribute,
      distributionPasswordHash: passwordHash,
      createdAt: now,
      updatedAt: now,
      questions: cleanQuestions
    };

    const summary = await updateDB((draft) => {
      draft.reviewers.unshift(newReviewer);
      return formatReviewerSummary(draft, user, newReviewer);
    });

    res.status(201).json({ reviewer: summary });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Create reviewer error:', err);
    res.status(status).json({ error: err.message || 'Failed to save reviewer.' });
  }
});

// PUT /api/reviewers/:id — Owner or Admin edits reviewer title, subject, and questions in place
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const user = req.currentUser;
    const currentDb = loadDB();
    const existing = currentDb.reviewers.find(r => r.id === req.params.id);

    if (!existing) {
      return res.status(404).json({ error: 'Reviewer not found.' });
    }
    if (existing.ownerId !== user.id && user.role !== 'admin') {
      return res.status(403).json({ error: 'Permission denied.' });
    }

    const { title, subject, questions } = req.body || {};
    const validated = validateReviewerContent({ title, subject, questions });
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }

    const summary = await updateDB((draft) => {
      const reviewer = draft.reviewers.find(r => r.id === req.params.id);
      if (!reviewer) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }
      if (reviewer.ownerId !== user.id && user.role !== 'admin') {
        const err = new Error('Permission denied.');
        err.status = 403;
        throw err;
      }

      // Update ONLY title, subject, questions, and updatedAt; preserve all metadata, password hash, and unlocks
      reviewer.title = validated.title;
      reviewer.subject = validated.subject;
      reviewer.questions = validated.questions;
      reviewer.updatedAt = new Date().toISOString();

      return formatReviewerSummary(draft, user, reviewer);
    });

    res.status(200).json({ reviewer: summary });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Update reviewer error:', err);
    res.status(status).json({ error: err.message || 'Failed to update reviewer.' });
  }
});

// PATCH /api/reviewers/:id/distribute — Admin: Distribute, update password, or revoke distribution
router.patch('/:id/distribute', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { isDistributed, distributionPassword, resetUnlocks } = req.body || {};
    const shouldDistribute = Boolean(isDistributed);
    const cleanPass = typeof distributionPassword === 'string' ? distributionPassword.trim() : '';

    let newPasswordHash = null;
    if (shouldDistribute && cleanPass) {
      if (cleanPass.length < 4 || Buffer.byteLength(cleanPass, 'utf8') > 72) {
        return res.status(400).json({ error: 'Distribution password must be 4–72 characters.' });
      }
      newPasswordHash = await bcrypt.hash(cleanPass, 10);
    }

    const summary = await updateDB((draft) => {
      const reviewer = draft.reviewers.find(r => r.id === req.params.id);

      if (!reviewer) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }

      if (shouldDistribute) {
        if (!newPasswordHash && !reviewer.distributionPasswordHash) {
          const err = new Error('Please set a password (min 4 chars) to distribute this reviewer.');
          err.status = 400;
          throw err;
        }
        if (newPasswordHash) {
          reviewer.distributionPasswordHash = newPasswordHash;
          // If password changed or resetUnlocks requested, revoke previous user unlocks
          if (resetUnlocks !== false) {
            for (const uid of Object.keys(draft.unlockedAccess)) {
              if (draft.unlockedAccess[uid] && typeof draft.unlockedAccess[uid] === 'object') {
                delete draft.unlockedAccess[uid][reviewer.id];
              }
            }
          }
        }
        reviewer.isDistributed = true;
      } else {
        reviewer.isDistributed = false;
      }

      reviewer.updatedAt = new Date().toISOString();
      return formatReviewerSummary(draft, req.currentUser, reviewer);
    });

    res.json({ reviewer: summary });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Distribute reviewer error:', err);
    res.status(status).json({ error: err.message || 'Failed to update reviewer distribution.' });
  }
});

// DELETE /api/reviewers/:id — Owner or Admin can delete
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    await updateDB((draft) => {
      const idx = draft.reviewers.findIndex(r => r.id === req.params.id);
      if (idx === -1) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }

      const target = draft.reviewers[idx];
      if (target.ownerId !== req.currentUser.id && req.currentUser.role !== 'admin') {
        const err = new Error('Permission denied.');
        err.status = 403;
        throw err;
      }

      draft.reviewers.splice(idx, 1);
      for (const uid of Object.keys(draft.unlockedAccess)) {
        if (draft.unlockedAccess[uid] && typeof draft.unlockedAccess[uid] === 'object') {
          delete draft.unlockedAccess[uid][target.id];
        }
      }
      for (const uid of Object.keys(draft.scores)) {
        if (draft.scores[uid] && typeof draft.scores[uid] === 'object') {
          delete draft.scores[uid][target.id];
        }
      }
    });

    res.json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Delete reviewer error:', err);
    res.status(status).json({ error: err.message || 'Failed to delete reviewer.' });
  }
});

// POST /api/reviewers/:id/score — Save best quiz attempt score
router.post('/:id/score', requireAuth, async (req, res) => {
  try {
    const { score, total } = req.body || {};
    const user = req.currentUser;

    const bestScore = await updateDB((draft, { skipSave }) => {
      const reviewer = draft.reviewers.find(r => r.id === req.params.id);

      if (!reviewer || !canAccessReviewerContent(draft, user, reviewer)) {
        const err = new Error('Access denied.');
        err.status = 403;
        throw err;
      }

      const expectedTotal = Array.isArray(reviewer.questions) ? reviewer.questions.length : 0;
      if (
        typeof score !== 'number' ||
        typeof total !== 'number' ||
        !Number.isFinite(score) ||
        !Number.isFinite(total) ||
        !Number.isInteger(score) ||
        !Number.isInteger(total) ||
        total !== expectedTotal ||
        score < 0 ||
        score > total
      ) {
        const err = new Error(
          `Invalid score payload. Score must be an integer between 0 and ${expectedTotal}, and total must equal ${expectedTotal}.`
        );
        err.status = 400;
        throw err;
      }

      if (!draft.scores[user.id] || typeof draft.scores[user.id] !== 'object') {
        draft.scores[user.id] = {};
      }

      const pct = total > 0 ? Math.round((score / total) * 100) : 0;
      const prev = draft.scores[user.id][reviewer.id];

      if (!prev || pct >= prev.pct) {
        const nextScore = {
          score,
          total,
          pct,
          updatedAt: new Date().toISOString()
        };
        draft.scores[user.id][reviewer.id] = nextScore;
        return nextScore;
      }

      skipSave();
      return prev;
    });

    res.json({ bestScore });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Save score error:', err);
    res.status(status).json({ error: err.message || 'Failed to save score.' });
  }
});

module.exports = router;
