# NHTSA Recall Assistant

Windows desktop workflow for sequential, visible NHTSA or Ford VIN campaign checks and safe XLSX updates.

## What it protects

- The original `.xlsx` workbook is never modified.
- Every row is bound to its normalized VIN and verified against the displayed result VIN before saving.
- Confirmed-zero rows are journaled explicitly; blank cells are never treated as proof of completion.
- Workbook replacements, settings, and progress journals use recoverable atomic writes.
- CAPTCHA, rate controls, VIN mismatches, stale results, timeouts, and layout changes pause or retry safely.
- Electron uses context isolation, a sandboxed renderer, no renderer Node integration, a narrow preload bridge, and schema-validated IPC.
- Dedicated Google Chrome launches force the Chromium sandbox on, omit `--no-sandbox`, and verify the browser's actual command line before opening a recall site. An unsafe launch is closed and refused; the app does not fall back to Edge.

## Recall sources

- **NHTSA** preserves the original verified Manufacturer Recall Number workflow and writes `Recalls` and `Advance Notice` using `; ` separators.
- **Ford VIN Lookup** uses Ford's public recall page, verifies the displayed VIN, clicks every VIN-specific Safety and Environmental Recall and Customer Satisfaction Program card, and reads only each selected panel's dedicated `Campaign` field.
- After a Ford VIN is verified and returned for safe workbook saving, the next lookup fully reloads Ford's page before clearing the search field and entering another VIN. Ford may keep the old result visible below the refreshed form, but it is ignored unless a newly loaded result matches the next row's expected VIN.
- Ford keeps the campaign code before `/`, writes Ford categories using `, ` separators, and never reads or clicks the general `Recent Recalls` section.
- A Ford safety campaign is Advance Notice only when the selected panel's structured availability region says recall service or required parts are not currently available. `Recall incomplete` alone remains a normal recall.
- Ford runs in one visible Chrome session for the whole batch. A dedicated persistent profile under the application's Windows user-data folder retains Ford cookies and the user's one-time location choice without touching their everyday Chrome profile.
- Ford location permission is never blocked, dismissed, or spoofed by the automation. If Chrome asks, the user can choose **Allow** once and the dedicated profile retains that decision.
- Ford troubleshooting pages trigger a limited cooldown, refresh, and one same-session retry. A failed retry is handled by the existing error journal rather than starting extra browsers or looping indefinitely.

The workbook must contain `VIN`, `Recalls`, and `Advance Notice`. Ford mode additionally requires `Customer Satisfaction`. Headers are trimmed, matched case-insensitively, and may appear within the first 25 worksheet rows.

## Local development

Use the pinned Node dependencies and `package-lock.json`:

```powershell
npm.cmd install
npm.cmd test
npm.cmd run typecheck
npm.cmd start
```

Create the packaged app with `npm.cmd run package`. The NSIS installer and one-file portable executable are produced from that Forge package with `npm.cmd run dist:win`.

## Site-usage limitation

Public consumer lookup pages are designed for individual VIN searches. Large jobs can be rate-controlled or interrupted. This application performs no concurrent searches and does not bypass CAPTCHA, site protections, or access controls. It pauses safely when verification or site attention is required.
