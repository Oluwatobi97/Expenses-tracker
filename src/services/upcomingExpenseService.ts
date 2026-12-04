import {
  MonthlyCommitmentsSummary,
  RecurrenceFrequency,
  RecurringExpenseRule,
  SupportedCurrency,
  UpcomingExpense,
  UpcomingExpenseSettlementAction,
  UpcomingExpenseStatus,
} from "../types/index.js";
import { DbPoolLike, DbQueryClient, withDatabaseTransaction } from "../utils/dbTransaction.js";
import { buildConfirmedFxSnapshot } from "../utils/fxConversion.js";
import { CurrencyRateOptions } from "../utils/budgetPlan.js";
import {
  Stage4ConflictError,
  Stage4DomainError,
  Stage4NotFoundError,
  Stage4UnprocessableError,
  Stage4ValidationError,
  mapDatabaseErrorToStage4Error,
} from "../utils/stage4Errors.js";
import {
  ValidatedCreateRecurringRuleInput,
  ValidatedCreateUpcomingExpenseInput,
  ValidatedPayUpcomingExpenseInput,
  ValidatedUpdateRecurringRuleInput,
  ValidatedUpdateUpcomingExpenseInput,
} from "../utils/stage4Validation.js";
import {
  calculateMonthlyCommitments,
  calculateNextRecurrenceDate,
  parseStrictCanonicalDate,
  settleRecurringExpenseOccurrence,
} from "../utils/upcomingExpenses.js";
import { insertLinkedCashFlowTransaction } from "../models/savingsGoalRepository.js";
import {
  findOccurrenceByRuleAndDueDate,
  findRecurringRuleById,
  findUpcomingExpenseById,
  insertRecurringOccurrenceIfAbsent,
  insertRecurringRuleRow,
  insertUpcomingExpenseRow,
  listOccurrencesByRule,
  listRecurringRulesByUser,
  listUpcomingExpensesByUser,
  markUpcomingExpensePaidRow,
  markUpcomingExpenseUnlinkedStatusRow,
  peekUpcomingExpenseRuleId,
  updateRecurringRuleRow,
  updateUnpaidUpcomingExpenseRow,
} from "../models/upcomingExpenseRepository.js";

export interface SettleUpcomingExpenseResult {
  action: UpcomingExpenseSettlementAction;
  occurrence: UpcomingExpense;
  transaction: {
    id: number;
    user_id: number;
    type: "expense";
    amount: number;
    date: string;
    description: string;
    category: string;
  } | null;
  rule: RecurringExpenseRule | null;
  next_occurrence: UpcomingExpense | null;
  reached_end_date: boolean;
  creates_financial_transaction: boolean;
  affects_safe_to_spend: boolean;
}

export interface CreateRecurringRuleResult {
  rule: RecurringExpenseRule;
  initial_occurrence: UpcomingExpense | null;
}

export interface ResumeRecurringRuleResult {
  rule: RecurringExpenseRule;
  occurrence: UpcomingExpense | null;
  occurrence_created: boolean;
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

function isCalendarAnchorFrequency(frequency: RecurrenceFrequency): boolean {
  return (
    frequency === "monthly" ||
    frequency === "quarterly" ||
    frequency === "yearly"
  );
}

export class UpcomingExpenseService {
  constructor(private readonly db: DbPoolLike) {}

  async createUpcomingExpense(
    userId: number,
    input: ValidatedCreateUpcomingExpenseInput
  ): Promise<UpcomingExpense> {
    try {
      return await insertUpcomingExpenseRow(this.db, {
        user_id: userId,
        recurrence_rule_id: null,
        title: input.title,
        category: input.category,
        amount: input.amount,
        currency: input.currency,
        due_date: input.due_date,
        notes: input.notes,
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async listUpcomingExpenses(
    userId: number,
    filters: {
      status?: UpcomingExpenseStatus;
      recurrenceRuleId?: number;
    } = {}
  ): Promise<UpcomingExpense[]> {
    try {
      return await listUpcomingExpensesByUser(this.db, userId, filters);
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async getUpcomingExpense(
    userId: number,
    expenseId: number
  ): Promise<UpcomingExpense> {
    try {
      const expense = await findUpcomingExpenseById(this.db, userId, expenseId);
      if (!expense) {
        throw new Stage4NotFoundError("Upcoming expense not found");
      }
      return expense;
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async getMonthlyCommitments(
    userId: number,
    params: CurrencyRateOptions & {
      monthKey: string;
      includeOverdue?: boolean;
      referenceDate?: string;
      displayCurrency?: SupportedCurrency;
    }
  ): Promise<MonthlyCommitmentsSummary> {
    try {
      const expenses = await listUpcomingExpensesByUser(this.db, userId);
      return calculateMonthlyCommitments(expenses, params);
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async updateUpcomingExpense(
    userId: number,
    expenseId: number,
    patch: ValidatedUpdateUpcomingExpenseInput
  ): Promise<UpcomingExpense> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        let lockedParentRule: RecurringExpenseRule | null = null;
        if (patch.due_date !== undefined) {
          const peek = await peekUpcomingExpenseRuleId(client, userId, expenseId);
          if (!peek) {
            throw new Stage4NotFoundError("Upcoming expense not found");
          }
          if (peek.recurrence_rule_id !== null) {
            lockedParentRule = await findRecurringRuleById(
              client,
              userId,
              peek.recurrence_rule_id,
              { forUpdate: true }
            );
          }
        }

        const existing = await findUpcomingExpenseById(client, userId, expenseId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Upcoming expense not found");
        }

        if (existing.status !== "pending") {
          throw new Stage4ConflictError(
            `Cannot modify an upcoming expense with status '${existing.status}'; only pending expenses can be edited.`,
            "occurrence_already_settled"
          );
        }

        if (patch.due_date !== undefined && existing.recurrence_rule_id !== null) {
          const parentRule =
            lockedParentRule && lockedParentRule.id === existing.recurrence_rule_id
              ? lockedParentRule
              : await findRecurringRuleById(
                  client,
                  userId,
                  existing.recurrence_rule_id
                );
          if (
            parentRule &&
            parentRule.end_date !== null &&
            patch.due_date > parentRule.end_date
          ) {
            throw new Stage4ValidationError(
              `due_date cannot be after parent recurring rule end_date (${parentRule.end_date})`
            );
          }
        }

        const updated = await updateUnpaidUpcomingExpenseRow(
          client,
          userId,
          expenseId,
          patch
        );
        if (!updated) {
          throw new Stage4ConflictError(
            "Upcoming expense is no longer pending.",
            "occurrence_already_settled"
          );
        }
        return updated;
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  /**
   * Cancel a single pending occurrence without affecting its parent recurring rule (if any)
   * and without creating a financial transaction.
   */
  async cancelUpcomingExpense(
    userId: number,
    expenseId: number
  ): Promise<UpcomingExpense> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const existing = await findUpcomingExpenseById(client, userId, expenseId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Upcoming expense not found");
        }

        if (existing.status !== "pending") {
          throw new Stage4ConflictError(
            `Cannot cancel an upcoming expense with status '${existing.status}'.`,
            "occurrence_already_settled"
          );
        }

        const cancelled = await markUpcomingExpenseUnlinkedStatusRow(
          client,
          userId,
          expenseId,
          "cancelled"
        );
        if (!cancelled) {
          throw new Stage4ConflictError(
            "Upcoming expense is no longer pending.",
            "occurrence_already_settled"
          );
        }
        return cancelled;
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async payUpcomingExpense(
    userId: number,
    expenseId: number,
    payInput: ValidatedPayUpcomingExpenseInput = {}
  ): Promise<SettleUpcomingExpenseResult> {
    return this.settleOccurrence(userId, expenseId, "paid", payInput);
  }

  async skipUpcomingExpense(
    userId: number,
    expenseId: number
  ): Promise<SettleUpcomingExpenseResult> {
    return this.settleOccurrence(userId, expenseId, "skipped");
  }

  /**
   * Atomic settlement for one-off and recurring upcoming expenses.
   * For recurring occurrences, uses canonical lock ordering:
   *   1. Lock recurring_expense_rules (FOR UPDATE)
   *   2. Lock upcoming_expenses (FOR UPDATE)
   *   3. Verify ownership, rule activity, and status === 'pending'
   *   4. Validate FX confirmation & insert linked 'expense' transaction if action === 'paid'
   *   5. Update settled occurrence row
   *   6. Compute next recurrence + end_date deactivation via settleRecurringExpenseOccurrence
   *   7. Update recurring_expense_rules (next_due_date, is_active)
   *   8. Insert next pending occurrence (guarded against duplicates) if should_generate_next_occurrence
   */
  private async settleOccurrence(
    userId: number,
    expenseId: number,
    action: UpcomingExpenseSettlementAction,
    payInput: ValidatedPayUpcomingExpenseInput = {}
  ): Promise<SettleUpcomingExpenseResult> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const peek = await peekUpcomingExpenseRuleId(client, userId, expenseId);
        if (!peek) {
          throw new Stage4NotFoundError("Upcoming expense not found");
        }

        // Canonical deadlock-free lock acquisition order: rule FIRST (if present), then occurrence
        let lockedRule: RecurringExpenseRule | null = null;
        if (peek.recurrence_rule_id !== null) {
          lockedRule = await findRecurringRuleById(
            client,
            userId,
            peek.recurrence_rule_id,
            { forUpdate: true }
          );
          if (!lockedRule) {
            throw new Stage4NotFoundError("Parent recurring expense rule not found");
          }
        }

        const lockedOccurrence = await findUpcomingExpenseById(
          client,
          userId,
          expenseId,
          { forUpdate: true }
        );
        if (!lockedOccurrence) {
          throw new Stage4NotFoundError("Upcoming expense not found");
        }

        if (lockedOccurrence.recurrence_rule_id !== (lockedRule?.id ?? null)) {
          throw new Stage4ConflictError(
            "Occurrence recurrence link changed concurrently; please retry."
          );
        }

        if (lockedOccurrence.status !== "pending") {
          throw new Stage4ConflictError(
            `Upcoming expense is already '${lockedOccurrence.status}' and cannot be settled again.`,
            "occurrence_already_settled"
          );
        }

        // One-off upcoming expense path
        if (!lockedRule) {
          if (action === "skipped") {
            const skippedRow = await markUpcomingExpenseUnlinkedStatusRow(
              client,
              userId,
              lockedOccurrence.id,
              "skipped"
            );
            if (!skippedRow) {
              throw new Stage4ConflictError(
                "Upcoming expense is no longer pending.",
                "occurrence_already_settled"
              );
            }
            return {
              action: "skipped",
              occurrence: skippedRow,
              transaction: null,
              rule: null,
              next_occurrence: null,
              reached_end_date: false,
              creates_financial_transaction: false,
              affects_safe_to_spend: false,
            };
          }

          const paidAt = payInput.paid_at ?? new Date().toISOString();
          const snapshot = buildConfirmedFxSnapshot({
            amount: lockedOccurrence.amount,
            currency: lockedOccurrence.currency,
            confirm_fx_conversion: payInput.confirm_fx_conversion,
            fx_rate_to_ngn: payInput.fx_rate_to_ngn,
            fx_source: payInput.fx_source,
            expected_converted_amount_ngn: payInput.converted_amount_ngn,
            captured_at: paidAt,
          });

          const tx = await insertLinkedCashFlowTransaction(client, {
            user_id: userId,
            type: "expense",
            amount: snapshot.converted_amount_ngn,
            date: paidAt.slice(0, 10),
            description: lockedOccurrence.title,
            category: lockedOccurrence.category,
          });

          const paidRow = await markUpcomingExpensePaidRow(
            client,
            userId,
            lockedOccurrence.id,
            {
              linked_transaction_id: tx.id,
              paid_fx_rate_to_ngn: snapshot.fx_rate_to_ngn,
              paid_amount_ngn: snapshot.converted_amount_ngn,
              fx_source: snapshot.fx_source,
              fx_captured_at: snapshot.fx_captured_at,
              paid_at: paidAt,
            }
          );
          if (!paidRow) {
            throw new Stage4ConflictError(
              "Upcoming expense is no longer pending.",
              "occurrence_already_settled"
            );
          }

          return {
            action: "paid",
            occurrence: paidRow,
            transaction: {
              id: tx.id,
              user_id: tx.user_id,
              type: "expense",
              amount: tx.amount,
              date: tx.date,
              description: tx.description,
              category: tx.category,
            },
            rule: null,
            next_occurrence: null,
            reached_end_date: false,
            creates_financial_transaction: true,
            affects_safe_to_spend: true,
          };
        }

        // Recurring upcoming expense path (Steps 3 - 8)
        if (!lockedRule.is_active) {
          throw new Stage4ConflictError(
            "Recurring expense rule is currently paused or inactive; resume it before settling this occurrence, or cancel this occurrence.",
            "inactive_rule"
          );
        }

        if (action === "skipped") {
          const settlement = settleRecurringExpenseOccurrence(
            lockedRule,
            lockedOccurrence,
            { action: "skipped" }
          );
          if (!settlement.available || !settlement.updated_rule) {
            throw new Stage4ConflictError(
              `Cannot skip recurring occurrence (${settlement.unavailable_reason}).`,
              settlement.unavailable_reason === "inactive_rule"
                ? "inactive_rule"
                : settlement.unavailable_reason === "occurrence_already_settled"
                ? "occurrence_already_settled"
                : "conflict"
            );
          }

          const settledRow = await markUpcomingExpenseUnlinkedStatusRow(
            client,
            userId,
            lockedOccurrence.id,
            "skipped"
          );
          if (!settledRow) {
            throw new Stage4ConflictError(
              "Recurring occurrence is no longer pending.",
              "occurrence_already_settled"
            );
          }

          const scheduleResult = await this.advanceRuleScheduleAndMaterializeNext(
            client,
            userId,
            lockedRule,
            lockedOccurrence,
            settlement.should_generate_next_occurrence
              ? settlement.next_occurrence_due_date
              : null,
            settlement.reached_end_date
          );

          return {
            action: "skipped",
            occurrence: settledRow,
            transaction: null,
            rule: scheduleResult.updatedRule,
            next_occurrence: scheduleResult.nextOccurrence,
            reached_end_date: scheduleResult.reachedEndDate,
            creates_financial_transaction: false,
            affects_safe_to_spend: false,
          };
        }

        // Action === 'paid' on recurring occurrence
        const paidAt = payInput.paid_at ?? new Date().toISOString();
        const snapshot = buildConfirmedFxSnapshot({
          amount: lockedOccurrence.amount,
          currency: lockedOccurrence.currency,
          confirm_fx_conversion: payInput.confirm_fx_conversion,
          fx_rate_to_ngn: payInput.fx_rate_to_ngn,
          fx_source: payInput.fx_source,
          expected_converted_amount_ngn: payInput.converted_amount_ngn,
          captured_at: paidAt,
        });

        // Pre-validate settlement transition before inserting cash-flow transaction
        const preCheck = settleRecurringExpenseOccurrence(
          lockedRule,
          lockedOccurrence,
          {
            action: "paid",
            linked_transaction_id: 1,
            paid_at: paidAt,
          }
        );
        if (!preCheck.available || !preCheck.updated_rule) {
          throw new Stage4ConflictError(
            `Cannot pay recurring occurrence (${preCheck.unavailable_reason}).`,
            preCheck.unavailable_reason === "inactive_rule"
              ? "inactive_rule"
              : preCheck.unavailable_reason === "occurrence_already_settled"
              ? "occurrence_already_settled"
              : "conflict"
          );
        }

        const tx = await insertLinkedCashFlowTransaction(client, {
          user_id: userId,
          type: "expense",
          amount: snapshot.converted_amount_ngn,
          date: paidAt.slice(0, 10),
          description: lockedOccurrence.title,
          category: lockedOccurrence.category,
        });

        const settlement = settleRecurringExpenseOccurrence(
          lockedRule,
          lockedOccurrence,
          {
            action: "paid",
            linked_transaction_id: tx.id,
            paid_at: paidAt,
          }
        );
        if (!settlement.available || !settlement.updated_rule) {
          throw new Stage4ConflictError("Recurring settlement transition failed.");
        }

        const settledRow = await markUpcomingExpensePaidRow(
          client,
          userId,
          lockedOccurrence.id,
          {
            linked_transaction_id: tx.id,
            paid_fx_rate_to_ngn: snapshot.fx_rate_to_ngn,
            paid_amount_ngn: snapshot.converted_amount_ngn,
            fx_source: snapshot.fx_source,
            fx_captured_at: snapshot.fx_captured_at,
            paid_at: paidAt,
          }
        );
        if (!settledRow) {
          throw new Stage4ConflictError(
            "Recurring occurrence is no longer pending.",
            "occurrence_already_settled"
          );
        }

        const scheduleResult = await this.advanceRuleScheduleAndMaterializeNext(
          client,
          userId,
          lockedRule,
          lockedOccurrence,
          settlement.should_generate_next_occurrence
            ? settlement.next_occurrence_due_date
            : null,
          settlement.reached_end_date
        );

        return {
          action: "paid",
          occurrence: settledRow,
          transaction: {
            id: tx.id,
            user_id: tx.user_id,
            type: "expense",
            amount: tx.amount,
            date: tx.date,
            description: tx.description,
            category: tx.category,
          },
          rule: scheduleResult.updatedRule,
          next_occurrence: scheduleResult.nextOccurrence,
          reached_end_date: scheduleResult.reachedEndDate,
          creates_financial_transaction: true,
          affects_safe_to_spend: true,
        };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  private async advanceRuleScheduleAndMaterializeNext(
    client: DbQueryClient,
    userId: number,
    lockedRule: RecurringExpenseRule,
    lockedOccurrence: UpcomingExpense,
    proposedNextDueDate: string | null,
    proposedReachedEndDate: boolean
  ): Promise<{
    updatedRule: RecurringExpenseRule;
    nextOccurrence: UpcomingExpense | null;
    reachedEndDate: boolean;
  }> {
    // When settling an older pending occurrence whose due_date trails an already-advanced
    // rule.next_due_date (for instance after pause -> resume skipped a gap), preserve the
    // rule's forward cursor and do NOT backfill intermediate missed cycles.
    if (lockedOccurrence.due_date < lockedRule.next_due_date) {
      const existingAtCursor = await findOccurrenceByRuleAndDueDate(
        client,
        userId,
        lockedRule.id,
        lockedRule.next_due_date
      );
      let nextOccurrence: UpcomingExpense | null = null;
      if (!existingAtCursor) {
        const res = await insertRecurringOccurrenceIfAbsent(client, {
          user_id: userId,
          recurrence_rule_id: lockedRule.id,
          title: lockedRule.title,
          category: lockedRule.category,
          amount: lockedRule.amount,
          currency: lockedRule.currency,
          due_date: lockedRule.next_due_date,
          notes: lockedRule.notes,
        });
        nextOccurrence = res.occurrence;
      } else if (existingAtCursor.status === "pending") {
        nextOccurrence = existingAtCursor;
      }
      return {
        updatedRule: lockedRule,
        nextOccurrence,
        reachedEndDate: false,
      };
    }

    if (proposedReachedEndDate || !proposedNextDueDate) {
      const updatedRule = await updateRecurringRuleRow(
        client,
        userId,
        lockedRule.id,
        {
          next_due_date: lockedOccurrence.due_date,
          is_active: false,
        }
      );
      return {
        updatedRule: updatedRule ?? {
          ...lockedRule,
          next_due_date: lockedOccurrence.due_date,
          is_active: false,
        },
        nextOccurrence: null,
        reachedEndDate: true,
      };
    }

    // Advance past any pre-existing settled/cancelled occurrences until finding an
    // unsettled slot (either absent or pending) or reaching end_date.
    let candidate: string | null = proposedNextDueDate;
    let lastValidDate = lockedOccurrence.due_date;
    let safetyCounter = 0;
    const MAX_SCHEDULE_SCAN = 2000;

    while (candidate !== null) {
      const existingAtCandidate = await findOccurrenceByRuleAndDueDate(
        client,
        userId,
        lockedRule.id,
        candidate
      );
      if (!existingAtCandidate || existingAtCandidate.status === "pending") {
        break;
      }

      if (safetyCounter >= MAX_SCHEDULE_SCAN) {
        throw new Stage4UnprocessableError(
          "Recurring rule could not find an unsettled future occurrence within the supported scheduling horizon.",
          "inactive_rule"
        );
      }
      safetyCounter += 1;
      lastValidDate = candidate;

      const step = calculateNextRecurrenceDate(lockedRule, candidate);
      if (!step.available || !step.next_due_date) {
        candidate = null;
        break;
      }
      candidate = step.next_due_date;
    }

    if (candidate === null) {
      const updatedRule = await updateRecurringRuleRow(
        client,
        userId,
        lockedRule.id,
        {
          next_due_date: lastValidDate,
          is_active: false,
        }
      );
      return {
        updatedRule: updatedRule ?? {
          ...lockedRule,
          next_due_date: lastValidDate,
          is_active: false,
        },
        nextOccurrence: null,
        reachedEndDate: true,
      };
    }

    const updatedRule = await updateRecurringRuleRow(
      client,
      userId,
      lockedRule.id,
      {
        next_due_date: candidate,
        is_active: true,
      }
    );
    const nextRes = await insertRecurringOccurrenceIfAbsent(client, {
      user_id: userId,
      recurrence_rule_id: lockedRule.id,
      title: lockedRule.title,
      category: lockedRule.category,
      amount: lockedRule.amount,
      currency: lockedRule.currency,
      due_date: candidate,
      notes: lockedRule.notes,
    });
    return {
      updatedRule: updatedRule ?? {
        ...lockedRule,
        next_due_date: candidate,
        is_active: true,
      },
      nextOccurrence: nextRes.occurrence,
      reachedEndDate: false,
    };
  }

  async createRecurringRule(
    userId: number,
    input: ValidatedCreateRecurringRuleInput
  ): Promise<CreateRecurringRuleResult> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const rule = await insertRecurringRuleRow(client, {
          user_id: userId,
          title: input.title,
          category: input.category,
          amount: input.amount,
          currency: input.currency,
          frequency: input.frequency,
          interval_count: input.interval_count,
          anchor_day: input.anchor_day,
          next_due_date: input.next_due_date,
          end_date: input.end_date,
          is_active: true,
          notes: input.notes,
        });

        let initialOccurrence: UpcomingExpense | null = null;
        if (input.create_initial_occurrence) {
          const res = await insertRecurringOccurrenceIfAbsent(client, {
            user_id: userId,
            recurrence_rule_id: rule.id,
            title: rule.title,
            category: rule.category,
            amount: rule.amount,
            currency: rule.currency,
            due_date: rule.next_due_date,
            notes: rule.notes,
          });
          initialOccurrence = res.occurrence;
        }

        return { rule, initial_occurrence: initialOccurrence };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async listRecurringRules(
    userId: number,
    filters: { isActive?: boolean } = {}
  ): Promise<RecurringExpenseRule[]> {
    try {
      return await listRecurringRulesByUser(this.db, userId, filters);
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  async getRecurringRule(
    userId: number,
    ruleId: number
  ): Promise<{ rule: RecurringExpenseRule; occurrences: UpcomingExpense[] }> {
    try {
      const rule = await findRecurringRuleById(this.db, userId, ruleId);
      if (!rule) {
        throw new Stage4NotFoundError("Recurring expense rule not found");
      }
      const occurrences = await listOccurrencesByRule(this.db, userId, ruleId);
      return { rule, occurrences };
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  /**
   * Edit future settings on a recurring rule. Historical and already-materialized
   * occurrences are never overwritten retroactively.
   */
  async updateRecurringRule(
    userId: number,
    ruleId: number,
    patch: ValidatedUpdateRecurringRuleInput
  ): Promise<RecurringExpenseRule> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const existing = await findRecurringRuleById(client, userId, ruleId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Recurring expense rule not found");
        }

        const effectiveFrequency = patch.frequency ?? existing.frequency;
        const effectiveNextDue = patch.next_due_date ?? existing.next_due_date;
        const effectiveEndDate =
          patch.end_date !== undefined ? patch.end_date : existing.end_date;

        let effectiveAnchorDay =
          patch.anchor_day !== undefined ? patch.anchor_day : existing.anchor_day;

        if (!isCalendarAnchorFrequency(effectiveFrequency)) {
          if (patch.anchor_day !== undefined && patch.anchor_day !== null) {
            throw new Stage4ValidationError(
              "anchor_day must be null or omitted for weekly and biweekly frequencies"
            );
          }
          effectiveAnchorDay = null;
        } else if (effectiveAnchorDay === null) {
          const parsedNext = parseStrictCanonicalDate(effectiveNextDue);
          if (!parsedNext) {
            throw new Stage4ValidationError("Invalid next_due_date");
          }
          effectiveAnchorDay = parsedNext.day;
        }

        if (effectiveEndDate !== null && effectiveEndDate < effectiveNextDue) {
          throw new Stage4ValidationError(
            "end_date must be on or after next_due_date"
          );
        }

        const updated = await updateRecurringRuleRow(client, userId, ruleId, {
          ...patch,
          anchor_day: effectiveAnchorDay,
        });
        if (!updated) {
          throw new Stage4NotFoundError("Recurring expense rule not found");
        }
        return updated;
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  /**
   * Pause a recurring rule cleanly while keeping existing pending occurrences untouched.
   */
  async pauseRecurringRule(
    userId: number,
    ruleId: number
  ): Promise<RecurringExpenseRule> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const existing = await findRecurringRuleById(client, userId, ruleId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Recurring expense rule not found");
        }

        const updated = await updateRecurringRuleRow(client, userId, ruleId, {
          is_active: false,
        });
        if (!updated) {
          throw new Stage4NotFoundError("Recurring expense rule not found");
        }
        return updated;
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }

  /**
   * Resume a recurring rule without generating false historical backfill cycles.
   * Advances next_due_date strictly in memory to the first future/current date >= reference_date,
   * and idempotently materializes at most that single upcoming pending occurrence.
   */
  async resumeRecurringRule(
    userId: number,
    ruleId: number,
    options: { next_due_date?: string; reference_date?: string } = {}
  ): Promise<ResumeRecurringRuleResult> {
    try {
      return await withDatabaseTransaction(this.db, async (client: DbQueryClient) => {
        const existing = await findRecurringRuleById(client, userId, ruleId, {
          forUpdate: true,
        });
        if (!existing) {
          throw new Stage4NotFoundError("Recurring expense rule not found");
        }

        const refDateStr =
          options.reference_date ?? new Date().toISOString().slice(0, 10);
        const parsedRef = parseStrictCanonicalDate(refDateStr);
        if (!parsedRef) {
          throw new Stage4ValidationError(
            "reference_date must be a valid YYYY-MM-DD calendar date"
          );
        }

        let targetDueDate: string;
        if (options.next_due_date !== undefined) {
          const parsedExplicit = parseStrictCanonicalDate(options.next_due_date);
          if (!parsedExplicit) {
            throw new Stage4ValidationError(
              "next_due_date must be a valid YYYY-MM-DD calendar date"
            );
          }
          if (
            existing.end_date !== null &&
            parsedExplicit.key > existing.end_date
          ) {
            throw new Stage4UnprocessableError(
              "Cannot resume recurring rule with next_due_date after end_date.",
              "inactive_rule"
            );
          }
          const existingAtExplicit = await findOccurrenceByRuleAndDueDate(
            client,
            userId,
            ruleId,
            parsedExplicit.key
          );
          if (existingAtExplicit && existingAtExplicit.status !== "pending") {
            throw new Stage4ConflictError(
              `Cannot resume recurring rule on ${parsedExplicit.key} because an occurrence with status '${existingAtExplicit.status}' already exists for that date.`,
              "duplicate_occurrence"
            );
          }
          targetDueDate = parsedExplicit.key;
        } else {
          // Walk in memory without inserting missed cycles when resuming after a gap,
          // skipping past reference_date and any already-settled/cancelled dates.
          let cursor = existing.next_due_date;
          const activeView: RecurringExpenseRule = {
            ...existing,
            is_active: true,
          };

          if (existing.end_date !== null && cursor > existing.end_date) {
            throw new Stage4UnprocessableError(
              "Recurring rule has already reached its end_date; extend end_date to resume.",
              "inactive_rule"
            );
          }

          const MAX_RESUME_ITERATIONS = 2000;
          let safetyCounter = 0;
          while (true) {
            let shouldAdvance = cursor < parsedRef.key;
            if (!shouldAdvance) {
              const existingAtCursor = await findOccurrenceByRuleAndDueDate(
                client,
                userId,
                ruleId,
                cursor
              );
              if (existingAtCursor && existingAtCursor.status !== "pending") {
                shouldAdvance = true;
              }
            }

            if (!shouldAdvance) {
              break;
            }

            if (safetyCounter >= MAX_RESUME_ITERATIONS) {
              throw new Stage4UnprocessableError(
                "Recurring rule could not find a resumable occurrence within the supported scheduling horizon; provide an explicit next_due_date.",
                "inactive_rule"
              );
            }
            safetyCounter += 1;

            const nextStep = calculateNextRecurrenceDate(activeView, cursor);
            if (!nextStep.available || !nextStep.next_due_date) {
              throw new Stage4UnprocessableError(
                "Recurring rule has no remaining scheduled occurrences before its end_date; extend end_date to resume.",
                "inactive_rule"
              );
            }
            cursor = nextStep.next_due_date;
          }
          targetDueDate = cursor;
        }

        const updatedRule = await updateRecurringRuleRow(client, userId, ruleId, {
          is_active: true,
          next_due_date: targetDueDate,
        });
        if (!updatedRule) {
          throw new Stage4NotFoundError("Recurring expense rule not found");
        }

        const ensureRes = await insertRecurringOccurrenceIfAbsent(client, {
          user_id: userId,
          recurrence_rule_id: updatedRule.id,
          title: updatedRule.title,
          category: updatedRule.category,
          amount: updatedRule.amount,
          currency: updatedRule.currency,
          due_date: updatedRule.next_due_date,
          notes: updatedRule.notes,
        });

        return {
          rule: updatedRule,
          occurrence: ensureRes.occurrence,
          occurrence_created: ensureRes.created,
        };
      });
    } catch (err) {
      rethrowStage4Error(err);
    }
  }
}
