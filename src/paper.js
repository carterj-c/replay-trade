import { average, timestampET } from './market.js';

export function setJournalNote(fill, note, time) {
  if (!note.trim()) {
    delete fill.note;
    delete fill.noteTime;
    return;
  }
  fill.note = note;
  fill.noteTime ??= time;
}

export function tradeCsv(executions) {
  const columns = ['Fill time (ET)', 'Fill time (UTC)', 'Symbol', 'Side', 'Order type', 'Shares',
    'Fill price', 'Total costs', 'Journal note', 'Note time (ET)', 'Note time (UTC)'];
  const iso = (time) => new Date(time).toISOString();
  const quote = (value) => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  const rows = [columns];
  for (const fill of executions) {
    if (fill.status !== 'Filled') continue;
    const note = fill.note ?? '';
    const safeNote = /^\s*[=+@-]|^[\t\r\n]/.test(note) ? "'" + note : note;
    rows.push([
      timestampET(fill.time), iso(fill.time), fill.ticker, fill.side, fill.type, fill.shares,
      fill.price, fill.costs?.toFixed(4), safeNote,
      fill.noteTime == null ? '' : timestampET(fill.noteTime),
      fill.noteTime == null ? '' : iso(fill.noteTime),
    ]);
  }
  return rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

export class Paper {
  constructor({ capital, commission, slippage }) {
    this.capital = capital;
    this.cash = capital;
    this.commission = commission;
    this.slippage = slippage / 100;
    this.orders = [];
    this.positions = {};
    this.marks = {};
    this.fills = [];
    this.sequence = 0;
  }

  place(order) {
    const ticket = { ...order, id: ++this.sequence };
    this.orders.push(ticket);
    return ticket;
  }

  cancel(id) {
    this.orders = this.orders.filter((order) => order.id !== id);
  }

  equity() {
    return this.cash + Object.entries(this.positions).reduce(
      (total, [ticker, position]) => total + position.shares * this.marks[ticker], 0,
    );
  }

  trail(ticker, interval, bars) {
    const stop = this.orders.find((order) => order.ticker === ticker && order.trail?.interval === interval);
    if (!stop) return;
    const { kind, period } = stop.trail;
    const line = average(bars, kind, period).at(-1)?.value;
    if (line === undefined) return;
    stop.price = stop.side === 'sell' ? Math.max(stop.price, line) : Math.min(stop.price, line);
  }

  trade(ticker, time, price) {
    this.marks[ticker] = price;
    for (const order of this.orders.filter((order) => order.ticker === ticker)) {
      if (!this.orders.includes(order)) continue;
      const buy = order.side === 'buy';
      if (order.type === 'limit' && (buy ? price > order.price : price < order.price)) continue;
      if (order.type === 'stop' && (buy ? price < order.price : price > order.price)) continue;
      this.cancel(order.id);
      this.fill(order, time, price);
    }
  }

  fill(order, time, price) {
    const { ticker, side } = order;
    const buy = side === 'buy';
    const position = this.positions[ticker] ?? { shares: 0, basis: 0 };
    if (order.protective && (!position.shares || (position.shares > 0) === buy)) return;
    const shares = order.protective ? Math.min(order.shares, Math.abs(position.shares)) : order.shares;
    const signed = buy ? shares : -shares;
    const next = position.shares + signed;
    const notional = shares * price;
    const costs = this.commission + notional * this.slippage;
    const exposure = Object.entries(this.positions).reduce((total, [symbol, holding]) =>
      total + (symbol === ticker ? 0 : Math.abs(holding.shares) * this.marks[symbol]), Math.abs(next) * price);
    const increasesRisk = Math.abs(next) > Math.abs(position.shares) || next * position.shares < 0;
    const invalidBracket = order.bracket && (next * signed <= 0 ||
      (order.bracket.stop != null && (buy ? order.bracket.stop >= price : order.bracket.stop <= price)) ||
      (order.bracket.target != null && (buy ? order.bracket.target <= price : order.bracket.target >= price)));
    if ((increasesRisk && exposure + costs > this.equity()) || invalidBracket) {
      this.fills.unshift({ ticker, time, side, shares, price, status: invalidBracket ? 'Invalid bracket at fill price' : 'Buying power exceeded' });
      return;
    }

    this.cash -= signed * price + costs;
    const sameDirection = next * position.shares > 0;
    if (next) {
      let basis = price;
      if (sameDirection) {
        basis = signed * position.shares > 0
          ? (Math.abs(position.shares) * position.basis + notional) / Math.abs(next)
          : position.basis;
      }
      this.positions[ticker] = { shares: next, basis };
    } else {
      delete this.positions[ticker];
    }
    this.fills.unshift({ ticker, time, side, type: order.type, shares, price, costs, status: 'Filled' });

    if (!sameDirection || order.bracket) {
      this.orders = this.orders.filter((pending) => pending.ticker !== ticker || !pending.protective);
    }
    if (order.bracket) this.protect(ticker, order.bracket);
    for (const pending of this.orders) {
      if (pending.ticker === ticker && pending.protective) pending.shares = Math.abs(next);
    }
  }

  protect(ticker, { stop, target, trail }) {
    const position = this.positions[ticker];
    const side = position.shares > 0 ? 'sell' : 'buy';
    const common = { ticker, side, shares: Math.abs(position.shares), protective: true };
    if (stop != null) this.place({ ...common, type: 'stop', price: stop, trail });
    if (target != null) this.place({ ...common, type: 'limit', price: target });
  }
}
