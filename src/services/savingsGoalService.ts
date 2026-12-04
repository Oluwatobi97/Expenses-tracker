import {
  ContributionBalanceResult,
  SavingsGoal,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalProgressResult,
  SavingsGoalStatus,
  SavingsGoalsCurrencySummary,
  SupportedCurrency,
} from "../types/index.js";
import { DbPoolLike, DbQueryClient, withDatabaseTransaction } from "../utils/dbTransaction.js";
import { fromMinorUnits, toMinorUnits } from "../utils/financial.js";
import {
  MAX_FX_RATE_18_8,
  MAX_NUMERIC_14_2,
  buildConfirmedFxSnapshot,
  computeRoundedNgnEquivalent,
} from "../utils/fxConversion.js";
import {
  calculateContributionBalanceWithReversals,
  calculateGoalProgressWithReversals,
  foldGoalContributionReversals,
  summarizeSavingsGoalsByCurrency,
  validateGoalWithdrawal,
} from "../utils/savingsGoals.js";
import {
  Stage4ConflictError,
  Stage4DomainError,
  Stage4NotFoundError,
  Stage4UnprocessableError,
  Stage4ValidationError,
  mapDatabaseErrorToStage4Error,
} from "../utils/stage4Errors.js";
import {
  ValidatedCreateContributionInput,
  ValidatedCreateSavingsGoalInput,
  ValidatedReversalInput,
  ValidatedUpdateSavingsGoalInput,
} from "../utils/stage4Validation.js";
import {
  countContributionsForGoal,
  deleteSavingsGoalRow,
  findContributionById,
  findReversalForContribution,
  findSavingsGoalById,
  insertGoalContributionRow,
  insertLinkedCashFlowTransaction,
  insertSavingsGoalRow,
  listContributionsByGoal,
  listContributionsByUser,
  listSavingsGoalsByUser,
  updateSavingsGoalRow,
} from "../models/savingsGoalRepository.js";
import { CurrencyRateOptions } from "../utils/budgetPlan.js";

export interface SavingsGoalWithProgress {
  goal: SavingsGoal;
  progress: SavingsGoalProgressResult;
}

export interface GoalContributionsOverview {
  goal: SavingsGoal;
  contributions: SavingsGoalContributionLedgerEntry[];
  balance: ContributionBalanceResult;
  progress: SavingsGoalProgressResult;
}

export interface CreateContributionResult {
  contribution: SavingsGoalContributionLedgerEntry;
  transaction: {
    id: number;
    user_id: number;
    type: "savings" | "income";
    amount: number;
    date: string;
    description: string;
    category: string;
    is_goal_withdrawal: boolean;
    income_classification: "goal_withdrawal" | null;
  } | null;
  progress: SavingsGoalProgressResult;
}

export interface ReverseContributionResult {
  reversal: SavingsGoalContributionLedgerEntry;
  reversed_contribution: SavingsGoalContributionLedgerEntry;
  compensating_transaction: {
    id: number;
    user_id: number;
    type: "income" | "savings";
    amount: number;
    date: string;
    description: string;
    category: string;
    is_reversal_compensation: true;
    income_classification: "reversal_compensation" | null;
  } | null;
  progress: SavingsGoalProgressResult;
}

function rethrowStage4Error(err: unknown): never {
  if (err instanceof Stage4DomainError) {
    throw err;
  }
  const mapped = mapDatabaseErrorToStage4Error(err);
  if (mapped) {
    throw mapped;
  }
  throw err;
}

function annotateReversals(
  entries: SavingsGoalContributionLedgerEntry[],
  goalId: number
): SavingsGoalContributionLedgerEntry[] {
  const folded = foldGoalContributionReversals(entries, goalId);
  return entries.map((entry) => ({
    ...entry,
    is_reversed:
      entry.entry_type !== "reversal" && folded.reversedIds.has(entry.id),
  }));
}

export class SavingsGoalService {
  constructor(private readonly db: DbPoolLike) {}

  async createGoal(
    userId: number,
    input: ValidatedCreateSavingsGoalInput
  ): Promise<SavingsGoalWithProgress> {
    try {
      const goal = await insertSavingsGoalRow(this.db, {
        user_id: userId,
        name: input.name,
        category: input.category,
        notes: input.notes,
        target_amount: input.target_amount,
        currency: input.currency,
        target_date: input.target_date,
        status: "active",
      });
      const progress = calculateGoalProgressWithReversals(goal, []);
      return { goal, progress };
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async listGoals(
    userId: number,
    filters: { status?: SavingsGoalStatus; includeArchived?: boolean } = {}
  ): Promise<SavingsGoalWithProgress[]> {
    try {
      const { goals, allContributions } = await withDatabaseTransaction(
        this.db,
        async (client: DbQueryClient) => {
          const goalsRows = await listSavingsGoalsByUser(client, userId, filters);
          const contribRows = await listContributionsByUser(client, userId);
          return { goals: goalsRows, allContributions: contribRows };
        }
      );

      return goals.map((goal) => ({
        goal,
        progress: calculateGoalProgressWithReversals(goal, allContributions),
      }));
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async getGoal(userId: number, goalId: number): Promise<GoalContributionsOverview> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const goal = await findSavingsGoalById(client, userId, goalId);
        if (!goal) {
          throw new Stage4NotFoundError("Savings goal not found");
        }

        const entries = await listContributionsByGoal(client, userId, goalId);
        const annotated = annotateReversals(entries, goalId);
        const balance = calculateContributionBalanceWithReversals(entries, goalId);
        const progress = calculateGoalProgressWithReversals(goal, entries);

        return {
          goal,
          contributions: annotated,
          balance,
          progress,
        };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async getGoalsSummary(
    userId: number,
    options: CurrencyRateOptions & {
      displayCurrency?: SupportedCurrency;
      includeArchivedInTotals?: boolean;
    } = {}
  ): Promise<SavingsGoalsCurrencySummary> {
    try {
      const { goals, contributions } = await withDatabaseTransaction(
        this.db,
        async (client: DbQueryClient) => {
          const goalsRows = await listSavingsGoalsByUser(client, userId, {
            includeArchived: true,
          });
          const contribRows = await listContributionsByUser(client, userId);
          return { goals: goalsRows, contributions: contribRows };
        }
      );

      // Fold reversals per goal so summarizeSavingsGoalsByCurrency receives active contributions only
      const activeContributions = goals.flatMap((goal) => {
        const folded = foldGoalContributionReversals(contributions, goal.id);
        return folded.valid ? folded.activeContributions : [];
      });

      return summarizeSavingsGoalsByCurrency(goals, activeContributions, options);
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async updateGoal(
    userId: number,
    goalId: number,
    patch: ValidatedUpdateSavingsGoalInput
  ): Promise<SavingsGoalWithProgress> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const existing = await findSavingsGoalById(client, userId, goalId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Savings goal not found");
        }

        if (
          patch.currency !== undefined &&
          patch.currency !== existing.currency
        ) {
          const contribCount = await countContributionsForGoal(
            client,
            userId,
            goalId
          );
          if (contribCount > 0) {
            throw new Stage4ConflictError(
              "Cannot change currency of a savings goal that already has contributions.",
              "currency_immutable"
            );
          }
        }

        const updated = await updateSavingsGoalRow(client, userId, goalId, patch);
        if (!updated) {
          throw new Stage4NotFoundError("Savings goal not found");
        }

        const entries = await listContributionsByGoal(client, userId, goalId);
        const progress = calculateGoalProgressWithReversals(updated, entries);
        return { goal: updated, progress };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async archiveGoal(
    userId: number,
    goalId: number
  ): Promise<SavingsGoalWithProgress> {
    return this.updateGoal(userId, goalId, { status: "archived" });
  }

  async deleteGoal(userId: number, goalId: number): Promise<void> {
    try {
      await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const existing = await findSavingsGoalById(client, userId, goalId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Savings goal not found");
        }

        const contribCount = await countContributionsForGoal(
          client,
          userId,
          goalId
        );
        if (contribCount > 0) {
          throw new Stage4ConflictError(
            "Cannot delete a savings goal that has contribution history; archive it instead.",
            "goal_has_contributions"
          );
        }

        const deleted = await deleteSavingsGoalRow(client, userId, goalId);
        if (!deleted) {
          throw new Stage4NotFoundError("Savings goal not found");
        }
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async listContributions(
    userId: number,
    goalId: number
  ): Promise<GoalContributionsOverview> {
    return this.getGoal(userId, goalId);
  }

  async addContribution(
    userId: number,
    goalId: number,
    input: ValidatedCreateContributionInput
  ): Promise<CreateContributionResult> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const goal = await findSavingsGoalById(client, userId, goalId, {
          forUpdate: true,
        });
        if (!goal) {
          throw new Stage4NotFoundError("Savings goal not found");
        }

        if (goal.status === "archived") {
          throw new Stage4UnprocessableError(
            "Cannot record deposits or withdrawals on an archived savings goal.",
            "goal_archived"
          );
        }

        if (goal.status === "completed") {
          throw new Stage4UnprocessableError(
            "Cannot record deposits or withdrawals on a completed savings goal; reopen it first.",
            "goal_completed"
          );
        }

        if (input.currency !== undefined && input.currency !== goal.currency) {
          throw new Stage4ValidationError(
            `Contribution currency (${input.currency}) must match goal currency (${goal.currency}).`
          );
        }

        const entries = await listContributionsByGoal(client, userId, goalId);
        const balance = calculateContributionBalanceWithReversals(entries, goalId);
        if (!balance.available) {
          throw new Stage4UnprocessableError(
            "Goal contribution ledger is inconsistent."
          );
        }

        if (input.entry_type === "withdrawal") {
          const check = validateGoalWithdrawal(input.amount, balance.current_amount, {
            goalStatus: goal.status,
          });
          if (!check.valid) {
            throw new Stage4UnprocessableError(
              check.error || "Invalid withdrawal request",
              check.error_code === "exceeds_balance"
                ? "insufficient_balance"
                : check.error_code === "goal_archived"
                ? "goal_archived"
                : check.error_code === "goal_completed"
                ? "goal_completed"
                : "validation_error"
            );
          }
        }

        let linkedTransaction: CreateContributionResult["transaction"] = null;
        let linkedTxType: "savings" | "income" | null = null;
        let fxRateToNgn: number | null = null;
        let convertedAmountNgn: number | null = null;
        let fxSource: string | null = null;
        let fxCapturedAt: string | null = null;

        if (input.record_transaction) {
          const snapshot = buildConfirmedFxSnapshot({
            amount: input.amount,
            currency: goal.currency,
            confirm_fx_conversion: input.confirm_fx_conversion,
            fx_rate_to_ngn: input.fx_rate_to_ngn,
            fx_source: input.fx_source,
            expected_converted_amount_ngn: input.converted_amount_ngn,
          });

          linkedTxType = input.entry_type === "deposit" ? "savings" : "income";
          const txDescription =
            input.note && input.note.trim().length > 0
              ? input.note.trim()
              : input.entry_type === "deposit"
              ? `Savings goal deposit: ${goal.name}`
              : `Savings goal withdrawal: ${goal.name}`;

          const insertedTx = await insertLinkedCashFlowTransaction(client, {
            user_id: userId,
            type: linkedTxType,
            amount: snapshot.converted_amount_ngn,
            date: input.occurred_on,
            description: txDescription,
            category: goal.category,
          });

          linkedTransaction = {
            id: insertedTx.id,
            user_id: insertedTx.user_id,
            type: linkedTxType,
            amount: insertedTx.amount,
            date: insertedTx.date,
            description: insertedTx.description,
            category: insertedTx.category,
            is_goal_withdrawal: linkedTxType === "income",
            income_classification:
              linkedTxType === "income" ? "goal_withdrawal" : null,
          };
          fxRateToNgn = snapshot.fx_rate_to_ngn;
          convertedAmountNgn = snapshot.converted_amount_ngn;
          fxSource = snapshot.fx_source;
          fxCapturedAt = snapshot.fx_captured_at;
        }

        const contribution = await insertGoalContributionRow(client, {
          goal_id: goal.id,
          user_id: userId,
          entry_type: input.entry_type,
          amount: input.amount,
          currency: goal.currency,
          occurred_on: input.occurred_on,
          note: input.note,
          linked_transaction_id: linkedTransaction ? linkedTransaction.id : null,
          linked_tx_type: linkedTxType,
          reversed_contribution_id: null,
          reversed_entry_type: null,
          reversal_transaction_id: null,
          reversal_tx_type: null,
          fx_rate_to_ngn: fxRateToNgn,
          converted_amount_ngn: convertedAmountNgn,
          fx_source: fxSource,
          fx_captured_at: fxCapturedAt,
        });

        const progress = calculateGoalProgressWithReversals(goal, [
          ...entries,
          contribution,
        ]);

        return {
          contribution,
          transaction: linkedTransaction,
          progress,
        };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async reverseContribution(
    userId: number,
    goalId: number,
    contributionId: number,
    input: ValidatedReversalInput
  ): Promise<ReverseContributionResult> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const goal = await findSavingsGoalById(client, userId, goalId, {
          forUpdate: true,
        });
        if (!goal) {
          throw new Stage4NotFoundError("Savings goal not found");
        }

        if (goal.status === "archived") {
          throw new Stage4UnprocessableError(
            "Cannot reverse contributions on an archived savings goal.",
            "goal_archived"
          );
        }

        const target = await findContributionById(
          client,
          userId,
          goalId,
          contributionId,
          { forUpdate: true }
        );
        if (!target) {
          throw new Stage4NotFoundError(
            "Contribution entry not found for this savings goal"
          );
        }

        if (target.entry_type === "reversal") {
          throw new Stage4UnprocessableError(
            "Cannot reverse a reversal entry; record a new deposit or withdrawal instead.",
            "invalid_reversal"
          );
        }

        const existingReversal = await findReversalForContribution(
          client,
          userId,
          goalId,
          contributionId
        );
        if (existingReversal) {
          throw new Stage4ConflictError(
            "This contribution has already been reversed.",
            "duplicate_reversal"
          );
        }

        const entries = await listContributionsByGoal(client, userId, goalId);
        const simulatedReversal: SavingsGoalContributionLedgerEntry = {
          id: -1,
          goal_id: goal.id,
          user_id: userId,
          entry_type: "reversal",
          amount: target.amount,
          currency: target.currency,
          occurred_on: input.occurred_on,
          note: input.note,
          linked_transaction_id: null,
          linked_tx_type: null,
          reversed_contribution_id: target.id,
          reversed_entry_type: target.entry_type,
          fx_rate_to_ngn: null,
          converted_amount_ngn: null,
          fx_source: null,
          fx_captured_at: null,
          created_at: new Date().toISOString(),
        };

        const simulatedBalance = calculateContributionBalanceWithReversals(
          [...entries, simulatedReversal],
          goalId
        );
        if (!simulatedBalance.available) {
          throw new Stage4UnprocessableError(
            "Cannot reverse this contribution because remaining goal balance would become negative.",
            "insufficient_balance"
          );
        }

        let compensatingTransaction: ReverseContributionResult["compensating_transaction"] =
          null;
        let reversalTxId: number | null = null;
        let reversalTxType: "income" | "savings" | null = null;

        if (target.linked_transaction_id !== null) {
          const expectedLinkedTxType =
            target.entry_type === "deposit" ? "savings" : "income";
          if (target.linked_tx_type !== expectedLinkedTxType) {
            throw new Stage4UnprocessableError(
              "Cannot reverse cash-flow-linked contribution because its linked transaction type is invalid.",
              "invalid_reversal"
            );
          }

          if (
            typeof target.amount !== "number" ||
            !Number.isFinite(target.amount) ||
            target.amount <= 0 ||
            target.amount > MAX_NUMERIC_14_2 ||
            typeof target.fx_rate_to_ngn !== "number" ||
            !Number.isFinite(target.fx_rate_to_ngn) ||
            target.fx_rate_to_ngn <= 0 ||
            target.fx_rate_to_ngn > MAX_FX_RATE_18_8 ||
            typeof target.converted_amount_ngn !== "number" ||
            !Number.isFinite(target.converted_amount_ngn) ||
            target.converted_amount_ngn <= 0 ||
            target.converted_amount_ngn > MAX_NUMERIC_14_2 ||
            typeof target.fx_source !== "string" ||
            target.fx_source.trim().length === 0 ||
            !target.fx_captured_at ||
            Number.isNaN(Date.parse(target.fx_captured_at))
          ) {
            throw new Stage4UnprocessableError(
              "Cannot reverse cash-flow-linked contribution because its historical FX snapshot is missing or invalid.",
              "invalid_reversal"
            );
          }

          if (target.currency === "NGN") {
            if (
              target.fx_rate_to_ngn !== 1 ||
              target.fx_source !== "identity_ngn" ||
              toMinorUnits(target.converted_amount_ngn) !== toMinorUnits(target.amount)
            ) {
              throw new Stage4UnprocessableError(
                "Cannot reverse cash-flow-linked contribution because its NGN snapshot is inconsistent.",
                "invalid_reversal"
              );
            }
          } else {
            const expectedRoundedNgn = computeRoundedNgnEquivalent(
              target.amount,
              target.fx_rate_to_ngn
            );
            if (
              target.fx_source === "identity_ngn" ||
              toMinorUnits(target.converted_amount_ngn) !==
                toMinorUnits(expectedRoundedNgn)
            ) {
              throw new Stage4UnprocessableError(
                "Cannot reverse cash-flow-linked contribution because its FX conversion snapshot is inconsistent.",
                "invalid_reversal"
              );
            }
          }

          // In Cadence accounting (balance = income - expenses - savings),
          // reversing a 'deposit' (linked 'savings') restores Safe-to-Spend via 'income';
          // reversing a 'withdrawal' (linked 'income') reduces Safe-to-Spend via 'savings'.
          reversalTxType = target.entry_type === "deposit" ? "income" : "savings";
          const compAmountNgn = fromMinorUnits(
            toMinorUnits(target.converted_amount_ngn)
          );
          const compDescription =
            input.note && input.note.trim().length > 0
              ? `Reversal: ${input.note.trim()}`
              : `Reversal of savings goal ${target.entry_type}: ${goal.name}`;

          const insertedCompTx = await insertLinkedCashFlowTransaction(client, {
            user_id: userId,
            type: reversalTxType,
            amount: compAmountNgn,
            date: input.occurred_on,
            description: compDescription,
            category: goal.category,
          });

          reversalTxId = insertedCompTx.id;
          compensatingTransaction = {
            id: insertedCompTx.id,
            user_id: insertedCompTx.user_id,
            type: reversalTxType,
            amount: insertedCompTx.amount,
            date: insertedCompTx.date,
            description: insertedCompTx.description,
            category: insertedCompTx.category,
            is_reversal_compensation: true,
            income_classification:
              reversalTxType === "income" ? "reversal_compensation" : null,
          };
        }

        const reversal = await insertGoalContributionRow(client, {
          goal_id: goal.id,
          user_id: userId,
          entry_type: "reversal",
          amount: target.amount,
          currency: target.currency,
          occurred_on: input.occurred_on,
          note: input.note,
          linked_transaction_id: null,
          linked_tx_type: null,
          reversed_contribution_id: target.id,
          reversed_entry_type: target.entry_type,
          reversal_transaction_id: reversalTxId,
          reversal_tx_type: reversalTxType,
          fx_rate_to_ngn: null,
          converted_amount_ngn: null,
          fx_source: null,
          fx_captured_at: null,
        });

        const progress = calculateGoalProgressWithReversals(goal, [
          ...entries,
          reversal,
        ]);

        return {
          reversal,
          reversed_contribution: { ...target, is_reversed: true },
          compensating_transaction: compensatingTransaction,
          progress,
        };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }
}
