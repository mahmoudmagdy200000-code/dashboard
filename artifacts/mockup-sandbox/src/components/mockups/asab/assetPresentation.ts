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

export function buildPlatformAssetsQueryParams(input: {
  page: number;
  pageSize: number;
  search: string;
  status: string;
  category: string;
  branchId: string;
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
  if (input.category && input.category !== "الكل" && input.category !== "all") {
    params.category = input.category;
  }
  if (input.branchId && input.branchId !== "الكل" && input.branchId !== "all") {
    params.branchId = input.branchId;
  }
  return params;
}
