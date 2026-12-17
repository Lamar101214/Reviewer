const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { createHttpError, callVisionJson } = require('../services/aiClient');

const router = express.Router();

const MAX_IMAGES = 20;
const GROQ_BATCH_SIZE = 3;
const VALID_IMAGE_MIME_RE = /^image\/[a-z0-9.+-]+$/i;
const VALID_ANSWERS = ['A', 'B', 'C', 'D'];
const VALID_CONFIDENCES = ['marked', 'inferred'];

const VERBATIM_PROMPT = `CRITICAL VERBATIM REQUIREMENT: Do NOT paraphrase, simplify, rephrase, rewrite, or alter a single word of the questions, options, or answers from the images. Copy the questions, choices, and correct answers 100% exactly and verbatim. Use the exact ordering of questions from the images.

Extract all multiple-choice questions across the provided exam page images in exact numerical order.
For each question:
- Extract the exact question number.
- Extract the exact verbatim question text (do not change capitalization, punctuation, spelling, or wording).
- Extract the exact verbatim choices A, B, C, and D (without including the "A.", "B.", "C.", "D." prefix inside the choice string).
- Identify the correct answer letter ("A", "B", "C", or "D") based on any circled, highlighted, checked, underlined, or handwritten letter on the page (or determine the exact standard key if unmarked).
- Set "answerConfidence" to "marked" ONLY if a circle, check mark, underline, highlight, or handwritten answer letter is visibly marked on the exam photo for that question; otherwise set "answerConfidence" to "inferred" when the photo is unmarked.`;

const OPENAI_SCHEMA_PROMPT = `${VERBATIM_PROMPT}

Return ONLY valid JSON matching this exact structure (no markdown code fences):
{
  "suggestedTitle": "string",
  "suggestedSubject": "string",
  "questions": [
    {
      "number": 1,
      "question": "string",
      "options": { "A": "string", "B": "string", "C": "string", "D": "string" },
      "answer": "A",
      "answerConfidence": "marked"
    }
  ]
}`;

const JSON_SCHEMA = {
  type: 'OBJECT',
  properties: {
    suggestedTitle: { type: 'STRING' },
    suggestedSubject: { type: 'STRING' },
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          number: { type: 'INTEGER' },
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
          answerConfidence: { type: 'STRING', enum: ['marked', 'inferred'] }
        },
        required: ['number', 'question', 'options', 'answer']
      }
    }
  },
  required: ['questions']
};

function validateImages(images) {
  if (!Array.isArray(images) || images.length === 0) {
    throw createHttpError('Please paste or upload at least one exam image.', 400);
  }
  if (images.length > MAX_IMAGES) {
    throw createHttpError(`A maximum of ${MAX_IMAGES} images is allowed per extraction.`, 400);
  }

  return images.map((img, index) => {
    if (!img || typeof img !== 'object') {
      throw createHttpError(`Image #${index + 1} must be a valid object.`, 400);
    }

    const base64 = typeof img.base64 === 'string' ? img.base64.trim() : '';
    if (!base64) {
      throw createHttpError(`Image #${index + 1} is missing valid base64 data.`, 400);
    }

    let mimeType = 'image/jpeg';
    if (img.mimeType !== undefined && img.mimeType !== null && img.mimeType !== '') {
      if (typeof img.mimeType !== 'string') {
        throw createHttpError(`Image #${index + 1} has an invalid mimeType.`, 400);
      }
      const trimmedMime = img.mimeType.trim().toLowerCase();
      if (trimmedMime) {
        if (!VALID_IMAGE_MIME_RE.test(trimmedMime)) {
          throw createHttpError(
            `Image #${index + 1} has an unsupported mimeType "${img.mimeType}". Only image/* MIME types are allowed.`,
            400
          );
        }
        mimeType = trimmedMime;
      }
    }

    return { base64, mimeType };
  });
}

function normalizeAnswer(rawAnswer) {
  const cleaned = String(rawAnswer ?? '').trim().toUpperCase();
  if (VALID_ANSWERS.includes(cleaned)) {
    return cleaned;
  }
  const match = cleaned.match(/^([ABCD])[\s.):-]?$/);
  return match ? match[1] : 'A';
}

function normalizeAnswerConfidence(rawConfidence) {
  const cleaned = typeof rawConfidence === 'string' ? rawConfidence.trim().toLowerCase() : '';
  if (VALID_CONFIDENCES.includes(cleaned)) {
    return cleaned;
  }
  return 'inferred';
}

function normalizeExtractionResult(raw) {
  const suggestedTitle = typeof raw?.suggestedTitle === 'string' ? raw.suggestedTitle.trim() : '';
  const suggestedSubject = typeof raw?.suggestedSubject === 'string' ? raw.suggestedSubject.trim() : '';
  const rawQuestions = Array.isArray(raw?.questions) ? raw.questions : [];

  const questions = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const item = rawQuestions[i];
    if (!item || typeof item !== 'object') {
      continue;
    }

    const parsedNumber = Number(item.number);
    const number = Number.isFinite(parsedNumber) && parsedNumber > 0 ? Math.floor(parsedNumber) : questions.length + 1;
    const question = typeof item.question === 'string' ? item.question.trim() : String(item.question ?? '').trim();

    const rawOptions = item.options && typeof item.options === 'object' ? item.options : {};
    const options = {
      A: rawOptions.A != null ? String(rawOptions.A).trim() : (rawOptions.a != null ? String(rawOptions.a).trim() : ''),
      B: rawOptions.B != null ? String(rawOptions.B).trim() : (rawOptions.b != null ? String(rawOptions.b).trim() : ''),
      C: rawOptions.C != null ? String(rawOptions.C).trim() : (rawOptions.c != null ? String(rawOptions.c).trim() : ''),
      D: rawOptions.D != null ? String(rawOptions.D).trim() : (rawOptions.d != null ? String(rawOptions.d).trim() : '')
    };

    const answer = normalizeAnswer(item.answer);
    const answerConfidence = normalizeAnswerConfidence(item.answerConfidence);

    questions.push({
      number,
      question,
      options,
      answer,
      answerConfidence
    });
  }

  return {
    suggestedTitle,
    suggestedSubject,
    questions
  };
}

router.post('/', requireAuth, async (req, res) => {
  try {
    const { images, userApiKey } = req.body || {};
    const validatedImages = validateImages(images);

    const parsed = await callVisionJson({
      userApiKey,
      prompt: VERBATIM_PROMPT,
      openAiPrompt: OPENAI_SCHEMA_PROMPT,
      images: validatedImages,
      geminiSchema: JSON_SCHEMA,
      groqBatchSize: GROQ_BATCH_SIZE,
      temperature: 0.0
    });

    res.json(normalizeExtractionResult(parsed));
  } catch (err) {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error('AI Extraction Error:', err);
    res.status(status).json({ error: err.message || 'Server AI extraction failed.' });
  }
});

module.exports = router;
