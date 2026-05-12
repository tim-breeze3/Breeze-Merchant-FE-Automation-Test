# Breeze Bot Tester — Web App

Deployable Next.js web app that runs automated Breeze Payments API tests via
**Browserless** (managed Chrome), streams live logs over SSE, and saves
**.webm screen recordings directly to your Google Drive**.

---

## Architecture

```
Browser (Next.js frontend)
    ↕  SSE stream (live logs + results)
Vercel (Next.js API route — /api/run)
    ↕  WebSocket (Playwright over CDP)
Browserless.io (managed Chromium + recording)
    ↕  Google Drive API
Google Drive (dated folder per run, .webm per test)
```

---

## Quick deploy to Vercel

```bash
# 1. Clone and install
git clone <your-repo>
cd breeze-bot-tester-web
npm install

# 2. Configure environment
cp .env.example .env.local
# Fill in all values (see setup guide below)

# 3. Deploy
npx vercel --prod
```

---

## Environment variables

Set these in Vercel → Project → Settings → Environment Variables,
or in `.env.local` for local development.

| Variable | Required | Description |
|---|---|---|
| `BROWSERLESS_TOKEN` | ✅ | From [browserless.io/dashboard](https://browserless.io/dashboard) |
| `BREEZE_API_KEY` | ✅ | Breeze sandbox API key |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | ✅ | Full service account JSON (one line) |
| `GOOGLE_DRIVE_FOLDER_ID` | ✅ | ID of the Drive folder for recordings |
| `BREEZE_WEBHOOK_SECRET` | Optional | For webhook signature verification |
| `SITE_USER` | Optional | Login username for gated sites |
| `SITE_PASSWORD` | Optional | Login password for gated sites |
| `LOGIN_URL` | Optional | Override login page URL |
| `LOGIN_USER_SELECTOR` | Optional | CSS selector for username field |
| `LOGIN_PASS_SELECTOR` | Optional | CSS selector for password field |
| `LOGIN_SUBMIT_SELECTOR` | Optional | CSS selector for submit button |

---

## Google Drive setup (one-time, ~5 minutes)

### 1. Create a Google Cloud project
- Go to [console.cloud.google.com](https://console.cloud.google.com)
- Create a new project (or use an existing one)
- Enable the **Google Drive API**

### 2. Create a Service Account
- IAM & Admin → Service Accounts → Create Service Account
- Name it something like `breeze-bot-recorder`
- Skip role assignment (not needed)
- Click the account → Keys → Add Key → JSON
- Download the JSON file

### 3. Add to environment
Paste the entire JSON file contents as `GOOGLE_SERVICE_ACCOUNT_JSON` (must be one line):
```bash
GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"...","private_key":"..."}
```

### 4. Share your Drive folder
- Create a folder in Google Drive called `Breeze Bot Recordings` (or any name)
- Right-click → Share → paste the service account email
  (looks like `breeze-bot-recorder@your-project.iam.gserviceaccount.com`)
- Give it **Editor** access
- Copy the folder ID from the URL:
  `drive.google.com/drive/folders/`**`1ABC123XYZ`** ← this part
- Set `GOOGLE_DRIVE_FOLDER_ID=1ABC123XYZ`

That's it — recordings will appear in dated subfolders automatically:
```
📁 Breeze Bot Recordings/
  📁 2026-05-11/
    📹 t1-visa-success-us-14h32m.webm
    📹 t3-mastercard-3ds2-challenge-14h35m.webm
    📹 FAILED-t7-create-customer-tier-1-kyc-14h38m.webm
```

---

## Browserless setup

1. Sign up at [browserless.io](https://browserless.io)
2. Copy your API token from the dashboard
3. Set `BROWSERLESS_TOKEN=your_token`

The Starter plan ($50/mo) gives 10,000 units/month.
Each test is typically 1–3 units (1 unit = 30 seconds of browser time).
A full 8-test run uses roughly 8–20 units.

---

## How recordings work

Each test gets its own recording:
1. Bot connects to Browserless with `record=true`
2. Before each test: `Browserless.startRecording`
3. Test runs (card fills, iframe interactions, 3DS flows)
4. After each test: `Browserless.stopRecording` → returns `.webm` buffer
5. Buffer is uploaded to Google Drive via service account
6. Drive link returned in test result → click ▶ in the UI to watch inline

Failed tests are always recorded regardless of the `videoMode` setting
(they're the most useful ones to watch).

---

## Vercel deployment notes

- Uses `runtime = 'nodejs'` — edge runtime does not support Playwright
- `maxDuration = 300` (5 minutes) requires **Vercel Pro** plan
- On the free Hobby plan, functions time out at 10 seconds — not enough for a full run
- Alternative: deploy to **Railway**, **Render**, or **Fly.io** with no timeout limits

### Railway (no timeout limits, recommended alternative)
```bash
railway login
railway init
railway up
railway variables set BROWSERLESS_TOKEN=... BREEZE_API_KEY=... # etc
```

---

## Local development

```bash
npm run dev
# Open http://localhost:3000
```

Make sure `.env.local` is filled in. The app hits the real Browserless
and real Google Drive even in development.

---

## Payout test card

All payout tests use a single card: **`4000 0566 5566 5556`** (Visa push-to-card, sandbox)

## Pay-in test cards

| Card | Outcome |
|---|---|
| `4000020000000000` | ✅ Visa US success |
| `4242424242424242` + amount=101 | ❌ Visa fail |
| `5385308360135181` | 🔐 Mastercard 3DS |
| `372688581899681` | 🔐 Amex 3DS |

**3DS simulator password:** `Checkout1!`
