import "dotenv/config";
import path from "node:path";

function integer(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export const config = {
  port: integer(process.env.PORT, 3001),
  host: process.env.HOST ?? "0.0.0.0",
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  kucoinBaseUrl: (process.env.KUCOIN_FUTURES_BASE_URL ?? "https://api-futures.kucoin.com").replace(/\/$/, ""),
  kucoinKlineRequestDelayMs: integer(process.env.KUCOIN_KLINE_REQUEST_DELAY_MS, 50),
  databasePath: path.resolve(process.cwd(), process.env.DATABASE_PATH ?? "./data/kucoin-futures.duckdb"),
  collectionStartTime: Date.parse(process.env.COLLECTION_START_TIME ?? "2026-01-01T00:00:00.000Z"),
  collectionEndTimeExclusive: Date.parse("2027-01-01T00:00:00.000Z"),
  collectionIntervalMs: 5 * 60_000,
  krakenBaseUrl: (process.env.KRAKEN_FUTURES_BASE_URL ?? "https://futures.kraken.com").replace(/\/$/, ""),
  krakenKlineRequestDelayMs: integer(process.env.KRAKEN_KLINE_REQUEST_DELAY_MS, 1_000),
  dataDirectory: path.resolve(process.cwd(), process.env.DATA_DIRECTORY ?? "./data/klines")
};
