# Syntax Error — Multi-Section Exam & Reviewer Platform

A modular, dark-mode full-stack exam & reviewer platform styled after **Marvel's Doctor Doom** color palette, built to scale cleanly across multiple classes, sections, and schools. Features **Multi-PDF Handout → Auto Exam / Quiz Generation with Anti-Hallucination Grounding**, **4 Interactive Question Types**, **Multi-Section / Multi-School Spaces with Strict Posting Roles**, **Personal Library Visibility & Share Codes**, **Draft Hide/Publish & Move-to-Section Workflows**, **Section Leaderboards with Anti-Spam XP & Privacy Controls**, a **Student Home Dashboard**, **Exam Simulation & Quick Sprints**, **Persistent Sessions**, and **Multi-Table Supabase PostgreSQL Scaling**.

---

## Features & Architecture

1. **Responsive Sovereign Dark UI, Interactive `?` Beginner Guide & Navigation (`Syntax Error`):**
   - Built for **Phone, Tablet, and PC** with the Doctor Doom tactical palette (`#080B0A` Latverian Obsidian, `#1B6B4A` Doom Cloak Emerald, `#D4AF37` Sovereign Gold), custom Latverian shield favicon, zero-overflow responsive grids, and floating smooth **Scroll-to-Top** navigation.
   - Streamlined 6-tab workspace (**Home**, **Reviewers**, **Leaderboard**, **Sections**, **+ Create**, and Platform Admin **Admin**) plus a persistent **Active Section** switcher bar with quick **+ Join Section**, **+ New Section**, and **Enter Share Code** actions.
   - **Interactive `?` Beginner Guide (`public/js/guide.js`):** Accessible from the landing page (**How It Works — 3-Step Guide**), the navbar **? Guide** button, or by pressing `?` anywhere (outside text inputs). Auto-opens to the relevant tab (**Quick Start**, **Study & Exam Modes**, **Sections & Privacy**, **Create & PDF AI**, plus an Admin-only **Admin Powers** tab) with interactive quick-jump buttons and a full keyboard shortcut cheat sheet.
   - Non-blocking toast notifications (`success`, `error`, `warning`, `info`), `Escape`/backdrop modal dismissal, and automatic session-expiry recovery.

2. **Multi-Section / Multi-School Spaces, Strict Posting Roles & Scoped RBAC:**
   - **Class Sections & Invite Codes:** Any school, class, or study group can create isolated **Section Spaces** with short, readable, unambiguous invite codes (e.g., `3B-7K4M`, omitting `O/0/I/1`), optional custom invite codes, one-click code rotation, and optional **Officer Approval** gates for new joiners.
   - **Strict Section Posting (`Creator` / `Officer` / `Contributor` vs. `Study Only` Member):** Regular section members join as **Study Only** (`member`) and cannot clutter class feeds with unvetted posts. Only Platform Admins, the **Section Creator**, **Section Officers**, and approved **Contributors** (`canPost`) can publish into a section; officers can promote or demote members across `Study Only` (`member`), `Can Post` (`contributor`), and `Section Officer` (`officer`) via `PATCH /api/sections/:id/members/:userId`.
   - **Strict Section Isolation & Safe Deletion:** Approved members automatically access published section reviewers with zero extra passwords needed (officers can still add an optional exam lock password). Outsiders and pending members cannot view another section's reviewers, leaderboards, or rosters (`403 Forbidden`). Deleting a section **never** deletes reviewers or Q&As—every reviewer is safely preserved in its owner's Personal Library (`sectionId` reset to `null`).
   - **5-Tab Sovereign Admin Command Center (`routes/admin.routes.js`):**
     - **Overview & Broadcast:** Live platform stats, **Platform-Wide Global Broadcast Banner** (`globalAnnouncement`, displayed across every student's Home Dashboard), platform rules (`allowUserSectionCreation`, `maxSectionsPerUser`, and `requireAccountApproval` registration gating via `GET/PATCH /api/admin/settings`), sanitized **Admin JSON Backup** (`GET /api/admin/backup`), and **Safe Additive Backup Import** (`POST /api/admin/import-backup`, never overwriting existing reviewers).
     - **Users:** Search & status filters, **Approve All Pending** (`POST /api/admin/users/approve-all`), direct **+ Create Account** (`POST /api/admin/users`), **Reset Password** (`POST /api/admin/users/:id/reset-password`), **Reset XP** (`POST /api/admin/users/:id/reset-xp`, preserving all reviewers), role promotion/demotion, suspension, and safe user deletion (preserving all owned reviewers).
     - **Reviewers:** Platform-wide **All-Reviewers Moderation Hub** (`GET /api/admin/reviewers`, sanitized summaries) to inspect, pin/unpin, publish/hide, relocate, or remove any reviewer.
     - **Sections & Reports:** Platform sections oversight (`GET/PATCH/DELETE /api/admin/sections/:id` to rotate invite codes, edit announcements/approval rules, or safely delete sections with `sectionId` reset to `null`) paired with a **Platform-Wide Question Reports Inbox** (`GET/PATCH /api/admin/reports/:id` to resolve or dismiss flags).
     - **Audit Log:** Chronological **Activity Audit Log** (`GET /api/admin/audit-log`) recording the latest 100 administrative actions.
   - **Account Security:** Authenticated users can change passwords anytime (`POST /api/auth/change-password`) with current-password verification, session regeneration, and **Show/Hide** password toggles that reset to masked on modal/tab transitions.

3. **Student Home Dashboard, Personal Visibility, Drafts, Role Badges & Relocating Reviewers:**
   - **Home Dashboard (`GET /api/dashboard`):** Opens to a single actionable study hub displaying any active **Platform-Wide Broadcast Banner**, a dismissible **Home Quick-Start Onboarding** 3-step checklist for new learners (restorable anytime from the `?` Guide), pinned **Section Announcements**, officer alerts for open typo reports, live study stats (**Daily Streak**, **Questions This Week**, **Avg Mastery**, **Section Rank / Total XP**), a **Continue Studying & Recommended** deck, a **Top-5 Weekly Section Leaderboard** preview, and a **Recent Study Sessions** history card (showing your 5 most recent sessions with mode pills, score percentages, XP earned, relative timestamps, and one-click resume)—enforcing strict Home privacy so another user's `private` personal reviewers or unpublished drafts never leak (not even to Platform Admins).
   - **Organized 4-Tab Explorer (`GET /api/reviewers`):** Browse **Section Reviewers** (pinned-first), **Admin Distributed Vault**, **My Personal Library**, and **Public & Shared** with live tab counts, clickable **Subject Filter Chips**, **Grading Term** filtering (`Prelim`, `Midterm`, `Pre-Finals`, `Finals`, `Quiz`, `Practice`, `General`), **Assessment Type** tags (`Exam`, `Quiz`, `Practice`), search, sorting, mastery progress bars, and compact `⋮` overflow menus.
   - **Duplicate to My Library (`POST /api/reviewers/:id/duplicate`):** Clone any accessible Section, Public, Shared, or unlocked Vault reviewer into your own private **Personal Library** (`⋮ → Duplicate to My Library`), preserving all 4 mixed question types (`mcq`, `true_false`, `identification`, `matching`) for personal customization without modifying the original.
   - **Personal Library Visibility (`Private` / `Share with Code` / `Public`):** Every personal reviewer defaults to **Private** (strictly owner-only), or can be shared via an auto-generated **`SHR-XXXX`** share code (`POST /api/reviewers/unlock-code` via **Enter Share Code**) or published as **Public** for anyone to study in **Public & Shared**.
   - **Hide / Publish Drafts (`isHidden`):** Authors, officers, and admins can create or toggle reviewers as **Hidden Drafts** (`⋮ → Hide Draft / Publish`)—completely hidden (`403`) from regular section members and public feeds until explicitly published.
   - **Creator Role Badges:** Reviewer cards, Home Dashboard items, and the Quiz Player header display clear creator identity badges (**`ADMIN`**, **`OFFICER`**, or Student attribution) so learners immediately know official class/admin materials from peer sets.
   - **Move to Section (`⋮ → Move to Section...`):** Owners, Section Officers, and Platform Admins can relocate any reviewer between **My Personal Library**, any posting-eligible **Section**, or the Admin **Distributed Vault** via `PATCH /api/reviewers/:id/meta`, with an option to clear legacy password locks (`clearPasswordLock`) so section members gain instant password-free access while preserving 100% of Q&As and syncing report metadata.

4. **Tri-Mode Reviewer Forge (Multi-PDF Auto Generator + Verbatim Image Extractor + 4-Type Manual Builder):**
   - **Multi-PDF Handouts → Auto Exam / Quiz Generator (`POST /api/generate/from-pdf`):** Upload **1–15 PDF handouts** (up to 25 MB total) parsed server-side with **`unpdf`**. Automatically strips recurring handout headers/footers and trailing `REFERENCES:` blocks, detects scanned/image-only PDFs (guiding you to Exam Image mode), auto-profiles content as **`conceptual`** or **`code-heavy`**, and distributes generation proportionally across batches (`<=14,000` chars/batch) with cross-batch stem deduplication.
     - **Learned College Exam Blueprint:** **Exam** mode calibrates Multiple-Choice (`A`–`D`) questions to real college exam patterns (conceptual definitions, best-description, exclusions, applied scenarios, and TRUE-statement items—or syntax/signature recognition, class/property definitions, code tracing, and applied API usage for code-heavy handouts).
     - **Flexible Quiz & Practice Types:** **Quiz** and **Practice** modes support mixing **Multiple Choice (`mcq`)**, **True / False (`true_false`)**, **Identification (`identification`)**, and **Matching Type (`matching`)** items.
     - **Anti-Hallucination Grounding & Confirmation Gate (`services/questionVerifier.js`):** Every AI-generated question must cite an exact `sourceRef` and verbatim `sourceQuote` from the uploaded handout. A deterministic server verifier checks quote overlap, answer grounding across all 4 types, duplicate options, invalid matching pairs, and near-duplicate stems (Jaccard `>= 0.72`), scoring each item as 🟢 **Verified**, 🟡 **Review**, or 🔴 **Unverified**. In the builder, you can filter **Flagged Only**, inspect each item's `.q-proof-box` quote, edit answers (auto-re-verifying live), click **↻ Regenerate** (`POST /api/generate/regenerate-one`, strictly scoped to the requesting user's cached PDF context), and must pass the **Confirmation Gate** before saving if any 🔴 Unverified items remain.
   - **Verbatim Exam Paper Image Extractor (`POST /api/extract`):** Paste (`Ctrl+V` / `Cmd+V`) or upload up to 20 exam page photos to extract 100% verbatim questions, options (`A`–`D`), and answers using **Groq**, **Google Gemini**, **OpenRouter**, or **OpenAI**, tagging each extracted answer with `answerConfidence` (**`marked`** vs. **`inferred`** on unmarked pages for quick human review).
   - **4-Type Manual Builder & In-Place Editing:** Author or edit `mcq`, `true_false`, `identification` (with `acceptedAnswers` aliases), and `matching` (2–8 pairs) questions, bulk-paste JSON arrays, choose **Grading Term** (including `Pre-Finals`) and **Assessment Type** (`Exam` / `Quiz` / `Practice`), set **Personal Visibility** or target a posting-eligible **Section**, toggle **Hidden Draft** or **Pin**, and edit in place (`PUT /api/reviewers/:id`) without breaking unlocks or scores.

5. **Section Leaderboards (XP, Questions, Mastery, Streaks, Privacy & Anti-Spam):**
   - **Multi-Metric Rankings (`GET /api/sections/:id/leaderboard`):** Compete strictly within your approved section across **This Week**, **This Month**, or **All Time**, sorted by **Review XP**, **Most Questions Practiced**, **Top Mastery %**, or **Active Daily Streak** (with Top-3 Podium cards and a pinned **Your Rank** summary).
   - **Anti-Spam & Fair XP Engine (`POST /api/reviewers/:id/attempts`):** Awards XP for genuine review sessions (`+1 XP` per question answered, `+1 XP` per correct answer, `+10 XP` full-run bonus, `+15 XP` daily UTC streak bonus). Enforces a **realistic pacing throttle** (`0 XP` on rapid-click spam attempts) and a **3 attempts/day per-reviewer XP cap** while still saving legitimate high scores.
   - **Opt-In Privacy Toggle (`PATCH /api/sections/:id/leaderboard-privacy`):** Any student can toggle **"Show my name on leaderboard"** off at any time to appear as **`Anonymous Reviewer`** to classmates while still tracking their own rank and stats.

6. **Interactive 4-Type Quiz Player, Exam Simulation, Drills & Typo Reporting:**
   - **Full 4-Type Interactive Player:** Study and grade **Multiple Choice (`mcq`)**, **True / False (`true_false`)**, **Identification (`identification`**, case/punctuation-normalized against `answer` + `acceptedAnswers`), and **Matching Type (`matching`**, shuffled right-side dropdown pool with per-pair green/red feedback) seamlessly alongside optional explanations and Creator Role attribution.
   - **Study Mode vs. Timed Exam Simulation Mode:** Practice with instant inline feedback and live **answer streak**, or toggle **Exam Sim** to hide scores/feedback, choose an optional **Timed Exam Countdown** (`Unlimited`, `15 min`, `30 min`, or `60 min` with a warning highlight under 2 minutes and automatic submission at `00:00`), freely change answers across neutral navigator pills, and grade everything at once upon clicking **Submit Exam & Grade**.
   - **Interactive 3D Flashcards Mode:** Switch any reviewer into **Flashcards** view (`Single Card` / `All Questions` / `Flashcards`) to study with 3D flip cards across all 4 question types, **Still Learning** vs. **Got It** self-rating, keyboard navigation (`Space` flip, `←`/`→` navigate, `1`/`2` rate), and one-click replay of cards marked **Still Learning**.
   - **Quick Sprints & Weakest Questions Drill:** Choose **All Questions**, **Quick 10**, **Sprint 20**, or **Weakest Questions** (`GET /api/reviewers/:id/weakest`) directly from the quiz toolbar—plus **Review Flagged** and **Retry Missed Only** drills.
   - **Normal vs. Random Order & Auto-Save Resume:** Switch between verbatim **Normal Order** and Fisher-Yates **Random Order** (with anti-memorization `1..N` numbering and non-repeating first-question reshuffles), auto-save/resume progress per user in `localStorage` across all 4 types, toggle **Auto-Next**, jump via **Next Unanswered**, search live in **All Questions** view, use keyboard shortcuts (`A`–`D` / `1`–`4` for MCQ, `T`/`F` or `1`/`2` for True/False, `Enter` for Identification, `←`/`→`, `Enter`/`Space`, `F` flag), and enjoy collapsible mobile Question Maps + sticky phone navigation.
   - **Collaborative Typo & Answer-Key Reporting (`routes/reports.routes.js`):** Spot a typo or wrong key during study? Click **⚠ Report** on any question card (`POST /api/reports`) to flag it for your Section Officer or reviewer author, who can jump straight into **Edit Reviewer** and mark reports resolved (`GET/PATCH /api/reports`).
   - **Verbatim Exports:** Export any accessible reviewer as **Bulk-Paste-compatible `.json`** or a **standalone offline `.html`** quiz supporting all 4 question types, Normal/Random Order, Study Mode, inline feedback, and XSS-safe script escaping (`\u003c`, `\u003e`, `\u2028`, `\u2029`).

7. **Persistent Sessions, Scaling & Health Monitoring:**
   - **Zero-Dependency Persistent Session Store (`middleware/sessionStore.js`):** Database-backed `AppSessionStore` (deep-cloned reads, serialized writes, 1-hour touch throttling, and automatic expired-session pruning) so logins survive restarts and deployments.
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

Run the automated test suites (built on Node's native `node:test` runner):

```bash
npm test
```

> On Windows PowerShell where script execution policy restricts `npm.ps1`, run `npm.cmd test`.

All three suites (`tests/app.test.js`, `tests/platform.test.js`, and `tests/pdf-generator.test.js`) run against isolated ephemeral ports and temporary `DATA_DIR` folders in local storage mode, leave zero leftover files in `data/`, and verify:
- Core health, security headers, auth lifecycle, password changes, RBAC, Admin Vault, sanitized JSON backups, and `updateDB` rollback safety.
- Multi-section / multi-school isolation, safe section deletion, platform settings & global broadcast, account-approval registration gating & approve-all, direct admin account provisioning, password/XP resets, all-reviewers moderation summaries, platform-wide reports inbox, section oversight & safe deletion, strictly additive backup import, activity audit log, study attempts, anti-spam XP throttling & daily caps, streaks, weakest-question drills, section leaderboards & anonymity privacy masking, Home dashboard summaries & `recentAttempts` scoring, `POST /api/reviewers/:id/duplicate` cloning & access checks, typo reporting workflows, persistent session restarts, and Supabase DDL/migration integrity.
- Multi-PDF `unpdf` parsing, STI header/footer & `REFERENCES:` cleanup, `conceptual` vs. `code-heavy` profiling, scanned/invalid PDF rejection, proportional batching, deterministic 4-type anti-hallucination verification, mocked `/api/generate/from-pdf`, user-scoped `/api/generate/regenerate-one`, `/api/extract` `answerConfidence`, personal visibility (`private` / `code` / `public`), `SHR-XXXX` share-code unlocking, hidden draft protection, strict `contributor` section posting, creator role badges, `Pre-Finals` + Move-to-Section relocation, 4-type question validation & persistence, and static/DOM/XSS checks across all 13 frontend ES modules (including the `?` Guide and persistent music player) and 4-type offline `.html` exports.

---

## Multi-Provider AI Generation & Extraction

The shared AI client (`services/aiClient.js`) powers **PDF Handout Auto-Generation** (`POST /api/generate/from-pdf`, `POST /api/generate/regenerate-one`) and **Verbatim Exam Paper Image Extraction** (`POST /api/extract`) across four providers with automatic failover:

| Provider | Server Env Key | Model Env Var (Default) | UI Key Auto-Detect Prefix |
| --- | --- | --- | --- |
| **Groq** | `GROQ_API_KEY` | `GROQ_MODEL` (`qwen/qwen3.8-27b`) | `gsk_` |
| **Google Gemini** | `GEMINI_API_KEY` | `GEMINI_MODEL` (`gemini-2.5-flash`) | Any other key format |
| **OpenRouter** | `OPENROUTER_API_KEY` | `AI_MODEL` (`openrouter/auto`) | `sk-or-` |
| **OpenAI** | `OPENAI_API_KEY` | `gpt-4o-mini` | `sk-` |

- **Provider Priority & Automatic Fallback:** Set `AI_PROVIDER` to `auto` (default) or explicitly to `groq`, `gemini`, `openrouter`, or `openai`. When using server keys, the server tries your preferred provider first and automatically falls back across all other configured server providers (`groq` → `gemini` → `openrouter` → `openai`) if a request fails.
- **Groq Vision Batching:** Groq limits vision requests to 3 images per call; when more than 3 exam photos are uploaded (up to 20 per extraction), the server automatically processes them in sequential batches of 3 and merges the extracted questions in order.
- **User-Supplied Keys:** Users can optionally paste their own API key in the Reviewer Forge UI (shared across PDF Handouts and Exam Image modes), which auto-detects the provider from the key prefix.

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
   - **AI Generation & Extraction (configure one or more providers):**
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

- **Spaced-Repetition Review Schedules:** Adaptive Leitner-box scheduling and long-term retention reminders built on top of Flashcards Mode and your section/personal reviewers.
- **Native PPTX / DOCX Handout Import:** Direct slide-deck and Word-document ingestion alongside multi-PDF handouts in the Reviewer Forge.
