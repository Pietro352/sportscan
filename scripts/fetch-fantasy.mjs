// Rose della Serie A (ESPN, API pubblica senza chiave) e punteggi fantacalcio della stagione.
// Scrive data/players.json (chi può essere scelto) e data/fantasy-stats.json (gol e rossi per giocatore).
// Punti: gol +3 (rigori compresi), espulsione (rosso) -3. Gli autogol non contano.
import { writeFile, readFile } from 'node:fs/promises';

const LEAGUE = 'ita.1';
const SEASON_START = '2026-08-01';
const SCORE = { g: 3, r: -3 };
const DAYS_RECHECK = 3; // ultimi giorni sempre ricontrollati (partite appena finite)
const ROLE = { G: 'P', D: 'D', M: 'C', F: 'A' };
const BASE = `https://site.api.espn.com/apis/site/v2/sports/soccer/${LEAGUE}`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastError;
}

const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
const iso = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
// "R. Di Gennaro" -> "Di Gennaro"
const surname = s => String(s || '').replace(/^(?:\p{L}\.\s*)+/u, '').trim();

// 1) Rose
const teamList = (await getJson(`${BASE}/teams`)).sports[0].leagues[0].teams.map(t => t.team);
const players = [];
const seen = new Set();
for (const t of teamList) {
  const roster = await getJson(`${BASE}/teams/${t.id}/roster`);
  for (const a of roster.athletes || []) {
    const role = ROLE[a.position?.abbreviation];
    const n = surname(a.shortName) || a.lastName;
    const k = `${t.id}|${n}`;
    if (!role || !n || seen.has(k)) continue;
    seen.add(k);
    const p = { k, n, f: a.fullName || a.displayName || n, r: role, j: String(a.jersey || ''), t: String(t.id), tn: t.displayName };
    if (a.headshot?.href) p.i = a.headshot.href;   // foto del giocatore, quando ESPN la fornisce
    players.push(p);
  }
}
const ORDER = { P: 0, D: 1, C: 2, A: 3 };
players.sort((a, b) => ORDER[a.r] - ORDER[b.r] || a.tn.localeCompare(b.tn) || a.n.localeCompare(b.n));

// 2) Punteggi: partite finite della stagione, giorno per giorno
const prev = JSON.parse(await readFile('data/fantasy-stats.json', 'utf8').catch(() => 'null')) || {};
const doneDays = new Set(prev.doneDays || []);
const matchEvents = prev.matches || {};

const today = new Date();
const days = [];
for (let d = new Date(`${SEASON_START}T12:00:00Z`); d <= today; d = addDays(d, 1)) days.push(ymd(d));
const recheckFrom = ymd(addDays(today, -DAYS_RECHECK));
const toFetch = days.filter(d => !doneDays.has(d) || d >= recheckFrom);

function eventsOf(comp) {
  const out = [];
  for (const d of comp?.details || []) {
    if (d.shootout) continue;
    const tid = String(d.team?.id ?? '');
    const n = surname(d.athletesInvolved?.[0]?.shortName);
    if (!n) continue;
    if (d.scoringPlay && !d.ownGoal) out.push([`${tid}|${n}`, 'g']);
    else if (d.redCard) out.push([`${tid}|${n}`, 'r']);
  }
  return out;
}

for (let i = 0; i < toFetch.length; i += 6) {
  const batch = toFetch.slice(i, i + 6);
  const results = await Promise.all(batch.map(d => getJson(`${BASE}/scoreboard?dates=${d}&limit=400`).then(j => [d, j], err => [d, err])));
  for (const [d, json] of results) {
    if (json instanceof Error) { console.error(`${iso(d)}: ${json.message}`); continue; }
    const events = json.events || [];
    let allFinished = true;
    for (const ev of events) {
      const comp = ev.competitions?.[0];
      const finished = ev.status?.type?.state === 'post';
      if (!finished) { allFinished = false; continue; }
      matchEvents[String(ev.id)] = eventsOf(comp);
    }
    if (allFinished) doneDays.add(d); else doneDays.delete(d);
  }
}

// 3) Somme per giocatore
const stats = {};
for (const evs of Object.values(matchEvents)) {
  for (const [k, type] of evs) {
    const s = stats[k] || (stats[k] = { g: 0, r: 0, p: 0 });
    if (type === 'g') s.g++; else s.r++;
  }
}
for (const s of Object.values(stats)) s.p = s.g * SCORE.g + s.r * SCORE.r;

// Prezzo in crediti: base per ruolo + 8 per gol segnato nella stagione (massimo 150).
// Il prezzo si fissa al momento dell'acquisto: quando cambia non tocca le squadre già fatte.
const BASE_PRICE = { P: 10, D: 15, C: 20, A: 25 };
for (const p of players) p.c = Math.min(150, BASE_PRICE[p.r] + 8 * (stats[p.k]?.g || 0));

const playersText = JSON.stringify({ updated: new Date().toISOString(), players }) + '\n';
const statsText = JSON.stringify({
  updated: new Date().toISOString(),
  season: LEAGUE,
  scoring: SCORE,
  doneDays: [...doneDays].sort(),
  matches: matchEvents,
  stats
}) + '\n';

const oldPlayers = await readFile('data/players.json', 'utf8').catch(() => '');
const oldStats = await readFile('data/fantasy-stats.json', 'utf8').catch(() => '');
// Gli orari di aggiornamento cambiano sempre: si riscrive solo se cambiano rose o punteggi.
const same = (text, old) => JSON.stringify({ ...JSON.parse(text || 'null'), updated: 0 }) === JSON.stringify({ ...JSON.parse(old || 'null'), updated: 0 });
if (!same(playersText, oldPlayers)) await writeFile('data/players.json', playersText);
if (!same(statsText, oldStats)) await writeFile('data/fantasy-stats.json', statsText);

console.log(`${players.length} giocatori in ${teamList.length} squadre; ${Object.keys(matchEvents).length} partite finite, ${Object.keys(stats).length} giocatori con gol o rossi.`);
