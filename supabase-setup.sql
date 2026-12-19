-- 专注飞行 ALeft Focus — 云端账号数据库一键脚本
-- 用法：Supabase 控制台 → SQL Editor → New query → 全选粘贴 → Run。只需运行一次。
-- 三张表 + 行级安全（RLS）：每个账号只能读写自己的数据，anon key 公开也安全。

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nickname text,
  updated_at timestamptz not null default now()
);

create table if not exists public.flights (
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null,
  at timestamptz not null default now(),
  data jsonb not null,
  primary key (user_id, client_id)
);

create table if not exists public.user_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  current_airport text not null default 'SHA',
  visited jsonb not null default '[]'::jsonb,
  badges jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.flights enable row level security;
alter table public.user_state enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "own flights" on public.flights;
create policy "own flights" on public.flights
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own state" on public.user_state;
create policy "own state" on public.user_state
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
