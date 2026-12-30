import type { CollectionJob, DatasetSummary, ExchangeId, MovementAnalysisResponse, PredictionOptions, PredictionResponse, Timeframe } from "./types";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  // Do not send an application/json content type on body-less POST requests.
  // Fastify correctly rejects an empty JSON body with HTTP 400.
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status})`);
  return payload;
}

export interface FuturesSymbol { symbol: string; multiplier: number; }
export interface SymbolResponse { symbols: FuturesSymbol[]; count: number; fetchedAt?: string; fetched?: boolean; }
export interface DatasetListResponse { datasets: DatasetSummary[]; }
export interface ActiveDatasetResponse { dataset: DatasetSummary | null; }

export interface CollectorStatus {
  running: boolean; phase: "starting" | "backfill" | "waiting" | "error" | "stopped";
  activeSymbols: number; currentSymbol: string | null; processedSymbols: number; totalSymbols: number;
  lastCycleStartedAt: string | null; lastCycleCompletedAt: string | null; lastError: string | null;
}
export interface StorageStatus {
  database: "duckdb"; timeframe: "5min"; collectionStartTime: string;
  collector: CollectorStatus;
  storage: { symbolCount: number; activeSymbolCount: number; candleCount: number; firstTimestamp: number | null; latestTimestamp: number | null };
}
export interface ChartKline { timestamp: number; open: number; high: number; low: number; close: number; volume: number; turnover: number | null; }
export interface ChartKlineResponse { symbol: string; klines: ChartKline[]; hasMore?: boolean; hasOlder?: boolean; hasNewer?: boolean; }
export interface StoredSymbol {
  symbol: string; multiplier: number; isActive: boolean; candleCount: number; firstTimestamp: number | null; latestTimestamp: number | null;
}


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
  id: number; symbol: string; direction: "long" | "short"; contracts: number; multiplier: number;
  openedAt: string; openPrice: number; targetPrice: number; closedAt: string | null; closePrice: number | null;
  closeReason: "target" | "overdue" | "liquidation" | null; investedAmount: number;
  profitLoss: number | null; returnedAmount: number | null; prediction: number; averageVolume: number; movements: number;
}
export interface SimulationResult {
  settings: SimulationSettings; startingBalance: number; finalBalance: number; profitLoss: number;
  returnPercent: number; candlesProcessed: number; firstCandleAt: string | null; lastCandleAt: string | null;
  openedPositions: number; closedPositions: number; openPositions: number; trades: SimulationTrade[];
  equityCurve: Array<{ timestamp: string; balance: number }>;
}

export const api = {
  runSimulation: (settings: Partial<SimulationSettings>) => request<SimulationResult>("/api/simulation/run", { method: "POST", body: JSON.stringify(settings) }),
  getStorageStatus: () => request<StorageStatus>("/api/storage/status"),
  getStoredSymbols: () => request<{ symbols: StoredSymbol[] }>("/api/storage/symbols"),
  getChartCandles: (symbol: string, cursor: { at?: number; before?: number; after?: number; limit?: number }) => {
        const params = new URLSearchParams({ symbol, limit: String(cursor.limit ?? 200) });
            if (cursor.at !== undefined) params.set("at", String(cursor.at));
                if (cursor.before !== undefined) params.set("before", String(cursor.before));
                   if (cursor.after !== undefined) params.set("after", String(cursor.after));
                       return request<ChartKlineResponse>(`/api/chart/klines?${params.toString()}`);
                        },
  startPersistentCollector: () => request<{ collector: CollectorStatus }>("/api/collector/start", { method: "POST" }),
  stopPersistentCollector: () => request<{ collector: CollectorStatus }>("/api/collector/stop", { method: "POST" }),
  getSymbols: (exchange: ExchangeId) => request<SymbolResponse>(`/api/symbols?exchange=${exchange}`),
  refreshSymbols: (exchange: ExchangeId) => request<SymbolResponse>("/api/symbols/refresh", { method: "POST", body: JSON.stringify({ exchange }) }),
  getDatasets: () => request<DatasetListResponse>("/api/datasets"),
  getActiveDataset: () => request<ActiveDatasetResponse>("/api/datasets/active"),
  saveDataset: () => request<{ dataset: DatasetSummary }>("/api/datasets/save", { method: "POST" }),
  loadDataset: (filename: string) => request<{ dataset: DatasetSummary }>(
    `/api/datasets/${encodeURIComponent(filename)}/load`, { method: "POST" }
  ),
  startCollection: (input: { exchange: ExchangeId; timeframe: Timeframe; startTime: string; endTime: string }) =>
    request<CollectionJob>("/api/klines/collect", { method: "POST", body: JSON.stringify(input) }),
  cancelCollection: (jobId: string) =>
    request<{ accepted: boolean; job: CollectionJob }>(
      `/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }
    ),
  getPredictionOptions: () => request<PredictionOptions>("/api/analysis/prediction/options"),
  calculatePrediction: (input: { symbol: string; startTime: string; endTime: string }) =>
    request<PredictionResponse>("/api/analysis/prediction", { method: "POST", body: JSON.stringify(input) }),
  calculateMovements: (input: { thresholdPercent: number; startTime: string; endTime: string }) => request<MovementAnalysisResponse>(
    "/api/analysis/movements", { method: "POST", body: JSON.stringify(input) }
  ),
  jobEventsUrl: (jobId: string) => `${API_BASE}/api/jobs/${encodeURIComponent(jobId)}/events`
};
