const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');

const app = express();
app.use(cors());
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || 'fourseven-secret-change-me';
const db = new Database('/tmp/fsvpn.sqlite');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS resellers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE,
  password_hash TEXT,
  commission_percent REAL DEFAULT 60,
  daily_target REAL DEFAULT 50,
  monthly_target REAL DEFAULT 600,
  rate_zar REAL DEFAULT 175,
  status TEXT DEFAULT 'active',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS plugs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  days INTEGER DEFAULT 7,
  data_limit_gb REAL DEFAULT 7,
  price_zar REAL DEFAULT 175,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT UNIQUE,
  nickname TEXT,
  reseller_id INTEGER,
  plug_id INTEGER,
  plan_name TEXT,
  days_left INTEGER DEFAULT 0,
  data_limit_gb REAL DEFAULT 0,
  data_used_gb REAL DEFAULT 0,
  subscription_url TEXT,
  expires_at TEXT,
  status TEXT DEFAULT 'active',
  last_seen TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reseller_id INTEGER,
  device_id TEXT,
  plug_name TEXT,
  price_zar REAL,
  commission_zar REAL,
  action TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reseller_id INTEGER,
  title TEXT,
  body TEXT,
  date TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT,
  sender TEXT,
  text TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT,
  reseller_code TEXT,
  note TEXT,
  status TEXT DEFAULT 'waiting',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

if (!db.prepare("SELECT value FROM settings WHERE key='admin_user'").get()) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('admin_user','admin')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('admin_hash',?)").run(bcrypt.hashSync('admin123', 10));
}

if (db.prepare("SELECT COUNT(*) as c FROM plugs").get().c === 0) {
  db.prepare("INSERT INTO plugs (name, days, data_limit_gb, price_zar) VALUES (?,?,?,?)")
    .run('TELKOM UNLIMITED 7 DAYS', 7, 7, 175);
  db.prepare("INSERT INTO plugs (name, days, data_limit_gb, price_zar) VALUES (?,?,?,?)")
    .run('TELKOM UNLIMITED 14 DAYS', 14, 15, 300);
}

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
    const r = db.prepare("SELECT * FROM resellers WHERE id=?").get(payload.id);
    if (!r || r.status !== 'active') return res.status(403).json({ error: 'Reseller blocked/stopped' });
    req.reseller = r;
    next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

app.get('/', (req, res) => res.send('FS VPN Panel API is running'));

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  const user = db.prepare("SELECT value FROM settings WHERE key='admin_user'").get()?.value;
  const hash = db.prepare("SELECT value FROM settings WHERE key='admin_hash'").get()?.value;
  if (username !== user || !bcrypt.compareSync(password || '', hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token });
});

app.post('/api/reseller/login', (req, res) => {
  const { username, password } = req.body;
  const r = db.prepare("SELECT * FROM resellers WHERE username=?").get(username);
  if (!r || !bcrypt.compareSync(password || '', r.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  if (r.status !== 'active') return res.status(403).json({ error: 'Account blocked/stopped' });
  const token = jwt.sign({ role: 'reseller', id: r.id }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, reseller_id: r.id, username: r.username });
});

app.get('/api/admin/resellers', adminAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT r.*,
      (SELECT COUNT(*) FROM clients c WHERE c.reseller_id=r.id) AS clients_count,
      (SELECT COALESCE(SUM(c.data_used_gb),0) FROM clients c WHERE c.reseller_id=r.id) AS total_data_used,
      (SELECT COALESCE(SUM(h.price_zar),0) FROM history h WHERE h.reseller_id=r.id) AS total_sales
    FROM resellers r ORDER BY r.id DESC
  `).all();
  res.json(rows);
});

app.post('/api/admin/resellers', adminAuth, (req, res) => {
  const { username, password, commission_percent, daily_target, monthly_target, rate_zar } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  try {
    const hash = bcrypt.hashSync(password, 10);
    const info = db.prepare(`INSERT INTO resellers
      (username, password_hash, commission_percent, daily_target, monthly_target, rate_zar)
      VALUES (?,?,?,?,?,?)`)
      .run(username, hash, commission_percent ?? 60, daily_target ?? 50, monthly_target ?? 600, rate_zar ?? 175);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.put('/api/admin/resellers/:id', adminAuth, (req, res) => {
  const { commission_percent, daily_target, monthly_target, rate_zar, status, password } = req.body;
  const r = db.prepare("SELECT * FROM resellers WHERE id=?").get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (password) {
    db.prepare("UPDATE resellers SET password_hash=? WHERE id=?").run(bcrypt.hashSync(password, 10), r.id);
  }
  db.prepare(`UPDATE resellers SET
    commission_percent=?, daily_target=?, monthly_target=?, rate_zar=?, status=?
    WHERE id=?`)
    .run(
      commission_percent ?? r.commission_percent,
      daily_target ?? r.daily_target,
      monthly_target ?? r.monthly_target,
      rate_zar ?? r.rate_zar,
      status ?? r.status,
      r.id
    );
  res.json({ ok: true });
});

app.delete('/api/admin/resellers/:id', adminAuth, (req, res) => {
  const r = db.prepare("SELECT * FROM resellers WHERE id=?").get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  db.prepare("DELETE FROM resellers WHERE id=?").run(r.id);
  db.prepare("DELETE FROM clients WHERE reseller_id=?").run(r.id);
  res.json({ ok: true });
});

app.get('/api/admin/plugs', adminAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM plugs ORDER BY id DESC").all());
});

app.post('/api/admin/plugs', adminAuth, (req, res) => {
  const { name, days, data_limit_gb, price_zar } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const info = db.prepare("INSERT INTO plugs (name, days, data_limit_gb, price_zar) VALUES (?,?,?,?)")
    .run(name, days ?? 7, data_limit_gb ?? 7, price_zar ?? 175);
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/admin/plugs/:id', adminAuth, (req, res) => {
  const p = db.prepare("SELECT * FROM plugs WHERE id=?").get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const { name, days, data_limit_gb, price_zar, active } = req.body;
  db.prepare("UPDATE plugs SET name=?, days=?, data_limit_gb=?, price_zar=?, active=? WHERE id=?")
    .run(name ?? p.name, days ?? p.days, data_limit_gb ?? p.data_limit_gb, price_zar ?? p.price_zar, active ?? p.active, p.id);
  res.json({ ok: true });
});

app.delete('/api/admin/plugs/:id', adminAuth, (req, res) => {
  db.prepare("DELETE FROM plugs WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/admin/clients', adminAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT c.*, r.username AS reseller_username
    FROM clients c LEFT JOIN resellers r ON r.id=c.reseller_id
    ORDER BY c.id DESC
  `).all();
  res.json(rows);
});

app.put('/api/admin/clients/:id', adminAuth, (req, res) => {
  const c = db.prepare("SELECT * FROM clients WHERE id=?").get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const { status, days_left, data_limit_gb, data_used_gb, plan_name, subscription_url } = req.body;
  db.prepare(`UPDATE clients SET status=?, days_left=?, data_limit_gb=?, data_used_gb=?, plan_name=?, subscription_url=? WHERE id=?`)
    .run(
      status ?? c.status,
      days_left ?? c.days_left,
      data_limit_gb ?? c.data_limit_gb,
      data_used_gb ?? c.data_used_gb,
      plan_name ?? c.plan_name,
      subscription_url ?? c.subscription_url,
      c.id
    );
  res.json({ ok: true });
});

app.delete('/api/admin/clients/:id', adminAuth, (req, res) => {
  db.prepare("DELETE FROM clients WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/admin/history', adminAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT h.*, r.username AS reseller_username
    FROM history h LEFT JOIN resellers r ON r.id=h.reseller_id
    ORDER BY h.id DESC LIMIT 200
  `).all();
  res.json(rows);
});

app.get('/api/admin/requests', adminAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM requests ORDER BY id DESC LIMIT 200").all());
});

app.get('/api/admin/announcements', adminAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM announcements ORDER BY id DESC LIMIT 100").all());
});

app.post('/api/admin/announcements', adminAuth, (req, res) => {
  const { title, body, reseller_id } = req.body;
  if (!title) return res.status(400).json({ error: 'title required' });
  db.prepare("INSERT INTO announcements (reseller_id, title, body) VALUES (?,?,?)")
    .run(reseller_id ?? null, title, body ?? '');
  res.json({ ok: true });
});

app.get('/api/reseller/plugs', resellerAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM plugs WHERE active=1 ORDER BY id DESC").all());
});

app.get('/api/reseller/stats', resellerAuth, (req, res) => {
  const r = req.reseller;
  const todaySales = db.prepare("SELECT COALESCE(SUM(price_zar),0) AS total, COUNT(*) AS cnt FROM history WHERE reseller_id=? AND date(created_at)=date('now')").get(r.id);
  const monthSales = db.prepare("SELECT COALESCE(SUM(price_zar),0) AS total FROM history WHERE reseller_id=? AND strftime('%Y-%m', created_at)=strftime('%Y-%m','now')").get(r.id);
  const totalSales = db.prepare("SELECT COALESCE(SUM(price_zar),0) AS total, COUNT(*) AS cnt FROM history WHERE reseller_id=?").get(r.id);
  const clientsCount = db.prepare("SELECT COUNT(*) AS c FROM clients WHERE reseller_id=?").get(r.id).c;
  const dataUsed = db.prepare("SELECT COALESCE(SUM(data_used_gb),0) AS total FROM clients WHERE reseller_id=?").get(r.id).total;
  const waiting = db.prepare("SELECT COUNT(*) AS c FROM requests WHERE reseller_code=? AND status='waiting'").get(r.username).c;
  res.json({
    today_sold: todaySales.total,
    today_count: todaySales.cnt,
    month_generated: monthSales.total,
    total_sold: totalSales.total,
    total_count: totalSales.cnt,
    people_plugged: clientsCount,
    total_data_used: dataUsed,
    waiting_requests: waiting,
    commission_percent: r.commission_percent,
    commission_month: monthSales.total * (r.commission_percent / 100),
    daily_target: r.daily_target,
    monthly_target: r.monthly_target,
    rate_zar: r.rate_zar,
    status: r.status
  });
});

app.get('/api/reseller/clients', resellerAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM clients WHERE reseller_id=? ORDER BY id DESC").all(req.reseller.id));
});

app.post('/api/reseller/activate', resellerAuth, (req, res) => {
  const { device_id, plug_id, nickname, subscription_url } = req.body;
  if (!device_id || !plug_id) return res.status(400).json({ error: 'device_id and plug_id required' });
  const plug = db.prepare("SELECT * FROM plugs WHERE id=? AND active=1").get(plug_id);
  if (!plug) return res.status(404).json({ error: 'Plug not found or disabled' });
  const expires = new Date();
  expires.setDate(expires.getDate() + plug.days);
  const expiresStr = expires.toISOString();

  db.prepare(`
    INSERT INTO clients (device_id, nickname, reseller_id, plug_id, plan_name, days_left, data_limit_gb, data_used_gb, subscription_url, expires_at, status)
    VALUES (?,?,?,?,?,?,?,?,?,?, 'active')
    ON CONFLICT(device_id) DO UPDATE SET
      nickname=excluded.nickname,
      reseller_id=excluded.reseller_id,
      plug_id=excluded.plug_id,
      plan_name=excluded.plan_name,
      days_left=excluded.days_left,
      data_limit_gb=excluded.data_limit_gb,
      subscription_url=excluded.subscription_url,
      expires_at=excluded.expires_at,
      status='active'
  `).run(device_id, nickname || '', req.reseller.id, plug.id, plug.name, plug.days, plug.data_limit_gb, 0, subscription_url || '', expiresStr);

  const commission = plug.price_zar * (req.reseller.commission_percent / 100);
  db.prepare("INSERT INTO history (reseller_id, device_id, plug_name, price_zar, commission_zar, action) VALUES (?,?,?,?,?,'activate')")
    .run(req.reseller.id, device_id, plug.name, plug.price_zar, commission);

  db.prepare("UPDATE requests SET status='approved' WHERE device_id=? AND reseller_code=?").run(device_id, req.reseller.username);
  res.json({ ok: true });
});

app.put('/api/reseller/clients/:id', resellerAuth, (req, res) => {
  const c = db.prepare("SELECT * FROM clients WHERE id=? AND reseller_id=?").get(req.params.id, req.reseller.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const { status, days_left, data_limit_gb } = req.body;
  db.prepare("UPDATE clients SET status=?, days_left=?, data_limit_gb=? WHERE id=?")
    .run(status ?? c.status, days_left ?? c.days_left, data_limit_gb ?? c.data_limit_gb, c.id);
  res.json({ ok: true });
});

app.delete('/api/reseller/clients/:id', resellerAuth, (req, res) => {
  const c = db.prepare("SELECT * FROM clients WHERE id=? AND reseller_id=?").get(req.params.id, req.reseller.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  db.prepare("DELETE FROM clients WHERE id=?").run(c.id);
  res.json({ ok: true });
});

app.get('/api/reseller/history', resellerAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM history WHERE reseller_id=? ORDER BY id DESC LIMIT 100").all(req.reseller.id));
});

app.get('/api/reseller/requests', resellerAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM requests WHERE reseller_code=? ORDER BY id DESC LIMIT 100").all(req.reseller.username));
});

app.post('/api/client/request', (req, res) => {
  const { device_id, reseller_code } = req.body;
  if (!device_id) return res.status(400).json({ error: 'device_id required' });
  db.prepare("INSERT INTO requests (device_id, reseller_code) VALUES (?,?)").run(device_id, reseller_code || '');
  res.json({ ok: true });
});

app.get('/api/client/profile', (req, res) => {
  const device_id = req.query.device_id;
  if (!device_id) return res.status(400).json({ error: 'device_id required' });
  const c = db.prepare("SELECT * FROM clients WHERE device_id=?").get(device_id);
  if (!c || c.status !== 'active') return res.json({ status: 'unlinked' });
  const exp = new Date(c.expires_at);
  const diffDays = Math.ceil((exp - new Date()) / (1000 * 60 * 60 * 24));
  db.prepare("UPDATE clients SET last_seen=CURRENT_TIMESTAMP, days_left=? WHERE id=?").run(diffDays > 0 ? diffDays : 0, c.id);
  res.json({
    status: 'active',
    subscription_url: c.subscription_url,
    server_name: 'FS VPN Node',
    plan_name: c.plan_name,
    valid_until: exp.toISOString().slice(0, 10),
    days_left: `${diffDays > 0 ? diffDays : 0} days left`,
    data_limit_gb: c.data_limit_gb,
    data_used_gb: c.data_used_gb
  });
});

app.get('/api/client/announcements', (req, res) => {
  res.json(db.prepare("SELECT title, body, date FROM announcements ORDER BY id DESC LIMIT 20").all());
});

app.post('/api/client/heartbeat', (req, res) => {
  const { device_id, down_mb, up_mb } = req.body;
  if (device_id) {
    const c = db.prepare("SELECT * FROM clients WHERE device_id=?").get(device_id);
    if (c) {
      const usedGB = ((down_mb || 0) + (up_mb || 0)) / 1024;
      db.prepare("UPDATE clients SET data_used_gb = data_used_gb + ?, last_seen=CURRENT_TIMESTAMP WHERE id=?").run(usedGB, c.id);
    }
  }
  res.json({ ok: true });
});

app.post('/api/client/message', (req, res) => {
  const { device_id, text } = req.body;
  if (!device_id || !text) return res.status(400).json({ error: 'device_id and text required' });
  db.prepare("INSERT INTO messages (device_id, sender, text) VALUES (?, 'client', ?)").run(device_id, text);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`FS VPN Panel API running on port ${PORT}`));