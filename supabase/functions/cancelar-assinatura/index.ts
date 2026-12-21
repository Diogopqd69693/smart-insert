// Supabase Edge Function `cancelar-assinatura` — cancelamento em
// 1 clique pelo próprio vendedor (20/12/2026, pedido do Diogo:
// "quero deixar o cliente livre, para quando ele quiser cancelar").
//
// Regras:
// - verify_jwt = true: só vendedor logado chama. O UUID vem do JWT
//   validado pelo Auth, nunca do corpo — corpo pedindo outro UUID é
//   recusado. Só cancela a própria assinatura.
// - Com assinatura no Mercado Pago (pending/authorized/paused):
//   PUT /preapproval/{id} {status:"cancelled"} (documentação oficial
//   de gerenciamento de assinaturas; cancelamento é definitivo, para
//   cobrar de novo cria-se outra). Antes, confere no MP que o
//   external_reference é o próprio vendedor.
// - Acesso preservado até o fim do período já pago: assinatura_ativa_ate
//   e carencia_ate NÃO são encurtados; só mp_status='cancelled' e
//   cancelada_em são gravados. Dados e links já enviados intactos.
// - Degustação sem assinatura no MP: só encerra a degustação
//   (inicio_degustacao recua para o fim dos 7 dias), sem cobrança
//   nenhuma. Quem autorizou cartão na degustação cancela no MP e
//   mantém a degustação até o fim — nada é cobrado.
// - Idempotente: já cancelada (no banco ou no MP) devolve ok sem
//   chamar o MP de novo nem quebrar.
// - Diogo ('dono') e isentos ('piloto'): nada é alterado, resposta
//   clara de que não há assinatura para cancelar.
// - Erro do Mercado Pago: aviso claro, estado NÃO é marcado como
//   cancelado — nunca finge cancelamento.
// - Flag do servidor desligada não bloqueia cancelar: quem assinou
//   pode sempre sair, mesmo se a venda for pausada depois.
//
// Segredos só por variável de ambiente: MP_ACCESS_TOKEN;
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY são injetadas pelo
// Supabase. Nenhum segredo neste arquivo, no chat ou no aplicativo.
//
// Deploy (painel do Supabase ou CLI, pelo dono da conta, só com
// autorização expressa): supabase functions deploy cancelar-assinatura
// (Verify JWT LIGADO). Teste: teste-local.mjs nesta pasta (mock do
// MP e do Supabase, dados fictícios, sem rede, sem token real).

const ADMIN_UUID = "0bff3b1a-5d08-436c-abed-ab961f274993";
const MP_API = "https://api.mercadopago.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
/* Até quando o acesso continua depois de cancelar: o maior entre o
   fim do período pago, a carência e o fim da degustação vigente.
   Cancelar nunca encurta nada disso. */
export function acessoAte(atual, hoje) {
  const candidatos = [];
  const ativa = dataValida(atual && atual.assinatura_ativa_ate);
  const carencia = dataValida(atual && atual.carencia_ate);
  const inicio = dataValida(atual && atual.inicio_degustacao);
  if (ativa) candidatos.push(ativa);
  if (carencia) candidatos.push(carencia);
  if (inicio) {
    const fimDegustacao = addDias(inicio, 6); /* vale inicio..inicio+6 */
    if (fimDegustacao >= hoje) candidatos.push(fimDegustacao);
  }
  candidatos.sort();
  return candidatos.length ? candidatos[candidatos.length - 1] : null;
}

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
      "O cancelamento online ainda não está liberado. Fale com o suporte do Smart Insert pelo WhatsApp que cancelamos para você, sem multa.");
  }

  /* 1. Quem chama: JWT do vendedor. UUID nunca vem do corpo. */
  const auth = reqIn.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(auth)) {
    return recusa(401, "sessao-invalida", "Entre na sua conta para cancelar.");
  }
  const userResp = await fetch(base.replace(/\/+$/, "") + "/auth/v1/user", {
    headers: { apikey: serviceKey, Authorization: auth },
  }).catch(() => null);
  if (!userResp || !userResp.ok) {
    return recusa(401, "sessao-invalida",
      "Sua sessão expirou. Entre de novo para cancelar.");
  }
  const user = await userResp.json().catch(() => null);
  const uid = user && typeof user.id === "string" ? user.id : "";
  if (!UUID_RE.test(uid)) {
    return recusa(401, "sessao-invalida",
      "Sua sessão expirou. Entre de novo para cancelar.");
  }
  const corpo = await reqIn.json().catch(() => ({}));
  const pedidoOutro = [corpo && corpo.owner_id, corpo && corpo.user_id,
    corpo && corpo.uid, corpo && corpo.external_reference]
    .some((v) => typeof v === "string" && v && v.toLowerCase() !== uid.toLowerCase());
  if (pedidoOutro) {
    return recusa(403, "outro-vendedor",
      "Você só pode cancelar a assinatura da sua própria conta.");
  }
  if (uid.toLowerCase() === ADMIN_UUID) {
    return json(200, {
      ok: true, ja_cancelada: true, isento: true, acesso_ate: null,
      mensagem: "Esta conta não tem assinatura paga para cancelar. Nada foi alterado.",
    });
  }

  try {
    const respMembro = await sb(base, serviceKey, `/rest/v1/empresa_membros?membro_id=eq.${encodeURIComponent(uid)}&status=eq.ativo&papel=eq.membro&select=owner_id`);
    if (respMembro.ok) { const mm = await respMembro.json().catch(() => []); if (Array.isArray(mm) && mm[0]) return recusa(403, "membro-nao-dono", "Só o dono da loja cancela a assinatura da equipe. Para sair da equipe, use a tela Equipe."); }
    /* 2. Estado atual no servidor. */
    const [respEstado, respPerfil] = await Promise.all([
      sb(base, serviceKey,
        `/rest/v1/assinaturas?owner_id=eq.${encodeURIComponent(uid)}&select=*`),
      sb(base, serviceKey,
        `/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=id,plano`),
    ]);
    if (!respEstado.ok || !respPerfil.ok) {
      throw new Error("banco HTTP " + [respEstado.status, respPerfil.status].join("/"));
    }
    const estados = await respEstado.json().catch(() => []);
    const perfis = await respPerfil.json().catch(() => []);
    const atual = (Array.isArray(estados) && estados[0]) || null;
    const plano = (atual && atual.plano) ||
      (Array.isArray(perfis) && perfis[0] && perfis[0].plano) || "";
    if (plano === "dono" || plano === "piloto") {
      return json(200, {
        ok: true, ja_cancelada: true, isento: true, acesso_ate: null,
        mensagem: "Sua conta não tem assinatura paga para cancelar. Nada foi alterado.",
      });
    }
    if (!atual) {
      return recusa(409, "sem-estado",
        "Não encontramos uma assinatura na sua conta. Nada foi cobrado; fale com o suporte do Smart Insert pelo WhatsApp.");
    }

    const hoje = hojeSP();
    const ate = acessoAte(atual, hoje);
    const jaCancelada = String(atual.mp_status || "") === "cancelled" ||
      !!atual.cancelada_em;

    /* 3. Sem assinatura no Mercado Pago: degustação pura. Encerra a
       degustação sem cobrança; já encerrada, idempotente. */
    if (!atual.mp_preapproval_id) {
      /* Encerrar a degustação corta o acesso de link novo hoje; só
         período já pago/carência (se existirem) continuam valendo. */
      const ateSemDegustacao = acessoAte(
        { ...atual, inicio_degustacao: null }, hoje);
      if (jaCancelada) {
        return json(200, {
          ok: true, ja_cancelada: true, acesso_ate: ateSemDegustacao,
          mensagem: "Sua degustação já estava encerrada. Nada foi cobrado e seus dados continuam salvos.",
        });
      }
      const inicio = dataValida(atual.inicio_degustacao);
      const fimDegustacao = inicio ? addDias(inicio, 7) : null;
      const encerrada = {
        ...atual,
        /* Degustação vale inicio..inicio+6; recuar o início para
           hoje-7 encerra hoje, sem apagar dado nenhum. Se ela já
           tinha acabado, mantém a data original. */
        inicio_degustacao: fimDegustacao && fimDegustacao > hoje
          ? addDias(hoje, -7) : atual.inicio_degustacao,
        cancelada_em: new Date().toISOString(),
      };
      await gravar(base, serviceKey, encerrada);
      return json(200, {
        ok: true, ja_cancelada: false, acesso_ate: ateSemDegustacao,
        inicio_degustacao: encerrada.inicio_degustacao,
        mensagem: "Degustação encerrada. Nada foi cobrado, sem multa e sem fidelidade. Seus dados e os links já enviados continuam salvos; para voltar, é só assinar quando quiser.",
      });
    }

    /* 4. Já cancelada no banco: idempotente, sem chamar o MP. */
    if (String(atual.mp_status || "") === "cancelled") {
      if (!atual.cancelada_em) {
        await gravar(base, serviceKey,
          { ...atual, cancelada_em: new Date().toISOString() })
          .catch((e) => console.error("cancelar-assinatura gravar:", e.message));
      }
      return json(200, {
        ok: true, ja_cancelada: true, acesso_ate: ate,
        mensagem: ate
          ? `Sua assinatura já estava cancelada. Você continua usando até ${ate} e nada mais será cobrado.`
          : "Sua assinatura já estava cancelada e nada mais será cobrado. Seus dados continuam salvos.",
      });
    }

    /* 5. Confere no Mercado Pago que a assinatura é deste vendedor
       antes de cancelar qualquer coisa. */
    const rConsulta = await mp(mpToken,
      `/preapproval/${encodeURIComponent(atual.mp_preapproval_id)}`);
    if (rConsulta.status === 404) {
      /* Sumiu no MP (cancelada antiga removida): nada mais cobra. */
      await gravar(base, serviceKey, {
        ...atual, mp_status: "cancelled",
        cancelada_em: atual.cancelada_em || new Date().toISOString(),
      });
      return json(200, {
        ok: true, ja_cancelada: true, acesso_ate: ate,
        mensagem: "Sua assinatura já estava cancelada no Mercado Pago e nada mais será cobrado. Seus dados continuam salvos.",
      });
    }
    if (!rConsulta.ok) {
      console.error("cancelar-assinatura: consulta MP HTTP", rConsulta.status);
      return recusa(502, "mercado-pago-indisponivel",
        "Não foi possível cancelar agora porque o Mercado Pago não respondeu. Sua assinatura continua como estava; tente de novo em alguns minutos ou fale pelo WhatsApp.");
    }
    const existente = await rConsulta.json().catch(() => null);
    if (!existente || !existente.id) {
      return recusa(502, "mercado-pago-indisponivel",
        "Não foi possível cancelar agora. Sua assinatura continua como estava; tente de novo em alguns minutos ou fale pelo WhatsApp.");
    }
    if (existente.external_reference &&
        ![uid.toLowerCase(),("si1-"+uid+"-individual").toLowerCase(),("si1-"+uid+"-equipe").toLowerCase(),("si1-"+uid+"-empresa").toLowerCase()].includes(String(existente.external_reference).toLowerCase())) {
      console.error("cancelar-assinatura: preapproval de outro vendedor");
      return recusa(502, "assinatura-inconsistente",
        "Encontramos uma assinatura diferente na sua conta e não cancelamos nada. Fale com o suporte do Smart Insert pelo WhatsApp.");
    }
    if (String(existente.status || "") === "cancelled") {
      await gravar(base, serviceKey, {
        ...atual, mp_status: "cancelled",
        cancelada_em: atual.cancelada_em || new Date().toISOString(),
      });
      return json(200, {
        ok: true, ja_cancelada: true, acesso_ate: ate,
        mensagem: ate
          ? `Sua assinatura já estava cancelada. Você continua usando até ${ate} e nada mais será cobrado.`
          : "Sua assinatura já estava cancelada e nada mais será cobrado. Seus dados continuam salvos.",
      });
    }

    /* 6. Cancela no Mercado Pago. Erro aqui NÃO marca cancelado. */
    const rCancel = await mp(mpToken,
      `/preapproval/${encodeURIComponent(atual.mp_preapproval_id)}`, {
        method: "PUT",
        body: JSON.stringify({ status: "cancelled" }),
      });
    if (!rCancel.ok) {
      console.error("cancelar-assinatura: PUT MP HTTP", rCancel.status);
      return recusa(502, "mercado-pago-indisponivel",
        "O Mercado Pago recusou o cancelamento agora e sua assinatura continua ativa. Tente de novo em alguns minutos ou fale pelo WhatsApp que cancelamos para você, sem multa.");
    }
    const cancelada = await rCancel.json().catch(() => null);
    if (cancelada && cancelada.status &&
        String(cancelada.status) !== "cancelled") {
      console.error("cancelar-assinatura: MP devolveu status",
        String(cancelada.status));
      return recusa(502, "mercado-pago-indisponivel",
        "O Mercado Pago não confirmou o cancelamento e sua assinatura continua ativa. Tente de novo em alguns minutos ou fale pelo WhatsApp.");
    }

    /* 7. Grava cancelada preservando período pago e carência. Se a
       gravação falhar, o MP já cancelou (nada mais cobra) e o
       webhook grava o estado; avisa sem fingir o contrário. */
    let registroPendente = false;
    try {
      await gravar(base, serviceKey, {
        ...atual,
        mp_status: "cancelled",
        cancelada_em: new Date().toISOString(),
      });
    } catch (e) {
      registroPendente = true;
      console.error("cancelar-assinatura: gravar falhou:",
        e instanceof Error ? e.message : e);
    }
    return json(200, {
      ok: true, ja_cancelada: false, acesso_ate: ate,
      registro_pendente: registroPendente,
      mensagem: ate
        ? `Assinatura cancelada, sem multa e sem fidelidade. Você continua usando tudo até ${ate}, fim do período já pago, e nada mais será cobrado. Seus dados e os links já enviados continuam salvos.`
        : "Assinatura cancelada, sem multa e sem fidelidade. Nada mais será cobrado. Seus dados e os links já enviados continuam salvos; para voltar, é só assinar quando quiser.",
    });
  } catch (e) {
    console.error("cancelar-assinatura falhou:",
      e instanceof Error ? e.message : e);
    return recusa(502, "falha-transitoria",
      "Não foi possível cancelar agora. Sua assinatura continua como estava; tente de novo em alguns minutos ou fale pelo WhatsApp.");
  }
}

/* Upsert preservando plano/datas: só o cancelamento muda. O espelho
   para profiles é gatilho do banco. */
async function gravar(base, key, linha) {
  const copia = { ...linha };
  delete copia.criado_em;
  delete copia.atualizado_em;
  const r = await sb(base, key, "/rest/v1/assinaturas?on_conflict=owner_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(copia),
  });
  if (!r.ok) throw new Error(`assinaturas gravar HTTP ${r.status}`);
}

if (typeof Deno !== "undefined" && import.meta.main) {
  Deno.serve(handler);
}
