const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@libsql/client');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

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
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS plugs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      network TEXT DEFAULT 'Telkom',
      host_network TEXT DEFAULT 'Telkom',
      days INTEGER DEFAULT 7,
      data_limit_gb REAL DEFAULT 7,
      price_zar REAL DEFAULT 0,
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
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT,
      sender TEXT,
      text TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT,
      reseller_code TEXT,
      note TEXT,
      status TEXT DEFAULT 'waiting',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`
  ];
  for (const sql of tables) await db.execute(sql);

  for (const migration of [
    "ALTER TABLE plugs ADD COLUMN network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE plugs ADD COLUMN host_network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE clients ADD COLUMN network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE clients ADD COLUMN host_network TEXT DEFAULT 'Telkom'",
    "ALTER TABLE history ADD COLUMN network TEXT DEFAULT 'Telkom'"
  ]) {
    try { await db.execute(migration); } catch (_) {}
  }

  const adminUser = await db.execute("SELECT value FROM settings WHERE key='admin_user'");
  if (adminUser.rows.length === 0) {
    await db.execute("INSERT INTO settings (key, value) VALUES ('admin_user','admin')");
    await db.execute({
      sql: "INSERT INTO settings (key, value) VALUES ('admin_hash',?)",
      args: [bcrypt.hashSync('admin123', 10)]
    });
  }

  const plugs = await db.execute("SELECT COUNT(*) as c FROM plugs");
  if (Number(plugs.rows[0].c) === 0) {
    await db.execute({
      sql: "INSERT INTO plugs (name, network, host_network, days, data_limit_gb, price_zar) VALUES (?,?,?,?,?,0)",
      args: ['TELKOM UNLIMITED 7 DAYS', 'Telkom', 'Telkom', 7, 7]
    });
    await db.execute({
      sql: "INSERT INTO plugs (name, network, host_network, days, data_limit_gb, price_zar) VALUES (?,?,?,?,?,0)",
      args: ['MTN UNLIMITED 14 DAYS', 'MTN', 'MTN', 14, 15]
    });
  }

  const servers = await db.execute("SELECT COUNT(*) as c FROM servers");
  if (Number(servers.rows[0].c) === 0) {
    await db.execute({
      sql: "INSERT INTO servers (name, network, subscription_url, status) VALUES (?,?,?,?)",
      args: ['FS Reality Telkom', 'Telkom', '', 'up']
    });
  }
}

let readyPromise = initDb();

app.use(async (req, res, next) => {
  try {
    await readyPromise;
    next();
  } catch (e) {
    res.status(500).json({ error: 'DB init failed: ' + e.message });
  }
});

function adminAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

function resellerAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'reseller') return res.status(403).json({ error: 'Reseller only' });
    req.resellerId = payload.id;
    next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

async function getResellerActive(id) {
  const r = await db.execute({ sql: "SELECT * FROM resellers WHERE id=?", args: [id] });
  if (r.rows.length === 0) return null;
  return r.rows[0];
}

async function getServerForNetwork(network) {
  const r = await db.execute({
    sql: "SELECT * FROM servers WHERE network=? AND status='up' AND subscription_url IS NOT NULL AND subscription_url != '' ORDER BY id DESC LIMIT 1",
    args: [network || 'Telkom']
  });
  return r.rows[0] || null;
}

app.get('/', (req, res) => res.send('FS VPN Panel API is running'));
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.post('/api/admin/change-password', adminAuth, async (req, res) => {
  const { new_password } = req.body;
  if (!new_password || new_password.length < 4) return res.status(400).json({ error: 'Password too short' });
  await db.execute({ sql: "UPDATE settings SET value=? WHERE key='admin_hash'", args: [bcrypt.hashSync(new_password, 10)] });
  res.json({ ok: true });
});

app.post('/api/admin/login', async (req, res) => {
  const { username, password } = req.body;
  const u = await db.execute("SELECT value FROM settings WHERE key='admin_user'");
  const h = await db.execute("SELECT value FROM settings WHERE key='admin_hash'");
  if (username !== u.rows[0]?.value || !bcrypt.compareSync(password || '', h.rows[0]?.value || '')) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token });
});

app.post('/api/reseller/login', async (req, res) => {
  const { username, password } = req.body;
  const r = await db.execute({ sql: "SELECT * FROM resellers WHERE username=?", args: [username] });
  if (r.rows.length === 0) return res.status(401).json({ error: 'Invalid credentials' });
  const row = r.rows[0];
  if (!bcrypt.compareSync(password || '', row.password_hash)) return res.status(401).json({ error: 'Invalid credentials' });
  if (row.status !== 'active') return res.status(403).json({ error: 'Account blocked/stopped' });
  const token = jwt.sign({ role: 'reseller', id: row.id }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, reseller_id: row.id, username: row.username });
});

app.get('/api/admin/servers', adminAuth, async (req, res) => {
  const rows = await db.execute("SELECT * FROM servers ORDER BY id DESC");
  res.json(rows.rows);
});

app.post('/api/admin/servers', adminAuth, async (req, res) => {
  const { name, network, subscription_url, status } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const r = await db.execute({
    sql: "INSERT INTO servers (name, network, subscription_url, status) VALUES (?,?,?,?)",
    args: [name, network || 'Telkom', subscription_url || '', status || 'up']
  });
  res.json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/admin/servers/:id', adminAuth, async (req, res) => {
  const s = await db.execute({ sql: "SELECT * FROM servers WHERE id=?", args: [req.params.id] });
  if (s.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const row = s.rows[0];
  const { name, network, subscription_url, status } = req.body;
  await db.execute({
    sql: "UPDATE servers SET name=?, network=?, subscription_url=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
    args: [
      name ?? row.name,
      network ?? row.network,
      subscription_url ?? row.subscription_url,
      status ?? row.status,
      row.id
    ]
  });
  res.json({ ok: true });
});

app.delete('/api/admin/servers/:id', adminAuth, async (req, res) => {
  await db.execute({ sql: "DELETE FROM servers WHERE id=?", args: [req.params.id] });
  res.json({ ok: true });
});

app.get('/api/admin/resellers', adminAuth, async (req, res) => {
  const rows = await db.execute(`
    SELECT r.*,
      (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id) AS clients_count,
      (SELECT COALESCE(SUM(c.data_used_gb),0) FROM clients c WHERE c.reseller_id=r.id) AS total_data_used,
      (SELECT COALESCE(SUM(h.price_zar),0) FROM history h WHERE h.reseller_id=r.id) AS total_sales
    FROM resellers r ORDER BY r.id DESC
  `);
  res.json(rows.rows);
});

app.post('/api/admin/resellers', adminAuth, async (req, res) => {
  const { username, password, daily_target, monthly_target } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  try {
    const hash = bcrypt.hashSync(password, 10);
    const r = await db.execute({
      sql: `INSERT INTO resellers (username, password_hash, daily_target, monthly_target)
            VALUES (?,?,?,?)`,
      args: [username, hash, daily_target ?? 50, monthly_target ?? 600]
    });
    res.json({ id: Number(r.lastInsertRowid) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.put('/api/admin/resellers/:id', adminAuth, async (req, res) => {
  const { daily_target, monthly_target, status, password } = req.body;
  const r = await db.execute({ sql: "SELECT * FROM resellers WHERE id=?", args: [req.params.id] });
  if (r.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const row = r.rows[0];
  if (password) {
    await db.execute({ sql: "UPDATE resellers SET password_hash=? WHERE id=?", args: [bcrypt.hashSync(password, 10), row.id] });
  }
  await db.execute({
    sql: `UPDATE resellers SET daily_target=?, monthly_target=?, status=? WHERE id=?`,
    args: [daily_target ?? row.daily_target, monthly_target ?? row.monthly_target, status ?? row.status, row.id]
  });
  res.json({ ok: true });
});

app.delete('/api/admin/resellers/:id', adminAuth, async (req, res) => {
  await db.execute({ sql: "DELETE FROM resellers WHERE id=?", args: [req.params.id] });
  await db.execute({ sql: "DELETE FROM clients WHERE reseller_id=?", args: [req.params.id] });
  res.json({ ok: true });
});

app.get('/api/admin/plugs', adminAuth, async (req, res) => {
  const rows = await db.execute("SELECT * FROM plugs ORDER BY id DESC");
  res.json(rows.rows);
});

app.post('/api/admin/plugs', adminAuth, async (req, res) => {
  const { name, network, host_network, days, data_limit_gb } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const r = await db.execute({
    sql: "INSERT INTO plugs (name, network, host_network, days, data_limit_gb, price_zar) VALUES (?,?,?,?,?,0)",
    args: [
      name,
      network || 'Telkom',
      host_network || network || 'Telkom',
      days ?? 7,
      data_limit_gb ?? 7
    ]
  });
  res.json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/admin/plugs/:id', adminAuth, async (req, res) => {
  const p = await db.execute({ sql: "SELECT * FROM plugs WHERE id=?", args: [req.params.id] });
  if (p.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const row = p.rows[0];
  const { name, network, host_network, days, data_limit_gb, active } = req.body;
  await db.execute({
    sql: "UPDATE plugs SET name=?, network=?, host_network=?, days=?, data_limit_gb=?, active=? WHERE id=?",
    args: [
      name ?? row.name,
      network ?? row.network,
      host_network ?? row.host_network,
      days ?? row.days,
      data_limit_gb ?? row.data_limit_gb,
      active ?? row.active,
      row.id
    ]
  });
  res.json({ ok: true });
});

app.delete('/api/admin/plugs/:id', adminAuth, async (req, res) => {
  await db.execute({ sql: "DELETE FROM plugs WHERE id=?", args: [req.params.id] });
  res.json({ ok: true });
});

app.get('/api/admin/clients', adminAuth, async (req, res) => {
  const rows = await db.execute(`
    SELECT c.*, r.username AS reseller_username
    FROM clients c LEFT JOIN resellers r ON r.id=c.reseller_id
    ORDER BY c.id DESC
  `);
  res.json(rows.rows);
});

app.post('/api/admin/plug-device', adminAuth, async (req, res) => {
  const { device_id, plug_id, nickname, data_limit_gb, reseller_id } = req.body;
  if (!device_id || !plug_id) return res.status(400).json({ error: 'device_id and plug_id required' });
  const plugRes = await db.execute({ sql: "SELECT * FROM plugs WHERE id=?", args: [plug_id] });
  if (plugRes.rows.length === 0) return res.status(404).json({ error: 'Plug not found' });
  const plug = plugRes.rows[0];
  const limitGB = data_limit_gb !== undefined && data_limit_gb !== null && data_limit_gb !== ""
    ? Number(data_limit_gb)
    : plug.data_limit_gb;
  const expires = new Date();
  expires.setDate(expires.getDate() + plug.days);
  const expiresStr = expires.toISOString();

  await db.execute({
    sql: `INSERT INTO clients (device_id, nickname, reseller_id, plug_id, network, host_network, plan_name, days_left, data_limit_gb, data_used_gb, subscription_url, expires_at, status)
          VALUES (?,?,?,?,?,?,?,?,?,0,'',?, 'active')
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
    args: [device_id, nickname || '', reseller_id ?? null, plug.id, plug.network || 'Telkom', plug.host_network || plug.network || 'Telkom', plug.name, plug.days, limitGB, expiresStr]
  });
  res.json({ ok: true });
});

app.post('/api/admin/fix-client', adminAuth, async (req, res) => {
  const { device_id, data_limit_gb, status, days_left } = req.body;
  if (!device_id) return res.status(400).json({ error: 'device_id required' });
  const c = await db.execute({ sql: "SELECT * FROM clients WHERE device_id=?", args: [device_id] });
  if (c.rows.length === 0) return res.status(404).json({ error: 'Client not found' });
  const row = c.rows[0];
  await db.execute({
    sql: "UPDATE clients SET data_limit_gb=?, status=?, days_left=? WHERE id=?",
    args: [data_limit_gb ?? row.data_limit_gb, status ?? row.status, days_left ?? row.days_left, row.id]
  });
  res.json({ ok: true });
});

app.put('/api/admin/clients/:id', adminAuth, async (req, res) => {
  const c = await db.execute({ sql: "SELECT * FROM clients WHERE id=?", args: [req.params.id] });
  if (c.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const row = c.rows[0];
  const { status, days_left, data_limit_gb, data_used_gb, plan_name, network, host_network } = req.body;
  await db.execute({
    sql: `UPDATE clients SET status=?, days_left=?, data_limit_gb=?, data_used_gb=?, plan_name=?, network=?, host_network=? WHERE id=?`,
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
});

app.delete('/api/admin/clients/:id', adminAuth, async (req, res) => {
  await db.execute({ sql: "DELETE FROM clients WHERE id=?", args: [req.params.id] });
  res.json({ ok: true });
});

app.get('/api/admin/history', adminAuth, async (req, res) => {
  const rows = await db.execute(`
    SELECT h.*, r.username AS reseller_username
    FROM history h LEFT JOIN resellers r ON r.id=h.reseller_id
    ORDER BY h.id DESC LIMIT 200
  `);
  res.json(rows.rows);
});

app.get('/api/admin/requests', adminAuth, async (req, res) => {
  const rows = await db.execute("SELECT * FROM requests ORDER BY id DESC LIMIT 200");
  res.json(rows.rows);
});

app.get('/api/admin/announcements', adminAuth, async (req, res) => {
  const rows = await db.execute("SELECT * FROM announcements ORDER BY id DESC LIMIT 100");
  res.json(rows.rows);
});

app.post('/api/admin/announcements', adminAuth, async (req, res) => {
  const { title, body, reseller_id } = req.body;
  if (!title) return res.status(400).json({ error: 'title required' });
  await db.execute({
    sql: "INSERT INTO announcements (reseller_id, title, body) VALUES (?,?,?)",
    args: [reseller_id ?? null, title, body ?? '']
  });
  res.json({ ok: true });
});

app.get('/api/admin/dashboard', adminAuth, async (req, res) => {
  const devices = await db.execute("SELECT COUNT(*) AS c, COALESCE(SUM(data_used_gb),0) AS data FROM clients");
  const online = await db.execute("SELECT COUNT(*) AS c FROM clients WHERE last_seen > datetime('now','-5 minutes') AND status='active'");
  const servers = await db.execute("SELECT COUNT(*) AS c FROM servers WHERE status='up'");
  const requests = await db.execute("SELECT COUNT(*) AS c FROM requests WHERE status='waiting'");
  const expired = await db.execute("SELECT COUNT(*) AS c FROM clients WHERE status='expired'");
  const blocked = await db.execute("SELECT COUNT(*) AS c FROM clients WHERE status='blocked'");
  const serverDown = await db.execute("SELECT COUNT(*) AS c FROM servers WHERE status!='up'");
  res.json({
    devices: Number(devices.rows[0].c),
    data_used_gb: Number(devices.rows[0].data),
    online: Number(online.rows[0].c),
    servers: Number(servers.rows[0].c),
    requests: Number(requests.rows[0].c),
    expired: Number(expired.rows[0].c),
    blocked: Number(blocked.rows[0].c),
    server_status: Number(serverDown.rows[0].c) > 0 ? 'down' : 'up'
  });
});app.get('/api/reseller/plugs', resellerAuth, async (req, res) => {
  const rows = await db.execute("SELECT * FROM plugs WHERE active=1 ORDER BY id DESC");
  res.json(rows.rows);
});

app.get('/api/reseller/stats', resellerAuth, async (req, res) => {
  const r = await getResellerActive(req.resellerId);
  if (!r || r.status !== 'active') return res.status(403).json({ error: 'Reseller blocked/stopped' });

  const todayCount = await db.execute({
    sql: "SELECT COUNT(*) AS cnt FROM history WHERE reseller_id=? AND date(created_at)=date('now')",
    args: [r.id]
  });
  const monthCount = await db.execute({
    sql: "SELECT COUNT(*) AS cnt FROM history WHERE reseller_id=? AND strftime('%Y-%m', created_at)=strftime('%Y-%m','now')",
    args: [r.id]
  });
  const totalCount = await db.execute({
    sql: "SELECT COUNT(*) AS cnt FROM history WHERE reseller_id=?",
    args: [r.id]
  });
  const clientsCount = await db.execute({
    sql: "SELECT COUNT(*) AS c FROM clients WHERE reseller_id=?",
    args: [r.id]
  });
  const dataUsed = await db.execute({
    sql: "SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients WHERE reseller_id=?",
    args: [r.id]
  });
  const waiting = await db.execute({
    sql: "SELECT COUNT(*) AS c FROM requests WHERE reseller_code=? AND status='waiting'",
    args: [r.username]
  });

  res.json({
    today_sold: Number(todayCount.rows[0].cnt),
    today_count: Number(todayCount.rows[0].cnt),
    month_generated: Number(monthCount.rows[0].cnt),
    total_sold: Number(totalCount.rows[0].cnt),
    total_count: Number(totalCount.rows[0].cnt),
    people_plugged: Number(clientsCount.rows[0].c),
    total_data_used: Number(dataUsed.rows[0].total),
    waiting_requests: Number(waiting.rows[0].c),
    daily_target: r.daily_target,
    monthly_target: r.monthly_target,
    status: r.status
  });
});

app.get('/api/reseller/clients', resellerAuth, async (req, res) => {
  const rows = await db.execute({ sql: "SELECT * FROM clients WHERE reseller_id=? ORDER BY id DESC", args: [req.resellerId] });
  res.json(rows.rows);
});

app.post('/api/reseller/activate', resellerAuth, async (req, res) => {
  const r = await getResellerActive(req.resellerId);
  if (!r || r.status !== 'active') return res.status(403).json({ error: 'Reseller blocked/stopped' });

  const { device_id, plug_id, nickname } = req.body;
  if (!device_id || !plug_id) return res.status(400).json({ error: 'device_id and plug_id required' });

  const plugRes = await db.execute({ sql: "SELECT * FROM plugs WHERE id=? AND active=1", args: [plug_id] });
  if (plugRes.rows.length === 0) return res.status(404).json({ error: 'Plug not found or disabled' });
  const plug = plugRes.rows[0];

  const expires = new Date();
  expires.setDate(expires.getDate() + plug.days);
  const expiresStr = expires.toISOString();

  await db.execute({
    sql: `INSERT INTO clients (device_id, nickname, reseller_id, plug_id, network, host_network, plan_name, days_left, data_limit_gb, data_used_gb, subscription_url, expires_at, status)
          VALUES (?,?,?,?,?,?,?,?,?,0,'',?, 'active')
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
    args: [device_id, nickname || '', r.id, plug.id, plug.network || 'Telkom', plug.host_network || plug.network || 'Telkom', plug.name, plug.days, plug.data_limit_gb, expiresStr]
  });

  await db.execute({
    sql: "INSERT INTO history (reseller_id, device_id, plug_name, network, price_zar, commission_zar, action) VALUES (?,?,?,?,0,0,'activate')",
    args: [r.id, device_id, plug.name, plug.network || 'Telkom']
  });

  await db.execute({
    sql: "UPDATE requests SET status='approved' WHERE device_id=? AND reseller_code=?",
    args: [device_id, r.username]
  });

  res.json({ ok: true });
});

app.put('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  const c = await db.execute({
    sql: "SELECT * FROM clients WHERE id=? AND reseller_id=?",
    args: [req.params.id, req.resellerId]
  });
  if (c.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const row = c.rows[0];
  const { status, days_left } = req.body;
  await db.execute({
    sql: "UPDATE clients SET status=?, days_left=? WHERE id=?",
    args: [status ?? row.status, days_left ?? row.days_left, row.id]
  });
  res.json({ ok: true });
});

app.delete('/api/reseller/clients/:id', resellerAuth, async (req, res) => {
  await db.execute({
    sql: "DELETE FROM clients WHERE id=? AND reseller_id=?",
    args: [req.params.id, req.resellerId]
  });
  res.json({ ok: true });
});

app.get('/api/reseller/history', resellerAuth, async (req, res) => {
  const rows = await db.execute({
    sql: "SELECT * FROM history WHERE reseller_id=? ORDER BY id DESC LIMIT 100",
    args: [req.resellerId]
  });
  res.json(rows.rows);
});

app.get('/api/reseller/requests', resellerAuth, async (req, res) => {
  const r = await getResellerActive(req.resellerId);
  if (!r) return res.json([]);
  const rows = await db.execute({
    sql: "SELECT * FROM requests WHERE reseller_code=? ORDER BY id DESC LIMIT 100",
    args: [r.username]
  });
  res.json(rows.rows);
});

app.post('/api/client/request', async (req, res) => {
  const { device_id, reseller_code } = req.body;
  if (!device_id) return res.status(400).json({ error: 'device_id required' });
  await db.execute({
    sql: "INSERT INTO requests (device_id, reseller_code) VALUES (?,?)",
    args: [device_id, reseller_code || '']
  });
  res.json({ ok: true });
});

app.get('/api/client/profile', async (req, res) => {
  const device_id = req.query.device_id;
  if (!device_id) return res.status(400).json({ error: 'device_id required' });

  const c = await db.execute({
    sql: `SELECT c.*, r.status AS reseller_status
          FROM clients c
          LEFT JOIN resellers r ON r.id = c.reseller_id
          WHERE c.device_id=?`,
    args: [device_id]
  });
  if (c.rows.length === 0) {
    return res.json({ status: 'unlinked', message: 'NO ACTIVE PLUG' });
  }
  const row = c.rows[0];

  if (row.status === 'blocked') {
    return res.json({ status: 'blocked', message: 'BLOCKED' });
  }
  if (row.status === 'expired') {
    return res.json({ status: 'expired', message: 'RENEW UR PLUG' });
  }
  if (row.status !== 'active') {
    return res.json({ status: 'blocked', message: 'BLOCKED' });
  }
  if (row.reseller_id && row.reseller_status !== 'active') {
    return res.json({ status: 'blocked', message: 'BLOCKED' });
  }
  if (row.data_limit_gb > 0 && row.data_used_gb >= row.data_limit_gb) {
    await db.execute({ sql: "UPDATE clients SET status='expired' WHERE id=?", args: [row.id] });
    return res.json({ status: 'expired', message: 'RENEW UR PLUG' });
  }

  const exp = new Date(row.expires_at);
  const diffMs = exp.getTime() - Date.now();
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  if (diffMs <= 0) {
    await db.execute({ sql: "UPDATE clients SET status='expired' WHERE id=?", args: [row.id] });
    return res.json({ status: 'expired', message: 'RENEW UR PLUG' });
  }

  const hostNet = row.host_network || row.network || 'Telkom';
  const server = await getServerForNetwork(hostNet);
  if (!server || !server.subscription_url) {
    return res.json({ status: 'blocked', message: 'BLOCKED' });
  }

  await db.execute({
    sql: "UPDATE clients SET last_seen=CURRENT_TIMESTAMP, days_left=? WHERE id=?",
    args: [diffDays, row.id]
  });

  res.json({
    status: 'active',
    subscription_url: server.subscription_url,
    server_name: `${hostNet} Reality Node`,
    plan_name: row.plan_name,
    network: row.network,
    host_network: hostNet,
    valid_until: exp.toISOString().slice(0, 10),
    days_left: `${diffDays} days left`,
    data_limit_gb: row.data_limit_gb,
    data_used_gb: row.data_used_gb
  });
});

app.get('/api/client/announcements', async (req, res) => {
  const rows = await db.execute("SELECT title, body, date FROM announcements ORDER BY id DESC LIMIT 20");
  res.json(rows.rows);
});

app.post('/api/client/heartbeat', async (req, res) => {
  const { device_id, down_mb, up_mb } = req.body;
  if (!device_id) return res.json({ ok: true });

  const c = await db.execute({ sql: "SELECT * FROM clients WHERE device_id=?", args: [device_id] });
  if (c.rows.length === 0) return res.json({ ok: true });

  const row = c.rows[0];
  const usedGB = ((down_mb || 0) + (up_mb || 0)) / 1024;
  let newStatus = row.status;
  if (row.data_limit_gb > 0 && (row.data_used_gb + usedGB) >= row.data_limit_gb) {
    newStatus = 'expired';
  }
  await db.execute({
    sql: "UPDATE clients SET data_used_gb = data_used_gb + ?, last_seen=CURRENT_TIMESTAMP, status=? WHERE id=?",
    args: [usedGB, newStatus, row.id]
  });
  res.json({ ok: true });
});

app.post('/api/client/message', async (req, res) => {
  const { device_id, text } = req.body;
  if (!device_id || !text) return res.status(400).json({ error: 'device_id and text required' });
  await db.execute({
    sql: "INSERT INTO messages (device_id, sender, text) VALUES (?, 'client', ?)",
    args: [device_id, text]
  });
  res.json({ ok: true });
});

module.exports = app;