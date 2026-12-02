import { Transaction } from "../types/index.js";

export interface FinancialTotals {
  income: number;
  expenses: number;
  savings: number;
  balance: number;
}

export interface MonthlySeriesPoint {
  month: string;
  income: number;
  expenses: number;
  savings: number;
}

/**
 * Convert a monetary amount into integer minor units (e.g., kobo/cents)
 * to avoid IEEE-754 floating-point drift during summation.
 */
export function toMinorUnits(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return Math.round(num * 100);
}

/**
 * Convert integer minor units back to standard decimal currency units.
 */
export function fromMinorUnits(minorUnits: number): number {
  if (!Number.isFinite(minorUnits)) {
    return 0;
  }
  return Math.round(minorUnits) / 100;
}

/**
 * Extract a canonical YYYY-MM-DD key from a transaction date string or Date object.
 * Preserves explicit YYYY-MM-DD dates without timezone day-shift bugs.
 */
export function parseTransactionDateKey(
  dateInput: string | number | Date | null | undefined
): string | null {
  if (dateInput === null || dateInput === undefined || dateInput === "") {
    return null;
  }

  if (typeof dateInput === "string") {
    const trimmed = dateInput.trim();
    const isoDatePrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoDatePrefix) {
      const [yearStr, monthStr, dayStr] = isoDatePrefix[1].split("-");
      const y = Number(yearStr);
      const m = Number(monthStr);
      const d = Number(dayStr);
      if (y >= 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return isoDatePrefix[1];
      }
    }
  }

  const parsed = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(parsed.getTime())) {
    return null;
  }

  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Format a Date into a canonical YYYY-MM-DD key using its local calendar date.
 */
export function toLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Deterministic summation of transactions using integer minor units.
 * Balance formula matches the established application rule:
 *   balance = income - expenses - savings
 */
export function calculateTotals(
  transactions: ReadonlyArray<Partial<Transaction>>
): FinancialTotals {
  if (!Array.isArray(transactions) || transactions.length === 0) {
    return { income: 0, expenses: 0, savings: 0, balance: 0 };
  }

  let incomeMinor = 0;
  let expensesMinor = 0;
  let savingsMinor = 0;

  for (const tx of transactions) {
    if (!tx) continue;
    const amountMinor = toMinorUnits(tx.amount);
    if (amountMinor <= 0) continue;

    if (tx.type === "income") {
      incomeMinor += amountMinor;
    } else if (tx.type === "expense") {
      expensesMinor += amountMinor;
    } else if (tx.type === "savings") {
      savingsMinor += amountMinor;
    }
  }

  const balanceMinor = incomeMinor - expensesMinor - savingsMinor;

  return {
    income: fromMinorUnits(incomeMinor),
    expenses: fromMinorUnits(expensesMinor),
    savings: fromMinorUnits(savingsMinor),
    balance: fromMinorUnits(balanceMinor),
  };
}

/**
 * Calculate totals for transactions occurring on a specific calendar day (YYYY-MM-DD).
 * Uses transaction `date` as the primary financial date, falling back to `created_at`
 * only when `date` is absent.
 */
export function calculateDailyTotals(
  transactions: ReadonlyArray<Partial<Transaction>>,
  referenceDate: Date = new Date()
): FinancialTotals {
  const targetDayKey = toLocalDateKey(referenceDate);
  const dailyTransactions = transactions.filter((tx) => {
    const key = parseTransactionDateKey(tx?.date || tx?.created_at);
    return key === targetDayKey;
  });

  return calculateTotals(dailyTransactions);
}

/**
 * Calculate totals for transactions occurring in a given year-month (YYYY-MM).
 */
export function calculateMonthlyTotals(
  transactions: ReadonlyArray<Partial<Transaction>>,
  referenceDate: Date = new Date()
): FinancialTotals {
  const targetMonthKey = `${referenceDate.getFullYear()}-${String(
    referenceDate.getMonth() + 1
  ).padStart(2, "0")}`;

  const monthlyTransactions = transactions.filter((tx) => {
    const key = parseTransactionDateKey(tx?.date || tx?.created_at);
    return key !== null && key.slice(0, 7) === targetMonthKey;
  });

  return calculateTotals(monthlyTransactions);
}

/**
 * Calculate totals for a specific YYYY-MM month string.
 */
export function calculateTotalsForMonthKey(
  transactions: ReadonlyArray<Partial<Transaction>>,
  monthKey: string
): FinancialTotals {
  const filtered = transactions.filter((tx) => {
    const key = parseTransactionDateKey(tx?.date || tx?.created_at);
    return key !== null && key.slice(0, 7) === monthKey;
  });

  return calculateTotals(filtered);
}

/**
 * Build a 6-month trend series ending at referenceDate.
 */
export function calculateSixMonthSeries(
  transactions: ReadonlyArray<Partial<Transaction>>,
  referenceDate: Date = new Date(),
  exchangeRate = 1
): MonthlySeriesPoint[] {
  const safeRate = Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : 1;
  const series: MonthlySeriesPoint[] = [];

  for (let i = 5; i >= 0; i--) {
    const monthDate = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth() - i,
      1
    );
    const monthKey = `${monthDate.getFullYear()}-${String(
      monthDate.getMonth() + 1
    ).padStart(2, "0")}`;
    const monthName = monthDate.toLocaleString("default", { month: "short" });
    const monthTotals = calculateTotalsForMonthKey(transactions, monthKey);

    series.push({
      month: monthName,
      income: convertWithRate(monthTotals.income, safeRate),
      expenses: convertWithRate(monthTotals.expenses, safeRate),
      savings: convertWithRate(monthTotals.savings, safeRate),
    });
  }

  return series;
}

/**
 * Convert an amount deterministically with a known exchange rate.
 */
export function convertWithRate(amount: number, rate: number): number {
  const num = Number(amount);
  const safeRate = Number(rate);
  if (!Number.isFinite(num) || !Number.isFinite(safeRate) || safeRate <= 0) {
    return 0;
  }
  return Math.round(num * safeRate * 100) / 100;
}

/**
 * Convert all fields of a FinancialTotals object using a known exchange rate.
 */
export function convertTotalsWithRate(
  totals: FinancialTotals,
  rate: number
): FinancialTotals {
  return {
    income: convertWithRate(totals.income, rate),
    expenses: convertWithRate(totals.expenses, rate),
    savings: convertWithRate(totals.savings, rate),
    balance: convertWithRate(totals.balance, rate),
  };
}

/**
 * Calculate savings rate percentage safely.
 */
export function calculateSavingsRate(income: number, savings: number): number {
  if (!Number.isFinite(income) || income <= 0 || !Number.isFinite(savings) || savings <= 0) {
    return 0;
  }
  return (savings / income) * 100;
}
