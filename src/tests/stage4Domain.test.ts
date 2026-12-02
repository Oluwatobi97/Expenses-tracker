import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RecurringExpenseRule,
  SavingsGoal,
  SavingsGoalContribution,
  UpcomingExpense,
} from "../types/index.js";
import {
  calculateContributionBalance,
  calculateGoalProgress,
  calculateGoalSuggestedMonthlyContribution,
  calculateSuggestedMonthlyContribution,
  convertGoalCurrencyAmount,
  parseCanonicalGoalDate,
  summarizeSavingsGoalsByCurrency,
  validateGoalWithdrawal,
} from "../utils/savingsGoals.js";
import {
  DUE_SOON_THRESHOLD_DAYS,
  calculateMonthlyCommitments,
  calculateNextRecurrenceDate,
  calculateUpcomingExpenseDueStatus,
  generateRecurrenceSchedule,
  parseStrictCanonicalDate,
} from "../utils/upcomingExpenses.js";

function makeGoal(
  overrides: Partial<SavingsGoal> & {
    id: number;
    target_amount: number;
  }
): SavingsGoal {
  return {
    user_id: 1,
    name: `Goal ${overrides.id}`,
    category: "Emergency Fund",
    currency: "NGN",
    target_date: null,
    status: "active",
    notes: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeContribution(
  overrides: Partial<SavingsGoalContribution> & {
    id: number;
    goal_id: number;
    entry_type: SavingsGoalContribution["entry_type"];
    amount: number;
  }
): SavingsGoalContribution {
  return {
    user_id: 1,
    occurred_on: "2026-11-10",
    note: null,
    linked_transaction_id: null,
    created_at: "2026-11-10T10:00:00.000Z",
    ...overrides,
  };
}

function makeUpcomingExpense(
  overrides: Partial<UpcomingExpense> & {
    id: number;
    due_date: string;
    amount: number;
  }
): UpcomingExpense {
  return {
    user_id: 1,
    recurrence_rule_id: null,
    title: `Bill ${overrides.id}`,
    category: "Utilities",
    currency: "NGN",
    status: "pending",
    linked_transaction_id: null,
    paid_at: null,
    notes: null,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRule(
  overrides: Partial<RecurringExpenseRule> & {
    frequency: RecurringExpenseRule["frequency"];
    next_due_date: string;
  }
): RecurringExpenseRule {
  return {
    id: 1,
    user_id: 1,
    title: "Recurring Bill",
    category: "Housing",
    amount: 50000,
    currency: "NGN",
    interval_count: 1,
    anchor_day: null,
    end_date: null,
    is_active: true,
    notes: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Stage 4 Domain — Savings Goals", () => {
  describe("contribution balance & goal progress", () => {
    it("1. handles an empty contribution ledger cleanly", () => {
      const balance = calculateContributionBalance([]);
      assert.equal(balance.available, true);
      assert.equal(balance.current_amount, 0);
      assert.equal(balance.total_deposits, 0);
      assert.equal(balance.total_withdrawals, 0);
      assert.equal(balance.contribution_count, 0);

      const goal = makeGoal({ id: 1, target_amount: 100000 });
      const progress = calculateGoalProgress(goal, []);
      assert.equal(progress.available, true);
      assert.equal(progress.current_amount, 0);
      assert.equal(progress.remaining_to_target, 100000);
      assert.equal(progress.progress_percentage, 0);
      assert.equal(progress.is_goal_reached, false);
      assert.equal(progress.contribution_count, 0);
    });

    it("2. calculates multiple deposits accurately and isolates by goal_id", () => {
      const entries: SavingsGoalContribution[] = [
        makeContribution({ id: 1, goal_id: 1, entry_type: "deposit", amount: 15000 }),
        makeContribution({ id: 2, goal_id: 1, entry_type: "deposit", amount: 25000 }),
        makeContribution({ id: 3, goal_id: 2, entry_type: "deposit", amount: 99999 }),
      ];

      const balance = calculateContributionBalance(entries, 1);
      assert.equal(balance.available, true);
      assert.equal(balance.total_deposits, 40000);
      assert.equal(balance.total_withdrawals, 0);
      assert.equal(balance.current_amount, 40000);
      assert.equal(balance.contribution_count, 2);
      assert.equal(balance.deposit_count, 2);
    });

    it("3 & 4. calculates multiple withdrawals and net deposit-minus-withdrawal balance", () => {
      const entries: SavingsGoalContribution[] = [
        makeContribution({ id: 1, goal_id: 1, entry_type: "deposit", amount: 50000 }),
        makeContribution({ id: 2, goal_id: 1, entry_type: "deposit", amount: 25000 }),
        makeContribution({ id: 3, goal_id: 1, entry_type: "withdrawal", amount: 10000 }),
        makeContribution({ id: 4, goal_id: 1, entry_type: "withdrawal", amount: 5000 }),
      ];

      const balance = calculateContributionBalance(entries, 1);
      assert.equal(balance.available, true);
      assert.equal(balance.total_deposits, 75000);
      assert.equal(balance.total_withdrawals, 15000);
      assert.equal(balance.current_amount, 60000);
      assert.equal(balance.contribution_count, 4);
      assert.equal(balance.withdrawal_count, 2);
    });

    it("prevents negative goal balances when corrupted ledger withdrawals exceed deposits", () => {
      const corrupted: SavingsGoalContribution[] = [
        makeContribution({ id: 1, goal_id: 1, entry_type: "deposit", amount: 100 }),
        makeContribution({ id: 2, goal_id: 1, entry_type: "withdrawal", amount: 150 }),
      ];

      const balance = calculateContributionBalance(corrupted, 1);
      assert.equal(balance.available, false);
      assert.equal(balance.current_amount, 0);
      assert.equal(balance.unavailable_reason, "withdrawals_exceed_deposits");

      const goal = makeGoal({ id: 1, target_amount: 500 });
      const progress = calculateGoalProgress(goal, corrupted);
      assert.equal(progress.available, false);
      assert.equal(progress.current_amount, 0);
      assert.equal(progress.progress_percentage, null);
      assert.equal(progress.unavailable_reason, "withdrawals_exceed_deposits");
    });

    it("9. preserves decimal/minor-unit precision without IEEE-754 float drift", () => {
      const entries: SavingsGoalContribution[] = [
        makeContribution({ id: 1, goal_id: 1, entry_type: "deposit", amount: 0.1 }),
        makeContribution({ id: 2, goal_id: 1, entry_type: "deposit", amount: 0.2 }),
        makeContribution({ id: 3, goal_id: 1, entry_type: "deposit", amount: 19.99 }),
        makeContribution({ id: 4, goal_id: 1, entry_type: "withdrawal", amount: 0.29 }),
      ];

      const balance = calculateContributionBalance(entries, 1);
      assert.equal(balance.available, true);
      assert.equal(balance.total_deposits, 20.29);
      assert.equal(balance.total_withdrawals, 0.29);
      assert.equal(balance.current_amount, 20);
    });

    it("10, 11, 12, 13, 14. computes remaining target and unclamped progress percentages (<100%, 100%, >100%)", () => {
      const goal = makeGoal({ id: 10, target_amount: 1000, status: "active" });

      const under = calculateGoalProgress(goal, [
        makeContribution({ id: 1, goal_id: 10, entry_type: "deposit", amount: 250 }),
      ]);
      assert.equal(under.remaining_to_target, 750);
      assert.equal(under.progress_percentage, 25);
      assert.equal(under.is_goal_reached, false);

      const exact = calculateGoalProgress(goal, [
        makeContribution({ id: 1, goal_id: 10, entry_type: "deposit", amount: 1000 }),
      ]);
      assert.equal(exact.remaining_to_target, 0);
      assert.equal(exact.progress_percentage, 100);
      assert.equal(exact.is_goal_reached, true);

      const over = calculateGoalProgress(goal, [
        makeContribution({ id: 1, goal_id: 10, entry_type: "deposit", amount: 1250 }),
      ]);
      assert.equal(over.remaining_to_target, 0);
      assert.equal(over.progress_percentage, 125);
      assert.equal(over.is_goal_reached, true);
    });

    it("distinguishes archived goals cleanly", () => {
      const archived = makeGoal({ id: 5, target_amount: 500, status: "archived" });
      const progress = calculateGoalProgress(archived, []);
      assert.equal(progress.is_archived, true);
      assert.equal(progress.available, true);
    });
  });

  describe("withdrawal validation", () => {
    it("5. accepts withdrawal equal to the exact current balance", () => {
      const result = validateGoalWithdrawal(125.45, 125.45);
      assert.equal(result.valid, true);
      assert.equal(result.requested_amount, 125.45);
      assert.equal(result.available_balance, 125.45);
      assert.equal(result.remaining_balance_after, 0);
      assert.equal(result.error_code, null);
    });

    it("6. rejects withdrawal exceeding current balance with minor-unit precision", () => {
      const result = validateGoalWithdrawal(100.01, 100);
      assert.equal(result.valid, false);
      assert.equal(result.error_code, "exceeds_balance");
      assert.equal(result.remaining_balance_after, null);
    });

    it("7. rejects zero withdrawal", () => {
      const result = validateGoalWithdrawal(0, 500);
      assert.equal(result.valid, false);
      assert.equal(result.error_code, "non_positive_amount");
    });

    it("8. rejects negative withdrawal", () => {
      const result = validateGoalWithdrawal(-50, 500);
      assert.equal(result.valid, false);
      assert.equal(result.error_code, "non_positive_amount");
    });

    it("rejects withdrawals on archived goals or malformed inputs", () => {
      const archived = validateGoalWithdrawal(50, 500, { goalStatus: "archived" });
      assert.equal(archived.valid, false);
      assert.equal(archived.error_code, "goal_archived");

      const invalidAmt = validateGoalWithdrawal("abc", 500);
      assert.equal(invalidAmt.valid, false);
      assert.equal(invalidAmt.error_code, "invalid_amount");

      const subCent = validateGoalWithdrawal(0.001, 500);
      assert.equal(subCent.valid, false);
      assert.equal(subCent.error_code, "non_positive_amount");
    });
  });

  describe("suggested monthly contribution estimate", () => {
    it("14. returns unavailable when remaining target is zero", () => {
      const res = calculateSuggestedMonthlyContribution({
        targetAmount: 1000,
        currentAmount: 1000,
        currency: "NGN",
        targetDate: "2026-12-31",
        referenceDate: "2026-11-26",
      });
      assert.equal(res.available, false);
      assert.equal(res.is_estimate, true);
      assert.equal(res.remaining_to_target, 0);
      assert.equal(res.unavailable_reason, "goal_already_reached");
    });

    it("15. handles same-month target dates without division by zero", () => {
      const res = calculateSuggestedMonthlyContribution({
        targetAmount: 1000,
        currentAmount: 400,
        currency: "USD",
        targetDate: "2026-11-30",
        referenceDate: "2026-11-26",
      });
      assert.equal(res.available, true);
      assert.equal(res.is_estimate, true);
      assert.equal(res.remaining_to_target, 600);
      assert.equal(res.remaining_months, 1);
      assert.equal(res.suggested_monthly_amount, 600);

      // Even on the exact target day itself
      const sameDay = calculateSuggestedMonthlyContribution({
        targetAmount: 500,
        currentAmount: 200,
        currency: "USD",
        targetDate: "2026-11-26",
        referenceDate: "2026-11-26",
      });
      assert.equal(sameDay.available, true);
      assert.equal(sameDay.remaining_months, 1);
      assert.equal(sameDay.suggested_monthly_amount, 300);
    });

    it("16. calculates future target date monthly contribution accurately", () => {
      const res = calculateSuggestedMonthlyContribution({
        targetAmount: 12000,
        currentAmount: 3000,
        currency: "NGN",
        targetDate: "2027-08-26",
        referenceDate: "2026-11-26",
      });
      assert.equal(res.available, true);
      assert.equal(res.remaining_to_target, 9000);
      assert.equal(res.remaining_months, 9);
      assert.equal(res.suggested_monthly_amount, 1000);
    });

    it("17. handles invalid target dates and non-calendar dates cleanly", () => {
      assert.equal(parseCanonicalGoalDate("2026-02-30"), null);
      assert.equal(parseCanonicalGoalDate("2025-02-29"), null);
      assert.notEqual(parseCanonicalGoalDate("2024-02-29"), null);

      const invalid = calculateSuggestedMonthlyContribution({
        targetAmount: 1000,
        currentAmount: 0,
        currency: "NGN",
        targetDate: "2026-02-30",
        referenceDate: "2026-11-26",
      });
      assert.equal(invalid.available, false);
      assert.equal(invalid.unavailable_reason, "invalid_target_date");

      const missing = calculateSuggestedMonthlyContribution({
        targetAmount: 1000,
        currentAmount: 0,
        currency: "NGN",
        targetDate: null,
        referenceDate: "2026-11-26",
      });
      assert.equal(missing.available, false);
      assert.equal(missing.unavailable_reason, "missing_target_date");
    });

    it("18. handles past target dates cleanly", () => {
      const goal = makeGoal({
        id: 1,
        target_amount: 5000,
        target_date: "2026-10-31",
      });
      const res = calculateGoalSuggestedMonthlyContribution(
        goal,
        [makeContribution({ id: 1, goal_id: 1, entry_type: "deposit", amount: 1000 })],
        "2026-11-26"
      );
      assert.equal(res.available, false);
      assert.equal(res.remaining_to_target, 4000);
      assert.equal(res.suggested_monthly_amount, null);
      assert.equal(res.unavailable_reason, "past_target_date");
    });
  });

  describe("currency isolation & explicit FX handling", () => {
    it("19. does not combine different currencies together", () => {
      const goals: SavingsGoal[] = [
        makeGoal({ id: 1, target_amount: 1000, currency: "USD" }),
        makeGoal({ id: 2, target_amount: 500000, currency: "NGN" }),
        makeGoal({ id: 3, target_amount: 200, currency: "USD" }),
      ];
      const contributions: SavingsGoalContribution[] = [
        makeContribution({ id: 1, goal_id: 1, entry_type: "deposit", amount: 300 }),
        makeContribution({ id: 2, goal_id: 2, entry_type: "deposit", amount: 100000 }),
      ];

      const summary = summarizeSavingsGoalsByCurrency(goals, contributions);
      assert.equal(summary.has_multiple_currencies, true);
      assert.deepEqual(
        summary.by_currency.map((b) => ({
          currency: b.currency,
          total_target: b.total_target,
          total_current: b.total_current,
          total_remaining: b.total_remaining,
        })),
        [
          {
            currency: "NGN",
            total_target: 500000,
            total_current: 100000,
            total_remaining: 400000,
          },
          {
            currency: "USD",
            total_target: 1200,
            total_current: 300,
            total_remaining: 900,
          },
        ]
      );
      assert.equal(summary.total_target_converted, null);
    });

    it("20. handles missing conversion rates explicitly and never defaults to 1", () => {
      const missingSingle = convertGoalCurrencyAmount(100, "USD", "NGN", {});
      assert.equal(missingSingle.available, false);
      assert.equal(missingSingle.amount, null);
      assert.equal(missingSingle.unavailable_reason, "missing_exchange_rate");

      const goals: SavingsGoal[] = [
        makeGoal({ id: 1, target_amount: 100, currency: "USD" }),
        makeGoal({ id: 2, target_amount: 50000, currency: "NGN" }),
      ];

      const missingAggregate = summarizeSavingsGoalsByCurrency(goals, [], {
        displayCurrency: "NGN",
      });
      assert.equal(missingAggregate.conversion_unavailable, true);
      assert.equal(missingAggregate.unavailable_reason, "missing_exchange_rate");
      assert.equal(missingAggregate.total_target_converted, null);

      const resolvedAggregate = summarizeSavingsGoalsByCurrency(goals, [], {
        displayCurrency: "NGN",
        ratesByBase: { USD: { NGN: 1600 } },
      });
      assert.equal(resolvedAggregate.conversion_unavailable, false);
      assert.equal(resolvedAggregate.total_target_converted, 210000);
    });
  });
});

describe("Stage 4 Domain — Upcoming Expenses & Recurrence", () => {
  describe("due status classification", () => {
    it("1. identifies expense due today", () => {
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-11-26", amount: 1000 }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "due_today");
      assert.equal(res.days_until_due, 0);
      assert.equal(res.is_due_today, true);
      assert.equal(res.is_overdue, false);
      assert.equal(res.is_due_soon, false);
    });

    it("2. identifies expense due tomorrow as due_soon", () => {
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-11-27", amount: 1000 }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "due_soon");
      assert.equal(res.days_until_due, 1);
      assert.equal(res.is_due_soon, true);
    });

    it("3. identifies expense due in 7 days as due_soon (inclusive threshold)", () => {
      assert.equal(DUE_SOON_THRESHOLD_DAYS, 7);
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-12-03", amount: 1000 }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "due_soon");
      assert.equal(res.days_until_due, 7);
      assert.equal(res.is_due_soon, true);
    });

    it("4. identifies expense due in 8 days as upcoming", () => {
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-12-04", amount: 1000 }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "upcoming");
      assert.equal(res.days_until_due, 8);
      assert.equal(res.is_due_soon, false);
    });

    it("5. identifies overdue pending expense", () => {
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-11-20", amount: 1000 }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "overdue");
      assert.equal(res.days_until_due, -6);
      assert.equal(res.is_overdue, true);
    });

    it("6. paid status takes precedence over past due date", () => {
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({
          id: 1,
          due_date: "2026-10-01",
          amount: 1000,
          status: "paid",
        }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "paid");
      assert.equal(res.is_overdue, false);
    });

    it("7. cancelled status takes precedence over past due date", () => {
      const res = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({
          id: 1,
          due_date: "2026-10-01",
          amount: 1000,
          status: "cancelled",
        }),
        "2026-11-26"
      );
      assert.equal(res.available, true);
      assert.equal(res.display_state, "cancelled");
      assert.equal(res.is_overdue, false);
    });

    it("12. rejects invalid dates cleanly without throwing", () => {
      assert.equal(parseStrictCanonicalDate("2026-02-29"), null);
      assert.equal(parseStrictCanonicalDate("2026-11-26T00:00:00Z"), null);

      const badDue = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-04-31", amount: 1000 }),
        "2026-11-26"
      );
      assert.equal(badDue.available, false);
      assert.equal(badDue.unavailable_reason, "invalid_due_date");

      const badRef = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-11-28", amount: 1000 }),
        "not-a-date"
      );
      assert.equal(badRef.available, false);
      assert.equal(badRef.unavailable_reason, "invalid_reference_date");
    });
  });

  describe("monthly commitments", () => {
    const sampleExpenses: UpcomingExpense[] = [
      makeUpcomingExpense({ id: 1, due_date: "2026-11-28", amount: 10000, status: "pending", currency: "NGN" }),
      makeUpcomingExpense({ id: 2, due_date: "2026-11-10", amount: 5000.25, status: "pending", currency: "NGN" }),
      makeUpcomingExpense({ id: 3, due_date: "2026-10-25", amount: 3000, status: "pending", currency: "NGN" }),
      makeUpcomingExpense({ id: 4, due_date: "2026-11-15", amount: 8000, status: "paid", currency: "NGN" }),
      makeUpcomingExpense({ id: 5, due_date: "2026-11-20", amount: 4000, status: "cancelled", currency: "NGN" }),
      makeUpcomingExpense({ id: 6, due_date: "2026-12-05", amount: 12000, status: "pending", currency: "NGN" }),
      makeUpcomingExpense({ id: 7, due_date: "2026-11-29", amount: 50, status: "pending", currency: "USD" }),
    ];

    it("8 & 10. calculates current-month pending total and excludes paid/cancelled/future-month items", () => {
      const summary = calculateMonthlyCommitments(sampleExpenses, {
        monthKey: "2026-11",
        includeOverdue: false,
      });
      assert.equal(summary.available, true);
      assert.equal(summary.has_multiple_currencies, true);

      const ngn = summary.totals_by_currency.find((c) => c.currency === "NGN");
      assert.deepEqual(ngn, {
        currency: "NGN",
        total_amount: 15000.25,
        current_month_pending_amount: 15000.25,
        overdue_pending_amount: 0,
        expense_count: 2,
        current_month_count: 2,
        overdue_count: 0,
      });
    });

    it("9. includes prior-month overdue pending expenses only when includeOverdue is true", () => {
      const summary = calculateMonthlyCommitments(sampleExpenses, {
        monthKey: "2026-11",
        includeOverdue: true,
        referenceDate: "2026-11-26",
      });
      const ngn = summary.totals_by_currency.find((c) => c.currency === "NGN");
      assert.deepEqual(ngn, {
        currency: "NGN",
        total_amount: 18000.25,
        current_month_pending_amount: 15000.25,
        overdue_pending_amount: 3000,
        expense_count: 3,
        current_month_count: 2,
        overdue_count: 1,
      });
    });

    it("11. separates multiple currencies and rejects implicit conversion when FX rate is missing", () => {
      const withoutRate = calculateMonthlyCommitments(sampleExpenses, {
        monthKey: "2026-11",
        displayCurrency: "NGN",
      });
      assert.equal(withoutRate.has_multiple_currencies, true);
      assert.equal(withoutRate.conversion_unavailable, true);
      assert.equal(withoutRate.converted_total_amount, null);
      assert.equal(withoutRate.conversion_unavailable_reason, "missing_exchange_rate");

      const withRate = calculateMonthlyCommitments(sampleExpenses, {
        monthKey: "2026-11",
        displayCurrency: "NGN",
        ratesByBase: { USD: { NGN: 1600 } },
      });
      assert.equal(withRate.conversion_unavailable, false);
      assert.equal(withRate.converted_total_amount, 95000.25);
    });

    it("12. skips invalid dates and tracks excluded_invalid_date_count", () => {
      const res = calculateMonthlyCommitments(
        [
          makeUpcomingExpense({ id: 1, due_date: "2026-02-30", amount: 500 }),
          makeUpcomingExpense({ id: 2, due_date: "2026-11-20", amount: 200 }),
        ],
        { monthKey: "2026-11" }
      );
      assert.equal(res.available, true);
      assert.equal(res.excluded_invalid_date_count, 1);
      assert.equal(res.totals_by_currency[0]?.total_amount, 200);
    });
  });

  describe("recurrence date calculation", () => {
    it("13. calculates weekly recurrence", () => {
      const res = calculateNextRecurrenceDate(
        makeRule({ frequency: "weekly", next_due_date: "2026-11-26" })
      );
      assert.equal(res.available, true);
      assert.equal(res.next_due_date, "2026-12-03");
    });

    it("14. calculates biweekly recurrence", () => {
      const res = calculateNextRecurrenceDate(
        makeRule({ frequency: "biweekly", next_due_date: "2026-11-26" })
      );
      assert.equal(res.available, true);
      assert.equal(res.next_due_date, "2026-12-10");
    });

    it("15. calculates monthly recurrence across year boundary", () => {
      const res = calculateNextRecurrenceDate(
        makeRule({ frequency: "monthly", next_due_date: "2026-12-15" })
      );
      assert.equal(res.available, true);
      assert.equal(res.next_due_date, "2027-01-15");
    });

    it("16. calculates quarterly recurrence", () => {
      const res = calculateNextRecurrenceDate(
        makeRule({ frequency: "quarterly", next_due_date: "2026-11-15" })
      );
      assert.equal(res.available, true);
      assert.equal(res.next_due_date, "2027-02-15");
    });

    it("17. calculates yearly recurrence", () => {
      const res = calculateNextRecurrenceDate(
        makeRule({ frequency: "yearly", next_due_date: "2026-06-10" })
      );
      assert.equal(res.available, true);
      assert.equal(res.next_due_date, "2027-06-10");
    });

    it("18. respects interval_count > 1 across frequencies", () => {
      const every3Weeks = calculateNextRecurrenceDate(
        makeRule({ frequency: "weekly", interval_count: 3, next_due_date: "2026-11-01" })
      );
      assert.equal(every3Weeks.next_due_date, "2026-11-22");

      const every2Months = calculateNextRecurrenceDate(
        makeRule({ frequency: "monthly", interval_count: 2, next_due_date: "2026-11-30", anchor_day: 30 })
      );
      assert.equal(every2Months.next_due_date, "2027-01-30");
    });

    it("19. clamps Jan 31 -> Feb 28 -> Mar 31 while preserving anchor_day", () => {
      const rule = makeRule({
        frequency: "monthly",
        anchor_day: 31,
        next_due_date: "2025-01-31",
      });
      const schedule = generateRecurrenceSchedule(rule, 4);
      assert.deepEqual(schedule, [
        "2025-01-31",
        "2025-02-28",
        "2025-03-31",
        "2025-04-30",
      ]);
    });

    it("20. handles leap-year Jan 31 -> Feb 29 -> Mar 31 and yearly Feb 29 clamping", () => {
      const leapMonthly = makeRule({
        frequency: "monthly",
        anchor_day: 31,
        next_due_date: "2024-01-31",
      });
      assert.deepEqual(generateRecurrenceSchedule(leapMonthly, 3), [
        "2024-01-31",
        "2024-02-29",
        "2024-03-31",
      ]);

      const leapYearly = makeRule({
        frequency: "yearly",
        anchor_day: 29,
        next_due_date: "2024-02-29",
      });
      assert.deepEqual(generateRecurrenceSchedule(leapYearly, 5), [
        "2024-02-29",
        "2025-02-28",
        "2026-02-28",
        "2027-02-28",
        "2028-02-29",
      ]);
    });

    it("21. handles May 31 -> Jun 30 -> Jul 31 and Mar 31 -> Apr 30 -> May 31 clamping", () => {
      const mayRule = makeRule({
        frequency: "monthly",
        anchor_day: 31,
        next_due_date: "2026-05-31",
      });
      assert.deepEqual(generateRecurrenceSchedule(mayRule, 3), [
        "2026-05-31",
        "2026-06-30",
        "2026-07-31",
      ]);

      const marRule = makeRule({
        frequency: "monthly",
        anchor_day: 31,
        next_due_date: "2026-03-31",
      });
      assert.deepEqual(generateRecurrenceSchedule(marRule, 3), [
        "2026-03-31",
        "2026-04-30",
        "2026-05-31",
      ]);
    });

    it("22 & 23. enforces inclusive end_date boundary and rejects dates past end_date", () => {
      const exactBoundaryRule = makeRule({
        frequency: "monthly",
        next_due_date: "2026-11-15",
        end_date: "2026-12-15",
      });
      const onEnd = calculateNextRecurrenceDate(exactBoundaryRule);
      assert.equal(onEnd.available, true);
      assert.equal(onEnd.next_due_date, "2026-12-15");

      const afterEnd = calculateNextRecurrenceDate(exactBoundaryRule, "2026-12-15");
      assert.equal(afterEnd.available, false);
      assert.equal(afterEnd.next_due_date, null);
      assert.equal(afterEnd.unavailable_reason, "exceeds_end_date");

      const alreadyPastEnd = calculateNextRecurrenceDate(
        makeRule({
          frequency: "monthly",
          next_due_date: "2027-01-15",
          end_date: "2026-12-15",
        })
      );
      assert.equal(alreadyPastEnd.available, false);
      assert.equal(alreadyPastEnd.unavailable_reason, "past_end_date");
    });

    it("24. does not shift dates across DST/timezone boundary months", () => {
      // Spanning US March DST transition (Mar 8) and November DST transition (Nov 1)
      const dstWeekly = makeRule({
        frequency: "weekly",
        next_due_date: "2026-03-01",
      });
      assert.deepEqual(generateRecurrenceSchedule(dstWeekly, 3), [
        "2026-03-01",
        "2026-03-08",
        "2026-03-15",
      ]);

      const novDue = calculateUpcomingExpenseDueStatus(
        makeUpcomingExpense({ id: 1, due_date: "2026-11-02", amount: 100 }),
        "2026-11-01"
      );
      assert.equal(novDue.days_until_due, 1);
      assert.equal(novDue.display_state, "due_soon");
    });
  });
});
