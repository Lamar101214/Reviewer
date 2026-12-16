const express = require('express');
const config = require('../config/env');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const MAX_IMAGES = 20;
const GROQ_BATCH_SIZE = 3;
const VALID_IMAGE_MIME_RE = /^image\/[a-z0-9.+-]+$/i;
const VALID_ANSWERS = ['A', 'B', 'C', 'D'];

const VERBATIM_PROMPT = `CRITICAL VERBATIM REQUIREMENT: Do NOT paraphrase, simplify, rephrase, rewrite, or alter a single word of the questions, options, or answers from the images. Copy the questions, choices, and correct answers 100% exactly and verbatim. Use the exact ordering of questions from the images.

Extract all multiple-choice questions across the provided exam page images in exact numerical order.
For each question:
- Extract the exact question number.
- Extract the exact verbatim question text (do not change capitalization, punctuation, spelling, or wording).
- Extract the exact verbatim choices A, B, C, and D (without including the "A.", "B.", "C.", "D." prefix inside the choice string).
- Identify the correct answer letter ("A", "B", "C", or "D") based on any circled, highlighted, checked, or marked letter on the page (or determine the exact standard key if unmarked).`;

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
          answer: { type: 'STRING', enum: ['A', 'B', 'C', 'D'] }
        },
        required: ['number', 'question', 'options', 'answer']
      }
    }
  },
  required: ['questions']
};

function createHttpError(message, status = 500) {
  const err = new Error(message);
  err.status = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
  return err;
}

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

function resolveProviderChain(userApiKey) {
  const cleanUserKey = typeof userApiKey === 'string' ? userApiKey.trim() : '';

  // 1. Auto-detect provider if user pasted a key in the frontend UI
  if (cleanUserKey) {
    if (cleanUserKey.startsWith('gsk_')) {
      return [{ provider: 'groq', apiKey: cleanUserKey }];
    }
    if (cleanUserKey.startsWith('sk-or-')) {
      return [{ provider: 'openrouter', apiKey: cleanUserKey }];
    }
    if (cleanUserKey.startsWith('sk-')) {
      return [{ provider: 'openai', apiKey: cleanUserKey }];
    }
    return [{ provider: 'gemini', apiKey: cleanUserKey }];
  }

  // 2. Build ordered, deduplicated fallback list of all configured server providers
  const serverKeys = {
    groq: config.SERVER_GROQ_API_KEY,
    gemini: config.SERVER_GEMINI_API_KEY,
    openrouter: config.SERVER_OPENROUTER_API_KEY,
    openai: config.SERVER_OPENAI_API_KEY
  };

  const defaultOrder = ['groq', 'gemini', 'openrouter', 'openai'];
  const preferred = (config.AI_PROVIDER || 'auto').trim().toLowerCase();
  const orderedProviders = [];

  if (preferred && preferred !== 'auto' && Object.prototype.hasOwnProperty.call(serverKeys, preferred)) {
    orderedProviders.push(preferred);
  }
  for (const provider of defaultOrder) {
    if (!orderedProviders.includes(provider)) {
      orderedProviders.push(provider);
    }
  }

  return orderedProviders
    .filter((provider) => Boolean(serverKeys[provider]))
    .map((provider) => ({ provider, apiKey: serverKeys[provider] }));
}

async function readProviderResponse(response, providerLabel) {
  const rawBody = await response.text();
  let data = null;

  if (rawBody) {
    try {
      data = JSON.parse(rawBody);
    } catch (_) {
      data = null;
    }
  }

  if (!response.ok) {
    const apiMessage =
      (typeof data?.error?.message === 'string' && data.error.message.trim()) ||
      (typeof data?.error === 'string' && data.error.trim()) ||
      (typeof data?.message === 'string' && data.message.trim()) ||
      '';
    const status = response.status >= 400 && response.status < 600 ? response.status : 502;
    throw createHttpError(
      apiMessage || `${providerLabel} AI extraction request failed (HTTP ${response.status}).`,
      status
    );
  }

  if (!data || typeof data !== 'object') {
    throw createHttpError(`${providerLabel} returned an unexpected non-JSON response.`, 502);
  }

  return data;
}

function extractJsonFromModelText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw createHttpError('AI provider returned an empty response.', 502);
  }

  // Strip <think>...</think> reasoning blocks (e.g. Qwen reasoning models)
  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // Strip wrapping markdown code fences (```json ... ``` or ``` ... ```)
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  // 1. Direct JSON.parse attempt
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch (_) {
    // Fall through to outermost object extraction
  }

  // 2. Fallback: extract outermost JSON object { ... }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = cleaned.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch (_) {
      // Fall through to 502 error
    }
  }

  throw createHttpError('AI provider returned invalid JSON output.', 502);
}

function normalizeAnswer(rawAnswer) {
  const cleaned = String(rawAnswer ?? '').trim().toUpperCase();
  if (VALID_ANSWERS.includes(cleaned)) {
    return cleaned;
  }
  const match = cleaned.match(/^([ABCD])[\s.):-]?$/);
  return match ? match[1] : 'A';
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

    questions.push({
      number,
      question,
      options,
      answer
    });
  }

  return {
    suggestedTitle,
    suggestedSubject,
    questions
  };
}

async function callGemini(apiKey, images) {
  const parts = [{ text: VERBATIM_PROMPT }];
  for (const img of images) {
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64
      }
    });
  }

  const geminiModel = config.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.0,
        responseMimeType: 'application/json',
        responseSchema: JSON_SCHEMA
      }
    })
  });

  const data = await readProviderResponse(response, 'Gemini');
  const candidateParts = data?.candidates?.[0]?.content?.parts;
  const rawText = Array.isArray(candidateParts)
    ? candidateParts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
    : '';

  return extractJsonFromModelText(rawText);
}

async function callOpenAICompatibleRequest(provider, apiKey, images) {
  let endpoint = 'https://api.openai.com/v1/chat/completions';
  let model = 'gpt-4o-mini';

  if (provider === 'groq') {
    endpoint = 'https://api.groq.com/openai/v1/chat/completions';
    model = config.GROQ_MODEL || 'qwen/qwen3.8-27b';
  } else if (provider === 'openrouter') {
    endpoint = 'https://openrouter.ai/api/v1/chat/completions';
    model = config.AI_MODEL || 'openrouter/auto';
  }

  const schemaInstruction = `${VERBATIM_PROMPT}

Return ONLY valid JSON matching this exact structure (no markdown code fences):
{
  "suggestedTitle": "string",
  "suggestedSubject": "string",
  "questions": [
    {
      "number": 1,
      "question": "string",
      "options": { "A": "string", "B": "string", "C": "string", "D": "string" },
      "answer": "A"
    }
  ]
}`;

  const content = [{ type: 'text', text: schemaInstruction }];
  for (const img of images) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
    });
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  };
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = `http://localhost:${config.PORT}`;
    headers['X-Title'] = 'Syntax Error sa 3B';
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content }]
    })
  });

  const data = await readProviderResponse(response, provider);
  const messageContent = data?.choices?.[0]?.message?.content;
  const rawText = Array.isArray(messageContent)
    ? messageContent.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
    : (typeof messageContent === 'string' ? messageContent : '');

  return extractJsonFromModelText(rawText);
}

async function callOpenAICompatible(provider, apiKey, images) {
  if (provider === 'groq' && images.length > GROQ_BATCH_SIZE) {
    const merged = {
      suggestedTitle: '',
      suggestedSubject: '',
      questions: []
    };

    for (let i = 0; i < images.length; i += GROQ_BATCH_SIZE) {
      const batch = images.slice(i, i + GROQ_BATCH_SIZE);
      const batchResult = await callOpenAICompatibleRequest('groq', apiKey, batch);

      if (!merged.suggestedTitle && typeof batchResult?.suggestedTitle === 'string' && batchResult.suggestedTitle.trim()) {
        merged.suggestedTitle = batchResult.suggestedTitle.trim();
      }
      if (!merged.suggestedSubject && typeof batchResult?.suggestedSubject === 'string' && batchResult.suggestedSubject.trim()) {
        merged.suggestedSubject = batchResult.suggestedSubject.trim();
      }
      if (Array.isArray(batchResult?.questions)) {
        merged.questions.push(...batchResult.questions);
      }
    }

    return merged;
  }

  return callOpenAICompatibleRequest(provider, apiKey, images);
}

async function executeProvider(provider, apiKey, images) {
  if (provider === 'gemini') {
    return callGemini(apiKey, images);
  }
  return callOpenAICompatible(provider, apiKey, images);
}

router.post('/', requireAuth, async (req, res) => {
  try {
    const { images, userApiKey } = req.body || {};
    const validatedImages = validateImages(images);
    const providerChain = resolveProviderChain(userApiKey);

    if (providerChain.length === 0) {
      return res.status(400).json({
        error: 'No AI API Key configured. Enter an API Key below or set GROQ_API_KEY / GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY on the server.'
      });
    }

    let parsed = null;
    let lastErr = null;

    for (let i = 0; i < providerChain.length; i++) {
      const { provider, apiKey } = providerChain[i];
      try {
        parsed = await executeProvider(provider, apiKey, validatedImages);
        break;
      } catch (err) {
        lastErr = err;
        const next = providerChain[i + 1];
        if (next) {
          console.warn(`${provider} failed (${err.message}); falling back to ${next.provider}.`);
        }
      }
    }

    if (!parsed) {
      throw lastErr || createHttpError('Server AI extraction failed.', 500);
    }

    res.json(normalizeExtractionResult(parsed));
  } catch (err) {
    console.error('AI Extraction Error:', err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    res.status(status).json({ error: err.message || 'Server AI extraction failed.' });
  }
});

module.exports = router;
