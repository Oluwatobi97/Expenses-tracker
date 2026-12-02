import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateTotals,
  calculateDailyTotals,
  calculateMonthlyTotals,
  calculateTotalsForMonthKey,
  calculateSixMonthSeries,
  calculateSavingsRate,
  convertTotalsWithRate,
  convertWithRate,
  parseTransactionDateKey,
  toLocalDateKey,
} from "../utils/financial.js";

describe("financial utilities", () => {
  it("returns zeros for empty transactions", () => {
    assert.deepEqual(calculateTotals([]), {
      income: 0,
      expenses: 0,
      savings: 0,
      balance: 0,
    });
  });

  it("handles floating-point precision accurately (0.1 + 0.2)", () => {
    const totals = calculateTotals([
      { type: "income", amount: 0.1 },
      { type: "income", amount: 0.2 },
      { type: "expense", amount: 0.07 },
      { type: "savings", amount: 0.03 },
    ]);

    assert.equal(totals.income, 0.3);
    assert.equal(totals.expenses, 0.07);
    assert.equal(totals.savings, 0.03);
    assert.equal(totals.balance, 0.2);
  });

  it("enforces balance = income - expenses - savings including zero income", () => {
    const totals = calculateTotals([
      { type: "expense", amount: 250.5 },
      { type: "savings", amount: 49.5 },
    ]);

    assert.equal(totals.income, 0);
    assert.equal(totals.expenses, 250.5);
    assert.equal(totals.savings, 49.5);
    assert.equal(totals.balance, -300);
  });

  it("ignores negative, NaN, null, undefined, and unknown transaction types", () => {
    const totals = calculateTotals([
      { type: "income", amount: 1000 },
      { type: "expense", amount: -50 },
      { type: "expense", amount: Number.NaN },
      { type: "savings", amount: undefined as unknown as number },
      { type: "income", amount: null as unknown as number },
      { type: "transfer" as "income", amount: 500 },
    ]);

    assert.deepEqual(totals, {
      income: 1000,
      expenses: 0,
      savings: 0,
      balance: 1000,
    });
  });

  it("handles large monetary amounts deterministically", () => {
    const totals = calculateTotals([
      { type: "income", amount: 1_000_000_000.55 },
      { type: "income", amount: 250_000.45 },
      { type: "expense", amount: 500_000.5 },
      { type: "savings", amount: 250_000.5 },
    ]);

    assert.equal(totals.income, 1_000_250_001);
    assert.equal(totals.expenses, 500_000.5);
    assert.equal(totals.savings, 250_000.5);
    assert.equal(totals.balance, 999_500_000);
  });

  it("parses YYYY-MM-DD and ISO timestamps without timezone day-shift", () => {
    assert.equal(parseTransactionDateKey("2025-03-01"), "2025-03-01");
    assert.equal(
      parseTransactionDateKey("2025-03-01T23:55:00.000Z"),
      "2025-03-01"
    );
    assert.equal(parseTransactionDateKey(""), null);
    assert.equal(parseTransactionDateKey(null), null);
    assert.equal(parseTransactionDateKey("not-a-date"), null);
  });

  it("uses transaction date instead of created_at for daily totals, falling back when absent", () => {
    const refDate = new Date(2025, 2, 15, 12, 0, 0); // 2025-03-15 local
    assert.equal(toLocalDateKey(refDate), "2025-03-15");

    const txs = [
      // Created yesterday, dated today -> should be included
      {
        type: "expense" as const,
        amount: 120,
        date: "2025-03-15",
        created_at: "2025-03-14T22:00:00Z",
      },
      // Created today, backdated yesterday -> should NOT be included
      {
        type: "expense" as const,
        amount: 999,
        date: "2025-03-14",
        created_at: "2025-03-15T10:00:00Z",
      },
      // Missing date, created today -> falls back to created_at and is included
      {
        type: "income" as const,
        amount: 500,
        date: "",
        created_at: "2025-03-15T08:00:00Z",
      },
    ];

    const daily = calculateDailyTotals(txs, refDate);
    assert.deepEqual(daily, {
      income: 500,
      expenses: 120,
      savings: 0,
      balance: 380,
    });
  });

  it("respects month boundaries in monthly totals", () => {
    const refDate = new Date(2025, 2, 1, 12, 0, 0); // March 2025
    const txs = [
      { type: "expense" as const, amount: 100, date: "2025-02-28" },
      { type: "expense" as const, amount: 250, date: "2025-03-01" },
      { type: "income" as const, amount: 800, date: "2025-03-31" },
      { type: "expense" as const, amount: 400, date: "2025-04-01" },
    ];

    assert.deepEqual(calculateMonthlyTotals(txs, refDate), {
      income: 800,
      expenses: 250,
      savings: 0,
      balance: 550,
    });
    assert.equal(calculateTotalsForMonthKey(txs, "2025-02").expenses, 100);
  });

  it("builds 6-month trend series safely even on the 31st of a month", () => {
    const march31 = new Date(2025, 2, 31, 12, 0, 0); // 2025-03-31
    const txs = [
      { type: "income" as const, amount: 1000, date: "2025-02-15" },
      { type: "expense" as const, amount: 200, date: "2025-03-10" },
    ];

    const series = calculateSixMonthSeries(txs, march31, 0.5);
    assert.equal(series.length, 6);

    const febLabel = new Date(2025, 1, 1).toLocaleString("default", {
      month: "short",
    });
    const marLabel = new Date(2025, 2, 1).toLocaleString("default", {
      month: "short",
    });

    assert.equal(series[4].month, febLabel);
    assert.equal(series[4].income, 500);
    assert.equal(series[5].month, marLabel);
    assert.equal(series[5].expenses, 100);
  });

  it("converts amounts and totals safely with exchange rates", () => {
    assert.equal(convertWithRate(100, 0.0025), 0.25);
    assert.equal(convertWithRate(100, 0), 0);
    assert.equal(convertWithRate(100, Number.NaN), 0);

    const converted = convertTotalsWithRate(
      { income: 1000, expenses: 400, savings: 200, balance: 400 },
      0.5
    );
    assert.deepEqual(converted, {
      income: 500,
      expenses: 200,
      savings: 100,
      balance: 200,
    });
  });

  it("calculates savings rate safely on zero or invalid income", () => {
    assert.equal(calculateSavingsRate(0, 100), 0);
    assert.equal(calculateSavingsRate(1000, 0), 0);
    assert.equal(calculateSavingsRate(1000, 250), 25);
  });
});
