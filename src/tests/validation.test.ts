import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateCreateBudgetPayload,
  validateRegisterPayload,
  validateTransactionPayload,
  validateUpdateBudgetPayload,
  validateUserLimitPayload,
} from "../utils/validation.js";

describe("validation utilities", () => {
  describe("validateTransactionPayload", () => {
    it("accepts a valid transaction and normalizes amount & description", () => {
      const result = validateTransactionPayload({
        type: "expense",
        amount: "125.456",
        date: "2025-03-10",
        description: "  Groceries  ",
      });

      assert.equal(result.valid, true);
      assert.deepEqual(result.data, {
        type: "expense",
        amount: 125.46,
        date: "2025-03-10",
        description: "Groceries",
      });
    });

    it("normalizes valid categories and leaves omitted category undefined", () => {
      const withCategory = validateTransactionPayload({
        type: "expense",
        amount: 40,
        date: "2026-11-25",
        description: "Lunch",
        category: "  food ",
      });
      assert.equal(withCategory.valid, true);
      assert.equal(withCategory.data?.category, "Food");

      const customCategory = validateTransactionPayload({
        type: "expense",
        amount: 40,
        date: "2026-11-25",
        description: "Vet",
        category: "  Pet   Care ",
      });
      assert.equal(customCategory.valid, true);
      assert.equal(customCategory.data?.category, "Pet Care");

      const omittedCategory = validateTransactionPayload({
        type: "expense",
        amount: 40,
        date: "2026-11-25",
        description: "Coffee",
      });
      assert.equal(omittedCategory.valid, true);
      assert.equal(omittedCategory.data?.category, undefined);
    });

    it("rejects explicitly invalid categories", () => {
      for (const badCategory of ["", "   ", null, 123, "x".repeat(101)]) {
        const result = validateTransactionPayload({
          type: "expense",
          amount: 20,
          description: "Test",
          category: badCategory,
        });
        assert.equal(result.valid, false);
      }
    });

    it("defaults missing date to YYYY-MM-DD", () => {
      const result = validateTransactionPayload({
        type: "income",
        amount: 500,
        description: "Salary",
      });

      assert.equal(result.valid, true);
      assert.match(result.data?.date || "", /^\d{4}-\d{2}-\d{2}$/);
    });

    it("rejects invalid transaction types", () => {
      const result = validateTransactionPayload({
        type: "transfer",
        amount: 100,
        description: "Test",
      });

      assert.equal(result.valid, false);
    });

    it("rejects zero, negative, and NaN amounts", () => {
      for (const badAmount of [0, -10, "abc", Number.NaN, Infinity]) {
        const result = validateTransactionPayload({
          type: "expense",
          amount: badAmount,
          description: "Test",
        });
        assert.equal(result.valid, false);
      }
    });

    it("rejects empty or oversized descriptions", () => {
      assert.equal(
        validateTransactionPayload({
          type: "expense",
          amount: 10,
          description: "   ",
        }).valid,
        false
      );

      assert.equal(
        validateTransactionPayload({
          type: "expense",
          amount: 10,
          description: "a".repeat(501),
        }).valid,
        false
      );
    });

    it("rejects invalid dates", () => {
      assert.equal(
        validateTransactionPayload({
          type: "expense",
          amount: 10,
          date: "invalid-date",
          description: "Test",
        }).valid,
        false
      );
    });
  });

  describe("validateCreateBudgetPayload & validateUpdateBudgetPayload", () => {
    it("validates create budget payload and defaults currency to NGN", () => {
      const res = validateCreateBudgetPayload({
        month_key: "2026-11",
        category: "  food ",
        planned_amount: "1200.555",
      });
      assert.equal(res.valid, true);
      assert.deepEqual(res.data, {
        month_key: "2026-11",
        category: "Food",
        planned_amount: 1200.56,
        currency: "NGN",
      });
    });

    it("rejects invalid create budget payloads", () => {
      assert.equal(
        validateCreateBudgetPayload({
          month_key: "2026-13",
          category: "Food",
          planned_amount: 100,
        }).valid,
        false
      );
      assert.equal(
        validateCreateBudgetPayload({
          month_key: "2026-11",
          category: "",
          planned_amount: 100,
        }).valid,
        false
      );
      assert.equal(
        validateCreateBudgetPayload({
          month_key: "2026-11",
          category: "Food",
          planned_amount: -5,
        }).valid,
        false
      );
      assert.equal(
        validateCreateBudgetPayload({
          month_key: "2026-11",
          category: "Food",
          planned_amount: 100,
          currency: "JPY",
        }).valid,
        false
      );
    });

    it("validates update budget payload and blocks immutable fields", () => {
      const validAmount = validateUpdateBudgetPayload({ planned_amount: 0 });
      assert.equal(validAmount.valid, true);
      assert.deepEqual(validAmount.data, { planned_amount: 0 });

      const validBoth = validateUpdateBudgetPayload({
        planned_amount: 2500.5,
        currency: "gbp",
      });
      assert.equal(validBoth.valid, true);
      assert.deepEqual(validBoth.data, {
        planned_amount: 2500.5,
        currency: "GBP",
      });

      assert.equal(validateUpdateBudgetPayload({}).valid, false);
      assert.equal(
        validateUpdateBudgetPayload({
          planned_amount: 100,
          category: "Housing",
        }).valid,
        false
      );
      assert.equal(
        validateUpdateBudgetPayload({
          planned_amount: 100,
          month_key: "2026-12",
        }).valid,
        false
      );
      assert.equal(
        validateUpdateBudgetPayload({
          planned_amount: 100,
          user_id: 99,
        }).valid,
        false
      );
      assert.equal(
        validateUpdateBudgetPayload({ planned_amount: -1 }).valid,
        false
      );
      assert.equal(
        validateUpdateBudgetPayload({ currency: "BTC" }).valid,
        false
      );
    });
  });

  describe("validateUserLimitPayload", () => {
    it("accepts valid limits and null disabled limits", () => {
      const result = validateUserLimitPayload({
        daily_limit: 5000.129,
        monthly_limit: null,
        daily_limit_enabled: true,
        monthly_limit_enabled: false,
      });

      assert.equal(result.valid, true);
      assert.deepEqual(result.data, {
        daily_limit: 5000.13,
        monthly_limit: null,
        daily_limit_enabled: true,
        monthly_limit_enabled: false,
      });
    });

    it("rejects negative or non-numeric limits", () => {
      assert.equal(
        validateUserLimitPayload({
          daily_limit: -1,
          monthly_limit: 100,
          daily_limit_enabled: true,
          monthly_limit_enabled: true,
        }).valid,
        false
      );

      assert.equal(
        validateUserLimitPayload({
          daily_limit: "nope",
          monthly_limit: 100,
          daily_limit_enabled: true,
          monthly_limit_enabled: true,
        }).valid,
        false
      );
    });
  });

  describe("validateRegisterPayload", () => {
    it("accepts valid registration with username or name", () => {
      const res1 = validateRegisterPayload({
        username: "alice",
        email: "alice@example.com",
        password: "password123",
      });
      assert.equal(res1.valid, true);
      assert.equal(res1.data?.name, "alice");

      const res2 = validateRegisterPayload({
        name: "bob",
        email: "bob@example.com",
        password: "password123",
      });
      assert.equal(res2.valid, true);
      assert.equal(res2.data?.name, "bob");
    });

    it("rejects invalid emails and short passwords", () => {
      assert.equal(
        validateRegisterPayload({
          username: "alice",
          email: "bad-email",
          password: "password123",
        }).valid,
        false
      );

      assert.equal(
        validateRegisterPayload({
          username: "alice",
          email: "alice@example.com",
          password: "123",
        }).valid,
        false
      );
    });
  });
});
