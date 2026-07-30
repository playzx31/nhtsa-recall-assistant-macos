# NHTSA Recall Assistant

Windows desktop workflow for sequential, visible NHTSA VIN recall checks and safe XLSX updates.

## What it protects

- The original `.xlsx` workbook is never modified.
- Every row is bound to its normalized VIN and verified against the displayed result VIN before saving.
- Confirmed-zero rows are journaled explicitly; blank cells are never treated as proof of completion.
- Workbook replacements, settings, and progress journals use recoverable atomic writes.
- CAPTCHA, rate controls, VIN mismatches, stale results, timeouts, and layout changes pause or retry safely.
- Electron uses context isolation, a sandboxed renderer, no renderer Node integration, a narrow preload bridge, and schema-validated IPC.

## Local development

Use the pinned Node dependencies and `package-lock.json`:

```powershell
npm.cmd install
npm.cmd test
npm.cmd run typecheck
npm.cmd start
```

Create the packaged app with `npm.cmd run package`. The NSIS installer and one-file portable executable are produced from that Forge package with `npm.cmd run dist:win`.

## NHTSA usage limitation

NHTSA's public consumer lookup is designed for individual VIN searches. Large jobs can be rate-controlled or interrupted. This application performs no concurrent searches and does not bypass CAPTCHA, site protections, or access controls. It is designed to pause safely and to accept an authorized commercial recall-source adapter later.
