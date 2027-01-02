'use client'

/**
 * 少しのあいだだけ出す値（「コピーしました」「印刷できません」・2027-01-01）。`show` で出し、時間が過ぎると null に戻る。続けて `show` すると、
 * そこから数え直す。
 */

import { useCallback, useEffect, useState } from 'react'

export function useBriefly<T>(durationMs: number): readonly [T | null, (value: T) => void] {
  // 同じ値を続けて出しても数え直すように、値を包んで別の物にする。
  const [shown, setShown] = useState<{ readonly value: T } | null>(null)
  useEffect(() => {
    if (shown === null) return
    const timer = setTimeout(() => setShown(null), durationMs)
    return () => clearTimeout(timer)
  }, [shown, durationMs])
  const show = useCallback((value: T) => setShown({ value }), [])
  return [shown === null ? null : shown.value, show]
}
