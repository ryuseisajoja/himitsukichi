// ひみつきち みんな版: 友だちと遊ぶ「広場」の置き場所。Museの部屋(Room)とは別の保管庫で、Museの道具からは さわれない
// 置くのは、名前・キャラ・飾り・対戦の手と、自分で はった絵日記・絵はがきだけ。45日使われなければ、ぜんぶ消える
import { DurableObject } from 'cloudflare:workers';

const DAY = 864e5, KEEP = 45 * DAY, MAXDOC = 4e4, MAXPIC = 6e4, MAXN = 130, MAXWS = 16;
const PATH = /^(shared|players|games|runs|bags|deals|gifts|ics|locks|wall|diary)\/[A-Za-z0-9_-]{1,40}$/, PIC = /^(wall|diary)\//, big = p => PIC.test(p) ? MAXPIC : MAXDOC;
const merge = (a, b) => { const o = { ...a }; for (const k in b) { if (k === '__proto__') continue; o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge(o[k] || {}, b[k]) : b[k] } return o };

export class Plaza extends DurableObject {
  constructor(c, e) { super(c, e); this.L = {}; this.G = []; c.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')) }
  async alarm() { const u = await this.ctx.storage.get('u') || 0; if (this.ctx.getWebSockets().length || Date.now() - u < KEEP) return this.ctx.storage.setAlarm(Date.now() + KEEP); await this.ctx.storage.deleteAll() }
  async touch() { const n = Date.now(); if (n - (this.t || 0) < 36e5) return; this.t = n; await this.ctx.storage.put('u', n); await this.ctx.storage.setAlarm(n + KEEP) }

  // ---- 入口の番人: 同じ所からの ためしすぎを止める（記録は のこさない） ----
  async pass(n, ms) { const t = Date.now(); this.G = this.G.filter(x => x > t - ms); if (this.G.length >= n) return false; this.G.push(t); return true }

  // ---- とびら: 部屋番号＋パスワードから作った長いかぎ → 部屋の行き先 ----
  async door(rid) { const d = await this.ctx.storage.get('door'); if (!rid) { if (d) await this.touch(); return d || null } if (d) return null; await this.ctx.storage.put('door', rid); await this.touch(); return rid }

  // ---- 部屋 ----
  async fetch(q) {
    if (q.headers.get('upgrade') !== 'websocket') return new Response(null, { status: 426 });
    if (new URL(q.url).pathname === '/plaza/match') { if (this.ctx.getWebSockets().length >= 400) return new Response(null, { status: 503 }); const [a, b] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(b); b.serializeAttachment({ mt: 1, t: 0, n: 0 }); await this.touch(); return new Response(null, { status: 101, webSocket: a }) }
    if (this.ctx.getWebSockets().length >= MAXWS) return new Response(null, { status: 503 });
    const [a, b] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(b); await this.touch();
    const A = await this.all(), P = []; for (const k in A) if (PIC.test(k)) { P.push([k, A[k]]); delete A[k] } b.send(JSON.stringify({ all: A })); for (const [p, v] of P) b.send(JSON.stringify({ p, v })); return new Response(null, { status: 101, webSocket: a });
  }
  async all() { const o = {}; for (const [k, v] of await this.ctx.storage.list({ prefix: 'd:' })) o[k.slice(2)] = v; return o }
  tell(p, v) { const s = JSON.stringify({ p, v }); for (const w of this.ctx.getWebSockets()) try { w.send(s) } catch { } }
  async webSocketMessage(w, m) {
    if (typeof m !== 'string' || m.length > MAXPIC + 2000) return w.close(1009, 'too large');
    let a; try { a = JSON.parse(m) } catch { return w.close(1007, 'bad') }
    const c = w.deserializeAttachment() || { t: 0, n: 0 }, s = Math.floor(Date.now() / 1e4); if (c.t !== s) { c.t = s; c.n = 0 } c.n++; w.serializeAttachment(c); if (c.n > (c.mt ? 40 : 160)) return w.close(1008, 'too fast'); if (c.mt) return this.mt(w, a, c);
    const re = (o) => { try { w.send(JSON.stringify({ i: a.i, ...o })) } catch { } }, S = this.ctx.storage, k = 'd:' + a.p;
    if (!PATH.test(a.p || '')) return re({ e: 'invalid_argument' });
    if (a.o === 'lock') { const n = Date.now(), l = this.L[a.p]; if (l && l.e > n && l.h !== a.h) return re({ r: false }); this.L[a.p] = { h: String(a.h).slice(0, 60), e: n + Math.min(3e4, Math.max(0, +a.ms || 0)) }; return re({ r: true }) }
    if (a.o === 'del') { await S.delete(k); this.tell(a.p, null); await this.touch(); return re({ r: 1 }) }
    if (a.o !== 'set' && a.o !== 'upd') return re({ e: 'invalid_argument' });
    if (!a.v || typeof a.v !== 'object' || Array.isArray(a.v)) return re({ e: 'invalid_argument' });
    const old = await S.get(k); if (a.o === 'upd' && !old) return re({ e: 'none' });
    const v = a.o === 'upd' ? merge(old, a.v) : a.v; if (JSON.stringify(v).length > big(a.p)) return re({ e: 'invalid_argument' });
    if (!old && (await S.list({ prefix: 'd:' })).size >= MAXN) return re({ e: 'invalid_argument' });
    await S.put(k, v); this.tell(a.p, v); await this.touch(); re({ r: 1 });
  }

  // ==== チーム: 名前・町の名前・その日の点。点は「1人 1日 50点まで」で、受けとる側で 上限をかける ====
  async mem() { const n = Date.now(); let c = 0; for (const [, v] of await this.ctx.storage.list({ prefix: 'd:players/' })) if (n - (+v?.seen || 0) < 14 * DAY) c++; return Math.min(4, c) }
  async pts(w) { const o = await this.ctx.storage.get('pt:' + w) || {}; let s = 0; for (const k in o) for (const d in o[k]) s += o[k][d]; return s }
  async team(o) {
    const S = this.ctx.storage, d = jday(), w = jweek(d), rk = x => this.env.PLAZA.get(this.env.PLAZA.idFromName('rank:' + x)); let t = await S.get('team');
    if (!await S.get('d:shared/cfg')) return { error: 'gone' }; await this.touch(); const m = await this.mem();
    if (o.op === 'name') {
      if (m < 2 && !t) return { error: 'few' }; const n = tname(o.n), c = tname(o.t); if (!n || !c) return { error: 'word' };
      if (t && t.ch === d && (t.x || 0) >= 3) return { error: 'day' };
      t = { id: t?.id || crypto.randomUUID().slice(0, 13), n, t: c, ch: d, x: t?.ch === d ? (t.x || 0) + 1 : 1 }; await S.put('team', t); const v = { n, t: c }; await S.put('d:shared/team', v); this.tell('shared/team', v);
    }
    if (!t) return { m, w }; const who = String((await S.get('d:shared/seats'))?.[o.s]?.d || o.s).slice(0, 40);
    if (o.op === 'pt' && /^[0-3]$/.test(o.s) && await S.get('d:players/' + o.s)) {
      const k = 'pt:' + w, a = await S.get(k) || {}; if (a[o.s] && !a[who] && who !== o.s) { a[who] = a[o.s]; delete a[o.s] } const full = !a[who] && Object.keys(a).length >= 6, q = full ? {} : a[who] ||= {}, g = await S.get('pg') || {}, l = g[who]?.d === d ? g[who] : { d, t: Date.now() - 18e5, p: 0 },
        // 1回の遊びには 時間が かかるので、すぎた時間より 速くは ふえない（30秒で 5点まで）
        cap = l.p + 5 + Math.floor((Date.now() - l.t) / 3e4) * 5, p = Math.max(0, Math.min(50, cap, Math.floor(+o.p) || 0)); if (p > l.p) { g[who] = { d, t: Date.now(), p }; for (const x in g) if (g[x].d !== d) delete g[x]; await S.put('pg', g) } if (!full && p > (q[d] || 0)) { q[d] = p; await S.put(k, a); await S.delete('pt:' + (w - 3)) }
    }
    const p = await this.pts(w), sig = [w, t.n, t.t, m, p].join('|'); if (p && sig !== await S.get('sig')) { await S.put('sig', sig); await rk(w).rset(t.id, { n: t.n, t: t.t, m, p }) }
    const L = await S.get('cl') || {}, out = { id: t.id, n: t.n, t: t.t, m, p, w, mp: ((await S.get('pt:' + w) || {})[who] || {})[d] || 0 };
    // ごほうび: 先週の順位と、人数。人ごとに 1回だけ（席が 入れかわっても、新しい人は もらえる）
    if (/^[0-3]$/.test(o.s)) {
      const lw = w - 1, lk = 'w' + lw + ':' + who, lp = await this.pts(lw), mine = Object.values((await S.get('pt:' + lw) || {})[who] || {}).some(x => x > 0);
      let gw = 0, lr = 0; if (lp && mine && !L[lk]) { lr = (await rk(lw).rget(t.id)).me || 0; gw = prize(lr, lp) }
      const mg = [2, 3, 4].filter(x => m >= x && !L['m' + x + ':' + who]), gm = mg.reduce((a, x) => a + MP[x], 0);
      if (o.op === 'claim') { if (gw) L[lk] = 1; for (const x of mg) L['m' + x + ':' + who] = 1; for (const k in L) if (k[0] === 'w' && +k.slice(1).split(':')[0] < w - 5) delete L[k]; await S.put('cl', L); out.got = { gw, gm, lr, mg } } else out.gift = { gw, gm, lr, mg };
    }
    return out;
  }
  // ---- 全国の順位表: 週ごとに1つ。入るのは チーム名・町の名前・人数・点だけ ----
  async rall() { if (this.R) return this.R; this.R = new Map(); for (const [k, v] of await this.ctx.storage.list({ prefix: 'r:' })) this.R.set(k.slice(2), v); return this.R }
  async rset(id, v) { const R = await this.rall(); if (!R.has(id) && R.size >= 5000) return; const o = R.get(id), x = { ...v, rp: o && o.n === v.n && o.t === v.t ? o.rp || 0 : 0 }; R.set(id, x); await this.ctx.storage.put('r:' + id, x); await this.touch() }
  async rget(id) { const R = await this.rall(), L = [...R].sort((a, b) => b[1].p - a[1].p || (a[0] < b[0] ? -1 : 1)); let k = 0, l = -1; L.forEach((x, i) => { if (x[1].p !== l) { k = i + 1; l = x[1].p } x[2] = k }); const me = L.find(x => x[0] === id); return { n: L.length, me: me?.[2] || 0, L: L.slice(0, 30).map(([i, v, r]) => ({ id: i, r, n: v.rp >= 3 ? '（確認中の名前）' : v.n, t: v.rp >= 3 ? '' : v.t, m: v.m, p: v.p })) } }
  async rrep(id, who) { const R = await this.rall(), v = R.get(id); if (!v) return; const k = 'rp:' + id + ':' + who; if (await this.ctx.storage.get(k)) return; await this.ctx.storage.put(k, 1); v.rp = (v.rp || 0) + 1; await this.ctx.storage.put('r:' + id, v) }

  // ==== かげ対戦: 置いていくのは 宝物の番号・キャラの形・灯りの段だけ。名前は うけとらない。30日で消える ====
  async gput(id, v) { const S = this.ctx.storage, o = await S.get('g:' + id), n = Date.now(); if (!o) { const L = await S.list({ prefix: 'g:' }); let k = L.size; for (const [q, x] of L) if (n - x.t > 30 * DAY || k > 400) { await S.delete(q); await S.delete('s:' + q.slice(2)); k-- } } await S.put('g:' + id, { ...v, t: n, h: o?.h || crypto.randomUUID().slice(0, 13) }); await this.touch() }
  async gdel(id) { await this.ctx.storage.delete(['g:' + id, 's:' + id]) }
  async gget(id, k) { const n = Date.now(), L = [...await this.ctx.storage.list({ prefix: 'g:' })].filter(([q, v]) => q !== 'g:' + id && n - v.t < 30 * DAY).map(x => x[1]), o = []; while (L.length && o.length < k) { const v = L.splice(Math.floor(Math.random() * L.length), 1)[0]; o.push({ h: v.h, c: v.c, r: v.r }) } return o }
  async gres(h, w) { const S = this.ctx.storage; for (const [k, v] of await S.list({ prefix: 'g:' })) if (v.h === h) { const q = 's:' + k.slice(2), d = jday(), o = await S.get(q) || { w: 0, l: 0 }; if (o.d !== d) { o.d = d; o.n = 0 } if (o.n >= 30) return; o.n++; o[w ? 'w' : 'l']++; return S.put(q, o) } }
  async gsum(id) { const k = 's:' + id, o = await this.ctx.storage.get(k); if (!o || !(o.w + o.l)) return { w: 0, l: 0 }; await this.ctx.storage.put(k, { ...o, w: 0, l: 0 }); return { w: o.w, l: o.l } }
  // ==== 何日目に 来てくれたか: 日づけごとの 人数だけ ====
  async cadd(a) { const k = 'c:' + jday(), o = await this.ctx.storage.get(k) || {}; o[a] = (o[a] || 0) + 1; await this.ctx.storage.put(k, o); await this.touch() }
  async csee() { const o = {}; for (const [k, v] of await this.ctx.storage.list({ prefix: 'c:', reverse: true, limit: 60 })) o[k.slice(2)] = v; return o }

  // ==== オンライン対戦: 知らない人どうしを 1対1で つなぐ。手は 両方 そろってから 同時に わたす。言葉は 決まった4つの番号だけ ====
  mto(w, o) { try { w.send(JSON.stringify(o)) } catch { } }
  mfoe(c, w) { for (const x of this.ctx.getWebSockets()) { const d = x.deserializeAttachment(); if (x !== w && d?.g === c.g) return x } return null }
  mnum() { let n = 0; for (const x of this.ctx.getWebSockets()) { const d = x.deserializeAttachment(); if (d?.g || d?.w) n++ } return n }
  async mt(w, a, c) {
    const S = this.ctx.storage, now = Date.now();
    if (a.t === 'n') return this.mto(w, { t: 'n', n: this.mnum() });
    if (a.t === 'in' && !c.g) {
      const r = a.r && typeof a.r === 'object' && !Array.isArray(a.r) ? Object.fromEntries(Object.entries(a.r).filter(([k, v]) => /^[a-z][a-z0-9]{0,2}$/.test(k) && Number.isInteger(v) && v >= 0 && v < 100).slice(0, 24)) : {};
      if (!TEAM.test(a.c || '') || !/^[0-9a-f]{24}$/.test(a.i || '') || !(Number.isInteger(a.l) && a.l >= 0 && a.l < 6) || !(Number.isInteger(a.z) && a.z >= 0 && a.z < 8)) return w.close(1008, 'bad');
      Object.assign(c, { w: 1, c: a.c, i: a.i, l: a.l, z: a.z, r, v: a.v === 2 || a.v === 3 ? a.v : 1 }); let best = null, bd = null;
      for (const x of this.ctx.getWebSockets()) { const d = x.deserializeAttachment(); if (x === w || !d?.w || d.g || d.l !== c.l || d.v !== c.v || d.i === c.i) continue; if (!bd || Math.abs(d.z - c.z) < Math.abs(bd.z - c.z)) { best = x; bd = d } }
      if (!best) { w.serializeAttachment(c); return this.mto(w, { t: 'n', n: this.mnum() }) }
      const g = crypto.randomUUID(); Object.assign(c, { w: 0, g, s: 'B' }); Object.assign(bd, { w: 0, g, s: 'A' }); w.serializeAttachment(c); best.serializeAttachment(bd); await S.put('o:' + g, { n: 1, m: {}, t: now, x: { A: 0, B: 0 } });
      this.mto(best, { t: 'go', g, s: 'A', A: bd.c, B: c.c, r: c.r, z: c.z }); return this.mto(w, { t: 'go', g, s: 'B', A: bd.c, B: c.c, r: bd.r, z: bd.z });
    }
    if (!c.g) return; const f = this.mfoe(c, w), o = c.s === 'A' ? 'B' : 'A';
    if (a.t === 's' && Number.isInteger(a.k) && a.k >= 0 && a.k < 4) return f && this.mto(f, { t: 's', k: a.k });
    if (a.t === 'end') { await S.delete('o:' + c.g); c.g = null; w.serializeAttachment(c); return }
    const q = await S.get('o:' + c.g); if (!q || a.n !== q.n) return;
    if (a.t === 'm' && /^(a|g|s[0-2]?|c[0-2]|p[0-2]?)$/.test(a.v || '') && !q.m[c.s]) { q.m[c.s] = a.v; q.x[c.s] = 0 }
    // 相手が 70秒 えらばない時は「たたかう」。3回 つづいたら いなくなった あつかい
    else if (a.t === 'late' && q.m[c.s] && !q.m[o] && now - q.t > 68e3) { q.m[o] = 'a'; if (++q.x[o] >= 3) { await S.delete('o:' + c.g); c.g = null; w.serializeAttachment(c); if (f) f.close(1000, 'late'); return this.mto(w, { t: 'bye' }) } }
    else return;
    if (q.m.A && q.m.B) { const z = { t: 'r', n: q.n, A: q.m.A, B: q.m.B }; q.n++; q.m = {}; q.t = now; await S.put('o:' + c.g, q); this.mto(w, z); if (f) this.mto(f, z) } else { await S.put('o:' + c.g, q); if (f) this.mto(f, { t: 'ok', n: q.n }) }
  }
  async webSocketClose(w) { const c = w.deserializeAttachment(); if (c?.mt && c.g) { const f = this.mfoe(c, w), g = c.g; w.serializeAttachment({ mt: 1, t: 0, n: 0 }); await this.ctx.storage.delete('o:' + g); if (f) { const d = f.deserializeAttachment(); d.g = null; f.serializeAttachment(d); this.mto(f, { t: 'bye' }) } } try { w.close() } catch { } }
  async webSocketError(w) { return this.webSocketClose(w) }
}

// 日付と週（日本時間・月曜はじまり）
const jday = (t = Date.now()) => Math.floor((t + 324e5) / DAY), jweek = d => Math.floor((d + 3) / 7), MP = { 2: 100, 3: 150, 4: 200 };
const prize = (r, p) => p < 10 ? 0 : p >= 100 && r === 1 ? 300 : p >= 100 && r === 2 ? 200 : p >= 100 && r === 3 ? 150 : p >= 100 && r && r <= 10 ? 100 : p >= 100 && r && r <= 50 ? 50 : 20;
// 全国に見える名前なので、連絡先・リンク・数字の並び・きつい言葉は 通さない
const TEAM = /^f?\d{1,4}\.(\d|10)\.9\d?(-\d{1,4}\.(\d|10)){2}$/;
const NG = /死|殺|ころす|しね|氏ね|自殺|レイプ|強姦|ちんこ|ちんぽ|まんこ|セックス|せっくす|おっぱい|エロ|売春|援交|薬物|大麻|覚醒剤|キチガイ|きちがい|ガイジ|在日|チョン|土人|障害者|ブス|くたばれ|ナチ|ヒトラー|fuck|shit|bitch|nigg|penis|porn|sex|rape|nazi/i;
const tname = s => { const v = String(s ?? '').normalize('NFKC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim(), c = v.replace(/[\s・.\-_ー~*]/g, ''); return !v || [...v].length > 10 || !/[\p{L}\p{N}]/u.test(v) || NG.test(v) || NG.test(c) || /\d{5}|@|https?|www|\.(com|jp|net|org|me|io)|line|insta|twitter|discord|丁目|番地|高校|中学|小学|大学/i.test(v) ? '' : v };

const RID = /^[0-9a-f]{32}$/, KEY = /^[0-9a-f]{64}$/, J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
// 同じサイトの画面からだけ使える
export async function plaza(q, env, u) {
  const og = q.headers.get('origin'); if (og !== u.origin) return J({ error: 'origin' }, 403);
  const at = n => env.PLAZA.get(env.PLAZA.idFromName(n)), ip = q.headers.get('cf-connecting-ip') || 'local';
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('gate ' + ip)))].slice(0, 12).map(x => x.toString(16).padStart(2, '0')).join('');
  if (u.pathname === '/plaza/door' && q.method === 'POST') {
    let b; try { const t = await q.text(); if (t.length > 400) return J({ error: 'too_large' }, 413); b = JSON.parse(t) } catch { return J({ error: 'bad' }, 400) }
    if (!KEY.test(b.key || '') || (b.rid !== undefined && !RID.test(b.rid))) return J({ error: 'bad' }, 400);
    if (!await at((b.rid ? 'mk:' : 'in:') + h).pass(b.rid ? 12 : 40, b.rid ? 36e5 : 6e5)) return J({ error: 'busy' }, 429);
    return J({ rid: await at('door:' + b.key).door(b.rid) });
  }
  if (u.pathname === '/plaza/team' && q.method === 'POST') {
    let b; try { const t = await q.text(); if (t.length > 600) return J({ error: 'too_large' }, 413); b = JSON.parse(t) } catch { return J({ error: 'bad' }, 400) }
    if (!await at('tm:' + h).pass(200, 6e5)) return J({ error: 'busy' }, 429); const w = jweek(jday());
    if (b.op === 'rank') return J({ w, ...await at('rank:' + (b.last ? w - 1 : w)).rget(String(b.id || '')) });
    if (b.op === 'report') { if (!await at('rp:' + h).pass(10, 864e5)) return J({ error: 'busy' }, 429); await at('rank:' + w).rrep(String(b.id || '').slice(0, 20), h); return J({ ok: 1 }) }
    if (!RID.test(b.r || '') || !['get', 'name', 'pt', 'claim'].includes(b.op)) return J({ error: 'bad' }, 400);
    if (b.op === 'name' && !await at('tn:' + h).pass(12, 864e5)) return J({ error: 'busy' }, 429); // 同じ所から チームを 大量に つくれない
    const o = await at('room:' + b.r).team({ op: b.op, s: String(b.s ?? ''), n: b.n, t: b.t, p: b.p }); return J(o, o.error ? 400 : 200);
  }
  if ((u.pathname === '/plaza/kage' || u.pathname === '/plaza/day') && q.method === 'POST') {
    let b; try { const t = await q.text(); if (t.length > 900) return J({ error: 'too_large' }, 413); b = JSON.parse(t) } catch { return J({ error: 'bad' }, 400) }
    if (u.pathname === '/plaza/day') { if (b.see) return J({ d: jday(), c: await at('days').csee() }); const a = Math.floor(+b.a); if (!(a >= 0 && a <= 400)) return J({ error: 'bad' }, 400); if (!await at('dy:' + h).pass(12, 864e5)) return J({ error: 'busy' }, 429); await at('days').cadd(a); return J({ ok: 1 }) }
    if (!await at('kg:' + h).pass(120, 6e5)) return J({ error: 'busy' }, 429); const id = String(b.i || ''), z = +b.z, old = b.o === null || b.o === undefined ? z : +b.o, G = x => at('kage:' + x);
    if (!/^[0-9a-f]{24}$/.test(id) || ![z, old].every(x => Number.isInteger(x) && x >= 0 && x <= 7)) return J({ error: 'bad' }, 400);
    if (b.op === 'del') { await G(old).gdel(id); return J({ ok: 1 }) }
    if (b.op === 'res') { if (!/^[0-9a-f-]{13}$/.test(b.h || '')) return J({ error: 'bad' }, 400); await G(z).gres(b.h, !!b.w); return J({ ok: 1 }) }
    if (b.op !== 'go') return J({ error: 'bad' }, 400);
    const s = await G(old).gsum(id); if (old !== z) await G(old).gdel(id);
    if (b.c) { const r = b.r && typeof b.r === 'object' && !Array.isArray(b.r) ? Object.entries(b.r).filter(([k, v]) => /^[a-z][a-z0-9]{0,2}$/.test(k) && Number.isInteger(v) && v >= 0 && v < 100).slice(0, 24) : []; if (!/^\d{1,4}\.\d{1,2}\.9\d?(-\d{1,4}\.\d{1,2}){2}$/.test(b.c)) return J({ error: 'bad' }, 400); await G(z).gput(id, { c: b.c, r: Object.fromEntries(r) }) }
    const L = []; for (const x of [z, z - 1, z + 1]) if (x >= 0 && x <= 7 && L.length < 3) for (const v of await G(x).gget(id, 6)) L.push({ ...v, z: x }); return J({ L, s });
  }
  if (u.pathname === '/plaza/match' && q.method === 'GET') { if (!await at('mt:' + h).pass(60, 6e5)) return J({ error: 'busy' }, 429); return at('match').fetch(q) }
  if (u.pathname === '/plaza/room' && q.method === 'GET') {
    const r = u.searchParams.get('r') || ''; if (!RID.test(r)) return J({ error: 'bad' }, 400);
    if (!await at('ws:' + h).pass(120, 6e5)) return J({ error: 'busy' }, 429);
    return at('room:' + r).fetch(q);
  }
  return J({ error: 'not_found' }, 404);
}
