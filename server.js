import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const data = process.env.REPLAY_DATA_DIR || join(root, 'data');
const staticFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ...['app', 'market', 'paper', 'replay', 'chart'].map((name) =>
    ['/src/' + name + '.js', ['src/' + name + '.js', 'text/javascript']]),
  ['/chart-library.js', ['node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs', 'text/javascript']],
]);

const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    if (path === '/api/sessions') {
      const files = await readdir(data).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const sessions = await Promise.all(files.filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file))
        .sort().map(async (file) => JSON.parse(await readFile(join(data, file), 'utf8'))));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(sessions));
      return;
    }
    const tape = path?.match(/^\/api\/ticks\/(\d{4}-\d{2}-\d{2})$/);
    if (tape) {
      const file = createReadStream(join(data, tape[1] + '.ticks.json.gz'));
      await new Promise((resolve, reject) => file.once('open', resolve).once('error', reject));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      await pipeline(file, res);
      return;
    }
    const entry = staticFiles.get(path);
    if (entry) {
      const body = await readFile(join(root, entry[0]));
      res.writeHead(200, { 'Content-Type': entry[1] + '; charset=utf-8' }).end(body);
      return;
    }
    res.writeHead(404).end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    else res.destroy();
  }
});

const port = Number(process.env.PORT || 3000);
server.on('error', (error) => {
  console.error('Cannot start Tape Replay on port ' + port + ' (' + (error.code ?? error.message) + ').');
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log('Tape Replay is ready at http://127.0.0.1:' + server.address().port));
