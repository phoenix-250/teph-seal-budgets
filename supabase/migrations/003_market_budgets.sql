-- 003: One monthly budget per category for the whole market (instead of per store).
-- Safe to run more than once.

alter table public.categories
  add column if not exists monthly_budget numeric(12,2) not null default 0 check (monthly_budget >= 0);

-- Start each category at the total of its old per-store budgets (only where not set yet).
update public.categories c
   set monthly_budget = coalesce((select sum(b.amount) from public.store_budgets b where b.category_id = c.id), 0)
 where c.monthly_budget = 0;

-- Market-wide spend totals per category for one month.
-- Every signed-in team member sees the TOTALS; individual purchases stay limited by the
-- existing spend rules (managers still only see their own stores' entries).
create or replace function public.market_spent(m date)
returns table (category_id uuid, spent numeric)
language sql stable security definer set search_path = public as $$
  select s.category_id, sum(s.amount)
    from public.spend s
   where public.is_member()
     and s.spent_on >= date_trunc('month', m)::date
     and s.spent_on <  (date_trunc('month', m) + interval '1 month')::date
   group by s.category_id
$$;
revoke all on function public.market_spent(date) from public, anon;
grant execute on function public.market_spent(date) to authenticated;
