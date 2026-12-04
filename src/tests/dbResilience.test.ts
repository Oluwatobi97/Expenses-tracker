import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  attachResilientPoolRetry,
  isTransientConnectionError,
  resolveSslConfig,
} from "../config/db.config.js";

describe("database pool resilience", () => {
  it("detects transient connection timeouts, ECONNRESET, and nested cause errors", () => {
    const nested = Object.assign(
      new Error("Connection terminated due to connection timeout"),
      { cause: new Error("Connection terminated unexpectedly") }
    );
    assert.equal(isTransientConnectionError(nested), true);

    const reset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    });
    assert.equal(isTransientConnectionError(reset), true);

    const pgStarting = Object.assign(new Error("the database system is starting up"), {
      code: "57P03",
    });
    assert.equal(isTransientConnectionError(pgStarting), true);

    const uniqueViolation = Object.assign(new Error("duplicate key"), {
      code: "23505",
    });
    assert.equal(isTransientConnectionError(uniqueViolation), false);
    assert.equal(isTransientConnectionError(new Error("Invalid SQL syntax")), false);
  });

  it("retries transient query and connect errors and recovers without failing", async () => {
    let queryAttempts = 0;
    let connectAttempts = 0;

    const fakePool = attachResilientPoolRetry(
      {
        async query(_sql: string) {
          queryAttempts += 1;
          if (queryAttempts < 3) {
            throw Object.assign(
              new Error("Connection terminated due to connection timeout"),
              { cause: new Error("Connection terminated unexpectedly") }
            );
          }
          return { rows: [{ id: 1 }], rowCount: 1 };
        },
        async connect() {
          connectAttempts += 1;
          if (connectAttempts === 1) {
            throw Object.assign(new Error("read ECONNRESET"), {
              code: "ECONNRESET",
            });
          }
          return {
            query: async () => ({ rows: [], rowCount: 0 }),
            release: () => {},
          };
        },
      } as any,
      [1, 1]
    );

    const res = await fakePool.query("SELECT * FROM users WHERE email = $1", [
      "a@b.com",
    ]);
    assert.equal(queryAttempts, 3);
    assert.deepEqual(res.rows, [{ id: 1 }]);

    const client = await fakePool.connect();
    assert.equal(connectAttempts, 2);
    assert.equal(typeof client.release, "function");
  });

  it("does not retry non-transient SQL errors", async () => {
    let attempts = 0;
    const fakePool = attachResilientPoolRetry(
      {
        async query() {
          attempts += 1;
          throw Object.assign(new Error("duplicate key value"), { code: "23505" });
        },
        async connect() {
          throw Object.assign(new Error("password authentication failed"), {
            code: "28P01",
          });
        },
      } as any,
      [1, 1]
    );

    await assert.rejects(() => fakePool.query("INSERT INTO users ..."), {
      code: "23505",
    });
    assert.equal(attempts, 1);

    await assert.rejects(() => fakePool.connect(), { code: "28P01" });
  });

  it("enables SSL automatically for Neon or sslmode=require URLs unless SSL_ENABLED=false", () => {
    const prevSsl = process.env.SSL_ENABLED;
    const prevEnv = process.env.NODE_ENV;
    try {
      delete process.env.SSL_ENABLED;
      process.env.NODE_ENV = "development";

      assert.deepEqual(
        resolveSslConfig("postgresql://user:pass@ep-cool-pooler.us-east-2.aws.neon.tech/neondb"),
        { rejectUnauthorized: false }
      );
      assert.deepEqual(
        resolveSslConfig("postgresql://user:pass@localhost:5432/cadence?sslmode=require"),
        { rejectUnauthorized: false }
      );
      assert.equal(
        resolveSslConfig("postgresql://user:pass@localhost:5432/cadence"),
        undefined
      );

      process.env.SSL_ENABLED = "false";
      assert.equal(
        resolveSslConfig("postgresql://user:pass@ep-cool-pooler.us-east-2.aws.neon.tech/neondb"),
        false
      );
    } finally {
      if (prevSsl === undefined) delete process.env.SSL_ENABLED;
      else process.env.SSL_ENABLED = prevSsl;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }
  });
});
