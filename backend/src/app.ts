import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import cors from "@fastify/cors";
import { config } from "./config.js";
import { cancelCollection, getJob, hasRunningJob, startCollection, subscribeToJob } from "./services/collection.js";
import { getExchangeProvider, isExchangeId } from "./services/providers.js";
import {
  getActiveDataset, getDatasetSummary, isTimeframe, listSavedDatasets,
  loadSavedDataset, saveActiveDataset
} from "./services/dataset.js";
import type { CollectionRequest, ExchangeId, FuturesSymbol, Timeframe } from "./types.js";
import { analyzeDatasetMovements } from "./services/movement-analysis.js";
import { calculatePrediction, getPredictionSymbolRanges } from "./services/prediction.js";
import { getCollectorStatus, startKlineCollector, stopKlineCollector } from "./services/kucoin-collector.js";
import { getStorageStatus, getSimulationSymbolLastTimestamps, listStoredSymbols, readChartKlines, readChartWindow, readKlines, streamSimulationCandles } from "./services/kline-database.js";
import { DEFAULT_SIMULATION_SETTINGS, runHistoricalSimulation, type SimulationSettings } from "./services/trading-simulation.js";

const activeSymbolsByExchange = new Map<ExchangeId, FuturesSymbol[]>();
const DEFAULT_EXCHANGE: ExchangeId = "kraken";
function parseExchange(value: unknown): ExchangeId {
  if (value === undefined || value === null || value === "") return DEFAULT_EXCHANGE;
  if (!isExchangeId(value)) throw new Error("Choose a supported exchange.");
  return value;
}
function isTimeframeForExchange(value: unknown, exchange: ExchangeId): value is Timeframe {
  return isTimeframe(value) && getExchangeProvider(exchange).supportsTimeframe(value);
}

interface CollectBody {
  exchange?: unknown;
  timeframe?: unknown;
  startTime?: unknown;
  endTime?: unknown;
}

function parseCollectionRequest(body: CollectBody): CollectionRequest {
  const exchange = parseExchange(body.exchange);
  if (!isTimeframeForExchange(body.timeframe, exchange)) throw new Error(`Choose a timeframe supported by ${getExchangeProvider(exchange).label}.`);
  if (typeof body.startTime !== "string" || typeof body.endTime !== "string") {
    throw new Error("Start time and end time are required.");
  }
  const start = new Date(body.startTime);
  const requestedEnd = new Date(body.endTime);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(requestedEnd.getTime())) {
    throw new Error("Start time and end time must be valid ISO date values.");
  }
  const end = new Date(Math.min(requestedEnd.getTime(), config.collectionEndTimeExclusive - 1));
  if (start.getTime() >= end.getTime()) throw new Error("Start time must be earlier than the allowed collection end time.");
  if (requestedEnd.getTime() > Date.now() + 60_000 && requestedEnd.getTime() < config.collectionEndTimeExclusive) throw new Error("End time cannot be in the future.");
  return { exchange, timeframe: body.timeframe, startTime: start.toISOString(), endTime: end.toISOString() };
}

function sendError(reply: FastifyReply, error: unknown, fallback: string, status = 502) {
  const message = error instanceof Error ? error.message : fallback;
  return reply.code(status).send({ error: message || fallback });
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: true, bodyLimit: 1_048_576 });
  await app.register(cors, {
    origin: config.corsOrigin.split(",").map((origin) => origin.trim()),
    methods: ["GET", "POST", "OPTIONS"]
  });

  app.get("/api/health", async () => ({ status: "ok", collector: getCollectorStatus() }));

  app.post("/api/collector/start", async (_request, reply) => {
    try {
      await startKlineCollector();
      return reply.code(202).send({ collector: getCollectorStatus() });
    } catch (error) {
      return sendError(reply, error, "Unable to start the KuCoin collector.", 503);
    }
  });

  app.post("/api/collector/stop", async (_request, reply) => {
    try {
      await stopKlineCollector();
      return { collector: getCollectorStatus() };
    } catch (error) {
      return sendError(reply, error, "Unable to stop the KuCoin collector.", 503);
    }
  });

  app.get("/api/storage/status", async (_request, reply) => {
    try {
      return { database: "duckdb", timeframe: "5min", collectionStartTime: new Date(config.collectionStartTime).toISOString(), collector: getCollectorStatus(), storage: await getStorageStatus() };
    } catch (error) {
      return sendError(reply, error, "Unable to read database status.", 503);
    }
  });

  app.get("/api/storage/symbols", async (_request, reply) => {
    try { return { symbols: await listStoredSymbols() }; }
    catch (error) { return sendError(reply, error, "Unable to read stored symbols.", 503); }
  });

  app.get<{ Querystring: { symbol?: string; from?: string; to?: string; limit?: string; offset?: string } }>("/api/storage/klines", async (request, reply) => {
    const { symbol, from, to, limit, offset } = request.query;
    if (!symbol?.trim()) return reply.code(400).send({ error: "A symbol is required." });
    const fromTimestamp = from === undefined ? config.collectionStartTime : Number(from);
    const toTimestamp = to === undefined ? Date.now() : Number(to);
    const pageSize = limit === undefined ? 1000 : Number(limit);
    const pageOffset = offset === undefined ? 0 : Number(offset);
    if (![fromTimestamp, toTimestamp, pageSize, pageOffset].every(Number.isFinite) ||
      fromTimestamp > toTimestamp || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 5000 ||
      !Number.isInteger(pageOffset) || pageOffset < 0) {
      return reply.code(400).send({ error: "Use valid from/to timestamps, a limit between 1 and 5000, and a non-negative offset." });
    }
    try {
      const klines = await readKlines(symbol.trim(), fromTimestamp, toTimestamp, pageSize, pageOffset);
      return { symbol: symbol.trim(), from: fromTimestamp, to: toTimestamp, limit: pageSize, offset: pageOffset, count: klines.length, klines };
    } catch (error) { return sendError(reply, error, "Unable to read stored KLines.", 503); }
  });


  app.get<{ Querystring: { symbol?: string; at?: string; before?: string; after?: string; limit?: string } }>("/api/chart/klines", async (request, reply) => {
    const { symbol, at, before, after, limit } = request.query;
    if (!symbol?.trim()) return reply.code(400).send({ error: "A symbol is required." });
    const pageSize = limit === undefined ? 200 : Number(limit);
    if (!Number.isInteger(pageSize) || pageSize < 20 || pageSize > 1000) {
      return reply.code(400).send({ error: "Chart page size must be between 20 and 1000 candles." });
    }
    const cursorCount = Number(at !== undefined) + Number(before !== undefined) + Number(after !== undefined);
    if (cursorCount !== 1) return reply.code(400).send({ error: "Provide exactly one of at, before, or after." });
    try {
      if (at !== undefined) {
        const timestamp = Number(at);
        if (!Number.isFinite(timestamp)) return reply.code(400).send({ error: "The selected timestamp is invalid." });
        return { symbol: symbol.trim(), ...(await readChartWindow(symbol.trim(), timestamp, pageSize)) };
      }
      const direction = before !== undefined ? "before" : "after";
      const timestamp = Number(before ?? after);
      if (!Number.isFinite(timestamp)) return reply.code(400).send({ error: "The chart cursor is invalid." });
      return { symbol: symbol.trim(), ...(await readChartKlines(symbol.trim(), timestamp, direction, pageSize)) };
    } catch (error) {
      return sendError(reply, error, "Unable to read chart candles.", 503);
    }
  });

  app.get<{ Querystring: { exchange?: string } }>("/api/symbols", async (request, reply) => {
    let exchange: ExchangeId;
    try { exchange = parseExchange(request.query.exchange); }
    catch (error) { return sendError(reply, error, "Unsupported exchange.", 400); }
    const symbols = activeSymbolsByExchange.get(exchange) ?? [];
    return { exchange, symbols, count: symbols.length, fetched: symbols.length > 0 };
  });

  app.post<{ Body: { exchange?: unknown } }>("/api/symbols/refresh", async (request, reply) => {
    try {
      const exchange = parseExchange(request.body?.exchange);
      const provider = getExchangeProvider(exchange);
      const symbols = await provider.fetchSymbols();
      activeSymbolsByExchange.set(exchange, symbols);
      return { exchange, symbols, count: symbols.length, fetchedAt: new Date().toISOString() };
    } catch (error) {
      return sendError(reply, error, "Unable to fetch active exchange symbols.");
    }
  });

  app.post<{ Body: CollectBody }>("/api/klines/collect", async (request, reply) => {
    try {
      const collectionRequest = parseCollectionRequest(request.body ?? {});
      const symbols = activeSymbolsByExchange.get(collectionRequest.exchange) ?? [];
      const job = startCollection(collectionRequest, symbols);
      return reply.code(202).send(job);
    } catch (error) {
      return sendError(reply, error, "Unable to start collection.", 400);
    }
  });

  app.post<{ Params: { jobId: string } }>("/api/jobs/:jobId/cancel", async (request, reply) => {
    const job = cancelCollection(request.params.jobId);
    if (!job) return reply.code(404).send({ error: "Collection job not found." });
    if (job.status !== "pending" && job.status !== "running") {
      return reply.code(409).send({ error: "This collection job is no longer running." });
    }
    return { accepted: true, job };
  });

  app.get<{ Params: { jobId: string } }>("/api/jobs/:jobId", async (request, reply) => {
    const job = getJob(request.params.jobId);
    if (!job) return reply.code(404).send({
      error: "Collection job not found. It may have been cleared by a backend restart."
    });
    return job;
  });

  app.get<{ Params: { jobId: string } }>("/api/jobs/:jobId/events", async (request, reply) => {
    const jobId = request.params.jobId;
    const initial = getJob(jobId);
    if (!initial) return reply.code(404).send({ error: "Collection job not found." });

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    raw.write(`event: progress\ndata: ${JSON.stringify(initial)}\n\n`);

    const unsubscribe = subscribeToJob(jobId, (snapshot) => {
      if (!raw.destroyed) raw.write(`event: progress\ndata: ${JSON.stringify(snapshot)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      if (!raw.destroyed) raw.write(": keep-alive\n\n");
    }, 15_000);

    raw.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });


  app.post<{ Body: { thresholdPercent?: unknown; startTime?: unknown; endTime?: unknown } }>("/api/analysis/movements", async (request, reply) => {
    const dataset = getActiveDataset();
    if (!dataset) return reply.code(409).send({ error: "Load or collect a dataset before running movement analysis." });
    const { thresholdPercent, startTime, endTime } = request.body ?? {};
    if (typeof thresholdPercent !== "number" || !Number.isFinite(thresholdPercent) || thresholdPercent <= 0) {
      return reply.code(400).send({ error: "Threshold percentage must be a positive number." });
    }
    if (typeof startTime !== "string" || typeof endTime !== "string") {
      return reply.code(400).send({ error: "Start time and end time are required." });
    }
    const start = new Date(startTime), end = new Date(endTime);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start.getTime() >= end.getTime()) {
      return reply.code(400).send({ error: "Choose a valid range with start time earlier than end time." });
    }
    try {
      return {
        thresholdPercent,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        datasetJobId: dataset.jobId,
        results: analyzeDatasetMovements(dataset, thresholdPercent, start.getTime(), end.getTime())
      };
    } catch (error) {
      return sendError(reply, error, "Unable to calculate price movements.", 400);
    }
  });

  app.get("/api/analysis/prediction/options", async (_request, reply) => {
    const dataset = getActiveDataset();
    if (!dataset) return reply.code(409).send({ error: "Load or collect a dataset before running prediction analysis." });
    return {
      timeframe: dataset.timeframe,
      symbols: getPredictionSymbolRanges(dataset)
    };
  });

  app.post<{ Body: { symbol?: unknown; startTime?: unknown; endTime?: unknown } }>("/api/analysis/prediction", async (request, reply) => {
    const dataset = getActiveDataset();
    if (!dataset) return reply.code(409).send({ error: "Load or collect a dataset before running prediction analysis." });
    const { symbol, startTime, endTime } = request.body ?? {};
    if (typeof symbol !== "string" || !symbol.trim() || typeof startTime !== "string" || typeof endTime !== "string") {
      return reply.code(400).send({ error: "Symbol, start time, and end time are required." });
    }
    const start = new Date(startTime);
    const end = new Date(endTime);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start.getTime() >= end.getTime()) {
      return reply.code(400).send({ error: "Choose a valid range with start time earlier than end time." });
    }
    try {
      return {
        datasetJobId: dataset.jobId,
        timeframe: dataset.timeframe,
        result: calculatePrediction(dataset, symbol.trim(), start.getTime(), end.getTime())
      };
    } catch (error) {
      return sendError(reply, error, "Unable to calculate prediction.", 400);
    }
  });


  app.post<{ Body: Partial<SimulationSettings> }>("/api/simulation/run", async (request, reply) => {
    try {
      const settings = { ...DEFAULT_SIMULATION_SETTINGS, ...(request.body ?? {}) };
      const simulationStart = Date.parse(`${settings.startTime}T00:00:00.000Z`);
      const simulationEnd = Date.parse(`${settings.endTime}T23:59:59.999Z`);
      if (!Number.isFinite(simulationStart) || !Number.isFinite(simulationEnd) || simulationStart > simulationEnd) {
        throw new Error("Choose a valid simulation date range.");
      }
      const historyStart = simulationStart - settings.predictionCandles * 5 * 60_000;
      const candles = streamSimulationCandles(historyStart, simulationEnd);
      const latestCandleAtBySymbol = await getSimulationSymbolLastTimestamps(simulationStart, simulationEnd);
      return await runHistoricalSimulation(candles, settings, latestCandleAtBySymbol);
    } catch (error) {
      return sendError(reply, error, "Unable to run the historical simulation.", 400);
    }
  });

  app.get("/api/datasets", async () => ({ datasets: await listSavedDatasets() }));
  app.get("/api/datasets/active", async () => ({ dataset: getDatasetSummary(getActiveDataset()) }));

  app.post("/api/datasets/save", async (_request, reply) => {
    if (hasRunningJob()) return reply.code(409).send({ error: "Wait for collection to finish before saving the dataset." });
    try {
      const dataset = await saveActiveDataset();
      return reply.code(201).send({ dataset });
    } catch (error) {
      return sendError(reply, error, "Unable to save the active dataset.", 400);
    }
  });

  app.post<{ Params: { filename: string } }>("/api/datasets/:filename/load", async (request, reply) => {
    if (hasRunningJob()) return reply.code(409).send({ error: "Wait for collection to finish before loading a dataset." });
    try {
      const dataset = await loadSavedDataset(request.params.filename);
      return { dataset: getDatasetSummary(dataset) };
    } catch (error) {
      return sendError(reply, error, "Unable to load the selected dataset.", 400);
    }
  });

  return app;
}
