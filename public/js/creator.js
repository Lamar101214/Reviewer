import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { refreshLibrary } from './library.js';

const MAX_PDF_FILES = 15;
const MAX_PDF_TOTAL_BYTES = 25 * 1024 * 1024;
const ALLOWED_QTYPES = ['mcq', 'true_false', 'identification', 'matching'];
const QTYPE_LABELS = {
  mcq: 'Multiple Choice',
  identification: 'Identification',
  matching: 'Matching Type',
  true_false: 'True / False'
};
const MIN_MATCHING_PAIRS = 2;
const MAX_MATCHING_PAIRS = 8;

let navigateWorkspace = null;
let editingOriginalSectionId = null;
let canEditSectionAssignment = true;
let editingShareCode = null;
let editingIsDistributed = false;

function ensureCreatorStateDefaults() {
  if (!Array.isArray(state.uploadedPdfs)) state.uploadedPdfs = [];
  if (!Array.isArray(state.uploadedImages)) state.uploadedImages = [];
  if (!Array.isArray(state.draftQuestions)) state.draftQuestions = [];
  if (!state.verificationFilter) state.verificationFilter = 'all';
}

function getEligibleCreatorSections() {
  const sections = Array.isArray(state.sections) ? state.sections : [];
  const isAdmin = state.currentUser?.role === 'admin';
  if (isAdmin) {
    return sections.filter(s => s && s.id);
  }
  return sections.filter(
    s =>
      s &&
      s.id &&
      (Boolean(s.canPost) ||
        s.myRole === 'officer' ||
        s.myRole === 'contributor' ||
        s.myRole === 'admin')
  );
}

function canPinInSelectedSection(sectionVal) {
  if (!sectionVal) return false;
  const isAdmin = state.currentUser?.role === 'admin';
  if (isAdmin) return true;
  const sections = Array.isArray(state.sections) ? state.sections : [];
  const sec = sections.find(s => s && s.id === sectionVal);
  return Boolean(sec && (sec.myRole === 'officer' || sec.myRole === 'admin'));
}

async function copyTextToClipboard(text, successMsg = 'Copied to clipboard!') {
  const value = String(text || '').trim();
  if (!value) {
    showToast('Nothing to copy.', 'warning');
    return;
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      showToast(successMsg, 'success');
      return;
    }
  } catch {
    // Fallback below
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
    showToast(`Copy failed. Code: ${value}`, 'warning');
  }
}

function syncClientKeyWrapper() {
  const clientKeyWrap = document.getElementById('client-key-wrapper');
  const keyInput = document.getElementById('gemini-api-key');
  const mode = state.creatorMode || 'pdf';
  const showClientKey = !state.hasServerGeminiKey && (mode === 'pdf' || mode === 'ai');

  if (clientKeyWrap) {
    clientKeyWrap.classList.toggle('hidden', !showClientKey);
  }
  if (keyInput && state.hasServerGeminiKey) {
    keyInput.value = '';
  }
}

function syncAssessmentTypeControls() {
  const assessmentSelect = document.getElementById('rev-assessment-type');
  const examNote = document.getElementById('pdf-exam-pattern-note');
  const quizTypesWrap = document.getElementById('pdf-quiz-types-wrap');

  const val = (assessmentSelect?.value || 'Exam').trim();
  const isExam = val === 'Exam';

  if (examNote) {
    examNote.classList.toggle('hidden', !isExam);
  }
  if (quizTypesWrap) {
    quizTypesWrap.classList.toggle('hidden', isExam);
  }
}

function syncShareCodePreview() {
  const sectionSelect = document.getElementById('rev-section');
  const visibilitySelect = document.getElementById('rev-visibility');
  const previewEl = document.getElementById('creator-share-code-preview');
  if (!previewEl) return;

  const hasSection = Boolean((sectionSelect?.value || '').trim());
  const vis = (visibilitySelect?.value || 'private').trim().toLowerCase();

  if (hasSection || vis !== 'code' || editingIsDistributed) {
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    return;
  }

  if (editingShareCode) {
    previewEl.innerHTML = `
      <span>Share Code: <code>${escapeHtml(editingShareCode)}</code></span>
      <button type="button" class="btn-secondary btn-sm" data-copy-share-code="${escapeHtml(editingShareCode)}">Copy Code</button>
    `;
  } else {
    previewEl.innerHTML = `
      <span>A unique share code (e.g., <code>SHR-XXXX</code>) will be generated when you save.</span>
    `;
  }
  previewEl.classList.remove('hidden');
}

function syncCreatorVisibility() {
  const sectionSelect = document.getElementById('rev-section');
  const visibilityWrap = document.getElementById('creator-visibility-wrap');
  const pinWrap = document.getElementById('creator-pin-wrap');
  const chkPin = document.getElementById('chk-pin-reviewer');
  const hideWrap = document.getElementById('creator-hide-wrap');
  const adminDistPanel = document.getElementById('admin-distribute-panel');
  const chkDistribute = document.getElementById('chk-distribute');
  const distPassWrapper = document.getElementById('dist-pass-wrapper');
  const distPassInput = document.getElementById('dist-password');

  const sectionVal = (sectionSelect?.value || '').trim();
  const hasSection = Boolean(sectionVal);
  const isEditing = Boolean(state.editingReviewerId);
  const isAdmin = state.currentUser?.role === 'admin';
  const canPin = canPinInSelectedSection(sectionVal);

  if (visibilityWrap) {
    visibilityWrap.classList.toggle('hidden', hasSection);
  }

  if (hideWrap) {
    hideWrap.classList.remove('hidden');
  }

  if (pinWrap) {
    pinWrap.classList.toggle('hidden', !canPin);
  }
  if (!canPin && chkPin) {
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

  syncShareCodePreview();
  syncClientKeyWrapper();
  syncAssessmentTypeControls();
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
  ensureCreatorStateDefaults();
  const nextMode = mode === 'ai' || mode === 'manual' || mode === 'pdf' ? mode : 'pdf';

  const modePdfBtn = document.getElementById('mode-pdf-btn');
  const modeAiBtn = document.getElementById('mode-ai-btn');
  const modeManualBtn = document.getElementById('mode-manual-btn');
  const panelPdf = document.getElementById('panel-pdf-mode');
  const panelAi = document.getElementById('panel-ai-mode');
  const panelManual = document.getElementById('panel-manual-mode');

  state.creatorMode = nextMode;

  if (modePdfBtn) modePdfBtn.className = nextMode === 'pdf' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
  if (modeAiBtn) modeAiBtn.className = nextMode === 'ai' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
  if (modeManualBtn) modeManualBtn.className = nextMode === 'manual' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';

  if (panelPdf) panelPdf.classList.toggle('hidden', nextMode !== 'pdf');
  if (panelAi) panelAi.classList.toggle('hidden', nextMode !== 'ai');
  if (panelManual) panelManual.classList.toggle('hidden', nextMode !== 'manual');

  syncClientKeyWrapper();

  if (nextMode === 'manual') {
    if (state.draftQuestions.length === 0) {
      addBlankQuestion();
    }
    renderQuestionEditor();
  } else {
    updateVerificationUI();
    updateSaveBar();
  }
}

export async function openReviewerForEdit(id) {
  try {
    ensureCreatorStateDefaults();
    const data = await api(`/api/reviewers/${encodeURIComponent(id)}`);
    const rev = data.reviewer;
    if (!rev) {
      throw new Error('Reviewer not found.');
    }

    // Clear transient creator inputs before populating edit data
    state.uploadedImages = [];
    state.uploadedPdfs = [];
    state.extractedContextId = null;
    state.verificationFilter = 'all';
    renderThumbs();
    renderPdfFileList();

    const creatorAlert = document.getElementById('creator-alert');
    const pdfProgressBox = document.getElementById('pdf-progress-box');
    const bulkBox = document.getElementById('bulk-json-box');
    const bulkInput = document.getElementById('bulk-json-input');
    const distPass = document.getElementById('dist-password');
    const chkDist = document.getElementById('chk-distribute');
    const distWrap = document.getElementById('dist-pass-wrapper');
    const chkConfirm = document.getElementById('chk-confirm-flagged');
    if (creatorAlert) creatorAlert.classList.add('hidden');
    if (pdfProgressBox) {
      pdfProgressBox.classList.add('hidden');
      pdfProgressBox.textContent = '';
    }
    if (bulkBox) bulkBox.classList.add('hidden');
    if (bulkInput) bulkInput.value = '';
    if (distPass) distPass.value = '';
    if (chkDist) chkDist.checked = false;
    if (distWrap) distWrap.classList.add('hidden');
    if (chkConfirm) chkConfirm.checked = false;

    state.editingReviewerId = rev.id;
    editingOriginalSectionId = rev.sectionId || null;
    editingShareCode = rev.shareCode || null;
    editingIsDistributed = Boolean(rev.isDistributed);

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

    const assessmentSelect = document.getElementById('rev-assessment-type');
    if (assessmentSelect) {
      const aType = rev.assessmentType || 'Exam';
      const hasOpt = Array.from(assessmentSelect.options).some(o => o.value === aType);
      assessmentSelect.value = hasOpt ? aType : 'Exam';
    }

    const visibilitySelect = document.getElementById('rev-visibility');
    if (visibilitySelect) {
      const vis = rev.visibility || 'private';
      const hasOpt = Array.from(visibilitySelect.options).some(o => o.value === vis);
      visibilitySelect.value = hasOpt ? vis : 'private';
    }

    const chkHide = document.getElementById('chk-hide-reviewer');
    if (chkHide) {
      chkHide.checked = Boolean(rev.isHidden);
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

function syncPdfCountPresets() {
  const countInput = document.getElementById('pdf-question-count');
  const currentVal = Number.parseInt(countInput?.value, 10);
  document.querySelectorAll('[data-pdf-count]').forEach(btn => {
    const presetVal = Number.parseInt(btn.dataset.pdfCount, 10);
    const isActive = Number.isInteger(currentVal) && presetVal === currentVal;
    btn.classList.toggle('btn-primary', isActive);
    btn.classList.toggle('btn-secondary', !isActive);
    btn.classList.toggle('active', isActive);
  });
}

function getSelectedQuizTypes() {
  const mappings = [
    ['chk-qtype-mcq', 'mcq'],
    ['chk-qtype-id', 'identification'],
    ['chk-qtype-match', 'matching'],
    ['chk-qtype-tf', 'true_false']
  ];
  const selected = [];
  for (const [id, typeKey] of mappings) {
    const el = document.getElementById(id);
    if (el && el.checked) selected.push(typeKey);
  }
  return selected;
}

function getApiKeyForRequest() {
  if (state.hasServerGeminiKey) return '';
  const userApiKey = (document.getElementById('gemini-api-key')?.value || '').trim();
  if (userApiKey) {
    try {
      localStorage.setItem('syntax3b_gemini_key', userApiKey);
    } catch {
      // Ignore storage errors
    }
  }
  return userApiKey;
}

function isBlankQuestion(q) {
  if (!q || typeof q !== 'object') return true;
  if (String(q.question || '').trim()) return false;
  const type = q.type || 'mcq';
  if (type === 'mcq') {
    return !['A', 'B', 'C', 'D'].some(k => String(q.options?.[k] || '').trim());
  }
  if (type === 'identification') {
    return (
      !String(q.answer || '').trim() &&
      (!Array.isArray(q.acceptedAnswers) || q.acceptedAnswers.length === 0)
    );
  }
  if (type === 'matching') {
    return (
      !Array.isArray(q.pairs) ||
      !q.pairs.some(p => String(p?.left || '').trim() || String(p?.right || '').trim())
    );
  }
  if (type === 'true_false') {
    return !String(q.explanation || '').trim();
  }
  return true;
}

function shouldAppendToDraft() {
  const hasOnlySingleBlankPlaceholder =
    !state.editingReviewerId &&
    state.draftQuestions.length === 1 &&
    isBlankQuestion(state.draftQuestions[0]);
  return state.draftQuestions.length > 0 && !hasOnlySingleBlankPlaceholder;
}

export function initCreator(onSavedNavigate) {
  ensureCreatorStateDefaults();
  navigateWorkspace = onSavedNavigate;

  const modePdfBtn = document.getElementById('mode-pdf-btn');
  const modeAiBtn = document.getElementById('mode-ai-btn');
  const modeManualBtn = document.getElementById('mode-manual-btn');
  const chkDistribute = document.getElementById('chk-distribute');
  const distPassWrapper = document.getElementById('dist-pass-wrapper');
  const sectionSelect = document.getElementById('rev-section');
  const visibilitySelect = document.getElementById('rev-visibility');
  const assessmentSelect = document.getElementById('rev-assessment-type');
  const shareCodePreview = document.getElementById('creator-share-code-preview');

  // Pre-fill saved local key only when server key is not configured
  const keyInput = document.getElementById('gemini-api-key');
  let savedLocalKey = '';
  try {
    savedLocalKey = localStorage.getItem('syntax3b_gemini_key') || '';
  } catch {
    savedLocalKey = '';
  }
  if (keyInput) {
    keyInput.value = (!state.hasServerGeminiKey && savedLocalKey) ? savedLocalKey : '';
  }

  // 3-Mode switcher (PDF Handouts | Exam Image AI | Manual Builder)
  if (modePdfBtn) modePdfBtn.addEventListener('click', () => setCreatorMode('pdf'));
  if (modeAiBtn) modeAiBtn.addEventListener('click', () => setCreatorMode('ai'));
  if (modeManualBtn) modeManualBtn.addEventListener('click', () => setCreatorMode('manual'));

  if (sectionSelect) {
    sectionSelect.addEventListener('change', () => {
      syncCreatorVisibility();
    });
  }

  if (visibilitySelect) {
    visibilitySelect.addEventListener('change', () => {
      syncShareCodePreview();
    });
  }

  if (assessmentSelect) {
    assessmentSelect.addEventListener('change', () => {
      syncAssessmentTypeControls();
    });
  }

  if (shareCodePreview) {
    shareCodePreview.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-copy-share-code]');
      if (!btn) return;
      copyTextToClipboard(btn.dataset.copyShareCode, 'Share code copied to clipboard!');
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

  // ==================== PDF HANDOUTS MODE ====================
  const pdfDropzone = document.getElementById('pdf-dropzone');
  const pdfFileInput = document.getElementById('pdf-file-input');
  const pdfFileList = document.getElementById('pdf-file-list');
  const pdfCountInput = document.getElementById('pdf-question-count');

  if (pdfDropzone && pdfFileInput) {
    pdfDropzone.addEventListener('click', () => pdfFileInput.click());
    pdfDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      pdfDropzone.classList.add('dragover');
    });
    pdfDropzone.addEventListener('dragleave', () => pdfDropzone.classList.remove('dragover'));
    pdfDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      pdfDropzone.classList.remove('dragover');
      if (e.dataTransfer?.files) handlePdfFiles(e.dataTransfer.files);
    });
    pdfFileInput.addEventListener('change', (e) => {
      if (e.target.files) handlePdfFiles(e.target.files);
      pdfFileInput.value = '';
    });
  }

  if (pdfFileList) {
    pdfFileList.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-pdf-remove]');
      if (!btn) return;
      const idx = Number(btn.dataset.pdfRemove);
      if (Number.isInteger(idx) && idx >= 0 && idx < state.uploadedPdfs.length) {
        state.uploadedPdfs.splice(idx, 1);
        renderPdfFileList();
      }
    });
  }

  document.querySelectorAll('[data-pdf-count]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (pdfCountInput) {
        pdfCountInput.value = btn.dataset.pdfCount || '35';
      }
      syncPdfCountPresets();
    });
  });

  if (pdfCountInput) {
    pdfCountInput.addEventListener('input', syncPdfCountPresets);
    pdfCountInput.addEventListener('change', syncPdfCountPresets);
    syncPdfCountPresets();
  }

  const btnClearPdfs = document.getElementById('btn-clear-pdfs');
  if (btnClearPdfs) {
    btnClearPdfs.addEventListener('click', () => {
      state.uploadedPdfs = [];
      renderPdfFileList();
      const progressBox = document.getElementById('pdf-progress-box');
      if (progressBox) {
        progressBox.classList.add('hidden');
        progressBox.textContent = '';
      }
    });
  }

  const btnRunPdfAi = document.getElementById('btn-run-pdf-ai');
  if (btnRunPdfAi) {
    btnRunPdfAi.addEventListener('click', async () => {
      ensureCreatorStateDefaults();
      const alertBox = document.getElementById('creator-alert');
      const progressBox = document.getElementById('pdf-progress-box');
      if (alertBox) alertBox.classList.add('hidden');
      if (progressBox) {
        progressBox.classList.add('hidden');
        progressBox.textContent = '';
      }

      if (state.uploadedPdfs.length === 0) {
        if (alertBox) {
          alertBox.textContent = 'Upload at least one PDF handout (1–15 files) first.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      const rawCount = Number(document.getElementById('pdf-question-count')?.value);
      if (!Number.isInteger(rawCount) || rawCount < 5 || rawCount > 60) {
        if (alertBox) {
          alertBox.textContent = 'Question count must be a whole number between 5 and 60.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      const assessmentType = document.getElementById('rev-assessment-type')?.value || 'Exam';
      const questionTypes = assessmentType === 'Exam' ? ['mcq'] : getSelectedQuizTypes();
      if (assessmentType !== 'Exam' && questionTypes.length === 0) {
        if (alertBox) {
          alertBox.textContent = 'Select at least one question type for Quiz or Practice mode.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      const term = document.getElementById('rev-category')?.value || 'Prelim';
      const difficulty = document.getElementById('pdf-difficulty')?.value || 'standard';
      const userApiKey = getApiKeyForRequest();

      if (progressBox) {
        progressBox.textContent = `Reading ${state.uploadedPdfs.length} PDF(s) & generating ${rawCount} ${assessmentType} questions...`;
        progressBox.classList.remove('hidden');
      }

      const originalBtnText = btnRunPdfAi.textContent || 'Generate Questions from PDFs';
      btnRunPdfAi.disabled = true;
      btnRunPdfAi.textContent = 'Generating Questions...';

      try {
        const data = await api('/api/generate/from-pdf', {
          method: 'POST',
          body: JSON.stringify({
            files: state.uploadedPdfs.map(f => ({ name: f.name, base64: f.base64 })),
            term,
            assessmentType,
            questionCount: rawCount,
            questionTypes,
            difficulty,
            userApiKey
          })
        });

        state.extractedContextId = data.extractedContextId || null;

        const rawQuestions = Array.isArray(data.questions) ? data.questions : [];
        const generated = rawQuestions.map((q, idx) => normalizeQuestion(q, idx));
        if (generated.length === 0) {
          throw new Error('No valid questions could be generated from the uploaded PDF(s).');
        }

        const shouldAppend = shouldAppendToDraft();
        if (shouldAppend) {
          state.draftQuestions = [...state.draftQuestions, ...generated];
        } else {
          state.draftQuestions = generated;
        }
        renumberQuestions();
        state.verificationFilter = 'all';

        const chkConfirm = document.getElementById('chk-confirm-flagged');
        if (chkConfirm) chkConfirm.checked = false;

        const titleInput = document.getElementById('rev-title');
        const subjectInput = document.getElementById('rev-subject');
        if (titleInput && !titleInput.value.trim() && data.suggestedTitle) {
          titleInput.value = data.suggestedTitle;
        }
        if (subjectInput && !subjectInput.value.trim() && data.suggestedSubject) {
          subjectInput.value = data.suggestedSubject;
        }

        // Surface PDF parse warnings (e.g., skipped scanned PDFs) clearly
        const warnings = Array.isArray(data.warnings) ? data.warnings : [];
        const scannedOrParseWarnings = warnings.filter(
          w => typeof w === 'string' && w.trim() && !/flagged as unverified/i.test(w)
        );
        if (scannedOrParseWarnings.length > 0) {
          showToast(scannedOrParseWarnings.join(' '), 'warning');
        }

        const vCounts = data.verificationSummary || getVerificationCounts(generated);
        const verifiedNum = Number(vCounts.verified) || 0;
        const reviewNum = (Number(vCounts.review) || 0) + (Number(vCounts.unverified) || 0);
        const actionVerb = shouldAppend ? 'Appended' : 'Generated';
        const summaryMsg = reviewNum > 0
          ? `${actionVerb} ${generated.length} question${generated.length === 1 ? '' : 's'} (${verifiedNum} verified, ${reviewNum} to review)!`
          : `${actionVerb} ${generated.length} verified question${generated.length === 1 ? '' : 's'}!`;

        showToast(summaryMsg, 'success');
        warnIfDuplicateQuestions(state.draftQuestions);

        setCreatorMode('manual');
      } catch (err) {
        if (alertBox) {
          alertBox.textContent = err.message || 'Failed to generate questions from PDF.';
          alertBox.classList.remove('hidden');
        }
      } finally {
        if (progressBox) {
          progressBox.classList.add('hidden');
          progressBox.textContent = '';
        }
        btnRunPdfAi.disabled = false;
        btnRunPdfAi.textContent = originalBtnText;
      }
    });
  }

  // ==================== EXAM IMAGE AI MODE ====================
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
      if (e.dataTransfer?.files) handleFiles(e.dataTransfer.files);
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

  // Automatic AI Image Extraction
  const btnRunAi = document.getElementById('btn-run-ai');
  if (btnRunAi) {
    btnRunAi.addEventListener('click', async () => {
      ensureCreatorStateDefaults();
      const alertBox = document.getElementById('creator-alert');
      if (alertBox) alertBox.classList.add('hidden');

      if (state.uploadedImages.length === 0) {
        if (alertBox) {
          alertBox.textContent = 'Paste (Ctrl+V) or upload at least one exam page image first.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      const userApiKey = getApiKeyForRequest();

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
        const hasAnyInferred = rawQuestions.some(
          q => String(q?.answerConfidence || '').trim().toLowerCase() === 'inferred'
        );

        const extracted = rawQuestions
          .map((q, idx) => {
            const norm = normalizeQuestion(q, idx);
            if (norm.answerConfidence === 'inferred') {
              norm.verification = {
                status: 'review',
                reason: 'Answer inferred (unmarked on photo) — please confirm'
              };
            } else if (hasAnyInferred && norm.answerConfidence === 'marked' && !norm.verification) {
              norm.verification = {
                status: 'verified',
                reason: 'Marked answer visibly confirmed on exam photo.'
              };
            }
            return norm;
          })
          .sort((a, b) => a.number - b.number);

        if (extracted.length === 0) {
          throw new Error('No questions could be extracted from the image(s).');
        }

        const shouldAppend = shouldAppendToDraft();
        if (shouldAppend) {
          state.draftQuestions = [...state.draftQuestions, ...extracted];
        } else {
          state.draftQuestions = extracted;
        }
        renumberQuestions();
        state.verificationFilter = 'all';

        const titleInput = document.getElementById('rev-title');
        const subjectInput = document.getElementById('rev-subject');
        if (titleInput && !titleInput.value.trim() && data.suggestedTitle) {
          titleInput.value = data.suggestedTitle;
        }
        if (subjectInput && !subjectInput.value.trim() && data.suggestedSubject) {
          subjectInput.value = data.suggestedSubject;
        }

        const inferredCount = extracted.filter(q => q.answerConfidence === 'inferred').length;
        const baseToast = shouldAppend
          ? `Appended ${extracted.length} extracted question${extracted.length === 1 ? '' : 's'} (${state.draftQuestions.length} total).`
          : `Extracted ${extracted.length} verbatim question${extracted.length === 1 ? '' : 's'}!`;

        showToast(
          inferredCount > 0
            ? `${baseToast} (${inferredCount} inferred answer${inferredCount === 1 ? '' : 's'} to double-check)`
            : baseToast,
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

  // ==================== VERIFICATION FILTER CONTROLS ====================
  const btnFilterAll = document.getElementById('btn-verify-filter-all');
  const btnFilterFlagged = document.getElementById('btn-verify-filter-flagged');
  if (btnFilterAll) {
    btnFilterAll.addEventListener('click', () => {
      state.verificationFilter = 'all';
      renderQuestionEditor();
    });
  }
  if (btnFilterFlagged) {
    btnFilterFlagged.addEventListener('click', () => {
      state.verificationFilter = 'flagged';
      renderQuestionEditor();
    });
  }

  // ==================== MANUAL QUESTION CONTROLS ====================
  const btnAddManual = document.getElementById('btn-add-manual-q');
  if (btnAddManual) {
    btnAddManual.addEventListener('click', () => {
      addBlankQuestion();
      state.verificationFilter = 'all';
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
        state.verificationFilter = 'all';
        const bulkBox = document.getElementById('bulk-json-box');
        if (bulkBox) bulkBox.classList.add('hidden');
        renderQuestionEditor();
        showToast(
          `Loaded ${state.draftQuestions.length} question${state.draftQuestions.length === 1 ? '' : 's'} into builder.`,
          'success'
        );
        warnIfDuplicateQuestions(state.draftQuestions);
      } catch (err) {
        if (alertBox) {
          alertBox.textContent = 'Invalid JSON format: ' + err.message;
          alertBox.classList.remove('hidden');
        }
      }
    });
  }

  // Delegated inputs & actions inside question editor
  const listEl = document.getElementById('manual-questions-list');
  if (listEl) {
    const syncQuestionField = (e) => {
      const target = e.target;
      if (!target || !target.dataset) return;
      const idx = Number(target.dataset.idx);
      const field = target.dataset.field;
      if (!Number.isInteger(idx) || !state.draftQuestions[idx] || !field) return;

      const q = state.draftQuestions[idx];

      if (field === 'type') {
        if (e.type !== 'change') return;
        const nextType = String(target.value || 'mcq').trim().toLowerCase();
        if (ALLOWED_QTYPES.includes(nextType) && nextType !== (q.type || 'mcq')) {
          state.draftQuestions[idx] = convertQuestionType(q, nextType);
          renderQuestionEditor();
        }
        return;
      }

      if (field === 'question') {
        q.question = target.value;
      } else if (['A', 'B', 'C', 'D'].includes(field)) {
        if (!q.options || typeof q.options !== 'object') {
          q.options = { A: '', B: '', C: '', D: '' };
        }
        q.options[field] = target.value;
      } else if (field === 'answer') {
        q.answer = target.value;
      } else if (field === 'explanation') {
        q.explanation = target.value;
      } else if (field === 'acceptedAnswers') {
        q.acceptedAnswers = String(target.value || '')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
      } else if (field === 'pair-left' || field === 'pair-right') {
        const pIdx = Number(target.dataset.pidx);
        if (Array.isArray(q.pairs) && Number.isInteger(pIdx) && q.pairs[pIdx]) {
          if (field === 'pair-left') {
            q.pairs[pIdx].left = target.value;
          } else {
            q.pairs[pIdx].right = target.value;
          }
        }
      }

      // Editing any flagged question manually promotes it to verified & updates gate live
      if (q.verification && q.verification.status !== 'verified') {
        markQuestionManuallyVerified(idx, target.closest('.manual-q-item'));
      }
    };

    listEl.addEventListener('input', syncQuestionField);
    listEl.addEventListener('change', syncQuestionField);

    listEl.addEventListener('click', (e) => {
      const showAllBtn = e.target.closest('button[data-verify-reset-filter]');
      if (showAllBtn) {
        state.verificationFilter = 'all';
        renderQuestionEditor();
        return;
      }

      const btn = e.target.closest('button[data-qaction]');
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const act = btn.dataset.qaction;
      if (!Number.isInteger(idx) || !state.draftQuestions[idx]) return;

      if (act === 'remove') {
        state.draftQuestions.splice(idx, 1);
        renumberQuestions();
        renderQuestionEditor();
      } else if (act === 'up' && idx > 0) {
        [state.draftQuestions[idx - 1], state.draftQuestions[idx]] = [
          state.draftQuestions[idx],
          state.draftQuestions[idx - 1]
        ];
        renumberQuestions();
        renderQuestionEditor();
      } else if (act === 'down' && idx < state.draftQuestions.length - 1) {
        [state.draftQuestions[idx + 1], state.draftQuestions[idx]] = [
          state.draftQuestions[idx],
          state.draftQuestions[idx + 1]
        ];
        renumberQuestions();
        renderQuestionEditor();
      } else if (act === 'add-pair') {
        const q = state.draftQuestions[idx];
        if (!Array.isArray(q.pairs)) q.pairs = [];
        if (q.pairs.length < MAX_MATCHING_PAIRS) {
          q.pairs.push({ left: '', right: '' });
          if (q.verification && q.verification.status !== 'verified') {
            q.verification = { status: 'verified', score: 100, reason: 'Manually verified by author' };
          }
          renderQuestionEditor();
        }
      } else if (act === 'remove-pair') {
        const q = state.draftQuestions[idx];
        const pIdx = Number(btn.dataset.pidx);
        if (
          Array.isArray(q.pairs) &&
          q.pairs.length > MIN_MATCHING_PAIRS &&
          Number.isInteger(pIdx) &&
          pIdx >= 0 &&
          pIdx < q.pairs.length
        ) {
          q.pairs.splice(pIdx, 1);
          if (q.verification && q.verification.status !== 'verified') {
            q.verification = { status: 'verified', score: 100, reason: 'Manually verified by author' };
          }
          renderQuestionEditor();
        }
      } else if (act === 'regen') {
        regenerateQuestionAt(idx, btn);
      }
    });
  }

  // ==================== RESET & SAVE ====================
  const btnReset = document.getElementById('btn-reset-creator');
  if (btnReset) {
    btnReset.addEventListener('click', resetCreatorForm);
  }

  const saveBtn = document.getElementById('btn-save-reviewer');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      ensureCreatorStateDefaults();
      const alertBox = document.getElementById('creator-alert');
      if (alertBox) alertBox.classList.add('hidden');

      const title = (document.getElementById('rev-title')?.value || '').trim();
      const subject = (document.getElementById('rev-subject')?.value || '').trim();
      const sectionVal = (document.getElementById('rev-section')?.value || '').trim();
      const category = document.getElementById('rev-category')?.value || 'General';
      const assessmentType = document.getElementById('rev-assessment-type')?.value || 'Exam';
      const rawVisibility = (document.getElementById('rev-visibility')?.value || 'private').trim().toLowerCase();
      const visibility = sectionVal ? 'private' : rawVisibility;
      const isHidden = Boolean(document.getElementById('chk-hide-reviewer')?.checked);
      const chkPin = document.getElementById('chk-pin-reviewer');
      const isEditing = Boolean(state.editingReviewerId);
      const isAdmin = state.currentUser?.role === 'admin';
      const canPinTarget = canPinInSelectedSection(sectionVal);
      const isPinned = Boolean(canPinTarget && chkPin && chkPin.checked);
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
          alertBox.textContent = 'Please add, generate, or extract at least one question.';
          alertBox.classList.remove('hidden');
        }
        return;
      }

      // Confirmation gate for remaining unverified (red) AI-generated items
      const vCounts = getVerificationCounts(state.draftQuestions);
      if (vCounts.unverified > 0) {
        const chkConfirm = document.getElementById('chk-confirm-flagged');
        if (chkConfirm && !chkConfirm.checked) {
          if (alertBox) {
            alertBox.textContent = `There ${vCounts.unverified === 1 ? 'is 1 unverified question' : `are ${vCounts.unverified} unverified questions`} (🔴) remaining. Edit or regenerate them, or check the verification confirmation box before saving.`;
            alertBox.classList.remove('hidden');
          }
          const gateEl = document.getElementById('ai-confirm-gate');
          if (gateEl) gateEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
      }

      const validated = validateAndBuildQuestionsPayload(state.draftQuestions);
      if (validated.error) {
        if (alertBox) {
          alertBox.textContent = validated.error;
          alertBox.classList.remove('hidden');
        }
        return;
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
            questions: validated.questions,
            category,
            assessmentType,
            isHidden
          };
          if (canEditSectionAssignment) {
            payload.sectionId = sectionVal || null;
            if (!sectionVal) {
              payload.visibility = visibility;
            }
            if (canPinTarget) {
              payload.isPinned = isPinned;
            }
          } else if (!editingOriginalSectionId) {
            payload.visibility = visibility;
          }

          const targetSectionId = canEditSectionAssignment
            ? (sectionVal || null)
            : editingOriginalSectionId;

          const resData = await api(`/api/reviewers/${encodeURIComponent(editId)}`, {
            method: 'PUT',
            body: JSON.stringify(payload)
          });

          const savedRev = resData?.reviewer;
          resetCreatorForm();
          if (targetSectionId) {
            state.libraryTab = 'section';
            syncActiveSectionContext(targetSectionId);
          } else {
            state.libraryTab = 'mine';
          }
          await refreshLibrary();

          if (!targetSectionId && visibility === 'code' && savedRev?.shareCode) {
            showToast(`Reviewer updated! Share Code: ${savedRev.shareCode}`, 'success');
          } else {
            showToast(isHidden ? 'Hidden draft updated!' : 'Reviewer updated!', 'success');
          }
          if (onSavedNavigate) onSavedNavigate('library');
        } else {
          const resData = await api('/api/reviewers', {
            method: 'POST',
            body: JSON.stringify({
              title,
              subject,
              questions: validated.questions,
              sectionId: sectionVal || null,
              category,
              assessmentType,
              visibility,
              isHidden,
              isPinned,
              isDistributed,
              distributionPassword
            })
          });

          const savedRev = resData?.reviewer;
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

          if (!sectionVal && !isDistributed && visibility === 'code' && savedRev?.shareCode) {
            showToast(`Reviewer saved! Share Code: ${savedRev.shareCode}`, 'success');
          } else {
            showToast(isHidden ? 'Reviewer saved as hidden draft!' : 'Reviewer saved!', 'success');
          }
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

  // Initialize panel & control states cleanly
  setCreatorMode(state.creatorMode || 'pdf');
  syncCreatorVisibility();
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

function inferQuestionType(item) {
  const rawType = typeof item?.type === 'string' ? item.type.trim().toLowerCase() : '';
  if (ALLOWED_QTYPES.includes(rawType)) return rawType;
  if (Array.isArray(item?.pairs) && item.pairs.length >= 2) return 'matching';
  if (item?.options && typeof item.options === 'object') return 'mcq';
  const upperAns = String(item?.answer ?? '').trim().toUpperCase();
  if (upperAns === 'TRUE' || upperAns === 'FALSE' || typeof item?.answer === 'boolean') {
    return 'true_false';
  }
  return 'mcq';
}

function normalizeVerification(rawVerification) {
  if (!rawVerification || typeof rawVerification !== 'object' || Array.isArray(rawVerification)) {
    return null;
  }
  const status = typeof rawVerification.status === 'string'
    ? rawVerification.status.trim().toLowerCase()
    : '';
  if (!['verified', 'review', 'unverified'].includes(status)) return null;

  const out = { status };
  if (typeof rawVerification.score === 'number' && Number.isFinite(rawVerification.score)) {
    out.score = rawVerification.score;
  }
  if (typeof rawVerification.reason === 'string' && rawVerification.reason.trim()) {
    out.reason = rawVerification.reason.trim();
  }
  return out;
}

function normalizeQuestion(q, idx) {
  const item = q && typeof q === 'object' ? q : {};
  const type = inferQuestionType(item);
  const parsedNum = Number(item.number);

  const normalized = {
    number: Number.isFinite(parsedNum) && parsedNum > 0 ? Math.floor(parsedNum) : idx + 1,
    type,
    question: String(item.question ?? '')
  };

  if (typeof item.sourceRef === 'string' && item.sourceRef.trim()) {
    normalized.sourceRef = item.sourceRef.trim();
  }
  if (typeof item.sourceQuote === 'string' && item.sourceQuote.trim()) {
    normalized.sourceQuote = item.sourceQuote.trim();
  }
  const rawConf = typeof item.answerConfidence === 'string'
    ? item.answerConfidence.trim().toLowerCase()
    : '';
  if (rawConf === 'marked' || rawConf === 'inferred') {
    normalized.answerConfidence = rawConf;
  }
  const ver = normalizeVerification(item.verification);
  if (ver) {
    normalized.verification = ver;
  }

  if (type === 'mcq') {
    const opts = item.options && typeof item.options === 'object' ? item.options : {};
    const upperAns = String(item.answer ?? '').trim().toUpperCase();
    normalized.options = {
      A: String(opts.A ?? opts.a ?? ''),
      B: String(opts.B ?? opts.b ?? ''),
      C: String(opts.C ?? opts.c ?? ''),
      D: String(opts.D ?? opts.d ?? '')
    };
    normalized.answer = ['A', 'B', 'C', 'D'].includes(upperAns) ? upperAns : 'A';
    if (typeof item.explanation === 'string' && item.explanation.trim()) {
      normalized.explanation = item.explanation.trim();
    }
  } else if (type === 'true_false') {
    if (typeof item.answer === 'boolean') {
      normalized.answer = item.answer ? 'TRUE' : 'FALSE';
    } else {
      const upper = String(item.answer ?? '').trim().toUpperCase();
      normalized.answer = upper === 'FALSE' || upper === 'F' ? 'FALSE' : 'TRUE';
    }
    normalized.explanation = String(item.explanation ?? '');
  } else if (type === 'identification') {
    normalized.answer = String(item.answer ?? '');
    const rawAcc = Array.isArray(item.acceptedAnswers) ? item.acceptedAnswers : [];
    normalized.acceptedAnswers = rawAcc
      .map(a => String(a ?? '').trim())
      .filter(Boolean)
      .slice(0, 10);
    if (typeof item.explanation === 'string' && item.explanation.trim()) {
      normalized.explanation = item.explanation.trim();
    }
  } else if (type === 'matching') {
    const rawPairs = Array.isArray(item.pairs) ? item.pairs : [];
    const pairs = rawPairs
      .filter(p => p && typeof p === 'object')
      .slice(0, MAX_MATCHING_PAIRS)
      .map(p => ({
        left: String(p.left ?? p.term ?? ''),
        right: String(p.right ?? p.definition ?? p.match ?? '')
      }));
    while (pairs.length < MIN_MATCHING_PAIRS) {
      pairs.push({ left: '', right: '' });
    }
    normalized.pairs = pairs;
    if (typeof item.explanation === 'string' && item.explanation.trim()) {
      normalized.explanation = item.explanation.trim();
    }
  }

  return normalized;
}

function convertQuestionType(q, newType) {
  const base = {
    number: q.number,
    type: newType,
    question: String(q.question ?? '')
  };
  if (q.sourceRef) base.sourceRef = q.sourceRef;
  if (q.sourceQuote) base.sourceQuote = q.sourceQuote;
  if (q.verification) base.verification = { ...q.verification };

  if (newType === 'mcq') {
    const opts = q.options && typeof q.options === 'object' ? q.options : {};
    const upperAns = String(q.answer ?? '').trim().toUpperCase();
    base.options = {
      A: String(opts.A ?? ''),
      B: String(opts.B ?? ''),
      C: String(opts.C ?? ''),
      D: String(opts.D ?? '')
    };
    base.answer = ['A', 'B', 'C', 'D'].includes(upperAns) ? upperAns : 'A';
  } else if (newType === 'true_false') {
    const upperAns = String(q.answer ?? '').trim().toUpperCase();
    base.answer = upperAns === 'FALSE' ? 'FALSE' : 'TRUE';
    base.explanation = String(q.explanation ?? '');
  } else if (newType === 'identification') {
    let ans = '';
    if (q.type === 'mcq' && q.options && q.options[q.answer]) {
      ans = String(q.options[q.answer]).trim();
    } else if (q.type === 'identification') {
      ans = String(q.answer ?? '');
    }
    base.answer = ans;
    base.acceptedAnswers = Array.isArray(q.acceptedAnswers) ? [...q.acceptedAnswers] : [];
  } else if (newType === 'matching') {
    const pairs = Array.isArray(q.pairs) && q.pairs.length >= MIN_MATCHING_PAIRS
      ? q.pairs.slice(0, MAX_MATCHING_PAIRS).map(p => ({
          left: String(p?.left ?? ''),
          right: String(p?.right ?? '')
        }))
      : [
          { left: '', right: '' },
          { left: '', right: '' }
        ];
    base.pairs = pairs;
  }

  return base;
}

function validateAndBuildQuestionsPayload(questions) {
  const cleanList = [];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const qLabel = q.number || (i + 1);
    const type = ALLOWED_QTYPES.includes(q.type) ? q.type : 'mcq';
    const questionText = String(q.question || '').trim();

    if (!questionText) {
      return { error: `Question #${qLabel} is missing question text.` };
    }

    const cleanQ = {
      number: qLabel,
      type,
      question: questionText
    };

    if (type === 'mcq') {
      const opts = {};
      for (const optKey of ['A', 'B', 'C', 'D']) {
        const val = String(q.options?.[optKey] || '').trim();
        if (!val) {
          return { error: `Question #${qLabel} is missing Option ${optKey}.` };
        }
        opts[optKey] = val;
      }
      const ans = String(q.answer || '').trim().toUpperCase();
      if (!['A', 'B', 'C', 'D'].includes(ans)) {
        return { error: `Question #${qLabel} must have a valid answer (A, B, C, or D).` };
      }
      cleanQ.options = opts;
      cleanQ.answer = ans;
    } else if (type === 'true_false') {
      const ans = String(q.answer || '').trim().toUpperCase();
      if (ans !== 'TRUE' && ans !== 'FALSE') {
        return { error: `Question #${qLabel} must have answer TRUE or FALSE.` };
      }
      cleanQ.answer = ans;
      const expl = String(q.explanation || '').trim();
      if (expl.length > 500) {
        return { error: `Question #${qLabel} explanation must be 500 characters or fewer.` };
      }
      if (expl) cleanQ.explanation = expl;
    } else if (type === 'identification') {
      const ans = String(q.answer || '').trim();
      if (!ans) {
        return { error: `Question #${qLabel} is missing an identification answer.` };
      }
      if (ans.length > 300) {
        return { error: `Question #${qLabel} answer must be 300 characters or fewer.` };
      }
      cleanQ.answer = ans;

      const rawAcc = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : [];
      const seen = new Set();
      const cleanAcc = [];
      for (const rawItem of rawAcc) {
        const item = String(rawItem || '').trim();
        if (!item) continue;
        if (item.length > 300) {
          return { error: `Question #${qLabel} accepted synonym "${item.slice(0, 30)}..." must be 300 characters or fewer.` };
        }
        const key = item.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          cleanAcc.push(item);
        }
        if (cleanAcc.length >= 10) break;
      }
      if (cleanAcc.length > 0) {
        cleanQ.acceptedAnswers = cleanAcc;
      }
    } else if (type === 'matching') {
      const pairs = Array.isArray(q.pairs) ? q.pairs : [];
      if (pairs.length < MIN_MATCHING_PAIRS || pairs.length > MAX_MATCHING_PAIRS) {
        return { error: `Question #${qLabel} must include between ${MIN_MATCHING_PAIRS} and ${MAX_MATCHING_PAIRS} matching pairs.` };
      }
      const cleanPairs = [];
      for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
        const left = String(pairs[pIdx]?.left || '').trim();
        const right = String(pairs[pIdx]?.right || '').trim();
        if (!left || !right) {
          return { error: `Question #${qLabel} matching pair #${pIdx + 1} requires both left and right text.` };
        }
        if (left.length > 300 || right.length > 300) {
          return { error: `Question #${qLabel} matching pair #${pIdx + 1} text must be 300 characters or fewer.` };
        }
        cleanPairs.push({ left, right });
      }
      cleanQ.pairs = cleanPairs;
    }

    if (q.sourceRef) cleanQ.sourceRef = String(q.sourceRef).trim().slice(0, 160);
    if (q.sourceQuote) cleanQ.sourceQuote = String(q.sourceQuote).trim().slice(0, 400);
    if (q.answerConfidence === 'marked' || q.answerConfidence === 'inferred') {
      cleanQ.answerConfidence = q.answerConfidence;
    }
    if (q.verification && ['verified', 'review', 'unverified'].includes(q.verification.status)) {
      cleanQ.verification = { ...q.verification };
    }

    cleanList.push(cleanQ);
  }

  return { questions: cleanList };
}

function formatFileSize(bytes) {
  const num = Number(bytes) || 0;
  if (num >= 1024 * 1024) {
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(num / 1024))} KB`;
}

async function handlePdfFiles(fileList) {
  ensureCreatorStateDefaults();
  const rawFiles = Array.from(fileList || []);
  if (rawFiles.length === 0) return;

  const pdfFiles = rawFiles.filter(file => {
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    return type === 'application/pdf' || type === 'application/x-pdf' || name.endsWith('.pdf');
  });

  if (pdfFiles.length < rawFiles.length) {
    showToast('Skipped non-PDF file(s). Only .pdf handouts are supported here.', 'warning');
  }
  if (pdfFiles.length === 0) return;

  const remainingSlots = MAX_PDF_FILES - state.uploadedPdfs.length;
  if (remainingSlots <= 0) {
    showToast(`Maximum of ${MAX_PDF_FILES} PDF handouts reached.`, 'warning');
    return;
  }

  let acceptedFiles = pdfFiles;
  if (pdfFiles.length > remainingSlots) {
    acceptedFiles = pdfFiles.slice(0, remainingSlots);
    showToast(`Only ${MAX_PDF_FILES} PDF files allowed — added the first ${remainingSlots}.`, 'warning');
  }

  let runningBytes = state.uploadedPdfs.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  const withinBudget = [];
  let exceededSize = false;
  for (const file of acceptedFiles) {
    const fSize = Number(file.size) || 0;
    if (runningBytes + fSize > MAX_PDF_TOTAL_BYTES) {
      exceededSize = true;
      continue;
    }
    runningBytes += fSize;
    withinBudget.push(file);
  }

  if (exceededSize) {
    showToast('Total PDF upload size cannot exceed 25 MB. Some file(s) were skipped.', 'warning');
  }
  if (withinBudget.length === 0) return;

  const loaded = await Promise.all(
    withinBudget.map(file => new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = String(ev.target?.result || '');
        const commaIdx = dataUrl.indexOf(',');
        const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        if (!base64) {
          resolve(null);
          return;
        }
        resolve({
          name: file.name || 'Handout.pdf',
          size: Number(file.size) || 0,
          base64
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    }))
  );

  loaded.filter(Boolean).forEach(pdf => state.uploadedPdfs.push(pdf));
  renderPdfFileList();
}

function renderPdfFileList() {
  const listEl = document.getElementById('pdf-file-list');
  if (!listEl) return;

  ensureCreatorStateDefaults();
  if (state.uploadedPdfs.length === 0) {
    listEl.innerHTML = '';
    return;
  }

  const totalBytes = state.uploadedPdfs.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  const totalMb = (totalBytes / (1024 * 1024)).toFixed(2);
  const count = state.uploadedPdfs.length;

  const chipsHtml = state.uploadedPdfs.map((pdf, idx) => `
    <div class="pdf-file-chip">
      <span class="pdf-file-chip-name" title="${escapeHtml(pdf.name)}">${idx + 1}. ${escapeHtml(pdf.name)}</span>
      <span class="pdf-file-chip-size">${escapeHtml(formatFileSize(pdf.size))}</span>
      <button type="button" data-pdf-remove="${idx}" aria-label="Remove ${escapeHtml(pdf.name)}">✕</button>
    </div>
  `).join('');

  listEl.innerHTML = `
    <div class="pdf-file-summary">${count} PDF handout${count === 1 ? '' : 's'} queued • ${totalMb} MB / 25 MB</div>
    ${chipsHtml}
  `;
}

async function handleFiles(fileList) {
  ensureCreatorStateDefaults();
  const imageFiles = Array.from(fileList || []).filter(file => file && file.type && file.type.startsWith('image/'));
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
  ensureCreatorStateDefaults();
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
  ensureCreatorStateDefaults();
  state.draftQuestions.push({
    number: state.draftQuestions.length + 1,
    type: 'mcq',
    question: '',
    options: { A: '', B: '', C: '', D: '' },
    answer: 'A'
  });
}

function renumberQuestions() {
  ensureCreatorStateDefaults();
  state.draftQuestions.forEach((q, idx) => {
    q.number = idx + 1;
  });
}

function getVerificationCounts(questions) {
  let verified = 0;
  let review = 0;
  let unverified = 0;
  for (const q of (questions || [])) {
    const status = q?.verification?.status;
    if (status === 'verified') verified++;
    else if (status === 'review') review++;
    else if (status === 'unverified') unverified++;
  }
  return {
    verified,
    review,
    unverified,
    flagged: review + unverified,
    totalWithVerification: verified + review + unverified
  };
}

function updateVerificationUI() {
  ensureCreatorStateDefaults();
  const counts = getVerificationCounts(state.draftQuestions);

  const verifyBar = document.getElementById('ai-verify-bar');
  const countsEl = document.getElementById('ai-verify-counts');
  const btnAll = document.getElementById('btn-verify-filter-all');
  const btnFlagged = document.getElementById('btn-verify-filter-flagged');
  const confirmGate = document.getElementById('ai-confirm-gate');
  const chkConfirm = document.getElementById('chk-confirm-flagged');
  const confirmLabel = document.getElementById('confirm-flagged-label');

  if (verifyBar) {
    verifyBar.classList.toggle('hidden', counts.totalWithVerification === 0);
  }

  if (countsEl && counts.totalWithVerification > 0) {
    const parts = [
      `<span class="verify-badge verify-verified">🟢 ${counts.verified} Verified</span>`
    ];
    if (counts.review > 0) {
      parts.push(`<span class="verify-badge verify-review">🟡 ${counts.review} Review Needed</span>`);
    }
    if (counts.unverified > 0) {
      parts.push(`<span class="verify-badge verify-unverified">🔴 ${counts.unverified} Unverified</span>`);
    }
    countsEl.innerHTML = parts.join('');
  }

  const isFlaggedFilter = state.verificationFilter === 'flagged';
  if (btnAll) {
    btnAll.textContent = `All (${state.draftQuestions.length})`;
    btnAll.className = isFlaggedFilter ? 'btn-secondary btn-sm' : 'btn-primary btn-sm';
  }
  if (btnFlagged) {
    btnFlagged.textContent = `Flagged Only (${counts.flagged})`;
    btnFlagged.className = isFlaggedFilter
      ? 'btn-primary btn-sm'
      : (counts.flagged > 0 ? 'btn-gold btn-sm' : 'btn-secondary btn-sm');
  }

  const showGate = state.draftQuestions.length > 0 && counts.unverified > 0;
  if (confirmGate) {
    confirmGate.classList.toggle('hidden', !showGate);
  }
  if (confirmLabel && showGate) {
    confirmLabel.textContent = `I have reviewed and verified all ${counts.unverified} unverified (🔴) AI-generated question${counts.unverified === 1 ? '' : 's'} against the handout.`;
  }
  if (!showGate && chkConfirm) {
    chkConfirm.checked = false;
  }
}

function renderVerificationBadgeHtml(verification) {
  if (!verification || !verification.status) return '';
  if (verification.status === 'verified') {
    return '<span class="verify-badge verify-verified" data-verify-badge>🟢 Verified</span>';
  }
  if (verification.status === 'review') {
    return '<span class="verify-badge verify-review" data-verify-badge>🟡 Review Needed</span>';
  }
  if (verification.status === 'unverified') {
    return '<span class="verify-badge verify-unverified" data-verify-badge>🔴 Unverified</span>';
  }
  return '';
}

function renderProofBoxHtml(q) {
  const hasSourceRef = Boolean(q.sourceRef);
  const hasSourceQuote = Boolean(q.sourceQuote);
  const vStatus = q.verification?.status || '';
  const vReason = q.verification?.reason || '';
  const isInferredUnmarked = q.answerConfidence === 'inferred';

  if (!hasSourceRef && !hasSourceQuote && !vReason && !isInferredUnmarked) {
    return '';
  }

  const modClass = vStatus === 'unverified'
    ? ' proof-unverified'
    : (vStatus === 'review' ? ' proof-review' : '');

  const lines = [];
  if (hasSourceRef) {
    lines.push(`<div><strong>Source:</strong> ${escapeHtml(q.sourceRef)}</div>`);
  }
  if (hasSourceQuote) {
    lines.push(`<div class="q-proof-quote">"${escapeHtml(q.sourceQuote)}"</div>`);
  }
  if (vReason) {
    const icon = vStatus === 'unverified' ? '🔴 ' : (vStatus === 'review' ? '🟡 ' : '🟢 ');
    lines.push(`<div>${icon}${escapeHtml(vReason)}</div>`);
  } else if (isInferredUnmarked) {
    lines.push('<div>🟡 Answer inferred (unmarked on photo) — please confirm</div>');
  }

  return `<div class="q-proof-box${modClass}" data-proof-box>${lines.join('')}</div>`;
}

function markQuestionManuallyVerified(idx, cardEl) {
  const q = state.draftQuestions[idx];
  if (!q) return;
  q.verification = {
    status: 'verified',
    score: 100,
    reason: 'Manually verified by author'
  };

  if (cardEl) {
    const badgeEl = cardEl.querySelector('[data-verify-badge]');
    if (badgeEl) {
      badgeEl.className = 'verify-badge verify-verified';
      badgeEl.textContent = '🟢 Verified';
    }
    const proofEl = cardEl.querySelector('[data-proof-box]');
    if (proofEl) {
      const freshHtml = renderProofBoxHtml(q);
      if (freshHtml) {
        const tmp = document.createElement('div');
        tmp.innerHTML = freshHtml;
        if (tmp.firstElementChild) {
          proofEl.replaceWith(tmp.firstElementChild);
        }
      }
    }
  }

  updateVerificationUI();
}

async function regenerateQuestionAt(idx, btnEl) {
  ensureCreatorStateDefaults();
  if (!state.extractedContextId || !state.draftQuestions[idx]) return;
  if (btnEl.disabled) return;

  const q = state.draftQuestions[idx];
  const existingStems = state.draftQuestions
    .map(item => String(item?.question || '').trim())
    .filter(Boolean);

  const term = document.getElementById('rev-category')?.value || 'Prelim';
  const assessmentType = document.getElementById('rev-assessment-type')?.value || 'Exam';
  const difficulty = document.getElementById('pdf-difficulty')?.value || 'standard';
  const userApiKey = getApiKeyForRequest();

  const origText = btnEl.textContent || '↻ Regenerate';
  btnEl.disabled = true;
  btnEl.textContent = '↻ Regenerating...';

  try {
    const data = await api('/api/generate/regenerate-one', {
      method: 'POST',
      body: JSON.stringify({
        extractedContextId: state.extractedContextId,
        questionType: q.type || 'mcq',
        existingStems,
        term,
        assessmentType,
        difficulty,
        userApiKey
      })
    });

    if (!data || !data.question) {
      throw new Error('AI did not return a replacement question.');
    }

    const replacement = normalizeQuestion(data.question, idx);
    replacement.number = idx + 1;
    state.draftQuestions[idx] = replacement;
    renumberQuestions();

    if (replacement.verification?.status === 'unverified') {
      const chkConfirm = document.getElementById('chk-confirm-flagged');
      if (chkConfirm) chkConfirm.checked = false;
    }

    renderQuestionEditor();
    const statusBadge = replacement.verification?.status === 'verified'
      ? 'verified'
      : (replacement.verification?.status || 'ready');
    showToast(`Regenerated Question #${idx + 1} (${statusBadge})!`, 'success');
  } catch (err) {
    showToast(err.message || 'Failed to regenerate question.', 'error');
    if (/expired|unavailable/i.test(String(err.message || ''))) {
      state.extractedContextId = null;
      renderQuestionEditor();
    } else {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
}

function renderQuestionBodyHtml(q, idx) {
  const type = q.type || 'mcq';

  if (type === 'true_false') {
    return `
      <textarea rows="2" placeholder="Enter declarative TRUE / FALSE statement..." data-idx="${idx}" data-field="question">${escapeHtml(q.question)}</textarea>
      <div class="manual-opts-grid" style="margin-top:10px;">
        <div>
          <label style="color:var(--doom-glow);">Correct Answer</label>
          <select data-idx="${idx}" data-field="answer">
            <option value="TRUE" ${q.answer === 'TRUE' ? 'selected' : ''}>TRUE</option>
            <option value="FALSE" ${q.answer === 'FALSE' ? 'selected' : ''}>FALSE</option>
          </select>
        </div>
        <div>
          <label>Brief Explanation (Optional)</label>
          <input type="text" maxlength="500" placeholder="Optional 1-sentence justification from handout..." value="${escapeHtml(q.explanation || '')}" data-idx="${idx}" data-field="explanation" />
        </div>
      </div>
    `;
  }

  if (type === 'identification') {
    const synonymsStr = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.join(', ') : '';
    return `
      <textarea rows="2" placeholder="Enter identification clue, definition, or syntax prompt..." data-idx="${idx}" data-field="question">${escapeHtml(q.question)}</textarea>
      <div class="manual-opts-grid" style="margin-top:10px;">
        <div>
          <label style="color:var(--doom-glow);">Exact Answer</label>
          <input type="text" maxlength="300" placeholder="Canonical term, class, or method..." value="${escapeHtml(q.answer || '')}" data-idx="${idx}" data-field="answer" />
        </div>
        <div>
          <label>Accepted Synonyms (Optional, comma-separated)</label>
          <input type="text" placeholder="e.g., OOP, Object-Oriented Programming" value="${escapeHtml(synonymsStr)}" data-idx="${idx}" data-field="acceptedAnswers" />
        </div>
      </div>
    `;
  }

  if (type === 'matching') {
    const pairs = Array.isArray(q.pairs) && q.pairs.length >= MIN_MATCHING_PAIRS
      ? q.pairs
      : [{ left: '', right: '' }, { left: '', right: '' }];
    const rowsHtml = pairs.map((pair, pIdx) => `
      <div class="matching-pair-row">
        <input type="text" maxlength="300" placeholder="Left prompt #${pIdx + 1}" value="${escapeHtml(pair.left || '')}" data-idx="${idx}" data-field="pair-left" data-pidx="${pIdx}" />
        <span class="matching-pair-arrow" aria-hidden="true">↔</span>
        <input type="text" maxlength="300" placeholder="Right match #${pIdx + 1}" value="${escapeHtml(pair.right || '')}" data-idx="${idx}" data-field="pair-right" data-pidx="${pIdx}" />
        <button type="button" class="btn-danger btn-sm" data-qaction="remove-pair" data-idx="${idx}" data-pidx="${pIdx}" ${pairs.length <= MIN_MATCHING_PAIRS ? 'disabled' : ''} aria-label="Remove pair">✕</button>
      </div>
    `).join('');

    return `
      <textarea rows="2" placeholder="Enter matching instructions (e.g., Match each term to its correct description)..." data-idx="${idx}" data-field="question">${escapeHtml(q.question)}</textarea>
      <div class="matching-pairs-editor">
        ${rowsHtml}
        <div class="matching-pairs-actions">
          <button type="button" class="btn-secondary btn-sm" data-qaction="add-pair" data-idx="${idx}" ${pairs.length >= MAX_MATCHING_PAIRS ? 'disabled' : ''}>+ Add Pair (${pairs.length}/${MAX_MATCHING_PAIRS})</button>
        </div>
      </div>
    `;
  }

  // Default: MCQ
  const opts = q.options && typeof q.options === 'object' ? q.options : { A: '', B: '', C: '', D: '' };
  return `
    <textarea rows="2" placeholder="Enter exact verbatim question..." data-idx="${idx}" data-field="question">${escapeHtml(q.question)}</textarea>
    <div class="manual-opts-grid">
      <div>
        <label>Option A</label>
        <input type="text" value="${escapeHtml(opts.A || '')}" data-idx="${idx}" data-field="A" />
      </div>
      <div>
        <label>Option B</label>
        <input type="text" value="${escapeHtml(opts.B || '')}" data-idx="${idx}" data-field="B" />
      </div>
      <div>
        <label>Option C</label>
        <input type="text" value="${escapeHtml(opts.C || '')}" data-idx="${idx}" data-field="C" />
      </div>
      <div>
        <label>Option D</label>
        <input type="text" value="${escapeHtml(opts.D || '')}" data-idx="${idx}" data-field="D" />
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
}

function renderQuestionEditor() {
  ensureCreatorStateDefaults();
  const listEl = document.getElementById('manual-questions-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  const showFlaggedOnly = state.verificationFilter === 'flagged';
  let renderedCount = 0;

  state.draftQuestions.forEach((q, idx) => {
    const vStatus = q.verification?.status || '';
    if (showFlaggedOnly && vStatus !== 'review' && vStatus !== 'unverified') {
      return;
    }

    renderedCount++;
    const type = ALLOWED_QTYPES.includes(q.type) ? q.type : 'mcq';
    const typeOptionsHtml = ALLOWED_QTYPES.map(t =>
      `<option value="${t}" ${type === t ? 'selected' : ''}>${QTYPE_LABELS[t]}</option>`
    ).join('');

    const regenBtnHtml = state.extractedContextId
      ? `<button type="button" class="btn-gold btn-sm" data-qaction="regen" data-idx="${idx}" title="Regenerate this question from uploaded PDFs">↻ Regenerate</button>`
      : '';

    const box = document.createElement('div');
    box.className = 'manual-q-item';
    box.innerHTML = `
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px;">
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0;">
          <strong style="color:var(--sovereign-gold);">#${q.number}</strong>
          <select class="q-type-select" data-idx="${idx}" data-field="type" aria-label="Question #${q.number} type">
            ${typeOptionsHtml}
          </select>
          ${renderVerificationBadgeHtml(q.verification)}
        </div>
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px;">
          ${regenBtnHtml}
          <button type="button" class="btn-secondary btn-sm" data-qaction="up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn-secondary btn-sm" data-qaction="down" data-idx="${idx}" ${idx === state.draftQuestions.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn-danger btn-sm" data-qaction="remove" data-idx="${idx}">Remove</button>
        </div>
      </div>
      ${renderProofBoxHtml(q)}
      ${renderQuestionBodyHtml(q, idx)}
    `;
    listEl.appendChild(box);
  });

  if (showFlaggedOnly && renderedCount === 0 && state.draftQuestions.length > 0) {
    const emptyNotice = document.createElement('div');
    emptyNotice.className = 'alert alert-gold';
    emptyNotice.style.display = 'flex';
    emptyNotice.style.flexWrap = 'wrap';
    emptyNotice.style.justifyContent = 'space-between';
    emptyNotice.style.alignItems = 'center';
    emptyNotice.style.gap = '10px';
    emptyNotice.innerHTML = `
      <span>All flagged questions have been reviewed and verified!</span>
      <button type="button" class="btn-primary btn-sm" data-verify-reset-filter="true">Show All Questions</button>
    `;
    listEl.appendChild(emptyNotice);
  }

  updateVerificationUI();
  updateSaveBar();
}

function updateSaveBar() {
  ensureCreatorStateDefaults();
  const saveBar = document.getElementById('save-bar');
  const label = document.getElementById('draft-count-label');
  const count = state.draftQuestions.length;
  if (saveBar) saveBar.classList.toggle('hidden', count === 0);
  if (label) {
    const hasNonMcq = state.draftQuestions.some(q => q.type && q.type !== 'mcq');
    const kindWord = hasNonMcq ? 'Question' : 'Verbatim Question';
    label.textContent = `${count} ${kindWord}${count === 1 ? '' : 's'} Ready`;
  }
}

function resetCreatorForm() {
  state.editingReviewerId = null;
  editingOriginalSectionId = null;
  canEditSectionAssignment = true;
  editingShareCode = null;
  editingIsDistributed = false;
  state.extractedContextId = null;
  state.verificationFilter = 'all';

  const titleEl = document.getElementById('rev-title');
  const subjectEl = document.getElementById('rev-subject');
  const sectionEl = document.getElementById('rev-section');
  const categoryEl = document.getElementById('rev-category');
  const assessmentEl = document.getElementById('rev-assessment-type');
  const visibilityEl = document.getElementById('rev-visibility');
  const shareCodePreview = document.getElementById('creator-share-code-preview');
  const chkPin = document.getElementById('chk-pin-reviewer');
  const chkHide = document.getElementById('chk-hide-reviewer');
  const chkConfirm = document.getElementById('chk-confirm-flagged');
  const distPass = document.getElementById('dist-password');
  const chkDist = document.getElementById('chk-distribute');
  const distWrap = document.getElementById('dist-pass-wrapper');
  const creatorAlert = document.getElementById('creator-alert');
  const pdfProgressBox = document.getElementById('pdf-progress-box');
  const bulkBox = document.getElementById('bulk-json-box');
  const bulkInput = document.getElementById('bulk-json-input');

  if (titleEl) titleEl.value = '';
  if (subjectEl) subjectEl.value = '';
  if (sectionEl) sectionEl.value = '';
  if (categoryEl) categoryEl.value = 'General';
  if (assessmentEl) assessmentEl.value = 'Exam';
  if (visibilityEl) visibilityEl.value = 'private';
  if (shareCodePreview) {
    shareCodePreview.classList.add('hidden');
    shareCodePreview.innerHTML = '';
  }
  if (chkPin) chkPin.checked = false;
  if (chkHide) chkHide.checked = false;
  if (chkConfirm) chkConfirm.checked = false;
  if (distPass) distPass.value = '';
  if (chkDist) chkDist.checked = false;
  if (distWrap) distWrap.classList.add('hidden');
  if (creatorAlert) creatorAlert.classList.add('hidden');
  if (pdfProgressBox) {
    pdfProgressBox.classList.add('hidden');
    pdfProgressBox.textContent = '';
  }
  if (bulkBox) bulkBox.classList.add('hidden');
  if (bulkInput) bulkInput.value = '';

  const editBanner = document.getElementById('edit-mode-banner');
  if (editBanner) editBanner.classList.add('hidden');

  const saveBtn = document.getElementById('btn-save-reviewer');
  if (saveBtn) saveBtn.textContent = 'Save Reviewer';

  state.uploadedImages = [];
  state.uploadedPdfs = [];
  state.draftQuestions = [];

  syncCreatorVisibility();
  renderThumbs();
  renderPdfFileList();
  renderQuestionEditor();
}
