# Reynolds Phone Lookup for Mac developer guide

## Isolation boundary

The module remains under `src/reynolds-lookup/` with its own contracts, strict schemas, preload API, `reynolds:` IPC prefix, renderer state, settings, journal, workbook service, automatic discovery, state machine, and offline OCR. Recall Tester and Inventory Scraper do not depend on the Reynolds module.

The Windows project is a separate working tree and branch. The exact Windows source before this port is protected by `baseline/windows-v1.3.9` and `windows-baseline-v1.3.9` in the original repository.

## Guarded macOS input

`main/screen-driver.ts` remains the only input path. It talks over a narrow JSON-line protocol to the bundled Swift helper source at `assets/macos-helper/ReynoldsScreenHelper.swift`. The helper supports only permission checks, window enumeration/focus, bounded capture, Accessibility metadata/value reads, the verified VIN click, Command+A, short text entry, and F5. It has no general shell, filesystem, network, credential, or customer-record API.

The same action budget prohibits result, Phone, and arbitrary clicks. After F5, passive mode blocks VIN input until classification. The exact CGWindow identifier must be foreground before every permitted action.

## Permissions and local recognition

macOS requires user-approved Accessibility and Screen Recording access. The helper prompts through the operating system and refuses capture/input until both permissions are available. The app does not weaken, bypass, or pre-authorize these controls.

The helper enumerates visible Core Graphics windows and augments them with Accessibility titles and controls when available. It normalizes Retina captures to window-point dimensions so the existing client-relative screen profile, OCR geometry, scaling checks, and stale-result fingerprinting remain unchanged. Remote-rendered Reynolds screens fall back to local OCR.

## Preserved state and workbook safety

All state-machine transitions, locked row/VIN identity, one-search budget, exceptional retry qualification, passive result classification, phone validation, row reverification, atomic Excel save, journal resume, and sanitized audit behavior are inherited without classification changes.

## Building

`scripts/build-macos-helper.mjs` compiles arm64 and x86_64 Swift executables with the installed Apple SDK and combines them into one universal helper. Forge copies the helper into the application Resources directory. Electron Builder produces unsigned DMG and ZIP artifacts for each app architecture.

On macOS:

```sh
npm install
npm run build:mac-helper
npm run typecheck
npm test
npm run package:mac:arm64
npm run dist:mac:arm64
```

Use `:x64` on Intel. The CI workflow performs both architecture builds, verifies the universal helper exists and is executable, cold-launches Recall Tester, Inventory Scraper, and Reynolds Phone Lookup, and publishes release assets for version tags.

Synthetic tests and a packaged cold launch do not prove compatibility with a live Reynolds deployment. Final acceptance requires **Test One VIN** and **Test First Five** on an authorized Mac while the actual Search Customers and Vehicles window is visible. Never commit real customer screenshots or data.
