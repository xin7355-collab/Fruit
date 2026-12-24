/*
 * 手機直接向農業部補行情（live.js）的瀏覽器測試：iPhone 13 尺寸、台灣時區，農業部的回應用假的（不連外）。
 * 時間固定在「資料最新交易日＋4 天早上 9:30」＝後端停更 4 天，跟 2026-12-21 主機擋掉國外連線那次一樣。
 *  - 抓取中 → 抓到：價格換新、列表不跳位置、不重排；重開沒網路也看得到
 *  - 抓不到：黃底說原因和能做什麼，按「再抓一次」會好
 *  - 比價：一個請求拿全台最新價，點進別的市場第一眼就是同一個價
 *  - 市場資料讀不到：說讀不到、留在原本的市場，不拿示範數字冒充
 * smoke.cjs 會呼叫（兩支 App 各一次）；單獨跑：node tests/e2e/live.cjs
 */
const fs = require("fs");
const path = require("path");
const MOA = "https://data.moa.gov.tw/**", CORS = { "Access-Control-Allow-Origin": "*" };
const reply = (r, json) => r.fulfill({ json, headers: CORS });
/* 其他測試用：農業部回「沒有資料」，不真的連出去 */
const mockEmpty = (ctx) => ctx.route(MOA, (r) => reply(r, []));

const iso = (roc) => `${+roc.slice(0, 3) + 1911}-${roc.slice(4, 6)}-${roc.slice(7)}`;
const add = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

async function checkLive({ browser, iphone, base, name, root, out, check }) {
  const merchant = name === "merchant", url = base + (merchant ? "merchant/" : ""), pre = merchant ? "jb_" : "vs_";
  const read = (f) => JSON.parse(fs.readFileSync(path.join(root, merchant ? "merchant" : "", f), "utf8"));
  const ix = read("prices_index.json"), ver = read("version.json").v;
  const home = merchant ? "台中" : "西螺", day0 = Object.values(ix.latest[home]).reduce((m, c) => (c.date > m ? c.date : m), "");
  const upd = `${add(day0, 1)} 22:57`, today = add(day0, 4), now = Date.parse(`${today}T09:30:00+08:00`);
  /* 資料天天變、季節也會變 → 不寫死品項：挑最新一天有成交、分好幾個品種、最多市場在賣的 */
  const sold = (c) => ix.markets.filter((m) => (ix.latest[m.name][c] || {}).date >= add(day0, -1)).length;
  const crop = Object.keys(ix.latest_var[home]).filter((c) => ix.latest[home][c].date === day0 && Object.keys(ix.latest_var[home][c]).filter((v) => ix.latest_var[home][c][v].date === day0 && v !== "其他" && !v.includes("進口")).length > 1)
    .sort((a, b) => sold(b) - sold(a) || ix.latest[home][b].qty - ix.latest[home][a].qty)[0];
  /* 假的成交：最後一天＝原價的 2 倍（一定看得出換了），前面幾天＝原價；停更第 2 天休市 */
  const deal = (q) => { const out = [];
    for (let d = iso(q.get("StartDate")); d <= iso(q.get("EndDate")); d = add(d, 1)) for (const m of ix.markets) {
      if (q.get("Market") && q.get("Market") !== m.query) continue;
      const row = (code, n, a, qty) => ({ "交易日期": `${+d.slice(0, 4) - 1911}.${d.slice(5, 7)}.${d.slice(8)}`, "種類代碼": code, "作物名稱": n, "市場名稱": m.query, "上價": a, "中價": a, "下價": a, "平均價": a, "交易量": qty });
      if (d === add(day0, 1)) { out.push(row("", "休市", 0, 0)); continue; }
      const lat = ix.latest[m.name], k = d === today ? 2 : 1;
      for (const c in lat) { if (q.get("Crop") && !c.includes(q.get("Crop"))) continue;
        const code = ix.categories[c] === "水果" ? "N05" : "N04", vs = (ix.latest_var[m.name] || {})[c];
        for (const v of vs ? Object.keys(vs) : [""]) { const x = v ? vs[v] : lat[c]; out.push(row(code, v ? `${c}-${v}` : c, +(x.avg * k).toFixed(1), x.qty || 1)); } } }
    return out; };
  const open = async (moa, o = {}) => {
    const ctx = o.ctx || await browser.newContext({ ...iphone, serviceWorkers: "block", timezoneId: "Asia/Taipei" });
    if (!o.ctx) {
      await ctx.addInitScript(([p, v, fs]) => { localStorage.setItem(p + "seenver", v); if (fs) localStorage.setItem(p + "fs", fs); }, [pre, ver, o.fs]);   // 看過這版 → 「更新內容」不會跳出來蓋住按鈕
      await ctx.route("**/version.json", (r) => r.abort());
      await ctx.route("**/live.js*", (r) => r.fulfill({ body: fs.readFileSync(path.join(root, "live.js"), "utf8").replace("retryMs: [1500, 4000]", "retryMs: [50, 50]"), contentType: "text/javascript" }));   // 不必真的等 5 秒
      await ctx.route(/prices_index\.json$/, (r) => r.fulfill({ json: { ...ix, updated: upd } }));
      await ctx.route(/_recent\.json$/, async (r) => { const res = await r.fetch(), j = await res.json(); j.updated = upd; r.fulfill({ json: j }); });
    }
    const p = await ctx.newPage(), errs = [], asked = [];
    p.on("pageerror", (e) => errs.push(e.message));
    await p.clock.setFixedTime(now);
    await p.route(MOA, async (r) => { const q = new URL(r.request().url()).searchParams; asked.push(q); return moa(r, q); });
    if (o.init) await o.init(p);
    await p.goto(url, { waitUntil: "domcontentloaded" });
    await p.waitForSelector(o.wait || (merchant ? "#board .row" : "#board .mcard"));
    return { ctx, p, errs, asked };
  };
  const list = merchant ? "#board .row" : "#board .mcard", head = merchant ? "#board .dayline" : "#updated";
  const board = (p) => p.evaluate((s) => ({ names: [...document.querySelectorAll(s)].map((e) => (e.querySelector(".r-nm,.mc-nm") || {}).textContent + ((e.querySelector(".r-sub,.mc-var") || {}).textContent || "")),
    top: Math.round(document.querySelector(s).getBoundingClientRect().top), day: [...new Set(Object.values(MSUM[MARKET]).map((x) => x.d))].sort().pop() }), list);
  const px = (p, c) => p.evaluate((x) => priceView(x, mainVar(x) || undefined).avg, c);
  const until = (p, sel, txt) => p.waitForFunction(([s, t]) => (document.querySelector(s) || { textContent: "" }).textContent.includes(t), [sel, txt], { timeout: 15000 });
  const noErr = (errs, what) => check(errs.length === 0, `${name} ${what}沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
  const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  console.log(`\n[${name}] 手機直接補行情（假設今天 ${today}，後端停在 ${day0}）`);

  // ── 1. 抓得到：先說正在抓，抓到後價格換新、列表不跳 ──
  let go; const gate = new Promise((ok) => { go = ok; });
  let { ctx, p, errs, asked } = await open(async (r, q) => { await gate; return reply(r, deal(q)); });
  await until(p, head, "正在抓最新");
  const a = await board(p), old = await px(p, crop);
  check(a.day === day0, `${name} 抓的時候先顯示手上的價（${day0}）`);
  if (merchant) check(!(await p.locator(".dayline.old").count()), "merchant 抓取中不先嚇人（不跳黃底警告）");
  await p.screenshot({ path: path.join(out, `${name}-live-wait.png`) });
  go(); await until(p, head, merchant ? "09:30 更新" : "09:30");
  const b = await board(p), fresh = await px(p, crop);
  check(b.day === today && Math.abs(fresh - old * 2) < 0.11, `${name} 抓到後換成今天的價（${crop} ${old} → ${fresh}）`);
  check(asked.length === 1 && iso(asked[0].get("StartDate")) === add(day0, 1) && iso(asked[0].get("EndDate")) === today, `${name} 只發一個請求、只抓缺的那幾天（${asked.length} 個）`);
  check(JSON.stringify(a.names) === JSON.stringify(b.names), `${name} 補到新價後列表順序不變`);
  if (merchant) check(Math.abs(a.top - b.top) <= 2, `merchant 補到新價後列表不會往上跳（${a.top} → ${b.top}）`);
  check((await p.locator(".oldbar, .dayline.old").count()) === 0, `${name} 有今天的價就不再警告`);
  await p.screenshot({ path: path.join(out, `${name}-live-ok.png`) });
  await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await p.waitForTimeout(300);
  check(asked.length === 1, `${name} 切回 App：10 分鐘內抓過就不再抓`);
  // 看走勢（下載品種歷史後）圖上也有今天、數字不變
  await p.evaluate((c) => { openDetail(c, mainVar(c)); if (typeof openTrend === "function") openTrend(); }, crop);
  await p.waitForFunction(() => VARFULL[MARKET]); await p.waitForTimeout(200);
  const tr = await p.evaluate(() => ({ last: QDATA[QDATA.length - 1][0], n: QDATA.length, avg: priceView(DETAIL, CURVAR).avg, t: document.getElementById("mktDetail").textContent }));
  check(tr.last === today && tr.n > 30 && tr.avg === fresh && !/NaN|undefined/.test(tr.t), `${name} 走勢圖接到今天（${tr.n} 天、最後 ${tr.last}）`);
  noErr(errs, "補行情"); await p.close();
  // 重開、沒網路：照樣是今天的價
  let s = await open((r) => r.abort(), { ctx });
  await s.p.waitForTimeout(400);
  check(Math.abs((await px(s.p, crop)) - fresh) < 0.01 && (await board(s.p)).day === today, `${name} 重開時抓不到也看得到剛剛的價（存在手機）`);
  noErr(s.errs, "重開"); await ctx.close();

  // ── 2. 抓不到 → 說原因；再抓一次會好 ──
  let up = false;
  s = await open((r, q) => (up ? reply(r, deal(q)) : r.abort()), { fs: "xl" });
  await s.p.waitForSelector("#liveRetry", { timeout: 15000 });
  const warn = await s.p.textContent(merchant ? ".dayline.old" : ".oldbar");
  check(/4 天/.test(warn) && /VPN/.test(warn) && /問市場/.test(warn), `${name} 抓不到：寫停更幾天、原因、先問市場（${warn.replace(/\s+/g, " ").slice(0, 60)}）`);
  check(await fits(s.p) && (await s.p.locator("#liveRetry").boundingBox()).height >= 44, `${name} 特大字：抓不到的提醒不超出畫面、按鈕夠大`);
  await s.p.screenshot({ path: path.join(out, `${name}-live-fail-xl.png`) });
  up = true; await s.p.click("#liveRetry"); await until(s.p, head, "09:30");
  check((await board(s.p)).day === today && !(await s.p.locator("#liveRetry").count()), `${name} 按「再抓一次」→ 換成今天的價、提醒消失`);
  noErr(s.errs, "抓不到"); await s.ctx.close();

  // ── 3. 市場資料讀不到：不能拿示範數字冒充 ──
  const other = merchant ? "西螺" : "台北一", f = path.basename(ix.markets.find((m) => m.name === other).file), f0 = path.basename(ix.markets.find((m) => m.name === home).file);
  s = await open((r, q) => reply(r, deal(q)), { init: (q) => q.route(`**/${f}`, (r) => r.abort()) });
  await s.p.evaluate((m) => switchMarket(m), other); await s.p.waitForTimeout(300);
  const sel = merchant ? "#mktSelBoard" : "#mktLabelSel";
  check((await s.p.evaluate(() => MARKET)) === home && (await s.p.inputValue(sel)) === home && (await s.p.textContent("#toast")).includes(`讀不到${other}`), `${name} 換市場讀不到 → 說讀不到、留在${home}`);
  noErr(s.errs, "換市場失敗"); await s.ctx.close();
  s = await open((r, q) => reply(r, deal(q)), { wait: "#mkRetry", init: (q) => q.route(`**/${f0}`, (r) => r.abort()) });
  check((await s.p.textContent("#board")).includes("讀不到") && !(await s.p.locator(list).count()), `${name} 開 App 讀不到行情 → 直接說讀不到，不放假數字`);
  noErr(s.errs, "開 App 讀不到"); await s.ctx.close();
  if (!merchant) return;

  // ── 4. 比價（精準進貨） ──
  let ok = false;
  s = await open((r, q) => (ok || q.get("Market") ? reply(r, deal(q)) : r.abort()));
  await until(s.p, head, "09:30"); asked = s.asked; const n0 = asked.length;
  await s.p.evaluate((c) => openCompare(c), crop);
  await s.p.waitForSelector("#cmpRetry", { timeout: 15000 });
  check((await s.p.textContent("#cmpResult")).includes("抓不到更新的價格") && (await s.p.locator(".cmprow").count()) > 3, "merchant 比價抓不到最新價 → 先列之前的、說原因");
  const n1 = asked.length; await s.p.evaluate(() => renderCompare()); await s.p.waitForTimeout(300);
  check(asked.length === n1, "merchant 比價失敗後不會自己一直重試");
  ok = true; await s.p.click("#cmpRetry"); await s.p.waitForFunction(() => !document.getElementById("cmpRetry") && !document.getElementById("cmpResult").textContent.includes("正在抓"));
  const cr = await s.p.evaluate(() => [...document.querySelectorAll(".cmprow")].map((e) => ({ mk: e.dataset.mk, d: e.querySelector("small").textContent.slice(0, 10), v: e.querySelector(".pv").textContent })));
  check(cr.filter((r) => r.d === today).length >= 5 && asked[asked.length - 1].get("Crop") === crop && !asked[asked.length - 1].get("Market"), `merchant 比價一個請求換成各市場今天的價（${cr.filter((r) => r.d === today).length} 個市場；共 ${asked.length - n0} 次含重試）`);
  await s.p.screenshot({ path: path.join(out, "merchant-live-compare.png") });
  // 點進別的市場：後端檔案還停在 4 天前，但第一眼就要跟比價頁同一個價（此時那個市場的整批行情還沒抓回來）
  const t = cr.find((r) => r.mk !== home && r.d === today);
  await s.p.route(MOA, () => {}); await s.p.evaluate((m) => document.querySelector(`.cmprow[data-mk="${m}"]`).click(), t.mk);
  await s.p.waitForSelector("#wPrice");
  check((await s.p.textContent("#wPrice")) === t.v, `merchant 從比價點${t.mk}市場，第一眼就是同一個價（${t.v}）`);
  noErr(s.errs, "比價補行情"); await s.ctx.close();

  // ── 5. 正在看價格頁時補到新價：數字換掉、說一聲 ──
  let go2; const gate2 = new Promise((k) => { go2 = k; });
  s = await open(async (r, q) => { await gate2; return reply(r, deal(q)); });
  await until(s.p, head, "正在抓最新"); await s.p.evaluate((c) => openDetail(c), crop);
  const w0 = await s.p.textContent("#wPrice"), d0 = await s.p.textContent(".g-d"); go2();
  await s.p.waitForFunction((w) => document.getElementById("wPrice").textContent !== w, w0);
  check(d0.includes("更新中") && (await s.p.textContent(".g-d")).includes("月") && (await s.p.textContent("#toast")).includes("剛抓到最新價格"), `merchant 價格頁：寫「更新中」→ 換成今天的價並提示（${w0} → ${await s.p.textContent("#wPrice")}）`);
  await s.p.evaluate((c) => { goHome(); CAT = cropCat(c); switchTab("pick"); }, crop);
  const tile = await s.p.textContent(`.tile[data-c="${crop}"] .t-px`);
  check(tile === (await s.p.evaluate((c) => pxU(priceView(c, mainVar(c)).avg).toFixed(1), crop)), `merchant「全部」也是新價（${tile}）`);
  noErr(s.errs, "價格頁補行情"); await s.ctx.close();
}
module.exports = { checkLive, mockEmpty };
