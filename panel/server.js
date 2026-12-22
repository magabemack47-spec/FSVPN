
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

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters.');
}
if (!TURSO_DATABASE_URL || !TURSO_AUTH_TOKEN) {
  throw new Error('Turso database settings are required.');
}
if (!ADMIN_USERNAME || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
  throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD (12+ characters).');
}

const db = createClient({
  url: TURSO_DATABASE_URL,
  authToken: TURSO_AUTH_TOKEN
});

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const protocols = [
  'VLESS',
  'VMess',
  'Trojan',
  'Shadowsocks',
  'SOCKS',
  'HTTP'
];

async function run(sql, args = []) {
  return db.execute({ sql, args });
}

async function initDb() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      network TEXT DEFAULT 'all',
      protocol TEXT DEFAULT 'VLESS',
      config TEXT DEFAULT '',
      subscription_url TEXT DEFAULT '',
      status TEXT DEFAULT 'up',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS resellers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      allowed_networks TEXT DEFAULT 'all',
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS plugs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      network TEXT DEFAULT 'all',
      host_network TEXT DEFAULT 'all',
      data_limit_gb REAL DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT UNIQUE NOT NULL,
      nickname TEXT DEFAULT '',
      reseller_id INTEGER,
      plug_id INTEGER,
      network TEXT DEFAULT 'all',
      host_network TEXT DEFAULT 'all',
      plan_name TEXT DEFAULT '',
      days_left INTEGER DEFAULT 0,
      data_limit_gb REAL DEFAULT 0,
      data_used_gb REAL DEFAULT 0,
      expires_at TEXT,
      status TEXT DEFAULT 'active',
      last_seen TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS client_plugs (
      client_id INTEGER NOT NULL,
      plug_id INTEGER NOT NULL,
      PRIMARY KEY (client_id, plug_id)
    )`,
    `CREATE TABLE IF NOT EXISTS reseller_plugs (
      reseller_id INTEGER NOT NULL,
      plug_id INTEGER NOT NULL,
      allowed INTEGER DEFAULT 1,
      PRIMARY KEY (reseller_id, plug_id)
    )`,
    `CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reseller_id INTEGER,
      device_id TEXT,
      plug_name TEXT,
      action TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reseller_id INTEGER,
      title TEXT,
      body TEXT,
      date TEXT DEFAULT CURRENT_TIMESTAMP
    )`
  ];

  for (const sql of statements) await run(sql);

  const existing = await run(
    "SELECT value FROM settings WHERE key='admin_hash'"
  );

  if (!existing.rows.length) {
    await run(
      "INSERT OR REPLACE INTO settings (key,value) VALUES ('admin_user',?)",
      [ADMIN_USERNAME]
    );
    await run(
      "INSERT OR REPLACE INTO settings (key,value) VALUES ('admin_hash',?)",
      [bcrypt.hashSync(ADMIN_PASSWORD, 12)]
    );
  }
}

const ready = initDb();

app.use(async (req, res, next) => {
  try {
    await ready;
    next();
  } catch (e) {
    console.error(e);
    res.status(503).json({ error: 'Database unavailable' });
  }
});

function textValue(v, max = 200) {
  return typeof v === 'string' && v.trim().length > 0 &&
    v.trim().length <= max;
}

function deviceValid(v) {
  return textValue(v, 200) && /^[A-Za-z0-9._:-]+$/.test(v.trim());
}

function token(req) {
  return (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
}

function auth(role) {
  return (req, res, next) => {
    try {
      const p = jwt.verify(token(req), JWT_SECRET);
      if (p.role !== role) {
        return res.status(403).json({ error: 'Access denied' });
      }
      if (role === 'reseller') req.resellerId = Number(p.id);
      next();
    } catch {
      res.status(401).json({ error: 'Unauthorized' });
    }
  };
}

const admin = auth('admin');
const resellerAuth = auth('reseller');

function expiry(days) {
  const d = new Date();
  d.setDate(d.getDate() + Number(days));
  return d.toISOString();
}

async function resellerActive(id) {
  const r = await run('SELECT * FROM resellers WHERE id=?', [id]);
  return r.rows[0] || null;
}

async function getClientPlugs(id) {
  const r = await run(
    `SELECT p.* FROM client_plugs cp
     JOIN plugs p ON p.id=cp.plug_id
     WHERE cp.client_id=? ORDER BY p.id`,
    [id]
  );
  return r.rows;
}

async function canUsePlug(resellerId, plugId) {
  const r = await run(
    `SELECT allowed FROM reseller_plugs
     WHERE reseller_id=? AND plug_id=?`,
    [resellerId, plugId]
  );
  return r.rows.length > 0 && Number(r.rows[0].allowed) === 1;
}

async function logAction(resellerId, deviceId, plug, action) {
  await run(
    `INSERT INTO history
     (reseller_id,device_id,plug_name,action)
     VALUES (?,?,?,?)`,
    [resellerId || null, deviceId, plug.name, action]
  );
}

app.get('/', (req, res) => {
  res.send('FS VPN API is running');
});

app.get('/admin', (req, res) => {
  res.send('FS VPN Admin Panel');
});

/* LOGIN */

app.post('/api/admin/login', async (req, res) => {
  const u = String(req.body.username || '');
  const p = String(req.body.password || '');

  const a = await run(
    "SELECT value FROM settings WHERE key='admin_user'"
  );
  const h = await run(
    "SELECT value FROM settings WHERE key='admin_hash'"
  );

  if (u !== a.rows[0]?.value ||
      !bcrypt.compareSync(p, h.rows[0]?.value || '$2b$12$invalid')) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  res.json({
    token: jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '12h' })
  });
});

app.post('/api/reseller/login', async (req, res) => {
  const r = await run(
    'SELECT * FROM resellers WHERE username=?',
    [String(req.body.username || '')]
  );
  const row = r.rows[0];

  if (!row || row.status !== 'active' ||
      !bcrypt.compareSync(
        String(req.body.password || ''),
        row.password_hash
      )) {
    return res.status(401).json({ error: 'Invalid credentials or blocked account' });
  }

  res.json({
    token: jwt.sign(
      { role: 'reseller', id: Number(row.id) },
      JWT_SECRET,
      { expiresIn: '12h' }
    ),
    reseller_id: row.id,
    username: row.username
  });
});

app.post('/api/admin/change-password', admin, async (req, res) => {
  const p = String(req.body.new_password || '');
  if (p.length < 12) {
    return res.status(400).json({ error: 'Password must be 12 characters or longer' });
  }
  await run(
    "UPDATE settings SET value=? WHERE key='admin_hash'",
    [bcrypt.hashSync(p, 12)]
  );
  res.json({ ok: true });
});

/* SERVERS */

app.get('/api/admin/servers', admin, async (req, res) => {
  const r = await run('SELECT * FROM servers ORDER BY id DESC');
  res.json(r.rows);
});

app.post('/api/admin/servers', admin, async (req, res) => {
  const b = req.body;
  if (!textValue(b.name, 120)) {
    return res.status(400).json({ error: 'Server name required' });
  }
  const protocol = protocols.find(
    p => p.toLowerCase() === String(b.protocol || 'VLESS').toLowerCase()
  );
  if (!protocol) return res.status(400).json({ error: 'Unsupported protocol' });

  const r = await run(
    `INSERT INTO servers
     (name,network,protocol,config,subscription_url,status)
     VALUES (?,?,?,?,?,?)`,
    [
      b.name.trim(),
      b.network || 'all',
      protocol,
      String(b.config || ''),
      String(b.subscription_url || ''),
      b.status === 'down' ? 'down' : 'up'
    ]
  );
  res.json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/admin/servers/:id', admin, async (req, res) => {
  const r = await run('SELECT * FROM servers WHERE id=?', [req.params.id]);
  const old = r.rows[0];
  if (!old) return res.status(404).json({ error: 'Server not found' });

  const b = req.body;
  const protocol = b.protocol
    ? protocols.find(p => p.toLowerCase() === String(b.protocol).toLowerCase())
    : old.protocol;
  if (!protocol) return res.status(400).json({ error: 'Unsupported protocol' });

  await run(
    `UPDATE servers SET name=?,network=?,protocol=?,config=?,
     subscription_url=?,status=? WHERE id=?`,
    [
      b.name ?? old.name,
      b.network ?? old.network,
      protocol,
      b.config ?? old.config,
      b.subscription_url ?? old.subscription_url,
      b.status ?? old.status,
      old.id
    ]
  );
  res.json({ ok: true });
});

app.delete('/api/admin/servers/:id', admin, async (req, res) => {
  await run('DELETE FROM servers WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/admin/servers/health', admin, async (req, res) => {
  const r = await run('SELECT id,name,status,protocol FROM servers ORDER BY id DESC');
  res.json({
    checked_at: new Date().toISOString(),
    servers: r.rows.map(s => ({
      ...s,
      latency_ms: null,
      status: s.status === 'up' ? 'configured' : 'offline'
    }))
  });
});

/* RESELLERS */

app.get('/api/admin/resellers', admin, async (req, res) => {
  const r = await run(`
    SELECT r.*,
    (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id) AS clients_count
    FROM resellers r ORDER BY r.id DESC
  `);
  res.json(r.rows);
});

app.post('/api/admin/resellers', admin, async (req, res) => {
  const b = req.body;
  if (!textValue(b.username, 80) || String(b.password || '').length < 8) {
    return res.status(400).json({ error: 'Username and password (8+ characters) required' });
  }

  try {
    const r = await run(
      `INSERT INTO resellers (username,password_hash,allowed_networks)
       VALUES (?,?,?)`,
      [
        b.username.trim(),
        bcrypt.hashSync(String(b.password), 12),
        b.allowed_networks || 'all'
      ]
    );

    const id = Number(r.lastInsertRowid);
    const plugs = await run('SELECT id FROM plugs WHERE active=1');
    for (const p of plugs.rows) {
      await run(
        'INSERT OR IGNORE INTO reseller_plugs (reseller_id,plug_id,allowed) VALUES (?,?,1)',
        [id, p.id]
      );
    }
    res.json({ id });
  } catch {
    res.status(400).json({ error: 'Could not create reseller; username may exist' });
  }
});

app.put('/api/admin/resellers/:id', admin, async (req, res) => {
  const r = await run('SELECT * FROM resellers WHERE id=?', [req.params.id]);
  const old = r.rows[0];
  if (!old) return res.status(404).json({ error: 'Reseller not found' });

  const b = req.body;
  if (b.status && !['active', 'blocked'].includes(b.status)) {
    return res.status(400).json({ error: 'Invalid reseller status' });
  }

  await run(
    'UPDATE resellers SET status=?,allowed_networks=? WHERE id=?',
    [b.status ?? old.status, b.allowed_networks ?? old.allowed_networks, old.id]
  );

  if (b.password) {
    if (String(b.password).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    await run(
      'UPDATE resellers SET password_hash=? WHERE id=?',
      [bcrypt.hashSync(String(b.password), 12), old.id]
    );
  }
  res.json({ ok: true });
});

app.delete('/api/admin/resellers/:id', admin, async (req, res) => {
  await run('UPDATE clients SET reseller_id=NULL WHERE reseller_id=?', [req.params.id]);
  await run('UPDATE history SET reseller_id=NULL WHERE reseller_id=?', [req.params.id]);
  await run('DELETE FROM reseller_plugs WHERE reseller_id=?', [req.params.id]);
  await run('DELETE FROM resellers WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});

/* RESELLER PLUG PERMISSIONS */

app.get('/api/admin/resellers/:id/plugs', admin, async (req, res) => {
  const r = await run(
    `SELECT p.*, COALESCE(rp.allowed,0) AS allowed
     FROM plugs p
     LEFT JOIN reseller_plugs rp
       ON rp.plug_id=p.id AND rp.reseller_id=?
     ORDER BY p.id DESC`,
    [req.params.id]
  );
  res.json(r.rows);
});

app.put('/api/admin/resellers/:id/plugs/:plugId', admin, async (req, res) => {
  const allowed = req.body.allowed ? 1 : 0;

  await run(
    `INSERT INTO reseller_plugs (reseller_id,plug_id,allowed)
     VALUES (?,?,?)
     ON CONFLICT(reseller_id,plug_id)
     DO UPDATE SET allowed=excluded.allowed`,
    [req.params.id, req.params.plugId, allowed]
  );

  res.json({ ok: true });
});

/* PLUGS */

app.get('/api/admin/plugs', admin, async (req, res) => {
  const r = await run('SELECT * FROM plugs ORDER BY id DESC');
  res.json(r.rows);
});

app.post('/api/admin/plugs', admin, async (req, res) => {
  const b = req.body;

  if (!textValue(b.name, 120)) {
    return res.status(400).json({ error: 'Plug name required' });
  }

  const r = await run(
    `INSERT INTO plugs
     (name,network,host_network,data_limit_gb,active)
     VALUES (?,?,?,?,?)`,
    [
      b.name.trim(),
      b.network || 'all',
      b.host_network || 'all',
      Math.max(0, Number(b.data_limit_gb) || 0),
      b.active === false ? 0 : 1
    ]
  );

  const id = Number(r.lastInsertRowid);
  const resellers = await run('SELECT id FROM resellers');

  for (const reseller of resellers.rows) {
    await run(
      `INSERT OR IGNORE INTO reseller_plugs
       (reseller_id,plug_id,allowed) VALUES (?,?,1)`,
      [reseller.id, id]
    );
  }

  res.json({ id });
});

app.put('/api/admin/plugs/:id', admin, async (req, res) => {
  const r = await run('SELECT * FROM plugs WHERE id=?', [req.params.id]);
  const old = r.rows[0];

  if (!old) return res.status(404).json({ error: 'Plug not found' });

  const b = req.body;

  await run(
    `UPDATE plugs SET name=?,network=?,host_network=?,
     data_limit_gb=?,active=? WHERE id=?`,
    [
      b.name ?? old.name,
      b.network ?? old.network,
      b.host_network ?? old.host_network,
      b.data_limit_gb === undefined
        ? old.data_limit_gb
        : Math.max(0, Number(b.data_limit_gb) || 0),
      b.active === undefined ? old.active : (b.active ? 1 : 0),
      old.id
    ]
  );

  res.json({ ok: true });
});

app.delete('/api/admin/plugs/:id', admin, async (req, res) => {
  await run('DELETE FROM client_plugs WHERE plug_id=?', [req.params.id]);
  await run('DELETE FROM reseller_plugs WHERE plug_id=?', [req.params.id]);
  await run('UPDATE clients SET plug_id=NULL WHERE plug_id=?', [req.params.id]);
  await run('DELETE FROM plugs WHERE id=?', [req.params.id]);

  res.json({ ok: true });
});

/* CLIENT ACTIVATION HELPER */

async function activate({
  deviceId,
  nickname = '',
  resellerId = null,
  plugId,
  days = 30,
  network = 'all',
  hostNetwork = 'all',
  allowExisting = false
}) {
  if (!deviceValid(deviceId)) {
    throw new Error('A valid device ID is required');
  }

  const daysNumber = Number(days);

  if (!Number.isInteger(daysNumber) || daysNumber < 1 || daysNumber > 3650) {
    throw new Error('Days must be between 1 and 3650');
  }

  const plugResult = await run(
    'SELECT * FROM plugs WHERE id=? AND active=1',
    [plugId]
  );

  const plug = plugResult.rows[0];

  if (!plug) throw new Error('Plug not found or inactive');

  if (resellerId !== null) {
    const reseller = await resellerActive(resellerId);

    if (!reseller || reseller.status !== 'active') {
      throw new Error('Reseller account is blocked or unavailable');
    }

    if (!(await canUsePlug(resellerId, plugId))) {
      throw new Error('You are not allowed to use this plug');
    }
  }

  const existingResult = await run(
    'SELECT * FROM clients WHERE device_id=?',
    [deviceId.trim()]
  );

  const existing = existingResult.rows[0];

  if (existing) {
    if (!allowExisting) {
      throw new Error('Device is already registered');
    }

    if (
      resellerId !== null &&
      existing.reseller_id !== null &&
      Number(existing.reseller_id) !== Number(resellerId)
    ) {
      throw new Error('This device belongs to another reseller');
    }

    await run(
      `INSERT OR IGNORE INTO client_plugs (client_id,plug_id)
       VALUES (?,?)`,
      [existing.id, plugId]
    );

    await run(
      `UPDATE clients SET
       reseller_id=COALESCE(reseller_id,?),
       plug_id=?,nickname=?,network=?,host_network=?,
       plan_name=?,status='active'
       WHERE id=?`,
      [
        resellerId,
        plugId,
        nickname,
        network,
        hostNetwork,
        plug.name,
        existing.id
      ]
    );

    await logAction(resellerId, deviceId, plug, 'Plug added');

    return { id: Number(existing.id), existing: true };
  }

  const expiresAt = expiry(daysNumber);

  const inserted = await run(
    `INSERT INTO clients
     (device_id,nickname,reseller_id,plug_id,network,
      host_network,plan_name,days_left,data_limit_gb,
      data_used_gb,expires_at,status)
     VALUES (?,?,?,?,?,?,?,?,?,0,?,'active')`,
    [
      deviceId.trim(),
      nickname,
      resellerId,
      plugId,
      network,
      hostNetwork,
      plug.name,
      daysNumber,
      Number(plug.data_limit_gb) || 0,
      expiresAt
    ]
  );

  const clientId = Number(inserted.lastInsertRowid);

  await run(
    'INSERT INTO client_plugs (client_id,plug_id) VALUES (?,?)',
    [clientId, plugId]
  );

  await logAction(resellerId, deviceId, plug, 'Client activated');

  return { id: clientId, existing: false };
}

/* ADMIN CLIENTS */

app.get('/api/admin/clients', admin, async (req, res) => {
  const r = await run(
    `SELECT c.*,r.username AS reseller_username,
     p.name AS plug_name
     FROM clients c
     LEFT JOIN resellers r ON r.id=c.reseller_id
     LEFT JOIN plugs p ON p.id=c.plug_id
     ORDER BY c.id DESC`
  );

  res.json(r.rows);
});

app.post('/api/admin/clients/activate', admin, async (req, res) => {
  try {
    const result = await activate({
      deviceId: String(req.body.device_id || ''),
      nickname: String(req.body.nickname || ''),
      resellerId: null,
      plugId: Number(req.body.plug_id),
      days: Number(req.body.days || 30),
      network: req.body.network || 'all',
      hostNetwork: req.body.host_network || 'all'
    });

    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/admin/clients/:id/plugs', admin, async (req, res) => {
  const clientResult = await run(
    'SELECT * FROM clients WHERE id=?',
    [req.params.id]
  );

  const client = clientResult.rows[0];

  if (!client) return res.status(404).json({ error: 'Client not found' });

  const plugResult = await run(
    'SELECT * FROM plugs WHERE id=? AND active=1',
    [req.body.plug_id]
  );

  const plug = plugResult.rows[0];

  if (!plug) return res.status(404).json({ error: 'Plug not found' });

  await run(
    'INSERT OR IGNORE INTO client_plugs (client_id,plug_id) VALUES (?,?)',
    [client.id, plug.id]
  );

  await run(
    'UPDATE clients SET plug_id=?,plan_name=? WHERE id=?',
    [plug.id, plug.name, client.id]
  );

  await logAction(null, client.device_id, plug, 'Admin added plug');

  res.json({ ok: true });
});

app.put('/api/admin/clients/:id', admin, async (req, res) => {
  const r = await run(
    'SELECT * FROM clients WHERE id=?',
    [req.params.id]
  );

  const old = r.rows[0];

  if (!old) return res.status(404).json({ error: 'Client not found' });

  const b = req.body;

  if (b.status && !['active', 'blocked', 'expired'].includes(b.status)) {
    return res.status(400).json({ error: 'Invalid client status' });
  }

  await run(
    `UPDATE clients SET nickname=?,network=?,host_network=?,
     days_left=?,data_limit_gb=?,data_used_gb=?,status=?
     WHERE id=?`,
    [
      b.nickname ?? old.nickname,
      b.network ?? old.network,
      b.host_network ?? old.host_network,
      b.days_left === undefined ? old.days_left : Math.max(0, Number(b.days_left) || 0),
      b.data_limit_gb === undefined ? old.data_limit_gb : Math.max(0, Number(b.data_limit_gb) || 0),
      b.data_used_gb === undefined ? old.data_used_gb : Math.max(0, Number(b.data_used_gb) || 0),
      b.status ?? old.status,
      old.id
    ]
  );

  res.json({ ok: true });
});

app.delete('/api/admin/clients/:id', admin, async (req, res) => {
  const r = await run(
    'SELECT id FROM clients WHERE id=?',
    [req.params.id]
  );

  if (!r.rows.length) {
    return res.status(404).json({ error: 'Client not found' });
  }

  await run('DELETE FROM client_plugs WHERE client_id=?', [req.params.id]);
  await run('DELETE FROM clients WHERE id=?', [req.params.id]);

  res.json({ ok: true });
});

/* DASHBOARD AND HISTORY */

app.get('/api/admin/dashboard', admin, async (req, res) => {
  const [clients, resellers, plugs, servers] = await Promise.all([
    run('SELECT COUNT(*) AS total FROM clients'),
    run('SELECT COUNT(*) AS total FROM resellers'),
    run('SELECT COUNT(*) AS total FROM plugs'),
    run('SELECT COUNT(*) AS total FROM servers')
  ]);

  res.json({
    clients: Number(clients.rows[0].total),
    resellers: Number(resellers.rows[0].total),
    plugs: Number(plugs.rows[0].total),
    servers: Number(servers.rows[0].total)
  });
});

app.get('/api/admin/history', admin, async (req, res) => {
  const r = await run(
    `SELECT h.*,r.username AS reseller_username
     FROM history h
     LEFT JOIN resellers r ON r.id=h.reseller_id
     ORDER BY h.id DESC LIMIT 500`
  );

  res.json(r.rows);
});

/* ANNOUNCEMENTS */

app.get('/api/admin/announcements', admin, async (req, res) => {
  const r = await run(
    'SELECT * FROM announcements ORDER BY id DESC'
  );
  res.json(r.rows);
});

app.post('/api/admin/announcements', admin, async (req, res) => {
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();

  if (!textValue(title, 150) || !textValue(body, 3000)) {
    return res.status(400).json({ error: 'Valid title and message required' });
  }

  const result = await run(
    'INSERT INTO announcements (title,body) VALUES (?,?)',
    [title, body]
  );

  res.json({ id: Number(result.lastInsertRowid) });
});

app.delete('/api/admin/announcements/:id', admin, async (req, res) => {
  await run('DELETE FROM announcements WHERE id=?', [req.params.id]);
  res.json({ ok: true });
});

/* RESELLER ROUTES */

app.use('/api/reseller', resellerAuth, async (req, res, next) => {
  try {
    const reseller = await resellerActive(req.resellerId);

    if (!reseller || reseller.status !== 'active') {
      return res.status(403).json({ error: 'Reseller account is blocked' });
    }

    next();
  } catch (e) {
    res.status(500).json({ error: 'Could not verify reseller account' });
  }
});

app.get('/api/reseller/plugs', async (req, res) => {
  const r = await run(
    `SELECT p.* FROM plugs p
     JOIN reseller_plugs rp ON rp.plug_id=p.id
     WHERE rp.reseller_id=? AND rp.allowed=1 AND p.active=1
     ORDER BY p.id DESC`,
    [req.resellerId]
  );

  res.json(r.rows);
});

app.get('/api/reseller/stats', async (req, res) => {
  const clients = await run(
    'SELECT COUNT(*) AS total FROM clients WHERE reseller_id=?',
    [req.resellerId]
  );

  const active = await run(
    `SELECT COUNT(*) AS total FROM clients
     WHERE reseller_id=? AND status='active'`,
    [req.resellerId]
  );

  res.json({
    clients: Number(clients.rows[0].total),
    active_clients: Number(active.rows[0].total)
  });
});

app.get('/api/reseller/clients', async (req, res) => {
  const r = await run(
    `SELECT c.*,p.name AS plug_name
     FROM clients c
     LEFT JOIN plugs p ON p.id=c.plug_id
     WHERE c.reseller_id=?
     ORDER BY c.id DESC`,
    [req.resellerId]
  );

  res.json(r.rows);
});

app.post('/api/reseller/activate', async (req, res) => {
  try {
    const result = await activate({
      deviceId: String(req.body.device_id || ''),
      nickname: String(req.body.nickname || ''),
      resellerId: req.resellerId,
      plugId: Number(req.body.plug_id),
      days: Number(req.body.days || 30),
      network: req.body.network || 'all',
      hostNetwork: req.body.host_network || 'all',
      allowExisting: true
    });

    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.put('/api/reseller/clients/:id', async (req, res) => {
  const r = await run(
    'SELECT * FROM clients WHERE id=? AND reseller_id=?',
    [req.params.id, req.resellerId]
  );

  const client = r.rows[0];

  if (!client) return res.status(404).json({ error: 'Client not found' });

  const nickname = req.body.nickname;

  if (nickname !== undefined && typeof nickname !== 'string') {
    return res.status(400).json({ error: 'Invalid nickname' });
  }

  await run(
    'UPDATE clients SET nickname=? WHERE id=? AND reseller_id=?',
    [nickname ?? client.nickname, client.id, req.resellerId]
  );

  res.json({ ok: true });
});

app.delete('/api/reseller/clients/:id', async (req, res) => {
  const r = await run(
    'SELECT id FROM clients WHERE id=? AND reseller_id=?',
    [req.params.id, req.resellerId]
  );

  if (!r.rows.length) {
    return res.status(404).json({ error: 'Client not found' });
  }

  await run('DELETE FROM client_plugs WHERE client_id=?', [req.params.id]);

  await run(
    'DELETE FROM clients WHERE id=? AND reseller_id=?',
    [req.params.id, req.resellerId]
  );

  res.json({ ok: true });
});

app.get('/api/reseller/history', async (req, res) => {
  const r = await run(
    `SELECT * FROM history
     WHERE reseller_id=?
     ORDER BY id DESC LIMIT 300`,
    [req.resellerId]
  );

  res.json(r.rows);
});

app.get('/api/reseller/announcements', async (req, res) => {
  const r = await run(
    `SELECT * FROM announcements
     WHERE reseller_id IS NULL OR reseller_id=?
     ORDER BY id DESC`,
    [req.resellerId]
  );

  res.json(r.rows);
});

/* CLIENT ROUTES */

app.get('/api/client/profile', async (req, res) => {
  const deviceId = String(req.query.device_id || '');

  if (!deviceValid(deviceId)) {
    return res.status(400).json({ error: 'Valid device_id required' });
  }

  const r = await run(
    `SELECT c.*,p.name AS plug_name,
     p.config AS plug_config
     FROM clients c
     LEFT JOIN plugs p ON p.id=c.plug_id
     WHERE c.device_id=?`,
    [deviceId]
  );

  const client = r.rows[0];

  if (!client) return res.status(404).json({ error: 'Client not found' });

  const plugList = await getClientPlugs(client.id);

  res.json({
    device_id: client.device_id,
    nickname: client.nickname,
    status: client.status,
    network: client.network,
    host_network: client.host_network,
    plan_name: client.plan_name,
    days_left: client.days_left,
    data_limit_gb: client.data_limit_gb,
    data_used_gb: client.data_used_gb,
    expires_at: client.expires_at,
    plug_id: client.plug_id,
    plugs: plugList,
    config: client.plug_config || ''
  });
});

app.get('/api/client/announcements', async (req, res) => {
  const r = await run(
    'SELECT id,title,body,date FROM announcements ORDER BY id DESC LIMIT 50'
  );

  res.json(r.rows);
});

app.post('/api/client/heartbeat', async (req, res) => {
  const deviceId = String(req.body.device_id || '');

  if (!deviceValid(deviceId)) {
    return res.status(400).json({ error: 'Valid device_id required' });
  }

  const r = await run(
    `UPDATE clients SET last_seen=CURRENT_TIMESTAMP
     WHERE device_id=?`,
    [deviceId]
  );

  res.json({ ok: true, updated: Number(r.rowsAffected) });
});

/* ERROR HANDLER */

app.use((err, req, res, next) => {
  console.error('API error:', err);

  if (res.headersSent) return next(err);

  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
