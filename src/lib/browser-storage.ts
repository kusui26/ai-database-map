/**
 * この端末の記憶（`localStorage`）。駅詳細のタブ（`components/detail/detailTab.ts`）と、携帯の初回の案内
 * （`components/guide/hint.ts`）が使う。
 *
 * localStorage はプライベートモードや設定によって、読めない・書けない・触っただけで投げる。使う側はどれも
 * 「記憶なし」に倒す——記憶は便利のためのもので、無くても表示は壊れない。
 */

/** 記憶の置き場（`localStorage` のうち使う部分だけ。テストでは差し替える）。 */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>

/** ブラウザの localStorage（サーバと、使えない端末では null）。参照しただけで投げる端末がある。 */
export function browserStorage(): KeyValueStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}
