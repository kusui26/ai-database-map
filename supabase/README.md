# supabase — DB スキーマ / migrations（P2a）

クラウド経路（Docker 不要）でクラウドの Supabase プロジェクト（東京）へ migrations を適用する。
物理設計は plan_fable §2.2-②（列レジストリ方式）、セキュリティは .claude/CLAUDE.md §8（RLS・最小権限）。

## 前提

- `.env`（gitignore）に `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_DB_URL`
- Supabase CLI。brew が使えない環境では GitHub Releases のバイナリを使う（**shim `supabase` と `supabase-go` を同一ディレクトリに展開**して PATH に追加）:
  ```bash
  mkdir -p ~/.local/share/supabase
  curl -sL https://github.com/supabase/cli/releases/download/v2.109.1/supabase_2.109.1_darwin_arm64.tar.gz | tar -xzf - -C ~/.local/share/supabase
  export PATH="$HOME/.local/share/supabase:$PATH"
  ```
- `psql`（検証用）

## migrations

| ファイル                    | 内容                                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `*_init_schema.sql`         | postgis/pg_trgm、`stations`（geom generated）・`metric_columns`・`station_values`、GiST/trgm index、RLS ＋ anon SELECT ポリシー ＋ GRANT |
| `*_seed_metric_columns.sql` | `catalog.json` → `metric_columns` 488行（`pipeline/build_seed.py` が生成）                                                               |
| `*_tighten_anon_grants.sql` | anon/authenticated を SELECT のみに厳格化（TRUNCATE/REFERENCES/TRIGGER を剥奪）                                                          |
| `*_station_values_float4.sql` | `station_values.value` を `double precision` → `real`（容量 −46MB・260816）。⚠ **空の DB に適用すること**（データが入っているとテーブルを書き換え、ディスクのピークが 2 倍になる）|
| `*_anon_select_only.sql` ／ `*_revoke_maintain_from_anon.sql` | anon/authenticated を**文字どおり SELECT のみ**に（Supabase の既定は `public` の新規テーブルに `arwdDxtm` を付与するため・260816）|
| `*_lines.sql` | 路線（運行系統・駅データ.jp）`lines` と路線の駅 `line_stations`（261008 L1）。投入は `pipeline/load_lines.py`。法令上の路線 `station_routes` は残す |
| `*_lines_filter.sql` | 述語 `station_matches_filters` と `rank_by_column`・`scatter_points`・`list_stations` に路線コード `line_cds`（どれかの路線・ほかとは AND）、一覧 `line_names()`（261008 L2）。`line_cds` は default null なので旧版のアプリもそのまま呼べる。検証は `pipeline/golden_lines_test.py` |
| `*_area_values.sql` | エリアの区域の値（261010 B5a）：区域の指標 `area_metrics`（カタログの写し）・区域 `areas`（行政区域と沿線）・値 `area_values`（double precision）。投入は `pipeline/load_area_values.py`、検証は `pipeline/golden_area_values_test.py`（`docs/area_values.md`） |
| `*_area_summary.sql` | エリアの要約と色分けの関数（261010 B5b）：`area_rows`（区域の行と内訳の子）・`area_catalog`・`area_station_stats`（駅の分布・⚠ を除く）・`station_metric_values`（色分けの値）・`area_station_counts`。どれも `security invoker`・`set extra_float_digits = 3`（PostgREST の接続の設定のまま real を jsonb にすると有効 6 桁に丸まる）。検証は `pipeline/golden_area_summary_test.py` |
| `*_jsonb_number_precision.sql` | jsonb で返す `dataset_rows`・`scatter_points` に `extra_float_digits = 3`（261010・B5 で見つけたこと 1）。PostgREST の接続の設定のまま real を jsonb にすると有効 6 桁に丸まっていた（東京都の 20km の人口 12,407,970 → 12,408,000）。検証は `pipeline/golden_number_precision_test.py` |
| `*_station_filter_set.sql` | 駅の絞り込みを「条件に合う駅の集合」`stations_matching_filters` にし、5 つの RPC（rank_by_column・scatter_points・list_stations・area_station_stats・station_metric_values）をそれで絞る（引数・返り値は以前のまま）。古い述語 `station_matches_filters`・`station_matches_railway` は落とした（261010・B5 で見つけたこと 2）。会社・路線などで絞ると約 160ms → 数 ms。検証は `pipeline/golden_station_filter_test.py` |
| `*_point_mesh_cells.sql` | 地点のまわりを数える（2026-12-08・261208 PR-1）：正積図法を SRID 990001 として `extensions.spatial_ref_sys` に登録・格子の決まり `mesh_grids`・セルの値 `mesh_cells_250`（国勢調査と R6・47 列）と `mesh_cells_500`（経済センサス・6 列）・関数 `point_mesh_values(in_lon, in_lat, in_radius_m)`（駅の値と同じ按分・jsonb・plpgsql で範囲の外は 22023）。足すだけ（既存の表と関数は変えない）。投入は `pipeline/load_mesh_cells.py`、検証は `pipeline/golden_point_mesh_test.py`（当てる前は `--trial`） |
| `*_station_age_profiles.sql` | 年齢別の人口のグラフ用の表（2026-11-25・人口の年齢 PR-3）：`station_age_profiles`（1 駅 1 行・`counts integer[]`＝[半径 6][年 8][区分 4]・`unknown integer[]`＝[半径 6][実績の年 2]）と関数 `station_age_profile(in_grp)`（48 行・半径・年・推計の印・4 区分・補う前の年齢不詳）。配列の並びは関数と `pipeline/load_station_age.py` だけが知る。足すだけ（既存の表と関数は変えない）。**アプリより先に当てる**（駅詳細が関数を呼ぶ）。検証は `pipeline/golden_station_age_profile_test.py` |
| `*_rank_by_column_page.sql` | 順位表の 1 ページ（2026-12-11・不動産 PR-3・`docs/261210_user_feedback_real_estate.md` §6）：関数 `rank_by_column_page`＝`rank_by_column` に値の範囲（`value_min` 以上・`value_below` より小さい。閾値は画面に出る値で比べるようにアプリが作る）と近い順（`sort_by='distance'`）を足し、`{total, out_of_bounds, rows}` の jsonb で返す（範囲の中が 0 駅でも範囲の外の数を返す）。同じ値の駅の並びは grp で決める。数は `extra_float_digits = 0` と double precision で、`rank_by_column` を PostgREST が書いたときと同じ有効 15 桁。足すだけ（`rank_by_column` はそれを呼ぶ前のアプリのために残す）。検証は `pipeline/golden_rank_page_test.py` |
| `*_mesh_cells_pop_2025.sql` | 地点のまわりの 2025 年の人口（2026-12-23・`docs/261222_PLAN_population_2025_update.md` §7.3）：`mesh_cells_250` の最後に列 `pop_2025 real` を足し、`point_mesh_values` の足し算に 1 つ加える（54 の値）。区画の数 `cells_250` は、2025 年にだけ人のいるセルを数えない（推計も年齢も無い所を「0 人」と言わないため）。ほかの足し算・守り・権限は前と同じ（`pipeline/mesh_cells_test.py` が 1 字ずつ比べる）。列はすぐ付く（既定値なし）ので表を書き換えない。前のアプリは知らない key を読み飛ばすので、**アプリより先に当てる**（新しいアプリは、値が 1 つでも欠けるとエラーにする）。値は `pipeline/load_mesh_cells.py` が入れる |
| `*_search_stations_fold_ke.sql` | 駅名の検索で「ヶ」の書き方をそろえる（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.2）：関数 `fold_ke`（ヶ・ヵ・が・ガ → ケ）で駅名・検索名と打った言葉の両方をそろえてから比べる（「霞が関」→ 霞ヶ関）。索引 2 つもそろえた名前で作り直し、前の 2 つは落とす（この索引は、次の `*_search_stations_as_written.sql` で落とした）。引数・返り値・件数・並べ方は以前のまま（打ったとおりの駅名で当たる駅が先、ほかは乗降の多い順）。前のアプリもそのまま動くので、**アプリより先に当ててよい**。戻し方は migration の頭に書いた。そろえる字はアプリの照合の鍵（`src/ai/area/keys.ts`）と同じ。検証は `pipeline/golden_search_test.py` |
| `*_search_stations_as_written.sql` | 駅名の検索で、人がふつうに書く形から駅を見つける（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）：駅名と検索名の鍵（関数 `station_name_key`：全角と半角・「の」と「ノ」・「つ」と「ッ」・「お」と「御」・「・」などの違いを消した形）と芯（`station_name_core`：漢字にはさまれた「ノ・ヶ・ツ」を省いた形）を `stations` の列 `name_key`・`name_core`・`search_key` に持ち、打った言葉も同じ形にして比べる。末尾の「駅」と、括弧の中（一覧の括弧に出る県や会社）は分けて読む。並べ方は名前の近い順（同じ名前の駅が先頭。頭の会社名や地名を省いて打つ、よく使われる駅だけは、その前：立石 → 京成立石）、その中は乗降の多い順。引数・返り値・件数は以前のまま。列はトリガーが入れるので、取り込みは変えなくてよい。⚠ 生成列にしない——足すときに表を書き直し、そのとき待っていた読み取りに表が空に見える（0 駅と返る）。列を入れ直すあいだ（1 秒ほど）は駅の表の読み取りが待つ。**アプリ（`PlaceSearch.tsx`）を先に出す**（前の検索欄のままだと、2 回に分けて打ったとき、Enter で先頭でない駅が開くことがある）。戻し方は migration の頭に書いた。鍵の決まりを変えるときは列を入れ直す。検証は `pipeline/golden_search_test.py` |
| `*_station_search_columns.sql`・`*_station_kanji_and_reading_keys.sql`・`*_search_company_stations.sql` | 駅名の検索で、会社名つき（JR東京・阪急梅田）・旧字の違い（独協大学前）・かな（しんじゅく）から駅を見つける（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。**3 つを順に当てる**（`supabase db push` が続けて当てる）：①列 `kanji_key`・`kanji_core`・`reading`・`reading_key` を足す（駅の表の読み取りが待つのは、ここの数ミリ秒だけ）②旧字・異体字をそろえる `fold_old_kanji` と、送りがな（大通り）・読みの関数・トリガーを足し、いまの駅に鍵を入れる（読み取りは止まらない）③検索の本体を、会社の駅の中から探せる `search_company_stations(q, companies, spoken)`（spoken は会社の呼び名の読み：けいせい）に移し、`search_stations(q)` はそれを会社なしで呼ぶ（引数・返り値・件数は以前のまま。漢字で打った言葉で、これまで見つかっていた駅の並びも変わらない）。分ける理由：1 つにまとめると、列を足すロックを、鍵を入れ終わるまで放さない（駅の表の読み取りが 1 秒あまり待つ）。先に鍵を確定しておけば、関数を替える瞬間に重なった検索も正しく答える。途中で止まっても前の検索がそのまま動き、もう一度当てれば続きから進む。会社名の読み分け（「JR東京」→ JR の「東京」）は、会社の言い方の辞書を持つアプリがする（`src/ai/routes/station-company.ts`）。**アプリと、どちらを先に出してもよい**。当てたあとに `pipeline/load_station_readings.py` で読みを入れる（入れるまで、読みでは見つからない）。戻し方は、それぞれの頭に書いた（1 つずつ確定する）。検証は `pipeline/golden_search_test.py` |
| `*_drop_missing_projections.sql` | 推計の無い駅の将来推計を、値の表から消す（2026-12-26・`docs/261222_PLAN_population_2025_update.md` §21）：もとの国勢調査の年（R6 は 2020 年・H30 は 2015 年）の人数が 0 の駅の、その版 × 半径の `pop_pred` と `pop_err`＝2,555 行（前は 0・誤差は −100 で入っていて、順位や地図の色が「0 人になる」と読んだ）。0 人になる推計は残す。関数は変えない。消す数が 2,555 でも 0（空の DB・もう消した DB）でもなければ、何も消さずに止まる。戻すのは `pipeline/restore_missing_projections.py` |
| `*_transit.sql` | バスが 1 路線だけの場所（2026-12-31・`docs/transit_data.md` §10）：数えた結果の 8 つの表（版 `transit_edition`・まち `transit_municipalities`・路線 `transit_lines`・地区 × 路線 `transit_districts`・250m のセル `transit_cells`・使った時刻表 `transit_sources`・列車の来ない駅 `transit_closed_stations`・国の一覧表 `transit_official_list`）と、jsonb 1 つを返す関数（`transit_overview`・`transit_municipality_list`・`transit_municipality`・`transit_line`・`transit_point`・`transit_source_list`。セルの配列を読む `transit_arrivals`）。停留所の名前と位置は入れない（許諾）。足すだけ（既存の表と関数は変えない・外部キーも置かない）＝**アプリより先に当ててよい**。入れるまでは API が 404 を返す。投入は `pipeline/load_transit.py`、検証は `pipeline/golden_transit_test.py` |

上表は代表的なものだけ。実際に適用されるのは `supabase/migrations/` の全ファイル（タイムスタンプ順）。

## 適用（クラウド）

`SUPABASE_DB_URL` はパスワードに特殊文字が含まれると URL パースに失敗するため、**パスワード部だけを
percent-encode** して渡す（値はログに出さない）。

```bash
DBURL_ENC=$(python3 - <<'PY'
import re, urllib.parse
url = re.search(r'^SUPABASE_DB_URL=(.*)$', open('.env').read(), re.M).group(1).strip()
scheme, after = url.split('://', 1); creds, host = after.rsplit('@', 1); user, pw = creds.split(':', 1)
print(f'{scheme}://{user}:{urllib.parse.quote(pw, safe="")}@{host}')
PY
)
supabase db push --db-url "$DBURL_ENC" --yes
```

> 別解：Supabase ダッシュボードで DB パスワードを英数字のみに再設定すれば encode 不要。

## seed 再生成

`catalog.json`（P1）が変わったら再生成する（列名から機械生成＝指標追加が自動追従）:

```bash
python3 pipeline/build_seed.py supabase/migrations/<ts>_seed_metric_columns.sql
```

## 受け入れ確認（P2a）

```bash
# metric_columns 件数 = catalog 488
psql "$DBURL_ENC" -c "select count(*) from public.metric_columns;"
# anon は SELECT 可・書込不可（REST を anon/publishable キーで検証）
curl -s "$SUPABASE_URL/rest/v1/metric_columns?select=count" -H "apikey: $ANON" -H "Authorization: Bearer $ANON"   # 200 / 488
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$SUPABASE_URL/rest/v1/metric_columns" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H 'Content-Type: application/json' -d '{}'   # 401
```
