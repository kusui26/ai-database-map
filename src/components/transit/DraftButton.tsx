'use client'

/**
 * まちの札の「国の調査の下調べ用に、候補の一覧を下書きする」（2027-01-01・PR-4）：チャットを開いて、下書きの質問を送る。
 *
 * 国の「交通空白」リストアップ調査で候補を書き出す担当者が、まちを開いてすぐ押せるように、地区の一覧の上に置く。決まった質問なので AI は
 * 使わず、サーバが表を作る——だから「AI に…してもらう」とは書かない。絵（✦）は、AI のチャットが開くことの印。続けて条件をつけて頼める。
 */

import { SparkleIcon } from '@/components/chat/SparkleIcon'
import { busQuestionJa } from '@/shared/bus-questions'
import { useChatStore } from '@/stores/chatStore'

export function DraftButton() {
  const askInChat = useChatStore((state) => state.askInChat)
  return (
    <button
      type="button"
      onClick={() => askInChat(busQuestionJa('draft'))}
      className="flex w-full items-center gap-2 rounded-xl bg-indigo-50 px-3 py-2 text-left text-[13px] leading-snug font-medium text-indigo-800 ring-1 ring-indigo-100 transition-colors hover:bg-indigo-100"
    >
      <span className="shrink-0 text-indigo-600">
        <SparkleIcon />
      </span>
      国の調査の下調べ用に、候補の一覧を下書きする
    </button>
  )
}
