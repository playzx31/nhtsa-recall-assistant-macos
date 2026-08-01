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
