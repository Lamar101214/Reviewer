import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { refreshLibrary } from './library.js';

let navigateWorkspace = null;
let editingOriginalSectionId = null;
let canEditSectionAssignment = true;

function getEligibleCreatorSections() {
  const sections = Array.isArray(state.sections) ? state.sections : [];
  const isAdmin = state.currentUser?.role === 'admin';
  if (isAdmin) {
    return sections.filter(s => s && s.id);
  }
  return sections.filter(
    s => s && s.id && (s.myRole === 'officer' || s.myRole === 'admin')
  );
}

function syncCreatorVisibility() {
  const sectionSelect = document.getElementById('rev-section');
  const pinWrap = document.getElementById('creator-pin-wrap');
  const chkPin = document.getElementById('chk-pin-reviewer');
  const adminDistPanel = document.getElementById('admin-distribute-panel');
  const chkDistribute = document.getElementById('chk-distribute');
  const distPassWrapper = document.getElementById('dist-pass-wrapper');
  const distPassInput = document.getElementById('dist-password');

  const sectionVal = (sectionSelect?.value || '').trim();
  const hasSection = Boolean(sectionVal);
  const isEditing = Boolean(state.editingReviewerId);
  const isAdmin = state.currentUser?.role === 'admin';

  if (pinWrap) {
    pinWrap.classList.toggle('hidden', !hasSection);
  }
  if (!hasSection && chkPin) {
    chkPin.checked = false;
  }

  if (adminDistPanel) {
    const showLegacyAdminDist = !isEditing && !hasSection && isAdmin;
    adminDistPanel.classList.toggle('hidden', !showLegacyAdminDist);
    if (!showLegacyAdminDist) {
      if (chkDistribute) chkDistribute.checked = false;
      if (distPassWrapper) distPassWrapper.classList.add('hidden');
      if (distPassInput && hasSection) distPassInput.value = '';
    }
  }
}

export function syncCreatorSectionOptions(preferredSectionId) {
  const sectionSelect = document.getElementById('rev-section');
  if (!sectionSelect) {
    syncCreatorVisibility();
    return;
  }

  const targetValue = preferredSectionId !== undefined
    ? String(preferredSectionId || '')
    : String(sectionSelect.value || '');

  const eligible = getEligibleCreatorSections();
  sectionSelect.innerHTML = '';

  const personalOpt = document.createElement('option');
  personalOpt.value = '';
  personalOpt.textContent = 'My Personal Library';
  sectionSelect.appendChild(personalOpt);

  for (const sec of eligible) {
    const opt = document.createElement('option');
    opt.value = sec.id;
    opt.textContent = sec.school ? `${sec.name} (${sec.school})` : sec.name;
    sectionSelect.appendChild(opt);
  }

  const hasTarget = targetValue && eligible.some(s => s.id === targetValue);
  sectionSelect.value = hasTarget ? targetValue : '';

  syncCreatorVisibility();
}

function setCreatorMode(mode) {
  const modeAiBtn = document.getElementById('mode-ai-btn');
  const modeManualBtn = document.getElementById('mode-manual-btn');
  const panelAi = document.getElementById('panel-ai-mode');
  const panelManual = document.getElementById('panel-manual-mode');

  state.creatorMode = mode;
  if (mode === 'manual') {
    if (modeManualBtn) modeManualBtn.className = 'btn-primary btn-sm';
    if (modeAiBtn) modeAiBtn.className = 'btn-secondary btn-sm';
    if (panelManual) panelManual.classList.remove('hidden');
    if (panelAi) panelAi.classList.add('hidden');
    if (state.draftQuestions.length === 0) {
      addBlankQuestion();
    }
    renderQuestionEditor();
  } else {
    if (modeAiBtn) modeAiBtn.className = 'btn-primary btn-sm';
    if (modeManualBtn) modeManualBtn.className = 'btn-secondary btn-sm';
    if (panelAi) panelAi.classList.remove('hidden');
    if (panelManual) panelManual.classList.add('hidden');
    updateSaveBar();
  }
}

export async function openReviewerForEdit(id) {
  try {
    const data = await api(`/api/reviewers/${encodeURIComponent(id)}`);
    const rev = data.reviewer;
    if (!rev) {
      throw new Error('Reviewer not found.');
    }

    // Clear transient creator inputs before populating edit data
    state.uploadedImages = [];
    renderThumbs();
    const creatorAlert = document.getElementById('creator-alert');
    const bulkBox = document.getElementById('bulk-json-box');
    const bulkInput = document.getElementById('bulk-json-input');
    const distPass = document.getElementById('dist-password');
    const chkDist = document.getElementById('chk-distribute');
    const distWrap = document.getElementById('dist-pass-wrapper');
    if (creatorAlert) creatorAlert.classList.add('hidden');
    if (bulkBox) bulkBox.classList.add('hidden');
    if (bulkInput) bulkInput.value = '';
    if (distPass) distPass.value = '';
    if (chkDist) chkDist.checked = false;
    if (distWrap) distWrap.classList.add('hidden');

    state.editingReviewerId = rev.id;
    editingOriginalSectionId = rev.sectionId || null;

    const titleEl = document.getElementById('rev-title');
    const subjectEl = document.getElementById('rev-subject');
    if (titleEl) titleEl.value = rev.title || '';
    if (subjectEl) subjectEl.value = rev.subject || '';

    const eligible = getEligibleCreatorSections();
    const canAssignExisting = !rev.sectionId || eligible.some(s => s.id === rev.sectionId);
    canEditSectionAssignment = canAssignExisting;

    syncCreatorSectionOptions(canAssignExisting ? (rev.sectionId || '') : '');

    const categorySelect = document.getElementById('rev-category');
    if (categorySelect) {
      const cat = rev.category || 'General';
      const hasOpt = Array.from(categorySelect.options).some(o => o.value === cat);
      categorySelect.value = hasOpt ? cat : 'General';
    }

    const chkPin = document.getElementById('chk-pin-reviewer');
    if (chkPin) {
      chkPin.checked = Boolean(rev.isPinned);
    }

    const rawQuestions = Array.isArray(rev.questions) ? rev.questions : [];
    state.draftQuestions = rawQuestions.map((q, idx) => normalizeQuestion(q, idx));
    renumberQuestions();

    const editBanner = document.getElementById('edit-mode-banner');
    const editLabel = document.getElementById('edit-mode-label');
    if (editLabel) editLabel.textContent = `Editing Reviewer: ${rev.title}`;
    if (editBanner) editBanner.classList.remove('hidden');

    // Distribution settings are managed from Library Vault controls during edit
    const adminDistPanel = document.getElementById('admin-distribute-panel');
    if (adminDistPanel) adminDistPanel.classList.add('hidden');
    const saveBtn = document.getElementById('btn-save-reviewer');
    if (saveBtn) saveBtn.textContent = 'Update Reviewer';

    syncCreatorVisibility();
    setCreatorMode('manual');
    if (navigateWorkspace) navigateWorkspace('creator');
  } catch (err) {
    showToast(err.message || 'Failed to load reviewer for editing.', 'error');
  }
}

function syncActiveSectionContext(sectionId) {
  if (!sectionId) return;
  if (state.activeSectionId && state.activeSectionId !== 'all' && state.activeSectionId !== sectionId) {
    state.activeSectionId = sectionId;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('syntax3b_active_section', sectionId);
      }
    } catch {
      // Ignore storage errors
    }
    const activeSecSelect = document.getElementById('active-section-select');
    if (activeSecSelect && Array.from(activeSecSelect.options).some(o => o.value === sectionId)) {
      activeSecSelect.value = sectionId;
    }
  }
}

export function initCreator(onSavedNavigate) {
  navigateWorkspace = onSavedNavigate;

  const modeAiBtn = document.getElementById('mode-ai-btn');
  const modeManualBtn = document.getElementById('mode-manual-btn');
  const chkDistribute = document.getElementById('chk-distribute');
  const distPassWrapper = document.getElementById('dist-pass-wrapper');
  const sectionSelect = document.getElementById('rev-section');

  // Pre-fill saved local key only when server key is not configured
  const keyInput = document.getElementById('gemini-api-key');
  const savedLocalKey = localStorage.getItem('syntax3b_gemini_key');
  if (keyInput) {
    keyInput.value = (!state.hasServerGeminiKey && savedLocalKey) ? savedLocalKey : '';
  }

  // Toggle AI vs Manual mode
  if (modeAiBtn) modeAiBtn.addEventListener('click', () => setCreatorMode('ai'));
  if (modeManualBtn) modeManualBtn.addEventListener('click', () => setCreatorMode('manual'));

  if (sectionSelect) {
    sectionSelect.addEventListener('change', () => {
      syncCreatorVisibility();
    });
  }

  const btnCancelEdit = document.getElementById('btn-cancel-edit');
  if (btnCancelEdit) {
    btnCancelEdit.addEventListener('click', () => {
      resetCreatorForm();
      if (navigateWorkspace) navigateWorkspace('library');
    });
  }

  if (chkDistribute && distPassWrapper) {
    chkDistribute.addEventListener('change', () => {
      distPassWrapper.classList.toggle('hidden', !chkDistribute.checked);
    });
  }

  // Dropzone & Paste Handlers
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');

  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer.files) handleFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener('change', (e) => {
      if (e.target.files) handleFiles(e.target.files);
      fileInput.value = '';
    });
  }

  window.addEventListener('paste', (e) => {
    const viewCreator = document.getElementById('view-creator');
    if (!viewCreator || viewCreator.classList.contains('hidden')) return;
    if (state.creatorMode !== 'ai') return;
    const items = e.clipboardData?.items || [];
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) handleFiles(files);
  });

  const btnClearImgs = document.getElementById('btn-clear-imgs');
  if (btnClearImgs) {
    btnClearImgs.addEventListener('click', () => {
      state.uploadedImages = [];
      renderThumbs();
    });
  }

  // Automatic AI Extraction
  const btnRunAi = document.getElementById('btn-run-ai');
  if (btnRunAi) {
    btnRunAi.addEventListener('click', async () => {
      const alertBox = document.getElementById('creator-alert');
      if (alertBox) alertBox.classList.add('hidden');

      if (state.uploadedImages.length === 0) {
        if (alertBox) {
          alertBox.textContent = 'Paste (Ctrl+V) or upload at least one exam page image first.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      const userApiKey = state.hasServerGeminiKey
        ? ''
        : (document.getElementById('gemini-api-key')?.value || '').trim();
      if (!state.hasServerGeminiKey && userApiKey) {
        localStorage.setItem('syntax3b_gemini_key', userApiKey);
      }

      btnRunAi.disabled = true;
      btnRunAi.textContent = 'Extracting Verbatim Questions...';

      try {
        const data = await api('/api/extract', {
          method: 'POST',
          body: JSON.stringify({
            images: state.uploadedImages.map(i => ({ base64: i.base64, mimeType: i.mimeType })),
            userApiKey
          })
        });

        const rawQuestions = Array.isArray(data.questions) ? data.questions : [];
        const extracted = rawQuestions
          .map((q, idx) => normalizeQuestion(q, idx))
          .sort((a, b) => a.number - b.number);
        if (extracted.length === 0) {
          throw new Error('No questions could be extracted from the image(s).');
        }

        const hasOnlySingleBlankPlaceholder =
          !state.editingReviewerId &&
          state.draftQuestions.length === 1 &&
          !String(state.draftQuestions[0].question || '').trim() &&
          !String(state.draftQuestions[0].options?.A || '').trim() &&
          !String(state.draftQuestions[0].options?.B || '').trim() &&
          !String(state.draftQuestions[0].options?.C || '').trim() &&
          !String(state.draftQuestions[0].options?.D || '').trim();

        const shouldAppend = state.draftQuestions.length > 0 && !hasOnlySingleBlankPlaceholder;
        if (shouldAppend) {
          state.draftQuestions = [...state.draftQuestions, ...extracted];
        } else {
          state.draftQuestions = extracted;
        }
        renumberQuestions();

        const titleInput = document.getElementById('rev-title');
        const subjectInput = document.getElementById('rev-subject');
        if (titleInput && !titleInput.value.trim() && data.suggestedTitle) {
          titleInput.value = data.suggestedTitle;
        }
        if (subjectInput && !subjectInput.value.trim() && data.suggestedSubject) {
          subjectInput.value = data.suggestedSubject;
        }

        showToast(
          shouldAppend
            ? `Appended ${extracted.length} extracted question${extracted.length === 1 ? '' : 's'} (${state.draftQuestions.length} total).`
            : `Extracted ${extracted.length} verbatim question${extracted.length === 1 ? '' : 's'}!`,
          'success'
        );
        warnIfDuplicateQuestions(state.draftQuestions);

        // Switch to editor view so user/admin can verify & tweak verbatim output before saving
        setCreatorMode('manual');
      } catch (err) {
        if (alertBox) {
          alertBox.textContent = err.message;
          alertBox.classList.remove('hidden');
        }
      } finally {
        btnRunAi.disabled = false;
        btnRunAi.textContent = 'Extract Verbatim with AI';
      }
    });
  }

  // Manual Question Controls
  const btnAddManual = document.getElementById('btn-add-manual-q');
  if (btnAddManual) {
    btnAddManual.addEventListener('click', () => {
      addBlankQuestion();
      renderQuestionEditor();
      const items = document.querySelectorAll('#manual-questions-list .manual-q-item');
      const lastItem = items[items.length - 1];
      if (lastItem) {
        lastItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const textarea = lastItem.querySelector('textarea[data-field="question"]');
        if (textarea) textarea.focus({ preventScroll: true });
      }
    });
  }

  const btnToggleBulk = document.getElementById('btn-toggle-bulk');
  if (btnToggleBulk) {
    btnToggleBulk.addEventListener('click', () => {
      const bulkBox = document.getElementById('bulk-json-box');
      if (bulkBox) bulkBox.classList.toggle('hidden');
    });
  }

  const btnImportBulk = document.getElementById('btn-import-bulk');
  if (btnImportBulk) {
    btnImportBulk.addEventListener('click', () => {
      const alertBox = document.getElementById('creator-alert');
      if (alertBox) alertBox.classList.add('hidden');
      try {
        const raw = (document.getElementById('bulk-json-input')?.value || '').trim();
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || parsed.length === 0) {
          throw new Error('JSON must be a non-empty array of question objects.');
        }
        state.draftQuestions = parsed.map((q, i) => normalizeQuestion(q, i));
        renumberQuestions();
        const bulkBox = document.getElementById('bulk-json-box');
        if (bulkBox) bulkBox.classList.add('hidden');
        renderQuestionEditor();
        showToast(`Loaded ${state.draftQuestions.length} question${state.draftQuestions.length === 1 ? '' : 's'} into builder.`, 'success');
        warnIfDuplicateQuestions(state.draftQuestions);
      } catch (err) {
        if (alertBox) {
          alertBox.textContent = 'Invalid JSON format: ' + err.message;
          alertBox.classList.remove('hidden');
        }
      }
    });
  }

  // Delegated inputs inside question editor
  const listEl = document.getElementById('manual-questions-list');
  if (listEl) {
    const syncQuestionField = (e) => {
      const idx = Number(e.target.dataset.idx);
      const field = e.target.dataset.field;
      if (Number.isNaN(idx) || !state.draftQuestions[idx]) return;

      if (field === 'question') {
        state.draftQuestions[idx].question = e.target.value;
      } else if (['A', 'B', 'C', 'D'].includes(field)) {
        state.draftQuestions[idx].options[field] = e.target.value;
      } else if (field === 'answer') {
        state.draftQuestions[idx].answer = e.target.value;
      }
    };
    listEl.addEventListener('input', syncQuestionField);
    listEl.addEventListener('change', syncQuestionField);

    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-qaction]');
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const act = btn.dataset.qaction;

      if (act === 'remove') {
        state.draftQuestions.splice(idx, 1);
        renumberQuestions();
        renderQuestionEditor();
      } else if (act === 'up' && idx > 0) {
        [state.draftQuestions[idx - 1], state.draftQuestions[idx]] = [state.draftQuestions[idx], state.draftQuestions[idx - 1]];
        renumberQuestions();
        renderQuestionEditor();
      } else if (act === 'down' && idx < state.draftQuestions.length - 1) {
        [state.draftQuestions[idx + 1], state.draftQuestions[idx]] = [state.draftQuestions[idx], state.draftQuestions[idx + 1]];
        renumberQuestions();
        renderQuestionEditor();
      }
    });
  }

  // Reset & Save
  const btnReset = document.getElementById('btn-reset-creator');
  if (btnReset) {
    btnReset.addEventListener('click', resetCreatorForm);
  }

  const saveBtn = document.getElementById('btn-save-reviewer');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const alertBox = document.getElementById('creator-alert');
      if (alertBox) alertBox.classList.add('hidden');

      const title = (document.getElementById('rev-title')?.value || '').trim();
      const subject = (document.getElementById('rev-subject')?.value || '').trim();
      const sectionVal = (document.getElementById('rev-section')?.value || '').trim();
      const category = document.getElementById('rev-category')?.value || 'General';
      const chkPin = document.getElementById('chk-pin-reviewer');
      const isEditing = Boolean(state.editingReviewerId);
      const isAdmin = state.currentUser?.role === 'admin';
      const isPinned = Boolean(sectionVal && chkPin && chkPin.checked);
      const isDistributed = !isEditing && !sectionVal && isAdmin && Boolean(chkDistribute?.checked);
      const distributionPassword = isDistributed
        ? (document.getElementById('dist-password')?.value || '').trim()
        : '';

      if (!title) {
        if (alertBox) {
          alertBox.textContent = 'Please enter a Reviewer Title.';
          alertBox.classList.remove('hidden');
        }
        return;
      }
      if (state.draftQuestions.length === 0) {
        if (alertBox) {
          alertBox.textContent = 'Please add or extract at least one question.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      for (let i = 0; i < state.draftQuestions.length; i++) {
        const q = state.draftQuestions[i];
        const qLabel = q.number || (i + 1);
        if (!String(q.question || '').trim()) {
          if (alertBox) {
            alertBox.textContent = `Question #${qLabel} is missing question text.`;
            alertBox.classList.remove('hidden');
          }
          return;
        }
        for (const optKey of ['A', 'B', 'C', 'D']) {
          if (!String(q.options?.[optKey] || '').trim()) {
            if (alertBox) {
              alertBox.textContent = `Question #${qLabel} is missing Option ${optKey}.`;
              alertBox.classList.remove('hidden');
            }
            return;
          }
        }
      }

      if (saveBtn.disabled) return;
      warnIfDuplicateQuestions(state.draftQuestions);
      saveBtn.disabled = true;
      saveBtn.textContent = isEditing ? 'Updating...' : 'Saving...';

      try {
        if (isEditing) {
          const editId = state.editingReviewerId;
          const payload = {
            title,
            subject,
            questions: state.draftQuestions,
            category
          };
          if (canEditSectionAssignment) {
            payload.sectionId = sectionVal || null;
            if (sectionVal || isAdmin) {
              payload.isPinned = isPinned;
            }
          }

          const targetSectionId = canEditSectionAssignment
            ? (sectionVal || null)
            : editingOriginalSectionId;

          await api(`/api/reviewers/${encodeURIComponent(editId)}`, {
            method: 'PUT',
            body: JSON.stringify(payload)
          });

          resetCreatorForm();
          if (targetSectionId) {
            state.libraryTab = 'section';
            syncActiveSectionContext(targetSectionId);
          }
          await refreshLibrary();
          showToast('Reviewer updated!', 'success');
          if (onSavedNavigate) onSavedNavigate('library');
        } else {
          await api('/api/reviewers', {
            method: 'POST',
            body: JSON.stringify({
              title,
              subject,
              questions: state.draftQuestions,
              sectionId: sectionVal || null,
              category,
              isPinned,
              isDistributed,
              distributionPassword
            })
          });

          resetCreatorForm();
          if (sectionVal) {
            state.libraryTab = 'section';
            syncActiveSectionContext(sectionVal);
          } else if (isDistributed) {
            state.libraryTab = 'distributed';
          } else {
            state.libraryTab = 'mine';
          }

          await refreshLibrary();
          showToast('Reviewer saved!', 'success');
          if (onSavedNavigate) onSavedNavigate('library');
        }
      } catch (err) {
        if (alertBox) {
          alertBox.textContent = err.message;
          alertBox.classList.remove('hidden');
        }
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = state.editingReviewerId ? 'Update Reviewer' : 'Save Reviewer';
      }
    });
  }
}

function countDuplicateQuestions(questions) {
  const seen = new Set();
  let dupCount = 0;
  for (const q of (questions || [])) {
    const normalized = String(q?.question || '').trim().toLowerCase();
    if (!normalized) continue;
    if (seen.has(normalized)) {
      dupCount++;
    } else {
      seen.add(normalized);
    }
  }
  return dupCount;
}

function warnIfDuplicateQuestions(questions) {
  const dupCount = countDuplicateQuestions(questions);
  if (dupCount > 0) {
    showToast(
      `Note: ${dupCount} duplicate question text(s) detected in draft — review before saving.`,
      'warning'
    );
  }
}

function normalizeQuestion(q, idx) {
  const item = q && typeof q === 'object' ? q : {};
  const opts = item.options && typeof item.options === 'object' ? item.options : {};
  const parsedNum = Number(item.number);
  const upperAns = String(item.answer ?? '').trim().toUpperCase();
  return {
    number: Number.isFinite(parsedNum) && parsedNum > 0 ? parsedNum : idx + 1,
    question: String(item.question ?? ''),
    options: {
      A: String(opts.A ?? ''),
      B: String(opts.B ?? ''),
      C: String(opts.C ?? ''),
      D: String(opts.D ?? '')
    },
    answer: ['A', 'B', 'C', 'D'].includes(upperAns) ? upperAns : 'A'
  };
}

async function handleFiles(fileList) {
  const imageFiles = Array.from(fileList).filter(file => file.type && file.type.startsWith('image/'));
  if (imageFiles.length === 0) return;

  const loaded = await Promise.all(
    imageFiles.map(file => new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target.result;
        resolve({
          base64: dataUrl.split(',')[1],
          mimeType: file.type,
          previewUrl: dataUrl
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    }))
  );

  loaded.filter(Boolean).forEach(img => state.uploadedImages.push(img));
  renderThumbs();
}

function renderThumbs() {
  const grid = document.getElementById('thumb-grid');
  if (!grid) return;
  grid.innerHTML = '';
  state.uploadedImages.forEach((img, idx) => {
    const item = document.createElement('div');
    item.className = 'thumb-item';
    item.innerHTML = `
      <img src="${img.previewUrl}" alt="Page ${idx + 1}" />
      <div class="thumb-bar">
        <span>Page ${idx + 1}</span>
        <button type="button" class="btn-danger btn-sm" style="padding:2px 6px; font-size:0.72rem;">✕</button>
      </div>
    `;
    item.querySelector('button').addEventListener('click', () => {
      state.uploadedImages.splice(idx, 1);
      renderThumbs();
    });
    grid.appendChild(item);
  });
}

function addBlankQuestion() {
  state.draftQuestions.push({
    number: state.draftQuestions.length + 1,
    question: '',
    options: { A: '', B: '', C: '', D: '' },
    answer: 'A'
  });
}

function renumberQuestions() {
  state.draftQuestions.forEach((q, idx) => {
    q.number = idx + 1;
  });
}

function renderQuestionEditor() {
  const listEl = document.getElementById('manual-questions-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  state.draftQuestions.forEach((q, idx) => {
    const box = document.createElement('div');
    box.className = 'manual-q-item';
    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <strong style="color:var(--sovereign-gold);">Question #${q.number}</strong>
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn-secondary btn-sm" data-qaction="up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn-secondary btn-sm" data-qaction="down" data-idx="${idx}" ${idx === state.draftQuestions.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn-danger btn-sm" data-qaction="remove" data-idx="${idx}">Remove</button>
        </div>
      </div>
      <textarea rows="2" placeholder="Enter exact verbatim question..." data-idx="${idx}" data-field="question">${escapeHtml(q.question)}</textarea>
      <div class="manual-opts-grid">
        <div>
          <label>Option A</label>
          <input type="text" value="${escapeHtml(q.options.A)}" data-idx="${idx}" data-field="A" />
        </div>
        <div>
          <label>Option B</label>
          <input type="text" value="${escapeHtml(q.options.B)}" data-idx="${idx}" data-field="B" />
        </div>
        <div>
          <label>Option C</label>
          <input type="text" value="${escapeHtml(q.options.C)}" data-idx="${idx}" data-field="C" />
        </div>
        <div>
          <label>Option D</label>
          <input type="text" value="${escapeHtml(q.options.D)}" data-idx="${idx}" data-field="D" />
        </div>
      </div>
      <div style="max-width:180px; margin-top:10px;">
        <label style="color:var(--doom-glow);">Correct Answer</label>
        <select data-idx="${idx}" data-field="answer">
          <option value="A" ${q.answer === 'A' ? 'selected' : ''}>A</option>
          <option value="B" ${q.answer === 'B' ? 'selected' : ''}>B</option>
          <option value="C" ${q.answer === 'C' ? 'selected' : ''}>C</option>
          <option value="D" ${q.answer === 'D' ? 'selected' : ''}>D</option>
        </select>
      </div>
    `;
    listEl.appendChild(box);
  });

  updateSaveBar();
}

function updateSaveBar() {
  const saveBar = document.getElementById('save-bar');
  const label = document.getElementById('draft-count-label');
  const count = state.draftQuestions.length;
  if (saveBar) saveBar.classList.toggle('hidden', count === 0);
  if (label) label.textContent = `${count} Verbatim Question${count === 1 ? '' : 's'} Ready`;
}

function resetCreatorForm() {
  state.editingReviewerId = null;
  editingOriginalSectionId = null;
  canEditSectionAssignment = true;

  const titleEl = document.getElementById('rev-title');
  const subjectEl = document.getElementById('rev-subject');
  const sectionEl = document.getElementById('rev-section');
  const categoryEl = document.getElementById('rev-category');
  const chkPin = document.getElementById('chk-pin-reviewer');
  const distPass = document.getElementById('dist-password');
  const chkDist = document.getElementById('chk-distribute');
  const distWrap = document.getElementById('dist-pass-wrapper');
  const creatorAlert = document.getElementById('creator-alert');
  const bulkBox = document.getElementById('bulk-json-box');
  const bulkInput = document.getElementById('bulk-json-input');

  if (titleEl) titleEl.value = '';
  if (subjectEl) subjectEl.value = '';
  if (sectionEl) sectionEl.value = '';
  if (categoryEl) categoryEl.value = 'General';
  if (chkPin) chkPin.checked = false;
  if (distPass) distPass.value = '';
  if (chkDist) chkDist.checked = false;
  if (distWrap) distWrap.classList.add('hidden');
  if (creatorAlert) creatorAlert.classList.add('hidden');
  if (bulkBox) bulkBox.classList.add('hidden');
  if (bulkInput) bulkInput.value = '';

  const editBanner = document.getElementById('edit-mode-banner');
  if (editBanner) editBanner.classList.add('hidden');

  const saveBtn = document.getElementById('btn-save-reviewer');
  if (saveBtn) saveBtn.textContent = 'Save Reviewer';

  syncCreatorVisibility();

  state.uploadedImages = [];
  state.draftQuestions = [];
  renderThumbs();
  renderQuestionEditor();
}
