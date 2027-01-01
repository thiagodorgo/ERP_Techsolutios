# J-1362 · limite por pessoa e cálculo de senha limitado, antes de abrir o portal

- **Data:** 01/01/2027.
- **Objeto:** PR #1362, commit `d21987594be7217aac2179ced9dc46678f71f6f6` (base `6069c8a61578771c4fb98bc80f63af3282f4ffb6`).
- **Nível:** junta completa (superfície externa e permissão), 3 cadeiras, unanimidade, uma votação.
- **Terreno:** inspetor LIBEROU (segunda passada); 44 verificações concluídas com sucesso no objeto.
- **Resultado:** APROVADO por unanimidade das três cadeiras que mediram até o fim.

| Cadeira | Assunto | Modelo | Voto |
|---|---|---|---|
| C1b | endereço de origem, cabeçalhos, registro | Claude Opus 5.6 | APROVADO, 24 mutações |
| C2 | fila de cálculo de senha e capacidade | Claude Opus 5.6 | APROVADO |
| C3 | link de acesso, isolamento, regressão | Claude Opus 5.6 | APROVADO |

## A cadeira C1 original
Votou REPROVADO por não conseguir medir: o executor (Codex) recusa as sondas de contorno e as mutações exigidas. Ela declarou que não havia defeito demonstrado. Foi substituída por identidade nova (C1b), que mediu os três itens desde o começo, com as mutações que faltavam. Os executores de C2 e C3 foram trocados pelo mesmo motivo.

## Achados, todos nota
1. Três ligações corretas não têm teste que as proteja: endereço de origem na consulta externa, faixa IPv6 e chave da borda na cotação pública.
2. `EDGE_ORIGIN_SECRET` ausente em produção não gera aviso na partida. Não abre acesso; faz os usuários da mesma borda dividirem o limite de entrada.
3. Com meia CPU, 40 entradas no mesmo instante passam do prazo da fila: 12 a 17 recebem 503 com `Retry-After`. Nova tentativa resolve.
4. A tradução da recusa para 503 na rota real de entrada do ERP não tem teste que a proteja.
5. Sob rajada, a fila da autoridade recusa por alguns segundos; fica restrito ao portal.
6. Nenhum teste exige a organização na consulta que diz se o link está vivo. O isolamento do banco e a conferência no consumo seguram.
7. Com a fila cheia, link vivo responde 503 e link morto 400. Exige já ter o link.
8. Pré-existentes: a auditoria grava o endereço do balanceador em nove lugares; a origem resumida do leilão escreve /56 e guarda /64.

Os itens 1 a 6 e 8 estão em `P-PORTAL-1362-TESTES-E-AVISOS`.

## Trava de abertura
Esta aprovação libera o merge, **não a publicação**. Antes de abrir o portal, provar no ambiente real que ele não é alcançável só pelo balanceador, e que `EDGE_ORIGIN_SECRET` existe. Ver `P-PORTAL-TRAVA-DE-ABERTURA`.

## Não medido
A infraestrutura real; a leitura do banco na entrada do ERP foi simulada em C2; a mutação da consulta do link não rodou em Postgres.
