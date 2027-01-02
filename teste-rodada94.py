#!/usr/bin/env python3
"""Rodada 94 — busca tolerante a erro, ligação e ordem."""
import sys, json, base64
sys.path.insert(0, '/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL='file:///home/hatch/workspace/smart-insert/app/index.html'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
fails=[];total=0
def check(n,c,x=''):
 global total;total+=1;print(('PASS' if c else 'FAIL'),n,str(x)[:250],flush=True)
 if not c:fails.append(n)
produtos=[
 {'id':'p1','nome':'Kolat Chips Morango','embalagem':'1,05kg','foto':'https://exemplo.com/k.jpg','categoria':'Coberturas','editado':True},
 {'id':'p2','nome':'Chantilly Chanty Mix','embalagem':'1L','foto':'https://exemplo.com/c.jpg','categoria':'Chantilly','editado':True},
 {'id':'p3','nome':'Fermento seco instantâneo','embalagem':'500g','foto':'https://exemplo.com/f.jpg','categoria':'Fermentos','editado':True},
 {'id':'p4','nome':'Açúcar refinado','embalagem':'1kg','foto':'https://exemplo.com/a.jpg','categoria':'Mercearia','editado':True},
 {'id':'p5','nome':'Recheio de morango','embalagem':'4,5kg','foto':'https://exemplo.com/r.jpg','categoria':'Recheios','editado':True},
 {'id':'p6','nome':'Mistura para fermento natural','embalagem':'1kg','foto':'https://exemplo.com/m.jpg','categoria':'Fermentos','editado':True},
 {'id':'p7','nome':'Chocolate ao leite','embalagem':'1kg','foto':'https://exemplo.com/ch.jpg','categoria':'Coberturas','editado':True}]
seed={'products':produtos,'clients':[],'cotacoes':[],'catalogos':[],'promocoes':[],'lastPrices':{},'itemModes':{},'removedCatalogIds':[],'removedCustomProducts':[],'excluidosDefinitivos':[],
'settings':{'businessName':'Loja Fictícia','whatsapp':'5521999998888','tema':'azul','pedirCotacao':True,'pedirCotacaoCode':'ABC1234567','pagamentos':{'metodos':['pix'],'boletoDias':7,'descontoPix':0,'minAvista':0,'minPrazo':0},'usaServicos':False,'supabase':{'url':'','anonKey':''}}}
itens=[dict(p,preco=10) for p in produtos]
with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(viewport={'width':390,'height':844})
 ctx.add_init_script("localStorage.setItem('smartInsert.v2',JSON.stringify(%s));localStorage.setItem('smartInsert.v2.pedidos','[]');localStorage.setItem('smartInsert.v2.localonly','1');"%json.dumps(seed))
 pg=ctx.new_page();pg.route('**/*',lambda r:r.fulfill(status=200,content_type='image/png',body=PNG) if r.request.resource_type=='image' else (r.fulfill(status=200,content_type='application/json',body='[]') if 'supabase.co' in r.request.url else r.continue_()))
 erros=[];pg.on('pageerror',lambda e:erros.append(str(e)))
 pg.goto(URL,wait_until='load');pg.wait_for_timeout(900)
 # cliente Pedir cotação
 pg.evaluate("""(itens)=>window.__si.showQuoteCustomer({modo:'catalogo',pedirCotacao:true,nome:'Pedir cotação',cliente:'',vendedor:'Loja Fictícia',whatsapp:'5521999998888',itens:JSON.parse(JSON.stringify(itens))})""",itens);pg.wait_for_timeout(400)
 def nomes():
  return pg.evaluate("()=>[...document.querySelectorAll('.customer-item h3')].map(e=>e.textContent)")
 def busca(q):
  pg.fill('#cust-search',q);pg.wait_for_timeout(300);return nomes()
 check('kolat exato primeiro',busca('kolat')[:1]==['Kolat Chips Morango'])
 v=busca('colat');cnt=pg.evaluate("()=>document.getElementById('cust-search-count').textContent");txt=pg.evaluate("()=>document.getElementById('cust-products').textContent")
 check('colat sugere Kolat com você quis dizer',v[:1]==['Kolat Chips Morango'] and 'Você quis dizer' in cnt and 'Você quis dizer um destes' in txt,(v,cnt))
 check('chantili acha Chantilly',busca('chantili')[:1]==['Chantilly Chanty Mix'])
 check('fermento de 500 ignora de e casa embalagem',busca('fermento de 500')==['Fermento seco instantâneo'],busca('fermento de 500'))
 check('acucar sem acento',busca('acucar')==['Açúcar refinado'])
 check('recheio morango',busca('recheio morango')==['Recheio de morango'])
 check('morango de recheio ordem trocada',busca('morango de recheio')==['Recheio de morango'])
 check('letras trocadas fermneto',busca('fermneto')[:1]==['Fermento seco instantâneo'],busca('fermneto'))
 check('res continua achando recheio','Recheio de morango' in busca('res'))
 # quantidade preservada filtrando e limpando
 busca('kolat');pg.locator('.customer-item').first.locator('[data-action="qty"][data-delta="1"]').click();pg.wait_for_timeout(200)
 busca('colat');v=pg.evaluate("()=>({q:document.getElementById('qty-0')?.value,clear:!document.getElementById('cust-search-clear').classList.contains('hidden')})")
 check('quantidade preservada na sugestão',v['q']=='1' and v['clear'],v)
 pg.click('#cust-search-clear');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>({n:document.querySelectorAll('.customer-item').length,q:document.getElementById('qty-0').value,s:document.getElementById('cust-search').value})")
 check('limpar volta tudo e mantém quantidade',v['n']==7 and v['q']=='1' and v['s']=='',v)
 check('nada parecido mensagem clara','Nenhum produto encontrado' in pg.evaluate("()=>{document.getElementById('cust-search').value='xyzzy';document.getElementById('cust-search').dispatchEvent(new Event('input',{bubbles:true}));return document.getElementById('cust-products').textContent}"))
 pg.screenshot(path='/home/hatch/workspace/smart-insert/auditoria-total/rodada94-busca-tolerante.png')
 # vendedor: catálogo
 pg.goto(URL,wait_until='load');pg.wait_for_timeout(900)
 pg.click('.tabs [data-page="catalogo"]');pg.wait_for_timeout(400)
 pg.fill('#catalog-search','colat');pg.wait_for_timeout(400)
 txt=pg.evaluate("()=>document.querySelector('#page-catalogo').innerText")
 check('busca vendedor catálogo tolerante','Kolat Chips Morango' in txt,txt[:250])
 pg.fill('#catalog-search','chantili');pg.wait_for_timeout(400)
 txt=pg.evaluate("()=>document.querySelector('#page-catalogo').innerText")
 check('busca vendedor chantili','Chantilly Chanty Mix' in txt,txt[:250])
 check('sem erro JS',not erros,erros)
 b.close()
print(f'{total-len(fails)}/{total} PASS');sys.exit(1 if fails else 0)
