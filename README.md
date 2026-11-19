# Painel de Docas - Darnel

Painel que fiz para acompanhar as 38 docas de carregamento da expedição. Fica
aberto numa TV no armazém mostrando quais docas estão ocupadas, com quais
clientes e quanto volume, e nos tablets da operação serve para marcar o início,
as pausas e o fim do carregamento de cada cliente.

Endereço: https://controle-docas.darnel.workers.dev

## Como funciona

A base é a planilha de pedidos que a gente exporta do WMS (Körber One). Alguém
do time clica em **Carregar Planilha**, digita a senha e escolhe o arquivo. O
painel agrupa os pedidos pela coluna `Local Stage` (a doca) e pelo cliente, soma
a cubagem e desenha um card por doca. A planilha vai para o JSONBin, então os
outros aparelhos pegam a mesma ao atualizar a página. A carga é refeita a cada
2 horas; se passar de 2h30 sem planilha nova, o horário no cabeçalho fica
destacado.

Na TV:

- Docas ocupadas aparecem em cards, as com 100 m³ ou mais primeiro.
- Docas livres ficam numa faixa só com os números.
- Indicadores no topo (docas ocupadas, pedidos, cubagem, carregando, pausados,
  concluídos) e a barra de progresso do dia, pelo volume já carregado.
- A página rola sozinha, desce até o fim, espera uns segundos e volta.

No tablet o encarregado liga o **Modo operação** (pede a senha) e aí aparecem os
botões em cada cliente:

- **Iniciar**, **Finalizar** e **Reabrir** pedem o nome de quem clicou.
- **Pausar** pede o motivo (Empilhadeira, Conferência, Motorista, Outro).
- **Retomar** continua de onde parou.

Cores da linha do cliente: branco pendente, azul carregando, âmbar pausado,
verde concluído. Quando todos os clientes da doca terminam, o card fica verde.

Também dá para marcar o status da doca: **Manutenção**, **Bloqueada**,
**Concluído - aguardando faturamento** (card rosa) e **Com restrição** (só mostra
o aviso, a doca continua operando). Nos três primeiros o Iniciar fica travado. O
status só sai quando alguém clica em Liberar.

A aba **Histórico** mostra os clientes finalizados com filtro por data, doca,
cliente e operador, e exporta para Excel com duas abas (Detalhado e Resumo por
doca). Dá para excluir um registro com a senha.

## Cronômetro

Cada clique grava um evento (`inicio`, `pausa`, `retomada`, `fim`, `reabrir`) com
o horário e o nome. O estado e os tempos são sempre calculados a partir desses
eventos (função `calcular` no `cronometro.js`), nunca gravo o resultado pronto.
Assim o tempo não se perde se a página recarregar, e vários aparelhos mostram a
mesma coisa.

- Um documento por cliente por doca por dia: `AAAA-MM-DD__doca__cliente`.
- Os eventos entram com `arrayUnion`, para dois tablets clicando juntos não
  apagarem um ao outro.
- O horário vem do servidor (documento `_relogio`), porque tablet com relógio
  errado bagunçava os tempos.
- O dia vira às 04:00, para o turno da noite contar no dia certo.
- Se cair o Wi-Fi, o Firestore guarda os cliques e manda depois.

Tempos que saem no Histórico: carregando (líquido, sem as pausas), em pausa e
total (do início ao fim).

## Arquivos

```
index.html       tela (cabeçalho, abas, indicadores, histórico)
style.css        visual base do painel
cronometro.css   cronômetro, botões, abas, histórico e visual da TV
app.js           planilha, cards, JSONBin, modo operação, abas e auto-scroll
cronometro.js    cronômetro, status das docas e Firestore
historico.js     aba Histórico e exportação para Excel
img/             logo
```

O `app.js` é script normal e os outros dois são módulos. Eles conversam por
`window.Cronometro` (`aplicar`, `carregando`, `pedirSenha`).

## Tecnologia

- HTML, CSS e JavaScript puro, sem build. SheetJS (Excel) e o Firebase vêm por
  CDN.
- Planilha do dia no JSONBin.io.
- Cronômetros e status das docas no Firebase Firestore (plano gratuito),
  coleção `cronometros`.
- Hospedado no Cloudflare Workers, publicado sozinho a cada envio para a `main`.

## Segurança

- Texto da planilha passa por `escHtml`/`esc` antes de ir para a tela.
- As regras do Firestore só liberam a coleção `cronometros`.
- A senha de administração e a chave do JSONBin estão no `app.js`, então quem
  abrir o código vê. Serve para evitar clique errado, não é proteção de verdade.
  O próximo passo é colocar login.

## Rodar no computador

Abrir a pasta com o Live Server do VS Code. Com duplo clique no `index.html` não
funciona, porque o navegador bloqueia o módulo do Firebase. Usa o mesmo banco do
site, então cuidado ao testar.

---
Maycow Grummt
