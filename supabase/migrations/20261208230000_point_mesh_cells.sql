-- 261208 地点のまわりを数える PR-1 — メッシュのセルの値と、地点から N m の円の値を数える関数
-- （docs/261208_PLAN_point_area.md §4）。
--
-- 地図で選んだ地点から半径 N m の人口・年齢・将来の人口・事業所・従業者を、**駅から N m と同じ按分**で、問い合わせのたびに数える。
-- 駅の値は駅ごとの作り置き（station_values・station_age_profiles）で、地点では使えない。そこでセルの値をこの表に持ち、
-- 関数 point_mesh_values が pipeline/station_radii.py と同じ決まりで足す：
--   ・正積図法（Albers・GRS80・docs/CRS.md）で、地点から半径 R の円（32 分割＝128 角形）を描く
--   ・重心（4 隅を投影した平均）が R − H より内側のセルは全量、R ± H の帯のセルは「円との重なり ÷ セルの面積」
--   ・H は「重心から角までの距離の最大 × 1.02」（250m 201.3m・500m 402.6m）。build_mesh_cells.py が計算して mesh_grids に入れる
-- 足した値は四捨五入しない（実数のまま返す）。四捨五入・年齢の整数化・割合は共通 API の純関数が駅の値と同じ決まりで行う。
--
-- 設計上の要点：
--  ・表は pipeline/build_mesh_cells.py が作り、pipeline/load_mesh_cells.py が入れる。列の名前と並びは
--    pipeline/mesh_cells_common.py と同じ（ずれると投入が止まる）。値の列の名前はエリアの要約の区域の指標の key。
--  ・値は 4 バイトの実数（real・D-3）。人数の列はセルごとに 1 万人に満たない整数で、4 バイトでも 1 人単位のまま。
--    年齢と推計の小数の端だけが丸まり、駅の値と ±1 人ずれることがある（試作で 0.02%・計画書 §4.4）
--  ・候補は格子の行・列（主キーの B 木）で引く。行は緯度 0 度から、列は経度 100 度から数えた整数
--    （250m は 1 度に 480 行・320 列）。空間の索引（GiST）は使わない。表は行・列の順に入れる
--  ・正積図法は SRID 990001 として登録する。定義文字列のまま ST_Transform に渡すと、変換のたびに組み立て直して約 5 倍遅い。
--    PostGIS の pg_dump の条件（extcondition）は同梱の SRID だけを除くので、この行はバックアップと復元に含まれる（本番で確かめた）
--  ・関数の時間の上限は付けない：関数に付けた statement_timeout は、実行中の文には効かない（2026-12-08 に確かめた）。
--    PostgREST から呼ぶ anon（3 秒）と authenticated（8 秒）は、ロールの上限で切られる。半径は 20km までに限る
--  ・新しい表と関数を足すだけ（既存の表・関数は変えない）＝アプリより先に当ててよい。stations を参照しないので、
--    全量の投入（load_to_supabase.py の truncate cascade）でも消えない

-- 1) 正積図法（area_mesh.ALBERS_PROJ と同じ定義文字列）。auth_name と srtext は空にする：PostGIS は auth_name → srtext →
--    proj4text の順に PROJ へ渡すので、空にしておけば駅の値（pyproj に同じ定義文字列）と同じ変換になる。
insert into extensions.spatial_ref_sys (srid, auth_name, auth_srid, srtext, proj4text)
values (990001, null, null, null,
        '+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=35 +lon_0=135 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs')
on conflict (srid) do nothing;

do $$
begin
  if (select proj4text from extensions.spatial_ref_sys where srid = 990001)
     is distinct from '+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=35 +lon_0=135 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs' then
    raise exception 'SRID 990001 は別の定義で使われている（正積図法を登録できない）';
  end if;
end
$$;

-- 2) 格子の決まり（250m・500m の 1 行ずつ）。H はセルの形から決まる（build_mesh_cells.py が書く）。
create table public.mesh_grids (
  cell_m       smallint primary key,
  rows_per_deg smallint not null,
  cols_per_deg smallint not null,
  margin_m     double precision not null,
  constraint mesh_grids_cell_m check (cell_m in (250, 500)),
  constraint mesh_grids_margin check (margin_m > 0)
);

comment on table public.mesh_grids is
  'メッシュの格子の決まり（地点のまわりを数える・261208 §4）。行は緯度 0 度・列は経度 100 度から数える。margin_m は判定の余白 H。';

-- 3) 250m のセル：国勢調査 2015・2020 年と R6 の和集合（1,211,703 区画）。その年の調査に無いセルの値は null。
--    並びは cx, cy（8 バイト）→ row, col（2 バイト）→ 値（4 バイト）。8 バイトの列の前に詰め物を出さないため。
create table public.mesh_cells_250 (
  cx                       double precision not null,
  cy                       double precision not null,
  row                      smallint not null,
  col                      smallint not null,
  pop_2015                 real,
  pop_2020                 real,
  pop_pred_2024_2020       real,
  pop_pred_2024_2025       real,
  pop_pred_2024_2030       real,
  pop_pred_2024_2035       real,
  pop_pred_2024_2040       real,
  pop_pred_2024_2045       real,
  pop_pred_2024_2050       real,
  pop_pred_2024_2055       real,
  pop_pred_2024_2060       real,
  pop_pred_2024_2065       real,
  pop_pred_2024_2070       real,
  pop0_14_2015             real,
  pop0_14_2020             real,
  pop0_14_pred_2024_2025   real,
  pop0_14_pred_2024_2030   real,
  pop0_14_pred_2024_2035   real,
  pop0_14_pred_2024_2040   real,
  pop0_14_pred_2024_2045   real,
  pop0_14_pred_2024_2050   real,
  pop15_64_2015            real,
  pop15_64_2020            real,
  pop15_64_pred_2024_2025  real,
  pop15_64_pred_2024_2030  real,
  pop15_64_pred_2024_2035  real,
  pop15_64_pred_2024_2040  real,
  pop15_64_pred_2024_2045  real,
  pop15_64_pred_2024_2050  real,
  pop65_74_2015            real,
  pop65_74_2020            real,
  pop65_74_pred_2024_2025  real,
  pop65_74_pred_2024_2030  real,
  pop65_74_pred_2024_2035  real,
  pop65_74_pred_2024_2040  real,
  pop65_74_pred_2024_2045  real,
  pop65_74_pred_2024_2050  real,
  pop75_2015               real,
  pop75_2020               real,
  pop75_pred_2024_2025     real,
  pop75_pred_2024_2030     real,
  pop75_pred_2024_2035     real,
  pop75_pred_2024_2040     real,
  pop75_pred_2024_2045     real,
  pop75_pred_2024_2050     real,
  age_unknown_2015         real,
  age_unknown_2020         real,
  primary key (row, col)
);

comment on table public.mesh_cells_250 is
  '250m のセルの値（国勢調査 2015・2020 年の人口と年齢 4 区分・補う前の年齢不詳、R6 の推計の総数 2020〜2070 年と年齢 4 区分 2025〜2050 年）。駅の値と同じセル。読むのは point_mesh_values。';
comment on column public.mesh_cells_250.cx is '重心の x（正積図法 SRID 990001 の m・4 隅を投影した平均）。';
comment on column public.mesh_cells_250.row is '緯度 0 度から数えた行（南端の緯度 ＝ row / 480 度）。';
comment on column public.mesh_cells_250.col is '経度 100 度から数えた列（西端の経度 ＝ 100 ＋ col / 320 度）。';

-- 4) 500m のセル：経済センサス 2012・2016・2021 年の民営の事業所・従業者（351,380 区画）。
create table public.mesh_cells_500 (
  cx            double precision not null,
  cy            double precision not null,
  row           smallint not null,
  col           smallint not null,
  estab_n_2012  real,
  estab_n_2016  real,
  estab_n_2021  real,
  emp_n_2012    real,
  emp_n_2016    real,
  emp_n_2021    real,
  primary key (row, col)
);

comment on table public.mesh_cells_500 is
  '500m のセルの値（経済センサス 2012・2016・2021 年の民営の事業所・従業者）。駅の値と同じセル。読むのは point_mesh_values。';
comment on column public.mesh_cells_500.row is '緯度 0 度から数えた行（南端の緯度 ＝ row / 240 度）。';
comment on column public.mesh_cells_500.col is '経度 100 度から数えた列（西端の経度 ＝ 100 ＋ col / 160 度）。';

-- 5) 守り（station_age_profiles と同じ形）：RLS を有効に・匿名でも読み取り可・書き込みの権限は表ごとにも外す（多層防御）。
alter table public.mesh_grids enable row level security;
alter table public.mesh_cells_250 enable row level security;
alter table public.mesh_cells_500 enable row level security;
create policy "mesh_grids は匿名でも読み取り可" on public.mesh_grids for select to anon, authenticated using (true);
create policy "mesh_cells_250 は匿名でも読み取り可" on public.mesh_cells_250 for select to anon, authenticated using (true);
create policy "mesh_cells_500 は匿名でも読み取り可" on public.mesh_cells_500 for select to anon, authenticated using (true);
revoke insert, update, delete, truncate, references, trigger
  on public.mesh_grids, public.mesh_cells_250, public.mesh_cells_500 from anon, authenticated;
grant select on public.mesh_grids, public.mesh_cells_250, public.mesh_cells_500 to anon, authenticated;

-- 6) 地点（経度・緯度・JGD2011）から半径 in_radius_m の円の値。
--    返り値 {"cells_250": 円にかかる 250m のセルの数, "cells_500": 同じく 500m, "values": {"pop_2020": 実数, …}}。
--    values の key は表の値の列（53）と同じ。円にかかるセルが無い列は 0。セルが 1 つも無い（海・山の中）なら cells_250 は 0。
--    plpgsql にするのは入力の確かめのため（範囲の外・空・NaN は 22023 のエラー＝PostgREST は 400）。
--    jsonb は関数の中で作る（extra_float_digits = 3）。PostgREST の接続の設定（0）のまま書き出すと、実数が有効 15 桁に丸まる。
create function public.point_mesh_values(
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

  -- 重なりの割合は、セルごとに 1 回だけ計算する（offset 0 で副問い合わせを平らにしない）。平らにすると 53 列の足し算の
  -- それぞれに割合の式が写され、重なりを何十回も測る（試作で 1km 6.7 秒）。
  select jsonb_build_object(
           'cells_250', c250.cells,
           'cells_500', c500.cells,
           'values', (to_jsonb(c250) - 'cells') || (to_jsonb(c500) - 'cells'))
    into result
  from (
    select count(*) filter (where w.weight > 0) as cells,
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
           coalesce(sum(w.age_unknown_2020 * w.weight), 0) as age_unknown_2020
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

grant execute on function public.point_mesh_values(double precision, double precision, double precision)
  to anon, authenticated;
