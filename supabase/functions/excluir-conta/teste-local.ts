// Teste local da função excluir-conta com servidor simulado (sem rede,
// sem credencial, só ids fictícios). Rodar: deno run --allow-env teste-local.ts
import { handler } from "./index.ts";

Deno.env.set("SUPABASE_URL", "https://ficticio.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-ficticia-de-teste");

const ADMIN = "0bff3b1a-5d08-436c-abed-ab961f274993";
const VENDEDOR = "11111111-2222-3333-4444-555555555555";
let usuarioAtual = VENDEDOR;
const chamadas: string[] = [];

globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
  const u = String(url);
  const metodo = init?.method || "GET";
  chamadas.push(`${metodo} ${u.replace("https://ficticio.supabase.co", "")}`);
  if (u.endsWith("/auth/v1/user")) {
    return Promise.resolve(Response.json({ id: usuarioAtual }));
  }
  if (u.includes("/storage/v1/object/list/fotos")) {
    return Promise.resolve(Response.json([{ name: "produto-x.jpg", id: "f1" }]));
  }
  if (u.includes("/storage/v1/object/list/")) {
    return Promise.resolve(Response.json([]));
  }
  return Promise.resolve(new Response(null, { status: 204 }));
}) as typeof fetch;

function check(nome: string, cond: boolean, extra = "") {
  console.log(cond ? "PASS" : "FAIL", nome, extra);
  if (!cond) Deno.exitCode = 1;
}

const req = () =>
  new Request("https://ficticio.supabase.co/functions/v1/excluir-conta", {
    method: "POST",
    headers: { authorization: "Bearer token-ficticio" },
    body: "{}",
  });

// Vendedor fictício: apaga arquivo, tabelas, perfil e login, nesta ordem
let r = await handler(req());
let corpo = await r.json();
check("T1 vendedor fictício excluído", r.status === 200 && corpo.ok === true, JSON.stringify(corpo));
check("T2 arquivo do Storage apagado", chamadas.some((c) => c.startsWith("DELETE /storage/v1/object/fotos")));
check("T3 tabelas apagadas", ["pedidos", "links_curtos", "clientes", "cotacoes", "produtos_custom", "ultimos_precos", "configuracoes"]
  .every((t) => chamadas.some((c) => c.startsWith(`DELETE /rest/v1/${t}?owner_id=eq.${VENDEDOR}`))));
check("T4 perfil e login apagados por último",
  chamadas[chamadas.length - 1] === `DELETE /auth/v1/admin/users/${VENDEDOR}` &&
  chamadas[chamadas.length - 2].startsWith("DELETE /rest/v1/profiles"));
check("T5 aceites de termos preservados (prova do aceite)",
  !chamadas.some((c) => c.includes("aceites_termos")));

// Conta administrativa: recusada, nada apagado
chamadas.length = 0;
usuarioAtual = ADMIN;
r = await handler(req());
corpo = await r.json();
check("T6 conta administrativa recusada", r.status === 403 && corpo.erro === "conta-administrativa-protegida");
check("T7 nada apagado para o administrador", !chamadas.some((c) => c.startsWith("DELETE")));

// Sem sessão válida: recusada
usuarioAtual = "";
globalThis.fetch = ((url: string | URL) =>
  Promise.resolve(
    String(url).endsWith("/auth/v1/user")
      ? new Response("{}", { status: 401 })
      : new Response(null, { status: 204 }),
  )) as typeof fetch;
r = await handler(req());
check("T8 sem sessão válida recusada", r.status === 401);

// CORS: preflight OPTIONS responde 204 com cabeçalhos, sem apagar nada
chamadas.length = 0;
r = await handler(new Request("https://ficticio.supabase.co/functions/v1/excluir-conta", {
  method: "OPTIONS",
  headers: { origin: "https://smartinsert.com.br", "access-control-request-method": "POST" },
}));
check("T9 preflight CORS liberado",
  r.status === 204 &&
  r.headers.get("access-control-allow-origin") === "*" &&
  (r.headers.get("access-control-allow-headers") || "").includes("authorization"));

// Paginação do Storage: 1.001 arquivos na pasta fotos, todos apagados
usuarioAtual = VENDEDOR;
const apagados: string[] = [];
globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (u.endsWith("/auth/v1/user")) return Promise.resolve(Response.json({ id: VENDEDOR }));
  if (u.includes("/storage/v1/object/list/fotos")) {
    const { offset } = JSON.parse(String(init?.body || "{}"));
    const total = 1001;
    const pagina = Array.from(
      { length: Math.max(0, Math.min(1000, total - offset)) },
      (_, i) => ({ name: `f${offset + i}.jpg`, id: `id${offset + i}` }),
    );
    return Promise.resolve(Response.json(pagina));
  }
  if (u.includes("/storage/v1/object/list/")) return Promise.resolve(Response.json([]));
  if (u.includes("/storage/v1/object/fotos") && init?.method === "DELETE") {
    apagados.push(...JSON.parse(String(init.body)).prefixes);
  }
  return Promise.resolve(new Response(null, { status: 204 }));
}) as typeof fetch;
r = await handler(req());
corpo = await r.json();
check("T10 mais de 1000 arquivos apagados (paginação)",
  r.status === 200 && corpo.arquivosRemovidos === 1001 && apagados.length === 1001,
  `removidos=${corpo.arquivosRemovidos} apagados=${apagados.length}`);
check("T11 resposta de sucesso leva CORS",
  r.headers.get("access-control-allow-origin") === "*");

// Assinatura viva no Mercado Pago: cancela ANTES de apagar qualquer coisa
Deno.env.set("MP_ACCESS_TOKEN", "token-ficticio-de-teste");
let mpCancelaOk = true;
const ordem: string[] = [];
globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
  const u = String(url);
  const metodo = init?.method || "GET";
  ordem.push(`${metodo} ${u}`);
  if (u.endsWith("/auth/v1/user")) return Promise.resolve(Response.json({ id: VENDEDOR }));
  if (u.includes("/rest/v1/assinaturas") && metodo === "GET") {
    return Promise.resolve(Response.json([
      { mp_preapproval_id: "pre-ficticia-1", mp_status: "authorized" },
    ]));
  }
  if (u.includes("api.mercadopago.com/preapproval/")) {
    return Promise.resolve(mpCancelaOk
      ? Response.json({ id: "pre-ficticia-1", status: "cancelled" })
      : new Response("{}", { status: 500 }));
  }
  if (u.includes("/storage/v1/object/list/")) return Promise.resolve(Response.json([]));
  return Promise.resolve(new Response(null, { status: 204 }));
}) as typeof fetch;
r = await handler(req());
corpo = await r.json();
const iCancela = ordem.findIndex((c) => c.includes("api.mercadopago.com/preapproval/pre-ficticia-1"));
const iApaga = ordem.findIndex((c) => c.startsWith("DELETE https://ficticio.supabase.co/rest/v1/pedidos"));
check("T12 assinatura cancelada no MP antes de apagar",
  r.status === 200 && iCancela >= 0 && iApaga > iCancela,
  `cancela=${iCancela} apaga=${iApaga}`);
check("T12b estado retido marcado cancelada (sem apagar assinaturas)",
  ordem.some((c) => c.startsWith("PATCH https://ficticio.supabase.co/rest/v1/assinaturas")) &&
  !ordem.some((c) => c.startsWith("DELETE") && c.includes("/rest/v1/assinaturas")));

// Cancelamento falha: exclusao abortada, nada apagado
mpCancelaOk = false;
ordem.length = 0;
r = await handler(req());
check("T13 falha ao cancelar aborta sem apagar nada",
  r.status === 502 &&
  !ordem.some((c) => c.startsWith("DELETE")),
  `status=${r.status}`);

console.log(Deno.exitCode ? "\nFALHAS: ver acima" : "\nFALHAS: nenhuma");
