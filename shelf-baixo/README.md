# Shelf Baixo — Controle de Posições (PWA)

Controle de posições no porta-paletes para materiais com shelf baixo.
Funciona **100% offline** depois de instalado: os dados e as fotos ficam
salvos no próprio aparelho (IndexedDB), sem servidor e sem login.

## O que faz

- Cadastro de posição com todos os campos editáveis: posição (ex.: `F41 A3 C1`),
  material, lote, descrição, fabricação, validade, shelf %, UD, status e observações.
- **Foto da posição com o palete** direto pela câmera (ou da galeria), várias por posição.
- Shelf calculado automaticamente a partir de fabricação + validade, com ajuste manual.
- Alertas por cor: 🔴 shelf ≤ 25% · 🟠 ≤ 50% · 🟡 ≤ 75% · 🟢 acima.
- Busca, filtros (críticos, vencidos, vence em 30 dias, pendentes…) e ordenação.
- Exporta planilha CSV (abre no Excel), relatório para imprimir/PDF e
  backup completo em JSON (com fotos) para trocar de aparelho.

## Como publicar (GitHub Pages)

1. Crie um repositório (ex.: `shelf-baixo`) na sua conta do GitHub.
2. Envie **todos os arquivos desta pasta** para a raiz do repositório
   (`index.html`, `app.js`, `sw.js`, `manifest.webmanifest`, pasta `icons/`).
3. Em **Settings → Pages**, escolha a branch `main` e a pasta `/ (root)`.
4. Abra o endereço publicado no Chrome do celular e toque em **Instalar**
   (ou menu ⋮ → "Adicionar à tela inicial").
5. Depois da primeira abertura, o app funciona sem internet, inclusive a câmera.

> PWA exige HTTPS para instalar e para o modo offline — o GitHub Pages já fornece.
> Abrir o `index.html` direto do arquivo funciona para testar, mas sem instalação/offline.

## Backup

Menu ⋮ → **Fazer backup** gera um arquivo `.json` com tudo (inclui fotos).
Para recuperar em outro aparelho: **Restaurar backup** e escolha o arquivo.
Faça backup de tempos em tempos: se o celular for trocado/resetado sem backup,
os dados locais se perdem.
