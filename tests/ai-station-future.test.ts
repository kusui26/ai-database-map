/**
 * 駅の将来の人口を聞かれた答えの、最初の 1 文（`src/ai/station-future.ts`・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §20）。
 *
 * 見ること：推計の版の名前（R6）・どの 2020 年の人数か（国勢調査）・向きが値どおりか・もとの年に人のいなかった駅を「0 人」と言わないか・
 * 本物の 0 人は言うか・参考値の駅と、2025 年の人口が食い違う駅で、それを言うか・言い切れない駅で黙るか。
 */

import { describe, expect, it } from 'vitest'
import { stationFutureJa } from '@/ai/station-future'
import { buildStationDetail } from '@/domain/stations/presenter'
import { KOSUGI_STATION, KOSUGI_VALUES_1KM } from './fixtures/age-structure'
import {
  APPI_1KM,
  DOAI_1KM,
  FUTABA_1KM,
  NAMIE_10KM,
  OSHIKADO_1KM,
  SAKAISUJI_1KM,
  SHIBUYA_1KM,
  type StationSample,
} from './fixtures/no-base-population'

const detailOf = ({ station, values, ageRows }: StationSample) =>
  buildStationDetail(station, values, ageRows)
const saidOf = (sample: StationSample): string => stationFutureJa(detailOf(sample), sample.radiusM)
const said = (sentenceJa: string): string =>
  `「将来の人口」を聞かれたら、答えの最初に次の 1 文を書く：「${sentenceJa}」`

/** 武蔵小杉 1km圏の値の一部を差し替えた駅（undefined なら、その値を持たない）。 */
function kosugiWith(changed: Readonly<Record<string, number | undefined>>) {
  const values = Object.entries({ ...KOSUGI_VALUES_1KM, ...changed }).filter(
    (row): row is [string, number] => row[1] !== undefined,
  )
  return buildStationDetail(KOSUGI_STATION, new Map(values))
}

const NOT_REFLECTED = '2020年の人口をもとにした推計で、2025年の人口は反映していません'

describe('stationFutureJa', () => {
  it('版の名前・2050 年の人数・国勢調査の 2020 年の人数・向きを、半径とともに言う', () => {
    expect(stationFutureJa(kosugiWith({}), 1000)).toBe(
      said(
        '武蔵小杉の周り（1km圏）の将来推計人口（R6推計）は、2050年に 81,565 人で、2020年の国勢調査の 75,418 人より増える見込みです。',
      ),
    )
    expect(saidOf(NAMIE_10KM)).toBe(
      said(
        '浪江の周り（10km圏）の将来推計人口（R6推計）は、2050年に 2,497 人で、2020年の国勢調査の 5,470 人より減る見込みです。',
      ),
    )
  })

  it('国勢調査と推計の版で 2020 年の人数が違い、どちらから見るかで向きが変わる駅（渋谷）では、向きを言わずに 2 つの人数を並べる', () => {
    expect(saidOf(SHIBUYA_1KM)).toBe(
      said(
        `渋谷の周り（1km圏）の将来推計人口（R6推計）は、2050年に 31,127 人の見込みです（2020年の国勢調査では 31,640 人。${NOT_REFLECTED}）。`,
      ),
    )
    // 国勢調査と同じ人数・推計の版の中では変わらない、も向きを言わない（版の 2020 年は 73,305 人）
    for (const future of [75_418, 73_305]) {
      expect(stationFutureJa(kosugiWith({ pop_pred_2024_2050_1km: future }), 1000)).toContain(
        `${future.toLocaleString('en-US')} 人の見込みです（2020年の国勢調査では 75,418 人）。」`,
      )
    }
    // 3 つとも同じ人数（版の 2020 年も国勢調査と同じ）でも、「減る」と言わない
    const same = { pop_pred_2024_2020_1km: 75_418, pop_pred_2024_2050_1km: 75_418 }
    expect(stationFutureJa(kosugiWith(same), 1000)).toContain('75,418 人の見込みです（')
    // 1 人でも、どちらから見ても増えるなら言う
    expect(stationFutureJa(kosugiWith({ pop_pred_2024_2050_1km: 75_419 }), 1000)).toContain(
      '75,419 人で、2020年の国勢調査の 75,418 人より増える見込みです。」',
    )
  })

  it('2020 年からは増えるのに 2025 年の人口より少ない駅（堺筋本町）では、「増える」と言わず、2025 年を反映していないと添える', () => {
    expect(saidOf(SAKAISUJI_1KM)).toBe(
      said(
        `堺筋本町の周り（1km圏）の将来推計人口（R6推計）は、2050年に 49,390 人の見込みです（2020年の国勢調査では 44,752 人。${NOT_REFLECTED}）。`,
      ),
    )
    // 2025 年から見ても同じ向きなら言う（78,961 人 → 81,565 人）
    const agreed = stationFutureJa(kosugiWith({ pop_2025_1km: 78_961 }), 1000)
    expect(agreed).toContain('75,418 人より増える見込みです。」')
    // 断りは、版の 2020 年（73,305 人）と国勢調査の 2020 年（75,418 人）の、どちらから見て食い違っても添える
    const saidWith2025 = (actual: number): string =>
      stationFutureJa(kosugiWith({ pop_2025_1km: actual, pop_pred_2024_2050_1km: 74_000 }), 1000)
    const plain = '74,000 人の見込みです（2020年の国勢調査では 75,418 人'
    expect(saidWith2025(74_500)).toContain(`${plain}。${NOT_REFLECTED}）。」`)
    expect(saidWith2025(73_900)).toContain(`${plain}。${NOT_REFLECTED}）。」`)
    expect(saidWith2025(74_000)).toContain(`${plain}）。」`)
  })

  it('もとの人数が少ない駅（人口タブの ⚠）は参考値と言い、0 人になる推計はそのまま言う（土合：2 人 → 0 人）', () => {
    expect(saidOf(DOAI_1KM)).toBe(
      said(
        '土合の周り（1km圏）の将来推計人口（R6推計）は、2050年に 0 人で、2020年の国勢調査の 2 人より減る見込みです（人数が少ないので参考値）。',
      ),
    )
  })

  it('2020 年は 5 人で、2025 年には 406 人いる駅（安比高原）を「0 人に減る」とだけ言わない', () => {
    expect(saidOf(APPI_1KM)).toBe(
      said(
        `安比高原の周り（1km圏）の将来推計人口（R6推計）は、2050年に 0 人で、2020年の国勢調査の 5 人より減る見込みです（人数が少ないので参考値。${NOT_REFLECTED}）。`,
      ),
    )
  })

  it('2020 年に人のいなかった駅は、推計が無いことと理由を言う（前の版の H30 があっても）', () => {
    expect(saidOf(FUTABA_1KM)).toBe(
      said(
        '双葉の周り（1km圏）の将来推計人口（R6推計）はありません（推計のもとになる2020年に、人が住んでいなかったため）。',
      ),
    )
    expect(saidOf(OSHIKADO_1KM)).toContain(
      '押角の周り（1km圏）の将来推計人口（R6推計）はありません',
    )
  })

  it('値がそろわない駅・半径では黙る（2020 年の人数が無い駅も「ありません」とは言わない）', () => {
    expect(stationFutureJa(kosugiWith({}), 500)).toBe('')
    for (const key of ['pop_2020_1km', 'pop_pred_2024_2020_1km', 'pop_pred_2024_2050_1km']) {
      expect(stationFutureJa(kosugiWith({ [key]: undefined }), 1000), key).toBe('')
    }
  })
})
