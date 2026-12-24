/* tymap.js —— 颱風：判斷、白話文字、路徑地圖（精準務農、精準進貨共用；merchant/tymap.js 必須跟這份一模一樣，測試會比對）
 *
 * 2026-10-31 依使用者要求改版：
 *   - 底圖改成彩色地圖（OpenStreetMap），不再用手畫的粗略海岸線。
 *   - 只放需要的資料：已發生路徑、目前位置與 7／10 級暴風圈、預報路徑、70% 機率範圍、你的位置。
 *     不放模式系集、風場流線、落雷（非官方或用不到）。
 *   - 預報路徑改成藍色虛線＋白邊（原本粉紅色虛線在底圖上看不清楚）。
 *   - 預報點標「幾日幾時」，每 24 小時的優先、放不下的不標（標籤不互疊）。
 * 2026-12-25 使用者回報「颱風怪怪的」後修正（不要改回去）：
 *   - state()：氣象署的資料集在颱風消散後常常不會拿掉，最後一報超過 24 小時就是「已結束」；讀不到或太久沒更新是「不能確定」，
 *     不能寫成「沒有颱風」。
 *   - approach()：離使用者縣市多遠、什麼時候最靠近、暴風圈會不會碰到，都用官方預報路徑對「使用者的縣市」重新算。
 *     後端的 min_dist_km／eta 是以雲林為準，直接拿來寫「對台中…」是錯的。
 *   - alertOf()：警報單沒拿到、或已經太舊，是「不能確定」，不能寫成「沒有發布警報」。
 *   - 地圖容器要有 isolation:isolate（在各 App 的 CSS）：Leaflet 圖層的 z-index 是 200～1000，不隔離會蓋住底部選單。
 * Leaflet 1.9.4（BSD-2，vendor/leaflet/）打開颱風詳情才載入，平常不佔流量；載入失敗或離線時顯示文字說明。
 */
(function (root) {
  "use strict";
  var loading = null, current = null;
  var COLOR = { past: "#334155", fc: "#1d4ed8", fcCase: "#ffffff", now: "#dc2626", r15: "#f97316", r25: "#dc2626",
    cone: "#f59e0b", me: "#16a34a" };
  // 蒲福風級門檻（m/s，中央氣象署 0～17 級）：45 m/s → 14 級
  var BF = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7, 37.0, 41.5, 46.2, 51.0, 56.1];

  function beaufort(ms) { ms = Number(ms); if (!(ms >= 0)) return null; var n = 0; while (n < BF.length && ms >= BF[n]) n++; return n; }
  function category(ms) { ms = Number(ms); if (!(ms > 0)) return ""; return ms >= 51 ? "強烈颱風" : ms >= 32.7 ? "中度颱風" : ms >= 17.2 ? "輕度颱風" : "熱帶性低氣壓"; }
  function fmtTime(iso) { var m = String(iso || "").match(/(\d{4})-(\d{2})-(\d{2})T(\d{2})/); return m ? (+m[2]) + "/" + (+m[3]) + " " + m[4] + "時" : ""; }
  var DIR = { N: "北", NNE: "北北東", NE: "東北", ENE: "東北東", E: "東", ESE: "東南東", SE: "東南", SSE: "南南東", S: "南",
    SSW: "南南西", SW: "西南", WSW: "西南西", W: "西", WNW: "西北西", NW: "西北", NNW: "北北西" };
  function num(x) { var v = Number(x); return isFinite(v) ? v : null; }
  function pt(p) { return p && num(p.lat) !== null && num(p.lng) !== null ? [num(p.lat), num(p.lng)] : null; }

  function loadLeaflet() {
    if (root.L) return Promise.resolve(root.L);
    if (loading) return loading;
    loading = new Promise(function (ok, bad) {
      var css = document.createElement("link"); css.rel = "stylesheet"; css.href = "vendor/leaflet/leaflet.css";
      document.head.appendChild(css);
      var s = document.createElement("script"); s.src = "vendor/leaflet/leaflet.js";
      s.onload = function () { root.L ? ok(root.L) : bad(new Error("Leaflet 沒有載入")); };
      s.onerror = function () { loading = null; bad(new Error("Leaflet 載入失敗")); };
      document.head.appendChild(s);
    });
    return loading;
  }

  // 70% 機率範圍＝每兩個相鄰預報點的圓（半徑 r70）包起來的凸包，連成一條帶狀（跟氣象署潛勢圖同一種畫法）
  function circlePts(lat, lng, km, n) {
    if (!(km > 0)) return [[lat, lng]];
    var out = [], dLat = km / 111, dLng = km / (111 * Math.cos(lat * Math.PI / 180));
    for (var i = 0; i < n; i++) { var a = 2 * Math.PI * i / n; out.push([lat + dLat * Math.sin(a), lng + dLng * Math.cos(a)]); }
    return out;
  }
  function hull(points) {   // Andrew's monotone chain；回傳逆時針（x＝經度、y＝緯度）
    var p = points.slice().sort(function (a, b) { return a[1] - b[1] || a[0] - b[0]; });
    if (p.length < 3) return p;
    var cross = function (o, a, b) { return (a[1] - o[1]) * (b[0] - o[0]) - (a[0] - o[0]) * (b[1] - o[1]); };
    var lower = [], upper = [], i;
    for (i = 0; i < p.length; i++) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p[i]) <= 0) lower.pop(); lower.push(p[i]); }
    for (i = p.length - 1; i >= 0; i--) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p[i]) <= 0) upper.pop(); upper.push(p[i]); }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }
  function cone(seq) {   // seq：[{lat,lng,r}]（第一點＝目前位置，r＝0）
    var polys = [];
    for (var i = 0; i + 1 < seq.length; i++) {
      var a = seq[i], b = seq[i + 1];
      var h = hull(circlePts(a.lat, a.lng, a.r, 24).concat(circlePts(b.lat, b.lng, b.r, 24)));
      if (h.length >= 3) polys.push([h]);
    }
    return polys;
  }

  // ── 資料能不能用、離你多遠、暴風圈什麼時候到（不碰畫面，tests/typhoon.test.cjs 有測） ──
  var HR = 3600000, STALE_MS = 24 * HR, GRACE_MS = 6 * HR;   // 跟後端 typhoon_core.py 的 TY_STALE_H、ALERT_GRACE_H 同一個門檻
  var FAR_KM = 1000, NEAR_KM = 300;
  function ms(s) {   // "2026-12-25 00:28"（後端寫的台灣時間）或 ISO → 毫秒；讀不懂回 null
    s = String(s || "");
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) s = s.slice(0, 10) + "T" + s.slice(11, 16) + ":00+08:00";
    var t = Date.parse(s); return isFinite(t) ? t : null;
  }
  /* on＝有活動中的颱風；none＝確定沒有（ended＝資料裡最後結束的那個）；unknown＝讀不到或太久沒更新，不能說沒有。at＝資料時間 */
  function state(w, now) {
    var at = w ? ms("ty_updated" in w ? w.ty_updated : w.updated) : null;
    if (at === null || now - at > STALE_MS) return { st: "unknown", at: at };
    var alert = !!(w.alert && w.alert.text), last = w.now || (w.track || [])[0], t = last && ms(last.t);
    if (w.name && (last || alert)) {
      if (t && now - t > STALE_MS && !alert) return { st: "none", at: at, ended: { name: w.name, t: last.t } };
      return { st: "on", at: at };
    }
    return { st: "none", at: at, ended: w.ended || null };
  }

  /* 官方警報：on（covers＝陸上警戒有沒有包含這個縣市）／none（剛確認過沒有）／unknown（沒拿到或太舊，不能說沒有） */
  function alertOf(w, county, now) {
    var al = w && w.alert, got = w ? ms(w.updated) : null, next = al ? ms(al.next) : null;
    if (!al || got === null) return { st: "unknown" };
    if (!al.text) return { st: now - got <= GRACE_MS ? "none" : "unknown" };
    if (next !== null && now - next > GRACE_MS) return { st: "unknown" };   // 早該有下一報了還沒收到：不知道是延續還是解除
    var land = /陸上/.test(al.text), listed = !!(al.land && al.land.length);
    return { st: "on", text: al.text, land: land, listed: listed, covers: land && (!listed || al.land.indexOf(county) >= 0) };   // 讀不到縣市：寧可多提醒
  }

  function rad(x) { return x * Math.PI / 180; }
  function km(a, b) {
    var h = Math.pow(Math.sin(rad(b.lat - a.lat) / 2), 2) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.pow(Math.sin(rad(b.lng - a.lng) / 2), 2);
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  }
  function bearing8(a, b) {   // 從 a 看 b 在哪一邊
    var y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
    var x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
    return ["北", "東北", "東", "東南", "南", "西南", "西", "西北"][Math.round(((Math.atan2(y, x) * 180 / Math.PI + 360) % 360) / 45) % 8] + "方";
  }
  /* 颱風對某個地點的影響：從現在起沿官方預報路徑每半小時看一次（位置、暴風半徑、70% 誤差半徑都用直線內插）。
     只看預報點的話（隔 6～24 小時一個）暴風圈到達會晚算好幾小時。沒有位置資料回 null。 */
  function approach(w, ref, now) {
    var pts = [w && w.now].concat((w && w.track) || []).map(function (p) {
      var ll = pt(p), t = p ? ms(p.t) : null;
      return ll && t !== null ? { t: t, lat: ll[0], lng: ll[1], r15: num(p.r15) || 0, r25: num(p.r25) || 0, r70: num(p.r70) || 0, gust: num(p.gust) } : null;
    }).filter(Boolean).sort(function (a, b) { return a.t - b.t; });
    if (!pts.length || !ref) return null;
    var end = pts[pts.length - 1].t, t0 = Math.min(Math.max(now, pts[0].t), end), i = 0, o = { min_km: Infinity, hit: null, out: null, hit25: null,
      inside: false, maybe: false, gap: Infinity, gust: null, end: end }, prevIn = false, d;
    for (var t = t0; ; t = Math.min(t + HR / 2, end)) {
      while (i < pts.length - 2 && pts[i + 1].t <= t) i++;
      var a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)], k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0, p = {};
      ["lat", "lng", "r15", "r25", "r70"].forEach(function (f) { p[f] = a[f] + (b[f] - a[f]) * k; });
      d = km(ref, p);
      if (t === t0) { o.now_km = d; o.dir = bearing8(ref, p); }
      if (d < o.min_km) { o.min_km = d; o.min_t = t; }
      if (p.r15 > 0) o.gap = Math.min(o.gap, d - p.r15);     // 離暴風圈邊緣最近幾公里；一直沒有暴風圈＝Infinity
      var inn = p.r15 > 0 && d <= p.r15;
      if (inn && o.hit === null) { o.hit = t; o.inside = t === t0; o.gust = (k > 0.5 ? b : a).gust; }
      if (prevIn && !inn) o.out = t; else if (inn) o.out = null;      // 離開後又碰到（路徑打轉）→ 以最後一次離開為準
      if (p.r15 > 0 && d <= p.r15 + p.r70) o.maybe = true;
      if (p.r25 > 0 && d <= p.r25 && o.hit25 === null) o.hit25 = t;
      prevIn = inn;
      if (t >= end) break;
    }
    o.departing = o.min_t === t0 && end > t0 && d > o.now_km + 5;
    o.nearing = o.min_t === end && end > t0;      // 預報走到最後一天還在靠近：之後可能更近，不能說「那天最靠近」
    return o;
  }

  /* 暴風圈侵襲的推估值（不是官方機率）：跟後端 typhoon_core.py 同規則，只給精準務農算搶收風險，不要當成預報顯示 */
  function strike(a) {
    if (!a) return null;
    return a.hit25 !== null ? 0.9 : a.hit !== null ? 0.65 : a.gap <= 100 ? 0.35 : a.gap <= 300 ? 0.12
      : a.min_km < 400 ? Math.round(12 * (1 - a.min_km / 400)) / 100 : 0;
  }
  /* 這個縣市「過去 24 小時雨下最多的測站」幾毫米；沒有資料或已經太舊回 null */
  function rain24(w, county, now) {
    var at = w ? ms(w.updated) : null, mm = w && w.rain24_by_county ? num(w.rain24_by_county[county]) : null;
    return at === null || now - at > GRACE_MS ? null : mm;
  }
  /* 畫面要用的一整包：a 距離與時間、al 官方警報、v 一句話結論。沒有活動中的颱風回 null */
  function brief(w, ref, county, now) {
    if (state(w, now).st !== "on") return null;
    var a = approach(w, ref, now), al = alertOf(w, county, now);
    return { now: now, ref: ref, a: a, al: al, v: verdict(a, al, ref.name) };
  }

  // ── 白話文字（給長輩看：不用代碼、不用英文縮寫） ──
  function kmText(x) { return "約 " + (x >= 100 ? Math.round(x / 10) * 10 : Math.round(x)).toLocaleString("en-US") + " 公里"; }
  function whenText(t, now, exact) {   // 今天下午 3 點、明天凌晨 2 點、10/25 上午 9 點（一律台灣時間）；exact＝寫到分鐘（資料時間用）
    var tz = 8 * HR, r = exact ? t : Math.round(t / HR) * HR, day = Math.floor((r + tz) / 864e5) - Math.floor((now + tz) / 864e5);
    var x = new Date(r + tz), h = x.getUTCHours();
    var name = { "-1": "昨天", 0: "今天", 1: "明天", 2: "後天" }[day] || (x.getUTCMonth() + 1) + "/" + x.getUTCDate() + " ";
    return name + (h < 5 ? "凌晨" : h < 12 ? "上午" : h === 12 ? "中午" : h < 18 ? "下午" : "晚上") + " " + (h > 12 ? h - 12 : h) +
      (exact ? ":" + ("0" + x.getUTCMinutes()).slice(-2) : " 點");
  }
  function alertText(al, place) {
    if (al.st !== "on") return al.st === "none" ? "目前沒有發布" : "讀不到，請看中央氣象署";
    return al.text + (!al.land ? "（只有海面）" : !al.listed ? "" : al.covers ? "，包含" + place : "，" + place + "不在範圍內");
  }
  function nearestText(a, now) {
    if (a.departing) return "現在最近，之後越來越遠";
    if (a.min_t <= now + HR / 2 && !a.nearing) return "現在，" + kmText(a.min_km);
    return whenText(a.min_t, now) + "，" + kmText(a.min_km) + (a.nearing ? "，之後可能更近" : "");
  }
  function circleText(a, place, now) {
    if (!a) return "";
    if (a.gap === Infinity) return "還沒有暴風圈（強度不到颱風）";
    var out = a.out ? "，" + whenText(a.out, now) + "離開" : "";
    if (a.inside) return "現在就在裡面" + out;
    if (a.hit !== null) return whenText(a.hit, now) + "碰到" + place + out;
    return a.maybe ? "可能碰到" + place + "，還不確定" : "碰不到" + place;
  }
  /* 一句話結論：已經在暴風圈裡最優先，再看官方警報、會不會碰到。lv：bad＝會碰到／在警報範圍、mid＝要留意、ok＝沒有影響；
     inside 要另外給建議：這時還說「先搶收、先收棚架」等於叫人冒著暴風出門 */
  function verdict(a, al, place) {
    if (a && a.inside) return { lv: "bad", inside: true, text: place + "已經在暴風圈裡" };
    if (al.covers) return { lv: "bad", text: al.listed ? place + "在陸上颱風警報範圍內" : "已發布陸上颱風警報" };
    if (a && a.hit !== null) return { lv: "bad", text: "暴風圈會碰到" + place };
    if (a && a.maybe) return { lv: "mid", text: "暴風圈可能碰到" + place };
    if (al.st === "on") return { lv: "mid", text: "已發布颱風警報，" + place + "請留意" };
    if (!a) return { lv: "mid", text: "還沒有路徑資料" };
    if (a.departing) return a.now_km > FAR_KM ? { lv: "ok", text: "已經遠離，對" + place + "沒有影響" } : { lv: "mid", text: "正在遠離" + place };
    if (a.min_km > FAR_KM) return { lv: "ok", text: a.nearing ? "離" + place + "還很遠，暫時沒有影響" : "離" + place + "很遠，沒有影響" };
    return { lv: "mid", text: a.min_km > NEAR_KM ? "離" + place + "還有一段距離" : "會靠近" + place + "，暴風圈碰不到" };
  }

  /* 說明卡：結論＋四行（警報、現在離多遠、什麼時候最靠近、暴風圈）。t＝brief()；advice＝{inside,bad,mid,ok} 各 App 自己的建議 */
  function cardHTML(w, t, advice) {
    var a = t.a, place = t.ref.name, cur = w.now || (w.track || [])[0] || {}, cat = category(cur.wind), at = ms(cur.t);
    var row = function (k, v) {   // 以逗號分段換行，才不會出現「約 160 公／里」
      return '<div class="ty-r"><dt>' + k + "</dt><dd>" + v.split("，").map(function (x, i, all) {
        return "<span>" + x + (i < all.length - 1 ? "，" : "") + "</span>"; }).join("") + "</dd></div>"; };
    var others = (w.others || []).map(function (o) { return o.name + "（離" + place + kmText(km(t.ref, o)) + "）"; });
    return '<section class="tycard"><h3 class="ty-t">🌀 ' + w.name + (cat && String(w.name).indexOf(cat) < 0 ? "<small>" + cat + "</small>" : "") + "</h3>" +
      '<p class="ty-v ' + t.v.lv + '">' + t.v.text + '</p><dl class="ty-rs">' + row("颱風警報", alertText(t.al, place)) +
      (a ? row("現在離" + place, kmText(a.now_km) + "（" + a.dir + "）") + row("最靠近" + place, nearestText(a, t.now)) + row("暴風圈", circleText(a, place, t.now)) : "") +
      '</dl><p class="ty-a">👉 ' + advice[t.v.inside ? "inside" : t.v.lv] + "</p>" + (others.length ? '<p class="ty-n">另外還有：' + others.join("、") + "</p>" : "") +
      (a && at !== null ? '<p class="ty-n">位置是氣象署' + whenText(at, t.now) + "的觀測；之後的時間照預報路徑推算，新的預報出來會再變。</p>" : "") + "</section>" +
      (a ? '<div id="tyMap" class="tymap" role="img" aria-label="颱風路徑地圖：已發生路徑、預報路徑、暴風圈與你的位置"></div><div class="tyinfo"></div>' + legendHTML() : "");
  }

  function infoText(w) {   // 地圖下面一行：強度與移動（氣壓、每秒幾公尺用不到，不寫）
    var n = w.now || (w.track && w.track[0]) || {}, wind = num(n.wind), lv = wind ? beaufort(wind) : 0, parts = [];
    if (n.t) parts.push(fmtTime(n.t) + (w.now ? "觀測" : "預報"));
    if (lv) parts.push(category(wind) + "，" + lv + " 級風");
    if (n.dir) parts.push("往" + (DIR[n.dir] || n.dir) + "走" + (num(n.spd) ? "，時速 " + Math.round(n.spd) + " 公里" : ""));
    return parts.join(" · ");
  }

  function legendHTML() {
    var it = function (sw, txt) { return '<span class="tylg"><i style="' + sw + '"></i>' + txt + "</span>"; };
    return '<div class="tylegend">' +
      it("border-top:3px solid " + COLOR.past, "已發生路徑") +
      it("border-top:3px dashed " + COLOR.fc + ";box-shadow:0 0 0 1px #fff", "預報路徑") +
      it("background:" + COLOR.now + ";border-radius:50%;width:.7em;height:.7em", "目前位置") +
      it("border:2px dashed " + COLOR.r15 + ";border-radius:50%;width:.8em;height:.8em", "7 級暴風圈") +
      it("border:2px solid " + COLOR.r25 + ";border-radius:50%;width:.8em;height:.8em", "10 級暴風圈") +
      it("background:rgba(245,158,11,.35);width:1em;height:.7em", "70% 機率範圍") +
      it("background:" + COLOR.me + ";border-radius:50%;width:.7em;height:.7em", "你的位置") + "</div>";
  }

  // 標籤擺放：颱風離台灣很遠、走得又慢時，預報點在畫面上擠成一團，日期字會疊在一起（舊圖的問題）。
  // 依重要性排（你的位置 > 颱風目前位置 > 最後一個預報點 > 其他依時間），每個標籤試幾個方向，
  // 跟已擺好的框重疊或超出地圖就換方向；預報日期都放不下就不顯示。縮放後重排。
  function textW(t) { var w = 12; for (var i = 0; i < t.length; i++) w += t.charCodeAt(i) > 0x2e80 ? 11.5 : 6.6; return w; }
  function placeLabels(L, map, specs) {
    (map._tyLabels || []).forEach(function (t) { map.removeLayer(t); });
    var size = map.getSize(), placed = [], out = [];
    var box = function (p, dir, w) {
      var h = 18;
      return dir === "right" ? [p.x + 8, p.y - h / 2, w, h] : dir === "left" ? [p.x - 8 - w, p.y - h / 2, w, h]
        : dir === "bottom" ? [p.x - w / 2, p.y + 9, w, h] : [p.x - w / 2, p.y - 9 - h, w, h];
    };
    var hit = function (b) {
      if (b[0] < 2 || b[1] < 2 || b[0] + b[2] > size.x - 2 || b[1] + b[3] > size.y - 2) return true;
      return placed.some(function (q) { return b[0] < q[0] + q[2] + 3 && q[0] < b[0] + b[2] + 3 && b[1] < q[1] + q[3] + 2 && q[1] < b[1] + b[3] + 2; });
    };
    specs.slice().sort(function (a, b) { return b.prio - a.prio; }).forEach(function (sp) {
      var p = map.latLngToContainerPoint(sp.ll), w = textW(sp.text);
      for (var i = 0; i < sp.dirs.length; i++) {
        var b = box(p, sp.dirs[i], w);
        if (!hit(b) || (sp.must && i === sp.dirs.length - 1)) {
          placed.push(b);
          var off = { right: [8, 0], left: [-8, 0], bottom: [0, 9], top: [0, -9] }[sp.dirs[i]];
          out.push(L.tooltip({ permanent: true, direction: sp.dirs[i], offset: off, className: "ty-lbl " + (sp.cls || "") })
            .setLatLng(sp.ll).setContent(sp.text).addTo(map));
          break;
        }
      }
    });
    map._tyLabels = out;
  }

  function draw(L, el, w, ref) {
    var labels = [];
    var map = L.map(el, { zoomControl: true, attributionControl: true, worldCopyJump: false, minZoom: 3, maxZoom: 9 });
    current = map;
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 9,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> 貢獻者｜颱風：中央氣象署' }).addTo(map);
    var bounds = [];
    var past = (w.past || []).map(pt).filter(Boolean);
    var now = pt(w.now) || pt((w.track || [])[0]);
    var fc = (w.track || []).filter(function (p) { return pt(p); });
    // 已發生路徑：深灰實線＋小白點
    if (past.length >= 2) L.polyline(past, { color: COLOR.past, weight: 3, opacity: 0.9 }).addTo(map);
    (w.past || []).forEach(function (q) {   // 警報期間每小時一筆，全畫會疊成一串 → 只畫氣象署的整點分析時刻 2／8／14／20 時
      var p = pt(q), hh = String(q.t || "").match(/T(\d{2})/); if (!p || (hh && +hh[1] % 6 !== 2)) return;
      L.circleMarker(p, { radius: 2.5, color: COLOR.past, weight: 1, fillColor: "#fff", fillOpacity: 1 }).addTo(map); });
    var near = now && ref && km(ref, { lat: now[0], lng: now[1] }) < FAR_KM;
    if (!near) bounds = bounds.concat(past.slice(-12));   // 已經靠近時以「接下來」為主，不為了過去的路徑把地圖縮小
    // 70% 機率範圍（先畫在底下）
    if (now && fc.length) {
      var seq = [{ lat: now[0], lng: now[1], r: 0 }].concat(fc.map(function (p) { return { lat: +p.lat, lng: +p.lng, r: num(p.r70) || 0 }; }));
      var polys = cone(seq);
      // 只填色不描邊：每段凸包各自的邊線疊在一起，中間會出現一堆虛線（nonzero＝重疊處不會挖空）
      if (polys.length) L.polygon(polys, { stroke: false, fillColor: COLOR.cone, fillOpacity: 0.28, fillRule: "nonzero" }).addTo(map);
    }
    // 預報路徑：白邊＋藍色虛線（在海上、陸上都看得清楚）
    if (fc.length) {
      var line = (now ? [now] : []).concat(fc.map(pt));
      L.polyline(line, { color: COLOR.fcCase, weight: 6, opacity: 0.9 }).addTo(map);
      L.polyline(line, { color: COLOR.fc, weight: 3, dashArray: "8 6", opacity: 1 }).addTo(map);
      var t0 = w.now && w.now.t ? Date.parse(w.now.t) : (fc[0].t ? Date.parse(fc[0].t) : null);
      fc.forEach(function (p, i) {
        var ll = pt(p), last = i === fc.length - 1;
        L.circleMarker(ll, { radius: 4, color: "#fff", weight: 1.5, fillColor: COLOR.fc, fillOpacity: 1 }).addTo(map);
        var h = (t0 && p.t) ? Math.round((Date.parse(p.t) - t0) / 3600000) : null;
        if (p.t && (near || last || (h !== null && h > 0 && h % 12 === 0)))   // 靠近台灣時每一點都標；放不下的自動不標
          labels.push({ ll: ll, text: fmtTime(p.t), dirs: ["right", "left", "top", "bottom"], prio: last ? 80 : (h % 24 === 0 ? 70 : 40) - i });
        bounds.push(ll);
      });
    }
    // 目前位置＋暴風圈
    if (now) {
      var cur = w.now || fc[0] || {};
      if (num(cur.r15)) L.circle(now, { radius: cur.r15 * 1000, color: COLOR.r15, weight: 2, dashArray: "6 5", fillColor: COLOR.r15, fillOpacity: 0.1 }).addTo(map);
      if (num(cur.r25)) L.circle(now, { radius: cur.r25 * 1000, color: COLOR.r25, weight: 2, fillColor: COLOR.r25, fillOpacity: 0.12 }).addTo(map);
      L.circleMarker(now, { radius: 7, color: "#fff", weight: 2, fillColor: COLOR.now, fillOpacity: 1 }).addTo(map);
      labels.push({ ll: now, text: "🌀 " + (w.name || "颱風") + (cur.t ? " " + fmtTime(cur.t) : ""), cls: "ty-now", dirs: ["bottom", "left", "top", "right"], prio: 90, must: true });
      bounds.push(now);
      if (num(cur.r15)) { var dl = cur.r15 / 111; bounds.push([now[0] + dl, now[1]], [now[0] - dl, now[1]]); }
    }
    // 你的位置
    if (ref && num(ref.lat) !== null) {
      var me = [ref.lat, ref.lng];
      L.circleMarker(me, { radius: 7, color: "#fff", weight: 2, fillColor: COLOR.me, fillOpacity: 1 }).addTo(map);
      labels.push({ ll: me, text: ref.name || "你的位置", cls: "ty-me", dirs: ["left", "right", "top", "bottom"], prio: 100, must: true });
      bounds.push(me);
    }
    if (bounds.length) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 7 });
    else map.setView([23.7, 120.9], 5);
    placeLabels(L, map, labels);
    map.on("zoomend", function () { placeLabels(L, map, labels); });
    return map;
  }

  // ticket：每次收掉或重畫都換號。Leaflet 是要用才下載，載好時使用者可能已經離開或換了縣市，號碼對不上就不畫
  var ticket = 0;
  function destroy() { ticket++; if (current) { try { current.remove(); } catch (e) { /* 已移除 */ } current = null; } }

  /* el：放地圖的 div；w：typhoon_status.json；ref：{lat,lng,name}（使用者所在縣市）。回傳 Promise（失敗不丟例外）。 */
  function render(el, w, ref) {
    if (!el) return Promise.resolve(false);
    var has = (w && ((w.track && w.track.length) || w.now));
    if (!has) { el.outerHTML = '<div class="tynote">目前沒有路徑資料（颱風可能剛生成或已遠離）。可用下方連結看官方即時路徑。</div>'; return Promise.resolve(false); }
    var info = el.parentNode && el.parentNode.querySelector(".tyinfo");
    if (info) info.textContent = infoText(w);
    destroy();
    var mine = ticket;
    return loadLeaflet().then(function (L) { if (mine !== ticket) return false; draw(L, el, w, ref); return true; }).catch(function () {
      el.innerHTML = '<div class="tynote">地圖載入失敗（可能沒有網路）。路徑資訊請看上方文字或下方官方連結。</div>';
      return false;
    });
  }

  root.TyMap = { render: render, destroy: destroy, current: function () { return current; }, legendHTML: legendHTML, infoText: infoText, beaufort: beaufort,
    category: category, cone: cone, hull: hull, fmtTime: fmtTime, state: state, alertOf: alertOf, approach: approach, strike: strike,
    rain24: rain24, brief: brief, cardHTML: cardHTML, ms: ms, km: km,
    kmText: kmText, whenText: whenText, alertText: alertText, nearestText: nearestText, circleText: circleText, verdict: verdict };
})(typeof window !== "undefined" ? window : this);
