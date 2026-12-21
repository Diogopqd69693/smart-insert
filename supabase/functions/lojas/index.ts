// Lojas Rodadas 74/75/76: criar/arquivar/restaurar/excluir/listar lojas extras.
// Verify JWT LIGADO. So o dono mexe em loja e assinatura; membro da
// equipe (por loja) nunca cria, arquiva nem paga. Preco derivado AQUI:
// Rodada 76, formula unica R$ 59 (dono) + R$ 29 por funcionario
// adicional + R$ 29 por loja extra ATIVA, na mesma assinatura
// (assinante antigo Equipe/Empresa mantem o valor contratado e so
// soma +R$ 29 por pessoa/loja alem das incluidas; ninguem cobrado a
// mais sem aceite novo),
// do Mercado Pago (PUT no preapproval existente; valor novo entra na
// proxima cobranca). Na degustacao a loja extra ja pode ser testada e
// o total e derivado de novo ao assinar (criar-assinatura). Isento
// (dono/piloto) cria sem cobrar nada. Arquivar nao apaga dado nenhum.
// Excluir (Rodada 75) encerra a loja extra: some da lista, link antigo
// nao gera pedido novo, equipe perde acesso e o +R$ 29 para na proxima
// cobranca; os dados ficam guardados 90 dias (excluida_em/retencao_ate)
// so para restauracao pelo suporte, nunca apagados na hora.
const ADMIN_UUID = "0bff3b1a-5d08-436c-abed-ab961f274993";
const MP_API = "https://api.mercadopago.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PRECO_BASE_CENTAVOS = 5900;
export const LOJA_EXTRA_CENTAVOS = 2900;
export const FUNCIONARIO_ADICIONAL_CENTAVOS = 2900;
export const MAX_LOJAS_EXTRAS = 20;
export const RETENCAO_EXCLUIDA_DIAS = 90;
const TEMAS = ["azul","vermelho","verde","roxo","rosa","laranja","turquesa","dourado","grafite","escuro","natal","pascoa","namorados","maes","pais","junina","blackfriday","carnaval","anonovo","primavera","verao","outono","inverno"];
/* Formula unica: 5900 + 2900*funcionarios + 2900*lojas extras.
   Assinante antigo (plano_assinatura equipe/empresa) mantem o valor
   contratado: base antiga com as pessoas incluidas + 2900 por
   pessoa/loja alem do incluido. */
export function precoTotalCentavos(planoCodigo, extras, funcionarios) {
  const n = Math.max(0, Math.min(MAX_LOJAS_EXTRAS, Math.floor(Number(extras) || 0)));
  const f = Math.max(0, Math.min(4, Math.floor(Number(funcionarios) || 0)));
  if (planoCodigo === "equipe") return 9900 + LOJA_EXTRA_CENTAVOS * (Math.max(0, f - 2) + n);
  if (planoCodigo === "empresa") return 14900 + LOJA_EXTRA_CENTAVOS * (Math.max(0, f - 4) + n);
  return PRECO_BASE_CENTAVOS + FUNCIONARIO_ADICIONAL_CENTAVOS * f + LOJA_EXTRA_CENTAVOS * n;
}
/* Texto canonico do aceite com lojas extras: identico ao do
   index.html (aceiteAssinaturaTexto). Mudou um, mude o outro e a
   versao do documento. */
export function textoAceiteLojas(planoCodigo, extras, funcionarios) {
  const f = Math.max(0, Math.min(4, Math.floor(Number(funcionarios) || 0)));
  const total = precoTotalCentavos(planoCodigo, extras, f) / 100;
  return "Aceito o novo total da assinatura do Smart Insert de R$ " + total +
    ",00 por mês (R$ 59,00 do dono, mais R$ 29,00 por mês por funcionário adicional e R$ 29,00 por mês por loja extra; assinante de plano antigo mantém o valor contratado e só soma R$ 29,00 por pessoa ou loja além das incluídas), a partir da próxima cobrança, com renovação automática no meio de pagamento autorizado, até cancelar. Remover funcionário, arquivar ou excluir loja extra tira R$ 29,00 por mês a partir da próxima cobrança. Posso cancelar a assinatura em um clique e continuo com acesso até o fim do período já pago; meus dados e os links já enviados não são apagados pelo cancelamento.";
}
export function validarNovaLoja(corpo) {
  const nome = String((corpo && corpo.nome) || "").trim().slice(0, 80);
  const whatsapp = String((corpo && corpo.whatsapp) || "").replace(/\D/g, "");
  const tema = TEMAS.includes(String((corpo && corpo.tema) || "")) ? String(corpo.tema) : "azul";
  let logo = String((corpo && corpo.logo) || "");
  if (logo && !(/^https:\/\//i.test(logo) || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(logo)) ) logo = "";
  if (logo.length > 50000) logo = "";
  if (nome.length < 2) return { erro: "Digite o nome da nova loja." };
  if (whatsapp.length < 10 || whatsapp.length > 15) return { erro: "Digite o WhatsApp de recebimento da nova loja, com DDD." };
  return { nome, whatsapp, tema, logo };
}
function env(n) { try { const v = globalThis.Deno?.env.get(n); if (v) return v; } catch {} return globalThis.process?.env?.[n] || ""; }
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "authorization, apikey, content-type" };
function json(s, b) { return new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json; charset=utf-8", ...CORS } }); }
function recusa(s, e, m) { return json(s, { ok: false, erro: e, mensagem: m }); }
async function sha(t) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }
async function sb(base, key, path, init = {}) {
  return fetch(base.replace(/\/+$/, "") + path, { ...init, headers: { apikey: key, Authorization: "Bearer " + key, "content-type": "application/json", ...(init.headers || {}) } });
}
async function rows(base, key, path) { const r = await sb(base, key, path); if (!r.ok) throw new Error("banco " + r.status); return await r.json().catch(() => []); }
async function mpPutValor(token, preapprovalId, centavos, planoCodigo) {
  const r = await fetch(MP_API + "/preapproval/" + encodeURIComponent(preapprovalId), {
    method: "PUT",
    headers: { Authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ reason: "Smart Insert",
      auto_recurring: { transaction_amount: centavos / 100, currency_id: "BRL" } }),
  });
  return r.ok;
}

export async function handler(req) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return recusa(405, "metodo", "Pedido não aceito.");
  const base = env("SUPABASE_URL"), key = env("SUPABASE_SERVICE_ROLE_KEY"), mpToken = env("MP_ACCESS_TOKEN");
  if (!base || !key) return recusa(500, "servidor-sem-config", "Lojas ainda não liberadas. Fale pelo WhatsApp.");
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(auth)) return recusa(401, "sessao-invalida", "Entre na sua conta.");
  const ur = await fetch(base.replace(/\/+$/, "") + "/auth/v1/user", { headers: { apikey: key, Authorization: auth } }).catch(() => null);
  if (!ur || !ur.ok) return recusa(401, "sessao-invalida", "Sua sessão expirou. Entre de novo.");
  const user = await ur.json().catch(() => null);
  const uid = user?.id || "";
  if (!UUID_RE.test(uid)) return recusa(401, "sessao-invalida", "Sua sessão expirou. Entre de novo.");
  const corpo = await req.json().catch(() => ({}));
  const acao = String(corpo.acao || "listar");
  try {
    const minha = await rows(base, key, `/rest/v1/empresa_membros?membro_id=eq.${uid}&status=eq.ativo&papel=eq.membro&select=owner_id,loja_id`);
    if (minha.length) return recusa(403, "membro-nao-dono", "Só o dono cria, arquiva, exclui e paga loja extra. Você usa as lojas em que foi incluído.");
    const lojas = await rows(base, key, `/rest/v1/lojas?owner_id=eq.${uid}&select=*&order=criado_em.asc`);
    const ass = (await rows(base, key, `/rest/v1/assinaturas?owner_id=eq.${uid}&select=*`))[0] || null;
    const perfil = (await rows(base, key, `/rest/v1/profiles?id=eq.${uid}&select=id,plano`))[0] || null;
    const isento = uid.toLowerCase() === ADMIN_UUID || !ass || ass.plano === "dono" || ass.plano === "piloto" ||
      (perfil && (perfil.plano === "dono" || perfil.plano === "piloto"));
    const planoCodigo = ["equipe", "empresa"].includes(ass?.plano_assinatura) ? ass.plano_assinatura : "formula";
    /* Funcionarios adicionais ativos contados no servidor. */
    let funcionarios = Math.max(0, Math.min(4, Math.floor(Number(ass?.funcionarios_adicionais) || 0)));
    try {
      const mm = await rows(base, key, `/rest/v1/empresa_membros?owner_id=eq.${uid}&status=eq.ativo&papel=eq.membro&select=membro_id`);
      if (Array.isArray(mm)) funcionarios = Math.min(4, new Set(mm.map((x) => x.membro_id)).size);
    } catch (e) { /* mantem o gravado */ }
    const extrasAtivas = lojas.filter((l) => l.id !== "principal" && !l.arquivada_em && !l.excluida_em).length;
    if (acao === "listar") {
      return json(200, { ok: true, lojas: lojas.filter((l) => !l.excluida_em), lojas_extras: extrasAtivas,
        valor_centavos: isento ? 0 : precoTotalCentavos(planoCodigo, extrasAtivas, funcionarios), plano_assinatura: planoCodigo, funcionarios_adicionais: funcionarios });
    }
    if (!["criar", "arquivar", "restaurar", "excluir"].includes(acao)) return recusa(422, "acao-invalida", "Pedido não aceito.");

    let alvo = null, delta = 0, nova = null;
    if (acao === "criar") {
      nova = validarNovaLoja(corpo);
      if (nova.erro) return recusa(422, "loja-invalida", nova.erro);
      if (extrasAtivas >= MAX_LOJAS_EXTRAS) return recusa(409, "limite-lojas", "Você já tem o máximo de lojas extras. Fale pelo WhatsApp para mais.");
      delta = 1;
    } else {
      const id = String(corpo.loja_id || "");
      alvo = lojas.find((l) => l.id === id && l.id !== "principal");
      if (!alvo) return recusa(404, "loja-nao-encontrada", "Loja não encontrada.");
      if (alvo.excluida_em && acao === "excluir") {
        /* Idempotente: excluir de novo nao cobra nem muda nada. */
        return json(200, { ok: true, acao, ja_excluida: true, loja: alvo, lojas_extras: extrasAtivas,
          valor_centavos: isento ? 0 : precoTotalCentavos(planoCodigo, extrasAtivas, funcionarios),
          mensagem: "Esta loja já estava excluída do aplicativo. Nada mudou." });
      }
      if (alvo.excluida_em)
        return recusa(409, "loja-excluida", "Esta loja foi excluída e não volta pelo aplicativo. Dentro de 90 dias da exclusão, o suporte pode restaurar; fale pelo WhatsApp.");
      if (acao === "arquivar" && alvo.arquivada_em) return recusa(409, "ja-arquivada", "Esta loja já está arquivada.");
      if (acao === "restaurar" && !alvo.arquivada_em) return recusa(409, "ja-ativa", "Esta loja já está ativa.");
      if (acao === "restaurar" && extrasAtivas >= MAX_LOJAS_EXTRAS) return recusa(409, "limite-lojas", "Você já tem o máximo de lojas extras ativas.");
      delta = acao === "restaurar" ? 1 : (alvo.arquivada_em ? 0 : -1);
    }
    const novosExtras = extrasAtivas + delta;
    const novoValor = precoTotalCentavos(planoCodigo, novosExtras, funcionarios);
    const valorAnterior = precoTotalCentavos(planoCodigo, extrasAtivas, funcionarios);
    const temAssinaturaMp = !isento && ass && ass.mp_preapproval_id &&
      ["pending", "authorized"].includes(String(ass.mp_status || ""));
    if (!isento && ass && ass.mp_status === "paused")
      return recusa(409, "assinatura-pausada", "Sua assinatura está pausada no Mercado Pago. Fale pelo WhatsApp antes de mexer nas lojas.");
    /* Aceite do novo total registrado antes de mexer no MP (quando ja
       existe assinatura; na degustacao o aceite vem ao assinar). */
    if (temAssinaturaMp && delta > 0) {
      const doc = "assinatura-smart-insert-adicional-v4";
      const hash = await sha(doc + "\n" + textoAceiteLojas(planoCodigo, novosExtras, funcionarios));
      const rAceite = await sb(base, key, "/rest/v1/aceites_assinatura", { method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ owner_id: uid, valor_centavos: novoValor, documento: doc,
          documento_hash: hash, plano_assinatura: planoCodigo,
          limite_vendedores: 1 + funcionarios, lojas_extras: novosExtras, funcionarios_adicionais: funcionarios }) });
      if (!rAceite.ok) throw new Error("aceite " + rAceite.status);
    }
    /* Mercado Pago primeiro: se o valor novo nao entra, nada muda
       aqui (nem loja gratis, nem cobranca a mais sem loja). */
    if (temAssinaturaMp && delta !== 0) {
      if (!mpToken) return recusa(500, "servidor-sem-config", "Não foi possível atualizar a assinatura agora. Nada mudou; fale pelo WhatsApp.");
      const okMp = await mpPutValor(mpToken, ass.mp_preapproval_id, novoValor, planoCodigo);
      if (!okMp) return recusa(502, "mercado-pago-indisponivel", "Não foi possível atualizar o valor da assinatura agora. Nada mudou; tente de novo em alguns minutos.");
    }
    const desfazerMp = async () => { if (temAssinaturaMp && delta !== 0 && mpToken) await mpPutValor(mpToken, ass.mp_preapproval_id, valorAnterior, planoCodigo).catch(() => false); };
    let lojaCriada = null;
    try {
      if (acao === "criar") {
        const r = await sb(base, key, "/rest/v1/lojas", { method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ owner_id: uid, nome: nova.nome, principal: false }) });
        if (!r.ok) throw new Error("lojas " + r.status);
        lojaCriada = (await r.json().catch(() => []))[0];
        if (!lojaCriada?.id) throw new Error("loja sem id");
        const cfg = { owner_id: uid, loja_id: lojaCriada.id, business_name: nova.nome,
          whatsapp: nova.whatsapp, tema: nova.tema, mensagem: "", mensagem_catalogo: "", mensagem_promocao: "" };
        if (nova.logo) cfg.logo = nova.logo;
        const rCfg = await sb(base, key, "/rest/v1/configuracoes", { method: "POST",
          headers: { Prefer: "return=minimal" }, body: JSON.stringify(cfg) });
        if (!rCfg.ok) throw new Error("configuracoes " + rCfg.status);
      } else {
        const agora = new Date();
        const corpoPatch = acao === "excluir"
          ? { excluida_em: agora.toISOString(),
              retencao_ate: new Date(agora.getTime() + RETENCAO_EXCLUIDA_DIAS * 864e5).toISOString(),
              atualizado_em: agora.toISOString() }
          : { arquivada_em: acao === "arquivar" ? agora.toISOString() : null,
              atualizado_em: agora.toISOString() };
        const r = await sb(base, key, `/rest/v1/lojas?owner_id=eq.${uid}&id=eq.${encodeURIComponent(alvo.id)}`,
          { method: "PATCH", headers: { Prefer: "return=minimal" },
            body: JSON.stringify(corpoPatch) });
        if (!r.ok) throw new Error("lojas patch " + r.status);
        Object.assign(alvo, corpoPatch);
      }
      if (!isento && ass) {
        const rAss = await sb(base, key, `/rest/v1/assinaturas?owner_id=eq.${uid}`,
          { method: "PATCH", headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ lojas_extras: novosExtras, valor_centavos: novoValor, funcionarios_adicionais: funcionarios, limite_vendedores: 1 + funcionarios }) });
        if (!rAss.ok) throw new Error("assinaturas " + rAss.status);
      }
    } catch (e) {
      if (lojaCriada?.id) {
        await sb(base, key, `/rest/v1/configuracoes?owner_id=eq.${uid}&loja_id=eq.${encodeURIComponent(lojaCriada.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }).catch(() => null);
        await sb(base, key, `/rest/v1/lojas?owner_id=eq.${uid}&id=eq.${encodeURIComponent(lojaCriada.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }).catch(() => null);
      }
      await desfazerMp();
      throw e;
    }
    const emDegustacao = !isento && ass && !temAssinaturaMp;
    const mensagem = acao === "criar"
      ? (isento ? "Loja " + nova.nome + " criada, sem cobrança para a sua conta. Ela nasce vazia e separada das outras."
        : emDegustacao ? "Loja " + nova.nome + " criada. Você já testa na degustação; ao assinar, o total será R$ " + (novoValor / 100) + "/mês na mesma assinatura."
        : "Loja " + nova.nome + " criada. Sua assinatura passa a R$ " + (novoValor / 100) + "/mês a partir da próxima cobrança.")
      : acao === "arquivar"
        ? "Loja arquivada. Nada foi apagado e o +R$ 29/mês dela para a partir da próxima cobrança. Você pode restaurar quando quiser."
        : acao === "excluir"
          ? "Loja " + (alvo.nome || "") + " excluída do aplicativo. Os links dela não geram pedido novo e a equipe perdeu o acesso. Os dados ficam guardados por " + RETENCAO_EXCLUIDA_DIAS + " dias só para restauração pelo suporte; depois disso podem ser apagados de vez." +
            (isento ? " Sua conta não paga assinatura: nada muda na cobrança."
              : delta === 0 ? " Ela já estava arquivada, então o valor da assinatura não muda."
              : emDegustacao ? " Ao assinar, o total será R$ " + (novoValor / 100) + "/mês, sem os R$ 29 desta loja."
              : " Sua assinatura passa a R$ " + (novoValor / 100) + "/mês a partir da próxima cobrança.")
          : "Loja restaurada com todos os dados. O +R$ 29/mês dela volta a partir da próxima cobrança.";
    return json(200, { ok: true, acao, loja: lojaCriada || alvo, lojas_extras: novosExtras,
      valor_centavos: isento ? 0 : novoValor, mensagem });
  } catch (e) {
    console.error("lojas", e?.message || e);
    return recusa(502, "falha-transitoria", "Não foi possível agora. Nada foi cobrado a mais; tente de novo em alguns minutos.");
  }
}
if (typeof Deno !== "undefined" && import.meta.main) Deno.serve(handler);
