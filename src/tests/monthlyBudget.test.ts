import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { resetMockStoreForTesting } from "../config/db.config.js";
import {
  DuplicateBudgetError,
  createMonthlyBudget,
  deleteMonthlyBudget,
  getMonthlyBudgets,
  normalizeCategory,
  updateMonthlyBudget,
  validateAmount,
  validateCategory,
  validateCurrency,
  validateMonthKey,
} from "../models/monthlyBudget.js";

describe("monthly budget model validation and persistence", () => {
  beforeEach(() => {
    resetMockStoreForTesting();
  });

  it("validates month keys correctly (YYYY-MM)", () => {
    assert.equal(validateMonthKey("2025-03"), true);
    assert.equal(validateMonthKey("2025-12"), true);
    assert.equal(validateMonthKey("2025-01"), true);
    assert.equal(validateMonthKey("2025-13"), false);
    assert.equal(validateMonthKey("25-03"), false);
    assert.equal(validateMonthKey("2025/03"), false);
    assert.equal(validateMonthKey(""), false);
    assert.equal(validateMonthKey(null), false);
  });

  it("validates and normalizes category identifiers", () => {
    assert.equal(validateCategory("Food"), true);
    assert.equal(validateCategory("  Housing  "), true);
    assert.equal(validateCategory("Custom  Category"), true);
    assert.equal(validateCategory(""), false);
    assert.equal(validateCategory("   "), false);
    assert.equal(validateCategory(null), false);
    assert.equal(validateCategory(123), false);
    assert.equal(validateCategory("a".repeat(101)), false);

    assert.equal(normalizeCategory("  food "), "Food");
    assert.equal(normalizeCategory("emergency   fund"), "Emergency Fund");
    assert.equal(normalizeCategory("uncategorized"), "Uncategorized");
    assert.equal(normalizeCategory("  Pet   Care "), "Pet Care");
  });

  it("validates amounts strictly", () => {
    assert.equal(validateAmount(100), true);
    assert.equal(validateAmount(0), true);
    assert.equal(validateAmount("50.25"), true);
    assert.equal(validateAmount(-10), false);
    assert.equal(validateAmount("abc"), false);
    assert.equal(validateAmount(""), false);
    assert.equal(validateAmount("   "), false);
    assert.equal(validateAmount(null), false);
    assert.equal(validateAmount(undefined), false);
    assert.equal(validateAmount(true), false);
    assert.equal(validateAmount(NaN), false);
    assert.equal(validateAmount(Infinity), false);
  });

  it("restricts currency codes to supported Cadence currencies", () => {
    assert.equal(validateCurrency("NGN"), true);
    assert.equal(validateCurrency("usd"), true);
    assert.equal(validateCurrency("EUR"), true);
    assert.equal(validateCurrency("gbp"), true);
    assert.equal(validateCurrency("JPY"), false);
    assert.equal(validateCurrency("CAD"), false);
    assert.equal(validateCurrency(""), false);
    assert.equal(validateCurrency(null), false);
  });

  it("creates, queries, updates, and deletes budgets with strict ownership and 409 duplicates", async () => {
    const created = await createMonthlyBudget(1, {
      month_key: "2026-11",
      category: "  food ",
      planned_amount: 50000.456,
      currency: "ngn",
    });

    assert.equal(created.user_id, 1);
    assert.equal(created.month_key, "2026-11");
    assert.equal(created.category, "Food");
    assert.equal(created.planned_amount, 50000.46);
    assert.equal(created.currency, "NGN");

    // Duplicate (same user, month, case-insensitive category) throws DuplicateBudgetError
    await assert.rejects(
      () =>
        createMonthlyBudget(1, {
          month_key: "2026-11",
          category: "FOOD",
          planned_amount: 10000,
        }),
      (err: unknown) => err instanceof DuplicateBudgetError && err.statusCode === 409
    );

    // Different user can create same month + category
    const otherUserBudget = await createMonthlyBudget(2, {
      month_key: "2026-11",
      category: "Food",
      planned_amount: 25000,
      currency: "USD",
    });
    assert.equal(otherUserBudget.user_id, 2);

    const user1Budgets = await getMonthlyBudgets(1, "2026-11");
    assert.equal(user1Budgets.length, 1);
    assert.equal(user1Budgets[0].id, created.id);

    // Other user cannot update user 1's budget
    const unauthorizedUpdate = await updateMonthlyBudget(2, created.id, {
      planned_amount: 999,
    });
    assert.equal(unauthorizedUpdate, null);

    // Owner updates amount and currency
    const updated = await updateMonthlyBudget(1, created.id, {
      planned_amount: 65000,
      currency: "usd",
    });
    assert.ok(updated);
    assert.equal(updated.planned_amount, 65000);
    assert.equal(updated.currency, "USD");
    assert.equal(updated.category, "Food");
    assert.equal(updated.month_key, "2026-11");

    // Other user cannot delete user 1's budget
    const unauthorizedDelete = await deleteMonthlyBudget(2, created.id);
    assert.equal(unauthorizedDelete, false);

    // Owner deletes budget
    const deleted = await deleteMonthlyBudget(1, created.id);
    assert.equal(deleted, true);

    const afterDelete = await getMonthlyBudgets(1, "2026-11");
    assert.equal(afterDelete.length, 0);
  });

  it("enforces PostgreSQL INT4 positive bounds (1..2147483647) before DB queries", async () => {
    const outOfRangeId = 2147483648;
    await assert.rejects(() => getMonthlyBudgets(outOfRangeId, "2026-11"), /Invalid user ID/i);
    await assert.rejects(() => getMonthlyBudgets(0, "2026-11"), /Invalid user ID/i);
    await assert.rejects(
      () =>
        createMonthlyBudget(outOfRangeId, {
          month_key: "2026-11",
          category: "Food",
          planned_amount: 1000,
        }),
      /Invalid user ID/i
    );
    await assert.rejects(
      () => updateMonthlyBudget(1, outOfRangeId, { planned_amount: 1000 }),
      /Invalid budget ID/i
    );
    await assert.rejects(
      () => updateMonthlyBudget(outOfRangeId, 1, { planned_amount: 1000 }),
      /Invalid user ID/i
    );
    assert.equal(await deleteMonthlyBudget(1, outOfRangeId), false);
    assert.equal(await deleteMonthlyBudget(outOfRangeId, 1), false);

    // Valid MAX_PG_INT4 boundary (2147483647) passes validation and executes cleanly
    assert.deepEqual(await getMonthlyBudgets(2147483647, "2026-11"), []);
    assert.equal(await updateMonthlyBudget(1, 2147483647, { planned_amount: 500 }), null);
    assert.equal(await deleteMonthlyBudget(1, 2147483647), false);
  });
});
