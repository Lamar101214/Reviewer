import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { openQuizById } from './quiz.js';
import { openReviewerForEdit } from './creator.js';

let pendingUnlockId = null;
let pendingAdminDistId = null;
let userExplicitlyPickedTab = false;
let lastSeenSectionId = 'all';
let dropdownListenersAttached = false;
let sessionResetAttached = false;

const VALID_ANSWER_LETTERS = new Set(['A', 'B', 'C', 'D']);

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
      if (Number.isInteger(idx) && idx >= 0 && idx < total && VALID_ANSWER_LETTERS.has(val)) {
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

function clearSavedProgressForReviewer(userId, reviewerId) {
  if (!userId || !reviewerId) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(`syntax3b_prog_${userId}_${reviewerId}`);
    }
  } catch {
    // Ignore storage errors
  }
}

function getScopedSectionReviewers() {
  const allSection = Array.isArray(state.sectionReviewers) ? state.sectionReviewers : [];
  if (state.activeSectionId && state.activeSectionId !== 'all') {
    return allSection.filter(r => r && r.sectionId === state.activeSectionId);
  }
  return allSection;
}

function isOfficerOfSection(sectionId) {
  if (!sectionId) return false;
  if (state.currentUser?.role === 'admin') return true;
  const sections = Array.isArray(state.sections) ? state.sections : [];
  const sec = sections.find(s => s && s.id === sectionId);
  return Boolean(sec && (sec.myRole === 'officer' || sec.myRole === 'admin'));
}

function canPinReviewer(rev) {
  if (!rev) return false;
  if (state.currentUser?.role === 'admin') return true;
  return Boolean(rev.sectionId && isOfficerOfSection(rev.sectionId));
}

function findReviewerById(id) {
  const lists = [
    Array.isArray(state.sectionReviewers) ? state.sectionReviewers : [],
    Array.isArray(state.distributedReviewers) ? state.distributedReviewers : [],
    Array.isArray(state.myReviewers) ? state.myReviewers : []
  ];
  for (const list of lists) {
    const found = list.find(r => r && r.id === id);
    if (found) return found;
  }
  return null;
}

function closeAllCardDropdowns() {
  document.querySelectorAll('.card-dropdown:not(.hidden)').forEach(menu => {
    menu.classList.add('hidden');
    const wrap = menu.closest('.card-overflow-wrap');
    const trigger = wrap?.querySelector('.card-more-btn');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    const card = menu.closest('.card');
    if (card) card.style.zIndex = '';
  });
}

export function openUnlockModal(id, title = 'Distributed Reviewer') {
  pendingUnlockId = id;
  const modal = document.getElementById('unlock-modal');
  const titleEl = document.getElementById('unlock-modal-title');
  const passInput = document.getElementById('unlock-password-input');
  const errBox = document.getElementById('unlock-error');
  if (titleEl) titleEl.textContent = `Unlock: ${title}`;
  if (passInput) passInput.value = '';
  if (errBox) errBox.classList.add('hidden');
  if (modal) modal.classList.remove('hidden');
  if (passInput) passInput.focus();
}

function renderLibraryStats() {
  const statsEl = document.getElementById('library-stats');
  if (!statsEl) return;

  const sectionRevs = getScopedSectionReviewers();
  const allSectionRevs = Array.isArray(state.sectionReviewers) ? state.sectionReviewers : [];
  const distributed = Array.isArray(state.distributedReviewers) ? state.distributedReviewers : [];
  const mine = Array.isArray(state.myReviewers) ? state.myReviewers : [];

  const uniqueById = new Map();
  for (const list of [allSectionRevs, distributed, mine]) {
    for (const r of list) {
      if (r && r.id != null) {
        const existing = uniqueById.get(r.id);
        if (!existing || (!existing.bestScore && r.bestScore)) {
          uniqueById.set(r.id, r);
        }
      }
    }
  }

  const uniqueReviewers = Array.from(uniqueById.values());
  const totalQuestions = uniqueReviewers.reduce((sum, r) => sum + (Number(r.questionCount) || 0), 0);

  const scored = uniqueReviewers.filter(
    r => r.bestScore && r.bestScore.pct != null && Number.isFinite(Number(r.bestScore.pct))
  );
  const avgBestScore = scored.length > 0
    ? `${Math.round(scored.reduce((sum, r) => sum + Number(r.bestScore.pct), 0) / scored.length)}%`
    : '—';

  const hasSectionTab = Boolean(document.getElementById('filter-section'));
  const firstVal = hasSectionTab ? sectionRevs.length : distributed.length;
  const firstLabel = hasSectionTab ? 'Section Reviewers' : 'Vault Exams';

  statsEl.innerHTML = `
    <div class="stat-card" style="border-top-color:var(--sovereign-gold);">
      <span class="stat-value" style="color:var(--sovereign-gold);">${firstVal}</span>
      <span class="stat-label">${firstLabel}</span>
    </div>
    <div class="stat-card">
      <span class="stat-value">${uniqueReviewers.length}</span>
      <span class="stat-label">Total Reviewers</span>
    </div>
    <div class="stat-card">
      <span class="stat-value">${totalQuestions}</span>
      <span class="stat-label">Total Questions</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--doom-glow);">
      <span class="stat-value" style="color:var(--doom-glow);">${avgBestScore}</span>
      <span class="stat-label">Avg Best Score</span>
    </div>
  `;
}

function syncLibraryTabButtons(sectionCount) {
  const btnSection = document.getElementById('filter-section');
  const btnDist = document.getElementById('filter-distributed');
  const btnMine = document.getElementById('filter-mine');

  if (!btnSection && state.libraryTab === 'section') {
    state.libraryTab = 'distributed';
  }

  if (btnSection) {
    btnSection.textContent = `Section Reviewers (${sectionCount})`;
    const isActive = state.libraryTab === 'section';
    btnSection.className = isActive ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
    btnSection.setAttribute('aria-pressed', String(isActive));
  }
  if (btnDist) {
    btnDist.textContent = `Admin Distributed Vault (${state.distributedReviewers.length})`;
    const isActive = state.libraryTab === 'distributed';
    btnDist.className = isActive ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
    btnDist.setAttribute('aria-pressed', String(isActive));
  }
  if (btnMine) {
    btnMine.textContent = `My Personal Library (${state.myReviewers.length})`;
    const isActive = state.libraryTab === 'mine';
    btnMine.className = isActive ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
    btnMine.setAttribute('aria-pressed', String(isActive));
  }
}

function renderSubjectChips(sourceList) {
  const chipsEl = document.getElementById('subject-chips');
  if (!chipsEl) return;

  const subjectCounts = new Map();
  for (const rev of sourceList) {
    const label = String(rev?.subject || 'General').trim() || 'General';
    const key = label.toLowerCase();
    const existing = subjectCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      subjectCounts.set(key, { label, count: 1 });
    }
  }

  const activeKey = String(state.activeSubject || 'all').trim().toLowerCase();
  if (activeKey !== 'all' && !subjectCounts.has(activeKey)) {
    state.activeSubject = 'all';
  }
  const normalizedActive = String(state.activeSubject || 'all').trim().toLowerCase();

  if (sourceList.length === 0) {
    chipsEl.innerHTML = '';
    return;
  }

  const sortedSubjects = Array.from(subjectCounts.entries()).sort((a, b) =>
    a[1].label.localeCompare(b[1].label, undefined, { sensitivity: 'base' })
  );

  const parts = [
    `<button type="button" class="chip-btn${normalizedActive === 'all' ? ' active' : ''}" data-subject="all" aria-pressed="${normalizedActive === 'all'}">All (${sourceList.length})</button>`
  ];
  for (const [key, info] of sortedSubjects) {
    const isActive = normalizedActive === key;
    parts.push(
      `<button type="button" class="chip-btn${isActive ? ' active' : ''}" data-subject="${escapeHtml(info.label)}" aria-pressed="${isActive}">${escapeHtml(info.label)} (${info.count})</button>`
    );
  }
  chipsEl.innerHTML = parts.join('');
}

export async function refreshLibrary() {
  const data = await api('/api/reviewers');
  state.myReviewers = Array.isArray(data.myReviewers) ? data.myReviewers : [];
  state.distributedReviewers = Array.isArray(data.distributedReviewers) ? data.distributedReviewers : [];
  state.sectionReviewers = Array.isArray(data.sectionReviewers) ? data.sectionReviewers : [];
  state.subjects = Array.isArray(data.subjects) ? data.subjects : [];

  const hasSectionTab = Boolean(document.getElementById('filter-section'));
  const currentSecId = state.activeSectionId || 'all';
  if (hasSectionTab) {
    if (currentSecId !== 'all' && currentSecId !== lastSeenSectionId) {
      state.libraryTab = 'section';
    } else if (!userExplicitlyPickedTab && state.libraryTab === 'distributed' && state.sectionReviewers.length > 0) {
      state.libraryTab = 'section';
    }
  }
  lastSeenSectionId = currentSecId;

  renderLibrary();
}

export function renderLibrary() {
  closeAllCardDropdowns();
  renderLibraryStats();

  const scopedSectionReviewers = getScopedSectionReviewers();
  syncLibraryTabButtons(scopedSectionReviewers.length);

  let source;
  if (state.libraryTab === 'section') {
    source = scopedSectionReviewers;
  } else if (state.libraryTab === 'distributed') {
    source = Array.isArray(state.distributedReviewers) ? state.distributedReviewers : [];
  } else {
    source = Array.isArray(state.myReviewers) ? state.myReviewers : [];
  }

  renderSubjectChips(source);

  const categorySelect = document.getElementById('category-filter');
  if (categorySelect && categorySelect.value !== (state.activeCategory || 'all')) {
    categorySelect.value = state.activeCategory || 'all';
  }

  const query = (document.getElementById('search-library')?.value || '').trim().toLowerCase();
  const sortMode = document.getElementById('sort-library')?.value || 'newest';
  const subjectFilter = String(state.activeSubject || 'all').trim().toLowerCase();
  const categoryFilter = String(state.activeCategory || 'all').trim().toLowerCase();

  const filtered = source.filter(r => {
    if (!r) return false;
    if (subjectFilter !== 'all') {
      const revSubj = String(r.subject || 'General').trim().toLowerCase();
      if (revSubj !== subjectFilter) return false;
    }
    if (categoryFilter !== 'all') {
      const revCat = String(r.category || 'General').trim().toLowerCase();
      if (revCat !== categoryFilter) return false;
    }
    if (query) {
      const haystack = `${r.title || ''} ${r.subject || ''} ${r.ownerUsername || ''} ${r.category || ''} ${r.sectionName || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const pinPriority = (a, b) => {
    if (state.libraryTab !== 'section') return 0;
    return (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
  };

  if (sortMode === 'title') {
    filtered.sort((a, b) =>
      pinPriority(a, b) ||
      (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
    );
  } else if (sortMode === 'items') {
    filtered.sort((a, b) =>
      pinPriority(a, b) ||
      ((b.questionCount || 0) - (a.questionCount || 0)) ||
      (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
    );
  } else if (sortMode === 'score') {
    filtered.sort((a, b) => {
      const pinDiff = pinPriority(a, b);
      if (pinDiff !== 0) return pinDiff;
      const aPct = a.bestScore ? Number(a.bestScore.pct ?? -1) : -1;
      const bPct = b.bestScore ? Number(b.bestScore.pct ?? -1) : -1;
      if (bPct !== aPct) return bPct - aPct;
      const aScore = a.bestScore ? Number(a.bestScore.score ?? -1) : -1;
      const bScore = b.bestScore ? Number(b.bestScore.score ?? -1) : -1;
      if (bScore !== aScore) return bScore - aScore;
      return (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
    });
  } else {
    filtered.sort((a, b) => {
      const pinDiff = pinPriority(a, b);
      if (pinDiff !== 0) return pinDiff;
      const aTime = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      const bTime = Date.parse(b.updatedAt || b.createdAt || '') || 0;
      return bTime - aTime;
    });
  }

  const grid = document.getElementById('library-grid');
  const empty = document.getElementById('library-empty');
  if (!grid) return;
  grid.innerHTML = '';

  if (filtered.length === 0) {
    if (empty) empty.classList.remove('hidden');
    return;
  }
  if (empty) empty.classList.add('hidden');

  const isAdmin = state.currentUser?.role === 'admin';
  const userId = state.currentUser?.id;

  filtered.forEach(rev => {
    const card = document.createElement('div');
    card.className = 'card' + (rev.isDistributed ? ' card-vault' : '');

    const badges = [];
    if (rev.isPinned) {
      badges.push('<span class="badge badge-admin">📌 Pinned</span>');
    }
    if (rev.category && rev.category !== 'General') {
      badges.push(`<span class="badge badge-private">${escapeHtml(rev.category)}</span>`);
    }
    if (rev.sectionName) {
      badges.push(`<span class="badge badge-user">${escapeHtml(rev.sectionName)}</span>`);
    }
    if (!rev.isUnlocked) {
      badges.push('<span class="badge badge-locked">Locked 🔒</span>');
    }

    const progress = rev.isUnlocked ? getSavedProgressInfo(userId, rev) : null;
    if (progress) {
      badges.push(`<span class="badge badge-user">In Progress: ${progress.answered}/${progress.total}</span>`);
    }

    const badgesHtml = badges.length > 0
      ? `<div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">${badges.join('')}</div>`
      : '';

    const attempts = Math.max(0, Math.floor(Number(rev.attemptCount) || 0));
    let masteryPct = 0;
    let masteryText = 'Not attempted yet';
    if (rev.bestScore && rev.bestScore.pct != null && Number.isFinite(Number(rev.bestScore.pct))) {
      masteryPct = Math.max(0, Math.min(100, Math.round(Number(rev.bestScore.pct))));
      const attemptSuffix = attempts > 0
        ? ` • ${attempts} attempt${attempts === 1 ? '' : 's'}`
        : '';
      masteryText = `Best: ${rev.bestScore.score}/${rev.bestScore.total} (${masteryPct}%)${attemptSuffix}`;
    } else if (attempts > 0) {
      masteryText = `${attempts} practice attempt${attempts === 1 ? '' : 's'}`;
    }

    const safeId = escapeHtml(rev.id);
    const safeTitle = escapeHtml(rev.title);
    const questionCount = Number(rev.questionCount) || 0;

    const primaryBtn = rev.isUnlocked
      ? `<button type="button" class="btn-primary btn-sm" data-action="start" data-id="${safeId}">${progress ? 'Resume Reviewer' : 'Start Reviewer'}</button>`
      : `<button type="button" class="btn-gold btn-sm" data-action="unlock" data-id="${safeId}" data-title="${safeTitle}">Enter Password 🔒</button>`;

    const canEdit = typeof rev.canEdit === 'boolean'
      ? rev.canEdit
      : (isAdmin || rev.ownerId === userId);
    const allowPin = canPinReviewer(rev);

    const menuItems = [];
    if (canEdit) {
      menuItems.push(
        `<button type="button" data-action="edit" data-id="${safeId}">Edit Reviewer</button>`
      );
    }
    if (allowPin) {
      menuItems.push(
        `<button type="button" data-action="toggle-pin" data-id="${safeId}" data-pinned="${rev.isPinned ? 'true' : 'false'}">${rev.isPinned ? 'Unpin' : 'Pin to Top'}</button>`
      );
    }
    if (isAdmin) {
      if (rev.isDistributed) {
        menuItems.push(
          `<button type="button" data-action="set-pass" data-id="${safeId}" data-title="${safeTitle}">Change Key</button>`,
          `<button type="button" data-action="revoke" data-id="${safeId}">Revoke Distribution</button>`
        );
      } else {
        menuItems.push(
          `<button type="button" data-action="set-pass" data-id="${safeId}" data-title="${safeTitle}">Distribute</button>`
        );
      }
    }
    if (canEdit) {
      menuItems.push(
        `<button type="button" class="btn-danger" data-action="delete" data-id="${safeId}">Delete</button>`
      );
    }

    const overflowMenuHtml = menuItems.length > 0
      ? `
        <div class="card-overflow-wrap">
          <button type="button" class="card-more-btn" data-toggle-menu="true" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${safeTitle}" title="More actions">⋮</button>
          <div class="card-dropdown hidden" role="menu">
            ${menuItems.join('')}
          </div>
        </div>
      `
      : '';

    card.innerHTML = `
      <div>
        ${badgesHtml}
        <div class="card-title">${safeTitle}</div>
        <div class="card-meta">${escapeHtml(rev.subject || 'General')} • ${questionCount} Question${questionCount === 1 ? '' : 's'} • by ${escapeHtml(rev.ownerUsername || 'User')}</div>
        <div class="mastery-wrap">
          <div class="mastery-bar" aria-label="${escapeHtml(masteryText)}">
            <div class="mastery-bar-fill" style="width:${masteryPct}%;"></div>
          </div>
          <div class="mastery-label">${escapeHtml(masteryText)}</div>
        </div>
      </div>
      <div class="card-actions">
        ${primaryBtn}
        ${overflowMenuHtml}
      </div>
    `;
    grid.appendChild(card);
  });
}

export function initLibrary() {
  const btnSection = document.getElementById('filter-section');
  const btnDist = document.getElementById('filter-distributed');
  const btnMine = document.getElementById('filter-mine');

  if (btnSection) {
    btnSection.addEventListener('click', () => {
      userExplicitlyPickedTab = true;
      state.libraryTab = 'section';
      state.activeSubject = 'all';
      renderLibrary();
    });
  }

  if (btnDist) {
    btnDist.addEventListener('click', () => {
      userExplicitlyPickedTab = true;
      state.libraryTab = 'distributed';
      state.activeSubject = 'all';
      renderLibrary();
    });
  }

  if (btnMine) {
    btnMine.addEventListener('click', () => {
      userExplicitlyPickedTab = true;
      state.libraryTab = 'mine';
      state.activeSubject = 'all';
      renderLibrary();
    });
  }

  if (!sessionResetAttached) {
    sessionResetAttached = true;
    window.addEventListener('app:session-expired', () => {
      userExplicitlyPickedTab = false;
      lastSeenSectionId = 'all';
      closeAllCardDropdowns();
    });
  }

  const subjectChips = document.getElementById('subject-chips');
  if (subjectChips) {
    subjectChips.addEventListener('click', (e) => {
      const chip = e.target.closest('button.chip-btn[data-subject]');
      if (!chip) return;
      state.activeSubject = chip.dataset.subject || 'all';
      renderLibrary();
    });
  }

  const categoryFilter = document.getElementById('category-filter');
  if (categoryFilter) {
    categoryFilter.addEventListener('change', () => {
      state.activeCategory = categoryFilter.value || 'all';
      renderLibrary();
    });
  }

  const searchInput = document.getElementById('search-library');
  if (searchInput) {
    searchInput.addEventListener('input', renderLibrary);
  }
  const sortSelect = document.getElementById('sort-library');
  if (sortSelect) {
    sortSelect.addEventListener('change', renderLibrary);
  }

  if (!dropdownListenersAttached) {
    dropdownListenersAttached = true;
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.card-overflow-wrap')) {
        closeAllCardDropdowns();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAllCardDropdowns();
      }
    });
  }

  // Delegated card actions & overflow dropdown toggle
  const libraryGrid = document.getElementById('library-grid');
  if (libraryGrid) {
    libraryGrid.addEventListener('click', async (e) => {
      const moreBtn = e.target.closest('button.card-more-btn[data-toggle-menu]');
      if (moreBtn) {
        e.stopPropagation();
        const wrap = moreBtn.closest('.card-overflow-wrap');
        const dropdown = wrap?.querySelector('.card-dropdown');
        if (!dropdown) return;
        const wasHidden = dropdown.classList.contains('hidden');
        closeAllCardDropdowns();
        if (wasHidden) {
          dropdown.classList.remove('hidden');
          moreBtn.setAttribute('aria-expanded', 'true');
          const card = moreBtn.closest('.card');
          if (card) {
            card.style.position = 'relative';
            card.style.zIndex = '25';
          }
        }
        return;
      }

      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      closeAllCardDropdowns();

      const { action, id, title, pinned } = btn.dataset;

      if (action === 'start') {
        await openQuizById(id);
      } else if (action === 'edit') {
        await openReviewerForEdit(id);
      } else if (action === 'unlock') {
        openUnlockModal(id, title);
      } else if (action === 'toggle-pin') {
        const nextPinned = pinned !== 'true';
        try {
          await api(`/api/reviewers/${encodeURIComponent(id)}/meta`, {
            method: 'PATCH',
            body: JSON.stringify({ isPinned: nextPinned })
          });
          await refreshLibrary();
          showToast(nextPinned ? 'Reviewer pinned to top!' : 'Reviewer unpinned.', 'success');
        } catch (err) {
          showToast(err.message || 'Failed to update pin status.', 'error');
        }
      } else if (action === 'set-pass') {
        pendingAdminDistId = id;
        const distTitle = document.getElementById('admin-dist-title');
        const distPassInput = document.getElementById('admin-dist-pass-input');
        const distError = document.getElementById('admin-dist-error');
        const distModal = document.getElementById('admin-dist-modal');
        if (distTitle) distTitle.textContent = `Distribute: ${title}`;
        if (distPassInput) distPassInput.value = '';
        if (distError) distError.classList.add('hidden');
        if (distModal) distModal.classList.remove('hidden');
        if (distPassInput) distPassInput.focus();
      } else if (action === 'revoke') {
        try {
          await api(`/api/reviewers/${encodeURIComponent(id)}/distribute`, {
            method: 'PATCH',
            body: JSON.stringify({ isDistributed: false })
          });
          await refreshLibrary();
          showToast('Distribution revoked.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'delete') {
        const targetRev = findReviewerById(id);

        if (targetRev?.isDistributed || targetRev?.sectionId) {
          const scopeLabel = targetRev.sectionId
            ? `Section Reviewer (${targetRev.sectionName || 'Section'})`
            : 'Admin Distributed Vault reviewer';
          const confirmation = prompt(
            `WARNING: "${targetRev.title}" is a shared ${scopeLabel}.\n\nDeleting it will permanently remove this exam reviewer for all users.\nType DELETE to confirm permanent deletion:`
          );
          if (confirmation !== 'DELETE') {
            if (confirmation !== null) {
              showToast('Deletion cancelled. Type DELETE exactly to remove a shared reviewer.', 'info');
            }
            return;
          }
        } else {
          if (!confirm(`Permanently delete "${targetRev?.title || 'this reviewer'}"?`)) return;
        }

        try {
          await api(`/api/reviewers/${encodeURIComponent(id)}`, { method: 'DELETE' });
          clearSavedProgressForReviewer(state.currentUser?.id, id);
          await refreshLibrary();
          showToast('Reviewer deleted.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  }

  // User Unlock Modal Handlers
  const btnCancelUnlock = document.getElementById('btn-cancel-unlock');
  if (btnCancelUnlock) {
    btnCancelUnlock.addEventListener('click', () => {
      const modal = document.getElementById('unlock-modal');
      if (modal) modal.classList.add('hidden');
    });
  }

  const unlockForm = document.getElementById('unlock-form');
  if (unlockForm) {
    unlockForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('unlock-error');
      if (errBox) errBox.classList.add('hidden');
      try {
        const password = document.getElementById('unlock-password-input')?.value || '';
        await api(`/api/reviewers/${encodeURIComponent(pendingUnlockId)}/unlock`, {
          method: 'POST',
          body: JSON.stringify({ password })
        });
        const modal = document.getElementById('unlock-modal');
        if (modal) modal.classList.add('hidden');
        showToast('Reviewer unlocked!', 'success');
        await refreshLibrary();
        await openQuizById(pendingUnlockId);
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message;
          errBox.classList.remove('hidden');
        }
      }
    });
  }

  // Admin Distribution Password Modal Handlers
  const btnCancelAdminDist = document.getElementById('btn-cancel-admin-dist');
  if (btnCancelAdminDist) {
    btnCancelAdminDist.addEventListener('click', () => {
      const modal = document.getElementById('admin-dist-modal');
      if (modal) modal.classList.add('hidden');
    });
  }

  const adminDistForm = document.getElementById('admin-dist-form');
  if (adminDistForm) {
    adminDistForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('admin-dist-error');
      if (errBox) errBox.classList.add('hidden');
      try {
        const distributionPassword = document.getElementById('admin-dist-pass-input')?.value || '';
        await api(`/api/reviewers/${encodeURIComponent(pendingAdminDistId)}/distribute`, {
          method: 'PATCH',
          body: JSON.stringify({ isDistributed: true, distributionPassword, resetUnlocks: true })
        });
        const modal = document.getElementById('admin-dist-modal');
        if (modal) modal.classList.add('hidden');
        await refreshLibrary();
        showToast('Distribution settings updated!', 'success');
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message;
          errBox.classList.remove('hidden');
        }
      }
    });
  }
}
