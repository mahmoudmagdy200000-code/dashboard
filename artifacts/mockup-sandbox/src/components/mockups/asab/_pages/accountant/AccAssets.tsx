import { useState, useEffect, useContext } from "react";
import {
  CheckCircle2,
  Eye,
  Download,
  Edit2,
  X,
  FileText,
  RotateCcw,
  Send,
  Paperclip,
  ChevronDown,
  ChevronUp,
  Filter,
  Search,
  Check,
  ArrowLeftRight,
  Plus,
  Save,
  Clock,
  Smartphone,
  Wallet,
  Upload,
  Bell,
  Building,
  GitMerge,
  Building2,
  Clipboard,
} from "lucide-react";
import {
  usePlatformAssets,
  usePlatformAssetAttachments,
  usePlatformAssetDrafts,
  useExportAssets,
  useAdminUploadTemplate,
  useCreatePlatformAsset,
  useConfirmPlatformAsset,
  usePatchAsset,
  useTransferPlatformAssetCustody,
  usePlatformAssetCustodyEmployees,
  usePreviewAssetsImport,
  useConfirmAssetsImport,
  useDownloadAssetImportTemplate,
} from "../../../../../api/queries";
import { api } from "../../../../../api/client";
import {
  AssetDraftContext,
  type AssetDraft,
  type AssetCatType,
} from "../../_shared/assetDraft";
import { useLang } from "../../_shared/LangContext";
import { fmtAmt } from "../../_shared/formatters";
import { BRANCHES } from "../../_shared/filterOps";
import { Card } from "../../components/Card";
import { Btn } from "../../components/Btn";
import { Badge } from "../../components/Badge";
import { KpiCard } from "../../components/KpiCard";
import type { PageProps } from "../../_shared/types";
import {
  ASSET_CATEGORY_OPTIONS,
  type BranchReportSummaryRow,
  buildPlatformAssetsQueryParams,
  canConfirmAssetRegistration,
  findBranchReportSummaryById,
  groupAssetsByBranchId,
  resolveAssetBranchIdentity,
  resolveAssetOriginalValueDisplay,
  resolveAssetStatusBadge,
  selectAssetsByBranchId,
} from "../../assetPresentation";

function ExcelImportModal({ onClose }: { onClose: () => void }) {
  const { t, lang, dir } = useLang();
  const uploadTemplateMut = useDownloadAssetImportTemplate();
  const previewMut = usePreviewAssetsImport();
  const importMut = useConfirmAssetsImport();
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  type ImportRow = {
    rowId: string;
    rowNumber: number;
    name: string;
    cat: string;
    branch: string;
    branchId: string;
    invNum: string;
    cost: number | null;
    usefulLife: number;
    custodian: string;
    selected: boolean;
    errors: Array<{ message?: string; messageAr?: string }>;
  };
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [result, setResult] = useState<import("../../../../../api/types/company").AssetImportResult | null>(null);

  const selectedRows = rows.filter((r) => r.selected);
  const validRows = rows.filter((r) => r.errors.length === 0);
  const allSelected = validRows.length > 0 && validRows.every((r) => r.selected);

  const branchGroups = selectedRows.reduce<Record<string, ImportRow[]>>(
    (acc, r) => {
      if (!acc[r.branchId]) acc[r.branchId] = [];
      acc[r.branchId].push(r);
      return acc;
    },
    {},
  );

  // Render the parsed rows returned by the server for this exact file.
  const pickFile = (f: File | null, name: string) => {
    if (!f) return;
    setPickedFile(f);
    setFileName(name);
    setRows([]);
    setBatchId(null);
    previewMut.mutate(f, {
      onSuccess: (preview) => {
        setBatchId(preview.batchId);
        setRows(preview.rows.map((row) => ({
          rowId: row.rowId,
          rowNumber: row.rowNumber,
          name: row.asset.name,
          cat: row.asset.category ?? "—",
          branch: row.asset.branchName ?? "—",
          branchId: row.asset.branchId ?? "",
          invNum: row.asset.invNum ?? "—",
          cost: row.asset.costHalalas === null ? null : row.asset.costHalalas / 100,
          usefulLife: row.asset.usefulLifeMonths ?? 0,
          custodian: row.asset.custodian ?? "—",
          selected: row.selected,
          errors: row.errors,
        })));
        setStep(2);
      },
    });
  };

  const confirmImport = () => {
    if (!pickedFile || !batchId || selectedRows.length === 0) return;
    importMut.mutate({ file: pickedFile, batchId, selectedRowIds: selectedRows.map((row) => row.rowId) }, {
      onSuccess: (saved) => { setResult(saved); setStep(3); },
    });
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={onClose}
      dir={dir}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-l from-emerald-700 to-emerald-600 text-white flex items-center justify-between flex-shrink-0">
          <div>
            <h3 className="font-bold text-base flex items-center gap-2">
              <Upload size={16} /> {t("استيراد أصول من Excel", "Import Assets from Excel")}
            </h3>
            <p className="text-emerald-200 text-xs mt-0.5">
              {t(
                "استيراد دفعي لأصول متعددة — يُرسَل لكل فرع إشعار مستقل على الموبايل",
                "Batch import for multiple assets — each branch receives an independent mobile notification",
              )}
            </p>
          </div>
          <div className="flex items-center gap-4">
            {/* Step indicator */}
            <div className="flex items-center gap-1">
              {([1, 2, 3] as const).map((s, i) => (
                <div key={s} className="flex items-center gap-1">
                  <div
                    className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold border-2 transition-all ${step >= s ? "bg-white text-emerald-700 border-white" : "bg-transparent text-emerald-300 border-emerald-400"}`}
                  >
                    {s}
                  </div>
                  {i < 2 && (
                    <div
                      className={`w-6 h-0.5 ${step > s ? "bg-white" : "bg-emerald-400/50"}`}
                    />
                  )}
                </div>
              ))}
            </div>
            <button
              onClick={onClose}
              className="text-emerald-200 hover:text-white ml-2"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Step labels */}
        <div className="flex border-b border-gray-100 bg-gray-50/60 flex-shrink-0">
          {[
            { n: 1, l: t("رفع الملف", "Upload File") },
            { n: 2, l: t("مراجعة البيانات", "Review Data") },
            { n: 3, l: t("تم الإرسال", "Submitted") },
          ].map((s) => (
            <div
              key={s.n}
              className={`flex-1 py-2.5 text-center text-xs font-semibold transition-colors ${step === s.n ? "text-emerald-700 border-b-2 border-emerald-600" : "text-gray-400"}`}
            >
              {s.l}
            </div>
          ))}
        </div>

        {/* ── STEP 1: Upload ─────────────────── */}
        {step === 1 && (
          <div className="p-8 flex flex-col items-center gap-6">
            {/* Drag-drop zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files[0];
                if (f) pickFile(f, f.name);
              }}
              className={`w-full border-2 border-dashed rounded-2xl p-12 flex flex-col items-center gap-4 cursor-pointer transition-all ${dragging ? "border-emerald-400 bg-emerald-50" : "border-gray-200 bg-gray-50 hover:border-emerald-300 hover:bg-emerald-50/40"}`}
              onClick={() =>
                document.getElementById("asab-asset-import-input")?.click()
              }
            >
              <input
                id="asab-asset-import-input"
                type="file"
                accept=".xlsx,.xls,.csv"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) pickFile(f, f.name);
                }}
              />
              <div className="w-16 h-16 rounded-2xl bg-emerald-100 flex items-center justify-center">
                <Upload size={28} className="text-emerald-600" />
              </div>
              <div className="text-center">
                <p className="font-bold text-gray-800 text-base">
                  {t("اسحب ملف Excel هنا أو اضغط للتصفح", "Drag an Excel file here or click to browse")}
                </p>
                <p className="text-gray-400 text-sm mt-1">
                  {t("يدعم: .xlsx · .xls · .csv — الحجم الأقصى 10MB", "Supports: .xlsx · .xls · .csv — Max size 10MB")}
                </p>
              </div>
              <Btn variant="primary">
                📂 {t("تصفح الملفات", "Browse Files")}
              </Btn>
            </div>

            {/* Template download */}
            <div className="w-full bg-blue-50 border border-blue-100 rounded-xl p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-blue-100 flex items-center justify-center text-lg">
                  📊
                </div>
                <div>
                  <p className="font-semibold text-blue-900 text-sm">
                    {t("قالب Excel الجاهز", "Ready Excel Template")}
                  </p>
                  <p className="text-blue-600 text-xs mt-0.5">
                    {t(
                      "حمّل القالب المطلوب بالأعمدة الصحيحة لضمان الاستيراد السليم",
                      "Download the required template with the exact columns for clean import",
                    )}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => uploadTemplateMut.mutate({ format: "xlsx", lang })} disabled={uploadTemplateMut.isPending} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-100 text-blue-700 text-xs font-semibold hover:bg-blue-200 disabled:opacity-50">
                  <Download size={13} /> XLSX
                </button>
                <button type="button" onClick={() => uploadTemplateMut.mutate({ format: "csv", lang })} disabled={uploadTemplateMut.isPending} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-100 text-blue-700 text-xs font-semibold hover:bg-blue-200 disabled:opacity-50">
                  <Download size={13} /> CSV
                </button>
              </div>
            </div>

            {/* Required columns info */}
            <div className="w-full bg-gray-50 border border-gray-100 rounded-xl p-4">
              <p className="text-xs font-bold text-gray-700 mb-2">
                {t("📋 الأعمدة المطلوبة في الملف:", "📋 Required file columns:")}
              </p>
              <div className="grid grid-cols-4 gap-2">
                {[
                  t("اسم الأصل", "Asset Name"),
                  t("الفئة", "Category"),
                  t("معرّف الفرع", "Branch ID"),
                  t("رقم الفاتورة", "Invoice No."),
                  t("التكلفة (ر.س)", "Cost (SAR)"),
                  t("العمر الافتراضي (شهر) — لا يُستخدم لحساب إهلاك", "Useful Life (mo) — not used for depreciation"),
                  t("أمين العهدة", "Custodian"),
                  t("ملاحظات", "Notes"),
                ].map((col) => (
                  <div
                    key={col}
                    className="flex items-center gap-1 text-[11px] text-gray-600"
                  >
                    <Check
                      size={10}
                      className="text-emerald-500 flex-shrink-0"
                    />
                    {col}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ── STEP 2: Preview table ──────────── */}
        {step === 2 && (
          <div className="flex flex-col flex-1 overflow-hidden">
            <div className="px-6 py-3 border-b border-gray-100 flex items-center justify-between flex-shrink-0 bg-emerald-50/40">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center text-base">
                  📊
                </div>
                <div>
                  <p className="font-bold text-gray-800 text-sm" dir="ltr">
                    {fileName || "assets_import.xlsx"}
                  </p>
                  <p className="text-xs text-gray-500">
                    {t(
                      `${rows.length} صف مُكتشف · ${selectedRows.length} محدد للاستيراد`,
                      `${rows.length} rows detected · ${selectedRows.length} selected for import`,
                    )}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer">
                  <input
                    type="checkbox"
                      checked={allSelected}
                      disabled={validRows.length === 0}
                    onChange={(e) =>
                      setRows((p) =>
                        p.map((r) => r.errors.length === 0 ? ({ ...r, selected: e.target.checked }) : r),
                      )
                    }
                    className="rounded"
                  />
                  {t("تحديد الكل", "Select All")}
                </label>
              </div>
            </div>

            {/* Table */}
            <div className="overflow-auto flex-1">
              <table className="w-full min-w-[700px] text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100 text-xs text-gray-500 font-semibold">
                    <th className="px-3 py-2.5 text-center w-8">✔</th>
                    <th className="px-3 py-2.5 text-right">{t("اسم الأصل", "Asset Name")}</th>
                    <th className="px-3 py-2.5 text-center">{t("الفئة", "Category")}</th>
                    <th className="px-3 py-2.5 text-right">{t("الفرع", "Branch")}</th>
                    <th className="px-3 py-2.5 text-center">{t("رقم الفاتورة", "Invoice No.")}</th>
                    <th className="px-3 py-2.5 text-center">{t("التكلفة", "Cost")}</th>
                    <th className="px-3 py-2.5 text-center">{t("العمر (شهر) — دون إهلاك", "Life (mo) — no depr.")}</th>
                    <th className="px-3 py-2.5 text-center">{t("أمين العهدة", "Custodian")}</th>
                    <th className="px-3 py-2.5 text-right">{t("التحقق", "Validation")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.rowId}
                      className={`border-b border-gray-50 hover:bg-gray-50/60 transition-colors ${r.errors.length ? "bg-red-50/70" : !r.selected ? "opacity-60" : ""}`}
                    >
                      <td className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={t(`تحديد الأصل ${r.name || "بلا اسم"} (صف ${r.rowId}) للاستيراد`, `Select asset ${r.name || "unnamed"} (row ${r.rowId}) for import`)}
                          checked={r.selected}
                          disabled={r.errors.length > 0}
                          onChange={(e) =>
                            setRows((p) =>
                              p.map((x) =>
                                x.rowId === r.rowId
                                  ? { ...x, selected: e.target.checked }
                                  : x,
                              ),
                            )
                          }
                          className="rounded"
                        />
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-gray-800">
                        {r.name}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <Badge className="bg-purple-50 text-purple-700 border border-purple-100 text-[10px]">
                          {r.cat}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-emerald-800" title={r.branchId}>{r.branch}</td>
                      <td className="px-3 py-2.5 text-center font-mono text-xs text-gray-500">
                        {r.invNum}
                      </td>
                      <td className="px-3 py-2.5 text-center font-mono font-bold text-gray-800">
                        {r.cost === null ? "—" : fmtAmt(r.cost)}
                      </td>
                      <td className="px-3 py-2.5 text-center text-gray-600">
                        {r.usefulLife}
                      </td>
                      <td className="px-3 py-2.5 text-center text-xs text-orange-700 font-semibold">
                        {r.custodian}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-red-700">{r.errors.map((error, index) => <p key={`${error.messageAr ?? error.message}-${index}`}>{lang === "ar" ? error.messageAr ?? error.message : error.message ?? error.messageAr}</p>)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-gray-50 border-t-2 border-gray-200">
                    <td
                      colSpan={5}
                      className="px-3 py-3 text-xs font-bold text-gray-600 text-right"
                    >
                      {t(`إجمالي الأصول المحددة (${selectedRows.length})`, `Total selected assets (${selectedRows.length})`)}
                    </td>
                    <td className="px-3 py-3 text-center font-mono font-bold text-emerald-700">
                      {fmtAmt(selectedRows.reduce((s, r) => s + (r.cost ?? 0), 0))}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Branch summary + action */}
            <div className="px-6 py-4 border-t border-gray-100 bg-gray-50/40 flex-shrink-0">
              <p className="text-xs font-bold text-gray-700 mb-2 flex items-center gap-1.5">
                <Smartphone size={12} className="text-emerald-600" /> {t("سيُرسَل إشعار مستقل على الموبايل لكل فرع:", "An independent mobile notification will be sent to each branch:")}
              </p>
              <div className="flex flex-wrap gap-2 mb-4">
                {Object.entries(branchGroups).map(([branch, brRows]) => (
                  <div
                    key={branch}
                    className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs"
                  >
                    <span className="font-semibold text-emerald-800">
                      {brRows[0]?.branch || branch}
                    </span>
                    <Badge className="bg-emerald-200 text-emerald-800 text-[9px]">
                      {t(`${brRows.length} أصل`, `${brRows.length} assets`)}
                    </Badge>
                    <span className="text-emerald-600 font-mono">
                      {fmtAmt(brRows.reduce((s, r) => s + (r.cost ?? 0), 0))}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex gap-3 justify-end">
                <Btn onClick={() => setStep(1)}>{t("← رجوع", "Back →")}</Btn>
                <Btn
                  variant="primary"
                  onClick={confirmImport}
                  disabled={selectedRows.length === 0 || !batchId || importMut.isPending}
                >
                  <Send size={13} /> {t(
                    `تأكيد الاستيراد وإرسال الإشعارات (${selectedRows.length} أصل · ${Object.keys(branchGroups).length} فروع)`,
                    `Confirm Import & Notify (${selectedRows.length} assets · ${Object.keys(branchGroups).length} branches)`,
                  )}
                </Btn>
              </div>
            </div>
          </div>
        )}

        {/* ── STEP 3: Success ─────────────────── */}
        {step === 3 && (
          <div className="p-8 flex flex-col items-center gap-6 text-center">
            <div className="w-20 h-20 rounded-full bg-emerald-100 flex items-center justify-center">
              <CheckCircle2 size={40} className="text-emerald-500" />
            </div>
            <div>
              <h3 className="font-bold text-gray-900 text-xl">
                {t("تم تثبيت نتيجة الاستيراد من الخادم", "Server import result confirmed")}
              </h3>
              <p className="text-gray-500 text-sm mt-1">
                {t(
                  `أنشأ الخادم ${result?.createdRows ?? 0} أصلًا من أصل ${result?.parsedRows ?? rows.length} صف.`,
                  `Server created ${result?.createdRows ?? 0} assets out of ${result?.parsedRows ?? rows.length} rows.`,
                )}
              </p>
            </div>
            <div className="w-full max-w-lg space-y-2">
              {(result?.createdAssets ?? []).map((asset) => (
                <div
                  key={asset.id}
                  className="flex items-center justify-between bg-emerald-50 border border-emerald-100 rounded-xl px-4 py-3"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 size={14} className="text-emerald-600" />
                    <span className="font-semibold text-emerald-900 text-sm">{asset.publicId} · {asset.name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-emerald-700 font-bold text-sm">
                      {fmtAmt(asset.costHalalas / 100)} {t("ر.س", "SAR")}
                    </span>
                    <Badge className="bg-blue-50 text-blue-700 border border-blue-100 text-[10px]">{asset.status}</Badge>
                  </div>
                </div>
              ))}
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 w-full max-w-lg">
              <p className="text-xs text-amber-800 font-semibold flex items-center gap-1.5">
                <Bell size={12} /> {t("انتظر تأكيد مديري الفروع", "Await branch managers' confirmation")}
              </p>
              <p className="text-xs text-amber-600 mt-1">
                {t(
                  "نتائج هذه القائمة من قاعدة البيانات؛ تظهر الأصول بحالة انتظار تأكيد الفرع وفق FR-06.",
                  "Results are live from the database; assets appear as pending branch confirmation per FR-06.",
                )}
              </p>
            </div>
            <Btn variant="primary" onClick={onClose}>
              <CheckCircle2 size={13} />{" "}
              {t("العودة إلى سجل الأصول", "Return to Asset Registry")}
            </Btn>
          </div>
        )}
      </div>
    </div>
  );
}

export function AccAssets({ navigate }: PageProps) {
  const { t, lang, dir } = useLang();
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [searchQuery, setSearchQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<"الكل" | string>("الكل");
  const [filterCat, setFilterCat] = useState<"الكل" | string>("الكل");
  const [filterBranchId, setFilterBranchId] = useState("الكل");
  const [filterBrandId, setFilterBrandId] = useState("الكل");
  const [filterYear, setFilterYear] = useState("الكل");
  const { data: apiAssetsPage } = usePlatformAssets(
    buildPlatformAssetsQueryParams({
      page,
      pageSize,
      search: searchQuery,
      status: filterStatus,
      category: filterCat,
      branchId: filterBranchId,
      brandId: filterBrandId,
      year: filterYear,
    }),
  );
  const { data: platformDrafts = [] } = usePlatformAssetDrafts();
  const exportAssetsMut = useExportAssets();
  const uploadTemplateMut = useAdminUploadTemplate();
  const createAssetMut = useCreatePlatformAsset();
  const confirmAssetMut = useConfirmPlatformAsset();
  const patchAssetMut = usePatchAsset();
  const transferCustodyMut = useTransferPlatformAssetCustody();
  const { drafts, discardDraft, confirmDraft } = useContext(AssetDraftContext);
  type AssetStatus =
    | "pending_branch"
    | "pending_accountant"
    | "confirmed"
    | "registered";
  type AssetCat = "معدات" | "تقنية" | "أثاث" | "مركبات" | "أخرى";
  interface TransferLog {
    date: string;
    from: string;
    to: string;
    note: string;
    by: string;
    actorName?: string | null;
  }
  interface AssetEntry {
    id: string;
    serverId: string;
    name: string;
    cat: AssetCat;
    branchId: string | null;
    branch: string;
    cost: number;
    costFormatted: string;
    originalValueDocumented: boolean;
    book: number;
    usefulLife: number;
    case_: "branch_upload" | "acc_register";
    status: AssetStatus;
    invNum: string;
    submittedBy: string;
    date: string;
    custodian: string;
    custodianId: string | null;
    history: TransferLog[];
    // Server-provided display strings — prefer these over the local maps so live
    // statuses (active/maintenance/retired) and categories (kitchen/…) render right.
    statusLabelAr?: string;
    categoryLabelAr?: string;
    purchaseDate?: string;
  }

  const CAT_ICON: Record<AssetCat, string> = {
    معدات: "🔧",
    تقنية: "💻",
    أثاث: "🪑",
    مركبات: "🚗",
    أخرى: "📦",
  };
  const CAT_CLR: Record<AssetCat, string> = {
    معدات: "bg-blue-500",
    تقنية: "bg-purple-500",
    أثاث: "bg-amber-500",
    مركبات: "bg-green-500",
    أخرى: "bg-gray-400",
  };

  const apiAssetsList = (apiAssetsPage as any)?.data ?? (apiAssetsPage as any);
  const [assets, setAssets] = useState<AssetEntry[]>([]);
  // The live API returns PlatformAsset rows (category/branchName/usefulLifeMonths,
  // no history/book/cat/case_), but this screen renders the richer AssetEntry
  // shape. Normalize each row with safe defaults so a missing field (e.g. the
  // absent `history` array) can never crash the page to a white screen.
  useEffect(() => {
    if (!Array.isArray(apiAssetsList)) return;
    const CAT_MAP: Record<string, AssetCat> = {
      معدات: "معدات",
      تقنية: "تقنية",
      أثاث: "أثاث",
      مركبات: "مركبات",
      أخرى: "أخرى",
      equipment: "معدات",
      tech: "تقنية",
      technology: "تقنية",
      devices: "تقنية",
      furniture: "أثاث",
      vehicle: "مركبات",
      vehicles: "مركبات",
      other: "أخرى",
    };
    const STATUSES: AssetStatus[] = [
      "pending_branch",
      "pending_accountant",
      "confirmed",
      "registered",
    ];
    const num = (v: any) => (typeof v === "number" && isFinite(v) ? v : 0);
    setAssets(
      apiAssetsList.map((a: any, i: number): AssetEntry => {
        const cost =
          a?.costHalalas != null ? num(a.costHalalas) / 100 : num(a?.cost);
        const book =
          a?.bookValueHalalas != null
            ? num(a.bookValueHalalas) / 100
            : a?.book != null
              ? num(a.book)
              : cost;
        const serverId = String(a?.id ?? a?.publicId ?? `FA-${i + 1}`);
        const rawStatus = typeof a?.status === "string" ? a.status : "unknown";
        const orig = resolveAssetOriginalValueDisplay({
          originalValueDocumented: a?.originalValueDocumented,
          originalValueHalalas: a?.originalValueHalalas,
          costHalalas: a?.costHalalas,
          cost: a?.cost,
        });
        const branch = resolveAssetBranchIdentity(a ?? {});
        return {
          id: a?.publicId ?? a?.id ?? `FA-${i + 1}`,
          serverId,
          name: a?.name ?? "—",
          cat: CAT_MAP[String(a?.cat ?? a?.category ?? "")] ?? "أخرى",
          branchId: branch.branchId,
          branch: branch.branch,
          cost,
          costFormatted: orig.formatted,
          originalValueDocumented: orig.documented,
          book,
          usefulLife: num(a?.usefulLife ?? a?.usefulLifeMonths) || 60,
          case_:
            (a?.caseType ?? a?.case_) === "branch_upload"
              ? "branch_upload"
              : "acc_register",
          status: rawStatus as AssetStatus,
          invNum: a?.invNum ?? "—",
          submittedBy: a?.submittedBy ?? "—",
          date: a?.purchaseDate ?? a?.date ?? a?.createdAt ?? "—",
          custodian: a?.custodian ?? "قيد التعيين",
          custodianId: a?.custodianId ?? null,
          history: Array.isArray(a?.history)
            ? a.history.map((item: any) => ({
                ...item,
                from: item.from ?? "—",
                to: item.to ?? "—",
                by: item.by ?? "—",
              }))
            : [],
          statusLabelAr: a?.statusLabelAr ?? undefined,
          categoryLabelAr: a?.categoryLabelAr ?? undefined,
          purchaseDate: a?.purchaseDate ?? undefined,
        };
      }),
    );
  }, [apiAssetsList]);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "branch_report">("list");
  const [filterBranch, setFilterBranch] = useState("الكل");
  const [assetAttach, setAssetAttach] = useState<{
    assetId: string;
    name: string;
  } | null>(null);
  const {
    data: assetAttachments = [],
    isLoading: attachmentsLoading,
  } = usePlatformAssetAttachments(assetAttach?.assetId);
  const openAuthorizedAttachment = async (downloadUrl: string) => {
    const res = await api.get(downloadUrl, { responseType: "blob" });
    const url = URL.createObjectURL(res.data);
    window.open(url, "_blank", "noopener,noreferrer");
  };
  const [showAddModal, setShowAddModal] = useState(false);
  const [showTransfer, setShowTransfer] = useState<string | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);

  // New asset form
  const [newAsset, setNewAsset] = useState({
    name: "",
    cat: "معدات" as AssetCat,
    branch: "",
    invNum: "",
    cost: "",
    usefulLife: "60",
    custodian: "",
    notes: "",
  });
  const [addSent, setAddSent] = useState(false);
  const [transferForm, setTransferForm] = useState({ employeeId: "", note: "" });
  const [transferRequestKey, setTransferRequestKey] = useState("");
  const transferAsset = assets.find((a) => a.serverId === showTransfer || a.id === showTransfer);
  const { data: transferEmployees = [] } = usePlatformAssetCustodyEmployees(transferAsset?.branchId ?? undefined);

  const [reviewingDraft, setReviewingDraft] = useState<string | null>(null);

  const confirmAsset = (id: string) => {
    // Do NOT optimistically mark confirmed before server confirmation succeeds;
    // invalidation on success updates the register from server truth.
    confirmAssetMut.mutate(id);
  };

  const apiBranches: Array<{ id: string; name: string; brandId?: string | null }> = Array.isArray(
    (apiAssetsPage as any)?.meta?.branches,
  )
    ? (apiAssetsPage as any).meta.branches
    : [];
  const resolveBranchId = (branchSelection: string) => {
    const selectedById = apiBranches.find((branch) => branch.id === branchSelection);
    if (selectedById) return selectedById.id;
    const nameMatches = apiBranches.filter(
      (branch) => branch.name === branchSelection,
    );
    return nameMatches.length === 1 ? nameMatches[0].id : null;
  };

  const confirmDraftToAssets = (draftId: string) => {
    if (!drafts.some((draft) => draft.draftId === draftId)) return;
    // The confirmation hook refreshes both drafts and register from persisted
    // server state; do not invent local IDs, branches, or per-unit values.
    confirmDraft(draftId);
    setReviewingDraft(null);
  };

  const apiBrands: Array<{ id: string; name: string }> = Array.isArray(
    (apiAssetsPage as any)?.meta?.brands,
  )
    ? (apiAssetsPage as any).meta.brands
    : [];
  const scopedApiBranches =
    filterBrandId === "الكل"
      ? apiBranches
      : apiBranches.filter((b) => !b.brandId || b.brandId === filterBrandId);
  const apiBranchReport: BranchReportSummaryRow[] | null = Array.isArray(
    (apiAssetsPage as any)?.meta?.branchReport,
  )
    ? (apiAssetsPage as any).meta.branchReport
    : null;

  const submitNewAsset = () => {
    if (!newAsset.name.trim() || !newAsset.branch.trim()) return;
    const branchId = resolveBranchId(newAsset.branch);
    if (!branchId) return;
    const CAT_KEY: Record<string, string> = {
      معدات: "kitchen",
      تقنية: "tech",
      أثاث: "furniture",
      مركبات: "vehicles",
      أخرى: "other",
    };
    createAssetMut.mutate(
      {
        name: newAsset.name,
        category: CAT_KEY[newAsset.cat] ?? "other",
        branchId,
        cost: Math.round((parseFloat(newAsset.cost) || 0) * 100), // SAR → halalas
        usefulLifeMonths: parseInt(newAsset.usefulLife) || 60,
        custodian: newAsset.custodian || undefined,
        invNum: newAsset.invNum || undefined,
        notes: newAsset.notes || undefined,
      },
      {
        onSuccess: () => {
          setAddSent(true);
          setTimeout(() => {
            setShowAddModal(false);
            setAddSent(false);
            setNewAsset({
              name: "",
              cat: "معدات",
              branch: "",
              invNum: "",
              cost: "",
              usefulLife: "60",
              custodian: "",
              notes: "",
            });
          }, 800);
        },
      },
    );
  };
  const openTransfer = (id: string) => {
    setTransferForm({ employeeId: "", note: "" });
    setTransferRequestKey(crypto.randomUUID());
    setShowTransfer(id);
  };
  const submitTransfer = (id: string) => {
    const asset = assets.find((a) => a.serverId === id || a.id === id);
    if (!asset || !transferForm.employeeId || !transferRequestKey) return;
    transferCustodyMut.mutate(
      {
        assetId: asset.serverId,
        fromEmployeeId: asset.custodianId,
        employeeId: transferForm.employeeId,
        reason: transferForm.note.trim() || "نقل عهدة",
        requestKey: transferRequestKey,
      },
      { onSuccess: () => {
          setShowTransfer(null);
          setTransferForm({ employeeId: "", note: "" });
          setTransferRequestKey("");
        } },
    );
  };

  const pendingAccountant = assets.filter(
    (a) => a.status === "pending_accountant",
  );
  const pendingBranch = assets.filter((a) => a.status === "pending_branch");
  const confirmed = assets.filter((a) => a.status === "confirmed");
  // Server performs status, category, brand, branch, year, and search filtering.
  const displayedAssets = assets;
  const ASSET_BRANCHES = groupAssetsByBranchId(assets);
  const ASSET_BRANCH_IDS = ASSET_BRANCHES.map(
    (group) => group.branchId ?? "__missing_branch_id__",
  );
  const branchFiltered =
    filterBranch === "الكل"
      ? assets
      : selectAssetsByBranchId(
          assets,
          filterBranch === "__missing_branch_id__" ? null : filterBranch,
        );
  const contextDrafts = drafts.filter((d) => d.status === "draft");
  const serverDrafts = (Array.isArray(platformDrafts) ? platformDrafts : [])
    .filter((d) => d.status === "draft" || d.status === "pending")
    .filter((sd) => !contextDrafts.some((cd) => cd.draftId === sd.id))
    .map((sd) => {
      const branchLabel = sd.branchName ?? sd.branchId ?? "—";
      return {
        draftId: sd.id,
        invNum: sd.invNum ?? sd.id,
        vendor: sd.vendor ?? "—",
        name: sd.name ?? sd.description ?? sd.invNum ?? sd.id,
        desc: sd.name ?? sd.description ?? sd.invNum ?? sd.id,
        cat: sd.category ?? "معدات",
        amount: typeof sd.costHalalas === "number" ? sd.costHalalas / 100 : (sd.amount ?? 0),
        branch: branchLabel,
        targetBranches:
          Array.isArray(sd.targetBranches) && sd.targetBranches.length > 0
            ? sd.targetBranches
            : [branchLabel],
        qty: typeof sd.qty === "number" && sd.qty > 0 ? sd.qty : 1,
        usefulLife: typeof sd.usefulLifeMonths === "number" ? sd.usefulLifeMonths : 60,
        custodian: sd.custodian ?? "قيد التعيين",
        date: sd.createdAt ?? "—",
        expOpId: sd.expenseOperationId ?? "",
        invoiceIndex: sd.invoiceIndex ?? 0,
        status: "draft" as const,
        suggestedCat: (sd.category as AssetCatType) ?? "معدات",
      };
    });
  const activeDrafts = [...contextDrafts, ...serverDrafts];

  const apiMeta = (apiAssetsPage as any)?.meta ?? {};
  const apiSummary = apiMeta?.summary ?? null;
  const totalPages = typeof apiMeta?.totalPages === "number" ? apiMeta.totalPages : 1;
  const totalCount = typeof apiMeta?.total === "number" ? apiMeta.total : assets.length;
  const pendingAccountantCount = apiSummary?.pendingAccountant ?? pendingAccountant.length;
  const pendingBranchCount = apiSummary?.pendingBranch ?? pendingBranch.length;
  const confirmedCount = apiSummary?.confirmed ?? confirmed.length;
  const bookValueTotalSar =
    typeof apiSummary?.bookValueTotal === "number"
      ? apiSummary.bookValueTotal / 100
      : assets.reduce((s, a) => s + a.book, 0);
  const reportBranchLabel = (branchId: string) =>
    branchId === "الكل"
      ? branchId
      : (ASSET_BRANCHES.find(
          (group) =>
            (group.branchId ?? "__missing_branch_id__") === branchId,
        )?.branchName ?? branchId);
  const reportBranchCount = (branchId: string) =>
    branchId === "الكل"
      ? apiBranchReport
        ? apiBranchReport.reduce((sum, row) => sum + row.count, 0)
        : assets.length
      : (findBranchReportSummaryById(
          apiBranchReport,
          branchId === "__missing_branch_id__" ? null : branchId,
        )?.count ??
        ASSET_BRANCHES.find(
          (group) =>
            (group.branchId ?? "__missing_branch_id__") === branchId,
        )?.assets.length ??
        0);

  return (
    <div className="space-y-5" dir={dir}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-gray-800">{t("الأصول الثابتة", "Fixed Assets")}</h2>
          <p className="text-gray-400 text-sm mt-0.5">
            {t("تسجيل وتتبع الأصول — سجل العهدة والنقل التاريخي بين الموظفين", "Asset registration & tracking — custody ledger and employee transfer history")}
          </p>
        </div>
        <div className="flex flex-col gap-2 items-start sm:items-end flex-shrink-0 max-w-full">
          {/* Row 1: view toggle + export */}
          <div className="flex items-center gap-2 overflow-x-auto max-w-full pb-1">
            <div className="flex items-center gap-1 bg-gray-100 rounded-xl p-1 flex-nowrap min-w-max">
              {(
                [
                  ["list", t("قائمة الأصول", "Assets List")],
                  ["branch_report", t("تقرير الفروع", "Branch Report")],
                ] as const
              ).map(([v, l]) => (
                <button
                  key={v}
                  onClick={() => setViewMode(v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${viewMode === v ? "bg-white text-gray-800 shadow-sm" : "text-gray-500 hover:text-gray-700"}`}
                >
                  {l}
                </button>
              ))}
            </div>
            <button
              onClick={() => exportAssetsMut.mutate({ format: "xlsx", category: filterCat, branchId: filterBranchId, brandId: filterBrandId, status: filterStatus, year: filterYear, search: searchQuery })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-50 text-gray-600 border border-gray-200 text-xs font-semibold hover:bg-gray-100 transition-all"
            >
              <FileText size={11} /> {t("تصدير Excel", "Export Excel")}
            </button>
          </div>
          {/* Row 2: import + add */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowImportModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 transition-all shadow-sm"
            >
              <Upload size={14} /> {t("استيراد من Excel", "Import from Excel")}
            </button>
            <button
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-purple-600 text-white text-sm font-bold hover:bg-purple-700 transition-all shadow-sm"
            >
              <Plus size={14} /> {t("إضافة أصل جديد", "Add New Asset")}
            </button>
          </div>
        </div>
      </div>

      {/* Brand filter bar for assets */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">
              {t("بحث بالاسم أو المطعم", "Search by name or branch")}
            </label>
            <div className="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2">
              <Search size={13} className="text-gray-400 flex-shrink-0" />
              <input
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={t("اسم الأصل أو الكود أو المسؤول...", "Asset name, code or custodian...")}
                className="flex-1 text-sm outline-none"
              />
            </div>
          </div>
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">
              {t("العلامة التجارية", "Brand")}
            </label>
            <select
              value={filterBrandId}
              onChange={(e) => {
                const nextBrand = e.target.value;
                setFilterBrandId(nextBrand);
                if (
                  nextBrand !== "الكل" &&
                  filterBranchId !== "الكل" &&
                  !apiBranches.some(
                    (b) => b.id === filterBranchId && b.brandId === nextBrand,
                  )
                ) {
                  setFilterBranchId("الكل");
                }
                setPage(1);
              }}
              className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
            >
              <option value="الكل">{t("الكل", "All")}</option>
              {apiBrands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">
              {t("الفرع", "Branch")}
            </label>
            <select
              value={filterBranchId}
              onChange={(e) => {
                setFilterBranchId(e.target.value);
                setPage(1);
              }}
              className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
            >
              <option value="الكل">{t("الكل", "All")}</option>
              {scopedApiBranches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold text-gray-500 block mb-1">
              {t("الفئة", "Category")}
            </label>
            <select
              value={filterCat}
              onChange={(e) => {
                setFilterCat(e.target.value);
                setPage(1);
              }}
              className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
            >
              <option value="الكل">{t("الكل", "All")}</option>
              {ASSET_CATEGORY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.icon} {t(c.labelAr, (c as any).labelEn ?? c.value)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* ── From-Expense Drafts Section ── */}
      {activeDrafts.length > 0 && (
        <div className="bg-gradient-to-l from-purple-50 to-indigo-50 border-2 border-purple-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 flex items-center justify-between border-b border-purple-100 bg-purple-100/40">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-purple-200 rounded-xl flex items-center justify-center">
                <GitMerge size={18} className="text-purple-700" />
              </div>
              <div>
                <h3 className="font-bold text-purple-900 text-base flex items-center gap-2">
                  مسودات محوّلة من المصروفات
                  <span className="bg-purple-600 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">
                    {activeDrafts.length}
                  </span>
                </h3>
                <p className="text-purple-600 text-xs mt-0.5">
                  راجع بيانات كل مسودة وأكّد إضافتها لسجل الأصول الثابتة
                </p>
              </div>
            </div>
            <button
              onClick={() => navigate("acc-expenses")}
              className="text-xs text-purple-600 hover:text-purple-800 flex items-center gap-1 border border-purple-200 px-3 py-1.5 rounded-lg hover:bg-purple-100 transition-all"
            >
              <Wallet size={12} /> {t("العودة للمصروفات", "Return to Expenses")}
            </button>
          </div>

          <div className="divide-y divide-purple-100">
            {activeDrafts.map((draft) => {
              const isReviewing = reviewingDraft === draft.draftId;
              const CAT_ICON_D: Record<AssetCatType, string> = {
                معدات: "🔧",
                تقنية: "💻",
                أثاث: "🪑",
                مركبات: "🚗",
                أخرى: "📦",
              };
              return (
                <div
                  key={draft.draftId}
                  className={`px-5 py-4 ${isReviewing ? "bg-white" : "hover:bg-purple-50/60"} transition-all`}
                >
                  {/* Draft row header */}
                  <div className="flex items-start gap-4">
                    <div className="w-10 h-10 bg-purple-100 rounded-xl flex items-center justify-center flex-shrink-0 text-xl">
                      {CAT_ICON_D[draft.cat]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-gray-800 text-sm">
                          {draft.assetName}
                        </span>
                        <span className="bg-purple-100 text-purple-700 text-[10px] font-bold px-2 py-0.5 rounded-full">
                          {draft.cat}
                        </span>
                        <span className="bg-amber-100 text-amber-700 text-[10px] font-semibold px-2 py-0.5 rounded-full">
                          مسودة
                        </span>
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-xs text-gray-500 flex-wrap">
                        <span className="flex items-center gap-1">
                          <Wallet size={10} /> من: {draft.invNum} ·{" "}
                          {draft.vendor}
                        </span>
                        <span>·</span>
                        <span className="font-mono font-bold text-purple-700">
                          {fmtAmt(draft.amount)} ر.س
                        </span>
                        <span>·</span>
                        <span>
                          {draft.targetBranches.length} فرع · {draft.qty} وحدة ·{" "}
                          {draft.usefulLife} شهر
                        </span>
                        <span>·</span>
                        <span>عهدة: {draft.custodian}</span>
                      </div>
                      <div className="flex gap-1.5 mt-1.5 flex-wrap">
                        {draft.targetBranches.map((b) => (
                          <span
                            key={b}
                            className="text-[10px] px-2 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-100 rounded-full font-semibold"
                          >
                            {b}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2 flex-shrink-0">
                      <button
                        onClick={() =>
                          setReviewingDraft(isReviewing ? null : draft.draftId)
                        }
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border ${isReviewing ? "bg-purple-100 border-purple-300 text-purple-700" : "bg-white border-gray-200 text-gray-600 hover:border-purple-300"}`}
                      >
                        <Eye size={11} /> {isReviewing ? "إخفاء" : "مراجعة"}
                      </button>
                      <button
                        onClick={() => discardDraft(draft.draftId)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-red-100 text-red-500 hover:bg-red-50 transition-all"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  </div>

                  {/* Review panel */}
                  {isReviewing && (
                    <div className="mt-4 bg-gray-50 rounded-xl border border-gray-200 p-4">
                      <p className="text-xs font-bold text-gray-700 mb-3 flex items-center gap-1.5">
                        <Eye size={12} /> مراجعة بيانات الأصل قبل الإضافة
                      </p>

                      {/* Two-column detail grid */}
                      <div className="grid grid-cols-2 gap-3 text-xs mb-4">
                        <div className="bg-white rounded-lg border border-gray-100 p-3">
                          <p className="text-[10px] text-gray-400 font-semibold mb-1">
                            بيانات المصروف الأصلي
                          </p>
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span className="text-gray-500">الفاتورة:</span>{" "}
                              <span className="font-mono font-bold text-purple-700">
                                {draft.invNum}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">المورد:</span>{" "}
                              <span className="font-semibold text-gray-800">
                                {draft.vendor}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">المبلغ:</span>{" "}
                              <span className="font-mono font-bold text-gray-800">
                                {fmtAmt(draft.amount)} ر.س
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">
                                الفرع المصدر:
                              </span>{" "}
                              <span className="font-semibold text-gray-800 text-[10px]">
                                {draft.expenseBranch}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">التاريخ:</span>{" "}
                              <span className="font-semibold text-gray-800">
                                {draft.expenseDate}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="bg-white rounded-lg border border-gray-100 p-3">
                          <p className="text-[10px] text-gray-400 font-semibold mb-1">
                            بيانات الأصل المحوّل
                          </p>
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span className="text-gray-500">اسم الأصل:</span>{" "}
                              <span className="font-semibold text-gray-800 text-[10px]">
                                {draft.assetName}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">الفئة:</span>{" "}
                              <span className="font-semibold text-gray-800">
                                {CAT_ICON_D[draft.cat]} {draft.cat}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">الكمية:</span>{" "}
                              <span className="font-semibold text-gray-800">
                                {draft.qty} وحدة × {draft.targetBranches.length}{" "}
                                فرع = {draft.qty * draft.targetBranches.length}{" "}
                                إجمالاً
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">
                                تكلفة الوحدة:
                              </span>{" "}
                              <span className="font-mono font-bold text-purple-700">
                                {fmtAmt(
                                  Math.round(
                                    draft.amount / Math.max(draft.qty, 1),
                                  ),
                                )}{" "}
                                ر.س
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">المسؤول:</span>{" "}
                              <span className="font-semibold text-gray-800">
                                {draft.custodian}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-500">العمر:</span>{" "}
                              <span className="font-semibold text-gray-800">
                                {draft.usefulLife} شهر
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Target branches */}
                      <div className="mb-4">
                        <p className="text-[10px] font-bold text-gray-500 mb-1.5">
                          الفروع التي ستُضاف إليها الأصول (
                          {draft.targetBranches.length})
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {draft.targetBranches.map((b) => (
                            <span
                              key={b}
                              className="text-[11px] px-3 py-1 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-full font-semibold"
                            >
                              {b}
                            </span>
                          ))}
                        </div>
                      </div>

                      {draft.notes && (
                        <div className="mb-4 bg-yellow-50 border border-yellow-100 rounded-lg p-2.5">
                          <p className="text-[10px] font-bold text-yellow-700">
                            ملاحظات المحاسب:
                          </p>
                          <p className="text-xs text-yellow-800 mt-0.5">
                            {draft.notes}
                          </p>
                        </div>
                      )}

                      <div className="flex gap-2">
                        <button
                          onClick={() => confirmDraftToAssets(draft.draftId)}
                          className="flex items-center gap-2 px-4 py-2 bg-gradient-to-l from-emerald-600 to-emerald-500 text-white rounded-xl text-sm font-bold hover:from-emerald-700 hover:to-emerald-600 transition-all shadow-sm"
                        >
                          <CheckCircle2 size={14} /> تأكيد الإضافة —{" "}
                          {draft.qty * draft.targetBranches.length} أصل لـ{" "}
                          {draft.targetBranches.length} فرع
                        </button>
                        <button
                          onClick={() => setReviewingDraft(null)}
                          className="px-3 py-2 border border-gray-200 rounded-xl text-xs text-gray-500 hover:bg-gray-50 transition-all"
                        >
                          إغلاق المراجعة
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <KpiCard
          label={t("بانتظار مراجعتي", "Awaiting My Review")}
          value={String(pendingAccountantCount)}
          sub={t("رُفعت من الفروع", "Uploaded from branches")}
          icon={<Clock size={18} className="text-blue-600" />}
          accent="blue"
        />
        <KpiCard
          label={t("بانتظار تأكيد الفرع", "Awaiting Branch Receipt")}
          value={String(pendingBranchCount)}
          sub={t("سجّلها المحاسب", "Registered by accountant")}
          icon={<Smartphone size={18} className="text-amber-600" />}
          accent="amber"
        />
        <KpiCard
          label={t("مؤكد ومسجّل", "Confirmed & Registered")}
          value={String(confirmedCount)}
          sub={t("تمت الموافقة", "Approved")}
          icon={<CheckCircle2 size={18} className="text-emerald-600" />}
          accent="emerald"
        />
        <KpiCard
          label={t("القيمة الدفترية", "Book Value")}
          value={`${(bookValueTotalSar / 1000).toFixed(0)}K`}
          sub={t("ر.س — كل الأصول", "SAR — all assets")}
          icon={<Building2 size={18} className="text-purple-600" />}
          accent="purple"
        />
      </div>

      {/* ── BRANCH REPORT VIEW ─────────────────────────────────────── */}
      {viewMode === "branch_report" && (
        <div className="space-y-4">
          {/* Branch filter chips */}
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
            <p className="text-[11px] font-semibold text-gray-500 mb-2">
              اختر الفرع
            </p>
            <div className="flex flex-wrap gap-2">
              {["الكل", ...ASSET_BRANCH_IDS].map((b) => (
                <button
                  key={b}
                  onClick={() => setFilterBranch(b)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all border ${filterBranch === b ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-gray-600 border-gray-200 hover:border-indigo-300"}`}
                >
                  {reportBranchLabel(b)}
                  <span
                    className={`text-[9px] px-1.5 rounded-full font-bold ${filterBranch === b ? "bg-white text-indigo-700" : "bg-gray-100 text-gray-600"}`}
                  >
                    {reportBranchCount(b)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Branch groups */}
          {(filterBranch === "الكل"
            ? ASSET_BRANCHES
            : ASSET_BRANCHES.filter(
                (group) =>
                  (group.branchId ?? "__missing_branch_id__") === filterBranch,
              )
          ).map((branchGroup) => {
              const br = branchGroup.branchName;
              const brAssets = selectAssetsByBranchId(
                assets,
                branchGroup.branchId,
              );
              if (!brAssets.length) return null;
              const reportRow = findBranchReportSummaryById(
                apiBranchReport,
                branchGroup.branchId,
              );
              const documentedAssets = brAssets.filter(
                (a) => a.originalValueDocumented,
              );
              const totalCost = reportRow
                ? reportRow.totalCostHalalas === null ? null : reportRow.totalCostHalalas / 100
                : documentedAssets.length ? documentedAssets.reduce((s, a) => s + a.cost, 0) : null;
              const undocumentedCount = reportRow
                ? reportRow.undocumentedCount
                : brAssets.filter((a) => !a.originalValueDocumented).length;
              const totalBook = reportRow
                ? reportRow.totalBookHalalas / 100
                : brAssets.reduce((s, a) => s + a.book, 0);
              const displayCount = reportRow
                ? reportRow.count
                : brAssets.length;
              return (
                <div
                  key={branchGroup.branchId ?? "missing-branch-id"}
                  className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden"
                >
                  <div className="px-5 py-3.5 bg-gradient-to-l from-indigo-50 to-blue-50 border-b border-indigo-100 flex items-center justify-between">
                    <div>
                      <h3 className="font-bold text-indigo-900 text-sm">
                        {br}
                      </h3>
                      <p className="text-[11px] text-indigo-600 mt-0.5">
                        {displayCount} أصل · {t("إجمالي القيمة الأصلية الموثقة", "documented original value total")}:{" "}
                        <span className="font-mono font-bold">
                          {totalCost === null ? "—" : `${fmtAmt(totalCost)} ر.س`}
                        </span>{" "}
                        · دفترية:{" "}
                        <span className="font-mono font-bold">
                          {fmtAmt(totalBook)} ر.س
                        </span>
                        {undocumentedCount > 0 && (
                          <span className="text-amber-700">
                            {" · "}{t("أصول بلا قيمة أصلية موثقة", "assets without documented original value")}: {undocumentedCount}
                          </span>
                        )}
                        {!reportRow && ` (${t("معاينة الصفحة فقط", "displayed page preview only")})`}
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[600px] text-xs" dir={dir}>
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2.5 text-right font-semibold text-gray-600">
                          الأصل
                        </th>
                        <th className="px-4 py-2.5 text-center font-semibold text-gray-600">
                          الفئة
                        </th>
                        <th className="px-4 py-2.5 text-center font-semibold text-gray-600">
                          التكلفة
                        </th>
                        <th className="px-4 py-2.5 text-center font-semibold text-gray-600">
                          الدفترية
                        </th>
                        <th className="px-4 py-2.5 text-center font-semibold text-orange-700 bg-orange-50/60">
                          تحت عهدة
                        </th>
                        <th className="px-4 py-2.5 text-center font-semibold text-gray-600">
                          الحالة
                        </th>
                        <th className="px-4 py-2.5 text-center font-semibold text-gray-600">
                          سجل النقل
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50">
                      {brAssets.map((a) => {
                        const cfg = resolveAssetStatusBadge(
                          a.status,
                          a.statusLabelAr,
                        );
                        return (
                          <tr key={a.id} className="hover:bg-gray-50/60">
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <span className="text-lg">
                                  {CAT_ICON[a.cat]}
                                </span>
                                <div>
                                  <p className="font-semibold text-gray-800">
                                    {a.name}
                                  </p>
                                  <p className="text-[10px] text-gray-400 font-mono">
                                    {a.id} · {a.invNum}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-center">
                              <Badge className="bg-gray-100 text-gray-600 text-[10px]">
                                {a.categoryLabelAr ?? a.cat}
                              </Badge>
                            </td>
                            <td
                              className={`px-4 py-3 text-center font-mono font-bold ${a.originalValueDocumented ? "text-gray-800" : "text-amber-700 font-sans text-[11px]"}`}
                            >
                              {a.costFormatted}
                            </td>
                            <td className="px-4 py-3 text-center font-mono text-gray-600">
                              {fmtAmt(a.book)}
                            </td>
                            <td className="px-4 py-3 text-center bg-orange-50/30">
                              <div className="flex flex-col items-center gap-0.5">
                                <span className="text-orange-800 font-semibold text-[11px]">
                                  {a.custodian}
                                </span>
                                {a.history.length > 1 && (
                                  <span className="text-[9px] text-orange-500">
                                    {a.history.length} عملية نقل
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-center">
                              <Badge className={`${cfg.cls} text-[10px]`}>
                                {a.statusLabelAr ?? cfg.label}
                              </Badge>
                            </td>
                            <td className="px-4 py-3 text-center">
                              <button
                                onClick={() =>
                                  setExpandedId(
                                    expandedId === a.id ? null : a.id,
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 text-indigo-600 text-[10px] hover:bg-indigo-100 transition-all"
                              >
                                <Clock size={9} /> التاريخ ({a.history.length})
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </div>
                  {/* History panels */}
                  {brAssets
                    .filter((a) => expandedId === a.id)
                    .map((a) => (
                      <div
                        key={a.id}
                        className="px-5 pb-4 pt-2 bg-indigo-50/30 border-t border-indigo-100"
                      >
                        <p className="text-[11px] font-bold text-indigo-800 mb-2">
                          📋 سجل العهدة والنقل — {a.name}
                        </p>
                        <div className="space-y-2">
                          {a.history.map((h, hi) => (
                            <div
                              key={hi}
                              className="flex items-start gap-3 text-xs"
                            >
                              <div className="w-5 h-5 rounded-full bg-indigo-200 text-indigo-800 text-[9px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5">
                                {hi + 1}
                              </div>
                              <div className="flex-1 bg-white rounded-lg border border-indigo-100 px-3 py-2">
                                <div className="flex items-center justify-between">
                                  <span className="font-bold text-gray-700">
                                    {h.date} — {h.actorName || h.by}
                                  </span>
                                  {h.from !== "—" && (
                                    <span className="text-[10px] text-gray-400">
                                      {h.from} →{" "}
                                      <span className="text-indigo-700 font-semibold">
                                        {h.to}
                                      </span>
                                    </span>
                                  )}
                                </div>
                                <p className="text-gray-500 mt-0.5">{h.note}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="mt-3 flex gap-2">
                          <Btn size="sm" onClick={() => openTransfer(a.serverId)}>
                            <ArrowLeftRight size={11} />{" "}
                            {t("نقل عهدة", "Transfer Custody")}
                          </Btn>
                        </div>
                      </div>
                    ))}
                </div>
              );
            },
          )}
        </div>
      )}

      {/* ── LIST VIEW ─────────────────────────────────────────────── */}
      {viewMode === "list" && (
        <div className="space-y-4">
          {/* Workflow explanation */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div
              className="bg-blue-50/60 border border-blue-100 rounded-xl p-3"
              dir={dir}
            >
              <div className="flex items-center gap-2 mb-1">
                <Smartphone size={14} className="text-blue-600 flex-shrink-0" />
                <span className="text-xs font-bold text-blue-800">
                  {t("الحالة 1 — مدير الفرع يرفع عبر الموبايل", "Path 1 — Branch Manager uploads via mobile")}
                </span>
              </div>
              <p className="text-[11px] text-blue-600">
                {t("يرفع مدير الفرع صورة الأصل والفاتورة → يستلمها المحاسب هنا → يراجعها ويسجّلها", "Branch Manager uploads asset & invoice photos → Accountant receives & confirms registration")}
              </p>
            </div>
            <div
              className="bg-amber-50/60 border border-amber-100 rounded-xl p-3"
              dir={dir}
            >
              <div className="flex items-center gap-2 mb-1">
                <Clipboard size={14} className="text-amber-600 flex-shrink-0" />
                <span className="text-xs font-bold text-amber-800">
                  {t("الحالة 2 — المحاسب يسجّل الفاتورة", "Path 2 — Accountant registers invoice")}
                </span>
              </div>
              <p className="text-[11px] text-amber-600">
                {t("المحاسب يسجّل الأصل → يُرسل إشعاراً لمدير الفرع → مدير الفرع يؤكد الاستلام", "Accountant registers asset → Branch Manager is notified → Branch Manager confirms receipt")}
              </p>
            </div>
          </div>

          {/* Filters: Status + Category + Year */}
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                  {t("الحالة", "Status")}
                </label>
                <select
                  value={filterStatus}
                  onChange={(e) => {
                    setFilterStatus(e.target.value);
                    setPage(1);
                  }}
                  className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
                >
                  <option value="الكل">{t(`الكل — ${totalCount} أصل`, `All — ${totalCount} assets`)}</option>
                  <option value="pending_accountant">
                    {t(`ينتظر مراجعة المحاسب (${pendingAccountantCount})`, `Awaiting Accountant Review (${pendingAccountantCount})`)}
                  </option>
                  <option value="pending_branch">
                    {t(`ينتظر تأكيد الفرع (${pendingBranchCount})`, `Awaiting Branch Confirmation (${pendingBranchCount})`)}
                  </option>
                  <option value="confirmed">
                    {t(`مؤكد — مكتمل (${confirmedCount})`, `Confirmed (${confirmedCount})`)}
                  </option>
                  <option value="active">{t("نشط", "Active")}</option>
                  <option value="maintenance">{t("صيانة", "Maintenance")}</option>
                  <option value="retired">{t("مستبعد", "Retired")}</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                  {t("تصنيف الأصل", "Asset Category")}
                </label>
                <select
                  value={filterCat}
                  onChange={(e) => {
                    setFilterCat(e.target.value);
                    setPage(1);
                  }}
                  className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
                >
                  <option value="الكل">{t("الكل", "All")}</option>
                  {ASSET_CATEGORY_OPTIONS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.icon} {t(c.labelAr, (c as any).labelEn ?? c.value)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-gray-500 block mb-1">
                  {t("سنة الشراء", "Purchase Year")}
                </label>
                <select
                  value={filterYear}
                  onChange={(e) => {
                    setFilterYear(e.target.value);
                    setPage(1);
                  }}
                  className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
                >
                  {["الكل", "2026", "2025", "2024", "2023", "2022"].map((y) => (
                    <option key={y} value={y}>
                      {y === "الكل" ? t("الكل", "All") : y}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                {(filterStatus !== "الكل" ||
                  filterCat !== "الكل" ||
                  filterYear !== "الكل" ||
                  filterBrandId !== "الكل" ||
                  filterBranchId !== "الكل" ||
                  searchQuery !== "") && (
                  <button
                    onClick={() => {
                      setFilterStatus("الكل");
                      setFilterCat("الكل");
                      setFilterYear("الكل");
                      setFilterBrandId("الكل");
                      setFilterBranchId("الكل");
                      setSearchQuery("");
                      setPage(1);
                    }}
                    className="text-xs text-purple-600 hover:underline flex items-center gap-1 pb-2"
                  >
                    <RotateCcw size={11} /> {t("مسح الفلاتر", "Clear filters")}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Assets list */}
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-gray-100 bg-gray-50/60 flex items-center justify-between">
              <h3 className="font-bold text-gray-900 text-sm">
                {t("سجل الأصول — اضغط لعرض التفاصيل والتاريخ", "Assets Register — click to view details & history")}
              </h3>
              <span className="text-xs text-gray-400">
                {displayedAssets.length} {t("أصل", "assets")}
              </span>
            </div>
            {displayedAssets.map((a) => {
              const isExpanded = expandedId === a.id;
              const cfg = resolveAssetStatusBadge(a.status, a.statusLabelAr);
              return (
                <div
                  key={a.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <div
                    className={`px-5 py-4 flex items-center gap-4 hover:bg-gray-50/70 cursor-pointer ${isExpanded ? "bg-purple-50/20" : ""}`}
                    onClick={() => setExpandedId(isExpanded ? null : a.id)}
                  >
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg flex-shrink-0 ${CAT_CLR[a.cat]}`}
                    >
                      {CAT_ICON[a.cat]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-gray-800 text-sm">
                          {a.name}
                        </span>
                        <Badge className="bg-gray-50 text-gray-600 border border-gray-200 text-[10px]">
                          {lang === "en" ? (a.cat === "معدات" ? "Equipment" : a.cat === "تقنية" ? "Tech" : a.cat === "أثاث" ? "Furniture" : a.cat === "مركبات" ? "Vehicles" : "Other") : (a.categoryLabelAr ?? a.cat)}
                        </Badge>
                        <Badge className={`${cfg.cls} text-[10px]`}>
                          {lang === "en" ? a.status : (a.statusLabelAr ?? cfg.label)}
                        </Badge>
                        {a.case_ === "branch_upload" ? (
                          <Badge className="bg-blue-50 text-blue-600 text-[10px]">
                            <Smartphone size={9} className="ml-0.5" /> {t("مُرفوع من الفرع", "Branch Upload")}
                          </Badge>
                        ) : (
                          <Badge className="bg-amber-50 text-amber-600 text-[10px]">
                            <Clipboard size={9} className="ml-0.5" /> {t("سجّله المحاسب", "Accountant Registered")}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-0.5">
                        <p className="text-xs text-gray-400">
                          {a.branch} · {a.date}
                        </p>
                        <span className="text-[10px] text-orange-700 font-semibold">
                          {t("عهدة:", "Custodian:")} {a.custodian}
                        </span>
                        {a.history.length > 1 && (
                          <span className="text-[10px] bg-indigo-50 text-indigo-600 px-1.5 py-0.5 rounded font-bold">
                            {a.history.length} نقل
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-left text-sm">
                      <p className="font-mono font-bold text-gray-800">
                        {a.costFormatted}
                      </p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        دفترية: {fmtAmt(a.book)} ر.س
                      </p>
                    </div>
                    {isExpanded ? (
                      <ChevronUp size={14} className="text-gray-400" />
                    ) : (
                      <ChevronDown size={14} className="text-gray-400" />
                    )}
                  </div>

                  {isExpanded && (
                    <div className="px-5 pb-5 bg-gray-50/40 space-y-3">
                      <div className="grid grid-cols-4 gap-3 mt-2">
                        <div className="bg-white rounded-xl border border-gray-100 p-3">
                          <p className="text-[10px] font-semibold text-gray-400 mb-1">
                            رقم الفاتورة
                          </p>
                          <p className="text-sm font-bold font-mono text-purple-700">
                            {a.invNum}
                          </p>
                        </div>
                        <div className="bg-white rounded-xl border border-gray-100 p-3">
                          <p className="text-[10px] font-semibold text-gray-400 mb-1">
                            التكلفة الأصلية
                          </p>
                          <p className="text-sm font-bold font-mono">
                            {a.costFormatted}
                          </p>
                        </div>
                        <div className="bg-white rounded-xl border border-gray-100 p-3">
                          <p className="text-[10px] font-semibold text-gray-400 mb-1">
                            القيمة الدفترية
                          </p>
                          <p className="text-sm font-bold font-mono">
                            {fmtAmt(a.book)} ر.س
                          </p>
                        </div>
                        <div className="bg-white rounded-xl border border-orange-100 p-3 bg-orange-50/30">
                          <p className="text-[10px] font-semibold text-orange-500 mb-1">
                            تحت عهدة
                          </p>
                          <p className="text-sm font-bold text-orange-800">
                            {a.custodian}
                          </p>
                        </div>
                      </div>

                      <button
                        onClick={() =>
                          setAssetAttach({ assetId: a.serverId, name: a.name })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-100 text-xs font-semibold border border-blue-200 transition-all"
                      >
                        <Paperclip size={11} /> عرض المرفقات (صورة الأصل +
                        الفاتورة)
                      </button>

                      {/* Transfer history */}
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-xs font-bold text-gray-700">
                            📋 سجل العهدة والنقل
                          </p>
                          <button
                            onClick={() => openTransfer(a.serverId)}
                            className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
                          >
                            <ArrowLeftRight size={11} /> نقل عهدة
                          </button>
                        </div>
                        <div className="space-y-2">
                          {a.history.map((h, hi) => (
                            <div
                              key={hi}
                              className="flex items-start gap-3 text-xs"
                            >
                              <div
                                className={`w-5 h-5 rounded-full text-[9px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5 ${hi === a.history.length - 1 ? "bg-indigo-600 text-white" : "bg-gray-200 text-gray-600"}`}
                              >
                                {hi + 1}
                              </div>
                              <div className="flex-1 bg-white rounded-lg border border-gray-100 px-3 py-2">
                                <div className="flex items-center justify-between">
                                  <span className="font-bold text-gray-700">
                                    {h.date} · {h.actorName || h.by}
                                  </span>
                                  {h.from !== "—" && (
                                    <span className="text-[10px] text-gray-400 font-mono">
                                      {h.from} →{" "}
                                      <span className="text-indigo-700 font-semibold">
                                        {h.to}
                                      </span>
                                    </span>
                                  )}
                                </div>
                                <p className="text-gray-500 mt-0.5">{h.note}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Workflow state actions */}
                      {canConfirmAssetRegistration(a.status) && (
                        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-start gap-3">
                          <Smartphone
                            size={16}
                            className="text-blue-600 mt-0.5 flex-shrink-0"
                          />
                          <div className="flex-1">
                            <p className="text-sm font-bold text-blue-900">
                              الخطوة: مراجعة وتأكيد التسجيل
                            </p>
                            <p className="text-xs text-blue-600 mt-0.5">
                              رُفع الأصل من الفرع. راجع البيانات والمرفقات ثم
                              أكّد التسجيل الرسمي.
                            </p>
                          </div>
                          <Btn
                            size="sm"
                            variant="success"
                            onClick={() => confirmAsset(a.serverId)}
                          >
                            <CheckCircle2 size={12} /> تأكيد التسجيل
                          </Btn>
                        </div>
                      )}
                      {a.status === "pending_branch" && (
                        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
                          <Smartphone
                            size={16}
                            className="text-amber-600 mt-0.5 flex-shrink-0"
                          />
                          <div className="flex-1">
                            <p className="text-sm font-bold text-amber-900">
                              بانتظار تأكيد الفرع على الموبايل
                            </p>
                            <p className="text-xs text-amber-600 mt-0.5">
                              أُرسل إشعار لمدير الفرع لتأكيد الاستلام الفعلي.
                            </p>
                          </div>
                          <Badge className="bg-amber-100 text-amber-700 text-xs flex-shrink-0">
                            ⏳ ينتظر الفرع
                          </Badge>
                        </div>
                      )}
                      {a.status === "confirmed" && (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center gap-3">
                          <CheckCircle2
                            size={16}
                            className="text-emerald-600 flex-shrink-0"
                          />
                          <p className="text-sm text-emerald-800 font-medium">
                            مكتمل — تم التأكيد من كلا الطرفين. الأصل مسجّل
                            رسمياً.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-between bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-3">
              <span className="text-xs text-gray-500">
                صفحة {page} من {totalPages} ({totalCount} أصل)
              </span>
              <div className="flex items-center gap-2">
                <Btn
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  السابق
                </Btn>
                <Btn
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  التالي
                </Btn>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── ADD ASSET MODAL ──────────────────────────────────────── */}
      {showAddModal && (
        <div
          className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-6"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            dir={dir}
          >
            <div className="px-6 py-4 bg-gradient-to-l from-purple-700 to-purple-600 text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">إضافة أصل ثابت جديد</h3>
                <p className="text-purple-200 text-xs mt-0.5">
                  يُرسَل للفرع تلقائياً لتأكيد الاستلام بعد الحفظ
                </p>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-purple-200 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            {addSent ? (
              <div className="p-10 flex flex-col items-center justify-center text-center">
                <CheckCircle2 size={48} className="text-emerald-500 mb-3" />
                <p className="font-bold text-gray-900 text-lg">
                  تم إرسال الإشعار للفرع!
                </p>
                <p className="text-gray-500 text-sm mt-1">
                  سيتلقى مدير الفرع إشعاراً على تطبيق الموبايل لتأكيد الاستلام
                </p>
              </div>
            ) : (
              <div className="p-6 space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="col-span-2">
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      اسم الأصل *
                    </label>
                    <input
                      value={newAsset.name}
                      onChange={(e) =>
                        setNewAsset((p) => ({ ...p, name: e.target.value }))
                      }
                      placeholder="مثال: ثلاجة عرض — باناسونيك 600L"
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      الفئة *
                    </label>
                    <select
                      value={newAsset.cat}
                      onChange={(e) =>
                        setNewAsset((p) => ({
                          ...p,
                          cat: e.target.value as AssetCat,
                        }))
                      }
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none"
                    >
                      {(
                        [
                          "معدات",
                          "تقنية",
                          "أثاث",
                          "مركبات",
                          "أخرى",
                        ] as AssetCat[]
                      ).map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      الفرع *
                    </label>
                    <select
                      value={newAsset.branch}
                      onChange={(e) =>
                        setNewAsset((p) => ({ ...p, branch: e.target.value }))
                      }
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none"
                    >
                      <option value="">
                        {t("-- اختر الفرع --", "-- Select Branch --")}
                      </option>
                      {apiBranches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      رقم الفاتورة
                    </label>
                    <input
                      value={newAsset.invNum}
                      onChange={(e) =>
                        setNewAsset((p) => ({ ...p, invNum: e.target.value }))
                      }
                      placeholder="INV-XXXX"
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none"
                      dir="ltr"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      التكلفة الإجمالية (ر.س) *
                    </label>
                    <input
                      value={newAsset.cost}
                      onChange={(e) =>
                        setNewAsset((p) => ({ ...p, cost: e.target.value }))
                      }
                      placeholder="0.00"
                      type="number"
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none text-center font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      {t("العمر الافتراضي (شهر) — لا يُستخدم لحساب إهلاك", "Useful life (months) — not used for depreciation")}
                    </label>
                    <input
                      value={newAsset.usefulLife}
                      onChange={(e) =>
                        setNewAsset((p) => ({
                          ...p,
                          usefulLife: e.target.value,
                        }))
                      }
                      type="number"
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none text-center font-mono"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      المسؤول / الموظف (اسم أمين العهدة)
                    </label>
                    <input
                      value={newAsset.custodian}
                      onChange={(e) =>
                        setNewAsset((p) => ({
                          ...p,
                          custodian: e.target.value,
                        }))
                      }
                      placeholder="اسم مدير الفرع أو الموظف المسؤول"
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-xs font-semibold text-gray-600 block mb-1">
                      ملاحظات
                    </label>
                    <textarea
                      value={newAsset.notes}
                      onChange={(e) =>
                        setNewAsset((p) => ({ ...p, notes: e.target.value }))
                      }
                      rows={2}
                      placeholder="أي ملاحظات إضافية..."
                      className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-purple-400 outline-none resize-none"
                    />
                  </div>
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
                  <Smartphone
                    size={14}
                    className="text-amber-600 flex-shrink-0 mt-0.5"
                  />
                  <p className="text-xs text-amber-700">
                    بعد الحفظ، سيتلقى مدير الفرع إشعاراً فورياً على تطبيق
                    الموبايل لتأكيد استلام الأصل وإضافته رسمياً لأصول الفرع.
                  </p>
                </div>
                <div className="flex gap-3 justify-end">
                  <Btn onClick={() => setShowAddModal(false)}>
                    {t("إلغاء", "Cancel")}
                  </Btn>
                  <Btn
                    variant="primary"
                    onClick={submitNewAsset}
                    disabled={
                      !newAsset.name || !newAsset.branch || !newAsset.cost
                    }
                  >
                    <Send size={13} />{" "}
                    {t("حفظ وإرسال للفرع", "Save & Send to Branch")}
                  </Btn>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── TRANSFER CUSTODY MODAL ──────────────────────────────── */}
      {showTransfer && (
        <div
          className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-6"
          onClick={() => setShowTransfer(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            dir={dir}
          >
            <div className="px-5 py-4 bg-gradient-to-l from-indigo-700 to-indigo-600 text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">نقل عهدة الأصل</h3>
                <p className="text-indigo-200 text-xs mt-0.5">
                  {assets.find((a) => a.serverId === showTransfer || a.id === showTransfer)?.name}
                </p>
              </div>
              <button
                onClick={() => setShowTransfer(null)}
                className="text-indigo-200 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-xl border border-gray-100">
                <div className="text-center flex-1">
                  <p className="text-[10px] text-gray-500 mb-0.5">الحالي</p>
                  <p className="font-bold text-gray-800 text-sm">
                    {assets.find((a) => a.serverId === showTransfer || a.id === showTransfer)?.custodian}
                  </p>
                </div>
                <ArrowLeftRight size={16} className="text-indigo-500" />
                <div className="text-center flex-1">
                  <p className="text-[10px] text-gray-500 mb-0.5">الجديد</p>
                  <p className="font-bold text-indigo-700 text-sm">
                    {transferEmployees.find((employee) => employee.id === transferForm.employeeId)?.name || "—"}
                  </p>
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-gray-600 block mb-1">
                  الموظف الجديد *
                </label>
                <select
                  value={transferForm.employeeId}
                  onChange={(e) => setTransferForm((p) => ({ ...p, employeeId: e.target.value }))}
                  className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-indigo-400 outline-none"
                >
                  <option value="">اختر موظفًا</option>
                  {transferEmployees.filter((employee) => employee.status === "active" && employee.branchId === transferAsset?.branchId).map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.name} — {employee.empNumber || employee.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-gray-600 block mb-1">
                  سبب النقل
                </label>
                <input
                  value={transferForm.note}
                  onChange={(e) =>
                    setTransferForm((p) => ({ ...p, note: e.target.value }))
                  }
                  placeholder="مثال: نقل الفرع، تغيير المناوبة..."
                  className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:border-indigo-400 outline-none"
                />
              </div>
              <div className="flex gap-3 justify-end">
                <Btn onClick={() => setShowTransfer(null)}>
                  {t("إلغاء", "Cancel")}
                </Btn>
                <Btn
                  variant="primary"
                  onClick={() => submitTransfer(showTransfer)}
                  disabled={!transferForm.employeeId || transferCustodyMut.isPending}
                >
                  <ArrowLeftRight size={13} />{" "}
                  {t("تأكيد النقل وتوثيقه", "Confirm & Document Transfer")}
                </Btn>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── EXCEL IMPORT MODAL ──────────────────────────────────── */}
      {showImportModal && (
        <ExcelImportModal
          onClose={() => setShowImportModal(false)}
        />
      )}

      {/* Asset attachment viewer modal */}
      {assetAttach && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6"
          onClick={() => setAssetAttach(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            dir={dir}
          >
            <div className="px-5 py-4 bg-gradient-to-l from-blue-600 to-blue-700 text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">
                  مرفقات الأصل — {assetAttach.name}
                </h3>
                <p className="text-blue-200 text-xs mt-0.5">
                  {attachmentsLoading
                    ? t("جاري التحميل...", "Loading...")
                    : `${assetAttachments.length} ${t("مرفق", "attachments")}`}
                </p>
              </div>
              <button
                onClick={() => setAssetAttach(null)}
                className="text-blue-200 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {attachmentsLoading ? (
                <p className="text-xs text-gray-500 text-center py-6">
                  {t("جاري تحميل المرفقات من الخادم...", "Loading attachments from server...")}
                </p>
              ) : assetAttachments.length === 0 ? (
                <p className="text-xs text-gray-500 text-center py-6">
                  {t("لا توجد مرفقات محفوظة لهذا الأصل.", "No persisted attachments found for this asset.")}
                </p>
              ) : (
                assetAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center gap-3 p-3 border border-gray-200 rounded-xl hover:bg-gray-50 group"
                  >
                    <div
                      className={`w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 text-xl ${att.kind === "invoice" ? "bg-blue-100" : "bg-purple-100"}`}
                    >
                      {att.kind === "invoice" ? "📄" : "🖼"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p
                        className="text-sm font-medium text-gray-800 truncate"
                        dir="ltr"
                      >
                        {att.fileName}
                      </p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {att.kind} · {att.fileType ?? "file"}
                      </p>
                    </div>
                    <Btn
                      size="sm"
                      onClick={() => openAuthorizedAttachment(att.downloadUrl)}
                    >
                      <Eye size={11} /> {t("عرض", "View")}
                    </Btn>
                  </div>
                ))
              )}
            </div>
            <div className="px-5 pb-4 flex gap-2 justify-end border-t border-gray-100 pt-3">
              <Btn size="sm" onClick={() => setAssetAttach(null)}>
                {t("إغلاق", "Close")}
              </Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
