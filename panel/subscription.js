'use strict';

const allowedProxySchemes = new Set([
  'vless', 'vmess', 'trojan', 'ss', 'socks', 'socks5', 'socks5h', 'socks4', 'http', 'https',
  'hysteria', 'hysteria2', 'hy2', 'tuic', 'anytls', 'wireguard', 'wg', 'tt',
]);
const allowedJsonOutbounds = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http',
  'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard', 'trusttunnel', 'masque',
]);

function decodeSubscriptionText(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.includes('://') || text.startsWith('{') || text.startsWith('[')) return text;
  const compact = text.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return text;
  try {
    const decoded = Buffer.from(compact.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').trim();
    return decoded && (decoded.includes('://') || decoded.startsWith('{') || decoded.startsWith('[')) ? decoded : text;
  } catch { return text; }
}

function parseSupportedSubscription(raw) {
  const body = decodeSubscriptionText(raw);
  if (!body) throw new Error('Subscription is empty.');
  const links = [];
  const trimmed = body.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(trimmed); }
    catch { throw new Error('Subscription JSON is malformed.'); }
    const outbounds = Array.isArray(parsed) ? parsed : parsed.outbounds;
    if (!Array.isArray(outbounds) || outbounds.length === 0) {
      throw new Error('Subscription JSON must contain a non-empty outbounds list.');
    }
    const nonProxyTypes = new Set(['direct', 'block', 'dns', 'selector', 'urltest']);
    for (const item of outbounds) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('Subscription JSON contains an invalid outbound.');
      }
      const type = String(item.type || '').toLowerCase();
      if (nonProxyTypes.has(type)) continue;
      if (!allowedJsonOutbounds.has(type)) {
        throw new Error('Unsupported protocol "' + (type || 'unknown') + '". Remove unsupported outbounds before saving this plug.');
      }
      if (type === 'wireguard') {
        if (!Array.isArray(item.peers) || item.peers.length === 0) {
          throw new Error('WireGuard configuration has no peers.');
        }
        links.push({ type, server: 'wireguard-peer', port: 1 });
        continue;
      }
      links.push({
        type,
        server: String(item.server || ''),
        port: Number(item.server_port || item.port || 0)
      });
    }
  } else {
    const lines = body.split(/\r?\n/).map(line => line.trim())
      .filter(line => line && !line.startsWith('#'));
    for (const line of lines) {
      let u;
      try { u = new URL(line); }
      catch { throw new Error('Subscription contains an invalid profile line.'); }
      const scheme = u.protocol.slice(0, -1).toLowerCase();
      if (!allowedProxySchemes.has(scheme)) {
        throw new Error('Unsupported protocol "' + scheme + '". Only VLESS, VMess, Trojan, Shadowsocks, SOCKS/SOCKS5 and HTTP are accepted.');
      }

      if (['http', 'socks', 'socks5'].includes(scheme) &&
          (!u.hostname || (scheme !== 'http' && !u.port) ||
           (u.pathname !== '' && u.pathname !== '/') || u.search)) {
        throw new Error('HTTP and SOCKS proxy profiles must use a host and valid port, without a path or query.');
      }

      let server = u.hostname;
      const port = Number(u.port) || (scheme === 'http' ? 80 : 0);
      if (scheme === 'vmess' && !u.port) {
        const payload = line.slice(line.indexOf('://') + 3).split('#')[0].split('?')[0];
        try {
          const decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
          const config = JSON.parse(decoded);
          server = String(config.add || config.server || '');
          links.push({ type: scheme, server, port: Number(config.port || 0) });
          continue;
        } catch {
          throw new Error('VMess profile is not valid base64 JSON.');
        }
      } else if (scheme === 'ss' && !u.port) {
        const payload = line.slice(line.indexOf('://') + 3).split('#')[0].split('?')[0];
        let decoded;
        try {
          decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        } catch {
          throw new Error('Shadowsocks profile is not valid base64.');
        }
        const match = decoded.match(/@(?:\[([^\]]+)\]|([^:@]+)):(\d+)$/);
        if (!match) throw new Error('Shadowsocks profile is not a supported base64 server link.');
        server = match[1] || match[2];
        links.push({ type: scheme, server, port: Number(match[3]) });
        continue;
      }
      links.push({ type: scheme, server, port });
    }
  }

  if (!links.length) throw new Error('Subscription contains no supported proxy profiles.');
  for (const item of links) {
    if (!item.server || !Number.isInteger(item.port) || item.port < 1 || item.port > 65535) {
      throw new Error('Subscription contains an invalid server address or port.');
    }
  }
  return links;
}

async function validatePlugSubscription(value) {
  const input = String(value || '').trim();
  if (!input) throw new Error('Paste a subscription URL or supported configuration before saving this plug.');

  // HTTP is accepted only as a direct proxy profile, never as a subscription download.
  if (/^http:\/\//i.test(input)) {
    const profiles = parseSupportedSubscription(input);
    return { profileCount: profiles.length, reachableCount: null, sourceUrl: null, validation: 'profile_format_only' };
  }

  if (/^https:\/\//i.test(input)) {
    const sourceUrl = new URL(input);
    if (sourceUrl.username || sourceUrl.password) throw new Error('Do not put credentials in the subscription URL.');
    if (!sourceUrl.hostname || sourceUrl.hostname.length > 253) throw new Error('Invalid subscription hostname.');
    return { profileCount: null, reachableCount: null, sourceUrl: sourceUrl.toString(), validation: 'https_url_format_only' };
  }

  const profiles = parseSupportedSubscription(input);
  return { profileCount: profiles.length, reachableCount: null, sourceUrl: null, validation: 'profile_format_only' };
}

module.exports = { decodeSubscriptionText, parseSupportedSubscription, validatePlugSubscription };
