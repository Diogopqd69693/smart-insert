#!/usr/bin/env python3
"""Rodada 82 — busca sempre visível na página do cliente."""
import sys, json, base64
sys.path.insert(0, '/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL='file:///home/hatch/workspace/smart-insert/index.html'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
fails=[];total=0
def check(n,c,x=''):
 global total;total+=1;print(('PASS' if c else 'FAIL'),n,str(x)[:200],flush=True)
 if not c:fails.append(n)
seed={'products':[],'clients':[],'cotacoes':[],'catalogos':[],'promocoes':[],'lastPrices':{},'itemModes':{},'removedCatalogIds':[],'removedCustomProducts':[],'settings':{'businessName':'Loja Fictícia','whatsapp':'5521999998888','tema':'azul','pagamentos':{'metodos':['pix'],'boletoDias':7,'descontoPix':0,'minAvista':0,'minPrazo':0},'usaServicos':False,'supabase':{'url':'','anonKey':''}}}
itens=[
 {'id':'1','nome':'Recheio de morango','embalagem':'4,5kg','foto':'','preco':50,'categoria':'Recheios'},
 {'id':'2','nome':'Fermento seco instantâneo','embalagem':'500g','foto':'','preco':20,'categoria':'Fermentos'},
 {'id':'3','nome':'Mistura para fermento natural','embalagem':'1kg','foto':'','preco':30,'categoria':'Fermentos'},
 {'id':'4','nome':'Açúcar refinado','embalagem':'1kg','foto':'','preco':5,'categoria':'Mercearia'},
 {'id':'5','nome':'Recheio forneável chocolate','embalagem':'1kg','foto':'','preco':40,'categoria':'Recheios'}]
with sync_playwright() as p:
 b=p.chromium.launch();ctx=b.new_context(viewport={'width':390,'height':844})
 ctx.add_init_script("localStorage.setItem('smartInsert.v2',JSON.stringify(%s));localStorage.setItem('smartInsert.v2.localonly','1');"%json.dumps(seed))
 pg=ctx.new_page();pg.route('**/*',lambda r:r.fulfill(status=200,content_type='image/png',body=PNG) if r.request.resource_type=='image' else r.continue_())
 erros=[];pg.on('pageerror',lambda e:erros.append(str(e)));pg.on('dialog',lambda d:d.accept())
 pg.goto(URL,wait_until='load');pg.wait_for_timeout(800)
 for modo in ['cotacao','catalogo','promocao']:
  pg.evaluate("""([modo,itens])=>{const d={modo:modo==='cotacao'?undefined:modo,cliente:'Cliente Teste',vendedor:'Loja Fictícia',whatsapp:'5521999998888',itens:JSON.parse(JSON.stringify(itens))};window.__si.showQuoteCustomer(d);}""",[modo,itens]);pg.wait_for_timeout(300)
  v=pg.evaluate("()=>({vis:!document.getElementById('cust-search-field').classList.contains('hidden'),n:document.querySelectorAll('.customer-item').length})")
  check(f'{modo}: busca visível com 5 itens',v['vis'] and v['n']==5,v)
 # fluxo cliente cotação
 pg.evaluate("""(itens)=>window.__si.showQuoteCustomer({cliente:'Cliente Teste',vendedor:'Loja Fictícia',whatsapp:'5521999998888',itens:JSON.parse(JSON.stringify(itens))})""",itens);pg.wait_for_timeout(300)
 pg.fill('#cust-search','fer');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>({nomes:[...document.querySelectorAll('.customer-item h3')].map(e=>e.textContent),count:document.getElementById('cust-search-count').textContent,clear:!document.getElementById('cust-search-clear').classList.contains('hidden')})")
 check('fer filtra e começa-primeiro',v['nomes']==['Fermento seco instantâneo','Mistura para fermento natural'] and '2 produtos' in v['count'] and v['clear'],v)
 pg.locator('.customer-item').first.locator('[data-action="qty"][data-delta="1"]').click();pg.wait_for_timeout(200)
 pg.fill('#cust-search','res');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>({nomes:[...document.querySelectorAll('.customer-item h3')].map(e=>e.textContent),count:document.getElementById('cust-search-count').textContent})")
 check('res acha recheios',len(v['nomes'])==2 and all('Recheio' in n for n in v['nomes']),v)
 pg.fill('#cust-search','acucar');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>[...document.querySelectorAll('.customer-item h3')].map(e=>e.textContent)")
 check('sem acento acha Açúcar',v==['Açúcar refinado'],v)
 pg.fill('#cust-search','fermento 500g');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>[...document.querySelectorAll('.customer-item h3')].map(e=>e.textContent)")
 check('termos juntos nome+embalagem',v==['Fermento seco instantâneo'],v)
 pg.fill('#cust-search','xyzzy');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>document.getElementById('cust-products').textContent")
 check('nada encontrado mensagem clara','Nenhum produto encontrado' in v and 'Limpar' in v,v)
 pg.click('#cust-search-clear');pg.wait_for_timeout(300)
 v=pg.evaluate("()=>({n:document.querySelectorAll('.customer-item').length,qty:document.getElementById('qty-1').value,search:document.getElementById('cust-search').value,total:document.getElementById('cust-total')?.textContent||document.body.textContent})")
 check('limpar volta tudo e mantém quantidade',v['n']==5 and v['qty']=='1' and v['search']=='',v)
 pg.screenshot(path='/tmp/rodada82-busca.png')
 check('sem erros JS',not erros,erros)
 b.close()
print(f'{total-len(fails)}/{total} PASS');sys.exit(1 if fails else 0)
