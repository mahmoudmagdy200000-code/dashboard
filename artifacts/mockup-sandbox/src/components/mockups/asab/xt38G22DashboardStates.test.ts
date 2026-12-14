import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";
import { GlobalWindow } from "happy-dom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { api } from "../../../api/client";
import { LangContext, type Lang } from "./_shared/LangContext";
import { ReportsPage } from "./_pages/accountant/ReportsPage.tsx";
import { HeadERP } from "./_pages/head/HeadERP.tsx";
import type { Op, PageProps } from "./_shared/types";

const rootDir = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(rootDir, path), "utf8");

function makePageProps(overrides: Partial<PageProps> = {}): PageProps {
  return {
    ops: [],
    allOps: [],
    navigate: () => {},
    setDetailId: () => {},
    approve: () => {},
    reject: () => {},
    finalApprove: () => {},
    returnToAcc: () => {},
    markErpPosted: async () => "EXP-TEST-001",
    ...overrides,
  };
}

function makeOp(overrides: Partial<Op> = {}): Op {
  return {
    id: "OP-101",
    branch: "الرياض - العليا",
    branchId: "1",
    moduleKey: "sales",
    moduleLabel: "المبيعات",
    amount: 1250,
    operationDate: new Date().toISOString().slice(0, 10),
    status: "final-approved",
    origin: "mobile",
    ...overrides,
  } as Op;
}

async function withDom(
  lang: Lang,
  viewportWidth: number,
  run: (ctx: {
    win: GlobalWindow;
    container: HTMLElement;
    root: ReturnType<typeof createRoot>;
    client: QueryClient;
    renderWithLang: (node: React.ReactNode, overrideLang?: Lang) => Promise<void>;
    flush: () => Promise<void>;
  }) => Promise<void>,
) {
  const win = new GlobalWindow({ url: "http://localhost:3000", width: viewportWidth, height: 900 });
  const installedGlobals = Object.assign(globalThis, {
    window: win,
    document: win.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const container = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.append(container as unknown as Node);
  const root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const flush = async () => {
    await new Promise(r => setTimeout(r, 30));
  };
  const renderWithLang = async (node: React.ReactNode, overrideLang: Lang = lang) => {
    const dir = overrideLang === "ar" ? "rtl" : "ltr";
    const t = <T,>(ar: T, en: T): T => (overrideLang === "ar" ? ar : en);
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(
            LangContext.Provider,
            { value: { lang: overrideLang, setLang: () => {}, t, dir } },
            node,
          ),
        ),
      );
      await flush();
    });
  };

  try {
    await run({ win, container, root, client, renderWithLang, flush });
  } finally {
    await act(() => root.unmount());
    client.clear();
    await win.happyDOM.close();
    Reflect.deleteProperty(installedGlobals, "window");
    Reflect.deleteProperty(installedGlobals, "document");
    Reflect.deleteProperty(installedGlobals, "IS_REACT_ACT_ENVIRONMENT");
  }
}

test("XT-38 / G22: ReportsPage surfaces HTTP 500 error with Retry button in AR and EN", async () => {
  const originalAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    throw new AxiosError(
      "Request failed with status code 500",
      "ERR_BAD_RESPONSE",
      config,
      null,
      {
        status: 500,
        statusText: "Internal Server Error",
        headers: new AxiosHeaders(),
        config,
        data: { success: false, message: "Internal Server Error" },
      },
    );
  };

  try {
    await withDom("ar", 375, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(ReportsPage, makePageProps()), "ar");
      await act(async () => { await flush(); });
      const alert = container.querySelector('[role="alert"]');
      assert.ok(alert, "ReportsPage must render role=alert on HTTP 500");
      assert.match(alert.textContent ?? "", /تعذر تحميل قائمة التقارير أو الفروع/);
      assert.match(alert.textContent ?? "", /إعادة المحاولة/);
    });

    await withDom("en", 1280, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(ReportsPage, makePageProps()), "en");
      await act(async () => { await flush(); });
      const alert = container.querySelector('[role="alert"]');
      assert.ok(alert, "ReportsPage must render role=alert on HTTP 500 in EN");
      assert.match(alert.textContent ?? "", /Could not load the reports or branches/);
      assert.match(alert.textContent ?? "", /Retry/);
    });
  } finally {
    api.defaults.adapter = originalAdapter;
  }
});

test("XT-38 / G22: HeadERP surfaces HTTP 500 error with Retry button for preflight and batches", async () => {
  const originalAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    throw new AxiosError(
      "Request failed with status code 500",
      "ERR_BAD_RESPONSE",
      config,
      null,
      {
        status: 500,
        statusText: "Internal Server Error",
        headers: new AxiosHeaders(),
        config,
        data: { error: { code: "INTERNAL_ERROR", message: "Server error" } },
      },
    );
  };

  try {
    await withDom("ar", 375, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(HeadERP, makePageProps()), "ar");
      await act(async () => { await flush(); });
      const alerts = [...container.querySelectorAll('[role="alert"]')].map(el => el.textContent ?? "");
      assert.ok(alerts.some(t => t.includes("تعذّر تحميل فحوصات ما قبل التصدير")), "Preflight HTTP 500 alert must appear");
      assert.ok(alerts.some(t => t.includes("تعذّر تحميل سجل دفعات التصدير")), "Batches HTTP 500 alert must appear");
    });

    await withDom("en", 768, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(HeadERP, makePageProps()), "en");
      await act(async () => { await flush(); });
      const alerts = [...container.querySelectorAll('[role="alert"]')].map(el => el.textContent ?? "");
      assert.ok(alerts.some(t => t.includes("Could not load pre-export checks")), "Preflight HTTP 500 EN alert must appear");
      assert.ok(alerts.some(t => t.includes("Could not load export batches log")), "Batches HTTP 500 EN alert must appear");
    });
  } finally {
    api.defaults.adapter = originalAdapter;
  }
});

test("XT-38 / G22: ReportsPage and HeadERP render empty states cleanly in AR and EN", async () => {
  const originalAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    if (config.url?.includes("/company/me/reports")) {
      return { data: [], status: 200, statusText: "OK", headers: {}, config };
    }
    if (config.url?.includes("/company/me/lookups/branches")) {
      return { data: { data: [] }, status: 200, statusText: "OK", headers: {}, config };
    }
    if (config.url?.includes("/head/erp/preflight")) {
      return { data: { checks: [], canProceed: true, warningCount: 0 }, status: 200, statusText: "OK", headers: {}, config };
    }
    if (config.url?.includes("/head/erp/batches")) {
      return { data: { data: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 } }, status: 200, statusText: "OK", headers: {}, config };
    }
    return { data: { data: [] }, status: 200, statusText: "OK", headers: {}, config };
  };

  try {
    await withDom("ar", 375, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(ReportsPage, makePageProps()), "ar");
      await act(async () => { await flush(); });
      const txt = container.textContent ?? "";
      assert.match(txt, /لا توجد تقارير متاحة للفروع المخصصة لك/);
      assert.match(txt, /لا توجد سجلات/);
    });

    await withDom("en", 1280, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(ReportsPage, makePageProps()), "en");
      await act(async () => { await flush(); });
      const txt = container.textContent ?? "";
      assert.match(txt, /No reports are available for your assigned branches/);
      assert.match(txt, /No Records/);
    });

    await withDom("ar", 375, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(HeadERP, makePageProps({ initialTab: "export" })), "ar");
      await act(async () => { await flush(); });
      const txt = container.textContent ?? "";
      assert.match(txt, /لا توجد فحوصات متاحة/);
      assert.match(txt, /لا توجد دفعات ترحيل سابقة/);
    });

    await withDom("en", 768, async ({ container, renderWithLang, flush }) => {
      await renderWithLang(React.createElement(HeadERP, makePageProps({ initialTab: "reports" })), "en");
      await act(async () => { await flush(); });
      const txt = container.textContent ?? "";
      assert.match(txt, /No export batch records yet/);
    });
  } finally {
    api.defaults.adapter = originalAdapter;
  }
});

test("XT-38 / G22: AR (RTL) and EN (LTR) direction, currency, and labels render across viewports (375, 768, 1280)", async () => {
  const originalAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    if (config.url?.includes("/company/me/reports")) {
      return {
        data: [{ key: "sales-channel", title: "تقرير قنوات المبيعات", titleEn: "Sales Channel Report", description: "", category: "financial", availableFormats: ["pdf", "xlsx"] }],
        status: 200, statusText: "OK", headers: {}, config,
      };
    }
    if (config.url?.includes("/company/me/lookups/branches")) {
      return { data: { data: [{ id: 1, name: "الفرع الرئيسي" }] }, status: 200, statusText: "OK", headers: {}, config };
    }
    if (config.url?.includes("/head/erp/preflight")) {
      return { data: { checks: [{ ok: true, labelAr: "جاهز", labelEn: "Ready" }], canProceed: true, warningCount: 0 }, status: 200, statusText: "OK", headers: {}, config };
    }
    if (config.url?.includes("/head/erp/batches")) {
      return { data: { data: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 } }, status: 200, statusText: "OK", headers: {}, config };
    }
    return { data: { data: [] }, status: 200, statusText: "OK", headers: {}, config };
  };

  const sampleOp = makeOp({ amount: 1250 });

  try {
    for (const width of [375, 768, 1280]) {
      await withDom("ar", width, async ({ container, renderWithLang, flush }) => {
        await renderWithLang(React.createElement(ReportsPage, makePageProps({ ops: [sampleOp] })), "ar");
        await act(async () => { await flush(); });
        const rootDiv = container.firstElementChild as HTMLElement | null;
        assert.equal(rootDiv?.getAttribute("dir"), "rtl", `ReportsPage AR dir must be rtl at ${width}px`);
        assert.match(container.textContent ?? "", /التقارير/);
        assert.match(container.textContent ?? "", /ر\.س/);
      });

      await withDom("en", width, async ({ container, renderWithLang, flush }) => {
        await renderWithLang(React.createElement(ReportsPage, makePageProps({ ops: [sampleOp] })), "en");
        await act(async () => { await flush(); });
        const rootDiv = container.firstElementChild as HTMLElement | null;
        assert.equal(rootDiv?.getAttribute("dir"), "ltr", `ReportsPage EN dir must be ltr at ${width}px`);
        assert.match(container.textContent ?? "", /Reports/);
        assert.match(container.textContent ?? "", /SAR/);
      });

      await withDom("ar", width, async ({ container, renderWithLang, flush }) => {
        await renderWithLang(React.createElement(HeadERP, makePageProps({ ops: [sampleOp] })), "ar");
        await act(async () => { await flush(); });
        const rootDiv = container.firstElementChild as HTMLElement | null;
        assert.equal(rootDiv?.getAttribute("dir"), "rtl", `HeadERP AR dir must be rtl at ${width}px`);
        assert.match(container.textContent ?? "", /نظام ERP — التصدير والتقارير/);
      });

      await withDom("en", width, async ({ container, renderWithLang, flush }) => {
        await renderWithLang(React.createElement(HeadERP, makePageProps({ ops: [sampleOp] })), "en");
        await act(async () => { await flush(); });
        const rootDiv = container.firstElementChild as HTMLElement | null;
        assert.equal(rootDiv?.getAttribute("dir"), "ltr", `HeadERP EN dir must be ltr at ${width}px`);
        assert.match(container.textContent ?? "", /ERP System — Export & Reports/);
      });
    }
  } finally {
    api.defaults.adapter = originalAdapter;
  }
});

test("XT-38 / G22: ReportsPage and HeadERP use responsive breakpoint grids, overflow-x-auto tables, and RTL/LTR-safe text alignment", () => {
  const reportsSrc = read("_pages/accountant/ReportsPage.tsx").replace(/\r\n/g, "\n");
  assert.ok(reportsSrc.includes("grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"), "ReportsPage filter bar must reflow across Mobile/Tablet/Desktop");
  assert.ok(reportsSrc.includes("grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"), "ReportsPage report cards must reflow across Mobile/Tablet/Desktop");
  assert.ok(reportsSrc.includes("overflow-x-auto"), "ReportsPage records table must be wrapped in overflow-x-auto");

  const headErpSrc = read("_pages/head/HeadERP.tsx").replace(/\r\n/g, "\n");
  assert.ok(headErpSrc.includes("grid-cols-1 sm:grid-cols-2 gap-2"), "HeadERP preflight checklist must stack on narrow mobile");
  assert.ok(headErpSrc.includes("grid-cols-1 sm:grid-cols-3 gap-3"), "HeadERP summary bar must stack on narrow mobile");
  assert.ok(headErpSrc.includes("sm:grid-cols-2 lg:grid-cols-4"), "HeadERP batch filters must reflow across breakpoints");
  assert.ok(headErpSrc.includes("overflow-x-auto"), "HeadERP tables must be wrapped in overflow-x-auto");
  assert.ok(!headErpSrc.includes('className="px-4 py-3 text-right"'), "HeadERP preview table headers must use text-start for RTL/LTR support");
});
