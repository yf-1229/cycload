-- 道のリアクション（👍良い道 / ✗通れない）第1段階:並行運用の保存先。
-- 既存テーブルは一切変更しない（追加のみ）。1人1区間1票は
-- UNIQUE (segment_key, reactor_id) で担保する。reactor_id は区間スコープの
-- HMAC (anonymizeIpForReport の 'reaction' purpose) なので、区間をまたいだ
-- 追跡はできず、個人を特定できる情報は保存されない。
CREATE TABLE IF NOT EXISTS road_reactions (
  id          TEXT PRIMARY KEY,
  segment_key TEXT NOT NULL,        -- 集計グループのキー（セル列から生成、方向非依存）
  emoji       TEXT NOT NULL DEFAULT 'good',  -- v1 は 'good'（👍）と 'blocked'（✗）の2値のみ
  geometry    TEXT NOT NULL,        -- 区間ジオメトリ（JSON、[[lat,lng],...]、20m〜2kmのドラッグ区間）
  center_lat  REAL NOT NULL,
  center_lng  REAL NOT NULL,
  reactor_id  TEXT NOT NULL,        -- 区間スコープHMAC（個人特定不可）
  created_at  TEXT NOT NULL,
  UNIQUE (segment_key, reactor_id)
);

-- 表示範囲(bbox)検索用。中心点の範囲検索だけで済むので (center_lat, center_lng) の複合インデックス。
CREATE INDEX IF NOT EXISTS idx_road_reactions_bbox ON road_reactions (center_lat, center_lng);
CREATE INDEX IF NOT EXISTS idx_road_reactions_segment ON road_reactions (segment_key);

-- レート制限用カウンタ。route_requests を流用しない理由: */10 の cron
-- (purgeExpiredReportIdentifiers) が route_requests を作成から10分で削除する
-- ため、24時間窓（1日100件）をそこに置くと窓の途中でカウンタが消える。
-- nav_daily_requests と同じ方式で専用テーブルにし、cron は48時間（窓の2倍+余裕）
-- 以上経過した行を削除する。identifier は purpose 分離の IP HMAC
-- (anonymizeIp の 'reaction' purpose)で、生アドレスは保存されず他の目的の
-- テーブルとは結合できない。
CREATE TABLE IF NOT EXISTS reaction_requests (
  identifier TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reaction_requests_rate ON reaction_requests (identifier, created_at);
