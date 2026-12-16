require('dotenv').config();

const DEFAULT_SESSION_SECRET = 'syntax-error-sa-3b-secret-2026';
const DEFAULT_ADMIN_PASSWORD = 'DoomAdmin2026!';

const NODE_ENV = (process.env.NODE_ENV || 'development').trim().toLowerCase();
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()
    ? process.env.SESSION_SECRET
    : DEFAULT_SESSION_SECRET;
const ADMIN_PASSWORD =
  process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim()
    ? process.env.ADMIN_PASSWORD
    : DEFAULT_ADMIN_PASSWORD;

module.exports = {
  PORT: process.env.PORT || 3000,
  NODE_ENV,
  SESSION_SECRET,
  ADMIN_USERNAME: (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase(),
  ADMIN_PASSWORD,
  IS_DEFAULT_SESSION_SECRET: SESSION_SECRET === DEFAULT_SESSION_SECRET,
  IS_DEFAULT_ADMIN_PASSWORD: ADMIN_PASSWORD === DEFAULT_ADMIN_PASSWORD,

  // Modular AI Configuration
  AI_PROVIDER: (process.env.AI_PROVIDER || 'auto').trim().toLowerCase(),
  AI_MODEL: (process.env.AI_MODEL || 'openrouter/auto').trim(),
  GEMINI_MODEL: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
  GROQ_MODEL: (process.env.GROQ_MODEL || 'qwen/qwen3.8-27b').trim(),
  SERVER_GEMINI_API_KEY: (process.env.GEMINI_API_KEY || '').trim(),
  SERVER_GROQ_API_KEY: (process.env.GROQ_API_KEY || '').trim(),
  SERVER_OPENROUTER_API_KEY: (process.env.OPENROUTER_API_KEY || '').trim(),
  SERVER_OPENAI_API_KEY: (process.env.OPENAI_API_KEY || '').trim(),

  SUPABASE_URL: (process.env.SUPABASE_URL || '').trim().replace(/^(https?:\/\/[^/]+).*$/i, '$1'),
  SUPABASE_SERVICE_ROLE_KEY: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
};
