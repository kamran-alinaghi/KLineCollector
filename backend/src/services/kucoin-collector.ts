import { config } from "../config.js";
import type { FuturesSymbol } from "../types.js";
import { fetchActiveFuturesSymbols, fetchKLinesPage } from "./kucoin.js";
import {
  getLatestKlineTimestamp, initializeDatabase, saveActiveSymbols, saveKlines
} from "./kline-database.js";

const CANDLE_INTERVAL_MS = 5 * 60_000;
// KuCoin's live Futures endpoint may return only 200 rows even though docs say 500.
// Keep each time window within 200 five-minute intervals to avoid silently skipping data.
const PAGE_CANDLE_LIMIT = 200;

export interface CollectorStatus {
  running: boolean;
  phase: "starting" | "backfill" | "waiting" | "error" | "stopped";
  activeSymbols: number;
  currentSymbol: string | null;
  processedSymbols: number;
  totalSymbols: number;
  lastCycleStartedAt: string | null;
  lastCycleCompletedAt: string | null;
  lastError: string | null;
}

const status: CollectorStatus = {
  running: false, phase: "stopped", activeSymbols: 0, currentSymbol: null,
  processedSymbols: 0, totalSymbols: 0, lastCycleStartedAt: null,
  lastCycleCompletedAt: null, lastError: null
};
let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = true;
let currentCycle: Promise<void> | null = null;

function lastClosedCandleStart(now = Date.now()): number {
  return Math.floor(now / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS - CANDLE_INTERVAL_MS;
}

function scheduleNextCycle(): void {
  if (stopped) return;
  const now = Date.now();
  const nextClose = (Math.floor(now / CANDLE_INTERVAL_MS) + 1) * CANDLE_INTERVAL_MS;
  const delay = Math.max(1_000, nextClose + 2_000 - now);
  timer = setTimeout(() => void runCycle(), delay);
}

async function collectSymbol(symbol: FuturesSymbol, endTimestamp: number): Promise<void> {
  const latest = await getLatestKlineTimestamp(symbol.symbol);
  const startTimestamp = latest === null
    ? config.collectionStartTime
    : Math.max(config.collectionStartTime, latest + CANDLE_INTERVAL_MS);
  if (startTimestamp > endTimestamp) return;

  let cursor = startTimestamp;
  while (!stopped && cursor <= endTimestamp) {
    const pageEnd = Math.min(endTimestamp, cursor + PAGE_CANDLE_LIMIT * CANDLE_INTERVAL_MS - 1);
    const page = await fetchKLinesPage(symbol.symbol, "5min", cursor, pageEnd);
    const validClosedCandles = page.filter((candle) =>
      candle.timestamp >= cursor && candle.timestamp <= endTimestamp &&
      candle.timestamp + CANDLE_INTERVAL_MS <= Date.now()
    );
    if (validClosedCandles.length) await saveKlines(symbol.symbol, validClosedCandles);
    cursor = pageEnd + 1;
  }
}

async function runCycle(): Promise<void> {
  if (stopped || currentCycle) return;
  currentCycle = (async () => {
    status.phase = "backfill";
    status.lastCycleStartedAt = new Date().toISOString();
    status.lastError = null;
    status.currentSymbol = null;
    status.processedSymbols = 0;
    try {
      const symbols = await fetchActiveFuturesSymbols();
      await saveActiveSymbols(symbols);
      status.activeSymbols = symbols.length;
      status.totalSymbols = symbols.length;
      const endTimestamp = Math.min(lastClosedCandleStart(), config.collectionEndTimeExclusive - CANDLE_INTERVAL_MS);
      for (const symbol of symbols) {
        if (stopped) break;
        status.currentSymbol = symbol.symbol;
        try {
          await collectSymbol(symbol, endTimestamp);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          status.lastError = `${symbol.symbol}: ${message}`;
          console.error("KuCoin KLine collection failed:", status.lastError);
        }
        status.processedSymbols += 1;
      }
      status.lastCycleCompletedAt = new Date().toISOString();
      if (Date.now() >= config.collectionEndTimeExclusive) {
        stopped = true;
        status.running = false;
      }
      status.phase = stopped ? "stopped" : "waiting";
    } catch (error) {
      status.phase = "error";
      status.lastError = error instanceof Error ? error.message : String(error);
      console.error("KuCoin collection cycle failed:", status.lastError);
    } finally {
      status.currentSymbol = null;
      currentCycle = null;
      scheduleNextCycle();
    }
  })();
  await currentCycle;
}

export async function startKlineCollector(): Promise<void> {
  if (!stopped) return;
  stopped = false;
  status.running = true;
  status.phase = "starting";
  try {
    await initializeDatabase();
    void runCycle();
  } catch (error) {
    stopped = true;
    status.running = false;
    status.phase = "error";
    status.lastError = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

export async function stopKlineCollector(): Promise<void> {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
  if (currentCycle) await currentCycle;
  status.running = false;
  status.phase = "stopped";
  status.currentSymbol = null;
}

export function getCollectorStatus(): CollectorStatus {
  return { ...status };
}
