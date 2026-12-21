// Equipe Rodadas 73/76: convidar/aceitar/remover/listar. Verify JWT LIGADO.
// Rodada 76 (decisao do Diogo, 21/12/2026): preco simples, sem planos
// Equipe/Empresa: R$ 59/mes (dono) + R$ 29/mes por funcionario
// adicional + R$ 29/mes por loja extra. Total derivado AQUI, nunca do
// cliente. Degustacao libera equipe completa (ate 5 pessoas no total);
// ao pagar vale a formula pelas pessoas/lojas ativas. Convidar exige
// confirmacao do dono com o novo total (tela mostra a conta linha a
// linha; servidor recusa convite de pessoa nova sem confirmacao_preco).
// Assinante pagante: o ajuste no Mercado Pago acontece ANTES de liberar
// o acesso do funcionario (no aceitar o convite); MP recusou = acesso
// nao libera e nada e fingido. Remover reduz a partir da proxima
// cobranca (PUT antes de remover; erro nao remove). Assinante antigo
// nos planos Equipe R$ 99/Empresa R$ 149 mantem o valor contratado
// (ninguem cobrado a mais sem aceite novo): pessoa alem das incluidas
// soma +R$ 29 sobre o valor antigo, com confirmacao; migrar para a
// formula so com aceite novo em criar-assinatura. Sem CPF: convite so
// por e-mail (nome opcional nao e coletado), minimizacao LGPD.
const ADMIN_UUID="0bff3b1a-5d08-436c-abed-ab961f274993";
const UUID_RE=/^[0-9a-f-]{36}$/i;
const MP_API="https://api.mercadopago.com";
export const PRECO_BASE_CENTAVOS=5900;
export const PRECO_ADICIONAL_CENTAVOS=2900;
export const MAX_PESSOAS=5;
const DESCARTAVEIS=["mailinator.com","tempmail.com","temp-mail.org","10minutemail.com","guerrillamail.com","yopmail.com","getnada.com","maildrop.cc","trashmail.com","1secmail.com","mailsac.com","moakt.com","temp-mail.io","fakemail.net"];
export function emailDescartavel(e){const d=String(e||"").trim().toLowerCase().split("@").pop()||"";return DESCARTAVEIS.includes(d)||/(temp-?mail|disposable|fake-?mail|trash-?mail|throwaway|mailinator|yopmail)/.test(d);}
/* Formula unica (Rodada 76). funcionarios = pessoas alem do dono. */
export function precoFormulaCentavos(funcionarios,lojasExtras){
  const f=Math.max(0,Math.min(MAX_PESSOAS-1,Math.floor(Number(funcionarios)||0)));
  const l=Math.max(0,Math.min(20,Math.floor(Number(lojasExtras)||0)));
  return PRECO_BASE_CENTAVOS+PRECO_ADICIONAL_CENTAVOS*(f+l);
}
/* Valor contratado de quem ja assinava nos planos antigos: mantem o
   valor antigo (com as pessoas incluidas nele) e so soma +R$ 29 por
   pessoa/loja alem do incluido. Formula para os demais. */
export function precoContratadoCentavos(ass,funcionarios,lojasExtras){
  const f=Math.max(0,Math.floor(Number(funcionarios)||0));
  const l=Math.max(0,Math.floor(Number(lojasExtras)||0));
  const codigo=ass&&ass.plano_assinatura;
  if(codigo==="equipe")return 9900+PRECO_ADICIONAL_CENTAVOS*(Math.max(0,f-2)+l);
  if(codigo==="empresa")return 14900+PRECO_ADICIONAL_CENTAVOS*(Math.max(0,f-4)+l);
  return precoFormulaCentavos(f,l);
}
export function limitePlano(a,hoje){
  /* Rodada 76: teto de 5 pessoas no total (degustacao e pagante);
     acima disso, falar no WhatsApp. Mantido o nome por compatibilidade. */
  return MAX_PESSOAS;
}
export function textoAceiteAdicional(totalCentavos){
  return "Aceito o novo total da assinatura do Smart Insert de R$ "+(totalCentavos/100)+",00 por mês (R$ 59,00 do dono, mais R$ 29,00 por mês por funcionário adicional e R$ 29,00 por mês por loja extra; assinante de plano antigo mantém o valor contratado e só soma R$ 29,00 por pessoa ou loja além das incluídas), a partir da próxima cobrança, com renovação automática no meio de pagamento autorizado, até cancelar. Remover funcionário, arquivar ou excluir loja extra tira R$ 29,00 por mês a partir da próxima cobrança. Posso cancelar a assinatura em um clique e continuo com acesso até o fim do período já pago; meus dados e os links já enviados não são apagados pelo cancelamento.";
}
function addDias(iso,d){const x=new Date(iso+"T12:00:00Z");x.setUTCDate(x.getUTCDate()+d);return x.toISOString().slice(0,10);}
function hojeSP(){return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
function env(n){try{const v=globalThis.Deno?.env.get(n);if(v)return v;}catch{}return globalThis.process?.env?.[n]||"";}
const CORS={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"authorization, apikey, content-type"};
function json(s,b){return new Response(JSON.stringify(b),{status:s,headers:{"content-type":"application/json; charset=utf-8",...CORS}});}
function recusa(s,e,m){return json(s,{ok:false,erro:e,mensagem:m});}
async function sha(t){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(t));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function sb(base,key,path,init={}){return fetch(base.replace(/\/+$/,"")+path,{...init,headers:{apikey:key,Authorization:"Bearer "+key,"content-type":"application/json",...(init.headers||{})}});}
async function rows(base,key,path){const r=await sb(base,key,path);if(!r.ok)throw new Error("banco "+r.status);return await r.json().catch(()=>[]);}
async function mpPutValor(token,preapprovalId,centavos){
  const r=await fetch(MP_API+"/preapproval/"+encodeURIComponent(preapprovalId),{
    method:"PUT",headers:{Authorization:"Bearer "+token,"content-type":"application/json"},
    body:JSON.stringify({reason:"Smart Insert",auto_recurring:{transaction_amount:centavos/100,currency_id:"BRL"}})});
  return r.ok;
}
function ehIsento(ass,perfil,uid){
  return uid.toLowerCase()===ADMIN_UUID||!ass||ass.plano==="dono"||ass.plano==="piloto"||
    (perfil&&(perfil.plano==="dono"||perfil.plano==="piloto"));
}
function temAssinaturaMp(ass,isento){
  return !isento&&ass&&ass.mp_preapproval_id&&["pending","authorized"].includes(String(ass.mp_status||""));
}
async function contarLojasExtras(base,key,ownerId,ass){
  try{
    const lj=await rows(base,key,`/rest/v1/lojas?owner_id=eq.${ownerId}&principal=eq.false&arquivada_em=is.null&excluida_em=is.null&select=id`);
    return Array.isArray(lj)?lj.length:0;
  }catch(e){return Math.max(0,Math.floor(Number(ass&&ass.lojas_extras)||0));}
}
async function registrarAceite(base,key,ownerId,ass,totalCentavos,funcionarios,lojasExtras){
  const doc="assinatura-smart-insert-adicional-v4";
  const hash=await sha(doc+"\n"+textoAceiteAdicional(totalCentavos));
  const r=await sb(base,key,"/rest/v1/aceites_assinatura",{method:"POST",headers:{Prefer:"return=minimal"},
    body:JSON.stringify({owner_id:ownerId,valor_centavos:totalCentavos,documento:doc,documento_hash:hash,
      plano_assinatura:(ass&&ass.plano_assinatura)||"formula",limite_vendedores:1+funcionarios,
      lojas_extras:lojasExtras,funcionarios_adicionais:funcionarios})});
  if(!r.ok)throw new Error("aceite "+r.status);
}
async function gravarAssinatura(base,key,ownerId,ass,funcionarios,lojasExtras,totalCentavos){
  const r=await sb(base,key,`/rest/v1/assinaturas?owner_id=eq.${ownerId}`,{method:"PATCH",headers:{Prefer:"return=minimal"},
    body:JSON.stringify({funcionarios_adicionais:funcionarios,lojas_extras:lojasExtras,
      limite_vendedores:1+funcionarios,valor_centavos:totalCentavos})});
  if(!r.ok)throw new Error("assinaturas "+r.status);
  if(ass){ass.funcionarios_adicionais=funcionarios;ass.lojas_extras=lojasExtras;ass.limite_vendedores=1+funcionarios;ass.valor_centavos=totalCentavos;}
}
export async function handler(req){
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});
  if(req.method!=="POST")return recusa(405,"metodo","Pedido não aceito.");
  const base=env("SUPABASE_URL"),key=env("SUPABASE_SERVICE_ROLE_KEY"),mpToken=env("MP_ACCESS_TOKEN");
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
      const ass=(await rows(base,key,`/rest/v1/assinaturas?owner_id=eq.${c.owner_id}&select=*`))[0]||null;
      const perfil=(await rows(base,key,`/rest/v1/profiles?id=eq.${c.owner_id}&select=id,plano`))[0]||null;
      const pessoas=new Set(membros.filter(m=>m.papel==="membro").map(m=>m.membro_id));
      const jaPessoa=pessoas.has(uid);
      if(!jaPessoa&&1+pessoas.size>=MAX_PESSOAS)
        return recusa(409,"limite-pessoas","A equipe já tem 5 pessoas. Fale com o dono da loja; para mais gente, é pelo WhatsApp do Smart Insert.");
      const lojaConvite=String(c.loja_id||"todas");
      const isento=ehIsento(ass,perfil,c.owner_id);
      const lojasExtras=await contarLojasExtras(base,key,c.owner_id,ass);
      const funcAntes=pessoas.size;
      const funcDepois=jaPessoa?funcAntes:funcAntes+1;
      const totalAntes=precoContratadoCentavos(ass,funcAntes,lojasExtras);
      const totalDepois=precoContratadoCentavos(ass,funcDepois,lojasExtras);
      /* Pagante: ajuste no MP ANTES de liberar o acesso. O dono ja
         confirmou o novo total ao convidar (aceite registrado la).
         MP recusou = acesso nao libera, convite continua valendo. */
      let ajustouMp=false;
      if(temAssinaturaMp(ass,isento)&&totalDepois!==totalAntes){
        if(ass.mp_status==="paused")return recusa(409,"assinatura-pausada","A assinatura da loja está pausada no Mercado Pago. Fale com o dono da loja antes de entrar.");
        if(!mpToken)return recusa(500,"servidor-sem-config","Não foi possível liberar seu acesso agora. Fale com o dono da loja.");
        ajustouMp=await mpPutValor(mpToken,ass.mp_preapproval_id,totalDepois);
        if(!ajustouMp)return recusa(502,"mercado-pago-indisponivel","Não foi possível atualizar a assinatura da loja agora, então seu acesso ainda não foi liberado. Tente de novo em alguns minutos ou fale com o dono da loja.");
      }
      try{
        const r=await sb(base,key,"/rest/v1/empresa_membros?on_conflict=owner_id,membro_id,loja_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify({owner_id:c.owner_id,membro_id:uid,email,papel:"membro",status:"ativo",removido_em:null,loja_id:lojaConvite})});
        if(!r.ok)throw new Error("membro "+r.status);
        await sb(base,key,`/rest/v1/empresa_convites?id=eq.${c.id}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({aceito_em:new Date().toISOString(),aceito_por:uid})});
        if(!isento&&ass)await gravarAssinatura(base,key,c.owner_id,ass,funcDepois,lojasExtras,totalDepois);
      }catch(e){
        if(ajustouMp&&mpToken)await mpPutValor(mpToken,ass.mp_preapproval_id,totalAntes).catch(()=>false);
        throw e;
      }
      return json(200,{ok:true,owner_id:c.owner_id,papel:"membro",loja_id:lojaConvite,
        funcionarios_adicionais:funcDepois,valor_centavos:isento?0:totalDepois,
        mensagem:"Você entrou na equipe. Já vê o catálogo, os clientes e os pedidos da loja em que foi incluído."});
    }
    if(acao==="sair"){
      if(!souMembro)return json(200,{ok:true,mensagem:"Você não faz parte de uma equipe."});
      const ownerId=souMembro.owner_id;
      await sb(base,key,`/rest/v1/empresa_membros?membro_id=eq.${uid}&status=eq.ativo`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"removido",removido_em:new Date().toISOString()})});
      /* Sair reduz o total do dono a partir da proxima cobranca.
         Melhor esforco: quem sai nunca fica preso por erro do MP;
         o proximo ajuste (convidar/remover/loja/assinar) recalcula. */
      try{
        const membros=await rows(base,key,`/rest/v1/empresa_membros?owner_id=eq.${ownerId}&status=eq.ativo&select=*`);
        const ass=(await rows(base,key,`/rest/v1/assinaturas?owner_id=eq.${ownerId}&select=*`))[0]||null;
        const perfil=(await rows(base,key,`/rest/v1/profiles?id=eq.${ownerId}&select=id,plano`))[0]||null;
        const isento=ehIsento(ass,perfil,ownerId);
        const func=new Set(membros.filter(m=>m.papel==="membro").map(m=>m.membro_id)).size;
        const lojasExtras=await contarLojasExtras(base,key,ownerId,ass);
        const total=precoContratadoCentavos(ass,func,lojasExtras);
        if(temAssinaturaMp(ass,isento)&&mpToken&&Number(ass.valor_centavos)!==total)
          await mpPutValor(mpToken,ass.mp_preapproval_id,total).catch(()=>false);
        if(!isento&&ass)await gravarAssinatura(base,key,ownerId,ass,func,lojasExtras,total);
      }catch(e){console.error("equipe sair ajuste",e?.message||e);}
      return json(200,{ok:true,mensagem:"Você saiu da equipe. Os dados da loja continuam com o dono."});
    }
    /* dono daqui para baixo */
    const ownerId=souMembro?souMembro.owner_id:uid;
    const membros=await rows(base,key,`/rest/v1/empresa_membros?owner_id=eq.${ownerId}&select=*&order=criado_em.asc`);
    const ass=(await rows(base,key,`/rest/v1/assinaturas?owner_id=eq.${ownerId}&select=*`))[0]||null;
    const perfil=(await rows(base,key,`/rest/v1/profiles?id=eq.${ownerId}&select=id,plano`))[0]||null;
    const isento=ehIsento(ass,perfil,ownerId);
    const ativos=membros.filter(m=>m.status==="ativo"&&m.papel==="membro");
    const pessoasAtivas=new Set(ativos.map(m=>m.membro_id));
    const funcionarios=pessoasAtivas.size;
    const lojasExtras=await contarLojasExtras(base,key,ownerId,ass);
    const emDegustacao=!isento&&ass&&ass.inicio_degustacao&&hojeSP()<addDias(ass.inicio_degustacao,7)&&!ass.assinatura_ativa_ate;
    const pagante=temAssinaturaMp(ass,isento);
    const totalAtual=precoContratadoCentavos(ass,funcionarios,lojasExtras);
    const totalComMaisUm=precoContratadoCentavos(ass,Math.min(MAX_PESSOAS-1,funcionarios+1),lojasExtras);
    if(acao==="listar"){
      const convites=souMembro?[]:await rows(base,key,`/rest/v1/empresa_convites?owner_id=eq.${uid}&aceito_em=is.null&revogado_em=is.null&select=id,email,expira_em,criado_em&order=criado_em.desc`);
      return json(200,{ok:true,owner_id:ownerId,papel:souMembro?"membro":"dono",
        limite_vendedores:MAX_PESSOAS,plano_assinatura:ass?.plano_assinatura||"formula",
        funcionarios_adicionais:funcionarios,lojas_extras:lojasExtras,
        pessoas_total:1+funcionarios,isento,em_degustacao:!!emDegustacao,pagante:!!pagante,
        valor_atual_centavos:isento?0:totalAtual,
        valor_com_mais_um_centavos:isento?0:totalComMaisUm,
        membros:ativos.map(m=>({membro_id:m.membro_id,email:m.email,criado_em:m.criado_em,loja_id:m.loja_id||"todas"})),
        convites:convites.filter(c=>new Date(c.expira_em)>new Date())});
    }
    if(souMembro)return recusa(403,"membro-nao-dono","Só o dono da loja convida, remove pessoas e mexe na assinatura.");
    if(acao==="convidar"){
      const alvo=String(corpo.email||"").trim().toLowerCase();
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alvo))return recusa(422,"email-invalido","Digite um e-mail válido para convidar.");
      if(emailDescartavel(alvo))return recusa(422,"email-descartavel","Use um e-mail de verdade da pessoa da equipe, não e-mail temporário.");
      if(alvo===email)return recusa(422,"proprio-email","Você já é o dono da loja.");
      const lojaId=String(corpo.loja_id||"todas");
      if(lojaId!=="todas"&&lojaId!=="principal"&&!/^[0-9a-f-]{36}$/i.test(lojaId))return recusa(422,"loja-invalida","Loja não encontrada.");
      if(lojaId!=="todas"&&lojaId!=="principal"){
        const lj=await rows(base,key,`/rest/v1/lojas?owner_id=eq.${uid}&id=eq.${encodeURIComponent(lojaId)}&arquivada_em=is.null&excluida_em=is.null&select=id`);
        if(!lj.length)return recusa(422,"loja-invalida","Loja não encontrada, arquivada ou excluída.");
      }
      if(ativos.some(m=>String(m.email).toLowerCase()===alvo&&(String(m.loja_id||"todas")==="todas"||String(m.loja_id||"todas")===lojaId)))return recusa(409,"ja-membro","Essa pessoa já faz parte da equipe desta loja.");
      const jaPessoa=ativos.some(m=>String(m.email).toLowerCase()===alvo);
      if(!jaPessoa&&1+funcionarios>=MAX_PESSOAS)return recusa(409,"limite-pessoas","A equipe já tem 5 pessoas. Para mais gente, fale no WhatsApp do Smart Insert.");
      /* Confirmacao do novo total antes de convidar pessoa nova:
         a tela mostra a conta linha a linha e o dono confirma.
         Sem confirmacao, nenhum convite e criado. */
      if(!jaPessoa&&corpo.confirmacao_preco!==true)
        return recusa(422,"confirmacao-preco","Confirme o novo total mensal antes de convidar: R$ "+(totalComMaisUm/100)+"/mês quando a pessoa entrar (R$ 59 do dono + R$ 29 por funcionário adicional + R$ 29 por loja extra).");
      if(!jaPessoa&&!isento&&ass&&totalComMaisUm>totalAtual)
        await registrarAceite(base,key,uid,ass,totalComMaisUm,funcionarios+1,lojasExtras);
      const token=[...crypto.getRandomValues(new Uint8Array(24))].map(b=>b.toString(16).padStart(2,"0")).join("");
      const expira=new Date(Date.now()+7*864e5).toISOString();
      const r=await sb(base,key,"/rest/v1/empresa_convites",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({owner_id:uid,email:alvo,token_hash:await sha(token),expira_em:expira,loja_id:lojaId})});
      if(!r.ok)throw new Error("convite "+r.status);
      return json(200,{ok:true,email:alvo,token,expira_em:expira,link:"https://smartinsert.com.br/?convite="+token,
        valor_atual_centavos:isento?0:totalAtual,
        valor_quando_entrar_centavos:isento?0:(jaPessoa?totalAtual:totalComMaisUm),
        mensagem:jaPessoa?"Convite criado para a pessoa entrar também nesta loja, sem custo novo. Vale por 7 dias e só para esse e-mail."
          :isento?"Convite criado. Sua conta não paga assinatura. Vale por 7 dias e só para esse e-mail."
          :emDegustacao?"Convite criado. Na degustação a equipe completa já usa; ao assinar, o total será R$ "+(totalComMaisUm/100)+"/mês. Vale por 7 dias e só para esse e-mail."
          :"Convite criado. Quando a pessoa entrar, sua assinatura passa a R$ "+(totalComMaisUm/100)+"/mês a partir da próxima cobrança. Vale por 7 dias e só para esse e-mail."});
    }
    if(acao==="remover"){
      const alvo=String(corpo.membro_id||"");
      if(!UUID_RE.test(alvo))return recusa(422,"membro-invalido","Pessoa não encontrada na equipe.");
      const eraAtivo=pessoasAtivas.has(alvo);
      const funcDepois=eraAtivo?funcionarios-1:funcionarios;
      const totalDepois=precoContratadoCentavos(ass,funcDepois,lojasExtras);
      /* Reducao no MP antes de remover: erro nao remove nem finge. */
      let ajustouMp=false;
      if(eraAtivo&&pagante&&totalDepois!==totalAtual){
        if(ass.mp_status==="paused")return recusa(409,"assinatura-pausada","Sua assinatura está pausada no Mercado Pago. Fale pelo WhatsApp antes de remover pessoas.");
        if(!mpToken)return recusa(500,"servidor-sem-config","Não foi possível atualizar a assinatura agora. Nada mudou; fale pelo WhatsApp.");
        ajustouMp=await mpPutValor(mpToken,ass.mp_preapproval_id,totalDepois);
        if(!ajustouMp)return recusa(502,"mercado-pago-indisponivel","Não foi possível atualizar o valor da assinatura agora. Nada mudou; tente de novo em alguns minutos.");
      }
      try{
        const r=await sb(base,key,`/rest/v1/empresa_membros?owner_id=eq.${uid}&membro_id=eq.${alvo}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"removido",removido_em:new Date().toISOString()})});
        if(!r.ok)throw new Error("remover "+r.status);
        if(eraAtivo&&!isento&&ass)await gravarAssinatura(base,key,uid,ass,funcDepois,lojasExtras,totalDepois);
      }catch(e){
        if(ajustouMp&&mpToken)await mpPutValor(mpToken,ass.mp_preapproval_id,totalAtual).catch(()=>false);
        throw e;
      }
      return json(200,{ok:true,funcionarios_adicionais:funcDepois,valor_centavos:isento?0:totalDepois,
        mensagem:!eraAtivo?"Pessoa removida. Ela perde o acesso aos dados da loja; nada foi apagado."
          :isento?"Pessoa removida. Ela perde o acesso aos dados da loja; nada foi apagado e sua conta não paga assinatura."
          :emDegustacao?"Pessoa removida. Ela perde o acesso aos dados da loja; nada foi apagado. Ao assinar, o total será R$ "+(totalDepois/100)+"/mês."
          :"Pessoa removida. Ela perde o acesso aos dados da loja; nada foi apagado. Sua assinatura passa a R$ "+(totalDepois/100)+"/mês a partir da próxima cobrança."});
    }
    if(acao==="revogar"){
      const id=String(corpo.convite_id||"");
      await sb(base,key,`/rest/v1/empresa_convites?id=eq.${encodeURIComponent(id)}&owner_id=eq.${uid}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({revogado_em:new Date().toISOString()})});
      return json(200,{ok:true,mensagem:"Convite revogado. Nada foi cobrado por ele."});
    }
    return recusa(422,"acao-invalida","Pedido não aceito.");
  }catch(e){console.error("equipe",e?.message||e);return recusa(502,"falha-transitoria","Não foi possível agora. Tente de novo em alguns minutos.");}
}
if(typeof Deno!=="undefined"&&import.meta.main)Deno.serve(handler);
