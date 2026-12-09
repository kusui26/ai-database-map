-- 261208 地点のまわり PR-5 — 住所（町丁目）の代表点（docs/261208_PLAN_point_area.md §9・②-4）。
--
-- 国土交通省「位置参照情報ダウンロードサービス」の大字・町丁目レベル位置参照情報（2025 年度版・19.0b・JGD2000）を 1 表に持ち、
-- 地図の検索欄（駅名・住所で検索）と AI の住所の問いが、町丁目 → 代表点を**自前の DB だけで**引く（住所を外のサービスに送らない）。
--
-- 設計上の要点：
--  ・表は pipeline/build_towns.ts が作り（data/derived/towns.csv）、pipeline/load_towns.py が入れる。列の並びは
--    build_towns.ts の TOWN_COLUMNS と同じ（ずれると投入が止まる）
--  ・key は探すための形（共通 API と同じ関数 src/domain/towns/key.ts の townKey）。照合順序を "C" にして、前方一致を
--    B 木の範囲（key >= 鍵 and key < 鍵 || U+10FFFF）で引く——引数の LIKE は計画の時に鍵が分からず索引を使えないため
--  ・代表点は「町丁目の範囲の中の 1 点（中央とは限らない）・水の上ではない」（製品仕様）。整備は都市計画区域の範囲だけ
--    （位置参照情報利用約款）で、全国の町丁目がそろってはいない
--  ・探す言葉は関数の引数で受けるだけで、表にも記録にも残さない。関数は読むだけ（security invoker・search_path は空）
--  ・新しい表と関数を足すだけ（既存の表・関数は変えない）＝アプリより先に当ててよい

-- 1) 表
create table public.towns (
  code      text primary key check (code ~ '^[0-9]{12}$'),
  pref_code text not null check (pref_code ~ '^[0-9]{2}$'),
  pref_name text not null,
  muni_code text not null check (muni_code ~ '^[0-9]{5}$'),
  muni_name text not null,
  name      text not null check (name <> ''),
  key       text collate "C" not null check (key <> ''),
  kind      smallint not null check (kind between 0 and 3),
  lon       double precision not null check (lon between 122 and 154),
  lat       double precision not null check (lat between 20 and 46)
);

comment on table public.towns is
  '町丁目の代表点（位置参照情報 大字・町丁目レベル 2025 年度版・国土交通省・JGD2000）。検索欄と AI の住所の問いが読む。';
comment on column public.towns.code is '大字町丁目コード（市区町村コード 5 桁＋7 桁）。';
comment on column public.towns.muni_name is '市区町村名（政令市は区まで「横浜市港北区」・郡を含む「佐波郡玉村町」）。';
comment on column public.towns.name is '大字町丁目名（原典のまま・丁目は漢数字「日吉本町三丁目」）。';
comment on column public.towns.key is '探すための形（src/domain/towns/key.ts の townKey：NFKC・空白と頭の大字/字を外す・算用数字を漢数字・ヶ/が→ケ・の/之→ノ）。';
comment on column public.towns.kind is '大字・字・丁目区分（0 通称・1 大字・2 字・3 丁目）。';

-- 前方一致（鍵だけ・市区町村で絞って）。照合順序は列の "C"（バイト順＝コードポイント順）。
create index towns_key_idx on public.towns (key);
create index towns_muni_key_idx on public.towns (muni_code, key);

-- 2) 守り（mesh_cells と同じ形）：RLS を有効に・匿名でも読み取り可（公開データ）・書き込みの権限は外す
alter table public.towns enable row level security;
create policy "towns は匿名でも読み取り可" on public.towns for select to anon, authenticated using (true);
revoke insert, update, delete, truncate, references, trigger on public.towns from anon, authenticated;
grant select on public.towns to anon, authenticated;

-- 3) 鍵の前方一致（検索欄）。in_muni_codes・in_pref_code は絞り込み（null＝絞らない）。
--    並びは、地図の中心（in_lon・in_lat）があれば近い段から（約 5km ごと・「日吉」を横浜で探せば港北区の日吉が先・北海道の
--    日吉は後ろ）、同じ段の中は「鍵が同じもの → 鍵の短いもの → コード順（同じ大字の丁目は一・二・三…の順）」。件数は 1〜50。
--    近さは経度を緯度の cos で縮めた平面の距離（度）を 0.045 度（約 5km）で割った段（並べるだけなので測地線は要らない。
--    段にしないと、同じ大字の丁目が距離のわずかな差で「三・二・一・四」と並ぶ）。
create function public.search_towns(
  in_key        text,
  in_muni_codes text[] default null,
  in_pref_code  text default null,
  in_lon        double precision default null,
  in_lat        double precision default null,
  in_limit      integer default 20
)
returns table (
  code      text,
  pref_name text,
  muni_code text,
  muni_name text,
  name      text,
  kind      smallint,
  lon       double precision,
  lat       double precision
)
language sql stable security invoker set search_path = ''
as $$
  select t.code, t.pref_name, t.muni_code, t.muni_name, t.name, t.kind, t.lon, t.lat
  from public.towns t
  where coalesce(in_key, '') <> ''
    and t.key >= in_key
    and t.key < in_key || chr(1114111)
    and (in_muni_codes is null or t.muni_code = any(in_muni_codes))
    and (in_pref_code is null or t.pref_code = in_pref_code)
  order by
    case
      when in_lon is null or in_lat is null then 0
      else floor(sqrt(power((t.lon - in_lon) * cos(radians(in_lat)), 2) + power(t.lat - in_lat, 2)) / 0.045)
    end,
    (t.key = in_key) desc,
    char_length(t.key),
    t.code
  limit least(greatest(coalesce(in_limit, 20), 1), 50)
$$;

comment on function public.search_towns(text, text[], text, double precision, double precision, integer) is
  '町丁目を鍵の前方一致で探す（検索欄）。鍵は src/domain/towns/key.ts の townKey で作った形。地図の中心があれば近い順。最大 50 件。';

-- 4) コードで引く（町丁目の円 town:コード@m の解決・地図の URL の町丁目）。最大 100 件。
create function public.towns_by_codes(in_codes text[])
returns table (
  code      text,
  pref_name text,
  muni_code text,
  muni_name text,
  name      text,
  kind      smallint,
  lon       double precision,
  lat       double precision
)
language sql stable security invoker set search_path = ''
as $$
  select t.code, t.pref_name, t.muni_code, t.muni_name, t.name, t.kind, t.lon, t.lat
  from public.towns t
  where t.code = any((in_codes)[1:100])
  order by t.code
$$;

comment on function public.towns_by_codes(text[]) is '町丁目をコードで引く（最大 100 件）。';

-- 5) 鍵の完全一致（AI の住所の問い：問いの文から作った候補の鍵をまとめて引く）。最大 200 件。
create function public.towns_by_keys(in_keys text[])
returns table (
  code      text,
  pref_name text,
  muni_code text,
  muni_name text,
  name      text,
  kind      smallint,
  lon       double precision,
  lat       double precision,
  key       text
)
language sql stable security invoker set search_path = ''
as $$
  select t.code, t.pref_name, t.muni_code, t.muni_name, t.name, t.kind, t.lon, t.lat, t.key::text
  from public.towns t
  where t.key = any((in_keys)[1:100])
  order by t.code
  limit 200
$$;

comment on function public.towns_by_keys(text[]) is '町丁目を鍵の完全一致でまとめて引く（候補の鍵は最大 100・最大 200 件）。';

-- 6) 市区町村の一覧（住所の頭の都道府県・市区町村を読むため・約 1,900）。1,000 行の上限を避けて jsonb 1 つで返す。
create function public.town_municipalities()
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'pref_code', m.pref_code,
      'pref_name', m.pref_name,
      'muni_code', m.muni_code,
      'muni_name', m.muni_name
    ) order by m.muni_code),
    '[]'::jsonb
  )
  from (select distinct pref_code, pref_name, muni_code, muni_name from public.towns) m
$$;

comment on function public.town_municipalities() is
  '町丁目の表にある市区町村（都道府県・市区町村のコードと名前）。住所の頭の都道府県・市区町村を読む索引。';

grant execute on function public.search_towns(text, text[], text, double precision, double precision, integer)
  to anon, authenticated;
grant execute on function public.towns_by_codes(text[]) to anon, authenticated;
grant execute on function public.towns_by_keys(text[]) to anon, authenticated;
grant execute on function public.town_municipalities() to anon, authenticated;
