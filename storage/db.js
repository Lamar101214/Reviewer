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
let writeQueue = Promise.resolve();

function normalizeDB(parsed) {
  const db = parsed && typeof parsed === 'object' ? parsed : createSeedData();
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.reviewers)) db.reviewers = [];
  if (!db.unlockedAccess || typeof db.unlockedAccess !== 'object' || Array.isArray(db.unlockedAccess)) {
    db.unlockedAccess = {};
  }
  if (!db.scores || typeof db.scores !== 'object' || Array.isArray(db.scores)) {
    db.scores = {};
  }
  return db;
}

function cloneDB(db) {
  return normalizeDB(JSON.parse(JSON.stringify(normalizeDB(db))));
}

function writeLocalAtomic(normalized) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = path.join(
    DATA_DIR,
    `db.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  const payload = JSON.stringify(normalized, null, 2);
  try {
    fs.writeFileSync(tmpFile, payload, 'utf8');
    fs.renameSync(tmpFile, DB_FILE);
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
      }
    } catch {
      // Ignore temporary file cleanup error
    }
    throw err;
  }
}

function ensureLocalStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const initial = normalizeDB(createSeedData());
    writeLocalAtomic(initial);
  }
}

function enqueueWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

async function persistNormalized(normalized) {
  const snapshot = cloneDB(normalized);

  if (!hasSupabase) {
    writeLocalAtomic(snapshot);
    memoryCache = snapshot;
    return memoryCache;
  }

  const { error } = await supabase
    .from('app_state')
    .upsert(
      { id: 'main', data: snapshot, updated_at: new Date().toISOString() },
      { onConflict: 'id' }
    );

  if (error) {
    console.error('Supabase saveDB sync error:', error.message);
    throw new Error('Failed to persist data to Supabase: ' + error.message);
  }

  memoryCache = snapshot;
  return memoryCache;
}

async function initDB() {
  if (initPromise) return initPromise;

  const run = (async () => {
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

  initPromise = run;
  try {
    return await run;
  } catch (err) {
    if (initPromise === run) {
      initPromise = null;
    }
    throw err;
  }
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
  const snapshot = cloneDB(db);
  return enqueueWrite(() => persistNormalized(snapshot));
}

async function updateDB(mutator) {
  if (typeof mutator !== 'function') {
    throw new TypeError('updateDB requires a mutator function.');
  }

  return enqueueWrite(async () => {
    const current = loadDB();
    const draft = cloneDB(current);
    let shouldSave = true;
    const controls = {
      skipSave: () => {
        shouldSave = false;
      }
    };

    const result = await mutator(draft, controls);
    if (!shouldSave) {
      return result !== undefined ? result : current;
    }

    await persistNormalized(draft);
    return result !== undefined ? result : memoryCache;
  });
}

module.exports = { initDB, loadDB, saveDB, updateDB };
