import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';

let navigateFn = null;
let activeLeaderboardSectionId = null;
let loadToken = 0;
let initialized = false;

function resolveTargetSectionId() {
  const sections = Array.isArray(state.sections) ? state.sections : [];
  if (sections.length === 0) return null;

  if (state.activeSectionId && state.activeSectionId !== 'all') {
    const found = sections.find(s => s.id === state.activeSectionId);
    if (found) return found.id;
  }
  return sections[0].id;
}

function getRankMedal(rank) {
  if (rank === 1) return '🥇 #1';
  if (rank === 2) return '🥈 #2';
  if (rank === 3) return '🥉 #3';
  return `#${rank}`;
}

function getRankBadgeClass(rank) {
  if (rank === 1) return 'lb-rank-badge rank-1';
  if (rank === 2) return 'lb-rank-badge rank-2';
  if (rank === 3) return 'lb-rank-badge rank-3';
  return 'lb-rank-badge';
}

function getPeriodLabel(period) {
  if (period === 'month') return 'Last 30 Days';
  if (period === 'all') return 'All Time';
  return 'This Week';
}

function syncFilterButtons(period, sort) {
  const periodGroup = document.getElementById('leaderboard-period-group');
  if (periodGroup) {
    periodGroup.querySelectorAll('button[data-lb-period]').forEach(btn => {
      const active = btn.dataset.lbPeriod === period;
      btn.className = active ? 'btn-primary btn-sm active' : 'btn-secondary btn-sm';
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  const sortGroup = document.getElementById('leaderboard-sort-group');
  if (sortGroup) {
    sortGroup.querySelectorAll('button[data-lb-sort]').forEach(btn => {
      const active = btn.dataset.lbSort === sort;
      btn.className = active ? 'btn-gold btn-sm active' : 'btn-secondary btn-sm';
      btn.setAttribute('aria-pressed', String(active));
    });
  }
}

function renderEmptyNoSection() {
  const headerEl = document.getElementById('leaderboard-section-header');
  const myRankEl = document.getElementById('leaderboard-my-rank');
  const listEl = document.getElementById('leaderboard-list');
  const emptyEl = document.getElementById('leaderboard-empty');
  const privacyWrap = document.getElementById('leaderboard-privacy-wrap');

  if (headerEl) {
    headerEl.innerHTML = `
      <h2 class="section-title">Section Leaderboard</h2>
      <p class="section-subtitle">Compete with classmates inside your study sections.</p>
    `;
  }
  if (myRankEl) {
    myRankEl.innerHTML = '';
    myRankEl.classList.add('hidden');
  }
  if (privacyWrap) {
    privacyWrap.classList.add('hidden');
  }
  if (listEl) {
    listEl.innerHTML = '';
  }
  if (emptyEl) {
    let ctaWrap = emptyEl.querySelector('[data-lb-empty-cta]');
    if (!ctaWrap) {
      ctaWrap = document.createElement('div');
      ctaWrap.className = 'empty-cta-actions';
      ctaWrap.setAttribute('data-lb-empty-cta', '1');
      ctaWrap.innerHTML = `
        <button type="button" class="btn-gold btn-sm" data-lb-action="join">+ Join Section</button>
        <button type="button" class="btn-secondary btn-sm" data-lb-action="sections">Go to Sections</button>
      `;
      emptyEl.appendChild(ctaWrap);
    }
    emptyEl.classList.remove('hidden');
  }
}

function renderSectionHeader(summary, period) {
  const headerEl = document.getElementById('leaderboard-section-header');
  if (!headerEl || !summary) return;

  const schoolHtml = summary.school
    ? `<span style="color:var(--text-steel); font-weight:500;"> • ${escapeHtml(summary.school)}</span>`
    : '';
  const memberCount = Number(summary.memberCount) || 0;
  const activeCount = Number(summary.activeThisPeriod) || 0;
  const totalQs = Number(summary.totalQuestionsReviewed) || 0;

  headerEl.innerHTML = `
    <div>
      <h2 class="section-title" style="margin-bottom:4px;">${escapeHtml(summary.name || 'Section')} Leaderboard</h2>
      <div class="section-subtitle" style="margin:0;">
        <span>${escapeHtml(getPeriodLabel(period))}</span>${schoolHtml}
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:10px;">
        <span class="badge badge-user">${memberCount} Member${memberCount === 1 ? '' : 's'}</span>
        <span class="badge badge-admin">${activeCount} Active This Period</span>
        <span class="badge badge-private">${totalQs} Question${totalQs === 1 ? '' : 's'} Practiced</span>
      </div>
    </div>
  `;
}

function renderMyRank(myRank, summary) {
  const el = document.getElementById('leaderboard-my-rank');
  if (!el) return;

  if (!myRank) {
    el.innerHTML = '';
    el.classList.add('hidden');
    return;
  }

  const totalMembers = Math.max(Number(summary?.memberCount) || 0, Number(myRank.rank) || 1);
  const xp = Number(myRank.xp) || 0;
  const qs = Number(myRank.questionsReviewed) || 0;
  const mastery = Number(myRank.avgMasteryPct) || 0;
  const streak = Number(myRank.currentStreakDays) || 0;
  const privacyTag = myRank.showOnLeaderboard === false
    ? '<span class="badge badge-private" style="margin-left:6px;">Hidden as Anonymous</span>'
    : '';

  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="lb-my-rank-card">
      <div>
        <div style="font-size:1.05rem; font-weight:700; color:var(--sovereign-gold);">
          Your Rank: #${Number(myRank.rank) || 1} <span style="font-size:0.84rem; color:var(--text-steel); font-weight:500;">of ${totalMembers}</span>${privacyTag}
        </div>
        <div style="font-size:0.82rem; color:var(--text-steel); margin-top:2px;">
          ${escapeHtml(myRank.displayName || state.currentUser?.displayName || 'You')}
        </div>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:14px; font-size:0.86rem;">
        <div><strong style="color:var(--sovereign-gold);">${xp}</strong> <span style="color:var(--text-steel);">XP</span></div>
        <div><strong style="color:var(--doom-glow);">${qs}</strong> <span style="color:var(--text-steel);">Qs</span></div>
        <div><strong style="color:var(--text-silver);">${mastery}%</strong> <span style="color:var(--text-steel);">Mastery</span></div>
        <div><strong style="color:var(--sovereign-gold);">${streak}d</strong> <span style="color:var(--text-steel);">Streak</span></div>
      </div>
    </div>
  `;
}

function renderPodium(topEntries, sort) {
  if (!Array.isArray(topEntries) || topEntries.length === 0) return '';

  const cardsHtml = topEntries
    .map(entry => {
      const rank = Number(entry.rank) || 1;
      const safeName = escapeHtml(entry.displayName || 'Anonymous Reviewer');
      const xp = Number(entry.xp) || 0;
      const qs = Number(entry.questionsReviewed) || 0;
      const mastery = Number(entry.avgMasteryPct) || 0;
      const streak = Number(entry.currentStreakDays) || 0;

      let primaryMetric = `${xp} XP`;
      if (sort === 'questions') primaryMetric = `${qs} Qs`;
      else if (sort === 'mastery') primaryMetric = `${mastery}% Mastery`;
      else if (sort === 'streak') primaryMetric = `${streak}d Streak`;

      const meTag = entry.isMe ? '<span class="badge badge-user" style="font-size:0.68rem;">You</span>' : '';
      const roleTag = !entry.isAnonymous && (entry.role === 'officer' || entry.role === 'admin')
        ? `<span class="badge badge-admin" style="font-size:0.68rem;">${entry.role === 'admin' ? 'Admin' : 'Officer'}</span>`
        : '';

      return `
        <div class="card lb-podium-card rank-${rank}${entry.isMe ? ' is-me' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:8px;">
            <span class="${getRankBadgeClass(rank)}">${getRankMedal(rank)}</span>
            <div style="display:flex; gap:4px; flex-wrap:wrap;">${meTag}${roleTag}</div>
          </div>
          <div style="font-weight:700; font-size:1rem; color:var(--text-silver); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeName}</div>
          <div style="font-size:1.25rem; font-weight:700; color:${rank === 1 ? 'var(--sovereign-gold)' : 'var(--doom-glow)'}; margin:6px 0;">
            ${escapeHtml(primaryMetric)}
          </div>
          <div style="font-size:0.78rem; color:var(--text-steel); display:flex; flex-wrap:wrap; gap:8px;">
            <span>${xp} XP</span>
            <span>•</span>
            <span>${qs} Qs</span>
            <span>•</span>
            <span>${mastery}%</span>
            <span>•</span>
            <span>🔥 ${streak}d</span>
          </div>
        </div>
      `;
    })
    .join('');

  return `<div class="lb-podium">${cardsHtml}</div>`;
}

function renderRankedList(entries, sort) {
  const listEl = document.getElementById('leaderboard-list');
  const emptyEl = document.getElementById('leaderboard-empty');
  if (!listEl) return;

  if (emptyEl) emptyEl.classList.add('hidden');

  const list = Array.isArray(entries) ? entries : [];
  if (list.length === 0) {
    listEl.innerHTML = `
      <div class="card empty-state">
        <p>No ranked members in this section yet. Complete a reviewer session to claim #1!</p>
      </div>
    `;
    return;
  }

  const podiumHtml = renderPodium(list.slice(0, 3), sort);

  const rowsHtml = list
    .map(entry => {
      const rank = Number(entry.rank) || 0;
      const safeName = escapeHtml(entry.displayName || 'Anonymous Reviewer');
      const xp = Number(entry.xp) || 0;
      const qs = Number(entry.questionsReviewed) || 0;
      const sessions = Number(entry.sessionsCompleted) || 0;
      const mastery = Number(entry.avgMasteryPct) || 0;
      const streak = Number(entry.currentStreakDays) || 0;

      const tags = [];
      if (entry.isMe) {
        tags.push('<span class="badge badge-user" style="font-size:0.68rem;">You</span>');
      }
      if (entry.isMe && entry.showOnLeaderboard === false) {
        tags.push('<span class="badge badge-private" style="font-size:0.68rem;">Anonymous to Others</span>');
      } else if (!entry.isAnonymous && entry.role === 'officer') {
        tags.push('<span class="badge badge-admin" style="font-size:0.68rem;">Officer</span>');
      } else if (!entry.isAnonymous && entry.role === 'admin') {
        tags.push('<span class="badge badge-admin" style="font-size:0.68rem;">Admin</span>');
      }

      return `
        <div class="lb-row${entry.isMe ? ' is-me' : ''}">
          <span class="${getRankBadgeClass(rank)}">${getRankMedal(rank)}</span>
          <div class="lb-row-identity" style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0; flex:1;">
            <span style="font-weight:600; color:var(--text-silver); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeName}</span>
            ${tags.join('')}
          </div>
          <div class="lb-row-metrics" style="display:flex; flex-wrap:wrap; align-items:center; gap:12px; font-size:0.82rem; flex-shrink:0;">
            <span style="color:var(--sovereign-gold); font-weight:700;">${xp} XP</span>
            <span style="color:var(--doom-glow); font-weight:600;">${qs} Qs</span>
            <span style="color:var(--text-steel);">${sessions} sess</span>
            <span style="color:var(--text-silver);">${mastery}%</span>
            <span style="color:var(--sovereign-gold);">🔥 ${streak}d</span>
          </div>
        </div>
      `;
    })
    .join('');

  listEl.innerHTML = `${podiumHtml}${rowsHtml}`;
}

export async function refreshLeaderboard() {
  if (!state.currentUser) return;

  const period = ['week', 'month', 'all'].includes(state.leaderboardPeriod)
    ? state.leaderboardPeriod
    : 'week';
  const sort = ['xp', 'questions', 'mastery', 'streak'].includes(state.leaderboardSort)
    ? state.leaderboardSort
    : 'xp';

  syncFilterButtons(period, sort);

  const sectionId = resolveTargetSectionId();
  activeLeaderboardSectionId = sectionId;

  if (!sectionId) {
    renderEmptyNoSection();
    return;
  }

  const currentToken = ++loadToken;

  try {
    const url = `/api/sections/${encodeURIComponent(sectionId)}/leaderboard?period=${encodeURIComponent(period)}&sort=${encodeURIComponent(sort)}`;
    const data = await api(url);
    if (currentToken !== loadToken) return;

    const privacyWrap = document.getElementById('leaderboard-privacy-wrap');
    const privacyChk = document.getElementById('chk-lb-privacy');
    const secRecord = (state.sections || []).find(s => s.id === sectionId);
    const showFlag = data.myRank?.showOnLeaderboard ?? secRecord?.showOnLeaderboard ?? true;

    if (privacyWrap) privacyWrap.classList.remove('hidden');
    if (privacyChk) privacyChk.checked = Boolean(showFlag);

    renderSectionHeader(data.sectionSummary, data.period || period);
    renderMyRank(data.myRank, data.sectionSummary);
    renderRankedList(data.entries || [], data.sort || sort);
  } catch (err) {
    if (currentToken !== loadToken) return;
    console.error('Leaderboard load error:', err);
    showToast(err.message || 'Failed to load section leaderboard.', 'error');
  }
}

export function initLeaderboard(navigateToView) {
  navigateFn = navigateToView;
  if (initialized) return;
  initialized = true;

  const periodGroup = document.getElementById('leaderboard-period-group');
  if (periodGroup) {
    periodGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-lb-period]');
      if (!btn) return;
      const nextPeriod = btn.dataset.lbPeriod;
      if (!['week', 'month', 'all'].includes(nextPeriod)) return;
      state.leaderboardPeriod = nextPeriod;
      refreshLeaderboard();
    });
  }

  const sortGroup = document.getElementById('leaderboard-sort-group');
  if (sortGroup) {
    sortGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-lb-sort]');
      if (!btn) return;
      const nextSort = btn.dataset.lbSort;
      if (!['xp', 'questions', 'mastery', 'streak'].includes(nextSort)) return;
      state.leaderboardSort = nextSort;
      refreshLeaderboard();
    });
  }

  const privacyChk = document.getElementById('chk-lb-privacy');
  if (privacyChk) {
    privacyChk.addEventListener('change', async () => {
      const targetId = activeLeaderboardSectionId || resolveTargetSectionId();
      if (!targetId) return;

      const nextVal = Boolean(privacyChk.checked);
      privacyChk.disabled = true;
      try {
        await api(`/api/sections/${encodeURIComponent(targetId)}/leaderboard-privacy`, {
          method: 'PATCH',
          body: JSON.stringify({ showOnLeaderboard: nextVal })
        });
        const secRecord = (state.sections || []).find(s => s.id === targetId);
        if (secRecord) {
          secRecord.showOnLeaderboard = nextVal;
        }
        showToast(
          nextVal
            ? 'Your display name is now visible on this leaderboard.'
            : 'You will now appear as Anonymous Reviewer to classmates.',
          'success'
        );
        await refreshLeaderboard();
      } catch (err) {
        privacyChk.checked = !nextVal;
        showToast(err.message || 'Failed to update leaderboard privacy.', 'error');
      } finally {
        privacyChk.disabled = false;
      }
    });
  }

  const emptyEl = document.getElementById('leaderboard-empty');
  if (emptyEl) {
    emptyEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-lb-action]');
      if (!btn) return;
      const act = btn.dataset.lbAction;
      if (act === 'join') {
        const joinTrigger = document.getElementById('btn-open-join-section');
        if (joinTrigger) {
          joinTrigger.click();
        } else {
          const modal = document.getElementById('join-section-modal');
          if (modal) modal.classList.remove('hidden');
        }
      } else if (act === 'sections' && typeof navigateFn === 'function') {
        navigateFn('sections');
      }
    });
  }
}
