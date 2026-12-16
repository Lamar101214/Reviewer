# Syntax Error sa 3B — Modular RBAC Exam & Reviewer System

A modular, dark-mode full-stack exam & reviewer platform styled after **Marvel's Doctor Doom** color palette, featuring Role-Based Access Control (`admin` and `user`), **Manual + Automatic Verbatim AI Reviewer Creation**, **Per-Reviewer Password-Protected Distribution**, and **Optional Supabase PostgreSQL Persistence**.

---

## Features & Architecture

1. **Responsive Sovereign Dark UI & Toast UX (`Syntax Error sa 3B`):**
   - Built for **Phone, Tablet, and PC** with the Doctor Doom tactical palette (`#080B0A` Latverian Obsidian, `#1B6B4A` Doom Cloak Emerald, `#D4AF37` Sovereign Gold), custom Latverian shield favicon, zero-overflow responsive grids, and floating smooth **Scroll-to-Top** navigation.
   - Non-blocking toast notifications (`success`, `error`, `warning`, `info`), `Escape`/backdrop modal dismissal, and automatic session-expiry recovery.
2. **Role-Based Access Control (RBAC) & Account Security:**
   - **Admin (`admin`):** Moderates registered accounts with summary stats, live search, status filters, and **mobile-stacked moderation cards** on phone/narrow screens (approve, suspend, promote/demote, delete — deleting a user preserves all owned reviewers & Q&As by reassigning them to Admin), creates/edits reviewers, distributes reviewers with per-reviewer passwords, and exports sanitized **Admin Vault JSON Backups** (`GET /api/admin/backup`). Distributed Vault deletion requires typing `DELETE` to prevent accidental loss.
   - **User (`user`):** Creates and edits personal private reviewers (manually or via AI) and accesses Admin-distributed reviewers **only** after entering the exact password set by the Admin for that reviewer.
   - **Change Password & Visibility Toggles:** Authenticated users and admins can update their password anytime via the navbar **Password** modal (`POST /api/auth/change-password`), with current-password verification and automatic session regeneration. All sign-in, registration, unlock, and password-change inputs include **Show/Hide** password toggles that automatically reset to masked on modal/tab transitions.
3. **Dual Reviewer Forge (Create & Edit Existing Reviewers):**
   - **Automatic AI Image Extractor:** Paste (`Ctrl+V` / `Cmd+V`) or upload up to 20 exam page images to extract 100% verbatim questions, choices (`A`–`D`), and marked answers using **Groq**, **Google Gemini**, **OpenRouter**, or **OpenAI**. Extracting additional pages appends sequentially to an existing draft instead of overwriting it.
   - **Manual Input Builder & In-Place Editing:** Build reviewers from scratch, bulk-paste JSON arrays, or click **Edit** on any owned (or Admin) reviewer (`PUT /api/reviewers/:id`) to update its title, subject, and questions while preserving distribution settings, access passwords, and existing user unlocks.
4. **Interactive Quiz Player & Exports:**
   - **Single View & All Questions Modes** plus **Study Mode** to preview answer keys.
   - **Normal Order vs Random Order:** Switch explicitly between original verbatim **Normal Order** and **Random Order** (Fisher-Yates question and choice shuffling with anti-memorization `1..N` numbering, persisted in `localStorage`). Clicking **Random Order** again or clicking **Reset** while in Random Order reshuffles questions and choices with a non-repeating first question.
   - **Auto-Save & Resume Progress:** In-progress quiz sessions (order, shuffled choices, answers, flags, timer, and current index) auto-save per user in `localStorage` so reviewers display an **In Progress** badge and **Resume Reviewer** button in the library; progress clears automatically on Reset, order switch, restart, or completion.
   - **Auto-Next, Next Unanswered & Streak:** Toggle **Auto-Next** (persisted) to advance automatically in Single View, jump straight to skipped items with **Next Unanswered**, see instant inline feedback (`✓ Correct!` or the correct answer text on misses), and track consecutive correct answers with a live **streak** badge.
   - **Library Overview, In-Quiz Search & Sorting:** View live **Library Overview** stats (`Vault Exams`, `Personal Library`, `Total Questions`, `Avg Best Score`), filter questions and choices live in **All Questions** view with the built-in quiz search bar, and browse the library with live tab counts (`Admin Distributed Vault (N)` / `My Personal Library (N)`) plus sorting by **Newest**, **Title A–Z**, **Most Questions**, or **Best Score**.
   - **Mobile-Ergonomic Quiz Navigation:** Features a **collapsible mobile Question Map** for longer exams and a **sticky thumb-friendly quiz footer** (`Previous`, `Next Unanswered`, `Next`) on phone screens (`<= 640px`), while staying fully expanded with keyboard shortcuts on Tablet & PC.
   - **Question Flagging & Practice Drills:** Bookmark tricky items with **Flag** (`☆ Flag` / `★ Flagged`, gold navigator pip) and launch **Review Flagged** or **Retry Missed Only** drills from the toolbar or completion summary without overwriting full-quiz best scores.
   - **Live Timer, Accuracy & Completion Summary:** Tracks live elapsed time (`⏱ MM:SS`) and live accuracy percentage during the quiz, then displays final score, mastery badge, completion time, missed-questions review, and **Restart Full Quiz**.
   - **Keyboard Shortcuts (Single View):** Press `A`–`D` or `1`–`4` to answer, `←` / `→` to navigate, `Enter` / `Space` to advance after answering, and `F` to flag/unflag the current question.
   - **Verbatim Exports:** Export any unlocked reviewer as **Bulk-Paste-compatible `.json`** or a **standalone offline `.html`** quiz with Normal/Random Order (reshuffling on Reset), Study Mode, inline feedback, and XSS-safe escaping.
5. **Health Check Endpoint:**
   - Public `GET /api/health` returns HTTP `200` with `{ ok: true, storage: "local" | "supabase", uptimeSeconds }` (no secrets or URLs exposed) for uptime monitors and Render health checks.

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

Run the zero-dependency automated test suite (built on Node's native `node:test` runner):

```bash
npm test
```

> On Windows PowerShell where script execution policy restricts `npm.ps1`, run `npm.cmd test`.

The suite runs against an isolated ephemeral port in local storage mode, backs up and restores any existing `data/db.json` automatically, and verifies health checks, security headers, auth & password changes, RBAC, editing existing reviewers, Admin Vault backups, score validation, `updateDB` rollback safety, and frontend static/responsive UI/XSS checks.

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

## Persistent Storage (Supabase Setup)

By default, the app stores state locally in `data/db.json`. For production or cloud deployments (such as Render where local disk storage is ephemeral), configure **Supabase PostgreSQL**:

1. Create a Supabase project and open the **SQL Editor**.
2. Run the following SQL to create the `app_state` table:
   ```sql
   CREATE TABLE IF NOT EXISTS public.app_state (
     id text PRIMARY KEY,
     data jsonb NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now()
   );
   ```
3. Set these environment variables in `.env` (or your hosting dashboard):
   - `SUPABASE_URL` — Your Supabase project URL (e.g., `https://<project-ref>.supabase.co`)
   - `SUPABASE_SERVICE_ROLE_KEY` — Your Supabase **service role** key (server-side only; never expose to browsers)

On startup, the server automatically seeds initial data into the `id = 'main'` row if the table is empty and syncs all updates to Supabase.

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
