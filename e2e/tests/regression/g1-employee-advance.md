# EMP-01-UI

An accountant opens Employee Accounts in Chromium, selects the isolated fixture cashier, opens Dues & Deductions and posts a SAR 50.01 advance. The checks compare the visible movement with the real API balance (−5,001 halalas), one posted movement and the contents of the downloaded OpenSpout XLSX. The workbook must contain exactly one debit and a closing balance of −50.01 SAR.

Run with Node, Python 3, Playwright Chromium and the existing local PHP/Composer fixture prerequisites. Install Dashboard workspace dependencies, then start the checked-out Dashboard with the Laravel API directed to loopback.

```bash
cd artifacts/mockup-sandbox
API_PROXY_TARGET=http://127.0.0.1:8787 VITE_API_BASE_URL=http://127.0.0.1:8787 PORT=4182 \
  node node_modules/vite/bin/vite.js --host 127.0.0.1 --strictPort
```

In another terminal, use the repository's independent E2E dependencies and set `ASSAB_BACKEND_DIR` to the pinned Backend checkout with its Composer dependencies installed.

```bash
cd e2e
export ASSAB_E2E_FIXTURE_PASSWORD="$(openssl rand -hex 24)"
export ASSAB_E2E_FRONTEND_URL=http://127.0.0.1:4182 ASSAB_E2E_PORT=8787
export ASSAB_E2E_UI=true ASSAB_E2E_PROJECTS=regression ASSAB_E2E_G1_EMPLOYEE=1
bash scripts/isolated/run-isolated.sh g1-employee-advance.spec.ts
```

The fixture must begin with zero movements. Use a fresh database for each repeat. Same-origin API requests go to the selected local PHP server with their original method, body and credentials. The test neither synthesizes responses nor retries a financial submission. It does not run against shared Staging. PHPUnit PR [Assab #62](https://github.com/mahmoudmagdy200000-code/Assab/pull/62) covers separate rejection, head approval, signed CSV and duplicate-decision checks.
