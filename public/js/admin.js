import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';

let cachedAdminUsers = [];
let cachedAdminSections = [];
let initialized = false;

function renderAdminStats() {
  const statsEl = document.getElementById('admin-stats');
  if (!statsEl) return;

  const totalUsers = cachedAdminUsers.length;
  const pendingCount = cachedAdminUsers.filter(u => u.status === 'pending').length;
  const suspendedCount = cachedAdminUsers.filter(u => u.status === 'suspended').length;
  const distributedCount = Array.isArray(state.distributedReviewers) ? state.distributedReviewers.length : 0;
  const ownedSum = cachedAdminUsers.reduce((sum, u) => sum + (Number(u.ownedReviewers) || 0), 0);
  const totalReviewers = Math.max(ownedSum, distributedCount);
  const totalSections = cachedAdminSections.length;

  statsEl.innerHTML = `
    <div class="stat-card">
      <span class="stat-value">${totalUsers}</span>
      <span class="stat-label">Total Users</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--sovereign-gold);">
      <span class="stat-value" style="color:${pendingCount > 0 ? 'var(--sovereign-gold)' : 'var(--text-silver)'};">${pendingCount}</span>
      <span class="stat-label">Pending</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--crimson-alert);">
      <span class="stat-value" style="color:${suspendedCount > 0 ? '#fca5a5' : 'var(--text-silver)'};">${suspendedCount}</span>
      <span class="stat-label">Suspended</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--sovereign-gold);">
      <span class="stat-value" style="color:var(--sovereign-gold);">${distributedCount}</span>
      <span class="stat-label">Distributed Vaults</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--doom-glow);">
      <span class="stat-value" style="color:var(--doom-glow);">${totalReviewers}</span>
      <span class="stat-label">Total Reviewers</span>
    </div>
    <div class="stat-card" style="border-top-color:var(--doom-glow);">
      <span class="stat-value" style="color:var(--doom-glow);">${totalSections}</span>
      <span class="stat-label">Sections</span>
    </div>
  `;
}

function renderAdminPlatformSettings(settings) {
  if (!settings || typeof settings !== 'object') return;
  const allowChk = document.getElementById('chk-allow-user-sections');
  const maxInput = document.getElementById('input-max-sections-per-user');

  if (allowChk) {
    allowChk.checked = settings.allowUserSectionCreation !== false;
  }
  if (maxInput) {
    const val = Number.isInteger(settings.maxSectionsPerUser) ? settings.maxSectionsPerUser : 5;
    maxInput.value = String(val);
  }
}

function renderAdminSectionsSummary() {
  const container = document.getElementById('admin-sections-summary');
  if (!container) return;

  const sections = Array.isArray(cachedAdminSections) ? cachedAdminSections : [];
  if (sections.length === 0) {
    container.innerHTML = `<p style="grid-column:1 / -1; color:var(--text-steel); font-size:0.88rem; padding:8px 0;">No sections created on the platform yet.</p>`;
    return;
  }

  container.innerHTML = sections
    .map(sec => {
      const safeName = escapeHtml(sec.name);
      const safeSchool = escapeHtml(sec.school || '—');
      const safeCode = escapeHtml(sec.inviteCode || '—');
      const members = Number(sec.memberCount) || 0;
      const pending = Number(sec.pendingMemberCount) || 0;
      const reviewers = Number(sec.reviewerCount) || 0;
      const creatorLabel = sec.creatorDisplayName
        ? (sec.creatorUsername && sec.creatorDisplayName !== sec.creatorUsername
            ? `${sec.creatorDisplayName} (@${sec.creatorUsername})`
            : sec.creatorDisplayName)
        : (sec.creatorUsername ? `@${sec.creatorUsername}` : 'System');

      return `
        <div class="card section-card" style="padding:14px 16px;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
            <div style="min-width:0;">
              <div style="font-weight:700; color:var(--text-silver); font-size:0.96rem;">${safeName}</div>
              <div style="font-size:0.8rem; color:var(--text-steel);">${safeSchool}</div>
            </div>
            <span class="invite-code-pill" style="padding:3px 8px; font-size:0.78rem;">${safeCode}</span>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; font-size:0.8rem; color:var(--text-steel);">
            <span class="badge badge-user">${members} Member${members === 1 ? '' : 's'}${pending > 0 ? ` (+${pending} pending)` : ''}</span>
            <span class="badge badge-private">${reviewers} Reviewer${reviewers === 1 ? '' : 's'}</span>
          </div>
          <div style="font-size:0.78rem; color:var(--text-muted); margin-top:8px;">
            Created by ${escapeHtml(creatorLabel)}
          </div>
        </div>
      `;
    })
    .join('');
}

function renderAdminUsers() {
  const tbody = document.getElementById('admin-users-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const query = (document.getElementById('admin-user-search')?.value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('admin-status-filter')?.value || 'all';

  const filtered = cachedAdminUsers.filter(u => {
    const matchesStatus = statusFilter === 'all' || u.status === statusFilter;
    const matchesQuery =
      !query ||
      String(u.displayName || '').toLowerCase().includes(query) ||
      String(u.username || '').toLowerCase().includes(query);
    return matchesStatus && matchesQuery;
  });

  if (filtered.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="6" data-label="" style="text-align:center; color:var(--text-steel); padding:24px;">No matching user accounts found.</td>`;
    tbody.appendChild(tr);
    return;
  }

  filtered.forEach(u => {
    const tr = document.createElement('tr');
    const isSelf = u.id === state.currentUser?.id;
    const safeId = escapeHtml(u.id);
    const safeRole = escapeHtml(u.role);
    const safeStatus = escapeHtml(u.status);

    const statusBadgeClass = u.status === 'approved'
      ? 'badge-user'
      : (u.status === 'pending' ? 'badge-admin' : 'badge-locked');

    const roleBtn = u.role === 'admin'
      ? `<button type="button" class="btn-secondary btn-sm" data-uact="role" data-val="user" data-id="${safeId}">Demote to User</button>`
      : `<button type="button" class="btn-gold btn-sm" data-uact="role" data-val="admin" data-id="${safeId}">Promote to Admin</button>`;

    let statusBtns = '';
    if (u.status === 'pending') {
      statusBtns = `<button type="button" class="btn-primary btn-sm" data-uact="status" data-val="approved" data-id="${safeId}">Approve</button>
                 <button type="button" class="btn-danger btn-sm" data-uact="status" data-val="suspended" data-id="${safeId}">Suspend</button>`;
    } else if (u.status === 'suspended') {
      statusBtns = `<button type="button" class="btn-primary btn-sm" data-uact="status" data-val="approved" data-id="${safeId}">Approve / Reactivate</button>`;
    } else {
      statusBtns = `<button type="button" class="btn-danger btn-sm" data-uact="status" data-val="suspended" data-id="${safeId}">Suspend</button>`;
    }

    tr.innerHTML = `
      <td data-label="Display Name">${escapeHtml(u.displayName)}</td>
      <td data-label="Username">@${escapeHtml(u.username)}</td>
      <td data-label="Role"><span class="badge ${u.role === 'admin' ? 'badge-admin' : 'badge-user'}">${safeRole}</span></td>
      <td data-label="Status"><span class="badge ${statusBadgeClass}">${safeStatus}</span></td>
      <td data-label="Reviewers">${u.ownedReviewers}</td>
      <td data-label="Actions">
        ${isSelf
          ? '<span style="color:var(--text-steel); font-size:0.8rem;">Current Sovereign Session</span>'
          : `<div style="display:flex; flex-wrap:wrap; gap:6px;">
               ${roleBtn}
               ${statusBtns}
               <button type="button" class="btn-danger btn-sm" data-uact="delete" data-id="${safeId}">Delete</button>
             </div>`
        }
      </td>
    `;
    tbody.appendChild(tr);
  });
}

export async function loadAdminUsers() {
  if (state.currentUser?.role !== 'admin') return;
  try {
    const [usersRes, settingsRes, sectionsRes] = await Promise.all([
      api('/api/admin/users'),
      api('/api/admin/settings').catch(() => null),
      api('/api/admin/sections').catch(() => null)
    ]);

    cachedAdminUsers = usersRes.users || [];
    if (settingsRes && settingsRes.settings) {
      state.settings = settingsRes.settings;
      renderAdminPlatformSettings(settingsRes.settings);
    }
    if (sectionsRes && Array.isArray(sectionsRes.sections)) {
      cachedAdminSections = sectionsRes.sections;
    }

    renderAdminStats();
    renderAdminUsers();
    renderAdminSectionsSummary();
  } catch (err) {
    console.error('Admin load error:', err);
    showToast(err.message || 'Failed to load admin accounts.', 'error');
  }
}

export function initAdmin() {
  if (initialized) return;
  initialized = true;

  const searchInput = document.getElementById('admin-user-search');
  const statusFilter = document.getElementById('admin-status-filter');
  const backupBtn = document.getElementById('btn-admin-backup');
  const saveSettingsBtn = document.getElementById('btn-save-platform-settings');
  const usersTbody = document.getElementById('admin-users-tbody');

  if (searchInput) {
    searchInput.addEventListener('input', renderAdminUsers);
  }
  if (statusFilter) {
    statusFilter.addEventListener('change', renderAdminUsers);
  }

  if (saveSettingsBtn) {
    saveSettingsBtn.addEventListener('click', async () => {
      if (saveSettingsBtn.disabled) return;
      const allowChk = document.getElementById('chk-allow-user-sections');
      const maxInput = document.getElementById('input-max-sections-per-user');

      const allowUserSectionCreation = allowChk ? Boolean(allowChk.checked) : true;
      const rawMax = maxInput ? Number(maxInput.value) : 5;
      if (!Number.isInteger(rawMax) || rawMax < 1 || rawMax > 50) {
        showToast('Max sections per user must be a whole number between 1 and 50.', 'error');
        return;
      }

      const origText = saveSettingsBtn.textContent;
      saveSettingsBtn.disabled = true;
      saveSettingsBtn.textContent = 'Saving...';

      try {
        const res = await api('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({
            allowUserSectionCreation,
            maxSectionsPerUser: rawMax
          })
        });
        if (res.settings) {
          state.settings = res.settings;
          renderAdminPlatformSettings(res.settings);
        }
        showToast('Platform settings saved!', 'success');
      } catch (err) {
        showToast(err.message || 'Failed to save platform settings.', 'error');
      } finally {
        saveSettingsBtn.disabled = false;
        saveSettingsBtn.textContent = origText;
      }
    });
  }

  if (backupBtn) {
    backupBtn.addEventListener('click', async () => {
      if (backupBtn.disabled) return;
      backupBtn.disabled = true;
      backupBtn.textContent = 'Preparing Backup...';

      try {
        const backupData = await api('/api/admin/backup');
        const dateStr = new Date().toISOString().slice(0, 10);
        const filename = `syntax_error_backup_${dateStr}.json`;
        const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
        const objectUrl = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

        const count = backupData.stats?.reviewerCount ?? (backupData.reviewers?.length || 0);
        showToast(`Backup downloaded (${count} reviewer${count === 1 ? '' : 's'}).`, 'success');
      } catch (err) {
        showToast(err.message || 'Failed to export backup.', 'error');
      } finally {
        backupBtn.disabled = false;
        backupBtn.textContent = 'Backup All Reviewers (JSON)';
      }
    });
  }

  if (usersTbody) {
    usersTbody.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-uact]');
      if (!btn) return;
      const { uact, id, val } = btn.dataset;

      try {
        if (uact === 'role') {
          await api(`/api/admin/users/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ role: val })
          });
          showToast(`Account role updated to ${val}.`, 'success');
        } else if (uact === 'status') {
          await api(`/api/admin/users/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: val })
          });
          showToast(`Account status updated to ${val}.`, 'success');
        } else if (uact === 'delete') {
          if (!confirm('Delete this user account permanently? (Owned reviewers will be preserved.)')) return;
          await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
          showToast('User account deleted. Owned reviewers preserved.', 'success');
        }
        await loadAdminUsers();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
}
