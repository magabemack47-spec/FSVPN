'use strict';

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@libsql/client');

const app = express();

const {
  JWT_SECRET,
  TURSO_DATABASE_URL,
  TURSO_AUTH_TOKEN,
  ADMIN_USERNAME,
  ADMIN_PASSWORD
} = process.env;

if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');
if (!TURSO_DATABASE_URL || !TURSO_AUTH_TOKEN) throw new Error('Turso database settings are required.');
if (!ADMIN_USERNAME || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD (12+ characters).');

const db = createClient({ url: TURSO_DATABASE_URL, authToken: TURSO_AUTH_TOKEN });

app.disable('x-powered-by');
app.use(cors({ methods: ['GET','POST','PUT','DELETE','OPTIONS'], allowedHeaders: ['Content-Type','Authorization'] }));
app.use(express.json({ limit: '2mb' }));

const protocols = ['VLESS','VMess','Trojan','Shadowsocks','SOCKS','HTTP','OpenVPN','WireGuard'];

async function run(sql, args = []) { return db.execute({ sql, args }); }

async function initDb() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
    `CREATE TABLE IF NOT EXISTS servers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, network TEXT DEFAULT 'all', protocol TEXT DEFAULT 'VLESS', config TEXT DEFAULT '', subscription_url TEXT DEFAULT '', status TEXT DEFAULT 'up', created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS resellers (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, allowed_networks TEXT DEFAULT 'all', status TEXT DEFAULT 'active', created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS plugs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, network TEXT DEFAULT 'all', host_network TEXT DEFAULT 'all', data_limit_gb REAL DEFAULT 0, config TEXT DEFAULT '', active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT UNIQUE NOT NULL, nickname TEXT DEFAULT '', reseller_id INTEGER, plug_id INTEGER, network TEXT DEFAULT 'all', host_network TEXT DEFAULT 'all', plan_name TEXT DEFAULT '', days_left INTEGER DEFAULT 0, data_limit_gb REAL DEFAULT 0, data_used_gb REAL DEFAULT 0, expires_at TEXT, status TEXT DEFAULT 'active', last_seen TEXT DEFAULT CURRENT_TIMESTAMP, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS client_plugs (client_id INTEGER NOT NULL, plug_id INTEGER NOT NULL, PRIMARY KEY (client_id, plug_id))`,
    `CREATE TABLE IF NOT EXISTS reseller_plugs (reseller_id INTEGER NOT NULL, plug_id INTEGER NOT NULL, allowed INTEGER DEFAULT 1, PRIMARY KEY (reseller_id, plug_id))`,
    `CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, reseller_id INTEGER, device_id TEXT, plug_name TEXT, action TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS announcements (id INTEGER PRIMARY KEY AUTOINCREMENT, reseller_id INTEGER, title TEXT, body TEXT, date TEXT DEFAULT CURRENT_TIMESTAMP)`
  ];
  for (const sql of statements) await run(sql);

  const optional = [
    "ALTER TABLE plugs ADD COLUMN config TEXT DEFAULT ''",
    "ALTER TABLE plugs ADD COLUMN price_zar REAL DEFAULT 0",
    "ALTER TABLE plugs ADD COLUMN days INTEGER DEFAULT 30",
    "ALTER TABLE resellers ADD COLUMN daily_target REAL DEFAULT 0",
    "ALTER TABLE resellers ADD COLUMN monthly_target REAL DEFAULT 0",
    "ALTER TABLE resellers ADD COLUMN rate_zar REAL DEFAULT 0",
    "ALTER TABLE resellers ADD COLUMN commission_percent REAL DEFAULT 0"
  ];
  for (const sql of optional) {
    try { await run(sql); } catch (e) {
      if (!String(e.message).toLowerCase().includes('duplicate column')) throw e;
    }
  }

  const existing = await run("SELECT value FROM settings WHERE key='admin_hash'");
  if (!existing.rows.length) {
    await run("INSERT OR REPLACE INTO settings (key,value) VALUES ('admin_user',?)", [ADMIN_USERNAME]);
    await run("INSERT OR REPLACE INTO settings (key,value) VALUES ('admin_hash',?)", [bcrypt.hashSync(ADMIN_PASSWORD, 12)]);
  }
}

const ready = initDb();
app.use(async (req, res, next) => {
  try { await ready; next(); }
  catch (error) { console.error('DB init error:', error); res.status(503).json({ error: 'Database unavailable' }); }
});

function textValue(value, max = 200) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  return cleaned.length > 0 && cleaned.length <= max ? cleaned : '';
}
function deviceValid(value) { return Boolean(textValue(value, 200) && /^[A-Za-z0-9._:-]+$/.test(String(value).trim())); }
function token(req) { return (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim(); }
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
async function resellerActive(id) {
  const r = await run('SELECT * FROM resellers WHERE id=?', [id]);
  const row = r.rows[0];
  if (!row || row.status !== 'active') return null;
  return row;
}
async function canUsePlug(resellerId, plugId) {
  const r = await run('SELECT allowed FROM reseller_plugs WHERE reseller_id=? AND plug_id=?', [resellerId, plugId]);
  return r.rows.length > 0 && Number(r.rows[0].allowed) === 1;
}
async function logAction(resellerId, deviceId, plugName, action) {
  await run('INSERT INTO history (reseller_id,device_id,plug_name,action) VALUES (?,?,?,?)',
    [resellerId || null, deviceId, plugName, action]);
}
async function findPlugForClient(client) {
  const direct = await run('SELECT * FROM plugs WHERE id=?', [client.plug_id]);
  if (direct.rows.length) return direct.rows[0];
  const viaLink = await run(
    `SELECT p.* FROM client_plugs cp JOIN plugs p ON p.id=cp.plug_id WHERE cp.client_id=? ORDER BY p.id LIMIT 1`,
    [client.id]
  );
  return viaLink.rows[0] || null;
}

app.get('/', (req, res) => res.send('FS VPN API is running'));
app.get('/admin', (req, res) => res.send('FS VPN Admin Panel'));

/* LOGIN */
app.post('/api/admin/login', async (req, res) => {
  const username = String(req.body.username || '');
  const password = String(req.body.password || '');
  const u = await run("SELECT value FROM settings WHERE key='admin_user'");
  const h = await run("SELECT value FROM settings WHERE key='admin_hash'");
  const storedHash = h.rows[0]?.value;
  if (username !== u.rows[0]?.value || !storedHash || !bcrypt.compareSync(password, storedHash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  res.json({ token: jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '12h' }) });
});

app.post('/api/reseller/login', async (req, res) => {
  const username = String(req.body.username || '');
  const password = String(req.body.password || '');
  const r = await run('SELECT * FROM resellers WHERE username=?', [username]);
  const row = r.rows[0];
  if (!row || row.status !== 'active' || !bcrypt.compareSync(password, row.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials or blocked account' });
  }
  res.json({
    token: jwt.sign({ role: 'reseller', id: Number(row.id) }, JWT_SECRET, { expiresIn: '12h' }),
    reseller_id: row.id, username: row.username
  });
});

app.post('/api/admin/change-password', admin, async (req, res) => {
  const p = String(req.body.new_password || '');
  if (p.length < 12) return res.status(400).json({ error: 'Password must be 12 characters or longer' });
  await run("UPDATE settings SET value=? WHERE key='admin_hash'", [bcrypt.hashSync(p, 12)]);
  res.json({ ok: true });
});/* SERVERS */
app.get('/api/admin/servers', admin, async (req, res) => {
  const r = await run('SELECT * FROM servers ORDER BY id DESC');
  res.json(r.rows);
});
app.post('/api/admin/servers', admin, async (req, res) => {
  const b = req.body;
  const name = textValue(b.name, 120);
  if (!name) return res.status(400).json({ error: 'Server name required' });
  const protocol = protocols.find(p => p.toLowerCase() === String(b.protocol || 'VLESS').toLowerCase());
  if (!protocol) return res.status(400).json({ error: 'Unsupported protocol' });
  const r = await run(
    `INSERT INTO servers (name,network,protocol,config,subscription_url,status) VALUES (?,?,?,?,?,?)`,
    [name, b.network || 'all', protocol, String(b.config || ''), String(b.subscription_url || ''), b.status === 'down' ? 'down' : 'up']
  );
  res.json({ id: Number(r.lastInsertRowid) });
});
app.put('/api/admin/servers/:id', admin, async (req, res) => {
  const r = await run('SELECT * FROM servers WHERE id=?', [req.params.id]);
  const old = r.rows[0];
  if (!old) return res.status(404).json({ error: 'Server not found' });
  const b = req.body;
  const protocol = b.protocol ? protocols.find(p => p.toLowerCase() === String(b.protocol).toLowerCase()) : old.protocol;
  if (!protocol) return res.status(400).json({ error: 'Unsupported protocol' });
  await run(`UPDATE servers SET name=?,network=?,protocol=?,config=?,subscription_url=?,status=? WHERE id=?`,
    [b.name ?? old.name, b.network ?? old.network, protocol, b.config ?? old.config, b.subscription_url ?? old.subscription_url, b.status ?? old.status, old.id]);
  res.json({ ok: true });
});
app.delete('/api/admin/servers/:id', admin, async (req, res) => {
  await run('DELETE FROM servers WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});
app.get('/api/admin/servers/health', admin, async (req, res) => {
  const r = await run('SELECT id,name,status,protocol FROM servers ORDER BY id DESC');
  const servers = r.rows.map(s => ({ ...s, latency_ms: null, status: s.status === 'up' ? 'configured' : 'offline' }));
  res.json({
    checked_at: new Date().toISOString(), servers,
    message: `${servers.filter(s => s.status === 'configured').length} of ${servers.length} servers configured.`
  });
});

/* RESELLERS */
app.get('/api/admin/resellers', admin, async (req, res) => {
  const r = await run(`SELECT r.*, (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id) AS clients_count FROM resellers r ORDER BY r.id DESC`);
  res.json(r.rows);
});
app.post('/api/admin/resellers', admin, async (req, res) => {
  const b = req.body;
  const username = textValue(b.username, 80);
  const password = String(b.password || '');
  if (!username || password.length < 8) return res.status(400).json({ error: 'Username and password (8+ characters) required' });
  try {
    const r = await run(
      `INSERT INTO resellers (username,password_hash,allowed_networks,daily_target,monthly_target,rate_zar,commission_percent) VALUES (?,?,?,?,?,?,?)`,
      [username, bcrypt.hashSync(password, 12), b.allowed_networks || 'all',
       Number(b.daily_target || 0), Number(b.monthly_target || 0), Number(b.rate_zar || 0), Number(b.commission_percent || 0)]
    );
    const id = Number(r.lastInsertRowid);
    const plugs = await run('SELECT id FROM plugs WHERE active=1');
    for (const p of plugs.rows) await run('INSERT OR IGNORE INTO reseller_plugs (reseller_id,plug_id,allowed) VALUES (?,?,1)', [id, p.id]);
    res.json({ id });
  } catch { res.status(400).json({ error: 'Could not create reseller; username may exist' }); }
});
app.put('/api/admin/resellers/:id', admin, async (req, res) => {
  const r = await run('SELECT * FROM resellers WHERE id=?', [req.params.id]);
  const old = r.rows[0];
  if (!old) return res.status(404).json({ error: 'Reseller not found' });
  const b = req.body;
  if (b.status && !['active','blocked'].includes(b.status)) return res.status(400).json({ error: 'Invalid reseller status' });
  if (b.password !== undefined && String(b.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  await run(
    `UPDATE resellers SET status=?,allowed_networks=?,daily_target=?,monthly_target=?,rate_zar=?,commission_percent=? WHERE id=?`,
    [b.status ?? old.status, b.allowed_networks ?? old.allowed_networks,
     b.daily_target ?? old.daily_target, b.monthly_target ?? old.monthly_target,
     b.rate_zar ?? old.rate_zar, b.commission_percent ?? old.commission_percent, old.id]
  );
  if (b.password) await run('UPDATE resellers SET password_hash=? WHERE id=?', [bcrypt.hashSync(String(b.password), 12), old.id]);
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
  const r = await run(
    `SELECT p.*, COALESCE(rp.allowed,0) AS allowed FROM plugs p
     LEFT JOIN reseller_plugs rp ON rp.plug_id=p.id AND rp.reseller_id=?
     ORDER BY p.id DESC`, [req.params.id]);
  res.json(r.rows);
});
app.put('/api/admin/resellers/:id/plugs/:plugId', admin, async (req, res) => {
  const allowed = req.body.allowed ? 1 : 0;
  await run(
    `INSERT INTO reseller_plugs (reseller_id,plug_id,allowed) VALUES (?,?,?)
     ON CONFLICT(reseller_id,plug_id) DO UPDATE SET allowed=excluded.allowed`,
    [req.params.id, req.params.plugId, allowed]
  );
  res.json({ ok: true });
});

/* PLUGS */
app.get('/api/admin/plugs', admin, async (req, res) => {
  const r = await run('SELECT * FROM plugs ORDER BY id DESC');
  res.json({ ok: true, plugs: r.rows });
});
app.post('/api/admin/plugs', admin, async (req, res) => {
  const b = req.body;
  const name = textValue(b.name);
  const network = b.network || 'all';
  const hostNetwork = b.host_network || 'all';
  const dataLimit = Number(b.data_limit_gb || 0);
  const config = String(b.config || '');
  const price = Number(b.price_zar || 0);
  const days = Number(b.days || 30);
  if (!name) return res.status(400).json({ error: 'Plug name is required' });
  if (!Number.isFinite(dataLimit) || dataLimit < 0) return res.status(400).json({ error: 'Invalid data limit' });
  const r = await run(
    `INSERT INTO plugs (name,network,host_network,data_limit_gb,config,active,price_zar,days) VALUES (?,?,?,?,?,1,?,?)`,
    [name, network, hostNetwork, dataLimit, config, price, days]
  );
  await logAction(null, 'admin', name, 'plug_created');
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});
app.put('/api/admin/plugs/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid plug ID' });
  const r = await run('SELECT * FROM plugs WHERE id=?', [id]);
  const old = r.rows[0];
  if (!old) return res.status(404).json({ error: 'Plug not found' });
  const b = req.body;
  const name = b.name !== undefined ? textValue(b.name) : old.name;
  const dataLimit = b.data_limit_gb !== undefined ? Number(b.data_limit_gb) : Number(old.data_limit_gb);
  if (!name) return res.status(400).json({ error: 'Invalid plug name' });
  if (!Number.isFinite(dataLimit) || dataLimit < 0) return res.status(400).json({ error: 'Invalid data limit' });
  await run(
    `UPDATE plugs SET name=?,network=?,host_network=?,data_limit_gb=?,config=?,active=?,price_zar=?,days=? WHERE id=?`,
    [
      name, b.network ?? old.network, b.host_network ?? old.host_network, dataLimit,
      b.config !== undefined ? String(b.config) : old.config,
      b.active !== undefined ? (b.active ? 1 : 0) : Number(old.active),
      b.price_zar !== undefined ? Number(b.price_zar) : Number(old.price_zar || 0),
      b.days !== undefined ? Number(b.days) : Number(old.days || 30),
      id
    ]
  );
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

/* ACTIVATION */
async function activate({ deviceId, nickname, resellerId = null, plugId, days, network = '', hostNetwork = '', allowExisting = false }) {
  if (!deviceValid(deviceId)) throw new Error('Invalid device ID');
  plugId = Number(plugId);
  days = Number(days);
  if (!Number.isInteger(plugId) || plugId <= 0 || !Number.isInteger(days) || days < 1 || days > 3650) {
    throw new Error('Invalid plug or activation period');
  }
  const plugResult = await run('SELECT * FROM plugs WHERE id=? AND active=1', [plugId]);
  const plug = plugResult.rows[0];
  if (!plug) throw new Error('Plug not found or inactive');
  if (resellerId) {
    if (!(await resellerActive(resellerId))) throw new Error('Reseller account is inactive');
    if (!(await canUsePlug(resellerId, plugId))) throw new Error('You are not allowed to use this plug');
  }
  const existingResult = await run('SELECT * FROM clients WHERE device_id=?', [deviceId]);
  let client = existingResult.rows[0];
  if (client && !allowExisting) throw new Error('This device already has an account');

  const expiresAt = expiry(days);
  if (client) {
    await run(
      `UPDATE clients SET nickname=?, reseller_id=?, plug_id=?, network=?, host_network=?, plan_name=?, days_left=?, data_limit_gb=?, data_used_gb=0, expires_at=?, status='active' WHERE id=?`,
      [nickname || client.nickname || '', resellerId, plugId, network || plug.network || 'all',
       hostNetwork || plug.host_network || 'all', plug.name, days, Number(plug.data_limit_gb || 0), expiresAt, client.id]
    );
    await run('DELETE FROM client_plugs WHERE client_id=?', [client.id]);
    await run('INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)', [client.id, plugId]);
    client = { ...client, expires_at: expiresAt, days_left: days, plug_id: plugId };
    await logAction(resellerId, deviceId, plug.name, 'client_renewed');
  } else {
    const inserted = await run(
      `INSERT INTO clients (device_id,nickname,reseller_id,plug_id,network,host_network,plan_name,days_left,data_limit_gb,data_used_gb,expires_at,status)
       VALUES (?,?,?,?,?,?,?,?,?,0,?,'active')`,
      [deviceId, nickname || '', resellerId, plugId, network || plug.network || 'all',
       hostNetwork || plug.host_network || 'all', plug.name, days, Number(plug.data_limit_gb || 0), expiresAt]
    );
    client = { id: Number(inserted.lastInsertRowid), device_id: deviceId, expires_at: expiresAt, days_left: days };
    await run('INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)', [client.id, plugId]);
    await logAction(resellerId, deviceId, plug.name, 'client_activated');
  }
  return client;
}/* ADMIN CLIENTS */
app.get('/api/admin/clients', admin, async (req, res) => {
  const r = await run(
    `SELECT c.*, r.username AS reseller_username FROM clients c
     LEFT JOIN resellers r ON r.id=c.reseller_id ORDER BY c.id DESC`);
  res.json({ ok: true, clients: r.rows });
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
      hostNetwork: req.body.hostNetwork || req.body.host_network,
      allowExisting: false
    });
    res.json({ ok: true, id: client.id, expires_at: client.expires_at, message: 'Device activated' });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/admin/plug-device', admin, async (req, res) => {
  try {
    const client = await activate({
      deviceId: req.body.deviceId || req.body.device_id,
      nickname: req.body.nickname,
      resellerId: req.body.resellerId || req.body.reseller_id || null,
      plugId: req.body.plugId || req.body.plug_id,
      days: req.body.days,
      network: req.body.network,
      hostNetwork: req.body.hostNetwork || req.body.host_network,
      allowExisting: false
    });
    res.json({ ok: true, id: client.id, expires_at: client.expires_at, message: 'Device activated' });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/admin/clients/:id/plugs', admin, async (req, res) => {
  const clientId = Number(req.params.id);
  const plugId = Number(req.body.plugId || req.body.plug_id);
  if (!Number.isInteger(clientId) || clientId <= 0 || !Number.isInteger(plugId) || plugId <= 0)
    return res.status(400).json({ error: 'Invalid client or plug ID' });
  const c = await run('SELECT id FROM clients WHERE id=?', [clientId]);
  const p = await run('SELECT id FROM plugs WHERE id=? AND active=1', [plugId]);
  if (!c.rows.length || !p.rows.length) return res.status(404).json({ error: 'Client or active plug not found' });
  await run('INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)', [clientId, plugId]);
  await logAction(null, String(clientId), String(plugId), 'client_plug_added');
  res.json({ ok: true });
});
app.put('/api/admin/clients/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  const r = await run('SELECT * FROM clients WHERE id=?', [id]);
  const client = r.rows[0];
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const b = req.body;
  if (b.status !== undefined && !['active','blocked','expired'].includes(b.status))
    return res.status(400).json({ error: 'Invalid client status' });
  let daysLeft = Number(client.days_left || 0);
  if (b.days_left !== undefined) {
    daysLeft = Number(b.days_left);
    if (!Number.isInteger(daysLeft) || daysLeft < 0 || daysLeft > 3650) return res.status(400).json({ error: 'Invalid days remaining' });
  }
  const dataLimit = b.data_limit_gb !== undefined ? Number(b.data_limit_gb) : Number(client.data_limit_gb || 0);
  if (!Number.isFinite(dataLimit) || dataLimit < 0) return res.status(400).json({ error: 'Invalid data limit' });
  const expiresAt = b.days_left !== undefined ? expiry(daysLeft) : client.expires_at;
  await run(
    `UPDATE clients SET nickname=?, status=?, network=?, host_network=?, days_left=?, data_limit_gb=?, expires_at=? WHERE id=?`,
    [b.nickname ?? client.nickname, b.status ?? client.status, b.network ?? client.network,
     b.host_network ?? client.host_network, daysLeft, dataLimit, expiresAt, id]
  );
  await logAction(null, client.device_id, client.plan_name || '', 'client_updated');
  res.json({ ok: true });
});
app.delete('/api/admin/clients/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  await run('DELETE FROM client_plugs WHERE client_id=?', [id]);
  await run('DELETE FROM clients WHERE id=?', [id]);
  await logAction(null, String(id), '', 'client_deleted');
  res.json({ ok: true });
});

/* DASHBOARD + HISTORY */
app.get('/api/admin/dashboard', admin, async (req, res) => {
  const clients = await run('SELECT COUNT(*) AS total FROM clients');
  const activeClients = await run("SELECT COUNT(*) AS total FROM clients WHERE status='active' AND expires_at > ?", [new Date().toISOString()]);
  const expired = await run("SELECT COUNT(*) AS total FROM clients WHERE status!='active' OR expires_at <= ?", [new Date().toISOString()]);
  const blocked = await run("SELECT COUNT(*) AS total FROM clients WHERE status='blocked'");
  const resellers = await run('SELECT COUNT(*) AS total FROM resellers');
  const plugs = await run('SELECT COUNT(*) AS total FROM plugs');
  const activePlugs = await run('SELECT COUNT(*) AS total FROM plugs WHERE active=1');
  const servers = await run('SELECT COUNT(*) AS total FROM servers');
  const dataUsed = await run('SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients');
  res.json({
    ok: true,
    clients: Number(clients.rows[0].total),
    devices: Number(clients.rows[0].total),
    activeClients: Number(activeClients.rows[0].total),
    online: Number(activeClients.rows[0].total),
    expired: Number(expired.rows[0].total),
    blocked: Number(blocked.rows[0].total),
    resellers: Number(resellers.rows[0].total),
    plugs: Number(plugs.rows[0].total),
    activePlugs: Number(activePlugs.rows[0].total),
    servers: Number(servers.rows[0].total),
    data_used_gb: Number(dataUsed.rows[0].total)
  });
});
app.get('/api/admin/history', admin, async (req, res) => {
  const r = await run('SELECT * FROM history ORDER BY id DESC LIMIT 200');
  res.json({ ok: true, history: r.rows });
});

/* ANNOUNCEMENTS */
app.get('/api/admin/announcements', admin, async (req, res) => {
  const r = await run('SELECT * FROM announcements ORDER BY id DESC');
  res.json({ ok: true, announcements: r.rows });
});
app.post('/api/admin/announcements', admin, async (req, res) => {
  const title = textValue(req.body.title, 200);
  const body = textValue(req.body.body, 5000) ? req.body.body.trim()
    : textValue(req.body.message, 5000) ? req.body.message.trim() : '';
  if (!title || !body) return res.status(400).json({ error: 'Title and message are required' });
  const r = await run('INSERT INTO announcements (title,body) VALUES (?,?)', [title, body]);
  await logAction(null, 'admin', title, 'announcement_created');
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});
app.delete('/api/admin/announcements/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid announcement ID' });
  await run('DELETE FROM announcements WHERE id=?', [id]);
  await logAction(null, 'admin', String(id), 'announcement_deleted');
  res.json({ ok: true });
});

/* RESELLER AUTH */
async function resellerAuth(req, res, next) {
  try {
    const bearer = token(req);
    if (!bearer) return res.status(401).json({ error: 'Authentication required' });
    const payload = jwt.verify(bearer, JWT_SECRET);
    if (payload.role !== 'reseller' || !payload.id) return res.status(403).json({ error: 'Reseller access required' });
    const r = await run('SELECT * FROM resellers WHERE id=?', [payload.id]);
    const reseller = r.rows[0];
    if (!reseller || reseller.status !== 'active') return res.status(403).json({ error: 'Reseller account inactive' });
    req.reseller = reseller;
    next();
  } catch { return res.status(401).json({ error: 'Invalid or expired token' }); }
}

/* RESELLER ROUTES */
app.get('/api/reseller/plugs', resellerAuth, async (req, res) => {
  const r = await run(
    `SELECT p.* FROM plugs p INNER JOIN reseller_plugs rp ON rp.plug_id=p.id
     WHERE rp.reseller_id=? AND p.active=1 AND rp.allowed=1 ORDER BY p.id DESC`,
    [req.reseller.id]);
  res.json({ ok: true, plugs: r.rows });
});
app.get('/api/reseller/stats', resellerAuth, async (req, res) => {
  const clients = await run('SELECT COUNT(*) AS total FROM clients WHERE reseller_id=?', [req.reseller.id]);
  const active = await run("SELECT COUNT(*) AS total FROM clients WHERE reseller_id=? AND status='active' AND expires_at > ?", [req.reseller.id, new Date().toISOString()]);
  const dataUsed = await run('SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients WHERE reseller_id=?', [req.reseller.id]);
  const today = await run("SELECT COUNT(*) AS total FROM clients WHERE reseller_id=? AND date(created_at)=date('now')", [req.reseller.id]);
  const month = await run("SELECT COUNT(*) AS total FROM clients WHERE reseller_id=? AND strftime('%Y-%m', created_at)=strftime('%Y-%m','now')", [req.reseller.id]);
  res.json({
    ok: true,
    clients: Number(clients.rows[0].total),
    people_plugged: Number(clients.rows[0].total),
    activeClients: Number(active.rows[0].total),
    total_data_used: Number(dataUsed.rows[0].total),
    today_sold: Number(today.rows[0].total),
    today_count: Number(today.rows[0].total),
    month_generated: Number(month.rows[0].total)
  });
});
app.get('/api/reseller/clients', resellerAuth, async (req, res) => {
  const r = await run('SELECT * FROM clients WHERE reseller_id=? ORDER BY id DESC', [req.reseller.id]);
  res.json({ ok: true, clients: r.rows });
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
      hostNetwork: req.body.hostNetwork || req.body.host_network,
      allowExisting: false
    });
    res.json({ ok: true, id: client.id, expires_at: client.expires_at, message: 'Device activated' });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.put('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  const r = await run('SELECT * FROM clients WHERE id=? AND reseller_id=?', [id, req.reseller.id]);
  const client = r.rows[0];
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const b = req.body;
  if (b.status !== undefined && !['active','blocked','expired'].includes(b.status))
    return res.status(400).json({ error: 'Invalid client status' });
  const daysLeft = b.days_left !== undefined ? Number(b.days_left) : Number(client.days_left || 0);
  const dataLimit = b.data_limit_gb !== undefined ? Number(b.data_limit_gb) : Number(client.data_limit_gb || 0);
  if (!Number.isInteger(daysLeft) || daysLeft < 0 || daysLeft > 3650 || !Number.isFinite(dataLimit) || dataLimit < 0)
    return res.status(400).json({ error: 'Invalid customer limits' });
  const expiresAt = b.days_left !== undefined ? expiry(daysLeft) : client.expires_at;
  await run(
    `UPDATE clients SET nickname=?, status=?, days_left=?, data_limit_gb=?, expires_at=? WHERE id=?`,
    [b.nickname ?? client.nickname, b.status ?? client.status, daysLeft, dataLimit, expiresAt, id]
  );
  await logAction(req.reseller.id, client.device_id, client.plan_name || '', 'client_updated');
  res.json({ ok: true });
});
app.delete('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client ID' });
  const r = await run('SELECT * FROM clients WHERE id=? AND reseller_id=?', [id, req.reseller.id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Client not found' });
  await run('DELETE FROM client_plugs WHERE client_id=?', [id]);
  await run('DELETE FROM clients WHERE id=?', [id]);
  await logAction(req.reseller.id, String(id), '', 'client_deleted');
  res.json({ ok: true });
});
app.get('/api/reseller/history', resellerAuth, async (req, res) => {
  const r = await run('SELECT * FROM history WHERE reseller_id=? ORDER BY id DESC LIMIT 100', [req.reseller.id]);
  res.json({ ok: true, history: r.rows });
});
app.get('/api/reseller/announcements', resellerAuth, async (req, res) => {
  const r = await run('SELECT * FROM announcements ORDER BY id DESC LIMIT 100');
  res.json({ ok: true, announcements: r.rows });
});

/* CLIENT ROUTES */
app.get('/api/client/profile', async (req, res) => {
  const deviceId = req.query.device_id || req.query.deviceId;
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  const r = await run('SELECT * FROM clients WHERE device_id=?', [deviceId]);
  if (!r.rows.length) return res.json({ status: 'unlinked' });
  const client = r.rows[0];
  const days = remainingDays(client.expires_at);

  if (client.status === 'blocked') {
    return res.json({ status: 'blocked', days_left: 0, network: client.network, host_network: client.host_network,
      data_limit_gb: Number(client.data_limit_gb || 0), data_used_gb: Number(client.data_used_gb || 0) });
  }
  if (client.status !== 'active' || days <= 0) {
    return res.json({ status: 'expired', days_left: 0, network: client.network, host_network: client.host_network,
      data_limit_gb: Number(client.data_limit_gb || 0), data_used_gb: Number(client.data_used_gb || 0) });
  }

  const plug = await findPlugForClient(client);
  const expiresAt = client.expires_at ? new Date(client.expires_at) : null;

  await run('UPDATE clients SET last_seen=CURRENT_TIMESTAMP, days_left=? WHERE id=?', [days, client.id]);

  res.json({
    status: 'active',
    subscription_url: (plug && plug.config) ? plug.config : '',
    server_name: (plug && plug.name) ? plug.name : (client.plan_name || 'FS VPN Node'),
    plan_name: (plug && plug.name) ? plug.name : (client.plan_name || ''),
    network: client.network || 'all',
    host_network: client.host_network || 'all',
    valid_until: expiresAt ? expiresAt.toISOString().slice(0, 10) : '',
    days_left: `${days} days left`,
    data_limit_gb: Number(client.data_limit_gb || 0),
    data_used_gb: Number(client.data_used_gb || 0)
  });
});

app.get('/api/client/announcements', async (req, res) => {
  const r = await run('SELECT title,body,date FROM announcements ORDER BY id DESC LIMIT 20');
  res.json(r.rows);
});

app.post('/api/client/heartbeat', async (req, res) => {
  const deviceId = req.body.device_id || req.body.deviceId;
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  const r = await run('SELECT * FROM clients WHERE device_id=?', [deviceId]);
  if (!r.rows.length) return res.status(404).json({ error: 'Client not found' });
  const client = r.rows[0];
  if (client.status !== 'active' || remainingDays(client.expires_at) <= 0)
    return res.status(403).json({ error: 'Subscription expired or blocked' });
  const downMB = Number(req.body.down_mb || 0);
  const upMB = Number(req.body.up_mb || 0);
  if (!Number.isFinite(downMB) || !Number.isFinite(upMB) || downMB < 0 || upMB < 0)
    return res.status(400).json({ error: 'Invalid usage values' });
  const usedGB = (downMB + upMB) / 1024;
  await run('UPDATE clients SET data_used_gb=data_used_gb+?, last_seen=CURRENT_TIMESTAMP WHERE id=?', [usedGB, client.id]);
  res.json({ ok: true });
});

app.post('/api/client/message', async (req, res) => {
  const deviceId = req.body.device_id || req.body.deviceId;
  const message = String(req.body.text || '');
  if (!deviceValid(deviceId) || !message.trim()) return res.status(400).json({ error: 'device_id and text required' });
  res.json({ ok: true });
});

app.post('/api/client/request', async (req, res) => {
  const deviceId = req.body.device_id || req.body.deviceId;
  if (!deviceValid(deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  res.json({ ok: true });
});

/* ERROR HANDLER */
app.use((error, req, res, next) => {
  console.error('API error:', error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;