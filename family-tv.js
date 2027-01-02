// Runs your home screen on a Vizio TV from this computer. Nothing is installed on the TV.
// The parts that talk to the TV (lib/) come from the Homeward project, MIT license.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SmartCast } from './lib/smartcast.js';
import { AirPlay } from './lib/airplay.js';
import { Takeover } from './lib/takeover.js';
import { KINDS, PICTURE, cast, channel, channelId, find, newestVideo, pictures } from './live.js';
import { CATALOG, CHANNELS, LEAGUE_TEAMS } from './catalog.js';
import qrcode from './lib/qrcode.cjs';

/** The page's address as a code to scan. */
const qr = (text) => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 6, margin: 18, scalable: true }); };

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Your design, photos and TV pairing live here, so a newer copy of the program picks up where the last one left off.
const DATA = process.env.FAMILY_TV_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'Family TV');
fs.mkdirSync(path.join(DATA, 'photos'), { recursive: true, mode: 0o700 });
const SAVED = path.join(DATA, 'tv.json');
const PORT = Number(process.env.FAMILY_TV_PORT || 8787);
const TV_PORT = Number(process.env.FAMILY_TV_API_PORT || 7345);
const trouble = []; // the last few things that went wrong, shown on the phone page
const say = (t) => { console.log(t); if (/^\(/.test(t)) { trouble.push(`${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${t}`); if (trouble.length > 6) trouble.shift(); } };
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const save = (o) => fs.writeFileSync(SAVED, JSON.stringify(o, null, 2), { mode: 0o600 });

// Web address on the home screen -> the TV's own app. First match wins.
const app = (name, nameSpace, appId, message = null) => ({ name, launch: { nameSpace, appId, message } });
// Newer Vizio sets, this one included, open Prime Video with 3/3.
const PRIME = { name: 'Prime Video', launch: { nameSpace: 3, appId: '3', message: null } }; // not 2/4: on newer TVs that lands on an HDMI input
const APPS = [
  ['tv.youtube.com', app('YouTube TV', 5, '3')],
  ['youtubekids.com', { name: 'YouTube Kids' }],
  ['youtube.com', app('YouTube', 5, '1')],
  ['youtu.be', app('YouTube', 5, '1')],
  ['hbomax.com', app('HBO Max', 2, '128')],
  ['max.com', app('HBO Max', 2, '128')],
  ['netflix.com', app('Netflix', 3, '1', 'additionalDataUrl=http%3A%2F%2Flocalhost%3A56789%2Fapps%2FNetflix%2Fdial_data%3F')],
  ['disneyplus.com', app('Disney+', 2, '75')],
  ['primevideo.com', PRIME],
  ['amazon.com', PRIME],
  ['hulu.com', app('Hulu', 2, '3')],
  ['peacocktv.com', app('Peacock', 2, '88')],
  ['paramountplus.com', app('Paramount+', 2, '37')],
  ['tv.apple.com', app('Apple TV', 3, '4')],
  ['plex.tv', app('Plex', 2, '9')],
  ['pbskids.org', app('PBS', 2, '129')],
  ['pbs.org', app('PBS', 2, '129')],
  ['espn.com', app('ESPN', 2, '669')],
  ['tubitv.com', app('Tubi', 2, '61')],
  ['crunchyroll.com', app('Crunchyroll', 2, '481')],
  ['starz.com', app('STARZ', 2, '151')],
  ['amcplus.com', app('AMC+', 2, '218')],
  ['discoveryplus.com', app('discovery+', 2, '486')],
];
const PACKAGES = { 'com.netflix.ninja': 'netflix.com', 'com.disney.disneyplus': 'disneyplus.com', 'com.google.android.youtube.tvkids': 'youtubekids.com', 'org.pbskids.video': 'pbskids.org', 'com.amazon.amazonvideo.livingroom': 'primevideo.com', 'com.hulu.livingroomplus': 'hulu.com', 'com.peacocktv.peacockandroid': 'peacocktv.com', 'com.cbs.ott': 'paramountplus.com', 'com.wbd.stream': 'hbomax.com', 'com.google.android.youtube.tv': 'youtube.com', 'com.google.android.youtube.tvunplugged': 'tv.youtube.com', 'com.apple.atve.androidtv.appletv': 'tv.apple.com', 'com.espn.score_center': 'espn.com', 'com.plexapp.android': 'plex.tv', 'com.tubitv': 'tubitv.com' };
const appFor = (url) => { try { const h = new URL(url).hostname; return APPS.find(([d]) => h === d || h.endsWith('.' + d))?.[1]; } catch { return undefined; } };

const mine = () => Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address)).map((a) => a.address);
const answers = (host, ms = 700) => new Promise((ok) => { const s = net.connect({ host, port: TV_PORT }); const end = (v) => { s.destroy(); ok(v); }; s.setTimeout(ms, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false)); });
const about = async (host) => { const t = new SmartCast({ host, port: TV_PORT }); try { return await t.deviceInfo(); } catch { return null; } finally { t.close(); } };

async function findTv(known) {
  if (known && (await answers(known, 1500)) && (await about(known))) return known;
  say('Looking for your Vizio on the Wi-Fi...');
  const spots = [...new Set(mine().map((a) => a.split('.').slice(0, 3).join('.')))].flatMap((n) => Array.from({ length: 254 }, (_, i) => `${n}.${i + 1}`));
  const open = [];
  for (let i = 0; i < spots.length; i += 64) for (const [n, yes] of (await Promise.all(spots.slice(i, i + 64).map((h) => answers(h)))).entries()) if (yes) open.push(spots[i + n]);
  const found = [];
  for (const host of open) { const info = await about(host); if (info) found.push({ host, model: info.MODEL_NAME || info.SYSTEM_INFO?.MODEL_NAME || 'Vizio TV' }); }
  if (found.length < 2) return found[0]?.host;
  found.forEach((f, i) => say(`  ${i + 1}. ${f.model}  (${f.host})`));
  return found[Number(await ask('More than one TV. Type the number of the one you want: ')) - 1]?.host;
}
/** The same TV at a new address, like after going from a cable to Wi-Fi. Looks only on the network it was on before, and only at the same model that still knows us. */
async function moved({ host, model, token }) {
  const net3 = String(host).split('.').slice(0, 3).join('.'); if (!token || !mine().some((a) => a.startsWith(net3 + '.'))) return null;
  const spots = Array.from({ length: 254 }, (_, i) => `${net3}.${i + 1}`).filter((h) => h !== host);
  for (let i = 0; i < spots.length; i += 64) {
    const part = spots.slice(i, i + 64), open = await Promise.all(part.map((h) => answers(h)));
    for (const h of part.filter((_, n) => open[n])) {
      const info = await about(h); if (!info || (info.MODEL_NAME || info.SYSTEM_INFO?.MODEL_NAME || 'Vizio TV') !== model) continue;
      const t = new SmartCast({ host: h, port: TV_PORT, authToken: token }); try { await t.currentApp(); return h; } catch {} finally { t.close(); }
    }
  }
  return null;
}
async function ask(q) { const r = readline.createInterface({ input: process.stdin, output: process.stdout }); try { return (await r.question(q)).trim(); } finally { r.close(); } }

async function pair(host) {
  const tv = new SmartCast({ host, port: TV_PORT, timeoutMs: 8000 });
  try {
    for (let n = 0; n < 3; n++) {
      const c = await tv.startPairing(randomUUID(), 'Family TV');
      const pin = await ask('\nYour TV is showing a code. Type it here and press Return: ');
      try { return await tv.finishPairing(c, pin); } catch (e) { say(e.code === 'AUTH' ? 'That code did not work. Here comes a new one.' : e.message); }
    }
    throw new Error('Could not connect to the TV. Close this and try again.');
  } finally { tv.close(); }
}

// Saved things, by path: design/current, design/info and adds/<id>. The first time, start from the design that came with the program.
const DB = path.join(DATA, 'design.json');
let docs = read(DB);
if (!docs['design/current']) { // the first time: a design carried over from an older copy, or a blank start
  const { design, info } = read(path.join(DATA, 'first.json'));
  docs = { 'design/info': { json: JSON.stringify(info || {}), at: Date.now() }, ...(design ? { 'design/current': { json: JSON.stringify(design), at: Date.now() } } : {}) };
}
if (docs['design/info'] && docs['design/info'].rules !== 2) { // headlines saved under the old, sloppy rules
  const info = JSON.parse(docs['design/info'].json || '{}'); for (const k of Object.keys(info)) if (/^(n\d:|m\d:|p:main:|p:more:)/.test(k)) delete info[k];
  docs['design/info'] = { json: JSON.stringify(info), at: Date.now(), rules: 2 };
}
{ // Keep watching is new: put it on the screen of everyone who has shows, once. They can take it off.
  const c = docs['design/current'], d = c && JSON.parse(c.json), who = d?.kids?.filter((k) => k.shows?.length && !k.hadKeep) || [];
  if (who.length) { for (const k of who) { k.hadKeep = true; if (!(k.widgets ||= []).includes('resume')) k.widgets.push('resume'); } docs['design/current'] = { json: JSON.stringify(d), at: Date.now() }; }
}
const PATHS = /^(design\/(current|info)|adds\/[\w-]{1,40})$/;
const listeners = new Set();
function put(p, value) {
  if (value) docs[p] = p === 'design/info' ? { ...value, rules: 2 } : value; else delete docs[p];
  fs.writeFileSync(DB + '.new', JSON.stringify(docs), { mode: 0o600 }); fs.renameSync(DB + '.new', DB);
  if (p !== 'design/info') for (const l of listeners) l.write(`data: ${p}\n\n`);
}

/** A page opened before a show was added must not wipe that show out when it saves. */
function keepNew(v) {
  if (!Number.isFinite(v.from)) return;
  const from = v.from, d = JSON.parse(v.json), now = Date.now(); delete v.from; let hit = false;
  for (const k of JSON.parse(docs['design/current']?.json || '{"kids":[]}').kids) for (const s of k.shows || []) {
    if (!(s.added > from)) continue;
    const to = d.kids.find((x) => x.name === k.name); if (!to) continue;
    const i = (to.shows ||= []).findIndex((x) => x.id === s.id); if (i >= 0 && to.shows[i].added === s.added) continue;
    const x = { ...s, added: now + 1 }; i >= 0 ? to.shows[i] = x : to.shows.push(x); hit = true;
  }
  if (hit) { v.json = JSON.stringify(d); v.at = now + 1; }
}

const run = promisify(execFile);
const VERSION = (() => { try { return fs.readFileSync(path.join(HERE, 'version.txt'), 'utf8').trim(); } catch { return 'dev'; } })();
/** Fetches a newer version from GitHub, tries it, and only then puts it in place. The Mac starts it again by itself. */
async function update() {
  const { repo } = read(path.join(HERE, 'package.json')); if (!repo || VERSION === 'dev') return;
  const web = (u, h = {}) => fetch(u, { headers: { 'User-Agent': 'family-tv', ...h }, signal: AbortSignal.timeout(60000) }).then((x) => { if (!x.ok) throw new Error(`HTTP ${x.status}`); return x; });
  const sha = await web(`https://api.github.com/repos/${repo}/commits/main`, { Accept: 'application/vnd.github.sha' }).then((r) => r.text()).then((t) => t.trim())
    .catch(async () => / ?([0-9a-f]{40}) refs\/heads\/main/.exec(await (await web(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`)).text())?.[1] || ''); // GitHub limits the first way
  if (!/^[0-9a-f]{40}$/.test(sha) || sha === VERSION || sha === read(path.join(DATA, 'bad.json')).sha) return;
  const next = path.join(DATA, 'app.new'), prev = path.join(DATA, 'app.prev'), tar = path.join(DATA, 'new.tar.gz');
  fs.rmSync(next, { recursive: true, force: true }); fs.mkdirSync(next);
  fs.writeFileSync(tar, Buffer.from(await (await web(`https://codeload.github.com/${repo}/tar.gz/${sha}`)).arrayBuffer()));
  await run('tar', ['-xzf', tar, '-C', next, '--strip-components', '1']); fs.rmSync(tar);
  fs.writeFileSync(path.join(next, 'version.txt'), sha);
  await run(process.execPath, ['family-tv.js', '--check'], { cwd: next, timeout: 30000 });
  fs.rmSync(prev, { recursive: true, force: true }); fs.renameSync(HERE, prev); fs.renameSync(next, HERE);
  say(`Updated to ${sha.slice(0, 7)}.`); process.exit(0);
}

// Links to a specific show. Clicking a show's picture on Vizio's home sends its app a message saying which show; this keeps that message.
const CODES = path.join(DATA, 'codes.json'), codes = { alias: {}, base: {}, ...read(CODES) }; delete codes.prime;
const LAST = path.join(DATA, 'last.json'), lastShow = read(LAST); // whose screen -> the last show opened from it
const LINKS = path.join(DATA, 'links.json'), links = read(LINKS);
const keepCodes = () => fs.writeFileSync(CODES, JSON.stringify(codes, null, 1), { mode: 0o600 });
const lastOn = {}; // app -> when it was last on the screen
let sent = '', caught = null, hunt = null, lastApp = '', onNow = null, opened = null;
const isHome = (a) => !a || !a.appId || a.appId === '0' || (a.nameSpace === 4 && (a.appId === '1' || a.appId === '17'));
// Some TVs report an app under a different code than the one that opens it, so go by what we last opened.
const sign = (a) => { let h = ''; try { h = new URL(a.message).hostname; } catch {} return `${a.nameSpace}/${a.appId}/${h}`; };
const domainOf = (a) => (isHome(a) ? undefined : codes.alias[sign(a)] || APPS.find(([, x]) => x.launch && x.launch.nameSpace === a.nameSpace && x.launch.appId === a.appId)?.[0]);
const isPlain = (a, d) => !a.message || a.message.length < 4 || /[#?&](page|launchpoint)=home\b/.test(a.message) || a.message === codes.base[d] || a.message === APPS.find(([x]) => x === d)?.[1].launch?.message;
// A link to one episode plays it right away. Where the show's own id is known, open its page with the episodes instead.
const SHOW_OF = { 'd6048c70-e160-45ce-b56e-914e1b4d36bf': '9d3f89d6-da94-4780-88d1-d12a36887992' }; // HBO Max: Harry Potter and the Philosopher's Stone
function toShow(link) {
  let u; try { u = new URL(link.message); } catch { return link; }
  const show = u.hostname === 'vizio.play.max.com' && u.searchParams.get('launchpoint') === 'playback' && SHOW_OF[u.searchParams.get('assetId')];
  if (!show) return link;
  u.searchParams.set('launchpoint', 'detail'); u.searchParams.delete('assetId'); u.searchParams.set('entityId', show);
  return { ...link, message: u.href };
}
function noticeApp(a) {
  onNow = a; const on = APPS.find(([x]) => x === domainOf(a))?.[1].name; if (on) lastOn[on] = Date.now();
  if (opened && Date.now() - opened.at < 20000 && !isHome(a)) { const d = opened.domain; opened = null; let ch = false; if (domainOf(a) !== d) { codes.alias[sign(a)] = d; ch = true; } if (a.message && codes.base[d] !== a.message) { codes.base[d] = a.message; ch = true; } if (ch) keepCodes(); }
  const now = a ? `${a.nameSpace}/${a.appId}/${a.message}` : ''; if (now === lastApp) return; lastApp = now;
  if (isHome(a) || a.nameSpace === 4 && /^\{/.test(a.message || '')) return; // Vizio's own screens
  const d = domainOf(a);
  if (isPlain(a, d)) { if (hunt) hunt.plain ||= { at: Date.now(), app: APPS.find(([x]) => x === d)?.[1].name || 'An app' }; return; }
  if (a.message === sent) return;
  if (Object.values(links).some((l) => l.message === a.message || toShow(l).message === a.message)) return; // one of ours
  caught = { id: 'c' + Date.now(), at: Date.now(), domain: d || '', a: { nameSpace: a.nameSpace, appId: a.appId, message: a.message } };
}
// Shows whose own page is known.
const disney = (id) => ({ nameSpace: 4, appId: '75', message: `https://cd-dmgz.bamgrid.com/bbd/vizio_tv/index.html#deeplink?page=browse&id=entity-${id}` });
const KNOWN = { 'Disney+': { 'modern family': disney('883c414c-34a3-4fcc-b50a-0ad5a184c977') } };
// A show's web link -> how this TV opens that show. Only the ids are used.
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
function fromLink(text) {
  let u; try { u = new URL(String(text).trim()); } catch { return { error: 'That does not look like a link.' }; }
  const h = u.hostname.replace(/^www\./, ''), is = (d) => h === d || h.endsWith('.' + d), id = (re) => re.exec(u.href)?.[1];
  if (is('hbomax.com') || is('max.com')) {
    const x = id(new RegExp(`/(?:shows?|movies?|topical|mini-series)/(?:[\\w%-]+/)?(${ID})`, 'i'));
    return x ? { app: 'HBO Max', to: { nameSpace: 4, appId: '128', message: `https://vizio.play.max.com/?launchpoint=detail&entityId=${x}` } } : { error: "Open the show's own page on HBO Max, then copy that link." };
  }
  if (is('disneyplus.com')) { const x = id(new RegExp(`entity-(${ID})`, 'i')); return x ? { app: 'Disney+', to: disney(x) } : { error: "Open the show's own page on Disney+, then copy that link." }; }
  if (is('primevideo.com') || is('amazon.com')) {
    const x = id(new RegExp(`(amzn1\\.dv\\.gti\\.${ID})`, 'i'));
    return x ? { app: 'Prime Video', to: { nameSpace: 3, appId: '3', message: JSON.stringify({ deepLinkParameter: `detail?gti=${x}`, 'launch-reason': 'launcher' }) } } : { error: "Prime's links don't work here yet. Use Get a show from the TV for that one." };
  }
  if (is('plex.tv')) {
    const s = id(/server\/([0-9a-f]{20,64})/i), k = id(/(?:%2F|\/)library(?:%2F|\/)metadata(?:%2F|\/)(\d+)/i); if (!s || !k) return { error: 'Open the show in your own library on app.plex.tv, then copy that link.' };
    const key = `%2Flibrary%2Fmetadata%2F${k}`, base = 'https://app.plex.tv/tv-smartcast'; // nobody has written down which one a Vizio takes
    const tries = [`${base}#!/server/${s}/details?key=${key}`, `${base}/#!/server/${s}/details?key=${key}`, `${base}#!/libraries/${s}/unmatched/tv/${key}`, `${base}?metadataKey=${key}&server=${s}`].map((message) => ({ nameSpace: 4, appId: '9', message }));
    return { app: 'Plex', to: { ...tries[0], tries } };
  }
  return { error: 'Only links from HBO Max, Disney+ and Plex work so far.' };
}
// However a show was added, its saved link says where it goes. A link caught on the TV comes first.
const linkFor = (u) => links[u] || ((l) => (l.to && !l.to.tries ? l.to : undefined))(fromLink(u));
const plainName = (n) => String(n).trim().toLowerCase().replace(/\s+/g, ' ');
const addressFor = (domain, name) => `https://${domain === 'tv.youtube.com' || domain === 'tv.apple.com' ? '' : 'www.'}${domain}/#${plainName(name).replace(/[^a-z0-9]+/g, '-')}`;
// Where each person's picture is on an app's own "Who's watching" screen: { app: { wait, down, who: { 'p-name': 1 } } }
const SPOTS = path.join(DATA, 'spots.json'), spots = read(SPOTS);
const slugOf = (name) => 'p-' + (String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'x');
const keepLinks = () => fs.writeFileSync(LINKS, JSON.stringify(links, null, 1), { mode: 0o600 });

// Set up once, as asked: Modern Family opens on Disney+ and Friends on HBO Max, however they were added.
const SET = [['modern family', 'https://www.disneyplus.com/browse/entity-883c414c-34a3-4fcc-b50a-0ad5a184c977'], ['friends', 'https://www.hbomax.com/show/52dae4c7-2ab1-4bb9-ab1c-8100fd54e2f9']];
if (!process.argv.includes('--check')) {
  const c = docs['design/current'], d = c && JSON.parse(c.json), all = (d?.kids || []).flatMap((k) => k.shows || []); let hit = false;
  const setFor = (x) => SET.find(([n]) => plainName(x.name).replace(/^(link|show):? /, '').startsWith(n));
  for (const x of all) {
    const to = x.set ? null : setFor(x); if (!to) continue;
    x.set = true; x.added = Date.now(); x.url = to[1]; hit = true;
    const twin = !x.pic && all.find((y) => y !== x && y.pic && setFor(y) === to); if (twin) { x.pic = twin.pic; if (twin.picAt) x.picAt = twin.picAt; }
  }
  const dad = d?.kids?.find((k) => slugOf(k.name) === 'p-dad'); if (dad && !dad.skySet) { dad.skySet = true; dad.bg = 'sky'; hit = true; } // asked for the live sky; his photo is kept
  if (hit) put('design/current', { json: JSON.stringify(d), at: Date.now() });
  // No picture yet: use the first one found for that title.
  for (const x of all.filter((y) => y.set && !y.pic)) pictures(setFor(x)?.[0] || x.name).then(async ({ pictures: [p] }) => {
    const r = p && await fetch(p.url, { signal: AbortSignal.timeout(20000) }), b = r?.ok && Buffer.from(await r.arrayBuffer()); if (!b || b[0] !== 0xff || b[1] !== 0xd8) return;
    const id = randomBytes(16).toString('hex'); fs.writeFileSync(path.join(DATA, 'photos', id + '.jpg'), b);
    const now = JSON.parse(docs['design/current'].json), y = now.kids.flatMap((k) => k.shows || []).find((q) => q.id === x.id); if (!y || y.pic) return;
    y.pic = `/_blob/${id}`; y.added = Date.now(); put('design/current', { json: JSON.stringify(now), at: Date.now() });
  }).catch((e) => say(`(Photo: ${e.message})`));
}

if (!process.argv.includes('--check') && !spots.set) { // This family's places in each app, filled in once. Everything can be changed on the phone page.
  const ids = (JSON.parse(docs['design/current']?.json || '{"kids":[]}').kids || []).map((k) => slugOf(k.name)), kids = ids.filter((x) => x !== 'p-dad' && x !== 'p-mom');
  if (ids.length === 4 && kids.length === 2) {
    const fill = (app, down, a, b, dad, mom) => { spots[app] ||= { wait: 15, down, who: { ...(a && { [kids[0]]: a }), ...(b && { [kids[1]]: b }), 'p-dad': dad, 'p-mom': mom } }; };
    fill('Disney+', false, 1, 2, 3, 4); fill('Prime Video', true, 5, 5, 1, 2); fill('HBO Max', false, 0, 0, 1, 2);
    spots.set = true; fs.writeFileSync(SPOTS, JSON.stringify(spots, null, 1));
  }
}

let who = ''; // whose screen was open last on the TV, so Home comes back to it
/** The same page for the TV and for phones. Only the TV's copy hides the editing buttons. */
function page(tv, site) {
  const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c'), d = docs['design/current'], info = docs['design/info'];
  const design = d && js(JSON.stringify({ ...JSON.parse(d.json), at: d.at }));
  const head = `${tv ? '<style>[data-do=grown],[data-do=full],[data-do=edit],[data-do=plus]{display:none!important}</style>' : ''}<script>
${tv ? '' : `window.FAMILY_TV_LISTS=${js({ shows: CATALOG, channels: CHANNELS, teams: LEAGUE_TEAMS, at: Object.fromEntries(Object.keys(CATALOG).map((n) => [n, APPS.find(([, x]) => x.name === n)?.[0] || ''])) })};`}
${tv ? `window.FAMILY_TV_SCREEN=1;window.FAMILY_TV_QR=${js(qr(site))};window.FAMILY_TV_SITE=${js(site)};${who ? `try{location.replace('#${who}')}catch(e){}` : ''}` : ''}
window.FAMILY_TV_V=${js(VERSION)};window.FAMILY_TV_LAST=${js(lastShow)};window.FAMILY_TV_PLAIN=${js(Object.fromEntries(Object.values(lastShow).filter((u) => !linkFor(u)).map((u) => [u, appFor(u)?.name || 'the app'])))};
${d ? `try{var old=JSON.parse(localStorage['kidstv-1']||'null');if(${tv ? 'true||' : ''}!old||!old.dirty&&(old.at||0)<=${d.at})localStorage['kidstv-1']=${design};localStorage['kidstv-info']=${js(info?.json || '{}')}}catch(e){}` : ''}
${fs.readFileSync(path.join(HERE, 'shim.js'), 'utf8')}</script>`;
  let html = fs.readFileSync(path.join(HERE, 'page.html'), 'utf8');
  const swap = (a, b) => { if (!html.includes(a)) throw new Error('page.html does not match this program'); html = html.replace(a, () => b); };
  swap('<head>', '<head>' + head);
  swap('ask.json(ASK[w](k),{', "ask.json('',{what:w,person:{name:k.name,teams:k.teams,follow:k.follow,city:k.city,shows:k.shows.map(x=>/youtube\\.com\\/channel\\//.test(x.url)?{name:x.name,url:x.url}:{name:x.name})},");
  swap("If you found none, reply {\"name\":\"\",\"url\":\"\"}.`,{", "`,{what:'find',name:n,");
  swap('({weather:3,event:4,games:6,scores:.5,shows:8,more:4,main:3})', '({weather:.2,event:.25,games:.5,scores:.016,shows:6,more:1,main:.25})'); // hours; these are free, so look often
  swap("setInterval(()=>{if(view!=='home')return;", "setInterval(()=>{if(view!=='home')return;if(Date.now()%120000<15000)for(const q in bad)delete bad[q];if(!menu)need(cur);");
  swap("Open this page while signed in to Claude.", '');
  return html;
}

const BACKGROUND = process.argv.includes('--background'), SETUP = process.argv.includes('--setup');
const nap = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function main() {
  if (process.argv.includes('--check')) { page(true, 'http://check/'); page(false, 'http://check/'); if (Object.keys(KINDS).length < 7) throw new Error('missing parts'); return; }
  const had = read(SAVED);
  let host = process.env.FAMILY_TV_HOST || had.host;
  if (BACKGROUND) { // by itself it only ever talks to the TV you set up, and waits for it. It only looks for that same TV, on that same network.
    if (!had.token || !host) throw new Error('Not set up yet. Run start.sh once.');
    for (let n = 0; !((await answers(host, 1500)) && (await about(host))); n++) {
      if (n === 1 || n === 6 || n % 60 === 30) { const h = await moved({ ...had, host }).catch(() => null); if (h) { say(`The TV has a new address: ${h}`); host = h; continue; } }
      if (n === 6) fs.rmSync(path.join(DATA, 'tries'), { force: true }); // waiting for the TV is not a failed start
      if (n % 30 === 3) await update().catch(() => {}); // keep getting fixes while the TV can't be found
      await nap(10000);
    }
  } else host = await findTv(host);
  if (!host) throw new Error('No Vizio found. Turn the TV on, stop any AirPlay, make sure this laptop is on the same Wi-Fi, and try again.');
  const info = (await about(host)) || {};
  const model = info.MODEL_NAME || info.SYSTEM_INFO?.MODEL_NAME || 'Vizio TV';
  say(`Found it: ${model}, software ${info.SYSTEM_INFO?.VERSION || 'unknown'}, browser ${info.BINARIES?.conjure || 'unknown'}`);
  let token = had.host === host || had.model === model ? had.token : null;
  if (token) { const t = new SmartCast({ host, port: TV_PORT, authToken: token }); try { await t.currentApp(); } catch (e) { if (e.code === 'AUTH') token = null; } finally { t.close(); } }
  if (!token && BACKGROUND) throw new Error('The TV wants a new code. Run start.sh again.');
  if (!token) token = await pair(host);
  save({ host, model, token });
  if (SETUP) return say('Connected to the TV.');

  const me = await new Promise((ok, no) => { const s = net.connect({ host, port: TV_PORT }, () => { const a = s.localAddress; s.destroy(); ok(a); }); s.on('error', no); });
  const ip = me.replace('::ffff:', ''), site = `http://${ip}:${PORT}/`, home = `${site}tv`, named = os.hostname().toLowerCase();
  const HOSTS = new Set([ip, 'localhost', '127.0.0.1', named, named.replace(/\.local$/, '') + '.local'].map((h) => `${h}:${PORT}`));
  const tv = new SmartCast({ host, port: TV_PORT, authToken: token });
  const look = tv.currentApp.bind(tv); tv.currentApp = async () => { const a = await look(); noticeApp(a); return a; };
  let seen = 0;
  const watch = new Takeover({ tv, homeUrl: home, log: (type, d) => {
    if (type === 'takeover') { const at = Date.now(); setTimeout(() => { if (seen < at) say('The TV was asked to open your home screen but has not loaded it. If your Mac asks about incoming connections, click Allow.'); }, 12000); }
    else if (type === 'error' || type === 'paused') say(`(${d})`);
    else if (type === 'tv' && d === 'off') { who = ''; for (const k in lastOn) delete lastOn[k]; say('TV is off. Waiting.'); } // next time, ask who is watching
  } });

  const air = new AirPlay({ tv, host, port: Number(process.env.FAMILY_TV_AIRPLAY_PORT) || 7000 });
  watch.casting = () => air.active();
  watch.onTakeover = () => { if (watch.lastScreen === 'ours') say(`(Came back from Vizio's home. AirPlay: ${air.last})`); };
  setInterval(() => { if (watch.tvState === 'ours') air.rest(); }, 30e3).unref(); setTimeout(() => air.rest(), 8000).unref();

  // Picks someone's profile in an app by pressing the remote's buttons. The TV can't say what is on
  // its screen, so this waits a set time and counts from the first picture.
  let picking = 0;
  const pickProfile = async (name, person) => {
    const me = ++picking, s = spots[name], n = s?.who?.[person]; if (!n) return;
    await nap(s.wait * 1000);
    const a = await tv.currentApp().catch(() => null); if (me !== picking || isHome(a) || watch.tvState === 'off') return;
    for (const key of [...Array(7).fill(s.down ? 'up' : 'left'), ...Array(n - 1).fill(s.down ? 'down' : 'right'), 'ok']) { if (me !== picking) return; await tv.press(key); await nap(key === 'ok' ? 0 : 280); }
  };

  // An app that was on a little while ago usually doesn't ask who is watching again.
  const askedLately = (name) => Date.now() - (lastOn[name] || 0) < 30 * 60e3;
  const open = async ({ url, pkg, as, saver }) => {
    if (saver) { // Vizio's free channels, one of which is just scenery
      picking++; opened = null; say('Opening WatchFree'); watch.appLaunching(); await tv.launch({ nameSpace: 8, appId: 'watchfree' });
      setTimeout(async () => { const a = await tv.currentApp().catch(() => null); if (a?.appId !== 'watchfree') say(`(WatchFree did not open. TV says ${a ? `${a.nameSpace}/${a.appId}` : 'nothing'})`); }, 9000);
      return '';
    }
    const u = pkg ? (PACKAGES[pkg] ? 'https://' + PACKAGES[pkg] : '') : String(url || '');
    if (!/^https:\/\//.test(u)) return 'That one is not set up for this TV yet.';
    const a = appFor(u);
    if (a && !a.launch) return `${a.name} is not set up for this TV yet.`;
    say(`Opening ${a ? a.name : u}`); const lately = a && askedLately(a.name);
    if (who && lastShow[who] !== u && JSON.parse(docs['design/current']?.json || '{"kids":[]}').kids.some((k) => (k.shows || []).some((s) => s.url === u))) { lastShow[who] = u; fs.writeFileSync(LAST, JSON.stringify(lastShow)); }
    watch.appLaunching();
    const to = linkFor(u); if (to) sent = toShow(to).message;
    opened = a && !to ? { domain: APPS.find(([, x]) => x === a)?.[0], at: Date.now() } : null;
    let play = null; // a channel's button: hand YouTube the newest video, or just open YouTube if that can't be found quickly
    if (a && channelId(u)) { const v = await Promise.race([newestVideo(channelId(u)).catch(() => null), nap(4000)]); if (v) { sent = `v=${v.id}`; play = { ...a.launch, message: sent }; opened = null; } }
    await (to ? tv.launch(toShow(to)) : play ? tv.launch(play) : a ? tv.launch(a.launch) : tv.launchPage(u));
    picking++; if (a && (as || (who && !lately))) pickProfile(a.name, as || who).catch((e) => say(`(Profile: ${e.message})`));
    return '';
  };
  const server = http.createServer(async (req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
    const json = (code, v) => send(code, 'application/json', JSON.stringify(v));
    try {
      if (!HOSTS.has(String(req.headers.host).toLowerCase())) return send(403, 'text/plain', 'Not allowed'); // not some website pretending to be this one
      const { pathname } = new URL(req.url, 'http://tv');
      if (req.method === 'GET') {
        if (pathname === '/' || pathname === '/tv') return send(200, 'text/html; charset=utf-8', page(pathname === '/tv', site));
        if (pathname === '/shows') return send(200, 'text/html; charset=utf-8', fs.readFileSync(path.join(HERE, 'shows.html')));
        if (pathname === '/changes') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(`data: v:${VERSION}\n\n`); listeners.add(res); const beat = setInterval(() => res.write(': hi\n\n'), 25000); req.on('close', () => { clearInterval(beat); listeners.delete(res); }); return; }
        const pic = /^\/_blob\/([0-9a-f]{32})$/.exec(pathname)?.[1], f = pic && [DATA, HERE].map((d) => path.join(d, 'photos', pic + '.jpg')).find((x) => fs.existsSync(x));
        if (f) { res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' }); return res.end(fs.readFileSync(f)); }
      }
      // Only our own page can send this header, so other websites can't change things or open apps.
      if (req.method !== 'POST' || !req.headers['x-family-tv']) return send(404, 'text/plain', 'Not found');
      const max = pathname === '/photo' ? 15e6 : 3e6, parts = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > max) return json(413, { error: 'Too big' }); parts.push(c); }
      const raw = Buffer.concat(parts);
      if (pathname === '/photo') { if (raw[0] !== 0xff || raw[1] !== 0xd8) return json(400, { error: 'Not a photo' }); const id = randomBytes(16).toString('hex'); fs.writeFileSync(path.join(DATA, 'photos', id + '.jpg'), raw); return json(200, { id }); }
      const body = JSON.parse(raw.toString('utf8') || '{}');
      if (pathname === '/db') {
        const p = String(body.path);
        if (body.op === 'list' && p === 'adds') return json(200, { docs: Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('adds/')).map(([k, v]) => [k.slice(5), v])) });
        if (!PATHS.test(p)) return json(400, { error: 'Unknown' });
        if (body.op === 'get') return json(200, { doc: docs[p] || null });
        if (body.op === 'delete') { put(p, null); return json(200, {}); }
        if (body.op === 'set' && body.value && typeof body.value === 'object') { if (p === 'design/current') { if (!Array.isArray(JSON.parse(body.value.json).kids)) return json(400, { error: 'Not a design' }); keepNew(body.value); say('Saved a change. The TV is updating.'); } put(p, body.value); return json(200, {}); }
        return json(400, { error: 'Unknown' });
      }
      if (pathname === '/pictures') return json(200, await pictures(String(body.name || '').slice(0, 80)).catch((e) => say(`(Photos: ${e.message})`) || ({ pictures: [], error: 'Could not look for photos right now.' })));
      if (pathname === '/picture') { // the one they chose, in full size
        if (!PICTURE.test(String(body.url))) return json(400, { error: 'Not a picture' });
        const r = await fetch(body.url, { signal: AbortSignal.timeout(20000) }); if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return json(502, { error: 'That picture would not load' });
        const pic = Buffer.from(await r.arrayBuffer()); res.writeHead(200, { 'Content-Type': r.headers.get('content-type') }); return res.end(pic);
      }
      if (pathname === '/cast') return json(200, await cast({ name: String(body.name || '').slice(0, 80), season: body.season, number: body.number }).catch((e) => say(`(Who's in this: ${e.message})`) || ({ error: 'Could not find the actors for this one.' })));
      if (pathname === '/channel') return json(200, await channel(String(body.name || '').slice(0, 200)).catch((e) => ({ error: e.near?.length ? 'No exact match. Is it one of these?' : 'Could not find that channel. Paste its link from YouTube instead.', near: e.near || [] })));
      if (pathname === '/look') {
        try {
          if (body.what === 'find') return json(200, await find(String(body.name).slice(0, 80)));
          if (!Object.hasOwn(KINDS, body.what)) return json(400, { error: 'Unknown' });
          const k = { teams: [], follow: [], shows: [], city: '', ...body.person }, before = (() => { try { return JSON.parse(docs['design/info'].json)[`p:shows:${k.name}`]?.v; } catch { return null; } })();
          return json(200, await KINDS[body.what](k, before));
        } catch (e) { if (process.env.FAMILY_TV_DEBUG) say(e.stack); return json(502, { error: 'Could not look that up', code: 'none' }); }
      }
      if (pathname === '/now' || pathname === '/add') { // what the TV has open, and saving it to someone's screen
        const a = isHome(onNow) ? null : onNow, named = [...new Map(APPS.filter(([, x]) => x.launch).map((x) => [x[1].name, x])).values()];
        const linked = pathname === '/add' && String(body.link || '').trim() ? fromLink(body.link) : null; if (linked?.error) return json(400, { error: linked.error });
        const d0 = a && domainOf(a), hit = pathname === '/add' ? named.find(([, x]) => x.name === (linked?.app || body.app)) : APPS.find(([x]) => x === d0);
        const d = JSON.parse(docs['design/current']?.json || '{"kids":[]}');
        if (pathname === '/now') return json(200, { version: VERSION.slice(0, 7), trouble, open: !!a, app: hit?.[1].name || '', apps: named.map(([, x]) => x.name), raw: onNow ? `${onNow.nameSpace}/${onNow.appId}/${onNow.message || '-'}`.slice(0, 160) : watch.tvState, people: d.kids.map((k) => k.name), last: d.kids.find((k) => 'p-' + (k.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'x') === who)?.name || '' });
        const name = String(body.name || '').trim().slice(0, 40), k = d.kids.find((x) => x.name === body.who);
        if (!name || !k || !hit) return json(400, { error: !name ? 'Type the title first.' : !k ? 'Pick whose screen it goes on.' : 'Pick the app it is on.' });
        k.shows ||= [];
        const had = k.shows.find((x) => String(x.name).trim().toLowerCase() === name.toLowerCase()), pic = /^[0-9a-f]{32}$/.test(body.pic) ? `/_blob/${body.pic}` : ''; // saving one that is already there changes its photo and app
        const same = (x) => APPS.find(([y]) => y === x)?.[1].name === hit[1].name; // one app can have two addresses
        const url = addressFor(hit[0], name), got = linked ? linked.to : body.caught && caught?.id === body.caught && (!caught.domain || same(caught.domain)) ? caught.a : KNOWN[hit[1].name]?.[plainName(name)] || (a && same(d0) && !isPlain(a, d0) ? a : null), exact = !!got;
        if (exact) { links[url] = { nameSpace: got.nameSpace, appId: got.appId, message: got.message, ...(got.tries && { tries: got.tries }) }; keepLinks(); }
        if (had) { if (pic) { had.pic = pic; delete had.picAt; } if (exact || appFor(had.url)?.name !== hit[1].name) had.url = url; had.added = Date.now(); }
        else k.shows.push({ id: 's' + Date.now(), name, url, pic, added: Date.now(), c: ['#7c2d8e', '#0b6a94', '#b3401d', '#2b7a1f', '#b3141d'][k.shows.length % 5], hits: [] });
        put('design/current', { json: JSON.stringify(d), at: Date.now() }); say(`Saved ${name} to ${k.name}'s screen.`);
        return json(200, { exact, tries: !!got?.tries, url, app: hit[1].name, had: !!had });
      }
      if (pathname === '/spots') {
        const names = JSON.parse(docs['design/current']?.json || '{"kids":[]}').kids.map((k) => ({ name: k.name, id: slugOf(k.name) })), apps = [...new Set(APPS.filter(([, x]) => x.launch).map(([, x]) => x.name))];
        if (body.app && !apps.includes(body.app)) return json(400, { error: 'Unknown app' });
        if (body.app && body.who) {
          const w = {}; for (const { id } of names) { const n = Math.floor(+body.who[id]); if (n >= 1 && n <= 8) w[id] = n; }
          if (Object.keys(w).length) spots[body.app] = { wait: Math.max(5, Math.min(40, +body.wait || 15)), down: !!body.down, who: w }; else delete spots[body.app];
          fs.writeFileSync(SPOTS, JSON.stringify(spots, null, 1));
        }
        if (body.app && body.as) return json(200, { say: await open({ url: 'https://' + APPS.find(([, x]) => x.name === body.app)[0], as: body.as }) });
        return json(200, { names, apps, spots });
      }
      if (pathname === '/catch') { // put Vizio's home up, and wait for a show's picture to be clicked
        if (body.start) { caught = null; lastApp = ''; hunt = { at: Date.now() }; watch.standAside(10 * 60e3, 'Waiting for a show to be picked on Vizio Home'); await tv.launchVizioHome(); return json(200, {}); }
        if (body.stop) { hunt = null; watch.resume('stopped waiting'); return json(200, {}); }
        if (body.air) { watch.pause = { until: Date.now() + 3 * 3600e3, byUser: false, air: true }; say('Staying out of the way for AirPlay.'); return json(200, {}); }
        if (body.airDone) { if (watch.pause?.air) watch.resume('AirPlay is done'); return json(200, {}); }
        if (body.pick && links[body.pick]?.tries?.[body.n]) { const { tries } = links[body.pick]; links[body.pick] = { ...tries[body.n], tries }; keepLinks(); return json(200, { say: await open({ url: body.pick }) }); }
        if (body.forget) { delete links[body.forget]; keepLinks(); }
        const res = { air: !!watch.pause?.air, now: onNow ? `${onNow.nameSpace}/${onNow.appId}/${onNow.message || '-'}`.slice(0, 300) : '' };
        if (caught && Date.now() - caught.at < 3 * 3600e3) { if (hunt) hunt = null; Object.assign(res, { id: caught.id, app: APPS.find(([x]) => x === caught.domain)?.[1].name || '' }); }
        else if (hunt?.plain && Date.now() - hunt.plain.at > 9000) { res.plain = hunt.plain.app; hunt = null; } // opened, and never said which show
        else if (hunt && Date.now() - hunt.at > 10 * 60e3) { res.late = true; hunt = null; }
        res.linked = JSON.parse(docs['design/current']?.json || '{"kids":[]}').kids.flatMap((k) => (k.shows || []).filter((s) => linkFor(s.url)).map((s) => ({ name: s.name, url: s.url, who: k.name, tries: links[s.url]?.tries?.length || 0, n: links[s.url]?.tries?.findIndex((t) => t.message === links[s.url].message) ?? 0 })));
        return json(200, res);
      }
      if (pathname === '/who') { who = /^p-[a-z0-9-]{1,60}$/.test(body.who) ? body.who : ''; return json(200, {}); }
      if (pathname === '/hello') { picking++; /* back on our screen: stop pressing buttons meant for an app */ if (!seen) say(`\nYour home screen is on the TV. (${/Chrome\/\d+/.exec(body.ua)?.[0] || body.ua}, ${body.w}x${body.h}${body.errors?.length ? ', problem: ' + body.errors[0] : ''})\n\nTo change anyone's screen, open this on your phone or laptop, on the same Wi-Fi:\n\n    ${site}\n\nLeave this window open and the laptop awake. To stop, press Control and C.\n`); seen = Date.now(); return json(200, {}); }
      if (pathname === '/open') { let msg; try { msg = await open(body); } catch (e) { say(`(${e.message})`); msg = 'The TV did not open that. Try again.'; } return json(200, { say: msg }); }
      send(404, 'text/plain', 'Not found');
    } catch (e) { say(`(Problem with ${req.url}: ${e.message})`); if (!res.headersSent) json(400, { error: `Something went wrong: ${e.message}` }); }
  });
  await new Promise((ok, no) => server.once('error', (e) => no(e.code === 'EADDRINUSE' ? new Error('Family TV is already running in another window.') : e)).listen(PORT, ok));
  fs.writeFileSync(path.join(DATA, 'address.txt'), site);
  say('Opening your home screen on the TV...');
  if (!(await tv.isOn().catch(() => false))) say('The TV is off. Turn it on and your screen will come up.');
  else { watch.awaiting = { screen: 'ours', until: Date.now() + 5000 }; await tv.launchPage(home).catch((e) => say(`(${e.message})`)); }
  watch.start();
  if (BACKGROUND) { setTimeout(() => fs.rmSync(path.join(DATA, 'tries'), { force: true }), 60000); const go = () => update().catch((e) => say(`(No update: ${e.message})`)); setTimeout(go, 5000); setInterval(go, 5 * 60000); }
  // The TV stopped answering at its address: if it turned up at another one, save that and start again.
  if (BACKGROUND) { let miss = 0, busy = false; setInterval(async () => {
    if (busy) return; busy = true;
    try { if (await answers(host, 1500)) miss = 0; else if (++miss === 2 || miss === 8 || miss % 30 === 0) { const h = await moved({ host, model, token }); if (h) { save({ ...read(SAVED), host: h }); say(`The TV has a new address: ${h}`); process.exit(0); } } } catch {} finally { busy = false; }
  }, 30000); }
  // New address after changing Wi-Fi: stop, and the Mac starts this again with the right one.
  if (BACKGROUND && !ip.startsWith('127.')) setInterval(() => { const now = mine(); if (now.length && !now.includes(ip)) process.exit(0); }, 30000);
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { watch.stop(); tv.close(); server.closeAllConnections(); say('\nStopped. The TV is back to normal.'); process.exit(0); });
}
main().catch((e) => { say('\n' + e.message); process.exit(1); });
