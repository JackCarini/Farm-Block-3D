# The Last Unity

Estratégia militar mobile 4X — construção de base e guerra territorial.
Versão web jogável (MVP), seguindo o GDD "The Last Unity" v1.0.

## Como jogar

Abra o jogo no navegador (celular ou PC):

**https://jackcarini.github.io/Farm-Block-3D/**

Ou abra o arquivo `index.html` direto no navegador.

O jogo é mobile vertical (1080x1920), em pt-BR, e salva o progresso
automaticamente no navegador (`localStorage`, chave `thelastunity_save_v1`).

## O jogo

- **Base:** Centro de Comando (Nv 1–15), Fazenda, Quartel, Depósito e Mina de Minério.
  Construir e evoluir usa os custos e timers reais do GDD — os timers continuam
  contando com o app aberto (timestamp de término, como no GDD).
- **Mapa da base em tela cheia:** o terreno (grama, estradas de terra e praça)
  ocupa a tela toda do celular, com o HUD e o menu flutuando por cima. Os prédios
  são estruturas isométricas desenhadas em CSS sobre uma base em losango
  (Centro de Comando com torre e antena, celeiro com silo, barracão militar,
  galpão com caixas, rocha de minério e hospital com cruz — desenho próprio,
  sem imagens externas) e podem ser arrastados (botão 🔀 Mover, com snap e
  sem sobrepor outro prédio) — a posição salva junto com o progresso.
  Os cards de prédios abrem no botão 🏭 Prédios, num painel deslizante sobre o mapa.
- **Tropas:** treine Fuzileiros T1 no Quartel (lote de 10, 60s). T2–T5 desbloqueiam
  com o nível do Centro de Comando (Nv 4, 7, 10 e 13).
- **Hospital:** 80% das baixas vão para o hospital e voltam a lutar; 20% morrem.
- **Mapa mundial:** servidor Warzone em grade cartesiana 1000×1000
  (~1.000.000 de tiles), com viewport arrastável, busca por coordenadas X/Y,
  anéis concêntricos de progressão (borda Nv 1 → intermediários Nv 2–6 →
  Capital em 500,500) e a base do jogador marcada no mapa. Toque num ponto
  abre Atacar / Coletar / Espiar / Informações. Colete minas de recursos
  (a base gera só 30% do necessário) e ataque NPCs — vitórias roubam 30%
  dos recursos acima da proteção do Depósito.
- **Comandantes:** 6 comandantes por país (Brasil, EUA, Rússia, China, Alemanha,
  Japão), com habilidade ativa e passiva.
- **Tutorial:** os primeiros 15 minutos guiados — construir Fazenda e Quartel,
  treinar 10 Fuzileiros e vencer o primeiro NPC.

## Plano

1. **Web primeiro (esta etapa):** MVP jogável em um único `index.html`, sem
   backend. Dados modelados como nas tabelas do GDD (`players`, `buildings`,
   `troops`, `marches`) para a migração ser direta.
2. **Depois, Godot:** portar o jogo para Godot seguindo o GDD. Todas as tabelas
   de balanceamento (custos do CC, tiers de tropas, comandantes, minas) estão
   numa seção `DATA` isolada e comentada no topo do script, pronta para virar
   um arquivo de dados do Godot.
3. **Backend (futuro):** Supabase/PostgreSQL com o schema do GDD (seção 9),
   guildas completas e batalhas entre jogadores.

## Estrutura

- `index.html` — o jogo inteiro (HTML + Tailwind + JS, sem dependência de build).
- `The_Last_Unity_GDD_Completo_15_g3j9.md` — documento de design (fonte de verdade
  das regras; mantido fora do repositório por enquanto).

> Antes era "Farm Block 3D" (fazenda/coleção de criaturas). O projeto foi
> rebatizado para **The Last Unity** e o formato mudou para estratégia militar
> 4X em 10/12/2026. O nome do repositório no GitHub ainda será renomeado.
