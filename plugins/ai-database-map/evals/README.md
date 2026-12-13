# スキル evals（golden シナリオ受け入れテスト）

`docs/260828_research_claude_auth.md` §11 の本丸——「横浜市で中古マンション、おすすめの駅は？」を
実走し、チェックリスト（①好みを先に聞く … ⑧少数回＋ローカル分析）で採点する。

## 実行方法

### A. `claude plugin eval`（公式ランナー）

```bash
cd plugins/ai-database-map
claude plugin eval . --ablation none --mocks off --no-publish --allow-tools Bash Write \
  "mcp__plugin_ai-database-map_station-data__*" "WebFetch(domain:ai-database-map.vercel.app)"
```

ケースはこのディレクトリの公式フォーマット（`case.yaml`＋`graders/*.md`）で書いてある（CLI 2.1.346 で確認）。

- `--mocks off`：station-data（本番の http MCP）を本物のまま使う。既定の `record` は、モックの無いサーバを起動しない
- `--allow-tools`：`Bash`・`Write` と MCP の道具は、ここで渡さないと使えない（ケースの `allowed_tools` では足せない）。
  MCP は `mcp__plugin_<プラグイン>_<サーバ>__*`
- `WebFetch(domain:…)`：`Bash` はサンドボックスで動き、通信できるのはここで渡したドメインだけ。`build_dataset` の
  CSV を落とすのに要る（無いと、17 駅の住まいの本走は CSV を読めずに止まる）
- `--ablation none`：プラグイン無しの腕を走らせない（既定の `with-without` は回数が 2 倍）
- 回数はケースの `runs`（5 か 3）。`--runs N` で上書きできる
- 会話の続きのケースは、ターン 1 を `history.jsonl`（`context.history_file`・会話記録の JSONL）で渡し、
  `execution.prompt` が次のターンになる。記録は 1 行 1 メッセージ（利用者→Claude・`parentUuid` で親子をつなぐ）。
  書き換えるときは `message` の本文だけを変える（形は `python3 pipeline/eval_graders_test.py` が確かめる）
- `golden-yokohama-canvas` はプレゼンタ（`presentChart` など）を持つホストでしか成立しない。公式ランナーでは
  プレゼンタの 3 つの採点が通らない（ほかの 2 つは通る）ので、B の `--scenario canvas` を使う
- 採点の `tool_used` は道具の正式名（`mcp__plugin_ai-database-map_station-data__build_dataset`）で書く。
  「呼ばない」は `min: 0` と `max: 0` の両方（`min` の既定は 1）

### B. ローカルランナー（同じ判定基準・Canvas のスタブとローカルサーバへの向け替えはこちら）

```bash
python3 pipeline/eval_recommend.py --runs 5
# デプロイ前の変更を試すときはローカルサーバへ向ける:
#   npm run build && PORT=3120 npm start &
#   python3 pipeline/eval_recommend.py --runs 5 --mcp-url http://localhost:3120/api/mcp
```

`claude -p --plugin-dir plugins/ai-database-map` で**同じ 2 ターン会話**を実走し、
同じ決定的グレーダ＋LLM 判定（haiku）で採点する（結果は scratch へ・リポジトリを汚さない）。
子の claude は **claude.ai のコネクタを読まない**（`ENABLE_CLAUDEAI_MCP_SERVERS=false`）。claude.ai に同じ本番 URL の
「AI Database Map」をつないでいると、プラグインの station-data が重複として外れ、道具の名前が変わって採点が数えられない
（2026-12-13）。プラグインの station-data が使えない回は、採点せずに止める。
どちらのランナーも **5 回中 5 回合格**が受け入れ条件（§11）。

## ケース（3 ユースケース＝CLAUDE.md §1 の想定ユーザー ＋ 母艦）

- `golden-yokohama-ask/` … 住宅購入・ターン 1：**データツールを呼ぶ前に**好み（予算/資産・
  通勤・災害の許容度）を聞くか（チェックリスト ①）
- `golden-yokohama-full/` … 住宅購入・本走：対象集合 → `build_dataset`
  （`includeHazard: true`）→ ローカル分析 → 上位 5 駅＋限界・出典（②〜⑧・runs 5）
- `golden-toyoko-demand/` … 輸送計画（東急東横線）：ダイヤ・断面・混雑を「持っていない」と
  明言しつつ、回復×将来で駅を分類できるか（runs 3）
- `golden-cafe-market/` … 出店・商圏（カフェ 3 駅・500m）：按分推計・コロナ影響年・
  proxy（昼間/競合/賃料）を明示して比較できるか（runs 3）

- `golden-yokohama-canvas/` … **母艦（Canvas）版**（PR-14）：図を出せる環境で、
  フォームで要件を聞き → `build_dataset` 1 回 → ローカル分析 → `presentChart` →
  `render_map` → 保存 → `presentHtml` → `presentDocument` に結論・限界・出典、まで通すか（runs 3）

ローカルランナーは `--scenario housing|transport|market|canvas` で同じ 4 本を実走する。

### 母艦（Canvas）版の走らせ方

MulmoTerminal / MulmoClaude はヘッドレスで動かせないので、**プレゼンタだけを模した
stdio MCP**（`pipeline/canvas_stub_mcp.mjs`）を `--mcp-config` で差し込んで実走する。
スタブは何も描かないが、**同じ名前・同じ引数**のツールなので「何をどの順で、どんな引数で
呼んだか」は stream-json に残り、そこで採点できる。

```bash
python3 pipeline/eval_recommend.py --scenario canvas --runs 3
```

決定的に見るのは：ターン1 で `presentForm` を出したか／`presentChart`・`render_map`・
`presentHtml`（**path で**・`html` に貼り直していない）・`presentDocument`（`title` 必須・
`filenamePrefix` つき＝後から探せる）を呼んだか／**ハザードをチャートにしていない**か。
文章の判定には `presentDocument` の本文も含める（結論がそちらにあるため）。

スタブのスキーマは**実機の定義に合わせてある**（`@mulmoclaude/chart-plugin` /
`form-plugin` / `html-plugin` / `markdown-plugin` の `TOOL_DEFINITION`——`required` と
プロパティの説明文まで）。緩めると、母艦で弾かれる形の呼び方を見逃す。

「ハザードをチャートにしない」は、**描かれる次元**（系列・dataset・軸・凡例）だけを見る。
タイトル・副題・注記に「洪水 danger 以上は除外」と書くのは**要求されている**ことなので、
そこを数えると正しい応答を落とす（実際に 3 回落とした）。境目は
`python3 pipeline/eval_graders_test.py` で固定してある。

## 注意

- 実走はログイン中のアカウントのサブスクリプション枠を消費する
- MCP はプラグイン既定＝本番（`https://ai-database-map.vercel.app/api/mcp`）
- `results*/` は生成物（コミットしない）
