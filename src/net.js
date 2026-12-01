// LAN IPv4 addresses, most likely "the PC on the home Wi-Fi" first.
// In WSL mirrored mode every Windows adapter shows up (Hyper-V 172.x,
// VPN/Tailscale 100.x, VirtualBox 192.168.56.x), so we rank instead of
// taking the first one.
function rank(addr) {
  if (addr.startsWith('192.168.')) return 0;
  if (addr.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) return 2;
  return 3;
}

export function lanAddresses(interfaces) {
  const found = [];
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) found.push(a.address);
    }
  }
  return found
    .map((addr, i) => ({ addr, i }))
    .sort((a, b) => rank(a.addr) - rank(b.addr) || a.i - b.i)
    .map((x) => x.addr);
}
