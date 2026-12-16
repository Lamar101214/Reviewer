import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { refreshLibrary } from './library.js';

let navigateWorkspace = null;

function setCreatorMode(mode) {
  const modeAiBtn = document.getElementById('mode-ai-btn');
  const modeManualBtn = document.getElementById('mode-manual-btn');
  const panelAi = document.getElementById('panel-ai-mode');
  const panelManual = document.getElementById('panel-manual-mode');

  state.creatorMode = mode;
  if (mode === 'manual') {
    modeManualBtn.className = 'btn-primary btn-sm';
    modeAiBtn.className = 'btn-secondary btn-sm';
    panelManual.classList.remove('hidden');
    panelAi.classList.add('hidden');
    if (state.draftQuestions.length === 0) {
      addBlankQuestion();
    }
    renderQuestionEditor();
  } else {
    modeAiBtn.className = 'btn-primary btn-sm';
    modeManualBtn.className = 'btn-secondary btn-sm';
    panelAi.classList.remove('hidden');
    panelManual.classList.add('hidden');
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
    document.getElementById('creator-alert').classList.add('hidden');
    document.getElementById('bulk-json-box').classList.add('hidden');
    document.getElementById('bulk-json-input').value = '';
    document.getElementById('dist-password').value = '';
    document.getElementById('chk-distribute').checked = false;
    document.getElementById('dist-pass-wrapper').classList.add('hidden');

    state.editingReviewerId = rev.id;
    document.getElementById('rev-title').value = rev.title || '';
    document.getElementById('rev-subject').value = rev.subject || '';

    const rawQuestions = Array.isArray(rev.questions) ? rev.questions : [];
    state.draftQuestions = rawQuestions.map((q, idx) => normalizeQuestion(q, idx));
    renumberQuestions();

    const editBanner = document.getElementById('edit-mode-banner');
    const editLabel = document.getElementById('edit-mode-label');
    if (editLabel) editLabel.textContent = `Editing Reviewer: ${rev.title}`;
    if (editBanner) editBanner.classList.remove('hidden');

    // Distribution settings are managed from Library Vault controls during edit
    document.getElementById('admin-distribute-panel').classList.add('hidden');
    document.getElementById('btn-save-reviewer').textContent = 'Update Reviewer';

    setCreatorMode('manual');
    if (navigateWorkspace) navigateWorkspace('creator');
  } catch (err) {
    showToast(err.message || 'Failed to load reviewer for editing.', 'error');
  }
}

export function initCreator(onSavedNavigate) {
  navigateWorkspace = onSavedNavigate;

  const modeAiBtn = document.getElementById('mode-ai-btn');
  const modeManualBtn = document.getElementById('mode-manual-btn');
  const chkDistribute = document.getElementById('chk-distribute');
  const distPassWrapper = document.getElementById('dist-pass-wrapper');

  // Pre-fill saved local key only when server key is not configured
  const keyInput = document.getElementById('gemini-api-key');
  const savedLocalKey = localStorage.getItem('syntax3b_gemini_key');
  if (keyInput) {
    keyInput.value = (!state.hasServerGeminiKey && savedLocalKey) ? savedLocalKey : '';
  }

  // Toggle AI vs Manual mode
  modeAiBtn.addEventListener('click', () => setCreatorMode('ai'));
  modeManualBtn.addEventListener('click', () => setCreatorMode('manual'));

  const btnCancelEdit = document.getElementById('btn-cancel-edit');
  if (btnCancelEdit) {
    btnCancelEdit.addEventListener('click', () => {
      resetCreatorForm();
      if (navigateWorkspace) navigateWorkspace('library');
    });
  }

  chkDistribute.addEventListener('change', () => {
    distPassWrapper.classList.toggle('hidden', !chkDistribute.checked);
  });

  // Dropzone & Paste Handlers
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');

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

  window.addEventListener('paste', (e) => {
    if (document.getElementById('view-creator').classList.contains('hidden')) return;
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

  document.getElementById('btn-clear-imgs').addEventListener('click', () => {
    state.uploadedImages = [];
    renderThumbs();
  });

  // Automatic AI Extraction
  document.getElementById('btn-run-ai').addEventListener('click', async () => {
    const alertBox = document.getElementById('creator-alert');
    alertBox.classList.add('hidden');

    if (state.uploadedImages.length === 0) {
      alertBox.textContent = 'Paste (Ctrl+V) or upload at least one exam page image first.';
      alertBox.classList.remove('hidden');
      return;
    }

    const userApiKey = state.hasServerGeminiKey
      ? ''
      : (document.getElementById('gemini-api-key')?.value || '').trim();
    if (!state.hasServerGeminiKey && userApiKey) {
      localStorage.setItem('syntax3b_gemini_key', userApiKey);
    }

    const btn = document.getElementById('btn-run-ai');
    btn.disabled = true;
    btn.textContent = 'Extracting Verbatim Questions...';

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

      if (!document.getElementById('rev-title').value.trim() && data.suggestedTitle) {
        document.getElementById('rev-title').value = data.suggestedTitle;
      }
      if (!document.getElementById('rev-subject').value.trim() && data.suggestedSubject) {
        document.getElementById('rev-subject').value = data.suggestedSubject;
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
      alertBox.textContent = err.message;
      alertBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Extract Verbatim with AI';
    }
  });

  // Manual Question Controls
  document.getElementById('btn-add-manual-q').addEventListener('click', () => {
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

  document.getElementById('btn-toggle-bulk').addEventListener('click', () => {
    document.getElementById('bulk-json-box').classList.toggle('hidden');
  });

  document.getElementById('btn-import-bulk').addEventListener('click', () => {
    const alertBox = document.getElementById('creator-alert');
    alertBox.classList.add('hidden');
    try {
      const raw = document.getElementById('bulk-json-input').value.trim();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('JSON must be a non-empty array of question objects.');
      }
      state.draftQuestions = parsed.map((q, i) => normalizeQuestion(q, i));
      renumberQuestions();
      document.getElementById('bulk-json-box').classList.add('hidden');
      renderQuestionEditor();
      showToast(`Loaded ${state.draftQuestions.length} question${state.draftQuestions.length === 1 ? '' : 's'} into builder.`, 'success');
      warnIfDuplicateQuestions(state.draftQuestions);
    } catch (err) {
      alertBox.textContent = 'Invalid JSON format: ' + err.message;
      alertBox.classList.remove('hidden');
    }
  });

  // Delegated inputs inside question editor
  const listEl = document.getElementById('manual-questions-list');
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

  // Reset & Save
  document.getElementById('btn-reset-creator').addEventListener('click', resetCreatorForm);

  document.getElementById('btn-save-reviewer').addEventListener('click', async () => {
    const alertBox = document.getElementById('creator-alert');
    alertBox.classList.add('hidden');

    const title = document.getElementById('rev-title').value.trim();
    const subject = document.getElementById('rev-subject').value.trim();
    const isEditing = Boolean(state.editingReviewerId);
    const isAdmin = state.currentUser?.role === 'admin';
    const isDistributed = !isEditing && isAdmin && chkDistribute.checked;
    const distributionPassword = document.getElementById('dist-password').value.trim();

    if (!title) {
      alertBox.textContent = 'Please enter a Reviewer Title.';
      alertBox.classList.remove('hidden');
      return;
    }
    if (state.draftQuestions.length === 0) {
      alertBox.textContent = 'Please add or extract at least one question.';
      alertBox.classList.remove('hidden');
      return;
    }

    for (let i = 0; i < state.draftQuestions.length; i++) {
      const q = state.draftQuestions[i];
      const qLabel = q.number || (i + 1);
      if (!String(q.question || '').trim()) {
        alertBox.textContent = `Question #${qLabel} is missing question text.`;
        alertBox.classList.remove('hidden');
        return;
      }
      for (const optKey of ['A', 'B', 'C', 'D']) {
        if (!String(q.options?.[optKey] || '').trim()) {
          alertBox.textContent = `Question #${qLabel} is missing Option ${optKey}.`;
          alertBox.classList.remove('hidden');
          return;
        }
      }
    }

    const saveBtn = document.getElementById('btn-save-reviewer');
    if (saveBtn.disabled) return;
    warnIfDuplicateQuestions(state.draftQuestions);
    saveBtn.disabled = true;
    saveBtn.textContent = isEditing ? 'Updating...' : 'Saving...';

    try {
      if (isEditing) {
        const editId = state.editingReviewerId;
        await api(`/api/reviewers/${encodeURIComponent(editId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            title,
            subject,
            questions: state.draftQuestions
          })
        });

        resetCreatorForm();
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
            isDistributed,
            distributionPassword
          })
        });

        resetCreatorForm();
        state.libraryTab = isDistributed ? 'distributed' : 'mine';
        document.getElementById('filter-distributed').className = isDistributed ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
        document.getElementById('filter-mine').className = !isDistributed ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';

        await refreshLibrary();
        showToast('Reviewer saved!', 'success');
        if (onSavedNavigate) onSavedNavigate('library');
      }
    } catch (err) {
      alertBox.textContent = err.message;
      alertBox.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = state.editingReviewerId ? 'Update Reviewer' : 'Save Reviewer';
    }
  });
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
  const count = state.draftQuestions.length;
  saveBar.classList.toggle('hidden', count === 0);
  document.getElementById('draft-count-label').textContent = `${count} Verbatim Question${count === 1 ? '' : 's'} Ready`;
}

function resetCreatorForm() {
  state.editingReviewerId = null;
  document.getElementById('rev-title').value = '';
  document.getElementById('rev-subject').value = '';
  document.getElementById('dist-password').value = '';
  document.getElementById('chk-distribute').checked = false;
  document.getElementById('dist-pass-wrapper').classList.add('hidden');
  document.getElementById('creator-alert').classList.add('hidden');
  document.getElementById('bulk-json-box').classList.add('hidden');
  document.getElementById('bulk-json-input').value = '';

  const editBanner = document.getElementById('edit-mode-banner');
  if (editBanner) editBanner.classList.add('hidden');

  const isAdmin = state.currentUser?.role === 'admin';
  document.getElementById('admin-distribute-panel').classList.toggle('hidden', !isAdmin);
  document.getElementById('btn-save-reviewer').textContent = 'Save Reviewer';

  state.uploadedImages = [];
  state.draftQuestions = [];
  renderThumbs();
  renderQuestionEditor();
}