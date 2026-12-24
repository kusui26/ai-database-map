/**
 * エリアの要約 → LLM 向けの要約（純関数・2026-10-11 B5d・`docs/261001_fix_user_feedback_ui.md` §6.12.9）。
 *
 * 値・増減・年・作り方・推計の当たり具合・内訳・駅の周りの分布・色の意味は、**サーバが書いた文のまま**渡す——
 * LLM に足し算や増減率を作らせない（駅の値は足せない・§6.12.2）。答え方は返却の `answerGuide` に載せる
 * （システムプロンプトに書くと別の問が崩れる・B4 の決めたこと 6）。
 */

import {
  type AreaBreakdown,
  type AreaBreakdownRow,
  type AreaStationStat,
  type AreaSummary,
  type AreaSummaryResponse,
  type AreaTotal,
  type StationLegend,
} from '@/shared/area-summary'
import { radiusLabel } from '@/shared/constants'
import { valueJa } from '@/domain/area-summary/wording'
import { provisionalValueGuideJa, type ProvisionalValue } from '@/ai/provisional-guide'
import { isAboutOneStation } from '@/domain/metrics/provisional'

/** 答え方（B4 と同じく返却に載せる・§6.12.9 の 6 つ）。 */
export const AREA_SUMMARY_ANSWER_GUIDE_JA =
  '答え方：①エリア全体の問いには区域の値（areas[].totals）で答え、「どのあたり」の問いには内訳（breakdown）の名前と値で答える。' +
  '駅の周りの値（aroundStations）は「駅の周りでは」と言い分け、エリア全体の値として言わない。' +
  '②値には必ず年を添える（人口の実績はどのエリアも 2025 年まで、年齢の実績は 2020 年まで）。比べるときは comparison のそろえた年で比べる。' +
  '③将来推計人口は確定した未来ではない。accuracy（2025 年の実績と推計の差）があれば一言添えてよい。' +
  '④駅の値を足したり、自分で計算したりしない（増減率・差・合計・割合を作らない。返却の文のまま使う。割合は comparison の「占める割合」の行にあるときだけ言う）。' +
  '⑤データに無いことは書かない：増えた・減った理由（再開発・マンション・転入など）、名前から思い浮かべた地域の様子（臨海部・都心・繁華街・住宅街など）、' +
  '評価や位置づけ（「中心地」「中心的な地域」「人気」「活気がある」「住みやすい」など。割合が大きくても「中心」とまとめない）。' +
  '言えるのは値・割合・増減までで、どう読むかは利用者が決める。' +
  '⑥coloring.colored が true のときだけ、地図の色の意味を coloring.meaning のとおり一言添える。色分けしていないのに「色分けした」と書かない。' +
  '出せない値（unavailable）があれば、その理由を一言。箇条書きにせず 3〜4 文の短い段落で。'

/**
 * 地点の円を含む要約の答え方の先頭に置く 1 文（2026-12-09・`docs/261208_PLAN_point_area.md` §7.1）。例は、その要約の地点の名前
 * （「選んだ地点から 2km」）で作る——半径の入る例を見せる（住所の断りで、半径の無い例は言葉を足された・`address-question.ts`）。
 * 答え方の先頭に置くのは、断り方と同じ理由（`result-note.ts`）。地点の無い要約の答え方は前のまま。
 *
 * 比べるときの年のそろえ方は足さない（計画 §18.3。人口の実績の年がエリアで違っていた間は、区だけ 2025 年の値で言う回があったが、
 * 1 文を足しても変わらなかった。2026-12-23 からは地点・沿線の人口も 2025 年まであるので、年はそろう）。
 */
export function pointAnswerLeadJa(pointLabelsJa: readonly string[]): string {
  const names = pointLabelsJa.map((labelJa) => `「${labelJa}」`).join('・')
  return `選んだ地点の円の値は、${names}のように、地点から何 m の円かを言う。`
}

/** 地点の円の作り方の言い方を変える 2 つ：円でないエリアと並ぶか（`mixed`）、2025 年の人口の断りの添え方も渡すか（`besideMade`）。 */
export type PointMethodSetting = { readonly mixed: boolean; readonly besideMade: boolean }

/**
 * 地点の円の値の作り方（年齢・将来の人口・事業所など）。2025 年の人口か増減率を書く答えには、その作り方の断り（下の `provisionalLeadJa`）
 * だけを添えさせる——「250m の区画で按分」は 2025 年の作り方としては足りず、2 つ続けると読みにくい（2026-12-24・261222 PR-3）。
 * 断りの添え方を渡さない回（`futureOnly`）には、その条件も要らない。
 * 円でないエリアと並べるときは、どこの値かを括弧の中でも言う（公表値の区に「按分」と付けさせない）。
 */
export function pointMethodJa(
  pointLabelsJa: readonly string[],
  { mixed, besideMade }: PointMethodSetting,
): string {
  const whenJa = besideMade ? '2025年の人口も増減率も書かない答えでは、' : ''
  const ofJa = mixed ? `${placesJa(pointLabelsJa)}は ` : ''
  return (
    `${whenJa}円の値を言う最初の文の「。」の前に「（${ofJa}250m の区画で按分）」と添える` +
    '（事業所・従業者は 500m の区画）。'
  )
}

/** 割り振って作った 2025 年の人口が、同じ断りになるエリア（名前と数）。 */
type MadeGroup = ProvisionalValue & {
  readonly labelsJa: readonly string[]
  readonly valuesJa: readonly string[]
}

/** 割り振って作った人口（沿線・駅から N m・地点の 2025 年）を、エリアごとに。公表値の市区町村には断りが無い。 */
function madeAreasOf(areas: readonly AreaSummary[]): readonly MadeGroup[] {
  return areas.flatMap(({ labelJa, totals }) => {
    const population = totals.find((total) => total.id === 'population')
    if (population === undefined || population.noteJa === null) return []
    const { year, valueJa } = population.lead
    return [{ year, noteJa: population.noteJa, labelsJa: [labelJa], valuesJa: [valueJa] }]
  })
}

/**
 * 同じ断りのエリアを 1 つにまとめる（比べる表の注記と同じ決まり・`domain/area-summary/compare.ts`）。参考値の駅の断りは「この駅の周りは」と
 * 1 つの駅のことを言うので、まとめない——ほかの駅まで参考値と読ませず、どの駅かも分かるように。
 */
function madeGroupsOf(areas: readonly AreaSummary[]): readonly MadeGroup[] {
  return madeAreasOf(areas).reduce<readonly MadeGroup[]>((groups, area) => {
    const found = groups.findIndex(({ noteJa }) => noteJa === area.noteJa)
    if (found < 0 || isAboutOneStation(area.noteJa)) return [...groups, area]
    return groups.map((group, index) =>
      index === found
        ? {
            ...group,
            labelsJa: [...group.labelsJa, ...area.labelsJa],
            valuesJa: [...group.valuesJa, ...area.valuesJa],
          }
        : group,
    )
  }, [])
}

/**
 * 断りの中で言う、どこの値か（「東急東横線の沿線」・2 つ以上なら「・」でつなぐ）。沿線の幅「（駅から 1km）」と地点の緯度・経度は外す——
 * 括弧の中に括弧が入ると読みにくい。外して同じ名前になった地点は 1 つにまとめる。**同じ名前の駅・町の見分け（「泉（福島交通）」）は残す**
 * ——外すと、参考値の泉とそうでない泉の区別が付かない。
 */
function placesJa(labelsJa: readonly string[]): string {
  const plain = labelsJa.map((labelJa) => labelJa.replace(/（(?:駅から|北緯) [^）]*）/g, ''))
  return [...new Set(plain)].join('・')
}

/**
 * 割り振って作った 2025 年の人口の添え方。全部のエリアが同じ断りなら名前は付けず、そうでなければ（参考値の駅も）、どこの値かを言う。
 * 沿線の内訳・地点のまわりの駅の値も同じ作り方なので、駅ごとの値にも添えさせる。
 */
function provisionalLeadJa(areas: readonly AreaSummary[]): string {
  return madeGroupsOf(areas)
    .map((group) => {
      const named = group.labelsJa.length < areas.length || isAboutOneStation(group.noteJa)
      const ofJa = named ? `${placesJa(group.labelsJa)}の` : ''
      return provisionalValueGuideJa(group, {
        valueJa: group.valuesJa.join('・'),
        ofJa,
        perStation: true,
      })
    })
    .join('')
}

/** 将来推計人口のあるエリアか（2020 年に人のいなかった円には無い・`domain/area-summary/based-on-2020.ts`）。 */
const hasProjection = ({ totals }: AreaSummary): boolean =>
  totals.some(({ id }) => id === 'populationFuture')

/**
 * 答え方（割り振って作った 2025 年の人口があればその添え方、地点の円があれば名前と作り方の言い方を、先頭に置く）。これからの人口だけを
 * 聞く回（`futureOnly`）は、2025 年の添え方を載せない（`future-question.ts`）——ただし、推計の無いエリアがあれば載せる（答えが実績になる）。
 */
function answerGuideOf({ areas }: AreaSummaryResponse, futureOnly: boolean): string {
  const points = areas.filter(({ kind }) => kind === 'point').map(({ labelJa }) => labelJa)
  const madeLeadJa = futureOnly && areas.every(hasProjection) ? '' : provisionalLeadJa(areas)
  const setting = { mixed: points.length < areas.length, besideMade: madeLeadJa !== '' }
  const [pointLeadJa, methodJa] =
    points.length === 0 ? ['', ''] : [pointAnswerLeadJa(points), pointMethodJa(points, setting)]
  return `${pointLeadJa}${madeLeadJa}${methodJa}${AREA_SUMMARY_ANSWER_GUIDE_JA}`
}

/** 内訳で LLM に渡す行の数（伸びの上位と下位それぞれ）。 */
const BREAKDOWN_EDGE_ROWS = 5

/**
 * 増減の起点の数（人口は 1 つ前の国勢調査・将来推計人口は推計の 2020 年）。見出しの文は率だけなので、無いとモデルが起点の人数を自分で
 * 作った（「2020年の 50,006 人から」——本当の推計の起点は 49,986 人・2026-12-23 の評価）。2 つの 2020 年は少し違う（推計は国勢調査を
 * メッシュに置き直した値から始まる）ので、どちらの数かも言う。
 */
function startForLlm(total: AreaTotal): { start?: string } {
  const isFuture = total.id === 'populationFuture'
  const point = isFuture ? total.points[0] : total.points.at(-2)
  if (point === undefined || (!isFuture && total.id !== 'population')) return {}
  const text = `${point.year}年 ${valueJa(point.value, total.unit)}`
  return { start: isFuture ? `推計の起点 ${text}` : text }
}

/** 区域の値 1 系統（見出しの文に年と増減が入っている・増減の起点・値の下の断り・作り方・推計の山・当たり具合）。 */
function totalForLlm(total: AreaTotal) {
  return {
    label: total.labelJa,
    headline: total.headlineJa,
    ...startForLlm(total),
    ...(total.noteJa === null ? {} : { note: total.noteJa }),
    method: total.methodJa,
    ...(total.peak === null
      ? {}
      : { peak: `推計の山 ${total.peak.year}年（${total.peak.valueJa}）` }),
    ...(total.accuracy === null ? {} : { accuracy: total.accuracy.textJa }),
  }
}

/** 駅の周りの分布 1 指標（中央値・中ほどの半分・上位と下位の駅）。 */
function statForLlm(stat: AreaStationStat): string {
  const head = `${stat.labelJa}（${stat.periodJa}）中央値 ${stat.medianJa}`
  const range = stat.rangeJa === '' ? '' : `・中ほどの半分 ${stat.rangeJa}`
  const top = stat.top.map((each) => `${each.labelJa} ${each.valueJa}`).join('・')
  const bottom = stat.bottom.map((each) => `${each.labelJa} ${each.valueJa}`).join('・')
  const edges = [top === '' ? '' : `上位 ${top}`, bottom === '' ? '' : `下位 ${bottom}`]
  const note = stat.noteJa === null ? '' : `（${stat.noteJa}）`
  return [head + range, ...edges].filter((part) => part !== '').join('｜') + note
}

function rowForLlm(row: AreaBreakdownRow): string {
  return `${row.nameJa} ${row.changeJa}（${row.valueJa}・将来 ${row.futureJa}）`
}

/** 増減のある行を、増減の大きい順に（増減の無い行は上位にも下位にも入れない）。 */
function byChange(rows: readonly AreaBreakdownRow[]): AreaBreakdownRow[] {
  const changed = rows.flatMap((row) => (row.change === null ? [] : [{ row, change: row.change }]))
  return changed.sort((a, b) => b.change - a.change).map((each) => each.row)
}

/** 内訳（伸びの上位と下位を数行ずつ・列の意味つき）。 */
function breakdownForLlm(breakdown: AreaBreakdown) {
  const sorted = byChange(breakdown.rows)
  const top = sorted.slice(0, BREAKDOWN_EDGE_ROWS)
  const bottom = sorted.slice(BREAKDOWN_EDGE_ROWS).slice(-BREAKDOWN_EDGE_ROWS).reverse()
  return {
    by: breakdown.byJa,
    count: breakdown.rows.length,
    columns: `増減＝${breakdown.changeLabelJa}・値＝${breakdown.valueLabelJa}・将来＝${breakdown.futureLabelJa}`,
    order:
      '増減の大きい順の上位（highest）と、小さい順の下位（lowest）。上位でも増えたとは限らない',
    highest: top.map(rowForLlm),
    lowest: bottom.map(rowForLlm),
    ...(breakdown.noteJa === null ? {} : { note: breakdown.noteJa }),
  }
}

function areaForLlm(area: AreaSummary) {
  const { stations } = area
  return {
    area: area.ref,
    name: area.labelJa,
    kind: area.kindJa,
    stations: area.stationCount,
    totals: area.totals.map(totalForLlm),
    ...(area.unavailableJa.length === 0 ? {} : { unavailable: area.unavailableJa }),
    ...(stations.stats.length === 0
      ? {}
      : {
          aroundStations: {
            note: `駅の周り（${radiusLabel(stations.radiusM)}圏）の値の分布。エリア全体の値ではない`,
            stats: stations.stats.map(statForLlm),
          },
        }),
    ...(area.breakdown === null ? {} : { breakdown: breakdownForLlm(area.breakdown) }),
  }
}

/** 色分け（したか・色の意味・駅のある段・しなかった理由）。`note` は指標の決め方（既定の年など）。 */
function coloringForLlm(legend: StationLegend | null, colored: boolean, note: string | null) {
  const noted = note === null ? {} : { note: `色分けの指標：${note}` }
  if (legend === null) return { colored: false, meaning: '色分けしていない（colorBy:none）。' }
  if (!colored) return { colored: false, meaning: `色分けしていない：${legend.reasonJa ?? ''}` }
  const classes = legend.classes
    .filter((cls) => cls.count > 0)
    .map((cls) => `${cls.labelJa}（${cls.count} 駅）`)
    .join('・')
  return {
    colored: true,
    metric: legend.titleJa,
    meaning: legend.meaningJa ?? '',
    classes,
    ...noted,
  }
}

/** 比べる表（そろえた年・項目ごとの値）。 */
function comparisonForLlm(response: AreaSummaryResponse) {
  const { comparison } = response
  if (comparison === null) return {}
  return {
    comparison: {
      areas: comparison.names,
      rows: comparison.rows.map((row) => `${row.labelJa}：${row.cells.join(' / ')}`),
      notes: comparison.notesJa,
    },
  }
}

/** 要約の添え書き：色分けの指標の決め方（`colorNote`）と、質問がこれからの人口だけを聞いているか（`futureOnly`）。 */
type AreaSummaryOptions = { readonly colorNote?: string | null; readonly futureOnly?: boolean }

/** エリアの要約 → LLM 向けの要約。`nameNotes` は名前の読み替え（「横浜市（神奈川県）として扱いました」）。 */
export function areaSummaryForLlm(
  response: AreaSummaryResponse,
  nameNotes: readonly string[],
  { colorNote = null, futureOnly = false }: AreaSummaryOptions = {},
) {
  return {
    areas: response.areas.map(areaForLlm),
    ...comparisonForLlm(response),
    coloring: coloringForLlm(response.legend, response.coloring !== null, colorNote),
    ...(nameNotes.length === 0 ? {} : { nameNotes }),
    notes: response.notesJa,
    notIncluded: response.notIncludedJa,
    sources: response.sources.map((each) => each.source),
    answerGuide: answerGuideOf(response, futureOnly),
  }
}
