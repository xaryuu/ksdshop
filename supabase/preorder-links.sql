-- =====================================================================
-- KSD Hobby Shop: preorders from TCGplayer / eBay links.
-- Supabase → SQL Editor → New query → paste this whole file → Run.
-- Safe to run more than once. Existing preorders are kept.
--   * each preorder line is a TCGplayer or eBay link + card name + quantity
--   * the customer enters a delivery address and mobile number when paying the invoice
-- (The same changes are also in schema.sql.)
-- =====================================================================

alter table public.preorders add column if not exists address text not null default '';
alter table public.preorder_items add column if not exists link text not null default '';
alter table public.preorder_items drop constraint if exists preorder_items_condition_pref_check;
alter table public.preorder_items add constraint preorder_items_condition_pref_check check (condition_pref in ('', 'NM', 'LP', 'HP'));

create or replace function public._preorder_json(o public.preorders) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'preorderNo', o.preorder_no, 'userId', o.user_id, 'name', o.name, 'email', o.email, 'phone', o.phone,
    'address', o.address, 'note', o.note,
    'status', o.status, 'subtotal', o.subtotal, 'shipping', o.shipping, 'total', o.total,
    'dueDate', coalesce(to_char(o.due_date, 'YYYY-MM-DD'), ''), 'instructions', o.instructions, 'adminNote', o.admin_note,
    'paymentMethod', o.payment_method, 'paymentRef', o.payment_ref,
    'created', public._ts(o.created_at), 'updated', public._ts(o.updated_at),
    'invoiced', case when o.invoiced_at is not null then public._ts(o.invoiced_at) end,
    'paid', case when o.paid_at is not null then public._ts(o.paid_at) end,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'cardName', i.card_name, 'link', i.link, 'setName', i.set_name, 'number', i.card_number, 'image', i.image,
        'tcgId', i.tcgdex_id, 'condition', i.condition_pref, 'qty', i.qty, 'unitPrice', i.unit_price) order by i.id)
      from public.preorder_items i where i.preorder_id = o.id), '[]'::jsonb))
$$;

-- Each line is a TCGplayer or eBay listing link + the card name + quantity.
create or replace function public.shop_create_preorder(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u public.profiles; it jsonb; v_lines jsonb := '[]'::jsonb; v_name text; v_link text; v_host text; v_qty int;
  v_no text; v_id bigint; o public.preorders;
begin
  select * into u from public.profiles where id = auth.uid();
  if u.id is null then perform public._err('Please sign in to preorder.'); end if;
  if (select count(*) from public.preorders where user_id = u.id and created_at > now() - interval '1 hour') >= 5 then
    perform public._err('You’ve sent several preorders in the last hour. Please wait a bit, or add cards to one preorder.');
  end if;
  if jsonb_typeof(p -> 'items') <> 'array' then perform public._err('Add at least one link to your preorder.'); end if;
  for it in select value from jsonb_array_elements(p -> 'items') with ordinality t(value, n) where n <= 31 loop
    continue when jsonb_typeof(it) <> 'object';
    v_name := public._str(it, 'cardName', 160);
    v_link := btrim(coalesce(it ->> 'link', ''));
    continue when v_name = '' and v_link = '';
    if v_link = '' then perform public._err('Paste the TCGplayer or eBay link for every card.'); end if;
    if v_link !~* '^https?://' then v_link := 'https://' || v_link; end if;
    v_host := lower(substring(v_link from '^[A-Za-z]+://([^/?#:@]+)'));
    if length(v_link) > 500 or v_link ~ '\s' or v_host is null then
      perform public._err('One of the links doesn’t look right. Copy it from the address bar of the TCGplayer or eBay page.');
    end if;
    if v_host !~ '(^|\.)(tcgplayer\.com|ebay\.[a-z]{2,3}(\.[a-z]{2})?)$' then perform public._err('Only TCGplayer and eBay links can be preordered.'); end if;
    if v_name = '' then perform public._err('Write the card name for every link.'); end if;
    if coalesce(it ->> 'qty', '1') !~ '^[0-9]{1,3}$' then perform public._err('Quantity must be between 1 and 20 for each card.'); end if;
    v_qty := coalesce(nullif(it ->> 'qty', ''), '1')::int;
    if v_qty < 1 or v_qty > 20 then perform public._err('Quantity must be between 1 and 20 for each card.'); end if;
    v_lines := v_lines || jsonb_build_object('n', v_name, 'l', v_link, 'q', v_qty);
  end loop;
  if jsonb_array_length(v_lines) = 0 then perform public._err('Add at least one link to your preorder.'); end if;
  if jsonb_array_length(v_lines) > 30 then perform public._err('A preorder can have up to 30 links.'); end if;

  loop
    v_no := 'PO-' || upper(substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 7));
    exit when not exists (select 1 from public.preorders where preorder_no = v_no);
  end loop;
  insert into public.preorders (preorder_no, user_id, name, email, phone, note)
  values (v_no, u.id, coalesce(nullif(u.name, ''), split_part(u.email, '@', 1)), lower(u.email), coalesce(u.phone, ''), public._str(p, 'note', 1000))
  returning id into v_id;
  insert into public.preorder_items (preorder_id, card_name, link, condition_pref, qty)
  select v_id, l ->> 'n', l ->> 'l', '', (l ->> 'q')::int from jsonb_array_elements(v_lines) l;
  select * into o from public.preorders where id = v_id;
  return jsonb_build_object('preorder', public._preorder_json(o));
end $$;

-- The customer paid outside the site and gives the reference number, delivery address and a mobile number for the courier.
create or replace function public.shop_pay_preorder(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o public.preorders; v_method text := public._str(p, 'method', 40); v_ref text := public._str(p, 'reference', 100);
  v_addr text := public._str(p, 'address', 500); v_phone text := regexp_replace(public._str(p, 'phone', 20), '[\s-]', '', 'g');
begin
  if auth.uid() is null then perform public._err('Please sign in to preorder.'); end if;
  if v_method not in ('GCash', 'Maya', 'Bank Transfer') then perform public._err('Invalid payment method.'); end if;
  if length(v_ref) < 4 then perform public._err('Enter the payment reference number from your receipt.'); end if;
  if length(v_addr) < 10 then perform public._err('Enter your full delivery address (house no., street, barangay, city, province).'); end if;
  if v_phone !~ '^(09|\+639)[0-9]{9}$' then perform public._err('Enter a valid PH mobile number for the courier (e.g. 0917 123 4567).'); end if;
  select * into o from public.preorders where id = (p ->> 'id')::bigint and user_id = auth.uid() for update;
  if o.id is null then perform public._err('Preorder not found.'); end if;
  if o.status <> 'invoiced' then perform public._err('This preorder isn’t waiting for payment.'); end if;
  update public.preorders set status = 'payment_submitted', payment_method = v_method, payment_ref = v_ref, address = v_addr, phone = v_phone
   where id = o.id returning * into o;
  return jsonb_build_object('preorder', public._preorder_json(o));
end $$;

-- Internal helper stays private; the shop functions stay callable by signed-in shoppers.
revoke all on function public._preorder_json(public.preorders) from public, anon, authenticated;
grant execute on function public.shop_create_preorder(jsonb) to authenticated;
grant execute on function public.shop_pay_preorder(jsonb) to authenticated;
