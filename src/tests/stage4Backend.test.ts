import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import pool, {
  resetMockStoreForTesting,
  setMockQueryFailureHookForTesting,
} from "../config/db.config.js";
import {
  DbPoolClientLike,
  DbPoolLike,
  DbQueryResult,
  withDatabaseTransaction,
} from "../utils/dbTransaction.js";
import { calculateTotals } from "../utils/financial.js";
import {
  buildConfirmedFxSnapshot,
  computeRoundedNgnEquivalent,
} from "../utils/fxConversion.js";
import {
  calculateContributionBalanceWithReversals,
  calculateGoalProgressWithReversals,
  classifyTransactionIncomeSource,
  foldGoalContributionReversals,
  summarizeIncomeClassification,
} from "../utils/savingsGoals.js";
import {
  listGoalWithdrawalTransactionIdsByUser,
  listReversalTransactionIdsByUser,
} from "../models/savingsGoalRepository.js";
import { SavingsGoalService } from "../services/savingsGoalService.js";
import { UpcomingExpenseService } from "../services/upcomingExpenseService.js";
import {
  Stage4ConflictError,
  Stage4ServiceUnavailableError,
  Stage4UnprocessableError,
  Stage4ValidationError,
  mapDatabaseErrorToStage4Error,
} from "../utils/stage4Errors.js";
import { validateUpdateRecurringRulePayload } from "../utils/stage4Validation.js";
import {
  runStage4MockQuery,
  resetStage4MockStore,
} from "../db/stage4MockQuery.js";

/**
 * Deterministic Fake Transactional PostgreSQL Pool for backend unit & concurrency tests.
 * NOTE: This is an in-process TypeScript test double simulating PG BEGIN/COMMIT/ROLLBACK,
 * row-level FOR UPDATE mutex serialization, SQLSTATE error codes, and SQL capture.
 * It does NOT replace integration testing against a real PostgreSQL instance.
 */
interface FakePgState {
  transactions: any[];
  savingsGoals: any[];
  savingsGoalContributions: any[];
  recurringExpenseRules: any[];
  upcomingExpenses: any[];
  seq: {
    transactions: number;
    savingsGoals: number;
    savingsGoalContributions: number;
    recurringExpenseRules: number;
    upcomingExpenses: number;
  };
}

class FakeTransactionalPgPool implements DbPoolLike {
  private committedState: FakePgState = this.createEmptyState();
  private activeLockQueue: Promise<void> = Promise.resolve();
  private emittedQueries: string[] = [];
  private failPredicate: ((sql: string, params: unknown[]) => Error | null) | null =
    null;

  private createEmptyState(): FakePgState {
    return {
      transactions: [],
      savingsGoals: [],
      savingsGoalContributions: [],
      recurringExpenseRules: [],
      upcomingExpenses: [],
      seq: {
        transactions: 1,
        savingsGoals: 1,
        savingsGoalContributions: 1,
        recurringExpenseRules: 1,
        upcomingExpenses: 1,
      },
    };
  }

  reset(): void {
    this.committedState = this.createEmptyState();
    this.emittedQueries = [];
    this.failPredicate = null;
    resetStage4MockStore();
  }

  getEmittedQueries(): string[] {
    return [...this.emittedQueries];
  }

  getTransactionsSnapshot(): any[] {
    return structuredClone(this.committedState.transactions);
  }

  setQueryFailureHook(
    predicate: ((sql: string, params: unknown[]) => Error | null) | null
  ): void {
    this.failPredicate = predicate;
  }

  private cloneState(state: FakePgState): FakePgState {
    return structuredClone(state);
  }

  private executeAgainstState(
    state: FakePgState,
    sql: string,
    params: unknown[] = []
  ): DbQueryResult {
    const q = sql.replace(/\s+/g, " ").trim();
    const upper = q.toUpperCase();
    this.emittedQueries.push(q);

    if (this.failPredicate) {
      const injected = this.failPredicate(q, params);
      if (injected) throw injected;
    }

    // Enforce append-only trigger invariant on savings_goal_contributions in test emulator too
    if (
      (upper.startsWith("UPDATE SAVINGS_GOAL_CONTRIBUTIONS") ||
        upper.startsWith("DELETE FROM SAVINGS_GOAL_CONTRIBUTIONS"))
    ) {
      const err: any = new Error("savings_goal_contributions is append-only");
      err.code = "23001";
      throw err;
    }

    if (upper.startsWith("INSERT INTO TRANSACTIONS")) {
      const [user_id, type, amount, date, description, category] = params;
      const tx = {
        id: state.seq.transactions++,
        user_id: Number(user_id),
        type: String(type),
        amount: Number(amount),
        date: String(date),
        description: String(description ?? ""),
        category: String(category ?? "Uncategorized"),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      state.transactions.push(tx);
      return { rows: [{ ...tx }], rowCount: 1 };
    }

    // Delegate Stage 4 SQL against a temporary Stage4MockStore synchronized with `state`
    // by shadowing via simple per-table execution:
    return this.executeStage4StateQuery(state, q, upper, params);
  }

  private executeStage4StateQuery(
    state: FakePgState,
    _q: string,
    upper: string,
    params: unknown[]
  ): DbQueryResult {
    const nowIso = () => new Date().toISOString();
    const pgErr = (msg: string, code: string, constraint?: string) => {
      const e: any = new Error(msg);
      e.code = code;
      if (constraint) e.constraint = constraint;
      return e;
    };

    if (upper.startsWith("INSERT INTO SAVINGS_GOALS")) {
      const [
        user_id,
        name,
        category,
        notes,
        target_amount,
        currency,
        target_date,
        status,
      ] = params;
      const row = {
        id: state.seq.savingsGoals++,
        user_id: Number(user_id),
        name: String(name),
        category: String(category),
        notes: notes ?? null,
        target_amount: Number(target_amount),
        currency: String(currency),
        target_date: target_date ?? null,
        status: String(status),
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      state.savingsGoals.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (
      upper.includes("FROM SAVINGS_GOALS") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE ID = $1 AND USER_ID = $2")
    ) {
      const [goalId, userId] = params;
      const rows = state.savingsGoals
        .filter((g) => g.id === Number(goalId) && g.user_id === Number(userId))
        .map((g) => ({ ...g }));
      return { rows, rowCount: rows.length };
    }

    if (
      upper.includes("FROM SAVINGS_GOALS") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE USER_ID = $1")
    ) {
      const userId = Number(params[0]);
      const rows = state.savingsGoals
        .filter((g) => g.user_id === userId)
        .map((g) => ({ ...g }));
      return { rows, rowCount: rows.length };
    }

    if (upper.startsWith("UPDATE SAVINGS_GOALS SET")) {
      const goalId = Number(params[params.length - 2]);
      const userId = Number(params[params.length - 1]);
      const goal = state.savingsGoals.find(
        (g) => g.id === goalId && g.user_id === userId
      );
      if (!goal) return { rows: [], rowCount: 0 };
      let idx = 0;
      if (upper.includes("NAME = $")) goal.name = String(params[idx++]);
      if (upper.includes("CATEGORY = $")) goal.category = String(params[idx++]);
      if (upper.includes("NOTES = $")) goal.notes = params[idx++] ?? null;
      if (upper.includes("TARGET_AMOUNT = $")) goal.target_amount = Number(params[idx++]);
      if (upper.includes("CURRENCY = $")) goal.currency = String(params[idx++]);
      if (upper.includes("TARGET_DATE = $")) goal.target_date = params[idx++] ?? null;
      if (upper.includes("STATUS = $")) goal.status = String(params[idx++]);
      goal.updated_at = nowIso();
      return { rows: [{ ...goal }], rowCount: 1 };
    }

    if (upper.startsWith("DELETE FROM SAVINGS_GOALS")) {
      const goalId = Number(params[0]);
      const userId = Number(params[1]);
      if (
        state.savingsGoalContributions.some(
          (c) => c.goal_id === goalId && c.user_id === userId
        )
      ) {
        throw pgErr(
          "fk_goal_contrib_goal_owner_currency",
          "23503",
          "fk_goal_contrib_goal_owner_currency"
        );
      }
      const idx = state.savingsGoals.findIndex(
        (g) => g.id === goalId && g.user_id === userId
      );
      if (idx === -1) return { rows: [], rowCount: 0 };
      const [removed] = state.savingsGoals.splice(idx, 1);
      return { rows: [{ id: removed.id }], rowCount: 1 };
    }

    if (upper.startsWith("SELECT COUNT(*)::INT AS COUNT FROM SAVINGS_GOAL_CONTRIBUTIONS")) {
      const [goalId, userId] = params;
      const count = state.savingsGoalContributions.filter(
        (c) => c.goal_id === Number(goalId) && c.user_id === Number(userId)
      ).length;
      return { rows: [{ count }], rowCount: 1 };
    }

    if (
      upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE ID = $1 AND GOAL_ID = $2 AND USER_ID = $3")
    ) {
      const [id, goalId, userId] = params;
      const rows = state.savingsGoalContributions
        .filter(
          (c) =>
            c.id === Number(id) &&
            c.goal_id === Number(goalId) &&
            c.user_id === Number(userId)
        )
        .map((c) => ({ ...c }));
      return { rows, rowCount: rows.length };
    }

    if (
      upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE REVERSED_CONTRIBUTION_ID = $1")
    ) {
      const [targetId, goalId, userId] = params;
      const rows = state.savingsGoalContributions
        .filter(
          (c) =>
            c.reversed_contribution_id === Number(targetId) &&
            c.goal_id === Number(goalId) &&
            c.user_id === Number(userId)
        )
        .map((c) => ({ ...c }));
      return { rows: rows.slice(0, 1), rowCount: Math.min(1, rows.length) };
    }

    if (
      upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE GOAL_ID = $1 AND USER_ID = $2")
    ) {
      const [goalId, userId] = params;
      const rows = state.savingsGoalContributions
        .filter((c) => c.goal_id === Number(goalId) && c.user_id === Number(userId))
        .map((c) => ({ ...c }));
      return { rows, rowCount: rows.length };
    }

    if (
      upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE USER_ID = $1")
    ) {
      const userId = Number(params[0]);
      const rows = state.savingsGoalContributions
        .filter((c) => c.user_id === userId)
        .map((c) => ({ ...c }));
      return { rows, rowCount: rows.length };
    }

    if (upper.startsWith("INSERT INTO SAVINGS_GOAL_CONTRIBUTIONS")) {
      const hasRevTxCols = upper.includes("REVERSAL_TRANSACTION_ID");
      const goal_id = params[0];
      const user_id = params[1];
      const entry_type = params[2];
      const amount = params[3];
      const currency = params[4];
      const occurred_on = params[5];
      const note = params[6];
      const linked_transaction_id = params[7];
      const linked_tx_type = params[8];
      const reversed_contribution_id = params[9];
      const reversed_entry_type = params[10];
      const reversal_transaction_id = hasRevTxCols ? params[11] : null;
      const reversal_tx_type = hasRevTxCols ? params[12] : null;
      const fx_rate_to_ngn = hasRevTxCols ? params[13] : params[11];
      const converted_amount_ngn = hasRevTxCols ? params[14] : params[12];
      const fx_source = hasRevTxCols ? params[15] : params[13];
      const fx_captured_at = hasRevTxCols ? params[16] : params[14];

      if (
        reversed_contribution_id !== null &&
        reversed_contribution_id !== undefined &&
        state.savingsGoalContributions.some(
          (c) => c.reversed_contribution_id === Number(reversed_contribution_id)
        )
      ) {
        throw pgErr(
          "uq_goal_contributions_reversed_id",
          "23505",
          "uq_goal_contributions_reversed_id"
        );
      }
      const row = {
        id: state.seq.savingsGoalContributions++,
        goal_id: Number(goal_id),
        user_id: Number(user_id),
        entry_type: String(entry_type),
        amount: Number(amount),
        currency: String(currency),
        occurred_on: String(occurred_on),
        note: note ?? null,
        linked_transaction_id: linked_transaction_id ?? null,
        linked_tx_type: linked_tx_type ?? null,
        reversed_contribution_id: reversed_contribution_id ?? null,
        reversed_entry_type: reversed_entry_type ?? null,
        reversal_transaction_id: reversal_transaction_id ?? null,
        reversal_tx_type: reversal_tx_type ?? null,
        fx_rate_to_ngn: fx_rate_to_ngn ?? null,
        converted_amount_ngn: converted_amount_ngn ?? null,
        fx_source: fx_source ?? null,
        fx_captured_at: fx_captured_at ?? null,
        created_at: nowIso(),
      };
      state.savingsGoalContributions.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (upper.startsWith("INSERT INTO RECURRING_EXPENSE_RULES")) {
      const [
        user_id,
        title,
        category,
        amount,
        currency,
        frequency,
        interval_count,
        anchor_day,
        next_due_date,
        end_date,
        is_active,
        notes,
      ] = params;
      const row = {
        id: state.seq.recurringExpenseRules++,
        user_id: Number(user_id),
        title: String(title),
        category: String(category),
        amount: Number(amount),
        currency: String(currency),
        frequency: String(frequency),
        interval_count: Number(interval_count),
        anchor_day: anchor_day ?? null,
        next_due_date: String(next_due_date),
        end_date: end_date ?? null,
        is_active: Boolean(is_active),
        notes: notes ?? null,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      state.recurringExpenseRules.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (
      upper.includes("FROM RECURRING_EXPENSE_RULES") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE ID = $1 AND USER_ID = $2")
    ) {
      const [ruleId, userId] = params;
      const rows = state.recurringExpenseRules
        .filter((r) => r.id === Number(ruleId) && r.user_id === Number(userId))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }

    if (upper.startsWith("UPDATE RECURRING_EXPENSE_RULES SET")) {
      const ruleId = Number(params[params.length - 2]);
      const userId = Number(params[params.length - 1]);
      const rule = state.recurringExpenseRules.find(
        (r) => r.id === ruleId && r.user_id === userId
      );
      if (!rule) return { rows: [], rowCount: 0 };
      let idx = 0;
      if (upper.includes("TITLE = $")) rule.title = String(params[idx++]);
      if (upper.includes("CATEGORY = $")) rule.category = String(params[idx++]);
      if (upper.includes("AMOUNT = $")) rule.amount = Number(params[idx++]);
      if (upper.includes("CURRENCY = $")) rule.currency = String(params[idx++]);
      if (upper.includes("FREQUENCY = $")) rule.frequency = String(params[idx++]);
      if (upper.includes("INTERVAL_COUNT = $")) rule.interval_count = Number(params[idx++]);
      if (upper.includes("ANCHOR_DAY = $")) rule.anchor_day = params[idx++] ?? null;
      if (upper.includes("NEXT_DUE_DATE = $")) rule.next_due_date = String(params[idx++]);
      if (upper.includes("END_DATE = $")) rule.end_date = params[idx++] ?? null;
      if (upper.includes("IS_ACTIVE = $")) rule.is_active = Boolean(params[idx++]);
      if (upper.includes("NOTES = $")) rule.notes = params[idx++] ?? null;
      rule.updated_at = nowIso();
      return { rows: [{ ...rule }], rowCount: 1 };
    }

    if (upper.startsWith("INSERT INTO UPCOMING_EXPENSES")) {
      const [
        user_id,
        recurrence_rule_id,
        title,
        category,
        amount,
        currency,
        due_date,
        notes,
      ] = params;
      const ruleId = recurrence_rule_id !== null && recurrence_rule_id !== undefined
        ? Number(recurrence_rule_id)
        : null;
      const dueStr = String(due_date);
      if (ruleId !== null) {
        const dup = state.upcomingExpenses.find(
          (e) => e.recurrence_rule_id === ruleId && e.due_date === dueStr
        );
        if (dup) {
          if (upper.includes("ON CONFLICT")) return { rows: [], rowCount: 0 };
          throw pgErr(
            "uq_upcoming_expenses_rule_due_date",
            "23505",
            "uq_upcoming_expenses_rule_due_date"
          );
        }
      }
      const row = {
        id: state.seq.upcomingExpenses++,
        user_id: Number(user_id),
        recurrence_rule_id: ruleId,
        title: String(title),
        category: String(category),
        amount: Number(amount),
        currency: String(currency),
        due_date: dueStr,
        status: "pending",
        linked_transaction_id: null,
        linked_tx_type: null,
        paid_fx_rate_to_ngn: null,
        paid_amount_ngn: null,
        fx_source: null,
        fx_captured_at: null,
        paid_at: null,
        notes: notes ?? null,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      state.upcomingExpenses.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (
      upper.includes("FROM UPCOMING_EXPENSES") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE USER_ID = $1 AND RECURRENCE_RULE_ID = $2 AND DUE_DATE = $3")
    ) {
      const [userId, ruleId, dueDate] = params;
      const rows = state.upcomingExpenses
        .filter(
          (e) =>
            e.user_id === Number(userId) &&
            e.recurrence_rule_id === Number(ruleId) &&
            e.due_date === String(dueDate)
        )
        .map((e) => ({ ...e }));
      return { rows: rows.slice(0, 1), rowCount: Math.min(1, rows.length) };
    }

    if (
      upper.includes("FROM UPCOMING_EXPENSES") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE USER_ID = $1 AND RECURRENCE_RULE_ID = $2")
    ) {
      const [userId, ruleId] = params;
      const rows = state.upcomingExpenses
        .filter(
          (e) =>
            e.user_id === Number(userId) &&
            e.recurrence_rule_id === Number(ruleId)
        )
        .map((e) => ({ ...e }));
      return { rows, rowCount: rows.length };
    }

    if (
      upper.includes("FROM UPCOMING_EXPENSES") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE ID = $1 AND USER_ID = $2")
    ) {
      const [expenseId, userId] = params;
      const rows = state.upcomingExpenses
        .filter((e) => e.id === Number(expenseId) && e.user_id === Number(userId))
        .map((e) => ({ ...e }));
      return { rows, rowCount: rows.length };
    }

    if (
      upper.includes("FROM UPCOMING_EXPENSES") &&
      upper.startsWith("SELECT") &&
      upper.includes("WHERE USER_ID = $1")
    ) {
      const userId = Number(params[0]);
      const rows = state.upcomingExpenses
        .filter((e) => e.user_id === userId)
        .map((e) => ({ ...e }));
      return { rows, rowCount: rows.length };
    }

    if (upper.startsWith("UPDATE UPCOMING_EXPENSES SET STATUS = 'PAID'")) {
      const [
        linked_transaction_id,
        paid_fx_rate_to_ngn,
        paid_amount_ngn,
        fx_source,
        fx_captured_at,
        paid_at,
        expenseId,
        userId,
      ] = params;
      const item = state.upcomingExpenses.find(
        (e) =>
          e.id === Number(expenseId) &&
          e.user_id === Number(userId) &&
          e.status === "pending"
      );
      if (!item) return { rows: [], rowCount: 0 };
      item.status = "paid";
      item.linked_transaction_id = Number(linked_transaction_id);
      item.linked_tx_type = "expense";
      item.paid_fx_rate_to_ngn = Number(paid_fx_rate_to_ngn);
      item.paid_amount_ngn = Number(paid_amount_ngn);
      item.fx_source = String(fx_source);
      item.fx_captured_at = String(fx_captured_at);
      item.paid_at = String(paid_at);
      item.updated_at = nowIso();
      return { rows: [{ ...item }], rowCount: 1 };
    }

    if (
      upper.startsWith("UPDATE UPCOMING_EXPENSES SET STATUS = $1") &&
      upper.includes("AND STATUS = 'PENDING'")
    ) {
      const [nextStatus, expenseId, userId] = params;
      const item = state.upcomingExpenses.find(
        (e) =>
          e.id === Number(expenseId) &&
          e.user_id === Number(userId) &&
          e.status === "pending"
      );
      if (!item) return { rows: [], rowCount: 0 };
      item.status = String(nextStatus);
      item.linked_transaction_id = null;
      item.linked_tx_type = null;
      item.paid_fx_rate_to_ngn = null;
      item.paid_amount_ngn = null;
      item.fx_source = null;
      item.fx_captured_at = null;
      item.paid_at = null;
      item.updated_at = nowIso();
      return { rows: [{ ...item }], rowCount: 1 };
    }

    if (
      upper.startsWith("UPDATE UPCOMING_EXPENSES SET") &&
      upper.includes("AND STATUS = 'PENDING'")
    ) {
      const expenseId = Number(params[params.length - 2]);
      const userId = Number(params[params.length - 1]);
      const item = state.upcomingExpenses.find(
        (e) => e.id === expenseId && e.user_id === userId && e.status === "pending"
      );
      if (!item) return { rows: [], rowCount: 0 };
      let idx = 0;
      if (upper.includes("TITLE = $")) item.title = String(params[idx++]);
      if (upper.includes("CATEGORY = $")) item.category = String(params[idx++]);
      if (upper.includes("AMOUNT = $")) item.amount = Number(params[idx++]);
      if (upper.includes("CURRENCY = $")) item.currency = String(params[idx++]);
      if (upper.includes("DUE_DATE = $")) item.due_date = String(params[idx++]);
      if (upper.includes("NOTES = $")) item.notes = params[idx++] ?? null;
      item.updated_at = nowIso();
      return { rows: [{ ...item }], rowCount: 1 };
    }

    return runStage4MockQuery(_q, params as any[], {
      transactions: state.transactions,
      seq: state.seq,
    }) ?? { rows: [], rowCount: 0 };
  }

  async query(sql: string, params: unknown[] = []): Promise<DbQueryResult> {
    return this.executeAgainstState(this.committedState, sql, params);
  }

  async connect(): Promise<DbPoolClientLike> {
    // Acquire serialized transaction lock when BEGIN is called so concurrent FOR UPDATE
    // transactions wait cleanly and read fresh committedState!
    let inTx = false;
    let workingState: FakePgState | null = null;
    let releaseQueue: (() => void) | null = null;

    const acquireQueue = async () => {
      let prev = this.activeLockQueue;
      let resolveMine!: () => void;
      this.activeLockQueue = new Promise<void>((res) => {
        resolveMine = res;
      });
      await prev;
      releaseQueue = resolveMine;
    };

    const releaseIfHeld = () => {
      if (releaseQueue) {
        const fn = releaseQueue;
        releaseQueue = null;
        fn();
      }
    };

    return {
      query: async (sql: string, params: unknown[] = []) => {
        const upper = sql.replace(/\s+/g, " ").trim().toUpperCase();
        if (upper === "BEGIN") {
          await acquireQueue();
          inTx = true;
          workingState = this.cloneState(this.committedState);
          this.emittedQueries.push("BEGIN");
          return { rows: [], rowCount: 0 };
        }
        if (upper === "COMMIT") {
          if (inTx && workingState) {
            this.committedState = workingState;
            workingState = null;
            inTx = false;
          }
          this.emittedQueries.push("COMMIT");
          releaseIfHeld();
          return { rows: [], rowCount: 0 };
        }
        if (upper === "ROLLBACK") {
          workingState = null;
          inTx = false;
          this.emittedQueries.push("ROLLBACK");
          releaseIfHeld();
          return { rows: [], rowCount: 0 };
        }
        const targetState = inTx && workingState ? workingState : this.committedState;
        return this.executeAgainstState(targetState, sql, params);
      },
      release: () => {
        if (inTx) {
          workingState = null;
          inTx = false;
        }
        releaseIfHeld();
      },
    };
  }
}

describe("Stage 4 Backend Unit & Transactional Service Tests (Mocked/Fake PG)", () => {
  let fakePool: FakeTransactionalPgPool;
  let goalService: SavingsGoalService;
  let expenseService: UpcomingExpenseService;

  beforeEach(() => {
    fakePool = new FakeTransactionalPgPool();
    fakePool.reset();
    goalService = new SavingsGoalService(fakePool);
    expenseService = new UpcomingExpenseService(fakePool);
  });

  describe("FX conversion snapshot & precision integrity", () => {
    it("computes PostgreSQL-exact ROUND(amount * rate, 2) for NGN and foreign currencies", () => {
      const ngn = buildConfirmedFxSnapshot({
        amount: 25000.5,
        currency: "NGN",
      });
      assert.equal(ngn.fx_rate_to_ngn, 1);
      assert.equal(ngn.converted_amount_ngn, 25000.5);
      assert.equal(ngn.fx_source, "identity_ngn");

      // Exact half-up rounding matching PG NUMERIC
      assert.equal(computeRoundedNgnEquivalent(10.05, 1.005), 10.1);
      assert.equal(computeRoundedNgnEquivalent(100, 1650.125), 165012.5);

      const usd = buildConfirmedFxSnapshot({
        amount: 50,
        currency: "USD",
        confirm_fx_conversion: true,
        fx_rate_to_ngn: 1620.5,
        fx_source: "manual_user_confirmed",
      });
      assert.equal(usd.converted_amount_ngn, 81025);
      assert.equal(usd.fx_rate_to_ngn, 1620.5);
      assert.equal(usd.fx_source, "manual_user_confirmed");
    });

    it("rejects unconfirmed foreign FX, invalid rates, identity_ngn on USD, and zero-rounded amounts", () => {
      assert.throws(
        () =>
          buildConfirmedFxSnapshot({
            amount: 50,
            currency: "USD",
            fx_rate_to_ngn: 1600,
            fx_source: "manual",
          }),
        (err: unknown) =>
          err instanceof Stage4UnprocessableError &&
          err.errorCode === "fx_confirmation_required"
      );

      assert.throws(
        () =>
          buildConfirmedFxSnapshot({
            amount: 0.01,
            currency: "USD",
            confirm_fx_conversion: true,
            fx_rate_to_ngn: 0.001,
            fx_source: "manual",
          }),
        (err: unknown) =>
          err instanceof Stage4UnprocessableError &&
          err.errorCode === "zero_converted_amount"
      );

      assert.throws(() =>
        buildConfirmedFxSnapshot({
          amount: 50,
          currency: "EUR",
          confirm_fx_conversion: true,
          fx_rate_to_ngn: 1700,
          fx_source: "identity_ngn",
        })
      );
    });
  });

  describe("Reversal-aware ledger folding helpers", () => {
    it("folds valid reversals cleanly and rejects reversal anomalies", () => {
      const entries = [
        { id: 1, goal_id: 1, user_id: 10, entry_type: "deposit" as const, amount: 500, currency: "NGN" },
        { id: 2, goal_id: 1, user_id: 10, entry_type: "deposit" as const, amount: 200, currency: "NGN" },
        { id: 3, goal_id: 1, user_id: 10, entry_type: "withdrawal" as const, amount: 100, currency: "NGN" },
        {
          id: 4,
          goal_id: 1,
          user_id: 10,
          entry_type: "reversal" as const,
          amount: 200,
          currency: "NGN",
          reversed_contribution_id: 2,
          reversed_entry_type: "deposit" as const,
        },
      ];

      const balance = calculateContributionBalanceWithReversals(entries, 1);
      assert.equal(balance.available, true);
      assert.equal(balance.total_deposits, 500);
      assert.equal(balance.total_withdrawals, 100);
      assert.equal(balance.current_amount, 400);

      const progress = calculateGoalProgressWithReversals(
        { id: 1, target_amount: 1000, currency: "NGN", status: "active" },
        entries
      );
      assert.equal(progress.available, true);
      assert.equal(progress.progress_percentage, 40);

      // Duplicate reversal rejected
      const dupFold = foldGoalContributionReversals(
        [
          ...entries,
          {
            id: 5,
            goal_id: 1,
            user_id: 10,
            entry_type: "reversal" as const,
            amount: 200,
            currency: "NGN",
            reversed_contribution_id: 2,
            reversed_entry_type: "deposit" as const,
          },
        ],
        1
      );
      assert.equal(dupFold.valid, false);
    });
  });

  describe("PostgreSQL SQL locking, append-only immutability, concurrency & rollback", () => {
    it("emits SELECT ... FOR UPDATE, append-only inserts, and zero UPDATE/DELETE on savings_goal_contributions", async () => {
      const { goal } = await goalService.createGoal(10, {
        name: "Emergency Cushion",
        category: "Emergency Fund",
        target_amount: 100000,
        currency: "NGN",
        target_date: "2027-06-01",
        notes: null,
      });

      const dep = await goalService.addContribution(10, goal.id, {
        entry_type: "deposit",
        amount: 40000,
        occurred_on: "2026-11-10",
        note: "Initial deposit",
        record_transaction: false,
      });
      assert.equal(dep.transaction, null);
      assert.equal(dep.progress.current_amount, 40000);

      const rev = await goalService.reverseContribution(
        10,
        goal.id,
        dep.contribution.id,
        { note: "Entered by mistake", occurred_on: "2026-11-11" }
      );
      assert.equal(rev.reversal.entry_type, "reversal");
      assert.equal(rev.reversal.reversed_contribution_id, dep.contribution.id);
      assert.equal(rev.progress.current_amount, 0);

      const queries = fakePool.getEmittedQueries();
      assert.ok(
        queries.some((q) =>
          q.includes("FROM SAVINGS_GOALS WHERE ID = $1 AND USER_ID = $2 FOR UPDATE") ||
          q.toUpperCase().includes("FROM SAVINGS_GOALS WHERE ID = $1 AND USER_ID = $2 FOR UPDATE")
        )
      );
      assert.equal(
        queries.some(
          (q) =>
            q.toUpperCase().startsWith("UPDATE SAVINGS_GOAL_CONTRIBUTIONS") ||
            q.toUpperCase().startsWith("DELETE FROM SAVINGS_GOAL_CONTRIBUTIONS")
        ),
        false
      );
    });

    it("prevents concurrent double-settlement race via FOR UPDATE locking and emits exactly one transaction + one next occurrence", async () => {
      const { rule, initial_occurrence } = await expenseService.createRecurringRule(
        10,
        {
          title: "Internet Fiber",
          category: "Utilities",
          amount: 25000,
          currency: "NGN",
          frequency: "monthly",
          interval_count: 1,
          anchor_day: 31,
          next_due_date: "2026-01-31",
          end_date: "2026-06-30",
          notes: null,
          create_initial_occurrence: true,
        }
      );
      assert.ok(initial_occurrence);

      const [resA, resB] = await Promise.allSettled([
        expenseService.payUpcomingExpense(10, initial_occurrence!.id, {
          paid_at: "2026-01-31T10:00:00.000Z",
        }),
        expenseService.payUpcomingExpense(10, initial_occurrence!.id, {
          paid_at: "2026-01-31T10:00:01.000Z",
        }),
      ]);

      const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled");
      const rejected = [resA, resB].filter(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );

      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof Stage4ConflictError);
      assert.equal(rejected[0].reason.errorCode, "occurrence_already_settled");

      // Exactly 1 cash-flow transaction & 1 next occurrence (Feb 28 clamped from anchor 31)
      assert.equal(fakePool.getTransactionsSnapshot().length, 1);
      const detail = await expenseService.getRecurringRule(10, rule.id);
      assert.equal(detail.rule.next_due_date, "2026-02-28");
      assert.equal(detail.occurrences.length, 2);
      assert.deepEqual(
        detail.occurrences.map((o) => [o.due_date, o.status]),
        [
          ["2026-01-31", "paid"],
          ["2026-02-28", "pending"],
        ]
      );
    });

    it("rolls back linked cash-flow transaction cleanly when mid-transaction failure occurs during recurring settlement", async () => {
      const { rule, initial_occurrence } = await expenseService.createRecurringRule(
        10,
        {
          title: "Office Rent",
          category: "Housing",
          amount: 120000,
          currency: "NGN",
          frequency: "monthly",
          interval_count: 1,
          anchor_day: 15,
          next_due_date: "2026-03-15",
          end_date: null,
          notes: null,
          create_initial_occurrence: true,
        }
      );

      // Fail right after linked transaction insert when updating recurring_expense_rules
      fakePool.setQueryFailureHook((sql) => {
        if (sql.toUpperCase().startsWith("UPDATE RECURRING_EXPENSE_RULES")) {
          return new Error("Simulated DB connection drop mid-settlement");
        }
        return null;
      });

      await assert.rejects(() =>
        expenseService.payUpcomingExpense(10, initial_occurrence!.id, {
          paid_at: "2026-03-15T09:00:00.000Z",
        })
      );
      fakePool.setQueryFailureHook(null);

      // ROLLBACK must have undone the INSERT INTO TRANSACTIONS & UPDATE UPCOMING_EXPENSES!
      assert.equal(fakePool.getTransactionsSnapshot().length, 0);
      const occ = await expenseService.getUpcomingExpense(10, initial_occurrence!.id);
      assert.equal(occ.status, "pending");
      assert.equal(occ.linked_transaction_id, null);

      const ruleDetail = await expenseService.getRecurringRule(10, rule.id);
      assert.equal(ruleDetail.rule.next_due_date, "2026-03-15");
      assert.equal(ruleDetail.occurrences.length, 1);

      const queries = fakePool.getEmittedQueries();
      assert.ok(queries.includes("ROLLBACK"));
    });
  });

  describe("Audit Remediation Regression Suites (Decisions A-D, H1-H4, M2-M3, L2-L4)", () => {
    it("Decision A: linked deposit reversal emits compensating 'income' tx, linked withdrawal reversal emits 'savings' tx, unlinked emits none, and corrupted FX snapshot fails", async () => {
      const { goal } = await goalService.createGoal(10, {
        name: "USD Travel",
        category: "Travel",
        target_amount: 500,
        currency: "USD",
        target_date: null,
        notes: null,
      });

      // Baseline NGN income
      const poolClient = await fakePool.connect();
      await poolClient.query(
        "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [10, "income", 200000, "2026-11-01", "Salary", "Salary"]
      );
      poolClient.release();

      // 1. Linked USD deposit: 50 USD @ 1620 = 81,000 NGN -> creates 'savings' tx
      const dep = await goalService.addContribution(10, goal.id, {
        entry_type: "deposit",
        amount: 50,
        occurred_on: "2026-11-02",
        note: "USD transfer",
        record_transaction: true,
        confirm_fx_conversion: true,
        fx_rate_to_ngn: 1620,
        fx_source: "manual_user_confirmed",
      });
      assert.equal(dep.transaction?.type, "savings");
      assert.equal(dep.transaction?.amount, 81000);
      assert.equal(
        calculateTotals(fakePool.getTransactionsSnapshot()).balance,
        119000
      );

      // Reverse linked deposit -> compensating 'income' tx of 81,000 NGN restores Safe-to-Spend to 200,000
      const revDep = await goalService.reverseContribution(
        10,
        goal.id,
        dep.contribution.id,
        { note: "Mistaken transfer", occurred_on: "2026-11-03" }
      );
      assert.equal(revDep.reversal.linked_transaction_id, null);
      assert.equal(revDep.compensating_transaction?.type, "income");
      assert.equal(revDep.compensating_transaction?.amount, 81000);
      assert.equal(
        revDep.reversal.reversal_transaction_id,
        revDep.compensating_transaction?.id
      );
      assert.equal(revDep.reversal.reversal_tx_type, "income");
      assert.equal(revDep.progress.current_amount, 0);
      assert.equal(
        calculateTotals(fakePool.getTransactionsSnapshot()).balance,
        200000
      );

      // 2. Unlinked deposit -> reversal leaves Safe-to-Spend & transactions untouched
      const unlinked = await goalService.addContribution(10, goal.id, {
        entry_type: "deposit",
        amount: 100,
        occurred_on: "2026-11-04",
        note: null,
        record_transaction: false,
      });
      const txCountBeforeUnlinkedRev = fakePool.getTransactionsSnapshot().length;
      const revUnlinked = await goalService.reverseContribution(
        10,
        goal.id,
        unlinked.contribution.id,
        { note: null, occurred_on: "2026-11-05" }
      );
      assert.equal(revUnlinked.compensating_transaction, null);
      assert.equal(revUnlinked.reversal.reversal_transaction_id, null);
      assert.equal(
        fakePool.getTransactionsSnapshot().length,
        txCountBeforeUnlinkedRev
      );

      // 3. Linked withdrawal -> reversal emits compensating 'savings' tx
      await goalService.addContribution(10, goal.id, {
        entry_type: "deposit",
        amount: 100,
        occurred_on: "2026-11-06",
        note: null,
        record_transaction: false,
      });
      const linkedWithdraw = await goalService.addContribution(10, goal.id, {
        entry_type: "withdrawal",
        amount: 40,
        occurred_on: "2026-11-07",
        note: null,
        record_transaction: true,
        confirm_fx_conversion: true,
        fx_rate_to_ngn: 1600,
        fx_source: "manual_user_confirmed",
      });
      assert.equal(linkedWithdraw.transaction?.type, "income");
      assert.equal(linkedWithdraw.transaction?.amount, 64000);

      const revWithdraw = await goalService.reverseContribution(
        10,
        goal.id,
        linkedWithdraw.contribution.id,
        { note: "Undo withdrawal", occurred_on: "2026-11-08" }
      );
      assert.equal(revWithdraw.compensating_transaction?.type, "savings");
      assert.equal(revWithdraw.compensating_transaction?.amount, 64000);
      assert.equal(revWithdraw.reversal.reversal_tx_type, "savings");
    });

    it("Decision A: rejects reversal of linked contribution when historical FX snapshot is missing or corrupted", async () => {
      const { goal } = await goalService.createGoal(10, {
        name: "NGN Goal",
        category: "Savings",
        target_amount: 50000,
        currency: "NGN",
        target_date: null,
        notes: null,
      });

      // Inject a linked contribution with missing/corrupted FX snapshot via raw SQL on fakePool
      const client = await fakePool.connect();
      const txRes = await client.query(
        "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [10, "savings", 10000, "2026-11-01", "Seed", "Savings"]
      );
      const contribRes = await client.query(
        `INSERT INTO savings_goal_contributions (
           goal_id, user_id, entry_type, amount, currency, occurred_on, note,
           linked_transaction_id, linked_tx_type, reversed_contribution_id, reversed_entry_type,
           reversal_transaction_id, reversal_tx_type,
           fx_rate_to_ngn, converted_amount_ngn, fx_source, fx_captured_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
        [
          goal.id,
          10,
          "deposit",
          10000,
          "NGN",
          "2026-11-01",
          null,
          txRes.rows[0].id,
          "savings",
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
        ]
      );
      client.release();

      await assert.rejects(
        () =>
          goalService.reverseContribution(10, goal.id, contribRes.rows[0].id, {
            note: null,
            occurred_on: "2026-11-02",
          }),
        (err: unknown) =>
          err instanceof Stage4UnprocessableError &&
          err.errorCode === "invalid_reversal"
      );
      assert.equal(fakePool.getTransactionsSnapshot().length, 1);
    });

    it("Decision C: completed goals reject deposits and withdrawals with 422 goal_completed and allow reopening", async () => {
      const { goal } = await goalService.createGoal(10, {
        name: "Phone",
        category: "Gadgets",
        target_amount: 100000,
        currency: "NGN",
        target_date: null,
        notes: null,
      });

      const dep = await goalService.addContribution(10, goal.id, {
        entry_type: "deposit",
        amount: 100000,
        occurred_on: "2026-11-01",
        note: null,
        record_transaction: false,
      });

      await goalService.updateGoal(10, goal.id, { status: "completed" });

      await assert.rejects(
        () =>
          goalService.addContribution(10, goal.id, {
            entry_type: "deposit",
            amount: 5000,
            occurred_on: "2026-11-02",
            note: null,
            record_transaction: false,
          }),
        (err: unknown) =>
          err instanceof Stage4UnprocessableError &&
          err.errorCode === "goal_completed"
      );

      await assert.rejects(
        () =>
          goalService.addContribution(10, goal.id, {
            entry_type: "withdrawal",
            amount: 5000,
            occurred_on: "2026-11-02",
            note: null,
            record_transaction: false,
          }),
        (err: unknown) =>
          err instanceof Stage4UnprocessableError &&
          err.errorCode === "goal_completed"
      );

      // Reopening to active re-enables deposits & reversals
      await goalService.updateGoal(10, goal.id, { status: "active" });
      const rev = await goalService.reverseContribution(
        10,
        goal.id,
        dep.contribution.id,
        { note: null, occurred_on: "2026-11-03" }
      );
      assert.equal(rev.progress.current_amount, 0);
    });

    it("H2 & M2 & L3: handles out-of-order older settlements, pre-settled future dates, end_date edit guard, and resume horizon limits", async () => {
      // 1. Pause with pending Jan occurrence -> resume in May -> pay/skip older Jan occurrence without moving rule backwards or backfilling Feb-Apr!
      const { rule: r1, initial_occurrence: janOcc } =
        await expenseService.createRecurringRule(10, {
          title: "Gym",
          category: "Health",
          amount: 15000,
          currency: "NGN",
          frequency: "monthly",
          interval_count: 1,
          anchor_day: 10,
          next_due_date: "2026-01-10",
          end_date: "2026-12-10",
          notes: null,
          create_initial_occurrence: true,
        });
      await expenseService.pauseRecurringRule(10, r1.id);
      const resumedR1 = await expenseService.resumeRecurringRule(10, r1.id, {
        reference_date: "2026-05-01",
      });
      assert.equal(resumedR1.rule.next_due_date, "2026-05-10");

      const settledOldJan = await expenseService.payUpcomingExpense(
        10,
        janOcc!.id,
        { paid_at: "2026-05-02T10:00:00.000Z" }
      );
      assert.equal(settledOldJan.rule?.next_due_date, "2026-05-10");
      assert.equal(settledOldJan.rule?.is_active, true);
      assert.equal(settledOldJan.next_occurrence?.due_date, "2026-05-10");
      const r1Detail = await expenseService.getRecurringRule(10, r1.id);
      assert.deepEqual(
        r1Detail.occurrences.map((o) => [o.due_date, o.status]),
        [
          ["2026-01-10", "paid"],
          ["2026-05-10", "pending"],
        ]
      );

      // 2. Cancel current cycle, pause, resume on same day -> advances past cancelled cycle!
      const { rule: r2, initial_occurrence: r2Jan } =
        await expenseService.createRecurringRule(10, {
          title: "Cloud",
          category: "Utilities",
          amount: 10000,
          currency: "NGN",
          frequency: "monthly",
          interval_count: 1,
          anchor_day: 10,
          next_due_date: "2026-01-10",
          end_date: "2026-03-10",
          notes: null,
          create_initial_occurrence: true,
        });
      await expenseService.cancelUpcomingExpense(10, r2Jan!.id);
      await expenseService.pauseRecurringRule(10, r2.id);
      const resumedR2 = await expenseService.resumeRecurringRule(10, r2.id, {
        reference_date: "2026-01-05",
      });
      assert.equal(resumedR2.rule.next_due_date, "2026-02-10");
      assert.equal(resumedR2.occurrence?.due_date, "2026-02-10");

      // M2: Rejects moving recurring occurrence due_date past parent rule's end_date
      await assert.rejects(
        () =>
          expenseService.updateUpcomingExpense(10, resumedR2.occurrence!.id, {
            due_date: "2026-04-01",
          }),
        (err: unknown) => err instanceof Stage4ValidationError
      );

      // Explicit resume onto already-cancelled 2026-01-10 is rejected cleanly (409)
      await expenseService.pauseRecurringRule(10, r2.id);
      await assert.rejects(
        () =>
          expenseService.resumeRecurringRule(10, r2.id, {
            next_due_date: "2026-01-10",
          }),
        (err: unknown) =>
          err instanceof Stage4ConflictError &&
          err.errorCode === "duplicate_occurrence"
      );

      // H2-C: Forward settlement skips pre-settled future dates and deactivates if end_date reached
      await expenseService.resumeRecurringRule(10, r2.id, {
        next_due_date: "2026-02-10",
      });
      // Materialize & skip 2026-03-10 beforehand by creating/updating occurrence at 2026-03-10
      const febOcc = (await expenseService.getRecurringRule(10, r2.id)).occurrences.find(
        (o) => o.due_date === "2026-02-10" && o.status === "pending"
      )!;
      // Insert & cancel 2026-03-10 directly via pool
      const rawClient = await fakePool.connect();
      await rawClient.query(
        `INSERT INTO upcoming_expenses (
           user_id, recurrence_rule_id, title, category, amount, currency, due_date, status, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
         ON CONFLICT (recurrence_rule_id, due_date) WHERE recurrence_rule_id IS NOT NULL
         DO NOTHING RETURNING *`,
        [10, r2.id, "Cloud", "Utilities", 10000, "NGN", "2026-03-10", null]
      );
      const marRow = (
        await rawClient.query(
          "SELECT * FROM upcoming_expenses WHERE user_id = $1 AND recurrence_rule_id = $2 AND due_date = $3 LIMIT 1",
          [10, r2.id, "2026-03-10"]
        )
      ).rows[0];
      rawClient.release();
      await expenseService.cancelUpcomingExpense(10, marRow.id);

      // Now skip Feb -> 2026-03-10 is already cancelled and next step exceeds end_date ('2026-03-10') -> deactivates rule cleanly!
      const skipFebEnd = await expenseService.skipUpcomingExpense(10, febOcc.id);
      assert.equal(skipFebEnd.reached_end_date, true);
      assert.equal(skipFebEnd.rule?.is_active, false);
      assert.equal(skipFebEnd.next_occurrence, null);

      // L3: Exceeding 2000-step resume horizon throws 422 and keeps rule inactive
      const { rule: r3 } = await expenseService.createRecurringRule(10, {
        title: "Weekly Coffee",
        category: "Food",
        amount: 2000,
        currency: "NGN",
        frequency: "weekly",
        interval_count: 1,
        anchor_day: null,
        next_due_date: "1970-01-01",
        end_date: null,
        notes: null,
        create_initial_occurrence: false,
      });
      await expenseService.pauseRecurringRule(10, r3.id);
      await assert.rejects(
        () =>
          expenseService.resumeRecurringRule(10, r3.id, {
            reference_date: "2026-11-01",
          }),
        (err: unknown) =>
          err instanceof Stage4UnprocessableError &&
          err.errorCode === "inactive_rule"
      );
      const r3After = await expenseService.getRecurringRule(10, r3.id);
      assert.equal(r3After.rule.is_active, false);
    });

    it("H4 & L2: rejects 1e21/oversized numeric values without RangeError, rejects invalid is_active rule patches, and maps SQLSTATE 22003/22007/22008", () => {
      assert.throws(
        () => computeRoundedNgnEquivalent(1e21, 1),
        (err: unknown) => err instanceof Stage4ValidationError
      );
      assert.throws(
        () =>
          buildConfirmedFxSnapshot({
            amount: 999_999_999_999.99,
            currency: "USD",
            confirm_fx_conversion: true,
            fx_rate_to_ngn: 2,
            fx_source: "manual",
          }),
        (err: unknown) => err instanceof Stage4ValidationError
      );

      for (const code of ["22003", "22007", "22008"]) {
        const mapped = mapDatabaseErrorToStage4Error({ code });
        assert.ok(mapped instanceof Stage4ValidationError);
        assert.equal(mapped.statusCode, 400);
      }

      const invalidActiveEdit = validateUpdateRecurringRulePayload({
        is_active: false,
      });
      assert.equal(invalidActiveEdit.valid, false);
      assert.match(invalidActiveEdit.error ?? "", /pause|resume/i);
    });
  });

  describe("H1: Production Mock Pool (src/config/db.config.ts) Transaction Atomicity, Savepoints, Concurrency & Failure Injection", () => {
    let realMockGoalService: SavingsGoalService;
    let realMockExpenseService: UpcomingExpenseService;

    beforeEach(() => {
      resetMockStoreForTesting();
      setMockQueryFailureHookForTesting(null);
      realMockGoalService = new SavingsGoalService(pool);
      realMockExpenseService = new UpcomingExpenseService(pool);
    });

    afterEach(() => {
      setMockQueryFailureHookForTesting(null);
    });

    it("rolls back linked cash-flow transactions atomically on failure during contribution, reversal, and recurring payment", async () => {
      const { goal } = await realMockGoalService.createGoal(20, {
        name: "Car Fund",
        category: "Savings",
        target_amount: 1000000,
        currency: "NGN",
        target_date: null,
        notes: null,
      });

      // 1. Fail addContribution right after linked tx insert
      setMockQueryFailureHookForTesting((sql) =>
        sql.toUpperCase().startsWith("INSERT INTO SAVINGS_GOAL_CONTRIBUTIONS")
          ? new Error("Simulated contribution insert failure")
          : null
      );
      await assert.rejects(() =>
        realMockGoalService.addContribution(20, goal.id, {
          entry_type: "deposit",
          amount: 50000,
          occurred_on: "2026-11-01",
          note: null,
          record_transaction: true,
        })
      );
      setMockQueryFailureHookForTesting(null);

      assert.equal(
        (await pool.query("SELECT * FROM transactions WHERE user_id = $1", [20])).rows
          .length,
        0
      );
      assert.equal((await realMockGoalService.getGoal(20, goal.id)).contributions.length, 0);

      // 2. Successful linked deposit, then fail reverseContribution after compensating tx insert
      const okDep = await realMockGoalService.addContribution(20, goal.id, {
        entry_type: "deposit",
        amount: 50000,
        occurred_on: "2026-11-01",
        note: null,
        record_transaction: true,
      });
      setMockQueryFailureHookForTesting((sql) =>
        sql.toUpperCase().startsWith("INSERT INTO SAVINGS_GOAL_CONTRIBUTIONS")
          ? new Error("Simulated reversal insert failure")
          : null
      );
      await assert.rejects(() =>
        realMockGoalService.reverseContribution(20, goal.id, okDep.contribution.id, {
          note: "Undo",
          occurred_on: "2026-11-02",
        })
      );
      setMockQueryFailureHookForTesting(null);
      assert.equal(
        (await pool.query("SELECT * FROM transactions WHERE user_id = $1", [20])).rows
          .length,
        1
      );
      assert.equal((await realMockGoalService.getGoal(20, goal.id)).progress.current_amount, 50000);

      // 3. Fail recurring payUpcomingExpense during rule update -> rolls back tx and status
      const { initial_occurrence } = await realMockExpenseService.createRecurringRule(20, {
        title: "Power",
        category: "Utilities",
        amount: 12000,
        currency: "NGN",
        frequency: "monthly",
        interval_count: 1,
        anchor_day: 15,
        next_due_date: "2026-11-15",
        end_date: null,
        notes: null,
        create_initial_occurrence: true,
      });
      setMockQueryFailureHookForTesting((sql) =>
        sql.toUpperCase().startsWith("UPDATE RECURRING_EXPENSE_RULES")
          ? new Error("Simulated rule update failure")
          : null
      );
      await assert.rejects(() =>
        realMockExpenseService.payUpcomingExpense(20, initial_occurrence!.id, {
          paid_at: "2026-11-15T09:00:00.000Z",
        })
      );
      setMockQueryFailureHookForTesting(null);
      assert.equal(
        (await pool.query("SELECT * FROM transactions WHERE user_id = $1", [20])).rows
          .length,
        1
      );
      assert.equal(
        (await realMockExpenseService.getUpcomingExpense(20, initial_occurrence!.id)).status,
        "pending"
      );
    });

    it("serializes concurrent pool settlements, supports nested SAVEPOINT rollback, enforces 25P02 aborted tx, and auto-rollbacks on release()", async () => {
      const { rule, initial_occurrence } = await realMockExpenseService.createRecurringRule(
        21,
        {
          title: "Rent",
          category: "Housing",
          amount: 80000,
          currency: "NGN",
          frequency: "monthly",
          interval_count: 1,
          anchor_day: 20,
          next_due_date: "2026-11-20",
          end_date: null,
          notes: null,
          create_initial_occurrence: true,
        }
      );

      // Concurrent settlements through real `pool` serialize via txQueue
      const [rA, rB] = await Promise.allSettled([
        realMockExpenseService.payUpcomingExpense(21, initial_occurrence!.id, {
          paid_at: "2026-11-20T10:00:00.000Z",
        }),
        realMockExpenseService.payUpcomingExpense(21, initial_occurrence!.id, {
          paid_at: "2026-11-20T10:01:00.000Z",
        }),
      ]);
      assert.equal([rA, rB].filter((r) => r.status === "fulfilled").length, 1);
      assert.equal([rA, rB].filter((r) => r.status === "rejected").length, 1);
      assert.equal(
        (await pool.query("SELECT * FROM transactions WHERE user_id = $1", [21])).rows
          .length,
        1
      );
      assert.equal((await realMockExpenseService.getRecurringRule(21, rule.id)).occurrences.length, 2);

      // Nested withDatabaseTransaction uses SAVEPOINT so caught inner error preserves outer work
      await withDatabaseTransaction(pool, async (outerClient) => {
        await outerClient.query(
          "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
          [22, "income", 50000, "2026-11-01", "Outer Kept", "Salary"]
        );
        await assert.rejects(() =>
          withDatabaseTransaction(outerClient, async (innerClient) => {
            await innerClient.query(
              "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
              [22, "expense", 9999, "2026-11-02", "Inner Rolled Back", "Food"]
            );
            throw new Error("Boom inside savepoint");
          })
        );
      });
      const user22Txs = (
        await pool.query("SELECT * FROM transactions WHERE user_id = $1", [22])
      ).rows;
      assert.equal(user22Txs.length, 1);
      assert.equal(user22Txs[0].description, "Outer Kept");

      // Aborted tx (25P02), auto-rollback on release(), post-release error, and unmatched SQL error
      const rawClient = await pool.connect();
      await rawClient.query("BEGIN");
      await rawClient.query(
        "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [23, "income", 1000, "2026-11-01", "Uncommitted", "Salary"]
      );
      await assert.rejects(() =>
        rawClient.query("SELECT * FROM nonexistent_table_xyz")
      );
      await assert.rejects(
        () => rawClient.query("SELECT NOW()"),
        (err: any) => err?.code === "25P02"
      );
      rawClient.release(); // auto-rollbacks uncommitted tx
      await assert.rejects(() => rawClient.query("SELECT NOW()"), /released/i);
      assert.equal(
        (await pool.query("SELECT * FROM transactions WHERE user_id = $1", [23])).rows
          .length,
        0
      );
    });

    it("distinguishes earned_income, reversal_compensation, goal_withdrawal, and unclassified without defaulting unknown income to earned_income", async () => {
      const realMockGoalService = new SavingsGoalService(pool);

      const { goal } = await realMockGoalService.createGoal(25, {
        name: "Salary Buffer",
        category: "Salary",
        target_amount: 100000,
        currency: "NGN",
        target_date: null,
        notes: null,
      });

      // Ordinary earned income
      await pool.query(
        "INSERT INTO transactions (user_id, type, amount, date, description, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [25, "income", 200000, "2026-11-01", "Monthly Salary", "Salary"]
      );

      // Linked deposit + reversal compensation (restores Safe-to-Spend via income)
      const dep = await realMockGoalService.addContribution(25, goal.id, {
        entry_type: "deposit",
        amount: 45000,
        occurred_on: "2026-11-02",
        note: "Buffer deposit",
        record_transaction: true,
        confirm_fx_conversion: false,
      });
      const rev = await realMockGoalService.reverseContribution(
        25,
        goal.id,
        dep.contribution.id,
        {
          occurred_on: "2026-11-03",
          note: "Returned funds",
        }
      );

      // Second linked deposit + linked withdrawal (withdrawal creates income tx that must be goal_withdrawal)
      await realMockGoalService.addContribution(25, goal.id, {
        entry_type: "deposit",
        amount: 30000,
        occurred_on: "2026-11-04",
        note: "Second deposit",
        record_transaction: true,
        confirm_fx_conversion: false,
      });
      const wd = await realMockGoalService.addContribution(25, goal.id, {
        entry_type: "withdrawal",
        amount: 10000,
        occurred_on: "2026-11-05",
        note: "Goal withdrawal",
        record_transaction: true,
        confirm_fx_conversion: false,
      });

      assert.equal(rev.compensating_transaction?.type, "income");
      assert.equal(rev.compensating_transaction?.is_reversal_compensation, true);
      assert.equal(rev.compensating_transaction?.income_classification, "reversal_compensation");
      assert.equal(wd.transaction?.type, "income");
      assert.equal(wd.transaction?.is_goal_withdrawal, true);
      assert.equal(wd.transaction?.income_classification, "goal_withdrawal");

      const reversalTxIds = await listReversalTransactionIdsByUser(pool, 25);
      const withdrawalTxIds = await listGoalWithdrawalTransactionIdsByUser(pool, 25);
      assert.deepEqual(reversalTxIds, [rev.compensating_transaction!.id]);
      assert.deepEqual(withdrawalTxIds, [wd.transaction!.id]);

      const txs = (
        await pool.query("SELECT * FROM transactions WHERE user_id = $1", [25])
      ).rows;
      const ordinaryTx = txs.find((t: any) => t.description === "Monthly Salary");
      assert.ok(ordinaryTx);

      // 1. Reversal compensation with explicit metadata
      assert.equal(
        classifyTransactionIncomeSource({
          id: "900",
          type: "income",
          is_reversal_compensation: true,
        }),
        "reversal_compensation"
      );
      assert.equal(
        classifyTransactionIncomeSource({
          id: "901",
          type: "income",
          income_classification: "reversal_compensation",
        }),
        "reversal_compensation"
      );

      // 2. Reversal compensation identified through reversal ID set
      assert.equal(
        classifyTransactionIncomeSource(
          { id: String(rev.compensating_transaction!.id), type: "income" },
          { reversalTransactionIds: reversalTxIds }
        ),
        "reversal_compensation"
      );

      // 3. Missing reversal ID set / missing or incomplete classification metadata -> unclassified
      assert.equal(classifyTransactionIncomeSource(ordinaryTx), "unclassified");
      assert.equal(classifyTransactionIncomeSource(ordinaryTx, reversalTxIds), "unclassified");
      assert.equal(
        classifyTransactionIncomeSource({
          id: "10",
          type: "income",
          is_reversal_compensation: null,
          is_goal_withdrawal: null,
        }),
        "unclassified"
      );

      // 4. Missing or invalid transaction ID -> unclassified (even with complete ID sets)
      assert.equal(
        classifyTransactionIncomeSource(
          { type: "income" },
          { reversalTransactionIds: reversalTxIds, goalWithdrawalTransactionIds: withdrawalTxIds }
        ),
        "unclassified"
      );
      for (const badId of ["", "abc", "0", "-5", "1.5", "01", "1e2", "2147483648"]) {
        assert.equal(
          classifyTransactionIncomeSource(
            { id: badId, type: "income" },
            { reversalTransactionIds: reversalTxIds, goalWithdrawalTransactionIds: withdrawalTxIds }
          ),
          "unclassified"
        );
      }

      // 5. Linked savings-goal withdrawal -> goal_withdrawal (via explicit metadata or ID set)
      assert.equal(
        classifyTransactionIncomeSource(
          { id: String(wd.transaction!.id), type: "income" },
          { reversalTransactionIds: reversalTxIds, goalWithdrawalTransactionIds: withdrawalTxIds }
        ),
        "goal_withdrawal"
      );
      assert.equal(
        classifyTransactionIncomeSource({
          id: String(wd.transaction!.id),
          type: "income",
          is_goal_withdrawal: true,
        }),
        "goal_withdrawal"
      );

      // 6. Normal earned income with sufficient metadata
      assert.equal(
        classifyTransactionIncomeSource(ordinaryTx, {
          reversalTransactionIds: reversalTxIds,
          goalWithdrawalTransactionIds: withdrawalTxIds,
        }),
        "earned_income"
      );
      assert.equal(
        classifyTransactionIncomeSource({
          id: String(ordinaryTx.id),
          type: "income",
          is_reversal_compensation: false,
          is_goal_withdrawal: false,
        }),
        "earned_income"
      );

      // Non-income transactions return null
      assert.equal(
        classifyTransactionIncomeSource({ id: "99", type: "savings" }, reversalTxIds, withdrawalTxIds),
        null
      );

      // 7. Mixed income summary reconciliation (including unclassified row & minor-unit precision)
      const mixedSummary = summarizeIncomeClassification(
        [
          ...txs,
          { id: "bad-id", type: "income", amount: 5000.55 },
        ],
        {
          reversalTransactionIds: reversalTxIds,
          goalWithdrawalTransactionIds: withdrawalTxIds,
        }
      );
      assert.deepEqual(mixedSummary, {
        ordinary_earned_income: 200000,
        reversal_compensation_income: 45000,
        goal_withdrawal_income: 10000,
        unclassified_income: 5000.55,
        total_income_cashflow: 260000.55,
        earned_income_count: 1,
        reversal_compensation_count: 1,
        goal_withdrawal_count: 1,
        unclassified_income_count: 1,
      });

      // Omitted metadata in summarizeIncomeClassification puts unidentified income in unclassified_income, never ordinary_earned_income
      const fallbackSummary = summarizeIncomeClassification(txs);
      assert.equal(fallbackSummary.ordinary_earned_income, 0);
      assert.equal(fallbackSummary.unclassified_income, 255000);
      assert.equal(fallbackSummary.total_income_cashflow, 255000);
      assert.equal(fallbackSummary.unclassified_income_count, 3);

      // Safe-to-Spend math stays exact (200,000 - 45,000 + 45,000 - 30,000 + 10,000 = 180,000)
      assert.equal(calculateTotals(txs).balance, 180000);
    });

    it("maps PostgreSQL 42P01 and 42703 SQLSTATE errors to 503 Stage4ServiceUnavailableError across all Stage 4 read methods", async () => {
      for (const code of ["42P01", "42703"] as const) {
        const schemaBrokenPool: DbPoolLike = {
          query: async () => {
            const err: any = new Error(`Simulated schema error ${code}`);
            err.code = code;
            throw err;
          },
          connect: async () => ({
            query: async (sql: string) => {
              const upper = sql.trim().toUpperCase();
              if (upper === "BEGIN" || upper === "ROLLBACK") {
                return { rows: [], rowCount: 0 };
              }
              const err: any = new Error(`Simulated schema error ${code}`);
              err.code = code;
              throw err;
            },
            release: () => {},
          }),
        };

        const goalSvc = new SavingsGoalService(schemaBrokenPool);
        const upcomingSvc = new UpcomingExpenseService(schemaBrokenPool);

        const is503 = (err: any) =>
          err instanceof Stage4ServiceUnavailableError &&
          err.statusCode === 503 &&
          err.errorCode === "stage4_schema_not_ready";

        await assert.rejects(() => goalSvc.listGoals(1), is503);
        await assert.rejects(() => goalSvc.getGoal(1, 1), is503);
        await assert.rejects(() => goalSvc.getGoalsSummary(1), is503);
        await assert.rejects(() => upcomingSvc.listUpcomingExpenses(1), is503);
        await assert.rejects(() => upcomingSvc.getUpcomingExpense(1, 1), is503);
        await assert.rejects(
          () => upcomingSvc.getMonthlyCommitments(1, { monthKey: "2026-11" }),
          is503
        );
        await assert.rejects(() => upcomingSvc.listRecurringRules(1), is503);
        await assert.rejects(() => upcomingSvc.getRecurringRule(1, 1), is503);
      }

      const missingTableErr = mapDatabaseErrorToStage4Error({ code: "42P01" });
      assert.ok(missingTableErr instanceof Stage4ServiceUnavailableError);
      assert.equal(missingTableErr?.statusCode, 503);
      assert.equal(missingTableErr?.errorCode, "stage4_schema_not_ready");

      const missingColumnErr = mapDatabaseErrorToStage4Error({ code: "42703" });
      assert.ok(missingColumnErr instanceof Stage4ServiceUnavailableError);
      assert.equal(missingColumnErr?.statusCode, 503);
    });
  });
});
