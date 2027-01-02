/**
 * バスが 1 路線だけの場所の**応答の形**（共通 API `GET /api/transit/*`・2026-12-31・`docs/transit_data.md` §10）。
 *
 * 全国を 250m のマスに分け、マスのまん中から歩いて行ける公共交通で、住む人を 5 つに分けた結果を、全国・まち・路線・場所で返す。
 * 値・割合・言い方はすべてドメイン（`src/domain/transit/`）が決め、画面と AI は同じものを読む。
 *
 * - **まち**は市区町村（政令指定都市は区ごと・コード 5 桁）。この作品の「町丁目」（`shared/town.ts`）とは別のもの
 * - 数えるのは、その場所に**住んでいる人**。バスに乗っている人ではない。「1 路線だけ」は、廃止の予定を表さない
 * - 停留所の名前と位置は返さない（公共交通オープンデータ基本ライセンス）。場所を聞かれたら、そのマスに来る路線で答える
 * - 人は整数（足し終えてから 1 回だけ四捨五入）。割合は 0〜1 の数と、書いた形（「28%」）の両方
 */

import { z } from 'zod'
import { MUNICIPALITY_CODE_PATTERN, TRANSIT_LINE_ID_PATTERN } from './transit-codes'

// --- 決まり ------------------------------------------------------------------------------

/** 将来推計人口（R6）の年。2025 年も 2050 年も同じ推計なので、増え方をそのまま比べられる。 */
export const TRANSIT_YEARS = [2025, 2030, 2035, 2040, 2045, 2050] as const
/** いまの値に使う年と、先の姿として言う年。 */
export const TRANSIT_BASE_YEAR = 2025
export const TRANSIT_FUTURE_YEAR = 2050

/** 歩いて行ける距離（直線・m）。国の手順書「交通空白地の抽出と人口分析」（2025 年 4 月）と同じ値。 */
export const STATION_WALK_M = 1000
export const STOP_WALK_M = 500

/** 歩いて行ける公共交通の分け方。上から順に見て、はじめに当てはまったもの。 */
export const transitClassIdSchema = z.enum(['rail', 'many', 'booked', 'one', 'none'])
export type TransitClassId = z.infer<typeof transitClassIdSchema>

export type TransitClass = {
  readonly id: TransitClassId
  /** 名前（内訳の帯）。 */
  readonly labelJa: string
  /** 地図の上の、狭い凡例に書く短い名前。 */
  readonly shortJa: string
  /** 決まり（1 文）。 */
  readonly descriptionJa: string
  /** 地図と帯の色。 */
  readonly color: string
}

/**
 * 5 つの分け方（名前・決まり・色の単一の真実）。並びは判定の順。
 *
 * 色は、青の仲間が「選べる足がある」（駅の近く・2 路線以上）、オレンジの仲間が「1 路線だけか、予約制」、灰色が「見つからない」。どの組も、
 * 地図に重ねた色の差が、1 型・2 型・3 型の色覚でも 10 以上（OKLab・×100）。駅の近くを薄い灰色にしていたときは、見た人が 2 人とも
 * 「見つからない」の灰色と見分けられなかった（2026-12-31）。
 */
export const TRANSIT_CLASSES: readonly TransitClass[] = [
  {
    id: 'rail',
    labelJa: '駅の近く',
    shortJa: '駅の近く',
    descriptionJa: 'いま列車の来る駅まで 1km 以内。',
    color: '#b9d3f4',
  },
  {
    id: 'many',
    labelJa: 'バスが 2 路線以上',
    shortJa: '2 路線以上',
    descriptionJa: '駅は 1km より遠く、500m 以内に来る定時のバスが 2 路線以上。',
    color: '#257de0',
  },
  {
    id: 'booked',
    labelJa: '予約制の乗り物か定期船がある',
    shortJa: '予約制か定期船',
    descriptionJa:
      '駅は 1km より遠く、定時のバスは 1 路線か 0 で、1km 以内に予約制の交通の乗り場か船の港がある（公開データで分かるもの）。',
    color: '#f9b893',
  },
  {
    id: 'one',
    labelJa: 'バスが 1 路線だけ',
    shortJa: '1 路線だけ',
    descriptionJa: '駅は 1km より遠く、500m 以内に来る定時のバスが 1 路線だけ。',
    color: '#f47230',
  },
  {
    id: 'none',
    labelJa: '歩いて行けるバス停が見つからない',
    shortJa: '見つからない',
    descriptionJa:
      '駅は 1km より遠く、500m 以内にバス停が見つからない（公開データに載っていないバスがあるかもしれない）。',
    color: '#78716c',
  },
]

/** 路線の根拠：時刻表・国のデータの路線で、いまも走っていると確かめたもの・2022 年度の国のデータのまま。 */
export const transitBasisIdSchema = z.enum(['timetable', 'checked', 'national'])
export type TransitBasisId = z.infer<typeof transitBasisIdSchema>

// --- 部品 --------------------------------------------------------------------------------

/** 人の数と、全体に占める割合。 */
export const transitPeopleSchema = z.object({
  people: z.number().int().min(0),
  /** 「3,073 人」。 */
  peopleJa: z.string(),
  /** 0〜1（四捨五入する前の人の数で割ったもの・小数 4 桁）。分母が 0 なら 0。 */
  share: z.number().min(0).max(1),
  /** 「28%」「1% 未満」。 */
  shareJa: z.string(),
})
export type TransitPeople = z.infer<typeof transitPeopleSchema>

/** 分け方 1 つの人（割合の分母は、まち（全国）の人口）。 */
export const transitClassPeopleSchema = transitPeopleSchema.extend({
  id: transitClassIdSchema,
  labelJa: z.string(),
  shortJa: z.string(),
  descriptionJa: z.string(),
  color: z.string(),
})
export type TransitClassPeople = z.infer<typeof transitClassPeopleSchema>

/** 年ごとの人（1 路線だけの場所・将来推計。いまの路線が 1 本も変わらなかったら、の姿）。 */
export const transitYearSchema = z.object({
  year: z.number().int(),
  people: z.number().int().min(0),
  over75: z.number().int().min(0),
})
export type TransitYear = z.infer<typeof transitYearSchema>

/** 路線の根拠ごとの人（1 路線だけの場所・割合の分母は、1 路線だけの場所の人）。 */
export const transitBasisPeopleSchema = transitPeopleSchema.extend({
  id: transitBasisIdSchema,
  labelJa: z.string(),
})
export type TransitBasisPeople = z.infer<typeof transitBasisPeopleSchema>

/** 本数（片道）。時刻表のオープンデータが見つからない路線は、どれも null。 */
export const transitTripsSchema = z.object({
  /** 平日 1 日の平均（曜日で違う路線は小数になる）。 */
  weekday: z.number().min(0).nullable(),
  saturday: z.number().min(0).nullable(),
  sunday: z.number().min(0).nullable(),
  /** 平日の短い書き方（表の欄）：「9 本」「週 2 日・8 本」「分からない」。 */
  weekdayJa: z.string(),
  /** 「平日は片道 9 本・土曜は 9 本・日曜は 8 本」「平日は片道 5 本・土日は来ない」。分からなければ、その断り。 */
  textJa: z.string(),
})
export type TransitTrips = z.infer<typeof transitTripsSchema>

/** 路線 1 つを指す部品（まち・場所の一覧の 1 行）。 */
export const transitLineRefSchema = z.object({
  id: z.string().regex(TRANSIT_LINE_ID_PATTERN),
  operatorJa: z.string(),
  nameJa: z.string(),
  basis: transitBasisIdSchema,
  /** 根拠を書いた文（「時刻表（2026 年 12 月 27 日に取得）」）。 */
  basisJa: z.string(),
  /** 1 路線とは言い切れないもの（いくつもの系統をまとめた名前・列車の代わりのバス）の断り。無ければ null。 */
  noteJa: z.string().nullable(),
  trips: transitTripsSchema,
})
export type TransitLineRef = z.infer<typeof transitLineRefSchema>

/** 分け方ごとのマス（10 桁のメッシュコード＝標準地域メッシュの 5 次・250m）。地図の色分け。 */
export const transitCellsSchema = z.record(transitClassIdSchema, z.array(z.string()))
export type TransitCells = z.infer<typeof transitCellsSchema>

/** 範囲（西・南・東・北の経度緯度）。 */
export const transitBoundsSchema = z.tuple([z.number(), z.number(), z.number(), z.number()])
export type TransitBounds = z.infer<typeof transitBoundsSchema>

export const transitSourceRefSchema = z.object({ source: z.string(), license: z.string() })
export type TransitSourceRef = z.infer<typeof transitSourceRefSchema>

/** どの応答にも付く部品。 */
const transitCommon = {
  /** 時刻表を取った日（YYYY-MM-DD）。 */
  timetablesTakenOn: z.iso.date(),
  /** そのまま出せる短い文（1 文ずつ・数字入り）。画面も AI もこれを使う。 */
  summaryJa: z.array(z.string()),
  /** 読むときの注意（数え方・限界）。 */
  notesJa: z.array(z.string()),
  /** 公共交通オープンデータセンターのデータを使うときに、見る人へ知らせること（提供元・取った日・正確さ・問い合わせ先）。 */
  noticesJa: z.array(z.string()),
  sources: z.array(transitSourceRefSchema),
} as const

/** 1 路線だけの場所に住む人（まちと全国で同じ形・割合の分母は人口）。 */
export const transitOneLineSchema = transitPeopleSchema.extend({
  /** 75 歳以上（割合の分母は、1 路線だけの場所の人）。 */
  over75: transitPeopleSchema,
  /** 洪水（想定最大規模）の浸水想定区域に住む人（同じ分母）。 */
  flood: transitPeopleSchema,
  byYear: z.array(transitYearSchema),
  /** 路線の根拠ごとの人（人のいるものだけ）。 */
  basis: z.array(transitBasisPeopleSchema),
  /** 本数（時刻表のある路線の所だけ）。時刻表のある所が無ければ null。 */
  trips: z
    .object({
      /** 時刻表のある所の人（同じ分母）。下の割合の分母でもある。 */
      timed: transitPeopleSchema,
      /** まん中の人の、平日の片道の本数。 */
      weekdayMedian: z.number().min(0),
      noSaturday: transitPeopleSchema,
      noSunday: transitPeopleSchema,
      textJa: z.string(),
      /** 札の 1 行：「その 1 路線は、平日に片道 7 本ほど。日曜に 1 本も来ない所に住む人が 31%（時刻表のある所）。」 */
      shortJa: z.string(),
    })
    .nullable(),
})
export type TransitOneLine = z.infer<typeof transitOneLineSchema>

// --- 全国（GET /api/transit） ------------------------------------------------------------

/** 昔との比べの 1 項目（割合・%）。 */
export const transitChangeSchema = z.object({
  beforePercent: z.number(),
  afterPercent: z.number(),
  textJa: z.string(),
})
export type TransitChange = z.infer<typeof transitChangeSchema>

/** 全国の値。人の数の書いた形（`peopleJa`）は「約 1,100 万人」のような有効数字 2 桁（路線の分け方で動くので、これより細かくは言わない）。 */
export const transitNationSchema = z.object({
  ...transitCommon,
  population: z.number().int(),
  populationJa: z.string(),
  classes: z.array(transitClassPeopleSchema),
  /** 駅か、定時のバス停まで歩ける人（交通カバー率）。 */
  coverage: transitPeopleSchema,
  oneLine: transitOneLineSchema.extend({
    /** 時刻表のある所のうち、平日が片道 5 本以下の所に住む人の割合（0〜1）。 */
    upTo5TripsShare: z.number().min(0).max(1),
  }),
  counts: z.object({
    municipalities: z.number().int(),
    municipalitiesWithOneLine: z.number().int(),
    lines: z.number().int(),
    /** 時刻表のある路線と、その事業者。 */
    timetabledLines: z.number().int(),
    timetabledOperators: z.number().int(),
    /** 使った時刻表（予約制の交通の乗り場だけのものもふくむ・`/api/transit/sources` の数）。 */
    timetables: z.number().int(),
  }),
  /** 昔との比べ（同じまち・同じ場所どうし）。 */
  changes: z.object({
    /** 2010 年 → いま：1 路線だけの場所で、日曜（土曜・土日とも）に 1 本も来ない所に住む人の割合。 */
    since2010: z.object({
      municipalities: z.number().int(),
      noSunday: transitChangeSchema,
      noSaturday: transitChangeSchema,
      noWeekend: transitChangeSchema,
    }),
    /** 4 年前（2023 年 1〜2 月）→ いま：本数が減った所の人のうち、定時のバスが 1 本も来なくなった人の割合。 */
    since2023: z.object({
      municipalities: z.number().int(),
      lostOfDecreasedPercent: z.object({
        upTo5: z.number(),
        upTo20: z.number(),
        over20: z.number(),
      }),
      textJa: z.string(),
    }),
  }),
})
export type TransitNation = z.infer<typeof transitNationSchema>

// --- まちを探す（GET /api/transit/municipalities?q=） ----------------------------------------

export const transitMunicipalityHitSchema = z.object({
  code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
  /** 「横浜市港北区」。 */
  nameJa: z.string(),
  /** 「神奈川県横浜市港北区」。 */
  labelJa: z.string(),
  population: z.number().int(),
  oneLine: transitPeopleSchema,
})
export type TransitMunicipalityHit = z.infer<typeof transitMunicipalityHitSchema>

export const transitMunicipalitySearchSchema = z.object({
  query: z.string(),
  /** 当たったまちの数（`municipalities` は多いとき途中まで）。 */
  total: z.number().int().min(0),
  municipalities: z.array(transitMunicipalityHitSchema),
})
export type TransitMunicipalitySearch = z.infer<typeof transitMunicipalitySearchSchema>

// --- まち（GET /api/transit/municipalities/[code]） ------------------------------------------

/** 地区（国勢調査の町名）に来る路線 1 つ。 */
export const transitDistrictLineSchema = z.object({
  id: z.string().regex(TRANSIT_LINE_ID_PATTERN),
  operatorJa: z.string(),
  nameJa: z.string(),
  /** この地区で、この路線だけが来る場所に住む人。 */
  people: z.number().int().min(0),
  trips: transitTripsSchema,
})
export type TransitDistrictLine = z.infer<typeof transitDistrictLineSchema>

/** 1 路線だけの地区 1 つ（1 つの地区は 1 行。場所によって違う路線が来るときは、路線を並べる）。 */
export const transitDistrictSchema = z.object({
  nameJa: z.string(),
  people: z.number().int().min(0),
  over75: transitPeopleSchema,
  people2050: z.number().int().min(0),
  /** 洪水（想定最大規模）の浸水想定区域に住む人。 */
  flood: z.number().int().min(0),
  /** 人の住むマスの面積の和（km²・地区の全部の広さではない）。 */
  areaKm2: z.number(),
  lines: z.array(transitDistrictLineSchema),
  /**
   * 平日の片道の本数の短い書き方（「9 本」「分からない」）。場所によって違う路線が来るときは、`lines` と同じ順に並べる（「9 本／5 本」）。
   * どの路線も同じ本数なら 1 つだけ。
   */
  weekdayTripsJa: z.string(),
  /** 人がいちばん多いマスのまん中（地図に地区の名前を置く所）。 */
  lon: z.number(),
  lat: z.number(),
})
export type TransitDistrict = z.infer<typeof transitDistrictSchema>

/** 国の「交通空白」等リストアップ一覧表の、この市区町村の行（政令指定都市の区では、市の行）。 */
export const transitOfficialSchema = z.object({
  /** 一覧の行の名前（区なら「横浜市」）。 */
  nameJa: z.string(),
  /** 集計の日（YYYY-MM-DD）。 */
  listedOn: z.iso.date(),
  gapAreas: z.number().int(),
  gapPeopleThousand: z.number().int(),
  watchAreas: z.number().int(),
  watchPeopleThousand: z.number().int(),
  /** どちらかの地区が 1 つ以上ある。false（どちらも 0）のまちでは、画面に出さない（数え方の考えが違うだけで、漏れではない）。 */
  listed: z.boolean(),
  textJa: z.string(),
})
export type TransitOfficial = z.infer<typeof transitOfficialSchema>

export const transitMunicipalitySchema = z.object({
  ...transitCommon,
  code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
  nameJa: z.string(),
  labelJa: z.string(),
  prefectureJa: z.string(),
  population: z.number().int(),
  populationJa: z.string(),
  classes: z.array(transitClassPeopleSchema),
  coverage: transitPeopleSchema,
  oneLine: transitOneLineSchema,
  /**
   * 1 路線だけの場所が見つからないまちのわけ：`served` 9 割以上の人が駅か 2 路線以上のバスまで歩ける・`other` バス停の見つからない
   * 場所や予約制の場所が多い。1 人でもいれば null。
   */
  zeroReason: z.enum(['served', 'other']).nullable(),
  /** バス停のデータがほとんど無いまちの断り。無ければ null。 */
  fewStopsJa: z.string().nullable(),
  /** 歩いて行ける停留所に平日に来る路線（1 路線だけの場所の人が多い順）。 */
  lines: z.array(transitLineRefSchema.extend({ oneLinePeople: z.number().int().min(0) })),
  timetabledLineCount: z.number().int().min(0),
  /** 1 路線だけの地区（人の多い順）。 */
  districts: z.array(transitDistrictSchema),
  official: transitOfficialSchema.nullable(),
  cells: transitCellsSchema,
  bounds: transitBoundsSchema,
})
export type TransitMunicipality = z.infer<typeof transitMunicipalitySchema>

// --- まちの地区の一覧を、条件で絞る（GET /api/transit/municipalities/[code]/districts） ---------------

/**
 * 並べ方：人の多い順と少ない順・75 歳以上の割合の高い順と人数の多い順・平日の本数の少ない順と多い順・2050 年の人の多い順・2050 年までに
 * 減る人の多い順・洪水の想定区域の人の多い順。
 */
export const districtOrderSchema = z.enum([
  'people',
  'fewPeople',
  'over75',
  'over75People',
  'trips',
  'mostTrips',
  'future',
  'decline',
  'flood',
])
export type DistrictOrder = z.infer<typeof districtOrderSchema>

/**
 * 地区を絞る条件（2027-01-01・PR-4）。画面の下書き・CSV・AI の道具が、同じ条件を使う——AI は聞かれたことをこの条件に直すだけで、
 * 絞り込みも、合計も、文も、サーバが作る。本数・日曜・路線は、地区の中の「その路線が来る所」ごとに見る。
 */
export const districtConditionsSchema = z.object({
  /** 地区の名前（一部でもよい。頭に `^` を付けると、その言葉で始まる地区だけ。いくつか並べると、どれかに当たる地区）。 */
  districts: z.array(z.string()).optional(),
  /** 来る路線の名前（一部でもよい）。 */
  line: z.string().optional(),
  /** 住んでいる人が、この数以上。 */
  minPeople: z.number().optional(),
  /** 住んでいる人が、この数以下。 */
  maxPeople: z.number().optional(),
  /** 平日の片道の本数が、この数以下。 */
  maxTrips: z.number().optional(),
  /** 平日の片道の本数が、この数以上。 */
  minTrips: z.number().optional(),
  /** 75 歳以上の割合が、この % 以上。 */
  minOver75: z.number().optional(),
  /** 2050 年の推計の人が、この数以下。 */
  maxFuture: z.number().optional(),
  /** 日曜に 1 本も来ない（none）・日曜も来る（some）。 */
  sunday: z.enum(['none', 'some']).optional(),
  /** 洪水の浸水想定区域に住む人がいる。 */
  flood: z.boolean().optional(),
})
export type DistrictConditions = z.infer<typeof districtConditionsSchema>

/** 条件と並べ方と、返す地区の数の上限。 */
export const districtQuerySchema = districtConditionsSchema.extend({
  order: districtOrderSchema.optional(),
  limit: z.number().int().optional(),
})
export type DistrictQuery = z.infer<typeof districtQuerySchema>

export const transitDistrictListSchema = z.object({
  ...transitCommon,
  code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
  nameJa: z.string(),
  labelJa: z.string(),
  /** 絞った条件（「平日の本数が片道 5 本以下・75 歳以上が 50% 以上」）。絞っていなければ null。 */
  conditionsJa: z.string().nullable(),
  order: districtOrderSchema,
  orderJa: z.string(),
  /** 条件に合う地区の数（`districts` は上限があれば途中まで）。 */
  total: z.number().int().min(0),
  /** 条件に合う所に住む人（割合の分母は、まちの 1 路線だけの場所の人）。 */
  matched: transitPeopleSchema,
  /** `limit` で途中までにしたとき、返した地区に住む人（同じ分母）。全部を返したときは null。 */
  shown: transitPeopleSchema.nullable(),
  /** 本数か日曜で絞ったとき、時刻表が見つからず、比べられずに外した地区の数。 */
  unknownTrips: z.number().int().min(0),
  /** `summaryJa` の中の、短く言い直すときも落とせない断り（何を数えたか・洪水のほかの災害のこと）。無ければ空。 */
  caveatsJa: z.array(z.string()),
  /** 下書きとして出すときの文（`summaryJa` は、地区を聞かれたときの文）。 */
  draftJa: z.array(z.string()),
  /** 2050 年を聞かれたときの文（条件に合う地区を合わせた推計。地区ごとの推計は 2050 年だけ）。 */
  futureJa: z.array(z.string()),
  /** この一覧のほかに、気をつけて見る場所（バス停の見つからない所など）に住む人。無ければ null。 */
  notListedJa: z.string().nullable(),
  districts: z.array(
    transitDistrictSchema.extend({
      /**
       * 場所によって違う路線が来る地区で、条件（路線・本数・日曜）に合う路線の来る所の人だけを数えたときの、その地区の全部の人（2050 年や
       * 洪水の数も、合う所だけのもの）。地区の全部を数えていれば null。
       */
      wholePeople: z.number().int().min(0).nullable(),
      /** 候補に挙げたわけ（「バスは「窪津線」だけ・平日は片道 5 本・75 歳以上 22%」）。 */
      reasonJa: z.string(),
    }),
  ),
})
export type TransitDistrictList = z.infer<typeof transitDistrictListSchema>
export type ListedDistrict = TransitDistrictList['districts'][number]

// --- 路線（GET /api/transit/lines/[id]） --------------------------------------------------

export const transitLineSchema = transitLineRefSchema.extend({
  ...transitCommon,
  /** 停留所の数（行きと帰りの乗り場を別に数えるものもある）。 */
  stops: z.number().int(),
  /** 平日のうち走る日の数（時刻表が無ければ null）。 */
  weekdaysRunning: z.number().int().min(0).max(5).nullable(),
  /** 「6:15〜20:54」（どこかの停留所をいちばん早く・遅く出る時刻）。時刻表が無ければ null。 */
  hoursJa: z.string().nullable(),
  /** 停留所から 500m 以内に住む人。 */
  along: z.object({ people: z.number().int(), peopleJa: z.string() }),
  /** 駅が遠く、この路線だけが来る場所に住む人（割合の分母は、沿線の人）。 */
  onlyThis: transitPeopleSchema.extend({
    over75: transitPeopleSchema,
    flood: transitPeopleSchema,
    byYear: z.array(transitYearSchema),
  }),
  municipalities: z.array(
    z.object({
      code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
      nameJa: z.string(),
      labelJa: z.string(),
      /** このまちの、この路線だけが来る場所に住む人。 */
      onlyThisPeople: z.number().int().min(0),
    }),
  ),
  /** この路線だけが来る地区（人の多い順）。 */
  districts: z.array(
    transitDistrictSchema
      .omit({ lines: true })
      .extend({ municipalityCode: z.string().regex(MUNICIPALITY_CODE_PATTERN) }),
  ),
  /** 沿線の、人の住むマス（`one` は、この路線だけの所）。 */
  cells: transitCellsSchema,
  /** 沿線の、人の住んでいないマス（地図で路線のつながりを見せる）。 */
  emptyCells: z.array(z.string()),
  bounds: transitBoundsSchema.nullable(),
})
export type TransitLine = z.infer<typeof transitLineSchema>

// --- 場所（GET /api/transit/point?lon=&lat=） ----------------------------------------------

export const transitPointSchema = z.object({
  ...transitCommon,
  lon: z.number(),
  lat: z.number(),
  /** この場所のマス（10 桁のメッシュコード・250m 四方）。 */
  mesh: z.string(),
  class: z.object({
    id: transitClassIdSchema,
    labelJa: z.string(),
    shortJa: z.string(),
    descriptionJa: z.string(),
    color: z.string(),
  }),
  /** 平日に来る路線の数。`countJa` は「3 路線」「2 路線以上」「見つからない」。 */
  lineCount: z.number().int().min(0),
  lineCountJa: z.string(),
  /** 来る路線（平日の本数の多い順・本数の分からない路線は最後）。 */
  lines: z.array(transitLineRefSchema),
  /** 1km 以内に、予約制の交通の乗り場か船の港がある（公開データで分かるもの）。 */
  bookedNearby: z.boolean(),
  /** いま列車の来る、近い駅（3 つまで・この場所からの直線距離）。 */
  stations: z.array(
    z.object({
      grp: z.string(),
      stationName: z.string(),
      prefecture: z.string(),
      distM: z.number(),
      distanceJa: z.string(),
    }),
  ),
  /** この場所のまちと地区。人の住んでいないマスでは、近く（10km ほどまで）でいちばん近い、人の住むマスのもの。無ければ null。 */
  place: z
    .object({
      code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
      nameJa: z.string(),
      labelJa: z.string(),
      districtJa: z.string(),
      /** この場所のマスに人が住んでいる（false なら、近くのまちの名前）。 */
      here: z.boolean(),
    })
    .nullable(),
})
export type TransitPoint = z.infer<typeof transitPointSchema>

// --- 使った時刻表（GET /api/transit/sources） -------------------------------------------------

export const transitTimetableSchema = z.object({
  operatorJa: z.string(),
  nameJa: z.string(),
  /** 置き場（「公共交通オープンデータセンター」「GTFS データリポジトリ」「市町村や会社のサイト」）。 */
  catalogJa: z.string(),
  license: z.string(),
  licenseUrl: z.string(),
  /** 事業者のページか、データの置き場のページ。 */
  pageUrl: z.string(),
  /** 取った日時（日本時間・「2026/12/27 14:06」）。 */
  takenAtJa: z.string(),
  validTo: z.iso.date().nullable(),
  /** 予約制の交通の乗り場だけを使ったもの。 */
  bookedOnly: z.boolean(),
})
export type TransitTimetable = z.infer<typeof transitTimetableSchema>

export const transitTimetablesSchema = z.object({
  timetablesTakenOn: z.iso.date(),
  total: z.number().int(),
  /** 許諾ごとの数（多い順）。 */
  licenses: z.array(z.object({ license: z.string(), url: z.string(), count: z.number().int() })),
  /** 公共交通オープンデータセンターのデータを使うときの断り。 */
  noticesJa: z.array(z.string()),
  timetables: z.array(transitTimetableSchema),
})
export type TransitTimetables = z.infer<typeof transitTimetablesSchema>
