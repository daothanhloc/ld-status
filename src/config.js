import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function defaults() {
  return {
    port: 8787,
    city: 'Hanoi',
    lat: 21.03,
    lon: 105.85,
    tz: 'Asia/Ho_Chi_Minh',
    credentialsPath: join(homedir(), '.claude', '.credentials.json'),
    statuslineFile: join(repoRoot, 'usage-statusline.json'),
  };
}

export function loadConfig(path) {
  let saved = {};
  if (existsSync(path)) saved = JSON.parse(readFileSync(path, 'utf8'));
  if (!saved.key) {
    saved = { ...saved, key: randomBytes(24).toString('hex') };
    writeFileSync(path, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
  }
  return { ...defaults(), ...saved };
}

export function keyMatches(given, key) {
  if (typeof given !== 'string' || given.length === 0) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}
