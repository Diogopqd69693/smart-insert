// Supabase Edge Function `registrar-degustacao` — antiabuso da
// degustação de 7 dias (Rodada 72, 20/12/2026).
//
// Uma degustação por pessoa, sem coletar CPF e sem fingerprint
// invasivo. O aplicativo manda só o HASH de um identificador
// aleatório guardado no navegador (a web não acessa MAC e não
// tentamos). Aqui conferimos, sempre por hash:
//   1. e-mail descartável/temporário conhecido -> sem degustação;
//   2. e-mail normalizado (Gmail ignora pontos e +alias) que já
//      usou degustação em outra conta -> sem nova degustação;
//   3. mesmo aparelho (hash) de outra conta -> sem nova degustação;
//   4. muitos cadastros do mesmo endereço de rede em 24h (hash do
//      IP, nunca o IP cru) -> sem nova degustação.
// "Sem nova degustação" = inicio_degustacao volta 7 dias (travado
// para link novo). NUNCA bloqueia uso pago, nunca apaga dados,
// nunca mexe em Diogo/isento/assinante/carência. Aparelho
// compartilhado da loja tem saída pelo WhatsApp de suporte
// (liberação manual do dono no banco, apagando o registro).
//
// LGPD: finalidade única (evitar abuso da degustação), minimização
// (só hashes), declarado nos termos/privacidade do aplicativo.
// Retenção: registros podem ser apagados após 12 meses sem uso
// (limpeza manual/periódica do dono); apagar um registro libera
// nova degustação naquele aparelho/e-mail, por isso a liberação
// manual é a saída do aparelho compartilhado.
//
// Deploy: Verify JWT LIGADO. Segredos: só SUPABASE_URL e
// SUPABASE_SERVICE_ROLE_KEY (injetados). Requer a migração
// supabase-migracao-antiabuso-degustacao.sql (tabela
// degustacao_registros). Sem a tabela, responde ok sem travar
// ninguém (fail-open).

const ADMIN_UUID = "0bff3b1a-5d08-436c-abed-ab961f274993";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_RE = /^[0-9a-f]{64}$/i;
const LIMITE_IP_24H = 3;

export const DOMINIOS_DESCARTAVEIS = [
  "mailinator.com", "tempmail.com", "temp-mail.org", "10minutemail.com",
  "10minutemail.net", "guerrillamail.com", "guerrillamail.net",
  "sharklasers.com", "yopmail.com", "yopmail.fr", "throwawaymail.com",
  "getnada.com", "nada.email", "maildrop.cc", "dispostable.com",
  "fakeinbox.com", "trashmail.com", "trashmail.net", "mintemail.com",
  "mohmal.com", "emailondeck.com", "tempinbox.com", "spamgourmet.com",
  "mytrashmail.com", "mailnesia.com", "mailcatch.com", "inboxbear.com",
  "burnermail.io", "anonaddy.me", "simplelogin.co", "duck.com",
  "relay.firefox.com", "33mail.com", "spam4.me", "grr.la",
  "pokemail.net", "tempr.email", "discard.email", "mail-temp.com",
  "tmpmail.org", "tmpmail.net", "linshiyouxiang.net", "1secmail.com",
  "1secmail.org", "1secmail.net", "emailfake.com", "generator.email",
  "mailtothis.com", "crazymailing.com", "mailsac.com", "moakt.com",
  "temp-mail.io", "email-temp.com", "fakemail.net", "tmpeml.com",
  "inboxkitten.com",
];

export function emailDescartavel(email) {
  const dominio = String(email || "").trim().toLowerCase().split("@").pop() || "";
  if (DOMINIOS_DESCARTAVEIS.indexOf(dominio) >= 0) return true;
  return /(^|[.-])(temp-?mail|tempmail|disposable|fake-?mail|trash-?mail|throwaway|burner-?mail|guerrilla-?mail|mailinator|yopmail|10minute-?mail|minute-?mail|spam-?mail|junk-?mail)([.-]|$)/.test(dominio);
}

export function emailNormalizado(email) {
  const e = String(email || "").trim().toLowerCase();
  const partes = e.split("@");
  if (partes.length !== 2) return e;
  let local = partes[0].split("+")[0];
  let dominio = partes[1];
  if (dominio === "gmail.com" || dominio === "googlemail.com") {
    local = local.replace(/\./g, "");
    dominio = "gmail.com";
  }
  return local + "@" + dominio;
}

function env(name) {
  try {
    const d = globalThis.Deno;
    if (d && d.env && typeof d.env.get === "function") return d.env.get(name) || "";
  } catch { /* segue */ }
  try {
    return (globalThis.process && globalThis.process.env && globalThis.process.env[name]) || "";
  } catch { return ""; }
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
export async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sb(base, key, path, init) {
  const opts = init || {};
  return fetch(base.replace(/\/+$/, "") + path, {
    ...opts,
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "content-type": "application/json",
      ...(opts.headers || {}),
    },
  });
}

export async function handler(reqIn) {
  if (reqIn.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (reqIn.method !== "POST") return json(405, { ok: false, mensagem: "Pedido não aceito." });
  const base = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !serviceKey) return json(200, { ok: true, degustacao: "sem-registro" });

  const auth = reqIn.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(auth)) return json(401, { ok: false, mensagem: "Entre na sua conta." });
  const userResp = await fetch(base.replace(/\/+$/, "") + "/auth/v1/user", {
    headers: { apikey: serviceKey, Authorization: auth },
  }).catch(() => null);
  if (!userResp || !userResp.ok) return json(401, { ok: false, mensagem: "Sua sessão expirou. Entre de novo." });
  const user = await userResp.json().catch(() => null);
  const uid = user && typeof user.id === "string" ? user.id : "";
  const email = user && typeof user.email === "string" ? user.email.trim() : "";
  if (!UUID_RE.test(uid)) return json(401, { ok: false, mensagem: "Sua sessão expirou. Entre de novo." });
  if (uid.toLowerCase() === ADMIN_UUID) return json(200, { ok: true, degustacao: "isento" });

  const corpo = await reqIn.json().catch(() => ({}));
  const aparelhoHash = typeof corpo.aparelho_hash === "string" && HASH_RE.test(corpo.aparelho_hash)
    ? corpo.aparelho_hash.toLowerCase() : "";
  const ipCru = (reqIn.headers.get("cf-connecting-ip") ||
    (reqIn.headers.get("x-forwarded-for") || "").split(",")[0] || "").trim();
  const ipHash = ipCru ? await sha256Hex("smart-insert-ip:" + serviceKey + ":" + ipCru) : "";
  const emailHash = email ? await sha256Hex("smart-insert-email:" + emailNormalizado(email)) : "";
  const hoje = hojeSP();
  const mResp = await sb(base, serviceKey, "/rest/v1/empresa_membros?select=owner_id&status=eq.ativo&papel=eq.membro&membro_id=eq." + uid).catch(() => null);
  if (mResp && mResp.ok) { const mm = await mResp.json().catch(() => []); if (Array.isArray(mm) && mm[0]) return json(200, { ok: true, degustacao: "equipe", owner_id: mm[0].owner_id }); }

  // Estado atual: isento/assinante/carência nunca são mexidos.
  const aResp = await sb(base, serviceKey,
    "/rest/v1/assinaturas?select=plano,inicio_degustacao,assinatura_ativa_ate,carencia_ate&owner_id=eq." + uid);
  if (!aResp.ok) return json(200, { ok: true, degustacao: "sem-registro" });
  const linhas = await aResp.json().catch(() => []);
  const a = Array.isArray(linhas) ? linhas[0] : null;
  if (!a) return json(200, { ok: true, degustacao: "sem-registro" });
  if (a.plano === "dono" || a.plano === "piloto") return json(200, { ok: true, degustacao: "isento" });
  if (a.assinatura_ativa_ate && hoje <= a.assinatura_ativa_ate) {
    return json(200, { ok: true, degustacao: "assinante" });
  }
  if (a.carencia_ate && hoje <= a.carencia_ate) return json(200, { ok: true, degustacao: "assinante" });

  // Registros existentes (só hashes). Sem tabela = fail-open.
  const q = [];
  if (aparelhoHash) q.push("aparelho_hash.eq." + aparelhoHash);
  if (emailHash) q.push("email_norm_hash.eq." + emailHash);
  if (ipHash) q.push("ip_hash.eq." + ipHash);
  let registros = [];
  if (q.length) {
    const rResp = await sb(base, serviceKey,
      "/rest/v1/degustacao_registros?select=owner_id,aparelho_hash,email_norm_hash,ip_hash,criado_em&or=(" + q.join(",") + ")");
    if (!rResp.ok) return json(200, { ok: true, degustacao: "sem-registro" });
    registros = await rResp.json().catch(() => []);
    if (!Array.isArray(registros)) registros = [];
  }
  const deOutro = registros.filter((r) => r && r.owner_id && r.owner_id !== uid);
  const ontem = Date.now() - 24 * 3600 * 1000;
  const donosIp = new Set(deOutro
    .filter((r) => ipHash && r.ip_hash === ipHash && Date.parse(r.criado_em || "") >= ontem)
    .map((r) => r.owner_id));
  const repetida = emailDescartavel(email) ||
    deOutro.some((r) => aparelhoHash && r.aparelho_hash === aparelhoHash) ||
    deOutro.some((r) => emailHash && r.email_norm_hash === emailHash) ||
    donosIp.size >= LIMITE_IP_24H;

  // Registra esta conta (primeiro registro vence; não sobrescreve).
  await sb(base, serviceKey, "/rest/v1/degustacao_registros", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({
      owner_id: uid,
      aparelho_hash: aparelhoHash || null,
      email_norm_hash: emailHash || null,
      ip_hash: ipHash || null,
    }),
  }).catch(() => null);

  if (!repetida) return json(200, { ok: true, degustacao: "ok" });

  // Sem nova degustação: volta o início 7 dias. Dados intactos,
  // assinar pagando continua aberto.
  await sb(base, serviceKey, "/rest/v1/assinaturas?owner_id=eq." + uid, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ plano: "degustacao", inicio_degustacao: addDias(hoje, -7) }),
  }).catch(() => null);
  return json(200, {
    ok: true,
    degustacao: "repetida",
    mensagem: "Este aparelho já usou a degustação grátis, então esta conta não ganha outra. Você pode assinar para continuar gerando links novos, ou falar pelo WhatsApp se for aparelho compartilhado da loja.",
  });
}

try {
  const d = globalThis.Deno;
  if (d && typeof d.serve === "function") d.serve(handler);
} catch { /* teste local importa o handler */ }
