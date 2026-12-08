// Roots of Rome — classroom server
// Plain Node.js (no npm packages needed). Start with:  node server.js
// Settings (optional environment variables):
//   PORT              port to listen on (Render sets this for you)
//   TEACHER_PASSWORD  if set, teachers must enter it to create a class
//   DATA_DIR          folder for the save file (default ./data)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD || '';
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'classes.json');
const WATER_PER_STUDENT = 18;          // right answers per student that fill the class aqueduct
const KEEP_DAYS = 30;                  // classes older than this are removed
const ACTIVE_MS = 25000;               // a student counts as "online" if seen in the last 25 s

const ROLES = {
  senator: 'Senator', merchant: 'Merchant', legionary: 'Legionary', priest: 'Priest',
  scribe: 'Scribe', engineer: 'Engineer', baker: 'Baker', charioteer: 'Charioteer'
};
const CLASS_OF = {
  senator: 'Patrician', merchant: 'Equestrian', legionary: 'Plebeian', priest: 'Patrician',
  scribe: 'Plebeian (freedman)', engineer: 'Plebeian', baker: 'Plebeian', charioteer: 'Freedman'
};
const PLACES = {
  forum: 'the Forum', curia: 'the Senate House', market: "Trajan's Market", colosseum: 'the Colosseum',
  baths: 'the Baths of Trajan', temple: 'the Temple of Saturn', harbor: 'the Harbor at Ostia', library: 'the Library'
};
const ROOT_LABEL = {
  aqua: 'aqua (water)', aud: 'aud (hear)', civ: 'civ (citizen)', cred: 'cred (believe)', dict: 'dict (say)',
  duct: 'duc/duct (lead)', fac: 'fac/fact (make)', ject: 'ject (throw)', jud: 'jud/jus (law, judge)',
  manu: 'man/manu (hand)', mar: 'mar (sea)', mit: 'mit/miss (send)', mort: 'mort (death)', ped: 'ped (foot)',
  pop: 'pop/pub (people)', port: 'port (carry)', rupt: 'rupt (break)', scrib: 'scrib/script (write)',
  spect: 'spect (look)', struct: 'struct (build)', temp: 'temp (time)', terr: 'terr (earth, land)',
  tract: 'tract (pull)', ven: 'ven/vent (come)', vid: 'vid/vis (see)', voc: 'voc/vok (voice, call)'
};
const MILESTONE_MSG = {
  1: '💧 Class Aqueduct 25%! Water trickles back into the Forum fountains.',
  2: '💧 Class Aqueduct 50%! The Baths of Trajan are filling up again.',
  3: '💧 Class Aqueduct 75%! Water reaches the bakeries and homes of the Subura.',
  4: '🌊 Class Aqueduct 100%! The aqueduct is full. The class saved Rome!'
};

// ---------- storage ----------
let classes = {};
try { classes = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) || {}; } catch (e) { classes = {}; }
let dirty = false;
function markDirty() { dirty = true; }
setInterval(() => {
  const cutoff = Date.now() - KEEP_DAYS * 864e5;
  for (const c of Object.keys(classes)) if (classes[c].created < cutoff) { delete classes[c]; dirty = true; }
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(classes));
    fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
  } catch (e) { console.error('Could not save data:', e.message); }
}, 5000);

// ---------- helpers ----------
const sendJSON = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const readBody = req => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', c => { size += c.length; if (size > 300000) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});
const cleanName = s => String(s || '').replace(/[<>"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
const newId = () => crypto.randomBytes(9).toString('base64url');
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let t = 0; t < 1000; t++) {
    let c = ''; for (let i = 0; i < 4; i++) c += A[crypto.randomInt(A.length)];
    if (!classes[c]) return c;
  }
  return newId().slice(0, 6).toUpperCase();
}
const active = p => Date.now() - (p.lastSeen || 0) < ACTIVE_MS;
const players = c => Object.values(c.players);
function waterPct(c) {
  const list = players(c);
  const n = Math.max(1, list.length);
  const filled = list.reduce((t, p) => t + ((p.state && p.state.correct) || 0) + 0.5 * ((p.state && p.state.forgeRight) || 0), 0);
  return Math.min(100, Math.round(filled / (n * WATER_PER_STUDENT) * 100));
}
const LAUREL_NAMES = new Set(['Root Scholar', 'Grammaticus', 'Codex Complete', 'On Fire', 'Friend of Rome', 'Top of the Career', 'Master of a Skill', 'Champion Charioteer', 'Stone Seeker', 'Domus Deluxe', 'Saturnalia Expert']);
function rootStats(c) {
  const rs = {};
  for (const p of players(c)) {
    const s = p.state || {};
    for (const [k, v] of Object.entries(s.rightR || {})) if (ROOT_LABEL[k]) (rs[k] || (rs[k] = { right: 0, wrong: 0 })).right += +v || 0;
    for (const [k, v] of Object.entries(s.missed || {})) if (ROOT_LABEL[k]) (rs[k] || (rs[k] = { right: 0, wrong: 0 })).wrong += +v || 0;
  }
  return rs;
}
// ---------- self-healing after a server restart ----------
// Free hosting can restart the server and wipe its memory. Students' browsers keep their full progress,
// and the teacher's browser keeps the class key, so a lost class is rebuilt as people reconnect.
function newClass(code, extra) {
  return Object.assign({ code, key: null, period: 'Class', teacher: '', created: Date.now(), players: {}, feed: [], milestone: 0, need: 5,
    paused: false, quizNow: false, locked: false, leaderboard: false, ended: false, focus: [], mute: false, nofest: false, round: 1 }, extra || {});
}
function cleanFocus(a) { return Array.isArray(a) ? [...new Set(a.map(String).filter(k => ROOT_LABEL[k]))].slice(0, 8) : [];
}
const validState = st => st && typeof st === 'object' && ROLES[st.role] && cleanName(st.name);
function ensureClass(code, st) {
  code = String(code || '').trim().toUpperCase();
  if (classes[code]) return classes[code];
  if (!/^[A-Z0-9]{4,6}$/.test(code) || !validState(st)) return null;
  classes[code] = newClass(code, { period: cleanName(st.period) || 'Class', restored: true, round: Math.max(1, +st.round || 1) });
  pushFeed(classes[code], '🔄 The class server restarted. Progress is being restored as students reconnect.');
  markDirty();
  return classes[code];
}
function ensurePlayer(c, id, st) {
  if (c.players[id]) return c.players[id];
  if (!id || typeof id !== 'string' || id.length > 40 || !validState(st)) return null;
  const p = { id, name: cleanName(st.name), role: st.role, joined: Date.now(), lastSeen: Date.now(), state: st };
  c.players[id] = p; c.round = Math.max(c.round || 1, +st.round || 1);
  c.milestone = Math.max(c.milestone || 0, Math.floor(waterPct(c) / 25)); // no repeat announcements
  markDirty();
  return p;
}
function pushFeed(c, msg) { c.feed.push({ t: Date.now(), msg }); if (c.feed.length > 40) c.feed.splice(0, c.feed.length - 40); }
function checkMilestone(c) {
  const m = Math.floor(waterPct(c) / 25);
  if (m > (c.milestone || 0)) { c.milestone = m; pushFeed(c, MILESTONE_MSG[m]); }
}
function balancedRole(c) {
  const count = {}; Object.keys(ROLES).forEach(r => count[r] = 0);
  players(c).forEach(p => { if (count[p.role] !== undefined) count[p.role]++; });
  const min = Math.min(...Object.values(count));
  const options = Object.keys(count).filter(r => count[r] === min);
  return options[crypto.randomInt(options.length)];
}
function placeOf(p) {
  const s = p.state || {};
  if (s.phase === 'loc') return s.loc;
  if (s.phase === 'finale') return 'finale';
  if (s.phase === 'forge') return 'forge';
  return s.phase || 'role';
}
function placeLabel(p) {
  const s = p.state || {};
  switch (s.phase) {
    case 'loc': return PLACES[s.loc] ? PLACES[s.loc].replace(/^the /, '') : s.loc;
    case 'prologue': return 'Opening scene';
    case 'map': return 'Exploring' + (s.areaName ? ' · ' + String(s.areaName).replace(/[<>]/g, '').slice(0, 30) : '');
    case 'forge': return 'Word Forge';
    case 'finale': return 'Aqueduct Source (finale)';
    case 'ending': return 'Story complete';
    case 'quiz': return 'Final Exam';
    case 'results': return 'Finished';
    default: return 'Choosing role';
  }
}
// every root answer in the game (story, life in Rome, races, exam), and roots mastered (the game's ★★★)
function allAnswers(s) {
  const R = s.rightR || {}, W = s.missed || {}, num = v => (typeof v === 'number' && isFinite(v) ? v : 0);
  const right = Object.values(R).reduce((t, v) => t + num(v), 0), wrong = Object.values(W).reduce((t, v) => t + num(v), 0);
  const mastered = Object.keys(s.roots || {}).filter(k => num(R[k]) >= 4 && num(R[k]) >= 2 * num(W[k])).length;
  return { allRight: right, allWrong: wrong, mastered };
}
// a fresh start keeps a short record of earlier rounds for the teacher
function archive(c, p) {
  if (!p.state || !(p.state.attempts || p.state.quiz)) { p.state = null; return; }
  const s = summary(p); p.past = Array.isArray(p.past) ? p.past : [];
  p.past.push({ round: +p.state.round || 1, role: s.role, correct: s.correct, attempts: s.attempts, quiz: s.quiz, roots: s.roots, mastered: s.mastered, at: Date.now() });
  if (p.past.length > 10) p.past.shift(); p.state = null;
}
function newRound(c) {
  c.round = (c.round || 1) + 1; c.ended = false; c.paused = false; c.quizNow = false; c.milestone = 0; c.race = null;
  for (const p of players(c)) { archive(c, p); p.role = balancedRole(c); }
  pushFeed(c, `🔄 Round ${c.round} begins! Everyone starts fresh with a new role. Bona fortuna!`);
}
function summary(p) {
  const s = p.state || {};
  const q = s.quiz && s.quiz.done ? { score: s.quiz.score, total: s.quiz.qs ? s.quiz.qs.length : 10 } : null;
  const missed = Object.entries(s.missed || {}).sort((a, b) => b[1] - a[1]).map(([k]) => ROOT_LABEL[k] || k);
  return {
    id: p.id, name: p.name, role: ROLES[p.role] || p.role, cls: CLASS_OF[p.role] || '',
    where: placeLabel(p), active: active(p), lastSeen: p.lastSeen,
    correct: s.correct || 0, attempts: s.attempts || 0, fama: s.fama || 0, denarii: s.denarii || 0,
    tesserae: (s.tesserae || []).length, roots: Object.keys(s.roots || {}).length,
    life: { day: s.day || 1, jobs: s.jobs || 0, chats: s.chats || 0, friends: Object.values(s.friends || {}).filter(v => v >= 30).length, wishes: (s.wishes || []).filter(w => w.done).length, races: (s.raceStats && +s.raceStats.run) || 0, wins: (s.raceStats && +s.raceStats.wins) || 0, stones: Object.keys(s.stones || {}).length, laurels: Array.isArray(s.laurels) ? s.laurels.length : 0 },
    forge: s.forgeRight || 0, hints: s.hints || 0, quiz: q, finished: !!s.finished, done: s.phase === 'results',
    missed, ...allAnswers(s), past: Array.isArray(p.past) ? p.past : []
  };
}
function studentView(c, p) {
  const here = []; const crowd = {};
  const mine = placeOf(p);
  for (const o of players(c)) {
    if (!active(o)) continue;
    const pl = placeOf(o);
    if (PLACES[pl]) crowd[pl] = (crowd[pl] || 0) + 1;
    if (o.id !== p.id && pl === mine && (PLACES[pl] || pl === 'finale')) here.push(`${o.name} (${ROLES[o.role]})`);
  }
  const view = {
    water: waterPct(c), milestone: c.milestone || 0, feed: c.feed.slice(-6), here: here.slice(0, 8), crowd,
    paused: !!c.paused, quizNow: !!c.quizNow, ended: !!c.ended, need: c.need || 5, period: c.period, focus: c.focus || [], mute: !!c.mute, nofest: !!c.nofest, round: c.round || 1
  };
  if (c.leaderboard) {
    view.leaderboard = players(c).map(o => ({ name: o.name, role: ROLES[o.role], fama: (o.state && o.state.fama) || 0 }))
      .sort((a, b) => b.fama - a.fama).slice(0, 5);
  }
  return view;
}
function dashboard(c) {
  const list = players(c).map(summary).sort((a, b) => a.name.localeCompare(b.name));
  const roots = Object.entries(rootStats(c)).map(([k, v]) => ({
    k, root: ROOT_LABEL[k] || k, right: v.right, wrong: v.wrong, pct: Math.round(v.wrong / Math.max(1, v.right + v.wrong) * 100)
  })).sort((a, b) => b.pct - a.pct || b.wrong - a.wrong);
  return {
    code: c.code, period: c.period, teacher: c.teacher, created: c.created,
    settings: { paused: !!c.paused, quizNow: !!c.quizNow, locked: !!c.locked, leaderboard: !!c.leaderboard, need: c.need || 5, ended: !!c.ended, focus: c.focus || [], mute: !!c.mute, nofest: !!c.nofest, round: c.round || 1 },
    allRoots: Object.entries(ROOT_LABEL).map(([k, label]) => ({ k, label })),
    water: waterPct(c), milestone: c.milestone || 0, players: list, roots, feed: c.feed.slice(-25)
  };
}
function csvCell(v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function toCSV(c) {
  const head = ['Name', 'Role', 'Social class', 'Class period', 'Story correct', 'Story attempts', 'Story accuracy %', 'Final exam score',
    'Final exam total', 'Tesserae', 'Roots discovered (of 26)', 'Words forged', 'Hints used', 'Fama', 'Denarii', 'Finished story', 'Roots to review', 'Last seen',
    'All root answers right', 'All root answers missed', 'Overall accuracy %', 'Roots mastered (of 26)', 'Laurels (of 11)', 'Chariot races won', 'Round', 'Earlier rounds'];
  const rows = players(c).map(summary).sort((a, b) => a.name.localeCompare(b.name)).map(s => [
    s.name, s.role, s.cls, c.period, s.correct, s.attempts, s.attempts ? Math.round(s.correct / s.attempts * 100) : '',
    s.quiz ? s.quiz.score : '', s.quiz ? s.quiz.total : '', s.tesserae, s.roots, s.forge, s.hints, s.fama, s.denarii,
    s.finished ? 'yes' : 'no', s.missed.join('; '), s.lastSeen ? new Date(s.lastSeen).toLocaleString('en-US') : '',
    s.allRight, s.allWrong, s.allRight + s.allWrong ? Math.round(s.allRight / (s.allRight + s.allWrong) * 100) : '', s.mastered, s.life.laurels, s.life.wins,
    c.round || 1, (s.past || []).map(r => `Round ${r.round} (${r.role}): ${r.correct}/${r.attempts} correct${r.quiz ? `, exam ${r.quiz.score}/${r.quiz.total}` : ''}`).join('; ')
  ]);
  return [head].concat(rows).map(r => r.map(csvCell).join(',')).join('\r\n');
}
function teacherClass(code, key) {
  const c = classes[String(code || '').toUpperCase()];
  if (!c) return { err: [404, 'Class not found'] };
  if (!c.key) return { err: [404, 'Class needs restoring'] };
  if (!key || key !== c.key) return { err: [403, 'Wrong teacher key'] };
  return { c };
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  if (parts[1] === 'ping') return sendJSON(res, 200, { ok: true, game: 'roots-of-rome', needPassword: !!TEACHER_PASSWORD });

  // Teacher: create class
  if (parts[1] === 'class' && parts.length === 2 && method === 'POST') {
    const b = await readBody(req);
    if (b.restore && typeof b.restore === 'object') {
      const r = b.restore, rc = String(r.code || '').toUpperCase();
      if (!/^[A-Z0-9]{4,6}$/.test(rc) || !r.key || String(r.key).length > 40) return sendJSON(res, 400, { error: 'Bad restore request' });
      let c = classes[rc];
      if (c && c.key && c.key !== r.key) return sendJSON(res, 403, { error: 'Wrong teacher key' });
      if (!c) { c = classes[rc] = newClass(rc, { restored: true }); pushFeed(c, '🔄 The class server restarted. Progress is being restored as students reconnect.'); }
      c.key = String(r.key);
      if (r.period && (!c.period || c.period === 'Class' || c.restored)) c.period = cleanName(r.period);
      if (r.teacher) c.teacher = cleanName(r.teacher);
      if (Array.isArray(r.focus) && !(c.focus || []).length) c.focus = cleanFocus(r.focus);
      markDirty();
      return sendJSON(res, 200, { code: c.code, key: c.key, period: c.period, restored: true });
    }
    if (TEACHER_PASSWORD && b.password !== TEACHER_PASSWORD) return sendJSON(res, 403, { error: 'Wrong teacher password' });
    const code = newCode();
    classes[code] = newClass(code, { key: newId(), period: cleanName(b.period) || 'Class', teacher: cleanName(b.teacher) });
    pushFeed(classes[code], `📜 Class ${classes[code].period} is open. Welcome to Rome!`);
    markDirty();
    return sendJSON(res, 200, { code, key: classes[code].key, period: classes[code].period });
  }

  // Teacher: dashboard / control / csv
  if (parts[1] === 'class' && parts[2]) {
    const key = url.searchParams.get('key');
    if (parts[3] === 'dash' && method === 'GET') {
      const { c, err } = teacherClass(parts[2], key); if (err) return sendJSON(res, err[0], { error: err[1] });
      return sendJSON(res, 200, dashboard(c));
    }
    if (parts[3] === 'csv' && method === 'GET') {
      const { c, err } = teacherClass(parts[2], key); if (err) return sendJSON(res, err[0], { error: err[1] });
      const name = `roots-of-rome-${c.period.replace(/[^\w-]+/g, '_')}-${c.code}.csv`;
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
      return res.end('﻿' + toCSV(c));
    }
    if (parts[3] === 'control' && method === 'POST') {
      const b = await readBody(req);
      const { c, err } = teacherClass(parts[2], b.key); if (err) return sendJSON(res, err[0], { error: err[1] });
      const v = b.value;
      switch (b.action) {
        case 'pause': c.paused = !!v; break;
        case 'mute': c.mute = !!v; break;
        case 'nofest': c.nofest = !!v; break;
        case 'quizNow': c.quizNow = !!v; if (v) pushFeed(c, '📝 Your teacher opened the Final Exam for everyone.'); break;
        case 'lock': c.locked = !!v; break;
        case 'leaderboard': c.leaderboard = !!v; break;
        case 'need': c.need = Math.max(1, Math.min(8, parseInt(v, 10) || 5)); break;
        case 'end': c.ended = true; c.paused = false; break;
        case 'newround': newRound(c); break;
        case 'reopen': c.ended = false; break;
        case 'kick': delete c.players[v]; break;
        case 'focus': { c.focus = cleanFocus(v); const last = c.feed[c.feed.length - 1]; if (last && String(last.msg).startsWith('🎯')) c.feed.pop(); if (c.focus.length) pushFeed(c, `🎯 Your teacher picked this week's focus roots: ${c.focus.map(k => ROOT_LABEL[k]).join(', ')}`); break; }
        default: return sendJSON(res, 400, { error: 'Unknown action' });
      }
      markDirty();
      return sendJSON(res, 200, dashboard(c));
    }
  }

  // Student: join (or rejoin)
  if (parts[1] === 'join' && method === 'POST') {
    const b = await readBody(req);
    const c = classes[String(b.code || '').trim().toUpperCase()] || (b.id ? ensureClass(b.code, b.state) : null);
    if (!c) return sendJSON(res, 404, { error: 'No class with that code. Check with your teacher.' });
    const name = cleanName(b.name);
    if (!name) return sendJSON(res, 400, { error: 'Please type your name.' });
    let p = b.id && (c.players[b.id] || ensurePlayer(c, b.id, b.state));
    if (!p) {
      // Same name, not currently playing: treat as the same student on a new computer
      p = players(c).find(o => o.name.toLowerCase() === name.toLowerCase() && !active(o));
    }
    if (b.fresh) {
      if (c.ended) return sendJSON(res, 404, { error: 'This class has ended. Ask your teacher for a new class code.' });
      if (p) { archive(c, p); p.role = balancedRole(c); pushFeed(c, `🔄 ${p.name} started a new game as ${/^[AEIOU]/i.test(ROLES[p.role]) ? 'an' : 'a'} ${ROLES[p.role]}.`); markDirty(); }
    }
    if (!p) {
      if (c.ended) return sendJSON(res, 404, { error: 'This class has ended.' });
      if (c.locked) return sendJSON(res, 403, { error: 'Your teacher has locked this class. Ask them to unlock it.' });
      let finalName = name, n = 2;
      while (players(c).some(o => o.name.toLowerCase() === finalName.toLowerCase())) finalName = `${name} ${n++}`;
      p = { id: newId(), name: finalName, role: balancedRole(c), joined: Date.now(), lastSeen: Date.now(), state: null };
      c.players[p.id] = p;
      pushFeed(c, `👋 ${p.name} arrived in Rome as ${/^[AEIOU]/i.test(ROLES[p.role]) ? 'an' : 'a'} ${ROLES[p.role]}.`);
      markDirty();
    }
    p.lastSeen = Date.now();
    return sendJSON(res, 200, { id: p.id, name: p.name, role: p.role, code: c.code, period: c.period, need: c.need || 5, state: p.state, round: c.round || 1, ended: !!c.ended });
  }

  // Student: 3D position (shared live so classmates see each other walking around Rome)
  if (parts[1] === 'pos' && method === 'POST') {
    const b = await readBody(req);
    const c = classes[String(b.code || '').toUpperCase()];
    const p = c && c.players[b.id];
    if (!c || !p) return sendJSON(res, 404, { error: 'Not found' });
    const num = (v, lo, hi) => Math.max(lo, Math.min(hi, +v || 0));
    p.pos = { x: num(b.x, -500, 500), z: num(b.z, -500, 500), ry: num(b.ry, -1000, 1000), t: Date.now() };
    p.lastSeen = Date.now();
    const now = Date.now(), out = [];
    for (const o of players(c)) if (o.id !== p.id && o.pos && now - o.pos.t < 8000) out.push({ id: o.id, name: o.name, role: o.role, x: o.pos.x, z: o.pos.z, ry: o.pos.ry });
    return sendJSON(res, 200, { others: out });
  }

  // Student: chariot races at the Circus Maximus (one race at a time per class; up to 4 racers)
  if (parts[1] === 'race' && method === 'POST') {
    const b = await readBody(req);
    const c = classes[String(b.code || '').toUpperCase()];
    const p = c && c.players[b.id];
    if (!c || !p) return sendJSON(res, 404, { error: 'Not found' });
    p.lastSeen = Date.now();
    const now = Date.now(), FACS = ['red', 'blue', 'green', 'white'];
    let r = c.race;
    const view = () => ({ rid: r.rid, now, startAt: r.startAt, seed: r.seed, done: !!r.done,
      racers: Object.entries(r.racers).map(([id, o]) => ({ id, name: o.name, fac: o.fac, d: o.d, lane: o.lane, fin: o.fin, dnf: !!o.dnf })) });
    const finishIfDone = () => {
      const list = Object.values(r.racers);
      if (!r.done && list.length && (list.every(o => o.fin != null || o.dnf) || now > r.startAt + 150000)) {
        r.done = true;
        const ranked = list.filter(o => o.fin != null).sort((a, b2) => a.fin - b2.fin);
        if (ranked.length) pushFeed(c, `🏁 Chariot race at the Circus Maximus! Winner: ${ranked[0].name} (${(ranked[0].fin / 1000).toFixed(1)} s)` + (ranked.length > 1 ? `, then ${ranked.slice(1).map(o => o.name).join(', ')}` : ''));
      }
    };
    if (parts[2] === 'join') {
      if (r && !r.done && now > r.startAt + 150000) finishIfDone();
      if (!r || r.done) r = c.race = { rid: Math.random().toString(36).slice(2, 9), startAt: now + 15000, seed: Math.floor(Math.random() * 1e6), racers: {}, done: false };
      if (r.racers[p.id]) return sendJSON(res, 200, view());
      if (now >= r.startAt - 3000) return sendJSON(res, 200, { busy: true, wait: Math.max(5, Math.round((r.startAt + 75000 - now) / 1000)) });
      const n = Object.keys(r.racers).length; if (n >= 4) return sendJSON(res, 200, { busy: true, wait: Math.max(5, Math.round((r.startAt + 75000 - now) / 1000)) });
      r.racers[p.id] = { name: p.name, fac: FACS[n], d: 0, lane: 1, fin: null };
      if (n === 0) pushFeed(c, `🏇 ${p.name} is waiting at the Circus Maximus starting gates. Join the chariot race!`);
      if (n + 1 >= 4) r.startAt = Math.min(r.startAt, now + 4000);
      return sendJSON(res, 200, view());
    }
    if (!r || r.rid !== b.rid || !r.racers[p.id]) return sendJSON(res, 200, { gone: true });
    const me = r.racers[p.id];
    if (parts[2] === 'leave') { if (now < r.startAt) delete r.racers[p.id]; else if (me.fin == null) me.dnf = true; finishIfDone(); return sendJSON(res, 200, { ok: true }); }
    if (parts[2] === 'pos') {
      me.d = Math.max(0, Math.min(5000, +b.d || 0)); me.lane = Math.max(0, Math.min(2, +b.lane || 0));
      if (b.fin != null && me.fin == null && now >= r.startAt) me.fin = Math.max(1000, Math.min(600000, +b.fin || 0));
      finishIfDone();
      return sendJSON(res, 200, view());
    }
    return sendJSON(res, 404, { error: 'Not found' });
  }

  // Student: progress + live info
  if (parts[1] === 'progress' && method === 'POST') {
    const b = await readBody(req);
    const c = classes[String(b.code || '').toUpperCase()] || ensureClass(b.code, b.state);
    const p = c && (c.players[b.id] || ensurePlayer(c, b.id, b.state));
    if (!c || !p) return sendJSON(res, 404, { error: 'Not found' });
    p.lastSeen = Date.now();
    const stale = b.state && typeof b.state === 'object' && (+b.state.round || 1) < (c.round || 1);
    if (b.state && typeof b.state === 'object' && !stale) { b.state.role = p.role; b.state.name = p.name; p.state = b.state; }
    const roleName = ROLES[p.role];
    for (const ev of !stale && Array.isArray(b.events) ? b.events.slice(0, 50) : []) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.t === 'done' && PLACES[ev.loc]) {
        pushFeed(c, `🧩 ${p.name} the ${roleName} earned a tessera at ${PLACES[ev.loc]}.`);
      } else if (ev.t === 'forge' && ev.ok) {
        if (Math.random() < 0.5) pushFeed(c, `⚒️ ${p.name} forged the word ${String(ev.w || '').toUpperCase().slice(0, 20)}.`);
      } else if (ev.t === 'finale') {
        pushFeed(c, `⛰️ ${p.name} the ${roleName} caught the water thief at the aqueduct source!`);
      } else if (ev.t === 'laurel' && LAUREL_NAMES.has(ev.w)) {
        pushFeed(c, `🏅 ${p.name} earned the laurel “${ev.w}”!`);
      } else if (ev.t === 'quiz') {
        pushFeed(c, `📝 ${p.name} finished the Final Exam.`);
      }
    }
    checkMilestone(c);
    markDirty();
    return sendJSON(res, 200, studentView(c, p));
  }

  return sendJSON(res, 404, { error: 'Unknown API route' });
}

// ---------- static files ----------
// The game finds its files even if the folders got rearranged during upload
// (for example, everything dropped into one folder on GitHub).
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
const PRIVATE = new Set(['server.js', 'package.json', 'package-lock.json', 'render.yaml', 'classes.json', 'classes.json.tmp']);
const fileIndex = new Map();
(function scan(dir, depth) {
  if (depth > 8) return;
  let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const ent of entries) {
    if (ent.name.startsWith('.') || ['node_modules', 'data'].includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) scan(full, depth + 1);
    else if (TYPES[path.extname(ent.name)] && !PRIVATE.has(ent.name)) {
      const prev = fileIndex.get(ent.name);
      if (!prev || (full.startsWith(PUBLIC + path.sep) && !prev.startsWith(PUBLIC + path.sep))) fileIndex.set(ent.name, full);
    }
  }
})(__dirname, 0);
const NEEDED = ['index.html', 'teacher.html'];
const missing = NEEDED.filter(n => !fileIndex.has(n));
console.log(missing.length ? `WARNING: these game files are missing: ${missing.join(', ')}` : `All game files found (${fileIndex.size} files).`);
function findFile(p) {
  const direct = path.normalize(path.join(PUBLIC, p));
  if (direct.startsWith(PUBLIC + path.sep) && fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  return fileIndex.get(path.basename(p)) || null;
}
function helpPage(res, reqPath) {
  const rows = NEEDED.map(n => `<li>${fileIndex.has(n) ? '✅' : '❌'} ${n}</li>`).join('');
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html><meta charset="utf-8"><title>Roots of Rome setup</title><body style="font-family:Georgia,serif;max-width:640px;margin:40px auto;line-height:1.5;padding:0 16px">
<h1>Roots of Rome is running, but some game files are missing</h1><p>The page <code>${String(reqPath).replace(/[<>&]/g, '')}</code> needs files that aren't on this server yet. Here is what the server found:</p><ul>${rows}</ul>
<p><b>To fix it:</b> on GitHub, open your repository, choose <b>Add file → Upload files</b>, and upload the missing files (anywhere in the repository is fine). Render will update by itself in a few minutes.</p></body>`);
}
function serveStatic(req, res, url) {
  let p; try { p = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400); return res.end('Bad address'); }
  if (p === '/' || p === '') p = '/index.html';
  if (p === '/teacher' || p === '/teacher/') p = '/teacher.html';
  if (p.includes('\0')) { res.writeHead(400); return res.end(); }
  const file = findFile(p);
  if (!file) {
    if (path.extname(p) === '.html') return helpPage(res, p);
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found: ' + p);
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found: ' + p); }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
    res.end(data);
  });
}

process.on('uncaughtException', e => console.error('Kept running after an error:', e));
process.on('unhandledRejection', e => console.error('Kept running after an error:', e));
http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { res.writeHead(400); return res.end('Bad address'); }
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJSON(res, 400, { error: 'Bad request' });
  }
}).listen(PORT, () => console.log(`Roots of Rome is running on port ${PORT}`));
