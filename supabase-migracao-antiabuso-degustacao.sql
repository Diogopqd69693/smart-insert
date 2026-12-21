-- =====================================================================
-- Smart Insert — antiabuso da degustação (Rodada 72, 2026-12-20)
-- Uma degustação por pessoa, sem coletar CPF:
--   1. tabela degustacao_registros só com HASHES (aparelho, e-mail
--      normalizado, IP) — nenhum identificador cru, nenhum MAC;
--   2. gatilho de criação: e-mail normalizado que já teve conta com
--      degustação/assinatura, ou domínio descartável conhecido,
--      nasce com a degustação já vencida (pode assinar pagando);
--   3. aparelho/IP são conferidos pela função registrar-degustacao.
-- Gmail/Hotmail/Outlook/Yahoo são LIBERADOS de propósito.
-- Idempotente. Rollback: supabase-migracao-antiabuso-degustacao-rollback.sql
-- =====================================================================
begin;

create table if not exists public.degustacao_registros (
  owner_id uuid primary key,
  aparelho_hash text check (aparelho_hash is null or aparelho_hash ~ '^[0-9a-f]{64}$'),
  email_norm_hash text check (email_norm_hash is null or email_norm_hash ~ '^[0-9a-f]{64}$'),
  ip_hash text check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  criado_em timestamptz not null default now()
);
create index if not exists degustacao_registros_aparelho_idx
  on public.degustacao_registros (aparelho_hash) where aparelho_hash is not null;
create index if not exists degustacao_registros_email_idx
  on public.degustacao_registros (email_norm_hash) where email_norm_hash is not null;
create index if not exists degustacao_registros_ip_idx
  on public.degustacao_registros (ip_hash, criado_em) where ip_hash is not null;

alter table public.degustacao_registros enable row level security;
alter table public.degustacao_registros force row level security;
revoke all on table public.degustacao_registros from public, anon, authenticated;
-- Sem policy para authenticated/anon: só service_role (função) lê/grava.

create or replace function public.email_normalizado_degustacao(p_email text)
returns text
language sql
immutable
as $$
  select case
    when p_email is null or position('@' in lower(trim(p_email))) = 0
      then lower(trim(coalesce(p_email, '')))
    when split_part(lower(trim(p_email)), '@', 2) in ('gmail.com', 'googlemail.com')
      then replace(split_part(split_part(lower(trim(p_email)), '@', 1), '+', 1), '.', '') || '@gmail.com'
    else split_part(split_part(lower(trim(p_email)), '@', 1), '+', 1)
         || '@' || split_part(lower(trim(p_email)), '@', 2)
  end;
$$;
revoke all on function public.email_normalizado_degustacao(text) from public, anon, authenticated;

create or replace function public.email_descartavel_degustacao(p_email text)
returns boolean
language sql
immutable
as $$
  select split_part(lower(trim(coalesce(p_email, ''))), '@', 2) in (
    'mailinator.com','tempmail.com','temp-mail.org','10minutemail.com',
    '10minutemail.net','guerrillamail.com','guerrillamail.net',
    'sharklasers.com','yopmail.com','yopmail.fr','throwawaymail.com',
    'getnada.com','nada.email','maildrop.cc','dispostable.com',
    'fakeinbox.com','trashmail.com','trashmail.net','mintemail.com',
    'mohmal.com','emailondeck.com','tempinbox.com','spamgourmet.com',
    'mytrashmail.com','mailnesia.com','mailcatch.com','inboxbear.com',
    'burnermail.io','anonaddy.me','simplelogin.co','duck.com',
    'relay.firefox.com','33mail.com','spam4.me','grr.la','pokemail.net',
    'tempr.email','discard.email','mail-temp.com','tmpmail.org',
    'tmpmail.net','linshiyouxiang.net','1secmail.com','1secmail.org',
    '1secmail.net','emailfake.com','generator.email','mailtothis.com',
    'crazymailing.com','mailsac.com','moakt.com','temp-mail.io',
    'email-temp.com','fakemail.net','tmpeml.com','inboxkitten.com')
  or split_part(lower(trim(coalesce(p_email, ''))), '@', 2) ~
    '(^|[.-])(temp-?mail|tempmail|disposable|fake-?mail|trash-?mail|throwaway|burner-?mail|guerrilla-?mail|mailinator|yopmail|10minute-?mail|minute-?mail|spam-?mail|junk-?mail)([.-]|$)';
$$;
revoke all on function public.email_descartavel_degustacao(text) from public, anon, authenticated;

-- Gatilho de criação com antiabuso por e-mail (substitui o anterior;
-- dono/isento/flag desligada comportam-se exatamente como antes).
create or replace function public.profiles_criar_assinatura()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  repetido boolean := false;
begin
  if new.id = '0bff3b1a-5d08-436c-abed-ab961f274993' or new.plano = 'dono' then
    insert into public.assinaturas (owner_id, plano)
      values (new.id, 'dono') on conflict (owner_id) do nothing;
  elsif public.assinatura_flag_ligada() then
    repetido := public.email_descartavel_degustacao(new.email)
      or exists (
        select 1 from public.profiles p
         where p.id <> new.id
           and public.email_normalizado_degustacao(p.email)
               = public.email_normalizado_degustacao(new.email)
           and coalesce(new.email, '') <> '');
    if repetido then
      -- Sem nova degustação: nasce vencida, assinar pagando continua.
      insert into public.assinaturas (owner_id, plano, inicio_degustacao)
        values (new.id, 'degustacao', hoje - 7)
        on conflict (owner_id) do nothing;
    else
      insert into public.assinaturas (owner_id, plano, inicio_degustacao)
        values (new.id, 'degustacao', hoje)
        on conflict (owner_id) do nothing;
    end if;
  else
    insert into public.assinaturas (owner_id, plano)
      values (new.id, 'piloto') on conflict (owner_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.profiles_criar_assinatura() from public, anon, authenticated;

commit;
select 'antiabuso-degustacao-ok' as resultado,
  to_regclass('public.degustacao_registros') is not null as tabela_registros,
  public.email_normalizado_degustacao('Lo.Ja+promo@Gmail.com') as exemplo_normalizado,
  public.email_descartavel_degustacao('x@mailinator.com') as exemplo_descartavel,
  public.email_descartavel_degustacao('loja@gmail.com') as gmail_liberado;
