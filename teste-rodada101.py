#!/usr/bin/env python3
"""Rodada 101: aba Pedidos nao alimentava (so um pedido la).
Causa: saveOrderRecord fire-and-forget + location WhatsApp na hora;
pagina morre no celular antes do insert. Agora aguarda guardar com
repeticao antes do WhatsApp; com preco link_codigo nunca cai (trava);
falha final avisa na mensagem. Vendedor ve na aba Pedidos."""
import sys, json, base64, time, urllib.parse
sys.path.insert(0, '/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL='file:///home/hatch/workspace/smart-insert/app/index.html'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
OWNER='22222222-2222-4222-8222-222222222222'; REF='abcdefghijklmnopqrst'
fails=[]; total=0
def check(n,c,x=''):
    global total; total+=1; print(('PASS' if c else 'FAIL'),n,str(x)[:300],flush=True)
    if not c: fails.append(n)
seed={'products':[{'id':'p1','nome':'Fermento Teste','embalagem':'500g','foto':'https://exemplo.com/f.jpg','editado':True}],
 'clients':[],'cotacoes':[],'catalogos':[],'promocoes':[],'lastPrices':{},'itemModes':{},
 'removedCatalogIds':[],'removedCustomProducts':[],'excluidosDefinitivos':[],
 'settings':{'businessName':'Loja Fictícia','whatsapp':'5521999998888','tema':'azul','pedirCotacao':True,'pedirCotacaoCode':'ABC1234567',
 'pagamentos':{'metodos':['pix'],'boletoDias':7,'descontoPix':0,'minAvista':0,'minPrazo':0},'usaServicos':False,
 'supabase':{'url':'https://'+REF+'.supabase.co','anonKey':'anon-ficticia'}}}
session={'access_token':'token-ficticio','refresh_token':'refresh-ficticio','expires_at':int(time.time()*1000)+3600000,'user':{'id':OWNER,'email':'vendedor@exemplo.com'}}
lojas={'uid':OWNER,'ownerId':OWNER,'servidorOk':True,'ativaId':'principal','lojas':[{'id':'principal','nome':'Loja Fictícia','principal':True,'arquivadaEm':None}]}
INIT=("localStorage.setItem('smartInsert.v2',%s);localStorage.setItem('smartInsert.v2.session',%s);"
 "localStorage.setItem('smartInsert.v2.owner',%s);localStorage.setItem('smartInsert.v2.lojas',%s);"
 "localStorage.setItem('smartInsert.v2.pedidos','[]');localStorage.setItem('smartInsert.v2.lastSync',String(Date.now()));"
 "localStorage.setItem('smartInsert.v2.lojaLocal',%s);")%(json.dumps(json.dumps(seed)),json.dumps(json.dumps(session)),json.dumps(OWNER),json.dumps(json.dumps(lojas)),json.dumps(OWNER+'|principal'))
payload={'v':2,'c':'Padaria Exemplo','d':'2026-12-29','s':'Loja Fictícia','w':'5521999998888','pu':1,
 'itens':[{'id':'p1','n':'Fermento Teste','e':'500g','f':'https://exemplo.com/f.jpg','p':1000}],
 'ret':[{'tipo':'tenho','indice':0,'original':'Fermento Teste','qtd':2,'intencao':'comprar'}],
 'pg':{'m':'pix'},'o':OWNER,'k':'anon-ficticia','u':REF}
order={'id':'33333333-3333-4333-8333-333333333333','owner_id':OWNER,'loja_id':'principal','origem':'link','status':'novo',
 'cliente':'Padaria Exemplo','cliente_whatsapp':'','total':20,'pagamento':'pix','criado_em':'2026-12-29T12:00:00Z',
 'itens':[{'id':'p1','indice':0,'nome':'Fermento Teste','quantidade':2,'preco_base':10,'preco_unitario':10,'total':20}]}

def cliente(b, statuses):
    ctx=b.new_context(viewport={'width':390,'height':844}); wa=[]; inserts=[]; ordem=[]
    def handle(route):
        req=route.request; u=req.url
        if 'wa.me' in u: wa.append(u); ordem.append('wa'); route.fulfill(status=200,content_type='text/html',body='<html>ok</html>'); return
        if req.resource_type=='image': route.fulfill(status=200,content_type='image/png',body=PNG); return
        if 'rpc/get_link_curto' in u:
            route.fulfill(status=200,content_type='application/json',body=json.dumps({'tipo':'cotacao','payload':payload,'loja_id':'principal'})); return
        if 'supabase.co' in u and req.method=='POST':
            st=statuses[min(len(inserts),len(statuses)-1)]
            inserts.append((dict(req.headers),json.loads(req.post_data or '{}'))); ordem.append('insert'+str(st))
            route.fulfill(status=st,content_type='application/json',body=json.dumps({'message':'recusado'}) if st>=400 else '{}'); return
        route.continue_()
    pg=ctx.new_page(); pg.route('**/*',handle); pg.on('dialog',lambda d:d.accept())
    pg.goto(URL+'?s=RET1234567',wait_until='load'); pg.wait_for_timeout(900)
    pg.click('#btn-send-order'); pg.wait_for_timeout(3500)
    texto=urllib.parse.unquote(wa[0]) if wa else ''
    ctx.close(); return texto,inserts,ordem

with sync_playwright() as p:
    b=p.chromium.launch(); erros=[]
    texto,inserts,ordem=cliente(b,[400,201])
    check('A insert falhou, repetiu e WhatsApp so depois de guardar',
          ordem==['insert400','insert201','wa'] and 'Registro no painel' not in texto, ordem)
    seq=[(i[1].get('link_codigo'),bool(i[0].get('authorization')),i[1].get('origem'),i[1].get('total')) for i in inserts]
    check('A com preco link_codigo preservado nas variantes, total fotografado',
          seq==[('RET1234567',True,'link',20),('RET1234567',False,'link',20)],seq)
    texto,inserts,ordem=cliente(b,[400,400])
    check('B falha final avisa na mensagem, sem fingir registro',
          ordem==['insert400','insert400','wa'] and 'Registro no painel: não confirmou' in texto, ordem)
    # vendedor abre aba Pedidos e ve o pedido puxado
    ctx=b.new_context(viewport={'width':390,'height':844}); ctx.add_init_script(INIT)
    def handle_seller(route):
        req=route.request; u=req.url
        if req.resource_type=='image': route.fulfill(status=200,content_type='image/png',body=PNG); return
        if 'supabase.co' in u:
            if '/rest/v1/lojas' in u:
                route.fulfill(status=200,content_type='application/json',body=json.dumps([{'id':'principal','owner_id':OWNER,'nome':'Loja Fictícia','principal':True,'arquivada_em':None,'excluida_em':None}])); return
            if '/rest/v1/configuracoes' in u:
                route.fulfill(status=200,content_type='application/json',body=json.dumps([{'owner_id':OWNER,'loja_id':'principal','business_name':'Loja Fictícia','whatsapp':'5521999998888','tema':'azul','listas':{'catalogos':[],'promocoes':[]},'servico':{'pedirCotacao':True,'pedirCotacaoCode':'ABC1234567'}}])); return
            if '/rest/v1/profiles' in u:
                route.fulfill(status=200,content_type='application/json',body=json.dumps([{'id':OWNER,'plano':'piloto','status':'ativo'}])); return
            if '/rest/v1/pedidos' in u and req.method=='GET':
                route.fulfill(status=200,content_type='application/json',body=json.dumps([order])); return
            route.fulfill(status=200,content_type='application/json',body='[]' if req.method=='GET' else '{}'); return
        route.continue_()
    pg=ctx.new_page(); pg.route('**/*',handle_seller); pg.on('dialog',lambda d:d.accept()); pg.on('pageerror',lambda e:erros.append(str(e)))
    pg.goto(URL,wait_until='load'); pg.wait_for_timeout(1200)
    pg.click('.tabs [data-page="pedidos"]'); pg.wait_for_timeout(1200)
    txt=pg.evaluate("()=>document.querySelector('#page-pedidos').innerText")
    check('C vendedor ve pedido confirmado na aba Pedidos',
          'Padaria Exemplo' in txt and 'Fermento Teste' in txt and '20' in txt, txt[:250])
    check('sem erro de pagina',not erros,erros)
    ctx.close(); b.close()
print(f"{total-len(fails)}/{total} PASS"); sys.exit(1 if fails else 0)
