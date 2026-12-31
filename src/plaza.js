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
    if (this.ctx.getWebSockets().length >= MAXWS) return new Response(null, { status: 503 });
    const [a, b] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(b); await this.touch();
    const A = await this.all(), P = []; for (const k in A) if (PIC.test(k)) { P.push([k, A[k]]); delete A[k] } b.send(JSON.stringify({ all: A })); for (const [p, v] of P) b.send(JSON.stringify({ p, v })); return new Response(null, { status: 101, webSocket: a });
  }
  async all() { const o = {}; for (const [k, v] of await this.ctx.storage.list({ prefix: 'd:' })) o[k.slice(2)] = v; return o }
  tell(p, v) { const s = JSON.stringify({ p, v }); for (const w of this.ctx.getWebSockets()) try { w.send(s) } catch { } }
  async webSocketMessage(w, m) {
    if (typeof m !== 'string' || m.length > MAXPIC + 2000) return w.close(1009, 'too large');
    let a; try { a = JSON.parse(m) } catch { return w.close(1007, 'bad') }
    const c = w.deserializeAttachment() || { t: 0, n: 0 }, s = Math.floor(Date.now() / 1e4); if (c.t !== s) { c.t = s; c.n = 0 } c.n++; w.serializeAttachment(c); if (c.n > 160) return w.close(1008, 'too fast');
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
  async webSocketClose(w) { try { w.close() } catch { } }
  async webSocketError() { }
}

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
  if (u.pathname === '/plaza/room' && q.method === 'GET') {
    const r = u.searchParams.get('r') || ''; if (!RID.test(r)) return J({ error: 'bad' }, 400);
    if (!await at('ws:' + h).pass(120, 6e5)) return J({ error: 'busy' }, 429);
    return at('room:' + r).fetch(q);
  }
  return J({ error: 'not_found' }, 404);
}
