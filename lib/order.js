// 叫貨計算（純函式；每日戰力的叫貨頁與訂貨系統書籤共用）
// 規則：叫貨量＝安全庫存 − 現有量（安庫單位）→ 換成訂貨單位 → 無條件進位到倍數

const EPS = 1e-9;
const r3 = (x) => Math.round(x * 1000) / 1000;
const pad = (n) => String(n).padStart(2, '0');
const ymdUTC = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const msOf = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const addDays = (s, n) => ymdUTC(msOf(s) + n * 86400000);
export const dow = (s) => new Date(msOf(s)).getUTCDay();

/** 品項設定本身有沒有問題（壞設定一律擋下，不猜） */
export function checkItem(it) {
  const errs = [];
  if (!/^\d{9}$/.test(it.pno || '')) errs.push('料號格式不對');
  if (!(it.f > 0)) errs.push('換算倍率要大於 0');
  if (!(it.step > 0)) errs.push('訂貨倍數要大於 0');
  for (const k of ['wk', 'we']) if (it[k] != null && !(Number.isFinite(it[k]) && it[k] >= 0)) errs.push(`安全庫存 ${k} 不對`);
  if (it.okDow != null && !(Array.isArray(it.okDow) && it.okDow.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) errs.push('例外星期設定不對');
  if (it.cuToAk != null && !(Number.isFinite(it.cuToAk) && it.cuToAk > 0)) errs.push('盤點單位換算要大於 0');
  if (it.use != null && !(Number.isFinite(it.use) && it.use >= 0)) errs.push('每天用量不對');
  if (it.onlyDow != null && !(Array.isArray(it.onlyDow) && it.onlyDow.length && it.onlyDow.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) errs.push('只能下單的星期設定不對');
  if (it.days != null && !(Array.isArray(it.days) && it.days.length && it.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) errs.push('可下單星期設定不對');
  return errs;
}

/** 叫貨設定裡「扣今晚用量」那幾個數字有沒有問題（有錯就整個不扣，並顯示出來） */
export function checkTonightOpt(opt) {
  const errs = [];
  const f = opt?.dowFactor, s = opt?.dinnerShare;
  if (f == null && s == null) return errs; // 沒設定＝不扣
  if (!(Array.isArray(f) && f.length === 7 && f.every((x) => Number.isFinite(x) && x >= 0 && x <= 5))) errs.push('星期係數要是 7 個 0～5 的數字');
  if (!(Number.isFinite(s) && s >= 0 && s <= 1)) errs.push('晚餐占比要在 0～1 之間');
  return errs;
}

/**
 * 盤點多在中午過後、貨隔天才到 → 今晚晚餐會先用掉一部分。
 * 今晚預估用量（安庫單位）＝每天平均用量 it.use × 今天星期係數 opt.dowFactor[星期] × 晚餐占比 opt.dinnerShare
 * 沒有 use、待確認的品項、設定沒給或有錯 → null（不扣）
 */
export function tonightUse(it, date, opt) {
  if (it?.use == null || it.hold || !date) return null;
  if (opt?.dowFactor == null || checkTonightOpt(opt).length) return null;
  return r3(it.use * opt.dowFactor[dow(date)] * opt.dinnerShare);
}

/**
 * 今天叫的貨，看哪一種日子的安全庫存：預設看「到貨日」（訂貨隔天），到貨日是週六、週日就算假日。
 * opt.arriveAfter（到貨要幾天）、opt.holidayDow（哪幾天算假日）可由設定碼改。
 */
export function dayType(orderDate, opt = {}) {
  const arrive = addDays(orderDate, opt.arriveAfter ?? 1);
  const hol = opt.holidayDow ?? [0, 6];
  return { arrive, type: hol.includes(dow(arrive)) ? 'we' : 'wk' };
}

const WD = '日一二三四五六';
const dayList = (a) => a.map((d) => '週' + WD[d]).join('、');
/**
 * 這一項 date 那天能不能下單：
 * - opt.catNoDow＝{ 類別: [星期幾] } 是店裡講好的硬規則（例：雜貨週五、週六不能下單），手改也不能叫
 *   it.okDow＝這一項不受硬規則限制的星期（例：蛋週六可以叫）
 * - it.onlyDow＝店裡講好「這一項只能在這幾天下單」的硬規則；有寫就以它為準（類別規則、歷史固定日都不看）
 * - it.days＝從歷史訂單看出來「只有這幾天叫過」的軟規則（廠商固定日），手改數量可以蓋過（會提醒）
 * 0＝週日 … 6＝週六。回傳 { ok, hard, msg, next（下一個可以叫的日期） }
 */
export function orderDay(it, date, opt = {}) {
  const only = Array.isArray(it.onlyDow);
  const ban = only ? (d) => !it.onlyDow.includes(d) : (d) => (opt?.catNoDow?.[it.cat] || []).includes(d) && !(it.okDow || []).includes(d);
  const soft = (d) => !only && Array.isArray(it.days) && !it.days.includes(d);
  const d = dow(date);
  if (!ban(d) && !soft(d)) return { ok: true };
  let next = null;
  for (let i = 1; i <= 7 && !next; i++) { const x = addDays(date, i); if (!ban(dow(x)) && !soft(dow(x))) next = x; }
  const when = next ? `，下次可以叫：週${WD[dow(next)]}` : '';
  if (ban(d)) return { ok: false, hard: true, next, msg: only ? `只能在${dayList(it.onlyDow)}下單${when}` : `${it.cat}週${WD[d]}不能下單${when}` };
  return { ok: false, hard: false, next, msg: `歷史訂單只在${dayList(it.days)}叫過${when}` };
}

/**
 * 單一品項：stock＝現有量（盤點單位：有 it.cuToAk 就是盤點表的單位，否則同安庫單位；字串或數字；空白＝沒盤）
 * ctx＝{ date, opt, afternoon }：有給 date 就檢查今天能不能叫；afternoon 不是 false 就先扣今晚用量
 */
export function calcLine(it, stock, type, ctx) {
  const errs = checkItem(it);
  if (errs.length) return { pno: it.pno, ak: it.ak, state: 'bad', msg: errs.join('、') };
  const raw = String(stock ?? '').trim();
  if (raw === '') return { pno: it.pno, ak: it.ak, state: 'blank' };
  const s = Number(raw);
  if (!Number.isFinite(s) || s < 0) return { pno: it.pno, ak: it.ak, state: 'bad', msg: `現有量「${raw}」看不懂` };
  const safe = it[type];
  if (safe == null) return { pno: it.pno, ak: it.ak, state: 'none', msg: `${type === 'we' ? '假日' : '平日'}不叫（安庫表空白）`, stock: s };
  const sAk = s * (it.cuToAk ?? 1);
  const tonight = ctx?.afternoon === false ? null : tonightUse(it, ctx?.date, ctx?.opt);
  const left = Math.max(0, sAk - (tonight ?? 0));
  const need = Math.max(0, safe - left);
  const qty = need <= EPS ? 0 : r3(Math.ceil(need / it.f / it.step - EPS) * it.step);
  const line = { pno: it.pno, ak: it.ak, sup: it.sup, unit: it.unit, stock: s, safe, need: r3(need), qty, state: qty > 0 ? 'order' : 'enough' };
  if (it.cuToAk != null) line.stockAk = r3(sAk);
  if (tonight != null) Object.assign(line, { tonight, left: r3(left) });
  if (it.hold) Object.assign(line, { state: qty > 0 ? 'hold' : 'enough', msg: it.hold });
  if (qty > 0 && ctx?.date) {
    const od = orderDay(it, ctx.date, ctx.opt);
    if (!od.ok) Object.assign(line, { state: 'notday', hard: od.hard, msg: od.msg, next: od.next });
  }
  return line;
}

/** 整張單：counts＝{pno: 現有量}；manual＝{pno: 她手改的叫貨量} */
export function planOrder(items, counts, type, manual = {}, ctx) {
  const lines = items.map((it) => {
    const l = calcLine(it, counts?.[it.pno], type, ctx);
    const m = manual?.[it.pno];
    if (m != null && String(m).trim() !== '' && l.state !== 'bad') {
      const q = Number(m);
      if (!Number.isFinite(q) || q < 0) return { ...l, state: 'bad', msg: `手改的數量「${m}」看不懂` };
      const off = Math.abs(q / it.step - Math.round(q / it.step)) > 1e-6;
      const od = q > 0 && ctx?.date ? orderDay(it, ctx.date, ctx.opt) : { ok: true };
      if (!od.ok && od.hard) return { ...l, sup: it.sup, unit: it.unit, qty: r3(q), manual: true, state: 'notday', hard: true, msg: `${od.msg}（手改也不會放進訂貨車）`, next: od.next };
      const msgs = [off && `不是 ${it.step} 的倍數，訂貨系統可能不收`, !od.ok && `${od.msg}；妳手改了，今天還是會叫`].filter(Boolean);
      return { ...l, sup: it.sup, unit: it.unit, qty: r3(q), manual: true, state: q > 0 ? 'order' : 'enough', hard: undefined, next: undefined, ...(msgs.length ? { msg: msgs.join('；') } : {}) };
    }
    return l;
  });
  return {
    lines,
    order: lines.filter((l) => l.state === 'order').map(({ pno, sup, qty, ak, unit }) => ({ pno, sup, qty, ak, unit })),
    bad: lines.filter((l) => l.state === 'bad'),
    hold: lines.filter((l) => l.state === 'hold'),
    notday: lines.filter((l) => l.state === 'notday'),
  };
}

// ---------- 傳給訂貨系統（放在網址 # 後面，不會送到任何伺服器） ----------
export const HASH_KEY = 'nxorder=';
const b64e = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64d = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
/**
 * ref（選填）＝這次有盤到的每一項：[料號, 品名, 單位, 依盤點需要叫多少, 安全庫存換成訂貨單位, 訂貨倍數]
 * 給書籤做「自動配 vs 需要」對照、和「安全庫存夠用幾天」用；不會被拿去下單
 */
export function encodePlan(date, order, ref = []) {
  return HASH_KEY + b64e(JSON.stringify({ v: 1, date, items: order.map((o) => [o.pno, o.qty, o.sup, o.ak, o.unit]), ref }));
}
export function planRef(lines, items) {
  const byPno = new Map(items.map((it) => [it.pno, it]));
  return lines.filter((l) => l.qty != null && byPno.has(l.pno)).map((l) => {
    const it = byPno.get(l.pno);
    return [l.pno, l.ak, it.unit, l.qty, Math.round((l.safe / it.f) * 1000) / 1000, it.step];
  });
}
export function decodePlan(hash) {
  const i = (hash || '').indexOf(HASH_KEY);
  if (i < 0) return null;
  let p;
  try { p = JSON.parse(b64d(hash.slice(i + HASH_KEY.length).split('&')[0])); } catch { throw new Error('叫貨單讀不出來（網址被截斷？）'); }
  if (p?.v !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(p.date || '') || !Array.isArray(p.items)) throw new Error('叫貨單格式不對');
  const items = p.items.map(([pno, qty, sup, ak, unit]) => ({ pno, qty, sup, ak, unit }));
  for (const it of items) if (!/^\d{9}$/.test(it.pno) || !(it.qty > 0)) throw new Error(`叫貨單裡有壞資料：${it.ak || it.pno}`);
  const ref = (Array.isArray(p.ref) ? p.ref : []).filter((r) => Array.isArray(r) && /^\d{9}$/.test(r[0]))
    .map(([pno, ak, unit, need, safe, step]) => ({ pno, ak, unit, need: Number(need), safe: Number(safe), step: Number(step) || 1 }));
  return { date: p.date, items, ref };
}

// ---------- 訂貨車 ----------
const cartPno = (c) => String(c.pno ?? c.material_pno ?? c.materialPno ?? '');
const cartQty = (c) => Number(c.quantity ?? c.qty ?? 0);
const cartRemark = (c) => String(c.remark ?? '');
/** 訂貨車裡有任何「自動叫貨」→ 自動配貨恢復了，以它為主 */
export const hasAuto = (cart) => (cart || []).some((c) => cartRemark(c) === '自動叫貨');

/** 要加的品項：訂貨車已經有的跳過（不重複加，也不改別人加的數量） */
export function mergeIntoCart(cart, items) {
  const inCart = new Map((cart || []).map((c) => [cartPno(c), c]));
  const add = [], skip = [];
  for (const it of items) {
    const c = inCart.get(it.pno);
    if (c) skip.push({ ...it, cartQty: cartQty(c), why: `訂貨車已經有 ${cartQty(c)}` });
    else add.push(it);
  }
  return { add, skip };
}

/** 自動配貨 vs 依盤點需要（items＝planOrder 的 lines，用 need 換成訂貨單位比較） */
export function compareAuto(cart, items, cfgItems) {
  const byPno = new Map(cfgItems.map((it) => [it.pno, it]));
  const need = new Map(items.filter((l) => l.qty != null).map((l) => [l.pno, l.qty]));
  return (cart || []).filter((c) => byPno.has(cartPno(c))).map((c) => {
    const it = byPno.get(cartPno(c)), a = cartQty(c), n = need.get(it.pno);
    return { pno: it.pno, ak: it.ak, unit: it.unit, auto: a, need: n ?? null, more: n != null && a > n + EPS, big: n != null && a >= Math.max(n * 1.5, n + it.step) - EPS };
  });
}

// ---------- 淡季參考：用歷史訂單推每天用量 ----------
/**
 * hist＝{ 'YYYY-MM-DD': [{pno, quantity}] }；取 endDate（含）往前 days 天的總叫貨量 ÷ days。
 * 長期下來「叫的量≈用掉的量」；回傳訂貨單位。少於 minDays 天有資料就不算（資料太少不下結論）。
 */
export function avgDaily(hist, endDate, days = 28, minDays = 21) {
  const tot = {}, have = new Set();
  for (let i = 0; i < days; i++) {
    const d = addDays(endDate, -i), v = hist?.[d];
    if (!Array.isArray(v)) continue;
    have.add(d);
    for (const x of v) tot[x.pno] = (tot[x.pno] || 0) + Number(x.quantity || 0);
  }
  if (have.size < minDays) return { ok: false, days: have.size, avg: {} };
  return { ok: true, days: have.size, avg: Object.fromEntries(Object.entries(tot).map(([p, q]) => [p, q / days])) };
}

/** 安全庫存夠用幾天（換成訂貨單位比較）；≥ warnDays 標「可能訂太多」 */
export function coverDays(it, avgPerDay, type, warnDays = 4) {
  const safe = it[type];
  if (safe == null || !(avgPerDay > 0)) return null;
  const d = (safe / it.f) / avgPerDay;
  return { days: Math.round(d * 10) / 10, much: d >= warnDays };
}

// ---------- 從「連動食材盤點表」帶入現有量 ----------
const norm = (s) => String(s ?? '').replace(/\s+/g, '').trim();
/**
 * grid＝盤點表該店分頁的顯示值（二維陣列，A1 起）；版面：某列有「日期：」、下一格是 M/D；
 * 品項兩欄並排：「品項、單位、數量」三格一組（C:E 和 G:I），照品名（it.cn）對，不照列號。
 * today＝YYYY-MM-DD。回傳 { date, isToday, counts:{pno: 數字字串}, filled, missing, unitDiff, bad }
 * 守衛：日期不是今天 → counts 一律空（不帶昨天的數字）；品名找不到、單位變了、數字看不懂 → 不帶、列出來
 */
export function sheetCounts(grid, items, today) {
  const rows = Array.isArray(grid) ? grid : [];
  let date = null;
  for (const r of rows.slice(0, 6)) {
    const i = (r || []).findIndex((c) => /^日期[:：]?$/.test(norm(c)));
    if (i >= 0) { const m = norm(r[i + 1]).match(/^(\d{1,2})\/(\d{1,2})$/); if (m) date = { m: +m[1], d: +m[2], text: norm(r[i + 1]) }; break; }
  }
  const cells = new Map();
  for (const r of rows) {
    for (const c0 of [2, 6]) {
      const name = norm(r?.[c0]);
      if (name && name !== '品項') cells.set(name, { unit: norm(r[c0 + 1]), qty: norm(r[c0 + 2]) });
    }
  }
  const [, tm, td] = String(today).split('-').map(Number);
  const isToday = !!date && date.m === tm && date.d === td;
  const out = { date: date?.text ?? null, isToday, counts: {}, filled: 0, missing: [], unitDiff: [], bad: [] };
  for (const it of items) {
    if (!it.cn) continue;
    const c = cells.get(norm(it.cn));
    if (!c) { out.missing.push(it.ak); continue; }
    if (it.cu && c.unit !== norm(it.cu)) { out.unitDiff.push(`${it.ak}（表上是「${c.unit}」）`); continue; }
    if (c.qty === '') continue;
    const n = Number(c.qty.replace(/,/g, ''));
    if (!Number.isFinite(n) || n < 0) { out.bad.push(`${it.ak}「${c.qty}」`); continue; }
    if (isToday) { out.counts[it.pno] = String(n); out.filled++; }
  }
  return out;
}
