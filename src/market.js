export const TICKERS = ['PTEN', 'BRKR', 'EL', 'ZBRA', 'D'];
export const INTERVALS = [15, 30, 60];
export const FROM = '2026-10-01';
export const REPLAY_FROM = '2026-11-01';
export const THROUGH = '2026-11-30';
const zone = 'America/New_York';

const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short' });
const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
export const dayET = (ms) => dayFormat.format(ms);
export const clockET = (ms) => clockFormat.format(ms);
export const timestampET = (ms) => dayET(ms) + ' ' + clockET(ms);

export function session(date) {
  const tz = offset.formatToParts(Date.parse(date + 'T16:00:00Z'))
    .find(({ type }) => type === 'timeZoneName').value.slice(3);
  const close = date === '2026-11-27' ? '13:00' : '16:00';
  return [Date.parse(date + 'T09:30:00' + tz), Date.parse(date + 'T' + close + ':00' + tz)];
}

export function bucket(ms, open, interval) {
  const width = interval * 60_000;
  return open + Math.floor((ms - open) / width) * width;
}

// A volume-only trade can precede the first price-setting print in a bucket.
export function addTrade(bar, time, price, size, setsPrice) {
  if (!bar) bar = { time: time / 1000, volume: 0 };
  bar.volume += size;
  if (setsPrice) {
    bar.open ??= price;
    bar.high = Math.max(bar.high ?? price, price);
    bar.low = Math.min(bar.low ?? price, price);
    bar.close = price;
  }
  return bar;
}

export function rollup(bars, open, interval) {
  const result = [];
  for (const bar of bars) {
    const time = bucket(bar.time * 1000, open, interval) / 1000;
    const previous = result.at(-1);
    if (previous?.time === time) {
      if (bar.close !== undefined) {
        previous.open ??= bar.open;
        previous.high = Math.max(previous.high ?? bar.high, bar.high);
        previous.low = Math.min(previous.low ?? bar.low, bar.low);
        previous.close = bar.close;
      }
      previous.volume += bar.volume;
    } else {
      result.push({ ...bar, time });
    }
  }
  return result.filter((bar) => bar.close !== undefined);
}

export function average(points, kind, period) {
  const result = [];
  let sum = 0;
  let value;
  for (const [index, { time, close }] of points.entries()) {
    if (kind === 'SMA' || index < period) {
      sum += close;
      if (index >= period) sum -= points[index - period].close;
      value = sum / period;
    } else {
      value += (close - value) * 2 / (period + 1);
    }
    if (index + 1 >= period) result.push({ time, value });
  }
  return result;
}
