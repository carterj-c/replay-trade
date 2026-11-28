# Tape Replay

Replay historical U.S. stock trades locally for PTEN, BRKR, EL, ZBRA, and D. October 2026 is indicator warm-up. Replay starts on any imported trading session in November 2026.

## Install and load data

Install Node.js 22 or newer. Open a terminal in this folder and run:

```sh
npm ci
```

Set `MASSIVE_S3_ACCESS_KEY_ID` and `MASSIVE_S3_SECRET_ACCESS_KEY` in `.env` in this folder or export them in your shell. Use the two **Flat Files** credentials from your [MASSIVE dashboard](https://massive.com/dashboard). The loader also accepts the `MASSIVE_ACCESS_KEY` and `MASSIVE_SECRET_KEY` pair or the standard `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` pair. A MASSIVE REST API key is separate.

If you already export your Flat Files credentials under other variable names, the two `MASSIVE_S3_` settings can reference them with the exact syntax `${VARIABLE_NAME}`.

```sh
npm run data:pull
npm start
```

Open [Tape Replay on localhost](http://127.0.0.1:3000). The full import can take a while. MASSIVE serves one compressed file for the entire U.S. market per session, typically over a gigabyte. The loader streams each file, retains only the five requested tickers’ regular-session prints used for price or volume, and skips completed days on reruns. It checks through the previous Eastern trading date, up to November 30, and can pick up newly published sessions on a later run. To fetch a shorter range, run `npm run data:pull -- 2026-11-02 2026-11-03`. Use the entire range to warm up indicators with October data.

To share the app, send the source archive. Your classmate can install it and import data using their own MASSIVE Flat Files credentials. The archive excludes credentials and market data.

## Replay and trade

- Choose a November date and a symbol. Playback advances the same clock for all five tickers. Press **Space** with the chart focused to play or pause. Use the slider to move forward in the current session, or use **Next bar**. At **1×**, one real second advances one market second. Playback skips overnight gaps and uses Eastern Time.
- Switch between **15m**, **30m**, and **1h** bars. While a bar is open, its price and volume update from the prints already replayed. Adjust SMA and EMA periods under **Indicators**.
- Press **D** and click two chart points to draw a line. Draw two lines for a channel or range. Click a line to highlight it. Drag either handle to move that endpoint, drag the line to move it as a whole, or press **Backspace** to remove it. Drawings are scoped to the ticker and interval.
- Open **Orders** for order entry and working orders. Right-click the chart to prefill a stop or limit order at the clicked price while replay continues. Working priced orders appear on the chart.
- Open **Execution log** to write a journal note beside any fill. The note saves as you type. Its timestamp records the simulation clock when you first entered text, and editing keeps that timestamp. **Export CSV** includes filled executions, their notes, and both timestamps.
- For the breakout exercise, watch two completed closes beyond your range and use the volume histogram to assess them. Enter manually, set the initial stop at the opposite boundary, and set a take-profit price three times the entry-to-stop distance away. Choose **EMA** as the trail. You can attach exits to an entry or apply them to an existing position. The trail captures the selected timeframe and MA period when submitted, updates on completed bars, and only tightens. Filling one protective exit removes the other.

Market orders fill at the next eligible trade print. Stops and limits fill at the first eligible print to reach their price, with price improvement on limits. The simulator models whole-share fills, equity-based buying power without leverage, and both long and short positions. It charges commission plus slippage on traded value per fill. It uses trade prints without modeling quotes, queue priority, or partial fills. For price and volume eligibility, the importer uses a simplified interpretation of MASSIVE's trade conditions.

Resetting the replay, choosing a new start date, or applying simulation settings starts a fresh paper account. The execution log and its notes are stored in the current browser across replay resets and page reloads.

## Development

`npm test` covers print filtering and ordering, session hours, candle formation, execution costs, and protective stops.

Charting by [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/).
