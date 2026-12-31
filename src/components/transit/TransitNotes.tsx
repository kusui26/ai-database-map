/**
 * 数え方と出典・問い合わせ先（畳んで置く・2026-12-31・PR-3）。
 *
 * 公共交通オープンデータセンターのデータを使う画面は、提供元・正確とは限らないこと・問い合わせ先を必ず知らせる決まり（開発者ガイドライン）。
 * 提供元と「正確・完全とは限らない」は畳んだ外にも 1 行で出し、全文と問い合わせ先は中に置く。文はどれも共通 API が決めたもの。
 */

import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { dateJa } from '@/domain/transit/numbers'
import { cn } from '@/lib/utils'
import { CONTACT_EMAIL } from '@/shared/contact'
import { type TransitNation } from '@/shared/transit'

export type TransitNotesData = Pick<
  TransitNation,
  'timetablesTakenOn' | 'notesJa' | 'noticesJa' | 'sources'
>

function List({ titleJa, items }: { titleJa: string; items: readonly string[] }) {
  return (
    <section>
      <h3 className="font-semibold text-slate-700">{titleJa}</h3>
      <ul className="mt-1 list-disc space-y-1 pl-4">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  )
}

/** 断りの文。問い合わせ先のアドレスは押せるようにする。 */
function Notices({ noticesJa }: Pick<TransitNotesData, 'noticesJa'>) {
  return (
    <section>
      <h3 className="font-semibold text-slate-700">バスのデータについて・問い合わせ先</h3>
      {noticesJa.map((notice) => {
        const [before, after] = notice.split(CONTACT_EMAIL)
        return (
          <p key={notice} className="mt-1">
            {before}
            {after !== undefined && (
              <>
                <a
                  href={`mailto:${CONTACT_EMAIL}`}
                  className="text-indigo-600 underline underline-offset-2"
                >
                  {CONTACT_EMAIL}
                </a>
                {after}
              </>
            )}
          </p>
        )
      })}
    </section>
  )
}

/** 中身（印刷する紙にも、そのまま出す）。 */
export function TransitNotesBody({ data }: { data: TransitNotesData }) {
  return (
    <div className="space-y-3">
      <List titleJa="数え方と、読むときの注意" items={data.notesJa} />
      <Notices noticesJa={data.noticesJa} />
      <List
        titleJa="出典"
        items={data.sources.map(({ source, license }) => `${source}（${license}）`)}
      />
    </div>
  )
}

export function TransitNotes({ data }: { data: TransitNotesData }) {
  return (
    <div
      className={cn(
        'border-t border-slate-100 pt-2.5 text-[11px] leading-relaxed text-slate-500',
        PHRASE_WRAP_CLASS,
      )}
    >
      <p>
        バスの時刻表は {dateJa(data.timetablesTakenOn)}
        に、公共交通オープンデータセンターなどから取得。正確・完全とは限りません。
      </p>
      <details className="mt-1">
        <summary className="cursor-pointer font-medium text-indigo-700">
          数え方と出典・問い合わせ先
        </summary>
        <div className="mt-2">
          <TransitNotesBody data={data} />
        </div>
      </details>
    </div>
  )
}
