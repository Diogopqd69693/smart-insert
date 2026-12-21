// Supabase Edge Function `criar-assinatura` — cria a assinatura
// individual do vendedor no Mercado Pago (20/12/2026, Frente D;
// desenho em comercial/frente-mercado-pago-plano.md, rota recomendada,
// e comercial/assinatura-e-degustacao.md).
//
// Por que no servidor: criar a assinatura exige o Access Token do
// Mercado Pago e gravar em `assinaturas`/`aceites_assinatura` exige
// service_role. Nenhum dos dois pode ir para o navegador. Segredos só
// por variável de ambiente:
//   MP_ACCESS_TOKEN     Access Token de produção da aplicação
//                       Smart Insert (começa com APP_USR-, é o longo).
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY são injetadas pelo
//   próprio Supabase. Opcionais: ASSINATURA_PRECO_CENTAVOS (padrão
//   5900; a tabela aceites_assinatura trava 5900, mudar preço exige
//   migração) e ASSINATURA_BACK_URL (padrão https://smartinsert.com.br).
// Nenhum segredo neste arquivo, no chat ou no aplicativo.
//
// Regras:
// - verify_jwt = true (config.toml): só vendedor logado chama. O UUID
//   vem do JWT validado pelo Auth, nunca do corpo — corpo pedindo
//   outro UUID é recusado. Só cria assinatura para o próprio vendedor.
// - Aceite expresso registrado ANTES de falar com o Mercado Pago:
//   o aplicativo manda aceite_expresso + documento + hash do texto
//   canônico abaixo (checkbox desmarcado na tela, valor e data da
//   primeira cobrança em destaque); a função confere o hash e grava
//   em `aceites_assinatura` com hora do servidor (deduplicado pelo
//   gatilho da migração). Sem aceite válido, nenhuma assinatura é
//   criada — nem no Mercado Pago, nem aqui.
// - Flag do servidor desligada (config_sistema.assinatura_ativa):
//   recusa sem criar nada. Publicar esta função com a flag desligada
//   não cobra ninguém; ligar a flag é decisão separada do Diogo.
// - Diogo ('dono') e vendedor isento ('piloto', quem já existia antes
//   da flag) não assinam: recusa clara, sem criar nada. Estado
//   ausente também recusa (a migração supabase-migracao-assinatura-mp
//   precisa ter rodado; sem ela, o aplicativo cai no WhatsApp).
// - Assinatura individual SEM plano associado, status `pending`:
//   POST /preapproval com external_reference = UUID do vendedor (é
//   assim que o webhook-mercado-pago liga pagamento -> vendedor),
//   payer_email do login, R$ 59,00/mês BRL, back_url. A resposta traz
//   o `init_point` individual (checkout), que volta para o aplicativo
//   abrir. Cartão é digitado no Mercado Pago, nunca no Smart Insert.
//   Com plano associado a API exigiria card_token_id no aplicativo e
//   criaria sempre `authorized` — por isso a rota sem plano (o plano
//   criado fica como molde oficial do preço; o webhook confere o
//   valor exato antes de destravar).
// - Sem cobrar antes da degustação: se os 7 dias ainda não acabaram,
//   `auto_recurring.start_date` = fim da degustação
//   (inicio_degustacao + 7 dias, 00:00 America/Sao_Paulo), então a
//   primeira cobrança só acontece nesse dia — autorizar o cartão
//   antes não cobra nada. Sem `free_trial` de propósito: trial na
//   assinatura daria dias grátis extras a quem assina depois de a
//   degustação já ter vencido. Se a degustação já acabou (ou é
//   renovação vencida), não vai start_date e a primeira cobrança
//   acontece ao autorizar no checkout — nunca antes do dia 7.
//   (Documentação oficial: POST /preapproval, start_date futura de
//   até 2 anos; com preapproval_plan_id o campo seria ignorado, mais
//   um motivo para a rota sem plano. Homologação precisa confirmar
//   o next_payment_date retornado com conta de teste.)
// - Idempotente: se já existe preapproval pending/authorized/paused
//   gravado, a função consulta o Mercado Pago e devolve o mesmo
//   checkout/status sem criar outra. Cancelada no MP: cria nova.
//   Clique duplo no aplicativo é travado no botão; chamadas
//   simultâneas em corrida ainda podem criar dois `pending` (só um
//   checkout é aberto pelo vendedor e o webhook liga pelo
//   external_reference) — conferir na homologação.
// - Grava em `assinaturas` (mp_preapproval_id, mp_status,
//   mp_payer_id; espelho para profiles é gatilho do banco) SEM
//   marcar assinante: quem destrava é o pagamento aprovado no
//   webhook. Se o Mercado Pago criou e a gravação falhar, devolve o
//   checkout mesmo assim (registro_pendente) para não perder a
//   assinatura criada; o webhook grava o vínculo ao autorizar/pagar.
// - Erro do Mercado Pago ou do banco: aviso simples em português,
//   sem detalhe interno, e o aplicativo oferece o WhatsApp.
//
// Deploy (painel do Supabase ou CLI, pelo dono da conta, só com
// autorização expressa): supabase functions deploy criar-assinatura
// (Verify JWT LIGADO, oposto do webhook). Teste: teste-local.mjs
// nesta pasta (mock do MP e do Supabase, dados fictícios, sem rede,
// sem token real). Homologação real só com conta de teste do MP.

const ADMIN_UUID = "0bff3b1a-5d08-436c-abed-ab961f274993";
const MP_API = "https://api.mercadopago.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Texto canônico do aceite expresso. O aplicativo mostra este sentido
   na tela (com a data da primeira cobrança em destaque) e manda o
   hash de DOCUMENTO + "\n" + TEXTO. Mudou o texto, mude a versão do
   documento aqui E no index.html, senão o aceite é recusado. */
export const ACEITE_DOCUMENTO = "assinatura-smart-insert-59-v1";
export const ACEITE_TEXTO =
  "Aceito assinar o Smart Insert por R$ 59,00 por mês, até cancelar. " +
  "A primeira cobrança nunca acontece antes do fim dos 7 dias de " +
  "degustação grátis; se a degustação já tiver acabado, a primeira " +
  "cobrança acontece ao autorizar o pagamento no Mercado Pago. " +
  "Depois, R$ 59,00 por mês no meio de pagamento autorizado. " +
  "Posso cancelar a assinatura e continuo com acesso até o fim do " +
  "período já pago; meus dados e os links já enviados não são " +
  "apagados pelo cancelamento.";

function env(name) {
  try {
    const d = globalThis.Deno;
    if (d && d.env && typeof d.env.get === "function") return d.env.get(name) || "";
  } catch { /* segue para process */ }
  try {
    return (globalThis.process && globalThis.process.env && globalThis.process.env[name]) || "";
  } catch {
    return "";
  }
}

/* CORS: o app chama de outra origem (smartinsert.com.br) com
   Authorization + apikey, o que dispara preflight OPTIONS. Mesmo
   padrão da excluir-conta: autenticação por Bearer, sem cookie,
   então "*" não expõe credencial nenhuma. */
const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, apikey, content-type",
  "access-control-max-age": "86400",
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}
function recusa(status, erro, mensagem) {
  return json(status, { ok: false, erro, mensagem });
}

/* ---------- datas (America/Sao_Paulo, formato AAAA-MM-DD) ---------- */
export function hojeSP(agora) {
  const d = agora instanceof Date ? agora : new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}
export function addDias(iso, dias) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
function dataValida(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(v + "T12:00:00Z");
  return isNaN(d) ? null : v;
}
/* Primeira cobrança: fim da degustação (inicio + 7) se ainda está no
   futuro; senão null = ao autorizar (degustação já acabou, cobrar
   então não é cobrar antes dos 7 dias). */
export function primeiraCobranca(inicioDegustacao, hoje) {
  const inicio = dataValida(inicioDegustacao);
  if (!inicio) return null;
  const fim = addDias(inicio, 7);
  return fim > hoje ? fim : null;
}

export async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* Checkout válido é do Mercado Pago; qualquer outra coisa vinda da
   resposta é descartada e usa-se o padrão documentado do checkout
   individual (subscriptions/checkout?preapproval_id=<id>). */
export function checkoutUrl(initPoint, preapprovalId) {
  if (typeof initPoint === "string") {
    try {
      const u = new URL(initPoint);
      if (u.protocol === "https:" &&
          /(^|\.)mercadopago\.com(\.br)?$/i.test(u.hostname)) {
        return initPoint;
      }
    } catch { /* usa o padrão abaixo */ }
  }
  return "https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id=" +
    encodeURIComponent(String(preapprovalId));
}

/* ---------- acesso ao Supabase (service_role) e ao Mercado Pago ---------- */
async function sb(base, key, path, init) {
  const opts = init || {};
  return fetch(base.replace(/\/+$/, "") + path, {
    ...opts,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "content-type": "application/json",
      ...(opts.headers || {}),
    },
  });
}
async function mp(token, path, init) {
  const opts = init || {};
  return fetch(MP_API + path, {
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(opts.headers || {}),
    },
    redirect: "manual",
  });
}
function valorConfere(recurso, precoCentavos) {
  const ar = recurso && recurso.auto_recurring;
  if (!ar) return true; /* sem o bloco, o webhook confere no pagamento */
  if (ar.currency_id && ar.currency_id !== "BRL") return false;
  if (typeof ar.transaction_amount === "number" &&
      Math.round(ar.transaction_amount * 100) !== precoCentavos) return false;
  return true;
}

export async function handler(reqIn) {
  if (reqIn.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (reqIn.method !== "POST") {
    return recusa(405, "metodo", "Pedido não aceito.");
  }
  const base = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const mpToken = env("MP_ACCESS_TOKEN");
  if (!base || !serviceKey || !mpToken) {
    return recusa(500, "servidor-sem-config",
      "A assinatura online ainda não está liberada. Fale com o suporte do Smart Insert pelo WhatsApp.");
  }
  const PLANOS={individual:{valor:5900,limite:1,rotulo:"Individual"},equipe:{valor:9900,limite:3,rotulo:"Equipe"},empresa:{valor:14900,limite:5,rotulo:"Empresa"}};
  const backUrl = env("ASSINATURA_BACK_URL") || "https://smartinsert.com.br";

  /* 1. Quem chama: JWT do vendedor validado pelo Auth. Sem login,
     nada é criado — e o UUID nunca vem do corpo. */
  const auth = reqIn.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(auth)) {
    return recusa(401, "sessao-invalida",
      "Entre na sua conta para assinar.");
  }
  const userResp = await fetch(base.replace(/\/+$/, "") + "/auth/v1/user", {
    headers: { apikey: serviceKey, Authorization: auth },
  }).catch(() => null);
  if (!userResp || !userResp.ok) {
    return recusa(401, "sessao-invalida",
      "Sua sessão expirou. Entre de novo para assinar.");
  }
  const user = await userResp.json().catch(() => null);
  const uid = user && typeof user.id === "string" ? user.id : "";
  const email = user && typeof user.email === "string" ? user.email.trim() : "";
  if (!UUID_RE.test(uid)) {
    return recusa(401, "sessao-invalida",
      "Sua sessão expirou. Entre de novo para assinar.");
  }
  if (uid.toLowerCase() === ADMIN_UUID) {
    return recusa(403, "isento",
      "Esta conta já tem acesso ao Smart Insert e não precisa assinar.");
  }

  const corpo = await reqIn.json().catch(() => ({}));
  const planoCodigo = String((corpo && corpo.plano_assinatura) || "individual");
  const planoSel = PLANOS[planoCodigo];
  if (!planoSel) return recusa(422, "plano-invalido", "Plano não encontrado. Escolha Individual, Equipe ou Empresa.");
  /* Rodada 74: lojas extras ativas contadas NO SERVIDOR (tabela
     lojas); o cliente nunca manda a quantidade nem o preco. Tabela
     ausente (migracao nao rodada) = zero extras, como sempre. */
  let lojasExtras = 0;
  try {
    const rLojas = await sb(base, serviceKey,
      `/rest/v1/lojas?owner_id=eq.${encodeURIComponent(uid)}&principal=eq.false&arquivada_em=is.null&excluida_em=is.null&select=id`);
    if (rLojas.ok) { const ll = await rLojas.json().catch(() => []); lojasExtras = Array.isArray(ll) ? ll.length : 0; }
    else if (rLojas.status !== 404 && rLojas.status !== 400) throw new Error("lojas HTTP " + rLojas.status);
  } catch (e) {
    console.error("criar-assinatura lojas:", e instanceof Error ? e.message : e);
    return recusa(502, "falha-transitoria", "Não foi possível conferir suas lojas agora. Nada foi cobrado; tente de novo em alguns minutos.");
  }
  const precoCentavos = planoSel.valor + 2900 * lojasExtras;
  const aceiteDoc = lojasExtras > 0 ? "assinatura-smart-insert-lojas-v3"
    : planoCodigo === "individual" ? ACEITE_DOCUMENTO : "assinatura-smart-insert-" + planoCodigo + "-v2";
  const aceiteTexto = lojasExtras > 0 ?
    "Aceito assinar o Smart Insert plano " + planoSel.rotulo + " (até " + planoSel.limite + " pessoa(s)) por R$ " + (planoSel.valor/100) + ",00 por mês, mais " + lojasExtras + " loja(s) extra(s) a R$ 29,00 por mês cada, total de R$ " + (precoCentavos/100) + ",00 por mês, até cancelar. A primeira cobrança nunca acontece antes do fim dos 7 dias de degustação grátis; se a degustação já tiver acabado, a primeira cobrança acontece ao autorizar o pagamento no Mercado Pago. Depois, o total por mês no meio de pagamento autorizado, com renovação automática. Criar ou restaurar loja extra soma R$ 29,00 por mês a partir da próxima cobrança; arquivar loja extra tira R$ 29,00 por mês a partir da próxima cobrança, sem apagar os dados dela. Posso cancelar a assinatura em um clique e continuo com acesso até o fim do período já pago; meus dados e os links já enviados não são apagados pelo cancelamento."
    : planoCodigo === "individual" ? ACEITE_TEXTO :
    "Aceito assinar o Smart Insert plano " + planoSel.rotulo + " (até " + planoSel.limite + " pessoas) por R$ " + (precoCentavos/100).toFixed(2).replace(".", ",") + " por mês, até cancelar. A primeira cobrança nunca acontece antes do fim dos 7 dias de degustação grátis; depois, todo mês no meio de pagamento autorizado. Troca de plano: subir libera as vagas na hora e o valor novo entra na próxima cobrança; descer vale a partir da próxima cobrança. Posso cancelar e continuo com acesso até o fim do período já pago; dados e links já enviados não são apagados.";
  const pedidoOutro = [corpo && corpo.owner_id, corpo && corpo.user_id,
    corpo && corpo.uid, corpo && corpo.external_reference]
    .some((v) => typeof v === "string" && v && v.toLowerCase() !== uid.toLowerCase());
  if (pedidoOutro) {
    return recusa(403, "outro-vendedor",
      "Você só pode assinar para a sua própria conta.");
  }

  /* 2. Aceite expresso: sem checkbox + documento + hash do texto
     canônico, recusa antes de qualquer criação. */
  const hashEsperado = await sha256Hex(aceiteDoc + "\n" + aceiteTexto);
  const aceiteOk = corpo && corpo.aceite_expresso === true &&
    corpo.documento === aceiteDoc &&
    typeof corpo.documento_hash === "string" &&
    corpo.documento_hash.toLowerCase() === hashEsperado &&
    (corpo.valor_centavos === undefined ||
      Math.round(Number(corpo.valor_centavos)) === precoCentavos);
  if (!aceiteOk) {
    return recusa(422, "sem-aceite",
      "Marque o aceite para continuar. Sem aceite, nenhuma assinatura é criada.");
  }
  if (!email) {
    return recusa(422, "sem-email",
      "Sua conta está sem e-mail para a assinatura. Fale com o suporte do Smart Insert pelo WhatsApp.");
  }

  try {
    /* 3. Estado no servidor: flag, perfil e assinatura atual. */
    const [respFlag, respEstado, respPerfil] = await Promise.all([
      sb(base, serviceKey,
        "/rest/v1/config_sistema?chave=eq.assinatura_ativa&select=valor"),
      sb(base, serviceKey,
        `/rest/v1/assinaturas?owner_id=eq.${encodeURIComponent(uid)}&select=*`),
      sb(base, serviceKey,
        `/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=id,plano`),
    ]);
    if (!respFlag.ok || !respEstado.ok || !respPerfil.ok) {
      throw new Error("banco HTTP " +
        [respFlag.status, respEstado.status, respPerfil.status].join("/"));
    }
    const flags = await respFlag.json().catch(() => []);
    const flagLigada = Array.isArray(flags) && flags[0] && flags[0].valor === true;
    if (!flagLigada) {
      return recusa(409, "assinatura-desligada",
        "A assinatura online ainda não está liberada. Nada foi cobrado; fale com o suporte do Smart Insert pelo WhatsApp.");
    }
    const estados = await respEstado.json().catch(() => []);
    const perfis = await respPerfil.json().catch(() => []);
    if (!Array.isArray(perfis) || !perfis[0]) {
      return recusa(409, "sem-perfil",
        "Não encontramos o cadastro da sua conta. Nada foi cobrado; fale com o suporte do Smart Insert pelo WhatsApp.");
    }
    const atual = (Array.isArray(estados) && estados[0]) || null;
    const plano = (atual && atual.plano) || perfis[0].plano || "";
    if (plano === "dono" || plano === "piloto") {
      return recusa(403, "isento",
        "Sua conta já tem acesso ao Smart Insert e não precisa assinar. Nada foi cobrado.");
    }
    if (!atual) {
      return recusa(409, "sem-estado",
        "A assinatura da sua conta ainda não está pronta no servidor. Nada foi cobrado; fale com o suporte do Smart Insert pelo WhatsApp.");
    }

    const respMembro = await sb(base, serviceKey, `/rest/v1/empresa_membros?membro_id=eq.${encodeURIComponent(uid)}&status=eq.ativo&papel=eq.membro&select=owner_id`);
    if (respMembro.ok) { const mm = await respMembro.json().catch(() => []); if (Array.isArray(mm) && mm[0]) return recusa(403, "membro-nao-dono", "Quem paga é o dono da equipe. Para assinar por conta própria, saia da equipe antes."); }
    const respEquipe = await sb(base, serviceKey, `/rest/v1/empresa_membros?owner_id=eq.${encodeURIComponent(uid)}&status=eq.ativo&papel=eq.membro&select=membro_id`);
    if (respEquipe.ok) { const ee = await respEquipe.json().catch(() => []); const totalPessoas = 1 + (Array.isArray(ee) ? new Set(ee.map((x) => x.membro_id)).size : 0);
      if (totalPessoas > planoSel.limite) return recusa(422, "equipe-maior-que-plano", "Sua equipe tem " + totalPessoas + " pessoas e o plano " + planoSel.rotulo + " permite até " + planoSel.limite + ". Escolha um plano maior ou remova pessoas antes."); }
    const hoje = hojeSP();
    const primeira = primeiraCobranca(atual.inicio_degustacao, hoje);

    /* 4. Registra o aceite (hora do servidor, deduplicado) ANTES de
       criar qualquer coisa no Mercado Pago. */
    const respAceite = await sb(base, serviceKey, "/rest/v1/aceites_assinatura", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        owner_id: uid,
        valor_centavos: precoCentavos,
        documento: aceiteDoc, plano_assinatura: planoCodigo, limite_vendedores: planoSel.limite, lojas_extras: lojasExtras,
        documento_hash: hashEsperado,
      }),
    });
    if (!respAceite.ok) throw new Error(`aceites_assinatura HTTP ${respAceite.status}`);

    const valorAnteriorAssinatura = Math.round(Number(atual.valor_centavos || 5900));
    atual.plano_assinatura = planoCodigo; atual.limite_vendedores = planoSel.limite; atual.valor_centavos = precoCentavos; atual.lojas_extras = lojasExtras; atual.plano_pendente = null; atual.plano_pendente_em = null;
    /* 5. Idempotência: assinatura já criada não duplica. A verdade
       do status vem do Mercado Pago, não só do banco. */
    if (atual.mp_preapproval_id &&
        ["pending", "authorized", "paused"].includes(String(atual.mp_status || ""))) {
      const r = await mp(mpToken,
        `/preapproval/${encodeURIComponent(atual.mp_preapproval_id)}`);
      if (r.ok) {
        const existente = await r.json().catch(() => null);
        if (existente && existente.id) {
          if (existente.external_reference &&
              ![uid.toLowerCase(), ("si1-" + uid + "-" + planoCodigo).toLowerCase(), ("si1-" + uid + "-individual").toLowerCase(), ("si1-" + uid + "-equipe").toLowerCase(), ("si1-" + uid + "-empresa").toLowerCase()].includes(String(existente.external_reference).toLowerCase())) {
            console.error("criar-assinatura: preapproval de outro vendedor");
            return recusa(502, "assinatura-inconsistente",
              "Encontramos uma assinatura diferente na sua conta. Nada foi cobrado agora; fale com o suporte do Smart Insert pelo WhatsApp.");
          }
          if (!valorConfere(existente, precoCentavos)) {
            const stTroca = String(existente.status || "");
            if (stTroca === "paused") return recusa(409, "assinatura-pausada", "Sua assinatura está pausada no Mercado Pago. Fale pelo WhatsApp para reativar antes de trocar de plano.");
            if (stTroca !== "pending" && stTroca !== "authorized") return recusa(502, "assinatura-inconsistente", "A assinatura encontrada está com valor diferente. Nada foi cobrado agora; fale pelo WhatsApp.");
            const rPut = await mp(mpToken, `/preapproval/${encodeURIComponent(existente.id)}`, { method: "PUT", body: JSON.stringify({ reason: "Smart Insert " + planoSel.rotulo, external_reference: "si1-" + uid + "-" + planoCodigo, auto_recurring: { transaction_amount: precoCentavos / 100, currency_id: "BRL" } }) });
            if (!rPut.ok) return recusa(502, "mercado-pago-indisponivel", "Não foi possível trocar de plano agora. Nada mudou; tente de novo.");
            const trocada = await rPut.json().catch(() => existente);
            const downgrade = precoCentavos < valorAnteriorAssinatura;
            const periodoPago = atual.assinatura_ativa_ate && hoje <= atual.assinatura_ativa_ate;
            const agendar = stTroca === "authorized" && downgrade && periodoPago;
            const novoEstado = { ...atual, plano_assinatura: agendar ? (atual.plano_assinatura || "individual") : planoCodigo,
              limite_vendedores: agendar ? (atual.limite_vendedores || 1) : planoSel.limite,
              valor_centavos: agendar ? valorAnteriorAssinatura : precoCentavos,
              lojas_extras: lojasExtras,
              plano_pendente: agendar ? planoCodigo : null, plano_pendente_em: agendar ? new Date().toISOString() : null,
              mp_preapproval_id: String(existente.id), mp_status: stTroca, cancelada_em: null };
            delete novoEstado.criado_em; delete novoEstado.atualizado_em;
            const rGrava = await sb(base, serviceKey, "/rest/v1/assinaturas?on_conflict=owner_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(novoEstado) });
            if (!rGrava.ok) return recusa(502, "falha-transitoria", "Troca feita no Mercado Pago, mas não gravamos aqui. Fale pelo WhatsApp antes de tentar de novo.");
            return json(200, { ok: true, ja_existia: true, status: stTroca, troca: agendar ? "downgrade-agendado" : "imediato",
              checkout_url: stTroca === "pending" ? checkoutUrl(trocada.init_point || existente.init_point, existente.id) : null,
              primeira_cobranca: primeira, valor_centavos: precoCentavos, plano_assinatura: planoCodigo, limite_vendedores: planoSel.limite,
              mensagem: agendar ? "Plano menor agendado: vale a partir da próxima cobrança. Até lá, sua equipe continua como está." : "Plano atualizado. Nada é cobrado agora; o valor novo entra na próxima cobrança." });
          }
          const status = String(existente.status || "");
          if (status === "pending") {
            return json(200, {
              ok: true, ja_existia: true, status,
              checkout_url: checkoutUrl(existente.init_point, existente.id),
              primeira_cobranca: primeira,
              valor_centavos: precoCentavos,
              mensagem: "Você já tinha uma assinatura aguardando o pagamento. Continue no Mercado Pago; nada é cobrado nesta tela.",
            });
          }
          if (status === "authorized") {
            await gravarEstado(base, serviceKey, atual, existente)
              .catch((e) => console.error("criar-assinatura gravar:", e.message));
            return json(200, {
              ok: true, ja_existia: true, status,
              checkout_url: null,
              primeira_cobranca: primeira,
              valor_centavos: precoCentavos,
              mensagem: "Sua assinatura já está autorizada no Mercado Pago. Não é preciso assinar de novo.",
            });
          }
          if (status === "paused") {
            return recusa(409, "assinatura-pausada",
              "Sua assinatura está pausada no Mercado Pago. Nada foi cobrado agora; fale com o suporte do Smart Insert pelo WhatsApp para reativar.");
          }
          /* cancelled ou desconhecido: segue e cria uma nova. */
        }
      } else if (r.status !== 404) {
        /* MP fora do ar: não criar outra às cegas. */
        console.error("criar-assinatura: consulta MP HTTP", r.status);
        return recusa(502, "mercado-pago-indisponivel",
          "Não foi possível abrir o pagamento agora. Nada foi cobrado. Tente de novo em alguns minutos ou fale com o suporte pelo WhatsApp.");
      }
    }

    /* 6. Cria a assinatura individual pending (checkout do MP). */
    const autoRecurring = {
      frequency: 1,
      frequency_type: "months",
      transaction_amount: precoCentavos / 100,
      currency_id: "BRL",
    };
    if (primeira) {
      /* Fim da degustação, meia-noite de São Paulo: autorizar o
         cartão hoje não cobra nada antes desse dia. */
      autoRecurring.start_date = primeira + "T00:00:00.000-03:00";
    }
    const respMp = await mp(mpToken, "/preapproval", {
      method: "POST",
      body: JSON.stringify({
        reason: "Smart Insert " + planoSel.rotulo,
        external_reference: "si1-" + uid + "-" + planoCodigo,
        payer_email: email,
        back_url: backUrl,
        status: "pending",
        auto_recurring: autoRecurring,
      }),
    });
    if (!respMp.ok) {
      console.error("criar-assinatura: MP HTTP", respMp.status);
      return recusa(502, "mercado-pago-indisponivel",
        "Não foi possível abrir o pagamento agora. Nada foi cobrado. Tente de novo em alguns minutos ou fale com o suporte pelo WhatsApp.");
    }
    const criada = await respMp.json().catch(() => null);
    if (!criada || !criada.id ||
        (criada.external_reference &&
          String(criada.external_reference).toLowerCase() !== ("si1-" + uid + "-" + planoCodigo).toLowerCase()) ||
        !valorConfere(criada, precoCentavos)) {
      console.error("criar-assinatura: resposta MP inesperada");
      return recusa(502, "mercado-pago-indisponivel",
        "Não foi possível abrir o pagamento agora. Nada foi cobrado. Tente de novo em alguns minutos ou fale com o suporte pelo WhatsApp.");
    }

    /* 7. Grava o vínculo (sem marcar assinante: quem destrava é o
       pagamento aprovado no webhook). Se gravar falhar, o checkout
       volta mesmo assim e o webhook liga pelo external_reference. */
    let registroPendente = false;
    try {
      await gravarEstado(base, serviceKey, atual, criada);
    } catch (e) {
      registroPendente = true;
      console.error("criar-assinatura: gravar assinaturas falhou:",
        e instanceof Error ? e.message : e);
    }
    return json(200, {
      ok: true, ja_existia: false,
      status: String(criada.status || "pending"),
      checkout_url: checkoutUrl(criada.init_point, criada.id),
      primeira_cobranca: primeira,
      valor_centavos: precoCentavos,
      registro_pendente: registroPendente,
      mensagem: primeira
        ? "Assinatura criada. Autorize no Mercado Pago; nada é cobrado antes do fim da degustação."
        : "Assinatura criada. Autorize no Mercado Pago para concluir.",
    });
  } catch (e) {
    console.error("criar-assinatura falhou:",
      e instanceof Error ? e.message : e);
    return recusa(502, "falha-transitoria",
      "Não foi possível abrir o pagamento agora. Nada foi cobrado. Tente de novo em alguns minutos ou fale com o suporte pelo WhatsApp.");
  }
}

/* Upsert preservando plano/datas atuais: só o vínculo com o MP muda.
   O espelho para profiles é gatilho do banco. */
async function gravarEstado(base, key, atual, preapproval) {
  const status = String(preapproval.status || "pending");
  const linha = {
    ...atual,
    owner_id: atual.owner_id,
    mp_preapproval_id: String(preapproval.id),
    mp_status: ["pending", "authorized", "paused", "cancelled"].includes(status)
      ? status : "pending",
    mp_payer_id: preapproval.payer_id ? String(preapproval.payer_id) : atual.mp_payer_id,
    cancelada_em: null,
  };
  delete linha.criado_em;
  delete linha.atualizado_em;
  const r = await sb(base, key, "/rest/v1/assinaturas?on_conflict=owner_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(linha),
  });
  if (!r.ok) throw new Error(`assinaturas gravar HTTP ${r.status}`);
}

if (typeof Deno !== "undefined" && import.meta.main) {
  Deno.serve(handler);
}
