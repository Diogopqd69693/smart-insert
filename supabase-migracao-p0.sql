-- Smart Insert — correções P0 da auditoria total (2026-12-12)
-- Rodar no SQL Editor do projeto Smart Insert. Idempotente.
-- 1) Pedidos: esquema de itens validado no banco (anti-XSS/spam)
alter table public.pedidos drop constraint if exists pedidos_itens_formato;
alter table public.pedidos add constraint pedidos_itens_formato check (
  jsonb_typeof(itens) = 'array'
  and jsonb_array_length(itens) between 1 and 200
  and pg_column_size(itens) < 65536
);
-- total não negativo e plausível
alter table public.pedidos drop constraint if exists pedidos_total_plausivel;
alter table public.pedidos add constraint pedidos_total_plausivel
  check (total >= 0 and total < 1000000);
-- 2) Storage: bucket público não precisa de policy de SELECT para
--    servir URL pública; remover a listagem pública enumera UUIDs.
do $$
declare pol record;
begin
  for pol in select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and cmd = 'SELECT' and roles @> array['public']::name[]
  loop
    execute format('drop policy if exists %I on storage.objects', pol.policyname);
  end loop;
end $$;
-- 3) RPC do link curto com search_path fixo
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'get_link_curto') then
    execute 'alter function public.get_link_curto(text) set search_path = public, pg_temp';
  end if;
exception when others then null;
end $$;
