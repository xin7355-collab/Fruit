/*
 * live.js —— 手機直接向農業部補最新幾天的批發行情。
 * 兩支 App 各放一份相同內容（根目錄與 merchant/），測試會比對兩份一致。瀏覽器裡掛在 window.MoaLive；Node 裡 require("./live.js")。
 *
 * 為什麼需要：2026-12-21 起農業部行情主機（data.moa.gov.tw）只有台灣的網路連得到，GitHub 的排程主機在國外，
 *   每次都逾時，價格停在 12/20。實測台灣的網路正常，而且它允許網頁直接讀（Access-Control-Allow-Origin: *），
 *   所以改由使用者在台灣的手機補「後端還沒有的那幾天」。後端一小時內更新過時完全不會動用。
 *
 * 規則：
 *   ・一次只發一個請求（排隊），失敗隔 1.5、4 秒再試，最多花 20 秒左右；整個連不上就停 2 分鐘（使用者按「再抓一次」例外）。
 *   ・API 一次最多回 9999 筆，回滿＝被截斷（而且不會報錯）→ 切半重抓，不拿缺一塊的資料去算。
 *   ・只用不帶自訂標頭的 GET：這台主機不收預檢（OPTIONS 回 405），多帶一個標頭瀏覽器就會整個擋掉。
 *   ・抓過的日子存在手機（Cache Storage），市場裡沒訊號時打開也看得到；已經過完的日子不重抓。
 *
 * 計算（aggregate、signalNext）跟後端 scripts/price_core.py 同規則，tests/test_live.py 用大量隨機資料比對兩邊。
 * 刻意不放進 core.js：Service Worker 對 .js 是「先用快取」，改版後第一次打開可能是新頁面配舊 core.js，會找不到新函式。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.MoaLive = factory(root.Core);
})(typeof self !== "undefined" ? self : this, function (Core) {
  "use strict";

  const cfg = {                          // 測試會改這些數字，正式環境不動
    api: "https://data.moa.gov.tw/Service/OpenData/FromM/FarmTransData.aspx",
    cap: 9999,                           // API 單次上限
    span: 7,                             // 一次抓 7 天：最大的市場一天約 600 筆，離上限還很遠，一段不到 1MB
    maxDays: 35,                         // 後端停更更久時，手機最多往回補 35 天（約 4～5MB，只有第一次）
    keepDays: 45,
    freshMs: 10 * 60e3,                  // 今天的價格 10 分鐘內抓過就不再抓
    lateHour: 14, lateMs: 2 * 3600e3,    // 下午兩點後當天行情大多到齊（後端也只排到 14 時）→ 2 小時內抓過就好，別一直打對方主機
    backendMs: 60 * 60e3,                // 後端一小時內更新過就不用補
    downMs: 2 * 60e3,
    headMs: 10e3, bodyMs: 60e3,          // 10 秒內要有回應（國外、VPN 會一直卡著）；開始下載後給到 60 秒，訊號差也抓得完
    retryMs: [1500, 4000], giveUpMs: 15e3,   // 已經花了 15 秒就不再重試：被擋時別讓人等半分鐘才知道抓不到
    gapMs: 300,
  };

  /* ── 日期 ── */
  const gap = (a, b) => (Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000;
  const roc = (iso) => String(+iso.slice(0, 4) - 1911).padStart(3, "0") + "." + iso.slice(5, 7) + "." + iso.slice(8);
  function isoFromRoc(s) {
    const m = /^(\d{2,3})\.(\d{1,2})\.(\d{1,2})$/.exec(String(s || "").trim());
    return m ? (+m[1] + 1911) + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0") : null;
  }

  /* ── 原始成交 → 每日序列（＝price_core.aggregate／day_agg） ── */
  const CAT = { N04: "蔬菜", N05: "水果" };
  /* 花椰菜-青梗→花椰菜、南瓜-栗子 小黑→南瓜 */
  function normCrop(name) { return String(name || "").trim().split(/[-\s（(]/)[0]; }
  /* API 一列 → [日期, 種類代碼, 作物名稱, 均價, 上價, 下價, 交易量, 中價, 市場名稱]；看不懂的回 null */
  function slim(r) {
    const iso = isoFromRoc(r && r["交易日期"]), full = String((r && r["作物名稱"]) || "").trim();
    if (!iso || !full) return null;
    const n = (k) => +r[k] || 0, a = n("平均價");
    return [iso, String(r["種類代碼"] || ""), full, a, n("上價") || a, n("下價") || a, n("交易量"), n("中價") || a, String(r["市場名稱"] || "").trim()];
  }
  /* Python 的 round 遇到剛好一半取偶數，toFixed 一律進位：12.25 兩邊會差 0.1 元，所以補這個判斷 */
  const r1 = (x) => (x % 1 === 0.25 ? +(Math.floor(x) + ".2") : +x.toFixed(1));
  const r0 = (x) => { const f = Math.floor(x); return x - f === 0.5 ? f + (f % 2) : Math.round(x); };
  /* 同一天多筆（多品種、多次拍賣）→ 一筆，四個價都用交易量加權；完全沒有量才用平均、最高、最低 */
  function dayAgg(rows) {
    const q = rows.reduce((t, r) => t + r[3], 0), avgOf = (i) => rows.reduce((t, r) => t + r[i], 0) / rows.length;
    const w = (i) => rows.reduce((t, r) => t + r[i] * r[3], 0) / q;
    const [a, hi, lo, mid] = q > 0 ? [w(0), w(1), w(2), w(4)]
      : [avgOf(0), Math.max(...rows.map((r) => r[1])), Math.min(...rows.map((r) => r[2])), avgOf(4)];
    return { avg: r1(a), high: r1(hi), mid: r1(mid), low: r1(lo), qty: r0(q) };
  }
  function varLabel(full) { const i = full.indexOf("-"); return (i < 0 ? full : full.slice(i + 1).trim()) || "一般"; }
  /* domPrev＝這個市場有國產成交的作物（index 的 dom）：母作物只用國產價，進口只留在品種裡；從沒有國產的才用進口價 */
  function aggregate(rows, domPrev) {
    const dom = {}, imp = {}, vs = {}, cat = {}, closed = new Set(), home = new Set(domPrev || []);
    const add = (box, k, iso, row) => { const s = box[k] = box[k] || {}; (s[iso] = s[iso] || []).push(row); };
    for (const [iso, code, full, a, hi, lo, q, mid] of rows) {
      const base = normCrop(full);
      if (base === "休市") { closed.add(iso); continue; }                 // 休市日是一列「休市」、價量都是 0
      if (!CAT[code] || !base || base.startsWith("其他") || base === "其它" || !(a > 0)) continue;
      const row = [a, hi, lo, q, mid], im = full.includes("進口");
      add(im ? imp : dom, base, iso, row);
      if (!im) home.add(base);
      cat[base] = CAT[code];
      add(vs[base] = vs[base] || {}, full, iso, row);
    }
    const days = (s) => { const o = {}; for (const d in s) o[d] = dayAgg(s[d]); return o; };
    const data = {}, vars = {};
    for (const c of new Set([...Object.keys(dom), ...Object.keys(imp)])) { const s = home.has(c) ? dom[c] : imp[c]; if (s) data[c] = days(s); }
    for (const c in vs) { vars[c] = {}; for (const f in vs[c]) { const l = varLabel(f); vars[c][l] = Object.assign(vars[c][l] || {}, days(vs[c][f])); } }
    return { data: data, vars: vars, cat: cat, closed: [...closed].sort(), dom: [...home] };
  }

  /* ── 看板摘要接著算（＝price_core.signal_es 裡畫面會用到的欄位） ──
     d 最後成交日、l 那天的價、p 近 3 日均價、w 較上週%、r 比近 90 筆中位數、qr 量能比、q 量少、sr 比往年同期。
     full＝手上是完整歷史。品種還沒下載歷史檔時只有這個月，拿十幾天當 90 天的基準會算錯
     → 沿用後端舊摘要反推出來的基準（實測隔 10 天內差 1～5%）。sr 要 5 年資料，手機一律用反推的。
     隔超過 14 天季節都變了（實測九成誤差到 20～40%）→ sr、qr 寧可不顯示；看走勢會下載品種歷史，再用 full 重算。 */
  const sum = (a, f) => a.reduce((t, e) => t + f(e[1]), 0), qty = (v) => +v.qty || 0;
  function tailOf(es) { const z = es[es.length - 1][0]; return es.slice(-3).filter((e) => gap(e[0], z) <= 6); }
  function signalNext(series, old, full) {
    const es = Core.sortedEntries(series); if (!es.length) return old || null;
    const [d, l] = es[es.length - 1], tail = tailOf(es), tq = sum(tail, qty), aq = tq / tail.length;
    const near = old && old.d && gap(old.d, d) <= 14;
    const p = r1(tq > 0 ? sum(tail, (v) => v.avg * qty(v)) / tq : sum(tail, (v) => v.avg) / tail.length);
    let base = 0, qmed = 0;
    if (!full && old && old.r > 0 && old.l) {
      const before = es.filter((e) => e[0] <= old.d);
      base = old.l.avg / old.r;
      if (near && old.qr > 0 && before.length) { const t = tailOf(before); qmed = sum(t, qty) / t.length / old.qr; }
    } else { const n90 = es.slice(-90); base = Core.median(n90.map((e) => e[1].avg)); qmed = Core.median(n90.map((e) => qty(e[1]))); }
    const prev = es.filter((e) => { const n = gap(e[0], d); return n >= 7 && n <= 11; }).pop();
    const out = Object.assign({}, old, { d: d, l: l, p: p, r: base ? +(l.avg / base).toFixed(3) : 1,
      w: prev ? +((l.avg - prev[1].avg) / prev[1].avg * 100).toFixed(1) : null,
      sr: near && old.sr > 0 && old.p > 0 ? +(p / (old.p / old.sr)).toFixed(3) : null });
    delete out.q; delete out.qr;
    if (qmed > 0) out.qr = +(aq / qmed).toFixed(2);
    if (aq < 300) out.q = 1;
    return out;
  }
  /* 併進 App 手上的資料（就地改）。st＝{data, vars, sum, latest, latestVar, full}，沒有的部分可以不給
     （看板全部都給；比價頁只更新 latest、latestVar）。 */
  function merge(st, ag) {
    const newest = (box, k, s) => { const d = Object.keys(s).sort().pop();
      if (!box[k] || !(box[k].date > d)) box[k] = Object.assign({}, s[d], { date: d }); };
    for (const c in ag.data) {
      if (st.data) st.data[c] = Object.assign(st.data[c] || {}, ag.data[c]);
      if (st.data && st.sum) st.sum[c] = signalNext(st.data[c], st.sum[c], true);
      if (st.latest) newest(st.latest, c, ag.data[c]);
    }
    for (const c in ag.vars) {
      const labs = Object.keys(ag.vars[c]), oldSum = st.sum && st.sum[c];
      /* 只有一種叫法的作物不分品種（跟後端一樣）；但本來就分品種的，這幾天只到一種貨也要更新 */
      const known = (st.vars && st.vars[c] && Object.keys(st.vars[c]).length) || (oldSum && oldSum.v) || (st.latestVar && st.latestVar[c]);
      if (!known && labs.length < 2) continue;
      for (const v of labs) {
        if (st.vars) { const b = st.vars[c] = st.vars[c] || {}; b[v] = Object.assign(b[v] || {}, ag.vars[c][v]); }
        if (st.vars && st.sum) { const s = st.sum[c] = st.sum[c] || {}; s.v = s.v || {}; s.v[v] = signalNext(st.vars[c][v], s.v[v], st.full); }
        if (st.latestVar) newest(st.latestVar[c] = st.latestVar[c] || {}, v, ag.vars[c][v]);
      }
    }
  }
  /* API 的市場名是「台中市、西螺鎮」，App 用短名「台中、西螺」；「台中市場」這類是花市，不是同一個 */
  function sameMarket(row, ent) { const n = row[8]; return n === ent.query || (n.indexOf(ent.name) === 0 && !/市場$/.test(n)); }

  /* ── 要抓哪幾天 ── */
  const msOf = (upd) => Date.parse(String(upd || "").replace(" ", "T") + ":00+08:00");      // 後端寫的時間是台灣時間 "2026-12-21 22:57"
  const twHour = (ms) => new Date(ms + 8 * 3600e3).getUTCHours();
  /* 隔天以後抓的才算收盤定案。一筆都沒有（連「休市」列都沒有）可能是主機在維護，過 3 天還是空的才當作真的沒有 */
  function done(d, h) { return h.on > d && (h.rows.length > 0 || gap(d, h.on) >= 3); }
  /* upd＝後端上次抓到的時間；have＝手機存的 {日期:{on,at,rows}}。回傳缺的日子，新的在前 */
  function needDays(today, now, upd, have, force) {
    const out = [], ms = msOf(upd), day = String(upd || "").slice(0, 10);
    if (!(ms > 0)) return out;                                              // 不知道後端抓到哪天就不動用
    if (!force && (now - ms < cfg.backendMs || (day === today && twHour(ms) >= cfg.lateHour))) return out;
    for (let i = 0, d = today; i < cfg.maxDays && d >= day; i++, d = Core.addDays(d, -1)) {
      const h = have[d], ok = h && (done(d, h) || (!force && now - h.at < (twHour(h.at) >= cfg.lateHour ? cfg.lateMs : cfg.freshMs)));
      if (!ok) out.push(d);
    }
    return out;
  }
  /* 連續的日子併成一段（最多 span 天）：[[從, 到], …]，最新的一段排最前面，先抓先看到 */
  function ranges(days) {
    const out = [];
    for (const d of [...days].sort().reverse()) {
      const r = out[out.length - 1];
      if (r && Core.addDays(r[0], -1) === d && gap(d, r[1]) < cfg.span) r[0] = d; else out.push([d, d]);
    }
    return out;
  }

  /* ── 連線 ── */
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  /* why：offline 手機沒網路／blocked 連不到（國外、VPN、對方主機掛掉）／server 對方回錯誤／format 內容看不懂 */
  function fail(why, again) { const e = new Error("行情：" + why); e.why = why; e.again = again; return e; }
  async function getJSON(url) {
    const ac = new AbortController(); let t = setTimeout(() => ac.abort(), cfg.headMs), txt;
    try {
      const r = await fetch(url, { signal: ac.signal, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!r.ok) throw fail("server", r.status >= 500 || r.status === 429);
      clearTimeout(t); t = setTimeout(() => ac.abort(), cfg.bodyMs);
      txt = await r.text();
    } catch (e) { throw e.why ? e : fail("blocked", true); } finally { clearTimeout(t); }
    let j = null; try { j = JSON.parse(txt); } catch (e) { /* 維護時會回 HTML 頁面 */ }
    if (!Array.isArray(j)) throw fail("format", true);
    return j;
  }
  let last = Promise.resolve(), downTill = 0;
  function queued(fn) { const p = last.then(fn); last = p.then(() => {}, () => {}).then(() => sleep(cfg.gapMs)); return p; }
  function request(from, to, o) {
    return queued(async () => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) throw fail("offline");
      if (!o.force && Date.now() < downTill) throw fail("blocked");
      const q = { StartDate: roc(from), EndDate: roc(to) }; if (o.market) q.Market = o.market; if (o.crop) q.Crop = o.crop;
      const url = cfg.api + "?" + Object.keys(q).map((k) => k + "=" + encodeURIComponent(q[k])).join("&");
      for (let i = 0, t0 = Date.now(); ; i++) {
        try { const j = await getJSON(url); downTill = 0; return j; } catch (e) {
          if (e.again && i < cfg.retryMs.length && Date.now() - t0 < cfg.giveUpMs) { await sleep(cfg.retryMs[i] * (0.8 + Math.random() * 0.4)); continue; }
          if (e.why === "blocked") downTill = Date.now() + cfg.downMs;
          throw e;
        }
      }
    });
  }
  /* 抓一段日期的成交（o＝{from, to, market, crop, force}）→ slim 過的列 */
  async function rows(o) {
    const j = await request(o.from, o.to, o);
    if (j.length >= cfg.cap && o.from < o.to) {
      const mid = Core.addDays(o.from, Math.floor(gap(o.from, o.to) / 2));
      const a = await rows(Object.assign({}, o, { to: mid }));
      return a.concat(await rows(Object.assign({}, o, { from: Core.addDays(mid, 1) })));
    }
    const out = j.map(slim).filter(Boolean);
    if (j.length && !out.length) throw fail("format");                    // 欄位改名了：不能當成「沒有成交」
    return out.filter((r) => r[0] >= o.from && r[0] <= o.to);
  }

  /* ── 存在手機（box＝Cache Storage 的名字，兩支 App 各用各的） ── */
  const mem = {}, urlOf = (key) => "/live/" + encodeURIComponent(key);
  /* 讀手機存過的：{days:{日期:{on 哪天抓的, at 毫秒, rows}}}。第一次用、私密瀏覽或讀太久都當作沒存過，不能卡住開機 */
  async function open(box, key) {
    const id = box + "|" + key; if (mem[id]) return mem[id];
    let o = null;
    try { o = await Promise.race([sleep(1500), caches.open(box).then((c) => c.match(urlOf(key))).then((r) => (r ? r.json() : null))]); } catch (e) { /* 當作沒存過 */ }
    return mem[id] || (mem[id] = o && o.v === 1 && o.days ? o : { v: 1, days: {} });
  }
  async function save(box, key, o) {
    try { await (await caches.open(box)).put(urlOf(key), new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } })); } catch (e) { /* 存不進去只是下次要重抓 */ }
  }
  /* 存過的日子攤平成列。後端已經有的不要：更早的日子、同一天但後端比手機晚抓的（拿手機舊的去蓋會倒退） */
  function savedRows(o, upd) {
    const out = [], day = String(upd || "").slice(0, 10), ms = msOf(upd);
    for (const d of Object.keys(o.days).sort()) if (d > day || (d === day && o.days[d].at > ms)) for (const r of o.days[d].rows) out.push([d, ...r]);
    return out;
  }
  /* 補一個市場。o＝{box, key, query, today, since, days, force, onRows}；每抓到一段就存起來並交給 onRows。
     最新那段就失敗 → 丟出錯誤；最新的有了、只是更早的沒抓到 → {part:true}，先用，下次再補 */
  async function update(o) {
    const c = await open(o.box, o.key), list = ranges(o.days);
    for (let i = 0; i < list.length; i++) {
      const [from, to] = list[i]; let rs;
      try { rs = await rows({ from: from, to: to, market: o.query, force: o.force }); } catch (e) { if (!i) throw e; return { part: true }; }
      const at = Date.now(), by = {};
      for (const r of rs) if (CAT[r[1]] || normCrop(r[2]) === "休市") (by[r[0]] = by[r[0]] || []).push(r.slice(1, 8));
      for (let d = from; d <= to; d = Core.addDays(d, 1))                 // 這次是空的、之前有抓到過：是主機在維護，留著之前的
        c.days[d] = { on: o.today, at: at, rows: by[d] || (c.days[d] ? c.days[d].rows : []) };
      for (const d in c.days) if (d < o.since || gap(d, o.today) > cfg.keepDays) delete c.days[d];
      o.onRows(rs);
      await save(o.box, o.key, c);
    }
    return { part: false };
  }

  /* 抓不到時告訴使用者能做什麼 */
  const WHY = { offline: "手機現在沒有網路", blocked: "連不到農業部的網站，有開 VPN 請先關掉" };
  const whyText = (why) => WHY[why] || "農業部的網站暫時有問題，晚點再試";

  /* ── 接到 App ──
     app＝{box, index:()=>INDEX, data, vars, sum, full（各市場手上的資料，就地更新）, today:()=>今天, changed:(市場, 作物)=>重畫}
     state(市場)／cropState(作物)＝{st:"wait" 抓取中｜"ok"｜"fail"｜undefined 不用抓, why, at 手機上次抓到的時間} */
  function bind(app) {
    const S = {}, C = {}, markets = () => (app.index() || {}).markets || [];
    function apply(ent, rs) {
      if (!rs.length) return;
      const ix = app.index(), mk = ent.name, ag = aggregate(rs, ent.dom), box = (k) => (ix[k] = ix[k] || {});
      ent.dom = ag.dom; ent.closed = [...new Set([...(ent.closed || []), ...ag.closed])].sort();
      for (const c in ag.cat) { if (!ix.crop_map[c]) ix.crop_map[c] = c; if (!box("categories")[c]) ix.categories[c] = ag.cat[c]; }
      const on = S[mk] ? { data: app.data[mk], vars: app.vars[mk], sum: app.sum[mk], full: app.full[mk] } : {};   // 還沒打開過的市場：只更新比價用的最新價
      merge(Object.assign(on, { latest: box("latest")[mk] = ix.latest[mk] || {}, latestVar: box("latest_var")[mk] = ix.latest_var[mk] || {} }), ag);
    }
    /* 市場資料剛載入：先補上手機存過的、比價時抓過的（不連網，一打開就看得到） */
    async function loaded(mk, upd) {
      const ent = markets().find((m) => m.name === mk), c = await open(app.box, mk); if (!ent) return;
      const s = S[mk] = { upd: upd }, rs = savedRows(c, upd);
      apply(ent, rs);
      for (const w in C) if (C[w].rows) apply(ent, C[w].rows.filter((r) => sameMarket(r, ent)));
      if (rs.length) s.at = Math.max(...Object.keys(c.days).map((d) => c.days[d].at));
    }
    /* 補這個市場缺的日子；不用補就什麼都不做（後端正常時一直都是這樣） */
    async function freshen(mk, force) {
      const s = S[mk], ent = markets().find((m) => m.name === mk); if (!s || !ent) return;
      const c = await open(app.box, mk), days = needDays(app.today(), Date.now(), s.upd, c.days, force);
      if (s.busy || !days.length) return;
      s.busy = true; s.st = "wait"; app.changed(mk);
      try {
        await update({ box: app.box, key: mk, query: ent.query || mk, today: app.today(), since: s.upd.slice(0, 10), days: days, force: force,
          onRows: (rs) => { apply(ent, rs); s.st = "ok"; s.at = Date.now(); app.changed(mk); } });
      } catch (e) { s.st = "fail"; s.why = e.why || "server"; app.changed(mk); }
      s.busy = false;
    }
    /* 比價：一個請求拿一種作物全台近 5 天的價（番石榴約 37KB），不必把每個市場整個抓下來 */
    async function freshenCrop(w, force) {
      const ix = app.index() || {}, now = Date.now(); if (!w || !ix._live) return;            // 示範數字不補
      const s = C[w] = C[w] || {}, days = needDays(app.today(), now, ix.updated, {}, force).slice(0, 5);
      if (s.busy || !days.length || (!force && now - (s.tried || 0) < cfg.freshMs)) return;   // 失敗也算試過：畫面重畫會再叫這裡，不能一直重試
      s.busy = true; s.tried = now; s.st = "wait";                                           // 呼叫的那一頁自己會接著畫，不用另外通知
      try {
        s.rows = (await rows({ from: days[days.length - 1], to: days[0], crop: w, force: force })).filter((r) => normCrop(r[2]) === w);
        for (const ent of markets()) apply(ent, s.rows.filter((r) => sameMarket(r, ent)));
        s.st = "ok"; s.at = Date.now();
      } catch (e) { s.st = "fail"; s.why = e.why || "server"; }
      s.busy = false; app.changed(null, w);
    }
    /* 品種歷史下載完：手機補過的品種改用完整歷史重算（在那之前是沿用舊摘要反推的） */
    function refit(mk) {
      const s = S[mk], sum = app.sum[mk]; if (!s || !sum) return;
      for (const c in sum) for (const v in sum[c].v || {}) {
        const x = sum[c].v[v], ser = (app.vars[mk][c] || {})[v]; if (ser && x.d >= s.upd.slice(0, 10)) sum[c].v[v] = signalNext(ser, x, true); }
    }
    return { loaded: loaded, freshen: freshen, freshenCrop: freshenCrop, refit: refit, state: (mk) => S[mk] || {}, cropState: (w) => C[w] || {} };
  }

  return { cfg: cfg, roc: roc, isoFromRoc: isoFromRoc, normCrop: normCrop, slim: slim, aggregate: aggregate, signalNext: signalNext, merge: merge,
    sameMarket: sameMarket, needDays: needDays, ranges: ranges, rows: rows, open: open, savedRows: savedRows, update: update, whyText: whyText, bind: bind };
});
