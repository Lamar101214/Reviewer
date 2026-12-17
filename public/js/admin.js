import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { openQuizById } from './quiz.js';
import { refreshLibrary } from './library.js';
import { refreshSections } from './sections.js';

const ADMIN_SUBTABS = ['overview', 'users', 'reviewers', 'sections', 'audit'];

let cachedAdminUsers = [];
let cachedAdminSections = [];
let cachedAdminReviewers = [];
let cachedAdminReports = [];
let cachedAuditEntries = [];
let activeAdminTab = 'overview';
let pendingResetPassUser = null;
let pendingAdminMoveRev = null;
let pendingSectionEdit = null;
let onSectionsChangedCb = null;
let initialized = false;

function formatRelativeTime(isoString) {
  const ts = Date.parse(isoString || '');
  if (!Number.isFinite(ts)) return '';
  const diffMs = Date.now() - ts;
  if (diffMs < 60_000) return 'Just now';
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMs / 3_600_000);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffMs / 86_400_000);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function formatFullTimestamp(isoString) {
  const ts = Date.parse(isoString || '');
  if (!Number.isFinite(ts)) return '';
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

async function copyTextToClipboard(text, successMsg) {
  const val = String(text || '').trim();
  if (!val) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(val);
      showToast(successMsg || 'Copied to clipboard!', 'success');
      return;
    }
  } catch {
    // Fall back to prompt copy below
  }
  try {
    const tmp = document.createElement('textarea');
    tmp.value = val;
    tmp.setAttribute('readonly', '');
    tmp.style.position = 'fixed';
    tmp.style.opacity = '0';
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
    showToast(successMsg || 'Copied to clipboard!', 'success');
  } catch {
    showToast(`Code: ${val}`, 'info');
  }
}

function syncSubtabBadges() {
  const pendingCount = cachedAdminUsers.filter((u) => u.status === 'pending').length;
  const openReportsCount = cachedAdminReports.filter((r) => r && r.status === 'open').length;

  const pendingBadge = document.getElementById('admin-tab-pending-badge');
  if (pendingBadge) {
    pendingBadge.textContent = String(pendingCount);
    pendingBadge.classList.toggle('hidden', pendingCount <= 0);
  }

  const reportsBadge = document.getElementById('admin-tab-reports-badge');
  if (reportsBadge) {
    reportsBadge.textContent = String(openReportsCount);
    reportsBadge.classList.toggle('hidden', openReportsCount <= 0);
  }

  const approveAllBtn = document.getElementById('btn-admin-approve-all');
  if (approveAllBtn) {
    approveAllBtn.disabled = pendingCount <= 0;
    approveAllBtn.textContent =
      pendingCount > 0 ? `Approve All Pending (${pendingCount})` : 'Approve All Pending';
  }
}

function renderAdminStats() {
  const statsEl = document.getElementById('admin-stats');
  if (!statsEl) return;

  const totalUsers = cachedAdminUsers.length;
  const pendingCount = cachedAdminUsers.filter((u) => u.status === 'pending').length;
  const suspendedCount = cachedAdminUsers.filter((u) => u.status === 'suspended').length;
  const distributedCount = cachedAdminReviewers.length > 0
    ? cachedAdminReviewers.filter((r) => r && r.isDistributed).length
    : (Array.isArray(state.distributedReviewers) ? state.distributedReviewers.length : 0);
  const ownedSum = cachedAdminUsers.reduce((sum, u) => sum + (Number(u.ownedReviewers) || 0), 0);
  const totalReviewers = cachedAdminReviewers.length > 0
    ? cachedAdminReviewers.length
    : Math.max(ownedSum, distributedCount);
  const totalSections = cachedAdminSections.length;
  const openReports = cachedAdminReports.filter((r) => r && r.status === 'open').length;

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
    <div class="stat-card" style="border-top-color:${openReports > 0 ? 'var(--crimson-alert)' : 'var(--border-bright)'};">
      <span class="stat-value" style="color:${openReports > 0 ? '#fca5a5' : 'var(--text-silver)'};">${openReports}</span>
      <span class="stat-label">Open Reports</span>
    </div>
  `;

  syncSubtabBadges();
}

function updateBroadcastCharCounter() {
  const input = document.getElementById('input-global-announcement');
  const countEl = document.getElementById('broadcast-char-count');
  if (!input || !countEl) return;
  countEl.textContent = `${input.value.length} / 400`;
}

function renderAdminPlatformSettings(settings) {
  if (!settings || typeof settings !== 'object') return;
  const allowChk = document.getElementById('chk-allow-user-sections');
  const requireApprovalChk = document.getElementById('chk-require-account-approval');
  const maxInput = document.getElementById('input-max-sections-per-user');
  const broadcastInput = document.getElementById('input-global-announcement');
  const broadcastStatus = document.getElementById('admin-broadcast-status');

  if (allowChk) {
    allowChk.checked = settings.allowUserSectionCreation !== false;
  }
  if (requireApprovalChk) {
    requireApprovalChk.checked = Boolean(settings.requireAccountApproval);
  }
  if (maxInput) {
    const val = Number.isInteger(settings.maxSectionsPerUser) ? settings.maxSectionsPerUser : 5;
    maxInput.value = String(val);
  }
  if (broadcastInput) {
    broadcastInput.value = typeof settings.globalAnnouncement === 'string' ? settings.globalAnnouncement : '';
    updateBroadcastCharCounter();
  }
  if (broadcastStatus) {
    const hasActive = Boolean(settings.globalAnnouncement && String(settings.globalAnnouncement).trim());
    broadcastStatus.className = hasActive ? 'badge badge-admin' : 'badge badge-private';
    broadcastStatus.textContent = hasActive ? 'Live on Home' : 'Inactive';
  }
}

function renderAdminUsers() {
  const tbody = document.getElementById('admin-users-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const query = (document.getElementById('admin-user-search')?.value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('admin-status-filter')?.value || 'all';

  const filtered = cachedAdminUsers.filter((u) => {
    const matchesStatus = statusFilter === 'all' || u.status === statusFilter;
    const matchesQuery =
      !query ||
      String(u.displayName || '').toLowerCase().includes(query) ||
      String(u.username || '').toLowerCase().includes(query);
    return matchesStatus && matchesQuery;
  });

  if (filtered.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="6" data-label="" style="text-align:center; color:var(--text-steel); padding:24px;">No matching user accounts found.</td>';
    tbody.appendChild(tr);
    return;
  }

  filtered.forEach((u) => {
    const tr = document.createElement('tr');
    const isSelf = u.id === state.currentUser?.id;
    const safeId = escapeHtml(u.id);
    const safeRole = escapeHtml(u.role);
    const safeStatus = escapeHtml(u.status);
    const safeUsername = escapeHtml(u.username || '');
    const safeDisplay = escapeHtml(u.displayName || u.username || '');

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
      <td data-label="Display Name">${safeDisplay}</td>
      <td data-label="Username">@${safeUsername}</td>
      <td data-label="Role"><span class="badge ${u.role === 'admin' ? 'badge-admin' : 'badge-user'}">${safeRole}</span></td>
      <td data-label="Status"><span class="badge ${statusBadgeClass}">${safeStatus}</span></td>
      <td data-label="Reviewers">${Number(u.ownedReviewers) || 0}</td>
      <td data-label="Actions">
        ${isSelf
          ? '<span style="color:var(--text-steel); font-size:0.8rem;">Current Sovereign Session</span>'
          : `<div class="admin-user-actions">
               ${roleBtn}
               ${statusBtns}
               <button type="button" class="btn-secondary btn-sm" data-uact="reset-pass" data-id="${safeId}" data-username="${safeUsername}" data-display="${safeDisplay}">Reset Password</button>
               <button type="button" class="btn-secondary btn-sm" data-uact="reset-xp" data-id="${safeId}" data-username="${safeUsername}">Reset XP</button>
               <button type="button" class="btn-danger btn-sm" data-uact="delete" data-id="${safeId}">Delete</button>
             </div>`
        }
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function getReviewerLocationLabel(rev) {
  if (rev.sectionId) return rev.sectionName || 'Section';
  if (rev.isDistributed) return 'Admin Vault';
  if (rev.visibility === 'public') return 'Public';
  if (rev.visibility === 'code') return 'Share Code';
  return 'Personal';
}

function renderAdminReviewers() {
  const container = document.getElementById('admin-reviewers-list');
  const countEl = document.getElementById('admin-reviewer-count');
  if (!container) return;

  const query = (document.getElementById('admin-reviewer-search')?.value || '').trim().toLowerCase();
  const filterVal = document.getElementById('admin-reviewer-filter')?.value || 'all';

  const list = Array.isArray(cachedAdminReviewers) ? cachedAdminReviewers : [];
  const filtered = list.filter((rev) => {
    if (!rev) return false;
    if (filterVal === 'section' && !rev.sectionId) return false;
    if (filterVal === 'vault' && !rev.isDistributed) return false;
    if (filterVal === 'personal' && (rev.sectionId || rev.isDistributed)) return false;
    if (filterVal === 'public' && rev.visibility !== 'public') return false;
    if (filterVal === 'hidden' && !rev.isHidden) return false;

    if (query) {
      const hay = [
        rev.title,
        rev.subject,
        rev.category,
        rev.sectionName,
        rev.ownerUsername,
        rev.ownerDisplayName
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} of ${list.length} reviewer${list.length === 1 ? '' : 's'}`;
  }

  if (filtered.length === 0) {
    container.innerHTML = '<div class="card empty-state"><p>No reviewers match the current search or filter.</p></div>';
    return;
  }

  container.innerHTML = filtered
    .map((rev) => {
      const safeId = escapeHtml(rev.id);
      const safeTitle = escapeHtml(rev.title || 'Untitled Reviewer');
      const safeSubject = escapeHtml(rev.subject || 'General');
      const qCount = Number(rev.questionCount) || 0;
      const termLabel = rev.category && rev.category !== 'General' ? rev.category : '';
      const locLabel = getReviewerLocationLabel(rev);
      const ownerRole = String(rev.ownerRole || 'user').toLowerCase();
      const roleClass = ownerRole === 'admin'
        ? 'creator-role-admin'
        : (ownerRole === 'officer' ? 'creator-role-officer' : 'creator-role-user');
      const roleLabel = ownerRole === 'admin' ? 'ADMIN' : (ownerRole === 'officer' ? 'OFFICER' : 'USER');
      const creatorName = rev.ownerDisplayName || (rev.ownerUsername ? `@${rev.ownerUsername}` : 'Unknown');
      const creatorSuffix = rev.ownerDisplayName && rev.ownerUsername && rev.ownerDisplayName !== rev.ownerUsername
        ? ` (@${rev.ownerUsername})`
        : '';

      const badges = [];
      if (rev.isHidden) badges.push('<span class="badge badge-hidden-draft">Hidden Draft</span>');
      if (rev.isPinned) badges.push('<span class="badge badge-admin">Pinned</span>');
      if (rev.sectionId) {
        badges.push(`<span class="badge badge-user">${escapeHtml(locLabel)}</span>`);
      } else if (rev.isDistributed) {
        badges.push('<span class="badge badge-admin">Admin Vault</span>');
      } else if (rev.visibility === 'public') {
        badges.push('<span class="badge badge-visibility badge-visibility-public">Public</span>');
      } else if (rev.visibility === 'code') {
        badges.push('<span class="badge badge-visibility badge-visibility-code">Share Code</span>');
      } else {
        badges.push('<span class="badge badge-visibility badge-visibility-private">Private</span>');
      }
      if (termLabel) {
        badges.push(`<span class="badge badge-private">${escapeHtml(termLabel)}</span>`);
      }

      return `
        <div class="card admin-reviewer-card${rev.isDistributed ? ' card-vault' : ''}">
          <div class="admin-reviewer-info">
            <div class="admin-reviewer-badges">${badges.join('')}</div>
            <div class="admin-reviewer-title">${safeTitle}</div>
            <div class="admin-reviewer-meta">
              <span>${safeSubject}</span>
              <span>•</span>
              <span>${qCount} Question${qCount === 1 ? '' : 's'}</span>
              <span>•</span>
              <span class="creator-role-badge ${roleClass}">${roleLabel}</span>
              <span>${escapeHtml(creatorName + creatorSuffix)}</span>
            </div>
          </div>
          <div class="admin-reviewer-actions">
            <button type="button" class="btn-primary btn-sm" data-ract="study" data-id="${safeId}">Study</button>
            <button type="button" class="btn-secondary btn-sm" data-ract="pin" data-id="${safeId}" data-pinned="${rev.isPinned ? 'true' : 'false'}">${rev.isPinned ? 'Unpin' : 'Pin'}</button>
            <button type="button" class="btn-secondary btn-sm" data-ract="visibility" data-id="${safeId}" data-hidden="${rev.isHidden ? 'true' : 'false'}">${rev.isHidden ? 'Publish' : 'Hide'}</button>
            <button type="button" class="btn-gold btn-sm" data-ract="move" data-id="${safeId}">Move</button>
            <button type="button" class="btn-danger btn-sm" data-ract="delete" data-id="${safeId}">Delete</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderAdminSectionsSummary() {
  const container = document.getElementById('admin-sections-summary');
  if (!container) return;

  const sections = Array.isArray(cachedAdminSections) ? cachedAdminSections : [];
  if (sections.length === 0) {
    container.innerHTML = '<p style="grid-column:1 / -1; color:var(--text-steel); font-size:0.88rem; padding:8px 0;">No sections created on the platform yet.</p>';
    return;
  }

  container.innerHTML = sections
    .map((sec) => {
      const safeId = escapeHtml(sec.id);
      const safeName = escapeHtml(sec.name);
      const safeSchool = escapeHtml(sec.school || '—');
      const safeCode = escapeHtml(sec.inviteCode || '—');
      const members = Number(sec.memberCount) || 0;
      const pending = Number(sec.pendingMemberCount) || 0;
      const reviewers = Number(sec.reviewerCount) || 0;
      const announcement = String(sec.announcement || '').trim();
      const creatorLabel = sec.creatorDisplayName
        ? (sec.creatorUsername && sec.creatorDisplayName !== sec.creatorUsername
            ? `${sec.creatorDisplayName} (@${sec.creatorUsername})`
            : sec.creatorDisplayName)
        : (sec.creatorUsername ? `@${sec.creatorUsername}` : 'System');

      return `
        <div class="card section-card admin-section-card">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap;">
            <div style="min-width:0; flex:1;">
              <div style="font-weight:700; color:var(--text-silver); font-size:0.96rem;">${safeName}</div>
              <div style="font-size:0.8rem; color:var(--text-steel);">${safeSchool}</div>
            </div>
            <span class="invite-code-pill" style="padding:3px 8px; font-size:0.78rem;">${safeCode}</span>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:4px; font-size:0.8rem;">
            <span class="badge badge-user">${members} Member${members === 1 ? '' : 's'}${pending > 0 ? ` (+${pending} pending)` : ''}</span>
            <span class="badge badge-private">${reviewers} Reviewer${reviewers === 1 ? '' : 's'}</span>
            ${sec.requireApproval ? '<span class="badge badge-admin">Approval Gate</span>' : ''}
          </div>
          ${announcement
            ? `<div class="admin-section-announce-preview"><strong>Pinned:</strong> ${escapeHtml(announcement)}</div>`
            : '<div class="admin-section-announce-empty">No pinned announcement</div>'
          }
          <div style="font-size:0.76rem; color:var(--text-muted);">
            Created by ${escapeHtml(creatorLabel)}
          </div>
          <div class="admin-section-actions">
            <button type="button" class="btn-secondary btn-sm" data-sact="copy-code" data-code="${safeCode}">Copy Code</button>
            <button type="button" class="btn-secondary btn-sm" data-sact="rotate-code" data-id="${safeId}" data-name="${safeName}">Rotate Code</button>
            <button type="button" class="btn-gold btn-sm" data-sact="edit-announcement" data-id="${safeId}">Announcement</button>
            <button type="button" class="btn-danger btn-sm" data-sact="delete-section" data-id="${safeId}" data-name="${safeName}">Delete</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderAdminReports() {
  const container = document.getElementById('admin-reports-list');
  if (!container) return;

  const filterStatus = document.getElementById('admin-reports-filter')?.value || 'all';
  const reports = Array.isArray(cachedAdminReports) ? cachedAdminReports : [];
  const filtered = reports.filter((r) => {
    if (!r) return false;
    if (filterStatus === 'all') return true;
    return r.status === filterStatus;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="card empty-state"><p>${filterStatus === 'open' ? 'No open question reports — everything looks clean!' : 'No question reports found for this filter.'}</p></div>`;
    return;
  }

  container.innerHTML = filtered
    .map((rep) => {
      const safeId = escapeHtml(rep.id);
      const status = String(rep.status || 'open').toLowerCase();
      const statusBadge = status === 'open'
        ? '<span class="badge badge-admin">Open</span>'
        : (status === 'resolved'
            ? '<span class="badge badge-user">Resolved</span>'
            : '<span class="badge badge-private">Dismissed</span>');
      const revTitle = escapeHtml(rep.reviewerTitle || 'Deleted Reviewer');
      const revSubj = rep.reviewerSubject ? ` • ${escapeHtml(rep.reviewerSubject)}` : '';
      const secBadge = rep.sectionName
        ? `<span class="badge badge-user">${escapeHtml(rep.sectionName)}</span>`
        : '<span class="badge badge-private">Platform / Personal</span>';
      const qNum = Number.isInteger(Number(rep.questionNumber))
        ? Number(rep.questionNumber)
        : (Number.isInteger(Number(rep.questionIndex)) ? Number(rep.questionIndex) + 1 : 1);
      const qPreview = String(rep.questionPreview || rep.questionText || '').trim();
      const reporterName = rep.reporterDisplayName || rep.reporterName || 'Unknown User';
      const reporterUser = rep.reporterUsername ? ` (@${rep.reporterUsername})` : '';
      const relTime = formatRelativeTime(rep.createdAt);
      const safeRevId = rep.reviewerId ? escapeHtml(rep.reviewerId) : '';

      const actionBtns = status === 'open'
        ? `<button type="button" class="btn-primary btn-sm" data-repact="resolve" data-id="${safeId}">Resolve</button>
           <button type="button" class="btn-secondary btn-sm" data-repact="dismiss" data-id="${safeId}">Dismiss</button>`
        : `<button type="button" class="btn-secondary btn-sm" data-repact="reopen" data-id="${safeId}">Reopen</button>`;

      return `
        <div class="report-item admin-report-card${status !== 'open' ? ' is-closed' : ''}">
          <div class="admin-report-body">
            <div class="admin-report-top">
              ${statusBadge}
              ${secBadge}
              <span class="badge badge-private">Q#${qNum}</span>
              ${relTime ? `<span class="admin-report-time">${escapeHtml(relTime)}</span>` : ''}
            </div>
            <div class="admin-report-reviewer">${revTitle}<span class="admin-report-subject">${revSubj}</span></div>
            ${qPreview ? `<div class="admin-report-preview">${escapeHtml(qPreview)}</div>` : ''}
            <div class="admin-report-reason">“${escapeHtml(rep.reason || '')}”</div>
            <div class="admin-report-meta">Reported by <strong>${escapeHtml(reporterName + reporterUser)}</strong></div>
          </div>
          <div class="admin-report-actions">
            ${actionBtns}
            ${safeRevId ? `<button type="button" class="btn-gold btn-sm" data-repact="open-rev" data-rev-id="${safeRevId}">Open</button>` : ''}
          </div>
        </div>
      `;
    })
    .join('');
}

function getAuditBadgeClass(action) {
  const upper = String(action || '').toUpperCase();
  if (/DELETE|SUSPEND|REMOVE|REVOKE/.test(upper)) return 'badge-locked';
  if (/APPROVE|CREATE|IMPORT|RESOLVE|RESTORE/.test(upper)) return 'badge-user';
  if (/BROADCAST|SETTING|RESET|ROTATE|PROMOTE|DEMOTE|SECTION|REPORT/.test(upper)) return 'badge-admin';
  return 'badge-private';
}

function renderAuditLog() {
  const container = document.getElementById('admin-audit-log');
  if (!container) return;

  const entries = Array.isArray(cachedAuditEntries) ? cachedAuditEntries : [];
  if (entries.length === 0) {
    container.innerHTML = '<div class="card empty-state"><p>No admin audit events recorded yet. State-changing actions will appear here automatically.</p></div>';
    return;
  }

  container.innerHTML = entries
    .map((entry) => {
      const actionText = String(entry.action || 'ADMIN_ACTION').replace(/_/g, ' ');
      const badgeCls = getAuditBadgeClass(entry.action);
      const actor = entry.actorUsername ? `@${entry.actorUsername}` : 'Admin';
      const target = entry.target ? String(entry.target) : '';
      const details = entry.details ? String(entry.details) : '';
      const rel = formatRelativeTime(entry.timestamp);
      const full = formatFullTimestamp(entry.timestamp);

      return `
        <div class="admin-audit-item">
          <div class="admin-audit-top">
            <span class="badge ${badgeCls} audit-action-badge">${escapeHtml(actionText)}</span>
            <span class="admin-audit-actor">${escapeHtml(actor)}</span>
            ${target ? `<span class="admin-audit-target">→ ${escapeHtml(target)}</span>` : ''}
            <span class="admin-audit-time" title="${escapeHtml(full)}">${escapeHtml(rel || full)}</span>
          </div>
          ${details ? `<div class="admin-audit-details">${escapeHtml(details)}</div>` : ''}
        </div>
      `;
    })
    .join('');
}

export function switchAdminSubtab(tabName) {
  const target = ADMIN_SUBTABS.includes(tabName) ? tabName : 'overview';
  activeAdminTab = target;

  document.querySelectorAll('#admin-subtabs [data-admin-tab]').forEach((btn) => {
    const isActive = btn.dataset.adminTab === target;
    btn.classList.toggle('btn-gold', isActive);
    btn.classList.toggle('btn-secondary', !isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });

  ADMIN_SUBTABS.forEach((key) => {
    const panel = document.getElementById(`admin-panel-${key}`);
    if (panel) {
      panel.classList.toggle('hidden', key !== target);
    }
  });

  if (target === 'reviewers') {
    loadAdminReviewers();
  } else if (target === 'sections') {
    loadAdminReports();
  } else if (target === 'audit') {
    loadAdminAuditLog();
  }
}

async function loadAdminReviewers() {
  if (state.currentUser?.role !== 'admin') return;
  try {
    const res = await api('/api/admin/reviewers');
    if (res && Array.isArray(res.reviewers)) {
      cachedAdminReviewers = res.reviewers;
      renderAdminStats();
      renderAdminReviewers();
    }
  } catch (err) {
    console.error('Admin reviewers load error:', err);
  }
}

async function loadAdminReports() {
  if (state.currentUser?.role !== 'admin') return;
  try {
    const res = await api('/api/admin/reports');
    if (res && Array.isArray(res.reports)) {
      cachedAdminReports = res.reports;
      renderAdminStats();
      renderAdminReports();
    }
  } catch (err) {
    console.error('Admin reports load error:', err);
  }
}

async function loadAdminAuditLog() {
  if (state.currentUser?.role !== 'admin') return;
  try {
    const res = await api('/api/admin/audit-log');
    if (res && Array.isArray(res.entries)) {
      cachedAuditEntries = res.entries;
      renderAuditLog();
    }
  } catch (err) {
    console.error('Admin audit log load error:', err);
  }
}

export async function loadAdminUsers() {
  if (state.currentUser?.role !== 'admin') return;
  try {
    const [usersRes, settingsRes, sectionsRes, reviewersRes, reportsRes, auditRes] = await Promise.all([
      api('/api/admin/users'),
      api('/api/admin/settings').catch(() => null),
      api('/api/admin/sections').catch(() => null),
      api('/api/admin/reviewers').catch(() => null),
      api('/api/admin/reports').catch(() => null),
      api('/api/admin/audit-log').catch(() => null)
    ]);

    cachedAdminUsers = usersRes?.users || [];
    if (settingsRes && settingsRes.settings) {
      state.settings = { ...state.settings, ...settingsRes.settings };
      renderAdminPlatformSettings(state.settings);
    }
    if (sectionsRes && Array.isArray(sectionsRes.sections)) {
      cachedAdminSections = sectionsRes.sections;
    }
    if (reviewersRes && Array.isArray(reviewersRes.reviewers)) {
      cachedAdminReviewers = reviewersRes.reviewers;
    }
    if (reportsRes && Array.isArray(reportsRes.reports)) {
      cachedAdminReports = reportsRes.reports;
    }
    if (auditRes && Array.isArray(auditRes.entries)) {
      cachedAuditEntries = auditRes.entries;
    }

    renderAdminStats();
    renderAdminUsers();
    renderAdminReviewers();
    renderAdminSectionsSummary();
    renderAdminReports();
    renderAuditLog();
  } catch (err) {
    console.error('Admin load error:', err);
    showToast(err.message || 'Failed to load admin console.', 'error');
  }
}

function openAdminMoveModal(rev) {
  pendingAdminMoveRev = rev;
  const modal = document.getElementById('admin-move-modal');
  const titleEl = document.getElementById('admin-move-title');
  const selectEl = document.getElementById('admin-move-destination');
  const errBox = document.getElementById('admin-move-error');
  const clearWrap = document.getElementById('admin-move-clear-lock-wrap');
  const clearChk = document.getElementById('chk-admin-move-clear-lock');
  if (!modal || !selectEl) return;

  if (titleEl) titleEl.textContent = `Move: ${rev.title || 'Reviewer'}`;
  if (errBox) errBox.classList.add('hidden');

  selectEl.innerHTML = '';
  const personalOpt = document.createElement('option');
  personalOpt.value = 'personal';
  personalOpt.textContent = 'Personal Library (Owner Private/Shared)';
  selectEl.appendChild(personalOpt);

  const vaultOpt = document.createElement('option');
  vaultOpt.value = 'vault';
  vaultOpt.textContent = 'Admin Distributed Vault';
  selectEl.appendChild(vaultOpt);

  (cachedAdminSections || []).forEach((sec) => {
    const opt = document.createElement('option');
    opt.value = `section:${sec.id}`;
    opt.textContent = sec.school ? `Section: ${sec.name} — ${sec.school}` : `Section: ${sec.name}`;
    selectEl.appendChild(opt);
  });

  if (rev.sectionId) {
    selectEl.value = `section:${rev.sectionId}`;
  } else if (rev.isDistributed) {
    selectEl.value = 'vault';
  } else {
    selectEl.value = 'personal';
  }

  const syncClearLock = () => {
    if (!clearWrap) return;
    const val = selectEl.value || '';
    const showClear = Boolean(rev.isDistributed && val.startsWith('section:'));
    clearWrap.classList.toggle('hidden', !showClear);
    if (clearChk && showClear) clearChk.checked = true;
  };
  selectEl.onchange = syncClearLock;
  syncClearLock();

  modal.classList.remove('hidden');
  selectEl.focus();
}

function openAdminSectionAnnounceModal(sec) {
  pendingSectionEdit = sec;
  const modal = document.getElementById('admin-section-announce-modal');
  const titleEl = document.getElementById('admin-sec-announce-title');
  const inputEl = document.getElementById('admin-sec-announce-input');
  const approvalChk = document.getElementById('chk-admin-sec-require-approval');
  const errBox = document.getElementById('admin-sec-announce-error');
  if (!modal || !inputEl) return;

  if (titleEl) titleEl.textContent = `Edit Section: ${sec.name || 'Section'}`;
  inputEl.value = sec.announcement || '';
  if (approvalChk) approvalChk.checked = Boolean(sec.requireApproval);
  if (errBox) errBox.classList.add('hidden');

  modal.classList.remove('hidden');
  inputEl.focus();
}

export function initAdmin(onSectionsChanged = null) {
  if (typeof onSectionsChanged === 'function') {
    onSectionsChangedCb = onSectionsChanged;
  }
  if (initialized) return;
  initialized = true;

  // Subtab navigation
  const subtabsEl = document.getElementById('admin-subtabs');
  if (subtabsEl) {
    subtabsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-admin-tab]');
      if (!btn) return;
      switchAdminSubtab(btn.dataset.adminTab);
    });
  }

  const refreshAllBtn = document.getElementById('btn-admin-refresh-all');
  if (refreshAllBtn) {
    refreshAllBtn.addEventListener('click', async () => {
      await loadAdminUsers();
      showToast('Admin Command Center refreshed.', 'info');
    });
  }

  // ==================== TAB 1: OVERVIEW, BROADCAST, SETTINGS, BACKUP ====================
  const broadcastInput = document.getElementById('input-global-announcement');
  if (broadcastInput) {
    broadcastInput.addEventListener('input', updateBroadcastCharCounter);
  }

  const publishBroadcastBtn = document.getElementById('btn-publish-broadcast');
  const clearBroadcastBtn = document.getElementById('btn-clear-broadcast');

  async function saveGlobalBroadcast(nextText, triggerBtn) {
    if (triggerBtn && triggerBtn.disabled) return;
    const origText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Saving...';
    }
    try {
      const res = await api('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ globalAnnouncement: nextText })
      });
      if (res.settings) {
        state.settings = { ...state.settings, ...res.settings };
        renderAdminPlatformSettings(state.settings);
      }
      showToast(
        nextText.trim()
          ? 'Platform broadcast published to all student dashboards!'
          : 'Platform broadcast cleared.',
        'success'
      );
      await loadAdminAuditLog();
    } catch (err) {
      showToast(err.message || 'Failed to update broadcast.', 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origText;
      }
    }
  }

  if (publishBroadcastBtn) {
    publishBroadcastBtn.addEventListener('click', () => {
      const text = (broadcastInput?.value || '').trim();
      if (!text) {
        showToast('Enter a broadcast message or click Clear Broadcast.', 'warning');
        broadcastInput?.focus();
        return;
      }
      if (text.length > 400) {
        showToast('Broadcast message must be 400 characters or fewer.', 'error');
        return;
      }
      saveGlobalBroadcast(text, publishBroadcastBtn);
    });
  }

  if (clearBroadcastBtn) {
    clearBroadcastBtn.addEventListener('click', () => {
      saveGlobalBroadcast('', clearBroadcastBtn);
    });
  }

  const saveSettingsBtn = document.getElementById('btn-save-platform-settings');
  if (saveSettingsBtn) {
    saveSettingsBtn.addEventListener('click', async () => {
      if (saveSettingsBtn.disabled) return;
      const allowChk = document.getElementById('chk-allow-user-sections');
      const requireApprovalChk = document.getElementById('chk-require-account-approval');
      const maxInput = document.getElementById('input-max-sections-per-user');

      const allowUserSectionCreation = allowChk ? Boolean(allowChk.checked) : true;
      const requireAccountApproval = requireApprovalChk ? Boolean(requireApprovalChk.checked) : false;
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
            maxSectionsPerUser: rawMax,
            requireAccountApproval
          })
        });
        if (res.settings) {
          state.settings = { ...state.settings, ...res.settings };
          renderAdminPlatformSettings(state.settings);
        }
        showToast('Platform settings saved!', 'success');
        await loadAdminAuditLog();
      } catch (err) {
        showToast(err.message || 'Failed to save platform settings.', 'error');
      } finally {
        saveSettingsBtn.disabled = false;
        saveSettingsBtn.textContent = origText;
      }
    });
  }

  const backupBtn = document.getElementById('btn-admin-backup');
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

  const importBtn = document.getElementById('btn-admin-import-backup');
  const importFileInput = document.getElementById('admin-import-backup-file');
  if (importBtn && importFileInput) {
    importBtn.addEventListener('click', () => {
      importFileInput.value = '';
      importFileInput.click();
    });

    importFileInput.addEventListener('change', async () => {
      const file = importFileInput.files && importFileInput.files[0];
      if (!file) return;
      const origText = importBtn.textContent;
      importBtn.disabled = true;
      importBtn.textContent = 'Importing...';

      try {
        const rawText = await file.text();
        let parsed;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          throw new Error('Selected file is not valid JSON.');
        }

        const reviewers = Array.isArray(parsed)
          ? parsed
          : (Array.isArray(parsed?.reviewers) ? parsed.reviewers : null);
        if (!reviewers || reviewers.length === 0) {
          throw new Error('Backup JSON must contain a non-empty "reviewers" array.');
        }

        const res = await api('/api/admin/import-backup', {
          method: 'POST',
          body: JSON.stringify({ reviewers })
        });
        const imported = Number(res.importedCount) || 0;
        const skipped = Number(res.skippedCount) || 0;
        const invalid = Number(res.invalidCount) || 0;
        const parts = [`${imported} imported`, `${skipped} skipped`];
        if (invalid > 0) parts.push(`${invalid} invalid`);
        showToast(`Safe backup import complete: ${parts.join(', ')}.`, imported > 0 ? 'success' : 'info');

        await Promise.all([loadAdminUsers(), refreshLibrary().catch(() => null)]);
      } catch (err) {
        showToast(err.message || 'Failed to import backup.', 'error');
      } finally {
        importFileInput.value = '';
        importBtn.disabled = false;
        importBtn.textContent = origText;
      }
    });
  }

  // ==================== TAB 2: USERS MANAGEMENT ====================
  const searchInput = document.getElementById('admin-user-search');
  const statusFilter = document.getElementById('admin-status-filter');
  if (searchInput) searchInput.addEventListener('input', renderAdminUsers);
  if (statusFilter) statusFilter.addEventListener('change', renderAdminUsers);

  const approveAllBtn = document.getElementById('btn-admin-approve-all');
  if (approveAllBtn) {
    approveAllBtn.addEventListener('click', async () => {
      const pendingCount = cachedAdminUsers.filter((u) => u.status === 'pending').length;
      if (pendingCount <= 0 || approveAllBtn.disabled) return;
      if (!confirm(`Approve all ${pendingCount} pending user account${pendingCount === 1 ? '' : 's'} now?`)) return;

      approveAllBtn.disabled = true;
      approveAllBtn.textContent = 'Approving...';
      try {
        const res = await api('/api/admin/users/approve-all', { method: 'POST' });
        const count = Number(res.approvedCount) || 0;
        showToast(`Approved ${count} pending account${count === 1 ? '' : 's'}!`, 'success');
        await loadAdminUsers();
      } catch (err) {
        showToast(err.message || 'Failed to approve pending users.', 'error');
      } finally {
        syncSubtabBadges();
      }
    });
  }

  // Create Account Modal
  const btnOpenCreateUser = document.getElementById('btn-admin-create-user');
  const createUserModal = document.getElementById('admin-create-user-modal');
  const createUserForm = document.getElementById('admin-create-user-form');
  const createUserErr = document.getElementById('admin-create-user-error');
  const btnCancelCreateUser = document.getElementById('btn-cancel-admin-create-user');

  if (btnOpenCreateUser && createUserModal && createUserForm) {
    btnOpenCreateUser.addEventListener('click', () => {
      createUserForm.reset();
      if (createUserErr) createUserErr.classList.add('hidden');
      createUserModal.classList.remove('hidden');
      document.getElementById('admin-new-display')?.focus();
    });

    if (btnCancelCreateUser) {
      btnCancelCreateUser.addEventListener('click', () => {
        createUserModal.classList.add('hidden');
      });
    }

    createUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (createUserErr) createUserErr.classList.add('hidden');
      const submitBtn = document.getElementById('btn-submit-admin-create-user');
      if (submitBtn?.disabled) return;

      const displayName = (document.getElementById('admin-new-display')?.value || '').trim();
      const username = (document.getElementById('admin-new-username')?.value || '').trim();
      const password = document.getElementById('admin-new-password')?.value || '';
      const role = document.getElementById('admin-new-role')?.value || 'user';
      const status = document.getElementById('admin-new-status')?.value || 'approved';

      const origText = submitBtn?.textContent || 'Create Account';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating...';
      }

      try {
        const res = await api('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({ displayName, username, password, role, status })
        });
        createUserModal.classList.add('hidden');
        createUserForm.reset();
        showToast(`Created account @${res.user?.username || username}!`, 'success');
        await loadAdminUsers();
      } catch (err) {
        if (createUserErr) {
          createUserErr.textContent = err.message || 'Failed to create user account.';
          createUserErr.classList.remove('hidden');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origText;
        }
      }
    });
  }

  // Reset Password Modal
  const resetPassModal = document.getElementById('admin-reset-pass-modal');
  const resetPassForm = document.getElementById('admin-reset-pass-form');
  const resetPassErr = document.getElementById('admin-reset-pass-error');
  const btnCancelResetPass = document.getElementById('btn-cancel-admin-reset-pass');

  if (btnCancelResetPass && resetPassModal) {
    btnCancelResetPass.addEventListener('click', () => {
      resetPassModal.classList.add('hidden');
      pendingResetPassUser = null;
    });
  }

  if (resetPassForm && resetPassModal) {
    resetPassForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pendingResetPassUser) return;
      if (resetPassErr) resetPassErr.classList.add('hidden');

      const input = document.getElementById('admin-reset-pass-input');
      const submitBtn = document.getElementById('btn-submit-admin-reset-pass');
      if (submitBtn?.disabled) return;

      const newPassword = input?.value || '';
      if (newPassword.length < 6 || newPassword.length > 72) {
        if (resetPassErr) {
          resetPassErr.textContent = 'New password must be between 6 and 72 characters.';
          resetPassErr.classList.remove('hidden');
        }
        return;
      }

      const origText = submitBtn?.textContent || 'Reset Password';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Resetting...';
      }

      try {
        await api(`/api/admin/users/${encodeURIComponent(pendingResetPassUser.id)}/reset-password`, {
          method: 'POST',
          body: JSON.stringify({ newPassword })
        });
        resetPassModal.classList.add('hidden');
        if (input) input.value = '';
        showToast(`Password reset for @${pendingResetPassUser.username}!`, 'success');
        pendingResetPassUser = null;
        await loadAdminAuditLog();
      } catch (err) {
        if (resetPassErr) {
          resetPassErr.textContent = err.message || 'Failed to reset password.';
          resetPassErr.classList.remove('hidden');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origText;
        }
      }
    });
  }

  // Delegated User Row Actions
  const usersTbody = document.getElementById('admin-users-tbody');
  if (usersTbody) {
    usersTbody.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-uact]');
      if (!btn) return;
      const { uact, id, val, username, display } = btn.dataset;
      if (!id) return;

      if (uact === 'reset-pass') {
        pendingResetPassUser = { id, username: username || '', display: display || username || '' };
        const targetEl = document.getElementById('admin-reset-pass-target');
        const inputEl = document.getElementById('admin-reset-pass-input');
        if (targetEl) {
          targetEl.textContent = `Set a new password for ${pendingResetPassUser.display} (@${pendingResetPassUser.username}).`;
        }
        if (inputEl) inputEl.value = '';
        if (resetPassErr) resetPassErr.classList.add('hidden');
        if (resetPassModal) resetPassModal.classList.remove('hidden');
        inputEl?.focus();
        return;
      }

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
        } else if (uact === 'reset-xp') {
          const who = username ? `@${username}` : 'this user';
          if (!confirm(`Reset all XP, streaks, study attempts, and scores for ${who}?\n\nTheir reviewers and questions will NOT be deleted.`)) return;
          await api(`/api/admin/users/${encodeURIComponent(id)}/reset-xp`, { method: 'POST' });
          showToast(`Study XP & scores reset for ${who}.`, 'success');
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

  // ==================== TAB 3: ALL REVIEWERS MODERATION HUB ====================
  const revSearch = document.getElementById('admin-reviewer-search');
  const revFilter = document.getElementById('admin-reviewer-filter');
  const revRefreshBtn = document.getElementById('btn-admin-refresh-reviewers');
  if (revSearch) revSearch.addEventListener('input', renderAdminReviewers);
  if (revFilter) revFilter.addEventListener('change', renderAdminReviewers);
  if (revRefreshBtn) {
    revRefreshBtn.addEventListener('click', async () => {
      await loadAdminReviewers();
      showToast('Reviewers list refreshed.', 'info');
    });
  }

  const reviewersList = document.getElementById('admin-reviewers-list');
  if (reviewersList) {
    reviewersList.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-ract]');
      if (!btn) return;
      const { ract, id, pinned, hidden } = btn.dataset;
      if (!id) return;
      const rev = cachedAdminReviewers.find((r) => r.id === id);

      try {
        if (ract === 'study') {
          await openQuizById(id);
          return;
        }
        if (ract === 'pin') {
          const nextPinned = pinned !== 'true';
          await api(`/api/reviewers/${encodeURIComponent(id)}/meta`, {
            method: 'PATCH',
            body: JSON.stringify({ isPinned: nextPinned })
          });
          showToast(nextPinned ? 'Reviewer pinned to top!' : 'Reviewer unpinned.', 'success');
        } else if (ract === 'visibility') {
          const nextHidden = hidden !== 'true';
          await api(`/api/reviewers/${encodeURIComponent(id)}/meta`, {
            method: 'PATCH',
            body: JSON.stringify({ isHidden: nextHidden })
          });
          showToast(nextHidden ? 'Reviewer hidden as draft.' : 'Reviewer published!', 'success');
        } else if (ract === 'move') {
          if (rev) openAdminMoveModal(rev);
          return;
        } else if (ract === 'delete') {
          const label = rev?.title || 'this reviewer';
          if (!confirm(`Permanently delete "${label}"? This removes the reviewer for all users.`)) return;
          await api(`/api/reviewers/${encodeURIComponent(id)}`, { method: 'DELETE' });
          showToast('Reviewer deleted.', 'success');
        }
        await Promise.all([loadAdminUsers(), refreshLibrary().catch(() => null)]);
      } catch (err) {
        showToast(err.message || 'Reviewer action failed.', 'error');
      }
    });
  }

  // Admin Move Reviewer Modal
  const adminMoveModal = document.getElementById('admin-move-modal');
  const adminMoveForm = document.getElementById('admin-move-form');
  const btnCancelAdminMove = document.getElementById('btn-cancel-admin-move');
  if (btnCancelAdminMove && adminMoveModal) {
    btnCancelAdminMove.addEventListener('click', () => {
      adminMoveModal.classList.add('hidden');
      pendingAdminMoveRev = null;
    });
  }
  if (adminMoveForm && adminMoveModal) {
    adminMoveForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pendingAdminMoveRev) return;

      const selectEl = document.getElementById('admin-move-destination');
      const clearWrap = document.getElementById('admin-move-clear-lock-wrap');
      const clearChk = document.getElementById('chk-admin-move-clear-lock');
      const errBox = document.getElementById('admin-move-error');
      const submitBtn = document.getElementById('btn-submit-admin-move');
      if (submitBtn?.disabled) return;
      if (errBox) errBox.classList.add('hidden');

      const val = String(selectEl?.value || '');
      const payload = {};
      if (val === 'personal') {
        payload.destination = 'personal';
        payload.sectionId = null;
        if (pendingAdminMoveRev.isDistributed) payload.clearPasswordLock = true;
      } else if (val === 'vault') {
        payload.destination = 'vault';
      } else if (val.startsWith('section:')) {
        payload.destination = 'section';
        payload.sectionId = val.slice('section:'.length);
        if (clearWrap && !clearWrap.classList.contains('hidden') && clearChk?.checked) {
          payload.clearPasswordLock = true;
        }
      } else {
        if (errBox) {
          errBox.textContent = 'Please select a valid destination.';
          errBox.classList.remove('hidden');
        }
        return;
      }

      const origText = submitBtn?.textContent || 'Move Reviewer';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Moving...';
      }

      try {
        await api(`/api/reviewers/${encodeURIComponent(pendingAdminMoveRev.id)}/meta`, {
          method: 'PATCH',
          body: JSON.stringify(payload)
        });
        adminMoveModal.classList.add('hidden');
        pendingAdminMoveRev = null;
        showToast('Reviewer relocated successfully!', 'success');
        await Promise.all([loadAdminUsers(), refreshLibrary().catch(() => null)]);
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Failed to move reviewer.';
          errBox.classList.remove('hidden');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origText;
        }
      }
    });
  }

  // ==================== TAB 4: SECTIONS & REPORTS INBOX ====================
  const sectionsSummary = document.getElementById('admin-sections-summary');
  if (sectionsSummary) {
    sectionsSummary.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-sact]');
      if (!btn) return;
      const { sact, id, code, name } = btn.dataset;

      if (sact === 'copy-code') {
        await copyTextToClipboard(code, `Invite code ${code} copied!`);
        return;
      }
      if (!id) return;

      if (sact === 'edit-announcement') {
        const sec = cachedAdminSections.find((s) => s.id === id);
        if (sec) openAdminSectionAnnounceModal(sec);
        return;
      }

      try {
        if (sact === 'rotate-code') {
          if (!confirm(`Generate a new invite code for "${name || 'this section'}"? The old code will stop working.`)) return;
          const res = await api(`/api/admin/sections/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ rotateCode: true })
          });
          showToast(`Invite code rotated to ${res.section?.inviteCode || 'new code'}!`, 'success');
          await loadAdminUsers();
          await refreshSections().catch(() => null);
        } else if (sact === 'delete-section') {
          if (!confirm(`Delete section "${name || 'this section'}"?\n\nAll reviewers and questions in this section will be preserved (unassigned safely).`)) return;
          const res = await api(`/api/admin/sections/${encodeURIComponent(id)}`, {
            method: 'DELETE'
          });
          const preserved = Number(res.preservedReviewers) || 0;
          showToast(
            `Section deleted. ${preserved} reviewer${preserved === 1 ? '' : 's'} preserved safely.`,
            'success'
          );
          await loadAdminUsers();
          await refreshSections().catch(() => null);
          if (typeof onSectionsChangedCb === 'function') {
            await onSectionsChangedCb();
          }
        }
      } catch (err) {
        showToast(err.message || 'Section action failed.', 'error');
      }
    });
  }

  // Edit Section Announcement Modal
  const secAnnModal = document.getElementById('admin-section-announce-modal');
  const secAnnForm = document.getElementById('admin-section-announce-form');
  const btnCancelSecAnn = document.getElementById('btn-cancel-admin-sec-announce');
  if (btnCancelSecAnn && secAnnModal) {
    btnCancelSecAnn.addEventListener('click', () => {
      secAnnModal.classList.add('hidden');
      pendingSectionEdit = null;
    });
  }
  if (secAnnForm && secAnnModal) {
    secAnnForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pendingSectionEdit) return;
      const inputEl = document.getElementById('admin-sec-announce-input');
      const approvalChk = document.getElementById('chk-admin-sec-require-approval');
      const errBox = document.getElementById('admin-sec-announce-error');
      const submitBtn = document.getElementById('btn-submit-admin-sec-announce');
      if (submitBtn?.disabled) return;
      if (errBox) errBox.classList.add('hidden');

      const announcement = (inputEl?.value || '').trim();
      const requireApproval = approvalChk ? Boolean(approvalChk.checked) : Boolean(pendingSectionEdit.requireApproval);
      const origText = submitBtn?.textContent || 'Save Changes';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';
      }

      try {
        await api(`/api/admin/sections/${encodeURIComponent(pendingSectionEdit.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ announcement, requireApproval })
        });
        secAnnModal.classList.add('hidden');
        pendingSectionEdit = null;
        showToast('Section updated!', 'success');
        await loadAdminUsers();
        await refreshSections().catch(() => null);
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Failed to update section.';
          errBox.classList.remove('hidden');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origText;
        }
      }
    });
  }

  // Reports Inbox Filters & Actions
  const reportsFilter = document.getElementById('admin-reports-filter');
  const reportsRefreshBtn = document.getElementById('btn-admin-refresh-reports');
  if (reportsFilter) reportsFilter.addEventListener('change', renderAdminReports);
  if (reportsRefreshBtn) {
    reportsRefreshBtn.addEventListener('click', async () => {
      await loadAdminReports();
      showToast('Reports inbox refreshed.', 'info');
    });
  }

  const reportsList = document.getElementById('admin-reports-list');
  if (reportsList) {
    reportsList.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-repact]');
      if (!btn) return;
      const { repact, id, revId } = btn.dataset;

      if (repact === 'open-rev' && revId) {
        await openQuizById(revId);
        return;
      }
      if (!id) return;

      const statusMap = { resolve: 'resolved', dismiss: 'dismissed', reopen: 'open' };
      const nextStatus = statusMap[repact];
      if (!nextStatus) return;

      try {
        await api(`/api/admin/reports/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus })
        });
        showToast(`Report marked as ${nextStatus}.`, 'success');
        await Promise.all([loadAdminReports(), loadAdminAuditLog()]);
      } catch (err) {
        showToast(err.message || 'Failed to update report.', 'error');
      }
    });
  }

  // ==================== TAB 5: AUDIT LOG ====================
  const auditRefreshBtn = document.getElementById('btn-admin-refresh-audit');
  if (auditRefreshBtn) {
    auditRefreshBtn.addEventListener('click', async () => {
      await loadAdminAuditLog();
      showToast('Audit log refreshed.', 'info');
    });
  }

  switchAdminSubtab(activeAdminTab);
}
