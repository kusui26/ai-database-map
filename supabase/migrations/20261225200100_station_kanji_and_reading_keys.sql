-- 2026-12-25 駅名の検索で、会社名つき・旧字の違い・ひらがなから駅を見つける（2/3）旧字と読みの鍵を入れる（分ける理由は 1/3 の頭）。
--
-- 前の検索が使う関数と列（station_name_key・name_key など）は変えない。鍵の列は、3/3 の検索だけが使う。
--
-- 戻すとき（3/3 を戻して確定したあと。1/3 の頭も読む）：fill_station_search_keys とトリガー（create or replace）を前の定義（20261225122000）に
-- 戻し、足した関数 5 つを落とす。

-- トリガーを替えるロック（書き込みと自動の掃除を待つ。読み取りは待たない）を始められなければ、1.5 秒で諦める
set lock_timeout = '1500ms';

-- 1) 旧字・異体字を、同じ字にそろえる（書き方の違う地名も）。3 つの表は、左の字を、同じ位置の右の字にする。
--    入れなかった組：大／太（大田と太田・大平と太平が混ざる）、丘／岡（藤が丘と藤岡）、郷／里
create function public.fold_old_kanji(txt text)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select pg_catalog.replace(pg_catalog.regexp_replace(
    pg_catalog.translate(pg_catalog.translate(pg_catalog.translate(txt,
      -- 旧字体（OpenCC の新字体の表のうち、駅名・会社名に出る字。下の 2 つの表にあるものは除く）
      '萬與兩竝乘亂龜豫亙佛會傳體餘兔兒內圓劍勞敕區醫嚴參雙臺吳團圖國圈鹽增賣奧姊姬學寶實' ||
      '寢壽專將屬嶽峽峯巢卷帶廳廣莊牀辨辯瓣彌當彥德應戀恆惠戰戶纔拂拔拜擧舉挾插攝齊齋舊' ||
      '晚曉曆曾條來榮櫻枡棧檜檢榆樓樂樣槇權橫歡步歲氣冰澤淨淺濱淚澁澀溪溫濕溼滿瀧潛瀨點' ||
      '爲燒狀獨狹貓產疊發縣眞硏禮祿禪棱稻穗龍絲經縱繪續總綠緖繩繫羣臟舍蘆藝藏藥蟲蠶螢衞霸' ||
      '覺觀譽讀豐輕邊聯遙郞鄕鄉釋鐵錢關雜靈靜穎顏餠驛騷驗髮鷄雞麥黃黑',
      '万与両並乗乱亀予亘仏会伝体余兎児内円剣労勅区医厳参双台呉団図国圏塩増売奥姉姫学宝実' ||
      '寝寿専将属岳峡峰巣巻帯庁広荘床弁弁弁弥当彦徳応恋恒恵戦戸才払抜拝挙挙挟挿摂斉斎旧' ||
      '晩暁暦曽条来栄桜桝桟桧検楡楼楽様槙権横歓歩歳気氷沢浄浅浜涙渋渋渓温湿湿満滝潜瀬点' ||
      '為焼状独狭猫産畳発県真研礼禄禅稜稲穂竜糸経縦絵続総緑緒縄繋群臓舎芦芸蔵薬虫蚕蛍衛覇' ||
      '覚観誉読豊軽辺連遥郎郷郷釈鉄銭関雑霊静頴顔餅駅騒験髪鶏鶏麦黄黒'),
      -- 異体字（同じ字の別の形。機種や変換で、どちらも出る）
      '諌壷渕渊舘薮篭祗俱麴鴬竃簞屛萠蕊皷檪枦巖迩舩嵜﨑濵邉栁髙𠮷嶋嶌冨埜驒禰礪萊頸鰺瀦冲鴈曵苅栢薗',
      '諫壺淵淵館藪籠祇倶麹鶯竈箪屏萌蘂鼓櫟櫨巌邇船崎崎浜辺柳高吉島島富野騨祢砺莱頚鯵潴沖雁曳刈柏園'),
      -- 地名で書き分けが揺れる字・書き違えやすい字（大阪と大坂・中洲と中州・心斎橋と心斉橋・塩竈市と本塩釜・聖蹟と聖跡・
      -- 武庫之荘と武庫之庄・常盤平と常磐平・辰巳と辰己）
      '阪洲埼碕附涌箇蹟趾竈巌斉舟荘樟祁岨磐巳已',
      '坂州崎崎付湧個跡址釜岩斎船庄楠祈阻盤己己'),
    -- 駅と、史跡・町・区とで、書き方の違う地名：太宰府と大宰府・太刀洗と大刀洗・大阪阿部野橋と阿倍野
    '大(?=宰府|刀洗)', '太', 'g'), '阿部野', '阿倍野')
$$;

-- 2) 打った言葉の送りがなを外す：大通り → 大通・勝ちどき → 勝どき。登録名には無くても、かなから変換すると、送りがなの付いた形が先に出る
create function public.drop_okurigana(txt text)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select pg_catalog.regexp_replace(txt, '(通)り|(勝)ち(?=どき)', '\1\2', 'g')
$$;

-- 3) 読み。駅の読みも、打った言葉も、ひらがなにして比べる（空白と「・」は除く）
create function public.to_hiragana(txt text)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select pg_catalog.translate(
    normalize(txt, nfkc),
    'ァアィイゥウェエォオカガキギクグケゲコゴサザシジスズセゼソゾタダチヂッツヅテデトドナニヌネノハバパヒビピフブプヘベペホボポマミムメモャヤュユョヨラリルレロヮワヰヱヲンヴヵヶ ・',
    'ぁあぃいぅうぇえぉおかがきぎくぐけげこごさざしじすずせぜそぞただちぢっつづてでとどなにぬねのはばぱひびぴふぶぷへべぺほぼぽまみむめもゃやゅゆょよらりるれろゎわゐゑをんゔゕゖ')
$$;

-- 読みの鍵：かなの書き方の違いを消した形。小さい字 → 大きい字、づ → ず・ぢ → じ、お段のあとの「う」→ お（おおどおり と おおどうり）。
-- 別名の付いた読み（にしてつふくおか(てんじん)）は、続けて読んだ形（にしてつふくおかてんじん）も後ろに足す
create function public.station_reading_key(txt text)
returns text
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select case when key like '%(%' then key || '(' || pg_catalog.translate(key, '()', '') else key end
  from pg_catalog.regexp_replace(
    pg_catalog.translate(public.to_hiragana(txt), 'ぁぃぅぇぉっゃゅょゎゕゖゔゐゑをぢづ', 'あいうえおつやゆよわかけぶいえおじず'),
    '([おこそとのほもよろごぞどぼぽ])う', '\1お', 'g') key
$$;

-- 打った言葉 → 探す読み。かなだけの言葉のときだけ（ほかは空。末尾の「駅」と括弧は見ない）。1 つ目は打ったとおり、「しんじゅくえき」なら
-- 2 つ目に「えき」を外した形。変換の途中の「しんj」は、かなになったところ（しん）——検索欄は、変換を決める前の字でも探しに来る。
-- 数字は、読み方が決まらない（24 は「にじゅうよ」）ので、like の % にする：「しんじゅく3ちょうめ」→ しんじゅく%ちょうめ（数は、検索が駅名で確かめる）
create function public.station_search_readings(txt text)
returns text[]
language sql immutable parallel safe security invoker set search_path = ''
as $$
  select case
    when kana ~ '[ぁ-ゔ]' is not true then '{}'::text[]
    when kana ~ '.えき$' then array[kana, pg_catalog.regexp_replace(kana, 'えき$', '')]
    else array[kana]
  end
  from pg_catalog.substring(public.to_hiragana(txt), '^([ぁ-ゔー0-9]+)[a-z]*[駅驛]?(\(|$)') typed
  cross join lateral pg_catalog.regexp_replace(typed, '[0-9]+', '%', 'g') kana
$$;

comment on function public.to_hiragana(text) is 'カタカナをひらがなに（空白と「・」は除く）。駅の読みの検索が使う。';
comment on function public.station_reading_key(text) is
  '読みを比べるための鍵（かなの書き方の違いを消した形）。stations の reading_key と search_company_stations が使う。';
comment on function public.station_search_readings(text) is
  'かなで打った言葉を、駅の読み（reading）の中から探す言葉にする（かなだけでなければ空）。search_company_stations が使う。';

comment on function public.drop_okurigana(text) is
  '打った駅名の送りがなを外す（大通り → 大通・勝ちどき → 勝どき）。search_company_stations が使う。';
comment on function public.fold_old_kanji(text) is
  '旧字体・異体字と、地名で書き分けが揺れる字を、1 つの字にそろえる（獨 → 独・渕 → 淵・阪 → 坂）。stations の kanji_key・kanji_core と search_company_stations が使う。';

grant execute on function
  public.drop_okurigana(text),
  public.fold_old_kanji(text),
  public.to_hiragana(text),
  public.station_reading_key(text),
  public.station_search_readings(text)
to anon, authenticated;

-- 4) 駅を入れる・名前や読みを変えるときに、鍵を入れるトリガー（前の定義は 20261225122000）と、いまの駅への入れ直し
create or replace function public.fill_station_search_keys()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  new.name_key := public.station_name_key(new.station_name);
  new.name_core := public.station_name_core(new.station_name);
  new.search_key := public.station_name_key(new.search_label);
  new.kanji_key := public.fold_old_kanji(pg_catalog.translate(new.name_key, '()', '')); -- 別名の括弧も外す（西鉄福岡（天神）→ 西鉄福岡天神）
  new.kanji_core := public.fold_old_kanji(new.name_core);
  new.reading_key := public.station_reading_key(new.reading);
  return new;
end
$$;

comment on function public.fill_station_search_keys() is
  '駅の検索用の鍵（name_key・name_core・search_key・kanji_key・kanji_core・reading_key）を入れるトリガー。';

create or replace trigger stations_fill_search_keys
  before insert or update of station_name, search_label, reading on public.stations
  for each row execute function public.fill_station_search_keys();

update public.stations set station_name = station_name;

reset lock_timeout;
