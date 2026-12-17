const crypto = require('crypto');
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { createHttpError, callTextJson } = require('../services/aiClient');
const {
  MAX_BATCH_CHARS,
  parseUploadedPdfs,
  buildProportionalBatches,
  detectContentProfile
} = require('../services/pdfParser');
const {
  verifyGeneratedQuestions,
  verifySingleQuestion
} = require('../services/questionVerifier');

const router = express.Router();

const MAX_CONTEXTS = 50;
const TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CACHED_CORPUS_CHARS = 120000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

const ALLOWED_ASSESSMENT_TYPES = ['Exam', 'Quiz', 'Practice'];
const ALLOWED_DIFFICULTIES = ['standard', 'challenging'];
const ALLOWED_QUESTION_TYPES = ['mcq', 'identification', 'matching', 'true_false'];
const VALID_MCQ_LETTERS = ['A', 'B', 'C', 'D'];

// Bounded, user-scoped in-memory context cache for /regenerate-one
const contextCache = new Map();

function pruneExpiredContexts(now = Date.now()) {
  for (const [key, entry] of contextCache.entries()) {
    if (!entry || entry.expiresAt <= now) {
      contextCache.delete(key);
    }
  }
}

const cleanupTimer = setInterval(() => {
  pruneExpiredContexts();
}, CLEANUP_INTERVAL_MS);
if (typeof cleanupTimer.unref === 'function') {
  cleanupTimer.unref();
}

function storePdfContext({ userId, parsedResult, term, assessmentType }) {
  const now = Date.now();
  pruneExpiredContexts(now);

  // Evict oldest entry when cache reaches MAX_CONTEXTS
  while (contextCache.size >= MAX_CONTEXTS) {
    const oldestKey = contextCache.keys().next().value;
    if (oldestKey === undefined) break;
    contextCache.delete(oldestKey);
  }

  const labeledChunks = [];
  const compactFiles = [];
  let accumulatedChars = 0;

  for (const file of parsedResult.usableFiles) {
    const keptPages = [];
    for (const pg of file.pages) {
      const header = `=== SOURCE: ${file.fileName} · p.${pg.pageNumber} ===\n`;
      const chunk = `${header}${pg.text}`;
      if (accumulatedChars + chunk.length > MAX_CACHED_CORPUS_CHARS) {
        const remaining = MAX_CACHED_CORPUS_CHARS - accumulatedChars;
        if (remaining > header.length + 120) {
          const trimmedText = pg.text.slice(0, remaining - header.length).trim();
          keptPages.push({ pageNumber: pg.pageNumber, text: trimmedText });
          labeledChunks.push(`${header}${trimmedText}`);
          accumulatedChars += header.length + trimmedText.length;
        }
        break;
      }
      keptPages.push({ pageNumber: pg.pageNumber, text: pg.text });
      labeledChunks.push(chunk);
      accumulatedChars += chunk.length + 2;
    }
    if (keptPages.length > 0) {
      compactFiles.push({ fileName: file.fileName, pages: keptPages });
    }
    if (accumulatedChars >= MAX_CACHED_CORPUS_CHARS) break;
  }

  const extractedContextId = `ctx-${crypto.randomBytes(12).toString('hex')}`;
  contextCache.set(extractedContextId, {
    userId,
    createdAt: now,
    expiresAt: now + TTL_MS,
    term,
    assessmentType,
    profileDetected: parsedResult.profileDetected,
    fullCorpusText: labeledChunks.join('\n\n'),
    files: compactFiles
  });

  return extractedContextId;
}

function getScopedPdfContext(extractedContextId, userId) {
  if (typeof extractedContextId !== 'string' || !extractedContextId.trim()) {
    return null;
  }
  const key = extractedContextId.trim();
  const entry = contextCache.get(key);
  if (!entry) return null;

  if (entry.expiresAt <= Date.now()) {
    contextCache.delete(key);
    return null;
  }

  // Strictly enforce user scoping so users can ONLY access their own cached PDF context
  if (entry.userId !== userId) {
    return null;
  }

  return entry;
}

function selectPromptSliceFromContext(entry, maxChars = MAX_BATCH_CHARS) {
  if (!entry || !entry.fullCorpusText) return '';
  if (entry.fullCorpusText.length <= maxChars) {
    return entry.fullCorpusText;
  }

  // Build ordered page chunks and rotate starting point so repeated regenerations explore different pages
  const chunks = [];
  for (const file of entry.files || []) {
    for (const pg of file.pages || []) {
      chunks.push(`=== SOURCE: ${file.fileName} · p.${pg.pageNumber} ===\n${pg.text}`);
    }
  }
  if (chunks.length === 0) {
    return entry.fullCorpusText.slice(0, maxChars);
  }

  const startIndex = Math.floor(Math.random() * chunks.length);
  const selected = [];
  let totalLen = 0;

  for (let offset = 0; offset < chunks.length; offset++) {
    const chunk = chunks[(startIndex + offset) % chunks.length];
    if (selected.length > 0 && totalLen + chunk.length + 2 > maxChars) {
      break;
    }
    selected.push(chunk.length > maxChars ? chunk.slice(0, maxChars) : chunk);
    totalLen += chunk.length + 2;
  }

  return selected.join('\n\n').slice(0, maxChars);
}

const EXAM_MCQ_GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    suggestedTitle: { type: 'STRING' },
    suggestedSubject: { type: 'STRING' },
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: ['mcq'] },
          question: { type: 'STRING' },
          options: {
            type: 'OBJECT',
            properties: {
              A: { type: 'STRING' },
              B: { type: 'STRING' },
              C: { type: 'STRING' },
              D: { type: 'STRING' }
            },
            required: ['A', 'B', 'C', 'D']
          },
          answer: { type: 'STRING', enum: ['A', 'B', 'C', 'D'] },
          sourceRef: { type: 'STRING' },
          sourceQuote: { type: 'STRING' }
        },
        required: ['type', 'question', 'options', 'answer', 'sourceRef', 'sourceQuote']
      }
    }
  },
  required: ['questions']
};

const MIXED_GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    suggestedTitle: { type: 'STRING' },
    suggestedSubject: { type: 'STRING' },
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: ['mcq', 'true_false', 'identification', 'matching'] },
          question: { type: 'STRING' },
          options: {
            type: 'OBJECT',
            properties: {
              A: { type: 'STRING' },
              B: { type: 'STRING' },
              C: { type: 'STRING' },
              D: { type: 'STRING' }
            },
            required: ['A', 'B', 'C', 'D']
          },
          answer: { type: 'STRING' },
          explanation: { type: 'STRING' },
          acceptedAnswers: {
            type: 'ARRAY',
            items: { type: 'STRING' }
          },
          pairs: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                left: { type: 'STRING' },
                right: { type: 'STRING' }
              },
              required: ['left', 'right']
            }
          },
          sourceRef: { type: 'STRING' },
          sourceQuote: { type: 'STRING' }
        },
        required: ['type', 'question', 'sourceRef', 'sourceQuote']
      }
    }
  },
  required: ['questions']
};

const SINGLE_QUESTION_GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    question: MIXED_GEMINI_SCHEMA.properties.questions.items
  },
  required: ['question']
};

function parseValidatedAssessmentType(raw, defaultValue = 'Exam') {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw !== 'string') {
    throw createHttpError(`Invalid assessmentType. Allowed values: ${ALLOWED_ASSESSMENT_TYPES.join(', ')}.`, 400);
  }
  const match = ALLOWED_ASSESSMENT_TYPES.find((t) => t.toLowerCase() === raw.trim().toLowerCase());
  if (!match) {
    throw createHttpError(`Invalid assessmentType "${raw}". Allowed values: ${ALLOWED_ASSESSMENT_TYPES.join(', ')}.`, 400);
  }
  return match;
}

function parseValidatedDifficulty(raw, defaultValue = 'standard') {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw !== 'string') {
    throw createHttpError(`Invalid difficulty. Allowed values: ${ALLOWED_DIFFICULTIES.join(', ')}.`, 400);
  }
  const lower = raw.trim().toLowerCase();
  if (!ALLOWED_DIFFICULTIES.includes(lower)) {
    throw createHttpError(`Invalid difficulty "${raw}". Allowed values: ${ALLOWED_DIFFICULTIES.join(', ')}.`, 400);
  }
  return lower;
}

function parseValidatedTerm(raw, defaultValue = 'Prelim') {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw !== 'string') {
    throw createHttpError('Term must be a valid string.', 400);
  }
  const clean = raw.trim().slice(0, 40);
  return clean || defaultValue;
}

function parseValidatedQuestionCount(raw, defaultValue = 20) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 5 || num > 60) {
    throw createHttpError('questionCount must be an integer between 5 and 60.', 400);
  }
  return num;
}

function parseValidatedQuestionTypes(raw, assessmentType) {
  // Real college Exams are strictly Multiple-Choice
  if (assessmentType === 'Exam') {
    return ['mcq'];
  }

  if (raw === undefined || raw === null) {
    return ['mcq'];
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw createHttpError(
      `questionTypes must be a non-empty array of allowed types: ${ALLOWED_QUESTION_TYPES.join(', ')}.`,
      400
    );
  }

  const normalized = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw createHttpError(
        `Invalid questionType entry. Allowed types: ${ALLOWED_QUESTION_TYPES.join(', ')}.`,
        400
      );
    }
    const clean = item.trim().toLowerCase();
    if (!ALLOWED_QUESTION_TYPES.includes(clean)) {
      throw createHttpError(
        `Unsupported questionType "${item}". Allowed types: ${ALLOWED_QUESTION_TYPES.join(', ')}.`,
        400
      );
    }
    if (!normalized.includes(clean)) {
      normalized.push(clean);
    }
  }

  return normalized;
}

function allocateBatchTypeQuotas(batchCount, questionTypes, batchIndex) {
  const counts = {};
  for (const t of questionTypes) counts[t] = 0;

  if (questionTypes.length === 1) {
    counts[questionTypes[0]] = batchCount;
    return counts;
  }

  // When matching is mixed with other types, keep matching tables concise (1-2 per batch) so quizzes stay natural
  const hasMatching = questionTypes.includes('matching');
  const otherTypes = questionTypes.filter((t) => t !== 'matching');

  let remaining = batchCount;
  if (hasMatching && otherTypes.length > 0) {
    const matchCount = batchCount >= 10 ? 2 : 1;
    counts.matching = Math.min(matchCount, Math.max(1, Math.floor(batchCount / 4)));
    remaining -= counts.matching;
  }

  const targetPool = hasMatching && otherTypes.length > 0 ? otherTypes : questionTypes;
  const base = Math.floor(remaining / targetPool.length);
  const extra = remaining % targetPool.length;

  for (let i = 0; i < targetPool.length; i++) {
    // Rotate remainder across batches so overall distribution stays balanced
    const typeKey = targetPool[(i + batchIndex) % targetPool.length];
    counts[typeKey] += base + (i < extra ? 1 : 0);
  }

  return counts;
}

function buildSystemPrompt() {
  return `You are an expert university exam author creating strictly grounded college assessment items directly from uploaded course handouts.

NON-NEGOTIABLE ANTI-HALLUCINATION RULES:
1. Use ONLY facts, definitions, concepts, classes, methods, syntax, and examples explicitly present in the provided handout text. NEVER invent external facts or ask about citations/references/authors/bibliography entries.
2. Every single question MUST include:
   - "sourceRef": exact handout filename and page copied from the "=== SOURCE: ... ===" header (e.g. "01_Handout_1.pdf · p.2").
   - "sourceQuote": an exact verbatim 8 to 25 word excerpt copied word-for-word from the provided handout text that directly proves the correct answer. Do NOT paraphrase the quote.
3. Never repeat or rephrase any previously generated question stem.
4. For MCQ items: all 4 choices (A, B, C, D) must be distinct, concise, and plausible. Wrong choices MUST be real sibling terms, properties, methods, or realistic syntax mutations from the SAME handout — NEVER joke options, outside concepts, "All of the above", or "None of the above". Distribute correct answers evenly across A, B, C, and D.
5. Output STRICT valid JSON only (no markdown code fences, no prose outside the JSON object).`;
}

function buildExamBlueprintInstructions(profileDetected, difficulty) {
  const diffNote = difficulty === 'challenging'
    ? 'DIFFICULTY = CHALLENGING: Emphasize deeper applied scenarios, subtle distinctions between closely related concepts in the handout, edge-case code tracing, and tighter distractors — while staying 100% grounded in the handout.'
    : 'DIFFICULTY = STANDARD: Match an authentic college term exam balancing clear conceptual mastery, accurate terminology, and practical application directly from the handout.';

  if (profileDetected === 'code-heavy') {
    return `REAL COLLEGE EXAM BLUEPRINT (CODE-HEAVY COURSE):
Follow this exact question style mix across the batch:
- ~35% Syntax & method/constructor signature recognition (e.g., "Which of the following syntax/codes..." using real signatures from the handout, with subtle realistic syntax mutations such as wrong return type, missing/swapped parameters, or wrong class/enum member as distractors).
- ~20% Definition -> class, method, property, or parameter (e.g., "Which property/method of the ... class..." or "What does the ... parameter specify?").
- ~15% Short code output tracing or "Which of the following statements is TRUE?" identification grounded in the handout.
- ~15% Applied programming scenario/usage (choosing the right class, method, or mode for a realistic coding task described by the handout).
- ~15% Exclusion ("Which of the following is NOT...") or best-description questions.
${diffNote}`;
  }

  return `REAL COLLEGE EXAM BLUEPRINT (CONCEPTUAL COURSE):
Follow this exact question style mix across the batch:
- ~35% Direct definition -> term (e.g., "This [category] suggests/describes/refers to..." where A-D are sibling terms from the handout).
- ~20% Term -> best description (e.g., "Which of the following best describes [term]?").
- ~15% Exclusion ("Which of the following is NOT..." using 3 true handout items and 1 contradicted/mismatched distractor).
- ~20% Short applied scenario or principle violation (e.g., "A developer modifies... Which principle/concept..." or a 1-2 sentence real-world situation applying a handout concept).
- ~10% TRUE statement identification ("Which of the following statements about [topic] is TRUE?").
${diffNote}`;
}

function buildTypeFormatInstructions(questionTypes, typeQuotas) {
  const lines = [];
  if (typeQuotas) {
    const quotaText = Object.entries(typeQuotas)
      .filter(([, n]) => n > 0)
      .map(([type, n]) => `${n} ${type}`)
      .join(', ');
    lines.push(`EXACT QUESTION TYPE QUOTA FOR THIS BATCH: ${quotaText}.`);
  }

  lines.push('REQUIRED JSON ITEM SCHEMAS BY TYPE:');
  if (questionTypes.includes('mcq')) {
    lines.push(
      `- "mcq": { "type": "mcq", "question": "string", "options": { "A": "string", "B": "string", "C": "string", "D": "string" }, "answer": "A"|"B"|"C"|"D", "sourceRef": "File.pdf · p.1", "sourceQuote": "exact 8-25 word quote from handout" }`
    );
  }
  if (questionTypes.includes('true_false')) {
    lines.push(
      `- "true_false": { "type": "true_false", "question": "Clear declarative statement grounded in handout", "answer": "TRUE"|"FALSE", "explanation": "Brief 1-sentence justification from handout (<=300 chars)", "sourceRef": "File.pdf · p.1", "sourceQuote": "exact 8-25 word quote from handout" } (Balance TRUE and FALSE statements; for FALSE items, mutate one specific fact clearly contradicted by the sourceQuote.)`
    );
  }
  if (questionTypes.includes('identification')) {
    lines.push(
      `- "identification": { "type": "identification", "question": "Clear definition, description, or syntax clue without naming the answer", "answer": "Exact canonical term/class/method from handout", "acceptedAnswers": ["Optional short acronym or exact alternate form from handout"], "sourceRef": "File.pdf · p.1", "sourceQuote": "exact 8-25 word quote from handout" }`
    );
  }
  if (questionTypes.includes('matching')) {
    lines.push(
      `- "matching": { "type": "matching", "question": "Match each [topic] term/method to its correct description.", "pairs": [ { "left": "Distinct term/method 1", "right": "Concise description 1" }, ... (4 to 5 unique pairs from the handout) ], "sourceRef": "File.pdf · p.1", "sourceQuote": "exact 8-25 word quote from handout covering the topic" }`
    );
  }

  return lines.join('\n');
}

function buildBatchUserPrompt({
  batch,
  batchIndex,
  totalBatches,
  term,
  assessmentType,
  profileDetected,
  difficulty,
  questionTypes,
  typeQuotas,
  existingStems
}) {
  const isExam = assessmentType === 'Exam';
  const blueprint = isExam
    ? buildExamBlueprintInstructions(profileDetected, difficulty)
    : `ASSESSMENT MODE: ${assessmentType} (${term}, ${profileDetected} handout, ${difficulty} difficulty).
Write crisp, unambiguous college ${assessmentType.toLowerCase()} items directly testing comprehension, terminology, syntax/usage, and application from the handout.`;

  const formatInstructions = buildTypeFormatInstructions(questionTypes, typeQuotas);

  const avoidBlock = existingStems.length > 0
    ? `\nALREADY GENERATED QUESTIONS — DO NOT DUPLICATE OR REPHRASE THESE:\n${existingStems
        .slice(-45)
        .map((s, idx) => `${idx + 1}. ${s.slice(0, 160)}`)
        .join('\n')}\n`
    : '';

  return `Generate EXACTLY ${batch.count} grounded ${term} ${assessmentType} questions (Batch ${batchIndex + 1} of ${totalBatches}) from the handout excerpt below.

${blueprint}

${formatInstructions}
${avoidBlock}
Return ONLY valid JSON matching:
{
  "suggestedTitle": "Concise exam/quiz title based on handout topic and ${term} ${assessmentType}",
  "suggestedSubject": "Course code or subject name (e.g. IT1814)",
  "questions": [ ... exactly ${batch.count} items ... ]
}

HANDOUT EXCERPT:
${batch.sourceText}`;
}

function buildRegenerateOnePrompt({
  sourceSlice,
  questionType,
  existingStems,
  term,
  assessmentType,
  profileDetected,
  difficulty
}) {
  const blueprint = assessmentType === 'Exam' && questionType === 'mcq'
    ? buildExamBlueprintInstructions(profileDetected, difficulty)
    : `Mode: ${term} ${assessmentType} (${profileDetected} handout, ${difficulty} difficulty).`;

  const formatInstructions = buildTypeFormatInstructions([questionType], { [questionType]: 1 });

  const avoidBlock = existingStems.length > 0
    ? `\nEXISTING QUESTIONS — YOU MUST COVER A DIFFERENT FACT/CONCEPT AND NOT REPEAT ANY OF THESE:\n${existingStems
        .slice(-50)
        .map((s, idx) => `${idx + 1}. ${s.slice(0, 160)}`)
        .join('\n')}\n`
    : '';

  return `Generate EXACTLY 1 fresh, high-quality "${questionType}" question strictly grounded in the handout excerpt below.

${blueprint}

${formatInstructions}
${avoidBlock}
Return ONLY valid JSON matching:
{
  "question": { ... single ${questionType} item with sourceRef and verbatim sourceQuote ... }
}

HANDOUT EXCERPT:
${sourceSlice}`;
}

function stripOptionLetterPrefix(text, letter) {
  const str = String(text ?? '').trim();
  const re = new RegExp(`^${letter}[.)\\s:-]+\\s*`, 'i');
  return str.replace(re, '').trim() || str;
}

function inferQuestionType(item, allowedTypes) {
  const rawType = typeof item?.type === 'string' ? item.type.trim().toLowerCase() : '';
  if (ALLOWED_QUESTION_TYPES.includes(rawType)) {
    return rawType;
  }
  if (Array.isArray(item?.pairs) && item.pairs.length >= 2) return 'matching';
  if (item?.options && typeof item.options === 'object') return 'mcq';
  const upperAns = String(item?.answer ?? '').trim().toUpperCase();
  if (upperAns === 'TRUE' || upperAns === 'FALSE' || typeof item?.answer === 'boolean') {
    return 'true_false';
  }
  if (Array.isArray(allowedTypes) && allowedTypes.length === 1) {
    return allowedTypes[0];
  }
  return 'identification';
}

function resolveMcqAnswerLetter(rawAnswer, options) {
  const cleaned = String(rawAnswer ?? '').trim();
  const upper = cleaned.toUpperCase();
  if (VALID_MCQ_LETTERS.includes(upper)) return upper;

  const prefixMatch = upper.match(/^([ABCD])[\s.):-]?$/);
  if (prefixMatch) return prefixMatch[1];

  // Recover letter if model accidentally placed full option text in answer field
  if (cleaned) {
    const lowerTarget = cleaned.toLowerCase();
    for (const letter of VALID_MCQ_LETTERS) {
      if (String(options[letter] || '').trim().toLowerCase() === lowerTarget) {
        return letter;
      }
    }
  }

  return 'A';
}

function normalizeGeneratedQuestion(rawItem, index, fallbackSourceRef = '', allowedTypes = ALLOWED_QUESTION_TYPES) {
  if (!rawItem || typeof rawItem !== 'object') return null;

  let type = inferQuestionType(rawItem, allowedTypes);
  if (Array.isArray(allowedTypes) && allowedTypes.length === 1 && allowedTypes[0] === 'mcq') {
    type = 'mcq';
  }

  const questionText = typeof rawItem.question === 'string'
    ? rawItem.question.trim()
    : String(rawItem.question ?? '').trim();

  if (!questionText) return null;

  const sourceRef = String(rawItem.sourceRef || fallbackSourceRef || '').trim().slice(0, 160);
  const sourceQuote = String(rawItem.sourceQuote || '')
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim()
    .slice(0, 400);

  const base = {
    number: index + 1,
    type,
    question: questionText,
    sourceRef,
    sourceQuote
  };

  if (type === 'mcq') {
    const rawOpts = rawItem.options && typeof rawItem.options === 'object' ? rawItem.options : {};
    const options = {
      A: stripOptionLetterPrefix(rawOpts.A ?? rawOpts.a ?? '', 'A'),
      B: stripOptionLetterPrefix(rawOpts.B ?? rawOpts.b ?? '', 'B'),
      C: stripOptionLetterPrefix(rawOpts.C ?? rawOpts.c ?? '', 'C'),
      D: stripOptionLetterPrefix(rawOpts.D ?? rawOpts.d ?? '', 'D')
    };
    const answer = resolveMcqAnswerLetter(rawItem.answer, options);
    return {
      ...base,
      options,
      answer
    };
  }

  if (type === 'true_false') {
    let answer = 'TRUE';
    if (typeof rawItem.answer === 'boolean') {
      answer = rawItem.answer ? 'TRUE' : 'FALSE';
    } else {
      const upper = String(rawItem.answer ?? '').trim().toUpperCase();
      if (upper === 'FALSE' || upper === 'F' || upper === 'NO') {
        answer = 'FALSE';
      } else {
        answer = 'TRUE';
      }
    }
    const explanation = String(rawItem.explanation ?? '').trim().slice(0, 500);
    return {
      ...base,
      answer,
      explanation
    };
  }

  if (type === 'identification') {
    const answer = String(rawItem.answer ?? '').trim().slice(0, 300);
    const seenAlt = new Set(answer ? [answer.toLowerCase()] : []);
    const acceptedAnswers = [];
    if (Array.isArray(rawItem.acceptedAnswers)) {
      for (const alt of rawItem.acceptedAnswers) {
        const cleanAlt = String(alt ?? '').trim().slice(0, 300);
        if (!cleanAlt) continue;
        const key = cleanAlt.toLowerCase();
        if (!seenAlt.has(key)) {
          seenAlt.add(key);
          acceptedAnswers.push(cleanAlt);
        }
        if (acceptedAnswers.length >= 10) break;
      }
    }
    return {
      ...base,
      answer,
      acceptedAnswers
    };
  }

  if (type === 'matching') {
    const rawPairs = Array.isArray(rawItem.pairs) ? rawItem.pairs : [];
    const pairs = [];
    const seenLeft = new Set();
    const seenRight = new Set();

    for (const pair of rawPairs) {
      if (!pair || typeof pair !== 'object') continue;
      const left = String(pair.left ?? pair.term ?? '').trim().slice(0, 300);
      const right = String(pair.right ?? pair.definition ?? pair.match ?? '').trim().slice(0, 300);
      if (!left || !right) continue;
      const lKey = left.toLowerCase();
      const rKey = right.toLowerCase();
      if (seenLeft.has(lKey) || seenRight.has(rKey)) continue;
      seenLeft.add(lKey);
      seenRight.add(rKey);
      pairs.push({ left, right });
      if (pairs.length >= 8) break;
    }

    return {
      ...base,
      pairs
    };
  }

  return null;
}

function buildFallbackTitle({ suggestedSubject, suggestedTopic, term, assessmentType }) {
  const parts = [];
  if (suggestedSubject) parts.push(suggestedSubject);
  if (term && term.toLowerCase() !== assessmentType.toLowerCase()) {
    parts.push(term);
  }
  parts.push(assessmentType);
  let title = parts.join(' ');
  if (suggestedTopic && title.length + suggestedTopic.length + 3 <= 180) {
    title = `${title} — ${suggestedTopic}`;
  }
  return title.slice(0, 200) || `${term} ${assessmentType} Reviewer`;
}

// POST /api/generate/from-pdf — Parse uploaded PDFs and generate grounded Exam/Quiz/Practice questions
router.post('/from-pdf', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const term = parseValidatedTerm(body.term, 'Prelim');
    const assessmentType = parseValidatedAssessmentType(body.assessmentType, 'Exam');
    const questionCount = parseValidatedQuestionCount(body.questionCount, 20);
    const difficulty = parseValidatedDifficulty(body.difficulty, 'standard');
    const questionTypes = parseValidatedQuestionTypes(body.questionTypes, assessmentType);
    const userApiKey = typeof body.userApiKey === 'string' ? body.userApiKey.trim() : '';

    // 1. Parse and clean uploaded PDF handouts
    const parsedResult = await parseUploadedPdfs(body.files);

    // 2. Build proportional batches (10-12 questions per AI call)
    const idealBatchSize = questionCount <= 12
      ? questionCount
      : (questionCount <= 24 ? Math.ceil(questionCount / 2) : 10);
    const batches = buildProportionalBatches(parsedResult, questionCount, idealBatchSize);

    if (batches.length === 0) {
      throw createHttpError('No usable text content could be extracted from the uploaded PDF(s).', 400);
    }

    const systemPrompt = buildSystemPrompt();
    const isPureMcq = questionTypes.length === 1 && questionTypes[0] === 'mcq';
    const geminiSchema = isPureMcq ? EXAM_MCQ_GEMINI_SCHEMA : MIXED_GEMINI_SCHEMA;
    const temperature = difficulty === 'challenging' ? 0.3 : 0.25;

    const collectedQuestions = [];
    const generatedStems = [];
    let aiSuggestedTitle = '';
    let aiSuggestedSubject = '';

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const typeQuotas = allocateBatchTypeQuotas(batch.count, questionTypes, i);
      const userPrompt = buildBatchUserPrompt({
        batch,
        batchIndex: i,
        totalBatches: batches.length,
        term,
        assessmentType,
        profileDetected: parsedResult.profileDetected,
        difficulty,
        questionTypes,
        typeQuotas,
        existingStems: generatedStems
      });

      const batchOutput = await callTextJson({
        userApiKey,
        prompt: userPrompt,
        systemPrompt,
        temperature,
        geminiSchema
      });

      if (!aiSuggestedTitle && typeof batchOutput?.suggestedTitle === 'string' && batchOutput.suggestedTitle.trim()) {
        aiSuggestedTitle = batchOutput.suggestedTitle.trim().slice(0, 200);
      }
      if (!aiSuggestedSubject && typeof batchOutput?.suggestedSubject === 'string' && batchOutput.suggestedSubject.trim()) {
        aiSuggestedSubject = batchOutput.suggestedSubject.trim().slice(0, 120);
      }

      const fallbackRef = batch.sourceFiles[0] ? `${batch.sourceFiles[0]} · p.1` : '';
      const rawBatchQuestions = Array.isArray(batchOutput?.questions) ? batchOutput.questions : [];

      for (const rawItem of rawBatchQuestions) {
        const normalized = normalizeGeneratedQuestion(
          rawItem,
          collectedQuestions.length,
          fallbackRef,
          questionTypes
        );
        if (!normalized) continue;
        collectedQuestions.push(normalized);
        generatedStems.push(normalized.question);
      }
    }

    if (collectedQuestions.length === 0) {
      throw createHttpError('AI did not return any valid questions from the uploaded handouts. Please try again.', 502);
    }

    // Cap to requested questionCount and renumber sequentially
    const finalQuestions = collectedQuestions.slice(0, questionCount).map((q, idx) => ({
      ...q,
      number: idx + 1
    }));

    // 3. Deterministic anti-hallucination grounding verification
    const { questions: verifiedQuestions, verificationSummary } = verifyGeneratedQuestions(
      finalQuestions,
      parsedResult
    );

    // 4. Cache sanitized PDF corpus scoped to req.currentUser.id for /regenerate-one
    const extractedContextId = storePdfContext({
      userId: req.currentUser.id,
      parsedResult,
      term,
      assessmentType
    });

    const suggestedSubject = aiSuggestedSubject || parsedResult.suggestedSubject || 'General';
    const suggestedTitle =
      aiSuggestedTitle ||
      buildFallbackTitle({
        suggestedSubject: suggestedSubject === 'General' ? '' : suggestedSubject,
        suggestedTopic: parsedResult.suggestedTopic,
        term,
        assessmentType
      });

    const warnings = [...parsedResult.warnings];
    if (verifiedQuestions.length < questionCount) {
      warnings.push(
        `Generated ${verifiedQuestions.length} of ${questionCount} requested questions based on available handout material.`
      );
    }
    if (verificationSummary.unverified > 0) {
      warnings.push(
        `${verificationSummary.unverified} question${verificationSummary.unverified === 1 ? '' : 's'} flagged as unverified — review or regenerate highlighted items before saving.`
      );
    }

    res.json({
      suggestedTitle,
      suggestedSubject,
      profileDetected: parsedResult.profileDetected,
      sourceSummary: parsedResult.sourceSummary,
      warnings,
      verificationSummary,
      extractedContextId,
      questions: verifiedQuestions
    });
  } catch (err) {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error('PDF Generation Error:', err);
    res.status(status).json({ error: err.message || 'Failed to generate questions from PDF.' });
  }
});

// POST /api/generate/regenerate-one — Regenerate 1 fresh grounded question from cached context or fallback sourceText
router.post('/regenerate-one', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const term = parseValidatedTerm(body.term, 'Prelim');
    const assessmentType = parseValidatedAssessmentType(body.assessmentType, 'Exam');
    const difficulty = parseValidatedDifficulty(body.difficulty, 'standard');
    const userApiKey = typeof body.userApiKey === 'string' ? body.userApiKey.trim() : '';

    const rawType = typeof body.questionType === 'string' && body.questionType.trim()
      ? body.questionType.trim().toLowerCase()
      : 'mcq';
    if (!ALLOWED_QUESTION_TYPES.includes(rawType)) {
      throw createHttpError(
        `Unsupported questionType "${body.questionType}". Allowed types: ${ALLOWED_QUESTION_TYPES.join(', ')}.`,
        400
      );
    }
    const questionType = rawType;

    const existingStems = Array.isArray(body.existingStems)
      ? body.existingStems
          .map((s) => (typeof s === 'string' ? s.trim().slice(0, 400) : ''))
          .filter(Boolean)
          .slice(0, 100)
      : [];

    // Resolve handout text from user-scoped cache first, else fallback sourceText
    let fullCorpusText = '';
    let promptSourceSlice = '';
    let profileDetected = 'conceptual';
    let fallbackSourceRef = '';

    const cached = getScopedPdfContext(body.extractedContextId, req.currentUser.id);
    if (cached) {
      fullCorpusText = cached.fullCorpusText;
      promptSourceSlice = selectPromptSliceFromContext(cached, MAX_BATCH_CHARS);
      profileDetected = cached.profileDetected || 'conceptual';
      if (cached.files && cached.files[0]) {
        fallbackSourceRef = `${cached.files[0].fileName} · p.1`;
      }
    } else if (typeof body.sourceText === 'string' && body.sourceText.trim().length >= 60) {
      fullCorpusText = body.sourceText.trim().slice(0, MAX_CACHED_CORPUS_CHARS);
      promptSourceSlice = fullCorpusText.slice(0, MAX_BATCH_CHARS);
      profileDetected = detectContentProfile(fullCorpusText);
    } else {
      throw createHttpError(
        'PDF handout context has expired or is unavailable. Please re-upload your PDF handouts or provide sourceText.',
        400
      );
    }

    const systemPrompt = buildSystemPrompt();
    const userPrompt = buildRegenerateOnePrompt({
      sourceSlice: promptSourceSlice,
      questionType,
      existingStems,
      term,
      assessmentType,
      profileDetected,
      difficulty
    });

    const aiOutput = await callTextJson({
      userApiKey,
      prompt: userPrompt,
      systemPrompt,
      temperature: 0.4,
      geminiSchema: SINGLE_QUESTION_GEMINI_SCHEMA
    });

    // Extract single question defensively from { question }, { questions: [q] }, or top-level object
    let rawQuestion = null;
    if (aiOutput && aiOutput.question && typeof aiOutput.question === 'object') {
      rawQuestion = aiOutput.question;
    } else if (Array.isArray(aiOutput?.questions) && aiOutput.questions.length > 0) {
      rawQuestion = aiOutput.questions[0];
    } else if (aiOutput && typeof aiOutput.question === 'string') {
      rawQuestion = aiOutput;
    }

    const normalized = normalizeGeneratedQuestion(rawQuestion, 0, fallbackSourceRef, [questionType]);
    if (!normalized) {
      throw createHttpError('AI did not return a valid regenerated question. Please try again.', 502);
    }

    const verifiedQuestion = verifySingleQuestion(normalized, fullCorpusText, existingStems);
    res.json({ question: verifiedQuestion });
  } catch (err) {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error('Question Regeneration Error:', err);
    res.status(status).json({ error: err.message || 'Failed to regenerate question.' });
  }
});

module.exports = router;
