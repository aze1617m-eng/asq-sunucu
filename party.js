// TAKIM (grup) sistemi: davet, uyeler, liderin gittigi yer. Bellekte tutulur (sunucu yeniden baslarsa takimlar dagilir).
const AUTH = require("./auth");
const SOCIAL = require("./social");

const MAX = 8, IDLE_MS = 3 * 60 * 1000, INVITE_MS = 2 * 60 * 1000;
const parties = new Set();            // { leader, members: Map<key,{name,seen,place}>, place, seq }
const byKey = new Map();              // key -> party
const invites = new Map();            // hedef key -> { party, from, t }
const key = (n) => String(n || "").trim().toLowerCase().slice(0, 24);

function same(a, b) {
  const p = byKey.get(key(a));
  return !!p && key(a) !== key(b) && p.members.has(key(b));
}
function remove(p, k) {
  p.members.delete(k); byKey.delete(k);
  if (p.members.size === 0) { parties.delete(p); return; }
  if (p.leader === k) { p.leader = p.members.keys().next().value; p.place = ""; }
}
function sweep(now) {
  for (const p of [...parties]) for (const [k, m] of [...p.members]) if (now - m.seen > IDLE_MS) remove(p, k);
  for (const [k, i] of [...invites]) if (now - i.t > INVITE_MS || !parties.has(i.party)) invites.delete(k);
}
function view(me) {
  const p = byKey.get(me), inv = invites.get(me);
  return {
    ok: true,
    invite: inv ? inv.from : "",
    party: p ? { leader: p.members.get(p.leader).name, members: [...p.members.values()].map((m) => ({ name: m.name, place: m.place })), place: p.place, seq: p.seq } : null,
  };
}
function create(me, name, now) {
  const p = { leader: me, members: new Map([[me, { name, seen: now, place: "" }]]), place: "", seq: 0 };
  parties.add(p); byKey.set(me, p);
  return p;
}
function handle(route, name, body) {
  const now = Date.now(), me = key(name), target = key(body.player);
  sweep(now);
  let p = byKey.get(me);
  const fail = (error) => ({ ...view(me), ok: false, error });
  if (route === "state") {
    if (p) {
      const m = p.members.get(me), place = ["smp", "lobby"].includes(body.place) ? body.place : "";
      m.seen = now; m.place = place;
      if (p.leader === me && p.place !== place) { p.place = place; if (place) p.seq++; }
    }
  } else if (route === "invite") {
    if (!target || target === me) return fail("Oyuncu adı yanlışdır");
    if (!SOCIAL.areFriends(me, target)) return fail("Yalnız dostlarını dəvət edə bilərsən");
    if (p && p.leader !== me) return fail("Yalnız takım lideri dəvət edə bilər");
    if (byKey.has(target)) return fail("Bu oyunçu artıq takımdadır");
    if (p && p.members.size >= MAX) return fail("Takım doludur");
    if (!p) p = create(me, name, now);
    invites.set(target, { party: p, from: name, t: now });
  } else if (route === "accept") {
    const inv = invites.get(me);
    if (!inv || !parties.has(inv.party)) return fail("Dəvətin vaxtı bitib");
    if (inv.party.members.size >= MAX) return fail("Takım doludur");
    if (p && p !== inv.party) remove(p, me);
    inv.party.members.set(me, { name, seen: now, place: "" }); byKey.set(me, inv.party); invites.delete(me);
  } else if (route === "decline") {
    invites.delete(me);
  } else if (route === "leave") {
    if (p) remove(p, me);
  } else if (route === "kick") {
    if (!p || p.leader !== me) return fail("Yalnız lider çıxara bilər");
    if (target !== me && p.members.has(target)) remove(p, target);
  }
  return view(me);
}

const ROUTES = ["state", "invite", "accept", "decline", "leave", "kick"].map((r) => "/party/" + r);
function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (d) => { b += d; if (b.length > 4096) { req.destroy(); resolve(null); } });
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch (_) { resolve(null); } });
    req.on("error", () => resolve(null));
  });
}
async function handleHttp(req, res) {
  const url = (req.url || "").split("?")[0];
  if (req.method !== "POST" || !ROUTES.includes(url)) return false;
  const out = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); return true; };
  try {
    const body = await readBody(req);
    if (!body) return out(400, { ok: false, error: "Yanlış sorğu" });
    const name = await AUTH.verify(body.token);
    if (!name) return out(401, { ok: false, error: "Sessiya bitib" });
    return out(200, handle(url.slice(7), name, body));
  } catch (e) {
    console.error("party xetasi", e);
    return out(500, { ok: false, error: "Server xətası" });
  }
}
module.exports = { handleHttp, handle, same };
