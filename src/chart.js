import { createChart, CandlestickSeries, HistogramSeries, LineSeries, LineStyle } from '/chart-library.js';
import { average, clockET, dayET } from './market.js';

const background = '#121924';
const up = '#49c3a3';
const down = '#e06e7e';

class Drawings {
  lines = [];
  selected = null;
  anchor = null;

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.update = requestUpdate;
  }

  point(anchor) {
    const x = this.chart.timeScale().timeToCoordinate(anchor.time);
    const y = this.series.priceToCoordinate(anchor.price);
    return x == null || y == null ? null : { x, y };
  }

  hit(line, point) {
    if (!line) return null;
    const a = this.point(line.a), b = this.point(line.b);
    if (!a || !b) return null;
    for (const [end, anchor] of [['a', a], ['b', b]]) {
      if (Math.hypot(point.x - anchor.x, point.y - anchor.y) <= 9) return end;
    }
    const dx = b.x - a.x, dy = b.y - a.y;
    const weight = Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(point.x - a.x - weight * dx, point.y - a.y - weight * dy) <= 7 ? 'body' : null;
  }

  select(point) {
    this.selected = this.lines.findLast((line) => this.hit(line, point)) ?? null;
    this.update();
  }

  paneViews() {
    return [{
      zOrder: () => 'top',
      renderer: () => ({
        draw: (target) => target.useMediaCoordinateSpace(({ context: ctx }) => {
          ctx.lineWidth = 2;
          for (const line of this.lines) {
            const a = this.point(line.a), b = this.point(line.b);
            if (!a || !b) continue;
            ctx.strokeStyle = line === this.selected ? '#f9e1a1' : '#93b8ff';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            if (line === this.selected) {
              for (const point of [a, b]) {
                ctx.beginPath();
                ctx.arc(point.x, point.y, 5, 0, Math.PI * 2);
                ctx.fillStyle = background;
                ctx.fill();
                ctx.stroke();
              }
            }
          }
          const marker = this.anchor && this.point(this.anchor);
          if (marker) {
            ctx.fillStyle = '#93b8ff';
            ctx.fillRect(marker.x - 3, marker.y - 3, 6, 6);
          }
        }),
      }),
    }];
  }
}

export function charts(element, equityElement, onClick, canEditDrawings = () => true) {
  const chart = createChart(element, {
    autoSize: true,
    layout: { background: { color: background }, textColor: '#a3afc2', attributionLogo: true },
    grid: { vertLines: { color: '#202b3a' }, horzLines: { color: '#202b3a' } },
    rightPriceScale: { borderColor: '#263245', scaleMargins: { top: .1, bottom: .25 } },
    timeScale: {
      borderColor: '#263245', timeVisible: true, rightOffset: 5, secondsVisible: false,
      tickMarkFormatter: (time, type) => type <= 2 ? dayET(time * 1000).slice(5) : clockET(time * 1000).slice(0, 5),
    },
    localization: { timeFormatter: (time) => dayET(time * 1000) + ' ' + clockET(time * 1000).slice(0, 5) + ' ET' },
  });
  const candles = chart.addSeries(CandlestickSeries, {
    upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down,
    priceLineVisible: false,
  });
  const volume = chart.addSeries(HistogramSeries, {
    priceScaleId: '', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false,
  });
  volume.priceScale().applyOptions({ scaleMargins: { top: .8, bottom: 0 } });
  const indicators = {
    SMA: chart.addSeries(LineSeries, { color: '#90afff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }),
    EMA: chart.addSeries(LineSeries, { color: '#f5c270', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }),
  };
  const drawings = new Drawings();
  candles.attachPrimitive(drawings);
  chart.subscribeClick(onClick);
  let barCount = 0;
  let drag = null;
  let blockMouse = false;
  const timeScale = chart.timeScale();
  const pointAt = (event) => {
    const rect = element.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  function editableHit(point) {
    const pane = chart.paneSize();
    if (!canEditDrawings() || point.x < 0 || point.y < 0 || point.x >= pane.width || point.y >= pane.height) return null;
    return drawings.hit(drawings.selected, point);
  }
  function cursorAt(point) {
    const hit = editableHit(point);
    element.style.cursor = hit === 'body' ? 'move' : hit ? 'crosshair' : '';
  }
  function stopEvent(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  element.addEventListener('pointerdown', (event) => {
    if (drag) return;
    blockMouse = false;
    if (event.button !== 0) return;
    const point = pointAt(event);
    const line = drawings.selected;
    const hit = editableHit(point);
    const logical = timeScale.coordinateToLogical(point.x);
    if (!hit || logical == null || !barCount) return;
    const a = timeScale.timeToIndex(line.a.time), b = timeScale.timeToIndex(line.b.time);
    if (a == null || b == null) return;
    drag = { id: event.pointerId, line, hit, point, logical, a, b,
      prices: { a: line.a.price, b: line.b.price } };
    blockMouse = true;
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    stopEvent(event);
  }, true);
  function translatePrice(price, pixels) {
    const y = candles.priceToCoordinate(price);
    return y == null ? null : candles.coordinateToPrice(y + pixels);
  }
  element.addEventListener('pointermove', (event) => {
    const point = pointAt(event);
    if (!drag || event.pointerId !== drag.id) {
      if (!drag) cursorAt(point);
      return;
    }
    stopEvent(event);
    const logical = timeScale.coordinateToLogical(point.x);
    if (logical == null || !drawings.lines.includes(drag.line)) return;
    const dy = point.y - drag.point.y;
    if (drag.hit === 'body') {
      const delta = Math.max(-Math.min(drag.a, drag.b), Math.min(
        barCount - 1 - Math.max(drag.a, drag.b), Math.round(logical - drag.logical)));
      for (const end of ['a', 'b']) {
        const bar = candles.dataByIndex(drag[end] + delta);
        const price = translatePrice(drag.prices[end], dy);
        if (bar && price != null) drag.line[end] = { time: bar.time, price };
      }
    } else {
      const index = Math.max(0, Math.min(barCount - 1, drag[drag.hit] + Math.round(logical - drag.logical)));
      const bar = candles.dataByIndex(index);
      const price = translatePrice(drag.prices[drag.hit], dy);
      if (bar && price != null) drag.line[drag.hit] = { time: bar.time, price };
    }
    drawings.update();
  }, true);
  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const id = drag.id;
    drag = null;
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    cursorAt(pointAt(event));
    if (event.type !== 'lostpointercapture') stopEvent(event);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    element.addEventListener(type, finishDrag, true);
  }
  // Lightweight Charts uses compatibility mouse events; keep an edit from also panning/selecting.
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
    element.addEventListener(type, (event) => { if (blockMouse) stopEvent(event); }, true);
  }
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    element.addEventListener(type, (event) => { if (blockMouse) stopEvent(event); }, { capture: true, passive: false });
  }
  element.addEventListener('pointerleave', () => { if (!drag) element.style.cursor = ''; });
  function updatePriceScaleWidth() {
    element.parentElement?.style.setProperty('--price-scale-width', chart.priceScale('right').width() + 'px');
  }
  timeScale.subscribeSizeChange(updatePriceScaleWidth);
  updatePriceScaleWidth();
  const lines = new Map();
  const equityChart = createChart(equityElement, {
    autoSize: true,
    layout: { background: { color: background }, attributionLogo: false },
    grid: { vertLines: { visible: false }, horzLines: { visible: false } },
    crosshair: { vertLine: { visible: false }, horzLine: { visible: false } },
    rightPriceScale: { visible: false },
    timeScale: { visible: false },
    handleScroll: false,
    handleScale: false,
  });
  const equityLine = equityChart.addSeries(LineSeries, {
    color: up, lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
  });

  function setBars(bars, settings, refocus) {
    barCount = bars.length;
    candles.setData(bars);
    volume.setData(bars.map(({ time, open, close, volume }) => ({
      time, value: volume, color: close >= open ? '#34796e' : '#824e5a',
    })));
    for (const [name, series] of Object.entries(indicators)) {
      const { period, visible } = settings[name];
      series.setData(visible ? average(bars, name, period) : []);
    }
    if (refocus && bars.length) {
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - 95), to: bars.length + 4 });
      candles.priceScale().setAutoScale(true);
    }
  }

  function setOrders(orders) {
    const active = new Set(orders.map((order) => order.id));
    for (const [id, line] of lines) {
      if (!active.has(id)) {
        candles.removePriceLine(line);
        lines.delete(id);
      }
    }
    for (const order of orders) {
      const options = {
        price: order.price, color: order.side === 'buy' ? up : down, lineWidth: 1,
        lineStyle: LineStyle.Dashed, axisLabelVisible: true,
        title: order.side.toUpperCase() + ' ' + order.shares + ' ' +
          (order.trail ? order.trail.kind + ' TRAIL' : order.type.toUpperCase()),
      };
      if (lines.has(order.id)) lines.get(order.id).applyOptions(options);
      else lines.set(order.id, candles.createPriceLine(options));
    }
  }

  return {
    candles, drawings, setBars, setOrders,
    clearOrders: () => setOrders([]),
    setEquity(points) {
      equityLine.setData(points);
      equityChart.timeScale().fitContent();
    },
  };
}
