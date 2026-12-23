// SkyBlock co-op backend: shared island data/inventory, per-account Dinar wallets.
// The server owns the shared island: blocks, chests, per-member inventory, island bank, settings and market.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const AUTH = require('./auth');
const SOCIAL = require('./social');
const ISLANDS = require('./islands');

const MAX_RAW = 12 * 1024 * 1024;
const MAX_GZ = 2 * 1024 * 1024;
const MAX_B64 = Math.ceil(MAX_GZ / 3) * 4 + 8;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DIR = path.join(DATA_DIR, 'skycoop');
const keyOf = n => String(n || '').trim().toLowerCase();
const safeName = n => String(n || '').trim().slice(0, 24);
let pool = null;
let ready = Promise.resolve();
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const u = process.env.DATABASE_URL;
  pool = new Pool({ connectionString: u, ssl: /localhost|127\.0\.0\.1/.test(u) ? false : { rejectUnauthorized: false }, max: 2 });
  ready = pool.query('CREATE TABLE IF NOT EXISTS skycoop_islands (owner TEXT PRIMARY KEY, data BYTEA NOT NULL, updated BIGINT NOT NULL DEFAULT 0)')
    .then(() => pool.query('CREATE TABLE IF NOT EXISTS skycoop_members (owner TEXT NOT NULL, member TEXT NOT NULL, role TEXT NOT NULL DEFAULT \'member\', PRIMARY KEY(owner,member))'))
    .then(() => pool.query('CREATE TABLE IF NOT EXISTS skycoop_invites (owner TEXT NOT NULL, target TEXT NOT NULL, created BIGINT NOT NULL, PRIMARY KEY(owner,target))'))
    .catch(e => console.error('skycoop schema error:', e.message));
}
const file = owner => path.join(DIR, crypto.createHash('sha1').update(owner).digest('hex') + '.json');
async function read(owner) {
  await ready;
  if (pool) { const r = await pool.query('SELECT data FROM skycoop_islands WHERE owner=$1', [owner]); return r.rows[0] ? Buffer.from(r.rows[0].data).toString('utf8') : ''; }
  try { return fs.readFileSync(file(owner), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}
async function write(owner, data) {
  await ready;
  if (pool) { await pool.query('INSERT INTO skycoop_islands(owner,data,updated) VALUES($1,$2,$3) ON CONFLICT(owner) DO UPDATE SET data=$2,updated=$3', [owner, Buffer.from(data), Date.now()]); return; }
  fs.mkdirSync(DIR, { recursive: true }); const f = file(owner); fs.writeFileSync(f + '.tmp', data); fs.renameSync(f + '.tmp', f);
}
async function ownerFor(name) {
  await ready;
  if (pool) {
    const r = await pool.query('SELECT owner FROM skycoop_members WHERE member=$1 AND owner<>member LIMIT 1', [name]);
    return r.rows[0] ? r.rows[0].owner : name;
  }
  try { for (const f of fs.readdirSync(DIR)) if (f.endsWith('.members.json')) { const j=JSON.parse(fs.readFileSync(path.join(DIR,f),'utf8')); if (Array.isArray(j.members) && j.members.includes(name)) return j.owner; } } catch (_) {}
  return name;
}
async function members(owner) {
  await ready;
  if (pool) { const r = await pool.query('SELECT member,role FROM skycoop_members WHERE owner=$1 ORDER BY member', [owner]); return r.rows.map(x=>({name:x.member,role:x.role})); }
  try { const j=JSON.parse(fs.readFileSync(file(owner)+'.members.json','utf8')); return j.members.map(n=>({name:n,role:n===owner?'owner':'member'})); } catch (_) { return [{name:owner,role:'owner'}]; }
}
async function saveMembers(owner, list) {
  await ready; const unique=[...new Set([owner,...list])];
  if (pool) { const c=await pool.connect(); try { await c.query('BEGIN'); await c.query('DELETE FROM skycoop_members WHERE owner=$1',[owner]); for (const m of unique) await c.query('INSERT INTO skycoop_members(owner,member,role) VALUES($1,$2,$3)',[owner,m,m===owner?'owner':'member']); await c.query('COMMIT'); } catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();} return; }
  fs.mkdirSync(DIR,{recursive:true}); const f=file(owner)+'.members.json'; fs.writeFileSync(f+'.tmp',JSON.stringify({owner,members:unique})); fs.renameSync(f+'.tmp',f);
}
async function inviteAdd(owner,target) {
  await ready;
  if (pool) await pool.query('INSERT INTO skycoop_invites(owner,target,created) VALUES($1,$2,$3) ON CONFLICT(owner,target) DO UPDATE SET created=$3',[owner,target,Date.now()]);
  else { fs.mkdirSync(DIR,{recursive:true}); const f=path.join(DIR,'invites.json'); let j={}; try{j=JSON.parse(fs.readFileSync(f,'utf8'));}catch(_){} j[target]={owner,created:Date.now()}; fs.writeFileSync(f+'.tmp',JSON.stringify(j)); fs.renameSync(f+'.tmp',f); }
}
async function inviteGet(target) {
  await ready;
  if (pool) { const r=await pool.query('SELECT owner FROM skycoop_invites WHERE target=$1',[target]); return r.rows[0]?.owner || ''; }
  try { return JSON.parse(fs.readFileSync(path.join(DIR,'invites.json'),'utf8'))[target]?.owner || ''; } catch(_){return '';}
}
async function inviteDel(target) {
  await ready;
  if (pool) await pool.query('DELETE FROM skycoop_invites WHERE target=$1',[target]);
  else { const f=path.join(DIR,'invites.json'); try{const j=JSON.parse(fs.readFileSync(f,'utf8')); delete j[target]; fs.writeFileSync(f+'.tmp',JSON.stringify(j)); fs.renameSync(f+'.tmp',f);}catch(_){} }
}

// ---------------------------------------------------------------- shared island state
const MAX_MEMBERS = 8, RADIUS = 50, BUILD_TOP = 114, LEVEL_REWARD = 100;
const AIR = 0, COBBLE = 9, COAL_ORE = 17, CHEST = 49, DOOR_0 = 74, DOOR_15 = 89, IRON_ORE = 141, DIAMOND_ORE = 143;
const GEN = { x: 2, y: 65, z: 0 };
// [item id, buy price, sell price] (0 = not available). Buy price must stay above the block's island points and above its sell price.
const MARKET = [
  [2, 4, 0], [1, 8, 0], [4, 5, 0], [37, 5, 0], [9, 4, 1], [3, 8, 0], [5, 12, 3], [105, 25, 0],
  [98, 6, 0], [101, 10, 2], [102, 10, 2], [99, 0, 3], [100, 15, 0], [104, 5, 0], [11, 15, 3], [106, 12, 0],
  [41, 10, 0], [39, 15, 0], [40, 10, 0], [38, 8, 0], [44, 12, 0], [26, 4, 0], [42, 40, 0], [60, 40, 0], [50, 80, 0],
  [17, 30, 5], [141, 90, 15], [143, 400, 60],
];
const DEFAULTS = { build: true, break: true, chest: true, market: true, open: true, time: 'cycle' };
const cache = new Map();          // owner -> Promise<state|null>
const rooms = new Map();          // owner -> { peers: Map<ws, {name, c}>, locks: Map<cellKey, ws>, sim: ws, genWait }
let send = () => {}, kickSocket = () => {};
function hook(sendFn, kickFn) { send = sendFn; kickSocket = kickFn; }

function load(owner) {
  if (!cache.has(owner)) {
    const p = read(owner).then(txt => {
      let j = null; try { j = JSON.parse(txt); } catch (_) {}
      return j && j.v === 2 ? j : null;
    });
    p.catch(() => cache.delete(owner));
    cache.set(owner, p);
  }
  return cache.get(owner);
}
const dirty = new Map();          // owner -> state
function touch(owner, st) { dirty.set(owner, st); }
async function flush() {
  for (const [owner, st] of [...dirty]) {
    dirty.delete(owner);
    try { await write(owner, JSON.stringify(st)); } catch (e) { dirty.set(owner, st); console.error('skycoop save:', e.message); }
  }
}
setInterval(flush, 5000).unref();
process.once('SIGTERM', () => flush().finally(() => process.exit(0)));

const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const cellOk = (x, y, z) => int(x, -RADIUS, RADIUS) && int(y, 0, BUILD_TOP) && int(z, -RADIUS, RADIUS);
const chunkKey = (x, z) => (x >> 4) + ',' + (z >> 4);
const idxOf = (x, y, z) => (x & 15) + (z & 15) * 16 + y * 256;
const getMod = (st, x, y, z) => st.blocks[chunkKey(x, z)]?.[idxOf(x, y, z)];
function setMod(st, x, y, z, id) { (st.blocks[chunkKey(x, z)] ||= {})[idxOf(x, y, z)] = id; }
function points(st) {
  const chunks = {};
  for (const [k, d] of Object.entries(st.blocks)) chunks[k] = Object.entries(d).flatMap(([i, id]) => [Number(i), id]);
  return ISLANDS.calcPoints({ chunks });
}
// Imports the owner's offline save (same format as skyblock.gd write_save) once, when the shared island is created.
function fromLocal(owner, j) {
  const st = { v: 2, blocks: {}, chests: {}, inv: {}, bank: 0, maxlv: 0, gen: 0, settings: { ...DEFAULTS } };
  for (const [k, a] of Object.entries((j && j.chunks) || {})) {
    if (!/^-?\d{1,3},-?\d{1,3}$/.test(k) || !Array.isArray(a)) continue;
    for (let i = 0; i + 1 < a.length; i += 2) if (int(a[i], 0, 32767) && int(a[i + 1], 0, 255)) (st.blocks[k] ||= {})[a[i]] = a[i + 1];
  }
  for (const [k, r] of Object.entries((j && j.chests) || {})) if (/^-?\d+,-?\d+,-?\d+$/.test(k) && slots27(r?.i) && slots27(r?.c)) st.chests[k] = { i: r.i, c: r.c, t: Number(r.t) || 0 };
  const inv = cleanInv(j && j.inv); if (inv) st.inv[owner] = inv;
  st.gen = int(j?.gen, 0, 1e9) ? j.gen : 0;
  st.maxlv = int(j?.maxlv, 0, 1e9) ? j.maxlv : 0;
  return st;
}
const slots27 = a => Array.isArray(a) && a.length === 27 && a.every(n => int(n, 0, 100000));
function cleanInv(v) {
  const ok = a => Array.isArray(a) && a.length <= 100 && a.every(n => int(n, 0, 100000));
  return v && ok(v.slots) && ok(v.equip) ? { slots: v.slots, equip: v.equip } : null;
}

// ---------------------------------------------------------------- room
function broadcast(r, obj, except) { for (const w of r.peers.keys()) if (w !== except) send(w, obj); }
async function snapshot(owner, st) {
  const pts = points(st), list = await members(owner);
  return { type: 'sky_state', owner, settings: st.settings, bank: st.bank, points: pts, members: list.map(x => x.name) };
}
async function pushState(owner) {
  const r = rooms.get(owner), st = await load(owner);
  if (!r || !st) return;
  const base = await snapshot(owner, st);
  for (const [w, p] of r.peers) send(w, { ...base, sim: w === r.sim, is_owner: p.name === owner });
}
function levelUp(r, st) {
  const lv = ISLANDS.levelOf(points(st));
  if (lv <= st.maxlv) return;
  const reward = (lv - st.maxlv) * LEVEL_REWARD;
  st.maxlv = lv; st.bank += reward;
  broadcast(r, { type: 'sky_notice', text: 'Ada səviyyəsi ' + lv + '! Ada bankına +' + reward + ' Dinar' });
}
let stateTimers = new Map();
function laterState(owner) {
  if (stateTimers.has(owner)) return;
  stateTimers.set(owner, setTimeout(() => { stateTimers.delete(owner); pushState(owner).catch(() => {}); }, 500));
}
function generator(owner, st) {
  const r = rooms.get(owner);
  if (!r || r.genWait || getMod(st, GEN.x, GEN.y, GEN.z) !== AIR) return;
  r.genWait = true;
  setTimeout(() => {
    r.genWait = false;
    if (getMod(st, GEN.x, GEN.y, GEN.z) !== AIR) return;
    const n = ++st.gen, x = Math.random();
    const id = n >= 200 && x < 0.015 ? DIAMOND_ORE : n >= 50 && x < 0.06 ? IRON_ORE : n >= 15 && x < 0.12 ? COAL_ORE : COBBLE;
    setMod(st, GEN.x, GEN.y, GEN.z, id); touch(owner, st);
    broadcast(r, { type: 'sky_blocks', a: [GEN.x, GEN.y, GEN.z, id] });
  }, 1200);
}

// Called by server.js for type "sky_join". Returns the room name, or an error string starting with "!".
async function prepareJoin(name) {
  const me = keyOf(name), owner = await ownerFor(me), st = await load(owner);
  if (!st) return '!Ada hələ yaradılmayıb. Ada sahibi əvvəlcə adasına girməlidir.';
  if (owner !== me && !st.settings.open) return '!Ada sahibi adanı qonaqlara bağlayıb.';
  return 'sc-' + owner;
}
async function join(ws, c, owner) {
  const st = await load(owner), me = keyOf(c.name);
  let r = rooms.get(owner);
  if (!r) rooms.set(owner, r = { peers: new Map(), locks: new Map(), sim: null, genWait: false });
  r.peers.set(ws, { name: me, c });
  if (!r.sim) r.sim = ws;
  c.sky = owner;
  send(ws, { type: 'sky_begin', inv: st.inv[me] || null, market: MARKET });
  let a = [];
  for (const [k, d] of Object.entries(st.blocks)) {
    const [cx, cz] = k.split(',').map(Number);
    for (const [i, id] of Object.entries(d)) {
      a.push(cx * 16 + (i & 15), i >> 8, cz * 16 + ((i >> 4) & 15), id);
      if (a.length >= 4000) { send(ws, { type: 'sky_blocks', a }); a = []; }
    }
  }
  if (a.length) send(ws, { type: 'sky_blocks', a });
  for (const [k, d] of Object.entries(st.chests)) { const [x, y, z] = k.split(',').map(Number); send(ws, { type: 'sky_chest', x, y, z, d }); }
  for (const k of r.locks.keys()) { const [x, y, z] = k.split(',').map(Number); send(ws, { type: 'sky_lock', x, y, z, on: true }); }
  await pushState(owner);
  send(ws, { type: 'sky_ready' });
  generator(owner, st);
}
function unlock(r, key) {
  if (!r.locks.delete(key)) return;
  const [x, y, z] = key.split(',').map(Number);
  broadcast(r, { type: 'sky_lock', x, y, z, on: false });
}
function left(ws, c) {
  const owner = c.sky; c.sky = null;
  const r = owner && rooms.get(owner);
  if (!r) return;
  r.peers.delete(ws);
  for (const [k, w] of [...r.locks]) if (w === ws) unlock(r, k);
  if (r.sim === ws) r.sim = r.peers.keys().next().value || null;
  if (!r.peers.size) { rooms.delete(owner); flush(); } else pushState(owner).catch(() => {});
}
function eject(owner, name, reason) {
  const r = rooms.get(owner);
  if (!r) return;
  for (const [w, p] of [...r.peers]) if (p.name === name) { send(w, { type: 'sky_kicked', reason }); kickSocket(w); }
}

// Block change from a player (relay kind "block"). Returns true if it may be forwarded to the others.
async function block(ws, c, d) {
  const owner = c.sky, r = owner && rooms.get(owner), st = r && await load(owner);
  if (!st) return false;
  const { x, y, z, id } = d;
  if (!cellOk(x, y, z) || !int(id, 0, 255)) return false;
  const me = keyOf(c.name), old = getMod(st, x, y, z), key = x + ',' + y + ',' + z;
  let ok = true;
  if (r.locks.has(key) && r.locks.get(key) !== ws) ok = false;
  else if (me !== owner && !(d.g && ws === r.sim)) {
    const door = id >= DOOR_0 && id <= DOOR_15 && old >= DOOR_0 && old <= DOOR_15;
    if (old === CHEST && id !== CHEST && !st.settings.chest) ok = false;
    else if (!door && !(id === AIR ? st.settings.break : st.settings.build)) ok = false;
  }
  if (!ok) { if (old !== undefined) send(ws, { type: 'sky_blocks', a: [x, y, z, old] }); return false; }
  setMod(st, x, y, z, id);
  if (id !== CHEST) { delete st.chests[key]; unlock(r, key); }
  touch(owner, st); levelUp(r, st); laterState(owner);
  if (x === GEN.x && y === GEN.y && z === GEN.z) generator(owner, st);
  return true;
}

async function message(ws, c, m) {
  const owner = c.sky, r = owner && rooms.get(owner), st = r && await load(owner);
  if (!st) return;
  const me = keyOf(c.name), isOwner = me === owner;
  const cell = cellOk(m.x, m.y, m.z) ? m.x + ',' + m.y + ',' + m.z : null;
  switch (m.type) {
    case 'sky_chest_open': {
      if (!cell || getMod(st, m.x, m.y, m.z) !== CHEST) return;
      const holder = r.locks.get(cell);
      const ok = (isOwner || st.settings.chest) && (!holder || holder === ws);
      if (ok) { r.locks.set(cell, ws); broadcast(r, { type: 'sky_lock', x: m.x, y: m.y, z: m.z, on: true }, ws); }
      send(ws, { type: 'sky_chest', x: m.x, y: m.y, z: m.z, d: st.chests[cell] || null, reply: true, ok, why: ok ? '' : (holder ? 'Sandığı başqa oyunçu açıb' : 'Sandıq icazən yoxdur') });
      return;
    }
    case 'sky_chest_set': {
      if (!cell || getMod(st, m.x, m.y, m.z) !== CHEST || !slots27(m.i) || !slots27(m.c)) return;
      const holds = r.locks.get(cell) === ws;
      if (!holds && (st.chests[cell] || (!isOwner && !st.settings.chest))) return;
      const rec = st.chests[cell] = { i: m.i, c: m.c, t: Number(m.t) || 0 };
      broadcast(r, { type: 'sky_chest', x: m.x, y: m.y, z: m.z, d: rec }, ws);
      if (!m.keep) unlock(r, cell);
      touch(owner, st); return;
    }
    case 'sky_inv': {
      const inv = cleanInv(m.inv);
      if (inv) { st.inv[me] = inv; touch(owner, st); }
      return;
    }
    case 'sky_set': {
      if (!isOwner) return send(ws, { type: 'sky_notice', text: 'Ayarları yalnız ada sahibi dəyişə bilər' });
      if (m.key === 'time' && ['cycle', 'day', 'night'].includes(m.val)) st.settings.time = m.val;
      else if (['build', 'break', 'chest', 'market', 'open'].includes(m.key)) st.settings[m.key] = !!m.val;
      else return;
      touch(owner, st);
      if (!st.settings.open) for (const [, p] of [...r.peers]) if (p.name !== owner) eject(owner, p.name, 'Ada qonaqlara bağlandı');
      return pushState(owner);
    }
    case 'sky_trade': {
      const item = MARKET.find(e => e[0] === m.id), buy = m.side === 'buy';
      const res = { type: 'sky_trade_res', side: buy ? 'buy' : 'sell', id: m.id, n: m.n, ok: false };
      const price = item ? item[buy ? 1 : 2] : 0;
      if (!price || !int(m.n, 1, 64)) res.error = 'Bu əşya mövcud deyil';
      else if (!isOwner && !st.settings.market) res.error = 'Ada sahibi marketi qonaqlara bağlayıb';
      else if (buy && st.bank < price * m.n) res.error = 'Ada bankında Dinar çatmır';
      else { st.bank += (buy ? -1 : 1) * price * m.n; res.ok = true; touch(owner, st); }
      res.bank = st.bank;
      send(ws, res);
      if (res.ok) laterState(owner);
      return;
    }
    case 'sky_reset': {
      if (!isOwner) return;
      st.blocks = {}; st.chests = {}; st.inv = {}; st.gen = 0; r.locks.clear(); touch(owner, st);   // bank and best level stay: no reward farming
      for (const [, p] of [...r.peers]) eject(owner, p.name, 'Ada sıfırlandı. Yenidən daxil ol.');
    }
  }
}

function bodyOf(req) { return new Promise(resolve=>{let b=''; req.on('data',d=>{b+=d;if(b.length>MAX_B64+4096){req.destroy();resolve(null);}});req.on('end',()=>{try{resolve(JSON.parse(b||'{}'));}catch(_){resolve(null);}});req.on('error',()=>resolve(null));}); }
function reply(res, code, data) { res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return true; }
const ROUTES = new Set(['status','invite','accept','decline','leave','kick','init','deposit'].map(x => '/skycoop/' + x));
async function handleHttp(req, res) {
  const route = (req.url || '').split('?')[0];
  if (req.method !== 'POST' || !ROUTES.has(route)) return false;
  try {
    const b = await bodyOf(req); if (!b) return reply(res, 400, { ok: false, error: 'Yanlış sorğu' });
    const name = await AUTH.verify(b.token); if (!name) return reply(res, 401, { ok: false, error: 'Sessiya bitib' });
    const me = keyOf(name), owner = await ownerFor(me), mine = owner === me;
    const fail = (code, error) => reply(res, code, { ok: false, error });
    const target = keyOf(safeName(b.player));
    if (route === '/skycoop/status') {
      return reply(res, 200, { ok: true, owner, is_owner: mine, has_island: !!(await load(owner)), invite: await inviteGet(me), members: (await members(owner)).map(x => x.name) });
    }
    if (route === '/skycoop/invite') {
      if (!mine) return fail(403, 'Yalnız ada sahibi dəvət göndərə bilər');
      if (!target || target === me) return fail(400, 'Oyunçu adı yanlışdır');
      if (!SOCIAL.areFriends(me, target)) return fail(403, 'Yalnız dostlarını dəvət edə bilərsən');
      const list = await members(me);
      if (list.some(x => x.name === target)) return fail(409, 'Artıq adanın üzvüdür');
      if (list.length >= MAX_MEMBERS) return fail(409, 'Ada doludur');
      await inviteAdd(me, target); return reply(res, 200, { ok: true });
    }
    if (route === '/skycoop/accept') {
      const from = await inviteGet(me); if (!from) return fail(404, 'Gözləyən dəvət yoxdur');
      if (!mine) return fail(409, 'Əvvəlcə indiki adadan ayrıl');
      if ((await members(me)).length > 1) return fail(409, 'Adanda qonaqlar var: əvvəlcə onları çıxar');
      const list = await members(from);
      if (list.length >= MAX_MEMBERS) return fail(409, 'Ada doludur');
      await saveMembers(from, list.map(x => x.name).concat(me)); await inviteDel(me); await pushState(from);
      return reply(res, 200, { ok: true, owner: from });
    }
    if (route === '/skycoop/decline') { await inviteDel(me); return reply(res, 200, { ok: true }); }
    if (route === '/skycoop/leave' || route === '/skycoop/kick') {
      const kick = route === '/skycoop/kick';
      if (kick && !mine) return fail(403, 'Yalnız ada sahibi oyunçu çıxara bilər');
      if (!kick && mine) return fail(403, 'Ada sahibi adadan ayrıla bilməz');
      const who = kick ? target : me, list = (await members(owner)).map(x => x.name);
      if (who === owner || !list.includes(who)) return fail(404, 'Üzv tapılmadı');
      await saveMembers(owner, list.filter(x => x !== who));
      if (kick) eject(owner, who, 'Ada sahibi səni adadan çıxardı');
      await pushState(owner);
      return reply(res, 200, { ok: true });
    }
    if (route === '/skycoop/init') {
      if (!mine) return fail(403, 'Yalnız ada sahibi');
      if (await load(me)) return reply(res, 200, { ok: true });          // never overwrite an existing shared island
      let local = {};
      if (b.data) try { local = JSON.parse(zlib.gunzipSync(Buffer.from(String(b.data), 'base64'), { maxOutputLength: MAX_RAW }).toString('utf8')); } catch (_) { return fail(400, 'Ada məlumatı oxunmadı'); }
      const st = fromLocal(me, local);
      await write(me, JSON.stringify(st)); cache.set(me, Promise.resolve(st));
      return reply(res, 200, { ok: true });
    }
    // deposit: own Dinar wallet -> island bank
    const st = await load(owner); if (!st) return fail(404, 'Ada yoxdur');
    const amount = Math.floor(Number(b.amount));
    if (!(await ISLANDS.walletDebit(me, amount))) return fail(402, 'Şəxsi Dinar çatmır');
    st.bank += amount; touch(owner, st); await flush(); await pushState(owner);
    return reply(res, 200, { ok: true, bank: st.bank });
  } catch (e) { console.error('skycoop error', e); return reply(res, 500, { ok: false, error: 'Server xətası' }); }
}
module.exports = { handleHttp, hook, prepareJoin, join, left, block, message, flush, MARKET };
