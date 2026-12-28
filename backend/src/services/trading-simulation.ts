import type { KLine } from "../types.js";
import { calculateMovementHistory } from "./movement-analysis.js";
import type { SimulationCandleRow } from "./kline-database.js";

const CANDLE_INTERVAL_MS = 5 * 60_000;
export interface SimulationSettings {
  predictionCandles: number;
  movementThresholdPercent: number;
  expectedProfitPercent: number;
  averageVolumeMinimum: number;
  predictionThreshold: number;
  predictionMaximum: number;
  minimumMovements: number;
  volumeAllocationPercent: number;
  maximumInvestmentPerSymbol: number;
  overdueCandles: number;
  startingBalance: number;
  startTime: string;
  endTime: string;
}

export interface SimulationTrade {
  id: number;
  symbol: string;
  direction: "long" | "short";
  contracts: number;
  multiplier: number;
  openedAt: string;
  openPrice: number;
  targetPrice: number;
  closedAt: string | null;
  closePrice: number | null;
  closeReason: "target" | "overdue" | "liquidation" | null;
  investedAmount: number;
  profitLoss: number | null;
  returnedAmount: number | null;
  prediction: number;
  averageVolume: number;
  movements: number;
}

export interface SimulationResult {
  settings: SimulationSettings;
  startingBalance: number;
  finalBalance: number;
  profitLoss: number;
  returnPercent: number;
  candlesProcessed: number;
  firstCandleAt: string | null;
  lastCandleAt: string | null;
  openedPositions: number;
  closedPositions: number;
  openPositions: number;
  trades: SimulationTrade[];
  equityCurve: Array<{ timestamp: string; balance: number }>;
}

interface Candidate {
  symbol: string;
  direction: "long" | "short";
  prediction: number;
  averageVolume: number;
  movements: number;
  multiplier: number;
  openingPrice: number;
}

const DEFAULT_SETTINGS: SimulationSettings = {
  predictionCandles: 96,
  movementThresholdPercent: 1,
  expectedProfitPercent: 1,
  averageVolumeMinimum: 2_000,
  predictionThreshold: 1,
  predictionMaximum: 100,
  minimumMovements: 4,
  volumeAllocationPercent: 5,
  maximumInvestmentPerSymbol: 100,
  overdueCandles: 192,
  startingBalance: 100,
  startTime: "2026-01-01",
  endTime: new Date().toISOString().slice(0, 10)
};

function validateSettings(settings: SimulationSettings): void {
  if (!Number.isInteger(settings.predictionCandles) || settings.predictionCandles < 1) {
    throw new Error("Prediction timeframe must be a positive number of five-minute candles.");
  }
  if (!Number.isInteger(settings.overdueCandles) || settings.overdueCandles < 1) {
    throw new Error("Overdue period must be a positive number of five-minute candles.");
  }
  const positive = ["movementThresholdPercent", "expectedProfitPercent", "volumeAllocationPercent", "maximumInvestmentPerSymbol", "startingBalance"] as const;
  for (const key of positive) {
    if (!Number.isFinite(settings[key]) || settings[key] <= 0) throw new Error(`${key} must be greater than zero.`);
  }
  if (!Number.isFinite(settings.averageVolumeMinimum) || settings.averageVolumeMinimum < 0) {
    throw new Error("Average volume minimum must be zero or greater.");
  }
  if (!Number.isFinite(settings.predictionThreshold) || settings.predictionThreshold < 0) {
    throw new Error("Minimum prediction must be zero or greater.");
  }
  if (!Number.isFinite(settings.predictionMaximum) || settings.predictionMaximum <= settings.predictionThreshold) {
    throw new Error("Maximum prediction must be greater than minimum prediction.");
  }
  if (!Number.isInteger(settings.minimumMovements) || settings.minimumMovements < 0) {
    throw new Error("Minimum movements must be a non-negative integer.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(settings.startTime) || !Number.isFinite(Date.parse(settings.startTime))) {
    throw new Error("Simulation start date must be a valid date.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(settings.endTime) || !Number.isFinite(Date.parse(settings.endTime))) {
    throw new Error("Simulation end date must be a valid date.");
  }
  if (settings.startTime > settings.endTime) throw new Error("Simulation start date must not be after its end date.");
  if (settings.volumeAllocationPercent > 100) throw new Error("Position sizing percentage cannot exceed 100%.");
}

function averageVolume(candles: KLine[], timeframeCandles: number): number {
  if (!candles.length || timeframeCandles <= 0) return 0;
  // Normalize by the number of five-minute intervals in the configured
  // timeframe, not by the number of rows found. Missing candles represent
  // zero recorded volume for their interval.
  return candles.reduce((total, candle) => total + candle.volume, 0) / timeframeCandles;
}

/** Preserves the existing prediction formula: sum(midpoint - final midpoint) / final midpoint. */
function calculateWindowPrediction(candles: KLine[]): number {
  const midpoints = candles.map((candle) => (candle.high + candle.low) / 2);
  const finalMidpoint = midpoints[midpoints.length - 1];
  if (!Number.isFinite(finalMidpoint) || finalMidpoint <= 0) return 0;
  return midpoints.reduce((sum, midpoint) => sum + midpoint - finalMidpoint, 0) / finalMidpoint;
}

function findCandidate(
  symbol: string,
  candles: KLine[],
  multiplier: number,
  settings: SimulationSettings
): Candidate | null {
  // A candidate must have a complete prediction window. Missing database
  // intervals cannot be treated as if the required candles existed.
  if (candles.length < settings.predictionCandles) return null;
  const volume = averageVolume(candles, settings.predictionCandles);
  if (volume <= settings.averageVolumeMinimum) return null;

  const movements = calculateMovementHistory(candles, settings.movementThresholdPercent).length;
  if (movements <= settings.minimumMovements) return null;

  const prediction = calculateWindowPrediction(candles);
  const absolutePrediction = Math.abs(prediction);
  if (absolutePrediction <= settings.predictionThreshold || absolutePrediction > settings.predictionMaximum) return null;

  const finalCandle = candles[candles.length - 1];
  const direction = prediction > 0 ? "long" : "short";
  const openingPrice = direction === "long" ? finalCandle.high : finalCandle.low;
  if (!Number.isFinite(openingPrice) || openingPrice <= 0 || multiplier <= 0) return null;

  return { symbol, direction, prediction, averageVolume: volume, movements, multiplier, openingPrice };
}

function createTrade(candidate: Candidate, contracts: number, timestamp: number, settings: SimulationSettings, id: number): SimulationTrade {
  const targetPrice = candidate.direction === "long"
    ? candidate.openingPrice * (1 + settings.expectedProfitPercent / 100)
    : candidate.openingPrice * (1 - settings.expectedProfitPercent / 100);
  return {
    id, symbol: candidate.symbol, direction: candidate.direction, contracts,
    multiplier: candidate.multiplier, openedAt: new Date(timestamp).toISOString(),
    openPrice: candidate.openingPrice, targetPrice, closedAt: null, closePrice: null,
    closeReason: null, investedAmount: contracts * candidate.multiplier * candidate.openingPrice,
    profitLoss: null, returnedAmount: null, prediction: candidate.prediction,
    averageVolume: candidate.averageVolume, movements: candidate.movements
  };
}

function closeTrade(
  trade: SimulationTrade,
  timestamp: number,
  reason: "target" | "overdue" | "liquidation",
  closePrice: number
): number {
  const priceDifference = trade.direction === "long"
    ? closePrice - trade.openPrice
    : trade.openPrice - closePrice;
  const profitLoss = priceDifference * trade.contracts * trade.multiplier;
  const returnedAmount = Math.max(0, trade.investedAmount + profitLoss);
  trade.closedAt = new Date(timestamp).toISOString();
  trade.closePrice = closePrice;
  trade.closeReason = reason;
  trade.profitLoss = profitLoss;
  trade.returnedAmount = returnedAmount;
  return returnedAmount;
}

function processOpenTrade(trade: SimulationTrade, candle: KLine, timestamp: number, settings: SimulationSettings): number | null {
  // Isolated 1x leverage: only short positions have a liquidation boundary in this model.
  if (trade.direction === "short" && candle.high >= trade.openPrice * 2) {
    return closeTrade(trade, timestamp, "liquidation", trade.openPrice * 2);
  }

  const targetHit = trade.direction === "long"
    ? candle.high >= trade.targetPrice
    : candle.low <= trade.targetPrice;
  if (targetHit) return closeTrade(trade, timestamp, "target", trade.targetPrice);

  const overdueAt = Date.parse(trade.openedAt) + settings.overdueCandles * CANDLE_INTERVAL_MS;
  if (timestamp >= overdueAt) {
    const adversePrice = trade.direction === "long" ? candle.low : candle.high;
    return closeTrade(trade, timestamp, "overdue", adversePrice);
  }
  return null;
}

async function* groupCandlesByTimestamp(
  rows: AsyncIterable<SimulationCandleRow> | Iterable<SimulationCandleRow>
): AsyncGenerator<[number, SimulationCandleRow[]]> {
  let activeTimestamp: number | null = null;
  let group: SimulationCandleRow[] = [];
  for await (const row of rows) {
    if (activeTimestamp !== null && row.timestamp !== activeTimestamp) {
      yield [activeTimestamp, group];
      group = [];
    }
    activeTimestamp = row.timestamp;
    group.push(row);
  }
  if (activeTimestamp !== null && group.length) yield [activeTimestamp, group];
}

export async function runHistoricalSimulation(
  rows: AsyncIterable<SimulationCandleRow> | Iterable<SimulationCandleRow>,
  input: Partial<SimulationSettings> = {},
  latestCandleAtBySymbol?: ReadonlyMap<string, number>
): Promise<SimulationResult> {
  const settings = { ...DEFAULT_SETTINGS, ...input };
  validateSettings(settings);
  const simulationStart = Date.parse(`${settings.startTime}T00:00:00.000Z`);
  const simulationEnd = Date.parse(`${settings.endTime}T23:59:59.999Z`);

  const historyBySymbol = new Map<string, KLine[]>();
  const openBySymbol = new Map<string, SimulationTrade>();
  const trades: SimulationTrade[] = [];
  const equityCurve: SimulationResult["equityCurve"] = [];
  let inventory = settings.startingBalance;
  let tempAccount = 0;
  let nextTradeId = 1;
  let candlesProcessed = 0;
  let firstTimestamp: number | null = null;
  let lastTimestamp: number | null = null;

  for await (const [timestamp, currentRows] of groupCandlesByTimestamp(rows)) {
    if (timestamp > simulationEnd) break;
    const isWithinSimulation = timestamp >= simulationStart;
    const currentBySymbol = new Map(currentRows.map((row) => [row.symbol, row]));

    // Update each symbol's rolling window with this candle, including symbols with open positions.
    for (const row of currentRows) {
      const history = historyBySymbol.get(row.symbol) ?? [];
      history.push(row);
      const predictionWindowStart = timestamp - settings.predictionCandles * CANDLE_INTERVAL_MS;
      // Keep every available candle in the rolling duration, rather than the
      // last N rows. The start boundary is exclusive so a complete window of
      // N five-minute intervals contains N observations when data is complete.
      while (history.length > 0 && history[0].timestamp <= predictionWindowStart) {
        history.shift();
      }
      historyBySymbol.set(row.symbol, history);
    }

    // Pre-start candles populate rolling history but cannot trigger trades.
    if (!isWithinSimulation) continue;
    candlesProcessed += currentRows.length;
    if (firstTimestamp === null) firstTimestamp = timestamp;
    lastTimestamp = timestamp;
    inventory += tempAccount;
    tempAccount = 0;

    // 1) Manage positions that were already open before this candle.
    for (const [symbol, trade] of openBySymbol) {
      const row = currentBySymbol.get(symbol);
      if (!row) continue;
      const returned = processOpenTrade(trade, row, timestamp, settings);
      if (returned !== null) {
        tempAccount += returned;
        openBySymbol.delete(symbol);
      }
    }

    // 2) Evaluate candidates only after all existing positions have been processed.
    const candidates: Candidate[] = [];
    for (const row of currentRows) {
      if (openBySymbol.has(row.symbol)) continue;
      const history = historyBySymbol.get(row.symbol) ?? [];
      const candidate = findCandidate(row.symbol, history, row.multiplier, settings);
      if (candidate) candidates.push(candidate);
    }
    candidates.sort((a, b) => b.movements - a.movements || a.symbol.localeCompare(b.symbol));

    // 3) Open positions in candidate order. Closing proceeds remain in tempAccount until next candle.
    for (const candidate of candidates) {
      if (inventory <= 1) break;
      // Do not open a position unless this symbol has data reaching its overdue threshold.
      const latestSymbolCandle = latestCandleAtBySymbol?.get(candidate.symbol);
      const overdueAt = timestamp + settings.overdueCandles * CANDLE_INTERVAL_MS;
      if (latestCandleAtBySymbol && (latestSymbolCandle === undefined || latestSymbolCandle < overdueAt)) continue;
      const unitCost = candidate.multiplier * candidate.openingPrice;
      const volumeAllocationAmount = candidate.averageVolume * settings.volumeAllocationPercent / 100;
      const desiredContracts = Math.floor(volumeAllocationAmount / unitCost);
      const symbolCapContracts = Math.floor(settings.maximumInvestmentPerSymbol / unitCost);
      const affordableContracts = Math.floor(inventory / unitCost);
      const contracts = Math.min(desiredContracts, symbolCapContracts, affordableContracts);
      if (contracts < 1) continue;
      const trade = createTrade(candidate, contracts, timestamp, settings, nextTradeId++);
      if (trade.investedAmount > inventory + 1e-9) continue;
      inventory -= trade.investedAmount;
      trades.push(trade);
      openBySymbol.set(candidate.symbol, trade);
    }

    equityCurve.push({ timestamp: new Date(timestamp).toISOString(), balance: inventory + tempAccount +
      [...openBySymbol.values()].reduce((sum, trade) => sum + trade.investedAmount, 0) });
  }

  if (firstTimestamp === null || lastTimestamp === null) {
    throw new Error("No DuckDB candles were found in the selected simulation date range.");
  }

  const remainingCollateral = [...openBySymbol.values()].reduce((sum, trade) => sum + trade.investedAmount, 0);
  const finalBalance = inventory + tempAccount + remainingCollateral;

  return {
    settings,
    startingBalance: settings.startingBalance,
    finalBalance,
    profitLoss: finalBalance - settings.startingBalance,
    returnPercent: ((finalBalance - settings.startingBalance) / settings.startingBalance) * 100,
    candlesProcessed,
    firstCandleAt: new Date(firstTimestamp).toISOString(),
    lastCandleAt: new Date(lastTimestamp).toISOString(),
    openedPositions: trades.length,
    closedPositions: trades.filter((trade) => trade.closedAt !== null).length,
    openPositions: openBySymbol.size,
    trades,
    equityCurve
  };
}

export { DEFAULT_SETTINGS as DEFAULT_SIMULATION_SETTINGS };
