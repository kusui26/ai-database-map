"""受け入れテストの**決定的グレーダ**そのものを検査する（PR-14）。

グレーダが誤判定すると、スキルは正しいのに実走が落ちる（実際に 3 回ぶん落とした）。
判定の境目——**ハザードを「描いた」のか、注記で「触れた」だけなのか**——を固定する。
2026-12-13：**対象集合を作ったか**（`list_stations` か、`build_dataset` の `stations`）の境目も固定する。

    python3 pipeline/eval_graders_test.py   # 全 PASS で exit 0
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import eval_recommend  # noqa: E402
from eval_recommend import HAZARD_PLOTTED, SCENARIOS, made_target_set, plotted_text  # noqa: E402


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
    print(f"\n{'PASS' if not failures else 'FAIL: ' + ', '.join(failures)}")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
