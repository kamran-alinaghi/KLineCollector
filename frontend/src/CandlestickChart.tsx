import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createChart, CandlestickSeries, ColorType, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { api, type ChartKline } from "./api";

const PAGE_SIZE = 200;
const INITIAL_VISIBLE_CANDLES = 100;
const toChartCandle = (candle: ChartKline) => ({
  time: Math.floor(candle.timestamp / 1000) as UTCTimestamp,
  open: candle.open, high: candle.high, low: candle.low, close: candle.close
});
const utcInput = (date: Date) => date.toISOString().slice(0, 16);

export default function CandlestickChart() {
  const [symbols, setSymbols] = useState<string[]>([]);
  const [symbol, setSymbol] = useState("");
  const [symbolInput, setSymbolInput] = useState("");
  const [cursorPrice, setCursorPrice] = useState<{ price: number; y: number } | null>(null);
  const [selectedTime, setSelectedTime] = useState(() => utcInput(new Date()));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loadedCount, setLoadedCount] = useState(0);
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const candlesRef = useRef<ChartKline[]>([]);
  const loadingBeforeRef = useRef(false);
  const loadingAfterRef = useRef(false);
  const oldestRef = useRef<number | null>(null);
  const newestRef = useRef<number | null>(null);
  const hasOlderRef = useRef<boolean | undefined>(true);
  const hasNewerRef = useRef<boolean | undefined>(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    void api.getStoredSymbols().then(({ symbols: stored }) => {
      if (!active) return;
      const available = stored.filter((item) => item.candleCount > 0).map((item) => item.symbol);
      setSymbols(available);
      setSymbol((current) => current || available[0] || "");
      setSymbolInput((current) => current || available[0] || "");
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load stored symbols.");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!hostRef.current) return;
    const chart = createChart(hostRef.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#ffffff" }, textColor: "#52647d", fontFamily: "DM Sans, sans-serif" },
      grid: { vertLines: { color: "#edf1f6" }, horzLines: { color: "#edf1f6" } },
      rightPriceScale: { borderColor: "#dfe5ed" },
      timeScale: { borderColor: "#dfe5ed", timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { vertLine: { color: "#8b9bb0" }, horzLine: { color: "#8b9bb0", labelVisible: true } }
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#16a36a", downColor: "#dc5b62", borderUpColor: "#16a36a",
      borderDownColor: "#dc5b62", wickUpColor: "#16a36a", wickDownColor: "#dc5b62",
      priceFormat: {
        type: "custom",
        minMove: 0.0000000001,
        // Keep up to 8 significant digits so small contract prices remain readable
        // without forcing large prices to display a long trail of decimal places.
        formatter: (price: number) => Number(price.toPrecision(8)).toLocaleString("en-US")
      }
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const onCrosshairMove = (param: Parameters<typeof chart.subscribeCrosshairMove>[0] extends (arg: infer T) => void ? T : never) => {
      if (!param.point || param.point.y < 0 || param.point.y > (hostRef.current?.clientHeight ?? 0)) {
        setCursorPrice(null);
        return;
      }
      const price = series.coordinateToPrice(param.point.y);
      if (price === null) {
        setCursorPrice(null);
        return;
      }
      setCursorPrice({ price, y: param.point.y });
    };
    chart.subscribeCrosshairMove(onCrosshairMove);

    return () => {
      chart.unsubscribeCrosshairMove(onCrosshairMove);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  const mergeCandles = useCallback((incoming: ChartKline[], mode: "replace" | "before" | "after" = "replace") => {
    const merged = new Map<number, ChartKline>();
    for (const candle of candlesRef.current) merged.set(candle.timestamp, candle);
    for (const candle of incoming) merged.set(candle.timestamp, candle);
    candlesRef.current = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp);

    const series = seriesRef.current;
    if (series) {
      if (mode === "replace" || mode === "before") {
        // Lightweight Charts cannot insert new historical points with update().
        // Prepending requires setData(); loadEdge restores the user's visible range.
        series.setData(candlesRef.current.map(toChartCandle));
      } else {
        // Newer candles are appended in ascending timestamp order.
        const ordered = [...incoming].sort((a, b) => a.timestamp - b.timestamp);
        for (const candle of ordered) series.update(toChartCandle(candle));
      }
    }
    setLoadedCount(candlesRef.current.length);
    oldestRef.current = candlesRef.current[0]?.timestamp ?? null;
    newestRef.current = candlesRef.current.at(-1)?.timestamp ?? null;
  }, []);

  const loadInitial = useCallback(async (nextSymbol: string, at: number) => {
    const requestId = ++requestIdRef.current;
    setLoading(true); setError("");
    candlesRef.current = []; setLoadedCount(0);
    oldestRef.current = null; newestRef.current = null;
    hasOlderRef.current = true; hasNewerRef.current = true;
    loadingBeforeRef.current = false; loadingAfterRef.current = false;
    seriesRef.current?.setData([]);
    try {
      const result = await api.getChartCandles(nextSymbol, { at, limit: PAGE_SIZE });
      if (requestId !== requestIdRef.current) return;
      mergeCandles(result.klines);
      hasOlderRef.current = result.hasOlder;
      hasNewerRef.current = result.hasNewer;
      if (result.klines.length) {
        // Keep a buffer on both sides so fitContent doesn't immediately trigger
        // simultaneous older/newer page loads after a time jump.
        const visibleCount = Math.min(INITIAL_VISIBLE_CANDLES, result.klines.length);
        const first = Math.max(0, Math.floor((result.klines.length - visibleCount) / 2));
        chartRef.current?.timeScale().setVisibleLogicalRange({
          from: first,
          to: first + visibleCount - 1
        });
      } else setError("No stored candles were found around the selected time.");
    } catch (reason) {
      if (requestId === requestIdRef.current) setError(reason instanceof Error ? reason.message : "Unable to load chart data.");
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [mergeCandles]);

  useEffect(() => {
    if (symbol && selectedTime) void loadInitial(symbol, new Date(selectedTime + ":00Z").getTime());
  }, [symbol, loadInitial]);

  useEffect(() => {
    setSymbolInput(symbol);
  }, [symbol]);

  const loadEdge = useCallback(async (direction: "before" | "after") => {
    if (!symbol || loadingBeforeRef.current || loadingAfterRef.current) return;
    if (direction === "before" && (!hasOlderRef.current || oldestRef.current === null)) return;
    if (direction === "after" && (!hasNewerRef.current || newestRef.current === null)) return;
    if (direction === "before") loadingBeforeRef.current = true;
    else loadingAfterRef.current = true;
    const requestId = requestIdRef.current;
    const previousRange = chartRef.current?.timeScale().getVisibleLogicalRange();
    const previousCount = candlesRef.current.length;
    try {
      const result = await api.getChartCandles(symbol, {
        [direction]: direction === "before" ? oldestRef.current! : newestRef.current!,
        limit: PAGE_SIZE
      });
      if (requestId !== requestIdRef.current) return;
      mergeCandles(result.klines, direction);
      if (previousRange) {
        const added = candlesRef.current.length - previousCount;
        if (added > 0) {
          // Appending newer candles can move the visible window when the user
          // is browsing near the right edge. Keep the same logical window.
          const shift = direction === "before" ? added : 0;
          chartRef.current?.timeScale().setVisibleLogicalRange({
            from: previousRange.from + shift,
            to: previousRange.to + shift
          });
        }
      }
      if (direction === "before") hasOlderRef.current = result.hasMore;
      else hasNewerRef.current = result.hasMore;
    } catch (reason) {
      if (requestId === requestIdRef.current) setError(reason instanceof Error ? reason.message : "Unable to load more candles.");
    } finally {
      if (direction === "before") loadingBeforeRef.current = false;
      else loadingAfterRef.current = false;
    }
  }, [mergeCandles, symbol]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const onRange = (range: { from: number; to: number } | null) => {
      if (!range || candlesRef.current.length === 0) return;
      if (range.from < 30) void loadEdge("before");
      if (range.to > candlesRef.current.length - 30) void loadEdge("after");
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    return () => chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
  }, [loadEdge]);

  const reload = () => {
    if (symbol && selectedTime) void loadInitial(symbol, new Date(selectedTime + ":00Z").getTime());
  };
  const timeLabel = useMemo(() => "UTC · 5-minute candles", []);

  return <section className="chart-page">
    <section className="page-heading">
      <div><div className="eyebrow">HISTORICAL MARKET DATA</div><h1>Candlestick chart</h1><p>Explore stored five-minute candles directly from DuckDB.</p></div>
      <span className="phase-chip"><span /> Historical data</span>
    </section>
    <section className="panel chart-panel">
      <div className="chart-controls">
        <label className="field"><span>Symbol</span><input
          type="text"
          list="chart-symbol-options"
          value={symbolInput}
          onChange={(event) => {
            const value = event.target.value.toUpperCase();
            setSymbolInput(value);
            if (symbols.includes(value)) setSymbol(value);
          }}
          placeholder={symbols.length ? "Type or choose a symbol" : "No stored symbols"}
          disabled={!symbols.length}
          autoComplete="off"
          aria-label="Search stored symbols"
        /><datalist id="chart-symbol-options">
          {symbols.map((item) => <option key={item} value={item} />)}
        </datalist></label>
        <label className="field"><span>Date &amp; time (UTC)</span><input type="datetime-local" value={selectedTime} onChange={(event) => setSelectedTime(event.target.value)} /></label>
        <button className="button button-primary chart-load-button" onClick={reload} disabled={!symbol || loading}> {loading ? "Loading…" : "Go to time"} </button>
      </div>
      <div className="chart-meta"><span>{timeLabel}</span><span>{loadedCount.toLocaleString()} candles loaded</span></div>
      <div ref={hostRef} className="candlestick-chart-host">
        {cursorPrice && <div className="chart-cursor-price" style={{ top: `${Math.max(0, cursorPrice.y - 13)}px` }} aria-hidden="true">{Number(cursorPrice.price.toPrecision(8)).toLocaleString("en-US")}</div>}
      </div>
      {error && <div className="chart-message" role="status">{error}</div>}
      <p className="helper-text">Drag horizontally to browse history. Use the mouse wheel or trackpad to zoom. More candles load automatically near either edge.</p>
    </section>
  </section>;
}
