'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const LB_FILE = path.join(__dirname, 'leaderboard.json');
const STATS_FILE = path.join(__dirname, 'stats.json');

// ==================== VISIT & PLAYER STATS ====================
let stats = {
  pv: 0,
  totalJoins: 0,
  peakOnline: 0,
  uniqueNames: [],
  recentJoins: [],
  startedAt: new Date().toISOString(),
};
function loadStats() {
  try {
    if (fs.existsSync(STATS_FILE)) {
      const data = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
      stats = { ...stats, ...data };
      if (!Array.isArray(stats.uniqueNames)) stats.uniqueNames = [];
      if (!Array.isArray(stats.recentJoins)) stats.recentJoins = [];
    }
  } catch (e) {}
}
function saveStats() {
  try { fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2), 'utf8'); } catch (e) {}
}
function recordPageView() {
  stats.pv = (stats.pv || 0) + 1;
}
function recordPlayerJoin(name, roomId) {
  stats.totalJoins = (stats.totalJoins || 0) + 1;
  const lower = String(name || '').toLowerCase();
  if (lower && !stats.uniqueNames.includes(lower)) {
    stats.uniqueNames.push(lower);
    if (stats.uniqueNames.length > 5000) stats.uniqueNames.shift();
  }
  stats.recentJoins.unshift({ name, roomId, ts: new Date().toISOString() });
  if (stats.recentJoins.length > 15) stats.recentJoins.pop();
  const curOnline = countTotalHumans();
  if (curOnline > (stats.peakOnline || 0)) stats.peakOnline = curOnline;
  saveStats();
}
loadStats();

// ==================== PERSISTENT GLOBAL LEADERBOARDS ====================
let leaderboard = { kills: [], survival: [] };
function loadLeaderboard() {
  try {
    if (fs.existsSync(LB_FILE)) {
      const data = JSON.parse(fs.readFileSync(LB_FILE, 'utf8'));
      if (Array.isArray(data.kills) && Array.isArray(data.survival)) leaderboard = data;
    }
  } catch (e) {}
}
function saveLeaderboard() {
  try { fs.writeFileSync(LB_FILE, JSON.stringify(leaderboard, null, 2), 'utf8'); } catch (e) {}
}
function recordKillScore(name, totalKills) {
  if (!name || totalKills <= 0) return;
  let row = leaderboard.kills.find(x => x.name === name);
  if (row) { if (totalKills > row.val) row.val = totalKills; row.ts = Date.now(); }
  else leaderboard.kills.push({ name, val: totalKills, ts: Date.now() });
  leaderboard.kills.sort((a, b) => b.val - a.val);
  leaderboard.kills = leaderboard.kills.slice(0, 20);
}
function recordSurvivalScore(name, secs) {
  const s = Math.floor(secs);
  if (!name || s < 3) return;
  let row = leaderboard.survival.find(x => x.name === name);
  if (row) { if (s > row.val) row.val = s; row.ts = Date.now(); }
  else leaderboard.survival.push({ name, val: s, ts: Date.now() });
  leaderboard.survival.sort((a, b) => b.val - a.val);
  leaderboard.survival = leaderboard.survival.slice(0, 20);
}
loadLeaderboard();

// ==================== CONSTANTS (LOCKED 1.3x SPEED + ANTI-SPAM + AUTO-ROOMS) ====================
const WORLD_W = 2400;
const WORLD_H = 1800;
const HERO_R = 22;
const MAX_INV = 6;
const MIN_HEROES_PER_ROOM = 6;
const MAX_HUMANS_PER_ROOM = 10;   // Auto-open a new room once 10 real players join!
const CAST_MIN_INTERVAL_MS = 90;  // Soft anti-script guard: feels 0CD to humans, blocks bots!
const MAX_PROJ_PER_ROOM = 140;
const MAX_ZONES_PER_ROOM = 40;
const BASE_SPD = 265;             // Locked server-side speed
const MAX_SPD = 450;

const OBSTACLES = [
  { x: 1200, y: 900, r: 44, kind: 'altar' },
  { x: 760, y: 560, r: 46, kind: 'pillar' },
  { x: 1640, y: 560, r: 46, kind: 'pillar' },
  { x: 760, y: 1240, r: 46, kind: 'pillar' },
  { x: 1640, y: 1240, r: 46, kind: 'pillar' },
  { x: 420, y: 900, r: 50, kind: 'tree' },
  { x: 1980, y: 900, r: 50, kind: 'tree' },
  { x: 1200, y: 360, r: 48, kind: 'tree' },
  { x: 1200, y: 1440, r: 48, kind: 'tree' },
  { x: 340, y: 340, r: 42, kind: 'tree' },
  { x: 2060, y: 340, r: 42, kind: 'tree' },
  { x: 340, y: 1460, r: 42, kind: 'tree' },
  { x: 2060, y: 1460, r: 42, kind: 'tree' },
];

const HERO_IDS = ['mk', 'bm', 'dh', 'invoker', 'pudge', 'es', 'lion', 'void'];
const AI_NAMES = ['风暴矮人', '暗影屠夫', '恶魔猎手', '苍炎剑圣', '黑曜莱恩', '祈求者', '大地撼动', '虚空行者'];
const RARITY_SCORE = { common: 1, rare: 2, epic: 3, legend: 5 };
const ITEM_POOL = [
  { id: 'rapier', name: '圣剑', icon: '🗡️', rarity: 'legend', weight: 4, dropOnDeath: true, desc: '+185 攻击力（阵亡必掉落！）', stats: { atk: 185 } },
  { id: 'daedalus', name: '大炮', icon: '🏹', rarity: 'epic', weight: 8, desc: '+85 攻 · +28% 暴击率', stats: { atk: 85, crit: 0.28 } },
  { id: 'butterfly', name: '蝴蝶', icon: '🦋', rarity: 'epic', weight: 8, desc: '+50 攻 · +55% 攻速 · +30% 闪避', stats: { atk: 50, aspd: 0.55, eva: 0.30 } },
  { id: 'heart', name: '龙心', icon: '❤️', rarity: 'epic', weight: 8, desc: '+950 生命 · 每秒回血+80', stats: { hp: 950, regen: 80 } },
  { id: 'radiance', name: '辉耀', icon: '☀️', rarity: 'epic', weight: 7, desc: '+55 攻 · 周围每秒 95 灼烧', stats: { atk: 55, radiance: 95 } },
  { id: 'bloodthorn', name: '血棘', icon: '🔱', rarity: 'epic', weight: 7, desc: '+45 攻 · +50% 攻速 · +20% 暴击', stats: { atk: 45, aspd: 0.50, crit: 0.20 } },
  { id: 'shiva', name: '希瓦冰甲', icon: '❄️', rarity: 'rare', weight: 12, desc: '+14 护甲 · 减速周围敌人', stats: { armor: 14, slowAura: true } },
  { id: 'cuirass', name: '强袭装甲', icon: '🛡️', rarity: 'rare', weight: 12, desc: '+10 护甲 · +40% 攻速', stats: { armor: 10, aspd: 0.40 } },
  { id: 'basher', name: '碎颅锤', icon: '🔨', rarity: 'rare', weight: 12, desc: '+35 攻击 · 22% 眩晕0.8s', stats: { atk: 35, bash: 0.22 } },
  { id: 'travel', name: '飞鞋', icon: '👢', rarity: 'rare', weight: 13, desc: '+65 移动速度', stats: { spd: 65 } },
  { id: 'deso', name: '黯灭', icon: '🌑', rarity: 'rare', weight: 12, desc: '+68 攻击力', stats: { atk: 68 } },
  { id: 'demon', name: '恶魔刀锋', icon: '⚔️', rarity: 'common', weight: 18, desc: '+42 攻击力', stats: { atk: 42 } },
  { id: 'orb', name: '极限法球', icon: '🔮', rarity: 'common', weight: 18, desc: '+280 生命 · +25 攻 · +4 甲', stats: { hp: 280, atk: 25, armor: 4 } },
  { id: 'vanguard', name: '先锋盾', icon: '🔰', rarity: 'common', weight: 18, desc: '+380 生命 · +6 甲 · 回血+25', stats: { hp: 380, armor: 6, regen: 25 } },
  { id: 'phase', name: '相位鞋', icon: '👟', rarity: 'common', weight: 18, desc: '+35 移速 · +22 攻击力', stats: { spd: 35, atk: 22 } },
];
const RUNE_TYPES = [
  { id: 'regen', name: '恢复神符', icon: '💚', color: '#4aff7a' },
  { id: 'dd', name: '双倍神符', icon: '💎', color: '#5ce1ff' },
  { id: 'haste', name: '急速神符', icon: '⚡', color: '#ff6969' },
];
const NORMAL_SKILL_IDS = ['bolt','hook','blink','fissure','dagger','arcane','nova','wave','fury','frenzy','arrow','chain','sunstrike','lucent','impale','pulse','clap','shadowwave'];
const ULT_SKILL_IDS = ['finger','echo','blackhole','omni','meteor','chrono','ravage','laguna'];

function shuffle(a) { const b = a.slice(); for (let i=b.length-1;i>0;i--) { const j=Math.floor(Math.random()*(i+1)); [b[i],b[j]]=[b[j],b[i]]; } return b; }
function rollSkillIds() { return [...shuffle(NORMAL_SKILL_IDS).slice(0,3), ULT_SKILL_IDS[Math.floor(Math.random()*ULT_SKILL_IDS.length)]]; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function ptSegDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, l2 = dx*dx + dy*dy;
  if (!l2) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1)*dx + (py - y1)*dy) / l2, 0, 1);
  return Math.hypot(px - (x1 + t*dx), py - (y1 + t*dy));
}
function pickRandomItem() {
  const total = ITEM_POOL.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * total;
  for (const it of ITEM_POOL) { r -= it.weight; if (r <= 0) return it; }
  return ITEM_POOL[0];
}
function evalItemPower(it) {
  const s = it.stats || {};
  return RARITY_SCORE[it.rarity] * 100 + (s.atk || 0) * 1.2 + (s.hp || 0) * 0.25;
}
function findFreePos(x, y, pad = 26) {
  let px = clamp(x, 80, WORLD_W - 80), py = clamp(y, 80, WORLD_H - 80);
  for (let i = 0; i < 6; i++) {
    for (const o of OBSTACLES) {
      const dx = px - o.x, dy = py - o.y, d = Math.hypot(dx, dy);
      if (d < o.r + pad) {
        const a = Math.atan2(dy || 1, dx || 0);
        px = o.x + Math.cos(a) * (o.r + pad + 10);
        py = o.y + Math.sin(a) * (o.r + pad + 10);
      }
    }
  }
  return { x: clamp(px, 60, WORLD_W - 60), y: clamp(py, 60, WORLD_H - 60) };
}
function nextId(prefix = 'e') { return prefix + '_' + Math.random().toString(36).slice(2, 9); }

// ==================== MULTI-ROOM MANAGER ====================
const rooms = new Map();
let roomSeq = 0;
let aiSeq = 0;
let lbSaveTimer = 10;

function sanitizeRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
}

function createRoom(customKey = null) {
  const key = customKey ? sanitizeRoomCode(customKey) : String(++roomSeq);
  if (rooms.has(key)) return rooms.get(key);
  const room = {
    id: key,
    isPrivate: !!customKey,
    heroes: new Map(),
    clients: new Set(),
    groundLoot: [],
    projectiles: [],
    zones: [],
    pendingEvents: [],
    lootTimer: 1,
    runeTimer: 4,
  };
  spawnLootAt(room, WORLD_W/2, WORLD_H/2 - 110, ITEM_POOL[0]);
  for (let i = 0; i < 16; i++) spawnLootAt(room, 220 + Math.random()*(WORLD_W-440), 220 + Math.random()*(WORLD_H-440));
  for (let i = 0; i < 3; i++) spawnRuneAt(room, WORLD_W/2 + (Math.random()-0.5)*760, WORLD_H/2 + (Math.random()-0.5)*560);
  ensureRoomPopulation(room);
  rooms.set(room.id, room);
  return room;
}

function getOrCreateJoinRoom(requestedCode = '') {
  const code = sanitizeRoomCode(requestedCode);
  if (code) {
    const existing = rooms.get(code);
    if (existing) {
      const humans = Array.from(existing.heroes.values()).filter(h => !h.isAI).length;
      if (humans >= MAX_HUMANS_PER_ROOM) return { error: `开黑房间「${code}」已满（最多 ${MAX_HUMANS_PER_ROOM} 人）！` };
      return existing;
    }
    return createRoom(code);
  }
  for (const room of rooms.values()) {
    if (room.isPrivate) continue;
    const humans = Array.from(room.heroes.values()).filter(h => !h.isAI).length;
    if (humans < MAX_HUMANS_PER_ROOM) return room;
  }
  return createRoom();
}

function getDefaultSpectateRoom() {
  return rooms.values().next().value || createRoom();
}

function countTotalHumans() {
  let n = 0;
  for (const room of rooms.values()) {
    for (const h of room.heroes.values()) if (!h.isAI) n++;
  }
  return n;
}

function isNameTakenOnline(name, excludeHeroId = null) {
  const lower = name.toLowerCase();
  for (const room of rooms.values()) {
    for (const h of room.heroes.values()) {
      if (!h.isAI && h.id !== excludeHeroId && h.name.toLowerCase() === lower) return true;
    }
  }
  return false;
}

function spawnLootAt(room, x, y, forced = null) {
  const item = forced || pickRandomItem();
  const pos = findFreePos(x, y, 22);
  room.groundLoot.push({ id: nextId('l'), kind: 'item', item, x: pos.x, y: pos.y, life: 75 });
}
function spawnRuneAt(room, x, y) {
  const rune = RUNE_TYPES[Math.floor(Math.random() * RUNE_TYPES.length)];
  const pos = findFreePos(x, y, 20);
  room.groundLoot.push({ id: nextId('r'), kind: 'rune', rune, x: pos.x, y: pos.y, life: 55 });
}
function pushEvent(room, ev) {
  room.pendingEvents.push(ev);
  if (room.pendingEvents.length > 70) room.pendingEvents.shift();
}
function pushProj(room, p) {
  if (room.projectiles.length >= MAX_PROJ_PER_ROOM) room.projectiles.shift();
  room.projectiles.push(p);
}
function pushZone(room, z) {
  if (room.zones.length >= MAX_ZONES_PER_ROOM) room.zones.shift();
  room.zones.push(z);
}

function createHero(room, { id, name, arch, isAI = false, ws = null, skills = null }) {
  const a = Math.random() * Math.PI * 2;
  const pos = findFreePos(WORLD_W/2 + Math.cos(a)*460, WORLD_H/2 + Math.sin(a)*340, HERO_R);
  const h = {
    id, name, arch: HERO_IDS.includes(arch) ? arch : HERO_IDS[0],
    isAI, ws, roomId: room.id,
    x: pos.x, y: pos.y, angle: 0, radius: HERO_R,
    baseHp: 2400, hp: 2400, maxHp: 2400,
    baseAtk: 105, atk: 105, baseArmor: 10, armor: 10,
    baseSpd: BASE_SPD, spd: BASE_SPD, aspd: 1.0, crit: 0.12, eva: 0,
    regen: 24, radiance: 0, slowAura: false, bash: 0,
    atkRange: 175, atkTimer: 0, swingTimer: 0, castTimer: 0, lastCastMs: 0,
    skills: Array.isArray(skills) && skills.length === 4 ? skills.slice() : rollSkillIds(),
    items: [], alive: true, respawnTimer: 0,
    stunTimer: 0, slowTimer: 0, chronoFrozen: false,
    ddTimer: 0, hasteTimer: 0, frenzyTimer: 0, spinTimer: 0, hitFlash: 0,
    moveX: 0, moveY: 0, hasMoveTarget: false, targetX: pos.x, targetY: pos.y, targetEnemyId: null,
    kills: 0, deaths: 0, streak: 0, surviveCur: 0, surviveBest: 0,
    aiCastTimer: 0.9 + Math.random() * 0.7, swapRequested: false,
  };
  recalcStats(h); h.hp = h.maxHp;
  room.heroes.set(id, h);
  return h;
}

function recalcStats(h) {
  let hp = h.baseHp, atk = h.baseAtk, armor = h.baseArmor, spd = h.baseSpd;
  let aspd = 1.0, crit = 0.12, eva = 0, regen = 24, radiance = 0, slowAura = false, bash = 0;
  for (const it of h.items) {
    const s = it.stats;
    if (s.hp) hp += s.hp; if (s.atk) atk += s.atk; if (s.armor) armor += s.armor;
    if (s.spd) spd += s.spd; if (s.aspd) aspd += s.aspd; if (s.crit) crit += s.crit;
    if (s.eva) eva += s.eva; if (s.regen) regen += s.regen;
    if (s.radiance) radiance += s.radiance; if (s.slowAura) slowAura = true;
    if (s.bash) bash = Math.max(bash, s.bash);
  }
  if (h.ddTimer > 0) atk *= 2;
  if (h.frenzyTimer > 0) { aspd += 0.8; spd += 55; }
  if (h.hasteTimer > 0) spd = 420;
  if (h.slowTimer > 0) spd *= 0.68;

  const oldMax = h.maxHp || hp;
  h.maxHp = hp;
  if (hp > oldMax) h.hp += (hp - oldMax);
  if (h.hp > h.maxHp) h.hp = h.maxHp;
  h.atk = Math.round(atk); h.armor = Math.round(armor);
  h.spd = Math.min(MAX_SPD, Math.round(spd)); h.aspd = Math.min(3.8, aspd);
  h.crit = Math.min(0.85, crit); h.eva = Math.min(0.65, eva);
  h.regen = regen; h.radiance = radiance; h.slowAura = slowAura; h.bash = bash;
}

function ensureRoomPopulation(room) {
  const list = Array.from(room.heroes.values());
  const humans = list.filter(h => !h.isAI);
  const ais = list.filter(h => h.isAI);
  const desiredAI = Math.max(0, MIN_HEROES_PER_ROOM - humans.length);
  while (ais.length < desiredAI) {
    aiSeq++;
    const idx = aiSeq % HERO_IDS.length;
    ais.push(createHero(room, { id: nextId('ai'), name: AI_NAMES[idx], arch: HERO_IDS[idx], isAI: true }));
  }
  while (ais.length > desiredAI) {
    const rm = ais.pop();
    room.heroes.delete(rm.id);
  }
}

function nearestEnemy(room, caster, x, y, maxD = 9999) {
  let best = null, bd = maxD;
  for (const h of room.heroes.values()) {
    if (!h.alive || h === caster) continue;
    const d = Math.hypot(h.x - x, h.y - y);
    if (d < bd) { bd = d; best = h; }
  }
  return best;
}

function dealDamage(room, attacker, target, rawDmg, dmgType = 'phys', isCrit = false) {
  if (!target || !target.alive || target === attacker) return;
  let dmg = rawDmg;
  if (dmgType === 'phys') {
    const red = (target.armor * 0.045) / (1 + target.armor * 0.045);
    dmg = rawDmg * (1 - red);
  }
  dmg = Math.max(1, Math.round(dmg));
  target.hp -= dmg; target.hitFlash = 0.14;
  pushEvent(room, { k: 'txt', x: target.x + (Math.random()-0.5)*14, y: target.y - 36,
    t: isCrit ? `暴击 ${dmg}!` : (dmgType === 'pure' ? `-${dmg}` : `${dmg}`),
    c: isCrit ? '#ff4f4f' : (dmgType === 'pure' ? '#ffe985' : (dmgType === 'magic' ? '#cf8aff' : '#ffd27d')),
    s: isCrit ? 19 : 14 });
  if (isCrit) pushEvent(room, { k: 'sfx', s: 'crit' });
  if (target.hp <= 0) handleKill(room, attacker, target);
}

function handleKill(room, killer, victim) {
  victim.alive = false; victim.hp = 0; victim.deaths++; victim.streak = 0;
  victim.respawnTimer = victim.isAI ? 5.2 : 4.2;
  if (!victim.isAI) {
    if (victim.surviveCur > victim.surviveBest) victim.surviveBest = victim.surviveCur;
    recordSurvivalScore(victim.name, victim.surviveBest);
  }
  victim.surviveCur = 0;
  const kept = []; let dropped = 0;
  for (const it of victim.items) {
    if (it.dropOnDeath) { spawnLootAt(room, victim.x + (Math.random()-0.5)*60, victim.y + (Math.random()-0.5)*60, it); dropped++; }
    else kept.push(it);
  }
  if (kept.length > 0) {
    const idx = Math.floor(Math.random() * kept.length);
    spawnLootAt(room, victim.x + (Math.random()-0.5)*55, victim.y + (Math.random()-0.5)*55, kept.splice(idx, 1)[0]);
    dropped++;
  }
  if (!dropped) spawnLootAt(room, victim.x, victim.y);
  victim.items = kept; recalcStats(victim);

  pushEvent(room, { k: 'burst', x: victim.x, y: victim.y, c: '#ff6644', n: 18 });
  if (killer && killer !== victim) {
    killer.kills++; killer.streak++;
    if (!killer.isAI) recordKillScore(killer.name, killer.kills);
    pushEvent(room, { k: 'kill', killer: killer.name, killerId: killer.id, victim: victim.name, victimId: victim.id, streak: killer.streak });
  } else {
    pushEvent(room, { k: 'kill', killer: '环境', killerId: null, victim: victim.name, victimId: victim.id, streak: 0 });
  }
}

function castSkillById(room, c, skillId, tx, ty) {
  c.castTimer = 0.24;
  const ang = Math.atan2(ty - c.y, tx - c.x);
  switch (skillId) {
    case 'bolt':
      c.angle = ang;
      pushProj(room, { id: nextId('p'), kind: 'bolt', ownerId: c.id, x: c.x+Math.cos(ang)*22, y: c.y+Math.sin(ang)*22, vx: Math.cos(ang)*760, vy: Math.sin(ang)*760, r: 14, dmg: 260, stun: 1.05, color: '#64d2ff', life: 1.1 });
      pushEvent(room, { k: 'sfx', s: 'hit' }); break;
    case 'hook':
      c.angle = ang;
      pushProj(room, { id: nextId('p'), kind: 'hook', ownerId: c.id, x: c.x+Math.cos(ang)*24, y: c.y+Math.sin(ang)*24, vx: Math.cos(ang)*900, vy: Math.sin(ang)*900, r: 16, dmg: 280, color: '#dce3ea', life: 0.75, returning: false, grabbedId: null });
      pushEvent(room, { k: 'sfx', s: 'hook' }); break;
    case 'blink': {
      const d = Math.min(250, Math.hypot(tx - c.x, ty - c.y));
      pushEvent(room, { k: 'burst', x: c.x, y: c.y, c: '#c77dff', n: 8 });
      const f = findFreePos(c.x + Math.cos(ang)*d, c.y + Math.sin(ang)*d, c.radius + 4);
      c.x = f.x; c.y = f.y; c.hasMoveTarget = false;
      pushEvent(room, { k: 'burst', x: c.x, y: c.y, c: '#9d4edd', n: 8 }); break;
    }
    case 'fissure':
    case 'impale': {
      const len = skillId === 'fissure' ? 390 : 360;
      const x1 = c.x+Math.cos(ang)*24, y1 = c.y+Math.sin(ang)*24;
      const x2 = c.x+Math.cos(ang)*len, y2 = c.y+Math.sin(ang)*len;
      pushZone(room, { id: nextId('z'), kind: 'fissure', ownerId: c.id, x1, y1, x2, y2, ang, life: 0.65, maxLife: 0.65 });
      for (const h of room.heroes.values()) if (h.alive && h !== c && ptSegDist(h.x, h.y, x1, y1, x2, y2) < h.radius + 36) {
        h.stunTimer = Math.max(h.stunTimer, skillId === 'impale' ? 1.15 : 0.95); dealDamage(room, c, h, 240, 'magic');
      }
      pushEvent(room, { k: 'sfx', s: 'boom' }); break;
    }
    case 'dagger':
      for (const off of [-0.32, -0.16, 0, 0.16, 0.32]) {
        const a = ang + off;
        pushProj(room, { id: nextId('p'), kind: 'dagger', ownerId: c.id, x: c.x+Math.cos(a)*20, y: c.y+Math.sin(a)*20, vx: Math.cos(a)*860, vy: Math.sin(a)*860, r: 9, dmg: 125, slow: 1.5, color: '#69ff7a', life: 0.85 });
      }
      break;
    case 'arrow':
      pushProj(room, { id: nextId('p'), kind: 'dagger', ownerId: c.id, x: c.x+Math.cos(ang)*24, y: c.y+Math.sin(ang)*24, vx: Math.cos(ang)*760, vy: Math.sin(ang)*760, r: 14, dmg: 310, stun: 1.6, color: '#e6f7ff', life: 1.45 });
      break;
    case 'arcane': {
      const t = nearestEnemy(room, c, tx, ty, 650) || nearestEnemy(room, c, c.x, c.y, 700);
      const a = t ? Math.atan2(t.y - c.y, t.x - c.x) : ang;
      pushProj(room, { id: nextId('p'), kind: 'arcane', ownerId: c.id, targetId: t ? t.id : null, x: c.x+Math.cos(a)*22, y: c.y+Math.sin(a)*22, vx: Math.cos(a)*640, vy: Math.sin(a)*640, r: 10, dmg: 190, color: '#e085ff', life: 1.6 });
      break;
    }
    case 'nova': {
      const d = Math.min(480, Math.hypot(tx - c.x, ty - c.y));
      const cx = clamp(c.x + Math.cos(ang)*d, 40, WORLD_W - 40), cy = clamp(c.y + Math.sin(ang)*d, 40, WORLD_H - 40);
      pushZone(room, { id: nextId('z'), kind: 'nova', ownerId: c.id, x: cx, y: cy, r: 145, color: '#7be8ff', life: 0.42, maxLife: 0.42 });
      pushEvent(room, { k: 'burst', x: cx, y: cy, c: '#8cf0ff', n: 12 });
      for (const h of room.heroes.values()) if (h.alive && h !== c && Math.hypot(h.x - cx, h.y - cy) < 160) { h.slowTimer = Math.max(h.slowTimer, 2.2); dealDamage(room, c, h, 210, 'magic'); }
      break;
    }
    case 'wave':
      pushProj(room, { id: nextId('p'), kind: 'wave', ownerId: c.id, x: c.x+Math.cos(ang)*24, y: c.y+Math.sin(ang)*24, vx: Math.cos(ang)*690, vy: Math.sin(ang)*690, r: 30, dmg: 215, color: '#ff7b29', life: 0.85, hitIds: new Set() });
      break;
    case 'fury': c.spinTimer = Math.max(c.spinTimer, 0.85); break;
    case 'frenzy': {
      c.frenzyTimer = 3.2; const heal = Math.round(c.maxHp * 0.12); c.hp = Math.min(c.maxHp, c.hp + heal);
      pushEvent(room, { k: 'txt', x: c.x, y: c.y - 38, t: `+${heal}`, c: '#5eff85', s: 15 }); break;
    }
    case 'chain': {
      let cx = tx, cy = ty, fx = c.x, fy = c.y; const hit = new Set([c.id]);
      for (let i = 0; i < 4; i++) {
        let next = null, bd = 460;
        for (const h of room.heroes.values()) { if (!h.alive || hit.has(h.id)) continue; const d = Math.hypot(h.x - cx, h.y - cy); if (d < bd) { bd = d; next = h; } }
        if (!next) break; hit.add(next.id);
        pushEvent(room, { k: 'beam', x1: fx, y1: fy, x2: next.x, y2: next.y, c: '#5ce1ff', w: 6 });
        dealDamage(room, c, next, 225 - i * 25, 'magic'); fx = cx = next.x; fy = cy = next.y;
      }
      pushEvent(room, { k: 'sfx', s: 'zap' }); break;
    }
    case 'sunstrike':
      pushZone(room, { id: nextId('z'), kind: 'sunstrike', ownerId: c.id, x: clamp(tx,60,WORLD_W-60), y: clamp(ty,60,WORLD_H-60), r: 105, life: 0.55, maxLife: 0.55 }); break;
    case 'lucent': {
      const t = nearestEnemy(room, c, tx, ty, 540); if (!t) break;
      pushEvent(room, { k: 'beam', x1: t.x, y1: t.y - 420, x2: t.x, y2: t.y, c: '#d9f0ff', w: 14 });
      t.stunTimer = Math.max(t.stunTimer, 0.45); dealDamage(room, c, t, 265, 'magic'); pushEvent(room, { k: 'sfx', s: 'zap' }); break;
    }
    case 'pulse':
      pushZone(room, { id: nextId('z'), kind: 'nova', ownerId: c.id, x: c.x, y: c.y, r: 215, color: '#5ce1ff', life: 0.36, maxLife: 0.36 });
      for (const h of room.heroes.values()) if (h.alive && h !== c && dist(h, c) < 220) dealDamage(room, c, h, 220, 'magic'); break;
    case 'clap':
      pushZone(room, { id: nextId('z'), kind: 'nova', ownerId: c.id, x: c.x, y: c.y, r: 190, color: '#ffd166', life: 0.4, maxLife: 0.4 });
      for (const h of room.heroes.values()) if (h.alive && h !== c && dist(h, c) < 195) { h.slowTimer = Math.max(h.slowTimer, 2.4); dealDamage(room, c, h, 230, 'magic'); } break;
    case 'shadowwave': {
      const heal = Math.round(c.maxHp * 0.14); c.hp = Math.min(c.maxHp, c.hp + heal);
      pushEvent(room, { k: 'txt', x: c.x, y: c.y - 38, t: `+${heal}`, c: '#6ef28d', s: 15 });
      pushZone(room, { id: nextId('z'), kind: 'nova', ownerId: c.id, x: c.x, y: c.y, r: 185, color: '#7dff9a', life: 0.38, maxLife: 0.38 });
      for (const h of room.heroes.values()) if (h.alive && h !== c && dist(h, c) < 190) dealDamage(room, c, h, 195, 'phys'); break;
    }
    case 'finger':
    case 'laguna': {
      const t = nearestEnemy(room, c, tx, ty, 600); if (!t) break;
      const isLag = skillId === 'laguna';
      pushEvent(room, { k: 'beam', x1: c.x, y1: c.y, x2: t.x, y2: t.y, c: isLag ? '#9cf6ff' : '#ff2b4f', w: isLag ? 13 : 10 });
      pushEvent(room, { k: 'burst', x: t.x, y: t.y, c: isLag ? '#c2fbff' : '#ff3355', n: 16 });
      dealDamage(room, c, t, isLag ? 520 : 460, isLag ? 'pure' : 'magic'); pushEvent(room, { k: 'sfx', s: 'zap' }); break;
    }
    case 'echo': {
      pushZone(room, { id: nextId('z'), kind: 'nova', ownerId: c.id, x: c.x, y: c.y, r: 245, color: '#ffae42', life: 0.45, maxLife: 0.45 });
      const near = Array.from(room.heroes.values()).filter(h => h.alive && h !== c && dist(h, c) < 260);
      for (const h of near) {
        h.stunTimer = Math.max(h.stunTimer, 0.7); dealDamage(room, c, h, 260 + near.length * 90, 'magic');
        pushEvent(room, { k: 'beam', x1: c.x, y1: c.y, x2: h.x, y2: h.y, c: '#ffd166', w: 5 });
      }
      pushEvent(room, { k: 'sfx', s: 'boom' }); break;
    }
    case 'ravage':
      for (const r of [125, 225, 325]) pushZone(room, { id: nextId('z'), kind: 'nova', ownerId: c.id, x: c.x, y: c.y, r, color: '#4dd2ff', life: 0.55, maxLife: 0.55 });
      for (const h of room.heroes.values()) if (h.alive && h !== c && dist(h, c) < 335) { h.stunTimer = Math.max(h.stunTimer, 1.35); dealDamage(room, c, h, 310, 'magic'); }
      pushEvent(room, { k: 'sfx', s: 'boom' }); break;
    case 'blackhole': {
      const d = Math.min(460, Math.hypot(tx - c.x, ty - c.y));
      pushZone(room, { id: nextId('z'), kind: 'blackhole', ownerId: c.id, x: clamp(c.x+Math.cos(ang)*d,60,WORLD_W-60), y: clamp(c.y+Math.sin(ang)*d,60,WORLD_H-60), r: 175, life: 1.6, maxLife: 1.6, tick: 0 }); break;
    }
    case 'omni': {
      let cx = c.x, cy = c.y;
      for (let i = 0; i < 3; i++) {
        const t = nearestEnemy(room, c, i === 0 ? tx : cx, i === 0 ? ty : cy, 380); if (!t) break;
        const a = Math.random() * Math.PI * 2;
        const f = findFreePos(t.x + Math.cos(a)*34, t.y + Math.sin(a)*34, c.radius);
        pushEvent(room, { k: 'beam', x1: cx, y1: cy, x2: f.x, y2: f.y, c: '#ffe066', w: 6 });
        c.x = f.x; c.y = f.y; cx = c.x; cy = c.y; dealDamage(room, c, t, 175 + c.atk * 0.65, 'phys', Math.random() < c.crit);
      }
      break;
    }
    case 'meteor':
      pushZone(room, { id: nextId('z'), kind: 'meteor', ownerId: c.id, x: clamp(c.x+Math.cos(ang)*140,60,WORLD_W-60), y: clamp(c.y+Math.sin(ang)*140,60,WORLD_H-60), vx: Math.cos(ang)*300, vy: Math.sin(ang)*300, r: 95, life: 1.4, maxLife: 1.4, tick: 0 }); break;
    case 'chrono': {
      const d = Math.min(460, Math.hypot(tx - c.x, ty - c.y));
      pushZone(room, { id: nextId('z'), kind: 'chrono', ownerId: c.id, x: clamp(c.x+Math.cos(ang)*d,60,WORLD_W-60), y: clamp(c.y+Math.sin(ang)*d,60,WORLD_H-60), r: 175, life: 1.9, maxLife: 1.9 }); break;
    }
  }
}

function stepRoom(room, dt) {
  ensureRoomPopulation(room);
  room.lootTimer -= dt;
  if (room.lootTimer <= 0 && room.groundLoot.filter(g => g.kind === 'item').length < 22) {
    room.lootTimer = 3.2; spawnLootAt(room, 180 + Math.random()*(WORLD_W-360), 180 + Math.random()*(WORLD_H-360));
  }
  room.runeTimer -= dt;
  if (room.runeTimer <= 0 && room.groundLoot.filter(g => g.kind === 'rune').length < 5) {
    room.runeTimer = 8.5; spawnRuneAt(room, WORLD_W/2 + (Math.random()-0.5)*900, WORLD_H/2 + (Math.random()-0.5)*700);
  }
  for (let i = room.groundLoot.length - 1; i >= 0; i--) { room.groundLoot[i].life -= dt; if (room.groundLoot[i].life <= 0) room.groundLoot.splice(i, 1); }

  for (const h of room.heroes.values()) h.chronoFrozen = false;
  for (let i = room.zones.length - 1; i >= 0; i--) {
    const z = room.zones[i]; z.life -= dt; const owner = room.heroes.get(z.ownerId);
    if (z.kind === 'blackhole') {
      z.tick -= dt;
      for (const h of room.heroes.values()) if (h.alive && h.id !== z.ownerId && Math.hypot(z.x-h.x, z.y-h.y) < z.r + 30) {
        const a = Math.atan2(z.y-h.y, z.x-h.x); h.x += Math.cos(a)*200*dt; h.y += Math.sin(a)*200*dt; h.stunTimer = Math.max(h.stunTimer, 0.15);
        if (z.tick <= 0) dealDamage(room, owner, h, 85, 'pure');
      }
      if (z.tick <= 0) z.tick = 0.25;
    } else if (z.kind === 'meteor') {
      z.x += z.vx*dt; z.y += z.vy*dt; z.tick -= dt;
      if (z.tick <= 0) { z.tick = 0.22; for (const h of room.heroes.values()) if (h.alive && h.id !== z.ownerId && Math.hypot(h.x-z.x, h.y-z.y) < z.r) dealDamage(room, owner, h, 115, 'magic'); }
    } else if (z.kind === 'chrono') {
      for (const h of room.heroes.values()) if (h.alive && h.id !== z.ownerId && Math.hypot(h.x-z.x, h.y-z.y) < z.r) h.chronoFrozen = true;
    }
    if (z.life <= 0) {
      if (z.kind === 'sunstrike') {
        pushEvent(room, { k: 'beam', x1: z.x, y1: z.y-480, x2: z.x, y2: z.y, c: '#ffdd66', w: 28 });
        pushEvent(room, { k: 'burst', x: z.x, y: z.y, c: '#ffbb33', n: 16 });
        for (const h of room.heroes.values()) if (h.alive && h.id !== z.ownerId && Math.hypot(h.x-z.x, h.y-z.y) < z.r) dealDamage(room, owner, h, 340, 'pure');
      }
      room.zones.splice(i, 1);
    }
  }

  for (let i = room.projectiles.length - 1; i >= 0; i--) {
    const p = room.projectiles[i]; p.life -= dt; const owner = room.heroes.get(p.ownerId);
    if (p.kind === 'arcane' && p.targetId) {
      const t = room.heroes.get(p.targetId);
      if (t && t.alive) { const a = Math.atan2(t.y-p.y, t.x-p.x); p.vx = Math.cos(a)*650; p.vy = Math.sin(a)*650; }
    }
    if (p.kind === 'hook' && p.returning && owner) {
      const a = Math.atan2(owner.y-p.y, owner.x-p.x); p.vx = Math.cos(a)*980; p.vy = Math.sin(a)*980;
      if (p.grabbedId) { const g = room.heroes.get(p.grabbedId); if (g && g.alive) { g.x = p.x; g.y = p.y; } }
      if (Math.hypot(p.x-owner.x, p.y-owner.y) < 34) { room.projectiles.splice(i, 1); continue; }
    }
    p.x += p.vx*dt; p.y += p.vy*dt;
    if (p.kind === 'hook' && !p.returning && p.life <= 0) { p.returning = true; p.life = 1.0; }
    if (p.life <= 0 && (p.kind !== 'hook' || !p.returning)) { room.projectiles.splice(i, 1); continue; }

    for (const h of room.heroes.values()) {
      if (!h.alive || h.id === p.ownerId || Math.hypot(p.x-h.x, p.y-h.y) > h.radius + p.r) continue;
      if (p.kind === 'wave') { if (p.hitIds.has(h.id)) continue; p.hitIds.add(h.id); dealDamage(room, owner, h, p.dmg, 'magic'); }
      else if (p.kind === 'hook') { if (!p.returning) { p.returning = true; p.grabbedId = h.id; p.life = 1.0; h.stunTimer = Math.max(h.stunTimer, 0.8); dealDamage(room, owner, h, p.dmg, 'pure'); } break; }
      else { if (p.stun) h.stunTimer = Math.max(h.stunTimer, p.stun); if (p.slow) h.slowTimer = Math.max(h.slowTimer, p.slow); dealDamage(room, owner, h, p.dmg, 'magic'); room.projectiles.splice(i, 1); break; }
    }
  }

  for (const h of room.heroes.values()) {
    if (!h.alive) {
      h.respawnTimer -= dt;
      if (h.respawnTimer <= 0) {
        h.alive = true; const a = Math.random()*Math.PI*2;
        const f = findFreePos(WORLD_W/2 + Math.cos(a)*540, WORLD_H/2 + Math.sin(a)*400, h.radius);
        h.x = f.x; h.y = f.y; h.hp = h.maxHp; h.stunTimer = 0; h.slowTimer = 0; h.chronoFrozen = false; h.hasMoveTarget = false; h.surviveCur = 0;
      }
      continue;
    }
    if (!h.isAI) { h.surviveCur += dt; if (h.surviveCur > h.surviveBest) { h.surviveBest = h.surviveCur; recordSurvivalScore(h.name, h.surviveBest); } }
    if (h.hitFlash > 0) h.hitFlash -= dt; if (h.swingTimer > 0) h.swingTimer -= dt; if (h.castTimer > 0) h.castTimer -= dt;
    if (h.stunTimer > 0) h.stunTimer -= dt; if (h.slowTimer > 0) h.slowTimer -= dt;
    if (h.ddTimer > 0) { h.ddTimer -= dt; if (h.ddTimer <= 0) recalcStats(h); }
    if (h.hasteTimer > 0) { h.hasteTimer -= dt; if (h.hasteTimer <= 0) recalcStats(h); }
    if (h.frenzyTimer > 0) { h.frenzyTimer -= dt; if (h.frenzyTimer <= 0) recalcStats(h); }
    if (h.atkTimer > 0) h.atkTimer -= dt;
    h.hp = Math.min(h.maxHp, h.hp + h.regen * dt);

    if (h.radiance > 0 || h.slowAura) {
      for (const o of room.heroes.values()) if (o.alive && o !== h && dist(h, o) <= 220) {
        if (h.radiance > 0) { o.hp -= h.radiance*dt; if (o.hp <= 0) handleKill(room, h, o); }
        if (h.slowAura) o.slowTimer = Math.max(o.slowTimer, 0.25);
      }
    }
    if (h.spinTimer > 0) {
      h.spinTimer -= dt;
      for (const o of room.heroes.values()) if (o.alive && o !== h && dist(h, o) < 130 + o.radius) { o.hp -= 240*dt; if (o.hp <= 0) handleKill(room, h, o); }
    }
    if (h.stunTimer <= 0 && !h.chronoFrozen) {
      if (h.isAI) {
        h.aiCastTimer -= dt;
        let bestLoot = null, bestSc = 0;
        for (const g of room.groundLoot) {
          const d = dist(h, g); if (d > 480) continue;
          if (g.kind === 'rune' && g.rune.id === 'regen' && h.hp < h.maxHp*0.65) { const sc = 500-d; if (sc > bestSc) { bestSc=sc; bestLoot=g; } }
          else if (g.kind === 'item' && (h.items.length < MAX_INV || g.item.rarity === 'legend')) { const sc = evalItemPower(g.item)*0.85-d; if (sc > bestSc) { bestSc=sc; bestLoot=g; } }
        }
        const enemy = nearestEnemy(room, h, h.x, h.y, 760);
        if (bestLoot && (!enemy || dist(h, enemy) > 220 || bestLoot.item?.rarity === 'legend')) {
          const a = Math.atan2(bestLoot.y-h.y, bestLoot.x-h.x); h.x += Math.cos(a)*h.spd*dt; h.y += Math.sin(a)*h.spd*dt; h.angle = a;
        } else if (enemy) {
          const d = dist(h, enemy), a = Math.atan2(enemy.y-h.y, enemy.x-h.x); h.angle = a;
          if (d > h.atkRange*0.85) { h.x += Math.cos(a)*h.spd*dt; h.y += Math.sin(a)*h.spd*dt; }
          if (h.aiCastTimer <= 0 && d < 490) {
            h.aiCastTimer = 0.95 + Math.random()*0.7;
            const sk = h.skills[Math.floor(Math.random()*4)];
            if (sk && !(sk === 'blink' && d < 170)) castSkillById(room, h, sk, enemy.x, enemy.y);
          }
        } else { const a = Math.atan2(WORLD_H/2-h.y, WORLD_W/2-h.x); h.x += Math.cos(a)*h.spd*0.6*dt; h.y += Math.sin(a)*h.spd*0.6*dt; h.angle = a; }
      } else {
        if (h.moveX || h.moveY) {
          const len = Math.hypot(h.moveX, h.moveY); h.x += (h.moveX/len)*h.spd*dt; h.y += (h.moveY/len)*h.spd*dt; h.angle = Math.atan2(h.moveY, h.moveX);
        } else if (h.targetEnemyId) {
          const t = room.heroes.get(h.targetEnemyId);
          if (t && t.alive) { const d = dist(h, t), a = Math.atan2(t.y-h.y, t.x-h.x); h.angle = a; if (d > h.atkRange*0.9) { h.x += Math.cos(a)*h.spd*dt; h.y += Math.sin(a)*h.spd*dt; } }
          else h.targetEnemyId = null;
        } else if (h.hasMoveTarget) {
          const dx = h.targetX-h.x, dy = h.targetY-h.y, d = Math.hypot(dx, dy);
          if (d > 8) { h.x += (dx/d)*h.spd*dt; h.y += (dy/d)*h.spd*dt; h.angle = Math.atan2(dy, dx); } else h.hasMoveTarget = false;
        }
      }
    }
    h.x = clamp(h.x, h.radius+14, WORLD_W-h.radius-14); h.y = clamp(h.y, h.radius+14, WORLD_H-h.radius-14);
    for (const o of OBSTACLES) {
      const dx = h.x-o.x, dy = h.y-o.y, d = Math.hypot(dx, dy), minD = h.radius+o.r;
      if (d < minD) { const a = Math.atan2(dy||1, dx||0); h.x = o.x+Math.cos(a)*minD; h.y = o.y+Math.sin(a)*minD; }
    }
    if (h.stunTimer <= 0 && !h.chronoFrozen && h.atkTimer <= 0) {
      const pref = h.targetEnemyId ? room.heroes.get(h.targetEnemyId) : null;
      const t = (pref && pref.alive && dist(h, pref) <= h.atkRange+pref.radius) ? pref : nearestEnemy(room, h, h.x, h.y, h.atkRange+HERO_R+8);
      if (t) {
        h.atkTimer = 0.78 / h.aspd; h.swingTimer = 0.22; h.angle = Math.atan2(t.y-h.y, t.x-h.x);
        if (Math.random() < t.eva) pushEvent(room, { k: 'txt', x: t.x, y: t.y-30, t: '闪避!', c: '#a9e2ff', s: 13 });
        else {
          const isCrit = Math.random() < h.crit; dealDamage(room, h, t, isCrit ? h.atk*2.35 : h.atk, 'phys', isCrit);
          if (h.bash > 0 && Math.random() < h.bash && t.alive) t.stunTimer = Math.max(t.stunTimer, 0.75);
        }
      }
    }
    for (let i = room.groundLoot.length - 1; i >= 0; i--) {
      const g = room.groundLoot[i]; if (Math.hypot(h.x-g.x, h.y-g.y) > h.radius+26) continue;
      if (g.kind === 'rune') {
        if (g.rune.id === 'regen') { const heal = Math.round(h.maxHp*0.55); h.hp = Math.min(h.maxHp, h.hp+heal); pushEvent(room, { k: 'txt', x: h.x, y: h.y-34, t: `+${heal}`, c: '#4aff7a', s: 15 }); }
        else if (g.rune.id === 'dd') { h.ddTimer = 8; pushEvent(room, { k: 'txt', x: h.x, y: h.y-34, t: '双倍伤害!', c: '#5ce1ff', s: 15 }); }
        else { h.hasteTimer = 8; pushEvent(room, { k: 'txt', x: h.x, y: h.y-34, t: '急速!', c: '#ff7070', s: 15 }); }
        recalcStats(h); room.groundLoot.splice(i, 1);
      } else if (h.items.length < MAX_INV) {
        h.items.push(g.item); recalcStats(h); pushEvent(room, { k: 'pickup', id: h.id, name: h.name, item: g.item }); room.groundLoot.splice(i, 1);
      } else if (h.swapRequested || h.isAI) {
        let wi = 0, wp = Infinity; for (let k=0;k<h.items.length;k++) { const p = evalItemPower(h.items[k]); if (p < wp) { wp=p; wi=k; } }
        if (h.swapRequested || evalItemPower(g.item) > wp + 40) {
          const old = h.items[wi]; h.items[wi] = g.item; g.item = old; recalcStats(h); h.swapRequested = false;
          pushEvent(room, { k: 'pickup', id: h.id, name: h.name, item: h.items[wi] });
        }
      }
    }
    h.swapRequested = false;
  }
}

function broadcastRoom(room, totalOnline) {
  if (room.clients.size === 0) { room.pendingEvents = []; return; }
  const snap = {
    t: 'state',
    roomId: room.id,
    roomHumans: Array.from(room.heroes.values()).filter(h => !h.isAI).length,
    online: totalOnline,
    heroes: Array.from(room.heroes.values()).map(h => ({
      id: h.id, name: h.name, arch: h.arch, isAI: h.isAI,
      x: Math.round(h.x), y: Math.round(h.y), a: Number(h.angle.toFixed(2)),
      hp: Math.round(h.hp), mhp: h.maxHp, atk: h.atk, arm: h.armor,
      spd: h.spd, aspd: Number(h.aspd.toFixed(1)), crit: h.crit, eva: h.eva,
      alive: h.alive, rt: Number(h.respawnTimer.toFixed(1)),
      st: h.stunTimer>0?1:0, sl: h.slowTimer>0?1:0, fr: h.frenzyTimer>0?1:0, sp: h.spinTimer>0?1:0,
      sw: h.swingTimer>0?Number(h.swingTimer.toFixed(2)):0, cs: h.castTimer>0?Number(h.castTimer.toFixed(2)):0,
      hf: h.hitFlash>0?1:0, dd: h.ddTimer>0?1:0, rad: h.radiance>0?1:0,
      k: h.kills, d: h.deaths, sv: Math.floor(h.surviveCur), svb: Math.floor(h.surviveBest),
      items: h.items.map(it => it.id),
    })),
    loot: room.groundLoot.map(g => g.kind === 'rune'
      ? { id: g.id, k: 'r', rid: g.rune.id, x: Math.round(g.x), y: Math.round(g.y) }
      : { id: g.id, k: 'i', iid: g.item.id, x: Math.round(g.x), y: Math.round(g.y) }),
    proj: room.projectiles.map(p => ({ k: p.kind, oid: p.ownerId, x: Math.round(p.x), y: Math.round(p.y), vx: Math.round(p.vx), vy: Math.round(p.vy), r: p.r, c: p.color })),
    zones: room.zones.map(z => ({ k: z.kind, x: z.x, y: z.y, x1: z.x1, y1: z.y1, x2: z.x2, y2: z.y2, ang: z.ang, r: z.r, c: z.color, l: Number(z.life.toFixed(2)), ml: z.maxLife })),
    ev: room.pendingEvents,
    lb: leaderboard,
  };
  room.pendingEvents = [];
  const raw = encodeWsFrame(JSON.stringify(snap));
  for (const ws of room.clients) {
    if (ws.destroyed || !ws.writable) { room.clients.delete(ws); continue; }
    try { ws.write(raw); } catch (e) {}
  }
}

// Create initial Room 1
createRoom();

// 30 Hz simulation loop across all active rooms
setInterval(() => {
  const totalOnline = countTotalHumans();
  for (const room of Array.from(rooms.values())) {
    stepRoom(room, 1 / 30);
    broadcastRoom(room, totalOnline);
    // Clean up empty extra rooms (always keep at least 1 room)
    if (rooms.size > 1 && room.clients.size === 0 && Array.from(room.heroes.values()).every(h => h.isAI)) {
      rooms.delete(room.id);
    }
  }
  lbSaveTimer -= 1 / 30;
  if (lbSaveTimer <= 0) { lbSaveTimer = 10; saveLeaderboard(); saveStats(); }
}, 33);

// ==================== RFC 6455 WEBSOCKET SERVER ====================
const wsClients = new Set();
function encodeWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0x81, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payload]);
}
function sendWs(ws, obj) {
  if (!ws || ws.destroyed || !ws.writable) return;
  try { ws.write(encodeWsFrame(JSON.stringify(obj))); } catch (e) {}
}
function parseWsFrames(ws, state, chunk) {
  state.buf = Buffer.concat([state.buf, chunk]);
  while (state.buf.length >= 2) {
    const b0 = state.buf[0], b1 = state.buf[1];
    const opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f, off = 2;
    if (len === 126) { if (state.buf.length < 4) return; len = state.buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (state.buf.length < 10) return; len = Number(state.buf.readBigUInt64BE(2)); off = 10; }
    const maskLen = masked ? 4 : 0;
    if (state.buf.length < off + maskLen + len) return;
    let payload = state.buf.subarray(off + maskLen, off + maskLen + len);
    if (masked) { const mask = state.buf.subarray(off, off + 4); payload = Buffer.from(payload); for (let i=0;i<len;i++) payload[i] ^= mask[i & 3]; }
    state.buf = state.buf.subarray(off + maskLen + len);
    if (opcode === 0x08) { ws.end(); return; }
    if (opcode === 0x09) { try { ws.write(Buffer.from([0x8a, 0x00])); } catch (e) {} continue; }
    if (opcode === 0x01) { try { handleClientMsg(ws, JSON.parse(payload.toString('utf8'))); } catch (e) {} }
  }
}

function handleClientMsg(ws, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'join') {
    const name = String(msg.name || '').trim().slice(0, 16);
    if (!name) { sendWs(ws, { t: 'joinError', msg: '请输入玩家昵称！' }); return; }
    if (isNameTakenOnline(name, ws.heroId)) {
      sendWs(ws, { t: 'joinError', msg: `昵称「${name}」已被在线玩家占用，请换一个！` }); return;
    }
    const roomOrErr = getOrCreateJoinRoom(msg.roomCode);
    if (roomOrErr && roomOrErr.error) {
      sendWs(ws, { t: 'joinError', msg: roomOrErr.error }); return;
    }
    if (ws.room && ws.heroId) { ws.room.heroes.delete(ws.heroId); ws.room.clients.delete(ws); }
    const room = roomOrErr;
    const id = nextId('u');
    ws.room = room; ws.heroId = id;
    room.clients.add(ws);
    const h = createHero(room, { id, name, arch: msg.arch, isAI: false, ws, skills: msg.skills });
    recordPlayerJoin(h.name, room.id);
    sendWs(ws, { t: 'welcome', id: h.id, name: h.name, roomId: room.id, skills: h.skills, arch: h.arch });
    ensureRoomPopulation(room);
    return;
  }
  const room = ws.room;
  const h = room && ws.heroId ? room.heroes.get(ws.heroId) : null;
  if (!room || !h) return;

  if (msg.t === 'move') {
    h.targetEnemyId = null; h.moveX = 0; h.moveY = 0;
    h.targetX = clamp(Number(msg.x) || 0, 40, WORLD_W - 40); h.targetY = clamp(Number(msg.y) || 0, 40, WORLD_H - 40); h.hasMoveTarget = true;
  } else if (msg.t === 'target') {
    h.targetEnemyId = msg.id || null; h.hasMoveTarget = false; h.moveX = 0; h.moveY = 0;
  } else if (msg.t === 'wasd') {
    h.moveX = Number(msg.x) || 0; h.moveY = Number(msg.y) || 0;
    if (h.moveX || h.moveY) { h.hasMoveTarget = false; h.targetEnemyId = null; }
  } else if (msg.t === 'cast' && h.alive && h.stunTimer <= 0 && !h.chronoFrozen) {
    // 90ms anti-spam guard: still feels instant 0CD to humans, blocks scripts/macros!
    const now = Date.now();
    if (now - h.lastCastMs < CAST_MIN_INTERVAL_MS) return;
    h.lastCastMs = now;
    const sk = h.skills[Number(msg.idx)];
    if (sk) castSkillById(room, h, sk, Number(msg.x) || h.x, Number(msg.y) || h.y);
  } else if (msg.t === 'swap') { h.swapRequested = true; }
  else if (msg.t === 'hero' && HERO_IDS.includes(msg.arch)) { h.arch = msg.arch; }
  else if (msg.t === 'reroll') { h.skills = rollSkillIds(); sendWs(ws, { t: 'skills', skills: h.skills }); }
}

setInterval(() => {
  const ping = Buffer.from([0x89, 0x00]);
  for (const ws of wsClients) {
    if (ws.destroyed || !ws.writable) { wsClients.delete(ws); continue; }
    try { ws.write(ping); } catch (e) {}
  }
}, 25000);

// ==================== HTTP SERVER ====================
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, online: countTotalHumans(), rooms: rooms.size }));
    return;
  }
  if (urlPath === '/api/stats') {
    const curOnline = countTotalHumans();
    if (curOnline > (stats.peakOnline || 0)) stats.peakOnline = curOnline;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      online: curOnline,
      rooms: rooms.size,
      pv: stats.pv,
      totalJoins: stats.totalJoins,
      uniquePlayers: stats.uniqueNames.length,
      peakOnline: stats.peakOnline,
      startedAt: stats.startedAt,
      recentJoins: stats.recentJoins,
      leaderboard,
    }));
    return;
  }
  if (urlPath === '/stats') {
    const curOnline = countTotalHumans();
    if (curOnline > (stats.peakOnline || 0)) stats.peakOnline = curOnline;
    const rows = (stats.recentJoins || []).map(j =>
      `<tr><td>${String(j.name).replace(/[<>&]/g,'')}</td><td>#${String(j.roomId).replace(/[<>&]/g,'')}</td><td>${new Date(j.ts).toLocaleString('zh-CN',{hour12:false})}</td></tr>`
    ).join('') || '<tr><td colspan="3" style="opacity:.6;text-align:center;">暂无记录</td></tr>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DotA OMG 访问统计</title>
<style>body{background:#12100c;color:#f3e6c2;font-family:"Microsoft YaHei",system-ui,sans-serif;max-width:680px;margin:28px auto;padding:0 16px}
h1{color:#ffd970;margin-bottom:6px}.sub{color:#a89b7a;font-size:12px;margin-bottom:18px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:20px}
.card{background:#1f1a12;border:1px solid #6e5730;border-radius:8px;padding:12px;text-align:center}
.num{font-size:28px;font-weight:900;color:#6ef28d}.lbl{font-size:12px;color:#cbb88f;margin-top:4px}
table{width:100%;border-collapse:collapse;background:#1a160f;border:1px solid #594626;border-radius:8px;overflow:hidden;font-size:13px}
th,td{padding:8px 10px;border-bottom:1px solid #2e2517;text-align:left}th{color:#ffd970;background:#261f14}
a{color:#7cdfff}</style></head><body>
<h1>📊 DotA OMG 实时统计</h1>
<div class="sub">统计起点：${new Date(stats.startedAt).toLocaleString('zh-CN',{hour12:false})} ｜ <a href="/">返回游戏</a> ｜ <a href="/api/stats">JSON接口</a></div>
<div class="grid">
  <div class="card"><div class="num">${stats.pv}</div><div class="lbl">页面访问 (PV)</div></div>
  <div class="card"><div class="num">${stats.totalJoins}</div><div class="lbl">开局人次</div></div>
  <div class="card"><div class="num">${stats.uniqueNames.length}</div><div class="lbl">独立玩家昵称</div></div>
  <div class="card"><div class="num">${curOnline}</div><div class="lbl">当前在线</div></div>
  <div class="card"><div class="num">${stats.peakOnline}</div><div class="lbl">最高同时在线</div></div>
  <div class="card"><div class="num">${rooms.size}</div><div class="lbl">活跃房间数</div></div>
</div>
<h3>最近进入的玩家</h3>
<table><tr><th>昵称</th><th>房间</th><th>时间</th></tr>${rows}</table>
<p class="sub" style="margin-top:14px;">提示：Render 免费实例休眠重启或重新部署时会重置本地 stats.json / leaderboard.json。</p>
</body></html>`);
    return;
  }
  if (urlPath === '/api/leaderboard') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(leaderboard));
    return;
  }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel === 'index.html') recordPageView();
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});

server.on('upgrade', (req, socket) => {
  if ((req.url || '').split('?')[0] !== '/ws') { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key']; if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '\r\n'].join('\r\n'));
  socket.setNoDelay(true);
  socket.heroId = null;
  // Spectate room 1 until user enters a nickname
  const specRoom = getDefaultSpectateRoom();
  socket.room = specRoom;
  specRoom.clients.add(socket);
  wsClients.add(socket);
  const state = { buf: Buffer.alloc(0) };
  socket.on('data', chunk => parseWsFrames(socket, state, chunk));
  const cleanup = () => {
    wsClients.delete(socket);
    if (socket.room) socket.room.clients.delete(socket);
    if (socket.room && socket.heroId) {
      const h = socket.room.heroes.get(socket.heroId);
      if (h && !h.isAI) {
        recordKillScore(h.name, h.kills);
        recordSurvivalScore(h.name, Math.max(h.surviveCur, h.surviveBest));
        saveLeaderboard();
      }
      socket.room.heroes.delete(socket.heroId);
      ensureRoomPopulation(socket.room);
      socket.heroId = null;
    }
  };
  socket.on('close', cleanup); socket.on('error', cleanup);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DotA OMG Online (Auto-Room + Anti-Spam) running at http://localhost:${PORT}`);
});
