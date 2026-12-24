"""
price_alarm.py —— 行情抓取失敗時，決定要亮紅燈還是只留警告（兩支 App 的行情工作流共用，在 repo 根目錄執行）。

用法：python3 scripts/price_alarm.py <prices_index.json 路徑>
- 最新交易日距今（台灣時間）不到 3 天 → 警告、結束碼 0（主機常常過一兩個小時就好，週日加週一休市也會差 2 天）。
- 停更滿 3 天那天 → 結束碼 1（紅燈，GitHub 會通知），之後每 7 天再提醒一次：App 會由手機直接向農業部補最新價格（live.js），
  使用者看得到價，每天亮紅燈只會讓人以後都不看通知。
- 同一天已經有「排程觸發」的行情工作流失敗過就只留警告，一天最多吵一次。
  只認排程觸發的失敗：由天氣工作流補觸發的那種，失敗通知是寄給機器人帳號，使用者收不到。
- 查不到執行紀錄、索引檔壞掉 → 一律亮紅燈：寧可多吵一次，也不要又默默停更。
"""
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=8))
ALARM_DAYS, REPEAT_DAYS = 3, 7
PHONE_DAYS = 35        # 手機最多往回補幾天（live.js 的 cfg.maxDays；測試會比對）
WORKFLOWS = ("update-prices.yml", "merchant-update-prices.yml")


def latest_day(index):
    """所有市場裡最新的交易日（YYYY-MM-DD）；沒有就回空字串。"""
    return max(((c or {}).get("date") or "" for m in (index.get("latest") or {}).values() for c in m.values()), default="")


def alarmed_today(now, repo, run=subprocess.run):
    """今天（台灣）是否已有排程觸發的行情工作流以失敗結束。查詢失敗回 False（寧可亮燈）。"""
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    for wf in WORKFLOWS:
        r = run(["gh", "api", f"repos/{repo}/actions/workflows/{wf}/runs?status=failure&event=schedule&per_page=1",
                 "--jq", ".workflow_runs[0].updated_at // empty"], capture_output=True, text=True)
        if r.returncode != 0:
            print(f"查不到 {wf} 的執行紀錄：{r.stderr.strip()[:200]}", file=sys.stderr)
            continue
        t = r.stdout.strip()
        if t and datetime.fromisoformat(t.replace("Z", "+00:00")) >= midnight:
            return True
    return False


def decide(day, now, already):
    """回傳 (結束碼, 要印的訊息)。"""
    if not day:
        return 1, "::error::行情索引讀不到任何交易日，請到 Actions 看「抓取全台批發行情」那一步的訊息。"
    lag = (now.date() - datetime.strptime(day, "%Y-%m-%d").date()).days
    if lag < ALARM_DAYS:
        return 0, f"::warning::這輪行情沒抓到；最新是 {day}（{lag} 天前），下次排程會再試。"
    if already:
        return 0, f"::warning::行情已停在 {day}（{lag} 天前）；今天已經亮過紅燈，不重複通知。"
    if (lag - ALARM_DAYS) % REPEAT_DAYS:
        return 0, f"::warning::行情已停在 {day}（{lag} 天前）；App 由手機直接補最新價格，每 {REPEAT_DAYS} 天提醒一次。"
    return 1, (f"::error::後台行情已停在 {day}（{lag} 天前）。App 會由手機直接向農業部補最新價格（最多補 {PHONE_DAYS} 天），"
               "可以先不處理，主機恢復後會自動接上。用手機開 https://data.moa.gov.tw 看看：打不開＝農業部主機故障，只能等；"
               f"打得開＝它仍擋國外連線，快滿 {PHONE_DAYS} 天還沒恢復就要改用台灣的主機抓。")


def main(argv):
    now = datetime.now(TZ)
    try:
        with open(argv[1], encoding="utf-8") as f:
            day = latest_day(json.load(f))
    except (OSError, ValueError) as e:
        print(f"讀不到行情索引：{e}", file=sys.stderr)
        day = ""
    code, msg = decide(day, now, alarmed_today(now, os.environ.get("GITHUB_REPOSITORY", "")))
    print(msg)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv))
