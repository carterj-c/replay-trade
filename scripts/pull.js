import { createHash, createHmac } from 'node:crypto';
import { mkdir, rename, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { Readable } from 'node:stream';
import { createGunzip, gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { addTrade, bucket, dayET, FROM, session, THROUGH, TICKERS } from '../src/market.js';

const symbols = new Map(TICKERS.map((ticker, index) => [ticker, index]));
const priceConditions = new Set([0, 1, 3, 4, 8, 9, 11, 14, 23, 25, 27, 28, 30, 34, 36, 41]);
const noVolume = new Set([15, 16, 38, 44, 46, 47, 48, 49, 50, 51, 54, 56]);
const endpoint = 'files.massive.com';
const emptyHash = createHash('sha256').update('').digest('hex');

function signedHeaders(path, key, secret) {
  const timestamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = timestamp.slice(0, 8);
  const region = process.env.MASSIVE_S3_REGION || 'us-east-1';
  const scope = day + '/' + region + '/s3/aws4_request';
  const names = 'host;x-amz-content-sha256;x-amz-date';
  const headers = { 'x-amz-content-sha256': emptyHash, 'x-amz-date': timestamp };
  const canonical = ['GET', path, '', 'host:' + endpoint, 'x-amz-content-sha256:' + emptyHash,
    'x-amz-date:' + timestamp, '', names, emptyHash].join('\n');
  const hash = createHash('sha256').update(canonical).digest('hex');
  const message = ['AWS4-HMAC-SHA256', timestamp, scope, hash].join('\n');
  const signingKey = [day, region, 's3', 'aws4_request'].reduce(
    (previous, part) => createHmac('sha256', previous).update(part).digest(), 'AWS4' + secret);
  const signature = createHmac('sha256', signingKey).update(message).digest('hex');
  headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + key + '/' + scope +
    ', SignedHeaders=' + names + ', Signature=' + signature;
  return headers;
}

function csv(line) {
  return (line + ',').match(/(?:"(?:[^"]|"")*"|[^,]*),/g)
    .map((field) => field.slice(0, -1).replace(/^"|"$/g, '').replaceAll('""', '"').trim());
}

function credential(name) {
  const value = process.env[name];
  const reference = value?.match(/^\$\{([A-Z_][A-Z0-9_]*)\}$/);
  return reference ? process.env[reference[1]] : value;
}

export async function parseTrades(stream, date) {
  const [open, close] = session(date);
  const rows = [];
  let columns;
  const required = ['conditions', 'correction', 'price', 'sip_timestamp', 'sequence_number', 'size'];

  function accept(line) {
    if (!columns) {
      const names = csv(line.replace(/^\uFEFF/, ''));
      if (names[0] !== 'ticker' || required.some((name) => !names.includes(name))) {
        throw new Error('Unexpected MASSIVE trade file header.');
      }
      columns = Object.fromEntries(required.map((name) => [name, names.indexOf(name)]));
      return;
    }
    const symbol = symbols.get(line.slice(0, line.indexOf(',')));
    if (symbol === undefined) return;
    const values = csv(line);
    const timestamp = values[columns.sip_timestamp];
    const ms = Number(timestamp?.slice(0, -6));
    const price = Number(values[columns.price]);
    const size = Number(values[columns.size]);
    if (ms < open || ms >= close || !Number.isFinite(ms) || !Number.isFinite(price) ||
        !Number.isFinite(size) || price <= 0 || size <= 0 || values[columns.correction] !== '0') return;
    const conditions = values[columns.conditions].split(',').filter(Boolean).map(Number);
    const setsPrice = conditions.every((condition) => priceConditions.has(condition));
    const volume = conditions.some((condition) => noVolume.has(condition)) ? 0 : size;
    if (volume || setsPrice) rows.push([ms - open, symbol, price, volume, Number(setsPrice),
      timestamp, Number(values[columns.sequence_number])]);
  }

  let carry = '';
  for await (const chunk of stream.setEncoding('utf8')) {
    const block = carry + chunk;
    let start = 0;
    for (let end = block.indexOf('\n'); end >= 0; end = block.indexOf('\n', start)) {
      accept(block.slice(start, end));
      start = end + 1;
    }
    carry = block.slice(start);
  }
  if (carry.trim()) accept(carry);
  if (!columns) throw new Error('MASSIVE trade file was empty.');
  rows.sort((a, b) => a[0] - b[0] || (a[5] < b[5] ? -1 : a[5] > b[5] ? 1 : a[6] - b[6]));

  const history = TICKERS.map(() => new Map());
  const ticks = rows.map(([elapsed, symbol, price, size, setsPrice]) => {
    const time = bucket(open + elapsed, open, 15);
    const bars = history[symbol];
    bars.set(time, addTrade(bars.get(time), time, price, size, setsPrice));
    return [elapsed, symbol, price, size, setsPrice];
  });
  return { ticks, bars: history.map((bars) => [...bars.values()]) };
}

async function main() {
  try {
    loadEnvFile(new URL('../.env', import.meta.url));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const credentials = [
    [credential('MASSIVE_S3_ACCESS_KEY_ID'), credential('MASSIVE_S3_SECRET_ACCESS_KEY')],
    [process.env.MASSIVE_ACCESS_KEY, process.env.MASSIVE_SECRET_KEY],
    [process.env.AWS_ACCESS_KEY_ID, process.env.AWS_SECRET_ACCESS_KEY],
  ].find(([key, secret]) => key && secret);
  if (!credentials) {
    throw new Error('Set MASSIVE_S3_ACCESS_KEY_ID and MASSIVE_S3_SECRET_ACCESS_KEY from the Massive Flat Files dashboard. The REST API key is separate.');
  }
  const [key, secret] = credentials;
  const data = process.env.REPLAY_DATA_DIR || 'data';
  const [from = FROM, to = THROUGH] = process.argv.slice(2);
  if (![from, to].every((date) => /^2026-(10|11)-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)) ||
      from < FROM || to > THROUGH || from > to) {
    throw new Error('Use a date range within 2026-10-01 through 2026-11-30.');
  }
  await mkdir(data, { recursive: true });

  const today = dayET(Date.now());
  let failures = 0;
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86_400_000) {
    const stamp = new Date(ms);
    const date = stamp.toISOString().slice(0, 10);
    if (date >= today) break;
    if ([0, 6].includes(stamp.getUTCDay()) || date === '2026-11-26') continue;
    const index = join(data, date + '.json');
    if (await access(index).then(() => true, () => false)) continue;
    const path = '/flatfiles/us_stocks_sip/trades_v1/' + date.slice(0, 7).replace('-', '/') + '/' + date + '.csv.gz';
    console.log(date + ' streaming trade flat file');
    try {
      const response = await fetch('https://' + endpoint + path, {
        headers: signedHeaders(path, key, secret), redirect: 'error',
      });
      if (response.status === 404) {
        await response.body?.cancel();
        console.log(date + ' not published or unavailable');
        if ((Date.parse(today) - ms) / 86_400_000 > 1) failures++;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('MASSIVE returned HTTP ' + response.status);
      }
      const source = Readable.fromWeb(response.body);
      const gunzip = createGunzip();
      source.on('error', (error) => gunzip.destroy(error));
      let parsed;
      try {
        parsed = await parseTrades(source.pipe(gunzip), date);
      } finally {
        source.destroy();
      }
      if (!parsed.ticks.length) throw new Error('No matching regular-session trade prints.');
      const tape = join(data, date + '.ticks.json.gz');
      const suffix = '.' + process.pid + '.part';
      await writeFile(tape + suffix, gzipSync(JSON.stringify(parsed.ticks)));
      await rename(tape + suffix, tape);
      await writeFile(index + suffix, JSON.stringify({ date, bars: parsed.bars }));
      await rename(index + suffix, index);
      console.log(date + ' saved ' + parsed.ticks.length.toLocaleString('en-US') + ' prints');
    } catch (error) {
      throw new Error(date + ' ' + (error.cause?.code || error.message) + '. Rerun to resume with the first unfinished session.');
    }
  }
  if (failures) throw new Error(failures + ' older sessions were unavailable.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
