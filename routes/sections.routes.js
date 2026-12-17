const express = require('express');
const crypto = require('crypto');
const { loadDB, updateDB } = require('../storage/db');
const {
  requireAuth,
  getSectionMembership,
  isSectionOfficer,
  canPostInSection,
  requireSectionAccess,
  requireSectionOfficer
} = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

// Unambiguous uppercase alphanumeric set (excludes O, 0, I, 1)
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const FILLER_WORDS = new Set(['SECTION', 'CLASS', 'BLOCK', 'GROUP', 'BATCH', 'GRADE', 'YEAR', 'THE', 'OF']);

const joinSectionLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many section join attempts. Please wait a few minutes and try again.',
  keyGenerator: (req) =>
    req.currentUser
      ? `user:${req.currentUser.id}`
      : `ip:${req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'}`
});

function getUtcDateString(offsetDays = 0) {
  const now = new Date();
  const utcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays);
  return new Date(utcMs).toISOString().slice(0, 10);
}

function getEffectiveStreakDays(userStat) {
  if (!userStat || !userStat.currentStreakDays || !userStat.lastStudyDate) return 0;
  const lastDate = String(userStat.lastStudyDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDate)) return 0;
  const yesterday = getUtcDateString(-1);
  if (lastDate >= yesterday) {
    return Math.max(0, Math.floor(Number(userStat.currentStreakDays) || 0));
  }
  return 0;
}

function randomCodeChars(length) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return out;
}

function deriveCodePrefix(sectionName) {
  const raw = typeof sectionName === 'string' ? sectionName.toUpperCase() : '';
  const tokens = raw.split(/[^A-Z0-9]+/).filter(Boolean);
  const meaningful = tokens.filter((t) => !FILLER_WORDS.has(t));
  const pool = meaningful.length > 0 ? meaningful : tokens;

  const sanitize = (str) =>
    str
      .replace(/[01OI]/g, '')
      .replace(/[^A-Z2-9]/g, '');

  // Prefer a short section-like token with a digit (e.g., "3B", "2A", "4C")
  for (let i = pool.length - 1; i >= 0; i--) {
    const clean = sanitize(pool[i]);
    if (clean.length >= 2 && clean.length <= 4 && /\d/.test(clean)) {
      return clean;
    }
  }

  // Otherwise use the last short meaningful token or first 3 unambiguous chars
  for (let i = pool.length - 1; i >= 0; i--) {
    const clean = sanitize(pool[i]);
    if (clean.length >= 2 && clean.length <= 3) {
      return clean;
    }
  }

  if (pool.length > 0) {
    const clean = sanitize(pool[0]).slice(0, 3);
    if (clean.length >= 2) {
      return clean;
    }
  }

  return 'SEC';
}

function generateInviteCode(sectionName, existingSections) {
  const sectionsList = Array.isArray(existingSections)
    ? existingSections
    : (loadDB().sections || []);
  const used = new Set(
    sectionsList
      .map((s) => (s && s.inviteCode ? String(s.inviteCode).trim().toUpperCase() : ''))
      .filter(Boolean)
  );

  const prefix = deriveCodePrefix(sectionName);

  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = `${prefix}-${randomCodeChars(4)}`;
    if (!used.has(candidate)) return candidate;
  }

  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = `${prefix}-${randomCodeChars(6)}`;
    if (!used.has(candidate)) return candidate;
  }

  // Guaranteed unique fallback
  let suffix = randomCodeChars(8);
  while (used.has(`${prefix}-${suffix}`)) {
    suffix = randomCodeChars(8);
  }
  return `${prefix}-${suffix}`;
}

function validateCustomInviteCode(raw) {
  if (typeof raw !== 'string') {
    return { error: 'Invite code must be a string of 4–20 alphanumeric or dash characters.' };
  }
  const normalized = raw.trim().toUpperCase();
  if (
    normalized.length < 4 ||
    normalized.length > 20 ||
    !/^[A-Z0-9-]+$/.test(normalized) ||
    !/[A-Z0-9]/.test(normalized)
  ) {
    return { error: 'Invite code must be 4–20 alphanumeric or dash characters.' };
  }
  return { code: normalized };
}

function formatSectionForUser(db, user, section) {
  const members = Array.isArray(db.sectionMembers) ? db.sectionMembers : [];
  const reviewers = Array.isArray(db.reviewers) ? db.reviewers : [];
  const membership = getSectionMembership(db, user.id, section.id);

  let memberCount = 0;
  let pendingMemberCount = 0;
  for (const m of members) {
    if (m.sectionId !== section.id) continue;
    if (m.status === 'approved') memberCount++;
    else if (m.status === 'pending') pendingMemberCount++;
  }

  let myRole = 'member';
  if (user.role === 'admin') {
    myRole = 'admin';
  } else if (membership && membership.status === 'approved' && membership.role === 'officer') {
    myRole = 'officer';
  } else if (membership && membership.status === 'approved' && membership.role === 'contributor') {
    myRole = 'contributor';
  }

  const canManage = user.role === 'admin' || myRole === 'officer';
  const canPost = canPostInSection(db, user, section.id);
  const isCreator = section.createdBy === user.id;

  const sectionRevs = reviewers.filter((r) => r.sectionId === section.id);
  const hiddenReviewerCount = sectionRevs.filter((r) => Boolean(r.isHidden)).length;
  const reviewerCount = canManage
    ? sectionRevs.length
    : sectionRevs.length - hiddenReviewerCount;

  const result = {
    id: section.id,
    name: section.name,
    school: section.school || '',
    description: section.description || '',
    announcement: section.announcement || '',
    requireApproval: Boolean(section.requireApproval),
    createdBy: section.createdBy,
    isCreator,
    createdAt: section.createdAt,
    updatedAt: section.updatedAt || section.createdAt,
    memberCount,
    pendingMemberCount,
    reviewerCount,
    myRole,
    canPost,
    showOnLeaderboard: membership ? membership.showOnLeaderboard !== false : true
  };

  if (canManage) {
    result.inviteCode = section.inviteCode;
    result.hiddenReviewerCount = hiddenReviewerCount;
  }

  return result;
}

function getSectionReviewerContext(db, sectionId) {
  const reviewers = Array.isArray(db.reviewers) ? db.reviewers : [];
  const allReviewerIds = new Set();
  const sectionReviewers = [];
  const sectionReviewerIds = new Set();

  for (const r of reviewers) {
    allReviewerIds.add(r.id);
    if (r.sectionId === sectionId) {
      sectionReviewers.push(r);
      sectionReviewerIds.add(r.id);
    }
  }

  return { sectionReviewers, sectionReviewerIds, allReviewerIds };
}

function isAttemptInSection(attempt, sectionId, sectionReviewerIds, allReviewerIds) {
  if (!attempt) return false;
  if (attempt.reviewerId && sectionReviewerIds.has(attempt.reviewerId)) {
    return true;
  }
  if ((!attempt.reviewerId || !allReviewerIds.has(attempt.reviewerId)) && attempt.sectionId === sectionId) {
    return true;
  }
  return false;
}

function computeSectionLeaderboard(db, section, currentUser, { period = 'week', sort = 'xp', limit = 50 } = {}) {
  const validPeriod = ['week', 'month', 'all'].includes(period) ? period : 'week';
  const validSort = ['xp', 'questions', 'mastery', 'streak'].includes(sort) ? sort : 'xp';

  const users = Array.isArray(db.users) ? db.users : [];
  const usersById = new Map(users.map((u) => [u.id, u]));
  const members = Array.isArray(db.sectionMembers) ? db.sectionMembers : [];
  const attempts = Array.isArray(db.studyAttempts) ? db.studyAttempts : [];
  const scores = db.scores && typeof db.scores === 'object' ? db.scores : {};
  const userStats = db.userStats && typeof db.userStats === 'object' ? db.userStats : {};

  const { sectionReviewers, sectionReviewerIds, allReviewerIds } = getSectionReviewerContext(db, section.id);

  const nowMs = Date.now();
  let cutoffMs = 0;
  if (validPeriod === 'week') {
    cutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  } else if (validPeriod === 'month') {
    cutoffMs = nowMs - 30 * 24 * 60 * 60 * 1000;
  }

  // Gather all approved section members whose accounts still exist and are active
  const approvedMembers = [];
  const participantMap = new Map();

  for (const m of members) {
    if (m.sectionId !== section.id || m.status !== 'approved') continue;
    const u = usersById.get(m.userId);
    if (!u || (u.status && u.status !== 'approved')) continue;
    approvedMembers.push(m);
    participantMap.set(u.id, {
      user: u,
      showOnLeaderboard: m.showOnLeaderboard !== false,
      role: u.role === 'admin' ? 'admin' : m.role
    });
  }

  // Filter attempts strictly to reviewers in this section, and collect any Platform Admin with attempts here
  const sectionPeriodAttempts = [];
  for (const attempt of attempts) {
    if (!isAttemptInSection(attempt, section.id, sectionReviewerIds, allReviewerIds)) continue;

    // Also include Platform Admin if they have attempts in this section
    if (attempt.userId && !participantMap.has(attempt.userId)) {
      const u = usersById.get(attempt.userId);
      if (u && u.role === 'admin' && (!u.status || u.status === 'approved')) {
        participantMap.set(u.id, {
          user: u,
          showOnLeaderboard: true,
          role: 'admin'
        });
      }
    }

    const rawTime = attempt.createdAt || attempt.completedAt || attempt.timestamp || '';
    const ts = Date.parse(rawTime);
    if (validPeriod === 'all' || (Number.isFinite(ts) && ts >= cutoffMs)) {
      sectionPeriodAttempts.push(attempt);
    }
  }

  // Aggregate period attempt stats per participant
  const attemptAgg = new Map();
  for (const attempt of sectionPeriodAttempts) {
    if (!attempt.userId || !participantMap.has(attempt.userId)) continue;
    let agg = attemptAgg.get(attempt.userId);
    if (!agg) {
      agg = { xp: 0, questionsReviewed: 0, sessionsCompleted: 0, durationSeconds: 0 };
      attemptAgg.set(attempt.userId, agg);
    }
    agg.xp += Number(attempt.xpEarned) || 0;
    agg.questionsReviewed += Number(attempt.answeredCount) || 0;
    agg.sessionsCompleted += 1;
    agg.durationSeconds += Number(attempt.durationSeconds) || 0;
  }

  const isViewerAdmin = currentUser && currentUser.role === 'admin';
  const rows = [];

  for (const [uid, info] of participantMap.entries()) {
    const agg = attemptAgg.get(uid) || { xp: 0, questionsReviewed: 0, sessionsCompleted: 0, durationSeconds: 0 };
    const userScores = scores[uid] && typeof scores[uid] === 'object' ? scores[uid] : {};

    let masterySum = 0;
    let scoredCount = 0;
    let examsMastered = 0;

    for (const revId of sectionReviewerIds) {
      const sc = userScores[revId];
      if (sc && typeof sc.pct === 'number' && Number.isFinite(sc.pct)) {
        masterySum += sc.pct;
        scoredCount += 1;
        if (sc.pct >= 80) {
          examsMastered += 1;
        }
      }
    }

    const avgMasteryPct = scoredCount > 0 ? Math.round(masterySum / scoredCount) : 0;
    const currentStreakDays = getEffectiveStreakDays(userStats[uid]);
    const isMe = Boolean(currentUser && uid === currentUser.id);
    const isMasked = !info.showOnLeaderboard && !isMe && !isViewerAdmin;
    const realDisplayName = info.user.displayName || info.user.username;

    rows.push({
      _uid: uid,
      userId: isMasked ? null : uid,
      displayName: isMasked ? 'Anonymous Reviewer' : realDisplayName,
      username: isMasked ? null : info.user.username,
      role: info.role,
      isAnonymous: isMasked,
      isMe,
      showOnLeaderboard: info.showOnLeaderboard,
      xp: agg.xp,
      questionsReviewed: agg.questionsReviewed,
      sessionsCompleted: agg.sessionsCompleted,
      studyMinutes: Math.round(agg.durationSeconds / 60),
      avgMasteryPct,
      examsMastered,
      currentStreakDays
    });
  }

  rows.sort((a, b) => {
    let diff = 0;
    if (validSort === 'xp') diff = b.xp - a.xp;
    else if (validSort === 'questions') diff = b.questionsReviewed - a.questionsReviewed;
    else if (validSort === 'mastery') diff = b.avgMasteryPct - a.avgMasteryPct;
    else if (validSort === 'streak') diff = b.currentStreakDays - a.currentStreakDays;

    if (diff !== 0) return diff;
    if (b.xp !== a.xp) return b.xp - a.xp;
    if (b.questionsReviewed !== a.questionsReviewed) return b.questionsReviewed - a.questionsReviewed;
    if (b.avgMasteryPct !== a.avgMasteryPct) return b.avgMasteryPct - a.avgMasteryPct;

    const nameDiff = a.displayName.localeCompare(b.displayName);
    if (nameDiff !== 0) return nameDiff;
    return a._uid.localeCompare(b._uid);
  });

  let myRank = null;
  let activeThisPeriod = 0;
  let totalQuestionsReviewed = 0;

  const ranked = rows.map((row, idx) => {
    const { _uid, ...clean } = row;
    const entry = { rank: idx + 1, ...clean };
    if (entry.sessionsCompleted > 0) activeThisPeriod += 1;
    totalQuestionsReviewed += entry.questionsReviewed;
    if (currentUser && _uid === currentUser.id) {
      myRank = entry;
    }
    return entry;
  });

  const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 50;

  return {
    entries: ranked.slice(0, safeLimit),
    myRank,
    sectionSummary: {
      id: section.id,
      name: section.name,
      school: section.school || '',
      memberCount: approvedMembers.length,
      activeThisPeriod,
      totalQuestionsReviewed,
      reviewerCount: sectionReviewers.length
    },
    period: validPeriod,
    sort: validSort
  };
}

// GET /api/sections — List user's accessible sections, pending requests, and creation flag
router.get('/', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;
  const allSections = Array.isArray(db.sections) ? db.sections : [];
  const allMembers = Array.isArray(db.sectionMembers) ? db.sectionMembers : [];

  let accessibleSections;
  if (user.role === 'admin') {
    accessibleSections = allSections;
  } else {
    const approvedIds = new Set(
      allMembers
        .filter((m) => m.userId === user.id && m.status === 'approved')
        .map((m) => m.sectionId)
    );
    accessibleSections = allSections.filter((s) => approvedIds.has(s.id));
  }

  const sections = accessibleSections.map((s) => formatSectionForUser(db, user, s));

  const sectionsById = new Map(allSections.map((s) => [s.id, s]));
  const pendingSections =
    user.role === 'admin'
      ? []
      : allMembers
          .filter((m) => m.userId === user.id && m.status === 'pending' && sectionsById.has(m.sectionId))
          .map((m) => {
            const sec = sectionsById.get(m.sectionId);
            return {
              id: sec.id,
              name: sec.name,
              school: sec.school || '',
              joinedAt: m.joinedAt
            };
          });

  const canCreateSection =
    user.role === 'admin' || Boolean(db.settings?.allowUserSectionCreation !== false);

  res.json({ sections, pendingSections, canCreateSection });
});

// POST /api/sections — Create a new section and assign creator as approved Section Officer
router.post('/', requireAuth, async (req, res) => {
  try {
    const user = req.currentUser;
    const currentDb = loadDB();
    if (user.role !== 'admin' && currentDb.settings?.allowUserSectionCreation === false) {
      return res.status(403).json({
        error: 'Section creation is currently disabled by the Platform Administrator.'
      });
    }

    const { name, school, description, requireApproval, customInviteCode } = req.body || {};

    if (typeof name !== 'string') {
      return res.status(400).json({ error: 'Section name is required (2–80 characters).' });
    }
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 80) {
      return res.status(400).json({ error: 'Section name must be 2–80 characters.' });
    }

    if (school !== undefined && school !== null && typeof school !== 'string') {
      return res.status(400).json({ error: 'School name must be a string (0–120 characters).' });
    }
    const cleanSchool = typeof school === 'string' ? school.trim() : '';
    if (cleanSchool.length > 120) {
      return res.status(400).json({ error: 'School name must be 120 characters or fewer.' });
    }

    if (description !== undefined && description !== null && typeof description !== 'string') {
      return res.status(400).json({ error: 'Description must be a string (0–300 characters).' });
    }
    const cleanDescription = typeof description === 'string' ? description.trim() : '';
    if (cleanDescription.length > 300) {
      return res.status(400).json({ error: 'Description must be 300 characters or fewer.' });
    }

    let normalizedCustomCode = null;
    if (customInviteCode !== undefined && customInviteCode !== null && String(customInviteCode).trim() !== '') {
      const codeCheck = validateCustomInviteCode(customInviteCode);
      if (codeCheck.error) {
        return res.status(400).json({ error: codeCheck.error });
      }
      normalizedCustomCode = codeCheck.code;
    }

    const section = await updateDB((draft) => {
      if (!Array.isArray(draft.sections)) draft.sections = [];
      if (!Array.isArray(draft.sectionMembers)) draft.sectionMembers = [];

      const allowCreation = draft.settings?.allowUserSectionCreation !== false;
      if (user.role !== 'admin' && !allowCreation) {
        const err = new Error('Section creation is currently disabled by the Platform Administrator.');
        err.status = 403;
        throw err;
      }

      if (user.role !== 'admin') {
        const maxSections =
          Number.isInteger(draft.settings?.maxSectionsPerUser) && draft.settings.maxSectionsPerUser > 0
            ? draft.settings.maxSectionsPerUser
            : 5;
        const createdCount = draft.sections.filter((s) => s.createdBy === user.id).length;
        if (createdCount >= maxSections) {
          const err = new Error(`You have reached the maximum limit of ${maxSections} created sections.`);
          err.status = 400;
          throw err;
        }
      }

      let inviteCode;
      if (normalizedCustomCode) {
        const collision = draft.sections.some(
          (s) => String(s.inviteCode || '').trim().toUpperCase() === normalizedCustomCode
        );
        if (collision) {
          const err = new Error('That invite code is already taken. Please choose another.');
          err.status = 409;
          throw err;
        }
        inviteCode = normalizedCustomCode;
      } else {
        inviteCode = generateInviteCode(cleanName, draft.sections);
      }

      const now = new Date().toISOString();
      const newSection = {
        id: 'sec-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        name: cleanName,
        school: cleanSchool,
        description: cleanDescription,
        announcement: '',
        inviteCode,
        requireApproval: Boolean(requireApproval),
        createdBy: user.id,
        createdAt: now,
        updatedAt: now
      };

      const officerMembership = {
        id: 'mem-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        sectionId: newSection.id,
        userId: user.id,
        role: 'officer',
        status: 'approved',
        showOnLeaderboard: true,
        joinedAt: now
      };

      draft.sections.push(newSection);
      draft.sectionMembers.push(officerMembership);

      return formatSectionForUser(draft, user, newSection);
    });

    res.status(201).json({ section });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Create section error:', err);
    res.status(status).json({ error: err.message || 'Failed to create section.' });
  }
});

// POST /api/sections/join — Join a section using an invite code
router.post('/join', requireAuth, joinSectionLimiter, async (req, res) => {
  try {
    const user = req.currentUser;
    const { inviteCode } = req.body || {};
    const cleanCode = typeof inviteCode === 'string' ? inviteCode.trim().toUpperCase() : '';

    if (!cleanCode) {
      return res.status(400).json({ error: 'Please enter a section invite code.' });
    }

    const result = await updateDB((draft, { skipSave }) => {
      if (!Array.isArray(draft.sections)) draft.sections = [];
      if (!Array.isArray(draft.sectionMembers)) draft.sectionMembers = [];

      const section = draft.sections.find(
        (s) => String(s.inviteCode || '').trim().toUpperCase() === cleanCode
      );
      if (!section) {
        const err = new Error('Invalid invite code. Please check with your section officer.');
        err.status = 404;
        throw err;
      }

      const existing = draft.sectionMembers.find(
        (m) => m.sectionId === section.id && m.userId === user.id
      );

      if (existing && existing.status === 'approved') {
        skipSave();
        return {
          httpStatus: 200,
          body: {
            ok: true,
            alreadyMember: true,
            status: 'approved',
            section: formatSectionForUser(draft, user, section)
          }
        };
      }

      if (existing && existing.status === 'pending') {
        skipSave();
        return {
          httpStatus: 200,
          body: {
            ok: true,
            alreadyMember: false,
            status: 'pending',
            message: 'Your join request is awaiting approval.'
          }
        };
      }

      const status =
        user.role === 'admin' ? 'approved' : (section.requireApproval ? 'pending' : 'approved');
      const now = new Date().toISOString();

      draft.sectionMembers.push({
        id: 'mem-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        sectionId: section.id,
        userId: user.id,
        role: 'member',
        status,
        showOnLeaderboard: true,
        joinedAt: now
      });

      return {
        httpStatus: 201,
        body: {
          ok: true,
          status,
          section: {
            id: section.id,
            name: section.name,
            school: section.school || '',
            description: section.description || ''
          }
        }
      };
    });

    res.status(result.httpStatus).json(result.body);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Join section error:', err);
    res.status(status).json({ error: err.message || 'Failed to join section.' });
  }
});

// PATCH /api/sections/:id — Update section details, announcement, approval setting, or invite code
router.patch('/:id', requireAuth, requireSectionOfficer, async (req, res) => {
  try {
    const user = req.currentUser;
    const sectionId = req.params.id;
    const {
      name,
      school,
      description,
      announcement,
      requireApproval,
      rotateInviteCode,
      customInviteCode
    } = req.body || {};

    let cleanName;
    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
        return res.status(400).json({ error: 'Section name must be 2–80 characters.' });
      }
      cleanName = name.trim();
    }

    let cleanSchool;
    if (school !== undefined) {
      if (school !== null && typeof school !== 'string') {
        return res.status(400).json({ error: 'School name must be a string (0–120 characters).' });
      }
      cleanSchool = typeof school === 'string' ? school.trim() : '';
      if (cleanSchool.length > 120) {
        return res.status(400).json({ error: 'School name must be 120 characters or fewer.' });
      }
    }

    let cleanDescription;
    if (description !== undefined) {
      if (description !== null && typeof description !== 'string') {
        return res.status(400).json({ error: 'Description must be a string (0–300 characters).' });
      }
      cleanDescription = typeof description === 'string' ? description.trim() : '';
      if (cleanDescription.length > 300) {
        return res.status(400).json({ error: 'Description must be 300 characters or fewer.' });
      }
    }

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

    let normalizedCustomCode;
    if (customInviteCode !== undefined && customInviteCode !== null) {
      const codeStr = typeof customInviteCode === 'string' ? customInviteCode.trim() : null;
      if (codeStr === '' && Boolean(rotateInviteCode)) {
        normalizedCustomCode = undefined;
      } else {
        const codeCheck = validateCustomInviteCode(customInviteCode);
        if (codeCheck.error) {
          return res.status(400).json({ error: codeCheck.error });
        }
        normalizedCustomCode = codeCheck.code;
      }
    }

    const updatedSection = await updateDB((draft) => {
      const section = (draft.sections || []).find((s) => s.id === sectionId);
      if (!section) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }
      if (!isSectionOfficer(draft, user, section.id)) {
        const err = new Error('Forbidden: Section Officer or Platform Admin privileges required.');
        err.status = 403;
        throw err;
      }

      if (cleanName !== undefined) section.name = cleanName;
      if (cleanSchool !== undefined) section.school = cleanSchool;
      if (cleanDescription !== undefined) section.description = cleanDescription;
      if (cleanAnnouncement !== undefined) section.announcement = cleanAnnouncement;
      if (requireApproval !== undefined) section.requireApproval = Boolean(requireApproval);

      if (normalizedCustomCode !== undefined) {
        const collision = draft.sections.some(
          (s) =>
            s.id !== section.id &&
            String(s.inviteCode || '').trim().toUpperCase() === normalizedCustomCode
        );
        if (collision) {
          const err = new Error('That invite code is already taken. Please choose another.');
          err.status = 409;
          throw err;
        }
        section.inviteCode = normalizedCustomCode;
      } else if (Boolean(rotateInviteCode)) {
        section.inviteCode = generateInviteCode(section.name, draft.sections);
      }

      section.updatedAt = new Date().toISOString();
      return formatSectionForUser(draft, user, section);
    });

    res.status(200).json({ section: updatedSection });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Update section error:', err);
    res.status(status).json({ error: err.message || 'Failed to update section.' });
  }
});

// DELETE /api/sections/:id — Delete section while preserving 100% of reviewers and Q&As
router.delete('/:id', requireAuth, requireSectionOfficer, async (req, res) => {
  try {
    const user = req.currentUser;
    const sectionId = req.params.id;

    await updateDB((draft) => {
      const idx = (draft.sections || []).findIndex((s) => s.id === sectionId);
      if (idx === -1) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }
      if (!isSectionOfficer(draft, user, sectionId)) {
        const err = new Error('Forbidden: Section Officer or Platform Admin privileges required.');
        err.status = 403;
        throw err;
      }

      // CRITICAL DATA SAFETY: Never delete reviewers or Q&As — move them safely to Personal Library
      for (const reviewer of draft.reviewers || []) {
        if (reviewer.sectionId === sectionId) {
          reviewer.sectionId = null;
        }
      }

      // Clear stale section reference on reports for preserved reviewers
      for (const report of draft.questionReports || []) {
        if (report.sectionId === sectionId) {
          report.sectionId = null;
        }
      }

      // Remove memberships for this section and remove the section itself
      draft.sectionMembers = (draft.sectionMembers || []).filter((m) => m.sectionId !== sectionId);
      draft.sections.splice(idx, 1);
    });

    res.status(200).json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Delete section error:', err);
    res.status(status).json({ error: err.message || 'Failed to delete section.' });
  }
});

// GET /api/sections/:id/members — List approved & pending members of this section with section stats
router.get('/:id/members', requireAuth, requireSectionOfficer, (req, res) => {
  const db = loadDB();
  const sectionId = req.params.id;
  const usersById = new Map((db.users || []).map((u) => [u.id, u]));
  const { sectionReviewerIds, allReviewerIds } = getSectionReviewerContext(db, sectionId);

  // Aggregate section-scoped activity per user
  const statsByUser = new Map();
  for (const attempt of db.studyAttempts || []) {
    if (!attempt.userId) continue;
    if (!isAttemptInSection(attempt, sectionId, sectionReviewerIds, allReviewerIds)) continue;

    let entry = statsByUser.get(attempt.userId);
    if (!entry) {
      entry = { questionsReviewed: 0, sessionsCompleted: 0, totalXp: 0 };
      statsByUser.set(attempt.userId, entry);
    }
    entry.questionsReviewed += Number(attempt.answeredCount) || 0;
    entry.sessionsCompleted += 1;
    entry.totalXp += Number(attempt.xpEarned) || 0;
  }

  const members = [];
  for (const m of db.sectionMembers || []) {
    if (m.sectionId !== sectionId) continue;
    const user = usersById.get(m.userId);
    if (!user) continue;

    const st = statsByUser.get(m.userId) || { questionsReviewed: 0, sessionsCompleted: 0, totalXp: 0 };
    members.push({
      userId: m.userId,
      username: user.username,
      displayName: user.displayName || user.username,
      platformRole: user.role,
      role: m.role,
      status: m.status,
      showOnLeaderboard: m.showOnLeaderboard !== false,
      joinedAt: m.joinedAt,
      questionsReviewed: st.questionsReviewed,
      sessionsCompleted: st.sessionsCompleted,
      totalXp: st.totalXp
    });
  }

  // Sort: pending requests first, then officers, then alphabetical by displayName
  members.sort((a, b) => {
    const statusOrder = (s) => (s === 'pending' ? 0 : 1);
    const sDiff = statusOrder(a.status) - statusOrder(b.status);
    if (sDiff !== 0) return sDiff;

    const roleOrder = (r) => (r === 'officer' ? 0 : r === 'contributor' ? 1 : 2);
    const rDiff = roleOrder(a.role) - roleOrder(b.role);
    if (rDiff !== 0) return rDiff;

    return a.displayName.localeCompare(b.displayName);
  });

  res.json({ members });
});

// PATCH /api/sections/:id/members/:userId — Approve/pend or promote/demote member within this section
router.patch('/:id/members/:userId', requireAuth, requireSectionOfficer, async (req, res) => {
  try {
    const caller = req.currentUser;
    const sectionId = req.params.id;
    const targetUserId = req.params.userId;
    const { role, status } = req.body || {};

    if (role !== undefined && !['member', 'contributor', 'officer'].includes(role)) {
      return res.status(400).json({ error: 'Section role must be member, contributor, or officer.' });
    }
    if (status !== undefined && !['approved', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'Membership status must be approved or pending.' });
    }
    if (role === undefined && status === undefined) {
      return res.status(400).json({ error: 'Please specify a role or status to update.' });
    }

    const updatedMember = await updateDB((draft) => {
      const section = (draft.sections || []).find((s) => s.id === sectionId);
      if (!section) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }
      if (!isSectionOfficer(draft, caller, sectionId)) {
        const err = new Error('Forbidden: Section Officer or Platform Admin privileges required.');
        err.status = 403;
        throw err;
      }

      const membership = (draft.sectionMembers || []).find(
        (m) => m.sectionId === sectionId && m.userId === targetUserId
      );
      if (!membership) {
        const err = new Error('Section member not found.');
        err.status = 404;
        throw err;
      }

      // Prevent last officer from demoting/pending themselves unless Platform Admin
      if (targetUserId === caller.id && caller.role !== 'admin') {
        const nextRole = role !== undefined ? role : membership.role;
        const nextStatus = status !== undefined ? status : membership.status;
        if (nextRole !== 'officer' || nextStatus !== 'approved') {
          const otherOfficers = (draft.sectionMembers || []).filter(
            (m) =>
              m.sectionId === sectionId &&
              m.status === 'approved' &&
              m.role === 'officer' &&
              m.userId !== targetUserId
          ).length;
          if (otherOfficers === 0) {
            const err = new Error(
              'You cannot demote yourself as the last officer of this section. Promote another officer first.'
            );
            err.status = 400;
            throw err;
          }
        }
      }

      if (role !== undefined) membership.role = role;
      if (status !== undefined) membership.status = status;
      membership.updatedAt = new Date().toISOString();

      const targetUser = (draft.users || []).find((u) => u.id === targetUserId);
      return {
        userId: membership.userId,
        username: targetUser ? targetUser.username : null,
        displayName: targetUser ? (targetUser.displayName || targetUser.username) : null,
        platformRole: targetUser ? targetUser.role : 'user',
        role: membership.role,
        status: membership.status,
        showOnLeaderboard: membership.showOnLeaderboard !== false,
        joinedAt: membership.joinedAt
      };
    });

    res.status(200).json({ member: updatedMember });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Update section member error:', err);
    res.status(status).json({ error: err.message || 'Failed to update section member.' });
  }
});

// DELETE /api/sections/:id/members/:userId — Remove a member from this section
router.delete('/:id/members/:userId', requireAuth, requireSectionOfficer, async (req, res) => {
  try {
    const caller = req.currentUser;
    const sectionId = req.params.id;
    const targetUserId = req.params.userId;

    if (targetUserId === caller.id) {
      return res.status(400).json({
        error: 'You cannot remove yourself. Use the Leave Section option instead.'
      });
    }

    await updateDB((draft) => {
      const section = (draft.sections || []).find((s) => s.id === sectionId);
      if (!section) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }
      if (!isSectionOfficer(draft, caller, sectionId)) {
        const err = new Error('Forbidden: Section Officer or Platform Admin privileges required.');
        err.status = 403;
        throw err;
      }

      const targetUser = (draft.users || []).find((u) => u.id === targetUserId);
      if (targetUser && targetUser.role === 'admin' && caller.role !== 'admin') {
        const err = new Error('Section officers cannot remove a Platform Administrator.');
        err.status = 403;
        throw err;
      }

      const idx = (draft.sectionMembers || []).findIndex(
        (m) => m.sectionId === sectionId && m.userId === targetUserId
      );
      if (idx === -1) {
        const err = new Error('Section member not found.');
        err.status = 404;
        throw err;
      }

      draft.sectionMembers.splice(idx, 1);
    });

    res.status(200).json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Remove section member error:', err);
    res.status(status).json({ error: err.message || 'Failed to remove section member.' });
  }
});

// POST /api/sections/:id/leave — Leave a section (guards against abandoning members with no officer)
router.post('/:id/leave', requireAuth, async (req, res) => {
  try {
    const user = req.currentUser;
    const sectionId = req.params.id;

    await updateDB((draft) => {
      const section = (draft.sections || []).find((s) => s.id === sectionId);
      if (!section) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }

      const members = draft.sectionMembers || [];
      const idx = members.findIndex((m) => m.sectionId === sectionId && m.userId === user.id);
      if (idx === -1) {
        const err = new Error('You are not a member of this section.');
        err.status = 404;
        throw err;
      }

      const membership = members[idx];
      if (membership.status === 'approved' && membership.role === 'officer') {
        const otherMembers = members.filter(
          (m) => m.sectionId === sectionId && m.userId !== user.id
        );
        const otherApprovedOfficers = otherMembers.filter(
          (m) => m.status === 'approved' && m.role === 'officer'
        );
        if (otherMembers.length > 0 && otherApprovedOfficers.length === 0) {
          const err = new Error(
            'You are the only remaining officer of this section. Promote another member to officer before leaving.'
          );
          err.status = 400;
          throw err;
        }
      }

      draft.sectionMembers.splice(idx, 1);
    });

    res.status(200).json({ ok: true });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Leave section error:', err);
    res.status(status).json({ error: err.message || 'Failed to leave section.' });
  }
});

// PATCH /api/sections/:id/leaderboard-privacy — Opt in or out of visible display name on section leaderboard
router.patch('/:id/leaderboard-privacy', requireAuth, requireSectionAccess, async (req, res) => {
  try {
    const user = req.currentUser;
    const sectionId = req.params.id;
    const { showOnLeaderboard } = req.body || {};

    if (typeof showOnLeaderboard !== 'boolean') {
      return res.status(400).json({ error: 'showOnLeaderboard must be a boolean.' });
    }

    const updatedFlag = await updateDB((draft) => {
      if (!Array.isArray(draft.sectionMembers)) draft.sectionMembers = [];
      const section = (draft.sections || []).find((s) => s.id === sectionId);
      if (!section) {
        const err = new Error('Section not found.');
        err.status = 404;
        throw err;
      }

      let membership = draft.sectionMembers.find(
        (m) => m.sectionId === sectionId && m.userId === user.id
      );

      if (!membership) {
        if (user.role === 'admin') {
          membership = {
            id: 'mem-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
            sectionId,
            userId: user.id,
            role: 'officer',
            status: 'approved',
            showOnLeaderboard,
            joinedAt: new Date().toISOString()
          };
          draft.sectionMembers.push(membership);
          return membership.showOnLeaderboard;
        }
        const err = new Error('Section membership not found.');
        err.status = 404;
        throw err;
      }

      membership.showOnLeaderboard = showOnLeaderboard;
      membership.updatedAt = new Date().toISOString();
      return membership.showOnLeaderboard;
    });

    res.status(200).json({ ok: true, showOnLeaderboard: updatedFlag });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('Leaderboard privacy update error:', err);
    res.status(status).json({ error: err.message || 'Failed to update leaderboard privacy.' });
  }
});

// GET /api/sections/:id/leaderboard — Section-scoped leaderboard with period, sort, and privacy masking
router.get('/:id/leaderboard', requireAuth, requireSectionAccess, (req, res) => {
  const db = loadDB();
  const period = typeof req.query.period === 'string' ? req.query.period.trim().toLowerCase() : 'week';
  const sort = typeof req.query.sort === 'string' ? req.query.sort.trim().toLowerCase() : 'xp';

  const result = computeSectionLeaderboard(db, req.section, req.currentUser, {
    period,
    sort,
    limit: 50
  });

  res.json(result);
});

// Export shared helpers on router for reuse in dashboard.routes.js
router.generateInviteCode = generateInviteCode;
router.getEffectiveStreakDays = getEffectiveStreakDays;
router.computeSectionLeaderboard = computeSectionLeaderboard;

module.exports = router;
