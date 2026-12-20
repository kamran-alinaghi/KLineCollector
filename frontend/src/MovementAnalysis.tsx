import { Fragment, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, BarChart3, ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import { api } from "./api";
import type { Movement, MovementAnalysisRow } from "./types";

type ColumnKey = "symbol" | "movements" | "lastPrice" | "multiplier" | "averageVolume" | "result" | "prediction" | "fullThresholdHit" | "halfThresholdHit";
type SortDirection = "asc" | "desc";
type Filters = Record<ColumnKey, string>;

const EMPTY_FILTERS: Filters = {
  symbol: "", movements: "", lastPrice: "", multiplier: "", averageVolume: "", result: "", prediction: "", fullThresholdHit: "", halfThresholdHit: ""
};
const formatValue = (value: number | null) => value === null
  ? "—"
  : new Intl.NumberFormat(undefined, { maximumFractionDigits: 12 }).format(value);
const formatCount = (value: number) => new Intl.NumberFormat().format(value);
const formatDateTime=(timestamp:number)=>new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"UTC",timeZoneName:"short"}).format(new Date(timestamp));
const formatDuration=(ms:number|null)=>{
  if(ms===null)return "In progress";
  const total=Math.floor(ms/60_000),days=Math.floor(total/1440),hours=Math.floor((total%1440)/60),minutes=total%60;
  return [days?`${days}d`:"",hours?`${hours}h`:"",`${minutes}m`].filter(Boolean).join(" ");
};
function MovementDetails({movement,index}:{movement:Movement;index:number}){
 return <article className={`movement-history-card ${movement.direction} ${movement.status}`}>
  <div className="movement-history-topline"><strong>Movement {index+1}</strong>
   <span className={`movement-direction-pill ${movement.direction}`}>{movement.direction==="up"?<ArrowUp size={13}/>:<ArrowDown size={13}/>} {movement.direction==="up"?"Upward":"Downward"}</span>
   <span className={`movement-status-pill ${movement.status}`}>{movement.status==="completed"?"Completed":"Ongoing"}</span>
  </div>
  <div className="movement-history-metrics">
   <div><span>Start</span><strong>{formatValue(movement.startPrice)}</strong><small>{formatDateTime(movement.startedAt)}</small></div>
   <div><span>End</span><strong>{movement.endPrice===null?"—":formatValue(movement.endPrice)}</strong><small>{movement.endedAt===null?"Not confirmed yet":formatDateTime(movement.endedAt)}</small></div>
   <div><span>Minimum low</span><strong>{formatValue(movement.minLow)}</strong><small>Lowest candle low</small></div>
   <div><span>Maximum high</span><strong>{formatValue(movement.maxHigh)}</strong><small>Highest candle high</small></div>
   <div><span>Change</span><strong>{movement.changePercent===null?"—":`${movement.changePercent>0?"+":""}${formatValue(movement.changePercent)}%`}</strong><small>Duration: {formatDuration(movement.durationMs)}</small></div>
  </div>
  {movement.confirmedAt!==null&&<p className="movement-confirmation">Reversal confirmed: {formatDateTime(movement.confirmedAt)}</p>}
 </article>;
}
const columns: { key: ColumnKey; label: string; numeric: boolean; placeholder: string }[] = [
  { key: "symbol", label: "Symbol", numeric: false, placeholder: "Contains…" },
  { key: "movements", label: "Number of movements", numeric: true, placeholder: "e.g. >= 5" },
  { key: "lastPrice", label: "Last price", numeric: true, placeholder: "e.g. > 100" },
  { key: "multiplier", label: "Multiplier", numeric: true, placeholder: "e.g. = 0.001" },
  { key: "averageVolume", label: "Average volume", numeric: true, placeholder: "e.g. >= 1000" },
  { key: "result", label: "Result", numeric: true, placeholder: "e.g. > 10000" },
  { key: "prediction", label: "Prediction", numeric: true, placeholder: "e.g. > 0.01" },
  { key: "fullThresholdHit", label: "Full threshold hit", numeric: false, placeholder: "Yes or No" },
  { key: "halfThresholdHit", label: "Half threshold hit", numeric: false, placeholder: "Yes or No" }
];

interface Props { hasActiveDataset: boolean; disabled: boolean; datasetStartTime?: string; datasetEndTime?: string; }
const toUtcInput = (value?: string) => value ? new Date(value).toISOString().slice(0, 16) : "";

function matchesNumericFilter(value: number | null, expression: string): boolean {
  if (!expression.trim()) return true;
  if (value === null) return false;
  const match = expression.trim().match(/^(>=|<=|>|<|=)?\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i);
  if (!match) return false;
  const operator = match[1] ?? "=";
  const target = Number(match[2]);
  if (!Number.isFinite(target)) return false;
  switch (operator) {
    case ">": return value > target;
    case ">=": return value >= target;
    case "<": return value < target;
    case "<=": return value <= target;
    default: return value === target;
  }
}

export default function MovementAnalysis({ hasActiveDataset, disabled, datasetStartTime, datasetEndTime }: Props) {
  const [threshold, setThreshold] = useState("10");
  const [startTime, setStartTime] = useState(() => toUtcInput(datasetStartTime));
  const [endTime, setEndTime] = useState(() => toUtcInput(datasetEndTime));
  useEffect(() => { setStartTime(toUtcInput(datasetStartTime)); setEndTime(toUtcInput(datasetEndTime)); setResults(null); }, [datasetStartTime, datasetEndTime]);
  const [results, setResults] = useState<MovementAnalysisRow[] | null>(null);
  const [appliedThreshold, setAppliedThreshold] = useState<number | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [sortKey, setSortKey] = useState<ColumnKey>("movements");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [calculating, setCalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedSymbols,setExpandedSymbols]=useState<Set<string>>(()=>new Set());

  const visibleResults = useMemo(() => {
    if (!results) return [];
    return results.filter((row) => {
      if (!row.symbol.toLowerCase().includes(filters.symbol.trim().toLowerCase())) return false;
      return columns.filter((column) => column.numeric).every((column) =>
        matchesNumericFilter(row[column.key] as number | null, filters[column.key])
      ) && columns.filter((column) => column.key === "fullThresholdHit" || column.key === "halfThresholdHit").every((column) => {
        const filter = filters[column.key].trim().toLowerCase();
        return !filter || (filter === "yes" ? row[column.key] : filter === "no" ? !row[column.key] : false);
      });
    }).sort((a, b) => {
      const left = a[sortKey];
      const right = b[sortKey];
      let comparison = 0;
      if (left === null) comparison = right === null ? 0 : -1;
      else if (right === null) comparison = 1;
      else if (typeof left === "string" && typeof right === "string") comparison = left.localeCompare(right);
      else comparison = Number(left) - Number(right);
      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [filters, results, sortDirection, sortKey]);

  const calculate = async () => {
    const value = Number(threshold);
    if (!threshold.trim() || !Number.isFinite(value) || value <= 0) {
      setError("Enter a threshold greater than 0%.");
      return;
    }
    if (!startTime || !endTime) { setError("Choose both start and end date/time values."); return; }
    const start = new Date(`${startTime}:00Z`), end = new Date(`${endTime}:00Z`);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) { setError("Choose a valid range with start time earlier than end time."); return; }
    setCalculating(true);
    setError(null);
    try {
      const response = await api.calculateMovements({ thresholdPercent: value, startTime: start.toISOString(), endTime: end.toISOString() });
      setResults(response.results);
      setAppliedThreshold(response.thresholdPercent);
      setFilters(EMPTY_FILTERS);
      setSortKey("movements");
      setSortDirection("desc");
      setExpandedSymbols(new Set());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to calculate movements.");
    } finally {
      setCalculating(false);
    }
  };

  const changeSort = (key: ColumnKey) => {
    if (sortKey === key) setSortDirection((current) => current === "asc" ? "desc" : "asc");
    else {
      setSortKey(key);
      setSortDirection(key === "symbol" ? "asc" : "desc");
    }
  };

  return (
    <section className="panel movement-panel">
      <div className="panel-heading">
        <div className="section-icon purple"><BarChart3 size={18} /></div>
        <div><h2>Price movement analysis</h2><p>Analyze directional movements, average volume, and the calculated contract result.</p></div>
      </div>
      <div className="movement-controls">
        <label className="field movement-threshold">
          <span>Reversal threshold (%)</span>
          <input type="number" min="0.000001" step="any" value={threshold} onChange={(event) => setThreshold(event.target.value)} disabled={calculating || disabled} />
        </label>
        <label className="field movement-date-field"><span>Start date &amp; time (UTC)</span><input type="datetime-local" value={startTime} min={toUtcInput(datasetStartTime)} max={toUtcInput(datasetEndTime)} onChange={(event) => setStartTime(event.target.value)} disabled={calculating || disabled || !hasActiveDataset} /></label>
        <label className="field movement-date-field"><span>End date &amp; time (UTC)</span><input type="datetime-local" value={endTime} min={toUtcInput(datasetStartTime)} max={toUtcInput(datasetEndTime)} onChange={(event) => setEndTime(event.target.value)} disabled={calculating || disabled || !hasActiveDataset} /></label>
        <button className="button button-dark movement-calculate" onClick={() => void calculate()} disabled={!hasActiveDataset || disabled || calculating}>
          {calculating ? <LoaderCircle className="spin" size={16} /> : <BarChart3 size={16} />}
          {calculating ? "Calculating…" : "Calculate movements"}
        </button>
      </div>
      <p className="helper-text movement-explanation">A movement is counted when price advances at least the threshold from a local low or reverses at least the threshold from a local high. Each movement records its start, final extreme, and later reversal confirmation. Times are displayed in UTC. Average volume and movement history use only candles inside the selected range. Prediction applies the midpoint-price formula to that same range. The full and half threshold columns check subsequent candles after the selected end time, using the prediction direction and the last in-range candle's high/low as the reference. A target counts only when price moves strictly beyond it. Hover over Yes for the first hit time and price. Result = last price × multiplier × average volume.</p>
      {!hasActiveDataset && <p className="empty-copy movement-empty">Collect or load a dataset before running analysis.</p>}
      {error && <div className="error-message">{error}</div>}
      {results && <>
        <div className="movement-results-meta">
          <strong>{formatCount(results.length)} symbols analyzed</strong>
          <span>Threshold: {appliedThreshold}%</span>
          <button className="movement-clear-filters" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</button>
        </div>
        <div className="movement-table-wrap">
          <table className="movement-table">
            <thead>
              <tr>{columns.map((column) => (
                <th key={column.key} className={column.numeric ? "numeric" : undefined}>
                  <button className="movement-sort" onClick={() => changeSort(column.key)}>
                    {column.label}
                    {sortKey === column.key && (sortDirection === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
                  </button>
                  <input
                    className={`movement-column-filter ${column.numeric ? "numeric" : ""}`}
                    aria-label={`Filter ${column.label}`}
                    placeholder={column.placeholder}
                    value={filters[column.key]}
                    onChange={(event) => setFilters((current) => ({ ...current, [column.key]: event.target.value }))}
                  />
                </th>
              ))}</tr>
            </thead>
            <tbody>
              {visibleResults.map((row) => {
                const expanded=expandedSymbols.has(row.symbol);
                return <Fragment key={row.symbol}>
                  <tr><td className="movement-symbol">
                    <button className="movement-expand" aria-expanded={expanded}
                      aria-label={`${expanded?"Hide":"Show"} movement history for ${row.symbol}`}
                      onClick={()=>setExpandedSymbols(current=>{const next=new Set(current);if(next.has(row.symbol))next.delete(row.symbol);else next.add(row.symbol);return next;})}>
                      {expanded?<ChevronUp size={14}/>:<ChevronDown size={14}/>} {row.symbol}
                    </button>
                  </td>
                  <td className="numeric">{formatCount(row.movements)}</td><td className="numeric">{formatValue(row.lastPrice)}</td>
                  <td className="numeric">{formatValue(row.multiplier)}</td><td className="numeric">{formatValue(row.averageVolume)}</td>
                  <td className="numeric">{formatValue(row.result)}</td><td className="numeric">{formatValue(row.prediction)}</td>
                  <td className="numeric" title={row.fullThresholdHit && row.fullThresholdHitAt !== null && row.fullThresholdHitPrice !== null ? `First hit: ${formatDateTime(row.fullThresholdHitAt)} · Price: ${formatValue(row.fullThresholdHitPrice)}` : undefined}>{row.fullThresholdHit ? "Yes" : "No"}</td>
                  <td className="numeric" title={row.halfThresholdHit && row.halfThresholdHitAt !== null && row.halfThresholdHitPrice !== null ? `First hit: ${formatDateTime(row.halfThresholdHitAt)} · Price: ${formatValue(row.halfThresholdHitPrice)}` : undefined}>{row.halfThresholdHit ? "Yes" : "No"}</td></tr>
                  {expanded&&<tr className="movement-history-row"><td colSpan={9}><div className="movement-history">
                    <div className="movement-history-heading"><strong>{row.symbol} movement history</strong>
                      <span>{row.movementHistory.length} movements · {appliedThreshold}% reversal threshold</span></div>
                    {row.movementHistory.length
                      ?<div className="movement-history-list">{row.movementHistory.map((movement,index)=><MovementDetails key={movement.id} movement={movement} index={index}/>)}</div>
                      :<p className="movement-history-empty">No movement has reached the selected threshold yet.</p>}
                  </div></td></tr>}
                </Fragment>;
              })}
              {visibleResults.length === 0 && <tr><td colSpan={9} className="movement-no-results">No rows match the current filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="helper-text">Numeric filters support exact values and comparisons: =, &gt;, &gt;=, &lt;, &lt;= (for example, &gt;= 1000).</p>
      </>}
    </section>
  );
}
