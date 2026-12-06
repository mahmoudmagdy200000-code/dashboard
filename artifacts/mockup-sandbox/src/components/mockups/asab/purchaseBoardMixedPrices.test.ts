import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LangContext } from "./_shared/LangContext.tsx";
import { PurchaseLinesPanel } from "./_pages/accountant/AccPurchases.tsx";

function renderPanel(rec: any, lang: "ar" | "en" = "en") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const t = <T,>(ar: T, en: T): T => (lang === "en" ? en : ar);
  const dir = lang === "en" ? "ltr" : "rtl";
  return renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(
        LangContext.Provider,
        { value: { lang, setLang: () => {}, t, dir } },
        React.createElement(PurchaseLinesPanel, {
          rec,
          t,
          onAttach: () => {},
          demoRender: () => null,
        }),
      ),
    ),
  );
}

const mixedPriceRecord = {
  id: "op-mixed-1",
  branch: "الفرع الرئيسي",
  supplier: "مورد الألبان",
  invNum: "INV-2026-070",
  date: "2026-12-06",
  status: "pending",
  match: "diff",
  matchLabelAr: "فرق في السعر",
  amount: 62.1,
  linesTotalHalalas: 5400,
  linesTotalSar: 54,
  vatHalalas: 810,
  vatSar: 8.1,
  attachmentsCount: 0,
  lines: [
    {
      rowId: "row-1",
      itemId: "item-1",
      item: "حليب طازج",
      unit: "كرتون",
      ordQty: 5,
      rcvQty: 5,
      qty: 5,
      unitPriceHalalas: null,
      unitPriceSar: null,
      orderedUnitPriceHalalas: 1000,
      totalHalalas: 5400,
      totalSar: 54,
      priceSegments: [
        { unitPriceHalalas: 1000, qty: 3, totalHalalas: 3000 },
        { unitPriceHalalas: 1200, qty: 2, totalHalalas: 2400 },
      ],
      lastArrivalPriceHalalas: 1000,
      lastArrivalPriceSar: 10,
      priceDeltaHalalas: null,
      priceDeltaSar: null,
      priceDirection: "unknown",
      lineMatch: { key: "diff", labelAr: "فرق", icon: "⚠" },
      diffNoteAr: "فرق سعر: أسعار معتمدة متعددة",
      documented: false,
      documentedAt: null,
      documentedBy: null,
    },
  ],
};

test("RED/GREEN: PurchaseLinesPanel renders mixed approved receipt priceSegments, diffNoteAr, and VAT breakdown without crashing or showing 0.00", () => {
  const htmlEn = renderPanel(mixedPriceRecord, "en");
  const htmlAr = renderPanel(mixedPriceRecord, "ar");

  // 1. Must not render misleading 0.00 for null unitPriceHalalas/unitPriceSar
  assert.doesNotMatch(htmlEn, />0\.00\s*SAR</, "Must not render 0.00 SAR for null unitPrice");

  // 2. Must preserve and display approved priceSegments (10.00 and 12.00 SAR, qty 3 and 2)
  assert.match(htmlEn, /10\.00/, "EN view must display first approved segment unit price (10.00)");
  assert.match(htmlEn, /12\.00/, "EN view must display second approved segment unit price (12.00)");
  assert.match(htmlEn, /30\.00/, "EN view must display first approved segment total (30.00)");
  assert.match(htmlEn, /24\.00/, "EN view must display second approved segment total (24.00)");

  // 3. Must display authoritative line total (54.00) and diffNoteAr
  assert.match(htmlEn, /54\.00/, "EN view must display authoritative line total (54.00)");
  assert.match(htmlEn, /فرق سعر: أسعار معتمدة متعددة/, "Must display backend diffNoteAr");

  // 4. Must display authoritative linesTotal + VAT breakdown when vatHalalas is provided
  assert.match(htmlEn, /8\.10/, "EN view must display authoritative VAT (8.10)");
  assert.match(htmlEn, /62\.10/, "EN view must display authoritative invoice total (62.10)");

  // 5. RTL Arabic rendering must also include segments and VAT
  assert.match(htmlAr, /dir="rtl"/, "AR view must preserve dir=rtl");
  assert.match(htmlAr, /فرق سعر: أسعار معتمدة متعددة/, "AR view must display diffNoteAr");
});
