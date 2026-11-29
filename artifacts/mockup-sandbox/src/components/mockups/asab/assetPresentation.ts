import type { PlatformAssetsFilter } from "../../../api/queries/keys";

export interface StatusBadgeConfig {
  label: string;
  cls: string;
}

const KNOWN_STATUS_BADGES: Record<string, StatusBadgeConfig> = {
  pending_branch: {
    label: "ينتظر تأكيد الفرع",
    cls: "bg-amber-50 text-amber-700 border border-amber-200",
  },
  pending_accountant: {
    label: "ينتظر مراجعة المحاسب",
    cls: "bg-blue-50 text-blue-700 border border-blue-200",
  },
  confirmed: {
    label: "مؤكد — مكتمل",
    cls: "bg-emerald-50 text-emerald-700 border border-emerald-200",
  },
  registered: {
    label: "مسجل",
    cls: "bg-purple-50 text-purple-700 border border-purple-200",
  },
  active: {
    label: "نشط",
    cls: "bg-emerald-50 text-emerald-700 border border-emerald-200",
  },
  maintenance: {
    label: "صيانة",
    cls: "bg-orange-50 text-orange-700 border border-orange-200",
  },
  retired: {
    label: "مستبعد",
    cls: "bg-slate-100 text-slate-600 border border-slate-200",
  },
};

export function resolveAssetStatusBadge(
  status: string | null | undefined,
  statusLabelAr?: string | null,
): StatusBadgeConfig {
  const key = typeof status === "string" ? status.trim() : "";
  const known = KNOWN_STATUS_BADGES[key];
  if (known) {
    return {
      label: statusLabelAr || known.label,
      cls: known.cls,
    };
  }
  return {
    label: statusLabelAr || key || "حالة غير معروفة",
    cls: "bg-gray-100 text-gray-700 border border-gray-200",
  };
}

export function canConfirmAssetRegistration(
  status: string | null | undefined,
): boolean {
  return status === "pending_accountant";
}

export interface OriginalValueDisplay {
  documented: boolean;
  halalas: number | null;
  sar: number | null;
  formatted: string;
}

export function resolveAssetOriginalValueDisplay(row: {
  originalValueDocumented?: boolean | null;
  originalValueHalalas?: number | null;
  costHalalas?: number | null;
  cost?: number | null;
}): OriginalValueDisplay {
  if (
    row.originalValueDocumented === false ||
    (row.originalValueHalalas === null && row.originalValueDocumented !== true)
  ) {
    return {
      documented: false,
      halalas: null,
      sar: null,
      formatted: "القيمة الأصلية غير موثقة",
    };
  }

  const halalas =
    typeof row.originalValueHalalas === "number" &&
    Number.isFinite(row.originalValueHalalas)
      ? row.originalValueHalalas
      : typeof row.costHalalas === "number" && Number.isFinite(row.costHalalas)
        ? row.costHalalas
        : typeof row.cost === "number" && Number.isFinite(row.cost)
          ? Math.round(row.cost * 100)
          : null;

  if (halalas === null) {
    return {
      documented: false,
      halalas: null,
      sar: null,
      formatted: "القيمة الأصلية غير موثقة",
    };
  }

  const sar = halalas / 100;
  const formattedSar = sar.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return {
    documented: true,
    halalas,
    sar,
    formatted: `${formattedSar} ر.س`,
  };
}

export const ASSET_CATEGORY_OPTIONS: ReadonlyArray<{
  value: string;
  labelAr: string;
  icon: string;
}> = [
  { value: "kitchen", labelAr: "معدات مطبخ", icon: "🍳" },
  { value: "tech", labelAr: "تقنية وأجهزة", icon: "💻" },
  { value: "furniture", labelAr: "أثاث ومفروشات", icon: "🪑" },
  { value: "vehicles", labelAr: "مركبات", icon: "🚚" },
  { value: "construction", labelAr: "صيانة وإنشاءات", icon: "🏗️" },
  { value: "electrical", labelAr: "معدات كهربائية", icon: "⚡" },
  { value: "smallwares", labelAr: "أدوات تشغيل ومستهلكات", icon: "🧰" },
  { value: "software", labelAr: "برمجيات وتراخيص", icon: "💿" },
  { value: "other", labelAr: "أخرى", icon: "📦" },
];

const LEGACY_CATEGORY_TO_CANONICAL: Record<string, string> = {
  "معدات مطبخ": "kitchen",
  معدات: "kitchen",
  "تقنية وأجهزة": "tech",
  تقنية: "tech",
  "أثاث ومفروشات": "furniture",
  أثاث: "furniture",
  مركبات: "vehicles",
  "صيانة وإنشاءات": "construction",
  "معدات كهربائية": "electrical",
  "أدوات تشغيل ومستهلكات": "smallwares",
  "برمجيات وتراخيص": "software",
  أخرى: "other",
};

export function resolveCategoryQueryValue(category: string): string | undefined {
  const trimmed = category.trim();
  if (!trimmed || trimmed === "الكل" || trimmed === "all") {
    return undefined;
  }
  return LEGACY_CATEGORY_TO_CANONICAL[trimmed] ?? trimmed;
}

export interface BranchReportSummaryRow {
  branchId: string | null;
  branchName: string;
  count: number;
  totalCostHalalas: number;
  totalBookHalalas: number;
  undocumentedCount: number;
}

export interface BranchAssetIdentity {
  branchId: string | null;
  branch: string;
}

export function resolveAssetBranchIdentity(row: {
  branchId?: unknown;
  branchName?: unknown;
  branch?: unknown;
}): BranchAssetIdentity {
  const relation =
    row.branch !== null && typeof row.branch === "object"
      ? (row.branch as { id?: unknown; name?: unknown })
      : null;
  const rawId = row.branchId ?? relation?.id;
  const branchId = rawId == null ? null : String(rawId);
  const branchName =
    (typeof row.branchName === "string" && row.branchName) ||
    (typeof relation?.name === "string" && relation.name) ||
    (typeof row.branch === "string" && row.branch) ||
    branchId ||
    "—";
  return { branchId, branch: branchName };
}

export interface AssetBranchGroup<TAsset extends BranchAssetIdentity> {
  branchId: string | null;
  branchName: string;
  assets: TAsset[];
}

export function groupAssetsByBranchId<TAsset extends BranchAssetIdentity>(
  assets: readonly TAsset[],
): AssetBranchGroup<TAsset>[] {
  const groups = new Map<string, AssetBranchGroup<TAsset>>();
  for (const asset of assets) {
    const key = asset.branchId ?? "__missing_branch_id__";
    const group = groups.get(key);
    if (group) {
      group.assets.push(asset);
    } else {
      groups.set(key, {
        branchId: asset.branchId,
        branchName: asset.branch,
        assets: [asset],
      });
    }
  }
  return [...groups.values()];
}

export function selectAssetsByBranchId<TAsset extends BranchAssetIdentity>(
  assets: readonly TAsset[],
  branchId: string | null,
): TAsset[] {
  return assets.filter((asset) => asset.branchId === branchId);
}

export function findBranchReportSummaryById(
  reportRows: readonly BranchReportSummaryRow[] | null | undefined,
  branchId: string | null,
): BranchReportSummaryRow | undefined {
  return reportRows?.find((row) => row.branchId === branchId);
}

export function buildPlatformAssetsQueryParams(input: {
  page: number;
  pageSize: number;
  search: string;
  status: string;
  category: string;
  branchId: string;
  brandId?: string;
  year?: string;
}): PlatformAssetsFilter {
  const params: PlatformAssetsFilter = {
    page: input.page,
    pageSize: input.pageSize,
  };
  const s = input.search.trim();
  if (s) params.search = s;
  if (input.status && input.status !== "الكل" && input.status !== "all") {
    params.status = input.status as PlatformAssetsFilter["status"];
  }
  const canonicalCat = resolveCategoryQueryValue(input.category);
  if (canonicalCat) {
    params.category = canonicalCat;
  }
  if (input.branchId && input.branchId !== "الكل" && input.branchId !== "all") {
    params.branchId = input.branchId;
  }
  if (input.brandId && input.brandId !== "الكل" && input.brandId !== "all") {
    params.brandId = input.brandId;
  }
  if (input.year && input.year !== "الكل" && input.year !== "all") {
    params.year = input.year;
  }
  return params;
}
