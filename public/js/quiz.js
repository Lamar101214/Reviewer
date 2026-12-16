import { api, escapeHtml } from './api.js';
import { state } from './state.js';
import { refreshLibrary } from './library.js';

export async function openQuizById(id) {
  try {
    const data = await api(`/api/reviewers/${id}`);
    state.activeQuiz = data.reviewer;
    state.userAnswers = {};
    state.currentQIndex = 0;
    state.studyMode = false;
    state.quizViewMode = 'single';

    document.getElementById('workspace-tabs').classList.add('hidden');
    ['library', 'creator', 'admin'].forEach(v => document.getElementById('view-' + v).classList.add('hidden'));
    document.getElementById('view-quiz').classList.remove('hidden');

    document.getElementById('quiz-title').textContent = state.activeQuiz.title;
    const questionCount = (state.activeQuiz.questions || []).length;
    document.getElementById('quiz-meta').textContent =
      `${state.activeQuiz.subject || 'General'} • ${questionCount} Verbatim Questions`;
    document.getElementById('btn-study-mode').textContent = 'Study Mode: OFF';
    document.getElementById('btn-view-single').className = 'btn-primary btn-sm';
    document.getElementById('btn-view-all').className = 'btn-secondary btn-sm';

    renderQuiz();
  } catch (err) {
    alert(err.message);
  }
}

export function renderQuiz() {
  if (!state.activeQuiz) return;
  const questions = state.activeQuiz.questions || [];
  const total = questions.length;
  const answeredCount = Object.keys(state.userAnswers).length;
  const correctCount = questions.filter((q, idx) => state.userAnswers[idx] === q.answer).length;

  document.getElementById('quiz-score-text').textContent = `Score: ${correctCount} / ${total}`;
  document.getElementById('quiz-answered-text').textContent =
    `Answered: ${answeredCount} / ${total} (${total > 0 ? Math.round((answeredCount / total) * 100) : 0}%)`;
  document.getElementById('quiz-progress').style.width = `${total > 0 ? (answeredCount / total) * 100 : 0}%`;

  // Numbered Navigator Pills
  const pillsEl = document.getElementById('quiz-pills');
  pillsEl.innerHTML = '';
  questions.forEach((q, idx) => {
    const p = document.createElement('button');
    p.type = 'button';
    p.className = 'pill';
    if (state.quizViewMode === 'single' && idx === state.currentQIndex) p.classList.add('active');
    const picked = state.userAnswers[idx];
    if (picked) {
      p.classList.add(picked === q.answer ? 'correct' : 'wrong');
    }
    p.textContent = q.number ?? (idx + 1);
    p.addEventListener('click', () => {
      state.quizViewMode = 'single';
      state.currentQIndex = idx;
      document.getElementById('btn-view-single').className = 'btn-primary btn-sm';
      document.getElementById('btn-view-all').className = 'btn-secondary btn-sm';
      renderQuiz();
    });
    pillsEl.appendChild(p);
  });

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
    ? [{ q: questions[state.currentQIndex], idx: state.currentQIndex }]
    : questions.map((q, idx) => ({ q, idx }));

  listToShow.forEach(({ q, idx }) => {
    const picked = state.userAnswers[idx];
    const card = document.createElement('div');
    card.className = 'q-card';

    const titleDiv = document.createElement('div');
    titleDiv.className = 'q-text';
    titleDiv.textContent = `${q.number ?? (idx + 1)}. ${q.question}`;
    card.appendChild(titleDiv);

    ['A', 'B', 'C', 'D'].forEach(letter => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn';

      if (picked) {
        btn.disabled = true;
        if (letter === q.answer) btn.classList.add('opt-correct');
        else if (letter === picked) btn.classList.add('opt-wrong');
      } else if (state.studyMode && letter === q.answer) {
        btn.classList.add('opt-correct');
      }

      btn.innerHTML = `<span class="opt-letter">${letter}.</span><span>${escapeHtml(q.options?.[letter])}</span>`;
      btn.addEventListener('click', () => handleAnswer(idx, letter));
      card.appendChild(btn);
    });

    bodyEl.appendChild(card);
  });
}

function handleAnswer(qIdx, letter) {
  if (state.userAnswers[qIdx]) return;
  state.userAnswers[qIdx] = letter;
  renderQuiz();

  const questions = state.activeQuiz?.questions || [];
  if (questions.length > 0 && Object.keys(state.userAnswers).length === questions.length) {
    const score = questions.filter((q, idx) => state.userAnswers[idx] === q.answer).length;
    api(`/api/reviewers/${state.activeQuiz.id}/score`, {
      method: 'POST',
      body: JSON.stringify({ score, total: questions.length })
    }).catch(() => {});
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
    document.getElementById('btn-view-single').className = 'btn-primary btn-sm';
    document.getElementById('btn-view-all').className = 'btn-secondary btn-sm';
    renderQuiz();
  });

  document.getElementById('btn-view-all').addEventListener('click', () => {
    state.quizViewMode = 'all';
    document.getElementById('btn-view-all').className = 'btn-primary btn-sm';
    document.getElementById('btn-view-single').className = 'btn-secondary btn-sm';
    renderQuiz();
  });

  document.getElementById('btn-study-mode').addEventListener('click', () => {
    state.studyMode = !state.studyMode;
    document.getElementById('btn-study-mode').textContent = `Study Mode: ${state.studyMode ? 'ON' : 'OFF'}`;
    renderQuiz();
  });

  document.getElementById('btn-restart-quiz').addEventListener('click', () => {
    state.userAnswers = {};
    state.currentQIndex = 0;
    renderQuiz();
  });

  document.getElementById('btn-prev-q').addEventListener('click', () => {
    if (state.currentQIndex > 0) {
      state.currentQIndex--;
      renderQuiz();
    }
  });

  document.getElementById('btn-next-q').addEventListener('click', () => {
    if (state.activeQuiz && state.currentQIndex < state.activeQuiz.questions.length - 1) {
      state.currentQIndex++;
      renderQuiz();
    }
  });

  // Standalone Offline HTML Export (Safe closing script tag concatenation)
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
      '<style>body{font-family:system-ui,sans-serif;background:#0B0E0D;color:#E8ECEA;max-width:840px;margin:0 auto;padding:22px}',
      '.card{background:#141917;border:1px solid #2D3733;border-radius:12px;padding:18px;margin-bottom:14px}',
      'button{display:block;width:100%;text-align:left;background:#1C2320;color:#E8ECEA;border:1px solid #2D3733;padding:11px 14px;border-radius:8px;margin-top:8px;cursor:pointer;font-size:15px}',
      'button.ok{background:rgba(46,204,113,.16);border-color:#2ECC71;color:#a7f3d0}',
      'button.no{background:rgba(217,56,58,.18);border-color:#D9383A;color:#fecaca}</style></head><body>',
      `<h1 style="color:#2ECC71">${escapeHtml(state.activeQuiz.title)}</h1>`,
      `<p style="color:#94A39D">${escapeHtml(state.activeQuiz.subject || '')} • <span id="sc">Score: 0 / ${(state.activeQuiz.questions || []).length}</span></p>`,
      '<div id="app"></div><script>',
      `const QS=${qJson};let sc=0;const app=document.getElementById('app');`,
      `QS.forEach(q=>{const c=document.createElement('div');c.className='card';`,
      `const h=document.createElement('strong');h.textContent=q.number+'. '+q.question;c.appendChild(h);`,
      `['A','B','C','D'].forEach(l=>{const b=document.createElement('button');b.textContent=l+'. '+q.options[l];`,
      `b.onclick=()=>{if(c.dataset.d)return;c.dataset.d='1';if(l===q.answer){b.classList.add('ok');sc++;}`,
      `else{b.classList.add('no');c.querySelectorAll('button')[['A','B','C','D'].indexOf(q.answer)].classList.add('ok');}`,
      `document.getElementById('sc').textContent='Score: '+sc+' / '+QS.length;};c.appendChild(b);});app.appendChild(c);});`,
      '<' + '/script></body></html>'
    ].join('');

    const blob = new Blob([html], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.activeQuiz.title.replace(/[^a-z0-9]+/gi, '_').toLowerCase() || 'reviewer') + '.html';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}
