import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MonthlyBudget, SupportedCurrency, Transaction } from "../types/index.js";
import {
  calculateMonthlyBudgetSummary,
  convertAmountWithExplicitRate,
  normalizeBudgetCategory,
  resolveCurrencyRate,
} from "../utils/budgetPlan.js";
import { lookupCachedExchangeRate } from "../context/TransactionContext.js";

function makeBudget(
  id: number,
  category: string,
  planned_amount: number,
  currency: SupportedCurrency = "NGN",
  month_key = "2026-11"
): MonthlyBudget {
  return {
    id,
    user_id: 99,
    month_key,
    category,
    planned_amount,
    currency,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
  };
}

function makeTx(
  id: string,
  type: Transaction["type"],
  amount: number,
  category?: string,
  date = "2026-11-15"
): Partial<Transaction> {
  return {
    id,
    user_id: "99",
    type,
    amount,
    category,
    date,
    description: `Tx ${id}`,
    created_at: `${date.slice(0, 10)}T12:00:00.000Z`,
    updated_at: `${date.slice(0, 10)}T12:00:00.000Z`,
  };
}

describe("Stage 3C Checkpoint 4 — Financial & Currency Regression Audit", () => {
  it("matches the exact Section 6 end-to-end financial scenario", () => {
    const budgets: MonthlyBudget[] = [
      makeBudget(1, "Food", 50000, "NGN", "2026-11"),
      makeBudget(2, "Transportation", 20000, "NGN", "2026-11"),
      makeBudget(3, "Utilities", 10000, "NGN", "2026-11"),
    ];

    const transactions: Partial<Transaction>[] = [
      makeTx("1", "expense", 25000, "Food", "2026-11-02"),
      makeTx("2", "expense", 10000, "  food  ", "2026-11-10"),
      makeTx("3", "expense", 8000, "Transportation", "2026-11-12"),
      makeTx("4", "expense", 12000, "Utilities", "2026-11-18"),
      makeTx("5", "expense", 5000, undefined, "2026-11-20"),
      makeTx("6", "expense", 7000, "Healthcare", "2026-11-22"),
      // Income, savings, and out-of-month expenses must be excluded
      makeTx("7", "income", 200000, "Salary", "2026-11-01"),
      makeTx("8", "savings", 30000, "Emergency Fund", "2026-11-05"),
      makeTx("9", "expense", 40000, "Food", "2026-10-31T23:59:59.000Z"),
      makeTx("10", "expense", 40000, "Food", "2026-12-01T00:00:00.000Z"),
    ];

    const summary = calculateMonthlyBudgetSummary({
      monthKey: "2026-11",
      budgets,
      transactions,
      displayCurrency: "NGN",
    });

    assert.equal(summary.totalPlanned, 80000);
    assert.equal(summary.totalActualSpending, 67000);
    assert.equal(summary.budgetedActualSpending, 55000);
    assert.equal(summary.unbudgetedActualSpending, 12000);
    assert.equal(summary.remainingBudget, 13000);
    assert.equal(summary.overallUtilization, 83.75);
    assert.equal(summary.overallStatus, "approaching");
    assert.equal(summary.hasUnavailableConversion, false);

    const food = summary.categories.find((c) => c.category === "Food");
    assert.equal(food?.plannedAmount, 50000);
    assert.equal(food?.actualAmount, 35000);
    assert.equal(food?.remainingAmount, 15000);
    assert.equal(food?.utilization, 70);
    assert.equal(food?.status, "normal");

    const transport = summary.categories.find((c) => c.category === "Transportation");
    assert.equal(transport?.plannedAmount, 20000);
    assert.equal(transport?.actualAmount, 8000);
    assert.equal(transport?.remainingAmount, 12000);
    assert.equal(transport?.utilization, 40);
    assert.equal(transport?.status, "normal");

    const utilities = summary.categories.find((c) => c.category === "Utilities");
    assert.equal(utilities?.plannedAmount, 10000);
    assert.equal(utilities?.actualAmount, 12000);
    assert.equal(utilities?.remainingAmount, -2000);
    assert.equal(utilities?.utilization, 120);
    assert.equal(utilities?.status, "exceeded");

    assert.deepEqual(
      summary.unbudgetedCategories.map((u) => [u.category, u.actualAmount]),
      [
        ["Healthcare", 7000],
        ["Uncategorized", 5000],
      ]
    );
  });

  it("handles NGN, USD, EUR, GBP conversion paths and unavailable/retry rate states safely", () => {
    const cache: Record<string, Record<string, number>> = {
      NGN: { USD: 0.001, EUR: 0.0009, GBP: 0.0008 },
      EUR: { GBP: 0.85 },
    };

    const budgets: MonthlyBudget[] = [
      makeBudget(1, "Food", 100, "EUR", "2026-11"),
      makeBudget(2, "Housing", 100, "GBP", "2026-11"),
    ];
    const txs: Partial<Transaction>[] = [
      makeTx("1", "expense", 50000, "Food", "2026-11-10"), // 50,000 NGN -> 40 GBP
      makeTx("2", "expense", 25000, "Housing", "2026-11-11"), // 25,000 NGN -> 20 GBP
    ];

    // Switch to GBP with full rates available
    const gbpSummary = calculateMonthlyBudgetSummary({
      monthKey: "2026-11",
      budgets,
      transactions: txs,
      displayCurrency: "GBP",
      getRate: (from, to) => lookupCachedExchangeRate(cache, from, to),
    });

    assert.equal(gbpSummary.hasUnavailableConversion, false);
    assert.equal(gbpSummary.totalPlanned, 185); // 85 + 100
    assert.equal(gbpSummary.totalActualSpending, 60); // 40 + 20
    assert.equal(gbpSummary.remainingBudget, 125);
    assert.equal(budgets[0].planned_amount, 100);
    assert.equal(budgets[0].currency, "EUR");

    // Failed FX fetch (empty cache) -> never defaults to 1:1
    const failedCache: Record<string, Record<string, number>> = {};
    const unavailable = calculateMonthlyBudgetSummary({
      monthKey: "2026-11",
      budgets,
      transactions: txs,
      displayCurrency: "USD",
      getRate: (from, to) => lookupCachedExchangeRate(failedCache, from, to),
    });
    assert.equal(unavailable.hasUnavailableConversion, true);
    assert.equal(unavailable.totalPlanned, null);
    assert.equal(unavailable.totalActualSpending, null);
    assert.equal(unavailable.remainingBudget, null);

    // Retry succeeds -> cache populated -> resolves accurately
    failedCache.NGN = { USD: 0.001 };
    failedCache.EUR = { USD: 1.1 };
    failedCache.GBP = { USD: 1.25 };

    const recovered = calculateMonthlyBudgetSummary({
      monthKey: "2026-11",
      budgets,
      transactions: txs,
      displayCurrency: "USD",
      getRate: (from, to) => lookupCachedExchangeRate(failedCache, from, to),
    });
    assert.equal(recovered.hasUnavailableConversion, false);
    assert.equal(recovered.totalPlanned, 235); // 110 + 125
    assert.equal(recovered.totalActualSpending, 75); // 50 + 25
    assert.equal(recovered.remainingBudget, 160);

    // Invalid rates (0, negative, NaN) never pass
    assert.deepEqual(
      resolveCurrencyRate("EUR", "USD", { ratesByBase: { EUR: { USD: 0 } } }),
      { rate: null, available: false }
    );
    assert.deepEqual(
      convertAmountWithExplicitRate(100, "EUR", "USD", {
        ratesByBase: { EUR: { USD: -1.2 } },
      }),
      { amount: null, available: false }
    );
  });

  it("prevents unintended merging of distinct custom categories while merging case/whitespace variants", () => {
    assert.equal(normalizeBudgetCategory("Health Care"), "Health Care");
    assert.equal(normalizeBudgetCategory("Healthcare"), "Healthcare");
    assert.equal(normalizeBudgetCategory("  health   care "), "health care");

    const summary = calculateMonthlyBudgetSummary({
      monthKey: "2026-11",
      budgets: [makeBudget(1, "Health Care", 5000, "NGN", "2026-11")],
      transactions: [
        makeTx("1", "expense", 1000, "health care", "2026-11-05"),
        makeTx("2", "expense", 2000, "Healthcare", "2026-11-06"),
      ],
      displayCurrency: "NGN",
    });

    assert.equal(summary.categories[0].actualAmount, 1000);
    assert.equal(summary.unbudgetedCategories.length, 1);
    assert.equal(summary.unbudgetedCategories[0].category, "Healthcare");
    assert.equal(summary.unbudgetedCategories[0].actualAmount, 2000);
  });
});
