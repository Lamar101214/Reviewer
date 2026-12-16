# Syntax Error sa 3B — Modular RBAC Exam & Reviewer System

A modular, dark-mode full-stack exam & reviewer platform styled after **Marvel's Doctor Doom** color palette, featuring Role-Based Access Control (`admin` and `user`), **Manual + Automatic Verbatim AI Reviewer Creation**, **Per-Reviewer Password-Protected Distribution**, and **Optional Supabase PostgreSQL Persistence**.

---

## Features & Architecture

1. **Dark-Mode Landing Page (`Syntax Error sa 3B`):**
   - Doctor Doom tactical theme (`#0B0E0D` Latverian Obsidian, `#1B6B4A` Doom Cloak Emerald, `#C9A227` Sovereign Gold).
2. **Role-Based Access Control (RBAC):**
   - **Admin (`admin`):** Moderates registered accounts (approve, suspend, promote/demote, delete), creates reviewers manually or via AI, and distributes reviewers to users protected by an individual **reviewer-specific password**.
   - **User (`user`):** Creates personal private reviewers (manually or via AI) and accesses Admin-distributed reviewers **only** after entering the exact password set by the Admin for that reviewer.
3. **Dual Reviewer Creation:**
   - **Automatic AI Image Extractor:** Paste (`Ctrl+V` / `Cmd+V`) or upload up to 20 exam page images to extract 100% verbatim questions, choices (`A`–`D`), and marked answers using **Groq**, **Google Gemini**, **OpenRouter**, or **OpenAI**.
   - **Manual Input Builder:** Build reviewers from scratch or bulk-paste JSON arrays.

---

## Running Locally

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
