import assert from "node:assert/strict";
import testCase from "node:test";
import type { KLineDataset } from "../types.js";
import { calculatePrediction, getPredictionSymbolRanges } from "./prediction.js";

const dataset = (timeframe: KLineDataset["timeframe"] = "1hour"): KLineDataset => ({
  schemaVersion: 3,
  exchange: "kraken",
  marketType: "futures",
  jobId: "prediction-test",
  timeframe,
  startTime: new Date(0).toISOString(),
  endTime: new Date(3 * 60 * 60_000).toISOString(),
  createdAt: new Date(0).toISOString(),
  symbols: {
    "BTC/USD": {
      multiplier: 1,
      klines: [
        { timestamp: 0, open: 10, high: 14, low: 10, close: 12, volume: 1, turnover: null },
        { timestamp: 60 * 60_000, open: 12, high: 18, low: 14, close: 16, volume: 1, turnover: null },
        { timestamp: 2 * 60 * 60_000, open: 16, high: 20, low: 16, close: 18, volume: 1, turnover: null },
        { timestamp: 3 * 60 * 60_000, open: 18, high: 22, low: 18, close: 20, volume: 1, turnover: null }
      ]
    }
  }
});

testCase("calculates the sum of hourly midpoints minus the final midpoint", () => {
  const result = calculatePrediction(dataset(), "BTC/USD", 0, 2 * 60 * 60_000);
  // Midpoints: 12, 16, 18. Differences from final midpoint: -6, -2, 0.
  assert.equal(result.candleCount, 3);
  assert.equal(result.lastAveragePrice, 18);
  assert.equal(result.sumDifference, -8);
  assert.equal(result.startTime, new Date(0).toISOString());
  assert.equal(result.endTime, new Date(2 * 60 * 60_000).toISOString());
});

testCase("uses the selected symbol's available candle range", () => {
  const ranges = getPredictionSymbolRanges(dataset());
  assert.deepEqual(ranges, [{
    symbol: "BTC/USD",
    startTime: new Date(0).toISOString(),
    endTime: new Date(3 * 60 * 60_000).toISOString()
  }]);
});

testCase("rejects non-hourly datasets", () => {
  assert.throws(() => calculatePrediction(dataset("15min"), "BTC/USD", 0, 60 * 60_000), /1 hour timeframe/);
});

testCase("rejects invalid ranges and missing data", () => {
  assert.throws(() => calculatePrediction(dataset(), "BTC/USD", 10, 10), /earlier/);
  assert.throws(() => calculatePrediction(dataset(), "ETH/USD", 0, 60 * 60_000), /not present/);
  assert.throws(() => calculatePrediction(dataset(), "BTC/USD", 10 * 60 * 60_000, 11 * 60 * 60_000), /No hourly candles/);
});
