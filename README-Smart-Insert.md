# Smart Insert — cotações e pedidos pelo WhatsApp

Aplicativo para vendedores de produtos e serviços: monte a cotação, gere um link curto, o cliente escolhe as quantidades ou marca horário e envia o pedido pelo WhatsApp, sem login e sem instalar nada. Publicado em https://diogopqd69693.github.io/smart-insert/

# Smart Insert — publicação estática

Aplicativo web estático em um único `index.html`, sem bibliotecas externas e sem cobrança de hospedagem. Publicado em https://diogopqd69693.github.io/smart-insert/

Referência do projeto Supabase (project ref): pfhxigwxgggonjxtxfwe
URL do projeto: https://pfhxigwxgggonjxtxfwe.supabase.co

## O que esta versão faz

- Painel responsivo para celular e computador.
- Catálogo completo com 669 produtos da Festpan, com nome exato e foto real do catálogo (657 com foto, 12 sem foto no catálogo, mostrados como SEM FOTO).
- Toque na foto do produto para adicionar à cotação, e campo "Colar rápido" para produto, quantidade e preço em massa.
- Cadastro de clientes com nome e WhatsApp, sem duplicidade por nome ou WhatsApp.
- Criação e edição de cotações com preço atual por produto, digitado por cotação. O último preço de cada produto é lembrado e pré-preenchido.
- Link individual de cotação codificado no fragmento da URL (`#cotacao=`), que não exige servidor para abrir.
- Página do cliente com quantidade editável, subtotal, total ao vivo e preparação de mensagem do WhatsApp no formato empilhado aprovado.
- Backup e restauração do catálogo em JSON.

## Publicar no GitHub Pages

Em Settings → Pages, Build and deployment: Deploy from a branch, branch `main`, pasta `/(root)`. Aguarde a publicação em https://diogopqd69693.github.io/smart-insert/

## Limitações importantes desta versão

- Os dados administrativos ficam no `localStorage` do navegador em que foram cadastrados; não há sincronização entre dispositivos.
- Não há autenticação segura de administrador nem banco de dados central.
- Os pedidos preparados no aparelho do cliente não são enviados para um painel central; o WhatsApp abre com a mensagem pronta para o cliente enviar.
- O catálogo não guarda preço: informe os preços atuais em cada nova cotação. Preço histórico não é preço atual.
- Algumas URLs de imagens originais podem exigir acesso ao aplicativo de origem. Se isso ocorrer, substitua a imagem no cadastro por uma imagem carregada do seu dispositivo.
