require('dotenv').config();

module.exports = {
  PORT: process.env.PORT || 3000,
  SESSION_SECRET: process.env.SESSION_SECRET || 'syntax-error-sa-3b-secret-2026',
  ADMIN_USERNAME: (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase(),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'DoomAdmin2026!',

  // Modular AI Configuration
  AI_PROVIDER: (process.env.AI_PROVIDER || 'auto').trim().toLowerCase(),
  AI_MODEL: (process.env.AI_MODEL || 'google/gemini-2.5-flash').trim(),
  SERVER_GEMINI_API_KEY: (process.env.GEMINI_API_KEY || '').trim(),
  SERVER_OPENROUTER_API_KEY: (process.env.OPENROUTER_API_KEY || '').trim(),

SUPABASE_URL: (process.env.SUPABASE_URL || '').trim(),
SUPABASE_SERVICE_ROLE_KEY: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
};