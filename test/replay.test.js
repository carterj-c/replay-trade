import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { parseTrades } from '../scripts/pull.js';
import { average, session, TICKERS } from '../src/market.js';
import { Paper, setJournalNote, tradeCsv } from '../src/paper.js';
import { Replay } from '../src/replay.js';

const settings = { capital: 5000, commission: 1, slippage: 0.5 };
const date = '2026-11-02';
const [open] = session(date);
const minute = 60_000;

test('ET session windows follow DST and the November early close', () => {
  assert.equal(new Date(session('2026-10-30')[0]).toISOString(), '2026-10-30T13:30:00.000Z');
  assert.equal(new Date(open).toISOString(), '2026-11-02T14:30:00.000Z');
  assert.equal(new Date(session('2026-11-27')[1]).toISOString(), '2026-11-27T18:00:00.000Z');
});

test('MASSIVE CSV preserves SIP order, filters symbols and handles quoted trade conditions', async () => {
  const ns = (ms) => BigInt(open + ms) * 1_000_000n;
  const input = [
    'ticker,conditions,correction,price,sequence_number,sip_timestamp,size',
    'EL,,0,32,3,' + (ns(5) + 8n) + ',100',
    'EL,"14,37",0,1,1,' + ns(2) + ',10',
    'EL,0,0,31,2,' + (ns(5) + 4n) + ',50',
    'EL,0,12,80,4,' + ns(10) + ',50',
    'EL,0,0,80,6,' + ns(-8) + ',50',
    'TSLA,0,0,100,7,' + ns(11) + ',10',
  ].join('\r\n');
  const parsed = await parseTrades(Readable.from([input.slice(0, 90), input.slice(90)]), date);
  assert.deepEqual(parsed.ticks, [[2, 2, 1, 10, 0], [5, 2, 31, 50, 1], [5, 2, 32, 100, 1]]);
  assert.deepEqual(parsed.bars[2], [{ time: open / 1000, volume: 160, open: 31, high: 32, low: 31, close: 32 }]);
});

test('paper fills charge each side at the execution price and pair protective exits', () => {
  const paper = new Paper(settings);
  paper.place({ ticker: 'EL', side: 'buy', type: 'stop', price: 101, shares: 10, bracket: { stop: 98, target: 112 } });
  paper.trade('EL', open, 100);
  assert.equal(paper.fills.length, 0);
  paper.trade('EL', open + 1, 103);
  assert.equal(paper.positions.EL.shares, 10);
  assert.equal(paper.orders.length, 2);
  assert.equal(paper.fills[0].costs, 6.15);
  paper.trade('EL', open + 2, 113);
  assert.equal(paper.positions.EL, undefined);
  assert.equal(paper.orders.length, 0);
  assert.ok(Math.abs(paper.equity() - 5087.2) < 1e-9);
});

test('journal CSV includes fill and note timestamps, preserves multiline text, and skips rejected orders', () => {
  const paper = new Paper(settings);
  paper.place({ ticker: 'EL', side: 'buy', type: 'market', shares: 10 });
  paper.trade('EL', open + 5, 20);
  const fill = paper.fills[0];
  const noteTime = open + minute;
  setJournalNote(fill, 'First note', noteTime);
  setJournalNote(fill, 'Above range, with "volume"\nWatch EMA', noteTime + minute);
  assert.equal(fill.noteTime, noteTime);
  const csv = tradeCsv([{ ...fill, ticker: 'PTEN', status: 'Buying power exceeded' }, fill]);
  assert.match(csv, /"2026-11-02 09:30:00","2026-11-02T14:30:00.005Z","EL","buy","market","10","20","2.0000"/);
  assert.match(csv, /"Above range, with ""volume""\nWatch EMA","2026-11-02 09:31:00","2026-11-02T14:31:00.000Z"/);
  assert.doesNotMatch(csv, /PTEN/);
  setJournalNote(fill, '', noteTime + minute);
  assert.equal(fill.noteTime, undefined);
  setJournalNote(fill, '=1+2', noteTime + minute);
  assert.match(tradeCsv([fill]), /"'=1\+2","2026-11-02 09:32:00"/);
});

test('short trend stop only ratchets down and limits preserve their price', () => {
  const paper = new Paper(settings);
  paper.place({ ticker: 'D', side: 'sell', type: 'limit', price: 50, shares: 10 });
  paper.trade('D', open, 49);
  assert.equal(paper.fills.length, 0);
  paper.trade('D', open + 1, 51);
  assert.equal(paper.positions.D.shares, -10);
  paper.protect('D', { stop: 55, trail: { kind: 'EMA', period: 2, interval: 30 } });
  const bars = [{ time: 1, close: 52 }, { time: 2, close: 51 }];
  paper.trail('D', 15, bars);
  assert.equal(paper.orders[0].price, 55);
  paper.trail('D', 30, bars);
  assert.equal(paper.orders[0].price, 51.5);
  paper.trail('D', 30, [...bars, { time: 3, close: 58 }]);
  assert.equal(paper.orders[0].price, 51.5);
  paper.trade('D', open + 2, 52);
  assert.equal(paper.positions.D, undefined);
});

test('partial candles and tick fills never use a future print', () => {
  const sessions = [{ date, bars: TICKERS.map(() => []) }];
  const replay = new Replay(sessions, 0, settings);
  replay.ticks = [[100, 0, 10, 10, 1], [16 * minute, 0, 12, 20, 1]];
  replay.paper.place({ ticker: 'PTEN', side: 'buy', type: 'limit', price: 11, shares: 100 });
  replay.advance(0 + open + 100);
  assert.equal(replay.paper.fills.length, 0);
  replay.advance(open + minute);
  assert.equal(replay.bars('PTEN', 15)[0].high, 10);
  assert.equal(replay.bars('PTEN', 15, false).length, 0);
  replay.advance(open + 15 * minute);
  assert.equal(replay.bars('PTEN', 15, false).length, 1);
  replay.advance(open + 17 * minute);
  assert.equal(replay.bars('PTEN', 15).length, 2);
  assert.equal(replay.bars('PTEN', 30)[0].volume, 30);
  assert.deepEqual(average(replay.bars('PTEN', 15), 'EMA', 2), [{ time: open / 1000 + 900, value: 11 }]);
});
