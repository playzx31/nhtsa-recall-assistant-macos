# NHTSA Recall Assistant for Mac

This is the separate macOS edition of the dealership desktop workflow. It preserves the three existing areas: sequential visible NHTSA/Ford VIN campaign checks, the public dealership Inventory Scraper, and the authorized local-screen Reynolds Phone Lookup.

The working Windows application is not modified by this project. Its exact pre-port state is protected in the original repository by the `baseline/windows-v1.3.9` branch and `windows-baseline-v1.3.9` annotated tag.

## Quick launch on macOS

Download the DMG that matches the Mac:

- `arm64` for Apple silicon (M1, M2, M3, M4, and newer)
- `x64` for an Intel Mac

Open the DMG, drag **NHTSA Recall Assistant for Mac** to **Applications**, then Control-click the application and choose **Open** on the first launch. No Node, Terminal, Python, or developer tools are required.

The local build is unsigned until an Apple Developer ID certificate is supplied. macOS may therefore require the Control-click **Open** step.

## Application areas

- **Recall Tester** preserves the verified NHTSA and Ford workflows, row binding, workbook writing, classification, journals, safe pacing, visible dedicated Chrome profiles, CAPTCHA pauses, and resume behavior.
- **Inventory Scraper** preserves the bounded public dealership inventory workflow, Ford-only validation, review/removal, retry labeling, and Recall Tester workbook export.
- **Reynolds Phone Lookup** keeps the same automatic **Search Customers and Vehicles** workflow. It finds the visible Reynolds window, VIN field, results grid, and Phone column; enters one locked VIN; sends F5 once; reads only the Phone column locally; reverifies the Excel row; and saves atomically. There is no point calibration.

## Reynolds permissions on first use

macOS requires explicit user approval before any application can inspect or control another visible application.

1. Open Reynolds, sign in normally, and show **Search Customers and Vehicles**.
2. In this application, open **Reynolds Phone Lookup** and choose **Connect Now Automatically**.
3. Approve **Accessibility** and **Screen Recording** when macOS asks.
4. If macOS opens System Settings, enable **NHTSA Recall Assistant for Mac** or **NHTSA Recall Assistant Screen Helper** under **Privacy & Security**, then quit and reopen the application.

The program does not automate credentials or bypass macOS permissions. Captures and OCR remain on the Mac.

## Safety preserved from Windows

- The original `.xlsx` workbook is never modified.
- Every workbook row remains bound to its normalized VIN.
- Atomic output, progress journals, resume, error reports, Pause, Stop Safely, and overwrite protection are unchanged.
- Reynolds input is restricted to the verified VIN field, Command+A, the 17-character VIN, and F5. Result rows and customer details are never clicked.
- The exact Reynolds window must be foreground and unchanged before input is permitted.
- CAPTCHA, blocked sites, stale results, timeouts, and unfamiliar layouts pause instead of guessing.
- Electron uses context isolation, no renderer Node integration, a narrow typed preload bridge, and schema-validated IPC.
- Chrome remains visible, sandboxed, persistent, and separate from the user's everyday profile.

## Local development on a Mac

```sh
npm install
npm test
npm run typecheck
npm start
```

Build the Apple silicon application and DMG with:

```sh
npm run package:mac:arm64
npm run dist:mac:arm64
```

Use the matching `:x64` commands on Intel. The build script compiles the bundled universal Swift screen helper before packaging. GitHub Actions performs type checking, all tests, packaged cold launches of all three areas, helper verification, and DMG/ZIP creation on both Apple silicon and Intel runners.

Apple signing and notarization credentials are intentionally not stored in the repository. A real Reynolds end-to-end run must be verified on an authorized Mac with its actual Reynolds window visible; synthetic and packaging tests cannot substitute for that workstation check.

Detailed instructions are in the [Inventory Scraper user guide](docs/inventory-scraper-user-guide.md), [Inventory developer guide](docs/inventory-scraper-developer-guide.md), [Reynolds user guide](docs/reynolds-phone-lookup-user-guide.md), [Reynolds developer guide](docs/reynolds-phone-lookup-developer-guide.md), and [baseline recovery guide](docs/baseline-and-recovery.md).

## Site-usage limitation

Public consumer lookup pages can be rate-controlled or interrupted. This application performs no concurrent VIN searches and does not bypass CAPTCHA, site protections, or access controls. It pauses safely when verification or attention is required.
