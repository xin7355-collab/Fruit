/*
 * live.js（手機直接補行情）單元測試：要抓哪幾天、怎麼排隊重試、被截斷怎麼辦、存在手機的資料、失敗後的狀態。
 * 不連網：fetch、Cache Storage 都用假的。數字算得對不對（跟後端一致）在 tests/test_live.py。
 * 執行：node --test tests/live.test.cjs
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const FILE = path.join(__dirname, "..", "live.js");
const T = (s) => Date.parse(s.replace(" ", "T") + ":00+08:00");          // 台灣時間 → 毫秒
const NOW = T("2026-12-24 09:30");

/* 每個測試一份新的 live.js：排隊、斷線冷卻、記憶體快取都是模組裡的狀態 */
function load(o = {}) {
  delete require.cache[require.resolve(FILE)];
  const L = require(FILE), calls = [], store = o.store || new Map();
  Object.assign(L.cfg, { gapMs: 1, retryMs: [1, 1], headMs: 40, bodyMs: 40 }, o.cfg);
  global.fetch = (url, opt) => {
    const u = new URL(url), q = Object.fromEntries(u.searchParams); calls.push({ url, q, opt });
    const r = o.reply(q, calls.length, opt);
    return Promise.resolve(r).then((x) => { if (x instanceof Error) throw x;
      const body = typeof x === "string" ? x : JSON.stringify(x && x.rows ? x.rows : x), status = (x && x.status) || 200;
      return { ok: status < 400, status, text: async () => body }; });
  };
  global.caches = o.noCache ? { open: async () => { throw new Error("SecurityError"); } } : { open: async (box) => ({
    match: async (k) => (store.has(box + k) ? { json: async () => JSON.parse(store.get(box + k)) } : undefined),
    put: async (k, res) => { store.set(box + k, await res.text()); } }) };
  Date.now = () => NOW;
  return { L, calls, store };
}
test.afterEach(() => { Date.now = realNow; });
const realNow = Date.now;

const rec = (iso, name, avg, o = {}) => ({ "交易日期": `${iso.slice(0, 4) - 1911}.${iso.slice(5, 7)}.${iso.slice(8)}`, "種類代碼": o.code || "N05", "作物名稱": name,
  "市場名稱": o.mk || "台中市", "上價": avg + 5, "中價": avg, "下價": avg - 5, "平均價": avg, "交易量": o.q || 1000 });
const between = (q, iso) => { const r = `${iso.slice(0, 4) - 1911}.${iso.slice(5, 7)}.${iso.slice(8)}`; return r >= q.StartDate && r <= q.EndDate; };

/* 假的 App：台中市場，後端停在 12/20（12/21 22:57 之後就抓不到了） */
function app(L, o = {}) {
  const v = { avg: 60, high: 65, mid: 60, low: 55, qty: 1000 }, upd = o.upd || "2026-12-21 22:57", log = [];
  const ix = { _live: true, updated: upd, crop_map: { 番石榴: "番石榴" }, categories: { 番石榴: "水果" },
    markets: [{ name: "台中", query: "台中", dom: ["番石榴"], closed: [] }, { name: "台北一", query: "台北一", dom: ["番石榴"], closed: [] }],
    latest: { 台中: { 番石榴: { ...v, date: "2026-12-20" } }, 台北一: { 番石榴: { ...v, date: "2026-12-20" } } },
    latest_var: { 台中: { 番石榴: { 珍珠芭: { ...v, date: "2026-12-20" } } }, 台北一: {} } };
  const st = () => ({ d: "2026-12-20", l: v, p: 60, r: 1, w: null, sr: null, qr: 1 });
  const a = { box: "t-live", index: () => ix, today: () => o.today || "2026-12-24", changed: (mk, w) => log.push(mk ? `${mk}:${B.state(mk).st}` : `${w}:${B.cropState(w).st}`),
    data: { 台中: { 番石榴: { "2026-12-20": v } }, 台北一: { 番石榴: { "2026-12-20": v } } },
    vars: { 台中: { 番石榴: { 珍珠芭: { "2026-12-20": v } } }, 台北一: {} }, sum: { 台中: { 番石榴: { ...st(), m: "珍珠芭", v: { 珍珠芭: st() } } }, 台北一: {} }, full: {} };
  const B = L.bind(a);
  return { a, B, ix, log };
}

test("要補哪幾天：後端停在 12/21 → 補 12/21～今天，新的在前", () => {
  const { L } = load();
  const nd = (upd, have, now = NOW, force) => L.needDays("2026-12-24", now, upd, have || {}, force);
  assert.deepStrictEqual(nd("2026-12-21 22:57"), ["2026-12-24", "2026-12-23", "2026-12-22", "2026-12-21"]);
  assert.deepStrictEqual(nd("2026-12-24 08:40"), [], "後端 50 分鐘前才更新過 → 不動用手機");
  assert.deepStrictEqual(nd("2026-12-24 08:20"), ["2026-12-24"], "超過一小時沒更新 → 只補今天");
  assert.deepStrictEqual(nd("2026-12-24 14:05", {}, T("2026-12-24 20:00")), [], "後端今天最後一班跑過了 → 晚上打開不用再抓");
  assert.deepStrictEqual(nd("", {}), [], "不知道後端抓到哪天就不動用");
  assert.strictEqual(nd("2026-10-01 09:00").length, 35, "停更再久最多往回補 35 天");
});

test("抓過的不重抓：收盤後抓的算定案；今天的 10 分鐘內不重抓；當天早上抓的隔天要補完整", () => {
  const { L } = load(), row = [["N05", "番石榴", 60, 65, 55, 10, 60]];
  const h = (on, time, rows = row) => ({ on, at: T(time), rows });
  const nd = (have, now = NOW, force) => L.needDays("2026-12-24", now, "2026-12-21 22:57", have, force);
  const old = { "2026-12-21": h("2026-12-22", "2026-12-22 09:00"), "2026-12-22": h("2026-12-23", "2026-12-23 09:00") };
  assert.deepStrictEqual(nd({ ...old, "2026-12-23": h("2026-12-24", "2026-12-24 09:25"), "2026-12-24": h("2026-12-24", "2026-12-24 09:25") }), []);
  assert.deepStrictEqual(nd({ ...old, "2026-12-23": h("2026-12-23", "2026-12-23 07:00"), "2026-12-24": h("2026-12-24", "2026-12-24 09:15") }), ["2026-12-24", "2026-12-23"], "今天滿 10 分鐘了；昨天只有早上 7 點那一次，不算收盤");
  assert.deepStrictEqual(nd({ ...old, "2026-12-23": h("2026-12-24", "2026-12-24 09:25"), "2026-12-24": h("2026-12-24", "2026-12-24 09:25") }, NOW, true), ["2026-12-24"], "按「再抓一次」只重抓今天，定案的不浪費流量");
  const late = { ...old, "2026-12-23": h("2026-12-24", "2026-12-24 15:00"), "2026-12-24": h("2026-12-24", "2026-12-24 15:00") };
  assert.deepStrictEqual(nd(late, T("2026-12-24 16:30")), [], "下午抓過，行情大多到齊 → 2 小時內不再抓");
  assert.deepStrictEqual(nd(late, T("2026-12-24 17:30")), ["2026-12-24"]);
  assert.deepStrictEqual(nd({ ...old, "2026-12-22": h("2026-12-23", "2026-12-23 09:00", []) }), ["2026-12-24", "2026-12-23", "2026-12-22"], "空的可能是主機在維護 → 3 天內都再問一次");
  assert.deepStrictEqual(nd({ ...old, "2026-12-21": h("2026-12-24", "2026-12-24 08:00", []) }), ["2026-12-24", "2026-12-23"], "過 3 天還是空的 → 真的沒有");
});

test("日子併成一段最多 7 天，最新的一段先抓", () => {
  const { L } = load();
  assert.deepStrictEqual(L.ranges(["2026-12-24", "2026-12-23", "2026-12-21"]), [["2026-12-23", "2026-12-24"], ["2026-12-21", "2026-12-21"]]);
  const d = L.needDays("2026-12-24", NOW, "2026-12-05 09:00", {});
  assert.deepStrictEqual(L.ranges(d), [["2026-12-18", "2026-12-24"], ["2026-12-11", "2026-12-17"], ["2026-12-05", "2026-12-10"]]);
  assert.deepStrictEqual(L.ranges(["2027-01-01", "2026-12-31"]), [["2026-12-31", "2027-01-01"]], "跨年");
});

test("請求：民國日期、不帶會觸發預檢的東西；一次只有一個在跑", async () => {
  let live = 0, peak = 0;
  const { L, calls } = load({ reply: async () => { peak = Math.max(peak, ++live); await new Promise((r) => setTimeout(r, 5)); live--; return [rec("2026-12-24", "番石榴-珍珠芭", 62)]; } });
  const a = [1, 2, 3].map(() => L.rows({ from: "2026-12-22", to: "2026-12-24", market: "台中" }));
  const r = await Promise.all(a);
  assert.deepStrictEqual(calls[0].q, { StartDate: "115.12.22", EndDate: "115.12.24", Market: "台中" });
  assert.deepStrictEqual(Object.keys(calls[0].opt).sort(), ["credentials", "referrerPolicy", "signal"], "多帶 headers 就會先發 OPTIONS，這台主機回 405");
  assert.strictEqual(peak, 1);
  assert.deepStrictEqual(r[0], [["2026-12-24", "N05", "番石榴-珍珠芭", 62, 67, 57, 1000, 62, "台中市"]]);
});

test("重試：主機出錯、內容不是 JSON、連不上都再試；4xx 不重試", async () => {
  const bad = { status: 503, rows: [] }, html = "<html>系統維護中</html>", ok = [rec("2026-12-24", "番石榴-珍珠芭", 62)];
  for (const [first, n] of [[bad, 2], [html, 2], [new TypeError("Failed to fetch"), 2]]) {
    const { L, calls } = load({ reply: (q, i) => (i === 1 ? first : ok) });
    assert.strictEqual((await L.rows({ from: "2026-12-24", to: "2026-12-24", market: "台中" })).length, 1);
    assert.strictEqual(calls.length, n);
  }
  const { L, calls } = load({ reply: () => ({ status: 404, rows: [] }) });
  await assert.rejects(L.rows({ from: "2026-12-24", to: "2026-12-24" }), { why: "server" });
  assert.strictEqual(calls.length, 1);
});

test("被擋（一直沒回應）：10 秒放棄，冷卻 2 分鐘內不再打；按「再抓一次」例外", async () => {
  const hang = (q, i, opt) => new Promise((_, no) => opt.signal.addEventListener("abort", () => no(new Error("AbortError"))));
  const { L, calls } = load({ reply: hang, cfg: { headMs: 5 } });
  const one = (force) => L.rows({ from: "2026-12-24", to: "2026-12-24", market: "台中", force });
  await assert.rejects(one(), { why: "blocked" }); assert.strictEqual(calls.length, 3);
  await assert.rejects(one(), { why: "blocked" }); assert.strictEqual(calls.length, 3, "冷卻中不發請求");
  await assert.rejects(one(true), { why: "blocked" }); assert.strictEqual(calls.length, 6);
  // 已經花掉 15 秒就不再重試（真的逾時一次就 10 秒，三次會讓人等半分鐘）
  const s = load({ reply: hang, cfg: { headMs: 5, giveUpMs: 0 } });
  await assert.rejects(s.L.rows({ from: "2026-12-24", to: "2026-12-24" }), { why: "blocked" }); assert.strictEqual(s.calls.length, 1);
});

test("回滿 9999 筆＝被截斷：切半重抓，不用缺一塊的資料", async () => {
  const all = []; for (let d = 18; d <= 24; d++) for (let i = 0; i < 2; i++) all.push(rec(`2026-12-${d}`, "番石榴-珍珠芭", 60 + i));
  const { L, calls } = load({ cfg: { cap: 5 }, reply: (q) => all.filter((r) => r["交易日期"] >= q.StartDate && r["交易日期"] <= q.EndDate).slice(-5) });
  const r = await L.rows({ from: "2026-12-18", to: "2026-12-24", market: "台中" });
  assert.strictEqual(r.length, 14, "7 天 × 2 筆一筆不少");
  assert.ok(calls.length > 3);
});

test("欄位改名：不能當成「沒有成交」", async () => {
  const { L } = load({ reply: () => [{ date: "2026-12-24", price: 10 }] });
  await assert.rejects(L.rows({ from: "2026-12-24", to: "2026-12-24" }), { why: "format" });
});

test("補一個市場：抓到就更新價格、存在手機；重開 App 不連網也看得到", async () => {
  const day = (iso, p) => [rec(iso, "番石榴-珍珠芭", p, { q: 3000 }), rec(iso, "番石榴-帝王芭", p + 20, { q: 1000 }), rec(iso, "玫瑰-紅", 99, { code: "N06" })];
  const all = [...day("2026-12-22", 61), ...day("2026-12-23", 62), ...day("2026-12-24", 63), rec("2026-12-21", "休市", 0, { code: "" })];
  const { L, calls, store } = load({ reply: (q) => all.filter((r) => r["交易日期"] >= q.StartDate && r["交易日期"] <= q.EndDate) });
  const x = app(L);
  await x.B.loaded("台中", "2026-12-21 22:57"); await x.B.freshen("台中");
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(x.log, ["台中:wait", "台中:ok"]);
  assert.strictEqual(x.a.sum.台中.番石榴.d, "2026-12-24"); assert.strictEqual(x.a.sum.台中.番石榴.l.avg, 68, "63×3000＋83×1000 加權");
  assert.strictEqual(x.a.sum.台中.番石榴.m, "珍珠芭"); assert.strictEqual(x.a.sum.台中.番石榴.v.珍珠芭.l.avg, 63); assert.strictEqual(x.a.sum.台中.番石榴.v.帝王芭.d, "2026-12-24");
  assert.strictEqual(x.ix.latest.台中.番石榴.date, "2026-12-24"); assert.deepStrictEqual(x.ix.markets[0].closed, ["2026-12-21"]);
  assert.strictEqual(x.ix.crop_map.玫瑰, undefined, "花不要");
  assert.strictEqual(x.B.state("台中").at, NOW);
  assert.ok(![...store.values()][0].includes("玫瑰"), "用不到的不佔手機空間");
  await x.B.freshen("台中"); assert.strictEqual(calls.length, 1, "剛抓過不再抓");
  // 重開 App（同一支手機、沒網路）
  const y = load({ store, reply: () => new TypeError("offline") }), z = app(y.L);
  await z.B.loaded("台中", "2026-12-21 22:57");
  assert.strictEqual(z.a.sum.台中.番石榴.l.avg, 68); assert.strictEqual(z.B.state("台中").at, NOW); assert.strictEqual(y.calls.length, 0);
  // 後端恢復、比手機晚抓：不能拿手機早上的舊價蓋回去
  const y2 = load({ store, reply: () => [] }), z2 = app(y2.L);
  await z2.B.loaded("台中", "2026-12-24 10:30");
  assert.strictEqual(z2.a.sum.台中.番石榴.d, "2026-12-20"); assert.strictEqual(z2.B.state("台中").at, undefined);
});

test("停更很久：最新一週先到、先畫；中間某段失敗不影響已經拿到的，下次再補", async () => {
  const { L, calls } = load({ cfg: { retryMs: [] }, reply: (q) => (q.EndDate <= "115.12.17" ? { status: 500, rows: [] } : [rec("2026-12-24", "番石榴-珍珠芭", 63)]) });
  const x = app(L, { upd: "2026-12-05 09:00" });
  await x.B.loaded("台中", "2026-12-05 09:00"); await x.B.freshen("台中");
  assert.deepStrictEqual(calls.map((c) => c.q.StartDate), ["115.12.18", "115.12.11"]);
  assert.strictEqual(x.B.state("台中").st, "ok"); assert.strictEqual(x.a.sum.台中.番石榴.d, "2026-12-24");
  const need = L.needDays("2026-12-24", NOW, "2026-12-05 09:00", (await L.open("t-live", "台中")).days);
  assert.ok(need.includes("2026-12-17") && need.includes("2026-12-05") && !need.includes("2026-12-24"));
});

test("抓不到：標成失敗＋原因，價格不動；按再抓一次會好", async () => {
  let up = false;
  const { L } = load({ cfg: { retryMs: [] }, reply: () => (up ? [rec("2026-12-24", "番石榴-珍珠芭", 63)] : new TypeError("Failed to fetch")) });
  const x = app(L); await x.B.loaded("台中", "2026-12-21 22:57"); await x.B.freshen("台中");
  assert.deepStrictEqual([x.B.state("台中").st, x.B.state("台中").why, x.a.sum.台中.番石榴.d], ["fail", "blocked", "2026-12-20"]);
  assert.match(L.whyText("blocked"), /VPN/); assert.match(L.whyText("offline"), /沒有網路/); assert.match(L.whyText("format"), /晚點再試/);
  up = true; await x.B.freshen("台中", true);
  assert.deepStrictEqual([x.B.state("台中").st, x.a.sum.台中.番石榴.d], ["ok", "2026-12-24"]);
});

test("主機維護回空的：不會把手機裡已經有的價洗掉", async () => {
  let empty = false;
  const { L } = load({ reply: (q) => (empty ? [] : [rec("2026-12-24", "番石榴-珍珠芭", 63)].filter((r) => between(q, "2026-12-24"))) });
  const x = app(L); await x.B.loaded("台中", "2026-12-21 22:57"); await x.B.freshen("台中");
  empty = true; await x.B.freshen("台中", true);
  assert.strictEqual((await L.open("t-live", "台中")).days["2026-12-24"].rows.length, 1);
});

test("私密瀏覽不能存：照樣抓得到、不當機", async () => {
  const { L } = load({ noCache: true, reply: () => [rec("2026-12-24", "番石榴-珍珠芭", 63)] });
  const x = app(L); await x.B.loaded("台中", "2026-12-21 22:57"); await x.B.freshen("台中");
  assert.strictEqual(x.a.sum.台中.番石榴.d, "2026-12-24");
});

test("比價：一個請求拿全台；別種作物、花市、不認得的市場不混進來；失敗不會自己一直重試", async () => {
  const rows = [rec("2026-12-24", "番石榴-珍珠芭", 63), rec("2026-12-24", "番石榴-珍珠芭", 70, { mk: "台北一" }), rec("2026-12-24", "番石榴-珍珠芭", 5, { mk: "台中市場" }),
    rec("2026-12-24", "紅番石榴-大", 9), rec("2026-12-24", "番石榴-珍珠芭", 8, { mk: "火星" })];
  const { L, calls } = load({ reply: () => rows });
  const x = app(L); await x.B.loaded("台中", "2026-12-21 22:57");
  const p = x.B.freshenCrop("番石榴"); assert.strictEqual(x.B.cropState("番石榴").st, "wait", "同一輪畫面就要能顯示抓取中");
  await p; await x.B.freshenCrop("番石榴");
  assert.deepStrictEqual(calls.map((c) => c.q), [{ StartDate: "115.12.21", EndDate: "115.12.24", Crop: "番石榴" }]);
  assert.deepStrictEqual([x.ix.latest.台中.番石榴.avg, x.ix.latest.台北一.番石榴.avg, x.ix.latest_var.台北一.番石榴], [63, 70, undefined]);
  assert.strictEqual(x.a.data.台中.番石榴["2026-12-24"].avg, 63, "打開過的市場，走勢也一起更新");
  assert.strictEqual(x.a.data.台北一.番石榴["2026-12-24"], undefined);
  await x.B.loaded("台北一", "2026-12-21 22:57");
  assert.strictEqual(x.a.data.台北一.番石榴["2026-12-24"].avg, 70, "從比價點進去，第一眼就是同一個價");
  const y = load({ cfg: { retryMs: [] }, reply: () => new TypeError("Failed to fetch") }), z = app(y.L);
  await z.B.freshenCrop("番石榴"); await z.B.freshenCrop("番石榴");
  assert.strictEqual(y.calls.length, 1); assert.strictEqual(z.B.cropState("番石榴").st, "fail");
  z.ix._live = false; await z.B.freshenCrop("甘藍", true); assert.strictEqual(y.calls.length, 1, "示範數字不補");
});

test("品種歷史下載完：手機補過的品種改用完整歷史重算", async () => {
  const { L } = load({ reply: () => [rec("2026-12-24", "番石榴-珍珠芭", 90)] });
  const x = app(L); await x.B.loaded("台中", "2026-12-21 22:57"); await x.B.freshen("台中");
  assert.strictEqual(x.a.sum.台中.番石榴.v.珍珠芭.r, 1.5, "還沒下載：沿用舊摘要的基準 60");
  const s = x.a.vars.台中.番石榴.珍珠芭; for (let i = 1; i <= 20; i++) s[`2026-11-${String(i).padStart(2, "0")}`] = { avg: 30, high: 30, mid: 30, low: 30, qty: 500 };
  x.B.refit("台中");
  assert.strictEqual(x.a.sum.台中.番石榴.v.珍珠芭.r, 3, "下載後：近 90 筆中位數 30");
});
