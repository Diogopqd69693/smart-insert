// Equipe Rodada 73: convidar/aceitar/remover/listar. Verify JWT LIGADO.
const ADMIN_UUID="0bff3b1a-5d08-436c-abed-ab961f274993";
const UUID_RE=/^[0-9a-f-]{36}$/i;
const DESCARTAVEIS=["mailinator.com","tempmail.com","temp-mail.org","10minutemail.com","guerrillamail.com","yopmail.com","getnada.com","maildrop.cc","trashmail.com","1secmail.com","mailsac.com","moakt.com","temp-mail.io","fakemail.net"];
export function emailDescartavel(e){const d=String(e||"").trim().toLowerCase().split("@").pop()||"";return DESCARTAVEIS.includes(d)||/(temp-?mail|disposable|fake-?mail|trash-?mail|throwaway|mailinator|yopmail)/.test(d);}
export function limitePlano(a,hoje){
  if(!a) return 5;
  if(a.plano==="dono"||a.plano==="piloto") return 5;
  const trial=a.inicio_degustacao && hoje < addDias(a.inicio_degustacao,7) && !a.assinatura_ativa_ate;
  if(trial) return 5; /* degustacao libera equipe completa; plano escolhe ao pagar */
  return [1,3,5].includes(Number(a.limite_vendedores))?Number(a.limite_vendedores):1;
}
function addDias(iso,d){const x=new Date(iso+"T12:00:00Z");x.setUTCDate(x.getUTCDate()+d);return x.toISOString().slice(0,10);}
function hojeSP(){return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
function env(n){try{return globalThis.Deno?.env.get(n)||"";}catch{return globalThis.process?.env?.[n]||"";}}
const CORS={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"authorization, apikey, content-type"};
function json(s,b){return new Response(JSON.stringify(b),{status:s,headers:{"content-type":"application/json; charset=utf-8",...CORS}});}
function recusa(s,e,m){return json(s,{ok:false,erro:e,mensagem:m});}
async function sha(t){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(t));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function sb(base,key,path,init={}){return fetch(base.replace(/\/+$/,"")+path,{...init,headers:{apikey:key,Authorization:"Bearer "+key,"content-type":"application/json",...(init.headers||{})}});}
async function rows(base,key,path){const r=await sb(base,key,path);if(!r.ok)throw new Error("banco "+r.status);return await r.json().catch(()=>[]);}
export async function handler(req){
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});
  if(req.method!=="POST")return recusa(405,"metodo","Pedido não aceito.");
  const base=env("SUPABASE_URL"),key=env("SUPABASE_SERVICE_ROLE_KEY");
  if(!base||!key)return recusa(500,"servidor-sem-config","Equipe ainda não liberada. Fale pelo WhatsApp.");
  const auth=req.headers.get("authorization")||"";
  if(!/^Bearer\s+\S+$/i.test(auth))return recusa(401,"sessao-invalida","Entre na sua conta.");
  const ur=await fetch(base.replace(/\/+$/,"")+"/auth/v1/user",{headers:{apikey:key,Authorization:auth}}).catch(()=>null);
  if(!ur||!ur.ok)return recusa(401,"sessao-invalida","Sua sessão expirou. Entre de novo.");
  const user=await ur.json().catch(()=>null);const uid=user?.id||"";const email=String(user?.email||"").trim().toLowerCase();
  if(!UUID_RE.test(uid))return recusa(401,"sessao-invalida","Sua sessão expirou. Entre de novo.");
  const corpo=await req.json().catch(()=>({}));const acao=String(corpo.acao||"listar");
  try{
    const minha=await rows(base,key,`/rest/v1/empresa_membros?membro_id=eq.${uid}&status=eq.ativo&select=*`);
    const souMembro=minha.find(m=>m.papel==="membro");
    if(acao==="aceitar"){
      const token=String(corpo.token||"");if(token.length<20)return recusa(422,"convite-invalido","Convite inválido ou expirado. Peça um novo ao dono da loja.");
      const hash=await sha(token);
      const convs=await rows(base,key,`/rest/v1/empresa_convites?token_hash=eq.${hash}&select=*`);
      const c=convs[0];
      if(!c||c.revogado_em||c.aceito_em||new Date(c.expira_em)<new Date())return recusa(422,"convite-invalido","Convite inválido, revogado ou expirado. Peça um novo ao dono da loja.");
      if(String(c.email).toLowerCase()!==email)return recusa(403,"convite-outro-email","Este convite foi feito para outro e-mail. Entre com o e-mail convidado.");
      if(souMembro&&souMembro.owner_id!==c.owner_id)return recusa(409,"ja-em-equipe","Você já faz parte de outra equipe. Saia dela antes de entrar nesta.");
      const membros=await rows(base,key,`/rest/v1/empresa_membros?owner_id=eq.${c.owner_id}&status=eq.ativo&select=*`);
      const ass=(await rows(base,key,`/rest/v1/assinaturas?owner_id=eq.${c.owner_id}&select=*`))[0];
      const pessoas=new Set(membros.filter(m=>m.papel==="membro").map(m=>m.membro_id));
      if(1+pessoas.size>=limitePlano(ass,hojeSP())&&!pessoas.has(uid))
        return recusa(409,"limite-plano","A equipe já está no limite do plano. Fale com o dono da loja para trocar de plano.");
      /* Rodada 74: equipe por loja; o convite carrega a loja. */
      const lojaConvite=String(c.loja_id||"todas");
      let r=await sb(base,key,"/rest/v1/empresa_membros?on_conflict=owner_id,membro_id,loja_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify({owner_id:c.owner_id,membro_id:uid,email,papel:"membro",status:"ativo",removido_em:null,loja_id:lojaConvite})});
      if(!r.ok)throw new Error("membro "+r.status);
      await sb(base,key,`/rest/v1/empresa_convites?id=eq.${c.id}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({aceito_em:new Date().toISOString(),aceito_por:uid})});
      return json(200,{ok:true,owner_id:c.owner_id,papel:"membro",loja_id:lojaConvite,mensagem:"Você entrou na equipe. Já vê o catálogo, os clientes e os pedidos da loja em que foi incluído."});
    }
    if(acao==="sair"){
      if(!souMembro)return json(200,{ok:true,mensagem:"Você não faz parte de uma equipe."});
      await sb(base,key,`/rest/v1/empresa_membros?membro_id=eq.${uid}&status=eq.ativo`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"removido",removido_em:new Date().toISOString()})});
      return json(200,{ok:true,mensagem:"Você saiu da equipe. Os dados da loja continuam com o dono."});
    }
    /* dono daqui para baixo */
    const ownerId=souMembro?souMembro.owner_id:uid;
    const membros=await rows(base,key,`/rest/v1/empresa_membros?owner_id=eq.${ownerId}&select=*&order=criado_em.asc`);
    const ass=(await rows(base,key,`/rest/v1/assinaturas?owner_id=eq.${ownerId}&select=*`))[0]||null;
    const limite=limitePlano(ass,hojeSP());
    const ativos=membros.filter(m=>m.status==="ativo"&&m.papel==="membro");
    const pessoasAtivas=new Set(ativos.map(m=>m.membro_id));
    if(acao==="listar"){
      const convites=souMembro?[]:await rows(base,key,`/rest/v1/empresa_convites?owner_id=eq.${uid}&aceito_em=is.null&revogado_em=is.null&select=id,email,expira_em,criado_em&order=criado_em.desc`);
      return json(200,{ok:true,owner_id:ownerId,papel:souMembro?"membro":"dono",limite_vendedores:limite,
        plano_assinatura:ass?.plano_assinatura||"individual",membros:ativos.map(m=>({membro_id:m.membro_id,email:m.email,criado_em:m.criado_em,loja_id:m.loja_id||"todas"})),
        convites:convites.filter(c=>new Date(c.expira_em)>new Date())});
    }
    if(souMembro)return recusa(403,"membro-nao-dono","Só o dono da loja convida, remove pessoas e mexe na assinatura.");
    if(acao==="convidar"){
      const alvo=String(corpo.email||"").trim().toLowerCase();
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alvo))return recusa(422,"email-invalido","Digite um e-mail válido para convidar.");
      if(emailDescartavel(alvo))return recusa(422,"email-descartavel","Use um e-mail de verdade da pessoa da equipe, não e-mail temporário.");
      if(alvo===email)return recusa(422,"proprio-email","Você já é o dono da loja.");
      /* Rodada 74: convite vale para a loja ativa do dono (ou 'todas'
         no formato antigo). Mesma pessoa pode entrar em outra loja
         sem gastar vaga nova. */
      const lojaId=String(corpo.loja_id||"todas");
      if(lojaId!=="todas"&&lojaId!=="principal"&&!/^[0-9a-f-]{36}$/i.test(lojaId))return recusa(422,"loja-invalida","Loja não encontrada.");
      if(lojaId!=="todas"&&lojaId!=="principal"){
        const lj=await rows(base,key,`/rest/v1/lojas?owner_id=eq.${uid}&id=eq.${encodeURIComponent(lojaId)}&arquivada_em=is.null&excluida_em=is.null&select=id`);
        if(!lj.length)return recusa(422,"loja-invalida","Loja não encontrada, arquivada ou excluída.");
      }
      if(ativos.some(m=>String(m.email).toLowerCase()===alvo&&(String(m.loja_id||"todas")==="todas"||String(m.loja_id||"todas")===lojaId)))return recusa(409,"ja-membro","Essa pessoa já faz parte da equipe desta loja.");
      const jaPessoa=ativos.some(m=>String(m.email).toLowerCase()===alvo);
      if(!jaPessoa&&1+pessoasAtivas.size>=limite)return recusa(409,"limite-plano",`Seu plano permite até ${limite} pessoa(s). Troque de plano para convidar mais gente, ou fale no WhatsApp para mais de 5.`);
      const token=[...crypto.getRandomValues(new Uint8Array(24))].map(b=>b.toString(16).padStart(2,"0")).join("");
      const expira=new Date(Date.now()+7*864e5).toISOString();
      const r=await sb(base,key,"/rest/v1/empresa_convites",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({owner_id:uid,email:alvo,token_hash:await sha(token),expira_em:expira,loja_id:lojaId})});
      if(!r.ok)throw new Error("convite "+r.status);
      return json(200,{ok:true,email:alvo,token,expira_em:expira,link:"https://smartinsert.com.br/?convite="+token,mensagem:"Convite criado. Envie o link para a pessoa; vale por 7 dias e só para esse e-mail."});
    }
    if(acao==="remover"){
      const alvo=String(corpo.membro_id||"");
      if(!UUID_RE.test(alvo))return recusa(422,"membro-invalido","Pessoa não encontrada na equipe.");
      await sb(base,key,`/rest/v1/empresa_membros?owner_id=eq.${uid}&membro_id=eq.${alvo}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"removido",removido_em:new Date().toISOString()})});
      return json(200,{ok:true,mensagem:"Pessoa removida. Ela perde o acesso aos dados da loja; nada foi apagado."});
    }
    if(acao==="revogar"){
      const id=String(corpo.convite_id||"");
      await sb(base,key,`/rest/v1/empresa_convites?id=eq.${encodeURIComponent(id)}&owner_id=eq.${uid}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({revogado_em:new Date().toISOString()})});
      return json(200,{ok:true,mensagem:"Convite revogado."});
    }
    return recusa(422,"acao-invalida","Pedido não aceito.");
  }catch(e){console.error("equipe",e?.message||e);return recusa(502,"falha-transitoria","Não foi possível agora. Tente de novo em alguns minutos.");}
}
if(typeof Deno!=="undefined"&&import.meta.main)Deno.serve(handler);
