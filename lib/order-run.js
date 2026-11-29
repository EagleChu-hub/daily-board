// 在「訂貨系統」頁面裡執行（由書籤載入）：把每日戰力算好的叫貨單放進訂貨車
// 鐵則：她按「確定加入」之前只讀不寫；訂貨車已有的品項一律跳過；自動配貨在的時候不寫、只對照
// 乾跑：網址 # 後面加 &dry=1，或 window.NX_DRY = true → 永遠不寫
import { decodePlan, hasAuto, mergeIntoCart, compareAuto, avgDaily, addDays } from './order.js';

const HOST = 'order.chuyu.com.tw';
const ID = 'nx-order-panel';
const pad2 = (x) => String(x).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (x) => (Math.round(x * 1000) / 1000).toString();

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!r.ok) throw new Error(`${url} 回應 ${r.status}`);
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('json')) throw new Error(`${url} 回的不是資料（可能登入過期，請重新登入訂貨系統）`);
  return r.json();
}

function panel() {
  document.getElementById(ID)?.remove();
  const el = document.createElement('div');
  el.id = ID;
  el.innerHTML = `<style>
    #${ID}{position:fixed;inset:0;z-index:2147483647;background:#0008;display:flex;align-items:flex-end;justify-content:center;font:17px/1.45 -apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;color:#222}
    #${ID} .p{background:#fff;width:100%;max-width:600px;max-height:92vh;overflow:auto;border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));box-sizing:border-box}
    #${ID} h3{margin:0 0 8px;font-size:19px;display:flex;justify-content:space-between;align-items:center}
    #${ID} button{font:inherit;font-weight:700;border:0;border-radius:12px;min-height:44px;padding:0 16px}
    #${ID} .x{background:#eee;min-width:44px}
    #${ID} .go{background:#c0504d;color:#fff;width:100%;margin-top:10px}
    #${ID} .go:disabled{opacity:.45}
    #${ID} table{width:100%;border-collapse:collapse;font-size:16px}
    #${ID} td,#${ID} th{padding:9px 4px;border-bottom:1px solid #eee;text-align:right;vertical-align:top}
    #${ID} td:first-child,#${ID} th:first-child{text-align:left}
    #${ID} .m{font-size:15px;padding:8px 10px;border-radius:10px;margin:8px 0}
    #${ID} .w{background:#fff4d6;border:1px solid #f0c36d}
    #${ID} .e{background:#fde2e1;border:1px solid #f2a7a3}
    #${ID} .k{background:#e5f4e3;border:1px solid #b6dcb0}
    #${ID} small{color:#777;font-size:13px}
    #${ID} tr.big td{background:#fff4d6}
  </style><div class="p"><h3><span>帶入叫貨單</span><button class="x" data-x>✕</button></h3><div data-b>讀取中…</div></div>`;
  document.body.appendChild(el);
  el.querySelector('[data-x]').onclick = () => el.remove();
  return el.querySelector('[data-b]');
}

async function coverHints(ref) {
  // 淡季參考：最近 28 天的叫貨量（唯讀）→ 每天平均 → 安全庫存夠用幾天
  const hist = {}, end = addDays(todayStr(), -1);
  await Promise.all(Array.from({ length: 28 }, (_, i) => addDays(end, -i)).map(async (d) => {
    try { hist[d] = (await getJSON(`/store/get_historical_orders_by_date?date=${d}`)).map((x) => ({ pno: x.pno, quantity: x.quantity })); } catch { /* 少一天就少一天，avgDaily 會判斷夠不夠 */ }
  }));
  const a = avgDaily(hist, end);
  if (!a.ok) return { ok: false, days: a.days, map: new Map() };
  return { ok: true, map: new Map(ref.map((r) => { const avg = a.avg[r.pno] || 0; return [r.pno, { avg, days: avg > 0 ? r.safe / avg : null }]; })) };
}

export async function run() {
  if (location.hostname !== HOST) { alert('請在訂貨系統的頁面上點這個書籤。'); return; }
  const body = panel();
  const dry = window.NX_DRY === true || /(^|&)dry=1/.test(location.hash.slice(1));
  let plan;
  try { plan = decodePlan(location.hash); } catch (e) { body.innerHTML = `<div class="m e">${esc(e.message)}</div>`; return; }
  if (!plan) { body.innerHTML = '<div class="m w">沒有收到叫貨單。請先在「每日戰力 → 叫貨」盤點完，按「去下單」，再點這個書籤。</div>'; return; }

  let period, cart;
  try {
    period = await getJSON('/api/order_periods/check_current');
    cart = await getJSON('/store/get_today_orders');
    if (!Array.isArray(cart)) throw new Error('訂貨車的資料格式跟以前不一樣（訂貨系統可能改版了），為了安全不寫入。');
  } catch (e) { body.innerHTML = `<div class="m e">${esc(e.message)}</div>`; return; }

  const notes = [];
  if (plan.date !== todayStr()) notes.push(`<div class="m w">這張叫貨單是 <b>${esc(plan.date)}</b> 的，不是今天的。請回每日戰力重新按「去下單」。</div>`);
  const open = period?.success && period?.is_active;
  if (!open) notes.push('<div class="m w">現在不是下單時段，只能看、不能加入。</div>');
  if (dry) notes.push('<div class="m w">乾跑模式：只顯示、不會寫入。</div>');

  const hints = await coverHints(plan.ref).catch(() => ({ ok: false, map: new Map() }));
  const hintTxt = (pno) => {
    const h = hints.map.get(pno);
    if (!h || h.days == null) return '';
    return `<br><small>近 28 天平均一天 ${n(h.avg)}，安全庫存夠用 ${h.days.toFixed(1)} 天${h.days >= 4 ? '（可能訂太多）' : ''}</small>`;
  };

  // 自動配貨恢復 → 以它為主：只對照，不寫
  if (hasAuto(cart)) {
    const cmp = compareAuto(cart, plan.ref.map((r) => ({ pno: r.pno, qty: r.need })), plan.ref);
    const rows = cmp.map((c) => `<tr class="${c.big ? 'big' : ''}"><td>${esc(c.ak)}${hintTxt(c.pno)}</td><td>${n(c.auto)}</td><td>${c.need == null ? '–' : n(c.need)}</td><td>${esc(c.unit)}</td></tr>`).join('');
    body.innerHTML = notes.join('') + `<div class="m k">自動配貨已經恢復，以它為主，這裡不會改任何東西。</div>
      <p>黃色＝自動配的比妳盤點後算出來的多很多，可以考慮在訂貨系統直接改小。</p>
      <table><tr><th>品項</th><th>自動配</th><th>依盤點</th><th></th></tr>${rows || '<tr><td colspan="4">訂貨車裡沒有叫貨頁有盤到的品項</td></tr>'}</table>`;
    return;
  }

  const { add, skip } = mergeIntoCart(cart, plan.items);
  const rows = add.map((it) => `<tr><td>${esc(it.ak)}${hintTxt(it.pno)}</td><td><b>${n(it.qty)}</b></td><td>${esc(it.unit)}</td></tr>`).join('');
  const skipRows = skip.map((it) => `<tr><td>${esc(it.ak)}</td><td colspan="2"><small>${esc(it.why)}，不重複加</small></td></tr>`).join('');
  body.innerHTML = notes.join('') + `<p>要加入訂貨車 <b>${add.length}</b> 項：</p>
    <table>${rows || '<tr><td>沒有要加的</td></tr>'}${skipRows}</table>
    <button class="go" data-go ${!add.length || !open || dry || plan.date !== todayStr() ? 'disabled' : ''}>確定加入 ${add.length} 項</button>
    <p><small>加入後，時段結束時訂貨系統會照原本的方式自動提交。加錯了在訂貨系統直接刪就好。</small></p>
    <div data-r></div>`;
  const btn = body.querySelector('[data-go]'), out = body.querySelector('[data-r]');
  btn.onclick = async () => {
    if (dry || btn.disabled) return;
    btn.disabled = true; btn.textContent = '加入中…';
    const res = [];
    for (const it of add) {
      try {
        const r = await fetch('/store/update_order', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pno: it.pno, quantity: it.qty, remark: '', supplier: it.sup }) });
        const j = await r.json().catch(() => null);
        res.push({ it, ok: !!(r.ok && j?.success), msg: j?.message || (r.ok ? '' : `回應 ${r.status}`) });
        if (!(r.ok && j?.success)) break; // 一項失敗就停（多半是時段結束或登入過期），不硬塞
      } catch (e) { res.push({ it, ok: false, msg: e.message }); break; }
    }
    // 讀回訂貨車核對數量
    let after = [];
    try { after = await getJSON('/store/get_today_orders'); } catch { /* 下面會顯示無法核對 */ }
    const got = new Map((after || []).map((c) => [String(c.pno ?? ''), Number(c.quantity ?? 0)]));
    const okN = res.filter((r) => r.ok && Math.abs((got.get(r.it.pno) ?? -1) - r.it.qty) < 1e-6).length;
    out.innerHTML = `<div class="m ${okN === add.length ? 'k' : 'e'}">訂貨車核對：${okN}／${add.length} 項數量正確。</div>` +
      res.filter((r) => !r.ok).map((r) => `<div class="m e">${esc(r.it.ak)} 沒加進去：${esc(r.msg || '原因不明')}（後面的先停下來了）</div>`).join('') +
      '<button class="go" data-re>重新整理看訂貨車</button>';
    btn.textContent = '已處理';
    out.querySelector('[data-re]').onclick = () => location.reload();
  };
}

run();
