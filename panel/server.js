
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
      config TEXT DEFAULT '',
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

  for (const sql of statements) {
    await run(sql);
  }

  try {
    await run("ALTER TABLE plugs ADD COLUMN config TEXT DEFAULT ''");
  } catch (e) {
    if (!String(e.message).toLowerCase().includes('duplicate column')) {
      throw e;
    }
  }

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
  return typeof v === 'string' &&
    v.trim().length > 0 &&
    v.trim().length <= max;
}

function deviceValid(v) {
  return textValue(v, 200) &&
    /^[A-Za-z0-9._:-]+$/.test(v.trim());
}

function token(req) {
  return (req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '');
}

function auth(role) {
  return (req, res, next) => {
    try {
      const p = jwt.verify(token(req), JWT_SECRET);

      if (p.role !== role) {
        return res.status(403).json({ error: 'Access denied' });
      }

      if (role === 'reseller') {
        req.resellerId = Number(p.id);
      }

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
  const r = await run(
    'SELECT * FROM resellers WHERE id=?',
    [id]
  );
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

  return r.rows.length > 0 &&
    Number(r.rows[0].allowed) === 1;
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

  if (
    u !== a.rows[0]?.value ||
    !bcrypt.compareSync(
      p,
      h.rows[0]?.value || '$2b$12$invalid'
    )
  ) {
    return res.status(401).json({
      error: 'Invalid credentials'
    });
  }

  res.json({
    token: jwt.sign(
      { role: 'admin' },
      JWT_SECRET,
      { expiresIn: '12h' }
    )
  });
});

app.post('/api/reseller/login', async (req, res) => {
  const r = await run(
    'SELECT * FROM resellers WHERE username=?',
    [String(req.body.username || '')]
  );

  const row = r.rows[0];

  if (
    !row ||
    row.status !== 'active' ||
    !bcrypt.compareSync(
      String(req.body.password || ''),
      row.password_hash
    )
  ) {
    return res.status(401).json({
      error: 'Invalid credentials or blocked account'
    });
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
    return res.status(400).json({
      error: 'Password must be 12 characters or longer'
    });
  }

  await run(
    "UPDATE settings SET value=? WHERE key='admin_hash'",
    [bcrypt.hashSync(p, 12)]
  );

  res.json({ ok: true });
});

/* SERVERS */

app.get('/api/admin/servers', admin, async (req, res) => {
  const r = await run(
    'SELECT * FROM servers ORDER BY id DESC'
  );
  res.json(r.rows);
});

app.post('/api/admin/servers', admin, async (req, res) => {
  const b = req.body;

  if (!textValue(b.name, 120)) {
    return res.status(400).json({
      error: 'Server name required'
    });
  }

  const protocol = protocols.find(
    p => p.toLowerCase() ===
      String(b.protocol || 'VLESS').toLowerCase()
  );

  if (!protocol) {
    return res.status(400).json({
      error: 'Unsupported protocol'
    });
  }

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
  const r = await run(
    'SELECT * FROM servers WHERE id=?',
    [req.params.id]
  );

  const old = r.rows[0];

  if (!old) {
    return res.status(404).json({
      error: 'Server not found'
    });
  }

  const b = req.body;

  const protocol = b.protocol
    ? protocols.find(
        p => p.toLowerCase() ===
          String(b.protocol).toLowerCase()
      )
    : old.protocol;

  if (!protocol) {
    return res.status(400).json({
      error: 'Unsupported protocol'
    });
  }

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
  await run(
    'DELETE FROM servers WHERE id=?',
    [req.params.id]
  );
  res.json({ ok: true });
});

app.get('/api/admin/servers/health', admin, async (req, res) => {
  const r = await run(
    'SELECT id,name,status,protocol FROM servers ORDER BY id DESC'
  );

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
    (SELECT COUNT(*) FROM clients c
     WHERE c.reseller_id=r.id) AS clients_count
    FROM resellers r ORDER BY r.id DESC
  `);

  res.json(r.rows);
});

app.post('/api/admin/resellers', admin, async (req, res) => {
  const b = req.body;

  if (
    !textValue(b.username, 80) ||
    String(b.password || '').length < 8
  ) {
    return res.status(400).json({
      error: 'Username and password (8+ characters) required'
    });
  }

  try {
    const r = await run(
      `INSERT INTO resellers
       (username,password_hash,allowed_networks)
       VALUES (?,?,?)`,
      [
        b.username.trim(),
        bcrypt.hashSync(String(b.password), 12),
        b.allowed_networks || 'all'
      ]
    );

    const id = Number(r.lastInsertRowid);
    const plugs = await run(
      'SELECT id FROM plugs WHERE active=1'
    );

    for (const p of plugs.rows) {
      await run(
        `INSERT OR IGNORE INTO reseller_plugs
         (reseller_id,plug_id,allowed)
         VALUES (?,?,1)`,
        [id, p.id]
      );
    }

    res.json({ id });
  } catch {
    res.status(400).json({
      error: 'Could not create reseller; username may exist'
    });
  }
});

app.put('/api/admin/resellers/:id', admin, async (req, res) => {
  const r = await run(
    'SELECT * FROM resellers WHERE id=?',
    [req.params.id]
  );

  const old = r.rows[0];

  if (!old) {
    return res.status(404).json({
      error: 'Reseller not found'
    });
  }

  const b = req.body;

  if (
    b.status &&
    !['active', 'blocked'].includes(b.status)
  ) {
    return res.status(400).json({
      error: 'Invalid reseller status'
    });
  }

  if (
    b.password !== undefined &&
    String(b.password).length < 8
  ) {
    return res.status(400).json({
      error: 'Password must be at least 8 characters'
    });
  }

  await run(
    `UPDATE resellers
     SET status=?,allowed_networks=?
     WHERE id=?`,
    [
      b.status ?? old.status,
      b.allowed_networks ?? old.allowed_networks,
      old.id
    ]
  );

  if (b.password) {
    await run(
      'UPDATE resellers SET password_hash=? WHERE id=?',
      [
        bcrypt.hashSync(String(b.password), 12),
        old.id
      ]
    );
  }

  res.json({ ok: true });
});

app.delete('/api/admin/resellers/:id', admin, async (req, res) => {
  await run(
    'UPDATE clients SET reseller_id=NULL WHERE reseller_id=?',
    [req.params.id]
  );

  await run(
    'UPDATE history SET reseller_id=NULL WHERE reseller_id=?',
    [req.params.id]
  );

  await run(
    'DELETE FROM reseller_plugs WHERE reseller_id=?',
    [req.params.id]
  );

  await run(
    'DELETE FROM resellers WHERE id=?',
    [req.params.id]
  );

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
    `INSERT INTO reseller_plugs
     (reseller_id,plug_id,allowed)
     VALUES (?,?,?)
     ON CONFLICT(reseller_id,plug_id)
     DO UPDATE SET allowed=excluded.allowed`,
    [req.params.id, req.params.plugId, allowed]
  );

  res.json({ ok: true });
});
// =========================
// ADMIN PLUGS
// =========================

app.get('/api/admin/plugs', admin, async (req, res) => {
  const result = await run(
    `SELECT * FROM plugs ORDER BY id DESC`
  );

  res.json({ ok: true, plugs: result.rows });
});

app.post('/api/admin/plugs', admin, async (req, res) => {
  const name = textValue(req.body.name);
  const protocol = textValue(req.body.protocol);
  const config = textValue(req.body.config);
  const description = textValue(req.body.description);

  if (!name || !protocol) {
    return res.status(400).json({ error: 'Name and protocol are required' });
  }

  if (!protocols.includes(protocol)) {
    return res.status(400).json({ error: 'Invalid protocol' });
  }

  const result = await run(
    `INSERT INTO plugs (name, protocol, description, config, active)
     VALUES (?, ?, ?, ?, 1)`,
    [name, protocol, description, config]
  );

  await logAction('admin', 'plug_created', `Created plug ${name}`);

  res.json({ ok: true, id: Number(result.lastInsertRowid) });
});

app.put('/api/admin/plugs/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  const name = textValue(req.body.name);
  const protocol = textValue(req.body.protocol);
  const description = textValue(req.body.description);
  const config = textValue(req.body.config);
  const active = req.body.active ? 1 : 0;

  if (!id || !name || !protocol) {
    return res.status(400).json({ error: 'Invalid plug details' });
  }

  if (!protocols.includes(protocol)) {
    return res.status(400).json({ error: 'Invalid protocol' });
  }

  await run(
    `UPDATE plugs
     SET name = ?, protocol = ?, description = ?, config = ?, active = ?
     WHERE id = ?`,
    [name, protocol, description, config, active, id]
  );

  await logAction('admin', 'plug_updated', `Updated plug ${id}`);

  res.json({ ok: true });
});

app.delete('/api/admin/plugs/:id', admin, async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ error: 'Invalid plug ID' });
  }

  await run(`DELETE FROM client_plugs WHERE plug_id = ?`, [id]);
  await run(`DELETE FROM reseller_plugs WHERE plug_id = ?`, [id]);
  await run(`DELETE FROM plugs WHERE id = ?`, [id]);

  await logAction('admin', 'plug_deleted', `Deleted plug ${id}`);

  res.json({ ok: true });
});


// =========================
// CLIENT ACTIVATION HELPER
// =========================

async function activate({
  deviceId,
  nickname,
  resellerId = null,
  plugId,
  days,
  network = '',
  hostNetwork = '',
  allowExisting = false
}) {
  deviceId = textValue(deviceId);
  nickname = textValue(nickname);
  plugId = Number(plugId);
  days = Number(days);

  if (!deviceValid(deviceId)) {
    throw new Error('Invalid device ID');
  }

  if (!plugId || !Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('Invalid plug or activation period');
  }

  const plugResult = await run(
    `SELECT * FROM plugs WHERE id = ? AND active = 1`,
    [plugId]
  );

  const plug = plugResult.rows[0];

  if (!plug) {
    throw new Error('Plug not found or inactive');
  }

  if (resellerId) {
    if (!(await resellerActive(resellerId))) {
      throw new Error('Reseller account is inactive');
    }

    if (!(await canUsePlug(resellerId, plugId))) {
      throw new Error('You are not allowed to use this plug');
    }
  }

  const existingResult = await run(
    `SELECT * FROM clients WHERE device_id = ?`,
    [deviceId]
  );

  let client = existingResult.rows[0];

  if (client && !allowExisting) {
    throw new Error('This device already has an account');
  }

  if (client) {
    await run(
      `UPDATE clients
       SET nickname = ?, network = ?, host_network = ?
       WHERE id = ?`,
      [nickname, network, hostNetwork, client.id]
    );
  } else {
    const expiresAt = expiry(days);

    const inserted = await run(
      `INSERT INTO clients
       (device_id, nickname, reseller_id, expires_at, network, host_network, active)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
      [deviceId, nickname, resellerId, expiresAt, network, hostNetwork]
    );

    client = {
      id: Number(inserted.lastInsertRowid),
      device_id: deviceId
    };
  }

  await run(
    `INSERT OR IGNORE INTO client_plugs (client_id, plug_id)
     VALUES (?, ?)`,
    [client.id, plugId]
  );

  await logAction(
    resellerId ? `reseller:${resellerId}` : 'admin',
    'client_activated',
    `Activated device ${deviceId} on plug ${plugId}`
  );

  return client;
}


// =========================
// ADMIN CLIENTS
// =========================

app.get('/api/admin/clients', admin, async (req, res) => {
  const result = await run(
    `SELECT c.*, r.username AS reseller_username
     FROM clients c
     LEFT JOIN resellers r ON r.id = c.reseller_id
     ORDER BY c.id DESC`
  );

  res.json({ ok: true, clients: result.rows });
});

app.post('/api/admin/clients/activate', admin, async (req, res) => {
  try {
    const client = await activate({
      deviceId: req.body.deviceId,
      nickname: req.body.nickname,
      resellerId: req.body.resellerId || null,
      plugId: req.body.plugId,
      days: req.body.days,
      network: req.body.network,
      hostNetwork: req.body.hostNetwork,
      allowExisting: false
    });

    res.json({ ok: true, id: client.id });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/admin/clients/:id/plugs', admin, async (req, res) => {
  const clientId = Number(req.params.id);
  const plugId = Number(req.body.plugId);

  if (!clientId || !plugId) {
    return res.status(400).json({ error: 'Invalid client or plug ID' });
  }

  await run(
    `INSERT OR IGNORE INTO client_plugs (client_id, plug_id)
     VALUES (?, ?)`,
    [clientId, plugId]
  );

  await logAction('admin', 'client_plug_added', `Added plug ${plugId} to client ${clientId}`);

  res.json({ ok: true });
});

app.put('/api/admin/clients/:id', admin, async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ error: 'Invalid client ID' });
  }

  const nickname = textValue(req.body.nickname);
  const active = req.body.active ? 1 : 0;
  const network = textValue(req.body.network);
  const hostNetwork = textValue(req.body.hostNetwork);

  await run(
    `UPDATE clients
     SET nickname = ?, active = ?, network = ?, host_network = ?
     WHERE id = ?`,
    [nickname, active, network, hostNetwork, id]
  );

  await logAction('admin', 'client_updated', `Updated client ${id}`);

  res.json({ ok: true });
});

app.delete('/api/admin/clients/:id', admin, async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ error: 'Invalid client ID' });
  }

  await run(`DELETE FROM client_plugs WHERE client_id = ?`, [id]);
  await run(`DELETE FROM clients WHERE id = ?`, [id]);

  await logAction('admin', 'client_deleted', `Deleted client ${id}`);

  res.json({ ok: true });
});


// =========================
// ADMIN DASHBOARD AND HISTORY
// =========================

app.get('/api/admin/dashboard', admin, async (req, res) => {
  const clients = await run(`SELECT COUNT(*) AS total FROM clients`);
  const activeClients = await run(
    `SELECT COUNT(*) AS total FROM clients
     WHERE active = 1 AND expires_at > CURRENT_TIMESTAMP`
  );
  const resellers = await run(`SELECT COUNT(*) AS total FROM resellers`);
  const plugs = await run(`SELECT COUNT(*) AS total FROM plugs`);
  const servers = await run(`SELECT COUNT(*) AS total FROM servers`);

  res.json({
    ok: true,
    clients: Number(clients.rows[0].total),
    activeClients: Number(activeClients.rows[0].total),
    resellers: Number(resellers.rows[0].total),
    plugs: Number(plugs.rows[0].total),
    servers: Number(servers.rows[0].total)
  });
});

app.get('/api/admin/history', admin, async (req, res) => {
  const result = await run(
    `SELECT * FROM history ORDER BY id DESC LIMIT 200`
  );

  res.json({ ok: true, history: result.rows });
});


// =========================
// ADMIN ANNOUNCEMENTS
// =========================

app.get('/api/admin/announcements', admin, async (req, res) => {
  const result = await run(
    `SELECT * FROM announcements ORDER BY id DESC`
  );

  res.json({ ok: true, announcements: result.rows });
});

app.post('/api/admin/announcements', admin, async (req, res) => {
  const title = textValue(req.body.title);
  const message = textValue(req.body.message);

  if (!title || !message) {
    return res.status(400).json({ error: 'Title and message are required' });
  }

  const result = await run(
    `INSERT INTO announcements (title, message, created_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)`,
    [title, message]
  );

  await logAction('admin', 'announcement_created', `Created announcement ${title}`);

  res.json({ ok: true, id: Number(result.lastInsertRowid) });
});

app.delete('/api/admin/announcements/:id', admin, async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ error: 'Invalid announcement ID' });
  }

  await run(`DELETE FROM announcements WHERE id = ?`, [id]);

  await logAction('admin', 'announcement_deleted', `Deleted announcement ${id}`);

  res.json({ ok: true });
});


// =========================
// RESELLER AUTHENTICATION
// =========================

async function resellerAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ')
      ? header.slice(7)
      : '';

    if (!bearer) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const payload = jwt.verify(bearer, JWT_SECRET);

    if (payload.role !== 'reseller' || !payload.id) {
      return res.status(403).json({ error: 'Reseller access required' });
    }

    const result = await run(
      `SELECT * FROM resellers WHERE id = ?`,
      [payload.id]
    );

    const reseller = result.rows[0];

    if (!reseller || !reseller.active || !(await resellerActive(reseller.id))) {
      return res.status(403).json({ error: 'Reseller account inactive' });
    }

    req.reseller = reseller;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

app.use('/api/reseller', resellerAuth);


// =========================
// RESELLER ROUTES
// =========================

app.get('/api/reseller/plugs', async (req, res) => {
  const result = await run(
    `SELECT p.*
     FROM plugs p
     INNER JOIN reseller_plugs rp ON rp.plug_id = p.id
     WHERE rp.reseller_id = ? AND p.active = 1
     ORDER BY p.id DESC`,
    [req.reseller.id]
  );

  res.json({ ok: true, plugs: result.rows });
});

app.get('/api/reseller/stats', async (req, res) => {
  const clients = await run(
    `SELECT COUNT(*) AS total FROM clients WHERE reseller_id = ?`,
    [req.reseller.id]
  );

  const active = await run(
    `SELECT COUNT(*) AS total
     FROM clients
     WHERE reseller_id = ? AND active = 1
       AND expires_at > CURRENT_TIMESTAMP`,
    [req.reseller.id]
  );

  res.json({
    ok: true,
    clients: Number(clients.rows[0].total),
    activeClients: Number(active.rows[0].total)
  });
});

app.get('/api/reseller/clients', async (req, res) => {
  const result = await run(
    `SELECT * FROM clients
     WHERE reseller_id = ?
     ORDER BY id DESC`,
    [req.reseller.id]
  );

  res.json({ ok: true, clients: result.rows });
});

app.post('/api/reseller/activate', async (req, res) => {
  try {
    const client = await activate({
      deviceId: req.body.deviceId,
      nickname: req.body.nickname,
      resellerId: req.reseller.id,
      plugId: req.body.plugId,
      days: req.body.days,
      network: req.body.network,
      hostNetwork: req.body.hostNetwork,
      allowExisting: false
    });

    res.json({ ok: true, id: client.id });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.put('/api/reseller/clients/:id', async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ error: 'Invalid client ID' });
  }

  const existing = await run(
    `SELECT * FROM clients WHERE id = ? AND reseller_id = ?`,
    [id, req.reseller.id]
  );

  if (!existing.rows[0]) {
    return res.status(404).json({ error: 'Client not found' });
  }

  await run(
    `UPDATE clients SET nickname = ? WHERE id = ?`,
    [textValue(req.body.nickname), id]
  );

  await logAction(
    `reseller:${req.reseller.id}`,
    'client_updated',
    `Updated client ${id}`
  );

  res.json({ ok: true });
});

app.delete('/api/reseller/clients/:id', async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ error: 'Invalid client ID' });
  }

  const existing = await run(
    `SELECT * FROM clients WHERE id = ? AND reseller_id = ?`,
    [id, req.reseller.id]
  );

  if (!existing.rows[0]) {
    return res.status(404).json({ error: 'Client not found' });
  }

  await run(`DELETE FROM client_plugs WHERE client_id = ?`, [id]);
  await run(`DELETE FROM clients WHERE id = ?`, [id]);

  await logAction(
    `reseller:${req.reseller.id}`,
    'client_deleted',
    `Deleted client ${id}`
  );

  res.json({ ok: true });
});

app.get('/api/reseller/history', async (req, res) => {
  const result = await run(
    `SELECT * FROM history
     WHERE actor = ?
     ORDER BY id DESC LIMIT 100`,
    [`reseller:${req.reseller.id}`]
  );

  res.json({ ok: true, history: result.rows });
});

app.get('/api/reseller/announcements', async (req, res) => {
  const result = await run(
    `SELECT * FROM announcements ORDER BY id DESC LIMIT 100`
  );

  res.json({ ok: true, announcements: result.rows });
});


// =========================
// CLIENT ROUTES
// =========================

app.get('/api/client/profile', async (req, res) => {
  const deviceId = textValue(req.query.deviceId);

  if (!deviceValid(deviceId)) {
    return res.status(400).json({ error: 'Invalid device ID' });
  }

  const result = await run(
    `SELECT
       c.id,
       c.device_id,
       c.nickname,
       c.expires_at,
       c.active,
       c.network,
       c.host_network,
       p.id AS plug_id,
       p.name AS plug_name,
       p.protocol AS plug_protocol,
       p.config AS plug_config
     FROM clients c
     LEFT JOIN client_plugs cp ON cp.client_id = c.id
     LEFT JOIN plugs p ON p.id = cp.plug_id
     WHERE c.device_id = ?`,
    [deviceId]
  );

  if (!result.rows.length) {
    return res.status(404).json({ error: 'Client not found' });
  }

  const client = result.rows[0];

  res.json({
    ok: true,
    client: {
      id: client.id,
      deviceId: client.device_id,
      nickname: client.nickname,
      expiresAt: client.expires_at,
      active: Boolean(client.active),
      network: client.network,
      hostNetwork: client.host_network
    },
    plugs: result.rows
      .filter(row => row.plug_id)
      .map(row => ({
        id: row.plug_id,
        name: row.plug_name,
        protocol: row.plug_protocol,
        config: row.plug_config
      }))
  });
});

app.get('/api/client/announcements', async (req, res) => {
  const result = await run(
    `SELECT * FROM announcements ORDER BY id DESC LIMIT 50`
  );

  res.json({ ok: true, announcements: result.rows });
});

app.post('/api/client/heartbeat', async (req, res) => {
  const deviceId = textValue(req.body.deviceId);

  if (!deviceValid(deviceId)) {
    return res.status(400).json({ error: 'Invalid device ID' });
  }

  const result = await run(
    `SELECT id, active, expires_at
     FROM clients WHERE device_id = ?`,
    [deviceId]
  );

  const client = result.rows[0];

  if (!client) {
    return res.status(404).json({ error: 'Client not found' });
  }

  const active =
    Boolean(client.active) &&
    new Date(client.expires_at).getTime() > Date.now();

  res.json({
    ok: true,
    active,
    expiresAt: client.expires_at
  });
});


// =========================
// ERROR HANDLER
// =========================

app.use((err, req, res, next) => {
  console.error('API error:', err);

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: 'Internal server error'
  });
});

module.exports = app;