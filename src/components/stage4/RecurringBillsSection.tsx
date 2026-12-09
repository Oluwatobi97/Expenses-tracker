import { useEffect, useState, useMemo } from "react";
import { Plus, Repeat, Search, AlertCircle, RefreshCw } from "lucide-react";
import {
  RecurringExpenseRule,
  SupportedCurrency,
} from "../../types/index.js";
import { RecurringExpenseRuleDetail } from "../../services/api.js";
import { useStage4 } from "../../context/Stage4Context.js";
import {
  RecurringRuleFilter,
  classifyStage4UiCondition,
  filterAndSortRecurringRules,
  RecurringRuleFormDraft,
  validateRecurringRuleFormInput,
} from "./stage4UiUtils.js";
import { RecurringRuleCard } from "./RecurringRuleCard.js";
import { RecurringRuleFormModal } from "./RecurringRuleFormModal.js";
import { ResumeRecurringModal } from "./ResumeRecurringModal.js";
import { RecurringRuleDetailModal } from "./RecurringRuleDetailModal.js";

interface RecurringBillsSectionProps {
  displayCurrency: SupportedCurrency;
}

export function RecurringBillsSection({
  displayCurrency,
}: RecurringBillsSectionProps) {
  const {
    availability,
    recurringRules,
    loading,
    errors,
    fetchRecurringRules,
    fetchUpcomingExpenses,
    fetchRecurringRuleDetail,
    createRecurringRule,
    updateRecurringRule,
    pauseRecurringRule,
    resumeRecurringRule,
  } = useStage4();

  const [filter, setFilter] = useState<RecurringRuleFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Modals state
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [selectedRuleForEdit, setSelectedRuleForEdit] =
    useState<RecurringExpenseRule | null>(null);
  const [isSubmittingForm, setIsSubmittingForm] = useState(false);

  const [resumeModalOpen, setResumeModalOpen] = useState(false);
  const [selectedRuleForResume, setSelectedRuleForResume] =
    useState<RecurringExpenseRule | null>(null);
  const [isResuming, setIsResuming] = useState(false);

  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedRuleForDetail, setSelectedRuleForDetail] =
    useState<RecurringExpenseRule | null>(null);
  const [ruleDetail, setRuleDetail] = useState<RecurringExpenseRuleDetail | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);

  const [busyRuleIds, setBusyRuleIds] = useState<Set<number>>(new Set());

  const uiCondition = classifyStage4UiCondition(
    errors.recurringRules,
    availability
  );

  useEffect(() => {
    fetchRecurringRules(undefined, { force: true }).catch(() => {});
  }, [fetchRecurringRules]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setActionError(null);
    try {
      await fetchRecurringRules(undefined, { force: true });
      await fetchUpcomingExpenses(undefined, { force: true });
    } catch {
      // non-fatal
    } finally {
      setIsRefreshing(false);
    }
  };

  const filteredRules = useMemo(
    () => filterAndSortRecurringRules(recurringRules, filter, searchQuery),
    [recurringRules, filter, searchQuery]
  );

  const activeCount = useMemo(
    () => recurringRules.filter((r) => r.is_active).length,
    [recurringRules]
  );
  const pausedCount = useMemo(
    () => recurringRules.filter((r) => !r.is_active).length,
    [recurringRules]
  );

  const handleOpenCreate = () => {
    setFormMode("create");
    setSelectedRuleForEdit(null);
    setFormModalOpen(true);
  };

  const handleOpenEdit = (rule: RecurringExpenseRule) => {
    setFormMode("edit");
    setSelectedRuleForEdit(rule);
    setFormModalOpen(true);
  };

  const handleFormSubmit = async (draft: RecurringRuleFormDraft) => {
    setIsSubmittingForm(true);
    setActionError(null);
    try {
      const validation = validateRecurringRuleFormInput(draft, { mode: formMode });
      if (!validation.valid) {
        setIsSubmittingForm(false);
        return;
      }
      if (formMode === "create" && validation.createPayload) {
        await createRecurringRule(validation.createPayload);
      } else if (formMode === "edit" && selectedRuleForEdit && validation.updatePayload) {
        await updateRecurringRule(selectedRuleForEdit.id, validation.updatePayload);
      }
      setFormModalOpen(false);
      setSelectedRuleForEdit(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to save recurring bill rule."
      );
    } finally {
      setIsSubmittingForm(false);
    }
  };

  const handlePauseRule = async (rule: RecurringExpenseRule) => {
    setBusyRuleIds((prev) => new Set(prev).add(rule.id));
    setActionError(null);
    try {
      await pauseRecurringRule(rule.id);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to pause recurring bill."
      );
    } finally {
      setBusyRuleIds((prev) => {
        const next = new Set(prev);
        next.delete(rule.id);
        return next;
      });
    }
  };

  const handleOpenResumeModal = (rule: RecurringExpenseRule) => {
    setSelectedRuleForResume(rule);
    setResumeModalOpen(true);
  };

  const handleConfirmResume = async (nextDueDate?: string) => {
    if (!selectedRuleForResume) return;
    setIsResuming(true);
    setActionError(null);
    try {
      await resumeRecurringRule(selectedRuleForResume.id, {
        ...(nextDueDate ? { next_due_date: nextDueDate } : {}),
      });
      setResumeModalOpen(false);
      setSelectedRuleForResume(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to resume recurring bill."
      );
    } finally {
      setIsResuming(false);
    }
  };

  const handleViewDetails = async (rule: RecurringExpenseRule) => {
    setSelectedRuleForDetail(rule);
    setDetailModalOpen(true);
    setIsLoadingDetail(true);
    try {
      const detail = await fetchRecurringRuleDetail(rule.id);
      setRuleDetail(detail);
    } catch {
      setRuleDetail(null);
    } finally {
      setIsLoadingDetail(false);
    }
  };

  if (uiCondition === "schema_not_ready") {
    return (
      <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl p-8 sm:p-12 text-center space-y-4 shadow-sm">
        <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
          <AlertCircle className="w-6 h-6" aria-hidden="true" />
        </div>
        <h3 className="text-lg font-bold text-gray-900 dark:text-white">
          Stage 4 Database Setup Required
        </h3>
        <p className="max-w-md mx-auto text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
          The recurring bills table migration is pending or unavailable. Initialize or migrate the database to manage automated billing schedules.
        </p>
      </div>
    );
  }

  if (uiCondition === "auth_expired") {
    return (
      <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl p-8 sm:p-12 text-center space-y-4 shadow-sm">
        <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
          <AlertCircle className="w-6 h-6" aria-hidden="true" />
        </div>
        <h3 className="text-lg font-bold text-gray-900 dark:text-white">
          Authentication Expired
        </h3>
        <p className="max-w-md mx-auto text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
          Your session has expired. Please sign in again to view and manage recurring bills.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Banner / Metrics & Action */}
      <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl p-6 sm:p-8 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-6">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center">
              <Repeat className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">
              Recurring Bills & Schedules
            </h2>
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Automate recurring expense rules, pause schedules, and track upcoming generated occurrences.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={isRefreshing || loading.recurringRules}
            onClick={handleRefresh}
            aria-label="Refresh recurring rules"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-cadence-elevated hover:bg-gray-50 dark:hover:bg-gray-700 text-xs font-semibold text-gray-700 dark:text-gray-200 transition-colors disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-semibold shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
            New Recurring Bill
          </button>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3 shadow-sm"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Tabs & Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div
          role="tablist"
          aria-label="Recurring rule filters"
          className="inline-flex items-center p-1 bg-gray-100 dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={filter === "all"}
            onClick={() => setFilter("all")}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
              filter === "all"
                ? "bg-white dark:bg-cadence-elevated text-gray-900 dark:text-white shadow-sm"
                : "text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
            }`}
          >
            All ({recurringRules.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === "active"}
            onClick={() => setFilter("active")}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
              filter === "active"
                ? "bg-white dark:bg-cadence-elevated text-gray-900 dark:text-white shadow-sm"
                : "text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
            }`}
          >
            Active ({activeCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === "paused"}
            onClick={() => setFilter("paused")}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
              filter === "paused"
                ? "bg-white dark:bg-cadence-elevated text-gray-900 dark:text-white shadow-sm"
                : "text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
            }`}
          >
            Paused ({pausedCount})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search recurring bills..."
            className="w-full pl-10 pr-4 py-2 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-cadence-surface text-xs text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-cyan-500 shadow-sm"
          />
        </div>
      </div>

      {/* Rules Grid or Empty / Loading State */}
      {loading.recurringRules && recurringRules.length === 0 ? (
        <div className="py-16 text-center text-sm text-gray-500 dark:text-gray-400">
          Loading recurring rules...
        </div>
      ) : filteredRules.length === 0 ? (
        <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-3xl p-12 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-cyan-50 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400 flex items-center justify-center mx-auto">
            <Repeat className="w-6 h-6" aria-hidden="true" />
          </div>
          <h3 className="text-base font-bold text-gray-900 dark:text-white">
            No recurring bills found
          </h3>
          <p className="max-w-sm mx-auto text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
            {searchQuery || filter !== "all"
              ? "No bills match your current search or status filter."
              : "Get started by creating your first automated recurring expense rule."}
          </p>
          {!searchQuery && filter === "all" && (
            <div>
              <button
                type="button"
                onClick={handleOpenCreate}
                className="mt-2 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-semibold shadow-sm transition-colors"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Create Recurring Bill
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredRules.map((rule) => {
            const isBusy = busyRuleIds.has(rule.id);
            return (
              <RecurringRuleCard
                key={rule.id}
                rule={rule}
                displayCurrency={displayCurrency}
                convertedDisplayAmount={null}
                isBusy={isBusy}
                onViewDetails={handleViewDetails}
                onEdit={handleOpenEdit}
                onPause={handlePauseRule}
                onResume={handleOpenResumeModal}
              />
            );
          })}
        </div>
      )}

      {/* Modals */}
      <RecurringRuleFormModal
        isOpen={formModalOpen}
        mode={formMode}
        initialRule={selectedRuleForEdit}
        isSubmitting={isSubmittingForm}
        onClose={() => setFormModalOpen(false)}
        onSubmit={handleFormSubmit}
      />

      <ResumeRecurringModal
        isOpen={resumeModalOpen}
        rule={selectedRuleForResume}
        isSubmitting={isResuming}
        onClose={() => setResumeModalOpen(false)}
        onConfirm={handleConfirmResume}
      />

      <RecurringRuleDetailModal
        isOpen={detailModalOpen}
        rule={selectedRuleForDetail}
        detail={ruleDetail}
        isLoading={isLoadingDetail}
        displayCurrency={displayCurrency}
        onClose={() => setDetailModalOpen(false)}
        onEdit={handleOpenEdit}
      />
    </div>
  );
}

export default RecurringBillsSection;
