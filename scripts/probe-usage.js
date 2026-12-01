// Checks whether the Claude plan-usage endpoint works on this machine.
// Reads the Claude Code login token (never prints or changes it), calls the
// endpoint once, and prints the HTTP status and the response with anything
// token-like redacted. Paste the output back so the parser can be checked.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const credPath = process.argv[2] || join(homedir(), '.claude', '.credentials.json');
const URL = 'https://api.anthropic.com/api/oauth/usage';

function redact(value) {
  if (typeof value === 'string') {
    return /^sk-|^ey|[A-Za-z0-9_-]{40,}/.test(value) ? '<redacted>' : value;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  }
  return value;
}

let oauth;
try {
  oauth = JSON.parse(readFileSync(credPath, 'utf8')).claudeAiOauth;
} catch (err) {
  console.log(`credentials: cannot read ${credPath} (${err.code || err.message})`);
  process.exit(1);
}
if (!oauth || !oauth.accessToken) {
  console.log('credentials: no claudeAiOauth.accessToken found (is Claude Code logged in inside WSL?)');
  process.exit(1);
}
const expiresAt = Number(oauth.expiresAt);
console.log(`credentials: found; token ${expiresAt && expiresAt < Date.now() ? 'EXPIRED' : 'valid'}` +
  (expiresAt ? ` (expires ${new Date(expiresAt).toISOString()})` : ''));
console.log(`subscriptionType: ${oauth.subscriptionType ?? 'unknown'}`);

const res = await fetch(URL, {
  headers: {
    Authorization: `Bearer ${oauth.accessToken}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'Content-Type': 'application/json',
  },
});
console.log(`HTTP ${res.status}`);
const text = await res.text();
try {
  console.log(JSON.stringify(redact(JSON.parse(text)), null, 2));
} catch {
  console.log(text.slice(0, 500));
}
