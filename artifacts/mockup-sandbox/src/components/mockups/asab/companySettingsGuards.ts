import { getErrorMessage } from "../../../api/errors.ts";
import type { CompanySettings, PurchaseTolerance } from "../../../api/queries/companyAdmin.ts";

export interface CompanySettingsFormState {
  name: string;
  city: string;
  crNumber: string;
  email: string;
  purchaseTolerance?: { percentage: string; capSar: string };
}

export interface CompanySettingsValidationResult {
  valid: boolean;
  error: string | null;
  payload?: {
    name: string;
    city?: string;
    crNumber?: string | null;
    email?: string | null;
    purchaseTolerance?: PurchaseTolerance;
  };
}

export function initialCompanySettingsState(settings?: CompanySettings | null): CompanySettingsFormState {
  return {
    name: (settings?.name ?? (settings as any)?.legalName ?? "").toString(),
    city: (settings?.city ?? (settings as any)?.primaryCity ?? "").toString(),
    crNumber: (settings?.crNumber ?? "").toString(),
    email: (settings?.email ?? "").toString(),
    ...(settings?.purchaseTolerance ? {
      purchaseTolerance: {
        percentage: (settings.purchaseTolerance.percentageBasisPoints / 100).toFixed(2),
        capSar: (settings.purchaseTolerance.capHalalas / 100).toFixed(2),
      },
    } : {}),
  };
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toHundredths(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const result = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

export function validateCompanySettings(
  state: CompanySettingsFormState,
  lang: "ar" | "en" = "ar"
): CompanySettingsValidationResult {
  const name = state.name.trim();
  const city = state.city.trim();
  const crNumber = state.crNumber.trim();
  const email = state.email.trim();

  if (!name) {
    return {
      valid: false,
      error: lang === "ar" ? "يرجى إدخال اسم المجموعة أو الشركة" : "Please enter company or group name",
    };
  }

  if (email && !EMAIL_REGEX.test(email)) {
    return {
      valid: false,
      error: lang === "ar" ? "صيغة البريد الإلكتروني غير صالحة" : "Invalid email address format",
    };
  }

  let purchaseTolerance: PurchaseTolerance | undefined;
  if (state.purchaseTolerance) {
    const percentageBasisPoints = toHundredths(state.purchaseTolerance.percentage);
    const capHalalas = toHundredths(state.purchaseTolerance.capSar);
    if (percentageBasisPoints === null || percentageBasisPoints > 10000
      || capHalalas === null || capHalalas > 999999999999) {
      return {
        valid: false,
        error: lang === "ar"
          ? "أدخل نسبة من 0 إلى 100 وسقفًا بالريال بدقة منزلتين عشريتين"
          : "Enter a percentage from 0 to 100 and a SAR cap with up to two decimal places",
      };
    }
    purchaseTolerance = { percentageBasisPoints, capHalalas };
  }

  return {
    valid: true,
    error: null,
    payload: {
      name,
      // City does not accept null on backend (sometimes|string|max:80), only send if non-empty
      ...(city ? { city } : {}),
      // Optional fields in backend (sometimes|nullable|string/email):
      // Sending null explicitly clears the field without omitting it from the PUT/PATCH payload.
      crNumber: crNumber ? crNumber : null,
      email: email ? email : null,
      ...(purchaseTolerance ? { purchaseTolerance } : {}),
    },
  };
}

export async function runCompanySettingsSave(
  state: CompanySettingsFormState,
  lang: "ar" | "en",
  mutateFn: (payload: Partial<CompanySettings>) => Promise<unknown>,
  lock: { current: boolean }
): Promise<{ success: boolean; error: string | null }> {
  if (lock.current) {
    return { success: false, error: lang === "ar" ? "الطلب قيد التنفيذ حالياً" : "Request is already in progress" };
  }

  const validation = validateCompanySettings(state, lang);
  if (!validation.valid || !validation.payload) {
    return { success: false, error: validation.error };
  }

  lock.current = true;
  try {
    await mutateFn(validation.payload);
    return { success: true, error: null };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        getErrorMessage(err, lang) ||
        (lang === "ar" ? "فشل حفظ إعدادات الشركة، يرجى المحاولة مرة أخرى" : "Failed to save company settings, please try again"),
    };
  } finally {
    lock.current = false;
  }
}
