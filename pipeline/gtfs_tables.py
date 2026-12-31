"""GTFS の zip の読み方（2026-12-27・PR-1 データ）。文字のまま読み、暦（どの日にどの便が走るか）を引けるようにする。

配られている zip には、フォルダの中に表がある・BOM が付く・見出しに空白がある・無い列や無い表がある、がどれも混ざっている。
ここで 1 つの読み方にそろえ、あとの集計（`gtfs_counts.py`）は形の違いを気にしない。
"""

from __future__ import annotations

import io
import zipfile
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

WEEKDAY_COLUMNS: tuple[str, ...] = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
#: 便を数えるのに要る表。どちらかが無ければ使えない。予約制の交通（GTFS-Flex）は、乗り場だけを見る。
REQUIRED_TABLES: tuple[str, ...] = ("stops.txt", "stop_times.txt")
STOPS_ONLY: tuple[str, ...] = ("stops.txt",)
ENCODINGS: tuple[str, ...] = ("utf-8-sig", "cp932")
#: `calendar_dates.txt` の印（その日だけ走る・その日は走らない）。
ADDED, REMOVED = "1", "2"


class FeedError(ValueError):
    """zip が GTFS として読めない（zip でない・要る表が無い・便の走る日が無い）。"""


# --- 表を読む ----------------------------------------------------------------------------------


def member_name(archive: zipfile.ZipFile, name: str) -> str | None:
    """表の、zip の中の名前。フォルダの中にあってもよく、`.csv` で配っているものもある（つくば市）。無ければ None。"""
    wanted = (name, name.replace(".txt", ".csv"))
    return next((member for member in archive.namelist() if member.split("/")[-1] in wanted), None)


def decode(payload: bytes, label: str) -> str:
    """表の文字。GTFS は UTF-8 と決まっているが、Shift_JIS で配っているものもある。"""
    for encoding in ENCODINGS:
        try:
            return payload.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise FeedError(f"{label} の文字が読めない")


def separator(text: str) -> str:
    """表の区切り。GTFS はカンマと決まっているが、タブで配っているものもあるので、見出しの行で見分ける。"""
    head = text.split("\n", 1)[0]
    return "\t" if head.count("\t") > head.count(",") else ","


def read_table(archive: zipfile.ZipFile, name: str, columns: Sequence[str]) -> pd.DataFrame | None:
    """表 1 つを、ほしい列だけ文字のまま読む。無い列は空の文字で足す。表が無いか、中身が空なら None。"""
    member = member_name(archive, name)
    if member is None:
        return None
    text = decode(archive.read(member), name)
    try:
        table = pd.read_csv(io.StringIO(text), sep=separator(text), dtype=str, keep_default_na=False, skipinitialspace=True, index_col=False)
    except pd.errors.EmptyDataError:
        return None
    except pd.errors.ParserError as error:
        raise FeedError(f"{name} の行の形がそろっていない") from error
    table.columns = [column.strip() for column in table.columns]
    missing = {column: "" for column in columns if column not in table}
    return table.assign(**missing)[list(columns)]


def open_archive(path: Path, required: Sequence[str] = REQUIRED_TABLES) -> zipfile.ZipFile:
    """zip を開き、要る表があるかを見る（配信の都合で、HTML の「見つかりません」が落ちてくることがある）。"""
    try:
        archive = zipfile.ZipFile(path)
    except zipfile.BadZipFile as error:
        raise FeedError("zip ではない") from error
    missing = [name for name in required if member_name(archive, name) is None]
    if missing:
        archive.close()
        raise FeedError(f"表が無い: {'・'.join(missing)}")
    return archive


# --- 暦 ----------------------------------------------------------------------------------------


def parse_day(text: str) -> date | None:
    """「20270113」→ 日付。形が違えば None。"""
    if len(text) != 8 or not text.isdigit():
        return None
    try:
        return date(int(text[:4]), int(text[4:6]), int(text[6:8]))
    except ValueError:
        return None


@dataclass(frozen=True)
class Calendar:
    """どの日に、どの `service_id` が走るか。曜日の表（`calendar.txt`）と、日ごとの例外（`calendar_dates.txt`）から引く。"""

    weekly: pd.DataFrame
    exceptions: pd.DataFrame

    @staticmethod
    def read(archive: zipfile.ZipFile) -> Calendar:
        weekly_columns = ["service_id", "start_date", "end_date", *WEEKDAY_COLUMNS]
        exception_columns = ["service_id", "date", "exception_type"]
        weekly = read_table(archive, "calendar.txt", weekly_columns)
        exceptions = read_table(archive, "calendar_dates.txt", exception_columns)
        return Calendar(
            weekly if weekly is not None else pd.DataFrame(columns=weekly_columns, dtype=str),
            exceptions if exceptions is not None else pd.DataFrame(columns=exception_columns, dtype=str),
        )

    def active(self, day: date) -> frozenset[str]:
        """その日に走る `service_id`。"""
        text = f"{day:%Y%m%d}"
        weekly = self.weekly
        by_week = weekly[(weekly[WEEKDAY_COLUMNS[day.weekday()]] == "1") & (weekly["start_date"] <= text) & (weekly["end_date"] >= text)]
        on_day = self.exceptions[self.exceptions["date"] == text]
        added = set(on_day.loc[on_day["exception_type"] == ADDED, "service_id"])
        removed = set(on_day.loc[on_day["exception_type"] == REMOVED, "service_id"])
        return frozenset((set(by_week["service_id"]) | added) - removed)

    def span(self) -> tuple[date, date] | None:
        """時刻表の有効期間：曜日の表の期間。曜日の表が無ければ、「その日だけ走る」日のはじめと終わり。1 日も無ければ None。

        曜日の表が 3 月で終わっているのに、祝日の便や運休の日だけ、その先まで書いてあるフィードがある。
        """
        added = self.exceptions.loc[self.exceptions["exception_type"] == ADDED, "date"]
        for texts in ([*self.weekly["start_date"], *self.weekly["end_date"]], added):
            days = [day for text in set(texts) if (day := parse_day(text)) is not None]
            if days:
                return min(days), max(days)
        return None


def days_between(start: date, end: date) -> list[date]:
    """はじめから終わりまでの日（両端を含む）。"""
    return [start + timedelta(offset) for offset in range((end - start).days + 1)]
