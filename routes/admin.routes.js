const express = require('express');
const bcrypt = require('bcryptjs');
const { loadDB, updateDB } = require('../storage/db');
const { requireAuth, requireAdmin, isSectionOfficer } = require('../middleware/auth');
const { generateInviteCode } = require('./sections.routes');

const router = express.Router();

const CATEGORIES = ['General', 'Prelim', 'Midterm', 'Pre-Finals', 'Finals', 'Quiz', 'Practice'];
const ASSESSMENT_TYPES = ['Exam', 'Quiz', 'Practice'];
const VISIBILITIES = ['private', 'code', 'public'];
const QUESTION_TYPES = ['mcq', 'true_false', 'identification', 'matching'];

function isValidPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 6 &&
    password.length <= 72 &&
    Buffer.byteLength(password, 'utf8') <= 72
  );
}

function toTrimmedString(val) {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).trim();
  return '';
}

function parseTimestampMs(iso) {
  const ts = Date.parse(iso || '');
  return Number.isFinite(ts) ? ts : 0;
}

function appendAuditLog(draft, actor, action, target, details = '') {
  if (!Array.isArray(draft.adminAuditLog)) {
    draft.adminAuditLog = [];
  }
  const entry = {
    id: 'aud-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
    timestamp: new Date().toISOString(),
    actorId: actor && actor.id ? actor.id : null,
    actorUsername: actor && actor.username ? actor.username : 'admin',
    action: String(action || ''),
    target: String(target || ''),
    details: typeof details === 'string' ? details : String(details || '')
  };
  draft.adminAuditLog.unshift(entry);
  if (draft.adminAuditLog.length > 100) {
    draft.adminAuditLog = draft.adminAuditLog.slice(0, 100);
  }
  return entry;
}

function formatSettings(rawSettings) {
  const raw =
    rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
      ? rawSettings
      : {};
  return {
    allowUserSectionCreation: raw.allowUserSectionCreation !== false,
    maxSectionsPerUser:
      Number.isInteger(raw.maxSectionsPerUser) &&
      raw.maxSectionsPerUser >= 1 &&
      raw.maxSectionsPerUser <= 50
        ? raw.maxSectionsPerUser
        : 5,
    requireAccountApproval: Boolean(raw.requireAccountApproval),
    globalAnnouncement:
      typeof raw.globalAnnouncement === 'string'
        ? raw.globalAnnouncement.trim().slice(0, 400)
        : ''
  };
}

function formatAdminSection(s, usersById, members, reviewers) {
  const secMembers = members.filter(m => m.sectionId === s.id);
  const memberCount = secMembers.filter(m => m.status === 'approved').length;
  const pendingMemberCount = secMembers.filter(m => m.status === 'pending').length;
  const officerCount = secMembers.filter(
    m => m.status === 'approved' && m.role === 'officer'
  ).length;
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
    creatorDisplayName: creator ? creator.displayName || creator.username : null,
    memberCount,
    pendingMemberCount,
    officerCount,
    reviewerCount,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt || s.createdAt
  };
}

function enrichAdminReport(report, reviewersById, sectionsById, usersById) {
  const reviewer = report.reviewerId ? reviewersById.get(report.reviewerId) || null : null;
  const secId = (reviewer && reviewer.sectionId) || report.sectionId || null;
  const section = secId ? sectionsById.get(secId) || null : null;
  const reporter = report.reportedBy ? usersById.get(report.reportedBy) || null : null;

  let questionPreview = '';
  if (
    reviewer &&
    Array.isArray(reviewer.questions) &&
    Number.isInteger(report.questionIndex) &&
    report.questionIndex >= 0 &&
    report.questionIndex < reviewer.questions.length
  ) {
    const q = reviewer.questions[report.questionIndex];
    const qText = toTrimmedString(q && (q.question || q.prompt));
    if (qText) {
      questionPreview = qText.slice(0, 200);
    }
  }

  return {
    ...report,
    reviewerTitle: reviewer ? reviewer.title : 'Deleted Reviewer',
    reviewerSubject: reviewer ? reviewer.subject || 'General' : '',
    sectionName: section ? section.name : null,
    reporterDisplayName: reporter
      ? reporter.displayName || reporter.username
      : report.reporterName || 'Unknown',
    reporterUsername: reporter ? reporter.username : null,
    questionPreview
  };
}

function attachOptionalQuestionMetadata(cleanQ, rawQ) {
  if (rawQ.sourceRef !== undefined && rawQ.sourceRef !== null) {
    const ref = toTrimmedString(rawQ.sourceRef);
    if (ref) cleanQ.sourceRef = ref.slice(0, 160);
  }
  if (rawQ.sourceQuote !== undefined && rawQ.sourceQuote !== null) {
    const quote = toTrimmedString(rawQ.sourceQuote);
    if (quote) cleanQ.sourceQuote = quote.slice(0, 400);
  }
  if (rawQ.answerConfidence !== undefined) {
    if (rawQ.answerConfidence === null) {
      cleanQ.answerConfidence = null;
    } else if (typeof rawQ.answerConfidence === 'string') {
      const conf = rawQ.answerConfidence.trim().toLowerCase();
      if (conf === 'marked' || conf === 'inferred') {
        cleanQ.answerConfidence = conf;
      }
    }
  }
  if (
    rawQ.verification &&
    typeof rawQ.verification === 'object' &&
    !Array.isArray(rawQ.verification)
  ) {
    const vStatus =
      typeof rawQ.verification.status === 'string'
        ? rawQ.verification.status.trim().toLowerCase()
        : '';
    if (['verified', 'review', 'unverified'].includes(vStatus)) {
      const vObj = { status: vStatus };
      if (
        typeof rawQ.verification.score === 'number' &&
        Number.isFinite(rawQ.verification.score)
      ) {
        vObj.score = Math.round(rawQ.verification.score * 1000) / 1000;
      }
      if (typeof rawQ.verification.reason === 'string' && rawQ.verification.reason.trim()) {
        vObj.reason = rawQ.verification.reason.trim().slice(0, 300);
      }
      cleanQ.verification = vObj;
    }
  }
}

function validateImportedReviewer(rawRev) {
  if (!rawRev || typeof rawRev !== 'object' || Array.isArray(rawRev)) return null;

  const cleanTitle = toTrimmedString(rawRev.title);
  const cleanSubject = toTrimmedString(rawRev.subject) || 'General';
  if (!cleanTitle || cleanTitle.length > 200 || cleanSubject.length > 120) {
    return null;
  }

  const questions = rawRev.questions;
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > 1000) {
    return null;
  }

  const cleanQuestions = [];
  for (let idx = 0; idx < questions.length; idx++) {
    const q = questions[idx];
    if (!q || typeof q !== 'object' || Array.isArray(q)) return null;

    const parsedNum = Number(q.number);
    const displayNum = Number.isInteger(parsedNum) && parsedNum > 0 ? parsedNum : idx + 1;

    const hasExplicitType = q.type !== undefined && q.type !== null && q.type !== '';
    let qType = 'mcq';
    if (hasExplicitType) {
      if (typeof q.type !== 'string') return null;
      qType = q.type.trim().toLowerCase();
      if (!QUESTION_TYPES.includes(qType)) return null;
    }

    const questionText = toTrimmedString(q.question) || toTrimmedString(q.prompt);
    if (!questionText) return null;

    let cleanExplanation;
    if (q.explanation !== undefined && q.explanation !== null) {
      if (typeof q.explanation !== 'string') return null;
      const trimmedExpl = q.explanation.trim();
      if (trimmedExpl.length > 500) return null;
      if (trimmedExpl) cleanExplanation = trimmedExpl;
    }

    let cleanQ;
    if (qType === 'mcq') {
      const opts = q.options && typeof q.options === 'object' ? q.options : {};
      const optA = toTrimmedString(opts.A);
      const optB = toTrimmedString(opts.B);
      const optC = toTrimmedString(opts.C);
      const optD = toTrimmedString(opts.D);
      if (!optA || !optB || !optC || !optD) return null;

      const answer = typeof q.answer === 'string' ? q.answer.trim().toUpperCase() : '';
      if (!['A', 'B', 'C', 'D'].includes(answer)) return null;

      cleanQ = {
        number: displayNum,
        question: questionText,
        options: { A: optA, B: optB, C: optC, D: optD },
        answer
      };
      if (hasExplicitType) cleanQ.type = 'mcq';
    } else if (qType === 'true_false') {
      const answer =
        typeof q.answer === 'boolean'
          ? q.answer
            ? 'TRUE'
            : 'FALSE'
          : typeof q.answer === 'string'
            ? q.answer.trim().toUpperCase()
            : '';
      if (!['TRUE', 'FALSE'].includes(answer)) return null;

      cleanQ = {
        number: displayNum,
        type: 'true_false',
        question: questionText,
        answer
      };
    } else if (qType === 'identification') {
      const answer = toTrimmedString(q.answer);
      if (!answer || answer.length > 300) return null;

      cleanQ = {
        number: displayNum,
        type: 'identification',
        question: questionText,
        answer
      };

      if (q.acceptedAnswers !== undefined && q.acceptedAnswers !== null) {
        if (!Array.isArray(q.acceptedAnswers) || q.acceptedAnswers.length > 10) return null;
        const cleanAccepted = [];
        const seenLower = new Set();
        for (const rawAcc of q.acceptedAnswers) {
          const acc = toTrimmedString(rawAcc);
          if (!acc || acc.length > 300) return null;
          const lower = acc.toLowerCase();
          if (!seenLower.has(lower)) {
            seenLower.add(lower);
            cleanAccepted.push(acc);
          }
        }
        if (cleanAccepted.length > 0) {
          cleanQ.acceptedAnswers = cleanAccepted;
        }
      }
    } else if (qType === 'matching') {
      if (!Array.isArray(q.pairs) || q.pairs.length < 2 || q.pairs.length > 8) return null;
      const cleanPairs = [];
      for (const pair of q.pairs) {
        if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return null;
        const left = toTrimmedString(pair.left);
        const right = toTrimmedString(pair.right);
        if (!left || !right || left.length > 300 || right.length > 300) return null;
        cleanPairs.push({ left, right });
      }
      cleanQ = {
        number: displayNum,
        type: 'matching',
        question: questionText,
        pairs: cleanPairs
      };
    }

    if (cleanExplanation !== undefined) {
      cleanQ.explanation = cleanExplanation;
    }
    attachOptionalQuestionMetadata(cleanQ, q);
    cleanQuestions.push(cleanQ);
  }

  return {
    title: cleanTitle,
    subject: cleanSubject,
    questions: cleanQuestions
  };
}

// GET /api/admin/users — List all accounts for moderation
router.get('/users', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const userStats = db.userStats && typeof db.userStats === 'object' ? db.userStats : {};
  const users = db.users.map(u => {
    const ownedCount = db.reviewers.filter(r => r.ownerId === u.id).length;
    const st = userStats[u.id] || {};
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      status: u.status || 'approved',
      ownedReviewers: ownedCount,
      totalXp: typeof st.totalXp === 'number' ? st.totalXp : 0,
      createdAt: u.createdAt
    };
  });
  res.json({ users });
});

// POST /api/admin/users — Admin creates an account directly
router.post('/users', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { username, displayName, password, role, status } = req.body || {};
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

    const cleanRole = role === undefined ? 'user' : role;
    if (!['user', 'admin'].includes(cleanRole)) {
      return res.status(400).json({ error: 'Role must be user or admin.' });
    }

    const cleanStatus = status === undefined ? 'approved' : status;
    if (!['approved', 'pending'].includes(cleanStatus)) {
      return res.status(400).json({ error: 'Status must be approved or pending.' });
    }

    const currentDb = loadDB();
    if (currentDb.users.some(u => u.username === cleanUsername)) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const passwordHash = await bcrypt.hash(rawPassword, 10);

    const createdUser = await updateDB((draft) => {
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
        role: cleanRole,
        status: cleanStatus,
        createdAt: new Date().toISOString()
      };

      draft.users.push(created);
      appendAuditLog(
        draft,
        req.currentUser,
        'create_user',
        created.username,
        `Created account (role=${cleanRole}, status=${cleanStatus})`
      );

      return {
        id: created.id,
        username: created.username,
        displayName: created.displayName,
        role: created.role,
        status: created.status,
        ownedReviewers: 0,
        createdAt: created.createdAt
      };
    });

    res.status(201).json({ user: createdUser });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin create user error:', err);
    res.status(status).json({ error: err.message || 'Failed to create user account.' });
  }
});

// POST /api/admin/users/approve-all — Approve every pending account in one action
router.post('/users/approve-all', requireAuth, requireAdmin, async (req, res) => {
  try {
    const approvedCount = await updateDB((draft, { skipSave }) => {
      const approvedUsernames = [];
      for (const u of draft.users || []) {
        if (u && u.status === 'pending') {
          u.status = 'approved';
          approvedUsernames.push(u.username);
        }
      }
      if (approvedUsernames.length === 0) {
        skipSave();
        return 0;
      }

      const preview =
        approvedUsernames.slice(0, 8).join(', ') +
        (approvedUsernames.length > 8 ? ` (+${approvedUsernames.length - 8} more)` : '');
      appendAuditLog(
        draft,
        req.currentUser,
        'approve_all_users',
        `${approvedUsernames.length} account(s)`,
        `Approved pending accounts: ${preview}`
      );
      return approvedUsernames.length;
    });

    res.json({ ok: true, approvedCount });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin approve-all error:', err);
    res.status(status).json({ error: err.message || 'Failed to approve pending accounts.' });
  }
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

      const changes = [];
      if (role && role !== target.role) {
        changes.push(`role: ${target.role} -> ${role}`);
        target.role = role;
      } else if (role) {
        target.role = role;
      }

      if (status && status !== (target.status || 'approved')) {
        changes.push(`status: ${target.status || 'approved'} -> ${status}`);
        target.status = status;
      } else if (status) {
        target.status = status;
      }

      appendAuditLog(
        draft,
        req.currentUser,
        'update_user',
        target.username,
        changes.length > 0 ? changes.join(', ') : `role=${target.role}, status=${target.status}`
      );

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

// POST /api/admin/users/:id/reset-password — Admin resets another user's password
router.post('/users/:id/reset-password', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { newPassword } = req.body || {};
    const targetId = req.params.id;

    if (targetId === req.currentUser.id) {
      return res.status(400).json({
        error: 'You cannot reset your own password here. Please use Change Password instead.'
      });
    }
    if (!isValidPassword(newPassword)) {
      return res.status(400).json({
        error: 'New password must be between 6 and 72 characters (max 72 UTF-8 bytes).'
      });
    }

    const existing = loadDB().users.find(u => u.id === targetId);
    if (!existing) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    const username = await updateDB((draft) => {
      const target = draft.users.find(u => u.id === targetId);
      if (!target) {
        const err = new Error('User account not found.');
        err.status = 404;
        throw err;
      }
      if (target.id === req.currentUser.id) {
        const err = new Error(
          'You cannot reset your own password here. Please use Change Password instead.'
        );
        err.status = 400;
        throw err;
      }

      target.passwordHash = passwordHash;
      appendAuditLog(
        draft,
        req.currentUser,
        'reset_password',
        target.username,
        'Administrator reset user password'
      );
      return target.username;
    });

    res.json({ ok: true, username });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin reset password error:', err);
    res.status(status).json({ error: err.message || 'Failed to reset user password.' });
  }
});

// POST /api/admin/users/:id/reset-xp — Reset a user's XP, study attempts, and scores (NEVER deletes reviewers or Q&As)
router.post('/users/:id/reset-xp', requireAuth, requireAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;

    const username = await updateDB((draft) => {
      const target = draft.users.find(u => u.id === targetId);
      if (!target) {
        const err = new Error('User account not found.');
        err.status = 404;
        throw err;
      }

      if (draft.userStats && typeof draft.userStats === 'object') {
        delete draft.userStats[targetId];
      }

      const prevCount = Array.isArray(draft.studyAttempts) ? draft.studyAttempts.length : 0;
      draft.studyAttempts = Array.isArray(draft.studyAttempts)
        ? draft.studyAttempts.filter(a => a && a.userId !== targetId)
        : [];
      const removedAttempts = prevCount - draft.studyAttempts.length;

      if (draft.scores && typeof draft.scores === 'object') {
        delete draft.scores[targetId];
      }

      appendAuditLog(
        draft,
        req.currentUser,
        'reset_xp',
        target.username,
        `Cleared XP stats, scores, and ${removedAttempts} study attempt(s)`
      );
      return target.username;
    });

    res.json({ ok: true, username });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin reset XP error:', err);
    res.status(status).json({ error: err.message || 'Failed to reset user XP.' });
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
      const removedUsername = draft.users[idx].username;
      draft.users.splice(idx, 1);

      // Reassign owned reviewers to the current admin so zero reviewers or Q&As are deleted or orphaned
      let reassignedCount = 0;
      for (const reviewer of draft.reviewers) {
        if (reviewer.ownerId === removedId) {
          reviewer.ownerId = req.currentUser.id;
          reassignedCount += 1;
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

      appendAuditLog(
        draft,
        req.currentUser,
        'delete_user',
        removedUsername,
        `Deleted account; reassigned ${reassignedCount} reviewer(s)`
      );
    });

    res.json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin delete user error:', err);
    res.status(status).json({ error: err.message || 'Failed to delete user account.' });
  }
});

// GET /api/admin/reviewers — List all platform reviewers (sanitized summaries; NEVER leaks questions or password hashes)
router.get('/reviewers', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const usersById = new Map((db.users || []).map(u => [u.id, u]));
  const sectionsById = new Map((db.sections || []).map(s => [s.id, s]));

  const reviewers = (db.reviewers || [])
    .map(r => {
      const owner = usersById.get(r.ownerId) || null;
      const section = r.sectionId ? sectionsById.get(r.sectionId) || null : null;

      let ownerRole = 'user';
      if (owner && owner.role === 'admin') {
        ownerRole = 'admin';
      } else if (
        r.sectionId &&
        isSectionOfficer(db, owner || { id: r.ownerId, role: 'user' }, r.sectionId)
      ) {
        ownerRole = 'officer';
      }

      const category = r.category || 'General';
      const assessmentType =
        r.assessmentType ||
        (category === 'Quiz' ? 'Quiz' : category === 'Practice' ? 'Practice' : 'Exam');
      const visibility =
        r.visibility || (!r.sectionId && r.isDistributed ? 'code' : 'private');

      return {
        id: r.id,
        title: r.title,
        subject: r.subject || 'General',
        category,
        assessmentType,
        sectionId: r.sectionId || null,
        sectionName: section ? section.name : null,
        ownerId: r.ownerId,
        ownerUsername: owner ? owner.username : r.ownerUsername || null,
        ownerDisplayName: owner
          ? owner.displayName || owner.username
          : r.ownerUsername || 'Unknown',
        ownerRole,
        questionCount: Array.isArray(r.questions) ? r.questions.length : 0,
        visibility,
        isDistributed: Boolean(r.isDistributed),
        isHidden: Boolean(r.isHidden),
        isPinned: Boolean(r.isPinned),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt || r.createdAt
      };
    })
    .sort((a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt));

  res.json({ reviewers });
});

// GET /api/admin/reports — List all platform question reports (open first, newest first)
router.get('/reports', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  const reviewersById = new Map((db.reviewers || []).map(r => [r.id, r]));
  const sectionsById = new Map((db.sections || []).map(s => [s.id, s]));
  const usersById = new Map((db.users || []).map(u => [u.id, u]));

  const reports = (db.questionReports || [])
    .filter(Boolean)
    .sort((a, b) => {
      const rankA = a.status === 'open' ? 0 : 1;
      const rankB = b.status === 'open' ? 0 : 1;
      if (rankA !== rankB) return rankA - rankB;
      return parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt);
    })
    .map(report => enrichAdminReport(report, reviewersById, sectionsById, usersById));

  res.json({ reports });
});

// PATCH /api/admin/reports/:id — Update report status (open | resolved | dismissed)
router.patch('/reports/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { status, resolvedNote } = req.body || {};

    if (!['open', 'resolved', 'dismissed'].includes(status)) {
      return res.status(400).json({ error: 'Status must be open, resolved, or dismissed.' });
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
      const report = (draft.questionReports || []).find(r => r && r.id === req.params.id);
      if (!report) {
        const err = new Error('Report not found.');
        err.status = 404;
        throw err;
      }

      const now = new Date().toISOString();
      report.status = status;
      if (status === 'resolved' || status === 'dismissed') {
        report.resolvedBy = req.currentUser.id;
        report.resolvedByName = req.currentUser.displayName || req.currentUser.username;
        report.resolvedAt = now;
      } else {
        report.resolvedBy = null;
        report.resolvedByName = null;
        report.resolvedAt = null;
      }
      if (cleanNote !== undefined) {
        report.resolvedNote = cleanNote;
      }
      report.updatedAt = now;

      const reviewersById = new Map((draft.reviewers || []).map(r => [r.id, r]));
      const sectionsById = new Map((draft.sections || []).map(s => [s.id, s]));
      const usersById = new Map((draft.users || []).map(u => [u.id, u]));
      const reviewer = report.reviewerId ? reviewersById.get(report.reviewerId) || null : null;

      appendAuditLog(
        draft,
        req.currentUser,
        'update_report',
        report.id,
        `Marked report ${status}${reviewer ? ` (${reviewer.title})` : ''}`
      );

      return enrichAdminReport(report, reviewersById, sectionsById, usersById);
    });

    res.json({ report: updatedReport });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin update report error:', err);
    res.status(status).json({ error: err.message || 'Failed to update report.' });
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
      assessmentType: r.assessmentType || 'Exam',
      visibility: r.visibility || 'private',
      isHidden: Boolean(r.isHidden),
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

  const settings = formatSettings(rawSettings);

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

// POST /api/admin/import-backup — Strictly additive reviewer import from exported JSON backup
router.post('/import-backup', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { reviewers } = req.body || {};
    if (!Array.isArray(reviewers)) {
      return res.status(400).json({
        error: 'Backup payload must include a "reviewers" array.'
      });
    }
    if (reviewers.length > 500) {
      return res.status(400).json({
        error: 'Cannot import more than 500 reviewers in a single backup upload.'
      });
    }

    const result = await updateDB((draft, { skipSave }) => {
      if (!Array.isArray(draft.reviewers)) draft.reviewers = [];

      const existingIds = new Set(draft.reviewers.map(r => r && r.id).filter(Boolean));
      const usersById = new Map((draft.users || []).map(u => [u.id, u]));
      const sectionIds = new Set((draft.sections || []).map(s => s && s.id).filter(Boolean));

      let importedCount = 0;
      let skippedCount = 0;
      let invalidCount = 0;
      const now = new Date().toISOString();

      for (const rawRev of reviewers) {
        if (!rawRev || typeof rawRev !== 'object' || Array.isArray(rawRev)) {
          invalidCount += 1;
          continue;
        }

        const rawId = typeof rawRev.id === 'string' ? rawRev.id.trim() : '';
        if (rawId && existingIds.has(rawId)) {
          // Strictly additive: NEVER overwrite or delete existing reviewers
          skippedCount += 1;
          continue;
        }

        const validated = validateImportedReviewer(rawRev);
        if (!validated) {
          invalidCount += 1;
          continue;
        }

        let newId = rawId;
        if (!newId) {
          do {
            newId = 'rev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
          } while (existingIds.has(newId));
        }

        const existingOwner = rawRev.ownerId ? usersById.get(rawRev.ownerId) || null : null;
        const ownerId = existingOwner ? existingOwner.id : req.currentUser.id;
        const ownerUsername = existingOwner ? existingOwner.username : req.currentUser.username;

        const sectionId =
          typeof rawRev.sectionId === 'string' && sectionIds.has(rawRev.sectionId)
            ? rawRev.sectionId
            : null;

        const matchedCat =
          typeof rawRev.category === 'string'
            ? CATEGORIES.find(c => c.toLowerCase() === rawRev.category.trim().toLowerCase())
            : null;
        const category = matchedCat || 'General';

        const matchedAssess =
          typeof rawRev.assessmentType === 'string'
            ? ASSESSMENT_TYPES.find(
                t => t.toLowerCase() === rawRev.assessmentType.trim().toLowerCase()
              )
            : null;
        const assessmentType =
          matchedAssess ||
          (category === 'Quiz' ? 'Quiz' : category === 'Practice' ? 'Practice' : 'Exam');

        const rawVis =
          typeof rawRev.visibility === 'string' ? rawRev.visibility.trim().toLowerCase() : '';
        const isDistributed = Boolean(rawRev.isDistributed);
        const visibility = VISIBILITIES.includes(rawVis)
          ? rawVis
          : !sectionId && isDistributed
            ? 'code'
            : 'private';

        const createdAt =
          typeof rawRev.createdAt === 'string' && parseTimestampMs(rawRev.createdAt) > 0
            ? rawRev.createdAt
            : now;
        const updatedAt =
          typeof rawRev.updatedAt === 'string' && parseTimestampMs(rawRev.updatedAt) > 0
            ? rawRev.updatedAt
            : now;

        draft.reviewers.push({
          id: newId,
          title: validated.title,
          subject: validated.subject,
          ownerId,
          ownerUsername,
          sectionId,
          category,
          assessmentType,
          visibility,
          isHidden: Boolean(rawRev.isHidden),
          isPinned: Boolean(rawRev.isPinned),
          isDistributed,
          distributionPasswordHash: null,
          shareCode: null,
          createdAt,
          updatedAt,
          questions: validated.questions
        });

        existingIds.add(newId);
        importedCount += 1;
      }

      if (importedCount === 0) {
        skipSave();
      } else {
        appendAuditLog(
          draft,
          req.currentUser,
          'import_backup',
          `${importedCount} reviewer(s)`,
          `Imported=${importedCount}, Skipped=${skippedCount}, Invalid=${invalidCount}`
        );
      }

      return { importedCount, skippedCount, invalidCount };
    });

    res.status(201).json({
      ok: true,
      importedCount: result.importedCount,
      skippedCount: result.skippedCount,
      invalidCount: result.invalidCount
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin import backup error:', err);
    res.status(status).json({ error: err.message || 'Failed to import backup.' });
  }
});

// GET /api/admin/settings — Read platform-wide settings & global broadcast
router.get('/settings', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  res.json({ settings: formatSettings(db.settings) });
});

// PATCH /api/admin/settings — Update platform-wide settings & global broadcast
router.patch('/settings', requireAuth, requireAdmin, async (req, res) => {
  try {
    const {
      allowUserSectionCreation,
      maxSectionsPerUser,
      requireAccountApproval,
      globalAnnouncement
    } = req.body || {};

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
      return res
        .status(400)
        .json({ error: 'maxSectionsPerUser must be an integer between 1 and 50.' });
    }
    if (requireAccountApproval !== undefined && typeof requireAccountApproval !== 'boolean') {
      return res.status(400).json({ error: 'requireAccountApproval must be a boolean.' });
    }

    let cleanAnnouncement;
    if (globalAnnouncement !== undefined) {
      if (globalAnnouncement !== null && typeof globalAnnouncement !== 'string') {
        return res.status(400).json({ error: 'globalAnnouncement must be a string (max 400 chars).' });
      }
      cleanAnnouncement = typeof globalAnnouncement === 'string' ? globalAnnouncement.trim() : '';
      if (cleanAnnouncement.length > 400) {
        return res
          .status(400)
          .json({ error: 'globalAnnouncement must be 400 characters or fewer.' });
      }
    }

    if (
      allowUserSectionCreation === undefined &&
      maxSectionsPerUser === undefined &&
      requireAccountApproval === undefined &&
      globalAnnouncement === undefined
    ) {
      return res.status(400).json({ error: 'Please specify at least one setting to update.' });
    }

    const settings = await updateDB((draft) => {
      if (!draft.settings || typeof draft.settings !== 'object' || Array.isArray(draft.settings)) {
        draft.settings = formatSettings({});
      }

      const changes = [];
      if (allowUserSectionCreation !== undefined) {
        draft.settings.allowUserSectionCreation = allowUserSectionCreation;
        changes.push(`allowUserSectionCreation=${allowUserSectionCreation}`);
      }
      if (maxSectionsPerUser !== undefined) {
        draft.settings.maxSectionsPerUser = maxSectionsPerUser;
        changes.push(`maxSectionsPerUser=${maxSectionsPerUser}`);
      }
      if (requireAccountApproval !== undefined) {
        draft.settings.requireAccountApproval = requireAccountApproval;
        changes.push(`requireAccountApproval=${requireAccountApproval}`);
      }
      if (cleanAnnouncement !== undefined) {
        draft.settings.globalAnnouncement = cleanAnnouncement;
        changes.push(
          cleanAnnouncement
            ? `broadcast="${cleanAnnouncement.slice(0, 60)}${cleanAnnouncement.length > 60 ? '...' : ''}"`
            : 'broadcast cleared'
        );
      }

      const onlyBroadcast =
        cleanAnnouncement !== undefined &&
        allowUserSectionCreation === undefined &&
        maxSectionsPerUser === undefined &&
        requireAccountApproval === undefined;

      appendAuditLog(
        draft,
        req.currentUser,
        onlyBroadcast ? 'update_broadcast' : 'update_settings',
        onlyBroadcast ? 'Global Broadcast' : 'Platform Settings',
        changes.join(', ')
      );

      return formatSettings(draft.settings);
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

  const sections = (db.sections || []).map(s =>
    formatAdminSection(s, usersById, members, reviewers)
  );

  res.json({ sections });
});

// PATCH /api/admin/sections/:id — Admin edits section announcement, approval rule, or rotates invite code
router.patch('/sections/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { announcement, requireApproval, rotateCode, rotateInviteCode } = req.body || {};

    let cleanAnnouncement;
    if (announcement !== undefined) {
      if (announcement !== null && typeof announcement !== 'string') {
        return res.status(400).json({ error: 'Announcement must be a string (0–500 characters).' });
      }
      cleanAnnouncement = typeof announcement === 'string' ? announcement.trim() : '';
      if (cleanAnnouncement.length > 500) {
        return res.status(400).json({ error: 'Announcement must be 500 characters or fewer.' });
      }
    }

    if (requireApproval !== undefined && typeof requireApproval !== 'boolean') {
      return res.status(400).json({ error: 'requireApproval must be a boolean.' });
    }
    if (rotateCode !== undefined && typeof rotateCode !== 'boolean') {
      return res.status(400).json({ error: 'rotateCode must be a boolean.' });
    }
    if (rotateInviteCode !== undefined && typeof rotateInviteCode !== 'boolean') {
      return res.status(400).json({ error: 'rotateInviteCode must be a boolean.' });
    }

    const shouldRotate = Boolean(rotateCode || rotateInviteCode);
    if (
      announcement === undefined &&
      requireApproval === undefined &&
      rotateCode === undefined &&
      rotateInviteCode === undefined
    ) {
      return res
        .status(400)
        .json({ error: 'Provide announcement, requireApproval, or rotateCode to update.' });
    }

    const updatedSection = await updateDB((draft) => {
      const section = (draft.sections || []).find(s => s && s.id === req.params.id);
      if (!section) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }

      const changes = [];
      if (cleanAnnouncement !== undefined) {
        section.announcement = cleanAnnouncement;
        changes.push(cleanAnnouncement ? 'updated announcement' : 'cleared announcement');
      }
      if (requireApproval !== undefined) {
        section.requireApproval = requireApproval;
        changes.push(`requireApproval=${requireApproval}`);
      }
      if (shouldRotate) {
        section.inviteCode = generateInviteCode(section.name, draft.sections);
        changes.push(`rotated code -> ${section.inviteCode}`);
      }

      section.updatedAt = new Date().toISOString();

      appendAuditLog(
        draft,
        req.currentUser,
        'update_section',
        section.name,
        changes.length > 0 ? changes.join(', ') : 'No changes'
      );

      const usersById = new Map((draft.users || []).map(u => [u.id, u]));
      const members = Array.isArray(draft.sectionMembers) ? draft.sectionMembers : [];
      const reviewers = Array.isArray(draft.reviewers) ? draft.reviewers : [];
      return formatAdminSection(section, usersById, members, reviewers);
    });

    res.json({ section: updatedSection });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin update section error:', err);
    res.status(status).json({ error: err.message || 'Failed to update section.' });
  }
});

// DELETE /api/admin/sections/:id — Safely delete section while preserving 100% of reviewers & Q&As
router.delete('/sections/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const sectionId = req.params.id;

    const preservedReviewers = await updateDB((draft) => {
      const idx = (draft.sections || []).findIndex(s => s && s.id === sectionId);
      if (idx === -1) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }

      const sectionName = draft.sections[idx].name;

      // CRITICAL DATA SAFETY: Never delete reviewers or Q&As — move them safely to Personal Library
      let preserved = 0;
      for (const reviewer of draft.reviewers || []) {
        if (reviewer && reviewer.sectionId === sectionId) {
          reviewer.sectionId = null;
          preserved += 1;
        }
      }

      for (const report of draft.questionReports || []) {
        if (report && report.sectionId === sectionId) {
          report.sectionId = null;
        }
      }

      draft.sectionMembers = (draft.sectionMembers || []).filter(
        m => m && m.sectionId !== sectionId
      );
      draft.sections.splice(idx, 1);

      appendAuditLog(
        draft,
        req.currentUser,
        'delete_section',
        sectionName,
        `Deleted section; preserved ${preserved} reviewer(s)`
      );

      return preserved;
    });

    res.json({ ok: true, preservedReviewers });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Admin delete section error:', err);
    res.status(status).json({ error: err.message || 'Failed to delete section.' });
  }
});

// GET /api/admin/audit-log — Read latest 100 admin audit entries
router.get('/audit-log', requireAuth, requireAdmin, (req, res) => {
  const db = loadDB();
  res.json({
    entries: Array.isArray(db.adminAuditLog) ? db.adminAuditLog : []
  });
});

module.exports = router;
