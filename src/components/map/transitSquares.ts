'use client'

/**
 * 全国の四角を、ズームに合わせた細かさで描く（2026-12-31・PR-3）。粗い 1 枚から始め、寄ったときに細かいものを読む。細かいほうが
 * 描けるまでは粗いほうを出しておく（切り替わりで地図が白くならない）。
 */

import type maplibregl from 'maplibre-gl'
import { SQUARE_LEVELS, type SquareLevel } from '@/shared/transit-map'
import { loadSquares } from './transitData'
import { squareFeatures } from './transitFeatures'
import { setTransitData, squareLayerId } from './transitSource'

/** 次の細かさの四角を、これだけ手前のズームから読み始める。 */
const PREFETCH_ZOOM = 0.8

/** このズームで要る細かさ（粗い順・まだ描かないものも、近ければ入れる）。 */
export function levelsFor(zoom: number): readonly SquareLevel[] {
  return SQUARE_LEVELS.filter(({ minZoom }) => zoom >= minZoom - PREFETCH_ZOOM)
}

/** 四角を描き始める。返り値を呼ぶと、やめる。 */
export function drawSquares(map: maplibregl.Map): () => void {
  const asked = new Set<SquareLevel>()
  let stopped = false

  /** 細かいほうが描けたら、粗いほうの出番を、その手前までにする。 */
  const retire = (coarser: SquareLevel, finer: SquareLevel): void => {
    map.once('idle', () => {
      if (stopped) return
      map.setLayerZoomRange(squareLayerId(coarser), coarser.minZoom, finer.minZoom)
    })
  }
  const draw = async (level: SquareLevel): Promise<void> => {
    const squares = await loadSquares(level)
    if (stopped) return
    setTransitData(map, squareLayerId(level), squareFeatures(squares))
    const coarser = SQUARE_LEVELS[SQUARE_LEVELS.indexOf(level) - 1]
    if (coarser !== undefined) retire(coarser, level)
  }
  const askMissing = (): void => {
    for (const level of levelsFor(map.getZoom())) {
      if (asked.has(level)) continue
      asked.add(level)
      draw(level).catch((error: unknown) => {
        // 何度か試して取れなければ（`transitData.ts`）、次に地図を動かしたときに取り直す（粗いほうは出たまま）。
        asked.delete(level)
        console.error(`全国の四角を地図に描けませんでした（${level.path}）`, error)
      })
    }
  }

  askMissing()
  map.on('moveend', askMissing)
  map.on('zoom', askMissing)
  return () => {
    stopped = true
    map.off('moveend', askMissing)
    map.off('zoom', askMissing)
  }
}
