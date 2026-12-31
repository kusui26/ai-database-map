# pipeline — データ生成・カタログ生成（Python）

CSV（`data/derived/`・gitignore）からアプリの契約物を生成する Python スクリプト群。
将来は Supabase 投入（P2b）もここに置く。

## メトリクス・カタログ（P1）

`data/derived/station_dataset.csv` の右に、`station_age.csv`・`station_pop_2025.csv`・`station_condo_columns.csv` をこの順に駅で連結した表
（1,042 列・`station_columns.py`）→ `src/shared/catalog/catalog.json`（1,032 値列エントリ ＋ 10 駅属性）を生成する。**カタログはコード（契約）としてコミットする**
（`docs/plan_fable.md` §2.2-③「コードが正・DB はミラー」）。UI 選択肢・API 検証・AI ツール記述は
すべてこの 1 ファイルから派生する。

```bash
python3 pipeline/build_catalog.py      # catalog.json + docs/catalog_labels.md を生成
python3 pipeline/validate_catalog.py   # CSV・dataset.md §2 と全数照合（全 PASS で exit 0）
```

| ファイル | 役割 |
|---|---|
| `catalog_rules.py` | 列名（`docs/dataset.md` §2 命名規約）→ `CatalogEntry` の変換ルール（ラベル・単位・出典の単一定義元） |
| `station_columns.py` | 値の表の読み方：`station_dataset.csv`（ノートブック）の右に、年齢（`build_station_age.py`）・2025 年の人口（`build_pop_2025.py`）・中古マンション（`build_condo_prices.py`）の CSV を `grp` で連結する。カタログ・投入・照合が同じ表を読む（261124） |
| `build_catalog.py` | 連結した表の見出しを読み、カタログ JSON と日本語ラベル一覧を出力 |
| `validate_catalog.py` | 生成物を CSV ヘッダ・`dataset.md` §2 のカテゴリ別件数に**独立照合**（生成ロジックのバグも検出） |

データ更新やデータセット拡張（`dataset.md` §3 の定石）でCSV列が増減したら、`build` → `validate`
を再実行してカタログを更新する。列名から機械生成するため **指標追加＝列追加**でUI/API/AIが自動追従する。

## ハザード・レイヤカタログ（260825・水害 Phase 0）

水害レイヤの**意味**（ラベル・階級・色・何 m か・どうすべきか・網羅性の注記・出典）を
`src/shared/hazard/hazard-catalog.json` に生成する。メトリクス・カタログと違って**CSV を読まない**
——原典が「タイル配信＋公表資料」なので、`hazard_rules.py` が知識そのものの単一定義元になる。
凡例 UI と Gemini はこの 1 ファイルを読む（フロントに凡例を直書きしない・`docs/260824_flood.md` §5.4）。

```bash
python3 pipeline/build_hazard_catalog.py           # hazard-catalog.json + docs/hazard_layers.md を生成
python3 pipeline/build_hazard_catalog.py --check   # 生成物が rules と一致するか検査（差分があれば exit 1）
```

| ファイル | 役割 |
|---|---|
| `hazard_rules.py` | レイヤ定義（15 レイヤ・55 階級）と配色の根拠。**手で編集するのはここだけ** |
| `build_hazard_catalog.py` | JSON と日本語一覧を出力。`--check` は「JSON を手で書き換えた」事故を落とすゲート |

**配色は `colorSource` で確からしさを型に残す**：`official`＝国交省『洪水浸水想定区域図作成マニュアル
（第 4 版）』表-7.2／表-7.4 の RGB（配信タイルの画素実測とも一致を確認済み）、`measured`＝公式仕様を
確認できず実測で得た色（土砂災害の 3 レイヤ）、`null`＝未確定。凡例 UI は `measured` に注記を出す。

年度更新（A31a は毎年 5 月）でタイルの中身が変わったら、`hazard_rules.py` の `vintage` を上げて
`build` を実行し、`tests/hazard-catalog.test.ts` を通す。

## ハザードの 250m メッシュ化（260825・水害 Phase 1b）

洪水・内水の想定区域を **1 次メッシュごとの 320 × 320 の 250m 格子**へ落とし、
`public/hazard/**` に配布アーティファクトとして置く。ここだけが「原典 → メッシュ」の唯一の経路で、
アプリ側（`src/shared/hazard-mesh.ts`）が同じ規約で読む。

```bash
python3 pipeline/fetch_hazard_mesh.py          # 原典を data/hazard_raw/ へ（約 4.9GB・再実行で続きから）
python3 pipeline/fetch_hazard_mesh.py --list   # 落とさずに対象と総量だけ見る
python3 pipeline/build_hazard_mesh.py          # メッシュ化 → public/hazard/** と data/derived/hazard_mesh.csv
python3 pipeline/validate_hazard_mesh.py       # §4 の実測の再現・索引の整合（全 PASS で exit 0）
python3 pipeline/validate_hazard_mesh.py --points 400  # 乱点で「区間が真値を含む」ことを確かめる（本丸）
python3 pipeline/validate_hazard_mesh.py --centres 800 # 中心での照合（添字・上下反転の検査のみ）
```

| ファイル | 役割 |
|---|---|
| `mesh_grid.py` | 標準地域メッシュの格子演算（`src/shared/mesh.ts` の Python 版）。**規約の単一定義元** |
| `fetch_hazard_mesh.py` | A31b（洪水・1次メッシュ単位）／A51（内水）／G04-d（標高）を取得 |
| `build_hazard_mesh.py` | ラスタ化してタイル・索引・CSV を書き出す |
| `validate_hazard_mesh.py` | 生成物を**国勢調査 250m メッシュ全数**と公式タイルに独立照合 |
| `build_jma_areas.py` | 市区町村コード → **気象庁の発表区域**の対応表（Phase 3・アラートの区域解決） |

**格子の規約**（ここを外すと静かに壊れる）：1 次メッシュ ＝ 320 × 320、**row 0 は南端・col 0 は西端**、
行優先（`row * 320 + col`）、**1 セル 1 バイト**（**上位ニブル＝セル内の最大ランク**・**下位ニブル＝被覆率 0–15**）。
最大ランクは**国土数値情報のコード値**で 0 は該当なし。**フォーマット v2**（`index.json` の `version`）。

> **セルは点ではなく 250m の「区間」である。** 250m セルの **33% は区域と非区域の混在**なので、
> 1 セルに 1 値を持たせると点で聞かれたときに必ず嘘をつく（v1 の代表点判定は **7.7% 誤答**していた）。
> - **最大ランク** … `1×all_touched` で焼いた**上界**。真値は必ずこれ以下。発災時の判断に使う
> - **被覆率** … `8×サブセル`（64 点・1 点 ≒ 31.25m）の中心で測った面積の割合。
>   **厳密なのは両端だけ**——`0` は「一切かからない」、`15` は「全域」。`1–14` は「一部」としか言えない
>
> 点で確定させたいときは**浸水ナビ API か公式タイルの画素に降りる**（優先順位は
> `docs/260824_flood.md` §6.3）。どの経路に降りても、答えは必ず `(0, 最大ランク]` に入る。

### 気象庁の発表区域の対応表（Phase 3）

```bash
python3 pipeline/build_jma_areas.py          # 生成 → src/shared/hazard/jma-areas.json
python3 pipeline/build_jma_areas.py --check  # 生成せず、対応の網羅率だけ出す
```

警報は**気象庁の区域単位**で出るが、地点から分かるのは**市区町村コード**。その橋渡し。
**正は `warning/map.json` が実際に使っている区域コード**で、区域定義（`area.json` の class20）とはズレる
——`area.json` は横浜市を「北部／南部」に分けているのに、警報は「横浜市」で出る。
政令市の区（大阪市北区など）はどの区域にも前方一致しないので、`muni.js` の
「大阪市　北区」という表記から**市へ畳んでから**引く。詳しくは `docs/260824_flood.md` §8.4。

**原典は A31b（1 次メッシュ単位）を使う。** プランは A31a（河川単位）を挙げていたが、A31b は
A31a をオーバレイして 1 次メッシュで切ったもので中身は同じ。出力の単位とファイルの単位が一致するので、
200MB 級のファイルでもメモリに載せずに済み、メッシュどうしを並列に処理できる。

**並列度は CPU 数ではなく実メモリから決まる**（`--workers` で上書きできる）。1 次メッシュ 1 枚の処理は
ピークで約 1.2GB 使うので、8.6GB のマシンでは 3 並列になる。**ここを CPU 数（8）にすると
スワップに落ちて数倍遅くなる**——実測で、6 並列は 40 分経っても 115 枚中 10 枚すら終わらなかった
（`docs/260824_flood.md` §5.9）。全国 1 回の生成は 3 並列で **約 60 分**。

## 所得データの取得（260812）

駅×半径の「1 人当たり課税対象所得（＝平均年収）」を作るための素データを取る
（設計は `docs/260811_income.md`）。**どちらも `data/` に落とすだけで、コミットされるのはコードのみ。**

```bash
python3 pipeline/fetch_income.py              # 課税対象所得・納税義務者数（2015/2020/2025 年度）
python3 pipeline/fetch_working_age_mesh.py    # 15〜64 歳人口の 250m メッシュ（2015/2020・按分の重み）
```

| スクリプト | 取得先 | 出力 | 検証 |
|---|---|---|---|
| `fetch_income.py` | 2015/2020＝e-Stat API（社会・人口統計体系）／**2025＝総務省 xlsx** | `data/市町村税課税状況/income_{年度}.csv`（1,741 団体）| 全国計を既知の値と照合 |
| `fetch_working_age_mesh.py` | e-Stat API（国勢調査 250m メッシュ・`cdCat01=0100`）| `data/国勢調査_人口及び世帯_{年}_mesh250/age1564_<区画>.csv`（151 区画）| 全国計を公式値と照合 |

**なぜ 2025 年度だけ取得元が違うか**：SSDS は 2024 年度までで、令和7年度（2025 年度）は
総務省サイトにしか無い。SSDS への反映は毎年 6 月頃なので、API だけに寄せると常に 1 年遅れる。
`fetch_income.py` が**出力の列・単位・件数を 2 経路で揃える**ので、下流は取得元を意識しない。

**罠**（どちらも検証で担保している）

- SSDS の 5 桁コードには **`13100 東京都 特別区部`（23 区の集計行）**が混ざる。除外しないと
  課税対象所得が 30.5 兆円ぶん二重計上になる（政令市は「市計」に値があり行政区は `-` なので除外しない）。
- 15〜64 歳メッシュの保存名は **`age1564_*.csv`**。`mesh` で始めるとノートブックの人口ローダ
  （`mesh*.csv` を glob）に混ざる。

## 売上データの取得（260816）

駅×半径の「**目的地としての売上**」（小売 ＋ 飲食・宿泊 ＋ 娯楽ほか）を作るための素データを取る
（設計は `docs/260816_sales.md`）。**どちらも `data/` に落とすだけで、コミットされるのはコードのみ。**

```bash
python3 pipeline/fetch_sales.py           # 市区町村の業種別売上（2016/2021 年調査）
python3 pipeline/fetch_industry_mesh.py   # 2016 の 500m メッシュ 産業別従業者数（149 区画）
```

| スクリプト | 取得先 | 出力 | 検証 |
|---|---|---|---|
| `fetch_sales.py` | e-Stat API（経済センサス‑活動調査。**業種ごとに別の表**）| `data/経済センサス_売上/sales_{2016,2021}.csv`（1,896／1,897 団体・14 列）| 市区町村の合計を既知の全国計と照合＋代表 6 市区町村を個別照合 |
| `fetch_industry_mesh.py` | e-Stat API（経済センサス 500m メッシュ・`cdCat01=0290/0330/0340`）| `data/経済センサス_活動調査_事業所数及び従業者数/2016_industry/eco2016ind_<区画>.csv`（149 区画）| 総数（`0200`）も同時に取り、**区画ごとに既存 `2016/eco2016_*.csv` と 1 人単位で照合**＋全国計 56,872,826 人 |

**なぜ業種ごとに表が違うか**（`docs/260816_sales.md` §2.1）

| 業種 | 2021 | 2016 | 理由 |
|---|---|---|---|
| 小売 | `0004006342` 事業活動別 `05` | `0003218747` `4280` | 大分類Ｉは約 7 割が卸売。事業活動別なら小売だけ取れる |
| 飲食・宿泊 | `0004006322` `M`・経営組織 総数 | `0003218721` `15140` | 本所比 9.4% で補正が要らない |
| 娯楽ほか | `0004006324` `N` の総数 − 本所 | `0003218742` `15750` | 本社が全国の売上を一括計上する（港区でＮ売上の 89%）|

**3 つの補正**（`fetch_sales.py` が吸収するので、下流は取得元を意識しない）

1. **政令市の「市計」＋特別区部の 21 コードを除外**（含めると 2021 のＩが +357 兆円の二重計上）
2. **娯楽は「総数 − 本所」**（単独＋支所の直和は秘匿ぶん落ちて全国計から −3.8% ずれる）
3. **小売は 2021 にだけ個人経営分を足す**（2021 の表は個人を除き、2016 は含む。分母のメッシュ従業者は
   個人を含むので分子も含める。比率は**都道府県別に実測**＝全国 89.1%・県別 73.1〜95.5%）

**罠**

- 2016 のメッシュは **`2016_industry/` に分けて保存**する。`2016/eco2016_*.csv` と同じフォルダに
  似た名前で置くと、ノートブックの既存ローダ（glob）に混ざる。
- 秘匿（`X`）・該当なし（`-`）・非公表（`･･･`）は **0 に潰さず空欄**。売上が秘匿の市区町村では
  個人経営分も足さない（`retail_million_yen` が空欄のまま）。

## 路線（運行系統）— 駅データ.jp（L1・261008）

アプリの「路線」を、国土数値情報 S12 の**法令上の路線**（`station_routes`）ではなく、利用者が呼ぶ路線
（**運行系統**）で持つ。S12 の「山手線」は 17 駅（品川〜新宿〜田端）だが、利用者の言う山手線は環状の 30 駅
（`docs/261001_fix_user_feedback_ui.md` §6.8）。原典は**駅データ.jp の有料版（2024-04-26）の統合前の 4 つの CSV**
（`data/駅データjp/`・gitignore）。**取り直さない**（費用のため・計画書 §12-19）ので、版は固定。

```bash
python3 pipeline/build_lines.py              # 駅レコード → アプリの駅（grp）・直しの表 → data/derived/lines*.csv
python3 pipeline/validate_lines.py           # 独立の検証（全 PASS で exit 0）
python3 pipeline/validate_lines.py --osm     # ＋ OpenStreetMap の主な 12 系統と突き合わせ（ネットワーク・キャッシュあり）
python3 pipeline/load_lines.py               # lines / line_stations へ投入（単一トランザクション・投入後の確認つき）
python3 pipeline/golden_lines_test.py        # 投入後：共通の条件 line_cds（L2）を本物の DB で確かめる（REST 経由も）
```

| ファイル | 役割 |
|---|---|
| `line_rules.py` | **手で編集するのはここだけ**：名前の直し（16）・駅の追加（2）・事業者名の読み替え（6・社名変更）・表示名が S12 と違ってよい通称（26）・結べなくてよい駅・駅データ.jp に無い S12 の路線（ケーブルカーなど）・人が確かめた事業者 → 会社名・固定の確認・OSM の系統 |
| `line_common.py` | 原典とアプリの駅の読み込み、駅名の鍵（B1 の `nameKey` に括弧書き・末尾の「駅」を足したもの）、距離 |
| `build_lines.py` | 駅レコード（路線 × 駅）を、駅名の鍵が同じで 1.5km 以内の駅へ結ぶ。候補が複数なら**会社名 → 駅名の完全一致 → 近さ**。事業者 → S12 の会社名は数で決める |
| `validate_lines.py` | build の照合を使わずに確かめる：網羅・形・取り違えの兆候 2 つ・事業者の対応・事業者名（古い社名が残っていない・表示名が S12 と違うのは確かめた通称だけ）・固定の確認・どの路線にも属さない駅 |
| `load_lines.py` | `copy_lines()`。`load_to_supabase.py` の全量投入からも呼ぶ（`line_stations` は `stations` の truncate cascade で消える） |
| `golden_lines_test.py` | L2 の共通の条件 `line_cds` を本物の DB で確かめる：路線ごとの駅の集合が `line_stations` と完全一致（抜き取り 44 路線）・路線どうし OR／会社・都道府県と AND・ランキングと散布の件数・`line_names()`・以前の呼び方の互換・REST（anon） |

**生成物**（`data/derived/`・gitignore）：`lines.csv`（601 路線）・`line_stations.csv`（10,618 行）が DB に入るもの。
`line_links.csv`（駅レコードごとの結びつけ・方法・距離）と `line_unassigned.csv`（どの路線にも属さない駅）は監査用。
`lines_loaded_grps.txt` は**投入が成功したときだけ** `load_lines.py` が書く（次の build で「前回の投入から増えた駅」を見つける）。

**S12 を更新したら**：`build_lines.py` → `validate_lines.py`。「どの路線にも属さない駅」に**要対応**が出たら
（新駅・改称。乗降がまだ無い新駅も「前回の投入から増えた駅」として出る）、`line_rules.py` の直しの表に足してから
`load_lines.py`。路線名・事業者名の変更は自動では入らないので、見つけたら名前の直しで読み替える。
社名が変わると（S12 は新しい社名・2024-04 版は古い事業者名）、検証の「表示名が S12 の会社名と違うのは確かめた通称だけ」が落ちる。
社名変更なら `COMPANY_NAME_FIXES`、通称なら `COMPANY_DISPLAY_NAMES` に足す（画面と AI は会社を事業者名で出すので、古い社名を黙って出さない）。

## 場所の条件 — 市区町村・範囲・起点から N m（B2・261008）

データの投入は無い（migration `20261008210000_area_filters.sql` だけ）。駅の絞り込みの述語 `station_matches_filters` に
市区町村・範囲・近傍を寄せ、ランキング・散布・一覧の 3 つの RPC が同じ述語を使う。近傍のときは起点からの距離（`dist_m`）も返す。
（2026-10-10 に、述語は「条件に合う駅の集合」`stations_matching_filters` に作り直した——下の「B5 で見つけたことの直し」）

```bash
python3 pipeline/golden_area_test.py --trial   # 当てる前：migration をトランザクションの中で当てて確かめ、ロールバック
python3 pipeline/golden_area_test.py           # 当てたあと：本物の DB と REST（anon）で確かめる（全 PASS で exit 0）
```

| ファイル | 役割 |
|---|---|
| `golden_area_test.py` | 駅の集合を RPC を通さずに `stations` から直接数えて突き合わせる：市区町村の前方一致（横浜市＝全区）・JIS コード・都道府県と AND・「%」を特別扱いしない・範囲・近傍（竹橋から 5km＝129 駅・最寄地価 1 位は新宿三丁目 4,882m）・ランキングと散布と一覧で同じ件数・路線と会社とも AND・以前の呼び方の互換・述語が展開されること（実行計画）・`station_catalog()`（全 9,273 駅）・REST（anon） |

## エリアの区域の値 — 行政区域の公表値・沿線のメッシュ按分（B5a・261010）

「横浜市全体の人口は？」「東横線の沿線の人口は 2050 年までにどうなる？」に、**区域全体の値**で答えるためのデータ
（駅の値を足すと、重なった円を二重に数える）。行政区域（全国・都道府県・政令市・東京 23 区・市区町村・区）は**公表値**、
沿線（路線の駅から 500m・1km・2km の円を重ねた範囲）は**メッシュの面積按分**（駅の値と同じ方法）。
設計は `docs/261001_fix_user_feedback_ui.md` §6.12、データの説明は `docs/area_values.md`。

```bash
python3 pipeline/fetch_area_stats.py           # e-Stat の 8 表と社人研の結果表（照合用）→ data/area_raw/（取得済みは skip・--force）
python3 pipeline/build_area_values.py          # 行政区域 → area_units.csv・area_values.csv・area-catalog.json（照合が崩れたら書かない）
python3 pipeline/build_line_corridors.py       # 沿線 601 路線 × 3 幅 → line_corridors.csv・line_corridor_values.csv（約 2 分）
python3 pipeline/validate_area_values.py       # 独立の検証（--mesh でメッシュの按分と公表値のずれも・約 5 分）
python3 pipeline/load_area_values.py           # area_metrics / areas / area_values へ投入（単一トランザクション・投入後の確認つき）
python3 pipeline/golden_area_values_test.py    # 投入後：本物の DB と REST（anon）で確かめる（当てる前は --trial）
python3 pipeline/golden_area_summary_test.py   # 要約と色分けの関数（261010 B5b）：本物の DB と REST（anon）で（当てる前は --trial）
python3 pipeline/build_area_values.py --check  # カタログ JSON が規則と一致するか
```

| ファイル | 役割 |
|---|---|
| `area_rules.py` | **手で編集するのはここだけ**：年・幅・e-Stat の表・単位の特例（境界未定地域・所属未定地・北方領土・浜松・浜通り）・無い値の理由・県の和の例外（山口村・上九一色村）・照合の固定値・区域の指標（カタログの元） |
| `area_common.py` | 置き場所・エリアの鍵（`jp`／`pref:14`／`muni:14100`／`line:26001@1000`）・e-Stat の生データの読み方・行政区域（N03）の単位 |
| `area_mesh.py` | メッシュの読み方（国勢調査 250m・経済センサス 500m・将来推計人口 R6）と正積図法の矩形。駅の値を作ったノートブックと同じ規約。人口は `read_population_cells(年)` の 1 か所から読む（2020 年までは国勢調査のメッシュ、2025 年は `pop_cells_2025.parquet`・261222） |
| `fetch_area_stats.py` | 公表値を取る。取得の直後に全国の値を公表値と照合し、崩れた表は保存しない。**appId と URL を出さない**（失敗の理由は型と HTTP の状態だけ） |
| `build_area_values.py` | 区・市区町村は市区町村データ、都道府県・全国は公表の行、推計は R6 を `SHICODE` で足す。無い値には理由が要る。内訳の和（区＝市・23 区＝特別区部・市区町村＝県・県＝全国）と推計の 2020 年＝国勢調査を照合 |
| `build_line_corridors.py` | 沿線の面を作り、250m（人口・推計）と 500m（事業所・従業者）のセルを重なりの割合で按分する |
| `validate_area_values.py` | build の照合を使わずに確かめる：推計＝社人研（13,601 組）・固定値・沿線 ≥ 最大の駅の円・≤ 駅の円の和・円が重ならない沿線は駅の値の和と一致・形 |
| `load_area_values.py` | `copy_area_values()`。areas は stations を参照しないので全量投入では消えない（路線・駅を作り直したら沿線から作り直す） |
| `golden_area_values_test.py` | 本物の DB で：件数・固定値・カタログの写し・内訳の和・沿線の単調性と**DB の駅の値**との比べ・無い値の理由・権限（anon は SELECT だけ）・大きさ・速さ・REST（anon） |
| `golden_area_summary_test.py` | 要約と色分けの関数（B5b）を本物の DB で：区域の行と内訳の子・駅の数（政令市・東京 23 区・全国）・分布を numpy と照合（7 通りの絞り込み）・値の無い駅・権限と設定（`search_path`・`extra_float_digits`）・速さ・REST と直接の一致（大きな値も 1 桁まで） |

**生成物**（`data/derived/`・gitignore）：`area_units.csv`（行政区域 1,961）・`area_values.csv`（109,113 値）・`line_corridors.csv`（1,803 沿線）・
`line_corridor_values.csv`（93,756 値＝1,803 × 52）。カタログ `src/shared/catalog/area-catalog.json`（56 指標）はコミットする契約物。

## B5 で見つけたことの直し（261010）

B5（エリア要約）の作業で見つけた 3 つを直した（`docs/261001_fix_user_feedback_ui.md` §6.15）。

1. **jsonb の数を有効 6 桁に丸めない**（migration `20261010230000_jsonb_number_precision.sql`）：Supabase はサーバの設定で
   extra_float_digits = 0 で、そのまま real を jsonb にすると有効 6 桁に丸まっていた（散布・データセット）
2. **絞り込みを「条件に合う駅の集合」にする**（migration `20261010230100_station_filter_set.sql`）：会社・法令上の路線・種別・路線で
   絞ると、駅ごとに展開できない関数を呼んでいた（約 160ms）。集合を返す関数にして、副問い合わせを 1 回だけ引く
3. **e-Stat の失敗の文に appId を出さない**（`estat_api.py`）：requests の例外の文には appId つきの URL が入る。
   取得スクリプト 5 本の呼び方を 1 か所に寄せた

```bash
python3 pipeline/golden_number_precision_test.py           # 当てたあと：PostgREST と同じ設定・REST（anon）で表の値と一致
python3 pipeline/golden_number_precision_test.py --trial   # 当てる前：当てる前に丸まっていたことと、当てると直ることを見る
python3 pipeline/golden_station_filter_test.py             # 当てたあと：20 通りの条件の駅・速さ・形・REST（anon）
python3 pipeline/golden_station_filter_test.py --trial     # 当てる前：当てる前の関数の結果そのものとも比べる
python3 pipeline/estat_api_test.py                         # 通信を差し替えて、失敗の文に appId を出さないことを見る
python3 pipeline/estat_api_test.py --live                  # 本物の e-Stat にも小さな要求（成功・無い表・無い URL）
```

| ファイル | 役割 |
|---|---|
| `golden_number_precision_test.py` | dataset_rows・scatter_points の設定（extra_float_digits = 3）と、PostgREST と同じ extra_float_digits = 0 の中で散布（東京都 654 駅・20km の人口 2 年）とデータセット（3,263 値）が表の値と 1 桁まで一致すること・REST（anon）でも同じ（お台場海浜公園 12,407,970・竹橋の 5km 1,163,836） |
| `golden_station_filter_test.py` | 20 通りの条件で 5 つの RPC の駅が、関数を通さない直接の SQL と一致（--trial では当てる前の関数の結果とも完全一致）・会社・路線などで絞っても速い・絞り込みは 1 つで SET を持たず展開される・5 つの RPC の本体（汎用の計画）で副問い合わせがハッシュ・古い述語が無い・REST（anon） |
| `estat_api.py` | e-Stat の呼び方の 1 か所：appId の読み方（`.env`）・appId を足して呼ぶ・STATUS を見る・再試行・失敗の文は型・HTTP の状態・STATUS と ERROR_MSG だけ（念のため appId を伏せる） |
| `estat_api_test.py` | 失敗の言い方（HTTP の誤り・接続の失敗・時間切れ・e-Stat の誤り・ほかの例外に紛れた appId）・appId はここで足す・取得スクリプトは appId を自分で扱わない・`--live` で本物にも |

## 人口の年齢 — 生産年齢人口・高齢化率・年齢別の将来推計（PR-1・261124）

駅 × 半径の年齢 4 区分（0〜14・15〜64・65〜74・75 歳以上）を、国勢調査 250m メッシュ（2015・2020）と将来推計人口メッシュ R6
（2025〜2050）から作る。設計は `docs/261122_PLAN_population_improvement.md`、データの説明は `docs/population_mesh.md` §12。
PR-1 で `data/derived/` に作り、PR-2 でカタログと DB に入れた（第 1 段の 78 列）。PR-3 でグラフ用の表（第 2 段）を DB に入れた
（`station_age_profiles`・人口タブの「年齢別の人口」の材料）。

```bash
python3 pipeline/fetch_age_mesh.py            # 国勢調査 250m の年齢（統計 GIS・151 区画 × 2 年・約 8 分・appId 不要）
python3 pipeline/fetch_area_stats.py          # 市区町村の年齢の表 4 つ（2015・2020 × 原数値・不詳補完値）もここで取る
python3 pipeline/build_station_age.py         # セルの年齢 → 駅 × 半径（約 10 分）。区分の和 ＝ 既存の総数を全駅で照合してから書く
python3 pipeline/validate_station_age.py      # 別の道で確かめる（全 PASS で exit 0）
python3 pipeline/station_radii_test.py --all  # 按分がノートブックと同じ（既存の人口の列 14 組を全駅で再現・約 5 分）
python3 pipeline/station_age_test.py          # 部品の作り例（数秒）
python3 pipeline/station_age_fault_test.py    # わざと壊すと落ちる（本物のデータ・121 駅・約 10 分）

# PR-2：カタログと DB（年齢の列は末尾に足すので、既存の id と値は動かない）
python3 pipeline/build_catalog.py && python3 pipeline/validate_catalog.py
python3 pipeline/load_to_supabase.py --append  # 年齢の 78 列だけを足す（612,683 行・フラグの 0 は入れない）
python3 pipeline/validate_load.py              # 全 PASS（(e) の基準は Pro の 2,048MB）
python3 pipeline/golden_station_age_test.py    # 年齢の 78 列の全セルを CSV と照合（float4 の値どうし・約 10 秒）
python3 pipeline/golden_rpc_test.py            # 9d：年齢の束・順位（低母数の除外）・フラグ・散布

# PR-3：グラフ用の表（migration 20261125090000 を先に当てる。足すだけで、既存の表と関数は変えない）
python3 pipeline/load_station_age.py                # 9,273 駅 × 配列（約 8.8MB・数秒）。投入後の確認が崩れたらロールバック
python3 pipeline/golden_station_age_profile_test.py # 関数の出力（445,104 行）を CSV と全行照合・区分の和 ＝ 総数の列・守り（約 30 秒）
```

| ファイル | 役割 |
|---|---|
| `age_rules.py` | **手で編集するのはここだけ**：年・区分・統計 GIS の表と列（2015 年と 2020 年で番号が違う）・市区町村の表と年齢のコード・コードの読み替え・しきい値・出力の列 |
| `fetch_age_mesh.py` | 統計 GIS から取る。区画ごとに見出し・既存の API のファイルとの 1 人単位の一致・セルの決まりを確かめ、崩れたら保存しない |
| `age_muni.py` | 年齢不詳の割り振り比（方式 B：補完値 − 原数値）と、セルの市区町村（中心を N03 に空間結合・控えは `data/area_raw/mesh250_n03.parquet`） |
| `age_cells.py` | セルの年齢：国勢調査は秘匿したセルの組を戻して不詳を割り振る、R6 は真の総数 × 年齢構成（`*` は合算先の構成） |
| `station_radii.py` | 駅 × 半径の面積按分。ノートブック（４）を**足し算の順番まで**同じに移した（年齢の和を既存の総数に 1 人単位で合わせるため） |
| `age_integers.py` | 整数にする：区分の和 ＝ 総数・0 以上・半径を広げて減らない |
| `build_station_age.py` | 組み立て・照合・書き出し |
| `validate_station_age.py` | 別の道で確かめる：形・和・区分・第 2 段からの作り直し・割合・セル・全国・市区町村・既知の駅 |
| `golden_station_age_test.py` | 投入後（PR-2）：`metric_columns` がカタログと id・key・meta で一致・年齢の列は末尾（797〜874）・全セルが CSV と一致・フラグは 1 の行だけ・カタログに無い列の行が無い |
| `load_station_age.py` | グラフ用の表（PR-3）：`station_age_profiles.csv` を 1 駅 1 行の配列（`counts`＝[半径][年][区分] の 192・`unknown`＝[半径][実績の年] の 12）にして入れる。全量の投入（`load_to_supabase.py`）からも呼ぶ |
| `golden_station_age_profile_test.py` | 投入後（PR-3）：関数 `station_age_profile` の出力を全駅で CSV と照合（配列の並びを知る 2 か所＝投入と関数が食い違えば落ちる・わざと壊すと 1 つだけ見つかる）・推計の印・区分の和 ＝ 総数の列（全年・全半径）・2020 年の 15〜64 歳 ＝ 第 1 段の列・RLS と anon の権限・PostgREST から同じ・速さ |

**罠**

- **国勢調査のメッシュの秘匿**：人口の少ないセルの年齢は合算先のセルに足し上げてあり、総数だけがセルごとの値。e-Stat の API には
  合算先が無いので、統計 GIS のファイル（`HTKSAKI`）を使う。セルごとに 不詳 ＝ 総数 − 0〜14 − 15 歳以上 とすると、
  駅の 500m 圏で最大 24% ずれる（`docs/261122_PLAN_population_improvement.md` §2.8）
- **2015 年と 2020 年で項目の番号が違う**（2020 年は「18 歳以上」が入り、65 歳以上が 16 列目 → 19 列目）。取得と読み込みのたびに
  2 行目の見出しで確かめる
- **R6 の年齢の列（`PT00` 以下）は秘匿を当てた値**で、総数は `PTN`。年齢構成は 4 区分の和で割る（`PT00` は最大 0.0001 人ずれ、
  セルの和が `PTN` からずれる）
- 統計 GIS の zip は `…_mesh250/gis/` に置く（ノートブックが拾う `mesh*.csv`・所得の重みの `age1564_*.csv` と混ざらない）
- 読み込みの控え（`data/area_raw/census_age_gis_{年}.parquet`・`r6_age.parquet`・`mesh250_n03.parquet`）は消しても作り直せる。
  N03 を新しい年版にしたら、`mesh250_n03.parquet` は自動で作り直す
- **`station_age.csv` が無い・駅が合わないと、カタログ・投入・照合は止まる**（連結して読むため）。ノートブックで
  `station_dataset.csv` を作り直したら、`build_station_age.py` も流し直す
- 年齢のキーは `pop_` で始めない（AI の解決器の前方一致で総数の `pop` に解ける）。新しい列は CSV の末尾に足す（カタログの id は列の並び）
- **全量の投入（`load_to_supabase.py`）は `station_age_profiles` も入れ直す**（stations の truncate cascade で消え、駅の id も変わる・
  `line_stations` と同じ）。`station_age_profiles.csv` が無ければ止まる。アプリは駅詳細のたびに関数を呼ぶ——表が空なら年齢の図が
  出ないだけだが、**関数が無いと駅詳細が 502 になる**ので、migration は**アプリより先に**当てる
- 配列の並び（半径・年・区分）を知っているのは、関数 `station_age_profile` と `load_station_age.py` だけ。どちらかを変えたら
  `golden_station_age_profile_test.py` を流す

**生成物**（`data/derived/`・gitignore）：`station_age.csv`（9,273 駅 × 第 1 段 66 列・フラグ 12 列）・`station_age_profiles.csv`
（445,104 行＝駅 × 6 半径 × 8 年の 4 区分と、実績の年の補う前の年齢不詳）・`age_cells_census.parquet`・`age_cells_r6.parquet`
（セルの値。エリアの要約の沿線（PR-5）でも使う）。

## 地点のまわりを数える — メッシュのセルの値（PR-1・261208）

地図で選んだ地点から N m の人口・年齢・将来の人口・事業所・従業者を、**駅から N m と同じ按分**で問い合わせのたびに数えるための
データと関数（計画書 `docs/261208_PLAN_point_area.md` §4・記録は §15）。駅の値を作ったのと同じセルの値を DB に入れ、関数
`point_mesh_values(in_lon, in_lat, in_radius_m)`（migration `20261208230000_point_mesh_cells.sql`・2025 年の人口は
`20261223203000_mesh_cells_pop_2025.sql`）が `station_radii.py` と同じ決まり
（正積図法の 128 角形の円・重心が R − H より内側は全量・帯は重なりの割合）で足す。

```bash
python3 pipeline/build_mesh_cells.py                   # セルの値 → data/derived/mesh_cells_250.parquet・mesh_cells_500.parquet・mesh_grids.csv（約 1 分）
python3 pipeline/mesh_cells_test.py                    # 部品（DB なし・数秒）：格子の位置・列の決まり・migration と同じ・CSV の往復・整数の決まり
python3 pipeline/golden_point_mesh_test.py --trial     # 表の無い DB だけ（はじめて当てる前）：migration と一部のセルをトランザクションの中で入れて確かめ、ロールバック
python3 pipeline/load_mesh_cells.py                    # migration のあと：約 570MB を送る（一時の表 → 入れ替え・投入後の確認が崩れたらロールバック）。先にディスクの空きを見る（「アプリへ入れる」）
python3 pipeline/golden_point_mesh_test.py             # 入れたあと：抜き取り 300 駅 × 6 半径・守り・入力・数え直し・速さ・REST（--all で全駅）
```

| ファイル | 役割 |
|---|---|
| `mesh_cells_common.py` | 置き場所・格子（1 度あたりの行と列の数）・表の列の名前と並び。値の列の名前はエリアの要約の区域の指標の key（沿線と同じ 52）と補う前の年齢不詳。あとから足した列（`ADDED_COLUMNS`＝`pop_2025`）は、`alter table` と同じく表の**最後**に置く。**migration と同じ並び**（`mesh_cells_test.py` が文字の上で、`load_mesh_cells.py` が DB の列で照合する） |
| `build_mesh_cells.py` | 国勢調査（`age_cells_census.parquet`）・R6（`r6_cells`・`age_cells_r6.parquet`）・2025 年の人口（`pop_cells_2025.parquet`・行の無かったセル 4,017 も足す）・経済センサス（`read_econ_mesh`）→ 行・列・正積図法の重心・4 バイトの値。セルと総数が駅の人口の元と同じ・年齢の和 ＝ 総数・全国計 ＝ 公表値を確かめてから書く |
| `load_mesh_cells.py` | 送る前に上りの速さを測る → 一時の表へ COPY → 本物の 3 つの表を入れ替え → 投入後の確認（件数・列ごとの和・全国計・格子・SRID・駅の代表点で数えた値 ＝ 駅の値）→ 確定 → `vacuum (freeze, analyze)`。`--dsn` で手元の DB |
| `point_mesh_parity.py` | 関数の実数を駅の値と同じ決まりで整数にする（総数は `np.rint`・年齢は累積の四捨五入）・駅の値と比べる（国勢調査の人口・事業所・従業者は 0、推計・年齢・2025 年の人口〔小数のセル〕は ±1 人まで） |
| `point_mesh_fixture.py` | PR-2（2026-12-09）：本番の関数の返り値（8 地点）と、それを `point_mesh_parity.integers` で整数にした値を `tests/fixtures/point-mesh.ts` に書く（読むだけ・書いたあと prettier）。共通 API の TypeScript の決まりが Python と 1 人も違わないことを `tests/domain-area-point.test.ts` が確かめる |
| `golden_point_mesh_test.py` | 黄金テスト：守り（RLS・権限・SECURITY INVOKER・SRID が pg_dump に含まれる）・入力（範囲の外は 22023）・形・**駅の値と同じ**・**セルの全件から Python で数え直した和と同じ**（日本の端・6 段でない半径）・速さ・本番の DB の駅の値・REST |
| `mesh_cells_test.py` | 部品（DB なし） |

**罠**（試作と PR-1 で踏んだもの・計画書 §4.3）

- 速さは**全部の列を返させて**測る。返す列を絞ると、PostgreSQL が使われない足し算と重なりの計算を省いて速く見える
- 重なりの割合は 1 行に 1 回だけ計算する（`offset 0` で副問い合わせを平らにしない）。平らにすると 53 列の足し算のそれぞれに
  割合の式が写される（試作で 1km 6.7 秒）
- 正積図法は SRID（990001）として登録して変換する。定義文字列のまま `ST_Transform` に渡すと約 5 倍遅い
- 関数に `set statement_timeout` を付けても、実行中の文には効かない。上限は anon（3 秒）・authenticated（8 秒）のロールの設定
- セルの年齢 4 区分の全国計は、行政区域の不詳補完値（`ANCHORS` の `pop0_14_2020` など）と数百人ずれる（市区町村の割り振り比で
  セルへ配った値のため）。全国計の照合は総数だけ

**生成物**（`data/derived/`・gitignore）：`mesh_cells_250.parquet`（1,215,720 セル × 52 列）・`mesh_cells_500.parquet`
（351,380 セル × 10 列）・`mesh_grids.csv`（格子 2 行・H は 250m 201.296781m・500m 402.594048m）。

## 中古マンションの取引価格（70㎡換算）— 不動産情報ライブラリ（PR-1・261210）

駅ごとの「中古マンションの取引価格を 70㎡に換算した平均」と、その推移・増減率を作る（計画書 `docs/261210_user_feedback_real_estate.md`
§2〜§3・決定は §10・記録は §15）。原典は国土交通省「不動産情報ライブラリ」の不動産価格（取引価格・成約価格）情報の CSV
（公共データ利用規約 第 1.0 版）。**公式サイトの画面を、人と同じ手順で操作して落とす**（D-1。画面の裏の API は直接たたかない＝
利用規約 第 6 条⑥。API の出力には最寄駅と徒歩の分が無い）。

```bash
python3 pipeline/fetch_reinfolib.py --check   # 画面で選べるいちばん新しい四半期を見る（落とさない）
python3 pipeline/fetch_reinfolib.py           # 新しい四半期があれば data/reinfolib/condo_<始め>_<終わり>.zip へ（数十秒・無ければ何もしない）
python3 pipeline/build_condo_prices.py        # いちばん新しい zip → data/derived/station_condo*.csv ほか（約 15 秒）
python3 pipeline/validate_condo_prices.py     # 別の読み方（csv モジュール）で全駅を数え直して照合（全 PASS で exit 0・約 40 秒）
python3 pipeline/condo_prices_test.py         # 部品（通信も本物のデータも使わない・数秒）
```

取得には Playwright と Chromium（`python3 -m pip install -r pipeline/requirements.txt`・`python3 -m playwright install chromium`）。
画面の形が変わって部品が見つからなければ止まり、手で落とす手順を出す（落とした zip を `data/reinfolib/condo_20053_<終わり>.zip` に置けば、
あとは同じ）。更新は**できる限り四半期ごと**（D-10。遅れたら半期・年ごと）。取引価格情報は掲載のあとも古い四半期に足されるので、
毎回全期間を作り直す。

| ファイル | 役割 |
|---|---|
| `condo_rules.py` | 決まりの単一の定義元：画面の部品・21 列の並び・情報の始まり・対象（30〜150㎡・徒歩 15 分以内・住まい・事情なし）・10 件／20 件・8 四半期の窓・増減率の年・駅名の読み替えと会社の略称・公表件数 |
| `fetch_reinfolib.py` | 画面を開き、「全都道府県」・2 つの情報・「中古マンション等」・2005 年第 3 四半期〜最新を選んでダウンロード。zip の 47 個・列の並びを確かめ、いつ・何を選んだか・sha256 を `.json` に残す |
| `condo_parse.py` | zip の 47 都道府県の CSV（cp932）を読む。列の並び・種類・価格情報区分・取引時期が違えば止める。駅までの分（帯の文字）・面積（「2,000㎡以上」）・建築年（「戦前」）の読み方 |
| `condo_stations.py` | 最寄駅の名前 → アプリの駅（grp）：NFKC・字の揺れ（祗 → 祇）・丁目の数・括弧の手がかり（都道府県・市区町村・会社・市営）・取引の都道府県と市区町村・そのままの名前を先に・30km の守り |
| `condo_aggregate.py` | 今の値（最新の 8 四半期・2 つの情報）・推移（情報ごとに 8 四半期ずつの点）・増減率（取引価格情報の線の 5・10・15 年） |
| `build_condo_prices.py` | 上の 3 つをつなぎ、書き出す |
| `validate_condo_prices.py` | 独立検証：原典（件数・公表件数との比べ）・結びつけ（99.5% 以上・例の 17 個）・全駅の今の値・推移の全点・増減率を数え直して一致・計画書の例の 8 駅 |
| `condo_prices_test.py` | 部品の作り例（境目の値・名前の揺れ・窓の端・取得の画面の読み方） |

**生成物**（`data/derived/`・gitignore）：`station_condo.csv`（駅ごとの今の値〈件数・内訳・70㎡換算の平均と中央値・平均築年数・
平均面積・⚠〉と増減率）・`station_condo_history.csv`（推移：駅 × 情報 × 年）・`condo_station_match.csv`（結びつけの監査）・
`condo_meta.json`（原典の sha256・期間・窓・件数・結べた割合・駅の数・期間の言い方）・`station_condo_columns.csv`（下のカタログの列）。

### カタログと DB（PR-2・261210）

`build_condo_prices.py` は、カタログの key を列の名前にした横長の表 `station_condo_columns.csv`（アプリの全駅 × 110 列）も書く
（`condo_columns.py`）。`station_columns.py` がこの表を値の表の右に連結し、カタログ（`build_catalog.py`・分類 `condo`）・投入・照合が
同じ表を読む。key は期間を持たない（今の値 `condo70`・推移の点 `condo70_t_<年>`／`condo70_s_<年>`・増減率 `condo70_gr_<5|10|15>y`）ので、
四半期ごとに作り直しても URL の `?color=` は切れない。期間の言い方（「2024年7月〜2026年6月」）はカタログの `periodJa` に入る。

DB へは**中古マンションの列だけを入れ替える**（`load_condo_prices.py`）。全体の入れ直し（`load_to_supabase.py`）は重く、`station_hazard` も
空にするので使わない。一時の表へ送ってから 1 回のトランザクションで行を消して入れ（表は空にしない・待つのは 10 秒まで）、確定の前に
列ごとの行数と値の和を照合する。**本番は毎回、了承をいただいてから**。

```bash
python3 pipeline/build_catalog.py && python3 pipeline/validate_catalog.py   # カタログ（中古マンションの 110 項目は末尾・その前が 2025 年の人口）
python3 pipeline/load_condo_prices.py --dry-run   # 送る数と DB のいまの状態だけ（読むだけ）
python3 pipeline/load_condo_prices.py             # 入れる・入れ替える（本番。了承のあと）
python3 pipeline/golden_condo_test.py --rest      # 全 197,000 セル・駅の束・順位・県内の位置・REST を CSV と照合
python3 pipeline/load_condo_prices.py --remove    # 戻すとき（中古マンションの列を外す。了承のあと）
```

**四半期ごとの更新**：`fetch_reinfolib.py` → `build_condo_prices.py` → `validate_condo_prices.py` → `build_catalog.py` と
`validate_catalog.py`（期間の言い方が変わる・年が進むと推移の列が増える）→ `load_condo_prices.py`（了承のあと）→ `golden_condo_test.py --rest`
→ `catalog.json` の差分を PR にする（列が増えたら `tests/catalog*.test.ts` の数も）。DB を先に替えても、いまのアプリは知らない key を読まない。

### 順位表の上限・下限・近い順（PR-3・261210）

データの投入は無い（migration `20261211190000_rank_by_column_page.sql` だけ）。順位表の新しい関数 `rank_by_column_page` は、
`rank_by_column` に値の範囲（`value_min` 以上・`value_below` より小さい）と近い順（`sort_by = 'distance'`）を足し、
`{total, out_of_bounds, rows}` の jsonb 1 つで返す（範囲の中の駅が 0 でも、範囲の外の駅の数を返す）。同じ値の駅の並びは grp で決める。
閾値はアプリが作る（画面に出る値で比べる・`src/domain/metrics/bounds.ts`）。`rank_by_column` は、それを呼ぶ前のアプリのために残してある。

```bash
python3 pipeline/golden_rank_page_test.py --dsn "<手元の DB>"   # 当てる前：全 migration を当てた手元の DB で
python3 pipeline/golden_rank_page_test.py --rest                # 当てたあと：本番（読むだけ）と REST（anon）
```

| ファイル | 役割 |
|---|---|
| `golden_rank_page_test.py` | 範囲も近い順も無いとき `rank_by_column` と同じ順位表（17 通り・違ってよいのは同じ値の駅の並びだけ）・範囲と近い順の数と並びを Python で絞って並べた答えと照合（大手町から 30km・6,000 万円以下＝範囲の中 424・外 324 など 8 通り・0 駅も）・DB にある値ちょうどの境目（以上は入れ・より小さいは外す）・ページをつないで重ならず抜けない・速さ・REST（anon） |

## 2025 年の人口 — 基本単位区から 250m のセルへ（PR-1・261222）

国の 2025 年の 250m メッシュはまだ公表されていない。いちばん細かい区域（基本単位区）の 2025 年の人口を、2020 年の区の面と 2020 年の
メッシュで割り振り、駅 × 半径の人口・増減率・参考値の印（48 列）を作る（計画書 `docs/261222_PLAN_population_2025_update.md`、作り方・当たり具合・
わかっている限界は `docs/population_mesh.md` §13）。アプリでは、駅の値（48 項目）・地点のまわり（`mesh_cells_250.pop_2025`）・沿線
（`line_corridor_values.csv`）の 3 つが同じセルから作られる（PR-2・下の「アプリへ入れる」）。

```bash
python3 pipeline/fetch_census_blocks.py        # 原典（はじめだけ約 1 時間半・途中で止めても続きから。--list で数だけ・--check で読み直し）
python3 pipeline/build_pop_2025.py             # 作る（約 5 分・2 度目からは約 3 分半）。検査が 1 つでも崩れたら書き出さない
python3 pipeline/validate_pop_2025.py          # 別の道で確かめる（約 1 分・全 PASS で exit 0）
python3 pipeline/backtest_pop_2025.py          # 5 年前で同じことをして、国の本物のメッシュと比べる（約 12 分・決めた線を超えたら exit 1）
python3 pipeline/trace_pop_2025.py --top 30    # 増減率の上位・下位の駅を、区の数字までたどって見る（--station 勝どき#0 で 1 駅）
python3 pipeline/pop_2025_test.py              # 部品（通信も本物のデータも使わない・数秒）
```

先に要るもの：`station_dataset.csv`（ノートブック）・町丁目の点 `towns.csv`（`fetch_towns.py` → `npx -y tsx pipeline/build_towns.ts`）・2025 年の市区町村の人口（`fetch_area_stats.py`）。

**作り直したら、必ず `trace_pop_2025.py --top 30` と `data/derived/pop_2025_audit/` の一覧を目で見る**。つなぎ方の間違いは、市区町村の合計にも
全国の成績にも出にくい（市の中で人が動くだけ）。

| ファイル | 役割 |
|---|---|
| `block_rules.py` | 決まりの単一の定義元：年・原典の数・つなぎ方と配り方のしきい値・印の割合・出力の場所 |
| `fetch_census_blocks.py` | 区の人口（2015・2020・2025 年）・2020 年の区の境界・2015 年の町丁の境界・新しい字の場所（位置参照情報・街区レベル）を取る。その場で中身を確かめ、崩れていたら保存しない |
| `block_names.py`・`block_tables.py` | 町名の書き方をそろえる／人口の表を見出しの名前で読む（秘匿・合計・番号の形が違えば止める） |
| `block_cells.py`・`block_faces.py` | 250m のセルの番号／区の面をセルで切り、かけらの人数を区とセルの両方に合わせる |
| `block_match.py`・`block_nearby.py`・`block_places.py` | つなぎ方：番号を疑う → 区の番号 → 町名 → 丁目の中／余った人と面を近い順に／新しい町の場所の手がかり |
| `block_renamed.py`・`block_renamed_towns.csv` | できて間もない町（68 町・205 行）を、公的な資料から 2020 年の区へ手でつないだ表と、その当て方 |
| `block_allocate.py`・`block_estimate.py` | まとまりごとの人をセルへ配る（1 人でも消えたら止める）／全部をつないだ手順（本番と答え合わせが同じものを使う） |
| `block_audit.py` | 人が見る一覧（`pop_2025_audit/`）と、たどるための表 |

`block_renamed_towns.csv` に町を足すとき：市の新旧対照表・告示・区域図で旧町名を決め、2020 年の区の番号を位置と人数で決める。1 行が「町 × 2020 年の区」で、
根拠の種類（`basis`）とページの URL を書く（列の意味は `block_renamed.py` の先頭）。

### アプリへ入れる（PR-2・261222 §7.3）

作り直したら、次の順に作って入れる。**本番は毎回、了承をいただいてから**。はじめの 1 回は、①〜③ は動いているアプリに影響しない（知らない
key を読まない）。④ は入れた瞬間に沿線の値が変わるので、アプリを出す直前に入れる。**値だけを作り直したとき**（列は同じ）は ② から入れ、③ には
`--from pop_2025_500m` を付ける——付けないと「DB の列はカタログと同じ」で何も入れ替わらず、駅の値だけが古いまま残る。

```bash
python3 pipeline/build_catalog.py && python3 pipeline/validate_catalog.py   # カタログ（48 項目・作り方の文は pop_2025_wording.py）
python3 pipeline/build_area_values.py && python3 pipeline/build_line_corridors.py && python3 pipeline/validate_area_values.py   # 沿線
python3 pipeline/build_mesh_cells.py && python3 pipeline/mesh_cells_test.py  # 地点のまわりのセル

supabase db push                                # ① migration（はじめの 1 回だけ）
python3 pipeline/load_mesh_cells.py             # ② 地点のまわり（約 570MB）
python3 pipeline/load_station_tail.py           # ③ 駅の値（875 番目から後ろ＝2025 年の人口と中古マンション。値だけなら --from pop_2025_500m）
python3 pipeline/golden_pop_2025_test.py --rest # 駅の値・印・順位・関数と REST を CSV と照合（ほかの golden_* も）
python3 pipeline/load_area_values.py            # ④ 沿線（アプリを出す直前）
python3 pipeline/golden_area_values_test.py     # 区域と沿線の全部の値を CSV と照合
```

- **② の前に、本番のディスクの空きが 2GB 以上あるかを見る**（Supabase のダッシュボードの Database → Settings。足りなければ、先にそこで広げる）。
  `load_mesh_cells.py` は途中で、いまの大きさに加えて約 0.9GB（一時の表・並べ替え・書き直した行）と、変更の記録（WAL）を 1GB まで使う。2026-12-24 の本番では
  足りずに失敗した（1 つのトランザクションなので元のまま・261222 §18.5）。使用率が 90% を超えると自動でも広がるが、投入の途中では間に合わないことがある
- **入れたあとの確かめで、本番の API をまとめて読まない**：1 つの IP から `/api/` へ 10 分に 600 回を超えると、WAF が 403 で止める
  （`docs/260916_ops_guard.md` §8.2。画面のスモークが読む分も数に入る）。全部の値は、DB を直接読む黄金テストで比べる

| ファイル | 役割 |
|---|---|
| `pop_2025_wording.py` | 作り方の文・参考値の印の文・出典の単一の定義元（駅と区域のカタログが読む。`validate_catalog.py` は同じ文を別に持って照らし合わせる） |
| `golden_pop_2025_test.py` | 本物の DB で：48 項目の全部の値と印を CSV と照合・後ろの列の並び・駅の束と順位・印の駅が順位から外れない・駅の束が PostgREST の 1 回の上限（1,000 行）に余裕を持って収まる（いま最大 891 行）・`--rest` で PostgREST（anon） |

### 駅の値を、カタログの途中から後ろだけ入れ替える（`load_station_tail.py`）

カタログの途中に列を足すと、そこから後ろの列の番号（DB の `column_id`）が全部ずれる。全部の入れ直し（`load_to_supabase.py`）は、そのあいだアプリの読み手を
止め、`station_hazard` も空にする。`load_station_tail.py` は、**DB とカタログが初めて食い違う列から後ろだけ**を 1 つのトランザクションで入れ替える
（一時の表へ送る → 行を消して入れる → 列ごとの行数と和・手前の列・`station_hazard` を確かめてから確定）。ノートブックの列（1〜796 番目）は動かさない。

```bash
python3 pipeline/load_station_tail.py --dry-run        # 送らずに、どこから入れ替えるかと送る数だけ見る
python3 pipeline/load_station_tail.py                  # 本番（了承をいただいてから）
python3 pipeline/load_station_tail.py --from condo70   # 並びが同じで、値だけ作り直したとき
python3 pipeline/load_readers_test.py --dsn "host=127.0.0.1 port=5546 dbname=trial user=postgres"   # 投入のあいだ読み手が失敗しないか（手元の DB だけ）
```

`load_mesh_cells.py`・`load_area_values.py` も、表を空にする（`truncate`）のをやめて行を消す（`delete`）ようにした。`truncate` は確定まで読み手を待たせ、
3 秒で打ち切られて失敗する。`load_readers_test.py` は、投入を流しながらアプリと同じ役割・同じ上限で読み続け、1 回でも失敗するか、途中の中身が見えたら落とす。

## 推計の無い駅の将来推計は入れない（261226）

将来推計は、もとの国勢調査の年（R6 推計は 2020 年・H30 推計は 2015 年）に人の住んでいた区画だけにある。ノートブックの CSV は、もとの年に人のいなかった
駅の推計を 0 で持つが、これは「0 人になる」という推計ではない。DB には入れない（計画書 `docs/261222_PLAN_population_2025_update.md` §21）。

```bash
python3 pipeline/golden_missing_projection_test.py --trial   # 当てる前：トランザクションの中で migration を当てて確かめ、取り消す
python3 pipeline/golden_missing_projection_test.py           # 当てたあと：本物の DB と REST（anon）で確かめる（全 PASS で exit 0・1 分ほど）
```

| ファイル | 役割 |
|---|---|
| `projection_rules.py` | 決まり（版 × 半径のもとの年の人数が 0 の駅では、人数の全部の年と誤差を空にする）。全量投入（`load_to_supabase.py`）と全数の検査（`validate_load.py`）が使う。CSV を直に読む照合（メッシュの和・年齢の和）には当てない。CSV と DB を比べる照合（`golden_point_mesh_test.py`・`golden_station_age_profile_test.py`）は、推計の無い駅に行が無いことを期待する |
| `golden_missing_projection_test.py` | 推計の無い駅にだけ行が無い（消しすぎ・消し残しが無い）・残りの値が CSV と 1 つ残らず同じ・0 人になる推計は残る・順位・散布・地図の色・エリアの分布・CSV の値・駅の詳細での見え方。`--trial` は、ほかの列が変わらないこと・もう一度当てても消さないこと・想定と違う表では止まること・戻せることも見る |
| `restore_missing_projections.py` | 戻すときだけ使う：消した行を、ノートブックの CSV の値で入れ直す（`--dry-run` で数だけ見る。2,555 行でも 0 行でもなければ止まる） |

## 駅名の検索 — 人がふつうに打つ形から駅を見つける（261225）

駅名は原典の書き方のまま持つ（霞ヶ関・虎ノ門・新宿三丁目・獨協大学前）。以前の検索は打った言葉をそのまま比べていたので、「霞が関」「東京駅」
「新宿３丁目」「独協大学前」「しんじゅく」では 1 駅も出なかった（`docs/261001_fix_user_feedback_ui.md` §6.9.2〜§6.9.4）。比べるための鍵
（`stations` の `name_key`・`name_core`・`search_key`・`kanji_key`・`kanji_core`・`reading_key`）は DB のトリガーが入れるので、駅を入れ直しても、
鍵のためにやることは無い。

**読み**（`stations.reading`・ひらがな）だけは、データとして入れる。駅データ.jp の有料版にだけある「駅名称(カナ)」を加工したもの
（原典 `data/駅データjp/` はリポジトリに入れない）。全量投入（`load_to_supabase.py`）からも呼び、読みが欠ければ止まる。

```bash
python3 pipeline/build_station_readings.py       # 読みの表を作る（路線の取り込み build_lines.py のあと）
python3 pipeline/golden_search_test.py --trial   # 当てる前：駅の表の写しに migration と読みを当てて確かめ、ロールバック（本物の表はロックしない）
python3 pipeline/load_station_readings.py        # migration を当てたあと：読みを入れる（数秒・読み取りは止まらない・何度流してもよい）
python3 pipeline/golden_search_test.py --quick   # 入れたあと：本物の DB と REST（anon）で確かめる（全 PASS で exit 0・7 分ほど）
```

| ファイル | 役割 |
|---|---|
| `build_station_readings.py` | 駅ごとに読みを 1 つ決めて `data/derived/station_readings.csv` を作る。直しの表 → 路線の取り込みで結びつけた駅レコード → 廃止のレコードの順。1 駅でも決まらない・形が違う・知っている読みと違う・要らない直しがあれば止まる |
| `station_reading_fixes.csv` | 人が確かめた読み（理由と出典つき）：原典の誤り（大池遊園・西線11条）・原典では別の駅名（宝町 → スタジアムシティサウス）・原典に無い駅（ケーブルカー・黒部峡谷・ディズニーリゾートライン）・会社で読みの違う駅（木幡：JR は「こはた」・京阪は「こわた」） |
| `load_station_readings.py` | 読みを `stations.reading` に入れる（変わる駅だけ・全駅に付かなければ失敗） |
| `golden_search_test.py` | 打つ言葉の例（人が 1 つずつ答えを決めたもの）で、先頭が人の思う駅・全 9,273 駅を、書き方を替えた形・読み・その駅の会社の中から探して、先頭の「同じ名前（読み）の駅」に出る・打ち進めても候補が消えない（「えき」の途中・濁点を付ける前・数字の混ざったかな）・打っている途中の形も入れた言葉で、別に計算した答えと駅も並びも一致・同じとみる字を 1 字ずつ・前に出ていた駅が前と同じ順で残る（--trial）・列の鍵とトリガー・引数と返り値と権限・アプリの会社の言い方の表（`src/ai/routes/aliases.ts`）が指す会社が全部データにある・REST（anon）。全駅は 35 分ほど（`--quick` は駅を抜いて減らす） |
| `golden_search_model.py` | 検索の決まりを、SQL とは別に Python で書いたもの（黄金テストが、SQL の答えと比べる相手） |

## バスの時刻表と、まちごとの「来る路線の数」（261227）

全国を 250m のセルに分け、歩いて行ける公共交通を数えて、「駅は遠く、バスは 1 路線だけ」の場所（予約制の乗り場が近くにあると分かる所は除く）に何人が住むかを、市区町村・地区・路線ごとに出す。
データ・許諾・数え方・限界・DB と API は `docs/transit_data.md`。

```bash
python3 pipeline/fetch_transit_feeds.py                  # いまの時刻表 → data/transit_raw/<今日>/（はじめは約 12 分。止めても続きから）
python3 pipeline/fetch_transit_feeds.py --only past      # はじめに 1 回：4 年前の時刻表（約 6 分）
python3 pipeline/fetch_transit_feeds.py --only national  # はじめに 1 回：国のバスルート（2011 年度・約 320MB。昔との比べだけに使う）
python3 pipeline/build_transit.py                        # 数えて data/derived/transit/ へ（約 3 分）
python3 pipeline/validate_transit.py                     # 別の数え方で確かめる（全 PASS で exit 0・約 2 分。--before で前の結果と比べる）
python3 pipeline/backtest_transit.py                     # 2010 年・2023 年との比べ → backtest.json（約 1 分）
python3 pipeline/transit_official.py                     # はじめに 1 回：国の「交通空白」等リストアップ一覧表（PDF）→ official_list.csv（poppler の pdftotext を使う）
python3 pipeline/transit_squares.py                      # 全国の地図（/bus）の四角とまちの名前 → public/transit/（コミットする・--check でいまのファイルと比べる）
python3 pipeline/transit_test.py                         # 部品の作り例（通信も本物のデータも使わない・数秒）
python3 pipeline/load_transit.py --check-files           # DB につながず、入れるファイルのつじつまだけを見る
python3 pipeline/load_transit.py                         # DB へ（本番。手元は --dsn "host=127.0.0.1 …"。migration 20261231200000_transit.sql を先に当てる）
python3 pipeline/golden_transit_test.py --rest           # 投入後：関数の答えを、ファイルから別に作った答えと比べる（手元は --dsn。--rest は本番だけ）
```

ODPT の登録の要る時刻表には `.env` の `ODPT_ACCESS_TOKEN` が要る。**許諾の一覧（`transit_rules.ALLOWED_LICENSES`）に無いものは取らない。**
停留所の名前と場所の一覧（`stops_internal.parquet`）は、ODPT の基本ライセンスにより外に出さない（DB にも API にも入れない）。

| ファイル | 役割 |
|---|---|
| `transit_rules.py` | 決まりの単一の定義元：置き場・許諾・数える期間・距離・高速バスの見分け・予約制のフィードの表（`BOOKED_FEEDS`）・同じ路線と同じ会社の見分け・昔との比べ |
| `transit_sources.py`・`transit_site_feeds.csv` | 置き場ごとの一覧の読み方と、版の選び方（数える期間に使われているはずの版。いまの版より古い版には戻らない）。市町村や県、会社のサイトのものは、許諾を公式のページで確かめて表に書く |
| `fetch_transit_feeds.py` | 相手ごとに間を空けて取り、GTFS として読めることを確かめて置く。許諾・出典・sha256・取らなかったわけを `manifest.json` に残す。取れなかったものがあれば exit 1。`--check` で、前に取った日から消えた路線を並べる |
| `gtfs_tables.py`・`gtfs_days.py`・`gtfs_counts.py` | zip の読み方（文字・フォルダ・無い列）と暦／数える日の選び方（いちばん多く繰り返す形の週）／停留所 × 路線の片道の本数（右回りと左回りなど、停留所がほとんど同じ路線は 1 つにまとめる） |
| `bus_national.py` | 国土数値情報のバス停（P11・2022 年度と 2010 年度）とバスルート（N07・2011 年度）の読み方 |
| `transit_names.py`・`transit_links.py`・`transit_operator_links.csv` | 会社・路線・停留所の名前のそろえ方／2 つの名前や 2 つの時刻表に載っている同じバスの見つけ方（止まる停留所と、発車の時刻で見る）／案内で確かめた会社の組 |
| `transit_national.py`・`transit_lines_checked.csv` | 国のバス停データを、路線ごとに「使う・使わない」に分ける（時刻表にある・無くなった、など。わけも残す）／国のデータにだけある路線が、いまも走っているかを調べた表（6,181 路線・確かめた所と日つき） |
| `transit_stations.py`・`transit_rail_changes.csv` | いま列車の来る駅と、列車の代わりのバスの乗り場／廃止・長い運休・新しい駅の表（確かめた所と日つき） |
| `transit_match.py` | 時刻表・国のデータ・代わりのバスを 1 つの「停留所 × 路線」にする：重なるフィードを外す・離れた 2 つのまちの同じ番号を分ける |
| `transit_cells.py`・`transit_places.py`・`transit_tables.py` | セルごとに来る路線を数えて 5 つに分ける（人の住んでいないセルも、歩いて行ける公共交通があれば残す。人は数えない）／地区の名前（国勢調査のいちばん小さい区）／まち・地区 × 路線・路線の表 |
| `build_transit.py` | 上をつなぎ、`data/derived/transit/` に書き出す。取れていない時刻表があれば止まる（`--allow-missing` で続ける） |
| `transit_since_2010.py`・`transit_since_2023.py`・`backtest_transit.py` | 2010 年と（日曜に 1 本も来ない人の割合）・4 年前と（本数が減った人と、1 本も来なくなった人）の比べ |
| `validate_transit.py` | 別の数え方での確かめ：許諾と sha256・鍵が出ていないこと・合計・見本のまちの距離（球面の式）・見本のフィードの便の数（csv モジュール）・国の調査との比べ |
| `transit_official.py` | 国の一覧表（PDF・1,741 市区町村）を読み、県ごとと全国の合計の行で検算して、市区町村のコードを付ける |
| `transit_squares.py` | 引いた地図のための四角（一辺 10km・5km・2.5km ほど）ごとの割合と、まちの名前の置き場所・列車の来ない駅を、画面が読む JSON にする |
| `transit_db_tables.py`・`load_transit.py` | 出力を DB の 8 つの表の形にそろえ、つじつま（人の合計・表どうしのつながり）を見る／一時の表へ COPY → 本物の表を入れ替え（delete → insert・読み手を待たせない）→ 投入後の確認 → 確定 → vacuum |
| `golden_transit_test.py` | DB の関数の答え（まち 59・路線 76・場所 404）＝ ファイルから pandas で別に作った答え・守り・入力の範囲・速さ・REST（anon） |
| `transit_test.py` | 部品の作り例（境目の値・循環線・団地を一方通行で回る路線・予約の要る便・祝日の週・名前の違う同じ路線・国のデータの行の決まりの順・取り直し・鍵を出さないこと） |

**取り直すとき**は `docs/transit_data.md` §9（消えた路線・廃止と運休の駅・判断の空いた会社と路線を見てから、`validate_transit.py --before <前の出力>`）。

## 独立検証（260812）

`data/derived/` の生成は**すべてノートブック 1 回で完結する**（`script/create_dataset_for_AI_Database_Map.ipynb`）。
以前は「ノートブックを再実行しない」前提で CSV を後から加工するスクリプトが 2 本あったが、
所得データ追加のためにノートブックを再実行したタイミングで本体へ畳んだ（`docs/260811_income.md` §4）。

残した 2 本は**書き込みをやめ、独立した方法で検証するだけ**にしてある。生成経路と検証経路が
別なので、両者が一致することが双方の正しさの裏付けになる。

```bash
python3 pipeline/verify_pax_lown_flag.py    # flag_covid_lown を rate_covid から再計算して照合（85 群）
python3 pipeline/verify_station_routes.py   # 路線表を最近傍マッチングで再構成して照合（10,424 行）
```

| スクリプト | 何を検証するか |
|---|---|
| `verify_pax_lown_flag.py` | `flag_covid_lown = \|rate_covid\| > 100%` が成り立つか／S12 から独立に数えた **85 群**と一致するか／`flag_covid` の部分集合か |
| `verify_station_routes.py` | S12 を読み直し、**駅名が同じグループのうち最も近いもの**へ距離で貼り直した結果が、ノートブック出力と完全一致するか（新幹線 103 駅・東海道新幹線 17 駅も確認）|

## 前提

- Python 3.12 系（`python3 --version`）。カタログ生成は標準ライブラリのみ（pandas 不要）。
- 取得スクリプトは `requests` / `pandas` / `openpyxl` と `.env` の `ESTAT_APP_ID` を使う。e-Stat の呼び方（appId の読み方・
  失敗の言い方）は `estat_api.py` の 1 か所——appId と完全な URL は出さない（`estat_api_test.py`）。
- `data/derived/station_dataset.csv` が存在すること（生成は `script/` のノートブック）。
