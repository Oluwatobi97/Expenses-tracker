import { Pool } from "pg";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

export const MIGRATION_ADVISORY_LOCK_ID = 73910421;
export const EXCLUDED_MIGRATIONS = new Set<string>(["002_fix_timestamp.sql"]);

export interface QueryResultLike {
  rows: any[];
  rowCount?: number | null;
}

export interface QueryClientLike {
  query: (sql: string, params?: any[]) => Promise<QueryResultLike>;
  release?: () => void;
}

export interface MigrationOptions {
  client?: QueryClientLike;
  migrationsDir?: string;
  logger?: Pick<Console, "log" | "warn" | "error">;
}

export interface SchemaVerificationResult {
  schemaMigrationsExists: boolean;
  appliedMigrations: Array<{ version: string; checksum: string; applied_at?: string }>;
  transactionsExists: boolean;
  transactionsDateType: string | null;
  transactionsCategoryColumn: {
    exists: boolean;
    dataType: string | null;
    maxLength: number | null;
    defaultValue: string | null;
  };
  transactionCounts: {
    total: number;
    uncategorized: number | null;
    nullCategory: number | null;
  };
  usersActiveExists: boolean;
  notificationsExists: boolean;
  userLimitsExists: boolean;
  monthlyBudgetsTable: {
    exists: boolean;
    columns: Array<{ name: string; dataType: string; nullable: string }>;
    constraints: Array<{ name: string; type: string; definition: string }>;
    indexes: string[];
  };
  transactionsIndexes: string[];
  readyForStage3B: boolean;
  stage4Tables: {
    savingsGoalsExists: boolean;
    savingsGoalContributionsExists: boolean;
    recurringExpenseRulesExists: boolean;
    upcomingExpensesExists: boolean;
  };
  transactionsOwnership: {
    userIdNotNull: boolean;
    hasIdUserUnique: boolean;
    hasIdUserTypeUnique: boolean;
  };
  contributionsImmutabilityTriggerExists: boolean;
  reversalTransactionLinksReady: boolean;
  reversalTransactionLinks: {
    columnsExist: boolean;
    hasUniqueReversalTxConstraint: boolean;
    hasCompositeFkToTransactions: boolean;
    fkOnDeleteRestrict: boolean;
    hasConsistencyCheckConstraint: boolean;
    hasReversalTxIndex: boolean;
  };
  readyForStage4: boolean;
}

export function resolveMigrationsDir(customDir?: string): string {
  if (customDir) return customDir;

  const isProduction = process.env.NODE_ENV === "production";
  const prodDir = path.join(process.cwd(), "dist", "db", "migrations");
  const localDir = path.join(__dirname, "migrations");

  if (isProduction && fs.existsSync(prodDir)) {
    return prodDir;
  }
  if (fs.existsSync(localDir)) {
    return localDir;
  }
  return prodDir;
}

export function computeChecksum(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

export function listMigrationFiles(migrationsDir: string): string[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }
  return fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

async function inspectBaselineState(client: QueryClientLike) {
  const tablesRes = await client.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name IN (
         'users',
         'transactions',
         'notifications',
         'user_limits',
         'monthly_category_budgets',
         'savings_goals',
         'savings_goal_contributions',
         'recurring_expense_rules',
         'upcoming_expenses',
         'schema_migrations'
       )`
  );
  const tableSet = new Set(tablesRes.rows.map((r) => String(r.table_name)));

  const colsRes = await client.query(
    `SELECT table_name, column_name, data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND (
         (table_name = 'users' AND column_name = 'active')
         OR (table_name = 'transactions' AND column_name IN ('date', 'category'))
       )`
  );

  let usersActiveExists = false;
  let transactionsDateType: string | null = null;
  let transactionsCategoryExists = false;

  for (const row of colsRes.rows) {
    if (row.table_name === "users" && row.column_name === "active") {
      usersActiveExists = true;
    } else if (row.table_name === "transactions" && row.column_name === "date") {
      transactionsDateType = String(row.data_type);
    } else if (row.table_name === "transactions" && row.column_name === "category") {
      transactionsCategoryExists = true;
    }
  }

  return {
    hasUsers: tableSet.has("users"),
    hasTransactions: tableSet.has("transactions"),
    hasNotifications: tableSet.has("notifications"),
    hasUserLimits: tableSet.has("user_limits"),
    hasMonthlyBudgets: tableSet.has("monthly_category_budgets"),
    hasSavingsGoals: tableSet.has("savings_goals"),
    hasSavingsGoalContributions: tableSet.has("savings_goal_contributions"),
    hasRecurringExpenseRules: tableSet.has("recurring_expense_rules"),
    hasUpcomingExpenses: tableSet.has("upcoming_expenses"),
    hasSchemaMigrations: tableSet.has("schema_migrations"),
    usersActiveExists,
    transactionsDateType,
    transactionsCategoryExists,
  };
}

export async function runMigrations(options: MigrationOptions = {}): Promise<{
  applied: string[];
  baselined: string[];
  skipped: string[];
}> {
  const logger = options.logger ?? console;
  let ownedPool: Pool | null = null;
  let client: QueryClientLike;

  if (options.client) {
    client = options.client;
  } else {
    if (!process.env.DATABASE_URL) {
      logger.warn(
        "[AI Studio] DATABASE_URL not set — skipping SQL migrations (in-memory mock active)"
      );
      return { applied: [], baselined: [], skipped: [] };
    }

    const sslConfig =
      process.env.SSL_ENABLED === "true"
        ? { rejectUnauthorized: false }
        : process.env.SSL_ENABLED === "false"
        ? false
        : process.env.NODE_ENV === "production"
        ? { rejectUnauthorized: false }
        : false;

    ownedPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: sslConfig,
    });
    client = await ownedPool.connect();
  }

  const applied: string[] = [];
  const baselined: string[] = [];
  const skipped: string[] = [];
  let lockAcquired = false;

  try {
    await client.query("SELECT pg_advisory_lock($1)", [
      MIGRATION_ADVISORY_LOCK_ID,
    ]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(255) PRIMARY KEY,
        checksum VARCHAR(64) NOT NULL,
        applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const appliedRes = await client.query(
      "SELECT version, checksum FROM schema_migrations ORDER BY version ASC"
    );
    const appliedMap = new Map<string, string>(
      appliedRes.rows.map((r) => [String(r.version), String(r.checksum)])
    );

    const migrationsDir = resolveMigrationsDir(options.migrationsDir);
    const files = listMigrationFiles(migrationsDir);
    const baseline = await inspectBaselineState(client);

    // Baseline check for an existing database created before schema_migrations existed
    const baselineRequirements: Record<string, boolean> = {
      "001_initial_schema.sql": baseline.hasUsers && baseline.hasTransactions,
      "003_add_active_to_users.sql": baseline.hasUsers && baseline.usersActiveExists,
      "004_create_notifications_table.sql": baseline.hasNotifications,
      "005_create_user_limits_table.sql": baseline.hasUserLimits,
    };

    for (const file of files) {
      const filePath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(filePath, "utf8");
      const checksum = computeChecksum(sql);

      if (EXCLUDED_MIGRATIONS.has(file)) {
        if (!appliedMap.has(file)) {
          if (
            baseline.transactionsDateType &&
            baseline.transactionsDateType.toLowerCase() === "bigint"
          ) {
            await client.query(
              "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
              [file, checksum]
            );
            appliedMap.set(file, checksum);
            baselined.push(file);
          } else {
            const skipMarker = "skipped:non-bigint-date-schema";
            await client.query(
              "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
              [file, skipMarker]
            );
            appliedMap.set(file, skipMarker);
            skipped.push(file);
            logger.log(
              `[Migrate] Recorded ${file} as skipped (transactions.date is ${
                baseline.transactionsDateType ?? "not bigint"
              })`
            );
          }
        } else {
          skipped.push(file);
        }
        continue;
      }

      if (appliedMap.has(file)) {
        const recordedChecksum = appliedMap.get(file)!;
        if (!recordedChecksum.startsWith("skipped:") && recordedChecksum !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${file}. Expected ${recordedChecksum}, got ${checksum}.`
          );
        }
        continue;
      }

      if (baselineRequirements[file] === true) {
        await client.query(
          "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
          [file, checksum]
        );
        appliedMap.set(file, checksum);
        baselined.push(file);
        logger.log(`[Migrate] Verified existing schema and baselined ${file}`);
        continue;
      }

      // Execute pending migration inside its own transaction
      logger.log(`[Migrate] Applying pending migration: ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
          [file, checksum]
        );
        await client.query("COMMIT");
        appliedMap.set(file, checksum);
        applied.push(file);
        logger.log(`[Migrate] Applied ${file} successfully`);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }

    return { applied, baselined, skipped };
  } finally {
    if (lockAcquired) {
      await client
        .query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_ID])
        .catch(() => {});
    }
    if (client.release && !options.client) {
      client.release();
    }
    if (ownedPool) {
      await ownedPool.end();
    }
  }
}

export async function verifyDatabaseSchema(
  client: QueryClientLike
): Promise<SchemaVerificationResult> {
  const baseline = await inspectBaselineState(client);

  let appliedMigrations: Array<{
    version: string;
    checksum: string;
    applied_at?: string;
  }> = [];
  if (baseline.hasSchemaMigrations) {
    const migRes = await client.query(
      "SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version ASC"
    );
    appliedMigrations = migRes.rows.map((r) => ({
      version: String(r.version),
      checksum: String(r.checksum),
      applied_at: r.applied_at ? String(r.applied_at) : undefined,
    }));
  }

  let categoryColInfo = {
    exists: false,
    dataType: null as string | null,
    maxLength: null as number | null,
    defaultValue: null as string | null,
  };

  if (baseline.hasTransactions) {
    const catColRes = await client.query(
      `SELECT data_type, character_maximum_length, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'category'`
    );
    if (catColRes.rows.length > 0) {
      const row = catColRes.rows[0];
      categoryColInfo = {
        exists: true,
        dataType: row.data_type ? String(row.data_type) : null,
        maxLength:
          row.character_maximum_length !== null
            ? Number(row.character_maximum_length)
            : null,
        defaultValue: row.column_default ? String(row.column_default) : null,
      };
    }
  }

  let transactionCounts = {
    total: 0,
    uncategorized: null as number | null,
    nullCategory: null as number | null,
  };

  if (baseline.hasTransactions) {
    if (categoryColInfo.exists) {
      const cntRes = await client.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE category = 'Uncategorized')::int AS uncategorized,
           COUNT(*) FILTER (WHERE category IS NULL)::int AS null_category
         FROM transactions`
      );
      if (cntRes.rows.length > 0) {
        transactionCounts = {
          total: Number(cntRes.rows[0].total),
          uncategorized: Number(cntRes.rows[0].uncategorized),
          nullCategory: Number(cntRes.rows[0].null_category),
        };
      }
    } else {
      const cntRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM transactions`
      );
      if (cntRes.rows.length > 0) {
        transactionCounts.total = Number(cntRes.rows[0].total);
      }
    }
  }

  let monthlyColumns: Array<{ name: string; dataType: string; nullable: string }> =
    [];
  let monthlyConstraints: Array<{
    name: string;
    type: string;
    definition: string;
  }> = [];
  let monthlyIndexes: string[] = [];

  if (baseline.hasMonthlyBudgets) {
    const colRes = await client.query(
      `SELECT column_name, data_type, is_nullable
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'monthly_category_budgets'
       ORDER BY ordinal_position`
    );
    monthlyColumns = colRes.rows.map((r) => ({
      name: String(r.column_name),
      dataType: String(r.data_type),
      nullable: String(r.is_nullable),
    }));

    const conRes = await client.query(
      `SELECT conname, contype, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid = 'public.monthly_category_budgets'::regclass
       ORDER BY conname`
    );
    monthlyConstraints = conRes.rows.map((r) => ({
      name: String(r.conname),
      type: String(r.contype),
      definition: String(r.definition),
    }));

    const idxRes = await client.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'monthly_category_budgets'
       ORDER BY indexname`
    );
    monthlyIndexes = idxRes.rows.map((r) => String(r.indexname));
  }

  let transactionsIndexes: string[] = [];
  if (baseline.hasTransactions) {
    const txIdxRes = await client.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'transactions'
       ORDER BY indexname`
    );
    transactionsIndexes = txIdxRes.rows.map((r) => String(r.indexname));
  }

  let transactionsOwnership = {
    userIdNotNull: false,
    hasIdUserUnique: false,
    hasIdUserTypeUnique: false,
  };

  if (baseline.hasTransactions) {
    const txUserAttrRes = await client.query(
      `SELECT a.attnotnull
       FROM pg_attribute a
       WHERE a.attrelid = 'public.transactions'::regclass
         AND a.attname = 'user_id'
         AND NOT a.attisdropped`
    );
    if (txUserAttrRes.rows.length > 0) {
      transactionsOwnership.userIdNotNull = Boolean(txUserAttrRes.rows[0].attnotnull);
    }

    const txConRes = await client.query(
      `SELECT c.conname, c.contype, c.condeferrable, c.condeferred,
         (
           SELECT array_agg(a.attname::text ORDER BY k.ord)
           FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
         ) AS columns
       FROM pg_constraint c
       WHERE c.conrelid = 'public.transactions'::regclass
         AND c.contype IN ('u', 'p')
         AND NOT c.condeferrable
         AND NOT c.condeferred`
    );
    for (const row of txConRes.rows) {
      if (row.condeferrable === true || row.condeferred === true) {
        continue;
      }
      const colsRaw = row.columns;
      const cols: string[] = Array.isArray(colsRaw)
        ? colsRaw.map((c: unknown) => String(c))
        : typeof colsRaw === "string"
        ? colsRaw
            .replace(/^\{|\}$/g, "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      if (cols.length === 2 && cols[0] === "id" && cols[1] === "user_id") {
        transactionsOwnership.hasIdUserUnique = true;
      } else if (
        cols.length === 3 &&
        cols[0] === "id" &&
        cols[1] === "user_id" &&
        cols[2] === "type"
      ) {
        transactionsOwnership.hasIdUserTypeUnique = true;
      }
    }
  }

  const normalizePgNameArray = (raw: unknown): string[] => {
    if (Array.isArray(raw)) {
      return raw.map((c) => String(c));
    }
    if (typeof raw === "string") {
      return raw
        .replace(/^\{|\}$/g, "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [];
  };

  let contributionsImmutabilityTriggerExists = false;
  const reversalTransactionLinks = {
    columnsExist: false,
    hasUniqueReversalTxConstraint: false,
    hasCompositeFkToTransactions: false,
    fkOnDeleteRestrict: false,
    hasConsistencyCheckConstraint: false,
    hasReversalTxIndex: false,
  };
  let reversalTransactionLinksReady = false;

  if (baseline.hasSavingsGoalContributions) {
    const trigRes = await client.query(
      `SELECT t.tgname, t.tgenabled
       FROM pg_trigger t
       WHERE t.tgrelid = 'public.savings_goal_contributions'::regclass
         AND NOT t.tgisinternal
         AND t.tgname = 'trg_goal_contrib_immutable'
         AND t.tgenabled IN ('O', 'A')`
    );
    contributionsImmutabilityTriggerExists = trigRes.rows.some(
      (r) =>
        String(r.tgname) === "trg_goal_contrib_immutable" &&
        (String(r.tgenabled) === "O" || String(r.tgenabled) === "A")
    );

    const revColRes = await client.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'savings_goal_contributions'
         AND column_name IN ('reversal_transaction_id', 'reversal_tx_type')`
    );
    const revCols = new Set(revColRes.rows.map((r) => String(r.column_name)));
    reversalTransactionLinks.columnsExist =
      revCols.has("reversal_transaction_id") && revCols.has("reversal_tx_type");

    const revConRes = await client.query(
      `SELECT c.conname,
              c.contype,
              c.confdeltype,
              c.condeferrable,
              c.condeferred,
              pg_get_constraintdef(c.oid) AS definition,
              rn.nspname AS referenced_schema,
              rc.relname AS referenced_table,
              (
                SELECT array_agg(a.attname::text ORDER BY k.ord)
                FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
              ) AS local_columns,
              CASE
                WHEN c.confrelid <> 0 AND c.confkey IS NOT NULL THEN (
                  SELECT array_agg(a.attname::text ORDER BY k.ord)
                  FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
                )
                ELSE NULL
              END AS referenced_columns
       FROM pg_constraint c
       LEFT JOIN pg_class rc ON rc.oid = c.confrelid
       LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
       WHERE c.conrelid = 'public.savings_goal_contributions'::regclass
         AND c.contype IN ('f', 'u', 'c')
         AND NOT c.condeferrable
         AND NOT c.condeferred
       ORDER BY c.conname`
    );

    for (const row of revConRes.rows) {
      if (row.condeferrable === true || row.condeferred === true) {
        continue;
      }
      const conname = String(row.conname ?? "");
      const contype = String(row.contype);
      const definition = String(row.definition ?? "");
      const localCols = normalizePgNameArray(row.local_columns);
      const refCols = normalizePgNameArray(row.referenced_columns);
      const refSchema =
        row.referenced_schema !== null && row.referenced_schema !== undefined
          ? String(row.referenced_schema)
          : "";
      const refTable =
        row.referenced_table !== null && row.referenced_table !== undefined
          ? String(row.referenced_table)
          : "";

      if (
        contype === "u" &&
        localCols.length === 1 &&
        localCols[0] === "reversal_transaction_id"
      ) {
        reversalTransactionLinks.hasUniqueReversalTxConstraint = true;
      }

      if (
        contype === "f" &&
        (refSchema === "public" || refSchema === "") &&
        refTable === "transactions" &&
        localCols.length === 3 &&
        localCols[0] === "reversal_transaction_id" &&
        localCols[1] === "user_id" &&
        localCols[2] === "reversal_tx_type" &&
        refCols.length === 3 &&
        refCols[0] === "id" &&
        refCols[1] === "user_id" &&
        refCols[2] === "type"
      ) {
        reversalTransactionLinks.hasCompositeFkToTransactions = true;
        if (String(row.confdeltype) === "r") {
          reversalTransactionLinks.fkOnDeleteRestrict = true;
        }
      }

      if (
        contype === "c" &&
        conname === "chk_goal_contrib_reversal_tx_consistency" &&
        /reversal_transaction_id/i.test(definition) &&
        /reversal_tx_type/i.test(definition) &&
        /deposit/i.test(definition) &&
        /income/i.test(definition) &&
        /withdrawal/i.test(definition) &&
        /savings/i.test(definition)
      ) {
        reversalTransactionLinks.hasConsistencyCheckConstraint = true;
      }
    }

    const revIdxRes = await client.query(
      `SELECT indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'savings_goal_contributions'
         AND indexname = 'idx_goal_contributions_reversal_tx'`
    );
    reversalTransactionLinks.hasReversalTxIndex = revIdxRes.rows.some((r) => {
      const idxName = String(r.indexname ?? "");
      const idxDef = String(r.indexdef ?? "");
      return (
        idxName === "idx_goal_contributions_reversal_tx" &&
        (!idxDef ||
          (/reversal_transaction_id/i.test(idxDef) &&
            /WHERE\s+\(?reversal_transaction_id\s+IS\s+NOT\s+NULL\)?/i.test(idxDef)))
      );
    });

    reversalTransactionLinksReady =
      reversalTransactionLinks.columnsExist &&
      reversalTransactionLinks.hasUniqueReversalTxConstraint &&
      reversalTransactionLinks.hasCompositeFkToTransactions &&
      reversalTransactionLinks.fkOnDeleteRestrict &&
      reversalTransactionLinks.hasConsistencyCheckConstraint &&
      reversalTransactionLinks.hasReversalTxIndex &&
      transactionsOwnership.hasIdUserTypeUnique;
  }

  const readyForStage3B =
    baseline.hasUsers &&
    baseline.hasTransactions &&
    categoryColInfo.exists &&
    baseline.hasMonthlyBudgets;

  const readyForStage4 =
    readyForStage3B &&
    transactionsOwnership.userIdNotNull &&
    transactionsOwnership.hasIdUserUnique &&
    transactionsOwnership.hasIdUserTypeUnique &&
    baseline.hasSavingsGoals &&
    baseline.hasSavingsGoalContributions &&
    baseline.hasRecurringExpenseRules &&
    baseline.hasUpcomingExpenses &&
    contributionsImmutabilityTriggerExists &&
    reversalTransactionLinksReady;

  return {
    schemaMigrationsExists: baseline.hasSchemaMigrations,
    appliedMigrations,
    transactionsExists: baseline.hasTransactions,
    transactionsDateType: baseline.transactionsDateType,
    transactionsCategoryColumn: categoryColInfo,
    transactionCounts,
    usersActiveExists: baseline.usersActiveExists,
    notificationsExists: baseline.hasNotifications,
    userLimitsExists: baseline.hasUserLimits,
    monthlyBudgetsTable: {
      exists: baseline.hasMonthlyBudgets,
      columns: monthlyColumns,
      constraints: monthlyConstraints,
      indexes: monthlyIndexes,
    },
    transactionsIndexes,
    readyForStage3B,
    stage4Tables: {
      savingsGoalsExists: baseline.hasSavingsGoals,
      savingsGoalContributionsExists: baseline.hasSavingsGoalContributions,
      recurringExpenseRulesExists: baseline.hasRecurringExpenseRules,
      upcomingExpensesExists: baseline.hasUpcomingExpenses,
    },
    transactionsOwnership,
    contributionsImmutabilityTriggerExists,
    reversalTransactionLinksReady,
    reversalTransactionLinks,
    readyForStage4,
  };
}

// Only run migrations directly when executed as a CLI script
const invokedAsCli =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (invokedAsCli) {
  runMigrations()
    .then((result) => {
      console.log("Migration summary:", result);
      process.exit(0);
    })
    .catch((error) => {
      console.error("Migration failed:", error);
      process.exit(1);
    });
}
