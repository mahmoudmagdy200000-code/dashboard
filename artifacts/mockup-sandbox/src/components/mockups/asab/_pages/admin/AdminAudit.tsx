import { useState } from "react";
import { useAdminAuditLogs, useAdminAuditLogFilters, useExportAdminAuditLogs } from "../../../../../api/queries";
import { useLang } from "../../_shared/LangContext";
import { Search, RotateCcw, FileText, ChevronLeft, ChevronRight } from "lucide-react";
import type { PageProps } from "../../_shared/types";

export function humanAuditLabel(description?: string, action?: string): string {
  if (description && !/^[a-z]+\.[a-z._-]+$/i.test(description)) return description;
  const a = action ?? "";
  const [method, entity] = a.split(".");
  const verbs: Record<string, string> = { post: "إنشاء", put: "تعديل", patch: "تعديل", delete: "حذف", get: "عرض" };
  const ents: Record<string, string> = {
    companies: "شركة", subscriptions: "اشتراك", users: "مستخدم", brands: "علامة تجارية",
    restaurants: "مطعم", branches: "فرع", permissions: "الصلاحيات", reports: "تقرير",
    settings: "الإعدادات", accountants: "تعيين محاسب", assets: "أصل", operations: "عملية",
  };
  const v = verbs[method] ?? method ?? "";
  const e = ents[entity] ?? entity ?? "";
  return (v || e) ? `${v} ${e}`.trim() : a;
}

export function AdminAudit({ }: PageProps) {
  const { t, lang, dir } = useLang(); const en = lang === "en";
  const allVal = "";
  const todayVal = "today";
  const yestVal = "yesterday";
  const [userFilter, setUserFilter] = useState("");
  const [actionFilter, setActionFilter] = useState(allVal);
  const [dateFilter, setDateFilter] = useState(allVal);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const computeDateRange = (df: string): { dateFrom?: string; dateTo?: string } => {
    if (!df) return {};
    const now = new Date();
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    if (df === todayVal) {
      const s = fmt(now);
      return { dateFrom: s, dateTo: s };
    }
    if (df === yestVal) {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const s = fmt(y);
      return { dateFrom: s, dateTo: s };
    }
    return {};
  };

  const dateRange = computeDateRange(dateFilter);
  const serverFilter = {
    page,
    pageSize,
    ...(userFilter.trim() ? { userFilter: userFilter.trim(), search: userFilter.trim() } : {}),
    ...(actionFilter ? { actionType: actionFilter } : {}),
    ...dateRange,
  };

  const { data: apiAuditLogs, isLoading } = useAdminAuditLogs(serverFilter);
  const { data: filterMeta } = useAdminAuditLogFilters();
  const exportAuditMut = useExportAdminAuditLogs();

  type AuditRow = {
    action: string;
    user: string;
    impersonatedBy?: string | null;
    time: string;
    icon: string;
    type: string;
    date: string;
    occurredAt: string;
  };
  const apiLogsArr = (apiAuditLogs as any)?.data ?? (Array.isArray(apiAuditLogs) ? apiAuditLogs : []);
  const meta = (apiAuditLogs as any)?.meta ?? (apiAuditLogs as any);
  const totalCount: number = typeof meta?.total === "number" ? meta.total : apiLogsArr.length;
  const totalPages: number = typeof meta?.totalPages === "number"
    ? Math.max(1, meta.totalPages)
    : Math.max(1, Math.ceil(totalCount / pageSize));

  const shown: AuditRow[] = Array.isArray(apiLogsArr)
    ? (apiLogsArr as any[]).map((l: any) => ({
      action: (en ? l.descriptionEn : l.descriptionAr) ?? l.descriptionAr ?? humanAuditLabel(l.description, l.action),
      user: l.actorName ?? l.user ?? "",
      impersonatedBy: l.impersonatedBy ?? null,
      time: l.occurredAt ? new Date(l.occurredAt).toLocaleTimeString(en ? "en-US" : "ar-SA", { hour: "2-digit", minute: "2-digit" }) : "",
      icon: "📋",
      type: l.entityType ?? l.type ?? "",
      date: l.occurredAt ? new Date(l.occurredAt).toLocaleDateString(en ? "en-US" : "ar-SA") : "",
      occurredAt: l.occurredAt ?? "",
    }))
    : [];

  const actionOptions = filterMeta?.actionTypes ?? [];
  const DATE_OPTIONS = [
    { value: allVal, label: t("الكل", "All") },
    { value: todayVal, label: t("اليوم", "Today") },
    { value: yestVal, label: t("أمس", "Yesterday") },
  ];

  return (
    <div className="space-y-5" dir={dir}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-800">{t("سجل النشاطات", "Activity Log")}</h2>
          <p className="text-gray-400 text-sm mt-0.5">
            {totalCount} {t("نشاط مسجل", "recorded activities")} · {t("حد التصدير: 10,000 سجل", "Export limit: 10,000 rows")}
          </p>
        </div>
        <button
          onClick={() => exportAuditMut.mutate({
            format: "xlsx",
            ...(userFilter.trim() ? { userFilter: userFilter.trim() } : {}),
            ...(actionFilter ? { actionType: actionFilter } : {}),
            ...dateRange,
          })}
          disabled={exportAuditMut.isPending}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-sm font-semibold hover:bg-emerald-100 transition-all disabled:opacity-50"
        >
          <FileText size={13} /> {t("تصدير Excel", "Export Excel")}
        </button>
      </div>
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">{t("بحث بالمستخدم", "Search by User")}</label>
            <div className="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2">
              <Search size={13} className="text-gray-400 flex-shrink-0" />
              <input
                value={userFilter}
                onChange={e => { setUserFilter(e.target.value); setPage(1); }}
                placeholder={t("اسم المستخدم...", "Username...")}
                className="flex-1 text-sm outline-none"
              />
            </div>
          </div>
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">{t("نوع النشاط", "Activity Type")}</label>
            <select
              value={actionFilter}
              onChange={e => { setActionFilter(e.target.value); setPage(1); }}
              className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
            >
              <option value="">{t("الكل", "All")}</option>
              {actionOptions.map(opt => (
                <option key={opt.value} value={opt.value}>{en ? opt.labelEn : opt.labelAr}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">{t("التاريخ", "Date")}</label>
            <select
              value={dateFilter}
              onChange={e => { setDateFilter(e.target.value); setPage(1); }}
              className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
            >
              {DATE_OPTIONS.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </div>
        </div>
        {(userFilter || actionFilter !== allVal || dateFilter !== allVal) && (
          <button
            onClick={() => { setUserFilter(""); setActionFilter(allVal); setDateFilter(allVal); setPage(1); }}
            className="mt-2 text-xs text-purple-600 hover:underline flex items-center gap-1"
          >
            <RotateCcw size={11} /> {t("مسح الفلاتر", "Clear Filters")}
          </button>
        )}
      </div>
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-gray-100 bg-gray-50/60 flex items-center justify-between">
          <h3 className="font-bold text-gray-900 text-sm">{t("النشاطات", "Activities")}</h3>
          <span className="text-xs text-gray-400">{totalCount} {t("نشاط", "activities")}</span>
        </div>
        <div className="divide-y divide-gray-100">
          {isLoading && (
            <div className="px-5 py-8 text-center text-gray-400 text-sm">{t("جاري التحميل...", "Loading...")}</div>
          )}
          {!isLoading && shown.map((log, i) => (
            <div key={i} className="px-5 py-3.5 flex items-center gap-4 hover:bg-gray-50">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center text-base flex-shrink-0 bg-gray-50">{log.icon}</div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-800 truncate">{log.action}</p>
                <p className="text-xs text-gray-400 truncate">
                  {log.user}
                  {log.impersonatedBy ? ` · ${t("بالنيابة عن طريق", "impersonated by")}: ${log.impersonatedBy}` : ""}
                </p>
              </div>
              <span className="text-[10px] bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full flex-shrink-0">{log.type}</span>
              <span className="text-xs text-gray-400 w-20 text-left flex-shrink-0">{log.time}</span>
            </div>
          ))}
          {!isLoading && shown.length === 0 && (
            <div className="px-5 py-8 text-center text-gray-400 text-sm">{t("لا توجد نشاطات بالفلاتر المحددة", "No activities match the selected filters")}</div>
          )}
        </div>
        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
            <span>{t(`صفحة ${page} من ${totalPages}`, `Page ${page} of ${totalPages}`)}</span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50"
              >
                <ChevronRight size={13} /> {t("السابق", "Prev")}
              </button>
              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50"
              >
                {t("التالي", "Next")} <ChevronLeft size={13} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
