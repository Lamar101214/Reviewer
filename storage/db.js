const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');
const { createSeedData } = require('./seed');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const hasSupabase = Boolean(
  /^https?:\/\//i.test(config.SUPABASE_URL) && config.SUPABASE_SERVICE_ROLE_KEY
);
const supabase = hasSupabase
  ? createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false }
    })
  : null;

let memoryCache = null;
let initPromise = null;

function normalizeDB(parsed) {
  const db = parsed && typeof parsed === 'object' ? parsed : createSeedData();
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.reviewers)) db.reviewers = [];
  if (!db.unlockedAccess) db.unlockedAccess = {};
  if (!db.scores) db.scores = {};
  return db;
}

function ensureLocalStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const initial = createSeedData();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
  }
}

async function initDB() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!hasSupabase) {
      ensureLocalStorage();
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      memoryCache = normalizeDB(JSON.parse(raw));
      console.log('  Storage Mode  : Local JSON (data/db.json)');
      return memoryCache;
    }

    const { data, error } = await supabase
      .from('app_state')
      .select('data')
      .eq('id', 'main')
      .maybeSingle();

    if (error) {
      console.error('Supabase initDB read error:', error.message);
      throw error;
    }

    if (data && data.data) {
      memoryCache = normalizeDB(data.data);
      console.log('  Storage Mode  : Supabase PostgreSQL (Synced)');
    } else {
      const seeded = normalizeDB(createSeedData());
      const { error: upsertErr } = await supabase
        .from('app_state')
        .upsert(
          { id: 'main', data: seeded, updated_at: new Date().toISOString() },
          { onConflict: 'id' }
        );

      if (upsertErr) {
        console.error('Supabase seed error:', upsertErr.message);
        throw upsertErr;
      }
      memoryCache = seeded;
      console.log('  Storage Mode  : Supabase PostgreSQL (Seeded Initial Data)');
    }

    return memoryCache;
  })();

  return initPromise;
}

function loadDB() {
  if (memoryCache) return memoryCache;

  // Fallback before initDB completes
  ensureLocalStorage();
  const raw = fs.readFileSync(DB_FILE, 'utf8');
  memoryCache = normalizeDB(JSON.parse(raw));
  return memoryCache;
}

async function saveDB(db) {
  const normalized = normalizeDB(db);
  memoryCache = normalized;

  if (!hasSupabase) {
    ensureLocalStorage();
    fs.writeFileSync(DB_FILE, JSON.stringify(normalized, null, 2), 'utf8');
    return;
  }

  const { error } = await supabase
    .from('app_state')
    .upsert(
      { id: 'main', data: normalized, updated_at: new Date().toISOString() },
      { onConflict: 'id' }
    );

  if (error) {
    console.error('Supabase saveDB sync error:', error.message);
    throw new Error('Failed to persist data to Supabase: ' + error.message);
  }
}

module.exports = { initDB, loadDB, saveDB };