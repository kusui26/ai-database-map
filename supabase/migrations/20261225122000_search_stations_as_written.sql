-- 2026-12-25 駅名の検索（search_stations）で、人がふつうに書く形から駅を見つける（`docs/261001_fix_user_feedback_ui.md` §6.9.3）。
--
-- 駅名は原典の書き方のまま持つ（虎ノ門・新宿三丁目・西11丁目）。検索は、「ヶ」の書き方（20261225090000）のほかは打った字のまま
-- 比べていたので、「東京駅」「虎の門」「新宿３丁目」では 1 駅も出なかった。並べ方も、名前が同じ駅と、名前に含む駅を区別せず、乗降の
-- 多い順だった。「津」と正しく打っても津は一覧（10 件）に入らず、「船橋」の先頭は西船橋だった。
--
-- 直し方：
--   1. 駅名・検索名を、書き方の違いを消した形（鍵）にして列に持つ。打った言葉も同じ関数で鍵にして、鍵どうしで比べる
--   2. 打った言葉は、末尾の「駅」と括弧の中（「府中(東京都)」）を分けて読み、数は漢数字・算用数字のどちらでも探す
--   3. 並べ方は、名前の近い順（同じ名前の駅が先頭）。同じ近さの中は、前と同じく乗降の多い順
--
-- 引数・返り値・件数（10）は前と同じ。前のアプリのままでも検索は動くが、検索欄の Enter が先頭の駅を開くのは、同じ PR の
-- `PlaceSearch.tsx` から（前の版は、2 回に分けて打つと、強調する行が前の一覧のまま残る）。アプリを先に出す。
-- 確かめ：`pipeline/golden_search_test.py`。
--
-- 戻すとき：前の索引 2 つを作り、search_stations を前の定義に戻す（どちらも 20261225090000）→ 確定してから、トリガー・列 3 つ・足した関数を
-- 落とす（1 度に行うと、動いている検索が、無くなった列を読んで失敗する）。戻したあとに当て直すときは、履歴
-- （supabase_migrations.schema_migrations）の行も消す（残っていると db push が飛ばす）。

-- 0) 列を足してから確定するまで（1 秒ほど）、駅の表を読む問い合わせは待つ。開いたままの読み取りがあって 1.5 秒待っても始められなければ、
--    諦めて失敗させる（db push は 1 つのトランザクションなので全部が巻き戻る。もう一度当てればよい）。
--    長くしない：匿名の問い合わせは 3 秒で打ち切られる。待ちと当てる時間を足してそれを超えると、うしろで待つ検索が失敗する。
--    1 秒以下にもしない：自動の掃除（autovacuum）が表を持っているとき、PostgreSQL がそれを止めるのは 1 秒待ってから。
set lock_timeout = '1500ms';

-- 1) 駅名の鍵：書き方の違いを消した形。この関数と次の関数は SET を持たない（持つと呼び出し側に展開されず、列を入れ直す時間＝
--    読み取りが待つ時間が延びる）。名前は修飾してある（search_path に頼らない）。
--    - 全角・半角、同じ字の別の文字コード（NFKC。笹塚の「塚」は原典では U+FA10 で、正しく打っても出なかった）、大文字・小文字
--    - 「ヶ・ヵ・が・ガ」→ ケ（fold_ke）、「の・之」→ ノ、「つ・っ・ッ」→ ツ、「御」→ お（お茶の水と御茶ノ水）
--    - 小さいカタカナ → 大きいカタカナ（登録名は 富士フイルム前・ジヤトコ前）
--    - 空白と「・」（元町・中華街）は除く。like で特別な意味を持つ 3 つの記号も除く（駅名には無い）
create function public.station_name_key(txt text)
returns text
language sql immutable parallel safe security invoker
as $$
  select pg_catalog.translate(
    public.fold_ke(pg_catalog.lower(normalize(txt, nfkc))),
    'の之つっッ御ァィゥェォャュョ ・%_\',
    'ノノツツツおアイウエオヤユヨ'
  )
$$;

-- 2) 駅名の芯：鍵から、漢字にはさまれた「ノ・ケ・ツ」を省いた形。人は付けたり省いたりして書く（四ツ谷と四谷・一ノ関と一関・姪浜と姪の浜）。
--    かなに続く字は省かない（「つきのわ」を「きわ」にしない）。
create function public.station_name_core(txt text)
returns text
language sql immutable parallel safe security invoker
as $$
  select pg_catalog.regexp_replace(public.station_name_key(txt), '(?<=[^ぁ-ヿ])[ノケツ](?=[^ぁ-ヿ])', '', 'g')
$$;

-- 3) 数の書き方（駅名の数は 2 桁まで）
create function public.with_kanji_numbers(txt text)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select pg_catalog.translate(
    pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.regexp_replace(txt, '([1-9])([0-9])', '\1十\2', 'g'), -- 24 → 2十4・11 → 1十1・20 → 2十0
        '1十', '十'),                                                      -- 1十1 → 十1
      '十0', '十'),                                                        -- 2十0 → 2十
    '123456789', '一二三四五六七八九')
$$;

create function public.with_arabic_numbers(txt text)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select pg_catalog.replace(
    pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(
          pg_catalog.translate(txt, '一二三四五六七八九', '123456789'),
          '([1-9])十([1-9])', '\1\2', 'g'),                                -- 2十4 → 24
        '([1-9])十', '\10', 'g'),                                          -- 2十 → 20
      '十([1-9])', '1\1', 'g'),                                            -- 十1 → 11
    '十', '10')
$$;

-- 4) 打った言葉 → 探す言葉：鍵と、その数を書き替えた形（重なりと空は除く。空白や「・」だけなら、探す言葉は無い）
create function public.station_search_words(txt text)
returns text[]
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select array(
    select distinct word
    from (select public.station_name_key(txt) as key) typed
    cross join lateral (
      values (key), (public.with_kanji_numbers(key)), (public.with_arabic_numbers(key))
    ) spelled(word)
    where word <> ''
  )
$$;

comment on function public.fold_ke(text) is
  '駅名の「ヶ」の書き方（ヶ・ヵ・が・ガ）を「ケ」にそろえる。station_name_key が使う。';
comment on function public.station_name_key(text) is
  '駅名を比べるための鍵（書き方の違いを消した形）。stations の name_key・search_key と search_stations が使う。';
comment on function public.station_name_core(text) is
  '駅名の芯（鍵から、漢字にはさまれた「ノ・ケ・ツ」を省いた形）。stations の name_core と search_stations が使う。';
comment on function public.with_kanji_numbers(text) is '算用数字を漢数字に（3 → 三・24 → 二十四）。駅名の検索が使う。';
comment on function public.with_arabic_numbers(text) is '漢数字を算用数字に（三 → 3・二十四 → 24）。駅名の検索が使う。';
comment on function public.station_search_words(text) is
  '打った言葉を、駅名の鍵（name_key・search_key）の中から探す言葉にする。search_stations が使う。';

grant execute on function
  public.station_name_key(text),
  public.station_name_core(text),
  public.with_kanji_numbers(text),
  public.with_arabic_numbers(text),
  public.station_search_words(text)
to anon, authenticated;

-- 5) 鍵の列と、駅を入れる・名前を変えるときに計算するトリガー。取り込み（pipeline/load_to_supabase.py）は何もしなくてよい。
--    ⚠ 生成列（generated always as … stored）にしない。足すときに表を書き直し、そのとき待っていた読み取りには、表が空に見える
--    （PostgreSQL の決まり。誤りにならず 0 駅と返り、地図の駅の一覧なら CDN に 1 日残る）。ふつうの列なら、待ったあとに正しく読める。
--    ⚠ 鍵の決まりを変えるときは、最後の update で列を入れ直す。
alter table public.stations
  add column name_key text,
  add column name_core text,
  add column search_key text;

comment on column public.stations.name_key is '駅名の鍵（station_name_key・検索用・トリガーが入れる）';
comment on column public.stations.name_core is '駅名の芯（station_name_core・検索用・トリガーが入れる）';
comment on column public.stations.search_key is '検索名（駅名＋会社・都道府県）の鍵（station_name_key・検索用・トリガーが入れる）';

-- 前の索引は使わない（検索は、鍵の列を上から見る。9,273 行・数 ms）。先に落とすと、下の入れ直しが速い。
drop index public.stations_search_fold_trgm;
drop index public.stations_name_fold_trgm;

create function public.fill_station_search_keys()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  new.name_key := public.station_name_key(new.station_name);
  new.name_core := public.station_name_core(new.station_name);
  new.search_key := public.station_name_key(new.search_label);
  return new;
end
$$;

comment on function public.fill_station_search_keys() is '駅の検索用の鍵（name_key・name_core・search_key）を入れるトリガー。';

create trigger stations_fill_search_keys
  before insert or update of station_name, search_label on public.stations
  for each row execute function public.fill_station_search_keys();

update public.stations set station_name = station_name;

-- 6) 検索（前の定義は 20261225090000）
create or replace function public.search_stations(q text)
returns table (
  grp text, station_name text, label text, search_label text, prefecture text,
  municipality text,
  lon double precision, lat double precision, pax_latest integer
)
language sql stable security invoker set search_path = ''
as $$
  with
  -- 打った言葉を分ける：「府中駅(東京都)」→ head 府中駅・name 府中（末尾の「駅」を外したもの）・place 東京都。
  -- 打ったとおりの字のまま（「ヶ」と「ケ」だけは、見分けて書かれないので区別しない）
  typed as materialized (
    select whole, head, place, name
    from pg_catalog.translate(pg_catalog.lower(normalize(q, nfkc)), 'ヶ ', 'ケ') whole
    cross join lateral pg_catalog.split_part(whole, '(', 1) head
    cross join lateral pg_catalog.split_part(pg_catalog.split_part(whole, '(', 2), ')', 1) place
    cross join lateral pg_catalog.regexp_replace(head, '駅$', '') name
  ),
  -- 探す言葉。登録名に「駅」が付く停留場（「富山駅」）もあるので、同じ名前かは、「駅」を外さない形でも見る
  wanted as materialized (
    select name, place,
           names || public.station_search_words(head) as same,
           array(select public.station_name_core(word) from pg_catalog.unnest(names) word) as cores,
           array(select '%' || word || '%' from pg_catalog.unnest(names) word) as in_name,
           array(select '%' || public.station_name_core(word) || '%' from pg_catalog.unnest(names) word) as in_core,
           array(select '%' || word || '%' from pg_catalog.unnest(public.station_search_words(whole)) word) as in_label,
           '%' || public.station_name_key(place) || '%' as at_place
    from typed
    cross join lateral public.station_search_words(name) names
  ),
  found as materialized (
    select s.grp, s.station_name, s.label, s.search_label, s.prefecture, s.municipality, s.lon, s.lat, s.pax_latest, n.written,
           case -- 名前の近さ
             -- 1・2 同じ名前。書き方だけが違う別の駅（丸の内と丸ノ内・自由が丘と自由ヶ丘）は、打ったとおりの駅が先
             when s.name_key = any (w.same) then case when pg_catalog.strpos(n.written, w.name) > 0 then 1 else 2 end
             -- 3 打ったとおりの字を含む（新宿 → 西新宿）か、「ノ・ヶ・ツ」があるかだけの違い（四谷 → 四ツ谷）
             when pg_catalog.strpos(n.written, w.name) > 0 or s.name_core = any (w.cores) then 3
             -- 4 書き方の違う字で含む（溝の口 → 武蔵溝ノ口・祖師谷 → 祖師ヶ谷大蔵）
             when s.name_key like any (w.in_name) or s.name_core like any (w.in_core) then 4
             -- 5 県や会社の名前だけで当たる（東京都 → 渋谷）
             else 5
           end as near
    from public.stations s
    cross join wanted w
    cross join lateral (select pg_catalog.translate(pg_catalog.lower(s.station_name), 'ヶ', 'ケ') as written) n -- 登録名の字のまま
    where ((s.name_key like any (w.in_name) or s.name_core like any (w.in_core)) and s.search_key like w.at_place)
       or s.search_key like any (w.in_label)
  ),
  -- 近さ 3（打った字を含む駅）で、いちばん乗降の多い駅。base は、後ろの（天神）などを除いた名前
  busiest as (
    select grp, pax_latest, pg_catalog.split_part(written, '（', 1) as base
    from found
    where near = 3
    order by pax_latest desc nulls last
    limit 1
  ),
  -- 人は頭の会社名や地名を省いて打つ（立石 → 京成立石・上本町 → 大阪上本町）。いちばん多い駅がその形で、よく使われていて（1 日 1 万人
  -- 以上）、同じ名前の駅の 10 倍より多ければ、先頭にする（10 倍は、起点の駅の決まり〔src/ai/area/reach.ts〕と同じ）
  famous as (
    select b.grp
    from busiest b
    cross join wanted w
    cross join lateral (select pg_catalog.char_length(w.name) as typed_chars) n
    where w.place = '' and n.typed_chars >= 2
      and pg_catalog.right(b.base, n.typed_chars) = w.name
      -- 前の 1 文字も足すと駅の名前になるなら、省いた形ではなく別の名前（新庄と上新庄・原町と京都河原町＝京都＋河原町）
      and not exists (
        select from public.stations s
        where s.name_key = public.station_name_key(pg_catalog.right(b.base, n.typed_chars + 1))
      )
      and b.pax_latest >= 10000
      and b.pax_latest > 10 * (select max(coalesce(pax_latest, 0)) from found where near <= 2)
  )
  select f.grp, f.station_name, f.label, f.search_label, f.prefecture, f.municipality, f.lon, f.lat, f.pax_latest
  from found f
  left join famous on famous.grp = f.grp
  order by famous.grp is null, f.near, f.pax_latest desc nulls last
  limit 10
$$;

reset lock_timeout;
