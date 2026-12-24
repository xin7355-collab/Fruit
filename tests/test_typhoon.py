"""typhoon_core.py（兩支 App 共用）：結束的颱風不再當成現況、抓不到不寫成「沒有颱風」、暴風圈到達時間要內插、官方警報單。
資料是中央氣象署 2026 年的實際回應（tests/fixtures/cwa_typhoon_2026.json），不連網。

瀏覽器測試用的 tests/e2e/fixtures/typhoon_status_*.json 由這裡的真實資料產生；改了後端欄位後用
  UPDATE_FIXTURES=1 python -m pytest -q tests/test_typhoon.py
重新產生（沒重產會被 test_e2e_fixtures_up_to_date 擋下來）。"""
import copy
import importlib.util
import json
import os
import sys
from datetime import datetime, timedelta

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APPS = {"farmer": os.path.join(ROOT, "scripts"), "merchant": os.path.join(ROOT, "merchant", "scripts")}
sys.path.insert(0, APPS["farmer"])
import typhoon_core as tc  # noqa: E402

with open(os.path.join(ROOT, "tests", "fixtures", "cwa_typhoon_2026.json"), encoding="utf-8") as f:
    REAL = json.load(f)
YUNLIN, HUALIEN = (23.79, 120.44), (23.987, 121.601)
T = datetime.fromisoformat
CEMPAKA_LAST = T("2026-11-11T14:00:00+08:00")


def rec(*cyclones):
    """組成 API 的樣子：只有一個時是物件、不是陣列。"""
    return {"TropicalCyclones": {"TropicalCyclone": cyclones[0] if len(cyclones) == 1 else list(cyclones)}}


def replay(name, now, step_h=6):
    """回到 now 那一刻：之後的實際觀測位置當作預報點（氣象署的預報點是 6～24 小時一個）。"""
    t = copy.deepcopy(REAL[name])
    fx = t["AnalysisData"]["Fix"]
    past, fut = [f for f in fx if T(f["DateTime"]) <= now], [f for f in fx if T(f["DateTime"]) > now]
    t0 = T(past[-1]["DateTime"])
    hours = lambda f: round((T(f["DateTime"]) - t0).total_seconds() / 3600)
    t["AnalysisData"]["Fix"] = past
    t["ForecastData"]["Fix"] = [{**{k: v for k, v in f.items() if k != "DateTime"}, "InitialTime": past[-1]["DateTime"],
                                 "ForecastHour": str(hours(f)), "Radius70PercentProbability": str(20 + 3 * hours(f))}
                                for f in fut if hours(f) % step_h == 0]
    return t


def alert(headline="海上陸上颱風警報", areas=("臺中市", "雲林縣", "臺灣北部海面"), expires="2026-10-23T11:30:00+08:00"):
    a = copy.deepcopy(REAL["alert_end"])
    a["info"][0].update(headline=headline, expires=expires, effective="2026-10-23T08:30:00+08:00",
                        area=[{"areaDesc": x} for x in areas])
    return a


def fields(path, now, warn={}, prev=None, far_km=None):
    return tc.typhoon_fields(path, warn, now, prev, ref=YUNLIN, county="雲林縣", far_km=far_km)


def test_two_copies_identical():
    a, b = (open(os.path.join(p, "typhoon_core.py"), encoding="utf-8").read() for p in APPS.values())
    assert a == b, "scripts/ 與 merchant/scripts/ 的 typhoon_core.py 必須一樣"


# ───────────────────────── 結束的颱風 ─────────────────────────
@pytest.mark.parametrize("far_km", [None, 600])
def test_ended_typhoon_not_shown(far_km):
    """2026-12-25 使用者回報：查帕卡最後一報是 11/11，43 天後 App 還寫「追蹤中」。"""
    f = fields(rec(REAL["cempaka"]), T("2026-12-25T00:28:00+08:00"), far_km=far_km)
    assert (f["active"], f["tracking"], f["name"], f["now"], f["track"]) == (False, False, None, None, None)
    assert f["ended"] == {"name": "查帕卡", "t": "2026-11-11T14:00:00+08:00"}, "要能說明是哪一顆、什麼時候結束，不是默默消失"
    assert f["ty_updated"] == "2026-12-25 00:28"


def test_stale_boundary_24h():
    for h, shown in ((23.9, True), (24.1, False)):
        f = fields(rec(REAL["cempaka"]), CEMPAKA_LAST + timedelta(hours=h))
        assert (f["name"] == "查帕卡") is shown, f"最後一報 {h} 小時後"
    now = CEMPAKA_LAST + timedelta(hours=3)
    assert fields(rec(REAL["cempaka"]), now)["tracking"] is True, "進貨：只要還在活動就追蹤"
    assert fields(rec(REAL["cempaka"]), now, far_km=600)["tracking"] is False, "務農：2948 公里外不追蹤"


def test_dissipated_near_taiwan_does_not_stay_active_forever():
    """颱風若在台灣附近消散，舊程式會永遠停在「颱風接近中」（搶收模式、LINE 推播跟著一直開）。"""
    t = replay("champi", T("2026-10-23T14:00:00+08:00"))
    assert fields(rec(t), T("2026-10-23T15:00:00+08:00"))["active"] is True
    f = fields(rec(t), T("2026-10-27T15:00:00+08:00"))
    assert f["active"] is False and f["tracking"] is False and f["ended"]["name"] == "薔琵"


def test_several_cyclones():
    now = T("2026-11-11T16:00:00+08:00")
    near = copy.deepcopy(REAL["cempaka"])
    near.update(CwaTyphoonName="近的", CwaTdNo="36")
    for part in ("AnalysisData", "ForecastData"):
        for x in near[part]["Fix"]:
            x["CoordinateLongitude"] = str(float(x["CoordinateLongitude"]) - 25)
    f = fields(rec(REAL["infa"], REAL["cempaka"], near), now)          # 煙花最後一報 10/31：已結束
    assert f["name"] == "近的" and [o["name"] for o in f["others"]] == ["查帕卡"] and f["ended"] is None
    assert {"t", "lat", "lng", "wind"} <= set(f["others"][0])


def test_unknown_report_time_is_kept():
    """沒有時間可判斷新舊時寧可顯示（漏掉真的颱風比多顯示嚴重）。"""
    t = {"CwaTyphoonName": "無時間", "ForecastData": {"Fix": {"CoordinateLatitude": "23", "CoordinateLongitude": "123"}}}
    assert fields(rec(t), T("2026-12-25T00:00:00+08:00"))["name"] == "無時間"


def test_unnamed_depression_and_quadrant_radius():
    t = copy.deepcopy(REAL["cempaka"])
    t.pop("CwaTyphoonName"), t.pop("TyphoonName")
    t["AnalysisData"]["Fix"][-1]["Circle15ms"] = {"Radius": [{"value": "100", "dir": "NE"}, {"value": "180", "dir": "SE"}]}
    f = fields(rec(t), CEMPAKA_LAST + timedelta(hours=1))
    assert f["name"] == "熱帶性低氣壓 TD35", "還沒命名的不能叫「颱風」"
    assert f["now"]["r15"] == 180, "各象限分開給時取最大的"


# ───────────────────────── 抓不到資料 ─────────────────────────
def test_fetch_failure_keeps_last_known():
    t1, t2 = T("2026-10-23T15:00:00+08:00"), T("2026-10-23T18:00:00+08:00")
    good = fields(rec(replay("champi", T("2026-10-23T14:00:00+08:00"))), t1, warn=alert(expires="2026-10-23T17:30:00+08:00"))
    f = fields(None, t2, warn=None, prev=good)
    assert f["name"] == "薔琵" and f["active"] is True and f["track"] == good["track"]
    assert f["ty_updated"] == "2026-10-23 15:00", "資料時間要停在上次成功的時候，前端才知道多舊"
    assert f["alert"]["text"] == "海上陸上颱風警報"
    old = fields(None, t1 + timedelta(hours=40), warn=None, prev=good)
    assert old["active"] is False and old["name"] is None and old["alert"] is None, "太舊的颱風不能繼續催人搶收"
    assert old["ty_updated"] == "2026-10-23 15:00", "也不能變成「剛剛查過、沒有颱風」"


def test_never_fetched_is_unknown():
    f = fields(None, T("2026-12-25T00:00:00+08:00"), warn=None)
    assert f["ty_updated"] is None and f["alert"] is None and f["active"] is False


def test_unparsable_is_failure_not_clear():
    """氣象署有給資料、但欄位改名一筆都讀不懂：是我們壞了，不能寫成沒有颱風。"""
    prev = {"ty_updated": "2026-12-24 20:00"}
    f = fields(rec({"CwaTyphoonName": "新格式", "Analysis": []}), T("2026-12-25T00:00:00+08:00"), prev=prev)
    assert f["ty_updated"] == "2026-12-24 20:00"


@pytest.mark.parametrize("empty", [{}, {"TropicalCyclones": None}, {"TropicalCyclones": {"TropicalCyclone": []}}])
def test_really_none(empty):
    f = fields(empty, T("2026-12-25T00:00:00+08:00"))
    assert f["ty_updated"] == "2026-12-25 00:00" and f["name"] is None and f["ended"] is None and f["alert"] == {"text": None}


# ───────────────────────── 官方警報單 ─────────────────────────
def test_alert_areas_and_grace():
    a = tc.parse_alert(alert(), T("2026-10-23T09:00:00+08:00"))
    assert a["land"] == ["台中市", "雲林縣"] and a["sea"] == ["台灣北部海面"] and a["name"] == "薔琵"
    assert tc.alert_covers(a, "台中市") and not tc.alert_covers(a, "花蓮縣")
    assert tc.parse_alert(alert(), T("2026-10-23T14:00:00+08:00"))["text"], "過了下一報時間 2.5 小時：多半是還沒更新，警報仍算有效"
    assert tc.parse_alert(alert(), T("2026-10-24T14:00:00+08:00")) == {"text": None}
    assert tc.parse_alert(REAL["alert_end"], T("2026-10-24T20:35:00+08:00")) == {"text": None}, "解除就是沒有"
    assert tc.parse_alert(None, T("2026-10-24T20:35:00+08:00")) is None, "沒拿到資料不能說沒有警報"


def test_alert_drives_status():
    now = T("2026-10-23T09:00:00+08:00")
    path = rec(replay("champi", T("2026-10-23T08:00:00+08:00")))
    f = fields(path, now, warn=alert())
    assert f["land_warning"] is True and f["active"] is True and f["warning"] == "海上陸上颱風警報"
    sea = fields(path, now, warn=alert("海上颱風警報", ("臺灣東南部海面",)))
    assert sea["land_warning"] is False and sea["alert"]["text"] == "海上颱風警報"
    other = fields(path, now, warn=alert(areas=("花蓮縣", "臺東縣")))
    assert other["land_warning"] is False and other["alert"]["land"] == ["花蓮縣", "台東縣"]
    unread = fields(path, now, warn=alert(areas=()))
    assert unread["land_warning"] is True, "寫了陸上警報卻讀不到縣市：寧可多提醒"
    nopath = fields({}, now, warn=alert())
    assert nopath["active"] is True and nopath["name"] == "薔琵", "路徑還沒進來、警報已發布：以警報為準"
    assert nopath["invade_prob"] == 0.65, "在陸上警報範圍內不可以是 0%"


# ───────────────────────── 到達時間與距離 ─────────────────────────
def truth(ref, now):
    """用每 3 小時一筆的實際觀測，直接算暴風圈第一次碰到 ref 的時間（內插到 10 分鐘）。"""
    pts = [p for p in tc.analysis_track(REAL["champi"])]
    t = now
    while t < pts[-1]["t"]:
        p = tc.dense(pts, t)[0]
        if p["r15"] and tc.haversine_km(*ref, p["lat"], p["lng"]) <= p["r15"]:
            return t
        t += timedelta(minutes=10)


@pytest.mark.parametrize("issue", ["2026-10-21T14", "2026-10-21T20", "2026-10-22T02", "2026-10-22T08"])
@pytest.mark.parametrize("ref", [YUNLIN, HUALIEN])
def test_arrival_not_late(issue, ref):
    """只看預報點（隔 12～24 小時）會把暴風圈到達算晚，最多晚 9 小時 → 內插後誤差要在 1.5 小時內。"""
    now = T(issue + ":00:00+08:00")
    e = tc.eval_typhoon(rec(replay("champi", now, step_h=12)), now, *ref)
    late = (T(e["eta_iso"]) - truth(ref, now)).total_seconds() / 3600
    assert -4 <= late <= 1.5, f"晚了 {late:.1f} 小時"


def test_pass_between_two_forecast_points():
    """兩個預報點都離很遠、中間正好從頭上掃過：只看點會完全漏掉。"""
    now = T("2026-10-22T08:00:00+08:00")
    fx = lambda h, lng: {"InitialTime": now.isoformat(), "ForecastHour": str(h), "CoordinateLatitude": "23.8",
                         "CoordinateLongitude": str(lng), "MaxWindSpeed": "40", "Circle15ms": {"Radius": "200"}}
    e = tc.eval_typhoon(rec({"CwaTyphoonName": "快", "ForecastData": {"Fix": [fx(6, 126), fx(30, 114)]}}), now, *YUNLIN)
    assert e["min_dist"] < 30 and e["invade_prob"] >= 0.65 and "小時後" in e["eta_text"]


def test_already_inside_and_departing():
    now = T("2026-10-23T14:00:00+08:00")
    e = tc.eval_typhoon(rec(replay("champi", now)), now, *HUALIEN)
    assert e["eta_text"] == "已在暴風圈內" and T(e["eta_iso"]) == now
    now = T("2026-10-24T20:00:00+08:00")
    assert tc.eval_typhoon(rec(REAL["champi"]), now, *YUNLIN)["departing"] is True


def test_past_now_and_70_percent_radius():
    """已發生路徑只留最近 5 天；目前位置＝最後一筆分析；預報點帶 70% 機率半徑（地圖的誤差範圍）。"""
    t = copy.deepcopy(REAL["infa"])
    t["AnalysisData"]["Fix"].insert(0, {**t["AnalysisData"]["Fix"][0], "DateTime": "2026-10-20T08:00:00+08:00"})
    e = tc.eval_typhoon(rec(t), T("2026-10-31T17:00:00+08:00"), *YUNLIN)
    assert e["past"][0]["t"][:10] == "2026-10-26" and e["past"][-1]["t"][:13] == "2026-10-31T14"
    assert (e["now"]["lat"], e["now"]["r15"], e["now"]["r25"], e["now"]["dir"], e["now"]["pres"]) == (22.2, 220, 70, "N", 940.0)
    assert e["track"][0]["r70"] == 30 and e["track"][0]["wind"] == 45.0


def test_no_harvest_push_inside_storm():
    """暴風圈來之前可以催搶收；已經在暴風圈裡就不行（LINE 推播只送 HARVEST_NOW／HARVEST_ADVISED）。"""
    import build_advisory as ba
    field = {"field_id": "A1", "crop": "小白菜", "planting_date": "2026-09-25", "flood_potential_level": 5, "area_ha": 0.2}
    ty = {"active": True, "invade_prob": 0.9, "rain_24h_mm": 260, "forecast_gust_ms": 45}
    now = T("2026-10-23T14:00:00+08:00")
    before, _ = ba.decide(field, {**ty, "eta_iso": "2026-10-23T20:00:00+08:00"}, now)
    assert before["decision"] == "HARVEST_NOW"
    inside, _ = ba.decide(field, {**ty, "eta_iso": now.isoformat()}, now)
    assert inside["decision"] == "WATCH" and any("先不要下田" in r for r in inside["reasons"])


# ───────────────────────── 雨量 ─────────────────────────
def test_rain_by_county():
    st = lambda c, mm: {"GeoInfo": {"CountyName": c}, "RainfallElement": {"Past24hr": {"Precipitation": mm}}}
    r = tc.rain_by_county({"Station": [st("臺中市", "12.5"), st("臺中市", "80.0"), st("雲林縣", "3.0"), st("花蓮縣", "-998.0"), st("", "9")]})
    assert r == {"台中市": 80.0, "雲林縣": 3.0}
    assert tc.rain_by_county(None) == {}


# ───────────────────────── 整支 fetch_cwa.py（兩支 App） ─────────────────────────
@pytest.fixture(params=["farmer", "merchant"])
def app(request, monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(APPS[request.param])
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CWA_API_KEY", "CWA-TEST-0000-FAKE")   # 假金鑰  # guardrails: ignore
    spec = importlib.util.spec_from_file_location("fc_" + request.param, os.path.join(APPS[request.param], "fetch_cwa.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.APP, mod.DATA = request.param, {}
    monkeypatch.setattr(mod, "cwa_get", lambda did, **k: mod.DATA.get(did))
    return mod


def run(app, now, **data):
    app.DATA = {"W-C0034-005": data.get("path"), "W-C0034-001": data.get("warn"), "O-A0002-001": data.get("rain")}
    app.main(T(now))
    return json.load(open("typhoon_status.json", encoding="utf-8"))


def test_main_end_to_end(app, capsys):
    rain = {"Station": [{"GeoInfo": {"CountyName": "臺中市"}, "RainfallElement": {"Past24hr": {"Precipitation": "7.5"}}}]}
    s = run(app, "2026-12-25T00:28:00+08:00", path=rec(REAL["cempaka"]), warn=REAL["alert_end"], rain=rain)
    assert (s["active"], s["tracking"], s["name"], s["ended"]["name"]) == (False, False, None, "查帕卡")
    assert s["rain24_by_county"] == {"台中市": 7.5}
    assert not [e for e in json.load(open("weather_events.json", encoding="utf-8")) if e["type"] == "typhoon"], "K 線不能標上早就結束的颱風"
    on = run(app, "2026-10-23T09:00:00+08:00", path=rec(replay("champi", T("2026-10-23T08:00:00+08:00"))), warn=alert())
    assert on["active"] is True and on["land_warning"] is True and on["updated"] == on["ty_updated"] == "2026-10-23 09:00"
    capsys.readouterr()
    lost = run(app, "2026-10-23T12:00:00+08:00", path=None, warn=None)
    assert lost["active"] is True and lost["updated"] == "2026-10-23 12:00" and lost["ty_updated"] == "2026-10-23 09:00"
    assert "::warning::" in capsys.readouterr().out, "抓不到要在 Actions 看得到"


def test_main_without_key(app, monkeypatch):
    json.dump({"active": True, "name": "舊的", "updated": "2026-10-23 09:00"}, open("typhoon_status.json", "w"))
    monkeypatch.delenv("CWA_API_KEY")
    s = run(app, "2026-10-23T12:00:00+08:00")
    assert s["active"] is False and s["ty_updated"] is None, "沒設定金鑰：安全狀態，但也不能說成「查過、沒有颱風」"


# ───────────────────────── 瀏覽器測試用的狀態檔 ─────────────────────────
E2E = {  # 檔名 → (路徑資料, 現在, 警報單)
    "infa": (lambda: rec(REAL["infa"]), "2026-10-31T17:00:00+08:00", lambda: REAL["alert_end"]),
    "champi": (lambda: rec(replay("champi", T("2026-10-23T08:00:00+08:00"))), "2026-10-23T09:00:00+08:00",
               lambda: alert(areas=[a["areaDesc"] for a in REAL["alert_end"]["info"][0]["area"]] + ["臺灣北部海面", "巴士海峽"])),
    "ended": (lambda: rec(REAL["cempaka"]), "2026-12-25T00:28:00+08:00", lambda: REAL["alert_end"]),
}


@pytest.mark.parametrize("name", E2E)
def test_e2e_fixtures_up_to_date(name):
    path, now, warn = E2E[name]
    f = {"updated": T(now).strftime("%Y-%m-%d %H:%M"), "source": "測試資料：氣象署實際回應，由 tests/test_typhoon.py 產生",
         **fields(path(), T(now), warn=warn()), "rain_24h_mm": 12.0, "rain_1h_mm": 0.0, "rain": {},
         "rain24_by_county": {"台中市": 8.5, "雲林縣": 12.0, "花蓮縣": 96.0}}
    p = os.path.join(ROOT, "tests", "e2e", "fixtures", f"typhoon_status_{name}.json")
    if os.environ.get("UPDATE_FIXTURES"):
        with open(p, "w", encoding="utf-8") as fh:
            json.dump(f, fh, ensure_ascii=False, indent=1)
    with open(p, encoding="utf-8") as fh:
        assert json.load(fh) == json.loads(json.dumps(f)), "後端欄位改了：用 UPDATE_FIXTURES=1 重新產生"
