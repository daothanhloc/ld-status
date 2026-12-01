import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lanAddresses } from '../src/net.js';

test('lanAddresses prefers home-network ranges and skips loopback/IPv6', () => {
  const ifaces = {
    lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    vEthernet: [{ family: 'IPv4', address: '172.28.16.1', internal: false }],
    tailscale: [{ family: 'IPv4', address: '100.101.1.2', internal: false }],
    wifi: [{ family: 'IPv6', address: 'fe80::1', internal: false }, { family: 'IPv4', address: '192.168.1.3', internal: false }],
    vbox: [{ family: 'IPv4', address: '192.168.56.1', internal: false }],
  };
  assert.deepEqual(lanAddresses(ifaces), ['192.168.1.3', '192.168.56.1', '172.28.16.1', '100.101.1.2']);
  assert.deepEqual(lanAddresses({}), []);
});
