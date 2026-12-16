import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';

let cachedAdminUsers = [];

function renderAdminStats() {
  const statsEl = document.getElementById('admin-stats');
  if (!statsEl) return;

  const totalUsers = cachedAdminUsers.length;
  const pendingCount = cachedAdminUsers.filter(u => u.status === 'pending').length;
  const suspendedCount = cachedAdminUsers.filter(u => u.status === 'suspended').length;
  const distributedCount = Array.isArray(state.distributedReviewers) ? state.distributedReviewers.length : 0;
  const ownedSum = cachedAdminUsers.reduce((sum, u) => sum + (Number(u.ownedReviewers) || 0), 0);
  const totalReviewers = Math.max(ownedSum, distributedCount);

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
  `;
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
    const data = await api('/api/admin/users');
    cachedAdminUsers = data.users || [];
    renderAdminStats();
    renderAdminUsers();
  } catch (err) {
    console.error('Admin load error:', err);
    showToast(err.message || 'Failed to load admin accounts.', 'error');
  }
}

export function initAdmin() {
  const searchInput = document.getElementById('admin-user-search');
  const statusFilter = document.getElementById('admin-status-filter');
  const backupBtn = document.getElementById('btn-admin-backup');

  if (searchInput) {
    searchInput.addEventListener('input', renderAdminUsers);
  }
  if (statusFilter) {
    statusFilter.addEventListener('change', renderAdminUsers);
  }

  if (backupBtn) {
    backupBtn.addEventListener('click', async () => {
      if (backupBtn.disabled) return;
      backupBtn.disabled = true;
      backupBtn.textContent = 'Preparing Backup...';

      try {
        const backupData = await api('/api/admin/backup');
        const dateStr = new Date().toISOString().slice(0, 10);
        const filename = `syntax_error_3b_backup_${dateStr}.json`;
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

  document.getElementById('admin-users-tbody').addEventListener('click', async (e) => {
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
