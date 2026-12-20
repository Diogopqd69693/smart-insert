// Teste local da função webhook-mercado-pago com Mercado Pago e
// Supabase simulados (sem rede, sem credencial, só ids fictícios).
// Rodar: node teste-local.mjs   (nesta pasta)
// O index.ts é JS válido de propósito: node --check e o Deno do
// Supabase leem o mesmo arquivo, sem etapa de build.
import { createHmac } from "node:crypto";
import { handler, podeGerarLink, montarManifesto, addDias, addMeses, hojeSP }
  from "./index.ts";

process.env.SUPABASE_URL = "https://ficticio.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-ficticia-de-teste";
process.env.MP_ACCESS_TOKEN = "token-ficticio-de-teste";
process.env.MP_WEBHOOK_SECRET = "segredo-ficticio-de-teste";

const SEGREDO = process.env.MP_WEBHOOK_SECRET;
const VENDEDOR = "11111111-2222-3333-4444-555555555555";
const PILOTO = "22222222-3333-4444-5555-666666666666";
const DONO = "0bff3b1a-5d08-436c-abed-ab961f274993";
const HOJE = hojeSP();

let falhas = 0;
function check(nome, cond, extra = "") {
  console.log(cond ? "PASS" : "FAIL", nome, extra);
  if (!cond) falhas++;
}

/* ---- estado simulado ---- */
let assinaturas, perfis, eventos, recursosMP, mpFalha, falharGravarUmaVez;
function resetar() {
  assinaturas = new Map([
    [VENDEDOR, {
      owner_id: VENDEDOR, plano: "degustacao",
      inicio_degustacao: addDias(HOJE, -10), // degustação vencida
      assinatura_ativa_ate: null, carencia_ate: null,
      mp_preapproval_id: "pre-ficticia-1", mp_payer_id: null,
      mp_status: "authorized", mp_ultimo_pagamento_id: null, cancelada_em: null,
    }],
    [PILOTO, {
      owner_id: PILOTO, plano: "piloto", inicio_degustacao: null,
      assinatura_ativa_ate: null, carencia_ate: null,
      mp_preapproval_id: null, mp_payer_id: null, mp_status: null,
      mp_ultimo_pagamento_id: null, cancelada_em: null,
    }],
  ]);
  perfis = new Map([
    [VENDEDOR, { id: VENDEDOR, plano: "degustacao" }],
    [PILOTO, { id: PILOTO, plano: "piloto" }],
    [DONO, { id: DONO, plano: "dono" }],
  ]);
  eventos = new Map();
  recursosMP = new Map();
  mpFalha = false;
  falharGravarUmaVez = false;
}
resetar();

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const metodo = init.method || "GET";
  if (u.hostname === "api.mercadopago.com") {
    if (mpFalha) return new Response("{}", { status: 500 });
    const recurso = recursosMP.get(u.pathname);
    if (!recurso) return new Response("{}", { status: 404 });
    return Response.json(recurso);
  }
  // Supabase PostgREST simulado (só o que a função usa)
  const tabela = u.pathname.replace("/rest/v1/", "");
  const filtro = (nome) => (u.searchParams.get(nome) || "").replace(/^eq\./, "");
  if (tabela === "assinaturas" && metodo === "GET") {
    let linhas = [...assinaturas.values()];
    if (u.searchParams.has("owner_id")) linhas = linhas.filter((a) => a.owner_id === filtro("owner_id"));
    if (u.searchParams.has("mp_preapproval_id")) linhas = linhas.filter((a) => a.mp_preapproval_id === filtro("mp_preapproval_id"));
    return Response.json(linhas);
  }
  if (tabela === "assinaturas" && metodo === "POST") {
    if (falharGravarUmaVez) {
      falharGravarUmaVez = false;
      return new Response("{}", { status: 500 });
    }
    const corpo = JSON.parse(init.body);
    assinaturas.set(corpo.owner_id, { ...assinaturas.get(corpo.owner_id), ...corpo });
    return new Response(null, { status: 201 });
  }
  if (tabela === "profiles" && metodo === "GET") {
    const p = perfis.get(filtro("id"));
    return Response.json(p ? [p] : []);
  }
  if (tabela === "webhook_eventos" && metodo === "POST") {
    const corpo = JSON.parse(init.body);
    if (eventos.has(corpo.evento_chave)) return Response.json([]); // duplicado
    eventos.set(corpo.evento_chave, corpo);
    return Response.json([corpo], { status: 201 });
  }
  if (tabela === "webhook_eventos" && metodo === "GET") {
    const ev = eventos.get(filtro("evento_chave"));
    return Response.json(ev ? [{ resultado: ev.resultado }] : []);
  }
  if (tabela === "webhook_eventos" && metodo === "PATCH") {
    const chave = filtro("evento_chave");
    if (eventos.has(chave)) Object.assign(eventos.get(chave), JSON.parse(init.body));
    return new Response(null, { status: 204 });
  }
  return new Response("{}", { status: 404 });
};

function notificar(topico, dataId, { assinar = true } = {}) {
  const ts = String(Date.now());
  const requestId = "req-ficticio-" + Math.random().toString(36).slice(2);
  const manifesto = montarManifesto(dataId, requestId, ts);
  const v1 = assinar
    ? createHmac("sha256", SEGREDO).update(manifesto).digest("hex")
    : "0".repeat(64);
  return new Request(
    `https://ficticio.supabase.co/functions/v1/webhook-mercado-pago?data.id=${dataId}&type=${topico}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-signature": `ts=${ts},v1=${v1}`,
        "x-request-id": requestId,
      },
      body: JSON.stringify({ type: topico, action: "updated", data: { id: dataId } }),
    },
  );
}
const estado = () => assinaturas.get(VENDEDOR);

/* T1 assinatura inválida: 401, nada gravado */
resetar();
recursosMP.set("/v1/payments/9001", {
  id: 9001, status: "approved", transaction_amount: 59,
  external_reference: VENDEDOR, date_approved: HOJE + "T10:00:00.000-03:00",
});
let r = await handler(notificar("payment", "9001", { assinar: false }));
check("T1 assinatura inválida recusada", r.status === 401 && eventos.size === 0 &&
  estado().plano === "degustacao");

/* T2 pagamento aprovado destrava (degustação vencida -> assinante +1 mês) */
r = await handler(notificar("payment", "9001"));
let corpo = await r.json();
check("T2 pagamento aprovado destrava", r.status === 200 &&
  corpo.resultado === "destrava-pagamento-aprovado" &&
  estado().plano === "assinante" &&
  estado().assinatura_ativa_ate === addMeses(HOJE, 1) &&
  estado().carencia_ate === null, JSON.stringify(estado()));

/* T3 mesmo evento de novo: duplicado, período não estende */
const fimAntes = estado().assinatura_ativa_ate;
r = await handler(notificar("payment", "9001"));
corpo = await r.json();
check("T3 reenvio idempotente", corpo.resultado === "duplicado" &&
  estado().assinatura_ativa_ate === fimAntes);

/* T4 valor divergente não destrava */
resetar();
recursosMP.set("/v1/payments/9002", {
  id: 9002, status: "approved", transaction_amount: 1,
  external_reference: VENDEDOR, date_approved: HOJE + "T10:00:00.000-03:00",
});
r = await handler(notificar("payment", "9002"));
corpo = await r.json();
check("T4 valor divergente não destrava", corpo.resultado === "valor-divergente" &&
  estado().plano === "degustacao" && !estado().assinatura_ativa_ate);

/* T5 piloto isento nunca é alterado (nem pagando) */
resetar();
recursosMP.set("/v1/payments/9003", {
  id: 9003, status: "approved", transaction_amount: 59,
  external_reference: PILOTO, date_approved: HOJE + "T10:00:00.000-03:00",
});
r = await handler(notificar("payment", "9003"));
corpo = await r.json();
check("T5 piloto preservado", corpo.resultado === "isento-preservado" &&
  assinaturas.get(PILOTO).plano === "piloto");

/* T6 dono nunca é alterado */
recursosMP.set("/v1/payments/9004", {
  id: 9004, status: "approved", transaction_amount: 59,
  external_reference: DONO, date_approved: HOJE + "T10:00:00.000-03:00",
});
r = await handler(notificar("payment", "9004"));
corpo = await r.json();
check("T6 dono preservado", corpo.resultado === "dono-preservado" && !assinaturas.has(DONO));

/* T7 cobrança recusada após degustação: carência com teto (fim+5) */
resetar();
const fimDegustacao = addDias(estado().inicio_degustacao, 6);
recursosMP.set("/authorized_payments/7001", {
  id: 7001, status: "recycling", transaction_amount: 59,
  preapproval_id: "pre-ficticia-1", debit_date: addDias(HOJE, -3) + "T00:00:00.000-03:00",
  payment: { id: 8001, status: "rejected" },
});
recursosMP.set("/preapproval/pre-ficticia-1", {
  id: "pre-ficticia-1", status: "authorized", external_reference: VENDEDOR,
  payer_id: 12345, auto_recurring: { transaction_amount: 59 },
});
r = await handler(notificar("subscription_authorized_payment", "7001"));
corpo = await r.json();
check("T7 recusa gera carência com teto", corpo.resultado === "carencia-aplicada" &&
  estado().carencia_ate === addDias(addDias(HOJE, -3), 5),
  `carencia=${estado().carencia_ate} fimDegustacao=${fimDegustacao}`);

/* T8 preapproval authorized sozinho NÃO destrava degustação vencida */
resetar();
recursosMP.set("/preapproval/pre-ficticia-1", {
  id: "pre-ficticia-1", status: "authorized", external_reference: VENDEDOR,
  payer_id: 12345, auto_recurring: { transaction_amount: 59 },
  last_modified: HOJE + "T09:00:00.000-03:00",
});
r = await handler(notificar("subscription_preapproval", "pre-ficticia-1"));
corpo = await r.json();
check("T8 autorizar sem pagar não destrava",
  corpo.resultado === "assinatura-autorizada-sem-pagamento" &&
  estado().plano === "degustacao" && !estado().assinatura_ativa_ate &&
  podeGerarLink(estado(), HOJE, true) === false);

/* T9 cancelamento preserva período já pago */
resetar();
Object.assign(estado(), {
  plano: "assinante", assinatura_ativa_ate: addDias(HOJE, 20),
  mp_ultimo_pagamento_id: "9001",
});
recursosMP.set("/preapproval/pre-ficticia-1", {
  id: "pre-ficticia-1", status: "cancelled", external_reference: VENDEDOR,
  payer_id: 12345, auto_recurring: { transaction_amount: 59 },
  last_modified: HOJE + "T11:00:00.000-03:00",
});
r = await handler(notificar("subscription_preapproval", "pre-ficticia-1"));
corpo = await r.json();
check("T9 cancelar não encurta período pago",
  corpo.resultado === "cancelada-acesso-ate-fim-do-periodo" &&
  estado().assinatura_ativa_ate === addDias(HOJE, 20) &&
  estado().mp_status === "cancelled" && !!estado().cancelada_em &&
  podeGerarLink(estado(), HOJE, true) === true &&
  podeGerarLink(estado(), addDias(HOJE, 21), true) === false);

/* T10 estorno do último pagamento suspende */
recursosMP.set("/v1/payments/9001", {
  id: 9001, status: "refunded", transaction_amount: 59,
  external_reference: VENDEDOR, date_last_updated: HOJE + "T12:00:00.000-03:00",
});
r = await handler(notificar("payment", "9001"));
corpo = await r.json();
check("T10 estorno suspende", corpo.resultado === "suspenso-estorno" &&
  podeGerarLink(estado(), HOJE, true) === false);

/* T11 tópico desconhecido e recurso sem vendedor: 200 registrado */
resetar();
r = await handler(notificar("subscription_preapproval_plan", "plano-ficticio"));
corpo = await r.json();
check("T11a tópico ignorado com 200", r.status === 200 && corpo.resultado === "topico-ignorado");
recursosMP.set("/v1/payments/9005", {
  id: 9005, status: "approved", transaction_amount: 59,
  external_reference: "smart-insert-mensal-59",
});
r = await handler(notificar("payment", "9005"));
corpo = await r.json();
check("T11b sem vendedor não destrava ninguém",
  corpo.resultado === "sem-vendedor" && estado().plano === "degustacao");

/* T12 API do MP fora do ar: 502 para reenviar, nada gravado */
resetar();
mpFalha = true;
r = await handler(notificar("payment", "9001"));
check("T12 falha transitória devolve 502", r.status === 502 && eventos.size === 0);
mpFalha = false;

/* T13 regra pode_gerar_link (espelho do SQL) */
const base = { plano: "degustacao", inicio_degustacao: HOJE, assinatura_ativa_ate: null, carencia_ate: null };
check("T13a flag desligada ninguém trava", podeGerarLink({ ...base, inicio_degustacao: addDias(HOJE, -30) }, HOJE, false) === true);
check("T13b dia 7 da degustação ainda gera", podeGerarLink(base, addDias(HOJE, 6), true) === true);
check("T13c dia 8 sem pagar trava", podeGerarLink(base, addDias(HOJE, 7), true) === false);
check("T13d piloto/dono/sem estado nunca travam",
  podeGerarLink({ plano: "piloto" }, HOJE, true) === true &&
  podeGerarLink({ plano: "dono" }, HOJE, true) === true &&
  podeGerarLink(null, HOJE, true) === true);
check("T13e carência gera, fim da carência trava",
  podeGerarLink({ ...base, inicio_degustacao: addDias(HOJE, -10), carencia_ate: HOJE }, HOJE, true) === true &&
  podeGerarLink({ ...base, inicio_degustacao: addDias(HOJE, -10), carencia_ate: addDias(HOJE, -1) }, HOJE, true) === false);
check("T13f assinante vencido sem degustação trava no servidor",
  podeGerarLink({ plano: "assinante", inicio_degustacao: null, assinatura_ativa_ate: addDias(HOJE, -1), carencia_ate: null }, HOJE, true) === false);

/* T14 falha ao gravar estado depois de registrar evento: reenvio
   reprocessa (evento preso em "processando" nao vira duplicado) */
resetar();
recursosMP.set("/v1/payments/9001", {
  id: 9001, status: "approved", transaction_amount: 59,
  external_reference: VENDEDOR, date_approved: HOJE + "T10:00:00.000-03:00",
});
falharGravarUmaVez = true;
r = await handler(notificar("payment", "9001"));
check("T14a falha ao gravar devolve 502 sem destravar",
  r.status === 502 && estado().plano === "degustacao");
r = await handler(notificar("payment", "9001"));
corpo = await r.json();
check("T14b reenvio reprocessa e destrava",
  r.status === 200 && corpo.resultado === "destrava-pagamento-aprovado" &&
  estado().plano === "assinante");
r = await handler(notificar("payment", "9001"));
corpo = await r.json();
check("T14c terceiro envio e duplicado concluido",
  corpo.resultado === "duplicado");

/* T15 cobranca aprovada durante a degustacao nao come os dias gratis:
   mes pago conta do fim da degustacao (inicio+7) */
resetar();
Object.assign(estado(), { inicio_degustacao: addDias(HOJE, -2) });
recursosMP.set("/v1/payments/9001", {
  id: 9001, status: "approved", transaction_amount: 59,
  external_reference: VENDEDOR, date_approved: HOJE + "T10:00:00.000-03:00",
});
r = await handler(notificar("payment", "9001"));
check("T15 periodo conta do fim da degustacao",
  estado().assinatura_ativa_ate === addMeses(addDias(HOJE, 5), 1),
  estado().assinatura_ativa_ate);

console.log(falhas ? `\nFALHAS: ${falhas}` : "\nFALHAS: nenhuma");
process.exitCode = falhas ? 1 : 0;
