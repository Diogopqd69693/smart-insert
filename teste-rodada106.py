#!/usr/bin/env python3
"""Rodada 106: busca destacada no seletor Tenho similar.
Diogo: lista abre rápido, mas sem busca fica extensa item a item.
recheja sugere recheio, morango completa o filtro, selecionado não se
perde ao filtrar, foco/teclado ficam, retorno sai com o similar."""
import sys, json, base64
sys.path.insert(0, '/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL = 'file:///home/hatch/workspace/smart-insert/app/index.html'
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
fails = []; total = 0
def check(n, c, x=''):
    global total; total += 1
    print(('PASS' if c else 'FAIL'), n, str(x)[:300], flush=True)
    if not c: fails.append(n)

produtos = [
 {'id':'r1','nome':'RECHEIO MORANGO FESTCREME','embalagem':'4,5KG','foto':'https://exemplo.com/r1.jpg','editado':True},
 {'id':'r2','nome':'RECHEIO CHOCOLATE FESTCREME','embalagem':'4,5KG','foto':'https://exemplo.com/r2.jpg','editado':True},
 {'id':'r3','nome':'RECHEIO MARACUJA FESTCREME','embalagem':'4,5KG','foto':'https://exemplo.com/r3.jpg','editado':True},
 {'id':'c1','nome':'COBERTURA MORANGO','embalagem':'1KG','foto':'https://exemplo.com/c1.jpg','editado':True},
 {'id':'f1','nome':'FERMENTO UNIFERM','embalagem':'500G','foto':'https://exemplo.com/f1.jpg','editado':True},
] + [{'id':f'x{i}','nome':f'PRODUTO TESTE {i:02d}','embalagem':'1UN','foto':'https://exemplo.com/x.jpg','editado':True} for i in range(60)]
seed = {'products':produtos,'clients':[],'cotacoes':[],'catalogos':[],'promocoes':[],'lastPrices':{},'itemModes':{},
 'removedCatalogIds':[],'removedCustomProducts':[],'excluidosDefinitivos':[],
 'settings':{'businessName':'Loja Fictícia','whatsapp':'5521999998888','tema':'azul','pedirCotacao':True,
  'pedirCotacaoCode':'ABC1234567','pagamentos':{'metodos':['pix'],'boletoDias':7,'descontoPix':0,'minAvista':0,'minPrazo':0},
  'usaServicos':False,'supabase':{'url':'','anonKey':''}}}
sol = {'id':'sol106','owner_id':'','loja_id':'principal','origem':'solicitacao','cliente':'Padaria Exemplo',
 'cliente_whatsapp':'5521988887777','status':'novo','total':0,
 'itens':[{'id':'fora1','indice':0,'nome':'Recheio de morango','embalagem':'','foto':'','marca':'Marca X',
           'foraCatalogo':True,'intencao':'comprar','decisao':'tenho','similar':None,'quantidade':2,
           'preco_unitario':None,'total':None}]}

with sync_playwright() as p:
    b = p.chromium.launch(); erros = []
    ctx = b.new_context(viewport={'width':390,'height':844})
    ctx.add_init_script("localStorage.setItem('smartInsert.v2',%s);localStorage.setItem('smartInsert.v2.pedidos',%s);localStorage.setItem('smartInsert.v2.localonly','1');"
                        % (json.dumps(json.dumps(seed)), json.dumps(json.dumps([sol]))))
    pg = ctx.new_page()
    pg.route('**/*', lambda r: r.fulfill(status=200, content_type='image/png', body=PNG) if r.request.resource_type == 'image' else r.continue_())
    pg.on('dialog', lambda d: d.accept()); pg.on('pageerror', lambda e: erros.append(str(e)))
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(900)
    pg.click('#tab-pedir-cotacao'); pg.wait_for_timeout(400)
    pg.click('[data-action="sol-painel"]'); pg.wait_for_timeout(500)
    pg.click('[data-action="draft-sol-decisao"][data-dec="similar"]'); pg.wait_for_timeout(400)
    busca = pg.query_selector('[data-input="draft-sol-similar-busca"]')
    check('busca destacada no topo do seletor, sem select extenso',
          busca is not None and pg.query_selector('select[data-change="draft-sol-similar"]') is None
          and 'Buscar produto similar' in pg.evaluate("()=>document.querySelector('.similar-picker').innerText"))
    box = busca.bounding_box()
    check('campo alto de celular (>=56px) e foco ao abrir similar',
          box and box['height'] >= 56 and pg.evaluate("()=>document.activeElement.dataset.input") == 'draft-sol-similar-busca', box)
    check('sem termo: contador do catálogo e lista limitada a 50',
          '65 produtos no catálogo' in pg.evaluate("()=>document.querySelector('.similar-count').textContent")
          and pg.evaluate("()=>document.querySelectorAll('.similar-opcao').length") == 50)
    # digitar de verdade, tecla a tecla: recheja -> sugestão recheio
    pg.type('[data-input="draft-sol-similar-busca"]', 'recheja', delay=40); pg.wait_for_timeout(300)
    lista = pg.evaluate("()=>document.querySelector('.similar-lista-wrap').innerText")
    check('recheja sugere recheio (Você quis dizer)',
          'Você quis dizer?' in lista and 'RECHEIO MORANGO FESTCREME' in lista, lista[:250])
    check('foco continua na busca enquanto filtra',
          pg.evaluate("()=>document.activeElement.dataset.input") == 'draft-sol-similar-busca'
          and busca.input_value() == 'recheja')
    # completar com morango: filtro perfeito
    busca.fill('recheio morango'); pg.wait_for_timeout(300)
    opcoes = pg.evaluate("()=>[...document.querySelectorAll('.similar-opcao')].map(o=>o.innerText)")
    check('recheio morango filtra para o produto certo',
          opcoes == ['RECHEIO MORANGO FESTCREME · 4,5KG'], opcoes)
    check('contador de encontrados', '1 produto encontrado' in pg.evaluate("()=>document.querySelector('.similar-count').textContent"))
    pg.screenshot(path='/home/hatch/workspace/smart-insert/auditoria-total/rodada106-busca-similar.png')
    pg.click('.similar-opcao'); pg.wait_for_timeout(400)
    pan = pg.evaluate("()=>document.querySelector('.similar-picker').innerText")
    check('escolhido visível no topo do seletor',
          'Similar escolhido: RECHEIO MORANGO FESTCREME' in pan and '✓ RECHEIO MORANGO FESTCREME' in pan, pan[:250])
    # filtrar outra coisa não perde o selecionado
    pg.fill('[data-input="draft-sol-similar-busca"]', 'fermento'); pg.wait_for_timeout(300)
    pan2 = pg.evaluate("()=>document.querySelector('.similar-picker').innerText")
    check('filtrar fermento não perde o similar escolhido',
          'FERMENTO UNIFERM' in pan2 and 'Similar escolhido: RECHEIO MORANGO FESTCREME' in pan2, pan2[:250])
    pg.click('[data-action="draft-sol-similar-limpar"]'); pg.wait_for_timeout(300)
    check('Limpar volta a lista e mantém escolhido marcado',
          pg.evaluate("()=>document.querySelector('[data-input=\"draft-sol-similar-busca\"]').value") == ''
          and 'Similar escolhido: RECHEIO MORANGO FESTCREME' in pg.evaluate("()=>document.querySelector('.similar-picker').innerText"))
    # sem resultado: aviso claro, escolhido continua
    pg.fill('[data-input="draft-sol-similar-busca"]', 'xyzinexistente'); pg.wait_for_timeout(300)
    pan3 = pg.evaluate("()=>document.querySelector('.similar-picker').innerText")
    check('sem resultado avisa e não apaga o escolhido',
          'Nenhum produto encontrado' in pan3 and 'Similar escolhido: RECHEIO MORANGO FESTCREME' in pan3, pan3[:250])
    check('sem rolagem horizontal a 390px',
          pg.evaluate("()=>document.documentElement.scrollWidth <= 390"))
    # fluxo comum: preço do similar e link de retorno
    preco = pg.query_selector('#draft-items input[data-change="draft-price"]')
    preco.fill('20'); preco.dispatch_event('change'); pg.wait_for_timeout(250)
    pg.click('#btn-gerar-link'); pg.wait_for_timeout(800)
    link = pg.evaluate("()=>document.querySelector('#generated-link').textContent")
    check('link de retorno gerado com similar buscado', '#cotacao=' in link, link[:120])
    pg.goto(link, wait_until='load'); pg.wait_for_timeout(900)
    cust = pg.evaluate("()=>document.querySelector('#customer-view').innerText")
    check('cliente vê sugestão do similar escolhido na busca',
          'Você pediu: Recheio de morango' in cust and 'Sugestão: RECHEIO MORANGO FESTCREME' in cust, cust[:400])
    check('sem erro de página', not erros, erros)
    b.close()
print(f"{total-len(fails)}/{total} PASS"); sys.exit(1 if fails else 0)
