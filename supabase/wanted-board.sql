-- =====================================================================
-- KSD Hobby Shop: turn on the public "Wanted" board (shoppers' card requests).
-- Supabase → SQL Editor → New query → paste this whole file → Run.
-- Safe to run more than once. It only adds a read-only function; no data changes.
-- (The same function is also in schema.sql.)
-- =====================================================================

-- Public "Wanted" board: open requests grouped by card. Contact details, budgets and notes stay private;
-- only the first name of the newest requester is shown.
create or replace function public.shop_request_board() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('wanted', coalesce(jsonb_agg(to_jsonb(g) - 'latest_at' order by g.latest_at desc), '[]'::jsonb))
  from (
    select
      k as key,
      (array_agg(product_id order by created_at desc))[1] as "productId",
      (array_agg(card_name order by created_at desc))[1] as "cardName",
      (array_agg(set_name order by created_at desc))[1] as "setName",
      (array_agg(card_number order by created_at desc))[1] as number,
      coalesce((array_agg(image order by created_at desc) filter (where image <> ''))[1], '') as image,
      coalesce((array_agg(tcgdex_id order by created_at desc) filter (where tcgdex_id <> ''))[1], '') as "tcgId",
      left(split_part((array_agg(btrim(name) order by created_at desc))[1], ' ', 1), 20) as "firstName",
      count(distinct contact) as people,
      sum(qty) as copies,
      coalesce(array_agg(distinct condition_pref) filter (where condition_pref <> ''), '{}') as conditions,
      public._ts(max(created_at)) as latest,
      max(created_at) as latest_at
    from (
      select r.*, case when r.product_id is not null then 'p' || r.product_id
                       when r.tcgdex_id <> '' then 't' || r.tcgdex_id
                       else 'n' || lower(r.card_name || '|' || r.set_name || '|' || r.card_number) end as k
      from public.card_requests r where r.status = 'open' order by r.created_at desc limit 2000
    ) r
    group by k
    order by max(created_at) desc
    limit 500
  ) g
$$;

grant execute on function public.shop_request_board() to anon, authenticated;
notify pgrst, 'reload schema';
