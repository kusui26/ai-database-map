-- 2026-12-25 駅名の検索で、会社名つき・旧字の違い・ひらがなから駅を見つける（3/3）検索を替える（分ける理由は 1/3 の頭）。
--
-- 前の直し（20261225122000）は、書き方の違いを消した鍵どうしで比べる形にした。それでも、次の 3 つの打ち方は 0 駅だった：
--   会社名  登録名は「東京」「大阪梅田」で、会社名は入っていない → 会社の駅の中から探す関数（search_company_stations）を足す
--   旧字    登録名は「獨協大学前」「四条畷」。人は「独協大学前」「四條畷」とも打つ → 旧字・異体字もそろえた鍵（kanji_key）でも比べる
--   かな    読みを持っていなかった → 読みの列（reading）からも探す。中身は `pipeline/load_station_readings.py` が入れる（入れるまで、
--           読みでは見つからない。かなの駅名は、これまでどおり見つかる）
--
-- 会社名の読み分け（「JR東京」→ JR の「東京」）は、会社の言い方の辞書を持つアプリがする（`src/ai/routes/station-company.ts`）。
--
-- search_stations(q) の引数・返り値・件数（10）は前と同じで、前のアプリもそのまま動く。**これまで見つかっていた駅の並びは変えない**：
-- 漢字で打った言葉では、旧字・異体字で新しく当たる駅を、打ったとおりの字の駅のあとに足す（送りがなだけが違う同じ名前の駅は、先に出す：
-- 大通り → 大通）。かなは、読みで並べ直す。
-- アプリと、どちらを先に出してもよい（新しいアプリは、search_company_stations がまだ無ければ使わない。`src/db/queries.ts`）。
-- 確かめ：`pipeline/golden_search_test.py`。
--
-- 戻すとき（1/3 の頭も読む）：search_stations を前の定義（20261225122000）に戻して確定 → search_company_stations と station_part_pattern を
-- 落として確定 → 2/3 を戻す（落とすのも一緒に行うと、動いている検索が、無くなった関数を呼んで失敗することがある）。

-- 名前や読みの一部として探す like の形。`head_of_one` なら、1 文字の言葉は頭だけ
create function public.station_part_pattern(word text, head_of_one boolean)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select case when head_of_one and pg_catalog.char_length(word) = 1 then '' else '%' end || word || '%'
$$;

-- companies は会社（S12 の会社名のどれか・null なら全部の駅から）。会社を渡したときは、駅名だけを探す（県や会社の名前には当てない——
-- 「京急電鉄神奈川」を「京急」の「電鉄神奈川」と読むと、「杉田（京浜急行電鉄・神奈川県）」に当たってしまう）。
-- spoken は、その会社の呼び名の読み（けいせい）。駅名の頭に会社名が入っている駅を、かなで打った残りからも探す（「京成」と「うえ」→ 京成上野）。
-- 返り値のうしろの 2 つ：
--   same_name   同じ名前の駅（false は、名前に含む駅・県や会社の名前だけで当たった駅）
--   of_company  その会社の駅（false は、その会社に同じ名前の駅が無いときに返す、ほかの会社の同じ名前の駅。
--               「JR武生」→ 2024 年に JR から ハピラインふくい に変わった武生）
create function public.search_company_stations(q text, companies text[], spoken text[] default '{}')
returns table (
  grp text, station_name text, label text, search_label text, prefecture text,
  municipality text,
  lon double precision, lat double precision, pax_latest integer,
  same_name boolean, of_company boolean
)
language sql stable security invoker set search_path = ''
as $$
  with
  -- 打った言葉を分ける：「府中駅(東京都)」→ head 府中駅・name 府中（末尾の「駅」を外したもの。漢字の混ざった名前なら、変換する前の
  -- 「えき」と、その打ちかけの「え」「えk」も：渋谷えk → 渋谷）・place 東京都。打ったとおりの字のまま（「ヶ」と「ケ」だけは、見分けて
  -- 書かれないので区別しない）
  typed as materialized (
    select whole, head, place, name
    from pg_catalog.translate(pg_catalog.lower(normalize(q, nfkc)), 'ヶ ', 'ケ') whole
    cross join lateral pg_catalog.split_part(whole, '(', 1) head
    cross join lateral pg_catalog.split_part(pg_catalog.split_part(whole, '(', 2), ')', 1) place
    cross join lateral pg_catalog.regexp_replace(head, case when head ~ '[㐀-鿿々]' then '([駅驛]|え[kき]?)$' else '[駅驛]$' end, '') name
  ),
  wanted as materialized (
    select name, place, same, kanji, readings, as_written, unfinished,
           array(select public.station_name_core(word) from pg_catalog.unnest(names) word) as cores,
           array(select public.fold_old_kanji(public.station_name_core(word)) from pg_catalog.unnest(names) word) as kanji_cores,
           -- 名前の一部として探す形。会社の中の 1 文字は、頭だけ（「JR新」→ 新宿。船橋市の「南海神」を、南海の「神」の付く駅と読まない）
           array(select public.station_part_pattern(word, companies is not null) from pg_catalog.unnest(names) word) as in_name,
           array(select public.station_part_pattern(public.station_name_core(word), companies is not null) from pg_catalog.unnest(names) word) as in_core,
           array(select public.station_part_pattern(word, false) from pg_catalog.unnest(public.station_search_words(whole)) word) as in_label,
           '%' || public.station_name_key(place) || '%' as at_place,
           -- 旧字・異体字もそろえた形は、頭か終わりだけ（「坂石」を、京阪石山の途中に当てない）。会社の中なら途中も
           case when companies is null
             then array(select pattern from pg_catalog.unnest(kanji) word cross join lateral (values (word || '%'), ('%' || word)) p(pattern))
             else array(select public.station_part_pattern(word, true) from pg_catalog.unnest(kanji) word)
           end as in_kanji,
           array(select public.station_reading_key(word) from pg_catalog.unnest(readings) word) as sounds,
           -- 読みの頭（別名〔てんじん〕や 2 つ目の読み〔こわた〕の頭も）
           array(
             select pattern from pg_catalog.unnest(parts) word cross join lateral (values (word || '%'), ('%(' || word || '%')) p(pattern) where not as_written
           ) as from_reading,
           -- 読みの一部としても、頭か終わりだけ（「いせの」を、向瀬上〔むかいせのうえ〕の途中に当てない）。別名〔(てんじん)〕の前後も。
           -- 数字で終わる言葉（しんじゅく3）は、続きの読みが決まらないので、頭だけ。会社の中なら途中も
           case when companies is null
             then array(
               select pattern from pg_catalog.unnest(parts) word cross join lateral public.station_reading_key(word) sound
               cross join lateral (values (sound || '%', true), ('%' || sound, false), ('%' || sound || '(%', false), ('%(' || sound || '%', false)) p(pattern, is_head)
               where is_head or pg_catalog.right(sound, 1) <> '%'
             )
             else array(select public.station_part_pattern(public.station_reading_key(word), true) from pg_catalog.unnest(parts) word)
           end as in_sound,
           -- 読みの頭に近いもの：かなの書き方だけが違う頭（おつ → 追浜〔おっぱま〕）と、打っている途中の続き——濁点・半濁点をあとから打つ前
           -- （いけふ → 池袋・さっぼ → 札幌）・「えき」の「え」まで（しぶやえ → 渋谷）
           array(select public.station_reading_key(word) || '%' from pg_catalog.unnest(parts) word) || array(
             select pattern from pg_catalog.unnest(readings) word
             cross join lateral (select pg_catalog.left(word, -1), pg_catalog.right(word, 1)) w(body, tail)
             cross join lateral (
               select public.station_reading_key(body || voiced) || '%'
               from (values
                 (pg_catalog.translate(tail, 'かきくけこさしすせそたちつってとはひふへほ', 'がぎぐげござじずぜぞだぢづづでどばびぶべぼ')),
                 (pg_catalog.translate(tail, 'はひふへほばびぶべぼ', 'ぱぴぷぺぽぱぴぷぺぽ'))
               ) v(voiced)
               union all
               select whole_reading from public.station_reading_key(body) sound
               cross join lateral (values (sound), (sound || '(%'), ('%(' || sound || ')%')) e(whole_reading)
               where tail = 'え'
             ) p(pattern)
             where unfinished
           ) as near_head,
           -- かなに混ざった数字（しんじゅく3ちょうめ）は、駅名の数で確かめる。3 と 13 は違う数（打っている途中の末尾の数字は、続きがあってよい）
           array(
             select '(^|[^0-9])' || digits[1] || case when digits[2] = '' then '' else '([^0-9]|$)' end
             from pg_catalog.regexp_matches(head, '([0-9]+)(.?)', 'g') digits where readings <> '{}'
           ) as numbers
    from typed
    cross join lateral public.station_search_words(name) names
    -- 同じ名前かは、「駅」を外さない形（登録名に「駅」が付く停留場：「富山駅」）と、送りがなを外した形（大通り → 大通）でも見る
    cross join lateral (
      select names || public.station_search_words(head) || array(select public.drop_okurigana(word) from pg_catalog.unnest(names) word)
    ) h(same)
    cross join lateral (select array(select distinct public.fold_old_kanji(word) from pg_catalog.unnest(same) word)) k(kanji)
    cross join lateral public.station_search_readings(q) typed_kana
    -- かなで打った言葉の読み。会社の中では、会社の呼び名の読みを付けた形も（けいせいうえ → 京成上野）
    cross join lateral (
      select typed_kana || array(select company_kana || word from pg_catalog.unnest(spoken) company_kana cross join lateral pg_catalog.unnest(typed_kana) word)
    ) r(readings)
    -- そのうち、名前の一部としても探すもの。「えき」を外して 1 字になる形は、同じ読みの駅だけに使う（「うえき」で「う」の付く駅を並べない）
    cross join lateral (
      select array(select word from pg_catalog.unnest(readings) with ordinality e(word, i) where i = 1 or pg_catalog.char_length(word) >= 2)
    ) p(parts)
    cross join lateral (
      select -- 字のままの駅を先にする言葉：かなだけでない言葉と、ひらがなとカタカナを打ち分けた言葉（「よみうりランド」は、読売ランド前より
             -- 京王よみうりランドが先）
             readings = '{}' or (name ~ '[ぁ-ゖ]' and name ~ '[ァ-ヺ]'),
             -- かなを打っている途中かもしれない（「駅」「えき」まで打てば、終わり）
             head = name and pg_catalog.cardinality(typed_kana) = 1
    ) o(as_written, unfinished)
  ),
  company as materialized (
    select pg_catalog.array_agg(distinct s.prefecture) as prefectures, -- その会社の駅がある都道府県
           -- 旧字の違いをそろえて、同じ名前とみる字。打ったとおりの字の頭に何かが付いた駅（本荘 → 羽後本荘）がその会社にあれば、
           -- 字の違う駅（本庄）は、同じ名前とみない
           case when pg_catalog.bool_or(
             pg_catalog.char_length(w.name) > 1 and s.search_key like w.at_place
             and n.base <> w.name and pg_catalog.right(n.base, pg_catalog.char_length(w.name)) = w.name
           ) then '{}' else (select kanji from wanted) end as same_kanji
    from public.stations s
    cross join wanted w
    cross join lateral pg_catalog.split_part(pg_catalog.translate(pg_catalog.lower(s.station_name), 'ヶ', 'ケ'), '（', 1) n(base)
    where companies is not null and pg_catalog.string_to_array(s.operators, '・') && companies
  ),
  -- 会社を渡したときに、すぐそばの駅を見るために：打った名前の駅（どの会社でも）の読みと場所
  namesakes as materialized (
    select pg_catalog.split_part(s.reading, '(', 1) as spoken, s.lon, s.lat
    from public.stations s
    cross join wanted w
    cross join company c
    where companies is not null and s.reading is not null and (s.name_key = any (w.same) or s.kanji_key = any (c.same_kanji))
  ),
  found as materialized (
    select s.grp, s.station_name, s.label, s.search_label, s.prefecture, s.municipality, s.lon, s.lat, s.pax_latest,
           n.written, m.of_company, m.of_company and (m.same or m.alike) or not m.of_company as same_name, m.same_reading,
           coalesce(s.reading like any (w.from_reading), false) as continues,
           case -- 名前の近さ
             -- 8 ほかの会社の、同じ名前の駅
             when not m.of_company then 8
             -- 1・2 同じ名前。書き方だけが違う別の駅（丸の内と丸ノ内・自由が丘と自由ヶ丘）は、打ったとおりの駅が先。かなは、同じ読みの駅
             when s.name_key = any (w.same) then case when pg_catalog.strpos(n.written, w.name) > 0 then 1 else 2 end
             when m.same_reading or (companies is not null and (m.same or m.alike)) then 2
             -- 3 打ったとおりの字を含む（新宿 → 西新宿）か、「ノ・ヶ・ツ」があるかだけの違い（四谷 → 四ツ谷）。
             --   かなは、読みの頭（しんじゅ → 新宿・たま → 多摩センター）か、書き方だけが違う同じ読み（おおどうり → 大通）
             when (w.as_written and pg_catalog.strpos(n.written, w.name) > 0) or s.name_core = any (w.cores)
               or s.reading like any (w.from_reading) or s.reading_key = any (w.sounds) then 3
             -- 4 旧字・異体字だけが違う、同じ名前（独協大学前 → 獨協大学前・神崎 → 神埼）
             when m.same then 4
             -- 5 かなで、読みの頭に近いもの（しぶやえ → 渋谷）か、同じかなを名前に含む駅（おおたか → 流山おおたかの森）
             when m.near_head or (w.readings <> '{}' and m.holds_name) then 5
             -- 6 書き方の違う字で含む（溝の口 → 武蔵溝ノ口・中州 → 中洲川端）。かなは、読みの終わり（うめだ → 大阪梅田）。
             --   会社の中では、旧字・異体字の違いのほかは 3 と分けない（乗降の多い順：JR溝の口 → 武蔵溝ノ口・溝口）
             when m.holds_name then case when companies is null then 6 else 3 end
             when m.sounds_like or s.kanji_key like any (w.in_kanji) or s.kanji_core = any (w.kanji_cores) then 6
             -- 7 県や会社の名前だけで当たる（東京都 → 渋谷）
             else 7
           end as near
    from public.stations s
    cross join wanted w
    cross join company c
    cross join lateral (
      select pg_catalog.translate(pg_catalog.lower(s.station_name), 'ヶ', 'ケ') as written, -- 登録名の字のまま
             pg_catalog.split_part(s.reading, '(', 1) as spoken                              -- 読み（後ろの別名〔てんじん〕は除く）
    ) n
    cross join lateral (
      select companies is null or pg_catalog.string_to_array(coalesce(s.operators, ''), '・') && companies as of_company,
             coalesce(n.spoken = any (w.readings), false) as same_reading,
             s.name_key = any (w.same) or s.kanji_key = any (c.same_kanji) or coalesce(n.spoken = any (w.readings), false) as same,
             s.reading_key like any (w.in_sound) and (w.numbers = '{}' or public.with_arabic_numbers(s.name_key) ~ all (w.numbers)) as sounds_like,
             s.reading_key like any (w.near_head) and (w.numbers = '{}' or public.with_arabic_numbers(s.name_key) ~ all (w.numbers)) as near_head,
             s.name_key like any (w.in_name) or s.name_core like any (w.in_core) as holds_name,
             -- 会社の中では、これも同じ名前とみる：「市」「駅」を付けた名前（阪急の茨木 → 茨木市・広電の広島 → 広島駅）と、すぐそば（約 2km）
             -- にある、同じ読みの別の書き方（地下鉄の札幌 → さっぽろ。離れた駅〔JR の長田と、千葉県の永田〕は別の駅）
             companies is not null and (
               pg_catalog.char_length(w.name) > 1 and s.kanji_key ~ '[市駅]$' and (
                 pg_catalog.left(s.kanji_key, -1) = any (w.kanji)
                 or coalesce(pg_catalog.regexp_replace(n.spoken, '(し|えき)$', '') = any (w.readings), false)
               )
               or exists (
                 select from namesakes k
                 where k.spoken = n.spoken and pg_catalog.abs(k.lon - s.lon) < 0.02 and pg_catalog.abs(k.lat - s.lat) < 0.02
               )
             ) as alike
    ) m
    where s.search_key like w.at_place and case
        when m.of_company then
          m.same or m.alike or m.holds_name or s.kanji_key like any (w.in_kanji) or s.kanji_core = any (w.kanji_cores) or m.sounds_like or m.near_head
        else m.same and s.prefecture = any (c.prefectures) -- ほかの会社の駅は、その会社の駅がある都道府県だけ（阪急の「中山」に、神奈川県の中山は出さない）
      end
      or companies is null and s.search_key like any (w.in_label)
  ),
  -- 打った名前。かなで打ったときは、その読みの駅の名前も（たていし → 立石）
  called as (
    select name from wanted
    union
    select pg_catalog.split_part(written, '（', 1) from found where same_reading
  ),
  -- 打ったとおりの字を含む駅で、いちばん乗降の多い駅。かなは、読みに含む駅で、続きのある駅〔はし → 橋本〕と、ほかの駅〔新橋〕から 1 つずつ。
  -- base は、後ろの（天神）などを除いた名前
  busiest as (
    select distinct on (f.continues) f.grp, f.pax_latest, f.continues, pg_catalog.split_part(f.written, '（', 1) as base
    from found f
    cross join wanted w
    where f.near = 3 or (f.near in (4, 6) and w.readings <> '{}')
    order by f.continues, f.pax_latest desc nulls last
  ),
  -- その駅がよく使われていて（1 日 1 万人以上）、同じ名前の駅よりずっと多ければ、先頭にする
  famous as (
    select b.grp
    from busiest b
    cross join wanted w
    where w.place = '' and b.pax_latest >= 10000
      and b.pax_latest > (select max(coalesce(pax_latest, 0)) from found where near <= 2) * case
        -- 10 倍（起点の駅の決まり〔src/ai/area/reach.ts〕と同じ）：人は頭の会社名や地名を省いて打つ（立石 → 京成立石・上本町 → 大阪上本町）。
        -- 前の 1 文字も足すと駅の名前になるなら、省いた形ではなく別の名前（新庄と上新庄・原町と京都河原町＝京都＋河原町）。
        -- 会社名まで打ったときは見ない（「JR本郷」は、広島県の本郷。幕張本郷ではない）
        when companies is null and exists (
          select from called c
          cross join lateral (select pg_catalog.char_length(c.name) as chars) n
          where n.chars >= 2 and pg_catalog.right(b.base, n.chars) = c.name
            and not exists (
              select from public.stations s
              where s.name_key = public.station_name_key(pg_catalog.right(b.base, n.chars + 1))
            )
        ) then 10
        -- 10 倍：かなの駅名を打っている途中（ひばり → ひばりヶ丘。読みが同じ、石川県の陽羽里より先）
        when w.unfinished and pg_catalog.starts_with(b.base, w.name) then 10
        -- 100 倍：漢字に変換する前の、ほかの駅名を打っている途中（しもきた → 下北沢。読みが同じ、青森県の下北より先）。
        -- 打ったかながそのまま駅名の駅（しんざ）や、乗降の数が分からず比べられない駅があれば、同じ読みの駅が先
        when w.unfinished and b.continues and not exists (select from found where near = 1 or (near = 2 and pax_latest is null)) then 100
      end
    order by b.pax_latest desc
    limit 1
  )
  select f.grp, f.station_name, f.label, f.search_label, f.prefecture, f.municipality, f.lon, f.lat, f.pax_latest, f.same_name, f.of_company
  from found f
  left join famous on famous.grp = f.grp
  where f.near < 8 or not exists (select from found where near <= 2) -- その会社に同じ名前の駅があれば、ほかの会社の駅は出さない
  order by famous.grp is null, f.near, f.pax_latest desc nulls last, f.grp collate "C"
  limit 10
$$;

comment on function public.station_part_pattern(text, boolean) is '名前や読みの一部として探す like の形。search_company_stations が使う。';
comment on function public.search_company_stations(text, text[], text[]) is
  '駅名の検索（会社の駅の中から探せる）。companies は S12 の会社名（null なら全部の駅から）・spoken はその会社の呼び名の読み。search_stations とアプリが使う。';

grant execute on function public.station_part_pattern(text, boolean), public.search_company_stations(text, text[], text[]) to anon, authenticated;

-- 打ったとおりの言葉だけの検索（前の定義は 20261225122000）。引数・返り値は前と同じ
create or replace function public.search_stations(q text)
returns table (
  grp text, station_name text, label text, search_label text, prefecture text,
  municipality text,
  lon double precision, lat double precision, pax_latest integer
)
language sql stable security invoker set search_path = ''
as $$
  select f.grp, f.station_name, f.label, f.search_label, f.prefecture, f.municipality, f.lon, f.lat, f.pax_latest
  from public.search_company_stations(q, null) with ordinality f(
    grp, station_name, label, search_label, prefecture, municipality, lon, lat, pax_latest, same_name, of_company, place)
  order by f.place
$$;
