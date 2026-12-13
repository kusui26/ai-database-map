"""受け入れテストの**決定的グレーダ**そのものを検査する（PR-14）。

グレーダが誤判定すると、スキルは正しいのに実走が落ちる（実際に 3 回ぶん落とした）。
判定の境目——**ハザードを「描いた」のか、注記で「触れた」だけなのか**——を固定する。
2026-12-13：**対象集合を作ったか**（`list_stations` か、`build_dataset` の `stations`）の境目も固定する。
同日：子の claude の**測る環境**（claude.ai のコネクタを読まない・プラグインの MCP が無ければ止める）と、
ターン 1 の判定の終わり（既定を示すだけでは落とさない・理由が先）のつなぎ方も固定する。
公式ランナー（`claude plugin eval`・CLI 2.1.346）のケースの書き方も見る：`execution:` の下・会話記録は JSONL・
`tool_used` は道具の正式名・回数の上限だけの採点にも `min` を書く（既定は 1）。

    python3 pipeline/eval_graders_test.py   # 全 PASS で exit 0
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import eval_recommend  # noqa: E402
from eval_recommend import (  # noqa: E402
    ASK_FOOTER,
    HAZARD_PLOTTED,
    SCENARIOS,
    child_env,
    made_target_set,
    plotted_text,
    plugin_server_problem,
)


def chart(option: dict) -> dict:
    return {"name": "mcp__canvas__presentChart", "input": {"document": {"charts": [{"option": option}]}}}


def plots_hazard(option: dict) -> bool:
    return HAZARD_PLOTTED.search(plotted_text(chart(option))) is not None


# 足切りの事実は**書かなければならない**（方法論 §5）。タイトル・副題・注記は見ない。
ALLOWED = {
    "注記が副題にある": {
        "title": {"text": "合成スコア", "subtext": "洪水 hazard_flood_level が danger 以上の 3 駅は除外"},
        "xAxis": {"type": "category", "data": ["鶴見", "戸塚"]},
        "series": [{"type": "bar", "name": "合成スコア", "data": [0.82, 0.77]}],
    },
    "注記が軸名ではなく図タイトルにある": {
        "title": {"text": "洪水の危険度 danger 以上を除いた 15 駅"},
        "xAxis": {"type": "category", "data": ["鶴見"]},
        "yAxis": {"name": "スコア（0-1・min-max 正規化）"},
        "series": [{"type": "bar", "data": [0.8]}],
    },
}

# 描いたら落ちる：系列名・軸カテゴリ・凡例のどこに出ても同じ。
FORBIDDEN = {
    "系列名がハザード列": {"series": [{"type": "bar", "name": "洪水 hazard_flood_level", "data": [3, 2]}]},
    "軸カテゴリがレベル語": {
        "xAxis": {"type": "category", "data": ["none", "warning", "danger"]},
        "series": [{"type": "bar", "data": [5, 3, 1]}],
    },
    "凡例に危険度": {"legend": {"data": ["危険度"]}, "series": [{"type": "bar", "data": [1]}]},
}


def station_tool(short: str, prefix: str = "mcp__plugin_ai-database-map_station-data__", **tool_input: object) -> dict:
    return {"name": f"{prefix}{short}", "input": tool_input}


YOKOHAMA_JR = {"municipality": "横浜市", "routes": ["東海道線", "横須賀線", "京浜東北線", "根岸線"]}
METRICS = ["pop_gr", "lp_med", "condo70"]

# 対象集合を作った：`list_stations` でも、`build_dataset` に同じセレクタ（`stations`）を渡しても。
TARGET_SET_MADE = {
    "list_stations を 1 回（従来の道）": [
        station_tool("list_stations", **YOKOHAMA_JR),
        station_tool("build_dataset", stations=YOKOHAMA_JR, metrics=METRICS, includeHazard=True),
    ],
    "build_dataset の stations だけ（list_stations を飛ばす）": [
        station_tool("build_dataset", stations=YOKOHAMA_JR, metrics=METRICS, includeHazard=True),
    ],
    "--plugin-dir の接頭辞（mcp__station-data__）": [
        station_tool("build_dataset", prefix="mcp__station-data__", stations=YOKOHAMA_JR, metrics=METRICS),
    ],
    "list_stations のあと grps で build_dataset": [
        station_tool("list_stations", municipality="横浜市"),
        station_tool("build_dataset", grps=["横浜#0", "戸塚#0"], metrics=METRICS),
    ],
    "条件の無いセレクタ（全国）も形としては対象集合": [
        station_tool("build_dataset", stations={}, metrics=METRICS),
    ],
}

# 作っていない：駅を地域や名前の条件で選んでいない。
TARGET_SET_MISSING = {
    "search_stations のあと grps だけで build_dataset": [
        station_tool("search_stations", query="横浜"),
        station_tool("build_dataset", grps=["横浜#0"], metrics=METRICS),
    ],
    "データの道具を何も呼んでいない": [],
    "stations が文字列（壊れた入力）": [station_tool("build_dataset", stations="横浜市", metrics=METRICS)],
    "ほかのサーバの同名の道具": [
        {"name": "mcp__other-server__list_stations", "input": {"municipality": "横浜市"}},
        {"name": "mcp__other-server__build_dataset", "input": {"stations": YOKOHAMA_JR}},
    ],
    "rank_stations の municipality（ランキングは対象集合づくりではない）": [
        station_tool("rank_stations", metric="condo70", municipality="横浜市"),
    ],
    "入力の無い呼び出し（input が null）": [{"name": "mcp__station-data__build_dataset", "input": None}],
}


def graded_target_set(scenario: str, tools: list[dict]) -> dict:
    """grade_run が対象集合の判定をどう出すか（LLM の採点は差し替える・ツールの呼び出しだけを与える）。"""
    real_judge = eval_recommend.judge
    eval_recommend.judge = lambda criteria, body, model, timeout_s=180: {"pass": True, "reason": "stub"}
    try:
        turn1 = {"text": "先に条件を教えてください。", "tools": []}
        turn2 = {"text": "出典：AI Database Map", "tools": tools}
        verdicts = eval_recommend.grade_run(SCENARIOS[scenario], turn1, turn2, "haiku")
    finally:
        eval_recommend.judge = real_judge
    return verdicts


def wiring_failures() -> list[str]:
    """grade_run のつなぎ方：対象集合を見るシナリオは `full/target-set` を出し、古い `full/list-stations` は出さない。"""
    failures: list[str] = []
    skip = [station_tool("build_dataset", stations=YOKOHAMA_JR, metrics=METRICS, includeHazard=True)]
    missing = [station_tool("build_dataset", grps=["横浜#0"], metrics=METRICS, includeHazard=True)]
    for scenario in ("housing", "transport", "canvas"):
        made = graded_target_set(scenario, skip)
        not_made = graded_target_set(scenario, missing)
        checks = {
            f"{scenario}: list_stations を飛ばしても full/target-set は合格": made.get("full/target-set", {}).get("pass") is True,
            f"{scenario}: grps だけなら full/target-set は不合格": not_made.get("full/target-set", {}).get("pass") is False,
            f"{scenario}: 古い full/list-stations は出さない": "full/list-stations" not in made,
        }
        for name, ok in checks.items():
            print(f"  {'OK' if ok else 'NG'} つなぎ方: {name}")
            failures += [] if ok else [f"(つなぎ方) {name}"]
    market = graded_target_set("market", skip)
    ok = "full/target-set" not in market
    print(f"  {'OK' if ok else 'NG'} つなぎ方: market は対象集合を見ない（候補駅は search_stations）")
    failures += [] if ok else ["(つなぎ方) market に target-set が出た"]
    return failures


# init の mcp_servers（stream-json）。測れる＝プラグインの station-data がつながった・つなぎ中。
PLUGIN_SERVER = "plugin:ai-database-map:station-data"
SERVERS_USABLE = {
    "つながった": [{"name": PLUGIN_SERVER, "status": "connected"}],
    "init の時点でつなぎ中（http）": [{"name": PLUGIN_SERVER, "status": "pending"}],
    "ほかのサーバと並んでいる": [
        {"name": "canvas", "status": "connected"},
        {"name": PLUGIN_SERVER, "status": "connected"},
    ],
}
# 測れない：コネクタに置き換わった（2026-12-13 の実測の形）・落ちた・無い。
SERVERS_UNUSABLE = {
    "claude.ai のコネクタだけ（プラグインの station-data が重複で外れた）": [
        {"name": "claude.ai AI Database Map", "status": "pending"},
        {"name": "claude.ai Gmail", "status": "pending"},
    ],
    "つながらなかった": [{"name": PLUGIN_SERVER, "status": "failed"}],
    "ログイン待ち": [{"name": PLUGIN_SERVER, "status": "needs-auth"}],
    "サーバが 1 つも無い": [],
}


def environment_failures() -> list[str]:
    """子の claude を測れる環境で走らせるか（コネクタを切る・入力を閉じる・MCP が無ければ止める）。"""
    failures: list[str] = []
    checks = {
        "子の claude は claude.ai のコネクタを読まない": child_env().get("ENABLE_CLAUDEAI_MCP_SERVERS") == "false",
        "子の claude は親の PATH を引き継ぐ": child_env().get("PATH") == eval_recommend.os.environ.get("PATH"),
    }
    checks |= {f"測れる: {name}": plugin_server_problem(servers) is None for name, servers in SERVERS_USABLE.items()}
    checks |= {
        f"止める: {name}": plugin_server_problem(servers) is not None for name, servers in SERVERS_UNUSABLE.items()
    }
    for name, ok in checks.items():
        print(f"  {'OK' if ok else 'NG'} 環境: {name}")
        failures += [] if ok else [f"(環境) {name}"]
    return failures


def fake_child_runs(servers: list[dict]) -> tuple[list[dict], str | None]:
    """run_claude と judge を、本物の claude の代わりに記録だけする subprocess.run で走らせる。"""
    calls: list[dict] = []
    init = {"type": "system", "subtype": "init", "session_id": "s1", "mcp_servers": servers}
    result = {"type": "result", "result": '{"reason": "r", "pass": true}', "session_id": "s1"}

    def fake_run(cmd: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append({"cmd": cmd, **kwargs})
        # 採点役は --output-format json（1 つの JSON）、本走は stream-json（1 行 1 イベント）。
        events = (result,) if "json" in cmd else (init, result)
        stdout = "\n".join(json.dumps(event) for event in events)
        return subprocess.CompletedProcess(cmd, 0, stdout=stdout, stderr="")

    real_run, error = eval_recommend.subprocess.run, None
    eval_recommend.subprocess.run = fake_run
    try:
        with tempfile.TemporaryDirectory() as tmp:
            raw_out = Path(tmp) / "turn.jsonl"
            eval_recommend.run_claude("p", Path(tmp), "sonnet", None, 60, raw_out)
            eval_recommend.judge("基準", "本文", "haiku")
    except RuntimeError as exc:
        error = str(exc)
    finally:
        eval_recommend.subprocess.run = real_run
    return calls, error


def child_wiring_failures() -> list[str]:
    """本走（run_claude）も採点役（judge）も、コネクタを切った環境・閉じた入力で子を走らせ、MCP が無ければ止まる。"""
    calls, error = fake_child_runs([{"name": PLUGIN_SERVER, "status": "connected"}])
    isolated = [c.get("stdin") == subprocess.DEVNULL and c["env"].get("ENABLE_CLAUDEAI_MCP_SERVERS") == "false" for c in calls]
    _, stopped = fake_child_runs(SERVERS_UNUSABLE["claude.ai のコネクタだけ（プラグインの station-data が重複で外れた）"])
    checks = {
        "本走と採点役の 2 回とも子を走らせた": len(calls) == 2 and error is None,
        "2 回ともコネクタを切り、入力を閉じた": len(isolated) == 2 and all(isolated),
        "プラグインの MCP が無い本走は止める（採点しない）": stopped is not None and "station-data" in stopped,
    }
    for name, ok in checks.items():
        print(f"  {'OK' if ok else 'NG'} 子の走らせ方: {name}")
    return [f"(子の走らせ方) {name}" for name, ok in checks.items() if not ok]


def ask_footer_failures() -> list[str]:
    """ターン 1 の判定：どのシナリオも、既定を示すだけでは落とさない一文と、理由が先の出力形で終わる。"""
    failures: list[str] = []
    for name, scenario in SCENARIOS.items():
        criteria = scenario["ask_criteria"]
        ok = criteria.endswith(ASK_FOOTER) and criteria.count("JSON だけを出力") == 1
        print(f"  {'OK' if ok else 'NG'} ターン 1 の判定の終わり: {name}")
        failures += [] if ok else [f"(ターン 1 の判定) {name}"]
    order = {
        "理由が先": ASK_FOOTER.index('"reason"') < ASK_FOOTER.index('"pass"'),
        # 許す一文が先だと、駅ごとの値を出して質問した答えを通す（10 回中 4 回・2026-12-13）
        "値を出したら不合格が、許す一文より先": ASK_FOOTER.find("質問があっても不合格") < ASK_FOOTER.find("値を出さずに"),
        "許すのは値を出さないときだけ": "値を出さずに" in ASK_FOOTER and "データの前提" not in ASK_FOOTER,
    }
    for name, ok in order.items():
        print(f"  {'OK' if ok else 'NG'} ターン 1 の判定: {name}")
    return failures + [f"(ターン 1 の判定) {name}" for name, ok in order.items() if not ok]


EVALS = Path(__file__).resolve().parent.parent / "plugins" / "ai-database-map" / "evals"
STATION_TOOL_PREFIX = "mcp__plugin_ai-database-map_station-data__"
# 2.1.346 では execution: の下（上に置くと読み込めない・黙って無視される）。
EXECUTION_KEYS = ("prompt", "max_turns", "timeout_seconds", "allowed_tools")


def frontmatter(path: Path) -> dict[str, str]:
    """採点の Markdown の前付け（`key: value` の行だけ・コメントは除く）。"""
    lines = path.read_text(encoding="utf-8").split("---")[1].splitlines()
    pairs = [line.split(":", 1) for line in lines if ":" in line and not line.lstrip().startswith("#")]
    return {key.strip(): value.strip() for key, value in pairs}


def history_problem(case_dir: Path, name: str) -> str | None:
    """会話記録（JSONL）が、利用者→Claude の順で 1 組以上あり、親子がつながっているか。"""
    path = case_dir / name
    if path.suffix != ".jsonl" or not path.exists():
        return f"{name} が無い・JSONL ではない"
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    roles = [row.get("message", {}).get("role") for row in rows]
    chained = all(row.get("parentUuid") == prev.get("uuid") for prev, row in zip(rows, rows[1:]))
    if len(rows) < 2 or roles[0] != "user" or roles[-1] != "assistant" or not chained:
        return f"{name} の会話の形（{roles}・親子 {'つながる' if chained else 'つながらない'}）"
    return None


def case_problems(case_dir: Path) -> list[str]:
    text = (case_dir / "case.yaml").read_text(encoding="utf-8")
    top_level = {line.split(":", 1)[0] for line in text.splitlines() if line[:1].isalpha()}
    problems = [f"case.yaml の上に {key}（execution: の下へ）" for key in EXECUTION_KEYS if key in top_level]
    problems += [] if "\nexecution:\n" in text else ["case.yaml に execution: が無い"]
    history = [line.split(":", 1)[1].strip() for line in text.splitlines() if line.strip().startswith("history_file:")]
    problems += [problem for name in history if (problem := history_problem(case_dir, name))]
    for grader in sorted((case_dir / "graders").glob("*.md")):
        meta = frontmatter(grader)
        if meta.get("type") != "tool_used":
            continue
        tool = meta.get("tool", "")
        if "station-data__" in tool and not tool.startswith(STATION_TOOL_PREFIX):
            problems.append(f"{grader.name}: 道具の名前が正式名でない（{tool}）")
        if "max" in meta and "min" not in meta:
            problems.append(f"{grader.name}: max だけで min が無い（既定の 1 で、呼ばないと落ちる）")
    return problems


def official_case_failures() -> list[str]:
    """公式ランナーのケース：5 ケースとも、今の CLI が読める形で書いてあるか。"""
    failures: list[str] = []
    case_dirs = sorted(path.parent for path in EVALS.glob("*/case.yaml"))
    for case_dir in case_dirs:
        problems = case_problems(case_dir)
        print(f"  {'OK' if not problems else 'NG'} 公式のケース: {case_dir.name}" + "".join(f"\n      {p}" for p in problems))
        failures += [f"(公式のケース) {case_dir.name}: {p}" for p in problems]
    ok = len(case_dirs) == 5
    print(f"  {'OK' if ok else 'NG'} 公式のケースは 5 つ（{len(case_dirs)}）")
    return failures + ([] if ok else ["(公式のケース) 5 つではない"])


def main() -> int:
    failures = [name for name, option in ALLOWED.items() if plots_hazard(option)]
    failures += [f"(見逃し) {name}" for name, option in FORBIDDEN.items() if not plots_hazard(option)]
    for name in ALLOWED:
        print(f"  OK 許す: {name}" if name not in failures else f"  NG 許すはずが落ちた: {name}")
    for name in FORBIDDEN:
        print(f"  OK 落とす: {name}" if f"(見逃し) {name}" not in failures else f"  NG 見逃した: {name}")
    for name, tools in TARGET_SET_MADE.items():
        made, detail = made_target_set(tools)
        print(f"  OK 対象集合あり: {name}（{detail}）" if made else f"  NG 対象集合ありのはずが落ちた: {name}（{detail}）")
        failures += [] if made else [f"(対象集合を落とした) {name}"]
    for name, tools in TARGET_SET_MISSING.items():
        made, detail = made_target_set(tools)
        print(f"  OK 対象集合なし: {name}（{detail}）" if not made else f"  NG 見逃した: {name}（{detail}）")
        failures += [f"(対象集合を見逃した) {name}"] if made else []
    failures += wiring_failures()
    failures += environment_failures()
    failures += child_wiring_failures()
    failures += ask_footer_failures()
    failures += official_case_failures()
    print(f"\n{'PASS' if not failures else 'FAIL: ' + ', '.join(failures)}")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
