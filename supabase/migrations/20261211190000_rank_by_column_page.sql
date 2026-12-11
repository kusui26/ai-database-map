-- 2026-12-11 不動産 PR-3（`docs/261210_user_feedback_real_estate.md` §6・§11.1）：順位表に**値の上限・下限**と**近い順**を足す。
--
-- 新しい関数 rank_by_column_page を作る。rank_by_column（表で返す）は、いまの本番のアプリ（main）が呼ぶので変えずに残す
-- ——返り値の形を変えると、この migration からアプリの配備までの間、本番の順位表が壊れる。次の整理で外す。
--
-- rank_by_column との違い：
--   - 値の範囲：value_min 以上・value_below より小さい（上限は**表示の丸めで比べた閾値**をアプリが作って渡す——
--     「6,000 万円以下」に、画面で 6,000 万円と出る 6,004.5 万円の駅を入れる・`src/domain/metrics/bounds.ts`）
--   - 並べ方：sort_by = 'distance' は起点からの近い順（起点＝near_lon・near_lat。近傍でない呼び出しは値の順と同じ）
--   - 範囲の外の駅の数（out_of_bounds）も返す：「上限以下 0 駅」のときも、上限より高い駅の数を言えるように、ページが空でも数を返す
--     ——表で返すと空のページに数を載せる行が無いので、jsonb 1 つで返す
--   - 同じ値・同じ距離の駅の並びを grp で決める（ページをまたいで駅が重ならない・抜けない。rank_by_column は決めていない）
--
-- 数の書き方：extra_float_digits = 0 で、値と距離は double precision にしてから書く——表で返す rank_by_column を PostgREST が
-- 書いたときと同じ有効 15 桁になる（real のまま jsonb にすると有効 6 桁に丸まる・20261010230000 の教訓）。
-- 絞り込み（都道府県・市区町村・会社・路線・範囲・近傍）は stations_matching_filters の 1 か所（散布・一覧と同じ駅の集合）。

create function public.rank_by_column_page(
  column_key text,
  prefs text[] default null,
  dir text default 'desc',
  lim integer default 50,
  off integer default 0,
  exclude_lown boolean default false,
  ops text[] default null,
  routes text[] default null,
  route_types int[] default null,
  line_cds int[] default null,
  muni text default null,
  west double precision default null,
  south double precision default null,
  east double precision default null,
  north double precision default null,
  near_lon double precision default null,
  near_lat double precision default null,
  near_radius_m double precision default null,
  value_min double precision default null,
  value_below double precision default null,
  sort_by text default 'value'
)
returns jsonb
language sql stable security invoker set search_path = '' set extra_float_digits = 0
as $$
  with m as (
    select id, (meta ->> 'reliabilityFlagKey') as flag_key
    from public.metric_columns where key = column_key
  ),
  fcol as (
    select id as flag_id from public.metric_columns
    where key = (select flag_key from m)
  ),
  base as (
    select s.grp, s.station_name, s.prefecture,
           v.value::double precision as value,
           fv.value::double precision as flag_value,
           public.station_distance_m(s.geom, near_lon, near_lat) as dist_m
    from public.station_values v
    join public.stations_matching_filters(
           prefs, muni, ops, routes, route_types, line_cds,
           west, south, east, north, near_lon, near_lat, near_radius_m) s on s.id = v.station_id
    left join public.station_values fv
      on fv.station_id = v.station_id and fv.column_id = (select flag_id from fcol)
    where v.column_id = (select id from m)
      and (not exclude_lown or fv.value is distinct from 1)
  ),
  bounded as (
    select b.*,
           (value_min is null or b.value >= value_min)
             and (value_below is null or b.value < value_below) as in_bounds
    from base b
  ),
  ranked as (
    select b.*,
           row_number() over (
             order by
               case when sort_by = 'distance' then b.dist_m end asc nulls last,
               b.value * (case when lower(dir) = 'asc' then 1 else -1 end),
               b.grp
           ) as rank
    from bounded b
    where b.in_bounds
  ),
  page as (
    select * from ranked order by rank limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from bounded where in_bounds),
    'out_of_bounds', (select count(*) from bounded where not in_bounds),
    'rows', coalesce(
      (select jsonb_agg(jsonb_build_object(
                'grp', p.grp,
                'station_name', p.station_name,
                'prefecture', p.prefecture,
                'value', p.value,
                'flag_value', p.flag_value,
                'rank', p.rank,
                'dist_m', p.dist_m
              ) order by p.rank)
       from page p),
      '[]'::jsonb
    )
  )
$$;

comment on function public.rank_by_column_page(
  text, text[], text, integer, integer, boolean, text[], text[], int[], int[], text,
  double precision, double precision, double precision, double precision,
  double precision, double precision, double precision,
  double precision, double precision, text
) is
  '順位表の 1 ページ（2026-12-11・不動産 PR-3）：rank_by_column に値の範囲（value_min 以上・value_below 未満）と近い順（sort_by=''distance''）を足し、'
  '{total, out_of_bounds, rows[]} の jsonb で返す。rank は返す並び（値の順か近い順）の順番。同じ値・距離は grp の順。';

grant execute on function public.rank_by_column_page(
  text, text[], text, integer, integer, boolean, text[], text[], int[], int[], text,
  double precision, double precision, double precision, double precision,
  double precision, double precision, double precision,
  double precision, double precision, text
) to anon, authenticated;
