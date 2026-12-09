# Smart Insert — publicação estática

Esta versão é um aplicativo web estático em um único `index.html`, sem bibliotecas externas e sem cobrança de hospedagem.

## Publicar gratuitamente no GitHub Pages

1. Abra https://github.com/Diogopqd69693/smart-insert
2. Clique em **Add file → Upload files**.
3. Envie `index.html` para a raiz do repositório e confirme o commit na branch `main`.
4. Abra **Settings → Pages**.
5. Em **Build and deployment**, escolha **Deploy from a branch**.
6. Selecione `main` e a pasta `/(root)`, depois clique em **Save**.
7. Aguarde a publicação. O endereço esperado será `https://diogopqd69693.github.io/smart-insert/`.

## O que esta versão faz

- Painel responsivo para celular e computador.
- Catálogo com 10 associações iniciais de nome + imagem recuperadas do Encarte do Diogo.
- Cadastro, edição e exclusão de produtos.
- Upload local de imagem ou uso de URL de imagem.
- Criação e edição de encartes com preço atual por produto.
- Link individual de cotação codificado no fragmento da URL (`#cotacao=`), que não exige servidor para abrir.
- Página do cliente com quantidade editável, subtotal, total e preparação de mensagem do WhatsApp.
- Backup e restauração do catálogo em JSON.

## Limitações importantes desta versão

- Os dados administrativos ficam no `localStorage` do navegador em que foram cadastrados; não há sincronização entre dispositivos.
- Não há autenticação segura de administrador nem banco de dados central.
- Os pedidos preparados no aparelho do cliente não são enviados para um painel central; o WhatsApp abre com a mensagem pronta para o cliente enviar.
- Apenas 10 produtos foram recuperados até agora. As outras 669+ imagens ainda não foram importadas.
- Algumas URLs de imagens originais podem exigir acesso ao aplicativo de origem. Se isso ocorrer, substitua a imagem no cadastro por uma imagem carregada do seu dispositivo.
- Os preços históricos não foram importados; informe os preços atuais em cada novo encarte.

Esta versão é uma primeira publicação estática para validação. Não deve ser tratada como sistema multiusuário comercial até conectar autenticação e banco de dados.
