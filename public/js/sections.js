import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { openReviewerForEdit, syncCreatorSectionOptions } from './creator.js';

const STORAGE_KEY_ACTIVE_SECTION = 'syntax3b_active_section';

let onDataChangedFn = null;
let navigateFn = null;
let managingSectionId = null;
let lastSectionUserId = null;
let initialized = false;

function persistActiveSection(sectionId) {
  state.activeSectionId = sectionId || 'all';
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_ACTIVE_SECTION, state.activeSectionId);
    }
  } catch {
    // Ignore storage errors
  }
  const select = document.getElementById('active-section-select');
  if (select && Array.from(select.options).some(opt => opt.value === state.activeSectionId)) {
    select.value = state.activeSectionId;
  }
}

async function copyTextToClipboard(text, successMsg = 'Invite code copied to clipboard!') {
  const value = String(text || '').trim();
  if (!value || value === '—') {
    showToast('No invite code available to copy.', 'warning');
    return;
  }

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      showToast(successMsg, 'success');
      return;
    }
  } catch {
    // Fall through to legacy textarea copy fallback
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg, 'success');
  } catch {
    showToast(`Copy manually: ${value}`, 'info');
  }
}

function populateActiveSectionSelect() {
  const select = document.getElementById('active-section-select');
  if (!select) return;

  const sections = Array.isArray(state.sections) ? state.sections : [];
  select.innerHTML = '';

  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = `All Joined Sections — Only Yours (${sections.length})`;
  select.appendChild(allOpt);

  sections.forEach(sec => {
    const opt = document.createElement('option');
    opt.value = sec.id;
    opt.textContent = sec.school ? `${sec.name} — ${sec.school}` : sec.name;
    select.appendChild(opt);
  });

  select.value = state.activeSectionId || 'all';
}

function renderPendingBanner() {
  const banner = document.getElementById('sections-pending-banner');
  if (!banner) return;

  const pending = Array.isArray(state.pendingSections) ? state.pendingSections : [];
  if (pending.length === 0) {
    banner.innerHTML = '';
    banner.classList.add('hidden');
    return;
  }

  const names = pending.map(p => `<strong>${escapeHtml(p.name)}</strong>${p.school ? ` (${escapeHtml(p.school)})` : ''}`);
  banner.innerHTML = `Pending join request${pending.length === 1 ? '' : 's'} awaiting officer approval: ${names.join(', ')}`;
  banner.classList.remove('hidden');
}

function renderSectionsGrid() {
  const grid = document.getElementById('sections-list-grid');
  const empty = document.getElementById('sections-empty');
  const managePanel = document.getElementById('section-manage-panel');
  if (!grid) return;

  const isManaging = Boolean(managingSectionId && managePanel && !managePanel.classList.contains('hidden'));
  const sections = Array.isArray(state.sections) ? state.sections : [];

  if (sections.length === 0) {
    grid.innerHTML = '';
    grid.classList.toggle('hidden', isManaging);
    if (empty) {
      empty.classList.toggle('hidden', isManaging);
      let ctaWrap = empty.querySelector('[data-sec-empty-cta]');
      if (!ctaWrap) {
        ctaWrap = document.createElement('div');
        ctaWrap.className = 'empty-cta-actions';
        ctaWrap.setAttribute('data-sec-empty-cta', '1');
        empty.appendChild(ctaWrap);
      }
      ctaWrap.innerHTML = `
        <button type="button" class="btn-gold btn-sm" data-sact="open-join">+ Join Section</button>
        ${state.canCreateSection ? '<button type="button" class="btn-primary btn-sm" data-sact="open-create">+ Create Section</button>' : ''}
      `;
    }
    return;
  }

  if (empty) empty.classList.add('hidden');
  grid.classList.toggle('hidden', isManaging);

  const isPlatformAdmin = state.currentUser?.role === 'admin';

  grid.innerHTML = sections
    .map(sec => {
      const safeId = escapeHtml(sec.id);
      const safeName = escapeHtml(sec.name);
      const safeSchool = escapeHtml(sec.school || '');
      const safeDesc = escapeHtml(sec.description || '');
      const role = String(sec.myRole || 'member').toLowerCase();
      const canManage = role === 'officer' || role === 'admin' || isPlatformAdmin;

      let roleBadgeClass = 'badge-private';
      let roleLabel = 'STUDY ONLY';
      if (role === 'admin') {
        roleBadgeClass = 'badge-admin';
        roleLabel = sec.isCreator ? 'CREATOR • ADMIN' : 'ADMIN';
      } else if (sec.isCreator) {
        roleBadgeClass = 'badge-admin';
        roleLabel = 'CREATOR';
      } else if (role === 'officer') {
        roleBadgeClass = 'badge-admin';
        roleLabel = 'OFFICER';
      } else if (role === 'contributor') {
        roleBadgeClass = 'badge-user';
        roleLabel = 'CAN POST';
      }
      const memberCount = Number(sec.memberCount) || 0;
      const reviewerCount = Number(sec.reviewerCount) || 0;
      const pendingCount = Number(sec.pendingMemberCount) || 0;
      const hiddenCount = Number(sec.hiddenReviewerCount) || 0;

      const pendingBadge = canManage && pendingCount > 0
        ? `<span class="badge badge-locked">${pendingCount} Pending Request${pendingCount === 1 ? '' : 's'}</span>`
        : '';
      const hiddenBadge = canManage && hiddenCount > 0
        ? `<span class="badge badge-hidden-draft">${hiddenCount} Hidden Draft${hiddenCount === 1 ? '' : 's'}</span>`
        : '';

      const announcementHtml = sec.announcement
        ? `
          <div class="announcement-card" style="margin-top:10px; padding:9px 12px;">
            <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:0.05em; color:var(--sovereign-gold); font-weight:700; margin-bottom:2px;">Announcement</div>
            <div style="font-size:0.83rem; color:var(--text-silver); white-space:pre-wrap;">${escapeHtml(sec.announcement)}</div>
          </div>
        `
        : '';

      const inviteHtml = canManage && sec.inviteCode
        ? `
          <div class="invite-code-pill" style="margin-top:10px;">
            <span style="font-size:0.76rem; color:var(--text-steel);">Invite Code:</span>
            <code>${escapeHtml(sec.inviteCode)}</code>
            <button type="button" class="btn-secondary btn-sm" data-sact="copy-code" data-code="${escapeHtml(sec.inviteCode)}">Copy</button>
          </div>
        `
        : '';

      const manageBtn = canManage
        ? `<button type="button" class="btn-gold btn-sm" data-sact="manage" data-id="${safeId}">Manage</button>`
        : '';

      const leaveBtn = !isPlatformAdmin
        ? `<button type="button" class="btn-danger btn-sm" data-sact="leave" data-id="${safeId}" data-name="${safeName}">Leave</button>`
        : '';

      return `
        <div class="card section-card">
          <div>
            <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
              <span class="badge ${roleBadgeClass}">${roleLabel}</span>
              ${pendingBadge}
              ${hiddenBadge}
            </div>
            <div class="card-title" style="margin-top:8px;">${safeName}</div>
            ${safeSchool ? `<div class="card-meta">${safeSchool}</div>` : ''}
            <div class="card-meta" style="margin-top:4px;">
              ${memberCount} Member${memberCount === 1 ? '' : 's'} • ${reviewerCount} Reviewer${reviewerCount === 1 ? '' : 's'}
            </div>
            ${safeDesc ? `<p style="font-size:0.84rem; color:var(--text-steel); margin-top:8px;">${safeDesc}</p>` : ''}
            ${announcementHtml}
            ${inviteHtml}
          </div>
          <div class="card-actions" style="margin-top:14px;">
            <button type="button" class="btn-primary btn-sm" data-sact="view-reviewers" data-id="${safeId}">View Reviewers</button>
            <button type="button" class="btn-secondary btn-sm" data-sact="leaderboard" data-id="${safeId}">Leaderboard</button>
            ${manageBtn}
            ${leaveBtn}
          </div>
        </div>
      `;
    })
    .join('');
}

function getMembersTableColCount(tbody) {
  const table = tbody?.closest('table');
  const thCount = table ? table.querySelectorAll('thead th').length : 0;
  return thCount > 0 ? thCount : 5;
}

function renderSectionMembers(members) {
  const tbody = document.getElementById('section-members-tbody');
  if (!tbody) return;

  const colCount = getMembersTableColCount(tbody);
  const list = Array.isArray(members) ? members : [];

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colCount}" data-label="" style="text-align:center; color:var(--text-steel); padding:20px;">No members in this section yet.</td></tr>`;
    return;
  }

  const callerId = state.currentUser?.id;
  const callerIsAdmin = state.currentUser?.role === 'admin';
  const activeSec = (state.sections || []).find(s => s && s.id === managingSectionId) || null;
  const sectionCreatorId = activeSec?.createdBy || null;

  tbody.innerHTML = list
    .map(m => {
      const safeUid = escapeHtml(m.userId);
      const safeDisplay = escapeHtml(m.displayName || m.username || 'User');
      const safeUser = escapeHtml(m.username || '');
      const isSelf = m.userId === callerId;
      const isPending = m.status === 'pending';
      const currentRole = ['officer', 'contributor', 'member'].includes(m.role) ? m.role : 'member';
      const isCreator = Boolean(sectionCreatorId && m.userId === sectionCreatorId);
      const targetIsAdmin = m.platformRole === 'admin';

      let roleBadge = '<span class="badge badge-private">STUDY ONLY</span>';
      if (targetIsAdmin) {
        roleBadge = isCreator
          ? '<span class="badge badge-admin">CREATOR • ADMIN</span>'
          : '<span class="badge badge-admin">PLATFORM ADMIN</span>';
      } else if (isCreator) {
        roleBadge = '<span class="badge badge-admin">CREATOR</span>';
      } else if (currentRole === 'officer') {
        roleBadge = '<span class="badge badge-admin">OFFICER</span>';
      } else if (currentRole === 'contributor') {
        roleBadge = '<span class="badge badge-user">CAN POST</span>';
      }

      const statusBadge = isPending
        ? '<span class="badge badge-locked">Pending</span>'
        : '<span class="badge badge-user">Approved</span>';

      const activityText = `${Number(m.questionsReviewed) || 0} Qs • ${Number(m.totalXp) || 0} XP`;

      let actionsHtml = '';
      if (isSelf) {
        actionsHtml = '<span style="color:var(--text-steel); font-size:0.8rem;">You</span>';
      } else if (isPending) {
        actionsHtml = `
          <div style="display:flex; flex-wrap:wrap; gap:6px;">
            <button type="button" class="btn-primary btn-sm" data-mact="approve" data-uid="${safeUid}">Approve</button>
            <button type="button" class="btn-danger btn-sm" data-mact="remove" data-uid="${safeUid}" data-name="${safeDisplay}">Decline</button>
          </div>
        `;
      } else {
        const roleSelectHtml = `
          <select
            class="section-role-select"
            data-mact="role"
            data-uid="${safeUid}"
            data-prev-role="${escapeHtml(currentRole)}"
            aria-label="Section role for ${safeDisplay}"
          >
            <option value="member"${currentRole === 'member' ? ' selected' : ''}>Study Only</option>
            <option value="contributor"${currentRole === 'contributor' ? ' selected' : ''}>Can Post</option>
            <option value="officer"${currentRole === 'officer' ? ' selected' : ''}>Section Officer</option>
          </select>
        `;
        const removeBtn = (!targetIsAdmin || callerIsAdmin)
          ? `<button type="button" class="btn-danger btn-sm" data-mact="remove" data-uid="${safeUid}" data-name="${safeDisplay}">Remove</button>`
          : '';
        actionsHtml = `
          <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
            ${roleSelectHtml}
            ${removeBtn}
          </div>
        `;
      }

      if (colCount >= 6) {
        return `
          <tr>
            <td data-label="Display Name">${safeDisplay}</td>
            <td data-label="Username">@${safeUser}</td>
            <td data-label="Role">${roleBadge}</td>
            <td data-label="Status">${statusBadge}</td>
            <td data-label="Activity">${escapeHtml(activityText)}</td>
            <td data-label="Actions">${actionsHtml}</td>
          </tr>
        `;
      }

      return `
        <tr>
          <td data-label="Member">
            <div style="font-weight:600; color:var(--text-silver);">${safeDisplay}</div>
            <div style="font-size:0.78rem; color:var(--text-steel);">@${safeUser}</div>
          </td>
          <td data-label="Role">${roleBadge}</td>
          <td data-label="Status">${statusBadge}</td>
          <td data-label="Activity">${escapeHtml(activityText)}</td>
          <td data-label="Actions">${actionsHtml}</td>
        </tr>
      `;
    })
    .join('');
}

function renderSectionReports(reports) {
  const container = document.getElementById('section-reports-list');
  if (!container) return;

  const list = Array.isArray(reports) ? reports : [];
  if (list.length === 0) {
    container.innerHTML = `<p style="color:var(--text-steel); font-size:0.86rem; padding:10px 0;">No open question issue reports for this section.</p>`;
    return;
  }

  container.innerHTML = list
    .map(rep => {
      const safeRepId = escapeHtml(rep.id);
      const safeRevId = escapeHtml(rep.reviewerId || '');
      const safeTitle = escapeHtml(rep.reviewerTitle || 'Reviewer');
      const qNum = rep.questionNumber != null ? rep.questionNumber : (Number(rep.questionIndex) + 1);
      const safeReporter = escapeHtml(rep.reporterName || 'Student');
      const safeReason = escapeHtml(rep.reason || '');
      const dateStr = rep.createdAt ? new Date(rep.createdAt).toLocaleDateString() : '';

      const canEditRev = Boolean(rep.reviewerId && rep.reviewerTitle !== 'Deleted Reviewer');

      return `
        <div class="report-item">
          <div style="flex:1 1 260px; min-width:0;">
            <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-bottom:4px;">
              <strong style="color:var(--text-silver);">${safeTitle}</strong>
              <span class="badge badge-locked">Q#${escapeHtml(qNum)}</span>
            </div>
            <div style="font-size:0.76rem; color:var(--text-steel); margin-bottom:6px;">
              Reported by ${safeReporter}${dateStr ? ` • ${escapeHtml(dateStr)}` : ''}
            </div>
            <p style="font-size:0.86rem; color:var(--text-silver); white-space:pre-wrap; word-break:break-word;">${safeReason}</p>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px; flex-shrink:0; align-items:center;">
            ${canEditRev ? `<button type="button" class="btn-secondary btn-sm" data-ract="edit" data-rev-id="${safeRevId}">Edit Reviewer</button>` : ''}
            <button type="button" class="btn-primary btn-sm" data-ract="resolve" data-id="${safeRepId}">Mark Resolved</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function loadSectionMembers(sectionId) {
  const tbody = document.getElementById('section-members-tbody');
  if (!tbody || !sectionId) return;

  const colCount = getMembersTableColCount(tbody);
  if (tbody.children.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colCount}" data-label="" style="text-align:center; color:var(--text-steel); padding:16px;">Loading members...</td></tr>`;
  }
  try {
    const data = await api(`/api/sections/${encodeURIComponent(sectionId)}/members`);
    if (managingSectionId === sectionId) {
      renderSectionMembers(data.members || []);
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="${colCount}" data-label="" style="text-align:center; color:#fca5a5; padding:16px;">${escapeHtml(err.message || 'Failed to load members.')}</td></tr>`;
  }
}

async function loadSectionReports(sectionId) {
  const container = document.getElementById('section-reports-list');
  if (!container || !sectionId) return;

  if (container.children.length === 0) {
    container.innerHTML = `<p style="color:var(--text-steel); font-size:0.86rem;">Loading open reports...</p>`;
  }
  try {
    const data = await api(`/api/reports?sectionId=${encodeURIComponent(sectionId)}&status=open`);
    if (managingSectionId === sectionId) {
      renderSectionReports(data.reports || []);
    }
  } catch (err) {
    container.innerHTML = `<p style="color:#fca5a5; font-size:0.86rem;">${escapeHtml(err.message || 'Failed to load reports.')}</p>`;
  }
}

function closeSectionManager() {
  managingSectionId = null;
  const panel = document.getElementById('section-manage-panel');
  if (panel) panel.classList.add('hidden');
  renderSectionsGrid();
}

export async function openSectionManager(sectionId) {
  let sec = (state.sections || []).find(s => s.id === sectionId);
  if (!sec) {
    await refreshSections();
    sec = (state.sections || []).find(s => s.id === sectionId);
  }
  if (!sec) {
    showToast('Section not found.', 'error');
    return;
  }

  const isAllowed = sec.myRole === 'officer' || sec.myRole === 'admin' || state.currentUser?.role === 'admin';
  if (!isAllowed) {
    showToast('Section Officer or Admin privileges required.', 'error');
    return;
  }

  managingSectionId = sec.id;

  const panel = document.getElementById('section-manage-panel');
  const titleEl = document.getElementById('section-manage-title');
  const codeEl = document.getElementById('sec-invite-code-display');
  const nameInput = document.getElementById('sec-edit-name');
  const schoolInput = document.getElementById('sec-edit-school');
  const descInput = document.getElementById('sec-edit-desc');
  const annInput = document.getElementById('sec-edit-announcement');
  const reqApprovalChk = document.getElementById('chk-sec-require-approval');

  if (titleEl) titleEl.textContent = `Manage: ${sec.name}`;
  if (codeEl) codeEl.textContent = sec.inviteCode || '—';
  if (nameInput) nameInput.value = sec.name || '';
  if (schoolInput) schoolInput.value = sec.school || '';
  if (descInput) descInput.value = sec.description || '';
  if (annInput) annInput.value = sec.announcement || '';
  if (reqApprovalChk) reqApprovalChk.checked = Boolean(sec.requireApproval);

  if (panel) panel.classList.remove('hidden');
  renderSectionsGrid();

  await Promise.all([
    loadSectionMembers(sec.id),
    loadSectionReports(sec.id)
  ]);
}

function openJoinModal() {
  const modal = document.getElementById('join-section-modal');
  const errBox = document.getElementById('join-section-error');
  const input = document.getElementById('join-invite-code');
  if (errBox) {
    errBox.textContent = '';
    errBox.classList.add('hidden');
  }
  if (input) input.value = '';
  if (modal) modal.classList.remove('hidden');
  if (input) input.focus();
}

function openCreateModal() {
  const modal = document.getElementById('create-section-modal');
  const errBox = document.getElementById('create-section-error');
  const form = document.getElementById('create-section-form');
  if (errBox) {
    errBox.textContent = '';
    errBox.classList.add('hidden');
  }
  if (form) form.reset();
  if (modal) modal.classList.remove('hidden');
  const nameInput = document.getElementById('create-sec-name');
  if (nameInput) nameInput.focus();
}

export async function refreshSections() {
  if (!state.currentUser) return;
  if (lastSectionUserId && lastSectionUserId !== state.currentUser.id) {
    closeSectionManager();
  }
  lastSectionUserId = state.currentUser.id;
  try {
    const data = await api('/api/sections');
    state.sections = Array.isArray(data.sections) ? data.sections : [];
    state.pendingSections = Array.isArray(data.pendingSections) ? data.pendingSections : [];
    state.canCreateSection = Boolean(data.canCreateSection);

    // Validate activeSectionId against current accessible sections
    const validActive =
      state.activeSectionId === 'all' ||
      state.sections.some(s => s.id === state.activeSectionId);
    if (!validActive) {
      persistActiveSection('all');
    }

    populateActiveSectionSelect();

    const createBtn = document.getElementById('btn-open-create-section');
    if (createBtn) {
      createBtn.classList.toggle('hidden', !state.canCreateSection);
    }

    try {
      syncCreatorSectionOptions();
    } catch {
      // Safe guard if creator options DOM is not ready
    }

    // If manage panel is open, keep it synced (including live members & open reports) or close if section disappeared
    let shouldRefreshManageDetails = false;
    if (managingSectionId) {
      const stillExists = state.sections.find(s => s.id === managingSectionId);
      const stillOfficer =
        stillExists &&
        (stillExists.myRole === 'officer' || stillExists.myRole === 'admin' || state.currentUser?.role === 'admin');
      if (!stillOfficer) {
        closeSectionManager();
      } else {
        const panel = document.getElementById('section-manage-panel');
        const titleEl = document.getElementById('section-manage-title');
        const codeEl = document.getElementById('sec-invite-code-display');
        if (titleEl) titleEl.textContent = `Manage: ${stillExists.name}`;
        if (codeEl && stillExists.inviteCode) codeEl.textContent = stillExists.inviteCode;
        if (panel && !panel.classList.contains('hidden')) {
          shouldRefreshManageDetails = true;
        }
      }
    }

    renderPendingBanner();
    renderSectionsGrid();

    if (shouldRefreshManageDetails && managingSectionId) {
      await Promise.all([
        loadSectionMembers(managingSectionId),
        loadSectionReports(managingSectionId)
      ]);
    }
  } catch (err) {
    console.error('Refresh sections error:', err);
    showToast(err.message || 'Failed to load sections.', 'error');
  }
}

export function initSections(onSectionDataChanged, navigateToView) {
  onDataChangedFn = onSectionDataChanged;
  navigateFn = navigateToView;
  if (initialized) return;
  initialized = true;

  if (typeof window !== 'undefined') {
    window.addEventListener('app:session-expired', () => {
      managingSectionId = null;
      lastSectionUserId = null;
      const panel = document.getElementById('section-manage-panel');
      if (panel) panel.classList.add('hidden');
    });
  }

  // Join Section Modal wiring
  const openJoinBtn = document.getElementById('btn-open-join-section');
  if (openJoinBtn) {
    openJoinBtn.addEventListener('click', openJoinModal);
  }

  const cancelJoinBtn = document.getElementById('btn-cancel-join-section');
  if (cancelJoinBtn) {
    cancelJoinBtn.addEventListener('click', () => {
      const modal = document.getElementById('join-section-modal');
      if (modal) modal.classList.add('hidden');
    });
  }

  const joinForm = document.getElementById('join-section-form');
  if (joinForm) {
    joinForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('join-section-error');
      const codeInput = document.getElementById('join-invite-code');
      const submitBtn = document.getElementById('btn-submit-join-section');
      if (submitBtn?.disabled) return;

      const inviteCode = (codeInput?.value || '').trim().toUpperCase();
      if (!inviteCode) {
        if (errBox) {
          errBox.textContent = 'Please enter a section invite code.';
          errBox.classList.remove('hidden');
        }
        return;
      }

      if (errBox) errBox.classList.add('hidden');
      const origText = submitBtn?.textContent || 'Join Section';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Joining...';
      }

      try {
        const res = await api('/api/sections/join', {
          method: 'POST',
          body: JSON.stringify({ inviteCode })
        });
        const modal = document.getElementById('join-section-modal');
        if (modal) modal.classList.add('hidden');

        if (res.alreadyMember) {
          showToast('You are already a member of this section.', 'info');
          if (res.section?.id) persistActiveSection(res.section.id);
        } else if (res.status === 'pending') {
          showToast(res.message || 'Join request sent! Awaiting section officer approval.', 'info');
        } else {
          if (res.section?.id) persistActiveSection(res.section.id);
          showToast(`Joined ${res.section?.name || 'section'}!`, 'success');
        }

        await refreshSections();
        if (typeof onDataChangedFn === 'function') {
          await onDataChangedFn();
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Failed to join section.';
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

  // Create Section Modal wiring
  const openCreateBtn = document.getElementById('btn-open-create-section');
  if (openCreateBtn) {
    openCreateBtn.addEventListener('click', openCreateModal);
  }

  const cancelCreateBtn = document.getElementById('btn-cancel-create-section');
  if (cancelCreateBtn) {
    cancelCreateBtn.addEventListener('click', () => {
      const modal = document.getElementById('create-section-modal');
      if (modal) modal.classList.add('hidden');
    });
  }

  const createForm = document.getElementById('create-section-form');
  if (createForm) {
    createForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('create-section-error');
      const submitBtn = document.getElementById('btn-submit-create-section');
      if (submitBtn?.disabled) return;

      const name = (document.getElementById('create-sec-name')?.value || '').trim();
      const school = (document.getElementById('create-sec-school')?.value || '').trim();
      const description = (document.getElementById('create-sec-desc')?.value || '').trim();
      const customInviteCode = (document.getElementById('create-sec-code')?.value || '').trim();
      const requireApproval = Boolean(document.getElementById('chk-create-sec-approval')?.checked);

      if (name.length < 2) {
        if (errBox) {
          errBox.textContent = 'Section name must be at least 2 characters.';
          errBox.classList.remove('hidden');
        }
        return;
      }

      if (errBox) errBox.classList.add('hidden');
      const origText = submitBtn?.textContent || 'Create Section';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating...';
      }

      try {
        const payload = { name, school, description, requireApproval };
        if (customInviteCode) {
          payload.customInviteCode = customInviteCode;
        }

        const res = await api('/api/sections', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        const modal = document.getElementById('create-section-modal');
        if (modal) modal.classList.add('hidden');

        if (res.section?.id) {
          persistActiveSection(res.section.id);
        }
        showToast(
          `Section "${res.section?.name || name}" created! Invite code: ${res.section?.inviteCode || ''}`,
          'success'
        );

        await refreshSections();
        if (typeof onDataChangedFn === 'function') {
          await onDataChangedFn();
        }
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Failed to create section.';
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

  // Delegated actions on Sections grid & empty state
  const handleSectionListClick = async (e) => {
    const btn = e.target.closest('button[data-sact]');
    if (!btn) return;
    const { sact, id, code, name } = btn.dataset;

    if (sact === 'open-join') {
      openJoinModal();
    } else if (sact === 'open-create') {
      openCreateModal();
    } else if (sact === 'copy-code') {
      await copyTextToClipboard(code);
    } else if (sact === 'view-reviewers' && id) {
      persistActiveSection(id);
      state.libraryTab = 'section';
      if (typeof navigateFn === 'function') navigateFn('library');
    } else if (sact === 'leaderboard' && id) {
      persistActiveSection(id);
      if (typeof navigateFn === 'function') navigateFn('leaderboard');
    } else if (sact === 'manage' && id) {
      await openSectionManager(id);
    } else if (sact === 'leave' && id) {
      if (!confirm(`Leave "${name || 'this section'}"? You will need an invite code to rejoin.`)) return;
      try {
        await api(`/api/sections/${encodeURIComponent(id)}/leave`, { method: 'POST' });
        if (state.activeSectionId === id) {
          persistActiveSection('all');
        }
        showToast(`Left ${name || 'section'}.`, 'success');
        await refreshSections();
        if (typeof onDataChangedFn === 'function') {
          await onDataChangedFn();
        }
      } catch (err) {
        showToast(err.message || 'Failed to leave section.', 'error');
      }
    }
  };

  const sectionsGrid = document.getElementById('sections-list-grid');
  if (sectionsGrid) sectionsGrid.addEventListener('click', handleSectionListClick);
  const sectionsEmpty = document.getElementById('sections-empty');
  if (sectionsEmpty) sectionsEmpty.addEventListener('click', handleSectionListClick);

  // Officer Manage Panel controls
  const closeManageBtn = document.getElementById('btn-close-section-manage');
  if (closeManageBtn) {
    closeManageBtn.addEventListener('click', closeSectionManager);
  }

  const copyInviteBtn = document.getElementById('btn-copy-invite');
  if (copyInviteBtn) {
    copyInviteBtn.addEventListener('click', async () => {
      const codeEl = document.getElementById('sec-invite-code-display');
      await copyTextToClipboard(codeEl?.textContent || '');
    });
  }

  const rotateInviteBtn = document.getElementById('btn-rotate-invite');
  if (rotateInviteBtn) {
    rotateInviteBtn.addEventListener('click', async () => {
      if (!managingSectionId || rotateInviteBtn.disabled) return;
      if (!confirm('Generate a new invite code? The previous invite code will immediately stop working.')) return;

      rotateInviteBtn.disabled = true;
      const origText = rotateInviteBtn.textContent;
      rotateInviteBtn.textContent = 'Rotating...';
      try {
        const res = await api(`/api/sections/${encodeURIComponent(managingSectionId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ rotateInviteCode: true })
        });
        const codeEl = document.getElementById('sec-invite-code-display');
        if (codeEl && res.section?.inviteCode) {
          codeEl.textContent = res.section.inviteCode;
        }
        showToast(`Invite code rotated to ${res.section?.inviteCode || 'new code'}.`, 'success');
        await refreshSections();
      } catch (err) {
        showToast(err.message || 'Failed to rotate invite code.', 'error');
      } finally {
        rotateInviteBtn.disabled = false;
        rotateInviteBtn.textContent = origText;
      }
    });
  }

  const settingsForm = document.getElementById('section-settings-form');
  if (settingsForm) {
    settingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!managingSectionId) return;
      const saveBtn = document.getElementById('btn-save-section-settings');
      if (saveBtn?.disabled) return;

      const name = (document.getElementById('sec-edit-name')?.value || '').trim();
      const school = (document.getElementById('sec-edit-school')?.value || '').trim();
      const description = (document.getElementById('sec-edit-desc')?.value || '').trim();
      const announcement = (document.getElementById('sec-edit-announcement')?.value || '').trim();
      const requireApproval = Boolean(document.getElementById('chk-sec-require-approval')?.checked);

      if (name.length < 2) {
        showToast('Section name must be at least 2 characters.', 'error');
        return;
      }

      const origText = saveBtn?.textContent || 'Save Settings';
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
      }

      try {
        const res = await api(`/api/sections/${encodeURIComponent(managingSectionId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, school, description, announcement, requireApproval })
        });
        const titleEl = document.getElementById('section-manage-title');
        if (titleEl && res.section?.name) {
          titleEl.textContent = `Manage: ${res.section.name}`;
        }
        showToast('Section settings saved!', 'success');
        await refreshSections();
        if (typeof onDataChangedFn === 'function') {
          await onDataChangedFn();
        }
      } catch (err) {
        showToast(err.message || 'Failed to save section settings.', 'error');
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = origText;
        }
      }
    });
  }

  const deleteBtn = document.getElementById('btn-delete-section');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (!managingSectionId || deleteBtn.disabled) return;
      const sec = (state.sections || []).find(s => s.id === managingSectionId);
      const secName = sec?.name || 'this section';

      const confirmation = prompt(
        `Delete section "${secName}"?\n\nNOTE: All reviewers and Q&As in this section are preserved safely in their owners' Personal Library.\nType DELETE to confirm:`
      );
      if (confirmation !== 'DELETE') {
        if (confirmation !== null) {
          showToast('Deletion cancelled. Type DELETE exactly to delete this section.', 'info');
        }
        return;
      }

      deleteBtn.disabled = true;
      try {
        const deletedId = managingSectionId;
        await api(`/api/sections/${encodeURIComponent(deletedId)}`, { method: 'DELETE' });
        if (state.activeSectionId === deletedId) {
          persistActiveSection('all');
        }
        closeSectionManager();
        showToast('Section deleted. All reviewers and Q&As were safely preserved.', 'success');
        await refreshSections();
        if (typeof onDataChangedFn === 'function') {
          await onDataChangedFn();
        }
      } catch (err) {
        showToast(err.message || 'Failed to delete section.', 'error');
      } finally {
        deleteBtn.disabled = false;
      }
    });
  }

  // Members table actions (buttons + 3-role select)
  const membersTbody = document.getElementById('section-members-tbody');
  if (membersTbody) {
    membersTbody.addEventListener('change', async (e) => {
      const sel = e.target.closest('select[data-mact="role"]');
      if (!sel || !managingSectionId) return;
      const uid = sel.dataset.uid;
      const prevRole = sel.dataset.prevRole || 'member';
      const nextRole = sel.value;
      if (!uid || !['member', 'contributor', 'officer'].includes(nextRole) || nextRole === prevRole) {
        return;
      }

      sel.disabled = true;
      try {
        await api(`/api/sections/${encodeURIComponent(managingSectionId)}/members/${encodeURIComponent(uid)}`, {
          method: 'PATCH',
          body: JSON.stringify({ role: nextRole })
        });
        const label =
          nextRole === 'officer'
            ? 'Section Officer'
            : (nextRole === 'contributor' ? 'Can Post (Contributor)' : 'Study Only');
        showToast(`Member role updated to ${label}.`, 'success');
        await refreshSections();
      } catch (err) {
        sel.value = prevRole;
        sel.disabled = false;
        showToast(err.message || 'Failed to update member role.', 'error');
      }
    });

    membersTbody.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-mact]');
      if (!btn || !managingSectionId) return;
      const { mact, uid, name } = btn.dataset;
      if (!uid) return;

      btn.disabled = true;
      try {
        if (mact === 'approve') {
          await api(`/api/sections/${encodeURIComponent(managingSectionId)}/members/${encodeURIComponent(uid)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'approved' })
          });
          showToast('Member approved!', 'success');
        } else if (mact === 'remove') {
          if (!confirm(`Remove ${name || 'this member'} from the section?`)) {
            btn.disabled = false;
            return;
          }
          await api(`/api/sections/${encodeURIComponent(managingSectionId)}/members/${encodeURIComponent(uid)}`, {
            method: 'DELETE'
          });
          showToast('Member removed from section.', 'success');
        }

        await refreshSections();
      } catch (err) {
        btn.disabled = false;
        showToast(err.message || 'Failed to update section member.', 'error');
      }
    });
  }

  // Reports list actions
  const reportsList = document.getElementById('section-reports-list');
  if (reportsList) {
    reportsList.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-ract]');
      if (!btn) return;
      const { ract, id, revId } = btn.dataset;

      if (ract === 'edit' && revId) {
        await openReviewerForEdit(revId);
      } else if (ract === 'resolve' && id) {
        btn.disabled = true;
        try {
          await api(`/api/reports/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'resolved' })
          });
          showToast('Question report marked as resolved.', 'success');
          if (managingSectionId) {
            await loadSectionReports(managingSectionId);
          }
          if (typeof onDataChangedFn === 'function') {
            await onDataChangedFn();
          }
        } catch (err) {
          btn.disabled = false;
          showToast(err.message || 'Failed to resolve report.', 'error');
        }
      }
    });
  }
}
