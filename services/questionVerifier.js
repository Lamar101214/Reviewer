const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'can', 'will', 'all',
  'one', 'two', 'three', 'use', 'used', 'using', 'its', 'into', 'than', 'then',
  'them', 'they', 'their', 'there', 'these', 'those', 'which', 'what', 'when',
  'where', 'who', 'whom', 'whose', 'how', 'why', 'does', 'did', 'been', 'being',
  'each', 'every', 'more', 'most', 'other', 'some', 'such', 'only', 'also',
  'very', 'just', 'about', 'over', 'after', 'before', 'between', 'under',
  'through', 'during', 'above', 'below', 'while', 'because', 'should', 'would',
  'could', 'may', 'might', 'must', 'shall', 'our', 'out', 'off', 'any', 'both',
  'few', 'many', 'much', 'own', 'same', 'too', 'per', 'via', 'etc',
  'following', 'statement', 'statements', 'true', 'false', 'correct', 'incorrect',
  'best', 'describes', 'describe', 'refers', 'refer', 'given', 'example',
  'based', 'according', 'option', 'options', 'choice', 'choices', 'select',
  'choose', 'identify', 'match', 'question', 'answer'
]);

const META_MCQ_OPTION_RE = /^(?:all|none)\s+of\s+the\s+(?:above|following|choices|options)|both\s+[a-d]\s+and\s+[a-d]$/i;

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseRawLower(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeAllWords(text) {
  const norm = normalizeText(text);
  if (!norm) return [];
  return norm.split(' ').filter((w) => w.length >= 2);
}

function tokenizeContentWords(text) {
  const norm = normalizeText(text);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function stemWord(word) {
  if (!word || word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (word.endsWith('es') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) return word.slice(0, -1);
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3);
  if (word.endsWith('ed') && word.length > 4) return word.slice(0, -2);
  return word;
}

function buildBigrams(words) {
  const bigrams = [];
  for (let i = 0; i < words.length - 1; i++) {
    bigrams.push(`${words[i]} ${words[i + 1]}`);
  }
  return bigrams;
}

function buildWindowIndex(rawText) {
  const normalizedText = normalizeText(rawText);
  const words = tokenizeAllWords(rawText);
  const contentTokens = tokenizeContentWords(rawText);
  const tokenSet = new Set(contentTokens);
  const stemmedTokenSet = new Set(contentTokens.map(stemWord));
  const bigramSet = new Set(buildBigrams(words));

  return {
    normalizedText,
    words,
    tokenSet,
    stemmedTokenSet,
    bigramSet
  };
}

function buildCorpusFromPages(pagesList) {
  const rawChunks = [];
  const windows = [];

  for (const page of pagesList) {
    const text = String(page?.text || '').trim();
    if (!text) continue;
    rawChunks.push(text);

    const words = tokenizeAllWords(text);
    if (words.length <= 160) {
      windows.push(buildWindowIndex(text));
    } else {
      // Also index the full page plus overlapping sliding windows for accurate local quote matching
      windows.push(buildWindowIndex(text));
      const windowSize = 90;
      const step = 35;
      for (let start = 0; start < words.length; start += step) {
        const sliceWords = words.slice(start, start + windowSize);
        if (sliceWords.length === 0) break;
        const sliceText = sliceWords.join(' ');
        windows.push(buildWindowIndex(sliceText));
        if (start + windowSize >= words.length) break;
      }
    }
  }

  const fullCorpusText = rawChunks.join('\n\n');
  const normalizedCorpus = normalizeText(fullCorpusText);
  const rawLowerCollapsed = collapseRawLower(fullCorpusText);
  const allContentTokens = tokenizeContentWords(fullCorpusText);
  const allWords = tokenizeAllWords(fullCorpusText);

  return {
    fullCorpusText,
    normalizedCorpus,
    rawLowerCollapsed,
    corpusTokens: new Set(allContentTokens),
    corpusStemmedTokens: new Set(allContentTokens.map(stemWord)),
    corpusAllWords: new Set(allWords),
    windows
  };
}

function buildCorpusFromParsedFiles(parsedFilesInput) {
  if (typeof parsedFilesInput === 'string') {
    const splitChunks = parsedFilesInput
      .split(/===\s*SOURCE:[^\n]+===/i)
      .map((s) => s.trim())
      .filter(Boolean);
    const pages = (splitChunks.length > 0 ? splitChunks : [parsedFilesInput]).map((text, idx) => ({
      pageNumber: idx + 1,
      text
    }));
    return buildCorpusFromPages(pages);
  }

  const list = Array.isArray(parsedFilesInput)
    ? parsedFilesInput
    : (Array.isArray(parsedFilesInput?.usableFiles)
      ? parsedFilesInput.usableFiles
      : (Array.isArray(parsedFilesInput?.files) ? parsedFilesInput.files : []));

  const pages = [];
  for (const file of list) {
    if (!file || file.isScanned) continue;
    if (Array.isArray(file.pages) && file.pages.length > 0) {
      for (const pg of file.pages) {
        if (pg && typeof pg.text === 'string' && pg.text.trim()) {
          pages.push({ fileName: file.fileName, pageNumber: pg.pageNumber, text: pg.text });
        }
      }
    } else if (typeof file.cleanText === 'string' && file.cleanText.trim()) {
      pages.push({ fileName: file.fileName, pageNumber: 1, text: file.cleanText });
    }
  }

  return buildCorpusFromPages(pages);
}

function scoreQuoteAgainstCorpus(sourceQuote, corpus) {
  const rawQuote = typeof sourceQuote === 'string' ? sourceQuote.trim() : '';
  if (!rawQuote || !corpus || !corpus.normalizedCorpus) {
    return 0;
  }

  const normQuote = normalizeText(rawQuote);
  if (normQuote.length < 4) {
    return 0;
  }

  // 1. Exact substring match in normalized corpus
  if (corpus.normalizedCorpus.includes(normQuote)) {
    return 1.0;
  }

  // 2. Ellipsis-segmented verbatim quote check (e.g. "Streams represent ... sequence of bytes")
  if (/(?:\.\.\.|…)/.test(rawQuote)) {
    const segments = rawQuote
      .split(/(?:\.\.\.|…)/)
      .map((s) => normalizeText(s))
      .filter((s) => s.split(' ').filter(Boolean).length >= 2);
    if (segments.length >= 2) {
      const matchedSegments = segments.filter((seg) => corpus.normalizedCorpus.includes(seg)).length;
      if (matchedSegments === segments.length) {
        return 0.95;
      }
    }
  }

  // 3. Token overlap + bigram match against best matching page/window
  const quoteWords = tokenizeAllWords(rawQuote);
  const quoteContentTokens = tokenizeContentWords(rawQuote);
  const effectiveTokens = quoteContentTokens.length > 0 ? quoteContentTokens : quoteWords;
  if (effectiveTokens.length === 0) {
    return 0;
  }

  const quoteBigrams = buildBigrams(quoteWords);
  let bestScore = 0;

  for (const win of corpus.windows) {
    let matchedTokens = 0;
    for (const tok of effectiveTokens) {
      if (win.tokenSet.has(tok) || win.stemmedTokenSet.has(stemWord(tok))) {
        matchedTokens += 1;
      }
    }
    const tokenRatio = matchedTokens / effectiveTokens.length;

    let bigramRatio = tokenRatio;
    if (quoteBigrams.length > 0) {
      let matchedBigrams = 0;
      for (const bg of quoteBigrams) {
        if (win.bigramSet.has(bg)) {
          matchedBigrams += 1;
        }
      }
      bigramRatio = matchedBigrams / quoteBigrams.length;
    }

    const combined = quoteBigrams.length > 0
      ? 0.65 * tokenRatio + 0.35 * bigramRatio
      : tokenRatio;

    if (combined > bestScore) {
      bestScore = combined;
    }
    if (bestScore >= 0.99) break;
  }

  return Math.min(1, Math.max(0, bestScore));
}

function scoreFragmentGrounding(text, corpus) {
  const rawClean = collapseRawLower(text);
  if (!rawClean || !corpus || !corpus.normalizedCorpus) {
    return 0;
  }

  // Direct substring match catches exact phrases and short code/symbol syntax (e.g. "=>", "C#", "FileMode.Open")
  if (rawClean.length >= 2 && corpus.rawLowerCollapsed.includes(rawClean)) {
    return 1.0;
  }

  const norm = normalizeText(text);
  if (norm.length >= 2 && corpus.normalizedCorpus.includes(norm)) {
    return 1.0;
  }

  const contentTokens = tokenizeContentWords(text);
  const tokens = contentTokens.length > 0 ? contentTokens : tokenizeAllWords(text);
  if (tokens.length === 0) {
    return 0;
  }

  let matched = 0;
  for (const tok of tokens) {
    if (
      corpus.corpusTokens.has(tok) ||
      corpus.corpusStemmedTokens.has(stemWord(tok)) ||
      corpus.corpusAllWords.has(tok)
    ) {
      matched += 1;
    }
  }

  return matched / tokens.length;
}

function scoreAnswerAgainstCorpus(question, corpus) {
  const qType = String(question?.type || 'mcq').trim().toLowerCase();

  if (qType === 'mcq') {
    const ansKey = String(question?.answer || '').trim().toUpperCase();
    const opts = question?.options && typeof question.options === 'object' ? question.options : {};
    const correctText = String(opts[ansKey] || '').trim();
    if (!correctText) return 0;

    if (META_MCQ_OPTION_RE.test(correctText)) {
      const otherScores = ['A', 'B', 'C', 'D']
        .filter((k) => k !== ansKey)
        .map((k) => String(opts[k] || '').trim())
        .filter((t) => t && !META_MCQ_OPTION_RE.test(t))
        .map((t) => scoreFragmentGrounding(t, corpus));
      if (otherScores.length === 0) return scoreFragmentGrounding(question.question, corpus);
      return otherScores.reduce((s, v) => s + v, 0) / otherScores.length;
    }

    return scoreFragmentGrounding(correctText, corpus);
  }

  if (qType === 'identification') {
    const primary = String(question?.answer || '').trim();
    if (!primary) return 0;
    const primaryScore = scoreFragmentGrounding(primary, corpus);
    let bestAccepted = 0;
    if (Array.isArray(question?.acceptedAnswers)) {
      for (const alt of question.acceptedAnswers) {
        const s = scoreFragmentGrounding(alt, corpus);
        if (s > bestAccepted) bestAccepted = s;
      }
    }
    return Math.max(primaryScore, bestAccepted * 0.92);
  }

  if (qType === 'matching') {
    const pairs = Array.isArray(question?.pairs) ? question.pairs : [];
    if (pairs.length < 2) return 0;
    let totalScore = 0;
    let minPair = 1;
    for (const pair of pairs) {
      const leftScore = scoreFragmentGrounding(pair?.left, corpus);
      const rightScore = scoreFragmentGrounding(pair?.right, corpus);
      const pairScore = (leftScore + rightScore) / 2;
      totalScore += pairScore;
      if (pairScore < minPair) minPair = pairScore;
    }
    const avg = totalScore / pairs.length;
    return minPair < 0.2 ? Math.min(avg, 0.5) : avg;
  }

  if (qType === 'true_false') {
    const stmtScore = scoreFragmentGrounding(question?.question, corpus);
    const expl = String(question?.explanation || '').trim();
    if (!expl) return stmtScore;
    const explScore = scoreFragmentGrounding(expl, corpus);
    return Math.max(stmtScore, 0.7 * stmtScore + 0.3 * explScore);
  }

  return 0;
}

function computeStemJaccard(stemA, stemB) {
  const normA = normalizeText(stemA);
  const normB = normalizeText(stemB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;

  const setA = new Set(tokenizeContentWords(stemA));
  const setB = new Set(tokenizeContentWords(stemB));
  if (setA.size === 0 || setB.size === 0) {
    const wordsA = new Set(tokenizeAllWords(stemA));
    const wordsB = new Set(tokenizeAllWords(stemB));
    if (wordsA.size === 0 || wordsB.size === 0) return 0;
    let inter = 0;
    for (const w of wordsA) {
      if (wordsB.has(w)) inter += 1;
    }
    const union = wordsA.size + wordsB.size - inter;
    return union > 0 ? inter / union : 0;
  }

  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  if (union < 3) {
    return normA === normB ? 1.0 : 0;
  }
  return intersection / union;
}

function checkStructuralHygiene(question, existingStems = []) {
  const defects = [];
  if (!question || typeof question !== 'object') {
    return ['Invalid question object.'];
  }

  const stem = String(question.question || '').trim();
  if (!stem) {
    defects.push('Question text is empty.');
  }

  const qType = String(question.type || 'mcq').trim().toLowerCase();

  if (qType === 'mcq') {
    const opts = question.options && typeof question.options === 'object' ? question.options : {};
    const keys = ['A', 'B', 'C', 'D'];
    const missing = [];
    const seenOptions = new Map();

    for (const k of keys) {
      const val = String(opts[k] ?? '').trim();
      if (!val) {
        missing.push(k);
        continue;
      }
      const normOpt = collapseRawLower(val);
      if (seenOptions.has(normOpt)) {
        defects.push(`Duplicate options detected (${seenOptions.get(normOpt)} and ${k}).`);
      } else {
        seenOptions.set(normOpt, k);
      }
    }

    if (missing.length > 0) {
      defects.push(`Missing option(s): ${missing.join(', ')}.`);
    }

    const ans = String(question.answer || '').trim().toUpperCase();
    if (!keys.includes(ans)) {
      defects.push('Invalid MCQ answer key (must be A, B, C, or D).');
    }
  } else if (qType === 'true_false') {
    const ans = String(question.answer || '').trim().toUpperCase();
    if (ans !== 'TRUE' && ans !== 'FALSE') {
      defects.push('Invalid True/False answer (must be TRUE or FALSE).');
    }
  } else if (qType === 'identification') {
    const ans = String(question.answer || '').trim();
    if (!ans) {
      defects.push('Identification answer is empty.');
    }
  } else if (qType === 'matching') {
    const pairs = Array.isArray(question.pairs) ? question.pairs : [];
    if (pairs.length < 2 || pairs.length > 8) {
      defects.push('Matching question must contain between 2 and 8 pairs.');
    } else {
      const seenLeft = new Set();
      const seenRight = new Set();
      let hasEmptyPair = false;
      let hasDupLeft = false;
      let hasDupRight = false;

      for (const p of pairs) {
        const left = collapseRawLower(p?.left);
        const right = collapseRawLower(p?.right);
        if (!left || !right) {
          hasEmptyPair = true;
          continue;
        }
        if (seenLeft.has(left)) hasDupLeft = true;
        else seenLeft.add(left);
        if (seenRight.has(right)) hasDupRight = true;
        else seenRight.add(right);
      }

      if (hasEmptyPair) defects.push('Matching pairs contain empty left or right text.');
      if (hasDupLeft) defects.push('Duplicate left-side terms detected in matching pairs.');
      if (hasDupRight) defects.push('Duplicate right-side values detected in matching pairs.');
    }
  } else {
    defects.push(`Unsupported question type "${qType}".`);
  }

  // Check duplicate / near-duplicate stem against existingStems (Jaccard >= 0.72)
  if (stem && Array.isArray(existingStems) && existingStems.length > 0) {
    for (let i = 0; i < existingStems.length; i++) {
      const prev = typeof existingStems[i] === 'string'
        ? existingStems[i]
        : (existingStems[i] && typeof existingStems[i].question === 'string' ? existingStems[i].question : '');
      if (!prev) continue;

      const sim = computeStemJaccard(stem, prev);
      if (sim >= 0.72) {
        defects.push(
          sim >= 0.99
            ? 'Duplicate question stem detected.'
            : `Near-duplicate question stem detected (${Math.round(sim * 100)}% overlap).`
        );
        break;
      }
    }
  }

  return defects;
}

function evaluateQuestionWithCorpus(question, corpus, existingStems = []) {
  const defects = checkStructuralHygiene(question, existingStems);
  const quoteScore = scoreQuoteAgainstCorpus(question?.sourceQuote, corpus);
  const answerScore = scoreAnswerAgainstCorpus(question, corpus);
  const stemScore = scoreFragmentGrounding(question?.question, corpus);

  const quotePct = Math.round(quoteScore * 100);
  const answerPct = Math.round(answerScore * 100);

  let rawScore = Math.round((quoteScore * 0.55 + answerScore * 0.35 + stemScore * 0.1) * 100);
  rawScore = Math.max(0, Math.min(100, rawScore));

  let status = 'review';
  let score = rawScore;
  let reason = '';

  if (defects.length > 0) {
    status = 'unverified';
    score = String(question?.question || '').trim() ? Math.min(rawScore, 35) : 0;
    reason = defects[0];
  } else if (quoteScore < 0.4) {
    status = 'unverified';
    score = Math.min(rawScore, 39);
    reason = question?.sourceQuote
      ? `Source quote poorly matches handout (${quotePct}% match).`
      : 'Missing verbatim source quote from handout.';
  } else if (answerScore < 0.35) {
    status = 'unverified';
    score = Math.min(rawScore, 39);
    reason = `Answer is weakly supported by handout text (${answerPct}% grounding).`;
  } else if (quoteScore >= 0.7 && answerScore >= 0.6) {
    status = 'verified';
    score = Math.max(70, Math.min(100, rawScore));
    reason = quoteScore >= 0.95
      ? 'Exact quote and answer verified against handout.'
      : `Quote (${quotePct}%) and answer (${answerPct}%) grounded in handout.`;
  } else {
    status = 'review';
    score = Math.max(40, Math.min(69, rawScore));
    if (quoteScore < 0.7) {
      reason = `Partial quote match (${quotePct}%); review wording against handout.`;
    } else {
      reason = `Quote verified (${quotePct}%), but answer has partial grounding (${answerPct}%); check answer accuracy.`;
    }
  }

  return {
    ...question,
    verification: {
      status,
      score,
      reason
    }
  };
}

function verifySingleQuestion(question, fullCorpusText, existingStems = []) {
  const corpus = buildCorpusFromParsedFiles(fullCorpusText);
  return evaluateQuestionWithCorpus(question, corpus, existingStems);
}

function verifyGeneratedQuestions(questions, parsedFiles) {
  const list = Array.isArray(questions) ? questions : [];
  const corpus = buildCorpusFromParsedFiles(parsedFiles);

  const verifiedQuestions = [];
  const seenStems = [];
  const summary = {
    verified: 0,
    review: 0,
    unverified: 0
  };

  for (const q of list) {
    const verified = evaluateQuestionWithCorpus(q, corpus, seenStems);
    verifiedQuestions.push(verified);
    if (verified && typeof verified.question === 'string' && verified.question.trim()) {
      seenStems.push(verified.question.trim());
    }
    const status = verified?.verification?.status;
    if (status === 'verified') summary.verified += 1;
    else if (status === 'review') summary.review += 1;
    else summary.unverified += 1;
  }

  return {
    questions: verifiedQuestions,
    verificationSummary: summary
  };
}

module.exports = {
  verifyGeneratedQuestions,
  verifySingleQuestion,
  normalizeText,
  tokenizeContentWords,
  computeStemJaccard
};
