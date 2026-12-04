import pool from "../config/db.config.js";
import { defaultCategories } from "../types/index.js";
import { MAX_PG_INT4 } from "../utils/fxConversion.js";

function isPositivePgInt4(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_PG_INT4
  );
}

export interface MonthlyBudget {
  id: number;
  user_id: number;
  month_key: string;
  category: string;
  planned_amount: number;
  currency: string;
  created_at: string;
  updated_at: string;
}

export interface CreateMonthlyBudgetRequest {
  month_key: string;
  category: string;
  planned_amount: number;
  currency?: string;
}

export interface UpdateMonthlyBudgetRequest {
  planned_amount?: number;
  currency?: string;
}

export const SUPPORTED_CURRENCIES = ["NGN", "USD", "EUR", "GBP"] as const;
const SUPPORTED_CURRENCY_SET = new Set<string>(SUPPORTED_CURRENCIES);

const CANONICAL_CATEGORIES = new Map<string, string>(
  [...defaultCategories.map((c) => c.name), "Uncategorized"].map((name) => [
    name.toLowerCase(),
    name,
  ])
);

const MONTH_KEY_REGEX = /^\d{4}-\d{2}$/;

export class DuplicateBudgetError extends Error {
  readonly statusCode = 409;
  readonly code = "23505";

  constructor(message = "A budget already exists for this month and category") {
    super(message);
    this.name = "DuplicateBudgetError";
  }
}

export function normalizeCategory(category: string): string {
  const collapsed = category.trim().replace(/\s+/g, " ");
  const canonical = CANONICAL_CATEGORIES.get(collapsed.toLowerCase());
  return canonical ?? collapsed;
}

export function validateMonthKey(monthKey: unknown): boolean {
  if (typeof monthKey !== "string") return false;
  const trimmed = monthKey.trim();
  if (!MONTH_KEY_REGEX.test(trimmed)) return false;
  const [yearStr, monthStr] = trimmed.split("-");
  const y = Number(yearStr);
  const m = Number(monthStr);
  return y >= 1900 && y <= 2100 && m >= 1 && m <= 12;
}

export function validateCategory(category: unknown): boolean {
  if (typeof category !== "string") return false;
  const collapsed = category.trim().replace(/\s+/g, " ");
  return collapsed.length > 0 && collapsed.length <= 100;
}

export function validateAmount(amount: unknown): boolean {
  if (amount === null || amount === undefined || typeof amount === "boolean") {
    return false;
  }
  if (typeof amount === "string") {
    const trimmed = amount.trim();
    if (!trimmed) return false;
    const num = Number(trimmed);
    return Number.isFinite(num) && num >= 0;
  }
  if (typeof amount === "number") {
    return Number.isFinite(amount) && amount >= 0;
  }
  return false;
}

export function validateCurrency(currency: unknown): boolean {
  if (typeof currency !== "string") return false;
  const normalized = currency.trim().toUpperCase();
  return SUPPORTED_CURRENCY_SET.has(normalized);
}

function mapBudgetRow(row: any): MonthlyBudget {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    month_key: String(row.month_key),
    category: String(row.category),
    planned_amount: Number(row.planned_amount),
    currency: String(row.currency),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Fetch all monthly budget allocations for a user and month key (YYYY-MM).
 */
export async function getMonthlyBudgets(
  user_id: number,
  month_key: string
): Promise<MonthlyBudget[]> {
  if (!isPositivePgInt4(user_id) || !validateMonthKey(month_key)) {
    throw new Error("Invalid user ID or month key");
  }

  const result = await pool.query(
    `SELECT id, user_id, month_key, category, planned_amount, currency, created_at, updated_at
     FROM monthly_category_budgets
     WHERE user_id = $1 AND month_key = $2
     ORDER BY category ASC`,
    [user_id, month_key.trim()]
  );

  return result.rows.map(mapBudgetRow);
}

/**
 * Create a monthly budget allocation (create-only; rejects duplicates with DuplicateBudgetError / 409).
 */
export async function createMonthlyBudget(
  user_id: number,
  data: CreateMonthlyBudgetRequest
): Promise<MonthlyBudget> {
  if (!isPositivePgInt4(user_id)) {
    throw new Error("Invalid user ID");
  }
  if (!validateMonthKey(data?.month_key)) {
    throw new Error("Invalid month key format (expected YYYY-MM)");
  }
  if (!validateCategory(data?.category)) {
    throw new Error("Invalid category identifier");
  }
  if (!validateAmount(data?.planned_amount)) {
    throw new Error("Planned amount must be a non-negative number");
  }
  const currencyInput = data.currency === undefined ? "NGN" : data.currency;
  if (!validateCurrency(currencyInput)) {
    throw new Error(
      `Unsupported currency code. Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`
    );
  }

  const normalizedCategory = normalizeCategory(data.category);
  const trimmedMonth = data.month_key.trim();
  const amount = Math.round(Number(data.planned_amount) * 100) / 100;
  const currency = String(currencyInput).trim().toUpperCase();

  // Case-insensitive conflict check so "food" and "Food" cannot coexist for the same user/month
  const existing = await pool.query(
    `SELECT id
     FROM monthly_category_budgets
     WHERE user_id = $1 AND month_key = $2 AND LOWER(category) = LOWER($3)`,
    [user_id, trimmedMonth, normalizedCategory]
  );

  if (existing.rows.length > 0) {
    throw new DuplicateBudgetError(
      `A budget for category "${normalizedCategory}" in ${trimmedMonth} already exists`
    );
  }

  try {
    const result = await pool.query(
      `INSERT INTO monthly_category_budgets (user_id, month_key, category, planned_amount, currency)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, month_key, category, planned_amount, currency, created_at, updated_at`,
      [user_id, trimmedMonth, normalizedCategory, amount, currency]
    );

    return mapBudgetRow(result.rows[0]);
  } catch (err: any) {
    if (err?.code === "23505") {
      throw new DuplicateBudgetError(
        `A budget for category "${normalizedCategory}" in ${trimmedMonth} already exists`
      );
    }
    throw err;
  }
}

/**
 * Update planned_amount and/or currency on an existing monthly budget owned by the user.
 * Never allows changing user_id, month_key, or category.
 */
export async function updateMonthlyBudget(
  user_id: number,
  budget_id: number,
  data: UpdateMonthlyBudgetRequest
): Promise<MonthlyBudget | null> {
  if (!isPositivePgInt4(user_id)) {
    throw new Error("Invalid user ID");
  }
  if (!isPositivePgInt4(budget_id)) {
    throw new Error("Invalid budget ID");
  }

  const setClauses: string[] = [];
  const params: any[] = [];

  if (data.planned_amount !== undefined) {
    if (!validateAmount(data.planned_amount)) {
      throw new Error("Planned amount must be a non-negative number");
    }
    const amount = Math.round(Number(data.planned_amount) * 100) / 100;
    params.push(amount);
    setClauses.push(`planned_amount = $${params.length}`);
  }

  if (data.currency !== undefined) {
    if (!validateCurrency(data.currency)) {
      throw new Error(
        `Unsupported currency code. Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`
      );
    }
    const currency = String(data.currency).trim().toUpperCase();
    params.push(currency);
    setClauses.push(`currency = $${params.length}`);
  }

  if (setClauses.length === 0) {
    throw new Error("At least one of planned_amount or currency must be provided");
  }

  setClauses.push("updated_at = CURRENT_TIMESTAMP");
  params.push(budget_id, user_id);
  const idIdx = params.length - 1;
  const userIdx = params.length;

  const result = await pool.query(
    `UPDATE monthly_category_budgets
     SET ${setClauses.join(", ")}
     WHERE id = $${idIdx} AND user_id = $${userIdx}
     RETURNING id, user_id, month_key, category, planned_amount, currency, created_at, updated_at`,
    params
  );

  if (result.rows.length === 0) {
    return null;
  }

  return mapBudgetRow(result.rows[0]);
}

/**
 * Delete a monthly budget allocation with ownership check.
 */
export async function deleteMonthlyBudget(
  user_id: number,
  budget_id: number
): Promise<boolean> {
  if (!isPositivePgInt4(user_id) || !isPositivePgInt4(budget_id)) {
    return false;
  }

  const result = await pool.query(
    `DELETE FROM monthly_category_budgets
     WHERE id = $1 AND user_id = $2
     RETURNING id`,
    [budget_id, user_id]
  );

  return (result.rowCount ?? 0) > 0;
}
