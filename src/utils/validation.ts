import {
  SUPPORTED_CURRENCIES,
  normalizeCategory,
  validateAmount,
  validateCategory,
  validateCurrency,
  validateMonthKey,
} from "../models/monthlyBudget.js";
import { MAX_PG_INT4 } from "./fxConversion.js";

export type ValidTransactionType = "income" | "expense" | "savings";

/**
 * Strictly parse a PostgreSQL INT4 positive identifier (1..2147483647).
 * Rejects non-integers, scientific notation, decimals, leading zeros, negatives, zero, and values > MAX_PG_INT4.
 */
export function parsePositivePgInt4(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= MAX_PG_INT4 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PG_INT4
      ? parsed
      : null;
  }
  return null;
}

export interface ValidationResult<T> {
  valid: boolean;
  data?: T;
  error?: string;
}

export interface ValidatedTransactionInput {
  type: ValidTransactionType;
  amount: number;
  date: string;
  description: string;
  category?: string;
}

export interface ValidatedUserLimitInput {
  daily_limit: number | null;
  monthly_limit: number | null;
  daily_limit_enabled: boolean;
  monthly_limit_enabled: boolean;
}

export interface ValidatedRegisterInput {
  name: string;
  email: string;
  password: string;
}

export interface ValidatedCreateBudgetInput {
  month_key: string;
  category: string;
  planned_amount: number;
  currency: string;
}

export interface ValidatedUpdateBudgetInput {
  planned_amount?: number;
  currency?: string;
}

const VALID_TYPES: ReadonlySet<string> = new Set([
  "income",
  "expense",
  "savings",
]);

export function validateTransactionPayload(
  body: unknown
): ValidationResult<ValidatedTransactionInput> {
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type.trim() : "";
  if (!VALID_TYPES.has(type)) {
    return {
      valid: false,
      error: "Transaction type must be income, expense, or savings",
    };
  }

  const amount = Number(record.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      valid: false,
      error: "Amount must be a valid number greater than 0",
    };
  }

  const description =
    typeof record.description === "string" ? record.description.trim() : "";
  if (!description) {
    return { valid: false, error: "Description is required" };
  }
  if (description.length > 500) {
    return {
      valid: false,
      error: "Description must be 500 characters or fewer",
    };
  }

  let normalizedCategory: string | undefined;
  if (record.category !== undefined) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "Category must be a non-empty string of 100 characters or fewer",
      };
    }
    normalizedCategory = normalizeCategory(record.category as string);
  }

  let normalizedDate: string;
  if (record.date === undefined || record.date === null || record.date === "") {
    normalizedDate = new Date().toISOString().split("T")[0];
  } else if (typeof record.date === "string" || typeof record.date === "number") {
    const rawStr = String(record.date).trim();
    const parsed = new Date(rawStr);
    if (isNaN(parsed.getTime())) {
      return { valid: false, error: "Invalid transaction date" };
    }
    normalizedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawStr)
      ? rawStr
      : parsed.toISOString();
  } else {
    return { valid: false, error: "Invalid transaction date" };
  }

  return {
    valid: true,
    data: {
      type: type as ValidTransactionType,
      amount: Math.round(amount * 100) / 100,
      date: normalizedDate,
      description,
      ...(normalizedCategory !== undefined ? { category: normalizedCategory } : {}),
    },
  };
}

export function validateCreateBudgetPayload(
  body: unknown
): ValidationResult<ValidatedCreateBudgetInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (!validateMonthKey(record.month_key)) {
    return {
      valid: false,
      error: "month_key must be a valid YYYY-MM string",
    };
  }

  if (!validateCategory(record.category)) {
    return {
      valid: false,
      error: "category must be a non-empty string of 100 characters or fewer",
    };
  }

  if (!validateAmount(record.planned_amount)) {
    return {
      valid: false,
      error: "planned_amount must be a valid non-negative number",
    };
  }

  const currencyInput =
    record.currency === undefined ? "NGN" : record.currency;
  if (!validateCurrency(currencyInput)) {
    return {
      valid: false,
      error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
    };
  }

  return {
    valid: true,
    data: {
      month_key: String(record.month_key).trim(),
      category: normalizeCategory(String(record.category)),
      planned_amount: Math.round(Number(record.planned_amount) * 100) / 100,
      currency: String(currencyInput).trim().toUpperCase(),
    },
  };
}

export function validateUpdateBudgetPayload(
  body: unknown
): ValidationResult<ValidatedUpdateBudgetInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (
    record.user_id !== undefined ||
    record.month_key !== undefined ||
    record.category !== undefined
  ) {
    return {
      valid: false,
      error: "user_id, month_key, and category cannot be modified on update",
    };
  }

  if (record.planned_amount === undefined && record.currency === undefined) {
    return {
      valid: false,
      error: "At least one of planned_amount or currency must be provided",
    };
  }

  const data: ValidatedUpdateBudgetInput = {};

  if (record.planned_amount !== undefined) {
    if (!validateAmount(record.planned_amount)) {
      return {
        valid: false,
        error: "planned_amount must be a valid non-negative number",
      };
    }
    data.planned_amount =
      Math.round(Number(record.planned_amount) * 100) / 100;
  }

  if (record.currency !== undefined) {
    if (!validateCurrency(record.currency)) {
      return {
        valid: false,
        error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
      };
    }
    data.currency = String(record.currency).trim().toUpperCase();
  }

  return { valid: true, data };
}

export function validateUserLimitPayload(
  body: unknown
): ValidationResult<ValidatedUserLimitInput> {
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  const dailyEnabled = Boolean(record.daily_limit_enabled);
  const monthlyEnabled = Boolean(record.monthly_limit_enabled);

  const parseLimit = (
    val: unknown,
    label: string
  ): { ok: boolean; value: number | null; error?: string } => {
    if (val === null || val === undefined || val === "") {
      return { ok: true, value: null };
    }
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) {
      return {
        ok: false,
        value: null,
        error: `${label} must be a non-negative number`,
      };
    }
    return { ok: true, value: Math.round(num * 100) / 100 };
  };

  const daily = parseLimit(record.daily_limit, "Daily limit");
  if (!daily.ok) {
    return { valid: false, error: daily.error };
  }

  const monthly = parseLimit(record.monthly_limit, "Monthly limit");
  if (!monthly.ok) {
    return { valid: false, error: monthly.error };
  }

  return {
    valid: true,
    data: {
      daily_limit: daily.value,
      monthly_limit: monthly.value,
      daily_limit_enabled: dailyEnabled,
      monthly_limit_enabled: monthlyEnabled,
    },
  };
}

export function validateRegisterPayload(
  body: unknown
): ValidationResult<ValidatedRegisterInput> {
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  const rawName = record.username ?? record.name;
  const name = typeof rawName === "string" ? rawName.trim() : "";
  const email = typeof record.email === "string" ? record.email.trim() : "";
  const password = typeof record.password === "string" ? record.password : "";

  if (!name || !email || !password) {
    return { valid: false, error: "Missing required fields" };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, error: "Please provide a valid email address" };
  }

  if (password.length < 6) {
    return {
      valid: false,
      error: "Password must be at least 6 characters long",
    };
  }

  return {
    valid: true,
    data: { name, email, password },
  };
}
