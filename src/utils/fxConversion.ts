import { SupportedCurrency } from "../types/index.js";
import { fromMinorUnits, toMinorUnits } from "./financial.js";
import { Stage4UnprocessableError, Stage4ValidationError } from "./stage4Errors.js";
import { parseStrictCanonicalDate } from "./upcomingExpenses.js";

export const MAX_NUMERIC_14_2 = 999_999_999_999.99;
export const MAX_MINOR_14_2 = 99_999_999_999_999n;
export const MAX_FX_RATE_18_8 = 9_999_999_999.99999999;
export const MAX_SCALED_FX_RATE_18_8 = 999_999_999_999_999_999n;
export const MAX_PG_INT4 = 2_147_483_647;

/**
 * Strictly parse a PostgreSQL INT4 positive identifier (1..2147483647).
 * Rejects non-integers, scientific notation, decimals, leading zeros, negatives, zero, and values > MAX_PG_INT4.
 */
export function parsePositivePgInt4(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= MAX_PG_INT4 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PG_INT4
      ? parsed
      : null;
  }
  return null;
}

export interface FxConversionConfirmationInput {
  amount: number;
  currency: SupportedCurrency | string;
  confirm_fx_conversion?: boolean;
  fx_rate_to_ngn?: number;
  fx_source?: string;
  expected_converted_amount_ngn?: number;
  captured_at?: string;
}

export interface ConfirmedFxSnapshot {
  currency: SupportedCurrency;
  amount: number;
  fx_rate_to_ngn: number;
  converted_amount_ngn: number;
  fx_source: string;
  fx_captured_at: string;
}

const SUPPORTED_CURRENCIES_SET: ReadonlySet<string> = new Set([
  "NGN",
  "USD",
  "EUR",
  "GBP",
]);

const ISO_TIMESTAMP_REGEX =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,6}))?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

/**
 * Strictly validate an ISO-8601 timestamp with calendar date validation (rejects rollover/locale strings).
 * Returns normalized UTC ISO string, or null if invalid.
 */
export function parseStrictIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  const match = ISO_TIMESTAMP_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }
  if (!parseStrictCanonicalDate(match[1])) {
    return null;
  }
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    return null;
  }
  return new Date(ms).toISOString();
}

export function parseDecimalToScaledBigIntSafe(
  value: number | string,
  scaleDecimals: number
): bigint | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      return null;
    }
    const negative = trimmed.startsWith("-");
    const unsigned = negative ? trimmed.slice(1) : trimmed;
    const [wholePart, fracPart = ""] = unsigned.split(".");
    const paddedFrac = fracPart.padEnd(scaleDecimals, "0").slice(0, scaleDecimals);
    const combined = BigInt((wholePart || "0") + paddedFrac);
    return negative ? -combined : combined;
  }

  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  // Reject values near or above 1e15 before calling toFixed() so exponential notation (1e21+) never occurs
  if (Math.abs(value) > 1e15) {
    return null;
  }

  const fixed = value.toFixed(scaleDecimals);
  const negative = fixed.startsWith("-");
  const unsigned = negative ? fixed.slice(1) : fixed;
  const [wholePart, fracPart = ""] = unsigned.split(".");
  const paddedFrac = fracPart.padEnd(scaleDecimals, "0").slice(0, scaleDecimals);
  const combined = BigInt(wholePart + paddedFrac);
  return negative ? -combined : combined;
}

/**
 * Compute PostgreSQL-compatible ROUND(amount * fx_rate_to_ngn, 2) using exact fixed-point integer math
 * (amount at 2 decimal places * rate at 8 decimal places, half-away-from-zero to 2 decimals).
 */
export function computeRoundedNgnEquivalent(
  amount: number,
  fxRateToNgn: number | string
): number {
  const amountMinor = parseDecimalToScaledBigIntSafe(amount, 2); // 10^2
  const rateScaled = parseDecimalToScaledBigIntSafe(fxRateToNgn, 8); // 10^8
  if (amountMinor === null || rateScaled === null) {
    throw new Stage4ValidationError(
      "Amount or exchange rate is invalid or out of supported range."
    );
  }
  if (amountMinor > MAX_MINOR_14_2) {
    throw new Stage4ValidationError(
      `Amount exceeds maximum supported NUMERIC(14,2) limit (${MAX_NUMERIC_14_2}).`
    );
  }
  if (rateScaled > MAX_SCALED_FX_RATE_18_8) {
    throw new Stage4ValidationError(
      `fx_rate_to_ngn exceeds maximum supported NUMERIC(18,8) limit (${MAX_FX_RATE_18_8}).`,
      "invalid_fx_rate"
    );
  }
  if (amountMinor <= 0n || rateScaled <= 0n) {
    return 0;
  }

  const product = amountMinor * rateScaled; // scaled by 10^10; target is 10^2 => divide by 10^8
  const divisor = 100_000_000n;
  const half = divisor / 2n;
  const quotient = product / divisor;
  const remainder = product % divisor;
  const roundedMinor = remainder >= half ? quotient + 1n : quotient;
  if (roundedMinor > MAX_MINOR_14_2) {
    throw new Stage4ValidationError(
      `Converted NGN amount exceeds maximum supported NUMERIC(14,2) limit (${MAX_NUMERIC_14_2}).`
    );
  }
  return Number(roundedMinor) / 100;
}

/**
 * Normalize fx_rate_to_ngn to NUMERIC(18, 8) precision consistently with PostgreSQL storage.
 */
export function normalizeFxRate(rate: number): number {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 || rate > MAX_FX_RATE_18_8) {
    throw new Stage4ValidationError(
      `fx_rate_to_ngn must be a positive number <= ${MAX_FX_RATE_18_8}.`,
      "invalid_fx_rate"
    );
  }
  const scaled = parseDecimalToScaledBigIntSafe(rate, 8);
  if (scaled === null || scaled <= 0n || scaled > MAX_SCALED_FX_RATE_18_8) {
    throw new Stage4ValidationError(
      `fx_rate_to_ngn must be a positive number <= ${MAX_FX_RATE_18_8}.`,
      "invalid_fx_rate"
    );
  }
  return Number(scaled) / 100_000_000;
}

/**
 * Validate FX confirmation rules and construct an immutable FX snapshot matching
 * migrations 008 (chk_goal_contrib_fx_consistency) and 009 (chk_upcoming_paid_fx_consistency).
 */
export function buildConfirmedFxSnapshot(
  input: FxConversionConfirmationInput
): ConfirmedFxSnapshot {
  const rawCurrency =
    typeof input.currency === "string"
      ? input.currency.trim().toUpperCase()
      : "";
  if (!SUPPORTED_CURRENCIES_SET.has(rawCurrency)) {
    throw new Stage4ValidationError(
      `Unsupported currency "${input.currency}". Supported currencies: NGN, USD, EUR, GBP.`
    );
  }
  const currency = rawCurrency as SupportedCurrency;

  if (
    typeof input.amount !== "number" ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0 ||
    input.amount > MAX_NUMERIC_14_2 ||
    toMinorUnits(input.amount) <= 0
  ) {
    throw new Stage4ValidationError(
      `Amount must be a positive number up to ${MAX_NUMERIC_14_2}.`
    );
  }
  const amountMinor = parseDecimalToScaledBigIntSafe(input.amount, 2);
  if (amountMinor === null || amountMinor <= 0n || amountMinor > MAX_MINOR_14_2) {
    throw new Stage4ValidationError(
      `Amount must be a positive number up to ${MAX_NUMERIC_14_2}.`
    );
  }
  const normalizedAmount = fromMinorUnits(Number(amountMinor));

  let capturedAt: string;
  if (input.captured_at !== undefined && input.captured_at !== null && input.captured_at.trim().length > 0) {
    const parsedTs = parseStrictIsoTimestamp(input.captured_at);
    if (!parsedTs) {
      throw new Stage4ValidationError("fx_captured_at must be a valid ISO-8601 timestamp.");
    }
    capturedAt = parsedTs;
  } else {
    capturedAt = new Date().toISOString();
  }

  if (currency === "NGN") {
    if (input.fx_rate_to_ngn !== undefined && input.fx_rate_to_ngn !== 1) {
      throw new Stage4ValidationError(
        "NGN cash-flow transactions must use identity exchange rate 1.",
        "invalid_fx_rate"
      );
    }
    if (
      input.fx_source !== undefined &&
      input.fx_source.trim() !== "" &&
      input.fx_source.trim() !== "identity_ngn"
    ) {
      throw new Stage4ValidationError(
        "NGN cash-flow transactions must use fx_source 'identity_ngn'."
      );
    }
    if (
      input.expected_converted_amount_ngn !== undefined &&
      (typeof input.expected_converted_amount_ngn !== "number" ||
        !Number.isFinite(input.expected_converted_amount_ngn) ||
        input.expected_converted_amount_ngn > MAX_NUMERIC_14_2 ||
        toMinorUnits(input.expected_converted_amount_ngn) !==
          toMinorUnits(normalizedAmount))
    ) {
      throw new Stage4ValidationError(
        "Converted NGN amount must match the transaction NGN amount."
      );
    }

    return {
      currency,
      amount: normalizedAmount,
      fx_rate_to_ngn: 1,
      converted_amount_ngn: normalizedAmount,
      fx_source: "identity_ngn",
      fx_captured_at: capturedAt,
    };
  }

  // Foreign currency (USD, EUR, GBP) requires explicit user confirmation + valid FX metadata
  if (input.confirm_fx_conversion !== true) {
    throw new Stage4UnprocessableError(
      `Recording a cash-flow transaction for ${currency} requires explicit user FX conversion confirmation (confirm_fx_conversion: true).`,
      "fx_confirmation_required"
    );
  }

  if (
    typeof input.fx_rate_to_ngn !== "number" ||
    !Number.isFinite(input.fx_rate_to_ngn) ||
    input.fx_rate_to_ngn <= 0 ||
    input.fx_rate_to_ngn > MAX_FX_RATE_18_8
  ) {
    throw new Stage4ValidationError(
      `A positive numeric fx_rate_to_ngn <= ${MAX_FX_RATE_18_8} is required for foreign-currency cash-flow transactions.`,
      "invalid_fx_rate"
    );
  }

  const normalizedRate = normalizeFxRate(input.fx_rate_to_ngn);
  if (!Number.isFinite(normalizedRate) || normalizedRate <= 0 || normalizedRate > MAX_FX_RATE_18_8) {
    throw new Stage4ValidationError(
      "fx_rate_to_ngn is too small or invalid.",
      "invalid_fx_rate"
    );
  }

  const fxSource =
    typeof input.fx_source === "string" ? input.fx_source.trim() : "";
  if (!fxSource || fxSource.length > 100) {
    throw new Stage4ValidationError(
      "A non-empty fx_source (max 100 chars) is required for foreign-currency cash-flow transactions."
    );
  }
  if (fxSource === "identity_ngn") {
    throw new Stage4ValidationError(
      "Foreign-currency conversions cannot use fx_source 'identity_ngn'."
    );
  }

  const convertedAmountNgn = computeRoundedNgnEquivalent(
    normalizedAmount,
    normalizedRate
  );
  if (!Number.isFinite(convertedAmountNgn) || toMinorUnits(convertedAmountNgn) <= 0) {
    throw new Stage4UnprocessableError(
      "Converted NGN amount rounds to 0.00; cannot record a zero-value cash-flow transaction.",
      "zero_converted_amount"
    );
  }
  if (convertedAmountNgn > MAX_NUMERIC_14_2) {
    throw new Stage4ValidationError(
      `Converted NGN amount exceeds maximum supported NUMERIC(14,2) limit (${MAX_NUMERIC_14_2}).`
    );
  }

  if (input.expected_converted_amount_ngn !== undefined) {
    if (
      typeof input.expected_converted_amount_ngn !== "number" ||
      !Number.isFinite(input.expected_converted_amount_ngn) ||
      input.expected_converted_amount_ngn <= 0 ||
      input.expected_converted_amount_ngn > MAX_NUMERIC_14_2 ||
      toMinorUnits(input.expected_converted_amount_ngn) !==
        toMinorUnits(convertedAmountNgn)
    ) {
      throw new Stage4ValidationError(
        `Provided converted NGN amount (${input.expected_converted_amount_ngn}) does not match rounded conversion (${convertedAmountNgn.toFixed(2)}).`
      );
    }
  }

  return {
    currency,
    amount: normalizedAmount,
    fx_rate_to_ngn: normalizedRate,
    converted_amount_ngn: convertedAmountNgn,
    fx_source: fxSource,
    fx_captured_at: capturedAt,
  };
}
