# Syntax Error sa 3B — Modular RBAC Exam & Reviewer System

A modular, dark-mode full-stack exam & reviewer platform styled after **Marvel's Doctor Doom** color palette, featuring Role-Based Access Control (`admin` and `user`), **Manual + Automatic Verbatim AI Reviewer Creation**, and **Per-Reviewer Password-Protected Distribution**.

---

## Features & Architecture

1. **Dark-Mode Landing Page (`Syntax Error sa 3B`):**
   - Doctor Doom tactical theme (`#0B0E0D` Latverian Obsidian, `#1B6B4A` Doom Cloak Emerald, `#C9A227` Sovereign Gold).
2. **Role-Based Access Control (RBAC):**
   - **Admin (`admin`):** Moderates registered accounts (approve, suspend, promote/demote, delete), creates reviewers manually or via AI, and distributes reviewers to users protected by an individual **reviewer-specific password**.
   - **User (`user`):** Creates personal private reviewers (manually or via AI) and accesses Admin-distributed reviewers **only** after entering the exact password set by the Admin for that reviewer.
3. **Dual Reviewer Creation:**
   - **Automatic AI Image Extractor:** Paste (`Ctrl+V` / `Cmd+V`) or upload multiple exam page images to extract 100% verbatim questions, choices (`A`–`D`), and marked answers using Gemini (`gemini-2.5-flash`).
   - **Manual Input Builder:** Build reviewers from scratch or bulk-paste JSON arrays.

---

## Running Locally

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and set your credentials:
   ```bash
   cp .env.example .env
   ```
3. Start the server:
   ```bash
   npm start
   ```
4. Open `http://localhost:3000`.
   - **Default Seeded Admin:** `admin` / `DoomAdmin2026!`
   - **Pre-loaded Sample Distributed Reviewer:** `IT1814 1st Term, SY 2025-2026 Final Examination` (Unlock Password: `DOOM3B`)

---

## Deploying to Render

1. Push the contents of `syntax-error-sa-3b/` to a GitHub repository.
2. Create a **Web Service** on Render (`Build Command`: `npm install`, `Start Command`: `npm start`).
3. Add `SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and optionally `GEMINI_API_KEY` in Render's Environment Variables.
