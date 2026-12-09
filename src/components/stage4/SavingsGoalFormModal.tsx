import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Lock, X } from "lucide-react";
import {
  CreateSavingsGoalRequest,
  SavingsGoalStatus,
  SupportedCurrency,
  UpdateSavingsGoalRequest,
} from "../../types/index.js";
import { ApiError, SavingsGoalWithProgress } from "../../services/api.js";
import {
  STAGE4_GOAL_CATEGORIES,
  SUPPORTED_STAGE4_CURRENCIES,
  toStage4Currency,
  validateGoalFormInput,
} from "./stage4UiUtils.js";

interface SavingsGoalFormModalProps {
  isOpen: boolean;
  mode: "create" | "edit";
  initialGoal: SavingsGoalWithProgress | null;
  defaultCurrency: SupportedCurrency;
  isSaving: boolean;
  onClose: () => void;
  onCreate: (payload: CreateSavingsGoalRequest) => Promise<void>;
  onUpdate: (goalId: number, payload: UpdateSavingsGoalRequest) => Promise<void>;
}

const CUSTOM_CATEGORY_VALUE = "__custom__";

export function SavingsGoalFormModal({
  isOpen,
  mode,
  initialGoal,
  defaultCurrency,
  isSaving,
  onClose,
  onCreate,
  onUpdate,
}: SavingsGoalFormModalProps) {
  const goal = initialGoal?.goal ?? null;
  const hasContributions =
    mode === "edit" && (initialGoal?.progress.contribution_count ?? 0) > 0;

  const isPresetCategory = useMemo(() => {
    if (!goal?.category) return true;
    return STAGE4_GOAL_CATEGORIES.some(
      (cat) => cat.toLowerCase() === goal.category.trim().toLowerCase()
    );
  }, [goal?.category]);

  const initialCategorySelect = useMemo(() => {
    if (!goal?.category) return "Emergency Fund";
    const matched = STAGE4_GOAL_CATEGORIES.find(
      (cat) => cat.toLowerCase() === goal.category.trim().toLowerCase()
    );
    return matched ?? CUSTOM_CATEGORY_VALUE;
  }, [goal?.category]);

  const [name, setName] = useState("");
  const [categorySelect, setCategorySelect] = useState("Emergency Fund");
  const [customCategory, setCustomCategory] = useState("");
  const [targetAmount, setTargetAmount] = useState("");
  const [currency, setCurrency] = useState<SupportedCurrency>(defaultCurrency);
  const [targetDate, setTargetDate] = useState("");
  const [status, setStatus] = useState<SavingsGoalStatus>("active");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittingLocal, setSubmittingLocal] = useState(false);

  useEffect(() => {
    if (!isOpen) return;

    if (mode === "edit" && goal) {
      setName(goal.name);
      setCategorySelect(initialCategorySelect);
      setCustomCategory(isPresetCategory ? "" : goal.category);
      setTargetAmount(String(goal.target_amount));
      setCurrency(toStage4Currency(goal.currency, defaultCurrency));
      setTargetDate(goal.target_date ?? "");
      setStatus(goal.status);
      setNotes(goal.notes ?? "");
    } else {
      setName("");
      setCategorySelect("Emergency Fund");
      setCustomCategory("");
      setTargetAmount("");
      setCurrency(defaultCurrency);
      setTargetDate("");
      setStatus("active");
      setNotes("");
    }
    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(false);
  }, [
    isOpen,
    mode,
    goal,
    defaultCurrency,
    initialCategorySelect,
    isPresetCategory,
  ]);

  const busy = isSaving || submittingLocal;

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

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;

    const validation = validateGoalFormInput(
      {
        name,
        category: categorySelect,
        customCategory,
        targetAmount,
        currency,
        targetDate,
        notes,
        status,
      },
      {
        mode,
        hasExistingContributions: hasContributions,
        originalCurrency: goal?.currency,
      }
    );

    if (!validation.valid) {
      setErrors(validation.errors);
      return;
    }

    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(true);

    try {
      if (mode === "create" && validation.createPayload) {
        await onCreate(validation.createPayload);
      } else if (mode === "edit" && goal && validation.updatePayload) {
        await onUpdate(goal.id, validation.updatePayload);
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.errorCode === "currency_immutable") {
        setErrors((prev) => ({
          ...prev,
          currency: err.message,
        }));
      }
      setSubmitError(
        err instanceof Error ? err.message : "Failed to save savings goal."
      );
    } finally {
      setSubmittingLocal(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="goal-form-modal-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden my-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-800">
          <div>
            <h2
              id="goal-form-modal-title"
              className="text-lg font-semibold text-gray-900 dark:text-white"
            >
              {mode === "create" ? "Create Savings Goal" : "Edit Savings Goal"}
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              {mode === "create"
                ? "Define a target amount and optional target date."
                : "Update target, schedule, notes, or status."}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close goal modal"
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

          {/* Goal Name */}
          <div>
            <label
              htmlFor="goal-form-name"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
            >
              Goal name <span className="text-rose-500">*</span>
            </label>
            <input
              id="goal-form-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (errors.name) {
                  setErrors((prev) => ({ ...prev, name: "" }));
                }
              }}
              placeholder="e.g., 6-Month Emergency Buffer"
              maxLength={120}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
            {errors.name && (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                {errors.name}
              </p>
            )}
          </div>

          {/* Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="goal-form-category"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Category
              </label>
              <select
                id="goal-form-category"
                value={categorySelect}
                onChange={(e) => setCategorySelect(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {STAGE4_GOAL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                <option value={CUSTOM_CATEGORY_VALUE}>Custom category…</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="goal-form-target-date"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Target date
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="goal-form-target-date"
                  type="date"
                  value={targetDate}
                  onChange={(e) => {
                    setTargetDate(e.target.value);
                    if (errors.targetDate) {
                      setErrors((prev) => ({ ...prev, targetDate: "" }));
                    }
                  }}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums"
                />
                {targetDate && (
                  <button
                    type="button"
                    onClick={() => setTargetDate("")}
                    aria-label="Clear target date"
                    className="px-2 py-2 text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                  >
                    Clear
                  </button>
                )}
              </div>
              {errors.targetDate && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.targetDate}
                </p>
              )}
            </div>
          </div>

          {categorySelect === CUSTOM_CATEGORY_VALUE && (
            <div>
              <label
                htmlFor="goal-form-custom-category"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Custom category name
              </label>
              <input
                id="goal-form-custom-category"
                type="text"
                value={customCategory}
                onChange={(e) => {
                  setCustomCategory(e.target.value);
                  if (errors.category) {
                    setErrors((prev) => ({ ...prev, category: "" }));
                  }
                }}
                placeholder="e.g., Home Renovation"
                maxLength={100}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
              {errors.category && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.category}
                </p>
              )}
            </div>
          )}

          {/* Target Amount & Currency */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="goal-form-target-amount"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Target amount <span className="text-rose-500">*</span>
              </label>
              <input
                id="goal-form-target-amount"
                type="number"
                step="0.01"
                min="0.01"
                value={targetAmount}
                onChange={(e) => {
                  setTargetAmount(e.target.value);
                  if (errors.targetAmount) {
                    setErrors((prev) => ({ ...prev, targetAmount: "" }));
                  }
                }}
                placeholder="0.00"
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
              {errors.targetAmount && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.targetAmount}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="goal-form-currency"
                className="flex items-center gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Currency
                {hasContributions && (
                  <Lock className="w-3.5 h-3.5 text-gray-400" aria-hidden="true" />
                )}
              </label>
              <select
                id="goal-form-currency"
                value={currency}
                disabled={hasContributions}
                onChange={(e) =>
                  setCurrency(toStage4Currency(e.target.value, defaultCurrency))
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated disabled:opacity-60 disabled:cursor-not-allowed text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {SUPPORTED_STAGE4_CURRENCIES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.code} — {item.label}
                  </option>
                ))}
              </select>
              {hasContributions && (
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Currency is locked once contributions exist.
                </p>
              )}
              {errors.currency && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.currency}
                </p>
              )}
            </div>
          </div>

          {/* Status (Edit only) */}
          {mode === "edit" && (
            <div>
              <label
                htmlFor="goal-form-status"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Goal status
              </label>
              <select
                id="goal-form-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as SavingsGoalStatus)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                <option value="active">Active</option>
                <option value="completed">Completed</option>
                <option value="archived">Archived</option>
              </select>
              {goal?.status === "completed" && status === "completed" && (
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Switch back to Active to reopen this goal for new contributions
                  or withdrawals.
                </p>
              )}
            </div>
          )}

          {/* Notes */}
          <div>
            <label
              htmlFor="goal-form-notes"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
            >
              Notes
            </label>
            <textarea
              id="goal-form-notes"
              rows={3}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                if (errors.notes) {
                  setErrors((prev) => ({ ...prev, notes: "" }));
                }
              }}
              maxLength={2000}
              placeholder="Optional context or milestone notes..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 resize-none"
            />
            {errors.notes && (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                {errors.notes}
              </p>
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
                ? "Saving..."
                : mode === "create"
                  ? "Create Goal"
                  : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
