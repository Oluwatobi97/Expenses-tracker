import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import {
  MIGRATION_ADVISORY_LOCK_ID,
  computeChecksum,
  runMigrations,
  QueryClientLike,
} from "../db/migrate.js";

function createFakeMigrationClient(options: {
  existingSchema?: {
    hasUsers?: boolean;
    usersActiveExists?: boolean;
    hasTransactions?: boolean;
    transactionsDateType?: string;
    hasNotifications?: boolean;
    hasUserLimits?: boolean;
  };
  failOnSqlSubstring?: string;
} = {}) {
  const executedSql: string[] = [];
  const appliedRows = new Map<string, string>();
  let lockCount = 0;
  let unlockCount = 0;
  let beginCount = 0;
  let commitCount = 0;
  let rollbackCount = 0;
  let pendingInsert: { version: string; checksum: string } | null = null;
  let inTx = false;

  const existing = options.existingSchema ?? {};

  const client: QueryClientLike = {
    async query(sql: string, params: any[] = []) {
      const normalized = sql.replace(/\s+/g, " ").trim();
      const upper = normalized.toUpperCase();
      executedSql.push(normalized);

      if (upper.startsWith("SELECT PG_ADVISORY_LOCK")) {
        assert.equal(params[0], MIGRATION_ADVISORY_LOCK_ID);
        lockCount++;
        return { rows: [{ pg_advisory_lock: "" }], rowCount: 1 };
      }

      if (upper.startsWith("SELECT PG_ADVISORY_UNLOCK")) {
        assert.equal(params[0], MIGRATION_ADVISORY_LOCK_ID);
        unlockCount++;
        return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
      }

      if (upper === "BEGIN") {
        inTx = true;
        beginCount++;
        pendingInsert = null;
        return { rows: [], rowCount: 0 };
      }

      if (upper === "COMMIT") {
        if (pendingInsert) {
          appliedRows.set(pendingInsert.version, pendingInsert.checksum);
          pendingInsert = null;
        }
        inTx = false;
        commitCount++;
        return { rows: [], rowCount: 0 };
      }

      if (upper === "ROLLBACK") {
        pendingInsert = null;
        inTx = false;
        rollbackCount++;
        return { rows: [], rowCount: 0 };
      }

      if (upper.startsWith("CREATE TABLE IF NOT EXISTS SCHEMA_MIGRATIONS")) {
        return { rows: [], rowCount: 0 };
      }

      if (upper.startsWith("SELECT VERSION, CHECKSUM FROM SCHEMA_MIGRATIONS")) {
        return {
          rows: Array.from(appliedRows.entries()).map(([version, checksum]) => ({
            version,
            checksum,
          })),
          rowCount: appliedRows.size,
        };
      }

      if (upper.includes("FROM INFORMATION_SCHEMA.TABLES")) {
        const tables: Array<{ table_name: string }> = [];
        if (existing.hasUsers) tables.push({ table_name: "users" });
        if (existing.hasTransactions) tables.push({ table_name: "transactions" });
        if (existing.hasNotifications) tables.push({ table_name: "notifications" });
        if (existing.hasUserLimits) tables.push({ table_name: "user_limits" });
        tables.push({ table_name: "schema_migrations" });
        return { rows: tables, rowCount: tables.length };
      }

      if (upper.includes("FROM INFORMATION_SCHEMA.COLUMNS")) {
        const cols: Array<{ table_name: string; column_name: string; data_type: string }> = [];
        if (existing.usersActiveExists) {
          cols.push({ table_name: "users", column_name: "active", data_type: "boolean" });
        }
        if (existing.hasTransactions && existing.transactionsDateType) {
          cols.push({
            table_name: "transactions",
            column_name: "date",
            data_type: existing.transactionsDateType,
          });
        }
        return { rows: cols, rowCount: cols.length };
      }

      if (upper.startsWith("INSERT INTO SCHEMA_MIGRATIONS")) {
        const version = String(params[0]);
        const checksum = String(params[1]);
        if (inTx) {
          pendingInsert = { version, checksum };
        } else {
          appliedRows.set(version, checksum);
        }
        return { rows: [], rowCount: 1 };
      }

      if (options.failOnSqlSubstring && normalized.includes(options.failOnSqlSubstring)) {
        throw new Error("Simulated SQL migration failure");
      }

      return { rows: [], rowCount: 0 };
    },
  };

  return {
    client,
    getState: () => ({
      executedSql,
      appliedRows: new Map(appliedRows),
      lockCount,
      unlockCount,
      beginCount,
      commitCount,
      rollbackCount,
    }),
  };
}

describe("migration runner infrastructure", () => {
  const silentLogger = {
    log: () => {},
    warn: () => {},
    error: () => {},
  };

  it("baselines 001, 003-005 on verified existing schema, excludes 002, and runs 006 and 007 in order", async () => {
    const fake = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        hasNotifications: true,
        hasUserLimits: true,
      },
    });

    const result = await runMigrations({
      client: fake.client,
      migrationsDir: path.join(process.cwd(), "src", "db", "migrations"),
      logger: silentLogger,
    });

    assert.deepEqual(result.baselined, [
      "001_initial_schema.sql",
      "003_add_active_to_users.sql",
      "004_create_notifications_table.sql",
      "005_create_user_limits_table.sql",
    ]);
    assert.deepEqual(result.skipped, ["002_fix_timestamp.sql"]);
    assert.deepEqual(result.applied, [
      "006_add_category_to_transactions.sql",
      "007_create_monthly_budgets_table.sql",
    ]);

    const state = fake.getState();
    assert.equal(state.lockCount, 1);
    assert.equal(state.unlockCount, 1);
    assert.equal(state.beginCount, 2);
    assert.equal(state.commitCount, 2);
    assert.equal(state.rollbackCount, 0);
    assert.equal(
      state.executedSql.some((s) => s.includes("TYPE BIGINT")),
      false
    );
    assert.equal(
      state.appliedRows.get("002_fix_timestamp.sql"),
      "skipped:non-bigint-date-schema"
    );
  });

  it("is idempotent on subsequent runs and rejects checksum drift", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-mig-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "006_test.sql"), "SELECT 1;");
      const fake = createFakeMigrationClient();

      const first = await runMigrations({
        client: fake.client,
        migrationsDir: tmpDir,
        logger: silentLogger,
      });
      assert.deepEqual(first.applied, ["006_test.sql"]);

      // Second run should be a no-op
      const second = await runMigrations({
        client: fake.client,
        migrationsDir: tmpDir,
        logger: silentLogger,
      });
      assert.deepEqual(second.applied, []);

      // Modifying already-applied migration must fail checksum verification
      fs.writeFileSync(path.join(tmpDir, "006_test.sql"), "SELECT 2;");
      await assert.rejects(
        () =>
          runMigrations({
            client: fake.client,
            migrationsDir: tmpDir,
            logger: silentLogger,
          }),
        /checksum mismatch/i
      );

      assert.equal(fake.getState().unlockCount, 3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rolls back transaction and releases advisory lock when a migration fails", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-mig-fail-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "006_ok.sql"), "CREATE TABLE ok_tbl (id INT);");
      fs.writeFileSync(path.join(tmpDir, "007_bad.sql"), "CREATE TABLE bad_tbl (id INT);");
      fs.writeFileSync(path.join(tmpDir, "008_after.sql"), "CREATE TABLE after_tbl (id INT);");

      const fake = createFakeMigrationClient({ failOnSqlSubstring: "bad_tbl" });

      await assert.rejects(
        () =>
          runMigrations({
            client: fake.client,
            migrationsDir: tmpDir,
            logger: silentLogger,
          }),
        /Simulated SQL migration failure/
      );

      const state = fake.getState();
      assert.equal(state.lockCount, 1);
      assert.equal(state.unlockCount, 1);
      assert.equal(state.commitCount, 1); // 006 committed
      assert.equal(state.rollbackCount, 1); // 007 rolled back
      assert.equal(state.appliedRows.has("006_ok.sql"), true);
      assert.equal(state.appliedRows.has("007_bad.sql"), false);
      assert.equal(state.appliedRows.has("008_after.sql"), false);
      assert.equal(
        computeChecksum("CREATE TABLE ok_tbl (id INT);"),
        state.appliedRows.get("006_ok.sql")
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
