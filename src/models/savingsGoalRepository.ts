import {
  SavingsGoal,
  SavingsGoalContributionEntryType,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalContributionType,
  SavingsGoalStatus,
  SupportedCurrency,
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

export function mapSavingsGoalRow(row: any): SavingsGoal {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    name: String(row.name),
    category: String(row.category),
    target_amount: Number(row.target_amount),
    currency: String(row.currency) as SupportedCurrency | string,
    target_date: normalizeDateOnly(row.target_date),
    status: String(row.status) as SavingsGoalStatus,
    notes: row.notes !== null && row.notes !== undefined ? String(row.notes) : null,
    created_at: normalizeIsoTimestamp(row.created_at),
    updated_at: normalizeIsoTimestamp(row.updated_at),
  };
}

export function mapContributionLedgerRow(
  row: any
): SavingsGoalContributionLedgerEntry {
  return {
    id: Number(row.id),
    goal_id: Number(row.goal_id),
    user_id: Number(row.user_id),
    entry_type: String(row.entry_type) as SavingsGoalContributionEntryType,
    amount: Number(row.amount),
    currency: String(row.currency) as SupportedCurrency | string,
    occurred_on: normalizeDateOnly(row.occurred_on) ?? "",
    note: row.note !== null && row.note !== undefined ? String(row.note) : null,
    linked_transaction_id:
      row.linked_transaction_id !== null && row.linked_transaction_id !== undefined
        ? Number(row.linked_transaction_id)
        : null,
    linked_tx_type:
      row.linked_tx_type === "savings" || row.linked_tx_type === "income"
        ? row.linked_tx_type
        : null,
    reversed_contribution_id:
      row.reversed_contribution_id !== null &&
      row.reversed_contribution_id !== undefined
        ? Number(row.reversed_contribution_id)
        : null,
    reversed_entry_type:
      row.reversed_entry_type === "deposit" ||
      row.reversed_entry_type === "withdrawal"
        ? (row.reversed_entry_type as SavingsGoalContributionType)
        : null,
    reversal_transaction_id:
      row.reversal_transaction_id !== null &&
      row.reversal_transaction_id !== undefined
        ? Number(row.reversal_transaction_id)
        : null,
    reversal_tx_type:
      row.reversal_tx_type === "income" || row.reversal_tx_type === "savings"
        ? row.reversal_tx_type
        : null,
    fx_rate_to_ngn:
      row.fx_rate_to_ngn !== null && row.fx_rate_to_ngn !== undefined
        ? Number(row.fx_rate_to_ngn)
        : null,
    converted_amount_ngn:
      row.converted_amount_ngn !== null && row.converted_amount_ngn !== undefined
        ? Number(row.converted_amount_ngn)
        : null,
    fx_source:
      row.fx_source !== null && row.fx_source !== undefined
        ? String(row.fx_source)
        : null,
    fx_captured_at: normalizeNullableIsoTimestamp(row.fx_captured_at),
    created_at: normalizeIsoTimestamp(row.created_at),
  };
}

export interface InsertSavingsGoalParams {
  user_id: number;
  name: string;
  category: string;
  notes: string | null;
  target_amount: number;
  currency: SupportedCurrency;
  target_date: string | null;
  status: SavingsGoalStatus;
}

export async function insertSavingsGoalRow(
  client: DbQueryClient,
  params: InsertSavingsGoalParams
): Promise<SavingsGoal> {
  const result = await client.query(
    `INSERT INTO savings_goals (
       user_id, name, category, notes, target_amount, currency, target_date, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, user_id, name, category, notes, target_amount, currency, target_date, status, created_at, updated_at`,
    [
      params.user_id,
      params.name,
      params.category,
      params.notes,
      params.target_amount,
      params.currency,
      params.target_date,
      params.status,
    ]
  );
  return mapSavingsGoalRow(result.rows[0]);
}

export async function listSavingsGoalsByUser(
  client: DbQueryClient,
  userId: number,
  filters: { status?: SavingsGoalStatus; includeArchived?: boolean } = {}
): Promise<SavingsGoal[]> {
  const conditions: string[] = ["user_id = $1"];
  const params: unknown[] = [userId];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  } else if (filters.includeArchived === false) {
    conditions.push("status <> 'archived'");
  }

  const result = await client.query(
    `SELECT id, user_id, name, category, notes, target_amount, currency, target_date, status, created_at, updated_at
     FROM savings_goals
     WHERE ${conditions.join(" AND ")}
     ORDER BY created_at DESC, id DESC`,
    params
  );
  return result.rows.map(mapSavingsGoalRow);
}

export async function findSavingsGoalById(
  client: DbQueryClient,
  userId: number,
  goalId: number,
  options: { forUpdate?: boolean } = {}
): Promise<SavingsGoal | null> {
  const lockClause = options.forUpdate ? " FOR UPDATE" : "";
  const result = await client.query(
    `SELECT id, user_id, name, category, notes, target_amount, currency, target_date, status, created_at, updated_at
     FROM savings_goals
     WHERE id = $1 AND user_id = $2${lockClause}`,
    [goalId, userId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return mapSavingsGoalRow(result.rows[0]);
}

export async function countContributionsForGoal(
  client: DbQueryClient,
  userId: number,
  goalId: number
): Promise<number> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM savings_goal_contributions
     WHERE goal_id = $1 AND user_id = $2`,
    [goalId, userId]
  );
  return Number(result.rows[0]?.count ?? 0);
}

export interface UpdateSavingsGoalPatch {
  name?: string;
  category?: string;
  notes?: string | null;
  target_amount?: number;
  currency?: SupportedCurrency;
  target_date?: string | null;
  status?: SavingsGoalStatus;
}

export async function updateSavingsGoalRow(
  client: DbQueryClient,
  userId: number,
  goalId: number,
  patch: UpdateSavingsGoalPatch
): Promise<SavingsGoal | null> {
  const setClauses: string[] = [];
  const params: unknown[] = [];

  if (patch.name !== undefined) {
    params.push(patch.name);
    setClauses.push(`name = $${params.length}`);
  }
  if (patch.category !== undefined) {
    params.push(patch.category);
    setClauses.push(`category = $${params.length}`);
  }
  if (patch.notes !== undefined) {
    params.push(patch.notes);
    setClauses.push(`notes = $${params.length}`);
  }
  if (patch.target_amount !== undefined) {
    params.push(patch.target_amount);
    setClauses.push(`target_amount = $${params.length}`);
  }
  if (patch.currency !== undefined) {
    params.push(patch.currency);
    setClauses.push(`currency = $${params.length}`);
  }
  if (patch.target_date !== undefined) {
    params.push(patch.target_date);
    setClauses.push(`target_date = $${params.length}`);
  }
  if (patch.status !== undefined) {
    params.push(patch.status);
    setClauses.push(`status = $${params.length}`);
  }

  if (setClauses.length === 0) {
    return findSavingsGoalById(client, userId, goalId);
  }

  setClauses.push("updated_at = CURRENT_TIMESTAMP");
  params.push(goalId, userId);
  const idIdx = params.length - 1;
  const userIdx = params.length;

  const result = await client.query(
    `UPDATE savings_goals
     SET ${setClauses.join(", ")}
     WHERE id = $${idIdx} AND user_id = $${userIdx}
     RETURNING id, user_id, name, category, notes, target_amount, currency, target_date, status, created_at, updated_at`,
    params
  );

  if (result.rows.length === 0) {
    return null;
  }
  return mapSavingsGoalRow(result.rows[0]);
}

export async function deleteSavingsGoalRow(
  client: DbQueryClient,
  userId: number,
  goalId: number
): Promise<boolean> {
  const result = await client.query(
    `DELETE FROM savings_goals
     WHERE id = $1 AND user_id = $2
     RETURNING id`,
    [goalId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function listContributionsByGoal(
  client: DbQueryClient,
  userId: number,
  goalId: number
): Promise<SavingsGoalContributionLedgerEntry[]> {
  const result = await client.query(
    `SELECT id, goal_id, user_id, entry_type, amount, currency, occurred_on, note,
            linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
            reversal_transaction_id, reversal_tx_type,
            fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at, created_at
     FROM savings_goal_contributions
     WHERE goal_id = $1 AND user_id = $2
     ORDER BY occurred_on ASC, id ASC`,
    [goalId, userId]
  );
  return result.rows.map(mapContributionLedgerRow);
}

export async function listContributionsByUser(
  client: DbQueryClient,
  userId: number
): Promise<SavingsGoalContributionLedgerEntry[]> {
  const result = await client.query(
    `SELECT id, goal_id, user_id, entry_type, amount, currency, occurred_on, note,
            linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
            reversal_transaction_id, reversal_tx_type,
            fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at, created_at
     FROM savings_goal_contributions
     WHERE user_id = $1
     ORDER BY occurred_on ASC, id ASC`,
    [userId]
  );
  return result.rows.map(mapContributionLedgerRow);
}

export async function findContributionById(
  client: DbQueryClient,
  userId: number,
  goalId: number,
  contributionId: number,
  options: { forUpdate?: boolean } = {}
): Promise<SavingsGoalContributionLedgerEntry | null> {
  const lockClause = options.forUpdate ? " FOR UPDATE" : "";
  const result = await client.query(
    `SELECT id, goal_id, user_id, entry_type, amount, currency, occurred_on, note,
            linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
            reversal_transaction_id, reversal_tx_type,
            fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at, created_at
     FROM savings_goal_contributions
     WHERE id = $1 AND goal_id = $2 AND user_id = $3${lockClause}`,
    [contributionId, goalId, userId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return mapContributionLedgerRow(result.rows[0]);
}

export async function findReversalForContribution(
  client: DbQueryClient,
  userId: number,
  goalId: number,
  targetContributionId: number
): Promise<SavingsGoalContributionLedgerEntry | null> {
  const result = await client.query(
    `SELECT id, goal_id, user_id, entry_type, amount, currency, occurred_on, note,
            linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
            reversal_transaction_id, reversal_tx_type,
            fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at, created_at
     FROM savings_goal_contributions
     WHERE reversed_contribution_id = $1 AND goal_id = $2 AND user_id = $3
     LIMIT 1`,
    [targetContributionId, goalId, userId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return mapContributionLedgerRow(result.rows[0]);
}

export interface InsertGoalContributionParams {
  goal_id: number;
  user_id: number;
  entry_type: SavingsGoalContributionEntryType;
  amount: number;
  currency: SupportedCurrency | string;
  occurred_on: string;
  note: string | null;
  linked_transaction_id: number | null;
  linked_tx_type: "savings" | "income" | null;
  reversed_contribution_id: number | null;
  reversed_entry_type: SavingsGoalContributionType | null;
  reversal_transaction_id: number | null;
  reversal_tx_type: "income" | "savings" | null;
  fx_rate_to_ngn: number | null;
  converted_amount_ngn: number | null;
  fx_source: string | null;
  fx_captured_at: string | null;
}

export async function insertGoalContributionRow(
  client: DbQueryClient,
  params: InsertGoalContributionParams
): Promise<SavingsGoalContributionLedgerEntry> {
  const result = await client.query(
    `INSERT INTO savings_goal_contributions (
       goal_id, user_id, entry_type, amount, currency, occurred_on, note,
       linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
       reversal_transaction_id, reversal_tx_type,
       fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     RETURNING id, goal_id, user_id, entry_type, amount, currency, occurred_on, note,
               linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
               reversal_transaction_id, reversal_tx_type,
               fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at, created_at`,
    [
      params.goal_id,
      params.user_id,
      params.entry_type,
      params.amount,
      params.currency,
      params.occurred_on,
      params.note,
      params.linked_transaction_id,
      params.linked_tx_type,
      params.reversed_contribution_id,
      params.reversed_entry_type,
      params.reversal_transaction_id,
      params.reversal_tx_type,
      params.fx_rate_to_ngn,
      params.converted_amount_ngn,
      params.fx_source,
      params.fx_captured_at,
    ]
  );
  return mapContributionLedgerRow(result.rows[0]);
}

export async function insertLinkedCashFlowTransaction(
  client: DbQueryClient,
  params: {
    user_id: number;
    type: "savings" | "income" | "expense";
    amount: number;
    date: string;
    description: string;
    category: string;
  }
): Promise<{
  id: number;
  user_id: number;
  type: "savings" | "income" | "expense";
  amount: number;
  date: string;
  description: string;
  category: string;
}> {
  const result = await client.query(
    `INSERT INTO transactions (user_id, type, amount, date, description, category)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, user_id, type, amount, date, description, category`,
    [
      params.user_id,
      params.type,
      params.amount,
      params.date,
      params.description,
      params.category,
    ]
  );
  const row = result.rows[0];
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    type: String(row.type) as "savings" | "income" | "expense",
    amount: Number(row.amount),
    date: normalizeDateOnly(row.date) ?? String(row.date),
    description: String(row.description),
    category: String(row.category),
  };
}

export async function listReversalTransactionIdsByUser(
  client: DbQueryClient,
  userId: number
): Promise<number[]> {
  const result = await client.query(
    `SELECT reversal_transaction_id
     FROM savings_goal_contributions
     WHERE user_id = $1
       AND entry_type = 'reversal'
       AND reversal_transaction_id IS NOT NULL`,
    [userId]
  );
  return result.rows
    .map((r) => Number(r.reversal_transaction_id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

export async function listGoalWithdrawalTransactionIdsByUser(
  client: DbQueryClient,
  userId: number
): Promise<number[]> {
  const result = await client.query(
    `SELECT linked_transaction_id
     FROM savings_goal_contributions
     WHERE user_id = $1
       AND entry_type = 'withdrawal'
       AND linked_transaction_id IS NOT NULL`,
    [userId]
  );
  return result.rows
    .map((r) => Number(r.linked_transaction_id))
    .filter((id) => Number.isInteger(id) && id > 0);
}
