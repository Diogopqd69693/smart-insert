#!/usr/bin/env python3
"""Rodada 85 — duplicados: checkbox por produto, critério do vendedor."""
import sys, json, base64
sys.path.insert(0,'/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL='file:///home/hatch/workspace/smart-insert/index.html'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
fails=[];total=0
def check(n,c,x=''):
 global total;total+=1;print(('PASS' if c else 'FAIL'),n,str(x)[:260],flush=True)
 if not c:fails.append(n)
seed={'products':[
 {'id':'x60','nome':'BAND ISOP BD01 LL 15X15X2 C/400','embalagem':'C/400','foto':'https://exemplo.com/band.jpg'},
 {'id':'x590','nome':'BAND ISOP BD01 LL 15X15X2 C/400','embalagem':'400un','foto':'https://exemplo.com/band.jpg','categoria':'Embalagens','unidadesPorCaixa':400},
 {'id':'x1','nome':'Fermento seco','embalagem':'500g','foto':'https://exemplo.com/fermento.jpg','categoria':'Fermentos'},
 {'id':'x3','nome':'104.589 Fermento seco instantâneo','embalagem':'500g','foto':'https://exemplo.com/fermento.jpg'}],
 'clients':[],'cotacoes':[{'id':'q1','cliente':'Cliente','itens':[{'id':'x590','nome':'BAND ISOP','preco':10}],'url':'https://exemplo.com','criadoEm':'2026-12-01'}],
 'catalogos':[{'id':'l1','nome':'Padaria','itens':['x590','x1']}],
 'promocoes':[{'id':'p1','nome':'Promo','validade':'2027-01-01','itens':[{'id':'x590','preco':9.9},{'id':'x60','preco':10.5}]}],
 'lastPrices':{'x590':12.5},'itemModes':{},'removedCatalogIds':[],'removedCustomProducts':[],
 'settings':{'businessName':'Loja Fictícia','whatsapp':'5521999998888','tema':'azul','pagamentos':{'metodos':['pix'],'boletoDias':7,'descontoPix':0,'minAvista':0,'minPrazo':0},'usaServicos':False,'supabase':{'url':'','anonKey':''}}}
with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(viewport={'width':390,'height':844})
 ctx.add_init_script("localStorage.setItem('smartInsert.v2',JSON.stringify(%s));localStorage.setItem('smartInsert.v2.localonly','1');"%json.dumps(seed))
 pg=ctx.new_page();pg.route('**/*',lambda r:r.fulfill(status=200,content_type='image/png',body=PNG) if r.request.resource_type=='image' else r.continue_())
 erros=[];pg.on('pageerror',lambda e:erros.append(str(e)));pg.on('dialog',lambda d:d.accept())
 pg.goto(URL,wait_until='load');pg.wait_for_timeout(900)
 pg.evaluate("()=>{window.__si.navigate('catalogo');document.querySelectorAll('details').forEach(d=>d.open=true);window.__si.renderDuplicados()}");pg.wait_for_timeout(400)

 v=pg.evaluate("""()=>[...document.querySelectorAll('#duplicados-lista .dup-item-check')].map(c=>({id:c.dataset.id,grupo:c.dataset.grupo,checked:c.checked,rotulo:c.closest('label').textContent.trim().slice(0,40)}))""")
 check('checkbox ao lado de cada produto; forte extra marcado, completo fica, foto nada marcado',
   len(v)==4 and [x for x in v if x['id']=='x60'][0]['checked'] and not [x for x in v if x['id']=='x590'][0]['checked']
   and not [x for x in v if x['id']=='x1'][0]['checked'] and not [x for x in v if x['id']=='x3'][0]['checked'],v)
 v=pg.evaluate("()=>document.getElementById('duplicados-resumo').textContent")
 check('resumo inicial 1 sai, 3 ficam','1 produto' in v and '3 para ficar' in v,v)

 # tentar excluir todos do grupo forte: marca tambem o completo
 pg.click('.dup-item-check[data-id="x590"]');pg.wait_for_timeout(300)
 v=pg.evaluate("""()=>({x590:document.querySelector('.dup-item-check[data-id="x590"]').checked,
   x60:document.querySelector('.dup-item-check[data-id="x60"]').checked,
   toast:document.querySelector('.toast')?.textContent||''})""")
 check('excluir todos é impedido com aviso, pelo menos um fica',
   not v['x590'] and v['x60'] and 'precisa ficar' in v['toast'],v)

 # inverter: desmarca x60, marca x590 (o completo sai, o outro fica)
 pg.uncheck('.dup-item-check[data-id="x60"]');pg.wait_for_timeout(200)
 pg.check('.dup-item-check[data-id="x590"]');pg.wait_for_timeout(300)
 v=pg.evaluate("""()=>({x590:document.querySelector('.dup-item-check[data-id="x590"]').checked,
   x60:document.querySelector('.dup-item-check[data-id="x60"]').checked,
   resumo:document.getElementById('duplicados-resumo').textContent})""")
 check('inverter escolha funciona e resumo acompanha',v['x590'] and not v['x60'] and '1 produto' in v['resumo'],v)

 # limpar com a escolha invertida: x590 sai, x60 herda preco/categoria/unidades
 pg.click('[data-action="limpar-duplicados"]');pg.wait_for_timeout(500)
 v=pg.evaluate("""()=>{const keep=window.__si.db.products.find(p=>p.id==='x60');return {ids:window.__si.db.products.map(p=>p.id),
   removed:window.__si.db.removedCustomProducts.map(x=>x.id),lista:window.__si.db.catalogos[0].itens,
   promo:window.__si.db.promocoes[0].itens,preco:window.__si.db.lastPrices,cotacao:window.__si.db.cotacoes[0].itens[0].id,
   keep:{categoria:keep?.categoria,unidades:keep?.unidadesPorCaixa,foto:keep?.foto},
   toast:document.querySelector('.toast')?.textContent||''}}""")
 check('limpeza respeita inversão: x590 sai restaurável, x60 fica e herda preço/categoria/unidades',
   'x590' not in v['ids'] and 'x60' in v['ids'] and 'x590' in v['removed'] and v['lista']==['x60','x1']
   and len(v['promo'])==1 and v['preco'].get('x60')==12.5 and 'x590' not in v['preco']
   and v['keep']['categoria']=='Embalagens' and v['keep']['unidades']==400 and v['cotacao']=='x590',v)
 check('grupo de foto intocado (x1 e x3 ficam)','x1' in v['ids'] and 'x3' in v['ids'],v['ids'])

 # marcar no grupo de foto e limpar so um
 pg.evaluate("()=>{document.querySelectorAll('details').forEach(d=>d.open=true);window.__si.renderDuplicados()}");pg.wait_for_timeout(300)
 pg.check('.dup-item-check[data-id="x3"]');pg.wait_for_timeout(200)
 v=pg.evaluate("()=>document.getElementById('duplicados-resumo').textContent")
 check('resumo grupo foto 1 sai 1 fica','1 produto' in v and '1 para ficar' in v,v)
 pg.click('[data-action="limpar-duplicados"]');pg.wait_for_timeout(500)
 v=pg.evaluate("()=>window.__si.db.products.map(p=>p.id)")
 check('limpeza foto remove só o marcado','x3' not in v and 'x1' in v and 'x60' in v,v)

 # fluxo comum
 pg.evaluate("()=>window.__si.navigate('catalogo')");pg.wait_for_timeout(300)
 pg.click('[data-action="add-to-draft"][data-id="x1"]');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>window.__si.draft.itens.map(i=>i.id)")
 check('fluxo comum: adicionar à cotação','x1' in v,v)
 pg.screenshot(path='workspace/smart-insert/auditoria-total/rodada85-duplicados-checkbox.png')
 check('sem erros JS',not erros,erros)
 b.close()
print(f'{total-len(fails)}/{total} PASS');sys.exit(1 if fails else 0)
