#!/usr/bin/env bash
# 共通API 統合スモーク（正常系＋異常系）。
# 使い方: BASE=http://localhost:3300 bash tests/api.smoke.sh
#         BASE=https://ai-database-map.vercel.app bash tests/api.smoke.sh   # 本番にも当てられる
# 前提: 別プロセスでサーバ稼働（pnpm build && pnpm start）・.env の SUPABASE_* が読める。
#
# ⚠ ハザードの 2 つ（11・12）は**本番にこそ当てる**。外部 API とサーバからの静的アセット読み出しに
#   依存していて、**画面は正常に見えるのに中身だけ欠ける**壊れ方をするので、ローカルだけでは気づけない
#   （実際、浸水ナビの取りこぼしはこの形で見逃していた・docs/260824_flood.md §6.3）。
set -uo pipefail
BASE="${BASE:-http://localhost:3300}"
pass=0
fail=0

HTTP=""
BODY=""
get() { # url [urlencoded query key=val ...]
  local url="$1"
  shift
  local args=(-s -w $'\n%{http_code}' -G)
  for kv in "$@"; do args+=(--data-urlencode "$kv"); done
  local out
  out=$(curl "${args[@]}" "$url")
  HTTP="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
}
ok() {
  pass=$((pass + 1))
  echo "  ✓ $1"
}
ng() {
  fail=$((fail + 1))
  echo "  ✗ FAIL: $1  [http=$HTTP body=${BODY:0:160}]"
}

echo "BASE=$BASE"

# 1) health
get "$BASE/api/health"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r .ok)" = true ]; } && ok "health = {ok:true}" || ng "health"

# 2) metrics（全件）
#    ⚠ 件数を焼き込まない。P3b 当時の 488 のまま残っていて、データ追加で 796 になった今も
#      落ち続けていた（＝スモークが「いつも赤」で誰も見なくなる）。**正確な件数は
#      tests/catalog.test.ts が固定している**ので、ここは「返ってきているか」だけを見る。
get "$BASE/api/metrics"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.entries | length')" -gt 0 ]; } &&
  ok "metrics（$(echo "$BODY" | jq '.entries | length') entries）" || ng "metrics"

# 3) metrics?category=population（絞り込み）
get "$BASE/api/metrics" "category=population"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '[.entries[].category] | unique | .[0]')" = population ]; } &&
  ok "metrics?category=population" || ng "metrics category"

# 3b) guide（使い方ガイド・DB 不要・docs/261128_fix_PLAN_app_description.md §5）
#     できること 4 つと「試す」の例が返るか。言葉の正しさは tests/guide.test.ts が見ているので、ここは形だけ。
get "$BASE/api/guide"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.jobs | length')" = 4 ] &&
  [ "$(echo "$BODY" | jq -r '.jobs[0].examples[0].id')" = know ] &&
  [ "$(echo "$BODY" | jq -r '.tagline.longJa | length > 0')" = true ]; } &&
  ok "guide（できること 4 つ・例の質問）" || ng "guide"

# 4) stations?q=東京
get "$BASE/api/stations" "q=東京"
TOKYO_GRP=$(echo "$BODY" | jq -r '.[0].grp')
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.[0].stationName')" = 東京 ]; } &&
  ok "stations?q=東京 → #1 東京" || ng "stations q"

# 5) stations?bbox
get "$BASE/api/stations" "bbox=139.5,35.5,140.0,35.9"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq 'length')" -gt 0 ]; } && ok "stations?bbox" || ng "stations bbox"

# 6) stations?near
get "$BASE/api/stations" "near=139.767,35.681"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.[0].distM < 100')" = true ]; } &&
  ok "stations?near → 最寄 dist<100m" || ng "stations near"

# 7) geojson（全駅）
get "$BASE/api/stations/geojson"
NFEAT=$(echo "$BODY" | jq '.features | length')
{ [ "$HTTP" = 200 ] && [ "$NFEAT" = 9273 ]; } && ok "geojson 9273 features" || ng "geojson (features=$NFEAT)"

# 8) stations/[grp]（駅詳細・grp は '#' を含むためパスを URL エンコード）
GRP_ENC=$(jq -rn --arg s "$TOKYO_GRP" '$s|@uri')
get "$BASE/api/stations/$GRP_ENC"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.series | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '.station.stationName')" = 東京 ]; } &&
  ok "stations/[grp] 詳細（series あり）" || ng "station detail"

# 9) ranking
get "$BASE/api/ranking" "metric=pop_2020_1km" "order=desc" "limit=5"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.rows | length')" = 5 ] &&
  [ "$(echo "$BODY" | jq -r '.rows[0].rank')" = 1 ]; } && ok "ranking Top5" || ng "ranking"

# 9b) ranking の上限・近い順・距離（2026-12-11・不動産 PR-3・docs/261210_user_feedback_real_estate.md §6）
#     大手町から 30km・6,000 万円以下を近い順に。数は四半期ごとに入れ替わるので焼き込まず、関係を見る：範囲の中＋外＝範囲なしの
#     駅の数・行は近い順・どの値も「6,000 万円以下」と出る（6,005 未満）・距離の言い方がある。
OTEMACHI='大手町#1'
get "$BASE/api/ranking" "metric=condo70" "nearStation=$OTEMACHI" "withinM=30000" "limit=1"
ALL_30KM=$(echo "$BODY" | jq -r '.total')
get "$BASE/api/ranking" "metric=condo70" "nearStation=$OTEMACHI" "withinM=30000" "max=6000" "sort=distance" "limit=100"
WITHIN_30KM=$(echo "$BODY" | jq -r '.total')
ABOVE_30KM=$(echo "$BODY" | jq -r '.outOfBoundsCount')
{ [ "$HTTP" = 200 ] && [ "$WITHIN_30KM" -gt 0 ] && [ "$ABOVE_30KM" -gt 0 ] &&
  [ $((WITHIN_30KM + ABOVE_30KM)) = "$ALL_30KM" ] &&
  [ "$(echo "$BODY" | jq -r '[.rows[].distM] | . == sort')" = true ] &&
  [ "$(echo "$BODY" | jq -r '[.rows[].value] | all(. < 6005)')" = true ] &&
  [ "$(echo "$BODY" | jq -r '.bounds.labelJa')" = "6,000 万円以下" ] &&
  [ "$(echo "$BODY" | jq -r '.sort')" = distance ] &&
  [ "$(echo "$BODY" | jq -r '.rows[0].distanceJa | test("^[0-9.]+k?m$")')" = true ]; } &&
  ok "ranking：大手町から 30km・6,000 万円以下・近い順（中 ${WITHIN_30KM}・外 ${ABOVE_30KM}・先頭 $(echo "$BODY" | jq -r '.rows[0] | "\(.name) \(.distanceJa)"')）" ||
  ng "ranking の上限・近い順"

# 9c) 色分けの上限と同心円（同じ PR-3）：段は上限で替えない・上限より高い駅に印・印の数は順位表の範囲の外の数と同じ
#     （画面に出る値で比べる閾値が、サーバの TypeScript と SQL で食い違わない）・near: のエリアには起点と同心円。
get "$BASE/api/stations/classes" "metric=condo70" "area=near:$OTEMACHI@30000"
PLAIN_CLS=$(echo "$BODY" | jq -c '[.stations[].cls]')
get "$BASE/api/stations/classes" "metric=condo70" "area=near:$OTEMACHI@30000" "max=6000"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -c '[.stations[].cls]')" = "$PLAIN_CLS" ] &&
  [ "$(echo "$BODY" | jq -r '.limit.withinCount')" = "$WITHIN_30KM" ] &&
  [ "$(echo "$BODY" | jq -r '.limit.aboveCount')" = "$ABOVE_30KM" ] &&
  [ "$(echo "$BODY" | jq -r '[.stations[] | select(.aboveMax == true)] | length')" = "$ABOVE_30KM" ] &&
  [ "$(echo "$BODY" | jq -r '.rings[0].origin.grp')" = "$OTEMACHI" ] &&
  [ "$(echo "$BODY" | jq -c '.rings[0].radiiM')" = "[10000,20000,30000]" ]; } &&
  ok "classes：上限より高い ${ABOVE_30KM} 駅に印（順位表と同じ数）・段はそのまま・同心円 $(echo "$BODY" | jq -r '.rings[0].labelsJa | join("・")')" ||
  ng "classes の上限・同心円"

# 9e) 値の添え書きと起点からの距離（2026-12-12・不動産 PR-4・D-12）：70㎡換算の順位表の行と色分けの駅に「208件・平均築31.2年」、
#     起点の駅から N m の色分けの駅に距離。**地図のホバーの距離と一覧の距離が同じ**（同じ DB の関数）——近い順の 100 駅で突き合わせる。
#     ほかの指標・エリアには付かない（応答は以前と同じ形）。
get "$BASE/api/ranking" "metric=condo70" "nearStation=$OTEMACHI" "withinM=30000" "sort=distance" "limit=100"
RANK_DIST=$(echo "$BODY" | jq -c '[.rows[] | {key: .grp, value: .distanceJa}] | from_entries')
RANK_NOTES=$(echo "$BODY" | jq -r '[.rows[] | .noteJa // "" | test("^[0-9,]+件・平均築[0-9.]+年$")] | all')
get "$BASE/api/stations/classes" "metric=condo70" "area=near:$OTEMACHI@30000" "max=6000"
CLS_DIST=$(echo "$BODY" | jq -c '[.stations[] | {key: .grp, value: .distanceJa}] | from_entries')
{ [ "$HTTP" = 200 ] && [ "$RANK_NOTES" = true ] &&
  [ "$(echo "$BODY" | jq -r '[.stations[] | .distanceJa != null] | all')" = true ] &&
  [ "$(echo "$BODY" | jq -r '[.stations[] | .noteJa // "" | test("件")] | all')" = true ] &&
  [ "$(jq -rn --argjson r "$RANK_DIST" --argjson c "$CLS_DIST" '[$r | to_entries[] | $c[.key] == .value] | all and (($r | length) == 100)')" = true ]; } &&
  ok "添え書きと距離：順位表の行に件数と平均築年数・色分けの駅の距離は近い順の 100 駅で一覧と同じ（例 $(echo "$BODY" | jq -r '.stations[0] | "\(.grp) \(.distanceJa) \(.noteJa)"')）" ||
  ng "添え書きと距離"
get "$BASE/api/stations/classes" "metric=condo70" "area=pref:13"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '[.stations[] | has("distanceJa")] | any')" = false ] &&
  [ "$(echo "$BODY" | jq -r '[.stations[] | has("noteJa")] | all')" = true ]; } &&
  ok "classes：東京都（起点なし）は距離なし・添え書きあり" || ng "classes pref:13 の距離・添え書き"
get "$BASE/api/stations/classes" "metric=pop_2020_1km" "area=near:$OTEMACHI@5000"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '[.stations[] | has("noteJa")] | any')" = false ] &&
  [ "$(echo "$BODY" | jq -r '[.stations[] | has("distanceJa")] | all')" = true ]; } &&
  ok "classes：人口（添え書きの無い指標）は距離だけ" || ng "classes 人口の距離・添え書き"

# 9d) 異常系：近い順は起点と組で・下限＞上限・数でない上限 → 400
get "$BASE/api/ranking" "metric=condo70" "sort=distance"
[ "$HTTP" = 400 ] && ok "ranking：起点なしの近い順 → 400" || ng "sort=distance without near should 400"
get "$BASE/api/ranking" "metric=condo70" "min=6000" "max=3000"
[ "$HTTP" = 400 ] && ok "ranking：下限＞上限 → 400" || ng "min > max should 400"
get "$BASE/api/stations/classes" "metric=condo70" "area=near:$OTEMACHI@30000" "max=abc"
[ "$HTTP" = 400 ] && ok "classes：数でない上限 → 400" || ng "classes max=abc should 400"

# 10) growth
get "$BASE/api/growth" "x=pop_gr_2020_2015_2km" "y=rate_covid" "prefecture=千葉県"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.points | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '.clusterCount')" -ge 1 ]; } && ok "growth（散布＋クラスタ）" || ng "growth"

# 11) hazard/catalog（自己記述カタログ）
get "$BASE/api/hazard/catalog"
CATALOG="$BODY"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.layers | length')" -ge 15 ] &&
  [ "$(echo "$BODY" | jq -r '.disclaimerJa | length > 0')" = true ]; } &&
  ok "hazard/catalog（レイヤ＋免責）" || ng "hazard catalog"

# 12) hazard/point（亀有駅＝荒川・中川の氾濫域）
#     ここは「200 が返る」では足りない。**画面は正常に見えるのに中身が欠ける**劣化を捕まえる：
#     ①メッシュがサーバから読めているか（標高が返るか）②浸水ナビが届いているか（河川が返るか）。
#     ②は初回だけ落ちることがあるので、落ちたら 1 度だけ取り直す（`s-maxage=30` で再訪すれば取れる）。
get "$BASE/api/hazard/point" "lon=139.847" "lat=35.7645" "placeJa=亀有駅"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.verdict.level')" = danger ] &&
  [ "$(echo "$BODY" | jq -r '.hazards | length > 0')" = true ]; } &&
  ok "hazard/point（亀有＝danger・該当あり）" || ng "hazard point"

{ [ "$(echo "$BODY" | jq -r '.terrain.elevMeanM != null')" = true ]; } &&
  ok "hazard/point：標高が返る（サーバからメッシュを読めている）" || ng "hazard point mesh"

NRIVER=$(echo "$BODY" | jq '.rivers | length')
if [ "$NRIVER" = 0 ]; then
  sleep 35
  get "$BASE/api/hazard/point" "lon=139.847" "lat=35.7645" "placeJa=亀有駅"
  NRIVER=$(echo "$BODY" | jq '.rivers | length')
fi
[ "$NRIVER" -gt 0 ] &&
  ok "hazard/point：河川が返る（浸水ナビが届いている・$NRIVER 本）" ||
  ng "hazard point rivers（浸水ナビに届いていない）"

# 12b) 区域の**すぐ外**で「その場に留まる」と言わない（§6.2 の追記・PR-4d）。
#      実測で見つけた座標：土石流警戒区域の約 10m 外。ここが 'stay' に戻ったら落ちる。
get "$BASE/api/hazard/point" "lon=139.071025" "lat=35.124252" "placeJa=区域の縁"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.verdict.evacuation')" = null ] &&
  [ "$(echo "$BODY" | jq -r '[.neighbours[] | select(.source == "tile")] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '.verdict.headlineJa | contains("20m")')" = true ]; } &&
  ok "hazard/point：区域のすぐ外は「留まってよい」と言わない" || ng "hazard point boundary"

# 12c) キキクル（表示専用）が地点の答えに混ざっていない（決定 5・§9.1）。
#      混ざっていると {basetime} 入りの URL を気象庁に投げ、無関係な注記も出る。
{ [ "$(echo "$BODY" | jq -r '[.coverageNotesJa[] | select(contains("10 分ごとに更新"))] | length')" -eq 0 ] &&
  [ "$(echo "$BODY" | jq -r '[.hazards[] | select(.layerKey | startswith("kikikuru"))] | length')" -eq 0 ]; } &&
  ok "hazard/point：キキクルは地点の答えに混ざらない（注記 $(echo "$BODY" | jq '.coverageNotesJa | length') 件）" ||
  ng "hazard point kikikuru leak"

# 13) hazard/alerts（いまの警戒状況）
#     平時はほぼ全域が「発表なし」なので、**中身ではなく骨格**を見る：
#     区域が解決できているか（＝逆ジオ＋対応表が動いているか）と、限界の 1 文が必ず入るか。
get "$BASE/api/hazard/alerts" "lon=139.847" "lat=35.7645" "placeJa=亀有駅"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.area.municipalityJa')" = 葛飾区 ] &&
  [ "$(echo "$BODY" | jq -r '.area.areas[0].code')" = 1312200 ]; } &&
  ok "hazard/alerts（区域を解決できている）" || ng "hazard alerts area"

# ⚠ 「土砂災害警戒情報」を限界として数えていたが、**r8 では危険度（コード 49）として拾えるようになった**
#    ので限界から外した（Phase 3 PR1）。ここが見るのは**避難情報の主語**——
#    「避難指示を出すのは市町村」と必ず書いてあることと、「安全」と言っていないこと。
{ [ "$(echo "$BODY" | jq -r '[.limitationsJa[] | select(contains("市町村"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '[.limitationsJa[] | select(contains("避難情報"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '.headlineJa | contains("安全")')" = false ]; } &&
  ok "hazard/alerts（限界を明示・「安全」と言わない）" || ng "hazard alerts wording"

# 13a) 区域を特定できないときの言い方（G6・docs/260916_ops_guard.md）。
#      ⚠ 上流は**海上・国外でも、不調のときでも同じ `{}`** を返し、しかも**同じ海上の地点が
#      即答のときと 10 秒返らないときがある**（2026-09-16 実測）。どちらの枝に入るかは日によって
#      変わるので、**枝ではなく不変条件**を見る：黙らないこと・「海上・国外です」と断定しないこと。
get "$BASE/api/hazard/alerts" "lon=145" "lat=35"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.area')" = null ] &&
  [ "$(echo "$BODY" | jq -r '[.notesJa[] | select(contains("一時的"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '[.notesJa[] | select(contains("海上・国外の可能性があります"))] | length')" = 0 ]; } &&
  ok "hazard/alerts：特定できないとき、黙らず・海上と断定しない" || ng "hazard alerts 海上の言い方"

# 13b) キキクル：カタログの `timesUrl` から最新時刻を解決し、実タイルが 200 で返るか。
#      これは**気象庁の配信を直接**叩く（自前サーバを経由しない設計・§7.4）。
#      配信の形が変わると、地図には 404 が並ぶだけで**何も出ないまま静かに壊れる**ので、ここで見る。
TIMES_URL=$(echo "$CATALOG" | jq -r '[.layers[] | select(.tile.timesUrl != null) | .tile.timesUrl][0]')
KIKI_URL=$(echo "$CATALOG" | jq -r '[.layers[] | select(.tile.timesUrl != null) | .tile.url][0]')
if [ -n "$TIMES_URL" ] && [ "$TIMES_URL" != null ]; then
  TIMES=$(curl -s --max-time 20 "$TIMES_URL")
  BT=$(echo "$TIMES" | jq -r '[.[] | select(.elements == null or (.elements | index("land")))] | max_by(.basetime) | .basetime')
  MB=$(echo "$TIMES" | jq -r '[.[] | select(.elements == null or (.elements | index("land")))] | max_by(.basetime) | .member')
  VT=$(echo "$TIMES" | jq -r '[.[] | select(.elements == null or (.elements | index("land")))] | max_by(.basetime) | .validtime')
  # 富山県のあたり（z=9）。色の有無は天気次第なので**見ない**——見るのは 200 が返ることだけ。
  TILE=${KIKI_URL//\{basetime\}/$BT}
  TILE=${TILE//\{member\}/$MB}
  TILE=${TILE//\{validtime\}/$VT}
  TILE=${TILE//\{z\}/9}
  TILE=${TILE//\{x\}/450}
  TILE=${TILE//\{y\}/199}
  HTTP=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$TILE")
  BODY="$TILE"
  { [ "$HTTP" = 200 ] && [ -n "$BT" ] && [ "$BT" != null ] && [[ "$TILE" != *"{"* ]]; } &&
    ok "キキクル：最新時刻（${BT}・${MB}）を差し込んでタイルが 200" || ng "kikikuru tile"
else
  ng "kikikuru timesUrl がカタログに無い"
fi

# 13c) hazard/evacuation（避難先）
#      平時でも中身が出る（指定の一覧は常にある）ので、**種別の絞り込み**まで見る。
#      ①亀有＝洪水で 1 件以上返る ②各件がその種別に指定されている ③限界の 3 点が入っている。
get "$BASE/api/hazard/evacuation" "lon=139.847" "lat=35.7645" "placeJa=亀有駅" "for=flood"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.forDisasterJa')" = 洪水 ] &&
  [ "$(echo "$BODY" | jq '.sites | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '[.sites[] | select(.disastersJa | index("洪水") | not)] | length')" -eq 0 ]; } &&
  ok "hazard/evacuation（洪水に対応した場所だけ・$(echo "$BODY" | jq '.sites | length') 件）" ||
  ng "hazard evacuation flood"

{ [ "$(echo "$BODY" | jq -r '[.limitationsJa[] | select(contains("開設されているか"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '[.limitationsJa[] | select(contains("直線距離"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '[.limitationsJa[] | select(contains("指定避難所"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '.siteKindJa')" = 指定緊急避難場所 ]; } &&
  ok "hazard/evacuation（限界を明示・「開いている」と言わない）" || ng "hazard evacuation wording"

# 13d) 種別を変えると**別のレイヤ**を見る（洪水用を土砂災害に使い回さない・§11 リスク 10）
get "$BASE/api/hazard/evacuation" "lon=139.0786" "lat=35.1043" "placeJa=熱海駅" "for=landslide"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.forDisaster')" = landslide ] &&
  [ "$(echo "$BODY" | jq -r '[.sites[] | select(.disastersJa | index("崖崩れ・土石流・地滑り") | not)] | length')" -eq 0 ]; } &&
  ok "hazard/evacuation（土砂は土砂の指定だけ）" || ng "hazard evacuation landslide"

# 13d-2) 区域との重なりを**実際に答えている**か（§6.3 の優先順位を避難先にも適用・PR-4c）。
#        メッシュを持たない土砂でも、公式タイルの画素で答えられるようになった。
#        「不明」しか返らない状態に戻ったら落ちる。
get "$BASE/api/hazard/evacuation" "lon=136.99" "lat=36.85" "placeJa=氷見駅" "for=landslide"
{ [ "$HTTP" = 200 ] &&
  [ "$(echo "$BODY" | jq '[.sites[] | select(.hazardAreaSource == "tile")] | length')" -gt 0 ]; } &&
  ok "hazard/evacuation（土砂でも重なりを答える・タイル $(echo "$BODY" | jq '[.sites[] | select(.hazardAreaSource == "tile")] | length') 件）" ||
  ng "hazard evacuation area by tile"

# 13e) 異常系：災害種別が無い → 400（既定で洪水に倒さない・§11 リスク 10）
get "$BASE/api/hazard/evacuation" "lon=139.847" "lat=35.7645"
[ "$HTTP" = 400 ] && ok "hazard/evacuation：災害種別なし → 400" || ng "evacuation missing for should 400"

# 13f) hazard/escape（脱出方向・§8.6）。亀有は区域の中なので、必ず向きが返る。
get "$BASE/api/hazard/escape" "lon=139.84756" "lat=35.76656" "placeJa=亀有駅" "for=flood"
ESCAPE_LON=$(echo "$BODY" | jq -r '.direction.lon')
ESCAPE_LAT=$(echo "$BODY" | jq -r '.direction.lat')
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.inside')" = true ] &&
  [ "$(echo "$BODY" | jq -r '.direction.bearingJa')" != null ] &&
  [ "$(echo "$BODY" | jq -r '[.limitationsJa[] | select(contains("直線距離"))] | length')" -gt 0 ] &&
  [ "$(echo "$BODY" | jq -r '.headlineJa | test("移動してください|避難してください")')" = false ]; } &&
  ok "hazard/escape（$(echo "$BODY" | jq -r '.direction.bearingJa')へ$(echo "$BODY" | jq -r '.direction.distanceJa')・経路とは言わない）" ||
  ng "hazard escape direction"

# 13g) ⚠ **出口が本当に区域の外か**を、地点 API に投げて確かめる。
#      メッシュは公式タイルより薄いことがある（§11 リスク 7c）ので、ここが食い違うと
#      「地図は塗られているのに、そちらへ向かえ」と言うことになる。
get "$BASE/api/hazard/point" "lon=$ESCAPE_LON" "lat=$ESCAPE_LAT" "placeJa=出口"
{ [ "$HTTP" = 200 ] &&
  [ "$(echo "$BODY" | jq '[.hazards[] | select(.layerKey | startswith("flood"))] | length')" -eq 0 ]; } &&
  ok "hazard/escape：出口は地点 API でも洪水の該当ゼロ（地図と食い違わない）" ||
  ng "hazard escape target disagrees with point"

# 13h) メッシュを持たない災害は「出せません」と言う（**「区域の外」と言い換えない**）
get "$BASE/api/hazard/escape" "lon=139.84756" "lat=35.76656" "for=landslide"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.direction')" = null ] &&
  [ "$(echo "$BODY" | jq -r '.inside')" = null ] &&
  [ "$(echo "$BODY" | jq -r '.headlineJa | contains("出せませんでした")')" = true ]; } &&
  ok "hazard/escape：メッシュが無い災害は出せないと言う" || ng "hazard escape unavailable"

# 13i) 異常系：災害種別が無い → 400
get "$BASE/api/hazard/escape" "lon=139.84756" "lat=35.76656"
[ "$HTTP" = 400 ] && ok "hazard/escape：災害種別なし → 400" || ng "escape missing for should 400"

# 14) hazard/point 異常系：座標が無い → 400
get "$BASE/api/hazard/point" "lat=35.7645"
[ "$HTTP" = 400 ] && ok "hazard/point：座標なし → 400" || ng "hazard point missing lon should 400"

# 15) 異常系：不正 metric key → 400
get "$BASE/api/ranking" "metric=__not_a_metric__"
[ "$HTTP" = 400 ] && ok "不正 metric → 400" || ng "invalid metric should 400"

# 16) 異常系：rankable でない key → 400
get "$BASE/api/ranking" "metric=pop_lowbase_2020_1km"
[ "$HTTP" = 400 ] && ok "rankable 外 metric → 400" || ng "non-rankable should 400"

# 17) 異常系：存在しない駅 → 404
get "$BASE/api/stations/__nope__"
[ "$HTTP" = 404 ] && ok "未存在の駅 → 404" || ng "missing station should 404"

# 18) おすすめ駅（/api/recommend）は 2026-11 に外した（docs/261110_fix_PLAN.md §3）。
#     古い共有リンクや外からの呼び出しは 404 になる（ほかの口に流さない）。
get "$BASE/api/recommend" "municipality=横浜市"
[ "$HTTP" = 404 ] && ok "recommend：外したので 404" || ng "recommend should be gone (http=$HTTP)"

# 18a) ハザードのルートが上流を守っているか（260916 G5）。
#      **上流には触れずに**測る——座標を欠いたクエリは検証で 400 になるが、
#      レート制限はその**手前**にあるので窓は減る。だから連射しても気象庁・国土地理院は叩かない。
#      ローカルだけ（本番は Vercel が IP を上書きするので、実利用者を巻き込む）。
case "$BASE" in
  http://localhost* | http://127.0.0.1*)
    for route_limit in "point:31" "alerts:21" "evacuation:21" "escape:21"; do
      route="${route_limit%%:*}"
      tries="${route_limit##*:}"
      # ルートごとに別の IP を名乗る（バケツを分け、他の検査を巻き込まない）。
      ip="10.254.0.$(echo "${route}" | wc -c | tr -d ' ')"
      for _ in $(seq 1 "$tries"); do
        out=$(curl -s -w $'\n%{http_code}' -H "x-real-ip: $ip" "$BASE/api/hazard/${route}?placeJa=x")
        HTTP="${out##*$'\n'}"
        BODY="${out%$'\n'*}"
      done
      { [ "$HTTP" = 429 ] && [ "$(echo "$BODY" | jq -r .error.code)" = RATE_LIMITED ]; } &&
        ok "hazard/${route}：上限を超えると 429（上流には行かない）" ||
        ng "hazard/${route} の上限（http=${HTTP}）"
    done

    # カタログは上流を叩かないので制限しない（守るものが無い）。
    for _ in $(seq 1 25); do get "$BASE/api/hazard/catalog"; done
    [ "$HTTP" = 200 ] && ok "hazard/catalog：静的なので制限しない" || ng "hazard/catalog が制限されている"
    ;;
  *) echo "  · ハザードの上限はローカルのみ（本番は実利用者を巻き込む）" ;;
esac

# 18b) バスが 1 路線だけの場所（/api/transit/*・docs/transit_data.md §10）。値は時刻表を取り直すと動くので、つじつまだけを見る。
get "$BASE/api/transit"
{ [ "$HTTP" = 200 ] &&
  [ "$(echo "$BODY" | jq '((.population - ([.classes[].people] | add)) | fabs) <= 5')" = true ] &&
  [ "$(echo "$BODY" | jq '.oneLine.share > 0.05 and .oneLine.share < 0.15')" = true ] &&
  [ "$(echo "$BODY" | jq -r '.summaryJa[0] | test("約 .+ 万人")')" = true ]; } &&
  ok "transit：全国（$(echo "$BODY" | jq -r '.oneLine.peopleJa')・$(echo "$BODY" | jq -r '.timetablesTakenOn') の時刻表）" || ng "transit nation"

get "$BASE/api/transit/municipalities" "q=土佐清水"
MUNI=$(echo "$BODY" | jq -r '.municipalities[0].code')
{ [ "$HTTP" = 200 ] && [ "$MUNI" = 39209 ]; } && ok "transit：まちを名前で探す（土佐清水 → ${MUNI}）" || ng "transit municipality search"

get "$BASE/api/transit/municipalities/$MUNI"
TRANSIT_LINE=$(echo "$BODY" | jq -r '.districts[0].lines[0].id')
TRANSIT_LON=$(echo "$BODY" | jq -r '.districts[0].lon')
TRANSIT_LAT=$(echo "$BODY" | jq -r '.districts[0].lat')
{ [ "$HTTP" = 200 ] &&
  [ "$(echo "$BODY" | jq '((.oneLine.people - ([.districts[].people] | add)) | fabs) <= (.districts | length)')" = true ] &&
  [ "$(echo "$BODY" | jq '(.cells.one | length) >= (.districts | length)')" = true ] &&
  [ "$(echo "$BODY" | jq '[.lines[].id] as $ids | all(.districts[].lines[].id; . as $id | $ids | index($id) != null)')" = true ]; } &&
  ok "transit：まち（$(echo "$BODY" | jq -r '.summaryJa[0]' | cut -c1-80)…・地区の和が合う）" || ng "transit municipality"

# 地区の名前を置く所を押すと、そこは「1 路線だけ」で、来る路線も同じ（まちの表と、場所の答えが食い違わない）。
get "$BASE/api/transit/point" "lon=$TRANSIT_LON" "lat=$TRANSIT_LAT"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.class.id')" = one ] && [ "$(echo "$BODY" | jq -r '.place.code')" = "$MUNI" ] &&
  [ "$(echo "$BODY" | jq --arg id "$TRANSIT_LINE" 'any(.lines[]; .id == $id)')" = true ]; } &&
  ok "transit：場所（$(echo "$BODY" | jq -r '.place.districtJa')・$(echo "$BODY" | jq -r '.lineCountJa')）" || ng "transit point"

get "$BASE/api/transit/lines/$TRANSIT_LINE"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.onlyThis.people <= .along.people and .onlyThis.people > 0')" = true ] &&
  [ "$(echo "$BODY" | jq --arg code "$MUNI" 'any(.municipalities[]; .code == $code)')" = true ]; } &&
  ok "transit：路線（$(echo "$BODY" | jq -r '.nameJa')・$(echo "$BODY" | jq -r '.trips.textJa')）" || ng "transit line"

# 何も無い所（十勝岳の東の山の中）でも、答えを返す。
get "$BASE/api/transit/point" "lon=142.9" "lat=43.5"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq -r '.lineCountJa')" = 見つからない ]; } && ok "transit：山の中は「見つからない」" || ng "transit point in the mountains"

get "$BASE/api/transit/sources"
{ [ "$HTTP" = 200 ] && [ "$(echo "$BODY" | jq '.total == (.timetables | length) and .total > 500')" = true ] &&
  [ "$(echo "$BODY" | jq '[.timetables[] | select(.pageUrl | test("consumerKey"))] | length')" = 0 ]; } &&
  ok "transit：使った時刻表の一覧（$(echo "$BODY" | jq -r '.total') 件）" || ng "transit sources"

get "$BASE/api/transit/point" "lon=100" "lat=35"
[ "$HTTP" = 400 ] && ok "transit：日本の範囲の外 → 400" || ng "transit point outside Japan should 400"
get "$BASE/api/transit/municipalities/14100"
[ "$HTTP" = 404 ] && ok "transit：政令指定都市の市のコード → 404（区ごと）" || ng "transit city code should 404"
get "$BASE/api/transit/lines/nope"
[ "$HTTP" = 400 ] && ok "transit：形の違う路線の番号 → 400" || ng "transit bad line id should 400"

# 19) キャッシュ指示（260916 G1）
#     **本番とローカルで見える文字列が違う**——Vercel の CDN は下流へ返すときに
#     `s-maxage` と `stale-while-revalidate` を落とす。だから「max-age があるか／無いか」だけを見る。
cache_control() { # url [urlencoded k=v ...]
  local url="$1"
  shift
  local args=(-s -o /dev/null -D - -G)
  for kv in "$@"; do args+=(--data-urlencode "$kv"); done
  curl "${args[@]}" "$url" | tr -d '\r' | grep -i '^cache-control:' | head -1
}

CC=$(cache_control "$BASE/api/stations/geojson")
{ echo "$CC" | grep -q "max-age=3600"; } &&
  ok "geojson：ブラウザ向けの寿命が届く（${CC#*: }）" || ng "geojson の max-age（${CC}）"

CC=$(cache_control "$BASE/api/ranking" "metric=pop_2020_1km" "limit=5")
{ echo "$CC" | grep -q "max-age=300"; } &&
  ok "ranking：ブラウザ向けの寿命が届く（${CC#*: }）" || ng "ranking の max-age（${CC}）"

# ⚠ 「いま」の警報は配り置きしない。ここに max-age が付いたら落とす。
CC=$(cache_control "$BASE/api/hazard/alerts" "lon=139.847" "lat=35.7645")
{ ! echo "$CC" | grep -qE "(^|[ ,])max-age="; } &&
  ok "hazard/alerts：ブラウザには持たせない（${CC#*: }）" || ng "alerts に max-age が付いている（${CC}）"

echo ""
echo "==== $pass passed / $fail failed ===="
[ "$fail" = 0 ] && echo "✅ ALL PASS" || echo "❌ FAILED"
exit "$fail"
