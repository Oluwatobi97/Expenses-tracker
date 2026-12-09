process.env.DISABLE_AUTO_LISTEN = "true";

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import {
  MIGRATION_ADVISORY_LOCK_ID,
  SchemaVerificationResult,
  computeChecksum,
  listMigrationFiles,
  runMigrations,
  verifyDatabaseSchema,
  QueryClientLike,
} from "../db/migrate.js";
import { verifyProductionSchemaReadiness } from "../server.js";

function createFakeMigrationClient(options: {
  existingSchema?: {
    hasUsers?: boolean;
    usersActiveExists?: boolean;
    hasTransactions?: boolean;
    transactionsDateType?: string;
    transactionsCategoryExists?: boolean;
    transactionsUserIdNotNull?: boolean;
    transactionsHasIdUserUnique?: boolean;
    transactionsIdUserDeferrable?: boolean;
    transactionsHasIdUserTypeUnique?: boolean;
    transactionsIdUserTypeDeferrable?: boolean;
    hasNotifications?: boolean;
    hasUserLimits?: boolean;
    hasMonthlyBudgets?: boolean;
    hasSavingsGoals?: boolean;
    hasSavingsGoalContributions?: boolean;
    hasRecurringExpenseRules?: boolean;
    hasUpcomingExpenses?: boolean;
    contributionsImmutabilityTriggerExists?: boolean;
    contributionsImmutabilityTriggerEnabledState?: "O" | "A" | "D" | "R";
    hasReversalTransactionColumns?: boolean;
    hasReversalUniqueConstraint?: boolean;
    reversalUniqueDeferrable?: boolean;
    reversalUniqueValidated?: boolean;
    hasReversalCompositeFk?: boolean;
    reversalFkDeferrable?: boolean;
    reversalFkValidated?: boolean;
    reversalFkDelType?: "r" | "c" | "a" | "n";
    reversalFkLocalColumns?: string[];
    reversalFkReferencedSchema?: string;
    reversalFkReferencedTable?: string;
    reversalFkReferencedColumns?: string[];
    hasReversalCheckConstraint?: boolean;
    reversalCheckDeferrable?: boolean;
    reversalCheckValidated?: boolean;
    reversalCheckDefinition?: string;
    hasReversalTxIndex?: boolean;
    reversalTxIndexSchema?: string;
    reversalTxIndexTable?: string;
    reversalTxIndexValid?: boolean;
    reversalTxIndexReady?: boolean;
    reversalTxIndexLive?: boolean;
    reversalTxIndexNumKeyAtts?: number;
    reversalTxIndexKeyColumns?: string[];
    reversalTxIndexColumns?: string[];
    reversalTxIndexPredicate?: string | null;
    reversalTxIndexDef?: string;
  };
  initialAppliedMigrations?: Array<{ version: string; checksum: string }>;
  failOnSqlSubstring?: string;
} = {}) {
  const executedSql: string[] = [];
  const appliedRows = new Map<string, string>(
    (options.initialAppliedMigrations ?? []).map((m) => [m.version, m.checksum])
  );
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

      if (
        upper.startsWith("SELECT VERSION, CHECKSUM FROM SCHEMA_MIGRATIONS") ||
        upper.startsWith("SELECT VERSION, CHECKSUM, APPLIED_AT FROM SCHEMA_MIGRATIONS")
      ) {
        return {
          rows: Array.from(appliedRows.entries()).map(([version, checksum]) => ({
            version,
            checksum,
            applied_at: "2026-12-03T00:00:00.000Z",
          })),
          rowCount: appliedRows.size,
        };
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

      if (inTx) {
        if (options.failOnSqlSubstring && normalized.includes(options.failOnSqlSubstring)) {
          throw new Error("Simulated SQL migration failure");
        }
        return { rows: [], rowCount: 0 };
      }

      if (upper.includes("FROM INFORMATION_SCHEMA.TABLES")) {
        const tables: Array<{ table_name: string }> = [];
        if (existing.hasUsers) tables.push({ table_name: "users" });
        if (existing.hasTransactions) tables.push({ table_name: "transactions" });
        if (existing.hasNotifications) tables.push({ table_name: "notifications" });
        if (existing.hasUserLimits) tables.push({ table_name: "user_limits" });
        if (existing.hasMonthlyBudgets) {
          tables.push({ table_name: "monthly_category_budgets" });
        }
        if (existing.hasSavingsGoals) tables.push({ table_name: "savings_goals" });
        if (existing.hasSavingsGoalContributions) {
          tables.push({ table_name: "savings_goal_contributions" });
        }
        if (existing.hasRecurringExpenseRules) {
          tables.push({ table_name: "recurring_expense_rules" });
        }
        if (existing.hasUpcomingExpenses) tables.push({ table_name: "upcoming_expenses" });
        tables.push({ table_name: "schema_migrations" });
        return { rows: tables, rowCount: tables.length };
      }

      if (upper.includes("FROM INFORMATION_SCHEMA.COLUMNS")) {
        if (
          upper.includes("TABLE_NAME = 'TRANSACTIONS'") &&
          upper.includes("COLUMN_NAME = 'CATEGORY'")
        ) {
          if (!existing.transactionsCategoryExists) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [
              {
                data_type: "character varying",
                character_maximum_length: 100,
                column_default: "'Uncategorized'::character varying",
              },
            ],
            rowCount: 1,
          };
        }

        if (upper.includes("TABLE_NAME = 'MONTHLY_CATEGORY_BUDGETS'")) {
          return { rows: [], rowCount: 0 };
        }

        if (upper.includes("TABLE_NAME = 'SAVINGS_GOAL_CONTRIBUTIONS'")) {
          if (!existing.hasReversalTransactionColumns) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [
              { column_name: "reversal_transaction_id" },
              { column_name: "reversal_tx_type" },
            ],
            rowCount: 2,
          };
        }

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
        if (existing.hasTransactions && existing.transactionsCategoryExists) {
          cols.push({
            table_name: "transactions",
            column_name: "category",
            data_type: "character varying",
          });
        }
        return { rows: cols, rowCount: cols.length };
      }

      if (upper.includes("FROM TRANSACTIONS")) {
        return {
          rows: [{ total: 0, uncategorized: 0, null_category: 0 }],
          rowCount: 1,
        };
      }

      if (
        upper.includes("FROM PG_ATTRIBUTE") &&
        upper.includes("PUBLIC.TRANSACTIONS") &&
        upper.includes("USER_ID")
      ) {
        return {
          rows: [{ attnotnull: Boolean(existing.transactionsUserIdNotNull) }],
          rowCount: 1,
        };
      }

      if (upper.includes("FROM PG_CONSTRAINT") && upper.includes("PUBLIC.TRANSACTIONS")) {
        const rows: Array<{
          conname: string;
          contype: string;
          condeferrable: boolean;
          condeferred: boolean;
          columns: string[];
        }> = [
          {
            conname: "transactions_pkey",
            contype: "p",
            condeferrable: false,
            condeferred: false,
            columns: ["id"],
          },
        ];
        if (existing.transactionsHasIdUserUnique) {
          rows.push({
            conname: "uq_transactions_id_user",
            contype: "u",
            condeferrable: Boolean(existing.transactionsIdUserDeferrable),
            condeferred: false,
            columns: ["id", "user_id"],
          });
        }
        if (existing.transactionsHasIdUserTypeUnique) {
          rows.push({
            conname: "uq_transactions_id_user_type",
            contype: "u",
            condeferrable: Boolean(existing.transactionsIdUserTypeDeferrable),
            condeferred: false,
            columns: ["id", "user_id", "type"],
          });
        }
        const filtered = upper.includes("NOT C.CONDEFERRABLE")
          ? rows.filter((r) => !r.condeferrable && !r.condeferred)
          : rows;
        return { rows: filtered, rowCount: filtered.length };
      }

      if (
        upper.includes("FROM PG_CONSTRAINT") &&
        upper.includes("PUBLIC.SAVINGS_GOAL_CONTRIBUTIONS")
      ) {
        const rows: Array<{
          conname: string;
          contype: string;
          confdeltype: string;
          condeferrable: boolean;
          condeferred: boolean;
          convalidated: boolean;
          definition: string;
          referenced_schema: string | null;
          referenced_table: string | null;
          local_columns: string[];
          referenced_columns: string[] | null;
        }> = [];

        const includeUnique =
          existing.hasReversalUniqueConstraint ??
          Boolean(existing.hasReversalTransactionColumns);
        if (includeUnique) {
          rows.push({
            conname: "uq_goal_contrib_reversal_tx",
            contype: "u",
            confdeltype: " ",
            condeferrable: Boolean(existing.reversalUniqueDeferrable),
            condeferred: false,
            convalidated: existing.reversalUniqueValidated ?? true,
            definition: "UNIQUE (reversal_transaction_id)",
            referenced_schema: null,
            referenced_table: null,
            local_columns: ["reversal_transaction_id"],
            referenced_columns: null,
          });
        }

        const includeFk =
          existing.hasReversalCompositeFk ??
          Boolean(existing.hasReversalTransactionColumns);
        if (includeFk) {
          rows.push({
            conname: "fk_goal_contrib_reversal_tx_owner_type",
            contype: "f",
            confdeltype: existing.reversalFkDelType ?? "r",
            condeferrable: Boolean(existing.reversalFkDeferrable),
            condeferred: false,
            convalidated: existing.reversalFkValidated ?? true,
            definition:
              "FOREIGN KEY (reversal_transaction_id, user_id, reversal_tx_type) REFERENCES transactions(id, user_id, type) ON DELETE RESTRICT",
            referenced_schema: existing.reversalFkReferencedSchema ?? "public",
            referenced_table: existing.reversalFkReferencedTable ?? "transactions",
            local_columns: existing.reversalFkLocalColumns ?? [
              "reversal_transaction_id",
              "user_id",
              "reversal_tx_type",
            ],
            referenced_columns: existing.reversalFkReferencedColumns ?? [
              "id",
              "user_id",
              "type",
            ],
          });
        }

        const includeCheck =
          existing.hasReversalCheckConstraint ??
          Boolean(existing.hasReversalTransactionColumns);
        if (includeCheck) {
          rows.push({
            conname: "chk_goal_contrib_reversal_tx_consistency",
            contype: "c",
            confdeltype: " ",
            condeferrable: Boolean(existing.reversalCheckDeferrable),
            condeferred: false,
            convalidated: existing.reversalCheckValidated ?? true,
            definition:
              existing.reversalCheckDefinition ??
              "CHECK ((((((entry_type)::text = ANY (ARRAY[('deposit'::character varying)::text, ('withdrawal'::character varying)::text])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY (ARRAY[('deposit'::character varying)::text, ('withdrawal'::character varying)::text])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
            referenced_schema: null,
            referenced_table: null,
            local_columns: [],
            referenced_columns: null,
          });
        }

        let filtered = upper.includes("NOT C.CONDEFERRABLE")
          ? rows.filter((r) => !r.condeferrable && !r.condeferred)
          : rows;
        if (upper.includes("AND C.CONVALIDATED")) {
          filtered = filtered.filter((r) => r.convalidated);
        }
        return { rows: filtered, rowCount: filtered.length };
      }

      if (
        upper.includes("FROM PG_INDEX ") &&
        upper.includes("IDX_GOAL_CONTRIBUTIONS_REVERSAL_TX")
      ) {
        const includeIndex =
          existing.hasReversalTxIndex ??
          Boolean(existing.hasReversalTransactionColumns);
        if (!includeIndex) {
          return { rows: [], rowCount: 0 };
        }
        const keyCols = existing.reversalTxIndexKeyColumns ??
          existing.reversalTxIndexColumns ?? ["reversal_transaction_id"];
        const allCols = existing.reversalTxIndexColumns ?? keyCols;
        const numKeyAtts =
          existing.reversalTxIndexNumKeyAtts ?? keyCols.length;
        const row = {
          schemaname: existing.reversalTxIndexSchema ?? "public",
          tablename: existing.reversalTxIndexTable ?? "savings_goal_contributions",
          indexname: "idx_goal_contributions_reversal_tx",
          indisvalid: existing.reversalTxIndexValid ?? true,
          indisready: existing.reversalTxIndexReady ?? true,
          indislive: existing.reversalTxIndexLive ?? true,
          indnkeyatts: numKeyAtts,
          indnatts: allCols.length,
          indexdef:
            existing.reversalTxIndexDef ??
            "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE (reversal_transaction_id IS NOT NULL)",
          predicate:
            existing.reversalTxIndexPredicate !== undefined
              ? existing.reversalTxIndexPredicate
              : "(reversal_transaction_id IS NOT NULL)",
          key_columns: keyCols,
          indexed_columns: allCols,
        };
        return { rows: [row], rowCount: 1 };
      }

      if (upper.includes("FROM PG_CONSTRAINT") || upper.includes("FROM PG_INDEXES") || upper.includes("FROM PG_INDEX ")) {
        return { rows: [], rowCount: 0 };
      }

      if (
        upper.includes("FROM PG_TRIGGER") &&
        upper.includes("TRG_GOAL_CONTRIB_IMMUTABLE")
      ) {
        if (!existing.contributionsImmutabilityTriggerExists) {
          return { rows: [], rowCount: 0 };
        }
        const enabledState =
          existing.contributionsImmutabilityTriggerEnabledState ?? "O";
        if (
          upper.includes("T.TGENABLED IN ('O', 'A')") &&
          enabledState !== "O" &&
          enabledState !== "A"
        ) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [{ tgname: "trg_goal_contrib_immutable", tgenabled: enabledState }],
          rowCount: 1,
        };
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

  const migrationsDir = path.join(process.cwd(), "src", "db", "migrations");

  it("lists migrations in numeric order including 008 through 012", () => {
    const files = listMigrationFiles(migrationsDir);
    assert.deepEqual(files, [
      "001_initial_schema.sql",
      "002_fix_timestamp.sql",
      "003_add_active_to_users.sql",
      "004_create_notifications_table.sql",
      "005_create_user_limits_table.sql",
      "006_add_category_to_transactions.sql",
      "007_create_monthly_budgets_table.sql",
      "008_create_savings_goals_tables.sql",
      "009_create_recurring_and_upcoming_expenses.sql",
      "010_add_reversal_transaction_link.sql",
      "011_harden_reversal_tx_consistency_check.sql",
      "012_create_loans_and_repayments.sql",
    ]);
  });

  it("baselines 001, 003-005 on verified existing schema, excludes 002, and runs 006 through 012 in order", async () => {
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
      migrationsDir,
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
      "008_create_savings_goals_tables.sql",
      "009_create_recurring_and_upcoming_expenses.sql",
      "010_add_reversal_transaction_link.sql",
      "011_harden_reversal_tx_consistency_check.sql",
      "012_create_loans_and_repayments.sql",
    ]);

    const state = fake.getState();
    assert.equal(state.lockCount, 1);
    assert.equal(state.unlockCount, 1);
    assert.equal(state.beginCount, 7);
    assert.equal(state.commitCount, 7);
    assert.equal(state.rollbackCount, 0);
    assert.equal(
      state.executedSql.some((s) => s.includes("TYPE BIGINT")),
      false
    );
    assert.equal(
      state.appliedRows.get("002_fix_timestamp.sql"),
      "skipped:non-bigint-date-schema"
    );
    assert.equal(
      state.appliedRows.get("008_create_savings_goals_tables.sql"),
      computeChecksum(
        fs.readFileSync(path.join(migrationsDir, "008_create_savings_goals_tables.sql"), "utf8")
      )
    );
    assert.equal(
      state.appliedRows.get("009_create_recurring_and_upcoming_expenses.sql"),
      computeChecksum(
        fs.readFileSync(
          path.join(migrationsDir, "009_create_recurring_and_upcoming_expenses.sql"),
          "utf8"
        )
      )
    );
    assert.equal(
      state.appliedRows.get("010_add_reversal_transaction_link.sql"),
      computeChecksum(
        fs.readFileSync(
          path.join(migrationsDir, "010_add_reversal_transaction_link.sql"),
          "utf8"
        )
      )
    );
    assert.equal(
      state.appliedRows.get("011_harden_reversal_tx_consistency_check.sql"),
      computeChecksum(
        fs.readFileSync(
          path.join(migrationsDir, "011_harden_reversal_tx_consistency_check.sql"),
          "utf8"
        )
      )
    );
    assert.equal(
      state.appliedRows.get("012_create_loans_and_repayments.sql"),
      computeChecksum(
        fs.readFileSync(
          path.join(migrationsDir, "012_create_loans_and_repayments.sql"),
          "utf8"
        )
      )
    );
  });

  it("applies 008-011 on fresh pre-008 DB and applies 011 cleanly on existing DB with 001-010 already applied", async () => {
    const allFiles = listMigrationFiles(migrationsDir);
    const priorApplied007 = allFiles
      .filter(
        (f) =>
          !f.startsWith("008_") &&
          !f.startsWith("009_") &&
          !f.startsWith("010_") &&
          !f.startsWith("011_")
      )
      .map((file) => ({
        version: file,
        checksum:
          file === "002_fix_timestamp.sql"
            ? "skipped:non-bigint-date-schema"
            : computeChecksum(fs.readFileSync(path.join(migrationsDir, file), "utf8")),
      }));

    const fake = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        hasNotifications: true,
        hasUserLimits: true,
        hasMonthlyBudgets: true,
      },
      initialAppliedMigrations: priorApplied007,
    });

    const first = await runMigrations({
      client: fake.client,
      migrationsDir,
      logger: silentLogger,
    });
    assert.deepEqual(first.baselined, []);
    assert.deepEqual(first.skipped, ["002_fix_timestamp.sql"]);
    assert.deepEqual(first.applied, [
      "008_create_savings_goals_tables.sql",
      "009_create_recurring_and_upcoming_expenses.sql",
      "010_add_reversal_transaction_link.sql",
      "011_harden_reversal_tx_consistency_check.sql",
    ]);

    const second = await runMigrations({
      client: fake.client,
      migrationsDir,
      logger: silentLogger,
    });
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.baselined, []);

    // Existing DB where 001-010 were previously applied must cleanly apply only 011
    const priorApplied010 = allFiles
      .filter((f) => !f.startsWith("011_"))
      .map((file) => ({
        version: file,
        checksum:
          file === "002_fix_timestamp.sql"
            ? "skipped:non-bigint-date-schema"
            : computeChecksum(fs.readFileSync(path.join(migrationsDir, file), "utf8")),
      }));

    const fakeUpgrade011 = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        hasNotifications: true,
        hasUserLimits: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        hasReversalTransactionColumns: true,
      },
      initialAppliedMigrations: priorApplied010,
    });

    const upgradeRes = await runMigrations({
      client: fakeUpgrade011.client,
      migrationsDir,
      logger: silentLogger,
    });
    assert.deepEqual(upgradeRes.baselined, []);
    assert.deepEqual(upgradeRes.skipped, ["002_fix_timestamp.sql"]);
    assert.deepEqual(upgradeRes.applied, [
      "011_harden_reversal_tx_consistency_check.sql",
    ]);
  });

  it("is idempotent on subsequent runs and rejects checksum drift including real 008 and 009 SQL", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-mig-"));
    try {
      const real008 = fs.readFileSync(
        path.join(migrationsDir, "008_create_savings_goals_tables.sql"),
        "utf8"
      );
      const real009 = fs.readFileSync(
        path.join(migrationsDir, "009_create_recurring_and_upcoming_expenses.sql"),
        "utf8"
      );
      fs.writeFileSync(path.join(tmpDir, "008_create_savings_goals_tables.sql"), real008);
      fs.writeFileSync(
        path.join(tmpDir, "009_create_recurring_and_upcoming_expenses.sql"),
        real009
      );
      const fake = createFakeMigrationClient();

      const first = await runMigrations({
        client: fake.client,
        migrationsDir: tmpDir,
        logger: silentLogger,
      });
      assert.deepEqual(first.applied, [
        "008_create_savings_goals_tables.sql",
        "009_create_recurring_and_upcoming_expenses.sql",
      ]);

      const second = await runMigrations({
        client: fake.client,
        migrationsDir: tmpDir,
        logger: silentLogger,
      });
      assert.deepEqual(second.applied, []);

      fs.writeFileSync(
        path.join(tmpDir, "008_create_savings_goals_tables.sql"),
        `${real008}\n-- drifted\n`
      );
      await assert.rejects(
        () =>
          runMigrations({
            client: fake.client,
            migrationsDir: tmpDir,
            logger: silentLogger,
          }),
        /checksum mismatch.*008_create_savings_goals_tables\.sql/i
      );

      assert.equal(fake.getState().unlockCount, 3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rolls back transaction and releases advisory lock when 008 or 009 fails", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-mig-fail-"));
    try {
      const sql008 = fs.readFileSync(
        path.join(migrationsDir, "008_create_savings_goals_tables.sql"),
        "utf8"
      );
      const sql009 = fs.readFileSync(
        path.join(migrationsDir, "009_create_recurring_and_upcoming_expenses.sql"),
        "utf8"
      );

      fs.writeFileSync(path.join(tmpDir, "008_create_savings_goals_tables.sql"), sql008);
      fs.writeFileSync(
        path.join(tmpDir, "009_create_recurring_and_upcoming_expenses.sql"),
        sql009
      );

      // Fail during 009 after 008 commits
      const fakeFail009 = createFakeMigrationClient({
        failOnSqlSubstring: "CREATE TABLE upcoming_expenses",
      });

      await assert.rejects(
        () =>
          runMigrations({
            client: fakeFail009.client,
            migrationsDir: tmpDir,
            logger: silentLogger,
          }),
        /Simulated SQL migration failure/
      );

      const state = fakeFail009.getState();
      assert.equal(state.lockCount, 1);
      assert.equal(state.unlockCount, 1);
      assert.equal(state.commitCount, 1); // 008 committed
      assert.equal(state.rollbackCount, 1); // 009 rolled back
      assert.equal(
        state.appliedRows.has("008_create_savings_goals_tables.sql"),
        true
      );
      assert.equal(
        state.appliedRows.has("009_create_recurring_and_upcoming_expenses.sql"),
        false
      );

      // Fail during 008 before 009 begins
      const fakeFail008 = createFakeMigrationClient({
        failOnSqlSubstring: "CREATE TABLE savings_goal_contributions",
      });

      await assert.rejects(
        () =>
          runMigrations({
            client: fakeFail008.client,
            migrationsDir: tmpDir,
            logger: silentLogger,
          }),
        /Simulated SQL migration failure/
      );

      const state008 = fakeFail008.getState();
      assert.equal(state008.lockCount, 1);
      assert.equal(state008.unlockCount, 1);
      assert.equal(state008.commitCount, 0);
      assert.equal(state008.rollbackCount, 1);
      assert.equal(
        state008.appliedRows.has("008_create_savings_goals_tables.sql"),
        false
      );
      assert.equal(
        state008.appliedRows.has("009_create_recurring_and_upcoming_expenses.sql"),
        false
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("stage 4 migration SQL contracts & schema inspection", () => {
  const migrationsDir = path.join(process.cwd(), "src", "db", "migrations");
  const sql008 = fs.readFileSync(
    path.join(migrationsDir, "008_create_savings_goals_tables.sql"),
    "utf8"
  );
  const sql009 = fs.readFileSync(
    path.join(migrationsDir, "009_create_recurring_and_upcoming_expenses.sql"),
    "utf8"
  );
  const sql010 = fs.readFileSync(
    path.join(migrationsDir, "010_add_reversal_transaction_link.sql"),
    "utf8"
  );
  const sql011 = fs.readFileSync(
    path.join(migrationsDir, "011_harden_reversal_tx_consistency_check.sql"),
    "utf8"
  );

  it("008 enforces fail-fast preflight, canonical reconciliation, ownership FKs, FX rules, and append-only trigger", () => {
    // No blanket CREATE TABLE IF NOT EXISTS that could hide incompatible schemas
    assert.equal(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i.test(sql008), false);

    // Preflight table existence & non-overlap guards
    assert.match(sql008, /to_regclass\('public\.users'\)\s+IS\s+NULL/);
    assert.match(sql008, /to_regclass\('public\.transactions'\)\s+IS\s+NULL/);
    assert.match(sql008, /to_regclass\('public\.savings_goals'\)\s+IS\s+NOT\s+NULL/);
    assert.match(
      sql008,
      /to_regclass\('public\.savings_goal_contributions'\)\s+IS\s+NOT\s+NULL/
    );

    // Preflight column types + NULL/orphan user_id verification prior to NOT NULL
    assert.match(sql008, /v_users_id_type <> 'int4'/);
    assert.match(sql008, /WHERE user_id IS NULL/);
    assert.match(sql008, /LEFT JOIN users u ON u\.id = t\.user_id/);
    assert.ok(
      sql008.indexOf("WHERE user_id IS NULL") <
        sql008.indexOf("ALTER COLUMN user_id SET NOT NULL")
    );
    assert.ok(
      sql008.indexOf("LEFT JOIN users u ON u.id = t.user_id") <
        sql008.indexOf("ALTER COLUMN user_id SET NOT NULL")
    );

    // Incompatible constraint-name checks must execute BEFORE any ALTER TABLE schema mutations
    const alterUsersIdx = sql008.indexOf("ALTER TABLE users");
    const alterTxIdx = sql008.indexOf("ALTER TABLE transactions");
    const setNotNullIdx = sql008.indexOf("ALTER COLUMN user_id SET NOT NULL");
    const badUqIdUserIdx = sql008.indexOf("SELECT COUNT(*)::int INTO v_bad_uq_id_user");
    const badUqIdUserTypeIdx = sql008.indexOf("SELECT COUNT(*)::int INTO v_bad_uq_id_user_type");
    assert.ok(badUqIdUserIdx > 0 && badUqIdUserTypeIdx > badUqIdUserIdx);
    assert.ok(badUqIdUserTypeIdx < alterUsersIdx);
    assert.ok(badUqIdUserTypeIdx < alterTxIdx);
    assert.ok(badUqIdUserTypeIdx < setNotNullIdx);

    // Deferrable constraints must be rejected in both v_bad_* and v_has_* checks
    assert.match(sql008, /c\.condeferrable\s+OR\s+c\.condeferred/);
    assert.match(sql008, /AND NOT c\.condeferrable\s+AND NOT c\.condeferred/);

    // Audit columns & composite ownership constraints on transactions
    assert.match(sql008, /ADD COLUMN IF NOT EXISTS updated_at/);
    assert.match(sql008, /ADD COLUMN IF NOT EXISTS description TEXT/);
    assert.match(sql008, /ADD COLUMN IF NOT EXISTS created_at/);
    assert.match(sql008, /ADD CONSTRAINT uq_transactions_id_user UNIQUE \(id, user_id\)/);
    assert.match(
      sql008,
      /ADD CONSTRAINT uq_transactions_id_user_type UNIQUE \(id, user_id, type\)/
    );

    // No CASCADE deletes on financial/goal tables
    assert.equal(/ON\s+DELETE\s+CASCADE/i.test(sql008), false);

    // Ownership, reversal invariants, FX consistency, and immutability trigger
    assert.match(
      sql008,
      /FOREIGN KEY \(goal_id, user_id, currency\)\s+REFERENCES savings_goals\(id, user_id, currency\)/
    );
    assert.match(
      sql008,
      /FOREIGN KEY \(linked_transaction_id, user_id, linked_tx_type\)\s+REFERENCES transactions\(id, user_id, type\)/
    );
    assert.match(
      sql008,
      /FOREIGN KEY \(reversed_contribution_id, goal_id, user_id, currency, amount, reversed_entry_type\)\s+REFERENCES savings_goal_contributions\(id, goal_id, user_id, currency, amount, entry_type\)/
    );
    assert.match(sql008, /CREATE UNIQUE INDEX uq_goal_contributions_reversed_id/);
    assert.match(sql008, /ROUND\(amount \* fx_rate_to_ngn, 2\)/);
    assert.match(sql008, /fx_source = 'identity_ngn'/);
    assert.match(sql008, /CREATE OR REPLACE FUNCTION prevent_goal_contribution_mutation\(\)/);
    assert.match(sql008, /ERRCODE = 'restrict_violation'/);
    assert.match(
      sql008,
      /CREATE TRIGGER trg_goal_contrib_immutable\s+BEFORE UPDATE OR DELETE ON savings_goal_contributions/
    );
  });

  it("009 enforces 008 prerequisites (including non-deferrable FKs), anchor_day rules, strict occurrence uniqueness, and paid FX invariants", () => {
    assert.equal(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i.test(sql009), false);
    assert.equal(/ON\s+DELETE\s+CASCADE/i.test(sql009), false);

    // Explicit prerequisite check for 008
    assert.match(sql009, /to_regclass\('public\.savings_goals'\)\s+IS\s+NULL/);
    assert.match(
      sql009,
      /to_regclass\('public\.savings_goal_contributions'\)\s+IS\s+NULL/
    );
    assert.match(sql009, /attnotnull/);
    assert.match(sql009, /AND NOT c\.condeferrable\s+AND NOT c\.condeferred/);
    assert.match(sql009, /ARRAY\['id', 'user_id'\]/);
    assert.match(sql009, /ARRAY\['id', 'user_id', 'type'\]/);

    // Recurring rule checks
    assert.match(
      sql009,
      /CONSTRAINT chk_recurring_anchor_day CHECK[\s\S]*frequency IN \('weekly', 'biweekly'\) AND anchor_day IS NULL[\s\S]*frequency IN \('monthly', 'quarterly', 'yearly'\) AND anchor_day BETWEEN 1 AND 31/
    );
    assert.match(
      sql009,
      /CONSTRAINT chk_recurring_end_date CHECK \(end_date IS NULL OR end_date >= next_due_date\)/
    );

    // Upcoming expense ownership + expense-only linked transaction + paid FX consistency + strict dedup index
    assert.match(
      sql009,
      /FOREIGN KEY \(recurrence_rule_id, user_id\)\s+REFERENCES recurring_expense_rules\(id, user_id\)/
    );
    assert.match(
      sql009,
      /FOREIGN KEY \(linked_transaction_id, user_id, linked_tx_type\)\s+REFERENCES transactions\(id, user_id, type\)/
    );
    assert.match(sql009, /linked_tx_type = 'expense'/);
    assert.match(sql009, /paid_amount_ngn = ROUND\(amount \* paid_fx_rate_to_ngn, 2\)/);
    assert.match(
      sql009,
      /CREATE UNIQUE INDEX uq_upcoming_expenses_rule_due_date\s+ON upcoming_expenses\(recurrence_rule_id, due_date\)\s+WHERE recurrence_rule_id IS NOT NULL;/
    );
  });

  it("verifyDatabaseSchema keeps Stage 3B non-blocking when Stage 4 is absent and reports Stage 4 readiness when complete", async () => {
    const stage3OnlyClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        hasNotifications: true,
        hasUserLimits: true,
        hasMonthlyBudgets: true,
      },
    });

    const stage3Status = await verifyDatabaseSchema(stage3OnlyClient.client);
    assert.equal(stage3Status.readyForStage3B, true);
    assert.equal(stage3Status.readyForStage4, false);
    assert.deepEqual(stage3Status.stage4Tables, {
      savingsGoalsExists: false,
      savingsGoalContributionsExists: false,
      recurringExpenseRulesExists: false,
      upcomingExpensesExists: false,
    });
    assert.deepEqual(stage3Status.transactionsOwnership, {
      userIdNotNull: false,
      hasIdUserUnique: false,
      hasIdUserTypeUnique: false,
    });
    assert.equal(stage3Status.contributionsImmutabilityTriggerExists, false);

    const stage4CompleteClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasNotifications: true,
        hasUserLimits: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
      },
    });

    const stage4Status = await verifyDatabaseSchema(stage4CompleteClient.client);
    assert.equal(stage4Status.readyForStage3B, true);
    assert.equal(stage4Status.reversalTransactionLinksReady, true);
    assert.deepEqual(stage4Status.reversalTransactionLinks, {
      columnsExist: true,
      hasUniqueReversalTxConstraint: true,
      hasCompositeFkToTransactions: true,
      fkOnDeleteRestrict: true,
      hasConsistencyCheckConstraint: true,
      hasReversalTxIndex: true,
    });
    assert.equal(stage4Status.readyForStage4, true);
    assert.deepEqual(stage4Status.stage4Tables, {
      savingsGoalsExists: true,
      savingsGoalContributionsExists: true,
      recurringExpenseRulesExists: true,
      upcomingExpensesExists: true,
    });
    assert.deepEqual(stage4Status.transactionsOwnership, {
      userIdNotNull: true,
      hasIdUserUnique: true,
      hasIdUserTypeUnique: true,
    });
    assert.equal(stage4Status.contributionsImmutabilityTriggerExists, true);

    // Missing migration 010 reversal columns must prevent readyForStage4 while preserving readyForStage3B
    const missing010Client = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: false,
      },
    });
    const missing010Status = await verifyDatabaseSchema(missing010Client.client);
    assert.equal(missing010Status.readyForStage3B, true);
    assert.equal(missing010Status.reversalTransactionLinksReady, false);
    assert.equal(missing010Status.readyForStage4, false);

    // Columns alone WITHOUT composite FK or unique constraint or ON DELETE RESTRICT must fail 010 verification
    const columnsOnlyNoFkClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
        hasReversalUniqueConstraint: true,
        hasReversalCompositeFk: false,
      },
    });
    const columnsOnlyStatus = await verifyDatabaseSchema(columnsOnlyNoFkClient.client);
    assert.equal(columnsOnlyStatus.reversalTransactionLinks.columnsExist, true);
    assert.equal(columnsOnlyStatus.reversalTransactionLinks.hasUniqueReversalTxConstraint, true);
    assert.equal(columnsOnlyStatus.reversalTransactionLinks.hasCompositeFkToTransactions, false);
    assert.equal(columnsOnlyStatus.reversalTransactionLinksReady, false);
    assert.equal(columnsOnlyStatus.readyForStage4, false);

    const cascadeFkClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
        hasReversalUniqueConstraint: true,
        hasReversalCompositeFk: true,
        reversalFkDelType: "c", // ON DELETE CASCADE must fail!
      },
    });
    const cascadeFkStatus = await verifyDatabaseSchema(cascadeFkClient.client);
    assert.equal(cascadeFkStatus.reversalTransactionLinks.hasCompositeFkToTransactions, true);
    assert.equal(cascadeFkStatus.reversalTransactionLinks.fkOnDeleteRestrict, false);
    assert.equal(cascadeFkStatus.reversalTransactionLinksReady, false);
    assert.equal(cascadeFkStatus.readyForStage4, false);

    const wrongOrderFkClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
        hasReversalUniqueConstraint: false,
        hasReversalCompositeFk: true,
        reversalFkLocalColumns: ["user_id", "reversal_transaction_id", "reversal_tx_type"],
      },
    });
    const wrongOrderStatus = await verifyDatabaseSchema(wrongOrderFkClient.client);
    assert.equal(wrongOrderStatus.reversalTransactionLinks.hasUniqueReversalTxConstraint, false);
    assert.equal(wrongOrderStatus.reversalTransactionLinks.hasCompositeFkToTransactions, false);
    assert.equal(wrongOrderStatus.reversalTransactionLinksReady, false);
    assert.equal(wrongOrderStatus.readyForStage4, false);

    // Missing migration 010 CHECK constraint or partial index must fail Stage 4 readiness
    const missingCheckClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
        hasReversalCheckConstraint: false,
      },
    });
    const missingCheckStatus = await verifyDatabaseSchema(missingCheckClient.client);
    assert.equal(missingCheckStatus.reversalTransactionLinks.hasConsistencyCheckConstraint, false);
    assert.equal(missingCheckStatus.reversalTransactionLinks.hasReversalTxIndex, true);
    assert.equal(missingCheckStatus.reversalTransactionLinksReady, false);
    assert.equal(missingCheckStatus.readyForStage4, false);

    const bogusCheckClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
        reversalCheckDefinition: "CHECK (true)",
      },
    });
    const bogusCheckStatus = await verifyDatabaseSchema(bogusCheckClient.client);
    assert.equal(bogusCheckStatus.reversalTransactionLinks.hasConsistencyCheckConstraint, false);
    assert.equal(bogusCheckStatus.readyForStage4, false);

    const missingIndexClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
        hasReversalTxIndex: false,
      },
    });
    const missingIndexStatus = await verifyDatabaseSchema(missingIndexClient.client);
    assert.equal(missingIndexStatus.reversalTransactionLinks.hasConsistencyCheckConstraint, true);
    assert.equal(missingIndexStatus.reversalTransactionLinks.hasReversalTxIndex, false);
    assert.equal(missingIndexStatus.reversalTransactionLinksReady, false);
    assert.equal(missingIndexStatus.readyForStage4, false);

    // PostgreSQL constant-folded array literal form ('{deposit,withdrawal}'::text[]) of Migration 011 must also pass
    const stage4BaseSchema = {
      hasUsers: true,
      usersActiveExists: true,
      hasTransactions: true,
      transactionsDateType: "timestamp with time zone",
      transactionsCategoryExists: true,
      transactionsUserIdNotNull: true,
      transactionsHasIdUserUnique: true,
      transactionsHasIdUserTypeUnique: true,
      hasMonthlyBudgets: true,
      hasSavingsGoals: true,
      hasSavingsGoalContributions: true,
      hasRecurringExpenseRules: true,
      hasUpcomingExpenses: true,
      contributionsImmutabilityTriggerExists: true,
      hasReversalTransactionColumns: true,
    };

    // Valid CHECK constraint expressions (raw Migration 011, PG text[] literal, and PG ARRAY[...]::text[]) must pass
    const validCheckDefinitions = [
      // Raw Migration 011 SQL expression without PG-added ::text casts
      "CHECK (((entry_type IN ('deposit', 'withdrawal') AND reversal_transaction_id IS NULL AND reversal_tx_type IS NULL) OR (entry_type = 'reversal' AND ((reversed_entry_type IN ('deposit', 'withdrawal') AND reversal_transaction_id IS NULL AND reversal_tx_type IS NULL) OR (reversal_transaction_id IS NOT NULL AND reversal_tx_type IS NOT NULL AND ((reversed_entry_type = 'deposit' AND reversal_tx_type = 'income') OR (reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings')))))) IS TRUE)",
      // PG-deparsed constant-folded text[] array-literal form
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // PG-deparsed ARRAY[...]::text[] with harmless unbounded character varying -> text casts
      "CHECK ((((((entry_type)::text = ANY (ARRAY['deposit'::character varying, 'withdrawal'::character varying]::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY (ARRAY['deposit'::text, 'withdrawal'::text]::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
    ];

    for (const validDef of validCheckDefinitions) {
      const validClient = createFakeMigrationClient({
        existingSchema: {
          ...stage4BaseSchema,
          reversalCheckDefinition: validDef,
        },
      });
      const validStatus = await verifyDatabaseSchema(validClient.client);
      assert.equal(validStatus.reversalTransactionLinks.hasConsistencyCheckConstraint, true);
      assert.equal(validStatus.readyForStage4, true);
    }

    // Semantically incorrect CHECK constraints, NULL-bypass exploits (incl. Migration 010's old constraint),
    // dangerous/unsupported type casts, hard-coded IDs, non-nullness abuse, and keyword-traps MUST be rejected
    const invalidCheckDefinitions = [
      // 1. Legacy Migration 010 constraint (permits NULL on invalid linked reversals & allows entry_type <> 'reversal' like 'other')
      "CHECK (((((entry_type)::text <> 'reversal'::text) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND (((reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))))",
      // 2. Uses = TRUE instead of IS TRUE (still permits NULL when entry_type IS NULL or reversed_entry_type IS NULL)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) = TRUE))",
      // 3. Uses IS NOT FALSE (accepts NULL!)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS NOT FALSE))",
      // 4. Linked deposit/withdrawal reversal missing reversal_tx_type IS NOT NULL (and missing outer IS TRUE)
      "CHECK (((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))))",
      // 5. Permits NULL reversed_entry_type on goal-only reversal
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND (((reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 6. Permits NULL reversal_tx_type on linked reversal explicitly via OR reversal_tx_type IS NULL
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND ((reversal_tx_type IS NULL) OR ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text)))))))) IS TRUE))",
      // 7. Uses entry_type <> 'reversal' (allows unexpected entry_type like 'bonus')
      "CHECK ((((((entry_type)::text <> 'reversal'::text) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 8. Swapped deposit/withdrawal compensation types
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'savings'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'income'::text))))))) IS TRUE))",
      // 9. Normal rows allowed to contain reversal metadata (missing entry_type guard)
      "CHECK ((((((reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))) IS TRUE))",
      // 10. Goal-ledger-only reversals forbidden
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND (reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))) IS TRUE))",
      // 11. Permissive OR tautology containing every keyword
      "CHECK (((reversal_transaction_id IS NULL) OR (reversal_tx_type IS NULL) OR (reversed_entry_type = 'deposit' AND reversal_tx_type = 'income') OR (reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings') OR true))",
      // 12. Dangling reversal_tx_type allowed when reversal_transaction_id IS NULL
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((reversal_transaction_id IS NULL) OR ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text)))))) IS TRUE))",
      // 13. Non-nullness abuse / hard-coded numeric transaction ID on reversal_transaction_id
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id = 101) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 14. Unknown column identifier
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL) AND (unexpected_col IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 15. Extra restriction forbidding withdrawals
      "CHECK ((((((entry_type)::text = 'deposit'::text) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 16. Length-limited truncating cast on reversal_tx_type: varchar(1)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::varchar(1) = 'income'::varchar(1))) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 17. Length-limited cast on reversed_entry_type: varchar(1) and character varying(3)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::varchar(1) = 'deposit'::varchar(1)) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::character varying(3) = 'deposit'::character varying(3)) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 18. bpchar cast (trailing-space semantics mismatch)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::bpchar = 'income'::bpchar)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 19. Numeric casts (integer / numeric)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((reversal_transaction_id)::integer IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::numeric = 'income'::numeric)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 20. Unknown / user-defined type casts & non-pg_catalog schema cast
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::custom_tx_enum = 'income'::custom_tx_enum)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::public.text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::varchar(1)[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 21. Cast around reversal_transaction_id
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND ((reversal_transaction_id)::text IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((reversal_transaction_id)::text IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      // 22. Cast around outer boolean result (::boolean / ::text)
      "CHECK (((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE)::boolean))",
      "CHECK (((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE)::text))",
      // 23. Unsupported text-like/other casts (citext, negative modifier, jsonb, NULL::text)
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::citext = 'income'::citext)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::varchar(-1) = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::jsonb = 'income'::jsonb)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
      "CHECK ((((((entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type = NULL::text)) OR (((entry_type)::text = 'reversal'::text) AND ((((reversed_entry_type)::text = ANY ('{deposit,withdrawal}'::text[])) AND (reversal_transaction_id IS NULL) AND (reversal_tx_type IS NULL)) OR ((reversal_transaction_id IS NOT NULL) AND (reversal_tx_type IS NOT NULL) AND ((((reversed_entry_type)::text = 'deposit'::text) AND ((reversal_tx_type)::text = 'income'::text)) OR (((reversed_entry_type)::text = 'withdrawal'::text) AND ((reversal_tx_type)::text = 'savings'::text))))))) IS TRUE))",
    ];

    for (const badDef of invalidCheckDefinitions) {
      const trapClient = createFakeMigrationClient({
        existingSchema: {
          ...stage4BaseSchema,
          reversalCheckDefinition: badDef,
        },
      });
      const trapStatus = await verifyDatabaseSchema(trapClient.client);
      assert.equal(trapStatus.reversalTransactionLinks.hasConsistencyCheckConstraint, false);
      assert.equal(trapStatus.reversalTransactionLinksReady, false);
      assert.equal(trapStatus.readyForStage4, false);
    }

    // Unvalidated (NOT VALID) and deferrable 010/011 constraints must fail readiness
    for (const badConstraintConfig of [
      { reversalCheckValidated: false },
      { reversalCheckDeferrable: true },
      { reversalFkValidated: false },
      { reversalFkDeferrable: true },
      { reversalUniqueDeferrable: true },
    ]) {
      const invalidConClient = createFakeMigrationClient({
        existingSchema: {
          ...stage4BaseSchema,
          ...badConstraintConfig,
        },
      });
      const invalidConStatus = await verifyDatabaseSchema(invalidConClient.client);
      assert.equal(invalidConStatus.reversalTransactionLinksReady, false);
      assert.equal(invalidConStatus.readyForStage4, false);
    }

    // Missing/empty/invalid/unready/not-live/wrong-table/INCLUDE-trap/cast/malformed partial index must fail readiness
    for (const badIndexConfig of [
      { reversalTxIndexDef: "" },
      { reversalTxIndexDef: "   " },
      { reversalTxIndexValid: false },
      { reversalTxIndexReady: false },
      { reversalTxIndexLive: false },
      { reversalTxIndexSchema: "custom_schema" },
      { reversalTxIndexTable: "other_table" },
      { reversalTxIndexColumns: ["user_id"] },
      { reversalTxIndexColumns: ["linked_transaction_id"] },
      { reversalTxIndexColumns: ["reversal_transaction_id", "user_id"], reversalTxIndexNumKeyAtts: 2 },
      { reversalTxIndexNumKeyAtts: 0 },
      { reversalTxIndexNumKeyAtts: 2 },
      // INCLUDE column trap: (user_id) INCLUDE (reversal_transaction_id) -> indnkeyatts=1, key_columns=['user_id']
      {
        reversalTxIndexNumKeyAtts: 1,
        reversalTxIndexKeyColumns: ["user_id"],
        reversalTxIndexColumns: ["user_id", "reversal_transaction_id"],
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (user_id) INCLUDE (reversal_transaction_id) WHERE (reversal_transaction_id IS NOT NULL)",
      },
      {
        reversalTxIndexPredicate: null,
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id)",
      },
      {
        reversalTxIndexPredicate: "(reversal_transaction_id IS NULL)",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE (reversal_transaction_id IS NULL)",
      },
      {
        reversalTxIndexPredicate: "(NOT (reversal_transaction_id IS NULL))",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE (NOT (reversal_transaction_id IS NULL))",
      },
      // Casts around reversal_transaction_id or outer predicate result MUST be rejected
      {
        reversalTxIndexPredicate: "((reversal_transaction_id)::text IS NOT NULL)",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE ((reversal_transaction_id)::text IS NOT NULL)",
      },
      {
        reversalTxIndexPredicate: "((reversal_transaction_id)::varchar(1) IS NOT NULL)",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE ((reversal_transaction_id)::varchar(1) IS NOT NULL)",
      },
      {
        reversalTxIndexPredicate: "((reversal_transaction_id IS NOT NULL)::text)",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE ((reversal_transaction_id IS NOT NULL)::text)",
      },
      {
        reversalTxIndexPredicate:
          "(((reversal_transaction_id)::text IS NOT NULL) AND ((entry_type)::text = 'reversal'::text))",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE (((reversal_transaction_id)::text IS NOT NULL) AND ((entry_type)::text = 'reversal'::text))",
      },
      {
        reversalTxIndexPredicate: "(linked_transaction_id IS NOT NULL)",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE (linked_transaction_id IS NOT NULL)",
      },
      {
        reversalTxIndexPredicate:
          "((reversal_transaction_id IS NOT NULL) AND (reversal_transaction_id <> 999))",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE ((reversal_transaction_id IS NOT NULL) AND (reversal_transaction_id <> 999))",
      },
      {
        reversalTxIndexPredicate:
          "((reversal_transaction_id IS NOT NULL) AND ((entry_type)::text = 'reversal'::text))",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE ((reversal_transaction_id IS NOT NULL) AND ((entry_type)::text = 'reversal'::text))",
      },
      {
        reversalTxIndexPredicate:
          "((reversal_transaction_id IS NOT NULL) OR (reversal_tx_type IS NOT NULL))",
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.savings_goal_contributions USING btree (reversal_transaction_id) WHERE ((reversal_transaction_id IS NOT NULL) OR (reversal_tx_type IS NOT NULL))",
      },
      {
        reversalTxIndexDef:
          "CREATE INDEX idx_goal_contributions_reversal_tx ON public.other_table USING btree (reversal_transaction_id) WHERE (reversal_transaction_id IS NOT NULL)",
      },
    ]) {
      const badIdxClient = createFakeMigrationClient({
        existingSchema: {
          ...stage4BaseSchema,
          ...badIndexConfig,
        },
      });
      const badIdxStatus = await verifyDatabaseSchema(badIdxClient.client);
      assert.equal(badIdxStatus.reversalTransactionLinks.hasReversalTxIndex, false);
      assert.equal(badIdxStatus.reversalTransactionLinksReady, false);
      assert.equal(badIdxStatus.readyForStage4, false);
    }

    // Missing trigger must prevent readyForStage4 while preserving readyForStage3B
    const missingTriggerClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: false,
        hasReversalTransactionColumns: true,
      },
    });
    const missingTriggerStatus = await verifyDatabaseSchema(
      missingTriggerClient.client
    );
    assert.equal(missingTriggerStatus.readyForStage3B, true);
    assert.equal(missingTriggerStatus.readyForStage4, false);

    // Disabled trigger ('D') and replica-only trigger ('R') must fail readyForStage4
    for (const disabledState of ["D", "R"] as const) {
      const disabledTriggerClient = createFakeMigrationClient({
        existingSchema: {
          hasUsers: true,
          usersActiveExists: true,
          hasTransactions: true,
          transactionsDateType: "timestamp with time zone",
          transactionsCategoryExists: true,
          transactionsUserIdNotNull: true,
          transactionsHasIdUserUnique: true,
          transactionsHasIdUserTypeUnique: true,
          hasMonthlyBudgets: true,
          hasSavingsGoals: true,
          hasSavingsGoalContributions: true,
          hasRecurringExpenseRules: true,
          hasUpcomingExpenses: true,
          contributionsImmutabilityTriggerExists: true,
          contributionsImmutabilityTriggerEnabledState: disabledState,
          hasReversalTransactionColumns: true,
        },
      });
      const disabledStatus = await verifyDatabaseSchema(
        disabledTriggerClient.client
      );
      assert.equal(disabledStatus.readyForStage3B, true);
      assert.equal(disabledStatus.contributionsImmutabilityTriggerExists, false);
      assert.equal(disabledStatus.readyForStage4, false);
    }

    // Always-enabled trigger ('A') must be accepted as enabled
    const alwaysTriggerClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        contributionsImmutabilityTriggerEnabledState: "A",
        hasReversalTransactionColumns: true,
      },
    });
    const alwaysTriggerStatus = await verifyDatabaseSchema(alwaysTriggerClient.client);
    assert.equal(alwaysTriggerStatus.contributionsImmutabilityTriggerExists, true);
    assert.equal(alwaysTriggerStatus.readyForStage4, true);

    // Deferrable unique constraints on transactions must be rejected
    const deferrableClient = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsIdUserDeferrable: true,
        transactionsHasIdUserTypeUnique: true,
        transactionsIdUserTypeDeferrable: false,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
      },
    });
    const deferrableStatus = await verifyDatabaseSchema(deferrableClient.client);
    assert.equal(deferrableStatus.transactionsOwnership.hasIdUserUnique, false);
    assert.equal(deferrableStatus.transactionsOwnership.hasIdUserTypeUnique, true);
    assert.equal(deferrableStatus.readyForStage4, false);

    // verifyDatabaseSchema must remain strictly read-only
    const allReadOnlyQueries = stage4CompleteClient.getState().executedSql;
    assert.equal(
      allReadOnlyQueries.some((sql) =>
        /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|BEGIN|COMMIT)\b/i.test(sql)
      ),
      false
    );
  });

  it("010 enforces reversal transaction composite FK, uniqueness, ON DELETE RESTRICT, and consistency rules", () => {
    assert.equal(/ON\s+DELETE\s+CASCADE/i.test(sql010), false);
    assert.match(sql010, /to_regclass\('public\.savings_goals'\)\s+IS\s+NULL/);
    assert.match(
      sql010,
      /to_regclass\('public\.savings_goal_contributions'\)\s+IS\s+NULL/
    );
    assert.match(sql010, /AND NOT c\.condeferrable\s+AND NOT c\.condeferred/);
    assert.match(sql010, /ADD CONSTRAINT uq_goal_contrib_reversal_tx UNIQUE \(reversal_transaction_id\)/);
    assert.match(
      sql010,
      /ADD CONSTRAINT fk_goal_contrib_reversal_tx_owner_type\s+FOREIGN KEY \(reversal_transaction_id, user_id, reversal_tx_type\)\s+REFERENCES transactions\(id, user_id, type\)\s+ON DELETE RESTRICT/
    );
    assert.match(
      sql010,
      /reversed_entry_type = 'deposit' AND reversal_tx_type = 'income'/
    );
    assert.match(
      sql010,
      /reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings'/
    );
    assert.match(sql010, /CREATE INDEX idx_goal_contributions_reversal_tx/);
  });

  it("011 replaces chk_goal_contrib_reversal_tx_consistency with strict Boolean IS TRUE semantics and preflight check", () => {
    assert.equal(/ON\s+DELETE\s+CASCADE/i.test(sql011), false);
    assert.equal(/^\s*(BEGIN|COMMIT)\s*;/im.test(sql011), false);
    assert.match(sql011, /to_regclass\('public\.savings_goals'\)\s+IS\s+NULL/);
    assert.match(
      sql011,
      /to_regclass\('public\.savings_goal_contributions'\)\s+IS\s+NULL/
    );
    assert.match(sql011, /column_name = 'reversal_transaction_id'/);
    assert.match(sql011, /column_name = 'reversal_tx_type'/);
    assert.match(sql011, /WHERE NOT \(/);
    assert.match(
      sql011,
      /DROP CONSTRAINT IF EXISTS chk_goal_contrib_reversal_tx_consistency/
    );
    assert.match(
      sql011,
      /ADD CONSTRAINT chk_goal_contrib_reversal_tx_consistency CHECK/
    );
    assert.match(sql011, /entry_type IN \('deposit', 'withdrawal'\)/);
    assert.match(sql011, /reversed_entry_type IN \('deposit', 'withdrawal'\)/);
    assert.match(sql011, /reversal_tx_type IS NOT NULL/);
    assert.match(
      sql011,
      /\(reversed_entry_type = 'deposit' AND reversal_tx_type = 'income'\)/
    );
    assert.match(
      sql011,
      /\(reversed_entry_type = 'withdrawal' AND reversal_tx_type = 'savings'\)/
    );
    assert.match(sql011, /\)\s*IS TRUE\s*\);/);
  });

  it("verifyProductionSchemaReadiness enforces Stage 4 readiness across all NODE_ENV values when real DB is configured", async () => {
    const baseSchema = (overrides: Partial<SchemaVerificationResult>): SchemaVerificationResult =>
      ({
        schemaMigrationsExists: true,
        appliedMigrations: [],
        transactionsExists: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryColumn: {
          exists: true,
          dataType: "character varying",
          maxLength: 100,
          defaultValue: "'Uncategorized'::character varying",
        },
        transactionCounts: { total: 0, uncategorized: 0, nullCategory: 0 },
        usersActiveExists: true,
        notificationsExists: true,
        userLimitsExists: true,
        monthlyBudgetsTable: { exists: true, columns: [], constraints: [], indexes: [] },
        transactionsIndexes: [],
        readyForStage3B: true,
        stage4Tables: {
          savingsGoalsExists: true,
          savingsGoalContributionsExists: true,
          recurringExpenseRulesExists: true,
          upcomingExpensesExists: true,
        },
        transactionsOwnership: {
          userIdNotNull: true,
          hasIdUserUnique: true,
          hasIdUserTypeUnique: true,
        },
        contributionsImmutabilityTriggerExists: true,
        reversalTransactionLinksReady: true,
        reversalTransactionLinks: {
          columnsExist: true,
          hasUniqueReversalTxConstraint: true,
          hasCompositeFkToTransactions: true,
          fkOnDeleteRestrict: true,
          hasConsistencyCheckConstraint: true,
          hasReversalTxIndex: true,
        },
        readyForStage4: true,
        ...overrides,
      });

    // 1. Missing DATABASE_URL (mock mode) or Stage 4 disabled outside production skips check
    let verifiedCalls = 0;
    await verifyProductionSchemaReadiness({
      nodeEnv: "development",
      databaseUrl: "postgres://example",
      enableStage4Routes: "false",
      verifySchema: async () => {
        verifiedCalls += 1;
        return baseSchema({ readyForStage3B: false, readyForStage4: false });
      },
    });
    await verifyProductionSchemaReadiness({
      nodeEnv: "production",
      databaseUrl: "",
      verifySchema: async () => {
        verifiedCalls += 1;
        return baseSchema({ readyForStage3B: false, readyForStage4: false });
      },
    });
    assert.equal(verifiedCalls, 0);

    // 2. Outside production (development, staging, test) with real DB & Stage 4 enabled MUST enforce readyForStage4
    for (const env of ["development", "staging", "test"]) {
      await assert.rejects(
        () =>
          verifyProductionSchemaReadiness({
            nodeEnv: env,
            databaseUrl: "postgres://example",
            verifySchema: async () =>
              baseSchema({
                readyForStage3B: true,
                reversalTransactionLinksReady: false,
                readyForStage4: false,
              }),
          }),
        /Stage 4/i
      );

      await verifyProductionSchemaReadiness({
        nodeEnv: env,
        databaseUrl: "postgres://example",
        verifySchema: async () => baseSchema({ readyForStage3B: true, readyForStage4: true }),
      });
    }

    // 3. Production fails when Stage 3B is not ready
    await assert.rejects(
      () =>
        verifyProductionSchemaReadiness({
          nodeEnv: "production",
          databaseUrl: "postgres://example",
          verifySchema: async () => baseSchema({ readyForStage3B: false, readyForStage4: false }),
        }),
      /Stage 3B/i
    );

    // 4. Production fails when Stage 4 is enabled and Stage 4 schema (incl. 010) is incomplete
    await assert.rejects(
      () =>
        verifyProductionSchemaReadiness({
          nodeEnv: "production",
          databaseUrl: "postgres://example",
          enableStage4Routes: "true",
          verifySchema: async () =>
            baseSchema({
              readyForStage3B: true,
              reversalTransactionLinksReady: false,
              readyForStage4: false,
            }),
        }),
      /Stage 4/i
    );

    // 5. Production allows Stage-3B-only when ENABLE_STAGE4_ROUTES=false, and succeeds when both ready
    await verifyProductionSchemaReadiness({
      nodeEnv: "production",
      databaseUrl: "postgres://example",
      enableStage4Routes: "false",
      verifySchema: async () => baseSchema({ readyForStage3B: true, readyForStage4: false }),
    });
    await verifyProductionSchemaReadiness({
      nodeEnv: "production",
      databaseUrl: "postgres://example",
      verifySchema: async () => baseSchema({ readyForStage3B: true, readyForStage4: true }),
    });

    // 6. Non-mock pool with DATABASE_URL unset must STILL enforce readiness
    const nonMockPool = { query: async () => ({ rows: [], rowCount: 0 }), connect: async () => ({}) };
    await assert.rejects(
      () =>
        verifyProductionSchemaReadiness({
          nodeEnv: "development",
          databaseUrl: "",
          dbPool: nonMockPool,
          verifySchema: async () =>
            baseSchema({
              readyForStage3B: true,
              reversalTransactionLinksReady: false,
              readyForStage4: false,
            }),
        }),
      /Stage 4/i
    );
    await verifyProductionSchemaReadiness({
      nodeEnv: "development",
      databaseUrl: "",
      dbPool: nonMockPool,
      verifySchema: async () => baseSchema({ readyForStage3B: true, readyForStage4: true }),
    });

    // 7. Injected custom pool without verifySchema override MUST query that custom pool (not global pool)
    const incompleteFakeCustomPool = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        hasReversalTransactionColumns: false,
      },
    });
    const customPoolWithConnectIncomplete = {
      query: incompleteFakeCustomPool.client.query.bind(incompleteFakeCustomPool.client),
      connect: async () => incompleteFakeCustomPool.client,
    };
    await assert.rejects(
      () =>
        verifyProductionSchemaReadiness({
          nodeEnv: "development",
          databaseUrl: "",
          dbPool: customPoolWithConnectIncomplete,
        }),
      /Stage 4/i
    );
    assert.ok(
      incompleteFakeCustomPool.getState().executedSql.length > 0,
      "Expected verifyProductionSchemaReadiness to execute schema checks against the injected custom pool"
    );

    const completeFakeCustomPool = createFakeMigrationClient({
      existingSchema: {
        hasUsers: true,
        usersActiveExists: true,
        hasTransactions: true,
        transactionsDateType: "timestamp with time zone",
        transactionsCategoryExists: true,
        transactionsUserIdNotNull: true,
        transactionsHasIdUserUnique: true,
        transactionsHasIdUserTypeUnique: true,
        hasMonthlyBudgets: true,
        hasSavingsGoals: true,
        hasSavingsGoalContributions: true,
        hasRecurringExpenseRules: true,
        hasUpcomingExpenses: true,
        contributionsImmutabilityTriggerExists: true,
        hasReversalTransactionColumns: true,
      },
    });
    const customPoolWithConnectComplete = {
      query: completeFakeCustomPool.client.query.bind(completeFakeCustomPool.client),
      connect: async () => completeFakeCustomPool.client,
    };
    await verifyProductionSchemaReadiness({
      nodeEnv: "production",
      databaseUrl: "",
      dbPool: customPoolWithConnectComplete,
    });
    assert.ok(
      completeFakeCustomPool
        .getState()
        .executedSql.some((s) => s.includes("chk_goal_contrib_reversal_tx_consistency") || s.includes("pg_constraint")),
      "Expected injected custom pool to receive catalog queries when default verifier runs"
    );
  });
});
