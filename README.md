# Syntax Error — Multi-Section Exam & Reviewer Platform

A modular, dark-mode full-stack exam & reviewer platform styled after **Marvel's Doctor Doom** color palette, built to scale cleanly across multiple classes, sections, and schools. Features **Multi-Section / Multi-School Spaces**, **Section Leaderboards with Anti-Spam XP & Privacy Controls**, a **Student Home Dashboard**, **Exam Simulation & Quick Sprints**, **Manual + Verbatim AI Reviewer Forging**, **Persistent Sessions**, and **Multi-Table Supabase PostgreSQL Scaling**.

---

## Features & Architecture

1. **Responsive Sovereign Dark UI & Navigation (`Syntax Error`):**
   - Built for **Phone, Tablet, and PC** with the Doctor Doom tactical palette (`#080B0A` Latverian Obsidian, `#1B6B4A` Doom Cloak Emerald, `#D4AF37` Sovereign Gold), custom Latverian shield favicon, zero-overflow responsive grids, and floating smooth **Scroll-to-Top** navigation.
   - Streamlined 6-tab workspace (**Home**, **Reviewers**, **Leaderboard**, **Sections**, **+ Create**, and Platform Admin **Admin**) plus a persistent **Active Section** switcher bar.
   - Non-blocking toast notifications (`success`, `error`, `warning`, `info`), `Escape`/backdrop modal dismissal, and automatic session-expiry recovery.

2. **Multi-Section / Multi-School Spaces & Scoped RBAC:**
   - **Class Sections & Invite Codes:** Any school, class, or study group can create isolated **Section Spaces** with short, readable, unambiguous invite codes (e.g., `3B-7K4M`, omitting `O/0/I/1`), optional custom invite codes, one-click code rotation, and optional **Officer Approval** gates for new joiners.
   - **Strict Section Isolation:** Students automatically access reviewers published to their approved sections with zero extra passwords needed (while officers can still add an optional exam lock password). Outsiders and pending members cannot view another section's reviewers, leaderboards, or member rosters (`403 Forbidden`).
   - **Section Officers & Safe Deletion:** Section creators automatically become **Section Officers** who can post pinned announcements, author/pin/categorize section reviewers, approve/promote/remove members, and resolve reported typos. Deleting a section **never** deletes reviewers or Q&As—every reviewer is safely preserved in its owner's Personal Library (`sectionId` reset to `null`).
   - **Platform Admin Controls & Settings:** Platform Admins (`admin`) moderate user accounts (approve, suspend, promote/demote, delete while preserving all owned reviewers), oversee all sections platform-wide (`GET /api/admin/sections`), toggle student self-serve section creation and per-user section limits (`GET/PATCH /api/admin/settings`), manage legacy password-locked Admin Vaults, and export sanitized **Admin JSON Backups** (`GET /api/admin/backup` including `sections` and `settings`, never exposing `sessions` or password hashes).
   - **Account Security:** Authenticated users can change passwords anytime (`POST /api/auth/change-password`) with current-password verification, session regeneration, and **Show/Hide** password toggles that reset to masked on modal/tab transitions.

3. **Student Home Dashboard & Organized Reviewer Explorer:**
   - **Home Dashboard (`GET /api/dashboard`):** Opens to a single actionable study hub displaying pinned **Section Announcements**, officer alerts for open typo reports, live study stats (**Daily Streak**, **Questions This Week**, **Avg Mastery**, **Section Rank / Total XP**), a **Continue Studying & Recommended** deck (merging local in-progress resumes, pinned exams, and weakest/unattempted reviewers with mastery bars), and a **Top-5 Weekly Section Leaderboard** preview.
   - **Organized Subject & Period Explorer (`GET /api/reviewers`):** Browse **Section Reviewers** (pinned-first), **Admin Distributed Vault**, and **My Personal Library** with live tab counts, clickable **Subject Filter Chips**, **Exam Period** filtering (`Prelim`, `Midterm`, `Finals`, `Quiz`, `Practice`, `General`), search, sorting, mastery progress bars, and compact `⋮` overflow menus.

4. **Section Leaderboards (XP, Questions, Mastery, Streaks, Privacy & Anti-Spam):**
   - **Multi-Metric Rankings (`GET /api/sections/:id/leaderboard`):** Compete strictly within your approved section across **This Week**, **This Month**, or **All Time**, sorted by **Review XP**, **Most Questions Practiced**, **Top Mastery %**, or **Active Daily Streak** (with Top-3 Podium cards and a pinned **Your Rank** summary).
   - **Anti-Spam & Fair XP Engine (`POST /api/reviewers/:id/attempts`):** Awards XP for genuine review sessions (`+1 XP` per question answered, `+1 XP` per correct answer, `+10 XP` full-run bonus, `+15 XP` daily UTC streak bonus). Enforces a **realistic pacing throttle** (`0 XP` on rapid-click spam attempts) and a **3 attempts/day per-reviewer XP cap** while still saving legitimate high scores.
   - **Opt-In Privacy Toggle (`PATCH /api/sections/:id/leaderboard-privacy`):** Any student can toggle **"Show my name on leaderboard"** off at any time to appear as **`Anonymous Reviewer`** to classmates while still tracking their own rank and stats.

5. **Dual Reviewer Forge (Automatic AI + Manual Builder):**
   - **Automatic Verbatim AI Image Extractor:** Paste (`Ctrl+V` / `Cmd+V`) or upload up to 20 exam page images to extract 100% verbatim questions, choices (`A`–`D`), and marked answers using **Groq**, **Google Gemini**, **OpenRouter**, or **OpenAI**. Additional extractions append cleanly to an existing draft.
   - **Manual Builder, Publishing & In-Place Editing:** Craft reviewers from scratch, bulk-paste JSON arrays, target **My Personal Library** or any officer-managed **Section**, tag an **Exam Period**, optionally pin to the top, or edit any owned/officer/admin reviewer (`PUT /api/reviewers/:id` and `PATCH /api/reviewers/:id/meta`) without breaking existing unlocks or scores.

6. **Interactive Quiz Player, Exam Simulation, Drills & Typo Reporting:**
   - **Study Mode vs. Exam Simulation Mode:** Practice with instant inline feedback (`✓ Correct!` / correct answer text) and live **answer streak**, or toggle **Exam Sim** to hide scores/feedback, freely change choices across neutral navigator pills, and grade everything at once upon clicking **Submit Exam & Grade**.
   - **Quick Sprints & Weakest Questions Drill:** Choose **All Questions**, **Quick 10**, **Sprint 20**, or **Weakest Questions** (`GET /api/reviewers/:id/weakest`, targeting your most frequently missed items) directly from the quiz toolbar—plus **Review Flagged** and **Retry Missed Only** drills.
   - **Normal vs. Random Order & Auto-Save Resume:** Switch between verbatim **Normal Order** and Fisher-Yates **Random Order** (with anti-memorization `1..N` numbering and non-repeating first-question reshuffles), auto-save/resume progress per user in `localStorage`, toggle **Auto-Next**, jump via **Next Unanswered**, search live in **All Questions** view, use keyboard shortcuts (`A`–`D` / `1`–`4`, `←`/`→`, `Enter`/`Space`, `F`), and enjoy collapsible mobile Question Maps + sticky phone navigation.
   - **Collaborative Typo & Answer-Key Reporting (`routes/reports.routes.js`):** Spot a typo or wrong key during study? Click **⚠ Report** on any question card (`POST /api/reports`) to flag it for your Section Officer or reviewer author, who can jump straight into **Edit Reviewer** and mark reports resolved (`GET/PATCH /api/reports`).
   - **Verbatim Exports:** Export any accessible reviewer as **Bulk-Paste-compatible `.json`** or a **standalone offline `.html`** quiz with Normal/Random Order, Study Mode, inline feedback, and XSS-safe script escaping.

7. **Persistent Sessions, Scaling & Health Monitoring:**
   - **Zero-Dependency Persistent Session Store (`middleware/sessionStore.js`):** Replaces in-memory Express sessions with a database-backed `AppSessionStore` (deep-cloned reads, serialized writes, 1-hour touch throttling, and automatic expired-session pruning) so logins survive restarts and deployments.
   - **Multi-Table Supabase Schema & Migration:** Ships with an idempotent 11-table relational PostgreSQL schema (`storage/supabase-schema.sql`) and a non-destructive migration CLI (`scripts/migrate-supabase.js`) alongside 100% backward-compatible `app_state` storage.
   - **Public Health Check:** `GET /api/health` returns HTTP `200` with `{ ok: true, storage: "local" | "supabase", uptimeSeconds }` (no secrets or URLs exposed).

---

## Running Locally

> **Requirements:** Node.js `>=18.0.0`.

1. Clone this repository and install dependencies from the project root:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your values:
   - macOS / Linux / Git Bash:
     ```bash
     cp .env.example .env
     ```
   - Windows PowerShell:
     ```powershell
     Copy-Item .env.example .env
     ```
3. Start the server:
   ```bash
   npm start
   ```
4. Open `http://localhost:3000`.
   - **Default Seeded Admin (development fallback):** `admin` / `DoomAdmin2026!` (override via `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env`).
   - **Pre-loaded Sample Distributed Reviewer:** `IT1814 1st Term, SY 2025-2026 Final Examination` (Unlock Password: `DOOM3B`).

### Running Tests

Run the zero-dependency automated test suites (built on Node's native `node:test` runner):

```bash
npm test
```

> On Windows PowerShell where script execution policy restricts `npm.ps1`, run `npm.cmd test`.

Both suites (`tests/app.test.js` and `tests/platform.test.js`) run against isolated ephemeral ports in local storage mode, leave zero leftover files in `data/`, and verify health checks, security headers, auth & password changes, RBAC, multi-section/multi-school isolation, safe section deletion, platform settings, study attempts, anti-spam XP throttling & daily caps, streaks, weakest-question drills, section leaderboards & anonymity privacy masking, Home dashboard summaries, typo reporting workflows, persistent session restarts, sanitized Admin JSON backups, `updateDB` rollback safety, Supabase DDL/migration integrity, and static/responsive/XSS checks across all 11 frontend ES modules.

---

## Multi-Provider AI Extraction

The `POST /api/extract` endpoint supports four vision AI providers with automatic failover:

| Provider | Server Env Key | Model Env Var (Default) | UI Key Auto-Detect Prefix |
| --- | --- | --- | --- |
| **Groq** | `GROQ_API_KEY` | `GROQ_MODEL` (`qwen/qwen3.8-27b`) | `gsk_` |
| **Google Gemini** | `GEMINI_API_KEY` | `GEMINI_MODEL` (`gemini-2.5-flash`) | Any other key format |
| **OpenRouter** | `OPENROUTER_API_KEY` | `AI_MODEL` (`openrouter/auto`) | `sk-or-` |
| **OpenAI** | `OPENAI_API_KEY` | `gpt-4o-mini` | `sk-` |

- **Provider Priority & Automatic Fallback:** Set `AI_PROVIDER` to `auto` (default) or explicitly to `groq`, `gemini`, `openrouter`, or `openai`. When using server keys, the server tries your preferred provider first and automatically falls back across all other configured server providers (`groq` → `gemini` → `openrouter` → `openai`) if a request fails.
- **Groq Vision Batching:** Groq limits vision requests to 3 images per call; when more than 3 images are uploaded (up to 20 per extraction), the server automatically processes them in sequential batches of 3 and merges the extracted questions in order.
- **User-Supplied Keys:** Users can optionally paste their own API key in the extractor UI, which auto-detects the provider from the key prefix.

---

## Persistent Storage & Multi-Table Supabase Scaling

By default, the app stores state locally in `data/db.json` (including persistent Express sessions). For production or cloud deployments (such as Render where local disk storage is ephemeral), configure **Supabase PostgreSQL**:

1. Create a Supabase project and open the **SQL Editor**.
2. Paste and run **`storage/supabase-schema.sql`** — an idempotent script (`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`) that creates both the backward-compatible `app_state` table and all **11 normalized scaling tables** with foreign keys (`ON DELETE SET NULL` on `reviewers.section_id` to protect Q&As) and performance indexes:
   - `users`, `sections`, `section_members`, `reviewers`, `reviewer_unlocks`, `user_scores`, `study_attempts`, `user_stats`, `question_reports`, `platform_settings`, and `user_sessions` (plus `app_state`).
3. Set these environment variables in `.env` (or your hosting dashboard):
   - `SUPABASE_URL` — Your Supabase project URL (e.g., `https://<project-ref>.supabase.co`)
   - `SUPABASE_SERVICE_ROLE_KEY` — Your Supabase **service role** key (server-side only; never expose to browsers)
4. **(Optional) Non-Destructive Data Migration:** If upgrading an existing `app_state` deployment to the 11 normalized tables, preview and migrate safely without modifying or deleting `app_state`:
   ```bash
   node scripts/migrate-supabase.js --dry-run
   node scripts/migrate-supabase.js
   ```

On startup, the server automatically seeds initial data into `app_state` (`id = 'main'`) if empty and syncs updates to Supabase.

---

## Deploying to Render

1. Push this repository root directly to GitHub.
2. Create a **Web Service** on Render:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
3. Configure the following **Environment Variables** in Render:
   - **Required for Production:**
     - `NODE_ENV=production`
     - `SESSION_SECRET` — Long, random secret string
     - `ADMIN_USERNAME` — Admin login username
     - `ADMIN_PASSWORD` — Strong admin password
   - **Persistent Database (Recommended on Render):**
     - `SUPABASE_URL`
     - `SUPABASE_SERVICE_ROLE_KEY`
   - **AI Extraction (configure one or more providers):**
     - `AI_PROVIDER` (`auto`, `groq`, `gemini`, `openrouter`, or `openai`)
     - `GROQ_API_KEY` / `GROQ_MODEL`
     - `GEMINI_API_KEY` / `GEMINI_MODEL`
     - `OPENROUTER_API_KEY` / `AI_MODEL`
     - `OPENAI_API_KEY`

### Security Notes

- **Always change `SESSION_SECRET` and `ADMIN_PASSWORD` before deploying to production.** Never leave the default development credentials active on a public server.
- Set `NODE_ENV=production` in production environments so secure session cookies and production settings are enabled.
- Never commit `.env` files to version control, and keep `SUPABASE_SERVICE_ROLE_KEY` and all AI provider keys strictly server-side.

---

## Future Roadmap

- **PDF Handout → Auto Exam/Quiz Generator:** Upload lecture slides or PDF handouts to automatically generate structured multiple-choice practice reviewers, answer explanations, and topic-tagged section drills directly inside the Reviewer Forge.
