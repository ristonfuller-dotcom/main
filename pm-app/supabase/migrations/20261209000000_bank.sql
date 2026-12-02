-- Bank reconciliation: bank accounts, monthly statements and their lines,
-- each line matched to something in the app (sub payment, draw, client
-- payment, cost, Yardi register row) or labeled (bank fee, transfer...).
-- Owner only: crew never sees bank data.

create table public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  bank text not null default 'Northrim Bank',
  last4 text check (last4 is null or last4 ~ '^[0-9]{4}$'),
  opening_balance numeric(14,2),
  opening_date date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create type public.bank_statement_status as enum ('open', 'reconciled');

create table public.bank_statements (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.bank_accounts(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  opening_balance numeric(14,2) not null,
  closing_balance numeric(14,2) not null,
  -- Totals printed on the statement summary, when the reader found them.
  deposits_total numeric(14,2),
  withdrawals_total numeric(14,2),
  source_file_name text,
  status public.bank_statement_status not null default 'open',
  reconciled_at timestamptz,
  reconciled_by_name text,
  created_at timestamptz not null default now(),
  check (period_end >= period_start),
  unique (account_id, period_end)
);

create table public.bank_lines (
  id uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.bank_statements(id) on delete cascade,
  line_date date not null,
  description text not null default '',
  amount numeric(14,2) not null check (amount <> 0), -- money in is positive, money out negative
  check_no text,
  sort int not null default 0,
  match_kind text check (match_kind in ('sub_invoice', 'draw', 'client_payment', 'cost_entry', 'book_entry')),
  match_id uuid,
  label text,
  note text,
  matched_how text check (matched_how in ('auto', 'accepted', 'manual')),
  check ((match_kind is null) = (match_id is null))
);
create index bank_lines_statement_idx on public.bank_lines (statement_id, line_date);
-- One record in the app can only clear the bank once.
create unique index bank_lines_one_match on public.bank_lines (match_kind, match_id) where match_id is not null;

-- Your own register (a Yardi export, or typed in): optional extra source to match against.
create table public.bank_book_entries (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references public.bank_accounts(id) on delete cascade,
  source text not null default 'yardi' check (source in ('yardi', 'manual')),
  entry_date date not null,
  payee text,
  description text,
  check_no text,
  amount numeric(14,2) not null,
  either_way boolean not null default false, -- one Amount column: direction unknown
  import_batch uuid,
  created_at timestamptz not null default now()
);
create index bank_book_entries_date_idx on public.bank_book_entries (entry_date);

-- A reconciled month is the record: no changes until it is reopened.
create function public.guard_bank_lines() returns trigger
language plpgsql as $$
declare
  v_status public.bank_statement_status;
begin
  select status into v_status from public.bank_statements where id = coalesce(new.statement_id, old.statement_id);
  if v_status = 'reconciled' then
    raise exception 'This month is reconciled. Reopen it to make changes.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger bank_lines_guard before insert or update or delete on public.bank_lines
  for each row execute function public.guard_bank_lines();

create function public.guard_bank_statement() returns trigger
language plpgsql as $$
begin
  if old.status = 'reconciled' and new.status = 'reconciled' and (
       new.opening_balance is distinct from old.opening_balance or new.closing_balance is distinct from old.closing_balance
       or new.period_start is distinct from old.period_start or new.period_end is distinct from old.period_end) then
    raise exception 'This month is reconciled. Reopen it to make changes.';
  end if;
  if tg_op = 'DELETE' and old.status = 'reconciled' then
    raise exception 'Reopen this month before deleting it.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger bank_statements_guard before update or delete on public.bank_statements
  for each row execute function public.guard_bank_statement();

-- The to-the-penny checks, in one place, used by the page and by reconcile.
create function public.bank_statement_checks(p_id uuid)
returns table (lines_total numeric, expected numeric, difference numeric, deposits numeric, withdrawals numeric,
               prev_closing numeric, chain_ok boolean, lines_ok boolean, totals_ok boolean, unhandled int, line_count int)
language sql stable security invoker set search_path = public as $$
  with s as (select * from public.bank_statements where id = p_id),
  l as (select coalesce(sum(amount), 0) as total,
               coalesce(sum(amount) filter (where amount > 0), 0) as dep,
               coalesce(-sum(amount) filter (where amount < 0), 0) as wd,
               count(*) filter (where match_id is null and coalesce(trim(label), '') = '')::int as unhandled,
               count(*)::int as n
        from public.bank_lines where statement_id = p_id),
  prev as (select p.closing_balance from public.bank_statements p, s
           where p.account_id = s.account_id and p.period_end < s.period_end
           order by p.period_end desc limit 1),
  acct as (select a.opening_balance from public.bank_accounts a, s where a.id = s.account_id)
  select l.total, s.closing_balance - s.opening_balance, (s.closing_balance - s.opening_balance) - l.total,
         l.dep, l.wd,
         coalesce((select closing_balance from prev), (select opening_balance from acct)),
         coalesce((select closing_balance from prev), (select opening_balance from acct)) is null
           or coalesce((select closing_balance from prev), (select opening_balance from acct)) = s.opening_balance,
         l.total = s.closing_balance - s.opening_balance,
         (s.deposits_total is null or s.deposits_total = l.dep) and (s.withdrawals_total is null or s.withdrawals_total = l.wd),
         l.unhandled, l.n
  from s, l
$$;

create function public.reconcile_bank_statement(p_id uuid, p_name text) returns void
language plpgsql security invoker set search_path = public as $$
declare
  c record;
  v_prev_open boolean;
begin
  if not public.is_owner() then
    raise exception 'Only the owner can reconcile.';
  end if;
  select * into c from public.bank_statement_checks(p_id);
  if c.line_count is null then
    raise exception 'Statement not found';
  end if;
  if not c.chain_ok then
    raise exception 'The opening balance (%) doesn''t match last month''s closing balance (%).',
      to_char((select opening_balance from public.bank_statements where id = p_id), 'FM$999,999,990.00'),
      to_char(c.prev_closing, 'FM$999,999,990.00');
  end if;
  if not c.lines_ok then
    raise exception 'The lines are off by % from the opening and closing balances.', to_char(c.difference, 'FM$999,999,990.00');
  end if;
  if not c.totals_ok then
    raise exception 'The deposits or withdrawals don''t match the totals printed on the statement.';
  end if;
  if c.unhandled > 0 then
    raise exception '% line(s) still need a match or a label.', c.unhandled;
  end if;
  select exists (select 1 from public.bank_statements p, public.bank_statements s
                 where s.id = p_id and p.account_id = s.account_id and p.period_end < s.period_end and p.status = 'open')
    into v_prev_open;
  if v_prev_open then
    raise exception 'Reconcile the earlier months first.';
  end if;
  update public.bank_statements
    set status = 'reconciled', reconciled_at = now(), reconciled_by_name = nullif(trim(p_name), '')
    where id = p_id;
end;
$$;

alter table public.bank_accounts enable row level security;
alter table public.bank_statements enable row level security;
alter table public.bank_lines enable row level security;
alter table public.bank_book_entries enable row level security;

create policy bank_accounts_owner on public.bank_accounts for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
create policy bank_statements_owner on public.bank_statements for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
create policy bank_lines_owner on public.bank_lines for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
create policy bank_book_entries_owner on public.bank_book_entries for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

revoke execute on function public.bank_statement_checks(uuid) from public, anon;
revoke execute on function public.reconcile_bank_statement(uuid, text) from public, anon;
grant execute on function public.bank_statement_checks(uuid) to authenticated;
grant execute on function public.reconcile_bank_statement(uuid, text) to authenticated;
