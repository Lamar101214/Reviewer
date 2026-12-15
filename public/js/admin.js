import { api, escapeHtml } from './api.js';
import { state } from './state.js';

export async function loadAdminUsers() {
  if (state.currentUser?.role !== 'admin') return;
  try {
    const data = await api('/api/admin/users');
    const tbody = document.getElementById('admin-users-tbody');
    tbody.innerHTML = '';

    (data.users || []).forEach(u => {
      const tr = document.createElement('tr');
      const isSelf = u.id === state.currentUser.id;
      const isSuspended = u.status === 'suspended';

      const roleBtn = u.role === 'admin'
        ? `<button type="button" class="btn-secondary btn-sm" data-uact="role" data-val="user" data-id="${u.id}">Demote to User</button>`
        : `<button type="button" class="btn-gold btn-sm" data-uact="role" data-val="admin" data-id="${u.id}">Promote to Admin</button>`;

      const statusBtn = isSuspended
        ? `<button type="button" class="btn-primary btn-sm" data-uact="status" data-val="approved" data-id="${u.id}">Approve / Reactivate</button>`
        : `<button type="button" class="btn-danger btn-sm" data-uact="status" data-val="suspended" data-id="${u.id}">Suspend</button>`;

      tr.innerHTML = `
        <td>${escapeHtml(u.displayName)}</td>
        <td>@${escapeHtml(u.username)}</td>
        <td><span class="badge ${u.role === 'admin' ? 'badge-admin' : 'badge-user'}">${u.role}</span></td>
        <td><span class="badge ${isSuspended ? 'badge-locked' : 'badge-user'}">${u.status}</span></td>
        <td>${u.ownedReviewers}</td>
        <td>
          ${isSelf
            ? '<span style="color:var(--text-steel); font-size:0.8rem;">Current Sovereign Session</span>'
            : `<div style="display:flex; flex-wrap:wrap; gap:6px;">
                 ${roleBtn}
                 ${statusBtn}
                 <button type="button" class="btn-danger btn-sm" data-uact="delete" data-id="${u.id}">Delete</button>
               </div>`
          }
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Admin load error:', err);
  }
}

export function initAdmin() {
  document.getElementById('admin-users-tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-uact]');
    if (!btn) return;
    const { uact, id, val } = btn.dataset;

    try {
      if (uact === 'role') {
        await api(`/api/admin/users/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ role: val })
        });
      } else if (uact === 'status') {
        await api(`/api/admin/users/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: val })
        });
      } else if (uact === 'delete') {
        if (!confirm('Delete this user account permanently?')) return;
        await api(`/api/admin/users/${id}`, { method: 'DELETE' });
      }
      await loadAdminUsers();
    } catch (err) {
      alert(err.message);
    }
  });
}
