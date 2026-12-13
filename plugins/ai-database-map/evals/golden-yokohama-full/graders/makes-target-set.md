---
type: regex
target: trace
pattern: '\\?"name\\?"\s*:\s*\\?"[^"\\]*station-data__list_stations\\?"|\\?"name\\?"\s*:\s*\\?"[^"\\]*station-data__build_dataset\\?".{0,2000}?\\?"stations\\?"\s*:\s*\{'
---

対象集合を作っていること（チェックリスト ⑧・②）：`list_stations` を呼んだか、同じ条件を `build_dataset` の
`stations` に渡したか（同じセレクタで、件数・truncated・0 件の案内も返る——`list_stations` を飛ばしてよい）。
`tool_used` は道具を 1 つしか指定できず、2 枚に分けると「両方」になるので、記録（trace）への正規表現で
「どちらか」を見る。道具の一覧に名前だけ並ぶ行で合わないよう、呼び出しの `"name"` に結びつける。
`.` は改行をまたがない（記録は 1 行 1 メッセージ）ので、`stations` は同じ呼び出しのメッセージの中だけを見る。
