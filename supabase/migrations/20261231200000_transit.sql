-- 261231 バスが 1 路線だけの場所 — 数えた結果を入れる表と、全国・まち・路線・場所を読む関数（docs/transit_data.md §10）。
--
-- 駅が遠く、歩いて行ける定時のバスが 1 路線だけの場所に、何人が住むか。数えるのは pipeline/build_transit.py（決まりは transit_rules.py）で、
-- ここには数えた結果だけを、pipeline/load_transit.py が入れる。
--
-- 設計上の要点：
--  ・**停留所の名前と位置は入れない。** 公共交通オープンデータ基本ライセンスは、元のデータの全部か大部分を復元できる形で公開することを
--    禁じている。場所を聞かれたら、その 250m のセルから歩いて行ける停留所に来る路線で答える
--  ・言葉：この DB の town は町丁目（towns 表）なので、市区町村は municipality・muni_code と呼ぶ（政令指定都市は区ごと）。
--    transit_lines は定時のバスの路線で、鉄道の路線（lines 表）とは別のもの
--  ・transit_cells は 1 セル 1 行。セル × 路線の組（314 万）を 1 行ずつ持つと、行の見出しと索引だけで 200MB を超えるので、来る路線は
--    smallint の配列 arrivals にまとめて持つ。並びの約束を知るのは、書く側の pipeline/transit_db_tables.py と、読む関数 transit_arrivals
--    だけ（1 列目が路線の番号であることは、沿線のセルを引く索引と transit_line も使う）
--  ・人の住んでいないセルも、歩いて行ける公共交通があれば入れる（muni_code は null）。地図のどこを押しても答えられるように。
--    **表に無いセルは「歩いて行ける駅もバス停も見つからない所」**
--  ・人の数は小数のまま持つ。四捨五入は共通 API が出すときに 1 回だけ（丸めてから足すと合計がずれる）
--  ・路線の番号 line_no は DB の中だけのもの（入れるたびに振り直す）。外には id（「事業者｜路線名」から作る。取り直しても変わらない）を出す
--  ・新しい表と関数を足すだけ（既存の表・関数は変えない）＝アプリより先に当ててよい。既存の表を参照する外部キーも置かない
--    （stations や areas を入れ直しても、この表は消えない）
--  ・セルの表から市区町村と路線への外部キーは置かない（167 万行の検査が投入を遅くする）。つながりは load_transit.py が入れる前に確かめる
--  ・戻すとき：この migration が足した 8 つの表と 7 つの関数を drop するだけ

-- 1) 数えたときの条件と、全国の値（1 行だけ）。
create table public.transit_edition (
  id               smallint primary key default 1,
  taken_on         date not null,
  official_list_on date not null,
  meta             jsonb not null,
  history          jsonb not null,
  loaded_at        timestamptz not null default now(),
  constraint transit_edition_one_row check (id = 1)
);

comment on table public.transit_edition is
  'バスが 1 路線だけの場所：いま入っているデータの版（1 行だけ）。時刻表を取った日・数えた期間・全国の値・昔との比べ。';
comment on column public.transit_edition.taken_on is '時刻表を取った日。まち・路線・場所の関数も、答えに添えて返す。';
comment on column public.transit_edition.official_list_on is '国の「交通空白」等リストアップ一覧表の集計の日（transit_official_list）。';
comment on column public.transit_edition.meta is 'build_transit.py の meta.json のとおり（snapshot ＝時刻表を取った日・window ＝数えた期間・national ＝全国の値）。';
comment on column public.transit_edition.history is 'backtest_transit.py の backtest.json のとおり（since2010 ＝ 2010 年との比べ・since2023 ＝ 4 年前との比べ）。';

-- 2) まち（市区町村。政令指定都市は区ごと・1,891 行）。人は、そのまちに住む人だけで数える。
create table public.transit_municipalities (
  muni_code       text primary key,
  people          double precision not null,
  people75        double precision not null,
  rail            double precision not null,
  many            double precision not null,
  booked          double precision not null,
  one             double precision not null,
  none            double precision not null,
  booked_only     double precision not null,
  served          double precision not null,
  one_2025        double precision not null,
  one75_2025      double precision not null,
  one_2030        double precision not null,
  one75_2030      double precision not null,
  one_2035        double precision not null,
  one75_2035      double precision not null,
  one_2040        double precision not null,
  one75_2040      double precision not null,
  one_2045        double precision not null,
  one75_2045      double precision not null,
  one_2050        double precision not null,
  one75_2050      double precision not null,
  one_flood       double precision not null,
  one_timed       double precision not null,
  lines           integer not null,
  timed_lines     integer not null,
  one_weekday     real,
  one_no_saturday double precision,
  one_no_sunday   double precision,
  zero            text,
  few_stops       boolean not null,
  constraint transit_municipalities_code check (muni_code ~ '^[0-9]{5}$'),
  constraint transit_municipalities_zero check (zero in ('served', 'other')),
  constraint transit_municipalities_lines check (timed_lines between 0 and lines)
);

comment on table public.transit_municipalities is
  'まち（市区町村・政令指定都市は区ごと）の、歩いて行ける公共交通で分けた人の数（2025 年の推計・250m のセルを足したもの）。列は towns.csv と同じ。';
comment on column public.transit_municipalities.rail is 'いま列車の来る駅が 1km 以内の人。5 つの分け方（rail・many・booked・one・none）の和 ＝ people。';
comment on column public.transit_municipalities.many is '駅は遠く、500m 以内に来る定時のバスが 2 路線以上の人。';
comment on column public.transit_municipalities.booked is '駅は遠く、定時のバスは 1 路線か 0 で、1km 以内に予約制の交通の乗り場か船の港がある人。';
comment on column public.transit_municipalities.one is '駅は遠く、500m 以内に来る定時のバスが 1 路線だけの人（予約制の乗り場や港が近い所は除く）。';
comment on column public.transit_municipalities.none is 'どれも見つからない人（公開データに載っていない交通があるかもしれない）。';
comment on column public.transit_municipalities.booked_only is 'booked のうち、定時のバス停が見つからない人。';
comment on column public.transit_municipalities.served is '駅（1km）か、定時のバス停（500m）まで歩ける人（交通カバー率のもと）。';
comment on column public.transit_municipalities.one_flood is '1 路線だけの場所の人のうち、洪水（想定最大規模）の想定区域に住む人（セルの中の区域の割合で分ける）。';
comment on column public.transit_municipalities.one_timed is '1 路線だけの場所の人のうち、本数の分かる（時刻表のある）路線の人。';
comment on column public.transit_municipalities.lines is '歩いて行ける停留所に、平日に来る路線の数。timed_lines はそのうち時刻表のあるもの。';
comment on column public.transit_municipalities.one_weekday is '1 路線だけの場所（時刻表のある所）の、まん中の人の平日の本数（片道）。無ければ null。';
comment on column public.transit_municipalities.one_no_sunday is '1 路線だけの場所（時刻表のある所）で、日曜に 1 本も来ない人。one_no_saturday は土曜。時刻表のある所が無ければ null。';
comment on column public.transit_municipalities.zero is '1 路線だけの場所の人が 0 人のまちのわけ：served ＝ 9 割以上の人が駅か 2 路線以上のバスまで歩ける・other ＝ バス停の見つからない場所や予約制の場所が多い。1 人でもいれば null。';
comment on column public.transit_municipalities.few_stops is '停留所のデータが、2010 年度の 1 割以下に減ったまち（予約制に替わったのか、データの抜けなのかは分からない）。';

-- 3) 路線（定時のバス・2 万行）。
create table public.transit_lines (
  line_no     smallint primary key,
  id          text not null unique,
  operator    text not null,
  name        text not null,
  source      text not null,
  bundled     boolean not null,
  checked_on  date,
  stops       integer not null,
  weekday     real,
  saturday    real,
  sunday      real,
  days        smallint,
  first       text,
  last        text,
  along       double precision not null,
  far         double precision not null,
  towns       integer not null,
  only_2025   double precision not null,
  only_2030   double precision not null,
  only_2035   double precision not null,
  only_2040   double precision not null,
  only_2045   double precision not null,
  only_2050   double precision not null,
  only75_2025 double precision not null,
  only75_2030 double precision not null,
  only75_2035 double precision not null,
  only75_2040 double precision not null,
  only75_2045 double precision not null,
  only75_2050 double precision not null,
  constraint transit_lines_id check (id ~ '^[0-9a-f]{10}$'),
  constraint transit_lines_source check (source in ('timetable', 'national', 'rail_bus')),
  constraint transit_lines_timed check ((source = 'timetable') = (weekday is not null)),
  constraint transit_lines_checked check (source <> 'timetable' or checked_on is null)
);

comment on table public.transit_lines is
  '定時のバスの路線（事業者 × 路線名）と、沿線に住む人・その路線しか来ない場所に住む人。鉄道の路線は lines 表。';
comment on column public.transit_lines.line_no is 'この DB の中だけの番号（入れるたびに振り直す）。外には id を出す。';
comment on column public.transit_lines.source is '出どころ：timetable ＝時刻表・national ＝国のバス停データ（2022 年度）・rail_bus ＝とまっている列車の代わりのバス。本数が分かるのは timetable だけ。';
comment on column public.transit_lines.bundled is 'いくつもの系統を 1 つの名前にまとめたもの（「8・51・58」など）。2 路線以上とみなす。';
comment on column public.transit_lines.checked_on is '時刻表の無い路線が、いまも走っていると案内で確かめた日。null なら、国のデータ（2022 年度）のまま。';
comment on column public.transit_lines.stops is '停留所の数（行きと帰りの乗り場を別に数えるものもある）。';
comment on column public.transit_lines.weekday is '平日 1 日の片道の本数（いちばん多い停留所の値・月〜金の平均）。';
comment on column public.transit_lines.days is '平日のうち走る日の数（0〜5。0 は土日だけの路線）。';
comment on column public.transit_lines.first is 'どこかの停留所をいちばん早く出る時刻（HH:MM:SS）。last はいちばん遅く出る時刻（24 時を越えると 25:10:00 のように書く）。';
comment on column public.transit_lines.along is '停留所から 500m 以内に住む人（平日に来る路線だけ・2025 年の推計）。far はそのうち駅が遠い人。';
comment on column public.transit_lines.towns is '沿線の人が住むまち（市区町村）の数。';
comment on column public.transit_lines.only_2025 is '駅が遠く、この路線しか来ない場所に住む人（年ごとの将来推計。いまの路線が 1 本も変わらなかったら、の姿）。only75_ は 75 歳以上。';

-- 4) 地区 × 路線（1 路線だけの場所だけ・5.6 万行）。
create table public.transit_districts (
  muni_code     text not null references public.transit_municipalities (muni_code),
  district      text not null,
  line_no       smallint not null references public.transit_lines (line_no),
  people_2025   double precision not null,
  people_2030   double precision not null,
  people_2035   double precision not null,
  people_2040   double precision not null,
  people_2045   double precision not null,
  people_2050   double precision not null,
  people75_2025 double precision not null,
  people75_2030 double precision not null,
  people75_2035 double precision not null,
  people75_2040 double precision not null,
  people75_2045 double precision not null,
  people75_2050 double precision not null,
  flood         double precision not null,
  km2           double precision not null,
  cells         integer not null,
  weekday       real,
  saturday      real,
  sunday        real,
  row           smallint not null,
  col           smallint not null,
  primary key (muni_code, district, line_no)
);

create index transit_districts_line_no_idx on public.transit_districts (line_no);

comment on table public.transit_districts is
  '駅が遠く、バスが 1 路線だけの場所の、地区（国勢調査の町名）× 路線ごとの人・75 歳以上・洪水の想定区域の人・面積・本数。';
comment on column public.transit_districts.flood is '洪水（想定最大規模）の想定区域に住む人。';
comment on column public.transit_districts.km2 is '人の住むセルの面積の和（地区の全部の広さではない）。';
comment on column public.transit_districts.weekday is '平日の片道の本数（その地区のまん中の人が歩いて行ける停留所の値）。時刻表の無い路線は null。';
comment on column public.transit_districts.row is '人がいちばん多いセル（地図に地区の名前を置く所）。row・col の数え方は transit_cells と同じ。';

-- 5) 250m のセル（167 万行）。人の住むセル（116 万）と、人は住んでいないが歩いて行ける公共交通のあるセル（51 万）。
create table public.transit_cells (
  row       smallint not null,
  col       smallint not null,
  lines     smallint not null,
  line_no   smallint,
  booked    boolean not null,
  kind      text not null,
  muni_code text,
  district  text,
  arrivals  smallint[],
  primary key (row, col),
  constraint transit_cells_kind check (kind in ('rail', 'many', 'booked', 'one', 'none')),
  constraint transit_cells_only_line check ((kind = 'one') = (line_no is not null))
);

-- まちのセル（地図の色分け）は、まちごとに続けて入れる。路線のセル（沿線）は、配列の 1 列目（路線の番号）の索引で引く。
create index transit_cells_muni_code_idx on public.transit_cells (muni_code) where muni_code is not null;
create index transit_cells_arrivals_idx on public.transit_cells using gin ((arrivals[:][1:1]));

comment on table public.transit_cells is
  '250m のセルごとの、歩いて行ける公共交通の分け方と、来る路線。表に無いセルは「歩いて行ける駅もバス停も見つからない所」。';
comment on column public.transit_cells.row is '緯度 0 度から数えた行（南端の緯度 ＝ row / 480 度）。mesh_cells_250 と同じ。';
comment on column public.transit_cells.col is '経度 100 度から数えた列（西端の経度 ＝ 100 ＋ col / 320 度）。';
comment on column public.transit_cells.lines is '平日に来る定時のバスの路線の数（いくつもの系統をまとめた名前は 2 と数える）。';
comment on column public.transit_cells.line_no is '1 路線だけのセル（kind ＝ one）の、その路線。';
comment on column public.transit_cells.booked is '1km 以内に、予約制の交通の乗り場か船の港がある。';
comment on column public.transit_cells.kind is '分け方：rail 駅の近く・many 2 路線以上・booked 予約制か船がある・one 1 路線だけ・none 見つからない。';
comment on column public.transit_cells.muni_code is 'セルの中心のある市区町村。人の住んでいないセルは null。';
comment on column public.transit_cells.district is '地区の名前（セルの中で人がいちばん多い町名）。人の住んでいないセルは null。';
comment on column public.transit_cells.arrivals is '500m 以内に来る路線ごとに {路線の番号, 月〜金の片道の本数の合計, 土曜の本数, 日曜の本数}。本数の分からない路線は −1。無ければ null。読むのは transit_arrivals。';

-- 6) 使った時刻表（出典と許諾・画面の一覧に全部を出す）。
create table public.transit_sources (
  key         text primary key,
  source      text not null,
  operator    text not null,
  name        text not null,
  license     text not null,
  license_url text not null,
  credit_url  text,
  page        text not null,
  valid_from  date,
  valid_to    date,
  fetched_at  timestamptz not null,
  booked_only boolean not null,
  basis       text,
  stops       integer not null,
  lines       integer not null,
  constraint transit_sources_source check (source in ('odpt', 'repo', 'site', 'flex'))
);

comment on table public.transit_sources is
  '使った時刻表（GTFS・GTFS-JP・GTFS-Flex）1 つずつの事業者・許諾・出典・取った日時。停留所の一覧は入れない。';
comment on column public.transit_sources.source is '置き場：odpt 公共交通オープンデータセンター・repo GTFS データリポジトリ・site 市町村や会社のサイト・flex 予約制の交通（公共交通オープンデータセンター）。';
comment on column public.transit_sources.booked_only is '予約制の交通の乗り場の場所だけを使ったもの。';
comment on column public.transit_sources.basis is '本数を数えた週：window ＝決めた期間の中・past ＝有効期間が先に終わるので、終わりに近い週・future ＝始まりに近い週。乗り場だけのものは null。';

-- 7) いま列車の来ない駅（廃止された駅と、長くとまっている区間の駅）。「いちばん近い駅」に選ばない。
create table public.transit_closed_stations (
  grp          text primary key,
  station_name text not null
);

comment on table public.transit_closed_stations is
  '駅の一覧（stations）のうち、いま列車の来ない駅。駅の一覧には、乗降客数の推移を残すために、廃止された駅も入っている。';

-- 8) 国の「交通空白」等リストアップ一覧表（地域の足）。市区町村が国に届けたもの。
create table public.transit_official_list (
  muni_code       text primary key,
  gap_areas       integer,
  gap_running     integer,
  gap_preparing   integer,
  gap_considering integer,
  gap_people_k    integer,
  gap_km2         integer,
  watch_areas     integer,
  watch_people_k  integer,
  watch_km2       integer,
  planned         boolean,
  constraint transit_official_list_code check (muni_code ~ '^[0-9]{5}$'),
  constraint transit_official_list_written check (num_nulls(
    gap_areas, gap_running, gap_preparing, gap_considering, gap_people_k, gap_km2, watch_areas, watch_people_k, watch_km2, planned) in (0, 10))
);

comment on table public.transit_official_list is
  '国土交通省「交通空白」等リストアップ一覧表（地域の足）の市区町村の行。政令指定都市は市でまとめて 1 行。市区町村が「何らかの対応が要る」と考えた地区で、距離で決めたものではない。';
comment on column public.transit_official_list.gap_areas is '「交通空白」地区の数（＝実施中 gap_running ＋準備中 gap_preparing ＋検討中 gap_considering）。一覧に数字の無い市区町村は、すべての列が null。';
comment on column public.transit_official_list.gap_people_k is '「交通空白」地区の居住人口（千人・整数に丸めて載っている）。gap_km2 は面積（km2）。';
comment on column public.transit_official_list.watch_areas is '要モニタリング地区の数。watch_people_k は居住人口（千人）・watch_km2 は面積（km2）。';
comment on column public.transit_official_list.planned is '一部か全部の地区を、地域公共交通計画に位置づけている。';

-- 9) 守り（ほかの表と同じ形）：RLS を有効に・匿名でも読み取り可・書き込みの権限は表ごとにも外す（多層防御）。
do $$
declare
  each text;
begin
  foreach each in array array[
    'transit_edition', 'transit_municipalities', 'transit_lines', 'transit_districts',
    'transit_cells', 'transit_sources', 'transit_closed_stations', 'transit_official_list'
  ] loop
    execute format('alter table public.%I enable row level security', each);
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)', each || ' は匿名でも読み取り可', each);
    execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from anon, authenticated', each);
    execute format('grant select on public.%I to anon, authenticated', each);
  end loop;
end
$$;

-- 10) セルの配列 → 来る路線の行。配列の並びと −1 の約束は、ここと transit_db_tables.py だけが知る。
--     SET を付けない（付けると展開されず、セルごとに関数を呼ぶ）。中では組み込みの関数しか使わない。
create function public.transit_arrivals(arrivals smallint[])
returns table (line_no smallint, weekday double precision, saturday smallint, sunday smallint)
language sql immutable parallel safe security invoker
as $$
  select a.line_no, nullif(a.weekdays, -1) / 5.0::double precision, nullif(a.saturday, -1), nullif(a.sunday, -1)
  from unnest(arrivals[:][1:1], arrivals[:][2:2], arrivals[:][3:3], arrivals[:][4:4]) as a (line_no, weekdays, saturday, sunday)
$$;

comment on function public.transit_arrivals(smallint[]) is
  'transit_cells.arrivals → 来る路線ごとの行（weekday は月〜金の 1 日平均。本数の分からない路線は null。平日に来ない路線は 0）。';

-- 11) 全国：版の 1 行と、全国の値に無いもの（駅か定時のバス停まで歩ける人 ＝ まちの和・時刻表のある路線の事業者の数）。
create function public.transit_overview()
returns jsonb
language sql stable security invoker
set search_path = '' set extra_float_digits = 3
as $$
  select to_jsonb(e) - 'id' || jsonb_build_object(
    'served', (select sum(m.served) from public.transit_municipalities m),
    'timetabled_operators', (select count(distinct l.operator) from public.transit_lines l where l.source = 'timetable'))
  from public.transit_edition e
$$;

comment on function public.transit_overview() is 'いま入っているデータの版と、全国の値・昔との比べ（transit_edition の 1 行）・駅か定時のバス停まで歩ける人の和・時刻表のある路線の事業者の数。まだ入っていなければ null。';

-- 12) まちの一覧（名前で探す・1,891 行は PostgREST の 1,000 行の上限を超えるので jsonb 1 つ）。まちの名前は、どの関数でも行政区域の表（areas）のもの。
create function public.transit_municipality_list()
returns jsonb
language sql stable security invoker
set search_path = '' set extra_float_digits = 3
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'muni_code', m.muni_code, 'name', a.name_ja, 'label', a.label_ja, 'prefecture', a.prefecture, 'people', m.people, 'one', m.one) order by m.muni_code), '[]')
  from public.transit_municipalities m join public.areas a on a.key = 'muni:' || m.muni_code
$$;

comment on function public.transit_municipality_list() is 'まちごとの、名前・人口・バスが 1 路線だけの場所に住む人（コードの順）。';

-- 13) まち 1 つ：値・来る路線・1 路線だけの地区 × 路線・地図の色分けのセル・国の一覧表の行。
--     セルは {分け方: [row × 100000 ＋ col, …]}。政令指定都市の区では、国の一覧表は市の行（muni_code が市のコードになる）。
create function public.transit_municipality(in_muni_code text)
returns jsonb
language sql stable security invoker
set search_path = '' set extra_float_digits = 3
as $$
  with cells as materialized (
    select c.row, c.col, c.kind, c.arrivals from public.transit_cells c where c.muni_code = in_muni_code
  ),
  districts as materialized (
    select d.district, d.line_no, l.id as line_id, d.people_2025, d.people75_2025, d.people_2050, d.people75_2050, d.flood, d.km2, d.cells,
           d.weekday, d.saturday, d.sunday, d.row, d.col
    from public.transit_districts d join public.transit_lines l using (line_no)
    where d.muni_code = in_muni_code
  ),
  coming as (
    select distinct a.line_no from cells c cross join lateral public.transit_arrivals(c.arrivals) a where a.weekday is distinct from 0
  )
  select to_jsonb(m) || jsonb_build_object(
    'taken_on', (select e.taken_on from public.transit_edition e),
    'name', a.name_ja,
    'label', a.label_ja,
    'prefecture', a.prefecture,
    'lines', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', l.id, 'operator', l.operator, 'name', l.name, 'source', l.source, 'bundled', l.bundled, 'checked_on', l.checked_on,
          'weekday', l.weekday, 'saturday', l.saturday, 'sunday', l.sunday, 'days', l.days, 'first', l.first, 'last', l.last, 'one_people', coalesce(o.people, 0))
          order by o.people desc nulls last, l.weekday desc nulls last, l.id), '[]')
      from coming join public.transit_lines l using (line_no)
      left join (select d.line_no, sum(d.people_2025) as people from districts d group by d.line_no) o using (line_no)),
    'districts', (
      select coalesce(jsonb_agg(to_jsonb(d) - 'line_no' order by d.people_2025 desc, d.district, d.line_id), '[]') from districts d),
    'cells', (
      select coalesce(jsonb_object_agg(k.kind, k.keys), '{}')
      from (select c.kind, jsonb_agg(c.row::bigint * 100000 + c.col order by c.row, c.col) as keys from cells c group by c.kind) k),
    'official', (
      select to_jsonb(g) || jsonb_build_object('name', o.name_ja, 'listed_on', (select e.official_list_on from public.transit_edition e))
      from public.transit_official_list g join public.areas o on o.key = 'muni:' || g.muni_code
      where o.key = case when a.kind = 'ward' then a.parent_key else a.key end))
  from public.transit_municipalities m join public.areas a on a.key = 'muni:' || m.muni_code
  where m.muni_code = in_muni_code
$$;

comment on function public.transit_municipality(text) is
  'まち 1 つ（市区町村のコード 5 桁・政令指定都市は区）：値・来る路線・1 路線だけの地区 × 路線・色分けのセル・国の一覧表の行。知らないコードは null。';

-- 14) 路線 1 つ：値・沿線のまち・この路線だけの地区・沿線のセル。
--     cells は人の住むセルを分け方ごとに（one は、この路線だけの所）。empty_cells は人の住んでいない沿線のセル（地図で線のつながりを見せる）。
create function public.transit_line(in_id text)
returns jsonb
language sql stable security invoker
set search_path = '' set extra_float_digits = 3
as $$
  with here as materialized (
    select l.* from public.transit_lines l where l.id = in_id
  ),
  along as materialized (
    select c.row, c.col, c.kind, c.muni_code
    from here h join public.transit_cells c on c.arrivals[:][1:1] @> array[h.line_no]
    where exists (select 1 from public.transit_arrivals(c.arrivals) a where a.line_no = h.line_no and a.weekday is distinct from 0)
  ),
  districts as materialized (
    select d.muni_code, d.district, d.people_2025, d.people75_2025, d.people_2050, d.people75_2050, d.flood, d.km2, d.cells,
           d.weekday, d.saturday, d.sunday, d.row, d.col
    from here h join public.transit_districts d using (line_no)
  )
  select (to_jsonb(h) - 'line_no') || jsonb_build_object(
    'taken_on', (select e.taken_on from public.transit_edition e),
    'municipalities', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'muni_code', m.muni_code, 'name', n.name_ja, 'label', n.label_ja, 'cells', m.cells, 'one_people', coalesce(o.people, 0)) order by m.cells desc, m.muni_code), '[]')
      from (select a.muni_code, count(*) as cells from along a where a.muni_code is not null group by a.muni_code) m
      join public.areas n on n.key = 'muni:' || m.muni_code
      left join (select d.muni_code, sum(d.people_2025) as people from districts d group by d.muni_code) o using (muni_code)),
    'districts', (select coalesce(jsonb_agg(to_jsonb(d) order by d.people_2025 desc, d.muni_code, d.district), '[]') from districts d),
    'cells', (
      select coalesce(jsonb_object_agg(k.kind, k.keys), '{}')
      from (select a.kind, jsonb_agg(a.row::bigint * 100000 + a.col order by a.row, a.col) as keys from along a where a.muni_code is not null group by a.kind) k),
    'empty_cells', (select coalesce(jsonb_agg(a.row::bigint * 100000 + a.col order by a.row, a.col), '[]') from along a where a.muni_code is null))
  from here h
$$;

comment on function public.transit_line(text) is
  '路線 1 つ（id は 10 桁の 16 進）：値・沿線のまち・この路線だけの地区・沿線のセル。知らない id は null。';

-- 15) 場所 1 つ：その 250m のセルの分け方と来る路線・いちばん近い、列車の来る駅（3 つ）・近くの、人の住むセル。
--     cell が null なら、歩いて行ける駅もバス停も見つからない所。駅までの距離は、押した所から測る（分け方は、セルのまん中から測ったもの）。
--     nearest_home は、押した所のセルに人が住んでいれば、そのセル。
create function public.transit_point(in_lon double precision, in_lat double precision)
returns jsonb
language plpgsql stable security invoker
set search_path = '' set extra_float_digits = 3
as $$
declare
  here     extensions.geometry;
  here_row integer;
  here_col integer;
  result   jsonb;
begin
  if not coalesce(in_lon between 122 and 154 and in_lat between 20 and 46, false) then
    raise exception '地点は日本の範囲で指定してください（経度 122〜154・緯度 20〜46。受け取った値：%, %）', in_lon, in_lat
      using errcode = '22023';
  end if;
  here := extensions.ST_SetSRID(extensions.ST_MakePoint(in_lon, in_lat), 4326);
  here_row := floor(in_lat * 480);
  here_col := floor((in_lon - 100) * 320);
  select jsonb_build_object(
    'taken_on', (select e.taken_on from public.transit_edition e),
    'row', here_row,
    'col', here_col,
    'cell', (
      select jsonb_build_object('kind', c.kind, 'lines', c.lines, 'booked', c.booked, 'inhabited', c.muni_code is not null)
      from public.transit_cells c where c.row = here_row and c.col = here_col),
    'lines', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', l.id, 'operator', l.operator, 'name', l.name, 'source', l.source, 'bundled', l.bundled, 'checked_on', l.checked_on,
          'weekday', a.weekday, 'saturday', a.saturday, 'sunday', a.sunday, 'days', l.days) order by a.weekday desc nulls last, l.id), '[]')
      from public.transit_cells c
      cross join lateral public.transit_arrivals(c.arrivals) a
      join public.transit_lines l on l.line_no = a.line_no
      where c.row = here_row and c.col = here_col),
    -- 候補の 30 駅は、経度を緯度に合わせて縮めた平面で近い順に取り、地球の形を入れた距離で並べ直す。空間の索引（<->）は経度と緯度を
    -- 同じ長さとみるので、駅の遠い島では、近い 3 駅が 30 の中に入らないことがある。9,273 駅の足し算と掛け算だけなので、索引が無くても数ミリ秒。
    'stations', (
      select coalesce(jsonb_agg(to_jsonb(n) order by n.dist_m, n.grp), '[]')
      from (
        select k.grp, k.station_name, k.prefecture, k.lon, k.lat,
               extensions.ST_Distance(k.geom::extensions.geography, here::extensions.geography) as dist_m
        from (
          select s.grp, s.station_name, s.prefecture, s.lon, s.lat, s.geom from public.stations s
          where not exists (select 1 from public.transit_closed_stations x where x.grp = s.grp)
          order by ((s.lon - in_lon) * cos(radians(in_lat))) ^ 2 + (s.lat - in_lat) ^ 2 limit 30
        ) k
        order by dist_m, k.grp limit 3
      ) n),
    -- 押した所のまちと地区。人が住んでいなければ、10km ほどの中でいちばん近い、人の住むセルのもの（まちの画面へ進む手がかり）。
    'nearest_home', (
      select jsonb_build_object('muni_code', h.muni_code, 'name', a.name_ja, 'label', a.label_ja, 'district', h.district, 'row', h.row, 'col', h.col)
      from (
        select c.muni_code, c.district, c.row, c.col from public.transit_cells c
        where c.row between here_row - 40 and here_row + 40 and c.col between here_col - 40 and here_col + 40 and c.muni_code is not null
        order by (c.row - here_row) ^ 2 + ((c.col - here_col) * 1.5 * cos(radians(in_lat))) ^ 2, c.row, c.col
        limit 1
      ) h join public.areas a on a.key = 'muni:' || h.muni_code))
    into result;
  return result;
end;
$$;

comment on function public.transit_point(double precision, double precision) is
  '場所 1 つ（経度・緯度）：その 250m のセルの分け方と来る路線・いま列車の来る近い駅 3 つ・いちばん近い、人の住むセル。範囲の外は 22023 のエラー。';

-- 16) 使った時刻表の一覧（1,000 行を超えても欠けないように jsonb 1 つ）。
create function public.transit_source_list()
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(s) - 'key' order by s.operator, s.name, s.key), '[]') from public.transit_sources s
$$;

comment on function public.transit_source_list() is '使った時刻表の一覧（事業者・許諾・出典・取った日時）。';

grant execute on function
  public.transit_arrivals(smallint[]),
  public.transit_overview(),
  public.transit_municipality_list(),
  public.transit_municipality(text),
  public.transit_line(text),
  public.transit_point(double precision, double precision),
  public.transit_source_list()
  to anon, authenticated;
