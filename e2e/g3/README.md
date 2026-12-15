# G3 isolated browser checks

Run `ASSAB_BACKEND_DIR=/path/to/Assab bash e2e/g3/run-local.sh` from the Dashboard checkout. The backend needs PHP, SQLite and its locked Composer dependencies. Install the existing Dashboard workspace and E2E dependencies and a Playwright Chromium build first. Set `ASSAB_CHROMIUM_EXECUTABLE` to use an installed compatible Chromium.

The runner starts Laravel and Vite on loopback, creates and migrates a new temporary SQLite file and seeds a single synthetic accountant namespace. It revokes each session and discards the temporary database after the run. JSON, JUnit and the backend/dashboard Git revisions are in `e2e/reports/g3/`. Retries and traces are disabled. No staging credentials are required.

| Scenario | Browser evidence | Remaining acceptance |
|---|---|---|
| FIX-01 / UAT-FA-01 | Accountant enters 123.45 SAR in the asset form, saves, verifies the actual API returns 12,345 halalas and pending branch status, then searches for the assigned code and verifies the persisted row. | Native receipt, physical transfer, final sign-off and integrated current release. |
| FIX-01 / UAT-FA-11/12 | Download the real XLSX template, parse its exact headings, fill two valid rows and one invalid row, deselect one valid row, then prove only the selected asset exists in a fresh register query. | Device-side delivery and isolation across a second company. |
| INV-04 | Accountant opens monthly review and switches to daily review. Both real queries must return HTTP 200, the daily query must return a branch list, and the respective headings must render. | Populated monthly compare, delegated count, correction, close and physical count. |

G3 backend coverage is in Assab PR #64. InventoryV35ClosureTest covers partial/complete consumption, accountant corrections, approval timing, employee liability, frozen waste cost and multi-line transfers. FixedAssetsStage1Test, Stage2TransferTest, Stage2R3Test, ImportStage3Test and FixedAssetIncidentTest cover registration, receipt, custody, import, incidents and duplicate effects at the backend layer. PurchaseReceiptPriceApprovalTest and PurchaseStage1ProvisionalCostTest cover month close and the late cost decision. Inventory source-file certification, Android input, user-visible multirole stock/waste/transfer approval, and cross-client current-candidate acceptance remain open.
