-- ============================================================================
-- Syntax Error — Normalized PostgreSQL Schema for Multi-Section Platform Scale
-- Safe & Idempotent DDL (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS)
--
-- Backward Compatibility:
--   The existing `app_state` table (id = 'main') is preserved untouched so
--   current deployments continue working with zero downtime while migrating
--   records via `node scripts/migrate-supabase.js`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS app_state (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Platform Users
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'pending', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Class / Study Sections
CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  school TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  announcement TEXT NOT NULL DEFAULT '',
  invite_code TEXT NOT NULL UNIQUE,
  require_approval BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Section Memberships & Scoped Roles
CREATE TABLE IF NOT EXISTS section_members (
  section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('officer', 'member')),
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'pending')),
  show_on_leaderboard BOOLEAN NOT NULL DEFAULT TRUE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (section_id, user_id)
);

-- 4. Reviewers (ON DELETE SET NULL on section_id & owner_id preserves Q&As safely)
CREATE TABLE IF NOT EXISTS reviewers (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT 'General',
  category TEXT NOT NULL DEFAULT 'General',
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  owner_username TEXT NOT NULL DEFAULT '',
  is_distributed BOOLEAN NOT NULL DEFAULT FALSE,
  distribution_password_hash TEXT,
  questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Password-Locked Reviewer Unlocks
CREATE TABLE IF NOT EXISTS reviewer_unlocks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id) ON DELETE CASCADE,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, reviewer_id)
);

-- 6. User Best Scores per Reviewer
CREATE TABLE IF NOT EXISTS user_scores (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer_id TEXT NOT NULL REFERENCES reviewers(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK (score >= 0),
  total INTEGER NOT NULL CHECK (total >= 0),
  pct INTEGER NOT NULL CHECK (pct >= 0 AND pct <= 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, reviewer_id)
);

-- 7. Granular Study / Exam Attempt History (feeds Section Leaderboards & Analytics)
CREATE TABLE IF NOT EXISTS study_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer_id TEXT REFERENCES reviewers(id) ON DELETE SET NULL,
  section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
  mode TEXT NOT NULL DEFAULT 'study',
  answered_count INTEGER NOT NULL DEFAULT 0 CHECK (answered_count >= 0),
  correct_count INTEGER NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  total_questions INTEGER NOT NULL DEFAULT 0 CHECK (total_questions >= 0),
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  xp_earned INTEGER NOT NULL DEFAULT 0 CHECK (xp_earned >= 0),
  throttled BOOLEAN NOT NULL DEFAULT FALSE,
  missed_orig_indices JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Aggregated User Study Stats, Streaks & Weak-Question Counters
CREATE TABLE IF NOT EXISTS user_stats (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  total_xp INTEGER NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  total_questions_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (total_questions_reviewed >= 0),
  total_sessions INTEGER NOT NULL DEFAULT 0 CHECK (total_sessions >= 0),
  total_study_seconds INTEGER NOT NULL DEFAULT 0 CHECK (total_study_seconds >= 0),
  current_streak_days INTEGER NOT NULL DEFAULT 0 CHECK (current_streak_days >= 0),
  best_streak_days INTEGER NOT NULL DEFAULT 0 CHECK (best_streak_days >= 0),
  last_study_date DATE,
  weak_questions JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Typo / Answer-Key Collaboration Reports
CREATE TABLE IF NOT EXISTS question_reports (
  id TEXT PRIMARY KEY,
  reviewer_id TEXT REFERENCES reviewers(id) ON DELETE CASCADE,
  section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
  question_index INTEGER NOT NULL CHECK (question_index >= 0),
  question_number INTEGER NOT NULL CHECK (question_number >= 1),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  reported_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reporter_name TEXT NOT NULL DEFAULT '',
  resolved_note TEXT NOT NULL DEFAULT '',
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Global Platform Settings
CREATE TABLE IF NOT EXISTS platform_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  allow_user_section_creation BOOLEAN NOT NULL DEFAULT TRUE,
  max_sections_per_user INTEGER NOT NULL DEFAULT 5 CHECK (max_sections_per_user >= 1),
  extra JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. Persistent Express Sessions
CREATE TABLE IF NOT EXISTS user_sessions (
  sid TEXT PRIMARY KEY,
  sess JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- Performance Indexes
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_section_members_section
  ON section_members (section_id, status, role);

CREATE INDEX IF NOT EXISTS idx_section_members_user
  ON section_members (user_id, status);

CREATE INDEX IF NOT EXISTS idx_reviewers_section
  ON reviewers (section_id, is_pinned DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_reviewers_owner
  ON reviewers (owner_id);

CREATE INDEX IF NOT EXISTS idx_study_attempts_section_time
  ON study_attempts (section_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_study_attempts_user_time
  ON study_attempts (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_study_attempts_reviewer
  ON study_attempts (reviewer_id);

CREATE INDEX IF NOT EXISTS idx_reports_section_status
  ON question_reports (section_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reports_reviewer
  ON question_reports (reviewer_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON user_sessions (expires_at);
