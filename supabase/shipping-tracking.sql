-- =====================================================================
-- KSD Hobby Shop: LBC tracking numbers for customers.
-- Supabase → SQL Editor → New query → paste this whole file → Run.
-- Run notifications.sql first if you haven't yet. Safe to run more than once.
--   * preorders get a "shipped" step with the LBC tracking number (paid → shipped → completed)
--   * customers get a notification with the tracking number when the shop adds it to an order or a preorder
-- (The same changes are also in schema.sql.)
-- =====================================================================

alter table public.preorders add column if not exists lbc_tracking text not null default '';
alter table public.preorders add column if not exists shipped_at timestamptz;
alter table public.preorders drop constraint if exists preorders_status_check;
alter table public.preorders add constraint preorders_status_check
  check (status in ('pending', 'invoiced', 'payment_submitted', 'paid', 'shipped', 'completed', 'declined', 'cancelled'));
alter table public.notifications add column if not exists order_no text not null default '';

create or replace function public._preorder_json(o public.preorders) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'preorderNo', o.preorder_no, 'userId', o.user_id, 'requestId', o.request_id, 'name', o.name, 'email', o.email, 'phone', o.phone,
    'address', o.address, 'note', o.note,
    'status', o.status, 'subtotal', o.subtotal, 'shipping', o.shipping, 'total', o.total,
    'dueDate', coalesce(to_char(o.due_date, 'YYYY-MM-DD'), ''), 'instructions', o.instructions, 'adminNote', o.admin_note,
    'paymentMethod', o.payment_method, 'paymentRef', o.payment_ref, 'lbcTracking', o.lbc_tracking,
    'created', public._ts(o.created_at), 'updated', public._ts(o.updated_at),
    'invoiced', case when o.invoiced_at is not null then public._ts(o.invoiced_at) end,
    'paid', case when o.paid_at is not null then public._ts(o.paid_at) end,
    'shipped', case when o.shipped_at is not null then public._ts(o.shipped_at) end,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'cardName', i.card_name, 'link', i.link, 'setName', i.set_name, 'number', i.card_number, 'image', i.image,
        'tcgId', i.tcgdex_id, 'condition', i.condition_pref, 'qty', i.qty, 'unitPrice', i.unit_price) order by i.id)
      from public.preorder_items i where i.preorder_id = o.id), '[]'::jsonb))
$$;

-- LBC tracking for preorders: paid → shipped (tracking number) → completed. Saving "shipped" again corrects the number.
create or replace function public.admin_preorder_status(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o public.preorders; v_to text := coalesce(p ->> 'status', ''); v_note text := public._str(p, 'note', 1000);
  v_tracking text := public._str(p, 'lbcTracking', 40);
begin
  perform public._require_admin();
  if v_to not in ('paid', 'shipped', 'completed', 'declined', 'invoiced') then perform public._err('Invalid status.'); end if;
  if v_to = 'shipped' and v_tracking = '' then perform public._err('Enter the LBC tracking number so the customer can track the parcel.'); end if;
  select * into o from public.preorders where id = (p ->> 'id')::bigint for update;
  if o.id is null then perform public._err('Preorder not found.'); end if;
  if not ((v_to = 'paid' and o.status in ('invoiced', 'payment_submitted'))
       or (v_to = 'shipped' and o.status in ('paid', 'shipped'))
       or (v_to = 'completed' and o.status in ('paid', 'shipped'))
       or (v_to = 'declined' and o.status in ('pending', 'invoiced', 'payment_submitted'))
       or (v_to = 'invoiced' and o.status = 'payment_submitted')) then
    perform public._err('That change isn’t possible for this preorder now.');
  end if;
  if v_to = 'declined' and v_note = '' then perform public._err('Tell the customer why the preorder is declined.'); end if;
  update public.preorders set status = v_to, admin_note = case when v_note = '' then admin_note else v_note end,
    paid_at = case when v_to = 'paid' then now() else paid_at end,
    lbc_tracking = case when v_to = 'shipped' then v_tracking else lbc_tracking end,
    shipped_at = case when v_to = 'shipped' then coalesce(shipped_at, now()) else shipped_at end
   where id = o.id returning * into o;
  return jsonb_build_object('preorder', public._preorder_json(o), 'emailed', false);
end $$;

-- "Shipped" notification with the tracking number when the shop adds or changes one on an order or a preorder.
-- One notice per order/preorder: a corrected number refreshes the unread one.
create or replace function public._notify_shipped(p_uid uuid, p_order_no text, p_preorder_no text, p_title text, p_body text, p_image text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_uid is null then return; end if;
  update public.notifications set title = p_title, body = p_body, image = p_image, created_at = now()
   where user_id = p_uid and read_at is null and kind = 'shipped' and order_no = p_order_no and preorder_no = p_preorder_no;
  if not found then
    insert into public.notifications (user_id, kind, title, body, order_no, preorder_no, image)
    values (p_uid, 'shipped', p_title, p_body, p_order_no, p_preorder_no, p_image);
  end if;
exception when others then null;
end $$;

create or replace function public._trg_orders_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lbc_tracking <> '' and new.lbc_tracking is distinct from old.lbc_tracking and new.status <> 'cancelled' then
    perform public._notify_shipped(
      coalesce(new.user_id, (select pr.id from public.profiles pr where lower(pr.email) = lower(new.email) limit 1)),
      new.order_no, '', 'Order ' || new.order_no || ' is on the way',
      'Shipped by LBC. Tracking number: ' || new.lbc_tracking || '. Tap to see it and track your parcel.',
      coalesce((select image from public.order_items where order_id = new.id order by id limit 1), ''));
  end if;
  return null;
end $$;
drop trigger if exists orders_notify on public.orders;
create trigger orders_notify after update on public.orders for each row execute function public._trg_orders_notify();

create or replace function public._trg_preorders_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lbc_tracking <> '' and new.lbc_tracking is distinct from old.lbc_tracking and new.status in ('shipped', 'completed') then
    perform public._notify_shipped(new.user_id, '', new.preorder_no, 'Preorder ' || new.preorder_no || ' is on the way',
      'Shipped by LBC. Tracking number: ' || new.lbc_tracking || '. Tap to see it and track your parcel.',
      coalesce((select image from public.preorder_items where preorder_id = new.id and image <> '' order by id limit 1), ''));
  end if;
  return null;
end $$;
drop trigger if exists preorders_notify on public.preorders;
create trigger preorders_notify after update on public.preorders for each row execute function public._trg_preorders_notify();

create or replace function public.shop_my_notifications() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then perform public._err('Please sign in to see your notifications.'); end if;
  return jsonb_build_object(
    'unread', (select count(*) from public.notifications where user_id = auth.uid() and read_at is null),
    'notifications', coalesce((select jsonb_agg(jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'title', n.title, 'body', n.body, 'productId', n.product_id, 'requestId', n.request_id,
        'preorderNo', n.preorder_no, 'orderNo', n.order_no, 'image', n.image, 'read', n.read_at is not null, 'created', public._ts(n.created_at))
      order by n.created_at desc, n.id desc)
      from (select * from public.notifications where user_id = auth.uid() order by created_at desc, id desc limit 50) n), '[]'::jsonb));
end $$;

revoke all on function public._preorder_json(public.preorders) from public, anon, authenticated;
revoke all on function public._notify_shipped(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public._trg_orders_notify() from public, anon, authenticated;
revoke all on function public._trg_preorders_notify() from public, anon, authenticated;
grant execute on function public.admin_preorder_status(jsonb) to authenticated;
grant execute on function public.shop_my_notifications() to authenticated;
