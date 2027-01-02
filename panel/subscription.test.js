'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSupportedSubscription,
  validatePlugSubscription,
} = require('./subscription');

test('accepts a direct HTTP proxy profile with an explicit port', async () => {
  const validation = await validatePlugSubscription('http://proxy.example:8080');
  assert.equal(validation.validation, 'profile_format_only');
  assert.deepEqual(parseSupportedSubscription('http://proxy.example:8080'), [
    { type: 'http', server: 'proxy.example', port: 8080 },
  ]);
});

test('accepts an HTTP proxy profile using the default port 80', async () => {
  assert.deepEqual(parseSupportedSubscription('http://proxy.example'), [
    { type: 'http', server: 'proxy.example', port: 80 },
  ]);
});

test('rejects an insecure HTTP subscription download URL', async () => {
  await assert.rejects(
    validatePlugSubscription('http://subscriptions.example:8080/feed'),
    /without a path or query/,
  );
});

test('accepts HTTPS subscription URLs without fetching them on the panel', async () => {
  const validation = await validatePlugSubscription('https://subscriptions.example/feed');
  assert.equal(validation.validation, 'https_url_format_only');
  assert.equal(validation.sourceUrl, 'https://subscriptions.example/feed');
});

test('accepts VMess base64 JSON profiles', () => {
  const payload = Buffer.from(JSON.stringify({
    add: 'vmess.example',
    port: '443',
  })).toString('base64');
  assert.deepEqual(parseSupportedSubscription(`vmess://${payload}`), [
    { type: 'vmess', server: 'vmess.example', port: 443 },
  ]);
});

test('accepts legacy base64 Shadowsocks server links', () => {
  const payload = Buffer.from('aes-128-gcm:password@ss.example:8388').toString('base64');
  assert.deepEqual(parseSupportedSubscription(`ss://${payload}`), [
    { type: 'ss', server: 'ss.example', port: 8388 },
  ]);
});

test('accepts the additional URI protocols supported by the Android importer', () => {
  const links = [
    'hysteria://h.example:443',
    'hysteria2://h2.example:443',
    'hy2://hy2.example:443',
    'tuic://tuic.example:443',
    'anytls://anytls.example:443',
    'wireguard://wg.example:51820',
    'wg://wg-alias.example:51820',
    'tt://tt.example:443',
    'socks4://socks4.example:1080',
    'socks5h://socks5h.example:1080',
    'https://proxy.example:443',
  ].join('\\n');
  assert.equal(parseSupportedSubscription(links).length, 11);
});

test('accepts JSON WireGuard outbounds with peers', () => {
  assert.deepEqual(
    parseSupportedSubscription(JSON.stringify({
      outbounds: [{
        type: 'wireguard',
        peers: [{ address: 'wg.example:51820' }],
      }],
    })),
    [{ type: 'wireguard', server: 'wireguard-peer', port: 1 }],
  );
});

test('accepts multiple supported server links and rejects unsupported protocols', () => {
  assert.equal(
    parseSupportedSubscription(
      'vless://11111111-1111-4111-8111-111111111111@vless.example:443\n' +
      'socks5://proxy.example:1080',
    ).length,
    2,
  );
  assert.throws(
    () => parseSupportedSubscription('wireguard://server.example:51820'),
    /Unsupported protocol/,
  );
});
