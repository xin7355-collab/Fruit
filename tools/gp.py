"""暫時診斷：用 Globalping（公開連線檢測網路）從台灣和國外各測一次農業部行情主機，
並看回應有沒有允許網頁跨網域讀取（CORS）。只送公開網址，不帶任何個人資料。"""
import json, sys, time, urllib.request, urllib.error
API = "https://api.globalping.io/v1/measurements"
H = {"Content-Type": "application/json", "User-Agent": "connectivity-check/1.0", "Accept": "application/json"}
def call(url, body=None):
    r = urllib.request.Request(url, headers=H, data=json.dumps(body).encode() if body else None)
    try:
        with urllib.request.urlopen(r, timeout=30) as f: return json.load(f)
    except urllib.error.HTTPError as e:
        return {"error": e.code, "body": e.read().decode()[:400]}
def measure(target, path, query, locs, method="GET"):
    b = {"type": "http", "target": target, "locations": locs, "inProgressUpdates": False,
         "measurementOptions": {"protocol": "HTTPS", "port": 443,
            "request": {"method": method, "path": path, "query": query, "headers": {"Origin": "https://example.com"}}}}
    m = call(API, b)
    if "id" not in m: print("  建立失敗", m); return
    for _ in range(25):
        time.sleep(2); r = call(f"{API}/{m['id']}")
        if r.get("status") != "in-progress": break
    for x in r.get("results", []):
        p, o = x["probe"], x["result"]; h = o.get("headers") or {}
        g = lambda k: next((v for a, v in h.items() if a.lower() == k), None)
        print(f"  {p['country']} {p['city'][:14]:14} AS{p['asn']} {p['network'][:26]:26} {o.get('status')} code={o.get('statusCode')} ip={o.get('resolvedAddress')} ACAO={g('access-control-allow-origin')} type={g('content-type')} enc={g('content-encoding')} total={(o.get('timings') or {}).get('total')}")
        body = (o.get("rawBody") or "")[:220].replace("\n", " ")
        if o.get("status") != "finished": body = (o.get("rawOutput") or "")[:160].replace("\n", " ")
        print("     ", body)

def one(name, query, locs, show=1, path="/Service/OpenData/FromM/FarmTransData.aspx", hdr=None, method="GET", body=0, target="data.moa.gov.tw"):
    req = {"method": method, "path": path, "headers": {"Origin": "https://example.com", **(hdr or {})}}
    if query: req["query"] = query
    m = call(API, {"type": "http", "target": target, "locations": locs, "measurementOptions": {"protocol": "HTTPS", "port": 443, "request": req}})
    if "id" not in m: print("==", name, "建立失敗", json.dumps(m, ensure_ascii=False)[:260]); return
    for _ in range(25):
        time.sleep(1.5); r = call(f"{API}/{m['id']}")
        if r.get("status") != "in-progress": break
    print("==", name); ok = 0
    for x in r.get("results", []):
        p, o = x["probe"], x["result"]; h = {k.lower(): v for k, v in (o.get("headers") or {}).items()}
        ok += o.get("statusCode") == 200
        if show: print(f"  {p['country']} {p['city'][:12]:12} AS{p['asn']} {p['network'][:24]:24} {o.get('status')} {o.get('statusCode')} len={h.get('content-length')} te={h.get('transfer-encoding')} enc={h.get('content-encoding')} vary={h.get('vary')} cc={h.get('cache-control')} total={(o.get('timings') or {}).get('total')} {'' if o.get('statusCode') else (o.get('rawOutput') or '')[:90]}")
        if body: print("     ", (o.get("rawBody") or "")[:body].replace("\n", " ").replace("  ", ""))
    print(f"  成功 {ok}/{len(r.get('results', []))}"); sys.stdout.flush()
from urllib.parse import quote
TW1 = [{"country": "TW", "limit": 1}]
D = "StartDate=115.12.23&EndDate=115.12.23"
for tag in ("gcp-asia-east1", "aws-ap-east-2", "azure-taiwannorth", "gcp-us-central1", "gcp-asia-northeast1"):
    one("雲端機房 " + tag, D + "&Market=" + quote("台中") + "&%24top=1", [{"magic": tag, "limit": 1}])
one("台中 1 天", D + "&Market=" + quote("台中"), TW1)
one("台中 1 天（gzip）", D + "&Market=" + quote("台中"), TW1, hdr={"Accept-Encoding": "gzip"})
one("台北一 1 天", D + "&Market=" + quote("台北一"), TW1)
one("全台 1 天", D, TW1)
one("番石榴 全台 4 天", "StartDate=115.12.20&EndDate=115.12.23&Crop=" + quote("番石榴"), TW1, body=1500)
one("甘藍 全台 1 天", D + "&Crop=" + quote("甘藍"), TW1, body=1800)
one("今天有沒有資料", "StartDate=115.12.24&EndDate=115.12.24&Market=" + quote("台中") + "&%24top=2", TW1, body=500)
one("空結果長怎樣（未來日期）", "StartDate=115.12.30&EndDate=115.12.31&Market=" + quote("台中"), TW1, body=200)
one("OPTIONS 預檢", "", TW1, method="OPTIONS")
for i in range(3):
    one(f"成功率 {i+1}", D + "&Market=" + quote("台中") + "&%24top=1", [{"country": "TW", "limit": 8}])
