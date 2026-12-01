import type { KLine, KLineDataset } from "../types.js";

export interface PredictionResult {
  symbol: string;
  startTime: string;
  endTime: string;
  candleCount: number;
  lastAveragePrice: number;
  sumDifference: number;
}

export interface PredictionSymbolRange {
  symbol: string;
  startTime: string;
  endTime: string;
}

export function getPredictionSymbolRanges(dataset: KLineDataset): PredictionSymbolRange[] {
  return Object.entries(dataset.symbols).flatMap(([symbol, data]) => {
    const candles = data.klines.filter((candle) =>
      Number.isFinite(candle.timestamp) && Number.isFinite(candle.high) &&
      Number.isFinite(candle.low) && candle.high >= candle.low
    ).sort((a, b) => a.timestamp - b.timestamp);
    if (candles.length === 0) return [];
    return [{
      symbol,
      startTime: new Date(candles[0].timestamp).toISOString(),
      endTime: new Date(candles[candles.length - 1].timestamp).toISOString()
    }];
  }).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export function calculatePrediction(
  dataset: KLineDataset,
  symbol: string,
  startTimestamp: number,
  endTimestamp: number
): PredictionResult {
  // if (dataset.timeframe !== "1hour") {
  //   throw new Error("Prediction requires a dataset collected with the 1 hour timeframe.");
  // }
  if (!Number.isFinite(startTimestamp) || !Number.isFinite(endTimestamp) || startTimestamp >= endTimestamp) {
    throw new Error("Start time must be earlier than end time.");
  }
  const symbolData = dataset.symbols[symbol];
  if (!symbolData) throw new Error("The selected symbol is not present in the active dataset.");

  const candles: KLine[] = symbolData.klines
    .filter((candle) =>
      Number.isFinite(candle.timestamp) && Number.isFinite(candle.high) &&
      Number.isFinite(candle.low) && candle.high >= candle.low &&
      candle.timestamp >= startTimestamp && candle.timestamp <= endTimestamp
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (candles.length === 0) {
    throw new Error("No hourly candles were found for this symbol in the selected time range.");
  }

  const averages = candles.map((candle) => (candle.high + candle.low) / 2);
  const lastAveragePrice = averages[averages.length - 1];
  const sumDifference = averages.reduce((sum, average) => sum + (average - lastAveragePrice), 0) / lastAveragePrice;

  return {
    symbol,
    startTime: new Date(candles[0].timestamp).toISOString(),
    endTime: new Date(candles[candles.length - 1].timestamp).toISOString(),
    candleCount: candles.length,
    lastAveragePrice,
    sumDifference
  };
}
