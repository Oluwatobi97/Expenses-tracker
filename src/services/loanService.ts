import {
  Loan,
  LoanBalanceResult,
  LoanRepayment,
  LoanStatus,
  LoanType,
  LoanWithBalance,
  SupportedCurrency,
} from "../types/index.js";
import { DbPoolLike, withDatabaseTransaction } from "../utils/dbTransaction.js";
import { fromMinorUnits, toMinorUnits } from "../utils/financial.js";
import {
  Stage4ConflictError,
  Stage4DomainError,
  Stage4NotFoundError,
  Stage4UnprocessableError,
  Stage4ValidationError,
  mapDatabaseErrorToStage4Error,
} from "../utils/stage4Errors.js";
import {
  findLoanById,
  findRepaymentById,
  insertLoanRepaymentRow,
  insertLoanRow,
  listLoansByUser,
  listRepaymentsByLoan,
  markRepaymentReversed,
  updateLoanRow,
} from "../models/loanRepository.js";

function rethrowLoanError(err: unknown): never {
  if (err instanceof Stage4DomainError) {
    throw err;
  }
  const mapped = mapDatabaseErrorToStage4Error(err);
  if (mapped) {
    throw mapped;
  }
  throw err;
}

export function calculateLoanBalance(
  loan: Loan,
  repayments: ReadonlyArray<LoanRepayment>
): LoanBalanceResult {
  const principalMinor = toMinorUnits(loan.principal_amount);
  let totalPrincipalRepaidMinor = 0;
  let totalInterestPaidMinor = 0;
  let validRepaymentCount = 0;

  for (const rep of repayments) {
    if (rep.is_reversed || rep.reversed_repayment_id || rep.reversed_entry_type === "reversal") continue;
    totalPrincipalRepaidMinor += toMinorUnits(rep.principal_portion);
    totalInterestPaidMinor += toMinorUnits(rep.interest_portion);
    validRepaymentCount += 1;
  }

  const outstandingMinor = Math.max(0, principalMinor - totalPrincipalRepaidMinor);
  const isFullyRepaid = outstandingMinor === 0;

  return {
    principal_amount: loan.principal_amount,
    total_principal_repaid: fromMinorUnits(totalPrincipalRepaidMinor),
    total_interest_paid: fromMinorUnits(totalInterestPaidMinor),
    outstanding_principal: fromMinorUnits(outstandingMinor),
    is_fully_repaid: isFullyRepaid,
    repayment_count: validRepaymentCount,
  };
}

export class LoanService {
  constructor(private readonly db: DbPoolLike) {}

  async createLoan(
    userId: number,
    input: {
      loan_type: LoanType;
      counterparty_name?: string | null;
      principal_amount: number;
      currency?: SupportedCurrency;
      interest_rate?: number;
      start_date?: string;
      due_date?: string | null;
      notes?: string | null;
      record_transaction?: boolean;
    }
  ): Promise<LoanWithBalance> {
    if (!input.loan_type || (input.loan_type !== "received" && input.loan_type !== "given")) {
      throw new Stage4ValidationError("loan_type must be either 'received' or 'given'.");
    }
    const principalMinor = toMinorUnits(input.principal_amount);
    if (!Number.isFinite(principalMinor) || principalMinor <= 0) {
      throw new Stage4ValidationError("Principal amount must be greater than zero.");
    }

    const currency = (input.currency ? input.currency.trim().toUpperCase() : "NGN") as SupportedCurrency;
    const supportedCurrencies = new Set(["NGN", "USD", "EUR", "GBP"]);
    if (!supportedCurrencies.has(currency)) {
      throw new Stage4ValidationError("Unsupported currency.");
    }

    const startDate = input.start_date ? input.start_date.trim() : new Date().toISOString().slice(0, 10);
    const interestRate = input.interest_rate !== undefined ? Number(input.interest_rate) : 0;
    if (!Number.isFinite(interestRate) || interestRate < 0) {
      throw new Stage4ValidationError("Interest rate cannot be negative.");
    }

    return withDatabaseTransaction(this.db, async (client) => {
      try {
        if (input.record_transaction) {
          const txType = input.loan_type === "received" ? "income" : "expense";
          const category = input.loan_type === "received" ? "Loan Received" : "Loan Given";
          const desc = input.counterparty_name
            ? `${category} — ${input.counterparty_name}`
            : category;

          await client.query(
            `INSERT INTO transactions (user_id, type, amount, date, description, category)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [userId, txType, input.principal_amount, startDate, desc, category]
          );
        }

        const loan = await insertLoanRow(client, {
          user_id: userId,
          loan_type: input.loan_type,
          counterparty_name: input.counterparty_name ?? null,
          principal_amount: fromMinorUnits(principalMinor),
          currency,
          interest_rate: interestRate,
          start_date: startDate,
          due_date: input.due_date ? input.due_date.trim() : null,
          status: "active",
          notes: input.notes ?? null,
        });

        const balance = calculateLoanBalance(loan, []);
        return { loan, balance };
      } catch (err) {
        rethrowLoanError(err);
      }
    });
  }

  async listLoans(
    userId: number,
    filters: { loanType?: LoanType; status?: LoanStatus } = {}
  ): Promise<LoanWithBalance[]> {
    try {
      const loans = await listLoansByUser(this.db, userId, filters);
      const results: LoanWithBalance[] = [];
      for (const loan of loans) {
        const repayments = await listRepaymentsByLoan(this.db, loan.id);
        const balance = calculateLoanBalance(loan, repayments);
        results.push({ loan, balance });
      }
      return results;
    } catch (err) {
      rethrowLoanError(err);
    }
  }

  async getLoanDetail(loanId: number, userId: number): Promise<{ loan: Loan; balance: LoanBalanceResult; repayments: LoanRepayment[] }> {
    try {
      const loan = await findLoanById(this.db, loanId, userId);
      if (!loan) {
        throw new Stage4NotFoundError("Loan not found.");
      }
      const repayments = await listRepaymentsByLoan(this.db, loanId);
      const balance = calculateLoanBalance(loan, repayments);
      return { loan, balance, repayments };
    } catch (err) {
      rethrowLoanError(err);
    }
  }

  async updateLoan(
    loanId: number,
    userId: number,
    updates: {
      counterparty_name?: string | null;
      due_date?: string | null;
      interest_rate?: number;
      status?: LoanStatus;
      notes?: string | null;
    }
  ): Promise<LoanWithBalance> {
    try {
      const existing = await findLoanById(this.db, loanId, userId);
      if (!existing) {
        throw new Stage4NotFoundError("Loan not found.");
      }
      const updated = await updateLoanRow(this.db, loanId, userId, updates);
      if (!updated) {
        throw new Stage4NotFoundError("Loan not found.");
      }
      const repayments = await listRepaymentsByLoan(this.db, loanId);
      const balance = calculateLoanBalance(updated, repayments);
      return { loan: updated, balance };
    } catch (err) {
      rethrowLoanError(err);
    }
  }

  async createRepayment(
    loanId: number,
    userId: number,
    input: {
      amount: number;
      principal_portion: number;
      interest_portion: number;
      occurred_on?: string;
      note?: string | null;
      record_transaction?: boolean;
    }
  ): Promise<{ repayment: LoanRepayment; loan: Loan; balance: LoanBalanceResult }> {
    const amountMinor = toMinorUnits(input.amount);
    const principalMinor = toMinorUnits(input.principal_portion);
    const interestMinor = toMinorUnits(input.interest_portion);

    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      throw new Stage4ValidationError("Repayment amount must be greater than zero.");
    }
    if (!Number.isFinite(principalMinor) || principalMinor < 0) {
      throw new Stage4ValidationError("Principal portion cannot be negative.");
    }
    if (!Number.isFinite(interestMinor) || interestMinor < 0) {
      throw new Stage4ValidationError("Interest portion cannot be negative.");
    }
    if (amountMinor !== principalMinor + interestMinor) {
      throw new Stage4ValidationError("Total repayment amount must equal principal portion plus interest portion.");
    }

    const occurredOn = input.occurred_on ? input.occurred_on.trim() : new Date().toISOString().slice(0, 10);

    return withDatabaseTransaction(this.db, async (client) => {
      const loan = await findLoanById(client, loanId, userId);
      if (!loan) {
        throw new Stage4NotFoundError("Loan not found.");
      }
      if (loan.status === "settled" || loan.status === "cancelled" || loan.status === "archived") {
        throw new Stage4ConflictError(`Cannot record repayment on a loan with status '${loan.status}'.`);
      }

      const repayments = await listRepaymentsByLoan(client, loanId);
      const balance = calculateLoanBalance(loan, repayments);

      const outstandingMinor = toMinorUnits(balance.outstanding_principal);
      if (principalMinor > outstandingMinor) {
        throw new Stage4UnprocessableError(
          `Principal portion (${input.principal_portion}) exceeds outstanding principal (${balance.outstanding_principal}).`
        );
      }

      let linkedTxId: number | null = null;
      let linkedTxType: string | null = null;

      if (input.record_transaction) {
        // Loan received repayment -> expense (repaying loan)
        // Loan given repayment -> income (receiving repayment)
        const txType = loan.loan_type === "received" ? "expense" : "income";
        const category = loan.loan_type === "received" ? "Loan Repayment" : "Loan Repayment Received";
        const desc = loan.counterparty_name
          ? `${category} — ${loan.counterparty_name}`
          : category;

        const txRes = await client.query(
          `INSERT INTO transactions (user_id, type, amount, date, description, category)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [userId, txType, input.amount, occurredOn, desc, category]
        );
        linkedTxId = Number(txRes.rows[0].id);
        linkedTxType = txType;
      }

      const repayment = await insertLoanRepaymentRow(client, {
        loan_id: loanId,
        user_id: userId,
        amount: input.amount,
        principal_portion: input.principal_portion,
        interest_portion: input.interest_portion,
        currency: loan.currency,
        occurred_on: occurredOn,
        note: input.note ?? null,
        linked_transaction_id: linkedTxId,
        linked_tx_type: linkedTxType,
      });

      const updatedRepayments = [...repayments, repayment];
      const updatedBalance = calculateLoanBalance(loan, updatedRepayments);

      // Auto-settle if fully repaid
      let currentLoan = loan;
      if (updatedBalance.is_fully_repaid && loan.status === "active") {
        const updated = await updateLoanRow(client, loanId, userId, { status: "settled" });
        if (updated) currentLoan = updated;
      }

      return { repayment, loan: currentLoan, balance: updatedBalance };
    });
  }

  async reverseRepayment(
    loanId: number,
    repaymentId: number,
    userId: number
  ): Promise<{ reversal: LoanRepayment; loan: Loan; balance: LoanBalanceResult }> {
    return withDatabaseTransaction(this.db, async (client) => {
      const loan = await findLoanById(client, loanId, userId);
      if (!loan) {
        throw new Stage4NotFoundError("Loan not found.");
      }

      const repayment = await findRepaymentById(client, repaymentId, loanId, userId);
      if (!repayment) {
        throw new Stage4NotFoundError("Repayment not found.");
      }
      if (repayment.is_reversed) {
        throw new Stage4ConflictError("Repayment is already reversed.");
      }

      let compTxId: number | null = null;
      let compTxType: string | null = null;

      if (repayment.linked_transaction_id) {
        const compType = loan.loan_type === "received" ? "income" : "expense";
        const category = loan.loan_type === "received" ? "Loan Repayment Reversal" : "Loan Repayment Received Reversal";
        const desc = loan.counterparty_name
          ? `${category} — ${loan.counterparty_name}`
          : category;

        const txRes = await client.query(
          `INSERT INTO transactions (user_id, type, amount, date, description, category)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [userId, compType, repayment.amount, new Date().toISOString().slice(0, 10), desc, category]
        );
        compTxId = Number(txRes.rows[0].id);
        compTxType = compType;
      }

      const reversalRepayment = await insertLoanRepaymentRow(client, {
        loan_id: loanId,
        user_id: userId,
        amount: repayment.amount,
        principal_portion: repayment.principal_portion,
        interest_portion: repayment.interest_portion,
        currency: repayment.currency,
        occurred_on: new Date().toISOString().slice(0, 10),
        note: `Reversal of repayment #${repayment.id}`,
        is_reversed: true,
        reversed_repayment_id: repayment.id,
        reversed_entry_type: "reversal",
        linked_transaction_id: compTxId,
        linked_tx_type: compTxType,
      });

      await markRepaymentReversed(client, repaymentId, reversalRepayment.id);

      const repayments = await listRepaymentsByLoan(client, loanId);
      const balance = calculateLoanBalance(loan, repayments);

      // Restore active status if loan was settled solely due to that repayment
      let currentLoan = loan;
      if (!balance.is_fully_repaid && loan.status === "settled") {
        const updated = await updateLoanRow(client, loanId, userId, { status: "active" });
        if (updated) currentLoan = updated;
      }

      return { reversal: reversalRepayment, loan: currentLoan, balance };
    });
  }
}
