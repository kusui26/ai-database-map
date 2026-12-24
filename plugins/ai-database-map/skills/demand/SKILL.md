---
name: demand
description: 路線・会社を指定して、輸送計画・ダイヤ検討の需要側材料（乗降トレンド・コロナ回復・将来人口と年齢）を分析する。/ai-database-map:demand 東急東横線 のように使う。
argument-hint: '<路線名または会社名> [観点（回復・将来・年齢・比較など）]'
---

「$0」の駅ごとの需要分析を、[transport-planning](../transport-planning/SKILL.md) の方法論で行う。
「$1」があれば観点の初期値として扱う。

1. **まず要件を聞く**（方法論 §1：何の検討材料か・対象路線・時間軸。
   **この段階でデータツールは呼ばない**。`presentForm` が使える環境なら**フォーム 1 枚**で聞く
   ——フォームは分析ではないので先に出してよい。無ければ文章で聞く）
2. 要件が揃ったら：`build_dataset`（`stations` に operators / routes をまとめて 1 回。`list_stations` を先に呼ばなくてよい
   ——件数と 0 件の案内も返る。pax の年ごとのキー＋rate_covid＋将来人口＋年齢・方法論のプリセット。将来の年は
   指標ごとに違う）→ ローカルで傾き・4 象限分類。
   乗降客数は駅にある全社の合計——他社と共用の駅は CSV の `operators` 列で見分ける
   （駅ごとに `get_station_detail` を呼ばない）。
   沿線**全体**の生産年齢人口・高齢化率（2020 年 → 2050 年）は `get_area_summary`（`line`）を 1 回——駅の値を足さない
3. 分類表＋根拠 → 限界（ダイヤ・断面・混雑は持たない／乗降≠通過需要／人口は需要の材料で乗降の予測ではない）＋出典
4. **図を出せる環境なら**：`rank_stations` に `present: "echarts"` を付けて返った option を
   **そのまま** `presentChart` に（4 象限など自作の図は脚注を自分で添える）。
   沿線の地図は `[{"type":"highlightStations","grps":[…]}]` を `render_map` → 保存 → `presentHtml`。
   結論・表・限界・出典は `presentDocument` にも書く（図だけで終わらせない）。
   図・地図・文書の 3 つとも出してから最後の答えを書く。
   道具をあとから読み込む環境（`ToolSearch` がある）では、要件が揃ったときに
   `render_map`・`presentChart`・`presentHtml`・`presentDocument` を 1 回でまとめて読み込む。
