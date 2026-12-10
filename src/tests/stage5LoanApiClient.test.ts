import test from "node:test";
import assert from "node:assert/strict";
import { api, ApiError } from "../services/api.js";

test("Loan API client methods send correct requests and parse responses", async () => {
  let lastFetchUrl = "";
  let lastFetchInit: RequestInit | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    lastFetchUrl = String(input);
    lastFetchInit = init;
    const url = lastFetchUrl;

    if (url.includes("/loans?")) {
      return new Response(
        JSON.stringify({
          loans: [
            {
              loan: {
                id: 1,
                user_id: 10,
                loan_type: "received",
                counterparty_name: "Bank ABC",
                principal_amount: 500000,
                currency: "NGN",
                interest_rate: 0,
                start_date: "2026-12-01",
                due_date: null,
                status: "active",
                notes: null,
                created_at: "2026-12-01T00:00:00Z",
                updated_at: "2026-12-01T00:00:00Z",
              },
              balance: {
                principal_amount: 500000,
                total_principal_repaid: 0,
                total_interest_paid: 0,
                outstanding_principal: 500000,
                is_fully_repaid: false,
                repayment_count: 0,
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url.endsWith("/loans") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          loan: {
            id: 2,
            user_id: 10,
            loan_type: body.loan_type,
            counterparty_name: body.counterparty_name ?? null,
            principal_amount: body.principal_amount,
            currency: body.currency ?? "NGN",
            interest_rate: body.interest_rate ?? 0,
            start_date: body.start_date ?? "2026-12-01",
            due_date: body.due_date ?? null,
            status: "active",
            notes: body.notes ?? null,
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
          balance: {
            principal_amount: body.principal_amount,
            total_principal_repaid: 0,
            total_interest_paid: 0,
            outstanding_principal: body.principal_amount,
            is_fully_repaid: false,
            repayment_count: 0,
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      );
    }

    if (url.includes("/loans/2") && (!init?.method || init.method === "GET")) {
      return new Response(
        JSON.stringify({
          loan: {
            id: 2,
            user_id: 10,
            loan_type: "given",
            counterparty_name: "Friend",
            principal_amount: 100000,
            currency: "NGN",
            interest_rate: 5,
            start_date: "2026-12-01",
            due_date: "2027-01-01",
            status: "active",
            notes: "Test",
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
          balance: {
            principal_amount: 100000,
            total_principal_repaid: 50000,
            total_interest_paid: 2000,
            outstanding_principal: 50000,
            is_fully_repaid: false,
            repayment_count: 1,
          },
          repayments: [
            {
              id: 1,
              loan_id: 2,
              user_id: 10,
              amount: 52000,
              principal_portion: 50000,
              interest_portion: 2000,
              currency: "NGN",
              occurred_on: "2026-12-05",
              note: null,
              linked_transaction_id: null,
              linked_tx_type: null,
              is_reversed: false,
              reversed_repayment_id: null,
              reversed_entry_type: null,
              fx_rate_to_ngn: null,
              converted_amount_ngn: null,
              fx_source: null,
              fx_captured_at: null,
              created_at: "2026-12-05T00:00:00Z",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url.includes("/loans/2") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          loan: {
            id: 2,
            user_id: 10,
            loan_type: "given",
            counterparty_name: body.counterparty_name ?? "Friend",
            principal_amount: 100000,
            currency: "NGN",
            interest_rate: 5,
            start_date: "2026-12-01",
            due_date: body.due_date ?? "2027-01-01",
            status: body.status ?? "active",
            notes: body.notes ?? "Test",
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
          balance: {
            principal_amount: 100000,
            total_principal_repaid: 50000,
            total_interest_paid: 2000,
            outstanding_principal: 50000,
            is_fully_repaid: false,
            repayment_count: 1,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url.endsWith("/repayments") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          repayment: {
            id: 5,
            loan_id: 2,
            user_id: 10,
            amount: body.amount,
            principal_portion: body.principal_portion,
            interest_portion: body.interest_portion,
            currency: "NGN",
            occurred_on: body.occurred_on ?? "2026-12-08",
            note: body.note ?? null,
            linked_transaction_id: null,
            linked_tx_type: null,
            is_reversed: false,
            reversed_repayment_id: null,
            reversed_entry_type: null,
            fx_rate_to_ngn: null,
            converted_amount_ngn: null,
            fx_source: null,
            fx_captured_at: null,
            created_at: "2026-12-08T00:00:00Z",
          },
          loan: {
            id: 2,
            user_id: 10,
            loan_type: "given",
            counterparty_name: "Friend",
            principal_amount: 100000,
            currency: "NGN",
            interest_rate: 5,
            start_date: "2026-12-01",
            due_date: "2027-01-01",
            status: "active",
            notes: "Test",
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
          balance: {
            principal_amount: 100000,
            total_principal_repaid: 100000,
            total_interest_paid: 2000,
            outstanding_principal: 0,
            is_fully_repaid: true,
            repayment_count: 2,
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      );
    }

    if (url.includes("/reverse") && init?.method === "POST") {
      return new Response(
        JSON.stringify({
          reversal: {
            id: 6,
            loan_id: 2,
            user_id: 10,
            amount: 50000,
            principal_portion: 50000,
            interest_portion: 0,
            currency: "NGN",
            occurred_on: "2026-12-09",
            note: "Reversal",
            linked_transaction_id: null,
            linked_tx_type: null,
            is_reversed: true,
            reversed_repayment_id: 5,
            reversed_entry_type: "reversal",
            fx_rate_to_ngn: null,
            converted_amount_ngn: null,
            fx_source: null,
            fx_captured_at: null,
            created_at: "2026-12-09T00:00:00Z",
          },
          loan: {
            id: 2,
            user_id: 10,
            loan_type: "given",
            counterparty_name: "Friend",
            principal_amount: 100000,
            currency: "NGN",
            interest_rate: 5,
            start_date: "2026-12-01",
            due_date: "2027-01-01",
            status: "active",
            notes: "Test",
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
          },
          balance: {
            principal_amount: 100000,
            total_principal_repaid: 50000,
            total_interest_paid: 2000,
            outstanding_principal: 50000,
            is_fully_repaid: false,
            repayment_count: 1,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  // 1. Get loans with filters
  const list = await api.getLoans({ loan_type: "received", status: "active" });
  assert.equal(list.length, 1);
  assert.equal(list[0].loan.loan_type, "received");
  assert.match(lastFetchUrl, /\/api\/loans\?loan_type=received&status=active/);

  // 2. Quick loan creation
  const createdQuick = await api.createLoan({
    loan_type: "given",
    principal_amount: 75000,
  });
  assert.equal(createdQuick.loan.loan_type, "given");
  assert.equal(createdQuick.loan.principal_amount, 75000);
  assert.equal(lastFetchUrl, "/api/loans");
  assert.equal(lastFetchInit?.method, "POST");

  // 3. Get loan detail
  const detail = await api.getLoanDetail(2);
  assert.equal(detail.loan.id, 2);
  assert.equal(detail.repayments.length, 1);
  assert.match(lastFetchUrl, /\/api\/loans\/2/);

  // 4. Update loan
  const updated = await api.updateLoan(2, { notes: "Updated notes" });
  assert.equal(updated.loan.notes, "Updated notes");
  assert.equal(lastFetchInit?.method, "PATCH");

  // 5. Create repayment
  const repaymentResult = await api.createRepayment(2, {
    amount: 50000,
    principal_portion: 50000,
    interest_portion: 0,
  });
  assert.equal(repaymentResult.balance.is_fully_repaid, true);
  assert.match(lastFetchUrl, /\/api\/loans\/2\/repayments/);

  // 6. Reverse repayment
  const reverseResult = await api.reverseRepayment(2, 5);
  assert.equal(reverseResult.reversal.is_reversed, true);
  assert.match(lastFetchUrl, /\/api\/loans\/2\/repayments\/5\/reverse/);
});

test("Loan API client handles error responses and status preservation", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        message: "Cannot record repayment on a settled loan.",
        error_code: "loan_already_settled",
      }),
      { status: 409, headers: { "content-type": "application/json" } }
    )) as typeof fetch;

  await assert.rejects(
    () =>
      api.createRepayment(1, {
        amount: 1000,
        principal_portion: 1000,
        interest_portion: 0,
      }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 409 &&
      err.errorCode === "loan_already_settled" &&
      err.message === "Cannot record repayment on a settled loan."
  );
});
