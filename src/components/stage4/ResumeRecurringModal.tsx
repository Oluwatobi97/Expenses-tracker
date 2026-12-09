import { useEffect, useState } from "react";
import { X, PlayCircle } from "lucide-react";
import { RecurringExpenseRule } from "../../types/index.js";
import { formatGoalDate } from "./stage4UiUtils.js";

interface ResumeRecurringModalProps {
  isOpen: boolean;
  rule: RecurringExpenseRule | null;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (nextDueDate?: string) => Promise<void> | void;
}

export function ResumeRecurringModal({
  isOpen,
  rule,
  isSubmitting,
  onClose,
  onConfirm,
}: ResumeRecurringModalProps) {
  const [nextDueDate, setNextDueDate] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen || !rule) return;
    setNextDueDate(rule.next_due_date ? rule.next_due_date.slice(0, 10) : "");
    setError("");
  }, [isOpen, rule]);

  if (!isOpen || !rule) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nextDueDate.trim();
    if (!trimmed) {
      setError("Next due date is required to resume recurrence.");
      return;
    }
    setError("");
    await onConfirm(trimmed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="resume-recurring-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto"
    >
      <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden my-8">
        <div className="flex items-center justify-between px-6 py-5 border-b border-gray-100 dark:border-gray-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center">
              <PlayCircle className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2
              id="resume-recurring-modal-title"
              className="text-lg font-bold text-gray-900 dark:text-white"
            >
              Resume Recurring Bill
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <p className="text-sm text-gray-600 dark:text-gray-300">
            Resuming <span className="font-semibold text-gray-900 dark:text-white">"{rule.title}"</span> will re-activate automated occurrence generation. You can adjust the next scheduled due date below.
          </p>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300"
            >
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="resume-next-due-date"
              className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5"
            >
              Next Due Date <span className="text-rose-500">*</span>
            </label>
            <input
              id="resume-next-due-date"
              type="date"
              required
              value={nextDueDate}
              onChange={(e) => setNextDueDate(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 dark:border-cadence-border bg-white dark:bg-cadence-elevated text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-cyan-500 tabular-nums"
            />
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Current scheduled due date: {formatGoalDate(rule.next_due_date)}
            </p>
          </div>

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
              {isSubmitting ? "Resuming..." : "Resume Bill"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
