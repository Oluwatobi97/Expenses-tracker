import { DbQueryClient } from "../utils/dbTransaction.js";
import { Loan, LoanRepayment, LoanStatus, LoanType, SupportedCurrency } from "../types/index.js";

function mapLoanRow(row: any): Loan {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    loan_type: String(row.loan_type) as LoanType,
    counterparty_name: row.counterparty_name ? String(row.counterparty_name) : null,
    principal_amount: Number(row.principal_amount),
    currency: String(row.currency).toUpperCase() as SupportedCurrency,
    interest_rate: Number(row.interest_rate ?? 0),
    start_date: String(row.start_date).slice(0, 10),
    due_date: row.due_date ? String(row.due_date).slice(0, 10) : null,
    status: String(row.status) as LoanStatus,
    notes: row.notes ? String(row.notes) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapRepaymentRow(row: any): LoanRepayment {
  return {
    id: Number(row.id),
    loan_id: Number(row.loan_id),
    user_id: Number(row.user_id),
    amount: Number(row.amount),
    principal_portion: Number(row.principal_portion),
    interest_portion: Number(row.interest_portion),
    currency: String(row.currency).toUpperCase() as SupportedCurrency,
    occurred_on: String(row.occurred_on).slice(0, 10),
    note: row.note ? String(row.note) : null,
    linked_transaction_id: row.linked_transaction_id ? Number(row.linked_transaction_id) : null,
    linked_tx_type: row.linked_tx_type ? String(row.linked_tx_type) : null,
    is_reversed: Boolean(row.is_reversed),
    reversed_repayment_id: row.reversed_repayment_id ? Number(row.reversed_repayment_id) : null,
    reversed_entry_type: row.reversed_entry_type ? String(row.reversed_entry_type) : null,
    fx_rate_to_ngn: row.fx_rate_to_ngn !== null && row.fx_rate_to_ngn !== undefined ? Number(row.fx_rate_to_ngn) : null,
    converted_amount_ngn: row.converted_amount_ngn !== null && row.converted_amount_ngn !== undefined ? Number(row.converted_amount_ngn) : null,
    fx_source: row.fx_source ? String(row.fx_source) : null,
    fx_captured_at: row.fx_captured_at ? String(row.fx_captured_at) : null,
    created_at: String(row.created_at),
  };
}

export async function insertLoanRow(
  db: DbQueryClient,
  input: {
    user_id: number;
    loan_type: LoanType;
    counterparty_name?: string | null;
    principal_amount: number;
    currency: SupportedCurrency;
    interest_rate?: number;
    start_date: string;
    due_date?: string | null;
    status?: LoanStatus;
    notes?: string | null;
  }
): Promise<Loan> {
  const res = await db.query(
    `INSERT INTO loans (
       user_id, loan_type, counterparty_name, principal_amount, currency,
       interest_rate, start_date, due_date, status, notes
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      input.user_id,
      input.loan_type,
      input.counterparty_name ?? null,
      input.principal_amount,
      input.currency,
      input.interest_rate ?? 0,
      input.start_date,
      input.due_date ?? null,
      input.status ?? "active",
      input.notes ?? null,
    ]
  );
  return mapLoanRow(res.rows[0]);
}

export async function listLoansByUser(
  db: DbQueryClient,
  userId: number,
  filters: { loanType?: LoanType; status?: LoanStatus } = {}
): Promise<Loan[]> {
  const conditions: string[] = ["user_id = $1"];
  const params: any[] = [userId];
  let idx = 2;

  if (filters.loanType) {
    conditions.push(`loan_type = $${idx++}`);
    params.push(filters.loanType);
  }
  if (filters.status) {
    conditions.push(`status = $${idx++}`);
    params.push(filters.status);
  }

  const res = await db.query(
    `SELECT * FROM loans WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id DESC`,
    params
  );
  return res.rows.map(mapLoanRow);
}

export async function findLoanById(
  db: DbQueryClient,
  loanId: number,
  userId: number
): Promise<Loan | null> {
  const res = await db.query(
    `SELECT * FROM loans WHERE id = $1 AND user_id = $2`,
    [loanId, userId]
  );
  if (res.rows.length === 0) return null;
  return mapLoanRow(res.rows[0]);
}

export async function updateLoanRow(
  db: DbQueryClient,
  loanId: number,
  userId: number,
  updates: {
    counterparty_name?: string | null;
    due_date?: string | null;
    interest_rate?: number;
    status?: LoanStatus;
    notes?: string | null;
  }
): Promise<Loan | null> {
  const fields: string[] = [];
  const params: any[] = [];
  let idx = 1;

  if (updates.counterparty_name !== undefined) {
    fields.push(`counterparty_name = $${idx++}`);
    params.push(updates.counterparty_name);
  }
  if (updates.due_date !== undefined) {
    fields.push(`due_date = $${idx++}`);
    params.push(updates.due_date);
  }
  if (updates.interest_rate !== undefined) {
    fields.push(`interest_rate = $${idx++}`);
    params.push(updates.interest_rate);
  }
  if (updates.status !== undefined) {
    fields.push(`status = $${idx++}`);
    params.push(updates.status);
  }
  if (updates.notes !== undefined) {
    fields.push(`notes = $${idx++}`);
    params.push(updates.notes);
  }

  if (fields.length === 0) {
    return findLoanById(db, loanId, userId);
  }

  fields.push(`updated_at = CURRENT_TIMESTAMP`);
  params.push(loanId, userId);

  const res = await db.query(
    `UPDATE loans SET ${fields.join(", ")} WHERE id = $${idx++} AND user_id = $${idx++} RETURNING *`,
    params
  );
  if (res.rows.length === 0) return null;
  return mapLoanRow(res.rows[0]);
}

export async function insertLoanRepaymentRow(
  db: DbQueryClient,
  input: {
    loan_id: number;
    user_id: number;
    amount: number;
    principal_portion: number;
    interest_portion: number;
    currency: SupportedCurrency;
    occurred_on: string;
    note?: string | null;
    linked_transaction_id?: number | null;
    linked_tx_type?: string | null;
    is_reversed?: boolean;
    reversed_repayment_id?: number | null;
    reversed_entry_type?: string | null;
    fx_rate_to_ngn?: number | null;
    converted_amount_ngn?: number | null;
    fx_source?: string | null;
    fx_captured_at?: string | null;
  }
): Promise<LoanRepayment> {
  const res = await db.query(
    `INSERT INTO loan_repayments (
       loan_id, user_id, amount, principal_portion, interest_portion,
       currency, occurred_on, note, linked_transaction_id, linked_tx_type,
       is_reversed, reversed_repayment_id, reversed_entry_type,
       fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     RETURNING *`,
    [
      input.loan_id,
      input.user_id,
      input.amount,
      input.principal_portion,
      input.interest_portion,
      input.currency,
      input.occurred_on,
      input.note ?? null,
      input.linked_transaction_id ?? null,
      input.linked_tx_type ?? null,
      input.is_reversed ?? false,
      input.reversed_repayment_id ?? null,
      input.reversed_entry_type ?? null,
      input.fx_rate_to_ngn ?? null,
      input.converted_amount_ngn ?? null,
      input.fx_source ?? null,
      input.fx_captured_at ?? null,
    ]
  );
  return mapRepaymentRow(res.rows[0]);
}

export async function listRepaymentsByLoan(
  db: DbQueryClient,
  loanId: number
): Promise<LoanRepayment[]> {
  const res = await db.query(
    `SELECT * FROM loan_repayments WHERE loan_id = $1 ORDER BY occurred_on ASC, id ASC`,
    [loanId]
  );
  return res.rows.map(mapRepaymentRow);
}

export async function findRepaymentById(
  db: DbQueryClient,
  repaymentId: number,
  loanId: number,
  userId: number
): Promise<LoanRepayment | null> {
  const res = await db.query(
    `SELECT r.* FROM loan_repayments r
     JOIN loans l ON l.id = r.loan_id
     WHERE r.id = $1 AND r.loan_id = $2 AND l.user_id = $3`,
    [repaymentId, loanId, userId]
  );
  if (res.rows.length === 0) return null;
  return mapRepaymentRow(res.rows[0]);
}

export async function markRepaymentReversed(
  db: DbQueryClient,
  repaymentId: number,
  reversalRepaymentId: number
): Promise<void> {
  await db.query(
    `UPDATE loan_repayments SET is_reversed = TRUE, reversed_repayment_id = $2 WHERE id = $1`,
    [repaymentId, reversalRepaymentId]
  );
}
