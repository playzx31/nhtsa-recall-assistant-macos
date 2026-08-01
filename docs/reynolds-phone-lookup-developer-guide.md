# Reynolds Phone Lookup developer guide

## Isolation boundary

The module lives under `src/reynolds-lookup/` with its own contracts, strict Zod schemas, preload API, `reynolds:` IPC prefix, renderer state, settings, journal, workbook service, automatic screen discovery, state machine, and OCR service. Its renderer API is `window.reynoldsLookup`; it does not extend the recall or inventory APIs.

User data is stored under `<Electron userData>/reynolds-phone-lookup/`. Windows automation/OCR modules are dynamically imported during Reynolds registration, and the OCR worker remains unloaded until recognition is requested. Existing Recall Tester and Inventory Scraper engines are not Reynolds dependencies.

## State and transaction safety

`shared/state-machine.ts` defines explicit transitions. A phone write is reachable only through `VERIFY_WORKBOOK_ROW -> WRITE_PHONE -> SAVE`. `NO_RECORD` and `FOUND_NO_PHONE` cannot transition to `RETRY_SEARCH`.

Each transaction locks job/transaction IDs, output, worksheet, row, normalized VIN, Search count, previous-result fingerprint, automatically discovered screen-profile identity, and workflow state. The next record starts only after the current terminal state and durable journal/audit save.

## Guarded input and action budget

`main/screen-driver.ts` is the only input path. Its hidden Windows PowerShell child has a narrow JSON-line protocol in `native-helper-script.ts`. The driver exposes VIN replacement and F5, not arbitrary clicks. Result, Phone, and other targets fail the action-budget guard. After F5, passive mode blocks VIN input until classification. Foreground handle and target bounds are checked before permitted input.

Normal Search budget is one. A strictly qualified exceptional retry raises the absolute maximum to two. The planned count is persisted before dispatch so a crash cannot create an untracked duplicate.

## Automatic discovery, capture, and DPI

The helper requests per-monitor-v2 DPI awareness, enumerates visible windows, and returns client origin, size, title, handle, and DPI. It also reads Windows UI Automation metadata when Reynolds exposes it. `main/auto-discovery.ts` combines that metadata with local OCR word boxes to verify the ERA-IGNITE indicator and page title, locate the VIN label/field, distinguish the customer-grid `Phone` header from Search Criteria `Phone#`, and bound the phone-only crop before the adjacent `Type` column.

The generated client-relative screen profile is replaced automatically on every connection/run; no user points are stored. A standard accessible Edit control is preferred. The visual-anchor fallback focuses a conservative area immediately to the right of the verified VIN label, and the VIN must still be read back exactly before F5 is allowed. The driver rejects window-size changes above two percent, DPI changes above two units, out-of-bounds regions, and focus points outside the verified VIN region.

Capture uses `Graphics.CopyFromScreen` for only the requested region and returns PNG bytes over the local pipe. Normal work stores no screenshots.

## Offline OCR

`main/ocr.ts` uses pinned `tesseract.js` and bundled English trained data. Model, worker, and core paths resolve from `app.asar.unpacked`; no network is used. The worker is reused and terminated at shutdown.

VIN recognition uses a VIN whitelist. Phone recognition uses two page-segmentation modes and a restricted character set. Both passes must agree on the same complete ten-digit number above the threshold. Type markers/punctuation are normalized; unreadable digits are not guessed.

## Stale-result and workbook safety

Before F5 the results crop is hashed. A result requires a changed fingerprint, consecutive stable captures, recognized Phone header, and no loading state. The exact no-record message is handled separately. A changed-but-unstable result pauses; an unchanged result can reach the single exceptional retry only after VIN/page reverification.

`main/workbook.ts` redetects rich-text/case-insensitive headers, copies the source, and writes only the mapped `PHONE NUMBER` cell. Before writing it reopens the output and rechecks the locked VIN. The phone is a string and cell style is preserved. `.writing`/`.backup` files provide atomic recovery. Sanitized audits never contain complete phones or customer identity.

## Packaging and tests

Forge includes/unpacks Tesseract, OCR core, English data, and worker dependencies. The Windows helper uses built-in PowerShell with no visible console or separate runtime installation.

Run `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run package`, then `npm.cmd run dist:win`. Synthetic fixtures belong under `tests/reynolds-lookup/`; never commit real customer pixels/data. Live verification must occur on an authorized Reynolds workstation and must not be claimed from synthetic tests.
