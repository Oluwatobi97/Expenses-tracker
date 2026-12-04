import { Pool, PoolClient, QueryResult } from "pg";

export interface DbQueryResult<T = any> {
  rows: T[];
  rowCount: number | null;
}

export interface DbQueryClient {
  query<T = any>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
}

export interface DbPoolClientLike extends DbQueryClient {
  release(): void;
}

export interface DbPoolLike {
  query<T = any>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
  connect(): Promise<DbPoolClientLike>;
}

const activeTransactionDepth = new WeakMap<object, number>();

function isPoolLike(target: DbPoolLike | DbPoolClientLike | DbQueryClient): target is DbPoolLike {
  return typeof (target as DbPoolLike).connect === "function";
}

/**
 * Run a unit of work inside a single PostgreSQL transaction (BEGIN ... COMMIT / ROLLBACK).
 * Supports either a pg Pool (acquires and always releases a dedicated PoolClient)
 * or an already-checked-out DbPoolClientLike / DbQueryClient (runs BEGIN/COMMIT/ROLLBACK at depth 0,
 * or SAVEPOINT / RELEASE SAVEPOINT / ROLLBACK TO SAVEPOINT when nested on the same client).
 */
export async function withDatabaseTransaction<T>(
  poolOrClient: DbPoolLike | DbPoolClientLike | DbQueryClient | Pool | PoolClient,
  work: (client: DbQueryClient) => Promise<T>
): Promise<T> {
  const ownsClient = isPoolLike(poolOrClient as DbPoolLike);
  const checkedOutClient = ownsClient
    ? await (poolOrClient as DbPoolLike).connect()
    : (poolOrClient as DbPoolClientLike);

  const clientKey = checkedOutClient as unknown as object;
  const currentDepth = activeTransactionDepth.get(clientKey) ?? 0;
  const isNested = !ownsClient && currentDepth > 0;
  const savepointName = `sp_cadence_${currentDepth + 1}`;

  activeTransactionDepth.set(clientKey, currentDepth + 1);

  try {
    if (isNested) {
      await checkedOutClient.query(`SAVEPOINT ${savepointName}`);
      const result = await work(checkedOutClient);
      await checkedOutClient.query(`RELEASE SAVEPOINT ${savepointName}`);
      return result;
    }

    await checkedOutClient.query("BEGIN");
    const result = await work(checkedOutClient);
    await checkedOutClient.query("COMMIT");
    return result;
  } catch (err) {
    try {
      if (isNested) {
        await checkedOutClient.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      } else {
        await checkedOutClient.query("ROLLBACK");
      }
    } catch {
      // Preserve the original failure rather than masking it with a rollback error
    }
    throw err;
  } finally {
    if (currentDepth === 0) {
      activeTransactionDepth.delete(clientKey);
    } else {
      activeTransactionDepth.set(clientKey, currentDepth);
    }
    if (ownsClient) {
      checkedOutClient.release();
    }
  }
}

export type QueryRow = Record<string, any>;
export type NativeQueryResult<T = QueryRow> = QueryResult<T & QueryRow>;
