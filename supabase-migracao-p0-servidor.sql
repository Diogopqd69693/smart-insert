-- Smart Insert — P0 de servidor (2026-12-12): pedido validado no banco
-- e bloqueio de vendedor valendo no RLS. Idempotente.
create or replace function public.vendedor_ativo(p_uid uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles
                 where id = p_uid and status = 'ativo');
$$;
revoke all on function public.vendedor_ativo(uuid) from public;
grant execute on function public.vendedor_ativo(uuid) to authenticated, anon;

-- Bloqueio efetivo: políticas restritivas (AND) nas tabelas de dados.
do $$
declare t text;
begin
  foreach t in array array['clientes','cotacoes','configuracoes','produtos_custom','ultimos_precos','links_curtos','pedidos']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_somente_ativo', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      'using (public.vendedor_ativo(auth.uid())) '
      'with check (public.vendedor_ativo(auth.uid()))',
      t || '_somente_ativo', t);
  end loop;
end $$;

-- Validação do pedido no servidor: o navegador não é autoridade.
create or replace function public.validar_pedido()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  it jsonb; soma numeric := 0; recentes int;
begin
  if not public.vendedor_ativo(new.owner_id) then
    raise exception 'vendedor inexistente ou bloqueado';
  end if;
  if jsonb_typeof(new.itens) <> 'array'
     or jsonb_array_length(new.itens) < 1
     or jsonb_array_length(new.itens) > 200 then
    raise exception 'itens invalidos';
  end if;
  for it in select * from jsonb_array_elements(new.itens) loop
    if jsonb_typeof(it) <> 'object'
       or coalesce(it->>'nome','') = ''
       or length(it->>'nome') > 300
       or (it->>'quantidade') !~ '^[0-9]{1,4}$'
       or (it->'preco_unitario') is not null and jsonb_typeof(it->'preco_unitario') not in ('number','null')
       or (it->'total') is not null and jsonb_typeof(it->'total') not in ('number','null') then
      raise exception 'item invalido';
    end if;
    soma := soma + coalesce((it->>'total')::numeric, 0);
  end loop;
  if abs(coalesce(new.total,0) - soma) > 0.01 then
    raise exception 'total nao bate com os itens';
  end if;
  select count(*) into recentes from public.pedidos
   where owner_id = new.owner_id and criado_em > now() - interval '1 minute';
  if recentes >= 30 then
    raise exception 'limite de pedidos por minuto';
  end if;
  new.status := 'novo';
  new.criado_em := now();
  new.cliente := left(coalesce(new.cliente,''), 200);
  return new;
end $$;
drop trigger if exists trg_validar_pedido on public.pedidos;
create trigger trg_validar_pedido before insert on public.pedidos
  for each row execute function public.validar_pedido();
select 'p0-servidor-ok' as resultado,
  (select count(*) from pg_policies where policyname like '%_somente_ativo') as politicas_bloqueio;
