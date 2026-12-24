"""手機直接補行情（live.js）算出來的數字，必須跟後端 price_core.py 一樣——同一天的價格不能因為是手機抓的還是後端抓的就不同。
用大量隨機的原始成交（格式照農業部 API）＋repo 裡的真實行情比對。不連網；需要 node（CI 的 ubuntu 有內建）。"""
import json
import os
import random
import shutil
import subprocess
import sys
from datetime import date, timedelta

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import fetch_prices as fp  # noqa: E402
import price_core as pc  # noqa: E402

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="沒有 node")
NAMES = [("N04", "甘藍-初秋"), ("N04", "甘藍-改良種"), ("N04", "甘藍-進口"), ("N04", "南瓜-栗子 小黑"), ("N04", "南瓜-木瓜形"),
         ("N04", "九層塔"), ("N04", "花椰菜-青梗"), ("N04", "其他"), ("N04", "其他-海菜"), ("N04", "其它"), ("N04", "芽菜類 綠豆芽"),
         ("N05", "番石榴-珍珠芭"), ("N05", "番石榴-其他"), ("N05", "香蕉"), ("N05", "香蕉-芭蕉"), ("N05", "蘋果-富士進口"),
         ("N05", "蘋果-五爪進口"), ("N05", "草莓（豐香）"), ("N05", "草莓-進口"), ("N05", "小番茄-聖女"), ("N05", "柚子-"),
         ("N06", "玫瑰-紅"), ("", "甘藍-初秋")]


def node(js, payload, tmp_path):
    f = tmp_path / "in.json"
    f.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    r = subprocess.run(["node", "-e", "const L=require(process.argv[1]);const j=require(process.argv[2]);" + js,
                        os.path.join(ROOT, "live.js"), str(f)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def rec(day, code, name, avg, hi, lo, mid, qty, market="台中市"):
    return {"交易日期": fp.roc(day), "種類代碼": code, "作物代號": "X", "作物名稱": name, "市場代號": "400", "市場名稱": market,
            "上價": hi, "中價": mid, "下價": lo, "平均價": avg, "交易量": qty}


def random_recs(rnd):
    out, d0 = [], date(2026, 12, rnd.randint(1, 20))
    for k in range(rnd.randint(1, 5)):
        day = d0 + timedelta(days=k)
        if rnd.random() < .15:
            out.append(rec(day, "", "休市", 0, 0, 0, 0, 0))
            continue
        for _ in range(rnd.randint(1, 40)):
            code, name = rnd.choice(NAMES)
            a = rnd.choice([round(rnd.uniform(3, 200), 1), rnd.randint(5, 80), 0, 12.5])
            q = rnd.choice([rnd.randint(1, 60000), rnd.randint(1, 60000), 0, 2, 4, 0.5])
            r = rec(day, code, name, a, round(a * 1.3, 1), round(a * .7, 1), round(a * .98, 1), q)
            if rnd.random() < .05:
                r[rnd.choice(["上價", "中價", "下價", "交易量", "平均價"])] = rnd.choice(["--", "", None])
            out.append(r)
    return out


def same_days(a, b, where):
    """a、b＝{日期:{avg..}}。價格要一樣；加總順序造成的最後一位差（剛好落在進位點）最多容許 0.1，另外計數。"""
    assert set(a) == set(b), (where, set(a) ^ set(b))
    off = 0
    for d in a:
        for k in ("avg", "high", "mid", "low", "qty"):
            assert a[d][k] == pytest.approx(b[d][k], abs=0.1001 if k != "qty" else 0), (where, d, k, a[d], b[d])
            off += a[d][k] != b[d][k]
    return off


def test_two_copies_identical():
    a, b = (open(os.path.join(ROOT, p, "live.js"), "rb").read() for p in ("", "merchant"))
    assert a == b, "live.js 與 merchant/live.js 必須保持一致"


def test_aggregate_matches_backend(tmp_path):
    rnd = random.Random(20261224)
    cases = [{"recs": random_recs(rnd), "dom": rnd.choice([[], ["草莓"], ["蘋果", "甘藍"]])} for _ in range(400)]
    got = node("console.log(JSON.stringify(j.map(c=>L.aggregate(c.recs.map(L.slim).filter(Boolean),c.dom))))", cases, tmp_path)
    cells = off = 0
    for c, g in zip(cases, got):
        data, variants, cat, closed, dom = pc.aggregate(
            c["recs"], g=fp.g, norm_crop=fp.norm_crop, cat_by_code=fp.CAT_BY_CODE, skip_base=fp.SKIP_BASE,
            iso_from_roc=fp.iso_from_roc, dom_prev=c["dom"])
        assert set(g["data"]) == set(data) and g["cat"] == cat and g["closed"] == sorted(closed) and set(g["dom"]) == dom
        for crop in data:
            off += same_days(g["data"][crop], data[crop], crop)
            cells += 5 * len(data[crop])
        for crop, vv in variants.items():              # 後端只留「有兩種以上叫法」的作物；手機併入時才判斷
            assert set(g["vars"][crop]) == set(vv), crop
            for lab in vv:
                off += same_days(g["vars"][crop][lab], vv[lab], (crop, lab))
                cells += 5 * len(vv[lab])
    assert cells > 20000 and off <= cells * 0.0005, (cells, off)


def market(name="台中"):
    ix = json.load(open(os.path.join(ROOT, "prices_index.json"), encoding="utf-8"))
    ent = next(m for m in ix["markets"] if m["name"] == name)
    cwd = os.getcwd()
    os.chdir(ROOT)
    try:
        return pc.read_market(ent)
    finally:
        os.chdir(cwd)


def cut(series, day):
    return {d: v for d, v in series.items() if d <= day}


def test_signal_matches_backend_on_real_prices(tmp_path):
    """完整歷史：最後成交日、近 3 日均價、較上週、對近 90 筆中位數、量能比、量少，都要跟後端摘要一樣。"""
    data, var = market()
    rnd = random.Random(7)
    pool = {c: s for c, s in data.items()}
    pool.update({f"{c}·{v}": s for c, vv in var.items() for v, s in vv.items()})
    cases = []
    for k in rnd.sample(sorted(pool), 150):
        days = sorted(pool[k])
        cases.append(cut(pool[k], days[rnd.randint(0, len(days) - 1)]))
    got = node("console.log(JSON.stringify(j.map(s=>L.signalNext(s,null,true))))", cases, tmp_path)
    for s, g in zip(cases, got):
        want = pc.signal(s)
        assert (g["d"], g["l"], g.get("q")) == (want["d"], want["l"], want.get("q"))
        for k, tol in (("p", .1001), ("w", .1001), ("r", .0011), ("qr", .0101)):
            assert (g.get(k) is None) == (want.get(k) is None), (k, g, want)
            if g.get(k) is not None:
                assert g[k] == pytest.approx(want[k], abs=tol), (k, g, want)


@pytest.mark.parametrize("stop,upto", [("2026-12-10", "2026-12-13"), ("2026-12-10", "2026-12-20"), ("2026-11-20", "2026-12-13")])
def test_phone_continues_backend_summary(tmp_path, stop, upto):
    """後端停在 stop、手機接著補到 upto：看板數字要跟「後端自己抓到 upto」一樣。
    品種歷史檔還沒下載（只有當月）時 r、qr 用舊摘要反推，容許小誤差；下載後（full）就要完全一樣。
    隔超過 14 天（第 3 組）：往年同期、量能比不推算，寧可不顯示。"""
    data, var = market()
    month, far = stop[:8] + "01", (date.fromisoformat(upto) - date.fromisoformat(stop)).days > 14

    def summary(day):
        return pc.summarize({c: cut(s, day) for c, s in data.items() if cut(s, day)},
                            {c: {v: cut(s, day) for v, s in vv.items() if cut(s, day)} for c, vv in var.items()})

    def new(s):
        return {d: v for d, v in s.items() if stop < d <= upto}
    old, truth = summary(stop), summary(upto)
    st = {"data": {c: cut(s, stop) for c, s in data.items()},
          "vars": {c: {v: {d: x for d, x in s.items() if month <= d <= stop} for v, s in vv.items()} for c, vv in var.items()},
          "sum": old, "latest": {}, "latestVar": {}, "full": False}
    ag = {"data": {c: new(s) for c, s in data.items() if new(s)},
          "vars": {c: {v: new(s) for v, s in vv.items() if new(s)} for c, vv in var.items() if any(new(s) for s in vv.values())}}
    hist = {c: {v: cut(s, upto) for v, s in vv.items()} for c, vv in var.items()}
    got = node("L.merge(j.st,j.ag);const full={};for(const c in j.hist){full[c]={};for(const v in j.hist[c]){"
               "const o=((j.st.sum[c]||{}).v||{})[v];if(o)full[c][v]=L.signalNext(j.hist[c][v],o,true);}}"
               "console.log(JSON.stringify({st:j.st,full:full}))", {"st": st, "ag": ag, "hist": hist}, tmp_path)
    full, got = got["full"], got["st"]
    n, err = 0, {"r": [], "qr": []}
    for c, want in truth.items():
        g = got["sum"][c]
        assert g.get("m") == old.get(c, {}).get("m"), "主要品種沿用後端算的"
        pairs = [(g, want, None)] if want.get("d", "") > stop else []
        pairs += [(g["v"][v], w, full[c][v]) for v, w in (want.get("v") or {}).items() if w["d"] > stop]
        for a, b, a_full in pairs:
            n += 1
            assert (a["d"], a["l"], a.get("q")) == (b["d"], b["l"], b.get("q")), (c, a, b)
            assert a["p"] == pytest.approx(b["p"], abs=.1001), c
            assert (a["w"] is None) == (b["w"] is None), (c, a, b)
            assert b["w"] is None or a["w"] == pytest.approx(b["w"], abs=.1001), (c, a, b)
            exact = a_full or a                                  # 母作物手上本來就有完整歷史
            assert exact["r"] == pytest.approx(b["r"], abs=.0011), (c, exact, b)
            assert exact.get("qr", 0) == pytest.approx(b.get("qr", 0), abs=.0101), (c, exact, b)
            if a_full:
                err["r"].append(abs(a["r"] / b["r"] - 1))
                if a.get("qr") and b.get("qr"):
                    err["qr"].append(abs(a["qr"] / b["qr"] - 1))
        if far and want.get("d", "") > stop and (date.fromisoformat(want["d"]) - date.fromisoformat(old[c]["d"])).days > 14:
            assert g["sr"] is None, (c, g)
    assert n > 100
    if not far:
        for k, lim in (("r", .03), ("qr", .06)):
            assert sorted(err[k])[len(err[k]) // 2] < lim, (k, "反推基準的誤差中位數太大")
    for c in ag["data"]:
        d = max(ag["data"][c])
        assert got["latest"][c] == {**ag["data"][c][d], "date": d}


def test_new_or_single_variety(tmp_path):
    """只有一種叫法的作物不分品種；本來就分品種的，這幾天只到一種貨也要更新那個品種。"""
    d = {"2026-12-23": {"avg": 10, "high": 12, "mid": 10, "low": 8, "qty": 500}}
    st = {"data": {"甘藍": {}, "九層塔": {}}, "vars": {"甘藍": {"初秋": {}, "改良種": {}}}, "sum": {}, "latest": {}, "latestVar": {}, "full": False}
    ag = {"data": {"甘藍": d, "九層塔": d, "新瓜": d}, "vars": {"甘藍": {"初秋": d}, "九層塔": {"九層塔": d}, "新瓜": {"大": d, "小": d}}}
    g = node("L.merge(j.st,j.ag);console.log(JSON.stringify(j.st))", {"st": st, "ag": ag}, tmp_path)
    assert g["sum"]["甘藍"]["v"]["初秋"]["d"] == "2026-12-23" and "改良種" not in g["sum"]["甘藍"]["v"]
    assert "九層塔" not in g["vars"] and "v" not in g["sum"]["九層塔"]
    assert set(g["latestVar"]["新瓜"]) == {"大", "小"} and g["data"]["新瓜"] == d
