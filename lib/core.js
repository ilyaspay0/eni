'use strict';
/* e-ENSMR : coeur du serveur (comptes, synchronisation, appel QR). Fonctionne en local et sur Vercel. */
const crypto = require('crypto');
const { createClient } = require('@libsql/client');

const SECRET = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? null : 'dev-secret-a-changer');
const TTL = 12 * 3600; // durée d'une session : 12 h
let client, ready;
const db = () => client || (client = createClient({ url: process.env.TURSO_DATABASE_URL || 'file:./data/ensmr.db', authToken: process.env.TURSO_AUTH_TOKEN || undefined }));
const SCHEMA = [
      'CREATE TABLE IF NOT EXISTS users (login TEXT PRIMARY KEY, name TEXT, role TEXT NOT NULL, dep TEXT, ref TEXT, hash TEXT NOT NULL, salt TEXT NOT NULL, must INTEGER DEFAULT 0, fails INTEGER DEFAULT 0, locked INTEGER DEFAULT 0, created INTEGER)',
      'CREATE TABLE IF NOT EXISTS items (c TEXT NOT NULL, k TEXT NOT NULL, v TEXT, o INTEGER DEFAULT 0, ts INTEGER NOT NULL, del INTEGER DEFAULT 0, PRIMARY KEY (c, k))',
      'CREATE INDEX IF NOT EXISTS items_ts ON items (ts)',
      'CREATE TABLE IF NOT EXISTS kv (c TEXT NOT NULL, id TEXT NOT NULL, data TEXT, ts INTEGER, PRIMARY KEY (c, id))',
      'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER)',
      "INSERT OR IGNORE INTO meta (k, v) VALUES ('ts', 0)"
    ];
function init() {
  return ready || (ready = (async () => {
    const c = db(); let first = null;
    for (const q of SCHEMA) { try { await c.execute(q); } catch (e) { first = first || e; } } // une instruction après l'autre (sans transaction)
    if (first) { try { await c.execute('SELECT 1 FROM users LIMIT 1'); await c.execute('SELECT 1 FROM items LIMIT 1'); await c.execute('SELECT 1 FROM kv LIMIT 1'); await c.execute('SELECT 1 FROM meta LIMIT 1'); } catch (e) { ready = null; throw first; } } // tables déjà présentes : on continue
  })().catch(e => { ready = null; throw e; }));
}

/* ---------- mots de passe et sessions ---------- */
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const newSalt = () => crypto.randomBytes(16).toString('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const b64 = s => Buffer.from(s).toString('base64url');
const sign = o => { const p = b64(JSON.stringify(o)); return p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); };
function verify(t) { try { const [p, s] = String(t).split('.'); if (!p || !s || !eq(s, crypto.createHmac('sha256', SECRET).update(p).digest('base64url'))) return null; const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.e > Date.now() / 1000 ? o : null; } catch (e) { return null; } }
const genPw = () => { const A = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; const b = crypto.randomBytes(9); for (const x of b) s += A[x % A.length]; return s; };
const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(x => x.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
const safeUser = u => ({ login: u.login, name: u.name, role: u.role, dep: u.dep, ref: u.ref, must: !!u.must });

/* ---------- droits ---------- */
const WRITE = { rec: ['prof', 'adm'], dem: ['etu', 'prof', 'adm'], aff: ['chef', 'adm'], jr: ['prof','adm'], ev: ['prof','adm'], cls: ['adm'], stu: ['adm'], edt: ['chef', 'adm'], prof: ['chef', 'adm'], salles: ['chef', 'adm'], dispo: ['prof', 'chef'], cat: ['adm', 'chef'], cal: ['adm'] };
const J = s => { try { return s == null ? null : JSON.parse(s); } catch (e) { return null; } };

async function lookups(c) {
  const r = await c.execute("SELECT c, k, v FROM items WHERE del=0 AND c IN ('aff','prof')");
  const aff = {}, prof = {}; r.rows.forEach(x => { (x.c === 'aff' ? aff : prof)[x.k] = J(x.v); }); return { aff, prof };
}
/* retourne '' si autorisé, sinon la raison du refus */
function allowed(user, op, old, L, seed) {
  const { c, k, v } = op, del = v == null;
  if (!WRITE[c]) return 'collection inconnue';
  if (!WRITE[c].includes(user.role)) return 'droit insuffisant';
  const depOfProf = id => (L.prof[id] || {}).dep;
  if (user.role === 'etu') { if (c !== 'dem') return 'droit insuffisant'; if (old || del) return 'demande non modifiable'; return v.sid === user.ref && v.statut === 'attente' ? '' : 'demande invalide'; }
  if (user.role === 'adm' && (op.c === 'rec' || op.c === 'dem') && !seed) return 'l’appel et les justificatifs sont réservés aux enseignants';
  if (user.role === 'adm') return ''; // la direction peut charger/corriger toutes les données (ex. données de démonstration)
  if (c === 'ev') { const a = L.aff[k]; return a && a.p === user.ref ? '' : 'élément non affecté à cet enseignant'; }
  if (c === 'jr') { const aid = del ? (old || {}).aff : v.aff, a = L.aff[aid]; return a && a.p === user.ref ? '' : 'élément non affecté à cet enseignant'; }
  if (c === 'dispo' && user.role === 'prof') return k === user.ref ? '' : 'disponibilités d’un autre enseignant';
  if (user.role === 'chef') {
    if (c === 'dispo') return depOfProf(k) === user.dep ? '' : 'autre département';
    if (c === 'aff') { const p = del ? (old || {}).p : v.p; return depOfProf(p) === user.dep ? '' : 'autre département'; }
    if (c === 'edt') { const p = del ? (old || {}).p : v.p; return depOfProf(p) === user.dep ? '' : 'autre département'; }
    if (c === 'prof' || c === 'salles' || c === 'cat') { const dep = del ? (old || {}).dep : v.dep; return dep === user.dep ? '' : 'autre département'; }
  }
  return '';
}
/* filtre de lecture : l'étudiant ne reçoit que ses propres données */
function view(user, X, c, k, v, o) {
  if (user.role !== 'etu') return v;
  if (v == null) return v;
  const g = X.grp;
  switch (c) {
    case 'stu': return k === user.ref ? v : undefined;
    case 'rec': return k.split('|')[2] === g ? { locked: v.locked, st: v.st && v.st[user.ref] ? { [user.ref]: v.st[user.ref] } : {} } : undefined;
    case 'aff': return v.g === g ? v : undefined;
    case 'ev': { const a = X.aff[k]; if (!a || a.g !== g || !v.pub) return undefined; const notes = {}; Object.keys(v.notes || {}).forEach(cc => { notes[cc] = v.notes[cc] && v.notes[cc][user.ref] != null ? { [user.ref]: v.notes[cc][user.ref] } : {}; }); return { ...v, notes, rt: v.rt && v.rt[user.ref] != null ? { [user.ref]: v.rt[user.ref] } : undefined, xs: v.xs && v.xs[user.ref] ? { [user.ref]: v.xs[user.ref] } : undefined }; }
    case 'dem': return v.sid === user.ref ? v : undefined;
    case 'edt': return v.g === g ? v : undefined;
    case 'cls': case 'prof': case 'salles': case 'cal': return v;
    default: return undefined; // jr, dispo, cat : jamais visibles par un étudiant
  }
}
async function viewCtx(c, user) {
  if (user.role !== 'etu') return {};
  const s = await c.execute({ sql: "SELECT v FROM items WHERE c='stu' AND k=? AND del=0", args: [user.ref] });
  const aff = {}; (await c.execute("SELECT k, v FROM items WHERE c='aff' AND del=0")).rows.forEach(x => { aff[x.k] = J(x.v); });
  return { grp: s.rows[0] ? (J(s.rows[0].v) || {}).grp : null, aff };
}

/* ---------- utilitaires HTTP ---------- */
function send(res, status, body, headers = {}) { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v)); res.end(JSON.stringify(body)); }
async function readBody(req) {
  if (req.body !== undefined && req.body !== null) { if (typeof req.body === 'string') return J(req.body) || {}; if (Buffer.isBuffer(req.body)) return J(req.body.toString()) || {}; return req.body; }
  const chunks = []; let n = 0; for await (const ch of req) { n += ch.length; if (n > 4e6) throw new Error('trop volumineux'); chunks.push(ch); }
  return J(Buffer.concat(chunks).toString()) || {};
}
const isHttps = req => (req.headers['x-forwarded-proto'] || '').includes('https') || !!(req.socket && req.socket.encrypted);
const cookieHdr = (req, val, maxAge) => `ens=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

async function auth(req) {
  const t = verify(cookies(req).ens); if (!t) return null;
  const r = await db().execute({ sql: 'SELECT * FROM users WHERE login=?', args: [t.l] }); const u = r.rows[0];
  return u && eq(u.hash.slice(0, 12), t.h) ? u : null;
}

/* ---------- routes ---------- */
async function handle(req, res) {
  try {
    if (!SECRET) return send(res, 500, { error: 'SESSION_SECRET manquant : définissez cette variable d’environnement.' });
    await init();
    const url = new URL(req.url, 'http://x'), path = url.pathname.replace(/\/+$/, ''), q = url.searchParams, m = req.method, c = db();
    const needSetup = async () => !!process.env.SETUP_KEY && Number((await c.execute('SELECT COUNT(*) AS n FROM users')).rows[0].n) === 0;
    if (path === '/api/ping') return send(res, 200, { ok: true, path, method: m, secret: !!SECRET, setupKey: !!process.env.SETUP_KEY });
    /* pointage QR sans connexion : l'étudiant choisit son nom ; le serveur vérifie la séance et le code (changeant) du QR */
    if (path === '/api/pt/session' && m === 'GET') {
      const id = String(q.get('id') || ''); if (!/^[a-z0-9]{3,40}$/.test(id)) return send(res, 200, { ok: true, session: null });
      const S = J(((await c.execute({ sql: "SELECT data FROM kv WHERE c='qrs' AND id=?", args: [id] })).rows[0] || {}).data);
      return send(res, 200, { ok: true, session: S && S.active ? { active: true, grp: S.grp, mod: S.mod, date: S.date, stu: (S.stu || []).map(x => ({ id: x.id, n: x.n })) } : null });
    }
    if (path === '/api/pt/mark' && m === 'POST') {
      const b = await readBody(req), sid = String(b.sid || ''), stu = String(b.stu || '').slice(0, 40), tok = String(b.tok || '').slice(0, 40), dev = String(b.dev || '').slice(0, 60), no = reason => send(res, 200, { ok: false, reason });
      if (!/^[a-z0-9]{3,40}$/.test(sid)) return no('Cet appel est terminé ou introuvable.');
      const S = J(((await c.execute({ sql: "SELECT data FROM kv WHERE c='qrs' AND id=?", args: [sid] })).rows[0] || {}).data);
      if (!S || !S.active) return no('Cet appel est terminé ou introuvable.');
      if (!(S.stu || []).some(x => x.id === stu)) return no('Nom non autorisé pour cette classe.');
      if (!tok || (tok !== S.tok && tok !== S.prev)) return no('QR code expiré. Scannez le nouveau QR affiché par l’enseignant.');
      if (Number((await c.execute({ sql: "SELECT COUNT(*) AS n FROM kv WHERE c='qrp' AND id LIKE ?", args: [sid + '\_%'] })).rows[0].n) > 1500) return no('Trop de tentatives pour cette séance.');
      const pid = sid + '_' + stu + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      await c.execute({ sql: 'INSERT INTO kv (c,id,data,ts) VALUES (?,?,?,?)', args: ['qrp', pid, JSON.stringify({ sid, stu, tok, dev, t: Date.now() }), Date.now()] });
      return send(res, 200, { ok: true, pid });
    }
    if (path === '/api/pt/verdict' && m === 'GET') {
      const pid = String(q.get('pid') || ''); if (pid.length > 160) return send(res, 200, { ok: true, verdict: null });
      return send(res, 200, { ok: true, verdict: J(((await c.execute({ sql: "SELECT data FROM kv WHERE c='qrv' AND id=?", args: [pid] })).rows[0] || {}).data) });
    }
    if (path === '/api/me' && m === 'GET') { const u = await auth(req); return send(res, 200, { server: true, user: u ? safeUser(u) : null, setup: u ? false : await needSetup() }); }
    if (path === '/api/setup' && m === 'POST') { /* première installation : uniquement si la clé SETUP_KEY existe et qu'aucun compte n'existe encore */
      if (!(await needSetup())) return send(res, 404, { error: 'Introuvable.' });
      const b = await readBody(req), login = String(b.login || '').trim().toUpperCase(), pw = String(b.password || '');
      if (!eq(b.key || '', process.env.SETUP_KEY)) return send(res, 403, { error: 'Clé d’installation incorrecte.' });
      if (!/^[A-Z0-9._-]{3,30}$/.test(login)) return send(res, 400, { error: 'Identifiant invalide (3 à 30 caractères : lettres, chiffres, - _ .).' });
      if (pw.length < 8) return send(res, 400, { error: 'Mot de passe : 8 caractères minimum.' });
      const salt = newSalt(); await c.execute({ sql: 'INSERT INTO users (login,name,role,dep,ref,hash,salt,must,created) VALUES (?,?,?,?,?,?,?,0,?)', args: [login, String(b.name || 'Direction pédagogique').slice(0, 80), 'adm', null, login, hashPw(pw, salt), salt, Date.now()] });
      return send(res, 200, { ok: true });
    }
    if (path === '/api/login' && m === 'POST') {
      const b = await readBody(req), login = String(b.login || '').trim().toUpperCase(), r = await c.execute({ sql: 'SELECT * FROM users WHERE login=?', args: [login] }), u = r.rows[0], now = Date.now();
      if (u && u.locked > now) return send(res, 429, { error: 'Compte bloqué temporairement après plusieurs essais. Réessayez dans quelques minutes.' });
      if (!u || !eq(hashPw(b.password || '', u.salt), u.hash)) { if (u) { const f = (u.fails || 0) + 1; await c.execute({ sql: 'UPDATE users SET fails=?, locked=? WHERE login=?', args: [f >= 8 ? 0 : f, f >= 8 ? now + 10 * 60e3 : 0, login] }); } return send(res, 401, { error: 'Identifiant ou mot de passe incorrect.' }); }
      await c.execute({ sql: 'UPDATE users SET fails=0, locked=0 WHERE login=?', args: [login] });
      return send(res, 200, { user: safeUser(u) }, { 'Set-Cookie': cookieHdr(req, sign({ l: login, h: u.hash.slice(0, 12), e: Math.floor(now / 1000) + TTL }), TTL) });
    }
    if (path === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr(req, '', 0) });
    const user = await auth(req); if (!user) return send(res, 401, { error: 'Session expirée. Reconnectez-vous.' });
    const U = safeUser(user);

    if (path === '/api/password' && m === 'POST') {
      const b = await readBody(req); if (!eq(hashPw(b.old || '', user.salt), user.hash)) return send(res, 400, { error: 'Mot de passe actuel incorrect.' });
      const n = String(b.new || ''); if (n.length < 8) return send(res, 400, { error: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' });
      const salt = newSalt(), hash = hashPw(n, salt); await c.execute({ sql: 'UPDATE users SET hash=?, salt=?, must=0 WHERE login=?', args: [hash, salt, user.login] });
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr(req, sign({ l: user.login, h: hash.slice(0, 12), e: Math.floor(Date.now() / 1000) + TTL }), TTL) });
    }

    /* synchronisation des données */
    if (path === '/api/state' && m === 'GET') {
      const X = await viewCtx(c, U), r = await c.execute('SELECT c, k, v, o FROM items WHERE del=0 ORDER BY o, k'), items = [];
      r.rows.forEach(x => { const v = view(U, X, x.c, x.k, J(x.v), x.o); if (v !== undefined) items.push({ c: x.c, k: x.k, v, o: x.o }); });
      const ts = Number((await c.execute("SELECT v FROM meta WHERE k='ts'")).rows[0].v); return send(res, 200, { ts, items });
    }
    if (path === '/api/pull' && m === 'GET') {
      const since = +q.get('since') || 0, ts = Number((await c.execute("SELECT v FROM meta WHERE k='ts'")).rows[0].v);
      if (ts === since) return send(res, 200, { ts, ops: [] });
      const X = await viewCtx(c, U), r = await c.execute({ sql: 'SELECT c, k, v, o, del, ts FROM items WHERE ts>? ORDER BY ts LIMIT 2000', args: [since] }), ops = [];
      r.rows.forEach(x => { if (x.del) return ops.push({ c: x.c, k: x.k, v: null }); const v = view(U, X, x.c, x.k, J(x.v), x.o); if (v !== undefined) ops.push({ c: x.c, k: x.k, v, o: x.o }); });
      const more = r.rows.length >= 2000; return send(res, 200, { ts: more ? Number(r.rows[r.rows.length - 1].ts) : ts, more, ops });
    }
    if (path === '/api/push' && m === 'POST') {
      const b = await readBody(req), ops = Array.isArray(b.ops) ? b.ops.slice(0, 3000) : [], rejected = [];
      if (!ops.length) return send(res, 200, { rejected });
      const L = await lookups(c), olds = {};
      const keys = ops.filter(o => o && WRITE[o.c] && typeof o.k === 'string');
      for (let i = 0; i < keys.length; i += 200) { const part = keys.slice(i, i + 200), r = await c.execute({ sql: 'SELECT c, k, v, del FROM items WHERE ' + part.map(() => '(c=? AND k=?)').join(' OR '), args: part.flatMap(o => [o.c, o.k]) }); r.rows.forEach(x => { olds[x.c + '\u0001' + x.k] = x.del ? null : J(x.v); }); }
      const ok = [];
      ops.forEach(op => { if (!op || typeof op.k !== 'string') return; const old = olds[op.c + '\u0001' + op.k] || null, why = allowed(U, op, old, L, b.seed === true); if (why) rejected.push({ c: op.c, k: op.k, why }); else ok.push(op); });
      if (ok.length) {
        const end = Number((await c.execute({ sql: "UPDATE meta SET v=v+? WHERE k='ts' RETURNING v", args: [ok.length] })).rows[0].v), start = end - ok.length + 1;
        await c.batch(ok.map((op, i) => op.v == null ? { sql: 'INSERT INTO items (c,k,v,o,ts,del) VALUES (?,?,NULL,0,?,1) ON CONFLICT(c,k) DO UPDATE SET v=NULL, ts=excluded.ts, del=1', args: [op.c, op.k, start + i] } : { sql: 'INSERT INTO items (c,k,v,o,ts,del) VALUES (?,?,?,?,?,0) ON CONFLICT(c,k) DO UPDATE SET v=excluded.v, o=excluded.o, ts=excluded.ts, del=0', args: [op.c, op.k, JSON.stringify(op.v), op.o | 0, start + i] }), 'write');
      }
      return send(res, 200, { rejected });
    }

    /* appel par QR code (documents éphémères) */
    if (path === '/api/kv' && m === 'GET') { const r = await c.execute({ sql: 'SELECT data FROM kv WHERE c=? AND id=?', args: [q.get('c'), q.get('id')] }); return send(res, 200, { exists: !!r.rows[0], data: r.rows[0] ? J(r.rows[0].data) : null }); }
    if (path === '/api/kvlist' && m === 'GET') {
      const r = await c.execute({ sql: 'SELECT id, data, ts FROM kv WHERE c=? AND ts>=? ORDER BY ts LIMIT 500', args: [q.get('c'), +q.get('since') || 0] }), f = q.get('f'), val = q.get('v');
      return send(res, 200, { docs: r.rows.map(x => ({ id: x.id, data: J(x.data), ts: x.ts })).filter(d => !f || (d.data && d.data[f] === val)) });
    }
    if (path === '/api/kv' && m === 'POST') {
      const b = await readBody(req), col = b.c, id = String(b.id || ''), d = b.data || {}, rule = { qrs: ['prof'], qrp: ['etu'], qrv: ['prof'] }[col];
      if (!rule || !rule.includes(user.role) || !id || id.length > 120) return send(res, 403, { error: 'Interdit.' });
      const old = J(((await c.execute({ sql: 'SELECT data FROM kv WHERE c=? AND id=?', args: [col, id] })).rows[0] || {}).data);
      if (col === 'qrp' && (d.stu !== user.ref || old)) return send(res, 403, { error: 'Interdit.' });
      if (col === 'qrs' && old && old.owner !== user.login) return send(res, 403, { error: 'Interdit.' });
      const data = col === 'qrs' ? { ...(b.merge && old ? old : {}), ...d, owner: user.login } : b.merge && old ? { ...old, ...d } : d, now = Date.now();
      await c.execute({ sql: 'INSERT INTO kv (c,id,data,ts) VALUES (?,?,?,?) ON CONFLICT(c,id) DO UPDATE SET data=excluded.data, ts=excluded.ts', args: [col, id, JSON.stringify(data), now] });
      if (Math.random() < .05) await c.execute({ sql: 'DELETE FROM kv WHERE ts<?', args: [now - 2 * 864e5] });
      return send(res, 200, { ok: true });
    }

    /* gestion des comptes (direction pédagogique) */
    if (path.startsWith('/api/users')) {
      if (user.role !== 'adm') return send(res, 403, { error: 'Réservé à la direction pédagogique.' });
      if (path === '/api/users' && m === 'GET') { const r = await c.execute('SELECT login, name, role, dep, ref, must FROM users ORDER BY role, login'); return send(res, 200, { users: r.rows.map(x => ({ ...x })) }); }
      const b = await readBody(req);
      if (path === '/api/users/import' && m === 'POST') {
        const rows = Array.isArray(b.rows) ? b.rows.slice(0, 5000) : [], out = [], errs = [], now = Date.now();
        for (const r of rows) {
          const login = String(r.login || '').trim().toUpperCase(), role = String(r.role || '').trim().toLowerCase();
          if (!login || !['prof', 'chef', 'adm', 'etu'].includes(role)) { errs.push((login || '?') + ' : rôle ou identifiant invalide'); continue; }
          if ((await c.execute({ sql: 'SELECT 1 FROM users WHERE login=?', args: [login] })).rows.length) { errs.push(login + ' : existe déjà'); continue; }
          const pw = String(r.password || '') || genPw(), salt = newSalt(); await c.execute({ sql: 'INSERT INTO users (login,name,role,dep,ref,hash,salt,must,created) VALUES (?,?,?,?,?,?,?,?,?)', args: [login, r.name || login, role, r.dep || null, r.ref || login, hashPw(pw, salt), salt, b.keepPw && r.password ? 0 : 1, now] });
          out.push({ login, name: r.name || login, role, password: pw });
        }
        return send(res, 200, { created: out, errors: errs });
      }
      if (path === '/api/users/wipe' && m === 'POST') { /* remise à zéro : supprime toutes les données et tous les comptes sauf celui de la direction connectée */
        if (b.confirm !== 'REINITIALISER') return send(res, 400, { error: 'Confirmation manquante.' });
        await c.execute('DELETE FROM items'); await c.execute('DELETE FROM kv'); await c.execute({ sql: 'DELETE FROM users WHERE login<>?', args: [user.login] }); return send(res, 200, { ok: true });
      }
      if (path === '/api/users/reset' && m === 'POST') {
        const login = String(b.login || '').toUpperCase(); if (!(await c.execute({ sql: 'SELECT 1 FROM users WHERE login=?', args: [login] })).rows.length) return send(res, 404, { error: 'Compte introuvable.' });
        const pw = genPw(), salt = newSalt(); await c.execute({ sql: 'UPDATE users SET hash=?, salt=?, must=1, fails=0, locked=0 WHERE login=?', args: [hashPw(pw, salt), salt, login] }); return send(res, 200, { login, password: pw });
      }
      if (path === '/api/users/delete' && m === 'POST') { const login = String(b.login || '').toUpperCase(); if (login === user.login) return send(res, 400, { error: 'Vous ne pouvez pas supprimer votre propre compte.' }); await c.execute({ sql: 'DELETE FROM users WHERE login=?', args: [login] }); return send(res, 200, { ok: true }); }
    }
    return send(res, 404, { error: 'Introuvable.' });
  } catch (e) { console.error(e); return send(res, 500, { error: 'Erreur serveur.' }); }
}
module.exports = { handle, init, db, hashPw, newSalt, genPw, SCHEMA };
