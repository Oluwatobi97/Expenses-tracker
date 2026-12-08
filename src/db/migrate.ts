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

  const OPAQUE_NON_NULL_ID = Symbol("non_null_reversal_transaction_id");
  type SqlScalar = string | number | boolean | null;
  type EvalRuntimeVal = SqlScalar | typeof OPAQUE_NON_NULL_ID;
  type SqlCastSpec = {
    schema: string | null;
    baseType: string;
    modifiers: string[];
    arrayDims: number;
  };
  type SqlExpr =
    | { kind: "lit"; value: SqlScalar }
    | { kind: "col"; name: string }
    | { kind: "cast"; expr: SqlExpr; cast: SqlCastSpec }
    | { kind: "array"; items: SqlExpr[] }
    | { kind: "not"; expr: SqlExpr }
    | { kind: "and"; left: SqlExpr; right: SqlExpr }
    | { kind: "or"; left: SqlExpr; right: SqlExpr }
    | { kind: "is_null"; expr: SqlExpr; negated: boolean }
    | {
        kind: "is_bool";
        expr: SqlExpr;
        test: "TRUE" | "FALSE" | "UNKNOWN";
        negated: boolean;
      }
    | { kind: "cmp"; op: "=" | "<>"; left: SqlExpr; right: SqlExpr }
    | { kind: "in_list"; expr: SqlExpr; items: SqlExpr[]; negated: boolean }
    | {
        kind: "quantified";
        op: "=" | "<>";
        quantifier: "ANY" | "ALL";
        expr: SqlExpr;
        arrayExpr: SqlExpr;
      }
    | {
        kind: "case";
        target: SqlExpr | null;
        branches: Array<{ when: SqlExpr; then: SqlExpr }>;
        elseExpr: SqlExpr | null;
      };

  type SqlToken =
    | { type: "ident"; value: string }
    | { type: "string"; value: string }
    | { type: "number"; value: number }
    | { type: "op"; value: "=" | "<>" | "!=" | "::" }
    | { type: "punct"; value: "(" | ")" | "[" | "]" | "," | "." };

  const tokenizeSqlExpr = (input: string): SqlToken[] | null => {
    const tokens: SqlToken[] = [];
    let i = 0;
    while (i < input.length) {
      const ch = input[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === "'") {
        let str = "";
        i += 1;
        let closed = false;
        while (i < input.length) {
          if (input[i] === "'") {
            if (input[i + 1] === "'") {
              str += "'";
              i += 2;
              continue;
            }
            closed = true;
            i += 1;
            break;
          }
          str += input[i];
          i += 1;
        }
        if (!closed) return null;
        tokens.push({ type: "string", value: str });
        continue;
      }
      if (input.startsWith("::", i)) {
        tokens.push({ type: "op", value: "::" });
        i += 2;
        continue;
      }
      if (input.startsWith("<>", i)) {
        tokens.push({ type: "op", value: "<>" });
        i += 2;
        continue;
      }
      if (input.startsWith("!=", i)) {
        tokens.push({ type: "op", value: "!=" });
        i += 2;
        continue;
      }
      if (ch === "=") {
        tokens.push({ type: "op", value: "=" });
        i += 1;
        continue;
      }
      if (ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === "," || ch === ".") {
        tokens.push({ type: "punct", value: ch });
        i += 1;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < input.length && /[0-9]/.test(input[j])) j += 1;
        if (input[j] === "." && /[0-9]/.test(input[j + 1] ?? "")) {
          j += 1;
          while (j < input.length && /[0-9]/.test(input[j])) j += 1;
        }
        tokens.push({ type: "number", value: Number(input.slice(i, j)) });
        i = j;
        continue;
      }
      if (ch === '"') {
        let j = i + 1;
        let ident = "";
        let closed = false;
        while (j < input.length) {
          if (input[j] === '"') {
            if (input[j + 1] === '"') {
              ident += '"';
              j += 2;
              continue;
            }
            closed = true;
            j += 1;
            break;
          }
          ident += input[j];
          j += 1;
        }
        if (!closed || !ident) return null;
        tokens.push({ type: "ident", value: ident });
        i = j;
        continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        let j = i;
        while (j < input.length && /[a-zA-Z0-9_]/.test(input[j])) j += 1;
        tokens.push({ type: "ident", value: input.slice(i, j) });
        i = j;
        continue;
      }
      return null;
    }
    return tokens;
  };

  const parsePgArrayLiteral = (raw: string): SqlExpr[] | null => {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const items: SqlExpr[] = [];
    let idx = 0;
    while (idx < inner.length) {
      while (idx < inner.length && /\s/.test(inner[idx])) idx += 1;
      if (idx >= inner.length) return null;
      if (inner[idx] === '"') {
        idx += 1;
        let val = "";
        let closed = false;
        while (idx < inner.length) {
          if (inner[idx] === "\\") {
            if (idx + 1 >= inner.length) return null;
            val += inner[idx + 1];
            idx += 2;
            continue;
          }
          if (inner[idx] === '"') {
            closed = true;
            idx += 1;
            break;
          }
          val += inner[idx];
          idx += 1;
        }
        if (!closed) return null;
        items.push({ kind: "lit", value: val });
        while (idx < inner.length && /\s/.test(inner[idx])) idx += 1;
      } else {
        const start = idx;
        while (idx < inner.length && inner[idx] !== ",") {
          if (inner[idx] === "{" || inner[idx] === "}" || inner[idx] === '"') {
            return null;
          }
          idx += 1;
        }
        const token = inner.slice(start, idx).trim();
        if (!token) return null;
        if (token.toUpperCase() === "NULL") {
          items.push({ kind: "lit", value: null });
        } else {
          items.push({ kind: "lit", value: token });
        }
      }
      if (idx < inner.length) {
        if (inner[idx] !== ",") return null;
        idx += 1;
        if (idx >= inner.length) return null;
      }
    }
    return items;
  };

  const parseSqlBooleanExpr = (rawSql: string, stripLeadingCheck = false): SqlExpr | null => {
    const tokens = tokenizeSqlExpr(rawSql);
    if (!tokens || tokens.length === 0) return null;

    let pos = 0;
    const peek = (): SqlToken | undefined => tokens[pos];
    const consume = (): SqlToken | undefined => tokens[pos++];
    const isKeyword = (tok: SqlToken | undefined, kw: string): boolean =>
      tok?.type === "ident" && tok.value.toUpperCase() === kw;
    const matchKeyword = (kw: string): boolean => {
      if (isKeyword(peek(), kw)) {
        pos += 1;
        return true;
      }
      return false;
    };
    const matchPunct = (p: "(" | ")" | "[" | "]" | "," | "."): boolean => {
      const tok = peek();
      if (tok?.type === "punct" && tok.value === p) {
        pos += 1;
        return true;
      }
      return false;
    };
    const matchOp = (op: "=" | "<>" | "!=" | "::"): boolean => {
      const tok = peek();
      if (tok?.type === "op" && tok.value === op) {
        pos += 1;
        return true;
      }
      return false;
    };

    if (stripLeadingCheck) {
      matchKeyword("CHECK");
    }

    const parseTypeCastSpec = (): SqlCastSpec | null => {
      const first = peek();
      if (first?.type !== "ident") return null;
      consume();
      let schema: string | null = null;
      let baseType = first.value.toLowerCase();
      if (matchPunct(".")) {
        const second = peek();
        if (second?.type !== "ident") return null;
        consume();
        schema = baseType;
        baseType = second.value.toLowerCase();
      }
      // Handle multi-word PostgreSQL type names (e.g. character varying, double precision)
      if (baseType === "character" && isKeyword(peek(), "VARYING")) {
        consume();
        baseType = "character varying";
      } else if (baseType === "double" && isKeyword(peek(), "PRECISION")) {
        consume();
        baseType = "double precision";
      } else if (
        (baseType === "timestamp" || baseType === "time") &&
        (isKeyword(peek(), "WITH") || isKeyword(peek(), "WITHOUT"))
      ) {
        const wTok = peek();
        if (wTok?.type !== "ident") return null;
        consume();
        let extra = wTok.value.toLowerCase();
        if (isKeyword(peek(), "TIME")) {
          consume();
          extra += " time";
        }
        if (isKeyword(peek(), "ZONE")) {
          consume();
          extra += " zone";
        }
        baseType = `${baseType} ${extra}`;
      }

      const modifiers: string[] = [];
      if (matchPunct("(")) {
        let currentMod = "";
        let depth = 1;
        while (pos < tokens.length && depth > 0) {
          const t = consume();
          if (!t) return null;
          if (t.type === "punct" && t.value === "(") {
            depth += 1;
            currentMod += "(";
          } else if (t.type === "punct" && t.value === ")") {
            depth -= 1;
            if (depth > 0) currentMod += ")";
          } else if (t.type === "punct" && t.value === "," && depth === 1) {
            modifiers.push(currentMod.trim());
            currentMod = "";
          } else if (t.type === "string") {
            currentMod += `'${t.value}'`;
          } else if (t.type === "number") {
            currentMod += String(t.value);
          } else {
            currentMod += t.value;
          }
        }
        if (depth !== 0) return null;
        if (!currentMod.trim()) return null;
        modifiers.push(currentMod.trim());
      }

      let arrayDims = 0;
      while (matchPunct("[")) {
        if (!matchPunct("]")) return null;
        arrayDims += 1;
      }
      return { schema, baseType, modifiers, arrayDims };
    };

    const parseExpr = (): SqlExpr | null => parseOr();

    const parseOr = (): SqlExpr | null => {
      let left = parseAnd();
      if (!left) return null;
      while (matchKeyword("OR")) {
        const right = parseAnd();
        if (!right) return null;
        left = { kind: "or", left, right };
      }
      return left;
    };

    const parseAnd = (): SqlExpr | null => {
      let left = parseNot();
      if (!left) return null;
      while (matchKeyword("AND")) {
        const right = parseNot();
        if (!right) return null;
        left = { kind: "and", left, right };
      }
      return left;
    };

    const parseNot = (): SqlExpr | null => {
      if (matchKeyword("NOT")) {
        const inner = parseNot();
        if (!inner) return null;
        return { kind: "not", expr: inner };
      }
      return parseComparison();
    };

    const parseComparison = (): SqlExpr | null => {
      const lhs = parsePostfix();
      if (!lhs) return null;

      if (matchKeyword("IS")) {
        const negated = matchKeyword("NOT");
        if (matchKeyword("NULL")) {
          return { kind: "is_null", expr: lhs, negated };
        }
        if (matchKeyword("TRUE")) {
          return { kind: "is_bool", expr: lhs, test: "TRUE", negated };
        }
        if (matchKeyword("FALSE")) {
          return { kind: "is_bool", expr: lhs, test: "FALSE", negated };
        }
        if (matchKeyword("UNKNOWN")) {
          return { kind: "is_bool", expr: lhs, test: "UNKNOWN", negated };
        }
        return null;
      }

      if (isKeyword(peek(), "NOT") && isKeyword(tokens[pos + 1], "IN")) {
        consume();
        consume();
        if (!matchPunct("(")) return null;
        const items: SqlExpr[] = [];
        do {
          const item = parseExpr();
          if (!item) return null;
          items.push(item);
        } while (matchPunct(","));
        if (!matchPunct(")") || items.length === 0) return null;
        return { kind: "in_list", expr: lhs, items, negated: true };
      }

      if (matchKeyword("IN")) {
        if (!matchPunct("(")) return null;
        const items: SqlExpr[] = [];
        do {
          const item = parseExpr();
          if (!item) return null;
          items.push(item);
        } while (matchPunct(","));
        if (!matchPunct(")") || items.length === 0) return null;
        return { kind: "in_list", expr: lhs, items, negated: false };
      }

      const opTok = peek();
      if (opTok?.type === "op" && (opTok.value === "=" || opTok.value === "<>" || opTok.value === "!=")) {
        consume();
        const op: "=" | "<>" = opTok.value === "=" ? "=" : "<>";
        if (matchKeyword("ANY") || matchKeyword("SOME") || matchKeyword("ALL")) {
          const prevTok = tokens[pos - 1];
          const quant: "ANY" | "ALL" = isKeyword(prevTok, "ALL") ? "ALL" : "ANY";
          if (!matchPunct("(")) return null;
          const arrayExpr = parseExpr();
          if (!arrayExpr || !matchPunct(")")) return null;
          return {
            kind: "quantified",
            op,
            quantifier: quant,
            expr: lhs,
            arrayExpr,
          };
        }
        const rhs = parsePostfix();
        if (!rhs) return null;
        return { kind: "cmp", op, left: lhs, right: rhs };
      }

      return lhs;
    };

    const parsePostfix = (): SqlExpr | null => {
      let atom = parsePrimary();
      if (!atom) return null;
      while (matchOp("::")) {
        const cast = parseTypeCastSpec();
        if (!cast) return null;
        atom = { kind: "cast", expr: atom, cast };
      }
      return atom;
    };

    const parsePrimary = (): SqlExpr | null => {
      if (matchPunct("(")) {
        const inner = parseExpr();
        if (!inner || !matchPunct(")")) return null;
        return inner;
      }
      if (matchKeyword("ARRAY")) {
        if (!matchPunct("[")) return null;
        const items: SqlExpr[] = [];
        if (!matchPunct("]")) {
          do {
            const item = parseExpr();
            if (!item) return null;
            items.push(item);
          } while (matchPunct(","));
          if (!matchPunct("]")) return null;
        }
        return { kind: "array", items };
      }
      if (matchKeyword("CASE")) {
        let target: SqlExpr | null = null;
        if (!isKeyword(peek(), "WHEN")) {
          target = parseExpr();
          if (!target) return null;
        }
        const branches: Array<{ when: SqlExpr; then: SqlExpr }> = [];
        while (matchKeyword("WHEN")) {
          const whenExpr = parseExpr();
          if (!whenExpr || !matchKeyword("THEN")) return null;
          const thenExpr = parseExpr();
          if (!thenExpr) return null;
          branches.push({ when: whenExpr, then: thenExpr });
        }
        if (branches.length === 0) return null;
        let elseExpr: SqlExpr | null = null;
        if (matchKeyword("ELSE")) {
          elseExpr = parseExpr();
          if (!elseExpr) return null;
        }
        if (!matchKeyword("END")) return null;
        return { kind: "case", target, branches, elseExpr };
      }
      const tok = peek();
      if (!tok) return null;
      if (tok.type === "string") {
        consume();
        return { kind: "lit", value: tok.value };
      }
      if (tok.type === "number") {
        consume();
        return { kind: "lit", value: tok.value };
      }
      if (tok.type === "ident") {
        const upper = tok.value.toUpperCase();
        if (upper === "TRUE") {
          consume();
          return { kind: "lit", value: true };
        }
        if (upper === "FALSE") {
          consume();
          return { kind: "lit", value: false };
        }
        if (upper === "NULL") {
          consume();
          return { kind: "lit", value: null };
        }
        consume();
        let colName = tok.value;
        while (matchPunct(".")) {
          const nextTok = peek();
          if (nextTok?.type !== "ident") return null;
          consume();
          colName = nextTok.value;
        }
        return { kind: "col", name: colName.toLowerCase() };
      }
      return null;
    };

    const ast = parseExpr();
    if (!ast || pos !== tokens.length) return null;
    return ast;
  };

  const ALLOWED_STRING_CAST_COLUMNS = new Set([
    "entry_type",
    "reversed_entry_type",
    "reversal_tx_type",
  ]);

  const isAllowedScalarTextCast = (cast: SqlCastSpec): boolean => {
    if (cast.schema !== null && cast.schema !== "pg_catalog") return false;
    if (cast.modifiers.length !== 0) return false;
    if (cast.arrayDims !== 0) return false;
    return cast.baseType === "text" || cast.baseType === "character varying";
  };

  const isAllowedTextArrayCast = (cast: SqlCastSpec): boolean => {
    if (cast.schema !== null && cast.schema !== "pg_catalog") return false;
    if (cast.modifiers.length !== 0) return false;
    if (cast.arrayDims !== 1) return false;
    return cast.baseType === "text";
  };

  const isValidStringOperand = (node: SqlExpr): boolean => {
    if (node.kind === "lit") {
      return typeof node.value === "string";
    }
    if (node.kind === "col") {
      return ALLOWED_STRING_CAST_COLUMNS.has(node.name);
    }
    if (node.kind === "cast") {
      return isAllowedScalarTextCast(node.cast) && isValidStringOperand(node.expr);
    }
    return false;
  };

  const sqlAnd = (a: boolean | null, b: boolean | null): boolean | null => {
    if (a === false || b === false) return false;
    if (a === true && b === true) return true;
    return null;
  };

  const sqlOr = (a: boolean | null, b: boolean | null): boolean | null => {
    if (a === true || b === true) return true;
    if (a === false && b === false) return false;
    return null;
  };

  const evalSqlArrayItems = (
    arrayExpr: SqlExpr,
    row: Record<string, EvalRuntimeVal>
  ): EvalRuntimeVal[] | undefined => {
    if (arrayExpr.kind === "array") {
      const resolved: EvalRuntimeVal[] = [];
      for (const item of arrayExpr.items) {
        const val = evalSqlValue(item, row);
        if (val === undefined) return undefined;
        resolved.push(val);
      }
      return resolved;
    }
    if (arrayExpr.kind === "cast" && isAllowedTextArrayCast(arrayExpr.cast)) {
      if (arrayExpr.expr.kind === "lit" && typeof arrayExpr.expr.value === "string") {
        const parsed = parsePgArrayLiteral(arrayExpr.expr.value);
        if (!parsed) return undefined;
        const resolved: EvalRuntimeVal[] = [];
        for (const item of parsed) {
          if (item.kind !== "lit") return undefined;
          resolved.push(item.value);
        }
        return resolved;
      }
      if (arrayExpr.expr.kind === "array") {
        const resolved: EvalRuntimeVal[] = [];
        for (const item of arrayExpr.expr.items) {
          if (!isValidStringOperand(item)) return undefined;
          const val = evalSqlValue(item, row);
          if (val === undefined) return undefined;
          resolved.push(val);
        }
        return resolved;
      }
    }
    return undefined;
  };

  const evalSqlValue = (
    expr: SqlExpr,
    row: Record<string, EvalRuntimeVal>
  ): EvalRuntimeVal | undefined => {
    switch (expr.kind) {
      case "lit":
        return expr.value;
      case "col":
        return Object.prototype.hasOwnProperty.call(row, expr.name)
          ? row[expr.name]
          : undefined;
      case "cast": {
        if (!isAllowedScalarTextCast(expr.cast) || !isValidStringOperand(expr.expr)) {
          return undefined;
        }
        const v = evalSqlValue(expr.expr, row);
        if (v === undefined || v === OPAQUE_NON_NULL_ID) return undefined;
        if (v === null) return null;
        if (typeof v !== "string") return undefined;
        // Unbounded text / character varying casts on string columns/literals preserve exact string semantics.
        return v;
      }
      case "is_null": {
        const v = evalSqlValue(expr.expr, row);
        if (v === undefined) return undefined;
        return expr.negated ? v !== null : v === null;
      }
      case "is_bool": {
        const v = evalSqlValue(expr.expr, row);
        if (v === undefined) return undefined;
        if (v !== null && typeof v !== "boolean") return undefined;
        let matched: boolean;
        if (expr.test === "TRUE") {
          matched = v === true;
        } else if (expr.test === "FALSE") {
          matched = v === false;
        } else {
          matched = v === null;
        }
        return expr.negated ? !matched : matched;
      }
      case "not": {
        const v = evalSqlValue(expr.expr, row);
        if (v === undefined) return undefined;
        if (v === null) return null;
        if (typeof v !== "boolean") return undefined;
        return !v;
      }
      case "and": {
        const l = evalSqlValue(expr.left, row);
        const r = evalSqlValue(expr.right, row);
        if (l === undefined || r === undefined) return undefined;
        if (
          (l !== null && typeof l !== "boolean") ||
          (r !== null && typeof r !== "boolean")
        ) {
          return undefined;
        }
        return sqlAnd(l, r);
      }
      case "or": {
        const l = evalSqlValue(expr.left, row);
        const r = evalSqlValue(expr.right, row);
        if (l === undefined || r === undefined) return undefined;
        if (
          (l !== null && typeof l !== "boolean") ||
          (r !== null && typeof r !== "boolean")
        ) {
          return undefined;
        }
        return sqlOr(l, r);
      }
      case "cmp": {
        const l = evalSqlValue(expr.left, row);
        const r = evalSqlValue(expr.right, row);
        if (l === undefined || r === undefined) return undefined;
        if (l === OPAQUE_NON_NULL_ID || r === OPAQUE_NON_NULL_ID) return undefined;
        if (l === null || r === null) return null;
        return expr.op === "=" ? l === r : l !== r;
      }
      case "in_list": {
        const target = evalSqlValue(expr.expr, row);
        if (target === undefined || target === OPAQUE_NON_NULL_ID) return undefined;
        let acc: boolean | null = expr.negated ? true : false;
        for (const item of expr.items) {
          const itemVal = evalSqlValue(item, row);
          if (itemVal === undefined || itemVal === OPAQUE_NON_NULL_ID) {
            return undefined;
          }
          const cmp: boolean | null =
            target === null || itemVal === null
              ? null
              : expr.negated
              ? target !== itemVal
              : target === itemVal;
          acc = expr.negated ? sqlAnd(acc, cmp) : sqlOr(acc, cmp);
        }
        return acc;
      }
      case "quantified": {
        const target = evalSqlValue(expr.expr, row);
        if (target === undefined || target === OPAQUE_NON_NULL_ID) return undefined;
        const resolvedItems = evalSqlArrayItems(expr.arrayExpr, row);
        if (!resolvedItems) return undefined;
        let acc: boolean | null = expr.quantifier === "ALL" ? true : false;
        for (const itemVal of resolvedItems) {
          if (itemVal === undefined || itemVal === OPAQUE_NON_NULL_ID) {
            return undefined;
          }
          const cmp: boolean | null =
            target === null || itemVal === null
              ? null
              : expr.op === "="
              ? target === itemVal
              : target !== itemVal;
          acc =
            expr.quantifier === "ALL" ? sqlAnd(acc, cmp) : sqlOr(acc, cmp);
        }
        return acc;
      }
      case "case": {
        const targetVal = expr.target ? evalSqlValue(expr.target, row) : undefined;
        if (expr.target && (targetVal === undefined || targetVal === OPAQUE_NON_NULL_ID)) {
          return undefined;
        }
        for (const branch of expr.branches) {
          const whenVal = evalSqlValue(branch.when, row);
          if (whenVal === undefined || whenVal === OPAQUE_NON_NULL_ID) {
            return undefined;
          }
          const matched = expr.target
            ? targetVal !== null && whenVal !== null && targetVal === whenVal
            : whenVal === true;
          if (matched) {
            return evalSqlValue(branch.then, row);
          }
        }
        return expr.elseExpr ? evalSqlValue(expr.elseExpr, row) : null;
      }
      default:
        return undefined;
    }
  };

  const ALLOWED_REVERSAL_CHECK_COLUMNS = new Set([
    "entry_type",
    "reversed_entry_type",
    "reversal_transaction_id",
    "reversal_tx_type",
  ]);

  const inspectReversalCheckAst = (
    node: SqlExpr,
    insideIsNull = false,
    allowArrayCast = false,
    stringLiterals = new Set<string>()
  ): { valid: boolean; strings: Set<string> } => {
    switch (node.kind) {
      case "lit": {
        if (typeof node.value === "number") {
          return { valid: false, strings: stringLiterals };
        }
        if (typeof node.value === "string") {
          stringLiterals.add(node.value);
          if (stringLiterals.size > 32) {
            return { valid: false, strings: stringLiterals };
          }
        }
        return { valid: true, strings: stringLiterals };
      }
      case "col": {
        if (!ALLOWED_REVERSAL_CHECK_COLUMNS.has(node.name)) {
          return { valid: false, strings: stringLiterals };
        }
        if (node.name === "reversal_transaction_id" && !insideIsNull) {
          return { valid: false, strings: stringLiterals };
        }
        return { valid: true, strings: stringLiterals };
      }
      case "cast": {
        if (isAllowedScalarTextCast(node.cast)) {
          if (!isValidStringOperand(node.expr)) {
            return { valid: false, strings: stringLiterals };
          }
          return inspectReversalCheckAst(node.expr, false, false, stringLiterals);
        }
        if (allowArrayCast && isAllowedTextArrayCast(node.cast)) {
          if (node.expr.kind === "lit" && typeof node.expr.value === "string") {
            const parsedItems = parsePgArrayLiteral(node.expr.value);
            if (!parsedItems) {
              return { valid: false, strings: stringLiterals };
            }
            for (const item of parsedItems) {
              if (item.kind !== "lit") {
                return { valid: false, strings: stringLiterals };
              }
              const res = inspectReversalCheckAst(item, false, false, stringLiterals);
              if (!res.valid) return res;
            }
            return { valid: true, strings: stringLiterals };
          }
          if (node.expr.kind === "array") {
            for (const item of node.expr.items) {
              if (!isValidStringOperand(item)) {
                return { valid: false, strings: stringLiterals };
              }
              const res = inspectReversalCheckAst(item, false, false, stringLiterals);
              if (!res.valid) return res;
            }
            return { valid: true, strings: stringLiterals };
          }
          return { valid: false, strings: stringLiterals };
        }
        return { valid: false, strings: stringLiterals };
      }
      case "is_null": {
        if (node.expr.kind === "col" && node.expr.name === "reversal_transaction_id") {
          return { valid: true, strings: stringLiterals };
        }
        return inspectReversalCheckAst(node.expr, false, false, stringLiterals);
      }
      case "is_bool":
      case "not":
        return inspectReversalCheckAst(node.expr, false, false, stringLiterals);
      case "and":
      case "or":
      case "cmp": {
        const l = inspectReversalCheckAst(node.left, false, false, stringLiterals);
        if (!l.valid) return l;
        return inspectReversalCheckAst(node.right, false, false, stringLiterals);
      }
      case "array": {
        for (const item of node.items) {
          if (!isValidStringOperand(item)) {
            return { valid: false, strings: stringLiterals };
          }
          const res = inspectReversalCheckAst(item, false, false, stringLiterals);
          if (!res.valid) return res;
        }
        return { valid: true, strings: stringLiterals };
      }
      case "in_list": {
        const target = inspectReversalCheckAst(node.expr, false, false, stringLiterals);
        if (!target.valid) return target;
        for (const item of node.items) {
          const res = inspectReversalCheckAst(item, false, false, stringLiterals);
          if (!res.valid) return res;
        }
        return { valid: true, strings: stringLiterals };
      }
      case "quantified": {
        const target = inspectReversalCheckAst(node.expr, false, false, stringLiterals);
        if (!target.valid) return target;
        if (
          node.arrayExpr.kind !== "array" &&
          !(
            node.arrayExpr.kind === "cast" &&
            isAllowedTextArrayCast(node.arrayExpr.cast)
          )
        ) {
          return { valid: false, strings: stringLiterals };
        }
        return inspectReversalCheckAst(node.arrayExpr, false, true, stringLiterals);
      }
      case "case": {
        if (node.target) {
          const t = inspectReversalCheckAst(node.target, false, false, stringLiterals);
          if (!t.valid) return t;
        }
        for (const branch of node.branches) {
          const w = inspectReversalCheckAst(branch.when, false, false, stringLiterals);
          if (!w.valid) return w;
          const th = inspectReversalCheckAst(branch.then, false, false, stringLiterals);
          if (!th.valid) return th;
        }
        if (node.elseExpr) {
          return inspectReversalCheckAst(node.elseExpr, false, false, stringLiterals);
        }
        return { valid: true, strings: stringLiterals };
      }
      default:
        return { valid: false, strings: stringLiterals };
    }
  };

  const isValidReversalConsistencyCheckDef = (definition: string): boolean => {
    if (!definition || !/^\s*CHECK\s*\(/i.test(definition)) {
      return false;
    }
    const ast = parseSqlBooleanExpr(definition, true);
    if (!ast) return false;

    const astCheck = inspectReversalCheckAst(ast);
    if (!astCheck.valid) return false;

    const evalRow = (
      entry_type: EvalRuntimeVal,
      reversed_entry_type: EvalRuntimeVal,
      reversal_transaction_id: EvalRuntimeVal,
      reversal_tx_type: EvalRuntimeVal
    ): boolean | null | undefined => {
      const v = evalSqlValue(ast, {
        entry_type,
        reversed_entry_type,
        reversal_transaction_id,
        reversal_tx_type,
      });
      if (v !== null && typeof v !== "boolean") return undefined;
      return v;
    };

    const extraStrings = Array.from(astCheck.strings);
    const dedup = (vals: SqlScalar[]): SqlScalar[] => Array.from(new Set(vals));

    const entryTypeDomain = dedup([
      null,
      "deposit",
      "withdrawal",
      "reversal",
      "__unexpected_entry_type__",
      ...extraStrings,
    ]);
    const reversedEntryTypeDomain = dedup([
      null,
      "deposit",
      "withdrawal",
      "__unexpected_reversed_entry_type__",
      ...extraStrings,
    ]);
    const reversalTxTypeDomain = dedup([
      null,
      "income",
      "savings",
      "expense",
      "__unexpected_reversal_tx_type__",
      ...extraStrings,
    ]);

    for (const entryType of entryTypeDomain) {
      for (const reversedEntryType of reversedEntryTypeDomain) {
        for (const hasRevTxId of [false, true]) {
          const revTxIdVal: EvalRuntimeVal = hasRevTxId
            ? OPAQUE_NON_NULL_ID
            : null;
          for (const reversalTxType of reversalTxTypeDomain) {
            const expected =
              entryType === "deposit" || entryType === "withdrawal"
                ? !hasRevTxId && reversalTxType === null
                : entryType === "reversal"
                ? hasRevTxId
                  ? (reversedEntryType === "deposit" &&
                      reversalTxType === "income") ||
                    (reversedEntryType === "withdrawal" &&
                      reversalTxType === "savings")
                  : (reversedEntryType === "deposit" ||
                      reversedEntryType === "withdrawal") &&
                    reversalTxType === null
                : false;

            const actual = evalRow(
              entryType,
              reversedEntryType,
              revTxIdVal,
              reversalTxType
            );
            // Strict SQL 3-valued check: allowed tuples must be TRUE, disallowed tuples must be FALSE (never NULL).
            if (actual !== expected) {
              return false;
            }
          }
        }
      }
    }

    return true;
  };

  const isExactReversalTxNotNullPredicate = (exprSql: string): boolean => {
    const ast = parseSqlBooleanExpr(exprSql, false);
    return (
      ast !== null &&
      ast.kind === "is_null" &&
      ast.negated === true &&
      ast.expr.kind === "col" &&
      ast.expr.name === "reversal_transaction_id"
    );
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
              c.convalidated,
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
         AND c.convalidated
       ORDER BY c.conname`
    );

    for (const row of revConRes.rows) {
      if (
        row.condeferrable === true ||
        row.condeferred === true ||
        row.convalidated !== true
      ) {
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
        isValidReversalConsistencyCheckDef(definition)
      ) {
        reversalTransactionLinks.hasConsistencyCheckConstraint = true;
      }
    }

    const revIdxRes = await client.query(
      `SELECT ns.nspname AS schemaname,
              tbl.relname AS tablename,
              idx.relname AS indexname,
              i.indisvalid,
              i.indisready,
              i.indislive,
              i.indnkeyatts,
              i.indnatts,
              pg_get_indexdef(i.indexrelid) AS indexdef,
              pg_get_expr(i.indpred, i.indrelid) AS predicate,
              (
                SELECT array_agg(COALESCE(a.attname::text, '<expr>') ORDER BY k.ord)
                FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
                LEFT JOIN pg_attribute a
                  ON a.attrelid = i.indrelid
                 AND a.attnum = k.attnum
                WHERE k.ord <= i.indnkeyatts
              ) AS key_columns,
              (
                SELECT array_agg(COALESCE(a.attname::text, '<expr>') ORDER BY k.ord)
                FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
                LEFT JOIN pg_attribute a
                  ON a.attrelid = i.indrelid
                 AND a.attnum = k.attnum
              ) AS indexed_columns
       FROM pg_index i
       JOIN pg_class idx ON idx.oid = i.indexrelid
       JOIN pg_class tbl ON tbl.oid = i.indrelid
       JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
       JOIN pg_namespace idx_ns ON idx_ns.oid = idx.relnamespace
       WHERE ns.nspname = 'public'
         AND idx_ns.nspname = 'public'
         AND tbl.relname = 'savings_goal_contributions'
         AND idx.relname = 'idx_goal_contributions_reversal_tx'`
    );
    reversalTransactionLinks.hasReversalTxIndex = revIdxRes.rows.some((r) => {
      const schemaName = String(r.schemaname ?? "");
      const tableName = String(r.tablename ?? "");
      const idxName = String(r.indexname ?? "");
      const idxDef = typeof r.indexdef === "string" ? r.indexdef.trim() : "";
      const predicate = typeof r.predicate === "string" ? r.predicate.trim() : "";
      const keyCols = normalizePgNameArray(r.key_columns);
      const numKeyAtts = Number(r.indnkeyatts);

      if (
        schemaName !== "public" ||
        tableName !== "savings_goal_contributions" ||
        idxName !== "idx_goal_contributions_reversal_tx"
      ) {
        return false;
      }
      if (r.indisvalid !== true || r.indisready !== true || r.indislive !== true) {
        return false;
      }
      if (numKeyAtts !== 1) {
        return false;
      }
      if (!idxDef || !predicate) {
        return false;
      }
      if (keyCols.length !== 1 || keyCols[0] !== "reversal_transaction_id") {
        return false;
      }

      const defMatch = idxDef.match(
        /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:"?public"?\.)?"?idx_goal_contributions_reversal_tx"?\s+ON\s+(?:"?public"?\.)?"?savings_goal_contributions"?\s+(?:USING\s+\w+\s+)?\(\s*"?reversal_transaction_id"?(?:\s+ASC|\s+DESC)?(?:\s+NULLS\s+(?:FIRST|LAST))?\s*\)\s+WHERE\s+(.+)$/i
      );
      if (!defMatch) {
        return false;
      }

      return (
        isExactReversalTxNotNullPredicate(predicate) &&
        isExactReversalTxNotNullPredicate(defMatch[1])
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
