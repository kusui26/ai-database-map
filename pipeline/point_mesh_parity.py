"""地点の値（関数 `point_mesh_values` の実数）を駅の値と同じ決まりで整数にし、駅の値と比べる（2026-12-08・261208 PR-1）。

計画書 `docs/261208_PLAN_point_area.md` §4.4・§12。駅の代表点から数えた値は、駅の値と同じになるはず——関数が駅の値と
同じ按分をしていることの確かめ。`load_mesh_cells.py`（投入後の確認）と `golden_point_mesh_test.py`（全駅）が使う。

整数にする決まり（駅の値と同じ・地点は半径 1 つだけなので、その半径だけで後処理する。試作で、6 つの半径をまとめた後処理と
同じ一致になることを確かめた）：

- 総数（人口・推計・事業所・従業者）と補う前の年齢不詳：四捨五入（`np.rint`＝偶数への丸め。駅の値と同じ）
- 年齢 4 区分：年ごとに、区分を年齢の順に積んだ累積を四捨五入して差を取る（`age_integers.cumulative_round`・区分の和＝総数）

許す差（計画書 §12）：国勢調査の人口・事業所・従業者は 0（セルの値が整数で、4 バイトでも変わらない）。推計・年齢・年齢不詳は
±1 人（セルの値の小数の端が 4 バイトで丸まり、0.5 人の境目で四捨五入が逆に転ぶことがある）。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from age_integers import cumulative_round
from age_rules import BANDS, CENSUS_YEARS, PROFILE_YEARS
from area_rules import age_key
from mesh_cells_common import AGE_UNKNOWN_COLUMNS, GRID_250, GRID_500, INTEGER_COLUMNS, ROOT, mesh_metric_keys
from station_radii import RADIUS_NAMES

STATION_DATASET_CSV = ROOT / "data" / "derived" / "station_dataset.csv"
STATION_AGE_PROFILES_CSV = ROOT / "data" / "derived" / "station_age_profiles.csv"
#: 4 バイトにしても変わらない値（セルの値が整数）。駅の値と 1 人も違わないこと。
EXACT_KEYS: tuple[str, ...] = INTEGER_COLUMNS
#: 区分を年齢の順に積む年ごとの key（年 → 4 つの key）。
AGE_KEYS_BY_YEAR: dict[int, tuple[str, ...]] = {year: tuple(age_key(band, year) for band in BANDS) for year in PROFILE_YEARS}
#: 四捨五入する総数の key（年齢の区分を除く。年齢不詳を含む）。
TOTAL_KEYS: tuple[str, ...] = (
    *(key for key in mesh_metric_keys(GRID_250) if not any(key in keys for keys in AGE_KEYS_BY_YEAR.values())),
    *mesh_metric_keys(GRID_500),
    *AGE_UNKNOWN_COLUMNS,
)
#: 駅の年齢の表の区分の列（BANDS の順）。
PROFILE_BAND_COLUMNS: tuple[str, ...] = tuple(f"age{band}" for band in BANDS)
#: 許す差（人）。
TOLERANCE_EXACT = 0
TOLERANCE_ROUNDED = 1


def integers(values: Mapping[str, float]) -> dict[str, int]:
    """関数の実数（key → 値）→ 駅の値と同じ決まりの整数（総数は四捨五入・年齢は年ごとに累積の四捨五入）。"""
    out = {key: int(np.rint(values[key])) for key in TOTAL_KEYS}
    for keys in AGE_KEYS_BY_YEAR.values():
        counts = cumulative_round(np.array([values[key] for key in keys], dtype=np.float64))
        out.update({key: int(count) for key, count in zip(keys, counts, strict=True)})
    return out


@dataclass(frozen=True)
class StationValues:
    """駅の値（CSV・本番の DB と同じ値）。`dataset` は grp → 行、`profiles` は (grp, 半径, 年) → 行。"""

    dataset: pd.DataFrame
    profiles: pd.DataFrame

    def expected(self, grp: str, radius_m: int) -> dict[str, int]:
        """駅 grp の半径 radius_m の値（地点の値と同じ key）。"""
        row = self.dataset.loc[grp]
        suffix = RADIUS_NAMES[radius_m]
        out = {key: int(row[f"{key}_{suffix}"]) for key in TOTAL_KEYS if key not in AGE_UNKNOWN_COLUMNS}
        for year, keys in AGE_KEYS_BY_YEAR.items():
            profile = self.profiles.loc[(grp, radius_m, year)]
            out.update({key: int(profile[column]) for key, column in zip(keys, PROFILE_BAND_COLUMNS, strict=True)})
            if year in CENSUS_YEARS:
                out[f"age_unknown_{year}"] = int(profile["age_unknown"])
        return out

    def lon_lat(self, grp: str) -> tuple[float, float]:
        row = self.dataset.loc[grp]
        return float(row["lon"]), float(row["lat"])


def read_station_values(grps: list[str] | None = None) -> StationValues:
    """駅の値の CSV（`station_dataset.csv`・`station_age_profiles.csv`）。`grps` を渡すとその駅だけ。"""
    for path in (STATION_DATASET_CSV, STATION_AGE_PROFILES_CSV):
        if not path.exists():
            raise SystemExit(f"{path.relative_to(ROOT)} がありません")
    columns = ["grp", "lon", "lat", *(f"{key}_{name}" for key in TOTAL_KEYS if key not in AGE_UNKNOWN_COLUMNS
                                      for name in RADIUS_NAMES.values())]
    dataset = pd.read_csv(STATION_DATASET_CSV, usecols=columns).set_index("grp")
    profiles = pd.read_csv(STATION_AGE_PROFILES_CSV)
    if grps is not None:
        dataset = dataset.loc[grps]
        profiles = profiles[profiles["grp"].isin(grps)]
    return StationValues(dataset, profiles.set_index(["grp", "radius_m", "year"]).sort_index())


@dataclass
class Tally:
    """比べた結果：key ごとの差（人）の数え上げと、許す差を超えた例。"""

    compared: int = 0
    differences: dict[str, dict[int, int]] = field(default_factory=dict)
    breaches: list[str] = field(default_factory=list)

    def add(self, label: str, ours: Mapping[str, int], theirs: Mapping[str, int]) -> None:
        for key, want in theirs.items():
            gap = ours[key] - want
            self.compared += 1
            if gap == 0:
                continue
            counter = self.differences.setdefault(key, {})
            counter[gap] = counter.get(gap, 0) + 1
            limit = TOLERANCE_EXACT if key in EXACT_KEYS else TOLERANCE_ROUNDED
            if abs(gap) > limit:
                self.breaches.append(f"{label} {key}：地点 {ours[key]:,}・駅 {want:,}")

    @property
    def mismatched(self) -> int:
        return sum(sum(counter.values()) for counter in self.differences.values())

    def summary(self) -> str:
        exact = self.compared - self.mismatched
        share = exact / self.compared * 100 if self.compared else 0.0
        parts = [f"{exact:,}/{self.compared:,} が一致（{share:.3f}%）"]
        for key, counter in sorted(self.differences.items()):
            parts.append(f"{key} {dict(sorted(counter.items()))}")
        return "・".join(parts)
