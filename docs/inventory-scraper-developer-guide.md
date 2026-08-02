# Inventory Scraper developer guide

## Isolation boundary

The add-on lives under `src/inventory-scraper`. The existing recall job engine, workbook writer, Ford/NHTSA extraction, recall journals, recall settings, and classification modules are not imported by the scraper, except that the exporter calls the existing read-only `WorkbookService.inspect`/`records` contract to prove that its generated workbook can be consumed by Recall Tester.

The cross-platform package icon is an original, neutral vehicle-search mark under `assets/`; it contains no manufacturer or government logo.

Three shell integration points are intentionally small:

- `src/main/main.ts` registers and shuts down the scraper module.
- `src/main/preload.ts` exposes a distinct typed `inventoryScraper` bridge.
- `src/renderer/App.tsx` adds the navigation tab and mounts the scraper view as a sibling of Recall Tester.

Both application areas stay mounted while switching tabs so unrelated UI state is not discarded.

## Data flow

1. Renderer input is schema-validated in the Electron main process.
2. URL normalization rejects non-HTTP protocols, credentials, local names, private/link-local/multicast IPs, and DNS resolutions to private networks.
3. `InventoryJobEngine` processes submitted sites sequentially and persists a versioned, scraper-only journal after every site.
4. `DealershipCrawler` reuses one Chrome process, creates an isolated browser context for each dealership, and reuses a scraper-only storage-state file for ordinary public cookie choices.
5. Discovery prioritizes filtered used-Ford routes, clears exploratory links when the correct inventory branch is found, bounds homepage discovery, and then follows only legitimate pagination or needed detail pages.
6. `InventoryAdapterRegistry` runs structured-data and generic-listing adapters over bounded page snapshots and captured public JSON responses.
7. Vehicle candidates pass through the unchanged recall VIN validator plus Ford make, year, model, placeholder, sanitization, and deduplication checks.
8. The review UI controls the `included` flag. Export writes a temporary XLSX, re-imports it through `WorkbookService`, and atomically renames it only after compatibility validation.

## Vehicle and workbook contract

`InventoryVehicle` is the normalized validated record. Recall-ready records require a valid normalized 17-character VIN, explicit Ford make evidence, a valid model year, and a nonblank model. Optional fields include trim, stock number, condition, mileage, colors, price, body style, drivetrain, engine, transmission, dealership, source pages, collection time, extraction method, warnings, and conflicts.

Duplicates are keyed by normalized VIN. The most complete record with the strongest source method wins; missing values are filled from the other record, source URLs are combined, and conflicting values remain visible for review.

The first exported worksheet must remain `Inventory` with this exact order:

1. `location`
2. `vin`
3. `unit number`
4. `model`
5. `year`
6. `recalls`
7. `advance notice`
8. `customer satisfaction`

Recall result columns are intentionally blank. VINs and stock numbers are text. Do not insert columns ahead of or inside this contract without updating and validating the Recall Tester importer first.

The separate `Used Ford List` worksheet presents `vin`, `vehicle`, `year`, and `mileage` without changing the Recall Tester contract.

## Security boundaries

- Remote pages never load inside the privileged Electron renderer.
- Renderer IPC is narrow and validated with Zod.
- No renderer API exposes arbitrary paths, shell commands, or filesystem access.
- Navigations and public JSON/XHR capture are bounded. Images, media, and fonts are blocked to reduce resource use.
- Third-party popup pages and nonessential cross-site frames are closed or blocked. Ordinary DOM marketing/cookie overlays are dismissed through visible controls; human-verification content is never dismissed.
- The crawler does not authenticate, solve CAPTCHA, spoof identity/location, or bypass access controls.
- Local, private, link-local, multicast, `file:` and credential-bearing addresses are rejected before navigation; requests are checked again at the browser routing boundary.
- HTML and JSON stay in bounded plain snapshots. Prototype-sensitive keys are skipped during structured traversal.
- Spreadsheet strings have illegal controls removed, are length-limited, and formula prefixes are escaped.
- Output filenames are sanitized and output writes are confined to a folder chosen by the main-process file dialog.

## Add a platform adapter

Implement `InventoryAdapter` in `src/inventory-scraper/main/adapters`, consuming only a `PageSnapshot` plus `AdapterContext`. Return vehicle candidates with source evidence and a stable method. Register it in `InventoryAdapterRegistry`; do not give it Electron, Node shell, cookie, or unrestricted network access. Add sanitized fixtures for success, missing fields, malformed data, duplicates, and mixed makes before trying a live dealership.

Fixtures must use invented dealership names and public-shaped data, contain no cookies or credentials, and run entirely offline. Live validation is a separate, small, user-approved step.

## Regression checks

On Windows:

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run package
npm.cmd run dist:win
```

On macOS:

```bash
npm run typecheck
npm test
npm run package:mac:arm64   # or package:mac:x64
npm run dist:mac:arm64      # or dist:mac:x64
```

Cold-launch the packaged app, verify Recall Tester first, then switch to Inventory Scraper. Use local fixtures for automated coverage. Live tests must use a small set of user-approved public dealership URLs and conservative pacing. Never describe macOS as verified until the macOS package and smoke tests actually pass on a Mac.
