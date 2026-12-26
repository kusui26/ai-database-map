-- 2026-12-26 推計の無い駅の将来推計を、0 ではなく「値が無い」にする（`docs/261222_PLAN_population_2025_update.md` §21）。
--
-- 将来推計は、もとの国勢調査の年（R6 推計は 2020 年・H30 推計は 2015 年）に人の住んでいた区画だけにある。もとの年に人のいなかった駅には
-- 推計が無いのに、値の表は 0 で持っていた。順位・散布・地図の色・CSV はそれを「0 人になる」と読み、「福島県で 2050 年の人口が少ない駅」の
-- 1 位・2 位が、2025 年に 194 人・138 人いる双葉・大野だった（駅の画面は「将来推計人口は無い」と言う）。
--
-- 消すのは、もとの年の人数が 0 の駅の、その版 × 半径の将来推計人口（pop_pred・全部の年）と、H30 推計の誤差（pop_err・−100% だった）。
-- 2,555 行（約 720 万行の 0.04%）。もとの年に 1 人でもいて 0 人になる推計（土合：2 人 → 0 人）は、推計の値なので残す。
--
-- 関数は変えない：行の無い駅は、順位・散布・エリアの分布では入らず（inner join）、地図の色では「値の無い駅」に数えられ、CSV では空欄になる。
-- 取り込みも同じ決まり（`pipeline/projection_rules.py`）なので、入れ直しても 0 は戻らない。空の DB に当てたときは何もしない。
-- 確かめ：`pipeline/golden_missing_projection_test.py`（`--trial` は、当てて確かめてから取り消す）。
-- 戻すとき：`python3 pipeline/restore_missing_projections.py`（手元の `station_dataset.csv` の値を入れ直す）。

do $$
declare
  deleted bigint;
begin
  with projections as (
    select id,
           meta ->> 'baseMetric' as base_metric,
           (meta ->> 'vintage')::int as vintage,
           (meta ->> 'radiusM')::int as radius_m,
           (meta ->> 'year')::int as year
    from public.metric_columns
    where meta ->> 'baseMetric' in ('pop_pred', 'pop_err')
  ),
  -- もとの国勢調査の年の人数（版 × 半径ごとに、いちばん古い年）
  bases as (
    select distinct on (vintage, radius_m) id, vintage, radius_m
    from projections
    where base_metric = 'pop_pred'
    order by vintage, radius_m, year
  ),
  without_projection as (
    select b.vintage, b.radius_m, v.station_id
    from bases b
    join public.station_values v on v.column_id = b.id
    where v.value = 0
  )
  delete from public.station_values v
  using projections p, without_projection w
  where p.vintage = w.vintage
    and p.radius_m = w.radius_m
    and v.column_id = p.id
    and v.station_id = w.station_id;

  get diagnostics deleted = row_count;
  -- 0 は、空の DB か、もう消した DB。それ以外の数なら、想定した表ではないので取り消す
  if deleted not in (0, 2555) then
    raise exception '消す行が 2,555 でない（%）。値の表が想定と違うので、何も消さない', deleted;
  end if;
end
$$;
