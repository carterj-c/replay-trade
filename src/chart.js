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

  select(point) {
    this.selected = this.lines.findLast(({ a, b }) => {
      const start = this.point(a), end = this.point(b);
      if (!start || !end) return false;
      const dx = end.x - start.x, dy = end.y - start.y;
      const weight = Math.min(1, Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(point.x - start.x - weight * dx, point.y - start.y - weight * dy) <= 7;
    }) ?? null;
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

export function charts(element, equityElement, onClick) {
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
