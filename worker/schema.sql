-- Yoph Search on D1 (SQLite).
-- History belongs to a Yoph account; the account itself lives in the Yoph
-- Cloud database (worker/src in Yoph-Kill/yoph-tools), not here.

create table if not exists history (
  id      text primary key,
  user_id text not null,
  query   text not null,
  tab     text not null default 'web',
  at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists history_user_idx on history(user_id, at desc);

-- One row per UTC day. The Worker stops calling upstream providers once the
-- day's allowance is spent, so a busy page cannot drain a free tier silently.
create table if not exists budget (
  day  text primary key,
  used integer not null default 0
);
