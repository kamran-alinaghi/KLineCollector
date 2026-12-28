import { useState } from "react";
import { Activity, ArrowDown, ArrowUp, Play, Wallet } from "lucide-react";
import { api, type SimulationResult, type SimulationSettings } from "./api";

const DEFAULTS: SimulationSettings = {
  predictionCandles: 96,
  movementThresholdPercent: 1,
  expectedProfitPercent: 1,
  averageVolumeMinimum: 2000,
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

const money = (value: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(value);
const number = (value: number, digits = 4) => new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(value);
const dateTime = (value: string | null) => value
  ? new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(new Date(value))
  : "—";
const candlesToHours = (candles: number) => (candles * 5 / 60);

export default function TradingSimulation() {
  const [settings, setSettings] = useState<SimulationSettings>(DEFAULTS);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = <K extends keyof SimulationSettings>(key: K, value: SimulationSettings[K]) => {
    setSettings(current => ({ ...current, [key]: value }));
  };

  const run = async () => {
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const response = await api.runSimulation(settings);
      setResult(response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to run simulation.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="simulation-page">
      <section className="page-heading">
        <div>
          <div className="eyebrow"><Activity size={14} /> HISTORICAL STRATEGY TESTING</div>
          <h1>Trading simulation</h1>
          <p>Evaluate how the initial $100 balance would have performed using only five-minute candles stored in DuckDB.</p>
        </div>
        <div className="phase-chip"><span /> Phase 3 · Backtesting</div>
      </section>

      <section className="panel simulation-settings-panel">
        <div className="panel-heading">
          <div className="section-icon purple"><Wallet size={18} /></div>
          <div><h2>Simulation settings</h2><p>Choose a date range from the historical five-minute candles stored in DuckDB.</p></div>
        </div>
        <div className="simulation-settings-grid">
          <label className="field"><span>Simulation start date (UTC)</span>
            <input type="date" value={settings.startTime} max={settings.endTime} onChange={e => update("startTime", e.target.value)}/>
          </label>
          <label className="field"><span>Simulation end date (UTC)</span>
            <input type="date" value={settings.endTime} min={settings.startTime} max={new Date().toISOString().slice(0, 10)} onChange={e => update("endTime", e.target.value)}/>
          </label>
          <label className="field"><span>Prediction window (5-minute candles)</span>
            <input type="number" min="1" step="1" value={settings.predictionCandles} onChange={e => update("predictionCandles", Number(e.target.value))}/>
            <small>{number(candlesToHours(settings.predictionCandles), 2)} hours · uses all available candles in this duration</small>
          </label>
          <label className="field"><span>Overdue period (5-minute candles)</span>
            <input type="number" min="1" step="1" value={settings.overdueCandles} onChange={e => update("overdueCandles", Number(e.target.value))}/>
            <small>{number(candlesToHours(settings.overdueCandles), 2)} hours after opening, based on elapsed time</small>
          </label>
          <label className="field"><span>Movement threshold (%)</span>
            <input type="number" min="0.0001" step="any" value={settings.movementThresholdPercent} onChange={e => update("movementThresholdPercent", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Expected profit (%)</span>
            <input type="number" min="0.0001" step="any" value={settings.expectedProfitPercent} onChange={e => update("expectedProfitPercent", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Minimum average volume</span>
            <input type="number" min="0" step="any" value={settings.averageVolumeMinimum} onChange={e => update("averageVolumeMinimum", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Absolute prediction threshold</span>
            <input type="number" min="0" step="any" value={settings.predictionThreshold} onChange={e => update("predictionThreshold", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Maximum absolute prediction</span>
            <input type="number" min={settings.predictionThreshold + Number.EPSILON} step="any" value={settings.predictionMaximum} onChange={e => update("predictionMaximum", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Minimum movements</span>
            <input type="number" min="0" step="1" value={settings.minimumMovements} onChange={e => update("minimumMovements", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Average volume allocation (%)</span>
            <input type="number" min="0.01" max="100" step="any" value={settings.volumeAllocationPercent} onChange={e => update("volumeAllocationPercent", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Maximum investment per symbol (USD)</span>
            <input type="number" min="0.01" step="any" value={settings.maximumInvestmentPerSymbol} onChange={e => update("maximumInvestmentPerSymbol", Number(e.target.value))}/>
          </label>
          <label className="field"><span>Starting balance (USD)</span>
            <input type="number" min="0.01" step="any" value={settings.startingBalance} onChange={e => update("startingBalance", Number(e.target.value))}/>
          </label>
        </div>
        <div className="simulation-rule-note">
          Candidate filters require a complete prediction window, average volume and movement count above their minimums, and absolute prediction strictly above its minimum and at or below its maximum. Candidates are sorted by movement count, descending. Fees and slippage are excluded.
        </div>
        <button className="button button-dark simulation-run-button" onClick={() => void run()} disabled={running}>
          {running ? <span className="spin">◌</span> : <Play size={16}/>}
          {running ? "Running historical simulation…" : "Run simulation"}
        </button>
        {error && <div className="error-message">{error}</div>}
      </section>

      {result && <>
        <section className="stats-grid simulation-results-grid">
          <div className="stat-card"><div className="stat-icon blue"><Wallet size={19}/></div><div><span className="stat-label">Final balance</span><strong>{money(result.finalBalance)}</strong><small>Starting with {money(result.startingBalance)}</small></div></div>
          <div className="stat-card"><div className="stat-icon green"><ArrowUp size={19}/></div><div><span className="stat-label">Profit / loss</span><strong className={result.profitLoss >= 0 ? "simulation-positive" : "simulation-negative"}>{money(result.profitLoss)}</strong><small>{result.returnPercent >= 0 ? "+" : ""}{number(result.returnPercent, 2)}% return</small></div></div>
          <div className="stat-card"><div className="stat-icon violet"><Activity size={19}/></div><div><span className="stat-label">Positions opened</span><strong>{number(result.openedPositions, 0)}</strong><small>{number(result.closedPositions, 0)} closed · {number(result.openPositions, 0)} still open</small></div></div>
          <div className="stat-card"><div className="stat-icon amber"><Wallet size={19}/></div><div><span className="stat-label">Candles processed</span><strong>{number(result.candlesProcessed, 0)}</strong><small>{dateTime(result.firstCandleAt)} — {dateTime(result.lastCandleAt)}</small></div></div>
        </section>

        <section className="panel simulation-trades-panel">
          <div className="panel-heading"><div className="section-icon green"><Activity size={18}/></div><div><h2>Position history</h2><p>Every opened position and its closing outcome, in chronological opening order.</p></div></div>
          <div className="simulation-table-wrap">
            <table className="simulation-table">
              <thead><tr><th>Symbol</th><th className="numeric">Opening</th><th className="numeric">Reason</th><th className="numeric">P/L</th></tr></thead>
              <tbody>
                {result.trades.map(trade => <tr key={trade.id}>
                  <td title={`Average volume: ${number(trade.averageVolume, 4)}\nMovements: ${number(trade.movements, 0)}\nPrediction: ${number(trade.prediction, 8)}`}><strong>{trade.symbol}</strong></td>
                  <td className="numeric" title={`Opened: ${dateTime(trade.openedAt)}`}>
                    <span>{number(trade.contracts, 0)} × {number(trade.multiplier, 8)} × {number(trade.openPrice, 8)}</span>
                    <span className={trade.direction === "long" ? "simulation-direction long" : "simulation-direction short"} aria-label={trade.direction}>
                      {trade.direction === "long" ? <ArrowUp size={15}/> : <ArrowDown size={15}/>}
                    </span>
                  </td>
                  <td className={trade.closeReason === "target" ? "numeric simulation-positive" : trade.closeReason === "overdue" || trade.closeReason === "liquidation" ? "numeric simulation-negative" : "numeric"}
                    title={trade.closeReason ?? "Position is still open"}>
                    {trade.closePrice === null ? "—" : number(trade.closePrice, 8)}
                  </td>
                  <td className={trade.profitLoss === null ? "numeric" : trade.profitLoss >= 0 ? "numeric simulation-positive" : "numeric simulation-negative"}
                    title={`Closed: ${dateTime(trade.closedAt)}`}>
                    {trade.profitLoss === null ? "—" : money(trade.profitLoss)}
                  </td>
                </tr>)}
                {result.trades.length === 0 && <tr><td colSpan={4} className="empty-copy">No positions met the configured filters.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </>}
    </div>
  );
}
