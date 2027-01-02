# アーキテクチャ（AI Database Map）

システム構成・技術スタック・データモデル・API・**リポジトリ構成（Step1/Step2 の最適設計）**をまとめる。プロジェクトの指針・原則の正は [`.claude/CLAUDE.md`](../.claude/CLAUDE.md)、データの中身は [`dataset.md`](./dataset.md)、過去プロジェクトの教訓は [`Station_Area_Database_Map.md`](./Station_Area_Database_Map.md)。

---

## 1. 概要

- **AI Database Map** ＝ オープンデータを駅×半径で集約し、**地図 ＋ AI** で誰でも使える AIネイティブ Web アプリ。
- **Step1**：データセットを刷新し、アプリを公開（AIは未搭載だが**AI-ready に設計**）。
- **Step2**：Gemini を連携し AIネイティブ化（自然言語 → 同じ共通API）。
- 設計の一貫方針：**「API こそがプロダクト」**。人間UIとLLMが**同一のドメイン層／共通API**を対等に叩く。UIに意味づけ（ラベル・単位・計算）を埋めない。

---

## 2. 技術スタック

| 領域 | 採用 | 選定理由 |
|---|---|---|
| Hosting | **Vercel**（Hobby）| Next.js 一体・プレビューデプロイ・個人開発に最適 |
| 言語 | **TypeScript** | 型付き契約（UIとLLMが同じ型を共有）|
| フレームワーク | **Next.js（App Router）＋ React** | Server Components でSSR取得、Route Handlers を共通APIに。UI/API/AI を1基盤へ統合 |
| 型・検証 | **Zod** | 共通APIの入出力・GUI Chat Protocol を単一スキーマで型化（`z.infer`）|
| 地図描画 | **MapLibre GL JS**（ベクター）| ベクター描画・サーバ側 bbox 絞り込み・大量点のクラスタリング |
| ベースマップ | **国土地理院 最適化ベクトルタイル** | 無料・キー不要・実質クォータなし・出典明記で商用可。日本特化の正確さ＋オープンデータの物語整合（下記注） |
| DB | **Supabase（PostgreSQL）** | マネージド Postgres・認証・RLS・マイグレーション |
| 空間拡張 | **PostGIS** | `ST_DWithin`/`ST_Distance`・geometry。駅の空間検索の土台 |
| グラフ | **Chart.js** | 年次推移・散布図（過去プロジェクトから踏襲）|
| AI / LLM | **Google Gemini（Flash 系）** | 低レイテンシ・**function calling** で共通APIを叩く（Step2）。採用モデルは P8 時点の最新安定を eval で確定（§10.2）|

- **ベースマップの選定**：実装は**地理院 最適化ベクトルタイルのみ**（公式スタイルを淡色トーンに調整・attribution に出典表示）。「試験公開」（正式提供化を検討中の暫定提供）のため、①スタイルURLの env 差し替え（`NEXT_PUBLIC_MAP_STYLE_URL`）、②公式配布 PMTiles の自前コピー（Cloudflare R2 等）、③正式提供の淡色ラスタへの退避、を保険とする。**候補（記録のみ・実装しない）**：OpenFreeMap（キー不要・寄付運営）／MapTiler Flex $30/月（美観オプション。**無料枠は非商用限定**のため既定にしない）。

---

## 3. システムアーキテクチャ

### 3.1 AIネイティブ・トポロジー（反転）
UI 中心ではなく、**ドメイン層＝共通API を中心**に据え、構造化UIとLLMが対等な2つのクライアントとして消費する。

```
      [ LLM (Gemini) ]        [ 構造化UI (Next.js / MapLibre) ]
              \                         /
               \                       /
                ────────── 共通API ──────────   (app/api : Route Handlers)
                             │
                     ドメイン層（不変条件・意味・単位・計算・メトリクスカタログ）   (src/domain)
                             │
                     Supabase / PostgreSQL + PostGIS
```

### 3.2 レイヤ責務
| レイヤ | 責務 | 持たないもの |
|---|---|---|
| **[A] Frontend**（UI/MapLibre/Chart.js）| 描画のみ。API/ドメインを呼んで表示 | ビジネスロジック・指標定義・フォーマット |
| **[B] 共通API ＋ ドメイン層** | **唯一の信頼できるロジック**：不変条件・意味・単位・計算・ランキング・クラスタリング・メトリクスカタログ | フレームワーク依存（ドメインは pure 寄り）|
| **[C] DB**（Supabase/PostGIS）| 正規化テーブル＋カタログ＋空間データの永続化 | 計算ロジック（重い事前集計は materialized view）|
| **[D] AI**（Gemini・Step2）| 自然言語 → 同じドメイン関数（function calling）→ GUI Chat Protocol 応答 | 独自のデータアクセス（UIと別経路を作らない）|

### 3.3 依存方向（構造で「単一の真実」を強制）
```
components(UI) ─┐
app/api ────────┼─→ domain ──→ db ──→ Supabase/PostGIS
ai(Gemini) ─────┘
                       ↑
                shared（型・Zod・GUI Chat Protocol・定数）＝全層が参照
```
- **`domain` は UI/api/ai に依存しない**（framework 非依存・テスト容易）。
- UI・api・ai は **必ず `domain` を経由**（UIから直接DBを叩かない・LLM専用ロジックを作らない）。
- 逆依存（domain → UI等）は禁止。これで「人間とAIが同じロジックを通る」を構造的に保証。

---

## 4. GUI Chat Protocol (Map Edition)

**構造化UI（クリック）とLLM（会話）が produce/consume する共通の応答型**。フロントは応答の種類にかかわらず**同じ描画パス**でレンダリングする（＝「クリック」と「尋ねる」を統一）。`src/shared/protocol.ts` に Zod スキーマで定義。

概念的な形（実装で確定）：
```ts
type MapResponse = {
  messages: Message[]                 // 説明テキスト（UI/LLM共通）
  mapActions: MapAction[]             // setView / drawCircle / highlightStation / addLayer …
  panels: Panel[]                     // trendChart / rankingTable / scatter / stationCard …
  data: unknown                       // パネルが描画する構造化データ
}
```
- **構造化UI**：ボタン/クリック → 共通API → この型を返す → 描画。
- **LLM**：自然言語 → Gemini が function calling で共通API（＝domain）を呼び、**同じ型**を組み立てて返す → 同じ描画パスで表示。
- → 「UIでできること」と「AIでできること」に**ズレが生じない**。

---

## 5. データモデル / スキーマ設計

過去プロジェクトの**約250列ワイド非正規テーブル**（指標追加のたびにスキーマ変更）を廃し、**正規化 ＋ メトリクス・カタログ**へ。データの実体は [`dataset.md`](./dataset.md)（現状499列）。

### 5.1 テーブル設計（方針）
| テーブル | 役割 | 主な列 |
|---|---|---|
| `stations` | 駅グループ（1行1駅）| `grp`(PK), `station_name`, `label`, `prefecture`, `lon`, `lat`, **`geom geometry(Point,4326)`**, `n_op`, フラグ |
| `station_metrics` | **正規化した指標値（ロング）** | `grp`, `metric`, `radius_m`, `year`, `year_base`(増減率用・NULL可), `value` |
| `metric_catalog` | **指標の意味づけ（単一の真実）** | `metric`, `label`, `category`, `unit`, `value_type`, `format`, `radii[]`, `years[]`, `reliability_flag` |

- **命名規約 `{接頭辞}_{年}_{半径}`（dataset.md）がそのまま `(metric, year, radius_m)` の3軸に対応** → ワイドCSVを melt するだけでロング化できる。増減率は `year`＋`year_base`、フラグは `value_type='flag'`。
- **`metric_catalog` が UI選択肢・API検証・Gemini ツール記述の共通ソース**（過去プロジェクトの重複した約200行 dataOptions マップを一掃）。
- `geom` に GiST インデックス、`station_metrics` に `(metric, radius_m, year)` 複合インデックス。重い派生は materialized view。

### 5.2 空間クエリの範囲（Step1 の正直な線引き）
- **駅レベルの空間操作は PostGIS で実クエリ**：駅名検索・**bbox 絞り込み**・最寄駅・「地点から Xkm 内の駅」（`ST_DWithin`）。過去プロジェクトの「全8,000駅を毎回返す」を廃止。
- **半径内の指標集約（人口・事業所等）は 6 半径を事前計算値で提供**：メッシュの**面積按分**はパイプライン側が最も正確に算出済み（`dataset.md`）。任意半径（例「3km以内の人口」）はメッシュ幾何をPostGISに載せてオンザフライ集計する将来拡張、または固定半径間の補間で対応（Step2+）。
- ※「本物の空間クエリ」は Step1 では駅レベルに適用。指標の任意半径集約は段階的に拡張する。

---

## 6. API 設計（共通API）

`app/api` の Route Handlers は**薄いHTTPラッパ**で、実体は `src/domain`。Server Components は domain を直接呼び（HTTP往復を省略）、Client/外部/LLM は同じ契約をHTTP or function callingで叩く。

| エンドポイント | 用途 | ドメイン |
|---|---|---|
| `GET /api/metrics` | **メトリクス・カタログ**（機械可読・自己記述）| `domain/metrics` |
| `GET /api/guide` | **使い方ガイド**（このアプリで何ができるか：ひとこと・できること 4 つと例の質問（駅・地点を選んでいるときの質問も・`docs/261219_user_feedback_chat_station_bug.md`）・使われ方・入っていないもの・使い方・データの範囲。説明用ページ `/about`・About・メタ情報と同じ源。AI の「何ができる？」と MCP の `instructions` もここから作る・`docs/261128_fix_PLAN_app_description.md` §5・DB 不要）| `shared/guide` |
| `GET /api/stations?bbox=…&q=…` | 駅検索・bbox・最寄（`municipality`・`lines`・`nearStation`＋`withinM` などを付けると対象集合の一覧。一覧では `bbox` も絞り込み、近傍なら各駅に起点からの距離 `distM`）| `domain/stations` |
| `GET /api/stations/:grp` | 駅詳細（指標・年次推移・**年齢別の人口**〔`ageStructure`：全半径 × 2015〜2050 年の 4 区分・2026-11-25〕）| `domain/stations` |
| `GET /api/stations/:grp/profile?radiusM=…` | **駅周辺のプロフィール**（駅×半径の要点 12 指標〔2026-11-25 に高齢化率〕と**県内・市内での位置**〔順位・駅数・上位◯%〕、性格の目安〔従業者 ÷ 人口と人の密度の規則〕、災害の要約〔事前計算〕、**見ていないこと**。駅詳細の「概要」タブ・AI の `getStationProfile`・MCP の `get_station_profile` が同じものを読む）| `domain/profile` |
| `GET /api/stations/classes?metric=…&area=…` | **駅の色分け**（指標とエリア〔`area` を 1〜4 回・合わせて 1 つの凡例〕→ 凡例〔段・色・範囲・駅の数・⚠・値なし・色の意味〕・エリアの名前と、駅ごとの段と値〔書いた値つき〕。Web 地図の `?color&colorIn` と `render_map` の色分けが同じものを描く。水準は 5 分位・増減は 0 を中心に 5 段。駅が 5 未満などは理由を返す。`max`〔上限・指標の単位・2026-12-11〕は段を替えずに上限より高い駅へ印〔`aboveMax`〕と数〔`limit`〕を足し、`near:` のエリアには起点の座標と同心円の半径〔`rings`〕を返す。駅ごとに、70㎡換算は件数と平均築年数の添え書き〔`noteJa`〕、エリアが `near:` 1 つだけなら起点からの距離〔`distanceJa`・順位表の近い順と同じ DB の関数〕・2026-12-12。`render_map` も同心円・起点の印・上限より高い駅の白い輪を Web 地図と同じ値で描く〔`domain/style/rings`・PR-5〕）| `domain/style`・`domain/metrics/companions` |
| `GET /api/areas` | **エリアのカタログ**（行政区域 1,961 の鍵 `jp`／`pref:14`／`muni:14100`・名前・親・駅の数・無い値と理由、沿線の幅、区域の指標、エリアの文字列の書き方。AI・画面・MCP がここから選ぶ）| `domain/area-summary` |
| `GET /api/areas/summary?area=…&radiusM=…&colorBy=…` | **エリアの要約**（`area` を 1〜4 回・2 つ以上は比較。区域の値〔行政区域は公表値・沿線はメッシュの按分・駅から N m は駅の円の値・地点から N m〔`point:経度,緯度@m`・100〜20,000m・2026-12-09〕は DB の関数 `point_mesh_values` がその場で数える地点の円の値（駅の値と同じ按分と丸め）。作り方・出典・推計の山と当たり具合〕、無い値と理由、駅の分布〔中央値・四分位・上位と下位〕、内訳〔区・市区町村・都道府県・沿線の駅〕、比較〔そろう年・2020 年＝100 の指数・片方がもう片方に入るときは占める割合〔区は市、市は県に対する人口・推計・事業所・従業者〕〕、色分けの条件と凡例、注記、見ていないこと。AI の `getAreaSummary`・MCP の `get_area_summary` が同じものを読み、名前〔「横浜市」「東横線」「竹橋から 5km」〕はその入口で決める。地点を含む要約は IP ごとに 1 分 30 回まで）| `domain/area-summary`・`domain/style` |
| `GET /api/ranking?metric=…&prefecture=…` | ランキング（`operators`・`routes`・`routeTypes`・`lines` で絞る。会社は鍵＝S12 の会社名で受け、応答の `operatorLabels` と題は表示名。場所は `municipality`（前方一致）・`bbox`（西,南,東,北）・`nearStation`（起点の駅の grp）＋`withinM`（m）で絞り、応答に `municipality`・`bbox`・`near` を返す。近傍なら各行に起点からの距離 `distM` と言い方 `distanceJa`〔「6.3km」〕。`min`・`max`〔値の範囲・指標の単位・画面に出る値で比べる〕は応答に `bounds`〔「6,000 万円以下」〕と範囲の外の駅の数 `outOfBoundsCount`、`sort=distance` は起点からの近い順〔`nearStation`＋`withinM` と組でだけ・ほかは 400〕・2026-12-11。70㎡換算の行には件数と平均築年数の添え書き `noteJa`〔「208件・平均築31.2年」・2026-12-12〕。AI の `rankStations`・MCP の `rank_stations` は同じ範囲と近い順を `maxValue`・`minValue`・`sortBy` で受け、起点だけで絞り範囲か近い順を使った順位は、地図に「よく行く場所」と同じ色分け〔`colorStations`・`near:`・上限〕を開く・2026-12-12 PR-5）| `domain/ranking`・`domain/area`・`domain/metrics/bounds`・`domain/metrics/companions`・`domain/style/origin` |
| `GET /api/growth?x=…&y=…&prefecture=…` | 増減率散布＋クラスタリング（絞り込みはランキングと同じ・場所も）| `domain/growth`・`domain/area` |
| `GET /api/lines` | **路線（運行系統）の一覧**（JR山手線＝環状 30 駅など・駅データ.jp。共通の条件 `lines` に渡す `lineCd`）| `domain/lines` |
| `GET /api/operators` | 運営会社の一覧（条件の鍵 `name`＝S12 の会社名「東京地下鉄」と、人に見せる `label`＝駅データ.jp の事業者名「東京メトロ」・都営は「東京都交通局」）| `domain/operators` |
| `GET /api/transit`・`/api/transit/municipalities`・`/api/transit/lines/:id`・`/api/transit/point`・`/api/transit/sources` | **バスが 1 路線だけの場所**（2026-12-31・`docs/transit_data.md` §10。まちの地区の一覧は、条件で絞って `/api/transit/municipalities/:code/districts`〔JSON〕と `districts.csv` でも取れる。画面は `/bus`・同 §11）：駅が遠く、歩いて行ける定時のバスが 1 路線だけの場所に何人が住むかを、全国・まち（市区町村・政令指定都市は区ごと。`?q=` で名前から探す）・路線・場所（経度緯度の 250m のマス）で返す。どの応答にも、そのまま出せる文 `summaryJa`・注意 `notesJa`・出典・時刻表を取った日が付く。停留所の名前と位置は返さない（許諾）| `domain/transit` |
| `POST /api/chat`（**Step2**）| 自然言語 → GUI Chat Protocol（送信に地図の選択駅と**表示範囲 `bbox`**（パネルに隠れていない部分）を同送。表示範囲は同じ名前の路線——「中央線」＝JR・大阪メトロ——を決めるのと、「このあたり」の質問に使う：ツールの `inMapView` で送信時の範囲そのもので絞り、LLM には広さと中心に近い駅だけを見せる）。**バスの質問の回だけは別の道**（2027-01-01・`src/ai/bus/`・`docs/transit_data.md` §12）：専用の短いプロンプトと道具 2 つで AI が条件を読み、文と表はサーバが作る。AI の文は、出す前に数字を照らす。ボタンの質問は AI を使わない | `domain/*` via `ai/tools`・`ai/bus` |

- **原則**：①生カラム名のパススルー禁止（`metric` は catalog で列挙・検証）、②応答は**意味づけ済み**（label/unit/format 付き）、③各エンドポイントを **Gemini の function calling ツール**として設計（Step2 でそのまま tool 化）。

---

## 7. リポジトリ構成（Step1 / Step2 の最適設計）

### 7.1 設計方針
1. **単一リポジトリ**（データ生成・アプリ・DB・ドキュメントを一箇所に）。個人開発規模では turborepo 等の monorepo ツールは過剰 → **素の Next.js（`src/`）＋ 併設ディレクトリ**で十分。
2. **ドメイン中心**：`src/domain` を「プロダクト」とし、`app/api`・`components`・`ai` はその薄い presentation/adapter（§3.3）。
3. **Step2 は純加算**：Step1 の `domain`・`api`・`shared` は Step2 で**無改変**。AI は `src/ai` と `app/api/chat` と chat UI を**足すだけ**で載る（これが「Step1 で Step2 を見据える」の具体形）。
4. **境界を明確に**：`pipeline`(Python) → `data/derived`(CSV) → `supabase`(投入・スキーマ) → `src`(アプリ)。ツールチェーンが違う層を混ぜない。
5. **Vercel はリポジトリ直下の Next.js をビルド**。`pipeline/`・`data/` は `.vercelignore` で除外。

### 7.2 Step1：AI-ready な基盤 ＋ アプリ公開
```
AI-Database-Map/
├── .claude/                      # Claude Code 指針（CLAUDE.md, settings）
├── docs/                         # 設計・監査ドキュメント（本書・dataset.md ほか）
├── data/                    (gitignore) 生オープンデータ ＋ derived/（成果CSV）
│
├── pipeline/                     # ① データ生成（Python）※現 script/ を発展
│   ├── notebooks/                #   create_dataset_for_AI_Database_Map.ipynb
│   ├── src/                      #   純関数（メッシュ復元・面積按分・重複排除・監査）
│   └── load_to_supabase.py       #   derived CSV → melt/正規化 → Supabase 一括投入（冪等）
│
├── supabase/                     # ② DB（Supabase CLI 規約）
│   ├── migrations/               #   バージョン管理スキーマ（stations, station_metrics, metric_catalog, PostGIS, index）
│   ├── seed.sql                  #   metric_catalog 等の初期投入
│   └── config.toml
│
├── src/                          # ③ アプリ本体（TypeScript）
│   ├── app/                      #   Next.js App Router
│   │   ├── (map)/                #     地図UIルート（page.tsx, layout.tsx）
│   │   └── api/                  #     ★共通API（Route Handlers＝薄いHTTPラッパ）
│   │       ├── metrics/          #        カタログ（自己記述）
│   │       ├── stations/         #        検索・bbox・詳細
│   │       ├── ranking/
│   │       └── growth/
│   ├── domain/                   #   ★ドメイン層＝「プロダクト」（framework非依存・pure寄り）
│   │   ├── metrics/              #      メトリクス・カタログ（単一の真実）
│   │   ├── stations/             #      駅・半径集約・空間クエリ
│   │   ├── ranking/              #      ランキング整形
│   │   └── growth/               #      増減率・散布・クラスタリング（純関数）
│   ├── db/                       #   Supabase クライアント＋型付きクエリ
│   ├── shared/                   #   Zod スキーマ・型・定数
│   │   ├── protocol.ts           #      GUI Chat Protocol (Map Edition)
│   │   ├── metrics.ts            #      指標型・単位・半径・年
│   │   └── constants.ts          #      半径・CRS 等
│   ├── components/               #   React UI（MapLibre 地図・Chart.js・ランキング・散布図）
│   └── lib/                      #   小さなユーティリティ
│
├── public/                       # 静的アセット
├── tests/                        # ドメイン純関数の単体テスト中心（境界値重視）
├── package.json / next.config.ts / tsconfig.json / vitest.config.ts
├── .env.example / .env(gitignore) / .eslintrc / .vercelignore
└── Station_Area_Database_Map/  (参考・現在削除済み) ／ condminium/(探索) ／ slide/(gitignore)
```

**要点**：Step1 の勝ち筋は「派手なUI」ではなく、**意味を持つ共通API ＋ ドメイン層 ＋ メトリクス・カタログ**を作り込み、UIをその薄い consumer にすること。これが Step2 を純加算にする。

### 7.3 Step2：LLM 連携（**Step1 に純加算**）
```
src/
├── ai/                           # ★Step2：LLM 層（すべて domain を再利用）
│   ├── client.ts                 #   Gemini 2.5 Flash クライアント
│   ├── tools.ts                  #   function calling ツール ＝ domain の薄いアダプタ
│   ├── system-prompt.ts          #   ドメイン説明＋GUI Chat Protocol 指示（catalog を注入）
│   └── assemble.ts               #   ツール結果 → GUI Chat Protocol 応答に組立
├── app/api/
│   └── chat/                     #   会話エンドポイント（ストリーミング。tools → domain）
└── components/
    └── chat/                     #   チャットパネル（応答を既存の地図/グラフに描画＝§4）
```
- **無改変**：`src/domain`・`src/app/api`(chat以外)・`src/shared/protocol` は Step1 のまま。
- **AIが叩くのは Step1 の共通APIと同じ domain**（別経路を作らない）。ツール記述は `metric_catalog` から自動生成 → 指標追加が UI/AI に同時反映。
- チャットUIは GUI Chat Protocol 応答を**構造化UIと同じ描画パス**で地図/グラフに反映。

### 7.4 データフロー
```
公開オープンデータ ─(pipeline: Python)→ data/derived/station_dataset.csv(499列ワイド)
   ─(load_to_supabase: melt/正規化)→ Supabase[stations, station_metrics, metric_catalog]
   ─(src/db → src/domain)→ 共通API(app/api) ─┬─→ 構造化UI(components)
                                              └─→ Gemini(ai/tools) ─→ GUI Chat Protocol ─→ UI
```

### 7.5 現状との対応（Step1 = P0–P7b 完了）
Step1 の全ブロックが完了し、下記が実体として存在する。ブロック単位の詳細は [`plan_fable.md`](./plan_fable.md) §9 進捗表を正とする。

| 領域 | 現状 |
|---|---|
| `src/app` | ルート（page/layout）＋**共通API 7ルート**（metrics／stations〔q・bbox・near〕／stations/geojson／stations/[grp]／ranking／growth／health）＋ error/global-error/not-found/loading/icon/opengraph-image |
| `src/domain` | 純関数のドメイン層（metrics・stations/presenter・ranking・growth〔決定的 k-means〕・sources）。**UI/DB への import ゼロ**（ESLint 境界ルールで担保） |
| `src/db` / `src/shared` | supabase-js（anon・RLS）＋ RPC 型付きラッパ（Zod 検証）／ catalog（**583 エントリ・単一の真実**）・protocol（GUI Chat Protocol）・api・format・constants |
| `src/components` | 地図（MapLibre）・検索（cmdk）・FAB・駅詳細（6タブ）・ランキング/散布ダイアログ・About。ダイアログ/詳細/About は遅延ロード（Chart.js を初期バンドルから除外） |
| `supabase/migrations` | RPC・スキーマ・RLS をバージョン管理。空間 RPC（bbox/nearest/geojson）／ランキング・散布 RPC（`prefs text[]`・**単一 jsonb で max-rows 回避**） |
| データ | `stations` **9,273 行**・`station_values` **約 503 万行**。CSV との全数照合レポートあり |
| `pipeline/` | データ生成・投入（Python）。`data/`・`slide/` は gitignore |
| 品質 | typecheck / lint / test / build 緑。Lighthouse **mobile Perf 78・A11y 98**／**desktop Perf 98**（mobile Perf は地図キャンバス LCP が律速） |
| デプロイ | Vercel（`main` マージで本番）＋ **Cron `0 3 * * *` → /api/health**（DB への日次疎通確認。失敗通知は未設定） |

**Step2（P8a・P8b・P8c 完了・純加算）＝Step2 DoD 達成**：
- **P8a（2026-07-11）**：`src/ai`（§7.3）＝`tools`（catalog 駆動の 5 ツール・domain 直呼び）／`client`（`@ai-sdk/google` provider 抽象）／`system-prompt`／`assemble`（ツール結果→**既存 Panel ビルダで MapResponse を決定的に組立**＝§4 の同一描画パス・LLM は幻覚しない）／`catalog-digest`／`rate-limit`。`POST /api/chat`（**AI SDK v6 `ToolLoopAgent`**・`stepCountIs(6)`・SSE ストリーミング＋`data-map` パート・IP レート制限／入力 500 字／45s abort）。主 LLM は **Gemini Flash 系**（§10.2）だが `gemini-2.5-flash` は 2026-07 に新規非対応のため既定は `gemini-flash-latest`（env 切替可・固定版は P8c eval）。
- **P8b（2026-07-12）**：`src/components/chat`＝`ChatPanel`（`@ai-sdk/react` の `useChat`・デスクトップ左併設／モバイル vaul 2スナップ）／`ChatMessage`＋`InlineCard`（**既存 PanelStack で compact インライン描画**）／`panelGroups`（⤢昇格パラメータをツール入力から復元）／`useApplyMapActions`（`onData` で mapActions を即時：selectStation→?grp・highlight・flyTo・clear）／`usePromote`＋`PromotionHost`（駅詳細→右ドロワー・ランキング/散布→既存モーダルを preset で）／`linkifyStations`／`SuggestionChips`。既存 UI は無改変拡張（`MapView` ハイライト層/flyTo/padding・ダイアログ preset・ヘッダ✦AI/⌘K）。→ **「クリックでも会話でも同じ場所に同じ部品」**（§4）をヘッドレスで実証（console error 0）。
- **P8c（2026-07-12）**：評価・強化。`src/ai/eval`（`cases`＝ゴールデン20問／`score`＝純関数採点＋単体テスト）＋`tests/chat-eval.test.ts`（実 /api/chat に SSE で採点・`EVAL=1` で実行）。**eval 20/20 合格**。**モデル確定**（§10.7・[`p8c_eval_report.md`](./p8c_eval_report.md)）：無料既定を **`gemini-flash-lite-latest`**（`gemini-flash-latest` は無料 20 req/日で不足）に。P8a/P8b の**レビュー起点ブラッシュアップ**（プロンプト簡潔化・都道府県厳格化・429/エラー UX・IME 誤送信防止・`inert` a11y・本文リッチテキスト・ハイライト全国可視化 等）も同梱。
- **不変条件**：`src/domain`・`src/shared/protocol`・既存 API・`src/db` は P8a/P8b/P8c とも**無改変**（純加算）。**Step2 DoD 達成**（会話がクリックと同じ描画パス・eval 合格・純加算）。

---

## 8. デプロイ・環境・セキュリティ

- **デプロイ**：Vercel（`main` へのマージで本番デプロイ）。`pipeline/`・`data/` は `.vercelignore`。**Vercel Cron `0 3 * * *` → `/api/health`**（`vercel.json`）が DB に 1 クエリ投げる。**元は Supabase 無料枠の pause 対策だったが、Pro では不要**（2026-09-16）。いまは本番から DB へ届くことの日次確認で、**失敗を知らせる仕組みは用意していない**（死活監視ではない）。
- **環境変数**：`.env`(gitignore)。パイプラインの `ESTAT_APP_ID`、アプリの `NEXT_PUBLIC_MAP_STYLE_URL`（既定＝地理院スタイル・キー不要）・`NEXT_PUBLIC_SITE_URL`（OG/canonical の基点）・`SUPABASE_URL`・`SUPABASE_ANON_KEY`・`SUPABASE_SERVICE_ROLE_KEY`（サーバのみ）・`GEMINI_API_KEY`（Step2・サーバのみ）。本番は **Vercel ダッシュボード**で設定。**鍵・完全URLは出力/ログに出さない**。
- **Supabase**：**RLS 有効化**（読み取りは公開ビュー/匿名ロールに限定）、**SSL 正常化**、CORS 制限、書込は service role をサーバ側のみ。過去プロジェクトの CORS 全開放 / `rejectUnauthorized:false` を踏襲しない。
- **DB 変更**：`supabase/migrations` の**バージョン管理**のみ（`force:true` の破壊的 DROP を使わない）。投入は**バルク＋冪等 upsert**。
- **品質ゲート**：lint / typecheck / unit test（ドメイン純関数中心）を CI で必須化。

---

## 9. 関連ドキュメント

| ドキュメント | 唯一の正とする内容 |
|---|---|
| [`docs/architecture.md`](../docs/architecture.md) | **技術スタック・システムアーキテクチャ**（AIネイティブ・トポロジー／層責務／依存方向／GUI Chat Protocol／データモデル・スキーマ／共通API）・**リポジトリ構成（Step1 / Step2 の最適設計・データフロー）**・デプロイ/環境/セキュリティ |
| [`docs/dataset.md`](../docs/dataset.md) | **データセット**（駅×半径・**全499列の一覧**・収録データと集約パラダイム・CRS・命名規約・**データ特徴量を追加する定石**・次の候補）|
| [`docs/Station_Area_Database_Map.md`](../docs/Station_Area_Database_Map.md) | **過去プロジェクト（参考のみ）**（構成・API・データモデル・機能・**継承すべき点／作り直すべき点**）|
| 各データの設計・監査 | [`population_mesh.md`](../docs/population_mesh.md)（人口・将来人口）／[`land_price.md`](../docs/land_price.md)（地価）／[`bus_point.md`](../docs/bus_point.md)（バス）／[`establishment_employee.md`](../docs/establishment_employee.md)（事業所・従業者）／[`passenger_aggregation.md`](../docs/passenger_aggregation.md)（駅集約・乗降客）／[`CRS.md`](../docs/CRS.md)（座標参照系）|
| [`docs/memo.md`](../docs/memo.md) | 背景メモ（原メモ）|

---

## 10. LLM 実装方針（Step2）— プロバイダと オーケストレーション

Step2（AIネイティブ化）の LLM 層をどう作るかの設計判断。**結論を先に**：AIネイティブ性は「どのLLM／どのフレームワークか」ではなく、**§3・§6 の共通API＋メトリクス・カタログ＝ツール表面**が担保する。ゆえにプロバイダもオーケストレータも**差し替え可能な実装詳細**として `src/ai`（§7.3）に隔離する。（版・料金は **2026-07 時点**で確認済み。各ライブラリの詳説は [`plan_fable.md`](./plan_fable.md) §10）

### 10.1 この層の要件
- 自然言語（日本語）→ **共通APIのツール呼び出し**（function calling）→ 結果を **GUI Chat Protocol（§4）** に組み立て → 地図/グラフへ描画。
- **streaming**（対話の体感）／**構造化出力**（GUI Chat Protocol＝型付きJSON）／**マルチステップのツール呼び出し**（検索→詳細→ランキング…）／**プロバイダ非依存**／**低コスト・無料枠**（個人開発）。

### 10.2 LLM プロバイダ選定
| プロバイダ / モデル | 無料枠 | 特徴 | 位置づけ |
|---|---|---|---|
| **Gemini Flash 系**（2.5 Flash $0.30/$2.50・3 Flash Preview $0.50/$3.00・3.5 Flash $1.50/$9 per 1M tok）| 無料枠あり（2.5 Flash：**1,500 req/日・15 RPM・1M TPM**）、function calling・JSON・1M文脈 | 低遅延・低コスト・日本語良好・マルチモーダル。**採用モデルは P8 時点の最新安定を eval で確定** | **主（開発・本番）** |
| Claude Haiku 4.5 | 無（従量 ~$0.8/$4 per M）| **マルチターンtool-use精度が最良**（「呼ばない」判断も強い）| 精度重視時の代替 |
| GPT-4.1-mini / 4o-mini | 実質安価（4o-mini $0.15/$0.6 per M）| 安定・堅実な tool use | 汎用の代替 |
| Groq（Llama3.3-70B / Qwen / gpt-oss）| 30 RPM・1,000 req/日・超高速(≈315TPS) | 無料・高速・function calling | 開発・コスト最適 |
| OpenRouter（gpt-oss-120b/20b 等）| 20 RPM・200 req/日 | 多数モデルをルーティング | 実験・フォールバック |

- **採用**：**Gemini Flash 系を主**（採用モデルは P8a/P8c の eval でコスト×tool-use 精度から確定）。無料枠で開発、本番は低コスト従量。**プロバイダ非依存の抽象**の背後に置き、tool-use 精度・遅延・レート制限に応じて Claude Haiku 4.5 / GPT-4.1-mini / Groq へ即差し替え可能にする。
- ⚠️ **無料枠の注意**：Gemini 無料枠は**入出力がモデル改善に使われうる**。収録データは公開オープンデータで懸念は小さいが、**ユーザの発話**を扱う本番は**有料枠 or Vertex AI**（学習非利用）を選ぶ。鍵はサーバのみ（§8）。
- 任意で **Vercel AI Gateway**（ルーティング・フォールバック・可観測性・コスト管理）を挟むと、無料枠横断のレート制限回避や障害時フォールバックが容易。

### 10.3 オーケストレーション層の選択肢
| 方式 | 長所 | 短所 | 適合 |
|---|---|---|---|
| **Vercel AI SDK（v6 が現行）** | Next.js/Vercel 一体・**turnkey streaming／`useChat`**・**structured outputs（Zod）＝GUI Chat Protocol**・provider非依存・**`ToolLoopAgent`（ツールループ内蔵・v6）**・巨大コミュニティ | 込み入った多段フローは手続き的に書く。**v5→v6 は破壊的変更大**＝`ai@^6` と `@ai-sdk/react@^6` をセット固定（最初から v6 で実装）| ◎ 既定（最速・最小リスク・スタック最適）|
| **GraphAI** | **宣言的グラフ(YAML/JSON)＝エージェント論理がデータ**・並列/ネスト/リトライ内蔵・`fetchAgent`＝共通APIをノード化・**本アーキテクチャの源流と一致** | コミュニティ小(≈371★)・新パラダイム・Next.js streaming に一手間 | ○ 宣言的な多段フロー層に採用余地大（§10.4）|
| 素の provider SDK | 依存最小 | tool ループ／stream／provider差替を自作 | △ 車輪の再発明 |
| LangChain.js / Mastra 等 | 機能豊富 | 重い・TS慣用から外れる | △ 不要 |

### 10.4 GraphAI の評価（採用余地）
GraphAI（receptron・v2系・TypeScript・v2.0.18/2026）は **非同期データフロー実行エンジン**。エージェント（`geminiAgent`/`openAIAgent`/`anthropicAgent`/`groqAgent` ＋ **`fetchAgent`＝REST APIノード**）を **YAML/JSON の宣言的グラフ**で繋ぎ、並列・map-reduce・リトライ・streaming（`streamAgentFilter` ＋ `@receptron/graphai_express` / Web Streams で SSE）を内蔵。geminiAgent は function calling 対応。

- **本アーキテクチャと親和性が高い理由**：
  - **「AIにコードでなくDSLを書かせる」**（memo）に合致 — エージェント論理が**グラフ＝データ**。将来 LLM 自身に**グラフを生成**させる発展もありうる。
  - **「API こそがプロダクト」**の知的源流（中島聡氏の AI-native 論・MulmoCast/MulmoClaude）と**同一エコシステム**。**GUI Chat Protocol** の発想もこの系譜。`fetchAgent` で**共通APIをそのままノード化**でき思想が一貫。
  - 複雑クエリ（例「A駅とB駅を人口・地価・従業者で比較」）を **並列fan-out→合成→描画**の宣言的グラフで素直に表現できる。
- **コスト/留意**：コミュニティは Vercel AI SDK より小さく、Next.js の streaming は自前配線が要る（Route Handler・**Node runtime**でエンジンを回し Web Streams で送出。鍵はサーバのみ。`@receptron/graphai_express` は Express 向けで**必須ではない**）。Edge runtime は不可（provider SDK が Node 前提）。
- **結論**：**単純な単段フローには過剰**だが、**宣言的な多段エージェント**へ進むなら有力。**ツール表面を共通APIに分離**してあるため、**低リスクに PoC でき可逆**。

### 10.5 推奨アーキテクチャ（決定）
1. **土台（最優先）**：**共通API＋メトリクス・カタログをツール表面に固める**（§3・§6）。AIネイティブ性はここが担保し、オーケストレータは差し替え可能。
2. **プロバイダ**：**Gemini Flash 系を主**（採用モデルは P8 の eval で確定）、**provider非依存の抽象**の背後に。フォールバックに Claude Haiku 4.5 / GPT-4.1-mini / Groq。本番の発話は有料枠/Vertex。
3. **既定オーケストレータ**：**Vercel AI SDK v6**（`ToolLoopAgent`＋tools・structured outputs(Zod)＝GUI Chat Protocol・`useChat`）で **Step2 MVP を最短で出荷**。
4. **GraphAI**：**宣言的な多段フローが要るクエリで PoC**（`fetchAgent`＝共通API、gemini/anthropic エージェント）。有効なら orchestration を GraphAI に寄せる／複雑フローだけ GraphAI・単純対話は AI SDK という**共存**も可。
5. **将来（MCP）**：共通APIを **Model Context Protocol** のツールとしても公開すれば、外部AIクライアント（Claude 等）も同一表面を使え、「API こそがプロダクト」が外部へ拡張される。AI SDK・GraphAI とも MCP を消費可能。

> **キー洞察**：ツール＝共通API に統一してあるので、**「Gemini か／AI SDK か GraphAI か」は後から変えられる**。まず **AI SDK＋Gemini** で出荷し、**GraphAI は宣言的フロー化の判断で段階導入**する。フレームワーク選定に出荷を待たせない。

### 10.6 実装の骨子（`src/ai`・§7.3）
- `tools.ts`：**共通API（`domain`）の薄いアダプタ**をツール定義に。スキーマは **`metric_catalog` から自動生成**（指標追加が UI/AI に同時反映）。
- `assemble.ts`：ツール結果 → **GUI Chat Protocol（Zod）** に組立（AI SDK v6 の structured outputs / GraphAI の最終ノード、どちらでも同型を出力）。
- `client.ts`：**provider 抽象**（Gemini 主・他へ差替）。鍵はサーバのみ、`app/api/chat` から呼ぶ。
- `system-prompt.ts`：ドメイン説明＋カタログ＋GUI Chat Protocol 指示。
- streaming：`app/api/chat` が Web Streams/SSE でトークンと Protocol を送出、`components/chat` が**構造化UIと同じ描画パス**で地図/グラフに反映（§4）。

### 10.7 確定事項（P8c の eval・2026-07 で確定。詳細は [`p8c_eval_report.md`](./p8c_eval_report.md)）
- **採用モデル**：ゴールデン **20 問 eval が 20/20 合格**。**無料デプロイの既定＝`gemini-flash-lite-latest`**（高速 ~3s・日本語ツール選択良好・無料日次枠が実用的）。品質重視/本番は**有料枠 or Vertex AI** の `gemini-flash-latest`（＝3.5-flash）または `gemini-3-flash-preview` に `GEMINI_MODEL` で差し替え。
  - **無料枠の現実（決め手）**：`gemini-2.5-flash` は新規非対応（404）／`gemini-flash-latest` は **20 req/日**で無料運用に耐えない／`gemini-flash-lite-latest` は残枠あり・高速。→ プロバイダ抽象（`GEMINI_MODEL`）で 1 行差し替え可能にしてある。フォールバックは Claude Haiku 4.5 / GPT-4.1-mini / Groq。
  - **2026-09-26 更新**：既定を**番号つきの `gemini-3.5-flash-lite` に固定**し、温度は送らない（＝既定 1.0）。別名 `gemini-flash-lite-latest` の中身が断りなく 3.1→3.5 Flash-Lite に替わっていたため。golden eval 38/38（[`260926_chat_model_eval.md`](./260926_chat_model_eval.md)）。
- **GraphAI**：20 問（検索→詳細→本文・カタログ照会→ランキング・散布・2 駅比較・曖昧駅名・データ外拒否）が **AI SDK v6 `ToolLoopAgent` 単体で完結** → **不採用（既定は AI SDK v6）**。並列 fan-out（例「A駅とB駅を複数指標で並列比較」）が主戦場になった段階で低リスクに再評価（§10.4・可逆）。
- **任意半径クエリ**（§5.2）を LLM から扱う集計方式（事前計算6半径＋補間 or PostGIS 幾何）は**将来拡張**（未着手）。

### 10.8 参考
- GraphAI: [receptron/graphai](https://github.com/receptron/graphai)（[LLM agents](https://github.com/receptron/graphai/blob/main/agents/llm_agents/README.md) / [Streaming](https://github.com/receptron/graphai/blob/main/docs/guide/Streaming.md) / [@receptron/graphai_express](https://www.npmjs.com/package/@receptron/graphai_express)）・[GraphAI 解説(Zenn)](https://zenn.dev/singularity/articles/graphai-index)
- Vercel AI SDK: [vercel/ai](https://github.com/vercel/ai)・[AI SDK 6](https://vercel.com/blog/ai-sdk-6)・[v5→v6 移行ガイド](https://ai-sdk.dev/docs/migration-guides/migration-guide-6-0)・[Gemini × AI SDK 例](https://ai.google.dev/gemini-api/docs/vercel-ai-sdk-example)
- プロバイダ: [Gemini 料金](https://ai.google.dev/gemini-api/docs/pricing) / [レート制限](https://ai.google.dev/gemini-api/docs/rate-limits)・[Groq レート制限](https://console.groq.com/docs/rate-limits)・[OpenRouter 無料モデル](https://openrouter.ai/collections/free-models)
