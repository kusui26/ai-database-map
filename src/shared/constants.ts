/**
 * アプリ全体で共有する不変の定数（意味づけの最下層）。
 *
 * 半径・都道府県・カテゴリ・配色トークンの「単一の真実」。
 * domain / UI / api / ai はすべてこの 1 ファイルを参照し、値の重複定義を作らない（DRY）。
 * ここでは型を明示し、`any` / `as` を使わない（.claude/CLAUDE.md §3）。
 */

// --- 半径（6 段） --------------------------------------------------------

/** 集約半径（メートル）。dataset.md の 500m–20km に対応。 */
export type RadiusM = 500 | 1000 | 2000 | 5000 | 10000 | 20000

/** 昇順に並べた集約半径。UI の半径セグメント・API 検証の母集合。 */
export const RADII_M: readonly RadiusM[] = [500, 1000, 2000, 5000, 10000, 20000]

/** 半径の表示ラベル（例 1000 → "1km"）。 */
export const RADIUS_LABELS: Readonly<Record<RadiusM, string>> = {
  500: '500m',
  1000: '1km',
  2000: '2km',
  5000: '5km',
  10000: '10km',
  20000: '20km',
}

/** number → 半径ラベル（6 段以外は m 表記にフォールバック・as を使わない安全参照）。 */
export function radiusLabel(radiusM: number): string {
  const known = RADII_M.find((radius) => radius === radiusM)
  return known === undefined ? `${radiusM}m` : RADIUS_LABELS[known]
}

/** 6 段の半径のどれかか（型ガード）。 */
export function isRadiusM(value: number): value is RadiusM {
  return RADII_M.some((radius) => radius === value)
}

// --- カテゴリ（指標の大分類） --------------------------------------------

/** 指標カテゴリ。catalog.json / GUI Chat Protocol と一致（plan_fable §3.1）。 */
export type Category =
  | 'passenger'
  | 'population'
  | 'income'
  | 'sales'
  | 'population_forecast'
  | 'land_price'
  | 'condo'
  | 'bus'
  | 'establishment'
  | 'employee'

/** 表示順を保持したカテゴリ一覧。 */
export const CATEGORIES: readonly Category[] = [
  'passenger',
  'population',
  'income',
  'sales',
  'population_forecast',
  'land_price',
  'condo',
  'bus',
  'establishment',
  'employee',
]

/** カテゴリの日本語ラベル。 */
export const CATEGORY_LABELS_JA: Readonly<Record<Category, string>> = {
  passenger: '乗降客数',
  population: '人口',
  income: '所得',
  sales: '売上',
  population_forecast: '将来推計人口',
  land_price: '地価',
  condo: '中古マンション',
  bus: 'バス',
  establishment: '事業所',
  employee: '従業者',
}

/**
 * 駅詳細のタブ。**指標のカテゴリ ＋ 指標ではないタブ（概要・災害）**。
 *
 * `Category` は**指標カタログの語彙**である（`/api/metrics?category=`・AI ツールの `category` 引数・
 * ランキングの絞り込み・カタログの CSV 列）。ここに「災害」を足すと、**指標ではないものが
 * 指標の語彙に混ざる**——だからタブの型を分ける（`docs/260828_fix_flood.md` §4.1）。
 *
 * **将来推計人口（`population_forecast`）はタブではない**——人口タブの中に実績と並べて描く。
 * 以前はこの型が `Category` を丸ごと含んでいたので型検査を通り、チャットが将来推計人口に
 * 焦点を当てた駅詳細を ⤢ で開くと、**どのタブも選ばれず「データがありません」と出た**
 * （`docs/261001_fix_user_feedback_ui.md` §4.3）。型から外し、カテゴリ → タブは `detailTabFor` だけが写す。
 */
export type DetailTab = 'overview' | Exclude<Category, 'population_forecast'> | 'hazard'

/**
 * 詳細タブ（表示順）。URL の `?tab` が受け付ける値もこの 10 個だけ（`components/detail/useDetailTab.ts`）。
 *
 * **概要は先頭**（2026-10-09 B4・`docs/261001_fix_user_feedback_ui.md` §12-7）。駅周辺のプロフィール（全カテゴリの要点と
 * 県内・市内での位置・性格の目安・見ていないこと）で、どのタブから見ればよいかを決める入口になる。
 *
 * **地価は人口の右**（2026-11-11・`docs/261110_fix_PLAN.md` §6）。**災害は末尾**（2026-11-13・利用者の依頼。
 * 11-11〜13 はヘッダのバッジを外した代わりに地価の右＝5 番目に置いていた・同 §6 の追記・D-3）。末尾は既定では
 * 帯の外なので、選ばれたとき（覚えていたタブ・AI の焦点 `?tab`）は帯を送って見せる（下の ⚠）。
 * 所得（そこに住む人の稼ぎ）と売上（そこで落ちるお金）は隣のまま。`CATEGORIES`（指標の語彙の並び・AI の
 * カタログ要約もこれを読む）とは別の並びで、こちらを替えてもプロンプトは変わらない。
 *
 * ⚠ タブ帯は 7 タブで 460px、8 タブ（売上）で 516px、9 タブ（災害）で 572px、**10 タブ（概要）で 628px** になり、
 * パネル幅 420px を超えて横スライドが要る（パネルを広げると地図が狭くなるので広げない・
 * `docs/260805_research_add_dataset_economy.md` §16.3）。後ろのタブ（広い画面ではバスから右、携帯では売上から右）は
 * 既定では帯の外かフェードの下にあるため、
 * 帯の右端にフェードを出し、**選んだタブは帯を送って見せる**（`StationDetailPanel.tsx`・
 * `docs/260816_sales.md` §7.4 案A・`tests/panel-layout.test.ts`）。
 */
export const DETAIL_TABS: readonly DetailTab[] = [
  'overview',
  'passenger',
  'population',
  'land_price',
  'condo',
  'income',
  'sales',
  'bus',
  'establishment',
  'employee',
  'hazard',
]

/**
 * URL にも、この端末の記憶にもタブが無いときのタブ。**概要**（駅周辺のプロフィール・2026-10-09 B4）。
 * 以前は乗降客数を「駅の概要」の代わりにしていた。選んだタブは覚えるので、乗降客数を見たい人はそれが続く。
 */
export const DEFAULT_DETAIL_TAB: DetailTab = 'overview'

/** 指標カテゴリ → 駅詳細のタブ。将来推計人口は人口タブにある（チャットの駅詳細も人口として描く）。 */
export function detailTabFor(category: Category): DetailTab {
  return category === 'population_forecast' ? 'population' : category
}

/** タブの日本語ラベル。指標ぶんは `CATEGORY_LABELS_JA` を単一の出所として使う（重複させない）。 */
export const DETAIL_TAB_LABELS_JA: Readonly<Record<DetailTab, string>> = {
  overview: '概要',
  ...CATEGORY_LABELS_JA,
  hazard: '災害',
}

// --- 配色トークン（plan_fable §2.4） ------------------------------------
// Chart.js（canvas）が直接消費するため、Tailwind 既定パレット相当の sRGB hex で保持する。

/** アクセント（選択駅・半径サークル・主ボタン）= indigo-600。 */
export const ACCENT_COLOR = '#4f46e5'

/** 警告（信頼性フラグ lowbase/lown）= amber-500。 */
export const WARNING_COLOR = '#f59e0b'

/**
 * 添える線の灰色（dataviz の emphasis：主の線はカテゴリ色、添える線は灰色）= slate-500。白の上で 4.7:1。
 * 中古マンションの推移の成約価格情報の線（2023 年からの短い線。増減率は取引価格情報の線で見る・2026-12-10）。
 */
export const DEEMPHASIS_COLOR = '#64748b'

/**
 * カテゴリ別のチャート配色。
 * 将来推計（population_forecast）は人口の淡色で、破線運用は各チャート側が担う。
 */
export const CATEGORY_COLORS: Readonly<Record<Category, string>> = {
  passenger: '#1e293b', // slate-800
  population: '#2563eb', // blue-600
  income: '#0d9488', // teal-600
  sales: '#ea580c', // orange-600（お金の暖色。地価 amber-600 とは色相・彩度で分かれる）
  population_forecast: '#93c5fd', // blue-300
  land_price: '#d97706', // amber-600
  // 中古マンション（2026-12-10）。地価（amber）・売上（orange）・従業者（pink）と色相と明るさで分かれる濃いローズ。
  condo: '#be123c', // rose-700
  bus: '#059669', // emerald-600
  establishment: '#7c3aed', // violet-600
  employee: '#db2777', // pink-600
}

/**
 * 推計の棒の不透明度（`trendChart.projectedFrom`・2026-11-25 年齢別の人口）。Web（Chart.js）・ビューア（SVG）・ECharts で同じ値。
 * 年齢の 4 区分は 1 つの色相の濃淡（若い＝淡い → 高齢＝濃い）なので、淡くしても隣の区分と明るさで分かれる値にした：
 * 白に重ねた 4 色の隣どうしの OKLCH の明るさの差が 0.06 以上（dataviz の `validate_palette.js --ordinal`）。0.55 以下だと
 * 15〜64 歳と 65〜74 歳、65〜74 歳と 75 歳以上が近づきすぎる（0.057）。
 */
export const PROJECTED_OPACITY = 0.6

/**
 * 実績と推計の境の描き方（Web の Chart.js とビューアの SVG で同じにする）：破線（slate-400・線 4px と間 3px）を引き、
 * その右に「推計」（slate-500）を、破線から 4px 離して書く。
 */
export const PROJECTION_RULE_COLOR = '#94a3b8'
export const PROJECTION_RULE_DASH_PX: readonly [number, number] = [4, 3]
export const PROJECTION_LABEL_COLOR = '#64748b'
export const PROJECTION_LABEL_GAP_PX = 4

/**
 * 積み上げの区分の間のすき間（px・面の色が見える）。区分が明るさの差だけで分かれないように、すき間でも分ける（dataviz）。
 * Web の Chart.js とビューアの SVG で同じ。
 */
export const SEGMENT_GAP_PX = 2

/**
 * 散布図クラスタの配色（旧プロジェクト Station Area Database Map と同一の 4 色）。
 *
 * クラスタ番号は k-means の任意 index で意味を持たないため、色は「集団の区別」だけを担う
 * （凡例は出さない・docs/260728_scatter_plot_color.md）。決定的 k-means は k=4 のため 4 色で足り、
 * それを超える番号は clusterColor() が循環させる。非空タプル型で空配列を型として禁止する。
 */
export const CLUSTER_COLORS: readonly [string, ...string[]] = [
  '#ff6384', // ピンクレッド
  '#36a2eb', // ブルー
  '#ffce56', // イエロー
  '#4bc0c0', // ティール
]

/** クラスタ番号 → 配色（範囲外・負値・小数は剰余で循環し、必ず色を返す純関数）。 */
export function clusterColor(clusterIndex: number): string {
  const size = CLUSTER_COLORS.length
  const wrapped = ((Math.trunc(clusterIndex) % size) + size) % size
  return CLUSTER_COLORS[wrapped] ?? CLUSTER_COLORS[0]
}

// --- 併設パネルのレイアウト（260804） -----------------------------------

/**
 * 左のチャットと右の駅詳細ドロワーの幅（px）。**2 枚は同じ幅にする。**
 *
 * 380px 時代は駅詳細のタブ帯（当時 6 タブ＝404px）が**どの画面幅でも 24px はみ出し**、
 * 常に横スライドが要る状態だった。16px の余裕を足した 420px にしてスライドを無くした
 * （docs/260804_station_window_width.md §1・§4）。
 *
 * ⚠ 260813 に**所得タブを足して 7 タブ＝460px**、260817 に**売上タブで 8 タブ＝516px**、
 * 260828 に**災害タブで 9 タブ＝572px** になり、はみ出しは 152px。ここをさらに広げると
 * 地図が狭くなるため広げない、と判断している（docs/260805_research_add_dataset_economy.md §16.3）。
 * 7 タブまでは「最後のタブが 26px 見える」で続きに気づけたが、**8 タブ以降は完全に隠れる**ので
 * **帯の右端にフェード**を出し、**選んだタブは帯を送って見せる**
 * （docs/260816_sales.md §7.4 案A・docs/260828_fix_flood.md §4.2）。
 * この不変条件は `tests/panel-layout.test.ts` が守る。
 *
 * この 1 つの値から **flyTo の余白・キャンバスの左右端・FAB の退避位置**を算出する。
 * 以前はそれぞれに数値が直書きされており、片方だけ直すと
 * 「flyTo が選択駅をパネルの裏に置く」「キャンバスがドロワーと重なる」といったズレが起きた。
 */
export const PANEL_WIDTH_PX = 420

/** パネルと画面端・パネル同士のあいだの余白（px）。Tailwind の `*-3` と同値。 */
export const PANEL_GAP_PX = 12

/**
 * パネルの width に入れる CSS。画面が狭いときは縮める（その場合はタブがスライドするが、
 * 依頼どおり許容する・§4.1）。
 */
export const PANEL_WIDTH_CSS = `min(${PANEL_WIDTH_PX}px, calc(100% - ${PANEL_GAP_PX * 2}px))`

/**
 * 地図の**フッター行**——出典表示（MapLibre attribution・右下）とスケール（左下）のために、
 * 画面下端へ空けておく帯の高さ（px）。Tailwind の `bottom-9` と同値。
 *
 * 出典の表示は利用条件（国土地理院・気象庁・国土交通省とも出典明記を求めている）だが、
 * パネル類が `bottom-3` まで届いていたため、**駅を選ぶと出典がドロワーの裏に隠れていた**
 * （2026-08-28・ハッカソン事務局からの指摘）。デスクトップの浮遊 UI（チャット・駅詳細・FAB）は
 * この帯より上に置き、帯には出典とスケール**だけ**を出す——どのパネルを開いていても読めるようにする
 * （`docs/260828_fix_source_display.md` §2〜§4）。
 *
 * 内訳：下余白 6 ＋ 出典ピル 24（行 20 ＋ 上下 2）＋ 上の隙間 6。**36 より広げない**——
 * 広げるほど FAB が浮いて見える（同 §2.3）。
 * モバイルはボトムシートが下端を覆う構造なので帯は作らず、出典を FAB より上に置く
 * （`globals.css`）。
 */
export const MAP_ATTRIBUTION_STRIP_PX = 36

/**
 * 左下の FAB の行の高さ（px・ボタン 1 段＝上下の余白 8 ＋ 行 20 ＋ 8）。広い画面のエリアの図の列は、出典の帯とこの行の上で
 * 止める——列の下に FAB を見せ、図を開いたままランキング・散布へ移れるように（2026-10-15 B5e）。
 */
export const FAB_ROW_HEIGHT_PX = 36

/**
 * 地図の出典に出す MapLibre の表記（MapLibre 既定の `customAttribution` と同じ HTML）。
 *
 * `attributionControl` にオプションを渡すと、MapLibre の既定オプション（この表記を含む）が
 * **マージではなく丸ごと置き換わる**ので、こちらで持って明示的に渡す
 * （`docs/260828_fix_source_display.md` §1.3）。法的義務は無い（BSD-3）が、元からあったものを
 * 理由なく落とさない。
 */
export const MAPLIBRE_CREDIT_HTML =
  '<a href="https://maplibre.org/" target="_blank" rel="noopener">MapLibre</a>'

// --- 都道府県（47） -----------------------------------------------------

/** 都道府県（JIS X 0401 コード＋名称）。ランキングの都道府県フィルタ等で使用。 */
export type Prefecture = {
  /** JIS 都道府県コード（"01"–"47"・ゼロ埋め 2 桁）。 */
  readonly code: string
  /** 都道府県名（例 "東京都"）。 */
  readonly name: string
}

/** 47 都道府県（コード昇順）。 */
export const PREFECTURES: readonly Prefecture[] = [
  { code: '01', name: '北海道' },
  { code: '02', name: '青森県' },
  { code: '03', name: '岩手県' },
  { code: '04', name: '宮城県' },
  { code: '05', name: '秋田県' },
  { code: '06', name: '山形県' },
  { code: '07', name: '福島県' },
  { code: '08', name: '茨城県' },
  { code: '09', name: '栃木県' },
  { code: '10', name: '群馬県' },
  { code: '11', name: '埼玉県' },
  { code: '12', name: '千葉県' },
  { code: '13', name: '東京都' },
  { code: '14', name: '神奈川県' },
  { code: '15', name: '新潟県' },
  { code: '16', name: '富山県' },
  { code: '17', name: '石川県' },
  { code: '18', name: '福井県' },
  { code: '19', name: '山梨県' },
  { code: '20', name: '長野県' },
  { code: '21', name: '岐阜県' },
  { code: '22', name: '静岡県' },
  { code: '23', name: '愛知県' },
  { code: '24', name: '三重県' },
  { code: '25', name: '滋賀県' },
  { code: '26', name: '京都府' },
  { code: '27', name: '大阪府' },
  { code: '28', name: '兵庫県' },
  { code: '29', name: '奈良県' },
  { code: '30', name: '和歌山県' },
  { code: '31', name: '鳥取県' },
  { code: '32', name: '島根県' },
  { code: '33', name: '岡山県' },
  { code: '34', name: '広島県' },
  { code: '35', name: '山口県' },
  { code: '36', name: '徳島県' },
  { code: '37', name: '香川県' },
  { code: '38', name: '愛媛県' },
  { code: '39', name: '高知県' },
  { code: '40', name: '福岡県' },
  { code: '41', name: '佐賀県' },
  { code: '42', name: '長崎県' },
  { code: '43', name: '熊本県' },
  { code: '44', name: '大分県' },
  { code: '45', name: '宮崎県' },
  { code: '46', name: '鹿児島県' },
  { code: '47', name: '沖縄県' },
]

/**
 * 複数選択の表示ラベル（空＝`emptyLabel`／1–2件＝連結／3件以上＝先頭＋他N件）。
 * 都道府県・運営会社など、同じ文法のセレクタで共用する（DRY）。
 */
export function selectionLabel(items: readonly string[], emptyLabel: string): string {
  if (items.length === 0) return emptyLabel
  if (items.length <= 2) return items.join('・')
  return `${items[0]} 他${items.length - 1}件`
}

/** 選択都道府県の表示ラベル（空＝全国）。 */
export function prefectureLabel(prefectures: readonly string[]): string {
  return selectionLabel(prefectures, '全国')
}

/** 選択運営会社の表示ラベル（空＝全社・260730）。 */
export function operatorLabel(operators: readonly string[]): string {
  return selectionLabel(operators, '全社')
}

// --- 路線（事業者種別・260731） -----------------------------------------

/**
 * 事業者種別コード（国土数値情報 S12 の `S12_005`）。
 * 「新幹線駅のみ」は名前の部分一致ではなく**このコード 1** で厳密に表現できる
 * （docs/260730_scatter_plot_routes.md §1.2）。
 */
export const ROUTE_TYPES = [1, 2, 3, 4, 5] as const
export type RouteType = (typeof ROUTE_TYPES)[number]

/** 事業者種別の表示名（チップ・パネルタイトルで共用）。 */
export const ROUTE_TYPE_LABELS: Readonly<Record<RouteType, string>> = {
  1: '新幹線',
  2: 'JR在来線',
  3: '公営鉄道',
  4: '民営鉄道',
  5: '第三セクター',
}

/** コード → 表示名（未知のコードはそのまま数値を返す・安全側）。 */
export function routeTypeLabel(code: number): string {
  const known = ROUTE_TYPES.find((type) => type === code)
  return known === undefined ? `種別${code}` : ROUTE_TYPE_LABELS[known]
}

/** 選択路線の表示ラベル（空＝全路線・260731）。 */
export function routeLabel(routes: readonly string[]): string {
  return selectionLabel(routes, '全路線')
}

/** 選択した路線（運行系統）の表示ラベル（名前・空＝全路線・261008 L2）。 */
export function lineLabel(names: readonly string[]): string {
  return selectionLabel(names, '全路線')
}

/**
 * 路線セレクタのボタン表示（路線と種別は 1 つのコントロールで扱う・空＝全路線）。
 * 種別を先に並べる：「新幹線」だけを押す使い方が最も多く、先頭に出したほうが読み取りやすい。
 */
export function routeFilterLabel(routes: readonly string[], routeTypes: readonly number[]): string {
  return routeLabel([...routeTypes.map(routeTypeLabel), ...routes])
}

/**
 * 路線一覧の 1 行の表示名。**同名の路線が複数社にあるときだけ**識別子を足す
 * （§9 決定 5：常に会社名を併記すると幅 200px で切れる）。
 *
 * 識別子は会社名ではなく**会社数**にする。実測では重複 28 本すべてで会社名の併記が
 * 行幅（約 14 字）に収まらず（「山陽線（九州旅客鉄道・西日本旅客鉄道）」＝18 字）、
 * 切れた表示は識別子として役に立たないため。会社数は「この名前を選ぶと N 社ぶんが対象」
 * （§9 決定 4）という、選択時にいちばん効く情報でもある。会社名の全文は
 * ホバー（title 属性）と、会社名での検索で辿れる。
 */
export function routeOptionLabel(route: string, operators: readonly string[]): string {
  return operators.length <= 1 ? route : `${route}（${operators.length}社）`
}

// --- 路線（運行系統・駅データ.jp・261008 L2） ------------------------------
// 上の「路線」（S12 の法令上の路線）とは別物。利用者が呼ぶ路線（JR山手線＝環状 30 駅）で、
// 共通の条件 `lines`（路線コード）で絞る（docs/261001_fix_user_feedback_ui.md §6.8）。

/** 路線区分（駅データ.jp の line_type）。 */
export const LINE_TYPES = [0, 1, 2, 3, 4, 5] as const
export type LineType = (typeof LINE_TYPES)[number]

/** 路線区分の表示名。 */
export const LINE_TYPE_LABELS: Readonly<Record<LineType, string>> = {
  0: 'その他',
  1: '新幹線',
  2: '一般',
  3: '地下鉄',
  4: '路面電車',
  5: 'モノレール・新交通',
}

/** コード → 表示名（未知のコードは「その他」）。 */
export function lineTypeLabel(code: number): string {
  const known = LINE_TYPES.find((type) => type === code)
  return known === undefined ? LINE_TYPE_LABELS[0] : LINE_TYPE_LABELS[known]
}

/** 1 回の指定で受ける路線の数の上限（URL・SQL の any を大きくしない）。 */
export const MAX_LINES_PER_QUERY = 30

/**
 * 路線データの出典（About と `/api/lines` で共用）。版は取り直さないので固定（計画書 §12-19）。
 * 規約上の表示義務は無いが、歓迎とあるので出す。
 */
export const LINE_SOURCE = {
  nameJa: '駅データ.jp',
  url: 'https://ekidata.jp/',
  versionJa: '2024-04-26 版',
} as const

// --- エリア（市区町村・範囲・近傍・2026-10-08 B2） ---------------------------
// 一覧・ランキング・散布の共通の条件（docs/261001_fix_user_feedback_ui.md §6.4 B2）。言い方はここで 1 か所に決め、
// 図の題・AI への返却・画面のチップが同じ言葉を使う。

/** 地図の範囲で絞ったときの言い方。 */
export const MAP_AREA_LABEL_JA = '地図の表示範囲'

/** 近傍の半径（m）の下限・上限（共通 API と AI のツールで同じ）。 */
export const NEAR_MIN_RADIUS_M = 100
export const NEAR_MAX_RADIUS_M = 100_000

/**
 * 地点から N m の半径（m）の下限・上限（2026-12-09・`docs/261208_PLAN_point_area.md` §5・D-2）。DB の関数
 * `point_mesh_values` の入力の確かめと同じ値（`tests/area-ref.test.ts` が migration の文字と照合する）。
 */
export const POINT_MIN_RADIUS_M = 100
export const POINT_MAX_RADIUS_M = 20_000

const METERS_PER_KM = 1000

/**
 * 距離の言い方。1km 未満は m（「850m」）、1km 以上は km で小数 1 桁（「4.9km」）、ちょうどなら小数なし（「5km」）。
 * 起点からの距離（順位表・AI への返却）と、近傍の半径（「竹橋から 5km」）で同じ言い方にする。
 */
export function distanceLabel(meters: number): string {
  const rounded = Math.round(meters)
  if (rounded < METERS_PER_KM) return `${rounded}m`
  const km = Math.round(meters / 100) / 10
  return Number.isInteger(km) ? `${km}km` : `${km.toFixed(1)}km`
}

/** 近傍の言い方（「竹橋から 5km」）。起点は駅の表示名（同じ名前の駅は「大塚（東日本旅客鉄道）」）。 */
export function nearLabel(originLabel: string, radiusM: number): string {
  return `${originLabel}から ${distanceLabel(radiusM)}`
}

// --- よく行く場所（起点の駅からの色分け・2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5・§10） ---

/** 「よく行く場所にする」で色分けする指標（中古マンション〈70㎡換算〉）。 */
export const ORIGIN_METRIC_KEY = 'condo70'

/** 地図の札の半径の選択肢（m・直線距離・10・20・30・50km）。大手町から直線で大宮・横浜は 27.6km、千葉 32.6km・立川 31.7km。 */
export const ORIGIN_RADII_M: readonly number[] = [10_000, 20_000, 30_000, 50_000]

/** 「よく行く場所にする」の半径（30km）。 */
export const DEFAULT_ORIGIN_RADIUS_M = 30_000

/**
 * 色分けをしない指定（共通 API `/api/areas/summary` の `colorBy=none`・エリアの図の URL `figColor=none`・
 * ⤢ の条件）。地図の初期バンドルからも読むので、ここ（依存の無い定数）に置く（2026-10-15 B5e）。
 */
export const NO_COLORING = 'none'

// --- ハザード（水害・docs/260824_flood.md §5.4） --------------------------
// 水害レイヤは「駅×半径の指標」ではなく**地図のレイヤ**という別の軸なので、
// `Category` とは混ぜず、ここに独立した語彙を置く（metric_catalog に水害を混ぜない）。

/** ハザードレイヤのグループ（表示の束ね方）。`hazard-catalog.json` の `groups` と一致する。 */
export type HazardGroup =
  'flood' | 'inland_flood' | 'storm_surge' | 'tsunami' | 'landslide' | 'terrain' | 'realtime'

/** 表示順を保持したハザードグループ一覧。 */
export const HAZARD_GROUPS: readonly HazardGroup[] = [
  'flood',
  'inland_flood',
  'storm_surge',
  'tsunami',
  'landslide',
  'terrain',
  'realtime',
]

/**
 * グループの日本語ラベル。
 * ⚠ `terrain` は「参考：地形」と明示する。地形は**ハザード（浸水想定）ではない**ので、
 * 同じ見え方にすると根拠の質が違うものを混ぜてしまう（docs/260824_flood.md §3.7）。
 */
export const HAZARD_GROUP_LABELS_JA: Readonly<Record<HazardGroup, string>> = {
  flood: '洪水',
  inland_flood: '内水（雨水出水）',
  storm_surge: '高潮',
  tsunami: '津波',
  landslide: '土砂災害',
  terrain: '参考：地形',
  realtime: '今の危険度（リアルタイム）',
}

/**
 * 危険度レベル（軽い順）。
 *
 * ⚠ 最も軽い段階を `safe`（安全）と呼ばない。**白＝「想定区域が指定されていない」であって
 * 「安全」ではない**——これがこの機能でいちばん大事な不変条件だから（docs/260824_flood.md §7.5-1）。
 * 型の名前からしてそう読めるようにしておく。
 */
export type HazardLevel = 'none' | 'caution' | 'warning' | 'danger' | 'critical'

/** 軽い順に並べたハザード危険度。比較（重い方を採る）はこの順に依る。 */
export const HAZARD_LEVELS: readonly HazardLevel[] = [
  'none',
  'caution',
  'warning',
  'danger',
  'critical',
]

/** 危険度の日本語ラベル。`none` は「安全」ではなく「想定区域外」。 */
export const HAZARD_LEVEL_LABELS_JA: Readonly<Record<HazardLevel, string>> = {
  none: '想定区域外',
  caution: '注意',
  warning: '警戒',
  danger: '危険',
  critical: '極めて危険',
}

/**
 * 危険度バッジの配色（**公式タイルの配色とは別物**）。
 * タイルの色は原典の凡例に従うしかないので、こちらは「地点カードのバッジ」用の重症度ランプ。
 * ⚠ 色だけで危険度を伝えない（色＋アイコン＋テキストの 3 重・同 §7.6）。
 */
export const HAZARD_LEVEL_COLORS: Readonly<Record<HazardLevel, string>> = {
  none: '#94a3b8', // slate-400
  caution: '#eab308', // yellow-500
  warning: '#f97316', // orange-500
  danger: '#dc2626', // red-600
  critical: '#7f1d1d', // red-900
}

/**
 * 危険度の記号。**色だけで危険度を伝えない**ための 3 要素（色・記号・テキスト）のうちの 1 つ
 * （1 型・2 型色覚への配慮・docs/260824_flood.md §7.6）。絵文字ではなく、どの環境でも出る記号を使う。
 */
export const HAZARD_LEVEL_ICONS: Readonly<Record<HazardLevel, string>> = {
  none: '—',
  caution: '△',
  warning: '⚠',
  danger: '❗',
  critical: '⛔',
}

/** レベルの重さ（大きいほど重い）。未知の値は最も軽い扱いにする（安全側に倒さない＝誇張しない）。 */
export function hazardLevelWeight(level: HazardLevel): number {
  const index = HAZARD_LEVELS.indexOf(level)
  return index < 0 ? 0 : index
}

/**
 * 避難行動の種別（`docs/260824_flood.md` §6.2 の判定が返す 3 択）。
 * ⚠ 「避難しなくてよい」とは言わない。`stay` は「その場に留まる」であって「安全」ではない。
 */
export type EvacuationAction = 'takeaway' | 'vertical' | 'stay'

/** 避難行動の日本語ラベル（断定しない文言で統一・同 §7.5-5）。 */
export const EVACUATION_LABELS_JA: Readonly<Record<EvacuationAction, string>> = {
  takeaway: '立退き避難が基本',
  vertical: '垂直避難も選択肢',
  stay: 'その場に留まる',
}

/**
 * 地点の答えが**どこから来たか**（`docs/260824_flood.md` §6.3・良いものから順）。
 * `shared/hazard.hazardSourceSchema` と 1 対 1（不変条件はテストが守る）。
 */
export type HazardSource = 'suibou-navi' | 'tile' | 'mesh' | 'jma'

export const HAZARD_SOURCES: readonly HazardSource[] = ['suibou-navi', 'tile', 'mesh', 'jma']

/**
 * 出所のラベル。「どこから来た値か」を隠さないのは、**確からしさが情報源で違う**ため。
 * 公式タイル由来を「地図と同じ」と呼ぶのは、利用者にとってはそれが唯一意味のある説明だから。
 */
export const HAZARD_SOURCE_LABELS_JA: Readonly<Record<HazardSource, string>> = {
  'suibou-navi': '浸水ナビの実測',
  tile: '地図と同じ',
  mesh: '250m メッシュ',
  jma: '気象庁の発表',
}

/**
 * 答えの確からしさ（同 §5.9）。**`partial` を `exact` に丸めない**ためにある型。
 * `shared/hazard.hazardCertaintySchema` と 1 対 1。
 */
export type HazardCertainty = 'exact' | 'partial' | 'unknown'

export const HAZARD_CERTAINTIES: readonly HazardCertainty[] = ['exact', 'partial', 'unknown']

/**
 * 確からしさのラベル（UI のバッジ）。
 *
 * ⚠ `unknown` は以前「オフライン（メッシュのみ）」だった。**理由を名乗ってはいけない**
 * ——サーバが公式タイルに届かなかったときも `unknown` になり、そのとき利用者は繋がっている
 * （`docs/260916_ops_guard.md` §7）。**何で判断したか**だけを言う。
 */
export const HAZARD_CERTAINTY_LABELS_JA: Readonly<Record<HazardCertainty, string>> = {
  exact: 'この地点で確定',
  partial: '250m メッシュの範囲',
  unknown: 'メッシュのみ（照合できず）',
}

/**
 * **警戒レベル相当**（内閣府ガイドライン・`docs/260824_flood.md` §3.3(d)）。
 *
 * ⚠ **市町村が出す「警戒レベル◯」そのものではない。** レベル 4「避難指示」を出すのは市町村で、
 * こちらはそれを知り得ない。気象庁が出す「**レベル◯相当情報**」までしか言えないので、
 * 型の名前も文言も「相当」で統一する（同 §7.4・§7.5）。`0` は該当なし。
 */
export const ALERT_LEVELS = [0, 1, 2, 3, 4, 5] as const
export type AlertLevel = (typeof ALERT_LEVELS)[number]

/** 警戒レベル相当のラベル。**必ず「相当」を付ける**（「避難指示が出ています」とは書かない）。 */
export const ALERT_LEVEL_LABELS_JA: Readonly<Record<AlertLevel, string>> = {
  0: '発表なし',
  1: '警戒レベル1相当',
  2: '警戒レベル2相当',
  3: '警戒レベル3相当',
  4: '警戒レベル4相当',
  5: '警戒レベル5相当',
}

/**
 * 警戒レベル相当 → 地図やカードで使う危険度（`HazardLevel`）。
 * 平時の「もし起きたら」と発災時の「今」を**同じ色の語彙**で見せるための橋渡し。
 */
export const ALERT_LEVEL_TO_HAZARD: Readonly<Record<AlertLevel, HazardLevel>> = {
  0: 'none',
  1: 'caution',
  2: 'caution',
  3: 'warning',
  4: 'danger',
  5: 'critical',
}

/**
 * ハザードレイヤの既定不透明度。
 * 背景地図の地名が読めなくなると避難に使えないため、UI では 0.3–0.9 で変えられるようにする
 * （docs/260824_flood.md §7.6）。
 */
export const HAZARD_OPACITY_DEFAULT = 0.6
export const HAZARD_OPACITY_MIN = 0.3
export const HAZARD_OPACITY_MAX = 0.9

/**
 * 「参考：地形」グループにかける不透明度の倍率。
 * 地形は**ハザードではない**（浸水想定ではない）ので、同じ濃さで塗るとハザードと見分けがつかない。
 * 一段薄くして「背景の参考情報」として読ませる（docs/260824_flood.md §3.7・§7.1）。
 */
export const HAZARD_TERRAIN_OPACITY_SCALE = 0.7

/** 不透明度を有効範囲（0.3–0.9）に丸める。URL 直打ちの異常値もここで吸収する。 */
export function clampHazardOpacity(value: number): number {
  if (!Number.isFinite(value)) return HAZARD_OPACITY_DEFAULT
  return Math.min(HAZARD_OPACITY_MAX, Math.max(HAZARD_OPACITY_MIN, value))
}
