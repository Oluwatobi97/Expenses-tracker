import {
  ContributionBalanceResult,
  ConvertedAmountResult,
  CurrencyGoalTotal,
  SavingsGoal,
  SavingsGoalContribution,
  SavingsGoalProgressResult,
  SavingsGoalStatus,
  SavingsGoalsCurrencySummary,
  SuggestedMonthlyContributionResult,
  SupportedCurrency,
  WithdrawalValidationResult,
} from "../types/index.js";
import { CurrencyRateOptions, resolveCurrencyRate } from "./budgetPlan.js";
import { convertWithRate, fromMinorUnits, toMinorUnits } from "./financial.js";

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

function normalizeCurrencyCode(currency: unknown): string {
  if (typeof currency !== "string") {
    return "";
  }
  return currency.trim().toUpperCase();
}

/**
 * Calculate the net goal balance (Deposits - Withdrawals) using minor-unit integer arithmetic.
 * Negative net balances are never permitted as a valid state and return unavailable.
 */
export function calculateContributionBalance(
  contributions: ReadonlyArray<Partial<SavingsGoalContribution>>,
  goalId?: number
): ContributionBalanceResult {
  if (!Array.isArray(contributions)) {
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

  let depositMinor = 0;
  let withdrawalMinor = 0;
  let depositCount = 0;
  let withdrawalCount = 0;

  for (const entry of contributions) {
    if (!entry) continue;
    if (
      goalId !== undefined &&
      entry.goal_id !== undefined &&
      Number(entry.goal_id) !== goalId
    ) {
      continue;
    }

    const rawAmount = Number(entry.amount);
    const amountMinor = toMinorUnits(rawAmount);
    if (!Number.isFinite(rawAmount) || amountMinor <= 0) {
      continue;
    }

    if (entry.entry_type === "deposit") {
      depositMinor += amountMinor;
      depositCount += 1;
    } else if (entry.entry_type === "withdrawal") {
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
  const currency = normalizeCurrencyCode(goal.currency) || "NGN";
  const rawTarget = Number(goal.target_amount);
  const targetMinor = toMinorUnits(rawTarget);
  const isArchived = goal.status === "archived";

  const balance = calculateContributionBalance(contributions, goal.id);

  if (!Number.isFinite(rawTarget) || targetMinor <= 0) {
    return {
      available: false,
      goal_id: goal.id,
      currency,
      target_amount: Number.isFinite(rawTarget) ? Math.max(0, rawTarget) : 0,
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
      unavailable_reason: "withdrawals_exceed_deposits",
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
    const numericBalance = Number(currentBalance);
    return {
      valid: false,
      requested_amount: null,
      available_balance: Number.isFinite(numericBalance)
        ? fromMinorUnits(Math.max(0, toMinorUnits(numericBalance)))
        : null,
      remaining_balance_after: null,
      error_code: "goal_archived",
      error: "Cannot withdraw from an archived savings goal.",
    };
  }

  const numericBalance = Number(currentBalance);
  if (
    typeof currentBalance === "boolean" ||
    currentBalance === null ||
    currentBalance === undefined ||
    currentBalance === "" ||
    !Number.isFinite(numericBalance) ||
    toMinorUnits(numericBalance) < 0
  ) {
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

  const numericAmount = Number(requestedAmount);
  if (
    typeof requestedAmount === "boolean" ||
    requestedAmount === null ||
    requestedAmount === undefined ||
    requestedAmount === "" ||
    !Number.isFinite(numericAmount)
  ) {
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
 *   remaining_to_target / remaining_months
 * Never divides by zero (same-month target dates use remaining_months = 1).
 * Returns an explicitly typed unavailable result for archived goals, invalid/past
 * target dates, invalid balances/targets, or already-reached goals.
 */
export function calculateSuggestedMonthlyContribution(
  params: CalculateSuggestedMonthlyContributionParams
): SuggestedMonthlyContributionResult {
  const currency = normalizeCurrencyCode(params.currency) || "NGN";

  const makeUnavailable = (
    reason: NonNullable<SuggestedMonthlyContributionResult["unavailable_reason"]>,
    message: string,
    remainingToTarget = 0,
    targetDate: string | null = null
  ): SuggestedMonthlyContributionResult => ({
    available: false,
    is_estimate: true,
    currency,
    remaining_to_target: remainingToTarget,
    remaining_months: null,
    suggested_monthly_amount: null,
    target_date: targetDate,
    unavailable_reason: reason,
    message,
  });

  if (params.status === "archived") {
    return makeUnavailable(
      "goal_archived",
      "Planning estimate is unavailable for archived goals."
    );
  }

  const targetMinor = toMinorUnits(params.targetAmount);
  if (!Number.isFinite(Number(params.targetAmount)) || targetMinor <= 0) {
    return makeUnavailable(
      "invalid_target_amount",
      "Goal target amount must be greater than zero."
    );
  }

  const currentMinor = toMinorUnits(params.currentAmount);
  if (!Number.isFinite(Number(params.currentAmount)) || currentMinor < 0) {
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
  const suggestedMinor = Math.round(remainingMinor / remainingMonths);

  return {
    available: true,
    is_estimate: true,
    currency,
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
  const balance = calculateContributionBalance(contributions, goal.id);
  if (!balance.available) {
    return {
      available: false,
      is_estimate: true,
      currency: normalizeCurrencyCode(goal.currency) || "NGN",
      remaining_to_target: fromMinorUnits(
        Math.max(0, toMinorUnits(goal.target_amount))
      ),
      remaining_months: null,
      suggested_monthly_amount: null,
      target_date: goal.target_date,
      unavailable_reason: "negative_goal_balance",
      message: "Goal ledger balance cannot be negative.",
    };
  }

  return calculateSuggestedMonthlyContribution({
    targetAmount: goal.target_amount,
    currentAmount: balance.current_amount,
    currency: goal.currency,
    targetDate: goal.target_date,
    referenceDate,
    status: goal.status,
  });
}

/**
 * Explicitly convert a goal amount between currencies without silently falling back to 1.
 */
export function convertGoalCurrencyAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  options: CurrencyRateOptions = {}
): ConvertedAmountResult {
  const from = normalizeCurrencyCode(fromCurrency);
  const to = normalizeCurrencyCode(toCurrency);

  if (!from || !to) {
    return {
      available: false,
      amount: null,
      from_currency: from,
      to_currency: to,
      rate: null,
      unavailable_reason: "invalid_currency",
    };
  }

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount)) {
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
 * Aggregate savings goals strictly per currency without combining distinct currencies.
 * Optionally converts into `displayCurrency` ONLY when explicit conversion rates exist
 * for every non-archived currency bucket.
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

  for (const goal of safeGoals) {
    if (!goal) continue;
    if (!includeArchived && goal.status === "archived") {
      continue;
    }

    const progress = calculateGoalProgress(goal, safeContributions);
    const curr = normalizeCurrencyCode(goal.currency) || "NGN";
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
  const displayCurrency = options.displayCurrency ?? null;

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
