"""中古マンションの 70㎡換算（PR-1）の部品を、作り例で確かめる（2026-12-10）。通信も本物のデータも使わない（数秒）。

  1. 四半期と列の読み方（`condo_parse.py`）：通し番号・「2025年第3四半期」・駅までの分（帯の文字）・面積（「2,000㎡以上」）・建築年（「戦前」）
  2. zip の読み方：47 都道府県・21 列の並び・種類と価格情報区分が違えば止める・住まいと事情の印・築年数
  3. 駅への結びつけ（`condo_stations.py`）：そろえ方（丁目の数・字の揺れ・NFKC）・括弧の手がかり（都道府県・市区町村・会社・市営）・
     取引の都道府県と市区町村・そのままの名前が先・副名を外した名前・読み替え・末尾の「駅」・30km の守り・いちばん近い駅
  4. 集計（`condo_aggregate.py`）：対象の境目（30・150㎡・15 分）・窓の端・推移の点の年・10 件／20 件の境目・平均と中央値・増減率
  5. 取得（`fetch_reinfolib.py`）：時期の選択肢の読み方・保存の名前・落とした zip の確かめ方

    python3 pipeline/condo_prices_test.py
"""

from __future__ import annotations

import io
import math
import sys
import tempfile
import zipfile
from collections.abc import Callable
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import condo_aggregate as agg  # noqa: E402
import condo_parse as parse  # noqa: E402
import condo_stations as stations  # noqa: E402
from build_condo_prices import current_output, latest_zip  # noqa: E402
from condo_rules import ENCODING, FLAG_N, HEADER, MIN_N, RAW_DIR  # noqa: E402


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


def raises(call: Callable[[], object], kind: type[BaseException]) -> str:
    """落ちたら文を、落ちなければ空を返す。"""
    try:
        call()
    except kind as error:
        return str(error) or kind.__name__
    return ""


def same(a: float, b: float) -> bool:
    return (math.isnan(a) and math.isnan(b)) or abs(a - b) < 1e-9


# --- 作り例の CSV ------------------------------------------------------------------------------


def csv_row(**values: str) -> dict[str, str]:
    """21 列の行（指定の無い列は空）。既定は東京都の住宅・事情なし・徒歩 5 分・70㎡・5,000 万円・2020 年築・2025 年第 1 四半期。"""
    base = {column: "" for column in HEADER}
    base.update({
        "種類": "中古マンション等", "価格情報区分": "不動産取引価格情報", "市区町村コード": "13101", "都道府県名": "東京都",
        "市区町村名": "千代田区", "最寄駅：名称": "大手町", "最寄駅：距離（分）": "5", "取引価格（総額）": "50000000",
        "面積（㎡）": "70", "建築年": "2020年", "用途": "住宅", "取引時期": "2025年第1四半期",
    })
    base.update(values)
    return base


def csv_bytes(rows: list[dict[str, str]], header: tuple[str, ...] = HEADER) -> bytes:
    frame = pd.DataFrame(rows, columns=list(header)) if rows else pd.DataFrame(columns=list(header))
    return frame.to_csv(index=False).encode(ENCODING)


def zip_bytes(rows: list[dict[str, str]], files: int = 47, header: tuple[str, ...] = HEADER) -> bytes:
    """都道府県ごとの CSV の zip（1 つ目のファイルに `rows`、ほかは見出しだけ）。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for code in range(1, files + 1):
            archive.writestr(f"{code:02d}_Pref_20053_20262.csv", csv_bytes(rows if code == 1 else [], header))
    return buffer.getvalue()


def read(data: bytes) -> pd.DataFrame:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "condo_20053_20262.zip"
        path.write_bytes(data)
        return parse.read_zip(path)


# --- 1. 四半期と列の読み方 ---------------------------------------------------------------------


def quarters_and_columns(checks: Checks) -> None:
    index = parse.quarter_index(2025, 3)
    checks.add((parse.quarter_of(index), parse.quarter_code(index), parse.quarter_label(index)) == ((2025, 3), "20253", "2025年第3四半期"),
               "四半期：通し番号 ⇄（年, 四半期）・「20253」・「2025年第3四半期」")
    checks.add(parse.quarter_index(2026, 1) - parse.quarter_index(2025, 4) == 1, "四半期：年をまたいでも差が 1")
    checks.add(parse.parse_quarter_label("2005年第3四半期") == parse.quarter_index(2005, 3) and parse.parse_quarter_label("2005年第5四半期") is None,
               "四半期：選択肢の文字を読む（第 5 四半期は None）")
    walk = parse.parse_walk(pd.Series(["0", "15", "29", "30分～60分", "1H～1H30", "1H30～2H", "2H～", "", "x"]))
    checks.add(walk.iloc[:7].tolist() == [0, 15, 29, 30, 60, 90, 120] and walk.iloc[7:].isna().all(), "駅までの分：整数・帯は下端・空と知らない文字は NaN",
               str(walk.tolist()))
    numbers = parse.parse_number(pd.Series(["75", "2,000㎡以上", "", "12.5"]))
    checks.add(numbers.iloc[0] == 75 and math.isnan(numbers.iloc[1]) and math.isnan(numbers.iloc[2]) and numbers.iloc[3] == 12.5,
               "数：数字だけを読み、丸めた文字（2,000㎡以上）と空は NaN")
    built = parse.parse_built(pd.Series(["1999年", "戦前", ""]))
    checks.add(built.iloc[0] == 1999 and built.iloc[1:].isna().all(), "建築年：「1999年」は 1999・「戦前」と空は NaN")
    checks.add(bool(raises(lambda: parse.parse_period(pd.Series(["2025年第1四半期", "2025年度"])), parse.CsvShapeError)), "取引時期が読めない行があれば止める")


# --- 2. zip の読み方 ---------------------------------------------------------------------------


def zip_reading(checks: Checks) -> None:
    rows = [
        csv_row(),
        csv_row(**{"価格情報区分": "成約価格情報", "用途": "", "取引時期": "2026年第2四半期", "建築年": "戦前"}),
        csv_row(**{"用途": "事務所", "取引の事情等": "関係者間取引", "建築年": "2026年", "取引時期": "2025年第2四半期"}),
    ]
    raw = read(zip_bytes(rows))
    tidy = parse.tidy(raw)
    checks.add(len(raw) == 3 and tuple(raw.columns) == HEADER, "zip：47 都道府県の CSV を 1 つの表に（cp932・21 列）")
    checks.add(tidy["source"].tolist() == ["torihiki", "seiyaku", "torihiki"], "情報：取引価格情報 → torihiki・成約価格情報 → seiyaku")
    checks.add(tidy["use_ok"].tolist() == [True, True, False], "住まい：取引価格情報は住宅（空も）だけ・成約価格情報は用途が空でも入れる")
    checks.add(tidy["circumstance_ok"].tolist() == [True, True, False], "事情：取引の事情等が空のものだけ")
    checks.add(same(tidy["age_y"].iloc[0], 5.0) and math.isnan(tidy["age_y"].iloc[1]) and same(tidy["age_y"].iloc[2], 0.0),
               "築年数：取引の年 − 建築年（「戦前」は空・取引より後の建築年は 0）", str(tidy["age_y"].tolist()))
    checks.add(same(tidy["unit_yen_m2"].iloc[0], 50_000_000 / 70), "1㎡あたりの価格 ＝ 総額 ÷ 面積")
    bad_header = tuple(column if column != "用途" else "用途（変更）" for column in HEADER)
    checks.add(bool(raises(lambda: read(zip_bytes(rows, header=bad_header)), parse.CsvShapeError)), "列の名前・並びが違えば止める")
    checks.add(bool(raises(lambda: read(zip_bytes(rows, files=46)), parse.CsvShapeError)), "都道府県の CSV が 47 個でなければ止める")
    checks.add(bool(raises(lambda: parse.tidy(read(zip_bytes([csv_row(**{"種類": "宅地(土地)"})]))), parse.CsvShapeError)), "種類が中古マンション等でなければ止める")
    checks.add(bool(raises(lambda: parse.tidy(read(zip_bytes([csv_row(**{"価格情報区分": "売り出し価格"})]))), parse.CsvShapeError)), "知らない価格情報区分なら止める")


# --- 3. 駅への結びつけ -------------------------------------------------------------------------


def station(grp: str, prefecture: str, operators: str, muni: str, muni_name: str, lon: float, lat: float) -> stations.Station:
    return stations.Station(grp, prefecture, operators, muni, muni_name, lon, lat)


def fixture_index() -> stations.StationIndex:
    rows = [
        (station("大宮#0", "京都府", "阪急電鉄", "26106", "京都市下京区", 135.748, 35.003), "大宮"),
        (station("大宮#1", "埼玉県", "東日本旅客鉄道・東武鉄道", "11103", "さいたま市大宮区", 139.624, 35.906), "大宮"),
        (station("住吉#0", "熊本県", "九州旅客鉄道", "43203", "宇土市", 130.66, 32.68), "住吉"),
        (station("住吉#2", "兵庫県", "西日本旅客鉄道・神戸新交通・阪神電気鉄道", "28101", "神戸市東灘区", 135.263, 34.719), "住吉"),
        (station("住吉#4", "東京都", "東京地下鉄・東京都", "13108", "江東区", 139.815, 35.689), "住吉"),
        (station("栄#0", "東京都", "東京都", "13999", "どこか区", 139.70, 35.70), "栄"),
        (station("栄#2", "愛知県", "名古屋市", "23106", "名古屋市中区", 136.908, 35.170), "栄"),
        (station("すすきの#0", "北海道", "札幌市", "01101", "札幌市中央区", 141.353, 43.055), "すすきの"),
        (station("すすきの#9", "北海道", "北海道旅客鉄道", "01101", "札幌市中央区", 141.354, 43.056), "すすきの"),
        (station("諫早#0", "長崎県", "九州旅客鉄道", "42204", "諫早市", 130.050, 32.845), "諫早"),
        (station("諫早（雲仙・島原口）#0", "長崎県", "島原鉄道", "42204", "諫早市", 130.051, 32.846), "諫早（雲仙・島原口）"),
        (station("中町（西町北）#0", "富山県", "富山地方鉄道", "16201", "富山市", 137.213, 36.689), "中町（西町北）"),
        (station("中町#5", "東京都", "東京都", "13999", "どこか区", 139.71, 35.71), "中町"),
        (station("西鉄福岡（天神）#0", "福岡県", "西日本鉄道", "40133", "福岡市中央区", 130.399, 33.589), "西鉄福岡（天神）"),
        (station("本町六丁目#0", "愛媛県", "伊予鉄道", "38201", "松山市", 132.76, 33.85), "本町六丁目"),
        (station("祇園橋#0", "熊本県", "熊本市", "43101", "熊本市中央区", 130.70, 32.80), "祇園橋"),
        (station("難波#0", "大阪府", "大阪市高速電気軌道・南海電気鉄道", "27128", "大阪市中央区", 135.501, 34.665), "難波"),
        (station("東山・おかでんミュージアム#0", "岡山県", "岡山電気軌道", "33101", "岡山市北区", 133.94, 34.66), "東山・おかでんミュージアム"),
        (station("霞ケ関#0", "東京都", "東京地下鉄", "13101", "千代田区", 139.75, 35.67), "霞ヶ関"),
        (station("府中#0", "東京都", "京王電鉄", "13206", "府中市", 139.48, 35.67), "府中"),
        (station("府中#2", "広島県", "西日本旅客鉄道", "34208", "府中市", 133.24, 34.57), "府中"),
        (station("元町#0", "北海道", "甲鉄道", "01101", "札幌市中央区", 141.35, 43.06), "元町"),
        (station("元町#1", "北海道", "乙鉄道", "01202", "函館市", 140.72, 41.77), "元町"),
        (station("学園前#0", "奈良県", "近畿日本鉄道", "29201", "奈良市", 135.75, 34.69), "学園前"),
        (station("学園前#1", "奈良県", "近畿日本鉄道", "29999", "べつの市", 135.80, 34.70), "学園前"),
    ]
    centers = {
        "11103": (139.62, 35.91), "28101": (135.26, 34.72), "23106": (136.90, 35.17), "01101": (141.35, 43.06), "42204": (130.05, 32.85),
        "16201": (137.21, 36.69), "13101": (139.75, 35.68), "13206": (139.48, 35.67), "34208": (133.24, 34.57), "28205": (134.89, 34.34),
        "29201": (135.76, 34.69),
    }
    return stations.StationIndex(rows, centers)


def matching(checks: Checks) -> None:
    checks.add([stations.kanji_number(value) for value in (1, 6, 10, 11, 20, 99)] == ["一", "六", "十", "十一", "二十", "九十九"], "丁目の数：1〜99 を漢数字に")
    checks.add(bool(raises(lambda: stations.kanji_number(0), ValueError)) and bool(raises(lambda: stations.kanji_number(100), ValueError)), "丁目の数：0 と 100 は止める")
    checks.add(stations.normalize("本町６丁目") == "本町六丁目" and stations.normalize("祗園橋") == "祇園橋" and stations.normalize(" 霞ヶ関 ") == "霞ケ関"
               and stations.normalize("三ノ宮（ＪＲ）") == "三ノ宮(JR)", "そろえ方：丁目の数・字の揺れ（祗 → 祇・ヶ → ケ）・NFKC・空白")
    checks.add(stations.split_hint("住吉(JR・六甲ライナー)") == ("住吉", "JR・六甲ライナー") and stations.split_hint("大宮") == ("大宮", ""), "括弧の手がかりを分ける")
    index = fixture_index()

    def grp(name: str, prefecture: str, muni: str) -> tuple[str | None, str]:
        match = stations.resolve(name, prefecture, muni, index)
        return match.grp, match.method

    cases = {
        ("大宮(埼玉)", "埼玉県", "11103"): ("大宮#1", "hint"),
        ("大宮(京都)", "京都府", "26106"): ("大宮#0", "hint"),
        ("住吉(ＪＲ・六甲ライナー)", "兵庫県", "28101"): ("住吉#2", "prefecture"),
        ("住吉(東京)", "東京都", "13108"): ("住吉#4", "hint"),
        ("栄(名古屋)", "愛知県", "23106"): ("栄#2", "hint"),
        ("元町(札幌)", "北海道", "01102"): ("元町#0", "hint"),
        ("すすきの(市電)", "北海道", "01101"): ("すすきの#0", "hint"),
        ("すすきの(ＪＲ)", "北海道", "01101"): ("すすきの#9", "hint"),
        ("諫早", "長崎県", "42204"): ("諫早#0", "full-name"),
        ("中町", "富山県", "16201"): ("中町（西町北）#0", "prefecture"),
        ("西鉄福岡(天神)", "福岡県", "40133"): ("西鉄福岡（天神）#0", "unique"),
        ("本町６丁目", "愛媛県", "38201"): ("本町六丁目#0", "unique"),
        ("祗園橋", "熊本県", "43101"): ("祇園橋#0", "unique"),
        ("なんば(大阪メトロ)", "大阪府", "27128"): ("難波#0", "unique"),
        ("東山・おかでんミュージアム駅", "岡山県", "33101"): ("東山・おかでんミュージアム#0", "unique"),
        ("霞ケ関", "東京都", "13101"): ("霞ケ関#0", "unique"),
        ("府中", "東京都", "13206"): ("府中#0", "prefecture"),
        ("学園前", "奈良県", "29201"): ("学園前#0", "municipality"),
        ("学園前", "奈良県", "29202"): (None, "ambiguous"),
        ("府中", "兵庫県", "28205"): (None, "far"),
        ("江曽島", "栃木県", "09201"): (None, "unknown-name"),
        ("", "東京都", "13101"): (None, "no-station"),
    }
    wrong = {key: got for key, expected in cases.items() if (got := grp(*key)) != expected}
    checks.add(not wrong, f"結びつけ：作り例 {len(cases)} 組（手がかり・都道府県・市区町村・そのままの名前・副名・読み替え・駅・守り）",
               f"違い {wrong}" if wrong else "")
    index.centers["29202"] = (135.79, 34.70)
    checks.add(grp("学園前", "奈良県", "29202") == ("学園前#1", "nearest"), "しぼれないときは市区町村の中心にいちばん近い駅")
    keys = pd.DataFrame({"station_name": ["大宮(埼玉)", "大宮(埼玉)", "諫早"], "prefecture": ["埼玉県", "埼玉県", "長崎県"],
                         "municipality_code": ["11103", "11103", "42204"]})
    table = stations.match_table(keys, index)
    checks.add(len(table) == 2 and table["grp"].tolist() == ["大宮#1", "諫早#0"], "結びつけの表：組ごとに 1 行")


# --- 4. 集計 -----------------------------------------------------------------------------------


def rows_of(grp: str, count: int, source: str = "torihiki", qi: int | None = None, unit: float = 1_000_000.0, **overrides: object) -> pd.DataFrame:
    """駅 `grp` の取引 `count` 件（既定は対象に入る取引）。"""
    base = {
        "grp": grp, "source": source, "qi": qi if qi is not None else parse.quarter_index(2026, 2), "use_ok": True, "circumstance_ok": True,
        "area_m2": 70.0, "walk_min": 5.0, "unit_yen_m2": unit, "age_y": 10.0,
    }
    base.update(overrides)
    frame = pd.DataFrame([base] * count)
    frame["year"] = frame["qi"] // 4
    return frame


def definition(checks: Checks) -> None:
    rows = pd.concat([
        rows_of("a", 1, area_m2=30.0), rows_of("a", 1, area_m2=150.0), rows_of("a", 1, area_m2=25.0), rows_of("a", 1, area_m2=155.0),
        rows_of("a", 1, walk_min=15.0), rows_of("a", 1, walk_min=16.0), rows_of("a", 1, walk_min=np.nan), rows_of("a", 1, walk_min=30.0),
        rows_of("a", 1, use_ok=False), rows_of("a", 1, circumstance_ok=False), rows_of(None, 1), rows_of("a", 1, unit_yen_m2=np.nan),  # type: ignore[arg-type]
    ], ignore_index=True)
    checks.add(agg.in_definition(rows).tolist() == [True, True, False, False, True, False, False, False, False, False, False, False],
               "対象：30・150㎡ は入る／25・155㎡ は外す・15 分は入る／16 分・空・30 分以上は外す・住まいでない・事情・駅なし・価格なしは外す")


def windows(checks: Checks) -> None:
    latest = parse.quarter_index(2026, 2)
    window = agg.window_ending(latest)
    checks.add((window.start, window.end) == (parse.quarter_index(2024, 3), latest), "窓：最新の四半期で終わる 8 四半期（2024 年第 3 〜 2026 年第 2）")
    torihiki = agg.history_windows(latest, "torihiki")
    seiyaku = agg.history_windows(latest, "seiyaku")
    checks.add(min(torihiki) == 2007 and max(torihiki) == 2026 and len(torihiki) == 20, "推移：取引価格情報は 2007〜2026 年の 20 点（2005 年第 3 四半期から）")
    checks.add(sorted(seiyaku) == [2023, 2024, 2025, 2026], "推移：成約価格情報は窓が 2021 年第 1 四半期からかかる 2023〜2026 年")
    checks.add(torihiki[2026] == window and torihiki[2016] == agg.Window(parse.quarter_index(2014, 3), parse.quarter_index(2016, 2)),
               "推移：最後の点 ＝ 今の値の窓・10 年前の点は 2014 年第 3 〜 2016 年第 2")
    q1 = agg.history_windows(parse.quarter_index(2027, 1), "torihiki")
    checks.add(min(q1) == 2008, "推移：最新が第 1 四半期なら、窓が欠ける 2007 年の点は作らない（2008 年から）", f"{min(q1)}〜{max(q1)}")
    rows = pd.concat([rows_of("edge", 1, qi=window.start), rows_of("edge", 1, qi=window.start - 1), rows_of("edge", 1, qi=window.end)], ignore_index=True)
    stats = agg.window_stats(rows, window)
    checks.add(int(stats.loc["edge", "n"]) == 2, "窓の端：始まりと終わりの四半期は入り、その前は入らない")


def thresholds(checks: Checks) -> None:
    latest = parse.quarter_index(2026, 2)
    rows = pd.concat([
        rows_of("n9", MIN_N - 1), rows_of("n10", MIN_N), rows_of("n19", FLAG_N - 1), rows_of("n20", FLAG_N),
        rows_of("mix", 6, unit=1_000_000.0, age_y=10.0), rows_of("mix", 4, source="seiyaku", unit=2_000_000.0, age_y=np.nan, area_m2=50.0),
    ], ignore_index=True)
    current = agg.current_table(rows, latest)
    checks.add(math.isnan(current.loc["n9", "p70_mean_man"]) and pd.isna(current.loc["n9", "lown"]) and int(current.loc["n9", "n"]) == MIN_N - 1,
               f"{MIN_N} 件未満：値も ⚠ も空・件数は残す")
    checks.add(current.loc["n10", "lown"] == 1 and current.loc["n19", "lown"] == 1 and current.loc["n20", "lown"] == 0,
               f"⚠：{MIN_N}〜{FLAG_N - 1} 件は 1・{FLAG_N} 件以上は 0")
    mix = current.loc["mix"]
    expected_mean = (6 * 1_000_000 + 4 * 2_000_000) / 10 * 70 / 10_000
    checks.add(same(mix["p70_mean_man"], expected_mean) and same(mix["p70_median_man"], 1_000_000 * 70 / 10_000),
               "今の値：2 つの情報を合わせた平均 × 70（万円）・中央値", f"{mix['p70_mean_man']}・{mix['p70_median_man']}")
    checks.add(int(mix["n_torihiki"]) == 6 and int(mix["n_seiyaku"]) == 4 and same(mix["age_mean"], 10.0) and same(mix["area_mean"], (6 * 70 + 4 * 50) / 10),
               "今の値：情報ごとの件数・平均築年数は建築年のある取引だけ・平均面積")
    out = current_output(current, pd.DataFrame(columns=["gr_5y", "gr_10y", "gr_15y"]), pd.Index(["n10", "only-history"], name="grp"))
    checks.add(out.set_index("grp").loc["only-history", "n"] == 0 and len(out) == 2, "書き出し：推移にしか出ない駅は 0 件で並べる")


def history_and_growth(checks: Checks) -> None:
    latest = parse.quarter_index(2026, 2)
    q = parse.quarter_index
    rows = pd.concat([
        rows_of("g", 10, qi=q(2026, 1), unit=1_500_000.0), rows_of("g", 10, qi=q(2021, 1), unit=1_000_000.0),
        rows_of("g", 10, qi=q(2016, 1), unit=750_000.0), rows_of("g", 9, qi=q(2011, 1), unit=500_000.0),
        rows_of("g", 12, source="seiyaku", qi=q(2026, 1), unit=1_400_000.0),
        rows_of("s", 3, qi=q(2026, 1)),
    ], ignore_index=True)
    history = agg.history_table(rows, latest)
    line = history[(history["grp"] == "g") & (history["source"] == "torihiki")].set_index("year")
    checks.add(set(line.index) == {2011, 2012, 2016, 2017, 2021, 2022, 2026}, "推移：取引のある窓だけ行を作る（1 件の取引は 2 つの点に入る）", str(sorted(line.index)))
    checks.add(same(line.loc[2026, "p70_mean_man"], 1_500_000 * 70 / 10_000) and math.isnan(line.loc[2011, "p70_mean_man"]) and int(line.loc[2011, "n"]) == 9,
               "推移：点の値と、10 件未満の点は値が空（件数は残す）")
    seiyaku = history[(history["grp"] == "g") & (history["source"] == "seiyaku")]
    checks.add(seiyaku["year"].tolist() == [2026] and int(seiyaku["n"].iloc[0]) == 12, "推移：成約価格情報は別の線")
    growth = agg.growth_table(history, latest)
    checks.add(same(growth.loc["g", "gr_5y"], 50.0) and same(growth.loc["g", "gr_10y"], 100.0) and math.isnan(growth.loc["g", "gr_15y"]),
               "増減率：取引価格情報の線の点の比（5 年 +50%・10 年 +100%）・どちらかが 10 件未満なら空（15 年）")
    checks.add("s" not in growth.index or growth.loc["s"].isna().all(), "増減率：最新の点が 10 件未満の駅は空")


# --- 5. 取得 -----------------------------------------------------------------------------------


class FakeLocator:
    def __init__(self, labels: list[str]) -> None:
        self.labels = labels

    def all_inner_texts(self) -> list[str]:
        return self.labels


class FakePage:
    def __init__(self, labels: list[str]) -> None:
        self.labels = labels

    def locator(self, selector: str) -> FakeLocator:
        return FakeLocator(self.labels)


def fetching(checks: Checks) -> None:
    import fetch_reinfolib as fetch  # Playwright を読むので、ここで（ほかの検査は Playwright なしでも走る）

    labels = ["2026年第2四半期", "2026年第1四半期", "2005年第4四半期", "2005年第3四半期"]
    first, latest = fetch.season_range(FakePage(labels))  # type: ignore[arg-type]
    checks.add((first, latest) == (parse.quarter_index(2005, 3), parse.quarter_index(2026, 2)), "取得：時期の選択肢から最初と最新の四半期")
    checks.add(bool(raises(lambda: fetch.season_range(FakePage(["2026年第2四半期"])), fetch.PageChanged)), "取得：最初の四半期が選べなければ止める（画面が変わった）")
    checks.add(bool(raises(lambda: fetch.season_range(FakePage([])), fetch.PageChanged)), "取得：選択肢が無ければ止める")
    checks.add(fetch.zip_path_of(first, latest) == RAW_DIR / "condo_20053_20262.zip", "取得：保存の名前は condo_<始め>_<終わり>.zip")
    with tempfile.TemporaryDirectory() as folder:
        good = Path(folder) / "good.zip"
        good.write_bytes(zip_bytes([csv_row()]))
        bad = Path(folder) / "bad.zip"
        bad.write_bytes(zip_bytes([csv_row()], files=10))
        checks.add(fetch.check_zip(good) == 47 and bool(raises(lambda: fetch.check_zip(bad), parse.CsvShapeError)), "取得：落とした zip を確かめる（47 個・21 列）")
        aside = fetch.keep_aside(bad)
        checks.add(not bad.exists() and aside.name == "bad.zip.bad" and aside.exists(), "取得：形の違う zip は .zip.bad に移す（次の取得で取得済みと見なさない）")
        for name in ("condo_20053_20254.zip", "condo_20053_20262.zip", "other.zip"):
            (Path(folder) / name).write_bytes(b"PK")
        checks.add(latest_zip(Path(folder)).name == "condo_20053_20262.zip", "作る：いちばん新しい四半期の zip を読む")


def main() -> int:
    checks = Checks()
    quarters_and_columns(checks)
    zip_reading(checks)
    matching(checks)
    definition(checks)
    windows(checks)
    thresholds(checks)
    history_and_growth(checks)
    fetching(checks)
    print(f"\n{checks.total - checks.failed}/{checks.total} PASS")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
