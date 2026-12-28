# KLineCollector

React + TypeScript frontend and Fastify + TypeScript backend for collecting and analyzing KuCoin Futures market data. Historical five-minute candles are stored persistently in DuckDB.

## Requirements
- Node.js 20+
- npm 10+

## Start
```bash
npm install
npm run dev
```
Frontend: http://localhost:5173. API: http://localhost:3001.

Copy `backend/.env.example` to `backend/.env` to configure ports, CORS, KuCoin API settings, request delay, and the DuckDB database path.


## Automatic KuCoin candle collection

The backend now starts a persistent KuCoin Futures collector automatically at startup.

- Only active KuCoin Futures contracts are collected.
- Collection timeframe is fixed at **5 minutes**.
- Historical collection begins at **2026-01-01 00:00:00 UTC**.
- For each active symbol, collection resumes from the next five-minute candle after its latest stored candle. Symbols with no stored candles begin at the configured collection start.
- KuCoin's maximum 500-candle response window is respected.
- Only fully closed candles are stored, and collection is capped at the exclusive UTC boundary **2027-01-01 00:00:00** (last eligible five-minute candle starts at 2026-12-31 23:55:00).
- The collector catches up all missing closed candles, then checks again shortly after each five-minute boundary while enabled.
- Start and stop are controlled from the Data collection tab. Stop pauses after the current API page finishes; it does not delete stored candles. Start resumes from each symbol's latest stored candle.
- Candle writes are idempotent on the `(symbol, timestamp)` key, so retrying a page updates existing rows rather than creating duplicates.
- Active contract multipliers and active/inactive status are stored separately from candle data.
- The collector continues with other symbols when one symbol's request fails; the most recent error is exposed in collector status and written to backend logs.
- DuckDB data persists across backend restarts. The database file is git-ignored.

### DuckDB schema

- `symbols`: symbol, contract multiplier, active status, first-seen time, and last-seen time.
- `klines`: symbol, candle timestamp (UTC epoch milliseconds), OHLC prices, volume, and turnover. The primary key is `(symbol, timestamp)`.

Default database file: `backend/data/kucoin-futures.duckdb` when running the backend workspace from its directory.

### Storage API

- `GET /api/storage/status`: collector progress and database row counts/time range.
- `POST /api/collector/start`: start or resume collection.
- `POST /api/collector/stop`: stop collection after the current request/page completes.
- `GET /api/storage/symbols`: stored contracts and per-symbol candle counts/latest timestamps.
- `GET /api/storage/klines?symbol=XBTUSDTM&from=<epoch-ms>&to=<epoch-ms>&limit=1000&offset=0`: read stored candles in ascending timestamp order. The limit is capped at 5,000.

Environment settings:
- `DATABASE_PATH`: DuckDB file path (default `./data/kucoin-futures.duckdb`).
- `COLLECTION_START_TIME`: UTC ISO timestamp (default `2026-01-01T00:00:00.000Z`).
- `KUCOIN_KLINE_REQUEST_DELAY_MS`: minimum delay between candle API requests (default 50ms).

The older manual JSON dataset collection and analysis endpoints remain in the code during this transition; the automatic DuckDB collector does not depend on those in-memory datasets.

## Existing exchange adapters and manual analysis
- Kraken Futures is selected by default; KuCoin Futures is also supported.
- Select an exchange, fetch its tradable futures instruments, choose a supported timeframe and date range, and collect candles for each symbol sequentially.
- The collection engine is exchange-independent. Exchange providers implement symbol discovery and candle retrieval; both normalize data into the same KLine dataset format.
- Symbol caches are kept separately per exchange.
- Kraken Futures timeframes: 1m, 5m, 15m, 30m, 1h, 4h, 12h, 1d, 1w.
- KuCoin Futures retains the existing timeframes, including 2h and 8h.
- Kraken instrument `contractSize` is normalized to the shared `multiplier` field; KuCoin contract `multiplier` remains unchanged.
- Kraken's public candle endpoint does not provide turnover; its normalized KLines store `turnover: null`. KuCoin turnover remains populated from its API.
- Request delays are configured independently using `KRAKEN_KLINE_REQUEST_DELAY_MS` and `KUCOIN_KLINE_REQUEST_DELAY_MS`.

### Public API endpoints
**Kraken Futures**
- `GET /derivatives/api/v3/instruments`
- `GET /api/charts/v1/trade/{symbol}/{resolution}`

**KuCoin Futures**
- `GET /api/v1/contracts/active`
- `GET /api/v1/kline/query`

Kraken candle `from` and `to` parameters use epoch seconds; returned candle timestamps are milliseconds. Kraken's documented resolutions are mapped to app timeframe values. KuCoin KLine `granularity` is in minutes and `from`/`to` use milliseconds. KuCoin documents a maximum of 500 candles per response.

## Collection behavior
- Process symbols sequentially with a provider-specific minimum interval between KLine API requests, including pagination.
- Page requested date ranges into windows of up to 500 intervals.
- Stream job progress over SSE.
- Abort an in-flight request or pending throttle wait; do not start subsequent requests after cancellation.
- Keep data from fully completed symbols in the active in-memory dataset when a collection is aborted.
- Skip failed symbols and continue when a request fails for reasons other than cancellation.
- Keep the active dataset in backend memory; save manually as a new JSON file.
- List and load saved files, replacing the active in-memory dataset.
- One collection job runs at a time.

## Dataset format
New exports use schema version 3 and include `exchange` and `marketType: "futures"` metadata. Datasets from different exchanges are independent; the application does not compare results across exchanges. Existing schema version 2 datasets are migrated on load and treated as KuCoin Futures datasets.

Symbols, jobs, and the active dataset are memory-only and are cleared on backend restart. Saved files live in `backend/data/klines` and are git-ignored. Collection never saves automatically.

## API
- GET /api/health
- GET /api/symbols?exchange=kraken|kucoin
- POST /api/symbols/refresh (body: `{ "exchange": "kraken" }`; defaults to Kraken)
- POST /api/klines/collect (body: `exchange`, `timeframe`, `startTime`, `endTime`)
- POST /api/jobs/:jobId/cancel
- GET /api/jobs/:jobId
- GET /api/jobs/:jobId/events (SSE)
- GET /api/datasets
- GET /api/datasets/active
- POST /api/datasets/save
- POST /api/datasets/:filename/load
- POST /api/analysis/movements

## Price movement analysis
- Analyze every symbol in the active dataset using KLine high prices only for directional movement counts.
- Accept a user-defined positive reversal threshold percentage.
- Count directional legs when price advances by the threshold from a local low or reverses by the threshold from a local high; extensions in the same direction remain one movement.
- Calculate average volume as the arithmetic mean of all candle `volume` values for that symbol.
- Calculate the final result as `lastPrice * multiplier * averageVolume`, where `lastPrice` is the most recent candle's high.
- Return movement history for each symbol, including direction, status, start timestamp/price, final extreme timestamp/price, percentage change, and duration.
- For completed movements, record `endedAt` (the candle containing the final high/low) and `confirmedAt` (the later candle that reaches the reversal threshold). The latest threshold-qualified leg remains ongoing until a reversal confirms it.
- Candle timestamps identify the candle containing the high; the algorithm does not infer the exact intr candle time.
- Show symbol, movement count, last price, multiplier, average volume, and result in the table. Expand a symbol row to inspect its movement history.
- Support independent per-column filters; numeric columns accept exact values and `>`, `>=`, `<`, `<=` comparisons. All columns are sortable.

The same analysis engine is used for either selected exchange. Analysis runs in the backend and does not modify the collected dataset. No order execution is implemented.
\nMovement records also include `minLow` and `maxHigh`, the minimum candle low and maximum candle high across the movement interval (start candle through the final pivot candle; for ongoing movements, through the latest available candle). The reversal-confirmation candle is excluded from a completed movement range.\n

## Prediction analysis
- The Prediction section uses the active in-memory dataset and lists symbols that contain valid candle data. The symbol field supports typing to filter the available symbols.
- Prediction currently requires a dataset collected with the **1 hour** timeframe so each input observation represents one hourly candle.
- Choose a start and end time within the selected symbol's available candle range. The bounds are based on the actual first and last candle timestamps for that symbol.
- For each hourly candle in the inclusive selected range, calculate its midpoint as `(high + low) / 2`. Subtract the final candle's midpoint from every midpoint and sum the differences: `Σ(midpoint[i] - midpoint[last])`.
- The calculation runs in the separate `backend/src/services/prediction.ts` service and does not modify the dataset.
- API: `GET /api/analysis/prediction/options` and `POST /api/analysis/prediction` (body: `symbol`, `startTime`, `endTime`).


## Historical trading simulation

The **Trading simulation** tab runs a historical backtest over a user-selected start and end date using only five-minute candles stored in DuckDB. Date boundaries are interpreted as UTC dates and the end date is inclusive. It does not call KuCoin or any other exchange API. Candles immediately before the selected start date are loaded only to warm up each symbol's rolling prediction window; no positions are opened before the selected start date.

Simulation settings include the rolling prediction/movement/volume window (entered in five-minute-candle equivalents), movement threshold, expected profit target, minimum average volume, absolute prediction threshold, minimum movement count, position sizing percentage, overdue period, and starting balance. The prediction setting is converted to an elapsed duration (for example, 96 means eight hours); the simulator uses every candle available for each symbol within that duration, so the number of observations can vary when candles are missing. The maximum investment per symbol caps the total notional amount committed to any one symbol; actual sizing is the minimum of volume-based sizing, this per-symbol cap, and available balance. The overdue setting is also an elapsed duration from the position's opening timestamp (for example, 192 means 16 hours), not a count of candles received.

The simulator processes candles chronologically. It first releases funds from the previous candle's temporary account, then manages existing positions (liquidation before target and overdue checks), and finally opens eligible positions in descending movement-count order. Closing proceeds are not available for new positions until the next candle. Fees and slippage are not included.

Historical candles are read from DuckDB in ordered pages so the full database history is not loaded into memory at once. Position history records opening and closing timestamps/prices, contract count, target, closing reason, and realized P/L.
