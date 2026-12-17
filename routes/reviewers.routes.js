const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, updateDB } = require('../storage/db');
const {
  requireAuth,
  requireAdmin,
  isSectionMember,
  isSectionOfficer,
  getUserSectionIds
} = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const CATEGORIES = ['General', 'Prelim', 'Midterm', 'Finals', 'Quiz', 'Practice'];
const ALLOWED_ATTEMPT_MODES = ['study', 'exam', 'sprint', 'missed', 'flagged', 'weakest'];

const unlockLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many unlock attempts for this reviewer. Please try again later.',
  keyGenerator: (req) =>
    `${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}:${req.currentUser ? req.currentUser.id : 'anon'}:${req.params.id || ''}`
});

const attemptsLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: 'Too many study attempt submissions. Please try again later.',
  keyGenerator: (req) =>
    req.currentUser
      ? `user:${req.currentUser.id}`
      : `ip:${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}`
});

function toTrimmedString(val) {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).trim();
  return '';
}

function resolveCategory(rawCategory) {
  if (rawCategory === undefined || rawCategory === null) {
    return { value: 'General' };
  }
  if (typeof rawCategory !== 'string') {
    return { error: `Invalid category. Allowed categories: ${CATEGORIES.join(', ')}.` };
  }
  const trimmed = rawCategory.trim();
  if (!trimmed) {
    return { value: 'General' };
  }
  const match = CATEGORIES.find(c => c.toLowerCase() === trimmed.toLowerCase());
  if (!match) {
    return { error: `Invalid category. Allowed categories: ${CATEGORIES.join(', ')}.` };
  }
  return { value: match };
}

function getUtcDateString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function getYesterdayUtcDateString(date = new Date()) {
  const prev = new Date(date.getTime() - 24 * 60 * 60 * 1000);
  return prev.toISOString().slice(0, 10);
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

// Helper: Determine if currentUser has unlocked/owns/has section access to a reviewer
function canAccessReviewerContent(db, user, reviewer) {
  if (!user || !reviewer) return false;
  if (user.role === 'admin') return true;
  if (reviewer.ownerId === user.id) return true;

  if (reviewer.sectionId) {
    if (!isSectionMember(db, user, reviewer.sectionId)) return false;
    if (isSectionOfficer(db, user, reviewer.sectionId)) return true;
    if (reviewer.distributionPasswordHash) {
      const userUnlocks = (db.unlockedAccess && db.unlockedAccess[user.id]) || {};
      return Boolean(userUnlocks[reviewer.id]);
    }
    return true;
  }

  if (!reviewer.isDistributed) return false;
  const userUnlocks = (db.unlockedAccess && db.unlockedAccess[user.id]) || {};
  return Boolean(userUnlocks[reviewer.id]);
}

function canEditReviewer(db, user, reviewer) {
  if (!user || !reviewer) return false;
  if (user.role === 'admin') return true;
  if (reviewer.ownerId === user.id) return true;
  if (reviewer.sectionId && isSectionOfficer(db, user, reviewer.sectionId)) return true;
  return false;
}

function sortReviewersPinnedFirst(a, b) {
  const pinDiff = (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
  if (pinDiff !== 0) return pinDiff;
  const timeA = Date.parse(a.updatedAt || a.createdAt || '') || 0;
  const timeB = Date.parse(b.updatedAt || b.createdAt || '') || 0;
  return timeB - timeA;
}

function buildSummaryContext(db, user) {
  const sectionsById = new Map();
  for (const s of db.sections || []) {
    if (s && s.id) sectionsById.set(s.id, s.name || null);
  }

  const attemptsByReviewer = new Map();
  for (const a of db.studyAttempts || []) {
    if (!a || a.userId !== user.id || !a.reviewerId) continue;
    const entry = attemptsByReviewer.get(a.reviewerId) || { count: 0, latestAt: null };
    entry.count += 1;
    if (a.createdAt && (!entry.latestAt || Date.parse(a.createdAt) > Date.parse(entry.latestAt))) {
      entry.latestAt = a.createdAt;
    }
    attemptsByReviewer.set(a.reviewerId, entry);
  }

  return { sectionsById, attemptsByReviewer };
}

// Helper: Sanitize reviewer object for list view (NEVER leak questions or password hash!)
function formatReviewerSummary(db, user, reviewer, ctx = null) {
  const unlocked = canAccessReviewerContent(db, user, reviewer);
  const userScores = (db.scores && db.scores[user.id]) || {};
  const bestScore = userScores[reviewer.id] || null;

  const sectionId = reviewer.sectionId || null;
  let sectionName = null;
  if (sectionId) {
    if (ctx && ctx.sectionsById) {
      sectionName = ctx.sectionsById.get(sectionId) || null;
    } else {
      const sec = (db.sections || []).find(s => s.id === sectionId);
      sectionName = sec ? sec.name : null;
    }
  }

  let attemptCount = 0;
  let latestAttemptAt = null;
  if (ctx && ctx.attemptsByReviewer) {
    const info = ctx.attemptsByReviewer.get(reviewer.id);
    if (info) {
      attemptCount = info.count;
      latestAttemptAt = info.latestAt;
    }
  } else {
    for (const a of db.studyAttempts || []) {
      if (a && a.userId === user.id && a.reviewerId === reviewer.id) {
        attemptCount += 1;
        if (a.createdAt && (!latestAttemptAt || Date.parse(a.createdAt) > Date.parse(latestAttemptAt))) {
          latestAttemptAt = a.createdAt;
        }
      }
    }
  }

  let lastAttemptedAt = latestAttemptAt || (bestScore && bestScore.updatedAt) || null;
  if (latestAttemptAt && bestScore && bestScore.updatedAt) {
    lastAttemptedAt =
      Date.parse(bestScore.updatedAt) > Date.parse(latestAttemptAt)
        ? bestScore.updatedAt
        : latestAttemptAt;
  }

  return {
    id: reviewer.id,
    title: reviewer.title,
    subject: reviewer.subject,
    ownerId: reviewer.ownerId,
    ownerUsername: reviewer.ownerUsername,
    isDistributed: Boolean(reviewer.isDistributed),
    isUnlocked: unlocked,
    questionCount: Array.isArray(reviewer.questions) ? reviewer.questions.length : 0,
    bestScore,
    createdAt: reviewer.createdAt,
    updatedAt: reviewer.updatedAt,
    sectionId,
    sectionName,
    category: reviewer.category || 'General',
    isPinned: Boolean(reviewer.isPinned),
    hasPasswordLock: Boolean(reviewer.distributionPasswordHash),
    canEdit: canEditReviewer(db, user, reviewer),
    attemptCount,
    lastAttemptedAt
  };
}

// GET /api/reviewers — List personal, distributed, and section reviewers with optional filters & pagination
router.get('/', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;
  const userSectionIds = new Set(getUserSectionIds(db, user));
  const ctx = buildSummaryContext(db, user);

  const rawMy = db.reviewers.filter(r => r.ownerId === user.id);
  const rawDistributed = db.reviewers.filter(
    r =>
      r.isDistributed === true &&
      (!r.sectionId || user.role === 'admin' || userSectionIds.has(r.sectionId))
  );
  const rawSection = db.reviewers
    .filter(r => Boolean(r.sectionId) && userSectionIds.has(r.sectionId))
    .sort(sortReviewersPinnedFirst);

  // Deduplicated sorted subjects across all visible reviewers
  const subjectMap = new Map();
  const collectSubjects = (list) => {
    for (const r of list) {
      const subj = toTrimmedString(r.subject);
      if (subj) {
        const key = subj.toLowerCase();
        if (!subjectMap.has(key)) subjectMap.set(key, subj);
      }
    }
  };
  collectSubjects(rawMy);
  collectSubjects(rawDistributed);
  collectSubjects(rawSection);
  const subjects = Array.from(subjectMap.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );

  const sectionIdFilter = toTrimmedString(req.query.sectionId);
  const subjectFilter = toTrimmedString(req.query.subject);
  const categoryFilter = toTrimmedString(req.query.category);
  const qFilter = toTrimmedString(req.query.q).toLowerCase();

  const matchesCommonFilters = (r) => {
    if (subjectFilter && subjectFilter.toLowerCase() !== 'all') {
      if (toTrimmedString(r.subject).toLowerCase() !== subjectFilter.toLowerCase()) {
        return false;
      }
    }
    if (categoryFilter && categoryFilter.toLowerCase() !== 'all') {
      if ((r.category || 'General').toLowerCase() !== categoryFilter.toLowerCase()) {
        return false;
      }
    }
    if (qFilter) {
      const secName = r.sectionId ? (ctx.sectionsById.get(r.sectionId) || '') : '';
      const haystack = `${r.title || ''} ${r.subject || ''} ${r.ownerUsername || ''} ${r.category || 'General'} ${secName}`.toLowerCase();
      if (!haystack.includes(qFilter)) {
        return false;
      }
    }
    return true;
  };

  const hasSectionFilter = Boolean(sectionIdFilter && sectionIdFilter.toLowerCase() !== 'all');
  const isPersonalOnlyFilter =
    hasSectionFilter && (sectionIdFilter.toLowerCase() === 'personal' || sectionIdFilter.toLowerCase() === 'none');

  const myReviewers = rawMy
    .filter(r => {
      if (isPersonalOnlyFilter && r.sectionId) return false;
      return matchesCommonFilters(r);
    })
    .map(r => formatReviewerSummary(db, user, r, ctx));

  const distributedReviewers = rawDistributed
    .filter(r => {
      if (hasSectionFilter && !isPersonalOnlyFilter && r.sectionId !== sectionIdFilter) {
        return false;
      }
      if (isPersonalOnlyFilter && r.sectionId) return false;
      return matchesCommonFilters(r);
    })
    .map(r => formatReviewerSummary(db, user, r, ctx));

  const filteredSection = rawSection
    .filter(r => {
      if (isPersonalOnlyFilter) return false;
      if (hasSectionFilter && r.sectionId !== sectionIdFilter) return false;
      return matchesCommonFilters(r);
    })
    .map(r => formatReviewerSummary(db, user, r, ctx));

  const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
  let sectionReviewers = filteredSection;
  let pagination = null;

  if (hasPagination) {
    const rawPage = Number.parseInt(req.query.page, 10);
    const rawLimit = Number.parseInt(req.query.limit, 10);
    const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 20;
    const total = filteredSection.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    sectionReviewers = filteredSection.slice(start, start + limit);
    pagination = { page, limit, total, totalPages };
  }

  const payload = {
    myReviewers,
    distributedReviewers,
    sectionReviewers,
    subjects
  };
  if (pagination) {
    payload.pagination = pagination;
  }

  res.json(payload);
});

// GET /api/reviewers/:id/weakest — Return user's most-missed original question indices (up to 30)
router.get('/:id/weakest', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;
  const reviewer = db.reviewers.find(r => r.id === req.params.id);

  if (!reviewer) {
    return res.status(404).json({ error: 'Reviewer not found.' });
  }
  if (!canAccessReviewerContent(db, user, reviewer)) {
    return res.status(403).json({ error: 'Access denied to this reviewer.' });
  }

  const totalQuestions = Array.isArray(reviewer.questions) ? reviewer.questions.length : 0;
  const weakMap =
    (db.userStats &&
      db.userStats[user.id] &&
      db.userStats[user.id].weakQuestions &&
      db.userStats[user.id].weakQuestions[reviewer.id]) ||
    {};

  const entries = [];
  for (const [key, count] of Object.entries(weakMap)) {
    const idx = Number(key);
    const misses = Number(count);
    if (Number.isInteger(idx) && idx >= 0 && idx < totalQuestions && Number.isFinite(misses) && misses > 0) {
      entries.push({ idx, misses });
    }
  }

  entries.sort((a, b) => (b.misses - a.misses) || (a.idx - b.idx));
  const weakOrigIndices = entries.slice(0, 30).map(e => e.idx);

  res.json({ weakOrigIndices });
});

// GET /api/reviewers/:id — Fetch full questions ONLY if owner, admin, approved section member, or unlocked
router.get('/:id', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;
  const reviewer = db.reviewers.find(r => r.id === req.params.id);

  if (!reviewer) {
    return res.status(404).json({ error: 'Reviewer not found.' });
  }

  if (!canAccessReviewerContent(db, user, reviewer)) {
    if (reviewer.sectionId && !isSectionMember(db, user, reviewer.sectionId)) {
      return res.status(403).json({
        error: 'SECTION_ACCESS_REQUIRED',
        message: 'You must be an approved member of this section to access this reviewer.'
      });
    }
    return res.status(403).json({
      error: 'REVIEWER_LOCKED',
      message: 'This distributed reviewer is password-locked. Enter the admin password to unlock.'
    });
  }

  const userScores = (db.scores && db.scores[user.id]) || {};
  const sectionId = reviewer.sectionId || null;
  const section = sectionId ? (db.sections || []).find(s => s.id === sectionId) : null;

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
      createdAt: reviewer.createdAt,
      updatedAt: reviewer.updatedAt,
      sectionId,
      sectionName: section ? section.name : null,
      category: reviewer.category || 'General',
      isPinned: Boolean(reviewer.isPinned),
      hasPasswordLock: Boolean(reviewer.distributionPasswordHash),
      canEdit: canEditReviewer(db, user, reviewer)
    }
  });
});

// POST /api/reviewers/:id/unlock — Verify reviewer-specific password (global or section-locked) and unlock
router.post('/:id/unlock', requireAuth, unlockLimiter, async (req, res) => {
  try {
    const { password } = req.body || {};
    if (typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Please enter the reviewer password.' });
    }

    const db = loadDB();
    const user = req.currentUser;
    const reviewer = db.reviewers.find(r => r.id === req.params.id);

    if (!reviewer) {
      return res.status(404).json({ error: 'Distributed reviewer not found.' });
    }

    if (reviewer.sectionId) {
      if (!isSectionMember(db, user, reviewer.sectionId)) {
        return res.status(403).json({
          error: 'You must be an approved member of this section to unlock this reviewer.'
        });
      }
      if (!reviewer.distributionPasswordHash) {
        return res.status(400).json({
          error: 'This section reviewer does not require a password to unlock.'
        });
      }
    } else if (!reviewer.isDistributed) {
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
      if (!target) {
        const err = new Error('Distributed reviewer not found.');
        err.status = 404;
        throw err;
      }
      if (target.sectionId) {
        if (!isSectionMember(draft, user, target.sectionId)) {
          const err = new Error('You must be an approved member of this section to unlock this reviewer.');
          err.status = 403;
          throw err;
        }
      } else if (!target.isDistributed) {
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

// POST /api/reviewers — Create new reviewer (Personal, Section, or Legacy Admin Distributed)
router.post('/', requireAuth, async (req, res) => {
  try {
    const {
      title,
      subject,
      questions,
      isDistributed,
      distributionPassword,
      sectionId,
      category,
      isPinned
    } = req.body || {};
    const user = req.currentUser;

    const validated = validateReviewerContent({ title, subject, questions });
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }
    const { title: cleanTitle, subject: cleanSubject, questions: cleanQuestions } = validated;

    const resolvedCat = resolveCategory(category);
    if (resolvedCat.error) {
      return res.status(400).json({ error: resolvedCat.error });
    }
    const cleanCategory = resolvedCat.value;

    const cleanSectionId =
      sectionId === undefined || sectionId === null || sectionId === ''
        ? null
        : toTrimmedString(sectionId) || null;

    let allowDistribute = false;
    let passwordHash = null;
    let pinned = false;

    if (cleanSectionId) {
      const currentDb = loadDB();
      const targetSection = (currentDb.sections || []).find(s => s.id === cleanSectionId);
      if (!targetSection) {
        return res.status(404).json({ error: 'Section not found.' });
      }
      if (!isSectionOfficer(currentDb, user, cleanSectionId)) {
        return res.status(403).json({
          error: 'Forbidden: Only Section Officers or Platform Admins can create reviewers in this section.'
        });
      }

      const cleanPass = typeof distributionPassword === 'string' ? distributionPassword.trim() : '';
      if (cleanPass) {
        if (cleanPass.length < 4 || Buffer.byteLength(cleanPass, 'utf8') > 72) {
          return res.status(400).json({
            error: 'Distribution password must be 4–72 characters.'
          });
        }
        passwordHash = await bcrypt.hash(cleanPass, 10);
      }
      allowDistribute = Boolean(isDistributed || passwordHash);
      pinned = Boolean(isPinned);
    } else if (user.role === 'admin') {
      if (Boolean(isDistributed)) {
        const cleanPass = typeof distributionPassword === 'string' ? distributionPassword.trim() : '';
        if (cleanPass.length < 4 || Buffer.byteLength(cleanPass, 'utf8') > 72) {
          return res.status(400).json({
            error: 'A distribution password of 4–72 characters is required when distributing to users.'
          });
        }
        allowDistribute = true;
        passwordHash = await bcrypt.hash(cleanPass, 10);
      }
      pinned = Boolean(isPinned);
    }

    const now = new Date().toISOString();
    const newReviewer = {
      id: 'rev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      title: cleanTitle,
      subject: cleanSubject,
      category: cleanCategory,
      sectionId: cleanSectionId,
      isPinned: pinned,
      ownerId: user.id,
      ownerUsername: user.displayName || user.username,
      isDistributed: allowDistribute,
      distributionPasswordHash: passwordHash,
      createdAt: now,
      updatedAt: now,
      questions: cleanQuestions
    };

    const summary = await updateDB((draft) => {
      if (cleanSectionId) {
        const targetSection = (draft.sections || []).find(s => s.id === cleanSectionId);
        if (!targetSection) {
          const err = new Error('Section not found.');
          err.status = 404;
          throw err;
        }
        if (!isSectionOfficer(draft, user, cleanSectionId)) {
          const err = new Error(
            'Forbidden: Only Section Officers or Platform Admins can create reviewers in this section.'
          );
          err.status = 403;
          throw err;
        }
      }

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

// PUT /api/reviewers/:id — Owner, Admin, or Section Officer edits reviewer content (and optional metadata) in place
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const user = req.currentUser;
    const currentDb = loadDB();
    const existing = currentDb.reviewers.find(r => r.id === req.params.id);

    if (!existing) {
      return res.status(404).json({ error: 'Reviewer not found.' });
    }
    if (!canEditReviewer(currentDb, user, existing)) {
      return res.status(403).json({ error: 'Permission denied.' });
    }

    const { title, subject, questions, category, isPinned, sectionId } = req.body || {};
    const validated = validateReviewerContent({ title, subject, questions });
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }

    let nextCategory;
    if (category !== undefined) {
      const resolvedCat = resolveCategory(category);
      if (resolvedCat.error) {
        return res.status(400).json({ error: resolvedCat.error });
      }
      nextCategory = resolvedCat.value;
    }

    const hasSectionChange = sectionId !== undefined;
    const targetSectionId = hasSectionChange
      ? (sectionId === null || sectionId === '' ? null : toTrimmedString(sectionId) || null)
      : undefined;

    const summary = await updateDB((draft) => {
      const reviewer = draft.reviewers.find(r => r.id === req.params.id);
      if (!reviewer) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }
      if (!canEditReviewer(draft, user, reviewer)) {
        const err = new Error('Permission denied.');
        err.status = 403;
        throw err;
      }

      const currentSectionId = reviewer.sectionId || null;
      if (hasSectionChange && targetSectionId !== currentSectionId) {
        if (currentSectionId && user.role !== 'admin' && !isSectionOfficer(draft, user, currentSectionId)) {
          const err = new Error('Forbidden: Only Section Officers or Platform Admins can move section reviewers.');
          err.status = 403;
          throw err;
        }
        if (targetSectionId) {
          const targetSec = (draft.sections || []).find(s => s.id === targetSectionId);
          if (!targetSec) {
            const err = new Error('Target section not found.');
            err.status = 404;
            throw err;
          }
          if (!isSectionOfficer(draft, user, targetSectionId)) {
            const err = new Error('Forbidden: You must be a Section Officer or Platform Admin of the target section.');
            err.status = 403;
            throw err;
          }
        }
        reviewer.sectionId = targetSectionId;
        if (Array.isArray(draft.questionReports)) {
          for (const rep of draft.questionReports) {
            if (rep && rep.reviewerId === reviewer.id) {
              rep.sectionId = targetSectionId;
            }
          }
        }
      }

      if (isPinned !== undefined) {
        const nextPinned = Boolean(isPinned);
        if (nextPinned !== Boolean(reviewer.isPinned)) {
          const effectiveSectionId = reviewer.sectionId || null;
          const canPin =
            user.role === 'admin' ||
            (Boolean(effectiveSectionId) && isSectionOfficer(draft, user, effectiveSectionId));
          if (!canPin) {
            const err = new Error('Forbidden: Only Section Officers or Platform Admins can pin or unpin reviewers.');
            err.status = 403;
            throw err;
          }
          reviewer.isPinned = nextPinned;
        }
      }

      if (nextCategory !== undefined) {
        reviewer.category = nextCategory;
      }

      // Preserve id, ownerId, ownerUsername, isDistributed, distributionPasswordHash, createdAt, and unlocks intact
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

// PATCH /api/reviewers/:id/meta — Lightweight update for isPinned, category, or sectionId without resending questions
router.patch('/:id/meta', requireAuth, async (req, res) => {
  try {
    const user = req.currentUser;
    const { isPinned, category, sectionId } = req.body || {};

    if (isPinned === undefined && category === undefined && sectionId === undefined) {
      return res.status(400).json({ error: 'Provide at least one metadata field to update (isPinned, category, or sectionId).' });
    }

    let nextCategory;
    if (category !== undefined) {
      const resolvedCat = resolveCategory(category);
      if (resolvedCat.error) {
        return res.status(400).json({ error: resolvedCat.error });
      }
      nextCategory = resolvedCat.value;
    }

    const hasSectionChange = sectionId !== undefined;
    const targetSectionId = hasSectionChange
      ? (sectionId === null || sectionId === '' ? null : toTrimmedString(sectionId) || null)
      : undefined;

    const summary = await updateDB((draft) => {
      const reviewer = draft.reviewers.find(r => r.id === req.params.id);
      if (!reviewer) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }
      if (!canEditReviewer(draft, user, reviewer)) {
        const err = new Error('Permission denied.');
        err.status = 403;
        throw err;
      }

      const currentSectionId = reviewer.sectionId || null;
      if (hasSectionChange && targetSectionId !== currentSectionId) {
        if (currentSectionId && user.role !== 'admin' && !isSectionOfficer(draft, user, currentSectionId)) {
          const err = new Error('Forbidden: Only Section Officers or Platform Admins can move section reviewers.');
          err.status = 403;
          throw err;
        }
        if (targetSectionId) {
          const targetSec = (draft.sections || []).find(s => s.id === targetSectionId);
          if (!targetSec) {
            const err = new Error('Target section not found.');
            err.status = 404;
            throw err;
          }
          if (!isSectionOfficer(draft, user, targetSectionId)) {
            const err = new Error('Forbidden: You must be a Section Officer or Platform Admin of the target section.');
            err.status = 403;
            throw err;
          }
        }
        reviewer.sectionId = targetSectionId;
        if (Array.isArray(draft.questionReports)) {
          for (const rep of draft.questionReports) {
            if (rep && rep.reviewerId === reviewer.id) {
              rep.sectionId = targetSectionId;
            }
          }
        }
      }

      if (isPinned !== undefined) {
        const nextPinned = Boolean(isPinned);
        if (nextPinned !== Boolean(reviewer.isPinned)) {
          const effectiveSectionId = reviewer.sectionId || null;
          const canPin =
            user.role === 'admin' ||
            (Boolean(effectiveSectionId) && isSectionOfficer(draft, user, effectiveSectionId));
          if (!canPin) {
            const err = new Error('Forbidden: Only Section Officers or Platform Admins can pin or unpin reviewers.');
            err.status = 403;
            throw err;
          }
          reviewer.isPinned = nextPinned;
        }
      }

      if (nextCategory !== undefined) {
        reviewer.category = nextCategory;
      }

      reviewer.updatedAt = new Date().toISOString();
      return formatReviewerSummary(draft, user, reviewer);
    });

    res.status(200).json({ reviewer: summary });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Update reviewer meta error:', err);
    res.status(status).json({ error: err.message || 'Failed to update reviewer metadata.' });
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

// DELETE /api/reviewers/:id — Owner, Admin, or Section Officer can delete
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
      if (!canEditReviewer(draft, req.currentUser, target)) {
        const err = new Error('Permission denied.');
        err.status = 403;
        throw err;
      }

      draft.reviewers.splice(idx, 1);
      for (const uid of Object.keys(draft.unlockedAccess || {})) {
        if (draft.unlockedAccess[uid] && typeof draft.unlockedAccess[uid] === 'object') {
          delete draft.unlockedAccess[uid][target.id];
        }
      }
      for (const uid of Object.keys(draft.scores || {})) {
        if (draft.scores[uid] && typeof draft.scores[uid] === 'object') {
          delete draft.scores[uid][target.id];
        }
      }
      if (Array.isArray(draft.questionReports)) {
        draft.questionReports = draft.questionReports.filter(rep => rep && rep.reviewerId !== target.id);
      }
      if (draft.userStats && typeof draft.userStats === 'object') {
        for (const uid of Object.keys(draft.userStats)) {
          const st = draft.userStats[uid];
          if (st && st.weakQuestions && typeof st.weakQuestions === 'object') {
            delete st.weakQuestions[target.id];
          }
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

// POST /api/reviewers/:id/score — Save best quiz attempt score (100% backward-compatible)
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

// POST /api/reviewers/:id/attempts — Record a study/exam/drill attempt with anti-spam XP, streaks, and weak tracking
router.post('/:id/attempts', requireAuth, attemptsLimiter, async (req, res) => {
  try {
    const {
      mode,
      answeredCount,
      correctCount,
      totalQuestions,
      durationSeconds,
      missedOrigIndices
    } = req.body || {};
    const user = req.currentUser;

    if (typeof mode !== 'string' || !ALLOWED_ATTEMPT_MODES.includes(mode)) {
      return res.status(400).json({
        error: `Invalid mode. Allowed modes: ${ALLOWED_ATTEMPT_MODES.join(', ')}.`
      });
    }

    if (
      typeof answeredCount !== 'number' ||
      typeof correctCount !== 'number' ||
      typeof totalQuestions !== 'number' ||
      typeof durationSeconds !== 'number' ||
      !Number.isFinite(answeredCount) ||
      !Number.isFinite(correctCount) ||
      !Number.isFinite(totalQuestions) ||
      !Number.isFinite(durationSeconds) ||
      !Number.isInteger(answeredCount) ||
      !Number.isInteger(correctCount) ||
      !Number.isInteger(totalQuestions) ||
      !Number.isInteger(durationSeconds)
    ) {
      return res.status(400).json({
        error: 'answeredCount, correctCount, totalQuestions, and durationSeconds must be finite integers.'
      });
    }

    if (durationSeconds < 0 || durationSeconds > 14400) {
      return res.status(400).json({ error: 'durationSeconds must be an integer between 0 and 14400.' });
    }

    if (missedOrigIndices !== undefined && missedOrigIndices !== null && !Array.isArray(missedOrigIndices)) {
      return res.status(400).json({ error: 'missedOrigIndices must be an array of question indices.' });
    }

    const result = await updateDB((draft) => {
      const reviewer = draft.reviewers.find(r => r.id === req.params.id);
      if (!reviewer) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }
      if (!canAccessReviewerContent(draft, user, reviewer)) {
        const err = new Error('Access denied.');
        err.status = 403;
        throw err;
      }

      const revTotal = Array.isArray(reviewer.questions) ? reviewer.questions.length : 0;
      const isStandardMode = mode === 'study' || mode === 'exam';

      if (isStandardMode) {
        if (totalQuestions !== revTotal) {
          const err = new Error(`totalQuestions must equal ${revTotal} for ${mode} mode.`);
          err.status = 400;
          throw err;
        }
      } else if (totalQuestions < 1 || totalQuestions > revTotal) {
        const err = new Error(`totalQuestions must be between 1 and ${revTotal} for ${mode} mode.`);
        err.status = 400;
        throw err;
      }

      if (answeredCount < 1 || answeredCount > totalQuestions) {
        const err = new Error(`answeredCount must be between 1 and ${totalQuestions}.`);
        err.status = 400;
        throw err;
      }
      if (correctCount < 0 || correctCount > answeredCount) {
        const err = new Error(`correctCount must be between 0 and ${answeredCount}.`);
        err.status = 400;
        throw err;
      }

      const cleanMissedSet = new Set();
      if (Array.isArray(missedOrigIndices)) {
        for (const rawIdx of missedOrigIndices) {
          if (typeof rawIdx === 'number' && Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < revTotal) {
            cleanMissedSet.add(rawIdx);
          }
        }
      }
      const cleanMissedIndices = Array.from(cleanMissedSet);

      const nowDate = new Date();
      const now = nowDate.toISOString();
      const todayUtc = getUtcDateString(nowDate);
      const yesterdayUtc = getYesterdayUtcDateString(nowDate);

      if (!Array.isArray(draft.studyAttempts)) {
        draft.studyAttempts = [];
      }

      // 1. Realistic pacing anti-spam check
      const minReasonableSec = Math.min(Math.floor(answeredCount * 1.2), 25);
      const isSpamThrottled = answeredCount >= 5 && durationSeconds < minReasonableSec;

      // 2. Per-reviewer daily XP cap (first 3 attempts/day earn full XP)
      const todayReviewerAttempts = draft.studyAttempts.filter(
        a =>
          a &&
          a.userId === user.id &&
          a.reviewerId === reviewer.id &&
          typeof a.createdAt === 'string' &&
          a.createdAt.slice(0, 10) === todayUtc
      ).length;
      const dailyCapReached = todayReviewerAttempts >= 3;

      const isFullRun = isStandardMode && answeredCount === revTotal;
      const completionBonus = isFullRun ? 10 : 0;
      const baseXp =
        isSpamThrottled || dailyCapReached
          ? 0
          : answeredCount * 1 + correctCount * 1 + completionBonus;

      // 3. Ensure userStats object exists & update Daily Streak
      if (!draft.userStats || typeof draft.userStats !== 'object' || Array.isArray(draft.userStats)) {
        draft.userStats = {};
      }
      if (!draft.userStats[user.id] || typeof draft.userStats[user.id] !== 'object') {
        draft.userStats[user.id] = {
          totalXp: 0,
          totalQuestionsReviewed: 0,
          totalSessions: 0,
          totalStudySeconds: 0,
          currentStreakDays: 0,
          bestStreakDays: 0,
          lastStudyDate: null,
          weakQuestions: {}
        };
      }
      const stats = draft.userStats[user.id];
      if (!stats.weakQuestions || typeof stats.weakQuestions !== 'object' || Array.isArray(stats.weakQuestions)) {
        stats.weakQuestions = {};
      }

      let streakBonusXp = 0;
      if (stats.lastStudyDate !== todayUtc) {
        if (stats.lastStudyDate === yesterdayUtc) {
          stats.currentStreakDays = (Number(stats.currentStreakDays) || 0) + 1;
        } else {
          stats.currentStreakDays = 1;
        }
        stats.bestStreakDays = Math.max(Number(stats.bestStreakDays) || 0, stats.currentStreakDays);
        stats.lastStudyDate = todayUtc;
        if (!isSpamThrottled) {
          streakBonusXp = 15;
        }
      }

      const xpEarned = isSpamThrottled ? 0 : baseXp + streakBonusXp;

      stats.totalXp = (Number(stats.totalXp) || 0) + xpEarned;
      stats.totalQuestionsReviewed = (Number(stats.totalQuestionsReviewed) || 0) + answeredCount;
      stats.totalSessions = (Number(stats.totalSessions) || 0) + 1;
      stats.totalStudySeconds = (Number(stats.totalStudySeconds) || 0) + durationSeconds;

      // 4. Update weak question tracking
      if (
        !stats.weakQuestions[reviewer.id] ||
        typeof stats.weakQuestions[reviewer.id] !== 'object' ||
        Array.isArray(stats.weakQuestions[reviewer.id])
      ) {
        stats.weakQuestions[reviewer.id] = {};
      }
      const revWeak = stats.weakQuestions[reviewer.id];
      if (cleanMissedIndices.length > 0) {
        for (const qIdx of cleanMissedIndices) {
          const key = String(qIdx);
          revWeak[key] = (Number(revWeak[key]) || 0) + 1;
        }
      } else if (isFullRun && correctCount === revTotal) {
        for (const key of Object.keys(revWeak)) {
          const nextVal = (Number(revWeak[key]) || 0) - 1;
          if (nextVal <= 0) {
            delete revWeak[key];
          } else {
            revWeak[key] = nextVal;
          }
        }
      }
      if (Object.keys(revWeak).length === 0) {
        delete stats.weakQuestions[reviewer.id];
      }

      // 5. Update best score if full run in study/exam mode
      if (!draft.scores || typeof draft.scores !== 'object' || Array.isArray(draft.scores)) {
        draft.scores = {};
      }
      if (!draft.scores[user.id] || typeof draft.scores[user.id] !== 'object') {
        draft.scores[user.id] = {};
      }
      if (isFullRun) {
        const pct = revTotal > 0 ? Math.round((correctCount / revTotal) * 100) : 0;
        const prev = draft.scores[user.id][reviewer.id];
        if (!prev || pct >= prev.pct) {
          draft.scores[user.id][reviewer.id] = {
            score: correctCount,
            total: revTotal,
            pct,
            updatedAt: now
          };
        }
      }

      // 6. Append attempt & trim oldest if > 5000
      const attemptPct = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;
      const attempt = {
        id: 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        userId: user.id,
        reviewerId: reviewer.id,
        sectionId: reviewer.sectionId || null,
        mode,
        answeredCount,
        correctCount,
        totalQuestions,
        pct: attemptPct,
        durationSeconds,
        xpEarned,
        throttled: isSpamThrottled,
        dailyCapReached,
        createdAt: now
      };

      draft.studyAttempts.push(attempt);
      if (draft.studyAttempts.length > 5000) {
        draft.studyAttempts.splice(0, draft.studyAttempts.length - 5000);
      }

      return {
        attempt,
        xpEarned,
        stats: draft.userStats[user.id],
        bestScore: draft.scores[user.id][reviewer.id] || null
      };
    });

    res.status(201).json(result);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Record attempt error:', err);
    res.status(status).json({ error: err.message || 'Failed to record study attempt.' });
  }
});

module.exports = router;
