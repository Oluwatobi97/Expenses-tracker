import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Briefcase,
  Calendar,
  Car,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Film,
  HelpCircle,
  Home,
  Landmark,
  Laptop,
  Pencil,
  Plane,
  Plus,
  RefreshCw,
  Shield,
  Tag,
  Trash2,
  TrendingUp,
  Utensils,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import { useTransactions } from "../context/TransactionContext.js";
import { ApiError, api } from "../services/api.js";
import {
  BudgetStatus,
  CategoryBudgetSummary,
  MonthlyBudget,
  SupportedCurrency,
  defaultCategories,
} from "../types/index.js";
import {
  calculateMonthlyBudgetSummary,
  formatMonthLabel,
  getCategoryMatchKey,
  getCurrentMonthKey,
  isValidMonthKey,
  normalizeBudgetCategory,
  shiftMonthKey,
} from "../utils/budgetPlan.js";

const SUPPORTED_CURRENCIES: ReadonlyArray<{
  code: SupportedCurrency;
  label: string;
}> = [
  { code: "NGN", label: "Nigerian Naira (₦)" },
  { code: "USD", label: "US Dollar ($)" },
  { code: "EUR", label: "Euro (€)" },
  { code: "GBP", label: "British Pound (£)" },
];

const CURRENCY_CODE_SET = new Set<string>(
  SUPPORTED_CURRENCIES.map((c) => c.code)
);

const EXPENSE_BASE_CATEGORIES: string[] = [
  ...defaultCategories.filter((c) => c.type === "expense").map((c) => c.name),
  "Uncategorized",
];

function toSupportedCurrency(value: string): SupportedCurrency {
  const upper = value.trim().toUpperCase();
  return CURRENCY_CODE_SET.has(upper) ? (upper as SupportedCurrency) : "NGN";
}

function formatMoney(amount: number | null, currencyCode: string): string {
  if (amount === null || !Number.isFinite(amount)) {
    return "Unavailable";
  }
  const safeCurrency = toSupportedCurrency(currencyCode);
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: safeCurrency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function getCategoryIcon(categoryName: string): React.ReactNode {
  const key = getCategoryMatchKey(categoryName);
  const iconClass = "w-4 h-4";
  switch (key) {
    case "food":
      return <Utensils className={iconClass} />;
    case "transportation":
      return <Car className={iconClass} />;
    case "housing":
      return <Home className={iconClass} />;
    case "utilities":
      return <Zap className={iconClass} />;
    case "entertainment":
      return <Film className={iconClass} />;
    case "salary":
      return <Briefcase className={iconClass} />;
    case "freelance":
      return <Laptop className={iconClass} />;
    case "investments":
      return <TrendingUp className={iconClass} />;
    case "emergency fund":
      return <Shield className={iconClass} />;
    case "retirement":
      return <Landmark className={iconClass} />;
    case "vacation fund":
      return <Plane className={iconClass} />;
    case "uncategorized":
      return <HelpCircle className={iconClass} />;
    default:
      return <Tag className={iconClass} />;
  }
}

function getStatusBadge(
  status: BudgetStatus | null,
  conversionUnavailable: boolean
): { label: string; badgeClass: string; barClass: string } {
  if (conversionUnavailable || status === null) {
    return {
      label: "Rate Unavailable",
      badgeClass:
        "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300 border border-gray-200 dark:border-gray-700",
      barClass: "bg-gray-400 dark:bg-gray-600",
    };
  }
  switch (status) {
    case "exceeded":
      return {
        label: "Exceeded",
        badgeClass:
          "bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60",
        barClass: "bg-rose-500",
      };
    case "approaching":
      return {
        label: "Approaching",
        badgeClass:
          "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60",
        barClass: "bg-amber-500",
      };
    default:
      return {
        label: "Normal",
        badgeClass:
          "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60",
        barClass: "bg-gradient-to-r from-cyan-500 to-teal-500",
      };
  }
}

export function MonthlySpendingPlan() {
  const {
    transactions,
    loading: txLoading,
    error: txError,
    currency,
    setCurrency,
    ratesVersion,
    getExchangeRate,
    ensureExchangeRates,
  } = useTransactions();

  const displayCurrency = toSupportedCurrency(currency);

  const [selectedMonth, setSelectedMonth] = useState<string>(() =>
    getCurrentMonthKey()
  );
  const [budgets, setBudgets] = useState<MonthlyBudget[]>([]);
  const [budgetsLoading, setBudgetsLoading] = useState<boolean>(true);
  const [budgetsError, setBudgetsError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Guard against stale async responses when switching months rapidly
  const activeFetchIdRef = useRef(0);
  // Track FX bases already requested so failed FX requests never loop infinitely
  const attemptedRateBasesRef = useRef<Set<string>>(new Set());

  // Add Budget Modal state
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [addMonth, setAddMonth] = useState<string>(selectedMonth);
  const [addCategoryChoice, setAddCategoryChoice] = useState<string>("Food");
  const [addCustomCategory, setAddCustomCategory] = useState<string>("");
  const [addAmount, setAddAmount] = useState<string>("");
  const [addCurrency, setAddCurrency] =
    useState<SupportedCurrency>(displayCurrency);
  const [addError, setAddError] = useState<string | null>(null);
  const [addSubmitting, setAddSubmitting] = useState(false);

  // Edit Budget Modal state
  const [editingBudget, setEditingBudget] = useState<MonthlyBudget | null>(
    null
  );
  const [editAmount, setEditAmount] = useState<string>("");
  const [editCurrency, setEditCurrency] =
    useState<SupportedCurrency>("NGN");
  const [editError, setEditError] = useState<string | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Delete Confirmation Modal state
  const [deletingBudget, setDeletingBudget] = useState<MonthlyBudget | null>(
    null
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  const fetchBudgets = useCallback(async (monthKey: string) => {
    if (!isValidMonthKey(monthKey)) return;
    const fetchId = ++activeFetchIdRef.current;
    setBudgetsLoading(true);
    setBudgetsError(null);

    try {
      const data = await api.getMonthlyBudgets(monthKey);
      if (fetchId !== activeFetchIdRef.current) return;
      setBudgets(data);
    } catch (err) {
      if (fetchId !== activeFetchIdRef.current) return;
      setBudgetsError(
        err instanceof Error ? err.message : "Failed to load monthly budgets"
      );
    } finally {
      if (fetchId === activeFetchIdRef.current) {
        setBudgetsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchBudgets(selectedMonth);
  }, [selectedMonth, fetchBudgets]);

  // Identify base currencies required to convert NGN transactions and stored budgets
  const requiredBaseCurrencies = useMemo(() => {
    const needed = new Set<string>();
    if (displayCurrency !== "NGN") {
      needed.add("NGN");
    }
    for (const budget of budgets) {
      const bCurr = String(budget.currency || "NGN")
        .trim()
        .toUpperCase();
      if (bCurr && bCurr !== displayCurrency) {
        needed.add(bCurr);
      }
    }
    return Array.from(needed).sort();
  }, [budgets, displayCurrency]);

  useEffect(() => {
    const missingUnattempted = requiredBaseCurrencies.filter(
      (base) =>
        getExchangeRate(base, displayCurrency) === null &&
        !attemptedRateBasesRef.current.has(`${base}->${displayCurrency}`)
    );

    if (missingUnattempted.length === 0) return;

    for (const base of missingUnattempted) {
      attemptedRateBasesRef.current.add(`${base}->${displayCurrency}`);
    }
    void ensureExchangeRates(missingUnattempted);
  }, [
    requiredBaseCurrencies,
    displayCurrency,
    getExchangeRate,
    ensureExchangeRates,
  ]);

  const handleRetryExchangeRates = async () => {
    for (const base of requiredBaseCurrencies) {
      attemptedRateBasesRef.current.delete(`${base}->${displayCurrency}`);
    }
    if (requiredBaseCurrencies.length > 0) {
      await ensureExchangeRates(requiredBaseCurrencies);
    }
  };

  const summary = useMemo(() => {
    void ratesVersion;
    return calculateMonthlyBudgetSummary({
      monthKey: selectedMonth,
      budgets,
      transactions,
      displayCurrency,
      getRate: getExchangeRate,
    });
  }, [
    selectedMonth,
    budgets,
    transactions,
    displayCurrency,
    getExchangeRate,
    ratesVersion,
  ]);

  const sortedCategories = useMemo(
    () =>
      [...summary.categories].sort((a, b) =>
        a.category.localeCompare(b.category)
      ),
    [summary.categories]
  );

  // Distinct category options for Add modal (existing expense defaults + unbudgeted + Uncategorized)
  const categoryOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: string[] = [];

    const addOption = (name: string) => {
      const normalized = normalizeBudgetCategory(name);
      const key = normalized.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        options.push(normalized);
      }
    };

    for (const name of EXPENSE_BASE_CATEGORIES) {
      addOption(name);
    }
    for (const unbudgeted of summary.unbudgetedCategories) {
      addOption(unbudgeted.category);
    }
    return options;
  }, [summary.unbudgetedCategories]);

  // Set of already-allocated lowercase category keys for the active selectedMonth
  const allocatedKeysForSelectedMonth = useMemo(
    () => new Set(budgets.map((b) => getCategoryMatchKey(b.category))),
    [budgets]
  );

  const openAddModal = (prefillCategory?: string) => {
    setFeedbackBanner(null);
    setAddError(null);
    setAddMonth(selectedMonth);
    setAddAmount("");
    setAddCurrency(displayCurrency);
    setAddCustomCategory("");

    if (prefillCategory) {
      const normalized = normalizeBudgetCategory(prefillCategory);
      const inOptions = categoryOptions.some(
        (opt) => opt.toLowerCase() === normalized.toLowerCase()
      );
      if (inOptions) {
        setAddCategoryChoice(normalized);
      } else {
        setAddCategoryChoice("__custom__");
        setAddCustomCategory(normalized);
      }
    } else {
      const firstUnallocated = categoryOptions.find(
        (opt) => !allocatedKeysForSelectedMonth.has(opt.toLowerCase())
      );
      setAddCategoryChoice(firstUnallocated ?? "__custom__");
    }

    setIsAddOpen(true);
  };

  const openEditModal = (budget: MonthlyBudget) => {
    setFeedbackBanner(null);
    setEditError(null);
    setEditingBudget(budget);
    setEditAmount(String(budget.planned_amount));
    setEditCurrency(toSupportedCurrency(String(budget.currency || "NGN")));
  };

  const openDeleteModal = (budget: MonthlyBudget) => {
    setFeedbackBanner(null);
    setDeleteError(null);
    setDeletingBudget(budget);
  };

  const handleMonthShift = (delta: number) => {
    const next = shiftMonthKey(selectedMonth, delta);
    if (next) {
      setFeedbackBanner(null);
      setSelectedMonth(next);
    }
  };

  const handleMonthInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (isValidMonthKey(value)) {
      setFeedbackBanner(null);
      setSelectedMonth(value);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);

    if (!isValidMonthKey(addMonth)) {
      setAddError("Please select a valid month (YYYY-MM).");
      return;
    }

    const rawCategory =
      addCategoryChoice === "__custom__"
        ? addCustomCategory
        : addCategoryChoice;
    const trimmedCategory = rawCategory.trim().replace(/\s+/g, " ");
    if (!trimmedCategory) {
      setAddError("Please select or enter a category name.");
      return;
    }
    if (trimmedCategory.length > 100) {
      setAddError("Category name must be 100 characters or fewer.");
      return;
    }

    const normalizedCategory = normalizeBudgetCategory(trimmedCategory);

    if (
      addMonth === selectedMonth &&
      allocatedKeysForSelectedMonth.has(normalizedCategory.toLowerCase())
    ) {
      setAddError(
        `A budget for "${normalizedCategory}" already exists in ${formatMonthLabel(
          addMonth
        )}. Edit the existing allocation instead.`
      );
      return;
    }

    const parsedAmount = Number(addAmount);
    if (!addAmount.trim() || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setAddError("Planned amount must be a positive number greater than 0.");
      return;
    }

    setAddSubmitting(true);
    try {
      const created = await api.createMonthlyBudget({
        month_key: addMonth,
        category: normalizedCategory,
        planned_amount: Math.round(parsedAmount * 100) / 100,
        currency: addCurrency,
      });

      setIsAddOpen(false);
      setFeedbackBanner({
        type: "success",
        message: `Added ${created.category} budget for ${formatMonthLabel(
          created.month_key
        )}.`,
      });

      if (created.month_key !== selectedMonth) {
        setSelectedMonth(created.month_key);
      } else {
        await fetchBudgets(selectedMonth);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setAddError(
          err.message ||
            `A budget for "${normalizedCategory}" already exists for ${formatMonthLabel(
              addMonth
            )}.`
        );
      } else {
        setAddError(
          err instanceof Error
            ? err.message
            : "Failed to create monthly budget."
        );
      }
    } finally {
      setAddSubmitting(false);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBudget) return;
    setEditError(null);

    const parsedAmount = Number(editAmount);
    if (
      !editAmount.trim() ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount <= 0
    ) {
      setEditError("Planned amount must be a positive number greater than 0.");
      return;
    }

    setEditSubmitting(true);
    try {
      const updated = await api.updateMonthlyBudget(editingBudget.id, {
        planned_amount: Math.round(parsedAmount * 100) / 100,
        currency: editCurrency,
      });

      setEditingBudget(null);
      setFeedbackBanner({
        type: "success",
        message: `Updated ${updated.category} budget for ${formatMonthLabel(
          updated.month_key
        )}.`,
      });
      await fetchBudgets(selectedMonth);
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Failed to update monthly budget."
      );
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingBudget) return;
    setDeleteError(null);
    setDeleteSubmitting(true);

    try {
      await api.deleteMonthlyBudget(deletingBudget.id);
      const removedName = deletingBudget.category;
      const removedMonth = formatMonthLabel(deletingBudget.month_key);
      setDeletingBudget(null);
      setFeedbackBanner({
        type: "success",
        message: `Deleted ${removedName} budget for ${removedMonth}.`,
      });
      await fetchBudgets(selectedMonth);
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete monthly budget."
      );
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const isLoading = budgetsLoading || txLoading;
  const monthLabel = formatMonthLabel(selectedMonth) || selectedMonth;
  const hasCompletelyEmptyMonth =
    !isLoading &&
    !budgetsError &&
    summary.categories.length === 0 &&
    summary.unbudgetedCategories.length === 0;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-16 transition-colors duration-200 overflow-x-hidden">
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Header & Month / Currency Controls */}
        <header className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 mb-1">
              <div className="w-9 h-9 rounded-xl bg-cyan-500/10 dark:bg-cyan-500/20 flex items-center justify-center text-cyan-600 dark:text-cyan-400 shrink-0">
                <Wallet className="w-5 h-5" />
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white tracking-tight">
                Monthly Spending Plan
              </h1>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-400 max-w-2xl">
              Plan your monthly spending, track expenses against your
              allocations, and see where your money is going.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3">
            {/* Month Navigation & Picker */}
            <div className="flex items-center justify-between sm:justify-start bg-white dark:bg-cadence-surface border border-gray-200 dark:border-cadence-border rounded-xl p-1 shadow-sm">
              <button
                type="button"
                onClick={() => handleMonthShift(-1)}
                aria-label="Previous month"
                className="p-2 rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-cadence-elevated transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-2 px-2">
                <Calendar className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0 hidden sm:inline" />
                <span className="text-sm font-semibold text-gray-900 dark:text-white whitespace-nowrap">
                  {monthLabel}
                </span>
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={handleMonthInputChange}
                  aria-label="Select month and year"
                  className="ml-1 px-2 py-1 text-xs bg-gray-50 dark:bg-cadence-elevated border border-gray-200 dark:border-gray-700 rounded-lg text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              <button
                type="button"
                onClick={() => handleMonthShift(1)}
                aria-label="Next month"
                className="p-2 rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-cadence-elevated transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Display Currency Selector synced with TransactionContext */}
            <select
              value={displayCurrency}
              onChange={(e) => setCurrency(e.target.value)}
              aria-label="Select display currency"
              className="px-3.5 py-2.5 bg-white dark:bg-cadence-surface border border-gray-300 dark:border-cadence-border rounded-xl text-sm font-medium text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-cyan-500 shadow-sm"
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} — {c.label}
                </option>
              ))}
            </select>

            {/* Primary Add Budget CTA */}
            <button
              type="button"
              onClick={() => openAddModal()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white font-medium text-sm rounded-xl transition-colors shadow-sm"
            >
              <Plus className="w-4 h-4" />
              Add Budget
            </button>
          </div>
        </header>

        {/* Feedback / Error / FX Warning Banners */}
        {feedbackBanner && (
          <div
            role="status"
            className={`flex items-center justify-between gap-3 p-4 rounded-xl border text-sm ${
              feedbackBanner.type === "success"
                ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
                : "bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200"
            }`}
          >
            <div className="flex items-center gap-2">
              {feedbackBanner.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedbackBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              aria-label="Dismiss notification"
              className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {(budgetsError || txError) && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-sm"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>{budgetsError || txError}</span>
            </div>
            {budgetsError && (
              <button
                type="button"
                onClick={() => fetchBudgets(selectedMonth)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            )}
          </div>
        )}

        {summary.hasUnavailableConversion && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-sm"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
              <div>
                <p className="font-semibold">
                  Currency conversion temporarily unavailable
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
                  Live exchange rates for one or more currencies into{" "}
                  {displayCurrency} could not be loaded. Affected figures are
                  marked as unavailable rather than estimated at 1:1.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRetryExchangeRates}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium transition-colors shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Rates
            </button>
          </div>
        )}

        {/* Summary Cards */}
        <section aria-label="Monthly budget summary">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
            {/* Card 1 — Remaining Budget (Primary Focal Card) */}
            <div className="bg-gradient-to-br from-cyan-600 to-teal-700 dark:from-cyan-950/90 dark:to-teal-950/90 border border-cyan-500/30 rounded-2xl shadow-lg p-6 text-white flex flex-col justify-between relative overflow-hidden">
              <div className="absolute -right-6 -bottom-6 w-28 h-28 bg-white/10 rounded-full blur-2xl pointer-events-none" />
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-cyan-100/90 bg-white/10 px-2.5 py-1 rounded-full">
                    Remaining Budget
                  </span>
                  {summary.remainingBudget !== null && (
                    <span
                      className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                        summary.remainingBudget < 0
                          ? "bg-rose-500/30 text-rose-100"
                          : "bg-emerald-500/25 text-emerald-100"
                      }`}
                    >
                      {summary.remainingBudget < 0 ? "Over budget" : "On track"}
                    </span>
                  )}
                </div>
                <p
                  className={`text-3xl font-extrabold tracking-tight mt-3 ${
                    summary.remainingBudget !== null &&
                    summary.remainingBudget < 0
                      ? "text-rose-200"
                      : "text-white"
                  }`}
                >
                  {isLoading
                    ? "—"
                    : formatMoney(summary.remainingBudget, displayCurrency)}
                </p>
              </div>
              <p className="text-xs text-cyan-100/80 mt-4 pt-3 border-t border-white/15">
                Total planned budget minus all expenses in {monthLabel} (including
                unbudgeted categories).
              </p>
            </div>

            {/* Card 2 — Total Planned */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                  Total Planned
                </p>
                <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white mt-2">
                  {isLoading
                    ? "—"
                    : formatMoney(summary.totalPlanned, displayCurrency)}
                </p>
              </div>
              <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
                {summary.categories.length}{" "}
                {summary.categories.length === 1 ? "category" : "categories"}{" "}
                planned for {monthLabel}
              </div>
            </div>

            {/* Card 3 — Total Spent */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                  Total Spent
                </p>
                <p className="text-2xl sm:text-3xl font-bold text-rose-600 dark:text-rose-400 mt-2">
                  {isLoading
                    ? "—"
                    : formatMoney(summary.totalActualSpending, displayCurrency)}
                </p>
              </div>
              <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
                {summary.unbudgetedActualSpending !== null &&
                summary.unbudgetedActualSpending > 0
                  ? `Includes ${formatMoney(
                      summary.unbudgetedActualSpending,
                      displayCurrency
                    )} in unbudgeted spending`
                  : `All recorded expenses in ${monthLabel}`}
              </div>
            </div>

            {/* Card 4 — Budget Utilization */}
            <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                    Budget Utilization
                  </p>
                  {!isLoading && (
                    <span
                      className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                        getStatusBadge(
                          summary.overallStatus,
                          summary.totalPlanned === null ||
                            summary.totalActualSpending === null
                        ).badgeClass
                      }`}
                    >
                      {
                        getStatusBadge(
                          summary.overallStatus,
                          summary.totalPlanned === null ||
                            summary.totalActualSpending === null
                        ).label
                      }
                    </span>
                  )}
                </div>

                {isLoading ? (
                  <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white mt-2">
                    —
                  </p>
                ) : summary.totalPlanned === null ||
                  summary.totalActualSpending === null ? (
                  <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-2">
                    Unavailable
                  </p>
                ) : summary.overallIsZeroPlannedWithSpend ? (
                  <p className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-2">
                    No Budget Set
                  </p>
                ) : (
                  <p className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white mt-2">
                    {(summary.overallUtilization ?? 0).toFixed(1)}%
                  </p>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-800">
                <div
                  role="progressbar"
                  aria-label="Overall budget utilization"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={
                    summary.overallIsZeroPlannedWithSpend
                      ? 100
                      : Math.min(
                          100,
                          Math.max(0, Math.round(summary.overallUtilization ?? 0))
                        )
                  }
                  className="w-full h-2 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden"
                >
                  <div
                    className={`h-full transition-all duration-300 ${
                      getStatusBadge(
                        summary.overallStatus,
                        summary.totalPlanned === null ||
                          summary.totalActualSpending === null
                      ).barClass
                    }`}
                    style={{
                      width: `${
                        summary.totalPlanned === null ||
                        summary.totalActualSpending === null
                          ? 0
                          : summary.overallIsZeroPlannedWithSpend
                          ? 100
                          : Math.min(100, Math.max(0, summary.overallUtilization ?? 0))
                      }%`,
                    }}
                  />
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
                  {summary.overallIsZeroPlannedWithSpend
                    ? "Expenses recorded with zero planned budget"
                    : "Total expenses divided by total planned budget"}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Main Loading State */}
        {isLoading && (
          <div className="flex flex-col items-center justify-center py-14 bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl">
            <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-cyan-500 mb-3" />
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Loading spending plan for {monthLabel}...
            </p>
          </div>
        )}

        {/* Empty Month State (no budgets AND no expenses) */}
        {hasCompletelyEmptyMonth && (
          <section className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl p-10 text-center shadow-sm">
            <div className="w-12 h-12 rounded-2xl bg-cyan-500/10 dark:bg-cyan-500/20 text-cyan-600 dark:text-cyan-400 flex items-center justify-center mx-auto mb-4">
              <Wallet className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white">
              No spending plan or expenses for {monthLabel}
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1.5 max-w-md mx-auto">
              Start building your monthly budget by adding category allocations
              for {monthLabel}. Budget plans never alter your account balances.
            </p>
            <button
              type="button"
              onClick={() => openAddModal()}
              className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium rounded-xl transition-colors shadow-sm"
            >
              <Plus className="w-4 h-4" />
              Add Your First Budget
            </button>
          </section>
        )}

        {/* Category Budget Breakdown */}
        {!isLoading && !hasCompletelyEmptyMonth && (
          <section
            aria-label="Category budget breakdown"
            className="space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  Category Allocations
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Planned allocations compared against actual {monthLabel}{" "}
                  expenses
                </p>
              </div>
              {sortedCategories.length > 0 && (
                <button
                  type="button"
                  onClick={() => openAddModal()}
                  className="inline-flex items-center self-start sm:self-auto gap-1.5 px-3.5 py-2 bg-white dark:bg-cadence-surface border border-gray-200 dark:border-cadence-border hover:border-cyan-500/60 text-gray-700 dark:text-gray-200 text-xs font-semibold rounded-xl transition-colors"
                >
                  <Plus className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
                  Add Category Budget
                </button>
              )}
            </div>

            {sortedCategories.length === 0 ? (
              <div className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl p-8 text-center">
                <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                  No category budgets allocated for {monthLabel} yet.
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Add an allocation below or assign budgets directly from your
                  unbudgeted spending categories.
                </p>
                <button
                  type="button"
                  onClick={() => openAddModal()}
                  className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium rounded-xl transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  Add Budget
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {sortedCategories.map((item: CategoryBudgetSummary) => {
                  const statusStyle = getStatusBadge(
                    item.status,
                    item.conversionUnavailable
                  );
                  const clampedProgress = item.conversionUnavailable
                    ? 0
                    : item.isZeroPlannedWithSpend
                    ? 100
                    : Math.min(100, Math.max(0, item.utilization ?? 0));
                  const storedCurrency = toSupportedCurrency(
                    String(item.budget.currency || "NGN")
                  );
                  const showOriginalCurrencyNote =
                    storedCurrency !== displayCurrency;

                  return (
                    <article
                      key={item.budget.id}
                      className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-5 flex flex-col justify-between gap-4 hover:border-cyan-500/40 transition-colors"
                    >
                      {/* Top row: Icon, Category, Status, Actions */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-cyan-500/10 dark:bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
                            {getCategoryIcon(item.category)}
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-base font-semibold text-gray-900 dark:text-white truncate">
                              {item.category}
                            </h3>
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                              {item.transactionCount}{" "}
                              {item.transactionCount === 1
                                ? "expense"
                                : "expenses"}
                              {showOriginalCurrencyNote && (
                                <span className="ml-1.5 text-cyan-700 dark:text-cyan-300">
                                  · Planned in{" "}
                                  {formatMoney(
                                    item.budget.planned_amount,
                                    storedCurrency
                                  )}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`text-xs font-semibold px-2.5 py-1 rounded-full ${statusStyle.badgeClass}`}
                          >
                            {statusStyle.label}
                          </span>
                          <button
                            type="button"
                            onClick={() => openEditModal(item.budget)}
                            aria-label={`Edit ${item.category} budget`}
                            className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:text-cyan-600 dark:hover:text-cyan-400 hover:bg-gray-100 dark:hover:bg-cadence-elevated transition-colors"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeleteModal(item.budget)}
                            aria-label={`Delete ${item.category} budget`}
                            className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Metrics Grid */}
                      <div className="grid grid-cols-3 gap-3 text-sm">
                        <div className="p-2.5 rounded-xl bg-gray-50 dark:bg-cadence-elevated/60">
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Planned
                          </p>
                          <p className="font-semibold text-gray-900 dark:text-white mt-0.5 truncate">
                            {formatMoney(item.plannedAmount, displayCurrency)}
                          </p>
                        </div>

                        <div className="p-2.5 rounded-xl bg-gray-50 dark:bg-cadence-elevated/60">
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Spent
                          </p>
                          <p className="font-semibold text-gray-900 dark:text-white mt-0.5 truncate">
                            {formatMoney(item.actualAmount, displayCurrency)}
                          </p>
                        </div>

                        <div className="p-2.5 rounded-xl bg-gray-50 dark:bg-cadence-elevated/60">
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Remaining
                          </p>
                          <p
                            className={`font-semibold mt-0.5 truncate ${
                              item.remainingAmount !== null &&
                              item.remainingAmount < 0
                                ? "text-rose-600 dark:text-rose-400"
                                : "text-emerald-600 dark:text-emerald-400"
                            }`}
                          >
                            {formatMoney(item.remainingAmount, displayCurrency)}
                          </p>
                        </div>
                      </div>

                      {/* Progress Bar & Utilization */}
                      <div>
                        <div className="flex items-center justify-between text-xs mb-1.5">
                          <span className="text-gray-500 dark:text-gray-400">
                            Utilization
                          </span>
                          <span
                            className={`font-semibold ${
                              item.status === "exceeded"
                                ? "text-rose-600 dark:text-rose-400"
                                : item.status === "approaching"
                                ? "text-amber-600 dark:text-amber-400"
                                : "text-gray-800 dark:text-gray-200"
                            }`}
                          >
                            {item.conversionUnavailable
                              ? "Unavailable"
                              : item.isZeroPlannedWithSpend
                              ? "Exceeded (0 planned)"
                              : `${(item.utilization ?? 0).toFixed(1)}%`}
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={`${item.category} budget utilization`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(clampedProgress)}
                          className="w-full h-2.5 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden"
                        >
                          <div
                            className={`h-full transition-all duration-300 ${statusStyle.barClass}`}
                            style={{ width: `${clampedProgress}%` }}
                          />
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Unbudgeted Spending Section */}
        {!isLoading && !hasCompletelyEmptyMonth && (
          <section
            aria-label="Unbudgeted spending"
            className="bg-white dark:bg-cadence-surface border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm overflow-hidden"
          >
            <div className="px-6 py-5 border-b border-gray-200 dark:border-gray-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  Unbudgeted Spending
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  Expense categories in {monthLabel} without a budget
                  allocation. These still count toward Total Spent and Remaining
                  Budget.
                </p>
              </div>
              {summary.unbudgetedActualSpending !== null &&
                summary.unbudgetedCategories.length > 0 && (
                  <span className="text-xs font-semibold px-3 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 self-start sm:self-auto">
                    Total Unbudgeted:{" "}
                    {formatMoney(
                      summary.unbudgetedActualSpending,
                      displayCurrency
                    )}
                  </span>
                )}
            </div>

            {summary.unbudgetedCategories.length === 0 ? (
              <div className="px-6 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                No unbudgeted expenses recorded for {monthLabel}.
              </div>
            ) : (
              <ul className="divide-y divide-gray-200 dark:divide-gray-800">
                {summary.unbudgetedCategories.map((item) => (
                  <li
                    key={item.category}
                    className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-gray-50/70 dark:hover:bg-cadence-elevated/40 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-amber-500/10 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                        {getCategoryIcon(item.category)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                          {item.category}
                        </p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          {item.transactionCount}{" "}
                          {item.transactionCount === 1
                            ? "transaction"
                            : "transactions"}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4">
                      <span className="text-sm font-bold text-rose-600 dark:text-rose-400">
                        {formatMoney(item.actualAmount, displayCurrency)}
                      </span>
                      <button
                        type="button"
                        onClick={() => openAddModal(item.category)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-medium transition-colors shadow-sm"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Budget
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>

      {/* Add Budget Modal */}
      {isAddOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-budget-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
        >
          <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-cadence-surface border border-gray-200 dark:border-cadence-border rounded-2xl shadow-2xl p-6 sm:p-7">
            <button
              type="button"
              onClick={() => !addSubmitting && setIsAddOpen(false)}
              disabled={addSubmitting}
              aria-label="Close add budget modal"
              className="absolute top-4 right-4 p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-5 h-5" />
            </button>

            <h2
              id="add-budget-title"
              className="text-xl font-bold text-gray-900 dark:text-white mb-1"
            >
              Add Budget Allocation
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-5">
              Set a monthly spending target for a category.
            </p>

            {addError && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-sm"
              >
                {addError}
              </div>
            )}

            <form onSubmit={handleCreateSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="add-budget-month"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  Month
                </label>
                <input
                  id="add-budget-month"
                  type="month"
                  required
                  value={addMonth}
                  onChange={(e) => setAddMonth(e.target.value)}
                  disabled={addSubmitting}
                  className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              <div>
                <label
                  htmlFor="add-budget-category"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  Category
                </label>
                <select
                  id="add-budget-category"
                  value={addCategoryChoice}
                  onChange={(e) => setAddCategoryChoice(e.target.value)}
                  disabled={addSubmitting}
                  className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                >
                  {categoryOptions.map((cat) => {
                    const alreadyAllocated =
                      addMonth === selectedMonth &&
                      allocatedKeysForSelectedMonth.has(cat.toLowerCase());
                    return (
                      <option
                        key={cat}
                        value={cat}
                        disabled={alreadyAllocated}
                      >
                        {cat}
                        {alreadyAllocated ? " (Already allocated)" : ""}
                      </option>
                    );
                  })}
                  <option value="__custom__">+ Custom category...</option>
                </select>
              </div>

              {addCategoryChoice === "__custom__" && (
                <div>
                  <label
                    htmlFor="add-budget-custom-category"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    Custom Category Name
                  </label>
                  <input
                    id="add-budget-custom-category"
                    type="text"
                    maxLength={100}
                    required
                    placeholder="e.g., Healthcare, Groceries, Subscriptions"
                    value={addCustomCategory}
                    onChange={(e) => setAddCustomCategory(e.target.value)}
                    disabled={addSubmitting}
                    className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="add-budget-amount"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    Planned Amount
                  </label>
                  <input
                    id="add-budget-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="0.00"
                    value={addAmount}
                    onChange={(e) => setAddAmount(e.target.value)}
                    disabled={addSubmitting}
                    className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  />
                </div>

                <div>
                  <label
                    htmlFor="add-budget-currency"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    Planning Currency
                  </label>
                  <select
                    id="add-budget-currency"
                    value={addCurrency}
                    onChange={(e) =>
                      setAddCurrency(toSupportedCurrency(e.target.value))
                    }
                    disabled={addSubmitting}
                    className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  >
                    {SUPPORTED_CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  disabled={addSubmitting}
                  className="px-4 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addSubmitting}
                  className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {addSubmitting ? "Saving..." : "Save Budget"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Budget Modal */}
      {editingBudget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-budget-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
        >
          <div className="relative w-full max-w-md max-h-[90vh] overflow-y-auto bg-white dark:bg-cadence-surface border border-gray-200 dark:border-cadence-border rounded-2xl shadow-2xl p-6 sm:p-7">
            <button
              type="button"
              onClick={() => !editSubmitting && setEditingBudget(null)}
              disabled={editSubmitting}
              aria-label="Close edit budget modal"
              className="absolute top-4 right-4 p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-5 h-5" />
            </button>

            <h2
              id="edit-budget-title"
              className="text-xl font-bold text-gray-900 dark:text-white mb-1"
            >
              Edit Budget Allocation
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-5">
              Update the planned amount or planning currency.
            </p>

            {editError && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-sm"
              >
                {editError}
              </div>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-gray-50 dark:bg-cadence-elevated/60 border border-gray-200 dark:border-gray-700 text-sm">
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Month
                  </p>
                  <p className="font-semibold text-gray-900 dark:text-white">
                    {formatMonthLabel(editingBudget.month_key)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Category
                  </p>
                  <p className="font-semibold text-gray-900 dark:text-white truncate">
                    {editingBudget.category}
                  </p>
                </div>
              </div>

              <div>
                <label
                  htmlFor="edit-budget-amount"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  Planned Amount
                </label>
                <input
                  id="edit-budget-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  disabled={editSubmitting}
                  className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-budget-currency"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  Planning Currency
                </label>
                <select
                  id="edit-budget-currency"
                  value={editCurrency}
                  onChange={(e) =>
                    setEditCurrency(toSupportedCurrency(e.target.value))
                  }
                  disabled={editSubmitting}
                  className="w-full rounded-xl border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-cadence-elevated text-gray-900 dark:text-white py-2.5 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                >
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setEditingBudget(null)}
                  disabled={editSubmitting}
                  className="px-4 py-2.5 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {editSubmitting ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingBudget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-budget-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto"
        >
          <div className="relative w-full max-w-sm max-h-[90vh] overflow-y-auto bg-white dark:bg-cadence-surface border border-gray-200 dark:border-cadence-border rounded-2xl shadow-2xl p-6">
            <h2
              id="delete-budget-title"
              className="text-lg font-bold text-gray-900 dark:text-white mb-2"
            >
              Delete Budget Allocation
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
              Are you sure you want to delete the{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {deletingBudget.category}
              </span>{" "}
              budget for{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {formatMonthLabel(deletingBudget.month_key)}
              </span>
              ? Your recorded transactions will not be affected.
            </p>

            {deleteError && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-xs"
              >
                {deleteError}
              </div>
            )}

            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeletingBudget(null)}
                disabled={deleteSubmitting}
                className="px-4 py-2 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-cadence-elevated text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteConfirm}
                disabled={deleteSubmitting}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {deleteSubmitting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MonthlySpendingPlan;
