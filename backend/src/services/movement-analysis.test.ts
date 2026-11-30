import assert from "node:assert/strict";
import test from "node:test";
import {analyzeDatasetMovements,calculateMovementHistory,calculateSymbolMovements} from "./movement-analysis.js";
import type {KLine,KLineDataset} from "../types.js";
const candles=(highs:number[],start=1_000):KLine[]=>highs.map((high,index)=>({
  timestamp:start+index*60_000,open:high,high,low:high,close:high,volume:10,turnover:0
}));
test("counts the three directional legs in the example",()=>assert.equal(calculateSymbolMovements([100,103,120,112,108,106,119],10),3));
test("counts a steady rise as one movement",()=>assert.equal(calculateSymbolMovements([100,103,106,109],2),1));
test("counts a downward leg followed by an upward reversal",()=>assert.equal(calculateSymbolMovements([100,90,80,90],10),2));
test("does not count a move that fails to reach the threshold",()=>assert.equal(calculateSymbolMovements([100,103,108],10),0));
test("returns zero when fewer than two valid highs are available",()=>{assert.equal(calculateSymbolMovements([100],5),0);assert.equal(calculateSymbolMovements([],5),0);});
test("rejects a non-positive threshold",()=>assert.throws(()=>calculateSymbolMovements([100,110],0),/positive number/));
test("records pivot time separately from reversal confirmation time",()=>{
  const [m]=calculateMovementHistory(candles([100,103,120,112,108],10_000),10);
  assert.equal(m.direction,"up");assert.equal(m.status,"completed");assert.equal(m.startedAt,10_000);
  assert.equal(m.endedAt,130_000);assert.equal(m.confirmedAt,250_000);assert.equal(m.startPrice,100);
  assert.equal(m.endPrice,120);assert.equal(m.minLow,100);assert.equal(m.maxHigh,120);assert.equal(m.changePercent,20);assert.equal(m.durationMs,120_000);
});
test("records downward movements and leaves the latest leg ongoing",()=>{
  const h=calculateMovementHistory(candles([100,90,80,90],5_000),10);
  assert.equal(h.length,2);assert.equal(h[0].direction,"down");assert.equal(h[0].status,"completed");
  assert.equal(h[0].startedAt,5_000);assert.equal(h[0].endedAt,125_000);assert.equal(h[0].confirmedAt,185_000);
  assert.equal(h[0].changePercent,-20);assert.equal(h[0].minLow,80);assert.equal(h[0].maxHigh,100);assert.equal(h[1].minLow,80);assert.equal(h[1].maxHigh,90);assert.equal(h[1].direction,"up");assert.equal(h[1].status,"ongoing");
  assert.equal(h[1].startedAt,125_000);assert.equal(h[1].endedAt,null);assert.equal(h[1].confirmedAt,null);
  assert.equal(h[1].endPrice,null);assert.equal(h[1].durationMs,null);
});
test("keeps a threshold-qualified final movement ongoing",()=>{
  const [m]=calculateMovementHistory(candles([100,115,120],2_000),10);
  assert.equal(m.status,"ongoing");assert.equal(m.startedAt,2_000);assert.equal(m.endPrice,null);
});
test("calculates average volume, result, and movement history",()=>{
  const dataset:KLineDataset={schemaVersion:3,exchange:"kucoin",marketType:"futures",jobId:"test-job",
    timeframe:"1hour",startTime:"2026-01-01T00:00:00.000Z",endTime:"2026-01-01T02:00:00.000Z",
    createdAt:"2026-01-01T02:00:00.000Z",symbols:{"BTCUSDTM":{multiplier:0.001,klines:[
      {timestamp:120_000,open:108,high:110,low:107,close:109,volume:30,turnover:0},
      {timestamp:60_000,open:99,high:100,low:98,close:99,volume:10,turnover:0}
    ]}}};
  const [row]=analyzeDatasetMovements(dataset,5);
  assert.equal(row.averageVolume,20);assert.equal(row.lastPrice,110);assert.equal(row.result,110*0.001*20);
  assert.equal(row.movements,row.movementHistory.length);
});

test("captures candle lows and highs across a movement without including later confirmation candles", () => {
  const data = candles([100, 110, 120, 115, 108], 20_000).map((candle, index) => ({
    ...candle,
    low: [96, 105, 114, 110, 102][index],
    high: [100, 110, 120, 115, 108][index]
  }));
  const [movement] = calculateMovementHistory(data, 10);
  assert.equal(movement.minLow, 96);
  assert.equal(movement.maxHigh, 120);
});

test("uses all available candles for the range of an ongoing movement", () => {
  const data = candles([100, 115, 120, 118], 30_000).map((candle, index) => ({
    ...candle, low: [97, 109, 116, 105][index]
  }));
  const [movement] = calculateMovementHistory(data, 10);
  assert.equal(movement.status, "ongoing");
  assert.equal(movement.minLow, 97);
  assert.equal(movement.maxHigh, 120);
});
