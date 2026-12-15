const express = require('express');
const config = require('../config/env');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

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

function resolveProvider(userApiKey) {
  const cleanUserKey = (userApiKey || '').trim();

  // 1. Auto-detect provider if user pasted a key in the frontend UI
  if (cleanUserKey) {
    if (cleanUserKey.startsWith('gsk_')) {
      return { provider: 'groq', apiKey: cleanUserKey };
    }
    if (cleanUserKey.startsWith('sk-or-')) {
      return { provider: 'openrouter', apiKey: cleanUserKey };
    }
    if (cleanUserKey.startsWith('sk-')) {
      return { provider: 'openai', apiKey: cleanUserKey };
    }
    return { provider: 'gemini', apiKey: cleanUserKey };
  }

  // 2. Explicit AI_PROVIDER preference from environment
  const preferred = config.AI_PROVIDER;
  if (preferred === 'groq' && config.SERVER_GROQ_API_KEY) {
    return { provider: 'groq', apiKey: config.SERVER_GROQ_API_KEY };
  }
  if (preferred === 'gemini' && config.SERVER_GEMINI_API_KEY) {
    return { provider: 'gemini', apiKey: config.SERVER_GEMINI_API_KEY };
  }
  if (preferred === 'openrouter' && config.SERVER_OPENROUTER_API_KEY) {
    return { provider: 'openrouter', apiKey: config.SERVER_OPENROUTER_API_KEY };
  }
  if (preferred === 'openai' && config.SERVER_OPENAI_API_KEY) {
    return { provider: 'openai', apiKey: config.SERVER_OPENAI_API_KEY };
  }

  // 3. Auto-fallback across configured server keys
  if (config.SERVER_GROQ_API_KEY) {
    return { provider: 'groq', apiKey: config.SERVER_GROQ_API_KEY };
  }
  if (config.SERVER_GEMINI_API_KEY) {
    return { provider: 'gemini', apiKey: config.SERVER_GEMINI_API_KEY };
  }
  if (config.SERVER_OPENROUTER_API_KEY) {
    return { provider: 'openrouter', apiKey: config.SERVER_OPENROUTER_API_KEY };
  }
  if (config.SERVER_OPENAI_API_KEY) {
    return { provider: 'openai', apiKey: config.SERVER_OPENAI_API_KEY };
  }

  return { provider: null, apiKey: '' };
}

async function callGemini(apiKey, images) {
  const parts = [{ text: VERBATIM_PROMPT }];
  for (const img of images) {
    parts.push({
      inlineData: {
        mimeType: img.mimeType || 'image/jpeg',
        data: img.base64
      }
    });
  }

  const geminiModel = config.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.0,
        responseMimeType: 'application/json',
        responseSchema: JSON_SCHEMA
      }
    })
  });

  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data?.error?.message || 'Gemini AI extraction request failed.');
    err.status = response.status;
    throw err;
  }

  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  return JSON.parse(rawText);
}

async function callOpenAICompatible(provider, apiKey, images) {
  let endpoint = 'https://api.openai.com/v1/chat/completions';
  let model = 'gpt-4o-mini';

  if (provider === 'groq') {
    if (images.length > 3) {
      const err = new Error('Groq vision supports a maximum of 3 images per extraction. Please upload 1–3 images at a time.');
      err.status = 400;
      throw err;
    }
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
    const mime = img.mimeType || 'image/jpeg';
    content.push({
      type: 'image_url',
      image_url: { url: `data:${mime};base64,${img.base64}` }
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

  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data?.error?.message || `${provider} AI extraction request failed.`);
    err.status = response.status;
    throw err;
  }

  const rawText = data?.choices?.[0]?.message?.content || '{}';
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(cleaned);
}

router.post('/', requireAuth, async (req, res) => {
  try {
    const { images, userApiKey } = req.body || {};
    const { provider, apiKey } = resolveProvider(userApiKey);

    if (!apiKey) {
      return res.status(400).json({
        error: 'No AI API Key configured. Enter an API Key below or set GROQ_API_KEY / GEMINI_API_KEY / OPENROUTER_API_KEY on the server.'
      });
    }
    if (!Array.isArray(images) || images.length === 0) {
      return res.status(400).json({ error: 'Please paste or upload at least one exam image.' });
    }

    let parsed;
    try {
      parsed =
        provider === 'gemini'
          ? await callGemini(apiKey, images)
          : await callOpenAICompatible(provider, apiKey, images);
    } catch (primaryErr) {
      if (!userApiKey && provider !== 'openrouter' && config.SERVER_OPENROUTER_API_KEY) {
        console.warn(`${provider} failed, falling back to OpenRouter:`, primaryErr.message);
        parsed = await callOpenAICompatible('openrouter', config.SERVER_OPENROUTER_API_KEY, images);
      } else {
        throw primaryErr;
      }
    }

    res.json(parsed);
  } catch (err) {
    console.error('AI Extraction Error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server AI extraction failed.' });
  }
});

module.exports = router;