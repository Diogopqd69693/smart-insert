-- Smart Insert Rodada 76: preco simples (decisao do Diogo, 21/12/2026).
-- R$ 59/mes (dono) + R$ 29/mes por funcionario adicional + R$ 29/mes
-- por loja extra. Sem planos Equipe R$ 99/Empresa R$ 149 como oferta.
-- Idempotente. NAO apaga dado e NAO cobra ninguem a mais:
--   * assinante antigo 'equipe'/'empresa' mantem plano_assinatura e
--     valor_centavos contratados; as funcoes so somam +R$ 29 por
--     pessoa/loja alem das incluidas, com confirmacao do dono;
--   * migrar para a formula so acontece com aceite novo versionado
--     (assinatura-smart-insert-formula-v4) em criar-assinatura;
--   * Diogo/isentos intactos.
-- Rodar ANTES de publicar as funcoes equipe/criar-assinatura/lojas/
-- webhook e o index.html da Rodada 76 (elas gravam
-- funcionarios_adicionais e plano_assinatura='formula').
begin;

alter table public.assinaturas
  add column if not exists funcionarios_adicionais int not null default 0;
alter table public.aceites_assinatura
  add column if not exists funcionarios_adicionais int not null default 0;

-- Backfill: funcionarios adicionais = pessoas distintas ativas alem
-- do dono (teto 4 = 5 pessoas no total). Nao mexe em valor contratado.
update public.assinaturas a
set funcionarios_adicionais = least(4, coalesce((
      select count(distinct m.membro_id)
      from public.empresa_membros m
      where m.owner_id = a.owner_id and m.status = 'ativo' and m.papel = 'membro'
    ), 0)),
    limite_vendedores = 1 + least(4, coalesce((
      select count(distinct m.membro_id)
      from public.empresa_membros m
      where m.owner_id = a.owner_id and m.status = 'ativo' and m.papel = 'membro'
    ), 0))
where a.plano_assinatura in ('individual', 'formula');

-- Assinante antigo: so registra a contagem, sem tocar em valor/limite
-- contratados (limite antigo continua valendo ate aceite novo ou
-- pessoa alem das incluidas, que as funcoes tratam com confirmacao).
update public.assinaturas a
set funcionarios_adicionais = least(4, coalesce((
      select count(distinct m.membro_id)
      from public.empresa_membros m
      where m.owner_id = a.owner_id and m.status = 'ativo' and m.papel = 'membro'
    ), 0))
where a.plano_assinatura in ('equipe', 'empresa');

-- Travas novas: plano 'formula' permitido; limite 1..5; valor na
-- formula ou no contratado antigo (base antiga + multiplos de 2900).
-- A trava antiga de valor exato sai porque, na degustacao,
-- valor_centavos ainda e o contratado/pendente e a equipe completa
-- ja pode usar; quem deriva e confere o total e o servidor.
do $$ declare c record; begin
  for c in select conname from pg_constraint
    where conrelid = 'public.assinaturas'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) ilike '%valor_centavos%'
           or pg_get_constraintdef(oid) ilike '%plano_assinatura%'
           or pg_get_constraintdef(oid) ilike '%limite_vendedores%')
  loop execute 'alter table public.assinaturas drop constraint ' || quote_ident(c.conname); end loop;
  for c in select conname from pg_constraint
    where conrelid = 'public.aceites_assinatura'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) ilike '%valor_centavos%'
           or pg_get_constraintdef(oid) ilike '%plano_assinatura%'
           or pg_get_constraintdef(oid) ilike '%limite_vendedores%')
  loop execute 'alter table public.aceites_assinatura drop constraint ' || quote_ident(c.conname); end loop;
end $$;

do $$ begin
  alter table public.assinaturas add constraint assinaturas_plano_formula_chk
    check (plano_assinatura in ('individual', 'equipe', 'empresa', 'formula'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_limite_formula_chk
    check (limite_vendedores between 1 and 5);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_funcionarios_chk
    check (funcionarios_adicionais between 0 and 4);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.assinaturas add constraint assinaturas_valor_formula_chk
    check (valor_centavos >= 5900
       and valor_centavos <= 5900 + 2900 * 4 + 2900 * 20
       and ((valor_centavos - 5900) % 2900 = 0
            or (valor_centavos - 9900) % 2900 = 0
            or (valor_centavos - 14900) % 2900 = 0));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.aceites_assinatura add constraint aceites_plano_formula_chk
    check (plano_assinatura in ('individual', 'equipe', 'empresa', 'formula'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.aceites_assinatura add constraint aceites_limite_formula_chk
    check (limite_vendedores between 1 and 5);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.aceites_assinatura add constraint aceites_funcionarios_chk
    check (funcionarios_adicionais between 0 and 4);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.aceites_assinatura add constraint aceites_valor_formula_chk
    check (valor_centavos >= 5900
       and valor_centavos <= 5900 + 2900 * 4 + 2900 * 20
       and ((valor_centavos - 5900) % 2900 = 0
            or (valor_centavos - 9900) % 2900 = 0
            or (valor_centavos - 14900) % 2900 = 0));
exception when duplicate_object then null; end $$;

commit;

select 'formula-preco-ok' as resultado,
  (select count(*) from public.assinaturas where plano_assinatura in ('equipe', 'empresa')) as assinantes_planos_antigos,
  (select count(*) from public.assinaturas where plano_assinatura = 'formula') as assinantes_formula,
  (select coalesce(sum(funcionarios_adicionais), 0) from public.assinaturas) as funcionarios_adicionais_total;
