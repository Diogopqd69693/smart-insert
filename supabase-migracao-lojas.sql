-- Smart Insert Rodada 74: mais de uma loja/segmento na mesma conta.
-- Idempotente. NAO apaga nem reescreve dado existente: toda linha
-- antiga ganha loja_id='principal' pelo DEFAULT (a loja de sempre).
-- Cada loja extra e um uuid na tabela lojas e custa +R$ 29/mes na
-- mesma assinatura (valor derivado no servidor, nunca do cliente).
-- Equipe POR LOJA: empresa_membros.loja_id='todas' e o convite antigo
-- (vale para todas); 'principal'/uuid = so aquela loja.
-- Rodar ANTES de publicar o index.html da Rodada 74 e as funcoes
-- lojas/criar-assinatura/equipe/webhook atualizadas.
begin;

create table if not exists public.lojas (
  owner_id uuid not null,
  id text not null default gen_random_uuid()::text,
  nome text not null default 'Minha loja',
  principal boolean not null default false,
  arquivada_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  primary key (owner_id, id),
  constraint lojas_id_valido check (id = 'principal' or id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  constraint lojas_principal_id check ((principal and id = 'principal') or (not principal and id <> 'principal'))
);
create unique index if not exists lojas_uma_principal on public.lojas(owner_id) where principal;
alter table public.lojas enable row level security;
alter table public.lojas force row level security;
revoke all on public.lojas from anon, authenticated;
grant select on public.lojas to authenticated;

-- Loja principal de quem ja existe (nome da configuracao/perfil).
insert into public.lojas (owner_id, id, nome, principal)
select o.owner_id, 'principal',
       coalesce(nullif(c.business_name, ''), nullif(p.business_name, ''), 'Minha loja'), true
from (
  select id as owner_id from public.profiles
  union select owner_id from public.configuracoes
  union select owner_id from public.assinaturas
  union select owner_id from public.clientes
  union select owner_id from public.cotacoes
) o
left join public.configuracoes c on c.owner_id = o.owner_id
left join public.profiles p on p.id = o.owner_id
on conflict (owner_id, id) do nothing;

-- loja_id em todas as tabelas de dados da loja.
alter table public.clientes add column if not exists loja_id text not null default 'principal';
alter table public.cotacoes add column if not exists loja_id text not null default 'principal';
alter table public.configuracoes add column if not exists loja_id text not null default 'principal';
alter table public.produtos_custom add column if not exists loja_id text not null default 'principal';
alter table public.ultimos_precos add column if not exists loja_id text not null default 'principal';
alter table public.links_curtos add column if not exists loja_id text not null default 'principal';
alter table public.pedidos add column if not exists loja_id text not null default 'principal';
alter table public.empresa_membros add column if not exists loja_id text not null default 'todas';
alter table public.empresa_convites add column if not exists loja_id text not null default 'todas';
alter table public.assinaturas add column if not exists lojas_extras int not null default 0;
alter table public.aceites_assinatura add column if not exists lojas_extras int not null default 0;

-- Unicidades passam a incluir a loja (mesmo cliente/produto pode
-- existir em duas lojas sem colidir). Remove so restricao unica/PK
-- antiga sem loja_id das tabelas de dados; nao toca em dado.
do $$ declare c record; begin
  for c in
    select con.conname, rel.relname
    from pg_constraint con join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public' and con.contype in ('u','p')
      and rel.relname in ('clientes','cotacoes','configuracoes','produtos_custom','ultimos_precos','empresa_membros')
      and not exists (
        select 1 from unnest(con.conkey) k
        join pg_attribute a on a.attrelid = rel.oid and a.attnum = k
        where a.attname = 'loja_id')
  loop
    execute format('alter table public.%I drop constraint %I', c.relname, c.conname);
  end loop;
end $$;
drop index if exists public.idx_produtos_custom_owner_catalogo;
create unique index if not exists clientes_owner_loja_local_uidx on public.clientes(owner_id, loja_id, local_id);
create unique index if not exists cotacoes_owner_loja_local_uidx on public.cotacoes(owner_id, loja_id, local_id);
create unique index if not exists configuracoes_owner_loja_uidx on public.configuracoes(owner_id, loja_id);
create unique index if not exists produtos_owner_loja_local_uidx on public.produtos_custom(owner_id, loja_id, local_id);
create unique index if not exists produtos_owner_loja_catalogo_uidx on public.produtos_custom(owner_id, loja_id, catalogo_id) where catalogo_id is not null;
create unique index if not exists ultimos_owner_loja_produto_uidx on public.ultimos_precos(owner_id, loja_id, produto_id);
create unique index if not exists empresa_membros_owner_membro_loja_uidx on public.empresa_membros(owner_id, membro_id, loja_id);
create index if not exists idx_clientes_owner_loja on public.clientes(owner_id, loja_id);
create index if not exists idx_cotacoes_owner_loja on public.cotacoes(owner_id, loja_id);
create index if not exists idx_produtos_owner_loja on public.produtos_custom(owner_id, loja_id);
create index if not exists idx_links_owner_loja on public.links_curtos(owner_id, loja_id);
create index if not exists idx_pedidos_owner_loja on public.pedidos(owner_id, loja_id);
-- Membro pode estar em varias lojas do MESMO dono (uma linha por
-- loja); o indice antigo de um-membro-ativo impedia isso. A trava de
-- uma-empresa-so continua na funcao equipe (aceitar confere o dono).
drop index if exists public.empresa_membros_um_dono_ativo;
create unique index if not exists empresa_membros_membro_loja_ativo
  on public.empresa_membros(membro_id, loja_id) where status = 'ativo' and papel = 'membro';

-- Preco: plano + 2900 por loja extra ativa. A trava antiga de valor
-- fixo sai; entra a formula (servidor deriva, cliente nao manda).
do $$ declare c record; begin
  for c in select conname, 'assinaturas' as t from pg_constraint
    where conrelid = 'public.assinaturas'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%valor_centavos%'
  loop execute 'alter table public.assinaturas drop constraint ' || quote_ident(c.conname); end loop;
  for c in select conname from pg_constraint
    where conrelid = 'public.aceites_assinatura'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%valor_centavos%'
  loop execute 'alter table public.aceites_assinatura drop constraint ' || quote_ident(c.conname); end loop;
end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_lojas_extras_chk
    check (lojas_extras between 0 and 20);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_valor_lojas_chk
    check (valor_centavos = (case plano_assinatura when 'equipe' then 9900 when 'empresa' then 14900 else 5900 end) + 2900 * lojas_extras);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.aceites_assinatura add constraint aceites_lojas_extras_chk
    check (lojas_extras between 0 and 20);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.aceites_assinatura add constraint aceites_valor_lojas_chk
    check (valor_centavos = (case plano_assinatura when 'equipe' then 9900 when 'empresa' then 14900 else 5900 end) + 2900 * lojas_extras);
exception when duplicate_object then null; end $$;

-- Acesso por loja: dono tudo; membro so onde foi incluido
-- ('todas' = convite antigo). Loja extra precisa existir e ser do dono.
create or replace function public.pode_acessar_loja(p_owner uuid, p_loja text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_owner is not null and coalesce(p_loja, 'principal') <> '' and (
    (p_owner = auth.uid() and (coalesce(p_loja,'principal') = 'principal' or exists (
      select 1 from public.lojas l where l.owner_id = p_owner and l.id = p_loja)))
    or exists (
      select 1 from public.empresa_membros m
      where m.owner_id = p_owner and m.membro_id = auth.uid() and m.status = 'ativo'
        and (m.loja_id = 'todas' or m.loja_id = coalesce(p_loja,'principal'))
        and (coalesce(p_loja,'principal') = 'principal' or exists (
          select 1 from public.lojas l where l.owner_id = p_owner and l.id = p_loja and l.arquivada_em is null)))
  ) $$;
create or replace function public.loja_ativa(p_owner uuid, p_loja text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(p_loja,'principal') = 'principal' or exists (
    select 1 from public.lojas l
    where l.owner_id = p_owner and l.id = p_loja and l.arquivada_em is null) $$;
revoke all on function public.pode_acessar_loja(uuid, text), public.loja_ativa(uuid, text) from public;
grant execute on function public.pode_acessar_loja(uuid, text), public.loja_ativa(uuid, text) to authenticated;

drop policy if exists lojas_select on public.lojas;
create policy lojas_select on public.lojas for select to authenticated
  using (public.pode_acessar_loja(owner_id, id)
         or (owner_id = auth.uid()));

-- Politicas das tabelas de dados: mesma forma da Rodada 73, agora
-- conferindo a loja da linha (isolamento entre segmentos).
do $$ declare t text; begin
  foreach t in array array['clientes','cotacoes','configuracoes','produtos_custom','ultimos_precos'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select_proprio', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.pode_acessar_loja(owner_id, loja_id))', t || '_select_proprio', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_proprio', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.pode_acessar_loja(owner_id, loja_id) and public.loja_ativa(owner_id, loja_id))', t || '_insert_proprio', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_proprio', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.pode_acessar_loja(owner_id, loja_id)) with check (public.pode_acessar_loja(owner_id, loja_id) and public.loja_ativa(owner_id, loja_id))', t || '_update_proprio', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_proprio', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.pode_acessar_loja(owner_id, loja_id))', t || '_delete_proprio', t);
  end loop;
end $$;

drop policy if exists "vendedor insere proprios links curtos" on public.links_curtos;
create policy "vendedor insere proprios links curtos" on public.links_curtos
  for insert to authenticated with check (public.pode_acessar_loja(owner_id, loja_id));
drop policy if exists "vendedor le proprios links curtos" on public.links_curtos;
create policy "vendedor le proprios links curtos" on public.links_curtos
  for select to authenticated using (public.pode_acessar_loja(owner_id, loja_id));
drop policy if exists "vendedor apaga proprios links curtos" on public.links_curtos;
create policy "vendedor apaga proprios links curtos" on public.links_curtos
  for delete to authenticated using (public.pode_acessar_loja(owner_id, loja_id));
-- Trava de degustacao/assinatura continua; loja arquivada nao gera link novo.
drop policy if exists links_curtos_assinatura_insert on public.links_curtos;
create policy links_curtos_assinatura_insert on public.links_curtos as restrictive
  for insert to authenticated
  with check (public.pode_acessar_loja(owner_id, loja_id)
              and public.loja_ativa(owner_id, loja_id)
              and public.pode_gerar_link(auth.uid()));

drop policy if exists pedidos_select_proprio on public.pedidos;
create policy pedidos_select_proprio on public.pedidos for select to authenticated
  using (public.pode_acessar_loja(owner_id, loja_id) or owner_id = auth.uid());
drop policy if exists pedidos_update_proprio on public.pedidos;
create policy pedidos_update_proprio on public.pedidos for update to authenticated
  using (public.pode_acessar_loja(owner_id, loja_id) or owner_id = auth.uid())
  with check (owner_id = auth.uid() or public.pode_acessar_loja(owner_id, loja_id));
drop policy if exists pedidos_delete_proprio on public.pedidos;
create policy pedidos_delete_proprio on public.pedidos for delete to authenticated
  using (public.pode_acessar_loja(owner_id, loja_id) or owner_id = auth.uid());

-- Link antigo abre na loja certa: get_link_curto devolve a loja junto.
create or replace function public.get_link_curto(p_code text)
returns jsonb language sql security definer stable set search_path = public, pg_temp as $$
  select jsonb_build_object('tipo', tipo, 'payload', payload, 'loja_id', loja_id)
  from public.links_curtos where code = p_code;
$$;
revoke all on function public.get_link_curto(text) from public;
grant execute on function public.get_link_curto(text) to anon, authenticated;

-- Pedido cai na loja do LINK (autoritativo), nao no que o cliente
-- mandar. Sem link, loja extra so se existir e for do dono; senao
-- recusa (nunca mistura segmento em silencio). A trava de preco
-- (validar_pedido) continua intacta, rodando no mesmo insert.
create or replace function public.loja_do_pedido()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_loja text;
begin
  if coalesce(btrim(new.link_codigo), '') <> '' then
    select loja_id into v_loja from public.links_curtos
     where code = new.link_codigo and owner_id = new.owner_id;
    if v_loja is not null then new.loja_id := v_loja; return new; end if;
    -- link inexistente: validar_pedido recusa com a mensagem dele.
    new.loja_id := 'principal'; return new;
  end if;
  if coalesce(new.loja_id, 'principal') = 'principal' then
    new.loja_id := 'principal'; return new;
  end if;
  if not exists (select 1 from public.lojas
                  where owner_id = new.owner_id and id = new.loja_id) then
    raise exception 'loja do pedido nao encontrada';
  end if;
  return new;
end $$;
drop trigger if exists trg_loja_pedido on public.pedidos;
create trigger trg_loja_pedido before insert on public.pedidos
  for each row execute function public.loja_do_pedido();

commit;
select 'lojas-ok' as resultado,
  to_regclass('public.lojas') is not null as tabela_lojas,
  (select count(*) from public.lojas where principal) as lojas_principais,
  (select count(*) from public.lojas where not principal and arquivada_em is null) as lojas_extras_ativas;
