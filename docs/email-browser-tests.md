# Email workspace — browser tests (mocked)

`e2e/email-workspace.browser.mjs` drives the admin Email workspace in a real browser.
It is a **mocked run**: every `/api/auth/*` and `/api/admin/email/*` response is served by
Playwright route handlers with synthetic accounts and messages. No real mailbox, admin session,
backend or email is used, and production code contains no test bypass.

## Run

```bash
npm run build
npm start                                   # or: npx next start -p 3000
CHROME_PATH="/path/to/chrome" BASE_URL=http://127.0.0.1:3000 npm run test:email:browser
```

Optional environment:

| Variable | Default | Purpose |
|---|---|---|
| `BASE_URL` | `http://127.0.0.1:3000` | Running production build |
| `CHROME_PATH` | (required) | Local Chrome / Chromium / Edge executable (`playwright-core` downloads no browser) |
| `SCREENSHOT_DIR` | `<os tmp>/email-browser-shots` | Screenshots + `results.json` (keep outside the repo) |
| `VP` | all five | JSON list of viewports, e.g. `[[1440,900]]` |
| `THEMES` | `light,dark` | Themes to run |

Public pages still render server-side; point `API_URL_INTERNAL` at a local mock backend when
building if no backend is available.

## Coverage

Viewports 1920, 1440, 1280, 768 and 390 px, light and dark (dark is applied via `data-theme`).
Checks: unified list, 176 px sidebar, no horizontal overflow, independent list and reader scroll,
selected-row highlighting, desktop side-by-side vs mobile full-screen reader and back navigation,
sanitized HTML (script not executed, remote image blocked), attachments, Reply / Reply all /
Forward composer prefill, account switching, re-authentication status dot, folder delete
confirmation, Compose, Add Account dialog (password toggle, Test connection), Settings page, and
visible controls without an accessible name. Console errors and HTTP ≥ 400 responses are reported.

Exit code is non-zero when any check fails.
