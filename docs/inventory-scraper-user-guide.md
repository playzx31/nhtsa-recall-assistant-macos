# Inventory Scraper user guide

## What it does

Inventory Scraper collects public **used Ford** vehicle listings from dealership websites and prepares an Excel workbook for the app's existing Recall Tester. It keeps the scraper job, settings, browser work, and recovery journal separate from recall jobs.

Website designs vary and some sites block automated browsing. The scraper makes a bounded, visible, sequential attempt and reports incomplete sites honestly. It does not bypass CAPTCHA, log in, or evade a site's protections.

## Start a scrape

1. Open **NHTSA Recall Assistant** and select **Inventory Scraper** at the top.
2. Paste one dealership website per line. You can also select **Import list** and choose a `.txt`, `.csv`, or `.xlsx` file containing website addresses.
3. Select **Validate websites**. Correct any rejected address. Exact duplicates are removed; repeated addresses from one domain are shown as warnings.
4. Keep the 10-minute per-site default unless a large dealership needs more time. The scope is fixed to used Ford vehicles.
5. Choose an output folder, then select **Start used Ford scrape**.

The app processes one dealership at a time and keeps a single visible Chrome process for the batch. It tries the submitted page first, prioritizes a filtered used-Ford inventory route when starting from a homepage, closes ordinary marketing/cookie overlays conditionally, and stops discovery as soon as the correct inventory branch is found. Each dealership remains isolated in its own browser context.

The dedicated scraper browser state remembers ordinary public-site cookie choices between runs. CAPTCHA and human-verification pages are never dismissed or bypassed; those sites pause as blocked/manual review.

## Status meanings

- **Complete**: valid Ford VIN records were collected and validation passed.
- **Complete with warnings**: results were collected, but the site's reported count or extracted data indicates that review is appropriate.
- **No Ford inventory found**: the site presented a confirmed zero-result state.
- **Access blocked**: the site rejected the public browsing attempt or displayed human verification.
- **Timed out**: the configured per-site limit was reached.
- **Manual review**: inventory was present, but the app could not prove a complete, reliable Ford result.
- **Failed**: a connection, page, or parsing error prevented a reliable result.
- **Cancelled**: the user stopped the run. Results already completed remain available.

One failed website does not stop the remaining websites. Temporary failures can be retried once automatically when that setting is enabled. After the batch, an eligible failed site can be retried from the progress list.

## Cancel, resume, and review

Select **Cancel after current work** to stop the active scrape safely. Completed results remain in the scraper's separate recovery journal. If the app closes during a run, reopen it and select **Resume** to continue from the first unfinished dealership.

The Review stage lets you search, sort, and filter vehicles. Select **Remove** when a listing should not be exported; select **Restore** to put it back. Excluded records show invalid VINs, missing required data, non-Ford makes, and other reasons they were kept out of the recall-ready worksheet.

## Export and use the workbook

1. Review the included vehicles and choose a workbook filename.
2. Select **Export recall-ready workbook**.
3. Select **Open workbook** to inspect it, or return to **Recall Tester** and select the exported `.xlsx` file.
4. Choose the `Inventory` worksheet. Its headers already match the Recall Tester:

   `location`, `vin`, `unit number`, `model`, `year`, `recalls`, `advance notice`, `customer satisfaction`

The exported workbook also contains:

- **Used Ford List** for the requested VIN, vehicle name, year, and mileage list.
- **Vehicle Details** for listing details and sources.
- **Needs Review** for excluded or invalid records.
- **Scrape Report** for dealership-level status, counts, warnings, and timestamps.

VIN cells are stored as text, duplicate VINs are merged, and website text is neutralized so it cannot become an Excel formula. A JSON diagnostic report is saved next to the workbook. If any site was incomplete, both the app and report say so clearly.

## Local data and troubleshooting

Scraper settings, the active recovery journal, and the dedicated public-site browser state live under the operating system's application-data directory inside an `inventory-scraper` folder. The recall and Reynolds data remain separate. Scraper diagnostics never include browser cookies or credentials.

If a dealership is unsupported, keep the exported diagnostic report and report the submitted website, the visible site behavior, and the time of the attempt. Do not include authentication cookies or private dealer credentials.
