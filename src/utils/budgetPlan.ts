import {
  BudgetStatus,
  CategoryBudgetSummary,
  CategorySpendingAggregation,
  MonthlyBudget,
  MonthlyBudgetSummary,
  SupportedCurrency,
  Transaction,
  UnbudgetedCategorySummary,
  defaultCategories,
} from "../types/index.js";
import {
  convertWithRate,
  fromMinorUnits,
  parseTransactionDateKey,
  toMinorUnits,
} from "./financial.js";

const MONTH_KEY_REGEX = /^\d{4}-\d{2}$/;

const CANONICAL_CATEGORY_MAP = new Map<string, string>(
  [...defaultCategories.map((c) => c.name), "Uncategorized"].map((name) => [
    name.toLowerCase(),
    name,
  ])
);

export interface CurrencyRateOptions {
  displayCurrency?: SupportedCurrency;
  /** Explicit NGN -> displayCurrency conversion rate for transactions. */
  transactionExchangeRate?: number | null;
  /** Optional map of baseCurrency -> { targetCurrency: rate }. */
  ratesByBase?: Record<string, Record<string, number> | undefined>;
  /** Optional custom resolver for (fromCurrency, toCurrency) -> rate. */
  getRate?: (fromCurrency: string, toCurrency: string) => number | null | undefined;
}

export interface CalculateMonthlyBudgetSummaryParams extends CurrencyRateOptions {
  monthKey: string;
  budgets: ReadonlyArray<MonthlyBudget>;
  transactions: ReadonlyArray<Partial<Transaction>>;
  /** Optional pre-converted planned amounts keyed by budget id (or normalized category). */
  preconvertedPlannedByBudgetId?: Record<number, number>;
  /** Optional pre-converted actual expense totals keyed by lowercase normalized category. */
  preconvertedActualByCategoryKey?: Record<string, number>;
}

/**
 * Validate a YYYY-MM month key (years 1900..2100, months 01..12).
 */
export function isValidMonthKey(monthKey: unknown): monthKey is string {
  if (typeof monthKey !== "string") return false;
  const trimmed = monthKey.trim();
  if (!MONTH_KEY_REGEX.test(trimmed)) return false;
  const [yearStr, monthStr] = trimmed.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  return year >= 1900 && year <= 2100 && month >= 1 && month <= 12;
}

/**
 * Return the current calendar month key in YYYY-MM format.
 */
export function getCurrentMonthKey(referenceDate: Date = new Date()): string {
  const safeDate =
    referenceDate instanceof Date && !isNaN(referenceDate.getTime())
      ? referenceDate
      : new Date();
  const year = safeDate.getFullYear();
  const month = String(safeDate.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * Shift a YYYY-MM month key by `deltaMonths` (e.g., -1 for previous, +1 for next).
 * Returns null if `monthKey` is invalid or `deltaMonths` is non-finite.
 */
export function shiftMonthKey(
  monthKey: unknown,
  deltaMonths: number
): string | null {
  if (!isValidMonthKey(monthKey) || !Number.isFinite(deltaMonths)) {
    return null;
  }
  const trimmed = monthKey.trim();
  const [yearStr, monthStr] = trimmed.split("-");
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;
  const shifted = new Date(
    Date.UTC(year, monthIndex + Math.trunc(deltaMonths), 1)
  );
  const nextYear = shifted.getUTCFullYear();
  const nextMonth = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const result = `${nextYear}-${nextMonth}`;
  return isValidMonthKey(result) ? result : null;
}

/**
 * Format a YYYY-MM month key into a human-readable label (e.g., "November 2026")
 * without timezone boundary shift. Returns "" for invalid month keys.
 */
export function formatMonthLabel(
  monthKey: unknown,
  locale = "en-US"
): string {
  if (!isValidMonthKey(monthKey)) {
    return "";
  }
  const [yearStr, monthStr] = monthKey.trim().split("-");
  const utcMidMonth = new Date(
    Date.UTC(Number(yearStr), Number(monthStr) - 1, 15)
  );
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(utcMidMonth);
}

/**
 * Normalize a transaction or budget category without mutating original objects.
 * Missing, blank, or non-string categories map to "Uncategorized".
 */
export function normalizeBudgetCategory(category: unknown): string {
  if (typeof category !== "string") {
    return "Uncategorized";
  }
  const collapsed = category.trim().replace(/\s+/g, " ");
  if (!collapsed) {
    return "Uncategorized";
  }
  const canonical = CANONICAL_CATEGORY_MAP.get(collapsed.toLowerCase());
  return canonical ?? collapsed;
}

/**
 * Canonical lowercase matching key for case-insensitive category matching.
 */
export function getCategoryMatchKey(category: unknown): string {
  return normalizeBudgetCategory(category).toLowerCase();
}

/**
 * Filter transactions strictly to valid positive expenses within the target YYYY-MM month.
 * Uses transaction `date` (falling back to `created_at` only when `date` is absent)
 * via timezone-safe `parseTransactionDateKey`.
 */
export function filterMonthlyExpenseTransactions(
  transactions: ReadonlyArray<Partial<Transaction>>,
  monthKey: string
): Partial<Transaction>[] {
  if (!Array.isArray(transactions) || !isValidMonthKey(monthKey)) {
    return [];
  }
  const targetMonth = monthKey.trim();

  return transactions.filter((tx) => {
    if (!tx || tx.type !== "expense") {
      return false;
    }
    if (toMinorUnits(tx.amount) <= 0) {
      return false;
    }
    const dateKey = parseTransactionDateKey(tx.date || tx.created_at);
    return dateKey !== null && dateKey.slice(0, 7) === targetMonth;
  });
}

/**
 * Aggregate real expense transactions for a YYYY-MM month by direct category field.
 * Never infers categories from descriptions. Uses integer minor-unit arithmetic.
 */
export function aggregateExpensesByCategory(
  transactions: ReadonlyArray<Partial<Transaction>>,
  monthKey: string
): CategorySpendingAggregation[] {
  const expenses = filterMonthlyExpenseTransactions(transactions, monthKey);
  const buckets = new Map<string, CategorySpendingAggregation>();

  for (const tx of expenses) {
    const amountMinor = toMinorUnits(tx.amount);
    if (amountMinor <= 0) continue;

    const category = normalizeBudgetCategory(tx.category);
    const categoryKey = category.toLowerCase();
    const existing = buckets.get(categoryKey);

    if (existing) {
      existing.actualMinor += amountMinor;
      existing.actualAmount = fromMinorUnits(existing.actualMinor);
      existing.transactionCount += 1;
    } else {
      buckets.set(categoryKey, {
        categoryKey,
        category,
        actualMinor: amountMinor,
        actualAmount: fromMinorUnits(amountMinor),
        transactionCount: 1,
      });
    }
  }

  return Array.from(buckets.values()).sort((a, b) => {
    if (b.actualMinor !== a.actualMinor) {
      return b.actualMinor - a.actualMinor;
    }
    return a.category.localeCompare(b.category);
  });
}

/**
 * Calculate Remaining = Planned - Actual using integer minor-unit arithmetic.
 * Supports negative remaining values accurately.
 */
export function calculateRemainingBudget(
  plannedAmount: number,
  actualAmount: number
): number {
  const plannedMinor = Number.isFinite(Number(plannedAmount))
    ? toMinorUnits(plannedAmount)
    : 0;
  const actualMinor = Number.isFinite(Number(actualAmount))
    ? toMinorUnits(actualAmount)
    : 0;
  return fromMinorUnits(plannedMinor - actualMinor);
}

/**
 * Calculate Utilization = (Actual / Planned) * 100 safely.
 * - Zero planned & zero actual -> utilization 0, isZeroPlannedWithSpend false.
 * - Zero planned & positive actual -> utilization null (avoids Infinity/NaN), isZeroPlannedWithSpend true.
 * - Positive planned -> exact percentage rounded to 2 decimal places without clamping >100%.
 */
export function calculateBudgetUtilization(
  plannedAmount: number,
  actualAmount: number
): { utilization: number | null; isZeroPlannedWithSpend: boolean } {
  const plannedMinor = Math.max(0, toMinorUnits(plannedAmount));
  const actualMinor = Math.max(0, toMinorUnits(actualAmount));

  if (plannedMinor === 0) {
    if (actualMinor === 0) {
      return { utilization: 0, isZeroPlannedWithSpend: false };
    }
    return { utilization: null, isZeroPlannedWithSpend: true };
  }

  const rawPct = (actualMinor / plannedMinor) * 100;
  const utilization = Math.round(rawPct * 100) / 100;
  return { utilization, isZeroPlannedWithSpend: false };
}

/**
 * Determine budget status from exact minor-unit ratios:
 * - < 80%: "normal"
 * - >= 80% and < 100%: "approaching"
 * - >= 100% (or planned === 0 && actual > 0): "exceeded"
 */
export function determineBudgetStatus(
  plannedAmount: number,
  actualAmount: number
): BudgetStatus {
  const plannedMinor = Math.max(0, toMinorUnits(plannedAmount));
  const actualMinor = Math.max(0, toMinorUnits(actualAmount));

  if (plannedMinor === 0) {
    return actualMinor > 0 ? "exceeded" : "normal";
  }

  if (actualMinor >= plannedMinor) {
    return "exceeded";
  }

  if (actualMinor * 100 >= plannedMinor * 80) {
    return "approaching";
  }

  return "normal";
}

/**
 * Resolve an explicit conversion rate from `fromCurrency` to `toCurrency`.
 * Never assumes rate=1 for distinct currencies when conversion data is missing.
 */
export function resolveCurrencyRate(
  fromCurrency: unknown,
  toCurrency: unknown,
  options: CurrencyRateOptions = {}
): { rate: number | null; available: boolean } {
  if (typeof fromCurrency !== "string" || typeof toCurrency !== "string") {
    return { rate: null, available: false };
  }
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (!from || !to) {
    return { rate: null, available: false };
  }
  if (from === to) {
    return { rate: 1, available: true };
  }

  const customRate = options.getRate?.(from, to);
  if (typeof customRate === "number" && Number.isFinite(customRate) && customRate > 0) {
    return { rate: customRate, available: true };
  }

  const mapRate = options.ratesByBase?.[from]?.[to];
  if (typeof mapRate === "number" && Number.isFinite(mapRate) && mapRate > 0) {
    return { rate: mapRate, available: true };
  }

  if (
    from === "NGN" &&
    options.displayCurrency &&
    to === options.displayCurrency.toUpperCase() &&
    typeof options.transactionExchangeRate === "number" &&
    Number.isFinite(options.transactionExchangeRate) &&
    options.transactionExchangeRate > 0
  ) {
    return { rate: options.transactionExchangeRate, available: true };
  }

  return { rate: null, available: false };
}

/**
 * Convert an amount using an explicitly resolved currency rate.
 * Returns { amount: null, available: false } when rate is unavailable.
 */
export function convertAmountWithExplicitRate(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  options: CurrencyRateOptions = {}
): { amount: number | null; available: boolean } {
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return { amount: null, available: false };
  }
  const { rate, available } = resolveCurrencyRate(
    fromCurrency,
    toCurrency,
    options
  );
  if (!available || rate === null) {
    return { amount: null, available: false };
  }
  if (rate === 1) {
    return { amount: fromMinorUnits(toMinorUnits(num)), available: true };
  }
  return { amount: convertWithRate(num, rate), available: true };
}

/**
 * Identify expense categories that have real spending in `monthKey`
 * without a matching budget allocation in that month, sorted by spending descending.
 */
export function identifyUnbudgetedCategories(
  budgets: ReadonlyArray<MonthlyBudget>,
  aggregatedExpenses: ReadonlyArray<CategorySpendingAggregation>,
  monthKey: string,
  options: CurrencyRateOptions & {
    displayCurrency?: SupportedCurrency;
    preconvertedActualByCategoryKey?: Record<string, number>;
  } = {}
): UnbudgetedCategorySummary[] {
  if (!isValidMonthKey(monthKey)) {
    return [];
  }
  const targetMonth = monthKey.trim();
  const displayCurrency: SupportedCurrency = options.displayCurrency ?? "NGN";

  const allocatedKeys = new Set<string>(
    (Array.isArray(budgets) ? budgets : [])
      .filter((b) => b && typeof b.month_key === "string" && b.month_key.trim() === targetMonth)
      .map((b) => getCategoryMatchKey(b.category))
  );

  const unbudgeted = (Array.isArray(aggregatedExpenses) ? aggregatedExpenses : [])
    .filter((agg) => agg && !allocatedKeys.has(agg.categoryKey))
    .map((agg) => {
      const preconverted = options.preconvertedActualByCategoryKey?.[agg.categoryKey];
      if (typeof preconverted === "number" && Number.isFinite(preconverted)) {
        return {
          category: agg.category,
          actualAmount: fromMinorUnits(toMinorUnits(preconverted)),
          transactionCount: agg.transactionCount,
          conversionUnavailable: false,
          _sortMinor: toMinorUnits(preconverted),
        };
      }

      const converted = convertAmountWithExplicitRate(
        agg.actualAmount,
        "NGN",
        displayCurrency,
        { ...options, displayCurrency }
      );

      return {
        category: agg.category,
        actualAmount: converted.amount,
        transactionCount: agg.transactionCount,
        conversionUnavailable: !converted.available,
        _sortMinor:
          converted.amount !== null ? toMinorUnits(converted.amount) : agg.actualMinor,
      };
    })
    .sort((a, b) => {
      if (b._sortMinor !== a._sortMinor) {
        return b._sortMinor - a._sortMinor;
      }
      return a.category.localeCompare(b.category);
    });

  return unbudgeted.map(({ _sortMinor: _ignored, ...rest }) => rest);
}

/**
 * Compute full Monthly Spending Plan summary for a given YYYY-MM month.
 * - Never mutates input budgets or transactions.
 * - Never creates transactions or budget allocations.
 * - Includes ALL expense categories (budgeted + unbudgeted + Uncategorized)
 *   in `totalActualSpending` and `remainingBudget`.
 */
export function calculateMonthlyBudgetSummary(
  params: CalculateMonthlyBudgetSummaryParams
): MonthlyBudgetSummary {
  const displayCurrency: SupportedCurrency = params.displayCurrency ?? "NGN";
  const safeMonthKey = isValidMonthKey(params.monthKey)
    ? params.monthKey.trim()
    : "";

  const safeBudgets = Array.isArray(params.budgets)
    ? params.budgets.filter(
        (b) =>
          b &&
          typeof b.month_key === "string" &&
          b.month_key.trim() === safeMonthKey
      )
    : [];

  const aggregatedExpenses = safeMonthKey
    ? aggregateExpensesByCategory(params.transactions, safeMonthKey)
    : [];

  const expenseMap = new Map<string, CategorySpendingAggregation>(
    aggregatedExpenses.map((agg) => [agg.categoryKey, agg])
  );

  const rateOptions: CurrencyRateOptions = {
    displayCurrency,
    transactionExchangeRate: params.transactionExchangeRate,
    ratesByBase: params.ratesByBase,
    getRate: params.getRate,
  };

  let hasUnavailableConversion = false;
  let totalPlannedMinor = 0;
  let allPlannedAvailable = true;
  let budgetedActualMinor = 0;
  let allBudgetedActualAvailable = true;

  const categories: CategoryBudgetSummary[] = safeBudgets.map((budget) => {
    const categoryDisplay = normalizeBudgetCategory(budget.category);
    const categoryKey = categoryDisplay.toLowerCase();
    const matchedExpense = expenseMap.get(categoryKey);
    const transactionCount = matchedExpense?.transactionCount ?? 0;

    // Resolve planned amount (preconverted or single-hop conversion from budget.currency)
    let plannedAmount: number | null = null;
    let plannedAvailable = false;

    const preconvertedPlanned = params.preconvertedPlannedByBudgetId?.[budget.id];
    if (typeof preconvertedPlanned === "number" && Number.isFinite(preconvertedPlanned)) {
      plannedAmount = fromMinorUnits(Math.max(0, toMinorUnits(preconvertedPlanned)));
      plannedAvailable = true;
    } else {
      const plannedRaw = Number(budget.planned_amount);
      if (Number.isFinite(plannedRaw) && plannedRaw >= 0) {
        const convertedPlanned = convertAmountWithExplicitRate(
          plannedRaw,
          String(budget.currency || "NGN"),
          displayCurrency,
          rateOptions
        );
        plannedAmount = convertedPlanned.amount;
        plannedAvailable = convertedPlanned.available;
      }
    }

    // Resolve actual spending (preconverted or single-hop conversion from NGN)
    let actualAmount: number | null = null;
    let actualAvailable = false;

    const preconvertedActual = params.preconvertedActualByCategoryKey?.[categoryKey];
    if (typeof preconvertedActual === "number" && Number.isFinite(preconvertedActual)) {
      actualAmount = fromMinorUnits(Math.max(0, toMinorUnits(preconvertedActual)));
      actualAvailable = true;
    } else {
      const actualNgn = matchedExpense?.actualAmount ?? 0;
      if (actualNgn === 0) {
        // Zero spending is 0 in any currency, unless NGN->displayCurrency is needed only for non-zero?
        // Still check rate availability only if transactions actually exist in another currency;
        // 0 NGN == 0 in any currency without risking rate failure.
        actualAmount = 0;
        actualAvailable = true;
      } else {
        const convertedActual = convertAmountWithExplicitRate(
          actualNgn,
          "NGN",
          displayCurrency,
          rateOptions
        );
        actualAmount = convertedActual.amount;
        actualAvailable = convertedActual.available;
      }
    }

    const conversionUnavailable = !plannedAvailable || !actualAvailable;
    if (conversionUnavailable) {
      hasUnavailableConversion = true;
    }

    if (plannedAvailable && plannedAmount !== null) {
      totalPlannedMinor += toMinorUnits(plannedAmount);
    } else {
      allPlannedAvailable = false;
    }

    if (actualAvailable && actualAmount !== null) {
      budgetedActualMinor += toMinorUnits(actualAmount);
    } else {
      allBudgetedActualAvailable = false;
    }

    if (conversionUnavailable || plannedAmount === null || actualAmount === null) {
      return {
        budget,
        category: categoryDisplay,
        plannedAmount,
        actualAmount,
        remainingAmount: null,
        utilization: null,
        isZeroPlannedWithSpend: false,
        status: null,
        transactionCount,
        conversionUnavailable: true,
      };
    }

    const remainingAmount = calculateRemainingBudget(plannedAmount, actualAmount);
    const { utilization, isZeroPlannedWithSpend } = calculateBudgetUtilization(
      plannedAmount,
      actualAmount
    );
    const status = determineBudgetStatus(plannedAmount, actualAmount);

    return {
      budget,
      category: categoryDisplay,
      plannedAmount,
      actualAmount,
      remainingAmount,
      utilization,
      isZeroPlannedWithSpend,
      status,
      transactionCount,
      conversionUnavailable: false,
    };
  });

  const unbudgetedCategories = identifyUnbudgetedCategories(
    safeBudgets,
    aggregatedExpenses,
    safeMonthKey,
    {
      ...rateOptions,
      displayCurrency,
      preconvertedActualByCategoryKey: params.preconvertedActualByCategoryKey,
    }
  );

  let unbudgetedActualMinor = 0;
  let allUnbudgetedActualAvailable = true;

  for (const item of unbudgetedCategories) {
    if (item.conversionUnavailable || item.actualAmount === null) {
      allUnbudgetedActualAvailable = false;
      hasUnavailableConversion = true;
    } else {
      unbudgetedActualMinor += toMinorUnits(item.actualAmount);
    }
  }

  const totalPlanned = allPlannedAvailable ? fromMinorUnits(totalPlannedMinor) : null;
  const budgetedActualSpending = allBudgetedActualAvailable
    ? fromMinorUnits(budgetedActualMinor)
    : null;
  const unbudgetedActualSpending = allUnbudgetedActualAvailable
    ? fromMinorUnits(unbudgetedActualMinor)
    : null;

  const totalActualSpending =
    budgetedActualSpending !== null && unbudgetedActualSpending !== null
      ? fromMinorUnits(budgetedActualMinor + unbudgetedActualMinor)
      : null;

  const remainingBudget =
    totalPlanned !== null && totalActualSpending !== null
      ? calculateRemainingBudget(totalPlanned, totalActualSpending)
      : null;

  let overallUtilization: number | null = null;
  let overallIsZeroPlannedWithSpend = false;
  let overallStatus: BudgetStatus | null = null;

  if (totalPlanned !== null && totalActualSpending !== null) {
    const utilResult = calculateBudgetUtilization(
      totalPlanned,
      totalActualSpending
    );
    overallUtilization = utilResult.utilization;
    overallIsZeroPlannedWithSpend = utilResult.isZeroPlannedWithSpend;
    overallStatus = determineBudgetStatus(totalPlanned, totalActualSpending);
  }

  return {
    monthKey: safeMonthKey,
    displayCurrency,
    totalPlanned,
    totalActualSpending,
    budgetedActualSpending,
    unbudgetedActualSpending,
    remainingBudget,
    overallUtilization,
    overallIsZeroPlannedWithSpend,
    overallStatus,
    categories,
    unbudgetedCategories,
    hasUnavailableConversion,
  };
}
