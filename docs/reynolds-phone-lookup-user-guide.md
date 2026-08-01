# Reynolds Phone Lookup user guide

Reynolds Phone Lookup is an isolated Windows-only area inside NHTSA Recall Assistant. It reads VINs from a protected `.xlsx` copy, performs one authorized VIN search at a time on Reynolds **Search Customers and Vehicles**, passively reads only beneath the **Phone** column, and writes a validated phone number into the same row's `PHONE NUMBER` cell.

It never logs in for you, opens a customer, clicks a result row, copies customer details, or sends screenshots to an outside service.

## Install and open

1. Double-click `NHTSA-Recall-Assistant-Setup-1.3.1-x64.exe`.
2. If Windows SmartScreen appears for the unsigned local build, choose **More info**, verify the filename, and choose **Run anyway** only if the file came from the trusted project handoff.
3. Finish the installer. Use the Desktop or Start Menu shortcut.
4. Confirm the version badge shows `v1.3.1` and choose **Reynolds Phone Lookup**.

No terminal, Node, Python, OCR installation, or development tools are required.

## Prepare Reynolds manually

1. Log in to Reynolds normally. The app does not automate credentials, MFA, or permissions.
2. Navigate to **Search Customers and Vehicles** and stay on that screen.
3. Confirm the upper-left indicator contains `(SVC - No Appointment Read) - ERA - IGNITE - 01/01`.
4. Keep the Search Criteria area, `VIN` field, **Search (F5)**, customer results grid, and **Phone** header visible.
5. Return to the Reynolds tab. Starting **Test One VIN** connects automatically; **Connect Now Automatically** is available as an optional preflight check.

## Automatic screen detection

There is no point-by-point calibration. When the Reynolds tab opens or a run starts, the application brings the authorized ERA-IGNITE window forward briefly and locally identifies:

- The ERA-IGNITE connection indicator
- **Search Customers and Vehicles**
- The `VIN` label and adjacent input field
- The customer results grid
- The `Phone` header and the narrow data area ending before `Type`

Windows accessibility information is preferred. If Reynolds does not expose the input as an accessible control, local OCR screen anchors locate it visually. Nothing is clicked during detection. If any required anchor is missing or ambiguous, the application pauses without sending a VIN. If the Reynolds window size or display scaling changes during a run, pause and choose **Reconnect Automatically**.

## Prepare the workbook

The selected worksheet must contain `VIN` and `PHONE NUMBER`. Headers are matched case-insensitively after whitespace normalization and may appear within the first 25 rows. Recall columns are not required.

Close the workbook in Excel before starting. The application creates a timestamped `-phone-results-...xlsx` copy, a separate `-phone-audit-...csv`, and a private Reynolds journal. It never changes the original file. Existing phone cells are preserved unless **Allow overwrite** is explicitly selected.

## Run safely

1. Select the `.xlsx` workbook and confirm the worksheet/mapping.
2. Choose an output folder.
3. Begin with **Test One VIN**, then **Test First Five**.
4. Use **Start Full Run** only after those controlled tests are satisfactory.

Do not use the mouse or keyboard while a run is active. Normal per-VIN input is limited to focusing the automatically located VIN box, selecting/replacing the VIN, visually verifying it, and sending F5 exactly once. No input is sent while the result is classified. The result row and Phone cell are never clicked.

## Result meanings

- **FOUND_PHONE** — two local passes agreed on one complete number; it was written as text.
- **MULTIPLE_RESULTS** — the first confidently validated phone in visual row order was used and audited.
- **NO_RECORD** — the exact stable no-record message appeared; the cell stays blank and Search is not repeated.
- **FOUND_NO_PHONE** — a stable result existed but Phone was blank; the cell stays blank.
- **PHONE_UNREADABLE / PHONE_AMBIGUOUS** — confidence was low or passes disagreed; nothing is written and the job pauses.
- **SYNC_ERROR** — the locked workbook row/VIN changed; nothing is written.

The normal Search count is one. One exceptional second F5 is allowed only when the first action appears not to have registered, the result never changed, the same VIN is still visible, no result/no-record state appeared, and the timeout expired. A third Search is impossible.

## Pause, resume, stop, and recovery

- **Pause** reaches a safe saved point before the next VIN.
- **Resume** reconnects and continues remaining rows without repeating a completed/no-record search.
- **Stop Safely** prevents another VIN from starting, saves the journal, closes the helper, and leaves Reynolds on its screen.
- After interruption, Resume records an interrupted active VIN for review without automatically repeating Search. Completed rows remain protected.

If Excel locks the output, close it and resume. Do not use a blank phone cell as proof of completion; use the journal/audit state.

## Privacy

All capture and OCR stay local. Logs contain masked VINs/phones and never store names, addresses, emails, credentials, cookies, or full Reynolds screenshots. The complete phone belongs only in the protected output workbook.
