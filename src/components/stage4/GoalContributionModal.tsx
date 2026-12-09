import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import {
  CreateSavingsGoalContributionRequest,
  SavingsGoalContributionType,
} from "../../types/index.js";
import { ApiError, SavingsGoalWithProgress } from "../../services/api.js";
import { computeRoundedNgnEquivalent } from "../../utils/fxConversion.js";
import {
  formatGoalMoney,
  getLocalTodayIsoDate,
  toStage4Currency,
  validateContributionFormInput,
} from "./stage4UiUtils.js";

interface GoalContributionModalProps {
  isOpen: boolean;
  goalItem: SavingsGoalWithProgress | null;
  initialEntryType: SavingsGoalContributionType;
  isSubmitting: boolean;
  getVerifiedExchangeRate: (
    fromCurrency: string,
    toCurrency: string
  ) => number | null;
  ensureExchangeRates: (baseCurrencies: ReadonlyArray<string>) => Promise<void>;
  onClose: () => void;
  onSubmitContribution: (
    goalId: number,
    payload: CreateSavingsGoalContributionRequest
  ) => Promise<void>;
}

export function GoalContributionModal({
  isOpen,
  goalItem,
  initialEntryType,
  isSubmitting,
  getVerifiedExchangeRate,
  ensureExchangeRates,
  onClose,
  onSubmitContribution,
}: GoalContributionModalProps) {
  const goal = goalItem?.goal ?? null;
  const progress = goalItem?.progress ?? null;
  const goalCurrency = toStage4Currency(goal?.currency, "NGN");
  const isForeignCurrency = goalCurrency !== "NGN";

  const [entryType, setEntryType] =
    useState<SavingsGoalContributionType>(initialEntryType);
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(() => getLocalTodayIsoDate());
  const [note, setNote] = useState("");
  const [recordTransaction, setRecordTransaction] = useState(false);
  const [confirmFxConversion, setConfirmFxConversion] = useState(false);
  const [fxRateToNgn, setFxRateToNgn] = useState("");
  const [fxSource, setFxSource] = useState("");
  const [loadingRates, setLoadingRates] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittingLocal, setSubmittingLocal] = useState(false);

  const cachedVerifiedRate = isOpen
    ? getVerifiedExchangeRate(goalCurrency, "NGN")
    : null;

  useEffect(() => {
    if (!isOpen || !goal) return;
    setEntryType(initialEntryType);
    setAmount("");
    setOccurredOn(getLocalTodayIsoDate());
    setNote("");
    setRecordTransaction(false);
    setConfirmFxConversion(false);
    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(false);

    if (goalCurrency !== "NGN") {
      const rate = getVerifiedExchangeRate(goalCurrency, "NGN");
      if (rate !== null) {
        setFxRateToNgn(String(Number(rate.toFixed(6))));
        setFxSource("exchangerate_api_verified");
      } else {
        setFxRateToNgn("");
        setFxSource("user_confirmed_rate");
      }
    } else {
      setFxRateToNgn("1");
      setFxSource("identity_ngn");
    }
  }, [isOpen, goal, goalCurrency, initialEntryType, getVerifiedExchangeRate]);

  useEffect(() => {
    if (!isOpen || !isForeignCurrency || !recordTransaction) return;
    if (cachedVerifiedRate !== null) {
      setFxRateToNgn((prev) =>
        prev.trim() === "" ? String(Number(cachedVerifiedRate.toFixed(6))) : prev
      );
      setFxSource((prev) =>
        prev.trim() === "" || prev === "user_confirmed_rate"
          ? "exchangerate_api_verified"
          : prev
      );
      return;
    }

    let cancelled = false;
    setLoadingRates(true);
    void ensureExchangeRates([goalCurrency])
      .then(() => {
        if (cancelled) return;
        const fetched = getVerifiedExchangeRate(goalCurrency, "NGN");
        if (fetched !== null) {
          setFxRateToNgn(String(Number(fetched.toFixed(6))));
          setFxSource("exchangerate_api_verified");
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
  }, [
    isOpen,
    isForeignCurrency,
    recordTransaction,
    goalCurrency,
    cachedVerifiedRate,
    ensureExchangeRates,
    getVerifiedExchangeRate,
  ]);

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
    if (!recordTransaction) return null;
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    if (goalCurrency === "NGN") {
      try {
        return computeRoundedNgnEquivalent(amt, 1);
      } catch {
        return null;
      }
    }
    const rate = Number(fxRateToNgn);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    try {
      return computeRoundedNgnEquivalent(amt, rate);
    } catch {
      return null;
    }
  }, [recordTransaction, amount, goalCurrency, fxRateToNgn]);

  if (!isOpen || !goal || !progress) {
    return null;
  }

  const currentBalance = progress.available ? progress.current_amount : 0;

  const handleRetryRates = async () => {
    if (!isForeignCurrency) return;
    setLoadingRates(true);
    try {
      await ensureExchangeRates([goalCurrency]);
      const rate = getVerifiedExchangeRate(goalCurrency, "NGN");
      if (rate !== null) {
        setFxRateToNgn(String(Number(rate.toFixed(6))));
        setFxSource("exchangerate_api_verified");
        setErrors((prev) => ({ ...prev, fxRateToNgn: "" }));
      }
    } finally {
      setLoadingRates(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;

    const validation = validateContributionFormInput(
      {
        entryType,
        amount,
        occurredOn,
        note,
        recordTransaction,
        confirmFxConversion,
        fxRateToNgn,
        fxSource,
      },
      {
        goalCurrency,
        goalStatus: goal.status,
        currentBalance,
      }
    );

    if (!validation.valid || !validation.payload) {
      setErrors(validation.errors);
      return;
    }

    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(true);

    try {
      await onSubmitContribution(goal.id, validation.payload);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.errorCode === "fx_confirmation_required") {
        setErrors((prev) => ({
          ...prev,
          confirmFxConversion: err.message,
        }));
      }
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Failed to record savings goal entry."
      );
    } finally {
      setSubmittingLocal(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="contribution-modal-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden my-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-800">
          <div className="min-w-0">
            <h2
              id="contribution-modal-title"
              className="text-lg font-semibold text-gray-900 dark:text-white truncate"
            >
              {entryType === "deposit" ? "Contribute to Goal" : "Withdraw from Goal"}
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate">
              {goal.name} · Current balance:{" "}
              <span className="font-medium text-gray-700 dark:text-gray-200 tabular-nums">
                {formatGoalMoney(currentBalance, goalCurrency)}
              </span>
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close contribution modal"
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

          {/* Deposit vs Withdrawal mode switch */}
          <div
            role="group"
            aria-label="Contribution entry type"
            className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-gray-100 dark:bg-cadence-elevated"
          >
            <button
              type="button"
              onClick={() => {
                setEntryType("deposit");
                setErrors((prev) => ({ ...prev, amount: "" }));
              }}
              aria-pressed={entryType === "deposit"}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
                entryType === "deposit"
                  ? "bg-white dark:bg-cadence-surface text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              Deposit
            </button>
            <button
              type="button"
              disabled={currentBalance <= 0}
              onClick={() => {
                setEntryType("withdrawal");
                setErrors((prev) => ({ ...prev, amount: "" }));
              }}
              aria-pressed={entryType === "withdrawal"}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                entryType === "withdrawal"
                  ? "bg-white dark:bg-cadence-surface text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              Withdrawal
            </button>
          </div>

          {/* Amount & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="contrib-amount"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-200"
                >
                  Amount ({goalCurrency}) <span className="text-rose-500">*</span>
                </label>
                {entryType === "withdrawal" && currentBalance > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAmount(String(currentBalance));
                      setErrors((prev) => ({ ...prev, amount: "" }));
                    }}
                    className="text-xs font-medium text-cyan-600 dark:text-cyan-400 hover:underline"
                  >
                    Max
                  </button>
                )}
              </div>
              <input
                id="contrib-amount"
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  if (errors.amount) {
                    setErrors((prev) => ({ ...prev, amount: "" }));
                  }
                }}
                placeholder="0.00"
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
              {errors.amount && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.amount}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="contrib-date"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Date
              </label>
              <input
                id="contrib-date"
                type="date"
                value={occurredOn}
                onChange={(e) => {
                  setOccurredOn(e.target.value);
                  if (errors.occurredOn) {
                    setErrors((prev) => ({ ...prev, occurredOn: "" }));
                  }
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
              {errors.occurredOn && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.occurredOn}
                </p>
              )}
            </div>
          </div>

          {/* Note */}
          <div>
            <label
              htmlFor="contrib-note"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
            >
              Note
            </label>
            <input
              id="contrib-note"
              type="text"
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                if (errors.note) {
                  setErrors((prev) => ({ ...prev, note: "" }));
                }
              }}
              placeholder="Optional description for the ledger"
              maxLength={2000}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
            {errors.note && (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                {errors.note}
              </p>
            )}
          </div>

          {/* Explicit Cash-flow linkage toggle */}
          <div className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 space-y-3 bg-gray-50/70 dark:bg-cadence-elevated/40">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                id="contrib-record-tx"
                type="checkbox"
                checked={recordTransaction}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setRecordTransaction(checked);
                  if (!checked) {
                    setConfirmFxConversion(false);
                    setErrors((prev) => ({
                      ...prev,
                      fxRateToNgn: "",
                      fxSource: "",
                      confirmFxConversion: "",
                    }));
                  }
                }}
                className="mt-1 h-4 w-4 rounded border-gray-300 text-cyan-600 focus:ring-cyan-500"
              />
              <div>
                <span className="text-sm font-medium text-gray-900 dark:text-white block">
                  Also record in Cash-Flow Ledger & Safe-to-Spend
                </span>
                <span className="text-xs text-gray-500 dark:text-gray-400 block mt-0.5">
                  {entryType === "deposit"
                    ? "Creates a linked savings transaction in your NGN cash-flow ledger."
                    : "Creates a linked goal-withdrawal income transaction without affecting earned-income reporting."}
                </span>
              </div>
            </label>

            {recordTransaction && !isForeignCurrency && previewNgnAmount !== null && (
              <p className="text-xs text-cyan-700 dark:text-cyan-300 tabular-nums pl-7">
                Cash-flow ledger entry: {formatGoalMoney(previewNgnAmount, "NGN")}
              </p>
            )}

            {/* Foreign-currency FX Confirmation Panel */}
            {recordTransaction && isForeignCurrency && (
              <div className="pt-3 border-t border-gray-200 dark:border-gray-700 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                    NGN Conversion Snapshot ({goalCurrency} → NGN)
                  </span>
                  <button
                    type="button"
                    disabled={loadingRates}
                    onClick={handleRetryRates}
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
                    Live {goalCurrency} → NGN exchange rate is not cached. Retry live
                    rates or enter a confirmed exchange rate manually.
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="contrib-fx-rate"
                      className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                    >
                      Rate (1 {goalCurrency} = NGN) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="contrib-fx-rate"
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      value={fxRateToNgn}
                      onChange={(e) => {
                        setFxRateToNgn(e.target.value);
                        if (fxSource === "exchangerate_api_verified") {
                          setFxSource("user_confirmed_rate");
                        }
                        if (errors.fxRateToNgn) {
                          setErrors((prev) => ({ ...prev, fxRateToNgn: "" }));
                        }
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
                      htmlFor="contrib-fx-source"
                      className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                    >
                      Rate source <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="contrib-fx-source"
                      type="text"
                      value={fxSource}
                      onChange={(e) => {
                        setFxSource(e.target.value);
                        if (errors.fxSource) {
                          setErrors((prev) => ({ ...prev, fxSource: "" }));
                        }
                      }}
                      placeholder="exchangerate_api_verified"
                      maxLength={100}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-surface text-xs text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                    {errors.fxSource && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {errors.fxSource}
                      </p>
                    )}
                  </div>
                </div>

                {previewNgnAmount !== null && (
                  <p className="text-xs font-medium text-gray-800 dark:text-gray-200 tabular-nums">
                    Equivalent recorded in NGN cash flow:{" "}
                    <span className="text-cyan-700 dark:text-cyan-300 font-semibold">
                      {formatGoalMoney(previewNgnAmount, "NGN")}
                    </span>
                  </p>
                )}

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    id="contrib-confirm-fx"
                    type="checkbox"
                    checked={confirmFxConversion}
                    onChange={(e) => {
                      setConfirmFxConversion(e.target.checked);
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
                    I confirm recording the NGN cash-flow equivalent using this
                    exchange rate snapshot.
                  </span>
                </label>
                {errors.confirmFxConversion && (
                  <p className="text-xs text-rose-600 dark:text-rose-400">
                    {errors.confirmFxConversion}
                  </p>
                )}
              </div>
            )}
          </div>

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
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              {busy
                ? "Recording..."
                : entryType === "deposit"
                  ? "Record Deposit"
                  : "Record Withdrawal"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
