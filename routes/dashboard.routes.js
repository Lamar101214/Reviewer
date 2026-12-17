const express = require('express');
const { loadDB } = require('../storage/db');
const {
  requireAuth,
  getSectionMembership,
  isSectionMember,
  isSectionOfficer
} = require('../middleware/auth');
const sectionsRouter = require('./sections.routes');

const router = express.Router();

const { computeSectionLeaderboard, getEffectiveStreakDays } = sectionsRouter;

function canAccessReviewerContent(db, user, reviewer) {
  if (!user || !reviewer) return false;
  if (user.role === 'admin') return true;
  if (reviewer.ownerId === user.id) return true;

  if (reviewer.sectionId) {
    if (!isSectionMember(db, user, reviewer.sectionId)) return false;
    if (isSectionOfficer(db, user, reviewer.sectionId)) return true;
    if (reviewer.distributionPasswordHash) {
      const userUnlocks = db.unlockedAccess?.[user.id] || {};
      return Boolean(userUnlocks[reviewer.id]);
    }
    return true;
  }

  if (!reviewer.isDistributed) return false;
  const userUnlocks = db.unlockedAccess?.[user.id] || {};
  return Boolean(userUnlocks[reviewer.id]);
}

function isReviewerVisibleToUser(db, user, reviewer) {
  if (!user || !reviewer) return false;
  if (user.role === 'admin') return true;
  if (reviewer.ownerId === user.id) return true;
  if (reviewer.sectionId) {
    return isSectionMember(db, user, reviewer.sectionId);
  }
  return Boolean(reviewer.isDistributed);
}

function formatDashboardReviewerSummary(db, user, reviewer, sectionsById, attemptStatsByReviewer) {
  const unlocked = canAccessReviewerContent(db, user, reviewer);
  const userScores = db.scores?.[user.id] || {};
  const bestScore = userScores[reviewer.id] || null;
  const section = reviewer.sectionId ? sectionsById.get(reviewer.sectionId) || null : null;
  const attStat = attemptStatsByReviewer.get(reviewer.id) || { count: 0, lastAt: null };

  // Summary metadata ONLY — NEVER leak questions or distributionPasswordHash
  return {
    id: reviewer.id,
    title: reviewer.title,
    subject: reviewer.subject,
    ownerId: reviewer.ownerId,
    ownerUsername: reviewer.ownerUsername,
    sectionId: reviewer.sectionId || null,
    sectionName: section ? section.name : null,
    category: reviewer.category || 'General',
    isPinned: Boolean(reviewer.isPinned),
    isDistributed: Boolean(reviewer.isDistributed),
    hasPasswordLock: Boolean(reviewer.distributionPasswordHash),
    isUnlocked: unlocked,
    canEdit:
      user.role === 'admin' ||
      reviewer.ownerId === user.id ||
      (reviewer.sectionId ? isSectionOfficer(db, user, reviewer.sectionId) : false),
    questionCount: Array.isArray(reviewer.questions) ? reviewer.questions.length : 0,
    bestScore,
    attemptCount: attStat.count,
    lastAttemptedAt: attStat.lastAt || (bestScore && bestScore.updatedAt) || null,
    createdAt: reviewer.createdAt,
    updatedAt: reviewer.updatedAt || reviewer.createdAt
  };
}

function parseTimestampMs(iso) {
  const ts = Date.parse(iso || '');
  return Number.isFinite(ts) ? ts : 0;
}

// GET /api/dashboard — Single structured student dashboard payload
router.get('/', requireAuth, (req, res) => {
  const db = loadDB();
  const user = req.currentUser;

  const allSections = Array.isArray(db.sections) ? db.sections : [];
  const allMembers = Array.isArray(db.sectionMembers) ? db.sectionMembers : [];
  const allReviewers = Array.isArray(db.reviewers) ? db.reviewers : [];
  const allAttempts = Array.isArray(db.studyAttempts) ? db.studyAttempts : [];
  const allReports = Array.isArray(db.questionReports) ? db.questionReports : [];

  const sectionsById = new Map(allSections.map((s) => [s.id, s]));
  const reviewersById = new Map(allReviewers.map((r) => [r.id, r]));

  // Precompute member & reviewer counts per section
  const approvedMemberCounts = new Map();
  for (const m of allMembers) {
    if (m.status !== 'approved') continue;
    approvedMemberCounts.set(m.sectionId, (approvedMemberCounts.get(m.sectionId) || 0) + 1);
  }
  const reviewerCounts = new Map();
  for (const r of allReviewers) {
    if (!r.sectionId) continue;
    reviewerCounts.set(r.sectionId, (reviewerCounts.get(r.sectionId) || 0) + 1);
  }

  // Resolve user's approved sections and pending count
  let approvedSections;
  let pendingSectionsCount = 0;

  if (user.role === 'admin') {
    approvedSections = allSections;
  } else {
    const approvedIds = new Set();
    for (const m of allMembers) {
      if (m.userId !== user.id) continue;
      if (!sectionsById.has(m.sectionId)) continue;
      if (m.status === 'approved') approvedIds.add(m.sectionId);
      else if (m.status === 'pending') pendingSectionsCount += 1;
    }
    approvedSections = allSections.filter((s) => approvedIds.has(s.id));
  }

  const sections = approvedSections.map((sec) => {
    const membership = getSectionMembership(db, user.id, sec.id);
    let myRole = 'member';
    if (user.role === 'admin') {
      myRole = 'admin';
    } else if (membership && membership.status === 'approved' && membership.role === 'officer') {
      myRole = 'officer';
    }

    return {
      id: sec.id,
      name: sec.name,
      school: sec.school || '',
      announcement: sec.announcement || '',
      myRole,
      memberCount: approvedMemberCounts.get(sec.id) || 0,
      reviewerCount: reviewerCounts.get(sec.id) || 0
    };
  });

  // Resolve activeSectionId from optional ?sectionId=...
  const requestedSectionId =
    typeof req.query.sectionId === 'string' ? req.query.sectionId.trim() : '';

  let activeSection = null;
  if (requestedSectionId === 'all') {
    activeSection = null;
  } else if (requestedSectionId) {
    activeSection = approvedSections.find((s) => s.id === requestedSectionId) || approvedSections[0] || null;
  } else {
    activeSection = approvedSections[0] || null;
  }
  const activeSectionId = activeSection ? activeSection.id : null;

  // Aggregate current user's study attempts (weekly + per-reviewer metadata)
  const weekCutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let weekQuestionsReviewed = 0;
  let weekSessions = 0;
  let fallbackTotalQuestions = 0;
  let fallbackTotalXp = 0;
  const attemptStatsByReviewer = new Map();

  for (const attempt of allAttempts) {
    if (attempt.userId !== user.id) continue;
    const answered = Number(attempt.answeredCount) || 0;
    const xp = Number(attempt.xpEarned) || 0;
    const rawTime = attempt.createdAt || attempt.completedAt || attempt.timestamp || '';
    const ts = parseTimestampMs(rawTime);

    fallbackTotalQuestions += answered;
    fallbackTotalXp += xp;

    if (ts >= weekCutoffMs) {
      weekQuestionsReviewed += answered;
      weekSessions += 1;
    }

    if (attempt.reviewerId) {
      const prev = attemptStatsByReviewer.get(attempt.reviewerId) || { count: 0, lastAt: null, lastMs: 0 };
      prev.count += 1;
      if (ts >= prev.lastMs && rawTime) {
        prev.lastMs = ts;
        prev.lastAt = rawTime;
      }
      attemptStatsByReviewer.set(attempt.reviewerId, prev);
    }
  }

  // Visible/accessible reviewers (strict section & privacy isolation; NEVER leak questions)
  const visibleReviewers = allReviewers.filter((r) => isReviewerVisibleToUser(db, user, r));
  const formattedVisible = visibleReviewers.map((r) =>
    formatDashboardReviewerSummary(db, user, r, sectionsById, attemptStatsByReviewer)
  );

  // Mastery stats across accessible reviewers
  let masterySum = 0;
  let scoredCount = 0;
  let masteredCount = 0;

  for (const rev of formattedVisible) {
    if (rev.bestScore && typeof rev.bestScore.pct === 'number' && Number.isFinite(rev.bestScore.pct)) {
      masterySum += rev.bestScore.pct;
      scoredCount += 1;
      if (rev.bestScore.pct >= 80) {
        masteredCount += 1;
      }
    }
  }

  const userStat = db.userStats?.[user.id] || {};
  const currentStreakDays = getEffectiveStreakDays(userStat);
  const bestStreakDays = Math.max(
    currentStreakDays,
    Math.floor(Number(userStat.bestStreakDays) || 0)
  );

  const stats = {
    currentStreakDays,
    bestStreakDays,
    weekQuestionsReviewed,
    weekSessions,
    totalQuestionsReviewed:
      typeof userStat.totalQuestionsReviewed === 'number'
        ? userStat.totalQuestionsReviewed
        : fallbackTotalQuestions,
    totalXp: typeof userStat.totalXp === 'number' ? userStat.totalXp : fallbackTotalXp,
    avgMasteryPct: scoredCount > 0 ? Math.round(masterySum / scoredCount) : 0,
    masteredCount,
    totalAccessibleReviewers: formattedVisible.length
  };

  // Announcements from joined sections
  const announcements = approvedSections
    .filter((s) => typeof s.announcement === 'string' && s.announcement.trim().length > 0)
    .map((s) => ({
      sectionId: s.id,
      sectionName: s.name,
      announcement: s.announcement.trim(),
      updatedAt: s.updatedAt || s.createdAt
    }))
    .sort((a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt));

  // Pinned accessible reviewers (summary metadata only)
  const pinnedReviewers = formattedVisible
    .filter((r) => r.isPinned)
    .sort((a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt));

  // Recommended reviewers (up to 6): unattempted first, then lowest bestScore.pct (< 80%), then most recently updated
  const recommendedReviewers = [...formattedVisible]
    .sort((a, b) => {
      // Unlocked reviewers come before password-locked ones so recommendations are immediately actionable
      if (a.isUnlocked !== b.isUnlocked) {
        return a.isUnlocked ? -1 : 1;
      }

      const getTier = (rev) => {
        const hasScore = rev.bestScore && typeof rev.bestScore.pct === 'number';
        if (!hasScore && rev.attemptCount === 0) return 0; // Unattempted
        const pct = hasScore ? rev.bestScore.pct : 0;
        if (pct < 80) return 1; // Needs mastery (< 80%)
        return 2; // Mastered (>= 80%)
      };

      const tierA = getTier(a);
      const tierB = getTier(b);
      if (tierA !== tierB) return tierA - tierB;

      if (tierA === 1) {
        const pctA = a.bestScore && typeof a.bestScore.pct === 'number' ? a.bestScore.pct : 0;
        const pctB = b.bestScore && typeof b.bestScore.pct === 'number' ? b.bestScore.pct : 0;
        if (pctA !== pctB) return pctA - pctB;
      }

      return parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt);
    })
    .slice(0, 6);

  // Leaderboard preview for active section (top 5 + myRank, week/xp, exact same privacy rules)
  const leaderboardPreview = activeSection
    ? computeSectionLeaderboard(db, activeSection, user, {
        period: 'week',
        sort: 'xp',
        limit: 5
      })
    : null;

  // Open reports count that current user can moderate (Platform Admin, Section Officer, or Reviewer Owner)
  let openReportsCount = 0;
  for (const rep of allReports) {
    if (!rep || rep.status !== 'open') continue;
    if (user.role === 'admin') {
      openReportsCount += 1;
      continue;
    }
    const reviewer = rep.reviewerId ? reviewersById.get(rep.reviewerId) : null;
    if (reviewer && reviewer.ownerId === user.id) {
      openReportsCount += 1;
      continue;
    }
    const targetSectionId = (reviewer && reviewer.sectionId) || rep.sectionId || null;
    if (targetSectionId && isSectionOfficer(db, user, targetSectionId)) {
      openReportsCount += 1;
    }
  }

  res.json({
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role
    },
    sections,
    pendingSectionsCount,
    activeSectionId,
    stats,
    announcements,
    pinnedReviewers,
    recommendedReviewers,
    leaderboardPreview,
    openReportsCount
  });
});

module.exports = router;
