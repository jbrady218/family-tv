// Scores, games, weather, show times and headlines, looked up by this computer. No accounts, no Claude.
import { F1 } from './catalog.js';
const DAY = 864e5;
const cache = new Map();
async function get(url, ms, as = 'json') {
  const c = cache.get(url);
  if (c && Date.now() - c.at < ms) return c.v;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'Mozilla/5.0 FamilyTV' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const v = as === 'json' ? await r.json() : await r.text();
    cache.set(url, { at: Date.now(), v });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return v;
  } catch (e) { if (c) return c.v; throw e; } // an old answer beats none
}
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\b(fc|cf|afc|the)\b/g, ' ').replace(/\s+/g, ' ').trim();

// ----- Sports, from ESPN's public scoreboards
const LEAGUES = [
  ['football/nfl', 'NFL', 'football', /^(nfl|national football league)$/], ['football/college-football', 'NCAAF', 'football', /^(college football|ncaa football|cfb|ncaaf)$/],
  ['basketball/nba', 'NBA', 'basketball', /^nba$/], ['hockey/nhl', 'NHL', 'hockey', /^nhl$/], ['baseball/mlb', 'MLB', 'baseball', /^mlb$/],
  ['soccer/eng.1', 'EPL', 'soccer', /^(english )?premier league$|^epl$/], ['soccer/usa.1', 'MLS', 'soccer', /^mls$|^major league soccer$/], ['soccer/esp.1', 'La Liga', 'soccer', /^la liga$/],
  ['soccer/uefa.champions', 'UCL', 'soccer', /champions league/], ['basketball/mens-college-basketball', 'NCAAB', 'basketball', /^(mens )?college basketball$|^ncaab$/], ['basketball/wnba', 'WNBA', 'basketball', /^wnba$/],
  ['basketball/womens-college-basketball', 'NCAAW', 'basketball', /^womens? s? ?college basketball$/, true], // extra: only when that league itself is followed
].map(([path, name, sport, is, extra]) => ({ path, name, sport, is, extra }));
// Without a group, college scoreboards list only games with a ranked team, which leaves out most bowls.
const GROUP = { 'football/college-football': 'groups=80', 'basketball/mens-college-basketball': 'groups=50', 'basketball/womens-college-basketball': 'groups=50' };
const board = (l, q = '') => { const g = GROUP[l.path], all = [q.replace(/^\?/, ''), g && `${g}&limit=200`].filter(Boolean).join('&'); return `https://site.api.espn.com/apis/site/v2/sports/${l.path}/scoreboard${all ? '?' + all : ''}`; };

function game(e, l) {
  const c = e?.competitions?.[0], side = (w) => c?.competitors?.find((x) => x.homeAway === w), h = side('home'), a = side('away'), st = (c?.status || e?.status)?.type;
  if (!h?.team || !a?.team || !st) return null;
  const t = (x) => ({ short: x.team.shortDisplayName || x.team.name || x.team.displayName, names: [x.team.displayName, x.team.shortDisplayName, x.team.location, x.team.abbreviation].map(norm), color: '#' + (x.team.color || '333333'), score: Number(x.score), rank: x.curatedRank?.current ?? 99 });
  const note = (c.notes || []).map((n) => n.headline).filter(Boolean)[0] || '', H = t(h), A = t(a), top = Math.max(H.rank < 26 ? 26 - H.rank : 0, 0) + Math.max(A.rank < 26 ? 26 - A.rank : 0, 0);
  const tv = [...new Set([...(c.broadcasts || []).flatMap((b) => b.names || []), ...(c.geoBroadcasts || []).filter((b) => b.market?.type === 'National').map((b) => b.media?.shortName)].filter(Boolean))];
  let big = 3; if (tv.some((n) => /abc|espn|fox|nbc|cbs|tnt|prime|peacock|netflix/i.test(n))) big = 4; if (top > 20) big = 6; else if (top > 0) big = Math.max(big, 5);
  if (l.path === 'football/nfl' && tv.some((n) => /abc|espn|nbc|prime|netflix/i.test(n))) big = 7; // the night games everyone watches
  if (/bowl/i.test(note)) big = 9; if (e.season?.type === 3 && /nfl|nba|nhl|mlb/.test(l.path)) big = 8;
  if (/winter classic|stadium series|all.star|christmas/i.test(note)) big = 7; if (/playoff|quarterfinal|semifinal/i.test(note)) big = l.sport === 'football' ? 10 : 8; if (/championship|super bowl|world series|stanley cup final|nba finals/i.test(note)) big = 10;
  return { id: e.id, l, home: H, away: A, note, tv, big, state: st.state === 'in' ? 'live' : st.state === 'post' ? 'final' : 'soon', off: /postponed|canceled|cancelled/i.test(st.name || ''), status: st.shortDetail || st.detail || '', start: e.date, at: Date.parse(e.date), url: e.links?.find((x) => /^https:/.test(x.href))?.href || '' };
}
// A follow is a league ("NFL") or a team ("BYU Football": the sport narrows it down).
const isF1 = (t) => /\((f1|formula 1)\)\s*$|^\s*(f1|formula (1|one))\s*$/i.test(t);
const parse = (teams) => (teams || []).filter((t) => !isF1(t)).map((raw) => { const n = norm(raw), l = LEAGUES.find((x) => x.is.test(n)); if (l) return { league: l }; const sport = /\b(football|basketball|baseball|hockey|soccer)\b/.exec(n)?.[1]; return { team: n.replace(/\b(football|basketball|baseball|hockey|soccer|mens|womens)\b/g, ' ').replace(/\s+/g, ' ').trim() || n, sport }; });
const plays = (g, f) => !!f.team && (!f.sport || f.sport === g.l.sport) && [g.home, g.away].some((t) => t.names.includes(f.team));
const wide = new Map(); // league -> { at, games, used }
const local = (t) => { const d = new Date(t); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
async function league(l) { // one request a day of games; days gone by are kept, since finals don't change
  const w = wide.get(l.path);
  if (w && Date.now() - w.at < (w.used ? 30 * 60e3 : 6 * 36e5)) return w.games;
  const back = l.sport === 'football' ? 7 : 3, games = new Map(); let ok = 0;
  for (let d = -back; d <= 4; d += 4) await Promise.all([0, 1, 2, 3].map((x) => d + x).filter((x) => x <= 4).map(async (x) => {
    try { const j = await get(board(l, `?dates=${local(Date.now() + x * DAY)}`), x < -1 ? 2 * DAY : x < 2 ? 10 * 60e3 : 3 * 36e5); ok++; for (const e of j.events || []) { const g = game(e, l); if (g && !g.off) games.set(g.id, g); } } catch {}
  }));
  if (!ok) throw new Error(`${l.name} unreachable`);
  wide.set(l.path, { at: Date.now(), games, used: false }); return games;
}
async function sports(teams) {
  const want = parse(teams); if (!want.length) return { mine: [], want };
  const byTeam = want.some((f) => f.team), sel = LEAGUES.filter((l) => (byTeam && !l.extra) || want.some((f) => f.league === l)), out = []; let ok = 0;
  await Promise.all(sel.map(async (l) => {
    let games; try { games = await league(l); ok++; } catch { return; }
    const rel = (g) => want.some((f) => f.league === l || plays(g, f)), now = Date.now();
    let mine = [...games.values()].filter(rel); if (mine.length) wide.get(l.path).used = true;
    if (mine.some((g) => g.state !== 'final' && g.at < now + 10 * 60e3 && g.at > now - 8 * 36e5)) { // something is on: get today's scores fresh
      try { for (const e of (await get(board(l), 45e3)).events || []) { const g = game(e, l); if (g) games.set(g.id, g); } mine = [...games.values()].filter(rel); } catch {}
    }
    out.push(...mine.map((g) => ({ ...g, own: want.some((f) => plays(g, f)) })));
  }));
  if (!ok) throw new Error('sports unreachable');
  return { mine: out, want };
}
// The name fans use, without the sponsor: "Kinder's Texas Bowl" is the Texas Bowl.
const famous = (n) => /(winter classic|stadium series|super bowl|(?:las vegas|new mexico|new orleans|fort worth|armed forces|first responder|(?:[a-z-]+)) bowl|world series|stanley cup final|nba finals)/i.exec(n || '')?.[1] || '';
const asEvent = (g) => { const f = famous(g.note); return { kind: 'event', title: `${g.away.short} vs ${g.home.short}${f && f.length < 24 ? ' ' + f : ''}`, name: g.note || g.l.name, start: g.start, channel: g.tv.join(', '), url: '', sport: g.l.sport, colors: [g.away.color, g.home.color], big: Math.min(10, g.big + (g.own ? 1 : 0)) }; };

// ----- Formula 1: one race weekend at a time. A follow is the whole sport, a team or a driver.
const GPS = /(australian|chinese|japanese|bahrain|saudi arabian|miami|emilia.romagna|monaco|barcelona.catalunya|barcelona|spanish|madrid|canadian|austrian|british|belgian|hungarian|dutch|italian|azerbaijan|singapore|united states|mexico city|mexican|s[aã]o paulo|brazilian|las vegas|qatar|abu dhabi|portuguese|turkish) (gp|grand prix)\s*$/i;
async function race(teams) {
  const follow = (teams || []).filter(isF1); if (!follow.length) return null;
  const url = 'https://site.api.espn.com/apis/site/v2/sports/racing/f1/scoreboard', pull = async (ms) => {
    const now = Date.now(), all = ((await get(url, ms)).events || []).map((e) => ({ e, c: e.competitions?.find((c) => c.type?.abbreviation === 'Race') })).filter((x) => x.c).sort((a, b) => Date.parse(a.c.date) - Date.parse(b.c.date));
    return all.find((x) => Date.parse(x.c.date) > now - 3 * DAY) || all.at(-1);
  };
  let hit = await pull(30 * 60e3); if (!hit) return null;
  const at = Date.parse(hit.c.date); if (Date.now() > at - 10 * 60e3 && Date.now() < at + 5 * 36e5) hit = await pull(45e3) || hit;
  const { e, c } = hit, st = c.status?.type || {}, state = st.state === 'in' ? 'live' : st.state === 'post' ? 'final' : 'soon', raw = e.shortName || e.name || 'Grand Prix', g = GPS.exec(raw);
  const order = state === 'soon' ? [] : [...(c.competitors || [])].filter((x) => x.order > 0).sort((a, b) => a.order - b.order).map((x) => ({ n: x.order, name: x.athlete?.displayName || '' }));
  const names = follow.map((f) => f.replace(/\s*\([^)]*\)\s*$/, '').trim()), all = names.some((n) => /^(f1|formula)/i.test(n));
  const drivers = [...new Set(names.flatMap((n) => { const t = F1.find(([x]) => norm(x) === norm(n)); return t ? t.slice(1) : /^(f1|formula)/i.test(n) ? [] : [n]; }))];
  return { title: g ? g[0].trim().replace(/grand prix/i, 'GP').replace(/^./, (x) => x.toUpperCase()) : raw, start: c.date, at, state, status: st.shortDetail || '', tv: [...new Set((c.broadcasts || []).flatMap((b) => b.names || []))], order, all, drivers, off: /cancel|postpone/i.test(st.name || '') };
}
const last1 = (n) => n.split(' ').at(-1), nth = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
const raceScores = (r) => {
  if (!r || r.off || (r.state === 'final' && r.at < Date.now() - 7 * DAY)) return [];
  const one = (home) => ({ league: 'F1', away: r.title, home, awayScore: null, homeScore: null, awayColor: '#e10600', homeColor: '#8b97a8', big: 6, state: r.state, status: r.status, start: r.start, url: '' });
  const first = r.order[0]?.name, lead = r.state === 'soon' ? r.tv[0] || 'Race' : first ? `${r.state === 'live' ? 'Leading' : 'Winner'}: ${last1(first)}` : 'Race';
  const mine = r.drivers.map((d) => { const p = r.order.find((x) => norm(x.name) === norm(d)); return p && `${last1(d)}: ${nth(p.n)}`; }).filter(Boolean).slice(0, 4);
  return [...(r.all || !mine.length ? [lead] : []), ...mine].map(one);
};
const raceEvent = (r, days) => (r && !r.off && r.state !== 'final' && r.at < Date.now() + days * DAY ? [{ kind: 'event', title: r.title, name: 'Formula 1', start: r.start, channel: r.tv.join(', '), url: '', sport: 'racing', colors: ['#15151e', '#e10600'], big: 8 }] : []);

// ----- YouTube channels: what they posted last, from each channel's public feed. No sign-in, and nothing about who is watching.
const CHAN = /^https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})$/;
const channelId = (u) => CHAN.exec(u || '')?.[1] || '';
async function newest(id, ms = 30 * 60e3) {
  const x = await get(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, ms, 'text');
  return (x.match(/<entry>[\s\S]*?<\/entry>/g) || []).map((e) => ({ id: tag(e, 'yt:videoId'), title: tag(e, 'title'), at: Date.parse(tag(e, 'published')), short: /\/shorts\//.test(e) })).filter((v) => /^[\w-]{11}$/.test(v.id) && v.at).sort((a, b) => b.at - a.at);
}
/** The video to play: the newest full one, or the newest short if that is all there is. */
const newestVideo = async (id) => { const l = await newest(id); return l.find((v) => !v.short) || l[0]; };
/** A channel by its name or its link. The name has to match, so a look-alike is never picked quietly. */
async function channel(text) {
  const t = String(text).trim(), direct = /youtube\.com\/channel\/(UC[\w-]{22})/.exec(t)?.[1], handle = /youtube\.com\/(@[\w.-]+)/.exec(t)?.[1] || /^@[\w.-]+$/.exec(t)?.[0];
  const un = (s) => { try { return JSON.parse(`"${s}"`); } catch { return s; } }, made = (id, name) => ({ id, name: name.slice(0, 40), url: `https://www.youtube.com/channel/${id}` });
  if (direct) return made(direct, tag(await get(`https://www.youtube.com/feeds/videos.xml?channel_id=${direct}`, 36e5, 'text'), 'title') || 'YouTube channel');
  if (!handle) {
    const h = await get(`https://www.youtube.com/results?search_query=${encodeURIComponent(t)}&sp=EgIQAg%3D%3D&hl=en`, DAY, 'text');
    const l = [...h.matchAll(/"channelRenderer":\{"channelId":"(UC[\w-]{22})","title":\{"simpleText":"((?:[^"\\]|\\.)*)"/g)].map((m) => ({ id: m[1], name: un(m[2]) })), flat = (s) => norm(s).replace(/ /g, '');
    const hit = l.find((x) => flat(x.name) === flat(t)); if (hit) return made(hit.id, hit.name);
    throw Object.assign(new Error('no such channel'), { near: l.slice(0, 5).map((x) => made(x.id, x.name)) });
  }
  const h = await get(`https://www.youtube.com/${handle}?hl=en`, DAY, 'text'), id = /"externalId":"(UC[\w-]{22})"/.exec(h)?.[1] || /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(h)?.[1];
  if (!id) throw new Error('no such channel');
  return made(id, ent(/<meta property="og:title" content="([^"]+)"/.exec(h)?.[1] || handle));
}
async function videos(k) {
  const l = (k.shows || []).filter((s) => channelId(s.url)).slice(0, 12), now = Date.now();
  const got = await Promise.allSettled(l.map(async (s) => ({ s, v: await newestVideo(channelId(s.url)) })));
  return got.filter((r) => r.value?.v?.at > now - 2 * DAY).map(({ value: { s, v } }) => ({ kind: 'episode', video: true, title: `New video: ${s.name}`, name: cut(v.title, 60), start: new Date(v.at).toISOString(), channel: 'YouTube', url: s.url, sport: 'show', colors: ['#2b0a0a', '#c4302b'], big: v.at > now - DAY ? 6 : 4 }));
}

// ----- Who's in this?
async function cast({ name, season, number }) {
  const s0 = await maze(LONG[String(name).toLowerCase()] || name), s = await get(`https://api.tvmaze.com/shows/${s0.id}?embed[]=cast&embed[]=episodes`, DAY);
  const face = (x) => ({ name: x.person?.name || '', as: x.self ? 'Themselves' : x.character?.name || '', pic: PICTURE.test(x.person?.image?.medium || '') ? x.person.image.medium : '' }), one = (l) => [...new Map((l || []).map(face).filter((x) => x.name).map((x) => [x.name, x])).values()];
  const eps = (s._embedded?.episodes || []).filter((e) => e.number && !(Date.parse(e.airstamp) > Date.now())), i = Math.max(0, eps.findIndex((e) => e.season === +season && e.number === +number)), e = eps[i];
  const guests = e ? one(await get(`https://api.tvmaze.com/episodes/${e.id}/guestcast`, DAY).catch(() => [])) : [], at = (x) => (x ? [x.season, x.number] : null), imdb = /^tt\d+$/.exec(s.externals?.imdb || '')?.[0];
  return { name: s.name, cast: one(s._embedded?.cast).slice(0, 12), guests: guests.slice(0, 12), episode: e ? { season: e.season, number: e.number, name: e.name || '' } : null, before: at(eps[i - 1]), after: at(eps[i + 1]), up: at(eps.find((x) => x.season > (e?.season ?? 0))), down: at(eps.find((x) => x.season === [...new Set(eps.map((y) => y.season))].filter((y) => y < (e?.season ?? 0)).at(-1))), imdb: imdb ? `https://www.imdb.com/title/${imdb}/` : '' };
}

async function scores(k) {
  const [all, r] = await Promise.allSettled([sports(k.teams), race(k.teams)]), f1 = raceScores(r.value); if (all.status === 'rejected' && !f1.length) throw all.reason;
  const { mine, want } = all.value || { mine: [], want: [] }, now = Date.now(), pick = new Map(), add = (g) => g && pick.set(g.id, g);
  for (const f of want.filter((x) => x.team)) { const m = mine.filter((g) => plays(g, f)).sort((a, b) => a.at - b.at); add(m.filter((g) => g.state === 'final').at(-1)); add(m.find((g) => g.state === 'live')); add(m.find((g) => g.state === 'soon')); }
  const worth = (g) => (g.state === 'live' ? 100 : 40 - Math.abs(now - g.at) / DAY * 8) + g.big * 4 + (g.own ? 12 : 0);
  for (const g of mine.filter((g) => g.at < now + 3 * DAY && g.at > now - 7 * DAY).sort((a, b) => worth(b) - worth(a))) { if (pick.size >= 16) break; add(g); }
  return { scores: [...f1, ...[...pick.values()].map((g) => ({ league: g.l.name, away: g.away.short, home: g.home.short, awayScore: g.state === 'soon' ? null : g.away.score, homeScore: g.state === 'soon' ? null : g.home.score, awayColor: g.away.color, homeColor: g.home.color, big: g.big, state: g.state, status: g.status, start: g.start, url: '' }))] };
}
async function games(k) {
  const [all, r] = await Promise.allSettled([sports(k.teams), race(k.teams)]), f1 = raceEvent(r.value, 120); if (all.status === 'rejected' && !f1.length) throw all.reason;
  const mine = all.value?.mine || [], now = Date.now();
  const next = mine.filter((g) => g.state !== 'final' && g.at < now + 7 * DAY).sort((a, b) => (b.own * 3 + b.big) - (a.own * 3 + a.big) || a.at - b.at).slice(0, 4).sort((a, b) => a.at - b.at);
  return { games: [...next.map((g) => ({ title: `${g.away.short} at ${g.home.short}`, start: g.start, channel: g.tv.join(', '), url: '', big: g.big })), ...f1.map(({ title, start, channel }) => ({ title, start, channel, url: '', big: 8 }))].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)) };
}

// ----- When shows are on, from TVmaze
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
async function maze(n) { // an exact name, never a near miss; if several, the one on now or the newest
  const hit = (await get(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(n)}`, 2 * DAY)).map((x) => x.show).filter((s) => norm(s.name) === norm(n)).sort((a, b) => (b.status === 'Running') - (a.status === 'Running') || String(b.premiered).localeCompare(String(a.premiered)))[0];
  if (!hit) throw new Error('no such show');
  return get(`https://api.tvmaze.com/shows/${hit.id}?embed[]=nextepisode&embed[]=previousepisode`, 6 * 36e5);
}
const LONG = { 'the herd': 'The Herd with Colin Cowherd' };
/** How far the show's time zone is from this computer's, in minutes. */
const shift = (zone) => { try { const d = new Date(), m = (z) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(d).map((x) => [x.type, +x.value])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 6e4; }; return m(undefined) - m(zone); } catch { return 0; } };
async function shows(k, before) {
  const old = (n) => before?.shows?.find((x) => x?.name === n);
  return { shows: await Promise.all((k.shows || []).slice(0, 16).map(async ({ name, url }) => {
    const none = { name, regular: null, today: 'no', latest: null, next: null, episode: '', channel: '' };
    if (channelId(url)) return none; // a YouTube channel, not a TV show
    try {
      const s = await maze(LONG[name.toLowerCase()] || name), prev = s._embedded?.previousepisode, next = s._embedded?.nextepisode, now = Date.now(), at = (e) => Date.parse(e?.airstamp);
      const channel = s.network?.name || s.webChannel?.name || '', running = s.status === 'Running', out = { ...none, channel };
      if (running && s.schedule?.days?.length >= 3 && s.schedule.time) {
        const [h, m] = s.schedule.time.split(':').map(Number), t = h * 60 + m + shift(s.network?.country?.timezone || 'America/New_York'), roll = Math.floor(t / 1440), min = ((t % 1440) + 1440) % 1440;
        out.regular = { days: s.schedule.days.map((d) => (DAYS.indexOf(d) + roll + 7) % 7), time: `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`, minutes: s.averageRuntime || s.runtime || 60 }; out.today = 'unknown';
      } else if (old(name)?.regular) return { ...old(name), today: 'unknown' };
      if (at(prev) > now - 4 * DAY && at(prev) <= now) { out.latest = prev.airstamp; out.episode = `Episode ${prev.number || ''}`.trim(); }
      if (at(next) < now + 14 * DAY) { out.next = next.airstamp; out.episode ||= `Episode ${next.number || ''}`.trim(); }
      if (!out.latest && !out.next && Date.parse(old(name)?.next) > now) return old(name);
      return out;
    } catch { return old(name) || none; }
  })) };
}

// ----- Headlines, from Bing News feeds
const ent = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&quot;/g, '"').replace(/&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
const tag = (x, t) => ent(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i').exec(x)?.[1] || '');
const DULL = /how to watch|live stream|odds|prediction|best bets|picks|parlay|fantasy|start time|tv channel|injury report|tickets|preview|promo code|coupon|deals?\b|\b(warning|danger|backcountry|skiers?|snowpack)\b/i;
const NOTKIDS = /\b(kill|killed|murder|dead|dies|died|death|rape|sex|sexual|nude|porn|shoot|shooting|shot dead|stab|assault|abuse|arrest|suicide|overdose|drug|nsfw|gun)\w*/i;
const TRUSTED = /\b(espn|cbs|nbc|fox|abc|yahoo|sports illustrated|athletic|bleacher report|associated press|ap news|reuters|denver post|denver gazette|9news|ksl|deseret|salt lake tribune|nhl|nba|nfl|mlb|mls|variety|deadline|hollywood reporter|entertainment weekly|people|tvline|tv insider|collider|ign|rolling stone|usa today|npr|bbc|sky sports|cnn)\b/i;
const TVISH = /\b(season|episodes?|series|show|sitcom|cast|star|stars|finale|premieres?|trailer|reboot|revival|reunion|spinoff|hbo|netflix|disney|peacock|hulu|paramount|fox|fs1|amazon|streaming)\b/i;
/** What to search for, and what a headline must say to really be about it. "Friends" alone would match any story about friendship. */
const topicsOf = (k) => {
  const teams = (k.teams || []).filter((x) => !isF1(x) && !LEAGUES.some((l) => l.is.test(norm(x)))).map((t) => { const w = t.replace(/\b(football|basketball|baseball|hockey|soccer)\b/gi, '').trim(), last = w.split(' ').at(-1); return { name: t, q: `"${w}"`, is: (h) => new RegExp(`\\b${last.replace(/[^\w]/g, '.')}\\b`).test(h) }; });
  const shows = wants(k).map((n) => ({ name: n, q: `"${n}" ${LONG[n.toLowerCase()] ? '' : 'TV show'}`, is: (h) => h.includes(n.replace(/ with .*/, '')) && TVISH.test(h.replace(n, '')) }));
  const out = []; for (let i = 0; i < Math.max(teams.length, shows.length); i++) out.push(...[teams[i], shows[i]].filter(Boolean)); return out;
};
async function news(topics) {
  const lists = await Promise.allSettled(topics.slice(0, 14).map(async (t) => {
    const x = await get(`https://www.bing.com/news/search?q=${encodeURIComponent(t.q)}&format=rss`, 45 * 60e3, 'text');
    return (x.match(/<item>[\s\S]*?<\/item>/gi) || []).map((i) => ({ topic: t.name, title: tag(i, 'title'), source: tag(i, 'News:Source').replace(/ on MSN$/i, ''), at: Date.parse(tag(i, 'pubDate')) }))
      .filter((n) => n.title && n.at > Date.now() - 2 * DAY && TRUSTED.test(n.source) && t.is(n.title) && !n.title.includes('?') && !DULL.test(n.title) && !NOTKIDS.test(n.title));
  }));
  if (lists.length && lists.every((l) => l.status === 'rejected')) throw new Error('news unreachable');
  return lists.map((l) => l.value || []).filter((l) => l.length);
}
const wants = (k) => [...new Set([...(k.follow || []), ...(k.shows || []).filter((s) => !channelId(s.url)).map((s) => LONG[s.name.toLowerCase()] || s.name)].filter(Boolean))];
const cut = (s, n) => (s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '') + '…');
async function more(k) { // one from each thing they like, so no topic takes over. Just to read: no links to articles.
  const lists = await news(topicsOf(k)), out = [];
  for (let i = 0; i < 3 && out.length < 6; i++) for (const l of lists) if (l[i] && out.length < 6) out.push({ title: cut(l[i].title, 60), note: l[i].topic, source: l[i].source, url: '' });
  return { items: out };
}
async function episodes(k, before) {
  const { shows: l } = await shows(k, before), now = Date.now();
  return l.filter((s) => !s.regular && (s.latest || s.next)).map((s) => ({ kind: 'episode', title: s.name, name: s.episode, start: s.latest || s.next, channel: s.channel, url: '', sport: 'show', colors: ['#2a1a5e', '#c9a227'], big: Date.parse(s.latest || s.next) > now - DAY ? 6 : 4 }));
}
async function event(k, before) {
  const now = Date.now(), [g, e, r, v] = await Promise.allSettled([sports(k.teams), episodes(k, before), race(k.teams), videos(k)]), extra = [...raceEvent(r.value, 4), ...(v.value || [])];
  if (g.status === 'rejected' && !e.value?.length && !extra.length) throw g.reason; // keep the last answer, don't replace it with nothing
  const today = new Date().toDateString(), later = (x) => (new Date(x.start).toDateString() === today || Date.parse(x.start) < now ? 0 : 1);
  return { events: [...(g.value?.mine || []).filter((x) => x.state !== 'final' && x.at < now + 2 * DAY).map(asEvent).sort((a, b) => later(a) - later(b) || b.big - a.big || Date.parse(a.start) - Date.parse(b.start)).slice(0, 8), ...(e.value || []), ...extra] };
}
/** The biggest thing to watch today: a big game or a new episode, never an article. */
const main = event;

// ----- Weather, from Open-Meteo
const ST = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
const sky = (c) => (c === 0 ? 'sun' : c <= 2 ? 'partly' : c === 3 ? 'cloud' : c <= 48 ? 'fog' : c >= 95 ? 'storm' : (c >= 71 && c <= 77) || c === 85 || c === 86 ? 'snow' : 'rain');
async function weather(k) {
  const [town, state = ''] = String(k.city).split(',').map((x) => x.trim()), full = ST[state.toUpperCase()] || state;
  const f = (await get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(town)}&count=20&language=en&format=json`, 30 * DAY)).results || [];
  const same = f.filter((x) => norm(x.name) === norm(town)), from = same.length ? same : f; // an exact name beats a longer one
  const p = from.find((x) => full && norm(x.admin1) === norm(full)) || from.find((x) => x.country_code === 'US') || from[0]; if (!p) return { days: [] };
  const us = p.country_code === 'US', w = await get(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset&temperature_unit=${us ? 'fahrenheit' : 'celsius'}&timezone=auto&forecast_days=3`, 9 * 60e3), d = w.daily, c = w.current, night = c?.is_day === 0 ? { sun: 'moon', partly: 'moony' } : {};
  return { place: `${p.name}, ${Object.keys(ST).find((s) => ST[s] === p.admin1) || p.country || ''}`, near: false, unit: us ? 'F' : 'C', now: Number.isFinite(c?.temperature_2m) ? { temp: c.temperature_2m, sky: night[sky(c.weather_code)] || sky(c.weather_code) } : null, sun: { rise: d.sunrise?.[0] || '', set: d.sunset?.[0] || '' }, days: d.time.map((date, i) => ({ date, high: d.temperature_2m_max[i], low: d.temperature_2m_min[i], sky: sky(d.weather_code[i]), rain: d.precipitation_probability_max?.[i] ?? 0 })), url: '' };
}

// ----- Adding a show by name: which of their apps has it
async function find(name) {
  const s = await maze(name), c = s.network?.name || s.webChannel?.name || '';
  const at = [[/netflix/i, 'https://www.netflix.com/search?q='], [/disney/i, 'https://www.disneyplus.com'], [/hbo|max/i, 'https://www.hbomax.com'], [/prime/i, 'https://www.primevideo.com'], [/hulu|fx/i, 'https://www.hulu.com'], [/apple/i, 'https://tv.apple.com'], [/peacock|nbc|usa/i, 'https://www.peacocktv.com'], [/paramount|cbs/i, 'https://www.paramountplus.com']].find(([x]) => x.test(c))?.[1];
  return { name: s.name, channel: c, url: at ? at + (at.endsWith('=') ? encodeURIComponent(s.name) : '') : 'https://tv.youtube.com' };
}
/** Posters and wide pictures for a title, from TVmaze, to choose from. */
const PICTURE = /^https:\/\/static\.tvmaze\.com\/[\w./-]+\.(jpe?g|png|webp)$/i;
async function pictures(name) {
  const found = (await get(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(name)}`, 2 * DAY)).map((x) => x.show).sort((a, b) => (norm(b.name) === norm(name)) - (norm(a.name) === norm(name))).slice(0, 4);
  const sets = await Promise.all(found.map(async (s, i) => {
    const all = (await get(`https://api.tvmaze.com/shows/${s.id}/images`, 2 * DAY).catch(() => [])).filter((p) => p.type !== 'typography' && PICTURE.test(p.resolutions?.original?.url || '')).sort((a, b) => b.main - a.main);
    const wide = all.filter((p) => p.type === 'background').slice(0, i ? 1 : 4), tall = all.filter((p) => p.type !== 'background').slice(0, i ? 2 : 8 - wide.length);
    return [...wide, ...tall].map((p) => ({ name: s.name, small: p.resolutions.medium?.url || p.resolutions.original.url, url: p.resolutions.original.url }));
  }));
  return { pictures: sets.flat().slice(0, 12) };
}
export { pictures, PICTURE, cast, channel, channelId, newestVideo };
export const KINDS = { scores, games, shows, more, event, main, weather };
export { find };
