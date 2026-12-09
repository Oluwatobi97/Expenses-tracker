import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CreditCard, RefreshCw, X } from "lucide-react";
import { UpcomingExpense } from "../../types/index.js";
import { PayUpcomingExpenseRequest } from "../../services/api.js";
import { computeRoundedNgnEquivalent } from "../../utils/fxConversion.js";
import {
  FX_SOURCE_API_VERIFIED,
  FX_SOURCE_USER_CONFIRMED,
  FxRateConfirmationState,
  applyFxConfirmationToggle,
  applyFxRateEdit,
  applyFxRateRetryResult,
  applyFxSourceEdit,
  classifyUpcomingExpenseActionError,
  doesConfirmedFxSnapshotMatch,
  formatGoalDate,
  formatGoalMoney,
  getLocalTodayIsoDate,
  initFxRateConfirmationState,
  isLiveVerifiedRateMatch,
  toStage4Currency,
  validatePayUpcomingExpenseFormInput,
} from "./stage4UiUtils.js";

interface PayUpcomingExpenseModalProps {
  isOpen: boolean;
  expense: UpcomingExpense | null;
  isSubmitting: boolean;
  getVerifiedExchangeRate: (
    fromCurrency: string,
    toCurrency: string
  ) => number | null;
  ensureExchangeRates: (baseCurrencies: ReadonlyArray<string>) => Promise<void>;
  onClose: () => void;
  onSubmitPayment: (
    expenseId: number,
    payload: PayUpcomingExpenseRequest
  ) => Promise<void>;
  onRefreshAfterConflict?: () => Promise<void>;
}

export function PayUpcomingExpenseModal({
  isOpen,
  expense,
  isSubmitting,
  getVerifiedExchangeRate,
  ensureExchangeRates,
  onClose,
  onSubmitPayment,
  onRefreshAfterConflict,
}: PayUpcomingExpenseModalProps) {
  const expenseId = expense?.id ?? null;
  const expenseCurrency = toStage4Currency(expense?.currency, "NGN");
  const isForeignCurrency = expenseCurrency !== "NGN";

  const [paymentDate, setPaymentDate] = useState(() => getLocalTodayIsoDate());
  const [fxState, setFxState] = useState<FxRateConfirmationState>(() =>
    initFxRateConfirmationState(expenseCurrency, null)
  );
  const [loadingRates, setLoadingRates] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittingLocal, setSubmittingLocal] = useState(false);

  // Per-modal synchronous submit guard indexed by expense ID
  const inFlightPaymentIdsRef = useRef<Set<number>>(new Set());

  const getVerifiedExchangeRateRef = useRef(getVerifiedExchangeRate);
  getVerifiedExchangeRateRef.current = getVerifiedExchangeRate;
  const ensureExchangeRatesRef = useRef(ensureExchangeRates);
  ensureExchangeRatesRef.current = ensureExchangeRates;

  const cachedVerifiedRate = isOpen
    ? getVerifiedExchangeRate(expenseCurrency, "NGN")
    : null;

  const isFxConfirmed = doesConfirmedFxSnapshotMatch(
    fxState.confirmedSnapshot,
    fxState.fxRateToNgn,
    fxState.fxSource,
    expenseCurrency
  );

  const liveRateMatchesInput = isLiveVerifiedRateMatch(
    fxState.fxRateToNgn,
    cachedVerifiedRate
  );

  useEffect(() => {
    if (!isOpen || expenseId === null) return;
    setPaymentDate(getLocalTodayIsoDate());
    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(false);

    const initialRate =
      expenseCurrency !== "NGN"
        ? getVerifiedExchangeRateRef.current(expenseCurrency, "NGN")
        : null;
    setFxState(initFxRateConfirmationState(expenseCurrency, initialRate));
  }, [isOpen, expenseId, expenseCurrency]);

  useEffect(() => {
    if (!isOpen || !isForeignCurrency) return;
    const currentCached = getVerifiedExchangeRateRef.current(
      expenseCurrency,
      "NGN"
    );
    if (currentCached !== null) {
      setFxState((prev) =>
        prev.fxRateToNgn.trim() === ""
          ? applyFxRateRetryResult(prev, expenseCurrency, currentCached)
          : prev
      );
      return;
    }

    let cancelled = false;
    setLoadingRates(true);
    void ensureExchangeRatesRef
      .current([expenseCurrency])
      .then(() => {
        if (cancelled) return;
        const fetched = getVerifiedExchangeRateRef.current(
          expenseCurrency,
          "NGN"
        );
        if (fetched !== null) {
          setFxState((prev) =>
            prev.fxRateToNgn.trim() === ""
              ? applyFxRateRetryResult(prev, expenseCurrency, fetched)
              : prev
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingRates(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, isForeignCurrency, expenseCurrency]);

  const busy = isSubmitting || submittingLocal;

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, busy, onClose]);

  const previewNgnAmount = useMemo(() => {
    if (!expense || !Number.isFinite(expense.amount) || expense.amount <= 0) {
      return null;
    }
    if (expenseCurrency === "NGN") {
      try {
        return computeRoundedNgnEquivalent(expense.amount, 1);
      } catch {
        return null;
      }
    }
    const rate = Number(fxState.fxRateToNgn);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    try {
      return computeRoundedNgnEquivalent(expense.amount, rate);
    } catch {
      return null;
    }
  }, [expense, expenseCurrency, fxState.fxRateToNgn]);

  if (!isOpen || !expense) {
    return null;
  }

  const handleRetryRates = async () => {
    if (!isForeignCurrency || busy) return;
    setLoadingRates(true);
    try {
      await ensureExchangeRatesRef.current([expenseCurrency]);
      const rate = getVerifiedExchangeRateRef.current(expenseCurrency, "NGN");
      setFxState((prev) => applyFxRateRetryResult(prev, expenseCurrency, rate));
      if (rate !== null) {
        setErrors((prev) => ({
          ...prev,
          fxRateToNgn: "",
          fxSource: "",
          confirmFxConversion: "",
        }));
      }
    } finally {
      setLoadingRates(false);
    }
  };

  const submitBlockedByFx =
    isForeignCurrency &&
    (!isFxConfirmed || previewNgnAmount === null || previewNgnAmount <= 0);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || inFlightPaymentIdsRef.current.has(expense.id)) {
      return;
    }

    const validation = validatePayUpcomingExpenseFormInput(
      {
        paymentDate,
        confirmFxConversion: isFxConfirmed,
        fxRateToNgn: fxState.fxRateToNgn,
        fxSource: fxState.fxSource,
        confirmedFxSnapshot: fxState.confirmedSnapshot,
      },
      {
        expenseAmount: expense.amount,
        expenseCurrency,
        expenseStatus: expense.status,
        verifiedLiveRate: cachedVerifiedRate,
      }
    );

    if (!validation.valid || !validation.payload) {
      setErrors(validation.errors);
      return;
    }

    inFlightPaymentIdsRef.current.add(expense.id);
    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(true);

    try {
      await onSubmitPayment(expense.id, validation.payload);
      onClose();
    } catch (err) {
      const classified = classifyUpcomingExpenseActionError(
        err,
        "Failed to record upcoming expense payment."
      );
      if (classified.kind === "fx_confirmation_required") {
        setFxState((prev) =>
          applyFxConfirmationToggle(prev, false, expenseCurrency)
        );
        setErrors((prev) => ({
          ...prev,
          confirmFxConversion: classified.message,
        }));
      }
      if (classified.shouldRefreshExpenses && onRefreshAfterConflict) {
        void onRefreshAfterConflict();
      }
      setSubmitError(classified.message);
    } finally {
      inFlightPaymentIdsRef.current.delete(expense.id);
      setSubmittingLocal(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pay-expense-modal-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden my-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-800">
          <div className="min-w-0">
            <h2
              id="pay-expense-modal-title"
              className="text-lg font-semibold text-gray-900 dark:text-white truncate"
            >
              Confirm Expense Payment
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate">
              {expense.title} · Due {formatGoalDate(expense.due_date)} ·{" "}
              <span className="font-medium text-gray-700 dark:text-gray-200 tabular-nums">
                {formatGoalMoney(expense.amount, expenseCurrency)}
              </span>
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close payment modal"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4" noValidate>
          {submitError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          )}

          {errors.general && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errors.general}</span>
            </div>
          )}

          {/* Cash-flow & Safe-to-Spend Notice */}
          <div className="rounded-xl border border-cyan-200 dark:border-cyan-800/70 bg-cyan-50/70 dark:bg-cyan-950/30 p-3.5 text-xs text-cyan-900 dark:text-cyan-200 space-y-1">
            <p className="font-semibold">
              Cash-Flow & Safe-to-Spend Impact
            </p>
            <p className="leading-relaxed">
              Confirming payment marks this bill as paid and creates a recorded{" "}
              <strong className="font-semibold">NGN expense transaction</strong>{" "}
              in your ledger, which reduces your monthly Safe-to-Spend balance.
            </p>
          </div>

          {/* Payment Date */}
          <div>
            <label
              htmlFor="pay-expense-date"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
            >
              Payment date
            </label>
            <input
              id="pay-expense-date"
              type="date"
              value={paymentDate}
              onChange={(e) => {
                setPaymentDate(e.target.value);
                if (errors.paymentDate) {
                  setErrors((prev) => ({ ...prev, paymentDate: "" }));
                }
              }}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
            {errors.paymentDate && (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                {errors.paymentDate}
              </p>
            )}
          </div>

          {/* NGN Identity Conversion Summary */}
          {!isForeignCurrency && (
            <div className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 bg-gray-50/70 dark:bg-cadence-elevated/40 space-y-1">
              <p className="text-xs font-medium text-gray-600 dark:text-gray-300">
                NGN cash-flow expense recorded:
              </p>
              <p className="text-lg font-bold text-gray-900 dark:text-white tabular-nums">
                {previewNgnAmount !== null
                  ? formatGoalMoney(previewNgnAmount, "NGN")
                  : "Unavailable"}
              </p>
            </div>
          )}

          {/* Foreign-currency FX Confirmation Panel */}
          {isForeignCurrency && (
            <div className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 space-y-3 bg-gray-50/70 dark:bg-cadence-elevated/40">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                  NGN Conversion Snapshot ({expenseCurrency} → NGN)
                </span>
                <button
                  type="button"
                  disabled={loadingRates || busy}
                  onClick={() => void handleRetryRates()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${loadingRates ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  {loadingRates ? "Loading rate..." : "Refresh live rate"}
                </button>
              </div>

              {cachedVerifiedRate === null && !loadingRates && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Live {expenseCurrency} → NGN exchange rate is unavailable.
                  Retry live rates or enter a confirmed exchange rate manually
                  before paying.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="pay-fx-rate"
                    className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    Rate (1 {expenseCurrency} = NGN){" "}
                    <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="pay-fx-rate"
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    value={fxState.fxRateToNgn}
                    onChange={(e) => {
                      const nextRate = e.target.value;
                      setFxState((prev) =>
                        applyFxRateEdit(prev, nextRate, cachedVerifiedRate)
                      );
                      setErrors((prev) => ({
                        ...prev,
                        fxRateToNgn: "",
                        fxSource: "",
                        confirmFxConversion: "",
                      }));
                    }}
                    placeholder="e.g., 1600.00"
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-surface text-xs text-gray-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  />
                  {errors.fxRateToNgn && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {errors.fxRateToNgn}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="pay-fx-source"
                    className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    Rate source <span className="text-rose-500">*</span>
                  </label>
                  <select
                    id="pay-fx-source"
                    value={fxState.fxSource}
                    onChange={(e) => {
                      const nextSource = e.target.value;
                      setFxState((prev) =>
                        applyFxSourceEdit(prev, nextSource, cachedVerifiedRate)
                      );
                      setErrors((prev) => ({
                        ...prev,
                        fxSource: "",
                        confirmFxConversion: "",
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-surface text-xs text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  >
                    <option
                      value={FX_SOURCE_API_VERIFIED}
                      disabled={!liveRateMatchesInput}
                    >
                      ExchangeRate-API (verified)
                    </option>
                    <option value={FX_SOURCE_USER_CONFIRMED}>
                      User-confirmed rate
                    </option>
                  </select>
                  {!liveRateMatchesInput && (
                    <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                      API-verified source requires matching the cached live rate.
                    </p>
                  )}
                  {errors.fxSource && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {errors.fxSource}
                    </p>
                  )}
                </div>
              </div>

              {previewNgnAmount !== null && (
                <p className="text-xs font-medium text-gray-800 dark:text-gray-200 tabular-nums">
                  NGN expense recorded in cash flow:{" "}
                  <span className="text-cyan-700 dark:text-cyan-300 font-semibold">
                    {formatGoalMoney(previewNgnAmount, "NGN")}
                  </span>
                </p>
              )}

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  id="pay-confirm-fx"
                  type="checkbox"
                  checked={isFxConfirmed}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setFxState((prev) =>
                      applyFxConfirmationToggle(prev, checked, expenseCurrency)
                    );
                    if (errors.confirmFxConversion) {
                      setErrors((prev) => ({
                        ...prev,
                        confirmFxConversion: "",
                      }));
                    }
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-cyan-600 focus:ring-cyan-500"
                />
                <span className="text-xs text-gray-700 dark:text-gray-300">
                  I confirm converting{" "}
                  <strong className="font-semibold">
                    {formatGoalMoney(expense.amount, expenseCurrency)}
                  </strong>{" "}
                  to{" "}
                  <strong className="font-semibold">
                    {previewNgnAmount !== null
                      ? formatGoalMoney(previewNgnAmount, "NGN")
                      : "NGN"}
                  </strong>{" "}
                  using this exact exchange rate and source.
                </span>
              </label>
              {errors.confirmFxConversion && (
                <p className="text-xs text-rose-600 dark:text-rose-400">
                  {errors.confirmFxConversion}
                </p>
              )}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-3 border-t border-gray-100 dark:border-gray-800">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || submitBlockedByFx}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
            >
              <CreditCard className="w-4 h-4 shrink-0" aria-hidden="true" />
              {busy ? "Recording Payment..." : "Confirm & Pay"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
