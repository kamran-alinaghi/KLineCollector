import { useCallback, useEffect, useState } from "react";
import { Activity, AlertCircle, CheckCircle2, Clock3, Database, HardDrive, LoaderCircle, Play, RefreshCw, Square, TrendingUp } from "lucide-react";
import { api, type CollectorStatus, type StorageStatus, type StoredSymbol } from "./api";

const count = (value: number) => new Intl.NumberFormat().format(value);
const dateTime = (value: number | string | null) => value === null
  ? "—"
  : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC", timeZoneName: "short" }).format(typeof value === "number" ? new Date(value) : new Date(value));
const dateOnly = (value: number | null) => value === null ? "—" : new Date(value).toISOString().slice(0, 10);
const EMPTY_STATUS: CollectorStatus = {
  running: false, phase: "stopped", activeSymbols: 0, currentSymbol: null,
  processedSymbols: 0, totalSymbols: 0, lastCycleStartedAt: null,
  lastCycleCompletedAt: null, lastError: null
};

export default function DataCollection() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [symbols, setSymbols] = useState<StoredSymbol[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [action, setAction] = useState<"start" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const [nextStatus, nextSymbols] = await Promise.all([api.getStorageStatus(), api.getStoredSymbols()]);
      setStatus(nextStatus);
      setSymbols(nextSymbols.symbols);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to read database status.");
    } finally {
      setLoading(false);
      if (!quiet) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(true), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const runAction = async (next: "start" | "stop") => {
    setAction(next);
    setError(null);
    try {
      if (next === "start") await api.startPersistentCollector();
      else await api.stopPersistentCollector();
      await refresh(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Unable to ${next} collection.`);
    } finally {
      setAction(null);
    }
  };

  const collector = status?.collector ?? EMPTY_STATUS;
  const storage = status?.storage;
  const running = collector.running;
  const percent = collector.totalSymbols > 0 ? Math.min(100, collector.processedSymbols / collector.totalSymbols * 100) : 0;
  const shownSymbols = symbols.filter((symbol) => showInactive || symbol.isActive);

  return <div className="data-collection-page">
    <section className="page-heading">
      <div><div className="eyebrow"><Database size={14} /> PERSISTENT MARKET DATA</div>
        <h1>Data collection</h1>
        <p>Manage the KuCoin Futures five-minute collector and inspect the DuckDB database.</p></div>
      <span className={running ? "status-pill status-running" : "status-pill status-warning"}>{running ? "Collector running" : collector.phase === "error" ? "Collector error" : "Collector stopped"}</span>
    </section>

    {error && <div className="notice notice-error" role="alert"><AlertCircle size={17}/><span>{error}</span></div>}

    <div className="stats-grid data-stats-grid">
      <div className="stat-card"><div className="stat-icon blue"><Activity size={19}/></div><div><span className="stat-label">Active contracts</span><strong>{storage ? count(collector.activeSymbols || storage.symbolCount) : "—"}</strong><small>Latest KuCoin active-symbol refresh</small></div></div>
      <div className="stat-card"><div className="stat-icon violet"><Database size={19}/></div><div><span className="stat-label">Stored symbols</span><strong>{storage ? count(storage.symbolCount) : "—"}</strong><small>Symbols recorded in DuckDB</small></div></div>
      <div className="stat-card"><div className="stat-icon amber"><TrendingUp size={19}/></div><div><span className="stat-label">Stored candles</span><strong>{storage ? count(storage.candleCount) : "—"}</strong><small>Five-minute K-Line records</small></div></div>
      <div className="stat-card"><div className="stat-icon green"><HardDrive size={19}/></div><div><span className="stat-label">Database coverage</span><strong>{storage ? dateOnly(storage.firstTimestamp) : "—"}</strong><small>First stored candle (UTC)</small></div></div>
    </div>

    <section className="panel collector-control-panel">
      <div className="panel-heading">
        <div className="section-icon purple"><Activity size={18}/></div>
        <div><h2>Collector control</h2><p>Historical backfill followed by automatic five-minute updates.</p></div>
        <button className="icon-button" onClick={() => void refresh()} disabled={refreshing || loading} aria-label="Refresh database status"><RefreshCw size={16} className={refreshing ? "spin" : ""}/></button>
      </div>
      <div className="collector-settings">
        <div><span>Exchange</span><strong>KuCoin Futures</strong></div>
        <div><span>Timeframe</span><strong>5 minutes</strong></div>
        <div><span>Historical start</span><strong>{status ? dateTime(status.collectionStartTime) : "2026-01-01 00:00 UTC"}</strong></div>
        <div><span>Latest stored candle</span><strong>{dateTime(storage?.latestTimestamp ?? null)}</strong></div>
      </div>
      <div className="collector-actions">
        <button className="button button-primary" onClick={() => void runAction("start")} disabled={loading || action !== null || running}>
          {action === "start" ? <LoaderCircle className="spin" size={16}/> : <Play size={16}/>}
          {action === "start" ? "Starting…" : "Start / Resume collection"}
        </button>
        <button className="button button-danger" onClick={() => void runAction("stop")} disabled={loading || action !== null || !running}>
          {action === "stop" ? <LoaderCircle className="spin" size={16}/> : <Square size={15}/>}
          {action === "stop" ? "Stopping…" : "Stop collection"}
        </button>
        <span className="collector-resume-note">Stopping keeps all stored candles. Start resumes each symbol from its latest saved candle.</span>
      </div>
      <div className="collector-progress">
        <div className="progress-topline"><strong>{collector.phase === "backfill" ? "Historical collection" : collector.phase === "waiting" ? "Waiting for next five-minute close" : collector.phase === "error" ? "Last cycle encountered an error" : collector.phase === "starting" ? "Starting collector" : "Not collecting"}</strong><span>{count(collector.processedSymbols)} / {count(collector.totalSymbols)} symbols processed this cycle</span></div>
        <div className="progress-track"><div className="progress-fill" style={{width:`${percent}%`}}/></div>
        <div className="collector-activity-grid">
          <div><span>Current symbol</span><strong>{collector.currentSymbol ?? "—"}</strong></div>
          <div><span>Last cycle started</span><strong>{dateTime(collector.lastCycleStartedAt)}</strong></div>
          <div><span>Last cycle completed</span><strong>{dateTime(collector.lastCycleCompletedAt)}</strong></div>
        </div>
        {collector.lastError && <div className="collector-error"><AlertCircle size={15}/><span>{collector.lastError}</span></div>}
        {!running && <p className="helper-text">The collector is idle. The database remains available and existing records are preserved.</p>}
      </div>
    </section>

    <section className="panel stored-symbols-panel">
      <div className="panel-heading"><div className="section-icon"><Database size={18}/></div>
        <div><h2>Database contents</h2><p>Per-symbol coverage and latest saved candle timestamps (UTC).</p></div>
        <button className="text-button" onClick={() => setShowInactive((value) => !value)}>{showInactive ? "Hide inactive" : "Show inactive"}</button>
      </div>
      {loading ? <div className="collector-loading"><LoaderCircle className="spin" size={18}/> Reading DuckDB…</div> : shownSymbols.length === 0
        ? <div className="empty-state"><Database size={26}/><span>No symbol records yet</span><small>Start collection to retrieve the current active contracts.</small></div>
        : <div className="stored-symbols-table-wrap"><table className="stored-symbols-table"><thead><tr><th>Symbol</th><th>Status</th><th className="numeric">Multiplier</th><th className="numeric">Candles</th><th>First / latest coverage</th><th>Latest candle (UTC)</th></tr></thead><tbody>
          {shownSymbols.map((symbol) => <tr key={symbol.symbol}>
            <td><strong>{symbol.symbol}</strong></td>
            <td><span className={symbol.isActive ? "status-pill status-ready" : "status-pill"}>{symbol.isActive ? "Active" : "Inactive"}</span></td>
            <td className="numeric">{symbol.multiplier}</td><td className="numeric">{count(symbol.candleCount)}</td>
            <td>{symbol.latestTimestamp === null ? "No candles yet" : `From ${dateOnly(storage?.firstTimestamp ?? null)}`}</td>
            <td>{dateTime(symbol.latestTimestamp)}</td>
          </tr>)}
        </tbody></table></div>}
      <p className="helper-text">Database totals refresh automatically every five seconds while this tab is open. Historical candle rows are never deleted when collection is stopped.</p>
    </section>
    <div className="collector-db-footnote"><CheckCircle2 size={15}/> Persistent DuckDB database · 5-minute candles · UTC timestamps</div>
  </div>;
}
