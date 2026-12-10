-- Smart Insert — mensagens do catálogo e da promoção (Rodada 36)
-- Para rodar no Supabase: SQL Editor → New query → colar este código → Run.
--
-- O que faz: acrescenta as colunas `mensagem_catalogo` e
-- `mensagem_promocao` (texto) na tabela `configuracoes`, onde ficam as
-- mensagens que vão junto com o link do catálogo e com o link da promoção,
-- editadas pelo vendedor em Personalizar. Sem estas colunas, as mensagens
-- funcionam no aparelho (com o texto padrão) e a sincronização tenta o
-- upsert sem os campos novos, sem travar nada.
--
-- Sem rodar este código, o aplicativo continua funcionando como hoje: as
-- mensagens editadas ficam só neste aparelho.

alter table public.configuracoes
  add column if not exists mensagem_catalogo text not null default '',
  add column if not exists mensagem_promocao text not null default '';
