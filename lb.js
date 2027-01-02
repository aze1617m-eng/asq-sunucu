// Duels / Arena PvP / Crystal Arena siralamasi. Zaferi SERVER sayir (uduzanin olum paketinden), istemci ozune xal yaza bilmez.
// Saxlanma: meta "lb_<oyun>" = { week, p: { key: {name, wins, points} } }. Hefte bitende ilk 5 elmas alir, puan sifirlanir, zafer qalir.
const AUTH = require("./auth");
const GAMES = { duels: 10, arena: 5, crystal: 5, pillars: 10 };      // bir zefer / oldurme ucun puan
const REWARDS = [100, 80, 60, 40, 20];                   // heftelik elmas, 1. ... 5. yer (BedWars auth.js-de ayridir)
const week = () => Math.floor((Math.floor((Date.now() + 3 * 3600e3) / 86400e3) + 3) / 7);
let chain = Promise.resolve();
const pairLog = new Map();                               // "qatil|qurban" -> vaxtlar (xal farmi qarsisi)

// Yalniz chain icinde cagirilir (eyni anda iki defe mukafat verilmesin)
async function load(game) {
  let d = null;
  try { d = JSON.parse((await AUTH.meta.get("lb_" + game)) || "null"); } catch (e) {}
  if (!d || !d.p) return { week: week(), p: {} };
  if (d.week < week()) {
    const best = Object.entries(d.p).filter(([, u]) => u.points > 0)
      .sort((a, b) => b[1].points - a[1].points || b[1].wins - a[1].wins).slice(0, REWARDS.length);
    d.week = week(); for (const k in d.p) d.p[k].points = 0;
    await AUTH.meta.set("lb_" + game, JSON.stringify(d));   // evvelce qeyd et: cokme olsa iki defe verilmesin
    for (let i = 0; i < best.length; i++) {
      await AUTH.addGems(best[i][0], REWARDS[i]);
      console.log("Heftelik mukafat (" + game + "): " + (i + 1) + ". " + best[i][1].name + " -> " + REWARDS[i] + " elmas");
    }
  }
  return d;
}

function queued(fn) { const r = chain.then(fn); chain = r.catch((e) => console.error("lb", e)); return r; }
const settle = () => { for (const g in GAMES) queued(() => load(g)).catch(() => {}); };
setTimeout(settle, 5000).unref();
setInterval(settle, 60000).unref();

function add(game, winner, loser) {
  const name = String(winner.name), key = name.toLowerCase();
  if (key === String(loser.name).toLowerCase()) return;
  const now = Date.now(), pk = game + "|" + key + "|" + String(loser.name).toLowerCase();
  const log = (pairLog.get(pk) || []).filter((t) => now - t < 600e3);
  if (log.length >= 10) return;                          // eyni iki neferden 10 deqiqede en cox 10
  log.push(now); pairLog.set(pk, log);
  const look = winner.outfit || null;
  queued(async () => {
    const d = await load(game);
    const u = d.p[key] || { name, wins: 0, points: 0 };
    u.wins += 1; u.points += GAMES[game]; u.look = look || u.look;
    d.p[key] = u;
    await AUTH.meta.set("lb_" + game, JSON.stringify(d));
  }).catch(() => {});
}

// server.js relay: c = paketi gonderen (uduzan), set = otaq
function onRelay(c, set, clients, data) {
  if (!c.authed) return;
  const now = Date.now();
  if (data.kind === "duel_dead" && c.room.startsWith("d-")) {
    if (set.lbAt && now - set.lbAt < 15000) return;
    const others = [...set].map((w) => clients.get(w)).filter((o) => o && o !== c && o.authed);
    if (others.length !== 1) return;
    set.lbAt = now;
    add("duels", others[0], c);
  } else if (data.kind === "pl_dead" && c.room.startsWith("p-")) {
    if (set.lbDone) return;
    if (!set.lbDead) set.lbDead = new Set();
    set.lbDead.add(c.name);
    const alive = [...set].map((w) => clients.get(w)).filter((o) => o && o.authed && !set.lbDead.has(o.name));
    if (alive.length !== 1) return;
    set.lbDone = true;
    add("pillars", alive[0], c);
  } else if (data.kind === "arena_kill" && (c.room === "arena" || c.room === "crystal")) {
    if (c.lbAt && now - c.lbAt < 3000) return;
    const kn = String(data.killer || "").toLowerCase();
    const killer = [...set].map((w) => clients.get(w)).find((o) => o && o !== c && o.authed && String(o.name).toLowerCase() === kn);
    if (!killer) return;
    c.lbAt = now;
    add(c.room, killer, c);
  }
}

async function top(game) {
  const d = await queued(() => load(game));
  const all = Object.assign({}, d.p);
  // BedWars siralamasi gibi: henuz zaferi olmayan oyuncular da 0 puanla listede gorunur
  for (const u of await AUTH.leaderboard()) {
    const key = String(u.name).toLowerCase();
    if (!all[key]) all[key] = { name: u.name, wins: 0, points: 0, look: u.look };
  }
  return Object.values(all).sort((a, b) => b.points - a.points || b.wins - a.wins).slice(0, 50)
    .map((u) => ({ name: u.name, wins: u.wins, points: u.points, look: u.look || {} }));
}

module.exports = { REWARDS, GAMES, onRelay, top };
