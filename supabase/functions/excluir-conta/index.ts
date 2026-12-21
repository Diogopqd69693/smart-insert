// Supabase Edge Function `excluir-conta` — exclusão completa da própria
// conta do vendedor (roteiro 15/12/2026, item 1).
//
// Por que no servidor: apagar os arquivos do Storage e o usuário do Auth
// exige a chave service_role, que NUNCA pode ir para o navegador. Esta
// função roda no Supabase, onde SUPABASE_SERVICE_ROLE_KEY é injetada como
// variável de ambiente pelo próprio Supabase.
//
// Regras:
// - verify_jwt = true (config.toml): só quem está logado chama.
// - A função só exclui a conta de QUEM CHAMA (o id vem do JWT validado
//   pelo Auth, nunca do corpo da requisição).
// - A conta administrativa principal é recusada aqui também (defesa em
//   profundidade; interface e gatilhos do banco já bloqueiam).
// - Ordem: arquivos do Storage -> linhas das tabelas -> usuário do Auth.
//   Se algo falhar no meio, devolve erro com a etapa; chamar de novo é
//   seguro (idempotente: apagar o que já sumiu não é erro).
// - Os aceites de termos (aceites_termos) NÃO são apagados aqui: são a
//   prova do aceite e seguem a política de retenção (juridico/05). A
//   tabela guarda o id do usuário sem FK para não travar a exclusão.
// - Assinatura no Mercado Pago (Frente A, 20/12/2026): se houver
//   preapproval pending/authorized/paused em `assinaturas`, ela é
//   CANCELADA no Mercado Pago antes de apagar qualquer coisa — conta
//   excluída não pode continuar sendo cobrada. Se o cancelamento
//   falhar, a exclusão é abortada sem apagar nada (tentar de novo /
//   suporte), nunca apaga com cobrança viva. A linha de `assinaturas`
//   e os aceites ficam pela retenção de cobrança, marcados cancelada.
//   Sem MP_ACCESS_TOKEN configurado (antes da venda), segue como hoje.
//
// Deploy (painel do Supabase ou CLI, pelo dono da conta):
//   supabase functions deploy excluir-conta
// Teste: só com conta fictícia de homologação, nunca com conta real.

const ADMIN_UUID = "0bff3b1a-5d08-436c-abed-ab961f274993";
const MP_API = "https://api.mercadopago.com";
const BUCKETS = ["fotos", "logos", "pedido"];
const TABLES = [
  "pedidos",
  "links_curtos",
  "clientes",
  "cotacoes",
  "produtos_custom",
  "ultimos_precos",
  "configuracoes",
  /* Rodada 74: todas as lojas da conta e a equipe/convites delas. */
  "empresa_convites",
  "empresa_membros",
  "lojas",
];

function env(name: string): string {
  try {
    return (globalThis as unknown as {
      Deno?: { env: { get: (k: string) => string | undefined } };
    }).Deno?.env.get(name) ?? "";
  } catch {
    return "";
  }
}

/* CORS: o app chama esta função de outra origem (smartinsert.com.br) com
   Authorization + apikey, o que dispara preflight OPTIONS no navegador.
   Sem estes cabeçalhos o navegador bloqueia a chamada antes dela sair e
   a exclusão nunca acontece (defeito achado em 19/12/2026). A autenticação
   é por Bearer, sem cookie, então "*" não expõe credencial nenhuma. */
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, apikey, content-type",
  "access-control-max-age": "86400",
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

async function req(
  base: string,
  key: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(base.replace(/\/+$/, "") + path, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
}

/* Lista recursivamente os arquivos de <uid>/ num bucket e apaga em lotes.
   Sem arquivos (ou bucket inexistente) não é erro.
   Coleta primeiro (paginando com offset), apaga depois: listar uma vez
   só com limit 1000 deixava órfãos os arquivos além do milésimo,
   reportando sucesso (defeito achado em 19/12/2026). */
async function deleteStorageFolder(
  base: string,
  key: string,
  bucket: string,
  uid: string,
): Promise<number> {
  const files: string[] = [];
  const queue = [uid];
  const seenFolders = new Set<string>();
  while (queue.length) {
    const prefix = queue.shift() as string;
    if (seenFolders.has(prefix)) continue;
    seenFolders.add(prefix);
    for (let offset = 0; ; offset += 1000) {
      const r = await req(base, key, `/storage/v1/object/list/${bucket}`, {
        method: "POST",
        body: JSON.stringify({ prefix, limit: 1000, offset }),
      });
      if (r.status === 404) return 0; // bucket inexistente: nada a apagar
      if (!r.ok) throw new Error(`storage list ${bucket} HTTP ${r.status}`);
      const items = await r.json().catch(() => []);
      if (!Array.isArray(items) || items.length === 0) break;
      for (const it of items) {
        if (!it || typeof it.name !== "string") continue;
        const path = `${prefix}/${it.name}`;
        if (it.id) files.push(path);
        else queue.push(path); // pasta
      }
      if (items.length < 1000) break;
    }
  }
  let removed = 0;
  for (let i = 0; i < files.length; i += 1000) {
    const lote = files.slice(i, i + 1000);
    const d = await req(base, key, `/storage/v1/object/${bucket}`, {
      method: "DELETE",
      body: JSON.stringify({ prefixes: lote }),
    });
    if (!d.ok) throw new Error(`storage delete ${bucket} HTTP ${d.status}`);
    removed += lote.length;
  }
  return removed;
}

export async function handler(reqIn: Request): Promise<Response> {
  if (reqIn.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (reqIn.method !== "POST") return json(405, { erro: "metodo" });
  const base = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !serviceKey) return json(500, { erro: "servidor-sem-config" });

  /* Quem chama: o JWT do vendedor, validado pelo Auth. O corpo da
     requisição é ignorado de propósito — ninguém exclui outra conta. */
  const auth = reqIn.headers.get("authorization") || "";
  const userResp = await fetch(base.replace(/\/+$/, "") + "/auth/v1/user", {
    headers: { apikey: serviceKey, Authorization: auth },
  }).catch(() => null);
  if (!userResp || !userResp.ok) return json(401, { erro: "sessao-invalida" });
  const user = await userResp.json().catch(() => null);
  const uid = user && typeof user.id === "string" ? user.id : "";
  if (!uid) return json(401, { erro: "sessao-invalida" });
  if (uid === ADMIN_UUID) return json(403, { erro: "conta-administrativa-protegida" });

  try {
    /* Cancela a assinatura no Mercado Pago ANTES de apagar: se falhar,
       nada é apagado e o vendedor tenta de novo (cobrança viva com
       conta apagada seria o pior desfecho). */
    const mpToken = env("MP_ACCESS_TOKEN");
    if (mpToken) {
      const q = await req(
        base, serviceKey,
        `/rest/v1/assinaturas?owner_id=eq.${encodeURIComponent(uid)}&select=mp_preapproval_id,mp_status`,
      );
      if (q.ok) {
        const linhas = await q.json().catch(() => []);
        const estado = Array.isArray(linhas) ? linhas[0] : null;
        const preapprovalId = estado && estado.mp_preapproval_id
          ? String(estado.mp_preapproval_id) : "";
        const status = estado ? String(estado.mp_status || "") : "";
        if (preapprovalId && ["pending", "authorized", "paused"].includes(status)) {
          const cancela = await fetch(
            `${MP_API}/preapproval/${encodeURIComponent(preapprovalId)}`,
            {
              method: "PUT",
              headers: {
                Authorization: `Bearer ${mpToken}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ status: "cancelled" }),
              redirect: "manual",
            },
          ).catch(() => null);
          if (!cancela || (!cancela.ok && cancela.status !== 404)) {
            throw new Error(
              `mercado-pago cancelar HTTP ${cancela ? cancela.status : "rede"}`);
          }
          /* Marca cancelada no estado retido (prova de cobrança). */
          await req(
            base, serviceKey,
            `/rest/v1/assinaturas?owner_id=eq.${encodeURIComponent(uid)}`,
            {
              method: "PATCH",
              headers: { Prefer: "return=minimal" },
              body: JSON.stringify({
                mp_status: "cancelled",
                cancelada_em: new Date().toISOString(),
              }),
            },
          ).catch(() => null);
        }
      } else if (q.status !== 404) {
        throw new Error(`assinaturas HTTP ${q.status}`);
      }
    }

    let arquivos = 0;
    for (const bucket of BUCKETS) {
      arquivos += await deleteStorageFolder(base, serviceKey, bucket, uid);
    }
    for (const table of TABLES) {
      const r = await req(
        base,
        serviceKey,
        `/rest/v1/${table}?owner_id=eq.${encodeURIComponent(uid)}`,
        { method: "DELETE", headers: { Prefer: "return=minimal" } },
      );
      if (!r.ok && r.status !== 404) {
        throw new Error(`tabela ${table} HTTP ${r.status}`);
      }
    }
    const p = await req(
      base,
      serviceKey,
      `/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}`,
      { method: "DELETE", headers: { Prefer: "return=minimal" } },
    );
    if (!p.ok && p.status !== 404) throw new Error(`profiles HTTP ${p.status}`);

    /* Por último o usuário do Auth: sem ele, não há como entrar de novo. */
    const del = await req(
      base,
      serviceKey,
      `/auth/v1/admin/users/${encodeURIComponent(uid)}`,
      { method: "DELETE" },
    );
    if (!del.ok && del.status !== 404) {
      throw new Error(`auth HTTP ${del.status}`);
    }
    return json(200, { ok: true, arquivosRemovidos: arquivos });
  } catch (e) {
    /* Nada de detalhe interno para o cliente; a etapa vai no log da função. */
    console.error("excluir-conta falhou:", e instanceof Error ? e.message : e);
    return json(502, { erro: "exclusao-incompleta-tente-de-novo" });
  }
}

if (import.meta.main) {
  Deno.serve(handler);
}
