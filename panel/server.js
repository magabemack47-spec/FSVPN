'use strict';

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@libsql/client');
const path = require('path');
const https = require('https');
const dns = require('dns').promises;
const net = require('net');

const app = express();

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('Set JWT_SECRET to a random secret of at least 32 characters.');
}

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
  throw new Error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required.');
}

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;

function rateLimitLogin(req, res, next) {
  const key = `${req.ip}:${req.path}`;
  const now = Date.now();
  let entry = loginAttempts.get(key);

  if (!entry || now - entry.startedAt > LOGIN_WINDOW_MS) {
    entry = { startedAt: now, count: 0 };
  }

  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return res.status(429).json({
      error: 'Too many login attempts. Try again later.'
    });
  }

  entry.count += 1;
  loginAttempts.set(key, entry);
  next();
}

async function initDb() {
  const tables = [
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      network TEXT DEFAULT 'Telkom',
      subscription_url TEXT,
      status TEXT DEFAULT 'up',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS resellers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE,
      password_hash TEXT,
      daily_target REAL DEFAULT 50,
      monthly_target REAL DEFAULT 600,
      allowed_networks TEXT DEFAULT 'all',
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS plugs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      network TEXT DEFAULT 'Telkom',
      host_network TEXT DEFAULT 'Telkom',
      data_limit_gb REAL DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT UNIQUE,
      nickname TEXT,
      reseller_id INTEGER,
      plug_id INTEGER,
      network TEXT DEFAULT 'Telkom',
      host_network TEXT DEFAULT 'Telkom',
      plan_name TEXT,
      days_left INTEGER DEFAULT 0,
      data_limit_gb REAL DEFAULT 0,
      data_used_gb REAL DEFAULT 0,
      subscription_url TEXT,
      expires_at TEXT,
      status TEXT DEFAULT 'active',
      last_seen TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reseller_id INTEGER,
      device_id TEXT,
      plug_name TEXT,
      network TEXT,
      price_zar REAL DEFAULT 0,
      commission_zar REAL DEFAULT 0,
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

  for (const sql of tables) await db.execute(sql);

  const migrations = [
    "ALTER TABLE resellers ADD COLUMN allowed_networks TEXT DEFAULT 'all'",
    "ALTER TABLE plugs ADD COLUMN network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE plugs ADD COLUMN host_network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE plugs ADD COLUMN price_zar REAL DEFAULT 0",
    "ALTER TABLE clients ADD COLUMN network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE clients ADD COLUMN host_network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE history ADD COLUMN network TEXT DEFAULT 'Telkom'"
  ];

  for (const sql of migrations) {
    try {
      await db.execute(sql);
    } catch (error) {
      if (!String(error.message || '').toLowerCase().includes('duplicate column')) {
        throw error;
      }
    }
  }

  // Multiple plugs can belong to one customer.
  // Subscription expiry and data allowance remain on clients.
  await db.execute(`
    CREATE TABLE IF NOT EXISTS client_plugs (
      client_id INTEGER NOT NULL,
      plug_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (client_id, plug_id)
    )
  `);

  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_client_plugs_plug_id
    ON client_plugs (plug_id)
  `);

  // Preserve existing single-plug customer assignments.
  await db.execute(`
    INSERT OR IGNORE INTO client_plugs (client_id, plug_id)
    SELECT id, plug_id FROM clients WHERE plug_id IS NOT NULL
  `);

  const admin = await db.execute(
    "SELECT value FROM settings WHERE key='admin_user'"
  );
  const hash = await db.execute(
    "SELECT value FROM settings WHERE key='admin_hash'"
  );

  if (!admin.rows.length || !hash.rows.length) {
    const username = process.env.ADMIN_USERNAME;
    const password = process.env.ADMIN_PASSWORD;

    if (!username || !password || password.length < 12) {
      throw new Error(
        'Set ADMIN_USERNAME and ADMIN_PASSWORD (at least 12 characters) for first-time admin setup.'
      );
    }

    await db.execute({
      sql: `INSERT INTO settings (key,value) VALUES ('admin_user',?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
      args: [username]
    });

    await db.execute({
      sql: `INSERT INTO settings (key,value) VALUES ('admin_hash',?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
      args: [bcrypt.hashSync(password, 12)]
    });
  }
}

const readyPromise = initDb();

app.use(async (req, res, next) => {
  try {
    await readyPromise;
    next();
  } catch (error) {
    console.error('Database initialization failed:', error.message);
    res.status(503).json({
      error: 'Service is not ready. Check server configuration.'
    });
  }
});

function getToken(req) {
  const header = req.headers.authorization || '';
  return header.replace(/^Bearer\s+/i, '').trim();
}

function adminAuth(req, res, next) {
  try {
    const payload = jwt.verify(getToken(req), JWT_SECRET);

    if (payload.role !== 'admin') {
      return res.status(403).json({ error: 'Admin only' });
    }

    req.admin = payload;
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

function resellerAuth(req, res, next) {
  try {
    const payload = jwt.verify(getToken(req), JWT_SECRET);

    if (payload.role !== 'reseller' || !payload.id) {
      return res.status(403).json({ error: 'Reseller only' });
    }

    req.resellerId = Number(payload.id);
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

async function getResellerActive(id) {
  const result = await db.execute({
    sql: 'SELECT * FROM resellers WHERE id=?',
    args: [id]
  });

  return result.rows[0] || null;
}

async function getServerForNetwork(network) {
  const result = await db.execute({
    sql: `SELECT * FROM servers
      WHERE network=? AND status='up'
      AND subscription_url IS NOT NULL
      AND subscription_url!=''
      ORDER BY id DESC LIMIT 1`,
    args: [network || 'Telkom']
  });

  return result.rows[0] || null;
}

function resellerCanSell(reseller, network) {
  const allowed = String(reseller.allowed_networks || 'all').toLowerCase();

  if (allowed === 'all' || allowed === '') return true;

  return allowed.split(',').map(s => s.trim())
    .includes(String(network || '').toLowerCase());
}

function positiveNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function validText(value, maxLength = 120) {
  return typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= maxLength;
}

function validDeviceId(value) {
  return validText(value, 200) &&
    /^[A-Za-z0-9._:-]+$/.test(value.trim());
}

function validDays(value) {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 3650;
}

function expiryFromDays(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

async function recordHistory(resellerId, deviceId, plug, action) {
  await db.execute({
    sql: `INSERT INTO history
      (reseller_id,device_id,plug_name,network,action)
      VALUES (?,?,?,?,?)`,
    args: [
      resellerId ?? null,
      deviceId,
      plug.name,
      plug.network || 'Telkom',
      action
    ]
  });
}

app.get('/', (req, res) => {
  res.send('FS VPN Panel API is running');
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// AUTHENTICATION

app.post('/api/admin/login', rateLimitLogin, async (req, res) => {
  try {
    const username = String(req.body.username || '');
    const password = String(req.body.password || '');

    const userResult = await db.execute(
      "SELECT value FROM settings WHERE key='admin_user'"
    );
    const hashResult = await db.execute(
      "SELECT value FROM settings WHERE key='admin_hash'"
    );

    const storedUser = userResult.rows[0]?.value || '';
    const storedHash = hashResult.rows[0]?.value || '';

    if (
      username !== storedUser ||
      !storedHash ||
      !bcrypt.compareSync(password, storedHash)
    ) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    res.json({
      token: jwt.sign({ role: 'admin' }, JWT_SECRET, {
        expiresIn: '12h'
      })
    });
  } catch (error) {
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/reseller/login', rateLimitLogin, async (req, res) => {
  try {
    const username = String(req.body.username || '');
    const password = String(req.body.password || '');

    const result = await db.execute({
      sql: 'SELECT * FROM resellers WHERE username=?',
      args: [username]
    });

    const reseller = result.rows[0];

    if (
      !reseller ||
      !reseller.password_hash ||
      !bcrypt.compareSync(password, reseller.password_hash)
    ) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (reseller.status !== 'active') {
      return res.status(403).json({ error: 'Account blocked' });
    }

    res.json({
      token: jwt.sign(
        { role: 'reseller', id: Number(reseller.id) },
        JWT_SECRET,
        { expiresIn: '12h' }
      ),
      reseller_id: reseller.id,
      username: reseller.username
    });
  } catch (error) {
    res.status(500).json({ error: 'Login failed' });
  }
});
    });
  } catch (error) {
    res.status(500).json({ error: 'Login failed' });
  }
});

// PASSWORD MANAGEMENT

app.post('/api/admin/change-password', adminAuth, async (req, res) => {
  try {
    const password = String(req.body.new_password || '');

    if (password.length < 12) {
      return res.status(400).json({
        error: 'New password must contain at least 12 characters'
      });
    }

    await db.execute({
      sql: "UPDATE settings SET value=? WHERE key='admin_hash'",
      args: [bcrypt.hashSync(password, 12)]
    });

    res.json({ ok: true, message: 'Admin password updated' });
  } catch (error) {
    res.status(500).json({ error: 'Could not change password' });
  }
});

// SERVER MANAGEMENT

app.get('/api/admin/servers', adminAuth, async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM servers ORDER BY id DESC');
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load servers' });
  }
});

app.post('/api/admin/servers', adminAuth, async (req, res) => {
  try {
    const { name, network, subscription_url, status } = req.body;

    if (!validText(name, 120)) {
      return res.status(400).json({ error: 'Valid server name required' });
    }

    const result = await db.execute({
      sql: `INSERT INTO servers (name,network,subscription_url,status)
        VALUES (?,?,?,?)`,
      args: [
        name.trim(),
        network || 'Telkom',
        subscription_url || '',
        status === 'down' ? 'down' : 'up'
      ]
    });

    res.json({ id: Number(result.lastInsertRowid) });
  } catch (error) {
    res.status(500).json({ error: 'Could not add server' });
  }
});

app.put('/api/admin/servers/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM servers WHERE id=?',
      args: [req.params.id]
    });
    const row = result.rows[0];

    if (!row) return res.status(404).json({ error: 'Server not found' });

    const { name, network, subscription_url, status } = req.body;

    await db.execute({
      sql: `UPDATE servers SET name=?,network=?,subscription_url=?,
        status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      args: [
        name ?? row.name,
        network ?? row.network,
        subscription_url ?? row.subscription_url,
        status ?? row.status,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not update server' });
  }
});

app.delete('/api/admin/servers/:id', adminAuth, async (req, res) => {
  try {
    await db.execute({
      sql: 'DELETE FROM servers WHERE id=?',
      args: [req.params.id]
    });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not delete server' });
  }
});

// SERVER RESPONSE MONITOR

function isPublicIP(ip) {
  const version = net.isIP(ip);

  if (version === 4) {
    const p = ip.split('.').map(Number);
    const [a, b] = p;

    return !(
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }

  if (version === 6) {
    const value = ip.toLowerCase();
    return !(
      value === '::' || value === '::1' ||
      value.startsWith('fc') || value.startsWith('fd') ||
      value.startsWith('fe80:')
    );
  }

  return false;
}

async function checkServerLatency(server) {
  const started = Date.now();

  try {
    const parsed = new URL(server.subscription_url);

    if (parsed.protocol !== 'https:') {
      return {
        id: server.id,
        name: server.name,
        status: 'unreachable',
        latency_ms: null,
        error: 'Only HTTPS URLs can be checked'
      };
    }

    const addresses = await dns.lookup(parsed.hostname, {
      all: true,
      verbatim: true
    });

    if (!addresses.length || addresses.some(a => !isPublicIP(a.address))) {
      return {
        id: server.id,
        name: server.name,
        status: 'unreachable',
        latency_ms: null,
        error: 'Host did not resolve to a public IP address'
      };
    }

    const response = await new Promise(resolve => {
      const request = https.request({
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method: 'GET',
        timeout: 5000,
        headers: { 'User-Agent': 'FS-VPN-Monitor' }
      }, reply => {
        const code = reply.statusCode;
        reply.destroy();
        resolve({ ok: code >= 200 && code < 500, code });
      });

      request.on('timeout', () => request.destroy(new Error('Timeout')));
      request.on('error', () => resolve({ ok: false }));
      request.end();
    });

    return {
      id: server.id,
      name: server.name,
      status: response.ok ? 'online' : 'offline',
      latency_ms: response.ok ? Date.now() - started : null,
      response_code: response.code || null,
      checked_at: new Date().toISOString()
    };
  } catch (_) {
    return {
      id: server.id,
      name: server.name,
      status: 'unreachable',
      latency_ms: null,
      checked_at: new Date().toISOString()
    };
  }
}

app.get('/api/admin/servers/health', adminAuth, async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM servers ORDER BY id DESC');
    const servers = await Promise.all(result.rows.map(checkServerLatency));
    res.json({ checked_at: new Date().toISOString(), servers });
  } catch (error) {
    res.status(500).json({ error: 'Health check failed' });
  }
});

// RESELLER MANAGEMENT

app.get('/api/admin/resellers', adminAuth, async (req, res) => {
  try {
    const result = await db.execute(`
      SELECT r.*,
        (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id) AS clients_count,
        (SELECT COALESCE(SUM(c.data_used_gb),0)
          FROM clients c WHERE c.reseller_id=r.id) AS total_data_used
      FROM resellers r ORDER BY r.id DESC
    `);

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load resellers' });
  }
});

app.post('/api/admin/resellers', adminAuth, async (req, res) => {
  try {
    const {
      username, password, daily_target, monthly_target, allowed_networks
    } = req.body;

    if (!validText(username, 80) || String(password || '').length < 8) {
      return res.status(400).json({
        error: 'Username and password of at least 8 characters required'
      });
    }

    const result = await db.execute({
      sql: `INSERT INTO resellers
        (username,password_hash,daily_target,monthly_target,allowed_networks)
        VALUES (?,?,?,?,?)`,
      args: [
        username.trim(),
        bcrypt.hashSync(String(password), 12),
        positiveNumber(daily_target, 50),
        positiveNumber(monthly_target, 600),
        allowed_networks || 'all'
      ]
    });

    res.json({ id: Number(result.lastInsertRowid) });
  } catch (error) {
    res.status(400).json({
      error: 'Could not create reseller. Username may already exist.'
    });
  }
});

app.put('/api/admin/resellers/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM resellers WHERE id=?',
      args: [req.params.id]
    });
    const row = result.rows[0];

    if (!row) return res.status(404).json({ error: 'Reseller not found' });

    const {
      daily_target, monthly_target, status, password, allowed_networks
    } = req.body;

    if (password !== undefined && password !== '') {
      if (String(password).length < 8) {
        return res.status(400).json({
          error: 'Password must be at least 8 characters'
        });
      }

      await db.execute({
        sql: 'UPDATE resellers SET password_hash=? WHERE id=?',
        args: [bcrypt.hashSync(String(password), 12), row.id]
      });
    }

    await db.execute({
      sql: `UPDATE resellers SET daily_target=?,monthly_target=?,
        status=?,allowed_networks=? WHERE id=?`,
      args: [
        daily_target ?? row.daily_target,
        monthly_target ?? row.monthly_target,
        status ?? row.status,
        allowed_networks ?? row.allowed_networks,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not update reseller' });
  }
});

// Preserve customers and sales history when a reseller is removed.
app.delete('/api/admin/resellers/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT id FROM resellers WHERE id=?',
      args: [req.params.id]
    });

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Reseller not found' });
    }

    await db.execute({
      sql: 'UPDATE clients SET reseller_id=NULL WHERE reseller_id=?',
      args: [req.params.id]
    });

    await db.execute({
      sql: 'UPDATE history SET reseller_id=NULL WHERE reseller_id=?',
      args: [req.params.id]
    });

    await db.execute({
      sql: 'DELETE FROM resellers WHERE id=?',
      args: [req.params.id]
    });

    res.json({
      ok: true,
      message: 'Reseller removed; customer records preserved.'
    });
  } catch (error) {
    res.status(500).json({ error: 'Could not delete reseller' });
  }
});

// PLUGS

app.get('/api/admin/plugs', adminAuth, async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM plugs ORDER BY id DESC');
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load plugs' });
  }
});

app.post('/api/admin/plugs', adminAuth, async (req, res) => {
  try {
    const { name, network, host_network, data_limit_gb } = req.body;

    if (!validText(name, 120)) {
      return res.status(400).json({ error: 'Valid plug name required' });
    }

    const result = await db.execute({
      sql: `INSERT INTO plugs
        (name,network,host_network,data_limit_gb)
        VALUES (?,?,?,?)`,
      args: [
        name.trim(),
        network || 'Telkom',
        host_network || network || 'Telkom',
        positiveNumber(data_limit_gb)
      ]
    });

    res.json({ id: Number(result.lastInsertRowid) });
  } catch (error) {
    res.status(500).json({ error: 'Could not create plug' });
  }
});

app.put('/api/admin/plugs/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM plugs WHERE id=?',
      args: [req.params.id]
    });
    const row = result.rows[0];

    if (!row) return res.status(404).json({ error: 'Plug not found' });

    const { name, network, host_network, data_limit_gb, active } = req.body;

    await db.execute({
      sql: `UPDATE plugs SET name=?,network=?,host_network=?,
        data_limit_gb=?,active=? WHERE id=?`,
      args: [

        name ?? row.name,
        network ?? row.network,
        host_network ?? row.host_network,
        positiveNumber(data_limit_gb, Number(row.data_limit_gb || 0)),
        active === undefined ? row.active : (active ? 1 : 0),
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not update plug' });
  }
});

app.delete('/api/admin/plugs/:id', adminAuth, async (req, res) => {
  try {
    const used = await db.execute({
      sql: `SELECT COUNT(*) AS count FROM client_plugs WHERE plug_id=?
        OR EXISTS (
          SELECT 1 FROM clients
          WHERE clients.id=client_plugs.client_id AND clients.plug_id=?
        )`,
      args: [req.params.id, req.params.id]
    });

    const legacyUsed = await db.execute({
      sql: 'SELECT COUNT(*) AS count FROM clients WHERE plug_id=?',
      args: [req.params.id]
    });

    if (
      Number(used.rows[0].count) > 0 ||
      Number(legacyUsed.rows[0].count) > 0
    ) {
      return res.status(409).json({
        error: 'This plug is assigned to customers. Deactivate it instead.'
      });
    }

    await db.execute({
      sql: 'DELETE FROM plugs WHERE id=?',
      args: [req.params.id]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not delete plug' });
  }
});

// SHARED ACTIVATION LOGIC

async function getClientPlugs(clientId) {
  const result = await db.execute({
    sql: `SELECT p.*
      FROM client_plugs cp
      JOIN plugs p ON p.id=cp.plug_id
      WHERE cp.client_id=?
      ORDER BY p.id ASC`,
    args: [clientId]
  });

  return result.rows;
}

async function activateClient({
  deviceId,
  plugId,
  nickname,
  days,
  dataLimit,
  resellerId,
  allowExistingSameReseller
}) {
  if (!validDeviceId(deviceId)) {
    return {
      status: 400,
      body: { error: 'A valid Device ID is required' }
    };
  }

  if (!validDays(days)) {
    return {
      status: 400,
      body: { error: 'Days must be a whole number between 1 and 3650' }
    };
  }

  const existingResult = await db.execute({
    sql: 'SELECT * FROM clients WHERE device_id=?',
    args: [deviceId.trim()]
  });

  const existing = existingResult.rows[0] || null;

  if (existing) {
    if (!allowExistingSameReseller) {
      return {
        status: 409,
        body: {
          error: 'This Device ID is already registered. Use the customer edit function instead.'
        }
      };
    }

    if (Number(existing.reseller_id) !== Number(resellerId)) {
      return {
        status: 409,
        body: {
          error: 'This Device ID is already assigned to another reseller or administrator.'
        }
      };
    }
  }

  const plugResult = await db.execute({
    sql: 'SELECT * FROM plugs WHERE id=? AND active=1',
    args: [plugId]
  });

  const plug = plugResult.rows[0];

  if (!plug) {
    return {
      status: 404,
      body: { error: 'Plug not found or inactive' }
    };
  }

  const limit = dataLimit === undefined || dataLimit === null || dataLimit === ''
    ? Number(plug.data_limit_gb || 0)
    : Number(dataLimit);

  if (!Number.isFinite(limit) || limit < 0) {
    return {
      status: 400,
      body: { error: 'Invalid data limit' }
    };
  }

  const expiry = expiryFromDays(Number(days));

  if (existing) {
    const alreadyAssigned = await db.execute({
      sql: 'SELECT plug_id FROM client_plugs WHERE client_id=? AND plug_id=?',
      args: [existing.id, plug.id]
    });

    if (alreadyAssigned.rows.length > 0) {
      return {
        status: 409,
        body: { error: 'This plug is already assigned to this customer.' }
      };
    }

    await db.execute({
      sql: `INSERT OR IGNORE INTO client_plugs (client_id,plug_id)
        VALUES (?,?)`,
      args: [existing.id, plug.id]
    });

    await recordHistory(
      resellerId,
      deviceId.trim(),
      plug,
      'plug_added'
    );

    return {
      status: 200,
      body: {
        ok: true,
        message: 'Additional plug added. Existing expiry and data limit were kept.',
        client_id: existing.id
      }
    };
  }

  const insertResult = await db.execute({
    sql: `INSERT INTO clients
      (device_id,nickname,reseller_id,plug_id,network,host_network,
       plan_name,days_left,data_limit_gb,data_used_gb,subscription_url,
       expires_at,status)
      VALUES (?,?,?,?,?,?,?,?,?,0,'',?,'active')`,
    args: [
      deviceId.trim(),
      nickname || '',
      resellerId ?? null,
      plug.id,
      plug.network || 'Telkom',
      plug.host_network || plug.network || 'Telkom',
      plug.name,
      Number(days),
      limit,
      expiry
    ]
  });

  const clientId = Number(insertResult.lastInsertRowid);

  await db.execute({
    sql: `INSERT OR IGNORE INTO client_plugs (client_id,plug_id)
      VALUES (?,?)`,
    args: [clientId, plug.id]
  });

  await recordHistory(
    resellerId,
    deviceId.trim(),
    plug,
    'activate'
  );

  return {
    status: 200,
    body: {
      ok: true,
      message: 'Device activated',
      client_id: clientId
    }
  };
}

// CLIENTS - ADMIN

app.get('/api/admin/clients', adminAuth, async (req, res) => {
  try {
    const result = await db.execute(`
      SELECT c.*,r.username AS reseller_username
      FROM clients c LEFT JOIN resellers r ON r.id=c.reseller_id
      ORDER BY c.id DESC
    `);

    const clients = await Promise.all(
      result.rows.map(async client => ({
        ...client,
        plugs: await getClientPlugs(client.id)
      }))
    );

    res.json(clients);
  } catch (error) {
    console.error('Admin clients failed:', error.message);
    res.status(500).json({ error: 'Could not load clients' });
  }
});

app.post('/api/admin/plug-device', adminAuth, async (req, res) => {
  try {
    const result = await activateClient({
      deviceId: req.body.device_id,
      plugId: req.body.plug_id,
      nickname: req.body.nickname,
      days: req.body.days,
      dataLimit: req.body.data_limit_gb,
      resellerId: req.body.reseller_id ?? null,
      allowExistingSameReseller: false
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    console.error('Admin activation failed:', error.message);
    res.status(500).json({ error: 'Could not activate device' });
  }
});

// Add another plug to an existing customer without changing shared expiry or data limit.
app.post('/api/admin/add-plug', adminAuth, async (req, res) => {
  try {
    const deviceId = String(req.body.device_id || '').trim();
    const plugId = Number(req.body.plug_id);

    if (!validDeviceId(deviceId) || !Number.isInteger(plugId) || plugId <= 0) {
      return res.status(400).json({
        error: 'A valid Device ID and plug are required'
      });
    }

    const existingResult = await db.execute({
      sql: 'SELECT * FROM clients WHERE device_id=? LIMIT 1',
      args: [deviceId]
    });

    const existing = existingResult.rows[0];

    if (!existing) {
      return res.status(404).json({
        error: 'Activate the customer with the first plug before adding more.'
      });
    }

    const result = await activateClient({
      deviceId,
      plugId,
      nickname: existing.nickname,
      days: Number(existing.days_left),
      dataLimit: Number(existing.data_limit_gb),
      resellerId: existing.reseller_id ?? null,
      allowExistingSameReseller: true
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('Admin add-plug failed:', error.message);
    return res.status(500).json({ error: 'Could not add plug' });
  }
});

app.put('/api/admin/clients/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM clients WHERE id=?',
      args: [req.params.id]
    });

    const row = result.rows[0];

    if (!row) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const {
      status, days_left, data_limit_gb, data_used_gb,
      plan_name, network, host_network
    } = req.body;

    const allowedStatuses = ['active', 'blocked', 'expired'];

    if (status !== undefined && !allowedStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid customer status' });
    }

    const days = days_left === undefined
      ? Number(row.days_left)
      : Number(days_left);

    const limit = data_limit_gb === undefined
      ? Number(row.data_limit_gb)
      : Number(data_limit_gb);

    const used = data_used_gb === undefined
      ? Number(row.data_used_gb)
      : Number(data_used_gb);

    if (
      !Number.isInteger(days) || days < 0 || days > 3650 ||
      !Number.isFinite(limit) || limit < 0 ||
      !Number.isFinite(used) || used < 0
    ) {
      return res.status(400).json({ error: 'Invalid subscription values' });
    }

    let expiresAt = row.expires_at;

    if (days_left !== undefined) {
      expiresAt = expiryFromDays(days);
    }

    await db.execute({
      sql: `UPDATE clients SET status=?,days_left=?,data_limit_gb=?,
        data_used_gb=?,plan_name=?,network=?,host_network=?,expires_at=?
        WHERE id=?`,
      args: [
        status ?? row.status,
        days,
        limit,
        used,
        plan_name ?? row.plan_name,
        network ?? row.network,
        host_network ?? row.host_network,
        expiresAt,
        row.id
      ]
    });

    res.json({ ok: true, expires_at: expiresAt });
  } catch (error) {
    res.status(500).json({ error: 'Could not update client' });
  }
});

app.delete('/api/admin/clients/:id', adminAuth, async (req, res) => {
  try {
    await db.execute({
      sql: 'DELETE FROM client_plugs WHERE client_id=?',
      args: [req.params.id]
    });

    await db.execute({
      sql: 'DELETE FROM clients WHERE id=?',
      args: [req.params.id]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not delete client' });
  }
});

// ADMIN DASHBOARD AND HISTORY

app.get('/api/admin/dashboard', adminAuth, async (req, res) => {
  try {
    const devices = await db.execute(
      'SELECT COUNT(*) AS c,COALESCE(SUM(data_used_gb),0) AS data FROM clients'
    );

    const online = await db.execute(
      "SELECT COUNT(*) AS c FROM clients WHERE last_seen>datetime('now','-5 minutes') AND status='active'"
    );

    const servers = await db.execute('SELECT COUNT(*) AS c FROM servers');

    const expired = await db.execute(
      "SELECT COUNT(*) AS c FROM clients WHERE status='expired'"
    );

    const blocked = await db.execute(
      "SELECT COUNT(*) AS c FROM clients WHERE status='blocked'"
    );

    res.json({
      devices: Number(devices.rows[0].c),
      data_used_gb: Number(devices.rows[0].data),
      online: Number(online.rows[0].c),
      servers: Number(servers.rows[0].c),
      expired: Number(expired.rows[0].c),
      blocked: Number(blocked.rows[0].c)
    });
  } catch (error) {
    res.status(500).json({ error: 'Dashboard unavailable' });
  }
});

app.get('/api/admin/history', adminAuth, async (req, res) => {
  try {
    const result = await db.execute(`
      SELECT h.*,r.username AS reseller_username
      FROM history h LEFT JOIN resellers r ON r.id=h.reseller_id

      ORDER BY h.id DESC LIMIT 200
    `);

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load history' });
  }
});

// ANNOUNCEMENTS

app.get('/api/admin/announcements', adminAuth, async (req, res) => {
  try {
    const result = await db.execute(
      'SELECT * FROM announcements ORDER BY id DESC LIMIT 100'
    );

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load announcements' });
  }
});

app.post('/api/admin/announcements', adminAuth, async (req, res) => {
  try {
    const { title, body, reseller_id } = req.body;

    if (!validText(title, 160)) {
      return res.status(400).json({
        error: 'Valid announcement title required'
      });
    }

    await db.execute({
      sql: 'INSERT INTO announcements (reseller_id,title,body) VALUES (?,?,?)',
      args: [
        reseller_id ?? null,
        title.trim(),
        String(body || '').slice(0, 5000)
      ]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not publish announcement' });
  }
});

// RESELLER ROUTES

app.get('/api/reseller/plugs', resellerAuth, async (req, res) => {
  try {
    const reseller = await getResellerActive(req.resellerId);

    if (!reseller || reseller.status !== 'active') {
      return res.status(403).json({ error: 'Reseller account inactive' });
    }

    const result = await db.execute(
      'SELECT * FROM plugs WHERE active=1 ORDER BY id DESC'
    );

    res.json(
      result.rows.filter(p =>
        resellerCanSell(reseller, p.network || 'Telkom')
      )
    );
  } catch (error) {
    res.status(500).json({ error: 'Could not load plugs' });
  }
});

app.get('/api/reseller/stats', resellerAuth, async (req, res) => {
  try {
    const reseller = await getResellerActive(req.resellerId);

    if (!reseller || reseller.status !== 'active') {
      return res.status(403).json({ error: 'Reseller account inactive' });
    }

    const today = await db.execute({
      sql: "SELECT COUNT(*) AS c FROM history WHERE reseller_id=? AND date(created_at)=date('now')",
      args: [reseller.id]
    });

    const month = await db.execute({
      sql: "SELECT COUNT(*) AS c FROM history WHERE reseller_id=? AND strftime('%Y-%m',created_at)=strftime('%Y-%m','now')",
      args: [reseller.id]
    });

    const total = await db.execute({
      sql: 'SELECT COUNT(*) AS c FROM history WHERE reseller_id=?',
      args: [reseller.id]
    });

    const clients = await db.execute({
      sql: 'SELECT COUNT(*) AS c FROM clients WHERE reseller_id=?',
      args: [reseller.id]
    });

    const data = await db.execute({
      sql: 'SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients WHERE reseller_id=?',
      args: [reseller.id]
    });

    res.json({
      today_sold: Number(today.rows[0].c),
      today_count: Number(today.rows[0].c),
      month_generated: Number(month.rows[0].c),
      total_sold: Number(total.rows[0].c),
      total_count: Number(total.rows[0].c),
      people_plugged: Number(clients.rows[0].c),
      total_data_used: Number(data.rows[0].total),
      daily_target: reseller.daily_target,
      monthly_target: reseller.monthly_target,
      allowed_networks: reseller.allowed_networks,
      status: reseller.status
    });
  } catch (error) {
    res.status(500).json({ error: 'Could not load reseller stats' });
  }
});

app.get('/api/reseller/clients', resellerAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM clients WHERE reseller_id=? ORDER BY id DESC',
      args: [req.resellerId]
    });

    const clients = await Promise.all(
      result.rows.map(async client => ({
        ...client,
        plugs: await getClientPlugs(client.id)
      }))
    );

    res.json(clients);
  } catch (error) {
    res.status(500).json({ error: 'Could not load clients' });
  }
});

app.post('/api/reseller/activate', resellerAuth, async (req, res) => {
  try {
    const reseller = await getResellerActive(req.resellerId);

    if (!reseller || reseller.status !== 'active') {
      return res.status(403).json({ error: 'Reseller account inactive' });
    }

    const plugResult = await db.execute({
      sql: 'SELECT * FROM plugs WHERE id=? AND active=1',
      args: [req.body.plug_id]
    });

    const plug = plugResult.rows[0];

    if (!plug) {
      return res.status(404).json({ error: 'Plug unavailable' });
    }

    if (!resellerCanSell(reseller, plug.network || 'Telkom')) {
      return res.status(403).json({
        error: 'You cannot sell this network'
      });
    }

    const result = await activateClient({
      deviceId: req.body.device_id,
      plugId: req.body.plug_id,
      nickname: req.body.nickname,
      days: req.body.days,
      dataLimit: req.body.data_limit_gb,
      resellerId: reseller.id,
      allowExistingSameReseller: true
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    console.error('Reseller activation failed:', error.message);
    res.status(500).json({ error: 'Activation failed' });
  }
});

app.put('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM clients WHERE id=? AND reseller_id=?',
      args: [req.params.id, req.resellerId]
    });

    const row = result.rows[0];

    if (!row) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const status = req.body.status ?? row.status;

    const days = req.body.days_left === undefined
      ? Number(row.days_left)
      : Number(req.body.days_left);

    if (
      !['active', 'blocked', 'expired'].includes(status) ||
      !Number.isInteger(days) || days < 0 || days > 3650
    ) {
      return res.status(400).json({
        error: 'Invalid customer update'
      });
    }

    let expiry = row.expires_at;

    if (req.body.days_left !== undefined) {
      expiry = expiryFromDays(days);
    }

    await db.execute({
      sql: `UPDATE clients SET status=?,days_left=?,expires_at=?
        WHERE id=? AND reseller_id=?`,
      args: [status, days, expiry, row.id, req.resellerId]
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Could not update client' });
  }
});

app.delete('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  try {
    await db.execute({
      sql: 'UPDATE clients SET status=? WHERE id=? AND reseller_id=?',
      args: ['blocked', req.params.id, req.resellerId]
    });

    res.json({
      ok: true,
      message: 'Customer access blocked. The customer record was preserved.'
    });
  } catch (error) {
    res.status(500).json({ error: 'Could not block client' });
  }
});

app.get('/api/reseller/history', resellerAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM history WHERE reseller_id=? ORDER BY id DESC LIMIT 100',
      args: [req.resellerId]
    });

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load history' });
  }
});

// CLIENT DEVICE ROUTES

app.get('/api/client/profile', async (req, res) => {
  try {
    const deviceId = String(req.query.device_id || '');

    if (!validDeviceId(deviceId)) {
      return res.status(400).json({ error: 'Valid device_id required' });
    }

    const result = await db.execute({
      sql: `SELECT c.*,r.status AS reseller_status
        FROM clients c LEFT JOIN resellers r ON r.id=c.reseller_id
        WHERE c.device_id=?`,
      args: [deviceId]
    });

    const row = result.rows[0];

    if (!row) {
      return res.json({
        status: 'unlinked',
        message: 'NO ACTIVE PLUG'
      });
    }

    if (row.status === 'blocked') {
      return res.json({ status: 'blocked', message: 'BLOCKED' });
    }

    if (row.status === 'expired') {
      return res.json({
        status: 'expired',
        message: 'RENEW UR PLUG'
      });
    }

    if (
      row.status !== 'active' ||
      (row.reseller_id && row.reseller_status !== 'active')
    ) {
      return res.json({ status: 'blocked', message: 'BLOCKED' });
    }

    if (
      Number(row.data_limit_gb) > 0 &&
      Number(row.data_used_gb) >= Number(row.data_limit_gb)
    ) {
      await db.execute({
        sql: "UPDATE clients SET status='expired' WHERE id=?",
        args: [row.id]
      });

      return res.json({
        status: 'expired',
        message: 'RENEW UR PLUG'
      });
    }

    const expiry = new Date(row.expires_at);
    const remaining = expiry.getTime() - Date.now();

    if (!Number.isFinite(expiry.getTime()) || remaining <= 0) {
      await db.execute({
        sql: "UPDATE clients SET status='expired' WHERE id=?",
        args: [row.id]
      });

      return res.json({
        status: 'expired',
        message: 'RENEW UR PLUG'
      });
    }

    const daysLeft = Math.ceil(remaining / 86400000);
    const hostNetwork = row.host_network || row.network || 'Telkom';
    const server = await getServerForNetwork(hostNetwork);

    if (!server || !server.subscription_url) {
      return res.json({
        status: 'blocked',
        message: 'SERVER UNAVAILABLE'
      });
    }

    const assignedPlugs = await getClientPlugs(row.id);

    await db.execute({
      sql: 'UPDATE clients SET last_seen=CURRENT_TIMESTAMP,days_left=? WHERE id=?',
      args: [daysLeft, row.id]
    });

    res.json({
      status: 'active',
      subscription_url: server.subscription_url,
      server_name: server.name,
      plan_name: row.plan_name,
      network: row.network,
      host_network: hostNetwork,
      plugs: assignedPlugs,
      valid_until: expiry.toISOString().slice(0, 10),
      days_left: daysLeft,
      data_limit_gb: row.data_limit_gb,
      data_used_gb: row.data_used_gb
    });
  } catch (error) {
    res.status(500).json({ error: 'Could not load device profile' });
  }
});

app.get('/api/client/announcements', async (req, res) => {
  try {
    const result = await db.execute(
      'SELECT title,body,date FROM announcements ORDER BY id DESC LIMIT 20'
    );

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Could not load announcements' });
  }
});

// Heartbeat updates last-seen only.
// Traffic usage must come from a trusted VPN server-side counter,
// not values submitted by the client app.
app.post('/api/client/heartbeat', async (req, res) => {
  try {
    const deviceId = String(req.body.device_id || '');

    if (!validDeviceId(deviceId)) {
      return res.status(400).json({
        error: 'Valid Device ID required'
      });
    }

    const result = await db.execute({
      sql: 'SELECT id,status FROM clients WHERE device_id=?',
      args: [deviceId]
    });

    const row = result.rows[0];

    if (!row) {
      return res.status(404).json({
        error: 'Device not registered'
      });
    }

    await db.execute({
      sql: `UPDATE clients
        SET last_seen=CURRENT_TIMESTAMP
        WHERE id=?`,
      args: [row.id]
    });

    res.json({
      ok: true,
      message: 'Heartbeat received'
    });
  } catch (error) {
    console.error('Heartbeat failed:', error.message);

    res.status(500).json({
      error: 'Heartbeat failed'
    });
  }
});

// ERROR HANDLING

app.use((error, req, res, next) => {
  console.error('FS VPN API error:', error.message);

  if (res.headersSent) return next(error);

  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
