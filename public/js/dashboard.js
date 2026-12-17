import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { openQuizById } from './quiz.js';
import {
  openUnlockModal,
  renderCreatorMetaHtml,
  formatQuestionTypeBadge,
  isValidSavedAnswer
} from './library.js';
import { openSectionManager } from './sections.js';

let navigateFn = null;
let initialized = false;

function getSavedProgressInfo(userId, rev) {
  if (!userId || !rev?.id) return null;
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`syntax3b_prog_${userId}_${rev.id}`);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return null;
    if (saved.questionCount !== rev.questionCount) return null;
    if (!Array.isArray(saved.itemSpecs) || saved.itemSpecs.length === 0) return null;
    if (!saved.userAnswers || typeof saved.userAnswers !== 'object') return null;

    const total = saved.itemSpecs.length;
    let answered = 0;
    for (const [idxKey, val] of Object.entries(saved.userAnswers)) {
      const idx = Number(idxKey);
      if (Number.isInteger(idx) && idx >= 0 && idx < total && isValidSavedAnswer(val)) {
        answered++;
      }
    }
    if (answered > 0 && answered < total) {
      return { answered, total };
    }
    return null;
  } catch {
    return null;
  }
}

function getRankBadgeClass(rank) {
  if (rank === 1) return 'lb-rank-badge rank-1';
  if (rank === 2) return 'lb-rank-badge rank-2';
  if (rank === 3) return 'lb-rank-badge rank-3';
  return 'lb-rank-badge';
}

function renderAnnouncements(announcements) {
  const container = document.getElementById('dashboard-announcements');
  if (!container) return;

  const list = Array.isArray(announcements) ? announcements.filter(a => a && a.announcement) : [];
  if (list.length === 0) {
    container.innerHTML = '';
    container.classList.add('hidden');
    return;
  }

  const activeId = state.activeSectionId && state.activeSectionId !== 'all' ? state.activeSectionId : null;
  const sorted = [...list].sort((a, b) => {
    if (activeId) {
      const aMatch = a.sectionId === activeId ? 0 : 1;
      const bMatch = b.sectionId === activeId ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    return 0;
  });

  container.classList.remove('hidden');
  container.innerHTML = sorted
    .map(item => `
      <div class="announcement-card">
        <div class="announcement-header">
          <span class="badge badge-admin">Announcement</span>
          <strong class="announcement-section">${escapeHtml(item.sectionName || 'Section')}</strong>
        </div>
        <p class="announcement-text">${escapeHtml(item.announcement)}</p>
      </div>
    `)
    .join('');
}

function renderOfficerBanner(openReportsCount) {
  const banner = document.getElementById('dashboard-officer-banner');
  if (!banner) return;

  const count = Number(openReportsCount) || 0;
  if (count <= 0) {
    banner.classList.add('hidden');
    return;
  }

  const textEl = document.getElementById('dashboard-officer-text');
  const message = `${count} open question issue report${count === 1 ? '' : 's'} waiting for review`;
  if (textEl) {
    textEl.textContent = message;
  } else {
    const existingBtn = document.getElementById('btn-dash-open-reports');
    banner.textContent = message;
    if (existingBtn) banner.appendChild(existingBtn);
  }
  banner.classList.remove('hidden');
}

function renderDashboardStats(stats, leaderboardPreview) {
  const statsEl = document.getElementById('dashboard-stats');
  if (!statsEl) return;

  const safeStats = stats || {};
  const streakDays = Number(safeStats.currentStreakDays) || 0;
  const weekQs = Number(safeStats.weekQuestionsReviewed) || 0;
  const avgMastery = Number(safeStats.avgMasteryPct) || 0;
  const totalXp = Number(safeStats.totalXp) || 0;

  const myRank = leaderboardPreview?.myRank || null;
  const memberCount = Math.max(
    Number(leaderboardPreview?.sectionSummary?.memberCount) || 0,
    Number(myRank?.rank) || 0
  );
  const hasRank = Boolean(myRank && myRank.rank);
  const rankDisplay = hasRank
    ? `#${myRank.rank} of ${memberCount}`
    : `${totalXp} XP`;
  const rankLabel = hasRank ? 'Section Rank' : 'Total XP';

  statsEl.innerHTML = `
    <div class="stat-card" style="border-top-color:var(--sovereign-gold);">
      <span class="stat-value" style="color:var(--sovereign-gold);">${streakDays}d</span>
      <span class="stat-label">Daily Streak</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--doom-glow);">
      <span class="stat-value" style="color:var(--doom-glow);">${weekQs}</span>
      <span class="stat-label">Questions This Week</span>
    </div>
    <div class="stat-card">
      <span class="stat-value">${avgMastery}%</span>
      <span class="stat-label">Avg Mastery</span>
    </div>
    <div class="stat-card" style="border-top-color:${hasRank ? 'var(--sovereign-gold)' : 'var(--doom-glow)'};">
      <span class="stat-value" style="color:${hasRank ? 'var(--sovereign-gold)' : 'var(--text-silver)'};">${escapeHtml(rankDisplay)}</span>
      <span class="stat-label">${escapeHtml(rankLabel)}</span>
    </div>
  `;
}

function buildContinueCards(data) {
  const userId = state.currentUser?.id;
  const activeSec = state.activeSectionId && state.activeSectionId !== 'all' ? state.activeSectionId : null;

  const pinned = Array.isArray(data?.pinnedReviewers) ? data.pinnedReviewers : [];
  const recommended = Array.isArray(data?.recommendedReviewers) ? data.recommendedReviewers : [];
  const knownLists = [
    pinned,
    recommended,
    Array.isArray(state.sectionReviewers) ? state.sectionReviewers : [],
    Array.isArray(state.distributedReviewers) ? state.distributedReviewers : [],
    Array.isArray(state.myReviewers) ? state.myReviewers : [],
    Array.isArray(state.publicReviewers) ? state.publicReviewers : [],
    Array.isArray(state.sharedReviewers) ? state.sharedReviewers : []
  ];

  // Collect all unique known reviewers to detect local in-progress progress accurately
  const allById = new Map();
  for (const list of knownLists) {
    for (const rev of list) {
      if (!rev || !rev.id) continue;
      if (!allById.has(rev.id)) {
        allById.set(rev.id, rev);
      }
    }
  }

  const inProgressList = [];
  for (const rev of allById.values()) {
    if (!rev.isUnlocked) continue;
    const progress = getSavedProgressInfo(userId, rev);
    if (progress) {
      inProgressList.push({ rev, progress });
    }
  }

  const sortActiveFirst = (arr, getRev) => {
    if (!activeSec) return arr;
    return [...arr].sort((a, b) => {
      const aMatch = getRev(a).sectionId === activeSec ? 0 : 1;
      const bMatch = getRev(b).sectionId === activeSec ? 0 : 1;
      return aMatch - bMatch;
    });
  };

  const merged = [];
  const seen = new Set();

  const pushUnique = (rev, progress = null) => {
    if (!rev || !rev.id || seen.has(rev.id) || merged.length >= 6) return;
    seen.add(rev.id);
    const prog = progress || (rev.isUnlocked ? getSavedProgressInfo(userId, rev) : null);
    merged.push({ rev, progress: prog });
  };

  for (const item of sortActiveFirst(inProgressList, x => x.rev)) {
    pushUnique(item.rev, item.progress);
  }
  for (const rev of sortActiveFirst(pinned, x => x)) {
    pushUnique(rev);
  }
  for (const rev of sortActiveFirst(recommended, x => x)) {
    pushUnique(rev);
  }

  return merged;
}

function renderContinueGrid(data) {
  const grid = document.getElementById('dashboard-continue-grid');
  const emptyCta = document.getElementById('dashboard-empty-cta');
  if (!grid) return;

  const items = buildContinueCards(data);

  if (items.length === 0) {
    grid.innerHTML = '';
    if (emptyCta) {
      if (emptyCta.children.length === 0) {
        emptyCta.innerHTML = `
          <h3>Start Your Study Hub</h3>
          <p>Join a class section using an invite code or forge your own exam reviewer to track mastery and streaks.</p>
          <div class="empty-cta-actions">
            <button type="button" class="btn-gold btn-sm" data-dash-cta="join">+ Join Section</button>
            <button type="button" class="btn-primary btn-sm" data-dash-cta="create">+ Create Reviewer</button>
          </div>
        `;
      }
      emptyCta.classList.remove('hidden');
    }
    return;
  }

  if (emptyCta) {
    emptyCta.classList.add('hidden');
  }

  grid.innerHTML = items
    .map(({ rev, progress }) => {
      const safeId = escapeHtml(rev.id);
      const safeTitle = escapeHtml(rev.title);
      const safeSubject = escapeHtml(rev.subject || 'General');
      const qCount = Number(rev.questionCount) || 0;

      const badges = [];
      if (rev.isHidden) {
        badges.push('<span class="badge badge-hidden-draft">HIDDEN DRAFT</span>');
      }
      if (rev.isPinned) {
        badges.push('<span class="badge badge-admin">📌 Pinned</span>');
      }
      if (rev.sectionName) {
        badges.push(`<span class="badge badge-user">${escapeHtml(rev.sectionName)}</span>`);
      } else if (rev.isDistributed) {
        badges.push('<span class="badge badge-admin">Vault</span>');
      } else if (rev.visibility === 'public') {
        badges.push('<span class="badge badge-visibility badge-visibility-public">Public</span>');
      } else if (rev.visibility === 'code') {
        badges.push('<span class="badge badge-visibility badge-visibility-code">Code-Shared</span>');
      } else {
        badges.push('<span class="badge badge-private">Personal</span>');
      }
      const assessmentType = String(rev.assessmentType || '').trim();
      if (
        rev.category &&
        rev.category !== 'General' &&
        rev.category.toLowerCase() !== assessmentType.toLowerCase()
      ) {
        badges.push(`<span class="badge badge-private">${escapeHtml(rev.category)}</span>`);
      }
      if (assessmentType) {
        badges.push(`<span class="badge badge-visibility">${escapeHtml(assessmentType.toUpperCase())}</span>`);
      }
      const qTypeLabel = formatQuestionTypeBadge(rev.questionTypes);
      if (qTypeLabel) {
        badges.push(`<span class="badge badge-user">${escapeHtml(qTypeLabel)}</span>`);
      }
      if (progress) {
        badges.push(`<span class="badge badge-user">In Progress: ${progress.answered}/${progress.total}</span>`);
      }
      if (!rev.isUnlocked) {
        badges.push('<span class="badge badge-locked">Locked 🔒</span>');
      }

      const hasScore = rev.bestScore && Number.isFinite(Number(rev.bestScore.pct));
      const bestPct = hasScore ? Math.max(0, Math.min(100, Math.round(Number(rev.bestScore.pct)))) : 0;
      const attempts = Number(rev.attemptCount) || 0;
      const masteryLabel = hasScore
        ? `Best: ${Number(rev.bestScore.score) || 0}/${Number(rev.bestScore.total) || qCount} (${bestPct}%)${attempts > 0 ? ` • ${attempts} attempt${attempts === 1 ? '' : 's'}` : ''}`
        : 'Not attempted yet';

      let actionBtn = '';
      if (!rev.isUnlocked) {
        actionBtn = `<button type="button" class="btn-gold btn-sm" data-action="unlock" data-id="${safeId}" data-title="${safeTitle}">Unlock 🔒</button>`;
      } else if (progress) {
        actionBtn = `<button type="button" class="btn-primary btn-sm" data-action="start" data-id="${safeId}">Resume (${progress.answered}/${progress.total})</button>`;
      } else {
        actionBtn = `<button type="button" class="btn-primary btn-sm" data-action="start" data-id="${safeId}">Start Review</button>`;
      }

      return `
        <div class="card${rev.isDistributed ? ' card-vault' : ''}">
          <div>
            <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
              ${badges.join('')}
            </div>
            <div class="card-title">${safeTitle}</div>
            <div class="card-meta">${safeSubject} • ${qCount} Question${qCount === 1 ? '' : 's'}</div>
            <div class="card-meta card-creator-meta" style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:4px;">${renderCreatorMetaHtml(rev)}</div>
            <div class="mastery-wrap">
              <div class="mastery-bar" aria-label="Mastery ${bestPct}%">
                <div class="mastery-bar-fill" style="width:${bestPct}%;"></div>
              </div>
              <div class="mastery-label">${escapeHtml(masteryLabel)}</div>
            </div>
          </div>
          <div class="card-actions" style="margin-top:12px;">
            ${actionBtn}
          </div>
        </div>
      `;
    })
    .join('');
}

function renderLeaderboardPreviewRow(entry) {
  const rank = Number(entry.rank) || 0;
  const nameText = escapeHtml(entry.displayName || 'Anonymous Reviewer');
  const meTag = entry.isMe ? '<span class="badge badge-user" style="font-size:0.68rem;">You</span>' : '';
  const xp = Number(entry.xp) || 0;
  const qs = Number(entry.questionsReviewed) || 0;

  return `
    <div class="lb-row${entry.isMe ? ' is-me' : ''}">
      <span class="${getRankBadgeClass(rank)}">#${rank}</span>
      <div class="lb-row-identity" style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0; flex:1;">
        <span style="font-weight:600; color:var(--text-silver); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${nameText}</span>
        ${meTag}
      </div>
      <div class="lb-row-metrics" style="display:flex; flex-wrap:wrap; align-items:center; gap:10px; flex-shrink:0; font-size:0.8rem;">
        <span style="color:var(--sovereign-gold); font-weight:700;">${xp} XP</span>
        <span style="color:var(--text-steel);">${qs} Qs</span>
      </div>
    </div>
  `;
}

function renderLeaderboardPreview(leaderboardPreview) {
  const container = document.getElementById('dashboard-leaderboard-preview');
  const fullBtn = document.getElementById('btn-dash-full-leaderboard');
  if (!container) return;

  const entries = Array.isArray(leaderboardPreview?.entries) ? leaderboardPreview.entries : [];
  if (entries.length === 0) {
    container.innerHTML = `
      <p style="color:var(--text-steel); font-size:0.88rem; padding:12px 0;">
        Join or create a section to unlock section leaderboards!
      </p>
    `;
    if (fullBtn) fullBtn.classList.toggle('hidden', !(state.sections && state.sections.length > 0));
    return;
  }

  if (fullBtn) fullBtn.classList.remove('hidden');

  const sectionName = leaderboardPreview?.sectionSummary?.name || '';
  const topFive = entries.slice(0, 5);
  const myRank = leaderboardPreview?.myRank || null;
  const isMeInTopFive = Boolean(myRank && topFive.some(e => e.isMe));

  const headerHtml = sectionName
    ? `<div style="font-size:0.8rem; color:var(--text-steel); margin-bottom:10px;">${escapeHtml(sectionName)} • Weekly XP</div>`
    : '';

  const rowsHtml = topFive.map(renderLeaderboardPreviewRow).join('');
  const myRankHtml = myRank && !isMeInTopFive
    ? `<div style="border-top:1px dashed var(--border-titanium); margin:8px 0;"></div>${renderLeaderboardPreviewRow(myRank)}`
    : '';

  container.innerHTML = `${headerHtml}<div style="display:flex; flex-direction:column; gap:6px;">${rowsHtml}${myRankHtml}</div>`;
}

export async function refreshDashboard() {
  if (!state.currentUser) return;
  try {
    const useSectionParam = Boolean(state.activeSectionId && state.activeSectionId !== 'all');
    const url = useSectionParam
      ? `/api/dashboard?sectionId=${encodeURIComponent(state.activeSectionId)}`
      : '/api/dashboard';

    const data = await api(url);
    state.dashboardData = data;

    renderAnnouncements(data.announcements);
    renderOfficerBanner(data.openReportsCount);
    renderDashboardStats(data.stats, data.leaderboardPreview);
    renderContinueGrid(data);
    renderLeaderboardPreview(data.leaderboardPreview);
  } catch (err) {
    console.error('Dashboard load error:', err);
    showToast(err.message || 'Failed to load dashboard.', 'error');
  }
}

export function initDashboard(navigateToView) {
  navigateFn = navigateToView;
  if (initialized) return;
  initialized = true;

  const fullLbBtn = document.getElementById('btn-dash-full-leaderboard');
  if (fullLbBtn) {
    fullLbBtn.addEventListener('click', () => {
      if (typeof navigateFn === 'function') {
        navigateFn('leaderboard');
      }
    });
  }

  const openReportsBtn = document.getElementById('btn-dash-open-reports');
  if (openReportsBtn) {
    openReportsBtn.addEventListener('click', async () => {
      const sections = Array.isArray(state.sections) && state.sections.length > 0
        ? state.sections
        : (Array.isArray(state.dashboardData?.sections) ? state.dashboardData.sections : []);
      const isAdmin = state.currentUser?.role === 'admin';
      const canOfficer = (sec) =>
        Boolean(sec && sec.id && (isAdmin || sec.myRole === 'officer' || sec.myRole === 'admin'));

      let targetSec = null;
      if (state.activeSectionId && state.activeSectionId !== 'all') {
        const active = sections.find(s => s.id === state.activeSectionId);
        if (canOfficer(active)) targetSec = active;
      }
      if (!targetSec) {
        targetSec = sections.find(canOfficer) || null;
      }

      if (typeof navigateFn === 'function') {
        navigateFn('sections', { skipRefresh: Boolean(targetSec) });
      }
      if (targetSec) {
        await openSectionManager(targetSec.id);
      }
    });
  }

  const continueGrid = document.getElementById('dashboard-continue-grid');
  if (continueGrid) {
    continueGrid.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const { action, id, title } = btn.dataset;
      if (!id) return;

      if (action === 'start') {
        await openQuizById(id);
      } else if (action === 'unlock') {
        openUnlockModal(id, title || 'Reviewer');
      }
    });
  }

  const emptyCta = document.getElementById('dashboard-empty-cta');
  if (emptyCta) {
    emptyCta.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-dash-cta]');
      if (!btn) return;
      const act = btn.dataset.dashCta;
      if (act === 'join') {
        const joinTrigger = document.getElementById('btn-open-join-section');
        if (joinTrigger) {
          joinTrigger.click();
        } else {
          const modal = document.getElementById('join-section-modal');
          if (modal) modal.classList.remove('hidden');
        }
      } else if (act === 'create' && typeof navigateFn === 'function') {
        navigateFn('creator');
      }
    });
  }
}
