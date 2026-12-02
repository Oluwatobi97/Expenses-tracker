import {
  CurrencyCommitmentTotal,
  MonthlyCommitmentsSummary,
  RecurrenceFrequency,
  RecurrenceNextDateResult,
  RecurringExpenseRule,
  UpcomingExpense,
  UpcomingExpenseDisplayState,
  UpcomingExpenseDueStatusResult,
  UpcomingExpenseStatus,
} from "../types/index.js";
import {
  CurrencyRateOptions,
  isValidMonthKey,
  resolveCurrencyRate,
} from "./budgetPlan.js";
import { convertWithRate, fromMinorUnits, toMinorUnits } from "./financial.js";

export const DUE_SOON_THRESHOLD_DAYS = 7;

const CANONICAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "paid",
  "cancelled",
]);
const VALID_FREQUENCIES: ReadonlySet<string> = new Set([
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "yearly",
]);

export interface ParsedCalendarDateParts {
  year: number;
  month: number;
  day: number;
  key: string;
}

export function isCalendarLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDaysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isCalendarLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function formatCalendarDateParts(
  year: number,
  month: number,
  day: number
): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(
    2,
    "0"
  )}-${String(day).padStart(2, "0")}`;
}

/**
 * Strictly parse a canonical YYYY-MM-DD date string without timezone assumptions.
 */
export function parseStrictCanonicalDate(
  dateInput: unknown
): ParsedCalendarDateParts | null {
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
  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    return null;
  }
  return { year, month, day, key: trimmed };
}

/**
 * Compute exact integer calendar day difference (target - reference) using UTC midnights.
 * Completely immune to host local timezone / DST transitions.
 */
export function diffCalendarDays(
  referenceParts: ParsedCalendarDateParts,
  targetParts: ParsedCalendarDateParts
): number {
  const refUtcMs = Date.UTC(
    referenceParts.year,
    referenceParts.month - 1,
    referenceParts.day
  );
  const targetUtcMs = Date.UTC(
    targetParts.year,
    targetParts.month - 1,
    targetParts.day
  );
  return Math.round((targetUtcMs - refUtcMs) / 86_400_000);
}

function addUtcDays(
  parts: ParsedCalendarDateParts,
  daysToAdd: number
): ParsedCalendarDateParts {
  const shifted = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + daysToAdd)
  );
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return {
    year,
    month,
    day,
    key: formatCalendarDateParts(year, month, day),
  };
}

function normalizeCurrencyCode(currency: unknown): string {
  if (typeof currency !== "string") {
    return "";
  }
  return currency.trim().toUpperCase();
}

/**
 * Compute display urgency state from stored status, canonical due_date, and canonical referenceDate.
 * Paid and cancelled states always take precedence over date-based urgency.
 */
export function calculateUpcomingExpenseDueStatus(
  expense: Pick<UpcomingExpense, "status" | "due_date">,
  referenceDate: string,
  dueSoonThresholdDays: number = DUE_SOON_THRESHOLD_DAYS
): UpcomingExpenseDueStatusResult {
  const makeUnavailable = (
    reason: NonNullable<UpcomingExpenseDueStatusResult["unavailable_reason"]>,
    dueDate: string | null = null,
    refDate: string | null = null
  ): UpcomingExpenseDueStatusResult => ({
    available: false,
    display_state: null,
    days_until_due: null,
    is_overdue: false,
    is_due_today: false,
    is_due_soon: false,
    due_date: dueDate,
    reference_date: refDate,
    unavailable_reason: reason,
  });

  if (
    !expense ||
    typeof expense.status !== "string" ||
    !VALID_STATUSES.has(expense.status)
  ) {
    return makeUnavailable("invalid_status");
  }

  const parsedDue = parseStrictCanonicalDate(expense.due_date);
  if (!parsedDue) {
    return makeUnavailable("invalid_due_date");
  }

  const parsedRef = parseStrictCanonicalDate(referenceDate);
  if (!parsedRef) {
    return makeUnavailable("invalid_reference_date", parsedDue.key, null);
  }

  const daysUntilDue = diffCalendarDays(parsedRef, parsedDue);
  const status: UpcomingExpenseStatus = expense.status;

  if (status === "paid") {
    return {
      available: true,
      display_state: "paid",
      days_until_due: daysUntilDue,
      is_overdue: false,
      is_due_today: false,
      is_due_soon: false,
      due_date: parsedDue.key,
      reference_date: parsedRef.key,
      unavailable_reason: null,
    };
  }

  if (status === "cancelled") {
    return {
      available: true,
      display_state: "cancelled",
      days_until_due: daysUntilDue,
      is_overdue: false,
      is_due_today: false,
      is_due_soon: false,
      due_date: parsedDue.key,
      reference_date: parsedRef.key,
      unavailable_reason: null,
    };
  }

  const safeThreshold =
    Number.isFinite(dueSoonThresholdDays) && dueSoonThresholdDays >= 0
      ? Math.trunc(dueSoonThresholdDays)
      : DUE_SOON_THRESHOLD_DAYS;

  let displayState: UpcomingExpenseDisplayState;
  if (daysUntilDue < 0) {
    displayState = "overdue";
  } else if (daysUntilDue === 0) {
    displayState = "due_today";
  } else if (daysUntilDue <= safeThreshold) {
    displayState = "due_soon";
  } else {
    displayState = "upcoming";
  }

  return {
    available: true,
    display_state: displayState,
    days_until_due: daysUntilDue,
    is_overdue: displayState === "overdue",
    is_due_today: displayState === "due_today",
    is_due_soon: displayState === "due_soon",
    due_date: parsedDue.key,
    reference_date: parsedRef.key,
    unavailable_reason: null,
  };
}

export interface CalculateMonthlyCommitmentsParams extends CurrencyRateOptions {
  monthKey: string;
  includeOverdue?: boolean;
  referenceDate?: string;
}

/**
 * Calculate pending upcoming expense commitments for a YYYY-MM month,
 * keeping currencies strictly separated and excluding paid and cancelled items.
 * When `displayCurrency` is provided, requires explicit FX rates for every currency bucket.
 */
export function calculateMonthlyCommitments(
  expenses: ReadonlyArray<
    Pick<UpcomingExpense, "amount" | "currency" | "due_date" | "status">
  >,
  params: CalculateMonthlyCommitmentsParams
): MonthlyCommitmentsSummary {
  const includeOverdue = Boolean(params?.includeOverdue);
  const displayCurrency = params?.displayCurrency ?? null;

  if (!isValidMonthKey(params?.monthKey)) {
    return {
      available: false,
      month_key: typeof params?.monthKey === "string" ? params.monthKey : "",
      include_overdue: includeOverdue,
      totals_by_currency: [],
      has_multiple_currencies: false,
      display_currency: displayCurrency,
      converted_total_amount: null,
      conversion_unavailable: false,
      conversion_unavailable_reason: null,
      excluded_invalid_date_count: 0,
      unavailable_reason: "invalid_month_key",
    };
  }

  const monthKey = params.monthKey.trim();
  let parsedRef: ParsedCalendarDateParts | null = null;
  if (params.referenceDate !== undefined) {
    parsedRef = parseStrictCanonicalDate(params.referenceDate);
    if (!parsedRef) {
      return {
        available: false,
        month_key: monthKey,
        include_overdue: includeOverdue,
        totals_by_currency: [],
        has_multiple_currencies: false,
        display_currency: displayCurrency,
        converted_total_amount: null,
        conversion_unavailable: false,
        conversion_unavailable_reason: null,
        excluded_invalid_date_count: 0,
        unavailable_reason: "invalid_reference_date",
      };
    }
  }

  const safeExpenses = Array.isArray(expenses) ? expenses : [];
  let excludedInvalidDateCount = 0;

  const buckets = new Map<
    string,
    {
      currency: string;
      currentMonthMinor: number;
      overdueMinor: number;
      currentMonthCount: number;
      overdueCount: number;
    }
  >();

  for (const expense of safeExpenses) {
    if (!expense || expense.status !== "pending") {
      continue;
    }

    const parsedDue = parseStrictCanonicalDate(expense.due_date);
    if (!parsedDue) {
      excludedInvalidDateCount += 1;
      continue;
    }

    const rawAmount = Number(expense.amount);
    const amountMinor = toMinorUnits(rawAmount);
    if (!Number.isFinite(rawAmount) || amountMinor <= 0) {
      continue;
    }

    const currency = normalizeCurrencyCode(expense.currency);
    if (!currency) {
      continue;
    }

    const dueMonthKey = parsedDue.key.slice(0, 7);
    const isCurrentMonth = dueMonthKey === monthKey;
    const isPriorMonthOverdue =
      includeOverdue &&
      dueMonthKey < monthKey &&
      (parsedRef === null || parsedDue.key < parsedRef.key);

    if (!isCurrentMonth && !isPriorMonthOverdue) {
      continue;
    }

    let bucket = buckets.get(currency);
    if (!bucket) {
      bucket = {
        currency,
        currentMonthMinor: 0,
        overdueMinor: 0,
        currentMonthCount: 0,
        overdueCount: 0,
      };
      buckets.set(currency, bucket);
    }

    if (isCurrentMonth) {
      bucket.currentMonthMinor += amountMinor;
      bucket.currentMonthCount += 1;
    } else if (isPriorMonthOverdue) {
      bucket.overdueMinor += amountMinor;
      bucket.overdueCount += 1;
    }
  }

  const totalsByCurrency: CurrencyCommitmentTotal[] = Array.from(
    buckets.values()
  )
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((b) => ({
      currency: b.currency,
      total_amount: fromMinorUnits(b.currentMonthMinor + b.overdueMinor),
      current_month_pending_amount: fromMinorUnits(b.currentMonthMinor),
      overdue_pending_amount: fromMinorUnits(b.overdueMinor),
      expense_count: b.currentMonthCount + b.overdueCount,
      current_month_count: b.currentMonthCount,
      overdue_count: b.overdueCount,
    }));

  const hasMultipleCurrencies = totalsByCurrency.length > 1;

  if (!displayCurrency) {
    return {
      available: true,
      month_key: monthKey,
      include_overdue: includeOverdue,
      totals_by_currency: totalsByCurrency,
      has_multiple_currencies: hasMultipleCurrencies,
      display_currency: null,
      converted_total_amount: null,
      conversion_unavailable: false,
      conversion_unavailable_reason: null,
      excluded_invalid_date_count: excludedInvalidDateCount,
      unavailable_reason: null,
    };
  }

  let convertedTotalMinor = 0;
  for (const bucket of totalsByCurrency) {
    const resolved = resolveCurrencyRate(
      bucket.currency,
      displayCurrency,
      params
    );
    if (!resolved.available || resolved.rate === null) {
      return {
        available: true,
        month_key: monthKey,
        include_overdue: includeOverdue,
        totals_by_currency: totalsByCurrency,
        has_multiple_currencies: hasMultipleCurrencies,
        display_currency: displayCurrency,
        converted_total_amount: null,
        conversion_unavailable: true,
        conversion_unavailable_reason: "missing_exchange_rate",
        excluded_invalid_date_count: excludedInvalidDateCount,
        unavailable_reason: null,
      };
    }
    const convertedBucketAmount =
      resolved.rate === 1
        ? bucket.total_amount
        : convertWithRate(bucket.total_amount, resolved.rate);
    convertedTotalMinor += toMinorUnits(convertedBucketAmount);
  }

  return {
    available: true,
    month_key: monthKey,
    include_overdue: includeOverdue,
    totals_by_currency: totalsByCurrency,
    has_multiple_currencies: hasMultipleCurrencies,
    display_currency: displayCurrency,
    converted_total_amount: fromMinorUnits(convertedTotalMinor),
    conversion_unavailable: false,
    conversion_unavailable_reason: null,
    excluded_invalid_date_count: excludedInvalidDateCount,
    unavailable_reason: null,
  };
}

export type RecurrenceCalculationInput = Pick<
  RecurringExpenseRule,
  "frequency" | "interval_count" | "anchor_day" | "next_due_date" | "end_date" | "is_active"
>;

/**
 * Compute the next occurrence date for a recurring expense rule using deterministic
 * calendar tuple math (no local Date.setMonth drift). Preserves `anchor_day` across
 * short months and leap years, clamping to month-end when needed.
 */
export function calculateNextRecurrenceDate(
  rule: RecurrenceCalculationInput,
  currentDueDateOverride?: string
): RecurrenceNextDateResult {
  const makeUnavailable = (
    reason: NonNullable<RecurrenceNextDateResult["unavailable_reason"]>,
    anchorDayUsed: number | null = null
  ): RecurrenceNextDateResult => ({
    available: false,
    next_due_date: null,
    anchor_day_used: anchorDayUsed,
    was_clamped: false,
    unavailable_reason: reason,
  });

  if (!rule || rule.is_active === false) {
    return makeUnavailable("inactive_rule");
  }

  if (
    typeof rule.frequency !== "string" ||
    !VALID_FREQUENCIES.has(rule.frequency)
  ) {
    return makeUnavailable("invalid_frequency");
  }

  const intervalCount = Number(rule.interval_count);
  if (!Number.isInteger(intervalCount) || intervalCount < 1) {
    return makeUnavailable("invalid_interval_count");
  }

  const currentDateInput =
    currentDueDateOverride !== undefined
      ? currentDueDateOverride
      : rule.next_due_date;
  const parsedCurrent = parseStrictCanonicalDate(currentDateInput);
  if (!parsedCurrent) {
    return makeUnavailable("invalid_current_date");
  }

  let parsedEnd: ParsedCalendarDateParts | null = null;
  if (rule.end_date !== null && rule.end_date !== undefined && rule.end_date !== "") {
    parsedEnd = parseStrictCanonicalDate(rule.end_date);
    if (!parsedEnd) {
      return makeUnavailable("invalid_end_date");
    }
  }

  if (parsedEnd !== null && parsedCurrent.key > parsedEnd.key) {
    return makeUnavailable("past_end_date");
  }

  const frequency: RecurrenceFrequency = rule.frequency;
  let nextParts: ParsedCalendarDateParts;
  let anchorDayUsed: number | null = null;
  let wasClamped = false;

  if (frequency === "weekly") {
    nextParts = addUtcDays(parsedCurrent, 7 * intervalCount);
  } else if (frequency === "biweekly") {
    nextParts = addUtcDays(parsedCurrent, 14 * intervalCount);
  } else {
    const rawAnchor = rule.anchor_day;
    if (rawAnchor !== null && rawAnchor !== undefined) {
      if (
        !Number.isInteger(Number(rawAnchor)) ||
        Number(rawAnchor) < 1 ||
        Number(rawAnchor) > 31
      ) {
        return makeUnavailable("invalid_anchor_day");
      }
      anchorDayUsed = Number(rawAnchor);
    } else {
      anchorDayUsed = parsedCurrent.day;
    }

    const monthsMultiplier =
      frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12;
    const monthsToAdd = monthsMultiplier * intervalCount;

    const zeroBasedMonth =
      parsedCurrent.year * 12 + (parsedCurrent.month - 1) + monthsToAdd;
    const targetYear = Math.floor(zeroBasedMonth / 12);
    const targetMonth = (zeroBasedMonth % 12) + 1;

    if (targetYear > 2100) {
      return makeUnavailable("exceeds_end_date", anchorDayUsed);
    }

    const maxDay = getDaysInMonth(targetYear, targetMonth);
    const targetDay = Math.min(anchorDayUsed, maxDay);
    wasClamped = targetDay < anchorDayUsed;

    nextParts = {
      year: targetYear,
      month: targetMonth,
      day: targetDay,
      key: formatCalendarDateParts(targetYear, targetMonth, targetDay),
    };
  }

  if (parsedEnd !== null && nextParts.key > parsedEnd.key) {
    return makeUnavailable("exceeds_end_date", anchorDayUsed);
  }

  return {
    available: true,
    next_due_date: nextParts.key,
    anchor_day_used: anchorDayUsed,
    was_clamped: wasClamped,
    unavailable_reason: null,
  };
}

/**
 * Generate a bounded sequence of upcoming recurrence dates starting from `rule.next_due_date`
 * while preserving `anchor_day` across every step.
 */
export function generateRecurrenceSchedule(
  rule: RecurrenceCalculationInput,
  maxOccurrences: number
): string[] {
  if (!Number.isInteger(maxOccurrences) || maxOccurrences <= 0) {
    return [];
  }
  if (!rule || rule.is_active === false) {
    return [];
  }

  const first = parseStrictCanonicalDate(rule.next_due_date);
  if (!first) {
    return [];
  }

  let parsedEnd: ParsedCalendarDateParts | null = null;
  if (rule.end_date !== null && rule.end_date !== undefined && rule.end_date !== "") {
    parsedEnd = parseStrictCanonicalDate(rule.end_date);
    if (!parsedEnd) {
      return [];
    }
  }

  if (parsedEnd !== null && first.key > parsedEnd.key) {
    return [];
  }

  const schedule: string[] = [first.key];
  let cursor = first.key;

  for (let i = 1; i < maxOccurrences; i += 1) {
    const next = calculateNextRecurrenceDate(rule, cursor);
    if (!next.available || !next.next_due_date) {
      break;
    }
    schedule.push(next.next_due_date);
    cursor = next.next_due_date;
  }

  return schedule;
}
