-- ============================================================
-- Smart Insert — endurecimento da auditoria completa (2026-12-12)
-- Como rodar: Supabase → SQL Editor → colar tudo → Run.
-- Pode rodar mais de uma vez. Nada é apagado.
-- Desligue o tradutor do navegador antes de colar.
-- ============================================================

-- 1) Pedidos: cliente anônimo só insere pedido plausível, para
--    vendedor que existe, com tamanho e total limitados.
drop policy if exists pedidos_insert_anon on public.pedidos;
create policy pedidos_insert_anon on public.pedidos
  for insert to anon, authenticated
  with check (
    owner_id is not null
    and exists (select 1 from public.profiles p where p.id = owner_id)
    and length(cliente) between 1 and 200
    and length(coalesce(cliente_whatsapp, '')) <= 30
    and total >= 0 and total <= 1000000
    and pg_column_size(itens) < 20000
    and status = 'novo'
  );

-- 2) Perfil novo nasce piloto/ativo; ninguém se promove a dono
--    pela API. O dono continua sendo só o UUID do Diogo.
drop policy if exists "profiles_insert" on public.profiles;
create policy "profiles_insert" on public.profiles
  for insert to authenticated
  with check (
    auth.uid() = id
    and (
      (plano = 'piloto' and status = 'ativo')
      or id = '0bff3b1a-5d08-436c-abed-ab961f274993'::uuid
    )
  );

-- 3) Buckets públicos com limite de tamanho e tipo de arquivo.
update storage.buckets
   set file_size_limit = 2097152,
       allowed_mime_types = array['image/png','image/jpeg','image/webp','image/gif']
 where id in ('fotos', 'logos');

update storage.buckets
   set file_size_limit = 1048576,
       allowed_mime_types = array['text/html']
 where id = 'pedido';

-- 4) Revogar link curto: vendedor apaga os próprios links.
drop policy if exists "vendedor apaga proprios links curtos" on public.links_curtos;
create policy "vendedor apaga proprios links curtos" on public.links_curtos
  for delete to authenticated using (owner_id = auth.uid());
