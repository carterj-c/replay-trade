import { average, bucket, clockET, REPLAY_FROM, TICKERS, timestampET } from './market.js';
import { setJournalNote, tradeCsv } from './paper.js';
import { Replay } from './replay.js';
import { charts } from './chart.js';

const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd = (value) => money.format(value);
const priceLabel = (price) => Number(price.toFixed(4)).toString();
const settingNames = ['capital', 'commission', 'slippage'];
const panelButtons = new Map([
  ['account-panel', $('account-toggle')], ['orders-panel', $('orders-toggle')],
  ['log-panel', $('log-toggle')], ['indicator-settings', $('indicators')],
]);
const journalKey = 'tape-replay.execution-log.v1';
const journal = loadJournal();
let settings = { capital: 100_000, commission: 0, slippage: 0 };
let sessions = [];
let replay;
let ticker = TICKERS[0];
let interval = 15;
let side = 'buy';
let playing = false;
let busy = false;
let drawing = false;
let lastFrame = 0;
let animationFrame = null;
let points = [];
let openPanel;
let loggedFills = 0;
const drawn = new Map();
const view = charts($('chart'), $('equity-chart'), chartClick, () => !drawing);

for (const symbol of TICKERS) $('tickers').append(new Option(symbol, symbol));

function indicators() {
  return Object.fromEntries(['SMA', 'EMA'].map((kind) => {
    const name = kind.toLowerCase();
    const input = $(name + '-period');
    const period = input.checkValidity() && input.value ? input.valueAsNumber : 20;
    return [kind, { visible: $(name + '-visible').checked, period }];
  }));
}

function showStatus(message = '') {
  $('status').textContent = message;
}

function report(error) {
  pause();
  showStatus(error.message);
}

function setPanel(panel, restoreFocus = false) {
  const previous = openPanel;
  openPanel = panel;
  for (const [id, button] of panelButtons) {
    const open = id === panel;
    $(id).hidden = !open;
    button.classList.toggle('active', open);
    button.setAttribute('aria-expanded', String(open));
  }
  if (restoreFocus && previous) panelButtons.get(previous).focus();
}

function loadJournal() {
  try {
    const stored = JSON.parse(localStorage.getItem(journalKey));
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function saveJournal() {
  try {
    localStorage.setItem(journalKey, JSON.stringify(journal));
  } catch {
    showStatus('Browser storage is unavailable. Export your log before closing this tab.');
  }
}

function fillRow(fill) {
  const row = document.createElement('tr');
  const values = [timestampET(fill.time), fill.ticker, fill.side, fill.shares, usd(fill.price),
    fill.costs === undefined ? '—' : usd(fill.costs), fill.status];
  for (const value of values) row.insertCell().textContent = value;
  const cell = row.insertCell();
  if (fill.status === 'Filled') {
    const note = document.createElement('textarea');
    note.rows = 2;
    note.className = 'journal-note';
    note.placeholder = 'Add a journal note';
    note.setAttribute('aria-label', 'Journal note for ' + fill.ticker + ' ' + fill.side + ' at ' + timestampET(fill.time) + ' ET');
    note.value = fill.note ?? '';
    const stamp = document.createElement('small');
    stamp.className = 'journal-time';
    const updateStamp = () => { stamp.textContent = fill.noteTime == null ? '' : 'Added ' + timestampET(fill.noteTime) + ' ET'; };
    note.addEventListener('input', () => {
      setJournalNote(fill, note.value, replay?.time ?? fill.time);
      updateStamp();
      saveJournal();
    });
    updateStamp();
    cell.append(note, stamp);
  }
  return row;
}

function syncJournal() {
  const fills = replay.paper.fills;
  if (fills.length === loggedFills) return;
  const latest = fills.slice(0, fills.length - loggedFills);
  loggedFills = fills.length;
  journal.unshift(...latest);
  $('fills').prepend(...latest.map(fillRow));
  $('no-fills').hidden = true;
  $('fill-table').hidden = false;
  if (latest.some((fill) => fill.status === 'Filled')) $('export-trades').disabled = false;
  saveJournal();
}

function exportTrades() {
  const csv = tradeCsv([...journal].reverse());
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const download = document.createElement('a');
  download.href = url;
  download.download = 'tape-replay-trades.csv';
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function table(headings, rows, empty) {
  if (!rows.length) return '<p>' + empty + '</p>';
  return '<table><thead><tr>' + headings.map((text) => '<th scope="col">' + text + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map((cells) => '<tr>' +
      cells.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}

function syncControls() {
  $('play').disabled = !replay || (busy && !playing);
  for (const id of ['step', 'seek', 'submit']) $(id).disabled = !replay || busy;
  $('protect').disabled = !replay?.paper.positions[ticker] || busy;
  $('start').disabled = !$('date').options.length || busy;
  $('date').disabled = !$('date').options.length || busy;
  $('play').textContent = playing ? 'Pause' : 'Play';
}

function recordEquity() {
  const value = replay.paper.equity();
  const time = Math.floor(replay.time / 1000);
  if (points.at(-1)?.time === time) points[points.length - 1] = { time, value };
  else if (points.at(-1)?.value !== value) points.push({ time, value });
}

function render(refocus = false) {
  syncControls();
  $('chart-symbol').textContent = ticker;
  $('order-symbol').textContent = ticker;
  if (!replay) {
    $('orders').innerHTML = '<p>No working orders.</p>';
    return;
  }
  const paper = replay.paper;
  const bars = replay.bars(ticker, interval);
  const bar = bars.at(-1);
  $('ohlc').textContent = bar ?
    ['open', 'high', 'low', 'close'].map((key) => key[0].toUpperCase() + ' ' + priceLabel(bar[key])).join('  ·  ') : '';
  view.setBars(bars, indicators(), refocus);
  view.setOrders(paper.orders.filter((order) => order.ticker === ticker && order.price !== undefined));
  const equity = paper.equity();
  const change = equity - paper.capital;
  $('equity').textContent = usd(equity);
  $('growth').textContent = (change > 0 ? '+' : '') + usd(change) + ' (' + (100 * change / paper.capital).toFixed(2) + '%)';
  $('growth').className = change < 0 ? 'negative' : 'positive';
  $('positions').innerHTML = Object.entries(paper.positions).map(([symbol, position]) =>
    '<p><strong>' + symbol + '</strong> ' + position.shares + ' shares · Avg ' + usd(position.basis) + '</p>').join('');
  view.setEquity(points);
  $('clock').textContent = replay.date + ' · ' + clockET(replay.time) + ' ET';
  $('seek').max = (replay.close - replay.open) / 1000;
  if (!scrubbing) $('seek').value = Math.floor((replay.time - replay.open) / 1000);
  $('orders').innerHTML = table(['Symbol', 'Order', 'Shares', 'Price', ''], paper.orders.map((order) => [
    order.ticker, order.side + ' ' + (order.trail?.kind ? order.trail.kind + ' trail' : order.type),
    order.shares, order.price === undefined ? '—' : usd(order.price),
    '<button data-cancel="' + order.id + '" type="button">Cancel</button>',
  ]), 'No working orders.');
  syncJournal();
}

let scrubbing = false;
function cancelDrawing() {
  drawing = false;
  view.drawings.anchor = null;
  $('draw').setAttribute('aria-pressed', 'false');
  $('draw').classList.remove('active');
}

function updateDrawings() {
  const key = ticker + ':' + interval;
  if (!drawn.has(key)) drawn.set(key, []);
  view.drawings.lines = drawn.get(key);
  view.drawings.selected = null;
  cancelDrawing();
  view.drawings.update();
  $('delete-line').disabled = true;
}

function reset() {
  const index = sessions.findIndex(({ date }) => date === $('date').value);
  if (index < 0 || busy) return;
  pause();
  replay = new Replay(sessions, index, settings);
  loggedFills = 0;
  points = [];
  recordEquity();
  view.clearOrders();
  $('empty').hidden = true;
  render(true);
  showStatus();
}

async function loadSessions() {
  try {
    const response = await fetch('/api/sessions');
    if (!response.ok) throw new Error('Unable to read the local session index.');
    sessions = await response.json();
    $('date').replaceChildren(...sessions.filter(({ date }) => date >= REPLAY_FROM)
      .map(({ date }) => new Option(date, date)));
    if ($('date').options.length) reset();
    else {
      $('empty').hidden = false;
      render();
    }
  } catch (error) {
    report(error);
  }
}

function pause() {
  playing = false;
  if (animationFrame !== null) cancelAnimationFrame(animationFrame);
  animationFrame = null;
  syncControls();
}

async function advance(amount, step = false) {
  if (!replay || busy) return;
  busy = true;
  syncControls();
  try {
    if (replay.time === replay.close && !replay.nextSession()) {
      pause();
      showStatus('End of available replay data.');
      return;
    }
    await replay.load();
    const target = step ? bucket(replay.time, replay.open, interval) + interval * 60_000 : replay.time + amount;
    replay.advance(target);
    recordEquity();
    if (replay.time === replay.close && replay.index === sessions.length - 1) {
      pause();
      showStatus('End of available replay data.');
    }
  } catch (error) {
    report(error);
  } finally {
    busy = false;
    render();
  }
}

function requestFrame() {
  if (animationFrame === null) animationFrame = requestAnimationFrame(frame);
}

async function frame(now) {
  animationFrame = null;
  if (!playing) return;
  const elapsed = Math.min(now - lastFrame, 500);
  if (elapsed >= 100) {
    lastFrame = now;
    await advance(elapsed * Number($('speed').value));
  }
  if (playing) requestFrame();
}

function setSide(value) {
  side = value;
  for (const button of $('order').querySelectorAll('[data-side]')) {
    const active = button.dataset.side === side;
    button.classList.toggle('active', active);
    button.classList.add(button.dataset.side);
    button.setAttribute('aria-pressed', String(active));
  }
  $('submit').textContent = 'Place ' + side + ' order';
}

function setType(value) {
  $('type').value = value;
  $('price-label').hidden = value === 'market';
  $('price').required = value !== 'market';
  $('price').disabled = value === 'market';
}

function chartClick({ point, time }) {
  if (!point || !replay) return;
  if (drawing && time !== undefined) {
    const price = view.candles.coordinateToPrice(point.y);
    if (price == null) return;
    const anchor = { time, price };
    if (view.drawings.anchor) {
      const line = { a: view.drawings.anchor, b: anchor };
      view.drawings.lines.push(line);
      view.drawings.selected = line;
      cancelDrawing();
      $('delete-line').disabled = false;
      showStatus();
    } else {
      view.drawings.anchor = anchor;
      showStatus('Click the second point.');
    }
    view.drawings.update();
  } else if (!drawing) {
    view.drawings.select(point);
    $('delete-line').disabled = !view.drawings.selected;
  }
}

function bracket(reference, direction, enforceLevels) {
  for (const id of ['stop', 'target']) {
    if (!$(id).reportValidity()) throw new Error('Enter a valid exit price.');
  }
  const target = $('target').value ? $('target').valueAsNumber : undefined;
  let stop = $('stop').value ? $('stop').valueAsNumber : undefined;
  const kind = $('trail').value;
  const trail = kind ? { kind, period: indicators()[kind].period, interval } : undefined;
  if (trail && stop === undefined) {
    stop = average(replay.bars(ticker, interval, false), kind, trail.period).at(-1)?.value;
    if (stop === undefined) throw new Error('The moving average needs more completed bars. Enter an initial stop price.');
  }
  if (stop === undefined && target === undefined) return;
  if (reference !== undefined && enforceLevels && ((stop !== undefined && (direction === 'buy' ? stop >= reference : stop <= reference)) ||
      (target !== undefined && (direction === 'buy' ? target <= reference : target >= reference)))) {
    throw new Error('Place the stop on the loss side and the target on the profit side of the reference price.');
  }
  return { stop, target, trail };
}

$('ticker').addEventListener('change', () => {
  const value = $('ticker').value.trim().toUpperCase();
  if (!TICKERS.includes(value) || value === ticker) {
    $('ticker').value = ticker;
    return;
  }
  ticker = value;
  $('ticker').value = ticker;
  updateDrawings();
  render(true);
});
$('intervals').addEventListener('click', ({ target }) => {
  if (!target.dataset.interval) return;
  interval = Number(target.dataset.interval);
  for (const button of $('intervals').children) button.classList.toggle('active', button === target);
  updateDrawings();
  render(true);
});
for (const [id, button] of panelButtons) button.onclick = () => setPanel(openPanel === id ? undefined : id);
for (const button of document.querySelectorAll('[data-close-panel]')) button.onclick = () => setPanel(undefined, true);
$('export-trades').onclick = exportTrades;
$('indicator-settings').addEventListener('change', () => render());
$('draw').onclick = () => {
  if (!replay) return;
  if (drawing) cancelDrawing();
  else {
    drawing = true;
    $('draw').classList.add('active');
    $('draw').setAttribute('aria-pressed', 'true');
  }
  showStatus(drawing ? 'Click the first point on the chart.' : '');
  view.drawings.update();
};
$('delete-line').onclick = () => {
  const { lines, selected } = view.drawings;
  if (selected) lines.splice(lines.indexOf(selected), 1);
  view.drawings.selected = null;
  view.drawings.update();
  $('delete-line').disabled = true;
};
$('chart').addEventListener('contextmenu', (event) => {
  if (!replay) return;
  event.preventDefault();
  const rect = $('chart').getBoundingClientRect();
  const x = event.clientX - rect.left, y = event.clientY - rect.top;
  const price = view.candles.coordinateToPrice(y);
  if (price == null || price <= 0) return;
  const menu = $('context');
  menu.dataset.price = priceLabel(price);
  $('context-price').textContent = usd(price);
  menu.hidden = false;
  menu.style.left = Math.max(0, Math.min(x, rect.width - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(0, Math.min(y, rect.height - menu.offsetHeight - 4)) + 'px';
  menu.querySelector('button').focus();
});
$('context').addEventListener('click', ({ target }) => {
  if (!target.dataset.type) return;
  setSide(target.dataset.side);
  setType(target.dataset.type);
  $('price').value = $('context').dataset.price;
  $('context').hidden = true;
  setPanel('orders-panel');
  $('shares').focus();
});
document.addEventListener('click', ({ target }) => {
  if (!$('context').contains(target)) $('context').hidden = true;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!$('context').hidden) $('context').hidden = true;
    else if (drawing) {
      cancelDrawing();
      view.drawings.update();
    } else if (openPanel) setPanel(undefined, true);
  }
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  if (target instanceof Element && (target.isContentEditable || target.closest('input, select, textarea'))) return;

  if (event.key === ' ') {
    const play = $('play');
    const control = target instanceof Element && target.closest('button, a[href], summary, [role="button"]');
    if (!play.disabled && (!control || control === play)) {
      event.preventDefault();
      if (!event.repeat) play.click();
    }
    return;
  }
  if (event.repeat) return;
  if (event.key.toLowerCase() === 'd' && replay) {
    event.preventDefault();
    $('draw').click();
  }
  if ((event.key === 'Backspace' || event.key === 'Delete') && view.drawings.selected) {
    event.preventDefault();
    $('delete-line').click();
  }
});
$('order').addEventListener('click', ({ target }) => {
  if (target.dataset.side) setSide(target.dataset.side);
});
$('type').onchange = () => setType($('type').value);
$('order').onsubmit = (event) => {
  event.preventDefault();
  if (!replay || busy) return;
  const type = $('type').value;
  const price = type === 'market' ? undefined : $('price').valueAsNumber;
  try {
    const order = replay.paper.place({
      ticker, side, type, price, shares: $('shares').valueAsNumber, bracket: bracket(price, side, type !== 'market'),
    });
    showStatus('Order ' + order.id + ' queued for ' + ticker + '.');
    render();
  } catch (error) {
    showStatus(error.message);
  }
};
$('protect').onclick = () => {
  if (!replay || busy) return;
  const paper = replay.paper;
  const position = paper.positions[ticker];
  if (!position) return;
  try {
    const exits = bracket(paper.marks[ticker], position.shares > 0 ? 'buy' : 'sell', true);
    if (!exits) throw new Error('Enter a stop, target, or moving average.');
    for (const order of paper.orders.filter((order) => order.ticker === ticker && order.protective)) paper.cancel(order.id);
    paper.protect(ticker, exits);
    showStatus('Exits updated for ' + ticker + '.');
    render();
  } catch (error) {
    showStatus(error.message);
  }
};
$('orders').addEventListener('click', ({ target }) => {
  if (!target.dataset.cancel || !replay) return;
  replay.paper.cancel(Number(target.dataset.cancel));
  render();
});
$('settings').onsubmit = (event) => {
  event.preventDefault();
  settings = Object.fromEntries(settingNames.map((name) => [name, $(name).valueAsNumber]));
  if (replay) reset();
  else $('equity').textContent = usd(settings.capital);
};
$('date').onchange = reset;
$('start').onclick = reset;
$('reload').onclick = loadSessions;
$('play').onclick = () => {
  if (playing) pause();
  else {
    playing = true;
    lastFrame = performance.now();
    syncControls();
    requestFrame();
  }
};
$('step').onclick = () => {
  pause();
  return advance(0, true);
};
$('seek').oninput = () => {
  if (!replay) return;
  pause();
  scrubbing = true;
  const target = Math.max(replay.time, replay.open + Number($('seek').value) * 1000);
  $('clock').textContent = replay.date + ' · ' + clockET(target) + ' ET';
};
$('seek').onchange = () => {
  scrubbing = false;
  if (!replay) return;
  const amount = replay.open + Number($('seek').value) * 1000 - replay.time;
  if (amount > 0) advance(amount);
  else render();
};
updateDrawings();
setSide('buy');
if (journal.length) {
  $('fills').append(...journal.map(fillRow));
  $('no-fills').hidden = true;
  $('fill-table').hidden = false;
  $('export-trades').disabled = !journal.some((fill) => fill.status === 'Filled');
}
syncControls();
loadSessions();
