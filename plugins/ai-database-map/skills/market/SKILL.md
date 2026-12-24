---
name: market
description: 業種と候補駅（またはエリア）を指定して出店の商圏分析をする。/ai-database-map:market カフェ 横浜・武蔵小杉 のように使う。
argument-hint: '<業種> <候補駅やエリア（複数可）>'
---

業種「$0」・候補「$1」の商圏分析を、[market-analysis](../market-analysis/SKILL.md) の方法論で行う。

1. **まず要件を聞く**（方法論 §1：業種の対応区分・商圏半径・重視軸。
   **この段階でデータツールは呼ばない**。`presentForm` が使える環境なら**フォーム 1 枚**で聞く
   ——フォームは分析ではないので先に出してよい。無ければ文章で聞く）
2. 要件が揃ったら：候補駅は `search_stations` で grp 解決（エリアなら、その条件を `build_dataset` の `stations` に
   ——`list_stations` を先に呼ばなくてよい）→ `build_dataset`（業種別プリセット・radiusM=商圏）→
   ローカルで需要×競合の比較
3. 比較表＋候補駅を 1 駅 1 行（強み・弱み——方法論の「答えの形」）→ 限界（最初の行は方法論の推奨文をそのまま：
   売上＝2021 年調査＝2020 年の売上（コロナ）・按分推計。ほかに従業者＝昼間 proxy・地価は賃料ではない）＋出典
4. **図を出せる環境なら**：駅ごとの図は `get_station_detail` に `present: "echarts"` を付けて
   返った option を**そのまま** `presentChart` に。比較の図を自分で作るなら脚注を自分で添える。
   地図は候補駅を `[{"type":"highlightStations","grps":[…]}]` で `render_map` → 保存 → `presentHtml`。
   結論・表・限界・出典は `presentDocument` にも書く（図だけで終わらせない）。
   図・地図・文書の 3 つとも出してから最後の答えを書く。
   道具をあとから読み込む環境（`ToolSearch` がある）では、要件が揃ったときに
   `render_map`・`presentChart`・`presentHtml`・`presentDocument` を 1 回でまとめて読み込む。
