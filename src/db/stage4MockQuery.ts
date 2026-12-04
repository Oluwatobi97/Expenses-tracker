/**
 * In-memory mock SQL executor for Stage 4 tables (when DATABASE_URL is unset).
 * NOTE: This JS mock emulates SQL behavior and constraints for local/mock testing only.
 * Snapshot isolation and async mutex serialization inside db.config.ts emulate
 * single-transaction rollback and serialized execution, NOT full PostgreSQL MVCC or
 * row-level FOR UPDATE concurrency semantics. Use a real PostgreSQL instance for full DB verification.
 */

import {
  MAX_FX_RATE_18_8,
  MAX_NUMERIC_14_2,
  MAX_PG_INT4,
} from "../utils/fxConversion.js";

export interface MockTransactionRef {
  id: number;
  user_id: number;
  type: string;
  category: string;
  amount: number;
  date: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface MockStage4Store {
  savingsGoals: any[];
  savingsGoalContributions: any[];
  recurringExpenseRules: any[];
  upcomingExpenses: any[];
  seq: {
    savingsGoals: number;
    savingsGoalContributions: number;
    recurringExpenseRules: number;
    upcomingExpenses: number;
  };
}

export function createEmptyStage4MockStore(): MockStage4Store {
  return {
    savingsGoals: [],
    savingsGoalContributions: [],
    recurringExpenseRules: [],
    upcomingExpenses: [],
    seq: {
      savingsGoals: 1,
      savingsGoalContributions: 1,
      recurringExpenseRules: 1,
      upcomingExpenses: 1,
    },
  };
}

const defaultStage4MockStore: MockStage4Store = createEmptyStage4MockStore();
let mockMetadataProbeOverride: {
  sgc_tbl?: string | null;
  has_reversal_tx_col?: boolean;
  has_linked_tx_col?: boolean;
} | null = null;

export function setStage4MetadataProbeForTesting(
  override: {
    sgc_tbl?: string | null;
    has_reversal_tx_col?: boolean;
    has_linked_tx_col?: boolean;
  } | null
): void {
  mockMetadataProbeOverride = override;
}

export function resetStage4MockStore(
  target: MockStage4Store = defaultStage4MockStore
): void {
  const empty = createEmptyStage4MockStore();
  target.savingsGoals = empty.savingsGoals;
  target.savingsGoalContributions = empty.savingsGoalContributions;
  target.recurringExpenseRules = empty.recurringExpenseRules;
  target.upcomingExpenses = empty.upcomingExpenses;
  target.seq = empty.seq;
  mockMetadataProbeOverride = null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function pgError(message: string, code: string, constraint?: string): Error {
  const err: any = new Error(message);
  err.code = code;
  if (constraint) err.constraint = constraint;
  return err;
}

function assertNumeric14_2Positive(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw pgError(`${label} is invalid`, "22P02");
  }
  if (num > MAX_NUMERIC_14_2) {
    throw pgError(`${label} exceeds NUMERIC(14,2) range`, "22003");
  }
  if (num <= 0) {
    throw pgError(`${label} must be > 0`, "23514");
  }
  return num;
}

function assertFxRate18_8Positive(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw pgError(`${label} is invalid`, "22P02");
  }
  if (num > MAX_FX_RATE_18_8) {
    throw pgError(`${label} exceeds NUMERIC(18,8) range`, "22003");
  }
  if (num <= 0) {
    throw pgError(`${label} must be > 0`, "23514");
  }
  return num;
}

function assertInt4Positive(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num)) {
    throw pgError(`${label} must be an integer`, "22P02");
  }
  if (num > MAX_PG_INT4) {
    throw pgError(`${label} exceeds INT4 range`, "22003");
  }
  if (num < 1) {
    throw pgError(`${label} must be >= 1`, "23514");
  }
  return num;
}

export function isTransactionReferencedByStage4Mock(
  txId: number,
  stage4State: MockStage4Store
): { source: "savings_goal_contribution" | "upcoming_expense"; id: number } | null {
  const contrib = stage4State.savingsGoalContributions.find(
    (c) => c.linked_transaction_id === txId || c.reversal_transaction_id === txId
  );
  if (contrib) {
    return { source: "savings_goal_contribution", id: Number(contrib.id) };
  }
  const upcoming = stage4State.upcomingExpenses.find(
    (e) => e.linked_transaction_id === txId
  );
  if (upcoming) {
    return { source: "upcoming_expense", id: Number(upcoming.id) };
  }
  return null;
}

export function runStage4MockQuery(
  q: string,
  params: any[],
  sharedStore: {
    transactions: MockTransactionRef[];
    seq: { transactions: number };
  },
  stage4State: MockStage4Store = defaultStage4MockStore
): { rows: any[]; rowCount: number } | null {
  const upper = q.toUpperCase();

  // Append-only immutability enforcement matching trg_goal_contrib_immutable
  if (
    upper.startsWith("UPDATE SAVINGS_GOAL_CONTRIBUTIONS") ||
    upper.startsWith("DELETE FROM SAVINGS_GOAL_CONTRIBUTIONS")
  ) {
    throw pgError(
      "savings_goal_contributions is append-only; record a reversal entry instead.",
      "23001"
    );
  }

  // Stage 4 table existence & transaction link inspection queries (used by Stage 1-3 guards)
  if (
    upper.includes("TO_REGCLASS('PUBLIC.SAVINGS_GOAL_CONTRIBUTIONS')") &&
    (upper.includes("HAS_REVERSAL_TX_COL") || upper.includes("HAS_LINKED_TX_COL"))
  ) {
    return {
      rows: [
        {
          sgc_tbl:
            mockMetadataProbeOverride &&
            "sgc_tbl" in mockMetadataProbeOverride
              ? mockMetadataProbeOverride.sgc_tbl
              : "savings_goal_contributions",
          has_reversal_tx_col:
            mockMetadataProbeOverride?.has_reversal_tx_col ?? true,
          has_linked_tx_col:
            mockMetadataProbeOverride?.has_linked_tx_col ?? true,
        },
      ],
      rowCount: 1,
    };
  }

  if (
    upper.includes("TO_REGCLASS('PUBLIC.SAVINGS_GOAL_CONTRIBUTIONS')") &&
    upper.includes("TO_REGCLASS('PUBLIC.UPCOMING_EXPENSES')")
  ) {
    return {
      rows: [
        {
          sgc_tbl: "savings_goal_contributions",
          ue_tbl: "upcoming_expenses",
        },
      ],
      rowCount: 1,
    };
  }

  if (
    upper.includes("FROM TRANSACTIONS T") &&
    upper.includes("LEFT JOIN SAVINGS_GOAL_CONTRIBUTIONS") &&
    upper.includes("WHERE T.USER_ID = $1")
  ) {
    const userId = Number(params[0]);
    const rows = sharedStore.transactions
      .filter((t) => t.user_id === userId)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .map((t) => {
        const reversalRow = stage4State.savingsGoalContributions.find(
          (c) =>
            c.user_id === t.user_id &&
            c.entry_type === "reversal" &&
            c.reversal_transaction_id === t.id
        );
        const withdrawalRow = stage4State.savingsGoalContributions.find(
          (c) =>
            c.user_id === t.user_id &&
            c.entry_type === "withdrawal" &&
            c.linked_transaction_id === t.id
        );
        return {
          ...t,
          category: t.category || "Uncategorized",
          reversal_contribution_id: reversalRow ? Number(reversalRow.id) : null,
          reversed_goal_id: reversalRow ? Number(reversalRow.goal_id) : null,
          is_reversal_compensation: Boolean(reversalRow),
          withdrawal_contribution_id: withdrawalRow
            ? Number(withdrawalRow.id)
            : null,
          withdrawal_goal_id: withdrawalRow ? Number(withdrawalRow.goal_id) : null,
          is_goal_withdrawal: Boolean(withdrawalRow),
        };
      });
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
    upper.includes("LINKED_TRANSACTION_ID = ANY($1") &&
    upper.includes("REVERSAL_TRANSACTION_ID = ANY($1")
  ) {
    const ids = Array.isArray(params[0]) ? params[0].map((v) => Number(v)) : [];
    const idSet = new Set(ids);
    const match = stage4State.savingsGoalContributions.find(
      (c) =>
        (c.linked_transaction_id !== null && idSet.has(Number(c.linked_transaction_id))) ||
        (c.reversal_transaction_id !== null && idSet.has(Number(c.reversal_transaction_id)))
    );
    return match ? { rows: [{ id: match.id }], rowCount: 1 } : { rows: [], rowCount: 0 };
  }

  if (
    upper.includes("FROM UPCOMING_EXPENSES") &&
    upper.includes("LINKED_TRANSACTION_ID = ANY($1")
  ) {
    const ids = Array.isArray(params[0]) ? params[0].map((v) => Number(v)) : [];
    const idSet = new Set(ids);
    const match = stage4State.upcomingExpenses.find(
      (e) => e.linked_transaction_id !== null && idSet.has(Number(e.linked_transaction_id))
    );
    return match ? { rows: [{ id: match.id }], rowCount: 1 } : { rows: [], rowCount: 0 };
  }

  // ============================================================================
  // SAVINGS GOALS
  // ============================================================================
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
    const numTarget = assertNumeric14_2Positive(target_amount, "target_amount");
    const created = {
      id: stage4State.seq.savingsGoals++,
      user_id: Number(user_id),
      name: String(name),
      category: String(category),
      notes: notes !== null && notes !== undefined ? String(notes) : null,
      target_amount: numTarget,
      currency: String(currency),
      target_date:
        target_date !== null && target_date !== undefined
          ? String(target_date)
          : null,
      status: String(status),
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    stage4State.savingsGoals.push(created);
    return { rows: [{ ...created }], rowCount: 1 };
  }

  if (
    upper.includes("FROM SAVINGS_GOALS") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE ID = $1 AND USER_ID = $2")
  ) {
    const goalId = Number(params[0]);
    const userId = Number(params[1]);
    const rows = stage4State.savingsGoals
      .filter((g) => g.id === goalId && g.user_id === userId)
      .map((g) => ({ ...g }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM SAVINGS_GOALS") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE USER_ID = $1")
  ) {
    const userId = Number(params[0]);
    let rows = stage4State.savingsGoals.filter((g) => g.user_id === userId);
    if (upper.includes("STATUS = $2")) {
      const status = String(params[1]);
      rows = rows.filter((g) => g.status === status);
    } else if (upper.includes("STATUS <> 'ARCHIVED'")) {
      rows = rows.filter((g) => g.status !== "archived");
    }
    rows = [...rows]
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime() ||
          b.id - a.id
      )
      .map((g) => ({ ...g }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("UPDATE SAVINGS_GOALS SET")) {
    const goalId = Number(params[params.length - 2]);
    const userId = Number(params[params.length - 1]);
    const goal = stage4State.savingsGoals.find(
      (g) => g.id === goalId && g.user_id === userId
    );
    if (!goal) {
      return { rows: [], rowCount: 0 };
    }
    let idx = 0;
    const nextName = upper.includes("NAME = $") ? String(params[idx++]) : goal.name;
    const nextCategory = upper.includes("CATEGORY = $")
      ? String(params[idx++])
      : goal.category;
    let nextNotes = goal.notes;
    if (upper.includes("NOTES = $")) {
      const n = params[idx++];
      nextNotes = n !== null && n !== undefined ? String(n) : null;
    }
    const nextTarget = upper.includes("TARGET_AMOUNT = $")
      ? assertNumeric14_2Positive(params[idx++], "target_amount")
      : goal.target_amount;
    let nextCurr = goal.currency;
    if (upper.includes("CURRENCY = $")) {
      nextCurr = String(params[idx++]);
      if (
        nextCurr !== goal.currency &&
        stage4State.savingsGoalContributions.some(
          (c) => c.goal_id === goalId && c.user_id === userId
        )
      ) {
        throw pgError(
          "fk_goal_contrib_goal_owner_currency",
          "23503",
          "fk_goal_contrib_goal_owner_currency"
        );
      }
    }
    let nextTargetDate = goal.target_date;
    if (upper.includes("TARGET_DATE = $")) {
      const d = params[idx++];
      nextTargetDate = d !== null && d !== undefined ? String(d) : null;
    }
    const nextStatus = upper.includes("STATUS = $")
      ? String(params[idx++])
      : goal.status;

    goal.name = nextName;
    goal.category = nextCategory;
    goal.notes = nextNotes;
    goal.target_amount = nextTarget;
    goal.currency = nextCurr;
    goal.target_date = nextTargetDate;
    goal.status = nextStatus;
    goal.updated_at = nowIso();
    return { rows: [{ ...goal }], rowCount: 1 };
  }

  if (upper.startsWith("DELETE FROM SAVINGS_GOALS WHERE ID = $1 AND USER_ID = $2")) {
    const goalId = Number(params[0]);
    const userId = Number(params[1]);
    const idx = stage4State.savingsGoals.findIndex(
      (g) => g.id === goalId && g.user_id === userId
    );
    if (idx === -1) return { rows: [], rowCount: 0 };
    if (
      stage4State.savingsGoalContributions.some(
        (c) => c.goal_id === goalId && c.user_id === userId
      )
    ) {
      throw pgError(
        "fk_goal_contrib_goal_owner_currency",
        "23503",
        "fk_goal_contrib_goal_owner_currency"
      );
    }
    const [removed] = stage4State.savingsGoals.splice(idx, 1);
    return { rows: [{ id: removed.id }], rowCount: 1 };
  }

  // ============================================================================
  // SAVINGS GOAL CONTRIBUTIONS
  // ============================================================================
  if (upper.startsWith("SELECT COUNT(*)::INT AS COUNT FROM SAVINGS_GOAL_CONTRIBUTIONS")) {
    const goalId = Number(params[0]);
    const userId = Number(params[1]);
    const count = stage4State.savingsGoalContributions.filter(
      (c) => c.goal_id === goalId && c.user_id === userId
    ).length;
    return { rows: [{ count }], rowCount: 1 };
  }

  if (
    upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE ID = $1 AND GOAL_ID = $2 AND USER_ID = $3")
  ) {
    const id = Number(params[0]);
    const goalId = Number(params[1]);
    const userId = Number(params[2]);
    const rows = stage4State.savingsGoalContributions
      .filter((c) => c.id === id && c.goal_id === goalId && c.user_id === userId)
      .map((c) => ({ ...c }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE REVERSED_CONTRIBUTION_ID = $1 AND GOAL_ID = $2 AND USER_ID = $3")
  ) {
    const targetId = Number(params[0]);
    const goalId = Number(params[1]);
    const userId = Number(params[2]);
    const rows = stage4State.savingsGoalContributions
      .filter(
        (c) =>
          c.reversed_contribution_id === targetId &&
          c.goal_id === goalId &&
          c.user_id === userId
      )
      .map((c) => ({ ...c }));
    return { rows: rows.slice(0, 1), rowCount: Math.min(1, rows.length) };
  }

  if (
    upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE GOAL_ID = $1 AND USER_ID = $2")
  ) {
    const goalId = Number(params[0]);
    const userId = Number(params[1]);
    const rows = stage4State.savingsGoalContributions
      .filter((c) => c.goal_id === goalId && c.user_id === userId)
      .sort((a, b) => a.occurred_on.localeCompare(b.occurred_on) || a.id - b.id)
      .map((c) => ({ ...c }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.startsWith("SELECT REVERSAL_TRANSACTION_ID FROM SAVINGS_GOAL_CONTRIBUTIONS")
  ) {
    const userId = Number(params[0]);
    const rows = stage4State.savingsGoalContributions
      .filter(
        (c) =>
          c.user_id === userId &&
          c.entry_type === "reversal" &&
          c.reversal_transaction_id !== null
      )
      .map((c) => ({ reversal_transaction_id: c.reversal_transaction_id }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.startsWith("SELECT LINKED_TRANSACTION_ID FROM SAVINGS_GOAL_CONTRIBUTIONS")
  ) {
    const userId = Number(params[0]);
    const rows = stage4State.savingsGoalContributions
      .filter(
        (c) =>
          c.user_id === userId &&
          c.entry_type === "withdrawal" &&
          c.linked_transaction_id !== null
      )
      .map((c) => ({ linked_transaction_id: c.linked_transaction_id }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM SAVINGS_GOAL_CONTRIBUTIONS") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE USER_ID = $1")
  ) {
    const userId = Number(params[0]);
    const rows = stage4State.savingsGoalContributions
      .filter((c) => c.user_id === userId)
      .sort((a, b) => a.occurred_on.localeCompare(b.occurred_on) || a.id - b.id)
      .map((c) => ({ ...c }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("INSERT INTO SAVINGS_GOAL_CONTRIBUTIONS")) {
    const hasReversalTxColumns = upper.includes("REVERSAL_TRANSACTION_ID");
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
    const reversal_transaction_id = hasReversalTxColumns ? params[11] : null;
    const reversal_tx_type = hasReversalTxColumns ? params[12] : null;
    const fx_rate_to_ngn = hasReversalTxColumns ? params[13] : params[11];
    const converted_amount_ngn = hasReversalTxColumns ? params[14] : params[12];
    const fx_source = hasReversalTxColumns ? params[15] : params[13];
    const fx_captured_at = hasReversalTxColumns ? params[16] : params[14];

    const numAmount = assertNumeric14_2Positive(amount, "amount");
    const numGoalId = Number(goal_id);
    const numUserId = Number(user_id);
    const strCurrency = String(currency);
    const strEntryType = String(entry_type);

    const parentGoal = stage4State.savingsGoals.find(
      (g) =>
        g.id === numGoalId && g.user_id === numUserId && g.currency === strCurrency
    );
    if (!parentGoal) {
      throw pgError(
        "fk_goal_contrib_goal_owner_currency",
        "23503",
        "fk_goal_contrib_goal_owner_currency"
      );
    }

    if (
      reversed_contribution_id !== null &&
      reversed_contribution_id !== undefined &&
      stage4State.savingsGoalContributions.some(
        (c) => c.reversed_contribution_id === Number(reversed_contribution_id)
      )
    ) {
      throw pgError(
        "uq_goal_contributions_reversed_id",
        "23505",
        "uq_goal_contributions_reversed_id"
      );
    }

    const linkedTxIdNum =
      linked_transaction_id !== null && linked_transaction_id !== undefined
        ? Number(linked_transaction_id)
        : null;
    const linkedTxTypeStr =
      linked_tx_type !== null && linked_tx_type !== undefined
        ? String(linked_tx_type)
        : null;

    if (linkedTxIdNum !== null) {
      if (
        stage4State.savingsGoalContributions.some(
          (c) => c.linked_transaction_id === linkedTxIdNum
        )
      ) {
        throw pgError(
          "uq_goal_contrib_linked_tx",
          "23505",
          "uq_goal_contrib_linked_tx"
        );
      }
      const txOwnerMatch = sharedStore.transactions.some(
        (t) =>
          t.id === linkedTxIdNum &&
          t.user_id === numUserId &&
          t.type === linkedTxTypeStr
      );
      if (!txOwnerMatch) {
        throw pgError(
          "fk_goal_contrib_tx_owner_type",
          "23503",
          "fk_goal_contrib_tx_owner_type"
        );
      }
    }

    const revTxIdNum =
      reversal_transaction_id !== null && reversal_transaction_id !== undefined
        ? Number(reversal_transaction_id)
        : null;
    const revTxTypeStr =
      reversal_tx_type !== null && reversal_tx_type !== undefined
        ? String(reversal_tx_type)
        : null;

    if (strEntryType !== "reversal" && (revTxIdNum !== null || revTxTypeStr !== null)) {
      throw pgError("chk_goal_contrib_reversal_tx_consistency", "23514");
    }
    if (strEntryType === "reversal" && revTxIdNum !== null) {
      const expectedRevTxType =
        reversed_entry_type === "deposit"
          ? "income"
          : reversed_entry_type === "withdrawal"
          ? "savings"
          : null;
      if (!expectedRevTxType || revTxTypeStr !== expectedRevTxType) {
        throw pgError("chk_goal_contrib_reversal_tx_consistency", "23514");
      }
      if (
        stage4State.savingsGoalContributions.some(
          (c) => c.reversal_transaction_id === revTxIdNum
        )
      ) {
        throw pgError(
          "uq_goal_contrib_reversal_tx",
          "23505",
          "uq_goal_contrib_reversal_tx"
        );
      }
      const txOwnerMatch = sharedStore.transactions.some(
        (t) =>
          t.id === revTxIdNum &&
          t.user_id === numUserId &&
          t.type === revTxTypeStr
      );
      if (!txOwnerMatch) {
        throw pgError(
          "fk_goal_contrib_reversal_tx_owner_type",
          "23503",
          "fk_goal_contrib_reversal_tx_owner_type"
        );
      }
    } else if (strEntryType === "reversal" && revTxTypeStr !== null) {
      throw pgError("chk_goal_contrib_reversal_tx_consistency", "23514");
    }

    const numFxRate =
      fx_rate_to_ngn !== null && fx_rate_to_ngn !== undefined
        ? assertFxRate18_8Positive(fx_rate_to_ngn, "fx_rate_to_ngn")
        : null;
    const numConvNgn =
      converted_amount_ngn !== null && converted_amount_ngn !== undefined
        ? assertNumeric14_2Positive(converted_amount_ngn, "converted_amount_ngn")
        : null;

    const row = {
      id: stage4State.seq.savingsGoalContributions++,
      goal_id: numGoalId,
      user_id: numUserId,
      entry_type: strEntryType,
      amount: numAmount,
      currency: strCurrency,
      occurred_on: String(occurred_on),
      note: note !== null && note !== undefined ? String(note) : null,
      linked_transaction_id: linkedTxIdNum,
      linked_tx_type: linkedTxTypeStr,
      reversed_contribution_id:
        reversed_contribution_id !== null &&
        reversed_contribution_id !== undefined
          ? Number(reversed_contribution_id)
          : null,
      reversed_entry_type:
        reversed_entry_type !== null && reversed_entry_type !== undefined
          ? String(reversed_entry_type)
          : null,
      reversal_transaction_id: revTxIdNum,
      reversal_tx_type: revTxTypeStr,
      fx_rate_to_ngn: numFxRate,
      converted_amount_ngn: numConvNgn,
      fx_source:
        fx_source !== null && fx_source !== undefined ? String(fx_source) : null,
      fx_captured_at:
        fx_captured_at !== null && fx_captured_at !== undefined
          ? String(fx_captured_at)
          : null,
      created_at: nowIso(),
    };
    stage4State.savingsGoalContributions.push(row);
    return { rows: [{ ...row }], rowCount: 1 };
  }

  // ============================================================================
  // RECURRING EXPENSE RULES
  // ============================================================================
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

    const numAmount = assertNumeric14_2Positive(amount, "amount");
    const numInterval = assertInt4Positive(interval_count, "interval_count");

    const rule = {
      id: stage4State.seq.recurringExpenseRules++,
      user_id: Number(user_id),
      title: String(title),
      category: String(category),
      amount: numAmount,
      currency: String(currency),
      frequency: String(frequency),
      interval_count: numInterval,
      anchor_day:
        anchor_day !== null && anchor_day !== undefined
          ? Number(anchor_day)
          : null,
      next_due_date: String(next_due_date),
      end_date:
        end_date !== null && end_date !== undefined ? String(end_date) : null,
      is_active: Boolean(is_active),
      notes: notes !== null && notes !== undefined ? String(notes) : null,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    stage4State.recurringExpenseRules.push(rule);
    return { rows: [{ ...rule }], rowCount: 1 };
  }

  if (
    upper.includes("FROM RECURRING_EXPENSE_RULES") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE ID = $1 AND USER_ID = $2")
  ) {
    const ruleId = Number(params[0]);
    const userId = Number(params[1]);
    const rows = stage4State.recurringExpenseRules
      .filter((r) => r.id === ruleId && r.user_id === userId)
      .map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM RECURRING_EXPENSE_RULES") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE USER_ID = $1")
  ) {
    const userId = Number(params[0]);
    let rows = stage4State.recurringExpenseRules.filter(
      (r) => r.user_id === userId
    );
    if (upper.includes("IS_ACTIVE = $2")) {
      const flag = Boolean(params[1]);
      rows = rows.filter((r) => r.is_active === flag);
    }
    rows = [...rows]
      .sort(
        (a, b) =>
          Number(b.is_active) - Number(a.is_active) ||
          a.next_due_date.localeCompare(b.next_due_date) ||
          a.id - b.id
      )
      .map((r) => ({ ...r }));
    return { rows, rowCount: rows.length };
  }

  if (upper.startsWith("UPDATE RECURRING_EXPENSE_RULES SET")) {
    const ruleId = Number(params[params.length - 2]);
    const userId = Number(params[params.length - 1]);
    const rule = stage4State.recurringExpenseRules.find(
      (r) => r.id === ruleId && r.user_id === userId
    );
    if (!rule) return { rows: [], rowCount: 0 };

    let idx = 0;
    const nextTitle = upper.includes("TITLE = $")
      ? String(params[idx++])
      : rule.title;
    const nextCategory = upper.includes("CATEGORY = $")
      ? String(params[idx++])
      : rule.category;
    const nextAmount = upper.includes("AMOUNT = $")
      ? assertNumeric14_2Positive(params[idx++], "amount")
      : rule.amount;
    const nextCurrency = upper.includes("CURRENCY = $")
      ? String(params[idx++])
      : rule.currency;
    const nextFrequency = upper.includes("FREQUENCY = $")
      ? String(params[idx++])
      : rule.frequency;
    const nextInterval = upper.includes("INTERVAL_COUNT = $")
      ? assertInt4Positive(params[idx++], "interval_count")
      : rule.interval_count;
    let nextAnchor = rule.anchor_day;
    if (upper.includes("ANCHOR_DAY = $")) {
      const a = params[idx++];
      nextAnchor = a !== null && a !== undefined ? Number(a) : null;
    }
    const nextDueDate = upper.includes("NEXT_DUE_DATE = $")
      ? String(params[idx++])
      : rule.next_due_date;
    let nextEndDate = rule.end_date;
    if (upper.includes("END_DATE = $")) {
      const e = params[idx++];
      nextEndDate = e !== null && e !== undefined ? String(e) : null;
    }
    const nextIsActive = upper.includes("IS_ACTIVE = $")
      ? Boolean(params[idx++])
      : rule.is_active;
    let nextNotes = rule.notes;
    if (upper.includes("NOTES = $")) {
      const n = params[idx++];
      nextNotes = n !== null && n !== undefined ? String(n) : null;
    }

    if (nextEndDate !== null && nextEndDate < nextDueDate) {
      throw pgError("chk_recurring_end_date", "23514");
    }

    rule.title = nextTitle;
    rule.category = nextCategory;
    rule.amount = nextAmount;
    rule.currency = nextCurrency;
    rule.frequency = nextFrequency;
    rule.interval_count = nextInterval;
    rule.anchor_day = nextAnchor;
    rule.next_due_date = nextDueDate;
    rule.end_date = nextEndDate;
    rule.is_active = nextIsActive;
    rule.notes = nextNotes;
    rule.updated_at = nowIso();
    return { rows: [{ ...rule }], rowCount: 1 };
  }

  // ============================================================================
  // UPCOMING EXPENSES
  // ============================================================================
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
    const numAmount = assertNumeric14_2Positive(amount, "amount");
    const ruleId =
      recurrence_rule_id !== null && recurrence_rule_id !== undefined
        ? Number(recurrence_rule_id)
        : null;
    const dueDateStr = String(due_date);

    if (ruleId !== null) {
      const dup = stage4State.upcomingExpenses.find(
        (e) => e.recurrence_rule_id === ruleId && e.due_date === dueDateStr
      );
      if (dup) {
        if (upper.includes("ON CONFLICT")) {
          return { rows: [], rowCount: 0 };
        }
        throw pgError(
          "uq_upcoming_expenses_rule_due_date",
          "23505",
          "uq_upcoming_expenses_rule_due_date"
        );
      }
    }

    const row = {
      id: stage4State.seq.upcomingExpenses++,
      user_id: Number(user_id),
      recurrence_rule_id: ruleId,
      title: String(title),
      category: String(category),
      amount: numAmount,
      currency: String(currency),
      due_date: dueDateStr,
      status: "pending",
      linked_transaction_id: null,
      linked_tx_type: null,
      paid_fx_rate_to_ngn: null,
      paid_amount_ngn: null,
      fx_source: null,
      fx_captured_at: null,
      paid_at: null,
      notes: notes !== null && notes !== undefined ? String(notes) : null,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    stage4State.upcomingExpenses.push(row);
    return { rows: [{ ...row }], rowCount: 1 };
  }

  if (
    upper.includes("FROM UPCOMING_EXPENSES") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE USER_ID = $1 AND RECURRENCE_RULE_ID = $2 AND DUE_DATE = $3")
  ) {
    const userId = Number(params[0]);
    const ruleId = Number(params[1]);
    const dueDate = String(params[2]);
    const rows = stage4State.upcomingExpenses
      .filter(
        (e) =>
          e.user_id === userId &&
          e.recurrence_rule_id === ruleId &&
          e.due_date === dueDate
      )
      .map((e) => ({ ...e }));
    return { rows: rows.slice(0, 1), rowCount: Math.min(1, rows.length) };
  }

  if (
    upper.includes("FROM UPCOMING_EXPENSES") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE USER_ID = $1 AND RECURRENCE_RULE_ID = $2")
  ) {
    const userId = Number(params[0]);
    const ruleId = Number(params[1]);
    const rows = stage4State.upcomingExpenses
      .filter((e) => e.user_id === userId && e.recurrence_rule_id === ruleId)
      .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id)
      .map((e) => ({ ...e }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM UPCOMING_EXPENSES") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE ID = $1 AND USER_ID = $2")
  ) {
    const expenseId = Number(params[0]);
    const userId = Number(params[1]);
    const rows = stage4State.upcomingExpenses
      .filter((e) => e.id === expenseId && e.user_id === userId)
      .map((e) => ({ ...e }));
    return { rows, rowCount: rows.length };
  }

  if (
    upper.includes("FROM UPCOMING_EXPENSES") &&
    upper.startsWith("SELECT") &&
    upper.includes("WHERE USER_ID = $1")
  ) {
    const userId = Number(params[0]);
    let rows = stage4State.upcomingExpenses.filter(
      (e) => e.user_id === userId
    );
    let idx = 1;
    if (upper.includes("STATUS = $")) {
      const st = String(params[idx++]);
      rows = rows.filter((e) => e.status === st);
    }
    if (upper.includes("RECURRENCE_RULE_ID = $")) {
      const ruleId = Number(params[idx++]);
      rows = rows.filter((e) => e.recurrence_rule_id === ruleId);
    }
    rows = [...rows]
      .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id)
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
    const item = stage4State.upcomingExpenses.find(
      (e) =>
        e.id === Number(expenseId) &&
        e.user_id === Number(userId) &&
        e.status === "pending"
    );
    if (!item) return { rows: [], rowCount: 0 };

    const txIdNum = Number(linked_transaction_id);
    if (
      !sharedStore.transactions.some(
        (t) => t.id === txIdNum && t.user_id === Number(userId) && t.type === "expense"
      )
    ) {
      throw pgError(
        "fk_upcoming_tx_owner_type",
        "23503",
        "fk_upcoming_tx_owner_type"
      );
    }

    const rate = assertFxRate18_8Positive(
      paid_fx_rate_to_ngn,
      "paid_fx_rate_to_ngn"
    );
    const paidAmt = assertNumeric14_2Positive(paid_amount_ngn, "paid_amount_ngn");

    item.status = "paid";
    item.linked_transaction_id = txIdNum;
    item.linked_tx_type = "expense";
    item.paid_fx_rate_to_ngn = rate;
    item.paid_amount_ngn = paidAmt;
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
    const item = stage4State.upcomingExpenses.find(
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
    const item = stage4State.upcomingExpenses.find(
      (e) => e.id === expenseId && e.user_id === userId && e.status === "pending"
    );
    if (!item) return { rows: [], rowCount: 0 };

    let idx = 0;
    const nextTitle = upper.includes("TITLE = $") ? String(params[idx++]) : item.title;
    const nextCategory = upper.includes("CATEGORY = $")
      ? String(params[idx++])
      : item.category;
    const nextAmount = upper.includes("AMOUNT = $")
      ? assertNumeric14_2Positive(params[idx++], "amount")
      : item.amount;
    const nextCurrency = upper.includes("CURRENCY = $")
      ? String(params[idx++])
      : item.currency;
    const nextDueDate = upper.includes("DUE_DATE = $")
      ? String(params[idx++])
      : item.due_date;
    let nextNotes = item.notes;
    if (upper.includes("NOTES = $")) {
      const n = params[idx++];
      nextNotes = n !== null && n !== undefined ? String(n) : null;
    }

    if (
      item.recurrence_rule_id !== null &&
      nextDueDate !== item.due_date &&
      stage4State.upcomingExpenses.some(
        (e) =>
          e.id !== item.id &&
          e.recurrence_rule_id === item.recurrence_rule_id &&
          e.due_date === nextDueDate
      )
    ) {
      throw pgError(
        "uq_upcoming_expenses_rule_due_date",
        "23505",
        "uq_upcoming_expenses_rule_due_date"
      );
    }

    item.title = nextTitle;
    item.category = nextCategory;
    item.amount = nextAmount;
    item.currency = nextCurrency;
    item.due_date = nextDueDate;
    item.notes = nextNotes;
    item.updated_at = nowIso();
    return { rows: [{ ...item }], rowCount: 1 };
  }

  return null;
}
