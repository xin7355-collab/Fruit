// tymap.js 的颱風判斷（不碰畫面）：資料能不能用、對使用者縣市的距離與時間、白話文字。
// 狀態檔由 tests/test_typhoon.py 用中央氣象署 2026 年的實際回應產生（薔琵＝警報期間、煙花＝遠洋、查帕卡＝早就結束）。
// 執行：node --test tests/typhoon.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const T = require(path.join(ROOT, "tymap.js")).TyMap;
const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, "e2e", "fixtures", `typhoon_status_${n}.json`), "utf8"));
const at = (s) => Date.parse(s + ":00+08:00");
const TC = { lat: 24.148, lng: 120.674 }, HL = { lat: 23.987, lng: 121.601 }, YL = { lat: 23.79, lng: 120.44 };
const H = 3600e3;

test("結束的颱風不算有颱風，並說得出是哪一顆", () => {
  assert.deepEqual(T.state(load("ended"), at("2026-12-25T08:00")).ended, { name: "查帕卡", t: "2026-11-11T14:00:00+08:00" });
  // 線上舊格式的狀態檔（2026-12-25 使用者看到的那份）：後端還沒更新前，前端自己也要擋得住
  const old = { updated: "2026-12-25 00:28", active: false, tracking: true, name: "查帕卡", track: [{ t: "2026-11-11T20:00:00+08:00", lat: 30.2, lng: 153.7 }],
    now: { t: "2026-11-11T14:00:00+08:00", lat: 28.9, lng: 149.9 } };
  const s = T.state(old, at("2026-12-25T08:00"));
  assert.equal(s.st, "none"); assert.equal(s.ended.name, "查帕卡");
  const live = load("infa");
  assert.equal(T.state(live, at("2026-10-31T18:00")).st, "on");
  live.updated = live.ty_updated = "2026-11-01 14:30";                 // 後端有更新、但氣象署停在 10/31 14 時
  assert.equal(T.state(live, at("2026-11-01T13:50")).st, "on"); assert.equal(T.state(live, at("2026-11-01T14:40")).st, "none");
});

test("讀不到、太久沒更新＝不能確定，不能說沒有颱風", () => {
  const now = at("2026-12-25T08:00");
  for (const w of [null, undefined, {}, { updated: "壞掉" }, { ty_updated: null, updated: "2026-12-25 07:50" }, { updated: "2026-12-23 07:50", name: null }])
    assert.equal(T.state(w, now).st, "unknown", JSON.stringify(w));
  assert.equal(T.state({ updated: "2026-12-25 07:50", name: null }, now).st, "none");
  // 後端這次沒抓到颱風資料（updated 新、ty_updated 舊）：看的是 ty_updated
  assert.equal(T.state({ updated: "2026-12-25 07:50", ty_updated: "2026-12-23 07:50", name: null }, now).st, "unknown");
  // 路徑沒進來，但警報單已經發了
  assert.equal(T.state({ updated: "2026-12-25 07:50", name: "測試", alert: { text: "海上颱風警報" } }, now).st, "on");
});

test("距離與時間用使用者的縣市算，不是雲林的", () => {
  const w = load("champi"), now = at("2026-10-23T09:00");
  const a = T.approach(w, TC, now), b = T.approach(w, HL, now);
  assert.ok(b.min_km < a.min_km - 50, `花蓮（${b.min_km | 0}）要比台中（${a.min_km | 0}）近`);
  assert.ok(a.min_km <= a.now_km && b.min_km <= b.now_km, "最近距離不會比現在還遠");
  assert.equal(b.inside, true); assert.equal(a.inside, false); assert.ok(a.hit > now && a.out > a.hit);
  assert.equal(a.dir, "東南方");
  // 跟後端（雲林）同一個算法：到達時間差 1 小時內、最近距離差 5 公里內
  const y = T.approach(w, YL, now);
  assert.ok(Math.abs(y.hit - Date.parse(w.eta_iso)) <= H, `前端 ${new Date(y.hit).toISOString()} 後端 ${w.eta_iso}`);
  assert.ok(Math.abs(y.min_km - w.min_dist_km) <= 5, `前端 ${y.min_km} 後端 ${w.min_dist_km}`);
});

test("遠洋颱風、遠離中、資料已超過最後一個預報點", () => {
  const f = T.approach(load("infa"), TC, at("2026-10-31T17:00"));
  assert.ok(f.min_km > 1000 && f.hit === null && !f.maybe && f.gap > 300 && f.gap < Infinity);
  const leave = { name: "走", now: { t: "2026-10-24T20:00:00+08:00", lat: 27.8, lng: 123.4, r15: 180 }, track: [{ t: "2026-10-26T20:00:00+08:00", lat: 32.5, lng: 132.3, r15: 0, r70: 150 }] };
  assert.equal(T.approach(leave, TC, at("2026-10-24T21:00")).departing, true);
  const past = T.approach(leave, TC, at("2026-10-27T06:00"));
  assert.ok(past.now_km > 1000 && past.departing === false, "超過最後預報點：停在最後一點，不亂推");
  assert.equal(T.approach({ now: null, track: null }, TC, Date.now()), null);
});

test("兩個預報點之間掃過頭上也算得到；熱帶性低氣壓沒有暴風圈", () => {
  const pass = { track: [{ t: "2026-10-22T14:00:00+08:00", lat: 24.1, lng: 126, r15: 200 }, { t: "2026-10-23T14:00:00+08:00", lat: 24.1, lng: 114, r15: 200 }] };
  const a = T.approach(pass, TC, at("2026-10-22T14:00"));
  assert.ok(a.min_km < 30 && a.hit !== null && a.out > a.hit);
  const td = { now: { t: "2026-10-22T14:00:00+08:00", lat: 22, lng: 122, r15: 0 }, track: [{ t: "2026-10-23T14:00:00+08:00", lat: 24, lng: 121, r15: 0 }] };
  assert.equal(T.circleText(T.approach(td, TC, at("2026-10-22T15:00")), "台中", at("2026-10-22T15:00")), "還沒有暴風圈（強度不到颱風）");
});

test("給長輩看的時間與文字", () => {
  const now = at("2026-10-23T09:00");
  assert.equal(T.whenText(at("2026-10-23T13:10"), now), "今天下午 1 點");
  assert.equal(T.whenText(at("2026-10-23T12:00"), now), "今天中午 12 點");
  assert.equal(T.whenText(at("2026-10-24T00:10"), now), "明天凌晨 0 點");
  assert.equal(T.whenText(at("2026-10-23T23:40"), now), "明天凌晨 0 點", "進位跨日要算到隔天");
  assert.equal(T.whenText(at("2026-10-25T18:00"), now), "後天晚上 6 點");
  assert.equal(T.whenText(at("2026-10-28T09:00"), now), "10/28 上午 9 點");
  assert.equal(T.whenText(at("2026-10-23T08:55"), now, true), "今天上午 8:55", "資料時間寫到分鐘：四捨五入會變成還沒到的時間");
  assert.equal(T.whenText(at("2026-10-22T20:05"), now, true), "昨天晚上 8:05");
  assert.equal(T.kmText(2283), "約 2,280 公里"); assert.equal(T.kmText(57.4), "約 57 公里");
  const w = load("champi"), a = T.approach(w, TC, now), b = T.approach(w, HL, now);
  assert.match(T.circleText(a, "台中", now), /^今天.+點碰到台中，(今天|明天).+點離開$/);
  assert.match(T.circleText(b, "花蓮", now), /^現在就在裡面，.+離開$/);
  assert.equal(T.circleText(T.approach(load("infa"), TC, at("2026-10-31T17:00")), "台中", at("2026-10-31T17:00")), "碰不到台中");
});

test("官方警報：有沒有包含你的縣市；沒拿到或太舊不能說沒有", () => {
  const now = at("2026-10-23T09:00"), w = load("champi");
  const tc = T.alertOf(w, "台中市", now), kin = T.alertOf({ ...w, alert: { ...w.alert, land: ["花蓮縣", "台東縣"] } }, "金門縣", now);
  assert.equal(T.alertText(tc, "台中"), "海上陸上颱風警報，包含台中"); assert.equal(tc.covers, true);
  assert.equal(T.alertText(kin, "金門"), "海上陸上颱風警報，金門不在範圍內"); assert.equal(kin.covers, false);
  const sea = T.alertOf({ ...w, alert: { text: "海上颱風警報", land: [], sea: ["台灣東南部海面"], next: null } }, "台中市", now);
  assert.equal(T.alertText(sea, "台中"), "海上颱風警報（只有海面）"); assert.equal(sea.covers, false);
  assert.equal(T.alertOf({ ...w, alert: { text: "海上陸上颱風警報", land: [] } }, "台中市", now).covers, true, "讀不到警戒縣市：寧可多提醒");
  assert.equal(T.alertText(T.alertOf({ ...w, alert: { text: null } }, "台中市", now), "台中"), "目前沒有發布");
  const no = "讀不到，請看中央氣象署";
  assert.equal(T.alertText(T.alertOf({ ...w, alert: null }, "台中市", now), "台中"), no);
  assert.equal(T.alertText(T.alertOf({ ...w, alert: { text: null } }, "台中市", now + 7 * H), "台中"), no, "7 小時前確認過「沒有」：期間可能已經發布");
  assert.equal(T.alertOf(w, "台中市", now + 8 * H).st, "on", "過了下一報時間 5.5 小時：先當作還有效");
  assert.equal(T.alertOf(w, "台中市", now + 10 * H).st, "unknown", "過太久：不知道是延續還是解除");
});

test("一句話結論：先看官方警報，再看暴風圈", () => {
  const now = at("2026-10-23T09:00"), w = load("champi"), a = T.approach(w, TC, now);
  const none = { st: "none" }, far = { ...a, hit: null, inside: false, maybe: false };
  assert.deepEqual(T.verdict(a, T.alertOf(w, "台中市", now), "台中"), { lv: "bad", text: "台中在陸上颱風警報範圍內" });
  assert.deepEqual(T.verdict(a, none, "台中"), { lv: "bad", text: "暴風圈會碰到台中" });
  const hl = T.brief(w, { ...HL, name: "花蓮" }, "花蓮縣", now), adv = { inside: "先不要出門", bad: "先搶收", mid: "", ok: "" };
  assert.deepEqual(hl.v, { lv: "bad", inside: true, text: "花蓮已經在暴風圈裡" }, "已經在裡面比「在警報範圍內」更要緊");
  const card = T.cardHTML(w, hl, adv); assert.ok(card.includes("先不要出門") && !card.includes("先搶收"), "人在暴風圈裡不可以建議先搶收");
  assert.equal(T.verdict(far, T.alertOf({ ...w, alert: { text: "海上陸上颱風警報", land: ["花蓮縣"] } }, "台中市", now), "台中").lv, "mid",
    "警報沒有包含你的縣市：要留意，不是沒事");
  assert.equal(T.verdict({ ...far, maybe: true }, none, "台中").lv, "mid");
  assert.equal(T.verdict(null, none, "台中").lv, "mid", "沒有路徑資料不能說沒有影響");
  const infa = T.approach(load("infa"), TC, at("2026-10-31T17:00"));
  assert.equal(T.verdict(infa, none, "台中").lv, "ok"); assert.match(T.verdict(infa, none, "台中").text, /台中.*沒有影響$/);
});

test("最靠近的時間：預報走到最後一天還在靠近時，不能說那天最近", () => {
  const now = at("2026-11-09T12:00"), mk = (lngs) => ({ now: { t: "2026-11-09T08:00:00+08:00", lat: 20, lng: lngs[0], r15: 100 },
    track: lngs.slice(1).map((lng, i) => ({ t: new Date(now + (i + 1) * 24 * H).toISOString(), lat: 20, lng, r15: 100 })) });
  const come = T.approach(mk([150, 145, 140]), TC, now);
  assert.equal(come.nearing, true); assert.match(T.nearestText(come, now), /^後天中午 12 點，約 [\d,]+ 公里，之後可能更近$/);
  assert.equal(T.verdict(come, { st: "none" }, "台中").text, "離台中還很遠，暫時沒有影響");
  const pass = T.approach(mk([135, 130, 136]), TC, now);
  assert.equal(pass.nearing, false); assert.match(T.nearestText(pass, now), /^明天中午 12 點，約 [\d,]+ 公里$/);
  assert.equal(T.nearestText(T.approach(mk([130, 135, 140]), TC, now), now), "現在最近，之後越來越遠");
});

test("推估值跟後端同規則（務農算搶收風險用）；雨量用自己的縣市、太舊不算", () => {
  const now = at("2026-10-23T09:00"), w = load("champi");
  assert.equal(T.strike(T.approach(w, YL, now)), w.invade_prob);
  const infa = load("infa"); assert.equal(T.strike(T.approach(infa, YL, at("2026-10-31T17:00"))), infa.invade_prob);
  assert.equal(T.strike(null), null); assert.equal(T.strike({ hit: null, hit25: null, gap: 80, min_km: 260 }), 0.35);
  assert.equal(T.strike({ hit: null, hit25: null, gap: Infinity, min_km: 200 }), 0.06, "熱帶性低氣壓（沒有暴風圈）靠近只給極小值");
  assert.equal(T.rain24(w, "花蓮縣", now), 96); assert.equal(T.rain24(w, "金門縣", now), null, "沒有資料不是 0 毫米");
  assert.equal(T.rain24(w, "花蓮縣", now + 7 * H), null, "7 小時前的「過去 24 小時」不能當成現在");
});

test("說明卡：每個縣市各自的數字；沒有路徑資料時不畫地圖", () => {
  const now = at("2026-10-23T09:00"), w = load("champi"), adv = { bad: "壞", mid: "中", ok: "好" };
  const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const tc = text(T.cardHTML(w, T.brief(w, { ...TC, name: "台中" }, "台中市", now), adv));
  const hl = text(T.cardHTML(w, T.brief(w, { ...HL, name: "花蓮" }, "花蓮縣", now), adv));
  assert.match(tc, /薔琵 中度颱風/); assert.match(tc, /現在離台中 約 \d+ 公里/); assert.match(hl, /現在離花蓮 約 \d+ 公里/);
  assert.notEqual(tc.match(/現在離台中 (約 [\d,]+ 公里)/)[1], hl.match(/現在離花蓮 (約 [\d,]+ 公里)/)[1]);
  assert.ok(!/雲林|侵襲機率/.test(tc), "不可出現雲林的數字或自己推估的機率");
  const only = { updated: "2026-10-23 08:50", ty_updated: "2026-10-23 08:50", name: "薔琵", alert: w.alert, track: null, now: null };
  const h = T.cardHTML(only, T.brief(only, { ...TC, name: "台中" }, "台中市", now), adv);
  assert.ok(!/id="tyMap"/.test(h) && /海上陸上颱風警報/.test(h));
  assert.equal(T.brief(load("ended"), { ...TC, name: "台中" }, "台中市", at("2026-12-25T08:00")), null);
  const two = { ...w, others: [{ name: "熱帶性低氣壓 TD36", t: "2026-10-23T08:00:00+08:00", lat: 15, lng: 140, wind: 15 }] };
  assert.match(text(T.cardHTML(two, T.brief(two, { ...TC, name: "台中" }, "台中市", now), adv)), /另外還有：熱帶性低氣壓 TD36（離台中約 2,2\d0 公里）/);
  assert.equal(T.infoText(load("infa")), "10/31 14時觀測 · 中度颱風，14 級風 · 往北走，時速 17 公里");
});
