-- KSD Hobby Shop catalog, exported from the local XAMPP database.
-- Run once in the Supabase SQL editor after schema.sql. Safe to re-run (existing rows are kept).

insert into public.sets (id, name, code, release_date, total, series, created_at) values ('sm12', 'Cosmic Eclipse', 'CEC', '2019-11-01', 236, 'Sun & Moon', '2026-12-08 22:48:22+08') on conflict (id) do nothing;
insert into public.sets (id, name, code, release_date, total, series, created_at) values ('swsh2', 'Rebel Clash', 'RCL', '2020-05-01', 192, 'Sword & Shield', '2026-12-08 21:56:35+08') on conflict (id) do nothing;
insert into public.sets (id, name, code, release_date, total, series, created_at) values ('sv06', 'Twilight Masquerade', 'TWM', '2024-05-24', 167, 'Scarlet & Violet', '2026-12-08 21:42:17+08') on conflict (id) do nothing;
insert into public.sets (id, name, code, release_date, total, series, created_at) values ('mep', 'MEP Black Star Promos', 'MEP', '2025-09-26', 0, 'Mega Evolution', '2026-12-08 22:51:00+08') on conflict (id) do nothing;
insert into public.sets (id, name, code, release_date, total, series, created_at) values ('me02', 'Phantasmal Flames', 'PFL', '2025-11-14', 94, 'Mega Evolution', '2026-12-08 22:50:31+08') on conflict (id) do nothing;


-- Keep new product ids after the imported ones.
select setval(pg_get_serial_sequence('public.products', 'id'), greatest((select coalesce(max(id), 0) from public.products), 1));
