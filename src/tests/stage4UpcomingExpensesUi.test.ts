import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider } from "../context/AuthContext.js";
import { ThemeProvider } from "../context/ThemeContext.js";
import { TransactionProvider } from "../context/TransactionContext.js";
import { Stage4Provider } from "../context/Stage4Context.js";
import { GoalsAndBillsPage } from "../components/GoalsAndBillsPage.js";
import { PayUpcomingExpenseModal } from "../components/stage4/PayUpcomingExpenseModal.js";
import { UpcomingExpenseCard } from "../components/stage4/UpcomingExpenseCard.js";
import { UpcomingExpenseFormModal } from "../components/stage4/UpcomingExpenseFormModal.js";
import {
  FX_SOURCE_API_VERIFIED,
  FX_SOURCE_USER_CONFIRMED,
  annotateUpcomingExpensesWithDueStatus,
  applyFxConfirmationToggle,
  applyFxRateEdit,
  applyFxRateRetryResult,
  applyFxSourceEdit,
  classifyStage4UiCondition,
  classifyUpcomingExpenseActionError,
  computeUpcomingExpenseFilterCounts,
  doesConfirmedFxSnapshotMatch,
  filterAndSortUpcomingExpenses,
  initFxRateConfirmationState,
  reconcileMonthlyCommitmentsOverview,
  validatePayUpcomingExpenseFormInput,
  validateUpcomingExpenseFormInput,
} from "../components/stage4/stage4UiUtils.js";
import { ApiError } from "../services/api.js";
import {
  MonthlyCommitmentsSummary,
  UpcomingExpense,
} from "../types/index.js";
import { MAX_NUMERIC_14_2 } from "../utils/fxConversion.js";
import {
  calculateMonthlyCommitments,
  calculateUpcomingExpenseDueStatus,
} from "../utils/upcomingExpenses.js";

const originalFetch = globalThis.fetch;
const originalLocalStorage = (globalThis as { localStorage?: Storage })
  .localStorage;
const originalWindow = (globalThis as { window?: unknown }).window;

function createMockStorage(withUser = false): Storage {
  const store = new Map<string, string>();
  if (withUser) {
    store.set(
      "user",
      JSON.stringify({
        id: 1,
        email: "user@example.com",
        name: "Test User",
        token: "test-jwt-token",
      })
    );
  }
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeExpense(overrides: Partial<UpcomingExpense> = {}): UpcomingExpense {
  return {
    id: 1,
    user_id: 1,
    recurrence_rule_id: null,
    title: "Electricity Bill",
    category: "Utilities",
    amount: 25000,
    currency: "NGN",
    due_date: "2026-12-12",
    status: "pending",
    linked_transaction_id: null,
    linked_tx_type: null,
    paid_fx_rate_to_ngn: null,
    paid_amount_ngn: null,
    fx_source: null,
    fx_captured_at: null,
    paid_at: null,
    notes: "Prepaid meter top-up",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Upcoming Expenses UI form validation & helper utilities", () => {
  it("validates required fields, numeric bounds, canonical dates, and custom categories on create/edit", () => {
    const emptyRes = validateUpcomingExpenseFormInput(
      {
        title: "   ",
        category: "__custom__",
        customCategory: "   ",
        amount: "",
        currency: "NGN",
        dueDate: "",
        notes: "",
      },
      { mode: "create" }
    );
    assert.equal(emptyRes.valid, false);
    assert.ok(emptyRes.errors.title);
    assert.ok(emptyRes.errors.category);
    assert.ok(emptyRes.errors.amount);
    assert.ok(emptyRes.errors.dueDate);

    const invalidBoundsAndDate = validateUpcomingExpenseFormInput(
      {
        title: "Cloud Hosting",
        category: "Subscriptions",
        amount: String(MAX_NUMERIC_14_2 + 1),
        currency: "USD",
        dueDate: "2026-02-30",
        notes: "Invalid calendar date and over max numeric",
      },
      { mode: "create" }
    );
    assert.equal(invalidBoundsAndDate.valid, false);
    assert.ok(invalidBoundsAndDate.errors.amount);
    assert.ok(invalidBoundsAndDate.errors.dueDate);

    const nonPositiveAmount = validateUpcomingExpenseFormInput(
      {
        title: "Water",
        category: "Utilities",
        amount: "-500",
        currency: "NGN",
        dueDate: "2026-12-15",
        notes: "",
      },
      { mode: "create" }
    );
    assert.equal(nonPositiveAmount.valid, false);
    assert.ok(nonPositiveAmount.errors.amount);

    const validCustom = validateUpcomingExpenseFormInput(
      {
        title: "Annual Generator Service",
        category: "__custom__",
        customCategory: "Home Maintenance",
        amount: "45000.5",
        currency: "NGN",
        dueDate: "2026-12-20",
        notes: "Scheduled technician visit",
      },
      { mode: "create" }
    );
    assert.equal(validCustom.valid, true);
    assert.deepEqual(validCustom.createPayload, {
      title: "Annual Generator Service",
      category: "Home Maintenance",
      amount: 45000.5,
      currency: "NGN",
      due_date: "2026-12-20",
      notes: "Scheduled technician visit",
    });

    // Settled expenses cannot be edited
    const settledEdit = validateUpcomingExpenseFormInput(
      {
        title: "Rent",
        category: "Housing",
        amount: "100000",
        currency: "NGN",
        dueDate: "2026-12-01",
        notes: "",
      },
      { mode: "edit", expenseStatus: "paid" }
    );
    assert.equal(settledEdit.valid, false);
    assert.ok(settledEdit.errors.general);

    // Edit payload does not emit immutable recurrence_rule_id/status fields
    const validEdit = validateUpcomingExpenseFormInput(
      {
        title: "Internet Fiber",
        category: "Utilities",
        amount: "22500",
        currency: "NGN",
        dueDate: "2026-12-18",
        notes: "",
      },
      { mode: "edit", expenseStatus: "pending" }
    );
    assert.equal(validEdit.valid, true);
    assert.deepEqual(validEdit.updatePayload, {
      title: "Internet Fiber",
      category: "Utilities",
      amount: 22500,
      currency: "NGN",
      due_date: "2026-12-18",
      notes: null,
    });
  });

  it("validates NGN payments with identity FX and requires no foreign-currency confirmation checkbox", () => {
    const res = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-12-09",
        confirmFxConversion: false,
        fxRateToNgn: "1",
        fxSource: "identity_ngn",
        confirmedFxSnapshot: null,
      },
      {
        expenseAmount: 18500.25,
        expenseCurrency: "NGN",
        expenseStatus: "pending",
      }
    );

    assert.equal(res.valid, true);
    assert.equal(res.previewNgnAmount, 18500.25);
    assert.deepEqual(res.payload, {
      confirm_fx_conversion: true,
      fx_rate_to_ngn: 1,
      fx_source: "identity_ngn",
      converted_amount_ngn: 18500.25,
      paid_at: "2026-12-09T12:00:00.000Z",
    });

    const badDate = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-04-31",
        confirmFxConversion: false,
        fxRateToNgn: "1",
        fxSource: "identity_ngn",
      },
      {
        expenseAmount: 5000,
        expenseCurrency: "NGN",
        expenseStatus: "pending",
      }
    );
    assert.equal(badDate.valid, false);
    assert.ok(badDate.errors.paymentDate);
  });

  it("enforces snapshot-bound FX confirmation for foreign currencies across edits, source changes, and retries", () => {
    const context = {
      expenseAmount: 50,
      expenseCurrency: "USD" as const,
      expenseStatus: "pending" as const,
      verifiedLiveRate: 1600,
    };

    // 1. Missing FX rate is blocked and never falls back to 1:1
    const missingRate = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-12-09",
        confirmFxConversion: true,
        fxRateToNgn: "",
        fxSource: FX_SOURCE_USER_CONFIRMED,
        confirmedFxSnapshot: null,
      },
      { ...context, verifiedLiveRate: null }
    );
    assert.equal(missingRate.valid, false);
    assert.ok(missingRate.errors.fxRateToNgn);

    // 2. Initialize from verified live rate -> unconfirmed initially
    let fxState = initFxRateConfirmationState("USD", 1600);
    assert.equal(fxState.fxRateToNgn, "1600");
    assert.equal(fxState.fxSource, FX_SOURCE_API_VERIFIED);
    assert.equal(fxState.confirmedSnapshot, null);

    const unconfirmedSubmit = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-12-09",
        confirmFxConversion: false,
        fxRateToNgn: fxState.fxRateToNgn,
        fxSource: fxState.fxSource,
        confirmedFxSnapshot: fxState.confirmedSnapshot,
      },
      context
    );
    assert.equal(unconfirmedSubmit.valid, false);
    assert.ok(unconfirmedSubmit.errors.confirmFxConversion);

    // 3. Confirm current snapshot
    fxState = applyFxConfirmationToggle(fxState, true, "USD");
    assert.deepEqual(fxState.confirmedSnapshot, {
      currency: "USD",
      fxRateToNgn: 1600,
      fxSource: FX_SOURCE_API_VERIFIED,
    });

    const validConfirmed = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-12-09",
        confirmFxConversion: true,
        fxRateToNgn: fxState.fxRateToNgn,
        fxSource: fxState.fxSource,
        confirmedFxSnapshot: fxState.confirmedSnapshot,
      },
      context
    );
    assert.equal(validConfirmed.valid, true);
    assert.equal(validConfirmed.previewNgnAmount, 80000);
    assert.equal(validConfirmed.payload?.converted_amount_ngn, 80000);
    assert.equal(validConfirmed.payload?.fx_source, FX_SOURCE_API_VERIFIED);

    // 4. Editing rate invalidates confirmation and switches source to user_confirmed_rate
    const editedRateState = applyFxRateEdit(fxState, "1650", 1600);
    assert.equal(editedRateState.fxSource, FX_SOURCE_USER_CONFIRMED);
    assert.equal(editedRateState.confirmedSnapshot, null);
    assert.equal(
      doesConfirmedFxSnapshotMatch(
        editedRateState.confirmedSnapshot,
        editedRateState.fxRateToNgn,
        editedRateState.fxSource,
        "USD"
      ),
      false
    );

    // 5. Editing source invalidates confirmation
    const editedSourceState = applyFxSourceEdit(
      fxState,
      FX_SOURCE_USER_CONFIRMED,
      1600
    );
    assert.equal(editedSourceState.confirmedSnapshot, null);

    // 6. Retry preserves confirmation ONLY when effective rate & source remain unchanged
    const retryUnchanged = applyFxRateRetryResult(fxState, "USD", 1600);
    assert.deepEqual(retryUnchanged.confirmedSnapshot, {
      currency: "USD",
      fxRateToNgn: 1600,
      fxSource: FX_SOURCE_API_VERIFIED,
    });

    const retryChangedRate = applyFxRateRetryResult(fxState, "USD", 1625);
    assert.equal(retryChangedRate.fxRateToNgn, "1625");
    assert.equal(retryChangedRate.confirmedSnapshot, null);

    const confirmedManual = applyFxConfirmationToggle(editedRateState, true, "USD");
    const retryChangedSource = applyFxRateRetryResult(
      confirmedManual,
      "USD",
      1650
    );
    assert.equal(retryChangedSource.fxSource, FX_SOURCE_API_VERIFIED);
    assert.equal(retryChangedSource.confirmedSnapshot, null);

    // 7. Rejects tampered/stale snapshot at validation time
    const staleSnapshot = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-12-09",
        confirmFxConversion: true,
        fxRateToNgn: "1700",
        fxSource: FX_SOURCE_USER_CONFIRMED,
        confirmedFxSnapshot: fxState.confirmedSnapshot,
      },
      context
    );
    assert.equal(staleSnapshot.valid, false);
    assert.ok(staleSnapshot.errors.confirmFxConversion);

    // 8. Rejects unsupported FX source outside allowed pair
    const badSource = validatePayUpcomingExpenseFormInput(
      {
        paymentDate: "2026-12-09",
        confirmFxConversion: true,
        fxRateToNgn: "1600",
        fxSource: "custom_manual",
        confirmedFxSnapshot: {
          currency: "USD",
          fxRateToNgn: 1600,
          fxSource: "custom_manual",
        },
      },
      context
    );
    assert.equal(badSource.valid, false);
    assert.ok(badSource.errors.fxSource);
  });

  it("filters accurately and sorts overdue and due-soon pending expenses ahead of later and settled items", () => {
    const refDate = "2026-12-09";
    const items: UpcomingExpense[] = [
      makeExpense({ id: 1, title: "Future Rent", due_date: "2026-12-28", status: "pending" }),
      makeExpense({ id: 2, title: "Paid Bill", due_date: "2026-12-02", status: "paid" }),
      makeExpense({ id: 3, title: "Overdue Utility", due_date: "2026-12-04", status: "pending" }),
      makeExpense({ id: 4, title: "Due Soon Sub", due_date: "2026-12-12", status: "pending" }),
      makeExpense({ id: 5, title: "Due Today Tax", due_date: "2026-12-09", status: "pending" }),
      makeExpense({ id: 6, title: "Skipped Gym", due_date: "2026-12-01", status: "skipped" }),
      makeExpense({ id: 7, title: "Cancelled Domain", due_date: "2026-12-10", status: "cancelled" }),
    ];

    const annotated = annotateUpcomingExpensesWithDueStatus(items, refDate);
    const counts = computeUpcomingExpenseFilterCounts(annotated);
    assert.deepEqual(counts, {
      all: 7,
      pending: 4,
      overdue: 1,
      paid: 1,
      skipped: 1,
      cancelled: 1,
    });

    const sortedAll = filterAndSortUpcomingExpenses(items, "all", refDate);
    assert.deepEqual(
      sortedAll.map((entry) => entry.expense.id),
      [3, 5, 4, 1, 2, 6, 7]
    );

    assert.deepEqual(
      filterAndSortUpcomingExpenses(items, "overdue", refDate).map(
        (e) => e.expense.id
      ),
      [3]
    );
    assert.deepEqual(
      filterAndSortUpcomingExpenses(items, "pending", refDate).map(
        (e) => e.expense.id
      ),
      [3, 5, 4, 1]
    );
    assert.deepEqual(
      filterAndSortUpcomingExpenses(items, "paid", refDate).map(
        (e) => e.expense.id
      ),
      [2]
    );
    assert.deepEqual(
      filterAndSortUpcomingExpenses(items, "skipped", refDate).map(
        (e) => e.expense.id
      ),
      [6]
    );
    assert.deepEqual(
      filterAndSortUpcomingExpenses(items, "cancelled", refDate).map(
        (e) => e.expense.id
      ),
      [7]
    );
  });

  it("reconciles monthly commitments with missing FX by returning Unavailable and never substituting rate 1", () => {
    const refDate = "2026-12-09";
    const expenses: UpcomingExpense[] = [
      makeExpense({ id: 1, amount: 20000, currency: "NGN", due_date: "2026-12-15", status: "pending" }),
      makeExpense({ id: 2, amount: 50, currency: "USD", due_date: "2026-12-20", status: "pending" }),
    ];

    const serverCommitments: MonthlyCommitmentsSummary = {
      available: true,
      month_key: "2026-12",
      include_overdue: true,
      totals_by_currency: [
        {
          currency: "NGN",
          total_amount: 20000,
          current_month_pending_amount: 20000,
          overdue_pending_amount: 0,
          expense_count: 1,
          current_month_count: 1,
          overdue_count: 0,
        },
        {
          currency: "USD",
          total_amount: 50,
          current_month_pending_amount: 50,
          overdue_pending_amount: 0,
          expense_count: 1,
          current_month_count: 1,
          overdue_count: 0,
        },
      ],
      has_multiple_currencies: true,
      display_currency: "NGN",
      converted_total_amount: null,
      conversion_unavailable: true,
      conversion_unavailable_reason: "missing_exchange_rate",
      excluded_invalid_date_count: 0,
      unavailable_reason: null,
    };

    const missingRateClient = calculateMonthlyCommitments(expenses, {
      monthKey: "2026-12",
      includeOverdue: true,
      referenceDate: refDate,
      displayCurrency: "NGN",
      getRate: () => null,
    });

    const reconciledMissing = reconcileMonthlyCommitmentsOverview({
      expenses,
      serverCommitments,
      clientCommitments: missingRateClient,
      displayCurrency: "NGN",
      referenceDate: refDate,
      hasLoadedExpenses: true,
    });

    assert.equal(reconciledMissing.conversionUnavailable, true);
    assert.equal(reconciledMissing.convertedTotalAmount, null);
    assert.equal(reconciledMissing.hasMultipleCurrencies, true);
    assert.equal(reconciledMissing.hasMissingLiveRate, true);
    assert.equal(reconciledMissing.totalsByCurrency.length, 2);

    const verifiedClient = calculateMonthlyCommitments(expenses, {
      monthKey: "2026-12",
      includeOverdue: true,
      referenceDate: refDate,
      displayCurrency: "NGN",
      getRate: (from, to) => (from === "USD" && to === "NGN" ? 1600 : null),
    });

    const reconciledVerified = reconcileMonthlyCommitmentsOverview({
      expenses,
      serverCommitments,
      clientCommitments: verifiedClient,
      displayCurrency: "NGN",
      referenceDate: refDate,
      hasLoadedExpenses: true,
    });
    assert.equal(reconciledVerified.conversionUnavailable, false);
    assert.equal(reconciledVerified.convertedTotalAmount, 100000);
  });

  it("classifies occurrence_already_settled, inactive_rule, auth_expired, and 503 schema-not-ready errors accurately", () => {
    const settled = classifyUpcomingExpenseActionError(
      new ApiError("Already settled", 409, "occurrence_already_settled"),
      "Fallback"
    );
    assert.equal(settled.kind, "already_settled");
    assert.equal(settled.shouldRefreshExpenses, true);

    const inactive = classifyUpcomingExpenseActionError(
      new ApiError("Paused rule", 409, "inactive_rule"),
      "Fallback"
    );
    assert.equal(inactive.kind, "inactive_rule");
    assert.equal(inactive.shouldRefreshExpenses, true);
    assert.match(inactive.message, /paused/i);
    assert.match(inactive.message, /cancel/i);

    const ui503 = classifyStage4UiCondition(
      {
        message: "Stage 4 schema not ready",
        status: 503,
        errorCode: "stage4_schema_not_ready",
        isReadinessError: true,
      },
      {
        status: "schema_not_ready",
        reason: "Migrations 008-010 required",
        errorCode: "stage4_schema_not_ready",
      }
    );
    assert.equal(ui503, "schema_not_ready");
  });
});

describe("Upcoming Expenses UI component rendering & integrity guards", () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage =
      createMockStorage(true);
    (globalThis as { window?: unknown }).window = {
      scrollY: 0,
      matchMedia: () => ({
        matches: false,
        media: "",
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      }),
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ goals: [], upcoming_expenses: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage =
        originalLocalStorage;
    }
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("renders UpcomingExpensesSection when Upcoming Expenses tab is active while preserving Savings Goals tab", () => {
    const savingsHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/goals-bills"] },
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            AuthProvider,
            null,
            React.createElement(
              TransactionProvider,
              null,
              React.createElement(
                Stage4Provider,
                null,
                React.createElement(GoalsAndBillsPage)
              )
            )
          )
        )
      )
    );
    assert.match(savingsHtml, /New Goal/);
    assert.match(savingsHtml, /Savings Goals/);

    const upcomingHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/goals-bills"] },
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            AuthProvider,
            null,
            React.createElement(
              TransactionProvider,
              null,
              React.createElement(
                Stage4Provider,
                null,
                React.createElement(GoalsAndBillsPage, {
                  initialTab: "upcoming-expenses",
                })
              )
            )
          )
        )
      )
    );
    assert.match(upcomingHtml, /panel-upcoming-expenses/);
    assert.match(upcomingHtml, /Add Upcoming Expense/);
    assert.match(upcomingHtml, /Advisory Until Paid/);
    assert.doesNotMatch(upcomingHtml, /Coming in Next Checkpoint/);
  });

  it("renders pending actions only on pending expenses and hides them on paid, skipped, and cancelled expenses", () => {
    const pendingExpense = makeExpense({
      id: 21,
      title: "Power Bill",
      status: "pending",
      due_date: "2026-12-08",
    });
    const pendingHtml = renderToStaticMarkup(
      React.createElement(UpcomingExpenseCard, {
        expense: pendingExpense,
        dueStatus: calculateUpcomingExpenseDueStatus(pendingExpense, "2026-12-09"),
        displayCurrency: "NGN",
        convertedDisplayAmount: 25000,
        isBusy: false,
        isSettlingThisItem: false,
        onPay: () => {},
        onEdit: () => {},
        onSkip: () => {},
        onCancel: () => {},
      })
    );
    assert.match(pendingHtml, /Pay Power Bill/);
    assert.match(pendingHtml, /Edit Power Bill/);
    assert.match(pendingHtml, /Skip Power Bill/);
    assert.match(pendingHtml, /Cancel Power Bill/);
    assert.match(pendingHtml, /Overdue by 1 day/);
    assert.match(pendingHtml, /does not reduce Safe-to-Spend until paid/);

    for (const status of ["paid", "skipped", "cancelled"] as const) {
      const settledExpense = makeExpense({
        id: 22,
        title: `Settled ${status}`,
        status,
        paid_amount_ngn: status === "paid" ? 25000 : null,
        paid_at: status === "paid" ? "2026-12-09T12:00:00.000Z" : null,
      });
      const settledHtml = renderToStaticMarkup(
        React.createElement(UpcomingExpenseCard, {
          expense: settledExpense,
          dueStatus: calculateUpcomingExpenseDueStatus(settledExpense, "2026-12-09"),
          displayCurrency: "NGN",
          convertedDisplayAmount: null,
          isBusy: false,
          isSettlingThisItem: false,
          onPay: () => {},
          onEdit: () => {},
          onSkip: () => {},
          onCancel: () => {},
        })
      );
      assert.doesNotMatch(settledHtml, new RegExp(`Pay Settled ${status}`));
      assert.doesNotMatch(settledHtml, new RegExp(`Edit Settled ${status}`));
      assert.doesNotMatch(settledHtml, new RegExp(`Skip Settled ${status}`));
      assert.doesNotMatch(settledHtml, new RegExp(`Cancel Settled ${status}`));
    }
  });

  it("requires explicit FX confirmation for foreign-currency payment and omits it for NGN payment", () => {
    const ngnExpense = makeExpense({
      id: 30,
      title: "NGN Rent",
      currency: "NGN",
      amount: 120000,
    });
    const ngnModalHtml = renderToStaticMarkup(
      React.createElement(PayUpcomingExpenseModal, {
        isOpen: true,
        expense: ngnExpense,
        isSubmitting: false,
        getVerifiedExchangeRate: () => 1,
        ensureExchangeRates: async () => {},
        onClose: () => {},
        onSubmitPayment: async () => {},
      })
    );
    assert.match(ngnModalHtml, /Confirm Expense Payment/);
    assert.match(ngnModalHtml, /NGN cash-flow expense recorded/);
    assert.doesNotMatch(ngnModalHtml, /pay-confirm-fx/);

    const usdExpense = makeExpense({
      id: 31,
      title: "USD Cloud Server",
      currency: "USD",
      amount: 40,
    });
    const usdModalHtml = renderToStaticMarkup(
      React.createElement(PayUpcomingExpenseModal, {
        isOpen: true,
        expense: usdExpense,
        isSubmitting: false,
        getVerifiedExchangeRate: () => 1600,
        ensureExchangeRates: async () => {},
        onClose: () => {},
        onSubmitPayment: async () => {},
      })
    );
    assert.match(usdModalHtml, /pay-fx-rate/);
    assert.match(usdModalHtml, /pay-fx-source/);
    assert.match(usdModalHtml, /pay-confirm-fx/);
    assert.match(usdModalHtml, /NGN Conversion Snapshot \(USD → NGN\)/);
  });

  it("renders UpcomingExpenseFormModal without delete actions and preserves recurring-link notice on edit", () => {
    const recurringOcc = makeExpense({
      id: 40,
      recurrence_rule_id: 9,
      title: "Monthly Rent",
    });
    const editHtml = renderToStaticMarkup(
      React.createElement(UpcomingExpenseFormModal, {
        isOpen: true,
        mode: "edit",
        initialExpense: recurringOcc,
        defaultCurrency: "NGN",
        isSaving: false,
        onClose: () => {},
        onCreate: async () => {},
        onUpdate: async () => {},
      })
    );
    assert.match(editHtml, /Edit Upcoming Expense/);
    assert.match(editHtml, /preserve its recurring rule link/);
    assert.doesNotMatch(editHtml, /Delete/);
  });

  it("enforces per-expense duplicate submission ref locks and Stage 4 error isolation in component source", () => {
    const payModalSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/stage4/PayUpcomingExpenseModal.tsx"),
      "utf8"
    );
    assert.match(payModalSource, /inFlightPaymentIdsRef\s*=\s*useRef<Set<number>>/);
    assert.match(payModalSource, /inFlightPaymentIdsRef\.current\.has\(expense\.id\)/);
    assert.match(payModalSource, /inFlightPaymentIdsRef\.current\.add\(expense\.id\)/);
    assert.match(payModalSource, /inFlightPaymentIdsRef\.current\.delete\(expense\.id\)/);

    const sectionSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/stage4/UpcomingExpensesSection.tsx"),
      "utf8"
    );
    assert.match(sectionSource, /inFlightActionIdsRef\s*=\s*useRef<Set<number>>/);
    assert.match(sectionSource, /classifyStage4UiCondition/);
    assert.match(sectionSource, /schema_not_ready/);
    assert.match(sectionSource, /auth_expired/);
  });
});
