-- BLOCO 2 — MIGRAÇÃO (idempotente)
-- =====================================================================
alter table public.pedidos add column if not exists link_codigo text;

create or replace function public.validar_pedido()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  it jsonb; soma numeric := 0; recentes int;
  link record; elem jsonb; cand jsonb; candidatos jsonb := '[]'::jsonb;
  base numeric; unitario numeric; total_item numeric; qtd int;
  com_preco boolean := false; item_com_preco boolean;
  desconto numeric := 0; idx int; pos_item int;
  cents numeric; caixa_cents numeric; unidades numeric;
  base_ok boolean; unit_ok boolean; aceito boolean; membro boolean;
  val_data date; hoje_sp date := (now() at time zone 'America/Sao_Paulo')::date;
  vencida_estrita boolean := false; sem_preco_ok boolean := false;
  chave text; valor jsonb;
begin
  if not public.vendedor_ativo(new.owner_id) then
    raise exception 'vendedor inexistente ou bloqueado';
  end if;
  if jsonb_typeof(new.itens) <> 'array'
     or jsonb_array_length(new.itens) < 1
     or jsonb_array_length(new.itens) > 200 then
    raise exception 'itens invalidos';
  end if;
  -- Forma de cada item + total do item = quantidade x unitário.
  for it in select * from jsonb_array_elements(new.itens) loop
    if jsonb_typeof(it) <> 'object'
       or coalesce(it->>'nome','') = ''
       or length(it->>'nome') > 300
       or coalesce(it->>'quantidade','') !~ '^[0-9]{1,4}$'
       or (it->'preco_base') is not null and jsonb_typeof(it->'preco_base') not in ('number','null')
       or (it->'preco_unitario') is not null and jsonb_typeof(it->'preco_unitario') not in ('number','null')
       or (it->'total') is not null and jsonb_typeof(it->'total') not in ('number','null')
       or coalesce(it->>'opcao','') not in ('','unidade','caixa') then
      raise exception 'item invalido';
    end if;
    qtd := (it->>'quantidade')::int;
    base := (it->>'preco_base')::numeric;
    unitario := (it->>'preco_unitario')::numeric;
    total_item := (it->>'total')::numeric;
    if qtd < 1
       or coalesce(base,0) < 0 or coalesce(unitario,0) < 0
       or coalesce(total_item,0) < 0 then
      raise exception 'item invalido';
    end if;
    if (unitario is null) <> (total_item is null)
       or (unitario is not null
           and abs(total_item - qtd * unitario) > 0.01) then
      raise exception 'total do item nao bate com quantidade x preco';
    end if;
    if base is not null or unitario is not null or total_item is not null then
      com_preco := true;
    end if;
    soma := soma + coalesce(total_item, 0);
  end loop;
  if coalesce(new.total,0) < 0
     or abs(coalesce(new.total,0) - soma) > 0.01 then
    raise exception 'total nao bate com os itens';
  end if;
  if coalesce(new.total,0) > 0 then
    com_preco := true;
  end if;

  -- Sem fotografia no banco, preço não pode ser conferido: recusa.
  -- Sem preço (catálogo antigo, vencida, a confirmar) continua.
  if coalesce(btrim(new.link_codigo),'') = '' then
    if com_preco then
      raise exception 'pedido com preco sem link de origem';
    end if;
  else
    select * into link from public.links_curtos
     where code = new.link_codigo and owner_id = new.owner_id;
    if not found then
      raise exception 'link de origem nao encontrado';
    end if;

    if link.tipo = 'catalogo'
       or (link.tipo = 'promocao'
           and coalesce(link.payload->>'g','') = '1') then
      -- Catálogo não fotografa preço: preço aqui é inventado.
      if com_preco then
        raise exception 'preco fora do link de origem';
      end if;
    elsif link.tipo in ('cotacao','promocao') then
      -- Validade fotografada (janela de +-1 dia p/ fuso/virada).
      val_data := null;
      if coalesce(link.payload->>'val','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        begin
          val_data := (link.payload->>'val')::date;
        exception when others then
          val_data := null;
        end;
      end if;
      if val_data is not null then
        vencida_estrita := val_data < hoje_sp - 1;
        sem_preco_ok := val_data <= hoje_sp + 1;
      end if;

      if link.tipo = 'cotacao' then
        -- Fotografia: itens [id, centavos, unidades...] ou {id,p,u};
        -- caixa em pc por índice do item no payload.
        idx := 0;
        for elem in select * from jsonb_array_elements(
                      coalesce(link.payload->'itens','[]'::jsonb)) loop
          if jsonb_typeof(elem) = 'array' then
            candidatos := candidatos || jsonb_build_object(
              'id', elem->>0,
              'cents', case when jsonb_typeof(elem->1) = 'number'
                            then (elem->>1)::numeric end,
              'caixa', case when coalesce(link.payload->'pc'->>idx::text,'')
                                   ~ '^[0-9]+$'
                            then (link.payload->'pc'->>idx::text)::numeric end,
              'u', case when jsonb_typeof(elem->2) = 'number'
                        then (elem->>2)::numeric end,
              'pos', idx);
          elsif jsonb_typeof(elem) = 'object' and elem ? 'id' then
            candidatos := candidatos || jsonb_build_object(
              'id', elem->>'id',
              'cents', case when jsonb_typeof(elem->'p') = 'number'
                            then (elem->>'p')::numeric end,
              'caixa', case when coalesce(link.payload->'pc'->>idx::text,'')
                                   ~ '^[0-9]+$'
                            then (link.payload->'pc'->>idx::text)::numeric end,
              'u', case when jsonb_typeof(elem->'u') = 'number'
                        then (elem->>'u')::numeric end,
              'pos', idx);
          else
            -- Posição ocupada na fotografia, sem item conferível:
            -- mantém o alinhamento do indice dos demais.
            candidatos := candidatos || jsonb_build_object('pos', idx);
          end if;
          idx := idx + 1;
        end loop;
        -- Mapa pr (payloads antigos): sobrescreve o centavo do id.
        if jsonb_typeof(link.payload->'pr') = 'object' then
          for chave, valor in select * from jsonb_each(link.payload->'pr') loop
            if jsonb_typeof(valor) = 'number' then
              if exists (select 1 from jsonb_array_elements(candidatos) c
                          where c->>'id' = chave) then
                select coalesce(jsonb_agg(
                         case when c->>'id' = chave
                              then c || jsonb_build_object(
                                     'cents', (valor#>>'{}')::numeric)
                              else c end), '[]'::jsonb)
                  into candidatos
                  from jsonb_array_elements(candidatos) c;
              else
                candidatos := candidatos || jsonb_build_object(
                  'id', chave, 'cents', (valor#>>'{}')::numeric);
              end if;
            end if;
          end loop;
        end if;
        -- Desconto fotografado: só pix/dinheiro E método fotografado.
        if new.pagamento in ('pix','dinheiro')
           and coalesce(link.payload->'pg'->>'d','')
                 ~ '^[0-9]+(\.[0-9]+)?$'
           and new.pagamento = any (string_to_array(
                 coalesce(link.payload->'pg'->>'m',''), ',')) then
          desconto := least(100, greatest(0,
                        (link.payload->'pg'->>'d')::numeric));
        end if;
      else
        -- Promoção: ids compactos com pr/pc/un por id + c[] custom.
        for elem in select * from jsonb_array_elements(
                      coalesce(link.payload->'ids','[]'::jsonb)) loop
          candidatos := candidatos || jsonb_build_object(
            'id', elem#>>'{}',
            'cents', case when coalesce(link.payload->'pr'->>(elem#>>'{}'),'')
                                 ~ '^[0-9]+$'
                          then (link.payload->'pr'->>(elem#>>'{}'))::numeric end,
            'caixa', case when coalesce(link.payload->'pc'->>(elem#>>'{}'),'')
                                 ~ '^[0-9]+$'
                          then (link.payload->'pc'->>(elem#>>'{}'))::numeric end,
            'u', case when coalesce(link.payload->'un'->>(elem#>>'{}'),'')
                             ~ '^[0-9]+$'
                      then (link.payload->'un'->>(elem#>>'{}'))::numeric end);
        end loop;
        for elem in select * from jsonb_array_elements(
                      coalesce(link.payload->'c','[]'::jsonb)) loop
          if jsonb_typeof(elem) = 'object' and elem ? 'id' then
            candidatos := candidatos || jsonb_build_object(
              'id', elem->>'id',
              'cents', case when jsonb_typeof(elem->'p') = 'number'
                            then (elem->>'p')::numeric end,
              'caixa', case when jsonb_typeof(elem->'pc') = 'number'
                            then (elem->>'pc')::numeric end,
              'u', case when jsonb_typeof(elem->'u') = 'number'
                        then (elem->>'u')::numeric end);
          end if;
        end loop;
        desconto := 0; -- promoção não tem desconto no app
      end if;

      -- Conferência item a item contra a fotografia.
      for it in select * from jsonb_array_elements(new.itens) loop
        base := (it->>'preco_base')::numeric;
        unitario := (it->>'preco_unitario')::numeric;
        total_item := (it->>'total')::numeric;
        item_com_preco := base is not null or unitario is not null
                          or total_item is not null;
        if vencida_estrita and item_com_preco then
          raise exception 'preco vencido fora do link de origem';
        end if;
        pos_item := case when coalesce(it->>'indice','') ~ '^[0-9]{1,3}$'
                         then (it->>'indice')::int end;
        aceito := false; membro := false;
        for cand in select * from jsonb_array_elements(candidatos) loop
          if (cand->>'id') is not null
             and ((cand->>'id') = coalesce(it->>'id','')
                  or (link.tipo = 'cotacao' and pos_item is not null
                      and (cand->>'pos') is not null
                      and (cand->>'pos')::int = pos_item)) then
            membro := true;
            cents := (cand->>'cents')::numeric;
            caixa_cents := (cand->>'caixa')::numeric;
            unidades := (cand->>'u')::numeric;
            if caixa_cents is null and cents is not null
               and coalesce(unidades,0) > 0 then
              caixa_cents := cents * unidades;
            end if;
            base_ok := (cents is null and base is null)
              or (cents is not null and base is not null
                  and abs(base * 100 - cents) <= 0.5);
            if coalesce(it->>'opcao','') = 'caixa' then
              unit_ok := (caixa_cents is null and unitario is null)
                or (caixa_cents is not null and unitario is not null
                    and abs(unitario * 100
                            - round(caixa_cents * (1 - desconto / 100))) <= 1);
            else
              unit_ok := (cents is null and unitario is null)
                or (cents is not null and unitario is not null
                    and abs(unitario * 100
                            - round(cents * (1 - desconto / 100))) <= 1);
            end if;
            if base_ok and unit_ok then
              aceito := true;
              exit;
            end if;
          end if;
        end loop;
        -- Janela da validade: sem preço (a confirmar) de item que
        -- pertence à fotografia é aceito; preço presente, nunca
        -- sem conferir (acima).
        if not aceito and not item_com_preco and sem_preco_ok
           and membro then
          aceito := true;
        end if;
        if not aceito then
          raise exception 'item ou preco fora do link de origem';
        end if;
      end loop;
    else
      raise exception 'link de origem invalido';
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
  new.cliente_whatsapp := left(coalesce(new.cliente_whatsapp,''), 30);
  new.pagamento_detalhe := left(new.pagamento_detalhe, 200);
  return new;
end $$;

drop trigger if exists trg_validar_pedido on public.pedidos;
create trigger trg_validar_pedido before insert on public.pedidos
  for each row execute function public.validar_pedido();

select 'trava-preco-2026-12-20-ok' as resultado;

-- =====================================================================
-- BLOCO 3 — CONFERÊNCIA DEPOIS (só leitura)
-- =====================================================================
select
  coalesce((select pg_get_functiondef(p.oid)
                     like '%pedido com preco sem link de origem%'
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'validar_pedido'
             limit 1), false) as trava_nova_ativa,
  exists (select 1 from pg_trigger
           where tgname = 'trg_validar_pedido' and not tgisinternal)
    as trigger_validar_pedido;

-- =====================================================================
