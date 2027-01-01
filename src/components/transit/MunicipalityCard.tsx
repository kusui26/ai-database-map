/**
 * まちの札（`/bus?m=コード`・2026-12-31・PR-3）：1 路線だけの場所に住む人 → 内訳の帯（地図の凡例を兼ねる） → 地区の一覧 → 出典。
 *
 * 値と文は共通 API のもの（`GET /api/transit/municipalities/[code]`）。1 路線だけの場所が見つからないまちは、わけの違う 2 とおりの文に
 * する（ほとんどの人が駅か 2 路線以上のバスまで歩ける／バス停の見つからない場所や予約制の場所が多い）。バス停のデータがほとんど無い
 * まちは、数より先にそれを言う。国の一覧表の行は、どちらかの地区があるまちだけに出す（0 と届けたまちの漏れのように見せない）。
 */

import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/shared/format'
import { TRANSIT_FUTURE_YEAR, type TransitMunicipality } from '@/shared/transit'
import { ClassBand, classesOnMap } from './ClassBand'
import { DistrictSection } from './DistrictSection'
import { DraftButton } from './DraftButton'
import { NOT_ABOLITION_JA } from './NationFigures'
import { TransitNotes } from './TransitNotes'

/** 時刻表の無い路線があるまちに添える断り。 */
const UNTIMED_JA = '時刻表の無い路線は、2022 年度の国のデータで数えています。'

/** 2050 年の推計の人（年の並びのいちばん先）。 */
function futurePeopleJa({ byYear }: TransitMunicipality['oneLine']): string {
  const future = byYear.find(({ year }) => year === TRANSIT_FUTURE_YEAR)
  return future === undefined ? '' : `${formatNumber(future.people, 'int')} 人`
}

function OneLineFigures({ municipality }: { municipality: TransitMunicipality }) {
  const { oneLine, lines, timetabledLineCount } = municipality
  const untimed = timetabledLineCount < lines.length
  return (
    <section>
      <h3 className="text-sm font-semibold text-slate-900">バスが 1 路線だけの場所に住む人</h3>
      <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <span className="text-[2.5rem] leading-tight font-bold tracking-tight text-slate-900 tabular-nums">
          {oneLine.peopleJa}
        </span>
        <span className="text-base font-bold text-[#b3400a]">人口の {oneLine.shareJa}</span>
      </p>
      <p className="mt-1 text-sm text-slate-700">
        うち 75 歳以上は <b className="font-semibold">{oneLine.over75.shareJa}</b>。
        {TRANSIT_FUTURE_YEAR} 年の推計は <b className="font-semibold">{futurePeopleJa(oneLine)}</b>
        。
      </p>
      {oneLine.trips !== null && (
        <p className="mt-0.5 text-sm text-slate-700">{oneLine.trips.shortJa}</p>
      )}
      <p className="mt-1 text-xs text-slate-500">
        {NOT_ABOLITION_JA}
        {untimed && UNTIMED_JA}
      </p>
    </section>
  )
}

/** 1 路線だけの場所が見つからないまち。 */
function ZeroFigures({ municipality }: { municipality: TransitMunicipality }) {
  const [lead, ...rest] = municipality.summaryJa
  const served = municipality.zeroReason === 'served'
  return (
    <section className={cn('rounded-xl p-3 text-sm', served ? 'bg-blue-50' : 'bg-slate-100')}>
      <p className="font-semibold text-slate-900">{lead}</p>
      {rest.map((sentence) => (
        <p key={sentence} className="mt-1 text-slate-700">
          {sentence}
        </p>
      ))}
    </section>
  )
}

export function MunicipalityBody({
  municipality,
  onShowMap,
}: {
  municipality: TransitMunicipality
  /** 地図を見せる（携帯の、広げた引き出しをたたむ）。 */
  onShowMap: () => void
}) {
  const { fewStopsJa, zeroReason, coverage, districts, official } = municipality
  return (
    <div className={cn('space-y-4', PHRASE_WRAP_CLASS)}>
      {fewStopsJa !== null && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          {fewStopsJa}
        </p>
      )}
      {zeroReason === null ? (
        <OneLineFigures municipality={municipality} />
      ) : (
        <ZeroFigures municipality={municipality} />
      )}
      <ClassBand classes={classesOnMap(municipality)} coverage={coverage} />
      {districts.length > 0 && (
        <>
          <DraftButton />
          <DistrictSection municipality={municipality} onShowMap={onShowMap} />
        </>
      )}
      {official?.listed === true && (
        <p className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
          {official.textJa}
        </p>
      )}
      <TransitNotes data={municipality} />
    </div>
  )
}
