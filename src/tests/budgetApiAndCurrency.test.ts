import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError, api } from "../services/api.js";
import { lookupCachedExchangeRate } from "../context/TransactionContext.js";
import { calculateMonthlyBudgetSummary } from "../utils/budgetPlan.js";
import { MonthlyBudget, Transaction } from "../types/index.js";

const originalFetch = globalThis.fetch;
const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

function createMockStorage(token: string | null): Storage {
  const store = new Map<string, string>();
  if (token) {
    store.set("user", JSON.stringify({ id: 1, email: "user@example.com", token }));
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

describe("Stage 3C Checkpoint 2 — API service & currency lookup infrastructure", () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = createMockStorage("test-jwt-token");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
    }
  });

  describe("Budget API client methods", () => {
    it("sends GET /api/budgets?month=YYYY-MM with auth header and returns budgets", async () => {
      let capturedUrl = "";
      let capturedInit: RequestInit | undefined;
      const sampleBudgets: MonthlyBudget[] = [
        {
          id: 1,
          user_id: 1,
          month_key: "2026-11",
          category: "Food",
          planned_amount: 50000,
          currency: "NGN",
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
      ];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedInit = init;
        return new Response(JSON.stringify({ budgets: sampleBudgets }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const result = await api.getMonthlyBudgets("2026-11");
      assert.equal(capturedUrl, "/api/budgets?month=2026-11");
      assert.equal(capturedInit?.method, "GET");
      assert.deepEqual(capturedInit?.headers, {
        Authorization: "Bearer test-jwt-token",
      });
      assert.deepEqual(result, sampleBudgets);
    });

    it("sends POST /api/budgets with payload and auth/content-type headers", async () => {
      let capturedUrl = "";
      let capturedInit: RequestInit | undefined;
      const created: MonthlyBudget = {
        id: 7,
        user_id: 1,
        month_key: "2026-11",
        category: "Housing",
        planned_amount: 120000,
        currency: "NGN",
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-01T00:00:00.000Z",
      };

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedInit = init;
        return new Response(JSON.stringify({ budget: created }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const payload = {
        month_key: "2026-11",
        category: "Housing",
        planned_amount: 120000,
        currency: "NGN" as const,
      };
      const result = await api.createMonthlyBudget(payload);
      assert.equal(capturedUrl, "/api/budgets");
      assert.equal(capturedInit?.method, "POST");
      assert.deepEqual(capturedInit?.headers, {
        "Content-Type": "application/json",
        Authorization: "Bearer test-jwt-token",
      });
      assert.deepEqual(JSON.parse(String(capturedInit?.body)), payload);
      assert.deepEqual(result, created);
    });

    it("sends PUT /api/budgets/:id and DELETE /api/budgets/:id accurately", async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (init?.method === "PUT") {
          return new Response(
            JSON.stringify({
              budget: {
                id: 7,
                user_id: 1,
                month_key: "2026-11",
                category: "Housing",
                planned_amount: 150000,
                currency: "USD",
                created_at: "2026-11-01T00:00:00.000Z",
                updated_at: "2026-11-02T00:00:00.000Z",
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ message: "Monthly budget deleted successfully" }),
          { status: 200 }
        );
      }) as typeof fetch;

      const updated = await api.updateMonthlyBudget(7, {
        planned_amount: 150000,
        currency: "USD",
      });
      assert.equal(calls[0].url, "/api/budgets/7");
      assert.equal(calls[0].init?.method, "PUT");
      assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
        planned_amount: 150000,
        currency: "USD",
      });
      assert.equal(updated.planned_amount, 150000);

      const deleted = await api.deleteMonthlyBudget(7);
      assert.equal(calls[1].url, "/api/budgets/7");
      assert.equal(calls[1].init?.method, "DELETE");
      assert.deepEqual(calls[1].init?.headers, {
        Authorization: "Bearer test-jwt-token",
      });
      assert.equal(deleted.message, "Monthly budget deleted successfully");
    });

    it("surfaces JSON (e.g. 409) and non-JSON error responses cleanly via ApiError", async () => {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            message: 'A budget for category "Food" in 2026-11 already exists',
          }),
          { status: 409 }
        )) as typeof fetch;

      await assert.rejects(
        () =>
          api.createMonthlyBudget({
            month_key: "2026-11",
            category: "Food",
            planned_amount: 500,
            currency: "NGN",
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 409 &&
          err.message.includes("already exists")
      );

      globalThis.fetch = (async () =>
        new Response("Bad Gateway", { status: 502 })) as typeof fetch;

      await assert.rejects(
        () => api.getMonthlyBudgets("2026-11"),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 502 &&
          err.message === "Bad Gateway"
      );

      globalThis.fetch = (async () =>
        new Response("<html><body>500 Error</body></html>", {
          status: 500,
        })) as typeof fetch;

      await assert.rejects(
        () => api.deleteMonthlyBudget(1),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 500 &&
          err.message === "Failed to delete monthly budget"
      );
    });

    it("preserves existing transaction API methods without regression", async () => {
      const tx: Transaction = {
        id: "1",
        user_id: "1",
        type: "expense",
        category: "Food",
        amount: 2500,
        date: "2026-11-26",
        description: "Lunch",
        created_at: "2026-11-26T10:00:00.000Z",
        updated_at: "2026-11-26T10:00:00.000Z",
      };

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          return new Response(JSON.stringify(tx), { status: 201 });
        }
        assert.equal(String(input), "/api/transactions/1");
        return new Response(JSON.stringify([tx]), { status: 200 });
      }) as typeof fetch;

      const list = await api.getTransactions(1);
      assert.equal(list.length, 1);
      assert.equal(list[0].category, "Food");

      const created = await api.createTransaction({
        user_id: "1",
        type: "expense",
        category: "Food",
        amount: 2500,
        date: "2026-11-26",
        description: "Lunch",
      });
      assert.equal(created.amount, 2500);
    });
  });

  describe("Synchronous currency rate lookup", () => {
    it("returns 1 for identical currencies and valid positive rates when cached", () => {
      const cache = {
        NGN: { USD: 0.00065, EUR: 0.0006, GBP: 0.00051 },
        USD: { NGN: 1540 },
      };

      assert.equal(lookupCachedExchangeRate(cache, "NGN", "NGN"), 1);
      assert.equal(lookupCachedExchangeRate(cache, " usd ", "USD"), 1);
      assert.equal(lookupCachedExchangeRate(cache, "NGN", "USD"), 0.00065);
      assert.equal(lookupCachedExchangeRate(cache, "usd", "ngn"), 1540);
    });

    it("returns null for missing, invalid, zero, or negative rates without assuming 1", () => {
      const cache = {
        NGN: {
          USD: 0,
          EUR: -0.5,
          GBP: Number.NaN,
          CAD: Number.POSITIVE_INFINITY,
        },
      };

      assert.equal(lookupCachedExchangeRate(cache, "NGN", "USD"), null);
      assert.equal(lookupCachedExchangeRate(cache, "NGN", "EUR"), null);
      assert.equal(lookupCachedExchangeRate(cache, "NGN", "GBP"), null);
      assert.equal(lookupCachedExchangeRate(cache, "NGN", "CAD"), null);
      assert.equal(lookupCachedExchangeRate(cache, "EUR", "NGN"), null);
      assert.equal(lookupCachedExchangeRate(cache, "", "NGN"), null);
      assert.equal(
        lookupCachedExchangeRate(cache, null as unknown as string, "NGN"),
        null
      );
    });

    it("integrates cleanly with calculateMonthlyBudgetSummary to distinguish missing vs available rates", () => {
      const budgets: MonthlyBudget[] = [
        {
          id: 1,
          user_id: 1,
          month_key: "2026-11",
          category: "Housing",
          planned_amount: 100,
          currency: "USD",
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
      ];
      const transactions: Partial<Transaction>[] = [
        {
          id: "1",
          type: "expense",
          category: "Housing",
          amount: 75000,
          date: "2026-11-10",
        },
      ];

      const missingCache = {};
      const unavailableSummary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets,
        transactions,
        displayCurrency: "NGN",
        getRate: (from, to) => lookupCachedExchangeRate(missingCache, from, to),
      });
      assert.equal(unavailableSummary.hasUnavailableConversion, true);
      assert.equal(unavailableSummary.totalPlanned, null);

      const populatedCache = { USD: { NGN: 1500 } };
      const availableSummary = calculateMonthlyBudgetSummary({
        monthKey: "2026-11",
        budgets,
        transactions,
        displayCurrency: "NGN",
        getRate: (from, to) => lookupCachedExchangeRate(populatedCache, from, to),
      });
      assert.equal(availableSummary.hasUnavailableConversion, false);
      assert.equal(availableSummary.totalPlanned, 150000);
      assert.equal(availableSummary.totalActualSpending, 75000);
      assert.equal(availableSummary.remainingBudget, 75000);
      assert.equal(availableSummary.overallUtilization, 50);
    });
  });
});
