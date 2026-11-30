import type { KLine, KLineDataset, Movement } from "../types.js";

export interface MovementAnalysisRow {
  symbol: string; movements: number; lastPrice: number | null; multiplier: number;
  averageVolume: number; result: number | null; movementHistory: Movement[];
}

/** Builds directional legs using candle highs; pivot and reversal-confirmation candles are recorded separately. */
export function calculateMovementHistory(klines: KLine[], thresholdPercent: number): Movement[] {
  if (!Number.isFinite(thresholdPercent) || thresholdPercent <= 0) throw new Error("Threshold percentage must be a positive number.");
  const threshold=thresholdPercent/100;
  const candles=[...klines].filter(k=>Number.isFinite(k.high)&&k.high>0&&Number.isFinite(k.timestamp)).sort((a,b)=>a.timestamp-b.timestamp);
  if(candles.length<2)return [];
  type Direction="up"|"down";
  let direction:Direction|null=null, initialLow=candles[0], initialHigh=candles[0], activeStart=candles[0], extreme=candles[0];
  const history:Movement[]=[];
  const record=(way:Direction,start:KLine,end:KLine|null,confirmed:KLine|null):Movement=>({
    id:`${way}-${start.timestamp}-${end?.timestamp??"ongoing"}`,direction:way,status:end?"completed":"ongoing",
    startedAt:start.timestamp,endedAt:end?.timestamp??null,confirmedAt:confirmed?.timestamp??null,
    startPrice:start.high,endPrice:end?.high??null,
    changePercent:end?((end.high-start.high)/start.high)*100:null,
    durationMs:end?Math.max(0,end.timestamp-start.timestamp):null
  });
  for(let i=1;i<candles.length;i++){
    const candle=candles[i],price=candle.high;
    if(direction===null){
      if(price<initialLow.high)initialLow=candle;
      if(price>initialHigh.high)initialHigh=candle;
      if(price>=initialLow.high*(1+threshold)){direction="up";activeStart=initialLow;extreme=candle;}
      else if(price<=initialHigh.high*(1-threshold)){direction="down";activeStart=initialHigh;extreme=candle;}
      continue;
    }
    if(direction==="up"){
      if(price>extreme.high)extreme=candle;
      else if(price<=extreme.high*(1-threshold)){history.push(record("up",activeStart,extreme,candle));direction="down";activeStart=extreme;extreme=candle;}
    }else if(price<extreme.high)extreme=candle;
    else if(price>=extreme.high*(1+threshold)){history.push(record("down",activeStart,extreme,candle));direction="up";activeStart=extreme;extreme=candle;}
  }
  if(direction!==null)history.push(record(direction,activeStart,null,null));
  return history;
}

/** Backward-compatible count helper for high-price-only callers. */
export function calculateSymbolMovements(highs:number[],thresholdPercent:number):number{
  const klines=highs.map((high,timestamp)=>({timestamp,open:high,high,low:high,close:high,volume:0,turnover:null}));
  return calculateMovementHistory(klines,thresholdPercent).length;
}

export function analyzeDatasetMovements(dataset:KLineDataset,thresholdPercent:number):MovementAnalysisRow[]{
  if(!Number.isFinite(thresholdPercent)||thresholdPercent<=0)throw new Error("Threshold percentage must be a positive number.");
  return Object.entries(dataset.symbols).map(([symbol,data])=>{
    const sorted=[...data.klines].sort((a,b)=>a.timestamp-b.timestamp);
    const movementHistory=calculateMovementHistory(sorted,thresholdPercent);
    const volumes=sorted.map(k=>k.volume).filter(Number.isFinite);
    const averageVolume=volumes.length?volumes.reduce((sum,v)=>sum+v,0)/volumes.length:0;
    const lastPrice=sorted.length?sorted[sorted.length-1].high:null;
    return {symbol,movements:movementHistory.length,lastPrice,multiplier:data.multiplier,averageVolume,
      result:lastPrice===null?null:lastPrice*data.multiplier*averageVolume,movementHistory};
  }).sort((a,b)=>b.movements-a.movements||a.symbol.localeCompare(b.symbol));
}
