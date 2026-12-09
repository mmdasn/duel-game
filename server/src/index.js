// Per-group leaderboards for "دوئل انگشت‌ها" (Cloudflare Worker + D1).
// Every request carries Telegram's initData. It is checked with the bot token (secret BOT_TOKEN),
// so scores only come from the game opened inside Telegram, and each group (chat_instance) only sees its own table.

const ORIGIN = 'https://mmdasn.github.io';
const GAMES = { reaction: 2500, tug: 250, snap: 500, needle: 6000, bomb: 500, math: 500, stroop: 500, count: 500, cat: 500 }; // game -> highest believable score
const MAX_AGE = 2 * 86400; // initData older than this is refused
// Telegram iOS reports links tapped inside a group as 'sender' (and some clients omit chat_type), so the
// signed chat_instance - unique per chat - is what separates tables. Only channels are refused.
const NOT_GROUP = ['channel'];

const cors = {
  'Access-Control-Allow-Origin': ORIGIN,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors } });

const enc = new TextEncoder();
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
async function verify(initData, token) {
  if (typeof initData !== 'string' || initData.length > 4096) return null;
  const p = new URLSearchParams(initData), hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const check = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = await hmac('WebAppData', token);
  const calc = hex(await hmac(secret, check));
  if (calc.length !== hash.length) return null;
  let diff = 0; for (let i = 0; i < calc.length; i++) diff |= calc.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff) return null;
  const age = Date.now() / 1000 - Number(p.get('auth_date'));
  if (!(age < MAX_AGE)) return null;
  let user; try { user = JSON.parse(p.get('user') || 'null') } catch { return null }
  if (!user || !Number.isSafeInteger(user.id)) return null;
  return { user, chat: p.get('chat_instance'), chatType: p.get('chat_type') };
}

const cleanName = (s, user) => {
  const n = String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16);
  return n || [user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 16) || 'بازیکن';
};

async function board(db, chat, game, uid) {
  const { results } = await db.prepare('SELECT uid, name, score FROM scores WHERE chat=?1 AND game=?2 ORDER BY score DESC, at ASC LIMIT 10').bind(chat, game).all();
  const me = await db.prepare('SELECT score, at FROM scores WHERE chat=?1 AND game=?2 AND uid=?3').bind(chat, game, uid).first();
  let rank = null;
  if (me) rank = 1 + (await db.prepare('SELECT COUNT(*) AS n FROM scores WHERE chat=?1 AND game=?2 AND (score>?3 OR (score=?3 AND at<?4))').bind(chat, game, me.score, me.at).first()).n;
  const total = (await db.prepare('SELECT COUNT(*) AS n FROM scores WHERE chat=?1 AND game=?2').bind(chat, game).first()).n;
  return { top: results.map((r, i) => ({ rank: i + 1, name: r.name, score: r.score, me: r.uid === uid })), me: me ? { rank, score: me.score } : null, total };
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const path = new URL(req.url).pathname;
    if (req.method === 'GET' && path === '/') return json({ ok: true, service: 'duel-game leaderboards' });
    if (req.method !== 'POST' || !['/score', '/top'].includes(path)) return json({ error: 'not found' }, 404);
    if (!env.BOT_TOKEN) return json({ error: 'server not configured' }, 503);

    let body; try { body = await req.json() } catch { return json({ error: 'bad json' }, 400) }
    const auth = await verify(body.initData, env.BOT_TOKEN);
    if (!auth) return json({ error: 'unauthorized' }, 401);
    if (!auth.chat || NOT_GROUP.includes(auth.chatType)) return json({ error: 'not a group' }, 403);
    const game = String(body.game || '');
    if (!(game in GAMES)) return json({ error: 'unknown game' }, 400);

    if (path === '/score') {
      const score = Number(body.score);
      if (!Number.isInteger(score) || score < 0 || score > GAMES[game]) return json({ error: 'bad score' }, 400);
      const now = Date.now();
      await env.DB.prepare(`INSERT INTO scores (chat, game, uid, name, score, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT (chat, game, uid) DO UPDATE SET
          name = excluded.name,
          at = CASE WHEN excluded.score > scores.score THEN excluded.at ELSE scores.at END,
          score = MAX(scores.score, excluded.score)`)
        .bind(auth.chat, game, auth.user.id, cleanName(body.name, auth.user), score, now).run();
    }
    return json(await board(env.DB, auth.chat, game, auth.user.id));
  },
};
