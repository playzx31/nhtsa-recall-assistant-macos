# Reynolds Phone Lookup for Mac

Reynolds Phone Lookup is an isolated macOS area inside NHTSA Recall Assistant for Mac. It reads VINs from a protected `.xlsx` copy, performs one authorized VIN search at a time on Reynolds **Search Customers and Vehicles**, passively reads only beneath the **Phone** column, and writes a validated phone number into the same row's `PHONE NUMBER` cell.

It never logs in for you, opens a customer, clicks a result row, copies customer details, or sends screenshots outside the Mac.

## Install and grant permissions

1. Open the downloaded DMG and drag the application to **Applications**.
2. Control-click **NHTSA Recall Assistant for Mac**, choose **Open**, and confirm the first launch.
3. Choose **Reynolds Phone Lookup**, then **Connect Now Automatically**.
4. Approve macOS **Accessibility** and **Screen Recording** access. If System Settings opens, enable the application or its named screen helper under **Privacy & Security**.
5. Quit and reopen the application after changing either permission.

No Terminal, Node, Python, OCR installation, or development tools are required.

## Prepare Reynolds manually

1. Log in to Reynolds normally. Credentials, MFA, and access permissions are never automated.
2. Navigate to **Search Customers and Vehicles** and keep that screen visible.
3. Confirm the visible connection identity contains `(SVC - No Appointment Read) - ERA - IGNITE - 01/01`.
4. Keep the Search Criteria area, `VIN` field, **Search (F5)**, results grid, and **Phone** header visible.
5. Choose **Connect Now Automatically**. The application raises and verifies the exact Reynolds window before locating anything.

If Reynolds is delivered through an authorized remote or virtualized desktop on the Mac, its complete customer-search page must remain visible inside one stable macOS window. The application does not cross from macOS into a separate physical Windows computer.

## Automatic screen detection

There is no point calibration. macOS Accessibility information is preferred. If Reynolds exposes only a rendered remote screen, local OCR anchors locate the VIN field and Phone region visually. Missing or ambiguous anchors pause the workflow without sending a VIN.

Changing the Reynolds window size, moving it between displays with different scaling, minimizing it, or covering it during a run can trigger a safe pause. Reopen the complete page and choose **Connect Now Automatically** again.

## Prepare the workbook

The worksheet must contain `VIN` and `PHONE NUMBER`. Headers are matched case-insensitively after whitespace normalization and may appear within the first 25 rows. Close the workbook before starting.

The application creates a timestamped `-phone-results-...xlsx` copy, a separate audit report, and a private journal. It never changes the original. Existing phone cells remain untouched unless overwrite is explicitly enabled.

## Run safely

Begin with **Test One VIN**, followed by **Test First Five**. Do not use the mouse or keyboard while Reynolds automation is active.

Normal input is limited to focusing the automatically verified VIN field, Command+A, entering the locked VIN, verifying the displayed VIN, and sending F5 once. The result row and Phone cell are never clicked. One exceptional second F5 is allowed only after the existing stale-result and timeout safeguards qualify it; a third activation is impossible.

## Results and recovery

- **FOUND_PHONE**: two local recognition passes agreed on one complete number.
- **NO_RECORD**: the stable no-record message was confirmed; the phone cell remains blank.
- **FOUND_NO_PHONE**: a stable result existed but its Phone area was blank.
- **MULTIPLE_RESULTS**: the first confidently validated phone in visual row order was used and audited.
- **PHONE_UNREADABLE / PHONE_AMBIGUOUS**: nothing was written and the run paused.
- **SYNC_ERROR**: the protected workbook row/VIN no longer matched, so nothing was written.

Pause, Resume, Stop Safely, interruption recovery, workbook row verification, atomic saving, overwrite protection, and private audit behavior are unchanged from the Windows application.
