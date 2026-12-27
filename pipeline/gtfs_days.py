"""本数を数える日の選び方（2026-12-27・PR-1 データ）：ふつうの平日 5 日と、ふつうの土曜・日曜。

- **平日**：期間（`transit_rules.WINDOW`）の中で、いちばん多く繰り返す形の週（月〜金に同じ便が走る）。同じ回数なら、便の多い形。祝日のある週は、
  便が減っても（土日のほうが便の多い路線では）増えても選ばれない。1 日だけで数えると、週に数日しか走らない路線が落ちるので、5 日の平均にする
- **土曜・日曜**：期間の中の土曜（日曜）を便の少ない順に並べた、まん中の日。催しの臨時便や、月に 1 度だけの便に引きずられない
- 有効期間が期間に重ならないフィードは、終わり（始まり）に近い 8 週から選ぶ。月〜金がそろう週が無いほど短ければ、曜日ごとに選ぶ
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta

from gtfs_tables import Calendar, FeedError, days_between
from transit_rules import FALLBACK_DAYS

MONDAY, SATURDAY, SUNDAY = 0, 5, 6
WEEKDAYS = 5


@dataclass(frozen=True)
class TypicalDays:
    """ふつうの平日 5 日（月〜金の順）と、土曜・日曜。`basis` は、期間の中（window）・前（past）・後（future）のどこから選んだか。"""

    weekdays: tuple[date, ...]
    saturday: date | None
    sunday: date | None
    basis: str

    @property
    def slots(self) -> tuple[date | None, ...]:
        """月〜金・土・日の 7 つ。"""
        return (*self.weekdays, self.saturday, self.sunday)


def period(span: tuple[date, date], window: tuple[date, date]) -> tuple[date, date, str]:
    """数える期間：有効期間と `window` の重なり。重ならなければ、`window` に近い側の `FALLBACK_DAYS` 日。"""
    start, end = max(span[0], window[0]), min(span[1], window[1])
    if start <= end:
        return start, end, "window"
    if span[1] < window[0]:
        return max(span[0], span[1] - timedelta(FALLBACK_DAYS)), span[1], "past"
    return span[0], min(span[1], span[0] + timedelta(FALLBACK_DAYS)), "future"


def typical_week(days: list[date], services: Mapping[date, frozenset[str]], load: Callable[[date], float]) -> tuple[date, ...] | None:
    """月〜金が全部入っている週のうち、いちばん多く繰り返す形の週。同じ回数なら便の多い形、その中のはじめの週。そういう週が無ければ None。"""
    known = set(days)
    weeks = [tuple(day + timedelta(k) for k in range(WEEKDAYS)) for day in days if day.weekday() == MONDAY]
    shapes = {week: tuple(services[day] for day in week) for week in weeks if known.issuperset(week)}
    times = Counter(shapes.values())
    return max(shapes, key=lambda week: (times[shapes[week]], sum(load(day) for day in week)), default=None)


def weekday_by_weekday(days: list[date], load: Callable[[date], float]) -> tuple[date, ...] | None:
    """曜日ごとの、まん中の日。期間に無い曜日は、ほかの曜日のいちばん便の多い日で代える。平日が 1 日も無ければ None。"""
    working = [day for day in days if day.weekday() < WEEKDAYS]
    if not working:
        return None
    busiest = max(working, key=load)
    return tuple(median_day(working, k, load) or busiest for k in range(WEEKDAYS))


def median_day(days: list[date], weekday: int, load: Callable[[date], float]) -> date | None:
    """その曜日の日を便の少ない順に並べた、まん中の日。その曜日が無ければ None（本数は「分からない」になる）。"""
    ordered = sorted((day for day in days if day.weekday() == weekday), key=load)
    return ordered[len(ordered) // 2] if ordered else None


def pick_days(calendar: Calendar, trips_by_service: Mapping[str, float], window: tuple[date, date]) -> TypicalDays:
    """フィードの暦と、`service_id` ごとの便の数から、数える日を選ぶ。"""
    span = calendar.span()
    if span is None:
        raise FeedError("暦に日が無い")
    start, end, basis = period(span, window)
    days = days_between(start, end)
    services = {day: calendar.active(day).intersection(trips_by_service) for day in days}
    loads = {day: sum(trips_by_service[service] for service in active) for day, active in services.items()}
    weekdays = typical_week(days, services, loads.__getitem__) or weekday_by_weekday(days, loads.__getitem__)
    if weekdays is None:
        raise FeedError("平日が 1 日も無い")
    return TypicalDays(weekdays, median_day(days, SATURDAY, loads.__getitem__), median_day(days, SUNDAY, loads.__getitem__), basis)
