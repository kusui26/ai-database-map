-- 261222 人口を 2025 年に更新する PR-2 — 地点のまわりを数える表と関数に、2025 年の人口を足す
-- （docs/261222_PLAN_population_2025_update.md §7.3 の ①）。
--
-- 国の 2025 年の 250m メッシュはまだ公表されていないので、基本単位区の 2025 年の人口を割り振ったセル（pipeline/build_pop_2025.py・
-- docs/population_mesh.md §13）を、駅・沿線・地点で同じように使う。国のメッシュが出たら、同じ列の値を入れ替える。
--
-- 設計上の要点：
--  ・列は表のいちばん後ろに足す（pipeline/mesh_cells_common.py の並びも同じ）。既定値の無い列なので表は書き換わらず、一瞬で終わる
--  ・値は pipeline/load_mesh_cells.py が入れる（2025 年にだけ人のいる約 4,000 のセルの行も足す）。入れるまでは空＝関数は 0 を返す
--  ・関数は引数も返り値の形も同じで、values に pop_2025 が増えるだけ。前のアプリは知らない key を読み飛ばすので、アプリより先に当てる
--    （新しいアプリは、区域の指標が 1 つでも欠けるとエラーで止まる・src/domain/area-summary/point-values.ts）
--  ・cells_250 は、前と同じく「2020 年までの国勢調査か R6 の推計のあるセル」の数。2025 年にだけ人のいるセル（新しい住宅地・晴海など）は
--    数えない——数えると、推計も年齢も無い所を「2050年 0 人」と言ってしまう（無いことと 0 人は違う）
--  ・権限（anon・authenticated の実行）は create or replace で引き継がれる

-- 1) 250m のセルの 2025 年の人口。ほかの年と違い、割り振った値なので小数。
alter table public.mesh_cells_250 add column pop_2025 real;

comment on table public.mesh_cells_250 is
  '250m のセルの値（国勢調査 2015・2020 年の人口と年齢 4 区分・補う前の年齢不詳、R6 の推計の総数 2020〜2070 年と年齢 4 区分 2025〜2050 年、2025 年の人口）。駅の値と同じセル。読むのは point_mesh_values。';
comment on column public.mesh_cells_250.pop_2025 is
  '2025 年の人口（国のメッシュが出るまで、国勢調査の基本単位区の人口を割り振った値・小数・pipeline/build_pop_2025.py）。';

-- 2) 地点（経度・緯度・JGD2011）から半径 in_radius_m の円の値。
--    返り値 {"cells_250": 円にかかる 250m のセルの数（2020 年までの国勢調査か R6 のあるもの）, "cells_500": 同じく 500m,
--    "values": {"pop_2020": 実数, …}}。values の key は表の値の列（54）と同じ。円にかかるセルが無い列は 0。人の住むセルが 1 つも
--    無い（海・山の中）なら cells_250 も pop_2025 も 0。cells_250 が 0 で pop_2025 だけあれば、2020 年より後に人が住んだ所。
--    plpgsql にするのは入力の確かめのため（範囲の外・空・NaN は 22023 のエラー＝PostgREST は 400）。
--    jsonb は関数の中で作る（extra_float_digits = 3）。PostgREST の接続の設定（0）のまま書き出すと、実数が有効 15 桁に丸まる。
create or replace function public.point_mesh_values(
  in_lon      double precision,
  in_lat      double precision,
  in_radius_m double precision
)
returns jsonb
language plpgsql stable security invoker
set search_path = '' set extra_float_digits = 3
as $$
declare
  center   extensions.geometry;  -- 地点（正積図法）
  circle   extensions.geometry;  -- 半径の円（32 分割＝128 角形・駅の値と同じ）
  x0       double precision;
  y0       double precision;
  g250     public.mesh_grids;
  g500     public.mesh_grids;
  reach250 extensions.geometry;  -- 候補の範囲（経度緯度）：中心から R ＋ H の円を含む 128 角形
  reach500 extensions.geometry;
  result   jsonb;
begin
  if not coalesce(in_lon between 122 and 154 and in_lat between 20 and 46, false) then
    raise exception '地点は日本の範囲で指定してください（経度 122〜154・緯度 20〜46。受け取った値：%, %）', in_lon, in_lat
      using errcode = '22023';
  end if;
  if not coalesce(in_radius_m between 100 and 20000, false) then
    raise exception '半径は 100〜20,000 m で指定してください（受け取った値：%）', in_radius_m
      using errcode = '22023';
  end if;
  select * into g250 from public.mesh_grids where cell_m = 250;
  select * into g500 from public.mesh_grids where cell_m = 500;
  if g250.cell_m is null or g500.cell_m is null then
    raise exception 'メッシュの格子の決まり（mesh_grids）が入っていない（pipeline/load_mesh_cells.py の前）'
      using errcode = '55000';
  end if;

  center := extensions.ST_Transform(extensions.ST_SetSRID(extensions.ST_MakePoint(in_lon, in_lat), 6668), 990001);
  circle := extensions.ST_Buffer(center, in_radius_m, 'quad_segs=32');
  x0 := extensions.ST_X(center);
  y0 := extensions.ST_Y(center);
  -- 重心が R ＋ H 以内のセルを漏らさない範囲：128 角形の頂点は円の上にあり辺は内側に入るので、半径を cos(π/128) で割って
  -- 円を含む 128 角形にし、1m 足す。経度緯度に戻した外枠の行・列が候補（行・列の主キーで引く）。
  reach250 := extensions.ST_Transform(
    extensions.ST_Buffer(center, (in_radius_m + g250.margin_m) / cos(pi() / 128) + 1, 'quad_segs=32'), 6668);
  reach500 := extensions.ST_Transform(
    extensions.ST_Buffer(center, (in_radius_m + g500.margin_m) / cos(pi() / 128) + 1, 'quad_segs=32'), 6668);

  -- 重なりの割合は、セルごとに 1 回だけ計算する（offset 0 で副問い合わせを平らにしない）。平らにすると 54 列の足し算の
  -- それぞれに割合の式が写され、重なりを何十回も測る（試作で 1km 6.7 秒）。
  select jsonb_build_object(
           'cells_250', c250.cells,
           'cells_500', c500.cells,
           'values', (to_jsonb(c250) - 'cells') || (to_jsonb(c500) - 'cells'))
    into result
  from (
    select count(*) filter (where w.weight > 0
                              and coalesce(w.pop_2015, w.pop_2020, w.pop_pred_2024_2020) is not null) as cells,
           coalesce(sum(w.pop_2015 * w.weight), 0) as pop_2015,
           coalesce(sum(w.pop_2020 * w.weight), 0) as pop_2020,
           coalesce(sum(w.pop_pred_2024_2020 * w.weight), 0) as pop_pred_2024_2020,
           coalesce(sum(w.pop_pred_2024_2025 * w.weight), 0) as pop_pred_2024_2025,
           coalesce(sum(w.pop_pred_2024_2030 * w.weight), 0) as pop_pred_2024_2030,
           coalesce(sum(w.pop_pred_2024_2035 * w.weight), 0) as pop_pred_2024_2035,
           coalesce(sum(w.pop_pred_2024_2040 * w.weight), 0) as pop_pred_2024_2040,
           coalesce(sum(w.pop_pred_2024_2045 * w.weight), 0) as pop_pred_2024_2045,
           coalesce(sum(w.pop_pred_2024_2050 * w.weight), 0) as pop_pred_2024_2050,
           coalesce(sum(w.pop_pred_2024_2055 * w.weight), 0) as pop_pred_2024_2055,
           coalesce(sum(w.pop_pred_2024_2060 * w.weight), 0) as pop_pred_2024_2060,
           coalesce(sum(w.pop_pred_2024_2065 * w.weight), 0) as pop_pred_2024_2065,
           coalesce(sum(w.pop_pred_2024_2070 * w.weight), 0) as pop_pred_2024_2070,
           coalesce(sum(w.pop0_14_2015 * w.weight), 0) as pop0_14_2015,
           coalesce(sum(w.pop0_14_2020 * w.weight), 0) as pop0_14_2020,
           coalesce(sum(w.pop0_14_pred_2024_2025 * w.weight), 0) as pop0_14_pred_2024_2025,
           coalesce(sum(w.pop0_14_pred_2024_2030 * w.weight), 0) as pop0_14_pred_2024_2030,
           coalesce(sum(w.pop0_14_pred_2024_2035 * w.weight), 0) as pop0_14_pred_2024_2035,
           coalesce(sum(w.pop0_14_pred_2024_2040 * w.weight), 0) as pop0_14_pred_2024_2040,
           coalesce(sum(w.pop0_14_pred_2024_2045 * w.weight), 0) as pop0_14_pred_2024_2045,
           coalesce(sum(w.pop0_14_pred_2024_2050 * w.weight), 0) as pop0_14_pred_2024_2050,
           coalesce(sum(w.pop15_64_2015 * w.weight), 0) as pop15_64_2015,
           coalesce(sum(w.pop15_64_2020 * w.weight), 0) as pop15_64_2020,
           coalesce(sum(w.pop15_64_pred_2024_2025 * w.weight), 0) as pop15_64_pred_2024_2025,
           coalesce(sum(w.pop15_64_pred_2024_2030 * w.weight), 0) as pop15_64_pred_2024_2030,
           coalesce(sum(w.pop15_64_pred_2024_2035 * w.weight), 0) as pop15_64_pred_2024_2035,
           coalesce(sum(w.pop15_64_pred_2024_2040 * w.weight), 0) as pop15_64_pred_2024_2040,
           coalesce(sum(w.pop15_64_pred_2024_2045 * w.weight), 0) as pop15_64_pred_2024_2045,
           coalesce(sum(w.pop15_64_pred_2024_2050 * w.weight), 0) as pop15_64_pred_2024_2050,
           coalesce(sum(w.pop65_74_2015 * w.weight), 0) as pop65_74_2015,
           coalesce(sum(w.pop65_74_2020 * w.weight), 0) as pop65_74_2020,
           coalesce(sum(w.pop65_74_pred_2024_2025 * w.weight), 0) as pop65_74_pred_2024_2025,
           coalesce(sum(w.pop65_74_pred_2024_2030 * w.weight), 0) as pop65_74_pred_2024_2030,
           coalesce(sum(w.pop65_74_pred_2024_2035 * w.weight), 0) as pop65_74_pred_2024_2035,
           coalesce(sum(w.pop65_74_pred_2024_2040 * w.weight), 0) as pop65_74_pred_2024_2040,
           coalesce(sum(w.pop65_74_pred_2024_2045 * w.weight), 0) as pop65_74_pred_2024_2045,
           coalesce(sum(w.pop65_74_pred_2024_2050 * w.weight), 0) as pop65_74_pred_2024_2050,
           coalesce(sum(w.pop75_2015 * w.weight), 0) as pop75_2015,
           coalesce(sum(w.pop75_2020 * w.weight), 0) as pop75_2020,
           coalesce(sum(w.pop75_pred_2024_2025 * w.weight), 0) as pop75_pred_2024_2025,
           coalesce(sum(w.pop75_pred_2024_2030 * w.weight), 0) as pop75_pred_2024_2030,
           coalesce(sum(w.pop75_pred_2024_2035 * w.weight), 0) as pop75_pred_2024_2035,
           coalesce(sum(w.pop75_pred_2024_2040 * w.weight), 0) as pop75_pred_2024_2040,
           coalesce(sum(w.pop75_pred_2024_2045 * w.weight), 0) as pop75_pred_2024_2045,
           coalesce(sum(w.pop75_pred_2024_2050 * w.weight), 0) as pop75_pred_2024_2050,
           coalesce(sum(w.age_unknown_2015 * w.weight), 0) as age_unknown_2015,
           coalesce(sum(w.age_unknown_2020 * w.weight), 0) as age_unknown_2020,
           coalesce(sum(w.pop_2025 * w.weight), 0) as pop_2025
    from (
      select m.*,
             case when d.dist <= in_radius_m - g250.margin_m then 1.0::double precision
                  else (select extensions.ST_Area(extensions.ST_Intersection(p.cell, circle)) / extensions.ST_Area(p.cell)
                        from (select extensions.ST_Transform(extensions.ST_MakeEnvelope(
                                       100 + m.col::double precision / g250.cols_per_deg,
                                       m.row::double precision / g250.rows_per_deg,
                                       100 + (m.col + 1)::double precision / g250.cols_per_deg,
                                       (m.row + 1)::double precision / g250.rows_per_deg, 6668), 990001) as cell) p)
             end as weight
      from public.mesh_cells_250 m
      cross join lateral (select sqrt((m.cx - x0) ^ 2 + (m.cy - y0) ^ 2) as dist) d
      where m.row between floor(extensions.ST_YMin(reach250) * g250.rows_per_deg)::int
                      and floor(extensions.ST_YMax(reach250) * g250.rows_per_deg)::int
        and m.col between floor((extensions.ST_XMin(reach250) - 100) * g250.cols_per_deg)::int
                      and floor((extensions.ST_XMax(reach250) - 100) * g250.cols_per_deg)::int
        and d.dist <= in_radius_m + g250.margin_m
      offset 0
    ) w
  ) c250
  cross join (
    select count(*) filter (where w.weight > 0) as cells,
           coalesce(sum(w.estab_n_2012 * w.weight), 0) as estab_n_2012,
           coalesce(sum(w.estab_n_2016 * w.weight), 0) as estab_n_2016,
           coalesce(sum(w.estab_n_2021 * w.weight), 0) as estab_n_2021,
           coalesce(sum(w.emp_n_2012 * w.weight), 0) as emp_n_2012,
           coalesce(sum(w.emp_n_2016 * w.weight), 0) as emp_n_2016,
           coalesce(sum(w.emp_n_2021 * w.weight), 0) as emp_n_2021
    from (
      select m.*,
             case when d.dist <= in_radius_m - g500.margin_m then 1.0::double precision
                  else (select extensions.ST_Area(extensions.ST_Intersection(p.cell, circle)) / extensions.ST_Area(p.cell)
                        from (select extensions.ST_Transform(extensions.ST_MakeEnvelope(
                                       100 + m.col::double precision / g500.cols_per_deg,
                                       m.row::double precision / g500.rows_per_deg,
                                       100 + (m.col + 1)::double precision / g500.cols_per_deg,
                                       (m.row + 1)::double precision / g500.rows_per_deg, 6668), 990001) as cell) p)
             end as weight
      from public.mesh_cells_500 m
      cross join lateral (select sqrt((m.cx - x0) ^ 2 + (m.cy - y0) ^ 2) as dist) d
      where m.row between floor(extensions.ST_YMin(reach500) * g500.rows_per_deg)::int
                      and floor(extensions.ST_YMax(reach500) * g500.rows_per_deg)::int
        and m.col between floor((extensions.ST_XMin(reach500) - 100) * g500.cols_per_deg)::int
                      and floor((extensions.ST_XMax(reach500) - 100) * g500.cols_per_deg)::int
        and d.dist <= in_radius_m + g500.margin_m
      offset 0
    ) w
  ) c500;
  return result;
end;
$$;

comment on function public.point_mesh_values(double precision, double precision, double precision) is
  '地点（経度・緯度）から半径 in_radius_m（100〜20,000 m）の円の、メッシュの値の和（駅の値と同じ按分・四捨五入しない）：{cells_250, cells_500, values: {区域の指標の key: 実数}}。範囲の外は 22023 のエラー。';
