// 説明用ページの共有カードは、地図アプリ（ルート）と同じ絵を使う。
// ページが自分の `openGraph`（題・説明文）を持つと、ルートの絵は引き継がれない（2026-12 に実測：og:image が出なかった）ので、
// ここで同じものを出す。絵を変えるときはルートの `src/app/opengraph-image.tsx` を直す。
export { default, alt, size, contentType } from '../opengraph-image'
