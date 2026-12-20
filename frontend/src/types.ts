export type ExchangeId = "kraken" | "kucoin";
export const EXCHANGES: { value: ExchangeId; label: string }[] = [
  { value: "kraken", label: "Kraken Futures" }, { value: "kucoin", label: "KuCoin Futures" }
];
export const TIMEFRAMES_BY_EXCHANGE = {
  kraken: [
    { value: "1min", label: "1 minute" }, { value: "5min", label: "5 minutes" },
    { value: "15min", label: "15 minutes" }, { value: "30min", label: "30 minutes" },
    { value: "1hour", label: "1 hour" }, { value: "4hour", label: "4 hours" },
    { value: "12hour", label: "12 hours" }, { value: "1day", label: "1 day" },
    { value: "1week", label: "1 week" }
  ],
  kucoin: [
    { value: "1min", label: "1 minute" }, { value: "5min", label: "5 minutes" },
    { value: "15min", label: "15 minutes" }, { value: "30min", label: "30 minutes" },
    { value: "1hour", label: "1 hour" }, { value: "2hour", label: "2 hours" },
    { value: "4hour", label: "4 hours" }, { value: "8hour", label: "8 hours" },
    { value: "12hour", label: "12 hours" }, { value: "1day", label: "1 day" },
    { value: "1week", label: "1 week" }
  ]
} as const;
export type Timeframe = typeof TIMEFRAMES_BY_EXCHANGE.kucoin[number]["value"];
export interface CollectionJob {
  jobId: string; exchange: ExchangeId;
  status: "pending" | "running" | "completed" | "cancelled" | "failed";
  outcome?: "success" | "partial" | "failed"; timeframe: Timeframe;
  startTime: string; endTime: string; totalSymbols: number; processedSymbols: number;
  successfulSymbols: number; failedSymbols: number; currentSymbol: string | null;
  failedSymbolNames: string[]; progress: number; createdAt: string; updatedAt: string; error?: string;
}
export interface DatasetSummary {
  filename?: string; jobId: string; exchange: ExchangeId; timeframe: Timeframe;
  startTime: string; endTime: string; createdAt: string; symbolCount: number; klineCount: number;
}
export interface Movement {
  id:string; direction:"up"|"down"; status:"completed"|"ongoing";
  startedAt:number; endedAt:number|null; confirmedAt:number|null;
  startPrice:number; endPrice:number|null; minLow:number; maxHigh:number; changePercent:number|null; durationMs:number|null;
}
export interface MovementAnalysisRow {
  symbol:string; movements:number; lastPrice:number|null; multiplier:number;
  averageVolume:number; result:number|null; prediction:number|null; movementHistory:Movement[];
  fullThresholdHit:boolean; fullThresholdHitAt:number|null; fullThresholdHitPrice:number|null;
  halfThresholdHit:boolean; halfThresholdHitAt:number|null; halfThresholdHitPrice:number|null;
}
export interface MovementAnalysisResponse {
  thresholdPercent: number; startTime: string; endTime: string; datasetJobId: string; results: MovementAnalysisRow[];
}

export interface PredictionSymbolRange {
  symbol: string;
  startTime: string;
  endTime: string;
}
export interface PredictionOptions {
  timeframe: Timeframe;
  symbols: PredictionSymbolRange[];
}
export interface PredictionResult {
  symbol: string;
  startTime: string;
  endTime: string;
  candleCount: number;
  lastAveragePrice: number;
  sumDifference: number;
}
export interface PredictionResponse {
  datasetJobId: string;
  timeframe: Timeframe;
  result: PredictionResult;
}
