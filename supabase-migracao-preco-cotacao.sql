-- Smart Insert — preço conferido contra a cotação original (2026-12-12)
-- O preço fotografado no link curto é a autoridade; preço volátil
-- entre cotações continua livre, dentro da cotação é intocável.
alter table public.pedidos add column if not exists link_codigo text;
create or replace function public.validar_pedido()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  it jsonb; soma numeric := 0; recentes int;
  link record; esperado jsonb := '{}'::jsonb; elem jsonb; cents numeric;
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
  -- Conferência contra a fotografia da cotação/promoção enviada.
  if new.link_codigo is not null then
    select * into link from public.links_curtos
     where code = new.link_codigo and owner_id = new.owner_id;
    if not found then
      raise exception 'link de origem nao encontrado';
    end if;
    if link.tipo = 'cotacao' then
      for elem in select * from jsonb_array_elements(coalesce(link.payload->'itens','[]'::jsonb)) loop
        if jsonb_typeof(elem) = 'array' then
          esperado := esperado || jsonb_build_object(elem->>0, elem->1);
        elsif jsonb_typeof(elem) = 'object' and elem ? 'id' then
          esperado := esperado || jsonb_build_object(elem->>'id', elem->'p');
        end if;
      end loop;
      if link.payload ? 'pr' then
        esperado := esperado || (link.payload->'pr');
      end if;
      for it in select * from jsonb_array_elements(new.itens) loop
        if not (esperado ? coalesce(it->>'id','')) then
          raise exception 'item fora da cotacao original';
        end if;
        cents := (esperado->>coalesce(it->>'id',''))::numeric;
        if cents is null and (it->'preco_base') is not null
           and jsonb_typeof(it->'preco_base') <> 'null' then
          raise exception 'preco fora da cotacao original';
        end if;
        if cents is not null and abs(coalesce((it->>'preco_base')::numeric,-1) * 100 - cents) > 0.5 then
          raise exception 'preco fora da cotacao original';
        end if;
      end loop;
    end if;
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
select 'preco-cotacao-ok' as resultado;
