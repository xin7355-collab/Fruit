"""行情停更的紅燈規則（scripts/price_alarm.py）、連不上時快速放棄（check_api）、工作流有沒有接上。不連網。"""
import importlib.util
import json
import os
import re
import sys
from datetime import datetime
from types import SimpleNamespace

import pytest
import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(rel):
    """兩支 App 的腳本同名、又各自 import 同目錄的模組 → 用路徑載入，載入時把該目錄排最前面，載完復原。"""
    path = os.path.join(ROOT, rel)
    d, names = os.path.dirname(path), ("http_retry", "price_core")
    saved = {n: sys.modules.pop(n, None) for n in names}
    sys.path.insert(0, d)
    try:
        spec = importlib.util.spec_from_file_location("alarm_" + re.sub(r"\W", "_", rel), path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(d)
        for n in names:
            sys.modules.pop(n, None)
            if saved[n] is not None:
                sys.modules[n] = saved[n]


pa = load("scripts/price_alarm.py")
FETCHERS = ["scripts/fetch_prices.py", "merchant/scripts/fetch_prices.py"]
NOW = datetime(2026, 12, 24, 9, 30, tzinfo=pa.TZ)


def test_latest_day_over_markets():
    assert pa.latest_day({"latest": {"台中": {"甘藍": {"date": "2026-12-20"}, "韭菜": None},
                                     "西螺": {"甘藍": {"date": "2026-12-19"}}}}) == "2026-12-20"
    assert pa.latest_day({}) == ""


@pytest.mark.parametrize("day,already,code,word", [
    ("2026-12-23", False, 0, "::warning::"),
    ("2026-12-22", False, 0, "::warning::"),      # 週日＋週一休市也會差 2 天
    ("2026-12-21", False, 1, "::error::"),
    ("2026-12-21", True, 0, "不重複通知"),
    ("2026-12-20", False, 0, "每 7 天提醒"),      # 停更第 4 天：手機自己補得到價，不用天天亮紅燈
    ("2026-12-14", False, 1, "::error::"),        # 第 10 天再提醒一次
    ("", True, 1, "::error::"),                   # 索引壞掉：不管今天吵過沒，都要講
])
def test_decide(day, already, code, word):
    c, msg = pa.decide(day, NOW, already)
    assert c == code and word in msg


def test_phone_days_same_as_app():
    js = open(os.path.join(ROOT, "live.js"), encoding="utf-8").read()
    assert int(re.search(r"maxDays: (\d+)", js).group(1)) == pa.PHONE_DAYS, "紅燈說的天數要跟 App 實際補的一樣"


def fake_run(out, rc=0):
    calls = []

    def run(cmd, **kw):
        calls.append(cmd[2])
        return SimpleNamespace(returncode=rc, stdout=out, stderr="HTTP 403")
    return run, calls


def test_alarmed_today_uses_taiwan_midnight():
    # 台灣 12/24 00:00 ＝ UTC 12/23 16:00
    assert pa.alarmed_today(NOW, "o/r", fake_run("2026-12-23T16:05:00Z\n")[0]) is True
    assert pa.alarmed_today(NOW, "o/r", fake_run("2026-12-23T15:55:00Z\n")[0]) is False
    assert pa.alarmed_today(NOW, "o/r", fake_run("")[0]) is False


def test_alarmed_today_only_counts_scheduled_failures_of_both_apps():
    run, calls = fake_run("")
    pa.alarmed_today(NOW, "o/r", run)
    assert len(calls) == 2 and all("event=schedule" in c and "status=failure" in c for c in calls)


def test_alarmed_today_query_failure_means_not_yet():
    assert pa.alarmed_today(NOW, "o/r", fake_run("", rc=1)[0]) is False


def test_main_broken_index_is_red(tmp_path, monkeypatch):
    p = tmp_path / "i.json"
    p.write_text("{壞掉")
    monkeypatch.setattr(pa, "alarmed_today", lambda *a, **k: False)
    assert pa.main(["x", str(p)]) == 1
    p.write_text(json.dumps({"latest": {"台中": {"甘藍": {"date": datetime.now(pa.TZ).strftime("%Y-%m-%d")}}}}))
    assert pa.main(["x", str(p)]) == 0


@pytest.mark.parametrize("rel", FETCHERS)
def test_unreachable_host_gives_up_fast(rel, monkeypatch, tmp_path, capsys):
    fp = load(rel)
    calls = []

    def dead(url, **kw):
        calls.append(kw["timeout"])
        raise requests.ConnectTimeout("connect timeout")
    assert fp.check_api(NOW, getter=dead, sleep=lambda s: None) is False
    assert len(calls) == 5 and all(t[0] <= 15 for t in calls)     # 5 次 × 15 秒＋等待 30 多秒 ≒ 2 分鐘內放棄
    assert "::error::" in capsys.readouterr().err
    # 主程式：連不上就 exit 1，不去探索市場、不寫任何檔案
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(sys, "argv", ["fetch_prices.py"])
    monkeypatch.setattr(fp, "check_api", lambda now: False)
    monkeypatch.setattr(fp, "fetch_market_all", lambda *a, **k: pytest.fail("不該再抓"))
    with pytest.raises(SystemExit) as e:
        fp.main()
    assert e.value.code == 1 and not list(tmp_path.iterdir())


@pytest.mark.parametrize("rel", FETCHERS)
def test_empty_reply_means_alive(rel):
    resp = SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None, json=lambda: [])
    assert load(rel).check_api(NOW, getter=lambda *a, **k: resp, sleep=lambda s: None) is True


@pytest.mark.parametrize("wf,index", [("update-prices.yml", "prices_index.json"),
                                      ("merchant-update-prices.yml", "merchant/prices_index.json")])
def test_workflow_wired(wf, index):
    s = open(os.path.join(ROOT, ".github", "workflows", wf), encoding="utf-8").read()
    fetch = next(ln for ln in s.splitlines() if "scripts/fetch_prices.py" in ln)
    assert 'failed=1" >> "$GITHUB_OUTPUT"' in fetch and "id: prices" in s
    last = s[s.rindex("- name:"):]
    assert "always() && steps.prices.outputs.failed == '1'" in last
    assert re.search(rf"price_alarm\.py {re.escape(index)}\s*$", last)
    assert "actions: read" in s
