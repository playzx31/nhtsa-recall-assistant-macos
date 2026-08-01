# NHTSA Recall Assistant

Desktop workflow with three isolated areas: sequential visible NHTSA/Ford VIN campaign checks, a public dealership Inventory Scraper, and an authorized local-screen Reynolds Phone Lookup.

## Quick launch on Windows

The current local v1.3.3 handoff provides a versioned installer and portable executable. Double-click the installer and finish setup; no command prompt or developer tools are required. The published [v1.2.1 Windows Quick Launch release](https://github.com/playzx31/vin-recall-look-up-/releases/tag/v1.2.1-windows-quick-launch) remains the published rollback installer until a newer release is explicitly requested. The exact pre-change v1.3.0 source is protected by the local `baseline-v1.3.0-manual-calibration` tag, v1.3.1 automatic discovery is protected by `local-v1.3.1-automatic-reynolds`, and the prior v1.3.2 grid-verification build is protected by `local-v1.3.2-reynolds-phone-grid-fix`.

## Application areas

- **Recall Tester** is the existing VIN campaign workflow. Its row binding, workbook writing, recall classification, journal, and browser behavior remain separate from the scraper.
- **Inventory Scraper** accepts one or more public dealership website addresses, makes a bounded sequential inventory-discovery attempt, retains only validated Ford VIN records, supports review/removal, and exports a workbook that the Recall Tester can open without manual column editing.
- **Reynolds Phone Lookup** is a Windows-only automatically located workflow for an authorized open ERA-IGNITE **Search Customers and Vehicles** screen. It detects the VIN field/results grid/Phone column itself, enters one locked workbook VIN, sends F5 once, clicks no result, passively recognizes only the Phone column locally, reverifies the Excel VIN, and atomically writes the phone as text. No point calibration is required.

The scraper is deliberately conservative. A blocked, timed-out, incomplete, or unfamiliar site is reported as such; it is never described as a successful zero-inventory scrape. It does not sign in, bypass CAPTCHA, evade access controls, or use private endpoints.

## What it protects

- The original `.xlsx` workbook is never modified.
- Every row is bound to its normalized VIN and verified against the displayed result VIN before saving.
- Confirmed-zero rows are journaled explicitly; blank cells are never treated as proof of completion.
- Workbook replacements, settings, and progress journals use recoverable atomic writes.
- CAPTCHA, rate controls, VIN mismatches, stale results, timeouts, and layout changes pause or retry safely.
- Electron uses context isolation, no renderer Node integration, a narrow preload bridge, and schema-validated IPC. The renderer starts sandboxed; on Windows installations where Chromium reports the known child-process launch failure, the app automatically relaunches once in a local-UI compatibility mode. Remote recall websites are never loaded into that renderer.
- Reynolds uses a separate namespaced preload/IPC API, journal, workbook service, settings, renderer state, and guarded Windows helper. Phone OCR and screen pixels never leave the computer.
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

On macOS, use `npm run package:mac:arm64` and `npm run dist:mac:arm64` on an Apple Silicon build host, or the matching `:x64` scripts on an Intel build host. A macOS build is not considered verified until it has been built and smoke-tested on macOS. Apple signing and notarization credentials are intentionally not stored in this repository.

Detailed instructions are in the [Inventory Scraper user guide](docs/inventory-scraper-user-guide.md), [Inventory developer guide](docs/inventory-scraper-developer-guide.md), [Reynolds user guide](docs/reynolds-phone-lookup-user-guide.md), [Reynolds developer guide](docs/reynolds-phone-lookup-developer-guide.md), and [baseline recovery guide](docs/baseline-and-recovery.md).

## Site-usage limitation

Public consumer lookup pages are designed for individual VIN searches. Large jobs can be rate-controlled or interrupted. This application performs no concurrent searches and does not bypass CAPTCHA, site protections, or access controls. It pauses safely when verification or site attention is required.
