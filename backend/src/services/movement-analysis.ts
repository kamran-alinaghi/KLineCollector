import type { KLine, KLineDataset, Movement } from "../types.js";
import { calculatePrediction } from "./prediction.js";

export interface MovementAnalysisRow {
  symbol: string; movements: number; lastPrice: number | null; multiplier: number;
  averageVolume: number; result: number | null; prediction: number | null; movementHistory: Movement[];
  fullThresholdHit: boolean; fullThresholdHitAt: number | null; fullThresholdHitPrice: number | null;
  halfThresholdHit: boolean; halfThresholdHitAt: number | null; halfThresholdHitPrice: number | null;
}

/** Builds directional legs using candle highs; movement range includes each candle from its start through its pivot. */
export function calculateMovementHistory(klines: KLine[], thresholdPercent: number): Movement[] {
  if (!Number.isFinite(thresholdPercent) || thresholdPercent <= 0) throw new Error("Threshold percentage must be a positive number.");
  const threshold = thresholdPercent / 100;
  const candles = [...klines]
    .filter(k => Number.isFinite(k.high) && k.high > 0 && Number.isFinite(k.low) && k.low > 0 && Number.isFinite(k.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (candles.length < 2) return [];

  type Direction = "up" | "down";
  let direction: Direction | null = null;
  let initialLow = candles[0], initialHigh = candles[0];
  let extreme = candles[0];
  let activeStartIndex = 0, extremeIndex = 0;
  const history: Movement[] = [];

  const record = (way: Direction, startIndex: number, endIndex: number | null, confirmed: KLine | null): Movement => {
    const start = candles[startIndex];
    const end = endIndex === null ? null : candles[endIndex];
    const rangeEndIndex = endIndex ?? candles.length - 1;
    const movementCandles = candles.slice(startIndex, rangeEndIndex + 1);
    const { minLow, maxHigh } = movementCandles.reduce((range, candle) => ({
      minLow: Math.min(range.minLow, candle.low),
      maxHigh: Math.max(range.maxHigh, candle.high)
    }), { minLow: Number.POSITIVE_INFINITY, maxHigh: Number.NEGATIVE_INFINITY });
    return {
      id: `${way}-${start.timestamp}-${end?.timestamp ?? "ongoing"}`,
      direction: way,
      status: end ? "completed" : "ongoing",
      startedAt: start.timestamp,
      endedAt: end?.timestamp ?? null,
      confirmedAt: confirmed?.timestamp ?? null,
      startPrice: start.high,
      endPrice: end?.high ?? null,
      minLow,
      maxHigh,
      changePercent: end ? ((end.high - start.high) / start.high) * 100 : null,
      durationMs: end ? Math.max(0, end.timestamp - start.timestamp) : null
    };
  };

  for (let i = 1; i < candles.length; i++) {
    const candle = candles[i], price = candle.high;
    if (direction === null) {
      if (price < initialLow.high) initialLow = candle;
      if (price > initialHigh.high) initialHigh = candle;
      if (price >= initialLow.high * (1 + threshold)) {
        direction = "up"; activeStartIndex = candles.indexOf(initialLow);
        extreme = candle; extremeIndex = i;
      } else if (price <= initialHigh.high * (1 - threshold)) {
        direction = "down"; activeStartIndex = candles.indexOf(initialHigh);
        extreme = candle; extremeIndex = i;
      }
      continue;
    }

    if (direction === "up") {
      if (price > extreme.high) { extreme = candle; extremeIndex = i; }
      else if (price <= extreme.high * (1 - threshold)) {
        history.push(record("up", activeStartIndex, extremeIndex, candle));
        direction = "down"; activeStartIndex = extremeIndex;
        extreme = candle; extremeIndex = i;
      }
    } else if (price < extreme.high) {
      extreme = candle; extremeIndex = i;
    } else if (price >= extreme.high * (1 + threshold)) {
      history.push(record("down", activeStartIndex, extremeIndex, candle));
      direction = "up"; activeStartIndex = extremeIndex;
      extreme = candle; extremeIndex = i;
    }
  }

  if (direction !== null) history.push(record(direction, activeStartIndex, null, null));
  return history;
}

/** Backward-compatible count helper for high-price-only callers. */
export function calculateSymbolMovements(highs: number[], thresholdPercent: number): number {
  const klines = highs.map((high, timestamp) => ({ timestamp, open: high, high, low: high, close: high, volume: 0, turnover: null }));
  return calculateMovementHistory(klines, thresholdPercent).length;
}

export function analyzeDatasetMovements(dataset: KLineDataset, thresholdPercent: number, startTimestamp?: number, endTimestamp?: number): MovementAnalysisRow[] {
  if (!Number.isFinite(thresholdPercent) || thresholdPercent <= 0) throw new Error("Threshold percentage must be a positive number.");
  return Object.entries(dataset.symbols).map(([symbol, data]) => {
    const rangeStart = startTimestamp ?? Math.min(...data.klines.map(k => k.timestamp));
    const rangeEnd = endTimestamp ?? Math.max(...data.klines.map(k => k.timestamp));
    const sorted = [...data.klines].filter(k => k.timestamp >= rangeStart && k.timestamp <= rangeEnd).sort((a, b) => a.timestamp - b.timestamp);
    const movementHistory = calculateMovementHistory(sorted, thresholdPercent);
    const volumes = sorted.map(k => k.volume).filter(Number.isFinite);
    const averageVolume = volumes.length ? volumes.reduce((sum, v) => sum + v, 0) / volumes.length : 0;
    const lastPrice = sorted.length ? sorted[sorted.length - 1].high : null;
    const prediction = (() => { try { return calculatePrediction(dataset, symbol, rangeStart, rangeEnd).sumDifference; } catch { return null; } })();
    const extraCandles = [...data.klines]
      .filter(k => Number.isFinite(k.timestamp) && k.timestamp > rangeEnd)
      .sort((a, b) => a.timestamp - b.timestamp);
    const thresholdHits = (thresholdPercent: number): { at: number | null; price: number | null } => {
      if (prediction === null || prediction === 0 || sorted.length === 0) return { at: null, price: null };
      const baseline = sorted[sorted.length - 1];
      if (prediction > 0) {
        const target = baseline.high * (1 + thresholdPercent / 100);
        const hit = extraCandles.find(k => Number.isFinite(k.high) && k.high > target);
        return hit ? { at: hit.timestamp, price: hit.high } : { at: null, price: null };
      }
      const target = baseline.low * (1 - thresholdPercent / 100);
      const hit = extraCandles.find(k => Number.isFinite(k.low) && k.low < target);
      return hit ? { at: hit.timestamp, price: hit.low } : { at: null, price: null };
    };
    const fullHit = thresholdHits(thresholdPercent);
    const halfHit = thresholdHits(thresholdPercent / 2);
    return {
      symbol, movements: movementHistory.length, lastPrice, multiplier: data.multiplier, averageVolume,
      result: lastPrice === null ? null : lastPrice * data.multiplier * averageVolume,
      prediction, movementHistory,
      fullThresholdHit: fullHit.at !== null, fullThresholdHitAt: fullHit.at, fullThresholdHitPrice: fullHit.price,
      halfThresholdHit: halfHit.at !== null, halfThresholdHitAt: halfHit.at, halfThresholdHitPrice: halfHit.price
    };
  }).sort((a, b) => b.movements - a.movements || a.symbol.localeCompare(b.symbol));
}
