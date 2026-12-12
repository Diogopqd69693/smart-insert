-- Proteção permanente da conta administrativa principal.
-- Impede exclusão, por API ou painel, dos registros do administrador.
create or replace function public.proteger_admin_delete()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(old.owner_id::text, '') = '0bff3b1a-5d08-436c-abed-ab961f274993' then
    raise exception 'Conta administrativa principal protegida contra exclusao';
  end if;
  return old;
end $$;
do $$
declare t text;
begin
  foreach t in array array['clientes','cotacoes','configuracoes','produtos_custom','ultimos_precos','links_curtos','pedidos'] loop
    execute format('drop trigger if exists proteger_admin_delete on public.%I', t);
    execute format('create trigger proteger_admin_delete before delete on public.%I for each row execute function public.proteger_admin_delete()', t);
  end loop;
end $$;
create or replace function public.proteger_admin_profile()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.id::text = '0bff3b1a-5d08-436c-abed-ab961f274993' then
    raise exception 'Conta administrativa principal protegida contra exclusao';
  end if;
  return old;
end $$;
drop trigger if exists proteger_admin_profile on public.profiles;
create trigger proteger_admin_profile before delete on public.profiles
  for each row execute function public.proteger_admin_profile();
select 'protecao-admin-ok' as resultado;
