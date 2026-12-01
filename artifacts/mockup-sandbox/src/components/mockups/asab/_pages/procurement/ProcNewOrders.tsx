import { useEffect, useState } from "react";
import {
  Package,
  ShoppingCart,
  CheckCircle2,
  Truck,
  RotateCcw,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  BarChart3,
  ThumbsDown,
} from "lucide-react";
import {
  usePurchaseOrders,
  usePurchaseOrder,
  useProcurementBranches,
  useApprovePurchaseOrder,
  useBulkApprovePurchaseOrders,
  useRejectPurchaseOrder,
  usePartialApprovePurchaseOrder,
} from "../../../../../api/queries";
import { useLang } from "../../_shared/LangContext";
import { fmtAmt } from "../../_shared/formatters";
import type { PageProps } from "../../_shared/types";
import { Btn } from "../../components/Btn";
import { KpiCard } from "../../components/KpiCard";
import { Badge } from "../../components/Badge";

export function ProcNewOrders({ role }: PageProps) {
  const { t, lang, dir } = useLang();
  // DEC-01 (PUR-01): Procurement Manager (asab.role:procurement) is authorized to approve,
  // partial-approve, or reject purchase orders. All other roles fail closed.
  const canApproveFinancial = role === "procurement";

  const [page, setPage] = useState(1);
  const [filterBranchId, setFilterBranchId] = useState("");
  const [filterPriority, setFilterPriority] = useState<"" | "high" | "normal">("");

  const branchesQ = useProcurementBranches();
  const scopedBranches = branchesQ.data ?? [];

  // Incoming branch orders come from the purchase-orders BRIDGE (SAR floats).
  const ordersQuery = usePurchaseOrders({
    status: "incoming",
    page,
    ...(filterBranchId ? { branchId: filterBranchId } : {}),
    ...(filterPriority ? { priority: filterPriority } : {}),
  });
  const { data: apiOrdersPage, isFetching: ordersFetching, isPending: ordersPending, isError: ordersError } = ordersQuery;
  const pageMeta = (apiOrdersPage as any)?.meta;
  const rows = (((apiOrdersPage as any)?.data ?? []) as any[]).map((r) => ({
    id: r.id as string,
    orderNumber: (r.orderNumber ?? r.id) as string,
    branch: (r.branchName ?? r.branchId ?? "—") as string,
    supplierId: (r.supplierId ?? "") as string,
    // Prefer the enriched supplier name (meeting 2026-07-29 §3); only fall back to
    // an id fragment when the backend hasn't attached a name.
    supplier: (r.supplierName ?? (r.supplierId ? `${t("مورد", "Supplier")} ${String(r.supplierId).slice(0, 6)}` : t("غير محدد", "Unassigned"))) as string,
    items: (r.totalItems ?? 0) as number,
    total: (r.totalAmount ?? 0) as number,
    urgency: (r.priority === "high" ? "عاجل" : "عادي") as string,
  }));
  const resolvedPage = apiOrdersPage
    ? Math.max(1, Number(pageMeta?.page ?? pageMeta?.current_page ?? page) || page)
    : page;
  const totalPages = apiOrdersPage
    ? Math.max(1, Number(pageMeta?.totalPages ?? pageMeta?.last_page ?? 1) || 1)
    : 1;
  const totalIncoming = apiOrdersPage
    ? (pageMeta?.total != null ? Number(pageMeta.total) : rows.length)
    : 0;
  const clampingPage = Boolean(apiOrdersPage && page > totalPages);
  const listBusy = ordersPending || ordersFetching || clampingPage;
  const listReady = Boolean(apiOrdersPage && !listBusy && !ordersError && resolvedPage === page);

  useEffect(() => {
    if (clampingPage) {
      setExpandedId(null);
      setEditMode(null);
      setPage(totalPages);
    }
  }, [clampingPage, totalPages]);
  const [groupBy, setGroupBy] = useState<"branch" | "supplier">("branch");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [approvedCount, setApprovedCount] = useState(0);
  // Reject editors — only one order open at a time.
  const [editMode, setEditMode] = useState<null | "partial" | "reject">(null);
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});
  const [partialNote, setPartialNote] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [rejectNote, setRejectNote] = useState("");

  // Consumption detail is fetched only for the currently-expanded order.
  const detailQ = usePurchaseOrder(expandedId ?? undefined);
  const detailItems = ((detailQ.data as any)?.items ?? []) as any[];

  const approveMut = useApprovePurchaseOrder();
  const bulkMut = useBulkApprovePurchaseOrders();
  const rejectMut = useRejectPurchaseOrder();
  const partialMut = usePartialApprovePurchaseOrder();

  const approveOne = (id: string) => {
    if (!canApproveFinancial) return;
    approveMut.mutate(id, { onSuccess: () => setApprovedCount(c => c + 1) });
    setExpandedId(null);
  };
  const approveList = (ids: string[]) => {
    if (!canApproveFinancial) return;
    if (ids.length) bulkMut.mutate(ids, { onSuccess: (res: any) => setApprovedCount(c => c + (res?.count ?? res?.approved?.length ?? ids.length)) });
  };
  const openReject = (id: string) => { setExpandedId(id); setEditMode("reject"); setRejectReason(""); setRejectNote(""); };
  const confirmReject = (id: string) => { const reason = [rejectReason, rejectNote].filter(Boolean).join(" — ") || t("رفض من المشتريات", "Rejected by procurement"); rejectMut.mutate({ id, reason }, { onSuccess: () => { setEditMode(null); setExpandedId(null); } }); };
  const openPartial = (id: string) => { if (!canApproveFinancial) return; setExpandedId(id); setEditMode("partial"); setPartialNote(""); setQtyMap({}); };
  const confirmPartial = (id: string) => {
    if (!canApproveFinancial) return;
    const items = detailItems.map((it: any) => ({ orderItemId: it.orderItemId, quantity: qtyMap[it.orderItemId] ?? it.quantityOrdered ?? 0 }));
    partialMut.mutate({ id, items, note: partialNote || undefined }, { onSuccess: () => { setEditMode(null); setExpandedId(null); } });
  };

  const hasActiveFilters = Boolean(filterBranchId || filterPriority);
  const filteredOrders = rows;
  const pending = filteredOrders;
  const groupKeys = [...new Set(filteredOrders.map(o => groupBy === "branch" ? o.branch : o.supplier))];

  const applyBranchFilter = (nextBranchId: string) => {
    setFilterBranchId(nextBranchId);
    setExpandedId(null);
    setEditMode(null);
    setPage(1);
  };

  const applyPriorityFilter = (nextPriority: "" | "high" | "normal") => {
    setFilterPriority(nextPriority);
    setExpandedId(null);
    setEditMode(null);
    setPage(1);
  };

  const clearFilters = () => {
    setFilterBranchId("");
    setFilterPriority("");
    setExpandedId(null);
    setEditMode(null);
    setPage(1);
  };

  return (
    <div className="space-y-5" dir={dir}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-800">{t("الطلبات الجديدة", "New Orders")}</h2>
          <p className="text-gray-400 text-sm mt-0.5">{t("مراجعة استهلاك الفروع وإعداد أوامر التوريد — الاعتماد المالي وفق PUR-01", "Review branch consumption and prepare supply orders — financial approval per PUR-01")}</p>
        </div>
        <div className={`text-xs px-3 py-1.5 rounded-lg flex items-center gap-1.5 border ${canApproveFinancial ? "text-emerald-800 bg-emerald-50 border-emerald-200" : "text-amber-800 bg-amber-50 border-amber-200"}`}>
          <span>{canApproveFinancial ? "✅" : "📋"} {canApproveFinancial ? t("صلاحية اعتماد طلبات الشراء مفعّلة لمدير المشتريات (DEC-01)", "Purchase order approval enabled for Procurement Manager (DEC-01)") : t("الاعتماد مقيد — يتطلب دور مدير المشتريات (DEC-01 · PUR-01)", "Approval gated — requires Procurement Manager role (DEC-01 · PUR-01)")}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <KpiCard label={t("طلبات جديدة معلقة", "Pending New Orders")} value={String(totalIncoming)} sub={hasActiveFilters ? t("مطابقة للفلاتر", "matching filters") : t("من الفروع", "from branches")} icon={<ShoppingCart size={18} className="text-amber-600" />} accent="amber" />
        <KpiCard label={t("تم اعتمادها", "Approved")} value={String(approvedCount)} sub={t("هذه الجلسة", "this session")} icon={<CheckCircle2 size={18} className="text-emerald-600" />} accent="emerald" />
        <KpiCard label={t("الموردون المعنيون", "Relevant Suppliers")} value={String(new Set(pending.map(o => o.supplierId).filter(Boolean)).size)} sub={t("يحتاجون موافقة", "need approval")} icon={<Truck size={18} className="text-blue-600" />} accent="blue" />
      </div>

      {/* Filters panel */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4" dir={dir}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="proc-new-branch-filter" className="text-[11px] font-semibold text-gray-500 block mb-1">{t("الفرع", "Branch")}</label>
            <select id="proc-new-branch-filter" value={filterBranchId} onChange={e => applyBranchFilter(e.target.value)} className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2">
              <option value="">{t("الكل", "All")}</option>
              {scopedBranches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="proc-new-priority-filter" className="text-[11px] font-semibold text-gray-500 block mb-1">{t("الأولوية", "Priority")}</label>
            <select id="proc-new-priority-filter" value={filterPriority} onChange={e => applyPriorityFilter(e.target.value as "" | "high" | "normal")} className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2">
              <option value="">{t("الكل", "All")}</option>
              <option value="high">{t("عاجل", "Urgent")}</option>
              <option value="normal">{t("عادي", "Normal")}</option>
            </select>
          </div>
        </div>
        {hasActiveFilters && (
          <button onClick={clearFilters}
            className="mt-2 text-xs text-purple-600 hover:underline flex items-center gap-1">
            <RotateCcw size={11} /> {t("مسح الفلاتر", "Clear filters")} · {t("يظهر", "Showing")} {rows.length} {t("من", "of")} {totalIncoming} {t("طلب", "orders")}
          </button>
        )}
      </div>

      {/* Consumption notice */}
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2.5">
        <AlertTriangle size={14} className="text-amber-600 mt-0.5 flex-shrink-0" />
        <p className="text-xs text-amber-800">
          <strong>{t("تنبيه:", "Notice:")}</strong> {t("قبل الاعتماد، اضغط على أي طلب لمراجعة بيانات الاستهلاك اليومي والكمية الموصى بها مقارنةً بما طلبه الفرع.", "Before approving, click any order to review daily consumption data and recommended quantity vs. what the branch ordered.")}
        </p>
      </div>

      {/* Group by toggle */}
      <div className="flex items-center gap-3" dir={dir}>
        <span className="text-xs font-semibold text-gray-500">{t("تجميع حسب:", "Group by:")}</span>
        <div className="flex bg-gray-100 rounded-lg p-1 gap-1">
          {(["branch", "supplier"] as const).map(g => (
            <button key={g} onClick={() => { setGroupBy(g); setExpandedId(null); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${groupBy === g ? "bg-white text-gray-800 shadow-sm" : "text-gray-500 hover:text-gray-700"}`}>
              {g === "branch" ? t("الفرع", "Branch") : t("المورد", "Supplier")}
            </button>
          ))}
        </div>
        <span className="text-xs text-gray-400 mr-auto flex items-center gap-1">
          <ChevronDown size={11} /> {t("اضغط على الطلب لمراجعة بيانات الاستهلاك", "Click an order to review consumption data")}
        </span>
      </div>

      {/* Grouped orders */}
      <div
        data-testid="proc-new-orders-list"
        data-list-ready={listReady ? "true" : "false"}
        data-current-page={listReady ? String(resolvedPage) : undefined}
        data-total-pages={listReady ? String(totalPages) : undefined}
        data-total-orders={listReady ? String(totalIncoming) : undefined}
        className="space-y-3"
      >
        {ordersError ? (
          <div className="bg-white rounded-xl border border-red-200 shadow-sm px-5 py-10 text-center text-sm text-red-700">
            {t("تعذر تحميل الطلبات الجديدة", "Failed to load new orders")}
          </div>
        ) : listBusy ? (
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-10 text-center text-sm text-gray-400">
            {t("جاري تحميل الطلبات...", "Loading orders...")}
          </div>
        ) : (
          <>
        {groupKeys.length === 0 && <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-10 text-center text-sm text-gray-400">{t("لا توجد طلبات جديدة من الفروع", "No new branch orders")}</div>}
        {groupKeys.map(groupKey => {
          const groupOrders = filteredOrders.filter(o => (groupBy === "branch" ? o.branch : o.supplier) === groupKey);
          const groupTotal = groupOrders.reduce((s, o) => s + o.total, 0);
          return (
            <div key={groupKey} className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
              {/* Group header */}
              <div className="px-5 py-3 bg-gray-50/70 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-gray-800 text-sm">{groupKey}</span>
                  <Badge className="bg-blue-50 text-blue-700 text-[10px]">{groupOrders.length} {t("طلب", "orders")}</Badge>
                  <span className="font-mono font-bold text-gray-600 text-sm">{fmtAmt(groupTotal, lang)} {t("ر.س", "SAR")}</span>
                </div>
                {groupOrders.length > 1 && (
                  <span title={!canApproveFinancial ? t("الاعتماد المالي لأوامر الشراء مقيد لحين التحقق من عقد التخويل المعتمد (PUR-01 · APPROVAL_REQUIRED)", "Purchase financial approval is gated pending verification of the authorized contract (PUR-01 · APPROVAL_REQUIRED)") : undefined}>
                    <Btn size="sm" variant="success" disabled={!canApproveFinancial || bulkMut.isPending}
                      onClick={() => { if (canApproveFinancial) approveList(groupOrders.map(o => o.id)); }}>
                      <CheckCircle2 size={11} /> {t("اعتماد الكل", "Approve All")} ({groupOrders.length} {t("طلب", "orders")})
                    </Btn>
                  </span>
                )}
              </div>
              {/* Orders in group */}
              {groupOrders.map((r) => {
                const isOpen = expandedId === r.id;
                return (
                  <div key={r.id} className={`border-b border-gray-100 last:border-0 ${r.urgency === "عاجل" ? "border-r-4 border-r-red-400" : ""}`}>
                    <div className={`px-5 py-3.5 flex items-center gap-4 ${isOpen ? "bg-amber-50/20" : ""}`}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-label={t(`عرض تفاصيل الطلب ${r.orderNumber}`, `Toggle details for order ${r.orderNumber}`)}
                        onClick={() => { setExpandedId(isOpen ? null : r.id); setEditMode(null); }}
                        className="flex flex-1 min-w-0 items-center gap-4 rounded-md text-right focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700">
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs text-purple-600">{r.orderNumber}</span>
                            <span className="text-gray-300">·</span>
                            <span className="text-xs text-gray-600">{groupBy === "branch" ? r.supplier : r.branch}</span>
                            <Badge className={r.urgency === "عاجل" ? "bg-red-50 text-red-700 text-[10px]" : "bg-gray-50 text-gray-600 text-[10px]"}>{r.urgency}</Badge>
                          </span>
                          <span className="block text-[11px] text-gray-400 mt-0.5">{r.items} {t("أصناف", "items")}</span>
                        </span>
                        {isOpen ? <ChevronUp size={13} className="text-gray-400 flex-shrink-0" /> : <ChevronDown size={13} className="text-gray-400 flex-shrink-0" />}
                      </button>
                      <span className="font-mono font-bold text-gray-800 text-sm">{fmtAmt(r.total, lang)} {t("ر.س", "SAR")}</span>
                      <div className="flex gap-1.5 flex-shrink-0">
                        <span title={!canApproveFinancial ? t("الاعتماد المالي لأوامر الشراء مقيد لحين التحقق من عقد التخويل المعتمد (PUR-01 · APPROVAL_REQUIRED)", "Purchase financial approval is gated pending verification of the authorized contract (PUR-01 · APPROVAL_REQUIRED)") : undefined}>
                          <Btn size="sm" variant="success" disabled={!canApproveFinancial || approveMut.isPending} onClick={() => { if (canApproveFinancial) approveOne(r.id); }}>
                            <CheckCircle2 size={12} /> {t("اعتماد", "Approve")}
                          </Btn>
                        </span>
                      </div>
                    </div>
                    {/* Consumption intelligence expansion panel */}
                    {isOpen && (
                      <div className="px-5 pb-5 bg-amber-50/10 space-y-3 border-t border-amber-100">
                        <div className="flex items-center gap-2 mt-3 mb-1">
                          <BarChart3 size={13} className="text-amber-600" />
                          <p className="text-xs font-bold text-amber-900">{t("بيانات الاستهلاك — راجع قبل الاعتماد", "Consumption Data — Review before approving")}</p>
                          <span className="text-[10px] text-amber-600 mr-auto">{r.branch}</span>
                        </div>
                        {detailQ.isLoading && <p className="text-xs text-gray-400 py-2">{t("جاري تحميل التفاصيل...", "Loading details...")}</p>}
                        {!detailQ.isLoading && detailItems.length === 0 && <p className="text-xs text-gray-400 py-2">{t("لا توجد تفاصيل أصناف", "No item details available")}</p>}
                        {detailItems.length > 0 && (
                          <table className="w-full border border-amber-100 rounded-xl overflow-hidden text-xs" dir={dir}>
                            <thead className="bg-amber-50">
                              <tr>
                                <th className="px-3 py-2 text-right">{t("الصنف", "Item")}</th>
                                <th className="px-3 py-2 text-center">{t("الوحدة", "Unit")}</th>
                                <th className="px-3 py-2 text-center font-bold text-gray-800">{t("مطلوب", "Ordered")}</th>
                                <th className="px-3 py-2 text-center bg-amber-100/60 text-amber-700">{t("استهلاك يومي", "Daily Avg")}</th>
                                <th className="px-3 py-2 text-center bg-amber-100/60 text-amber-700">{t("موصى به (7 أيام)", "Recommended (7d)")}</th>
                                <th className="px-3 py-2 text-center bg-sky-50/80 text-sky-700">{t("المخزون المتبقي", "Remaining")}</th>
                                <th className="px-3 py-2 text-center">{t("سعر الوحدة", "Unit Price")}</th>
                                <th className="px-3 py-2 text-center">{t("التقييم", "Assessment")}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-amber-50 bg-white">
                              {detailItems.map((it: any, pi: number) => {
                                const ordered = it.quantityOrdered ?? 0;
                                const recommended = it.dailyConsumption != null ? Math.round(it.dailyConsumption * 7) : null;
                                const qtyDiff = recommended != null ? ordered - recommended : 0;
                                const qtyStatus = recommended == null ? "na" : Math.abs(qtyDiff) <= 5 ? "ok" : qtyDiff > 5 ? "over" : "under";
                                return (
                                  <tr key={it.orderItemId ?? pi} className={qtyStatus === "over" ? "bg-orange-50/40" : qtyStatus === "under" ? "bg-blue-50/30" : ""}>
                                    <td className="px-3 py-2 font-semibold text-gray-800">{it.name}</td>
                                    <td className="px-3 py-2 text-center text-gray-500">{it.unit ?? "—"}</td>
                                    <td className="px-3 py-2 text-center font-mono font-bold text-gray-800">{ordered}</td>
                                    <td className="px-3 py-2 text-center font-mono text-amber-700 bg-amber-50/30">{it.dailyConsumption ?? "—"}</td>
                                    <td className="px-3 py-2 text-center font-mono bg-amber-50/30">
                                      <span className={`font-bold ${qtyStatus === "over" ? "text-orange-600" : qtyStatus === "under" ? "text-blue-600" : qtyStatus === "ok" ? "text-emerald-600" : "text-gray-400"}`}>{recommended ?? "—"}</span>
                                    </td>
                                    <td className="px-3 py-2 text-center font-mono text-gray-500 bg-sky-50/20">{it.remainingBalance ?? "—"}</td>
                                    <td className="px-3 py-2 text-center font-mono font-semibold text-gray-800">{fmtAmt(it.unitPrice ?? 0, lang)} {t("ر.س", "SAR")}</td>
                                    <td className="px-3 py-2 text-center">
                                      {qtyStatus === "na"
                                        ? <span className="text-gray-300">—</span>
                                        : qtyStatus === "ok"
                                          ? <Badge className="bg-emerald-50 text-emerald-700 text-[10px]">✓ {t("مناسب", "OK")}</Badge>
                                          : qtyStatus === "over"
                                            ? <Badge className="bg-orange-50 text-orange-700 border border-orange-200 text-[10px]">↑ {t("أعلى بـ", "High by ")}{qtyDiff}</Badge>
                                            : <Badge className="bg-blue-50 text-blue-700 border border-blue-200 text-[10px]">↓ {t("أقل بـ", "Low by ")}{Math.abs(qtyDiff)}</Badge>
                                      }
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                        {/* Actions / reject editors */}
                        {editMode === "partial" ? (
                          <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 space-y-2 mt-1" dir={dir}>
                            <p className="text-xs font-bold text-orange-800">⚠ {t("اعتماد جزئي — عدّل الكمية المعتمدة لكل صنف (صفر = رفض الصنف)", "Partial approve — set confirmed qty per item (0 = reject line)")}</p>
                            <div className="space-y-1.5 max-h-52 overflow-y-auto">
                              {detailItems.map((it: any) => (
                                <div key={it.orderItemId} className="flex items-center gap-2 text-xs">
                                  <span className="flex-1 text-gray-700">{it.name} <span className="text-gray-400">({t("مطلوب", "ordered")} {it.quantityOrdered ?? 0} {it.unit ?? ""})</span></span>
                                  <input type="number" min={0} max={it.quantityOrdered ?? undefined} dir="ltr"
                                    value={qtyMap[it.orderItemId] ?? it.quantityOrdered ?? 0}
                                    onChange={e => setQtyMap(m => ({ ...m, [it.orderItemId]: Math.max(0, Number(e.target.value) || 0) }))}
                                    className="w-24 text-sm border border-orange-200 rounded-lg px-2 py-1 bg-white outline-none text-center" />
                                </div>
                              ))}
                            </div>
                            <input value={partialNote} onChange={e => setPartialNote(e.target.value)}
                              placeholder={t("سبب / ملاحظة (اختياري)...", "Reason / note (optional)...")}
                              className="w-full text-sm border border-orange-200 rounded-lg px-3 py-2 bg-white outline-none" />
                            <div className="flex gap-2">
                              <span title={!canApproveFinancial ? t("الاعتماد الجزئي مقيد لحين التحقق من عقد التخويل المعتمد (PUR-01 · APPROVAL_REQUIRED)", "Partial financial approval is gated pending verification of the authorized contract (PUR-01 · APPROVAL_REQUIRED)") : undefined}>
                                <Btn size="sm" variant="danger" disabled={!canApproveFinancial || partialMut.isPending || detailItems.length === 0} onClick={() => { if (canApproveFinancial) confirmPartial(r.id); }}>
                                  <ThumbsDown size={11} /> {t("تأكيد الاعتماد الجزئي", "Confirm Partial Approve")}
                                </Btn>
                              </span>
                              <Btn size="sm" onClick={() => setEditMode(null)}>{t("إلغاء", "Cancel")}</Btn>
                            </div>
                          </div>
                        ) : editMode === "reject" ? (
                          <div className="bg-red-50 border border-red-200 rounded-xl p-3 space-y-2 mt-1" dir={dir}>
                            <p className="text-xs font-bold text-red-800">⛔ {t("رفض كلي — اذكر سبب الرفض", "Full reject — state the rejection reason")}</p>
                            <select value={rejectReason} onChange={e => setRejectReason(e.target.value)} className="w-full text-sm border border-red-200 rounded-lg px-3 py-2 bg-white">
                              <option value="">{t("— اختر سبب الرفض —", "— Select rejection reason —")}</option>
                              <option>{t("سعر أعلى من المتفق عليه", "Price above agreed rate")}</option>
                              <option>{t("كمية أعلى من الحاجة الفعلية", "Quantity exceeds actual need")}</option>
                              <option>{t("صنف غير مطلوب حالياً", "Item not needed currently")}</option>
                              <option>{t("مشكلة في المورد", "Supplier issue")}</option>
                              <option>{t("أخرى", "Other")}</option>
                            </select>
                            <input value={rejectNote} onChange={e => setRejectNote(e.target.value)}
                              placeholder={t("ملاحظة إضافية (اختياري)...", "Additional note (optional)...")}
                              className="w-full text-sm border border-red-200 rounded-lg px-3 py-2 bg-white outline-none" />
                            <div className="flex gap-2">
                              <Btn size="sm" variant="danger" disabled={rejectMut.isPending} onClick={() => confirmReject(r.id)}>
                                <ThumbsDown size={11} /> {t("تأكيد الرفض", "Confirm Reject")}
                              </Btn>
                              <Btn size="sm" onClick={() => setEditMode(null)}>{t("إلغاء", "Cancel")}</Btn>
                            </div>
                          </div>
                        ) : (
                          <div className="flex gap-2 pt-1 flex-wrap">
                            <span title={!canApproveFinancial ? t("الاعتماد المالي لأوامر الشراء مقيد لحين التحقق من عقد التخويل المعتمد (PUR-01 · APPROVAL_REQUIRED)", "Purchase financial approval is gated pending verification of the authorized contract (PUR-01 · APPROVAL_REQUIRED)") : undefined}>
                              <Btn size="sm" variant="success" disabled={!canApproveFinancial || approveMut.isPending} onClick={() => { if (canApproveFinancial) approveOne(r.id); }}>
                                <CheckCircle2 size={12} /> {t("اعتماد", "Approve")}
                              </Btn>
                            </span>
                            <span title={!canApproveFinancial ? t("الاعتماد الجزئي مقيد لحين التحقق من عقد التخويل المعتمد (PUR-01 · APPROVAL_REQUIRED)", "Partial financial approval is gated pending verification of the authorized contract (PUR-01 · APPROVAL_REQUIRED)") : undefined}>
                              <button onClick={() => { if (canApproveFinancial) openPartial(r.id); }}
                                disabled={!canApproveFinancial}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold ${!canApproveFinancial ? "bg-gray-50 text-gray-400 border-gray-200 cursor-not-allowed opacity-60" : "bg-orange-50 text-orange-700 border-orange-200 hover:bg-orange-100"}`}>
                                <AlertTriangle size={11} /> {t("اعتماد/رفض جزئي", "Partial")}
                              </button>
                            </span>
                            <Btn size="sm" variant="danger" onClick={() => openReject(r.id)}><ThumbsDown size={12} /> {t("رفض كلي", "Full Reject")}</Btn>
                            <Btn size="sm" onClick={() => setExpandedId(null)}>{t("إغلاق", "Close")}</Btn>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
          </>
        )}
      </div>

      {listReady && totalPages > 1 && (
        <nav
          aria-label={t("صفحات الطلبات الجديدة", "New requests pagination")}
          data-current-page={String(resolvedPage)}
          data-total-pages={String(totalPages)}
          data-total-orders={String(totalIncoming)}
          className="flex items-center justify-between px-5 py-3 rounded-xl border border-gray-100 bg-white shadow-sm text-xs text-gray-500"
        >
          <span>
            {t("الصفحة", "Page")} {resolvedPage} {t("من", "of")} {totalPages} ({totalIncoming} {t("طلب", "orders")})
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={resolvedPage <= 1 || listBusy}
              onClick={() => { setExpandedId(null); setEditMode(null); setPage(p => Math.max(1, p - 1)); }}
              className="px-2.5 py-1 rounded border border-gray-200 bg-white disabled:opacity-40"
            >
              {t("السابق", "Previous")}
            </button>
            <button
              type="button"
              disabled={resolvedPage >= totalPages || listBusy}
              onClick={() => { setExpandedId(null); setEditMode(null); setPage(p => Math.min(totalPages, p + 1)); }}
              className="px-2.5 py-1 rounded border border-gray-200 bg-white disabled:opacity-40"
            >
              {t("التالي", "Next")}
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}
