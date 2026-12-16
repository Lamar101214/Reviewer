import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { openQuizById } from './quiz.js';
import { openReviewerForEdit } from './creator.js';

let pendingUnlockId = null;
let pendingAdminDistId = null;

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

function renderLibraryStats() {
  const statsEl = document.getElementById('library-stats');
  if (!statsEl) return;

  const distributed = Array.isArray(state.distributedReviewers) ? state.distributedReviewers : [];
  const mine = Array.isArray(state.myReviewers) ? state.myReviewers : [];

  const uniqueById = new Map();
  for (const r of distributed) {
    if (r && r.id != null) uniqueById.set(r.id, r);
  }
  for (const r of mine) {
    if (r && r.id != null) {
      const existing = uniqueById.get(r.id);
      if (!existing || (!existing.bestScore && r.bestScore)) {
        uniqueById.set(r.id, r);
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

  statsEl.innerHTML = `
    <div class="stat-card" style="border-top-color:var(--sovereign-gold);">
      <span class="stat-value" style="color:var(--sovereign-gold);">${distributed.length}</span>
      <span class="stat-label">Vault Exams</span>
    </div>
    <div class="stat-card">
      <span class="stat-value">${mine.length}</span>
      <span class="stat-label">Personal Library</span>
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

export async function refreshLibrary() {
  const data = await api('/api/reviewers');
  state.myReviewers = data.myReviewers || [];
  state.distributedReviewers = data.distributedReviewers || [];
  renderLibrary();
}

export function renderLibrary() {
  renderLibraryStats();

  const btnDist = document.getElementById('filter-distributed');
  const btnMine = document.getElementById('filter-mine');
  if (btnDist) {
    btnDist.textContent = `Admin Distributed Vault (${state.distributedReviewers.length})`;
  }
  if (btnMine) {
    btnMine.textContent = `My Personal Library (${state.myReviewers.length})`;
  }

  const query = (document.getElementById('search-library').value || '').toLowerCase();
  const sortMode = document.getElementById('sort-library')?.value || 'newest';
  const source = state.libraryTab === 'distributed' ? state.distributedReviewers : state.myReviewers;
  const filtered = source.filter(r =>
    r.title.toLowerCase().includes(query) || (r.subject || '').toLowerCase().includes(query)
  );

  if (sortMode === 'title') {
    filtered.sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' }));
  } else if (sortMode === 'items') {
    filtered.sort((a, b) =>
      ((b.questionCount || 0) - (a.questionCount || 0)) ||
      (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
    );
  } else if (sortMode === 'score') {
    filtered.sort((a, b) => {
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
      const aTime = Date.parse(a.createdAt || a.updatedAt || '') || 0;
      const bTime = Date.parse(b.createdAt || b.updatedAt || '') || 0;
      return bTime - aTime;
    });
  }

  const grid = document.getElementById('library-grid');
  const empty = document.getElementById('library-empty');
  grid.innerHTML = '';

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  const isAdmin = state.currentUser?.role === 'admin';
  const userId = state.currentUser?.id;

  filtered.forEach(rev => {
    const card = document.createElement('div');
    card.className = 'card' + (rev.isDistributed ? ' card-vault' : '');

    const lockBadge = rev.isDistributed
      ? (rev.isUnlocked
          ? `<span class="badge badge-user">Unlocked</span>`
          : `<span class="badge badge-locked">Locked 🔒</span>`)
      : `<span class="badge badge-private">Personal</span>`;

    const scoreBadge = rev.bestScore
      ? `<span class="badge badge-admin">Best: ${rev.bestScore.score}/${rev.bestScore.total} (${rev.bestScore.pct}%)</span>`
      : '';

    const progress = rev.isUnlocked ? getSavedProgressInfo(userId, rev) : null;
    const progressBadge = progress
      ? `<span class="badge badge-user">In Progress: ${progress.answered}/${progress.total}</span>`
      : '';

    const safeId = escapeHtml(rev.id);

    const primaryBtn = rev.isUnlocked
      ? `<button type="button" class="btn-primary btn-sm" data-action="start" data-id="${safeId}">${progress ? 'Resume Reviewer' : 'Start Reviewer'}</button>`
      : `<button type="button" class="btn-gold btn-sm" data-action="unlock" data-id="${safeId}" data-title="${escapeHtml(rev.title)}">Enter Password 🔒</button>`;

    const canEdit = isAdmin || rev.ownerId === state.currentUser?.id;
    const editBtn = canEdit
      ? `<button type="button" class="btn-secondary btn-sm" data-action="edit" data-id="${safeId}">Edit</button>`
      : '';

    let adminControls = '';
    if (isAdmin) {
      adminControls += rev.isDistributed
        ? `<button type="button" class="btn-secondary btn-sm" data-action="set-pass" data-id="${safeId}" data-title="${escapeHtml(rev.title)}">Change Key</button>
           <button type="button" class="btn-secondary btn-sm" data-action="revoke" data-id="${safeId}">Revoke</button>`
        : `<button type="button" class="btn-gold btn-sm" data-action="set-pass" data-id="${safeId}" data-title="${escapeHtml(rev.title)}">Distribute</button>`;
    }

    const canDelete = isAdmin || rev.ownerId === state.currentUser?.id;
    const deleteBtn = canDelete
      ? `<button type="button" class="btn-danger btn-sm" data-action="delete" data-id="${safeId}">Delete</button>`
      : '';

    card.innerHTML = `
      <div>
        <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
          ${lockBadge}
          <span class="badge badge-private">${rev.questionCount} Items</span>
          ${scoreBadge}
          ${progressBadge}
        </div>
        <div class="card-title">${escapeHtml(rev.title)}</div>
        <div class="card-meta">${escapeHtml(rev.subject || 'General')} • Forged by ${escapeHtml(rev.ownerUsername || 'User')}</div>
      </div>
      <div class="card-actions">
        ${primaryBtn}
        ${editBtn}
        ${adminControls}
        ${deleteBtn}
      </div>
    `;
    grid.appendChild(card);
  });
}

export function initLibrary() {
  const btnDist = document.getElementById('filter-distributed');
  const btnMine = document.getElementById('filter-mine');

  btnDist.addEventListener('click', () => {
    state.libraryTab = 'distributed';
    btnDist.className = 'btn-gold btn-sm';
    btnMine.className = 'btn-secondary btn-sm';
    renderLibrary();
  });

  btnMine.addEventListener('click', () => {
    state.libraryTab = 'mine';
    btnMine.className = 'btn-primary btn-sm';
    btnDist.className = 'btn-secondary btn-sm';
    renderLibrary();
  });

  document.getElementById('search-library').addEventListener('input', renderLibrary);
  const sortSelect = document.getElementById('sort-library');
  if (sortSelect) {
    sortSelect.addEventListener('change', renderLibrary);
  }

  // Delegated card actions
  document.getElementById('library-grid').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id, title } = btn.dataset;

    if (action === 'start') {
      await openQuizById(id);
    } else if (action === 'edit') {
      await openReviewerForEdit(id);
    } else if (action === 'unlock') {
      pendingUnlockId = id;
      document.getElementById('unlock-modal-title').textContent = `Unlock: ${title}`;
      document.getElementById('unlock-password-input').value = '';
      document.getElementById('unlock-error').classList.add('hidden');
      document.getElementById('unlock-modal').classList.remove('hidden');
      document.getElementById('unlock-password-input').focus();
    } else if (action === 'set-pass') {
      pendingAdminDistId = id;
      document.getElementById('admin-dist-title').textContent = `Distribute: ${title}`;
      document.getElementById('admin-dist-pass-input').value = '';
      document.getElementById('admin-dist-error').classList.add('hidden');
      document.getElementById('admin-dist-modal').classList.remove('hidden');
      document.getElementById('admin-dist-pass-input').focus();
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
      const targetRev =
        state.distributedReviewers.find(r => r.id === id) ||
        state.myReviewers.find(r => r.id === id);

      if (targetRev?.isDistributed) {
        const confirmation = prompt(
          `WARNING: "${targetRev.title}" is an Admin Distributed Vault reviewer.\n\nDeleting it will permanently remove this exam reviewer for all users.\nType DELETE to confirm permanent deletion:`
        );
        if (confirmation !== 'DELETE') {
          if (confirmation !== null) {
            showToast('Deletion cancelled. Type DELETE exactly to remove a Distributed Vault item.', 'info');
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

  // User Unlock Modal Handlers
  document.getElementById('btn-cancel-unlock').addEventListener('click', () => {
    document.getElementById('unlock-modal').classList.add('hidden');
  });

  document.getElementById('unlock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('unlock-error');
    errBox.classList.add('hidden');
    try {
      const password = document.getElementById('unlock-password-input').value;
      await api(`/api/reviewers/${encodeURIComponent(pendingUnlockId)}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ password })
      });
      document.getElementById('unlock-modal').classList.add('hidden');
      showToast('Reviewer unlocked!', 'success');
      await refreshLibrary();
      await openQuizById(pendingUnlockId);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Admin Distribution Password Modal Handlers
  document.getElementById('btn-cancel-admin-dist').addEventListener('click', () => {
    document.getElementById('admin-dist-modal').classList.add('hidden');
  });

  document.getElementById('admin-dist-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('admin-dist-error');
    errBox.classList.add('hidden');
    try {
      const distributionPassword = document.getElementById('admin-dist-pass-input').value;
      await api(`/api/reviewers/${encodeURIComponent(pendingAdminDistId)}/distribute`, {
        method: 'PATCH',
        body: JSON.stringify({ isDistributed: true, distributionPassword, resetUnlocks: true })
      });
      document.getElementById('admin-dist-modal').classList.add('hidden');
      await refreshLibrary();
      showToast('Distribution settings updated!', 'success');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });
}
