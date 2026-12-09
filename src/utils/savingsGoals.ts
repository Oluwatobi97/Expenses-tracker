import {
  ContributionBalanceResult,
  ConvertedAmountResult,
  CurrencyGoalTotal,
  IncomeClassificationSummary,
  SavingsGoal,
  SavingsGoalContribution,
  SavingsGoalContributionLedgerEntry,
  SavingsGoalProgressResult,
  SavingsGoalStatus,
  SavingsGoalsCurrencySummary,
  SuggestedMonthlyContributionResult,
  SupportedCurrency,
  Transaction,
  TransactionIncomeClassification,
  WithdrawalValidationResult,
} from "../types/index.js";
import { CurrencyRateOptions, resolveCurrencyRate } from "./budgetPlan.js";
import { convertWithRate, fromMinorUnits, toMinorUnits } from "./financial.js";
import { parsePositivePgInt4 } from "./fxConversion.js";

const CANONICAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

interface ParsedCalendarDate {
  year: number;
  month: number;
  day: number;
  key: string;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function getDaysInCalendarMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Strictly parse a canonical YYYY-MM-DD date string with calendar validation
 * (rejects invalid calendar dates like 2026-02-30 or 2025-02-29).
 */
export function parseCanonicalGoalDate(
  dateInput: unknown
): ParsedCalendarDate | null {
  if (typeof dateInput !== "string") {
    return null;
  }
  const trimmed = dateInput.trim();
  const match = CANONICAL_DATE_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < 1900 || year > 2100 || month < 1 || month > 12) {
    return null;
  }
  const maxDay = getDaysInCalendarMonth(year, month);
  if (day < 1 || day > maxDay) {
    return null;
  }
  return { year, month, day, key: trimmed };
}

const SUPPORTED_GOAL_CURRENCIES: ReadonlySet<string> = new Set([
  "NGN",
  "USD",
  "EUR",
  "GBP",
]);

function normalizeSupportedGoalCurrency(
  currency: unknown
): SupportedCurrency | null {
  if (typeof currency !== "string") {
    return null;
  }
  const normalized = currency.trim().toUpperCase();
  if (!SUPPORTED_GOAL_CURRENCIES.has(normalized)) {
    return null;
  }
  return normalized as SupportedCurrency;
}

function parseStrictNumber(value: unknown): number | null {
  if (
    typeof value === "boolean" ||
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return null;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return numeric;
}

/**
 * Calculate the net goal balance (Deposits - Withdrawals) using minor-unit integer arithmetic.
 * Rejects malformed ledgers (non-arrays, non-object entries, unknown entry types,
 * or non-positive/invalid amounts) and negative net balances explicitly.
 */
export function calculateContributionBalance(
  contributions: ReadonlyArray<Partial<SavingsGoalContribution>>,
  goalId?: number
): ContributionBalanceResult {
  const makeInvalidLedger = (): ContributionBalanceResult => ({
    available: false,
    current_amount: 0,
    total_deposits: 0,
    total_withdrawals: 0,
    contribution_count: 0,
    deposit_count: 0,
    withdrawal_count: 0,
    unavailable_reason: "invalid_ledger",
  });

  if (!Array.isArray(contributions)) {
    return makeInvalidLedger();
  }

  let depositMinor = 0;
  let withdrawalMinor = 0;
  let depositCount = 0;
  let withdrawalCount = 0;

  for (const entry of contributions) {
    if (!entry || typeof entry !== "object") {
      return makeInvalidLedger();
    }

    if (goalId !== undefined) {
      const entryGoalId = parseStrictNumber(entry.goal_id);
      if (
        entryGoalId === null ||
        !Number.isInteger(entryGoalId) ||
        entryGoalId !== goalId
      ) {
        continue;
      }
    }

    if (entry.entry_type !== "deposit" && entry.entry_type !== "withdrawal") {
      return makeInvalidLedger();
    }

    const rawAmount = parseStrictNumber(entry.amount);
    if (rawAmount === null || rawAmount <= 0) {
      return makeInvalidLedger();
    }
    const amountMinor = toMinorUnits(rawAmount);
    if (amountMinor <= 0) {
      return makeInvalidLedger();
    }

    if (entry.entry_type === "deposit") {
      depositMinor += amountMinor;
      depositCount += 1;
    } else {
      withdrawalMinor += amountMinor;
      withdrawalCount += 1;
    }
  }

  const netMinor = depositMinor - withdrawalMinor;
  const totalDeposits = fromMinorUnits(depositMinor);
  const totalWithdrawals = fromMinorUnits(withdrawalMinor);
  const contributionCount = depositCount + withdrawalCount;

  if (netMinor < 0) {
    return {
      available: false,
      current_amount: 0,
      total_deposits: totalDeposits,
      total_withdrawals: totalWithdrawals,
      contribution_count: contributionCount,
      deposit_count: depositCount,
      withdrawal_count: withdrawalCount,
      unavailable_reason: "withdrawals_exceed_deposits",
    };
  }

  return {
    available: true,
    current_amount: fromMinorUnits(netMinor),
    total_deposits: totalDeposits,
    total_withdrawals: totalWithdrawals,
    contribution_count: contributionCount,
    deposit_count: depositCount,
    withdrawal_count: withdrawalCount,
    unavailable_reason: null,
  };
}

/**
 * Derive comprehensive progress for a single SavingsGoal strictly in the goal's own currency.
 * - Remaining target is floored at 0 (never negative).
 * - Progress percentage is NOT clamped at 100% so over-funded goals reflect >100%.
 */
export function calculateGoalProgress(
  goal: Pick<SavingsGoal, "id" | "target_amount" | "currency" | "status">,
  contributions: ReadonlyArray<Partial<SavingsGoalContribution>>
): SavingsGoalProgressResult {
  const currency = normalizeSupportedGoalCurrency(goal?.currency);
  const isArchived = goal?.status === "archived";
  const rawTarget = parseStrictNumber(goal?.target_amount);
  const targetMinor = rawTarget !== null ? toMinorUnits(rawTarget) : 0;

  if (!currency) {
    return {
      available: false,
      goal_id: goal?.id ?? 0,
      currency: "",
      target_amount: rawTarget !== null ? Math.max(0, rawTarget) : 0,
      current_amount: 0,
      total_deposits: 0,
      total_withdrawals: 0,
      remaining_to_target: 0,
      progress_percentage: null,
      is_goal_reached: false,
      contribution_count: 0,
      is_archived: isArchived,
      unavailable_reason: "invalid_currency",
    };
  }

  const balance = calculateContributionBalance(contributions, goal.id);

  if (rawTarget === null || targetMinor <= 0) {
    return {
      available: false,
      goal_id: goal.id,
      currency,
      target_amount: rawTarget !== null ? Math.max(0, rawTarget) : 0,
      current_amount: balance.current_amount,
      total_deposits: balance.total_deposits,
      total_withdrawals: balance.total_withdrawals,
      remaining_to_target: 0,
      progress_percentage: null,
      is_goal_reached: false,
      contribution_count: balance.contribution_count,
      is_archived: isArchived,
      unavailable_reason: "invalid_target_amount",
    };
  }

  if (!balance.available) {
    return {
      available: false,
      goal_id: goal.id,
      currency,
      target_amount: fromMinorUnits(targetMinor),
      current_amount: 0,
      total_deposits: balance.total_deposits,
      total_withdrawals: balance.total_withdrawals,
      remaining_to_target: fromMinorUnits(targetMinor),
      progress_percentage: null,
      is_goal_reached: false,
      contribution_count: balance.contribution_count,
      is_archived: isArchived,
      unavailable_reason: balance.unavailable_reason ?? "invalid_ledger",
    };
  }

  const currentMinor = toMinorUnits(balance.current_amount);
  const remainingMinor = Math.max(0, targetMinor - currentMinor);
  const progressPercentage =
    Math.round((currentMinor / targetMinor) * 100 * 100) / 100;

  return {
    available: true,
    goal_id: goal.id,
    currency,
    target_amount: fromMinorUnits(targetMinor),
    current_amount: balance.current_amount,
    total_deposits: balance.total_deposits,
    total_withdrawals: balance.total_withdrawals,
    remaining_to_target: fromMinorUnits(remainingMinor),
    progress_percentage: progressPercentage,
    is_goal_reached: currentMinor >= targetMinor,
    contribution_count: balance.contribution_count,
    is_archived: isArchived,
    unavailable_reason: null,
  };
}

/**
 * Validate a withdrawal request against the goal's current balance using minor-unit precision.
 * Accepts withdrawals equal to current balance; rejects non-positive or over-balance requests.
 */
export function validateGoalWithdrawal(
  requestedAmount: unknown,
  currentBalance: unknown,
  options: { goalStatus?: SavingsGoalStatus } = {}
): WithdrawalValidationResult {
  if (options.goalStatus === "archived") {
    const parsedBal = parseStrictNumber(currentBalance);
    return {
      valid: false,
      requested_amount: null,
      available_balance:
        parsedBal !== null
          ? fromMinorUnits(Math.max(0, toMinorUnits(parsedBal)))
          : null,
      remaining_balance_after: null,
      error_code: "goal_archived",
      error: "Cannot withdraw from an archived savings goal.",
    };
  }

  if (options.goalStatus === "completed") {
    const parsedBal = parseStrictNumber(currentBalance);
    return {
      valid: false,
      requested_amount: null,
      available_balance:
        parsedBal !== null
          ? fromMinorUnits(Math.max(0, toMinorUnits(parsedBal)))
          : null,
      remaining_balance_after: null,
      error_code: "goal_completed",
      error: "Cannot withdraw from a completed savings goal; reopen it first.",
    };
  }

  const numericBalance = parseStrictNumber(currentBalance);
  if (numericBalance === null || toMinorUnits(numericBalance) < 0) {
    return {
      valid: false,
      requested_amount: null,
      available_balance: null,
      remaining_balance_after: null,
      error_code: "invalid_balance",
      error: "Current goal balance is invalid.",
    };
  }

  const balanceMinor = toMinorUnits(numericBalance);
  const availableBalance = fromMinorUnits(balanceMinor);

  const numericAmount = parseStrictNumber(requestedAmount);
  if (numericAmount === null) {
    return {
      valid: false,
      requested_amount: null,
      available_balance: availableBalance,
      remaining_balance_after: null,
      error_code: "invalid_amount",
      error: "Withdrawal amount must be a valid number.",
    };
  }

  const requestedMinor = toMinorUnits(numericAmount);
  if (numericAmount <= 0 || requestedMinor <= 0) {
    return {
      valid: false,
      requested_amount: numericAmount,
      available_balance: availableBalance,
      remaining_balance_after: null,
      error_code: "non_positive_amount",
      error: "Withdrawal amount must be greater than zero.",
    };
  }

  if (requestedMinor > balanceMinor) {
    return {
      valid: false,
      requested_amount: fromMinorUnits(requestedMinor),
      available_balance: availableBalance,
      remaining_balance_after: null,
      error_code: "exceeds_balance",
      error: "Withdrawal amount exceeds the current goal balance.",
    };
  }

  return {
    valid: true,
    requested_amount: fromMinorUnits(requestedMinor),
    available_balance: availableBalance,
    remaining_balance_after: fromMinorUnits(balanceMinor - requestedMinor),
    error_code: null,
    error: null,
  };
}

export interface CalculateSuggestedMonthlyContributionParams {
  targetAmount: number;
  currentAmount: number;
  currency: string;
  targetDate: string | null | undefined;
  referenceDate: string;
  status?: SavingsGoalStatus;
}

/**
 * Compute a deterministic mathematical planning estimate:
 *   ceil(remaining_to_target / remaining_months) in integer minor units.
 * Ceiling division guarantees `remaining_months * suggested_monthly_amount >= remaining_to_target`
 * and prevents positive remaining targets from ever rounding down to 0.
 * Never divides by zero (same-month target dates use remaining_months = 1).
 * Returns an explicitly typed unavailable result for invalid currencies, archived goals,
 * invalid/past target dates, invalid balances/targets, or already-reached goals.
 */
export function calculateSuggestedMonthlyContribution(
  params: CalculateSuggestedMonthlyContributionParams
): SuggestedMonthlyContributionResult {
  const normalizedCurrency = normalizeSupportedGoalCurrency(params?.currency);
  const resultCurrency = normalizedCurrency ?? "";

  const makeUnavailable = (
    reason: NonNullable<SuggestedMonthlyContributionResult["unavailable_reason"]>,
    message: string,
    remainingToTarget = 0,
    targetDate: string | null = null
  ): SuggestedMonthlyContributionResult => ({
    available: false,
    is_estimate: true,
    currency: resultCurrency,
    remaining_to_target: remainingToTarget,
    remaining_months: null,
    suggested_monthly_amount: null,
    target_date: targetDate,
    unavailable_reason: reason,
    message,
  });

  if (!normalizedCurrency) {
    return makeUnavailable(
      "invalid_currency",
      "Goal currency must be a supported currency (NGN, USD, EUR, GBP)."
    );
  }

  if (params.status === "archived") {
    return makeUnavailable(
      "goal_archived",
      "Planning estimate is unavailable for archived goals."
    );
  }

  const rawTarget = parseStrictNumber(params.targetAmount);
  const targetMinor = rawTarget !== null ? toMinorUnits(rawTarget) : 0;
  if (rawTarget === null || targetMinor <= 0) {
    return makeUnavailable(
      "invalid_target_amount",
      "Goal target amount must be greater than zero."
    );
  }

  const rawCurrent = parseStrictNumber(params.currentAmount);
  const currentMinor = rawCurrent !== null ? toMinorUnits(rawCurrent) : -1;
  if (rawCurrent === null || currentMinor < 0) {
    return makeUnavailable(
      "negative_goal_balance",
      "Goal balance cannot be negative."
    );
  }

  const remainingMinor = Math.max(0, targetMinor - currentMinor);
  const remainingToTarget = fromMinorUnits(remainingMinor);

  if (remainingMinor === 0) {
    return makeUnavailable(
      "goal_already_reached",
      "Goal target has already been reached.",
      0,
      typeof params.targetDate === "string" ? params.targetDate.trim() : null
    );
  }

  if (
    params.targetDate === null ||
    params.targetDate === undefined ||
    (typeof params.targetDate === "string" && params.targetDate.trim() === "")
  ) {
    return makeUnavailable(
      "missing_target_date",
      "A target date is required to calculate a monthly savings estimate.",
      remainingToTarget,
      null
    );
  }

  const parsedTarget = parseCanonicalGoalDate(params.targetDate);
  if (!parsedTarget) {
    return makeUnavailable(
      "invalid_target_date",
      "Target date must be a valid YYYY-MM-DD calendar date.",
      remainingToTarget,
      null
    );
  }

  const parsedRef = parseCanonicalGoalDate(params.referenceDate);
  if (!parsedRef) {
    return makeUnavailable(
      "invalid_reference_date",
      "Reference date must be a valid YYYY-MM-DD calendar date.",
      remainingToTarget,
      parsedTarget.key
    );
  }

  if (parsedTarget.key < parsedRef.key) {
    return makeUnavailable(
      "past_target_date",
      "Target date is in the past.",
      remainingToTarget,
      parsedTarget.key
    );
  }

  const monthDiff =
    (parsedTarget.year - parsedRef.year) * 12 +
    (parsedTarget.month - parsedRef.month);
  const remainingMonths = Math.max(1, monthDiff);
  const quotient = Math.trunc(remainingMinor / remainingMonths);
  const remainder = remainingMinor % remainingMonths;
  const suggestedMinor = remainder > 0 ? quotient + 1 : quotient;

  return {
    available: true,
    is_estimate: true,
    currency: normalizedCurrency,
    remaining_to_target: remainingToTarget,
    remaining_months: remainingMonths,
    suggested_monthly_amount: fromMinorUnits(suggestedMinor),
    target_date: parsedTarget.key,
    unavailable_reason: null,
    message: null,
  };
}

/**
 * Convenience wrapper deriving current balance from the contribution ledger before
 * calculating the suggested monthly planning estimate.
 */
export function calculateGoalSuggestedMonthlyContribution(
  goal: Pick<
    SavingsGoal,
    "id" | "target_amount" | "currency" | "target_date" | "status"
  >,
  contributions: ReadonlyArray<Partial<SavingsGoalContribution>>,
  referenceDate: string
): SuggestedMonthlyContributionResult {
  const currency = normalizeSupportedGoalCurrency(goal?.currency);
  if (!currency) {
    return {
      available: false,
      is_estimate: true,
      currency: "",
      remaining_to_target: 0,
      remaining_months: null,
      suggested_monthly_amount: null,
      target_date: goal?.target_date ?? null,
      unavailable_reason: "invalid_currency",
      message: "Goal currency must be a supported currency (NGN, USD, EUR, GBP).",
    };
  }

  const balance = calculateContributionBalance(contributions, goal.id);
  if (!balance.available) {
    const rawTarget = parseStrictNumber(goal.target_amount);
    const targetAmount =
      rawTarget !== null && toMinorUnits(rawTarget) > 0
        ? fromMinorUnits(toMinorUnits(rawTarget))
        : 0;
    const isInvalidLedger = balance.unavailable_reason === "invalid_ledger";

    return {
      available: false,
      is_estimate: true,
      currency,
      remaining_to_target: targetAmount,
      remaining_months: null,
      suggested_monthly_amount: null,
      target_date: goal.target_date,
      unavailable_reason: isInvalidLedger
        ? "invalid_ledger"
        : "negative_goal_balance",
      message: isInvalidLedger
        ? "Goal contribution ledger contains invalid entries."
        : "Goal ledger balance cannot be negative.",
    };
  }

  return calculateSuggestedMonthlyContribution({
    targetAmount: goal.target_amount,
    currentAmount: balance.current_amount,
    currency,
    targetDate: goal.target_date,
    referenceDate,
    status: goal.status,
  });
}

/**
 * Explicitly convert a goal amount between supported currencies without silently falling back to 1.
 */
export function convertGoalCurrencyAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  options: CurrencyRateOptions = {}
): ConvertedAmountResult {
  const from = normalizeSupportedGoalCurrency(fromCurrency);
  const to = normalizeSupportedGoalCurrency(toCurrency);
  const rawFrom =
    typeof fromCurrency === "string" ? fromCurrency.trim().toUpperCase() : "";
  const rawTo =
    typeof toCurrency === "string" ? toCurrency.trim().toUpperCase() : "";

  if (!from || !to) {
    return {
      available: false,
      amount: null,
      from_currency: rawFrom,
      to_currency: rawTo,
      rate: null,
      unavailable_reason: "invalid_currency",
    };
  }

  const numericAmount = parseStrictNumber(amount);
  if (numericAmount === null) {
    return {
      available: false,
      amount: null,
      from_currency: from,
      to_currency: to,
      rate: null,
      unavailable_reason: "invalid_amount",
    };
  }

  const resolved = resolveCurrencyRate(from, to, options);
  if (!resolved.available || resolved.rate === null) {
    return {
      available: false,
      amount: null,
      from_currency: from,
      to_currency: to,
      rate: null,
      unavailable_reason: "missing_exchange_rate",
    };
  }

  const convertedAmount =
    resolved.rate === 1
      ? fromMinorUnits(toMinorUnits(numericAmount))
      : convertWithRate(numericAmount, resolved.rate);

  return {
    available: true,
    amount: convertedAmount,
    from_currency: from,
    to_currency: to,
    rate: resolved.rate,
    unavailable_reason: null,
  };
}

/**
 * Aggregate savings goals strictly per supported currency without combining distinct currencies.
 * Rejects blank/malformed currencies cleanly without defaulting to NGN.
 * Optionally converts into `displayCurrency` ONLY when explicit conversion rates exist
 * for every included currency bucket.
 */
export function summarizeSavingsGoalsByCurrency(
  goals: ReadonlyArray<
    Pick<SavingsGoal, "id" | "target_amount" | "currency" | "status">
  >,
  contributions: ReadonlyArray<Partial<SavingsGoalContribution>>,
  options: CurrencyRateOptions & {
    displayCurrency?: SupportedCurrency;
    includeArchivedInTotals?: boolean;
  } = {}
): SavingsGoalsCurrencySummary {
  const safeGoals = Array.isArray(goals) ? goals : [];
  const safeContributions = Array.isArray(contributions) ? contributions : [];
  const includeArchived = Boolean(options.includeArchivedInTotals);

  const buckets = new Map<
    string,
    {
      currency: string;
      goal_count: number;
      active_goal_count: number;
      completed_goal_count: number;
      archived_goal_count: number;
      targetMinor: number;
      currentMinor: number;
      remainingMinor: number;
    }
  >();

  let hasInvalidGoalCurrency = false;

  for (const goal of safeGoals) {
    if (!goal) continue;
    if (!includeArchived && goal.status === "archived") {
      continue;
    }

    const curr = normalizeSupportedGoalCurrency(goal.currency);
    if (!curr) {
      hasInvalidGoalCurrency = true;
      continue;
    }

    const progress = calculateGoalProgress(goal, safeContributions);
    let bucket = buckets.get(curr);
    if (!bucket) {
      bucket = {
        currency: curr,
        goal_count: 0,
        active_goal_count: 0,
        completed_goal_count: 0,
        archived_goal_count: 0,
        targetMinor: 0,
        currentMinor: 0,
        remainingMinor: 0,
      };
      buckets.set(curr, bucket);
    }

    bucket.goal_count += 1;
    if (goal.status === "active") bucket.active_goal_count += 1;
    else if (goal.status === "completed") bucket.completed_goal_count += 1;
    else if (goal.status === "archived") bucket.archived_goal_count += 1;

    if (progress.available) {
      bucket.targetMinor += toMinorUnits(progress.target_amount);
      bucket.currentMinor += toMinorUnits(progress.current_amount);
      bucket.remainingMinor += toMinorUnits(progress.remaining_to_target);
    }
  }

  const byCurrency: CurrencyGoalTotal[] = Array.from(buckets.values())
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((b) => ({
      currency: b.currency,
      goal_count: b.goal_count,
      active_goal_count: b.active_goal_count,
      completed_goal_count: b.completed_goal_count,
      archived_goal_count: b.archived_goal_count,
      total_target: fromMinorUnits(b.targetMinor),
      total_current: fromMinorUnits(b.currentMinor),
      total_remaining: fromMinorUnits(b.remainingMinor),
    }));

  const hasMultipleCurrencies = byCurrency.length > 1;
  const hasDisplayCurrencyOption = options.displayCurrency !== undefined;
  const displayCurrency = hasDisplayCurrencyOption
    ? normalizeSupportedGoalCurrency(options.displayCurrency)
    : null;

  if (hasInvalidGoalCurrency || (hasDisplayCurrencyOption && !displayCurrency)) {
    return {
      by_currency: byCurrency,
      has_multiple_currencies: hasMultipleCurrencies,
      display_currency: displayCurrency,
      total_target_converted: null,
      total_current_converted: null,
      total_remaining_converted: null,
      conversion_unavailable: true,
      unavailable_reason: "invalid_currency",
    };
  }

  if (!displayCurrency) {
    return {
      by_currency: byCurrency,
      has_multiple_currencies: hasMultipleCurrencies,
      display_currency: null,
      total_target_converted: null,
      total_current_converted: null,
      total_remaining_converted: null,
      conversion_unavailable: false,
      unavailable_reason: null,
    };
  }

  let totalTargetMinor = 0;
  let totalCurrentMinor = 0;
  let totalRemainingMinor = 0;

  for (const bucket of byCurrency) {
    const convTarget = convertGoalCurrencyAmount(
      bucket.total_target,
      bucket.currency,
      displayCurrency,
      options
    );
    const convCurrent = convertGoalCurrencyAmount(
      bucket.total_current,
      bucket.currency,
      displayCurrency,
      options
    );
    const convRemaining = convertGoalCurrencyAmount(
      bucket.total_remaining,
      bucket.currency,
      displayCurrency,
      options
    );

    if (
      !convTarget.available ||
      convTarget.amount === null ||
      !convCurrent.available ||
      convCurrent.amount === null ||
      !convRemaining.available ||
      convRemaining.amount === null
    ) {
      return {
        by_currency: byCurrency,
        has_multiple_currencies: hasMultipleCurrencies,
        display_currency: displayCurrency,
        total_target_converted: null,
        total_current_converted: null,
        total_remaining_converted: null,
        conversion_unavailable: true,
        unavailable_reason:
          convTarget.unavailable_reason ?? "missing_exchange_rate",
      };
    }

    totalTargetMinor += toMinorUnits(convTarget.amount);
    totalCurrentMinor += toMinorUnits(convCurrent.amount);
    totalRemainingMinor += toMinorUnits(convRemaining.amount);
  }

  return {
    by_currency: byCurrency,
    has_multiple_currencies: hasMultipleCurrencies,
    display_currency: displayCurrency,
    total_target_converted: fromMinorUnits(totalTargetMinor),
    total_current_converted: fromMinorUnits(totalCurrentMinor),
    total_remaining_converted: fromMinorUnits(totalRemainingMinor),
    conversion_unavailable: false,
    unavailable_reason: null,
  };
}

export interface FoldGoalContributionReversalsResult {
  valid: boolean;
  activeContributions: SavingsGoalContribution[];
  reversedIds: Set<number>;
  unavailableReason: "invalid_ledger" | null;
}

/**
 * Fold append-only 'reversal' rows against their target 'deposit' or 'withdrawal' rows
 * for a savings goal, validating reversal integrity (no self-reversals, no duplicate
 * reversals, no reversal chains, matching entry_type, amount, currency, goal_id, user_id).
 */
export function foldGoalContributionReversals(
  entries: ReadonlyArray<Partial<SavingsGoalContributionLedgerEntry>>,
  goalId?: number
): FoldGoalContributionReversalsResult {
  const makeInvalid = (): FoldGoalContributionReversalsResult => ({
    valid: false,
    activeContributions: [],
    reversedIds: new Set<number>(),
    unavailableReason: "invalid_ledger",
  });

  if (!Array.isArray(entries)) {
    return makeInvalid();
  }

  const baseEntriesById = new Map<number, Partial<SavingsGoalContributionLedgerEntry>>();
  const orderedBaseEntries: Partial<SavingsGoalContributionLedgerEntry>[] = [];
  const reversals: Partial<SavingsGoalContributionLedgerEntry>[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      return makeInvalid();
    }

    if (goalId !== undefined) {
      const entryGoalId = parseStrictNumber(entry.goal_id);
      if (
        entryGoalId === null ||
        !Number.isInteger(entryGoalId) ||
        entryGoalId !== goalId
      ) {
        continue;
      }
    }

    if (entry.entry_type === "reversal") {
      reversals.push(entry);
    } else if (entry.entry_type === "deposit" || entry.entry_type === "withdrawal") {
      const idNum = parseStrictNumber(entry.id);
      if (idNum !== null) {
        if (!Number.isInteger(idNum) || idNum <= 0 || baseEntriesById.has(idNum)) {
          return makeInvalid();
        }
        baseEntriesById.set(idNum, entry);
      }
      orderedBaseEntries.push(entry);
    } else {
      return makeInvalid();
    }
  }

  const reversedIds = new Set<number>();

  for (const rev of reversals) {
    const targetId = parseStrictNumber(rev.reversed_contribution_id);
    if (targetId === null || !Number.isInteger(targetId) || targetId <= 0) {
      return makeInvalid();
    }
    const revId = parseStrictNumber(rev.id);
    if (revId !== null && revId === targetId) {
      return makeInvalid();
    }
    if (reversedIds.has(targetId)) {
      return makeInvalid();
    }

    const target = baseEntriesById.get(targetId);
    if (!target) {
      return makeInvalid();
    }
    if (rev.reversed_entry_type !== target.entry_type) {
      return makeInvalid();
    }

    const revAmt = parseStrictNumber(rev.amount);
    const targetAmt = parseStrictNumber(target.amount);
    if (
      revAmt === null ||
      targetAmt === null ||
      revAmt <= 0 ||
      targetAmt <= 0 ||
      toMinorUnits(revAmt) !== toMinorUnits(targetAmt)
    ) {
      return makeInvalid();
    }

    if (
      rev.currency !== undefined &&
      target.currency !== undefined &&
      String(rev.currency).trim().toUpperCase() !==
        String(target.currency).trim().toUpperCase()
    ) {
      return makeInvalid();
    }

    if (
      rev.user_id !== undefined &&
      target.user_id !== undefined &&
      Number(rev.user_id) !== Number(target.user_id)
    ) {
      return makeInvalid();
    }

    reversedIds.add(targetId);
  }

  const activeContributions: SavingsGoalContribution[] = [];
  for (const entry of orderedBaseEntries) {
    const entryId = parseStrictNumber(entry.id);
    if (entryId !== null && reversedIds.has(entryId)) {
      continue;
    }
    activeContributions.push(entry as SavingsGoalContribution);
  }

  return {
    valid: true,
    activeContributions,
    reversedIds,
    unavailableReason: null,
  };
}

/**
 * Calculate net goal balance over an append-only ledger that may contain 'reversal' entries.
 */
export function calculateContributionBalanceWithReversals(
  ledgerEntries: ReadonlyArray<Partial<SavingsGoalContributionLedgerEntry>>,
  goalId?: number
): ContributionBalanceResult {
  const folded = foldGoalContributionReversals(ledgerEntries, goalId);
  if (!folded.valid) {
    return {
      available: false,
      current_amount: 0,
      total_deposits: 0,
      total_withdrawals: 0,
      contribution_count: 0,
      deposit_count: 0,
      withdrawal_count: 0,
      unavailable_reason: "invalid_ledger",
    };
  }
  return calculateContributionBalance(folded.activeContributions, goalId);
}

/**
 * Calculate goal progress over an append-only ledger that may contain 'reversal' entries.
 */
export function calculateGoalProgressWithReversals(
  goal: Pick<SavingsGoal, "id" | "target_amount" | "currency" | "status">,
  ledgerEntries: ReadonlyArray<Partial<SavingsGoalContributionLedgerEntry>>
): SavingsGoalProgressResult {
  const folded = foldGoalContributionReversals(ledgerEntries, goal.id);
  if (!folded.valid) {
    return calculateGoalProgress(goal, [
      { goal_id: goal.id, entry_type: "reversal" as any, amount: -1 },
    ]);
  }
  return calculateGoalProgress(goal, folded.activeContributions);
}

export interface IncomeClassificationMetadataOptions {
  reversalTransactionIds?: ReadonlySet<number> | ReadonlyArray<number>;
  goalWithdrawalTransactionIds?: ReadonlySet<number> | ReadonlyArray<number>;
}

function isMetadataOptionsObject(
  value: unknown
): value is IncomeClassificationMetadataOptions {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Set)
  );
}

function normalizeTransactionIdLookup(
  raw: ReadonlySet<number> | ReadonlyArray<number> | undefined
): ReadonlySet<number> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const set = new Set<number>();
  const iter = Array.isArray(raw) ? raw : Array.from(raw);
  for (const id of iter) {
    const parsed = parsePositivePgInt4(id);
    if (parsed !== null) {
      set.add(parsed);
    }
  }
  return set;
}

/**
 * Classify a transaction's income source explicitly into:
 * - "reversal_compensation" (Stage 4 deposit reversal compensating income)
 * - "goal_withdrawal" (Stage 4 cash-flow-linked savings goal withdrawal)
 * - "earned_income" (only when sufficient metadata confirms it is neither Stage 4 inflow)
 * - "unclassified" (when metadata is missing, unavailable, incomplete, conflicting, or tx id is invalid)
 *
 * Returns null for non-income transactions without altering Stage 1-3 Safe-to-Spend math.
 */
export function classifyTransactionIncomeSource(
  tx: Pick<
    Partial<Transaction>,
    | "id"
    | "type"
    | "is_reversal_compensation"
    | "is_goal_withdrawal"
    | "income_classification"
  >,
  metadataOrReversalIds?:
    | IncomeClassificationMetadataOptions
    | ReadonlySet<number>
    | ReadonlyArray<number>,
  goalWithdrawalTransactionIds?: ReadonlySet<number> | ReadonlyArray<number>
): TransactionIncomeClassification | null {
  if (!tx || tx.type !== "income") {
    return null;
  }

  let reversalInput: ReadonlySet<number> | ReadonlyArray<number> | undefined;
  let withdrawalInput: ReadonlySet<number> | ReadonlyArray<number> | undefined;

  if (isMetadataOptionsObject(metadataOrReversalIds)) {
    reversalInput = metadataOrReversalIds.reversalTransactionIds;
    withdrawalInput = metadataOrReversalIds.goalWithdrawalTransactionIds;
  } else {
    reversalInput = metadataOrReversalIds;
    withdrawalInput = goalWithdrawalTransactionIds;
  }

  const reversalSet = normalizeTransactionIdLookup(reversalInput);
  const withdrawalSet = normalizeTransactionIdLookup(withdrawalInput);
  const idNum = parsePositivePgInt4(tx.id);

  const explicitReversal =
    tx.is_reversal_compensation === true ||
    tx.income_classification === "reversal_compensation";
  const explicitWithdrawal =
    tx.is_goal_withdrawal === true ||
    tx.income_classification === "goal_withdrawal";

  const matchedReversalById =
    idNum !== null && reversalSet !== undefined && reversalSet.has(idNum);
  const matchedWithdrawalById =
    idNum !== null && withdrawalSet !== undefined && withdrawalSet.has(idNum);

  const isReversal = explicitReversal || matchedReversalById;
  const isWithdrawal = explicitWithdrawal || matchedWithdrawalById;

  if (isReversal && isWithdrawal) {
    return "unclassified";
  }
  if (isReversal) {
    return "reversal_compensation";
  }
  if (isWithdrawal) {
    return "goal_withdrawal";
  }

  if (
    tx.income_classification === "unclassified" ||
    tx.is_reversal_compensation === null ||
    tx.is_goal_withdrawal === null
  ) {
    return "unclassified";
  }

  // Never classify as earned_income when transaction ID is missing or invalid
  if (idNum === null) {
    return "unclassified";
  }

  const knownNotReversal =
    (reversalSet !== undefined && !reversalSet.has(idNum)) ||
    tx.is_reversal_compensation === false;
  const knownNotWithdrawal =
    (withdrawalSet !== undefined && !withdrawalSet.has(idNum)) ||
    tx.is_goal_withdrawal === false;

  if (knownNotReversal && knownNotWithdrawal) {
    return "earned_income";
  }

  return "unclassified";
}

/**
 * Aggregate income transactions into ordinary earned income, Stage 4 reversal
 * compensation, linked goal withdrawals, and unclassified income using minor-unit integer arithmetic.
 */
export function summarizeIncomeClassification(
  transactions: ReadonlyArray<
    Pick<
      Partial<Transaction>,
      | "id"
      | "type"
      | "amount"
      | "is_reversal_compensation"
      | "is_goal_withdrawal"
      | "income_classification"
    >
  >,
  metadataOrReversalIds?:
    | IncomeClassificationMetadataOptions
    | ReadonlySet<number>
    | ReadonlyArray<number>,
  goalWithdrawalTransactionIds?: ReadonlySet<number> | ReadonlyArray<number>
): IncomeClassificationSummary {
  let metadataArg:
    | IncomeClassificationMetadataOptions
    | undefined;

  if (isMetadataOptionsObject(metadataOrReversalIds)) {
    metadataArg = {
      reversalTransactionIds: normalizeTransactionIdLookup(
        metadataOrReversalIds.reversalTransactionIds
      ),
      goalWithdrawalTransactionIds: normalizeTransactionIdLookup(
        metadataOrReversalIds.goalWithdrawalTransactionIds
      ),
    };
  } else {
    metadataArg = {
      reversalTransactionIds: normalizeTransactionIdLookup(metadataOrReversalIds),
      goalWithdrawalTransactionIds: normalizeTransactionIdLookup(
        goalWithdrawalTransactionIds
      ),
    };
  }

  let earnedMinor = 0;
  let reversalMinor = 0;
  let withdrawalMinor = 0;
  let unclassifiedMinor = 0;
  let earnedCount = 0;
  let reversalCount = 0;
  let withdrawalCount = 0;
  let unclassifiedCount = 0;

  if (Array.isArray(transactions)) {
    for (const tx of transactions) {
      if (!tx || tx.type !== "income") {
        continue;
      }
      const amt = Number(tx.amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        continue;
      }
      const amtMinor = toMinorUnits(amt);
      if (amtMinor <= 0) {
        continue;
      }

      const classification = classifyTransactionIncomeSource(tx, metadataArg);
      if (classification === "reversal_compensation") {
        reversalMinor += amtMinor;
        reversalCount += 1;
      } else if (classification === "goal_withdrawal") {
        withdrawalMinor += amtMinor;
        withdrawalCount += 1;
      } else if (classification === "earned_income") {
        earnedMinor += amtMinor;
        earnedCount += 1;
      } else {
        unclassifiedMinor += amtMinor;
        unclassifiedCount += 1;
      }
    }
  }

  return {
    ordinary_earned_income: fromMinorUnits(earnedMinor),
    reversal_compensation_income: fromMinorUnits(reversalMinor),
    goal_withdrawal_income: fromMinorUnits(withdrawalMinor),
    unclassified_income: fromMinorUnits(unclassifiedMinor),
    total_income_cashflow: fromMinorUnits(
      earnedMinor + reversalMinor + withdrawalMinor + unclassifiedMinor
    ),
    earned_income_count: earnedCount,
    reversal_compensation_count: reversalCount,
    goal_withdrawal_count: withdrawalCount,
    unclassified_income_count: unclassifiedCount,
  };
}

