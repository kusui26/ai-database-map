/**
 * まちの札の見出し（2026-12-31・PR-3）：まちの名前・都道府県・人口・来る路線の数と、「まちを変える」・閉じる（全国に戻る）。
 */

import { type TransitMunicipality, TRANSIT_BASE_YEAR } from '@/shared/transit'

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden
    >
      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
    </svg>
  )
}

/** 名前の下の 1 行。 */
function profileJa({ prefectureJa, populationJa, lines }: TransitMunicipality): string {
  const buses = lines.length === 0 ? 'バスの路線は見つからない' : `バス ${lines.length} 路線`
  return `${prefectureJa}・人口 ${populationJa}（${TRANSIT_BASE_YEAR} 年の推計）・${buses}`
}

export function MunicipalityHeader({
  municipality,
  failed,
  searching,
  onSearch,
  onClose,
}: {
  municipality: TransitMunicipality | undefined
  /** 読めなかった（まちの名前の代わりに、そう言う）。 */
  failed: boolean
  searching: boolean
  onSearch: () => void
  onClose: () => void
}) {
  const waitingJa = failed ? 'まちを開けませんでした' : '読み込み中…'
  return (
    <header className="border-b border-slate-100 px-4 pt-2.5 pb-2 max-sm:pt-0">
      <div className="flex items-center justify-between gap-2">
        <h1 className="min-w-0 truncate text-lg font-bold text-slate-900">
          {municipality?.nameJa ?? waitingJa}
        </h1>
        <div className="-mr-1.5 flex shrink-0 items-center">
          <button
            type="button"
            onClick={onSearch}
            aria-expanded={searching}
            className="rounded-lg px-2 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-50"
          >
            まちを変える
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="全国の地図に戻る"
            title="全国の地図に戻る"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
          >
            <CloseIcon />
          </button>
        </div>
      </div>
      <p className="min-h-4 text-xs text-slate-500">
        {municipality === undefined ? '' : profileJa(municipality)}
      </p>
    </header>
  )
}
