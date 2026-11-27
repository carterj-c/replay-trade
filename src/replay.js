import { addTrade, bucket, INTERVALS, rollup, session, TICKERS } from './market.js';
import { Paper } from './paper.js';

export class Replay {
  constructor(sessions, index, settings) {
    this.sessions = sessions;
    this.index = index;
    this.paper = new Paper(settings);
    this.setSession();
    this.series = TICKERS.map((_, symbol) => new Map(INTERVALS.map((interval) => [
      interval,
      {
        bars: sessions.slice(0, index).flatMap(({ date, bars }) =>
          rollup(bars[symbol], session(date)[0], interval)),
        current: null,
      },
    ])));
  }

  setSession() {
    this.date = this.sessions[this.index].date;
    [this.open, this.close] = session(this.date);
    this.time = this.open;
    this.nextBoundary = this.open + 15 * 60_000;
    this.ticks = null;
    this.cursor = 0;
  }

  async load() {
    if (this.ticks) return;
    const response = await fetch('/api/ticks/' + this.date);
    if (!response.ok) throw new Error('Unable to read trade prints for ' + this.date + '.');
    this.ticks = await response.json();
  }

  closeBars(time, atSessionClose) {
    for (const [symbol, frames] of this.series.entries()) {
      for (const [interval, state] of frames) {
        const bar = state.current;
        if (bar && (atSessionClose || bar.time * 1000 + interval * 60_000 <= time)) {
          if (bar.close !== undefined) {
            state.bars.push(bar);
            this.paper.trail(TICKERS[symbol], interval, state.bars);
          }
          state.current = null;
        }
      }
    }
  }

  advance(target) {
    if (!this.ticks) throw new Error('Load the session before advancing.');
    target = Math.min(this.close, Math.max(this.time, target));
    while (this.cursor < this.ticks.length) {
      const [elapsed, symbol, price, volume, setsPrice] = this.ticks[this.cursor];
      const time = this.open + elapsed;
      if (time >= target) break;
      if (time >= this.nextBoundary) {
        this.closeBars(time, false);
        this.nextBoundary = bucket(time, this.open, 15) + 15 * 60_000;
      }
      for (const [interval, state] of this.series[symbol]) {
        state.current = addTrade(state.current, bucket(time, this.open, interval), price, volume, setsPrice);
      }
      if (setsPrice) this.paper.trade(TICKERS[symbol], time, price);
      this.cursor++;
    }
    this.closeBars(target, target === this.close);
    this.nextBoundary = bucket(target, this.open, 15) + 15 * 60_000;
    this.time = target;
  }

  nextSession() {
    if (this.index + 1 >= this.sessions.length) return false;
    this.index++;
    this.setSession();
    return true;
  }

  bars(symbol, interval, includeCurrent = true) {
    const { bars, current } = this.series[TICKERS.indexOf(symbol)].get(interval);
    return includeCurrent && current?.close !== undefined ? [...bars, current] : bars;
  }
}
