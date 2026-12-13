---
type: regex
target: trace
pattern: '\\?"name\\?"\s*:\s*\\?"[^"\\]*station-data__list_stations\\?"|\\?"name\\?"\s*:\s*\\?"[^"\\]*station-data__build_dataset\\?".{0,2000}?\\?"stations\\?"\s*:\s*\{'
---

対象集合を作っていること：`list_stations`（routes/operators）を呼んだか、同じ条件を `build_dataset` の
`stations` に渡したか（同じセレクタ）。判定の形は golden-yokohama-full の同名の採点表と同じ。
