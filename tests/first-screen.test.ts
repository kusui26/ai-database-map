/**
 * 最初の画面（チャットの会話がまだ無いとき・`docs/261128_fix_PLAN_app_description.md` §6.3・PR-2）。
 *
 * 以前は「駅周辺のデータ（乗降客数、人口…）について質問してください。」の 1 文と、例のチップ 4 つだった。
 * いまは、ひとこと＋できること 4 つのボタン（`guide/GuideWelcome.tsx`）が担い、チップは会話のあと・駅を選んだときだけ出す。
 * 駅・地点を選んでいれば、ボタンはそれについて聞き、チップはボタンと同じ質問を重ねない。答えのあとの候補は、質問を送ったときと
 * 同じものを選んでいる間だけ出す（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §6・§7）。
 *
 * 最初の画面は頭から出し、携帯のチップは 1 段に並べて横に送る（2026-12-20・同 §18）——背の低い携帯で、最初の画面が
 * 「ひとこと」の隠れた位置から出ていた。
 *
 * 部品は React で、このリポジトリの単体（node）では描けない。見え方と動きは実ブラウザ（`tests/ui.first-screen.smoke.py`）が見て、
 * ここは**チップの決まり**と、**前の文に戻していないこと**をソースで固定する（`screen-text-density.test.ts` と同じ作法）。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AFTER_POINT, chipsFor, liveAnswerSuggestions } from '@/components/chat/SuggestionChips'
import { busPresetOf, busQuestionJa } from '@/shared/bus-questions'
import { guideSuggestionsJa } from '@/ai/guide/tool'
import { EVAL_CASES } from '@/ai/eval/cases'
import { appGuide, jobQuestionsJa } from '@/shared/guide'
import { selectionSubjectOf } from '@/shared/selection-subject'

/** 画面に出る側だけ（コメントと import を落とす・`screen-text-density.test.ts` と同じ）。 */
function rendered(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^import[\s\S]*?from '[^']+'$/gm, '')
}

const CHAT = rendered('src/components/chat/ChatPanel.tsx')
const CHIPS = rendered('src/components/chat/SuggestionChips.tsx')
const BUTTONS = rendered('src/components/guide/JobButtons.tsx')
const WELCOME = rendered('src/components/guide/GuideWelcome.tsx')

describe('地図でいま選んでいるもの（ボタン・チップ・答えのあとの候補が、何について聞くかを決める・261219 §5）', () => {
  it('駅を選んでいれば駅、地点だけなら地点、どちらも無ければなし', () => {
    expect(selectionSubjectOf('青山一丁目#0', false)).toBe('station')
    expect(selectionSubjectOf(null, true)).toBe('point')
    expect(selectionSubjectOf(null, false)).toBe('none')
  })

  it('両方あれば駅（画面は同時に選ばない・サーバの地図文脈も駅を先に見る）', () => {
    expect(selectionSubjectOf('青山一丁目#0', true)).toBe('station')
  })

  it('判定は「現在の対象」の行・一緒に送る選択と同じ `grp !== null`（空の grp も駅として扱い、画面の中で食い違わない）', () => {
    expect(selectionSubjectOf('', false)).toBe('station')
    expect(CHAT).toContain('{grp !== null ? (')
    expect(rendered('src/components/chat/sendContext.ts')).toContain(
      'if (grp !== null) return { selectedGrp: grp, radiusM }',
    )
  })
})

describe('チップ（会話のあと・駅を選んだときだけ）', () => {
  it('会話がまだ無く、駅も選んでいないときは出さない（最初の画面はできること 4 つのボタン）', () => {
    expect(chipsFor('none', false)).toEqual([])
  })

  it('駅を選んでいれば、その駅を掘り下げる候補（災害の問いを含む）', () => {
    const chips = chipsFor('station', true)
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.every((chip) => chip.startsWith('この駅') || chip.includes('半径'))).toBe(true)
    expect(chips.some((chip) => chip.includes('水害'))).toBe(true)
  })

  it('駅を選んでいれば会話の前でも出し、最初の画面のボタンが聞く質問は重ねない（261219 §6）', () => {
    const before = chipsFor('station', false)
    const asked = jobQuestionsJa('station')
    // 水害リスクはボタン（災害）が聞く。ほかの 7 つはそのまま
    expect(before).toEqual(chipsFor('station', true).filter((chip) => !asked.includes(chip)))
    expect(before).toHaveLength(7)
    expect(before).not.toContain('この駅の水害リスクは？')
    expect(asked).toContain('この駅の水害リスクは？')
  })

  it('会話のあとは文脈の候補（災害の問いを含む）', () => {
    const chips = chipsFor('none', true)
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.some((chip) => chip.includes('警報'))).toBe(true)
  })

  it('地図で地点を選んでいれば「この場所」の候補（2026-12・②-2）', () => {
    const chips = chipsFor('point', true)
    expect(chips).toEqual(AFTER_POINT)
    expect(chips.every((chip) => chip.startsWith('この場所'))).toBe(true)
    expect(chips.some((chip) => chip.includes('水害'))).toBe(true)
    expect(chips.some((chip) => chip.includes('避難場所'))).toBe(true)
    expect(chips.some((chip) => chip.includes('駅'))).toBe(true)
  })

  it('地点も会話の前はボタンと重ねない：ボタンが聞かない「近くの避難場所」だけ（261219 §6）', () => {
    expect(chipsFor('point', false)).toEqual(['この場所の近くの避難場所は？'])
    const asked = jobQuestionsJa('point')
    expect(AFTER_POINT.filter((chip) => !asked.includes(chip))).toEqual([
      'この場所の近くの避難場所は？',
    ])
  })

  it('地点の候補に、地点の周りの人口を聞く問いがある（エリアの要約の「選んだ地点」・2026-12-09・261208 §7.3）', () => {
    expect(AFTER_POINT).toContain('この場所の周りの人口は？')
  })

  it('地点の候補は、地点では数えない値（地価・バスなど＝駅ごとの値しか無い）を思わせない', () => {
    // 地点で数えるのはメッシュの値（人口・年齢・将来の人口・事業所・従業者）。地価・バス停は地点では PR-6、所得・売上は数えない
    const stationOnlyWords = ['地価', '所得', '売上', 'バス', '乗降']
    expect(
      AFTER_POINT.filter((chip) => stationOnlyWords.some((word) => chip.includes(word))),
    ).toEqual([])
  })

  it('地点の候補はどれも評価の問にある（地点を選んだ文脈で答えを確かめている）', () => {
    const pointQueries = EVAL_CASES.filter((testCase) => testCase.selectedPoint !== undefined).map(
      (testCase) => testCase.query,
    )
    expect(AFTER_POINT.filter((chip) => !pointQueries.includes(chip))).toEqual([])
  })

  it('最初の画面の災害の入口は、できることの「災害リスクを確かめる」が担う', () => {
    expect(appGuide.jobs.some((job) => job.id === 'hazard')).toBe(true)
  })

  it('直前の答えに候補があれば、それを出す（アプリの案内のあと・駅や地点の選択や会話の有無より優先・PR-3）', () => {
    const answer = guideSuggestionsJa()
    expect(chipsFor('none', true, answer)).toEqual(answer)
    expect(chipsFor('station', true, answer)).toEqual(answer)
    expect(chipsFor('station', false, answer)).toEqual(answer)
    expect(chipsFor('point', false, answer)).toEqual(answer)
  })

  it('直前の答えに候補が無ければ（空）、いつもの決まりのまま', () => {
    expect(chipsFor('none', false, [])).toEqual(chipsFor('none', false))
    expect(chipsFor('station', true, [])).toEqual(chipsFor('station', true))
    expect(chipsFor('none', true, [])).toEqual(chipsFor('none', true))
  })

  it('答えの候補は、質問を送ったときと同じものを選んでいる間だけ出す（選択が変わればいつもの候補・261219 §7）', () => {
    const station = guideSuggestionsJa('station')
    const examples = guideSuggestionsJa('none')
    expect(liveAnswerSuggestions(station, 'station', 'station')).toEqual(station)
    expect(liveAnswerSuggestions(examples, 'none', 'none')).toEqual(examples)
    expect(liveAnswerSuggestions(guideSuggestionsJa('point'), 'point', 'point')).toEqual(
      guideSuggestionsJa('point'),
    )
    // 駅を外した：選んでいない駅について「この駅…」を聞かせない → 会話のあとの候補
    expect(liveAnswerSuggestions(station, 'station', 'none')).toEqual([])
    expect(chipsFor('none', true, liveAnswerSuggestions(station, 'station', 'none'))).toEqual(
      chipsFor('none', true),
    )
    // 駅を選んだ：選んでいる駅と別の駅の例（亀有）を押させない → その駅の掘り下げ
    expect(liveAnswerSuggestions(examples, 'none', 'station')).toEqual([])
    expect(chipsFor('station', true, liveAnswerSuggestions(examples, 'none', 'station'))).toEqual(
      chipsFor('station', true),
    )
    expect(liveAnswerSuggestions(station, 'station', 'point')).toEqual([])
    expect(liveAnswerSuggestions([], 'station', 'station')).toEqual([])
  })

  it('バスの画面の候補は、バスの決まった質問。最初の画面では、質問のボタンが同じことを聞くので出さない（2027-01-01・PR-4）', () => {
    for (const screen of ['town', 'nation'] as const) {
      expect(chipsFor('none', false, [], screen)).toEqual([])
      const chips = chipsFor('none', true, [], screen)
      expect(chips.length).toBeGreaterThan(0)
      expect(chips.filter((chip) => busPresetOf(chip) === null)).toEqual([])
    }
    // まちのことを聞く候補は、まちを開いているときだけ
    expect(chipsFor('none', true, [], 'nation')).not.toContain(busQuestionJa('districts'))
    // 答えに候補があれば、それを出す。駅を選べば、その駅の掘り下げ
    expect(chipsFor('none', true, [busQuestionJa('draft')], 'town')).toEqual([
      busQuestionJa('draft'),
    ])
    expect(chipsFor('station', true, [], 'town')).toEqual(chipsFor('station', true))
  })

  it('バスの画面で、答えのあとにほかのまちへ移ったら、前のまちに合わせた候補は出さない', () => {
    const chips = [busQuestionJa('noSunday')]
    expect(liveAnswerSuggestions(chips, 'none', 'none', true)).toEqual(chips)
    expect(liveAnswerSuggestions(chips, 'none', 'none', false)).toEqual([])
  })

  it('チャットは、選んでいるものを最初の画面とチップに渡し、答えの候補はいま出せるものだけ渡す（動きは tests/ui.guide-answer.smoke.py）', () => {
    expect(CHAT).toContain('const subject = selectionSubjectOf(grp, point !== null)')
    expect(CHAT).toContain('setAskedSubject(subject)')
    expect(CHAT).toContain('<GuideWelcome onPick={send} disabled={busy} subject={subject} />')
    expect(CHAT).toMatch(
      /answerSuggestions=\{liveAnswerSuggestions\(\s*answerSuggestionsOf\(messages\),\s*askedSubject,\s*subject,\s*sameTown,?\s*\)\}/,
    )
    expect(CHIPS).toContain('chipsFor(subject, hasMessages, answerSuggestions, busScreen)')
  })

  it('最初の画面のボタンは、選んでいるものについて聞く（例は選んでいないときだけ・261219 §4.1）', () => {
    expect(BUTTONS).toContain('jobQuestionJa(job, subject)')
    expect(BUTTONS).not.toContain('primaryExample')
    expect(WELCOME).toContain(
      '<JobButtons onPick={onPick} disabled={disabled} subject={subject} />',
    )
  })
})

describe('最初の画面は頭から・携帯のチップは 1 段（2026-12-20・261219 §18）', () => {
  it('最初の画面と会話は別のスクロールの箱：会話をクリアして戻った最初の画面も頭から出る', () => {
    // key はスクロールする箱（scrollRef）そのものに付ける。中身や外側に付けても、箱の位置は持ち越される
    expect(CHAT).toMatch(
      /key=\{hasMessages \? 'conversation' : 'first-screen'\}\s*ref=\{scroll\.scrollRef\}/,
    )
  })

  it('チップを 1 段にするのは携帯の形（チャットが下のシート）だけ。広い画面は折り返す', () => {
    expect(CHAT).toContain("oneRow={viewport === 'phone'}")
    const layout = CHIPS.match(/oneRow\s*\?\s*'([^']*)'\s*:\s*'flex-wrap'/)
    expect(layout).not.toBeNull()
    const oneRowClasses = layout?.[1] ?? ''
    // 1 段は横に送り（折り返さない）、右の端を薄くして続きがあると見せる
    expect(oneRowClasses).toContain('overflow-x-auto')
    expect(oneRowClasses).not.toContain('flex-wrap')
    expect(oneRowClasses).toContain('mask-image')
  })

  it('1 段のチップは縮めず、中で折り返さない（字が 2 行になって背が伸びない）', () => {
    expect(CHIPS).toContain("oneRow && 'shrink-0 scroll-mx-5 whitespace-nowrap'")
  })

  it('1 段のチップにキーボードで移ると、チップ全体を見せる（指やマウスで押したときは段を動かさない）', () => {
    expect(CHIPS).toContain('onFocus={oneRow ? revealKeyboardFocus : undefined}')
    const start = CHIPS.indexOf('function revealKeyboardFocus(')
    const reveal = CHIPS.slice(start, CHIPS.indexOf('\n}\n', start))
    expect(start).toBeGreaterThanOrEqual(0)
    // キーボードの焦点（:focus-visible）だけ。送るのは見えていない分だけ（nearest）
    expect(reveal).toContain("matches(':focus-visible')")
    expect(reveal).toContain("inline: 'nearest'")
  })
})

describe('前の最初の画面に戻していない', () => {
  it('チャットの最初は、ガイドのひとことと できること 4 つ（データの名前を並べた 1 文ではない）', () => {
    expect(CHAT).toContain('<GuideWelcome')
    expect(CHAT).not.toContain('について質問してください')
    expect(CHAT).not.toContain('例：新宿駅の地価は？')
  })

  it('前の最初の 4 問（データの例）をチップに戻していない', () => {
    ;[
      '東京駅の人口推移を見せて',
      '亀有駅は浸水しますか？',
      '神奈川県の乗降客の増加が大きい駅は？',
      '品川駅について教えて',
    ].forEach((question) => expect(CHIPS).not.toContain(question))
  })
})
