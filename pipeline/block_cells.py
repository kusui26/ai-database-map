"""250m のセルの番号（2026-12-23・261222 PR-1）— 行・列の通し番号と、10 桁のメッシュコードの行き来（配列のまとめ計算）。

行は緯度 0 度から北へ（緯度 1 度に 480）、列は経度 100 度から東へ（経度 1 度に 320）数える。地点の表（`mesh_cells_common.GRID_250`）と
同じ数え方。割り方の決まりは `mesh_grid.py`（1 次 320 × 320 → 2 次 40・3 次 4・4 次と 5 次は 2 分の 1 ずつ）。

- **鍵**（key）：行 × 100,000 ＋ 列。1 つの整数で、並べ替え・突き合わせ・隣のセルの計算ができる
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, CELLS_PER_PRIMARY, PRIMARY_LON_ORIGIN_DEG

KEY_STRIDE = 100_000
#: 1 次メッシュの中の、2 次・3 次の 1 辺のセルの数。
CELLS_PER_SECONDARY = CELLS_PER_PRIMARY // 8
CELLS_PER_TERTIARY = CELLS_PER_SECONDARY // 10
CODE_DIGITS = 10
#: 緯度経度の差を m にするときの、1 度の長さ（経度は赤道。緯度に合わせて縮める）。
M_PER_DEG_LON = 111_320.0
M_PER_DEG_LAT = 110_950.0


def keys_of(rows: np.ndarray, cols: np.ndarray) -> np.ndarray:
    """行・列 → 鍵。"""
    return np.asarray(rows, dtype=np.int64) * KEY_STRIDE + np.asarray(cols, dtype=np.int64)


def rows_cols(keys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """鍵 → 行・列。"""
    return keys // KEY_STRIDE, keys % KEY_STRIDE


def centers(keys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """鍵 → セルの中心の経度・緯度。"""
    rows, cols = rows_cols(keys)
    return PRIMARY_LON_ORIGIN_DEG + (cols + 0.5) / CELLS_PER_DEG_LON, (rows + 0.5) / CELLS_PER_DEG_LAT


def _within_primary(digits: list[np.ndarray], axis: int) -> np.ndarray:
    """1 次メッシュの中の行（axis 0）か列（axis 1）。4 次・5 次の番号は南西 1・南東 2・北西 3・北東 4。"""
    halves = [(digit - 1) // 2 if axis == 0 else (digit - 1) % 2 for digit in digits[8:]]
    return digits[4 + axis] * CELLS_PER_SECONDARY + digits[6 + axis] * CELLS_PER_TERTIARY + halves[0] * 2 + halves[1]


def keys_of_codes(codes: pd.Series) -> np.ndarray:
    """10 桁のメッシュコード → 鍵。"""
    text = codes.astype(str)
    if not (text.str.len() == CODE_DIGITS).all():
        raise ValueError(f"250m のメッシュコードは {CODE_DIGITS} 桁")
    digits = [text.str[at].astype(np.int64).to_numpy() for at in range(CODE_DIGITS)]
    rows = (digits[0] * 10 + digits[1]) * CELLS_PER_PRIMARY + _within_primary(digits, 0)
    cols = (digits[2] * 10 + digits[3]) * CELLS_PER_PRIMARY + _within_primary(digits, 1)
    return keys_of(rows, cols)


def codes_of_keys(keys: np.ndarray) -> np.ndarray:
    """鍵 → 10 桁のメッシュコード（`keys_of_codes` の逆）。"""
    rows, cols = rows_cols(np.asarray(keys, dtype=np.int64))
    number = np.zeros(len(rows), dtype=np.int64)
    primary_row, primary_col = rows // CELLS_PER_PRIMARY, cols // CELLS_PER_PRIMARY
    row, col = rows % CELLS_PER_PRIMARY, cols % CELLS_PER_PRIMARY
    for part, width in (
        (primary_row, 100), (primary_col, 100),
        (row // CELLS_PER_SECONDARY, 10), (col // CELLS_PER_SECONDARY, 10),
        (row % CELLS_PER_SECONDARY // CELLS_PER_TERTIARY, 10), (col % CELLS_PER_SECONDARY // CELLS_PER_TERTIARY, 10),
        (row % 4 // 2 * 2 + col % 4 // 2 + 1, 10), (row % 2 * 2 + col % 2 + 1, 10),
    ):
        number = number * width + part
    return np.char.zfill(number.astype(str), CODE_DIGITS)


def with_neighbors(keys: np.ndarray) -> np.ndarray:
    """セルと、その周り 8 つのセルの鍵（重なりを除いて、昇順）。"""
    around = [keys + step_row * KEY_STRIDE + step_col for step_row in (-1, 0, 1) for step_col in (-1, 0, 1)]
    return np.unique(np.concatenate(around))
