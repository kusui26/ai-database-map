-- 2026-12-25 駅名の検索（search_stations）で、「ヶ」の書き方の違いをそろえる（`docs/261001_fix_user_feedback_ui.md` §6.9.2）。
--
-- 駅名は原典の書き方のまま持つ（霞ヶ関・自由が丘・泉ケ丘）。検索は打った言葉をそのまま比べていたので、「霞が関」でも
-- 「霞ケ関」でも 1 駅も当たらなかった。
--
-- 直し方：駅名・検索名と打った言葉の両方を、同じ関数（fold_ke）でそろえてから比べる。引数・返り値・件数（10）と並べ方は前と同じ。
-- 並べ方の「駅名で当たる駅が先」は、打ったとおりの字で見る——「自由ヶ丘」は、名古屋の自由ヶ丘が先頭で、東京の自由が丘がその次
-- （検索欄の Enter は先頭の駅を開く）。「ヶ」の書き方を含まない言葉の結果は 1 行も変わらない。
-- 前のアプリもそのまま動く＝アプリより先に当ててよい。確かめ：`pipeline/golden_search_test.py`。
--
-- 戻すとき：前の索引 2 つ（20260707125114）を作る → search_stations を前の定義（20260902120000）に置き換える → 新しい索引 2 つを
-- 落とす → fold_ke を落とす。順を変えない——検索が fold_ke を使っていることは PostgreSQL が止めないので、先に落とすと検索が誤りになる。
-- 戻したあとに当て直すときは、履歴（supabase_migrations.schema_migrations）の行も消す（残っていると db push が飛ばす）。

-- 0) 開いたままの読み取りがあると、最後の drop index が待ち、うしろの読み手も止まる。5 秒で諦めて失敗させる（db push は 1 つの
--    トランザクションなので全部が巻き戻る。もう一度当てればよい）。
set lock_timeout = '5s';

-- 1) 「ヶ」の書き方（ヶ・ヵ・が・ガ）を「ケ」にそろえる。アプリの照合の鍵（src/ai/area/keys.ts の withKeFolded）と同じ字
--    （tests/station-spelling.test.ts が見張る）。
--    ⚠ SET を持たない（持つと呼び出し側に展開されず、駅ごとに何度も関数を呼ぶ）。名前は修飾してある（search_path に頼らない）。
--    索引がこの関数の値を持つので、そろえる字を変えるときは、下の 2 つの索引を作り直す（reindex）。
create function public.fold_ke(txt text)
returns text
language sql immutable parallel safe security invoker
as $$
  select pg_catalog.translate(txt, 'ヶヵがガ', 'ケケケケ')
$$;

comment on function public.fold_ke(text) is
  '駅名の「ヶ」の書き方（ヶ・ヵ・が・ガ）を「ケ」にそろえる。search_stations とその索引が使う。';

grant execute on function public.fold_ke(text) to anon, authenticated;

-- 2) 索引：そろえた駅名・検索名で引く（3 文字以上の言葉は、前と同じく索引で引ける）
create index stations_search_fold_trgm on public.stations
  using gin (public.fold_ke(search_label) extensions.gin_trgm_ops);
create index stations_name_fold_trgm on public.stations
  using gin (public.fold_ke(station_name) extensions.gin_trgm_ops);

-- 3) 検索（前の定義は 20260902120000。where で、比べる前に両方をそろえるほかは変えない）
create or replace function public.search_stations(q text)
returns table (
  grp text, station_name text, label text, search_label text, prefecture text,
  municipality text,
  lon double precision, lat double precision, pax_latest integer
)
language sql stable security invoker set search_path = ''
as $$
  select s.grp, s.station_name, s.label, s.search_label, s.prefecture,
         s.municipality,
         s.lon, s.lat, s.pax_latest
  from public.stations s
  where public.fold_ke(s.search_label) ilike '%' || public.fold_ke(q) || '%'
     or public.fold_ke(s.station_name) ilike '%' || public.fold_ke(q) || '%'
  -- 打ったとおりの駅名の一致を、「ヶ」の書き方の違う駅名・都道府県と会社だけの一致より優先し、同順位は乗降客数の多い順
  order by (case when s.station_name ilike '%' || q || '%' then 0 else 1 end),
           s.pax_latest desc nulls last
  limit 10
$$;

-- 4) そろえる前の索引は、もうどこも使わない（落とすあいだ表の読み取りを止めるので、最後に置く）
drop index public.stations_search_trgm;
drop index public.stations_name_trgm;

reset lock_timeout;
