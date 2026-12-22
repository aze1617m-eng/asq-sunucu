// SkyBlock co-op backend: shared island data/inventory, per-account Dinar wallets.
// Invitations and membership are server-authoritative. Wallets remain in islands.js per account.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const AUTH = require('./auth');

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
  try { return fs.readFileSync(file(owner), 'utf8'); } catch (_) { return ''; }
}
async function write(owner, data) {
  await ready;
  if (pool) { await pool.query('INSERT INTO skycoop_islands(owner,data,updated) VALUES($1,$2,$3) ON CONFLICT(owner) DO UPDATE SET data=$2,updated=$3', [owner, Buffer.from(data), Date.now()]); return; }
  fs.mkdirSync(DIR, { recursive: true }); const f = file(owner); fs.writeFileSync(f + '.tmp', data); fs.renameSync(f + '.tmp', f);
}
async function ownerFor(name) {
  await ready;
  if (pool) {
    const r = await pool.query('SELECT owner FROM skycoop_members WHERE member=$1 LIMIT 1', [name]);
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
function bodyOf(req) { return new Promise(resolve=>{let b=''; req.on('data',d=>{b+=d;if(b.length>MAX_B64+4096){req.destroy();resolve(null);}});req.on('end',()=>{try{resolve(JSON.parse(b||'{}'));}catch(_){resolve(null);}});req.on('error',()=>resolve(null));}); }
function reply(res, code, data) { res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return true; }
async function handleHttp(req,res) {
  const route=(req.url||'').split('?')[0];
  const routes=new Set(['/skycoop/status','/skycoop/invite','/skycoop/accept','/skycoop/leave','/skycoop/kick','/skycoop/load','/skycoop/save']);
  if(req.method!=='POST'||!routes.has(route)) return false;
  try {
    const b=await bodyOf(req); if(!b) return reply(res,400,{ok:false,error:'Invalid request'});
    const name=await AUTH.verify(b.token); if(!name) return reply(res,401,{ok:false,error:'Session expired'});
    const me=keyOf(name);
    if(route==='/skycoop/status') { const owner=await ownerFor(me); return reply(res,200,{ok:true,owner,members:await members(owner),is_owner:owner===me}); }
    if(route==='/skycoop/invite') {
      const owner=await ownerFor(me); if(owner!==me) return reply(res,403,{ok:false,error:'Only island owner can invite'});
      const target=keyOf(safeName(b.player)); if(!target||target===me) return reply(res,400,{ok:false,error:'Invalid player'});
      const list=await members(me); if(list.some(x=>x.name===target)) return reply(res,409,{ok:false,error:'Already a member'});
      if(list.length>=8) return reply(res,409,{ok:false,error:'Island is full'});
      await inviteAdd(me,target); return reply(res,200,{ok:true,message:'Invite sent'});
    }
    if(route==='/skycoop/accept') {
      const owner=await inviteGet(me); if(!owner) return reply(res,404,{ok:false,error:'No pending invite'});
      const old=await ownerFor(me); if(old!==me) return reply(res,409,{ok:false,error:'Already belongs to an island'});
      const list=await members(owner); if(list.length>=8) return reply(res,409,{ok:false,error:'Island is full'});
      await saveMembers(owner,list.map(x=>x.name).concat(me)); await inviteDel(me);
      return reply(res,200,{ok:true,owner,members:await members(owner)});
    }
    if(route==='/skycoop/leave') {
      const owner=await ownerFor(me); if(owner===me) return reply(res,403,{ok:false,error:'Owner cannot leave their own island'});
      const list=(await members(owner)).map(x=>x.name).filter(x=>x!==me); await saveMembers(owner,list); return reply(res,200,{ok:true,owner:me,members:await members(me)});
    }
    if(route==='/skycoop/kick') {
      const owner=await ownerFor(me); if(owner!==me) return reply(res,403,{ok:false,error:'Only island owner can remove members'});
      const target=keyOf(safeName(b.player)); if(!target||target===me) return reply(res,400,{ok:false,error:'Invalid player'});
      const list=(await members(me)).map(x=>x.name); if(!list.includes(target)) return reply(res,404,{ok:false,error:'Member not found'});
      await saveMembers(me,list.filter(x=>x!==target)); return reply(res,200,{ok:true,members:await members(me)});
    }
    const owner=await ownerFor(me);
    if(route==='/skycoop/load') { const data=await read(owner); return reply(res,200,{ok:true,owner,data}); }
    if(route==='/skycoop/save') {
      if(owner!==me && !(await members(owner)).some(x=>x.name===me)) return reply(res,403,{ok:false,error:'Not an island member'});
      const b64=typeof b.data==='string'?b.data:''; if(!b64||b64.length>MAX_B64) return reply(res,413,{ok:false,error:'Island data too large'});
      const gz=Buffer.from(b64,'base64'); if(!gz.length||gz.length>MAX_GZ) return reply(res,413,{ok:false,error:'Island data too large'});
      let raw; try{raw=zlib.gunzipSync(gz,{maxOutputLength:MAX_RAW});}catch(_){return reply(res,400,{ok:false,error:'Invalid compressed data'});}
      let j; try{j=JSON.parse(raw.toString('utf8'));}catch(_){return reply(res,400,{ok:false,error:'Invalid island data'});}
      if(!j||typeof j!=='object'||typeof j.chunks!=='object') return reply(res,400,{ok:false,error:'Invalid island data'});
      await write(owner,gz.toString('base64')); return reply(res,200,{ok:true,owner,saved:true});
    }
    return reply(res,404,{ok:false,error:'Not found'});
  } catch(e) { console.error('skycoop error',e); return reply(res,500,{ok:false,error:'Server error'}); }
}
module.exports={handleHttp};
