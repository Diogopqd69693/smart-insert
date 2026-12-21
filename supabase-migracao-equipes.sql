-- Smart Insert Rodada 73: planos de equipe (Individual 59/1, Equipe 99/3, Empresa 149/5)
-- Idempotente. Degustacao libera equipe completa (ate 5); plano escolhido ao pagar.
begin;
alter table public.assinaturas add column if not exists plano_assinatura text not null default 'individual';
alter table public.assinaturas add column if not exists limite_vendedores int not null default 1;
alter table public.assinaturas add column if not exists valor_centavos int not null default 5900;
alter table public.assinaturas add column if not exists plano_pendente text;
alter table public.assinaturas add column if not exists plano_pendente_em timestamptz;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_plano_assinatura_chk check (plano_assinatura in ('individual','equipe','empresa'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_limite_chk check (limite_vendedores in (1,3,5));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_valor_chk check (valor_centavos in (5900,9900,14900));
exception when duplicate_object then null; end $$;
alter table public.aceites_assinatura add column if not exists plano_assinatura text not null default 'individual';
alter table public.aceites_assinatura add column if not exists limite_vendedores int not null default 1;
-- relaxa check antigo de valor 5900 se existir
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid='public.aceites_assinatura'::regclass and contype='c' and pg_get_constraintdef(oid) ilike '%valor_centavos%' loop
    execute 'alter table public.aceites_assinatura drop constraint '||quote_ident(c.conname);
  end loop;
end $$;
do $$ begin
  alter table public.aceites_assinatura add constraint aceites_valor_chk check (valor_centavos in (5900,9900,14900));
exception when duplicate_object then null; end $$;

create table if not exists public.empresa_membros (
  owner_id uuid not null, membro_id uuid not null, email text not null default '',
  papel text not null default 'membro' check (papel in ('dono','membro')),
  status text not null default 'ativo' check (status in ('ativo','removido')),
  criado_em timestamptz not null default now(), removido_em timestamptz,
  primary key (owner_id, membro_id));
create unique index if not exists empresa_membros_um_dono_ativo on public.empresa_membros(membro_id) where status='ativo' and papel='membro';
create table if not exists public.empresa_convites (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, email text not null,
  token_hash text not null unique, expira_em timestamptz not null,
  revogado_em timestamptz, aceito_em timestamptz, aceito_por uuid,
  criado_em timestamptz not null default now());
alter table public.empresa_membros enable row level security;
alter table public.empresa_membros force row level security;
alter table public.empresa_convites enable row level security;
alter table public.empresa_convites force row level security;
revoke all on public.empresa_membros, public.empresa_convites from anon, authenticated;
grant select on public.empresa_membros to authenticated;
drop policy if exists empresa_membros_select on public.empresa_membros;
create policy empresa_membros_select on public.empresa_membros for select to authenticated
  using (owner_id = auth.uid() or membro_id = auth.uid());

create or replace function public.empresa_owner_do_membro(p_uid uuid)
returns uuid language sql stable security definer set search_path=public,pg_temp as $$
  select owner_id from public.empresa_membros where membro_id=p_uid and status='ativo' and papel='membro' limit 1 $$;
create or replace function public.pode_acessar_empresa(p_owner uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select p_owner is not null and (p_owner = auth.uid() or exists (
    select 1 from public.empresa_membros m where m.owner_id=p_owner and m.membro_id=auth.uid() and m.status='ativo')) $$;
revoke all on function public.empresa_owner_do_membro(uuid), public.pode_acessar_empresa(uuid) from public;
grant execute on function public.empresa_owner_do_membro(uuid), public.pode_acessar_empresa(uuid) to authenticated;

drop policy if exists clientes_select_proprio on public.clientes;
create policy clientes_select_proprio on public.clientes for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists clientes_insert_proprio on public.clientes;
create policy clientes_insert_proprio on public.clientes for insert to authenticated with check (public.pode_acessar_empresa(owner_id));
drop policy if exists clientes_update_proprio on public.clientes;
create policy clientes_update_proprio on public.clientes for update to authenticated using (public.pode_acessar_empresa(owner_id)) with check (public.pode_acessar_empresa(owner_id));
drop policy if exists clientes_delete_proprio on public.clientes;
create policy clientes_delete_proprio on public.clientes for delete to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists cotacoes_select_proprio on public.cotacoes;
create policy cotacoes_select_proprio on public.cotacoes for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists cotacoes_insert_proprio on public.cotacoes;
create policy cotacoes_insert_proprio on public.cotacoes for insert to authenticated with check (public.pode_acessar_empresa(owner_id));
drop policy if exists cotacoes_update_proprio on public.cotacoes;
create policy cotacoes_update_proprio on public.cotacoes for update to authenticated using (public.pode_acessar_empresa(owner_id)) with check (public.pode_acessar_empresa(owner_id));
drop policy if exists cotacoes_delete_proprio on public.cotacoes;
create policy cotacoes_delete_proprio on public.cotacoes for delete to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists configuracoes_select_proprio on public.configuracoes;
create policy configuracoes_select_proprio on public.configuracoes for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists configuracoes_insert_proprio on public.configuracoes;
create policy configuracoes_insert_proprio on public.configuracoes for insert to authenticated with check (public.pode_acessar_empresa(owner_id));
drop policy if exists configuracoes_update_proprio on public.configuracoes;
create policy configuracoes_update_proprio on public.configuracoes for update to authenticated using (public.pode_acessar_empresa(owner_id)) with check (public.pode_acessar_empresa(owner_id));
drop policy if exists configuracoes_delete_proprio on public.configuracoes;
create policy configuracoes_delete_proprio on public.configuracoes for delete to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists produtos_custom_select_proprio on public.produtos_custom;
create policy produtos_custom_select_proprio on public.produtos_custom for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists produtos_custom_insert_proprio on public.produtos_custom;
create policy produtos_custom_insert_proprio on public.produtos_custom for insert to authenticated with check (public.pode_acessar_empresa(owner_id));
drop policy if exists produtos_custom_update_proprio on public.produtos_custom;
create policy produtos_custom_update_proprio on public.produtos_custom for update to authenticated using (public.pode_acessar_empresa(owner_id)) with check (public.pode_acessar_empresa(owner_id));
drop policy if exists produtos_custom_delete_proprio on public.produtos_custom;
create policy produtos_custom_delete_proprio on public.produtos_custom for delete to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists ultimos_precos_select_proprio on public.ultimos_precos;
create policy ultimos_precos_select_proprio on public.ultimos_precos for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists ultimos_precos_insert_proprio on public.ultimos_precos;
create policy ultimos_precos_insert_proprio on public.ultimos_precos for insert to authenticated with check (public.pode_acessar_empresa(owner_id));
drop policy if exists ultimos_precos_update_proprio on public.ultimos_precos;
create policy ultimos_precos_update_proprio on public.ultimos_precos for update to authenticated using (public.pode_acessar_empresa(owner_id)) with check (public.pode_acessar_empresa(owner_id));
drop policy if exists ultimos_precos_delete_proprio on public.ultimos_precos;
create policy ultimos_precos_delete_proprio on public.ultimos_precos for delete to authenticated using (public.pode_acessar_empresa(owner_id));
-- links curtos: membro le/insere/apaga da empresa; insert restritivo confere trava do dono
drop policy if exists "vendedor insere proprios links curtos" on public.links_curtos;
create policy "vendedor insere proprios links curtos" on public.links_curtos for insert to authenticated with check (public.pode_acessar_empresa(owner_id));
drop policy if exists "vendedor le proprios links curtos" on public.links_curtos;
create policy "vendedor le proprios links curtos" on public.links_curtos for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists "vendedor apaga proprios links curtos" on public.links_curtos;
create policy "vendedor apaga proprios links curtos" on public.links_curtos for delete to authenticated using (public.pode_acessar_empresa(owner_id));
-- pedidos: equipe ve/atualiza/apaga; insert anonimo continua como esta
drop policy if exists pedidos_select_proprio on public.pedidos;
create policy pedidos_select_proprio on public.pedidos for select to authenticated using (public.pode_acessar_empresa(owner_id));
drop policy if exists pedidos_update_proprio on public.pedidos;
create policy pedidos_update_proprio on public.pedidos for update to authenticated using (public.pode_acessar_empresa(owner_id)) with check (public.pode_acessar_empresa(owner_id));
drop policy if exists pedidos_delete_proprio on public.pedidos;
create policy pedidos_delete_proprio on public.pedidos for delete to authenticated using (public.pode_acessar_empresa(owner_id));
-- assinaturas: membro le a do dono (so leitura); escrita continua so servidor
drop policy if exists assinaturas_select_proprio on public.assinaturas;
create policy assinaturas_select_proprio on public.assinaturas for select to authenticated using (public.pode_acessar_empresa(owner_id));

create or replace function public.pode_gerar_link(p_uid uuid)
returns boolean language plpgsql stable security definer set search_path=public,pg_temp as $$
declare a public.assinaturas%rowtype; hoje date := (now() at time zone 'America/Sao_Paulo')::date; dono uuid;
begin
  if p_uid is null then return false; end if;
  if p_uid = '0bff3b1a-5d08-436c-abed-ab961f274993' then return true; end if;
  if not public.assinatura_flag_ligada() then return true; end if;
  dono := coalesce(public.empresa_owner_do_membro(p_uid), p_uid);
  select * into a from public.assinaturas where owner_id = dono;
  if not found then return true; end if;
  if a.plano in ('dono','piloto') then return true; end if;
  if a.assinatura_ativa_ate is not null and hoje <= a.assinatura_ativa_ate then return true; end if;
  if a.carencia_ate is not null and hoje <= a.carencia_ate then return true; end if;
  if a.plano = 'assinante' and a.assinatura_ativa_ate is not null then return false; end if;
  if a.plano = 'assinante' and a.assinatura_ativa_ate is null then return true; end if;
  if a.inicio_degustacao is null then return true; end if;
  return hoje < a.inicio_degustacao + 7;
end $$;
revoke all on function public.pode_gerar_link(uuid) from public;
grant execute on function public.pode_gerar_link(uuid) to authenticated;
drop policy if exists links_curtos_assinatura_insert on public.links_curtos;
create policy links_curtos_assinatura_insert on public.links_curtos as restrictive for insert to authenticated
  with check (public.pode_acessar_empresa(owner_id) and public.pode_gerar_link(auth.uid()));
commit;
select 'equipes-ok' as resultado,
  to_regclass('public.empresa_membros') is not null as membros,
  to_regclass('public.empresa_convites') is not null as convites,
  (select count(*) from public.assinaturas where plano_assinatura='individual') as individuais;
