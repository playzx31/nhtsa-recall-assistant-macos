# Protected baseline and recovery

The last working recall-only release was protected before Inventory Scraper implementation.

- Baseline version: `1.1.6`
- Baseline commit: `7de4c42617d7d8ea7ee9b145dfc0657859795eb5`
- Local annotated tag: `baseline-v1.1.6-pre-inventory-scraper`
- Development branch: `agent/inventory-scraper-v120`
- Existing GitHub v1.1.6 release: left untouched

A source archive was also created outside the repository:

`outputs/NHTSA Recall Assistant v1.1.6 Baseline Source 2026-07-31.zip`

SHA-256:

`48999035090FE7C0B7DF7945CD8D6FB6BEB0E7A650A686D01B1C891A1507CB2F`

To inspect the old code without disturbing current work, create a separate directory from the tag:

```powershell
git worktree add ..\nhtsa-recall-assistant-v116 baseline-v1.1.6-pre-inventory-scraper
```

Do not reset or overwrite the working branch to recover the baseline. The tag, historical release, source archive, or separate worktree can be used independently. The archive hash should be checked before relying on a transferred copy.

## Pre-Reynolds v1.2.1 baseline

The exact working application was protected again before Reynolds Phone Lookup implementation.

- Baseline version: `1.2.1`
- Baseline commit: `fff42c9741dcfe8ea99105c9d6031788020f12c2`
- Local annotated tag: `baseline-v1.2.1-pre-reynolds-phone-lookup`
- Baseline tests: 82/82 passed across 12 files
- Baseline type check: passed
- Rollback installer: `outputs/NHTSA Recall Assistant Quick Launch Setup v1.2.1.exe`
- Published rollback release: `https://github.com/playzx31/vin-recall-look-up-/releases/tag/v1.2.1-windows-quick-launch`

The v1.2.1 tag and release remain unchanged. Use the installer for immediate rollback, or create a separate worktree from the tag to inspect source without overwriting Reynolds work.

## Pre-automatic-discovery v1.3.0 baseline

The original twelve-point Reynolds calibration build was committed and protected before replacing calibration with automatic screen discovery.

- Baseline version: `1.3.0`
- Baseline commit: `65d1f039da00499b9f4a76409f070c669f52ae86`
- Local annotated tag: `baseline-v1.3.0-manual-calibration`
- Baseline tests: 102/102 passed across 16 files
- Baseline type check: passed
- Rollback installer: `outputs/NHTSA Recall Assistant Quick Launch Setup v1.3.0.exe`

This tag is local and has not been published. It provides an exact source rollback if automatic Reynolds discovery needs to be compared with or reverted to the manual-calibration build.

## Windows baseline before the separate macOS port

The complete working Windows application was protected before any macOS-specific file was changed.

- Windows baseline version: `1.3.9`
- Windows baseline commit: `b7bf5a6`
- Protected branch: `baseline/windows-v1.3.9`
- Annotated tag: `windows-baseline-v1.3.9`
- macOS working directory: `work/nhtsa-recall-assistant-macos`
- macOS development branch: `agent/macos-v140`

The original `work/nhtsa-recall-assistant` working tree remains the Windows project. Do not merge macOS native-helper or packaging changes into it. If the Mac port fails, the Windows branch and annotated tag can be checked out in a separate worktree without overwriting either application.
