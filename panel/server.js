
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
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const JWT_SECRET = process.env.JWT_SECRET || 'fourseven-secret-change-me';

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

async function initDb() {
  const tables = [
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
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
    } catch (e) {
      if (!String(e.message || '').toLowerCase().includes('duplicate column')) {
        throw e;
      }
    }
  }

  const adminUser = await db.execute(
    "SELECT value FROM settings WHERE key='admin_user'"
  );

  if (adminUser.rows.length === 0) {
    await db.execute(
      "INSERT INTO settings (key, value) VALUES ('admin_user','admin')"
    );

    await db.execute({
      sql: "INSERT INTO settings (key, value) VALUES ('admin_hash',?)",
      args: [bcrypt.hashSync('admin123', 10)]
    });
  }
}

const readyPromise = initDb();

app.use(async (req, res, next) => {
  try {
    await readyPromise;
    next();
  } catch (e) {
    console.error('Database initialization failed:', e);
    res.status(500).json({ error: 'Database initialization failed' });
  }
});

function adminAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

  try {
    const payload = jwt.verify(token, JWT_SECRET);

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
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

  try {
    const payload = jwt.verify(token, JWT_SECRET);

    if (payload.role !== 'reseller' || !payload.id) {
      return res.status(403).json({ error: 'Reseller only' });
    }

    req.resellerId = payload.id;
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

async function getResellerActive(id) {
  const r = await db.execute({
    sql: "SELECT * FROM resellers WHERE id=?",
    args: [id]
  });

  return r.rows.length ? r.rows[0] : null;
}

async function getServerForNetwork(network) {
  const r = await db.execute({
    sql: "SELECT * FROM servers WHERE network=? AND status='up' AND subscription_url IS NOT NULL AND subscription_url != '' ORDER BY id DESC LIMIT 1",
    args: [network || 'Telkom']
  });

  return r.rows[0] || null;
}

function resellerCanSell(reseller, network) {
  const allowed = String(reseller.allowed_networks || 'all').toLowerCase();

  if (allowed === 'all' || allowed === '') return true;

  return allowed
    .split(',')
    .map(s => s.trim())
    .includes(String(network || '').toLowerCase());
}

function positiveNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

app.get('/', (req, res) => {
  res.send('FS VPN Panel API is running');
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});
// ===============================
// AUTHENTICATION
// ===============================

app.post('/api/admin/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    const u = await db.execute(
      "SELECT value FROM settings WHERE key='admin_user'"
    );

    const h = await db.execute(
      "SELECT value FROM settings WHERE key='admin_hash'"
    );

    if (
      username !== u.rows[0]?.value ||
      !bcrypt.compareSync(password || '', h.rows[0]?.value || '')
    ) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    res.json({
      token: jwt.sign(
        { role: 'admin' },
        JWT_SECRET,
        { expiresIn: '30d' }
      )
    });
  } catch (e) {
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/reseller/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    const r = await db.execute({
      sql: "SELECT * FROM resellers WHERE username=?",
      args: [username]
    });

    if (!r.rows.length) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const row = r.rows[0];

    if (!bcrypt.compareSync(password || '', row.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (row.status !== 'active') {
      return res.status(403).json({ error: 'Account blocked' });
    }

    res.json({
      token: jwt.sign(
        { role: 'reseller', id: row.id },
        JWT_SECRET,
        { expiresIn: '30d' }
      ),
      reseller_id: row.id,
      username: row.username
    });
  } catch (e) {
    res.status(500).json({ error: 'Login failed' });
  }
});


// ===============================
// PASSWORD MANAGEMENT
// ADMIN ONLY
// ===============================

app.post('/api/admin/change-password', adminAuth, async (req, res) => {
  try {
    const { new_password } = req.body;

    if (!new_password || String(new_password).length < 8) {
      return res.status(400).json({
        error: 'Password must contain at least 8 characters'
      });
    }

    await db.execute({
      sql: "UPDATE settings SET value=? WHERE key='admin_hash'",
      args: [bcrypt.hashSync(new_password, 10)]
    });

    res.json({ ok: true, message: 'Admin password updated' });
  } catch (e) {
    res.status(500).json({ error: 'Could not change password' });
  }
});


// ===============================
// SERVERS
// ===============================

app.get('/api/admin/servers', adminAuth, async (req, res) => {
  try {
    const rows = await db.execute(
      "SELECT * FROM servers ORDER BY id DESC"
    );

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load servers' });
  }
});

app.post('/api/admin/servers', adminAuth, async (req, res) => {
  try {
    const { name, network, subscription_url, status } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Server name required' });
    }

    const result = await db.execute({
      sql: `INSERT INTO servers
        (name, network, subscription_url, status)
        VALUES (?,?,?,?)`,
      args: [
        name,
        network || 'Telkom',
        subscription_url || '',
        status || 'up'
      ]
    });

    res.json({ id: Number(result.lastInsertRowid) });
  } catch (e) {
    res.status(500).json({ error: 'Could not add server' });
  }
});

app.put('/api/admin/servers/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: "SELECT * FROM servers WHERE id=?",
      args: [req.params.id]
    });

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Server not found' });
    }

    const row = result.rows[0];
    const { name, network, subscription_url, status } = req.body;

    await db.execute({
      sql: `UPDATE servers
        SET name=?, network=?, subscription_url=?,
        status=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=?`,
      args: [
        name ?? row.name,
        network ?? row.network,
        subscription_url ?? row.subscription_url,
        status ?? row.status,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not update server' });
  }
});

app.delete('/api/admin/servers/:id', adminAuth, async (req, res) => {
  try {
    await db.execute({
      sql: "DELETE FROM servers WHERE id=?",
      args: [req.params.id]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not delete server' });
  }
});


// ===============================
// LIVE SERVER RESPONSE MONITOR
// Measures HTTPS response time.
// This is not ICMP ping.
// ===============================

function isPublicIPv4(ip) {
  const parts = ip.split('.').map(Number);

  if (parts.length !== 4 || parts.some(n => n < 0 || n > 255)) {
    return false;
  }

  const [a, b] = parts;

  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a >= 224) return false;

  return true;
}

function isPublicIP(ip) {
  const version = net.isIP(ip);

  if (version === 4) return isPublicIPv4(ip);

  if (version === 6) {
    const lower = ip.toLowerCase();

    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80:')
    ) {
      return false;
    }

    return true;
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
        error: 'Only HTTPS addresses can be monitored'
      };
    }

    const addresses = await dns.lookup(parsed.hostname, {
      all: true,
      verbatim: true
    });

    if (
      !addresses.length ||
      addresses.some(item => !isPublicIP(item.address))
    ) {
      return {
        id: server.id,
        name: server.name,
        status: 'unreachable',
        latency_ms: null,
        error: 'Address is not publicly reachable'
      };
    }

    const result = await new Promise(resolve => {
      const request = https.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || 443,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          timeout: 5000,
          headers: {
            'User-Agent': 'FS-VPN-Server-Monitor'
          }
        },
        response => {
          response.destroy();

          resolve({
            success: response.statusCode >= 200 &&
              response.statusCode < 500,
            code: response.statusCode
          });
        }
      );

      request.on('timeout', () => {
        request.destroy(new Error('Timeout'));
      });

      request.on('error', () => {
        resolve({ success: false });
      });

      request.end();
    });

    const latency = Date.now() - started;

    return {
      id: server.id,
      name: server.name,
      status: result.success ? 'online' : 'offline',
      latency_ms: result.success ? latency : null,
      checked_at: new Date().toISOString(),
      response_code: result.code || null
    };

  } catch (e) {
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
    const rows = await db.execute(
      "SELECT * FROM servers ORDER BY id DESC"
    );

    const results = await Promise.all(
      rows.rows.map(server => checkServerLatency(server))
    );

    res.json({
      checked_at: new Date().toISOString(),
      servers: results
    });
  } catch (e) {
    res.status(500).json({ error: 'Health check failed' });
  }
});


// ===============================
// RESELLERS
// ===============================

app.get('/api/admin/resellers', adminAuth, async (req, res) => {
  try {
    const rows = await db.execute(`
      SELECT r.*,
        (SELECT COUNT(*) FROM clients c
         WHERE c.reseller_id=r.id) AS clients_count,
        (SELECT COALESCE(SUM(c.data_used_gb),0)
         FROM clients c WHERE c.reseller_id=r.id) AS total_data_used
      FROM resellers r ORDER BY r.id DESC
    `);

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load resellers' });
  }
});

app.post('/api/admin/resellers', adminAuth, async (req, res) => {
  try {
    const {
      username,
      password,
      daily_target,
      monthly_target,
      allowed_networks
    } = req.body;

    if (!username || !password || String(password).length < 8) {
      return res.status(400).json({
        error: 'Username and password of at least 8 characters required'
      });
    }

    const result = await db.execute({
      sql: `INSERT INTO resellers
        (username, password_hash, daily_target,
         monthly_target, allowed_networks)
        VALUES (?,?,?,?,?)`,
      args: [
        username,
        bcrypt.hashSync(password, 10),
        daily_target ?? 50,
        monthly_target ?? 600,
        allowed_networks || 'all'
      ]
    });

    res.json({ id: Number(result.lastInsertRowid) });
  } catch (e) {
    res.status(400).json({ error: 'Could not create reseller' });
  }
});

app.put('/api/admin/resellers/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: "SELECT * FROM resellers WHERE id=?",
      args: [req.params.id]
    });

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Reseller not found' });
    }

    const row = result.rows[0];

    const {
      daily_target,
      monthly_target,
      status,
      password,
      allowed_networks
    } = req.body;

    if (password !== undefined && password !== '') {
      if (String(password).length < 8) {
        return res.status(400).json({
          error: 'Password must contain at least 8 characters'
        });
      }

      await db.execute({
        sql: "UPDATE resellers SET password_hash=? WHERE id=?",
        args: [bcrypt.hashSync(password, 10), row.id]
      });
    }

    await db.execute({
      sql: `UPDATE resellers
        SET daily_target=?, monthly_target=?, status=?,
        allowed_networks=? WHERE id=?`,
      args: [
        daily_target ?? row.daily_target,
        monthly_target ?? row.monthly_target,
        status ?? row.status,
        allowed_networks ?? row.allowed_networks,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not update reseller' });
  }
});

app.delete('/api/admin/resellers/:id', adminAuth, async (req, res) => {
  try {
    await db.execute({
      sql: "DELETE FROM clients WHERE reseller_id=?",
      args: [req.params.id]
    });

    await db.execute({
      sql: "DELETE FROM history WHERE reseller_id=?",
      args: [req.params.id]
    });

    await db.execute({
      sql: "DELETE FROM resellers WHERE id=?",
      args: [req.params.id]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not delete reseller' });
  }
});


// ===============================
// PLUGS
// ===============================

app.get('/api/admin/plugs', adminAuth, async (req, res) => {
  try {
    const rows = await db.execute(
      "SELECT * FROM plugs ORDER BY id DESC"
    );

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load plugs' });
  }
});

app.post('/api/admin/plugs', adminAuth, async (req, res) => {
  try {
    const {
      name,
      network,
      host_network,
      data_limit_gb
    } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Plug name required' });
    }

    const result = await db.execute({
      sql: `INSERT INTO plugs
        (name, network, host_network, data_limit_gb)
        VALUES (?,?,?,?)`,
      args: [
        name,
        network || 'Telkom',
        host_network || network || 'Telkom',
        positiveNumber(data_limit_gb)
      ]
    });

    res.json({ id: Number(result.lastInsertRowid) });
  } catch (e) {
    res.status(500).json({ error: 'Could not create plug' });
  }
});

app.put('/api/admin/plugs/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: "SELECT * FROM plugs WHERE id=?",
      args: [req.params.id]
    });

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Plug not found' });
    }

    const row = result.rows[0];

    const {
      name,
      network,
      host_network,
      data_limit_gb,
      active
    } = req.body;

    await db.execute({
      sql: `UPDATE plugs
        SET name=?, network=?, host_network=?,
        data_limit_gb=?, active=? WHERE id=?`,
      args: [
        name ?? row.name,
        network ?? row.network,
        host_network ?? row.host_network,
        data_limit_gb ?? row.data_limit_gb,
        active ?? row.active,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not update plug' });
  }
});

app.delete('/api/admin/plugs/:id', adminAuth, async (req, res) => {
  try {
    await db.execute({
      sql: "DELETE FROM plugs WHERE id=?",
      args: [req.params.id]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not delete plug' });
  }
});


// ===============================
// CLIENTS
// ===============================

app.get('/api/admin/clients', adminAuth, async (req, res) => {
  try {
    const rows = await db.execute(`
      SELECT c.*, r.username AS reseller_username
      FROM clients c
      LEFT JOIN resellers r ON r.id=c.reseller_id
      ORDER BY c.id DESC
    `);

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load clients' });
  }
});

app.post('/api/admin/plug-device', adminAuth, async (req, res) => {
  try {
    const {
      device_id,
      plug_id,
      nickname,
      days,
      data_limit_gb,
      reseller_id
    } = req.body;

    if (!device_id || !plug_id) {
      return res.status(400).json({
        error: 'Device ID and plug ID required'
      });
    }

    const plugResult = await db.execute({
      sql: "SELECT * FROM plugs WHERE id=?",
      args: [plug_id]
    });

    if (!plugResult.rows.length) {
      return res.status(404).json({ error: 'Plug not found' });
    }

    const plug = plugResult.rows[0];
    const customDays = Number(days);

    if (!Number.isInteger(customDays) || customDays <= 0) {
      return res.status(400).json({ error: 'Valid days required' });
    }

    const limitGB = positiveNumber(
      data_limit_gb,
      Number(plug.data_limit_gb || 0)
    );

    const expires = new Date();
    expires.setDate(expires.getDate() + customDays);

    await db.execute({
      sql: `INSERT INTO clients
        (device_id, nickname, reseller_id, plug_id,
         network, host_network, plan_name, days_left,
         data_limit_gb, data_used_gb, subscription_url,
         expires_at, status)
        VALUES (?,?,?,?,?,?,?,?,?,0,'',?,'active')
        ON CONFLICT(device_id) DO UPDATE SET
          nickname=excluded.nickname,
          reseller_id=excluded.reseller_id,
          plug_id=excluded.plug_id,
          network=excluded.network,
          host_network=excluded.host_network,
          plan_name=excluded.plan_name,
          days_left=excluded.days_left,
          data_limit_gb=excluded.data_limit_gb,
          expires_at=excluded.expires_at,
          status='active'`,
      args: [
        device_id,
        nickname || '',
        reseller_id ?? null,
        plug.id,
        plug.network || 'Telkom',
        plug.host_network || plug.network || 'Telkom',
        plug.name,
        customDays,
        limitGB,
        expires.toISOString()
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not activate device' });
  }
});

app.put('/api/admin/clients/:id', adminAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: "SELECT * FROM clients WHERE id=?",
      args: [req.params.id]
    });

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const row = result.rows[0];

    const {
      status,
      days_left,
      data_limit_gb,
      data_used_gb,
      plan_name,
      network,
      host_network
    } = req.body;

    await db.execute({
      sql: `UPDATE clients SET status=?, days_left=?,
        data_limit_gb=?, data_used_gb=?, plan_name=?,
        network=?, host_network=? WHERE id=?`,
      args: [
        status ?? row.status,
        days_left ?? row.days_left,
        data_limit_gb ?? row.data_limit_gb,
        data_used_gb ?? row.data_used_gb,
        plan_name ?? row.plan_name,
        network ?? row.network,
        host_network ?? row.host_network,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not update client' });
  }
});

app.delete('/api/admin/clients/:id', adminAuth, async (req, res) => {
  try {
    await db.execute({
      sql: "DELETE FROM clients WHERE id=?",
      args: [req.params.id]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not delete client' });
  }
});


// ===============================
// ADMIN DASHBOARD
// ===============================

app.get('/api/admin/dashboard', adminAuth, async (req, res) => {
  try {
    const devices = await db.execute(
      "SELECT COUNT(*) AS c, COALESCE(SUM(data_used_gb),0) AS data FROM clients"
    );

    const online = await db.execute(
      "SELECT COUNT(*) AS c FROM clients WHERE last_seen > datetime('now','-5 minutes') AND status='active'"
    );

    const servers = await db.execute(
      "SELECT COUNT(*) AS c FROM servers"
    );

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
  } catch (e) {
    res.status(500).json({ error: 'Dashboard unavailable' });
  }
});


// ===============================
// ADMIN HISTORY
// ===============================

app.get('/api/admin/history', adminAuth, async (req, res) => {
  try {
    const rows = await db.execute(`
      SELECT h.*, r.username AS reseller_username
      FROM history h
      LEFT JOIN resellers r ON r.id=h.reseller_id
      ORDER BY h.id DESC LIMIT 200
    `);

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load history' });
  }
});


// ===============================
// ANNOUNCEMENTS
// ===============================

app.get('/api/admin/announcements', adminAuth, async (req, res) => {
  try {
    const rows = await db.execute(
      "SELECT * FROM announcements ORDER BY id DESC LIMIT 100"
    );

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load announcements' });
  }
});

app.post('/api/admin/announcements', adminAuth, async (req, res) => {
  try {
    const { title, body, reseller_id } = req.body;

    if (!title) {
      return res.status(400).json({ error: 'Title required' });
    }

    await db.execute({
      sql: `INSERT INTO announcements
        (reseller_id, title, body) VALUES (?,?,?)`,
      args: [reseller_id ?? null, title, body || '']
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not publish announcement' });
  }
});


// ===============================
// RESELLER ROUTES
// ===============================

app.get('/api/reseller/plugs', resellerAuth, async (req, res) => {
  try {
    const reseller = await getResellerActive(req.resellerId);

    if (!reseller || reseller.status !== 'active') {
      return res.status(403).json({ error: 'Reseller account inactive' });
    }

    const rows = await db.execute(
      "SELECT * FROM plugs WHERE active=1 ORDER BY id DESC"
    );

    res.json(
      rows.rows.filter(p =>
        resellerCanSell(reseller, p.network || 'Telkom')
      )
    );
  } catch (e) {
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
      sql: "SELECT COUNT(*) AS c FROM history WHERE reseller_id=?",
      args: [reseller.id]
    });

    const clients = await db.execute({
      sql: "SELECT COUNT(*) AS c FROM clients WHERE reseller_id=?",
      args: [reseller.id]
    });

    const data = await db.execute({
      sql: "SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients WHERE reseller_id=?",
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
  } catch (e) {
    res.status(500).json({ error: 'Could not load reseller stats' });
  }
});

app.get('/api/reseller/clients', resellerAuth, async (req, res) => {
  try {
    const rows = await db.execute({
      sql: "SELECT * FROM clients WHERE reseller_id=? ORDER BY id DESC",
      args: [req.resellerId]
    });

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load clients' });
  }
});

app.post('/api/reseller/activate', resellerAuth, async (req, res) => {
  try {
    const reseller = await getResellerActive(req.resellerId);

    if (!reseller || reseller.status !== 'active') {
      return res.status(403).json({ error: 'Reseller account inactive' });
    }

    const {
      device_id,
      plug_id,
      nickname,
      days,
      data_limit_gb
    } = req.body;

    if (!device_id || !plug_id) {
      return res.status(400).json({
        error: 'Device ID and plug ID required'
      });
    }

    const customDays = Number(days);

    if (!Number.isInteger(customDays) || customDays <= 0) {
      return res.status(400).json({ error: 'Valid days required' });
    }

    const plugResult = await db.execute({
      sql: "SELECT * FROM plugs WHERE id=? AND active=1",
      args: [plug_id]
    });

    if (!plugResult.rows.length) {
      return res.status(404).json({ error: 'Plug unavailable' });
    }

    const plug = plugResult.rows[0];

    if (!resellerCanSell(reseller, plug.network || 'Telkom')) {
      return res.status(403).json({
        error: 'You are not allowed to sell this network'
      });
    }

    const limitGB = positiveNumber(
      data_limit_gb,
      Number(plug.data_limit_gb || 0)
    );

    const expires = new Date();
    expires.setDate(expires.getDate() + customDays);

    await db.execute({
      sql: `INSERT INTO clients
        (device_id, nickname, reseller_id, plug_id,
         network, host_network, plan_name, days_left,
         data_limit_gb, data_used_gb, subscription_url,
         expires_at, status)
        VALUES (?,?,?,?,?,?,?,?,?,0,'',?,'active')
        ON CONFLICT(device_id) DO UPDATE SET
          nickname=excluded.nickname,
          reseller_id=excluded.reseller_id,
          plug_id=excluded.plug_id,
          network=excluded.network,
          host_network=excluded.host_network,
          plan_name=excluded.plan_name,
          days_left=excluded.days_left,
          data_limit_gb=excluded.data_limit_gb,
          expires_at=excluded.expires_at,
          status='active'`,
      args: [
        device_id,
        nickname || '',
        reseller.id,
        plug.id,
        plug.network || 'Telkom',
        plug.host_network || plug.network || 'Telkom',
        plug.name,
        customDays,
        limitGB,
        expires.toISOString()
      ]
    });

    await db.execute({
      sql: `INSERT INTO history
        (reseller_id, device_id, plug_name, network, action)
        VALUES (?,?,?,?, 'activate')`,
      args: [
        reseller.id,
        device_id,
        plug.name,
        plug.network || 'Telkom'
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Activation failed' });
  }
});

app.put('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: "SELECT * FROM clients WHERE id=? AND reseller_id=?",
      args: [req.params.id, req.resellerId]
    });

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const row = result.rows[0];
    const { status, days_left } = req.body;

    await db.execute({
      sql: "UPDATE clients SET status=?, days_left=? WHERE id=?",
      args: [
        status ?? row.status,
        days_left ?? row.days_left,
        row.id
      ]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not update client' });
  }
});

app.delete('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  try {
    await db.execute({
      sql: "DELETE FROM clients WHERE id=? AND reseller_id=?",
      args: [req.params.id, req.resellerId]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not delete client' });
  }
});

app.get('/api/reseller/history', resellerAuth, async (req, res) => {
  try {
    const rows = await db.execute({
      sql: "SELECT * FROM history WHERE reseller_id=? ORDER BY id DESC LIMIT 100",
      args: [req.resellerId]
    });

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load history' });
  }
});


// ===============================
// CLIENT DEVICE ROUTES
// ===============================

app.get('/api/client/profile', async (req, res) => {
  try {
    const deviceId = req.query.device_id;

    if (!deviceId) {
      return res.status(400).json({ error: 'device_id required' });
    }

    const result = await db.execute({
      sql: `SELECT c.*, r.status AS reseller_status
        FROM clients c
        LEFT JOIN resellers r ON r.id=c.reseller_id
        WHERE c.device_id=?`,
      args: [deviceId]
    });

    if (!result.rows.length) {
      return res.json({
        status: 'unlinked',
        message: 'NO ACTIVE PLUG'
      });
    }

    const row = result.rows[0];

    if (row.status === 'blocked') {
      return res.json({ status: 'blocked', message: 'BLOCKED' });
    }

    if (row.status === 'expired') {
      return res.json({ status: 'expired', message: 'RENEW UR PLUG' });
    }

    if (row.status !== 'active' ||
        (row.reseller_id && row.reseller_status !== 'active')) {
      return res.json({ status: 'blocked', message: 'BLOCKED' });
    }

    if (row.data_limit_gb > 0 &&
        row.data_used_gb >= row.data_limit_gb) {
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

    await db.execute({
      sql: "UPDATE clients SET last_seen=CURRENT_TIMESTAMP, days_left=? WHERE id=?",
      args: [daysLeft, row.id]
    });

    res.json({
      status: 'active',
      subscription_url: server.subscription_url,
      server_name: server.name,
      plan_name: row.plan_name,
      network: row.network,
      host_network: hostNetwork,
      valid_until: expiry.toISOString().slice(0, 10),
      days_left: daysLeft,
      data_limit_gb: row.data_limit_gb,
      data_used_gb: row.data_used_gb
    });
  } catch (e) {
    res.status(500).json({ error: 'Could not load device profile' });
  }
});

app.get('/api/client/announcements', async (req, res) => {
  try {
    const rows = await db.execute(
      "SELECT title, body, date FROM announcements ORDER BY id DESC LIMIT 20"
    );

    res.json(rows.rows);
  } catch (e) {
    res.status(500).json({ error: 'Could not load announcements' });
  }
});

app.post('/api/client/heartbeat', async (req, res) => {
  try {
    const { device_id, down_mb, up_mb } = req.body;

    if (!device_id) {
      return res.status(400).json({ error: 'device_id required' });
    }

    const result = await db.execute({
      sql: "SELECT * FROM clients WHERE device_id=?",
      args: [device_id]
    });

    if (!result.rows.length) {
      return res.json({ ok: true });
    }

    const row = result.rows[0];

    const download = positiveNumber(down_mb);
    const upload = positiveNumber(up_mb);
    const usedGB = (download + upload) / 1024;

    let status = row.status;

    if (
      row.data_limit_gb > 0 &&
      Number(row.data_used_gb) + usedGB >= Number(row.data_limit_gb)
    ) {
      status = 'expired';
    }

    await db.execute({
      sql: `UPDATE clients
        SET data_used_gb=data_used_gb+?,
        last_seen=CURRENT_TIMESTAMP,
        status=?
        WHERE id=?`,
      args: [usedGB, status, row.id]
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Heartbeat failed' });
  }
});


// ===============================
// ERROR HANDLING
// ===============================

app.use((err, req, res, next) => {
  console.error('API error:', err);

  if (res.headersSent) return next(err);

  res.status(500).json({
    error: 'Internal server error'
  });
});

module.exports = app;