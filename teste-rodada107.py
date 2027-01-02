#!/usr/bin/env python3
"""Rodada 107 — Importação JSON de produtos: prévia, modal de confirmação
na página (sem confirm nativo), dedupe (existente,
excluído, repetido), sem foto, foto base64 sobe p/ bucket fotos, grava
só novos na loja atual, repetir não duplica, fluxo comum.
Conta fictícia logada com Supabase mockado nas rotas. Não publica."""
import sys, json, base64, hashlib, time
sys.path.insert(0, '/home/hatch/.local/lib/python3.12/site-packages')
from playwright.sync_api import sync_playwright
URL = 'file:///home/hatch/workspace/smart-insert/app/index.html'
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
# JPEG mínimo válido o bastante p/ blob image/jpeg (conteúdo não é decodificado no upload)
JPG = base64.b64decode('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==')
fails, total = [], 0
def check(n, c, x=''):
    global total; total += 1
    print(('PASS' if c else 'FAIL'), n, str(x)[:300], flush=True)
    if not c: fails.append(n)

UID = '11111111-2222-3333-4444-555555555555'
seed = {'products': [
    {'id': 'xexistente', 'nome': 'Açúcar refinado', 'embalagem': '1kg', 'foto': 'https://exemplo.com/acucar.png'},
    {'id': 'ion-7890000000001', 'nome': 'Produto já importado', 'embalagem': '500G', 'foto': ''}],
 'clients': [], 'cotacoes': [], 'catalogos': [], 'promocoes': [], 'lastPrices': {},
 'itemModes': {}, 'removedCatalogIds': [],
 'removedCustomProducts': [{'id': 'ion-7890000000002', 'nome': 'Produto excluído', 'embalagem': '1KG', 'foto': ''}],
 'excluidosDefinitivos': [],
 'settings': {'businessName': 'Loja Fictícia', 'whatsapp': '5521999998888', 'mensagem': '',
   'mensagemCatalogo': '', 'mensagemPromocao': '', 'logo': '', 'tema': 'azul',
   'pagamentos': {'metodos': ['pix'], 'boletoDias': 7, 'descontoPix': 0, 'minAvista': 0, 'minPrazo': 0},
   'usaServicos': False, 'agendamento': False, 'sinalPct': 0, 'observacaoCliente': '',
   'funcionamento': None, 'bloqueios': [],
   'supabase': {'url': 'https://pfhxigwxgggonjxtxfwe.supabase.co', 'anonKey': 'anon-ficticia'}}}
session = {'access_token': 'token-ficticio', 'refresh_token': 'refresh-ficticio',
           'expires_at': int(time.time() * 1000) + 3600000,
           'user': {'id': UID, 'email': 'ficticia@exemplo.com'}}

foto_b64 = base64.b64encode(JPG).decode()
foto_hash = hashlib.sha256(JPG).hexdigest()
chunk1 = {'itens': [
  {'codigo': '100.001', 'barcode': '7890000000011', 'nome': 'FERMENTO NOVO 500G', 'embalagem': '500G',
   'marca': 'MARCA X', 'fotoBase64': foto_b64, 'fotoMime': 'image/jpeg', 'fotoHash': foto_hash, 'preco': 18.9},
  {'codigo': '100.002', 'barcode': '7890000000012', 'nome': 'FARINHA SEM FOTO 5KG', 'embalagem': '5KG'},
  {'codigo': '100.003', 'barcode': '7890000000001', 'nome': 'Produto já importado', 'embalagem': '500G'},
  {'codigo': '100.004', 'barcode': '7890000000002', 'nome': 'Produto excluído', 'embalagem': '1KG'},
  {'codigo': '100.005', 'barcode': '7890000000013', 'nome': 'Açúcar refinado', 'embalagem': '1 kg'},
  {'codigo': '100.006', 'barcode': '7890000000014', 'nome': '', 'embalagem': '1KG'},
]}
chunk2 = {'itens': [
  {'codigo': '100.001', 'barcode': '7890000000011', 'nome': 'FERMENTO NOVO 500G', 'embalagem': '500G'},
  {'codigo': '100.007', 'barcode': '7890000000015', 'nome': 'CHOCOLATE NOVO 1KG', 'embalagem': '1KG',
   'unidadesPorCaixa': 12},
]}

gravados = {}   # local_id -> linha (só importação)
uploads = []
upload_headers = []
upload_status = [200]
public_status = [200]
posts = []
links = {}
servidor_produtos = [
  {'owner_id': UID, 'local_id': 'xexistente', 'catalogo_id': None, 'origem': 'custom',
   'nome': 'Açúcar refinado', 'embalagem': '1kg', 'foto': 'https://exemplo.com/acucar.png',
   'foto_removed': False, 'editado': True, 'removido': False, 'unidades_por_caixa': None},
  {'owner_id': UID, 'local_id': 'ion-7890000000001', 'catalogo_id': None, 'origem': 'custom',
   'nome': 'Produto já importado', 'embalagem': '500G', 'foto': '',
   'foto_removed': False, 'editado': True, 'removido': False, 'unidades_por_caixa': None},
  {'owner_id': UID, 'local_id': 'ion-7890000000002', 'catalogo_id': None, 'origem': 'custom',
   'nome': 'Produto excluído', 'embalagem': '1KG', 'foto': '',
   'foto_removed': False, 'editado': False, 'removido': True, 'unidades_por_caixa': None}]
servidor_config = [{'owner_id': UID, 'business_name': 'Loja Fictícia', 'whatsapp': '5521999998888',
  'mensagem': '', 'mensagem_catalogo': '', 'mensagem_promocao': '', 'tema': 'azul',
  'pagamentos': {'metodos': ['pix'], 'boletoDias': 7, 'descontoPix': 0, 'minAvista': 0, 'minPrazo': 0},
  'listas': {'catalogos': [], 'promocoes': []},
  'servico': {'usaServicos': False, 'produtoMeta': {}, 'excluidosDefinitivos': []}}]
def rota(r):
    u = r.request.url
    if '/storage/v1/object/fotos/' in u and r.request.method == 'POST':
        uploads.append(u); upload_headers.append(r.request.headers)
        st = upload_status[0]
        return r.fulfill(status=st, content_type='application/json',
                         body='{}' if st == 200 else json.dumps({'error': 'Duplicate' if st == 409 else 'row-level security'}))
    if '/rest/v1/rpc/get_link_curto' in u:
        code = json.loads(r.request.post_data or '{}').get('p_code')
        return r.fulfill(status=200, content_type='application/json', body=json.dumps(links.get(code)))
    if '/rest/v1/links_curtos' in u and r.request.method == 'POST':
        row = json.loads(r.request.post_data or '{}')
        links[row['code']] = {'tipo': row['tipo'], 'payload': row['payload']}
        return r.fulfill(status=201, content_type='application/json', body='')
    if '/rest/v1/produtos_custom' in u:
        if r.request.method == 'POST':
            rows = json.loads(r.request.post_data or '[]')
            posts.append(rows)
            for row in rows: gravados[row['local_id']] = row
            return r.fulfill(status=201, content_type='application/json', body='')
        if 'select=local_id,removido' in u:
            return r.fulfill(status=200, content_type='application/json',
                             body=json.dumps([{'local_id': k, 'removido': False} for k in gravados]))
        return r.fulfill(status=200, content_type='application/json', body=json.dumps(servidor_produtos))
    if '/rest/v1/configuracoes' in u and r.request.method == 'GET':
        return r.fulfill(status=200, content_type='application/json', body=json.dumps(servidor_config))
    if '/storage/v1/object/public/' in u:
        return r.fulfill(status=public_status[0], content_type='image/png', body=PNG)
    if 'supabase.co' in u:
        # sync inicial e demais tabelas: vazio/ok
        if r.request.method == 'GET':
            return r.fulfill(status=200, content_type='application/json', body='[]')
        return r.fulfill(status=201, content_type='application/json', body='')
    if r.request.resource_type == 'image':
        return r.fulfill(status=200, content_type='image/png', body=PNG)
    return r.continue_()

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 390, 'height': 844}, accept_downloads=True)
    ctx.add_init_script(
        "localStorage.setItem('smartInsert.v2',JSON.stringify(%s));"
        "localStorage.setItem('smartInsert.v2.session',JSON.stringify(%s));"
        "localStorage.setItem('smartInsert.v2.owner',%s);"
        "localStorage.setItem('smartInsert.v2.sync',String(Date.now()));"
        % (json.dumps(seed), json.dumps(session), json.dumps(UID)))
    pg = ctx.new_page()
    pg.route('**/*', rota)
    erros = []; pg.on('pageerror', lambda e: erros.append(str(e)))
    dialogos_nativos = []
    def ao_dialogo(d):
        dialogos_nativos.append(d.message)
        d.dismiss()
    pg.on('dialog', ao_dialogo)
    downloads = []
    pg.on('download', lambda d: downloads.append(d.suggested_filename))
    pg.goto(URL, wait_until='load', timeout=30000); pg.wait_for_timeout(2500)

    v = pg.evaluate("() => ({produtos: window.__si.db.products.length, excluidos: window.__si.db.removedCustomProducts.length})")
    check('S1 base fictícia carregada sem apagar', v == {'produtos': 2, 'excluidos': 1}, v)

    pg.evaluate("() => window.__si.navigate('catalogo')"); pg.wait_for_timeout(500)
    pg.locator('summary', has_text='Cadastro rápido').click(); pg.wait_for_timeout(300)
    check('U1 entrada JSON visível no Cadastro rápido',
          pg.locator('#import-json-file').count() == 1 and 'Importar arquivo de produtos (JSON)' in pg.locator('#page-catalogo').inner_text())

    pg.set_input_files('#import-json-file', [
        {'name': 'chunk-01.json', 'mimeType': 'application/json', 'buffer': json.dumps(chunk1).encode()},
        {'name': 'chunk-02.json', 'mimeType': 'application/json', 'buffer': json.dumps(chunk2).encode()}])
    pg.wait_for_timeout(800)
    txt = pg.locator('#import-json-preview').inner_text()
    v = pg.evaluate("() => window.__si.db.products.length")
    check('P1 prévia: 8 itens, 3 novos, nada gravado', 'Total: 8 item(ns) — 3 novo(s) (1 com foto, 2 sem foto)' in txt and v == 2, txt[:400])
    check('P2 prévia por arquivo', 'chunk-01.json' in txt and 'chunk-02.json' in txt and '2 novo(s)' in txt, txt[:400])
    check('P3 botão importar habilitado', pg.locator('[data-action="confirm-import-json"]').is_enabled())

    pg.click('[data-action="confirm-import-json"]'); pg.wait_for_timeout(500)
    modal = pg.locator('#modal-root .modal')
    modal_txt = modal.inner_text() if modal.count() else ''
    check('M1 modal na página com texto e botões exatos',
          'Confirmar importação JSON' in modal_txt
          and 'Importar 3 produto(s) novo(s) para a loja Loja Fictícia?' in modal_txt
          and '1 com foto e 2 sem foto. Já existentes e excluídos não duplicam nem voltam. Sem preço fixo. Um backup dos dados atuais baixa antes de gravar.' in modal_txt
          and modal.locator('[data-action="cancel-confirm-import-json"]').inner_text() == 'Cancelar'
          and modal.locator('[data-action="confirm-import-json-final"]').inner_text() == 'Importar',
          modal_txt[:500])
    pg.screenshot(path='/tmp/rodada107-modal.png')
    modal.locator('[data-action="cancel-confirm-import-json"]').click(); pg.wait_for_timeout(500)
    v = pg.evaluate("() => window.__si.db.products.length")
    check('M2 Cancelar fecha modal, mantém prévia e não grava',
          pg.locator('#modal-root .modal').count() == 0
          and 'Prévia da importação JSON' in pg.locator('#import-json-preview').inner_text()
          and v == 2 and not posts and not uploads and not downloads,
          [v, posts, uploads, downloads])
    pg.click('[data-action="confirm-import-json"]'); pg.wait_for_timeout(500)
    check('M3 modal reabre para confirmar', pg.locator('#modal-root [data-action="confirm-import-json-final"]').count() == 1)
    pg.click('#modal-root [data-action="confirm-import-json-final"]')
    pg.wait_for_function("() => document.getElementById('import-json-preview').textContent.includes('Importação JSON terminada')", timeout=30000)
    pg.wait_for_timeout(600)
    txt = pg.locator('#import-json-preview').inner_text()
    v = pg.evaluate("""() => { const si = window.__si; const g = id => si.db.products.find(p => String(p.id) === id);
      return {total: si.db.products.length, fermento: g('ion-7890000000011'), farinha: g('ion-7890000000012'),
        chocolate: g('ion-7890000000015'), excluidoVoltou: !!g('ion-7890000000002'),
        temPrecoFixo: si.db.products.some(p => 'preco' in p),
        lastPrices: si.db.lastPrices}; }""")
    check('I1 importou só 3 novos (2 -> 5)', v['total'] == 5 and 'Total importado: 3' in txt, [v['total'], txt[:300]])
    check('I2 foto subiu p/ bucket fotos na pasta do usuário e URL https no produto',
          len(uploads) == 1 and ('/storage/v1/object/fotos/' + UID + '/produto-ion-7890000000011-') in uploads[0]
          and v['fermento']['foto'].startswith('https://pfhxigwxgggonjxtxfwe.supabase.co/storage/v1/object/public/fotos/' + UID + '/'),
          [uploads, v['fermento']])
    check('I3 sem foto entra sem foto; unidades por caixa guardadas',
          v['farinha']['foto'] == '' and v['chocolate']['unidadesPorCaixa'] == 12, [v['farinha'], v['chocolate']])
    check('I4 excluído não ressuscitou; sem preço fixo nem último preço do arquivo',
          not v['excluidoVoltou'] and not v['temPrecoFixo'] and v['lastPrices'] == {}, v)
    check('I5 gravou no servidor só os novos, loja atual, sem preço',
          sorted(gravados) == ['ion-7890000000011', 'ion-7890000000012', 'ion-7890000000015']
          and all(r['origem'] == 'custom' and r['removido'] is False and 'preco' not in r for r in gravados.values()),
          list(gravados))
    check('I6 backup e relatório baixaram', any('backup-smart-insert-antes-importacao-json' in d for d in downloads)
          and any('relatorio-importacao-json' in d for d in downloads), downloads)
    pg.screenshot(path='/tmp/rodada107-importado.png')

    # ---- repetir os mesmos arquivos não duplica ----
    posts.clear(); uploads.clear()
    pg.set_input_files('#import-json-file', [
        {'name': 'chunk-01.json', 'mimeType': 'application/json', 'buffer': json.dumps(chunk1).encode()},
        {'name': 'chunk-02.json', 'mimeType': 'application/json', 'buffer': json.dumps(chunk2).encode()}])
    pg.wait_for_timeout(800)
    txt = pg.locator('#import-json-preview').inner_text()
    check('R1 repetir: 0 novos na prévia', '0 novo(s)' in txt and 'Total: 8 item(ns) — 0 novo(s)' in txt, txt[:400])
    check('R2 botão desabilitado sem novos', not pg.locator('[data-action="confirm-import-json"]').is_enabled())
    pg.click('[data-action="cancel-import-json"]'); pg.wait_for_timeout(400)
    v = pg.evaluate("() => window.__si.db.products.length")
    check('R3 cancelar não altera; nada regravado', v == 5 and not posts and not uploads, [v, posts, uploads])

    # ---- upload foto: sem x-upsert, 409 já existe, 403 falha detalhada ----
    check('U2 upload sem x-upsert', upload_headers and all('x-upsert' not in h for h in upload_headers), upload_headers)
    def importar_um(barcode, nome):
        ch = {'itens': [{'codigo': '200.001', 'barcode': barcode, 'nome': nome, 'embalagem': '1KG',
                         'fotoBase64': foto_b64, 'fotoMime': 'image/jpeg', 'fotoHash': foto_hash}]}
        pg.set_input_files('#import-json-file', [{'name': 'um.json', 'mimeType': 'application/json',
                                                  'buffer': json.dumps(ch).encode()}])
        pg.wait_for_timeout(600)
        pg.click('[data-action="confirm-import-json"]'); pg.wait_for_timeout(400)
        pg.click('#modal-root [data-action="confirm-import-json-final"]')
        pg.wait_for_function("() => document.getElementById('import-json-preview').textContent.includes('Importação JSON terminada')", timeout=30000)
        pg.wait_for_timeout(400)
        return pg.locator('#import-json-preview').inner_text()
    upload_status[0] = 409; public_status[0] = 200
    txt = importar_um('7890000000021', 'PRODUTO FOTO JA ENVIADA 1KG')
    v = pg.evaluate("() => window.__si.db.products.length")
    check('U3 409 com foto pública confirmada importa', 'Total importado: 1' in txt and v == 6, [v, txt[:300]])
    upload_status[0] = 403
    txt = importar_um('7890000000022', 'PRODUTO FOTO RECUSADA 1KG')
    v = pg.evaluate("() => window.__si.db.products.length")
    check('U4 403 não importa e mostra detalhe', 'Total importado: 0' in txt and '403' in txt and v == 6, [v, txt[:400]])
    upload_status[0] = 200

    # ---- fluxo comum: catálogo -> cotação -> link -> cliente sem login ----
    pg.evaluate("() => window.__si.navigate('catalogo')"); pg.wait_for_timeout(500)
    pg.click('[data-action="add-to-draft"][data-id="ion-7890000000011"]'); pg.wait_for_timeout(400)
    pg.evaluate("() => { window.__si.setDraftPrice('ion-7890000000011', '18,90'); window.__si.navigate('painel'); }")
    pg.wait_for_timeout(500)
    pg.fill('#draft-client', 'Maria Fictícia')
    pg.click('[data-action="generate-link"]'); pg.wait_for_timeout(2000)
    link = pg.evaluate("() => (document.getElementById('generated-link') || {}).textContent || ''")
    check('E1 link gerado com produto importado', bool(link) and ('cotacao=' in link or '?s=' in link), link[:160])
    if link:
        ctx2 = b.new_context(viewport={'width': 390, 'height': 844})
        pg2 = ctx2.new_page()
        pg2.route('**/*', rota)
        erros2 = []; pg2.on('pageerror', lambda e: erros2.append(str(e)))
        pg2.goto(link, wait_until='load', timeout=30000)
        pg2.wait_for_function("() => { const cv = document.getElementById('customer-view'); return cv && !cv.classList.contains('hidden') && cv.textContent.includes('FERMENTO NOVO'); }", timeout=15000)
        pg2.wait_for_timeout(600)
        v = pg2.evaluate("""() => ({texto: document.getElementById('customer-view').textContent,
          foto: Array.from(document.querySelectorAll('img')).map(i => i.src)})""")
        check('E2 cliente sem login vê produto importado e preço da cotação',
              'FERMENTO NOVO' in v['texto'] and '18,90' in v['texto'], v['texto'][:240])
        check('E3 cliente vê a foto https importada',
              any('/storage/v1/object/public/fotos/' + UID + '/' in s for s in v['foto']), v['foto'])
        check('E4 página do cliente sem erros', not erros2, erros2[:2])
        ctx2.close()
    check('M4 nenhum confirm nativo no fluxo JSON', not dialogos_nativos, dialogos_nativos)
    check('sem erros de página no fluxo do vendedor', not erros, erros[:3])
    ctx.close(); b.close()
print(); print('TOTAL', total, 'FALHAS:', fails if fails else 'nenhuma')
sys.exit(1 if fails else 0)
