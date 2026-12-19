# Deployment & PWA Hosting Guide — TAQVION HMS

This guide covers building and hosting the TAQVION HMS static Progressive Web App (Vite + React + Workbox) on Vercel or any static CDN, configuring environment variables safely, and installing the PWA on Android, iOS, and Desktop devices.

---

## 1. Production Build Verification

```bash
npm install
npm run lint     # tsc --noEmit (0 errors)
npm test         # tsx --test tests/*.test.ts (66/66 passing)
npm run build    # outputs dist/ including Workbox sw.js and PWA icons
```

Output directory: `dist/` (copied assets + code-split chunks + Workbox `sw.js` & `manifest.webmanifest`).

---

## 2. Static Hosting on Vercel (Recommended for Demo/Staging)

### Project Settings
- **Framework Preset**: `Vite`
- **Build Command**: `npm run build`
- **Output Directory**: `dist`
- **Install Command**: `npm install`

### `vercel.json` (SPA Routing & Recommended Security Headers)
Because TAQVION HMS uses client-side `react-router-dom` routes (`/patients`, `/opd`, `/portal`, etc.) and enforces strict CSP-friendly hygiene (no inline scripts or `eval`), configure `vercel.json` at the repository root:

```json
{
  "rewrites": [
    { "source": "/(.*)", "destination": "/index.html" }
  ],
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "SAMEORIGIN" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        {
          "key": "Content-Security-Policy",
          "value": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self';"
        }
      ]
    },
    {
      "source": "/sw.js",
      "headers": [
        { "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }
      ]
    }
  ]
}
```

> **Note**: Other static hosts (Netlify `_redirects`: `/* /index.html 200`, Cloudflare Pages, or Nginx `try_files $uri /index.html;`) work identically. Always serve over **HTTPS** so Service Workers (`sw.js`) and Web Crypto `AES-GCM-256` offline encryption (`window.crypto.subtle`) activate properly (`localhost` also enables secure-context APIs for local testing).

---

## 3. Environment Variables (`.env.example`)

See `/.env.example`:

| Variable | Scope | Purpose | Security Rule |
|---|---|---|---|
| `GEMINI_API_KEY` | **Server-side only** | Live Gemini API proxy (`/api/v1/ai/*`) when moving beyond `MockAssistiveAiProvider` | **NEVER prefix with `VITE_`** and never bundle into browser JavaScript. |
| `APP_URL` | **Server / Hosting** | Canonical deployment origin (`https://hms.example.in`) for OAuth callbacks & deep links | Set per environment (staging/prod). |

- When running strictly as a static browser demo without a backend server, omit `GEMINI_API_KEY` — `src/ai/provider.ts` automatically runs the clearly labelled `MockAssistiveAiProvider` with zero external network calls or secret leakage.

---

## 4. PWA Offline Behaviour & Installation Steps

The PWA manifest (`vite.config.ts`) configures `display: "standalone"`, `start_url: "/"`, `theme_color: "#020B2D"`, `background_color: "#F5F7FA"`, and Workbox `autoUpdate` precaching for offline-tolerant OPD & Billing (`localStorage` + `AES-GCM-256` encrypted sync queue).

### Android (Google Chrome / Edge)
1. Open the deployed HTTPS URL in **Chrome**.
2. Tap the **Install TAQVION HMS** prompt banner or open Chrome Menu (`⋮`) -> **Add to Home screen / Install app**.
3. Confirm **Install**. Launch from the Android home screen for full-screen standalone Patient Portal or OPD/Billing station use.

### iPhone / iPad (iOS / iPadOS Safari)
1. Open the deployed HTTPS URL in **Safari** (required on iOS for PWA installation).
2. Tap the **Share** icon (`⎋`) -> scroll down -> tap **Add to Home Screen**.
3. Tap **Add**. Launch **TAQVION HMS** from the home screen without Safari chrome.

### Desktop (Windows / macOS Chrome or Microsoft Edge)
1. Open the HTTPS URL in Chrome or Edge.
2. Click the **Install** icon inside the right side of the browser address bar (or Menu -> **Cast, save, and share -> Install page as app**).
3. Pin to taskbar/dock for reception kiosks, lab stations, and doctor desktops.

---

## 5. Cloud Backend Deployment (Django REST Framework + PostgreSQL 16 RLS)

The production backend lives in `/backend/` and implements the full `/api/v1/*` contract with **PostgreSQL 16 Row-Level Security**, global `users` identity separated from hospital `memberships`, Argon2 password hashing, JWT revocation, and append-only chained `audit_events`.

### 5.1 Environment Setup
```bash
cp backend/.env.example backend/.env
# Generate a strong secret and set real PostgreSQL credentials (never commit .env):
#   DJANGO_SECRET_KEY=<random-64-char-hex>
#   POSTGRES_PASSWORD=<strong-password>
#   DJANGO_ALLOWED_HOSTS=api.yourhospital.in
#   CORS_ALLOWED_ORIGINS=https://hms.yourhospital.in
```

### 5.2 Start PostgreSQL 16 + Django API with Docker Compose
```bash
cd backend
docker compose up -d --build
# sql/001_schema_and_rls.sql runs automatically on first volume initialization.
```

### 5.3 Safe Migration of Existing `taqvion_hms_db_v11` Browser Data
1. In the web app, open **Admin -> Setup Checklist -> Cloud Database Backup & Idempotent Migration** and click **Download Full Backup JSON** (never clears `localStorage`).
2. Dry-run validate the export file on the backend server:
   ```bash
   python manage.py import_taqvion_export --input /path/to/backup.json --dry-run
   ```
3. Run the idempotent, resumable import with checkpoint & reconciliation report:
   ```bash
   python manage.py import_taqvion_export \
     --input /path/to/backup.json \
     --checkpoint /var/lib/taqvion/import.ckpt.json \
     --report /var/lib/taqvion/reconciliation.json
   ```
4. Point the Node web server (`server.ts`) to Django by setting `DJANGO_BACKEND_URL=http://127.0.0.1:8000` (when unset, `server.ts` runs its built-in atomic transactional store at `.data/` with live SSE multi-device sync).

### 5.4 Rollback Procedure
- **Before cutover**: `localStorage` key `taqvion_hms_db_v11` is untouched; unset `DJANGO_BACKEND_URL` to revert instantly.
- **After server-side import**: Every `/api/v1/migration/import` run saves a timestamped snapshot in `.data/backups/pre-migration-rev*.json`. Restore by stopping the server, copying the snapshot back to `.data/taqvion_server_db.json`, or restoring the latest `pg_dump` backup for PostgreSQL.

