/*
 * 手機尺寸冒煙測試（Playwright，Chromium 模擬 iPhone 13）：精準務農＋精準進貨。
 * 自帶靜態伺服器，把 repo 根目錄掛在 /Fruit/ 底下，模擬 GitHub Pages 的實際路徑。
 *
 * 檢查：
 *  - 沒有 JS 例外、沒有 console error
 *  - 讀到真實行情（不是示範資料），歷史檔＋當月檔都 200
 *  - 精準務農：行情看板有卡片；點第一張卡 → K 線詳細頁打開
 *  - 精準進貨：我的貨 → 價格頁（自動計算）→ 看走勢 → 比各市場，‹ 一步步回原位置
 *  - 每個分頁都切得過去、版面沒有橫向捲動（手機上最常見的破版）
 *  - 精準進貨只寫 jb_ 開頭的 localStorage、精準務農只寫 vs_ 開頭（兩支同網域不可互蓋設定）
 * 截圖存 test-results/（CI 失敗時會上傳）。
 *
 * 只跑一支：E2E_APP=farmer 或 merchant（本機可兩支同時跑，省一半時間）
 * 執行：node tests/e2e/smoke.cjs        （需要 playwright 與 Chromium；CI 會自動安裝）
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
const { checkLive, mockEmpty } = require("./live.cjs");

// E2E_ROOT 可指向別的目錄（例如轉成新格式的資料副本）；E2E_SPLIT=1 時另外驗證「品種歷史點了才下載」
const ROOT = process.env.E2E_ROOT || path.resolve(__dirname, "..", "..");
// 資料已是新格式（prices_index.json fmt=2：品種歷史拆檔）就自動一併驗「品種歷史點了才下載」
const SPLIT = process.env.E2E_SPLIT === "1" || (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, "prices_index.json"), "utf8")).fmt === 2; } catch (e) { return false; }
})();
const OUT = path.join(ROOT, "test-results");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json",
  ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".css": "text/css" };

function serve() {
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]);
    if (!p.startsWith("/Fruit/")) { res.writeHead(404); return res.end(); }
    p = p.slice("/Fruit".length);
    if (p.endsWith("/")) p += "index.html";
    const f = path.join(ROOT, path.normalize(p));
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}

const failures = [];
function check(cond, msg) { console.log(`${cond ? "  ✓" : "  ✗"} ${msg}`); if (!cond) failures.push(msg); }

async function openApp(ctx, url, name) {
  const page = await ctx.newPage();
  const errors = [], json = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("response", (r) => { if (r.url().endsWith(".json")) json.push([r.status(), new URL(r.url()).pathname]); });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector(name === "merchant" ? "#board .dayline" : "#mode", { timeout: 15000 });
  await page.waitForTimeout(800);
  // 首次開啟會跳「更新內容」彈窗，先關掉
  if (await page.locator("#clModal.on").count()) await page.click("#closeCl");
  console.log(`\n[${name}] ${url}`);
  return { page, errors, json };
}

async function noHScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

async function checkBoardAndDetail(page, name) {
  const cards = await page.locator(".mcard").count();
  check(cards > 0, `${name} 行情看板有卡片（${cards} 張）`);
  check(await noHScroll(page), `${name} 行情看板沒有橫向捲動`);
  if (cards > 0) {
    // 價格區（.mc-right）才是進 K 線；左半邊是「說明」。多品種卡先展開，再點第一個品種的價格區。
    const right = page.locator(".mcard .mc-right:not(.nolink)");
    if (await right.count()) await right.first().click(); else await page.locator(".mcard").first().click();
    await page.waitForTimeout(600);
    if (!(await page.locator("#mktDetail").isVisible())) {
      const child = page.locator(".mc-child .mc-right:not(.nolink)");
      if (await child.count()) { await child.first().click(); await page.waitForTimeout(600); }
    }
    check(await page.locator("#mktDetail").isVisible(), `${name} 點卡片打開 K 線詳細頁`);
    check(await noHScroll(page), `${name} K 線詳細頁沒有橫向捲動`);
    await page.screenshot({ path: path.join(OUT, `${name}-detail.png`) });
  }
}

async function checkNewFeatures(page, name, json, base) {
  // 俗名搜尋：「高麗菜」要找到「甘藍」
  await page.fill("#cropSearch", "高麗菜");
  await page.waitForTimeout(500);
  const sugTxt = await page.evaluate(() => (document.getElementById("cropSug") || {}).textContent || "");
  const cardTxt = await page.evaluate(() => [...document.querySelectorAll(".mcard")].map((c) => c.textContent).join("|"));
  check(sugTxt.includes("甘藍") || cardTxt.includes("甘藍"), `${name} 搜「高麗菜」找得到甘藍`);
  await page.fill("#cropSearch", "");
  await page.dispatchEvent("#cropSearch", "input");
  await page.goto(page.url(), { waitUntil: "networkidle" });
  if (await page.locator("#clModal.on").count()) await page.click("#closeCl");
  // 看板排序：選「較上週漲最多」要記住；「最便宜／最貴（對比近 90 日）」已拿掉（2026-10-31 使用者要求不下貴賤判斷）
  check(await page.locator("#bSort").count() === 1, `${name} 看板有排序選單`);
  const opts = await page.evaluate(() => [...document.querySelectorAll("#bSort option")].map((o) => o.value));
  check(!opts.includes("cheap") && !opts.includes("dear"), `${name} 排序沒有「最便宜／最貴（對比近 90 日）」（${opts.join(",")}）`);
  await page.selectOption("#bSort", "up");
  await page.waitForTimeout(400);
  const key = "vs_sort";
  check((await page.evaluate((k) => localStorage.getItem(k), key)) === "up", `${name} 排序選擇有記住（${key}）`);
  await page.evaluate((k) => localStorage.setItem(k, "cheap"), key);   // 舊版存的值：要當成預設，不能壞掉
  await page.evaluate(() => renderBoard());
  check((await page.inputValue("#bSort")) === "", `${name} 舊版排序設定「cheap」自動當成預設順序`);
  await page.selectOption("#bSort", "");
  await page.waitForTimeout(300);
  // 詳細頁：月份熱圖、開價檢查、去年同期圖例
  const right = page.locator(".mcard .mc-right:not(.nolink)");
  if (await right.count()) await right.first().click(); else await page.locator(".mcard").first().click();
  await page.waitForTimeout(600);
  if (!(await page.locator("#mktDetail").isVisible())) {
    const child = page.locator(".mc-child .mc-right:not(.nolink)");
    if (await child.count()) { await child.first().click(); await page.waitForTimeout(800); }
  }
  check(await page.locator("#mktDetail .mheat").count() === 1, `${name} 詳細頁有 12 個月價格熱圖`);
  check(await page.locator("#mktDetail details.offer").count() === 1, `${name} 詳細頁有開價檢查`);
  await page.evaluate(() => { const d = document.querySelector("#mktDetail details.offer"); if (d) d.open = true; });
  await page.fill("#ofPrice", "10");
  await page.waitForTimeout(200);
  const res = await page.textContent("#ofRes");
  check(/元\/公斤/.test(res) && /(划算|合理|偏貴|太貴|很好|偏低|壓價)/.test(res), `${name} 開價檢查有結論（${res.slice(0, 24)}…）`);
  check((await page.textContent("#qcap")).includes("去年同期"), `${name} 走勢圖有去年同期虛線`);
  check(await noHScroll(page), `${name} 新功能沒有造成橫向捲動`);
  // 每日摘要：有就要能按 ✕ 收起（同一個資料日不再出現）
  await page.goto(page.url(), { waitUntil: "networkidle" });
  if (await page.locator("#clModal.on").count()) await page.click("#closeCl");
  const dgN = await page.locator(".digest").count();
  check(dgN === 1, `${name} 看板頂端有每日摘要（今日提示）`);
  if (dgN) {
    const dgTxt = await page.textContent(".digest");
    check(/較上週|成交量|西螺/.test(dgTxt), `${name} 摘要列出較上週漲跌／成交量（${dgTxt.slice(0, 26)}…）`);
    check(!/適合|偏貴|偏便宜|比平常(貴|便宜)/.test(dgTxt), `${name} 摘要只講事實、不下「適合出貨／多進」判斷`);
    await page.click(".dg-x");
    await page.waitForTimeout(300);
    check(await page.locator(".digest").count() === 0, `${name} 按 ✕ 後摘要收起`);
    await page.evaluate((k) => localStorage.removeItem(k), "vs_digest");
  }
  // 今日休市橫幅：把今天塞進這個市場的休市日，看板頂端要出現提示
  await page.goto(page.url(), { waitUntil: "networkidle" });
  if (await page.locator("#clModal.on").count()) await page.click("#closeCl");
  await page.evaluate(() => { const e = INDEX.markets.find((m) => m.name === MARKET); e.closed = [...(e.closed || []), todayISO()]; renderBoard(); });
  // 行情停更：今天＝最新成交日＋5 天要提醒，＋1 天不提醒
  const old = await page.evaluate(() => { const l = Object.values(INDEX.latest[MARKET]).reduce((m, c) => (c && c.date > m ? c.date : m), ""), f = todayISO, r = [];
    for (const n of [1, 5]) { const iso = new Date(Date.parse(l + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10); todayISO = () => iso; renderBoard(); r.push((document.querySelector(".oldbar") || {}).textContent || ""); }
    todayISO = f; renderBoard(); return r; });
  check(old[0] === "" && old[1].includes("5 天前"), `${name} 行情停更 5 天會提醒、1 天不會（${old[1].slice(0, 30)}）`);
  check(await page.locator(".closedbar:not(.oldbar)").count() === 1, `${name} 休市日顯示「今天休市」提示`);
  {
    // 手續費可調：設 10% 後，詳細頁「農民實得」要跟著變
    await page.evaluate(() => { localStorage.setItem("vs_fee", "10"); });
    const pr = page.locator(".mcard .mc-right:not(.nolink)");
    if (await pr.count()) await pr.first().click(); else await page.locator(".mcard").first().click();
    await page.waitForTimeout(500);
    const note = (await page.textContent("#mktDetail .rolenote")) || "";
    check(note.includes("10%"), `farmer 手續費設 10% 後「農民實得」跟著變（${note.slice(0, 30)}…）`);
    // 產地價：塞一筆今天的產地價給這個作物，詳細頁要出現「產地價」與送拍賣的比較
    const ok = await page.evaluate(() => { const c = wholesaleOf(DETAIL) || DETAIL;
      ORIGIN = { items: { [c]: [{ name: c, latest: [todayISO(), 20], series: {} }] } }; renderDetail(DETAIL, CURVAR); return c; });
    const ot = (await page.textContent("#mktDetail .origin").catch(() => "")) || "";
    check(ot.includes("產地價") && ot.includes("送"), `farmer 詳細頁顯示產地價與送拍賣比較（${ok}）`);
    await page.evaluate(() => localStorage.removeItem("vs_fee"));
  }
  await page.screenshot({ path: path.join(OUT, `${name}-detail-new.png`), fullPage: true });
}

async function checkNoJudgmentAndNames(page, name) {
  const t = await page.evaluate(() => { const fr = [...document.querySelectorAll("#catbar button")].find((b) => b.textContent.includes("水果"));
    const veg = document.querySelector("#board").textContent; if (fr) fr.click(); return veg; });
  await page.waitForTimeout(400);
  const all = t + (await page.textContent("#board"));
  check(!/偏貴|偏便宜/.test(all) && (await page.locator(".mcard .tag:not(.season)").count()) === 0, `${name} 看板卡片沒有偏貴／偏便宜標籤`);
  check(!/綜合/.test(all), `${name} 看板卡片沒有「綜合」均價`);
  const alias = await page.evaluate(() => [...document.querySelectorAll(".mcard .alias, .mcard .mc-nm small.alias")].map((e) => e.textContent).slice(0, 3));
  const vegAlias = /\((高麗菜|空心菜|大白菜|地瓜葉|小黃瓜|芭樂|哈密瓜|香瓜|火龍果|柳丁)\)/.test(all + alias.join(""));
  check(vegAlias, `${name} 名稱旁有常用俗名（例：番石榴(芭樂)；看到 ${alias.join("、") || "無"}）`);
}

async function checkLargeFont(ctx, url, name) {
  const pre = name === "merchant" ? "jb_" : "vs_";
  const p = await ctx.newPage();
  await p.addInitScript((pre) => { try { localStorage.setItem(pre + "fs", "xl"); localStorage.removeItem(pre + "seenver"); } catch (e) {} }, pre);
  await p.goto(url, { waitUntil: "networkidle" });
  await p.waitForTimeout(700);
  // 特大字體：「更新內容」彈窗的 ✕ 要在畫面內按得到（曾經整頁變寬、✕ 跑到畫面外）
  if (await p.locator("#clModal.on").count()) {
    const r = await p.locator("#closeCl").boundingBox();
    check(!!r && r.x >= 0 && r.x + r.width <= 390, `${name} 特大字體：更新內容彈窗的 ✕ 在畫面內（x=${r && Math.round(r.x)}）`);
    await p.click("#closeCl");
  }
  if (name === "merchant") { await merchantXL(p); await p.evaluate((pre) => localStorage.removeItem(pre + "fs"), pre); await p.close(); return; }
  const g = await p.locator("#gear").boundingBox();
  check(!!g && g.x + g.width <= 390, `${name} 特大字體：右上 ⚙️ 沒被擠出畫面`);
  check(await noHScroll(p), `${name} 特大字體：看板沒有橫向捲動`);
  const card = p.locator(".mcard .mc-right:not(.nolink), button.mcard").first();
  if (await card.count()) { await card.click(); await p.waitForTimeout(500); check(await noHScroll(p), `${name} 特大字體：詳細頁沒有橫向捲動`); }
  for (const t of ["forecast", "harvest"]) {
    await p.click(`.tab[data-t="${t}"]`); await p.waitForTimeout(400);
    check(await noHScroll(p), `${name} 特大字體：分頁「${t}」沒有橫向捲動`);
  }
  await p.screenshot({ path: path.join(OUT, `${name}-xl.png`) });
  await p.evaluate((pre) => localStorage.removeItem(pre + "fs"), pre);
  await p.close();
}

/* 颱風狀態：氣象署的真實資料（tests/test_typhoon.py 產生）。瀏覽器的時間固定在那份資料的時刻，否則會被當成早就結束的颱風。
   champi＝薔琵警報期間（nopath＝同一時刻但還沒有路徑）、infa＝煙花在 2,000 公里外、ended＝查帕卡結束 43 天後、fail＝讀不到、old＝兩天前的檔 */
const TY_AT = { champi: "2026-10-23T09:00:00+08:00", nopath: "2026-10-23T09:00:00+08:00", infa: "2026-10-31T17:00:00+08:00", ended: "2026-12-25T08:10:00+08:00", old: "2026-10-25T09:00:00+08:00", fail: "2026-12-25T08:10:00+08:00" };
async function useTyphoon(p, name) {
  const at = new Date(TY_AT[name]), tw = new Date(+at + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
  await p.clock.setFixedTime(at);
  await p.unroute("**/typhoon_status.json").catch(() => {});
  const file = path.join(__dirname, "fixtures", `typhoon_status_${name === "old" || name === "nopath" ? "champi" : name}.json`);
  await p.route("**/typhoon_status.json", (r) => (name === "fail" ? r.abort() : name !== "nopath" ? r.fulfill({ path: file, contentType: "application/json" })
    : r.fulfill({ json: { ...JSON.parse(fs.readFileSync(file, "utf8")), track: null, past: null, now: null, others: [] } })));   // 警報先發、路徑還沒進來
  await p.route("**/weather_forecast.json", async (r) => {   // 預報的更新時間跟著改，才不會被當成過期
    const res = await r.fetch(); let j = {}; try { j = await res.json(); } catch (e) {}
    j.updated = tw; return r.fulfill({ response: res, json: j });
  });
  await p.route(/tile\.openstreetmap\.org|windy\.com/, (r) => r.abort());   // 底圖磚是外部服務：測試不依賴它，只驗向量圖層
}

async function checkTyphoonMap(ctx, url, name) {
  // 彩色底圖＋已發生路徑／預報路徑／暴風圈／70% 範圍／你的位置；標籤不可重疊；說明卡的數字對你設定的縣市算
  const pre = name === "merchant" ? "jb_" : "vs_", county = name === "merchant" ? "台中" : "雲林";
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => { const loc = (m.location() || {}).url || "";
    if (m.type() === "error" && !/^https?:\/\/(?!127\.0\.0\.1)/.test(loc) && !/tile\.openstreetmap|windy|ERR_FAILED|net::/.test(m.text())) errs.push(m.text()); });
  await useTyphoon(p, "champi");
  await p.addInitScript(([pre, c]) => { try { localStorage.setItem(pre + "region", c); } catch (e) {} }, [pre, county + (county === "台中" ? "市" : "縣")]);
  await p.goto(url, { waitUntil: "networkidle" });
  if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
  // 精準進貨：「天氣 → 颱風動態」子分頁；精準務農：田園巡查的颱風詳情彈窗
  await p.evaluate((n) => (n === "merchant" ? goTyphoon() : openTyphoon()), name);
  await p.waitForSelector("#tyMap .leaflet-tooltip", { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(400);
  const st = await p.evaluate(() => {
    const tips = [...document.querySelectorAll("#tyMap .leaflet-tooltip")].map((t) => { const r = t.getBoundingClientRect(); return { t: t.textContent, r: [r.left, r.top, r.right, r.bottom] }; });
    let overlap = 0;
    for (let i = 0; i < tips.length; i++) for (let j = i + 1; j < tips.length; j++) {
      const a = tips[i].r, b = tips[j].r; if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) overlap++; }
    const q = (x) => (document.querySelector(x) || {}).textContent || "";
    return { paths: document.querySelectorAll("#tyMap path").length, tips: tips.map((x) => x.t), overlap, card: q(".tycard"), verdict: q(".ty-v"),
      rows: [...document.querySelectorAll(".ty-r")].map((r) => r.querySelector("dt").textContent + "：" + r.querySelector("dd").textContent),
      info: q(".tyinfo"), legend: q(".tylegend"), iframes: document.querySelectorAll("iframe").length,
      links: [...document.querySelectorAll(".tybtn")].filter((a) => a.offsetParent).map((a) => a.href) };
  });
  check(st.paths >= 10, `${name} 颱風地圖畫出路徑、暴風圈、機率範圍（${st.paths} 個圖形）`);
  check(st.tips.includes(county) && st.tips.some((t) => /薔琵 10\/23 08時/.test(t)) && !/現在/.test(st.tips.join("")),
    `${name} 颱風地圖標出你的位置（${county}）與颱風位置的觀測時間（不寫「現在」）`);
  check(st.tips.length >= 6, `${name} 靠近台灣時預報點都標時間（${st.tips.length} 個標籤）`);
  check(st.overlap === 0, `${name} 颱風地圖的標籤互不重疊（${st.tips.join("、")}）`);
  check(st.verdict === `${county}在陸上颱風警報範圍內`, `${name} 一句話結論（${st.verdict}）`);
  check(st.rows.length === 4 && st.rows[0].includes(`包含${county}`) && st.rows[1].startsWith(`現在離${county}：約`) && st.rows[2].startsWith(`最靠近${county}：明天凌晨`) && /碰到.+離開/.test(st.rows[3]),
    `${name} 四行說明對${county}算（${st.rows.join("｜")}）`);
  check(!/%|機率|追蹤中|侵襲/.test(st.card) && (county === "雲林" || !st.card.includes("雲林")), `${name} 說明卡沒有自己推估的機率、沒有雲林的數字`);
  check(/14 級風/.test(st.info) && !/hPa|m\/s/.test(st.info), `${name} 地圖下方有颱風強度（${st.info}）`);
  check(/預報路徑/.test(st.legend) && /70% 機率範圍/.test(st.legend), `${name} 地圖圖例完整`);
  check(await noHScroll(p), `${name} 颱風詳情沒有橫向捲動`);
  check(st.iframes === 0, `${name} 颱風詳情沒有 windy 內嵌即時影像（使用者要求拿掉）`);
  const cut = await p.evaluate(() => { const root = document.documentElement, keep = root.dataset.fs;
    const bad = ["s", "m", "l", "xl"].filter((f) => { root.dataset.fs = f; return [...document.querySelectorAll(".tybtn")].some((b) => b.scrollWidth > b.clientWidth + 1); });
    root.dataset.fs = keep; return bad; });
  check(cut.length === 0, `${name} 外部連結四種字級都沒有被切掉${cut.length ? "（" + cut.join("、") + "）" : ""}`);
  check(["cwa.gov.tw", "ncdr.nat.gov.tw", "windy.com"].every((h) => st.links.some((u) => u.includes(h))),
    `${name} 保留外部連結：氣象署、NCDR、windy 全螢幕（${st.links.length} 個）`);
  await p.screenshot({ path: path.join(OUT, `${name}-typhoon-map.png`) });
  if (name === "merchant") {   // 地圖捲到底部選單、上面標題的位置時，不可蓋住它們（Leaflet 圖層 z-index 200～1000）
    const cover = await p.evaluate(async () => {
      const m = document.querySelector("#tyMap"), bad = [];
      const under = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [[0.15, 0.5], [0.5, 0.5], [0.85, 0.3], [0.5, 0.12]].filter(([x, y]) => {
        const e = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y); return e && m.contains(e); }).length; };
      const y0 = m.getBoundingClientRect().top + scrollY, h = m.offsetHeight;
      for (const [sel, y] of [[".tabs", y0 - innerHeight + h / 2], ["header.slim", y0 + h / 2]]) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); if (under(sel)) bad.push(sel); }
      return bad;
    });
    check(cover.length === 0, `merchant 地圖不會蓋住底部選單和上面的標題${cover.length ? "（被蓋住：" + cover.join("、") + "）" : ""}`);
    const hl = await p.evaluate(() => { setRegion("花蓮縣", ""); return [...document.querySelectorAll(".ty-r")].map((r) => r.textContent).join("｜"); });
    const hv = await p.evaluate(() => document.querySelector(".tycard").innerText);
    check(/現在離花蓮/.test(hl) && /花蓮已經在暴風圈裡/.test(hv) && /先待在室內/.test(hv) && !/台中|雲林/.test(hl + hv), `merchant 換縣市後數字與建議跟著換（${hl}）`);
    await p.evaluate(() => { localStorage.removeItem("jb_region"); switchTab("market"); });
  } else await p.evaluate(() => closeTyphoon());
  check(!(await p.locator("#tyMap .leaflet-pane").count()), `${name} 離開颱風詳情會釋放地圖`);
  check(errs.length === 0, `${name} 颱風詳情沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
  await p.close();
}

async function checkWeatherTabs(ctx, url) {
  // 天氣分頁分「近期天氣／颱風動態」，有颱風時旁邊亮紅點；24 小時改左右滑動（2026-10-31 使用者要求）
  const open = async (name, fsz) => {
    const p = await ctx.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    await useTyphoon(p, name);
    await p.addInitScript((f) => { try { if (f) localStorage.setItem("jb_fs", f); else localStorage.removeItem("jb_fs"); } catch (e) {} }, fsz || "");
    await p.goto(url, { waitUntil: "networkidle" });
    if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
    return { p, errs };
  };
  const ty = async (p) => { await p.click('.wxtabs button[data-w="ty"]'); await p.waitForTimeout(300); return ((await p.textContent("#weatherWrap")) || "").replace(/\s+/g, " "); };
  let { p, errs } = await open("infa");
  check(await p.locator('.tab[data-t="weather"].dot').count() === 1, "merchant 有颱風時主分頁「天氣」亮紅點");
  await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(400);
  const tabs = await p.evaluate(() => [...document.querySelectorAll(".wxtabs button")].map((b) => b.textContent.trim()));
  check(tabs.join("|") === "近期天氣|颱風動態", `merchant 天氣分頁有子分頁（${tabs.join("、")}）`);
  check(await p.locator(".wxtabs .rdot").count() === 1, "merchant「颱風動態」旁亮紅點");
  const strip = await p.evaluate(() => { const s = document.querySelector(".wxs"); if (!s) return null;
    return { cards: s.querySelectorAll(".wxc").length, sw: s.scrollWidth, cw: s.clientWidth }; });
  check(!!strip && strip.cards >= 2 && strip.sw > strip.cw + 20, `merchant 未來 24 小時是左右滑動的卡片（${strip ? strip.cards + " 張、內容寬 " + strip.sw + " > " + strip.cw : "沒有預報資料"}）`);
  if (strip) { await p.evaluate(() => { document.querySelector(".wxs").scrollLeft = 9999; }); await p.waitForTimeout(200); }
  check(await noHScroll(p), "merchant 天氣分頁整頁沒有橫向捲動（只有 24 小時那一列能滑）");
  await p.screenshot({ path: path.join(OUT, "merchant-weather-now.png") });
  const warn = ((await p.textContent("#wxWarn").catch(() => "")) || "").trim();
  check(/煙花：離台中(還)?很遠，(暫時)?沒有影響/.test(warn), `merchant 2,000 公里外的颱風：橫幅直接說沒有影響（${warn}）`);
  await p.click("#wxWarn"); await p.waitForTimeout(800);
  check(await p.locator('.wxtabs button.on[data-w="ty"]').count() === 1, "merchant 點颱風橫幅切到「颱風動態」");
  await p.waitForSelector("#tyMap .leaflet-pane", { timeout: 8000 }).catch(() => {});
  check(await p.locator("#tyMap .leaflet-pane").count() > 0, "merchant「颱風動態」顯示路徑地圖");
  await p.screenshot({ path: path.join(OUT, "merchant-weather-typhoon.png") });
  await p.click('.wxtabs button[data-w="now"]'); await p.waitForTimeout(300);
  check(await p.locator("#tyMap .leaflet-pane").count() === 0, "merchant 切回「近期天氣」釋放地圖");
  check(errs.length === 0, `merchant 天氣分頁沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
  await p.close();
  // 2026-12-25 使用者回報「颱風怪怪的」：查帕卡 11/11 就結束了，43 天後還寫「追蹤中」、亮紅點、畫它的路徑
  ({ p, errs } = await open("ended"));
  check(await p.locator('.tab[data-t="weather"].dot').count() === 0, "merchant 颱風早就結束：主分頁不亮紅點");
  await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(300);
  check(await p.locator(".wxtabs .rdot").count() === 0 && (await p.locator("#wxWarn").count()) === 0, "merchant 颱風早就結束：「颱風動態」不亮紅點、近期天氣沒有颱風橫幅");
  let t = await ty(p);
  check(/目前沒有颱風/.test(t) && /上一個是查帕卡，11\/11 下午 2 點之後就沒有新消息/.test(t) && /今天凌晨 0:28 查過氣象署/.test(t) && (await p.locator("#tyMap").count()) === 0 && (await p.locator(".tybtn").count()) === 3,
    "merchant 颱風早就結束：說清楚是哪一個、什麼時候查的，不畫舊路徑，仍有外部連結");
  await p.screenshot({ path: path.join(OUT, "merchant-weather-ended.png") });
  // 切回 App 要重讀（颱風天常整天開著）：10 分鐘內不重抓、超過就更新
  const back = () => p.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await useTyphoon(p, "champi"); await p.clock.setFixedTime(new Date(Date.parse(TY_AT.ended) + 5 * 60e3)); await back(); await p.waitForTimeout(400);
  const early = await p.evaluate(() => WEATHER.name);
  await p.evaluate(() => { WX_AT = 0; }); await p.clock.setFixedTime(new Date(TY_AT.champi)); await back(); await p.waitForTimeout(700);
  check(early === null && (await p.locator('.tab[data-t="weather"].dot').count()) === 1 && /薔琵/.test((await p.textContent("#weatherWrap")) || ""), "merchant 切回 App 會重讀颱風資料（10 分鐘內不重抓），畫面跟著更新");
  check(errs.length === 0, `merchant 沒颱風時天氣分頁沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
  await p.close();
  // 讀不到、或檔案是兩天前的：不能說「沒有颱風」
  for (const name of ["fail", "old"]) {
    ({ p, errs } = await open(name));
    await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(300);
    const bar = ((await p.textContent("#wxWarn").catch(() => "")) || "").trim(); t = await ty(p);
    check(/讀不到最新的颱風資料/.test(bar) && /不能確定/.test(t) && !/目前沒有颱風/.test(t) && (await p.locator('.tab[data-t="weather"].dot').count()) === 0,
      `merchant ${name === "fail" ? "讀不到颱風資料" : "颱風資料是兩天前的"}：說「不能確定」，不說「沒有颱風」`);
    if (name === "fail") { await useTyphoon(p, "champi"); await p.click("#wxRetry"); await p.waitForSelector(".tycard", { timeout: 5000 }).catch(() => {});
      check(await p.locator(".tycard").count() === 1, "merchant 按「再試一次」讀到了就換成颱風說明"); }
    check(errs.length === 0, `merchant ${name} 沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
    await p.close();
  }
  ({ p, errs } = await open("nopath"));
  await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(300); t = await ty(p);
  check(/台中在陸上颱風警報範圍內/.test(t) && !/undefined|NaN|null/.test(t) && (await p.locator("#tyMap").count()) === 0 && errs.length === 0, "merchant 只有警報、還沒有路徑：照樣說得出警報，不畫空地圖");
  await p.close();
  ({ p, errs } = await open("champi", "xl"));
  await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(400);
  const adv = ((await p.textContent(".wadv")) || "").replace(/\s+/g, " ");
  check(/擺攤指數 不佳/.test(adv) && !/適合戶外擺攤/.test(adv), "merchant 在警報範圍內：擺攤指數不佳（不可一邊警報、一邊說適合擺攤）");
  check(await noHScroll(p), "merchant 特大字體：有颱風的近期天氣沒有橫向捲動");
  await ty(p); await p.waitForTimeout(700);
  check(await noHScroll(p), "merchant 特大字體：颱風動態沒有橫向捲動");
  await p.evaluate(() => localStorage.removeItem("jb_fs")); await p.close();
}

async function checkHarvestTyphoon(browser, iphone, url) {
  // 精準務農的田園巡查：警戒卡、田的卡片跟颱風詳情同一個來源
  const open = async (name, county) => {
    const c = await browser.newContext({ ...iphone, serviceWorkers: "block" }); await mockEmpty(c); const p = await c.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(e.message)); await useTyphoon(p, name);
    await p.addInitScript(([cty, plant]) => { localStorage.setItem("vs_region", cty); localStorage.setItem("vs_seenver", "v9");
      localStorage.setItem("vs_fields", JSON.stringify([{ name: "河邊", crop: "小白菜", plant, flood: 5, geo: null }])); }, [county, new Date(Date.parse(TY_AT[name]) - 28 * 864e5).toISOString().slice(0, 10)]);
    await p.goto(url, { waitUntil: "networkidle" }); if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
    await p.click('.tab[data-t="harvest"]'); await p.waitForTimeout(400);
    const r = await p.evaluate(() => ({ al: document.getElementById("hAlert").innerText.replace(/\s+/g, " "), card: document.querySelector("#hCards").innerText.replace(/\s+/g, " "),
      adv: document.getElementById("wAdvice").innerText, count: document.querySelectorAll("#hCards .count").length, click: document.querySelectorAll("#hAlert.clickable").length }));
    await p.screenshot({ path: path.join(OUT, `farmer-harvest-${name}.png`) });
    check(errs.length === 0 && (await noHScroll(p)), `farmer 田園巡查（${name}／${county}）沒有 JS 錯誤、沒有橫向捲動${errs.length ? "：" + errs[0] : ""}`);
    await c.close(); return r;
  };
  const yl = await open("champi", "雲林縣"), hl = await open("champi", "花蓮縣"), ended = await open("ended", "雲林縣"), fail = await open("fail", "雲林縣"), far = await open("infa", "雲林縣"), nop = await open("nopath", "雲林縣");
  check(/雲林在陸上颱風警報範圍內/.test(yl.al) && /今天中午 12 點碰到雲林/.test(yl.al) && yl.click === 1, `farmer 警戒卡用你的縣市算（${yl.al}）`);
  check(!/適合農事/.test(yl.adv) && /不要噴藥/.test(yl.adv), "farmer 在警報範圍內：不可以說適合噴藥");
  check(/雲林在陸上颱風警報範圍內/.test(nop.al) && /推估侵襲機率 65%/.test(nop.card), `farmer 只有警報、還沒有路徑：不可以寫侵襲機率 0%（${nop.card.slice(0, 60)}）`);
  check(/花蓮已經在暴風圈裡/.test(hl.al) && /先不要下田/.test(hl.card) && /先不要下田/.test(hl.adv) && !/搶收/.test(hl.card + hl.adv) && hl.count === 0, "farmer 已經在暴風圈裡：不催搶收、沒有倒數");
  check(/目前沒有颱風靠近/.test(ended.al) && !/查帕卡/.test(ended.al) && /沒有颱風靠近，照常管理/.test(ended.card), "farmer 颱風早就結束：不警戒");
  check(/目前沒有颱風靠近/.test(far.al) && /沒有颱風靠近/.test(far.card), "farmer 2,000 公里外的颱風不掛警戒卡");
  check(/讀不到最新的颱風資料/.test(fail.al) && !/目前(沒有|無)颱風/.test(fail.al + fail.card), "farmer 讀不到颱風資料：說不能確定，不說沒有颱風");
}

async function checkMerchantR4(ctx, browser, iphone, url) {
  // 2026-10-31 使用者要求：水果排在蔬菜前（看板、比價、設定）、比價可打字找、天氣頁換地區、設定拿掉天氣
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(url, { waitUntil: "networkidle" });
  if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
  const first = (sel) => p.evaluate((s) => { const b = document.querySelector(s); return b ? b.textContent.trim() : ""; }, sel);
  await p.click('.tab[data-t="pick"]'); await p.waitForTimeout(300);
  const b0 = await first("#catbar button");
  check(b0.includes("水果") && (await first("#catbar button.on")).includes("水果"), `merchant「全部」第一顆是水果、預設選它（${b0}）`);
  await p.evaluate(() => openCompare(null)); await p.waitForTimeout(500);
  check((await first("#cmpCat button")).includes("水果"), "merchant 比價第一顆是水果");
  // 打字搜尋：俗名「芭樂」→ 番石榴
  const hasGuava = await p.evaluate(() => Object.keys(cropMap()).includes("番石榴"));
  await p.fill("#cmpSearch", "芭樂"); await p.waitForTimeout(300);
  const sug = await p.evaluate(() => [...document.querySelectorAll("#cmpSug button")].map((b) => b.dataset.c));
  if (hasGuava) {
    check(sug[0] === "番石榴", `merchant 比價打「芭樂」第一個建議是番石榴（${sug.join(",")}）`);
    await p.click("#cmpSug button"); await p.waitForTimeout(500);
    check((await p.inputValue("#cmpCrop")) === "番石榴" && (await p.locator(".cmprow").count()) > 0, "merchant 點建議後比價換成番石榴、有排名");
    check((await p.inputValue("#cmpSearch")) === "" && !(await p.locator("#cmpSug").isVisible()), "merchant 選好後搜尋框清空、建議收起");
  } else check(false, "merchant 測試資料沒有番石榴，無法驗打字搜尋");
  await p.fill("#cmpSearch", "高麗菜"); await p.press("#cmpSearch", "Enter"); await p.waitForTimeout(500);
  check((await p.inputValue("#cmpCrop")) === "甘藍" && (await first("#cmpCat button.on")).includes("蔬菜"), "merchant 打「高麗菜」按 Enter → 甘藍、類別自動切到蔬菜");
  await p.fill("#cmpSearch", "不存在的菜"); await p.waitForTimeout(300);
  check(((await p.textContent("#cmpSug")) || "").includes("找不到"), "merchant 找不到時有說");
  await p.fill("#cmpSearch", "");
  check(await noHScroll(p), "merchant 比價加了搜尋框沒有橫向捲動");
  await p.screenshot({ path: path.join(OUT, "merchant-compare-search.png") });
  // 設定：沒有天氣地區；品項改到「全部」挑，設定裡不再有勾選表
  await p.evaluate(() => goHome()); await p.click("#gear"); await p.waitForTimeout(400);
  const st = (await p.textContent("#modal")) || "";
  check(!/天氣預報地區/.test(st) && (await p.locator("#regionSelect").count()) === 0, "merchant 設定裡沒有天氣地區了");
  check(/比各市場的批發價/.test(st), "merchant 設定裡找得到「比各市場的批發價」");
  await p.keyboard.press("Escape"); await p.goto(url, { waitUntil: "networkidle" });
  // 天氣頁：✏️ 修改
  await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(400);
  check((await p.locator("#wxLoc").count()) === 1 && (await p.locator("#wxEdit").count()) === 1, "merchant 天氣標題旁有「📍 定位」「✏️ 修改」");
  check(!(await p.locator("#wxRegion").isVisible()), "merchant 地區選單平常收起");
  await p.click("#wxEdit"); await p.waitForTimeout(200);
  const opts = await p.evaluate(() => [...document.querySelectorAll("#wxRegion option")].map((o) => o.value));
  const pick = opts.find((c) => c.includes("花蓮")) || opts[opts.length - 1];
  await p.selectOption("#wxRegion", pick); await p.waitForTimeout(300);
  check(((await p.textContent(".wx-h")) || "").includes(pick) && (await p.evaluate(() => localStorage.getItem("jb_region"))) === pick, `merchant 手動改地區 → 標題變 ${pick}、有記住`);
  check(!(await p.locator("#wxRegion").isVisible()), "merchant 選完選單自動收起");
  const hb = await p.evaluate(() => { const h = document.querySelector(".wx-hrow").getBoundingClientRect(), b = document.querySelector(".wx-hbtns").getBoundingClientRect();
    return b.right <= window.innerWidth + 1 && b.top < h.top + 40; });
  check(hb && await noHScroll(p), "merchant 兩顆按鈕在標題右邊、沒有超出畫面");
  // 標題和兩顆按鈕同一列（2026-11-01 使用者要求）：字級中、大都要同一列
  for (const fs of ["m", "l"]) {
    await p.evaluate((f) => { localStorage.setItem("jb_fs", f); applyFont(); renderWeather(); }, fs); await p.waitForTimeout(200);
    const row = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect();
      const h = r(".wx-h"), a = r("#wxLoc"), b = r("#wxEdit"); const c = (x) => x.top + x.height / 2;
      return { same: Math.abs(c(h) - c(a)) < 8 && Math.abs(c(a) - c(b)) < 2, right: b.right <= innerWidth + 1, title: document.querySelector(".wx-h").textContent.trim() }; });
    check(row.same && row.right, `merchant 字級${fs === "m" ? "中" : "大"}：「${row.title}」和定位、修改在同一列`);
  }
  await p.evaluate(() => { localStorage.removeItem("jb_fs"); applyFont(); renderWeather(); });
  await p.screenshot({ path: path.join(OUT, "merchant-weather-head.png") });
  check(errs.length === 0, `merchant 本輪新功能沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
  await p.close();
  // 📍 現在位置：同一個 iPhone 環境，給台中座標；沒權限時要說怎麼開
  for (const [perm, want] of [[true, "高雄市"], [false, "定位服務"]]) {
    const c2 = await browser.newContext({ ...iphone, serviceWorkers: "block", geolocation: { latitude: 22.63, longitude: 120.30 }, permissions: perm ? ["geolocation"] : [] });
    await mockEmpty(c2);
    const q = await c2.newPage();
    await q.goto(url, { waitUntil: "networkidle" });
    if (await q.locator("#clModal.on").count()) await q.click("#closeCl");
    await q.click('.tab[data-t="weather"]'); await q.waitForTimeout(300);
    await q.click("#wxLoc"); await q.waitForTimeout(1500);
    const t = (perm ? await q.textContent(".wx-h") : await q.textContent("#wxMsg")) || "";
    check(t.includes(want), `merchant 現在位置（${perm ? "有權限→高雄（預設是台中，要真的換過去）" : "沒權限→教怎麼開"}）：${t.trim().slice(0, 30)}`);
    await c2.close();
  }
}

async function pinchMap(p) {
  // 兩指在地圖中央往外撐開（CDP 真的送觸控事件，跟 iPhone 手勢一樣走瀏覽器的觸控流程）
  await p.evaluate(() => document.querySelector("#tyMap").scrollIntoView({ block: "center" })); await p.waitForTimeout(150);
  const box = await p.locator("#tyMap").boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const cdp = await p.context().newCDPSession(p);
  const pts = (d) => [{ x: cx - d, y: cy, id: 0 }, { x: cx + d, y: cy, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(20) });
  let mid = "";
  for (let d = 30; d <= 140; d += 10) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(d) }); await p.waitForTimeout(16);
    // 手勢進行中看整頁有沒有被放大：Leaflet 量手指距離會除以頁面縮放比例，整頁一起放大＝地圖量不到手指張開（iPhone 上就是放不大）
    if (d === 100) mid = await p.evaluate(() => { const w = document.querySelector(".wrap"); return w ? w.style.transform : ""; });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await p.waitForTimeout(700);
  return mid;
}

async function checkMapPinch(ctx, url, name) {
  // 2026-11-01 使用者回報：颱風路徑地圖兩指不能放大（精準進貨整頁回彈縮放把手勢吃掉）
  const p = await ctx.newPage();
  await useTyphoon(p, "infa");
  await p.goto(url, { waitUntil: "networkidle" });
  if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
  if (name === "merchant") await p.evaluate(() => goTyphoon());
  else await p.evaluate(() => openTyphoon());
  await p.waitForSelector("#tyMap .leaflet-pane", { timeout: 8000 }).catch(() => {});
  const z0 = await p.evaluate(() => TyMap.current() && TyMap.current().getZoom());
  const tf = await pinchMap(p);
  const z1 = await p.evaluate(() => TyMap.current() && TyMap.current().getZoom());
  check(z0 != null && z1 > z0, `${name} 颱風地圖兩指撐開會放大地圖（zoom ${z0} → ${z1}）`);
  check(!tf || tf === "scale(1)", `${name} 在地圖上兩指時整頁不跟著放大（手勢中 ${tf || "無"}）`);
  await p.close();
}

/* ── 精準進貨 2026-12-24 改版：我的貨／全部／價格頁／看走勢 ── */
async function openMerchant(ctx, url, init) {
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  if (init) await init(p);
  await p.goto(url, { waitUntil: "networkidle" });
  if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
  return { p, errs };
}
const noErr = (errs, what) => check(errs.length === 0, `merchant ${what}沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);

async function checkMyGoods(page, json) {
  const rows = await page.evaluate(() => [...document.querySelectorAll("#board .row")].map((r) => ({ c: r.dataset.c, nm: r.querySelector(".r-nm").textContent, t: r.textContent, h: r.offsetHeight })));
  check(rows.length >= 5, `merchant 我的貨有列表（${rows.length} 樣）`);
  const all = rows.map((r) => r.t).join("|");
  check(!/偏貴|偏便宜|適合|綜合/.test(all), "merchant 我的貨不下貴賤判斷、沒有「綜合」均價");
  check(rows.every((r) => r.h >= 56), "merchant 每一列都夠大好點（≥56px）");
  const cats = await page.evaluate(() => [...document.querySelectorAll("#board .row")].map((r) => cropCat(r.dataset.c)));
  check(cats.lastIndexOf("水果") < cats.indexOf("蔬菜") || !cats.includes("蔬菜") || !cats.includes("水果"), "merchant 我的貨水果排在蔬菜前");
  const nm = await page.evaluate(() => ["番石榴", "甘藍", "甜橙", "南瓜"].map(bigName).join(","));
  check(/^芭樂,高麗菜,柳丁,南瓜$/.test(nm), `merchant 大字用平常講的名字（${nm}）`);
  const mv = await page.evaluate(() => (availableCrops().includes("香蕉") ? mainVar("香蕉") : "香蕉"));
  check(mv === "香蕉", `merchant 香蕉的主要品種是「香蕉」，不是量很少的芭蕉（${mv}）`);
  const day = await page.evaluate(() => ({ t: document.querySelector(".dayline").textContent, d: dayCh(marketDay()) }));
  check(day.t.includes(day.d) && /每公斤/.test(day.t), `merchant 最上面寫哪一天的價（${day.t.slice(0, 24)}）`);
  check(await noHScroll(page), "merchant 我的貨沒有橫向捲動");
  await page.screenshot({ path: path.join(OUT, "merchant-market.png") });
  // 品種歷史（大檔）看走勢才下載
  const vj = () => json.filter(([, q]) => q.endsWith("_v.json")).length;
  const c = await page.evaluate(() => watchCrops().find((x) => mainVar(x)));
  await page.locator(`#board .row[data-c="${c}"]`).click(); await page.waitForTimeout(400);
  if (SPLIT) check(vj() === 0, "merchant 看價格頁不下載品種歷史（_v.json）");
  await page.click("#goTrend"); await page.waitForTimeout(1200);
  if (SPLIT) check(vj() >= 1, `merchant 看走勢才下載品種歷史（${vj()} 個）`);
  check((await page.locator("#qchart svg").count()) === 1 && (await page.textContent("#qcap")).includes("去年同期"), "merchant 走勢圖有去年同期虛線");
  check(!/偏貴|偏便宜|適合/.test(await page.evaluate(() => document.querySelector(".quote").textContent)), "merchant 走勢頁不下貴賤判斷");
  await page.evaluate(() => { document.querySelector("details.offer").open = true; });
  await page.fill("#ofPrice", "10"); await page.waitForTimeout(200);
  check(/元\/公斤/.test(await page.textContent("#ofRes")), "merchant 檢查別人開的價：有結論");
  // 品種下拉
  const vo = await page.evaluate(() => [...document.querySelectorAll("#dtlVar option")].map((o) => o.value));
  if (vo.length > 1) {
    await page.selectOption("#dtlVar", vo[1]); await page.waitForTimeout(500);
    check((await page.evaluate(() => CURVAR)) === vo[1] && (await page.inputValue("#dtlVar")) === vo[1], `merchant 走勢頁用下拉換品種（${vo[1]}）`);
  }
  await page.evaluate(() => { const w = wholesaleOf(DETAIL) || DETAIL;
    RETAIL = { items: { [w]: [{ item: w, latest: ["2025-12", 60], mult: 3, lo: 2.5, hi: 3.5, n: 12 }] } }; renderTrend(DETAIL, CURVAR); });
  const rt = (await page.textContent("#mktDetail .retail").catch(() => "")) || "";
  check(/零售/.test(rt) && rt.includes("倍") && rt.includes("較舊"), "merchant 走勢頁有零售參考（含資料月份較舊提示）");
  check(await noHScroll(page), "merchant 走勢頁沒有橫向捲動");
  await page.screenshot({ path: path.join(OUT, "merchant-trend.png"), fullPage: true });
}

async function checkPick(ctx, url) {
  // 使用者 2026-12-24：「目前選擇水果品種種類還是不是很方便」→ 大圖格點一下加入、再點拿掉
  const { p, errs } = await openMerchant(ctx, url, (q) => q.addInitScript(() => { if (!sessionStorage.t) { for (const k of Object.keys(localStorage)) if (k.startsWith("jb_watch")) localStorage.removeItem(k); sessionStorage.t = 1; } }));
  await p.click("#goPick"); await p.waitForTimeout(300);
  check(await p.locator("#pickDone").isVisible() && !(await p.locator(".tabs").isVisible()), "merchant 挑貨頁底部換成「打字找／選好了」");
  const n0 = await p.evaluate(() => watchCrops().length);
  const c = await p.evaluate(() => document.querySelector("#pickGrid .tile:not(.on)").dataset.c);
  const tile = p.locator(`.tile[data-c="${c}"]`);
  await tile.click();
  check((await tile.getAttribute("aria-pressed")) === "true" && (await p.textContent("#pickDone")).includes(`${n0 + 1} 樣`), `merchant 點一下加入「${c}」、按鈕數字 +1`);
  await tile.click();
  check((await tile.getAttribute("aria-pressed")) === "false" && (await p.textContent("#pickDone")).includes(`${n0} 樣`), "merchant 再點一下拿掉");
  await tile.click();
  const qty = await p.evaluate(() => [...document.querySelectorAll("#pickGrid > .tiles .tile")].slice(0, 12).map((t) => cropQty(t.dataset.c)));
  check(qty.every((q, i) => !i || q <= qty[i - 1]), "merchant 常賣的（到貨量大）排前面");
  await p.screenshot({ path: path.join(OUT, "merchant-pick.png") });
  await p.click("#pickFind"); await p.fill("#cropSearch", "芭樂"); await p.waitForTimeout(200);
  check((await p.evaluate(() => (document.querySelector("#pickGrid .tile") || { dataset: {} }).dataset.c)) === "番石榴", "merchant 打字找「芭樂」→ 番石榴");
  await p.fill("#cropSearch", "高麗菜"); await p.waitForTimeout(200);
  check((await p.evaluate(() => (document.querySelector("#pickGrid .tile") || { dataset: {} }).dataset.c)) === "甘藍", "merchant 正在看水果也找得到蔬菜（高麗菜 → 甘藍）");
  await p.fill("#cropSearch", "沒有這種菜"); await p.waitForTimeout(200);
  check((await p.textContent("#pickGrid")).includes("找不到"), "merchant 找不到時有說");
  check(await noHScroll(p), "merchant 挑貨頁沒有橫向捲動");
  await p.click("#pickDone"); await p.waitForTimeout(300);
  check((await p.locator(`#board .row[data-c="${c}"]`).count()) === 1 && (await p.evaluate(() => SEARCH)) === "", `merchant 選好了 → 我的貨多了「${c}」、搜尋清空`);
  await p.reload({ waitUntil: "networkidle" });
  check((await p.locator(`#board .row[data-c="${c}"]`).count()) === 1, "merchant 重開 App 還在");
  // 換到還沒選過的市場：我的貨跟著帶過去；目前市場沒資料的品項不會被默默刪掉
  const other = await p.evaluate(() => marketNames().find((m) => m !== MARKET && INDEX.latest[m] && Object.keys(INDEX.latest[m]).length > 60));
  const mk0 = await p.evaluate(() => MARKET), before = await p.evaluate(() => S.watch(MARKET));
  await p.selectOption("#mktSelBoard", other); await p.waitForTimeout(1200);
  check((await p.evaluate((m) => MARKET === m && S.market === m, other)) && JSON.stringify(await p.evaluate(() => S.watch(MARKET))) === JSON.stringify(before), `merchant 換到${other}市場，我的貨跟著帶過去`);
  await p.selectOption("#mktSelBoard", mk0); await p.waitForTimeout(800);
  await p.evaluate(() => S.setWatch(MARKET, [])); await p.reload({ waitUntil: "networkidle" });
  check((await p.textContent("#board")).includes("還沒有選東西") && await p.locator("#goPick").isVisible(), "merchant 全部拿掉時告訴你按哪裡加");
  await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("jb_watch") || k === "jb_market") localStorage.removeItem(k); });
  noErr(errs, "挑貨"); await p.close();
}

async function checkPriceCalc(ctx, url) {
  const { p, errs } = await openMerchant(ctx, url);
  await p.evaluate(() => localStorage.removeItem("jb_calc"));
  const c = await p.evaluate(() => watchCrops().find((x) => cropCat(x) === "水果" && varList(x).length >= 4) || watchCrops()[0]);
  await p.evaluate((x) => openDetail(x), c); await p.waitForTimeout(300);
  // 把批發價固定成 100，算出來的數字才能手算核對
  const fix = (w) => p.evaluate((v) => { if (!window.__pv) window.__pv = priceView; priceView = (...a) => { const r = window.__pv(...a); return r && { ...r, avg: v }; }; renderPrice(DETAIL, CURVAR); }, w);
  const vals = () => p.evaluate(() => [...document.querySelectorAll("#calc .c-v")].map((e) => e.textContent));
  await fix(100);
  let v = await vals();
  check(JSON.stringify(v) === JSON.stringify(["91.0 元", "106.0 元", "91～106 元", "138 元"]), `merchant 自動計算：批發 100 → 農民實拿 91、成本 106、直接買 91～106、賣 138（${v.join("、")}）`);
  check((await p.textContent("#calc")).includes("果農送市場"), "merchant 水果寫「果農」");
  await fix(2); v = await vals();
  check(v[0] === "不夠運費" && v[2] === "2 元以下", `merchant 很便宜的貨：扣完運費倒貼 → 寫「不夠運費」，不顯示負數（${v.join("、")}）`);
  await fix(100);
  await p.click("#feeOpen");
  await p.click('.step button[data-k="fee"][data-d="-1"]'); await p.click('.step button[data-k="fee"][data-d="-1"]');
  await p.click('.step button[data-k="f"][data-d="1"]'); await p.click('.step button[data-k="mk"][data-d="1"]');
  v = await vals();
  check(JSON.stringify(v) === JSON.stringify(["91.5 元", "105.0 元", "92～105 元", "147 元"]), `merchant 改費用（5%、3.5 元、4 成）馬上重算（${v.join("、")}）`);
  await p.click("#feeDone");
  check(JSON.stringify(await p.evaluate(() => JSON.parse(localStorage.getItem("jb_calc")))) === '{"fee":5,"mk":4,"f":3.5,"v":2}', "merchant 費用改一次就記住（jb_calc）");
  await p.click("#unitBtn"); await p.waitForTimeout(200); v = await vals();
  check(v[0] === "54.9 元" && v[1] === "63.0 元" && (await p.textContent("#unitBtn")).trim() === "每台斤", `merchant 換每台斤：全部跟著 ×0.6（${v.join("、")}）`);
  await p.click("#unitBtn");
  await p.evaluate(() => { localStorage.setItem("jb_calc", "{壞掉"); renderPrice(DETAIL, CURVAR); });
  check((await vals())[0] === "91.0 元", "merchant 費用設定壞掉 → 用預設值，不當機");
  await p.evaluate(() => { localStorage.setItem("jb_calc", '{"fee":-5,"mk":999}'); renderPrice(DETAIL, CURVAR); });
  check((await vals())[0] === "91.0 元", "merchant 費用超出合理範圍 → 用預設值");
  await p.evaluate(() => { localStorage.removeItem("jb_calc"); priceView = window.__pv; renderPrice(DETAIL, CURVAR); });
  // 品種大按鈕
  const vs = await p.evaluate(() => [...document.querySelectorAll(".vars button[data-v]")].map((b) => b.dataset.v));
  if (vs.length > 1) {
    check((await p.evaluate(() => CURVAR)) === vs[0], `merchant 品種第一個是主要品種（${vs.join("、")}）`);
    const h0 = await p.textContent("#wPrice");
    await p.locator(".vars button[data-v]").nth(1).click(); await p.waitForTimeout(200);
    const want = await p.evaluate((x) => pxU(priceView(DETAIL, x).avg).toFixed(1), vs[1]);
    check((await p.textContent("#wPrice")) === want, `merchant 點品種按鈕 → 價格換成「${vs[1]}」（${h0} → ${want}）`);
  }
  // iPhone 一個畫面看完（iPhone 13 的 Safari 可視高度約 664）
  const b = await p.evaluate(() => { scrollTo(0, 0); return Math.round(document.getElementById("goTrend").getBoundingClientRect().bottom); });
  check(b <= 664, `merchant 價格頁一個畫面看得完（底 ${b} ≤ 664）`);
  check(await noHScroll(p), "merchant 價格頁沒有橫向捲動");
  await p.screenshot({ path: path.join(OUT, "merchant-price.png") });
  const veg = await p.evaluate(() => { const x = availableCrops().find((y) => cropCat(y) === "蔬菜" && priceView(y, mainVar(y) || undefined)); openDetail(x); return document.getElementById("calc").textContent; });
  check(veg.includes("菜農送市場") && veg.includes("運費紙箱 2 元"), "merchant 蔬菜寫「菜農」、運費用蔬菜的");
  // 所有品項的價格頁都打得開、名字不撐破
  const bad = await p.evaluate(() => { const out = []; for (const x of availableCrops()) { openDetail(x);
    const h = document.getElementById("pgTitle"); if (/NaN|undefined|null/.test(document.getElementById("mktDetail").textContent) || document.documentElement.scrollWidth > innerWidth + 1 || h.scrollWidth > h.clientWidth + 1) out.push(x); } return out; });
  check(bad.length === 0, `merchant 每一樣的價格頁都正常、標題放得下${bad.length ? "（有問題：" + bad.slice(0, 8).join("、") + "）" : ""}`);
  // 換成較寬的字型再量一次：iPhone、CI 的字型跟本機不同，只用本機字型量會漏掉三位數價格折行（2026-12-24 CI 抓到，底 695）
  for (const font of ["", "body *{letter-spacing:.05em}"]) {
    if (font) await p.addStyleTag({ content: font });
    const over = await p.evaluate(() => { const out = []; for (const x of availableCrops()) for (const v of [null, ...varList(x).slice(0, 6)]) { openDetail(x, v);
      const g = document.getElementById("goTrend"); if (g && g.getBoundingClientRect().bottom + scrollY > 664) out.push(x + "/" + CURVAR); } return out; });
    check(over.length === 0, `merchant ${font ? "較寬的字型：" : ""}每一樣、每個品種的價格頁都一個畫面看得完${over.length ? "（超出：" + over.slice(0, 5).join("、") + "）" : ""}`);
  }
  noErr(errs, "價格頁"); await p.close();
}

async function checkStaleAndDemo(ctx, url) {
  // 2026-12 農業部主機斷線：App 看起來一切正常，其實是好幾天前的價 → 舊了要寫清楚；連不上時要說是示範數字
  const { p, errs } = await openMerchant(ctx, url);
  const at = (n) => p.evaluate((k) => { const d = new Date(marketDay() + "T12:00:00+08:00"); d.setDate(d.getDate() + k); const iso = d.toISOString().slice(0, 10);
    todayISO = () => iso; renderBoard(); const e = document.querySelector(".dayline"); return { t: e.textContent, old: e.classList.contains("old") }; }, n);
  const a = await at(0), b = await at(1), c = await at(5);
  check(a.t.includes("今天") && !a.old && b.t.includes("昨天") && !b.old, "merchant 今天、昨天的價不警告");
  check(c.old && c.t.includes("已經 5 天沒有新價格"), `merchant 5 天沒新價格 → 黃底提醒（${c.t.slice(0, 40)}）`);
  const wk = await p.evaluate(() => document.querySelectorAll("#board .wk.up, #board .wk.dn, #board .wk.mid").length);
  check(wk > 0 && !(await p.textContent("#board")).includes("最近沒成交"), "merchant 全市場停更時，不會把每樣都說成沒成交");
  await p.evaluate(() => { const e = INDEX.markets.find((m) => m.name === MARKET); e.closed = [...(e.closed || []), todayISO()]; renderBoard(); });
  check((await p.locator(".closedbar").count()) === 1, "merchant 休市日顯示「今天休市」");
  noErr(errs, "資料日期"); await p.close();
  const d = await openMerchant(ctx, url, (q) => q.route("**/prices_index.json", (r) => r.abort()));
  check((await d.p.locator("#demoBar").count()) === 1 && (await d.p.locator("#board .row").count()) > 0, "merchant 連不上資料 → 寫明是示範數字、不白畫面");
  noErr(d.errs, "示範資料"); await d.p.close();
}

async function checkCompare(ctx, url) {
  const { p: page, errs } = await openMerchant(ctx, url);
  await page.evaluate(() => { openDetail(watchCrops()[0]); openTrend(); });
  await page.click("#goCmp"); await page.waitForTimeout(500);
  check((await page.inputValue("#cmpCrop")) === (await page.evaluate(() => watchCrops()[0])), "merchant 從走勢進比價，直接比剛剛看的那一樣");
  const cmp = await page.evaluate(() => [...document.querySelectorAll(".cmprow")].map((el) => ({
    cheap: el.classList.contains("cheap"), old: el.classList.contains("old"), date: ((el.querySelector("small") || {}).textContent || "").slice(0, 10) })));   // 小字＝日期＋價差說明，只取日期
  const newest = cmp.reduce((a, r) => (r.date > a ? r.date : a), "");
  const cheap = cmp.find((r) => r.cheap);
  check(cmp.length > 0 && !!cheap, `merchant 比價有排名且有「最便宜」（${cmp.length} 個市場）`);
  check(!cheap || (Date.parse(newest) - Date.parse(cheap.date)) / 864e5 <= 4, `merchant「最便宜」不是舊價（${cheap && cheap.date} vs 最新 ${newest}）`);
  check(cmp.filter((r) => r.old).every((r) => (Date.parse(newest) - Date.parse(r.date)) / 864e5 > 4), "merchant 標「舊價」的都超過 4 天沒成交");
    await page.waitForTimeout(400);
  const sm = await page.evaluate(() => [...document.querySelectorAll(".cmprow small")].map((s) => s.textContent).join("|"));
  check(sm.includes("比各市場平均") && (sm.includes("你的市場") || sm.includes("比")), `merchant 比價列有「比你的市場」「比各市場平均」`);
  await page.fill("#cmpFreight", "5");
  await page.waitForTimeout(500);
  const sm2 = await page.evaluate(() => [...document.querySelectorAll(".cmprow small")].map((s) => s.textContent).join("|"));
  check(sm2.includes("含運") && (await page.evaluate(() => localStorage.getItem("jb_freight"))) === "5", "merchant 填運費後顯示含運價、並記住設定");
  check(await noHScroll(page), "merchant 比價頁加資訊後沒有橫向捲動");
  await page.screenshot({ path: path.join(OUT, "merchant-compare-new.png") });
  await page.fill("#cmpFreight", "");
  // 回測發現「全部綜合」會把不同品種混著比 → 預設比主要品種；選全部綜合要有提醒；價差 2 倍以上要標示
  const pick = await page.evaluate(() => { const sel = document.getElementById("cmpCrop");
    const c = [...sel.options].map((o) => o.value).find((v) => cmpVarieties(v).length > 1); if (!c) return null;
    sel.value = c; sel.dispatchEvent(new Event("change")); return { c, v: document.getElementById("cmpVar").value }; });
  if (pick) {
    check(pick.v !== "", `merchant 比價預設比主要品種（${pick.c}·${pick.v}），不是全部綜合`);
    await page.selectOption("#cmpVar", "");
    await page.waitForTimeout(300);
    check(await page.locator(".cmpmix").count() === 1, "merchant 選「全部綜合」時提醒各市場品種不同");
  }
  const odd = await page.evaluate(() => { const w = cropMap()[document.getElementById("cmpCrop").value];
    const row = document.querySelector(".cmprow:not(.old)"); if (!row || document.querySelectorAll(".cmprow:not(.old)").length < 3) return false;   // 要挑近期有價的市場：舊價不參加比較
      const o = INDEX.latest[row.dataset.mk]; o[w] = { ...o[w], avg: o[w].avg * 10 }; renderCompare(); return true; });
  if (odd) check(await page.locator(".cmpodd").count() >= 1, "merchant 價差 2 倍以上的市場標「可能等級／包裝不同」");
  check(await page.locator("details.cmpbt").count() === 1, "merchant 比價頁附回測說明（跨市場進貨真的比較省嗎）");
  check(await noHScroll(page), "merchant 比價頁加警示後沒有橫向捲動");
  noErr(errs, "比價"); await page.close();
}

async function merchantXL(p) {
  const inside = async (sel) => { const r = await p.locator(sel).boundingBox(); return !!r && r.x >= 0 && r.x + r.width <= 390.5; };
  check(await inside("#gear") && await inside("#mktSelBoard"), "merchant 特大字體：市場按鈕、設定都在畫面內");
  const steps = [["我的貨", "goHome()"], ["全部", 'switchTab("pick")'], ["價格頁", "goHome();openDetail(watchCrops().find((x)=>mainVar(x)))"], ["改費用", 'document.getElementById("feeOpen").click()'],
    ["走勢", "FEE_OPEN=false;openTrend()"], ["比各市場", "openCompare(DETAIL)"], ["天氣", 'switchTab("weather")'], ["設定", "goHome();openSettings()"]];
  for (const [n, js] of steps) { await p.evaluate(js); await p.waitForTimeout(400);
    check(await noHScroll(p), `merchant 特大字體：${n}沒有橫向捲動`);
    await p.screenshot({ path: path.join(OUT, `merchant-xl-${n}.png`) }); }
}

async function checkNavBack(ctx, url) {
  // 使用者要求：左上角 ‹ 上一頁；返回後回到上次的地方。順序：我的貨 → 價格頁 → 走勢 → 比價 → 別的市場的價格頁，一步步退
  const { p, errs } = await openMerchant(ctx, url);
  const y = () => p.evaluate(() => Math.round(scrollY));
  const st = () => p.evaluate(() => ({ page: document.documentElement.dataset.page, mk: MARKET, crop: DETAIL }));
  const back = async () => { await p.click("#navBack"); await p.waitForTimeout(400); };
  check(!(await p.locator("#navBack").isVisible()), "merchant 首頁沒有上一頁可回 → 不顯示 ‹");
  const last = p.locator("#board .row").last(); await last.evaluate((e) => e.scrollIntoView({ block: "center" })); await p.waitForTimeout(200);
  const y0 = await y(), crop = await last.getAttribute("data-c");
  await last.click(); await p.waitForTimeout(400);
  check((await st()).page === "price" && (await y()) === 0 && await p.locator("#navBack").isVisible(), "merchant 點一樣 → 價格頁（從最上面開始）、出現 ‹");
  await p.click("#goTrend"); await p.waitForTimeout(600);
  await p.locator("#goCmp").evaluate((e) => e.scrollIntoView({ block: "center" })); await p.waitForTimeout(200);
  const yT = await y();
  await p.click("#goCmp"); await p.waitForTimeout(500);
  const mk0 = (await st()).mk;
  const i = await p.evaluate((m) => [...document.querySelectorAll(".cmprow")].findIndex((r) => r.dataset.mk !== m), mk0);
  await p.locator(".cmprow").nth(Math.max(0, i)).click(); await p.waitForTimeout(1200);
  const s1 = await st();
  check(s1.page === "price" && s1.crop === crop && s1.mk !== mk0, `merchant 比價點${s1.mk}市場 → 看${s1.mk}的價格頁`);
  check((await p.evaluate(() => S.market)) === mk0, "merchant 只是看一下，沒有換掉我的市場");
  await back(); check((await st()).page === "compare", "merchant ‹ 直接回比價");
  await back(); const s2 = await st();
  check(s2.page === "trend" && s2.mk === mk0 && Math.abs((await y()) - yT) <= 4, `merchant ‹ 回走勢原位置、市場換回${mk0}（${yT} → ${await y()}）`);
  await back(); check((await st()).page === "price", "merchant ‹ 回價格頁");
  await back(); check((await st()).page === "home" && Math.abs((await y()) - y0) <= 4 && y0 > 50, `merchant ‹ 回我的貨原位置（${y0} → ${await y()}）`);
  check(!(await p.locator("#navBack").isVisible()), "merchant 退到底後 ‹ 自動藏起來");
  // 點「我的貨」一律回首頁；設定開著時上一頁先關設定
  await p.click('.tab[data-t="weather"]'); await p.waitForTimeout(300); await p.click('.tab[data-t="market"]'); await p.waitForTimeout(300);
  check((await st()).page === "home" && (await p.evaluate(() => NAV.length)) === 0, "merchant 點「我的貨」回首頁、上一頁紀錄歸零");
  await p.click("#gear"); await p.waitForTimeout(300); await p.evaluate(() => goBack()); await p.waitForTimeout(200);
  check(!(await p.locator("#modal.on").count()), "merchant 設定開著時，上一頁先關設定");
  noErr(errs, "上一頁"); await p.close();
}

async function checkYearStatsAndMonths(ctx, url, name) {
  // 2026-11-02：詳細頁「一年百分位／到貨量比」、12 個月圖加到貨量；都只寫數字（看板不下貴賤判斷）
  const pre = name === "merchant" ? "jb_" : "vs_";
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(url, { waitUntil: "networkidle" });
  if (await p.locator("#clModal.on").count()) await p.click("#closeCl");
  // 資料天天變：不寫死品項，挑一個近 14 天有成交、近一年資料夠的
  const c = await p.evaluate(() => availableCrops().find((x) => { const pv = priceView(x); if (typeof openTrend === "function" && mainVar(x)) return false; return pv && pv.stale <= 14 && Core.yearStats(seriesFor(x)); }));
  if (!c) { check(false, `${name} 找不到有一年資料的品項，無法驗一年百分位`); await p.close(); return; }
  await p.evaluate((x) => { openDetail(x, null); if (typeof openTrend === "function") openTrend(); }, c); await p.waitForTimeout(500);
  const ys = await p.evaluate(() => { const d = document.querySelector("#mktDetail .ystat"); return d ? d.textContent : ""; });
  const want = await p.evaluate((x) => { const y = Core.yearStats(seriesFor(x)); return { p: Math.round(y.pct * 100), s: y.sup == null ? null : y.sup.toFixed(2) }; }, c);
  check(ys.includes(`一年百分位 ${want.p}%`) && (want.s === null || ys.includes(`到貨量比 ${want.s}`)), `${name} 詳細頁有一年百分位、到貨量比（${c}：${ys.slice(0, 28)}）`);
  check(!/偏貴|偏便宜|適合|划算/.test(ys), `${name} 一年百分位只寫數字、不下貴賤判斷`);
  const mh = await p.evaluate(() => ({ t: (document.querySelector("#mktDetail .mh-t") || {}).textContent || "",
    n: document.querySelectorAll("#mktDetail .mh").length, q: document.querySelectorAll("#mktDetail .mh .mq").length }));
  check(mh.n === 12 && mh.q === 12 && mh.t.includes("到貨量") && !/適合|便宜月|高價月/.test(mh.t), `${name} 12 個月圖同時有價格與到貨量、標題不下判斷（${mh.t}）`);
  // 模擬淡季：拿掉 6～8 月的成交 → 那 3 格要變灰（幾乎沒貨）
  await p.evaluate((x) => { const s = seriesFor(x); for (const d of Object.keys(s)) if (["06", "07", "08"].includes(d.slice(5, 7))) delete s[d]; (typeof renderTrend === "function" ? renderTrend : renderDetail)(x, null); }, c);
  const none = await p.evaluate(() => [...document.querySelectorAll("#mktDetail .mh.none b")].map((b) => b.textContent));
  check(["6月", "7月", "8月"].every((m) => none.includes(m)), `${name} 沒到貨的月份變灰（${none.join("、")}）`);
  // 特大字：月份格與說明不撐寬畫面
  await p.evaluate((k) => { localStorage.setItem(k, "xl"); applyFont(); const d = document.querySelector("#mktDetail .ystat"); if (d) d.open = true; }, pre + "fs");
  await p.waitForTimeout(200);
  const over = await p.evaluate(() => [...document.querySelectorAll("#mktDetail .mh")].filter((e) => e.scrollWidth > e.clientWidth + 1).length);
  check(await noHScroll(p) && over === 0, `${name} 特大字：一年百分位、12 個月圖沒有橫向捲動、格子沒被字撐破（${over}）`);
  await p.locator("#mktDetail .mheat").screenshot({ path: path.join(OUT, `${name}-month-grid-xl.png`) });
  await p.evaluate((k) => localStorage.removeItem(k), pre + "fs");
  check(errs.length === 0, `${name} 一年百分位／月份圖沒有 JS 錯誤${errs.length ? "：" + errs.slice(0, 2).join(" | ") : ""}`);
  await p.close();
}

async function checkTargetPrice(ctx, url) {
  // 走勢頁設目標價 → 到價時「我的貨」那一列寫；只存在手機（jb_target_市場）
  const { p, errs } = await openMerchant(ctx, url);
  const pick = await p.evaluate(() => { for (const c of watchCrops()) { const v = mainVar(c); const pv = priceView(c, v || undefined);
    if (pv && pv.stale <= 7) return { c, v, avg: pv.avg, mk: MARKET }; } return null; });
  if (!pick) { check(false, "merchant 我的貨裡沒有近 7 天有成交的，無法驗目標價"); await p.close(); return; }
  const key = "jb_target_" + pick.mk;
  const openIt = async () => { await p.evaluate(({ c, v }) => { openDetail(c, v); openTrend(); document.getElementById("tgtBox").open = true; }, pick); await p.waitForTimeout(300); };
  const setTo = async (v) => { await p.fill("#tgtIn", String(v)); await p.dispatchEvent("#tgtIn", "change"); await p.waitForTimeout(200); };
  const row = async () => { await p.evaluate(() => goHome()); return p.textContent(`#board .row[data-c="${pick.c}"]`); };
  await openIt();
  check((await p.textContent("#tgtSum")).includes("設定目標價"), "merchant 走勢頁有「設定目標價」");
  const high = Math.ceil(pick.avg) + 5;
  await setTo(high);
  check((await p.textContent("#tgtSum")).includes("已到價"), `merchant 目標價 ${high} ≥ 現價 ${pick.avg} → 已到價`);
  const st = await p.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null"), key);
  check(!!st && Object.values(st).some((x) => x.c === pick.c && x.p === high), `merchant 目標價只存在手機（${key}）`);
  check((await row()).includes("已到你的目標價"), `merchant 我的貨「${pick.c}」那一列寫已到目標價`);
  check(await noHScroll(p), "merchant 目標價提醒沒有橫向捲動");
  await p.screenshot({ path: path.join(OUT, "merchant-target.png") });
  // 目標價低於現價 → 還差 X 元；切台斤要換算（存的是元/公斤）
  await openIt();
  const low = Math.round(pick.avg * 5) / 10, gapKg = pick.avg - low, gapTai = gapKg * 0.6;
  const fx = (d) => (d < 0.1 ? d.toFixed(2) : d.toFixed(1));
  await setTo(low);
  check((await p.textContent("#tgtSum")).includes(`還差 ${fx(gapKg)} 元`), `merchant 目標價 ${low} < 現價 ${pick.avg} → 還差 ${fx(gapKg)} 元`);
  await p.click("#unitBtn"); await p.waitForTimeout(300);
  const sumTai = await p.textContent("#tgtSum");
  check(sumTai.includes("元/台斤") && sumTai.includes(`還差 ${fx(gapTai)} 元`) && (await p.inputValue("#tgtIn")) === String(+(low * 0.6).toFixed(2)),
    `merchant 切台斤：目標價與差額都換算（${sumTai.trim()}）`);
  await p.click("#unitBtn"); await p.waitForTimeout(300);
  check(!(await row()).includes("目標價"), "merchant 還沒到價時，我的貨不寫（不吵）");
  // 填錯不存；手機不讓存（私密瀏覽）要說、不當機；存的東西壞掉當作沒設
  await openIt();
  await setTo(-5);
  const kept = await p.evaluate(({ k, low }) => Object.values(JSON.parse(localStorage.getItem(k))).some((x) => x.p === low), { k: key, low });
  check(kept && (await p.textContent("#toast")).includes("大於 0"), "merchant 目標價填負數：不存、提示要填大於 0");
  await p.evaluate(() => { window.__si = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error("QuotaExceededError"); }; });
  await setTo(7);
  await p.evaluate(() => { Storage.prototype.setItem = window.__si; });
  check((await p.textContent("#toast")).includes("沒存到"), "merchant 手機不讓存設定 → 提示目標價沒存到");
  await p.click("#tgtClr"); await p.waitForTimeout(200);
  check((await p.evaluate((k) => localStorage.getItem(k), key)) === null && (await p.textContent("#tgtSum")).includes("設定目標價"), "merchant 按「清除」→ 目標價刪掉");
  await p.evaluate((k) => { localStorage.setItem(k, "{壞掉"); goHome(); }, key);
  check(await p.locator("#board .row").count() > 0, "merchant 目標價設定壞掉（不是 JSON）→ 當作沒設，照常");
  await p.evaluate((k) => localStorage.removeItem(k), key);
  const other = await p.evaluate(() => { const w = new Set(watchCrops()); return availableCrops().find((c) => !w.has(c) && priceView(c, mainVar(c) || undefined)) || null; });
  if (other) {
    await p.evaluate((c) => { openDetail(c); openTrend(); }, other); await p.waitForTimeout(300);
    const t = (await p.textContent("#mktDetail .tgtbox").catch(() => "")) || "";
    check((await p.locator("#tgtIn").count()) === 0 && t.includes("加進我的貨"), `merchant 不在我的貨的「${other}」：不能設目標價、說去哪裡加`);
  }
  noErr(errs, "目標價"); await p.close();
}

async function checkUpdateBar(ctx, url, name) {
  // 版本更新提醒：version.json 比較新才出現提示；一樣就不出現
  for (const newer of [true, false]) {
    const p = await ctx.newPage();
    const cur = JSON.parse(fs.readFileSync(path.join(ROOT, name === "merchant" ? "merchant" : "", "version.json"), "utf8")).v;
    await p.route("**/version.json", (r) => r.fulfill({ json: { v: newer ? "v9.9.9" : cur } }));
    await p.goto(url, { waitUntil: "networkidle" });
    await p.waitForTimeout(3600);
    const n = await p.locator("#updBar").count();
    check(newer ? n === 1 : n === 0, `${name} ${newer ? "有新版→出現更新提示" : "已是最新版→不出現提示"}`);
    if (newer && n) { check(await noHScroll(p), `${name} 更新提示沒有造成橫向捲動`); await p.screenshot({ path: path.join(OUT, `${name}-update-bar.png`) }); }
    await p.close();
  }
}

async function checkLazyVariants(page, name, json) {
  const before = json.filter(([, p]) => p.endsWith("_v.json")).length;
  check(before === 0, `${name} 首次載入沒有下載品種歷史（_v.json）`);
  const child = page.locator(".mc-child .mc-right:not(.nolink)");
  let opened = false;
  if (await child.count()) { await child.first().click(); opened = true; }
  else {
    const varCard = page.locator(".mcard:has(.mc-var) .mc-r1");
    if (await varCard.count()) { await varCard.first().click(); opened = true; }
  }
  await page.waitForTimeout(1200);
  const after = json.filter(([, p]) => p.endsWith("_v.json")).length;
  check(opened && after >= 1, `${name} 點品種後才下載品種歷史（${after} 個 _v.json）`);
}

async function visitTabs(page, name, tabs) {
  for (const t of tabs) {
    await page.click(`.tab[data-t="${t}"]`);
    await page.waitForTimeout(500);
    check(await page.locator(`#view-${t === "market" ? "market" : t}`).isVisible(), `${name} 分頁「${t}」可切換`);
    check(await noHScroll(page), `${name} 分頁「${t}」沒有橫向捲動`);
    await page.screenshot({ path: path.join(OUT, `${name}-${t}.png`) });
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/Fruit/`;
  const { defaultBrowserType, ...iphone } = devices["iPhone 13"];   // 用 Chromium 跑 iPhone 尺寸/觸控/UA
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...iphone, serviceWorkers: "block" });
  await mockEmpty(ctx);   // 手機直接補行情的測試在 live.cjs；其他測試都當作農業部沒有新資料
  const live = (name) => checkLive({ browser, iphone, base, name, root: ROOT, out: OUT, check });

  let lsFarmer = [];
  const only = process.env.E2E_APP || "";

  // ── 精準務農 ──
  if (only !== "merchant") {
  const f = await openApp(ctx, base, "farmer");
  check((await f.page.textContent("#mode")).includes("實際資料"), "farmer 讀到真實行情（頁首「實際資料」）");
  check(f.json.some(([s, p]) => s === 200 && /\/Fruit\/prices\/\d+\.json$/.test(p)), "farmer 歷史行情檔 200");
  check(f.json.some(([s, p]) => s === 200 && /\/Fruit\/prices\/\d+_recent\.json$/.test(p)), "farmer 當月行情檔 200");
  check(!f.json.some(([s]) => s >= 400), "farmer 沒有 JSON 讀取失敗");
  await f.page.screenshot({ path: path.join(OUT, "farmer-market.png") });
  if (SPLIT) await checkLazyVariants(f.page, "farmer", f.json);
  await f.page.goto(base, { waitUntil: "networkidle" });
  await checkBoardAndDetail(f.page, "farmer");
  await f.page.goto(base, { waitUntil: "networkidle" });
  await checkNewFeatures(f.page, "farmer", f.json, base);
  await f.page.goto(base, { waitUntil: "networkidle" });
  await checkNoJudgmentAndNames(f.page, "farmer");
  await checkYearStatsAndMonths(ctx, base, "farmer");
  await checkLargeFont(ctx, base, "farmer");
  await checkTyphoonMap(ctx, base, "farmer");
  await checkHarvestTyphoon(browser, iphone, base);
  await checkUpdateBar(ctx, base, "farmer");
  await checkMapPinch(ctx, base, "farmer");
  await live("farmer");
  await f.page.goto(base, { waitUntil: "networkidle" });
  await visitTabs(f.page, "farmer", ["forecast", "harvest", "market"]);
  lsFarmer = await f.page.evaluate(() => Object.keys(localStorage));
  check(lsFarmer.length > 0 && lsFarmer.every((k) => k.startsWith("vs_")), `farmer 只寫 vs_ 設定（${lsFarmer.join(",")}）`);
  check(f.errors.length === 0, `farmer 沒有 JS 錯誤${f.errors.length ? "：" + f.errors.slice(0, 3).join(" | ") : ""}`);
  }

  // ── 精準進貨（同一個瀏覽器環境＝同網域共用 localStorage）──
  if (only !== "farmer") {
  const m = await openApp(ctx, base + "merchant/", "merchant");
  check(await m.page.evaluate(() => LIVE) && (await m.page.locator("#demoBar").count()) === 0, "merchant 讀到真實行情（沒有「示範數字」橫幅）");
  check(m.json.length > 0 && m.json.every(([, p]) => p.startsWith("/Fruit/merchant/")), "merchant 只讀自己目錄的 JSON（不會讀到務農的）");
  check(m.json.some(([s, p]) => s === 200 && /_recent\.json$/.test(p)), "merchant 當月行情檔 200");
  check(!m.json.some(([s]) => s >= 400), "merchant 沒有 JSON 讀取失敗");
  await checkMyGoods(m.page, m.json);
  await checkPick(ctx, base + "merchant/");
  await checkPriceCalc(ctx, base + "merchant/");
  await checkStaleAndDemo(ctx, base + "merchant/");
  await checkCompare(ctx, base + "merchant/");
  await checkLargeFont(ctx, base + "merchant/", "merchant");
  await checkTyphoonMap(ctx, base + "merchant/", "merchant");
  await checkWeatherTabs(ctx, base + "merchant/");
  await checkMerchantR4(ctx, browser, iphone, base + "merchant/");
  await checkUpdateBar(ctx, base + "merchant/", "merchant");
  await checkMapPinch(ctx, base + "merchant/", "merchant");
  await checkNavBack(ctx, base + "merchant/");
  await checkYearStatsAndMonths(ctx, base + "merchant/", "merchant");
  await checkTargetPrice(ctx, base + "merchant/");
  await live("merchant");
  await m.page.goto(base + "merchant/", { waitUntil: "networkidle" });
  await visitTabs(m.page, "merchant", ["weather", "market", "pick"]);
  const lsAll = await m.page.evaluate(() => Object.keys(localStorage));
  const added = lsAll.filter((k) => !lsFarmer.includes(k));
  check(added.length > 0 && added.every((k) => k.startsWith("jb_")), `merchant 只寫 jb_ 設定（${added.join(",")}）`);
  check(lsFarmer.every((k) => lsAll.includes(k)), "merchant 沒有刪掉務農的設定");
  check(m.errors.length === 0, `merchant 沒有 JS 錯誤${m.errors.length ? "：" + m.errors.slice(0, 3).join(" | ") : ""}`);
  }

  await browser.close();
  srv.close();
  console.log(failures.length ? `\n✗ ${failures.length} 項失敗` : "\n✓ 全部通過");
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
