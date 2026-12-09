import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Repeat, X } from "lucide-react";
import { SupportedCurrency, UpcomingExpense } from "../../types/index.js";
import {
  CreateUpcomingExpenseRequest,
  UpdateUpcomingExpenseRequest,
} from "../../services/api.js";
import {
  STAGE4_EXPENSE_CATEGORIES,
  SUPPORTED_STAGE4_CURRENCIES,
  getLocalTodayIsoDate,
  toStage4Currency,
  validateUpcomingExpenseFormInput,
} from "./stage4UiUtils.js";

interface UpcomingExpenseFormModalProps {
  isOpen: boolean;
  mode: "create" | "edit";
  initialExpense: UpcomingExpense | null;
  defaultCurrency: SupportedCurrency;
  isSaving: boolean;
  onClose: () => void;
  onCreate: (payload: CreateUpcomingExpenseRequest) => Promise<void>;
  onUpdate: (
    expenseId: number,
    payload: UpdateUpcomingExpenseRequest
  ) => Promise<void>;
}

const CUSTOM_CATEGORY_VALUE = "__custom__";

export function UpcomingExpenseFormModal({
  isOpen,
  mode,
  initialExpense,
  defaultCurrency,
  isSaving,
  onClose,
  onCreate,
  onUpdate,
}: UpcomingExpenseFormModalProps) {
  const isPresetCategory = useMemo(() => {
    if (!initialExpense?.category) return true;
    return STAGE4_EXPENSE_CATEGORIES.some(
      (cat) => cat.toLowerCase() === initialExpense.category.trim().toLowerCase()
    );
  }, [initialExpense?.category]);

  const initialCategorySelect = useMemo(() => {
    if (!initialExpense?.category) return "Housing";
    const matched = STAGE4_EXPENSE_CATEGORIES.find(
      (cat) => cat.toLowerCase() === initialExpense.category.trim().toLowerCase()
    );
    return matched ?? CUSTOM_CATEGORY_VALUE;
  }, [initialExpense?.category]);

  const [title, setTitle] = useState("");
  const [categorySelect, setCategorySelect] = useState("Housing");
  const [customCategory, setCustomCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<SupportedCurrency>(defaultCurrency);
  const [dueDate, setDueDate] = useState(() => getLocalTodayIsoDate());
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittingLocal, setSubmittingLocal] = useState(false);

  const inFlightSubmitRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;

    if (mode === "edit" && initialExpense) {
      setTitle(initialExpense.title);
      setCategorySelect(initialCategorySelect);
      setCustomCategory(isPresetCategory ? "" : initialExpense.category);
      setAmount(String(initialExpense.amount));
      setCurrency(toStage4Currency(initialExpense.currency, defaultCurrency));
      setDueDate(initialExpense.due_date ?? getLocalTodayIsoDate());
      setNotes(initialExpense.notes ?? "");
    } else {
      setTitle("");
      setCategorySelect("Housing");
      setCustomCategory("");
      setAmount("");
      setCurrency(defaultCurrency);
      setDueDate(getLocalTodayIsoDate());
      setNotes("");
    }
    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(false);
    inFlightSubmitRef.current = false;
  }, [
    isOpen,
    mode,
    initialExpense,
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

  const isRecurringOccurrence =
    mode === "edit" &&
    initialExpense !== null &&
    initialExpense.recurrence_rule_id !== null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || inFlightSubmitRef.current) return;

    const validation = validateUpcomingExpenseFormInput(
      {
        title,
        category: categorySelect,
        customCategory,
        amount,
        currency,
        dueDate,
        notes,
      },
      {
        mode,
        expenseStatus: initialExpense?.status,
      }
    );

    if (!validation.valid) {
      setErrors(validation.errors);
      return;
    }

    setErrors({});
    setSubmitError(null);
    setSubmittingLocal(true);
    inFlightSubmitRef.current = true;

    try {
      if (mode === "create" && validation.createPayload) {
        await onCreate(validation.createPayload);
      } else if (mode === "edit" && initialExpense && validation.updatePayload) {
        await onUpdate(initialExpense.id, validation.updatePayload);
      }
      onClose();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to save upcoming expense."
      );
    } finally {
      inFlightSubmitRef.current = false;
      setSubmittingLocal(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upcoming-expense-form-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 shadow-xl overflow-hidden my-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-800">
          <div>
            <h2
              id="upcoming-expense-form-title"
              className="text-lg font-semibold text-gray-900 dark:text-white"
            >
              {mode === "create"
                ? "Add Upcoming Expense"
                : "Edit Upcoming Expense"}
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              {mode === "create"
                ? "Schedule a pending bill or planned expense without changing Safe-to-Spend."
                : "Update this pending bill's amount, category, due date, or notes."}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close upcoming expense modal"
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

          {isRecurringOccurrence && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-cyan-50 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-800 text-xs text-cyan-800 dark:text-cyan-200">
              <Repeat className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                This occurrence is linked to a recurring bill. Edits update only
                this scheduled occurrence and preserve its recurring rule link.
              </span>
            </div>
          )}

          {/* Title */}
          <div>
            <label
              htmlFor="expense-form-title"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
            >
              Title <span className="text-rose-500">*</span>
            </label>
            <input
              id="expense-form-title"
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (errors.title) {
                  setErrors((prev) => ({ ...prev, title: "" }));
                }
              }}
              placeholder="e.g., Electricity Bill or Annual Domain Renewal"
              maxLength={160}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
            {errors.title && (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                {errors.title}
              </p>
            )}
          </div>

          {/* Category & Due Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="expense-form-category"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Category
              </label>
              <select
                id="expense-form-category"
                value={categorySelect}
                onChange={(e) => {
                  setCategorySelect(e.target.value);
                  if (errors.category) {
                    setErrors((prev) => ({ ...prev, category: "" }));
                  }
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {STAGE4_EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                <option value={CUSTOM_CATEGORY_VALUE}>Custom category…</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="expense-form-due-date"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Due date <span className="text-rose-500">*</span>
              </label>
              <input
                id="expense-form-due-date"
                type="date"
                value={dueDate}
                onChange={(e) => {
                  setDueDate(e.target.value);
                  if (errors.dueDate) {
                    setErrors((prev) => ({ ...prev, dueDate: "" }));
                  }
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums"
              />
              {errors.dueDate && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.dueDate}
                </p>
              )}
            </div>
          </div>

          {categorySelect === CUSTOM_CATEGORY_VALUE && (
            <div>
              <label
                htmlFor="expense-form-custom-category"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Custom category name <span className="text-rose-500">*</span>
              </label>
              <input
                id="expense-form-custom-category"
                type="text"
                value={customCategory}
                onChange={(e) => {
                  setCustomCategory(e.target.value);
                  if (errors.category) {
                    setErrors((prev) => ({ ...prev, category: "" }));
                  }
                }}
                placeholder="e.g., Home Maintenance"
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

          {/* Amount & Currency */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="expense-form-amount"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Amount <span className="text-rose-500">*</span>
              </label>
              <input
                id="expense-form-amount"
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
                htmlFor="expense-form-currency"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
              >
                Currency
              </label>
              <select
                id="expense-form-currency"
                value={currency}
                onChange={(e) =>
                  setCurrency(toStage4Currency(e.target.value, defaultCurrency))
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {SUPPORTED_STAGE4_CURRENCIES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.code} — {item.label}
                  </option>
                ))}
              </select>
              {errors.currency && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {errors.currency}
                </p>
              )}
            </div>
          </div>

          {/* Notes */}
          <div>
            <label
              htmlFor="expense-form-notes"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-1"
            >
              Notes
            </label>
            <textarea
              id="expense-form-notes"
              rows={3}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                if (errors.notes) {
                  setErrors((prev) => ({ ...prev, notes: "" }));
                }
              }}
              maxLength={2000}
              placeholder="Optional reference number, vendor details, or payment reminder..."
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
                  ? "Add Upcoming Expense"
                  : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
