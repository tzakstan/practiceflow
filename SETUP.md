# Therapist Manager Setup Guide

Therapist Manager runs in **Demo Mode** out of the box (using realistic sample counselling data in Indian Rupees `₹`) so you can test every screen on your phone immediately.

When you are ready to connect your own private Google Sheet, follow these 4 simple steps once—afterward, you never need to open Google Sheets again.

---

## Step 1: Create Your Private Google Sheet

1. Open [Google Sheets](https://sheets.google.com) on a computer and create a **New Blank Spreadsheet**.
2. Name it something private like `PracticeFlow Database`.

---

## Step 2: Add the Backend Script (`Code.gs`)

1. In your new Google Sheet, click **Extensions → Apps Script** in the top menu.
2. Delete any placeholder `function myFunction() {}` text in the editor.
3. Copy the entire contents of `backend/Code.gs` and paste it into the editor.
4. Press **Ctrl + S** (or click the Save icon) and name the project `PracticeFlow API`.
5. In the toolbar dropdown next to **Debug**, make sure **`setupDatabase`** is selected, then click **Run**.
6. Google will ask you to authorize the script:
   - Click **Review Permissions** → choose your Google account.
   - If you see *"Google hasn't verified this app"*, click **Advanced → Go to PracticeFlow API (unsafe) → Allow**.
7. Once it finishes, look at the **Execution Log** at the bottom and copy the line that says:
   `Your API Secret Token: pf_...`
   *(Your 4 tabs — `Enquiries`, `Clients`, `Sessions`, `Payments` — are now created and formatted in `₹` INR!)*

---

## Step 3: Deploy as a Web App

1. In the Apps Script editor, click **Deploy → New deployment** (top right).
2. Click the gear icon next to *Select type* and pick **Web app**.
3. Fill in:
   - **Description:** `PracticeFlow v1`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone` *(requests are still protected by your API Secret Token)*
4. Click **Deploy**, then copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).

---

## Step 4: Connect Therapist Manager & Install on Your Phone

### Option A — Directly inside the App (No Code Editing)
1. Open Therapist Manager and enter the default PIN **`1234`**.
2. Tap the **Settings** gear icon (top right).
3. Switch **Data Source** to **Live Google Sheets**.
4. Paste your **Apps Script Web App URL** and your **API Secret Token**.
5. Tap **Test Google Sheets Connection** to confirm `"Connected! All 4 Google Sheet tabs verified."`.
6. Change your **4-Digit Privacy PIN** from `1234` to your own private PIN, and customize your WhatsApp message templates if desired.
7. Tap **Save Settings**.

### Option B — Hardcode Defaults for Hosting
In `js/config.js`, set:
- `USE_MOCK_DATA: false`
- `APPS_SCRIPT_URL: 'https://script.google.com/macros/s/.../exec'`
- `API_SECRET_TOKEN: 'pf_...'`

---

## Step 5: Host Free on GitHub Pages (Static Hosting)

Because PracticeFlow uses zero build tools, you can deploy the `practiceflow/` folder directly:
1. Create a new GitHub repository (private or public — keep `APPS_SCRIPT_URL` & token blank in `js/config.js` if public, and enter them inside the app Settings on your phone so credentials stay only on your device).
2. Upload the contents of `practiceflow/` (make sure `.nojekyll`, `index.html`, `manifest.json`, `sw.js`, `css/`, `js/`, `assets/` are at the repository root).
3. In your GitHub repository, open **Settings → Pages → Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` / `(root)` → **Save**
4. Open the generated `https://<your-username>.github.io/<repo-name>/` URL on your phone!

### Pin to Your Smartphone Home Screen
- **Android (Chrome):** Tap the install button in the top bar (or Chrome menu `⋮` → **Add to Home screen** / **Install app**).
- **iPhone (Safari):** Tap the **Share** icon → **Add to Home Screen**.

---

## Step 6: Enable Closed-App Phone Notifications (Free Cloudflare Worker)

1. Sign in to [Cloudflare Dashboard](https://dash.cloudflare.com) → **Workers & Pages → Create → Create Worker**.
2. Name it `practiceflow-push`, click **Deploy**, then click **Edit code**.
3. Copy the entire contents of `backend/push-worker.js`, paste it into the Worker editor, and click **Deploy**.
4. *(Optional extra security)* In the Worker's **Settings → Variables and Secrets**, add `RELAY_SECRET` (any random passphrase).
5. Open your Google Sheet → **Extensions → Apps Script** (`Code.gs`):
   - Make sure you have the latest `backend/Code.gs`.
   - Near the top, paste your Worker URL into `PUSH_WORKER_URL` (e.g. `'https://practiceflow-push.<your-name>.workers.dev'`), and `PUSH_RELAY_SECRET` if you set one.
   - Press **Ctrl + S**, select **`setupPushNotifications`** in the toolbar dropdown, and click **Run**.
   - Click **Deploy → Manage deployments → Edit → New version → Deploy**.
6. On your phone: open Therapist Manager (pinned to Home Screen on iPhone, or Chrome/PWA on Android) → open **Settings** → tap **Turn on notifications** → tap **Send me a test**.
   - Once enabled, Therapist Manager sends a **Morning Practice Brief** (~8:00 AM) and per-item **Session / Follow-up Reminders** even when the app is closed!

---

## Troubleshooting Live Sync
- **Sign-in page / HTML error:** In Apps Script **Deploy → Manage deployments → Edit**, ensure **Execute as** is `Me` and **Who has access** is `Anyone`.
- **Editing `Code.gs`:** Always deploy a **New version** under **Manage deployments** after changing `Code.gs`.
- **Weak signal / Offline:** Edits made offline are queued safely on your phone and show a **Sync Now** banner once you're back online.
