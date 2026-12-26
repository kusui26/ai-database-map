---
name: analyze-csv
description: AI Database Map の build_dataset で駅×指標の CSV を作り、ローカルの pandas で分析するときの作法。多数の駅の比較・スコアリング・相関・重み付き合成に使う。Use when analyzing many stations at once via the build_dataset MCP tool and local pandas.
---

# 駅×指標データセットのローカル分析

「横浜市の全駅を比較して」「おすすめの駅を点数化して」のような**多数の駅 × 複数指標**の分析は、
`get_station_detail` を駅数ぶん繰り返さず、CSV を 1 回で作ってローカルで分析する。

## 手順

1. **対象集合**：条件を決めて、そのまま `build_dataset` の `stations` に渡す
   （municipality は前方一致・「横浜市」で全区。operators / routes・bbox・near〔起点の駅名か grp と withinM・
   各駅に起点からの距離〕でも絞れる）。`list_stations` と同じセレクタで、件数（`stationCount`）・`truncated`・
   0 件の案内も返るので、`list_stations` を先に呼ばなくてよい（駅の一覧だけが要るときに使う）。
   `truncated: true` なら全件ではない——limit を上げるか条件を絞り、漏れの可能性を本文で言う。
2. **データセット生成**：`build_dataset` に
   `stations`（list_stations と同じセレクタ）か `grps` と、`metrics`（ファミリ名で足りる。
   例 `["pax", "rate_covid", "pop", "pop_gr", "lp_med", "lp_gr", "bus_n", "estab_n"]`。
   年齢の構成なら `["pop15_64_share", "pop65_share", "pop15_64_gr_pred", "pop65_gr_pred"]`）を渡す。
   応答は**列スキーマとプレビューだけ**で、値は `url` の CSV・列の意味と出典は `meta_url` にある。
   災害を条件に使うなら `includeHazard: true` で `hazard_` 列（順序尺度）を結合するか、
   `get_hazard_summary`（≤500 駅・事前計算）を使う。
3. **取得**：pandas は URL を直接読める。**meta も必ず読む**（単位・年次・半径・出典・注意）。

   ```python
   import json, urllib.request
   import pandas as pd

   df = pd.read_csv(url)  # build_dataset の url
   meta = json.load(urllib.request.urlopen(meta_url))
   print(meta["notes"], [c["key"] for c in meta["columns"]])
   ```

   再現性が要る作業では CSV・meta・スクリプトをファイルに保存して残す
   （リポジトリ利用時は `scripts/fetch_dataset.py` が同じことをする）。
   **置き場所**：母艦（MulmoTerminal / MulmoClaude）なら `artifacts/data/`、
   Claude Code 単体なら `./data/`。最後に「何をどこに保存したか」を 1 行で伝える。

4. **前処理（黙って使わない）**：
   - **欠損は空欄**（データ無し）。0 と混同しない。`df.isna().sum()` で列ごとに確認し、
     除外・補完のどちらにしても本文で件数を言う。将来推計人口（`pop_pred_*`）の空欄は、推計が無い駅（もとの年に人が
     いなかった。`notes` に名前が載る）。0 で埋めると「0 人になる」という推計になるので、外す。空欄でない 0 は推計の値。
   - **フラグ列（`role` が `flag`・1＝注意）は 2 種類**。どちらかは名前でなく、値の列の列メタ（応答の `columns`）で見分ける
     （`meta_url` の JSON では、注意だけのフラグの列に `noticeOnly: true` が付く。値の列の `noticeFlagKey` は、除外の
     フラグと同じ名前のことが多いので、それでは見分けない）：
     - `flag`＝母数が小さい・極端値。1 の行は**除外するか**、⚠ を付けて注記する。
     - `noticeFlag`＝注意だけ。値は使えるので**除外せず**、1 の駅を注記する——2025 年の人口の参考値 `pop_pooled_2025_*`
       （町の番号や区切りが変わった駅）・年齢不詳 `pop_ageunk_*`（補う前の年齢不詳が 10% 以上＝年齢の構成の多くを
       補った値）・コロナ前後比の被覆 `flag_covid`。`flag` も 1 の行は、そちらに従う。
5. **合成（スコアリング）するとき**：
   - 単位の違う値をそのまま足さない。**z-score か min-max で正規化してから**重み付き合成。
   - 重みは好みなので**先にユーザーに確認**する（勝手に決めて「おすすめ」と言わない）。
   - 災害リスクは**線形スコアに足さない**（順序尺度）。足切りか段階減点かをユーザーに確認し、
     言い方は hazard-reading スキルに従う（「安全」と言わない）。
6. **頑健性**：重みを ±20% 振って**順位が入れ替わるか**を確認し、僅差は僅差と言う。
7. **出典**：meta の `sources`（source / license / 対象列）を最後に列挙する。作り方の断り（`notes` の
   「…：2025年は国勢調査の小地域の人口を当サイトで割り振った値です。」など）も 1 回書く。
8. **URL の期限**：url / meta_url は**約 24 時間で失効**する（`expiresAt`）。失効・410 のときは
   build_dataset を呼び直す（保存済みの CSV があればそれを使い続けてよい）。

9. **図を出せる環境なら図も出す**：`presentChart` などがあるときは、CSV の分析結果に加えて
   サーバが作った option をそのまま渡す（[station-analysis の Canvas 節](../station-analysis/SKILL.md)）。
   自分で option を書き直さない。

## してはいけないこと

- カタログに無い列名を発明する（列は必ず build_dataset の応答・meta の `columns` から）
- 欠損やフラグ行を黙って集計に混ぜる
- 単位・半径・年次の違う列を正規化なしで足す
- 災害の列や結果に「安全」と書く・限界（notes）を削る
- 失効した URL に再試行を繰り返す（build_dataset を呼び直す）
