const e = encodeURIComponent;
const E = process.env;
const clean = s => String(s == null ? '' : s).replace(/"/g, "'").replace(/[\r\n]+/g, ' ');
let BLOCK = 0;
let CACHE = {};

async function get(c, path) {
  if (Date.now() < BLOCK) throw new Error('Provider is rate-limiting; paused for ' + Math.ceil((BLOCK - Date.now()) / 60000) + ' more minutes');
  const r = await fetch(c.base + path, { headers: { 'User-Agent': c.ua, Accept: '*/*' } });
  const t = await r.text();
  if (r.status === 429) {
    const ra = parseInt(r.headers.get('retry-after') || '600', 10);
    BLOCK = Date.now() + Math.min(isNaN(ra) ? 600 : ra, 3600) * 1000;
  }
  if (!r.ok) throw new Error('Provider replied HTTP ' + r.status + ': ' + t.slice(0, 120).replace(/\s+/g, ' '));
  try { return JSON.parse(t); } catch (x) { throw new Error('Provider reply was not valid data: ' + t.slice(0, 120).replace(/\s+/g, ' ')); }
}
const creds = c => 'username=' + e(c.user) + '&password=' + e(c.pass);
const api = (c, action) => get(c, '/player_api.php?' + creds(c) + (action ? '&action=' + action : ''));
const day = n => (n && !isNaN(+n)) ? new Date(+n * 1000).toISOString().slice(0, 10) : 'unknown';

async function account(c) {
  const r = await api(c, '');
  const u = r && r.user_info;
  if (!u || +u.auth === 0) throw new Error('Login rejected (check username, password and server address)');
  const left = u.exp_date ? Math.ceil((+u.exp_date * 1000 - Date.now()) / 86400000) : null;
  return { status: u.status, expires: day(u.exp_date), days_left: left, trial: u.is_trial, active_connections: u.active_cons, max_connections: u.max_connections, created: day(u.created_at) };
}
async function build(c, origin, only) {
  const cats = await api(c, 'get_live_categories');
  const gm = {}; (Array.isArray(cats) ? cats : []).forEach(x => { gm[x.category_id] = x.category_name; });
  const st = await api(c, 'get_live_streams');
  if (!Array.isArray(st)) throw new Error('No channel list returned');
  const words = only ? only.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
  let out = '#EXTM3U url-tvg="' + origin + '/epg.xml?key=' + e(c.key) + '"\n';
  st.forEach(x => {
    const group = gm[x.category_id] || 'Other';
    if (words.length && !words.some(w => group.toLowerCase().includes(w))) return;
    out += '#EXTINF:-1 tvg-id="' + clean(x.epg_channel_id) + '" tvg-name="' + clean(x.name) + '" tvg-logo="' + clean(x.stream_icon)
      + '" tvg-chno="' + clean(x.num) + '" group-title="' + clean(group) + '",' + clean(x.name) + '\n'
      + origin + '/play?key=' + e(c.key) + '&id=' + e(x.stream_id) + '\n';
  });
  return out;
}

module.exports = async (req, res) => {
  const txt = { 'Content-Type': 'text/plain; charset=utf-8' };
  const send = (s, b, h) => { res.writeHead(s, h || txt); res.end(b); };
  const server = (E.XTREAM_SERVER || '').trim().replace(/\/+$/, '');
  const c = { base: server, user: E.XTREAM_USER, pass: E.XTREAM_PASS, key: E.XTREAM_KEY,
    ext: (E.XTREAM_EXT || 'ts').replace(/^\./, ''), ua: E.XTREAM_UA || 'VLC/3.0.20 LibVLC/3.0.20' };
  if (!c.base || !c.user || !c.pass || !c.key) return send(500, 'Set XTREAM_SERVER, XTREAM_USER, XTREAM_PASS and XTREAM_KEY in Vercel environment variables, then redeploy.');
  const q = req.query || {};
  if (q.key !== c.key) return send(401, 'Invalid key');
  const origin = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host);
  try {
    if (q.a === 'check') {
      const a = await account(c);
      return send(200, 'OK: ' + a.status + ', expires ' + a.expires + (a.days_left != null ? ' (' + a.days_left + ' days)' : '') + ', connections ' + a.active_connections + '/' + a.max_connections);
    }
    if (q.a === 'info') return send(200, JSON.stringify(await account(c), null, 1));
    if (q.a === 'epg') return send(302, '', { Location: c.base + '/xmltv.php?' + creds(c), 'Cache-Control': 'no-store' });
    if (q.a === 'play') {
      if (!/^\d+$/.test(q.id || '')) return send(400, 'id required');
      return send(302, '', { Location: c.base + '/live/' + e(c.user) + '/' + e(c.pass) + '/' + q.id + '.' + c.ext, 'Cache-Control': 'no-store' });
    }
    if (q.a === 'playlist') {
      const only = String(q.only || '');
      let hit = CACHE[only];
      if (!hit || Date.now() > hit.exp) {
        try { hit = { text: await build(c, origin, only), exp: Date.now() + 6 * 60 * 60 * 1000 }; CACHE[only] = hit; }
        catch (x) { if (!hit) throw x; hit.exp = Date.now() + 5 * 60 * 1000; }
      }
      return send(200, hit.text, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 's-maxage=3600' });
    }
    return send(404, 'Use /check, /info or /playlist.m3u with ?key=YOUR_KEY');
  } catch (x) {
    console.error('ERR ' + q.a + ' ' + x.message);
    return send(500, 'Error: ' + x.message);
  }
};
