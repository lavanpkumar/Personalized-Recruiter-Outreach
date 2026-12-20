# Glasshouse — Personalized Recruiter Outreach

A standalone full-stack TypeScript web application (React + Vite + Express 5 + PostgreSQL/Drizzle) for inspectable, human-in-the-loop recruiting outreach.

Provide a job posting URL and plain-text resume, watch every step execute in real time via SSE, inspect and select the **most relevant recruiter for that specific role**, review a **Google Gemini (free tier)** tailored summary and email, and finalize your draft — **nothing is ever sent automatically**.

---

## Features

- **Five-step inspectable pipeline**:
  1. **Ingest link & resume** — validates public URLs and UTF-8 `.txt` / plain-text resumes (40–50,000 chars).
  2. **Scrape job details** — SSRF-safe HTML/JSON-LD extraction of job title, company, domain, department/team, location, seniority (`intern`, `new_grad`, `senior`, `manager`, etc.), function area (`engineering`, `ml_ai`, `product`, `design`, `sales_gtm`, etc.), and any direct contacts listed on the posting.
  3. **Find role-specific recruiters (100% free, no Hunter.io required)** — combines:
     - Direct recruiter / hiring-manager contacts published on the job posting itself
     - **Free Tavily keyless web search** (zero setup out of the box, with optional free `TAVILY_API_KEY` or `SERPER_API_KEY` in `.env` for higher quotas) targeting role/team/location-matched LinkedIn profiles, `"#Hiring"` posts, and **LinkedIn new-hire announcement posts** where candidates thanked/tagged the recruiter who helped them
     - **Google Gemini (free tier, ungrounded JSON analysis)** + deterministic fallback parser that filters out former employees and strictly grounds every returned LinkedIn/source URL to real search hits
     - Company email pattern detection + DNS MX verification, ranked by deterministic job-relevance scoring with transparent match reasons and clickable LinkedIn/source links
  4. **Generate outreach with Google Gemini (free tier)** — produces a grounded job summary, evidence-based resume match (with gaps, no fabricated qualifications), subject line, and plain-text email addressed strictly to the selected recruiter.
  5. **Prepare Gmail draft** — mandatory human review/edit screen before finalizing. If Gmail OAuth is connected, creates a real Gmail Draft; otherwise works out of the box with a 1-click **Open in Gmail Compose** link and clipboard copy button.
- **Demo mode** works immediately with zero API keys (simulates all 5 steps including intentional failure injection & retries).
- **Standalone by default** — runs cleanly as a single-user local or self-hosted app with signed HttpOnly session cookies + CSRF protection. Optional Clerk multi-user auth and Gmail OAuth 2.0 are supported via `.env`.

---

## Quick Start

### Prerequisites
- Node.js 22+
- `pnpm` (`corepack enable` or `npm i -g pnpm`)
- PostgreSQL 16+

### 1. Install dependencies
```bash
pnpm install
```

### 2. Configure environment variables
Copy `.env.example` to `.env` and fill in your local PostgreSQL URL, a random `SESSION_SECRET`, and your free `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey):

```bash
cp .env.example .env
```

Generate a `SESSION_SECRET`:
```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

*(You can also omit `GEMINI_API_KEY` from `.env` and paste it later on the `/connections` page in the UI — it is stored AES-256-GCM encrypted in PostgreSQL.)*

### 3. Push the database schema
```bash
pnpm run db:push
```

### 4. Start the full-stack app in development
```bash
pnpm run dev
```
- Frontend (Vite with `/api` proxy): `http://localhost:5173`
- Backend API (Express): `http://localhost:3001` (`GET /api/healthz`)

### 5. Build & run in production
```bash
pnpm run build
NODE_ENV=production PORT=3000 pnpm run start
```
In production, the Express server serves both `/api/*` and the built React app from `artifacts/outreach-web/dist/public` on a single port.

---

## Testing & Verification

```bash
# Typecheck all packages and libraries
pnpm run typecheck

# Backend unit tests (SSRF, job extraction, recruiter finder, Gemini, Gmail OAuth/Compose, SSE, access control)
pnpm run test

# Database-backed recruiter selection and draft approval tests
pnpm --filter @workspace/api-server run test:recruiter-selection
pnpm --filter @workspace/api-server run test:draft-approval

# Playwright browser UI regression suite (against running Vite frontend on port 5173)
pnpm --filter @workspace/outreach-web run test:browser:types
pnpm --filter @workspace/outreach-web run test:browser

# Regenerate Zod schemas & React Query client after editing lib/api-spec/openapi.yaml
pnpm run codegen
```

---

## Project Structure

- `artifacts/outreach-web` — React 19 + Vite + Tailwind CSS frontend
- `artifacts/api-server` — Express 5 API server, job extractor, free recruiter finder, Gemini client, Gmail OAuth / Compose helper
- `lib/api-spec/openapi.yaml` — OpenAPI 3.1 contract
- `lib/api-zod` — Generated Zod schemas
- `lib/api-client-react` — Generated TanStack React Query hooks
- `lib/db` — PostgreSQL pool and Drizzle ORM schema
- `scripts/dev.mjs` — Local full-stack dev launcher
