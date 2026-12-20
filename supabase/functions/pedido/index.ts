// Supabase Edge Function `pedido` — prévia do link por vendedor (Rodada 24).
//
// O WhatsApp lê as meta tags da página sem executar o aplicativo, e o
// fragmento `#cotacao=` do link nunca chega a nenhum servidor — por isso o
// aplicativo sozinho não consegue trocar a prévia. Esta função serve o
// mesmo index.html do GitHub Pages, só com as meta tags da marca do
// vendedor (nome e logo) trocadas, quando o link traz `?v=<id-do-vendedor>`.
//
// A função é pública (verify_jwt = false no config.toml): o robô do
// WhatsApp não tem credencial. Ela NUNCA devolve chaves, dados privados ou
// dados de outros vendedores — só a marca pública (nome e logo) e o HTML
// público do aplicativo. A chave service_role vive só como variável de
// ambiente injetada pelo Supabase (SUPABASE_SERVICE_ROLE_KEY) e nunca
// aparece no código, em arquivo ou em link.
//
// Teste local (sem credencial): rode com as variáveis SUPABASE_URL e
// SUPABASE_SERVICE_ROLE_KEY apontando para um PostgREST de teste, e
// PEDIDO_BASE_HTML_URL apontando para o index.html local.

const BASE_HTML_URL =
  "https://raw.githubusercontent.com/Diogopqd69693/smart-insert/main/index.html";
const DEFAULT_IMAGE =
  "https://diogopqd69693.github.io/smart-insert/thumbnail.jpg";
/* Host do Storage do projeto onde a função roda (SUPABASE_URL é injetada
   pelo Supabase): em produção é o projeto real, na homologação é o projeto
   de homologação — sem isto, o logo fictício da homologação seria recusado
   por apontar para outro host. Sem SUPABASE_URL válida, cai no host de
   produção (comportamento anterior). */
const STORAGE_HOST_FALLBACK = "pfhxigwxgggonjxtxfwe.supabase.co";
function storageHost(): string {
  try {
    const host = new URL(env("SUPABASE_URL")).hostname;
    if (host.endsWith(".supabase.co")) return host;
  } catch { /* sem SUPABASE_URL: usa o fallback */ }
  return STORAGE_HOST_FALLBACK;
}
const FUNCTION_PATH = "/functions/v1/pedido";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CACHE_MS = 5 * 60 * 1000;

let cachedHtml = "";
let cachedAt = 0;

/* Escape para dentro de atributo HTML (aspas, <, >, &). */
function escAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* Lê variável de ambiente (Deno.env). Sem ela, string vazia. */
function env(name: string): string {
  try {
    return (globalThis as unknown as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno?.env.get(name) ?? "";
  } catch {
    return "";
  }
}

/* URL do HTML base. PEDIDO_BASE_HTML_URL só existe para teste local. */
function baseHtmlUrl(): string {
  return env("PEDIDO_BASE_HTML_URL") || BASE_HTML_URL;
}

async function loadBaseHtml(): Promise<string> {
  const now = Date.now();
  if (cachedHtml && now - cachedAt < CACHE_MS) return cachedHtml;
  const r = await fetch(baseHtmlUrl());
  if (!r.ok) throw new Error("base html " + r.status);
  cachedHtml = await r.text();
  cachedAt = now;
  return cachedHtml;
}

interface SellerBrand {
  name: string;
  logo: string;
}

/* O logo da prévia só vale quando é a URL pública do logo no Storage do
   projeto (https://<ref>.supabase.co/storage/...). Qualquer outra origem
   — URL externa, data URL, http — é rejeitada e cai no thumbnail padrão. */
function validLogoUrl(u: unknown): string {
  if (typeof u !== "string") return "";
  const s = u.trim();
  if (!s) return "";
  try {
    const p = new URL(s);
    if (p.protocol !== "https:") return "";
    if (p.hostname !== storageHost()) return "";
    return s;
  } catch {
    return "";
  }
}

/* Busca a marca pública do vendedor na tabela configuracoes (business_name
   e logo), com a service_role. Sem vendedor, sem nome ou sem acesso,
   devolve null e a página sai com as meta tags padrão. */
async function fetchSeller(v: string): Promise<SellerBrand | null> {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  const r = await fetch(
    `${url.replace(/\/+$/, "")}/rest/v1/configuracoes?owner_id=eq.${encodeURIComponent(v)}&select=business_name,logo&limit=1`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } },
  );
  if (!r.ok) return null;
  const rows = await r.json().catch(() => null);
  if (!Array.isArray(rows) || !rows.length) return null;
  const row = rows[0] as Record<string, unknown>;
  const name =
    typeof row.business_name === "string" && row.business_name.trim()
      ? row.business_name.trim().slice(0, 100)
      : "";
  if (!name) return null;
  return { name, logo: validLogoUrl(row.logo) };
}

/* Troca o content="..." de uma meta tag (og:* ou twitter:*). */
function setMeta(html: string, key: string, value: string): string {
  const re = new RegExp(
    `(<meta[^>]*?(?:property|name)="${key}"[^>]*?content=")[^"]*(")`,
    "i",
  );
  return html.replace(re, `$1${escAttr(value)}$2`);
}

/* Remove uma meta tag inteira (com a quebra de linha). */
function removeMeta(html: string, key: string): string {
  const re = new RegExp(
    `<meta[^>]*?(?:property|name)="${key}"[^>]*?>\n?`,
    "i",
  );
  return html.replace(re, "");
}

/* HTML com a marca do vendedor nas meta tags. Sem logo válido, a imagem
   continua o thumbnail.jpg padrão (e as dimensões 1200×630 continuam
   certas); com logo, as dimensões somem — o logo tem no máximo 256 px. */
function brandHtml(html: string, brand: SellerBrand, selfUrl: string): string {
  const title = `Pedido ${brand.name}`;
  const desc =
    `Cotação ${brand.name}. Clique no link, digite a quantidade de cada produto e envie o pedido no WhatsApp.`;
  let out = setMeta(html, "og:title", title);
  out = setMeta(out, "og:description", desc);
  out = setMeta(out, "og:url", selfUrl);
  out = setMeta(out, "twitter:title", title);
  out = setMeta(out, "twitter:description", desc);
  if (brand.logo) {
    out = setMeta(out, "og:image", brand.logo);
    out = setMeta(out, "twitter:image", brand.logo);
    out = removeMeta(out, "og:image:width");
    out = removeMeta(out, "og:image:height");
  }
  return out;
}

export async function handler(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url);
    const v = url.searchParams.get("v") || "";
    let html = await loadBaseHtml();
    /* Só um UUID válido vira busca no banco; qualquer outra coisa cai no
       padrão, sem tocar no banco e sem mudar nada no HTML. */
    if (UUID_RE.test(v)) {
      const brand = await fetchSeller(v).catch(() => null);
      if (brand) {
        const selfUrl = `${url.origin}${FUNCTION_PATH}?v=${encodeURIComponent(v)}`;
        html = brandHtml(html, brand, selfUrl);
      }
    }
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=60",
      },
    });
  } catch {
    return new Response("Não foi possível carregar o aplicativo.", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

if (import.meta.main) {
  Deno.serve(handler);
}
