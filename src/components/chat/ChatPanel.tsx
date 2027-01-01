'use client'

/**
 * 左併設チャットパネル（plan_fable §2.4「AIインタラクション UI」・ルール①〜⑤）。
 * デスクトップ＝左サイドパネル（開閉・地図は常に可視）／モバイル＝vaul ボトムシート（半分⇔全画面）。
 * useChat で /api/chat をストリーミング。data-map の mapActions は onData で **即時**地図へ反映。
 * 図は、広い画面ではスレッドに参照チップだけを残してキャンバスに出し、狭い画面・携帯では
 * 会話の中に出す（⤢ でモーダル・駅詳細へ広げる・`presentation.ts`）。
 *
 * スレッドは回答に追従し、回答が終わったら**その回答が見えている**ようにする（`useChatScroll`・
 * `docs/261001_fix_user_feedback_ui.md` §3）。上へスクロールして読んでいる間は追わない。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DefaultChatTransport } from 'ai'
import { useChat } from '@ai-sdk/react'
import { Drawer } from 'vaul'
import { mapResponseSchema } from '@/shared/protocol'
import { chatErrorMessageJa } from '@/shared/chat-errors'
import { cn } from '@/lib/utils'
import { PANEL_WIDTH_CSS, radiusLabel } from '@/shared/constants'
import { MAP_POINT_LABEL_JA } from '@/shared/map-point'
import { selectionSubjectOf, type SelectionSubject } from '@/shared/selection-subject'
import { townPointLabelJa } from '@/shared/town'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useIsWide } from '@/hooks/useIsWide'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { useStationDetail } from '@/components/detail/useStationDetail'
import { labeledTown, useTown } from '@/components/point/useTown'
import { useMapStore } from '@/stores/mapStore'
import { useChatStore } from '@/stores/chatStore'
import { type ChatUIMessage } from './types'
import { createAnswerHistory } from './answerHistory'
import { createAnswerTown } from './answerTown'
import { chatBody } from './sendContext'
import { ChatMessage } from './ChatMessage'
import { JumpToLatest } from './JumpToLatest'
import { viewportOf, type Viewport } from './presentation'
import { liveAnswerSuggestions, SuggestionChips } from './SuggestionChips'
import { answeredTownOf, answerSuggestionsOf } from './messageParts'
import { GuideWelcome } from '@/components/guide/GuideWelcome'
import { useBusUrlState } from '@/components/transit/useBusUrlState'
import { BusWelcome } from './BusWelcome'
import { SparkleIcon } from './SparkleIcon'
import { useApplyDetailFocus } from './useApplyDetailFocus'
import { useApplyMapActions } from './useApplyMapActions'
import { useCanvasAutoOpen } from './useCanvasAutoOpen'
import { useChatScroll } from './useChatScroll'
import { LowerSheetContext } from './useLowerSheet'
import { HALF_SNAP, nextOpenCount, TOP_SNAP } from './phoneSheet'

/** 入力の最大文字数（サーバ /api/chat の 500 字上限に合わせる）。 */
const MAX_INPUT_CHARS = 500

/**
 * 入力欄の例（どう始めるか・`docs/261128_fix_PLAN_app_description.md` §6.3）。駅名だけでも聞ける。
 * 計画の文案「駅名か、聞きたいことを入力…」より短くした——最初の画面の文字を前より増やさないため
 * （ひとこと・できること 4 つ・説明用ページへの入口と合わせて数える・`tests/ui.first-screen.smoke.py`）。
 */
const INPUT_PLACEHOLDER_JA = '駅名か、質問を入力…'

/** バスの画面の入力欄の例（まちを開いていれば、名前は要らない）。 */
const BUS_PLACEHOLDER_JA = { town: '質問を入力…', nation: 'まちの名前か、質問を入力…' } as const

/** 現在の対象の 1 行（ピンの絵＋「現在の対象：」＋中身）。 */
function CurrentSubject({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs text-indigo-700">
      <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" fill="currentColor" aria-hidden>
        <path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z" />
      </svg>
      <span className="min-w-0 truncate">現在の対象：{children}</span>
    </div>
  )
}

function Thread({
  messages,
  busy,
  viewport,
}: {
  messages: readonly ChatUIMessage[]
  busy: boolean
  viewport: Viewport
}) {
  return (
    <div className="flex flex-col gap-3">
      {messages.map((message) => (
        <ChatMessage key={message.id} message={message} viewport={viewport} />
      ))}
      {busy && (
        <div className="mr-auto flex items-center gap-1.5 rounded-2xl bg-white px-3 py-2.5 ring-1 ring-slate-200">
          <span className="size-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.2s]" />
          <span className="size-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.1s]" />
          <span className="size-1.5 animate-bounce rounded-full bg-slate-400" />
        </div>
      )}
    </div>
  )
}

/** チャットの中身（デスクトップ／モバイル共通）。 */
function ChatBody() {
  const { grp, setGrp, point, setPoint, town: townCode, radiusM } = useMapUrlState()
  // 検索で選んだ町丁目の代表点なら、その町丁目（地点がその代表点のときだけ・`point/useTown.ts`）。
  const town = labeledTown(useTown(townCode), point)
  const setHighlightedGrps = useMapStore((state) => state.setHighlightedGrps)
  const closeChat = useChatStore((state) => state.setOpen)
  // バスの画面（`/bus`）なら、開いているまち（2027-01-01・PR-4）。名前と地区は、地図に描いているまちのもの（届くまでは null）。
  const { active: onBusScreen, code: busCode, openNation } = useBusUrlState()
  const busTown = useMapStore(({ transitView }) =>
    transitView?.kind === 'municipality' && transitView.code === busCode ? transitView : null,
  )
  const applyMapActions = useApplyMapActions()
  // 1 回の回答で積む履歴は 1 つ（タブ・駅・ハザード・図をまとめて「戻る」1 回で取り消せる）。
  const answerHistory = useMemo(() => createAnswerHistory(), [])
  // 答えを待つあいだに、利用者がほかのまちへ移っていたら、その答えではまちを開かない（バスの画面）。
  const answerTown = useMemo(() => createAnswerTown(), [])
  const detailFocus = useApplyDetailFocus(answerHistory)
  const scroll = useChatScroll()

  // 回答の途中で「戻る／進む」を押されたら、その回答はもう URL を書かない（戻った先を上書きしない）。
  useEffect(() => {
    window.addEventListener('popstate', answerHistory.suspend)
    return () => window.removeEventListener('popstate', answerHistory.suspend)
  }, [answerHistory])
  // 選択駅の名前（インジケータ表示用）。ドロワーと SWR キャッシュを共有＝追加フェッチなし。
  const { detail: selectedDetail } = useStationDetail(grp)

  const transport = useMemo(() => new DefaultChatTransport<ChatUIMessage>({ api: '/api/chat' }), [])
  const { messages, sendMessage, status, stop, error, setMessages } = useChat<ChatUIMessage>({
    transport,
    onData: (part) => {
      // 戻る／進むで止めた回答は、もう地図を動かさない（利用者が取り消した状態を尊重する）。
      if (!answerHistory.isActive()) return
      // 駅詳細の焦点（聞いたタブ）は図より先に届く。地図が駅を選ぶ前にタブを書いておく。
      if (part.type === 'data-promotions') detailFocus.apply(part.data)
      // data-map はサーバ検証済みだが、クライアントでも safeParse して型を確定＋失敗時は無視（防御的）。
      if (part.type !== 'data-map') return
      const parsed = mapResponseSchema.safeParse(part.data)
      if (parsed.success) applyMapActions(parsed.data, answerHistory, answerTown)
    },
  })

  // 画面幅の区分。図をチャットのどこに出すか（チップ／会話の中）と、キャンバスを開くかを決める。
  const viewport = viewportOf(useIsDesktop(), useIsWide())
  // 回答に図が含まれたらキャンバスへ（広い画面のみ。狭い画面・携帯は会話の中に出す）。
  useCanvasAutoOpen(messages, viewport === 'wide', answerHistory)

  const [input, setInput] = useState('')
  const busy = status === 'submitted' || status === 'streaming'
  // 地図でいま選んでいるもの（最初の画面のボタンとチップが、何について聞くかを決める・261219 §6）。
  const subject = selectionSubjectOf(grp, point !== null)
  // バスの画面で、駅も地点も選んでいないとき（選んでいるあいだは、その場所の話になる）。
  const busScreen = !onBusScreen || subject !== 'none' ? null : busCode === null ? 'nation' : 'town'
  // 最後の質問を送ったときに選んでいたもの。答えのあとの候補はそのときの選択で作られるので、選択が変わったら出さない（§7）。
  const [askedSubject, setAskedSubject] = useState<SelectionSubject>('none')
  // バスの画面で、最後の質問を送ったときに開いていたまち（まちに限らない答えのあとの候補は、このまちのまま出す）。
  const [askedTown, setAskedTown] = useState<string | null>(null)
  const sameTown = !onBusScreen || (answeredTownOf(messages) ?? askedTown) === busCode

  const send = (text: string): void => {
    const trimmed = text.trim()
    if (trimmed.length === 0 || trimmed.length > MAX_INPUT_CHARS || busy) return
    detailFocus.reset() // 新しい回答の焦点は、前の回答と同じでも当て直す
    answerHistory.reset() // 新しい回答は、最初に URL を書くときに履歴を 1 つ積む
    answerTown.asked(busCode)
    setAskedSubject(subject)
    setAskedTown(busCode)
    // 地図で駅を選択中なら、その選択を文脈として同送する（「この駅」等の解決に使う・P8e）。地図で地点を選んでいれば、
    // その地点を送る（「ここ」「この場所」・2026-12・②-2）。
    // 地図の表示範囲も同送する（同じ名前の路線を決める・2026-10-08 L3、「このあたり」・B3）。送る瞬間の値を読む
    // （地図を動かすたびにチャットを描き直さない）。
    const viewport = useMapStore.getState().viewport
    // 町丁目のコードは URL のまま送る（名前を読み終える前の質問でも、町丁目の回にする）。代表点と合うかはサーバが確かめる。
    const bus = onBusScreen ? { municipality: busCode } : null
    void sendMessage({ text: trimmed }, chatBody(grp, radiusM, viewport, point, townCode, bus))
    scroll.scrollToLatest() // 上を読んでいても、送った質問と「考え中」は必ず見せる
    setInput('')
  }

  // 開いたら送る質問（説明用ページの「試す」・`useTryLink.ts`）。回答を待っている間は待たせておき、送れるときに 1 回だけ
  // 受け取って送る。受け取れるのは chatStore で 1 回だけなので、効果が 2 回走っても（開発時の StrictMode）二度は送らない。
  const queuedQuestion = useChatStore((state) => state.queuedQuestion)
  const takeQueuedQuestion = useChatStore((state) => state.takeQueuedQuestion)
  useEffect(() => {
    if (queuedQuestion === null || busy) return
    const question = takeQueuedQuestion()
    if (question !== null) send(question)
  }, [queuedQuestion, busy, takeQueuedQuestion, send])

  const resetMap = (): void => {
    void setGrp(null)
    setPoint(null)
    setHighlightedGrps([])
    if (onBusScreen) openNation()
  }

  const hasMessages = messages.length > 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* ヘッダ */}
      <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
          <span className="text-indigo-600">
            <SparkleIcon />
          </span>
          AI チャット
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={resetMap}
            className="rounded-lg px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
            title="地図の選択・ハイライトを消す"
          >
            地図をリセット
          </button>
          <button
            type="button"
            onClick={() => closeChat(false)}
            aria-label="チャットを閉じる"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
          >
            <svg
              viewBox="0 0 24 24"
              className="size-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {/* スレッド（箱＝scrollRef、伸びる中身＝contentRef。「最新の回答へ」は箱の上に重ねる） */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* 最初の画面と会話は別の箱（key）。会話をクリアして戻った最初の画面も、頭から出る——会話で下まで送った位置を
            持ち越さない（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §18）。 */}
        <div
          key={hasMessages ? 'conversation' : 'first-screen'}
          ref={scroll.scrollRef}
          className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
        >
          <div ref={scroll.contentRef}>
            {!hasMessages ? (
              // 最初の画面：ひとこと＋できること 4 つ（言葉はガイドから・`guide/GuideWelcome.tsx`）。
              // 駅・地点を選んでいれば、ボタンはそれについて聞く（261219 §4.1）。
              // バスの画面では、バスについての質問（`BusWelcome`・2027-01-01・PR-4）。
              <div className="mt-1">
                {busScreen === null ? (
                  <GuideWelcome onPick={send} disabled={busy} subject={subject} />
                ) : (
                  <BusWelcome onPick={send} disabled={busy} town={busTown} />
                )}
              </div>
            ) : (
              <Thread messages={messages} busy={busy} viewport={viewport} />
            )}
            {/* 失敗の理由は**サーバが決めた 1 文をそのまま**出す（以前は 429 以外をすべて
                「応答の取得に失敗しました」で上書きしていた・2026-09-25）。選び方は shared/chat-errors.ts。 */}
            {error !== undefined && (
              <div
                role="alert"
                className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-700 ring-1 ring-amber-200"
              >
                {chatErrorMessageJa(error, typeof navigator === 'undefined' || navigator.onLine)}
              </div>
            )}
          </div>
        </div>
        {!scroll.isAtLatest && <JumpToLatest onClick={scroll.scrollToLatest} />}
      </div>

      {/* サジェスト＋入力 */}
      <div className="space-y-2 border-t border-slate-100 px-3 py-3">
        {/* 現在の対象（地図で選択中の駅・選んだ地点）。以降の「この駅…」「ここ…」がそれを指すことを可視化（P8e・②-2）。 */}
        {grp !== null ? (
          <CurrentSubject>
            <span className="font-semibold">
              {selectedDetail?.station.stationName ?? '選択中の駅'}
            </span>
            駅（{radiusLabel(radiusM)}圏）
          </CurrentSubject>
        ) : point !== null ? (
          <CurrentSubject>
            <span className="font-semibold">
              {town === null ? MAP_POINT_LABEL_JA : townPointLabelJa(town)}
            </span>
          </CurrentSubject>
        ) : (
          busTown !== null && (
            <CurrentSubject>
              <span className="font-semibold">{busTown.nameJa}</span>
            </CurrentSubject>
          )
        )}
        {/* 回答を待つ間も消さない（押せないだけ）。消すとスレッドの枠が伸び縮みし、回答の末尾が隠れる。 */}
        <SuggestionChips
          subject={subject}
          busScreen={busScreen}
          hasMessages={hasMessages}
          answerSuggestions={liveAnswerSuggestions(
            answerSuggestionsOf(messages),
            askedSubject,
            subject,
            sameTown,
          )}
          onPick={send}
          disabled={busy}
          oneRow={viewport === 'phone'}
        />
        {hasMessages && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setMessages([])}
              className="text-xs text-slate-400 transition-colors hover:text-slate-600"
            >
              会話をクリア
            </button>
          </div>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault()
            send(input)
          }}
          className="flex items-end gap-2"
        >
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value.slice(0, MAX_INPUT_CHARS))}
            onKeyDown={(event) => {
              // IME 変換中の Enter（漢字確定など）は送信しない（日本語入力で誤送信を防ぐ）。
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send(input)
              }
            }}
            rows={1}
            placeholder={busScreen === null ? INPUT_PLACEHOLDER_JA : BUS_PLACEHOLDER_JA[busScreen]}
            aria-label="チャット入力"
            className="max-h-32 min-h-[2.5rem] flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
          />
          {busy ? (
            <button
              type="button"
              onClick={stop}
              aria-label="生成を停止"
              className="grid size-10 shrink-0 place-items-center rounded-xl bg-slate-200 text-slate-600 transition-colors hover:bg-slate-300"
            >
              <span className="size-3 rounded-sm bg-slate-600" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={input.trim().length === 0}
              aria-label="送信"
              className="grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white transition-colors hover:bg-indigo-700 disabled:opacity-40"
            >
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M12 19V5M5 12l7-7 7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </form>
      </div>
    </div>
  )
}

/**
 * 携帯のチャット（下のシート）で Esc を押したとき、焦点がシートの外なら閉じない（2026-12-20・
 * `docs/261219_user_feedback_chat_station_bug.md` §18）。シートは地図とヘッダを触れるまま開いていて、ヘッダの検索欄の
 * Esc は候補を閉じるためのもの。チャットまで閉じると会話が消える（携帯のチャットは閉じると中身ごと外れる）。
 * 広い画面のチャットも Esc では閉じない。
 */
function keepOpenUnlessFocusInside(event: KeyboardEvent, sheet: HTMLElement | null): void {
  const target = event.target
  if (sheet === null || !(target instanceof Node) || !sheet.contains(target)) event.preventDefault()
}

/**
 * 携帯のチャットを開いた回数（シートの key・`phoneSheet.ts`）。描くときに決める——開いたのと同じ描画で key が
 * 替わるので、前のシートには open が届かない。効果（useEffect）で決めると、閉じる動きの途中で開き直したとき、
 * 閉じかけの前のシートに 1 度 open が届いてから、新しいシートに替わる（§19.6）。
 */
function useOpenCount(open: boolean): number {
  const [count, setCount] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    setCount(nextOpenCount(count, wasOpen, open))
  }
  return count
}

/**
 * 携帯のチャット（下のシート）。開くたびに作り直す（`ChatPanel` が開いた回数を key にする）ので、いつも上の
 * スナップから出る（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §19）。スナップはこの部品が持つ
 * ——vaul が自分で閉じたあと 500ms で戻すスナップ（半分）は、開き直したあとなら外れた前の部品に届くだけで、
 * 開いたシートは動かない。下げて半分にしたシートは、開いている間は半分のまま。
 */
function PhoneChatSheet({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [snap, setSnap] = useState<number | string | null>(TOP_SNAP)
  const lower = useCallback(() => setSnap(HALF_SNAP), [])
  // Esc で閉じるのは、焦点がこのシートの中にあるときだけ。
  const sheetRef = useRef<HTMLDivElement>(null)

  return (
    <Drawer.Root
      open={open}
      onOpenChange={onOpenChange}
      snapPoints={[HALF_SNAP, TOP_SNAP]}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
      modal={false}
    >
      <Drawer.Portal>
        {/* 高さ 85dvh。上のスナップで全部（入力欄まで）見え、上に地図が覗く。半分のスナップは画面の半分だけ下げる。 */}
        {/* z-20＝浮遊パネルの段。`modal={false}` で上の地図・ヘッダを触れるので、
            駅名検索の候補（ヘッダ＝z-30）がこのシートの前に出る（`MapShell.tsx`）。
            焦点もシートに閉じ込めず、ヘッダと地図を読み上げから外さない——vaul 1.1.2 は `modal` を Radix の Dialog に
            渡さないので、上流の直しをパッチで当てている（`patches/vaul@1.1.2.patch`・261219 §18）。 */}
        <Drawer.Content
          ref={sheetRef}
          onEscapeKeyDown={(event) => keepOpenUnlessFocusInside(event, sheetRef.current)}
          className="fixed inset-x-0 bottom-0 z-20 flex h-[85dvh] flex-col rounded-t-2xl bg-white outline-none"
        >
          <div className="mx-auto mt-3 mb-1 h-1.5 w-10 shrink-0 rounded-full bg-slate-300" />
          <Drawer.Title className="sr-only">AI チャット</Drawer.Title>
          <LowerSheetContext value={lower}>
            <ChatBody />
          </LowerSheetContext>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  )
}

export function ChatPanel() {
  const isDesktop = useIsDesktop()
  const open = useChatStore((state) => state.open)
  const setOpen = useChatStore((state) => state.setOpen)
  const openCount = useOpenCount(open)

  if (isDesktop) {
    return (
      <aside
        // 閉じている間はフォーカスを内部へ入れない（aria-hidden だけでは tab 順から外れないため inert）。
        inert={!open}
        aria-hidden={!open}
        aria-label="AI チャット"
        // 幅は駅詳細ドロワーと共通の定数から（260804・両パネルを同じ幅に揃える）。
        style={{ width: PANEL_WIDTH_CSS }}
        className={cn(
          // z-20＝浮遊パネルの段。ヘッダ（z-30）の駅名検索の候補が前に出る（`MapShell.tsx`）。
          // bottom-9＝下端に地図の出典の帯を空ける（MAP_ATTRIBUTION_STRIP_PX・駅詳細と同値）。
          'absolute top-20 bottom-9 left-3 z-20 flex flex-col overflow-hidden rounded-2xl bg-white/95 shadow-2xl ring-1 ring-slate-200 backdrop-blur transition-[transform,opacity] duration-300 ease-out',
          open ? 'translate-x-0 opacity-100' : 'pointer-events-none -translate-x-[120%] opacity-0',
        )}
      >
        <ChatBody />
      </aside>
    )
  }

  // 開くたびに新しいシート（key）。前に開いていたシートの位置を持ち越さない（`phoneSheet.ts`）。
  return <PhoneChatSheet key={openCount} open={open} onOpenChange={setOpen} />
}
