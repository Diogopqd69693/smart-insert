-- Smart Insert — Rodada 40: serviço (marcar x quantidade), agendamento,
-- sinal e observação definidos pelo vendedor.
-- Uma coluna JSONB na linha de configurações de cada vendedor:
--   servico = {agendamento, sinalPct, observacao, itemModes}
-- Sem rodar esta migração, o aplicativo continua funcionando: as opções
-- de serviço ficam salvas só no aparelho e o resto da sincronização segue
-- normal (o aplicativo tenta sem a coluna nova automaticamente).
-- Rodar no SQL Editor do Supabase (projeto Smart Insert), com o tradutor
-- do navegador DESLIGADO.

alter table public.configuracoes
  add column if not exists servico jsonb;
