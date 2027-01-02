'use strict';

const express = require('express');
const path = require('path');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const net = require('net');
const dns = require('dns').promises;
const https = require('https');
const crypto = require('crypto');
const { createClient } = require('@libsql/client');
const { validatePlugSubscription, parseSupportedSubscription } = require('./subscription');
const { counterDelta, heartbeatIsRecent } = require('./telemetry');

const app = express();

const {
  JWT_SECRET, TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, ADMIN_USERNAME, ADMIN_PASSWORD
} = process.env;

if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');
if (!TURSO_DATABASE_URL || !TURSO_AUTH_TOKEN) throw new Error('Turso database settings are required.');
if (!ADMIN_USERNAME || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD (12+ characters).');

const db = createClient({ url: TURSO_DATABASE_URL, authToken: TURSO_AUTH_TOKEN });

app.disable('x-powered-by');
app.use(cors({ methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'], allowedHeaders: ['Content-Type','Authorization'] }));
app.use(express.json({ limit: '2mb' }));

const updateManifest = require('./update.json');
app.get('/api/client/update', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(updateManifest);
});

const protocols = ['VLESS','VMess','Trojan','Shadowsocks','SOCKS','HTTP'];
const heartbeatWindowSeconds = 90;

async function run(sql, args = []) { return db.execute({ sql, args }); }

async function initDb() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
    `CREATE TABLE IF NOT EXISTS servers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, network TEXT DEFAULT 'all', protocol TEXT DEFAULT 'VLESS', config TEXT DEFAULT '', subscription_url TEXT DEFAULT '', status TEXT DEFAULT 'up', created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS resellers (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, allowed_networks TEXT DEFAULT 'all', daily_target INTEGER DEFAULT 50, monthly_target INTEGER DEFAULT 600, status TEXT DEFAULT 'active', created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS plugs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, network TEXT DEFAULT 'all', host_network TEXT DEFAULT 'all', data_limit_gb REAL DEFAULT 0, config TEXT DEFAULT '', active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT UNIQUE NOT NULL, nickname TEXT DEFAULT '', reseller_id INTEGER, plug_id INTEGER, network TEXT DEFAULT 'all', host_network TEXT DEFAULT 'all', plan_name TEXT DEFAULT '', days_left INTEGER DEFAULT 0, data_limit_gb REAL DEFAULT 0, data_used_gb REAL DEFAULT 0, last_down_mb REAL DEFAULT 0, last_up_mb REAL DEFAULT 0, expires_at TEXT, status TEXT DEFAULT 'active', plug_pin TEXT DEFAULT '', last_seen TEXT DEFAULT CURRENT_TIMESTAMP, tunnel_connected INTEGER DEFAULT 0, traffic_available INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS client_plugs (client_id INTEGER NOT NULL, plug_id INTEGER NOT NULL, PRIMARY KEY (client_id, plug_id))`,
    `CREATE TABLE IF NOT EXISTS reseller_plugs (reseller_id INTEGER NOT NULL, plug_id INTEGER NOT NULL, allowed INTEGER DEFAULT 1, PRIMARY KEY (reseller_id, plug_id))`,
    `CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, reseller_id INTEGER, device_id TEXT, plug_name TEXT, action TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS announcements (id INTEGER PRIMARY KEY AUTOINCREMENT, reseller_id INTEGER, title TEXT, body TEXT, date TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS client_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS blocked_devices (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, reason TEXT DEFAULT '', active INTEGER DEFAULT 1, previous_status TEXT, blocked_at TEXT DEFAULT CURRENT_TIMESTAMP, unblocked_at TEXT, blocked_by TEXT DEFAULT 'admin')`,
    `CREATE TABLE IF NOT EXISTS trial_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, plug_id INTEGER NOT NULL, network TEXT NOT NULL, duration_seconds INTEGER NOT NULL, expires_at TEXT NOT NULL, status TEXT DEFAULT 'unused', redeemed_at TEXT, redeemed_device_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`
  ];
  for (const sql of statements) await run(sql);

  // Backward-compatible migrations for existing server tables.
  // ALTER TABLE adds missing columns without deleting or replacing existing rows.
  for (const [column, definition] of [
    ['protocol', "TEXT DEFAULT 'VLESS'"],
    ['config', "TEXT DEFAULT ''"]
  ]) {
    try { await run(`ALTER TABLE servers ADD COLUMN ${column} ${definition}`); }
    catch (e) {
      const message = String(e.message || '').toLowerCase();
      if (!message.includes('duplicate column')) throw e;
    }
  }

  try { await run("ALTER TABLE plugs ADD COLUMN config TEXT DEFAULT ''"); }
  catch (e) { if (!String(e.message).toLowerCase().includes('duplicate column')) throw e; }
  try { await run("ALTER TABLE clients ADD COLUMN plug_pin TEXT DEFAULT ''"); }
  catch (e) { if (!String(e.message).toLowerCase().includes('duplicate column')) throw e; }
  try { await run("ALTER TABLE announcements ADD COLUMN expires_at TEXT"); }
  catch (e) { if (!String(e.message).toLowerCase().includes('duplicate column')) throw e; }
  await run("UPDATE announcements SET expires_at=datetime(date, '+5 hours') WHERE expires_at IS NULL");
  for (const [table, column, definition] of [
    ['resellers','daily_target','INTEGER DEFAULT 50'],
    ['resellers','monthly_target','INTEGER DEFAULT 600'],
    ['clients','last_down_mb','REAL DEFAULT 0'],
    ['clients','last_up_mb','REAL DEFAULT 0'],
    ['clients','tunnel_connected','INTEGER DEFAULT 0'],
    ['clients','traffic_available','INTEGER DEFAULT 0']
  ]) {
    try { await run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`); }
    catch (e) { if (!String(e.message).toLowerCase().includes('duplicate column')) throw e; }
  }

  for (const [column, definition] of [
    ['import_deadline_at', 'TEXT'],
    ['access_duration_seconds', 'INTEGER DEFAULT 0'],
    ['data_limit_mb', 'REAL DEFAULT 0'],
    ['data_limit_gb', 'REAL DEFAULT 0'],
    ['max_devices', 'INTEGER DEFAULT 1']
  ]) {
    try { await run(`ALTER TABLE trial_codes ADD COLUMN ${column} ${definition}`); }
    catch (e) { if (!String(e.message).toLowerCase().includes('duplicate column')) throw e; }
  }
  // Preserve existing codes: their original expiry remains the import deadline,
  // and their original duration becomes the post-redemption access duration.
  await run("UPDATE trial_codes SET import_deadline_at=expires_at WHERE import_deadline_at IS NULL");
  await run("UPDATE trial_codes SET access_duration_seconds=duration_seconds WHERE access_duration_seconds IS NULL OR access_duration_seconds=0");
  await run(`CREATE TABLE IF NOT EXISTS trial_code_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trial_code_id INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    redeemed_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(trial_code_id, device_id)
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_trial_code_devices_code ON trial_code_devices(trial_code_id)');
  await run('CREATE UNIQUE INDEX IF NOT EXISTS idx_blocked_devices_active ON blocked_devices(device_id) WHERE active=1');
  await run('CREATE INDEX IF NOT EXISTS idx_blocked_devices_active_time ON blocked_devices(active,blocked_at DESC)');
  // Preserve devices redeemed by older single-device trial codes.
  await run(`INSERT OR IGNORE INTO trial_code_devices (trial_code_id,device_id,redeemed_at)
    SELECT id,redeemed_device_id,COALESCE(redeemed_at,created_at,CURRENT_TIMESTAMP)
    FROM trial_codes WHERE redeemed_device_id IS NOT NULL AND TRIM(redeemed_device_id)<>''`);

  // Query indexes for high-volume customer traffic (profile, heartbeat, reseller and expiry lookups).
  // CREATE INDEX IF NOT EXISTS is safe for existing databases and preserves all customer rows.
  for (const sql of [
    'CREATE INDEX IF NOT EXISTS idx_clients_reseller_status ON clients(reseller_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_clients_status_last_seen ON clients(status, last_seen)',
    'CREATE INDEX IF NOT EXISTS idx_client_plugs_plug_client ON client_plugs(plug_id, client_id)',
    'CREATE INDEX IF NOT EXISTS idx_history_reseller_id ON history(reseller_id, id DESC)',
    'CREATE INDEX IF NOT EXISTS idx_announcements_expiry ON announcements(expires_at)',
    'CREATE INDEX IF NOT EXISTS idx_trial_codes_status_deadline ON trial_codes(status, import_deadline_at)'
  ]) await run(sql);

  // Default social links are safe to override from the admin panel.
  await run("INSERT OR IGNORE INTO settings (key,value) VALUES ('social_group_link','')");
  await run("INSERT OR IGNORE INTO settings (key,value) VALUES ('social_channel_link',?)", ['https://whatsapp.com/channel/0029VbEfPIoElagsKajjIe3M']);

  const existing = await run("SELECT value FROM settings WHERE key='admin_hash'");
  if (!existing.rows.length) {
    await run("INSERT OR REPLACE INTO settings (key,value) VALUES ('admin_user',?)", [ADMIN_USERNAME]);
    await run("INSERT OR REPLACE INTO settings (key,value) VALUES ('admin_hash',?)", [bcrypt.hashSync(ADMIN_PASSWORD, 12)]);
  }
}

const ready = initDb();
app.use(async (req, res, next) => {
  try { await ready; next(); }
  catch (error) { console.error('Database initialization error:', error); res.status(503).json({ error: 'Database unavailable' }); }
});

function textValue(value, max = 200) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  return cleaned.length > 0 && cleaned.length <= max ? cleaned : '';
}
function deviceValid(value) { return Boolean(textValue(value, 200) && /^[A-Za-z0-9._:-]+$/.test(value.trim())); }
function token(req) { const header = req.headers.authorization || ''; return header.replace(/^Bearer\s+/i, '').trim(); }

function auth(role) {
  return (req, res, next) => {
    try {
      const payload = jwt.verify(token(req), JWT_SECRET);
      if (payload.role !== role) return res.status(403).json({ error: 'Access denied' });
      if (role === 'reseller') req.resellerId = Number(payload.id);
      next();
    } catch { return res.status(401).json({ error: 'Unauthorized' }); }
  };
}
const admin = auth('admin');

function expiry(days) { const d = new Date(); d.setDate(d.getDate() + Number(days)); return d.toISOString(); }
function remainingDays(expiresAt) {
  if (!expiresAt) return 0;
  const t = new Date(expiresAt).getTime();
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.ceil((t - Date.now()) / 86400000));
}
function generatePin() { return String(Math.floor(1000 + Math.random() * 9000)); }


async function resellerActive(id) {
  const result = await run('SELECT * FROM resellers WHERE id=?', [id]);
  const r = result.rows[0];
  return r && r.status === 'active' ? r : null;
}
async function getClientPlugs(id) {
  const result = await run(`SELECT p.* FROM client_plugs cp JOIN plugs p ON p.id=cp.plug_id WHERE cp.client_id=? AND p.active=1 ORDER BY p.id`, [id]);
  return result.rows;
}
function networkAllowed(allowedNetworks, plugNetwork) {
  const allowed = String(allowedNetworks || 'all').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
  const actual = String(plugNetwork || 'all').trim().toLowerCase();
  if (allowed.includes('all')) return true;
  if (actual === 'all') return false;
  return allowed.includes(actual);
}
async function canUsePlug(resellerId, plugId) {
  const result = await run(
    `SELECT rp.allowed,r.allowed_networks,p.network
     FROM reseller_plugs rp
     JOIN resellers r ON r.id=rp.reseller_id
     JOIN plugs p ON p.id=rp.plug_id
     WHERE rp.reseller_id=? AND rp.plug_id=? AND p.active=1`,
    [resellerId, plugId]
  );
  const assignment = result.rows[0];
  return Boolean(assignment && Number(assignment.allowed) === 1 &&
    networkAllowed(assignment.allowed_networks, assignment.network));
}
async function logAction(resellerId, deviceId, plugName, action) {
  await run(`INSERT INTO history (reseller_id,device_id,plug_name,action) VALUES (?,?,?,?)`, [resellerId || null, deviceId, plugName, action]);
}
async function deviceBlock(deviceId) {
  const result = await run('SELECT * FROM blocked_devices WHERE device_id=? AND active=1 ORDER BY id DESC LIMIT 1', [deviceId]);
  return result.rows[0] || null;
}

app.get('/', (req, res) => res.status(200).type('text/plain').send('FS VPN Running'));
app.get(['/admin', '/admin/'], (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get(['/reseller', '/reseller/'], (req, res) => res.sendFile(path.join(__dirname, 'index.html')));app.post('/api/admin/login', async (req, res) => {
  const username = String(req.body.username || '');
  const password = String(req.body.password || '');
  const userResult = await run("SELECT value FROM settings WHERE key='admin_user'");
  const hashResult = await run("SELECT value FROM settings WHERE key='admin_hash'");
  const storedHash = hashResult.rows[0]?.value;
  if (username !== userResult.rows[0]?.value || !storedHash || !bcrypt.compareSync(password, storedHash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  res.json({ token: jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '12h' }) });
});

app.post('/api/reseller/login', async (req, res) => {
  const username = String(req.body.username || '');
  const password = String(req.body.password || '');
  const result = await run('SELECT * FROM resellers WHERE username=?', [username]);
  const reseller = result.rows[0];
  if (!reseller || reseller.status !== 'active' || !bcrypt.compareSync(password, reseller.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials or blocked account' });
  }
  res.json({
    token: jwt.sign({ role: 'reseller', id: Number(reseller.id) }, JWT_SECRET, { expiresIn: '12h' }),
    reseller_id: reseller.id, username: reseller.username
  });
});

app.post('/api/admin/change-password', admin, async (req, res) => {
  const password = String(req.body.new_password || '');
  if (password.length < 12) return res.status(400).json({ error: 'Password must be 12 characters or longer' });
  await run("UPDATE settings SET value=? WHERE key='admin_hash'", [bcrypt.hashSync(password, 12)]);
  res.json({ ok: true });
});

function validWhatsAppLink(value, kind) {
  if (typeof value !== 'string') return false;
  const raw = value.trim();
  if (!raw) return true;
  let parsed;
  try { parsed = new URL(raw); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (kind === 'group') {
    return host === 'chat.whatsapp.com' &&
      parsed.pathname.length > 1;
  }
  return (host === 'whatsapp.com' || host === 'www.whatsapp.com') &&
    parsed.pathname.startsWith('/channel/') && parsed.pathname.length > 9;
}

async function readSocialLinks() {
  const result = await run("SELECT key,value FROM settings WHERE key IN ('social_group_link','social_channel_link')");
  const values = Object.fromEntries(result.rows.map(row => [row.key, row.value]));
  return {
    group_link: String(values.social_group_link || ''),
    channel_link: String(values.social_channel_link || '')
  };
}

app.get('/api/client/social-links', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await readSocialLinks());
});
app.get('/api/admin/social-links', admin, async (_req, res) => {
  res.json(await readSocialLinks());
});
app.put('/api/admin/social-links', admin, async (req, res) => {
  const group = String(req.body.group_link || '').trim();
  const channel = String(req.body.channel_link || '').trim();
  if (!validWhatsAppLink(group, 'group')) {
    return res.status(400).json({ error: 'Enter a valid HTTPS WhatsApp group invite link, or leave it empty.' });
  }
  if (!validWhatsAppLink(channel, 'channel')) {
    return res.status(400).json({ error: 'Enter a valid HTTPS WhatsApp Channel link, or leave it empty.' });
  }
  await run("UPDATE settings SET value=? WHERE key='social_group_link'", [group]);
  await run("UPDATE settings SET value=? WHERE key='social_channel_link'", [channel]);
  res.set('Cache-Control', 'no-store').json({ ok: true, ...(await readSocialLinks()) });
});

app.get('/api/admin/servers', admin, async (req, res) => {
  const result = await run('SELECT * FROM servers ORDER BY id DESC');
  res.json(result.rows);
});
app.post('/api/admin/servers', admin, async (req, res) => {
  const body = req.body;
  const name = textValue(body.name, 120);
  if (!name) return res.status(400).json({ error: 'Server name required' });
  const protocol = protocols.find(item => item.toLowerCase() === String(body.protocol || 'VLESS').toLowerCase());
  if (!protocol) return res.status(400).json({ error: 'Unsupported protocol' });
  const result = await run(`INSERT INTO servers (name,network,protocol,config,subscription_url,status) VALUES (?,?,?,?,?,?)`,
    [name, body.network || 'all', protocol, String(body.config || ''), String(body.subscription_url || ''), body.status === 'down' ? 'down' : 'up']);
  res.json({ id: Number(result.lastInsertRowid) });
});
app.put('/api/admin/servers/:id', admin, async (req, res) => {
  const result = await run('SELECT * FROM servers WHERE id=?', [req.params.id]);
  const old = result.rows[0];
  if (!old) return res.status(404).json({ error: 'Server not found' });
  const body = req.body;
  const protocol = body.protocol ? protocols.find(item => item.toLowerCase() === String(body.protocol).toLowerCase()) : old.protocol;
  if (!protocol) return res.status(400).json({ error: 'Unsupported protocol' });
  await run(`UPDATE servers SET name=?,network=?,protocol=?,config=?,subscription_url=?,status=? WHERE id=?`,
    [body.name ?? old.name, body.network ?? old.network, protocol, body.config ?? old.config, body.subscription_url ?? old.subscription_url, body.status ?? old.status, old.id]);
  res.json({ ok: true });
});
app.delete('/api/admin/servers/:id', admin, async (req, res) => {
  await run('DELETE FROM servers WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});
function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family === 6) {
    const value = address.toLowerCase();
    return (value.startsWith('2') || value.startsWith('3')) &&
      !value.startsWith('2001:db8:');
  }
  return false;
}

async function resolvePublicHost(host) {
  const family = net.isIP(host);
  const records = family
    ? [{ address: host, family }]
    : await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(record => !isPublicAddress(record.address))) {
    throw new Error('Server hostname did not resolve exclusively to public IP addresses.');
  }
  return records[0];
}

async function downloadHealthSubscription(sourceUrl) {
  const parsed = new URL(sourceUrl);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Subscription health checks require a public HTTPS URL without embedded credentials.');
  }
  const resolved = await resolvePublicHost(parsed.hostname);
  return new Promise((resolve, reject) => {
    const request = https.request({
      protocol: 'https:',
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      servername: parsed.hostname,
      lookup: (_hostname, _options, callback) =>
        callback(null, resolved.address, resolved.family)
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Subscription endpoint returned HTTP ' + response.statusCode + '.'));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          request.destroy(new Error('Subscription response exceeds the 2 MB health-check limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          resolve(parseSupportedSubscription(Buffer.concat(chunks).toString('utf8')));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.setTimeout(5000, () => request.destroy(new Error('Subscription endpoint timed out.')));
    request.on('error', reject);
    request.end();
  });
}

async function probeTcpProfile(profile) {
  try {
    const resolved = await resolvePublicHost(profile.server);
    return await new Promise(resolve => {
      const started = Date.now();
      const socket = net.createConnection({
        host: resolved.address,
        port: profile.port,
        family: resolved.family
      });
      let finished = false;
      const finish = value => {
        if (finished) return;
        finished = true;
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(2500, () => finish(null));
      socket.once('connect', () => finish(Date.now() - started));
      socket.once('error', () => finish(null));
    });
  } catch {
    return null;
  }
}

async function probeServerHealth(server) {
  const base = {
    id: Number(server.id),
    name: server.name,
    network: server.network,
    status: server.status,
    protocol: server.protocol,
    latency_ms: null,
    reachable_profiles: 0,
    profiles_tested: 0
  };
  const source = String(server.subscription_url || '').trim();
  if (!source) return { ...base, health_status: 'not_configured', health_message: 'Add an HTTPS subscription URL or supported server profile configuration.' };

  try {
    const profiles = /^https:\/\//i.test(source)
      ? await downloadHealthSubscription(source)
      : parseSupportedSubscription(source);
    const candidates = profiles.slice(0, 3);
    const results = await Promise.all(candidates.map(probeTcpProfile));
    const successful = results.filter(value => Number.isFinite(value));
    return {
      ...base,
      health_status: successful.length ? 'reachable' : 'unreachable',
      latency_ms: successful.length ? Math.min(...successful) : null,
      reachable_profiles: successful.length,
      profiles_tested: candidates.length,
      health_message: successful.length
        ? 'At least one configured server TCP port accepted a connection.'
        : 'No tested server TCP port accepted a connection.'
    };
  } catch (error) {
    return {
      ...base,
      health_status: 'check_error',
      health_message: String(error.message || 'Server health check failed.').slice(0, 180)
    };
  }
}

app.get('/api/admin/servers/health', admin, async (req, res) => {
  const result = await run('SELECT id,name,network,status,protocol,subscription_url FROM servers ORDER BY id DESC');
  const servers = [];
  for (let i = 0; i < result.rows.length; i += 8) {
    const batch = await Promise.all(result.rows.slice(i, i + 8).map(probeServerHealth));
    servers.push(...batch);
  }
  res.set('Cache-Control', 'no-store').json({ checked_at: new Date().toISOString(), servers });
});

app.get('/api/admin/resellers', admin, async (req, res) => {
  const result = await run(`SELECT r.*,
    (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id) AS clients_count,
    (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id AND c.status='active' AND c.expires_at>?) AS active_clients,
    (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id AND c.status='active' AND c.expires_at>? AND c.tunnel_connected=1 AND c.last_seen>=datetime('now','-${heartbeatWindowSeconds} seconds')) AS online_clients,
    (SELECT COALESCE(SUM(c.data_used_gb),0) FROM clients c WHERE c.reseller_id=r.id) AS total_data_used
    FROM resellers r ORDER BY r.id DESC`, [new Date().toISOString(), new Date().toISOString()]);
  res.json(result.rows);
});
app.post('/api/admin/resellers', admin, async (req, res) => {
  const body = req.body;
  const username = textValue(body.username, 80);
  const password = String(body.password || '');
  const plugIds = Array.isArray(body.plug_ids) ? [...new Set(body.plug_ids.map(Number))] : [];
  if (!username || password.length < 8) return res.status(400).json({ error: 'Username and password (8+ characters) required' });
  if (plugIds.some(id => !Number.isInteger(id) || id <= 0)) return res.status(400).json({ error: 'Invalid plug selection' });

  // Validate every selected plug before creating the reseller row. This prevents
  // a bad selection from leaving an orphaned reseller account behind.
  if (plugIds.length) {
    const valid = await run(
      `SELECT id FROM plugs WHERE active=1 AND id IN (${plugIds.map(() => '?').join(',')})`,
      plugIds
    );
    if (valid.rows.length !== plugIds.length) {
      return res.status(400).json({ error: 'One or more selected plugs are unavailable' });
    }
  }

  let resellerId = null;
  try {
    const result = await run('INSERT INTO resellers (username,password_hash,allowed_networks) VALUES (?,?,?)',
      [username, bcrypt.hashSync(password, 12), body.allowed_networks || 'all']);
    resellerId = Number(result.lastInsertRowid);
    for (const plugId of plugIds) {
      await run('INSERT INTO reseller_plugs (reseller_id,plug_id,allowed) VALUES (?,?,1)', [resellerId, plugId]);
    }
    return res.json({ id: resellerId });
  } catch {
    // Best-effort rollback if an association insert fails after account creation.
    if (resellerId !== null) {
      try { await run('DELETE FROM reseller_plugs WHERE reseller_id=?', [resellerId]); } catch {}
      try { await run('DELETE FROM resellers WHERE id=?', [resellerId]); } catch {}
    }
    return res.status(400).json({ error: 'Could not create reseller; username may exist' });
  }
});
app.put('/api/admin/resellers/:id', admin, async (req, res) => {
  const result = await run('SELECT * FROM resellers WHERE id=?', [req.params.id]);
  const old = result.rows[0];
  if (!old) return res.status(404).json({ error: 'Reseller not found' });
  const body = req.body;
  if (body.status !== undefined && !['active','blocked'].includes(body.status)) return res.status(400).json({ error: 'Invalid reseller status' });
  if (body.password !== undefined && String(body.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  const username = body.username === undefined ? old.username : textValue(body.username, 80);
  if (!username) return res.status(400).json({ error: 'Username must be 1–80 characters' });
  const dailyTarget = body.daily_target === undefined ? Number(old.daily_target || 0) : Number(body.daily_target);
  const monthlyTarget = body.monthly_target === undefined ? Number(old.monthly_target || 0) : Number(body.monthly_target);
  if (!Number.isInteger(dailyTarget) || dailyTarget < 0 || dailyTarget > 100000 ||
      !Number.isInteger(monthlyTarget) || monthlyTarget < 0 || monthlyTarget > 1000000) {
    return res.status(400).json({ error: 'Invalid daily or monthly target' });
  }
  const allowedNetworks = body.allowed_networks === undefined ? old.allowed_networks : textValue(body.allowed_networks, 160);
  if (!allowedNetworks) return res.status(400).json({ error: 'Invalid allowed networks' });
  const plugIds = body.plug_ids === undefined ? null : (Array.isArray(body.plug_ids) ? [...new Set(body.plug_ids.map(Number))] : []);
  if (plugIds && plugIds.some(id => !Number.isInteger(id) || id <= 0)) return res.status(400).json({ error: 'Invalid plug selection' });
  if (plugIds) {
    const valid = await run(`SELECT id FROM plugs WHERE active=1 AND id IN (${plugIds.length ? plugIds.map(() => '?').join(',') : 'NULL'})`, plugIds);
    if (valid.rows.length !== plugIds.length) return res.status(400).json({ error: 'One or more selected plugs are unavailable' });
  }
  try {
    await run('UPDATE resellers SET username=?,status=?,allowed_networks=?,daily_target=?,monthly_target=? WHERE id=?',
      [username, body.status ?? old.status, allowedNetworks, dailyTarget, monthlyTarget, old.id]);
  } catch (error) {
    if (String(error.message || '').toLowerCase().includes('unique')) return res.status(409).json({ error: 'That reseller username is already in use' });
    throw error;
  }
  if (body.password) await run('UPDATE resellers SET password_hash=? WHERE id=?', [bcrypt.hashSync(String(body.password), 12), old.id]);
  if (plugIds) {
    await run('DELETE FROM reseller_plugs WHERE reseller_id=?', [old.id]);
    for (const plugId of plugIds) await run('INSERT INTO reseller_plugs (reseller_id,plug_id,allowed) VALUES (?,?,1)', [old.id, plugId]);
  }
  await logAction(old.id, old.username, 'reseller', 'reseller_account_updated');
  res.json({ ok: true });
});
app.delete('/api/admin/resellers/:id', admin, async (req, res) => {
  await run('UPDATE clients SET reseller_id=NULL WHERE reseller_id=?', [req.params.id]);
  await run('UPDATE history SET reseller_id=NULL WHERE reseller_id=?', [req.params.id]);
  await run('DELETE FROM reseller_plugs WHERE reseller_id=?', [req.params.id]);
  await run('DELETE FROM resellers WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});
app.get('/api/admin/resellers/:id/plugs', admin, async (req, res) => {
  const result = await run(`SELECT p.*, COALESCE(rp.allowed,0) AS allowed FROM plugs p LEFT JOIN reseller_plugs rp ON rp.plug_id=p.id AND rp.reseller_id=? ORDER BY p.id DESC`, [req.params.id]);
  res.json(result.rows);
});
app.put('/api/admin/resellers/:id/plugs/:plugId', admin, async (req, res) => {
  const allowed = req.body.allowed ? 1 : 0;
  await run(`INSERT INTO reseller_plugs (reseller_id,plug_id,allowed) VALUES (?,?,?) ON CONFLICT(reseller_id,plug_id) DO UPDATE SET allowed=excluded.allowed`,
    [req.params.id, req.params.plugId, allowed]);
  res.json({ ok: true });
});app.post('/api/admin/trial-codes', admin, async (req, res) => {
  const plugId = Number(req.body.plug_id);
  const network = String(req.body.network || '').trim();
  const days = Number(req.body.days || 0);
  const hours = Number(req.body.hours || 0);
  const quantity = Number(req.body.quantity || 1);
  const importHours = Number(req.body.import_hours ?? 24);
  const importMinutes = Number(req.body.import_minutes || 0);
  const dataLimitMb = Number(req.body.data_limit_mb || 0);
  const dataLimitGb = Number(req.body.data_limit_gb || 0);
  const maxDevices = Number(req.body.max_devices || 1);
  const allowedNetworks = ['Cell C', 'Vodacom', 'MTN', 'Telkom', 'Rain'];
  if (!Number.isInteger(plugId) || plugId <= 0 ||
      !allowedNetworks.includes(network) ||
      !Number.isInteger(days) || days < 0 || days > 30 ||
      !Number.isInteger(hours) || hours < 0 || hours > 23 ||
      days * 24 + hours < 1 ||
      !Number.isInteger(quantity) || quantity < 1 || quantity > 100 ||
      !Number.isInteger(importHours) || importHours < 0 || importHours > 168 ||
      !Number.isInteger(importMinutes) || importMinutes < 0 || importMinutes > 59 ||
      importHours * 60 + importMinutes < 1 ||
      !Number.isFinite(dataLimitMb) || dataLimitMb < 0 || dataLimitMb > 1048576 ||
      !Number.isFinite(dataLimitGb) || dataLimitGb < 0 || dataLimitGb > 1024 ||
      !Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 1000) {
    return res.status(400).json({ error: 'Choose a valid plug, network, access duration, import deadline, data limit, device limit and quantity.' });
  }
  const found = await run('SELECT * FROM plugs WHERE id=? AND active=1', [plugId]);
  const plug = found.rows[0];
  if (!plug || !String(plug.config || '').trim()) {
    return res.status(400).json({ error: 'The selected plug is missing or has no active VPN configuration.' });
  }
  if (String(plug.network || '').toLowerCase() !== 'all' &&
      String(plug.network || '').toLowerCase() !== network.toLowerCase()) {
    return res.status(400).json({ error: 'Selected network does not match this plug.' });
  }
  const durationSeconds = (days * 24 + hours) * 3600;
  const importDeadlineAt = new Date(Date.now() + (importHours * 60 + importMinutes) * 60000).toISOString();
  const codes = [];
  for (let i = 0; i < quantity; i++) {
    const code = crypto.randomBytes(6).toString('hex').toUpperCase();
    await run(
      'INSERT INTO trial_codes (code,plug_id,network,duration_seconds,expires_at,import_deadline_at,access_duration_seconds,data_limit_mb,data_limit_gb,max_devices,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [code, plugId, network, durationSeconds, importDeadlineAt, importDeadlineAt, durationSeconds, dataLimitMb, dataLimitGb, maxDevices, 'unused']
    );
    codes.push(code);
  }
  await logAction(null, 'admin', plug.name, 'trial_codes_created');
  res.json({ ok: true, codes, expires_at: importDeadlineAt, import_deadline_at: importDeadlineAt, duration_seconds: durationSeconds, max_devices: maxDevices });
});
app.get('/api/admin/trial-codes', admin, async (req, res) => {
  const result = await run(
    `SELECT t.id,t.code,t.plug_id,t.network,t.duration_seconds,t.expires_at,t.import_deadline_at,t.access_duration_seconds,t.data_limit_mb,t.data_limit_gb,t.max_devices,t.status,t.redeemed_at,t.redeemed_device_id,t.created_at,p.name AS plug_name,
       (SELECT COUNT(*) FROM trial_code_devices td WHERE td.trial_code_id=t.id) AS redeemed_count,
       (SELECT GROUP_CONCAT(device_id,'|') FROM trial_code_devices td WHERE td.trial_code_id=t.id) AS redeemed_device_ids
     FROM trial_codes t LEFT JOIN plugs p ON p.id=t.plug_id ORDER BY t.id DESC LIMIT 500`);
  const trialCodes = result.rows.map(t => ({ ...t, redeemed_devices: String(t.redeemed_device_ids || '').split('|').filter(Boolean).map(device_id => ({ device_id })) }));
  res.json({ ok: true, trial_codes: trialCodes });
});

app.post('/api/admin/trial-codes/:id/revoke', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid trial code ID.' });
  const result = await run("UPDATE trial_codes SET status='revoked' WHERE id=? AND status='unused' AND COALESCE(import_deadline_at,expires_at)>?",
    [id, new Date().toISOString()]);
  if (Number(result.rowsAffected || 0) !== 1) return res.status(409).json({ error: 'Only unused, unexpired codes can be revoked.' });
  res.json({ ok: true });
});

app.delete('/api/admin/trial-codes/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid trial code ID.' });
  const found = await run('SELECT id,code,status FROM trial_codes WHERE id=?', [id]);
  if (!found.rows.length) return res.status(404).json({ error: 'Trial code record not found.' });
  await run('DELETE FROM trial_codes WHERE id=?', [id]);
  await logAction(null, 'admin', found.rows[0].code, 'trial_code_record_deleted');
  res.json({ ok: true });
});

app.post('/api/client/redeem-trial', async (req, res) => {
  const deviceId = req.body.device_id || req.body.deviceId;
  const code = String(req.body.code || '').trim().toUpperCase();
  if (!deviceValid(deviceId) || !/^[A-F0-9]{12}$/.test(code)) {
    return res.status(400).json({ error: 'Enter a valid device ID and trial code.' });
  }
  if (await deviceBlock(deviceId)) return res.status(403).json({ error: 'This device ID is blocked by the administrator and cannot use FS VPN.' });
  const existing = await run('SELECT id FROM clients WHERE device_id=?', [deviceId]);
  if (existing.rows.length) return res.status(409).json({ error: 'This device already has an account. Contact support to change its subscription.' });
  const found = await run('SELECT * FROM trial_codes WHERE code=?', [code]);
  const trial = found.rows[0];
  if (!trial) return res.status(404).json({ error: 'Trial code not found.' });
  if (!['unused','redeemed'].includes(trial.status)) return res.status(409).json({ error: 'This trial code has been revoked or is unavailable.' });
  const now = new Date().toISOString();
  if (new Date(trial.import_deadline_at || trial.expires_at).getTime() <= Date.now()) return res.status(410).json({ error: 'This trial code has expired.' });
  const plugResult = await run('SELECT * FROM plugs WHERE id=? AND active=1', [trial.plug_id]);
  const plug = plugResult.rows[0];
  if (!plug || !String(plug.config || '').trim()) return res.status(409).json({ error: 'The trial subscription is currently unavailable.' });
  const maxDevices = Math.max(1, Number(trial.max_devices || 1));
  // Claim one unique device slot atomically; simultaneous requests cannot exceed the limit.
  let claimed;
  try {
    claimed = await run(`INSERT INTO trial_code_devices (trial_code_id,device_id,redeemed_at)
      SELECT id,?,? FROM trial_codes
      WHERE code=? AND status IN ('unused','redeemed')
        AND COALESCE(import_deadline_at,expires_at)>?
        AND (SELECT COUNT(*) FROM trial_code_devices WHERE trial_code_id=trial_codes.id)<COALESCE(max_devices,1)`,
      [deviceId, now, code, now]);
  } catch (error) {
    if (String(error.message || '').toLowerCase().includes('unique')) return res.status(409).json({ error: 'This device has already redeemed this trial code.' });
    throw error;
  }
  if (Number(claimed.rowsAffected || 0) !== 1) {
    const count = await run('SELECT COUNT(*) AS total FROM trial_code_devices WHERE trial_code_id=?', [trial.id]);
    const used = Number(count.rows[0]?.total || 0);
    return res.status(409).json({ error: used >= maxDevices ? 'All device slots for this trial code have been used.' : 'This trial code is no longer available. Refresh and try again.' });
  }
  let createdClientId = null;
  try {
    const accessDuration = Number(trial.access_duration_seconds || trial.duration_seconds);
    if (!Number.isFinite(accessDuration) || accessDuration <= 0) throw new Error('Trial code has an invalid access duration.');
    const expiresAt = new Date(Date.now() + accessDuration * 1000).toISOString();
    const daysLeft = remainingDays(expiresAt);
    const pin = generatePin();
    const inserted = await run(
      `INSERT INTO clients (device_id,nickname,reseller_id,plug_id,network,host_network,plan_name,days_left,data_limit_gb,data_used_gb,expires_at,status,plug_pin)
       VALUES (?, 'Trial', NULL, ?, ?, ?, ?, ?, ?, 0, ?, 'active', ?)`,
      [deviceId, plug.id, trial.network, plug.host_network || trial.network, plug.name, daysLeft, ((Number(trial.data_limit_gb || 0) + Number(trial.data_limit_mb || 0) / 1024) || Number(plug.data_limit_gb || 0)), expiresAt, pin]);
    createdClientId = Number(inserted.lastInsertRowid);
    await run('INSERT INTO client_plugs (client_id,plug_id) VALUES (?,?)', [createdClientId, plug.id]);
    await logAction(null, deviceId, plug.name, 'trial_redeemed');
    const usage = await run('SELECT COUNT(*) AS total FROM trial_code_devices WHERE trial_code_id=?', [trial.id]);
    const used = Number(usage.rows[0]?.total || 0);
    await run(`UPDATE trial_codes SET
      status=CASE WHEN ? >= COALESCE(max_devices,1) THEN 'redeemed' ELSE 'unused' END,
      redeemed_at=COALESCE(redeemed_at,?), redeemed_device_id=COALESCE(redeemed_device_id,?)
      WHERE id=?`, [used, now, deviceId, trial.id]);
    return res.json({ ok: true, expires_at: expiresAt, network: trial.network, plug_name: plug.name, devices_used: used, max_devices: maxDevices });
  } catch (error) {
    if (createdClientId !== null) {
      try { await run('DELETE FROM client_plugs WHERE client_id=?', [createdClientId]); } catch {}
      try { await run('DELETE FROM clients WHERE id=? AND device_id=?', [createdClientId, deviceId]); } catch {}
    }
    try { await run('DELETE FROM trial_code_devices WHERE trial_code_id=? AND device_id=?', [trial.id, deviceId]); } catch {}
    const remaining = await run('SELECT COUNT(*) AS total FROM trial_code_devices WHERE trial_code_id=?', [trial.id]);
    const remainingCount = Number(remaining.rows[0]?.total || 0);
    await run(`UPDATE trial_codes SET status=CASE WHEN ? >= COALESCE(max_devices,1) THEN 'redeemed' ELSE 'unused' END,
      redeemed_at=CASE WHEN ?=0 THEN NULL ELSE redeemed_at END,
      redeemed_device_id=CASE WHEN ?=0 THEN NULL ELSE redeemed_device_id END WHERE id=?`,
      [remainingCount, remainingCount, remainingCount, trial.id]);
    throw error;
  }
});

app.get('/api/admin/plugs', admin, async (req, res) => {
  const result = await run('SELECT * FROM plugs ORDER BY id DESC');
  res.json({ ok: true, plugs: result.rows });
});
app.post('/api/admin/plugs', admin, async (req, res) => {
  const body = req.body;
  const name = textValue(body.name);
  const dataLimitGB = Number(body.data_limit_gb || 0);
  if (!name) return res.status(400).json({ error: 'Plug name is required' });
  if (!Number.isFinite(dataLimitGB) || dataLimitGB < 0 || dataLimitGB > Number.MAX_SAFE_INTEGER) return res.status(400).json({ error: 'Enter a valid non-negative GB limit. Use 0 for unlimited.' });
  let validation;
  try { validation = await validatePlugSubscription(body.config); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const result = await run(`INSERT INTO plugs (name,network,host_network,data_limit_gb,config,active) VALUES (?,?,?,?,?,1)`,
    [name, body.network || 'all', body.host_network || 'all', dataLimitGB, String(body.config || '').trim()]);
  await logAction(null, 'admin', name, 'plug_created');
  res.json({ ok: true, id: Number(result.lastInsertRowid), validation });
});
app.put('/api/admin/plugs/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid plug ID' });
  const result = await run('SELECT * FROM plugs WHERE id=?', [id]);
  const old = result.rows[0];
  if (!old) return res.status(404).json({ error: 'Plug not found' });
  const body = req.body;
  const name = body.name !== undefined ? textValue(body.name) : old.name;
  const dataLimitGB = body.data_limit_gb !== undefined ? Number(body.data_limit_gb) : Number(old.data_limit_gb || 0);
  if (!name) return res.status(400).json({ error: 'Invalid plug name' });
  if (!Number.isFinite(dataLimitGB) || dataLimitGB < 0 || dataLimitGB > Number.MAX_SAFE_INTEGER) return res.status(400).json({ error: 'Enter a valid non-negative GB limit. Use 0 for unlimited.' });
  const active = body.active !== undefined ? (body.active ? 1 : 0) : Number(old.active);
  const config = body.config !== undefined ? String(body.config).trim() : old.config;
  if (config !== old.config || (active === 1 && Number(old.active) !== 1)) {
    try { await validatePlugSubscription(config); }
    catch (error) { return res.status(400).json({ error: error.message }); }
  }
  await run(`UPDATE plugs SET name=?,network=?,host_network=?,data_limit_gb=?,config=?,active=? WHERE id=?`,
    [name, body.network ?? old.network, body.host_network ?? old.host_network, dataLimitGB, config, active, id]);
  await logAction(null, 'admin', name, 'plug_updated');
  res.json({ ok: true });
});
app.delete('/api/admin/plugs/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid plug ID' });
  await run('DELETE FROM client_plugs WHERE plug_id=?', [id]);
  await run('DELETE FROM reseller_plugs WHERE plug_id=?', [id]);
  await run('DELETE FROM plugs WHERE id=?', [id]);
  await logAction(null, 'admin', String(id), 'plug_deleted');
  res.json({ ok: true });
});
app.get('/api/admin/plugs/:id/ping', admin, async (req, res) => {
  const found = await run('SELECT * FROM plugs WHERE id=?', [req.params.id]);
  const plug = found.rows[0];
  if (!plug) return res.status(404).json({ error: 'Plug not found' });
  res.json({ id: plug.id, name: plug.name, latency_ms: null, status: plug.config ? 'not_probed' : 'no_config' });
});

async function activate({ deviceId, nickname, resellerId = null, plugId, days, network = '', hostNetwork = '', dataLimitGB, allowExisting = false }) {
  if (!deviceValid(deviceId)) throw new Error('Invalid device ID');
  if (await deviceBlock(deviceId)) throw new Error('This device ID is blocked by the administrator and cannot use FS VPN.');
  plugId = Number(plugId);
  days = Number(days);
  if (!Number.isInteger(plugId) || plugId <= 0 || !Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('Invalid plug or activation period');
  }

  const plugResult = await run('SELECT * FROM plugs WHERE id=? AND active=1', [plugId]);
  const plug = plugResult.rows[0];
  if (!plug) throw new Error('Plug not found or inactive');
  if (!String(plug.config || '').trim()) {
    throw new Error('This plug has no VPN configuration yet. Ask the administrator to add its server configuration before activation.');
  }

  if (resellerId) {
    if (!(await resellerActive(resellerId))) throw new Error('Reseller account is inactive');
    if (!(await canUsePlug(resellerId, plugId))) throw new Error('You are not allowed to use this plug');
  }

  const existingResult = await run('SELECT * FROM clients WHERE device_id=?', [deviceId]);
  let client = existingResult.rows[0];

  if (client) {
    if (resellerId && Number(client.reseller_id || 0) !== Number(resellerId)) {
      throw new Error('This device ID is already assigned to another account. A second reseller cannot activate or take it over.');
    }
    if (!resellerId && client.reseller_id) {
      resellerId = Number(client.reseller_id);
    }
    allowExisting = true;
  }

  if (client && !allowExisting) throw new Error('This device already has an account');

  const requestedLimit = dataLimitGB === undefined || dataLimitGB === null || dataLimitGB === '' ? Number(plug.data_limit_gb || 0) : Number(dataLimitGB);
  if (!Number.isFinite(requestedLimit) || requestedLimit < 0) throw new Error('Invalid data limit');
  const expiresAt = expiry(days);
  const pin = (client && client.plug_pin) ? client.plug_pin : generatePin();

  if (client) {
    await run(
      `UPDATE clients SET nickname=?, reseller_id=?, plug_id=?, network=?, host_network=?,
       plan_name=?, days_left=?, data_limit_gb=?, data_used_gb=0, expires_at=?, status='active', plug_pin=?
       WHERE id=?`,
      [nickname || client.nickname || '', resellerId, plugId, network || plug.network || 'all',
       hostNetwork || plug.host_network || 'all', plug.name, days, requestedLimit,
       expiresAt, pin, client.id]
    );
    // Keep existing customer plug assignments when renewing; add the newly selected plug.
    await run('INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)', [client.id, plugId]);
    client = { ...client, expires_at: expiresAt, days_left: days, plug_id: plugId, plug_pin: pin };
    await logAction(resellerId, deviceId, plug.name, 'client_renewed');
  } else {
    let inserted;
    try {
      inserted = await run(
        `INSERT INTO clients (device_id,nickname,reseller_id,plug_id,network,host_network,plan_name,
         days_left,data_limit_gb,data_used_gb,expires_at,status,plug_pin) VALUES (?,?,?,?,?,?,?,?,?,0,?,'active',?)`,
        [deviceId, nickname || '', resellerId, plugId, network || plug.network || 'all',
         hostNetwork || plug.host_network || 'all', plug.name, days, requestedLimit, expiresAt, pin]
      );
    } catch (error) {
      if (String(error.message || '').toLowerCase().includes('unique')) {
        throw new Error('This device ID was activated by another request. Refresh the customer list before trying again.');
      }
      throw error;
    }
    client = { id: Number(inserted.lastInsertRowid), device_id: deviceId, expires_at: expiresAt, days_left: days, plug_pin: pin };
    await run('INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)', [client.id, plugId]);
    await logAction(resellerId, deviceId, plug.name, 'client_activated');
  }
  return client;
}

async function editClient(req, res, resellerScoped) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  const found = await run('SELECT * FROM clients WHERE id=?', [id]);
  const client = found.rows[0];
  if (!client) return res.status(404).json({ error: 'Client not found' });
  if (resellerScoped && Number(client.reseller_id) !== req.resellerId) return res.status(403).json({ error: 'Not your client' });

  const b = req.body;
  const sets = []; const args = [];
  const requestedDays = b.days_left !== undefined ? b.days_left : b.days;
  if (requestedDays !== undefined) {
    const days = Number(requestedDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) return res.status(400).json({ error: 'days must be a whole number from 0 to 365' });
    sets.push('days_left=?', 'expires_at=?');
    args.push(days, expiry(days));
    if (days === 0) {
      sets.push("status='expired'");
    } else if (client.status === 'expired') {
      sets.push("status='active'");
    }
  }
  if (b.nickname !== undefined) { sets.push('nickname=?'); args.push(textValue(b.nickname) || ''); }
  if (b.data_limit_gb !== undefined) {
    const lim = Number(b.data_limit_gb);
    if (!Number.isFinite(lim) || lim < 0) return res.status(400).json({ error: 'Invalid data limit' });
    sets.push('data_limit_gb=?'); args.push(lim);
  }
  if (b.status !== undefined) {
    if (!['active','blocked','expired'].includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
    sets.push('status=?'); args.push(b.status);
  }
  if (!sets.length) return res.json({ ok: true, unchanged: true });
  args.push(id);
  await run(`UPDATE clients SET ${sets.join(', ')} WHERE id=?`, args);
  await logAction(client.reseller_id, client.device_id, client.plan_name || '', 'client_edited');
  res.json({ ok: true });
}

app.patch('/api/admin/clients/:id', admin, (req, res) => editClient(req, res, false));
app.post('/api/reseller/change-password', auth('reseller'), async (req, res) => {
  const cur = String(req.body.current_password || '');
  const nxt = String(req.body.new_password || '');
  if (nxt.length < 8) return res.status(400).json({ error: 'New password 8+ chars' });
  const found = await run('SELECT * FROM resellers WHERE id=?', [req.resellerId]);
  const r = found.rows[0];
  if (!r || !bcrypt.compareSync(cur, r.password_hash)) return res.status(401).json({ error: 'Current password incorrect' });
  await run('UPDATE resellers SET password_hash=? WHERE id=?', [bcrypt.hashSync(nxt, 12), req.resellerId]);
  res.json({ ok: true });
});

app.get('/api/admin/blocked-devices', admin, async (_req, res) => {
  const result = await run(`SELECT b.*, c.nickname, c.plan_name, c.status AS client_status
    FROM blocked_devices b LEFT JOIN clients c ON c.device_id=b.device_id
    ORDER BY b.active DESC,b.blocked_at DESC LIMIT 500`);
  res.json({ ok: true, blocked_devices: result.rows });
});
app.post('/api/admin/blocked-devices', admin, async (req, res) => {
  const deviceId = String(req.body.device_id || req.body.deviceId || '').trim();
  const reason = textValue(String(req.body.reason || 'Blocked by administrator'), 300) || 'Blocked by administrator';
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Enter a valid device ID.' });
  if (await deviceBlock(deviceId)) return res.status(409).json({ error: 'This device ID is already blocked.' });
  const clientResult = await run('SELECT id,status FROM clients WHERE device_id=?', [deviceId]);
  const client = clientResult.rows[0] || null;
  await run(`INSERT INTO blocked_devices (device_id,reason,active,previous_status,blocked_at,unblocked_at,blocked_by)
    VALUES (?,?,1,?,CURRENT_TIMESTAMP,NULL,'admin')`, [deviceId, reason, client?.status || null]);
  if (client) await run(`UPDATE clients SET status='blocked',tunnel_connected=0,traffic_available=0 WHERE id=?`, [client.id]);
  await logAction(null, deviceId, reason, 'device_id_blocked');
  res.json({ ok: true, device_id: deviceId });
});
app.post('/api/admin/blocked-devices/:id/unblock', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid blocked-device record.' });
  const found = await run('SELECT * FROM blocked_devices WHERE id=? AND active=1', [id]);
  const record = found.rows[0];
  if (!record) return res.status(404).json({ error: 'Active block record not found.' });
  await run('UPDATE blocked_devices SET active=0,unblocked_at=CURRENT_TIMESTAMP WHERE id=?', [id]);
  if (record.previous_status && record.previous_status !== 'blocked') {
    await run("UPDATE clients SET status=?,tunnel_connected=0 WHERE device_id=? AND status='blocked'", [record.previous_status, record.device_id]);
  }
  await logAction(null, record.device_id, record.reason || '', 'device_id_unblocked');
  res.json({ ok: true, device_id: record.device_id });
});
app.get('/api/admin/clients', admin, async (req, res) => {
  const result = await run(`SELECT c.*, r.username AS reseller_username FROM clients c LEFT JOIN resellers r ON r.id=c.reseller_id ORDER BY c.id DESC`);
  const clients = result.rows.map(c => ({
    ...c,
    days_left: remainingDays(c.expires_at),
    expires_at: c.expires_at || null,
    online: c.status === 'active' && Number(c.tunnel_connected) === 1 &&
      heartbeatIsRecent(c.last_seen)
  }));
  res.json({ ok: true, clients });
});

app.post('/api/admin/clients/activate', admin, async (req, res) => {
  try {
    const client = await activate({
      deviceId: req.body.deviceId || req.body.device_id,
      nickname: req.body.nickname,
      resellerId: req.body.resellerId || req.body.reseller_id || null,
      plugId: req.body.plugId || req.body.plug_id,
      days: req.body.days,
      network: req.body.network,
      hostNetwork: req.body.hostNetwork,
      dataLimitGB: req.body.data_limit_gb ?? req.body.dataLimitGb,
      allowExisting: false
    });
    res.json({ ok: true, id: client.id, expires_at: client.expires_at, plug_pin: client.plug_pin });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.get('/api/admin/clients/:id/plugs', admin, async (req, res) => {
  const clientId = Number(req.params.id);
  if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  const client = await run('SELECT id FROM clients WHERE id=?', [clientId]);
  if (!client.rows.length) return res.status(404).json({ error: 'Client not found' });
  const [assigned, available] = await Promise.all([
    getClientPlugs(clientId),
    run('SELECT id,name,network,host_network,active FROM plugs WHERE active=1 ORDER BY name')
  ]);
  res.json({ ok: true, assigned, available: available.rows });
});

app.post('/api/admin/clients/:id/plugs', admin, async (req, res) => {
  const clientId = Number(req.params.id);
  const plugId = Number(req.body.plugId || req.body.plug_id);
  if (!Number.isInteger(clientId) || clientId <= 0 || !Number.isInteger(plugId) || plugId <= 0) {
    return res.status(400).json({ error: 'Invalid client or plug ID' });
  }
  const clientResult = await run('SELECT id FROM clients WHERE id=?', [clientId]);
  const plugResult = await run('SELECT id FROM plugs WHERE id=? AND active=1', [plugId]);
  if (!clientResult.rows.length || !plugResult.rows.length) return res.status(404).json({ error: 'Client or active plug not found' });
  await run('INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)', [clientId, plugId]);
  await logAction(null, String(clientId), String(plugId), 'client_plug_added');
  res.json({ ok: true });
});

app.delete('/api/admin/clients/:id/plugs/:plugId', admin, async (req, res) => {
  const clientId = Number(req.params.id);
  const plugId = Number(req.params.plugId);
  if (!Number.isInteger(clientId) || clientId <= 0 || !Number.isInteger(plugId) || plugId <= 0) {
    return res.status(400).json({ error: 'Invalid client or plug ID' });
  }
  const found = await run('SELECT id,plug_id FROM clients WHERE id=?', [clientId]);
  if (!found.rows.length) return res.status(404).json({ error: 'Client not found' });
  const assigned = await getClientPlugs(clientId);
  if (!assigned.some(p => Number(p.id) === plugId)) return res.status(404).json({ error: 'Plug is not assigned to this customer' });
  if (assigned.length <= 1) return res.status(400).json({ error: 'A customer must keep at least one assigned plug' });
  await run('DELETE FROM client_plugs WHERE client_id=? AND plug_id=?', [clientId, plugId]);
  if (Number(found.rows[0].plug_id) === plugId) {
    const next = assigned.find(p => Number(p.id) !== plugId);
    await run('UPDATE clients SET plug_id=?,plan_name=?,network=?,host_network=? WHERE id=?',
      [next.id, next.name, next.network || 'all', next.host_network || 'all', clientId]);
  }
  res.json({ ok: true });
});

app.put('/api/admin/clients/:id', admin, (req, res) => editClient(req, res, false));

app.delete('/api/admin/clients/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  await run('DELETE FROM client_plugs WHERE client_id=?', [id]);
  await run('DELETE FROM clients WHERE id=?', [id]);
  await logAction(null, String(id), '', 'client_deleted');
  res.json({ ok: true });
});

app.get('/api/admin/dashboard', admin, async (req, res) => {
  // Trial accounts are identified by their redeemed trial-code device records.
  // Exclude them from customer totals so trials are counted separately.
  const trialTotal = await run(`SELECT COUNT(DISTINCT c.id) AS total
    FROM clients c JOIN trial_code_devices td ON td.device_id=c.device_id`);
  const trialActive = await run(`SELECT COUNT(DISTINCT c.id) AS total
    FROM clients c JOIN trial_code_devices td ON td.device_id=c.device_id
    WHERE c.status='active' AND c.expires_at>?`, [new Date().toISOString()]);
  const trialOnline = await run(`SELECT COUNT(DISTINCT c.id) AS total
    FROM clients c JOIN trial_code_devices td ON td.device_id=c.device_id
    WHERE c.status='active' AND c.expires_at>? AND c.tunnel_connected=1
      AND c.last_seen>=datetime('now','-${heartbeatWindowSeconds} seconds')`, [new Date().toISOString()]);
  const clients = await run(`SELECT COUNT(*) AS total FROM clients c
    WHERE NOT EXISTS (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`);
  const activeClients = await run(`SELECT COUNT(*) AS total FROM clients c
    WHERE c.status='active' AND c.expires_at>? AND NOT EXISTS
      (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`, [new Date().toISOString()]);
  const onlineClients = await run(
    `SELECT COUNT(*) AS total FROM clients c
     WHERE c.status='active' AND c.expires_at > ? AND c.tunnel_connected=1
       AND c.last_seen >= datetime('now','-${heartbeatWindowSeconds} seconds')
       AND NOT EXISTS (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`,
    [new Date().toISOString()]);
  const adminPlugged = await run(`SELECT COUNT(*) AS total FROM clients c
    WHERE c.reseller_id IS NULL AND NOT EXISTS
      (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`);
  const resellerPlugged = await run('SELECT COUNT(*) AS total FROM clients WHERE reseller_id IS NOT NULL');
  const expiringSoon = await run(`SELECT COUNT(*) AS total FROM clients c WHERE c.status='active' AND c.expires_at > ? AND c.expires_at <= ?
    AND NOT EXISTS (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`, [new Date().toISOString(), new Date(Date.now() + 3 * 86400000).toISOString()]);
  const resellers = await run('SELECT COUNT(*) AS total FROM resellers');
  const plugs = await run('SELECT COUNT(*) AS total FROM plugs');
  const servers = await run('SELECT COUNT(*) AS total FROM servers');
  const serverUp = await run("SELECT COUNT(*) AS total FROM servers WHERE status='up'");
  const dataUsed = await run(`SELECT COALESCE(SUM(c.data_used_gb),0) AS total FROM clients c
    WHERE NOT EXISTS (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`);
  const expired = await run(`SELECT COUNT(*) AS total FROM clients c WHERE c.expires_at <= ?
    AND NOT EXISTS (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`, [new Date().toISOString()]);
  const blocked = await run(`SELECT COUNT(*) AS total FROM clients c WHERE c.status='blocked'
    AND NOT EXISTS (SELECT 1 FROM trial_code_devices td WHERE td.device_id=c.device_id)`);
  const blockedDeviceIds = await run('SELECT COUNT(DISTINCT device_id) AS total FROM blocked_devices WHERE active=1');
  const usageOverview = await run(`SELECT
      COUNT(*) AS all_users,
      COALESCE(SUM(c.data_used_gb),0) AS all_data_used_gb,
      SUM(CASE WHEN td.device_id IS NOT NULL THEN 1 ELSE 0 END) AS trial_users,
      COALESCE(SUM(CASE WHEN td.device_id IS NOT NULL THEN c.data_used_gb ELSE 0 END),0) AS trial_data_used_gb,
      SUM(CASE WHEN td.device_id IS NULL THEN 1 ELSE 0 END) AS regular_users,
      COALESCE(SUM(CASE WHEN td.device_id IS NULL THEN c.data_used_gb ELSE 0 END),0) AS regular_data_used_gb
    FROM clients c
    LEFT JOIN (SELECT td1.device_id,td1.trial_code_id FROM trial_code_devices td1
      JOIN (SELECT device_id,MAX(id) AS latest_id FROM trial_code_devices GROUP BY device_id) latest
        ON latest.latest_id=td1.id) td ON td.device_id=c.device_id`);
  const usageUsersResult = await run(`SELECT c.id,c.device_id,c.nickname,c.plan_name,c.network,c.status,
      c.data_used_gb,c.data_limit_gb,c.last_seen,c.tunnel_connected,
      r.username AS reseller_username,p.name AS plug_name,
      CASE WHEN td.device_id IS NULL THEN 0 ELSE 1 END AS is_trial,
      tc.code AS trial_code,
      CASE WHEN td.device_id IS NULL THEN 0
        WHEN (COALESCE(tc.data_limit_gb,0)+COALESCE(tc.data_limit_mb,0)/1024.0)>0 THEN (COALESCE(tc.data_limit_gb,0)+COALESCE(tc.data_limit_mb,0)/1024.0)
        ELSE c.data_limit_gb END AS trial_data_limit_gb
    FROM clients c
    LEFT JOIN resellers r ON r.id=c.reseller_id
    LEFT JOIN plugs p ON p.id=c.plug_id
    LEFT JOIN (SELECT td1.device_id,td1.trial_code_id FROM trial_code_devices td1
      JOIN (SELECT device_id,MAX(id) AS latest_id FROM trial_code_devices GROUP BY device_id) latest
        ON latest.latest_id=td1.id) td ON td.device_id=c.device_id
    LEFT JOIN trial_codes tc ON tc.id=td.trial_code_id
    ORDER BY CASE WHEN c.tunnel_connected=1 AND c.last_seen>=datetime('now','-${heartbeatWindowSeconds} seconds') THEN 0 ELSE 1 END,
      c.id DESC`);
  const usageTotals = usageOverview.rows[0] || {};
  const usageUsers = usageUsersResult.rows.map(user => {
    const isTrial = Number(user.is_trial) === 1;
    const used = Math.max(0, Number(user.data_used_gb) || 0);
    const limit = isTrial
      ? Math.max(0, Number(user.trial_data_limit_gb) || 0)
      : Math.max(0, Number(user.data_limit_gb) || 0);
    return {
      id: Number(user.id), device_id: user.device_id, nickname: user.nickname || '',
      plan_name: user.plan_name || '', network: user.network || 'all',
      status: user.status || 'unknown', is_trial: isTrial,
      data_used_gb: used, data_limit_gb: limit,
      data_remaining_gb: limit > 0 ? Math.max(0, limit - used) : null,
      online: user.status === 'active' && Number(user.tunnel_connected) === 1 && heartbeatIsRecent(user.last_seen),
      last_seen: user.last_seen || null, reseller_username: user.reseller_username || '',
      plug_name: user.plug_name || '', trial_code: isTrial ? (user.trial_code || '') : ''
    };
  });
  res.json({
    ok: true,
    clients: Number(clients.rows[0].total),
    activeClients: Number(activeClients.rows[0].total),
    devices: Number(clients.rows[0].total),
    total_plugged: Number(clients.rows[0].total),
    admin_plugged: Number(adminPlugged.rows[0].total),
    reseller_plugged: Number(resellerPlugged.rows[0].total),
    trial_total: Number(trialTotal.rows[0].total),
    trial_active: Number(trialActive.rows[0].total),
    trial_online: Number(trialOnline.rows[0].total),
    online: Number(onlineClients.rows[0].total),
    expiring_soon: Number(expiringSoon.rows[0].total),
    resellers: Number(resellers.rows[0].total),
    plugs: Number(plugs.rows[0].total),
    servers: Number(servers.rows[0].total),
    server_status: Number(servers.rows[0].total) === 0 ? 'unknown' : (Number(serverUp.rows[0].total) > 0 ? 'up' : 'down'),
    data_used_gb: Number(dataUsed.rows[0].total),
    expired: Number(expired.rows[0].total),
    blocked: Number(blocked.rows[0].total),
    blocked_device_ids: Number(blockedDeviceIds.rows[0].total),
    all_users: Number(usageTotals.all_users || 0),
    all_data_used_gb: Number(usageTotals.all_data_used_gb || 0),
    trial_users: Number(usageTotals.trial_users || 0),
    trial_data_used_gb: Number(usageTotals.trial_data_used_gb || 0),
    regular_users: Number(usageTotals.regular_users || 0),
    regular_data_used_gb: Number(usageTotals.regular_data_used_gb || 0),
    usage_users: usageUsers
  });
});

app.get('/api/admin/history', admin, async (req, res) => {
  const result = await run('SELECT * FROM history ORDER BY id DESC LIMIT 200');
  res.json({ ok: true, history: result.rows });
});

async function removeExpiredAnnouncements() {
  await run("DELETE FROM announcements WHERE expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')");
}
app.get('/api/admin/announcements', admin, async (req, res) => {
  await removeExpiredAnnouncements();
  const result = await run('SELECT * FROM announcements ORDER BY id DESC');
  res.json({ ok: true, announcements: result.rows });
});
app.post('/api/admin/announcements', admin, async (req, res) => {
  const title = textValue(req.body.title, 200);
  const body = textValue(req.body.body, 5000) ? req.body.body.trim() : textValue(req.body.message, 5000) ? req.body.message.trim() : '';
  if (!title || !body) return res.status(400).json({ error: 'Title and message are required' });
  const result = await run("INSERT INTO announcements (title,body,expires_at) VALUES (?,?,datetime('now','+5 hours'))", [title, body]);
  await logAction(null, 'admin', title, 'announcement_created');
  res.json({ ok: true, id: Number(result.lastInsertRowid) });
});
app.put('/api/admin/announcements/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid announcement ID' });
  const found = await run('SELECT * FROM announcements WHERE id=?', [id]);
  const old = found.rows[0];
  if (!old) return res.status(404).json({ error: 'Announcement not found or expired' });
  const title = req.body.title !== undefined ? textValue(req.body.title, 200) : old.title;
  const body = req.body.body !== undefined ? textValue(req.body.body, 5000) : old.body;
  if (!title || !body) return res.status(400).json({ error: 'Title and message are required' });
  await run('UPDATE announcements SET title=?,body=? WHERE id=?', [title, body, id]);
  await logAction(null, 'admin', title, 'announcement_updated');
  res.json({ ok: true });
});
app.delete('/api/admin/announcements/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid announcement ID' });
  await run('DELETE FROM announcements WHERE id=?', [id]);
  await logAction(null, 'admin', String(id), 'announcement_deleted');
  res.json({ ok: true });
});async function resellerAuth(req, res, next) {
  try {
    const bearer = token(req);
    if (!bearer) return res.status(401).json({ error: 'Authentication required' });
    const payload = jwt.verify(bearer, JWT_SECRET);
    if (payload.role !== 'reseller' || !payload.id) return res.status(403).json({ error: 'Reseller access required' });
    const result = await run('SELECT * FROM resellers WHERE id=?', [payload.id]);
    const reseller = result.rows[0];
    if (!reseller || reseller.status !== 'active') return res.status(403).json({ error: 'Reseller account inactive' });
    req.reseller = reseller;
    req.resellerId = Number(reseller.id);
    next();
  } catch { return res.status(401).json({ error: 'Invalid or expired token' }); }
}

app.get('/api/reseller/plugs', resellerAuth, async (req, res) => {
  const result = await run(
    `SELECT p.* FROM plugs p INNER JOIN reseller_plugs rp ON rp.plug_id=p.id
     WHERE rp.reseller_id=? AND p.active=1 AND rp.allowed=1 ORDER BY p.id DESC`, [req.reseller.id]);
  const plugs = result.rows.filter(p => networkAllowed(req.reseller.allowed_networks, p.network));
  res.json({ ok: true, plugs });
});

app.get('/api/reseller/stats', resellerAuth, async (req, res) => {
  const clients = await run('SELECT COUNT(*) AS total FROM clients WHERE reseller_id=?', [req.reseller.id]);
  const active = await run(`SELECT COUNT(*) AS total FROM clients WHERE reseller_id=? AND status='active' AND expires_at > ?`, [req.reseller.id, new Date().toISOString()]);
  const online = await run(`SELECT COUNT(*) AS total FROM clients WHERE reseller_id=? AND status='active' AND expires_at>? AND tunnel_connected=1 AND last_seen>=datetime('now','-${heartbeatWindowSeconds} seconds')`, [req.reseller.id, new Date().toISOString()]);
  const dataUsed = await run('SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients WHERE reseller_id=?', [req.reseller.id]);
  const plugs = await run('SELECT COUNT(*) AS total FROM reseller_plugs rp JOIN plugs p ON p.id=rp.plug_id WHERE rp.reseller_id=? AND rp.allowed=1 AND p.active=1', [req.reseller.id]);
  res.json({
    ok: true,
    clients: Number(clients.rows[0].total),
    activeClients: Number(active.rows[0].total),
    people_plugged: Number(clients.rows[0].total),
    online_clients: Number(online.rows[0].total),
    allowed_plugs: Number(plugs.rows[0].total),
    total_data_used: Number(dataUsed.rows[0].total),
    allowed_networks: req.reseller.allowed_networks || 'all'
  });
});

app.get('/api/reseller/clients', resellerAuth, async (req, res) => {
  const result = await run('SELECT * FROM clients WHERE reseller_id=? ORDER BY id DESC', [req.reseller.id]);
  const clients = result.rows.map(c => ({ ...c, days_left: remainingDays(c.expires_at), expires_at: c.expires_at || null }));
  res.json({ ok: true, clients });
});

app.post('/api/reseller/activate', resellerAuth, async (req, res) => {
  try {
    const client = await activate({
      deviceId: req.body.deviceId || req.body.device_id,
      nickname: req.body.nickname,
      resellerId: req.reseller.id,
      plugId: req.body.plugId || req.body.plug_id,
      days: req.body.days,
      network: req.body.network,
      hostNetwork: req.body.hostNetwork,
      dataLimitGB: req.body.data_limit_gb ?? req.body.dataLimitGb,
      allowExisting: false
    });
    res.json({ ok: true, id: client.id, expires_at: client.expires_at, plug_pin: client.plug_pin });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.put('/api/reseller/clients/:id', resellerAuth, (req, res) => editClient(req, res, true));

app.delete('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  const existing = await run('SELECT * FROM clients WHERE id=? AND reseller_id=?', [id, req.reseller.id]);
  const client = existing.rows[0];
  if (!client) return res.status(404).json({ error: 'Client not found' });
  await run('DELETE FROM client_plugs WHERE client_id=?', [id]);
  await run('DELETE FROM clients WHERE id=?', [id]);
  await logAction(req.reseller.id, String(id), '', 'client_deleted');
  res.json({ ok: true });
});

app.get('/api/reseller/history', resellerAuth, async (req, res) => {
  const result = await run('SELECT * FROM history WHERE reseller_id=? ORDER BY id DESC LIMIT 100', [req.reseller.id]);
  res.json({ ok: true, history: result.rows });
});

app.get('/api/reseller/announcements', resellerAuth, async (req, res) => {
  await removeExpiredAnnouncements();
  const result = await run('SELECT * FROM announcements ORDER BY id DESC LIMIT 100');
  res.json({ ok: true, announcements: result.rows });
});

app.get('/api/client/profile', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const deviceId = req.query.device_id || req.query.deviceId;
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  const blockedRecord = await deviceBlock(deviceId);
  if (blockedRecord) return res.json({ status: 'blocked', device_id: deviceId, block_reason: blockedRecord.reason || 'Blocked by administrator', blocked_at: blockedRecord.blocked_at, days_left: 0 });

  const result = await run(
    `SELECT c.*, r.username AS reseller_username, p.name AS plug_name, p.config AS plug_config
     FROM clients c LEFT JOIN resellers r ON r.id=c.reseller_id LEFT JOIN plugs p ON p.id=c.plug_id
     WHERE c.device_id=?`, [deviceId]);

  if (!result.rows.length) return res.json({ status: 'unlinked' });

  const client = result.rows[0];
  const days = remainingDays(client.expires_at);
  const expiresAt = client.expires_at ? new Date(client.expires_at) : null;

  // Put the client's currently active plug first. The Android app initially
  // selects index 0, so database insertion order must not decide which
  // network subscription is delivered after a renewal or plug assignment.
  const plugRows = await getClientPlugs(client.id);
  plugRows.sort((a, b) => {
    const aActive = Number(a.id) === Number(client.plug_id);
    const bActive = Number(b.id) === Number(client.plug_id);
    return Number(bActive) - Number(aActive) || Number(a.id) - Number(b.id);
  });
  const plugs = plugRows.map(p => ({
    id: p.id, plug_name: p.name, network: p.network, host_network: p.host_network,
    subscription_url: p.config || '', pin: client.plug_pin || '',
    data_limit_gb: Number(p.data_limit_gb || 0), data_used_gb: Number(client.data_used_gb || 0)
  }));

  const commonProfile = {
    network: client.network || 'all', host_network: client.host_network || 'all',
    account_type: String(client.nickname || '').toLowerCase() === 'trial' ? 'trial' : 'subscription',
    expires_at: client.expires_at || null, days_left: days,
    data_limit_gb: Number(client.data_limit_gb || 0),
    data_used_gb: Number(client.data_used_gb || 0),
    plug_pin: client.plug_pin || '', plugs: plugs
  };

  if (client.status === 'blocked') return res.json({ status: 'blocked', ...commonProfile, days_left: 0 });
  if (client.status !== 'active' || days <= 0) return res.json({ status: 'expired', ...commonProfile, days_left: 0 });

  return res.json({
    status: 'active', ...commonProfile,
    // Only expose the assigned subscription when that exact plug is active.
    // An inactive/missing assigned plug must never fall back to its old config.
    subscription_url: (plugRows.find(p => Number(p.id) === Number(client.plug_id))?.config || ''),
    server_name: client.plan_name || 'FS VPN Node',
    plan_name: client.plan_name || '',
    valid_until: expiresAt ? expiresAt.toISOString().slice(0, 10) : null
  });
});

app.get('/api/client/announcements', async (_req, res) => {
  // Customer reads must remain read-only: do not make every app poll issue a DELETE.
  const result = await run(
    `SELECT title,body,date FROM announcements
     WHERE expires_at IS NULL OR datetime(expires_at) > datetime('now')
     ORDER BY id DESC LIMIT 20`
  );
  res.set('Cache-Control', 'private, no-store').json(result.rows);
});

app.post('/api/client/heartbeat', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const deviceId = req.body.device_id || req.body.deviceId;
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  if (await deviceBlock(deviceId)) return res.status(403).json({ error: 'This device ID is blocked by the administrator.' });
  const result = await run('SELECT * FROM clients WHERE device_id=?', [deviceId]);
  if (!result.rows.length) return res.status(404).json({ error: 'Client not found' });
  const client = result.rows[0];
  const connected = req.body.connected === undefined ? true : req.body.connected;
  const trafficAvailable = req.body.traffic_available === undefined
    ? true
    : req.body.traffic_available;
  if (typeof connected !== 'boolean' || typeof trafficAvailable !== 'boolean') {
    return res.status(400).json({ error: 'Invalid tunnel status or traffic availability' });
  }
  if (client.status !== 'active' || remainingDays(client.expires_at) <= 0) {
    await run(
      'UPDATE clients SET last_seen=CURRENT_TIMESTAMP,tunnel_connected=0 WHERE id=?',
      [client.id]
    );
    return res.status(403).json({ error: 'Subscription expired or blocked' });
  }
  const downMB = Number(req.body.down_mb || 0);
  const upMB = Number(req.body.up_mb || 0);
  if (!Number.isFinite(downMB) || !Number.isFinite(upMB) || downMB < 0 || upMB < 0) return res.status(400).json({ error: 'Invalid usage values' });
  if (!trafficAvailable) {
    await run(
      `UPDATE clients SET last_seen=CURRENT_TIMESTAMP,tunnel_connected=?,traffic_available=0
       WHERE id=?`,
      [connected ? 1 : 0, client.id]
    );
    return res.json({
      ok: true,
      connected,
      traffic_available: false,
      data_used_gb: Number(client.data_used_gb || 0),
      data_limit_gb: Number(client.data_limit_gb || 0)
    });
  }
  const previousDown = Number(client.last_down_mb || 0);
  const previousUp = Number(client.last_up_mb || 0);
  const deltaDown = counterDelta(downMB, previousDown);
  const deltaUp = counterDelta(upMB, previousUp);
  const usedGB = (deltaDown + deltaUp) / 1024;
  const newTotal = Number(client.data_used_gb || 0) + usedGB;
  const limit = Number(client.data_limit_gb || 0);
  const limitReached = limit > 0 && newTotal >= limit;
  await run(
    `UPDATE clients
     SET data_used_gb=data_used_gb+?, last_down_mb=?, last_up_mb=?,
         last_seen=CURRENT_TIMESTAMP,tunnel_connected=?,traffic_available=1,
         status=CASE WHEN ?=1 THEN 'expired' ELSE status END
     WHERE id=?`,
    [usedGB, downMB, upMB, limitReached || !connected ? 0 : 1, limitReached ? 1 : 0, client.id]
  );
  if (limitReached) {
    await logAction(client.reseller_id, deviceId, client.plan_name || '', 'data_limit_reached');
    return res.status(403).json({ error: 'Data limit reached', status: 'expired' });
  }
  res.json({
    ok: true,
    added_gb: usedGB,
    data_used_gb: newTotal,
    data_limit_gb: limit,
    connected: !limitReached && connected,
    traffic_available: true
  });
});

app.post('/api/client/message', async (req, res) => {
  const deviceId = req.body.device_id || req.body.deviceId;
  const message = String(req.body.text || '');
  if (!deviceValid(deviceId) || !message.trim()) return res.status(400).json({ error: 'device_id and text required' });
  if (message.trim().length > 2000) return res.status(400).json({ error: 'Message is too long' });
  const client = await run('SELECT id FROM clients WHERE device_id=?', [deviceId]);
  if (!client.rows.length) return res.status(404).json({ error: 'Device is not registered' });
  await run('INSERT INTO client_messages (device_id,message) VALUES (?,?)', [deviceId, message.trim()]);
  res.json({ ok: true });
});

app.post('/api/client/request', async (req, res) => {
  const deviceId = req.body.device_id || req.body.deviceId;
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  res.json({ ok: true });
});

app.use((error, req, res, next) => {
  console.error('API error:', error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;