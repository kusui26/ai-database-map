-- 2026-12-13 輸送計画の黄金テスト（プラグイン 0.8.26）：駅の一覧（list_stations）に運営会社（operators）を返させる。
--
-- 乗降客数（pax_*）は駅にある全社・全路線の合計で、会社別・路線別の内訳は持たない。沿線の需要を見るときは、他社と共用の駅を
-- 分けて読む必要があるのに、build_dataset の CSV には会社の情報が無かった。そのためモデルは、乗換駅を見分けようと
-- get_station_detail を 1 駅ずつ呼んでいた（東急東横線の需要分析で 6 回中 5 回・1 回に 5〜9 駅）。そこで新しく分かるのは
-- stations.operators（運営会社名・乗降の多い順・「・」連結）だけで、乗降の値は CSV と同じだった。
--
-- 直し方：一覧の返り値に s.operators を足す（build_dataset と /api/dataset は、一覧の行から CSV の識別列を作る）。返り値の型が
-- 変わるので drop → create → grant（20261008210000 と同じ作法）。引数・絞り込み・並び・件数の上限・設定は以前のまま
-- （20261010230100 の本体に operators の 1 列を足しただけ）。今のアプリは知らない列を読み捨てる（zod の object は既定で
-- 余分なキーを落とす）ので、アプリより先に当てても壊れない。確かめ：`pipeline/golden_list_stations_operators_test.py`。

drop function if exists public.list_stations(
  text[], text, text[], text[], int[], int[],
  double precision, double precision, double precision, double precision,
  double precision, double precision, double precision,
  text[], integer
);

create function public.list_stations(
  prefs text[] default null,
  muni text default null,
  ops text[] default null,
  routes_in text[] default null,
  route_types int[] default null,
  line_cds int[] default null,
  west double precision default null,
  south double precision default null,
  east double precision default null,
  north double precision default null,
  near_lon double precision default null,
  near_lat double precision default null,
  near_radius_m double precision default null,
  grps text[] default null,
  lim integer default 300
)
returns table (
  grp text, station_name text, label text, prefecture text,
  municipality text, municipality_code text,
  lon double precision, lat double precision,
  n_op integer, operators text, pax_latest integer,
  dist_m double precision
)
language sql stable security invoker set search_path = ''
as $$
  select s.grp, s.station_name, s.label, s.prefecture,
         s.municipality, s.municipality_code,
         s.lon, s.lat, s.n_op, s.operators, s.pax_latest,
         public.station_distance_m(s.geom, near_lon, near_lat) as dist_m
  from public.stations_matching_filters(
         prefs, muni, ops, routes_in, route_types, line_cds,
         west, south, east, north, near_lon, near_lat, near_radius_m) s
  where (grps is null or coalesce(array_length(grps, 1), 0) = 0 or s.grp = any (grps))
  order by s.pax_latest desc nulls last, s.grp
  limit least(greatest(coalesce(lim, 300), 1), 2000)
$$;

grant execute on function public.list_stations(
  text[], text, text[], text[], int[], int[],
  double precision, double precision, double precision, double precision,
  double precision, double precision, double precision,
  text[], integer
) to anon, authenticated;
