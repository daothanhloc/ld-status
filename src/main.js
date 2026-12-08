import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-terminal';
import { loadConfig } from './config.js';
import { createStateHub } from './state.js';
import { createServer } from './server.js';
import { createUsagePoller } from './usage.js';
import { createWeatherPoller } from './weather.js';
import { createMedia } from './media.js';
import { createBoard } from './board.js';
import { lanAddresses } from './net.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = loadConfig(join(root, 'config.json'));
const hub = createStateHub();

const usage = createUsagePoller({ config, onUpdate: (s) => hub.set('usage', s) });
const weather = createWeatherPoller({ config, onUpdate: (s) => hub.set('weather', s) });
const media = createMedia({
  scriptPath: join(root, 'windows', 'media-helper.ps1'),
  onUpdate: (s) => hub.set('media', s),
});

const board = createBoard({ config, onUpdate: (s) => hub.set('board', s) });

const server = createServer({ config, hub, media, board, publicDir: join(root, 'public') });

server.listen(config.port, '0.0.0.0', () => {
  const [best = 'localhost', ...others] = lanAddresses(networkInterfaces());
  const urlFor = (ip) => `http://${ip}:${config.port}/?key=${config.key}`;
  console.log(`ld-status running. Open this on the phone:\n\n  ${urlFor(best)}\n`);
  qrcode.generate(urlFor(best), { small: true });
  if (others.length) {
    console.log('\nIf the phone can\'t open it, try the same URL with one of these addresses:');
    for (const ip of others) console.log(`  ${ip}`);
  }
  usage.start();
  weather.start();
  media.start();
  board.start();
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${config.port} is already in use. Is ld-status already running?`
    : err.message);
  process.exit(1);
});

function shutdown() {
  usage.stop();
  weather.stop();
  media.stop();
  board.stop();
  server.closeAllConnections();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
