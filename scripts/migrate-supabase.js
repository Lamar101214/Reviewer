#!/usr/bin/env node
/**
 * Non-destructive Supabase migration script:
 * Reads existing `app_state` (id = 'main') JSONB document and upserts all
 * records into the normalized PostgreSQL tables defined in
 * `storage/supabase-schema.sql` without ever modifying or deleting `app_state`.
 *
 * Usage:
 *   node scripts/migrate-supabase.js --dry-run
 *   node scripts/migrate-supabase.js
 */

const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');
const { normalizeDB } = require('../storage/db');

const CHUNK_SIZE = 200;

function toIsoOrNow(value, fallbackIso) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return fallbackIso;
}

function toNullableIso(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return null;
}

function toNullableDateOnly(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ms = Date.parse(trimmed);
  if (Number.isFinite(ms)) {
    return new Date(ms).toISOString().slice(0, 10);
  }
  return null;
}

function toNonNegInt(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
}

function buildNormalizedPayloads(rawData, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const db = normalizeDB(rawData);
  const skipped = {
    section_members: 0,
    reviewer_unlocks: 0,
    user_scores: 0,
    study_attempts: 0,
    user_stats: 0,
    question_reports: 0,
    user_sessions_expired: 0
  };

  // 1. Users
  const users = [];
  const userIds = new Set();
  for (const u of db.users) {
    if (!u || typeof u !== 'object' || !u.id || !u.username) continue;
    if (userIds.has(u.id)) continue;
    userIds.add(u.id);
    users.push({
      id: String(u.id),
      username: String(u.username).trim().toLowerCase(),
      display_name: String(u.displayName || u.username),
      password_hash: String(u.passwordHash || ''),
      role: u.role === 'admin' ? 'admin' : 'user',
      status: ['approved', 'pending', 'suspended'].includes(u.status) ? u.status : 'approved',
      created_at: toIsoOrNow(u.createdAt, nowIso)
    });
  }

  // 2. Sections
  const sections = [];
  const sectionIds = new Set();
  for (const s of db.sections) {
    if (!s || typeof s !== 'object' || !s.id || !s.name) continue;
    if (sectionIds.has(s.id)) continue;
    sectionIds.add(s.id);
    sections.push({
      id: String(s.id),
      name: String(s.name),
      school: typeof s.school === 'string' ? s.school : '',
      description: typeof s.description === 'string' ? s.description : '',
      announcement: typeof s.announcement === 'string' ? s.announcement : '',
      invite_code: String(s.inviteCode || s.id).trim().toUpperCase(),
      require_approval: Boolean(s.requireApproval),
      created_by: s.createdBy && userIds.has(s.createdBy) ? String(s.createdBy) : null,
      created_at: toIsoOrNow(s.createdAt, nowIso),
      updated_at: toIsoOrNow(s.updatedAt || s.createdAt, nowIso)
    });
  }

  // 3. Section Members
  const sectionMembersMap = new Map();
  for (const m of db.sectionMembers) {
    if (!m || typeof m !== 'object' || !sectionIds.has(m.sectionId) || !userIds.has(m.userId)) {
      skipped.section_members += 1;
      continue;
    }
    const key = `${m.sectionId}::${m.userId}`;
    sectionMembersMap.set(key, {
      section_id: String(m.sectionId),
      user_id: String(m.userId),
      role: m.role === 'officer' ? 'officer' : 'member',
      status: m.status === 'pending' ? 'pending' : 'approved',
      show_on_leaderboard: m.showOnLeaderboard !== false,
      joined_at: toIsoOrNow(m.joinedAt || m.createdAt, nowIso),
      updated_at: toIsoOrNow(m.updatedAt || m.joinedAt || m.createdAt, nowIso)
    });
  }
  const sectionMembers = Array.from(sectionMembersMap.values());

  // 4. Reviewers
  const reviewers = [];
  const reviewerIds = new Set();
  for (const r of db.reviewers) {
    if (!r || typeof r !== 'object' || !r.id) continue;
    if (reviewerIds.has(r.id)) continue;
    reviewerIds.add(r.id);
    reviewers.push({
      id: String(r.id),
      title: String(r.title || 'Untitled Reviewer'),
      subject: String(r.subject || 'General'),
      category: String(r.category || 'General'),
      is_pinned: Boolean(r.isPinned),
      section_id: r.sectionId && sectionIds.has(r.sectionId) ? String(r.sectionId) : null,
      owner_id: r.ownerId && userIds.has(r.ownerId) ? String(r.ownerId) : null,
      owner_username: typeof r.ownerUsername === 'string' ? r.ownerUsername : '',
      is_distributed: Boolean(r.isDistributed),
      distribution_password_hash:
        typeof r.distributionPasswordHash === 'string' && r.distributionPasswordHash
          ? r.distributionPasswordHash
          : null,
      questions: Array.isArray(r.questions) ? r.questions : [],
      created_at: toIsoOrNow(r.createdAt, nowIso),
      updated_at: toIsoOrNow(r.updatedAt || r.createdAt, nowIso)
    });
  }

  // 5. Reviewer Unlocks
  const reviewerUnlocks = [];
  for (const [userId, unlockMap] of Object.entries(db.unlockedAccess || {})) {
    if (!userIds.has(userId) || !unlockMap || typeof unlockMap !== 'object') {
      continue;
    }
    for (const [reviewerId, unlockedValue] of Object.entries(unlockMap)) {
      if (!unlockedValue) continue;
      if (!reviewerIds.has(reviewerId)) {
        skipped.reviewer_unlocks += 1;
        continue;
      }
      reviewerUnlocks.push({
        user_id: String(userId),
        reviewer_id: String(reviewerId),
        unlocked_at: typeof unlockedValue === 'string' ? toIsoOrNow(unlockedValue, nowIso) : nowIso
      });
    }
  }

  // 6. User Scores
  const userScores = [];
  for (const [userId, scoreMap] of Object.entries(db.scores || {})) {
    if (!userIds.has(userId) || !scoreMap || typeof scoreMap !== 'object') {
      continue;
    }
    for (const [reviewerId, entry] of Object.entries(scoreMap)) {
      if (!reviewerIds.has(reviewerId) || !entry || typeof entry !== 'object') {
        skipped.user_scores += 1;
        continue;
      }
      const total = toNonNegInt(entry.total, 0);
      const score = Math.min(toNonNegInt(entry.score, 0), total || toNonNegInt(entry.score, 0));
      const pct = Math.min(100, toNonNegInt(entry.pct, total > 0 ? Math.round((score / total) * 100) : 0));
      userScores.push({
        user_id: String(userId),
        reviewer_id: String(reviewerId),
        score,
        total,
        pct,
        updated_at: toIsoOrNow(entry.updatedAt, nowIso)
      });
    }
  }

  // 7. Study Attempts
  const studyAttempts = [];
  const attemptIds = new Set();
  for (let i = 0; i < db.studyAttempts.length; i++) {
    const a = db.studyAttempts[i];
    if (!a || typeof a !== 'object' || !userIds.has(a.userId)) {
      skipped.study_attempts += 1;
      continue;
    }
    const id = String(a.id || `att-migrated-${i + 1}`);
    if (attemptIds.has(id)) continue;
    attemptIds.add(id);
    studyAttempts.push({
      id,
      user_id: String(a.userId),
      reviewer_id: a.reviewerId && reviewerIds.has(a.reviewerId) ? String(a.reviewerId) : null,
      section_id: a.sectionId && sectionIds.has(a.sectionId) ? String(a.sectionId) : null,
      mode: typeof a.mode === 'string' && a.mode.trim() ? a.mode.trim() : 'study',
      answered_count: toNonNegInt(a.answeredCount, 0),
      correct_count: toNonNegInt(a.correctCount, 0),
      total_questions: toNonNegInt(a.totalQuestions, 0),
      duration_seconds: toNonNegInt(a.durationSeconds, 0),
      xp_earned: toNonNegInt(a.xpEarned, 0),
      throttled: Boolean(a.throttled),
      missed_orig_indices: Array.isArray(a.missedOrigIndices) ? a.missedOrigIndices : [],
      created_at: toIsoOrNow(a.createdAt, nowIso)
    });
  }

  // 8. User Stats
  const userStats = [];
  for (const [userId, stat] of Object.entries(db.userStats || {})) {
    if (!userIds.has(userId) || !stat || typeof stat !== 'object') {
      skipped.user_stats += 1;
      continue;
    }
    userStats.push({
      user_id: String(userId),
      total_xp: toNonNegInt(stat.totalXp, 0),
      total_questions_reviewed: toNonNegInt(stat.totalQuestionsReviewed, 0),
      total_sessions: toNonNegInt(stat.totalSessions, 0),
      total_study_seconds: toNonNegInt(stat.totalStudySeconds, 0),
      current_streak_days: toNonNegInt(stat.currentStreakDays, 0),
      best_streak_days: toNonNegInt(stat.bestStreakDays, 0),
      last_study_date: toNullableDateOnly(stat.lastStudyDate),
      weak_questions:
        stat.weakQuestions && typeof stat.weakQuestions === 'object' && !Array.isArray(stat.weakQuestions)
          ? stat.weakQuestions
          : {},
      updated_at: toIsoOrNow(stat.updatedAt, nowIso)
    });
  }

  // 9. Question Reports
  const questionReports = [];
  const reportIds = new Set();
  for (let i = 0; i < db.questionReports.length; i++) {
    const rep = db.questionReports[i];
    if (!rep || typeof rep !== 'object' || !reviewerIds.has(rep.reviewerId)) {
      skipped.question_reports += 1;
      continue;
    }
    const id = String(rep.id || `rep-migrated-${i + 1}`);
    if (reportIds.has(id)) continue;
    reportIds.add(id);
    const qIdx = toNonNegInt(rep.questionIndex, 0);
    const qNum = Math.max(1, toNonNegInt(rep.questionNumber, qIdx + 1));
    questionReports.push({
      id,
      reviewer_id: String(rep.reviewerId),
      section_id: rep.sectionId && sectionIds.has(rep.sectionId) ? String(rep.sectionId) : null,
      question_index: qIdx,
      question_number: qNum,
      reason: String(rep.reason || ''),
      status: rep.status === 'resolved' ? 'resolved' : 'open',
      reported_by: rep.reportedBy && userIds.has(rep.reportedBy) ? String(rep.reportedBy) : null,
      reporter_name: typeof rep.reporterName === 'string' ? rep.reporterName : '',
      resolved_note: typeof rep.resolvedNote === 'string' ? rep.resolvedNote : '',
      resolved_by: rep.resolvedBy && userIds.has(rep.resolvedBy) ? String(rep.resolvedBy) : null,
      resolved_at: toNullableIso(rep.resolvedAt),
      created_at: toIsoOrNow(rep.createdAt, nowIso),
      updated_at: toIsoOrNow(rep.updatedAt || rep.createdAt, nowIso)
    });
  }

  // 10. Platform Settings
  const { allowUserSectionCreation, maxSectionsPerUser, ...extraSettings } = db.settings || {};
  const platformSettings = [
    {
      id: 'default',
      allow_user_section_creation: allowUserSectionCreation !== false,
      max_sections_per_user: Math.max(1, toNonNegInt(maxSectionsPerUser, 5)),
      extra: extraSettings,
      updated_at: nowIso
    }
  ];

  // 11. Active (non-expired) User Sessions
  const userSessions = [];
  for (const [sid, entry] of Object.entries(db.sessions || {})) {
    if (!entry || typeof entry !== 'object' || !entry.sess || typeof entry.sess !== 'object') {
      skipped.user_sessions_expired += 1;
      continue;
    }
    const expMs =
      typeof entry.expiresAt === 'number'
        ? entry.expiresAt
        : Date.parse(String(entry.expiresAt || ''));
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      skipped.user_sessions_expired += 1;
      continue;
    }
    userSessions.push({
      sid: String(sid),
      sess: entry.sess,
      expires_at: new Date(expMs).toISOString(),
      updated_at: nowIso
    });
  }

  return {
    tables: [
      { name: 'users', onConflict: 'id', rows: users },
      { name: 'sections', onConflict: 'id', rows: sections },
      { name: 'section_members', onConflict: 'section_id,user_id', rows: sectionMembers },
      { name: 'reviewers', onConflict: 'id', rows: reviewers },
      { name: 'reviewer_unlocks', onConflict: 'user_id,reviewer_id', rows: reviewerUnlocks },
      { name: 'user_scores', onConflict: 'user_id,reviewer_id', rows: userScores },
      { name: 'study_attempts', onConflict: 'id', rows: studyAttempts },
      { name: 'user_stats', onConflict: 'user_id', rows: userStats },
      { name: 'question_reports', onConflict: 'id', rows: questionReports },
      { name: 'platform_settings', onConflict: 'id', rows: platformSettings },
      { name: 'user_sessions', onConflict: 'sid', rows: userSessions }
    ],
    skipped
  };
}

async function upsertInChunks(supabase, tableName, rows, onConflict) {
  let totalUpserted = 0;
  for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
    const chunk = rows.slice(start, start + CHUNK_SIZE);
    const { error } = await supabase.from(tableName).upsert(chunk, { onConflict });
    if (error) {
      throw new Error(`Upsert failed on table "${tableName}" (rows ${start + 1}-${start + chunk.length}): ${error.message}`);
    }
    totalUpserted += chunk.length;
  }
  return totalUpserted;
}

async function runMigration({ dryRun = false } = {}) {
  const hasSupabaseCreds = Boolean(
    /^https?:\/\//i.test(config.SUPABASE_URL) && config.SUPABASE_SERVICE_ROLE_KEY
  );

  if (!hasSupabaseCreds) {
    throw new Error(
      'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment/.env. Cannot connect to Supabase.'
    );
  }

  const supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false }
  });

  console.log(`=== Supabase Non-Destructive Migration (${dryRun ? 'DRY RUN' : 'LIVE'}) ===`);
  console.log('Reading legacy app_state (id = "main") ...');

  const { data: stateRow, error: readErr } = await supabase
    .from('app_state')
    .select('id, data, updated_at')
    .eq('id', 'main')
    .maybeSingle();

  if (readErr) {
    throw new Error(`Failed to read app_state: ${readErr.message}`);
  }
  if (!stateRow || !stateRow.data) {
    throw new Error('No app_state row with id = "main" found in Supabase.');
  }

  const { tables, skipped } = buildNormalizedPayloads(stateRow.data);

  console.log(`Source app_state updated_at: ${stateRow.updated_at || 'unknown'}`);
  console.log('');

  for (const table of tables) {
    if (dryRun) {
      console.log(`  [DRY RUN] ${table.name.padEnd(20)} : ${table.rows.length} row(s) ready to upsert`);
      continue;
    }

    if (table.rows.length === 0) {
      console.log(`  [SKIP]    ${table.name.padEnd(20)} : 0 rows`);
      continue;
    }

    const count = await upsertInChunks(supabase, table.name, table.rows, table.onConflict);
    console.log(`  [OK]      ${table.name.padEnd(20)} : ${count} row(s) upserted`);
  }

  const skippedEntries = Object.entries(skipped).filter(([, count]) => count > 0);
  if (skippedEntries.length > 0) {
    console.log('\nFiltered orphan / expired records (not migrated):');
    for (const [label, count] of skippedEntries) {
      console.log(`  - ${label}: ${count}`);
    }
  }

  console.log('\nNotice: Legacy table `app_state` (id = "main") was NOT modified or deleted.');
  console.log(dryRun ? 'Dry run complete. Re-run without --dry-run to apply upserts.' : 'Migration complete.');

  return { tables, skipped, dryRun };
}

function printHelp() {
  console.log('Usage: node scripts/migrate-supabase.js [--dry-run]');
  console.log('');
  console.log('Non-destructively copies records from Supabase `app_state` (id = "main")');
  console.log('into the normalized tables created by `storage/supabase-schema.sql`.');
  console.log('');
  console.log('Options:');
  console.log('  --dry-run   Inspect source data and print row counts without writing.');
  console.log('  -h, --help  Show this help message.');
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    printHelp();
    process.exit(0);
  }
  const dryRun = args.has('--dry-run');

  runMigration({ dryRun }).catch((err) => {
    console.error('\nMigration error:', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = { buildNormalizedPayloads, runMigration };
