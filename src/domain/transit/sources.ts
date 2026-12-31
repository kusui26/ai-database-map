/**
 * バスが 1 路線だけの場所：出典（どの応答にも添える・2026-12-31・`docs/transit_data.md` §2）。
 *
 * 使った時刻表の一覧（事業者・許諾・取った日時）は `GET /api/transit/sources` に全部を出す。ここは、応答ごとに添える短い出典。
 */

import { CONTACT_EMAIL } from '@/shared/contact'
import { type TransitSourceRef } from '@/shared/transit'
import { dateJa } from './numbers'

const KSJ_LICENSE = 'CC BY 4.0 相当（国土数値情報 利用約款・出典明記で商用可）'

export const TIMETABLES_SOURCE: TransitSourceRef = {
  source:
    'バスの時刻表（GTFS・GTFS-JP）：公共交通オープンデータセンター・GTFS データリポジトリ・市町村や会社のサイト（事業者の一覧は /api/transit/sources）をもとに AI Database Map が集計',
  license: 'CC BY 4.0・CC0 1.0・公共交通オープンデータ基本ライセンスほか（1 つずつの許諾は一覧に）',
}

const NATIONAL_STOPS_SOURCE: TransitSourceRef = {
  source: '国土数値情報 バス停留所 P11（2022年度・国土交通省）をもとに AI Database Map が集計',
  license: 'CC BY 4.0（オープンデータ）',
}

export const PEOPLE_SOURCE: TransitSourceRef = {
  source: '国土数値情報 将来推計人口メッシュ（国土交通省 国土政策局・R6推計）',
  license: KSJ_LICENSE,
}

export const STATIONS_SOURCE: TransitSourceRef = {
  source: '国土数値情報「駅別乗降客数」(S12-25)（いま列車の来る駅）',
  license: KSJ_LICENSE,
}

export const DISTRICTS_SOURCE: TransitSourceRef = {
  source: '総務省 国勢調査（2020年）小地域（基本単位区・地区の名前）',
  license: 'CC BY 4.0（政府統計・出典明記で商用可）',
}

export const FLOOD_SOURCE: TransitSourceRef = {
  source: '国土数値情報 洪水浸水想定区域（想定最大規模・国土交通省）',
  license: KSJ_LICENSE,
}

export const OFFICIAL_LIST_SOURCE: TransitSourceRef = {
  source: '国土交通省「交通空白」等リストアップ一覧表（地域の足）',
  license: '公共データ利用規約（第1.0版）',
}

const NON_COMMERCIAL_LICENSE = '⚠ 非商用ライセンス（計算した結果は、出典と加工者名を書いて使える）'

/** バス停のデータがほとんど無いまちの印を付けるのに使った、2010 年度のデータ（計算した結果だけを出す）。 */
export const STOPS_2010_SOURCE: TransitSourceRef = {
  source:
    '国土数値情報 バス停留所 P11（2010年度・国土交通省）をもとに AI Database Map が計算した結果（バス停のデータがほとんど無いまちの印）',
  license: NON_COMMERCIAL_LICENSE,
}

/** 2010 年との比べに使ったデータ（計算した結果だけを出す）。 */
export const PAST_SOURCE: TransitSourceRef = {
  source:
    '国土数値情報 バス停留所 P11（2010年度）・バスルート N07（2011年度）（国土交通省）をもとに AI Database Map が計算した結果（2010 年との比べ）',
  license: NON_COMMERCIAL_LICENSE,
}

/** 来る路線を数えるもと（どの応答にも付く）。 */
export const COUNTING_SOURCES: readonly TransitSourceRef[] = [
  TIMETABLES_SOURCE,
  NATIONAL_STOPS_SOURCE,
  STATIONS_SOURCE,
]

/**
 * 公共交通オープンデータセンターのデータを使うときに、見る人へ必ず知らせること（開発者ガイドラインの例文にそろえる）：
 * 提供元と取った日・正確さ・事業者へ問い合わせないこと・問い合わせ先。`takenOn` は時刻表を取った日。
 */
export function odptNoticesJa(takenOn: string): string[] {
  return [
    `バスの時刻表には、公共交通オープンデータセンターにおいて提供されるデータが入っています（${dateJa(takenOn)}に取得）。`,
    '公共交通事業者により提供されたデータを元にしていますが、必ずしも正確・完全なものとは限りません。',
    '表示内容について、公共交通事業者への直接の問合せは行わないでください。',
    `お問い合わせは、${CONTACT_EMAIL} にお願いします。`,
  ]
}
