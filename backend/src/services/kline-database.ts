import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { config } from "../config.js";
import type { FuturesSymbol, KLine } from "../types.js";

let instance: DuckDBInstance | null = null;
let connection: DuckDBConnection | null = null;
let opening: Promise<void> | null = null;

export interface StorageStatus {
  symbolCount: number;
  activeSymbolCount: number;
  candleCount: number;
  firstTimestamp: number | null;
  latestTimestamp: number | null;
}

export async function initializeDatabase(): Promise<void> {
  if (connection) return;
  if (opening) return opening;
  opening = (async () => {
    await mkdir(path.dirname(config.databasePath), { recursive: true });
    instance = await DuckDBInstance.create(config.databasePath);
    connection = await instance.connect();
    await connection.run(`
      CREATE TABLE IF NOT EXISTS symbols (
        symbol VARCHAR PRIMARY KEY,
        multiplier DOUBLE NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        first_seen_at TIMESTAMP NOT NULL DEFAULT now(),
        last_seen_at TIMESTAMP NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS klines (
        symbol VARCHAR NOT NULL,
        timestamp BIGINT NOT NULL,
        open DOUBLE NOT NULL,
        high DOUBLE NOT NULL,
        low DOUBLE NOT NULL,
        close DOUBLE NOT NULL,
        volume DOUBLE NOT NULL,
        turnover DOUBLE,
        PRIMARY KEY (symbol, timestamp)
      );
      CREATE INDEX IF NOT EXISTS idx_klines_timestamp ON klines(timestamp);
    `);
  })();
  try { await opening; } finally { opening = null; }
}

function db(): DuckDBConnection {
  if (!connection) throw new Error("The KLine database has not been initialized.");
  return connection;
}

export async function saveActiveSymbols(symbols: FuturesSymbol[]): Promise<void> {
  const conn = db();
  await conn.run("UPDATE symbols SET is_active = FALSE");
  const statement = await conn.prepare(`
    INSERT INTO symbols (symbol, multiplier, is_active, last_seen_at)
    VALUES ($1, $2, TRUE, now())
    ON CONFLICT (symbol) DO UPDATE SET
      multiplier = excluded.multiplier,
      is_active = TRUE,
      last_seen_at = now()
  `);
  for (const item of symbols) {
    statement.bind([item.symbol, item.multiplier]);
    await statement.run();
  }
}

export async function getLatestKlineTimestamp(symbol: string): Promise<number | null> {
  const reader = await db().runAndReadAll(
    "SELECT MAX(timestamp) AS latest_timestamp FROM klines WHERE symbol = $1",
    [symbol]
  );
  const row = reader.getRowObjects()[0] as { latest_timestamp: bigint | number | null } | undefined;
  if (!row || row.latest_timestamp === null) return null;
  return Number(row.latest_timestamp);
}

export async function saveKlines(symbol: string, klines: KLine[]): Promise<number> {
  if (klines.length === 0) return 0;
  const statement = await db().prepare(`
    INSERT INTO klines (symbol, timestamp, open, high, low, close, volume, turnover)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (symbol, timestamp) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume,
      turnover = excluded.turnover
  `);
  await db().run("BEGIN TRANSACTION");
  try {
    for (const candle of klines) {
      statement.bind([
        symbol, BigInt(Math.trunc(candle.timestamp)), candle.open, candle.high,
        candle.low, candle.close, candle.volume, candle.turnover
      ]);
      await statement.run();
    }
    await db().run("COMMIT");
    return klines.length;
  } catch (error) {
    await db().run("ROLLBACK");
    throw error;
  }
}

export async function getStorageStatus(): Promise<StorageStatus> {
  const reader = await db().runAndReadAll(`
    SELECT
      (SELECT COUNT(*) FROM symbols) AS symbol_count,
      (SELECT COUNT(*) FROM symbols WHERE is_active = TRUE) AS active_symbol_count,
      (SELECT COUNT(*) FROM klines) AS candle_count,
      (SELECT MIN(timestamp) FROM klines) AS first_timestamp,
      (SELECT MAX(timestamp) FROM klines) AS latest_timestamp
  `);
  const row = reader.getRowObjects()[0] as {
    symbol_count: bigint | number; active_symbol_count: bigint | number; candle_count: bigint | number;
    first_timestamp: bigint | number | null; latest_timestamp: bigint | number | null;
  };
  return {
    symbolCount: Number(row.symbol_count),
    activeSymbolCount: Number(row.active_symbol_count),
    candleCount: Number(row.candle_count),
    firstTimestamp: row.first_timestamp === null ? null : Number(row.first_timestamp),
    latestTimestamp: row.latest_timestamp === null ? null : Number(row.latest_timestamp)
  };
}

export async function listStoredSymbols(): Promise<Array<FuturesSymbol & { isActive: boolean; candleCount: number; firstTimestamp: number | null; latestTimestamp: number | null }>> {
  const reader = await db().runAndReadAll(`
    SELECT s.symbol, s.multiplier, s.is_active,
      COUNT(k.timestamp) AS candle_count, MIN(k.timestamp) AS first_timestamp, MAX(k.timestamp) AS latest_timestamp
    FROM symbols s LEFT JOIN klines k ON k.symbol = s.symbol
    GROUP BY s.symbol, s.multiplier, s.is_active
    ORDER BY s.symbol
  `);
  return reader.getRowObjects().map((value) => {
    const row = value as { symbol: string; multiplier: number; is_active: boolean; candle_count: bigint | number; first_timestamp: bigint | number | null; latest_timestamp: bigint | number | null };
    return {
      symbol: row.symbol, multiplier: Number(row.multiplier), isActive: row.is_active,
      candleCount: Number(row.candle_count),
      firstTimestamp: row.first_timestamp === null ? null : Number(row.first_timestamp),
      latestTimestamp: row.latest_timestamp === null ? null : Number(row.latest_timestamp)
    };
  });
}

export async function readKlines(
  symbol: string, fromTimestamp: number, toTimestamp: number, limit: number, offset: number
): Promise<KLine[]> {
  const reader = await db().runAndReadAll(`
    SELECT timestamp, open, high, low, close, volume, turnover
    FROM klines
    WHERE symbol = $1 AND timestamp >= $2 AND timestamp <= $3
    ORDER BY timestamp
    LIMIT $4 OFFSET $5
  `, [symbol, BigInt(Math.trunc(fromTimestamp)), BigInt(Math.trunc(toTimestamp)), limit, offset]);
  return reader.getRowObjects().map((value) => {
    const row = value as { timestamp: bigint | number; open: number; high: number; low: number; close: number; volume: number; turnover: number | null };
    return {
      timestamp: Number(row.timestamp), open: Number(row.open), high: Number(row.high),
      low: Number(row.low), close: Number(row.close), volume: Number(row.volume),
      turnover: row.turnover === null ? null : Number(row.turnover)
    };
  });
}

export async function closeDatabase(): Promise<void> {
  if (!connection) return;
  connection.closeSync();
  connection = null;
  instance = null;
}


export interface SimulationCandleRow extends KLine {
  symbol: string;
  multiplier: number;
}

/** Reads the simulation's complete historical input from DuckDB, never from an exchange API. */

/** Returns each symbol's final available candle timestamp within the simulation range. */
export async function getSimulationSymbolLastTimestamps(
  fromTimestamp: number,
  toTimestamp: number
): Promise<Map<string, number>> {
  const reader = await db().runAndReadAll(
    `SELECT symbol, MAX(timestamp) AS latest_timestamp
     FROM klines
     WHERE timestamp >= $1 AND timestamp <= $2
     GROUP BY symbol`,
    [BigInt(Math.trunc(fromTimestamp)), BigInt(Math.trunc(toTimestamp))]
  );
  const latestBySymbol = new Map<string, number>();
  for (const value of reader.getRowObjects()) {
    const row = value as { symbol: string; latest_timestamp: bigint | number | null };
    if (row.latest_timestamp !== null) latestBySymbol.set(row.symbol, Number(row.latest_timestamp));
  }
  return latestBySymbol;
}

export async function* streamSimulationCandles(
  fromTimestamp: number,
  toTimestamp = Number.MAX_SAFE_INTEGER,
  pageSize = 20_000
): AsyncGenerator<SimulationCandleRow> {
  let lastTimestamp: number | null = null;
  let lastSymbol: string | null = null;

  while (true) {
    const query = lastTimestamp === null ? `
      SELECT k.symbol, s.multiplier, k.timestamp, k.open, k.high, k.low, k.close, k.volume, k.turnover
      FROM klines k
      INNER JOIN symbols s ON s.symbol = k.symbol
      WHERE k.timestamp >= $1 AND k.timestamp <= $2
      ORDER BY k.timestamp ASC, k.symbol ASC
      LIMIT $3
    ` : `
      SELECT k.symbol, s.multiplier, k.timestamp, k.open, k.high, k.low, k.close, k.volume, k.turnover
      FROM klines k
      INNER JOIN symbols s ON s.symbol = k.symbol
      WHERE k.timestamp >= $1 AND k.timestamp <= $2
        AND (k.timestamp > $3 OR (k.timestamp = $3 AND k.symbol > $4))
      ORDER BY k.timestamp ASC, k.symbol ASC
      LIMIT $5
    `;
    const params = lastTimestamp === null
      ? [BigInt(Math.trunc(fromTimestamp)), BigInt(Math.trunc(toTimestamp)), pageSize]
      : [BigInt(Math.trunc(fromTimestamp)), BigInt(Math.trunc(toTimestamp)), BigInt(lastTimestamp), lastSymbol!, pageSize];
    const reader = await db().runAndReadAll(query, params);
    const rows = reader.getRowObjects();
    if (rows.length === 0) return;

    for (const value of rows) {
      const row = value as {
        symbol: string; multiplier: number; timestamp: bigint | number;
        open: number; high: number; low: number; close: number; volume: number; turnover: number | null;
      };
      lastTimestamp = Number(row.timestamp);
      lastSymbol = row.symbol;
      yield {
        symbol: row.symbol, multiplier: Number(row.multiplier), timestamp: lastTimestamp,
        open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close),
        volume: Number(row.volume), turnover: row.turnover === null ? null : Number(row.turnover)
      };
    }
    if (rows.length < pageSize) return;
  }
}

export interface ChartKlinePage {
  klines: KLine[];
  hasMore: boolean;
}

/** Reads one cursor-based page for chart navigation without scanning the full history. */
export async function readChartKlines(
  symbol: string,
  cursor: number,
  direction: "before" | "after",
  limit: number
): Promise<ChartKlinePage> {
  const order = direction === "before" ? "DESC" : "ASC";
  const comparison = direction === "before" ? "<" : ">";
  const reader = await db().runAndReadAll(`
    SELECT timestamp, open, high, low, close, volume, turnover
    FROM klines
    WHERE symbol = $1 AND timestamp ${comparison} $2
    ORDER BY timestamp ${order}
    LIMIT $3
  `, [symbol, BigInt(Math.trunc(cursor)), limit + 1]);
  const rows = reader.getRowObjects();
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (direction === "before") page.reverse();
  return {
    hasMore,
    klines: page.map((value) => {
      const row = value as { timestamp: bigint | number; open: number; high: number; low: number; close: number; volume: number; turnover: number | null };
      return {
        timestamp: Number(row.timestamp), open: Number(row.open), high: Number(row.high),
        low: Number(row.low), close: Number(row.close), volume: Number(row.volume),
        turnover: row.turnover === null ? null : Number(row.turnover)
      };
    })
  };
}

/** Loads a bounded window around a selected timestamp, plus edge availability. */
export async function readChartWindow(symbol: string, at: number, limit: number): Promise<{ klines: KLine[]; hasOlder: boolean; hasNewer: boolean }> {
  const olderLimit = Math.floor(limit / 2);
  const newerLimit = limit - olderLimit;
  const [older, newer] = await Promise.all([
    readChartKlines(symbol, at + 1, "before", olderLimit),
    readChartKlines(symbol, at - 1, "after", newerLimit)
  ]);
  return {
    klines: [...older.klines, ...newer.klines],
    hasOlder: older.hasMore,
    hasNewer: newer.hasMore
  };
}
