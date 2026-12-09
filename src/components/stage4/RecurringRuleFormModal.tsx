import { useEffect, useState } from "react";
import { X } from "lucide-react";
import {
  RecurrenceFrequency,
  RecurringExpenseRule,
  SupportedCurrency,
} from "../../types/index.js";
import {
  STAGE4_EXPENSE_CATEGORIES,
  SUPPORTED_STAGE4_CURRENCIES,
  RecurringRuleFormDraft,
  validateRecurringRuleFormInput,
} from "./stage4UiUtils.js";

interface RecurringRuleFormModalProps {
  isOpen: boolean;
  mode: "create" | "edit";
  initialRule?: RecurringExpenseRule | null;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (draft: RecurringRuleFormDraft) => Promise<void> | void;
}

export function RecurringRuleFormModal({
  isOpen,
  mode,
  initialRule,
  isSubmitting,
  onClose,
  onSubmit,
}: RecurringRuleFormModalProps) {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Subscriptions");
  const [customCategory, setCustomCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<SupportedCurrency>("NGN");
  const [frequency, setFrequency] = useState<RecurrenceFrequency>("monthly");
  const [intervalCount, setIntervalCount] = useState("1");
  const [anchorDay, setAnchorDay] = useState("");
  const [nextDueDate, setNextDueDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [notes, setNotes] = useState("");
  const [createInitialOccurrence, setCreateInitialOccurrence] = useState(true);

  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) return;

    if (mode === "edit" && initialRule) {
      setTitle(initialRule.title);
      const isKnownCat = STAGE4_EXPENSE_CATEGORIES.includes(initialRule.category);
      if (isKnownCat) {
        setCategory(initialRule.category);
        setCustomCategory("");
      } else {
        setCategory("__custom__");
        setCustomCategory(initialRule.category);
      }
      setAmount(String(initialRule.amount));
      setCurrency((initialRule.currency.toUpperCase() as SupportedCurrency) || "NGN");
      setFrequency(initialRule.frequency || "monthly");
      setIntervalCount(String(initialRule.interval_count ?? 1));
      setAnchorDay(initialRule.anchor_day ? String(initialRule.anchor_day) : "");
      setNextDueDate(initialRule.next_due_date ? initialRule.next_due_date.slice(0, 10) : "");
      setEndDate(initialRule.end_date ? initialRule.end_date.slice(0, 10) : "");
      setNotes(initialRule.notes || "");
      setCreateInitialOccurrence(false);
    } else {
      setTitle("");
      setCategory("Subscriptions");
      setCustomCategory("");
      setAmount("");
      setCurrency("NGN");
      setFrequency("monthly");
      setIntervalCount("1");
      setAnchorDay("");
      setNextDueDate(new Date().toISOString().slice(0, 10));
      setEndDate("");
      setNotes("");
      setCreateInitialOccurrence(true);
    }
    setFormErrors({});
  }, [isOpen, mode, initialRule]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const draft: RecurringRuleFormDraft = {
      title,
      category,
      customCategory,
      amount,
      currency,
      frequency,
      intervalCount,
      anchorDay,
      nextDueDate,
      endDate,
      notes,
      createInitialOccurrence,
    };

    const validation = validateRecurringRuleFormInput(draft, { mode });
    if (!validation.valid) {
      setFormErrors(validation.errors);
      return;
    }

    setFormErrors({});
    await onSubmit(draft);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="recurring-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto"
    >
      <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl shadow-2xl w-full max-w-xl overflow-hidden my-8">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-gray-100 dark:border-gray-800">
          <h2
            id="recurring-modal-title"
            className="text-lg font-bold text-gray-900 dark:text-white"
          >
            {mode === "create" ? "Create Recurring Bill Rule" : "Edit Recurring Bill Rule"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {formErrors.general && (
            <div
              role="alert"
              className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300"
            >
              {formErrors.general}
            </div>
          )}

          {/* Title */}
          <div>
            <label
              htmlFor="recurring-title-input"
              className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
            >
              Rule Title <span className="text-rose-500">*</span>
            </label>
            <input
              id="recurring-title-input"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Netflix Subscription, Office Rent"
              className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 ${
                formErrors.title
                  ? "border-rose-500"
                  : "border-gray-300 dark:border-cadence-border"
              }`}
            />
            {formErrors.title && (
              <p className="mt-1 text-xs text-rose-500">{formErrors.title}</p>
            )}
          </div>

          {/* Amount & Currency */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="recurring-amount-input"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                Amount <span className="text-rose-500">*</span>
              </label>
              <input
                id="recurring-amount-input"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums ${
                  formErrors.amount
                    ? "border-rose-500"
                    : "border-gray-300 dark:border-cadence-border"
                }`}
              />
              {formErrors.amount && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.amount}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="recurring-currency-select"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                Currency
              </label>
              <select
                id="recurring-currency-select"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as SupportedCurrency)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-cadence-border bg-white dark:bg-cadence-elevated text-sm font-medium text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {SUPPORTED_STAGE4_CURRENCIES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.code} — {item.label}
                  </option>
                ))}
              </select>
              {formErrors.currency && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.currency}</p>
              )}
            </div>
          </div>

          {/* Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="recurring-category-select"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                Category
              </label>
              <select
                id="recurring-category-select"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-cadence-border bg-white dark:bg-cadence-elevated text-sm font-medium text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {STAGE4_EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                <option value="__custom__">Custom category...</option>
              </select>
              {formErrors.category && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.category}</p>
              )}
            </div>

            {category === "__custom__" && (
              <div>
                <label
                  htmlFor="recurring-custom-cat-input"
                  className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
                >
                  Custom Category Name <span className="text-rose-500">*</span>
                </label>
                <input
                  id="recurring-custom-cat-input"
                  type="text"
                  required
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  placeholder="e.g. Cloud Services"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-cadence-border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
            )}
          </div>

          {/* Frequency & Interval */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="recurring-frequency-select"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                Frequency
              </label>
              <select
                id="recurring-frequency-select"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as RecurrenceFrequency)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-cadence-border bg-white dark:bg-cadence-elevated text-sm font-medium text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                <option value="weekly">Weekly</option>
                <option value="biweekly">Bi-weekly</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="yearly">Yearly</option>
              </select>
              {formErrors.frequency && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.frequency}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="recurring-interval-input"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                Interval Count
              </label>
              <input
                id="recurring-interval-input"
                type="number"
                min="1"
                max="9999"
                required
                value={intervalCount}
                onChange={(e) => setIntervalCount(e.target.value)}
                placeholder="1"
                className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums ${
                  formErrors.intervalCount
                    ? "border-rose-500"
                    : "border-gray-300 dark:border-cadence-border"
                }`}
              />
              {formErrors.intervalCount && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.intervalCount}</p>
              )}
            </div>
          </div>

          {/* Dates */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="recurring-nextdue-input"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                Next Due Date <span className="text-rose-500">*</span>
              </label>
              <input
                id="recurring-nextdue-input"
                type="date"
                required
                value={nextDueDate}
                onChange={(e) => setNextDueDate(e.target.value)}
                className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums ${
                  formErrors.nextDueDate
                    ? "border-rose-500"
                    : "border-gray-300 dark:border-cadence-border"
                }`}
              />
              {formErrors.nextDueDate && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.nextDueDate}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="recurring-enddate-input"
                className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
              >
                End Date (Optional)
              </label>
              <input
                id="recurring-enddate-input"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums ${
                  formErrors.endDate
                    ? "border-rose-500"
                    : "border-gray-300 dark:border-cadence-border"
                }`}
              />
              {formErrors.endDate && (
                <p className="mt-1 text-xs text-rose-500">{formErrors.endDate}</p>
              )}
            </div>
          </div>

          {/* Anchor Day */}
          <div>
            <label
              htmlFor="recurring-anchor-input"
              className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
            >
              Calendar Anchor Day (1–31, Optional)
            </label>
            <input
              id="recurring-anchor-input"
              type="number"
              min="1"
              max="31"
              value={anchorDay}
              onChange={(e) => setAnchorDay(e.target.value)}
              placeholder="e.g. 25"
              className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums ${
                formErrors.anchorDay
                  ? "border-rose-500"
                  : "border-gray-300 dark:border-cadence-border"
              }`}
            />
            {formErrors.anchorDay && (
              <p className="mt-1 text-xs text-rose-500">{formErrors.anchorDay}</p>
            )}
          </div>

          {/* Notes */}
          <div>
            <label
              htmlFor="recurring-notes-input"
              className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
            >
              Notes (Optional)
            </label>
            <textarea
              id="recurring-notes-input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add payment method or account notes..."
              className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 ${
                formErrors.notes
                  ? "border-rose-500"
                  : "border-gray-300 dark:border-cadence-border"
              }`}
            />
            {formErrors.notes && (
              <p className="mt-1 text-xs text-rose-500">{formErrors.notes}</p>
            )}
          </div>

          {mode === "create" && (
            <div className="flex items-center gap-2 pt-1">
              <input
                id="create-initial-occurrence-checkbox"
                type="checkbox"
                checked={createInitialOccurrence}
                onChange={(e) => setCreateInitialOccurrence(e.target.checked)}
                className="w-4 h-4 rounded text-cyan-600 focus:ring-cyan-500 border-gray-300"
              />
              <label
                htmlFor="create-initial-occurrence-checkbox"
                className="text-xs font-medium text-gray-700 dark:text-gray-300"
              >
                Generate initial upcoming occurrence immediately
              </label>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-gray-100 dark:border-gray-800">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-gray-300 dark:border-cadence-border text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-semibold shadow-sm disabled:opacity-50 transition-colors"
            >
              {isSubmitting
                ? "Saving..."
                : mode === "create"
                ? "Create Rule"
                : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
