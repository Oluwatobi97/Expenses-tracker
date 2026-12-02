import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MonthlyBudget, Transaction } from "../types/index.js";
import {
  aggregateExpensesByCategory,
  calculateBudgetUtilization,
  calculateMonthlyBudgetSummary,
  calculateRemainingBudget,
  convertAmountWithExplicitRate,
  determineBudgetStatus,
  filterMonthlyExpenseTransactions,
  formatMonthLabel,
  getCategoryMatchKey,
  getCurrentMonthKey,
  identifyUnbudgetedCategories,
  isValidMonthKey,
  normalizeBudgetCategory,
  resolveCurrencyRate,
  shiftMonthKey,
} from "../utils/budgetPlan.js";

function makeTx(
  overrides: Partial<Transaction> & { amount: number; type: Transaction["type"] }
): Partial<Transaction> {
  return {
    id: "1",
    user_id: "1",
    date: "2026-11-15",
    description: "Test",
    created_at: "2026-11-15T10:00:00.000Z",
    updated_at: "2026-11-15T10:00:00.000Z",
    ...overrides,
  };
}

function makeBudget(
  overrides: Partial<MonthlyBudget> & {
    id: number;
    category: string;
    planned_amount: number;
  }
): MonthlyBudget {
  return {
    user_id: 1,
    month_key: "2026-11",
    currency: "NGN",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("budgetPlan calculation engine", () => {
  describe("month key helpers", () => {
    it("validates and gets current month keys accurately", () => {
      assert.equal(isValidMonthKey("2026-11"), true);
      assert.equal(isValidMonthKey("2026-01"), true);
      assert.equal(isValidMonthKey("2026-12"), true);
      assert.equal(isValidMonthKey("2026-13"), false);
      assert.equal(isValidMonthKey("2026-00"), false);
      assert.equal(isValidMonthKey("26-11"), false);
      assert.equal(isValidMonthKey(null), false);

      const ref = new Date(2026, 10, 26); // Nov 26, 2026 local
      assert.equal(getCurrentMonthKey(ref), "2026-11");
    });

    it("shifts across month boundaries and year transitions cleanly", () => {
      assert.equal(shiftMonthKey("2026-01", -1), "2025-12");
      assert.equal(shiftMonthKey("2026-12", 1), "2027-01");
      assert.equal(shiftMonthKey("2026-03", -1), "2026-02");
      assert.equal(shiftMonthKey("2026-11", 2), "2027-01");
      assert.equal(shiftMonthKey("invalid", 1), null);
      assert.equal(shiftMonthKey("2026-11", Number.NaN), null);
    });

    it("formats month labels without timezone shift", () => {
      assert.equal(formatMonthLabel("2026-01"), "January 2026");
      assert.equal(formatMonthLabel("2026-11"), "November 2026");
      assert.equal(formatMonthLabel("2025-12"), "December 2025");
      assert.equal(formatMonthLabel("bad-month"), "");
    });
  });

  describe("category normalization & expense filtering", () => {
    it("normalizes missing, blank, null, and whitespace-padded categories to Uncategorized or canonical names", () => {
      assert.equal(normalizeBudgetCategory(undefined), "Uncategorized");
      assert.equal(normalizeBudgetCategory(null), "Uncategorized");
      assert.equal(normalizeBudgetCategory(""), "Uncategorized");
      assert.equal(normalizeBudgetCategory("   "), "Uncategorized");
      assert.equal(normalizeBudgetCategory(123), "Uncategorized");
      assert.equal(normalizeBudgetCategory("  food "), "Food");
      assert.equal(normalizeBudgetCategory("emergency   fund"), "Emergency Fund");
      assert.equal(normalizeBudgetCategory("  Pet   Care  "), "Pet Care");
      assert.equal(getCategoryMatchKey("  FOOD  "), "food");
    });

    it("filters only expense transactions for the selected month and excludes income & savings", () => {
      const txs: Partial<Transaction>[] = [
        makeTx({ id: "1", type: "expense", amount: 100, date: "2026-11-01", category: "Food" }),
        makeTx({ id: "2", type: "income", amount: 5000, date: "2026-11-05", category: "Salary" }),
        makeTx({ id: "3", type: "savings", amount: 1000, date: "2026-11-10", category: "Emergency Fund" }),
        makeTx({ id: "4", type: "expense", amount: 250, date: "2026-10-31", category: "Food" }),
        makeTx({ id: "5", type: "expense", amount: 300, date: "2026-12-01", category: "Food" }),
        makeTx({ id: "6", type: "expense", amount: 50, date: "2026-11-30T23:59:59.000Z", category: "Utilities" }),
        makeTx({ id: "7", type: "expense", amount: -20, date: "2026-11-12", category: "Food" }),
      ];

      const filtered = filterMonthlyExpenseTransactions(txs, "2026-11");
      assert.deepEqual(
        filtered.map((t) => t.id),
        ["1", "6"]
      );
    });

    it("aggregates expenses directly by category (ignoring descriptions) with case-insensitive matching and minor-unit precision", () => {
      const txs: Partial<Transaction>[] = [
        makeTx({ type: "expense", amount: 0.1, description: "Salary bonus", category: "food" }),
        makeTx({ type: "expense", amount: 0.2, description: "Bus ticket", category: "  FOOD " }),
        makeTx({ type: "expense", amount: 50, description: "No cat 1", category: undefined }),
        makeTx({ type: "expense", amount: 25, description: "No cat 2", category: "   " }),
        makeTx({ type: "expense", amount: 100, description: "Custom", category: "Pet Care" }),
      ];

      const aggregated = aggregateExpensesByCategory(txs, "2026-11");
      assert.equal(aggregated.length, 3);

      const petCare = aggregated.find((c) => c.categoryKey === "pet care");
      const uncat = aggregated.find((c) => c.categoryKey === "uncategorized");
      const food = aggregated.find((c) => c.categoryKey === "food");

      assert.equal(petCare?.actualAmount, 100);
      assert.equal(uncat?.actualAmount, 75);
      assert.equal(uncat?.transactionCount, 2);
      assert.equal(food?.category, "Food");
      assert.equal(food?.actualAmount, 0.3);
      assert.equal(food?.transactionCount, 2);
    });
  });

  describe("remaining, utilization, and status thresholds", () => {
    it("calculates positive and negative remaining balances with minor-unit precision", () => {
      assert.equal(calculateRemainingBudget(100.3, 40.1), 60.2);
      assert.equal(calculateRemainingBudget(500, 650.25), -150.25);
    });

    it("calculates utilization accurately including >100% and handles zero planned safely", () => {
      assert.deepEqual(calculateBudgetUtilization(1000, 1500), {
        utilization: 150,
        isZeroPlannedWithSpend: false,
      });
      assert.deepEqual(calculateBudgetUtilization(1000, 799), {
        utilization: 79.9,
        isZeroPlannedWithSpend: false,
      });
      assert.deepEqual(calculateBudgetUtilization(0, 0), {
        utilization: 0,
        isZeroPlannedWithSpend: false,
      });

      const zeroWithSpend = calculateBudgetUtilization(0, 250);
      assert.equal(zeroWithSpend.utilization, null);
      assert.equal(zeroWithSpend.isZeroPlannedWithSpend, true);
      assert.equal(Number.isNaN(zeroWithSpend.utilization as any), false);
    });

    it("enforces exact status boundaries at 79.9%, 80%, 99.9%, and 100%", () => {
      assert.equal(determineBudgetStatus(1000, 799), "normal");
      assert.equal(determineBudgetStatus(10000, 7999), "normal");
      assert.equal(determineBudgetStatus(1000, 800), "approaching");
      assert.equal(determineBudgetStatus(1000, 999), "approaching");
      assert.equal(determineBudgetStatus(1000, 1000), "exceeded");
      assert.equal(determineBudgetStatus(1000, 1500), "exceeded");
      assert.equal(determineBudgetStatus(0, 0), "normal");
      assert.equal(determineBudgetStatus(0, 1), "exceeded");
    });
  });

  describe("unbudgeted categories & overall summary", () => {
    it("identifies unbudgeted categories sorted by spending descending and includes them in overall totals", () => {
      const budgets: MonthlyBudget[] = [
        makeBudget({ id: 1, category: "Food", planned_amount: 1000 }),
        makeBudget({ id: 2, category: "Housing", planned_amount: 2000 }),
        makeBudget({ id: 3, category: "Food", month_key: "2026-10", planned_amount: 9999 }),
      ];

      const txs: Partial<Transaction>[] = [
        makeTx({ type: "income", amount: 10000, category: "Salary" }),
        makeTx({ type: "savings", amount: 2500, category: "Retirement" }),
        makeTx({ type: "expense", amount: 800, category: "food" }),
        makeTx({ type: "expense", amount: 500, category: "Transportation" }),
        makeTx({ type: "expense", amount: 1200, category: "Utilities" }),
        makeTx({ type: "expense", amount: 150, category: undefined }),
      ];

      const summary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets,
        transactions: txs,
        displayCurrency: "NGN",
      });

      assert.equal(summary.totalPlanned, 3000);
      assert.equal(summary.budgetedActualSpending, 800);
      assert.equal(summary.unbudgetedActualSpending, 1850);
      assert.equal(summary.totalActualSpending, 2650);
      assert.equal(summary.remainingBudget, 350);
      assert.equal(summary.overallStatus, "approaching");
      assert.equal(summary.overallUtilization, 88.33);
      assert.equal(summary.hasUnavailableConversion, false);

      // Unbudgeted categories sorted highest spending first
      assert.deepEqual(
        summary.unbudgetedCategories.map((u) => [u.category, u.actualAmount]),
        [
          ["Utilities", 1200],
          ["Transportation", 500],
          ["Uncategorized", 150],
        ]
      );

      // Zero spend on Housing
      const housing = summary.categories.find((c) => c.category === "Housing");
      assert.equal(housing?.actualAmount, 0);
      assert.equal(housing?.remainingAmount, 2000);
      assert.equal(housing?.status, "normal");
    });

    it("reflects negative overall remaining when unbudgeted spending pushes total expenses over total planned", () => {
      const budgets: MonthlyBudget[] = [
        makeBudget({ id: 1, category: "Food", planned_amount: 500 }),
      ];
      const txs: Partial<Transaction>[] = [
        makeTx({ type: "expense", amount: 400, category: "Food" }),
        makeTx({ type: "expense", amount: 300, category: "Entertainment" }),
      ];

      const summary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets,
        transactions: txs,
      });

      assert.equal(summary.totalPlanned, 500);
      assert.equal(summary.budgetedActualSpending, 400);
      assert.equal(summary.unbudgetedActualSpending, 300);
      assert.equal(summary.totalActualSpending, 700);
      assert.equal(summary.remainingBudget, -200);
      assert.equal(summary.overallUtilization, 140);
      assert.equal(summary.overallStatus, "exceeded");
    });
  });

  describe("currency conversion & invalid input safety", () => {
    it("converts cross-currency budgets and transactions via explicit rates without mutating inputs", () => {
      const originalBudget = makeBudget({
        id: 1,
        category: "Housing",
        planned_amount: 200,
        currency: "USD",
      });
      const snapshot = JSON.stringify(originalBudget);

      const txs: Partial<Transaction>[] = [
        makeTx({ type: "expense", amount: 150000, category: "Housing" }), // 150,000 NGN -> $100 at 0.000666... or let's use exact rate 0.001
      ];

      const summary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets: [originalBudget],
        transactions: txs,
        displayCurrency: "USD",
        transactionExchangeRate: 0.001, // 150,000 NGN -> 150 USD
      });

      assert.equal(summary.hasUnavailableConversion, false);
      assert.equal(summary.totalPlanned, 200);
      assert.equal(summary.totalActualSpending, 150);
      assert.equal(summary.remainingBudget, 50);
      assert.equal(summary.overallUtilization, 75);
      assert.equal(summary.overallStatus, "normal");
      assert.equal(JSON.stringify(originalBudget), snapshot);
    });

    it("converts USD -> NGN cleanly using explicit ratesByBase without assuming rate = 1 when missing", () => {
      const usdBudget = makeBudget({
        id: 1,
        category: "Travel",
        planned_amount: 100,
        currency: "USD",
      });

      // Missing rate: must NOT assume rate = 1
      const missingRate = convertAmountWithExplicitRate(100, "USD", "NGN");
      assert.deepEqual(missingRate, { amount: null, available: false });
      assert.deepEqual(resolveCurrencyRate("USD", "NGN"), {
        rate: null,
        available: false,
      });

      const missingSummary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets: [usdBudget],
        transactions: [makeTx({ type: "expense", amount: 50000, category: "Travel" })],
        displayCurrency: "NGN",
      });
      assert.equal(missingSummary.hasUnavailableConversion, true);
      assert.equal(missingSummary.totalPlanned, null);
      assert.equal(missingSummary.remainingBudget, null);
      assert.equal(missingSummary.categories[0].conversionUnavailable, true);

      // Explicit USD -> NGN rate provided
      const resolvedSummary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets: [usdBudget],
        transactions: [makeTx({ type: "expense", amount: 80000, category: "Travel" })],
        displayCurrency: "NGN",
        ratesByBase: { USD: { NGN: 1500 } },
      });
      assert.equal(resolvedSummary.hasUnavailableConversion, false);
      assert.equal(resolvedSummary.totalPlanned, 150000);
      assert.equal(resolvedSummary.totalActualSpending, 80000);
      assert.equal(resolvedSummary.remainingBudget, 70000);
      assert.equal(resolvedSummary.categories[0].status, "normal");
    });

    it("handles invalid month keys, malformed transactions, and empty inputs safely", () => {
      assert.deepEqual(filterMonthlyExpenseTransactions([] as any, "bad"), []);
      assert.deepEqual(
        aggregateExpensesByCategory(
          [null as any, undefined as any, { type: "expense", amount: NaN, date: "bad" }],
          "2026-11"
        ),
        []
      );
      assert.deepEqual(
        identifyUnbudgetedCategories([], [], "invalid-month"),
        []
      );

      const safeSummary = calculateMonthlyBudgetSummary({
        monthKey: "bad",
        budgets: [],
        transactions: [],
      });
      assert.equal(safeSummary.monthKey, "");
      assert.equal(safeSummary.totalPlanned, 0);
      assert.equal(safeSummary.totalActualSpending, 0);
      assert.equal(safeSummary.overallUtilization, 0);
      assert.equal(safeSummary.overallStatus, "normal");
    });
  });
});
