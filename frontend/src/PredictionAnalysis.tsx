import { useEffect, useState } from "react";
import { BrainCircuit, Calculator, Clock3, LoaderCircle } from "lucide-react";
import { api } from "./api";
import type { PredictionOptions, PredictionResult } from "./types";

interface Props { hasActiveDataset: boolean; disabled: boolean; }

const toUtcDateTime = (value: string) => new Date(value).toISOString().slice(0, 16);
const formatValue = (value: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 12 }).format(value);
const formatDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short"
}).format(new Date(value));

export default function PredictionAnalysis({ hasActiveDataset, disabled }: Props) {
  const [options, setOptions] = useState<PredictionOptions | null>(null);
  const [symbol, setSymbol] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [result, setResult] = useState<PredictionResult | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasActiveDataset) { setOptions(null); return; }
    let cancelled = false;
    setLoadingOptions(true);
    api.getPredictionOptions().then((response) => {
      if (cancelled) return;
      setOptions(response);
      const first = response.symbols[0];
      if (first) {
        setSymbol(first.symbol);
        setStartTime(toUtcDateTime(first.startTime));
        setEndTime(toUtcDateTime(first.endTime));
      }
    }).catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load prediction options.");
    }).finally(() => { if (!cancelled) setLoadingOptions(false); });
    return () => { cancelled = true; };
  }, [hasActiveDataset]);

  const selected = options?.symbols.find((item) => item.symbol === symbol);
  const chooseSymbol = (value: string) => {
    setSymbol(value);
    const next = options?.symbols.find((item) => item.symbol === value);
    if (next) {
      setStartTime(toUtcDateTime(next.startTime));
      setEndTime(toUtcDateTime(next.endTime));
    }
    setResult(null);
    setError(null);
  };

  const calculate = async () => {
    if (!selected || !startTime || !endTime) return;
    const start = new Date(`${startTime}:00Z`);
    const end = new Date(`${endTime}:00Z`);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) {
      setError("Choose a valid start and end time. Start must be earlier than end.");
      return;
    }
    setCalculating(true);
    setError(null);
    setResult(null);
    try {
      const response = await api.calculatePrediction({
        symbol,
        startTime: start.toISOString(),
        endTime: end.toISOString()
      });
      setResult(response.result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to calculate prediction.");
    } finally {
      setCalculating(false);
    }
  };

  return (
    <section className="panel prediction-panel">
      <div className="panel-heading">
        <div className="section-icon purple"><BrainCircuit size={18} /></div>
        <div><h2>Prediction</h2><p>Calculate the cumulative difference between hourly midpoint prices and the final midpoint.</p></div>
      </div>
      {!hasActiveDataset ? <p className="empty-copy">Load or collect a dataset before running prediction analysis.</p> :
        loadingOptions ? <div className="prediction-loading"><LoaderCircle className="spin" size={17} /> Loading symbols and available time ranges…</div> :
        // options && options.timeframe !== "1hour" ? <div className="error-message">Prediction requires a dataset collected with the 1 hour timeframe. The active dataset uses {options.timeframe}.</div> :
        options && options.symbols.length === 0 ? <p className="empty-copy">The active dataset does not contain any symbols with candle data.</p> :
        <>
          <div className="prediction-controls">
            <label className="field prediction-symbol-field"><span>Symbol</span>
              <input list="prediction-symbol-options" value={symbol} onChange={(event) => chooseSymbol(event.target.value)} placeholder="Type to search symbols" disabled={disabled || !options} />
              <datalist id="prediction-symbol-options">{options?.symbols.map((item) => <option value={item.symbol} key={item.symbol} />)}</datalist>
            </label>
            <label className="field"><span>Start date &amp; time (UTC)</span>
              <input type="datetime-local" value={startTime} min={selected ? toUtcDateTime(selected.startTime) : undefined} max={selected ? toUtcDateTime(selected.endTime) : undefined} onChange={(event) => setStartTime(event.target.value)} disabled={disabled || !selected} />
            </label>
            <label className="field"><span>End date &amp; time (UTC)</span>
              <input type="datetime-local" value={endTime} min={selected ? toUtcDateTime(selected.startTime) : undefined} max={selected ? toUtcDateTime(selected.endTime) : undefined} onChange={(event) => setEndTime(event.target.value)} disabled={disabled || !selected} />
            </label>
            <button className="button button-dark prediction-calculate" onClick={() => void calculate()} disabled={disabled || calculating || !selected || !startTime || !endTime}>
              {calculating ? <LoaderCircle className="spin" size={17} /> : <Calculator size={17} />}
              {calculating ? "Calculating…" : "Calculate"}
            </button>
          </div>
          {selected && <p className="helper-text prediction-range"><Clock3 size={13} /> Available for this symbol: {formatDate(selected.startTime)} — {formatDate(selected.endTime)} (UTC)</p>}
          <p className="prediction-formula">For each hourly candle: midpoint = (high + low) / 2. Result = Σ(midpoint − final midpoint), using candles whose timestamps fall inside the selected range.</p>
          {error && <div className="error-message">{error}</div>}
          {result && <div className="prediction-result">
            <div><span>Prediction result</span><strong>{formatValue(result.sumDifference)}</strong></div>
            <div><span>Symbol</span><strong>{result.symbol}</strong></div>
            <div><span>Hourly candles</span><strong>{result.candleCount}</strong></div>
            <div><span>Final midpoint</span><strong>{formatValue(result.lastAveragePrice)}</strong></div>
            <p>{formatDate(result.startTime)} — {formatDate(result.endTime)}</p>
          </div>}
        </>
      }
    </section>
  );
}
