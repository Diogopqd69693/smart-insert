begin;
drop table if exists aplicar_antes;
create temp table aplicar_antes as
select
  to_regclass('public.aceites_termos') is not null as aceites_antes,
  to_regclass('public.assinaturas') is not null as assinaturas_antes,
  to_regclass('public.config_sistema') is not null as config_antes,
  (select count(*) from public.profiles) as profiles_antes;
do $$
declare
  flag boolean;
  planos_invalidos int;
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.links_curtos') is null then
    raise exception 'profiles ou links_curtos nao existe: projeto errado ou migracoes anteriores faltando, parar';
  end if;
  if to_regclass('public.config_sistema') is not null then
    execute 'select valor = ''true''::jsonb from public.config_sistema where chave = ''assinatura_ativa''' into flag;
    if coalesce(flag, false) then
      raise exception 'flag assinatura_ativa ja esta ligada: este arquivo e so para aplicar com a flag desligada, parar';
    end if;
  end if;
  select count(*) into planos_invalidos from public.profiles
   where plano not in ('dono', 'piloto', 'degustacao', 'assinante');
  if planos_invalidos > 0 then
    raise exception 'existe perfil com plano fora do esperado: parar e conferir antes';
  end if;
end $$;

create table if not exists public.aceites_termos (
  id bigint generated always as identity primary key,
  owner_id uuid not null,
  termos_versao text not null
    check (char_length(termos_versao) between 1 and 40),
  privacidade_versao text not null
    check (char_length(privacidade_versao) between 1 and 40),
  documento text not null
    check (char_length(documento) between 1 and 120),
  documento_hash text not null check (documento_hash ~ '^[0-9a-f]{64}$'),
  app_versao text not null default '' check (char_length(app_versao) <= 40),
  aceito_em timestamptz not null default now()
);

do $$
begin
  begin
    alter table public.aceites_termos
      add constraint aceites_termos_versoes_nao_vazias
      check (char_length(termos_versao) >= 1
         and char_length(privacidade_versao) >= 1
         and char_length(documento) >= 1);
  exception when duplicate_object then null;
  end;
end $$;

create index if not exists aceites_termos_owner_idx
  on public.aceites_termos (owner_id, aceito_em desc);

create unique index if not exists aceites_termos_unico_idx
  on public.aceites_termos
  (owner_id, termos_versao, privacidade_versao, documento_hash);

create or replace function public.aceites_termos_proteger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.aceito_em := now();
  if exists (
    select 1 from public.aceites_termos
     where owner_id = new.owner_id
       and termos_versao = new.termos_versao
       and privacidade_versao = new.privacidade_versao
       and documento_hash = new.documento_hash
  ) then
    return null;
  end if;
  return new;
end $$;

revoke all on function public.aceites_termos_proteger()
  from public, anon, authenticated;

drop trigger if exists trg_aceites_termos_proteger on public.aceites_termos;
create trigger trg_aceites_termos_proteger
  before insert on public.aceites_termos
  for each row execute function public.aceites_termos_proteger();

alter table public.aceites_termos enable row level security;
alter table public.aceites_termos force row level security;

revoke all on table public.aceites_termos from public, anon, authenticated;
grant select, insert on table public.aceites_termos to authenticated;

drop policy if exists aceites_termos_insert_proprio on public.aceites_termos;
create policy aceites_termos_insert_proprio
  on public.aceites_termos for insert
  to authenticated
  with check (owner_id = auth.uid());

drop policy if exists aceites_termos_select_proprio on public.aceites_termos;
create policy aceites_termos_select_proprio
  on public.aceites_termos for select
  to authenticated
  using (owner_id = auth.uid());

alter table public.profiles
  add column if not exists inicio_degustacao date,
  add column if not exists assinatura_ativa_ate date,
  add column if not exists carencia_ate date,
  add column if not exists mp_preapproval_id text,
  add column if not exists mp_payer_id text;

alter table public.profiles drop constraint if exists profiles_plano_valido;
alter table public.profiles add constraint profiles_plano_valido
  check (plano in ('dono', 'piloto', 'degustacao', 'assinante'));

create table if not exists public.config_sistema (
  chave text primary key,
  valor jsonb not null,
  atualizado_em timestamptz not null default now()
);
insert into public.config_sistema (chave, valor)
  values ('assinatura_ativa', 'false'::jsonb)
  on conflict (chave) do nothing;

alter table public.config_sistema enable row level security;
alter table public.config_sistema force row level security;
revoke all on table public.config_sistema from public, anon, authenticated;
grant select, insert, update on table public.config_sistema to authenticated;

drop policy if exists config_sistema_select on public.config_sistema;
create policy config_sistema_select on public.config_sistema
  for select to authenticated using (true);

drop policy if exists config_sistema_insert on public.config_sistema;
create policy config_sistema_insert on public.config_sistema
  for insert to authenticated
  with check (auth.uid() = '0bff3b1a-5d08-436c-abed-ab961f274993');

drop policy if exists config_sistema_update on public.config_sistema;
create policy config_sistema_update on public.config_sistema
  for update to authenticated
  using (auth.uid() = '0bff3b1a-5d08-436c-abed-ab961f274993')
  with check (auth.uid() = '0bff3b1a-5d08-436c-abed-ab961f274993');

create or replace function public.assinatura_flag_ligada()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select valor = 'true'::jsonb from public.config_sistema
      where chave = 'assinatura_ativa'),
    false);
$$;
revoke all on function public.assinatura_flag_ligada() from public;
grant execute on function public.assinatura_flag_ligada() to authenticated;

create table if not exists public.assinaturas (
  owner_id uuid primary key,
  plano text not null default 'piloto'
    check (plano in ('dono', 'piloto', 'degustacao', 'assinante')),
  inicio_degustacao date,
  assinatura_ativa_ate date,
  carencia_ate date,
  mp_preapproval_id text,
  mp_payer_id text,
  mp_status text check (mp_status is null or mp_status in
    ('pending', 'authorized', 'paused', 'cancelled')),
  mp_ultimo_pagamento_id text,
  cancelada_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists assinaturas_mp_preapproval_idx
  on public.assinaturas (mp_preapproval_id)
  where mp_preapproval_id is not null;

alter table public.assinaturas enable row level security;
alter table public.assinaturas force row level security;

revoke all on table public.assinaturas from public, anon, authenticated;
grant select on table public.assinaturas to authenticated;

drop policy if exists assinaturas_select_proprio on public.assinaturas;
create policy assinaturas_select_proprio on public.assinaturas
  for select to authenticated
  using (owner_id = auth.uid()
      or auth.uid() = '0bff3b1a-5d08-436c-abed-ab961f274993');

create table if not exists public.aceites_assinatura (
  id bigint generated always as identity primary key,
  owner_id uuid not null,
  valor_centavos int not null check (valor_centavos = 5900),
  documento text not null check (char_length(documento) between 1 and 120),
  documento_hash text not null check (documento_hash ~ '^[0-9a-f]{64}$'),
  aceito_em timestamptz not null default now()
);
create index if not exists aceites_assinatura_owner_idx
  on public.aceites_assinatura (owner_id, aceito_em desc);
create unique index if not exists aceites_assinatura_unico_idx
  on public.aceites_assinatura (owner_id, valor_centavos, documento_hash);

create or replace function public.aceites_assinatura_proteger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.aceito_em := now();
  if exists (
    select 1 from public.aceites_assinatura
     where owner_id = new.owner_id
       and valor_centavos = new.valor_centavos
       and documento_hash = new.documento_hash
  ) then
    return null;
  end if;
  return new;
end $$;

revoke all on function public.aceites_assinatura_proteger() from public, anon, authenticated;

drop trigger if exists trg_aceites_assinatura_proteger on public.aceites_assinatura;
create trigger trg_aceites_assinatura_proteger
  before insert on public.aceites_assinatura
  for each row execute function public.aceites_assinatura_proteger();

alter table public.aceites_assinatura enable row level security;
alter table public.aceites_assinatura force row level security;
revoke all on table public.aceites_assinatura from public, anon, authenticated;
grant select, insert on table public.aceites_assinatura to authenticated;

drop policy if exists aceites_assinatura_insert_proprio on public.aceites_assinatura;
create policy aceites_assinatura_insert_proprio on public.aceites_assinatura
  for insert to authenticated with check (owner_id = auth.uid());

drop policy if exists aceites_assinatura_select_proprio on public.aceites_assinatura;
create policy aceites_assinatura_select_proprio on public.aceites_assinatura
  for select to authenticated using (owner_id = auth.uid());

create table if not exists public.webhook_eventos (
  evento_chave text primary key,
  tipo text not null,
  recurso_id text,
  owner_id uuid,
  resultado text,
  payload jsonb not null default '{}'::jsonb,
  recebido_em timestamptz not null default now(),
  processado_em timestamptz
);
alter table public.webhook_eventos enable row level security;
alter table public.webhook_eventos force row level security;
revoke all on table public.webhook_eventos from public, anon, authenticated;

create or replace function public.assinaturas_espelhar_profiles()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.atualizado_em := now();
  update public.profiles
     set plano = new.plano,
         inicio_degustacao = new.inicio_degustacao,
         assinatura_ativa_ate = new.assinatura_ativa_ate,
         carencia_ate = new.carencia_ate,
         mp_preapproval_id = new.mp_preapproval_id,
         mp_payer_id = new.mp_payer_id
   where id = new.owner_id;
  return new;
end $$;

revoke all on function public.assinaturas_espelhar_profiles() from public, anon, authenticated;

drop trigger if exists trg_assinaturas_espelhar on public.assinaturas;
create trigger trg_assinaturas_espelhar
  before insert or update on public.assinaturas
  for each row execute function public.assinaturas_espelhar_profiles();

create or replace function public.profiles_proteger_assinatura()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null
     and auth.uid() <> '0bff3b1a-5d08-436c-abed-ab961f274993'
     and pg_trigger_depth() <= 1
     and (new.plano is distinct from old.plano
       or new.inicio_degustacao is distinct from old.inicio_degustacao
       or new.assinatura_ativa_ate is distinct from old.assinatura_ativa_ate
       or new.carencia_ate is distinct from old.carencia_ate
       or new.mp_preapproval_id is distinct from old.mp_preapproval_id
       or new.mp_payer_id is distinct from old.mp_payer_id) then
    raise exception 'campos de assinatura so mudam pelo servidor';
  end if;
  return new;
end $$;

revoke all on function public.profiles_proteger_assinatura() from public, anon, authenticated;

drop trigger if exists trg_profiles_proteger_assinatura on public.profiles;
create trigger trg_profiles_proteger_assinatura
  before update on public.profiles
  for each row execute function public.profiles_proteger_assinatura();

create or replace function public.profiles_criar_assinatura()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if new.id = '0bff3b1a-5d08-436c-abed-ab961f274993' or new.plano = 'dono' then
    insert into public.assinaturas (owner_id, plano)
      values (new.id, 'dono') on conflict (owner_id) do nothing;
  elsif public.assinatura_flag_ligada() then
    insert into public.assinaturas (owner_id, plano, inicio_degustacao)
      values (new.id, 'degustacao', hoje) on conflict (owner_id) do nothing;
  else
    insert into public.assinaturas (owner_id, plano)
      values (new.id, 'piloto') on conflict (owner_id) do nothing;
  end if;
  return new;
end $$;

revoke all on function public.profiles_criar_assinatura() from public, anon, authenticated;

drop trigger if exists trg_profiles_criar_assinatura on public.profiles;
create trigger trg_profiles_criar_assinatura
  after insert on public.profiles
  for each row execute function public.profiles_criar_assinatura();

insert into public.assinaturas (owner_id, plano)
select p.id,
       case when p.id = '0bff3b1a-5d08-436c-abed-ab961f274993'
                 or p.plano = 'dono' then 'dono' else 'piloto' end
  from public.profiles p
 where not exists (select 1 from public.assinaturas a where a.owner_id = p.id)
on conflict (owner_id) do nothing;

create or replace function public.pode_gerar_link(p_uid uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  a public.assinaturas%rowtype;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if p_uid is null then return false; end if;
  if p_uid = '0bff3b1a-5d08-436c-abed-ab961f274993' then return true; end if;
  if not public.assinatura_flag_ligada() then return true; end if;

  select * into a from public.assinaturas where owner_id = p_uid;
  if not found then return true; end if;
  if a.plano in ('dono', 'piloto') then return true; end if;
  if a.assinatura_ativa_ate is not null and hoje <= a.assinatura_ativa_ate then
    return true;
  end if;
  if a.carencia_ate is not null and hoje <= a.carencia_ate then
    return true;
  end if;
  if a.plano = 'assinante' and a.assinatura_ativa_ate is not null then
    return false;
  end if;
  if a.plano = 'assinante' and a.assinatura_ativa_ate is null then
    return true;
  end if;
  if a.inicio_degustacao is null then return true; end if;
  return hoje < a.inicio_degustacao + 7;
end $$;
revoke all on function public.pode_gerar_link(uuid) from public;
grant execute on function public.pode_gerar_link(uuid) to authenticated;

drop policy if exists links_curtos_assinatura_insert on public.links_curtos;
create policy links_curtos_assinatura_insert on public.links_curtos
  as restrictive for insert to authenticated
  with check (public.pode_gerar_link(auth.uid()));

commit;
select
  'aceites-assinatura-ok' as resultado,
  a.aceites_antes,
  a.assinaturas_antes,
  a.config_antes,
  a.profiles_antes,
  to_regclass('public.aceites_termos') is not null as aceites_depois,
  to_regclass('public.assinaturas') is not null as assinaturas_depois,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'aceites_termos') as politicas_aceites,
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.aceites_termos'::regclass) as rls_aceites,
  public.assinatura_flag_ligada() as flag_ligada,
  (select count(*) from pg_policies where schemaname = 'public' and policyname = 'links_curtos_assinatura_insert') as trava_links,
  (select count(*) from public.profiles) as profiles_depois,
  (select count(*) from public.assinaturas) as com_estado,
  (select count(*) from public.assinaturas where plano in ('dono', 'piloto')) as isentos,
  (select count(*) from public.profiles p where not exists (select 1 from public.assinaturas s where s.owner_id = p.id)) as sem_estado,
  has_table_privilege('anon', 'public.aceites_termos', 'select') as anon_le_aceites,
  has_table_privilege('anon', 'public.webhook_eventos', 'select') as anon_le_webhook,
  has_table_privilege('authenticated', 'public.assinaturas', 'update') as vendedor_altera_assinatura,
  exists (select 1 from public.profiles where id = '0bff3b1a-5d08-436c-abed-ab961f274993' and plano = 'dono') as dono_presente
from aplicar_antes a;
