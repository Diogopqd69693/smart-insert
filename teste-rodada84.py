#!/usr/bin/env python3
"""Rodada 84 — duplicados: trava na adição e limpeza revisada."""
import sys, json, base64
sys.path.insert(0,'/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL='file:///home/hatch/workspace/smart-insert/index.html'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
fails=[];total=0
def check(n,c,x=''):
 global total;total+=1;print(('PASS' if c else 'FAIL'),n,str(x)[:240],flush=True)
 if not c:fails.append(n)
seed={'products':[
 {'id':'x60','nome':'BAND ISOP BD01 LL 15X15X2 C/400','embalagem':'C/400','foto':'https://exemplo.com/band.jpg'},
 {'id':'x590','nome':'BAND ISOP BD01 LL 15X15X2 C/400','embalagem':'400un','foto':'https://exemplo.com/band.jpg'},
 {'id':'x1','nome':'Fermento seco','embalagem':'500g','foto':'https://exemplo.com/fermento.jpg','categoria':'Fermentos'},
 {'id':'x2','nome':'Fermento seco','embalagem':'1kg','foto':''},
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

 v=pg.evaluate("""()=>({chave:window.__si.produtoChave('BAND X C/400','C/400')===window.__si.produtoChave('band x c 400','400 un'),
   grupos:window.__si.gruposDuplicados().map(g=>g.tipo+':'+g.itens.map(p=>p.id).join(',')),
   dupFoto:window.__si.produtoDuplicadoDe('Outro nome','2kg',['https://exemplo.com/fermento.jpg'])?.motivo,
   distinto:window.__si.produtoDuplicadoDe('Fermento seco','2kg',[])})""")
 check('chave canônica C/400=400un; grupos forte+foto; mesma foto detecta; embalagem distinta não é duplicado',
   v['chave'] and 'forte:x60,x590' in v['grupos'] and any(g.startswith('foto:') for g in v['grupos']) and v['dupFoto']=='mesma foto de' and v['distinto'] is None,v)

 # manual novo duplicado por nome
 pg.evaluate("()=>window.__si.navigate('catalogo')");pg.wait_for_timeout(400)
 pg.click('[data-action="open-product-modal"]');pg.wait_for_timeout(300)
 pg.fill('#m-product-name','fermento seco');pg.fill('#m-product-emb','500G')
 pg.click('[data-action="save-product"]');pg.wait_for_timeout(400)
 v=pg.evaluate("()=>({n:window.__si.db.products.length,toast:document.querySelector('.toast')?.textContent||'',modal:!!document.getElementById('m-product-name')})")
 check('manual duplicado ignorado com aviso e modal aberto',v['n']==5 and 'ignorado' in v['toast'] and v['modal'],v)
 # manual novo de verdade entra
 pg.fill('#m-product-name','Recheio de morango');pg.fill('#m-product-emb','4,5kg')
 pg.click('[data-action="save-product"]');pg.wait_for_timeout(400)
 v=pg.evaluate("()=>window.__si.db.products.length")
 check('manual novo entra normalmente',v==6,v)
 # editar produto ja duplicado nao trava
 pg.evaluate("()=>{document.querySelector('.product-image[data-id=\"x590\"]').click()}");pg.wait_for_timeout(300)
 pg.fill('#m-product-categoria','Embalagens')
 pg.click('[data-action="save-product"]');pg.wait_for_timeout(400)
 v=pg.evaluate("()=>({cat:window.__si.db.products.find(p=>p.id==='x590')?.categoria,modal:!!document.getElementById('m-product-name')})")
 check('editar já duplicado não trava',v['cat']=='Embalagens' and not v['modal'],v)

 # importacao: nome+emb equivalente e repetido na lista
 pg.evaluate("()=>{document.querySelectorAll('details').forEach(d=>d.open=true);document.getElementById('import-products-text').value='BAND ISOP BD01 LL 15X15X2 C/400; 400 un\\nProduto Novo Teste; 1kg\\nProduto Novo Teste; 1kg\\nFermento seco'}")
 pg.click('[data-action="import-products"]');pg.wait_for_timeout(400)
 v=pg.evaluate("()=>document.getElementById('import-preview').textContent")
 check('prévia marca já existe e repetido', 'já existe' in v.lower() and 'repetido na própria lista' in v,v[:200])
 pg.click('[data-action="confirm-import-products"]');pg.wait_for_timeout(400)
 v=pg.evaluate("()=>({n:window.__si.db.products.length,novos:window.__si.db.products.filter(p=>p.nome==='Produto Novo Teste').length,toast:document.querySelector('.toast')?.textContent||''})")
 check('importação adiciona 1 e ignora duplicados com aviso',v['novos']==1 and v['n']==7 and 'ignorado' in v['toast'],v)

 # colagem repetida
 v=pg.evaluate("()=>window.__si.parsePaste('Fermento seco - R$ 10,00\\nFermento seco - R$ 10,00')")
 check('colagem repetida ignorada com aviso',len(v['items'])==1 and any('repetida ignorada' in w for w in v['warnings']),v)

 # limpeza: grupo forte marcado, foto desmarcado
 pg.evaluate("()=>window.__si.renderDuplicados()");pg.wait_for_timeout(300)
 v=pg.evaluate("""()=>[...document.querySelectorAll('#duplicados-lista .import-row')].map(r=>({txt:r.textContent.slice(0,60),checked:[...r.querySelectorAll('.dup-item-check')].some(c=>c.checked)}))""")
 check('revisão: forte marcado, foto desmarcado',any(x['checked'] for x in v) and any(not x['checked'] for x in v),v)
 pg.click('[data-action="limpar-duplicados"]');pg.wait_for_timeout(500)
 v=pg.evaluate("""()=>({ids:window.__si.db.products.map(p=>p.id),removed:window.__si.db.removedCustomProducts.map(x=>x.id),
   lista:window.__si.db.catalogos[0].itens,promo:window.__si.db.promocoes[0].itens,preco:window.__si.db.lastPrices,
   cotacao:window.__si.db.cotacoes[0].itens[0].id,toast:document.querySelector('.toast')?.textContent||''})""")
 check('limpeza remove extra, remapeia lista/promoção, preserva preço e histórico',
   'x60' not in v['ids'] and 'x590' in v['ids'] and 'x60' in v['removed'] and v['lista']==['x590','x1']
   and len(v['promo'])==1 and v['preco'].get('x590')==12.5 and v['cotacao']=='x590' and 'removido' in v['toast'],v)
 check('grupo de foto continua para revisão (x3 fica)','x3' in v['ids'],v['ids'])

 # fluxo comum: adicionar a cotacao e busca do cliente
 pg.evaluate("()=>window.__si.navigate('catalogo')");pg.wait_for_timeout(300)
 pg.click('[data-action="add-to-draft"][data-id="x1"]');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>window.__si.draft.itens.map(i=>i.id)")
 check('fluxo comum: adicionar à cotação funciona','x1' in v,v)
 pg.screenshot(path='/tmp/rodada84.png')
 check('sem erros JS',not erros,erros)
 b.close()
print(f'{total-len(fails)}/{total} PASS');sys.exit(1 if fails else 0)
