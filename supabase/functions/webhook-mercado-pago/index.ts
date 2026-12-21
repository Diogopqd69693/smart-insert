// Supabase Edge Function `webhook-mercado-pago` — notificações do
// Mercado Pago da assinatura do Smart Insert (20/12/2026, Frente 1
// servidor/webhook; desenho em comercial/integracao-asaas-desenho.md
// adaptado do Asaas para o Mercado Pago + frente-mercado-pago-plano.md).
//
// Por que no servidor: validar a assinatura do webhook, consultar o
// recurso na API do Mercado Pago com o Access Token e gravar o estado
// em `assinaturas` exige segredos que NUNCA podem ir para o navegador.
// Eles vivem só nas variáveis de ambiente desta função:
//   MP_ACCESS_TOKEN     Access Token de produção da aplicação
//                       Smart Insert (começa com APP_USR-, é o longo).
//   MP_WEBHOOK_SECRET   "Assinatura secreta" gerada ao salvar a
//                       configuração de Webhooks da aplicação.
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY são injetadas pelo
//   próprio Supabase. Opcionais: ASSINATURA_PRECO_CENTAVOS (padrão
//   5900) e ASSINATURA_CARENCIA_DIAS (padrão 5).
// Nenhum segredo neste arquivo, no chat ou no aplicativo.
//
// Regras:
// - verify_jwt = false (config.toml): quem chama é o Mercado Pago, sem
//   JWT do Supabase. A prova de origem é a assinatura x-signature:
//   HMAC-SHA256 (com MP_WEBHOOK_SECRET) da cadeia
//   "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" — parte ausente
//   sai da cadeia; data.id alfanumérico entra em minúsculas. Comparação
//   em tempo constante; divergiu = 401 e NADA é processado nem gravado.
// - O corpo da notificação é só um aviso (tópico + id). Antes de mudar
//   qualquer estado, o recurso é buscado na API do Mercado Pago e é o
//   estado de lá que vale (status, valor exato, external_reference =
//   UUID do vendedor). Notificação repetida ou fora de ordem não
//   destrava nem trava errado.
// - Idempotência em duas camadas: (1) `webhook_eventos` com chave
//   determinística do evento (tópico:recurso:status:versão) — reenvio
//   de evento concluído responde 200 sem mudar nada, e evento preso em
//   "processando" (falha anterior) é reprocessado; (2) o período pago é
//   calculado da data da cobrança (+1 mês, nunca encurta o já pago),
//   não da data do evento — processar duas vezes dá o mesmo resultado.
// - Destrava ao pagar: payment approved / cobrança da assinatura
//   aprovada, valor exato, vira plano 'assinante' até cobrança+1 mês
//   e limpa a carência. Autorizar a assinatura (preapproval authorized)
//   sozinho NÃO destrava: sem pagamento, a degustação segue o relógio.
// - Atraso/recusa: carência de 5 dias a partir do vencimento (fim do
//   período pago ou da degustação), com teto — tentativas repetidas do
//   Mercado Pago não esticam a carência para sempre. Depois da
//   carência, a trava do banco (pode_gerar_link) barra só link NOVO;
//   dados e links já enviados nunca são apagados nem bloqueados aqui.
// - Cancelar/pausar: não renova e NÃO encurta o período já pago —
//   acesso até assinatura_ativa_ate, depois trava link novo.
// - Estorno/chargeback do último pagamento: suspende (volta a travar).
// - Diogo e vendedor isento ('dono'/'piloto' — quem já existia antes
//   da flag) NUNCA são alterados por webhook: registra e responde 200.
//   Existente que pague por engano não vira travável depois.
// - Recurso desconhecido/sem vendedor/valor divergente: registra o
//   evento e responde 200 (não derruba a fila do Mercado Pago).
//   Falha transitória (API do MP ou banco fora): 502, para o Mercado
//   Pago reenviar — a idempotência torna o reenvio seguro.
//
// Deploy (painel do Supabase ou CLI, pelo dono da conta, só com
// autorização expressa): supabase functions deploy webhook-mercado-pago
// Teste: teste-local.mjs nesta pasta (mock do MP e do Supabase, dados
// fictícios, sem rede). Homologação real só com conta de teste do MP.

const ADMIN_UUID = "0bff3b1a-5d08-436c-abed-ab961f274993";
const MP_API = "https://api.mercadopago.com";
const TOPICOS = ["payment", "subscription_preapproval", "subscription_authorized_payment"];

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

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/* ---------- datas (America/Sao_Paulo, formato AAAA-MM-DD) ---------- */
export function hojeSP(agora) {
  const d = agora instanceof Date ? agora : new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}
function dataISO(valor) {
  if (typeof valor !== "string") return null;
  const m = valor.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!m) return null;
  const d = new Date(m[1] + "T12:00:00Z");
  return isNaN(d) ? null : m[1];
}
export function addDias(iso, dias) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
export function addMeses(iso, meses) {
  const d = new Date(iso + "T12:00:00Z");
  const dia = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + meses);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dia, ultimo));
  return d.toISOString().slice(0, 10);
}
function maiorData(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

/* Espelho em JS de public.pode_gerar_link (migração SQL) — usado nos
   testes locais para provar que os dois lados concordam. A trava de
   verdade é a do banco; esta função não decide nada no webhook. */
export function podeGerarLink(estado, hoje, flagLigada) {
  if (!flagLigada) return true;
  if (!estado) return true;
  if (estado.plano === "dono" || estado.plano === "piloto") return true;
  if (estado.assinatura_ativa_ate && hoje <= estado.assinatura_ativa_ate) return true;
  if (estado.carencia_ate && hoje <= estado.carencia_ate) return true;
  if (estado.plano === "assinante" && !estado.assinatura_ativa_ate) return true;
  if (!estado.inicio_degustacao) {
    return !(estado.plano === "assinante" && estado.assinatura_ativa_ate);
  }
  return hoje < addDias(estado.inicio_degustacao, 7);
}

/* ---------- assinatura do webhook (x-signature) ---------- */
export function montarManifesto(dataId, requestId, ts) {
  let manifesto = "";
  if (dataId) {
    const id = /^[A-Za-z0-9]+$/.test(dataId) ? dataId.toLowerCase() : dataId;
    manifesto += `id:${id};`;
  }
  if (requestId) manifesto += `request-id:${requestId};`;
  if (ts) manifesto += `ts:${ts};`;
  return manifesto;
}
function igualTempoConstante(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export async function assinaturaValida(cabecalho, requestId, dataId, segredo) {
  if (!cabecalho || !segredo) return false;
  const partes = {};
  for (const trecho of String(cabecalho).split(",")) {
    const i = trecho.indexOf("=");
    if (i > 0) partes[trecho.slice(0, i).trim()] = trecho.slice(i + 1).trim();
  }
  if (!partes.ts || !partes.v1) return false;
  const manifesto = montarManifesto(dataId, requestId, partes.ts);
  const chave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(segredo),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const assinatura = await crypto.subtle.sign(
    "HMAC", chave, new TextEncoder().encode(manifesto),
  );
  const esperado = [...new Uint8Array(assinatura)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return igualTempoConstante(esperado, partes.v1.toLowerCase());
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
async function mpBuscar(token, path) {
  const r = await fetch(MP_API + path, {
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    redirect: "manual",
  });
  if (r.status === 404) return { naoEncontrado: true };
  if (!r.ok) throw new Error(`mercado-pago HTTP ${r.status}`);
  return { recurso: await r.json() };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handler(reqIn) {
  if (reqIn.method !== "POST") return json(405, { erro: "metodo" });
  const base = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const mpToken = env("MP_ACCESS_TOKEN");
  const mpSegredo = env("MP_WEBHOOK_SECRET");
  if (!base || !serviceKey || !mpToken || !mpSegredo) {
    return json(500, { erro: "servidor-sem-config" });
  }
  const PLANOS_POR_VALOR = {5900:{codigo:"individual",limite:1},9900:{codigo:"equipe",limite:3},14900:{codigo:"empresa",limite:5}};
  const carenciaDias = Math.min(15, Math.max(0,
    Math.round(Number(env("ASSINATURA_CARENCIA_DIAS")) || 5)));

  const url = new URL(reqIn.url);
  const corpo = await reqIn.json().catch(() => ({}));
  const dataId = String(
    url.searchParams.get("data.id") || url.searchParams.get("data_id") ||
    (corpo && corpo.data && corpo.data.id) || "",
  );
  const topico = String(
    (corpo && corpo.type) || url.searchParams.get("type") ||
    url.searchParams.get("topic") || "",
  );

  /* 1. Origem: sem assinatura válida, nada é processado nem gravado. */
  const valida = await assinaturaValida(
    reqIn.headers.get("x-signature") || "",
    reqIn.headers.get("x-request-id") || "",
    dataId,
    mpSegredo,
  );
  if (!valida) return json(401, { erro: "assinatura-invalida" });
  if (!dataId) return json(200, { ok: true, resultado: "sem-recurso" });

  try {
    /* 2. Verdade vem da API do Mercado Pago, nunca só do corpo. */
    let recurso = null;
    let preapproval = null;
    if (topico === "payment") {
      const r = await mpBuscar(mpToken, `/v1/payments/${encodeURIComponent(dataId)}`);
      if (r.naoEncontrado) return json(200, { ok: true, resultado: "recurso-nao-encontrado" });
      recurso = r.recurso;
    } else if (topico === "subscription_preapproval") {
      const r = await mpBuscar(mpToken, `/preapproval/${encodeURIComponent(dataId)}`);
      if (r.naoEncontrado) return json(200, { ok: true, resultado: "recurso-nao-encontrado" });
      recurso = r.recurso;
      preapproval = recurso;
    } else if (topico === "subscription_authorized_payment") {
      const r = await mpBuscar(mpToken, `/authorized_payments/${encodeURIComponent(dataId)}`);
      if (r.naoEncontrado) return json(200, { ok: true, resultado: "recurso-nao-encontrado" });
      recurso = r.recurso;
      if (recurso && recurso.preapproval_id) {
        const p = await mpBuscar(
          mpToken, `/preapproval/${encodeURIComponent(recurso.preapproval_id)}`);
        if (p.recurso) preapproval = p.recurso;
      }
    } else {
      /* Tópico que não usamos (ex.: subscription_preapproval_plan):
         registra para auditoria e responde 200. */
      await registrarEvento(base, serviceKey, {
        chave: `${topico || "desconhecido"}:${dataId}`,
        tipo: topico || "desconhecido", recursoId: dataId,
        ownerId: null, resultado: "topico-ignorado", payload: corpo,
      });
      return json(200, { ok: true, resultado: "topico-ignorado" });
    }

    /* 3. Quem é o vendedor: external_reference = UUID (criar-assinatura
       grava assim). Sem UUID, tenta pelo mp_preapproval_id conhecido. */
    const refs = [recurso && recurso.external_reference, preapproval && preapproval.external_reference].filter((v) => typeof v === "string");
    let planoRef = null;
    let ownerId = refs.find((v) => UUID_RE.test(v)) || null;
    if (!ownerId) { for (const r of refs) { const m = r.match(/^si1-([0-9a-f-]{36})-(individual|equipe|empresa)$/i); if (m) { ownerId = m[1]; planoRef = m[2]; break; } } }
    else planoRef = "individual";
    const preapprovalId = (preapproval && preapproval.id) ||
      (recurso && recurso.preapproval_id) || null;
    if (!ownerId && preapprovalId) {
      const q = await sb(base, serviceKey,
        `/rest/v1/assinaturas?mp_preapproval_id=eq.${encodeURIComponent(preapprovalId)}&select=owner_id`);
      if (!q.ok) throw new Error(`assinaturas busca HTTP ${q.status}`);
      const linhas = await q.json().catch(() => []);
      if (Array.isArray(linhas) && linhas[0]) ownerId = linhas[0].owner_id;
    }

    const statusRecurso = String(
      (recurso && recurso.status) || (corpo && corpo.action) || "");
    const versaoRecurso = String(
      (recurso && (recurso.date_last_updated || recurso.last_modified ||
        recurso.date_created)) || "");
    const chaveEvento = `${topico}:${dataId}:${statusRecurso}:${versaoRecurso}`;

    if (!ownerId) {
      await registrarEvento(base, serviceKey, {
        chave: chaveEvento, tipo: topico, recursoId: dataId,
        ownerId: null, resultado: "sem-vendedor", payload: corpo,
      });
      return json(200, { ok: true, resultado: "sem-vendedor" });
    }
    if (ownerId.toLowerCase() === ADMIN_UUID) {
      await registrarEvento(base, serviceKey, {
        chave: chaveEvento, tipo: topico, recursoId: dataId,
        ownerId, resultado: "dono-preservado", payload: corpo,
      });
      return json(200, { ok: true, resultado: "dono-preservado" });
    }

    /* 4. Estado atual + perfil (isento nunca é alterado). */
    const [respEstado, respPerfil] = await Promise.all([
      sb(base, serviceKey,
        `/rest/v1/assinaturas?owner_id=eq.${encodeURIComponent(ownerId)}&select=*`),
      sb(base, serviceKey,
        `/rest/v1/profiles?id=eq.${encodeURIComponent(ownerId)}&select=id,plano`),
    ]);
    if (!respEstado.ok) throw new Error(`assinaturas HTTP ${respEstado.status}`);
    if (!respPerfil.ok) throw new Error(`profiles HTTP ${respPerfil.status}`);
    const estados = await respEstado.json().catch(() => []);
    const perfis = await respPerfil.json().catch(() => []);
    if (!Array.isArray(perfis) || !perfis[0]) {
      await registrarEvento(base, serviceKey, {
        chave: chaveEvento, tipo: topico, recursoId: dataId,
        ownerId, resultado: "sem-perfil", payload: corpo,
      });
      return json(200, { ok: true, resultado: "sem-perfil" });
    }
    const atual = (Array.isArray(estados) && estados[0]) || {
      owner_id: ownerId, plano: perfis[0].plano || "piloto",
      inicio_degustacao: null, assinatura_ativa_ate: null, carencia_ate: null,
      mp_preapproval_id: null, mp_payer_id: null, mp_status: null,
      mp_ultimo_pagamento_id: null, cancelada_em: null,
    };
    if (atual.plano === "dono" || atual.plano === "piloto") {
      await registrarEvento(base, serviceKey, {
        chave: chaveEvento, tipo: topico, recursoId: dataId,
        ownerId, resultado: "isento-preservado", payload: corpo,
      });
      return json(200, { ok: true, resultado: "isento-preservado" });
    }

    /* 5. Idempotência: evento já CONCLUÍDO não muda nada de novo.
       Evento preso em "processando" é tentativa anterior que falhou
       depois de registrar e antes de gravar o estado (502 + reenvio
       do MP): reprocessa, senão o pagamento aprovado nunca destravaria
       (defeito achado na homologação Frente A, 20/12/2026). Reprocessar
       é seguro: período e carência são calculados de datas fixas. */
    const registro = await registrarEvento(base, serviceKey, {
      chave: chaveEvento, tipo: topico, recursoId: dataId,
      ownerId, resultado: "processando", payload: corpo,
    });
    if (!registro.novo && registro.resultadoAnterior !== "processando") {
      return json(200, { ok: true, resultado: "duplicado" });
    }

    /* 6. Decide a mudança de estado (sem apagar dado nenhum, nunca). */
    const hoje = hojeSP();
    const mudanca = { owner_id: ownerId };
    let resultado = "registrado";
    const valorCentavos = valorDoRecurso(topico, recurso, preapproval);
    const planoDoValor = PLANOS_POR_VALOR[valorCentavos] || null;
    /* Rodada 74: com lojas extras o valor e plano + 2900/extra. O
       esperado vem do estado gravado pelo servidor (valor_centavos /
       lojas_extras), nunca do corpo do webhook. Sem extras, regra de
       sempre. */
    const extrasGravadas = Math.max(0, Math.floor(Number(atual.lojas_extras) || 0));
    const basePlano = {individual:5900,equipe:9900,empresa:14900};
    const valoresEsperados = new Set();
    if (Number(atual.valor_centavos) > 0) valoresEsperados.add(Math.round(Number(atual.valor_centavos)));
    for (const cod of [atual.plano_assinatura, atual.plano_pendente, planoRef]) {
      if (basePlano[cod]) valoresEsperados.add(basePlano[cod] + 2900 * extrasGravadas);
    }
    const valorConfere = (extrasGravadas > 0
      ? valoresEsperados.has(valorCentavos)
      : !!planoDoValor && (!planoRef || planoDoValor.codigo === planoRef ||
        planoDoValor.codigo === atual.plano_pendente || planoDoValor.codigo === atual.plano_assinatura ||
        (atual.mp_preapproval_id && preapprovalId && String(atual.mp_preapproval_id) === String(preapprovalId))))
      || (extrasGravadas === 0 && valoresEsperados.has(valorCentavos) &&
        atual.mp_preapproval_id && preapprovalId && String(atual.mp_preapproval_id) === String(preapprovalId));

    const concederPeriodo = (baseData, pagamentoId) => {
      /* Cobrança aprovada antes do fim da degustação (não deveria, o
         start_date segura) não come os dias grátis: o mês pago conta
         do fim da degustação (inicio+7) ou da cobrança, o que for
         maior. Em renovação, inicio+7 já passou e nada muda. */
      const fimDegustacao = atual.inicio_degustacao
        ? addDias(atual.inicio_degustacao, 7) : null;
      const inicioPeriodo = maiorData(baseData || hoje, fimDegustacao);
      const fim = addMeses(inicioPeriodo, 1);
      mudanca.plano = "assinante";
      mudanca.assinatura_ativa_ate = maiorData(atual.assinatura_ativa_ate, fim);
      mudanca.carencia_ate = null;
      if (pagamentoId) mudanca.mp_ultimo_pagamento_id = String(pagamentoId);
      if (extrasGravadas > 0) {
        /* Mantem plano/extras gravados; o valor pago ja conferiu. */
        mudanca.plano_assinatura = atual.plano_pendente || atual.plano_assinatura || "individual";
        mudanca.limite_vendedores = atual.limite_vendedores || {individual:1,equipe:3,empresa:5}[mudanca.plano_assinatura] || 1;
        mudanca.valor_centavos = valorCentavos; mudanca.lojas_extras = extrasGravadas;
        mudanca.plano_pendente = null; mudanca.plano_pendente_em = null;
      } else if (planoDoValor && atual.plano_pendente && planoDoValor.codigo === atual.plano_pendente) {
        mudanca.plano_assinatura = planoDoValor.codigo; mudanca.limite_vendedores = planoDoValor.limite;
        mudanca.valor_centavos = valorCentavos; mudanca.plano_pendente = null; mudanca.plano_pendente_em = null;
      } else if (planoDoValor && !atual.plano_pendente) {
        mudanca.plano_assinatura = atual.plano_assinatura || planoDoValor.codigo;
        mudanca.limite_vendedores = atual.limite_vendedores || planoDoValor.limite;
        mudanca.valor_centavos = atual.valor_centavos || valorCentavos;
      }
      resultado = "destrava-pagamento-aprovado";
    };
    const aplicarCarencia = (vencimento) => {
      if (atual.assinatura_ativa_ate && hoje <= atual.assinatura_ativa_ate) {
        resultado = "recusa-com-periodo-pago-vigente";
        return;
      }
      const fimDegustacao = atual.inicio_degustacao
        ? addDias(atual.inicio_degustacao, 6) : null;
      const baseVenc = maiorData(vencimento,
        maiorData(atual.assinatura_ativa_ate, fimDegustacao)) || hoje;
      if (baseVenc > hoje) {
        /* Ainda não venceu (degustação/período vigente): carência só
           nasce no vencimento, senão pausar/recusar cedo esticaria o
           acesso grátis além dos 7 dias. */
        resultado = "recusa-antes-do-vencimento";
        return;
      }
      /* Teto fixo a partir do vencimento: tentativas repetidas do
         Mercado Pago não esticam a carência. */
      mudanca.carencia_ate = addDias(baseVenc, carenciaDias);
      resultado = "carencia-aplicada";
    };

    if (topico === "payment") {
      const status = String(recurso.status || "");
      if (status === "approved") {
        if (!valorConfere) resultado = "valor-divergente";
        else concederPeriodo(
          dataISO(recurso.date_approved) || dataISO(recurso.date_created), recurso.id);
      } else if (status === "refunded" || status === "charged_back") {
        if (atual.mp_ultimo_pagamento_id &&
            String(atual.mp_ultimo_pagamento_id) !== String(recurso.id)) {
          resultado = "estorno-de-pagamento-antigo";
        } else {
          mudanca.assinatura_ativa_ate = addDias(hoje, -1);
          mudanca.carencia_ate = null;
          resultado = "suspenso-estorno";
        }
      } else if (status === "rejected" || status === "cancelled") {
        aplicarCarencia(dataISO(recurso.date_created));
      } else {
        resultado = `pagamento-${status || "desconhecido"}`;
      }
    } else if (topico === "subscription_authorized_payment") {
      const pagamento = (recurso && recurso.payment) || {};
      const statusPagamento = String(pagamento.status || "");
      const statusCobranca = String(recurso.status || "");
      if (statusPagamento === "approved") {
        /* Cobrança "processed" sem pagamento aprovado ainda não é
           dinheiro confirmado: não destrava. */
        if (!valorConfere) resultado = "valor-divergente";
        else concederPeriodo(
          dataISO(recurso.debit_date) || dataISO(recurso.date_created),
          pagamento.id || recurso.id);
      } else if (statusPagamento === "rejected" || statusCobranca === "recycling") {
        aplicarCarencia(dataISO(recurso.debit_date) || dataISO(recurso.date_created));
      } else {
        resultado = `cobranca-${statusCobranca || statusPagamento || "desconhecida"}`;
      }
    } else if (topico === "subscription_preapproval") {
      const status = String(recurso.status || "");
      if (["pending", "authorized", "paused", "cancelled"].includes(status)) {
        mudanca.mp_status = status;
      }
      if (status === "cancelled") {
        mudanca.cancelada_em = new Date().toISOString();
        resultado = "cancelada-acesso-ate-fim-do-periodo";
      } else if (status === "paused") {
        aplicarCarencia(dataISO(recurso.next_payment_date));
        if (resultado === "carencia-aplicada") resultado = "pausada-com-carencia";
      } else if (status === "authorized") {
        /* Autorizar não é pagar: vínculo registrado, degustação e
           período pago seguem como estão até a cobrança aprovar. */
        resultado = "assinatura-autorizada-sem-pagamento";
      } else {
        resultado = `assinatura-${status || "desconhecida"}`;
      }
    }

    if (preapprovalId) mudanca.mp_preapproval_id = String(preapprovalId);
    const payerId = (preapproval && preapproval.payer_id) ||
      (recurso && recurso.payer && recurso.payer.id) || null;
    if (payerId) mudanca.mp_payer_id = String(payerId);
    if (preapproval && ["pending", "authorized", "paused", "cancelled"]
        .includes(String(preapproval.status || ""))) {
      mudanca.mp_status = String(preapproval.status);
    }

    /* 7. Grava o estado (upsert por owner_id; espelho p/ profiles é
       gatilho do banco) e fecha o evento com o resultado. */
    const gravar = await sb(base, serviceKey,
      "/rest/v1/assinaturas?on_conflict=owner_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ ...atual, ...mudanca }),
      });
    if (!gravar.ok) throw new Error(`assinaturas gravar HTTP ${gravar.status}`);
    await sb(base, serviceKey,
      `/rest/v1/webhook_eventos?evento_chave=eq.${encodeURIComponent(chaveEvento)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ resultado, processado_em: new Date().toISOString() }),
      }).catch(() => null);

    return json(200, { ok: true, resultado });
  } catch (e) {
    /* Falha transitória: 502 para o Mercado Pago reenviar. Sem detalhe
       interno na resposta; a etapa vai para o log da função. */
    console.error("webhook-mercado-pago falhou:", e instanceof Error ? e.message : e);
    return json(502, { erro: "falha-transitoria-tente-de-novo" });
  }
}

function valorDoRecurso(topico, recurso, preapproval) {
  let valor = null;
  if (topico === "payment" || topico === "subscription_authorized_payment") {
    valor = recurso && recurso.transaction_amount;
  }
  if (valor == null && preapproval && preapproval.auto_recurring) {
    valor = preapproval.auto_recurring.transaction_amount;
  }
  if (typeof valor !== "number" || !isFinite(valor)) return null;
  return Math.round(valor * 100);
}

/* Insere o evento ignorando duplicado. Devolve {novo, resultadoAnterior}:
   duplicado já concluído não reprocessa; duplicado preso em
   "processando" (falha anterior) reprocessa no reenvio do MP.
   Falha de banco lança erro (502 + reenvio), nunca finge sucesso. */
async function registrarEvento(base, key, evento) {
  const r = await sb(base, key,
    "/rest/v1/webhook_eventos?on_conflict=evento_chave", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({
        evento_chave: evento.chave,
        tipo: evento.tipo,
        recurso_id: evento.recursoId ? String(evento.recursoId) : null,
        owner_id: evento.ownerId || null,
        resultado: evento.resultado,
        payload: evento.payload || {},
      }),
    });
  if (!r.ok) throw new Error(`webhook_eventos HTTP ${r.status}`);
  const linhas = await r.json().catch(() => []);
  if (Array.isArray(linhas) && linhas.length > 0) {
    return { novo: true, resultadoAnterior: null };
  }
  const q = await sb(base, key,
    `/rest/v1/webhook_eventos?evento_chave=eq.${encodeURIComponent(evento.chave)}&select=resultado`);
  if (!q.ok) throw new Error(`webhook_eventos consulta HTTP ${q.status}`);
  const existentes = await q.json().catch(() => []);
  return {
    novo: false,
    resultadoAnterior: (Array.isArray(existentes) && existentes[0] &&
      existentes[0].resultado) || null,
  };
}

if (typeof Deno !== "undefined" && import.meta.main) {
  Deno.serve(handler);
}
