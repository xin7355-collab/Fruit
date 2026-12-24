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
TW = [{"country": "TW", "limit": 4}]
OUT = [{"country": c, "limit": 1} for c in ("US", "JP", "HK", "SG", "DE")]
Q = "Start_time=115.12.23&End_time=115.12.23&MarketName=%E5%8F%B0%E4%B8%AD%E5%B8%82"
Q2 = "StartDate=115.12.23&EndDate=115.12.23&Market=%E5%8F%B0%E4%B8%AD&%24top=2"
for name, a in {
    "新 API（台灣）": ("data.moa.gov.tw", "/api/v1/AgriProductsTransType/", Q, TW),
    "舊 API（台灣）": ("data.moa.gov.tw", "/Service/OpenData/FromM/FarmTransData.aspx", Q2, TW),
    "舊 API（國外）": ("data.moa.gov.tw", "/Service/OpenData/FromM/FarmTransData.aspx", Q2, OUT),
    "交易行情站（台灣）": ("amis.afa.gov.tw", "/main/Main.aspx", "", [{"country": "TW", "limit": 2}]),
}.items():
    print("==", name); measure(*a); sys.stdout.flush()
