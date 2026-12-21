-- Smart Insert Rodada 75: excluir loja extra (encerrar, nao pausar).
-- Idempotente. NAO apaga dado nenhum: excluir marca excluida_em e
-- retencao_ate = excluida_em + 90 dias. Dentro dos 90 dias o SUPORTE
-- restaura com:
--   update public.lojas set excluida_em = null, retencao_ate = null,
--     atualizado_em = now()
--   where owner_id = '<uuid do dono>' and id = '<uuid da loja>';
--   -- e, se o dono for assinante, a funcao lojas/MP volta a contar
--   -- +R$ 29 na proxima cobranca (restaurar pelo suporte deve
--   -- reajustar assinaturas.lojas_extras/valor e o preapproval).
-- Depois da retencao os dados PODEM ser apagados de vez por processo
-- do suporte (nao ha expurgo automatico prometido ao vendedor).
-- Rodar ANTES de publicar as funcoes lojas/criar-assinatura/equipe e
-- o index.html da Rodada 75 (as funcoes filtram excluida_em).
begin;

alter table public.lojas add column if not exists excluida_em timestamptz;
alter table public.lojas add column if not exists retencao_ate timestamptz;
do $$ begin
  alter table public.lojas add constraint lojas_retencao_chk
    check ((excluida_em is null and retencao_ate is null)
        or (excluida_em is not null and retencao_ate is not null
            and retencao_ate > excluida_em));
exception when duplicate_object then null; end $$;
-- A principal nunca e excluida (so loja extra tem o botao/acao).
do $$ begin
  alter table public.lojas add constraint lojas_principal_nao_exclui_chk
    check (not principal or excluida_em is null);
exception when duplicate_object then null; end $$;

-- Acesso por loja: loja excluida nao e acessivel nem pelo dono nem
-- pela equipe (some da lista, nao gera link novo, dados parados).
-- O dono ainda LE a linha em public.lojas pela politica lojas_select
-- (owner_id = auth.uid()), mas o aplicativo esconde a excluida.
create or replace function public.pode_acessar_loja(p_owner uuid, p_loja text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_owner is not null and coalesce(p_loja, 'principal') <> '' and (
    (p_owner = auth.uid() and (coalesce(p_loja,'principal') = 'principal' or exists (
      select 1 from public.lojas l where l.owner_id = p_owner and l.id = p_loja
        and l.excluida_em is null)))
    or exists (
      select 1 from public.empresa_membros m
      where m.owner_id = p_owner and m.membro_id = auth.uid() and m.status = 'ativo'
        and (m.loja_id = 'todas' or m.loja_id = coalesce(p_loja,'principal'))
        and (coalesce(p_loja,'principal') = 'principal' or exists (
          select 1 from public.lojas l where l.owner_id = p_owner and l.id = p_loja
            and l.arquivada_em is null and l.excluida_em is null)))
  ) $$;
create or replace function public.loja_ativa(p_owner uuid, p_loja text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(p_loja,'principal') = 'principal' or exists (
    select 1 from public.lojas l
    where l.owner_id = p_owner and l.id = p_loja
      and l.arquivada_em is null and l.excluida_em is null) $$;
revoke all on function public.pode_acessar_loja(uuid, text), public.loja_ativa(uuid, text) from public;
grant execute on function public.pode_acessar_loja(uuid, text), public.loja_ativa(uuid, text) to authenticated;

-- Link antigo de loja excluida: o cliente ve aviso claro (o app usa
-- loja_excluida/loja_nome), sem itens e sem registrar pedido.
create or replace function public.get_link_curto(p_code text)
returns jsonb language sql security definer stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'tipo', lc.tipo, 'payload', lc.payload, 'loja_id', lc.loja_id,
    'loja_excluida', coalesce(l.excluida_em is not null, false),
    'loja_nome', case when l.excluida_em is not null then l.nome end)
  from public.links_curtos lc
  left join public.lojas l on l.owner_id = lc.owner_id and l.id = lc.loja_id
  where lc.code = p_code;
$$;
revoke all on function public.get_link_curto(text) from public;
grant execute on function public.get_link_curto(text) to anon, authenticated;

-- Pedido de link de loja excluida NAO registra, mesmo se o cliente
-- tentar por fora da pagina (POST direto). A trava de preco
-- (validar_pedido) continua intacta no mesmo insert.
create or replace function public.loja_do_pedido()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_loja text; v_excluida timestamptz;
begin
  if coalesce(btrim(new.link_codigo), '') <> '' then
    select lc.loja_id, l.excluida_em into v_loja, v_excluida
      from public.links_curtos lc
      left join public.lojas l on l.owner_id = lc.owner_id and l.id = lc.loja_id
     where lc.code = new.link_codigo and lc.owner_id = new.owner_id;
    if v_loja is not null then
      if v_excluida is not null then
        raise exception 'loja excluida: este link nao recebe mais pedidos';
      end if;
      new.loja_id := v_loja; return new;
    end if;
    -- link inexistente: validar_pedido recusa com a mensagem dele.
    new.loja_id := 'principal'; return new;
  end if;
  if coalesce(new.loja_id, 'principal') = 'principal' then
    new.loja_id := 'principal'; return new;
  end if;
  if not exists (select 1 from public.lojas
                  where owner_id = new.owner_id and id = new.loja_id
                    and excluida_em is null) then
    raise exception 'loja do pedido nao encontrada';
  end if;
  return new;
end $$;
drop trigger if exists trg_loja_pedido on public.pedidos;
create trigger trg_loja_pedido before insert on public.pedidos
  for each row execute function public.loja_do_pedido();

commit;
select 'lojas-excluir-ok' as resultado,
  (select count(*) from public.lojas where excluida_em is not null) as lojas_excluidas;
