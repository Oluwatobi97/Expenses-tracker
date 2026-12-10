import test from "node:test";
import assert from "node:assert/strict";
import { LoanService } from "../services/loanService.js";

class MockDbClient {
  constructor(
    public loans: any[],
    public repayments: any[],
    public transactions: any[],
    private state: { nextLoanId: number; nextRepaymentId: number; nextTxId: number }
  ) {}

  release() {}

  async query(sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount: number }> {
    const upper = sql.trim().toUpperCase();

    if (upper.startsWith("BEGIN") || upper.startsWith("COMMIT") || upper.startsWith("ROLLBACK")) {
      return { rows: [], rowCount: 0 };
    }

    if (upper.startsWith("INSERT INTO TRANSACTIONS")) {
      const [userId, type, amount, date, description, category] = params;
      const tx = {
        id: this.state.nextTxId++,
        user_id: userId,
        type,
        amount,
        date,
        description,
        category,
        created_at: new Date().toISOString(),
      };
      this.transactions.push(tx);
      return { rows: [{ id: tx.id }], rowCount: 1 };
    }

    if (upper.startsWith("INSERT INTO LOANS")) {
      const [
        userId,
        loanType,
        counterpartyName,
        principalAmount,
        currency,
        interestRate,
        startDate,
        dueDate,
        status,
        notes,
      ] = params;
      const loan = {
        id: this.state.nextLoanId++,
        user_id: userId,
        loan_type: loanType,
        counterparty_name: counterpartyName,
        principal_amount: principalAmount,
        currency,
        interest_rate: interestRate,
        start_date: startDate,
        due_date: dueDate,
        status,
        notes,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      this.loans.push(loan);
      return { rows: [loan], rowCount: 1 };
    }

    if (upper.startsWith("SELECT * FROM LOANS WHERE")) {
      const loanId = params[0];
      const userId = params[1];
      const found = this.loans.find(
        (l) => Number(l.id) === Number(loanId) && Number(l.user_id) === Number(userId)
      );
      return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
    }

    if (upper.startsWith("SELECT * FROM LOANS WHERE USER_ID")) {
      const userId = params[0];
      let filtered = this.loans.filter((l) => Number(l.user_id) === Number(userId));
      return { rows: filtered, rowCount: filtered.length };
    }

    if (upper.startsWith("UPDATE LOANS SET")) {
      const loanId = params[params.length - 2];
      const userId = params[params.length - 1];
      const loan = this.loans.find(
        (l) => Number(l.id) === Number(loanId) && Number(l.user_id) === Number(userId)
      );
      if (!loan) return { rows: [], rowCount: 0 };

      if (sql.includes("status = $")) {
        loan.status = params[0];
      }
      loan.updated_at = new Date().toISOString();
      return { rows: [loan], rowCount: 1 };
    }

    if (upper.startsWith("INSERT INTO LOAN_REPAYMENTS")) {
      const [
        loanId,
        userId,
        amount,
        principalPortion,
        interestPortion,
        currency,
        occurredOn,
        note,
        linkedTxId,
        linkedTxType,
        isReversed,
        reversedRepId,
        reversedEntryType,
        fxRate,
        convertedAmt,
        fxSrc,
        fxCap,
      ] = params;
      const rep = {
        id: this.state.nextRepaymentId++,
        loan_id: loanId,
        user_id: userId,
        amount,
        principal_portion: principalPortion,
        interest_portion: interestPortion,
        currency,
        occurred_on: occurredOn,
        note,
        linked_transaction_id: linkedTxId,
        linked_tx_type: linkedTxType,
        is_reversed: Boolean(isReversed),
        reversed_repayment_id: reversedRepId ?? null,
        reversed_entry_type: reversedEntryType ?? null,
        fx_rate_to_ngn: fxRate ?? null,
        converted_amount_ngn: convertedAmt ?? null,
        fx_source: fxSrc ?? null,
        fx_captured_at: fxCap ?? null,
        created_at: new Date().toISOString(),
      };
      this.repayments.push(rep);
      return { rows: [rep], rowCount: 1 };
    }

    if (upper.startsWith("SELECT * FROM LOAN_REPAYMENTS WHERE LOAN_ID")) {
      const loanId = params[0];
      const filtered = this.repayments.filter((r) => Number(r.loan_id) === Number(loanId));
      return { rows: filtered, rowCount: filtered.length };
    }

    if (upper.startsWith("SELECT R.* FROM LOAN_REPAYMENTS R") || upper.startsWith("SELECT * FROM LOAN_REPAYMENTS")) {
      const repaymentId = params[0];
      const loanId = params[1];
      const userId = params[2];
      const found = this.repayments.find(
        (r) =>
          Number(r.id) === Number(repaymentId) &&
          Number(r.loan_id) === Number(loanId) &&
          Number(r.user_id) === Number(userId)
      );
      return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
    }

    if (upper.startsWith("UPDATE LOAN_REPAYMENTS SET")) {
      const repaymentId = params[0];
      const revId = params[1];
      const rep = this.repayments.find((r) => Number(r.id) === Number(repaymentId));
      if (rep) {
        rep.is_reversed = true;
        rep.reversed_repayment_id = revId;
      }
      return { rows: [], rowCount: 1 };
    }

    if (upper.startsWith("DELETE FROM TRANSACTIONS")) {
      const txId = params[0];
      this.transactions = this.transactions.filter((t) => Number(t.id) !== Number(txId));
      return { rows: [], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  }
}

class MockDbPool {
  private loans: any[] = [];
  private repayments: any[] = [];
  public transactions: any[] = [];
  private state = { nextLoanId: 1, nextRepaymentId: 1, nextTxId: 1 };

  async connect() {
    return new MockDbClient(this.loans, this.repayments, this.transactions, this.state);
  }
  async query(sql: string, params: any[] = []) {
    const client = new MockDbClient(this.loans, this.repayments, this.transactions, this.state);
    return client.query(sql, params);
  }
}

test("LoanService creates received and given loans correctly", async () => {
  const pool = new MockDbPool();
  const service = new LoanService(pool);

  const res1 = await service.createLoan(1, {
    loan_type: "received",
    counterparty_name: "Bank ABC",
    principal_amount: 500000,
    currency: "NGN",
    record_transaction: true,
  });

  assert.equal(res1.loan.loan_type, "received");
  assert.equal(res1.loan.principal_amount, 500000);
  assert.equal(res1.balance.outstanding_principal, 500000);

  const res2 = await service.createLoan(1, {
    loan_type: "given",
    counterparty_name: "John Doe",
    principal_amount: 100000,
    currency: "NGN",
    record_transaction: false,
  });

  assert.equal(res2.loan.loan_type, "given");
  assert.equal(res2.balance.outstanding_principal, 100000);
});

test("LoanService validates repayments and calculates outstanding balance", async () => {
  const pool = new MockDbPool();
  const service = new LoanService(pool);

  const created = await service.createLoan(1, {
    loan_type: "received",
    counterparty_name: "Friend",
    principal_amount: 200000,
    currency: "NGN",
  });

  // Partial repayment
  const rep1 = await service.createRepayment(created.loan.id, 1, {
    amount: 50000,
    principal_portion: 40000,
    interest_portion: 10000,
  });

  assert.equal(rep1.balance.outstanding_principal, 160000);
  assert.equal(rep1.balance.total_principal_repaid, 40000);
  assert.equal(rep1.balance.total_interest_paid, 10000);
  assert.equal(rep1.balance.is_fully_repaid, false);

  // Full repayment to settle
  const rep2 = await service.createRepayment(created.loan.id, 1, {
    amount: 170000,
    principal_portion: 160000,
    interest_portion: 10000,
  });

  assert.equal(rep2.balance.outstanding_principal, 0);
  assert.equal(rep2.balance.is_fully_repaid, true);
  assert.equal(rep2.loan.status, "settled");
});

test("LoanService handles repayment reversal correctly with append-only transaction preservation", async () => {
  const pool = new MockDbPool();
  const service = new LoanService(pool);

  const created = await service.createLoan(1, {
    loan_type: "given",
    counterparty_name: "Borrower",
    principal_amount: 150000,
    record_transaction: false,
  });

  const rep = await service.createRepayment(created.loan.id, 1, {
    amount: 50000,
    principal_portion: 50000,
    interest_portion: 0,
    record_transaction: true,
  });

  assert.equal(rep.balance.outstanding_principal, 100000);
  assert.equal(pool.transactions.length, 1);
  const originalTxId = pool.transactions[0].id;

  const reversed = await service.reverseRepayment(created.loan.id, rep.repayment.id, 1);
  assert.equal(reversed.balance.outstanding_principal, 150000);

  // Verify original transaction is preserved AND compensating transaction is created
  assert.equal(pool.transactions.length, 2);
  const originalTx = pool.transactions.find((t) => t.id === originalTxId);
  assert.ok(originalTx);
  const compensatingTx = pool.transactions.find((t) => t.id !== originalTxId);
  assert.ok(compensatingTx);
  assert.equal(compensatingTx.type, "expense"); // Loan repayment received was income, so reversal is expense
  assert.equal(reversed.reversal.linked_transaction_id, compensatingTx.id);
});
