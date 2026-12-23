/**
 * src/ai の補助（純関数）：レート制限・カタログダイジェスト・システムプロンプトの約束。
 * どれも DB/LLM 非依存で、ガードとツール記述の土台を担保する。
 */

import { describe, expect, it } from 'vitest'
import { entries } from '@/shared/catalog'
import { buildSystemPrompt, mapContextPrompt } from '@/ai/system-prompt'
import { checkRateLimit, resetRateLimitStore } from '@/ai/rate-limit'
import {
  baseMetricDetail,
  categoryDigests,
  metricsCatalogDigest,
  systemCatalogSummary,
} from '@/ai/catalog-digest'
import { suggestMetricKeys } from '@/ai/metric-resolver'

describe('checkRateLimit（固定窓・now 注入で純粋）', () => {
  it('上限までは許可し、超過で拒否＋retryAfter を返す', () => {
    resetRateLimitStore()
    const opts = { limit: 2, windowMs: 1000, now: 0 }
    expect(checkRateLimit('ip-a', opts).ok).toBe(true) // 1
    expect(checkRateLimit('ip-a', opts).ok).toBe(true) // 2
    const third = checkRateLimit('ip-a', opts)
    expect(third.ok).toBe(false)
    expect(third.retryAfterMs).toBe(1000)
  })

  it('窓を跨ぐとリセットされる', () => {
    resetRateLimitStore()
    expect(checkRateLimit('ip-b', { limit: 1, windowMs: 1000, now: 0 }).ok).toBe(true)
    expect(checkRateLimit('ip-b', { limit: 1, windowMs: 1000, now: 500 }).ok).toBe(false)
    expect(checkRateLimit('ip-b', { limit: 1, windowMs: 1000, now: 1000 }).ok).toBe(true)
  })

  it('キー（IP）ごとに独立', () => {
    resetRateLimitStore()
    const opts = { limit: 1, windowMs: 1000, now: 0 }
    expect(checkRateLimit('ip-c', opts).ok).toBe(true)
    expect(checkRateLimit('ip-d', opts).ok).toBe(true)
  })
})

describe('catalog-digest（カタログ駆動）', () => {
  it('categoryDigests は 10 カテゴリを網羅し、各 baseMetric に例キーがある（中古マンションは 2026-12-10）', () => {
    const digests = categoryDigests()
    expect(digests).toHaveLength(10)
    const population = digests.find((digest) => digest.category === 'population')
    expect(population?.labelJa).toBe('人口')
    for (const base of population?.baseMetrics ?? []) {
      expect(base.exampleKey.length).toBeGreaterThan(0)
    }
  })

  it('baseMetricDetail は変種を列挙せず、半径一覧 × 年一覧 ＋ 既定キーに畳む', () => {
    const detail = baseMetricDetail('pop_gr')
    expect(detail.variantCount).toBeGreaterThan(20) // 実データは 90 変種
    expect(detail.radii).toEqual([500, 1000, 2000, 5000, 10000, 20000])
    expect(detail.years[0]).toBe('2020→2025') // 新しい年から（見せる並び）
    expect(detail.years).toContain('2015→2020')
    expect(detail.defaultKey).toBe('pop_gr_2025_2020_1km')
    expect(detail.usage).toContain('metric="pop_gr"')
  })

  it('baseMetricDetail の返却量は変種の全列挙より 1 桁小さい', () => {
    // 旧実装は pop_gr で約 7.4KB（≈2,400 トークン）。往復ごとに文脈へ積み上がっていた。
    const size = JSON.stringify(baseMetricDetail('pop_gr')).length
    expect(size).toBeLessThan(1000)
  })

  it('将来推計は推計時点（vintage）も返す', () => {
    const detail = baseMetricDetail('pop_pred')
    expect(detail.vintages).toContain(2024)
  })

  it('半径非依存の指標は radii が空', () => {
    const detail = baseMetricDetail('pax_rate') // rate_yoy / rate_covid
    expect(detail.radii).toEqual([])
    expect(detail.variantCount).toBe(2)
  })

  /**
   * カテゴリで引いても年が分かる（2026-12-13・プラグイン 0.8.26）。カテゴリで引いたモデルはファミリごとに引き直さないので、
   * 年が無いと推測した——「今後 10 年」で、15〜64 歳の将来に無い 2035 年を頼み、データセットを作り直していた。
   */
  it('カテゴリで引いても、ファミリごとの年と推計時点が分かる（将来推計の年はファミリごとに違う）', () => {
    const forecast = categoryDigests().find((digest) => digest.category === 'population_forecast')
    const byBase = new Map(forecast?.baseMetrics.map((base) => [base.baseMetric, base]))
    expect(byBase.get('pop15_64_gr_pred')?.years).toEqual(['2020→2030', '2020→2040', '2020→2050'])
    expect(byBase.get('pop65_gr_pred')?.years).toEqual(['2020→2050'])
    expect(byBase.get('pop65_share_pred')?.years).toEqual(['2050'])
    expect(byBase.get('pop_gr_pred')?.years).toContain('2020→2035')
    expect(byBase.get('pop15_64_gr_pred')?.vintages).toEqual([2024])
    const passenger = categoryDigests().find((digest) => digest.category === 'passenger')
    const pax = passenger?.baseMetrics.find((base) => base.baseMetric === 'pax')
    expect(pax?.years).toHaveLength(14) // 2011〜2024 年
    expect(pax).not.toHaveProperty('vintages') // 推計でない指標には付けない
  })

  it('カテゴリの年・推計時点は、どのファミリでもファミリの詳細と同じ（言うことを割らない）', () => {
    for (const digest of categoryDigests()) {
      for (const base of digest.baseMetrics) {
        const detail = baseMetricDetail(base.baseMetric)
        expect(base.years, base.baseMetric).toEqual(detail.years)
        expect(base.vintages, base.baseMetric).toEqual(detail.vintages)
        expect(base.withoutYear, base.baseMetric).toEqual(detail.withoutYear)
      }
    }
    // 年の無い指標（バス）は年の欄が空で、いつの値かは withoutYear に言う（以前は何も言わなかった・2026-12-13）
    const bus = categoryDigests().find((digest) => digest.category === 'bus')
    expect(bus?.baseMetrics.every((base) => base.years.length === 0)).toBe(true)
    expect(bus?.baseMetrics.every((base) => (base.withoutYear?.length ?? 0) > 0)).toBe(true)
  })

  it('カテゴリの応答は小さいまま（変種を列挙しない・どのカテゴリも 2,000 字未満）・無指定の一覧には年を載せない', () => {
    for (const digest of categoryDigests()) {
      const size = JSON.stringify(metricsCatalogDigest({ category: digest.category })).length
      expect(size, digest.category).toBeLessThan(2000)
    }
    const top = metricsCatalogDigest({})
    if (!('categories' in top)) throw new Error('カテゴリ一覧ではない')
    for (const category of top.categories) {
      for (const base of category.baseMetrics) {
        expect(Object.keys(base).sort()).toEqual(['baseMetric', 'labelJa'])
      }
    }
  })

  it('metricsCatalogDigest：baseMetric 指定で詳細、無指定で categories', () => {
    const byBase = JSON.stringify(metricsCatalogDigest({ baseMetric: 'pop_gr' }))
    expect(byBase).toContain('pop_gr_2025_2020_1km') // 既定キー
    const top = JSON.stringify(metricsCatalogDigest({}))
    expect(top).toContain('categories')
    expect(top).toContain('人口')
  })

  it('suggestMetricKeys は近い baseMetric の候補を返す（不正キーの再案内）', () => {
    const suggestions = suggestMetricKeys('pop_gr_zzz')
    expect(suggestions.length).toBeGreaterThan(0)
    expect(suggestions.every((key) => key.startsWith('pop'))).toBe(true)
  })

  it('systemCatalogSummary はカテゴリ英名と、ツールに渡すファミリ名を含む', () => {
    const summary = systemCatalogSummary()
    expect(summary).toContain('(population)')
    expect(summary).toContain('[pop_gr｜') // キーではなくファミリ名を提示する
    // 半径非依存で少数のファミリ（意味の異なる指標が同居）はキーを列挙する
    expect(summary).toContain('rate_yoy/rate_covid')
  })
})

describe('システムプロンプト：駅周辺のプロフィール（2026-10-09 B4）', () => {
  /**
   * 「どんなエリア？」に getStationDetail を何度も呼ばせず、1 回で要点を返す道具を使わせる（計画書 §9.2 原則 3）。
   * 実際の応答は `tests/chat-eval.test.ts` の `area-profile*` が見る。ここは指示が消えていないことを固定する。
   */
  it('「どんなエリア？」「住むならどう？」は getStationProfile を 1 回', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('は getStationProfile を 1 回')
    expect(prompt).toContain('getStationDetail を何度も呼ばない')
  })

  it('答え方はシステムプロンプトに書かず、返却の answerGuide に従わせる（関係の無い問の答え方を動かさない）', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('答え方は返却の answerGuide に従う（ツールに無い事実は書かない）')
    // 答え方の本体をシステムプロンプトに足すと、「この区」の問が地図の範囲で答えるようになった（2026-10-09・6 回中 0 回）
    expect(prompt).not.toContain('character.type の語のまま')
  })

  it('1 つの駅の「住むならどう？」は、駅を並べて選ぶ推薦と区別する', () => {
    expect(buildSystemPrompt()).toContain('駅を並べて選ぶ推薦ではない')
  })

  it('選択中の駅なら、検索を省いて grp と半径を直接渡す', () => {
    const prompt = mapContextPrompt({ label: '横浜', prefecture: '神奈川県', grp: '横浜#0' }, 2000)
    expect(prompt).toContain('getStationProfile に grp="横浜#0"・radiusM=2000 を直接渡します')
  })
})

describe('システムプロンプト：エリアの要約（2026-10-11 B5d）', () => {
  /**
   * 使いどころは道具の説明だけに書く。計画（§6.12.9）の 2 行を「ツールの使い方」に足すと関係の無い問が崩れ、言い換えるたびに
   * 崩れる問が入れ替わった（「東京駅の人口推移」が getStationProfile へ・「この区で人口が増えている駅は？」が地図の範囲へ・§6.17.1）。
   * 外すと両方とも main と同じに戻り、エリアの 6 問も道具の説明だけで当たる。実際の応答は `tests/chat-eval.test.ts` が見る。
   */
  it('「ツールの使い方」に getAreaSummary の行を足さない', () => {
    const prompt = buildSystemPrompt()
    const usage = prompt.slice(
      prompt.indexOf('# ツールの使い方'),
      prompt.indexOf('# 利用可能なデータ'),
    )
    expect(usage.length).toBeGreaterThan(0)
    expect(usage).not.toContain('getAreaSummary')
    expect(prompt).not.toContain('1 駅の周りは getStationProfile')
  })

  it('答えの長さだけは getStationProfile と同じ 3〜4 文', () => {
    expect(buildSystemPrompt()).toContain('getStationProfile・getAreaSummary の答えだけは 3〜4 文')
  })
})

describe('システムプロンプト：合成スコアの推薦は作らない', () => {
  /**
   * チャットが持つのは `rankStations`（**単一指標**）だけ。それで並べたものを「おすすめ」と
   * 呼ぶと、正規化も重みも災害の扱いも敏感度も無いまま順位が独り歩きする（260912 §13.4）。
   * 以前は画面のおすすめへ引き渡していたが、2026-11 に画面ごと外した（261110 §3.4）。
   *
   * 実際の応答は `tests/chat-eval.test.ts` の `refuse-composite-recommend` が見る。
   * ここで固定するのは**指示が消えていないこと**——プロンプトは足し引きが多く、静かに落ちる。
   */
  it('複数指標をまとめた推薦は、自分で順位を作らせない', () => {
    expect(buildSystemPrompt()).toContain('自分で順位を作らない')
  })

  it('外したおすすめのボタンへ案内しない（ボタンが無いのに案内すると行き止まりになる）', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).not.toContain('「おすすめ」ボタン')
    expect(prompt).not.toContain('画面下')
  })

  it('単一指標の順位までは禁じない（規則が広がりすぎていない）', () => {
    // ここが消えると「乗降客数の多い駅は？」にも答えなくなる。
    expect(buildSystemPrompt()).toContain('単一指標の問い')
  })

  it('収録していない軸を答えに混ぜない', () => {
    // 実測：書かないと「子育て環境」のような**収録していない指標**を案内文に混ぜた。
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('子育て環境')
    expect(prompt).toContain('案内文に混ぜない')
  })

  it('代わりに何を重視するかを 1 つ聞く（「できません」で終わらせない・261110 §3.4）', () => {
    expect(buildSystemPrompt()).toContain('何を重視するか')
  })

  it('聞くときの軸は、カタログにある指標（外したおすすめのプリセットの 6 軸・手書きなので実在を見る）', () => {
    // 種類名（pop_gr）か正確な key（rate_covid）。カタログから消えたら、プロンプトの軸も直す。
    const axes: readonly (readonly [string, string])[] = [
      ['将来人口', 'pop_gr_pred'],
      ['実績人口', 'pop_gr'],
      ['地価トレンド', 'lp_gr'],
      ['地価水準', 'lp_med'],
      ['乗降回復', 'rate_covid'],
      ['乗降水準', 'pax'],
    ]
    const prompt = buildSystemPrompt()
    for (const [label, metric] of axes) {
      expect(prompt, label).toContain(label)
      expect(
        entries.some((entry) => entry.baseMetric === metric || entry.key === metric),
        metric,
      ).toBe(true)
    }
  })
})

/**
 * 会社・路線の名前（2026-10-07 B1 → 2026-10-08 L3）。サーバが路線（運行系統）へ解決し、同じ名前の路線は
 * 地図の表示範囲で決め、決まらなければ候補を返す。実際の応答は `tests/chat-eval.test.ts` の `rank-route-*`・
 * `rank-line-*` が見る。ここで固定するのは指示が消えていないこと。
 */
describe('システムプロンプト：会社・路線の名前', () => {
  it('言い方のまま渡してよい（正式名を推測で組み立てさせない）', () => {
    expect(buildSystemPrompt()).toContain('利用者の言い方のまま渡してよい')
  })

  it('候補が返ったら推測で選ばず、分からなければ聞く', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('推測で選ばない')
    expect(prompt).toContain('どの路線かを利用者に聞く')
  })

  it('名前は図を作るツールにそのまま渡し、一覧・検索で先に確かめない（2026-10-08 B2：先に listStations で候補を受け、推測で選んだ）', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('rankStations / compareGrowth にそのまま渡す')
    expect(prompt).toContain('listStations・searchStations で先に名前を確かめない')
  })

  it('候補が返ったのは地図でも決まらなかったから——地図を理由に選ばない（2026-10-08 B2 の評価で「新宿線」を地図で選んだ）', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('地図でも決まらなかった')
    expect(prompt).toContain('地図を理由に選ばない')
  })

  it('路線全体へ広げた読み替えは本文で断る（その区間の駅に限らない）', () => {
    expect(buildSystemPrompt()).toContain('その区間の駅に限らないことを一言断る')
  })

  it('地図の表示範囲で決めた路線は、本文で言い切りで一言添える。会話の地域は prefectures（地図より強い）', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('サーバが地図の表示範囲で決めることがある')
    expect(prompt).toContain('言い切りで')
    expect(prompt).toContain('地図より強い')
  })

  it('「運行系統の名前はデータに無い」とは言わせない（京浜東北線もデータの路線になった）', () => {
    expect(buildSystemPrompt()).not.toContain('運行系統の名前（京浜東北線など）はデータに無い')
  })
})

/**
 * 場所（2026-10-08 B2）。以前は「横浜市で」を神奈川県で代用し、「竹橋から 5km 範囲で」を集計半径（radiusM）に入れて
 * 全国の順位で答え、「圏内ではありません」と距離も誤った（計画書 §6.1）。実際の応答は `rank-municipality`・`rank-near-*` が見る。
 */
describe('システムプロンプト：場所で絞る', () => {
  it('市区町村は municipality で、都道府県で代用しない', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('municipality')
    expect(prompt).toContain('都道府県で代用しない')
  })

  it('「○km 範囲」は near で、集計半径 radiusM とは別物', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('near:{station:"竹橋", withinM:5000}')
    expect(prompt).toContain('radiusM（各駅の周りを何 km で集計するか）とは別物')
  })

  it('距離は返却の distance を使い、自分で計算・推測しない', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('distance')
    expect(prompt).toContain('自分で計算・推測しない')
  })
})
