-- Koma website schema: profiles, credits, subscriptions, credit ledger.
-- Run in the Supabase SQL editor (or supabase db push) before setting env vars.
--
-- Design rules:
-- * NO comic images are stored anywhere in this database.
-- * Users can only SELECT their own rows (RLS). All writes to credits /
--   subscriptions / transactions happen server-side with the service role.
-- * credit_transactions.payment_reference is UNIQUE — this is the idempotency
--   guard that prevents a retried Dodo webhook from granting credits twice.
-- * processed_webhooks.webhook_id is the primary key for the same reason.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.user_credits (
  user_id uuid primary key references auth.users (id) on delete cascade,
  available_credits integer not null default 0 check (available_credits >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  dodo_customer_id text,
  dodo_subscription_id text unique,
  plan_id text,
  status text not null default 'pending',
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  transaction_type text not null,
  amount integer not null,
  payment_reference text unique,
  created_at timestamptz not null default now()
);

create table if not exists public.processed_webhooks (
  webhook_id text primary key,
  event_type text not null,
  processed_at timestamptz not null default now()
);

create index if not exists subscriptions_user_id_idx on public.subscriptions (user_id);
create index if not exists credit_transactions_user_id_idx on public.credit_transactions (user_id);
create index if not exists profiles_email_idx on public.profiles (lower(email));

alter table public.profiles enable row level security;
alter table public.user_credits enable row level security;
alter table public.subscriptions enable row level security;
alter table public.credit_transactions enable row level security;
alter table public.processed_webhooks enable row level security;

-- Users may read (and update their own display name/avatar on) their profile.
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

-- Everything financial is read-only for the browser; the service role
-- (which bypasses RLS) is the only writer.
drop policy if exists "user_credits_select_own" on public.user_credits;
create policy "user_credits_select_own" on public.user_credits
  for select using (auth.uid() = user_id);

drop policy if exists "subscriptions_select_own" on public.subscriptions;
create policy "subscriptions_select_own" on public.subscriptions
  for select using (auth.uid() = user_id);

drop policy if exists "credit_transactions_select_own" on public.credit_transactions;
create policy "credit_transactions_select_own" on public.credit_transactions
  for select using (auth.uid() = user_id);

-- processed_webhooks: deliberately NO policies. Only the service role
-- (webhook handler) can touch it.

-- Explicitly deny direct client writes to financial tables.
revoke insert, update, delete on public.user_credits from authenticated, anon;
revoke insert, update, delete on public.subscriptions from authenticated, anon;
revoke insert, update, delete on public.credit_transactions from authenticated, anon;
revoke all on public.processed_webhooks from authenticated, anon;

-- On first Google sign-in, create the profile + zero-credit balance.
-- (No free credits: paid subscriptions only.)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;

  insert into public.user_credits (user_id, available_credits)
  values (new.id, 0)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
