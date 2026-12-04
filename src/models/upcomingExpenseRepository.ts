import {
  RecurrenceFrequency,
  RecurringExpenseRule,
  SupportedCurrency,
  UpcomingExpense,
  UpcomingExpenseStatus,
} from "../types/index.js";
import { DbQueryClient } from "../utils/dbTransaction.js";

function normalizeDateOnly(value: unknown): string | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  return str.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(str)
    ? str.slice(0, 10)
    : str;
}

function normalizeIsoTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value ?? "");
}

function normalizeNullableIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  return normalizeIsoTimestamp(value);
}

export function mapRecurringRuleRow(row: any): RecurringExpenseRule {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    title: String(row.title),
    category: String(row.category),
    amount: Number(row.amount),
    currency: String(row.currency) as SupportedCurrency | string,
    frequency: String(row.frequency) as RecurrenceFrequency,
    interval_count: Number(row.interval_count),
    anchor_day:
      row.anchor_day !== null && row.anchor_day !== undefined
        ? Number(row.anchor_day)
        : null,
    next_due_date: normalizeDateOnly(row.next_due_date) ?? "",
    end_date: normalizeDateOnly(row.end_date),
    is_active: Boolean(row.is_active),
    notes: row.notes !== null && row.notes !== undefined ? String(row.notes) : null,
    created_at: normalizeIsoTimestamp(row.created_at),
    updated_at: normalizeIsoTimestamp(row.updated_at),
  };
}

export function mapUpcomingExpenseRow(row: any): UpcomingExpense {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    recurrence_rule_id:
      row.recurrence_rule_id !== null && row.recurrence_rule_id !== undefined
        ? Number(row.recurrence_rule_id)
        : null,
    title: String(row.title),
    category: String(row.category),
    amount: Number(row.amount),
    currency: String(row.currency) as SupportedCurrency | string,
    due_date: normalizeDateOnly(row.due_date) ?? "",
    status: String(row.status) as UpcomingExpenseStatus,
    linked_transaction_id:
      row.linked_transaction_id !== null && row.linked_transaction_id !== undefined
        ? Number(row.linked_transaction_id)
        : null,
    linked_tx_type: row.linked_tx_type === "expense" ? "expense" : null,
    paid_fx_rate_to_ngn:
      row.paid_fx_rate_to_ngn !== null && row.paid_fx_rate_to_ngn !== undefined
        ? Number(row.paid_fx_rate_to_ngn)
        : null,
    paid_amount_ngn:
      row.paid_amount_ngn !== null && row.paid_amount_ngn !== undefined
        ? Number(row.paid_amount_ngn)
        : null,
    fx_source:
      row.fx_source !== null && row.fx_source !== undefined
        ? String(row.fx_source)
        : null,
    fx_captured_at: normalizeNullableIsoTimestamp(row.fx_captured_at),
    paid_at: normalizeNullableIsoTimestamp(row.paid_at),
    notes: row.notes !== null && row.notes !== undefined ? String(row.notes) : null,
    created_at: normalizeIsoTimestamp(row.created_at),
    updated_at: normalizeIsoTimestamp(row.updated_at),
  };
}

export interface InsertUpcomingExpenseParams {
  user_id: number;
  recurrence_rule_id: number | null;
  title: string;
  category: string;
  amount: number;
  currency: SupportedCurrency | string;
  due_date: string;
  notes: string | null;
}

export async function insertUpcomingExpenseRow(
  client: DbQueryClient,
  params: InsertUpcomingExpenseParams
): Promise<UpcomingExpense> {
  const result = await client.query(
    `INSERT INTO upcoming_expenses (
       user_id, recurrence_rule_id, title, category, amount, currency, due_date, status, notes
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
     RETURNING id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
               linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
               fx_source, fx_captured_at, paid_at, notes, created_at, updated_at`,
    [
      params.user_id,
      params.recurrence_rule_id,
      params.title,
      params.category,
      params.amount,
      params.currency,
      params.due_date,
      params.notes,
    ]
  );
  return mapUpcomingExpenseRow(result.rows[0]);
}

/**
 * Idempotently insert a recurring upcoming expense occurrence guarded by the partial unique index
 * uq_upcoming_expenses_rule_due_date (recurrence_rule_id, due_date WHERE recurrence_rule_id IS NOT NULL).
 */
export async function insertRecurringOccurrenceIfAbsent(
  client: DbQueryClient,
  params: Omit<InsertUpcomingExpenseParams, "recurrence_rule_id"> & {
    recurrence_rule_id: number;
  }
): Promise<{ created: boolean; occurrence: UpcomingExpense }> {
  const result = await client.query(
    `INSERT INTO upcoming_expenses (
       user_id, recurrence_rule_id, title, category, amount, currency, due_date, status, notes
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
     ON CONFLICT (recurrence_rule_id, due_date) WHERE recurrence_rule_id IS NOT NULL
     DO NOTHING
     RETURNING id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
               linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
               fx_source, fx_captured_at, paid_at, notes, created_at, updated_at`,
    [
      params.user_id,
      params.recurrence_rule_id,
      params.title,
      params.category,
      params.amount,
      params.currency,
      params.due_date,
      params.notes,
    ]
  );

  if (result.rows.length > 0) {
    return {
      created: true,
      occurrence: mapUpcomingExpenseRow(result.rows[0]),
    };
  }

  const existing = await findOccurrenceByRuleAndDueDate(
    client,
    params.user_id,
    params.recurrence_rule_id,
    params.due_date
  );
  if (!existing) {
    throw new Error("Failed to insert or locate recurring occurrence");
  }
  return { created: false, occurrence: existing };
}

export async function listUpcomingExpensesByUser(
  client: DbQueryClient,
  userId: number,
  filters: {
    status?: UpcomingExpenseStatus;
    recurrenceRuleId?: number;
  } = {}
): Promise<UpcomingExpense[]> {
  const conditions: string[] = ["user_id = $1"];
  const params: unknown[] = [userId];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.recurrenceRuleId !== undefined) {
    params.push(filters.recurrenceRuleId);
    conditions.push(`recurrence_rule_id = $${params.length}`);
  }

  const result = await client.query(
    `SELECT id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
            linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
            fx_source, fx_captured_at, paid_at, notes, created_at, updated_at
     FROM upcoming_expenses
     WHERE ${conditions.join(" AND ")}
     ORDER BY due_date ASC, id ASC`,
    params
  );
  return result.rows.map(mapUpcomingExpenseRow);
}

export async function peekUpcomingExpenseRuleId(
  client: DbQueryClient,
  userId: number,
  expenseId: number
): Promise<{ id: number; recurrence_rule_id: number | null } | null> {
  const result = await client.query(
    `SELECT id, recurrence_rule_id
     FROM upcoming_expenses
     WHERE id = $1 AND user_id = $2`,
    [expenseId, userId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  const row = result.rows[0];
  return {
    id: Number(row.id),
    recurrence_rule_id:
      row.recurrence_rule_id !== null && row.recurrence_rule_id !== undefined
        ? Number(row.recurrence_rule_id)
        : null,
  };
}

export async function findUpcomingExpenseById(
  client: DbQueryClient,
  userId: number,
  expenseId: number,
  options: { forUpdate?: boolean } = {}
): Promise<UpcomingExpense | null> {
  const lockClause = options.forUpdate ? " FOR UPDATE" : "";
  const result = await client.query(
    `SELECT id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
            linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
            fx_source, fx_captured_at, paid_at, notes, created_at, updated_at
     FROM upcoming_expenses
     WHERE id = $1 AND user_id = $2${lockClause}`,
    [expenseId, userId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return mapUpcomingExpenseRow(result.rows[0]);
}

export async function findOccurrenceByRuleAndDueDate(
  client: DbQueryClient,
  userId: number,
  ruleId: number,
  dueDate: string
): Promise<UpcomingExpense | null> {
  const result = await client.query(
    `SELECT id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
            linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
            fx_source, fx_captured_at, paid_at, notes, created_at, updated_at
     FROM upcoming_expenses
     WHERE user_id = $1 AND recurrence_rule_id = $2 AND due_date = $3
     LIMIT 1`,
    [userId, ruleId, dueDate]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return mapUpcomingExpenseRow(result.rows[0]);
}

export interface UpdateUpcomingExpensePatch {
  title?: string;
  category?: string;
  amount?: number;
  currency?: SupportedCurrency;
  due_date?: string;
  notes?: string | null;
}

export async function updateUnpaidUpcomingExpenseRow(
  client: DbQueryClient,
  userId: number,
  expenseId: number,
  patch: UpdateUpcomingExpensePatch
): Promise<UpcomingExpense | null> {
  const setClauses: string[] = [];
  const params: unknown[] = [];

  if (patch.title !== undefined) {
    params.push(patch.title);
    setClauses.push(`title = $${params.length}`);
  }
  if (patch.category !== undefined) {
    params.push(patch.category);
    setClauses.push(`category = $${params.length}`);
  }
  if (patch.amount !== undefined) {
    params.push(patch.amount);
    setClauses.push(`amount = $${params.length}`);
  }
  if (patch.currency !== undefined) {
    params.push(patch.currency);
    setClauses.push(`currency = $${params.length}`);
  }
  if (patch.due_date !== undefined) {
    params.push(patch.due_date);
    setClauses.push(`due_date = $${params.length}`);
  }
  if (patch.notes !== undefined) {
    params.push(patch.notes);
    setClauses.push(`notes = $${params.length}`);
  }

  if (setClauses.length === 0) {
    return findUpcomingExpenseById(client, userId, expenseId);
  }

  setClauses.push("updated_at = CURRENT_TIMESTAMP");
  params.push(expenseId, userId);
  const idIdx = params.length - 1;
  const userIdx = params.length;

  const result = await client.query(
    `UPDATE upcoming_expenses
     SET ${setClauses.join(", ")}
     WHERE id = $${idIdx} AND user_id = $${userIdx} AND status = 'pending'
     RETURNING id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
               linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
               fx_source, fx_captured_at, paid_at, notes, created_at, updated_at`,
    params
  );

  if (result.rows.length === 0) {
    return null;
  }
  return mapUpcomingExpenseRow(result.rows[0]);
}

export async function markUpcomingExpensePaidRow(
  client: DbQueryClient,
  userId: number,
  expenseId: number,
  paidFields: {
    linked_transaction_id: number;
    paid_fx_rate_to_ngn: number;
    paid_amount_ngn: number;
    fx_source: string;
    fx_captured_at: string;
    paid_at: string;
  }
): Promise<UpcomingExpense | null> {
  const result = await client.query(
    `UPDATE upcoming_expenses
     SET status = 'paid',
         linked_transaction_id = $1,
         linked_tx_type = 'expense',
         paid_fx_rate_to_ngn = $2,
         paid_amount_ngn = $3,
         fx_source = $4,
         fx_captured_at = $5,
         paid_at = $6,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $7 AND user_id = $8 AND status = 'pending'
     RETURNING id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
               linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
               fx_source, fx_captured_at, paid_at, notes, created_at, updated_at`,
    [
      paidFields.linked_transaction_id,
      paidFields.paid_fx_rate_to_ngn,
      paidFields.paid_amount_ngn,
      paidFields.fx_source,
      paidFields.fx_captured_at,
      paidFields.paid_at,
      expenseId,
      userId,
    ]
  );

  if (result.rows.length === 0) {
    return null;
  }
  return mapUpcomingExpenseRow(result.rows[0]);
}

export async function markUpcomingExpenseUnlinkedStatusRow(
  client: DbQueryClient,
  userId: number,
  expenseId: number,
  nextStatus: "skipped" | "cancelled"
): Promise<UpcomingExpense | null> {
  const result = await client.query(
    `UPDATE upcoming_expenses
     SET status = $1,
         linked_transaction_id = NULL,
         linked_tx_type = NULL,
         paid_fx_rate_to_ngn = NULL,
         paid_amount_ngn = NULL,
         fx_source = NULL,
         fx_captured_at = NULL,
         paid_at = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND user_id = $3 AND status = 'pending'
     RETURNING id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
               linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
               fx_source, fx_captured_at, paid_at, notes, created_at, updated_at`,
    [nextStatus, expenseId, userId]
  );

  if (result.rows.length === 0) {
    return null;
  }
  return mapUpcomingExpenseRow(result.rows[0]);
}

export interface InsertRecurringRuleParams {
  user_id: number;
  title: string;
  category: string;
  amount: number;
  currency: SupportedCurrency;
  frequency: RecurrenceFrequency;
  interval_count: number;
  anchor_day: number | null;
  next_due_date: string;
  end_date: string | null;
  is_active: boolean;
  notes: string | null;
}

export async function insertRecurringRuleRow(
  client: DbQueryClient,
  params: InsertRecurringRuleParams
): Promise<RecurringExpenseRule> {
  const result = await client.query(
    `INSERT INTO recurring_expense_rules (
       user_id, title, category, amount, currency, frequency, interval_count,
       anchor_day, next_due_date, end_date, is_active, notes
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, user_id, title, category, amount, currency, frequency, interval_count,
               anchor_day, next_due_date, end_date, is_active, notes, created_at, updated_at`,
    [
      params.user_id,
      params.title,
      params.category,
      params.amount,
      params.currency,
      params.frequency,
      params.interval_count,
      params.anchor_day,
      params.next_due_date,
      params.end_date,
      params.is_active,
      params.notes,
    ]
  );
  return mapRecurringRuleRow(result.rows[0]);
}

export async function listRecurringRulesByUser(
  client: DbQueryClient,
  userId: number,
  filters: { isActive?: boolean } = {}
): Promise<RecurringExpenseRule[]> {
  const conditions: string[] = ["user_id = $1"];
  const params: unknown[] = [userId];

  if (filters.isActive !== undefined) {
    params.push(filters.isActive);
    conditions.push(`is_active = $${params.length}`);
  }

  const result = await client.query(
    `SELECT id, user_id, title, category, amount, currency, frequency, interval_count,
            anchor_day, next_due_date, end_date, is_active, notes, created_at, updated_at
     FROM recurring_expense_rules
     WHERE ${conditions.join(" AND ")}
     ORDER BY is_active DESC, next_due_date ASC, id ASC`,
    params
  );
  return result.rows.map(mapRecurringRuleRow);
}

export async function findRecurringRuleById(
  client: DbQueryClient,
  userId: number,
  ruleId: number,
  options: { forUpdate?: boolean } = {}
): Promise<RecurringExpenseRule | null> {
  const lockClause = options.forUpdate ? " FOR UPDATE" : "";
  const result = await client.query(
    `SELECT id, user_id, title, category, amount, currency, frequency, interval_count,
            anchor_day, next_due_date, end_date, is_active, notes, created_at, updated_at
     FROM recurring_expense_rules
     WHERE id = $1 AND user_id = $2${lockClause}`,
    [ruleId, userId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return mapRecurringRuleRow(result.rows[0]);
}

export async function listOccurrencesByRule(
  client: DbQueryClient,
  userId: number,
  ruleId: number
): Promise<UpcomingExpense[]> {
  const result = await client.query(
    `SELECT id, user_id, recurrence_rule_id, title, category, amount, currency, due_date, status,
            linked_transaction_id, linked_tx_type, paid_fx_rate_to_ngn, paid_amount_ngn,
            fx_source, fx_captured_at, paid_at, notes, created_at, updated_at
     FROM upcoming_expenses
     WHERE user_id = $1 AND recurrence_rule_id = $2
     ORDER BY due_date ASC, id ASC`,
    [userId, ruleId]
  );
  return result.rows.map(mapUpcomingExpenseRow);
}

export interface UpdateRecurringRulePatch {
  title?: string;
  category?: string;
  amount?: number;
  currency?: SupportedCurrency;
  frequency?: RecurrenceFrequency;
  interval_count?: number;
  anchor_day?: number | null;
  next_due_date?: string;
  end_date?: string | null;
  is_active?: boolean;
  notes?: string | null;
}

export async function updateRecurringRuleRow(
  client: DbQueryClient,
  userId: number,
  ruleId: number,
  patch: UpdateRecurringRulePatch
): Promise<RecurringExpenseRule | null> {
  const setClauses: string[] = [];
  const params: unknown[] = [];

  if (patch.title !== undefined) {
    params.push(patch.title);
    setClauses.push(`title = $${params.length}`);
  }
  if (patch.category !== undefined) {
    params.push(patch.category);
    setClauses.push(`category = $${params.length}`);
  }
  if (patch.amount !== undefined) {
    params.push(patch.amount);
    setClauses.push(`amount = $${params.length}`);
  }
  if (patch.currency !== undefined) {
    params.push(patch.currency);
    setClauses.push(`currency = $${params.length}`);
  }
  if (patch.frequency !== undefined) {
    params.push(patch.frequency);
    setClauses.push(`frequency = $${params.length}`);
  }
  if (patch.interval_count !== undefined) {
    params.push(patch.interval_count);
    setClauses.push(`interval_count = $${params.length}`);
  }
  if (patch.anchor_day !== undefined) {
    params.push(patch.anchor_day);
    setClauses.push(`anchor_day = $${params.length}`);
  }
  if (patch.next_due_date !== undefined) {
    params.push(patch.next_due_date);
    setClauses.push(`next_due_date = $${params.length}`);
  }
  if (patch.end_date !== undefined) {
    params.push(patch.end_date);
    setClauses.push(`end_date = $${params.length}`);
  }
  if (patch.is_active !== undefined) {
    params.push(patch.is_active);
    setClauses.push(`is_active = $${params.length}`);
  }
  if (patch.notes !== undefined) {
    params.push(patch.notes);
    setClauses.push(`notes = $${params.length}`);
  }

  if (setClauses.length === 0) {
    return findRecurringRuleById(client, userId, ruleId);
  }

  setClauses.push("updated_at = CURRENT_TIMESTAMP");
  params.push(ruleId, userId);
  const idIdx = params.length - 1;
  const userIdx = params.length;

  const result = await client.query(
    `UPDATE recurring_expense_rules
     SET ${setClauses.join(", ")}
     WHERE id = $${idIdx} AND user_id = $${userIdx}
     RETURNING id, user_id, title, category, amount, currency, frequency, interval_count,
               anchor_day, next_due_date, end_date, is_active, notes, created_at, updated_at`,
    params
  );

  if (result.rows.length === 0) {
    return null;
  }
  return mapRecurringRuleRow(result.rows[0]);
}
