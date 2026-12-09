-- =====================================================================
-- KSD Hobby Shop: invoice a found card request (shows in the shopper's My preorders).
-- Supabase → SQL Editor → New query → paste this whole file → Run.
-- Run preorder-links.sql first if you haven't yet. Safe to run more than once; no data is removed.
--   * admin "Mark found" can send the shopper an invoice for the card (it becomes a preorder linked to the request)
--   * shoppers without an account see it under My preorders after signing up with the same email
-- (The same changes are also in schema.sql.)
-- =====================================================================

alter table public.preorders add column if not exists request_id bigint;

create or replace function public._preorder_json(o public.preorders) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'preorderNo', o.preorder_no, 'userId', o.user_id, 'requestId', o.request_id, 'name', o.name, 'email', o.email, 'phone', o.phone,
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

-- Shoppers see their own preorders. Invoices for card requests sent before they had an account (user_id empty)
-- become theirs once they sign in with the same email.
create or replace function public.shop_my_preorders() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  if auth.uid() is null then perform public._err('Please sign in to preorder.'); end if;
  select lower(email) into v_email from public.profiles where id = auth.uid();
  if coalesce(v_email, '') <> '' then
    update public.preorders set user_id = auth.uid() where user_id is null and email = v_email;
  end if;
  return jsonb_build_object('preorders', coalesce((select jsonb_agg(public._preorder_json(o) order by o.id desc)
    from (select * from public.preorders where user_id = auth.uid() order by id desc limit 100) o), '[]'::jsonb));
end $$;

create or replace function public.admin_requests() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return jsonb_build_object('requests', coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'productId', r.product_id, 'cardName', r.card_name, 'setName', r.set_name, 'number', r.card_number,
      'setCode', coalesce(s.code, ''), 'requestImage', r.image, 'tcgId', r.tcgdex_id,
      'condition', r.condition_pref, 'qty', r.qty, 'maxPrice', r.max_price, 'name', r.name, 'contact', r.contact, 'note', r.note,
      'status', r.status, 'created', public._ts(r.created_at), 'updated', public._ts(r.updated_at),
      'listing', case when p.id is not null then jsonb_build_object('image', p.image, 'stock', p.stock, 'price', p.price,
        'condition', p.card_condition, 'printing', p.printing, 'active', p.is_active) end,
      'invoice', (select jsonb_build_object('id', po.id, 'no', po.preorder_no, 'status', po.status, 'total', po.total)
        from public.preorders po where po.request_id = r.id order by po.id desc limit 1))
    order by r.status = 'open' desc, r.created_at desc)
    from (select * from public.card_requests order by status = 'open' desc, created_at desc limit 1000) r
    left join public.products p on p.id = r.product_id left join public.sets s on s.id = p.set_id), '[]'::jsonb),
    'defaultInstructions', coalesce((select v from public.shop_settings where k = 'po_instructions'), ''));
end $$;

-- "Mark found" + invoice: the card is available. Creates an invoiced preorder for the shopper (they pay it under
-- My preorders with the payment reference and delivery address) and marks the request found.
create or replace function public.admin_request_invoice(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.card_requests; v_img text; acct public.profiles; v_email text; v_phone text; v_qty int; v_price numeric; v_ship numeric;
  v_due date; v_raw text; v_instr text := left(btrim(coalesce(p ->> 'instructions', '')), 2000); v_note text := public._str(p, 'note', 1000);
  v_no text; v_id bigint; o public.preorders;
begin
  perform public._require_admin();
  v_qty := case when coalesce(p ->> 'qty', '') ~ '^[0-9]{1,2}$' then (p ->> 'qty')::int else 0 end;
  if v_qty not between 1 and 20 then perform public._err('Quantity must be between 1 and 20.'); end if;
  v_raw := btrim(coalesce(p ->> 'price', ''));
  if v_raw !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' or v_raw::numeric <= 0 then perform public._err('Enter the price for the card.'); end if;
  v_price := round(v_raw::numeric, 2);
  v_raw := btrim(coalesce(p ->> 'shipping', '0'));
  if v_raw = '' then v_raw := '0'; end if;
  if v_raw !~ '^[0-9]{1,6}(\.[0-9]{1,2})?$' then perform public._err('Enter a valid shipping fee (0 for free).'); end if;
  v_ship := round(v_raw::numeric, 2);
  if coalesce(p ->> 'dueDate', '') <> '' then
    if (p ->> 'dueDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then perform public._err('Enter a valid due date.'); end if;
    begin v_due := (p ->> 'dueDate')::date; exception when others then perform public._err('Enter a valid due date.'); end;
  end if;
  if v_instr = '' then perform public._err('Add payment instructions (e.g. GCash number and account name).'); end if;

  select * into r from public.card_requests where id = (p ->> 'id')::bigint for update;
  if r.id is null then perform public._err('Request not found.'); end if;
  select preorder_no into v_no from public.preorders where request_id = r.id and status in ('invoiced', 'payment_submitted', 'paid') limit 1;
  if v_no is not null then perform public._err('This request already has invoice ' || v_no || '. Open it under Preorders.'); end if;

  -- Who gets the invoice: the request's email, or the email of the account that sent it.
  if r.user_id is not null then select * into acct from public.profiles where id = r.user_id; end if;
  v_email := lower(case when position('@' in r.contact) > 0 then r.contact else coalesce(acct.email, '') end);
  if v_email = '' then
    perform public._err('This shopper only left a mobile number and has no shop account, so the invoice has nowhere to show. Text them instead, then use Mark found only.');
  end if;
  if acct.id is null or lower(acct.email) <> v_email then
    acct := null;
    select * into acct from public.profiles where lower(email) = v_email limit 1;
  end if;
  v_phone := case when position('@' in r.contact) > 0 then coalesce(acct.phone, '') else r.contact end;
  select image into v_img from public.products where id = r.product_id;
  v_img := case when r.image <> '' then r.image else coalesce(v_img, '') end;

  loop
    v_no := 'PO-' || upper(substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 7));
    exit when not exists (select 1 from public.preorders where preorder_no = v_no);
  end loop;
  insert into public.preorders (preorder_no, user_id, request_id, name, email, phone, note, status, subtotal, shipping, total,
      due_date, instructions, admin_note, invoiced_at)
  values (v_no, acct.id, r.id, r.name, v_email, v_phone, r.note, 'invoiced', v_price * v_qty, v_ship, v_price * v_qty + v_ship,
      v_due, v_instr, v_note, now())
  returning id into v_id;
  insert into public.preorder_items (preorder_id, card_name, set_name, card_number, image, tcgdex_id, condition_pref, qty, unit_price)
  values (v_id, r.card_name, r.set_name, r.card_number, v_img, r.tcgdex_id, r.condition_pref, v_qty, v_price);
  update public.card_requests set status = 'found' where id = r.id;
  insert into public.shop_settings (k, v) values ('po_instructions', v_instr) on conflict (k) do update set v = excluded.v;
  select * into o from public.preorders where id = v_id;
  -- No email from Supabase: the shopper sees the invoice under "My preorders" (badge on the Preorder menu).
  return jsonb_build_object('preorder', public._preorder_json(o), 'emailed', false, 'emailError', '', 'hasAccount', acct.id is not null);
end $$;

revoke all on function public._preorder_json(public.preorders) from public, anon, authenticated;
revoke all on function public.admin_request_invoice(jsonb) from public, anon;
grant execute on function public.admin_request_invoice(jsonb) to authenticated;
grant execute on function public.shop_my_preorders() to authenticated;
grant execute on function public.admin_requests() to authenticated;
