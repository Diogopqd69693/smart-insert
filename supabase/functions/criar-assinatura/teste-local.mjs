// Teste local da função criar-assinatura com Mercado Pago e Supabase
// simulados (sem rede, sem credencial real, só ids/e-mails fictícios).
// Rodar: node teste-local.mjs   (nesta pasta)
// O index.ts é JS válido de propósito: node --check e o Deno do
// Supabase leem o mesmo arquivo, sem etapa de build.
import { createHash } from "node:crypto";
import { handler, hojeSP, addDias, primeiraCobranca, ACEITE_DOCUMENTO, ACEITE_TEXTO }
  from "./index.ts";

process.env.SUPABASE_URL = "https://ficticio.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-ficticia-de-teste";
process.env.MP_ACCESS_TOKEN = "token-ficticio-de-teste";

const VENDEDOR = "11111111-2222-3333-4444-555555555555";
const PILOTO = "22222222-3333-4444-5555-666666666666";
const DONO = "0bff3b1a-5d08-436c-abed-ab961f274993";
const HOJE = hojeSP();
const HASH = createHash("sha256")
  .update(ACEITE_DOCUMENTO + "\n" + ACEITE_TEXTO).digest("hex");

let falhas = 0;
function check(nome, cond, extra = "") {
  console.log(cond ? "PASS" : "FAIL", nome, extra);
  if (!cond) falhas++;
}

/* ---- estado simulado ---- */
let assinaturas, perfis, aceites, flagLigada, mpPosts, mpExistente, mpFalha, ordem;
function estadoBase(uid, extra = {}) {
  return {
    owner_id: uid, plano: "degustacao",
    inicio_degustacao: addDias(HOJE, -2), // degustação: faltam 5 dias
    assinatura_ativa_ate: null, carencia_ate: null,
    mp_preapproval_id: null, mp_payer_id: null, mp_status: null,
    mp_ultimo_pagamento_id: null, cancelada_em: null, ...extra,
  };
}
function resetar() {
  assinaturas = new Map([
    [VENDEDOR, estadoBase(VENDEDOR)],
    [PILOTO, estadoBase(PILOTO, { plano: "piloto", inicio_degustacao: null })],
  ]);
  perfis = new Map([
    [VENDEDOR, { id: VENDEDOR, plano: "degustacao" }],
    [PILOTO, { id: PILOTO, plano: "piloto" }],
    [DONO, { id: DONO, plano: "dono" }],
  ]);
  aceites = [];
  flagLigada = true;
  mpPosts = [];
  mpExistente = null;
  mpFalha = false;
  ordem = [];
}
resetar();

const USUARIOS = {
  "tok-vendedor": { id: VENDEDOR, email: "vendedor@ficticio.com" },
  "tok-piloto": { id: PILOTO, email: "piloto@ficticio.com" },
  "tok-dono": { id: DONO, email: "dono@ficticio.com" },
};

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const metodo = init.method || "GET";
  if (u.hostname === "api.mercadopago.com") {
    if (mpFalha) return new Response("{}", { status: 500 });
    if (metodo === "POST" && u.pathname === "/preapproval") {
      ordem.push("mp-criar");
      const corpo = JSON.parse(init.body);
      mpPosts.push(corpo);
      return Response.json({
        id: "pre-ficticia-nova", status: "pending",
        external_reference: corpo.external_reference,
        payer_id: 999001,
        init_point: "https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id=pre-ficticia-nova",
        auto_recurring: { ...corpo.auto_recurring },
      }, { status: 201 });
    }
    if (metodo === "GET" && u.pathname.startsWith("/preapproval/")) {
      if (!mpExistente) return new Response("{}", { status: 404 });
      return Response.json(mpExistente);
    }
    return new Response("{}", { status: 404 });
  }
  // Supabase simulado (Auth + PostgREST, só o que a função usa)
  if (u.pathname === "/auth/v1/user") {
    const tok = String((init.headers || {}).Authorization || "").replace(/^Bearer\s+/i, "");
    const user = USUARIOS[tok];
    if (!user) return new Response("{}", { status: 401 });
    return Response.json(user);
  }
  const tabela = u.pathname.replace("/rest/v1/", "");
  const filtro = (nome) => (u.searchParams.get(nome) || "").replace(/^eq\./, "");
  if (tabela === "config_sistema" && metodo === "GET") {
    return Response.json([{ valor: flagLigada }]);
  }
  if (tabela === "assinaturas" && metodo === "GET") {
    const a = assinaturas.get(filtro("owner_id"));
    return Response.json(a ? [a] : []);
  }
  if (tabela === "assinaturas" && metodo === "POST") {
    ordem.push("gravar-assinatura");
    const corpo = JSON.parse(init.body);
    assinaturas.set(corpo.owner_id, { ...assinaturas.get(corpo.owner_id), ...corpo });
    return new Response(null, { status: 201 });
  }
  if (tabela === "profiles" && metodo === "GET") {
    const p = perfis.get(filtro("id"));
    return Response.json(p ? [p] : []);
  }
  if (tabela === "aceites_assinatura" && metodo === "POST") {
    ordem.push("gravar-aceite");
    aceites.push(JSON.parse(init.body));
    return new Response(null, { status: 201 });
  }
  return new Response("{}", { status: 404 });
};

function chamar({ token = "tok-vendedor", corpo = null, metodo = "POST" } = {}) {
  const body = corpo === null ? {
    aceite_expresso: true, documento: ACEITE_DOCUMENTO,
    documento_hash: HASH, valor_centavos: 5900,
  } : corpo;
  return handler(new Request("https://ficticio.supabase.co/functions/v1/criar-assinatura", {
    method: metodo,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: metodo === "POST" ? JSON.stringify(body) : undefined,
  }));
}

/* T1 sem login recusa, nada criado */
resetar();
let r = await chamar({ token: null });
check("T1 sem login recusa 401", r.status === 401 && mpPosts.length === 0 && aceites.length === 0);
r = await chamar({ token: "tok-invalido" });
check("T1 token inválido recusa 401", r.status === 401 && mpPosts.length === 0);

/* T2 corpo pedindo outro UUID recusa */
resetar();
r = await chamar({ corpo: {
  aceite_expresso: true, documento: ACEITE_DOCUMENTO, documento_hash: HASH,
  external_reference: PILOTO } });
check("T2 outro UUID recusa 403", r.status === 403 && mpPosts.length === 0);

/* T3 sem aceite (ausente, falso ou hash errado) recusa */
for (const corpo of [
  {},
  { aceite_expresso: false, documento: ACEITE_DOCUMENTO, documento_hash: HASH },
  { aceite_expresso: true, documento: ACEITE_DOCUMENTO, documento_hash: "0".repeat(64) },
]) {
  resetar();
  r = await chamar({ corpo });
  check("T3 sem aceite válido recusa 422", r.status === 422 && mpPosts.length === 0 && aceites.length === 0);
}

/* T4 isento (piloto) e Diogo (dono) não assinam */
resetar();
r = await chamar({ token: "tok-piloto" });
check("T4 piloto isento recusa 403", r.status === 403 && mpPosts.length === 0);
r = await chamar({ token: "tok-dono" });
check("T4 dono recusa 403", r.status === 403 && mpPosts.length === 0);

/* T5 flag desligada recusa sem criar (publicar não cobra ninguém) */
resetar(); flagLigada = false;
r = await chamar();
const corpoT5 = await r.json();
check("T5 flag desligada recusa 409", r.status === 409 && mpPosts.length === 0 && aceites.length === 0);
check("T5 aviso claro em português", /não está liberada/.test(corpoT5.mensagem) && /Nada foi cobrado/.test(corpoT5.mensagem), corpoT5.mensagem);

/* T6 sucesso na degustação: aceite antes do MP, start_date = fim dos
      7 dias, external_reference = UUID, grava e retorna checkout */
resetar();
r = await chamar();
const corpoT6 = await r.json();
const fim = addDias(HOJE, 5); // inicio HOJE-2, +7 = HOJE+5
check("T6 sucesso 200 com checkout individual", r.status === 200 && corpoT6.ok &&
  corpoT6.checkout_url.includes("preapproval_id=pre-ficticia-nova"), JSON.stringify(corpoT6));
check("T6 aceite gravado antes de criar no MP",
  ordem.indexOf("gravar-aceite") >= 0 && ordem.indexOf("gravar-aceite") < ordem.indexOf("mp-criar"), ordem.join(","));
check("T6 aceite com valor/documento/hash certos", aceites.length === 1 &&
  aceites[0].owner_id === VENDEDOR && aceites[0].valor_centavos === 5900 &&
  aceites[0].documento === ACEITE_DOCUMENTO && aceites[0].documento_hash === HASH);
check("T6 MP: pending, UUID, e-mail do login, R$ 59 BRL mensal",
  mpPosts.length === 1 && mpPosts[0].status === "pending" &&
  mpPosts[0].external_reference === VENDEDOR &&
  mpPosts[0].payer_email === "vendedor@ficticio.com" &&
  mpPosts[0].auto_recurring.transaction_amount === 59 &&
  mpPosts[0].auto_recurring.currency_id === "BRL" &&
  mpPosts[0].auto_recurring.frequency === 1 &&
  mpPosts[0].auto_recurring.frequency_type === "months" &&
  !("preapproval_plan_id" in mpPosts[0]) && !("card_token_id" in mpPosts[0]));
check("T6 primeira cobrança só no fim da degustação (start_date)",
  mpPosts[0].auto_recurring.start_date === fim + "T00:00:00.000-03:00" &&
  corpoT6.primeira_cobranca === fim, mpPosts[0].auto_recurring.start_date);
check("T6 gravou vínculo sem marcar assinante",
  assinaturas.get(VENDEDOR).mp_preapproval_id === "pre-ficticia-nova" &&
  assinaturas.get(VENDEDOR).mp_status === "pending" &&
  assinaturas.get(VENDEDOR).plano === "degustacao" &&
  !assinaturas.get(VENDEDOR).assinatura_ativa_ate);

/* T7 duplicada pending: devolve o mesmo checkout, não cria outra */
mpExistente = {
  id: "pre-ficticia-nova", status: "pending", external_reference: VENDEDOR,
  init_point: "https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id=pre-ficticia-nova",
  auto_recurring: { transaction_amount: 59, currency_id: "BRL" },
};
r = await chamar();
const corpoT7 = await r.json();
check("T7 duplicada pending não cria outra", r.status === 200 &&
  corpoT7.ja_existia === true && mpPosts.length === 1 &&
  corpoT7.checkout_url.includes("pre-ficticia-nova"));

/* T8 já autorizada: não cria, não manda checkout novo */
resetar();
assinaturas.set(VENDEDOR, estadoBase(VENDEDOR,
  { mp_preapproval_id: "pre-ficticia-1", mp_status: "authorized" }));
mpExistente = {
  id: "pre-ficticia-1", status: "authorized", external_reference: VENDEDOR,
  auto_recurring: { transaction_amount: 59, currency_id: "BRL" },
};
r = await chamar();
const corpoT8 = await r.json();
check("T8 autorizada não duplica", r.status === 200 && corpoT8.ja_existia === true &&
  corpoT8.checkout_url === null && mpPosts.length === 0);

/* T9 degustação já vencida: sem start_date (cobrança ao autorizar,
      nunca antes do dia 7) */
resetar();
assinaturas.set(VENDEDOR, estadoBase(VENDEDOR, { inicio_degustacao: addDias(HOJE, -10) }));
r = await chamar();
const corpoT9 = await r.json();
check("T9 vencida cria sem start_date", r.status === 200 &&
  !("start_date" in mpPosts[0].auto_recurring) && corpoT9.primeira_cobranca === null);
check("T9 primeiraCobranca regra", primeiraCobranca(addDias(HOJE, -6), HOJE) === addDias(HOJE, 1) &&
  primeiraCobranca(addDias(HOJE, -7), HOJE) === null &&
  primeiraCobranca(null, HOJE) === null);

/* T10 erro do Mercado Pago vira aviso claro, sem vazar detalhe */
resetar(); mpFalha = true;
r = await chamar();
const corpoT10 = await r.json();
check("T10 erro MP 502 aviso claro", r.status === 502 &&
  /Não foi possível abrir o pagamento/.test(corpoT10.mensagem) &&
  /Nada foi cobrado/.test(corpoT10.mensagem) &&
  !/500|token|APP_USR/.test(JSON.stringify(corpoT10)), JSON.stringify(corpoT10));
check("T10 erro MP não grava vínculo", !assinaturas.get(VENDEDOR).mp_preapproval_id);

/* T11 CORS preflight e método errado */
resetar();
r = await handler(new Request("https://ficticio.supabase.co/functions/v1/criar-assinatura",
  { method: "OPTIONS" }));
check("T11 OPTIONS 204 com CORS", r.status === 204 &&
  r.headers.get("access-control-allow-origin") === "*");
r = await chamar({ metodo: "GET" });
check("T11 GET recusa 405", r.status === 405 && mpPosts.length === 0);

console.log(falhas === 0 ? "\nTODOS PASS" : `\n${falhas} FAIL`);
process.exit(falhas === 0 ? 0 : 1);
