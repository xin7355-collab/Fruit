#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
typhoon_core.py —— 颱風資料整理（精準務農／精準進貨共用；scripts/ 與 merchant/scripts/ 兩份必須一模一樣，測試會比對）

輸入是中央氣象署開放資料的 records：W-C0034-005 熱帶氣旋路徑、W-C0034-001 颱風警報單、O-A0002-001 雨量站。
輸出 typhoon_status.json 的颱風欄位。這裡不連網、不讀檔，方便離線測試。

踩過的坑（不要改回去）：
- 「目前活動中的熱帶氣旋」資料集，颱風消散後常常不會拿掉：查帕卡最後一報是 2026-11-11 14 時，43 天後還在清單裡，
  App 一直顯示「追蹤中」、畫它的路徑。活動中的颱風每 3～6 小時就有一報 → 最後一報超過 TY_STALE_H 小時就當作已結束。
- 抓不到資料不等於沒有颱風：以前 API 一失敗就寫成「沒有颱風」。現在沿用上一次的，ty_updated 停在上次成功的時間，
  前端看得出資料多舊、會說「不能確定」。
- 預報點隔 6～24 小時一個，只看點會把「暴風圈到達」算晚：拿 2026-10 薔琵的實際路徑算，最多晚 9 小時 → 每小時內插。
- 警報單的 expires 是「下一報預計發布的時間」，不是警報結束：平台或排程晚一點就會被當成沒有警報 → 多等幾小時。
"""
import math
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=8))
TY_STALE_H = 24       # 最後一報超過這麼久沒更新＝已減弱或消散
PAST_HOURS = 120      # 已發生路徑只留最近 5 天（地圖不用畫到 10 天前生成的地方，檔案也小）
ALERT_GRACE_H = 6     # 警報單過了「下一報時間」還沒收到新的，再等這麼久才當作失效（警報期間每 3 小時一報）
COUNTIES = ("基隆市", "台北市", "新北市", "桃園市", "新竹市", "新竹縣", "苗栗縣", "台中市", "彰化縣", "南投縣", "雲林縣",
            "嘉義市", "嘉義縣", "台南市", "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "台東縣", "澎湖縣", "金門縣", "連江縣")
# 沒有颱風時的欄位（也是「這次沒抓到、上次的又太舊」時的安全狀態）
NO_TYPHOON = {"active": False, "tracking": False, "departing": False, "name": None, "warning": None,
              "land_warning": False, "invade_prob": None, "eta_iso": None, "eta_text": None, "min_dist_km": None,
              "forecast_gust_ms": None, "track": None, "past": None, "now": None, "others": [], "ended": None}


# ───────────────────────── 小工具 ─────────────────────────
def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def parse_time(s):
    for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            dt = datetime.strptime(str(s or ""), fmt)
            return dt if dt.tzinfo else dt.replace(tzinfo=TZ)
        except ValueError:
            continue
    return None


def haversine_km(lat1, lng1, lat2, lng2):
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def _iso(t):
    return t.isoformat() if t else None


def _list(x):
    """氣象署的欄位只有一筆時會直接給物件、不給陣列。"""
    return x if isinstance(x, list) else [x] if isinstance(x, dict) else []


def _radius(circle):
    """暴風半徑（公里）。多半是一個數字；若各象限分開給，取最大的（寧可高估，不可漏報）。"""
    r = circle.get("Radius") if isinstance(circle, dict) else None
    if isinstance(r, list):
        vals = [num(x.get("value") if isinstance(x, dict) else x) for x in r]
        return max([v for v in vals if v is not None], default=0.0)
    return num(r) or 0.0


# ───────────────────────── 路徑 ─────────────────────────
def cyclones(path_records):
    """records.TropicalCyclones.TropicalCyclone[]（只有一個時是物件）。"""
    if not isinstance(path_records, dict):
        return []
    cont = path_records.get("TropicalCyclones") or path_records.get("tropicalCyclones") or {}
    return _list(cont.get("TropicalCyclone") or cont.get("tropicalCyclone")) if isinstance(cont, dict) else []


def forecast_track(tc):
    """預報點：InitialTime＋ForecastHour 為時間，Circle15ms／25ms 為 7／10 級暴風半徑，70% 機率半徑為位置誤差範圍。"""
    fd = tc.get("ForecastData") or tc.get("forecastData") or {}
    out = []
    for fx in _list((fd.get("Fix") or fd.get("fix")) if isinstance(fd, dict) else None):
        lat, lng = num(fx.get("CoordinateLatitude")), num(fx.get("CoordinateLongitude"))
        if lat is None or lng is None:
            continue
        dt, fh = parse_time(fx.get("InitialTime")), num(fx.get("ForecastHour"))
        out.append({"t": dt + timedelta(hours=fh) if (dt and fh is not None) else dt, "init": dt, "lat": lat, "lng": lng,
                    "r15": _radius(fx.get("Circle15ms")), "r25": _radius(fx.get("Circle25ms")),
                    "r70": num(fx.get("Radius70PercentProbability")) or 0.0,
                    "wind": num(fx.get("MaxWindSpeed")), "gust": num(fx.get("MaxGustSpeed"))})
    return out


def analysis_track(tc):
    """已發生的位置（依時間排序）；最後一筆＝最新一報：位置、強度、暴風半徑、移動方向速度。"""
    ad = tc.get("AnalysisData") or tc.get("analysisData") or {}
    out = []
    for fx in _list((ad.get("Fix") or ad.get("fix")) if isinstance(ad, dict) else None):
        lat, lng = num(fx.get("CoordinateLatitude")), num(fx.get("CoordinateLongitude"))
        t = parse_time(fx.get("DateTime") or fx.get("FixTime"))
        if lat is None or lng is None or not t:
            continue
        out.append({"t": t, "lat": lat, "lng": lng, "wind": num(fx.get("MaxWindSpeed")), "gust": num(fx.get("MaxGustSpeed")),
                    "pres": num(fx.get("Pressure")), "r15": _radius(fx.get("Circle15ms")), "r25": _radius(fx.get("Circle25ms")),
                    "r70": 0.0, "dir": fx.get("MovingDirection"), "spd": num(fx.get("MovingSpeed"))})
    out.sort(key=lambda x: x["t"])
    return out


def cyclone_name(tc):
    """還沒命名的只有編號：不能叫它「颱風」（強度還不到）。"""
    no = tc.get("CwaTdNo")
    return tc.get("CwaTyphoonName") or tc.get("TyphoonName") or (f"熱帶性低氣壓 TD{no}" if no else "熱帶性低氣壓")


def last_report(tc):
    """最新一報的時間（沒有分析位置就看預報的起算時間）；都沒有回 None。"""
    a = analysis_track(tc)
    if a:
        return a[-1]["t"]
    return max([p["init"] for p in forecast_track(tc) if p["init"]], default=None)


def is_over(tc, now):
    """最後一報太久沒更新＝已減弱或消散。沒有時間可判斷的不算結束（寧可多顯示，不可漏掉）。"""
    t = last_report(tc)
    return bool(t) and now - t > timedelta(hours=TY_STALE_H)


def dense(points, now):
    """從 now 起每小時內插一點（位置、暴風半徑都用直線），原本的預報點也保留；第一點剛好是 now 那一刻。
    now 已經超過最後一個預報點時只剩最後那點。缺時間的點沒辦法內插，原樣放回。"""
    pts = sorted([p for p in points if p.get("t")], key=lambda p: p["t"])
    if not pts:
        return list(points)
    start, end = min(max(now, pts[0]["t"]), pts[-1]["t"]), pts[-1]["t"]
    times = {start, end} | {p["t"] for p in pts if p["t"] > start}
    times |= {start + timedelta(hours=h) for h in range(1, int((end - start).total_seconds() // 3600) + 1)}
    out, i = [], 0
    for t in sorted(times):
        while i + 1 < len(pts) - 1 and pts[i + 1]["t"] <= t:
            i += 1
        a, b = pts[i], pts[min(i + 1, len(pts) - 1)]
        span = (b["t"] - a["t"]).total_seconds()
        k = min(1.0, (t - a["t"]).total_seconds() / span) if span > 0 else 0.0
        out.append({"t": t, "gust": (b if k > 0.5 else a).get("gust"),
                    **{f: a[f] + (b[f] - a[f]) * k for f in ("lat", "lng", "r15", "r25")}})
    return out


def _evaluate(tc, now, ref_lat, ref_lng):
    """一個熱帶氣旋對參考點的影響：侵襲機率（依暴風圈涵蓋推估，不是官方機率）、到達時間、最近距離。"""
    past, track = analysis_track(tc), forecast_track(tc)
    cur = past[-1] if past else None
    ahead = dense(([cur] if cur else []) + track, now)      # 只看現在以後：已經過去的最近點沒有用
    if not ahead:
        return None
    prob, eta, gust = 0.0, None, None
    dists = [haversine_km(ref_lat, ref_lng, p["lat"], p["lng"]) for p in ahead]
    for p, d in zip(ahead, dists):
        r15 = p["r15"]
        if r15 and d <= r15 and eta is None and p.get("t"):
            eta, gust = p["t"], p.get("gust")
        prob = max(prob, 0.9 if p["r25"] and d <= p["r25"] else 0.65 if r15 and d <= r15 else
                   0.35 if r15 and d <= r15 + 100 else 0.12 if r15 and d <= r15 + 300 else 0.0)
    min_dist = min(dists)
    if prob == 0.0 and min_dist < 400:      # 暴風圈碰不到時只給極小的「接近度」（不足以觸發搶收，僅供顯示）
        prob = round(0.12 * (1 - min_dist / 400), 2)
    hours = round((eta - now).total_seconds() / 3600) if eta else None
    pt = lambda p: {"t": _iso(p["t"]), "lat": round(p["lat"], 3), "lng": round(p["lng"], 3), "r15": round(p["r15"]),
                    "r25": round(p["r25"]), "r70": round(p["r70"]), "wind": p["wind"], "gust": p["gust"]}
    return {"name": cyclone_name(tc), "min_dist": round(min_dist), "invade_prob": round(prob, 2), "gust": gust,
            "eta_iso": _iso(eta), "eta_text": None if eta is None else "已在暴風圈內" if hours <= 0 else f"約 {hours} 小時後",
            # 接近還是遠離：從現在起最近的點就是現在、之後越來越遠＝正在遠離（修正「離開後仍顯示接近中」）
            "departing": len(dists) >= 2 and dists.index(min_dist) == 0 and dists[-1] > dists[0] + 5,
            "track": [pt(p) for p in track],
            "past": [{"t": _iso(x["t"]), "lat": round(x["lat"], 2), "lng": round(x["lng"], 2), "wind": x["wind"]}
                     for x in ([x for x in past if x["t"] >= now - timedelta(hours=PAST_HOURS)] or past[-1:])],
            "now": {"t": _iso(cur["t"]), "lat": round(cur["lat"], 2), "lng": round(cur["lng"], 2), "wind": cur["wind"],
                    "gust": cur["gust"], "pres": cur["pres"], "r15": round(cur["r15"]), "r25": round(cur["r25"]),
                    "dir": cur["dir"], "spd": cur["spd"]} if cur else None}


def eval_typhoon(path_records, now, ref_lat, ref_lng):
    """活動中的熱帶氣旋裡，對參考點威脅最大的那一個（其他的放 others）；沒有活動中的回 None。"""
    cands = [c for c in (_evaluate(tc, now, ref_lat, ref_lng) for tc in cyclones(path_records) if not is_over(tc, now)) if c]
    if not cands:
        return None
    cands.sort(key=lambda c: (-c["invade_prob"], c["min_dist"]))
    best = cands[0]
    best["others"] = [{"name": c["name"], **{k: (c["now"] or c["track"][0])[k] for k in ("t", "lat", "lng", "wind")}} for c in cands[1:]]
    return best


def last_ended(path_records, now):
    """清單裡最近結束的那一個：讓前端能說明「資料裡的查帕卡已經結束」，不是默默消失。"""
    over = [(last_report(tc), cyclone_name(tc)) for tc in cyclones(path_records) if is_over(tc, now)]
    return {"name": max(over)[1], "t": _iso(max(over)[0])} if over else None


# ───────────────────────── 官方警報單 ─────────────────────────
def parse_alert(warn_records, now):
    """颱風警報單。None＝沒拿到（不能說「沒有警報」）；{"text": None}＝確定目前沒有；
    {"text": "海上陸上颱風警報", "name", "land": [縣市], "sea": [海域], "issued", "next"}＝生效中。"""
    if not isinstance(warn_records, dict):
        return None
    for info in _list(warn_records.get("info")):
        text = str(info.get("headline") or "")
        exp = parse_time(info.get("expires"))
        if not text or "解除" in text or (exp and now - exp > timedelta(hours=ALERT_GRACE_H)):
            continue
        areas = [str(a.get("areaDesc") or "").replace("臺", "台") for a in _list(info.get("area"))]
        land = [c for c in COUNTIES if any(a.startswith(c) for a in areas)]
        desc = info.get("description") if isinstance(info.get("description"), dict) else {}
        name = next((s.get("cwa_typhoon_name") for t in _list(desc.get("typhoon-info")) for s in _list(t.get("section"))
                     if s.get("cwa_typhoon_name")), None)
        return {"text": text, "name": name, "land": land, "sea": [a for a in areas if a and not a.startswith(COUNTIES)],
                "issued": _iso(parse_time(info.get("effective") or info.get("onset"))), "next": _iso(exp)}
    return {"text": None}


def alert_covers(alert, county):
    """這個縣市在不在陸上警戒範圍。警報寫了「陸上」卻讀不到縣市（格式變了）時當作有（寧可多提醒）。"""
    if not alert or "陸上" not in (alert.get("text") or ""):
        return False
    return county in alert["land"] if alert.get("land") else True


def _keep_alert(alert, now):
    """這次沒抓到警報單：上一次確定生效的還在時效內就沿用；其他情況回 None（不知道）。"""
    nxt = parse_time((alert or {}).get("next"))
    return alert if nxt and now - nxt <= timedelta(hours=ALERT_GRACE_H) else None


# ───────────────────────── 組成狀態檔 ─────────────────────────
def typhoon_fields(path_records, warn_records, now, prev=None, *, ref, county, far_km=None):
    """typhoon_status.json 的颱風欄位。path_records／warn_records 為 None＝這次沒抓到；prev＝上一次的狀態檔。
    active／tracking／eta 以 ref（雲林）為準，供搶收與推播用；使用者自己縣市的數字由前端用 track 重新算。
    far_km：最近距離超過這麼遠、或正在遠離就不追蹤（務農 600）；None＝只要有活動中的就追蹤（進貨）。"""
    prev = prev or {}
    alert = parse_alert(warn_records, now) or _keep_alert(prev.get("alert"), now)
    listed = cyclones(path_records)
    broken = bool(listed) and not any(last_report(tc) or forecast_track(tc) for tc in listed)   # 有給資料卻一筆都讀不懂
    if path_records is None or broken:
        return _carry_over(prev, now, alert)
    out = {**NO_TYPHOON, "ty_updated": now.strftime("%Y-%m-%d %H:%M"), "alert": alert}
    typ = eval_typhoon(path_records, now, *ref)
    land = alert_covers(alert, county)
    if not typ:
        out["ended"] = last_ended(path_records, now)
        if alert and alert.get("text"):      # 路徑還沒進來、警報已經發了：以警報為準（陸上警報＝暴風圈 18 小時內會碰到陸地，跟「會碰到」同一級）
            out.update(active=land, tracking=not land, name=alert.get("name") or "颱風", warning=alert["text"], land_warning=land,
                       invade_prob=0.65 if land else None)
        return out
    departing = typ["departing"]
    threatening = land or (typ["invade_prob"] >= 0.10 and not departing)
    far = far_km is not None and (typ["min_dist"] > far_km or departing)
    out.update(active=threatening, tracking=not threatening and not far, departing=departing, name=typ["name"], land_warning=land,
               warning=alert["text"] if land else "颱風遠離中" if departing else "颱風接近中" if threatening else "追蹤中，暫無直接威脅",
               invade_prob=typ["invade_prob"], eta_iso=typ["eta_iso"], eta_text=typ["eta_text"] or "追蹤中",
               min_dist_km=typ["min_dist"], forecast_gust_ms=typ["gust"], track=typ["track"], past=typ["past"], now=typ["now"],
               others=typ["others"])
    return out


def _carry_over(prev, now, alert):
    """這次沒抓到颱風資料：沿用上一次的，ty_updated 不動（前端據此說「資料停在幾點」）。
    上次那一報已經超過 TY_STALE_H 就不再沿用：不能拿舊颱風繼續催人搶收。"""
    out = {**NO_TYPHOON, "ty_updated": prev.get("ty_updated") or prev.get("updated"), "alert": alert}
    t = parse_time((prev.get("now") or (prev.get("track") or [{}])[0] or {}).get("t"))
    if t and now - t <= timedelta(hours=TY_STALE_H):
        out.update({k: prev.get(k, v) for k, v in NO_TYPHOON.items()})
    return out


# ───────────────────────── 雨量 ─────────────────────────
def rain_by_county(rain_records):
    """各縣市「過去 24 小時雨下最多的測站」毫米數。負值是儀器故障代碼，不是雨量。"""
    out = {}
    for st in _list((rain_records or {}).get("Station") if isinstance(rain_records, dict) else None):
        county = str((st.get("GeoInfo") or {}).get("CountyName") or "").replace("臺", "台")
        mm = num(((st.get("RainfallElement") or {}).get("Past24hr") or {}).get("Precipitation"))
        if county and mm is not None and mm >= 0:
            out[county] = max(out.get(county, 0.0), mm)
    return out
