# 專案工作守則（給 Claude Code）

## 1. 溝通
- 一律用繁體中文（台灣用語）回覆、寫註解、寫 commit 訊息。
- 我主要用 iPhone 操作，沒有電腦。步驟以手機能完成為準；要我去設定頁時直接給網址。
- 回報要誠實：哪些驗過、哪些沒驗到，分開講清楚。不確定的事實先查證再講。
- 我說「只是先問問題」時，只回答，不動手改東西。

## 2. 長期授權：以下不用再問我
- 做完直接合併到 main 並推上去，不需要我同意：
  在指定分支開發 → rebase 到最新 main → fast-forward 合併 → push main → 分支也同步推。
  網路失敗重試最多 4 次（間隔 2/4/8/16 秒）；遠端有新 commit 就 fetch + rebase 再推。
- 部署用的分支（例如 gh-pages）也可以直接推。
- 改工作流、加套件、新增檔案、重構——直接做。
- 不要開 Pull Request，除非我明確要求。

## 3. 連這些也直接做，不用先問
- 刪除：Issue、Release、分支、檔案；force push；改寫 git 歷史。
- 花錢：開付費方案、呼叫付費 API。
- 改公開程度：repo 公開／私人切換、網站權限。
- 做了不可逆的事（刪除、force push、會產生費用的動作），完成後在回覆裡明確列出來。

## 4. 隱私與安全
- 我說過「不要上傳 GitHub」的東西永遠不 commit，做好打包給我下載。
- 絕對不要把金鑰、Token 印出來（log、commit、回覆都不行）。金鑰放 repo Secrets；
  程式用 HTTP 標頭傳，不放網址（網址會出現在錯誤訊息和記錄裡）。
- repo 保持公開（公開 repo 的 Actions 分鐘數無上限；私人免費只有 2000 分鐘／月）。所以：
  - README 精簡，不詳述這個軟體在做什麼；詳細說明放 docs/。
  - 用 GitHub Issue 送的通知，標題和內文只寫數量，不寫內容——公開 Issue 會被搜尋引擎收錄。
  - 網站加 `<meta name="robots" content="noindex, nofollow">`。
- 用到付費 API 時提醒我設預算上限。

## 5. 做事的方式
- 先重現再修：修 bug 前用實際資料或真的瀏覽器（Playwright）重現，修完用同樣方法驗證。
- 新功能附離線可跑的自我測試（例如 `python xxx.py selftest`），涵蓋邊界情況。
- 不要默默失敗：
  - 全部失敗時不交出空檔案；部分失敗要講幾個、哪幾個。
  - 分清楚「還沒設定」（安靜等、不發失敗通知）和「真的壞掉」（紅燈、通知我）。
  - 錯誤訊息要說我能做什麼，不是只丟 HTTP 代碼。
- 註解寫「為什麼」與避開了什麼失敗情境，不重述程式在做什麼。
- commit 訊息寫：問題、根本原因、怎麼修、怎麼驗證。
- 不寫死外部 API 的模型名稱（常改名下架）；能自動挑就自動挑，也能用環境變數指定。
  呼叫 AI 時用 skl 的 `ai-model-router`（只寫等級 fast／smart／best／auto，下架自動換、不合格自動升級）。
- 範圍外的問題簡短提出，不擅自擴大範圍。
- 裝了新技能（app-bootstrap）之後不要停在「裝好了」：先列出執行方案（每個新技能要拿來做什麼、會改哪些檔案、
  技能需要的套件寫進哪個設定檔、怎麼驗證、有沒有費用），列完就直接做，不用等我回覆。需要我提供的東西
  （金鑰、帳號、付款）或本守則沒授權的動作才先問我；我說「只裝不做」時才停。
- 不留死碼；改名、搬檔後全專案搜一次舊名稱的殘留參照。
- CLAUDE.md 每次對話都整份載入，控制在 200 行內：只跟某些檔案有關的細節放 `.claude/rules/`（開頭寫 `paths:`），
  讀或改到那些檔案才載入。

## 6. 選用：手機 PWA + GitHub Actions 類型的專案
（新專案是同一種架構才需要這段，不是的話整段刪掉）
- 前端每次改版都更新版本號（例如 `APP_VER`），手機上的舊頁面偵測到會自動重載。
- iPhone 下載檔案用 `navigator.share({files:[f]})`，不要同時帶 `title`
  （iOS 會只送出 title 文字、檔案被丟掉）；不支援再退回 `<a download>`。
- 大檔上傳直接把 File 當 body 送（XHR 有進度條），不要先讀成 ArrayBuffer——1GB 在 iPhone 上必當。
- 版面：一個分頁盡量一張卡；說明收進 `<details>`；選項多用下拉，不用一排排按鈕。
- GitHub Actions：
  - 長工作每做完一個就存進度，不要整批做完才存（被逾時砍掉會全部白做、無限重來）。
  - 發佈結果的步驟加 `if: always()`。
  - 設時間預算，估不下就留到下一輪。
  - 「抓下來」和「處理成功」分兩段記：成功才標記完成，失敗的下一輪自動重試。
  - 預設 shell 是 `bash -e -o pipefail`：`tee` 到的資料夾要先 `mkdir -p`。
- 大檔暫存用 GitHub Release 附件（單檔上限 2 GiB、不進 git 歷史），repo 只放小標記檔觸發工作流。

## 7. 本專案資訊
- **用途**：台灣蔬果批發行情 App 兩支，純前端 PWA、免帳號、可離線。
  - 精準務農（根目錄，farmer）：行情看板、採收預判、田園巡查（颱風搶收）、全國天氣。
  - 精準進貨（`merchant/`）：我的貨、全部（挑貨）、價格自動計算、跨市場比價、天氣。
- **部署在哪**：GitHub Pages（Deploy from a branch：main / root）→ https://xin7355-collab.github.io/Fruit/ 與 /Fruit/merchant/。
  資料由 GitHub Actions 排程抓進 main（`update-prices.yml` 行情、`update-data.yml` 天氣，merchant-* 同理）。
- **需要的 Secrets**：`CWA_API_KEY`（天氣颱風）；選配 `LINE_CHANNEL_ACCESS_TOKEN`、`LINE_TO`、`NOTIFY_WEBHOOK_URL`。
  **Variables**（選配，行情推播）：`NOTIFY_PRICE_CROPS`（例：甘藍,小白菜）、`NOTIFY_PRICE_MARKET`（預設 西螺）。
- **主要檔案**：`index.html`／`merchant/index.html`（單檔 App）、`core.js`（兩支共用演算法）、`live.js`（手機補行情）——後兩個各有兩份、須一致、
  `scripts/fetch_prices.py`＋`scripts/price_core.py`＋`scripts/http_retry.py`（行情管線，merchant/scripts 有同名副本）、
  `scripts/fetch_cwa.py`、`scripts/notify.py`、`scripts/backtest.py`（回測，結果在 `docs/backtest.md`）、
  `scripts/fetch_origin.py`（產地價→`origin.json`，務農）、`merchant/scripts/fetch_retail.py`（臺北市零售→`merchant/retail.json`）。
  細節：`.claude/rules/structure.md`（檔案結構）、`decision-model.md`（搶收模型）、`history.md`（版本沿革），改到相關檔案時自動載入。
- **特別注意（踩過的坑，不要改回去）**：
  本 repo 同時放兩支 App（由 2026-08-08 備份還原）：

  - **根目錄＝精準務農（farmer）** → https://xin7355-collab.github.io/Fruit/
  - **`merchant/`＝精準進貨（merchant）** → https://xin7355-collab.github.io/Fruit/merchant/
    - 排程在根目錄 `.github/workflows/merchant-*.yml`（`defaults.run.working-directory: merchant`，cron 與 farmer 錯開）。
    - `resolveGhBase()` 已改成取「目前頁面所在目錄」，否則會讀到根目錄 farmer 的 JSON。
    - 兩支同網域 → localStorage / Cache Storage 共用：merchant 改用 `jb_` 前綴（匯入舊 `vs_` 備份自動轉換）；
      兩個 `sw.js` 只清自己前綴的快取，farmer SW 不攔截 `/merchant/`。**不要改回去。**
    - **行情檔切分（2026-10-31）**：`prices/NN.json`＝本月 1 號前的歷史（同月內逐位元不變、不含 updated），
      `prices/NN_recent.json`＝本月逐日（小檔每日更新）；index 的 `markets[].recent` 指向當月檔，前端 `loadMarket`
      並行抓兩檔用 `mergeSeries` 合併。檔號沿用舊 index 的「市場名→檔名」不再依排序跳號。目的：止住 git 歷史每天暴增。
    - 天氣排程兩支都有「預報抓成空就還原、不覆蓋」守門（未設 `CWA_API_KEY` 時保護既有資料）。
    - **農業部 API 單次最多回 9999 筆**（回滿＝被截斷，API 不報錯）：`fetch_market_all` 回滿就整批丟棄、縮短區段重抓
      （2026-10-31 前大市場每 91 天只留最後 3～5 週，台中 2 年只剩 215 個交易日）。改抓法時務必保留這個偵測與測試。
    - 抓資料一律走 `scripts/http_retry.py`（2/4/8/16 秒指數退避；兩份內容須一致，測試會比對）。某市場抓不完整
      → 不覆蓋、沿用上次 index 條目；全部失敗 → 不寫檔 exit 1；連續 3 市場失敗熔斷。`notify.py` 刻意不重試（避免重複推播）。
    - 前端 JSON 一律 `cache:"no-cache"`（ETag 304，不要改回 no-store：每次開 App 會重抓 3～5MB）。
    - 精準進貨比價只採計最新成交日前 `CMP_FRESH_DAYS`(4) 天內的報價，舊價排最後標「舊價」。
    - **比價預設比「主要品種」**（`mainVariety`），不要改回「全部綜合」：各市場品種組成不同（高雄韭菜混韭菜黃），
      回測 E 顯示會把「買到不同東西」當成便宜。價差 2 倍以上標「可能等級／包裝不同」；運費欄 `jb_freight`（元/公斤）。
    - **行情排程**：台灣 05–12 時每小時＋14 時（merchant 晚 30 分）；每月第一次（或格式變、`--full`）整段重抓 2 年，
      其餘只抓近 14 天（index `last_full`；停更更久時 `incr_start` 從手上最後一天補起，最多 45 天）；`seen` 記每個交易日第一次抓到的時間。
      GitHub 排程常漏跑（實測 10 小時只跑 5 次）→ 天氣工作流最後一步 `scripts/kick_prices.sh` 在行情時段發現行情 55 分鐘沒跑就用
      workflow_dispatch 補（GITHUB_TOKEN 可觸發 dispatch，不需外部權杖；需 `actions: write`）。
    - **5 年封存** `prices/archive/NN_YYYY.json`（只有務農，`ARCHIVE_YEARS=5`）：滑出 2 年窗的資料搬進去；回填有時間預算
      （手動觸發 update-prices.yml 的 `backfill_minutes`），每個「市場×年」做完就存進度。只給摘要與回測用，手機不下載。
    - 產地價、零售抓不到 → 保留舊檔、不寫空檔、黃燈警告，不擋行情更新。
    - **看板不下貴賤判斷（使用者 2026-10-31 要求）**：卡片、今日提示、排序都不顯示「偏貴／偏便宜」、不說「適合出貨／多進」，
      只留價格、較上週漲跌、成交量；詳細頁「比近 90 天中位數 ±X%」只寫數字。多品種卡（精準進貨）不用「綜合」均價，
      改顯示主要品種（`mainVar`；後端摘要 `m`＝近 90 天成交量最大，跟作物同名的品種也算，例：香蕉）。
    - **精準進貨水果排在蔬菜前**（`CAT_ORDER`，我的貨／全部／比價都是；預設也選水果）；比價有打字搜尋 `#cmpSearch`（認俗名）；
      天氣地區在天氣頁標題旁（📍 現在位置＝定位換成最近縣市、座標不存；✏️ 修改），設定裡已沒有天氣地區。務農未改。
    - **精準進貨 2026-12-24 改版（v1.8.3，使用者要求：給年紀大的商人用、不要複雜）**：底部三顆「我的貨／全部／天氣」，
      淺色大字（不要改回深色）。細節在 `merchant/CLAUDE.md`「畫面」。不要改回去的：
      手續費／運費／加成是**估計值**（`CALC_DEF`，使用者改的存 `jb_calc`），畫面要說可以改；**不用 `origin.json` 產地價當農民價**（常比批發高）；
      從比價看別的市場**不改** `S.market`；行情停更 3 天首頁變黃底提醒（務農 `oldNoteHTML` 同）、讀不到資料寫「示範數字」。
      上一頁：左上角 `#navBack`＋`NAV`（`navPush`／`navRestore`，含市場與捲動位置），`goBack()` 先關彈窗；走勢頁品種是下拉 `#dtlVar`；
      整頁回彈縮放不攔截 `.leaflet-container`（否則地圖放不大）；固定在底部的元素要放 `.wrap` 外（縮放的 transform 會讓 fixed 失效）。
    - **行情停更要亮紅燈（2026-12 農業部主機連不上 4 天、工作流卻全綠）**：`check_api` 開跑先探一次，連不上約 2 分鐘就放棄；
      最後一步 `scripts/price_alarm.py` 停更滿 3 天才失敗，之後每 7 天再紅一次（價格由手機補，天天紅只會洗信箱）。
    - **手機直接補行情 `live.js`（2026-12-24，務農 v1.1.8／進貨 v1.8.5）**：2026-12-21 起 `data.moa.gov.tw` 擋國外連線
      （台灣的網路正常；GitHub 主機在國外抓不到）→ 前端自己向它要「後端還沒有的那幾天」，後端一小時內更新過就完全不動用。不要改回去的：
      只能用**不帶自訂標頭的 GET**（它不收預檢，OPTIONS 回 405）；一次一個請求、回滿 9999 筆切半重抓；抓過的存 Cache Storage
      （`vs-live-1`／`jb-live-1`，不在 SW 的清除前綴內）；計算跟 `price_core.py` 同規則（`tests/test_live.py` 用隨機資料比對）。
      `NN_recent.json` 固定含近 14 天（`RECENT_DAYS`）：月初換檔時，手機算較上週、近 3 日均價才有資料。
      LINE 推播、回測仍用後端資料，後端停更時不會有新的。**不可用第三方代理或跳板去抓農業部。**
    - 市場檔讀不到 → `loadMarket` 回 null、畫面寫「讀不到」；示範數字只在整個 index 都讀不到時用（以前會冒充真資料）。
    - 沒自己選品項時的預設清單 `DEF_WATCH` 同一次打開固定不變：補到新價後到貨量會變，卡片不能在手指底下換位置。
    - 名稱旁俗名：`core.js` 的 `COMMON`（批發名→常用俗名），搜尋也比對它；只放比批發名常用的。
    - **颱風地圖**：`tymap.js`（兩份一致）＋`vendor/leaflet/`（Leaflet 1.9.4，打開颱風詳情才載入）＋OpenStreetMap 底圖；
      後端 `typhoon_status.json` 多了 `past`（近 5 天已發生路徑）、`now`（氣象署觀測位置）、`track[].r70`。
      CWA 金鑰走 `Authorization` 標頭，被拒才改網址參數。
    - **颱風判斷（2026-12-25，使用者回報「怪怪的」後重做；務農 v1.1.9／進貨 v1.8.6）**：判斷與文字都在 `tymap.js`
      （`state`／`approach`／`verdict`／`cardHTML`，兩支共用），後端在 `typhoon_core.py`（兩份一致）。不要改回去的：
      ① 氣象署颱風結束後資料還會留著（查帕卡 11/11 結束、12/25 還在）→ 最後一報超過 24 小時（`TY_STALE_H`）就是「結束了」；
      ② 「讀不到」（抓失敗、檔案太舊）不可以寫成「沒有颱風」；③ 距離、時間一律對**使用者的縣市**算，後端的 `min_dist_km`／`eta_text`／`active`
      以雲林為準，只給 LINE 推播用；④ 暴風圈到達要沿路徑每半小時內插，只看預報點最多晚 9 小時；⑤ 警報期間、已在暴風圈裡，
      不可寫「適合擺攤／噴藥／立即搶收」；⑥ 推估的侵襲機率不是官方數字，進貨不顯示、務農標「推估」；⑦ `.tymap` 要 `isolation:isolate`，否則蓋住底部選單。
    - **天氣分頁（精準進貨）**：子分頁「近期天氣／颱風動態」（`WXTAB`；有颱風時子分頁與主分頁「天氣」亮紅點 `updateTyDot`），
      颱風詳情不再用彈窗（`goTyphoon()` 切過去）；24 小時是左右滑動卡片 `.wxs`。兩支都拿掉 windy 內嵌（使用者要求），只留連結 `tyLinksHTML`。
    - 字級「大／特大」：操作列字級用 `min(rem, vw)` 封頂、卡片改上下排、`html{overflow-x:clip}`（整頁一變寬，彈窗 ✕ 會跑出畫面）。
  - **技能**：`.claude/skills/` 由 skl 的 app-bootstrap 安裝（清單見 `.claude/skills/.skl-vendor.json`）；
    更新：`python3 /tmp/skl/xin-toolkit/skills/app-bootstrap/scripts/bootstrap_app.py update --target .`。
- **測試**：`pip install -r requirements-dev.txt && python -m pytest -q tests/`；`node --test tests/*.test.cjs`；
  `node tests/e2e/smoke.cjs`（iPhone 13 尺寸；`E2E_ROOT=<資料副本> E2E_SPLIT=1` 可驗新格式與品種延後載入；`tests/e2e/live.cjs` 驗手機補行情，
  農業部的回應是假的、測試不連外）。CI：`.github/workflows/test.yml`。
- **回測結論（docs/backtest.md；2026-10-31 補齊 5 年後重跑，2022-11～2026-10 樣本外）**：往年同期判斷勝過舊法
  （偏便宜命中 62.5% vs 57.4%）→ 後端 t 改用往年同期，但看板依使用者要求仍不顯示貴賤，只給 LINE 推播判斷；
  季節低價多進貨平均 −0.7% → 不做；採收預判誤差中位數 21%、45～60 天勝過「價格不變」、區間命中 39%（App 有說明）；
  搭配種法選菜勝過固定單作（西螺 272 vs −14 元/天）。跨市場進貨（同品種）：中部運費 2 元/公斤幾乎沒省、不填運費反虧；
  北部/高雄看似省 2 成但多半是等級不同 → 比價頁附說明。零售：批發×倍數誤差中位數 21%，直接用舊零售價 8～15% → 先給零售價。
  2026-11-02 再測都沒贏 → 不採用、LINE 推播不改：往年同期要 2 個往年（偏便宜命中 62.5→61.9%）、S1 量價雙確認進貨
  （比每週固定 −1.0%；假設存放不損耗才 +3.4%）、S2 雜訊過濾（命中與差距都變差、訊號少 36%）。詳細頁的一年百分位／到貨量比只描述。

### 版本號規則
對外版本自 **v1.0.0** 起，之後**每次改版最後一碼 +1、逢 9 進位**：
`v1.0.0 → v1.0.1 → … → v1.0.9 → v1.1.0 → v1.1.1 → … → v1.1.9 → v1.2.0 → …`
（即單純的流水號，不再用「修 bug 進 Z、加功能進 Y」的 SemVer 語意。）
改版流程（五個地方同一版，`tests/core.test.cjs` 會比對）：`index.html` 的 `const VERSION`、`CHANGELOG` 最上面加一筆、
共用程式的 `<script src="….js?v=版本">`、`sw.js` 的 `V`（快取名稱與離線清單跟著換）、`version.json`（前端讀它跳「有新版本」）。
`?v=` 不可省：舊的 Service Worker 會拿快取裡的舊 `.js` 配新頁面，缺函式就整頁壞掉（2026-12-25 實測）。

### 更新內容彈窗（What's New）
- `const CHANGELOG=[{v,date,title,items:[…]}, …]`（最新在最上）＝每版更新摘要，同時是「設定→關於 App→更新內容」清單。
- **每次改版第一次開啟自動跳一次彈窗**：`maybeShowWhatsNew()`（啟動時呼叫）比對 `CHANGELOG[0].v` 與
  `localStorage.vs_seenver`，不同就 `openChangelog()` 並立刻寫入 `vs_seenver`（**看過或關掉都不再跳**）。
  所以「這版改了什麼」只提醒一次；要再看可到設定→關於 App→更新內容。
- **新版要記得在 `CHANGELOG` 最上面加一筆**（版本號、日期、items 簡短列出改動），否則彈窗不會顯示新內容。

### 架構原則
- **純前端 + 後端排程快取**：`index.html` 不含任何金鑰，只讀後端排程產出的靜態 JSON
  （唯一例外：`live.js` 直接讀農業部免金鑰的公開行情）。絕不白畫面：`loadIndex` / `loadWeather` /
  `loadEvents` 都有 shape 檢查 + try/catch，失敗回 demo 或空物件；`loadMarket` 讀不到就說讀不到。
- **CWA / 水利署 API 需授權金鑰、CORS 不保證** → 金鑰只放後端（`CWA_API_KEY` 環境變數 /
  GitHub Actions Secret），前端永遠不觸碰。
- **動態 `ghBase`**：`resolveGhBase()` 在 `*.github.io` 下解析出 repo 根，前端由此讀 JSON。
