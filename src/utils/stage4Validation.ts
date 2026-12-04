import {
  RecurrenceFrequency,
  SavingsGoalContributionType,
  SavingsGoalStatus,
  SupportedCurrency,
} from "../types/index.js";
import {
  SUPPORTED_CURRENCIES,
  normalizeCategory,
  validateCategory,
  validateCurrency,
} from "../models/monthlyBudget.js";
import { fromMinorUnits, toMinorUnits } from "./financial.js";
import {
  MAX_FX_RATE_18_8,
  MAX_NUMERIC_14_2,
  MAX_PG_INT4,
  parseStrictIsoTimestamp,
} from "./fxConversion.js";
import { parseCanonicalGoalDate } from "./savingsGoals.js";
import { parseStrictCanonicalDate } from "./upcomingExpenses.js";
import { ValidationResult } from "./validation.js";

const GOAL_STATUS_SET: ReadonlySet<string> = new Set([
  "active",
  "completed",
  "archived",
]);
const CONTRIBUTION_TYPE_SET: ReadonlySet<string> = new Set([
  "deposit",
  "withdrawal",
]);
const RECURRENCE_FREQUENCY_SET: ReadonlySet<string> = new Set([
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "yearly",
]);

function parsePositiveAmount(raw: unknown): number | null {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw === "boolean" ||
    (typeof raw === "string" && raw.trim() === "")
  ) {
    return null;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > MAX_NUMERIC_14_2) {
    return null;
  }
  const minor = toMinorUnits(num);
  if (minor <= 0 || minor > Math.round(MAX_NUMERIC_14_2 * 100)) {
    return null;
  }
  return fromMinorUnits(minor);
}

function normalizeOptionalNotes(raw: unknown): ValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    return { valid: true, data: null };
  }
  if (typeof raw !== "string") {
    return { valid: false, error: "notes must be a string or null" };
  }
  const trimmed = raw.trim();
  if (trimmed.length > 2000) {
    return { valid: false, error: "notes must be 2000 characters or fewer" };
  }
  return { valid: true, data: trimmed.length > 0 ? trimmed : null };
}

export interface ValidatedCreateSavingsGoalInput {
  name: string;
  category: string;
  target_amount: number;
  currency: SupportedCurrency;
  target_date: string | null;
  notes: string | null;
}

export function validateCreateSavingsGoalPayload(
  body: unknown
): ValidationResult<ValidatedCreateSavingsGoalInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  const rawName = typeof record.name === "string" ? record.name.trim() : "";
  if (!rawName || rawName.length > 120) {
    return {
      valid: false,
      error: "name must be a non-empty string of 120 characters or fewer",
    };
  }

  let category = "Emergency Fund";
  if (record.category !== undefined && record.category !== null) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "category must be a non-empty string of 100 characters or fewer",
      };
    }
    category = normalizeCategory(String(record.category));
  }

  const targetAmount = parsePositiveAmount(record.target_amount);
  if (targetAmount === null) {
    return {
      valid: false,
      error: "target_amount must be a valid number greater than 0",
    };
  }

  const currencyInput = record.currency === undefined ? "NGN" : record.currency;
  if (!validateCurrency(currencyInput)) {
    return {
      valid: false,
      error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
    };
  }
  const currency = String(currencyInput).trim().toUpperCase() as SupportedCurrency;

  let targetDate: string | null = null;
  if (record.target_date !== undefined && record.target_date !== null && record.target_date !== "") {
    const parsedDate = parseCanonicalGoalDate(record.target_date);
    if (!parsedDate) {
      return {
        valid: false,
        error: "target_date must be a valid YYYY-MM-DD calendar date",
      };
    }
    targetDate = parsedDate.key;
  }

  const notesRes = normalizeOptionalNotes(record.notes);
  if (!notesRes.valid) {
    return { valid: false, error: notesRes.error };
  }

  return {
    valid: true,
    data: {
      name: rawName,
      category,
      target_amount: targetAmount,
      currency,
      target_date: targetDate,
      notes: notesRes.data ?? null,
    },
  };
}

export interface ValidatedUpdateSavingsGoalInput {
  name?: string;
  category?: string;
  target_amount?: number;
  currency?: SupportedCurrency;
  target_date?: string | null;
  status?: SavingsGoalStatus;
  notes?: string | null;
}

export function validateUpdateSavingsGoalPayload(
  body: unknown
): ValidationResult<ValidatedUpdateSavingsGoalInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  if (record.user_id !== undefined || record.id !== undefined) {
    return {
      valid: false,
      error: "id and user_id cannot be modified",
    };
  }

  const data: ValidatedUpdateSavingsGoalInput = {};
  let hasField = false;

  if (record.name !== undefined) {
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!name || name.length > 120) {
      return {
        valid: false,
        error: "name must be a non-empty string of 120 characters or fewer",
      };
    }
    data.name = name;
    hasField = true;
  }

  if (record.category !== undefined) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "category must be a non-empty string of 100 characters or fewer",
      };
    }
    data.category = normalizeCategory(String(record.category));
    hasField = true;
  }

  if (record.target_amount !== undefined) {
    const amt = parsePositiveAmount(record.target_amount);
    if (amt === null) {
      return {
        valid: false,
        error: "target_amount must be a valid number greater than 0",
      };
    }
    data.target_amount = amt;
    hasField = true;
  }

  if (record.currency !== undefined) {
    if (!validateCurrency(record.currency)) {
      return {
        valid: false,
        error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
      };
    }
    data.currency = String(record.currency).trim().toUpperCase() as SupportedCurrency;
    hasField = true;
  }

  if (record.target_date !== undefined) {
    if (record.target_date === null || record.target_date === "") {
      data.target_date = null;
    } else {
      const parsedDate = parseCanonicalGoalDate(record.target_date);
      if (!parsedDate) {
        return {
          valid: false,
          error: "target_date must be a valid YYYY-MM-DD calendar date",
        };
      }
      data.target_date = parsedDate.key;
    }
    hasField = true;
  }

  if (record.status !== undefined) {
    if (typeof record.status !== "string" || !GOAL_STATUS_SET.has(record.status)) {
      return {
        valid: false,
        error: "status must be one of: active, completed, archived",
      };
    }
    data.status = record.status as SavingsGoalStatus;
    hasField = true;
  }

  if (record.notes !== undefined) {
    const notesRes = normalizeOptionalNotes(record.notes);
    if (!notesRes.valid) {
      return { valid: false, error: notesRes.error };
    }
    data.notes = notesRes.data ?? null;
    hasField = true;
  }

  if (!hasField) {
    return {
      valid: false,
      error: "At least one updatable field must be provided",
    };
  }

  return { valid: true, data };
}

export interface ValidatedCreateContributionInput {
  entry_type: SavingsGoalContributionType;
  amount: number;
  currency?: SupportedCurrency;
  occurred_on: string;
  note: string | null;
  record_transaction: boolean;
  confirm_fx_conversion?: boolean;
  fx_rate_to_ngn?: number;
  fx_source?: string;
  converted_amount_ngn?: number;
}

export function validateCreateContributionPayload(
  body: unknown
): ValidationResult<ValidatedCreateContributionInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  if (
    typeof record.entry_type !== "string" ||
    !CONTRIBUTION_TYPE_SET.has(record.entry_type)
  ) {
    return {
      valid: false,
      error: "entry_type must be 'deposit' or 'withdrawal'",
    };
  }

  const amount = parsePositiveAmount(record.amount);
  if (amount === null) {
    return {
      valid: false,
      error: "amount must be a valid number greater than 0",
    };
  }

  let currency: SupportedCurrency | undefined;
  if (record.currency !== undefined) {
    if (!validateCurrency(record.currency)) {
      return {
        valid: false,
        error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
      };
    }
    currency = String(record.currency).trim().toUpperCase() as SupportedCurrency;
  }

  let occurredOn: string;
  if (
    record.occurred_on === undefined ||
    record.occurred_on === null ||
    record.occurred_on === ""
  ) {
    occurredOn = new Date().toISOString().slice(0, 10);
  } else {
    const parsedDate = parseCanonicalGoalDate(record.occurred_on);
    if (!parsedDate) {
      return {
        valid: false,
        error: "occurred_on must be a valid YYYY-MM-DD calendar date",
      };
    }
    occurredOn = parsedDate.key;
  }

  const notesRes = normalizeOptionalNotes(record.note);
  if (!notesRes.valid) {
    return { valid: false, error: notesRes.error?.replace(/^notes/, "note") };
  }

  if (
    record.record_transaction !== undefined &&
    typeof record.record_transaction !== "boolean"
  ) {
    return {
      valid: false,
      error: "record_transaction must be a boolean",
    };
  }
  const recordTransaction = record.record_transaction === true;

  let fxRateToNgn: number | undefined;
  if (record.fx_rate_to_ngn !== undefined && record.fx_rate_to_ngn !== null) {
    if (
      typeof record.fx_rate_to_ngn === "boolean" ||
      (typeof record.fx_rate_to_ngn === "string" &&
        record.fx_rate_to_ngn.trim() === "")
    ) {
      return { valid: false, error: "fx_rate_to_ngn must be a positive number" };
    }
    const numRate = Number(record.fx_rate_to_ngn);
    if (!Number.isFinite(numRate) || numRate <= 0 || numRate > MAX_FX_RATE_18_8) {
      return {
        valid: false,
        error: `fx_rate_to_ngn must be a positive number <= ${MAX_FX_RATE_18_8}`,
      };
    }
    fxRateToNgn = numRate;
  }

  let convertedAmountNgn: number | undefined;
  const rawConverted =
    record.converted_amount_ngn !== undefined
      ? record.converted_amount_ngn
      : record.transaction_amount_ngn;
  if (rawConverted !== undefined && rawConverted !== null) {
    if (
      typeof rawConverted === "boolean" ||
      (typeof rawConverted === "string" && rawConverted.trim() === "")
    ) {
      return { valid: false, error: "converted_amount_ngn must be a positive number" };
    }
    const parsedConv = Number(rawConverted);
    if (!Number.isFinite(parsedConv) || parsedConv <= 0 || parsedConv > MAX_NUMERIC_14_2) {
      return {
        valid: false,
        error: `converted_amount_ngn must be a positive number <= ${MAX_NUMERIC_14_2}`,
      };
    }
    convertedAmountNgn = parsedConv;
  }

  let fxSource: string | undefined;
  if (record.fx_source !== undefined && record.fx_source !== null) {
    if (typeof record.fx_source !== "string") {
      return { valid: false, error: "fx_source must be a string" };
    }
    fxSource = record.fx_source.trim();
  }

  return {
    valid: true,
    data: {
      entry_type: record.entry_type as SavingsGoalContributionType,
      amount,
      ...(currency !== undefined ? { currency } : {}),
      occurred_on: occurredOn,
      note: notesRes.data ?? null,
      record_transaction: recordTransaction,
      ...(record.confirm_fx_conversion !== undefined
        ? { confirm_fx_conversion: record.confirm_fx_conversion === true }
        : {}),
      ...(fxRateToNgn !== undefined ? { fx_rate_to_ngn: fxRateToNgn } : {}),
      ...(fxSource !== undefined ? { fx_source: fxSource } : {}),
      ...(convertedAmountNgn !== undefined
        ? { converted_amount_ngn: convertedAmountNgn }
        : {}),
    },
  };
}

export interface ValidatedReversalInput {
  note: string | null;
  occurred_on: string;
}

export function validateReversalPayload(
  body: unknown
): ValidationResult<ValidatedReversalInput> {
  if (body === undefined || body === null) {
    return {
      valid: true,
      data: {
        note: null,
        occurred_on: new Date().toISOString().slice(0, 10),
      },
    };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  const notesRes = normalizeOptionalNotes(record.note);
  if (!notesRes.valid) {
    return { valid: false, error: notesRes.error?.replace(/^notes/, "note") };
  }

  let occurredOn: string;
  if (
    record.occurred_on === undefined ||
    record.occurred_on === null ||
    record.occurred_on === ""
  ) {
    occurredOn = new Date().toISOString().slice(0, 10);
  } else {
    const parsed = parseCanonicalGoalDate(record.occurred_on);
    if (!parsed) {
      return {
        valid: false,
        error: "occurred_on must be a valid YYYY-MM-DD calendar date",
      };
    }
    occurredOn = parsed.key;
  }

  return {
    valid: true,
    data: {
      note: notesRes.data ?? null,
      occurred_on: occurredOn,
    },
  };
}

export interface ValidatedCreateUpcomingExpenseInput {
  title: string;
  category: string;
  amount: number;
  currency: SupportedCurrency;
  due_date: string;
  notes: string | null;
}

export function validateCreateUpcomingExpensePayload(
  body: unknown
): ValidationResult<ValidatedCreateUpcomingExpenseInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (!title || title.length > 160) {
    return {
      valid: false,
      error: "title must be a non-empty string of 160 characters or fewer",
    };
  }

  let category = "Uncategorized";
  if (record.category !== undefined && record.category !== null) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "category must be a non-empty string of 100 characters or fewer",
      };
    }
    category = normalizeCategory(String(record.category));
  }

  const amount = parsePositiveAmount(record.amount);
  if (amount === null) {
    return {
      valid: false,
      error: "amount must be a valid number greater than 0",
    };
  }

  const currencyInput = record.currency === undefined ? "NGN" : record.currency;
  if (!validateCurrency(currencyInput)) {
    return {
      valid: false,
      error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
    };
  }
  const currency = String(currencyInput).trim().toUpperCase() as SupportedCurrency;

  const parsedDue = parseStrictCanonicalDate(record.due_date);
  if (!parsedDue) {
    return {
      valid: false,
      error: "due_date must be a valid YYYY-MM-DD calendar date",
    };
  }

  const notesRes = normalizeOptionalNotes(record.notes);
  if (!notesRes.valid) {
    return { valid: false, error: notesRes.error };
  }

  return {
    valid: true,
    data: {
      title,
      category,
      amount,
      currency,
      due_date: parsedDue.key,
      notes: notesRes.data ?? null,
    },
  };
}

export interface ValidatedUpdateUpcomingExpenseInput {
  title?: string;
  category?: string;
  amount?: number;
  currency?: SupportedCurrency;
  due_date?: string;
  notes?: string | null;
}

export function validateUpdateUpcomingExpensePayload(
  body: unknown
): ValidationResult<ValidatedUpdateUpcomingExpenseInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  if (
    record.id !== undefined ||
    record.user_id !== undefined ||
    record.status !== undefined ||
    record.linked_transaction_id !== undefined ||
    record.recurrence_rule_id !== undefined
  ) {
    return {
      valid: false,
      error:
        "id, user_id, status, linked_transaction_id, and recurrence_rule_id cannot be edited directly",
    };
  }

  const data: ValidatedUpdateUpcomingExpenseInput = {};
  let hasField = false;

  if (record.title !== undefined) {
    const title = typeof record.title === "string" ? record.title.trim() : "";
    if (!title || title.length > 160) {
      return {
        valid: false,
        error: "title must be a non-empty string of 160 characters or fewer",
      };
    }
    data.title = title;
    hasField = true;
  }

  if (record.category !== undefined) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "category must be a non-empty string of 100 characters or fewer",
      };
    }
    data.category = normalizeCategory(String(record.category));
    hasField = true;
  }

  if (record.amount !== undefined) {
    const amt = parsePositiveAmount(record.amount);
    if (amt === null) {
      return {
        valid: false,
        error: "amount must be a valid number greater than 0",
      };
    }
    data.amount = amt;
    hasField = true;
  }

  if (record.currency !== undefined) {
    if (!validateCurrency(record.currency)) {
      return {
        valid: false,
        error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
      };
    }
    data.currency = String(record.currency).trim().toUpperCase() as SupportedCurrency;
    hasField = true;
  }

  if (record.due_date !== undefined) {
    const parsedDue = parseStrictCanonicalDate(record.due_date);
    if (!parsedDue) {
      return {
        valid: false,
        error: "due_date must be a valid YYYY-MM-DD calendar date",
      };
    }
    data.due_date = parsedDue.key;
    hasField = true;
  }

  if (record.notes !== undefined) {
    const notesRes = normalizeOptionalNotes(record.notes);
    if (!notesRes.valid) {
      return { valid: false, error: notesRes.error };
    }
    data.notes = notesRes.data ?? null;
    hasField = true;
  }

  if (!hasField) {
    return {
      valid: false,
      error: "At least one updatable field must be provided",
    };
  }

  return { valid: true, data };
}

export interface ValidatedPayUpcomingExpenseInput {
  confirm_fx_conversion?: boolean;
  fx_rate_to_ngn?: number;
  fx_source?: string;
  converted_amount_ngn?: number;
  paid_at?: string;
}

export function validatePayUpcomingExpensePayload(
  body: unknown
): ValidationResult<ValidatedPayUpcomingExpenseInput> {
  if (body === undefined || body === null) {
    return { valid: true, data: {} };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  const data: ValidatedPayUpcomingExpenseInput = {};

  if (record.confirm_fx_conversion !== undefined) {
    if (typeof record.confirm_fx_conversion !== "boolean") {
      return {
        valid: false,
        error: "confirm_fx_conversion must be a boolean",
      };
    }
    data.confirm_fx_conversion = record.confirm_fx_conversion;
  }

  if (record.fx_rate_to_ngn !== undefined && record.fx_rate_to_ngn !== null) {
    if (
      typeof record.fx_rate_to_ngn === "boolean" ||
      (typeof record.fx_rate_to_ngn === "string" &&
        record.fx_rate_to_ngn.trim() === "")
    ) {
      return { valid: false, error: "fx_rate_to_ngn must be a positive number" };
    }
    const rate = Number(record.fx_rate_to_ngn);
    if (!Number.isFinite(rate) || rate <= 0 || rate > MAX_FX_RATE_18_8) {
      return {
        valid: false,
        error: `fx_rate_to_ngn must be a positive number <= ${MAX_FX_RATE_18_8}`,
      };
    }
    data.fx_rate_to_ngn = rate;
  }

  if (record.fx_source !== undefined && record.fx_source !== null) {
    if (typeof record.fx_source !== "string") {
      return { valid: false, error: "fx_source must be a string" };
    }
    data.fx_source = record.fx_source.trim();
  }

  const rawConverted =
    record.converted_amount_ngn !== undefined
      ? record.converted_amount_ngn
      : record.paid_amount_ngn;
  if (rawConverted !== undefined && rawConverted !== null) {
    if (
      typeof rawConverted === "boolean" ||
      (typeof rawConverted === "string" && rawConverted.trim() === "")
    ) {
      return {
        valid: false,
        error: "paid_amount_ngn must be a positive number",
      };
    }
    const conv = Number(rawConverted);
    if (!Number.isFinite(conv) || conv <= 0 || conv > MAX_NUMERIC_14_2) {
      return {
        valid: false,
        error: `paid_amount_ngn must be a positive number <= ${MAX_NUMERIC_14_2}`,
      };
    }
    data.converted_amount_ngn = conv;
  }

  if (record.paid_at !== undefined && record.paid_at !== null) {
    const normalizedPaidAt = parseStrictIsoTimestamp(record.paid_at);
    if (!normalizedPaidAt) {
      return {
        valid: false,
        error: "paid_at must be a valid ISO-8601 timestamp",
      };
    }
    data.paid_at = normalizedPaidAt;
  }

  return { valid: true, data };
}

export interface ValidatedCreateRecurringRuleInput {
  title: string;
  category: string;
  amount: number;
  currency: SupportedCurrency;
  frequency: RecurrenceFrequency;
  interval_count: number;
  anchor_day: number | null;
  next_due_date: string;
  end_date: string | null;
  notes: string | null;
  create_initial_occurrence: boolean;
}

export function validateCreateRecurringRulePayload(
  body: unknown
): ValidationResult<ValidatedCreateRecurringRuleInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (!title || title.length > 160) {
    return {
      valid: false,
      error: "title must be a non-empty string of 160 characters or fewer",
    };
  }

  let category = "Uncategorized";
  if (record.category !== undefined && record.category !== null) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "category must be a non-empty string of 100 characters or fewer",
      };
    }
    category = normalizeCategory(String(record.category));
  }

  const amount = parsePositiveAmount(record.amount);
  if (amount === null) {
    return {
      valid: false,
      error: "amount must be a valid number greater than 0",
    };
  }

  const currencyInput = record.currency === undefined ? "NGN" : record.currency;
  if (!validateCurrency(currencyInput)) {
    return {
      valid: false,
      error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
    };
  }
  const currency = String(currencyInput).trim().toUpperCase() as SupportedCurrency;

  if (
    typeof record.frequency !== "string" ||
    !RECURRENCE_FREQUENCY_SET.has(record.frequency)
  ) {
    return {
      valid: false,
      error:
        "frequency must be one of: weekly, biweekly, monthly, quarterly, yearly",
    };
  }
  const frequency = record.frequency as RecurrenceFrequency;

  let intervalCount = 1;
  if (record.interval_count !== undefined && record.interval_count !== null) {
    const numInterval = Number(record.interval_count);
    if (
      !Number.isInteger(numInterval) ||
      numInterval < 1 ||
      numInterval > MAX_PG_INT4
    ) {
      return {
        valid: false,
        error: `interval_count must be an integer between 1 and ${MAX_PG_INT4}`,
      };
    }
    intervalCount = numInterval;
  }

  const parsedNextDue = parseStrictCanonicalDate(record.next_due_date);
  if (!parsedNextDue) {
    return {
      valid: false,
      error: "next_due_date must be a valid YYYY-MM-DD calendar date",
    };
  }

  let endDate: string | null = null;
  if (
    record.end_date !== undefined &&
    record.end_date !== null &&
    record.end_date !== ""
  ) {
    const parsedEnd = parseStrictCanonicalDate(record.end_date);
    if (!parsedEnd) {
      return {
        valid: false,
        error: "end_date must be a valid YYYY-MM-DD calendar date",
      };
    }
    if (parsedEnd.key < parsedNextDue.key) {
      return {
        valid: false,
        error: "end_date must be on or after next_due_date",
      };
    }
    endDate = parsedEnd.key;
  }

  let anchorDay: number | null = null;
  if (frequency === "weekly" || frequency === "biweekly") {
    if (record.anchor_day !== undefined && record.anchor_day !== null) {
      return {
        valid: false,
        error: "anchor_day must be null or omitted for weekly and biweekly frequencies",
      };
    }
    anchorDay = null;
  } else {
    if (record.anchor_day === undefined || record.anchor_day === null) {
      anchorDay = parsedNextDue.day;
    } else {
      const parsedAnchor = Number(record.anchor_day);
      if (!Number.isInteger(parsedAnchor) || parsedAnchor < 1 || parsedAnchor > 31) {
        return {
          valid: false,
          error: "anchor_day must be an integer between 1 and 31",
        };
      }
      anchorDay = parsedAnchor;
    }
  }

  const notesRes = normalizeOptionalNotes(record.notes);
  if (!notesRes.valid) {
    return { valid: false, error: notesRes.error };
  }

  const createInitial = record.create_initial_occurrence !== false;

  return {
    valid: true,
    data: {
      title,
      category,
      amount,
      currency,
      frequency,
      interval_count: intervalCount,
      anchor_day: anchorDay,
      next_due_date: parsedNextDue.key,
      end_date: endDate,
      notes: notesRes.data ?? null,
      create_initial_occurrence: createInitial,
    },
  };
}

export interface ValidatedUpdateRecurringRuleInput {
  title?: string;
  category?: string;
  amount?: number;
  currency?: SupportedCurrency;
  frequency?: RecurrenceFrequency;
  interval_count?: number;
  anchor_day?: number | null;
  next_due_date?: string;
  end_date?: string | null;
  notes?: string | null;
}

export function validateUpdateRecurringRulePayload(
  body: unknown
): ValidationResult<ValidatedUpdateRecurringRuleInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  if (record.id !== undefined || record.user_id !== undefined) {
    return { valid: false, error: "id and user_id cannot be modified" };
  }
  if (record.is_active !== undefined) {
    return {
      valid: false,
      error: "is_active cannot be edited directly; use the pause or resume endpoint instead",
    };
  }

  const data: ValidatedUpdateRecurringRuleInput = {};
  let hasField = false;

  if (record.title !== undefined) {
    const title = typeof record.title === "string" ? record.title.trim() : "";
    if (!title || title.length > 160) {
      return {
        valid: false,
        error: "title must be a non-empty string of 160 characters or fewer",
      };
    }
    data.title = title;
    hasField = true;
  }

  if (record.category !== undefined) {
    if (!validateCategory(record.category)) {
      return {
        valid: false,
        error: "category must be a non-empty string of 100 characters or fewer",
      };
    }
    data.category = normalizeCategory(String(record.category));
    hasField = true;
  }

  if (record.amount !== undefined) {
    const amt = parsePositiveAmount(record.amount);
    if (amt === null) {
      return {
        valid: false,
        error: "amount must be a valid number greater than 0",
      };
    }
    data.amount = amt;
    hasField = true;
  }

  if (record.currency !== undefined) {
    if (!validateCurrency(record.currency)) {
      return {
        valid: false,
        error: `currency must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`,
      };
    }
    data.currency = String(record.currency).trim().toUpperCase() as SupportedCurrency;
    hasField = true;
  }

  if (record.frequency !== undefined) {
    if (
      typeof record.frequency !== "string" ||
      !RECURRENCE_FREQUENCY_SET.has(record.frequency)
    ) {
      return {
        valid: false,
        error:
          "frequency must be one of: weekly, biweekly, monthly, quarterly, yearly",
      };
    }
    data.frequency = record.frequency as RecurrenceFrequency;
    hasField = true;
  }

  if (record.interval_count !== undefined) {
    const interval = Number(record.interval_count);
    if (
      !Number.isInteger(interval) ||
      interval < 1 ||
      interval > MAX_PG_INT4
    ) {
      return {
        valid: false,
        error: `interval_count must be an integer between 1 and ${MAX_PG_INT4}`,
      };
    }
    data.interval_count = interval;
    hasField = true;
  }

  if (record.anchor_day !== undefined) {
    if (record.anchor_day === null) {
      data.anchor_day = null;
    } else {
      const anchor = Number(record.anchor_day);
      if (!Number.isInteger(anchor) || anchor < 1 || anchor > 31) {
        return {
          valid: false,
          error: "anchor_day must be an integer between 1 and 31 (or null)",
        };
      }
      data.anchor_day = anchor;
    }
    hasField = true;
  }

  if (record.next_due_date !== undefined) {
    const parsedNextDue = parseStrictCanonicalDate(record.next_due_date);
    if (!parsedNextDue) {
      return {
        valid: false,
        error: "next_due_date must be a valid YYYY-MM-DD calendar date",
      };
    }
    data.next_due_date = parsedNextDue.key;
    hasField = true;
  }

  if (record.end_date !== undefined) {
    if (record.end_date === null || record.end_date === "") {
      data.end_date = null;
    } else {
      const parsedEnd = parseStrictCanonicalDate(record.end_date);
      if (!parsedEnd) {
        return {
          valid: false,
          error: "end_date must be a valid YYYY-MM-DD calendar date",
        };
      }
      data.end_date = parsedEnd.key;
    }
    hasField = true;
  }

  if (record.notes !== undefined) {
    const notesRes = normalizeOptionalNotes(record.notes);
    if (!notesRes.valid) {
      return { valid: false, error: notesRes.error };
    }
    data.notes = notesRes.data ?? null;
    hasField = true;
  }

  if (!hasField) {
    return {
      valid: false,
      error: "At least one updatable field must be provided",
    };
  }

  return { valid: true, data };
}
