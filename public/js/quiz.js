import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { refreshLibrary } from './library.js';

const LETTERS = ['A', 'B', 'C', 'D'];
let keyboardListenerAttached = false;

function fisherYates(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildQuizItems(questions, {
  shuffleQuestions = Boolean(state.shuffleQuestions),
  shuffleOptions = Boolean(state.shuffleOptions)
} = {}) {
  const items = (questions || []).map((q, origIndex) => ({
    q,
    origIndex,
    optionOrder: shuffleOptions ? fisherYates(LETTERS) : [...LETTERS]
  }));
  return shuffleQuestions ? fisherYates(items) : items;
}

function getActiveItems() {
  if (!Array.isArray(state.quizItems)) {
    state.quizItems = buildQuizItems(state.activeQuiz?.questions || []);
  }
  return state.quizItems;
}

function getOptionOrder(item) {
  return Array.isArray(item?.optionOrder) && item.optionOrder.length === 4
    ? item.optionOrder
    : LETTERS;
}

function syncShuffleButton() {
  const shuffleBtn = document.getElementById('btn-shuffle-quiz');
  if (!shuffleBtn) return;
  const isShuffled = Boolean(state.shuffleQuestions || state.shuffleOptions);
  shuffleBtn.textContent = `Shuffle: ${isShuffled ? 'ON' : 'OFF'}`;
  shuffleBtn.className = isShuffled ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
}

function syncStudyButton() {
  const studyBtn = document.getElementById('btn-study-mode');
  if (!studyBtn) return;
  studyBtn.textContent = `Study Mode: ${state.studyMode ? 'ON' : 'OFF'}`;
}

function syncViewButtons() {
  const singleBtn = document.getElementById('btn-view-single');
  const allBtn = document.getElementById('btn-view-all');
  const isSingle = state.quizViewMode === 'single';
  if (singleBtn) singleBtn.className = isSingle ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
  if (allBtn) allBtn.className = isSingle ? 'btn-secondary btn-sm' : 'btn-primary btn-sm';
}

function updateQuizMeta() {
  const metaEl = document.getElementById('quiz-meta');
  if (!metaEl || !state.activeQuiz) return;
  const subject = state.activeQuiz.subject || 'General';
  const totalOriginal = (state.activeQuiz.questions || []).length;
  const activeCount = getActiveItems().length;
  const parts = [subject];

  if (state.retryMissedOnly) {
    parts.push(`Retry Missed Drill (${activeCount} of ${totalOriginal})`);
  } else {
    parts.push(`${totalOriginal} Verbatim Questions`);
  }

  if (state.shuffleQuestions || state.shuffleOptions) {
    parts.push('Shuffled');
  }

  metaEl.textContent = parts.join(' • ');
}

function makeDownloadFilename(title, ext) {
  const safeBase = String(title || 'reviewer')
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return `${safeBase || 'reviewer'}.${ext}`;
}

function hideSummary() {
  const summaryEl = document.getElementById('quiz-summary');
  if (!summaryEl) return;
  summaryEl.classList.add('hidden');
  summaryEl.innerHTML = '';
}

function renderSummary(items, correctCount) {
  const summaryEl = document.getElementById('quiz-summary');
  if (!summaryEl) return;

  const total = items.length;
  const answeredCount = Object.keys(state.userAnswers).length;
  if (total === 0 || answeredCount < total) {
    hideSummary();
    return;
  }

  const pct = Math.round((correctCount / total) * 100);
  let badgeClass = 'badge-locked';
  let badgeLabel = 'Needs Review';
  if (pct === 100) {
    badgeClass = 'badge-admin';
    badgeLabel = 'Sovereign Mastery';
  } else if (pct >= 80) {
    badgeClass = 'badge-user';
    badgeLabel = 'Passed • Distinction';
  } else if (pct >= 60) {
    badgeClass = 'badge-user';
    badgeLabel = 'Passed';
  }

  const missedEntries = items
    .map((item, itemIdx) => ({
      item,
      itemIdx,
      picked: state.userAnswers[itemIdx]
    }))
    .filter(entry => entry.picked !== entry.item.q.answer);

  const missedHtml = missedEntries.length > 0
    ? `
      <div style="margin-top:14px;">
        <div style="font-size:0.84rem; font-weight:700; color:var(--text-steel); margin-bottom:8px;">
          Missed Questions Review (${missedEntries.length})
        </div>
        <div style="max-height:280px; overflow-y:auto; display:flex; flex-direction:column; gap:10px; padding-right:4px;">
          ${missedEntries.map(({ item, picked }) => {
            const optionOrder = getOptionOrder(item);
            const pickedDispIdx = optionOrder.indexOf(picked);
            const correctDispIdx = optionOrder.indexOf(item.q.answer);
            const pickedDispLetter = pickedDispIdx >= 0 ? LETTERS[pickedDispIdx] : picked;
            const correctDispLetter = correctDispIdx >= 0 ? LETTERS[correctDispIdx] : item.q.answer;
            const qNum = item.q.number ?? (item.origIndex + 1);
            const pickedText = item.q.options?.[picked] ?? '';
            const correctText = item.q.options?.[item.q.answer] ?? '';
            return `
              <div style="background:var(--bg-obsidian); border:1px solid var(--border-titanium); border-radius:9px; padding:12px;">
                <div style="font-size:0.9rem; font-weight:600; color:var(--text-silver); margin-bottom:6px; white-space:pre-wrap;">${escapeHtml(qNum)}. ${escapeHtml(item.q.question)}</div>
                <div style="font-size:0.83rem; color:#fca5a5; margin-bottom:3px; white-space:pre-wrap;">Your answer: <strong>${escapeHtml(pickedDispLetter)}.</strong> ${escapeHtml(pickedText)}</div>
                <div style="font-size:0.83rem; color:#a7f3d0; white-space:pre-wrap;">Correct answer: <strong>${escapeHtml(correctDispLetter)}.</strong> ${escapeHtml(correctText)}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `
    : `
      <div style="margin-top:12px; font-size:0.88rem; color:var(--doom-glow); font-weight:600;">
        Perfect score — zero missed questions!
      </div>
    `;

  const retryNote = state.retryMissedOnly
    ? `<span class="badge badge-admin" style="margin-left:6px;">Retry Missed Drill</span>`
    : '';

  const drillSubtext = state.retryMissedOnly
    ? `<div style="font-size:0.8rem; color:var(--text-steel); margin-top:4px;">Targeted Retry Missed session complete (practice drill — full quiz record unchanged).</div>`
    : '';

  summaryEl.classList.remove('hidden');
  summaryEl.innerHTML = `
    <div class="card" style="margin-bottom:18px; border-top:3px solid ${pct >= 60 ? 'var(--doom-glow)' : 'var(--crimson-alert)'};">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px;">
        <div>
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-bottom:6px;">
            <span class="badge ${badgeClass}">${badgeLabel}</span>
            ${retryNote}
          </div>
          <h3 style="font-size:1.25rem; color:var(--text-silver);">
            Final Score: ${correctCount} / ${total} (${pct}%)
          </h3>
          ${drillSubtext}
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          ${missedEntries.length > 0
            ? `<button type="button" id="btn-retry-missed" class="btn-gold btn-sm">Retry Missed Only (${missedEntries.length})</button>`
            : ''}
          <button type="button" id="btn-summary-restart" class="btn-primary btn-sm">Restart Full Quiz</button>
        </div>
      </div>
      ${missedHtml}
    </div>
  `;

  const retryBtn = document.getElementById('btn-retry-missed');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      const nextMissed = missedEntries.map(({ item }) => ({
        q: item.q,
        origIndex: item.origIndex,
        optionOrder: state.shuffleOptions ? fisherYates(LETTERS) : [...LETTERS]
      }));
      state.retryMissedOnly = true;
      state.quizItems = state.shuffleQuestions ? fisherYates(nextMissed) : nextMissed;
      state.userAnswers = {};
      state.currentQIndex = 0;
      hideSummary();
      renderQuiz();
      showToast(`Starting Retry Missed drill (${state.quizItems.length} question${state.quizItems.length === 1 ? '' : 's'}).`, 'info');
    });
  }

  const restartBtn = document.getElementById('btn-summary-restart');
  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      restartFullQuiz();
    });
  }
}

function restartFullQuiz() {
  if (!state.activeQuiz) return;
  state.retryMissedOnly = false;
  state.userAnswers = {};
  state.currentQIndex = 0;
  state.quizItems = buildQuizItems(state.activeQuiz.questions || []);
  hideSummary();
  renderQuiz();
}

export async function openQuizById(id) {
  try {
    const data = await api(`/api/reviewers/${id}`);
    state.activeQuiz = data.reviewer;
    state.userAnswers = {};
    state.currentQIndex = 0;
    state.studyMode = false;
    state.quizViewMode = 'single';
    state.shuffleQuestions = false;
    state.shuffleOptions = false;
    state.retryMissedOnly = false;
    state.quizItems = buildQuizItems(state.activeQuiz.questions || []);

    document.getElementById('workspace-tabs').classList.add('hidden');
    ['library', 'creator', 'admin'].forEach(v => document.getElementById('view-' + v).classList.add('hidden'));
    document.getElementById('view-quiz').classList.remove('hidden');

    document.getElementById('quiz-title').textContent = state.activeQuiz.title;
    syncStudyButton();
    syncViewButtons();
    syncShuffleButton();
    hideSummary();

    renderQuiz();
  } catch (err) {
    showToast(err?.message || 'Failed to open reviewer.', 'error');
  }
}

export function renderQuiz() {
  if (!state.activeQuiz) return;
  const items = getActiveItems();
  const total = items.length;
  const answeredCount = Object.keys(state.userAnswers).length;
  const correctCount = items.filter((item, idx) => state.userAnswers[idx] === item.q.answer).length;

  updateQuizMeta();

  document.getElementById('quiz-score-text').textContent = `Score: ${correctCount} / ${total}`;
  document.getElementById('quiz-answered-text').textContent =
    `Answered: ${answeredCount} / ${total} (${total > 0 ? Math.round((answeredCount / total) * 100) : 0}%)`;
  document.getElementById('quiz-progress').style.width = `${total > 0 ? (answeredCount / total) * 100 : 0}%`;

  // Numbered Navigator Pills
  const pillsEl = document.getElementById('quiz-pills');
  pillsEl.innerHTML = '';
  items.forEach((item, idx) => {
    const p = document.createElement('button');
    p.type = 'button';
    p.className = 'pill';
    if (state.quizViewMode === 'single' && idx === state.currentQIndex) p.classList.add('active');
    const picked = state.userAnswers[idx];
    if (picked) {
      p.classList.add(picked === item.q.answer ? 'correct' : 'wrong');
    }
    p.textContent = item.q.number ?? (item.origIndex + 1);
    p.addEventListener('click', () => {
      state.quizViewMode = 'single';
      state.currentQIndex = idx;
      syncViewButtons();
      renderQuiz();
    });
    pillsEl.appendChild(p);
  });

  // Completion Summary
  renderSummary(items, correctCount);

  // Questions Container
  const bodyEl = document.getElementById('quiz-body');
  bodyEl.innerHTML = '';

  if (total === 0) {
    document.getElementById('quiz-nav-footer').classList.add('hidden');
    const emptyCard = document.createElement('div');
    emptyCard.className = 'card';
    emptyCard.style.textAlign = 'center';
    emptyCard.style.padding = '32px';
    emptyCard.innerHTML = '<p style="color:var(--text-steel);">This reviewer has no questions.</p>';
    bodyEl.appendChild(emptyCard);
    return;
  }

  if (state.currentQIndex >= total) state.currentQIndex = total - 1;
  if (state.currentQIndex < 0) state.currentQIndex = 0;

  const isSingle = state.quizViewMode === 'single';
  document.getElementById('quiz-nav-footer').classList.toggle('hidden', !isSingle);
  document.getElementById('btn-prev-q').disabled = state.currentQIndex === 0;
  document.getElementById('btn-next-q').disabled = state.currentQIndex >= total - 1;

  const listToShow = isSingle
    ? [{ item: items[state.currentQIndex], itemIdx: state.currentQIndex }]
    : items.map((item, itemIdx) => ({ item, itemIdx }));

  listToShow.forEach(({ item, itemIdx }) => {
    const { q, origIndex } = item;
    const picked = state.userAnswers[itemIdx];
    const optionOrder = getOptionOrder(item);

    const card = document.createElement('div');
    card.className = 'q-card';

    const titleDiv = document.createElement('div');
    titleDiv.className = 'q-text';
    titleDiv.textContent = `${q.number ?? (origIndex + 1)}. ${q.question}`;
    card.appendChild(titleDiv);

    optionOrder.forEach((origLetter, displayIdx) => {
      const displayLetter = LETTERS[displayIdx];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn';

      if (picked) {
        btn.disabled = true;
        if (origLetter === q.answer) btn.classList.add('opt-correct');
        else if (origLetter === picked) btn.classList.add('opt-wrong');
      } else if (state.studyMode && origLetter === q.answer) {
        btn.classList.add('opt-correct');
      }

      btn.innerHTML = `<span class="opt-letter">${displayLetter}.</span><span>${escapeHtml(q.options?.[origLetter])}</span>`;
      btn.addEventListener('click', () => handleAnswer(itemIdx, origLetter));
      card.appendChild(btn);
    });

    bodyEl.appendChild(card);
  });
}

function handleAnswer(itemIdx, origLetter) {
  if (state.userAnswers[itemIdx]) return;
  state.userAnswers[itemIdx] = origLetter;
  renderQuiz();

  const items = getActiveItems();
  const totalOriginal = (state.activeQuiz?.questions || []).length;
  if (items.length > 0 && Object.keys(state.userAnswers).length === items.length) {
    const score = items.filter((item, idx) => state.userAnswers[idx] === item.q.answer).length;
    const summaryEl = document.getElementById('quiz-summary');
    if (summaryEl && !summaryEl.classList.contains('hidden')) {
      summaryEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    if (!state.retryMissedOnly && items.length === totalOriginal) {
      api(`/api/reviewers/${state.activeQuiz.id}/score`, {
        method: 'POST',
        body: JSON.stringify({ score, total: totalOriginal })
      })
        .then(() => {
          showToast(`Quiz complete! Score ${score} / ${totalOriginal} saved.`, 'success');
        })
        .catch((err) => {
          showToast(err?.message || 'Completed quiz, but failed to save score.', 'warning');
        });
    } else {
      showToast(`Retry Missed drill complete: ${score} / ${items.length}!`, 'info');
    }
  }
}

export function initQuiz(onBackToLibrary) {
  document.getElementById('btn-exit-quiz').addEventListener('click', async () => {
    try {
      await refreshLibrary();
    } catch (err) {
      console.error('Failed to refresh library on quiz exit:', err);
    }
    onBackToLibrary('library');
  });

  document.getElementById('btn-view-single').addEventListener('click', () => {
    state.quizViewMode = 'single';
    syncViewButtons();
    renderQuiz();
  });

  document.getElementById('btn-view-all').addEventListener('click', () => {
    state.quizViewMode = 'all';
    syncViewButtons();
    renderQuiz();
  });

  document.getElementById('btn-study-mode').addEventListener('click', () => {
    state.studyMode = !state.studyMode;
    syncStudyButton();
    renderQuiz();
  });

  const shuffleBtn = document.getElementById('btn-shuffle-quiz');
  if (shuffleBtn) {
    shuffleBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      const nextShuffle = !(state.shuffleQuestions || state.shuffleOptions);
      state.shuffleQuestions = nextShuffle;
      state.shuffleOptions = nextShuffle;
      state.retryMissedOnly = false;
      state.userAnswers = {};
      state.currentQIndex = 0;
      state.quizItems = buildQuizItems(state.activeQuiz.questions || []);
      syncShuffleButton();
      hideSummary();
      renderQuiz();
      showToast(
        nextShuffle
          ? 'Shuffle ON: questions and choices randomized.'
          : 'Shuffle OFF: original verbatim order restored.',
        'info'
      );
    });
  }

  document.getElementById('btn-restart-quiz').addEventListener('click', () => {
    restartFullQuiz();
  });

  document.getElementById('btn-prev-q').addEventListener('click', () => {
    if (state.currentQIndex > 0) {
      state.currentQIndex--;
      renderQuiz();
    }
  });

  document.getElementById('btn-next-q').addEventListener('click', () => {
    const items = getActiveItems();
    if (state.activeQuiz && state.currentQIndex < items.length - 1) {
      state.currentQIndex++;
      renderQuiz();
    }
  });

  // Verbatim JSON Export (compatible with Creator Bulk JSON Paste)
  const exportJsonBtn = document.getElementById('btn-export-json');
  if (exportJsonBtn) {
    exportJsonBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      const questions = (state.activeQuiz.questions || []).map((q, idx) => ({
        number: q.number ?? (idx + 1),
        question: q.question ?? '',
        options: {
          A: q.options?.A ?? '',
          B: q.options?.B ?? '',
          C: q.options?.C ?? '',
          D: q.options?.D ?? ''
        },
        answer: q.answer ?? 'A'
      }));
      const jsonStr = JSON.stringify(questions, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = makeDownloadFilename(state.activeQuiz.title, 'json');
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Exported ${questions.length} verbatim questions as JSON.`, 'success');
    });
  }

  // Standalone Offline HTML Export (XSS-safe escaping + Study Mode / Shuffle / Reset)
  document.getElementById('btn-export-offline').addEventListener('click', () => {
    if (!state.activeQuiz) return;
    const qJson = JSON.stringify(state.activeQuiz.questions || [])
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const html = [
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">',
      `<title>${escapeHtml(state.activeQuiz.title)} — Syntax Error sa 3B</title>`,
      '<style>',
      'body{font-family:system-ui,-apple-system,sans-serif;background:#0B0E0D;color:#E8ECEA;max-width:860px;margin:0 auto;padding:22px;line-height:1.5}',
      '.top{background:#141917;border:1px solid #2D3733;border-radius:12px;padding:18px;margin-bottom:18px}',
      'h1{color:#2ECC71;margin:0 0 6px;font-size:1.45rem}',
      '.meta{color:#94A39D;font-size:0.9rem;margin:0 0 12px}',
      '.bar{display:flex;flex-wrap:wrap;gap:8px}',
      '.ctrl{background:#1C2320;color:#E8ECEA;border:1px solid #2D3733;padding:7px 12px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600}',
      '.ctrl:hover{border-color:#2ECC71}',
      '.ctrl.on{background:rgba(201,162,39,.18);border-color:#C9A227;color:#C9A227}',
      '.ctrl.danger{background:rgba(217,56,58,.15);border-color:rgba(217,56,58,.45);color:#fca5a5}',
      '.card{background:#141917;border:1px solid #2D3733;border-radius:12px;padding:18px;margin-bottom:14px}',
      '.q{font-weight:700;margin-bottom:10px;white-space:pre-wrap}',
      'button.opt{display:block;width:100%;text-align:left;background:#1C2320;color:#E8ECEA;border:1px solid #2D3733;padding:11px 14px;border-radius:8px;margin-top:8px;cursor:pointer;font-size:15px;white-space:pre-wrap}',
      'button.opt:hover:not(:disabled){border-color:#1B6B4A}',
      'button.opt:disabled{cursor:default}',
      'button.opt.ok{background:rgba(46,204,113,.16);border-color:#2ECC71;color:#a7f3d0}',
      'button.opt.no{background:rgba(217,56,58,.18);border-color:#D9383A;color:#fecaca}',
      '</style></head><body>',
      '<div class="top">',
      `<h1>${escapeHtml(state.activeQuiz.title)}</h1>`,
      `<p class="meta">${escapeHtml(state.activeQuiz.subject || 'General')} • <span id="sc">Score: 0 / ${(state.activeQuiz.questions || []).length}</span></p>`,
      '<div class="bar">',
      '<button type="button" id="btn-study" class="ctrl">Study Mode: OFF</button>',
      '<button type="button" id="btn-shuffle" class="ctrl">Shuffle: OFF</button>',
      '<button type="button" id="btn-reset" class="ctrl danger">Reset</button>',
      '</div></div>',
      '<div id="app"></div><script>',
      `const QS=${qJson};const L=['A','B','C','D'];let study=false,shuf=false,items=[],ans={};`,
      'function fy(a){const r=a.slice();for(let i=r.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));const t=r[i];r[i]=r[j];r[j]=t;}return r;}',
      'function build(){const m=QS.map((q,i)=>({q,i,o:shuf?fy(L):L.slice()}));return shuf?fy(m):m;}',
      'function stats(){const t=items.length,a=Object.keys(ans).length,c=items.filter((x,i)=>ans[i]===x.q.answer).length;document.getElementById("sc").textContent="Score: "+c+" / "+t+" • Answered: "+a+" / "+t;}',
      'function render(){const app=document.getElementById("app");app.innerHTML="";stats();',
      'if(!items.length){const e=document.createElement("div");e.className="card";e.textContent="This reviewer has no questions.";app.appendChild(e);return;}',
      'items.forEach((it,idx)=>{const c=document.createElement("div");c.className="card";',
      'const h=document.createElement("div");h.className="q";h.textContent=(it.q.number!=null?it.q.number:(it.i+1))+". "+(it.q.question||"");c.appendChild(h);',
      'const picked=ans[idx];it.o.forEach((ol,di)=>{const b=document.createElement("button");b.type="button";b.className="opt";',
      'b.textContent=L[di]+". "+((it.q.options&&it.q.options[ol])||"");',
      'if(picked){b.disabled=true;if(ol===it.q.answer)b.classList.add("ok");else if(ol===picked)b.classList.add("no");}',
      'else if(study&&ol===it.q.answer){b.classList.add("ok");}',
      'b.onclick=()=>{if(ans[idx])return;ans[idx]=ol;render();};c.appendChild(b);});app.appendChild(c);});}',
      'document.getElementById("btn-study").onclick=function(){study=!study;this.textContent="Study Mode: "+(study?"ON":"OFF");this.classList.toggle("on",study);render();};',
      'document.getElementById("btn-shuffle").onclick=function(){shuf=!shuf;this.textContent="Shuffle: "+(shuf?"ON":"OFF");this.classList.toggle("on",shuf);ans={};items=build();render();};',
      'document.getElementById("btn-reset").onclick=function(){ans={};items=build();render();};',
      'items=build();render();',
      '<' + '/script></body></html>'
    ].join('');

    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = makeDownloadFilename(state.activeQuiz.title, 'html');
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Offline HTML reviewer exported.', 'success');
  });

  // Single keyboard shortcut listener for Single View navigation & quick answer
  if (!keyboardListenerAttached) {
    keyboardListenerAttached = true;
    const keyToOptionIdx = {
      a: 0, b: 1, c: 2, d: 3,
      '1': 0, '2': 1, '3': 2, '4': 3
    };

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const viewQuiz = document.getElementById('view-quiz');
      if (!viewQuiz || viewQuiz.classList.contains('hidden')) return;

      const active = document.activeElement;
      if (active && (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)) {
        return;
      }

      if (!state.activeQuiz || state.quizViewMode !== 'single') return;
      const items = getActiveItems();
      if (items.length === 0) return;

      if (e.key === 'ArrowLeft') {
        if (state.currentQIndex > 0) {
          e.preventDefault();
          state.currentQIndex--;
          renderQuiz();
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        if (state.currentQIndex < items.length - 1) {
          e.preventDefault();
          state.currentQIndex++;
          renderQuiz();
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(keyToOptionIdx, lower)) {
        const itemIdx = state.currentQIndex;
        if (state.userAnswers[itemIdx]) return;
        const item = items[itemIdx];
        const optionOrder = getOptionOrder(item);
        const origLetter = optionOrder[keyToOptionIdx[lower]];
        if (origLetter) {
          e.preventDefault();
          handleAnswer(itemIdx, origLetter);
        }
      }
    });
  }
}
