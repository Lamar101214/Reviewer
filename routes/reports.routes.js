const express = require('express');
const { loadDB, updateDB } = require('../storage/db');
const { requireAuth, isSectionMember, isSectionOfficer } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const reportLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many question reports submitted. Please try again later.',
  keyGenerator: (req) =>
    req.currentUser
      ? `user:${req.currentUser.id}`
      : `ip:${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}`
});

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

function canModerateReport(db, user, report, reviewer) {
  if (!user || !report) return false;
  if (user.role === 'admin') return true;
  if (reviewer && reviewer.ownerId === user.id) return true;
  if (report.sectionId && isSectionOfficer(db, user, report.sectionId)) return true;
  return false;
}

// POST /api/reports — Report a typo or wrong answer key on an accessible reviewer question
router.post('/', requireAuth, reportLimiter, async (req, res) => {
  try {
    const { reviewerId, questionIndex, reason } = req.body || {};
    const user = req.currentUser;

    const cleanReviewerId = typeof reviewerId === 'string' ? reviewerId.trim() : '';
    if (!cleanReviewerId) {
      return res.status(400).json({ error: 'reviewerId is required.' });
    }

    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (cleanReason.length < 3 || cleanReason.length > 400) {
      return res.status(400).json({ error: 'Report reason must be between 3 and 400 characters.' });
    }

    if (typeof questionIndex !== 'number' || !Number.isInteger(questionIndex) || questionIndex < 0) {
      return res.status(400).json({ error: 'questionIndex must be a valid non-negative integer.' });
    }

    const report = await updateDB((draft) => {
      const reviewer = (draft.reviewers || []).find(r => r.id === cleanReviewerId);
      if (!reviewer) {
        const err = new Error('Reviewer not found.');
        err.status = 404;
        throw err;
      }

      if (!canAccessReviewerContent(draft, user, reviewer)) {
        const err = new Error('Access denied to this reviewer.');
        err.status = 403;
        throw err;
      }

      const questions = Array.isArray(reviewer.questions) ? reviewer.questions : [];
      if (questionIndex >= questions.length) {
        const err = new Error(`questionIndex must be between 0 and ${Math.max(0, questions.length - 1)}.`);
        err.status = 400;
        throw err;
      }

      const q = questions[questionIndex];
      const now = new Date().toISOString();
      const created = {
        id: 'rep-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        reviewerId: reviewer.id,
        sectionId: reviewer.sectionId || null,
        questionIndex,
        questionNumber: q && q.number != null ? q.number : questionIndex + 1,
        reason: cleanReason,
        status: 'open',
        reportedBy: user.id,
        reporterName: user.displayName || user.username,
        resolvedBy: null,
        resolvedByName: null,
        resolvedNote: '',
        resolvedAt: null,
        createdAt: now,
        updatedAt: now
      };

      if (!Array.isArray(draft.questionReports)) {
        draft.questionReports = [];
      }
      draft.questionReports.unshift(created);
      return created;
    });

    res.status(201).json({ report });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Create report error:', err);
    res.status(status).json({ error: err.message || 'Failed to submit question report.' });
  }
});

// GET /api/reports — List reports the caller is authorized to moderate (strict section/owner isolation)
router.get('/', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;

  const sectionIdFilter = typeof req.query.sectionId === 'string' ? req.query.sectionId.trim() : '';
  const statusFilterRaw = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
  const statusFilter = statusFilterRaw || 'all';

  if (!['open', 'resolved', 'all'].includes(statusFilter)) {
    return res.status(400).json({ error: 'Status filter must be open, resolved, or all.' });
  }

  const reviewersById = new Map();
  for (const r of db.reviewers || []) {
    if (r && r.id) reviewersById.set(r.id, r);
  }

  const sectionsById = new Map();
  for (const s of db.sections || []) {
    if (s && s.id) sectionsById.set(s.id, s);
  }

  const reports = (db.questionReports || [])
    .filter((report) => {
      if (!report) return false;
      const reviewer = reviewersById.get(report.reviewerId) || null;
      if (!canModerateReport(db, user, report, reviewer)) return false;

      if (statusFilter !== 'all' && report.status !== statusFilter) return false;
      if (sectionIdFilter && sectionIdFilter.toLowerCase() !== 'all' && report.sectionId !== sectionIdFilter) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0))
    .map((report) => {
      const reviewer = reviewersById.get(report.reviewerId) || null;
      const section = report.sectionId ? sectionsById.get(report.sectionId) || null : null;
      return {
        ...report,
        reviewerTitle: reviewer ? reviewer.title : 'Deleted Reviewer',
        sectionName: section ? section.name : null
      };
    });

  res.json({ reports });
});

// PATCH /api/reports/:id — Resolve or reopen a report (Admin, Reviewer Owner, or Section Officer only)
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const user = req.currentUser;
    const { status, resolvedNote } = req.body || {};

    if (status === undefined && resolvedNote === undefined) {
      return res.status(400).json({ error: 'Provide status or resolvedNote to update.' });
    }
    if (status !== undefined && !['open', 'resolved'].includes(status)) {
      return res.status(400).json({ error: 'Status must be open or resolved.' });
    }

    let cleanNote;
    if (resolvedNote !== undefined) {
      if (resolvedNote !== null && typeof resolvedNote !== 'string') {
        return res.status(400).json({ error: 'resolvedNote must be a string.' });
      }
      cleanNote = typeof resolvedNote === 'string' ? resolvedNote.trim() : '';
      if (cleanNote.length > 300) {
        return res.status(400).json({ error: 'resolvedNote must be 300 characters or fewer.' });
      }
    }

    const updatedReport = await updateDB((draft) => {
      const report = (draft.questionReports || []).find(r => r.id === req.params.id);
      if (!report) {
        const err = new Error('Report not found.');
        err.status = 404;
        throw err;
      }

      const reviewer = (draft.reviewers || []).find(r => r.id === report.reviewerId) || null;
      if (!canModerateReport(draft, user, report, reviewer)) {
        const err = new Error('Forbidden: You do not have permission to moderate this report.');
        err.status = 403;
        throw err;
      }

      const now = new Date().toISOString();
      if (status !== undefined) {
        report.status = status;
        if (status === 'resolved') {
          report.resolvedBy = user.id;
          report.resolvedByName = user.displayName || user.username;
          report.resolvedAt = now;
        } else {
          report.resolvedBy = null;
          report.resolvedByName = null;
          report.resolvedAt = null;
        }
      }
      if (cleanNote !== undefined) {
        report.resolvedNote = cleanNote;
      }
      report.updatedAt = now;

      const section = report.sectionId
        ? (draft.sections || []).find(s => s.id === report.sectionId) || null
        : null;

      return {
        ...report,
        reviewerTitle: reviewer ? reviewer.title : 'Deleted Reviewer',
        sectionName: section ? section.name : null
      };
    });

    res.status(200).json({ report: updatedReport });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Update report error:', err);
    res.status(status).json({ error: err.message || 'Failed to update report.' });
  }
});

module.exports = router;
