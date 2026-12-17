const config = require('../config/env');

const DEFAULT_GROQ_BATCH_SIZE = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 120000;
const NO_KEY_ERROR_MESSAGE =
  'No AI API Key configured. Enter an API Key below or set GROQ_API_KEY / GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY on the server.';

function createHttpError(message, status = 500) {
  const err = new Error(message);
  err.status = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
  return err;
}

function formatProviderLabel(providerName) {
  const raw = typeof providerName === 'string' ? providerName.trim() : '';
  if (!raw) return 'AI provider';
  const map = {
    gemini: 'Gemini',
    groq: 'Groq',
    openrouter: 'OpenRouter',
    openai: 'OpenAI'
  };
  return map[raw.toLowerCase()] || raw;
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

async function readProviderResponse(response, providerName) {
  const providerLabel = formatProviderLabel(providerName);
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
      apiMessage || `${providerLabel} AI request failed (HTTP ${response.status}).`,
      status
    );
  }

  if (!data || typeof data !== 'object') {
    throw createHttpError(`${providerLabel} returned an unexpected non-JSON response.`, 502);
  }

  return data;
}

function extractJsonFromModelText(rawText, providerName) {
  const providerLabel = formatProviderLabel(providerName);
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw createHttpError(`${providerLabel} returned an empty response.`, 502);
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
    // Fall through to fenced / outermost object extraction
  }

  // 2. Fallback: look for a fenced JSON code block inside surrounding prose
  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]) {
    try {
      const parsed = JSON.parse(fencedMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch (_) {
      // Fall through to outermost brace slice
    }
  }

  // 3. Fallback: extract outermost JSON object { ... }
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

  throw createHttpError(`${providerLabel} returned invalid JSON output.`, 502);
}

async function fetchWithTimeout(url, options, providerName, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const providerLabel = formatProviderLabel(providerName);
  const fetchOptions = { ...options };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && timeoutMs > 0) {
    fetchOptions.signal = AbortSignal.timeout(timeoutMs);
  }

  try {
    return await fetch(url, fetchOptions);
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw createHttpError(`${providerLabel} AI request timed out.`, 504);
    }
    throw createHttpError(
      `${providerLabel} AI network request failed: ${err && err.message ? err.message : 'Network error'}`,
      502
    );
  }
}

function getOpenAICompatibleConfig(provider) {
  if (provider === 'groq') {
    return {
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      model: config.GROQ_MODEL || 'qwen/qwen3.8-27b'
    };
  }
  if (provider === 'openrouter') {
    return {
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      model: config.AI_MODEL || 'openrouter/auto'
    };
  }
  return {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini'
  };
}

function buildOpenAICompatibleHeaders(provider, apiKey) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  };
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = `http://localhost:${config.PORT}`;
    headers['X-Title'] = 'Syntax Error';
  }
  return headers;
}

function readGeminiRawText(data) {
  const candidateParts = data?.candidates?.[0]?.content?.parts;
  return Array.isArray(candidateParts)
    ? candidateParts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
    : '';
}

function readOpenAIRawText(data) {
  const messageContent = data?.choices?.[0]?.message?.content;
  return Array.isArray(messageContent)
    ? messageContent.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
    : (typeof messageContent === 'string' ? messageContent : '');
}

async function runWithProviderFallback(userApiKey, executor) {
  const providerChain = resolveProviderChain(userApiKey);
  if (providerChain.length === 0) {
    throw createHttpError(NO_KEY_ERROR_MESSAGE, 400);
  }

  let lastErr = null;
  for (let i = 0; i < providerChain.length; i++) {
    const { provider, apiKey } = providerChain[i];
    try {
      return await executor(provider, apiKey);
    } catch (err) {
      lastErr = err;
      const next = providerChain[i + 1];
      if (next) {
        console.warn(`${provider} failed (${err.message}); falling back to ${next.provider}.`);
      }
    }
  }

  throw lastErr || createHttpError('All configured AI providers failed.', 502);
}

async function callGeminiText(apiKey, { prompt, systemPrompt, temperature, geminiSchema }) {
  const geminiModel = config.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;

  const generationConfig = {
    temperature,
    responseMimeType: 'application/json'
  };
  if (geminiSchema && typeof geminiSchema === 'object') {
    generationConfig.responseSchema = geminiSchema;
  }

  const body = {
    contents: [{ role: 'user', parts: [{ text: String(prompt || '') }] }],
    generationConfig
  };

  if (typeof systemPrompt === 'string' && systemPrompt.trim()) {
    body.systemInstruction = {
      parts: [{ text: systemPrompt.trim() }]
    };
  }

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body)
    },
    'gemini'
  );

  const data = await readProviderResponse(response, 'Gemini');
  return extractJsonFromModelText(readGeminiRawText(data), 'Gemini');
}

async function callOpenAICompatibleText(provider, apiKey, { prompt, systemPrompt, temperature }) {
  const { endpoint, model } = getOpenAICompatibleConfig(provider);
  const headers = buildOpenAICompatibleHeaders(provider, apiKey);

  const userText = String(prompt || '');
  let sysText = typeof systemPrompt === 'string' ? systemPrompt.trim() : '';
  if (!/json/i.test(sysText) && !/json/i.test(userText)) {
    sysText = sysText ? `${sysText}\nReturn valid JSON only.` : 'Return valid JSON only.';
  }

  const messages = [];
  if (sysText) {
    messages.push({ role: 'system', content: sysText });
  }
  messages.push({ role: 'user', content: userText });

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature,
        response_format: { type: 'json_object' },
        messages
      })
    },
    provider
  );

  const data = await readProviderResponse(response, provider);
  return extractJsonFromModelText(readOpenAIRawText(data), provider);
}

async function callTextJson({
  userApiKey,
  prompt,
  systemPrompt = '',
  temperature = 0.25,
  geminiSchema = null
} = {}) {
  const safeTemp = typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.25;

  return runWithProviderFallback(userApiKey, async (provider, apiKey) => {
    if (provider === 'gemini') {
      return callGeminiText(apiKey, { prompt, systemPrompt, temperature: safeTemp, geminiSchema });
    }
    return callOpenAICompatibleText(provider, apiKey, { prompt, systemPrompt, temperature: safeTemp });
  });
}

async function callGeminiVision(apiKey, { prompt, images, geminiSchema, temperature }) {
  const parts = [{ text: String(prompt || '') }];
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

  const generationConfig = {
    temperature,
    responseMimeType: 'application/json'
  };
  if (geminiSchema && typeof geminiSchema === 'object') {
    generationConfig.responseSchema = geminiSchema;
  }

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig
      })
    },
    'gemini'
  );

  const data = await readProviderResponse(response, 'Gemini');
  return extractJsonFromModelText(readGeminiRawText(data), 'Gemini');
}

async function callOpenAICompatibleVisionRequest(provider, apiKey, { prompt, images, temperature }) {
  const { endpoint, model } = getOpenAICompatibleConfig(provider);
  const headers = buildOpenAICompatibleHeaders(provider, apiKey);

  const textPrompt = /json/i.test(String(prompt || ''))
    ? String(prompt || '')
    : `${String(prompt || '')}\n\nReturn ONLY valid JSON.`;

  const content = [{ type: 'text', text: textPrompt }];
  for (const img of images) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
    });
  }

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content }]
      })
    },
    provider
  );

  const data = await readProviderResponse(response, provider);
  return extractJsonFromModelText(readOpenAIRawText(data), provider);
}

async function callOpenAICompatibleVision(provider, apiKey, { prompt, images, groqBatchSize, temperature }) {
  const batchLimit = Number.isInteger(groqBatchSize) && groqBatchSize > 0 ? groqBatchSize : DEFAULT_GROQ_BATCH_SIZE;

  if (provider === 'groq' && images.length > batchLimit) {
    const merged = {
      suggestedTitle: '',
      suggestedSubject: '',
      questions: []
    };

    for (let i = 0; i < images.length; i += batchLimit) {
      const batch = images.slice(i, i + batchLimit);
      const batchResult = await callOpenAICompatibleVisionRequest('groq', apiKey, {
        prompt,
        images: batch,
        temperature
      });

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

  return callOpenAICompatibleVisionRequest(provider, apiKey, { prompt, images, temperature });
}

async function callVisionJson({
  userApiKey,
  prompt,
  openAiPrompt = '',
  images,
  geminiSchema = null,
  groqBatchSize = DEFAULT_GROQ_BATCH_SIZE,
  temperature = 0.0
} = {}) {
  const safeTemp = typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.0;
  const effectiveOpenAiPrompt = typeof openAiPrompt === 'string' && openAiPrompt.trim() ? openAiPrompt : prompt;

  return runWithProviderFallback(userApiKey, async (provider, apiKey) => {
    if (provider === 'gemini') {
      return callGeminiVision(apiKey, {
        prompt,
        images,
        geminiSchema,
        temperature: safeTemp
      });
    }
    return callOpenAICompatibleVision(provider, apiKey, {
      prompt: effectiveOpenAiPrompt,
      images,
      groqBatchSize,
      temperature: safeTemp
    });
  });
}

module.exports = {
  createHttpError,
  resolveProviderChain,
  readProviderResponse,
  extractJsonFromModelText,
  callTextJson,
  callVisionJson
};
