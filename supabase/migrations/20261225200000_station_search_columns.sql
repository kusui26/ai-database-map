-- 2026-12-25 駅名の検索で、会社名つき（JR東京・阪急梅田）・旧字の違い（独協大学前）・ひらがな（しんじゅく）から駅を見つける
-- （1/3）列を足す（`docs/261001_fix_user_feedback_ui.md` §6.9.4）。
--
-- 3 つに分ける理由：
--   列を足すロックは、駅の表を読む問い合わせも待たせる。1 つにまとめると、鍵を入れ終わるまで（1 秒あまり）放さない
--   検索の関数を替えた瞬間に重なった検索は、替える前の表を、新しい関数で読むことがある。先に鍵を確定しておけば、そのときも正しく答える
--   （前の検索が使う鍵の中身と関数を、1 つの migration でまとめて替えると、「大阪」が誤りにならずに 0 駅と返ることがあった・手元）
-- 分け方：
--   1/3 列を足す（この migration）      駅の表を読む問い合わせが、数ミリ秒だけ待つ
--   2/3 鍵を入れる（20261225200100）    読み取りは止まらない。前の検索が使う関数・列（name_key など）は変えない
--   3/3 検索を替える（20261225200200）  関数だけ
-- `supabase db push` は 3 つを順に当てる。途中で止まっても、前の検索がそのまま動く（もう一度当てれば続きから）。
--
-- 戻すとき：3/3 → 2/3 → 1/3 の順に、それぞれの頭に書いた手順で、**1 つずつ確定して**（1 度に行うと、動いている検索が、無くなった列を読んで
-- 失敗する）。ここは、足した列 4 つを落とす。戻したあとに当て直すときは、履歴（supabase_migrations.schema_migrations）の 3 行も消す
-- （残っていると db push が飛ばす）。

-- 始められなければ 1.5 秒で諦める（理由は 20261225122000 の 0)）
set lock_timeout = '1500ms';

-- ふつうの列にする理由は 20261225122000 の 5)。中身は 2/3 のトリガーと、取り込み（reading）が入れる
alter table public.stations
  add column kanji_key text,
  add column kanji_core text,
  add column reading text,
  add column reading_key text;

comment on column public.stations.kanji_key is '駅名の鍵（name_key）の、旧字・異体字もそろえ、別名の括弧を外した形（fold_old_kanji・検索用・トリガーが入れる）';
comment on column public.stations.kanji_core is '駅名の芯（name_core）の、旧字・異体字もそろえた形（fold_old_kanji・検索用・トリガーが入れる）';
comment on column public.stations.reading is '駅名の読み（ひらがな・検索用・駅データ.jp を加工。pipeline/load_station_readings.py が入れる）';
comment on column public.stations.reading_key is '読みの鍵（station_reading_key・検索用・トリガーが入れる）';

reset lock_timeout;
