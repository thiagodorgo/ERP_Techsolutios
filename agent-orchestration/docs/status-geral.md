# Status Geral

## Atualização 2026-12-11 — B-REG-1112: o dia 11/12/2026

Registro diário `B-REG-1112` (redator `reg-1112-cl`, Claude Opus 5.5, nível menor, declarado; revisão simples + CI, §C7 item 10(1)). KPI congelado (`D-GOV-PROPORCIONAL` 8(5)): nada em `Kpis/*`. Horas de São Paulo; merges medidos com `gh pr list --state merged --search "merged:>=2026-12-11T03:00:00Z"`.

- **9 merges na `main` (squash):**

  | PR | Bloco | Merge commit | Hora |
  |---|---|---|---|
  | #822 | conserto de teste: data fixa do R-FLX-1 virou passado | `2352cfe88` | 12:40 |
  | #821 | `B-LEG-M09-02` fatia 3 (filas e painel do portal da autoridade) | `f5392764e` | 13:31 |
  | #818 | `B-LEG-M02-04a` (saída de pátio, consumo atômico) | `1e7d1257b` | 13:37 |
  | #819 | `B-USERS-ACESSO-POR-MODULO` (camada de dados V4) | `1007aa26a` | 14:12 |
  | #827 | governança: §C7 itens 17 e 18 | `e4107a9b5` | 15:19 |
  | #824 | `B-LEG-M02-10` fatia 10b (vistoria concluída vira versão com motivo) | `81b04a03f` | 15:24 |
  | #825 | maquetes A/B/C de Processos, Ficha do processo e Vistoria de pátio sem OS | `4affd8119` | 15:32 |
  | #832 | `B-LEG-M10-01c` (ações do menu do veículo por perfil e estado) | `e984cadf9` | 15:52 |
  | #833 | 6 maquetes A/B/C (leilões, notificações e AR, acervo, correção de vistoria, outros destinos, NFS-e) | `cdadec538` | 15:54 |

- **Junta do #824 (`P-REG-VOTOS-824`):** junta completa (banco, isolamento e permissão), fluxo rápido do §C7 item 10 com 2 julgadores. Objeto `fc66acd3f` = head aprovado = conteúdo do squash `81b04a03f` (o porteiro conferiu o md5 das linhas dos dois lados). Dev: Claude. Pré-revisão: Codex, GPT-5.6 Sol — APROVA, 0 grave, 0 não grave. Julgador 1: QwenTeam Qwen 4 Max, worktree e Postgres próprios — APROVA, 0/0 (migração aditiva com `BEGIN`/`COMMIT`, drill 4/4, bateria do bloco 5/5 e 6/6, sonda própria 16/16). Julgador 2: QwenTeam DeepSeek V4 Pro, worktree e Postgres próprios — APROVA, 0/0 (drill 4/4, isolamento e motivo por sonda própria). Porteiro (Claude Opus 5.5): LIBERADO COM RESSALVA — R-1 texto de permissão (respondido pelo dono e corrigido neste PR), R-2 suíte em memória da `main` a conferir (`P-MAIN-SUITE-MEMORIA`), R-3 este registro, R-4 resíduos locais (`P-PRINCIPAL-COPIA-TESTE-10B`). Os arquivos completos ficam no registro do orquestrador, fora do repositório, porque trazem caminhos da máquina.
- **Decisões do dia** (em `controle/decisoes.md`): `D-CONSERTA-O-PONTO-E-SEGUE` e `D-FORCA-TOTAL-COM-GUARDA` (pelo #827, com o complemento de citação deste PR); e, neste PR, `D-DONO-1112-CORRIGE-VISTORIA-IGUAL-AO-VELHO`, `D-DONO-1112-M0101-BC1-RECOMENDACAO` e as 4 aprovações de maquete do Claude por delegação do dono (`D-CLAUDE-APROVA-MAQUETES-M0104B-M0203C`, `D-CLAUDE-03C-SITUACAO-E-ENTRADA`, `-LOTE1-1112`, `-LOTE2-1112`).
- **Correções de texto deste PR:** o §C7 item 18 do `CLAUDE.md` e do `AGENTS.md` com a citação completa do dono; o §3.6.4 do `API_CONTRACTS.md` diz que corrige a vistoria concluída quem tem `impound:inspect`, como no sistema velho.
- **Pendências do dia:** 20 entram em `controle/pendencias.md` (16 abertas, 4 fechadas: `P-GOV-827-CITACAO-TRUNCADA`, `P-M0210B-TEXTO-PERMISSAO`, `P-REG-VOTOS-824` e `P-M01-01-BC-1`); índice regenerado pelo gerador.
- **O que ficou aberto (PRs no fim da tarde):** #835 `B-LEG-M04-03b` · #834 `B-LEG-M09-03b` · #831 `B-LEG-M09-04a` · #830 `B-LEG-M05-01` F1 (dinheiro, junta) · #829 `B-LEG-M05-05` F1 · #828 `B-LEG-M08-06` · #826 `B-LEG-M02-15b` · #823 `B-LEG-M12-08` 08b (VOLTA da junta às 15:14: 2 graves, A-01 permissão por lado e PX-823-01 dinheiro acima de 2^53; dev do conserto lançado às 15:51) · #820 `B-LEG-M13-06` 06b (VOLTA curta às 13:28: gráfico achatado no zero) · e os antigos #614, #419 e #393 (este congelado, `D-GOV-PROPORCIONAL` (3)).

## Atualização 2026-12-08 — B-REG-0712: as decisões do dono de 07/12 no repositório

Registro diário `B-REG-0712` (redator: o orquestrador, Claude Opus 5.5, nível normal, declarado): 16 decisões (`D-DONO-0712-*`, `D-DONO-0812-FECHA-3-E-DESLIGA` e três de 05/12 que faltavam, achadas na revisão do #782) entram em `controle/decisoes.md`; `P-M14-LOTE2-PERGUNTAS-ABERTAS` fecha e `P-TERMO-MASCARADO-SEM-PAPEL-REAL` entra em `controle/pendencias.md` (índice regenerado). O contrato não muda neste PR: as regras de orquestração de 07/12 (checklist do dev, topo no 1º retorno) entram no §C7 num bloco de governança seguinte. Dia 07/12: 10 PRs na main.

## Atualização 2026-12-07 — B-REG-0612: as decisões do dono de 05/12 à noite e de 06/12 no repositório

Registro diário `B-REG-0612` (M3 da esteira; redator `reg-0612-cl-714`, Claude Opus 5.5, nível normal, declarado): 13 decisões `D-DONO-0612-*` entram em `controle/decisoes.md` (a "regra nova" do pátio com filial obrigatória marcada SUPERADA, sem apagar), o item 15 do §C7 entra em `CLAUDE.md` e no espelho `AGENTS.md` (topo só com risco, esteira com pré-voo M1 a M8 com o placar, espera do CI) e 3 pendências abrem (teste instável `b-aprov-duraveis-atomic-db` T3(i)/(j), M14 lote 2 com 14 perguntas, prova de integração contra a `main` errada); `Kpis/**` congelado e intocado.

## Atualização 2026-12-05 — B-REG-0412: as decisões do dono de 03 a 05/12 no repositório

Registro `B-REG-0412` (redator `reg-0512-cl-215`, Claude Opus 5.5, nível normal, declarado): 20 decisões do dono de 03 a 05/12 entram em `controle/decisoes.md` (as superadas marcadas, sem apagar), o item 13 do §C7 entra em `CLAUDE.md` e no espelho `AGENTS.md` (1ª passada no normal, topo só na VOLTA, junta completa de 2 julgadores Opus 5.5 e GPT-6 Sol, triagem rígida, teste instável morre no mesmo dia com a exceção nominal do HC1b, lotes de tela aprovados pelo Claude), e a linha "respostas P1–P6" da `D-DONO-0412-LOCALIZACAO-PRE-REQUISITO` ganha a correção `P-742-DECISOES-TRANSCRICAO`; `Kpis/**` congelado e intocado.

## Atualização 2026-11-19 (noite) — registro da tarde/noite de 19/11

Em 19/11 (tarde/noite), ficaram consolidados na `main` os PRs #603 (`3e2349ca`), #604 (`ff572fcf`), #606 (`f15b38d6`), #605 (`a4768db2`) e #607 (`7b39c01a`), com as travas da rodada em verde; o 08c3 entrou em integração com PR #608 (`feat/billing-channel-enable`, ainda em rascunho) e a trilha da AWS permaneceu em verificação da conta nova (CloudShell bloqueado até concluir a validação da conta).

## Atualização 2026-11-19 — registro da tarde/noite de 18/11 e manhã de 19/11

Em 19/11, o registro consolidou o trecho a partir do #600: marco de KPI #601 (squash `2f408593`) mantido como último marco na `main`; item 71 FECHADO no #602 (squash `917bc6cd`) com ata `J-602-b-wo-leitura-tecnico` (3/3 APROVA, 0 grave), conserto `c537dc53` conferido e porteiro `dp-porteiro-602` em LIBERADO COM RESSALVA com "ITEM 71: FECHA"; decisões novas do período registram o teto de contenção no recurso do Azure (`D-DONO-1811-AZURE-TETO-180`), a habilitação da conta 4 (`D-DONO-1811-CONTA-4-CODEX`), o teste do Gemini CLI (`D-DONO-1811-TESTE-GEMINI-CLI`) e as ordens da manhã de 19/11 para operar a conta AZC no Sol com apoio do Argon (`D-DONO-1911-MANHA-AZC-SOL-ARGON`).
## Atualização 2026-11-17 — item 31, `B-O6R-04b`: o estoque fabricado sai do app e do servidor (PR #582, em rascunho)

- **Autor:** `dev-04b-cl` (F0 a F3, 15/11) e `dev-04b-e1-cl` (F4 e F5, 17/11), Claude Opus 5.5, dev, nível menor declarado, cobrindo o Codex por ordem do dono; sem cruzamento, declarado. Lei: o plano do bloco e as Emendas 1, 1.1, 1.2 e 1.3, fora do repositório. Ramo `fix/mobile-inventory-sync`, com a `main` `00e46347` (#580, o 16) integrada por merge. Registro do próprio bloco; `Kpis/**` congelado.
- **O que o bloco faz (`D-O6R-04B-RETIRADA`):** no servidor saem o estoque em memória, os tipos `inventory.reserve`/`consume`/`shortage_report` e `GET /mobile/inventory/availability` (404); a porta do lote do app passa a `work_orders:update`, e o bootstrap deixa de marcar o estoque como parcial. No app saem o módulo `lib/features/inventory/**` (8 peças inventadas, Nova Entrada e Nova Saída) e as regras G2 e G3. A ação antiga de entrada ou saída na fila do aparelho vira envio não concluído, com frase própria e Descartar (F4, na tabela de rotas do 16). O movimento de estoque que o app registra é o material da OS, que já grava no razão e sobrevive a restart.
- **Nível de revisão:** junta completa (perda de dado, permissão e superfície externa, plano §7).
- **Item 31 do portão:** fecha no merge deste PR (a nota do `PLANO_SAN3.md`); a contagem do portão fica para o registro do orquestrador.
- **Pendências:** fecham, ao entrar na `main`, a `P-O6R-B04` (o resto, `Ω6R-QUA-002`), a `P-MOBILE-ESTOQUE-MODULO-SEMENTE`, a `P-MOBILE-ESTOQUE-REPLAY-SEM-ROTA`, a `P-MOBILE-ESTOQUE-SEM-ENTRADA-NA-NAVEGACAO` e a `P-MOBILE-SYNC-ESTOQUE-TIPOS` (esta pela designação recomendada na Emenda 1, a ratificar pelo orquestrador); ganham apenso a `P-O6R-B04-CONSUMIDORES-503`, a `P-MOBILE-MODULE-RESOLVER-MORTO`, a `P-MOBILE-CATALOGO-MODULOS-INERTE`, a `P-MOBILE-DISCARDED-FUTURES`, a `P-ESTOQUE-DEFEITOS-16-10` e a `P-04B-ACTIONERROR-RAMO-MORTO` (dono passa ao próximo bloco que tocar o sync do material); nasce a `P-MOBILE-MEU-ESTOQUE-SEM-PORTA` (BAIXA, fora do portão).

## Atualização 2026-11-16 (noite) — B-APP-SESSAO-RENOVA (item 68): o dev terminou as fatias no PR #588

- **O bloco:** a sessão do app se renova sozinha, e o servidor é quem revoga (`D-PORTAO-ITEM-68-SESSAO-APP`, `D-DONO-1511-68-NAO-DESLOGAR`). Plano v3 com as emendas 3.1 a 3.5, fora do repositório; comando em `agent-orchestration/codex/comandos/B-APP-SESSAO-RENOVA.md`.
- **Feito:** as fatias F0 a F7 no ramo `feat/app-sessao-renova` (PR #588, rascunho), com a prova no emulador (Emenda 3.6), cada uma com o vermelho antes, as mutações do plano e a contagem das linhas literais. A F6 fecha a `P-APP-401-FICA-SINCRONIZANDO`, a FS3c a `P-68-PERDEDOR-RELE-401`, e a F7 a `P-APP-SEM-RENOVACAO-DE-TOKEN` (as três valem no merge).
- **Falta:** a pré-revisão por outra casa, a junta completa (autenticação), o merge e o porteiro, que confere a `P-APP-SEM-RENOVACAO-DE-TOKEN` na rodada do merge.

## Atualização 2026-11-16 — registro de 14/11 14:24 a 16/11 11:39: itens 61, 62, 42, 65, 18 e 52 FECHADOS, item 68 no portão, 10 atas e as pendências da rodada

Registro documental pelo `reg-1611-cl` (Claude Opus 5.5, redator de registro, identidade nova, nível menor declarado), sobre a `origin/main@60b4b122` (#579) num worktree próprio; `Kpis/**` congelado e intocado. **Corte:** a fonte fora do repositório (`REGISTRO-PENDENTE.md`) de 14/11 14:24 até a pausa de 15/11 23:43, mais o merge do #579 (16/11 11:37 SP) e as porteiras de 16/11; as linhas de 14/11 14:24 a 20:43, que o #570 deixou "para o próximo registro" e que o mandato deste começava às 21:08, entram para não ficar buraco (declarado). **Merges do período (fato; `gh pr view`, hora em SP):** #565 `adec93ce` (14/11 20:52), #566 `cd480ab6` (22:29), #574 `b00f3161` (15/11 01:44), #569 `4acd14ad` (02:31), #567 `fa23e97a` (03:48), #576 `026d5fd2` (05:03), #578 `f95786f5` (06:42, KPI), #575 `6e1eb06d` (07:32), #577 `3601fa2f` (08:02), #571 `5366d5a2` (10:47), #573 `02c9ff10` (12:15), #568 `80f5b4d9` (20:02) e #579 `60b4b122` (16/11 11:37). **Portão:** os itens 61 (#567), 62 (#574 e #576), 42 (#575), 65 (#573), 18 e 52 (#568) ficam FECHADOS no `PLANO_SAN3.md`, com o PR, o merge, a CI e a porteira; o item 68 (a sessão do app, `B-APP-SESSAO-RENOVA`) entra por `D-PORTAO-ITEM-68-SESSAO-APP`, e o total vai de 67 a 68; o #569 e o #579 são parte do item 60, que NÃO fecha. **Portão: 58/68** (85%, pelo piso: `floor(100 × 58 / 68) = 85`), derivado do 52/67 do registro de 14/11 tarde mais os 6 itens, sem recontagem do zero; o marco de KPI de 15/11 (#578) diz 54/67 porque já contava o 61 e o 62 e ainda não tinha o 68. **Em `controle/decisoes.md`:** as falas e respostas do dono (`D-DONO-1411-SO-PRA-FRENTE-E-DEMO`, `D-PORTAO-ITEM-68-SESSAO-APP` com a confirmação da `D-O6R-04B-RETIRADA`, `D-DONO-1511-COBRIR-CODEX`, e as respostas `D-DONO-1511-TROCA-SENHA-SEGUE-ESCOLHA` e `D-DONO-1511-68-NAO-DESLOGAR`), o complemento "4.item60" e "3.extra" da `D-DONO-1311-RECOMENDACOES`, as decisões do orquestrador com ID (16b, 568, 573, 579, 44 e aparências do app) e o `REGISTRO-DECISOES-ORQ-1411-1511`. **Em `controle/pendencias.md`:** 75 entradas novas (as das atas J-565 a J-579, as 8 do corpo do #571 com o dono de 3, as 3 da conferência do #579, as do plano 68, do item 44 e dos diagnósticos), 5 fechamentos (`P-LOGIN-READINESS-VAZA-HOST-NO-ERRO`, `P-ASS08C1B-CC6-MAPEAR-UNKNOWN`, `P-SAN3-06B-CLOUD-BILLING-ESCRITA`, `P-FRONT-TESTE-FORA-DO-SMOKE` e a data da `P-ASS-RASTREAMENTO-NAO-COBRADO`) e 11 acréscimos de dono, alvo ou andamento; o índice foi regenerado pelo gerador da casa. **Atas** J-565, J-566, J-567, J-568, J-569, J-571, J-573, J-574, J-575 e J-579 em `omega/juntas/`, cada uma com o adendo do registro (merge, CI e porteira). **Fica fora deste PR, de propósito (só arquivos de controle):** a correção do `RBAC_MATRIX.md:146` (`P-RBAC-146-ID-INEXISTENTE`), a l.328 do §5 do `PLANO_SAN3.md` (a linha do `B-ASS-10b`, R-4 do `porteiro-567`), o comando e o diário do `B-SAN3-17` (C3-06 da J-568) e a limpeza do ramo e do worktree do #579, que é do orquestrador. **Em voo em 16/11:** #580 (B-SAN3-16), #581 (a semente com o consentimento), #582 (04b, item 31), #572 (a varredura dos caminhos locais), o B-APP-APARENCIA e o plano 68 v3.4.

## Atualização 2026-11-15 (madrugada) — item 42: o e2e no portão obrigatório da CI (`B-SAN3-10-E2E-CI`, PR em rascunho)

- **Autor:** `dev-42-cl` (Claude Opus 5.5, dev declarado da F3 em diante, cobrindo o Codex 1). As fatias F0 a F2 são do Codex. O registro do PR e as rodadas da CI estão em `docs/revisoes/SAN3/B-SAN3-10-E2E-CI-dev.md`.
- **O que o PR entrega:** o job `e2e` no `ci.yml`, sem `if:` no job, com o canário que tem de falhar pelo sentinela e a suíte inteira (13 testes + o preparo) conferida pelo guarda do relatório contra o disco; o `docker` espera o `e2e` (P2, `D-CI-DOCKER-ESPERA-E2E`); o freio de login intocado (`src/` e `prisma/` sem diff).
- **Pendências:** fecham, ao entrar na `main`, a `P-SAN-E2E`, a `P-SAN3-01-E2E-LOGIN-DEFASADO` e a `P-SAN3-06B-E2E-PLATAFORMA-DEFASADO`; nascem 7, entre elas a `P-SAN3-10-E2E-PERSONAS` (ALTA, bloqueia o portão: a parte (b) do `B-SAN3-10`) e a `P-E2E-DESPACHOS-SEM-TECNICO` (fato novo da F3).
- **Para os blocos seguintes:** a partir do merge, bloco que muda texto, rótulo ou rota de tela olhada pelo e2e atualiza o e2e no mesmo PR; o check `e2e` vale na tentativa 1, e re-rodar exige registro (P7).

## Atualização 2026-11-15 (madrugada) — `B-ASS-11`, a Parte T do item 62: a tela "Minha assinatura" com as 3 aparências (PR #576, em rascunho)

- **Autor:** `dev-62t-cl` (Claude Opus 5.5, dev, identidade nova, declarada; tela no Claude, `D-DESIGN-SO-CLAUDE`). **Base medida:** `origin/main@b00f3161` (#574), atualizada por merge com a `4acd14ad` (#569); worktree próprio. Registro do próprio bloco; `Kpis/**` congelado.
- **O que o bloco faz:** a tela `/administrator/subscription` (sob `billing:read`) mostra à organização o plano, o uso da franquia de usuários e de espaço em pizza cheia (`UsagePie`, novo na biblioteca), a situação e, só com fatura em aberto, o "Como pagar" com os meios que o servidor mandar (sem nenhum, a orientação de pagar com a equipe e "Copiar dados da fatura"). Uma chamada só, `GET /api/v1/billing/subscription`, lida por allowlist. As 3 aparências aprovadas (`D-ASS11-MAQUETE-APROVADA`) entram no menu de aparência por usuário (`minha-assinatura`); o item fica no fim de ADMINISTRAÇÃO de admin, gestor, financeiro e suporte.
- **Nível de revisão:** revisão reforçada + conferência visual das 3 aparências (Emenda 1 §10); o comando do §4.1 da Emenda 1.1 não acusa caminho fora do PERMITIDO.
- **Item 62 do portão:** **FECHADO** por este PR (vale no merge), pelos 3 comandos do §1.3 da Emenda 1.1 rodados no head (colados no corpo do PR); fecha a `P-ASS-VISAO-DO-CLIENTE`. A contagem do portão fica para o registro do orquestrador.
- **Pendências:** a `P-PALETA-SEM-MAPA-DE-PERMISSAO` segue ABERTA, com dono num bloco próprio de paleta e permissão, a abrir (decisão do orquestrador na revisão reforçada); a Parte T não a fecha (o conserto é na paleta, fora do PERMITIDO); nasce a `P-PAGE-HEADING-ROW-GRADE` (BAIXA, a nomear); a `P-NAV-TENANT-BILLING-STATUS` segue com o `B-ASS-11c`.

## Atualização 2026-11-14 (noite) — `B-ASS-11b`, a Parte R do item 62: o cliente sem a consulta de tendência (PR em rascunho)

- **Autor:** `dev-62r-cl` (Claude Opus 5.5, dev, identidade nova, declarada). **Base medida:** `origin/main@adec93ce` (#565), worktree próprio `w-62r`. Registro do próprio bloco; `Kpis/**` congelado.
- **O que o bloco faz:** retira `GET /api/v1/billing/subscription/usage-history`, que entregava ao cliente a tendência de 6 meses e os veículos rastreados, contra a P12 (decisão 8.2 do dono, "a tendência sai"; `D-ASS11-TENDENCIA-SAI`). O caminho antigo cai no 404 padrão de `/api/v1`; `GET /billing/subscription` não muda.
- **Nível de revisão:** junta completa (a trava casa `tenant` no nome do arquivo de rotas).
- **Item 62 do portão:** segue **PARCIAL**. A Parte R é condição dele; quem o fecha é o PR da Parte T (`B-ASS-11`, a tela), pelos comandos do §1.3 da Emenda 1.1 (`D-ASS11-TENDENCIA-SAI`). A PA-1 (a maquete das 3 aparências) foi respondida pelo dono em 14/11 à noite, pelo relato do orquestrador; a fala literal entra no PR da Parte T.
- **Pendências:** abre e fecha a `P-ASS-USAGE-HISTORY-X-P12` (vale no merge); abre a `P-ASS-VISAO-CLIENTE-PAGAMENTO-FIXO`, a `P-ASS-NOTA-PDF-CLIENTE`, a `P-ASS-E2E-COMENTARIO-PAYURL` e a `P-NAV-TENANT-BILLING-STATUS` (dono `B-ASS-11c`), a `P-TRAVA-MODULO-COBRANCA-FORA` (orquestrador) e a `P-PALETA-SEM-MAPA-DE-PERMISSAO` (a nomear). A `P-ASS-SANDBOX-REAL` ganha o pré-requisito do `B-ASS-11c`.
- **Ordem de merge:** #566 → Parte R → Parte T, cumprida: o #566 entrou na `main` (`cd480ab6`) com a Parte R já em PR, e o ramo da Parte R foi atualizado com essa `main` por merge, com o índice e as 2 fixtures de censo regenerados por cima dele.

## Atualização 2026-11-14 (tarde) — #561 e #564 na main; portão em 52/67; pausa tática e retomada; atas J-561 e J-564 completas

- **Autor:** `reg-1411b-cl` (Claude Opus 5.5, redator de registro, identidade nova, nível menor declarado; revisão simples, §C7 10(1), que fica com outra identidade). **Base medida:** `origin/main@eeac48a3`, worktree próprio. Registro documental; `Kpis/**` congelado e intocado.
- **Corte:** o registro fora do repositório (`REGISTRO-PENDENTE.md`) de 14/11 06:12 a 14:03 SP. O que veio depois (a pausa para a demonstração, às 14:24, e o resto) vai ao próximo registro.
- **Merges de 14/11 depois do #562 (fato; `gh pr view`, hora em SP):**
  - #554 (`B-DB-FUSO-UTC`): `14b693e4`, 07:52. O porteiro `porteiro-554-cl` deu BLOQUEADO, porque a CI da `main` caiu no T15 de outro arquivo. Na re-rodada, a tentativa 2 da `43587307951` deu `success` às 09:39, e pela regra escrita dele o veredito passou a LIBERADO COM RESSALVA;
  - #561 (`B-MOBILE-GATE-CHAVE`, item 66): `e6f3c425`, 10:40, já na sessão nova. CI `43600960034` com 8/8; porteiro `porteiro-561-cl` LIBERADO COM RESSALVA;
  - #564 (`B-SAN3-15b`, itens 35 e 36): `eeac48a3`, 12:47. CI `43612069075` com 8/8; porteiro `porteiro-564-cl` LIBERADO COM RESSALVA.
- **Portão:** **52/67** (77%, pelo piso: `floor(100 × 52 / 67) = 77`). É o 49/67 do registro da madrugada mais os itens 66, 35 e 36, marcados FECHADOS no `PLANO_SAN3.md` com o PR, o merge e a CI; sem recontagem do zero.
- **A pausa e a retomada:**
  - o Docker Desktop caiu às 10:10;
  - o dono pediu a pausa às 10:16 (`D-DONO-1411-PAUSA-TATICA`), e cada agente gravou a sua PAUSA (P7);
  - a máquina reiniciou às 10:36;
  - às 10:38 o dono pediu a retomada no mesmo padrão (`D-DONO-1411-RETOMADA`), e ela foi registrada às 10:44;
  - incidente declarado: a conferência do #561 rodou em 2 cópias depois da PAUSA (P6; ver a ata J-561).
- **As decisões e os registros, em `controle/decisoes.md`:**
  - `D-DONO-1411-T5-TRES-OPCOES` (as 3 aparências da tela de custos);
  - `D-DONO-1411-REFORCO-DP-API` (DeepSeek, API Claude e as 3 contas Codex; o cruzamento volta);
  - `D-DONO-1411-PAUSA-TATICA` e `D-DONO-1411-RETOMADA`;
  - `D-DONO-1411-CAMINHOS-LOCAIS` (14:01: "quero resolver isso agora", sobre os caminhos locais com o nome de usuário no repositório público; a varredura para frente foi lançada);
  - `REGISTRO-EMENDAS-ORQ-1411`, com as 11 emendas do orquestrador que a fonte deste registro cita (não todas as do dia; as outras 6 que a revisão mediu estão nomeadas lá): seed 1.7 e 1.8; 08c1b 2.2, 2.2.1 e 2.3; 17 1.4, com a errata do LF; SEC-LOG 1.2.2 e 1.4; 16 1.1.1; 62 1.1.1; e a 2.1 do plano v2 do item 42.
- **As atas e os pareceres, em `omega/juntas/`:** as atas `J-561-b-mobile-gate-chave` e `J-564-b-san3-15b` ganharam o pós-junta, por acréscimo (o conserto, a conferência, a conferência visual e a C3 refeita no 564, o merge e o porteiro). Os pareceres dos porteiros 554, 561 e 564 entram ao lado das atas, sem caminho de máquina.
- **As pendências, em `controle/pendencias.md`:**
  - **29 novas:**
    - do achado das 13:53: `P-REPO-CAMINHOS-LOCAIS-COM-USUARIO` (ALTA, privacidade: 155 arquivos na `main`);
    - da J-565 (fechada por unanimidade às 13:45): `P-SEED-C11-CONTRADIZ-C2B` (BAIXA, o CROT-565-01);
    - dos porteiros 554 e 561: `P-T15-5432-SUBSTRING-NA-HORA` (MÉDIA), `P-FUSO-BOOT-EXIGE-BANCO-EM-MEMORIA` (MÉDIA), `P-GATE-CHAVE-T4-VARREDURA-SEM-CANARIO` (BAIXA, a O1) e `P-GATE-CHAVE-ARNES-ACEITA-PORTA-NA-QUERY` (MÉDIA, a O2);
    - do #564: as 3 `P-15B-CONCLUSAO-*` (dono `B-SAN3-15c`), `P-GATE-CHAVE-T2-MATRIZ-INSTAVEL` e `P-WO-REPO-ERROS-EM-INGLES`;
    - da Emenda 1.8 do seed: as 9, entre elas a `P-APP-SEM-RENOVACAO-DE-TOKEN` (ALTA, candidata ao portão);
    - do SEC-LOG: `P-SECLOG-ACEITE-PORTA-OCUPADA-MENSAGEM` e `P-CENSO-07C-NAO-EXERCITA-TRATADOR-DE-ERRO`;
    - do porteiro-555 (RP-2 e RP-3): `P-ASS08-JSDOC-LIST-CHARGES-VELHO`, `P-ASS08C1B-CC6-MAPEAR-UNKNOWN`, `P-ASS08-CATALOGOS-MUTACAO-VELHOS` e `P-REG-ATA-J555-FORA-DO-REPO`;
    - do porteiro-554 (N2): `P-REG-ATA-J554-SEM-POS-JUNTA`;
    - as irmãs dos planos 5 e 62: `P-WEB-ABA-OS-UMA-PENDENCIA-SO` e `P-SAN316-JANELA-OS-TERMINAL-ANTES-DO-REENVIO`;
  - **fechada:** `P-DB-FUSO-DA-CONEXAO`, pelo #554;
  - **por acréscimo:**
    - o merge e as "11 classes" na `P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO`;
    - o dado do `src/server.ts:56` na `P-LOGIN-READINESS-VAZA-HOST-NO-ERRO`;
    - o vínculo na `P-MOBILE-TEXTO-TECNICO-INTERPOLADO`;
    - um dono proposto, declarado, em 5 BAIXA do 15b (PORT564-04).
  - A ressalva V559-R1 já estava na `main`, como `P-SAN3-25-CANCELADA-SO-ESTA-OS-SEM-TESTE` (#562), e não se duplica.
- **O que viaja, sem conserto neste PR:**
  - os corpos dos PRs #554, #555, #561 e #564 ficaram velhos; a mensagem de cada squash é o registro fiel;
  - o conflito §A2 do plano 31 (retirar "Nova Entrada/Saída" do app, contra o `PLANO_SAN3.md` e o critério das pendências do #561): a Emenda 1 desse plano foi gravada às 13:34, e o registro do conflito sai com ela, no próximo registro ou no do bloco. Antes do dev do 31, o orquestrador ainda decide 3 coisas: o dono da `P-MOBILE-SYNC-ESTOQUE-TIPOS`, o dono do resto da `P-O6R-B04-CONSUMIDORES-503` e a ordem do 67 frente ao 04b;
  - a PA-1 da Minha assinatura (item 62) está com o dono;
  - os 2 arquivos rastreados apagados na árvore principal (RP-4 do porteiro-555) são de outra sessão e existem na `main`;
  - avisos ao dono: a conta Codex 1 está em 99% da semana, e o OpenRouter está sem crédito.
- **PRs abertos na hora do registro:** #565 (seed isolado; a J-565 fechou às 13:45 por unanimidade, e o PR está em conflito com a `main`, a absorver por união), #566 (`B-ASS-09`), #567 (tela de custos), #568 (`B-SAN3-17`) e #569 (`B-ASS-08c1b`), todos em rascunho, mais o #419 e o #393 (congelados).

## Atualização 2026-11-14 (madrugada) — só o Claude, recomendações, acesso pessoal, item 67 do portão, item 50 fechado (#559), ata J-559 e cinco pendências

Registro documental de 13/11 noite e 14/11 madrugada, pelo `reg-1411-cl` (Claude Opus 5.5, redator de registro, identidade nova, nível menor declarado; sem cruzamento, pelo §C7 item 11(2)), sobre a `origin/main@729718fe` (#559) num worktree próprio; `Kpis/**` congelado e intocado. Entram em `controle/decisoes.md` três decisões do dono: a `D-CLAUDE-SOLO-1311` (13/11 ~23:12 SP, início autorizado às ~23:20: só o Claude, cadeiras em paralelo, Fable liberado, agentes até o limite da máquina com o piso de 4 GB, cruzamento `false` declarado), a `D-DONO-1311-RECOMENDACOES` (as perguntas abertas valem pela recomendação; aplicadas a A1 do `B-SAN3-17`, a P1 (A) do `B-SAN3-16` e a linha de 48 no app) e a `D-DONO-1411-ACESSO-PESSOAL` (14/11 ~01:19: não existe celular compartilhado; a 6.4 (a) do 17 cai e não nasce item de portão dela), mais o registro §A2 das 3 contradições do `B-ASS-08c1b` (H6 a H8). No `PLANO_SAN3.md`, o portão ganha o item 67 (`B-APROVACOES-DURAVEIS`, a fila de Aprovações gravada em banco), e o item 50 fica FECHADO no PR #559 (merge `729718fe`, CI da `main` `43563177471`, porteiro `porteiro-559-cl` LIBERADO COM RESSALVA); a ata `J-559-b-san3-25` entra em `omega/juntas/`, com o pós-junta, e a `P-WEB-FATURAR-OS-SEM-TELA` ganha o merge e o CI. **Portão:** 49/67 (73%, pelo piso: `floor(100 × 49 / 67) = 73`), derivado do 48/66 do registro de 13/11 noite mais o item 50, sem recontagem do zero. Em `controle/pendencias.md` nascem `P-SYNC-RAMO-DE-ROTA-PASSA-MENSAGEM` (MÉDIA), `P-SAN3-25-CANCELADA-SO-ESTA-OS-SEM-TESTE` (BAIXA), `P-INDICE-SEM-DONO-NUNCA-MARCA` (BAIXA), `P-CHECKLIST-RESPOSTA-COMPONENTE-INEXISTENTE` (MÉDIA) e `P-DONO-LINHA-DO-APP-48-OU-44` (já FECHADA), e a `P-CI-FINANCIAL-TITLE-CAS-FLAKY` ganha a 2ª ocorrência (#555, rodada `43561339543`, tentativa 1).

## Atualização 2026-11-13 (tarde e noite) — #546, #556, #547, #551, #557 e #558 na main; portão em 48/66; atas J-546, J-547, J-551, J-554 e J-557

- **Autor:** `reg-1311n-cl` (Claude Opus 5.5, redator de registro, identidade nova, nível menor declarado). A revisão fica para outro modelo, depois. **Base medida:** `origin/main@d29b3bef`, worktree próprio `w-reg1311n`. Registro documental; `Kpis/**` congelado e intocado.
- **Merges de 13/11 depois do #553 (fato; `git log origin/main`, hora do commit em SP):**
  - #546 (`B-SAN3-14`, item 34): `eeccdd27`, 10:37; porteiro `porteiro-546-cl` LIBERADO COM RESSALVA;
  - #556 (`B-ASS-08c0`, a sonda CONF530 como teste-dono): `31324f0d`, 12:53; só teste, sem porteiro (§C7 item 8(3));
  - #547 (`B-SAN3-24`, item 29): `3309ba7d`, 15:49; porteiro `porteiro-547-dp` LIBERADO COM RESSALVA;
  - #551 (`B-MATERIAL-REENVIO`, item 63): `24f7e792`, 17:03; porteiro `porteiro-551-dp` LIBERADO COM RESSALVA;
  - #557 (`B-ASS-08c-wh`, o 1º PR do item 60, que não fecha com ele): `5728df31`, 19:44; porteiro `porteiro-557-api` LIBERADO COM RESSALVA (sucessor do `porteiro-557-cdx3`, que caiu por limite); CI da `main` conferido pelo orquestrador às 20:01 (rodada `43521788979`, todos os jobs `success`);
  - #558 (`B-SAN3-24d`, a limpeza das telas legadas do Financeiro, só remoção): `d29b3bef`, 20:52; revisão simples `rev-558-api` APROVADO; porteiro `porteiro-558-cl` LIBERADO COM RESSALVA (21:30), que libera a fase C do #559.
- **Portão da versão vendável:** **48/66** (72%, pelo piso — `floor(100 × 48 / 66) = 72`; o diário do orquestrador escreveu 73%, arredondado). Fecharam hoje os itens 34 (#546), 29 (#547) e 63 (#551), marcados no §4.1 do `PLANO_SAN3.md` neste PR.
- **Abertos à noite (`gh pr view`, 22:00 SP):**
  - **#554** (`B-DB-FUSO-UTC`): rascunho, head `a3d3aeae`. A J-554 aprovou por unanimidade, e o conserto dela (`fix-554b-cl`) está no head; mas o job `backend` travou em 3 de 6 rodadas no drill `tests/b-o6r-12-regime-migration-drill-db.test.ts` (#539), e a investigação (`inv-554-cl`, corpo `agente-ci-doutor`) está em curso, com a causa e o escopo EM APURAÇÃO. Falta a conferência, o merge e o porteiro. A pergunta Q1 do dono segura a publicação em ambiente com dado real, não o merge.
  - **#555** (`B-ASS-08c1a`, o despacho seguro da cobrança): rascunho, head `141b72f2`, CI verde nos 8 jobs. Pré-revisão `prerev-555-dp` APROVADO, sem achados, com a Emenda 2.5 reproduzida; inspetor `insp-555-cl` LIBERADO COM RESSALVA (21:45, R1 a R8). A J-555 (dinheiro, junta completa, unanimidade de 3) tem as cadeiras marcadas para as 23:29.
  - **#559** (`B-SAN3-25`, item 50, faturar a OS pela web): rascunho, head `9c4c0840`, atrás da `main`. As fases A e B estão feitas (Dev T e Dev S); a fase C (`dev-25c-cl`) está em curso, com a Emenda 3 (a guarda D3 do 24d no `test:smoke`). Depois vêm a pré-revisão de outra casa e a junta completa.
- **Este PR registra:** as atas J-546, J-547 (composta das fontes, porque não havia ata formal), J-551, J-554 e J-557; 13 pendências novas, cobradas pelos porteiros 546, 547, 551 e 558, pelas atas e pelo diário do orquestrador; os fechamentos da `P-MOBILE-GUINCHO-ENTREGA-INALCANCAVEL`, da `P-ASS08C-TRUST-PROXY` e da `P-ASS08C-COTA-IP-BLOQUEADO`; a parte `titles/` da `P-FINANCE-FRONT-SOMA-DINHEIRO-PRE-EXISTENTE`; o dono da `P-AUTH-IP-ATRAS-DO-PROXY` (o go-live na AWS, leitura do redator, declarada); a nota da GATE-CHAVE (o item 63 da decisão é o 66 do §4.1); e uma ocorrência nova do B16 intermitente.
- **Fora deste PR (têm dono em outro):** a `P-FRONT-TESTE-FORA-DO-SMOKE` (PR #559); as 7 pendências do plano `B-SEC-LOG-SANITIZA` (esperam a crítica); a `P-SYNC-OS-RECIBO-EM-MEMORIA` e a `P-OS-MESMA-SITUACAO-GRAVA-EVENTO` (F0b do 10b); e o que é do #554, do #555 e do #559, que estão abertos.

## Atualização 2026-11-13 (manhã) — #552 na main, três contas Codex com login e `D-CLAUDE-CODA-40`

- **Autor:** `reg-1311-cdx3` (Codex GPT-5.6 Sol, conta 3, redator de registro, identidade declarada). A revisão fica para outro modelo, depois. **Base medida:** `origin/main@2f027fe1`, worktree próprio `w-reg1311`. Registro documental; `Kpis/**` congelado e intocado.
- **Portão da versão vendável:** 45/65 (69%, pelo piso) — `floor(100 × 45 / 65) = 69`. O PR #552 está na `main` (`2f027fe1`).
- **Em desenvolvimento:** o bloco C (`B-MATERIAL-REENVIO`, PR #551) e o fuso (`B-DB-FUSO-UTC`).
- **Capacidade:** as três contas Codex estão com login.
- **Decisão do dono:** `D-CLAUDE-CODA-40` — o Claude da sessão faz cerca de 40% das tarefas de código lançadas no dia e cobre na hora o braço que cair, travar ou ficar sem saldo; os outros 60% vão para as contas Codex, o DeepSeek e a API Claude, uma tarefa por conta de cada vez.
- **Ajustes do #552:** o dono da `P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO` e do item 63 passa a ser `B-MOBILE-GATE-CHAVE` (plano em curso; junta completa + `coordenador-de-acessos`); o teto histórico da API fica omitido no repositório público. A `P-PAINEL-HORA-DA-MEDICAO` nasce BAIXA e FECHADA no mesmo dia, com a lição de que medição silenciosamente inválida é *fail-open*.

## Atualização 2026-11-12 (noite) — decisões do dono: a GATE-CHAVE entra no portão (45/65) e o bloco do fuso fica aberto

- **Autor:** `reg-1211n-dp` (DeepSeek Pro pelo Codex CLI, redator de registro, identidade declarada). A revisão fica para outro modelo, depois. **Base medida:** `origin/main@ef4e98e7`, worktree próprio `w-reg1211n`. Registro documental; `Kpis/**` congelado e intocado.
- **Decisões do dono (12/11 21:44 SP, `D-DONO-1211-NOITE`):** *"1-autorizo / 2-<valor omitido: repositório público> de teto na api claude e no deepseek. / 3-ok"*.
  - **1 —** autorizada a linha `SUITES=` do `.github/workflows/ci.yml` (job `backend-postgres`) para `tests/b-material-sync-db.test.ts`, no `B-MATERIAL-REENVIO` (o R-C21-01 da Emenda C2.1). O dev do C pode fazer a C-F6b.
  - **2 —** o bloco `B-DB-FUSO-UTC` fica aberto, com o plano escrito (9 fatias, 6 h 20 min de dev, 1 pergunta Q1 aberta ao dono). Leitura do orquestrador, declarada (§A6): o teto dado é o sim ao bloco.
  - **3 —** o item novo do portão para a GATE-CHAVE entra: a `P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO` vira item 63 do §4.1, com bloco próprio de permissão do app, e o denominador passa de 64 para 65.
- **Portão da versão vendável:** 45/65 (69%, pelo piso) — `floor(100 × 45 / 65) = 69`. O item novo (63) segue ABERTO; os 45 fechados não mudam.
- **Bloco do material:** o `B-MATERIAL-REENVIO` segue em curso (PR #551 em rascunho, head `262cdc98`; Emendas C2.1 a C2.4 apensadas).
- **Pendências:** `P-PORTAO-ITEM-GATE-CHAVE` FECHADA; `P-DB-FUSO-DA-CONEXAO` ganhou o apenso do plano; `P-AMBIENTE-SUITE-INTEIRA-NO-WINDOWS` registrada com dono `B-FERR-AGENTES`.

## Atualização 2026-11-12 — registro de 11/11 manhã a 12/11 manhã: portão em 45/64 e as juntas J-534 a J-548

- **Autor:** `reg-1211-dp` (DeepSeek Pro pelo Codex CLI, redator de registro, identidade nova, nível menor). A revisão fica para outro modelo, depois. **Base medida:** `origin/main@3a62bd49`, worktree próprio `w-reg1211`. Registro documental; `Kpis/**` congelado e intocado.
- **Merges (fato; `git log origin/main` e `gh pr view`; hora de SP):**
  - #535 (`B-SAN3-07`, item 47): `d98481e6`, 11/11 08:32; porteiro `porteiro-535` LIBERADO COM RESSALVA;
  - #540 (`B-SAN3-19b`, itens 48 e 47 no app): `945f2002`, 11/11 10:29; porteiro `porteiro-540` LIBERADO COM RESSALVA;
  - #541 (só teste — a limpeza do `san3-08` tolera a tabela de suíte irmã): `da12fec6`, 11/11 10:50; sem porteiro (§C7 item 8(3));
  - #536 (`B-SAN3-23`, item 23, dinheiro): `c95ad4fd`, 11/11 11:10; porteiro `porteiro-536` LIBERADO COM RESSALVA;
  - #534 (`B-SAN3-26`, item 53): `68a208ad`, 11/11 15:14; porteiro `porteiro-534` LIBERADO COM RESSALVA;
  - #539 (`B-O6R-12`, item 24, dinheiro): `f5b79026`, 11/11 15:54; porteiro `porteiro-539` LIBERADO COM RESSALVA;
  - #537 (`B-O6R-09`, item 7): `81fb7d27`, 11/11 19:46; porteiro `porteiro-537b` LIBERADO COM RESSALVA;
  - #545 (`B-O6R-11d`, item 3): `a02aacce`, 11/11 20:22; porteiro `porteiro-545b` LIBERADO COM RESSALVA;
  - #544 (`B-SAN3-18`, item 16): `fd51409c`, 12/11 04:18; porteiro `porteiro-544` LIBERADO COM RESSALVA;
  - #543 (`B-USERS-SEG-DESATIVADO`): `50b782e1`, 12/11 05:22; porteiro `porteiro-543` LIBERADO;
  - #542 (`B-ASS-09a`, item 61): `bf29a86a`, 12/11 05:51; porteiro `porteiro-542` LIBERADO COM RESSALVA;
  - #549 (marco de KPI de 12/11): `7d7ffeb0`, 12/11 10:08; KPI congelado, sem porteiro;
  - #548 (`B-SAN3-15a`, itens 35 a 37): `3a62bd49`, 12/11 10:33; porteiro `porteiro-548` LIBERADO COM RESSALVA.
- **Portão da versão vendável:** 45/64 (70%), pelo `porteiro-548`. Fechados desde o registro anterior: 40 e 41 (#533), 47 (#535 no seed e #540 no app), 48 (#540), 23 (#536), 53 (#534, servidor), 24 (#539), 7 (#537), 3 (#545), 16 (#544) e 37 (#548). Os itens 35 e 36 dependem do `B-SAN3-15b`.
- **Juntas (atas versionadas neste PR):** J-534, J-535, J-536, J-537, J-539 (reconstruída por falta de ata escrita), J-540, J-542b, J-543, J-544, J-545 e J-548. As ressalvas dos porteiros foram consolidadas em `pendencias.md`, `PLANO_SAN3.md`, `decisoes.md` e nas atas (a J-537 registra o desvio de carimbo 09 < 12 e a árvore `d1df438d` = `4eaadf2e`); a entrada da `P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO` como item novo do portão não entrou no `PLANO_SAN3` e virou a pendência `P-PORTAO-ITEM-GATE-CHAVE` (pergunta ao dono).
- **Pendência sistêmica nova:** `P-DB-FUSO-DA-CONEXAO` (ALTA) — o `@prisma/adapter-pg` grava `Date` sem sufixo de fuso e o Postgres lê no `TimeZone` da sessão; o fechamento fixa a conexão em UTC (investigação `inv-543-fuso`).
- **Lições em `decisoes.md`:** a regra de terreno do `initdb` no Windows (UTC + UTF8) e a lição "teste novo de dinheiro roda 20 vezes, com o arquivo inteiro, antes da junta".

## Atualização 2026-11-11 — B-O6R-11d (o contrato da OS no app; item 3 do portão, resto do `Ω6R-QUA-004`)

- **Autor:** `dev-11d-cl` (Claude Opus 5.5, subagente da sessão, dev, nível menor; exceção declarada: Codex sem cota semanal até 16/11, API reservada para verificação, Antigravity no limite). Ramo `fix/mobile-os-contrato-b-o6r-11d`, worktree `~/w-11d`, base `origin/main@da12fec6` com o merge de `c95ad4fd` (#536).
- **O que entrega (fato, testes no diário `docs/revisoes/SAN3/B-O6R-11d-dev.md`):** codec único de status e prioridade de OS no app (lista, detalhe, status, atribuição e linha do tempo); os 3 métodos REST de OS única leem `{data}`; o PATCH só manda status do backend; o POST manda `userId`/`message`; a organização nunca vem do corpo; a ação de viatura/equipe da fila manda `user_id` e declara `expected_technician_id`, e o servidor responde conflito `technician_changed_since_action` se o técnico mudou (Q1 = A, `D-DONO-TODAS-RECOMENDACOES-1111`). Fecha o `Ω6R-QUA-004` e a `P-APP-ANTIGO-INICIAR-ROTA-DE-AGENDADA` no merge.
- **Trava de arquivo com o `B-SAN3-26` (#534), CR2-11D-02:** a ordem não estava gravada antes da F0 (medido às 10:52 SP na `origin/main`). Vale "quem mergear primeiro manda". Se o #534 entrar antes, o ramo do 11d faz merge da `main` e leva `checkinMode`/`checkinPlateTail` para o `_workOrderFromRemoteJson` (o `_workOrderFromJson`, que o #534 também edita, é apagado pelo 11d). Se o 11d entrar antes, o #534 faz o merge e re-mede por emenda as mutações dele ancoradas em `_workOrderFromRemoteJson`, `_workOrderFromJson` e `_statusPayload`.
- **Cadeia de `src/modules/mobile/mobile-work-order-sync.ts`:** `07c` → `11d` → `SAN3-16` (`PLANO_SAN3.md`).
- **Pendências do #534 com dono `B-O6R-11d`:** PR534-03 coberto (T5); `P-APP-DETALHE-OS-LARGURA-INFINITA` NÃO coberta (tela, PROIBIDO no plano); `P-CHECKIN-CARTAO-CONGELADO-NO-PULL` NÃO coberta (repositório do app, PROIBIDO, e código do #534 fora da `main`). As duas pedem emenda ou outro bloco.
- **Nível:** junta completa. KPI congelado (§C7 item 8(5)).

## Atualização 2026-11-11 — 7 PRs na main na noite de 10 → 11/11, portão em 36/64 e as juntas do #535, #534 e #537

- **Autor:** `reg-1111-cl` (Claude Opus 5.5, subagente da sessão, redator de registro, identidade nova, nível menor). A revisão é de outra identidade, ainda não feita. **Base medida:** `origin/main@a0979f51`, worktree próprio `w-reg1111`. Sem cruzamento de modelo, declarado pelo §C7 item 11(2): o Codex 1 está sem cota semanal, o Codex 2 ocupado e a API no limite do dia. Registro documental, revisão simples + CI; `Kpis/**` congelado e intocado.
- **Merges (fato; `git log origin/main` e `gh pr view`; hora de SP):**
  - #529 (registro de 10/11): `091ecde8`, 10/11 23:36;
  - #531 (governança: a P5 e o P8(c) com `D-JUNTA-PARALELA-1011` e `D-AGENTES-ATE-O-LIMITE-1011`): `9eb65ed1`, 10/11 23:53;
  - #528 (marco de KPI de 10/11: 214 blocos, vendável em 53% pelo método de `D-528-METODO-VENDAVEL`): `6f727afc`, 11/11 01:35;
  - #532 (telemetria: nenhum ponto de GPS é gravado depois do `stop()`, RN-TELE-MOBILE-05): `d0da291e`, 02:13; porteiro LIBERADO COM RESSALVA;
  - #527 (`B-USERS-ACESSO-SEG`): `07898adf`, 02:35, head aprovado `221f09fb`; porteiro LIBERADO COM RESSALVA;
  - #533 (`B-SAN3-08`, itens 40 e 41): `b6caf568`, 03:50; porteiro LIBERADO COM RESSALVA, e a conferência visual `visual-533` deu CONFERIDO;
  - #530 (`B-ASS-08b`): `a0979f51`, 06:43, head conferido `6f710cec`; porteiro LIBERADO COM RESSALVA às 07:13, com 5038 testes, 5036 pass, 0 fail e 2 pulados no `backend` e 503/503 no `backend-postgres` do objeto mergeado (R3: o corpo do PR cita números de antes do conserto).
- **Portão da versão vendável:** 36/64 (56%), pelo porteiro do #533: os itens 40 e 41 fecham pelo §5 do `PLANO_SAN3`. O painel de KPI segue congelado no marco do #528 (34/64).
- **Juntas e PRs em curso (fato até 07:41 SP, pela fonte):**
  - #535 (`B-SAN3-07`, item 47): 3/3 APROVADO às 06:34, 0 grave; a cadeira C4 (corpo do `coordenador-de-acessos`), lançada pela R-1 do inspetor, aprovou às 07:37 por login real e HTTP, e a junta fechou em **4/4 APROVADO**. A C4 achou 4 itens anteriores ao bloco, não graves: o JWT sem `tenant_role`/`tenant_roles`; o menu do técnico mostra Seguros e Estoque, que dão 403; a `navigation-matrix.md` defasada; o relato de feature provisionada. O ramo conflita só em `pendencias*.md`, e o dev o atualiza com a `main`;
  - #534 (`B-SAN3-26`, item 53): junta completa lançada às 06:23, com inspetor e 3 cadeiras em paralelo, sem cruzamento;
  - #537 (`B-O6R-09`, item 7): junta completa lançada às 06:36. Às 06:57 o **inspetor BLOQUEOU**, sem nenhuma cadeira votar. B1: faltou a cadeira 4 (Orçamento → OS, T19-T25 e MQ1-MQ9/MQm), que a Emenda 1 §5.2 do plano exige (4 cadeiras, unanimidade 4/4). B2: a porta da C2 estava ocupada pelo Postgres do dev do `B-O6R-12`. **As duas falhas são do briefing do orquestrador.** Ressalvas: R1, a `main` andou e o ramo conflita nos 3 arquivos de registro; R2, a rodada push do `backend` caiu uma vez no `san3-08-financeiro-cria-orcamento-db` (a rodada PR passou); R3, o escopo vigente é o v2 §4 + Emenda 1 §2 + 1.1 + Emenda 2; R4, o corpo `agente-dba-guardiao` tem critério impossível neste bloco (PITR); R5, o corpo do crítico não está provado pelo nome nos prompts da crítica; R6, a trava de `prisma/`, corrigida às 06:57 (`LEITURA-ORQ-1111-B-O6R-09-EMENDA-2`). Saída: o dev atualiza o ramo com a `main`, a CI roda a união, e a junta é recomposta com 4 cadeiras, portas medidas na hora do disparo e a C3 com a lente de banco, sem o corpo do DBA;
  - #536 (`B-SAN3-23`): às 06:53, a pré-revisão do Codex 2 (`prerev-536-sol`, com cruzamento) deu REPROVADO só pelo escopo (PR536-ESCOPO-01, não grave: `tests/b-san3-23-cas-retentativa.test.ts` fora do PERMITIDO, sem emenda antes). O comportamento passou: 11 mutações vermelhas pelo motivo certo, Postgres 53/53 com 0 pulo. A Emenda 2 do plano ratifica o arquivo depois do fato, declarada. A junta de dinheiro foi lançada às 06:53: inspetor, C1 e C2 no Claude, e a C3 no Codex 2 (`j536-c3-sol`, com cruzamento), que **APROVOU sem achados** às 07:39; a C1 e a C2 seguem medindo;
  - #539 (`B-O6R-12`, item 24): aberto às 07:34 pelo sucessor Claude `dev-o6r12-cl`, head `05f7bdd4` sobre `a0979f51`, com a migração recarimbada para `20260901100000`. O dev escreveu a emenda E1′ no comando do bloco, sem planejador nem crítica. A pré-revisão no Codex 2 (`prerev-539-sol`, com cruzamento), lançada às 07:39, julga a E1′;
  - #538 (este registro): a revisão `rev-538-cl` deu APROVADO às 07:41, com 5 não graves; os consertos estão neste mesmo PR.
- **Outros fatos depois das 06:49 SP (fonte):**
  - o porteiro do #530 parou no meio às 06:53, sem parecer, e foi retomado pelo id (P3/P7); deu LIBERADO COM RESSALVA às 07:13;
  - às 07:14 foram lançados os devs `dev-19b-cl` (`B-SAN3-19b`) e `dev-09a-cl` (`B-ASS-09a`), Claude com exceção declarada;
  - às 07:16 entrou a Emenda 1 do `B-USERS-SEG-DESATIVADO` (planejador em Opus, por fallback declarado do Fable), com A1 a A5 aceitos e as pendências novas que o plano manda gravar na F4 (`P-ORG-SUSPENSA-NAO-CORTA-ACESSO`, já registrada aqui, `P-SID-OBRIGATORIO` e `P-CI-LISTA-CURADA-USERS-SEG-DB`). O dev foi lançado; o PR nasce em rascunho e só sai com a resposta do dono, porque a P1 substitui a `D-USERS-2`;
  - às 07:16, a limpeza O2 do porteiro do #530: o `w-dev522` e o ramo local do #522 foram removidos, depois de conferir o #522 MERGED e a árvore do squash igual à do ramo;
  - às 07:39 foram lançados os planos do caminho crítico do app: `B-SAN3-15` (itens 35, 36 e 37), `B-SAN3-16` (item 5) e `B-SAN3-17` (itens 18 e 52), cada um num planejador-mestre em Opus, por fallback declarado do Fable.
- **Memória da máquina, o fato separado da hipótese:**
  - **Fato medido** (`painel/zumbis-pos-driver.log`, fora do repositório, pelo `conta-zumbis.ps1` a cada 30 min): o driver de vídeo da Radeon passou à versão 32.0.32015.7029, com boot às 22:49 de 10/11. De 22:56 de 10/11 a 06:57 de 11/11, os processos zumbis ficaram entre ~37 e ~70, e o commit livre entre ~16,9 GB e ~50,7 GB (17 medidas). Com o driver antigo (31.0.24002.92), eram ~145.935 às 22:30 de 10/11, 8 h 50 depois do boot; e o reinício das 13:39 de 10/11, sem trocar o driver, não estancou o vazamento (~1.300 em 31 min).
  - **Leitura do redator, declarada (§A6):** o antes e depois nesta máquina, com o reinício das 13:39 como controle, sustenta que o driver antigo era a causa. O teste A/B de desativar a Radeon não foi feito.
- **Decisões (`controle/decisoes.md`):** `D-PORTAO-7-RECOMENDACOES-1011`, `D-KPI-FLASH-PELA-API-1011`, `D-PORTAO-5-RECOMENDACOES-1111`, `D-PORTAO-3-RECOMENDACOES-1111`, a decisão do orquestrador `D-ORQ-DESATIVADO-TOKEN-BLOCO-PROPRIO-1111`, o anexo CE-P8 da `D-COBRANCA-RESPOSTAS-3110` (com o conflito da `decisoes.md:4257`, que é do complemento de 02/11, e não de 30/10) e as leituras `LEITURA-ORQ-1111-*`. As decisões das 23:03 de 10/11 já tinham entrado pelo #529.
- **Pendências (`controle/pendencias.md`):** 30 novas. Fechadas: `P-MOBILE-TELEMETRIA-TESTE-16-INSTAVEL` e a linha `P-MOBILE-TELEMETRIA-STOP-NAO-AGUARDA-TICK`, pelo #532; `P-Ω3F4C-ACTIVATION-PROMPT` e a parte do item 41 da `P-Ω3a`, pelo #533; `P-CONTRATO-EMENDA-P5-P8C`, pelo #531. Reatribuídas ao `B-ASS-08c`, pela R5 do porteiro do #530: `P-ASS08-MUTATE-SEM-GUARDA` e `P-ASS08-RECUPERADA-SEM-COBRANCA`. A `P-FLUTTER-TELEMETRIA-CASO16-HORARIO` não foi criada: a causa era a corrida, e as duas pendências do defeito já existiam.
- **Operação (fato):**
  - o Codex 1 está sem limite semanal até 16/11 15:41 SP (medido às 02:18);
  - o Codex 2 caiu pelo limite de 5 h às 02:20, no meio da bateria final do `B-O6R-12`, e voltou às 06:38; a queda só foi achada às 06:15, lendo o log; o Claude cobriu como sucessor P3 (`dev-o6r12-cl`);
  - a API está no limite do dia desde 03:23 SP e volta às 21:00 SP;
  - o sistema local foi atualizado para `b6caf568` às 04:15. Faltava o `frontend/.env` no `w-sistema`, e o login pela tela falhava desde 22:57; o arquivo (ignorado pelo git) foi copiado da árvore principal e o web, reiniciado.
- **Lições, com a regra que o orquestrador tirou de cada uma:**
  - 01:36: os replanejamentos `replano-14` e `replano-11d` gravaram só "inicio" e morreram antes do container (~2 h perdidas), e o vigia combinado saiu como "terminado". Regra: a cada vigia que termina, ler o `.status` de CADA tarefa; só a linha `fim … ec=0` conta como entrega.
  - 03:50 e 04:44: dois subagentes apagaram arquivos do scratchpad compartilhado da sessão (o `rev-533-cl`, com `rm -f` de todos os `.log` e a sobrescrita de um `mut.mjs`; o dev do #534, um `pr-body.md` de outra frente). Nada rastreado se perdeu. Regra: subpasta própria por agente, e cada um apaga só o que criou, pelo nome.
  - 06:16: o vigia do Codex não percebeu o limite no meio da execução. Regra: conferir o log de cada braço a cada hora.
  - 06:53: pela terceira vez na noite (#534, #535 e #536), o dev ampliou o próprio escopo, e às 07:34 o #539 repetiu a classe pela quarta vez, com a emenda E1′ escrita pelo dev. Regra: os prompts de dev passam a mandar parar e pedir emenda.
  - 06:57: o bloqueio do inspetor do #537 veio do briefing. Regra: o briefing tem de ler as EMENDAS do plano (a composição da junta mudou nelas), e a porta se mede na hora do disparo (`docker ps` + `netstat`), nunca se supõe livre.
- **Pedido do dono (02:01 SP):** *"as 7 horas quero o estado com artefato claude no padrão que eu gosto. vou dormir"*. O estado foi entregue às 06:40, com 11 decisões ao dono e as capturas das 3 maquetes, e o painel "ERP Estado Previsão" foi republicado.
- **Com o dono (fonte):** a ratificação da `D-RESET-AUTORIDADE-PLATAFORMA`; a P4 do `B-ASS-09a` (importar de novo um mês já publicado troca o número publicado daquele mês); as perguntas dos planos `B-SAN3-14`, `B-SAN3-18`, `B-SAN3-19b`, `B-ASS-09a` e `B-O6R-11d`; a P1 e a P2 do `B-USERS-SEG-DESATIVADO`; a E-04 e a troca do desfecho de "AB 123 CD" no A10 do #534, que estão sem ratificação.
- **Árvore principal:** `agent-orchestration/omega/juntas/J-515-b-ass-06.md` e `docs/revisoes/REGISTRO/reg-noite-0911-dev.md` aparecem apagados no disco, mas existem na `origin/main`. É resíduo de outra sessão, e este registro não os apaga.

## Atualização 2026-11-10 — #525 e #522 na main, junta do #527 e API prioritária

- **Autor:** `reg-1011-cdx` (Codex, redator de registro, identidade nova); corrigido por `red-529-cl` (Claude Opus 5.5, subagente da sessão, redator de registro, identidade nova) depois da revisão `rev-529-cl` (REPROVADO: 1 achado grave e 7 não graves). **Base medida:** `origin/main@d5ec1696`; fontes do dia copiadas somente dos caminhos nomeados no mandato. Registro documental, revisão simples + CI; `Kpis/**` congelado e intocado.
- **Merges:** o PR #525 (`B-RDV-COMPROVANTE`) entrou na `main` pelo squash `2fab491a`; o PR #522 (`B-ASS-08` parte 1) entrou pelo squash `d5ec1696`. As atas finais e os pareceres resumidos dos porteiros ficam em `omega/juntas/`; ambos os porteiros deram **LIBERADO COM RESSALVA**.
- **Memória da máquina:** fato medido: processos terminados ficaram retidos no kernel (processos zumbis: 481.462 às 10:17 SP, etiqueta `Proc`, ~84 KB de commit cada, ~40 GB fora de todo processo). A atribuição ao driver de vídeo AMD da Radeon 780M (31.0.24002.92) vem de fontes externas, com teste A/B em outras máquinas; **nesta máquina é hipótese**, ainda sem a prova, que exige administrador (desativar a Radeon e repetir a contagem). O dono autorizou *"Reiniciar somente"* (13:30 SP); depois do reinício (boot 13:39), a memória voltou (commit livre ~50 GB às 14:11), mas a Radeon seguiu ativa e o vazamento recomeçou (~1.300 zumbis em 31 min). Às 23:03 SP o dono aprovou o plano de retorno depois do driver de vídeo novo (`D-RETORNO-1011-APROVADO`).
- **PR #527 (`B-USERS-ACESSO-SEG`):** a junta foi **REPROVADA** por duas falhas graves da mesma classe: a restrição da senha provisória estava no RBAC persistente e não no portão de autenticação, deixando rotas que autorizam pelos papéis do JWT fora da trava. O plano do conserto foi criticado, emendado e o conserto está em curso; por decisão do dono, mantém a trava e entrega junto a tela mínima de troca de senha.
- **API:** a API Claude passa a ser o braço prioritário, com teto de gasto total e teto de gasto diário definidos pelo dono e sem números financeiros neste repositório público. Para o cruzamento de verificação, a API conta como modelo diferente da sessão.
- **Decisões da noite (`decisoes.md`):** as 9 recomendações dos planos B-O6R-12, B-SAN3-14 e B-SAN3-26 aceitas; as cadeiras da junta em paralelo, salvo dependência; agentes até o limite da máquina, vigiado pela saúde dela; o método do "vendável" do #528 por itens fechados (34/64 = 53%). A P5 e o P8(c) do contrato ficam para um PR de governança (`P-CONTRATO-EMENDA-P5-P8C`).

## Atualização 2026-11-10 — madrugada: #522 retido pelo CI, junta do #525, B-USERS-ACESSO-SEG aberto

- **Autor:** `reg-1011-opus` (Claude Opus 5.5, redator de registro, nível menor declarado). **Fonte:** só a ata `omega/juntas/J-522-b-ass-08-parte1.md` (EM CURSO) e as decisões abaixo, em `controle/decisoes.md`.
- **#522 (`B-ASS-08` parte 1: outbox, webhooks e repositórios do canal, desligados):** no ciclo 1, as 3 cadeiras da junta completa reprovaram (`C1-01` médio; `C2-01`, `C3-01` e `C3-02` graves). A auditoria do topo (`j522-topo-fable`) confirmou o `C2-01` como real e grave e classificou o `C1-01` como artefato de critério. O conserto único (`ass08c1`, Claude, que não achou) entrou em `0b5d7d0d`, e a conferência `conf-522` (Codex 2, outro modelo) deu **CONFERIDO** em 10/11 às 00:03 SP: os 4 achados morreram por execução, e o CI do head ficou 8/8 verde.
- **Merge retido:** com a `main` integrada no ramo (head `807deb7e`, código byte-idêntico ao conferido), o job `backend` do run `42748287192` deu 4823 testes, 4820 pass, 1 fail e 2 skipped. O vermelho é o `T-OBX-db-1` (`tests/ass-08-channel-db.test.ts:116`), intermitente: o run `pull_request` do mesmo SHA, o CI de `0b5d7d0d` e a conferência passaram. **Hipótese do orquestrador, a medir (não fato):** o "verde" desse teste seria o de duas cobranças do mesmo demonstrativo. A causa raiz está em medição (workflow `causa-raiz-t-obx-db-1`, Postgres 16 descartável próprio); defeito grave não passa, e a decisão sai da síntese.
- **Registro do #522:** pendência nova `P-ASS08-OBX5-EAGER-E-CANCEL`, aberta com dono `B-ASS-08b`. Os achados de registro `CONF-522-01` (a ata não estava no head; ela vive no PR de registro, que é este) e `CONF-522-02` (o diário do conserto diz 18 arquivos, e o diff tem 19) são não graves e não seguram o bloco. **Próximo:** síntese, triagem, conserto (se houver) por quem não achou, conferência de outro modelo, CI verde, merge e porteiro; depois a `B-ASS-08b` reaplica os commits dela sobre a `main` nova.
- **Decisões do dono:** de 09/11 ~22:20 SP, `D-ASS08B-INDICE-G14` (índice único parcial do G14 na migração do `B-ASS-08b`), `D-DESPESA-VERSAO-GESTOR-ESCONDER`, `D-NOTA-CANCEL-CODIGO-PROVEDOR` e `D-API-CLAUDE-LANCADOR-SEGURO`; de 09/11, `D-ORQ-AGENTES-ATE-O-PC-AGUENTAR-0911` (conflito §A2 com o P8(c), registrado e não consolidado no contrato); de 10/11 00:40 SP, `D-USERS-SEG-ABRIR-1011`: o dono mandou abrir o `B-USERS-ACESSO-SEG`; pela leitura declarada do orquestrador (§A6), o dev é Claude (`dev-users-seg`, Opus 5.5, nível menor) porque as 3 contas Codex estavam na junta do #525, e a pré-revisão e a junta são de outro modelo.

## Atualização 2026-11-09 — registro de 09/11 noite: #519 (B-ASS-07), #521 (registro) e #520 (B-O6R-03b) na main; #522 (B-ASS-08 parte 1) na junta

- **Autor:** `reg-0911n-opus` (Claude Opus 5.5, identidade de registro declarada, nível menor, §C7.6). Governança leve (`D-GOV-PROPORCIONAL`): um revisor independente e CI. **Base medida:** `origin/main@e7e8d678`, worktree limpo `w-reg0911n`; da árvore da sessão só se copiaram, por nome, as 2 entradas de `decisoes.md` e os 5 arquivos citados abaixo. Cada merge conferido por `gh pr view` e `gh run list --commit`.
- **#519 (`B-ASS-07`) mergeado `7d8b2b98`** (17:08 SP; head `3175ce34`; CI do merge `42690002270` verde): porta de nota fiscal, regras da reforma e adaptador Focus NFe, desligados. Junta completa 3×0, 0 grave (`omega/juntas/J-519-b-ass-07.md`); porteiro `LIBERADO COM RESSALVA` (`omega/juntas/porteiro-519-parecer.md`). A ressalva (as pendências da ata) foi paga pelo #521: as 4 `P-ASS07-*` estão em `pendencias.md`; o recorte NFE.io e PlugNotas é do `B-ASS-15` (recorte 1+1, DONO P14).
- **#521 (registro de 09/11 tarde) mergeado `89f1d38e`** (19:05 SP). No CI do merge (`42708543517`), 7 dos 8 jobs passaram; o `docker` falhou ao enviar a imagem ao GHCR (`permission_denied: write_package`), falha de ambiente, e passou no merge seguinte.
- **#520 (`B-O6R-03b`) mergeado `e7e8d678`** (20:45 SP; head aprovado `77e5ed30`, a mesma árvore do merge; CI do head 16/16 e do merge `42723037189` verdes): despesas (RDV) de verdade no app de campo. Fecha o item 30 do portão (`Ω6R-QUA-001`). Junta completa no ciclo 1: 2×1 com o veto da C2 (o 503 virava conflito, com perda de reembolso), auditoria do topo, um conserto (DeepSeek) e conferência por Claude em identidade nova, sem defeito grave (`omega/juntas/J-520-b-o6r-03b.md`). Porteiro `LIBERADO COM RESSALVA` (`omega/juntas/porteiro-520-parecer.md`); as ressalvas de registro dele são pagas por este registro, e o ramo remoto `fix/mobile-rdv-sync` já foi apagado (`git ls-remote` vazio).
- **Em voo:** o #522 (`B-ASS-08` parte 1, outbox, webhooks e repositórios do canal, desligados; head `92d644db`, CI do head 16/16, `BEHIND`) está na junta. O `B-ASS-08` parte 2 (08b) está em dev, no ramo `feat/b-ass-08b-ligacao`.
- **Decisões do dono** (copiadas literalmente para `decisoes.md`): `D-ASS08-MIGRACAO-M5` (migração aditiva M5 do `B-ASS-08`, 6 tabelas) e `D-USERS-ACESSO-REPLANO-RESPOSTAS` (D-USERS-1/2/3 do replano do `B-USERS-ACESSO`).
- **Correções de registro:** `PLANO_SAN3.md` item 30 (o fechamento citava o head `2330023f`, de antes da junta, numa célula fora da tabela; agora cita o merge `e7e8d678` dentro dela); diário do 03b, fatia K2 (`21468f73`, órfão de rebase → `7a479474`); `CLAUDE.md` e `AGENTS.md` §4 item 7 (o seletor de aparência já existe desde o #461: correção factual, §A7). A cópia da J-520 saiu sem o custo de API (repositório público).
- **Pendências:** `PR-alvo` e `bloqueia` nas 3 do #520; a evidência X4 apensada à `P-O6R-03b-VERSAO-DO-GESTOR-SEM-RECIBO`; nova `P-O6R-03b-ITEM30-SESSAO-SEM-GUARDA` (dono `B-RDV-COMPROVANTE`); `P-APARENCIA-POR-USUARIO` re-escopada para o resíduo das telas de Pátios (fonte `docs/revisoes/TELAS/B-APARENCIA-SELETOR-achado.md`); backfill do head e do merge do #520 em 2 linhas. Índice regenerado: 787 cabeçalhos, 776 IDs, 191 FECHADAS, 592 ABERTAS, 4 SEM-STATUS.
- **Próximo:** a junta do #522; na trilha REENVIOS, o B' (`B-RDV-COMPROVANTE`) vem antes do C (`B-REENVIOS-plano.md:9` e `:525`; porteiro do #520, item 8). `Kpis/**` congelado e intocado.

## Atualização 2026-11-09 — B-O6R-03b: despesas (RDV) de verdade — PR #520 aberto, item 30 fechado na autoria

- **Autor:** `dev-o6r03b-dp` (DeepSeek Pro, DP, identidade de dev declarada), retomando o ramo `fix/mobile-rdv-sync` do Codex (`dev-o6r03b-codex`), que caiu por cota após B-F3. Plano do Claude (`B-REENVIOS-plano.md` §B); pré-revisão e junta completa serão do Claude (`D-UM-FAZ-OUTRO-VERIFICA`). Base medida: `origin/main@4cd1889d`.
- **Entrega:** replay de despesa com a sessão do técnico (`syncBatchApiProvider` autenticado; sem token → `Sessionless`; carregando → `Pending`; `currentSyncUserIdProvider` lê `AuthUser.sub`, N1); payload `item.create`/`submit` com `report_id`/`category_key`/`spent_at`/`amount` e prontidão por `serverId`; `expense_sync:write` ao `field_technician` (espelho do `technician` menos `expense_receipt:attach`); conflito por ação traduzido (5 códigos) e `503`/`401` sem custo; comprovante fora do lote (local guardado; legado vira `conflict`). Fecha o item 30 (`Ω6R-QUA-001`) do portão.
- **Provas:** RB1–RB6 verdes; contrato Dart×TS contra o parser real; suíte Flutter e backend na bateria do bloco. `Kpis/**` congelado e intocado; `src/modules/expense-management/**` e `prisma/**` sem diff.
- **Registro:** `Ω6R-QUA-001`/`P-O6R-B03` FECHADOS, `P-O6R-B03-CONTRATO-CONFLITO-POR-ACAO` e `P-O6R-B03-APP-RECEIPT-ATTACH-NAO-SUPORTADO` FECHADAS, `P-RDV-COMPROVANTE-SEM-UPLOAD` aberta (dono `B-RDV-COMPROVANTE`); comando `agent-orchestration/codex/comandos/B-O6R-03b.md`; diário `docs/revisoes/REENVIOS/B-O6R-03b-dev.md`. Não depende do `B-O6R-04b` (dependência corrigida para `B-FILA-USUARIO`).
- **Apenso 2026-11-09 (registro de 09/11 noite):** PR #520 MERGEADO: head aprovado `77e5ed30`, merge `e7e8d678` (20:45 SP). Ver a entrada acima.

## Atualização 2026-11-09 — noite de 08→09/11: #515 (B-ASS-06) e #516 (marco KPI) na main, dois flaky de CI e as decisões do dia

- **Autor:** `reg-noite-0911-dp` (DeepSeek oficial, nível menor declarado, identidade de redator de registro). **Fonte:** `erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, seção "Noite de 09/11"; cada fato conferido em `git log origin/main` antes de gravar. Base medida: `origin/main@970cbbba`.
- **#516 (marco de KPI, vendável 48%) mergeado `a54f1e46`:** revisor `rev-kpi-0911` APROVADO (vendável 48% conferido). Log: `a54f1e46 chore(kpi): marco de 09/11 — 209 blocos e vendável em 48% (#516)`.
- **#515 (B-ASS-06) mergeado `970cbbba`:** junta completa APROVADO 3×0 unânime, 0 grave (cadeiras Claude Opus 4.8, dev DeepSeek, cruzamento); porteiro `LIBERADO COM RESSALVA`, com as ressalvas fechadas (branch local apagada; CI da `main` verde após rerun). Ata versionada em `agent-orchestration/omega/juntas/J-515-b-ass-06.md`.
- **CI do GitHub:** parou por cobrança (08/11 ~23:37, jobs não iniciavam); o dono tirou e depois religou a exigência dos 7 checks na regra da `main` pela UI (backup em `ci-local/ruleset-21453239-restaurar.json`); cobrança regularizada ~03:15 e tudo voltou ao normal. O CI local (`ferramentas/ci-github.sh`) foi montado e provado como reserva.
- **Dois flaky de CI registrados:** `P-CI-FLUTTER-LIBSQLITE3-FLAKY` (job `flutter`, download corrompido do `libsqlite3.x64.linux.so`, atingiu o #515 2× e o #516; rerun resolve) e `P-CI-FINANCIAL-TITLE-CAS-FLAKY` (`financial-title-status-cas-db`, barreira K11, falhou 1× na `main` por corrida e passou no rerun).
- **Decisões do dono de 09/11:** `D-CI-GITHUB-COBRANCA-0911` (tirar/religar a exigência de CI conforme a cobrança), `D-CHECKUP-CONCLUSAO` (cada tarefa limpa só o que criou, Docker/gradle por coordenação) e `D-PLANO-BRACOS-V3-0911` (plano v3 dos braços: DeepSeek teto US$ 2, Claude coordena e cobre, Codex volta 15:32).
- **Próximo:** o porteiro liberou o `B-ASS-07` (porta de nota fiscal + Focus NFe, desligado) como próximo alvo.

## Atualização 2026-11-08 — B-FILA-USUARIO: fila de sincronização do app por usuário (PR #512 aberto; conserto da pré-revisão feito, à espera da junta completa)

- **Conserto da pré-revisão (`prerev-512-opus`, REPROVADO: A1 grave, A2–A4 não graves; Emenda 1 ao §A do plano):** feito por `dev-filausr-claude` (Claude Opus 5.5, identidade nova de dev, cobrindo o `dev-filausr-argon`, que caiu por cota). A1: o decorador `UserScopedSyncQueueRepository` passa a aceitar, numa ação de outro dono (inclusive a legada), só o mapeamento do `server_id` da criação de OS. Assim o passe não aborta mais, e a dependente sai já com o `server_id` quando o dono dela está na sessão. A prova é `test/core/sync/bfilausuario_dependente_de_outro_dono_test.dart`: 4 casos, 3 vermelhos em `71861445` e verdes depois, com mutação literal. A3: `PLANO_SAN3.md` em 64 bloqueantes / 51 blocos. A4: pendência `P-FILA-USUARIO-CONFLITO-DE-OUTRO-USUARIO`, dono `B-FILA-USUARIO-2`. A2 aceito pela emenda. Diário: `docs/revisoes/REENVIOS/B-FILA-USUARIO-dev.md`, seção "CONSERTO PRÉ-REVISÃO".

- **Autor:** `dev-filausr-argon` (Gemini 4 Argon via Antigravity, nível menor declarado, identidade exclusiva de dev; plano do Claude; pré-revisão e junta completa por Claude, `D-UM-FAZ-OUTRO-VERIFICA`). **Base medida:** `origin/main@04bb0e17`, worktree dedicado `w-filausr`, ramo `fix/mobile-fila-por-usuario`.
- **Entrega (fatias A-F0 a A-F7):** `SyncAction.userId` + codec JSON + carimbo em `SyncActionFactory` via `currentSyncUserIdProvider` (`authStateProvider` / `AuthUser.sub`, nunca `bootstrapSessionProvider` — N1); migração aditiva Drift `13 → 14` (`user_id TEXT` em `sync_actions`); `UserScopedSyncQueueRepository` nos 4 replays e em `workOrderConflictResolutionServiceProvider` (`SyncOwnershipError`, S-n6), mantendo `actionsForTenant` integral para retenção de OS/vistoria; `SyncScreen` particionada em minhas ações, contagem discreta de outros usuários e cartões de legado (`Assumir` com trava S-n7; `Descartar` omitido para despesa por `D-DESPESA-SEM-DESCARTAR` e confirmado por `_confirmDiscard`).
- **Provas:** vermelhos-controle medidos em `origin/main` (`04bb0e17`), 19 testes novos (`RA1` 3, `RA2` 3, `RA3` 4, `RA4` 5, `RA5` 4 → suíte Flutter `N = 998` → `M = 1017`, zero falhas, zero skips) e todas as 15 mutações (`M-A1..M-A15`) provadas vermelhas e revertidas com `git diff --quiet = 0`.
- **Registro:** `P-O6R-B03-FILA-POR-USUARIO` fechada na autoria (destravando `B-O6R-03b` e `B-MATERIAL-REENVIO`), apenso em `P-O6R-B03`, índice regenerado sem contradições, item 64 e linha `B-FILA-USUARIO` em `PLANO_SAN3.md`, contrato atualizado em `docs/mobile-sync-contracts.md`, plano copiado em `omega/planos/B-REENVIOS-plano.md` e diário espelhado em `omega/juntas/votos/B-FILA-USUARIO/00-dev.md`. `Kpis/**` e `src/**` intocados.

## Atualização 2026-11-04 — registro de 04/11: item 54 fechado, resíduos do #497 e do #496, braços por API

- **Autor:** `reg-0411-opus`, Claude Opus, nível menor declarado, identidade nova (o Codex está sem limite). **Base medida:** `origin/main@0c3c7826`, já com os PRs #494, #497, #496, #499, #500 e #501. As seções do `REGISTRO-PENDENTE.md` de 03/11 à noite e de 04/11 foram confrontadas com `decisoes.md` e `pendencias.md` da `origin/main`; o que o #496 e o #497 já levaram não foi duplicado.
- **No ar desde o último registro:** #494 (`B-SAN3-10c`, guard de frescor do painel, merge `4f260796`), #497 (`B-ASS-00`, `b10e539a`), #496 (registro de 03/11, `af46b20a`), #499 (`B-MOBILE-INTERNET-RELEASE`, `8d7a99ff`), #500 (`B-SAN3-10b`, item 44 PARCIAL, `9bb0074b`) e #501 (marco de KPI de 04/11, `0c3c7826`).
- **Gate (`PLANO_SAN3.md` §4.1):** **item 54 FECHADO** — `P-KPI-ROADMAP-CONGELADO` e `P-KPI-RECENT-CONGELADO` com o #494 (25 testes, R0 `ok` no CI do merge `41739911616`) e o #501, o primeiro marco escrito com o guard já na `main` (25 `ok`, 0 `not ok` no CI do head `f1b9ef3c`). O item 44 segue PARCIAL.
- **Decisões do dono, com fala literal:** `D-ANTIGRAVITY-CLAUDE-GPT-0311`, `D-CONFERENCIA-APARENCIAS-PELO-ORQUESTRADOR` (conflito §A2 com o §C7 item 11, registrado; falta PR de governança), `D-BRACOS-POR-API-0411`, `D-NEMOTRON-0411`, `D-OPENROUTER-EXCECAO-0411`, `D-SEM-GPT-OSS-GROQ-0411` e `D-BRACOS-SEM-SANDBOX-0411`. Registros: `REGISTRO-FILA-ORFA-0311`, `REGISTRO-CONF-493-0311`, `REGISTRO-PROMPT-APP-CAMPO-0411` (o prompt fica fora do repositório) e `REGISTRO-0411-ITEM44-499-500-501`.
- **Erratas:** `ERRATA-0411-REV496` (F-1, F-2, C-1, C-2 e H-1 do `rev-496-opus`; a ata do #488 ganhou "Quedas (P6)" e a contagem certa da redação) e `ERRATA-0411-ASS00` (N2 e N3). O ramo remoto `demo/investidor` segue no `origin`, como pergunta ao dono.
- **Pendências novas (13):** `P-ASS00-RESIDUOS-CONFERENCIA` (PARCIAL), `P-MOBILE-ROTAS-SEM-SERVIDOR`, `P-MOBILE-SYNC-ESTOQUE-TIPOS`, `P-MOBILE-STATUS-NOMES`, `P-RBAC-FIELD-TECHNICIAN-DESPESA`, `P-OS-TIPO-GUINCHO-PRESTADOR`, `P-AUTH-TOKEN-LOCAL-CLAIMS`, `P-API-ENVELOPES-IRREGULARES`, `P-WEB-SHELL-CELULAR-ROLA-DE-LADO`, `P-SAN3-10B-BATERIA-B8-FORMATOS`, `P-SAN3-10B-OP8-PASSO6`, `P-KPI-PAINEL-EXPLICA-DENOMINADOR` e `P-MOBILE-SEM-PERMISSAO-INTERNET-RELEASE` (nasce FECHADA pelo #499). Já estavam na `main`: `P-KPI-FRESCOR-BORDAS-ANCORA`, `P-SAN3-10B-F4-SEED-ISOLADO`, `P-CLOUD-BILLING-3-APARENCIAS`, `P-OS-VISTORIA-NO-DETALHE` e `P-OS-DESPACHO-NOME-E-LINHA-DO-TEMPO`. Índice: 761 cabeçalhos, 750 IDs, 182 FECHADAS, 575 ABERTAS.
- **Escopo:** somente `agent-orchestration/**` e a linha do item 54 em `docs/revisoes/SAN3/PLANO_SAN3.md`; KPI continua congelado.

## Atualização 2026-11-03 — cauda do registro, ata do #488 e decisões posteriores ao #489

- **Autor:** `reg-0311-sol`, Codex Sol, nível menor declarado, esforço medium. **Base medida:** `origin/main@c6195c12`, já com os PRs #482, #489, #488 e #495. O `REGISTRO-PENDENTE.md` inteiro foi confrontado com `decisoes.md`, `pendencias.md` e `git log origin/main`; o conteúdo já levado por #482/#489 não foi duplicado.
- **Ata do #488:** `omega/juntas/J-B-PATIO-REC-01-PR488.md`; briefing, inspetor, três votos/evidências, pré-revisão recuperada, conferência e porteiro em `omega/juntas/votos/B-PATIO-REC-01-PR488/`. Head aprovado `f472aab1`, merge `36ad6aa7`, 16/16 checks verdes no head. A junta reprovou o objeto inicial por C2-2 grave; K1–K3 foram conferidos sem grave remanescente; porteiro `LIBERADO COM RESSALVA` para B-ASS-00.
- **Decisões literais registradas:** implementação das seis telas restantes da trilha de três aparências pelo Claude; respostas de Usuários/Auditoria/Pátios; cruzamento de modelos quando houver limite e identidade nova disponível quando não houver; conta 3 e Codex Sol em esforço `medium` nas três contas; pergunta sobre Cloud Billing; fechamento dos PRs parados da demo.
- **Porteiros/revisões:** ressalvas do porteiro da demo e do #487 viraram pendências; `P-SAN3-21-PERFIL-LOGISTICO` foi ampliada pela revisão do #487; as seis observações baixas de `rev-489-opus` foram registradas em `ERRATA-0311-REV489`; #493 e #494 continuam abertos, conforme `gh pr view`, com suas triagens registradas.
- **Pendências novas:** `P-DEMOFIX-TESTE-REQUISITO-TOGGLE`, `P-DESPACHOS-UUID-OPERADOR`, `P-DESPACHOS-NOME-TECNICO-BACKEND`, `P-PATIO-MINIMAPA-SEM-CARREGANDO`, `P-PATIO-DOSSIE-SEM-VAGA-PISCA`, `P-PATIO-LISTPROCESSES-ERRO-VIRA-VAZIO`, `P-SAN3-19-PLACEHOLDER-CHAVE-CRUA`, `P-CLOUD-BILLING-3-APARENCIAS`, três ressalvas do #488, `P-OS-VISTORIA-NO-DETALHE`, `P-OS-DESPACHO-NOME-E-LINHA-DO-TEMPO` e `P-KPI-FRESCOR-BORDAS-ANCORA`, todas com status, dono e PR-alvo.
- **Escopo:** somente `agent-orchestration/**`; sem Docker, `npm ci`, código, testes, Prisma, KPI, contratos raiz, lockfiles, credencial ou conteúdo comercial.

## Atualização 2026-11-03 — registro de 03/11: #484, #486 e #485 no ar, junta do #484, decisões do pátio e dos braços

- **Base medida:** `origin/main@e7dcbbb7`, merge do #484. As seções do `REGISTRO-PENDENTE.md` a partir de "Dono, 02/11 ~23:45 SP" foram confrontadas com `decisoes.md`, `pendencias.md`, `PLANO_SAN3.md` e o histórico; o que já estava na `main` (a fala da Q11c, levada pelo #485; a `P-SAN303-TAG-DESCONHECIDA`, criada pelo #484) não foi duplicado.
- **No ar:** #486 (`B-SAN3-21`, merge `5da03cac`), #485 (registro de 02/11, merge `ceb62a07`) e #484 (`B-SAN3-03`, merge `e7dcbbb7`). O #487 (`B-SAN3-19`) está aberto, em revisão.
- **Gate (`PLANO_SAN3.md` §4.1):** itens **25 e 26 FECHADOS** pelo #484 (head `35367753`, CI do merge `41647952407`; o item 25 foi medido pelo critério dele no TAP do merge) e **49 FECHADO** pelo #486 (head `03012d66`, CI do merge `41631321827`, `310/42 → 0`). O item 48 segue aberto (o #487 é proposta). A dependência residual `B-O6R-03b` saiu da linha do `B-SAN3-19`.
- **Junta do #484:** ata `omega/juntas/J-B-SAN3-03-PR484.md`, com inspetor, cadeiras, quem achou, planejou, consertou e conferiu, as duas quedas e o fluxo rápido; votos e evidências em `omega/juntas/votos/B-SAN3-03-PR484/`.
- **Decisões:** `D-PATIO-RESPOSTAS-0211` (as 22 respostas, a Q12 e a Q-NOTA, literais), `D-BRACOS-0211-0311` (Copilot fora, Codex em `high`, Sol por padrão e Astra em demanda alta, Claude cobre a conta 1, Antigravity com Opus 5.5), `D-SAN303-TAG-DESCONHECIDA` (leitura do orquestrador), `D-ROTULO-MANAGER-GESTOR-OPERACIONAL` (proposta no #487) e `ERRATA-0311` (O-1, O-2, O-3 do #485 e o "comentário do dono" do porteiro do #486).
- **Pendências novas:** `P-SAN303-HOMOGLIFO-NOME`, `P-SAN303-TESTE-TAG-INVISIVEL`, `P-SAN3-21-PERFIL-LOGISTICO`, `P-WEB-LOGIN-MENSAGEM-TENANT`, `P-FRONT-SMOKE-ACOES-DESPACHO-VACUO`, `P-MOBILE-TITULOS-SEM-ACENTO`, `P-MOBILE-ROTULO-PAPEIS-FORA-DO-MAPA` e `P-MOBILE-IOS-CFBUNDLENAME-17`, todas com status, dono e PR-alvo. Fechadas: `P-028` e `P-Ω3F2B-ACENTOS`. As cinco entradas fechadas pelo #484 ganharam head, merge, data do merge e CI.
- **Escopo:** somente `agent-orchestration/**` e `docs/revisoes/SAN3/PLANO_SAN3.md`; KPI continua congelado.

## Atualização 2026-11-02 — segundo registro do dia e ata do PR #483

- **Base medida:** `origin/main@7c89c73b`, merge do #483. O `REGISTRO-PENDENTE.md` foi confrontado por seção com `decisoes.md`, `pendencias.md` e o histórico; o que #475, #479, #480 e #482 já levaram não foi duplicado.
- **Decisões e registros novos:** Fable suspenso e topo em Opus Ultra Code; meios obrigatórios de pagamento do pátio (débito, crédito e Pix), contas que condicionam a liberação e a correção factual de que Iugu não aceita débito; CNPJ/conta de um cliente com 100 filiais-organizações; dois modos de APIs (compartilhado e individual); credenciais do administrador sob trava da plataforma; somente APIs validadas, com Asaas e Focus no MVP; filial sem assinatura, vendo apenas uso e custo.
- **Pendências novas:** `P-PATIOS-VAGAS-DOSSIE-3-APARENCIAS` e os dois conflitos §A2, sem consolidação: recebimento/repasse e assinatura da filial. O CAS de título aponta para `P-TK11H-BARREIRA-FASE`, cuja entrada é criada pelo PR #484 por mandato da Emenda 2; o #485 não cria a mesma pendência. As seis demais telas do pátio foram apensadas a `P-APARENCIA-POR-USUARIO`.
- **Conflitos §A2 adicionais, registrados e não resolvidos:** Q8/Q10 da v2 do pátio; a premissa de recebimento de terceiros da `P-LEGAL-RECEBIMENTO-DE-TERCEIROS`; e os planos de cobrança e assinatura que modelam conta, perfil fiscal ou nota por organização. Por decisão literal do dono às ~23:45 SP de 02/11, a `P-LEGAL-RECEBIMENTO-DE-TERCEIROS` segue aberta para o parecer posterior, mas deixou de bloquear a produção.
- **Porteiro do #464, ressalva 4 registrada:** `DEEP_CLEAN=1` somente sem junta rodando, pois `image prune -af` remove as imagens `postgres:16` e `redis:7` das cadeiras.
- **PR #483:** ata `omega/juntas/J-B-O6R-11-PR483.md` e conjunto probatório em `omega/juntas/votos/B-O6R-11-PR483/`. O porteiro foi `LIBERADO COM RESSALVA`; a falta da ata é paga neste registro. Merge `7c89c73b`, head aprovado `df84cd81`.
- **Escopo:** somente `agent-orchestration/**`; KPI continua congelado.

## Atualização 2026-11-02 — B-O6R-11, 1º PR do corte: fatias prontas, PR a abrir

Ramo `fix/mobile-fila-duravel-b-o6r-11`. Fatias F0–F4c, F-S0, F-T, F-S1a, F-S1a', F-S1b, F-S1b', F5 e F6c feitas; a F7c abre o PR. Suíte Flutter `+969` (N = 905). Fecha `Ω6R-QUA-005`; `QUA-004` → `B-O6R-11d`; a metade `failed` de `P-MOBILE-SYNC-FAILED-SEM-DESCARTE` fica PARCIAL; a sonda P4 deu **B** (não reproduz; `P-MOBILE-SYNC-SCREEN-RETRATO-VELHO`, BAIXA). Novas: `P-MOBILE-SYNC-INTERROMPIDO-REENVIO-MANUAL` (→ `B-O6R-11c`), `P-O6R11-TEXTOS-FORA-DE-D-T` (→ `B-SAN3-19`), o índice `P-O6R-B11-PENDENCIAS-DO-RAMO-388` e 3 portadas do ramo do #388.

**Declarado:** o gestor só vê a despesa depois do 3º PR (`B-O6R-03b`); o item 30 (`Ω6R-QUA-001`) segue aberto; KPI congelado. A despesa não vira erro e não tem Descartar; sai na passada seguinte ao 3º PR se tiver usuário; a gravada antes do 2º PR sai depois de Assumir. As decisões `D-DESPESA-SEM-DESCARTAR`, `D-PRODUTO-PREMIUM-SEM-GAMBIARRA`, `D-P14-ASAAS-FOCUS` e `D-COBRANCA-RESPOSTAS-3110` já estão na `main` e não foram duplicadas.

## Estado em 2026-11-02 — #477, #480 e #481 mergeados; B-O6R-11 na Emenda 4; trabalho na RYZENCASA

- **PRs no ar, conferidos por `gh pr view`:** #481 mergeado em `67f0655f` (marco de KPI de 02/11); #477 mergeado em `3d64ac34` (B-AV-REAL); #480 mergeado em `1cdb8aa8` (`D-UM-FAZ-OUTRO-VERIFICA` incorporada ao contrato). O #480 é governança/registro e não recebe porteiro, por `D-GOV-PROPORCIONAL`, §C7 item 8(3).
- **Porteiro do #477:** `LIBERADO COM RESSALVA`. O registro obsoleto abaixo fica preservado como histórico e é substituído por este estado: a conferência aprovou o objeto final, e a ata existe em `agent-orchestration/omega/juntas/J-B-AV-REAL.md`. O item 27 do portão continua aberto até o serviço responder no ambiente real. Fonte: `erp-pausa-2026-10-03/revisoes/porteiro-477-parecer.md:192-198`.
- **B-O6R-11:** Emenda 4 em execução no ramo `fix/mobile-fila-duravel-b-o6r-11`, head remoto `0c7f421c` no início desta tarefa (02/11 ~04:40 SP; depois disso a fatia visual foi feita: `61ccf2ab`, `cad1c1cb`). F-S0, F-T, F-S1a e F-S1a' estão prontas; a última suíte Flutter registrada passou `+954`; a fatia visual está com o Claude. Fonte: `agent-orchestration/omega/juntas/votos/B-O6R-11-c3/00-dev.md`, RETOMADAS 5 a 7 e pausa subsequente; `git ls-remote origin refs/heads/fix/mobile-fila-duravel-b-o6r-11`.
- **Máquina de trabalho:** o trabalho migrou da N3SOH82 para a RYZENCASA. A Fase 2 foi aprovada pelo dono com ressalvas, registradas na linha de base (mensagem do dono à sessão de 01/11, transmitida pelo orquestrador; confirmação de estado em `erp-pausa-2026-10-03/painel/estado.json:32`). Nesta máquina, a régua da suíte backend é Linux com `docker`, na mesma forma do CI; o Windows fica como referência com 8 falhas conhecidas, nomeadas em `erp-pausa-2026-10-03/ferramentas/baseline-maquina-nova.md:25-44`. As ressalvas e os tetos medidos — ainda descritos na linha de base antes da aprovação — estão nas linhas 59-97 e 115-117 da mesma fonte. Não há caminho de perfil, conta, token ou segredo copiado neste registro.

## Estado em 2026-10-31, ~23:00 SP — auditoria da orquestração e §C7 item 11

A auditoria do último upgrade (pacote de 30/10, com o item 10 do PR #475) sobre o `B-AV-REAL` fechou em **"não comprovado"**: com N = 1 junta aberta e nenhuma conferência de verificador, não dá para afirmar nem negar o efeito do pacote em defeitos, e o ataque derrubou o "a evidência aponta o contrário" da análise, além da M2 e da M7 como estavam escritas. **Nada do item 10 foi revertido.** O dono acrescentou o cruzamento entre modelos (`D-UM-FAZ-OUTRO-VERIFICA`), que entra como §C7 item 11 em `CLAUDE.md` e `AGENTS.md` e vale por decisão dele, não pela evidência; a medição é `P-AUDITORIA-MEDIR-CRUZAMENTO`. Os relatórios ficam fora do repositório, em `erp-pausa-2026-10-03/revisoes/auditoria-orquestracao-3110/`, com cópia de `04-analise.md` e `05-ataque.md` em `agent-orchestration/omega/auditoria-orquestracao-2026-10-31/`. As respostas de cobrança da mesma noite estão em `D-COBRANCA-RESPOSTAS-3110`, `D-P14-ASAAS-FOCUS`, `D-DESPESA-SEM-DESCARTAR`, `D-PLATAFORMA-RECEBE-E-REPASSA` e `D-TABELA-CUSTOS-API-REPASSE`; P2 e P3 seguem abertas, e o parecer antes de ligar o recebimento é `P-LEGAL-RECEBIMENTO-DE-TERCEIROS`.

## Estado em 2026-10-31, noite

- **HISTÓRICO, substituído pelo estado de 02/11 acima — B-AV-REAL:** PR #477 aberto. A junta reprovou por unanimidade no objeto `2746eb60`, com 3 bloqueantes e nenhum grave; emenda do conserto em andamento; ata ainda não escrita. O estado corrente é merge `3d64ac34`, conferência aprovada e ata `J-B-AV-REAL.md` existente.
- **B-O6R-11:** ramo `fix/mobile-fila-duravel-b-o6r-11`; F0 e F1 feitas. A F1 achou que o guard herdado acusa `_serial` do `B-SAN3-13`; Emenda 3 fora do repositório, com cópia prevista no próprio bloco.
- **Distribuição dos braços:** vale por último a fala do dono registrada em `D-CODEX-ZERA-CONTA-2-E-ARGON`: Codex 1, Codex 2 e Argon, uma tarefa para cada, com o Claude na orquestração ou codando quando necessário.

## Atualização 2026-10-31 — B-SAN3-12c mergeado; porteiro BLOQUEADO por registro pós-merge

O PR #474 foi mergeado: head aprovado `ccfd4e3b`, squash merge `2b65f51a` e CI de push `41207658016` verde. O porteiro pós-merge declarou **BLOQUEADO** porque os itens 28/55 e as duas pendências do Financeiro ainda constavam abertos, e o estado/log ainda descrevia o PR como aberto; o bloqueante de limpeza foi resolvido e `git ls-remote --heads origin feat/web-financeiro-aparencias-b-c` retornou vazio. Este registro fecha por fato os itens 28/55 e atualiza o estado pós-merge. A sequência do marco KPI #473 também foi cumprida: merge `45435ab9`.

## Atualização 2026-10-30 — B-SAN3-12c: visual de B e C refeito, pronto para o ciclo 2 de revisão (PR #474)

`dev-san312c-visual-opus` (Claude Opus, nível menor declarado) refez B e C sobre a referência aprovada, por ordem do dono. Medido em navegador nas 3 larguras: sem rolagem horizontal, gap do cabeçalho em 20 px, hover e foco em todo controle, 5 estados em B e C. Smoke frontend 1556/1556 e check verde em Node 22. Régua seguinte: revisor independente + `cognicao-visual` + CI no novo head. Novas pendências, sem bloqueio: `P-SAN3-12C-RESSALVAS-UM-TIPO-POR-VEZ`, `P-SAN3-12C-CONFERENCIA-ROTULO-DO-FORM`, `P-SAN3-12C-CABECALHO-A-24PX`.

## Atualização 2026-10-29 — B-SAN3-12c pronto para revisão (PR #474)

`dev-san312c-sol` concluiu as aparências B/C do Financeiro no ramo `feat/web-financeiro-aparencias-b-c`. Bateria
final: dirigida 180/180; smoke frontend 1530/1530 em Node 22.14.0 e 1530/1530 em Node 20.19.5; check/build verdes.
Régua seguinte: revisor independente + `cognicao-visual` + CI. A validação visual real permanece com
`cognicao-visual`, pois não havia Chrome/Edge/Chromium local. CE-4 braço 1 e marco KPI #473 seguem abertos.

## Atualização 2026-10-28 — B-SAN3-12c FATIA 1 aberta

`dev-san312c-sol` (Codex CLI, GPT-5.6 Sol, esforço medium, nível menor declarado) criou o ramo `feat/web-financeiro-aparencias-b-c` no head-base `3c27f1bf`, worktree isolado `~/w-san312c`, e versionou a Emenda E5. Dependências próprias instaladas sem junction; baseline financeiro **122/122** e smoke frontend **1482/1482** no Node 22 absoluto. Próxima: FATIA 2, resumo incompleto não vira zero. `Kpis/**` continua congelado; marco acompanha o PR #473 após merge + porteiro do 12c.

## Atualização 2026-10-25 — B-SAN3-12a (dev `dev-san312a-opus`, Claude Opus): backend de dinheiro do web financeiro — PARADO por premissa falsificada

Ramo `feat/web-financeiro-baixa-e-contas-12a` (de `origin/main` `8a7885f4`), PR em **rascunho**. Implementado todo o escopo PERMITIDO do
§7.1 do plano v3 (recusa da baixa com cheque pendente + re-check sob o lock; vínculo só do valor exato com o título travado;
`unlink-title`; cancelar/excluir vinculado é troca; desfazer conciliação com permissão ou política; CAS obrigatório por estado lógico;
agregado no fuso do negócio; campos de DTO; migração de dados com drill). A execução falsificou o inventário do PERMITIDO: testes e
fixtures FORA dele quebram por construção (`P-SAN3-12A-PLANO-FALSIFICADO-ESCOPO`). Relatório com comandos e saídas:
`docs/revisoes/SAN3/B-SAN3-12a-dev.md`. Próximo: emenda do plano (orquestrador + planejador), não a junta.

**Retomada 2026-10-25 (mesmo dev):** Emendas E1 + E1-bis aplicadas (A27 CAS do título lido, D1, A28, F1–F5, B1, B2); relatório E10–E14. O PR #459 sai de rascunho pelo orquestrador depois da CI verde no head (B1-1).

## Atualização 2026-10-25 — B-GUARD-MIGRACAO: o guard de migração com transação explícita entra no `npm test`

Bloco de ferramenta (`D-GOV-PROPORCIONAL` (1): revisor independente + CI). `scripts/migration-transaction-guard.mjs` (G0–G7) reprova migração nova multi-sentença sem `BEGIN;`/`COMMIT;` ou sem drill que a cite (`D-MIGRACAO-COM-TRANSACAO-EXPLICITA`); PR #458 aberto no ramo `chore/guard-migracao-transacao`, aguarda o revisor. Próximo da trilha: `B-DRILL-GENERICO-POR-PREFIXO`.

## Atualização 2026-10-10 — B-O6R-04a: Retomada 2026-10-10

Retomado por ordem do dono (`D-ORDEM-NOITE-2026-10-10`), que revoga para o #389 o estacionamento de 08/10. O plano é
a seção "## Retomada 2026-10-10 (planejador-retomada-b-o6r-04a)" de `agent-orchestration/omega/planos/B-O6R-04a-plano.md`;
as decisões do orquestrador estão na Emenda 6 de `agent-orchestration/codex/comandos/B-O6R-04a-inventory-consistency.md`.
O passo 1 (integração da `main`) é do dev de integração, com relatório em
`agent-orchestration/omega/juntas/votos/B-O6R-04a/00-dev-integracao.md`. A ata do ciclo 1 está **reconstituída** em
`agent-orchestration/omega/reprovacoes/R-B-O6R-04a-ciclo1.md`. Próximo: inspetor de terreno e junta do ciclo 2 (régua completa).

## Atualização 2026-10-02 — B-SAN3-01b (tarefa de nuvem, dev): as guardas da propriedade que o B-SAN3-01 fechou — ENTREGUE no ramo, aguarda inspetor/junta/PR

**Ramo `fix/web-guarda-por-alcance-e-estado-da-pagina`, desenvolvido na NUVEM** (claude.ai/code, Linux, Node 22.22.0 + Node 20.20.0
para paridade com a CI) pelo `dev-b-san3-01b` (identidade nova, §C7.4-bis), a partir do plano
`docs/revisoes/SAN3/B-SAN3-01b-plano.md` e do mandato `omega/juntas/votos/B-SAN3-01b/00-mandatos/dev.md`. **Sem PR, sem merge**
(a nuvem só empurra o ramo; o orquestrador local abre o PR, convoca o inspetor e a junta — unanimidade de 3, §C7.1-ter(b)).
Relatório incremental do dev, com comando e saída de cada medição: `omega/juntas/votos/B-SAN3-01b/DEV-relatorio.md`.

**Entregue (E1–E7 do plano):** (i) `frontend/tests/work-orders-page-live.test.tsx` (novo, 13 casos) — a `WorkOrdersPage` REAL
com o hook REAL rodando efeitos sobre um DOM mínimo escrito no próprio teste (zero dependência), `fetch` com os bytes do
backend; `[W1]`/`[W2]` por comportamento (lista e detalhe), `[GB1]`–`[GB3]` com os 13 papéis de `ROLE_PERMISSIONS` executado;
(ii) `[G1]` de `work-orders-honest-errors.test.tsx` por alcance em profundidade arbitrária + fecho de import + arquivo de
fronteira, `[G1b]` novo (entidade fabricada inline), `[G2]` 29 formas, `[G3]` em disco; os `[W1]`/`[W2]` de regex saem;
(iii) os três cabeçalhos dizem o que o guard prova e o que não prova (só comentário); (iv) "Nova OS" do cabeçalho só com
`work_orders:create`; (v) `test:smoke` ganha o arquivo novo; (vi) KPI no próprio PR; (vii) este registro.

**Medido no head da entrega:** bloco **79/79** (13 + 66), `tsc` ec=0, smoke **1214/1214** (Node 22 E Node 20), build ec=0;
`[G1]` raízes=81 (64/16 + 1), fecho=48, 20 referências guardadas, 0 vazamentos; `[G1b]` 19 literais legítimos, 0 com identidade.
**Vermelho-controle no head-base:** arquivo vivo 11/13 — `[GB1]`/`[GB2]` vermelhos, 7 papéis (`technician, viewer, finance,
inventory, field_technician, auditor, support`). **Mutações do §7** (runner em `DEV-relatorio.md` §M, com restauro provado por hash):
`N-PG-PAINEL`, `N-PG-KPI`, `N-W1TXT`, `N-W2TXT`, `N-BARREL2`, `N-LITERAL`, `N-FORA-RAIZ` — todas VERDES no head-base do `B-SAN3-01`
— ficam VERMELHAS no bloco e no smoke; `N-S1ERR` fica verde (§13 N2, pendência nomeada).

**Falsificações do plano, registradas (nenhum desvio silencioso):** a `origin/main` avançou de `3b1fe0f9` para `4ab9d232`
(#397/#398) — a linha de base reproduz (67 · 1202), mas `blocks_completed` publicado é 169, logo o KPI conta **169 → 170**;
a 1ª versão do arnês vivo contaminava os casos seguintes de um caso vermelho (corrigido com `withPage()`; só o arquivo de teste).

**Pendências:** FECHADAS `P-SAN3-01B-PAGINA-NAO-AMARRADA-AO-ESTADO`, `P-SAN3-01B-GUARD-ALCANCE-MENOR-QUE-AS-RAIZES`,
`P-SAN3-01B-VIGIA-TEXTUAL-DA-FIACAO`, `P-SAN3-01-NOVA-OS-SEM-GATE-NO-BOTAO`; ABERTAS com dono `P-SAN3-01B-FIACAO-DO-CREATE-TEXTUAL`
(`B-SAN3-10`), `P-SAN3-01B-PAGINA-FIACAO-DE-INTERACAO` (fila pós-gate), `P-SAN3-01B-GUARD-DE-ROTA-COM-ATALHO-DE-PLATAFORMA`
(`B-SAN3-06a`). **Travas de mesmo arquivo (§12 R6 do plano):** `SAN3-08`, `SAN3-25` e `SAN3-21` não abrem ramo antes do merge deste.

**Próximo passo (orquestrador local):** `gh pr create` (preencher `release.pr` no KPI) → `inspetor-de-terreno-da-junta` (check-runs
concluídos no head) → junta C1 `guardiao-fail-closed` · C2 `coordenador-de-acessos` (inelegibilidade a conferir: achou o C2-05)
· C3 `cognicao-visual` → CI verde → squash → §C5 → porteiro.

## Atualização 2026-09-20 — B-O6R-04a CICLO 2 (o último): os guards viram propriedade e o censo do deploy recusa contar cego

**Mesma branch `fix/inventory-consistency`, mesmo PR #389, commits sem push.** A junta do ciclo 1 **REPROVOU
1 × 2** (`R-B-O6R-04a-ciclo1`): 5 bloqueios — C1-F1 (`agente-dba-guardiao`) e C2-01 a C2-04 (`guardiao-fail-closed`);
a cadeira C3 (`validador-mestre`) aprovou com 1 ajuste. `D-TETO-DOIS-CICLOS`: **este ciclo é o último** — nova
reprovação para o bloco e vira dossiê ao dono. Papéis (§C7.4-bis): **achou** = C1/C2 do ciclo 1; **planejou** =
`planejador-mestre` em Fable (`PLANO-B-O6R-04a-ciclo2.md`); **desenvolveu** = agente novo (2 instâncias — a 1ª caiu
por 429 sem commitar; a 2ª mediu o WIP dela item a item antes de continuar, sem herdar fato).

**A lição única dos cinco bloqueios** é a de `feedback-correcao-por-instancia-nao-propriedade`, pela terceira vez
na rodada: toda guarda estava escrita como **lista** — de nomes, de grafias, de status, de códigos de erro — e toda
lista tinha um lado de fora. O ciclo 2 troca cada lista pela **propriedade gerada da fonte**:

- **C1-F1** — `row_security = off` no bloco `DO` da migration e no `scripts/inventory-duplicates-census.sql`: sob
  FORCE RLS, o papel sem superusuário/BYPASSRLS recebe **42501 do motor** e a migration **aborta** com “censo CEGO”;
  nunca mais “0 grupos” com 17 grupos na tabela. **Consequência declarada:** na topologia “quem migra é quem serve”,
  a migration só aplica depois de um ato do dono sobre o papel (passo **0** novo no roteiro da pendência do censo).
- **C2-01 / C2-02** — o T-D passou a montar `ts.createProgram` + checker: escritor de `stock_movements` é **membro
  não-leitor de um receptor de tipo `StockMovementDelegate`** em qualquer forma sintática, escrita aninhada vem do
  **tipo do input**, SQL cru é lido no **template inteiro** e tabela interpolada nega. Sem `stripComments`.
- **C2-03** — `CYCLE_COUNT_STATUS_KIND` com `satisfies`: status novo sem classificação **quebra o build**; o
  desconhecido **segura** o item e **recusa** escrita.
- **C2-04** — violação de unicidade classificada pela **identidade do índice**, pinada ao catálogo; índice alheio
  **propaga** em vez de virar sucesso silencioso sem estorno.
- **C2-05 / C2-06** — lock contado por **transação**; guard de contagem cíclica **global**.

**Números por execução real:** `backend_tests` **3049/3051 → 3058/3060**; suítes `-db` do bloco **45 → 52**; T-D
**9 → 11** casos em 17 s; estoque em memória **67/67** e consumidores **64/64** inalterados; `blocks_completed`
**164 intocado** (é o mesmo bloco). Registro: passo 0 do censo, `P-O6R-B04-OPEN-NO-TETO-DO-TIMEOUT` **nasce**
(pré-existente, dono `B-SAN3-15`), `P-O6R-B04-DIVERGENCIA-ESCOPO-TESTE-ISOLAMENTO` **fecha** (a ratificação já
existia na emenda 4-(t)), e a frase condicional do C3-A1 foi medida na hora — **o #387 mergeou primeiro**
(2026-09-19 11:35Z), logo as dívidas do #386 já estão na `main` e a emenda 1-f não dispara.

**Para o orquestrador:** com o #387 na `main`, o **#389 ficou `DIRTY`**. Conflitos previstos (`git merge-tree`,
leitura pura): 7 arquivos, **todos de registro/KPI**, nenhum de código nem de teste.

## Atualização 2026-09-18 — B-O6R-04a (PR na autoria): o estoque não fica negativo e a contagem fecha uma vez só

**Branch `fix/inventory-consistency`, commits do desenvolvedor sem push** (o orquestrador empurra depois de
conferir). Fecha, **na autoria**, os dois P0 de estoque do gate — `Ω6R-DAT-002` (saída concorrente deixava o
saldo negativo: 20 de 20 aceitas sobre saldo 10 no head-base) e `Ω6R-DAT-003` (fechamento de contagem aplicado
duas vezes) — com a `P-020` absorvida. O painel segue com **13** P0 corrigidos na `main`; os dois ficam em
`aguardando_merge` até o backfill.

**Desenho, em uma linha por via:** lock `FOR UPDATE` do item antes de toda decisão de saldo (V1–V5, como tipo
`ItemWriteLock`); fechamento `aberta → fechando → concluida` com CAS em unidades por item, sem estado sem saída e
com o total da sessão inteira; recontagem e cancelamento sob o lock da sessão; `open` serializado pela linha do
tenant e recusando item já em contagem aberta. Uma migration aditiva, **fail-closed**, que nunca deduplica.

**Números:** suíte plena **3049/3051** (era 2995/2997), `ec=0`; as 4 suítes `-db` do bloco 45/45 em três
execuções; vermelho-controle executado no head-base. `blocks_completed` **164**.

**Antes do deploy (não do merge):** o censo de duplicatas em staging e produção é **ato do dono** —
`P-O6R-B04-CENSO-DUPLICATAS-STAGING-PROD`. Se a variável `STAGING_DEPLOY_ENABLED` for ligada, o merge na `main`
já é o deploy de staging.

**Para a junta (unanimidade de 3, dado/dinheiro):** dez divergências plano × código reportadas pelo
desenvolvedor, nenhuma decidida por ele; a que pede ratificação explícita é a `D-1` (commit `cd055802`, teste
de rota fora da lista do plano) — `P-O6R-B04-DIVERGENCIA-ESCOPO-TESTE-ISOLAMENTO`.

---

## Atualização 2026-09-05 — B-O6R-02 ciclo 5: APROVADO 3×0, e a bateria reexecutada depois da absorção

**MERGEADO: PR #371, squash `99f1840`, em 2026-09-05T02:27:34Z.** O squash parou um commit
antes do fim e deixou o REGISTRO de fora (KPI, log e este arquivo) — o produto entrou integro
(`git diff 6ee74bf 99f1840 -- src prisma` = VAZIO). O `porteiro-pos-merge` achou a lacuna SOZINHO e
classificou como `BLOQUEADO`; este PR de registro e o conserto. Os **7 P0 + Ω6R-QUA-003** passam a
**fechado** com evidencia — o painel vai de **4 para 11** P0 corrigidos na main, de 17.

**A junta votou APROVADO 3×0** (unanimidade de 3, §C7.1-ter(b) — o bloco toca dinheiro). Ata em
`agent-orchestration/omega/juntas/J-B-O6R-02-ciclo5.md`, com os 6 pareceres em `votos/B-O6R-02-ciclo5/`.
O `B-O6R-02` sai do **teto** aprovado, na última tentativa que tinha.

**O gate que ninguém tinha conferido.** `G-A109FD7-PUBLICADO` bloqueava a publicação deste bloco desde
20/08 e foi achado por conferência ativa **antes** de o merge ser proposto. Destravado pelo **PR #370**
(`54a4194`, CI 7/7), que fechou as 4 ressalvas do porteiro do #357. A branch dele estava parada em 19/08
com 3 conflitos — por isso o CI sequer disparava.

**A absorção trouxe dois PRs** (#369 e #370) e uma **colisão de timestamp de migration** com o
`B-O6R-07a`, desfeita renomeando a minha para `20260872000000`. O denominador foi de **2771 → 2817**.

**Bateria reexecutada** (exigência literal do gate), cluster próprio, 107 migrations: canônica 3 **10/10**
com denominador idêntico nas dez e Δroles=0; canônica 2 **15/15** com 225 constante; corrida **10/10**;
canônica 1 com o vermelho ambiental declarado, que o piso do #359 **nomeia**. `check`/`lint`/`build`/
`frontend check` ec=0.

**O que não fechou, declarado:** o vazamento linear tem as **tabelas** nomeadas por execução mas o
**arquivo produtor não** — os candidatos que publiquei vieram de `grep` e o crítico os refutou executando.
E o vermelho ambiental da canônica 1 tem pendência própria.

---


## Atualização 2026-09-03 — B-O6R-02 ciclo 5 (TETO): a FK do par, o `[RLS]` real e o número que sobrevive à forma

### Status

Ciclo 5 — **última tentativa** sob `D-TETO-DOIS-CICLOS`; não há ciclo 6. Branch
`feat/o6r-b02-financial-uow`, head julgado do ciclo 4 (`12c3825`) **preservado como pai** do merge de
absorção `84bb90b` (S0-zero: a `main` `f895dd2` entrou por merge, dois pais, sem rebase). O ciclo 4
foi **REPROVADO** por um defeito de arnês que o bloco não criou e estava proibido de consertar — a
classe saiu para o `B-O6R-ARNES` (#359, mergeado) e o `D-JUNTA-ESCOPO-E-CALIBRACAO` nasceu disso.

**Execução partida entre duas ferramentas:** o Codex executou o preflight, o S0-zero e o S2 até o
CP-3; o Claude Code (orquestrador do bloco) respondeu os checkpoints e, com a saída do Codex,
**assumiu a execução de F4–F6 e da bateria** por determinação do dono — divergência §A2 registrada no
diário, não consolidada em silêncio.

### Entregue

**F4 — a FK composta do par de estorno.** Migration nova e aditiva
`20260871000000_add_reversal_pair_fk`: censo `DO` **fail-closed** (aborta sem mutar nada, nomeando
`P-O6R-B02-ORFAOS-LEGADOS` e publicando só a contagem) → `ADD CONSTRAINT (tenant_id, reversal_of) →
financial_entries(tenant_id, id) ON DELETE/UPDATE RESTRICT NOT VALID` → `VALIDATE` → down no rodapé.
`prisma/schema.prisma` **não muda** (precedente da casa) e nenhum índice novo nasce — o alvo
`financial_entries_tenant_id_id_key` já existia. Ela fecha **por construção** as duas portas cruas que
os triggers do ciclo 4 não alcançavam e que o §0.d mediu como ACEITAS: DELETE físico do original com
estorno vivo, e rename da PK do original.

**F5 — o que o título afirma passa a ser o que a execução exercita.** A suíte -db foi de 6 para 9
casos permanentes: as duas sondas de SQL cru (recusa `23503` nomeando a FK); o caso `[RLS]`
**reformulado** para rodar sob papel efêmero `NOBYPASSRLS` criado pelo mecanismo único do arnês — com
a postura do papel asserida por execução e a política provada mordendo (0 linhas sem contexto, 1 com)
—, e o censo de legado com WARNING nomeado observado e controle negativo mudo. Antes, esse caso rodava
como superusuário e **passava com os triggers derrubados**.

**F6 — contrato, registro e KPI.** `API_CONTRACTS.md` re-versionado
`financial_entry_undo@2026-09-02.b-o6r-02-c5`, afirmando as duas camadas (triggers e FK) **e nomeando
o limite que resta**: `UPDATE` cru de `amount`/`account_id` e DELETE físico da contrapartida seguem
possíveis para escritor privilegiado — nenhum desenho de par os fecha, a defesa é autorização e
auditoria.

### Validação executada

Cluster descartável próprio por bateria; a base viva `erp-postgres`/`erp-redis` **não recebeu um
único comando, nem de leitura**. Node v20.19.5, 106 migrations.

- **Canônica 3** (`npm test`, N=10 sequenciais): **10/10 ec=0**, denominador **idêntico nas 10** —
  `261 arquivos · 2771 testes · pass 2769 · fail 0 · skipped 2`, os 2 skips sendo os `RBAC_DB_PARITY`
  declarados. **Δroles = 0 nas dez**.
- **Canônica 2** (seed + as 34 suítes da lista `SUITES` do `ci.yml`, N=15): **15/15 ec=0**,
  denominador **225 constante**, 0 ocorrência de `unhandledRejection|XX000|23505|40P01`.
- **Corrida -db isolada, N=10**: 10/10, 9/9 casos, zero `XX000|23505|40P01`.
- **Drills:** D35 (`up → down → re-up`, `pg_constraint` **5 → 4 → 5**, com as sondas ACEITAS no down —
  vermelho-controle exato: só os 2 casos C9 caem); D34 (triggers no down → o caso `[RLS]` fica
  **VERMELHO**, re-up → verde); D29 13/13 na forma `(6, 37)`; D36 (o texto do contrato entra em commit
  posterior ao D35/D34 verdes).
- `npm run check` · `npm run lint` · `npm run build` · `npm --prefix frontend run check`: ec=0.
  Guards do painel 22/22. Escopo: `git diff --check` limpo, `CLAUDE.md`/`AGENTS.md` sem diff contra
  `origin/main`, **`src/**` sem diff desde `84bb90b`** e `ci.yml` intocado desde a absorção.

### O que NÃO fechou

O vazamento linear de linhas (+10/rodada nas rodadas verdes) é `pre-existente`: as **tabelas** foram
nomeadas por execução, mas o **arquivo produtor não** — os quatro candidatos que publiquei vieram de grep,
e o `critico-c5-adversarial` os refutou executando (0/0 nos quatro); o único vazador medido,
`core-saas-role-authority-db` (+1/+1), estava fora da lista, e +4/+4 seguem sem produtor nomeado. Não
consertado — a classe do arnês saiu deste bloco. E o vermelho ambiental da canônica 1
ganhou pendência própria (`P-O6R-B02-CRASH-NO-LOAD-SEM-SKIP`): `core-saas-role-authority.test.ts`
morre no *load* sem declarar skip, o piso de denominador do #359 o pega e o nomeia, mas o defeito do
arquivo exige tocar `src/` — proibido aqui.

---


## Atualização 2026-08-28 — B-O6R-ARNES (arnês de teste: catálogo, teardown, denominador)

### Status

Bloco próprio, branch `fix/o6r-arnes-catalogo-unico` sobre `origin/main` `6efe5ad`. A classe do arnês
(`P-O6R-ARNES-ISOLAMENTO`, 2026-08-18 — **anterior** a todos os blocos O6R de código) saiu do
`B-O6R-02` por decisão do dono (`D-JUNTA-ESCOPO-E-CALIBRACAO` §5) e rodou **primeiro**: ela é
pré-requisito de confiança em qualquer número dos blocos restantes. O financeiro havia sido reprovado
no ciclo 4 por um defeito que não criou e estava proibido de consertar.

Escopo: **só `tests/**` e `scripts/**`** (7 arquivos). O diff contra a base em `src/`, `prisma/`,
`.github/`, `CLAUDE.md`, `AGENTS.md`, `frontend/`, `mobile/` e lockfiles é **vazio** — item de bateria,
não promessa.

### Entregue

O **mecanismo de escrita de catálogo de cluster passou a ser único**: os três últimos escritores que
rodavam fora do `withRoleCatalogLock` entraram, e a enumeração de escritores de `tests/**` já não tem
exceção. O **teardown de role efêmera deixou de poder deixar papel vivo** — resiliente por statement,
ruidoso nas falhas, com segunda tentativa da sequência inteira (a armadilha `2BP01`) e falha alta se a
role sobreviver. O **varredor de órfãs ganhou as três famílias novas** com o mesmo corte de 60 min,
com contraprova de que não toca prefixo não registrado. E o **runner ganhou piso de denominador**:
arquivo que termina sem registrar teste e sem declarar skip fica vermelho **nomeando o arquivo**, em
vez de sair 0 publicando um total menor e plausível.

Por que "quase todos os escritores" nunca serviu — medido, não argumentado: serialização parcial não
protegia **nem os serializados**. Na bateria barata pré-correção, 7 de 13 rodadas ficaram vermelhas com
`XX000 tuple concurrently updated`, e as vítimas incluíam quem **tomava** o lock. O objeto disputado é
a tupla de ACL (`pg_namespace.nspacl`/`pg_class.relacl`), não `pg_authid`.

A **lista exata** da bateria barata, que é parte da FORMA e sem a qual o denominador 37 não é reproduzível por terceiro (achado da cadeira de catálogo na junta): `tests/audit-security.test.ts` (1) · `tests/auth-identity-backfill-db.test.ts` (6) · `tests/auth-identity-link-events-db.test.ts` (5) · `tests/auth-identity-role-real-db.test.ts` (10) · `tests/impound-process-checklist-link-schema.test.ts` (5) · `tests/rls-tenant-isolation.test.ts` (1) · `tests/vehicle-identity-schema.test.ts` (9) = **37**. São **sete** arquivos, não seis — o rótulo anterior dizia "6 arquivos escritores de catálogo" e nenhuma combinação de 6 que contenha as vítimas nomeadas fecha 37.

> ### ⚠ ERRATA E-1 (2026-08-31, bloco `SAN2-4b`, correção C5) — apenso §A2: **o parágrafo acima fica intocado**
>
> **A segunda metade da sentença acima é FALSA por execução.** O texto diz *"São **sete** arquivos, não
> seis — o rótulo anterior dizia «6 arquivos escritores de catálogo» e **nenhuma combinação de 6 que
> contenha as vítimas nomeadas fecha 37**"*. Existem **duas** combinações de 6 que contêm as 4 vítimas
> nomeadas e fecham 37 (`medicao-2-bateria-barata.md` §R.5, contraexemplos **executados**), e a cadeira
> C2 da junta do #365 executou **três** listas de 6 distintas dando `(6, 37)`. Uma delas é a própria
> **lista-6** que `agent-orchestration/controle/pendencias.md` e o §0.a do `B-O6R-02-ciclo5-plano.md` já
> declaravam — medida em **10/10 rodadas com `tests=37`** (§F5.2/F5.3 da medição 2).
>
> **O que PERMANECE verdadeiro nesta mesma linha, e por isso não se apaga nada:** as **sete contagens por
> arquivo** estão **TODAS certas**, conferidas uma a uma com N=5 por arquivo (§F4/§R.1); a lista-7 fecha
> 37 em 10 rodadas; e *"a lista é parte da FORMA"* segue valendo. O defeito é a **inferência de exclusão**
> — sete é *uma* forma válida, não *a* forma. Lista-6 e lista-7 são **partições diferentes do mesmo
> total**, unidas pela coincidência aritmética exata `link-events(5) + role-real(10) == links(15)`.
>
> **E o problema maior, que esta errata registra junto (E-2 emendada pelo achado C2-A1):** o denominador
> **37 não IDENTIFICA a lista** — e o par `(arquivos, testes)` **também não**, porque três listas de 6
> distintas produzem `(6, 37)`. O par é **necessário e insuficiente**. A receita reprodutível por terceiro
> exige **NOMEAR os arquivos**, e a receita canônica é o **§V.3 da `medicao-2-bateria-barata.md`**:
> `tests/audit-security.test.ts` · `tests/auth-identity-backfill-db.test.ts` ·
> `tests/auth-identity-links-db.test.ts` · `tests/rls-tenant-isolation.test.ts` ·
> `tests/vehicle-identity-schema.test.ts` · `tests/impound-process-checklist-link-schema.test.ts`
> = **`(6 arquivos, 37 testes)`**. Este mesmo bloco apensou o §V.3 ao critério **D29** do
> `B-O6R-02-ciclo5-plano.md`.
>
> **Registro canônico das três medições:** `agent-orchestration/omega/juntas/votos/SAN2-4a/medicao-1-authority-portal.md`,
> `medicao-2-bateria-barata.md` e `medicao-3-censo-roles.md` — os diários de `votos/SAN2-4a/`, não um
> consolidado em `omega/medicoes/` (divergência mandato × plano do 4a, fechada aqui por decisão escrita:
> copiar verbatim criaria um 4º registro da mesma verdade, e a própria medição 2 provou que replicação
> não é corroboração).
>
> **Origem:** medicao-2 §V.2 (E-1 e E-2 + errata-da-errata do achado C2-A1) e §V.5 observação **O-1**.
> Fechada com esta errata a pendência `P-REG-BATERIA-BARATA-DUAS-LISTAS`.

### Atualização 2026-08-31 — SAN2-4b (CORRIGIR o arnês a partir das 12 observações medidas do 4a)

O `SAN2-4` foi partido em **4a (MEDIR)** e **4b (CORRIGIR)**. O 4a (#365) mediu e não consertou nada; este
bloco consome aquele diagnóstico e fecha, com prova de poder declarada, **quatro** correções de código e o
registro. **C1** — `src/modules/authority/authority-password.ts`: o `keylen` deixou de ser derivado do
stored recebido e passou a ser pinado em `AUTHORITY_SCRYPT_PARAMS.keylen`, com rejeição de base64
não-canônico; vermelho-controle medido **79/20 000** → **0/100 000**, controle positivo **100 000/100 000**.
**C2** — `tests/authority-portal.test.ts`: o tamper que trocava **padding** passa a adulterar **dado**, e
dois casos novos pinam a classe (denominador do arquivo **12 → 14**); **30/30 vermelhas** contra o `src/`
sem a C1 e **30/30 verdes** com ela — a detecção da classe saiu de **1/256 por execução para 100%**.
**C3** — as **duas** portas da exclusão do varredor fecham juntas (`rls_test` em `SWEPT_ROLE_FAMILIES`
**e** o criador passando a invocar o sweep sob o lock que já detém); mutação de **uma metade de cada vez**
provou que meia correção deixa a órfã viva 2/2 nas duas metades. **C4** — o teardown cru de `rls_test_`
virou `dropEphemeralRoleResilient`: forma crua **10/10 órfãs**, resiliente **0/10**, vaza-metro Δ=0 em
10/10. **A base viva (`erp-postgres`/`erp-redis`) não recebeu nenhum comando, nem de leitura** — todo o
trabalho rodou em cluster descartável na porta 56432, e **as 68 órfãs de `rls_test_` seguem CARREGADAS e
não recontadas** (`P-ARNES-RLS-TEST-FORA-DO-SWEEP` continua **ABERTA**, com a recontagem supervisionada
como decisão da junta dona). Diários por correção em
`agent-orchestration/omega/juntas/votos/SAN2-4b/`.

### Validação (forma declarada — número sem N e forma não vale)

- **Bateria barata** dos 7 arquivos, Node v20.19.5, cluster descartável com 103 migrations:
  **PRÉ 7/13 vermelhas** (+ 1 queda de denominador 37→32) → **PÓS 13/13 ec=0, 0 `XX000`, denominador
  37 idêntico nas 13**.
- **Canônica 3** (`npm test` com `DATABASE_URL`), **N=10** sobre o código final, com vaza-metro
  (snapshot de `pg_roles` + linhas nas 115 tabelas antes e depois de cada rodada): **10/10 ec=0,
  denominador idêntico nas 10, Δroles = 0 em todas e nenhuma role nova ao fim** — contra as 2 órfãs
  com LOGIN e DML em todas as tabelas medidas no ciclo 4.
- **Canônica 1** (sem `DATABASE_URL`, N=3): ec=1 nas 3, denominador **2359 idêntico**, 58 pulos
  idênticos. O piso de denominador **dispara 1 vez, nomeando**
  `tests/core-saas-role-authority.test.ts`: o pulo **declarado** não cai nele (os 58 passam limpos), o que cai
  é o arquivo que morre no load sem registrar teste nem declarar skip — o comportamento desenhado.
  [CORRIGIDO em 2026-08-28 pelo bloco de registro: o "piso **0**" publicado no #359 vinha de medição em commit
  intermediário, anterior a `1676a5b`. Achado C do porteiro pós-merge.] O vermelho é ambiental,
  **pré-existente e nomeado**
  (`tests/core-saas-role-authority.test.ts` importa `src/database/prisma.ts`, que lança no load sem
  banco); diff desse arquivo e de `src/` contra a base: vazio. Consertar é proibido aqui.
- **Canônica 2** (lista `SUITES` do `ci.yml` da base, N=3): **3/3 ec=0**, denominador **148 idêntico**,
  ruído (`unhandledRejection|XX000|23505|40P01`) **0** nas 3.
- **Casos permanentes de guarda: 22 → 34**; nenhum morreu (meta do plano: M ≥ 31).
- **Oito drills** (D37–D43 + D40b): baseline medido na hora, mutação, vermelho com ec registrado,
  restore conferido por `git hash-object` = blob (nunca md5 cru, nunca `git archive`+`tar`).
- `npm run check`/`lint`/`build`, `npm --prefix frontend run check`/`build` e `node --check Kpis/app.js`
  todos **ec=0**.

### O que este bloco aprendeu contra si mesmo

Dois auto-defeitos, ambos **nascidos na correção** e nenhum no código original, ambos achados por
**execução** e não por releitura: o `.catch(() => undefined)` renasceu nos casos novos e engoliu uma
falha real (achado pelo vaza-metro), e o piso de denominador nasceu **cego dentro de `tests/`** porque
os drills usavam fixture fora do repositório — o único arranjo em que o defeito não aparece (achado
pela canônica 1). Os dois corrigidos no mesmo PR, cada um com caso permanente e drill próprio.
Registrado em `pendencias.md` como evidência a favor da `D-JUNTA-SEPARACAO-DE-PAPEIS`.

KPIs atualizados no próprio PR (§C3), com `backend_tests` de execução real; `mvp_demo`/`mvp_vendavel`
**intocados** (nenhum escopo de produto se moveu).

### Atualização 2026-09-01 — SAN2-6 (contrato autossuficiente antes do ciclo 5: P1–P6 inline, teto por extenso, README do Codex)

Por **ordem literal do dono** (*"coloque P1–P6 inline no contrato e também adicione ao contrato que o ciclo 5 é a última tentativa, publique e deixe salvo no repo"*), `CLAUDE.md` e `AGENTS.md` passam a trazer **P1–P6 inline** no §C7.7 (`grep` **6/6**, era 0/0, com o Modelo de mandato verbatim) e, no §C7.4, a cláusula transcrita de `D-TETO-DOIS-CICLOS` — *"o ciclo 5 já é a última tentativa sob qualquer das duas regras"* mais **"Não há ciclo 6"** (a mesma string nos dois contratos e na fonte: 1/1/1); o bloco §C7.4→§C7.7 ficou **idêntico** nos dois contratos (diff eol-neutro de **0 linhas**, matando de passagem um micro-drift pré-existente, consolidado com registro §A2). O README do Codex parou de ensinar o teto REVOGADO e de tabelar 5 papéis que não existem em disco, e ganhou os dois gates fail-closed (`inspetor-de-terreno-da-junta`, `porteiro-pos-merge`); a emenda voto-esqueleto de `J-SAN2-2` foi apensada à fonte `PROTOCOLO-JUNTA-RESILIENTE.md` (append-only, `numstat 14 0`). Bloco 100% documental: diff de `src/`, `tests/`, `prisma/`, `scripts/` e `.github/` **vazio** nas duas pontas.
As **3 dívidas de KPI** que o porteiro pós-merge do #367 nomeou para "o PR do ciclo 5" foram pagas aqui, com reatribuição §A2: backfill §C3.5 (`pr` 367 · `merge_commit` `e6a6461` · `approved_head` `5256b49` — o head **julgado na ata `J-SAN2-5.md`**, não o `headRefOid` `657928f`), `blocks_completed` **156 → 157** e as provas "442 0"/"100 0" **ancoradas ao head em que valem**. Nova pendência com dono humano: `P-CLAUDE-ABERTURA-PRECEDENCIA-DESATUALIZADA` (índice regenerado **pelo gerador**: 241 → **242** cabeçalhos, ABERTAS 191 → **192**). **O próximo bloco segue sendo o ciclo 5 do `B-O6R-02`** — o parecer do porteiro do #367 continua valendo integralmente; o SAN2-6 preparou o tabuleiro documental e não moveu nenhuma peça do jogo. Na autoria, `pr`/`merge_commit`/`approved_head` do próprio bloco ficam `null` (§C3.5).

### Atualização 2026-09-02 — B-O6R-07a (autorização: SEC-002 P0 fechado, residuais do SEC-003 fechados, chave provisionada)

Sub-bloco `fix/o6r07a-authorization` (o 07b, do `Ω6R-SEC-004`/uploads, **não** entra aqui e o gate da CHECKLIST P1 só cai com os dois): `POST /approvals/:id/approve|reject` passam a exigir a chave DEDICADA `work_orders:approve` — antes usavam `work_orders:update`, que o técnico de campo tem —, o solicitante deixa de decidir a própria aprovação (**403 `self_decision`**, com rastro) e ator de campo só muta a OS **atribuída a ele** (**403 `not_assigned_to_actor`**), o que **cumpre** `RBAC_MATRIX.md:45` (`execute/update-assigned`) que o 200 anterior contrariava. No auth: falha anônima passa a armar o lockout atômico do B-O6R-01 com rastro (resposta segue **401 uniforme**), balde por **IP** nas duas rotas de login (**429 `RATE_LIMITED`**) e pino de `N/r/p` no parse do scrypt de tenant. A chave nova é **provisionada por migração** (`20260871000000`) porque produção roda só `migrate deploy`, sem seed — sem ela a permissão nasceria morta e a rota daria 403 para todos, inclusive o manager; foi esse achado que gerou a **EMENDA E1** do plano (o §5 proibia `prisma/**` e o §3.10 nomeara o instrumento errado), e a **EMENDA E2** consertou o **arranjo** de um teste em vez da asserção, para não mutilar a única prova HTTP da porta do conjunto.
Suíte canônica de execução real: **255 arq · 2647 testes · pass 2645 · fail 0 · skipped 2**, `ec=0` (Δ +36, todos dos 7 arquivos novos, com **vermelho-controle registrado em cada correção**); `check`/`lint`/`build`/`frontend check`/`frontend build`/`diff --check` todos `ec=0`; contrato mobile 25/25. `Ω6R-SEC-002` e `Ω6R-SEC-003` fechados **na autoria** — o painel os põe em `aguardando_merge` e **não** move `p0_fechados` (4) nem `p1_fechados` (0); veredito **REPROVADO PARA PRODUÇÃO** intacto. Fecham `P-O6R-B07A-PROVISIONAMENTO-DA-CHAVE`, `P-O6R-B07A-STICKY-409-VIRA-403` (com **correção de rumo**: o sticky voltou a 409, não virou 403), `P-O6R-B01-ANONIMO-SEM-LOCKOUT` e `P-O6R-B01-RATE-LIMIT-IP`; nascem `P-O6R-B07-APPROVAL-BY-POLICY` e `P-O6R-B07-RATE-LIMIT-DISTRIBUIDO` (índice regenerado **pelo gerador**: 244 → **249** cabeçalhos, ABERTAS 194 → **195**, FECHADAS 50 → **54**). **Dívida do #368 PAGA aqui** pela regra do primeiro-que-merge (`pr` 368 · `merge_commit` `f895dd2` · `approved_head` `d90fbbb`, o head da ata) e `blocks_completed` **157 → 158**; o ciclo 5 do `B-O6R-02` deve VERIFICAR e não duplicar. `mvp_demo`/`mvp_vendavel` **intocados**; `pr`/`merge_commit`/`approved_head` deste bloco **null na autoria** (§C3.5).
### Atualização 2026-09-03 — B-O6R-07a CICLO 2 (reprovado 2×1 no ciclo 1; ÚLTIMA tentativa — reversão do SEC-002, cobrança única, dual-match)

A junta do ciclo 1 REPROVOU 2×1 e o apenso `## CICLO 2` (C2·0–C2·8) governa a última tentativa (`D-TETO-DOIS-CICLOS`). Produto: a cobrança do lockout anônimo vira **ATO ÚNICO pós-veredicto** (1 requisição falhada = 1 incremento + 1 linha, agora com `ipAddress`/`userAgent` — fecha `P-O6R-B07A-RASTRO-ANONIMO-SEM-IP`; uso correto numa org não tranca mais a irmã; sucesso não fabrica auditoria de falha) e o guard de objeto ganha **DUAL-MATCH** (perfil OU user id — o 403 ao técnico legitimamente atribuído era defeito que o próprio ciclo 1 criou; `Ω6R-QUA-004` segue aberto). Migração `20260871000000`: só cabeçalho `--` com os dois avisos da junta; idempotência re-provada nos DOIS estados.
Registro: `Ω6R-SEC-002` **REVERTE** de "fechado" para **`parcialmente_superado`** com as 9 rotas abertas NOMEADAS (3 execução · 4 leitura · 2 condicionadas a env; origens `bf456b0` #173 e `D-Ω3F-5-COMMENT`), dona `P-O6R-SUBRECURSO-OBJECT-SCOPE` (ALTA, `B-O6R-07c`); SEC-002 sai de `aguardando_merge` (SEC-003 fica); `p0_fechados` segue **4**. Suíte canônica de execução real: **256 arq · 2656 testes · pass 2654 · fail 0 · skipped 2**, `ec=0` (Δ +9 por arquivo: multiorg NOVO 5 · -db +1 · object-scope +3, todos com vermelho-controle registrado); focados N=3 verdes; nascem `P-AUTH-KDF-ROTACAO-V2` (MÉDIA) e `P-KPI-HISTORY-MD-BACKLOG` (BAIXA) — índice regenerado **pelo gerador**: 249 → **252** cabeçalhos, ABERTAS 194 → **197**, FECHADAS 55. `mvp_demo`/`mvp_vendavel` **intocados**; `pr` 369; `merge_commit`/`approved_head` **null na autoria** (§C3.5).

## Atualização 2026-07-29 — FIX-NAV-MENU-PLATFORM-JWT

### Status

Backlog `NAV-MENU-PLATFORM` resolvido na branch `fix/nav-menu-platform-jwt`.
O endpoint `GET /api/v1/navigation/menu?scope=platform` volta a responder sob JWT
de plataforma mesmo com persistência Prisma.

### Entregue

- Causa raiz isolada na ordem de rotas + limite RBAC: os routers `/me` e `/sessions`,
  montados em `/api/v1`, interceptavam `/navigation/menu`; e `platform` é pseudo-tenant do plano de
  controle, não UUID persistido. Ambos agora atuam só nos próprios prefixos e somente
  Navigation opta por não enviar `platform` ao resolvedor;
  os demais consumidores do middleware continuam fail-closed.
- Papéis/permissões do plano de controle continuam derivados do JWT assinado pelo
  catálogo canônico. Tenants reais continuam usando assignments/grants persistidos e
  `platform` não conta como tenant ativo para itens tenant-only.
- JWT e headers legados convergem no `tenantContextMiddleware`; nenhum menu ou grant
  foi hardcoded.
- Teste protegido intocado: 5/7 na baseline Prisma → **7/7** corrigido.
- Adversarial: `super_admin` vê Platform; `operator`/`viewer` recebem `data:[]`;
  tenant real usa o RBAC persistente.

### Gate

- Backend completo após rebase em Ω5P PR-18a:
  **1900 pass, 0 fail, 6 skip (1906 total)**.
- Autenticação/RBAC/tenant-context + navegação/core: **164/164** na configuração CI.
- `npm run check` e `npm run build`: OK. Frontend/Flutter intocados.
- KPI: backend **1900/1906**; `blocks_completed=111` carregado da main e
  inalterado (fix, não feature).

## Atualizacao 2026-07-09 — Rodada BLOCO-AUTO-F: F12 Cera (em gate — ENCERRA a rodada) [Claude Code]

### Status

F1-F11 mergeadas (#142-#153). **F12 Cera** (ultimo bloco) implementado (frontend-only) na branch
`bloco-f12-cera`, gate mecanico VERDE; validador-mestre. **Encerra a Rodada F (F1-F12).**

### Entregue (F12)

- **Command palette Ctrl+K por papel**: `frontend/src/components/command-palette/` (logic pura + hook +
  view), montada no AppShell; abre com Ctrl+K/⌘K, lista destinos navegaveis **filtrados pela permissao do
  papel** (reusa `buildSidebarNav` ∩ permissoes reais), setas/Enter/Esc, a11y (dialog/combobox/listbox,
  foco preso), microinteracao 180ms + `prefers-reduced-motion`. Nao fabrica nem altera destino. Dica "Ctrl K".
- **Pente-fino de copy (P-025 RESOLVIDO)**: NotificationList + 4 telas com "tenant"/"inbox" -> "organizacao"/
  "central" (§3/§11). Divida sistemica de acentuacao registrada em P-028 (bloco dedicado).
- **Polish**: cabecalho fixo (`sticky` no `.page-heading--row`); tabulares verificados (ja presentes).
  Tokens CONGELADOS (zero hex novo). D-022.

### Gate mecanico (verde)

- Frontend: `check` OK · `test:smoke` **244/244** (10 novos: 8 palette + 2 copy) · `build` OK. Backend
  INTOCADO. `grep tenant/inbox NotificationList`=0; tokens congelados. Testes F12 N=5 -> **M=10**. C3.

## Atualizacao 2026-07-09 — Rodada BLOCO-AUTO-F: F11 Sidebar (em gate) [Claude Code]

### Status

F1-F10 mergeadas (#142-#152). **F11 Sidebar + navegacao por perfil** implementado (frontend-only) na branch
`bloco-f11-sidebar`, gate mecanico VERDE; validador-mestre. Penultimo bloco (falta F12 cera + relatorio).

### Entregue (F11)

- **IA 5 grupos** (VISAO GERAL/OPERACAO/FROTA/GESTAO/ADMINISTRACAO) sobre `NAV_BY_ROLE` (config pura em
  `appSidebarNav.ts`); `MVP_NAV_PATHS` expandido -> **as telas F1-F8 aparecem no menu** (antes filtradas).
  Grupo `finance` RESTAURADO; RoleKind `support` novo; `roleKindFor` corrigido.
- **Vocabulario RBAC reconciliado** ao backend (`catalog.ts`) com alias legado (guards `hasAny`/OR ->
  retrocompativel; nao quebra sessao mock): dashboard/users/audit/tenant + itens de frota/estoque/
  remuneracoes por permissao real. Novo escopo `fleet`->"Frota". P-024 RESOLVIDO.
- **Badges reais**: Aprovacoes = contagem real (`GET /approvals/pending`); Notificacoes real (F10); ZERO
  badge numerico literal no AppShell -> **P-011 RESOLVIDO** (dominio vencendo/reposicao omitido, sem fabricar).
- **Teste 9 papeis** (`sidebar-nav.test.tsx`, 14 testes) x `navigation-matrix.md`. Estilo/colapso/tokens
  (navy `#0D1B2A`/ativo `#2563EB`/236<->74/lucide) CONGELADOS e intactos.

### Gate mecanico (verde)

- Frontend: `check` OK · `test:smoke` **234/234** (14 novos) · `build` OK. `grep badge:[0-9]`=0; tokens
  intactos. Sem backend/migration. Guards de rota aditivos (OR) — sem regressao de acesso. C3.
- Sinalizado: P-026 (`UserRole` do front nao cobre `inventory`), P-027 (matriz x catalog + `purchase_orders`/
  `reports` ausentes no catalogo -> bloco backend de reconciliacao). Testes F11 N=9 -> **M=14**.

## Atualizacao 2026-07-09 — Rodada BLOCO-AUTO-F: F10 Notificacoes (em gate) [Claude Code]

### Status

F1-F9 mergeadas (#142-#151). **F10 Central de Notificacoes** implementado na branch `bloco-f10-notificacoes`,
gate mecanico VERDE; fidelidade inline; validador-mestre.

### Entregue (F10)

- Backend: orquestrador `fleet-alerts.runner.ts` `runFleetAlerts` liga os **4 produtores** idempotentes
  (manutencao/multas/seguros/estoque) com repos default de cada dominio (add `createDefault*Repository`) +
  `NotificationService`; rota `POST /notifications/fleet-alerts/run` (gated `notifications:update`;
  destinatarios = tenant_admin/manager/super_admin). Idempotente ponta-a-ponta (2x = 0 duplicatas). Sem
  permissao nova, sem migration.
- Web: central `/notifications` (ja real) ganha **filtros por categoria** (Manutencao/Multas/Seguros/Estoque/
  Outros, de `type`/`sourceType`; estado na URL) + acao "Gerar alertas" (gated). **Badge do sino real**:
  item de sidebar "Notificacoes" troca `badge: 4` hardcoded pela contagem `unread` real -> **mata a parte do
  sino do P-011** (Aprovacoes + NAV restante ficam p/ F11). D-007; `screen-element-map` §F10 atualizado.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` **26/26** · **F10 10/10** · regressoes notif+4 dominios 60/60 · `build` OK.
  Frontend: `check` OK · `test:smoke` **220/220** (9 novos) · `build` OK. Sem migration. Testes F10 N=5 ->
  **M=19** (backend 10 + front 9). C3.

## Atualizacao 2026-07-09 — Rodada BLOCO-AUTO-F: F9 Usuarios (em gate) [Claude Code]

### Status

F1-F8 mergeadas (#142-#150). **F9 Usuarios** implementado na branch `bloco-f9-usuarios`, gate mecanico
VERDE; fidelidade inline; validador-mestre.

### Entregue (F9)

- Backend (in-module core-saas): `updateUser` no `ICoreSaasService` + `PATCH /users/:userId` (`users.manage`)
  p/ editar papeis e ativar/desativar (logico); validacao (papeis canonicos 400 `invalid_role`, status
  {active,inactive}, corpo vazio 400, cross-tenant 404); auditoria `user.updated`; paridade no 2o
  implementor (prisma) p/ compilar. `core-saas.test.ts` 15->26 (roda no CI).
- Web: **matou a shell fabricada** de `/users` ("Rafael Souza"/"138"); tela real sobre `GET /users` +
  modal criar/editar (papeis PT-BR) + ativar/desativar com confirmacao + link "Auditoria" -> `/audit`;
  KPI "Convidados" (sempre 0, enum sem `invited`) trocado por "Total" real. **Guard corrigido**
  `users:read` (sem grant, tela inacessivel) -> `users.read` (D-019). D-007. "ultimo acesso" = "Criado em"
  (sem fonte real -> P-023). Sidebar/vocab restante fica p/ F11 (P-024).

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` **26/26** · regressoes persistent-rbac+actor-aware+runtime 14/14 (+1 skip
  pre-existente `DATABASE_URL`) · `build` OK. Frontend: `check` OK · `test:smoke` **211/211** (10 novos) ·
  `build` OK. Sem migration. Testes F9 N=5 -> **M=36** (backend 11 + front 10 + regressoes recontam). C3.

## Atualizacao 2026-07-09 — Rodada BLOCO-AUTO-F: F8 Remuneracoes (em gate) [Claude Code]

### Status

F1-F7 mergeadas (#142-#149). **F8 Remuneracoes** (in-module sobre `commissions`) implementado na branch
`bloco-f8-remuneracoes`, gate mecanico VERDE; fidelidade inline; validador-mestre.

### Entregue (F8)

- Backend estende `src/modules/commissions/` (sem remodelar): **R8.1** `GET /commissions/statements/summary
  ?from&to&payee_id?` (`commissions:read`) agrega por operador (groupBy SUM amount, range em `created_at`).
  **R8.2** `GET /commissions/statements/my-summary?from&to` (`commissions:read_own`) FIXA payee=usuario
  autenticado (payee forjado ignorado; operator so o proprio — testado; RBAC exact-match: operator->summary
  403, finance->my-summary 403). Drill-down `/commissions/calculations` enriquecido com `sourceType`/
  `sourceId` da origem (batch, sem N+1). Corrigido bug latente do `uuidPattern` (rejeitava todo UUID).
  Sem migration, sem tabela nova; perms ja existiam.
- Web `frontend/src/modules/finance/commissions/` (`/finance/commissions`, guard ANY-of read/read_own):
  tela adaptativa por permissao (read -> tabela de todos os operadores; read_own -> so o proprio extrato);
  drawer de detalhamento por **Origem** (link `/work-orders/:id` so quando `source_type="work_order"`,
  senao rotulo PT-BR — D-018). 4 estados; D-007. `screen-element-map` §F8 atualizado.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F8 16/16** (summary 13 + routes 3) · `build` OK · `diff --check`.
  Frontend: `check` OK · `test:smoke` **199/199** (13 novos F8) · `build` OK.
- Sem migration (bloco read-only). Testes F8 N=6 -> **M=26** (backend 13 + front 13). KPIs NAO publicados (C3).

## Atualizacao 2026-07-09 — Rodada BLOCO-AUTO-F: F7b Estoque avancado (em gate) [Claude Code]

### Status

F1-F6 + F7a mergeadas (#142-#148). **F7b Estoque avancado** (2o sub-PR do F7) implementado na branch
`bloco-f7b-estoque-abc`, gate mecanico VERDE; fidelidade revisada inline; validador-mestre.

### Entregue (F7b)

- Backend estende `src/modules/inventory/`: **R7.4 ABC** rota `POST /inventory-items/abc-recalculate`
  (Pareto por consumo 12m; `classifyAbc` puro; exige `inventory_items:update`). **R7.5 ponto de pedido**
  derivado (`(consumo90d/90)×lead_time+safety`; `needsReorder`; filtro `needs_reorder`;
  `runReorderPointNotifications` idempotente por dia; sugere `/purchase-orders` sem comprar). **R7.6
  contagem ciclica**: `CycleCount`+`CycleCountEntry`; fechar gera **ajuste real** via o fluxo transacional
  do F7a + relatorio de variancia; concluida/cancelada terminal (422). Migration
  `20260718000000_add_cycle_counts` (2 tabelas RLS + FK diferida `stock_movements.cycle_count_id`).
  Perms `cycle_counts:read|create`.
- Web: 3a aba **Contagem** (agora legitima) + coluna/chip "Repor" -> `/purchase-orders` + filtro "Precisa
  repor" + card "Precisam repor" + botao "Recalcular ABC" (confirma + resumo) + drawer de sessao (contado
  editavel, fechar -> relatorio de variancia). `screen-element-map` §F7 atualizado.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F7b explicito 16/16** · **regressoes F7a 25/25** · damages+WO
  14/14 · `build` OK. Frontend: `check` OK · `test:smoke` **187/187** (9 novos) · `build` OK.
- Migration up/down (F7a->F7b sequenciada) no `erp-postgres`: 2 tabelas RLS(t|t)+policy + FK diferida em
  stock_movements; DOWN limpo (FK F7a intactas). Testes F7b N=5 -> **M=25** (backend 16 + front 9). C3.

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F7a Estoque core (em gate) [Claude Code]

### Status

F1-F6 mergeadas (#142-#147), validador APROVADO em todas. **F7a Estoque core** (1º de 2 sub-PRs do F7)
implementado na branch `bloco-f7a-estoque-core`, gate mecanico VERDE; pixel-master + validador-mestre.

### Entregue (F7a)

- Backend `src/modules/inventory/` (espelha `damages/`): `InventoryItem` + `StockMovement` em
  `/api/v1/inventory-items` e `/api/v1/stock-movements`; `@@unique([tenant_id, sku])`; migration
  `20260717000000_add_inventory_core` (2 tabelas, RLS ENABLE+FORCE+policy nas duas).
- **R7.1** saldo NUNCA e coluna: `Σ quantidade_sinalizada` em `$transaction` (aggregate -> checa ->
  insere); saida/consumo alem do saldo = **409** `insufficient_balance`; DTO expoe `saldo`+`belowMin`
  (groupBy por pagina, sem N+1). **Movimentos imutaveis** (sem PATCH/DELETE; correcao = ajuste c/ motivo).
- **R7.2** consumo exige OS do tenant (400); viatura opcional validada. Entrada exige custo unitario.
- **R7.3** custo medio movel na entrada, na MESMA transacao (`computeMovingAverage` puro testado).
- Permissoes `inventory_items:read|create|update` + `stock_movements:read|create` (inventory dono;
  operator movimenta; finance/auditor leem). Web: `/inventory` real (abas Itens|Movimentacoes, SEM aba
  Contagem — F7b) + `/inventory/:id` real; **shells estaticas fabricadas MORTAS** (D-007/D-016);
  modal de movimento com validacao condicional por tipo + 409 sob Quantidade com saldo atual.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F7a explicito 25/25** · regressoes damages+WO+fines 29/29 ·
  `build` OK. Frontend: `check` OK · `test:smoke` **178/178** (15 novos) · `build` OK.
- Migration up/down no `erp-postgres`: 2 tabelas RLS(t|t)+policy; uniques `(tenant_id,sku)`+`(tenant_id,id)`;
  DOWN limpo. Testes F7a N=8 -> **M=40** (backend 25 + front 15). KPIs NAO publicados (C3).

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F6 Mapa real (em gate) [Claude Code]

### Status

F1-F5 mergeadas (#142-#146), validador APROVADO. **F6 Mapa Operacional REAL** implementado na branch
`bloco-f6-mapa-real` (1 PR — as 3 fontes reais ja estavam ligadas), gate mecanico VERDE;
pixel-master + validador-mestre em execucao.

### Entregue (F6)

- **Mock morto**: `operations-map.mock.ts` deletado (pins "Marina Costa"/"Roberto Lima" etc.); D-007 no
  mapa: modo mock -> vazio; erro de API -> vazio + razao (retry); resposta vazia legitima = estado vazio
  orientado ("Nenhum operador em campo"). Fallbacks fabricados de OS/despacho no enriquecimento removidos.
  `grep operations-map.mock|Roberto Lima` = zero no repo.
- **R6.1 painel lateral**: operador (nome/equipe/status/bateria/velocidade/"ultimo visto ha X") -> OS
  ativa -> "Abrir OS" `/work-orders/:id` (sem OS -> chip); despacho -> "Acompanhar despacho".
- **Stale**: `FIELD_LOCATION_STALE_THRESHOLD_MS` (15min, exportado); linha ambar no pin + Alert no painel.
- **R6.4 badges**: "Em manutencao" (set de MO `em_execucao`, F2) e "Sem seguro" (complemento do set
  `vigente`, F4), 1 fetch por refresh, gated por permissao, aplicados so com `source==="api"` (erro nunca
  vira falso "sem seguro"); Links com aria-label; deep-link `/fleet/insurance?vehicle=<id>`.
- **D-015**: grant aditivo `insurance_policies:read` ao `field_dispatcher` (LEI do mapa) + campo aditivo
  `vehicleId` no `toWorkOrderListDto` (sem ele o badge seria elemento morto em producao).
- **R6.3** polling 30s + SSE + cleanup preservados.

### Gate mecanico (verde)

- Frontend: `check` OK · `test:smoke` **161/161** (11 novos + lockstep) · `build` OK.
- Backend: `check` OK · `npm test` 15/15 · regressoes WO+mobile-contracts **42/42** (campo DTO aditivo).
- Sem migration (nenhuma tabela nova). Testes N=6 -> **M=16**. KPIs NAO publicados (C3).
- Pendencias: P-019 (personas demo residuais fora do mapa — plataforma/login).

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F5 Danos (em gate) [Claude Code]

### Status

F1-F4 mergeadas (#142-#145), validador APROVADO. **F5 Danos** implementado (backend + web) na branch
`bloco-f5-danos`, gate mecanico VERDE; pixel-master + workflow adversarial de seguranca + validador-mestre.

### Entregue (F5)

- Backend `src/modules/damages/` (espelha `insurance-policies/`): `Damage` (`/api/v1/damages`) + tabela
  `DamageAttachment`, FK composta `(tenant_id, vehicle_id) -> vehicles` + `work_order_id?` validado no
  tenant, `Decimal(20,6)` (custos), `timestamptz`, RLS ENABLE+FORCE + policy nas DUAS tabelas na migration
  `20260716000000_add_damages`.
- **R5.1** maquina de estados `registrado→em_tratativa→resolvido` (422). **R5.2 fotos**: reusam o STORAGE
  PROVIDER do checklist (D-014 — sem storage novo/presigned); upload multipart (allowlist mime 415, tamanho
  413, checksum SHA-256), galeria + download autenticado; **DTO expoe so metadados seguros** (nunca
  path/key/bucket/checksum/base64/tenant externo). **R5.3** dano -> OS de origem (`/work-orders/:id`);
  viatura -> cadastro. Permissoes `damages:read|create|update` (operator/field_tech registram; manager trata).
- Web `frontend/src/modules/fleet/damages/` (`/fleet/damages`): lista densa + cards de totais + modal +
  detalhe com **galeria de fotos** (thumbnail via blob autenticado; upload/baixar/remover; erro 415).
  Chips situacao+gravidade; menu de transicao; OS -> link. 4 estados; D-007.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F5 explicito 19/19** · regressoes insurance+checklist-attach+
  checklist-routes+fines 34/34 (**checklist intocado**) · `build` OK. Frontend: `check` OK · `test:smoke`
  **150/150** · `build` OK.
- Migration up/down no `erp-postgres`: UP cria damages+damage_attachments com RLS(t|t)+policy nas duas +
  FK composta attachment->damage; DOWN (attachments antes de damages) limpo.
- Fidelidade: frontend-pixel-master. Seguranca: workflow adversarial (leak de DTO, RLS/isolamento nas 2
  tabelas, seguranca multipart, integridade do checklist). Testes 30 novos F5 (back 19 + front 11) sobre
  N=7 -> **cota 200%**. KPIs NAO publicados (C3).

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F4 Seguros (em gate) [Claude Code]

### Status

F1 (#142), F2 (#143), F3 (#144/48788d1) mergeadas, validador APROVADO. **F4 Seguros** implementado
(backend + web) na branch `bloco-f4-seguros`, gate mecanico VERDE; validador-mestre em execucao.

### Entregue (F4)

- Backend `src/modules/insurance-policies/` (espelha `fines/`): `InsurancePolicy`
  (`/api/v1/insurance-policies`), FK composta `(tenant_id, vehicle_id) -> vehicles`,
  `@@unique([tenant_id, numero_apolice])`, `Decimal(20,6)` (valor), `timestamptz`, RLS ENABLE+FORCE +
  policy inline na migration `20260715000000_add_insurance_policies`.
- **R4.1** status `vencida` DERIVADO (`deriveInsuranceStatus`; nunca armazenado; coluna so vigente|cancelada);
  setar vencida = 422 `cannot_set_derived_status`; filtro de lista traduz o status derivado.
- **R4.2** `runInsuranceRenewalNotifications` idempotente por janela (30/15/7d; chaves
  `insurance:<id>:Nd`; rodar 2x = sem duplicatas). **unicidade** 409/201; `vigencia_fim>inicio` (400).
- **R4.3 adiado** (P-016): indicador "sem apolice vigente" na Viatura/Mapa fica para F6/dedicado (helper
  `hasActivePolicy` exportado). Permissoes `insurance_policies:read|create|update` (operator/auditor leem).
- Web `frontend/src/modules/fleet/insurance/` (`/fleet/insurance`): lista densa + **barra de vigencia**
  (proximidade colorida com rotulo textual), cards de totais (apolices/vigentes/a vencer ≤30d/vencidas),
  Cancelar/Reativar por status derivado, modal (409 sob Nº da apolice; sem campo status). 4 estados; D-007.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F4 explicito 23/23** · regressoes fines+maintenance+fuel 45/45 ·
  `build` OK. Frontend: `check` OK · `test:smoke` **139/139** · `build` OK.
- Migration up/down no `erp-postgres`: UP tabela + 2 uniques compostas + RLS(t|t) + policy; DOWN limpo.
- Fidelidade: frontend-pixel-master. Testes 34 novos F4 (backend 23 + front 11) sobre N=7 -> **cota 200%**.
- KPIs NAO publicados (C3).

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F3 Multas (em gate) [Claude Code]

### Status

F1 (#142/1950ade) e F2 (#143/59decac) mergeadas, validador APROVADO. **F3 Multas** implementado
(backend + web) na branch `bloco-f3-multas`, gate mecanico VERDE; validador-mestre em execucao.

### Entregue (F3)

- Backend `src/modules/fines/` (espelha `maintenance-orders/`): `Fine` (`/api/v1/fines`), FK composta
  `(tenant_id, vehicle_id) -> vehicles`, `@@unique([tenant_id, numero_auto])`, `Decimal(20,6)` (valor),
  `timestamptz`, RLS ENABLE+FORCE + policy inline na migration `20260714000000_add_fines`.
- **R3.1** maquina de estados table-driven (recebida→em_recurso→deferida/indeferida→paga; cancelada);
  invalida = 422. **Cancelar so admin** (`tenant_admin`/`super_admin`) senao 403 `cancel_requires_admin`.
- **R3.3** unicidade `numero_auto` por tenant: 409 duplicado / 201 outro tenant. **Condutor** opcional
  validado no tenant (400 se cross-tenant); via `coreService.getUserForTenant`.
- **R3.2** `runFineDueNotifications` idempotente (key `fine_due:<id>`); prazos coloridos na UI
  (<=7d ambar, vencido vermelho). Permissoes `fines:read|create|update` (operator so leitura; finance escreve).
- Web `frontend/src/modules/fleet/fines/` (`/fleet/fines`): lista densa, filtros na URL (status/viatura/
  "a vencer"), cards de totais (multas, valor, a vencer), coloracao de prazo, menu de transicao (Cancelar
  so admin), modal (409 sob Nº do auto). Condutor -> `/users`; viatura -> `/cadastros/viaturas`. 4 estados; D-007.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F3 explicito 24/24** · regressoes maintenance+fuel+WO+FD 34/34 ·
  `build` OK. Frontend: `check` OK · `test:smoke` **128/128** · `build` OK.
- Migration up/down no `erp-postgres`: UP tabela + 2 uniques compostas + 2 FKs + RLS(t|t) + policy; DOWN limpo.
- Fidelidade: frontend-pixel-master. Testes 35 novos F3 (backend 24 + front 11) sobre N=8 -> **cota 200%**.
- KPIs NAO publicados (C3).

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F2 Manutencao (em gate) [Claude Code]

### Status

F1 Abastecimento mergeada (PR #142, merge 1950ade, validador APROVADO). **F2 Manutencao** implementado
(backend + web) na branch `bloco-f2-manutencao`, gate mecanico VERDE; validador-mestre em execucao.

### Entregue (F2)

- Backend `src/modules/maintenance-orders/` (espelha `fuel-logs/`): `MaintenanceOrder`
  (`/api/v1/maintenance-orders`), FK composta `(tenant_id, vehicle_id) -> vehicles`, `Decimal(20,6)`
  (custo), `timestamptz`, RLS ENABLE+FORCE + policy inline na migration `20260713000000_add_maintenance_orders`.
- **R2.1** maquina de estados table-driven (espelha `field-dispatch.validators`): transicao invalida = 422;
  **concluir exige custo + data** (422). **R1.2** odometro cross-entity (manutencoes + abastecimentos) = 422.
- **R2.3** viatura em `em_execucao` indisponivel: guard read-only `hasActiveMaintenance`/`assertVehicleAvailable`
  so em `work-order.service.create()` (OS nova) -> 409 `vehicle_in_maintenance`; **field-dispatch intocado**
  (regressao 8/8 verde). Fronteira: assign nao passa pelo guard -> P-013.
- **R2.2** `runMaintenanceDueNotifications` idempotente (key `maintenance_due:<id>`; rodar 2x = 1 aviso).
- Permissoes `maintenance_orders:read|create|update`. Web `frontend/src/modules/fleet/maintenance/`
  (`/fleet/maintenance`): abas Preventivas/Corretivas/Historico, afford. de transicao (so proximas validas),
  modal Concluir (custo+data), 4 estados, sem link morto de pecas (F7). D-007.

### Gate mecanico (verde)

- Backend: `check` OK · `npm test` 15/15 · **F2 explicito 26/26** · regressoes WO+field-dispatch+fuel-logs
  28/28 · `build` OK. Frontend: `check` OK · `test:smoke` **117/117** · `build` OK.
- Migration up/down no `erp-postgres`: UP cria tabela+indices+2 FKs+RLS(t|t)+policy; DOWN dropa limpo.
- Fidelidade: frontend-pixel-master. Testes 34 novos F2 (backend 26 + front 8) sobre N=8 -> **cota 200%**.
- KPIs NAO publicados (C3).

## Atualizacao 2026-07-08 — Rodada BLOCO-AUTO-F: F1 Abastecimento (em gate) [Claude Code]

### Status

F0 (Fundacao/P&D do Modulo Controle) mergeada e aprovada pelo humano (PR #141, merge bed17db).
Iniciada a rodada F1–F12 automatica. **F1 Abastecimento** implementado (backend + web) na branch
`bloco-f1-abastecimento`, gate mecanico VERDE; validador-mestre em execucao antes do push/PR.

### Entregue (F1)

- Backend `src/modules/fuel-logs/` espelhando `customers/`: `FuelLog` (`/api/v1/fuel-logs`), FK composta
  `(tenant_id, vehicle_id) -> vehicles`, `Decimal(20,6)` para litros/valor, `timestamptz`, RLS
  ENABLE+FORCE + policy `app.current_tenant_id` inline na migration `20260712000000_add_fuel_logs`.
- Regras: **km/L derivado no servidor** (nunca armazenado; baseline "—"); **odometro monotonico** por
  viatura -> 422 `odometer_regressive`; vinculo de viatura obrigatorio (400 se cross-tenant/inexistente).
- Permissoes novas `fuel_logs:read|create|update` (espelham `vehicles:*`, ajustadas por `navigation-matrix`).
- Web `frontend/src/modules/fleet/fuel/` (rota `/fleet/fuel`, PermissionGuard `fuel_logs:read`): lista densa
  (filtros na URL: viatura/periodo/status/busca) + cards de totais (litros, R$, **km/L medio da frota**
  agregado real) + modal (sem campo km/L; 422 sob o campo odometro). 4 estados; D-007 (mock/erro -> vazio).
  Ajuste backward-compatible em `dense-list/useDenseList.ts` (preserva params estrangeiros da URL).

### Gate mecanico (verde)

- Backend: `npm run check` OK · `npm test` (core-saas) 15/15 · **F1 explicito 22/22** · `npm run build` OK.
- Frontend: `check` OK · `test:smoke` **109/109** (incl. `fuel-logs.adapter`+`fuel-logs.smoke`) · `build` OK.
- Migration **up/down** aplicada no `erp-postgres`: UP cria tabela+4 indices+2 FKs+RLS(t|t)+policy; DOWN
  (rollback documentado) dropa limpo. `git diff --check` limpo.
- Fidelidade: frontend-pixel-master revisou; 2 correcoes aplicadas (grid de KPIs responsivo via `auto-fit`;
  aria-labels por linha). Testes 30 novos F1 (backend 22 + front 8) sobre N=7 -> **cota 200% cumprida**.

### KPIs

NAO publicados (politica C3: PR de feature nao altera `Kpis/*`; propostos so no relatorio final;
marco `…K` apos aprovacao humana).

## Atualizacao 2026-07-07 — Rodada BLOCO-AUTO A→D concluida (13 PRs #127–#139) [Claude Code]

### Status

Rodada automatica completa mergeada na `main` (squash + branch deletada, CI 3/3 verde em todas):
cadastros Cliente/Viatura/Equipe/Servico (banco+API+tela+RBAC+RLS), menu Cadastros, OS integrada
aos cadastros com snapshot server-side congelado, cadastro rapido na OS, listas densas, detalhe
de OS enriquecido, dashboard com agregados reais por tenant (`GET /dashboard/summary`), e mobile
(dados de cliente + selecao de viatura/equipe offline-first, Drift v9→v11 aditivo, contrato
`mobile_work_order_actions_sync@2026-07-07.d1` aditivo). Testes: flutter 764→782, smoke web
44→101, +86 testes backend novos; regressoes 39/39 inalteradas. Trilha completa, decisoes
(D-005..D-009) e pendencias (P-003..P-011) em `agent-orchestration/execucao-blocos-A-D/` e
`controle/`. KPIs NAO publicados (aguardam avaliacao humana, politica C3).

## Atualizacao 2026-06-18 — B-106 Adapter GPS nativo real + permissoes Android/iOS

### Status

Implementacao em branch `feature/mobile-native-gps-permissions`, com adapter GPS nativo real conectado ao Flutter e KPIs duplos atualizados.

### Entregue

- Dependencia `geolocator` adicionada ao Flutter.
- Android com permissoes foreground/when-in-use: `ACCESS_FINE_LOCATION` e `ACCESS_COARSE_LOCATION`.
- iOS com `NSLocationWhenInUseUsageDescription`.
- `GeolocatorDeviceLocationProvider` com port testavel e timeout seguro.
- `LocationConsentStore` com opt-in explicito antes do primeiro pedido nativo.
- Captura manual somente por `Enviar localizacao agora`.
- Sem background tracking, stream continuo, timer ou envio silencioso.
- Field Location preserva `POST /api/v1/mobile/field-locations` e payload seguro.
- KPIs mobile e raiz atualizados para B-106.

### Lacunas remanescentes

- Geofencing pendente.
- Roteirizacao pendente.
- Provider externo de mapa pendente, se aprovado.
- Approval real pendente.
- Conflitos manuais avancados pendentes.
- Hardening final de evidencias/storage pendente.
- Piloto Android real ainda precisa validacao em dispositivo fisico.

---

## Atualizacao 2026-06-17 — B-152F KPIs duplos pos-B-105

### Status

Correcao documental obrigatoria para liberar o proximo bloco depois do gate
B-152. A correcao sincroniza `Kpis/` raiz com `mobile/flutter_app/Kpis/` e nao
implementa feature.

### Entregue

- `Kpis/` raiz reflete B-105 e os percentuais mobile.
- Criados `Kpis/kpis-latest.json`, `Kpis/kpis-history.json` e `Kpis/README.md`.
- `Kpis/index.html` e `mobile/flutter_app/Kpis/index.html` contem B-105/totais
  de forma literal.
- Politica permanente de KPIs duplos documentada.

### Politica permanente

- Mexeu Flutter/mobile: atualizar `mobile/flutter_app/Kpis/*` e refletir
  percentuais mobile em `Kpis/*`.
- Mexeu fora do mobile: atualizar `Kpis/*`.
- Mexeu nos dois: atualizar os dois conjuntos.
- Se existir `index.html`: atualizar tambem o HTML.

### Valores refletidos

- Flutter Tests 613/613.
- Backend Tests 15/15.
- Backend Contract Tests focados 47/47.
- Modulos Flutter 17/17.
- MVP Demo 87%.
- MVP Vendavel 64%.
- Blocos entregues 35.

---

## Atualizacao 2026-06-17 — B-105 Fundacao de GPS/mapa operacional da OS

### Status

Implementacao em branch `feature/mobile-gps-operational-map`, validada
localmente com suite completa e pronta para PR normal.

### Entregue

- Flutter: `DeviceLocationProvider` abstrato/testavel, com runtime seguro de
  indisponibilidade quando nao ha adapter GPS nativo real.
- Drift local: `schemaVersion 6` com `field_location_events`.
- Sync: `POST /api/v1/mobile/field-locations` via cliente HTTP autenticado,
  payload controlado e sem tenant/token/path/base64/binario.
- AutoSync: Field Location executa antes de Work Orders, Checklist, Evidence e RDV.
- OS: card de localizacao operacional em detalhe/execucao e botao `Mapa`
  abrindo `/field-map?workOrderId=...`.
- `/field-map`: mapa operacional simples conectado a OS, sem Google Maps,
  Mapbox ou SDK externo.
- KPIs mobile atualizados para B-105: Flutter Tests 613/613, Backend Tests
  15/15, Backend Contract Tests focados 47/47, MVP Demo 87%, MVP Vendavel 64%.

### Lacunas remanescentes

- Adapter GPS nativo real.
- Permissoes Android/iOS e opt-in de privacidade.
- Provider externo de mapa, se aprovado.
- Background tracking, stream continuo, timer de coleta e envio silencioso.
- Roteirizacao e geofencing.

---

## Atualizacao 2026-06-17 — B-104 Upload real de fotos/evidencias

### Status

Implementacao em branch `feature/mobile-evidence-real-upload`, validada
localmente e pendente de PR.

### Entregue

- Backend: `POST /api/v1/mobile/evidence-uploads` multipart parcial com
  `evidence_id`, `client_evidence_id`, `sha256`, `size_bytes` e arquivo `file`.
- Tenant sempre resolvido pelo ator autenticado; `tenant_id` externo ignorado.
- Permissoes: `work_orders:update` ou `field_location:send`.
- JPEG/PNG ate 10 MB, checksum SHA-256 calculado no backend e resposta sem
  path fisico.
- Flutter: `EvidenceBlobStore` com `localBlobRef` opaco, `EvidenceUploadApi`,
  `EvidenceBinaryUploadService`, updater local apos metadata sync e autosync
  na ordem OS -> checklist -> evidence metadata -> evidence binary -> RDV.
- Drift local: `schemaVersion 5` para status de upload da evidencia.
- KPIs mobile atualizados para B-104.

### Lacunas remanescentes

- Presigned URL.
- Storage protegido final.
- Persistencia DB/Redis de arquivo/receipt.
- Antivirus.
- Auditoria completa e politica de retencao.

---

## Atualizacao 2026-06-16 — B-103 Flutter OS Sync Bidirecional

### QA pós-revisão humana

| Verificacao | Resultado |
|-------------|-----------|
| B-103 work order sync | **43/43** |
| Flutter full suite | **582/582** |

### Entregue

- `WorkOrderSyncCodec` envia `POST /api/v1/mobile/sync/work-order-actions`
  com envelope `{ client_batch_id, actions[] }`.
- `work_order.status_update` interno vira `work_order.status_change` no
  backend.
- `server_id` ou `work_order_id` real vira `payload.work_order_id`.
- `local_id` fica apenas em `metadata` e nao vira ID de backend.
- `dispatched` vira `assigned`, `enRoute` vira `on_route`, `arrived` vira
  `on_site` e `inService` vira `in_progress`.
- Replay real B-103 envia apenas `statusUpdate` backend-ready.
- `accepted` e `already_applied` limpam `pending` da WorkOrder local, mantendo o
  status de negocio local e preservando/atualizando `serverId` via `resultRef`.
- OS local-only permanece `pending`.
- `work_order.create`, `work_order.approval_request` e
  `work_order.evidence_attach` ficam fora do replay B-103.
- Parser tolerante le `body.data.accepted`, `rejected`, `conflicts`,
  `already_applied` e fallbacks legados `results`.
- Replay nao marca sucesso sem resposta real: `accepted`/`already_applied`
  viram `synced`, `rejected` vira `failed`, `conflict` permanece manual,
  missing result vira `MISSING_RESULT`.
- `conflict` marca a WorkOrder local como `conflict`; `failed` nao marca a OS
  como `synced`.
- `AutoSyncCoordinator` passa a executar Work Order sync.
- Replay de RDV passa a filtrar somente `ExpenseSyncActionTypes`, evitando
  captura de actions de OS.
- KPIs mobile e gap analysis atualizados para B-103.

### Pendente

- Upload real de evidencias (B-104).
- Criacao remota de OS/local-only mapping.
- Aprovacao real.
- GPS/mapa e tracking.
- Resolucao manual completa de conflitos.
- Piloto Android real.

---

## Atualizacao 2026-06-16 — B-102 Flutter Checklist Answers Sync

### QA parcial antes do sweep final

| Verificacao | Resultado |
|-------------|-----------|
| B-088 checklist sync replay | **16/16** |
| B-100 checklist remote templates | **44/44** |
| B-098F evidence sync | **10/10** |
| B-102 checklist answers sync | **38/38** |

### Entregue

- `ChecklistSyncBatchApi` agora usa Dio autenticado quando ha access token.
- `DioChecklistSyncBatchApi` envia `POST /api/v1/mobile/sync/checklist-actions`
  com envelope `{ client_batch_id, actions[] }`.
- `checklist_answer.upsert` vira `checklist.item_answer` ou
  `checklist.item_note`.
- `checklist_run.complete` vira `checklist.complete`.
- Replay real B-102 envia apenas `checklist_answer.upsert` e
  `checklist_run.complete` quando ha `server_run_id` ou `run_id` real.
- `local_run_id` permanece apenas em metadata e nao vira `run_id` de backend.
- `checklist_run.create`, markers, divergencia, acknowledgement e anexos ficam
  pending para blocos futuros.
- Parser tolerante le `body.data.accepted`, `rejected`, `conflicts`,
  `already_applied` e fallbacks legados `results`.
- Replay nao marca sucesso sem resposta real: `accepted`/`already_applied`
  viram `synced`, `rejected` vira `failed`, `conflict` permanece manual.
- Payload nao envia tenant externo, token, `Authorization`, path, base64,
  `file_data` ou binary.
- KPIs mobile e gap analysis atualizados para B-102.

### Pendente

- OS sync bidirecional (B-103).
- Checklist run creation/mapping remoto para runs locais.
- Checklist markers/divergencia/ack/anexos em lote.
- Upload real de evidencias (B-104).
- GPS/mapa.
- Aprovacao real.
- Piloto Android real.

---

## Atualizacao 2026-06-15 — B-101 Backend Mobile Checklist Available Endpoint

### QA final

| Verificacao | Resultado |
|-------------|-----------|
| `npm test` (core-saas) | **15/15** |
| Testes de contrato mobile (`node --test`) | **45/45** (+5 de B-101) |
| `npm run lint` | **0 erros** |
| `npm run build` | **0 erros** |
| `flutter analyze` | **No issues found** |
| `flutter test` (regressao) | **486/487** (1 instavel pre-existente) |

### Entregue

- `GET /api/v1/mobile/checklists/available` agora responde, do backend, um DTO mobile
  compativel com o parser Flutter B-100: `title` (de name), `schema_version` (de version),
  `status` normalizado `published -> active`, e envelope `{ data, items, meta }`.
- Tenant-scoped + RBAC (`checklist_runs:read`/`create`); somente templates publicados.
- DTO mobile dedicado (`toMobileChecklistTemplateDto`) — nao afeta o contrato web/tenant.
- 5 testes de contrato novos (`tests/mobile-checklists-available.test.ts`).

### Descoberta

O handler nao estava ausente (como a B-100 supos): estava em `checklist.routes.ts`, nao
em `mobile.routes.ts`. A lacuna real era de contrato (campos/status), agora corrigida.

### Limitacao conhecida (CI)

`npm test`/CI roda apenas `core-saas.test.ts`. Os testes de contrato mobile (incl. os
pre-existentes) sao orfaos do runner; rodam via `node --test`. Wiring de CI fica para
B-102 (`package.json` fora do escopo da B-101).

### Pendente

- Sync write de respostas de checklist (mobile -> backend).
- Upload real de evidencias; OS sync bidirecional; GPS; aprovacao real.

---

## Atualizacao 2026-06-15 — B-100 Flutter Checklist Remote Templates

### QA final

| Verificacao | Resultado |
|-------------|-----------|
| `flutter analyze` | **No issues found** |
| `flutter test` | **486/487 passando** (+44 novos de B-100; 1 pre-existente instavel passa isolado) |
| `npm test` | **15/15 passando** |
| `npm run lint` | **0 erros** |
| `npm run build` | **0 erros** |

### Entregue

- `ChecklistRepository` conectado ao `GET /api/v1/mobile/checklists/available`.
- Parser tolerante (camelCase/snake_case + envelopes `checklists`/`items`/`data`).
- Pull state: `isPulling`, `lastPulledAt`, `lastPullError`, `hasCache`, `refresh()`.
- `ChecklistPullOutcome` enum (success, cached, error, pulling).
- `ChecklistAvailableScreen` stateful com `RefreshIndicator` e banners de UX
  (loading, erro+retry, ultima atualizacao, cache offline, vazio+retry).
- Fallback resiliente: remoto → cache Drift → seeds locais.
- 44 testes novos; KPIs atualizadas para B-100.

### Limitacao conhecida (backend)

A rota `GET /api/v1/mobile/checklists/available` esta listada como implementada no
catalogo de bootstrap, mas o handler esta **ausente** em `mobile.routes.ts`. O
Flutter trata com fallback para cache/seeds (nunca quebra). Implementacao da rota
backend fica para B-101 (fora do escopo mobile-only desta entrega).

---

## Atualizacao 2026-06-14 — B-099K Project KPIs Dashboard

### Entregue

- Criado `mobile/flutter_app/Kpis/` com dashboard HTML/CSS/JS sem dependencias externas.
- `Kpis/kpis-latest.json` — snapshot atual (B-099) com metricas reais e estimadas.
- `Kpis/kpis-history.json` — historico de snapshots B-094 → B-099.
- `Kpis/kpis-history.md` — registro legivel do historico.
- `Kpis/index.html` + `styles.css` + `app.js` — dashboard com 11 secoes.
- `Kpis/README.md` — instrucoes de uso e atualizacao.

### Regra estabelecida

**A partir da B-099K, toda entrega deve atualizar `mobile/flutter_app/Kpis/`:**
editar `kpis-latest.json`, adicionar snapshot em `kpis-history.json` e entrada em `kpis-history.md`.
Commitar com `docs(kpis): update dashboard for B-XXX`.

### Visualizacao

```bash
npx serve mobile/flutter_app/Kpis/
# Abre em http://localhost:3000
```

---

## Atualizacao 2026-06-14 — B-099 Flutter Real Work Orders Pull

### QA final

| Verificacao | Resultado |
|-------------|-----------|
| `flutter test` | **443/443 passando** (+35 novos de B-099) |
| `npm test` | **15/15 passando** |
| `npm run lint` | **0 erros** |
| `npm run build` | **0 erros** |

### Flutter — inventario funcional atualizado

| Modulo | Status | Observacao |
|--------|--------|------------|
| Auth/Login | Pronto | Real via `--dart-define=ERP_AUTH_MODE=remote` |
| Bootstrap/Session | Pronto | Dual-format: aceita contrato minimal B-098 e expandido B-098A |
| Feature Flags | Pronto | FeatureFlag + CapabilityStatus; helpers isFeatureEnabled/featureStatus |
| Sync Cursors | Pronto (parsed) | SyncCursors parseados; prontos para uso incremental |
| Multi-tenant | Pronto | TenantSelectorScreen + BootstrapNotifier.switchTenant() |
| OS — lista local | Pronto | DriftWorkOrderLocalStore ativo |
| OS — pull remoto | **Pronto** | GET /api/v1/work-orders; upsert Drift; fallback cache; banners UI |
| OS — sync bidirecional | Pendente | Alteracoes locais nao enviadas ao backend (B-100+) |
| Checklist configuravel | Pronto (modelos ricos) | — |
| Checklist renderers | Pronto (registry) | 10 tipos + fallback |
| Sync screen | Melhorado | Grupos por dominio, KPIs |
| Diagnostics | Dev-only | Protegida por kIsDevMode |
| Approvals | Placeholder | — |
| Inventory | Pronto (local-first) | — |
| Field map | Placeholder | — |

### Proximos passos sugeridos

- B-100: Push de alteracoes locais de OS para o backend (sync bidirecional)
- B-101: Conectar backend real de checklists
- B-102: Upload real de fotos (image_picker + presigned URL)

---

## Atualizacao 2026-06-14 — B-098B Flutter Consume Expanded Bootstrap Contract

### QA final

| Verificacao | Resultado |
|-------------|-----------|
| `flutter analyze` | **No issues found** |
| `flutter test` | **413/413 passando** (+42 novos de B-098B) |
| `npm test` | **15/15 passando** |
| `npm run lint` | **0 erros** |
| `npm run build` | **0 erros** |

### Flutter — inventario funcional atualizado

| Modulo | Status | Observacao |
|--------|--------|------------|
| Auth/Login | Pronto | Real via `--dart-define=ERP_AUTH_MODE=remote` |
| Bootstrap/Session | Pronto | Dual-format: aceita contrato minimal B-098 e expandido B-098A |
| Feature Flags | Pronto | FeatureFlag + CapabilityStatus; helpers isFeatureEnabled/featureStatus |
| Sync Cursors | Pronto (parsed) | SyncCursors parseados; consumo por B-099 |
| Multi-tenant | Pronto | TenantSelectorScreen + BootstrapNotifier.switchTenant() |
| Bootstrap error | Pronto | _BootstrapErrorView com retry amigavel |
| Profile | Pronto | — |
| Connectivity | Pronto | — |
| Auto sync | Pronto (local) | — |
| RDV/Despesas | Pronto (local-first) | — |
| OS | Pronto (SQLite) | DriftWorkOrderLocalStore ativo |
| Checklist configuravel | Pronto (modelos ricos) | — |
| Checklist renderers | Pronto (registry) | 10 tipos + fallback |
| Sync screen | Melhorado | Grupos por dominio, KPIs |
| Diagnostics | Dev-only | Protegida por kIsDevMode |
| Approvals | Placeholder | — |
| Inventory | Pronto (local-first) | — |
| Field map | Placeholder | — |

### Proximos passos sugeridos

- B-099: Work Orders pull real via syncCursors.workOrdersCursor
- B-100: Conectar backend real de checklists
- B-101: Upload real de fotos (image_picker + presigned URL)

---

## Atualizacao 2026-06-14 — B-098 Flutter Real Auth and Bootstrap

### QA final

| Verificacao | Resultado |
|-------------|-----------|
| `flutter analyze` | **No issues found** |
| `flutter test` | **352/352 passando** (+30 novos de B-098, +7 de B-097 recontagem) |
| `npm test` | **15/15 passando** |
| `npm run lint` | **0 erros** |
| `npm run build` | **0 erros** |

### Flutter — inventario funcional atualizado

| Modulo | Status | Observacao |
|--------|--------|------------|
| Auth/Login | Pronto | Real via `--dart-define=ERP_AUTH_MODE=remote` |
| Bootstrap/Session | Pronto | Dual-provider: FutureProvider (compat) + AsyncNotifierProvider (retry/switch) |
| Multi-tenant | Pronto | TenantSelectorScreen + BootstrapNotifier.switchTenant() |
| Bootstrap error | Pronto | _BootstrapErrorView com retry amigavel |
| Profile | Pronto | — |
| Connectivity | Pronto | — |
| Auto sync | Pronto (local) | — |
| RDV/Despesas | Pronto (local-first) | — |
| OS | Pronto (SQLite) | DriftWorkOrderLocalStore ativo |
| Checklist configuravel | Pronto (modelos ricos) | — |
| Checklist renderers | Pronto (registry) | 10 tipos + fallback |
| Sync screen | Melhorado | Grupos por dominio, KPIs |
| Diagnostics | Dev-only | Protegida por kIsDevMode |
| Approvals | Placeholder | — |
| Inventory | Pronto (local-first) | — |
| Field map | Placeholder | — |

### Proximos passos sugeridos

- B-099: Upload real de fotos (image_picker + presigned URL)
- B-100: Conectar backend real de checklists
- B-101: Notificacoes push (FCM)

---

## Atualizacao 2026-06-14 — B-097 Flutter Mobile MVP Stabilization

### QA final

| Verificacao | Resultado |
|-------------|-----------|
| `flutter analyze --no-fatal-infos` | **No issues found** |
| `flutter test` | **315/315 passando** (+35 novos) |
| `npm test` | **15/15 passando** |
| `npm run lint` | **0 erros** |
| `npm run build` | **0 erros** |

### Flutter — inventario funcional atualizado

| Modulo | Status | Observacao |
|--------|--------|------------|
| Auth/Login | Pronto | Campos limpos; acesso dev em kIsDevMode |
| Bootstrap/Session | Pronto | — |
| Profile | Pronto | — |
| Connectivity | Pronto | — |
| Auto sync | Pronto (local) | — |
| RDV/Despesas | Pronto (local-first) | Stub nao crasha mais |
| Recibos/Evidencias RDV | Pronto (metadata) | — |
| OS | Pronto (persistido SQLite) | DriftWorkOrderLocalStore ativo |
| Work Order evidence | Pronto (schema v4) | Tabela work_order_evidence criada |
| Checklist configuravel | Pronto (modelos ricos) | ChecklistTemplate versionado |
| Checklist renderers | Pronto (registry) | 10 tipos nativos + fallback controlado |
| Checklist persistence Drift | Pronto | — |
| Checklist sync replay | Pronto | — |
| Evidencias camera/galeria | Stub seguro | onPressed: null |
| Sync screen | Melhorado | Grupos por dominio, KPIs, banner backend-pending |
| Diagnostics | Dev-only | Protegida por kIsDevMode em producao |
| Approvals | Placeholder | — |
| Inventory | Pronto (local-first) | — |
| Field map | Placeholder | — |

### Proximos passos sugeridos

- B-098: Conectar backend real de checklists (substituir PendingBackendChecklistSyncBatchApi)
- B-099: Upload real de fotos (image_picker + presigned URL)
- B-100: Auth remota como default (DioAuthRepository)

---

## Atualizacao 2026-06-13 — B-094 (v2) QA Geral + Organizacao Flutter + Estrategia de PR

### QA Flutter — resultado final

| Verificacao | Resultado |
|-------------|-----------|
| `flutter pub get` | OK |
| `dart format --set-exit-if-changed .` | **CLEAN — 0 alterados** |
| `flutter analyze --no-pub` | **No issues found** |
| `flutter test --no-pub` | **280/280 passando** |
| `git diff --check` antes e depois | **CLEAN** |

### Flutter — inventario funcional

| Modulo | Status | Pronto para demo? |
|--------|--------|-------------------|
| Auth/Login | Pronto (local/dev) | Parcial |
| Bootstrap/Session | Pronto | Sim |
| Profile | Pronto | Sim |
| Connectivity | Pronto | Sim |
| Auto sync | Pronto (local) | Parcial |
| RDV/Despesas | Pronto (local-first) | Parcial |
| Recibos/Evidencias RDV | Pronto (metadata) | Parcial |
| OS | Pronto (local-first) | Sim (local) |
| Checklist configuravel | Pronto (local-first) | Sim (local) |
| Checklist persistence Drift | Pronto | Sim |
| Checklist sync replay | Pronto | Sim |
| Evidencias camera/galeria | Pronto (metadata) | Parcial |
| WorkOrder evidence | Pronto (metadata) | Parcial |
| Sync screen | Pronto | Sim |
| Diagnostics | Pronto | Sim |
| Approvals | Parcial | Parcial |
| Inventory | Pronto (local-first) | Sim (local) |
| Field map | Placeholder | Nao |

### Estrategia de PRs

- **PR A — Flutter Mobile Foundation** (prioridade maxima): `mobile/flutter_app/**` — ~139 arquivos — draft primeiro
- **PR B — Agent Orchestration**: `agent-orchestration/**` — 22 arquivos
- **PR C — Docs mobile**: `docs/mobile-*.md` + `docs/expense-management.md` + `docs/modules.md` — 6 arquivos
- **PR D — Prototipo HTML**: `docs/prototypes/flutter-mobile/**` — 2 arquivos grandes
- **PR E — Backend/Frontend polish**: backend, React, README — 7 arquivos

### Branch recomendada

`feature/flutter-mobile-field-ops-foundation` — criar a partir do HEAD atual, com autorizacao do usuario, antes de staged Flutter.

### Lacunas Flutter para producao

- Upload real de evidencias (S3 presigned URL)
- Auth com backend real em producao (JWT refresh em prod)
- Pull de OS, checklists e inventario do servidor
- GPS/mapa operacional (placeholder)
- Backoff exponencial no sync
- QA manual em emulador Android/iOS real

### KPIs atualizados

| KPI | Valor atual |
|-----|-------------|
| Testes Flutter | 280/280 |
| flutter analyze | 0 issues |
| dart format | CLEAN |
| Flutter demo (local) | ~70% |
| Flutter V-0.01 vendavel | ~40% |
| PR readiness | Planejado, aguarda autorizacao de branch |

---

## Resumo

Repositorio organizado com base no GitHub oficial e na documentacao v1 enviada nesta sessao.

## Entregas realizadas

- importacao da documentacao de produto v1
- adicionados arquivos-base de governanca
- adicionada estrutura `agent-orchestration/`
- adicionada fundacao tecnica minima em Node.js + TypeScript
- registrada e consolidada divergencia arquitetural entre memoria historica e repositorio atual (baseline vigente: Node.js + TypeScript)

## Riscos e pendencias

- validacao final da stack de backend
- dependencias Node instaladas localmente, incluindo Prisma ORM
- ainda nao ha push remoto desta organizacao pelo bloqueio de rede do container

## Proximo passo objetivo

Iniciar implementacao do core SaaS do MVP competitivo.

## Atualizacao 2026-05-21 - Bloco 02 Core SaaS + RBAC

### Implementado

- criado modulo `src/modules/core-saas/` com separacao por `routes`, `services`, `store`, `types`, `permissions` e `middleware`
- criado catalogo inicial de permissoes: `tenant.manage`, `users.manage`, `users.read`, `roles.manage`, `audit.read`, `os.manage`, `os.read`, `inventory.manage`, `inventory.read`, `finance.manage`, `finance.read`
- definidos roles padrao `super_admin`, `tenant_admin`, `manager`, `technician` e `viewer`
- preservados roles legados ja usados no repositorio para nao quebrar comportamento existente
- implementado `tenantContextMiddleware` baseado em headers de tenant, usuario, role e permissoes
- implementado middleware `requirePermission(permission)` com resposta 403 padronizada
- adicionados endpoints protegidos para `tenants`, `users`, `roles` e leitura inicial de auditoria
- reforcado isolamento multi-tenant nos endpoints: listagens retornam apenas dados do tenant do contexto e acesso cruzado retorna 403
- criada auditoria minima em memoria com `action`, `actor_user_id`, `tenant_id` e `timestamp`
- ampliados testes de Core SaaS/RBAC para acesso permitido, acesso negado, isolamento por tenant, permission mismatch, role sem permissao e cross-tenant denied

### Limitacoes atuais

- store ainda e em memoria, com interface preparada para substituicao futura por PostgreSQL
- autenticacao real ainda nao existe; o contexto de tenant/usuario/role vem de headers internos para viabilizar o bloco de autorizacao
- auditoria ainda nao possui persistencia, retencao, correlacao de request ou trilha imutavel
- permissoes de OS, estoque e financeiro ja existem no catalogo, mas seus modulos de dominio ainda nao foram implementados

### Proximos passos

- substituir contexto por claims autenticadas quando o modulo de auth for iniciado
- criar repositorios PostgreSQL para tenants, users, roles e audit events
- evoluir auditoria com request_id, ip/origem, payload resumido e politica de retencao
- aplicar o mesmo padrao RBAC aos proximos modulos operacionais

## Atualizacao 2026-05-21 - Bloco 03 PostgreSQL + Prisma

### Implementado

- instalado Prisma ORM e Prisma Client para PostgreSQL
- criada configuracao `prisma.config.ts` compativel com Prisma 7
- criado `prisma/schema.prisma` com modelos iniciais `Tenant`, `Branch`, `User`, `Role`, `Permission`, `RolePermission` e `AuditLog`
- criada migration versionada `prisma/migrations/20260521000000_init_core_saas/migration.sql`
- criado seed inicial com tenant demo, filial principal, permissoes, roles padrao, usuario admin demo sem senha e evento de auditoria
- criado singleton `src/database/prisma.ts` usando adapter PostgreSQL
- adicionados repositories Prisma iniciais para tenant, user, role e audit log
- criado `docs/database.md` com decisao tecnica, modelo shared-schema e plano de transicao
- atualizado `.env.example` com `DATABASE_URL` placeholder local
- adicionados scripts `db:generate`, `db:migrate`, `db:seed` e `db:studio`

### Limitacoes atuais

- as rotas continuam usando store em memoria para manter transicao segura e nao quebrar o backend atual
- migrations nao foram aplicadas contra banco real nesta etapa
- `DATABASE_URL` real nao foi criado nem versionado
- o usuario admin demo nao possui senha; autenticacao real sera bloco futuro
- ainda nao ha tabela de atribuicao persistente entre usuarios e roles

### Proximos passos

- aplicar migration em PostgreSQL local ou ambiente de desenvolvimento controlado
- criar atribuicao persistente de roles para usuarios
- trocar gradualmente services/rotas para repositories Prisma
- ampliar testes de repositories com banco isolado de teste

## Atualizacao 2026-05-21 - Hardening de dependencias

### Vulnerabilidades analisadas

- `@hono/node-server < 1.19.13`, severidade moderada, advisory `GHSA-92pp-h63x-v22m`
- cadeia afetada: `prisma` -> `@prisma/dev` -> `@hono/node-server`
- dependencia direta afetada: `prisma`
- dependencia vulneravel direta no grafo: `@hono/node-server`, transitiva
- `npm audit fix` sem `--force` nao corrigiu; o audit sugeria `npm audit fix --force` com downgrade/breaking para `prisma@6.19.3`

### Correcoes aplicadas

- adicionado override seguro de patch para `@hono/node-server@1.19.13`
- movido `prisma` para `devDependencies`, pois e ferramenta de CLI/migrations e nao dependencia runtime do servidor
- mantidos `@prisma/client`, `@prisma/adapter-pg` e `dotenv` em dependencies por uso em runtime/repositories/Prisma Client
- removido `pg` como dependencia direta; ele permanece no lock como dependencia transitiva de `@prisma/adapter-pg`
- `npm audit` passou sem vulnerabilidades

### Avisos restantes

- `npm install` ainda emite `EBADENGINE` para `@prisma/streams-local@0.1.2`, dependencia transitiva de `@prisma/dev`, que declara Node `>=22.0.0`
- nao foi feito downgrade do Prisma nem elevacao do engine do projeto porque o backend atual esta em Node 20 e os comandos `prisma validate`, `prisma generate`, `npm run check` e `npm test` passam nesse ambiente
- remover totalmente esse aviso exige aguardar ajuste upstream do Prisma 7, migrar o projeto para Node 22, ou avaliar downgrade planejado do Prisma com mudancas de schema/config

## Atualizacao 2026-05-26 - Bloco 04A Infra local minima

### Implementado

- docker-compose local adicionado com PostgreSQL 16 e Redis 7
- volumes nomeados, healthchecks e network propria configurados para desenvolvimento local
- `.env.example` ampliado com `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, expiracao JWT e CORS local
- CI inicial criado em `.github/workflows/ci.yml` com geracao do Prisma Client, `check`, `test` e `build`
- criado `docs/deployment.md` com fluxo local de infraestrutura, migrations, seed e validacao
- criado `docs/github-workflow.md` com padrao de branches, commits, PR e checklists
- README atualizado com instrucoes locais de Docker Compose, backend, banco e frontend existente

### Limitacoes

- auth real ainda nao implementada
- rotas ainda podem usar store em memoria
- Redis ainda pode nao estar integrado ao runtime
- deploy produtivo ainda nao configurado

### Proximos passos

- criar UserRole persistente
- aplicar migrations em banco local
- trocar gradualmente Core SaaS para repositories Prisma
- iniciar auth local tenant-scoped

## Atualizacao 2026-05-27 - Bloco 04B.1 UserRole persistente

### Implementado

- criado vinculo persistente entre usuarios e papeis via `user_role_assignments`
- adicionada migration `user_role_assignments` com FKs, indices tenant-scoped e indice unico parcial para atribuicoes globais
- seed atualizado para atribuir o papel `tenant_admin` ao admin demo sem criar senha ou auth real
- criado repository de atribuicao de papeis com filtros obrigatorios por `tenant_id`
- atualizados repositories de usuario e papel com consultas auxiliares de assignments persistidos
- documentacao do banco atualizada com regras de RBAC persistente e escopo opcional por filial
- criado teste manual de repository Prisma dependente de `DATABASE_URL` local migrado

### Limitacoes

- rotas ainda podem usar store em memoria
- auth real ainda nao implementada
- `PrismaCoreSaasStore` completo ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- criar `PrismaCoreSaasStore`
- trocar `CoreSaasRegistry` gradualmente para Prisma
- manter isolamento multi-tenant em todas as queries
- iniciar auth local tenant-scoped depois da persistencia do core

## Atualizacao 2026-05-27 - Bloco 04B.2 Prisma Core SaaS Store

### Implementado

- criada base Prisma assíncrona para Core SaaS
- criada interface `AsyncCoreSaasStore`
- criado `PrismaCoreSaasStore` baseado nos repositories Prisma existentes
- criado `PrismaCoreSaasService` paralelo ao `CoreSaasRegistry`
- mantido `InMemoryCoreSaasStore` para compatibilidade dos testes unitarios e runtime atual
- reforçado isolamento por tenant em listagens de usuarios, auditoria e atribuicoes de papeis
- ampliado teste Prisma separado com PostgreSQL local para cobrir service persistente
- documentacao do banco atualizada com a diferenca entre store em memoria e camada Prisma async

### Limitacoes

- rotas ainda podem usar store em memoria
- auth real ainda nao implementada
- RLS ainda nao implementado
- teste Prisma ainda depende de PostgreSQL local fora do `npm test`
- alternancia por variavel de ambiente ainda nao implementada

### Proximos passos

- criar alternancia controlada por variavel de ambiente
- migrar rotas core para Prisma gradualmente
- iniciar auth local tenant-scoped depois da persistencia do core
- planejar RLS como safety net posterior

## Atualizacao 2026-05-27 - Bloco 04B.2A Transacoes Core SaaS Prisma

### Implementado

- operacoes compostas do `PrismaCoreSaasStore` endurecidas com `prisma.$transaction`
- `createUser` + role assignments + audit log agora sao atomicos: se qualquer etapa falhar, nada persiste
- `createTenant` + audit log agora sao atomicos: tenant e auditoria criados na mesma transacao
- todos os repositories atualizados para aceitar `PrismaClient | Prisma.TransactionClient` (`PrismaExecutor`)
- `PrismaCoreSaasStore` recebe `prismaClient: PrismaClient` como primeiro parametro para suporte a `$transaction`
- dentro das transacoes, repositories sao instanciados com o `tx` client — sem criar novo `PrismaClient`
- `saveAuditEvent` isolado continua funcionando fora de transacao (sem alteracao de comportamento)
- `PrismaCoreSaasService` passa `actorUserId` para as operacoes compostas e nao chama mais `recordAudit` standalone apos creates
- testes Prisma atualizados: instanciacao do store corrigida, novos testes de rollback e atomicidade adicionados
- `docs/database.md` atualizado com decisao tecnica de transacoes, operacoes atomicas e limitacoes

### Testes adicionados

- `createUser rolls back when branch belongs to another tenant` — verifica que nenhum usuario persiste se branch assignment falhar
- `createUser rolls back when role belongs to another tenant` — verifica rollback quando role nao e acessivel ao tenant
- `createTenant creates tenant and audit atomically` — verifica que audit log existe apos criacao de tenant
- `createUser creates user.created audit with actor when actor is valid` — verifica rastreabilidade de ator e role global

### Limitacoes

- rotas REST ainda podem usar store em memoria
- alternancia por variavel de ambiente (`CORE_SAAS_PERSISTENCE`) ainda nao implementada
- `actor_user_id` em `createTenant` e sempre `null` ate que auth real seja implementada
- auth real ainda nao implementada
- RLS ainda nao implementado
- teste Prisma ainda roda separado do `npm test`

### Proximos passos

- criar alternancia controlada por `CORE_SAAS_PERSISTENCE` [CONCLUIDO no Bloco 04B.2B]
- migrar rotas core gradualmente para Prisma
- planejar auth local tenant-scoped
- planejar RLS como safety net posterior

## Atualizacao 2026-05-27 - Bloco 04B.2B Alternancia de persistencia Core SaaS

### Implementado

- adicionada variavel `CORE_SAAS_PERSISTENCE` ao schema Zod de env (memory | prisma, padrao: memory)
- documentado `CORE_SAAS_PERSISTENCE=memory` no `.env.example`
- criada interface async unificada `ICoreSaasService` em `src/modules/core-saas/services/core-saas-service.interface.ts`
- criado `MemoryCoreSaasAdapter` em `src/modules/core-saas/services/memory-core-saas.adapter.ts` encapsulando `CoreSaasRegistry` com assinaturas async
- criada factory `createCoreSaasService()` em `src/modules/core-saas/core-saas-runtime.ts`, reexportada pelo barrel `src/modules/core-saas/index.ts`, controlada por `CORE_SAAS_PERSISTENCE`
- `PrismaCoreSaasService` carregado via `import()` dinamico apenas no modo `prisma` — nunca carregado no caminho memory
- rotas Core SaaS (`tenants`, `users`, `audit`, `roles`) convertidas para async usando `handleAsyncRoute` e tipadas com `ICoreSaasService`
- adicionado `handleAsyncRoute` em `routes/http.ts` sem remover `handleRoute` sincrono existente
- `src/app.ts` refatorado: `createApp(service: ICoreSaasService)` criado; `export const app` preservado em modo memory usando o mesmo singleton `coreSaasService` dos testes
- `src/server.ts` atualizado: `async function main()` inicializa o service via factory antes de criar o app; `coreSaasPersistence` registrado no log de startup
- `PrismaCoreSaasService.listRoles` e `getRoleDefinition` convertidos para `async` para implementar `ICoreSaasService`
- criado `tests/core-saas-runtime.test.ts` unitario sem dependencia de PostgreSQL
- `docs/database.md` atualizado com secao de alternancia, arquitetura e decisoes tecnicas
- frontend intocado

### Limitacoes

- Prisma ainda nao e default
- auth real ainda nao implementada
- RLS ainda nao implementado
- Redis runtime ainda nao implementado
- teste Prisma segue separado do `npm test`
- modo `prisma` deve ser validado em ambiente controlado antes de producao

### Proximos passos

- testar servidor real com `CORE_SAAS_PERSISTENCE=prisma` em ambiente com PostgreSQL migrado
- corrigir eventuais diferencas de comportamento entre os modos
- iniciar auth local tenant-scoped
- planejar RLS como safety net posterior

## Atualizacao 2026-05-28 - Bloco 04B.3 Validacao runtime Prisma

### Implementado

- criada documentacao operacional em `docs/core-saas-runtime.md`
- documentados comandos para preparar PostgreSQL local, gerar Prisma Client, aplicar migrations e executar seed
- documentados comandos para iniciar servidor real em `memory` e `prisma`
- documentados headers minimos para testar rotas protegidas
- runtime `memory` validado localmente em 2026-06-01 com `CORE_SAAS_PERSISTENCE=memory`, `DATABASE_URL` vazio e `PORT=3101`
- runtime `prisma` validado localmente em 2026-06-01 com `CORE_SAAS_PERSISTENCE=prisma`, `DATABASE_URL` local e `PORT=3102`
- endpoints validados em `memory`: `GET /api/v1/health`, `GET /api/v1/users`, `GET /api/v1/roles`
- endpoints validados em `prisma`: `GET /api/v1/health`, `GET /api/v1/users`, `GET /api/v1/roles`, `GET /api/v1/audit-events`
- Prisma continua modo controlado
- `memory` continua default
- frontend intocado

### Diferencas observadas

- `/users` em `memory` retornou lista vazia em servidor recem-iniciado, pois nao ha seed automatico em memoria
- `/users` em `prisma` retornou o admin demo persistido pelo seed
- `/audit-events` em `prisma` retornou eventos persistidos de execucoes anteriores do seed
- nenhuma diferenca observada exigiu correcao de codigo nesta etapa

### Limitacoes

- auth real ainda nao implementada
- Redis runtime ainda nao implementado
- RLS ainda nao implementado
- Prisma ainda nao e default
- RBAC real ainda usa headers internos para simular contexto autenticado

### Proximos passos

- corrigir diferencas entre memory e prisma que forem classificadas como bugs
- iniciar auth local tenant-scoped
- planejar RBAC real usando roles persistidas
- planejar RLS como safety net

## Atualizacao 2026-05-28 - Bloco 04B.4 Alinhamento memory/prisma

### Implementado

- diferencas entre `memory` e `prisma` revisadas
- contrato HTTP documentado em `docs/core-saas-runtime.md`
- criado teste DB-free `tests/core-saas-contract.test.ts` para validar envelopes HTTP em runtime memory
- `seed.initialized` avaliado em `prisma/seed.ts`
- seed ajustado para nao criar novo `seed.initialized` quando ja existir evento para o tenant demo
- `memory` mantido volatil por padrao, sem seed automatico no startup
- Prisma continua modo controlado por `CORE_SAAS_PERSISTENCE=prisma`
- `memory` continua default
- validacao manual com servidor real confirmou envelopes compativeis em `memory` e `prisma`
- contagem local de `seed.initialized` permaneceu 7 antes/depois de `npm run db:seed`, confirmando idempotencia para novas execucoes
- frontend intocado

### Diferencas confirmadas

- `memory` recem-iniciado pode retornar `data: []` em `/users`
- `prisma` retorna usuarios persistidos pelo seed demo
- bancos locais que ja tiveram seeds anteriores podem conter multiplos `seed.initialized` historicos
- apos o ajuste, novas execucoes do seed nao devem criar duplicidade de `seed.initialized` para o tenant demo
- os dados nao precisam ser iguais entre runtimes; o contrato HTTP deve ser compativel

### Limitacoes

- auth real ainda nao implementada
- headers internos ainda simulam autenticacao
- Redis runtime ainda nao implementado
- RLS ainda nao implementado
- Prisma ainda nao e default

### Proximos passos

- iniciar auth local tenant-scoped
- substituir headers internos por sessao/token
- aplicar RBAC real usando roles persistidas
- planejar RLS como safety net

## Atualizacao 2026-05-28 - Bloco 04C.1 Auth credentials foundation

### Implementado

- criada base persistente `local_auth_credentials`
- adicionada migration versionada para credenciais locais
- senha armazenada apenas como hash versionado `scrypt-v1`
- credenciais vinculadas a `tenant_id` e `user_id`
- FK composta `tenant_id + user_id` garante que a credencial pertence a usuario do mesmo tenant
- criado modulo `src/modules/auth/` com repository, service, tipos e password service
- seed admin demo atualizado para criar/atualizar credencial local
- `.env.example` documenta `DEMO_ADMIN_PASSWORD` apenas para desenvolvimento local
- criados testes unitarios de hash, verificacao, validacao minima e normalizacao de email
- criado teste Prisma separado para isolamento tenant-scoped, duplicidade e verificacao de senha
- login/JWT ainda nao implementados
- headers internos ainda temporarios

### Limitacoes

- ainda nao existe endpoint de login
- ainda nao existe JWT
- headers simulados continuam
- RBAC real ainda nao substituiu `x-role`/`x-permissions`
- Redis runtime ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- implementar login local tenant-scoped
- emitir access token
- criar middleware authenticated actor
- usar roles persistidas para RBAC

## Atualizacao 2026-05-28 - Bloco 04C.2 Login local tenant-scoped

### Implementado

- criado endpoint `POST /api/v1/auth/login`
- endpoint valida `tenantId`, `email` e `password`
- login usa credenciais locais persistidas por tenant
- senha e verificada pelo `PasswordService` existente (`scrypt-v1`)
- resposta de sucesso nao inclui `password_hash`
- resposta de sucesso nao inclui `access_token` nem `refresh_token`
- credenciais invalidas retornam erro publico generico `INVALID_CREDENTIALS`
- body invalido retorna `400 Bad Request`
- roles persistidas do usuario sao retornadas na resposta
- auditoria simples de login implementada com `auth.login.success` e `auth.login.failed`
- headers simulados continuam ativos e nao foram substituidos

### Limitacoes

- JWT ainda nao implementado
- refresh token ainda nao implementado
- sessao persistente ainda nao implementada
- headers simulados continuam
- RBAC real ainda nao substitui `x-role`/`x-permissions`
- Redis runtime ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- emitir JWT access token
- criar middleware authenticated actor
- substituir headers simulados gradualmente
- usar roles persistidas para RBAC

## Atualizacao 2026-06-01 - Bloco 04C.3 JWT access token

### Implementado

- login local tenant-scoped passa a emitir `access_token` JWT assinado
- resposta de sucesso inclui `token_type: Bearer` e `expires_in` em segundos
- criado service utilitario para assinar e verificar access tokens
- adicionadas variaveis `JWT_SECRET` e `JWT_EXPIRES_IN` ao schema de env
- `JWT_SECRET` e obrigatorio em `NODE_ENV=production` e nao usa segredo real versionado
- payload minimo contem `sub`, `tenant_id`, `email`, `roles`, `type`, `iat`, `exp`, `iss` e `aud`
- resposta e payload continuam sem `password_hash`, senha ou `refresh_token`
- headers simulados continuam ativos e nao foram substituidos
- middleware JWT obrigatorio ainda nao foi plugado nas rotas protegidas
- frontend intocado

### Limitacoes

- refresh token ainda nao implementado
- sessao/cookie ainda nao implementados
- logout ainda nao implementado
- rotacao/revogacao de token ainda nao implementadas
- Redis runtime ainda nao implementado
- RLS ainda nao implementado
- headers simulados ainda existem

### Proximos passos

- criar middleware authenticated actor
- validar `Authorization: Bearer`
- substituir headers simulados gradualmente
- implementar refresh token em bloco separado
- usar roles persistidas para RBAC real

## Atualizacao 2026-06-01 - Bloco 04C.4 Middleware authenticated actor

### Implementado

- criado middleware opcional para resolver `Authorization: Bearer`
- `request.actor` preparado para actor autenticado por JWT
- actor JWT contem `userId`, `tenantId`, `email`, `roles` e `authType: jwt`
- token valido popula `request.actor`
- token invalido, malformado ou expirado retorna `401 INVALID_TOKEN` quando o middleware e usado
- ausencia de `Authorization` nao bloqueia o fluxo opcional
- criado helper preparatorio para resolver actor JWT ou fallback de headers simulados
- headers simulados foram preservados
- JWT ainda nao e obrigatorio globalmente
- rotas Core SaaS nao foram migradas massivamente nesta rodada
- frontend intocado

### Limitacoes

- middleware ainda e preparatorio e apenas exportado pelo modulo auth
- rotas Core SaaS ainda podem usar headers simulados
- RBAC real ainda nao substituiu `x-role`/`x-permissions`
- refresh token, logout e revogacao ainda fora do escopo
- sessao/cookie ainda nao implementados
- Redis runtime ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- plugar actor middleware em rotas protegidas
- migrar autorizacao para actor JWT
- implementar RBAC real persistido
- planejar refresh token/logout em blocos separados

## Atualizacao 2026-06-01 - Bloco 04C.5 Rotas protegidas actor-aware

### Implementado

- `attachAuthenticatedActor()` montado antes das rotas protegidas Core SaaS
- rotas protegidas passam a aceitar `Authorization: Bearer` valido
- `tenantContextMiddleware` passa a priorizar `request.actor`
- fallback por headers simulados foi preservado
- quando JWT e headers simulados chegam juntos, JWT tem prioridade
- token invalido, malformado ou expirado retorna `401 INVALID_TOKEN`
- ausencia de JWT e ausencia de headers preserva erro atual de tenant/contexto ausente
- response shape de sucesso das rotas protegidas foi preservado
- logger HTTP redige `req.headers.authorization`
- frontend intocado

### Limitacoes

- headers simulados ainda existem como fallback temporario
- RBAC real persistido ainda nao substituiu `x-role`/`x-permissions`
- roles do JWT ainda passam pelo catalogo atual do backend
- refresh token, logout, sessao/cookie e revogacao continuam fora do escopo
- Redis runtime ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- substituir headers simulados gradualmente
- migrar autorizacao para RBAC real persistido
- registrar auditoria com actor real
- planejar refresh token/logout em blocos separados

## Atualizacao 2026-06-01 - Bloco 04C.6 RBAC persistido

### Implementado

- iniciada a autorizacao por roles/permissions persistidas
- criado resolver persistido isolado para `user_role_assignments`, `roles`, `role_permissions` e `permissions`
- resolver recebe `tenantId` e `userId` e retorna roles, permissions e source `persistent_rbac`
- usuario sem roles persistidas resolve roles e permissions vazias
- JWT actor segue priorizado sobre headers simulados
- `x-permissions` permanece apenas como fallback legacy
- teste actor-aware reforcado para garantir que `x-permissions` nao eleva permissao quando ha JWT
- runtime `memory` preservado sem import estatico de Prisma
- headers simulados ainda existem
- frontend intocado

### Limitacoes

- resolver persistido ainda nao esta plugado no `tenantContextMiddleware`
- integracao com rotas protegidas exige middleware async seguro em bloco seguinte
- headers simulados ainda existem como fallback temporario
- refresh token, logout, sessao/cookie e revogacao continuam fora do escopo
- Redis runtime ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- plugar resolver persistido em middleware async seguro quando houver JWT actor
- substituir headers simulados gradualmente
- usar roles/permissoes persistidas como fonte principal de autorizacao
- registrar auditoria com actor real

## Atualizacao 2026-06-01 - Bloco 04C.7 Middleware RBAC persistido para JWT

### Implementado

- criado middleware async `persistent-rbac-context.middleware.ts`
- middleware montado depois do `tenantContextMiddleware` nas rotas Core SaaS
- quando existe actor JWT e `CORE_SAAS_PERSISTENCE=prisma`, roles/permissoes efetivas passam a vir do RBAC persistido
- repositories Prisma sao carregados por `import()` dinamico apenas no modo Prisma
- runtime `memory` continua DB-free e nao exige `DATABASE_URL`
- `tenantContextMiddleware` permanece sincronico como fallback/base
- fallback legacy por headers simulados foi preservado
- `x-permissions` continua valido apenas sem JWT e nao eleva actor JWT
- usuario JWT sem permissao persistida recebe 403 em rota protegida
- response shape de sucesso foi preservado
- criado `tests/persistent-rbac-middleware.test.ts`
- frontend, schema Prisma, migrations, `package.json` e `package-lock.json` permaneceram intocados

### Limitacoes

- headers simulados ainda existem como fallback temporario
- refresh token, logout, sessao/cookie e revogacao continuam fora do escopo
- Redis runtime ainda nao implementado
- RLS ainda nao implementado
- Prisma segue controlado por `CORE_SAAS_PERSISTENCE=prisma` e nao virou default

### Proximos passos

- substituir headers simulados gradualmente
- ampliar auditoria com actor real
- planejar refresh/logout em blocos separados
- planejar Redis/RLS em blocos especificos

## Atualizacao 2026-06-02 - Bloco 04C.8 RBAC hardening e headers legados

### Implementado

- documentado plano de deprecacao dos headers legados em `docs/auth.md`
- `docs/auth.md` agora lista explicitamente `x-tenant-id`, `x-user-id`, `x-actor-user-id`, `x-role`, `x-roles` e `x-permissions`
- reforcado que `Authorization: Bearer` e a fonte preferencial para novas chamadas
- documentado que headers legados nao podem alterar tenant, usuario, roles ou permissoes quando JWT valido existe
- documentado que `x-permissions` vale apenas no fluxo legacy
- `docs/rbac.md` atualizado com estado atual JWT + `request.actor` + `tenantContext` + RBAC persistido
- `docs/rbac.md` atualizado com riscos temporarios de manter headers simulados
- documentado plano futuro para feature flag ou modo strict antes da reducao/remocao dos headers legados
- nao houve mudanca de comportamento em middleware, rotas, schema, migrations ou dependencias

### Limitacoes

- registro historico: headers simulados continuavam aceitos temporariamente naquele bloco; na branch `feature/auth-jwt-session-hardening`, producao passou a bloquear fallback legacy em rotas sensiveis
- registro historico: modo strict ainda nao havia sido implementado naquele bloco; a restricao atual por ambiente foi aplicada sem remover o codigo legacy
- refresh token, logout, sessao/cookie e revogacao continuam fora do escopo
- Redis runtime ainda nao implementado
- RLS ainda nao implementado

### Proximos passos

- planejar feature flag ou modo strict para reduzir headers simulados
- migrar chamadas internas para `Authorization: Bearer`
- registrar auditoria com actor real
- tratar refresh/logout, Redis e RLS em blocos separados

## Atualizacao 2026-06-02 - Console da Plataforma Foundation

### Implementado

- criado `docs/platform-console.md`
- criado `docs/modules.md`
- criado `docs/frontend-screens.md`
- criado `docs/api.md`
- criado `docs/architecture.md`
- `docs/rbac.md` atualizado com sidebar dinamica, escopo platform e escopo tenant
- `docs/09-mapa-telas-frontend.md` atualizado com labels `Usuarios`, `Administrador` e telas P01/P02/P03 da Console da Plataforma
- criado modulo frontend `frontend/src/modules/platform`
- criado layout separado `PlatformLayout`
- criadas telas frontend P01 Tenants, P02 Detalhe do Tenant e P03 Modulos do Tenant
- criada navegacao dinamica preparada para `scope: platform` e `scope: tenant`
- criados guards `PlatformGuard` e `PermissionGuard`
- mock de sessao atualizado com permissoes de plataforma para desenvolvimento
- criado modulo backend `src/modules/platform`
- criados endpoints iniciais `/api/v1/platform/tenants`
- endpoints backend usam service/repository em memoria, sem schema ou migration nesta fundacao
- criado teste `tests/platform-routes.test.ts`
- revisao final limitou fallback legacy de `/api/v1/platform/*` a desenvolvimento/teste/local e bloqueou headers simulados em `NODE_ENV=production`
- `frontend/links_Figma.txt` permaneceu intocado como arquivo nao rastreado existente

### Limitacoes

- persistencia real de `tenant_modules` ainda pendente
- auditoria global de plataforma ainda pendente
- endpoints de plataforma estao preparados com service em memoria para MVP inicial
- rotas frontend de Visao Geral, Planos e Modulos, Auditoria Global, Health e Configuracoes aparecem como itens desabilitados

### Proximos passos

- versionar persistencia de modulos por tenant quando o modelo for aprovado
- conectar o frontend ao backend real com `VITE_USE_MOCKS=false`
- expandir auditoria global para operacoes criticas
- definir plano de suporte auditado para acesso operacional a dados de tenant

## Atualizacao 2026-06-06 - Checklists Configuraveis por Tenant

### Implementado

- branch criada/usada: `feature/configurable-checklists-backend`
- formalizada a Fase 1 documental do modulo `checklists`
- `RF-CAD-006` atualizado para checklists configuraveis por tenant
- documentado que a plataforma define os componentes permitidos e o tenant apenas configura templates/campos
- documentados componentes iniciais: `text`, `textarea`, `number`, `currency`, `date`, `datetime`, `select`, `multi_select`, `checkbox`, `radio`, `boolean`, `photo`, `file`, `signature`, `barcode`, `qr_code`, `location`, `rating`
- documentado modelo conceitual com `checklist_templates`, `checklist_template_fields`, `checklist_runs` e `checklist_run_answers`
- documentados endpoints planejados para componentes, templates, campos, execucoes e respostas
- documentadas permissoes RBAC `checklists.template.*` e `checklists.run.*`
- documentados impactos futuros em frontend Web, mobile Flutter/offline, banco, auditoria e versionamento

### Decisoes

- nenhuma migration Prisma foi criada nesta fase
- nenhum modulo backend foi implementado nesta fase
- nenhuma tela frontend foi criada nesta fase
- a implementacao sera dividida em fases para evitar backend incompleto e preservar a arquitetura atual

### Limitacoes

- modulo `checklists` ainda esta documentado, nao executavel
- storage de evidencias, assinatura, QR Code, codigo de barras, localizacao e sincronizacao offline ainda dependem de desenho tecnico especifico
- auditoria real do modulo dependera da implementacao backend futura

### Proximos passos

- criar migration versionada quando o modelo for aprovado
- implementar modulo backend `src/modules/checklists` seguindo controller/service/repository/schemas/types/permissions
- adicionar testes tenant-scoped para templates, campos, execucoes e respostas
- planejar telas Web e fluxo mobile/offline apos contratos backend estabilizados

## Atualizacao 2026-06-06 - tenant_checklist W02A e Mobile schema-driven

### Implementado

- feature documentada como `tenant_checklist`
- adicionada tela frontend prevista `W02A · Administrador — Checklists` em `/administrator/checklists`
- criados tipos frontend `TenantChecklist`, `TenantChecklistComponent`, `ChecklistRun`, `ChecklistMarker`, `ChecklistAttachment` e `ChecklistAcknowledgement`
- catalogo de modulos da plataforma atualizado para expor `tenant_checklist` como Fase 2
- documentado que M10/M11 sao checklists de guincho/reboque e devem consumir schema da API
- documentado que M10 e coleta (`towing_collection`), com selecao de tipo de veiculo e marcacao de avarias
- documentado que M11 e entrega (`towing_delivery`), com nova vistoria e comparacao com coleta
- documentado que divergencia em M11 exige observacao obrigatoria e ciencia de responsabilidade
- documentado que M12 e evidencia tecnica (`technical_evidence`) antes/depois para reparo, construcao, manutencao ou servicos internos/externos
- criado `docs/api-screen-endpoints.md` com endpoints esperados para Web tenant e Mobile
- RBAC atualizado com `tenant_checklists:*` e `checklist_runs:*`

### Limitacoes

- endpoints `tenant_checklist` ainda nao foram implementados no backend
- tela W02A usa dados mockados locais para prever o fluxo e tipos
- storage/anexos/assinatura/localizacao ainda dependem de desenho tecnico e backend futuro

### Proximos passos

- implementar backend tenant-scoped para `/tenant/checklists` e `/mobile/checklist-runs`
- criar migration versionada para modelos, componentes, execucoes, marcadores, anexos e ciencia
- substituir mocks da W02A por service/API real quando os contratos existirem

## Atualizacao 2026-06-07 - FIGMA-CHECKLIST-HANDOFF.1

### Implementado

- documentacao sincronizada com a rodada `FIGMA-CHECKLIST-HANDOFF.1`
- W02A reafirmada como tela oficial de configuracao de `tenant_checklist`
- componentes oficiais registrados: `vehicle_selector`, `damage_map`, `photo_upload`, `observation`, `comparison`, `acknowledgement` e `before_after`
- M10 documentado como coleta/reboque com selecao de tipo de veiculo, imagem dinamica por tipo, marcacao de avarias, fotos obrigatorias conforme template e schema vindo da API
- M11 documentado como entrega/reboque com comparacao com coleta; divergencia exige foto, observacao obrigatoria e ciencia de responsabilidade
- M12 documentado fora do escopo de guincho/reboque como evidencia tecnica antes/depois para reparo, manutencao, construcao ou servico tecnico
- estados oficiais registrados: checklist rascunho, checklist publicado, checklist inativo, execucao em andamento, execucao concluida, execucao com divergencia e execucao pendente de ciencia

### Decisoes

- M10/M11/M12 continuam schema-driven e nao devem ser implementados como telas hardcoded
- `tenant_checklist` continua feature configuravel por tenant
- backend, migrations e arquitetura fora do escopo nao foram alterados nesta rodada

### Proximos passos

- implementar backend apenas em rodada propria
- conectar W02A e mobile aos schemas reais quando os endpoints estiverem prontos

## Atualizacao 2026-06-07 - tenant_checklist backend

### Implementado

- branch usada: `feature/tenant-checklists-backend`
- criada migration `20260607000000_add_tenant_checklists`
- `prisma/schema.prisma` atualizado com templates, componentes, execucoes, respostas, anexos, marcadores e ciencia
- modulo `src/modules/checklists` criado com routes, controller, service, repository, adapter Prisma, validators, DTOs, permissoes, catalogo de componentes e auditoria
- endpoints `/api/v1/tenant/checklists`, `/api/v1/tenant/checklist-components`, `/api/v1/tenant/checklists/templates` e `/api/v1/mobile/checklists/*` registrados no backend
- queries e repositories filtram por `tenantId`; `tenant_id` do body nao e aceito como fonte de contexto
- RBAC de `tenant_checklists:*` e `checklist_runs:*` adicionado ao catalogo de permissoes
- auditoria tenant-scoped considerada nas operacoes criticas do modulo
- testes de rota adicionados em `tests/checklist-routes.test.ts`

### Limitacoes

- upload real de arquivos ainda nao foi implementado; anexos usam `fileUrl` logico
- runtime padrao continua em memoria quando `CORE_SAAS_PERSISTENCE=memory`; adapter Prisma e carregado dinamicamente quando o runtime esta em modo Prisma
- RLS e Redis continuam fora desta rodada

## Atualizacao 2026-06-07 - W02A integrada a API tenant_checklist

### Implementado

- branch usada: `feature/tenant-checklists-frontend-api`
- W02A passou a usar API real de `tenant_checklist` como fonte principal
- criados adapter, service, mock explicito e barrel frontend para `frontend/src/modules/checklists`
- integrados endpoints de listar checklists, carregar componentes, criar checklist, editar checklist e publicar checklist
- acao de ativar/inativar preparada via `PATCH /api/v1/tenant/checklists/:checklistId`
- pagina passou a tratar loading, erro e estado vazio
- tipos frontend alinhados ao contrato real do backend e aos componentes oficiais do handoff Figma
- fallback mock mantido apenas quando `VITE_USE_MOCKS=true`

### Limitacoes

- upload/storage real continua fora desta rodada
- mobile Flutter nao foi alterado

## Atualizacao 2026-06-07 - W02A builder UI

### Implementado

- branch usada: `feature/tenant-checklists-builder-ui`
- W02A refinada conforme `FIGMA-CHECKLIST-BUILDER-UX.1`
- tela reorganizada como builder visual MVP com lista filtravel, busca por nome, palette, canvas, inspector e preview de schema
- componentes do builder extraidos para `frontend/src/modules/checklists/components`
- ordenacao de componentes implementada por botoes subir/descer, sem drag-and-drop obrigatorio
- `pending_changes` implementado apenas como estado visual derivado da UI, sem alterar contrato ou status backend
- publicacao continua usando o endpoint real ja integrado
- M10/M11/M12 continuam schema-driven e nao foram hardcoded

### Limitacoes

- backend, Prisma/migrations, Figma e mobile Flutter nao foram alterados
- drag-and-drop fica fora desta versao MVP
## Atualizacao 2026-06-07 - Padronizacao de navegacao RBAC

### Implementado

- branch usada: `feature/navigation-rbac-sidebar-standardization`
- criado modelo unificado de item de navegacao com `id`, `label`, `path`, `scope`, `mode`, `requiredPermissions`, `allowedRoles`, `children`, `status`, `icon`, `moduleKey` e `featureKey`
- sidebar tenant e Platform Console passaram a filtrar itens por escopo, modo, tenant ativo, modulos/features habilitados, role, permissoes e status
- removida exibicao de links desabilitados/planejados na navegacao
- sidebar recolhida usa a mesma lista filtrada da sidebar expandida
- guards de rota foram preservados e rotas operacionais Web receberam `PermissionGuard` para acesso direto por URL
- W02A permanece visivel apenas para perfil com `tenant_checklists:read` ou Platform Admin em contexto autorizado

### Decisoes

- esconder link nao substitui autorizacao de rota
- Platform Admin ve Console da Plataforma; Tenant Admin, Supervisor e Operador nao veem itens fora do seu escopo/permissao
- Operador nao ve W02A administrativa; checklists de operador pertencem a rotas operacionais quando existirem
- backend, Prisma, migrations, API contracts, Figma e mobile nao foram alterados nesta rodada

## Atualizacao 2026-06-07 - Hardening backend RBAC

### Implementado

- branch usada: `feature/backend-rbac-hardening`
- mapeadas rotas atuais de Core SaaS, Platform Console e `tenant_checklist`
- `requirePermission(permission)` preservado como helper padrao
- adicionado `requireAnyPermission([...])` para rotas que aceitam mais de uma permissao operacional
- adicionado helper semantico `requirePlatformAdmin()`
- rotas mobile de render/listagem de checklists aceitam `checklist_runs:read` ou `checklist_runs:create`
- criacao de usuario Core SaaS passou a usar sempre `tenantId` do contexto autenticado, ignorando `tenantId` recebido no body
- testes de Core SaaS ampliados para tenant isolation no create user, Supervisor/manager bloqueado em RBAC avancado e operador bloqueado em administracao
- testes de checklist ampliados para tenant ausente, permissao ausente, operador sem acesso administrativo, supervisor sem create/publish, operador executando run, cross-tenant e acknowledgement sem permissao

### Decisoes

- frontend filtra sidebar e rotas visuais, mas backend continua sendo a autorizacao final
- `tenant_id` do body nao e fonte de verdade para rotas tenant-scoped
- Platform Admin permanece no boundary `/api/v1/platform/*`; tenant comum continua bloqueado
- RLS, upload/storage, Figma, frontend e mobile ficaram fora desta rodada

## Atualizacao 2026-06-07 - PostgreSQL RLS tenant isolation

### Implementado

- branch usada: `feature/postgres-rls-tenant-isolation`
- criada migration `20260608000000_enable_tenant_rls`
- habilitado Row Level Security nas tabelas tenant-scoped principais do Core SaaS, auth local, RBAC e `tenant_checklist`
- policies usam `current_setting('app.current_tenant_id', true)` como fonte de tenant da transacao
- `roles` recebeu policy especifica para permitir roles globais (`tenant_id IS NULL`) e roles do tenant atual
- `FORCE ROW LEVEL SECURITY` aplicado para que o usuario da aplicacao/owner tambem seja validado pelas policies
- criado helper `src/database/rls.ts` com `setTenantRlsContext` e `withTenantRls`
- paths Prisma tenant-scoped ajustados para executar com contexto RLS no Core SaaS, auth local, RBAC persistido e checklists
- `prisma/seed.ts` ajustado para executar dados tenant-scoped dentro de `withTenantRls`
- criado teste especifico `tests/rls-tenant-isolation.test.ts`
- documentacao atualizada em `docs/database.md`, `docs/architecture.md` e `docs/rbac.md`

### Decisoes

- `tenants` permanece global para o boundary de plataforma
- `permissions` permanece catalogo global
- Platform Admin nao recebe bypass amplo de RLS; dados tenant-scoped devem ser acessados com tenant selecionado e contexto RLS explicito
- RLS e defesa adicional e nao substitui filtros por `tenant_id`, RBAC ou auditoria no backend

### Limitacoes

- rotas que ainda usam runtime `memory` seguem DB-free e nao exercitam RLS
- testes RLS exigem `DATABASE_URL`, PostgreSQL ativo e migrations aplicadas

## Atualizacao 2026-06-07 - checklist attachments storage local

- branch usada: `feature/checklist-attachments-storage`
- implementado upload real local para `POST /api/v1/mobile/checklist-runs/:runId/attachments` via `multipart/form-data`
- preservado contrato JSON legado com `fileUrl`
- criada camada `src/modules/checklists/checklist-attachment.storage.ts` para driver local, validacao de MIME/tamanho, nome sanitizado, checksum, storage key e download seguro
- criada rota `GET /api/v1/mobile/checklist-runs/:runId/attachments/:attachmentId/download` com permissao `checklist_runs:read`
- storage local configurado por `.env.example` e ignorado no Git em `storage/checklist-attachments/**`, mantendo apenas `.gitkeep`
- metadados persistidos em `checklist_attachments.metadata`: `storageDriver`, `storageKey` e `checksumSha256`
- RLS continua protegendo `checklist_attachments`; teste RLS foi ampliado para anexos
- fora de escopo mantido: frontend, Figma, mobile Flutter e storage S3-compatible real

## Atualizacao 2026-06-07 - checklist attachments frontend integration

- branch usada: `feature/checklist-attachments-frontend-integration`
- implementada integracao frontend para anexos de checklist sem alterar backend, Prisma ou migrations
- criados service, adapter e mock fallback em `frontend/src/modules/checklists/checklist-attachments.*`
- `frontend/src/services/api/client.ts` passou a suportar requests multipart sem setar `Content-Type` manualmente e download protegido como `Blob`
- tipos frontend de `ChecklistAttachment`, upload, download e metadata foram alinhados ao contrato real
- componentes criados: `ChecklistAttachmentUploader`, `ChecklistAttachmentList` e `ChecklistEvidencePreview`
- W02A continua administrativa; o preview de schema apenas indica suporte a evidencias para `photo_upload`, `before_after` e `damage_map`
- `VITE_USE_MOCKS=true` preservado com upload/download simulados
- M10/M11/M12 permanecem pendentes e deverao consumir os services/componentes em telas operacionais futuras

## Atualizacao 2026-06-07 - W03 tenant settings menu UI

- branch usada: `feature/tenant-settings-menu-ui`
- criada tela `W03 · Administrador — Configurações` na rota `/administrator/settings`
- criado modulo frontend `frontend/src/modules/settings`
- sidebar do tenant recebeu item `Configuracoes` filtrado por `tenant:manage`, role administrativa e modulo `tenant-admin`
- pendencia documentada: criar permissao backend dedicada `tenant_settings:read` em bloco futuro
- W03 organiza Geral, Aparência, Usuários e Acesso, Módulos e Checklists
- Notificações, Integrações e Segurança/Auditoria aparecem como planejados
- Checklists aponta para W02A em `/administrator/checklists`, sem duplicar builder
- temas exibidos apenas como opções visuais planejadas: `enterprise_blue`, `tech_dark` e `green_operations`
- fora de escopo mantido: backend, Prisma/migrations, contratos API, Figma, mobile Flutter e persistência real de tema

## Atualizacao 2026-06-07 - alinhamento numeracao W03

- decisao oficial consolidada: W03 e `Administrador — Configurações`
- rota oficial mantida: `/administrator/settings`
- W02A permanece `Administrador — Checklists`
- Dashboard/Resumo Financeiro deixou de usar W03 na documentacao e permanece sem numeracao conflitante ate consolidacao propria
- nao houve alteracao de backend, Prisma/migrations, API, Figma ou mobile
- qualquer consulta platform futura que consolide multiplos tenants deve iterar por tenant ou ganhar repository auditado proprio

## Atualizacao 2026-06-07 - hardening JWT/session auth context

- branch usada: `feature/auth-jwt-session-hardening`
- `Authorization: Bearer` permanece fonte principal para `userId`, `tenantId`, roles e permissoes efetivas
- Bearer token invalido, malformado ou expirado continua retornando `401 INVALID_TOKEN` antes de qualquer fallback legacy
- rotas sensiveis tenant-scoped via `tenantContextMiddleware` agora rejeitam actor por headers legacy em `NODE_ENV=production`
- fallback por `x-tenant-id`, `x-user-id`, `x-actor-user-id`, `x-role`, `x-roles` e `x-permissions` permanece apenas para desenvolvimento/teste/transicao
- Platform routes ja bloqueavam legacy headers em producao e ganharam cobertura com JWT de plataforma real
- `.env.example` alinhado para `JWT_SECRET="change-me-in-local-development"` e `JWT_EXPIRES_IN="1h"`, sem segredo real versionado
- documentacao atualizada em `docs/auth.md`, `docs/api.md`, `docs/rbac.md`, `docs/architecture.md` e `docs/modules.md`
- testes ajustados em `tests/platform-routes.test.ts` e `tests/checklist-routes.test.ts`
- fora de escopo mantido: frontend amplo, Figma, mobile, OAuth/social login, refresh token complexo, Prisma/migrations e contratos API destrutivos

## Atualizacao 2026-06-07 - frontend login JWT

- branch usada: `feature/auth-frontend-login-integration`
- tela `W01 Login` integrada ao endpoint real `POST /api/v1/auth/login`
- login real envia `tenantId`, e-mail e senha
- criada camada frontend de auth com adapter, service e storage controlado
- sessao JWT armazenada em `localStorage` como MVP
- API client envia `Authorization: Bearer` automaticamente em chamadas JSON, FormData e blob/download
- headers legados deixam de ser enviados pelo API client quando `VITE_USE_MOCKS=false`
- fluxo mock permanece quando `VITE_USE_MOCKS=true`
- guards e layouts protegidos respeitam estado autenticado antes de renderizar telas
- logout simples limpa sessao/token/contexto local e redireciona para `/login`
- selecao de contexto em modo real usa tenant/roles/permissoes derivados da sessao de login
- backend continua autoridade final de RBAC e RLS; permissoes derivadas no frontend servem apenas para UX/sidebar/guards visuais
- refresh token, revogacao remota, cookie/sessao avancada e logout backend ficaram fora do escopo
- backend, Prisma, migrations, Figma e mobile Flutter nao foram alterados

## Atualizacao 2026-06-07 - frontend smoke flow tests

- branch usada: `feature/frontend-smoke-flow-tests`
- estrategia escolhida: smoke tests leves com `node:test`, `tsx` e `react-dom/server`, sem instalar Vitest, Testing Library, Playwright ou Cypress nesta rodada
- script criado: `npm --prefix frontend run test:smoke`
- criado helper `frontend/src/config/env.ts` para permitir testes Node e runtime Vite lerem as mesmas variaveis `VITE_*`
- testes criados em `frontend/tests/smoke-flow.test.tsx`
- cobertura inicial: auth storage/service, login real vs mock, API client com Bearer, bloqueio de headers legados no modo real, preservacao de FormData, filtro RBAC de W02A/W03/Platform, smoke render de `/login`, W02A, W03 e Platform Console, e componentes/adapter de anexos
- documentacao atualizada em `docs/auth.md`, `docs/frontend-screens.md` e `docs/rbac.md`
- backend, Prisma/migrations, contratos API, Figma e mobile Flutter nao foram alterados
- proximo passo recomendado: E2E real em navegador com Playwright/Cypress quando ambientes e dados de teste estiverem estabilizados

## Atualizacao 2026-06-07 - E2E critical flows

- branch usada: `feature/e2e-critical-flows`
- objetivo: adicionar camada inicial de E2E real em navegador para fluxos criticos do frontend com backend Prisma em execucao
- ferramenta escolhida: Playwright na raiz do repositorio, por depender simultaneamente de frontend, backend, seed e banco local
- script criado: `npm run test:e2e`
- configuracao criada: `playwright.config.ts`, com backend local em `CORE_SAAS_PERSISTENCE=prisma`, frontend Vite em `VITE_USE_MOCKS=false`, videos desativados e trace apenas em falha
- seed usado: seed demo existente, idempotente, executado via `npm run db:seed` antes do Playwright
- testes criados: `tests/e2e/critical-flows.spec.ts`
- cobertura inicial: login real/JWT, erro de login, guard de rota protegida, sessao local, sidebar RBAC tenant admin, W02A Checklists, W03 Configuracoes e bloqueio do Console da Plataforma para usuario tenant
- pendencia documentada: acesso positivo ao Console da Plataforma depende de usuario platform estavel no seed
- fora de escopo mantido: backend funcional, Prisma/migrations, contratos API, Figma, mobile Flutter, redesign e remocao de mocks
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-07 - auth refresh/logout sessions

- branch usada: `feature/auth-session-refresh-logout`
- objetivo: adicionar refresh token, rotacao, logout/revogacao backend e refresh-on-401 no frontend, preservando login JWT existente
- migration criada: `prisma/migrations/20260609000000_add_auth_sessions/migration.sql`
- modelo criado: `AuthSession` / tabela `auth_sessions`, tenant-scoped, com RLS, `refresh_token_hash`, expiracao e `revoked_at`
- refresh token e persistido apenas como hash HMAC-SHA256; token puro existe apenas no cliente e no corpo da requisicao
- `.env.example` recebeu `JWT_REFRESH_SECRET` e `JWT_REFRESH_EXPIRES_IN`, sem segredo real
- `POST /api/v1/auth/login` passa a retornar access token, refresh token rotacionavel, expiracoes e `sessionId`, mantendo aliases snake_case/camelCase
- endpoints adicionados: `POST /api/v1/auth/refresh` e `POST /api/v1/auth/logout`
- refresh bem-sucedido valida sessao ativa, compara hash, resolve usuario/roles persistidos e rotaciona o refresh token
- logout e idempotente e marca `revoked_at` quando a sessao existe
- frontend armazena access/refresh/expires/session, tenta refresh unico em `401` de rota protegida e chama logout backend em best effort
- cobertura adicionada: `tests/auth-session.test.ts`, ampliacao de `tests/auth-jwt.test.ts`, `tests/auth-login.test.ts`, `frontend/tests/smoke-flow.test.tsx` e `tests/e2e/critical-flows.spec.ts`
- documentacao atualizada em `docs/auth.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/architecture.md`, `docs/database.md`, `docs/rbac.md` e este status
- fora de escopo mantido: cookie httpOnly, MFA, OAuth/social login, recuperacao de senha, Redis runtime, remocao definitiva dos headers legacy e revogacao imediata de access token ja emitido
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `node --test --import tsx tests/platform-routes.test.ts`, `node --test --import tsx tests/checklist-routes.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/auth-jwt.test.ts`, `node --test --import tsx tests/auth-session.test.ts` com `DATABASE_URL` local, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-08 - platform admin seed E2E

- branch usada: `feature/platform-admin-seed-e2e`
- objetivo: remover a pendencia do acesso positivo ao Console da Plataforma no E2E
- `prisma/seed.ts` passou a garantir usuario local/dev `platform.admin@erp.local` com role global `super_admin`
- estrategia documentada: o usuario Platform Admin pertence ao tenant demo apenas porque o login local atual exige `tenantId`; o escopo de plataforma vem da role global `super_admin`
- senha local/dev configuravel por `E2E_PLATFORM_PASSWORD`, com fallback `platform-admin-dev-password`; nao e segredo real
- seed continua idempotente e preserva `admin.demo@example.com`
- `.env.example` documenta `E2E_PLATFORM_EMAIL` e `E2E_PLATFORM_PASSWORD`
- E2E passou a cobrir login Platform Admin, sessao com refresh token e acesso positivo a `/platform/tenants`
- E2E manteve o bloqueio do Console da Plataforma para Tenant Admin
- documentacao atualizada em `docs/auth.md`, `docs/deployment.md`, `docs/frontend-screens.md`, `docs/rbac.md`, `docs/github-workflow.md` e este status
- fora de escopo mantido: Figma, mobile Flutter, contratos API, migrations, refatoracao de auth e features novas de produto
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npm run db:seed`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-08 - Redis job queue foundation

- branch usada: `feature/redis-job-queue-foundation`
- objetivo: criar fundacao inicial de Redis para jobs, eventos internos, retry/backoff e dead-letter sem trocar arquitetura do backend
- verificado: nao havia cliente Redis nem dependencia de fila no projeto; `docker-compose.yml` ja subia `erp-redis` e `.env.example` ja documentava `REDIS_URL`
- decisao tecnica: criado cliente Redis minimo em Node (`node:net`) para evitar dependencia externa nesta rodada
- criado `src/infra/redis/redis.client.ts`
- criados `src/infra/jobs/job.types.ts`, `job.queue.ts`, `job.registry.ts` e `job.worker.ts`
- criados `src/infra/events/domain-event.types.ts` e `domain-event.publisher.ts`
- eventos iniciais documentados: `auth.session.created`, `auth.session.revoked`, `checklist_run.created`, `checklist_run.completed`, `checklist_run.attachment_uploaded`, `checklist_run.divergence_reported`, `notification.requested` e `audit_log.created`
- jobs iniciais: `checklist-attachment-postprocess`, `notification-dispatch` e `audit-log-fanout`
- integracao real: upload de anexo de checklist publica `checklist_run.attachment_uploaded` depois de salvar arquivo, registro e auditoria
- falha de Redis no publish nao quebra o upload critico no MVP; o publisher registra warning e retorna falha controlada
- worker nao inicia automaticamente no servidor
- documentacao criada em `docs/messaging.md`
- testes criados: `tests/job-queue.test.ts` e `tests/domain-events.test.ts`
- fora de escopo mantido: Kafka, RabbitMQ, cloud queue, notificacoes reais, webhooks reais, frontend, Figma, mobile Flutter, migrations e mudancas destrutivas de contrato API
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/domain-events.test.ts`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-08 - audit log enhancements

- branch usada: `feature/audit-log-enhancements`
- objetivo: fortalecer auditoria enterprise com contrato padronizado, metadata sanitizado, RLS/RBAC e fanout seguro via Redis
- migration criada: nenhuma; `audit_logs.metadata` suporta os campos complementares do contrato
- criado `src/modules/core-saas/audit/` com tipos, `EnterpriseAuditLogService`, sanitizacao recursiva e helper de contexto HTTP
- auditoria critica continua sincronica no PostgreSQL; `audit_log.created` e publicado como evento complementar para `audit-log-fanout`
- dados sensiveis como access token, refresh token, senha, hashes, secrets e Authorization sao redigidos antes da persistencia
- fluxos cobertos: `tenant.created`, `user.created`, `permission.denied`, login, refresh, logout, sessao revogada/criada e eventos de checklists/templates/execucoes/anexos/divergencia/ciencia
- `requirePermission` registra `permission.denied` em modo Prisma de forma best-effort sem alterar a resposta 403
- checklists passaram a usar nomes canonicos `checklist_template.*`, `checklist_run.divergence_reported` e `checklist_run.acknowledgement_created`
- documentacao criada em `docs/audit.md`
- documentacao atualizada em `docs/architecture.md`, `docs/database.md`, `docs/rbac.md`, `docs/modules.md`, `docs/messaging.md`, `docs/api.md` e este status
- testes criados: `tests/audit-log.test.ts` e `tests/audit-security.test.ts`
- fora de escopo mantido: frontend amplo, Figma, mobile Flutter, SIEM externo, exportacao de logs, painel visual completo de auditoria, migrations e contratos API destrutivos
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/audit-log.test.ts`, `node --test --import tsx tests/audit-security.test.ts`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/domain-events.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts` e `git diff --check`

## Atualizacao 2026-06-08 - checklist runtime web

- branch usada: `feature/checklist-runtime-web`
- objetivo: criar runtime web operacional para executar checklists publicados sem transformar W02A em tela operacional
- W02A permanece builder/admin em `/administrator/checklists`
- rotas web criadas: `/operations/checklists` e `/operations/checklists/:checklistId/run`
- runtime web consome endpoints `/mobile/*` como runtime operacional compartilhado web/mobile, com possibilidade de alias/rename futuro sem quebra
- criados `checklist-runtime.adapter.ts`, `checklist-runtime.service.ts` e `checklist-runtime.mock.ts`
- criadas paginas `ChecklistRunsPage.tsx` e `ChecklistRuntimePage.tsx`
- criados componentes `ChecklistRuntimeRenderer`, `ChecklistRuntimeField`, `ChecklistRunStatusBadge` e `ChecklistRunSummary`
- componentes MVP renderizados por schema: `observation`, `vehicle_selector`, `acknowledgement`, `photo_upload`, `before_after`, `damage_map` e fallback informativo para `comparison`
- anexos/evidencias reutilizam `ChecklistAttachmentUploader` e `ChecklistAttachmentList`
- navegacao adiciona `Checklists Operacionais` apenas para usuarios com `checklist_runs:read` ou `checklist_runs:create`
- smoke test cobre service runtime, renderizacao inicial e separacao RBAC operador/W02A
- E2E cobre renderizacao da lista operacional sem completar fluxo inteiro
- documentacao atualizada em `docs/frontend-screens.md`, `docs/api.md`, `docs/modules.md`, `docs/audit.md`, `docs/messaging.md`, `docs/rbac.md` e este status
- fora de escopo mantido: mobile Flutter, Figma, offline, drag-and-drop, redesign amplo, backend novo, migrations e contratos API destrutivos
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-08 - checklist runtime web hardening

- branch usada: `feature/checklist-runtime-web-hardening`
- objetivo: polir o runtime web operacional de checklists sem transformar W02A em runtime e sem alterar contratos backend
- criada validacao frontend por schema para obrigatorios basicos, anexos, `before_after`, `acknowledgement`, `vehicle_selector` e `damage_map`
- runtime passou a mostrar progresso, status, resumo lateral e mensagens amigaveis
- `comparison` usa endpoint de comparacao quando disponivel e registra divergencia com observacao e evidencia
- `acknowledgement` usa texto configuravel e chama endpoint de ciencia apenas para run `pending_acknowledgement`
- `damage_map` exige tipo/descricao, envia marker ao backend e suporta remocao local da lista; delete persistente de marker segue como proxima fase
- E2E cobre tela de run e bloqueio de conclusao com obrigatorios incompletos
- documentacao atualizada em `docs/frontend-screens.md`, `docs/api.md`, `docs/modules.md`, `docs/audit.md`, `docs/messaging.md`, `docs/rbac.md` e este status
- fora de escopo mantido: mobile Flutter, Figma, offline, drag-and-drop, redesign amplo, backend novo, migrations e contratos API destrutivos
- validacoes finais executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-08 - checklist attachments S3-compatible storage

- branch usada: `feature/checklist-attachments-s3-storage`
- objetivo: adicionar provider S3-compatible para anexos/evidencias de checklist preservando o provider local
- criada interface `ChecklistStorageProvider` com implementacoes `local` e `s3`
- provider escolhido por `CHECKLIST_STORAGE_PROVIDER`, com aliases legados `CHECKLIST_ATTACHMENT_*` mantidos
- API publica de anexos usa rota protegida de download e nao expõe `storageKey`, bucket, path privado, `local://` ou `s3://`
- `.env.example` e documentacao atualizados com variaveis `CHECKLIST_STORAGE_*`
- sem migration: provider, chave e checksum permanecem em `checklist_attachments.metadata`
- testes adicionados para local, factory, S3 mockado e contrato publico de anexos
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/checklist-storage.test.ts`, `node --test --import tsx tests/checklist-attachments.test.ts`, `node --test --import tsx tests/checklist-routes.test.ts`, `node --test --import tsx tests/audit-log.test.ts`, `node --test --import tsx tests/domain-events.test.ts` e `git diff --check`

## Atualizacao 2026-06-08 - notification foundation

- branch usada: `feature/notification-foundation`
- objetivo: criar fundacao backend de notificacoes internas tenant-scoped sem e-mail, SMS, WhatsApp, push externo, chat ou UI completa
- migration criada: `20260610000000_add_notifications`
- tabela criada: `notifications`, com RLS por `tenant_id`, status `unread/read/archived`, severity `info/success/warning/critical` e deduplicacao por `idempotency_key`
- modulo criado: `src/modules/notifications`
- API criada: `GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count`, `POST /api/v1/notifications/:notificationId/read`, `POST /api/v1/notifications/read-all` e `POST /api/v1/notifications/:notificationId/archive`
- RBAC atualizado com `notifications:read` e `notifications:update`
- eventos `checklist_run.completed`, `checklist_run.divergence_reported` e `checklist_run.acknowledgement_created` passam a enfileirar `notification-dispatch`
- resolver inicial notifica usuarios ativos do tenant por regras conservadoras de roles/permissoes e nao notifica o ator do evento
- frontend completo ficou fora desta rodada
- documentacao atualizada em `docs/notifications.md`, `docs/api.md`, `docs/architecture.md`, `docs/database.md`, `docs/messaging.md`, `docs/modules.md`, `docs/rbac.md`, `docs/audit.md`, `docs/deployment.md`, `RBAC_MATRIX.md` e este status
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/notifications.test.ts`, `node --test --import tsx tests/notification-routes.test.ts`, `node --test --import tsx tests/domain-events.test.ts`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/checklist-routes.test.ts`, `node --test --import tsx tests/audit-log.test.ts` e `git diff --check`

## Atualizacao 2026-06-08 - notifications UI

- branch usada: `feature/notifications-ui`
- objetivo: criar interface web de notificacoes internas usando a notification foundation existente, sem backend amplo novo
- rota criada: `/notifications`
- criados service, adapter, mock, tipos, pagina e componentes frontend em `frontend/src/modules/notifications`
- AppShell passou a buscar contador de nao lidas ao montar/apos acoes locais, sem polling agressivo
- sidebar/topbar exibem badge de nao lidas quando o modulo/permissao permitem
- menu tenant adiciona `Notificacoes` com `notifications:read` e modulo `notifications`
- a pagina lista inbox, filtra por todas/nao lidas/lidas/arquivadas, marca uma/todas como lidas, arquiva e abre apenas `actionUrl` interna segura
- metadata completa, ids internos de destinatario, tokens, storage keys e URLs externas nao sao exibidos/navegados
- smoke e E2E atualizados para RBAC visual, adapter, mocks, renderizacao e rota real sem depender de seed com notificacoes
- documentacao atualizada em `docs/notifications.md`, `docs/api.md`, `docs/frontend-screens.md`, `docs/modules.md`, `docs/rbac.md` e este status
- fora de escopo mantido: e-mail, SMS, WhatsApp, push externo, chat, provider externo, polling agressivo, Figma, mobile Flutter e backend amplo
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-08 - cloud usage metering foundation

- branch usada: `feature/cloud-usage-metering-foundation`
- objetivo: criar a fundacao de medicao interna de uso cloud por tenant para futura cobranca com margem
- decisao arquitetural registrada: Opcao B, metering interno por tenant + margem futura
- migration criada: `20260611000000_add_cloud_usage_metering`
- tabelas criadas: `cloud_usage_events` e `cloud_usage_daily_aggregates`, ambas com `tenant_id` obrigatorio, indices por tenant/metrica/data, checks de unidade/quantidade e RLS por tenant
- modulo criado: `src/modules/cloud-usage`, com service, repository em memoria, repository Prisma, aggregator, eventos, jobs e rotas de plataforma
- API Platform criada: `GET /api/v1/platform/cloud-usage/summary`, `GET /api/v1/platform/cloud-usage/tenants/:tenantId/summary` e `GET /api/v1/platform/cloud-usage/tenants/:tenantId/daily`
- RBAC atualizado com `platform:cloud-usage:read`; roles de tenant nao recebem acesso cross-tenant por padrao
- eventos integrados: `checklist_run.created`, `checklist_run.completed`, `checklist_run.attachment_uploaded`, `checklist_run.attachment_downloaded`, `checklist_run.divergence_reported`, `checklist_run.acknowledgement_created`, `notification.created` e `job.executed`
- metricas aceitas pelo catalogo incluem storage, S3-compatible requests, checklists, notificacoes, jobs, API e usuarios ativos; middleware de API e calculo de usuarios ativos ficam planejados para rodada propria
- documentacao criada/atualizada em `docs/cloud-usage-metering.md`, `docs/api.md`, `docs/architecture.md`, `docs/database.md`, `docs/deployment.md`, `docs/messaging.md`, `docs/modules.md`, `docs/rbac.md`, `docs/storage.md`, `docs/notifications.md`, `docs/platform-console.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: AWS CUR, Cost Explorer, Billing Conductor, custo monetario real, rateio AWS, markup, fatura, pagamento e tela complexa
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/cloud-usage.test.ts`, `node --test --import tsx tests/cloud-usage-routes.test.ts`, `node --test --import tsx tests/domain-events.test.ts`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/checklist-routes.test.ts`, `node --test --import tsx tests/notification-routes.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts` e `node --test --import tsx tests/audit-log.test.ts`

## Atualizacao 2026-06-08 - AWS CUR cost import foundation

- branch usada: `feature/aws-cur-cost-import`
- objetivo: criar a foundation de importacao de custo AWS CUR bruto, preparando a futura alocacao/rateio por tenant
- migration criada: `20260612000000_add_aws_cur_cost_import`
- tabelas criadas: `cloud_cost_imports` e `cloud_cost_line_items`, globais da plataforma, sem RLS por tenant e protegidas por RBAC platform
- modulo criado: `src/modules/cloud-costs`, com parser CSV, importer, repository em memoria, repository Prisma, service, job e rotas de plataforma
- API Platform criada: `GET /api/v1/platform/cloud-costs/imports`, `GET /api/v1/platform/cloud-costs/imports/:importId`, `GET /api/v1/platform/cloud-costs/line-items`, `GET /api/v1/platform/cloud-costs/summary` e `POST /api/v1/platform/cloud-costs/imports/manual-csv`
- RBAC atualizado com `platform:cloud-costs:read` e `platform:cloud-costs:import`; roles de tenant nao recebem acesso a custo bruto por padrao
- job criado: `aws-cur.import-cost-file`, para CSV mockado ou `sourceUri` local, sem dependencia de AWS real
- fixture criada: `tests/fixtures/aws-cur-sample.csv`
- relacao documentada: `cloud_usage_*` mede uso interno por tenant, `cloud_cost_*` importa custo AWS bruto e a proxima branch `feature/cloud-cost-allocation-engine` fara o cruzamento
- documentacao criada/atualizada em `docs/aws-cur-cost-import.md`, `docs/cloud-usage-metering.md`, `docs/api.md`, `docs/architecture.md`, `docs/database.md`, `docs/deployment.md`, `docs/modules.md`, `docs/messaging.md`, `docs/rbac.md`, `docs/platform-console.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: rateio por tenant, markup, cobranca, fatura, gateway, UI completa, AWS real obrigatoria, Cost Explorer, Billing Conductor e credenciais AWS reais
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/aws-cur-cost-import.test.ts`, `node --test --import tsx tests/aws-cur-cost-routes.test.ts`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/audit-log.test.ts` e `git diff --check`

## Atualizacao 2026-06-08 - cloud cost allocation engine

- branch usada: `feature/cloud-cost-allocation-engine`
- objetivo: criar o motor de rateio de custo cloud por tenant usando `cloud_usage_*` e `cloud_cost_*`
- migration criada: `20260613000000_add_cloud_cost_allocation`
- tabelas criadas: `cloud_cost_allocation_runs` e `tenant_cloud_cost_allocations`
- decisao de isolamento: `cloud_cost_allocation_runs` e platform-scoped; `tenant_cloud_cost_allocations` possui `tenant_id`, RLS e `FORCE ROW LEVEL SECURITY`
- modulo criado: `src/modules/cloud-cost-allocation`
- regras MVP em codigo: `direct_tenant_tag`, `storage_usage_weight`, `download_usage_weight`, `api_request_weight`, `job_execution_weight`, `checklist_run_weight` e custo nao alocado quando nao houver base confiavel
- API Platform criada: `GET /api/v1/platform/cloud-cost-allocations/runs`, `GET /api/v1/platform/cloud-cost-allocations/runs/:runId`, `POST /api/v1/platform/cloud-cost-allocations/runs`, `GET /api/v1/platform/cloud-cost-allocations/runs/:runId/tenant-allocations` e `GET /api/v1/platform/cloud-cost-allocations/summary`
- RBAC atualizado com `platform:cloud-cost-allocation:read` e `platform:cloud-cost-allocation:run`; roles de tenant nao recebem acesso a custo alocado nesta branch
- job criado: `cloud-cost-allocation.run`, para processar run existente ou criar/processar run por periodo, sem dependencia de AWS real
- documentacao criada/atualizada em `docs/cloud-cost-allocation.md`, `docs/aws-cur-cost-import.md`, `docs/cloud-usage-metering.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/architecture.md`, `docs/database.md`, `docs/deployment.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/modules.md`, `docs/messaging.md`, `docs/rbac.md`, `docs/platform-console.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: markup/margem, fatura, cobranca final, gateway de pagamento, UI completa, provider externo, AWS real adicional e secrets reais
- observacao de validacao: `tests/rls-tenant-isolation.test.ts` falhou inicialmente porque a migration nova ainda nao estava aplicada no banco local; apos `npx prisma migrate deploy`, o teste passou
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/cloud-cost-allocation.test.ts`, `node --test --import tsx tests/cloud-cost-allocation-routes.test.ts`, `node --test --import tsx tests/aws-cur-cost-import.test.ts`, `node --test --import tsx tests/cloud-usage.test.ts`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/audit-log.test.ts` e `git diff --check`

## Atualizacao 2026-06-08 - cloud charge markup rules

- branch usada: `feature/cloud-charge-markup-rules`
- objetivo: criar motor de regras comerciais para calcular valor cobrável cloud com margem a partir de `tenant_cloud_cost_allocations`
- migration criada: `20260614000000_add_cloud_charge_markup_rules`
- tabelas criadas: `cloud_charge_rules`, `cloud_charge_calculation_runs` e `tenant_cloud_charges`
- decisao de isolamento: regras e runs sao platform-scoped; `tenant_cloud_charges` possui `tenant_id`, RLS e `FORCE ROW LEVEL SECURITY`
- modulo criado: `src/modules/cloud-charges`
- regras comerciais MVP: markup `percentage`, `fixed_multiplier` e `fixed_amount`; minimo mensal; custo cloud incluso; arredondamento `none`, `nearest_cent`, `nearest_10_cents`, `nearest_real` e `ceil_real`; margem absoluta e percentual
- API Platform criada: `GET/POST /api/v1/platform/cloud-charge-rules`, `GET/PATCH /api/v1/platform/cloud-charge-rules/:ruleId`, `GET/POST /api/v1/platform/cloud-charges/calculation-runs`, `GET /api/v1/platform/cloud-charges/calculation-runs/:runId`, `GET /api/v1/platform/cloud-charges/calculation-runs/:runId/tenant-charges` e `GET /api/v1/platform/cloud-charges/summary`
- RBAC atualizado com `platform:cloud-charge-rules:read`, `platform:cloud-charge-rules:write`, `platform:cloud-charges:read` e `platform:cloud-charges:calculate`; roles de tenant nao recebem acesso a preco/margem nesta branch
- job criado: `cloud-charges.calculate`, para processar run existente ou criar/processar run por allocation run e periodo, sem dependencia de AWS real
- documentacao criada/atualizada em `docs/cloud-charge-markup-rules.md`, `docs/cloud-cost-allocation.md`, `docs/aws-cur-cost-import.md`, `docs/cloud-usage-metering.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/architecture.md`, `docs/database.md`, `docs/deployment.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/modules.md`, `docs/messaging.md`, `docs/rbac.md`, `docs/platform-console.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: fatura, pagamento, checkout, gateway, emissao fiscal, UI completa, AWS real adicional, credenciais e secrets reais
- observacao de validacao: `tests/rls-tenant-isolation.test.ts` falhou inicialmente porque a migration nova ainda nao estava aplicada no banco local; apos `npx prisma migrate deploy`, o teste passou
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/cloud-charge-markup-rules.test.ts`, `node --test --import tsx tests/cloud-charge-routes.test.ts`, `node --test --import tsx tests/cloud-cost-allocation.test.ts`, `node --test --import tsx tests/job-queue.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/audit-log.test.ts` e `git diff --check`

## Atualizacao 2026-06-08 - platform cloud billing UI

- branch usada: `feature/platform-cloud-billing-ui`
- objetivo: criar a UI web de Cloud Billing no Console da Plataforma consumindo as APIs existentes de uso, custos AWS, rateio, cobranca e regras
- rota criada: `/platform/cloud-billing`
- abas implementadas: Visao geral, Uso, Custos AWS, Rateio, Cobranca, Regras e Runs
- criados types, adapter, service, mock e pagina em `frontend/src/modules/platform/cloud-billing`
- menu Platform atualizado com item `Cloud Billing`; rota protegida por permissoes `platform:cloud-*`
- mocks representam tenant com margem saudavel, tenant com custo alto, tenant sem regra/custo nao rateado e runs completed/failed
- acoes de UI: atualizar dados, importar CUR manual, rodar rateio, calcular cobranca, criar regra e editar regra
- adapter normaliza DTOs reais do backend para os modelos de tela e preserva `VITE_USE_MOCKS=true` como fallback local
- documentacao criada/atualizada em `docs/platform-cloud-billing-ui.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/platform-console.md`, `docs/modules.md`, `docs/api-screen-endpoints.md`, `docs/api.md`, `docs/rbac.md` e este status
- fora de escopo mantido: backend novo, migrations, scheduler, fatura, pagamento, checkout, emissao fiscal, mobile Flutter e exposicao tenant de custo/preco/margem
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/cloud-cost-allocation.test.ts`, `node --test --import tsx tests/cloud-charge-markup-rules.test.ts`, `node --test --import tsx tests/aws-cur-cost-import.test.ts`, `node --test --import tsx tests/cloud-usage.test.ts` e `git diff --check`

## Atualizacao 2026-06-09 - backend navigation menu registry

- branch usada: `feature/backend-navigation-menu-registry`
- objetivo: criar fonte oficial backend de menu/navegacao para o frontend consumir sem duplicar hardcode sensivel
- modulo criado: `src/modules/navigation`
- endpoint criado: `GET /api/v1/navigation/menu`
- filtros opcionais implementados: `scope=platform`, `scope=tenant`, `scope=operations`, `scope=logistics` e `scope=finance`
- registry inicial cobre grupos `platform`, `tenant`, `operations`, `logistics` e `finance`, com rotas frontend, icones, status, permissoes, modulos requeridos e endpoints relacionados
- RBAC atualizado com permissoes planejadas para navegacao, incluindo `platform:dashboard:read`, `platform:tenants:read`, `platform:audit:read`, `dashboard:read`, `tenant_settings:read`, `users:read`, `work_orders:*`, `field_location:*`, `field_operator:*`, `field_dispatch:*`, `logistics:*`, `finance:read`, `billing:read`, `invoices:read` e `payments:read`
- seed Prisma atualizado com descricoes das permissoes planejadas para manter `npm run db:seed` e E2E consistentes com o catalogo
- regras aplicadas: tenant comum nao recebe menu Platform; item sem permissao ou modulo habilitado e removido; metadata sensivel e sanitizada; grupos vazios nao devem ser renderizados
- documentacao criada/atualizada em `docs/backend-navigation-menu.md`, `docs/frontend-menu-navigation.md`, `docs/iconography-and-tags.md`, `docs/field-operator-location-map.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/modules.md`, `docs/rbac.md`, `docs/platform-console.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: telas frontend novas, Google Maps real, localizacao de operador, Work Orders backend, logistica backend, billing/payment/fiscal tenant-scoped, CRUD persistido de menu e remocao dos menus frontend atuais
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/navigation-menu.test.ts`, `node --test --import tsx tests/navigation-menu-routes.test.ts`, `node --test --import tsx tests/core-saas.test.ts` e `git diff --check`

## Atualizacao 2026-06-09 - frontend navigation menu consumer

- branch usada: `feature/frontend-navigation-menu-consumer`
- objetivo: fazer o frontend consumir o menu oficial do backend via `GET /api/v1/navigation/menu`
- modulo criado: `frontend/src/modules/navigation`
- service criado: `getNavigationMenu(scope?)`, com suporte a `scope=platform|tenant|operations|logistics|finance`
- adapter criado para ordenar por `order`, remover itens invalidos, preservar children/status/permissoes/endpoints relacionados e mapear icones `lucide-react`
- hook criado: `useNavigationMenu`, com estados `loading`, `error`, `items`, `refetch` e `isFallback`
- fallback local mantido via `navigation.mock.ts`, usando `platformNavigation` e `tenantNavigation` apenas para mock/transicao e falha segura da API
- fallback local tambem cobre resposta backend vazia enquanto a persistencia de modulos do tenant nao estiver completa em seeds/ambientes locais
- `PlatformLayout` passou a consumir `scope=platform`
- `AppShell` e `Sidebar` passaram a consumir o menu tenant/operations/logistics/finance e renderizar grupos
- icone desconhecido usa fallback `Circle`; nao ha emojis como icones
- testes smoke atualizados para adapter/service; E2E atualizado para aguardar resposta real de `/api/v1/navigation/menu`
- documentacao atualizada em `docs/backend-navigation-menu.md`, `docs/frontend-menu-navigation.md`, `docs/frontend-screens.md`, `docs/api-screen-endpoints.md`, `docs/iconography-and-tags.md`, `docs/platform-console.md`, `docs/modules.md` e este status
- fora de escopo mantido: novas telas de negocio, Google Maps, localizacao de operador, backend novo, endpoints novos e remocao completa do fallback local
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/navigation-menu.test.ts`, `node --test --import tsx tests/navigation-menu-routes.test.ts` e `git diff --check`

## Atualizacao 2026-06-09 - field operator location foundation

- branch usada: `feature/field-operator-location-foundation`
- objetivo: implementar a fundacao backend de localizacao de operadores em campo para futuro app mobile e Mapa Operacional web
- migration criada: `20260615000000_add_field_operator_locations`
- model Prisma adicionado: `FieldOperatorLocation`
- tabela criada: `field_operator_locations`, tenant-scoped, com `operator_user_id`, coordenadas, precisao, heading, velocidade, bateria, timestamps, source e metadata sanitizada
- RLS aplicada com `FORCE ROW LEVEL SECURITY` e policy baseada em `app.current_tenant_id`
- modulo criado: `src/modules/field-location`
- endpoints criados: `POST /api/v1/mobile/field-locations`, `GET /api/v1/field-locations/latest` e `GET /api/v1/field-locations/history`
- RBAC aplicado: `field_location:send`, `field_location:read` e `field_location:history`
- roles atualizadas: manager/auditor recebem leitura e historico, viewer recebe leitura, operator/field_technician recebem envio proprio
- auditoria best-effort adicionada para `field_location.recorded` e `field_location.history_viewed`
- navegacao atualizada: `/operations/map` passa a `backend-ready` com endpoints relacionados, sem tela web nova
- catalogo de modulos Platform atualizado com `field_operations`
- testes criados/atualizados: `tests/field-location-routes.test.ts` e `tests/rls-tenant-isolation.test.ts`
- documentacao atualizada em `docs/field-operator-location-map.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/modules.md`, `docs/rbac.md`, `docs/database.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/02-mapa-modulos.md`, `docs/platform-console.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: Google Maps, tela `/operations/map`, app Flutter, roteirizacao avancada, Work Orders completas e despacho completo

## Atualizacao 2026-06-09 - operations map UI

- branch usada: `feature/operations-map-ui`
- objetivo: implementar a UI inicial do Mapa Operacional em `/operations/map` consumindo a fundacao backend de localizacao de operadores em campo
- rota criada no frontend: `/operations/map`, protegida por `field_location:read`
- modulo frontend criado em `frontend/src/modules/operations/map` com types, adapter, service, mock, hook, pagina e componentes
- endpoints consumidos: `GET /api/v1/field-locations/latest` e `GET /api/v1/field-locations/history`
- fallback seguro: `VITE_USE_MOCKS=true`, falha da API ou resposta vazia usam dados mockados sem expor coordenadas em logs
- tela inclui cabecalho, KPIs, filtros, mapa placeholder com marcadores proporcionais por latitude/longitude, lista de operadores, painel de detalhe e estados loading/erro/vazio/fallback
- `.env.example` recebeu placeholder `VITE_GOOGLE_MAPS_API_KEY=""`, sem uso de chave real
- menu/fallback local atualizado para `field_operations` e `/operations/map`
- smoke test atualizado para adapter/service/render da tela; E2E atualizado para validar a rota inicial
- documentacao atualizada em `docs/field-operator-location-map.md`, `docs/frontend-menu-navigation.md`, `docs/frontend-screens.md`, `docs/api-screen-endpoints.md`, `docs/modules.md`, `docs/rbac.md`, `docs/backend-navigation-menu.md`, `docs/platform-console.md`, `docs/09-mapa-telas-frontend.md` e este status
- fora de escopo mantido: Google Maps real, app Flutter, WebSocket, Work Orders completas, despacho completo, roteirizacao avancada, novos endpoints e backend novo
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/field-location-routes.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/navigation-menu.test.ts`, `node --test --import tsx tests/navigation-menu-routes.test.ts` e `git diff --check`

## Atualizacao 2026-06-09 - work orders foundation

- branch usada: `feature/work-orders-foundation`
- objetivo: implementar fundacao backend tenant-scoped de Ordens de Servico
- migration criada: `20260616000000_add_work_orders`
- tabelas criadas: `work_orders`, `work_order_events` e `work_order_assignments`
- RLS aplicado com `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY` e policy por `app.current_tenant_id`
- modulo criado: `src/modules/work-orders`
- endpoints criados: `GET /api/v1/work-orders`, `POST /api/v1/work-orders`, `GET /api/v1/work-orders/:workOrderId`, `PATCH /api/v1/work-orders/:workOrderId`, `PATCH /api/v1/work-orders/:workOrderId/status`, `POST /api/v1/work-orders/:workOrderId/assign` e `GET /api/v1/work-orders/:workOrderId/timeline`
- RBAC atualizado com `work_orders:read`, `work_orders:create`, `work_orders:update`, `work_orders:assign`, `work_orders:status`, `work_orders:cancel` e `work_orders:delete`
- timeline/eventos implementados: created, updated, assigned, status_changed, cancelled e completed
- auditoria best-effort adicionada para criacao, atualizacao, atribuicao, status, cancelamento e conclusao
- navigation registry atualizado: `operations.workOrders` passa a `backend-ready`
- testes criados/atualizados: `tests/work-orders.test.ts`, `tests/work-orders-routes.test.ts`, `tests/core-saas.test.ts` e `tests/rls-tenant-isolation.test.ts`
- documentacao atualizada em `docs/work-orders.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/modules.md`, `docs/rbac.md`, `docs/frontend-menu-navigation.md`, `docs/field-operator-location-map.md`, `docs/backend-navigation-menu.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: UI completa de Work Orders, despacho avancado, roteirizacao, comissao, pagamento de prestador, app Flutter, Google Maps real, fotos/assinaturas especificas de OS, estoque/pecas e integracao externa
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/work-orders.test.ts`, `node --test --import tsx tests/work-orders-routes.test.ts`, `node --test --import tsx tests/field-location-routes.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/navigation-menu.test.ts`, `node --test --import tsx tests/navigation-menu-routes.test.ts`, `node --test --import tsx tests/core-saas.test.ts` e `git diff --check`

## Atualizacao 2026-06-09 - work orders UI

- branch usada: `feature/work-orders-ui`
- objetivo: implementar UI web de Ordens de Servico consumindo a API real de `work_orders`
- rotas implementadas: `/work-orders`, `/work-orders/new` e `/work-orders/:workOrderId`
- modulo frontend criado em `frontend/src/modules/work-orders` com types, adapter, service, hooks, mocks, paginas e componentes
- endpoints consumidos: `GET /api/v1/work-orders`, `POST /api/v1/work-orders`, `GET /api/v1/work-orders/:workOrderId`, `PATCH /api/v1/work-orders/:workOrderId/status`, `POST /api/v1/work-orders/:workOrderId/assign` e `GET /api/v1/work-orders/:workOrderId/timeline`
- lista implementada com KPIs, busca, filtros por status/prioridade/operador/periodo, tabela responsiva e estados loading/empty/error/fallback
- criacao implementada com validacao frontend de titulo, prioridade, latitude, longitude e agendamento
- detalhe implementado com dados de cliente/endereco/coordenadas/datas, timeline, alteracao de status, atribuicao manual por UUID e link para `/operations/map`
- RBAC frontend alinhado para `work_orders:read`, `work_orders:create`, `work_orders:update`, `work_orders:assign`, `work_orders:status` e `work_orders:cancel`
- fallback/mock seguro implementado para `VITE_USE_MOCKS=true`, API vazia, falha de API ou erro local de autorizacao
- navigation registry atualizado para `operations.workOrders` como `implemented`
- fora de escopo mantido: despacho avancado, roteirizacao, comissao de guincheiro/prestador, pagamento, Flutter/mobile, Google Maps real, upload de evidencias especificas de OS, estoque/pecas e novos endpoints backend
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate status`, `npm run test:e2e`, `node --test --import tsx tests/work-orders.test.ts`, `node --test --import tsx tests/work-orders-routes.test.ts`, `node --test --import tsx tests/field-location-routes.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `node --test --import tsx tests/navigation-menu.test.ts`, `node --test --import tsx tests/navigation-menu-routes.test.ts`, `node --test --import tsx tests/core-saas.test.ts` e `git diff --check`

## Atualizacao 2026-06-10 - operations map + work orders integration

- branch usada: `feature/operations-map-work-orders-integration`
- objetivo: integrar a UI de Mapa Operacional com Ordens de Servico sem backend novo, migrations ou endpoints adicionais
- diagnostico inicial: PRs #52, #53 e #54 confirmadas como merged; `origin/HEAD` apontando para `origin/main`; worktree limpo antes da alteracao; branch criada a partir de `main` atualizado
- `operations.map` atualizado no registry para status `implemented` e endpoints relacionados de `work_orders`
- mapa passa a enriquecer operadores com OS ativa/atribuida quando o contexto possui `work_orders:read`; sem essa permissao, a tela continua funcionando apenas com `field_location:read`
- UI atualizada: marcador, lista e detalhe mostram codigo/status/prioridade da OS vinculada e link para `/work-orders/:workOrderId`
- services/adapters preservam fallback/mock seguro, nao registram coordenadas em logs e nao fazem `fetch` direto em componentes
- testes atualizados: smoke cobre correlacao adapter/service e E2E valida link de OS no mapa quando RBAC permite
- documentacao atualizada em `docs/field-operator-location-map.md`, `docs/work-orders.md`, `docs/frontend-screens.md`, `docs/api-screen-endpoints.md`, `docs/backend-navigation-menu.md`, `docs/frontend-menu-navigation.md`, `docs/09-mapa-telas-frontend.md`, `docs/modules.md`, `docs/api.md`, `docs/02-mapa-modulos.md` e este status
- fora de escopo mantido: Google Maps real, WebSocket/tempo real, despacho avancado, roteirizacao, Flutter/mobile, comissoes, estoque, backend novo e migrations

## Atualizacao 2026-06-10 - field dispatch routing foundation

- branch usada: `feature/field-dispatch-routing-foundation`
- objetivo: implementar a fundacao backend tenant-scoped de despacho operacional conectando Work Orders, operadores de campo e futuro Mapa Operacional
- diagnostico inicial: PRs #53, #54 e #55 confirmadas como merged; `origin/HEAD` apontando para `origin/main`; worktree limpo antes da alteracao; branch criada a partir de `main` atualizado
- migration criada: `20260617000000_add_field_dispatches`
- tabelas criadas: `field_dispatches` e `field_dispatch_events`
- RLS aplicado com `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY` e policy por `app.current_tenant_id`
- modulo criado: `src/modules/field-dispatch`
- endpoints criados: `GET /api/v1/operations/dispatches`, `POST /api/v1/operations/dispatches`, `GET /api/v1/operations/dispatches/:dispatchId`, `PATCH /api/v1/operations/dispatches/:dispatchId/status` e `PATCH /api/v1/operations/dispatches/:dispatchId/reassign`
- RBAC atualizado com `field_dispatch:read`, `field_dispatch:create`, `field_dispatch:update`, `field_dispatch:cancel` e `field_dispatch:reassign`
- regras implementadas: OS e operador precisam pertencer ao tenant do actor; cancelamento exige motivo; reatribuicao valida novo operador no mesmo tenant
- eventos/timeline implementados: `field_dispatch_created`, `field_dispatch_status_changed`, `field_dispatch_reassigned` e `field_dispatch_cancelled`
- auditoria best-effort adicionada para `field_dispatch.created`, `field_dispatch.status_changed`, `field_dispatch.reassigned` e `field_dispatch.cancelled`
- navigation registry atualizado: `operations.dispatches` passa a `backend-ready` com endpoints relacionados
- testes criados/atualizados: `tests/field-dispatch.test.ts`, `tests/field-dispatch-routes.test.ts` e `tests/rls-tenant-isolation.test.ts`
- documentacao atualizada em `docs/modules.md`, `docs/rbac.md`, `docs/api.md`, `docs/api-screen-endpoints.md`, `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/backend-navigation-menu.md`, `docs/frontend-menu-navigation.md`, `docs/field-operator-location-map.md`, `docs/work-orders.md`, `docs/database.md`, `docs/02-mapa-modulos.md`, `docs/05-requisitos-funcionais.md`, `RBAC_MATRIX.md` e este status
- fora de escopo mantido: UI completa de despacho, Google Maps real, roteirizacao/otimizacao, WebSocket/tempo real, Flutter/mobile, comissoes, pagamentos e despacho completo
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npx prisma validate`, `npx prisma generate`, `docker compose config`, `docker compose up -d`, `docker compose ps`, `npx prisma migrate deploy`, `npx prisma migrate status`, `node --test --import tsx tests/field-dispatch.test.ts`, `node --test --import tsx tests/field-dispatch-routes.test.ts`, `node --test --import tsx tests/navigation-menu.test.ts`, `node --test --import tsx tests/navigation-menu-routes.test.ts`, `node --test --import tsx tests/rls-tenant-isolation.test.ts`, `npm run test:e2e` e `git diff --check`

## Atualizacao 2026-06-10 - field dispatch UI

- branch usada: `feature/field-dispatch-ui`
- objetivo: implementar a primeira UI web de Despachos Operacionais consumindo a fundacao backend de `field_dispatch`
- rota implementada: `/operations/dispatches`
- modulo frontend criado em `frontend/src/modules/operations/dispatches` com types, adapter, service, hook, mocks, pagina e componentes
- endpoints consumidos: `GET /api/v1/operations/dispatches`, `POST /api/v1/operations/dispatches`, `GET /api/v1/operations/dispatches/:dispatchId`, `PATCH /api/v1/operations/dispatches/:dispatchId/status`, `PATCH /api/v1/operations/dispatches/:dispatchId/reassign` e `GET /api/v1/work-orders` quando `work_orders:read` estiver disponivel para enriquecer codigo/titulo/prioridade da OS
- UI entregue: listagem, filtros por status/prioridade/operador/busca por OS, KPIs, detalhe, criacao simples, alteracao de status, cancelamento quando permitido, reatribuicao, badges, loading, vazio, erro e fallback/mock seguro
- RBAC frontend aplicado: `field_dispatch:read`, `field_dispatch:create`, `field_dispatch:update`, `field_dispatch:cancel` e `field_dispatch:reassign`
- navigation registry atualizado: `operations.dispatches` passa a `implemented`
- testes atualizados/criados: `frontend/tests/smoke-flow.test.tsx`, `frontend/tests/dispatches.adapter.test.ts` e `tests/e2e/critical-flows.spec.ts`
- documentacao atualizada em `docs/frontend-screens.md`, `docs/09-mapa-telas-frontend.md`, `docs/api-screen-endpoints.md`, `docs/modules.md`, `docs/rbac.md`, `docs/api.md`, `docs/backend-navigation-menu.md`, `docs/frontend-menu-navigation.md`, `docs/field-operator-location-map.md`, `docs/work-orders.md`, `docs/02-mapa-modulos.md`, `docs/platform-console.md` e este status
- fora de escopo mantido: backend novo, migrations, Google Maps real, app Flutter/mobile, roteirizacao avancada, WebSocket/tempo real, despacho completo, comissoes e pagamentos

## Atualizacao 2026-06-10 - operations map dispatch integration

- branch usada: `feature/operations-map-dispatch-integration`
- objetivo: integrar o Mapa Operacional com Despachos Operacionais sem backend novo, migrations ou endpoints adicionais
- `/operations/map` continua protegido por `field_location:read` e funcionando sem `field_dispatch:read`

## Atualizacao 2026-06-10 - operations map dispatch actions

- branch usada: `feature/operations-map-dispatch-actions`
- objetivo: habilitar acoes diretas de despacho no detalhe do operador em `/operations/map`, reutilizando a fundacao `field_dispatch` existente
- escopo mantido em frontend, documentacao e testes; sem backend novo, migrations, endpoints novos, Google Maps, WebSocket, Flutter, roteirizacao ou despacho completo
- acoes entregues: alterar status com `field_dispatch:update`, cancelar com `field_dispatch:cancel` e motivo obrigatorio, reatribuir com `field_dispatch:reassign`
- endpoints consumidos pela tela: `GET /api/v1/operations/dispatches`, `PATCH /api/v1/operations/dispatches/:dispatchId/status` e `PATCH /api/v1/operations/dispatches/:dispatchId/reassign`
- registro de navegacao `operations.map` atualizado para documentar endpoints de despacho consumidos condicionalmente

## Atualizacao 2026-06-10 - field dispatch action audit hardening

- branch usada: `feature/field-dispatch-action-audit-hardening`
- objetivo: endurecer UX, RBAC visual e testes das acoes diretas de despacho em `/operations/map`
- escopo mantido em frontend, documentacao e testes; sem backend, migrations, endpoints novos, Google Maps, WebSocket, Flutter, roteirizacao, pagamentos ou fiscal
- hardening entregue: feedback local de sucesso/erro, loading restrito ao formulario ativo, protecao contra clique duplo, mensagem para perfil sem acao mutavel, bloqueio visual de despacho terminal e testes para permissoes parciais/erro de API
- quando `field_dispatch:read` esta presente, o mapa consome `GET /api/v1/operations/dispatches` e mostra despacho vinculado no marcador/lista/painel de detalhe
- quando `field_dispatch:create` tambem esta presente e existe OS atual, o painel abre `/operations/dispatches?workOrderId=...&operatorUserId=...` para criacao contextual
- `/operations/dispatches` passa a aceitar contexto por query string (`workOrderId`, `operatorUserId` e `dispatchId`) para filtro, acompanhamento e pre-preenchimento de criacao
- fallback/mock atualizado para cobrir operador com OS e despacho vinculado
- testes atualizados: `frontend/tests/dispatches.adapter.test.ts` e `tests/e2e/critical-flows.spec.ts`
- documentacao atualizada em `docs/field-operator-location-map.md`, `docs/frontend-screens.md`, `docs/api-screen-endpoints.md`, `docs/modules.md`, `docs/work-orders.md`, `docs/rbac.md` e este status
- fora de escopo mantido: backend novo, migrations, Google Maps real, WebSocket/tempo real, Flutter/mobile, roteirizacao avancada, despacho completo, comissoes, pagamentos e fiscal

## Atualizacao 2026-06-10 - frontend route splitting field ops

- branch usada: `feature/frontend-route-splitting-field-ops`
- objetivo: reduzir/eliminar o warning Vite de chunk JS acima de 500 kB aplicando lazy loading nas rotas frontend pesadas
- escopo mantido em frontend (`App.tsx`) e documentacao; sem backend, migrations, endpoints, permissoes ou redesign
- implementado `React.lazy` + `Suspense` em `App.tsx` para rotas pesadas: `/operations/map`, `/operations/dispatches`, `/work-orders`, `/work-orders/new`, `/work-orders/:workOrderId`, `/platform/cloud-billing`, `/platform/tenants`, `/platform/tenants/:tenantId`, `/platform/tenants/:tenantId/modules`
- rotas eager preservadas (critical path): `/login`, `/select-context`, `/dashboard`, checklist ops, `/administrator/*`, `/notifications`, `/logistics`
- fallback visual simples `PageLoader` adicionado inline em `App.tsx`
- guards `PermissionGuard` e `PlatformGuard` preservados em todas as rotas
- impacto no build: chunk principal de 512 kB -> 389 kB (-122 kB, -24%); warning Vite eliminado; 22 chunks async gerados
- fora de escopo mantido: backend novo, migrations, Google Maps real, WebSocket/tempo real, Flutter/mobile, roteirizacao avancada, comissoes, pagamentos e fiscal

## Atualizacao 2026-06-10 - validacao E2E field ops apos route splitting

- branch usada: `feature/field-ops-e2e-validation-after-route-splitting`
- objetivo: executar e registrar a validacao E2E completa dos fluxos de campo apos o merge da PR #61 (route splitting)
- escopo: testes, infra e documentacao; sem codigo de feature, backend, migrations, endpoints, permissoes, redesign ou mobile
- infra: Docker Desktop reiniciado (daemon WSL havia parado), containers `erp-postgres` e `erp-redis` subidos com `docker compose up -d`, ambos healthy
- Prisma: validate passou, generate passou, migrate deploy (14 migrations, nenhuma pendente), migrate status (database schema up to date), seed executado com sucesso
- todos os 11 testes E2E passaram em 35.6s com 1 worker chromium real:
  - login real, credenciais invalidas e rota protegida exige auth
  - tenant admin ve sidebar correta e nao ve Platform Console
  - inbox de notificacoes
  - Mapa Operacional carrega apos lazy/Suspense e renderiza fallback sem Google Maps
  - Despachos Operacionais carrega apos lazy/Suspense com lista, KPIs e acoes RBAC
  - Ordens de Servico carrega apos lazy/Suspense com lista, criacao e detalhe
  - Platform Admin acessa Platform Console
  - W02A Checklists renderiza builder
  - runtime web de checklists bloqueia obrigatorios incompletos
  - W03 Configuracoes
  - logout real revoga sessao
- lazy loading comprovado por E2E real: /operations/map, /operations/dispatches e /work-orders carregam sem travar o PageLoader
- fora de escopo mantido: feature nova, backend, migrations, endpoints novos, Google Maps real, WebSocket, Flutter/mobile, roteirizacao, comissoes, pagamentos e fiscal

## Atualizacao 2026-06-10 - Google Maps provider no Mapa Operacional

- branch usada: `feature/operations-map-google-maps-provider`
- objetivo: integrar Google Maps real no `/operations/map` com fallback seguro para placeholder quando chave nao esta configurada
- escopo mantido em frontend e documentacao; sem backend, migrations, endpoints novos, WebSocket, roteirizacao, Flutter/mobile ou pagamentos
- criado hook `useGoogleMapsLoader` como singleton de modulo: carrega script Google Maps API uma vez por ciclo de pagina, notifica subscribers
- criado `GoogleMapsCanvas`: renderiza marcadores reais com cores por status/selecao, panTo no selecionado, clique seleciona operador
- `OperationsMapCanvas` agora funciona como seletor de provider: le `VITE_GOOGLE_MAPS_API_KEY`, se presente usa `GoogleMapsCanvas`, se ausente ou com erro usa mapa placeholder
- tipos minimos declarados em `frontend/src/types/google-maps.d.ts`; sem nova dependencia runtime
- `VITE_GOOGLE_MAPS_API_KEY` ja documentada no `.env.example`; nenhuma chave real commitada
- smoke tests: corrigida assercao de texto do placeholder (26/26)
- E2E: corrigidas assercoes do mapa para novo texto do placeholder; 11/11 passaram em 31.8s com Chromium real e PostgreSQL real
- build: OperationsMapPage chunk 29.62 kB -> 32.45 kB; chunk principal mantido em 125 kB; sem warning Vite
- painel lateral, OS vinculada, despacho vinculado e acoes preservados com e sem Google Maps
- fora de escopo mantido: backend novo, migrations, WebSocket/tempo real, roteirizacao avancada, Flutter/mobile, comissoes, pagamentos e fiscal

## Atualizacao 2026-06-10 - manual vendor chunks

- branch usada: `feature/frontend-manual-vendor-chunks`
- objetivo: separar vendors estáveis via `build.rollupOptions.output.manualChunks` para melhorar cache de longo prazo
- escopo mantido em `vite.config.ts` e documentacao; sem backend, migrations, endpoints, permissoes, redesign ou mobile
- implementado `manualChunks` em `vite.config.ts`: `vendor-react` (react + react-dom + react-router-dom + scheduler) e `vendor-icons` (lucide-react)
- build antes: chunk principal 389 kB (gzip 115 kB), sem warning Vite
- build depois: chunk principal 125 kB (gzip 34 kB), `vendor-react` 232 kB (gzip 74 kB), `vendor-icons` 38 kB (gzip 8 kB); sem warning Vite
- reducao do chunk de app: -264 kB (-67%); vendors em cache entre deploys
- route splitting da PR #61 (React.lazy + Suspense) preservado integralmente
- 11/11 testes E2E passaram em 23.3s com Docker/PostgreSQL ativos
- fora de escopo mantido: backend, migrations, endpoints novos, Google Maps real, WebSocket, Flutter/mobile, roteirizacao, comissoes, pagamentos e fiscal

## Atualizacao 2026-06-10 - live refresh polling no Mapa Operacional

- branch usada: `feature/operations-map-live-refresh-polling`
- objetivo: polling frontend seguro de 30 s para atualizar localizacoes, OS e despachos sem reload manual
- escopo frontend apenas; sem backend, migrations, endpoints novos, WebSocket, roteirizacao ou mobile
- `useOperationsMap.ts`: adicionados `autoRefresh` (state), `setAutoRefresh`, `isRefreshing`, `refreshingRef`, `POLL_INTERVAL_MS = 30_000`; polling ativo por padrao; cleanup no unmount; guard contra chamadas concorrentes em background
- `OperationsMapPage.tsx`: botao "Pausar auto" / "Auto atualizar" (Pause/Play icons), chip discreto "Atualizando...", botao "Atualizar" desabilitado durante loading e isRefreshing
- selecao do operador preservada quando o operador ainda existe nos dados atualizados
- fallback placeholder e Google Maps real preservados
- 26/26 smoke passaram; 11/11 E2E passaram com Chromium real e PostgreSQL real
- build: sem warnings Vite; OperationsMapPage chunk ligeiramente maior por novos icones (Pause, Play); vendor-react e vendor-icons intactos
- fora de escopo mantido: backend, migrations, WebSocket, roteirizacao avancada, Flutter/mobile, comissoes, pagamentos e fiscal

## Atualizacao 2026-06-10 - fundacao de eventos em tempo real para operacoes de campo

- branch usada: `feature/field-ops-realtime-events-foundation`
- objetivo: publicar eventos de dominio tenant-scoped para mudancas de localizacao, despacho e OS, preparando substituicao futura do polling por WebSocket/SSE
- escopo: backend apenas; nenhum frontend alterado; nenhuma migration; nenhum endpoint novo
- `src/infra/events/domain-event.types.ts`: adicionados 6 eventos ao catalogo `DOMAIN_EVENT_NAMES`: `field_location.updated`, `field_dispatch.created`, `field_dispatch.status_changed`, `field_dispatch.cancelled`, `field_dispatch.reassigned`, `work_order.status_changed`
- `FieldDispatchService`: publica `field_dispatch.created` apos create, `field_dispatch.status_changed` ou `field_dispatch.cancelled` apos changeStatus, `field_dispatch.reassigned` apos reassign
- `FieldLocationService`: publica `field_location.updated` apos recordMobileLocation; payload nao inclui lat/lon
- `WorkOrderService`: publica `work_order.status_changed` apos changeStatus
- infraestrutura existente `publishDomainEvent` reutilizada; eventos sem job mapping retornam imediatamente sem Redis
- `tests/field-ops-events.test.ts`: 9 testes cobrem payload, tenant_id, ausencia de coordenadas, unicidade de ids, isolamento cross-tenant
- 15/15 npm test; 9/9 field-ops-events; 2/2 field-dispatch; 2/2 field-dispatch-routes; 2/2 work-orders; 2/2 work-orders-routes; 1/1 rls-tenant-isolation
- npm run check, lint e build: todos limpos
- polling frontend de 30s preservado intocado
- fora de escopo: WebSocket/SSE publico, job workers para estes eventos, endpoint de streaming, frontend, mobile, roteirizacao, comissoes e fiscal

## Atualizacao 2026-06-10 - field ops event fanout job

- branch usada: `feature/field-ops-event-fanout-job`
- objetivo: mapear os 6 eventos de field ops ao job `field-ops-event-fanout` para fanout assincrono tenant-scoped, preservando fail-open e sem criar endpoint SSE/WebSocket
- `src/infra/jobs/job.types.ts`: adicionado `field-ops-event-fanout` ao catalogo `JOB_NAMES`
- `src/infra/events/domain-event.publisher.ts`: mapeados 6 eventos no `eventJobMap`: `field_location.updated`, `field_dispatch.created`, `field_dispatch.status_changed`, `field_dispatch.cancelled`, `field_dispatch.reassigned`, `work_order.status_changed`
- `src/modules/field-dispatch/field-ops-event-fanout.jobs.ts`: criado handler placeholder; preserva envelope do evento na fila para consumo futuro por SSE/WebSocket
- `src/infra/jobs/job.registry.ts`: registrado `field-ops-event-fanout` com `createFieldOpsEventFanoutJobHandler()`
- `tests/field-ops-events.test.ts`: atualizado com mock queue capturador; 12 testes cobrem os 6 eventos, tenantId, actorId/correlationId, ausencia de coordenadas, to_status cancelled, previous_operator_user_id, fail-open, isolamento cross-tenant e unicidade
- 15/15 npm test; 12/12 field-ops-events; 2/2 field-dispatch; 2/2 field-dispatch-routes; 2/2 work-orders; 2/2 work-orders-routes; 1/1 rls-tenant-isolation
- npm run check, lint e build: todos limpos
- frontend polling de 30s preservado intocado; nenhum endpoint SSE/WebSocket criado; nenhum segredo adicionado
- fora de escopo: SSE/WebSocket, frontend realtime, Flutter/mobile, Google Maps, migrations, comissoes, pagamentos e refatoracao da infra de eventos

## Atualizacao 2026-06-10 - operations map work order context filter

- branch usada: `feature/operations-map-work-order-context-filter`
- objetivo: fazer `/operations/map?workOrderId=<id>` abrir o Mapa Operacional em contexto de uma Ordem de Servico especifica
- escopo frontend/documentacao operacional; sem backend novo, migrations, endpoints, realtime, fanout, Google Maps provider, Flutter/mobile ou permissoes novas
- `OperationsMapPage` passa a ler `workOrderId` da query string e aplicar filtro local antes dos filtros visuais de status/equipe/busca/localizacao antiga
- mapa, lista lateral e painel de detalhe recebem o mesmo conjunto filtrado por `currentWorkOrder.id` ou `currentDispatch.workOrderId`
- tela mostra contexto removivel da OS e estado vazio claro com acao para limpar o contexto quando nao ha operador/despacho vinculado
- polling existente, fallback placeholder e Google Maps real permanecem preservados porque o filtro atua sobre os dados ja carregados pelo hook
- smoke tests atualizados para cobrir filtro por OS atual, filtro por despacho vinculado, contexto removivel e estado vazio
- validacoes executadas: `git status --short`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `npm run check`, `npm test`, `git diff --check`, `docker compose ps` e `npm run test:e2e` (11/11 com PostgreSQL/Redis healthy)
- nenhum segredo, chave real, backend, migration ou permissao nova foi adicionado

## Atualizacao 2026-06-11 - tenant-scoped realtime SSE para field operations

- branch usada: `feature/field-ops-tenant-realtime-sse`
- objetivo: adicionar primeira camada SSE tenant-scoped para eventos de operacoes de campo, mantendo polling de 30s como fallback
- criado broker em memoria `fieldOpsRealtimeBroker` para subscribers por tenant, com deduplicacao por `event.id` e sanitizacao de chaves de coordenadas (`lat`, `lng`, `latitude`, `longitude`)
- criado endpoint SSE `GET /api/v1/operations/field-events/stream` protegido por `field_location:read`, tenant context e RBAC persistido quando aplicavel
- `publishDomainEvent` publica eventos field ops no broker em best-effort alem de manter o job `field-ops-event-fanout`; handler do fanout tambem publica no broker e a deduplicacao evita duplicidade pelo mesmo envelope
- frontend do Mapa Operacional passa a abrir stream SSE via `fetch` com `Authorization: Bearer`, parsear `field_ops_event` e chamar `refresh(true)`; falha no stream nao altera a tela nem remove polling
- testes backend cobrem RBAC sem `field_location:read`, isolamento entre tenants, sanitizacao de coordenadas e fanout handler
- smoke frontend cobre uso de Bearer, parsing SSE e tolerancia a queda do stream
- validacoes executadas: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `node --test --import tsx tests/field-ops-realtime.test.ts` e `git diff --check`
- `npm run test:e2e` nao foi executado porque `docker compose ps` falhou ao conectar no Docker Desktop (`dockerDesktopLinuxEngine` ausente)
- fora de escopo mantido: WebSocket, remocao do polling, Flutter/mobile, novos endpoints de dominio, Google Maps provider, billing, pagamentos e fiscal

## Atualizacao 2026-06-11 - health e degradacao graciosa do realtime field ops

- branch usada: `feature/field-ops-realtime-health`
- base observada: `origin/main` em `70a798c` com PR #69 mergeada; a branch B-070 de validacao existia remota, mas nao aparecia mergeada em `main` no inicio desta fase
- objetivo: dar visibilidade operacional ao estado do SSE/fallback no Mapa Operacional e expor diagnostico minimo tenant-scoped no backend, sem remover polling
- `GET /api/v1/operations/field-events/health`: novo diagnostico protegido por tenant context, RBAC persistido e `field_location:read`; retorna somente status SSE, `tenantScoped`, subscribers do tenant atual, keep-alive e timestamp
- `useOperationsMap.ts`: estado observavel de realtime com `connected`, `degraded`, `fallback` e `unavailable`; queda do SSE agenda reconexao e preserva polling de 30s
- `operations-map.service.ts`: encerramento limpo ou erro do stream chama `onError`, permitindo degradacao/reconexao sem quebrar o mapa
- `OperationsMapPage.tsx`: chips/alerts exibem `Realtime conectado`, `Realtime reconectando`, `Fallback polling ativo` e `Realtime indisponivel`
- testes backend cobrem RBAC do health, isolamento por tenant e ausencia de payload sensivel/coordenadas no diagnostico
- smoke frontend cobre abertura do stream, estado conectado via `onOpen`, tolerancia a falha e render do fallback polling
- infraestrutura usada para E2E: `erp-postgres` e `erp-redis` via Docker Compose, ambos healthy
- validacoes executadas: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `node --test --import tsx tests/field-ops-realtime.test.ts`, `docker compose ps`, `npm run test:e2e` (11/11) e `git diff --check`
- nenhum segredo, chave real, coordenada em log, migration, WebSocket, Flutter/mobile, Google Maps provider ou endpoint novo de dominio foi adicionado
## Atualizacao 2026-06-11 - validacao E2E apos field ops SSE

- branch usada: `test/field-ops-sse-e2e-validation`
- objetivo: validar o sistema completo apos merge da PR #69 (`feat: add tenant scoped field ops SSE`) com Docker/PostgreSQL/Redis ativos
- `main` atualizado para `70a798c`, merge commit da PR #69; codigo SSE confirmado por `createFieldOpsRealtimeRouter`, `fieldOpsRealtimeBroker`, `/operations/field-events/stream` e `subscribeOperationsMapEvents`
- infraestrutura local validada: `docker compose config` OK, `docker compose up -d` OK, `erp-postgres` e `erp-redis` running/healthy
- Prisma validado: `npx prisma validate` OK, `npx prisma generate` OK, `npx prisma migrate deploy` sem migrations pendentes, `npx prisma migrate status` com schema up to date, `npm run db:seed` OK
- validacoes executadas com sucesso: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `node --test --import tsx tests/field-ops-realtime.test.ts`, `npm run test:e2e` e `git diff --check`
- resultado E2E: 11/11 testes passaram em Chromium com PostgreSQL/Redis reais; inclui login, mapa operacional com fallback sem Google Maps real, despachos, ordens de servico, checklists, configuracoes e logout
- nenhum fix de codigo foi necessario; alteracao desta fase e apenas documentacao operacional da validacao
- fora de escopo preservado: remover polling, WebSocket, Flutter/mobile, novos endpoints de dominio, Google Maps provider, billing, pagamentos, fiscal e refactors nao relacionados

## Atualizacao 2026-06-11 - realtime-first polling fallback tuning

- branch usada: `feature/field-ops-realtime-polling-fallback`
- pre-condicao confirmada: `main` atualizado com `git pull --ff-only origin main` e PR #71 presente em `c086c5e`
- B-071 confirmada no codigo por `GET /api/v1/operations/field-events/health`, estados visuais `Realtime conectado`/`Realtime reconectando`/`Fallback polling ativo`/`Realtime indisponivel` e testes `field-ops-realtime` com health
- objetivo: reduzir polling redundante quando SSE esta conectado/saudavel, mantendo polling como fallback seguro
- `useOperationsMap.ts`: polling automatico de 30s passa a ser condicionado por `shouldUseOperationsMapPollingFallback(autoRefresh, realtime.status)`; status `connected` nao agenda intervalo, enquanto `degraded`, `fallback` e `unavailable` mantem fallback
- refresh manual permanece independente do estado realtime
- `frontend/tests/smoke-flow.test.tsx`: adicionado teste da regra de polling reduzido/fallback sem esperar 30s
- validacoes executadas: `npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm --prefix frontend run check`, `npm --prefix frontend run build`, `npm --prefix frontend run test:smoke`, `node --test --import tsx tests/field-ops-realtime.test.ts`, `docker compose ps`, `npm run test:e2e` (11/11) e `git diff --check`
- `agent-orchestration/**` preservado por merge aditivo; `experiments/` permaneceu nao rastreado e fora do commit
- fora de escopo preservado: remocao completa do polling, WebSocket, Flutter/mobile, novos endpoints de localizacao/despacho, Google Maps provider, billing, pagamentos, fiscal e refactors nao relacionados

## Atualizacao 2026-06-11 - B-073 Commission Engine Planning and Data Model

### Planejado/Documentado

- criado desenho inicial do Motor de Comissoes como capacidade transversal tenant-scoped
- definido que comissoes sao prioridade comercial do ERP Techsolutions
- definido que o fluxo de comissoes deve ser assincrono por padrao
- documentado modelo conceitual de dados para politicas, eventos de origem, bases, calculos, splits, demonstrativos, liquidacao futura, ajustes e auditoria
- documentado catalogo de tipos de comissao
- documentados status de politica, base, calculo, demonstrativo e liquidacao
- documentado RBAC conceitual
- documentados eventos de origem candidatos a partir de Work Orders, Field Dispatch, Field Ops Events, Checklists e Billing futuro
- documentado plano B-074 em diante

### Fora De Escopo

- migrations
- codigo backend funcional
- calculo real de comissao
- UI
- pagamento real
- fiscal/tributario
- Flutter/mobile
- refactors nao relacionados

### Observacoes

- `experiments/` permanece fora do commit
- arquivos historicos de `agent-orchestration/**` foram preservados
- o desenho prioriza integracao assincrona e nao bloqueante
- validacoes executadas: `git status --short`, `npm run check`, `git diff --check` e `git status --short`

## Atualizacao 2026-06-11 - B-074 Commission Engine Foundation Backend

### Implementado

- branch usada: `feature/commission-engine-foundation`
- pre-condicao confirmada: `main` atualizado por fast-forward e PR #73 presente com `docs/commissions.md` e secao `commissions` em `docs/modules.md`
- criado schema/migration tenant-scoped para `commission_policies`, `commission_policy_rules`, `commission_basis_events`, `commission_calculations` e `commission_statements`
- RLS habilitado e forcado nas tabelas novas, com isolamento por `app.current_tenant_id`
- adicionadas permissoes RBAC `commissions:read`, `commissions:read_own`, `commissions:manage_policy`, `commissions:calculate`, `commissions:approve`, `commissions:adjust`, `commissions:settle` e `commissions:audit`
- criado modulo backend `src/modules/commissions/**` com repositorio em memoria, repositorio Prisma lazy/RLS, servico, controller, DTOs, validadores e rotas
- rotas iniciais `/api/v1/commissions/policies`, `/api/v1/commissions/basis-events`, `/api/v1/commissions/calculations` e `/api/v1/commissions/statements`
- eventos-base usam idempotencia por `tenant_id` + `idempotency_key`
- payloads de eventos-base sao sanitizados para remover tokens, segredos e coordenadas antes de retornar na API
- testes focados cobrem criacao/listagem de politica, criacao/listagem de evento-base, idempotencia, RBAC 403 e isolamento por tenant

### Fora De Escopo Preservado

- calculo avancado de comissoes
- UI web/Figma/Flutter
- pagamento, fiscal, contabil e gateway
- integracao assincrona real com workers/eventos de dominio
- refactors nao relacionados
- `experiments/` permanece nao rastreado e fora do commit

### Validacoes

- `npx prisma validate`: OK
- `npx prisma generate`: OK
- `npx prisma migrate deploy`: OK, migration B-074 aplicada
- `npm run check`: OK
- `node --test --import tsx tests/commissions-routes.test.ts`: OK, 3/3
- `npm test`: OK, 15/15
- `npm run lint`: OK
- `npm run build`: OK
- `npm --prefix frontend run check`: OK
- `npm --prefix frontend run build`: OK
- `npm --prefix frontend run test:smoke`: OK, 28/28
- `docker compose ps`: `erp-postgres` e `erp-redis` healthy
- `npm run test:e2e`: rerun OK, 11/11; primeira tentativa teve `net::ERR_NETWORK_CHANGED` transitorio em Platform Cloud Billing
- `git diff --check`: OK

## Atualizacao 2026-06-11 - GD-001 Gestao de Despesas + Flutter Foundation

### Planejado

- iniciado bloco GD-001 para tratar Gestao de Despesas como modulo oficial do ERP, com chave tecnica `expense_management`
- definido que Gestor de Despezas (GD) e alias historico e Prestação de Contas e o documento/relatorio gerado
- definido que Flutter sera app tudo-em-um, com modulos habilitados por tenant, plano, papel e permissoes
- documentados cenarios operacionais offline/online, aprovacao manager, validacao finance, duplicidade, multiplos tenants, conflito, policy version, falta de permissao e diagnostico
- consolidados RF/RNF, arquitetura mobile, contratos HTTP, sync e eventos assincronos

### Preservacao

- `agent-orchestration/**` atualizado somente por entrada aditiva
- `experiments/` permanece nao rastreado, fora do commit e sem alteracao planejada
- calculo de comissoes, pagamento real, fiscal/tributario, contabilidade, backend completo, Figma final e publicacao mobile permanecem fora do escopo desta fase

### Implementado

- criado app Flutter em `mobile/flutter_app` com Android e iOS preparados
- adicionadas dependencias base: Riverpod, GoRouter, Dio, secure storage, Drift/SQLite, path provider, uuid, crypto e equatable
- implementados App Shell, home modular, rota de Gestao de Despesas, nova Prestação de Contas e diagnostico
- implementados `PermissionResolver`, `ModuleResolver`, modelos de despesas, calculadora de totais, avaliador de politicas, `SyncActionFactory`, fila de sync em memoria e `SyncEngine` mockavel
- testes Flutter cobrem permissoes, modulo habilitado/oculto, calculo, adiantamento, violacao de politica, tenant isolation, idempotencia e estados de sync

### Validacoes

- `npm run check`: OK
- `npm run lint`: OK
- `npm test`: OK, 15/15
- `npm run build`: OK
- `npm --prefix frontend run check`: OK
- `npm --prefix frontend run build`: OK
- `npm --prefix frontend run test:smoke`: OK, 28/28
- `flutter pub get`: OK
- `flutter analyze`: OK
- `flutter test`: OK, 14/14

## Atualizacao 2026-06-11 - GD-002 Review Flutter Scaffold + Backend Foundation

### Planejado

- revisar scaffold Flutter da PR #75 antes de marcar a PR como ready
- manter Android/iOS versionados na fundacao, sem remover scaffold sem autorizacao
- adicionar backend real inicial para `expense_management`
- preservar `agent-orchestration/**`, docs historicos, memoria local e `experiments/`

### Backend Foundation

- entidades planejadas: `expense_reports`, `expense_items`, `expense_receipts`, `expense_policies`, `expense_approval_steps`, `expense_events` e `mobile_action_receipts`
- sync mobile inicial limitado a `expense_report.create`, `expense_item.create` e `expense_report.submit`
- fora de escopo mantido: OCR real, upload real, PDF oficial, pagamento real, fiscal/contabil, conciliacao/cartao, UI web, approval avancado e integracao direta com comissoes

### Implementado

- migration `20260619000000_add_expense_management_foundation` adiciona tabelas tenant-scoped com indices, constraints e RLS
- `prisma/schema.prisma` modela policies, reports, items, receipts, advances, approval steps, events e mobile action receipts
- RBAC atualizado com permissoes `expense_report:*`, `expense_policy:*`, `expense_receipt:attach`, `expense_sync:write` e `expense_audit:read`
- `src/modules/expense-management/**` adiciona tipos, validadores, DTOs, repositorio em memoria, repositorio Prisma/RLS, service, controller, rotas e exports
- rotas registradas em `/api/v1`: policies, categories, reports, items, submit e mobile sync
- Flutter alinhado com constantes de endpoints/status/acoes em `mobile/flutter_app/lib/core/network/api_contracts.dart`

### Validacoes

- `npx prisma validate`: OK
- `npx prisma generate`: OK
- `npx prisma migrate deploy`: OK
- `npx prisma migrate status`: OK, schema up to date
- `npm run check`: OK
- `npm run lint`: OK
- `npm test`: OK, 15/15
- `npm run build`: OK
- `node --test --import tsx tests/expense-management-routes.test.ts`: OK, 6/6
- `npm --prefix frontend run check`: OK
- `npm --prefix frontend run build`: OK
- `npm --prefix frontend run test:smoke`: OK, 28/28
- `flutter analyze`: OK
- `flutter test`: OK, 17/17
- `npm run test:e2e`: OK, 11/11

## Atualizacao 2026-06-11 - B-076 Flutter Mobile UX Architecture + HTML Proposals

### Planejado/Documentado

- branch usada: `docs/flutter-mobile-ux-html-proposals`
- pre-condicao executada: `main` atualizado por fast-forward ate PR #75, com `mobile/flutter_app`, `docs/expense-management.md`, `docs/mobile-flutter-app.md`, `docs/mobile-sync-contracts.md` e `src/modules/expense-management` confirmados
- criado `docs/mobile-flutter-ux-architecture.md` com mapa da estrutura Flutter real, rotas atuais, dependencias, recomendacao de navegacao, tokens, widgets, offline/sync, claims/permissoes e gaps
- documentadas 21 telas mobile propostas, incluindo Splash, Login, Tenant selection, Home, Dashboard, OS, Field execution, Checklist, Evidence, Map, Inventory, Material request, Approvals, Finance, Expense Management, Notifications, Sync/offline, Profile, Audit e estados de erro/vazio/bloqueio/conflito
- criado prototipo HTML/CSS estatico em `docs/prototypes/flutter-mobile/` com 12 telas navegaveis e dados ficticios
- referencia Figma existente registrada a partir de `frontend/links_Figma.md`; nenhum arquivo Figma foi aberto, criado ou editado
- criado comando operacional `agent-orchestration/codex/comandos/B-076-flutter-mobile-ux-html-proposals.md`

### Fora de Escopo Preservado

- nenhuma tela Flutter final implementada
- nenhum backend, migration, contrato API, Field Ops realtime/map real, comissao, pagamento, fiscal, contabil, OCR, PDF, upload real ou refactor nao relacionado
- `agent-orchestration/**` atualizado somente de forma aditiva
- `experiments/` permaneceu nao rastreado e fora do commit

### Validacoes

- `git status --short`: apenas arquivos esperados da fase e `experiments/` nao rastreado
- `flutter pub get`: OK
- `flutter analyze`: OK
- `flutter test`: OK, 17/17
- `npm run check`: OK
- validacao visual Playwright do HTML: OK, 12 telas e 12 links, sem overflow horizontal em 390x844
- `git diff --check`: OK

## Atualizacao 2026-06-11 - Flutter Mobile Operacional Local-First

### Implementado

- Flutter tratado como app operacional em `mobile/flutter_app`, nao como prototipo
- criado tema mobile ERP em `shared/theme/erp_mobile_theme.dart`, alinhado a leitura operacional do Design System
- criado app shell com `NavigationBar`, login local de desenvolvimento, perfil, sync, diagnostico e rotas autenticadas
- substituido uso solto de `devBootstrapSession` por `MobileBootstrapRepository` e `bootstrapSessionProvider`, mantendo mock compativel com futuro `GET /api/v1/mobile/bootstrap`
- bootstrap mockado agora inclui tenant ativo, tenants disponiveis, usuario/role/scope, modulos, permissoes, politica mobile, categorias de despesas e versao de politica Prestação de Contas
- corrigida a permissao de field ops no bootstrap mockado, incluindo `field_location:send` quando o modulo aparece
- criados componentes compartilhados Flutter:
  - `TenantContextBar`
  - `SyncStatusBanner`
  - `OperationalStatusChip`
  - `PermissionBlockedState`
  - `EmptyState`
  - `ErrorState`
  - `OfflineState`
  - `PolicyViolationBanner`
  - `ExpenseReportCard`
  - `ApprovalDecisionCard`
- criado repositorio local-first de despesas em `features/expenses/data/expense_repository.dart`
- implementado fluxo minimo funcional de Prestação de Contas:
  - lista de Prestações de Contas
  - nova Prestação de Contas
  - detalhe da Prestação de Contas
  - novo item de despesa
  - totais
  - adiantamento
  - A Receber / A Devolver / Sem diferenca
  - status da Prestação de Contas
  - avaliacao local de politica
  - banner de violacao de politica
  - resumo/submissao
  - submit local com acao de sync
  - placeholder estruturado para recibo/OCR/upload
- mutacoes locais de Prestação de Contas geram acoes com `client_action_id` via `SyncActionFactory`
- `/sync` e `/diagnostics` mostram fila local e logs sanitizados
- criados placeholders reais e navegaveis para `/work-orders`, `/field-map`, `/inventory` e `/approvals`, com permission gates e mensagem de modulo em preparacao
- adicionados testes de permission resolver, field ops permission, telas Prestação de Contas e bloqueio de submit por violacao de politica

### Mockado Por Falta De Backend/Integração Fora Do Escopo

- login usa sessao local de desenvolvimento sem token real
- bootstrap usa repository mockado compativel com o contrato futuro
- despesas usam repositorio local em memoria; contratos HTTP permanecem respeitados em constantes e payloads de sync
- sync usa fila em memoria e API mockada
- recibo/OCR/upload existem como estrutura visual e de payload, sem camera, OCR ou upload real
- OS, mapa/localizacao, estoque e aprovacoes permanecem placeholders operacionais

### Fora De Escopo Preservado

- nenhum backend, migration, API, frontend React, Figma, pagamento, fiscal, contabil, comissoes, mapa real, GPS real ou estoque completo foi alterado
- `experiments/` permaneceu fora de escopo
- nao houve commit, push ou PR

### Validacoes

- `flutter pub get`: OK
- `dart format .`: OK
- `flutter analyze`: OK
- `flutter test`: OK, 24/24
- `git diff --check`: OK

## Atualizacao 2026-06-11 - Flutter Prestação de Contas Persistencia Local-First

### Implementado

- evoluida a fundacaa Prestação de Contas de memoria para uma camada local-first persistente preparada para futura troca por Drift/SQLite
- criada store de Prestação de Contas/itens em `features/expenses/data/expense_local_store.dart`
  - `ExpenseLocalStore`
  - `InMemoryExpenseLocalStore`
  - `JsonFileExpenseLocalStore`
  - codecs de `ExpenseReport`, `ExpenseItem`, `Receipt` e `ExpenseAdvance`
- criada store persistente da fila em `core/sync/sync_action_store.dart`
  - `SyncActionStore`
  - `InMemorySyncActionStore`
  - `JsonFileSyncActionStore`
  - codec de `SyncAction`
- `PersistentSyncQueueRepository` persiste acoes por `client_action_id`, tenant e status
- `SyncAction` passou a registrar `lastErrorCode`, `lastSafeError` e `processedAt`
- `SyncEngine` grava sucesso, falha segura e conflito explicito sem expor payload sensivel
- `LocalExpenseRepository` agora carrega/salva Prestações de Contas por tenant, filtra por `tenant_id`, preserva outros tenants no mesmo store e recomputa sequencias locais apos reload
- criacao de Prestação de Contas, item e submit aguardam persistencia local antes de concluir
- telas Home, lista, detalhe e submit carregam a store local antes de renderizar dados
- `/sync` mostra pendentes, processadas, erros, conflitos, ultimo sync e detalhes seguros por acao
- `/diagnostics` mostra tenant ativo, resumo da fila e erros seguros, sem token, recibo bruto ou path privado
- criada boundary HTTP futura em `features/expenses/data/expense_remote_api.dart`, sem conectar chamadas reais ao backend nesta rodada

### Modelo Local Usado

- Prestações de Contas/itens: JSON local via `JsonFileExpenseLocalStore.appDocuments()`
- fila de sync: JSON local via `JsonFileSyncActionStore.appDocuments()`
- testes usam stores em memoria ou arquivos temporarios
- tokens continuam fora do SQLite/JSON comum; login segue mockado e sem token real
- separacao logica:
  - cache de leitura: `ExpenseLocalStore`
  - mutacoes pendentes/processadas/conflitos: `SyncActionStore`
  - conflitos: `SyncStatus.conflict` com erro seguro
  - dados sensiveis: nao armazenados/renderizados em diagnostico

### Testes Adicionados

- persistencia de Prestação de Contas, item, submit e fila apos recriacao do repository
- replay idempotente por `client_action_id`
- isolamento entre tenants
- diagnostico sem payload sensivel
- tela de detalhe carreganda Prestação de Contas vindo de store local

### Validacoes

- `flutter pub get`: OK
- `dart format .`: OK
- `flutter analyze`: OK
- `flutter test`: OK, 29/29
- `git diff --check`: OK

### Fora De Escopo Preservado

- nenhum backend, migration, frontend React, Figma, pagamento, fiscal, contabil, comissoes, mapa real, GPS real ou commit/push/PR
- Drift/SQLite real com schema/tabelas e migrations mobile permanece proximo bloco; a boundary local foi preparada para essa troca

## Atualizacao 2026-06-11 - B-077 Flutter Prestação de Contas: timestamps e testes obrigatorios

### Implementado

- `ExpenseReport` passou a carregar `createdAt: DateTime?` e `updatedAt: DateTime?`, completando o requisito de timestamps em toda entidade persistida
- codec `ExpenseReportCodec` serializa/deserializa `created_at` e `updated_at` no JSON local (retrocompativel: campos nulos em registros antigos sao deserializados como null)
- `LocalExpenseRepository` define `createdAt` ao criar Prestação de Contas e `updatedAt` ao adicionar item ou submeter
- cobertura de testes ampliada de 29 para 32 testes:
  - totais calculados corretamente apos recriacao do repository (persistencia end-to-end)
  - tela `/sync` renderizando acoes da fila com tipo, `client_action_id` e mensagem de erro segura
  - tela `/expenses` com FAB desabilitado quando `expense_report:create` esta ausente (permission gate)

### Status dos Testes Flutter

- `flutter pub get`: OK
- `dart format .`: OK
- `flutter analyze`: OK, 0 issues
- `flutter test`: OK, 32/32
- `git diff --check`: OK

### Criterio de Pronto Atingido

- Prestação de Contas nao depende apenas de memoria
- criar relatorio, item e submit sobrevivem a recriacao do repository
- sync queue mostra acoes pendentes
- testes passam (32/32)
- analise passa (0 issues)
- nenhuma area fora do escopo foi alterada
- nenhum commit, push ou PR foi feito

## Atualizacao 2026-06-11 - B-078 Flutter Prestação de Contas: base local-first de recibos

### Implementado

- modelo `Receipt` expandido: `fileName`, `mimeType`, `sizeBytes`, `localReference?`, `sha256Hash?`, `captureSource` (ReceiptCaptureSource), `uploadStatus` (+ `conflict`), `ocrStatus` (ReceiptOcrStatus), `ocrExtractedFields?`, `userReviewedFields?`, `createdAt`, `updatedAt?`, `reportLocalId?`, `itemLocalId?`
- codec com backward compat (JSON antigo `sha256` → `sha256Hash`, `pendingUpload` → `pending`)
- `ExpenseSyncActionTypes.receiptAttach = 'expense_receipt.attach'`
- operacoes no `LocalExpenseRepository`: `attachReceiptPlaceholder`, `receiptsForItem`, `receiptsForReport`, `markReceiptUploadPending`, `markReceiptUploadFailed`, `markReceiptUploaded`, `markReceiptOcrReviewed`
- payload de sync com somente metadata segura (sem path privado, token, base64)
- rota `/expenses/:reportId/items/:itemId/receipts` + tela `ExpenseItemReceiptsScreen`
- item cards na tela de detalhe com `onTap` para tela de recibos
- 8 testes obrigatorios passando; total: 40/40

### Lacunas Restantes para Flutter 100% (pos B-078)

- ~~trocar JSON local por Drift/SQLite com schema/tabelas~~ → concluido em B-079
- integrar HTTP real com backend (ExpenseRemoteApi)
- reconciliar cache remoto incremental e conflitos ricos
- implementar camera real, upload, OCR e PDF (localReference com path seguro real)
- finalizar OS, checklists, mapa, estoque e aprovacoes no mobile

## Atualizacao 2026-06-11 - B-079 Flutter: migracao JSON → Drift/SQLite

### Implementado

- `AppDatabase` (Drift `GeneratedDatabase`, sem codegen) com schema v1: `expense_reports`, `expense_items`, `expense_receipts`, `sync_actions`
- `DriftExpenseLocalStore` implementa `ExpenseLocalStore` — telas nao conhecem Drift
- `DriftSyncActionStore` implementa `SyncActionStore` — sync engine nao conhece Drift
- `appDatabaseProvider` Riverpod — obrigatorio sobreescrever antes do ProviderScope
- `main.dart` async com `AppDatabase.open()` e injecao via `ProviderScope.overrides`
- `NativeDatabase.memory()` nos testes — 8 novos testes Drift passando
- total: 48/48 testes, 0 issues de analise

### Abordagem (sem codegen)

- `drift_dev` e `build_runner` nao necessarios para runtime: Drift 2.34.0 suporta subclasse direta de `GeneratedDatabase`
- schema criado via `customStatement` no `MigrationStrategy.onCreate`
- queries via `customSelect`, `customInsert`, `customUpdate` com `Variable<T>`
- DateTime armazenado como INTEGER (milliseconds since epoch); enums como TEXT (`.name`)
- payload de sync codificado como JSON TEXT; Maps de OCR tambem codificados como JSON TEXT

### Lacuna documentada: migracao JSON → SQLite

- nao ha migracao automatica de dados JSON para SQLite
- dados existentes em `expense_reports.json` e `sync_actions.json` nao sao importados
- justificativa: dados sao dev/mock, nenhum usuario real, primeira instalacao e fresh start
- caso necessario no futuro: implementar `DriftMigrator.importFromJson()` na primeira abertura do DB

### Lacunas Restantes para Flutter 100% (apos B-079)

- integrar HTTP real com backend (ExpenseRemoteApi)
- reconciliar cache remoto incremental e conflitos ricos
- implementar camera real, upload, OCR e PDF (localReference com path seguro real)
- finalizar OS, checklists, mapa, estoque e aprovacoes no mobile

## Atualizacao 2026-06-11 - B-080 Flutter: camada HTTP remota + sync replay

### Implementado

- `ApiError` (sealed class): `ApiNetworkError`, `ApiTimeoutError`, `ApiUnauthorizedError`, `ApiConflictError`, `ApiServerError` — nunca expoem dados sensiveis
- `ApiConfig`: `baseUrl`, `accessToken` (nunca hardcoded), timeouts configuravelmente injetados
- `createExpenseHttpClient(config)`: Dio com headers `Content-Type`/`Accept`/`Authorization` Bearer
- `mapDioError(DioException)` → `ApiError` tipado, sem URL privada ou corpo de resposta
- `DioExpenseRemoteApi`: implementa `ExpenseRemoteApi` completo — `fetchPolicies`, `fetchCategories`, `listReports`, `createReport`, `getReport`, `patchReport`, `createItem`, `submitReport`
- `PendingBackendExpenseRemoteApi`: stub seguro para integracao HTTP ainda nao ativa
- `ExpenseSyncBatchApi`: interface de batch sync separada do `SyncEngine` existente
- `DioExpenseSyncBatchApi`: `POST /api/v1/mobile/sync/expense-actions`, camelCase JSON, mapeia `ApiError`
- `MockExpenseSyncBatchApi`: injeta resultados ou lanca `ApiNetworkError` (testes sem HTTP)
- `CaptureBatchApi`: captura batch enviado para validacao em testes
- `SyncReplayService`: busca pending/failed/conflict com `retryCount < maxRetry`, marca syncing, envia lote, processa por `clientActionId`, marca synced/conflict/failed, incrementa retry em falha segura, preserva `result_ref` no payload
- `apiConfigProvider`, `syncBatchApiProvider`, `syncReplayServiceProvider` adicionados ao `sync_providers.dart`
- 8 novos testes `SyncReplayService`: fila vazia, syncing antes da chamada, processed/synced, conflict, network error + retry, maxRetry skip, result_ref no payload, payload de recibo sem paths/tokens
- total: 58/58 testes, 0 issues de analise, `dart format` limpo, `git diff --check` OK

### Restricoes de seguranca aplicadas

- bearer token nunca hardcoded — injetado via `ApiConfig.accessToken` em runtime
- erros tipados nunca incluem corpo HTTP, URL com parametros privados ou tokens
- payload de batch contem apenas metadata segura: `clientActionId`, `tenantId`, `type`, `payload` (filtrado na origem), `retryCount`, `createdAt`
- `result_ref` preservado no payload de sync apos processamento (servidor → cliente, seguro)
- `lastSafeError` e `lastErrorCode` escritos na fila — mensagens em PT-BR sem dado sensivel

### Lacunas Restantes para Flutter 100%

- substituir `PendingBackendExpenseRemoteApi` por `DioExpenseRemoteApi` via `expenseRemoteApiProvider`
- reconciliar cache remoto incremental e conflitos ricos
- implementar camera real, upload, OCR e PDF (localReference com path seguro real)
- finalizar OS, checklists, mapa, estoque e aprovacoes no mobile

## Atualizacao 2026-06-11 - B-081 Flutter: autenticacao mobile com secure storage e boundary real

### Implementado

- `AuthTokens`, `AuthUser`, `AuthSession`, `AuthState`, `AuthStatus` — modelos de auth sem dado sensivel
- `SecureAuthTokenStorage` (flutter_secure_storage) — chaves: `erp.access_token`, `erp.refresh_token`, `erp.token_expiry_ms`, `erp.user_safe_json`, `erp.bootstrap_json`; nunca armazena senha, payload bruto, paths ou logs de token
- `InMemoryAuthTokenStorage` — test double sem keychain
- `LocalDevAuthRepository` — login dev com TTL 8h, persiste via `AuthTokenStorage`
- `DioAuthRepository` — login/refresh/logout via `POST /api/v1/auth/{login,refresh,logout}`, Bearer token, mapeia `ApiError`
- `AuthNotifier` (AsyncNotifier) + `RouterNotifier` (ChangeNotifier) + `appRouterProvider` com redirect de auth guard
- `appRouter` global (todas as rotas, sem guard) para testes que navegam diretamente
- `BootstrapSessionCodec` — encode/decode round-trip completo de `BootstrapSession`
- `MobileBootstrapRepository` — `fetch/restoreCached/cache/clearCache`; `bootstrapSessionProvider` aguarda `authStateProvider.future`
- `LoginScreen` — `ConsumerStatefulWidget`, safeError (nunca exibe token/path), disabled durante loading
- `ProfileScreen` — exibe apenas metadata segura (email, role, scope, expiry formatado, permissions, modules, tenants); logout via notifier
- `ExpenseApiEndpoints.mobileBootstrap = '/api/v1/mobile/bootstrap'`
- 11 testes novos `auth_repository_test.dart` + correcao de 2 testes regressivos (bootstrapSessionProvider override)
- total: 69/69 testes, 0 issues de analise, `dart format` limpo, `git diff --check` OK

### Restricoes de seguranca aplicadas

- senha nunca persiste (apenas email + tokens + safe user JSON)
- `safeMessage` dos erros nunca contem Bearer, token, path ou exception bruta
- `ProfileScreen` nunca exibe token, sub completo ou path
- `LoginScreen` exibe apenas `safeMessage` tipado de `ApiError`
- `RouterNotifier` + redirect: unauthenticated → `/login`; authenticated + login → `/`

### Lacunas Restantes para Flutter 100%

- conectar `DioAuthRepository` em producao via `authRepositoryProvider` override
- conectar `DioMobileBootstrapRepository` em producao
- substituir `PendingBackendExpenseRemoteApi` por `DioExpenseRemoteApi`
- injetar `accessToken` real de `AuthSession` no `ApiConfig` do sync/expense client
- implementar refresh token automatico (interceptor Dio) com `tryRefresh`
- camera real, upload, OCR e PDF
- checklists, mapa GPS real, estoque e aprovacoes de workflow

## Atualizacao 2026-06-12 - B-082 Flutter: fundacao de Ordens de Servico

### Implementado

- `WorkOrderStatus` (12 estados com transitions semanticas), `WorkOrderPriority`, `WorkOrder`, `WorkOrderTimelineEvent`, `WorkOrderAssignment`, `WorkOrderApprovalRequest`
- `WorkOrderStatusX`/`WorkOrderPriorityX` extensions: `label`, `statusTone`, `isFinal`, `allowedTransitions`, `canTransitionTo`
- `WorkOrderLocalStore` interface + `InMemoryWorkOrderLocalStore` (sem Drift — risco de migration controlado)
- `AppDatabase` bumped para schema v2 com `onUpgrade`: tabelas `work_orders` e `work_order_timeline`
- `WorkOrderRepository`: `load`, `findById`, `workOrdersForUser`, `updateStatus`, `createWorkOrder`, `createApprovalRequest`, `loadTimeline`; tenant isolation; seeds 3 OS de demo
- `WorkOrderRemoteApi` + `PendingBackendWorkOrderRemoteApi` (stub) + `DioWorkOrderRemoteApi` (9 endpoints)
- `WorkOrderApiEndpoints` e `WorkOrderSyncActionTypes` adicionados a `api_contracts.dart`
- `WorkOrderListScreen`: lista, filtros status/prioridade, permission gate (`work_orders:read`), empty state, TenantContextBar
- `WorkOrderDetailScreen`: cabecalho, cliente/local, assignment, checklist futuro, timeline, acao permission-gated
- `WorkOrderExecuteScreen`: transicoes rotuladas com cores semanticas, safeError, links para futuro
- `WorkOrderApprovalRequestScreen`: motivo (obrigatorio), impacto, urgencia, submit local + sync
- Rotas reais substituindo placeholder: `/work-orders`, `/work-orders/:id`, `/work-orders/:id/execute`, `/work-orders/:id/approval-request`
- 20 testes novos: permission gate, tenant isolation, sync action segura, transicoes validas/invalidas, approval request, widget tests

### Restricoes de seguranca aplicadas

- payload de sync actions nunca contem Bearer token, senha, base64 ou path privado
- `safeError` exibido nas telas executa/aprovacao sempre via mensagens PT-BR tipadas, sem exception bruta
- `PendingBackendWorkOrderRemoteApi` lanca apenas `ApiNetworkError` — nunca expoe URL ou corpo

### Lacunas Restantes para Flutter 100%

- conectar `DioWorkOrderRemoteApi` em producao via override de provider
- substituir `InMemoryWorkOrderLocalStore` por `DriftWorkOrderLocalStore` (tabelas ja criadas no schema v2)
- checklist real (execucao de itens, capturas de campo)
- evidencias/fotos por OS (camera + upload)
- mapa GPS real com roteirizacao
- estoque do tecnico
- aprovacoes de workflow com fila e decisoes
- notificacoes push de novas OS atribuidas

## Atualizacao 2026-06-12 - B-085 Flutter: Checklist Operacional — fundacao schema-driven

### Implementado

- Dominio `checklist_models.dart`: 11 tipos de campo, schema, template, resposta, run, marcador, anexo, ciencia
- `InMemoryChecklistLocalStore` com seed via construtor (para testes) e seed automatico em dev
- `ChecklistRepository` com getOrStartRun, saveAnswer (fire-and-forget), completeRun, addMarker, acknowledge
- `ChecklistAvailableScreen`: gate `checklist_run:execute` + lista templates ativos por OS com estado Iniciar/Continuar/Concluido
- `ChecklistRunScreen`: renderer dinamico — switch exaustivo em FieldType, FutureBuilder no build (evita race condition), labels com Row+Text (compativel com find.text nos testes)
- `ChecklistDamageMapScreen`: lista de marcadores de dano + dialog com DropdownButtonFormField
- `ChecklistAcknowledgementScreen`: ciencia com nome + cargo + checkbox
- `api_contracts.dart`: ChecklistApiEndpoints + ChecklistSyncActionTypes
- `router.dart` + `work_order_detail_screen.dart`: 4 rotas + botao Checklist na OS
- 15 testes em `test/features/b085_checklist_foundation_test.dart`

### Validacoes

- `flutter test`: 144/144 passando, 0 falhas (129 + 15 novos)
- `dart analyze`: No issues found
- sem commit, push ou PR

### Criterio B-085 atingido

- Checklist NAO e hardcoded: Flutter renderiza schema configuravel publicado pelo backend
- Operador apenas executa, nunca configura
- OS consegue abrir checklist; respostas parciais funcionam
- Obrigatorios bloqueiam conclusao (botao disabled)
- Sync actions seguras geradas (sem token, path, base64)
- 144/144 testes; analyze OK

### Lacunas restantes

- Camera e upload de evidencias por OS
- Mapa GPS real
- Notificacoes push
- Sync replay com backend real (HTTP ainda pendente para checklists)

## Atualizacao 2026-06-12 - B-084 Flutter: Home operacional + label OS

### Implementado

- HomeScreen: _StatsRow com 3 contadores (OS hoje, Em campo, Concluidas), visivel quando ha OS no tenant
- HomeScreen: _TodayOsList mostrando até 5 OS agendadas para o dia, cada item navigavel para detalhe
- WorkOrderDetailScreen: botao principal renomeado "Executar OS" → "Iniciar atendimento"
- 10 testes em `test/features/b084_home_stats_test.dart`

### Validacoes

- `flutter test`: 129/129 passando, 0 falhas (119 + 10 novos)
- `flutter analyze`: No issues found
- sem commit, push ou PR

### Aderencia estimada ao prototipo

- antes do bloco: ~55% | depois: ~65%

### Lacunas restantes (proximos blocos)

- Checklist real por OS (execucao de itens com checkboxes)
- Evidencias / camera por OS
- Mapa GPS
- Notificacoes push
- Detalhe de OS: info card consolidado (endereco + agendado + tecnico + prioridade em grid)
- Sync status persistente com fila de acoes

## Atualizacao 2026-06-12 - B-083 Flutter: polimento de telas OS + RDV

### Implementado

- `WorkOrderListScreen`: busca textual, tabs de status (_WoGroup), filtro de prioridade
- `WorkOrderDetailScreen`: stepper horizontal 5 etapas, botoes Checklist/Evidencias/Mapa com placeholder de proximo bloco
- `NewWorkOrderScreen`: rota `/work-orders/new`, form validado, gate `work_orders:create`
- `ExpenseListScreen`: cabecalho de totais acumulados, tabs de status (_PcGroup)
- `ExpenseReportDetailScreen`: card _TotalsHeader (status chip + 3 colunas), policy tags inline por item
- `ExpenseSubmitScreen`: checklist visual de 5 itens, botao desabilitado com violacoes blocking
- `HomeScreen`: _GreetingCard com prefixo de email, _NextOsCard, _RdvSummaryCard, _QuickActions
- 30 testes em `test/features/b083_polish_test.dart` cobrindo todas as telas

### Validacoes

- `flutter test`: 119/119 passando, 0 falhas (era 89 antes do bloco)
- `flutter analyze`: No issues found
- `dart format`: OK
- sem commit, push ou PR

### Proximo passo sugerido

- conectar Checklist/Evidencias real (proximo bloco de execucao de OS)
- persistencia Drift para work_orders (tabelas ja existem no schema v2)

## Atualizacao 2026-06-12 - B-083 Polimento fora do Flutter

### Implementado

- `NotificationRecipientResolver` otimizado para resolver destinatarios de notificacoes em uma unica passada, com limite de 20, deduplicacao e exclusao de ator/inativos preservadas
- teste adicionado em `tests/notifications.test.ts` para cobrir ordem, limite e deduplicacao de destinatarios
- `DispatchesTable` e `WorkOrdersTable` memoizam colunas de tabela
- cards mobile de despachos e ordens de servico receberam `aria-label` explicito
- criado registro operacional `agent-orchestration/codex/comandos/B-083-non-flutter-code-polish-and-hardening.md`

### Restricoes aplicadas

- `mobile/flutter_app/**` nao foi alterado neste bloco
- sem feature nova
- sem alteracao de contrato publico
- sem migration/schema
- sem Figma
- sem secrets
- sem commit, push ou PR

### Validacoes

- `npm run check`: OK
- `npm run lint`: OK
- `npm test`: OK
- `npm run build`: OK
- `npm --prefix frontend run check`: OK
- `npm --prefix frontend run build`: OK
- `npm --prefix frontend run test:smoke`: OK
- `git diff --check`: OK
- `docker compose ps`: Docker indisponivel; `npm run test:e2e` nao executado por depender de Docker/PostgreSQL

## Atualizacao 2026-06-12 - B-089 Flutter: Auth Real + HTTP Checklist Integration

### Implementado

- `DioChecklistRemoteApi`: implementa todos os 9 metodos de `ChecklistRemoteApi` com Dio; parsers para `MobileChecklistTemplate`, `MobileChecklistSchema`, `MobileChecklistField`/`Option`; `mapDioError` em todos os catch DioException
- `authenticatedApiConfigProvider`: le `authStateProvider`, injeta `accessToken` em `ApiConfig`; null quando nao autenticado
- `checklistRemoteApiProvider`: `DioChecklistRemoteApi` com Bearer quando autenticado, `PendingBackendChecklistRemoteApi` sem token
- `ChecklistRepository.load()`: remote-first — persiste templates do servidor localmente; cai para local/seed em qualquer erro (offline/nao autenticado)
- `ChecklistRepository.getSchema()`: remote-first — persiste schema do servidor localmente; cai para cache local em erro
- Testes: 18 testes B-089 — token injection (2), provider wiring (2), endpoints HTTP (5), error mapping (2), repository fallback (4), payload safety (2); `_FakeHttpAdapter` com `SyncTransformer` para testes Dio sem rede real

### Resultado

- `flutter test`: 213/213 passando
- `flutter analyze`: No issues found
- `dart format .`: limpo

---

## Atualizacao 2026-06-12 - B-088 Flutter: Checklist Sync Replay

### Implementado

- `ChecklistSyncBatchApi`: boundary abstrato + `MockChecklistSyncBatchApi` + `CaptureChecklistBatchApi` + `PendingBackendChecklistSyncBatchApi` (stub seguro, endpoint preparado mas backend pendente) + `DioChecklistSyncBatchApi`
- `ChecklistSyncReplayService`: filtra `_checklistActionTypes` (7 tipos) de `pendingForTenant`, marca `syncing`, envia lote, processa `processed/failed/conflict/ignored/unknown/NETWORK_ERROR/MISSING_RESULT`, incrementa retryCount em falha, preserva idempotencia via `synced` excluido do `pendingForTenant`
- `sync_providers.dart`: `checklistSyncBatchApiProvider` + `checklistSyncReplayServiceProvider`
- `sync_screen.dart`: botao "Sincronizar checklist"; domain label por tipo de action; empty state actualizado
- `diagnostics_screen.dart`: card "Por dominio" com breakdown por prefixo de action type

### Separacao RDV vs Checklist

- `SyncReplayService` (RDV) intacto — zero alteracoes no path de replay existente
- `ChecklistSyncReplayService` e servico dedicado independente
- Filtragem dupla: `pendingForTenant` + `_checklistActionTypes.contains(a.type)`

### Arquivos alterados

- `mobile/flutter_app/lib/core/sync/sync_replay_service.dart`
- `mobile/flutter_app/lib/core/sync/sync_providers.dart`
- `mobile/flutter_app/lib/shared/ui/sync_screen.dart`
- `mobile/flutter_app/lib/core/diagnostics/diagnostics_screen.dart`
- `mobile/flutter_app/test/features/b088_checklist_sync_replay_test.dart` (novo, 16 testes)

### Validacoes

- `flutter test`: 195/195 passando, 0 falhas, 0 regressoes
- `dart format .`: aplicado
- `flutter analyze`: No issues found
- `git diff --check`: limpo
- sem commit, push ou PR

---

## Atualizacao 2026-06-12 - B-087 Flutter: Checklist — Drift, multiChoice/vehicleSelector/photoUpload/beforeAfter

### Implementado

- Drift/SQLite (schemaVersion 3): 6 tabelas de checklist adicionadas via `CREATE TABLE IF NOT EXISTS` em `onCreate` e `onUpgrade`
- `DriftChecklistLocalStore`: persistencia real com raw SQL, `INSERT OR REPLACE`, serialicao JSON de fields e answers, isolamento por `tenant_id`
- `VehicleAssetHelper`: helper estatico com mapa de tipos → pastas, sedan com pasta propria, fallbacks documentados (car/generic → sedan)
- Renderer `multiChoice`: `CheckboxListTile` por opcao, selecao multipla, bloqueia conclusao se required e vazio
- Renderer `vehicleSelector`: `_VehicleSelectorField` com `DropdownButton` + 4 thumbnails de vista + imagem principal; `_activeView` local state
- Renderer `photoUpload`: `_PhotoUploadField` — gera metadado de anexo seguro (sem path/base64/token) via `repo.addAttachment`
- Renderer `beforeAfter`: `_BeforeAfterField` — duas areas (Antes/Depois), IDs armazenados como `['before:id', 'after:id']` em `multiChoiceValues`
- `ChecklistDamageMapScreen`: `vehicleType` param, `_VehicleViewSelector` (4 tabs), `_VehicleImage`, dialog com `InputDecorator + DropdownButton`
- Router: ambos os builders do damage-map extraem `vehicleType` de query params
- 20 novos testes cobrindo persistencia Drift, renderers, VehicleAssetHelper, payload seguro

### Arquivos alterados/criados

- `mobile/flutter_app/lib/core/local_db/app_database.dart`
- `mobile/flutter_app/lib/core/local_db/drift_checklist_local_store.dart` (novo)
- `mobile/flutter_app/lib/features/checklists/data/checklist_local_store.dart`
- `mobile/flutter_app/lib/features/checklists/data/checklist_repository.dart`
- `mobile/flutter_app/lib/features/checklists/ui/vehicle_asset_helper.dart` (novo)
- `mobile/flutter_app/lib/features/checklists/ui/checklist_run_screen.dart`
- `mobile/flutter_app/lib/features/checklists/ui/checklist_damage_map_screen.dart`
- `mobile/flutter_app/lib/app/router.dart`
- `mobile/flutter_app/pubspec.yaml`
- `mobile/flutter_app/test/features/b087_checklist_persistence_test.dart` (novo, 20 testes)

### Validacoes

- `flutter test`: 179/179 passando (20 novos B-087, 0 regressoes)
- `git diff --check`: sem whitespace errors
- sem commit, push ou PR

---

## Atualizacao 2026-06-12 - B-086 Flutter: Estoque (Inventory) — fundacao local-first

### Implementado

- `inventory_models.dart`: `InventoryItemStatus` (fromQuantity: zeroed/critical/low/normal), `InventoryItem` (isCritical, copyWith), `InventoryMovement` (entry/exit), `InventoryMovementType`
- `inventory_local_store.dart`: `InventoryLocalStore` abstrato + `InMemoryInventoryLocalStore` com seed, `saveItem` tenant-aware (id+tenantId), `loadItems`/`findItem`/`saveMovement`
- `inventory_repository.dart`: `InventoryRepository` (ChangeNotifier) com `load` (seedIfEmpty 8 itens demo), `findById` tenant-aware, `recordEntry`/`recordExit` + sync action + `notifyListeners`; providers `inventoryLocalStoreProvider` e `inventoryRepositoryProvider`
- `inventory_list_screen.dart`: gate `inventory:read`, tabs Todos/Criticos, banner de itens criticos, FABs Entrada/Saida condicionais a `inventory:write`
- `stock_entry_screen.dart`: form com dropdown defensivo (`value` guardado por `identical`), loading via `initState` + `addPostFrameCallback` + `ref.listen` para repo-change, cancellation token anti-stale
- `stock_exit_screen.dart`: mesma arquitetura do entry; valida saldo antes de aceitar saida
- `api_contracts.dart`: `InventoryApiEndpoints` (6 constantes) + `InventorySyncActionTypes` (entryCreate/exitCreate)
- `router.dart`: 3 rotas adicionadas (`/inventory`, `/inventory/entry`, `/inventory/exit`)
- 15 testes em `test/features/b086_inventory_foundation_test.dart`

### Arquivos alterados

- `mobile/flutter_app/lib/core/network/api_contracts.dart`
- `mobile/flutter_app/lib/app/router.dart`
- `mobile/flutter_app/lib/features/inventory/` (criado — 6 arquivos novos)
- `mobile/flutter_app/test/features/b086_inventory_foundation_test.dart` (criado, 15 testes)

### Validacoes

- `flutter test`: 159/159 passando (144 anteriores + 15 novos), 0 falhas
- `dart analyze`: No issues found
- sem commit, push ou PR

### Decisao tecnica: dropdown defensivo

`DropdownButton.value` exige que o objeto passado seja reference-equal a um item na lista `items`. Em Riverpod 3.x com `InventoryRepository extends ChangeNotifier` + `Provider<T>`, `notifyListeners()` no `load()` dispara rebuild do widget antes que o `setState` de loading=false seja processado, criando uma janela onde `_selectedItem` nao e `identical` a nenhum item de `repo.items`. A solucao aplicada: `value: repo.items.any((i) => identical(i, _selectedItem)) ? _selectedItem : null` garante que o dropdown nunca receba um valor invalido. UX correto: ao recarregar o repo, o dropdown volta ao estado nao selecionado em vez de crashar.

---

## Atualizacao 2026-06-12 - B-090b Flutter: Offline/Online UX + Auto Sync

### Implementado

- `lib/core/network/connectivity_repository.dart` (novo): `NetworkStatus` enum; `NetworkStatusNotifier` pure Dart sem plugin nativo; `networkStatusProvider`
- `lib/core/sync/auto_sync_coordinator.dart` (novo): `AutoSyncState` (isRunning, lastSyncAt, lastSafeError); `AutoSyncCoordinator` com `ref.listen(networkStatusProvider)` → sync em offline→online; `_running` flag anti-concorrencia; `triggerManual()`
- `lib/shared/ui/erp_components.dart`: `NetworkStatusBanner` stateless widget
- `lib/shared/ui/home_screen.dart`: banner de conectividade apos greeting
- `lib/shared/ui/sync_screen.dart`: banner + card de auto sync + botao "Sincronizar tudo"
- `lib/core/diagnostics/diagnostics_screen.dart`: card "Conectividade" com status atual
- `test/features/b090b_offline_auto_sync_test.dart` (novo, 14 testes)
- `test/features/expenses/expense_diagnostics_test.dart` (novo, 1 teste)

### Validacoes

- `flutter test`: 243/243 passando (15 novos, nenhuma regressao)
- `dart format .`: aplicado
- `flutter analyze`: No issues found
- `git diff --check`: limpo
- sem commit, push ou PR

---

## Atualizacao 2026-06-12 - B-090 Flutter: Auth Production Mode + Token Refresh

### Implementado

- `lib/core/config/app_config.dart` (novo): constante `kIsRemoteAuth` via `--dart-define=ERP_AUTH_MODE=remote`; default `'local'` preserva comportamento dev sem alteracoes
- `lib/core/network/auth_interceptor.dart` (novo): `AuthRefreshInterceptor` intercepta 401, chama `onRefresh()`, atualiza headers do cliente e da requisicao, retenta; previne loops com `_refreshing` flag e `extra['_authRetry']`; skip em paths de auth
- `lib/core/network/http_client.dart`: `createAuthenticatedHttpClient` — wraps `createExpenseHttpClient` com `AuthRefreshInterceptor`
- `lib/core/auth/auth_notifier.dart`: `authRepositoryProvider` comuta entre `DioAuthRepository` (remoto) e `LocalDevAuthRepository` (local/dev) via `kIsRemoteAuth`; falha de refresh seta `AuthStatus.expired` com `safeError`
- `lib/features/auth/login_screen.dart`: exibe `safeError` do `AuthState.expired` alem de erros de `AsyncError`
- `lib/features/checklists/data/checklist_repository.dart`: `checklistRemoteApiProvider` usa `createAuthenticatedHttpClient` com callbacks de refresh/logout
- `lib/core/bootstrap/bootstrap_repository.dart`: `mobileBootstrapRepositoryProvider` usa `DioMobileBootstrapRepository` em modo remoto

### Arquivos alterados

- `mobile/flutter_app/lib/core/config/app_config.dart` (novo)
- `mobile/flutter_app/lib/core/network/auth_interceptor.dart` (novo)
- `mobile/flutter_app/lib/core/network/http_client.dart`
- `mobile/flutter_app/lib/core/auth/auth_notifier.dart`
- `mobile/flutter_app/lib/features/auth/login_screen.dart`
- `mobile/flutter_app/lib/features/checklists/data/checklist_repository.dart`
- `mobile/flutter_app/lib/core/bootstrap/bootstrap_repository.dart`
- `mobile/flutter_app/test/features/b090_auth_production_token_refresh_test.dart` (novo, 16 testes)

### Validacoes

- `flutter test`: 229/229 passando (16 novos B-090, nenhuma regressao)
- `dart format .`: aplicado
- `flutter analyze`: No issues found
- `git diff --check`: limpo
- sem commit, push ou PR

### Decisoes tecnicas

**Seleção de modo auth em compile-time**: `String.fromEnvironment` resolve em tempo de compilação — nao ha custo de runtime e o modo nunca muda apos o build. Isso garante que builds de release com `--dart-define=ERP_AUTH_MODE=remote` usam auth real, e builds dev nao precisam de nenhuma configuracao extra.

**Prevencao de loop no interceptor**: dois mecanismos independentes — `_refreshing` (flag de instancia) cobre requisicoes concorrentes que chegam 401 enquanto um refresh esta em andamento; `extra['_authRetry']` (marcador na requisicao) evita que o retry em si dispare outro refresh se o servidor retornar 401 de novo.

**Atualizacao de headers apos refresh**: alem de patchear `err.requestOptions.headers` para o retry imediato, o interceptor tambem atualiza `client.options.headers['Authorization']` para que requisicoes subsequentes (antes do provider Riverpod reconstruir) tambem usem o novo token.

## Atualizacao 2026-06-12 - B-091 Connectivity Real + Profile Polish

### Implementado

- `lib/core/network/connectivity_bridge.dart`: interface `ConnectivitySource`; `ConnectivityPlusSource` (real, connectivity_plus 6.1.5); `ManualConnectivitySource` (testes); `connectivitySourceProvider` e `connectivityBridgeProvider` (subscreve stream e aciona `networkStatusProvider`)
- `pubspec.yaml`: `connectivity_plus: ^6.0.0` adicionado
- `lib/app/app.dart`: bridge montado no root via `ref.watch(connectivityBridgeProvider)`
- `lib/shared/ui/profile_screen.dart`: tela completa — avatar com iniciais, tenant, role, modo auth, status sessao, expiracao token (sem valor), conectividade, ultimo sync, permissoes, modulos, tenants, logout; `_ExpiredSessionView` sem tokens exibidos
- `test/features/b091_connectivity_profile_test.dart`: 15 testes (3 ManualConnectivitySource + 3 bridge + 9 ProfileScreen widget)

### Decisoes tecnicas

**Plugin desacoplado via ConnectivitySource**: o `connectivityBridgeProvider` consome `connectivitySourceProvider` (overrideavel). Em testes, `connectivitySourceProvider.overrideWithValue(_FakeConnectivitySource())` basta — o plugin real nunca e instanciado. `NetworkStatusNotifier` permanece pure-Dart e drive-able por qualquer fonte.

**_FixedNetworkStatusNotifier em testes de widget**: `Notifier.state` so e acessivel apos `build()` ser chamado pelo framework. A classe `_FixedNetworkStatusNotifier extends NetworkStatusNotifier` substitui `build()` para retornar o status desejado diretamente, evitando o problema de chamar `setStatus` antes da montagem.

**_FakeAuthNotifier extends AuthNotifier**: necessario porque `authStateProvider` e `AsyncNotifierProvider<AuthNotifier, AuthState>` — `overrideWith` exige retorno de `AuthNotifier`. Extender e sobrescrever `build()` e `logout()` garante compatibilidade de tipo sem necessidade de `authRepositoryProvider` (que dependeria de `FlutterSecureStorage`).

### Validacoes

- `flutter test`: 258/258 passando (15 novos B-091 + 243 anteriores)
- `dart format .`: aplicado
- `flutter analyze`: No issues found
- `git diff --check`: limpo
- sem commit, push ou PR

**Bootstrap em modo remoto**: `DioMobileBootstrapRepository` existia e estava completo — apenas o provider foi atualizado para seleciona-lo quando `kIsRemoteAuth`. A instancia cria seu proprio Dio com o token da sessao em `fetch()`, portanto nao precisa do interceptor de refresh (o bootstrap so e chamado imediatamente apos login com token fresco).

## Atualizacao 2026-06-13 - B-092 OS + Checklist + Conclusao Ponta a Ponta

### Implementado

Fluxo completo: OS → abrir → iniciar → abrir checklist → preencher → concluir → retornar → concluir OS → sync action → timeline → feedback visual.

**`work_order_repository.dart`** — novo metodo `completeWorkOrder(localId, {required bool checklistComplete})`:
- Valida `canTransitionTo(WorkOrderStatus.completed)`
- Se `wo.checklistId != null && !checklistComplete` → lanca `StateError('Conclua o checklist obrigatorio antes de finalizar a OS.')`
- Gera `work_order.status_update` sync action com payload seguro: `{local_id, server_id, new_status, previous_status, occurred_at}` — sem token, path ou base64
- Gera `WorkOrderTimelineEventType.completed` timeline event
- Seed OS-1042 (`wo-local-1`) recebeu `checklistId: 'cl-seed-1'`

**`work_order_execute_screen.dart`** — redesenhado com `_ExecData` (container de `wo + runs + canConclude`), `_ensureFuture` (cache por identidade de repos, invalidado na navegacao ao checklist), secao de checklist com `_ChecklistStatusCard`, botoes de transicao regulares e secao "Concluir OS" com card de bloqueio quando `!canConclude` e `FilledButton` desabilitado.

**`work_order_detail_screen.dart`** — `_ChecklistCard` migrado para `ConsumerWidget`; chama `getRunsForWorkOrder` em cada build (sem cache, dado fresco ao retornar do checklist); status chip e botao contextual "Abrir/Continuar/Ver checklist".

**`test/features/b092_os_checklist_completion_test.dart`** (novo, 10 testes):
- 6 testes unit `WorkOrderRepository.completeWorkOrder`: sem checklist, bloqueio com mensagem exata, sucesso com checklist completo, timeline com evento completed, payload seguro, isolamento de tenant
- 4 testes widget `WorkOrderExecuteScreen`: mensagem de bloqueio visivel, botao desabilitado, habilitado sem checklist, habilitado com checklist concluido

### Validacoes

- `flutter test`: 268/268 passando (10 novos, nenhuma regressao)
- `dart format .`: aplicado
- `flutter analyze`: No issues found
- `git diff --check`: limpo
- sem commit, push ou PR

### Decisoes tecnicas

**`_ensureFuture` com `identityHashCode`**: evita recriar o Future a cada rebuild estabilizando referencia pelos repos. `setState(() => _dataFuture = null)` ao navegar para o checklist forca recarregamento do status ao retornar.

**`_PreloadedChecklistLocalStore`**: subclasse de `InMemoryChecklistLocalStore` que sobrescreve `loadRunsForWorkOrder` com lista pre-carregada — necessaria porque o construtor padrao nao aceita runs.

**`scrollUntilVisible` em testes widget**: `SliverChildListDelegate` so constroi items no viewport + cache extent. Em viewport 800x600 de teste, o card de bloqueio e o botao "Concluir OS" ficam abaixo do fold (apos secao checklist + 3 botoes de transicao). Solucao: `tester.scrollUntilVisible(finder, 200.0)` antes da assertiva, mesmo padrao do b091 ProfileScreen.

## Atualizacao 2026-06-13 - B-094 QA Geral + Organizacao de Branch/PR

### Natureza

Auditoria pura. Nenhuma feature alterada.

### QA Flutter

| Verificacao | Resultado |
|-------------|-----------|
| flutter pub get | OK |
| dart format --set-exit-if-changed . | 0 alterados — CLEAN |
| flutter analyze | No issues found |
| flutter test | 280/280 |
| git diff --check | CLEAN |

### Status git

Branch: `docs/flutter-mobile-ux-html-proposals` — nome herda do ultimo commit de prototipo, carrega toda a fundacao Flutter.
Ultimo commit: `167fe6a docs: map flutter ux with html screen proposals`
Worktree: 39 arquivos M (rastreados modificados) + ~120 arquivos ?? (novos nao rastreados)
Flutter: 23 M + ~100 ?? | Agent-orchestration: 2 M + 20 ?? | Docs: 7 M + 1 ?? | Backend: 4 M | React: 2 M | Outros: 1 M

### Estrategia de PRs definida

- **PR A** — Flutter Mobile Foundation: `mobile/flutter_app/**` (todos M + todos ??)
- **PR B** — Agent Orchestration: `agent-orchestration/**`
- **PR C** — Docs mobile: `docs/*.md` (exceto prototipos)
- **PR D** — Docs/Prototipo HTML: `docs/prototypes/flutter-mobile/**`
- **PR E** — Backend/Frontend polish: `src/`, `tests/`, `frontend/`, `prisma/seed.ts`, `README.md`

### Riscos identificados

- Branch com nome errado para o conteudo Flutter
- ~100 arquivos Flutter nao rastreados — git add manual necessario
- Sem teste em emulador real
- Backend sem endpoints de sync/checklist/evidencia reais

### Proximo bloco recomendado

**B-095 — Preparacao de Branch + PR Flutter** ou **B-095 — Upload Real de Evidencias**

## Atualizacao 2026-06-13 - B-093 Evidencia Real Camera/Galeria + Upload Metadata Seguro

### Implementado

**`pubspec.yaml`** — adicionado `image_picker: ^1.1.2`; `flutter pub get` bem-sucedido.

**`lib/core/evidence/evidence_picker.dart`** (novo) — abstrato `EvidencePickerService` / `ImagePickerEvidenceService` (implementacao real com `image_picker`, limita a 1920x1920 jpeg-85); `EvidenceCaptureSource` enum (`camera | gallery`); `EvidencePickerResult` (fileName, mimeType, sizeBytes, captureSource — sem path, sem bytes, sem base64); `evidencePickerProvider` (Riverpod); `showEvidenceSourcePicker(BuildContext)` (BottomSheet Camera/Galeria reutilizavel por todas as telas).

**`checklist_models.dart`** — `MobileChecklistAttachmentMetadata` ganhou `captureSource: String?` nullable; Drift nao tem coluna correspondente — campo nao e persistido localmente mas aparece no sync payload.

**`checklist_repository.dart`** — `addAttachment()` ganhou param `captureSource: String?`; incluido no payload `'capture_source': captureSource`.

**`checklist_run_screen.dart`** — `onAddAttachment` renomeado para `pickAndAttach: Future<MobileChecklistAttachmentMetadata?> Function(String fieldId, EvidenceCaptureSource source)`; helper `_doPickAndAttach` no state chama `ref.read(evidencePickerProvider).pickImage(source)` e depois `repo.addAttachment`; `_PhotoUploadField._add()` e `_BeforeAfterField._addBefore()/_addAfter()` chamam `showEvidenceSourcePicker(context)` antes de acionar o picker — cancela silenciosamente se source == null.

**`work_order_models.dart`** — nova classe `WorkOrderEvidence` (localId, workOrderLocalId, tenantId, fileName, mimeType, sizeBytes, captureSource, checksum?, syncStatus, createdAt).

**`work_order_local_store.dart`** — `WorkOrderLocalStore` ganhou `saveEvidence` e `loadEvidence` na interface; `InMemoryWorkOrderLocalStore` implementa com `Map<String, WorkOrderEvidence> _evidence`; `clearAll` limpa o mapa.

**`work_order_repository.dart`** — `attachEvidence()`: valida que WO existe e pertence ao tenant correto, cria `WorkOrderEvidence`, salva na store, enfileira `work_order.evidence_attach` com payload seguro (`local_evidence_id, work_order_local_id, work_order_server_id, file_name, mime_type, size_bytes, capture_source, created_at` — sem token/path/base64); `loadEvidence()` delega a store.

**`work_order_execute_screen.dart`** — `_ExecData` ganhou `evidences: List<WorkOrderEvidence>`; `_loadData` chama `woRepo.loadEvidence(widget.workOrderId)`; placeholder `OutlinedButton 'Registrar evidencia (futuro)'` substituido por `_EvidenceSection` (lista de evidencias + botao "Registrar evidencia"); metodo `_attachEvidence` chama `showEvidenceSourcePicker → picker.pickImage → woRepo.attachEvidence → setState(() => _dataFuture = null)`.

**`expense_item_receipts_screen.dart`** — convertido de `ConsumerWidget` para `ConsumerStatefulWidget`; metodo `_addReceipt()` chama `showEvidenceSourcePicker → picker.pickImage → expenseRepo.attachReceiptPlaceholder(captureSource: camera | gallery)`; botoes passam `_adding` como guard.

**`test/features/b093_evidence_camera_gallery_test.dart`** (novo, 12 testes):

| # | Escopo | Descricao |
|---|---|---|
| t01 | Unit | FakeEvidencePickerService — camera source propagado |
| t02 | Unit | EvidencePickerResult — sem token/path/bearer/base64 |
| t03 | Unit | picker cancelado (null) — nenhuma evidencia registrada |
| t04 | Unit | addAttachment — captureSource no modelo e sync queue |
| t05 | Unit | WorkOrderEvidence — modelo correto sem dados sensiveis |
| t06 | Unit | attachEvidence — salva e enfileira sync action |
| t07 | Unit | evidenceAttach payload — sem token/path/base64 |
| t08 | Unit | attachEvidence — WO de outro tenant lanca StateError |
| t09 | Unit | loadEvidence — isolamento por workOrderLocalId |
| t10 | Unit | EvidenceCaptureSource.name — 'camera' e 'gallery' |
| t11 | Unit | FakeEvidencePickerService — gallery source propagado |
| t12 | Unit | attachReceiptPlaceholder — captureSource camera registrado |

### Validacoes

- `flutter test`: 280/280 passando (12 novos, nenhuma regressao)
- `dart format .`: aplicado (5 arquivos)
- `flutter analyze`: No issues found
- `git diff --check`: limpo
- sem commit, push ou PR

### Decisoes tecnicas

**`FakeEvidencePickerService` apenas nos testes**: a implementacao fake nao existe em `lib/` — sem codigo de teste em producao. A interface abstrata em `lib/core/evidence/evidence_picker.dart` permite substituicao completa nos testes.

**`captureSource: String?` no modelo de checklist**: Drift nao tem coluna `capture_source` em `checklist_attachments` — o campo e nullable e nao persistido no banco local. O payload de sync captura o valor quando `addAttachment()` e chamado, antes do Drift roundtrip.

**Sem migracao Drift para evidencias de OS**: `InMemoryWorkOrderLocalStore` e o store atual para OS — nenhuma migracao de schema necessaria.

**`showEvidenceSourcePicker` compartilhado**: funcao top-level em `evidence_picker.dart` usada por checklist, OS e RDV — ponto unico de UX de selecao de fonte.

## Atualizacao 2026-06-14 - B-098 Mobile Backend Contract Readiness

### Status

B-098 consolidou a prontidao minima do backend para o MVP mobile sem alterar Flutter. O backend agora possui `GET /api/v1/mobile/bootstrap` minimo, testes de contrato e documentacao que separa endpoints reais de endpoints planejados.

### Pronto para consumo controlado

- Auth Bearer e refresh/logout
- Bootstrap minimo mobile
- Work Orders online
- Checklists online e anexos de checklist
- Despesas online e sync MVP de despesas
- Notificacoes online
- Localizacao mobile de operador

### Ainda nao pronto

- Sync offline de OS
- Sync offline de checklist
- Inventario mobile real
- Evidencias genericas/OS
- Bootstrap expandido com catalogos versionados, feature flags e policy mobile completa

## Atualizacao 2026-06-14 - B-098A Mobile Bootstrap Expanded Contract

### Status

B-098A expandiu o bootstrap mobile sem alterar Flutter. O backend agora retorna blocos cacheaveis e versionados para o app decidir inicializacao, cache e disponibilidade de capacidades.

### Pronto para consumo controlado

- `contract` com versao `2026-06-14.b098a` e `schemaVersion=2`
- `mobile_app` com versao minima/recomendada
- `cache` com TTL, stale-while-revalidate, `expires_at`, `cache_key` e `vary_by`
- `feature_flags` por capacidade
- `mobile_policy` para auth, cache, sync, evidencia e diagnostico
- `catalogs` de modulos, permissoes, categorias de despesas e endpoints

### Ainda nao pronto

- `POST /api/v1/mobile/sync/work-order-actions`
- replay offline de checklists
- inventario mobile real
- evidencia generica/OS

## Atualizacao 2026-06-14 - B-098B Mobile Work Order Actions Sync Contract

### Status

B-098B implementou o primeiro contrato backend de replay offline de OS sem alterar Flutter. O backend agora aceita lote mobile controlado para status/atribuicao de Ordens de Servico, mantendo envelope previsivel e idempotencia por `client_action_id`.

### Pronto para consumo controlado

- `POST /api/v1/mobile/sync/work-order-actions`
- lote `{ client_batch_id, actions[] }`
- acoes `work_order.status_change` e `work_order.assign`
- tenant resolvido pelo ator autenticado, nao pelo payload
- idempotencia por tenant do ator + usuario do ator + `client_action_id`
- retorno separado em `accepted`, `rejected`, `conflicts` e `already_applied`
- conflitos estruturados para transicao invalida e mismatch de idempotencia
- bootstrap/catalogos marcam `work_order_sync` como `implemented`

### Ainda nao pronto

- replay offline de checklists
- inventario mobile real
- evidencia generica/OS
- idempotencia duravel em banco/Redis para ambiente multi-instancia
- implementacao Flutter consumindo o endpoint B-098B

## Atualizacao 2026-06-14 - B-098C Mobile Checklist Actions Sync Contract

### Status

B-098C implementou o contrato backend minimo de replay offline de checklist sem alterar Flutter. O backend agora aceita lote mobile controlado para resposta, nota e conclusao de checklist, mantendo envelope previsivel e idempotencia por `client_action_id`.

### Pronto para consumo controlado

- `POST /api/v1/mobile/sync/checklist-actions`
- lote `{ client_batch_id, actions[] }`
- acoes `checklist.item_answer`, `checklist.item_note` e `checklist.complete`
- tenant resolvido pelo ator autenticado, nao pelo payload
- idempotencia por tenant do ator + usuario do ator + `client_action_id`
- retorno separado em `accepted`, `rejected`, `conflicts` e `already_applied`
- conflito estruturado para mismatch de idempotencia
- bootstrap/catalogos marcam `checklist_sync` como `partial`

### Ainda nao pronto

- anexos, markers, divergencia e acknowledgement em lote
- inventario mobile real
- evidencia generica/OS
- idempotencia duravel em banco/Redis para ambiente multi-instancia
- implementacao Flutter consumindo o endpoint B-098C

## Atualizacao 2026-06-15 - B-098D Mobile Inventory Availability Contract

### Status

B-098D implementou contratos backend parciais para inventario mobile sem alterar Flutter. O backend agora expoe consulta de disponibilidade e replay minimo de reserva, consumo e falta em campo, mantendo tenant pelo ator autenticado e idempotencia por `client_action_id`.

### Pronto para consumo controlado

- `GET /api/v1/mobile/inventory/availability`
- `POST /api/v1/mobile/sync/inventory-actions`
- filtros seguros `item_id`, `sku`, `warehouse_id` e `work_order_id`
- itens com `item_id`, `sku`, `name`, `unit`, `warehouse_id`, `available_quantity`, `reserved_quantity` e `status`
- lote `{ client_batch_id, actions[] }`
- acoes `inventory.reserve`, `inventory.consume` e `inventory.shortage_report`
- tenant resolvido pelo ator autenticado, nao pelo query/body/payload
- idempotencia por tenant do ator + usuario do ator + `client_action_id`
- retorno separado em `summary`, `accepted`, `rejected`, `conflicts` e `already_applied`
- conflito estruturado para mismatch de idempotencia e quantidade indisponivel
- bootstrap/catalogos marcam `inventory_mobile` e `inventory_sync` como `partial`

### Ainda nao pronto

- persistencia duravel de disponibilidade/idempotencia em banco ou Redis
- reserva transacional multi-instancia
- relacionamento real entre inventario, armazem e Ordem de Servico
- permissoes granulares de reserva/consumo alem de `inventory.manage`
- evidencia generica/OS
- implementacao Flutter consumindo os endpoints B-098D

## Atualizacao 2026-06-15 - KPI-DASHBOARD-001 Painel permanente de KPIs

### Status

KPI-DASHBOARD-001 criou a pasta permanente `Kpis/` para consolidar KPIs, analises, lacunas, riscos, previsoes e evolucao do ERP Techsolutions a cada bloco futuro.

### Artefatos criados

- `Kpis/index.html`
- `Kpis/styles.css`
- `Kpis/app.js`
- `Kpis/kpis-history.md`

### Conteudo consolidado

- KPIs consolidados apos B-098D
- timeline B-098, B-098A, B-098B, B-098C e B-098D
- mapa de contratos mobile/backend implementados, parciais e planejados
- lacunas restantes
- riscos tecnicos e operacionais
- previsao de MVP vendavel: 40-80h
- estimativa para padrao Figma premium: 80-160h
- proximos blocos recomendados
- historico inicial de execucoes

### Regra operacional permanente

- todo bloco futuro deve atualizar `Kpis/index.html`, `Kpis/app.js` e `Kpis/kpis-history.md`
- `Kpis/` passa a ser artefato permanente de acompanhamento
- `mobile/**` continua fora do escopo enquanto Claude estiver trabalhando nessa area

### Escopo preservado

- `mobile/**` nao foi alterado
- nenhum comando Flutter foi executado
- sem Figma, secrets, `.env`, migrations ou infra
- B-098E nao foi iniciado

## Atualizacao 2026-06-15 - B-098E Mobile Evidence Contract

### Status

B-098E implementou o contrato backend parcial de manifestos de evidencia para Ordem de Servico e campo, sem alterar Flutter. O endpoint registra metadados controlados de foto, assinatura e observacao e mantem tenant e idempotencia no contexto autenticado.

### Pronto para consumo controlado

- `POST /api/v1/mobile/sync/evidence-actions`
- tipos `evidence.work_order_photo`, `evidence.work_order_signature`, `evidence.work_order_observation`, `evidence.field_photo`, `evidence.field_signature` e `evidence.field_observation`
- permissao `work_orders:update` para OS e `field_location:send` para campo
- idempotencia por tenant + usuario + `client_evidence_id`
- resposta por acao em `accepted`, `rejected`, `conflicts` e `already_applied`
- bootstrap/catalogos e `Kpis/` atualizados para status parcial

### Ainda nao pronto

- upload binario ou URL protegida
- storage, antivirus e auditoria de arquivo
- persistencia duravel de evidencias/receipts em DB ou Redis
- consumo Flutter e validacao E2E de campo
- B-098F nao foi iniciado

## Atualizacao 2026-06-18 - B-152H KPIs pos-avaliacao humana e limpeza local

### Status

B-152H corrige a publicacao documental dos KPIs B-106 apos avaliacao humana,
merge da PR #99 e gate pos-B-106. O bloco tambem registra politica permanente
para impedir atualizacao de KPI dentro de PRs de feature.

### Metadados finais B-106

- PR: #99
- Merge commit: `aac998eedcd95fba1c1a6a8fa5c09ec6fcaa6f26`
- Approved head: `2ac4215fa6a69a93b546f53816a7bf5fc2766133`
- Flutter tests: 633/633
- MVP demo: 90%
- MVP vendavel: 68%
- Blocos entregues: 36

### Política permanente de KPIs pós-avaliação humana

1. PRs de feature não devem atualizar arquivos de KPI.
2. PRs de feature devem reportar KPIs propostos apenas no relatório final.
3. KPIs só devem ser atualizados após avaliação humana aprovando a entrega.
4. KPIs só devem ser publicados após merge e gate confirmando sucesso.
5. A publicação de KPIs deve ocorrer em bloco separado documental/KPI, como B-xxxK ou B-xxxF.
6. Se a entrega mexeu em Flutter/mobile, atualizar `mobile/flutter_app/Kpis/*` e refletir em `Kpis/*`.
7. Se a entrega mexeu fora do mobile, atualizar `Kpis/*`.
8. Se a entrega mexeu nos dois, atualizar ambos.
9. Se existir `index.html`, atualizar também o HTML.
10. O bloco de KPI deve preencher PR, merge commit e approved head reais. Campos null bloqueiam o próximo bloco.

### Política de limpeza pós-validação

Todo bloco que executar testes, builds, Flutter, Node, Android, iOS ou geração de artefatos deve limpar os artefatos temporários ao final, sem apagar arquivos rastreados e preservando assets untracked explicitamente permitidos.

### Escopo preservado

- Sem alteração em código funcional Flutter, backend, frontend web, Prisma, migrations, infra, `.env`, lockfiles JS ou Figma.
- Os três PNGs untracked de marca permanecem fora do commit.

## Atualizacao 2026-06-18 - B-107 OS local-only e conflitos

B-107 conecta a criacao local de OS ao sync mobile real. A OS permanece local
com `localId` ate `work_order.create` retornar `work_order_id`; o Flutter grava
o `serverId` e libera as acoes dependentes no replay em duas fases.

O backend reutiliza `WorkOrderService`, RBAC e tenant do ator autenticado. A
idempotencia existente do sync evita duplicata e `already_applied` devolve o
mesmo ID. Nenhuma migration foi necessaria.

Conflitos agora possuem resolucao manual inicial no detalhe da OS, sem descarte
silencioso de dados. Approval real, `evidence_attach` e merge avancado campo a
campo continuam pendentes.

Por politica, esta PR de feature nao altera KPIs. Proposta para avaliacao humana:
37 blocos, MVP demo 92% e MVP vendavel 72%.

Validacao local B-107: Flutter 654/654, B-107 21/21, backend 15/15,
contratos mobile 18/18 e combinado com Core SaaS 21/21.

## Atualizacao 2026-06-18 - B-107K KPIs pos-avaliacao humana

B-107K publica os KPIs oficiais do B-107 apos avaliacao humana, merge da PR
#102 e gate B-107G. A feature PR #102 nao alterou arquivos KPI; os KPIs foram
publicados apenas neste bloco documental separado.

Metadados publicados:

- PR: #102
- Merge commit: `db36fb318adc234e1fcc6bfeaeb17b6260847c3c`
- Approved head: `b3da11d1605af9edb68e5e8f587881fc22115f3f`
- Status: `published_after_human_approval`

KPIs publicados:

- Flutter tests: 654/654
- Backend tests: 15/15
- Mobile backend contracts: 18/18
- Mobile + Core SaaS contracts: 21/21
- Flutter modules: 17/17
- MVP demo: 92%
- MVP vendavel: 72%
- Blocos concluidos: 37

Politica preservada: sem feature nova e sem alteracao em Flutter `lib/`,
Flutter `test/`, backend funcional, frontend web, Prisma, migrations, infra,
env, lockfiles ou Figma.

## Atualizacao 2026-06-19 - B-109 aprovacao operacional real

B-109 implementa o primeiro fluxo real de aprovacao operacional para OS,
checklist e evidencia. A API tenant-scoped lista pendencias, permite aprovacao,
exige motivo na reprovacao e bloqueia segunda decisao com conflito seguro.

O fluxo reaproveita auditoria persistente best-effort, trilha sanitizada em
memoria e notificacoes reais com link para o detalhe da OS. A UI web inclui card
de decisao, estados, solicitante, datas, motivo, feedback seguro e bloqueio por
permissao.

Fallback RBAC temporario: `work_orders:read` para consulta e
`work_orders:update` para decidir. `approval:read` e `approval:decide` ficam
documentados como permissoes futuras.

O mobile nao decide no B-109; apenas tolera `pending_approval`, `approved` e
`rejected` sem expor tenant, token, path ou binario.

Persistencia de approval permanece em memoria para evitar migration. KPIs nao
foram publicados nesta feature PR; proposta: 39 blocos, MVP demo 94% e MVP
vendavel 79%.

## Atualizacao 2026-06-18 - B-108 hardening de evidencias/storage

B-108 endurece o upload mobile de evidencias iniciado no B-104 sem alterar KPIs.
O endpoint `POST /api/v1/mobile/evidence-uploads` preserva multipart, tenant do
ator autenticado e permissoes `work_orders:update`/`field_location:send`, mas
agora passa por scanner testavel e provider local protegido antes de confirmar
`status=stored`.

O backend adiciona `EvidenceStorageProvider`, `LocalProtectedEvidenceStorageProvider`,
`EvidenceScanner`, `NoopEvidenceScanner` e fake de teste. A resposta publica
somente referencia opaca, MIME, tamanho, checksum e status; path fisico, bucket,
storage key, URL publica, token, base64 e conteudo binario permanecem internos.

Auditoria segura B-108 cobre `evidence.upload.accepted`,
`evidence.upload.rejected`, `evidence.upload.scan_failed` e
`evidence.upload.stored` com metadata sanitizada. O Flutter aceita
`mime_type`/`checksum_sha256`, marca `stored` como sincronizado e preserva blob
local em rejeicao, falha de scanner, pending review, rede ou timeout.

Sem Prisma/migrations nesta rodada. Presigned URL/storage externo, DB/Redis para
receipt, antivirus real, download protegido final e retencao definitiva seguem
pendentes.

Por politica, esta PR de feature nao altera KPIs. Proposta para avaliacao humana:
38 blocos, MVP demo 93% e MVP vendavel 76%.

Validacao local B-108: `npm run check`, `npm run lint`, `npm test`,
`npm run build`, contratos mobile 18/18, contratos mobile + Core SaaS 21/21,
`flutter analyze`, B-108 8/8, B-104 9/9, B-107 21/21, B-103 43/43 e syntax
check dos dashboards KPI passaram. `flutter test --reporter compact` ficou em
661/662 por falha no teste KPI B-106 que espera texto em `Kpis/kpis-latest.json`;
arquivos KPI nao foram alterados por regra do B-108.

## Atualizacao 2026-06-18 - B-108K KPIs pos-avaliacao humana

B-108K publica os KPIs oficiais do B-108 apos avaliacao humana, merge da PR
#104 e gate B-108G. A feature PR #104 nao alterou arquivos KPI; os KPIs foram
publicados apenas neste bloco documental separado.

Metadados publicados:

- PR: #104
- Merge commit: `468fcf16c6b42865aecbd45b05f4c37ced0c3068`
- Approved head: `4b221cfdfe3acad9c65214ac5fc7e7892a050331`
- Status: `published_after_human_approval`

KPIs publicados:

- Flutter tests: 662/662
- Backend tests: 15/15
- Mobile backend contracts: 18/18
- Mobile + Core SaaS contracts: 21/21
- Flutter modules: 17/17
- MVP demo: 93%
- MVP vendavel: 76%
- Blocos concluidos: 38

Politica preservada: sem feature nova e sem alteracao em Flutter `lib/`,
Flutter `test/`, backend funcional, frontend web, Prisma, migrations, infra,
env, lockfiles ou Figma.

---

## Atualizacao 2026-07-03 - B-121 Integracao MVP geral (inicio: web lista de OS)

Bloco B-121 (o id B-110 ja estava ocupado por backend-auth-me-active-tenant).
Primeiro incremento da integracao real do MVP. Backend verificado em `src/`: todos
os 27 endpoints MVP existem sob `/api/v1` (unico ausente: `POST
/tenant/checklist-components`, catalogo somente-leitura). Mobile ja esta ~integrado
(auth, bootstrap, checklists render/available, field-location, evidencias B-108,
motor de sync); o web e mock-first e 5 telas ficaram estaticas apos o re-skin de
fidelidade (dashboard, lista/detalhe de OS, aprovacao, nav).

Entregue neste PR: a **Lista de OS web** voltou a consumir dados reais
(`useWorkOrders` -> GET /api/v1/work-orders; mock atras do flag; fallback local) com
KPIs/busca/filtros reais e estados loading/vazio/fallback, sem perder a fidelidade.
Adicionada a **matriz tela x endpoint x status** das 27 telas em
`docs/api-screen-endpoints.md`.

Lacunas remanescentes: religar Dashboard/Detalhe da OS/Aprovacao web e a nav
(`/navigation/menu`); fixes mobile (timeline no detalhe, auto-sync no root, adapter
components/fields, base URL configuravel). Settings web sem backend real (lacuna).

Validacao local B-121: frontend check/build/test:smoke 33/33. KPIs nao alterados.

---

## Atualizacao 2026-07-04 - B-121 (cont.) Dashboard + Detalhe OS + Aprovacao + Nav MVP

Segundo PR do bloco B-121 (a #117 mergeou apenas o incremento 1 / lista de OS).
Branch: `feat/web-b121-dashboard-detail-approval-nav`.

Entregue:
- **Detalhe da OS** real (`useWorkOrderDetail` -> GET /work-orders/:id + /timeline)
  com **Aprovacao operacional** real no proprio detalhe (`approval.service`:
  GET /approvals/pending; POST /approve|/reject; motivo obrigatorio na reprovacao;
  RBAC).
- **Dashboard** composto de dados reais (GET /work-orders + /notifications/unread-count):
  tiles, fila critica, status de campo, eventos e alertas derivados das OS reais.
- **Navegacao MVP-only** via GET /navigation/menu (mock atras do flag): allowlist
  das telas MVP + ocultacao de itens `planned`; some estoque/compras/rotas/relatorios
  do menu; fidelidade preservada.

Lacunas remanescentes: enriquecer Dashboard com /operations/dispatches +
/field-locations/latest; Settings web sem backend real (lacuna, sem criar backend);
fixes mobile (timeline no detalhe, auto-sync no root, adapter components/fields,
base URL configuravel).

Validacao local: frontend check OK, build OK, test:smoke 33/33. KPIs nao alterados (C3).

---

## Atualizacao 2026-07-05 - B-121 (mobile) Hardening cirurgico do Mobile MVP

Branch: feat/mobile-b121-mvp-hardening. Quatro ajustes cirurgicos, sem telas
fora do MVP e sem KPIs:
- Timeline real no detalhe/check-in (GET /work-orders/:id/timeline) com fallback
  local seguro; timeline vazia nao quebra; `_TimelineCard` cacheia o future.
- Auto-sync montado no app root (listener offline->online global), ordem segura
  de replay preservada; coordinator ignora sessao nula.
- Adapter de checklist tolerando `fields` e `components` (orderIndex->order,
  type/componentKey->type); tipo desconhecido -> `unsupported` com mensagem
  "Componente nao suportado nesta versao do app.".
- Base URL por `--dart-define=API_BASE_URL` (default localhost do emulador).

Seguranca: sem token/tenant/paths/base64 no body; conflitos permanecem manuais.
Validacao local: flutter analyze limpo, flutter test 764/764 (10 testes novos).
KPIs nao alterados (C3). Web/backend nao tocados.

---

## Atualizacao 2026-07-05 - B-122 Fidelidade visual ao prototipo aprovado

Branch: `fix/b122-visual-consistency-approved-prototype`. Bloco de design
consistency: o Perfil do operador exibia dados tecnicos crus (modo de
autenticacao, expiracao de token, lista de permissoes, modulos, tenants) —
fora do padrao aprovado. Recriado fiel a `screen-refs/mobile/perfil.png`:
hero com avatar/nome/papel em PT-BR/organizacao, secoes Conta e organizacao,
Aparencia (tema preservado), Seguranca e sessao (sessao/conectividade/ultimo
sync) e Sair. Dado tecnico saiu do Perfil (Diagnostico dev-only permanece o
lugar de suporte).

Auditoria: as 11 telas web MVP + shell ja seguem o padrao aprovado (re-skins
§11 + integracoes B-121; grep de violacoes sem ocorrencias). **Nao existe rota
de Perfil no web MVP** — lacuna documentada, sem criar tela fora das 16
congeladas. Mobile: telas do fluxo de OS seguem Material stock — lacuna
registrada para as proximas fases de fidelidade.

Validacao local: flutter analyze limpo, flutter test 764/764 (b091 realinhado:
rotulo PT-BR obrigatorio, modo de autenticacao proibido no Perfil). Frontend e
backend nao tocados. KPIs nao alterados (C3).

---

## Atualizacao 2026-07-05 - B-124 Dashboard web enriquecido

Branch: `feat/web-b124-dashboard-dispatches-field-locations`. O Dashboard web
(unica lacuna de integracao do MVP web) agora compoe 4 fontes reais em
paralelo: GET /work-orders + GET /operations/dispatches +
GET /field-locations/latest + GET /notifications/unread-count (+
GET /approvals/pending). 8 KPIs derivados dos dados (nunca fixos), fila
critica combinada com ordenacao por criticidade (SLA vencido > prioridade >
operador sem sinal > aprovacao pendente > OS sem operador) e acao contextual
por item, painel de despachos ativos (status desconhecido tolerado), status
de campo real (regra stale de 15 min reutilizada do operations-map.adapter),
alertas acionaveis e eventos derivados das listas carregadas (sem timeline
por OS). Fallback por fonte com rotulos "Dados demonstrativos"/"Fallback
local" e mensagens seguras.

Validacao local: check OK, build OK, test:smoke 44/44 (33 -> 44). Backend e
mobile nao tocados. KPIs nao alterados (C3) — publicacao via B-124K apos
avaliacao humana.

## B-O6R-07b (2026-09-06) — `fix/o6r07b-uploads` — Ω6R-SEC-004 parcialmente superado

Sub-bloco 07b do `B-O6R-07`, o último P1 da pendência-mãe `P-O6R-B07`. Fecha o achado
`Ω6R-SEC-004` ("scanner default sempre clean, MIME vem do cliente, download inline com esse
MIME") como **parcialmente_superado**: dois dos três mecanismos morrem em TODO ambiente, e o
terceiro morre em produção e staging.

Entregue, nas **5 vias de ingresso de bytes** e nas **4 rotas de download**: gate único de
conteúdo (`src/modules/evidence/upload-gate.ts`) com sniff de assinatura in-house (tabela da
`PD-O6R-B07B-MAGIC-BYTES`, offset 0 estrito, ZERO dependência) rodando antes do scanner; marca
de verificação com identidade por INSTÂNCIA (objeto congelado + WeakMap privado, fatos lidos do
registro) — o desenho anterior foi quebrado por execução pelo `critico-adversarial` com um
spread de uma linha; scanner fail-closed por `NODE_ENV` (`production` → `unavailable`), com
`noop` recusado no BOOT em produção; `verification` obrigatória no tipo de entrada dos 3
providers de storage, de modo que chamador sem ela **não compila** e quem burla o compilador
**não grava**; egresso com tipo re-derivado dos BYTES + `attachment` + `nosniff` + CSP
`sandbox allow-downloads` (forma da `PD-O6R-B07B-DISPOSITION`); e guard de prefixo de tenant nos
4 resolvers de download, que fecha **por herança de chamada** o vazamento cross-tenant do
owner-portal, sem tocar `owner-portal/**` nem `impound/**` (ambos proibidos no escopo).

Duas das cinco vias — anexo de checklist e foto de dano — **não tinham scanner nenhum**, nem
Noop. ZERO dependência nova, ZERO migration.

Validação: `npm run check` / `lint` / `build` OK · suíte backend **2936/2938** (`ec=0`, 2 skips
declarados), contra baseline **2815/2817** medido por execução num worktree separado da base
`e55245a` · `npm --prefix frontend run check` e `build` OK · 121 casos novos permanentes ·
vermelho-controle **executado** na base (6/6 asserções invertidas passaram lá) · 7 mutações
registradas. Frontend e mobile **não tocados**. KPIs atualizados no próprio PR (§C3): `2936/2938`,
`blocks_completed` 160 → 161, `mvp_*` intocados.

**Consequência operacional declarada:** a partir do merge, **produção e staging respondem 503 a
todo upload** até existir antivírus real — `P-O6R-B07B-SCANNER-AV-REAL` (ALTA, junta-5) e
`P-O6R-B07B-STAGING-SEM-UPLOAD` (agenda, decisão do dono). O gate da CHECKLIST P1 passa a
depender **só de `B-O6R-06`**.


## 2026-09-07 — B-O6R-06 (`fix/billing-durability`, PR na autoria) — Ω6R-DIN-005 + Ω6R-DIN-007

Os **dois P0** da pendência-mãe `P-O6R-B06` fecham. Ela BLOQUEAVA a trilha CHECKLIST P1 e o cloud billing.

**A unidade faturável passou a commitar com a vistoria.** Antes, a medição rodava fora da transação, em
`.catch(warn)`, com chave derivada do `event.id` — novo a cada emissão. Uma falha entre o commit da run e a
gravação perdia a unidade **para sempre**, porque o replay da `client_run_key` devolve `created:false` e o
serviço nem republicava. Agora o `INSERT` em `cloud_usage_events` roda **dentro** da mesma transação
(`src/modules/cloud-usage/cloud-usage.capture.ts`, `$executeRaw` com **alvo explícito**), com chave derivada
da RUN. É **fail-closed por escolha declarada**: se a medição falha, a vistoria não commita.

**A intenção de faturar voltou ao emissor, por assinatura.** `repository.completeRun` tem três chamadores e só
um fatura. O 5º parâmetro **obrigatório e sem default** `billing: { meterCompletion }` mantém a trilha
divergência→ciência do app de campo em **0 → 0** (medido antes e depois) e faz o **compilador** recusar um
quarto chamador que não declare.

**O resumo de custo soma no banco**, sem o teto de 10.000 que cortava justamente a linha mais recente — e o
segundo defeito, a soma em ponto flutuante, fecha junto (campos aditivos exatos). **A base do rateio** deixou
de ler uma projeção diária que **nenhum job enfileira** e passou a somar a tabela durável por organização, sob
o contexto RLS de cada uma; as três operações sobre a tabela de alocações passaram a rodar sob contexto,
porque sob papel sem `BYPASSRLS` a escrita morria na policy e o `DELETE` apagava zero linhas em silêncio.

Validação: `npm run check` / `lint` / `build` OK · suíte backend **2990/2992** (`ec=0`, 2 skips declarados),
contra baseline **2936/2938** medido por execução num worktree separado da base `fe2748c` ·
`npm --prefix frontend run check` e `build` OK · **54 casos novos** permanentes em 7 arquivos (piso do plano:
≥ 47) + 4 migrados · **18 das 20 mutações** aplicadas, executadas e revertidas, todas vermelhas. Frontend e
mobile **não tocados**. KPIs atualizados no próprio PR (§C3): `blocks_completed` 161 → 162, `mvp_*` intocados,
e o **backfill do #380** pago em 4 lugares com a pré-condição executada.

**O que este bloco NÃO entrega, e por quê:** `scripts/reconcile-checklist-usage.ts`. O crítico mediu que o
ramo `completed` **refaturaria a trilha C que a própria emenda acabou de proteger** — está BLOQUEADO até a
junta decidir o predicado observável (`P-O6R-B06-RECONCILE-BLOQUEADO`).

**Gate da CHECKLIST P1:** por BLOCO, fica satisfeito com este merge. Por ACHADO, **não**: `Ω6R-SEC-002` (P0)
segue `parcialmente_superado`, com residual ABERTO em `P-O6R-SUBRECURSO-OBJECT-SCOPE` (dono `B-O6R-07c`), e a
CHK P1 grava no caminho de criação de OS. Quem abrir o gate precisa tratar esse residual explicitamente.
---

## 2026-09-08 — `B-GOV-ELENCO` (REPROVADO, parou no teto) e `B-GOV-ELENCO-ENXUTO` (#381, mergeado)

**O pedido do dono:** auditar agente a agente e skill a skill, espelhar, deixar o repo organizado.

**`B-GOV-ELENCO` — REPROVADO e PARADO no teto de dois ciclos** (`D-TETO-DOIS-CICLOS`). Ciclo 1: 3×0
(`J-B-GOV-ELENCO.md`). Ciclo 2, fatia A: 2×1 (`J-B-GOV-ELENCO-ciclo2-A.md`). **Não mergeou** — dossiê ao dono
em `agent-orchestration/omega/DOSSIE-B-GOV-ELENCO.md`, com a causa raiz medida e quatro opções com custo.
Insumo preservado em `origin/chore/gov-auditoria-elenco` e `origin/chore/gov-elenco-fatia-b`.

**A causa raiz, medida nos dois ciclos:** o auditor errava **na fronteira da gramática que ele próprio
define**, e cada conserto fechava a classe apontada e abria a vizinha — prefixo de nome → lista de
ferramentas → subconjunto YAML → gramática de link. Consequência de parsear YAML e Markdown com regex.

**Decisão do dono a partir do dossiê:** encolher o auditor ao que regex faz com segurança e trocar
adivinhação por **recusa nomeada na fronteira**; a faxina entra junto; **bloco novo e pequeno, não ciclo 3**.

**`B-GOV-ELENCO-ENXUTO` — PR #381, merge `90d30f8a`, CI verde nos 7 jobs.** Junta **APROVADA 2×1**
(`J-B-GOV-ELENCO-ENXUTO.md`, maioria de 3). O merge ficou **retido por rail do §8.7** (KPI creditava 162
blocos a um bloco reprovado que nunca mergeou); corrigido por agente distinto e **re-verificado por quem
achou**. O `porteiro-pos-merge` revalidou por execução e emitiu `LIBERADO COM RESSALVA`
(`votos/B-GOV-ELENCO-ENXUTO/PORTEIRO-381.md`).

O que entrou: **5 skills que nunca carregaram** passam a carregar (tinham `SKILL.md` um nível fundo, e o
`sync --check` estava verde porque o espelho copiou o defeito) · **15 especialistas de blocos encerrados
aposentados** com registro nominal e revival testado · índice do Codex reconciliado (23 = 23) · backfill do
#380 · **`scripts/audit-agents-skills.mjs`**, guard novo com **default-deny** de escrita e **recusa nomeada**
(não medir é vermelho) · **`D-FALLBACK-MODELO-FABLE-OPUS`**: a escada `Fable → Opus → PARADA`, com o
mapeamento Codex nomeado (Astra ≡ Fable **declarado** pelo dono; Sol como degrau **derivado**).

Validação: auditor `ec=0` no head e `ec=1` contra `fe2748c8` (vê o defeito que corrige) · os dois
`sync-agent-*.mjs --check` `ec=0` · `node --check` · `git diff --check` · 4 suítes de KPI/espelho verdes ·
`blocks_completed` **161 → 162** em `value` e `display`. **Zero arquivo de `src/`, `tests/`, `prisma/`,
`frontend/` ou `mobile/` tocado.**

**O que fica pendente e nomeado:** o **assento permanente da junta** teve o desenho **reprovado** e vive em
`origin/chore/gov-elenco-fatia-b`; o dono decidiu (2026-09-08) reconstruí-lo na forma estreita — **cadeira
descartável que só classifica achado contestado** (`dentro-do-bloco` × `pre-existente`, e se o plano de fato
pediu aquilo), **sem veredito novo e sem poder vinculante**: registra na ata e a cadeira de mérito decide.
As **6 ressalvas do porteiro** viajam para o próximo bloco. **Próxima demanda pelo backlog: `B-O6R-06`**
(Ω6R-DIN-005 e DIN-007), último pré-requisito do gate da CHECKLIST P1.

---

## 2026-09-09 — #382, #383 e #384 registrados a posteriori, e o parecer de regularização que os cobriu

**Por que só agora:** os três mergearam **sem o gate do §C2.8**, e nenhum se registrou aqui. Medido por
presença: `git grep -l "#382|#383|#384" a01fc014 -- agent-orchestration/` → `ec=1` nos três, com controle
positivo `#381` → 4 arquivos. O `status-geral.md` parava na entrada do #381 — escrita **pelo** #382, que não
se registrou. Quem cumprisse o §A4.1 partia de um estado vencido em três PRs.

**O que cada um entregou** (conferido na ref `a01fc014`, não no disco da sessão):

- **#382 (`1b8319f9`)** — parecer do porteiro do #381 e as 6 ressalvas dele fechadas. O backfill de KPI é o
  mais bem justificado da série: `approved_head 81b977f3` escolhido entre quatro candidatos **com o motivo
  escrito e medido** (o blob de `audit-agents-skills.mjs` é o mesmo em `9c0e6ac9`, `81b977f3` e `90d30f8a`,
  logo o código julgado é o que mergeou).
- **#383 (`72fcdcde`)** — **`§A7 · Onde se MEDE — a ref alvo, nunca a árvore da sessão`**
  (`D-MEDIR-NA-REF-ALVO`), mais o item 3.3 no `inspetor-de-terreno-da-junta` (corpo carregado × corpo
  julgado, EOL-neutro). É a regra que nomeia a classe de contaminação que esta rodada mediu **cinco vezes**.
  Espelhado em `AGENTS.md:112`, idêntico EOL-neutro.
- **#384 (`a01fc014`)** — skill `backend-review-ts-prisma` nos dois espelhos (SKILL + checklist + repo-erp).
  Entrou com **zero linha** em `agent-orchestration/` — sem ID de bloco, sem decisão, sem pendência. O
  conteúdo é o mais honesto dos três (cada fato reproduz na ref); o defeito é só o cartório, e fica
  registrado aqui como `B-GOV-SKILL-BACKEND-REVIEW` a posteriori.

**A regularização.** Um `porteiro-pos-merge` novo cobriu os três de uma vez:
`agent-orchestration/omega/juntas/votos/REGULARIZACAO-382-383-384/`. Veredito: **os três LIBERADO COM
RESSALVA; o repositório está DESTRAVADO** para começar bloco novo. Contagens **reexecutadas** dos logs de CI
do run sobre o head do #384 (backend 2936/2938, smoke 1126/1126, flutter 864/864, backend-postgres 225/225
com zero pulos), não copiadas.

**O achado que ninguém tinha visto, e é dele:** `P-GOV-WORKTREES-NAO-IGNORADAS` e
`P-GOV-INSPETOR-33-SEM-NORMA` declaravam fechamento/rebaixamento no **cabeçalho**, mas a **linha canônica**
dizia `ABERTA` e `REBAIXADA` — e a regra do gerador é *"a linha vence o cabeçalho"*. As duas eram contadas
como abertas no balde A, e a contradição era **invisível** porque o detector exige `**FECHADA**` em negrito.
Corrigidas neste bloco, com o motivo escrito em cada uma.

**E a ironia medida:** o próprio porteiro da regularização recebeu um `CLAUDE.md` contaminado com o
`§C7.1-quater` — cláusula que não existe em ref nenhuma — e **só não reprovou os três por construção porque
aplicou o §A7 contra o próprio corpo carregado**. Ele se autodeclara "a quarta instância" da classe que o
#383 tinha declarado fechada. A detecção do #383 funciona; a **prevenção** dele (sessão nascendo de um
worktree que acompanha a `main`) ficou **fora do diff** e não tem dono — reaberta em
`P-GOV-CAMINHO-REPO-SESSAO`, com as três reincidências das últimas 24 h nomeadas.

---

## 2026-09-09/11 — `B-O6R-06`: junta do DELTA **APROVADA 3×0** (PR #385), ata persistida

**O que se julgou:** não o mérito (aprovado 3×0 em `J-B-O6R-06.md`), mas o **delta** — o merge de
`origin/main` com a colisão de `blocks_completed` reconciliada (161 → 162 pelos dois lados → **163**), o
**conserto de isolamento** da suíte `o6r06-cost-summary-sum-db` (janela reservada `2028-02` + escopo por
`importId` + isca + guard, **zero linha de `src/`**) e o registro cobrado pelo porteiro da regularização.

**Como se chegou lá, e por que valeu:** o `inspetor-de-terreno-da-junta` **BLOQUEOU** a primeira convocação
por dois erros do orquestrador — seis identidades **sepultadas** convocadas (as `jurado-06-*`, classes
`votou`/`nomeada-e-preparada`, obituário §3.4) e junta **sem briefing**. O item que produziu o bloqueio
(3.1-bis, "o obituário é fonte primeira") **faltava no corpo carregado do próprio inspetor**; ele aplicou o
item 3.3 a si mesmo, mediu a divergência como aditiva e foi ler o que faltava. Corrigido com seis identidades
novas (`jurado-06d-*`) e `BRIEFING-B-O6R-06-delta.md`; segunda passada: `LIBERADO COM RESSALVA`.

**Placar:** unanimidade de 3 (o bloco toca dinheiro; nenhum lockfile mudou — as três cadeiras mediram a
categoria por conta própria). **12 achados, 2 média, 10 baixa, 0 `bloqueia`**; 6 `dentro-do-bloco`, 6
`pre-existente`, todos com escopo provado por data/origem. `src/` do head julgado é **byte a byte** o que a
junta original aprovou (hash de árvore `461cfa6b` em 7 refs). KPI reproduz **sob a forma que ele declara**
(banco recriado antes de cada execução): `2995/2997`, N=3 idênticos — e `fail 0` **não é herdável** (C2
mediu 1/3 sob contenção de CPU; `P-O6R-SUITES-DB-SEM-TEARDOWN`, emendada).

**Ata:** `agent-orchestration/omega/juntas/J-B-O6R-06-delta.md` · votos e evidências em
`votos/B-O6R-06-delta/` (6 arquivos). Fechados neste PR os itens de registro que a ata atribuiu ao bloco:
marcador §C3.3 nas trilhas carregadas, linha 9 do obituário (17 → 21), duas pendências com `status:` em
negrito (invisível ao gerador), e as pendências "a nomear" abertas com dono
(`P-O6R-LISTCOSTLINEITEMS-SEM-ESCOPO-IMPORT`, `P-O6R-B06-DELTA-RESIDUAIS`).

**A pendência que sai maior do que entrou não é de produto:** três agentes de gate consecutivos (inspetor,
porteiro da regularização e o consolidador da ata) receberam um `CLAUDE.md` que **não existe em ref nenhuma**
(marcadores de `25c0112a`, branch reprovada) e só não erraram porque mediram antes de aplicar —
`P-GOV-CAMINHO-REPO-SESSAO`, decisão nº 1 do dossiê do dono. **Próximo passo:** absorver `#383/#384`
(sem conflito, sem tocar código), bateria completa, CI, merge, §C5, porteiro pós-merge, backfill.

---

## 2026-09-11 — `B-O6R-06` FECHADO na `main` · rodada SAN3: inventário completo e plano até a versão vendável

**`B-O6R-06` mergeado:** PR #385, squash `15ef3fbe` (2026-09-11T08:10:50Z), CI 7/7, `tree(ca5fd19a) ==
tree(15ef3fbe)`. O `porteiro-pos-merge` (Fable) reexecutou a suíte no próprio cluster e reproduziu
**2995/2997** exato; parecer **LIBERADO COM RESSALVA**, com três itens pagos no PR do plano: backfill §C3.5
(`pr 385` · `merge_commit 15ef3fbe` · `approved_head e26eb9e5`; `p0_fechados` 11 → 13), sepultamento das seis
`jurado-06d-*` (obituário §3.5) e a linha `status:` da mãe `P-O6R-B06`, que o gerador do índice não lia. §C5
feito (worktree `b06` removido, branch remota apagada); as 12 cadeiras do bloco saem do diretório vivo
(aposentadoria, rodada 2).

**Inventário SAN3 (8 fatias somente-leitura, medidas em `15ef3fbe`):** as 238 linhas abertas do índice (231
IDs), os 32 achados Ω6R e 140 candidatos a pendência fora do registro. **O registro errava o status de 52 das
231 entradas (22,5%)** — 31 fechadas no código dadas como abertas, 21 parciais sem dizer — **e faltavam 49
pendências reais** (a fatia confirmou 50; uma caiu na reconfirmação). Causa mecânica dos flips: o registro é só-apensar e o gerador do índice lê **só a primeira**
linha de status (medido em bancada: até "RESOLVIDO PARCIAL" sai FECHADA). O PR do plano reescreve as 52 linhas
canônicas (FECHADAS no índice: 72 → 103 contra a base — os 31 flips; as 2 pendências do painel tiveram os dados corrigidos e seguem ABERTAS (PARCIAL) desde o ciclo 2) e registra as 49 ausentes (índice, depois do ciclo 2: 366 cabeçalhos, 103 FECHADAS, 263 ABERTAS, 0 contraditórias).

**Gate da versão vendável: 54 bloqueantes, fechados por 37 blocos, e 6 atos que só o dono pratica** *(v5 — 56 após a opção B do dono, §15 do plano; emenda de 2026-09-17, ressalva A1 do porteiro do #386)* — nenhum
bloco começado. Além dos P0/P1 da auditoria (estoque, despesa, escopo por objeto, antivírus), o inventário trouxe:
perda de dado no app de campo e na web (a OS fabricada quando o backend recusa o create); a baixa de título que
**não existe** pela web; "Minhas OS" listando a organização inteira; entrega do guincho e fluxo Prestador sem
porta; estoque do técnico inventado no código; item lançado depois do 1º faturamento **nunca cobrado**; o menu
Financeiro que some para o papel Financeiro; telas de menu e do console da plataforma com dado inventado; e
nada no repositório que imponha ao runtime um papel de banco sem `BYPASSRLS` (o papel real da produção não foi
medido — é secret do Fly).

**Viabilidade do prazo de 48 h, registrada como o dono mandou:** não cabe. Melhor caso **~120–130 h** de relógio
(4 frentes, cada bloco no tempo do mais rápido já medido, com o porteiro e a reexecução de KPI no caminho
crítico, contadas desde a abertura deste PR); realista **≈ 14 dias com 4 frentes e ≈ 20,5 a 21 com 2** (mediana medida dos blocos grandes: 57 h). Sem redução de escopo: a execução
segue pela ordem de risco, e os atos do dono ficam **dentro** do gate. Plano: `docs/revisoes/SAN3/PLANO_SAN3.md`;
inventário: `docs/revisoes/SAN3/inventario/`. Registrados também: `PD-O6R-B07B-CLAMD-INSTREAM` (54 fontes) e
`D-TRACCAR-HTTP-PRIVADO-AWS` (com o conflito com `D-INFRA-PROVIDER`).

**O crítico adversarial reprovou a 1ª versão do plano** (17 achados, 6 `bloqueia`: objeto incompleto, cinco
caminhos inexistentes, o degrau "G1/G2" que era redução de escopo não declarada, teste impossível, frentes que
não eram disjuntas, E2E que não fechava a pendência). A v3 respondeu item a item (§12 do plano). A rodada 2 — a última — reprovou a v3 com 2 `bloqueia` (dois blocos de
dinheiro cujo conserto colide com decisões registradas, `D-Ω4-C2` (a v4 dizia `D-Ω4-C1` — corrigido no ciclo 2, C3-01) e `D-Ω4-7-NO-TITLE`; e um pré-requisito do
item 9 que tinha sumido) e 7 ajustes; a v4 responde no §13, e os dois conflitos estão registrados em `decisoes.md`.

**Próximo passo:** inspetor de terreno, junta (unanimidade de 3 — o PR fecha por presença pendências de
segurança, permissão e dinheiro), CI, merge, porteiro — e então as quatro frentes do plano.

**Ciclo 2 (2026-09-12):** a junta do plano (ciclo 1) reprovou a v4 por 0×3 — 26 achados, 7 `bloqueia` (C1 `estrategista`, C2 `coordenador-de-acessos`, C3 `validador-mestre`). A correção (v5), planejada pelo orquestrador e aplicada por agente distinto, soma os itens 50–54, os blocos `B-SAN3-25` e `B-SAN3-26` e divide o `B-SAN3-04` em `04a`/`04b` (54 bloqueantes, 37 blocos); corrige para `D-Ω4-C2` a decisão do conflito do faturamento do delta; devolve as duas pendências do painel a ABERTA (PARCIAL); e recalcula a agenda por script (melhor caso ~120–130 h; realista ≈ 14 dias com 4 frentes, ≈ 20,5 a 21 com 2). Índice pelo gerador: 366 cabeçalhos, 103 FECHADAS, 263 ABERTAS. Segue para a junta do ciclo 2.

## 2026-09-12 — PR #386 (plano SAN3) PARADO no teto de dois ciclos · dossiê ao dono

**Junta do ciclo 2 (objeto `ecc32712`): REPROVADO 1 × 2.** C1 `jurado-san3c2-cobertura-de-fluxo` — a cadeira que a
`agente-fabrica` criou para a competência que faltou ao plano — **REPROVADO** com 3 `bloqueia`: a conciliação é
prometida pelo painel e pelo contrato e não tem tela nem bloco; faturar não tem porta para o papel Financeiro nem
depois do `B-SAN3-25` (a aba da OS exige `work_orders:read`, e o `finance` só tem `os.read`); e o teste do `B-SAN3-08`
depende de permissões que nenhum bloco entrega. C2 `guardiao-fail-closed` **REPROVADO** com 2 `bloqueia`: o gate de
módulo do backend (`B-SAN3-18`) não tem enumeração rota → módulo — o guard do plano fica vermelho para entrada nova do
menu e verde para rota ou router novos —, e o `Ω6R-SEC-002` e o item 51 fecham por dono e por piso de teste, não por
escopo provado. C3 `agente-ci-doutor` **APROVADO** (registro, painel e números coerentes; 1 ajuste). Os cinco bloqueios
foram conferidos pelo orquestrador por comando próprio. A agenda do §6 e os números do §9 conferiram (C1).

**`D-TETO-DOIS-CICLOS`: não há ciclo 3.** Dossiê: `agent-orchestration/omega/reprovacoes/DOSSIE-SAN3-plano-parada.md`
— duas perguntas de produto (o `finance` lê OS? o Financeiro monta orçamento?) e quatro opções com custo. O PR segue em
rascunho; nenhum dos 37 blocos começou; o Traccar espera o gate. Registradas as pendências pré-existentes que as
cadeiras nomearam — `P-NAV-MODULOS-NAO-RESOLVIDOS-LIBERA-MENU` (dono `B-SAN3-18`),
`P-RBAC-MATRIZ-X-CATALOGO-QUATRO-CELULAS` (dono `B-SAN3-04a`) e `P-SAN3-INDICE-ITEM-DO-GATE-SO-PELA-HOSPEDEIRA` (dono
`B-REG-GERADOR`) — e duas emendas; índice pelo gerador: 369 cabeçalhos / 358 IDs, 103 FECHADAS, 266 ABERTAS. As duas
identidades novas estão sepultadas (obituário §3.6); a aposentadoria delas espera o merge.

## 2026-09-13 — PR #386: decisão do dono (opção B) aplicada ao plano SAN3

**Decisão do dono (`D-SAN3-PLANO-OPCAO-B`):** caminho B — o plano v5 fica aprovado com os 5 bloqueios da junta do ciclo 2 escritos como condição de entrada; P1 — o `finance` lê OS (`work_orders:read`, pelo `B-SAN3-04a`); P2 — o Financeiro monta orçamento (`customers:read` e `service_catalog:read`, com a `RBAC_MATRIX.md` atualizada no mesmo bloco).

**Aplicado** (plano do orquestrador em `agent-orchestration/omega/planos/SAN3-plano-opcao-B-aplicacao.md`; aplicação por agente distinto, sem commit): §5.6 do plano com as condições CE-G1, CE-G2 e CE-1 a CE-7, marcadas por script na célula de teste de 12 dos 37 blocos; item 16 de 38 para 40 (medido por script), com a `P-NAV-MODULOS-NAO-RESOLVIDOS-LIBERA-MENU`; itens novos 55 (`P-WEB-CONCILIACAO-SEM-TELA`, no `B-SAN3-12` ampliado) e 56 (`P-RBAC-MATRIZ-X-CATALOGO-QUATRO-CELULAS`, no `B-SAN3-04a`); `SAN3-04a` na Dep. do `B-SAN3-25`; duas travas novas no §6 (agenda inalterada, 0 violações por script); a `P-SAN3-INDICE-ITEM-DO-GATE-SO-PELA-HOSPEDEIRA` fora do gate com a condição escrita (§4.3); registro com 1 pendência nova, 11 emendas e 14 ponteiros corrigidos contra o §4.1; painel com "56 bloqueantes em 37 blocos".

Segunda passada (decisões do planejador sobre o relatório do aplicador): item 7 grafado `Ω6R-ARQ-004` (em `P-O6R-B09`); antecessores das travas novas na coluna Dep.; `prisma/seed.ts` na fronteira do `B-SAN3-18` e na trava do §6 (`SAN3-04a` → `SAN3-07` → `SAN3-18`); o critério completo do painel no §4.1 e em emenda nas duas entradas; 4 linhas `dono:` realinhadas ao bloco do §4.1, com o valor antigo preservado; agenda com 0 violações e nenhuma aresta de trava fora da coluna Dep.

Terceira passada (decisões do planejador sobre N1 e N2): a primeira aplicação do §C.7 perdeu o critério `as_of`, apontada pelo aplicador e restaurada — o teste (g) do `B-SAN3-10`, o parágrafo do §4.1 e as emendas das duas entradas do painel dizem agora o mesmo critério, inteiro; e o dono do §4.1 ficou escrito, em emenda só-apensar, nas 32 entradas do gate que não o nomeavam (2 delas em hospedeiras, pelo bullet hospedado), sem reescrever linha de status.

Quarta passada (conferência de aplicação NÃO CONFERE sobre `042e689e` — CONF-01 e CONF-02): a conferência de aplicação (`agente-ci-doutor`, sobre `042e689e`) reprovou a primeira aplicação por enumerar os donos pela coluna de IDs do §4.1 — instrução do planejador — e não pelas entradas do registro que carregam os itens; refeita pela fonte — os achados Ω6R dos itens 1, 2, 11, 19, 24, 27, 30 e 31 ganharam emenda de dono nas hospedeiras que os têm como sujeito (`P-O6R-B03`, `P-O6R-B04`, `P-O6R-B12` e `P-O6R-B07`), e as emendas de dono desta aplicação passaram ao formato que o gerador do índice lê (`**dono:**`): 56 de 56 itens do gate com o bloco do §4.1 nomeado em toda entrada que os tem como sujeito (0 não-OK e 0 avisos na ferramenta do orquestrador); 80 ponteiros do registro para o plano, 0 divergentes; índice pelo gerador: 370 cabeçalhos (359 IDs), 103 FECHADAS, 267 ABERTAS.

**Números:** 56 bloqueantes em 37 blocos e 6 atos do dono; melhor caso e realista inalterados; índice pelo gerador: 370 cabeçalhos / 359 IDs, 103 FECHADAS, 267 ABERTAS. **Conferência de aplicação (`agente-ci-doutor`):** NÃO CONFERE em `042e689e` (CONF-01, `bloqueia`; CONF-02, nota), **CONFERE em `bb3f5925`** — `agent-orchestration/omega/juntas/CONFERENCIA-SAN3-plano-opcao-B.md`.

## 2026-09-17 — `B-SAN3-01` implementado (PR na autoria): a web deixa de fabricar OS quando o backend recusa — `P-008` FECHADA

**Primeiro bloco de execução da rodada SAN3** (frente 3, item 4 do gate — perda de dado). Branch
`fix/web-wo-sem-fallback-fabricado`, base `origin/main@02bd7dab`, plano do `planejador-mestre` (Fable) com a emenda do
orquestrador ((a) `OperationsDispatchesPage.tsx` só para `loadDetail` + X8/X9; (b) o §4.1 do `PLANO_SAN3.md` não muda;
(c) as dívidas do #386 ficam no `B-SAN3-04a`; (d) testes com `tenant_admin`/`manager`). Papéis (§C7.4-bis): quem
achou = inventário SAN3 (fatia C1) e censo do plano; quem planejou = `planejador-mestre`; quem desenvolveu = dev de
identidade nova (a 1ª instância caiu por 429 sem commit; a 2ª refez tudo).

**Entregue.** `work-orders.service.ts` e `dispatches.service.ts` sem `catch`-mock fora de `isMockMode()` (guard G1 por
mutação); `work-orders.state.ts` (reducers puros: vazio ≠ erro ≠ sem permissão ≠ não encontrada ≠ desatualizado);
`work-orders-create.handlers.ts` (`runCreateWorkOrder` — mensagem por `reason`/status, nunca navega sem `id`, digitado
preservado); hooks com `allSettled`/reducer; `WorkOrdersPage` (KPIs "—" no erro, painéis `data-state`), `WorkOrderCreatePage`
(alerta na própria página), `WorkOrderDetailPage` (`WorkOrderDetailView` puro; not-found/forbidden/error/stale; banner
"dados locais" removido), `GeneralInfoTab` (`timelineUnavailable`), `OperationsDispatchesPage.loadDetail` (mantém o item e
avisa). E2E: caso defasado substituído por E1-E3.

**Números (execução real):** smoke **1126 → 1173/1173** (+47, vermelho-controle no head-base: 43 vermelhos no commit A,
0 no B) · backend **2996/2998 reexecutado** pelo orquestrador no head `10eb7049`, banco novo e Redis descartável (0 fail, 2 skipped `RBAC_DB_PARITY`; o dev mediu 2995/2997 antes do caso novo da guarda do painel) · flutter
carregado 864/864 (diff de `mobile/` vazio) · blocos **163 → 164** · `mvp_*` intocados · `check`/`build`/`kpi-freeze
--check`/`git diff --check` verdes.

**Registro.** `P-008` FECHADA (linha de status reescrita, agendamento riscado, emenda com a prova);
`P-SAN3-01-DESPACHO-DETALHE-FABRICADO` FECHADA no mesmo PR; 7 pendências pré-existentes do censo ABERTAS com dono
(`B-SAN3-06a` ×2, `B-SAN3-08` ×2, fila pós-gate ×3) — uma delas achada pelo dev ao ligar o contrato novo
(`P-SAN3-01-DESPACHOS-ALERTA-DADOS-DEMONSTRATIVOS`: o alerta de erro de Despachos se intitula "Dados demonstrativos").
Índice pelo gerador: 378 cabeçalhos / 367 IDs, 105 FECHADAS, 273 ABERTAS.

**Divergências plano × código declaradas pelo dev (para a junta e o orquestrador):** roadmap SAN3 no painel NÃO
inaugurado (emenda (c) × §8.6 do plano); 3 fixtures de `work-orders-row-actions.test.tsx` trocadas (só passavam pelo
`?? mock`; asserções intactas); arquivo novo `StaleDataBanner.tsx` e `WorkOrdersKpiGrid` extraído; `detailError` + aviso
em `OperationsDispatchesPage.tsx`; a 8ª pendência; "Total: 48" do §6.2 é 47.

**Próximo passo:** orquestrador confere e empurra a branch → `inspetor-de-terreno-da-junta` → junta (unanimidade de 3 +
`cognicao-visual`) → CI → squash → §C5 → porteiro. Ao mergear, abre as travas `SAN3-25` (service de OS) e `SAN3-10`
(`tests/e2e/**`).

**Decisões do orquestrador e dívidas do #386 (emenda 2 do comando, 2026-09-17).** As 11 divergências do desenvolvedor
foram decididas na emenda 2: D-1 não aceita e revista depois de medida (o painel não tem segunda trilha no `roadmap`:
a rodada SAN3 entrou pelo gráfico de entregas por rodada, e o acompanhamento do gate virou `P-SAN3-PAINEL-TRILHA-DO-GATE`,
dono `B-SAN3-KPI-TRILHA`); D-10 vira `P-SAN3-01-CREATE-INVALID-DATE-MENSAGEM`; as demais aceitas, com as 5 da 3ª instância. O e2e rastreado está morto desde 2026-07-02 (login
com "Tenant ID", `d5a4ed43`): `P-SAN3-01-E2E-LOGIN-DEFASADO`, dono `B-SAN3-10`; E1–E3 rodaram por cópia avulsa. Este PR,
o primeiro de execução a mergear, paga as dívidas do #386: A2 backfill §C3.5 (`merge_commit 02bd7dab` · `approved_head
764e175d`, na nota da entrada `B-SAN3-01` do history), A3 aposentadoria rodada 3 (as duas `jurado-san3c2-*`), A1 a
manchete dos 54 emendada, e o parecer do porteiro versionado. A4 (log do inspetor fora de worktree) já estava ausente em
2026-09-17. Correção do registro: o contêiner `bsan301-pg` não foi removido pela 2ª instância; segue vivo para a
conferência e a junta, e sai pelo nome depois do merge.

## 2026-09-18 — `B-SAN3-01` ciclo 2 (o ÚLTIMO — `D-TETO-DOIS-CICLOS`): a correção da reprovação 2 × 2, pronta para a junta

**Ciclo 1 REPROVADO 2 × 2** (C3 `cognicao-visual`: painéis fora da ficha do protótipo; C4 `guardiao-fail-closed`: 403 com
duas verdades, guard G1 léxico, status novo caindo no vazio — registro `omega/reprovacoes/R-B-SAN3-01-ciclo1.md`).
Papéis (§C7.4-bis): **acharam** as cadeiras C3/C4 do ciclo 1; **planejou** o `planejador-mestre` (Fable, 2ª instância —
`omega/planos/B-SAN3-01-ciclo2-plano.md`); **desenvolveu** um agente `general-purpose` NOVO (Opus 5), que implementou só o
plano aprovado + a emenda 3 (r) e reportou as divergências. Se a junta do ciclo 2 reprovar, o bloco para e vai dossiê ao dono.

**Entregue (commits sem push sobre `ec8492fd`; o orquestrador confere e empurra).** Commit A `e3db4d62` só testes (15
vermelhos em 67 sobre o código do objeto) → P1 `81025f7e` uma verdade para "sem permissão" (o `forbidden` do resultado
decide antes de `source` e do segundo plano; o estado só carrega `status`) → P2 `9869d54c` enumeração fechada, default
ERRO (`Record` exaustivo de lista e detalhe; `never` no `switch` de `source`; 200 sem lista = erro — emenda 3 (r)) → P3
`a826e927` mock só por alcance (G1 reescrito sobre a AST, escopo enumerado do disco; `work-orders/repository.ts` na forma
positiva; textos que afirmavam a prova léxica corrigidos) → P5 `619fb2b5` a ficha do protótipo num `StatePanel` único
(lista e detalhe; KPIs degradados neutros; CTA "Nova OS" no vazio com gate) → `b00cd82d` divergência D-C2-1 (o vazio fica
no card da tabela). P4 (fiação dos hooks) não pede código: W1/W2 vigiam.

**Números (execução real).** Teste do bloco **47 → 67/67** · smoke **1173 → 1193/1193** · backend **2996/2998
reexecutado** (283 arquivos, fail 0, skipped 2 `RBAC_DB_PARITY`; banco recriado no cluster descartável do dev, Redis
descartável, `DATABASE_URL`/`REDIS_URL` exportadas) · flutter 864 carregado (diff de `mobile/` vazio) · blocos **164
inalterado** (2ª publicação do mesmo bloco, precedente `B-O6R-07a-ciclo2`) · `mvp_*` intocados · E1–E3 da cópia avulsa
3/3 com a base vazia e 3/3 com OS. Tabela de mutação sobre o código corrigido: 26 formas (as 12 dos jurados + 14 novas),
todas restauradas; das 12 dos jurados, 9 vermelhas no teste do bloco, 2 vermelhas só no `tsc` (NS2, SRC2 — runtime
correto) e 1 neutralizada pela própria correção (F403b; o ataque equivalente F403bR fica vermelho).

**Divergências plano × código (para a junta):** D-C2-1 — o §2.5 mandava o vazio sem OS trocar o card inteiro; medido, o
E1 fica vermelho numa base recém-semeada (a busca some com o card) → o vazio vive EMBUTIDO no card
(`P-SAN3-01-C2-DIVERGENCIA-VAZIO-NO-CARD`); a meta "≥ 69 casos" do §5 não fecha com a enumeração do próprio §5 (19 casos
+ L6 = 20 novos → 67); F1 é vermelho no objeto (depende de `listStatusKind`, novo); G2 tem 15 fixtures (8 do plano + 7
formas do mandato da C4); 4 mutações do ciclo 1 foram re-expressas porque o `find` literal sumiu com a correção.

**Registro.** `P-008` ganha a emenda do ciclo 2 e a prova do G1 corrigida; `P-SAN3-01-OS-LEGADO-MORTO` e
`P-SAN3-01-DESPACHOS-ALERTA-DADOS-DEMONSTRATIVOS` reescritas (a 2ª com o defeito inteiro e dono `B-SAN3-06c`); 10 novas —
`-DASHBOARD-DESPACHOS-ERRO-COMO-VAZIO` (`B-SAN3-06c`), `-LOGISTICS-FICCAO-ROTEADA` (emenda nominal ao `B-SAN3-06a`),
`-INVENTARIO-FECHAMENTO-CONTAGEM-FABRICADO` (emenda nominal ao `B-SAN3-15`), `-MOCKMODE-TRES-AUTORIDADES` (`B-SAN3-06b`),
`-NAV-MENU-DEMO-NO-ERRO` e `-STALE-ICONE-COR` (fila pós-gate), `-NOVA-OS-SEM-GATE-NO-BOTAO` (`B-SAN3-10`),
`-BATERIA-TSX-CWD` (orquestrador), `-OS-VAZIO-SEM-ACAO` (nasce FECHADA) e `-C2-DIVERGENCIA-VAZIO-NO-CARD` (a junta
decide); a `P-SAN3-01-LISTA-2XX-MALFORMADO-VIRA-VAZIO` não nasce (emenda 3 (r)). Índice pelo gerador: 391 cabeçalhos /
380 IDs, 106 FECHADAS, 285 ABERTAS.

**Próximo passo:** orquestrador confere e empurra → `inspetor-de-terreno-da-junta` → junta do ciclo 2 (C1
`validador-mestre`, C2 `master-teste-telas-rotas`, C3 `frontend-pixel-master`, C4 `coordenador-de-acessos`; unanimidade
de 4) → CI → squash → §C5 → porteiro. Reprovação = parada + dossiê (`omega/reprovacoes/DOSSIE-B-SAN3-01-parada.md`).
**Ciclo 2 do `B-SAN3-01` — REPROVADO pela C4, teto atingido, e a decisão do dono (2026-09-19).** A junta do ciclo 2 (objeto
`8adaaa31`) teve C1, C2 e C3 APROVADO e a C4 `jurado-san3-01c2-fail-closed-web` REPROVADO, com dois bloqueios dentro do bloco: a
decisão da página não amarrada ao estado (uma linha em `WorkOrdersPage.tsx` faz o 403 virar vazio com KPIs 0, e nada fica vermelho)
e o alcance do guard menor que as próprias raízes (barrel de dois níveis e entidade fabricada inline em arquivo novo nascem
permitidos). Pelo `D-TETO-DOIS-CICLOS`, o bloco parou e foi a dossiê
(`agent-orchestration/omega/reprovacoes/DOSSIE-B-SAN3-01-parada.md`). O dono decidiu a opção B
(`D-SAN3-01-MERGE-COM-BLOCO-DE-GUARDA`): **a correção mergeia** — a perda de dado está fechada e provada (bloco 67/67, smoke
1193/1193, backend 2996/2998, e2e 3/3) — e as duas propriedades viram o bloco **`B-SAN3-01b`**, no gate, bloqueante, com as
pendências `P-SAN3-01B-PAGINA-NAO-AMARRADA-AO-ESTADO`, `P-SAN3-01B-GUARD-ALCANCE-MENOR-QUE-AS-RAIZES` e
`P-SAN3-01B-VIGIA-TEXTUAL-DA-FIACAO`. A fonte Inter, declarada nos tokens e nunca carregada, virou
`P-WEB-FONTE-INTER-NAO-CARREGADA` (dono `B-SAN3-06c`). O `B-SAN3-10` reconta o gate com os dois blocos novos.
## 2026-09-18 — `B-SAN3-04a` na autoria: catálogo, banco e menu convergem à matriz de papéis (itens 13, 14, 15, 38 e 56)

**Papéis (§C7.4-bis):** acharam as juntas do PR #386 e o inventário SAN3; planejou o `planejador-mestre` (Fable, 2ª
instância — a 1ª caiu por limite de sessão); implementaram duas instâncias de dev — a 2ª caiu (queda de sessão e reboot)
com o trabalho vivo e não commitado, e a 3ª (Opus 5) mediu esse trabalho contra o plano passo a passo, reexecutou
todos os vermelhos-controle no head-base `13e3783c` num worktree próprio, corrigiu o que divergia e terminou.

**O que muda para quem usa:** o Financeiro lê OS, clientes e serviços (P1/P2 do dono) e volta a ver Financeiro,
Cobranças e Pagamentos no menu; o auditor entra numa base preparada como a CI sem 403; o Estoque tem rótulo e menu
próprios; o Gestor deixa de responder e dar ciência em vistoria (revogação **nomeada**, que o provisionamento aplica no
próximo deploy do dono). Onde a matriz diz "por escopo" e o backend não aplica o escopo, nada foi concedido: virou
pendência com dono (`D-SAN3-04A-FAIL-CLOSED-POR-ESCOPO`). Sem migração; `RBAC_MATRIX.md` só nas l.38 e l.41.

**Números (execução real, cluster descartável do bloco):** backend **2995/2997 → 3051/3053** (+56 em 4 arquivos novos;
N=3 idênticas; baseline remedida no head-base), smoke **1126 → 1135** (+9), `blocks_completed` 163 → 164. Drills do banco
D1–D5 executados (P-033: 0 → 1 papel global de auditor numa base só-seed, 403 → 200; revogação: 2 removidas, 2ª execução
0). O teste de menu e rotas com as permissões do banco roda o app sob papel NOSUPERUSER NOBYPASSRLS.

**Registro:** 13 pendências abertas, 4 fechadas (`P-Ω4-FINANCE-READ-ORFA`, `P-RBAC-CHECKLIST-DRIFT`,
`P-RBAC-MATRIZ-X-CATALOGO-QUATRO-CELULAS`, `P-RBAC-CATALOG-MATRIZ`) e o bullet `P-033`; índice pelo gerador: 383
cabeçalhos / 372 IDs, 107 FECHADAS, 276 ABERTAS. Oito divergências plano × código declaradas à junta no relatório do dev
(a mais relevante: a edição da l.41 se propaga pelos tópicos "mirror of `service_catalog:*`" da própria matriz —
tarifas, tabelas de valores e cadastros mestres —, e nada disso foi concedido).

**Fora deste PR (emenda do orquestrador, 2026-09-17):** as dívidas do #386 (backfill §C3.5, aposentadoria da rodada 3,
parecer do porteiro, linha dos bloqueantes) — o `B-SAN3-01` mergeia primeiro e as carrega. **Próximo:** inspetor de
terreno, junta com unanimidade de 3 (bloco de permissão) + `coordenador-de-acessos`.

## 2026-09-20 — `B-SAN3-04a` julgado **APROVADO 3 × 0** e pronto para merge (PR #390): rebase, recontagem e as dívidas do #387

**A junta.** Ciclo 1, 2026-09-18, **APROVADO 3 × 0** (`omega/juntas/J-B-SAN3-04a.md`; votos e evidências em
`votos/B-SAN3-04a/`), quórum de **unanimidade de 3** por ser bloco de permissão. Inspetor de terreno
`LIBERADO COM RESSALVA` (R1 obrigatória: o briefing afirmava um rebase que não tinha acontecido — corrigido antes do
disparo). C1 `agente-dba-guardiao` APROVADO (drills D1–D4 verdes, paridade 2/2, snapshot batendo com o §4.1 linha a
linha); C2 `coordenador-de-acessos` (veto) APROVADO; C3 `agente-ci-doutor` APROVADO. O limite de sessão das 16h (HTTP
429) derrubou 16 de 17 agentes das três juntas em curso; os titulares foram relançados às 19h36 e os suplentes que o
workflow acionou sozinho **não** ficam inelegíveis, porque não mediram (`votos/B-SAN3-04a/00-quedas.md`).

**A regra do escopo (§C7.1-ter(a)) pagou o que prometia.** A cadeira de veto trouxe **2 achados `bloqueia`** e
**nenhum reprovou**: os dois são `pre-existente` com evidência de data e de origem — `docs/navigation-matrix.md` sem
commit desde 2026-08-08 e com 33 das 40 células já divergentes na base; e o gate de módulo, que o comando do bloco
exclui por escrito e o `PLANO_SAN3.md` dá ao `B-SAN3-18`. `bloqueia_dentro_do_bloco` = **0** nas três cadeiras. Antes
da regra, o bloco teria sido reprovado por defeito que ele não criou e que o próprio plano o proibia de consertar.

**O pré-merge (hoje).** O ramo foi rebaseado sobre a `main` (`83a3c68c`, com o #387) e **os números foram
reexecutados** (§C3.3): backend **2996/2998 → 3052/3054** e smoke **1193 → 1202**, com Postgres e Redis descartáveis
próprios; `blocks_completed` **164 → 165**, recontado a partir da `main`. Todo conflito foi resolvido por **união** —
inclusive a linha do `test:smoke`, que ficou com os testes dos dois PRs — e o `pendencias-indice.md` foi **regerado
pelo gerador**. O código que a junta julgou **não mudou**, provado nas duas direções por `cmp` de patch (2002 linhas
idênticas de um lado, 3633 do outro). Um guard pegou defeito de verdade no caminho: a primeira passada do `npm test`
deu 1 fail em `kpi-dashboard-charts` porque o rebase deixou o `FROZEN` do painel divergindo do JSON — `kpi-freeze.mjs`
regenerou e a passada final ficou limpa.

**Os dois ajustes que a ata mandou.** (C1-A1) `docs/deployment.md` e o texto do passo do CD em
`deploy-production.yml` diziam que o provisionamento **nunca apaga concessão** — e desde este bloco ele apaga 2, as
nomeadas em `DELIBERATE_REVOCATIONS`. Os dois textos passam a dizer isso, com o `--dry-run` que só relata; nenhuma
mudança de comportamento do workflow. (C2-02) as **7 divergências** que o bloco criou com `docs/navigation-matrix.md`
estão registradas em `controle/decisoes.md` pela §A2, com a célula, o que o documento diz, o que o sistema faz e a
linha da `RBAC_MATRIX.md` que manda.

**As dívidas do #387, pagas aqui** (parecer do porteiro pós-merge, `LIBERADO COM RESSALVA`): **A4** backfill §C3.5 do
#387 nas entradas 158 e 159; **A1** as duas identidades da cadeira C4 do ciclo 2 da web — que votaram e originaram as
três `P-SAN3-01B-*` sem nunca entrar no tree — versionadas nos **dois** espelhos e sepultadas no
`OBITUARIO-IDENTIDADES.md` §3.7 (a aposentadoria fica como dívida do PR seguinte, pelo precedente do #386); **A7** o
registro P6 do ciclo 2 do `B-SAN3-01`, que fechou sem linha de quedas; **A2** os donos de duas pendências que não
tinham o arquivo no §5 do plano.

**Pendências.** Novas: `P-SAN3-04A-NAVIGATION-MATRIX-DEFASADA` (ALTA, 40 células, dono `B-SAN3-06a`) e
`P-AUTH-CLAIMS-SEM-TENANT-ROLE` (MÉDIA, fila pós-gate). Emendadas com a medição da junta:
`P-WEB-GATE-MODULO-INCOMPLETO` (N=8, `B-SAN3-18`), `P-SAN3-04A-PERMISSOES-ORFAS` (efeito do apelido `os.read`, N=4,
`B-SAN3-04b`) e `P-SAN3-01-NOVA-OS-SEM-GATE-NO-BOTAO` (o achado C2-05 é esta pendência, que a junta não podia ver
porque nasceu no #387 — o `finance` entra na lista de papéis afetados). Índice pelo gerador.

## B-SAN3-B1 (PR #391) — o CI passa a existir no SHA que a junta julga, e o GHCR fecha por ramo

**O defeito que o bloco fecha.** O único gatilho de PR do `ci.yml` era `pull_request`, que exige
`refs/pull/N/merge`. PR de bloco **conflita com a `main`** — todo bloco apensa nos mesmos registros de
`agent-orchestration/` —, então o GitHub não produz merge ref e **nenhum run nasce**: os PRs **#388 e #389 foram
julgados por juntas com ZERO check-run no head**. A junta estava votando sobre um objeto que máquina nenhuma
executou.

**O que entrou.** Gatilho `push` em `fix/**`, `feat/**`, `chore/**`, `docs/**` + `workflow_dispatch`, e
`concurrency` por **(workflow, evento, ref)** com `cancel-in-progress`. Agrupar só por `github.ref` **não dedupa**
(em `pull_request` o ref é `refs/pull/N/merge` e em `push` é `refs/heads/<ramo>`); agrupar por SHA **cruzando
eventos** faria um cancelar o outro e deixaria o SHA julgado com check-run `cancelled` — o estado que o bloco
existe para eliminar.

**A correção do GHCR não é acessório — é inseparável.** O passo do CD se chama *"push to GHCR only on main"*, mas a
condição era `github.event_name == 'push'`, que **não olha o ramo**. Com o gatilho novo e sem essa correção, **todo
push de ramo de bloco publicaria `erp-backend:<sha>` e sobrescreveria `:latest`** com código que junta nenhuma
julgou. Os **dois** portões (o `if` do login e o `push:` do build) passam a testar `github.ref ==
'refs/heads/main'`.

**Divergência REPORTADA, não repetida (§A2).** O mandato do bloco dizia que a imagem não julgada "alcançaria
produção". **Medi e o alcance é outro, mais preciso:** `deploy-production.yml` é `workflow_dispatch` puro e deploya
por **SHA explícito**, nunca por `:latest`; `deploy-staging.yml` dispara **só em push para `main`**, logo o gatilho
novo não o alcança; e `:latest` **não é lido por caminho de deploy nenhum** do repositório — só é escrito pelo
`ci.yml`. **Mas** a trava (c) do `deploy-production.yml` (l.117-118) checa apenas que a imagem do SHA **existe**, e
a própria mensagem de erro dela diz *"Garanta que o SHA foi mergeado na main e publicado no GHCR"*: ela **assume
que existir no GHCR implica ter sido mergeado na main**. Publicar por ramo **quebraria essa premissa em silêncio e
esvaziaria uma das três travas de produção** — as outras duas (ata na `main`, staging verde no mesmo SHA) ficam de
pé. Não é "alcança produção direto"; é **uma trava de produção invalidada sem ninguém perceber**, que é motivo
suficiente e verdadeiro.

**Globs conferidos contra o real.** O mandato mandou conferir, não inventar. `git branch -r`: `feature/` tem **78
ramos** — o maior namespace — mas é **convenção morta** desde 2026-06-19 e não está no §8.2; `codex/` parou em
2026-05-26, `test/` em 2026-06-10. Vivos: `chore/` (2026-09-21), `fix/` (2026-09-20), `docs/` (2026-08-29) e
`feat/`, que o §8.2 nomeia. `demo/` ficou **fora de propósito** (ramo de demonstração; junta nenhuma o julga). A
medição ficou escrita em comentário no próprio `ci.yml`, para o próximo não ter de refazê-la.

**Flutter fixado.** `channel: stable` **sem versão** resolvia o que o canal servisse no dia. Medido por execução
própria: `3.47.4` até 2026-09-18T18:37Z, `3.47.5` a partir de 2026-09-19T00:26Z — **a deriva aconteceu dentro
desta rodada**, e foi dela que veio a divergência de `dart format` que deixou o CI vermelho no #388.
`flutter-version: 3.47.5`; subir a versão passa a ser **ato deliberado**.

**Contrato (§C7.1-bis), nos dois espelhos.** `CLAUDE.md` e `AGENTS.md` alterados **no mesmo trabalho**, com texto
idêntico (regra de espelhamento — conferido por `diff` da seção): o checklist fail-closed do
`inspetor-de-terreno-da-junta` passa a exigir que **o objeto da junta seja um SHA com check-runs CONCLUÍDOS**; CI
vermelho é **insumo do voto**, **ausência de CI BLOQUEIA o start**, e `cancelled`/`queued` conta como ausente. Os
dois corpos do agente (`.claude/agents/` e `.agents/agents/`, `git add -f` nos dois) ganham o item **4.3** com o
comando que o prova. `sync-agent-agents.mjs --check` OK, **25 agentes**.

**Fora de escopo, declarado e intocado.** `deploy-production.yml`, `deploy-staging.yml`, `backup-database.yml`,
`uptime-check.yml`; o **job `e2e`** (é do `B-SAN3-10`, autorizado nominalmente só para ele no §10.6 do
`PLANO_SAN3.md`); e **proteção de ramo / check exigido no GitHub**, que é **ato do dono** e segue pergunta aberta
no §10.6. Nenhuma linha de `src/`, `frontend/`, `mobile/`, `tests/` ou `prisma/`.

**Terreno.** Worktree `sanb1` com `npm ci` **próprio** na raiz e no `frontend` (nunca junction — lição de
2026-08-26) e `prisma generate` com `DATABASE_URL` só no ambiente. A base viva (`erp-postgres`, `erp-redis`) **não
recebeu um comando**. O worktree `san300` (`B-SAN3-00`, registro), `b04a`, `b11` e a árvore principal **não foram
tocados** — worktree alheio se reporta, nunca se varre.

**KPI (§C3).** Métricas de trilha **carregadas** com nota explícita (§C3.3) — o PR não toca código de produto nem
teste, provado por `git diff --name-only`. `blocks_completed` **165 → 166**, com a ressalva escrita de que o
`B-SAN3-00` corre em paralelo e também soma um degrau (se mergear antes, a recontagem é deste bloco no pré-merge).
`mvp_*` intocados (§C3.4). `merge_commit`/`approved_head` **`null` na autoria**. Este PR **pagou o backfill §C3.5
do #390** (`merge_commit aadaa6d5…`, `approved_head fbda96b0…`). **[Procedência CORRIGIDA pelo #392, achado A3 do
porteiro pós-merge do #391:** o texto dizia "medidos por `gh pr view` e pela ata"; `gh pr view 390 --json headRefOid`
devolve `a62d04e2…`, que **não** é o valor escrito. A fonte do `approved_head` é a ata `J-B-SAN3-04a.md:5`. Número
certo, citação errada.] **Régua declarada (§C3.5), porque as duas convivem hoje no registro e foi isso que gerou o conflito:** `merge_commit` = o commit de merge na `main` (`gh pr view <n> --json mergeCommit`); `approved_head` = **o objeto que a ata da junta nomeia**, nunca `--json headRefOid`. Onde houver pré-merge, os dois divergem por construção.

**Pendência nova:** `P-SAN3-B1-FLUTTER-CI-X-MAQUINA-DO-DONO` (MÉDIA, dono `B-SAN3-A2`) — o CI parou de derivar, mas
a máquina do dono segue em 3.41.6 / Dart 3.11.4. Índice regerado **pelo gerador**.

**Pós-merge:** o ramo `chore/ci-probe` (sonda S2, commit `27eae4b0`) é apagado — vivia só como evidência até este
bloco mergear.

## B-SAN3-00 (na autoria, 2026-09-21) — o registro para de perder o que a junta precisa ler

Primeiro PR depois do #390, e por isso o que paga as **5 dívidas** que o porteiro pós-merge dele deixou. Bloco de
**registro/governança**: não fecha item do §4.1 do `PLANO_SAN3.md` e **não toca código nem teste** — o diff não traz
um arquivo de `src/`, `tests/`, `frontend/`, `mobile/`, `prisma/`, `scripts/` nem `.github/`.

**O defeito que ele conserta é de MECANISMO.** O `~/.config/git/ignore` do usuário ignora `.claude/` (l.2) e
`.agents/` (l.27) **inteiros**, então corpo de jurado **novo** nunca aparece como `??` e só entra no tree se
alguém lembrar de `git add -f`. Foi assim que a cadeira que **reprovou** o ciclo 2 do `B-SAN3-01` votou sem estar
em commit nenhum (achado **A1** do porteiro do #387) — e isso reincidiria a cada junta. O `.gitignore` do
repositório, que tem precedência sobre o global, passa a reincluir os dois diretórios de agentes e os dois de skill,
excluindo o resto do conteúdo. Provado por **exit code**, nos dois sentidos, com arquivo real: corpo novo e
`SKILL.md` novo aparecem; `worktrees`, `settings.local.json` e `node_modules` seguem ignorados; e **0 arquivo
rastreado hoje** passa a ser ignorado.

**A premissa do mandato caiu, e a queda está registrada (§A2).** O item 1 mandava **versionar 41 corpos** "fora do
tree" — e está **REVOGADO**, com o registro em `controle/decisoes.md` (`REGISTRO-SAN3-00-CORPOS-DE-JURADO`).
Varredura exaustiva sobre toda ref (314 blobs) contra o hash de cada corpo do disco: dos **129** corpos, **80** estão
fora da `main` e **80 de 80** têm blob alcançável — **zero perdido**; **33 dos 41** já foram sepultados e/ou
aposentados por três rodadas escritas, e versioná-los **desfaria** essas decisões; os **8** restantes são as cadeiras
dos blocos **em voo** (#388 e #389), byte-idênticas ao blob da branch que a junta julga. O resíduo das 33 no diretório
vivo da árvore de `demo/investidor` virou `P-SAN3-00-RESIDUO-ELENCO-DEMO-INVESTIDOR` (MÉDIA, não bloqueia), com
**dono a nomear pela junta** — o dev propõe e justifica, e não decide (§C7.4-bis).

**As 5 dívidas do #390.** (1) backfill §C3.5 do #390 na entrada 160 (`aadaa6d5…` / `fbda96b0…` — a autoria
publicara `a62d04e2…`, o **head do PR no merge**; o pré-merge corrigiu para o **objeto que a junta aprovou**,
achado **C1-A2**, e a origem do valor errado é o orquestrador, não o dev); (2)
**aposentadoria rodada 4 EXECUTADA** — as 2 cadeiras `jurado-san3-01c2-*` fora dos dois espelhos, por identificador
de BLOCO, elenco de volta a **0**, `sync-agent-agents --check` verde com 23 agentes, 100.138 bytes removidos do
contexto; (3) **dono real confirmado** nas duas pendências, com a ampliação nominal deixando de ser promessa e virando
**linha do §5** (`auth.adapter.ts` e `docs/navigation-matrix.md` ao `B-SAN3-06a`; `prisma/seed.ts` também para
os 5 papéis legados ao `B-SAN3-07`); (4) **linha do `B-SAN3-01b` no §5**, derivada da decisão do dono e das 4
pendências que lhe pertencem; (5) parecer do porteiro do #390 versionado.

**De quebra:** dois registros que o git tratava como **binário** (1 byte NUL e 1 CR solto) voltaram a ser texto
diffável — `git ls-files --eol` dos `.md` não lista mais nenhum `-text`.

**KPI.** Backend **3052/3054**, smoke **1202/1202** e Flutter **864/864** **CARREGADOS com nota** (§C3.3) — o PR não
exerceu trilha nenhuma, e nenhum número é apresentado como execução dele. `blocks_completed` **165 → 166**.
`mvp_demo`/`mvp_vendavel` **intocados** (§C3.4). Índice de pendências **pelo gerador**: 411 cabeçalhos / 400 IDs,
110 FECHADAS, 301 ABERTAS.

### Pré-merge do `B-SAN3-00` (#392) — a junta aprovou 2 x 1, e as correções que ela exigiu entraram

O **#391 mergeou durante a junta** e o objeto `7822deaf` ficou `CONFLICTING`. O pré-merge rebaseou sobre
`b8cd22df`, resolveu os **8** conflitos de registro e KPI **por união** e **provou que o conteúdo julgado não
mudou**: `.gitignore` e os dois registros que voltaram de binário com **blob idêntico** ao do objeto julgado, as
4 remoções da dívida 2 ainda removidas, e diff **vazio** nos 15 caminhos proibidos.

**Os 2 bloqueios da C1, corrigidos.** A prova de que nenhum arquivo rastreado passou a ser ignorado **trocou de
forma**: a publicada não podia falhar (devolvia `N=0` para os **dois** `.gitignore`); a nova é
`git check-ignore -z --no-index --stdin` sobre **todos** os rastreados, **nas duas pontas** — base **128** →
objeto **3**, `comm -23` = **0 passaram a ser ignorados**, **125 deixaram**. Reproduziu as duas cadeiras **sem
divergência** (128 + os 4 corpos que a dívida 2 remove = 132). E o `approved_head` do #390 passou de `a62d04e2`
(head do PR no merge) para **`fbda96b0`** (o objeto que a ata nomeia), com a **régua escrita** em
`controle/decisoes.md`: onde houver pré-merge, os dois **divergem por construção**.

**Backfill do #391 com a régua declarada, e uma divergência assumida em voz alta.** `merge_commit b8cd22df…` ·
`approved_head` **`3a0ea095…`** — o objeto da ata, **não** o `09dc4345…` que o mandato prescrevia e que é o head
do PR no merge. Publicar o head repetiria, no mesmo PR que o conserta, o defeito que a junta acabou de pegar.

**As 6 dívidas do `porteiro-pos-merge` do #391** entraram todas, inclusive as duas de texto: o comando do
`B-SAN3-B1` tinha **duas linhas se contradizendo sobre o quórum** — e a errada era a normativa —, e três
arquivos creditavam o backfill do #390 a uma medição que devolve o valor **errado**. Os dois pareceres de
porteiro que faltavam (**#390** e **#391**) estão versionados.

**KPI.** `blocks_completed` **166 → 167** (o 165 → 166 da autoria envelheceu com o merge do #391). As 3 trilhas
seguem **carregadas com nota** (§C3.3): o PR continua sem tocar código nem teste. Índice de pendências **pelo
gerador**: **413** cabeçalhos / **402** IDs, **110** FECHADAS, **303** ABERTAS — a pendência nova é
`P-SAN3-00-IGNORE-GLOBAL-POR-NOME-DENTRO-DOS-REINCLUIDOS` (MÉDIA, não bloqueia, **dono a nomear**), medida com a
classe **gerada do arquivo-fonte**: 22 padrões x 4 diretórios = **88 sondas, 86 escondidas**.

## B-GOV-SEM-TETO (PR #394) — o teto de ciclos cai; no ciclo 3 audita-se a máquina — MERGEADO `b3f0af5f` (2026-09-28)

- **Decisão transcrita:** `D-SEM-TETO-AUDITORIA-NO-3` (dono, 2026-09-27) — sem teto de dois ciclos; se o ciclo 3
  reprovar, audita-se a orquestração e a junta antes do ciclo 4, e continua-se. O texto do orquestrador foi medido
  incompleto pelo plano (11 regras vivas, 20 elaborações — 16 não declaradas) e corrigido por emenda de dev de
  identidade nova (V-01…V-06, T-21…T-25, trava do ciclo 4 no item 2.2 do inspetor).
- **Junta:** APROVADO **3 × 0** (maioria de 3) sobre `7ad08690` — 0 bloqueia, 5 ajuste, 21 nota; segunda instância
  das três cadeiras (a primeira caiu com a sessão, sem veredito, nada herdado). Ata `omega/juntas/J-B-GOV-SEM-TETO.md`;
  votos, inspetor e porteiro em `omega/juntas/votos/B-GOV-SEM-TETO/`.
- **Porteiro:** `LIBERADO COM RESSALVA` (R1–R6). R1–R4 pagas pelo PR de registro do #394 (evidência versionada,
  backfill §C3.5 `b3f0af5f`/`7ad08690`, 4 pendências novas, este registro). R5 e R6 são condição das próximas juntas:
  o #393 integra a `main` por merge e o inspetor da junta 3 mede `merge-base --is-ancestor b3f0af5f <objeto>`; o #389
  e o #388 emendam os corpos de jurado que dizem "CICLO 2 — o ÚLTIMO" antes das juntas deles.
- **Abertas, com dono:** `P-GOV-CICLOS-CORPOS-ORFAOS`, `P-GOV-AUDITORIA-MAQUINA-PECAS-ABERTAS`,
  `P-GOV-SEM-TETO-AJUSTES-DA-JUNTA`, `P-GOV-INSPETOR-CICLO-DECLARADO-NAO-DERIVADO`, `P-GOV-PROJECT-MEMORY-TETO-VELHO`
  (dono `B-GOV-CICLOS-RESIDUAIS`); `P-GOV-CORPOS-EM-VOO-COM-TETO-REVOGADO` (donos #389 e #388);
  `P-KPI-NOTAS-CARREGADAS-REGRESSAO-392` (dono #393); `P-CHORE-CLEANUP-DESCE-EM-WORKTREES`.
- **KPI:** `blocks_completed` 168; trilhas de teste carregadas com nota (nenhum código nem teste tocado).

## B-GOV-PAUSA (PR #397) — sob ordem de pausa, o agente grava o estado e para sozinho — MERGEADO `513937b0` (2026-10-01)

- **Decisão transcrita:** `D-PAUSA-GRAVA-E-PARA` (dono, 2026-10-01) — vira a norma **P7** do protocolo de junta
  resiliente (`CLAUDE.md` §C7.7, espelho `AGENTS.md`, fonte `PROTOCOLO-JUNTA-RESILIENTE.md`, linha `[P7]` no modelo de
  mandato, lição no `conhecimento-de-terreno.md` §2.2). Texto do orquestrador medido pelo plano
  (`docs/revisoes/SAN3/B-GOV-PAUSA-plano.md`: 17 elaborações, 7 achados dentro do bloco) e emendado por dev de
  identidade nova (`dev-pausa-emenda`): S-01, S-02, S-03, S-04, S-05, S-07 e S-11, declarados como T-18…T-24 em
  `controle/decisoes.md`.
- **Junta:** APROVADO **3 × 0** (maioria de 3, sem crítico) sobre `67c2c280` — 0 bloqueia, 2 ajuste (C1-A1, C1-A3), 7
  nota; primeira junta sob a P7 (nenhuma PAUSA recebida, nenhuma queda). Ata `omega/juntas/J-B-GOV-PAUSA.md`; votos,
  inspetor e porteiros em `omega/juntas/votos/B-GOV-PAUSA/`.
- **Porteiro do #397:** `LIBERADO COM RESSALVA` — dívidas pagas pelo registro **#398** (`5bcdcc58`): backfill §C3.5
  (`merge_commit 513937b0`, `approved_head 67c2c280` lido da ata), as duas pendências dos ajustes da C1 e uma errata
  pós-merge no corpo do PR. **Porteiro do #398:** `LIBERADO COM RESSALVA` — esta trilha defasada e a razão declarada
  para não rodar a limpeza padrão (ver `codex/log-execucao.md`), pagas pelo registro do #398.
- **Abertas, com dono:** `P-GOV-OBITUARIO-SEMTETO` (pré-existente), `P-GOV-PAUSA-ESCADA-C76BIS` (nota S-10),
  `P-GOV-PAUSA-ELABORACOES-DO-TRANSCRITOR` (C1-A1) e `P-GOV-PAUSA-CASO-SEM-FONTE` (C1-A3; a fonte do caso foi versionada
  em `votos/B-GOV-PAUSA/00-caso-dev-t4-trilha.md`) — dono `B-GOV-CICLOS-RESIDUAIS` nas três últimas. Índice pelo
  gerador depois do #398: **425** cabeçalhos / **414** IDs, **111** FECHADAS, **314** ABERTAS.
- **KPI:** `blocks_completed` 168 → 169 (recontado contra a `origin/main` `5b6e1036`); trilhas de teste carregadas com
  nota (nenhum código nem teste tocado); `pr 397`, e o backfill de `merge_commit`/`approved_head` pago pelo #398.

## B-SAN3-01b (PR #402) — a web guarda por alcance e pelo estado da página — MERGEADO `3e40a256` (2026-10-02)

- **Junta 1:** APROVADO **3 × 0** sobre `cdf370dc` (unanimidade de 3: permissão e perda de dado). C1 `guardiao-fail-closed`
  1 ajuste e 1 nota; C2 `jurado-san3-01b-c2-cadeia-de-acesso` (identidade nova, escrita pela `agente-fabrica`) 3 notas; C3
  `cognicao-visual` 1 nota; 0 bloqueia. Ata `omega/juntas/J-B-SAN3-01b.md`; votos, pareceres e quedas em
  `omega/juntas/votos/B-SAN3-01b/`.
- **Inspetor de terreno:** 1ª passada `BLOQUEADO` (o `coordenador-de-acessos` achou o C2-05, que o bloco fecha); 2ª passada
  `LIBERADO COM RESSALVA` depois da C2 nova versionada nos dois espelhos. Duas quedas do inspetor por limite de sessão da
  conta, retomadas como a mesma instância.
- **Merge:** squash fixado no head `1483a6f7` (o PR era rascunho da nuvem e foi marcado pronto antes); árvore do merge igual
  à do head; estado `MERGED` lido antes de limpar.
- **Porteiro do #402:** `LIBERADO COM RESSALVA` — dívidas pagas por este registro: backfill §C3.5 (`pr 402`,
  `merge_commit 3e40a256…`, `approved_head cdf370dc…` lido da ata) e quatro pendências com dono a partir das notas da
  junta (`P-SAN3-01B-MOCK-POR-CONVENCAO-DE-NOME`, `P-SAN3-01B-PROVA-DO-GATE-EXTENSIONAL`,
  `P-SAN3-01B-DASHBOARD-NOVA-OS-SEM-GATE`, `P-SAN3-01B-CABECALHO-OS-DIVERGE-DA-REFERENCIA`). Índice pelo gerador: **432**
  cabeçalhos / **421** IDs, **115** FECHADAS, **317** ABERTAS. Ressalva para os próximos alvos: o #401 e o ciclo 4 do
  #393 integram esta `main` e recontam o KPI antes do inspetor novo de cada um (171 e 172 na ordem de merge).
- **KPI:** `blocks_completed` 169 → 170; `frontend_smoke_tests` 1214/1214 por execução real; backend e Flutter carregados
  com nota.
- **Limpeza §C5:** worktrees do PR e das cadeiras removidos pelo nome com 0 processo vivo; ramo apagado no local e no
  remoto depois de provar árvores iguais; `remote prune`; `main` local avançada; nenhum artefato de build nem ramo local
  mergeado a remover na árvore principal. O `scripts/post-merge-cleanup.sh` não rodou porque desce nos worktrees de outras
  sessões (`P-CHORE-CLEANUP-DESCE-EM-WORKTREES`).

## Registro do #403 (registro puro) — as quatro ressalvas do porteiro do #403 (2026-10-03)

- **Porteiro do #403:** `LIBERADO COM RESSALVA` (parecer em `omega/juntas/votos/B-SAN3-01b/PORTEIRO-403.md`). Pagas aqui:
  (1) o parecer do porteiro do #399, que só existia no ramo `docs/registro-399`, versionado byte a byte; (2) a
  `backfill_note` do B-SAN3-01b nos dois JSON de KPI corrigida — a árvore do merge é a do head final do PR, `1483a6f7`,
  que é o head aprovado `cdf370dc` mais a ata e os votos, e não a do head aprovado; (3) dono atribuído às duas pendências
  que estavam como "proposto" (`P-SAN3-01B-MOCK-POR-CONVENCAO-DE-NOME` → `B-SAN3-06c`;
  `P-SAN3-01B-PROVA-DO-GATE-EXTENSIONAL` → `B-SAN3-06a`); (4) as seções do #397 e do #402 no `kpis-history.md` deixam de
  dizer "na autoria".
- **Ressalva não paga, declarada:** a escolha da referência do cabeçalho da lista de OS
  (`P-SAN3-01B-CABECALHO-OS-DIVERGE-DA-REFERENCIA`) é decisão do dono e foi levada a ele em 2026-10-03. Não entra em
  `controle/decisoes.md`, que só registra decisões tomadas.
- **Descompasso declarado:** o porteiro do #403 pediu este registro antes do inspetor novo do #401 e do #393. O inspetor
  do #401 rodou antes de o parecer chegar; a ata do #401 registra isso.

## B-SAN3-05 — papel de runtime sem bypass — PR #405 EM RASCUNHO (2026-10-04)

- **Identidade:** `dev-b-san3-05-sucessor-2`, GPT-5.6 Sol por substituição expressa do dono; mandato EOL-neutro `552d24b6ef32b69d0f61979c78285355`.
- **Entrega:** papel de runtime separado do migrador; procedimento fail-closed; trava no boot de produção; leituras e escritas de plataforma preservadas sob `NOSUPERUSER NOBYPASSRLS`; gerador e ratchet semântico; documentação e seis pendências com dono.
- **Validação:** A1–A24 vermelhos por mutação; lotes 134/134, 42/42, 19/19 e 88/88; suíte integral 3124 testes, 2 skips e um timeout de carga contado em dois níveis, re-medido em série 8/8; build/check/lint verdes. PostgreSQL 16.14 descartável próprio, 115 tabelas / 106 FORCE, sem resíduos `s305_%`.
- **KPI:** backend 3122/3124 por execução real com re-medição declarada; frontend 1214/1214 e Flutter 864/864 carregados; blocos 170 → 171; `mvp_*` intocados. `pr=405`; `merge_commit`/`approved_head` nulos na autoria.
- **Relatório:** `agent-orchestration/omega/juntas/votos/B-SAN3-05/DEV-relatorio.md`.
- **Fechamento local:** PR #405 em rascunho; cluster descartável e temporários `s05-*` removidos; 0 worker/teste vivo. O worktree é removido após o último push.
- **Correção CI (2026-10-04):** T8d deixou de depender da regra `host replication` do `pg_hba`: cria/remove slot físico com REPLICATION e recebe 42501 após NOREPLICATION. Arquivo 8/8; backend final 291 arquivos, 3122/3124, 0 falhas, 2 skips.
## Atualização 2026-10-01 — B-SAN3-11: em execução (branch fix/dossie-versao-da-vistoria)

**Bloco em branch**, não mergeado. Fecha `P-CHK-DOSSIE-VERSAO-NA-UI` (item 8 do gate vendável).

- **E1–E3**: tipo +3 campos, adapter +3 campos, painel três estados ✓
- **E4**: guard CE-G1 (`scripts/san3-11-dossie-vistoria-censo.mjs`) ✓
- **E5**: 16 testes novos `patios-dossie-versao.smoke.test.tsx` ✓
- **E6**: KPIs atualizados (169 blocos, 1218/1218 smoke) ✓
- **Bateria**: `check` ✓ · `test:smoke` 1218/1218 ✓ · `build` ✓ · guard exit 0 ✓ · `diff --check` ✓
- **Novas pendências**: P-SAN3-11-VIGENTE-NAO-VINCULADA, P-SAN3-11-ORDEM-DO-REPOSITORIO-INDEFINIDA (ambas não-bloqueantes)

Próximo: push do branch → PR → junta.
- **2026-10-02 — ERRATA 1 + 1-bis aplicadas** (inspetor da junta 1 BLOQUEOU por T13/T14 vermelhos em Windows/CRLF): T13/T14 sem relógio e sem dependência de EOL; KPI recontado contra a main `4ab9d232` (170 blocos, 1218/1218, `pr 401`); `P-CHK-DOSSIE-VERSAO-NA-UI` lida como FECHADA pelo gerador; bateria verde nos dois terrenos. Próximo: CI no head novo → mandatos regenerados (HC=H0) → inspetor novo → junta 1.
- **2026-10-02 — integração pós-#402:** a main andou (`3e40a256`, B-SAN3-01b); merge no ramo com a linha `test:smoke` pela união dos dois acréscimos; KPI recontado (171 blocos, 1230/1230 por execução real); backfill do #402 pendente (não pago aqui). Próximo: CI no head novo → mandatos HC=H0 → inspetor → junta 1.
- **2026-10-03 — ciclo 2 (§16/§16-bis):** links com afordância que não navegam, adapter fail-closed, gerador v2, 16 → 24 testes, pendências com dono; main `b404815c` integrada; KPI 171 blocos e 1238/1238 (dois terrenos); empurrado em `070b9a03` + este registro. Próximo: CI no head, mandatos regenerados (HC = H0), inspetor novo e junta do ciclo 2 (3 cadeiras novas, unanimidade).
- **2026-10-05 — ciclo 3 (§17):** C2c2-F1 (censo P-L3 pelo checker; L3/L4 vazios vermelhos) e C2c2-F2 (recusa contratual limpa as vistorias; falha operacional preserva) corrigidos com testes antes do código (T23–T26, 24 → 28) e mutações vermelhas nos dois terrenos; `Kpis/*` devolvido à main (KPI congelado). Próximo (regra (1) do `D-GOV-PROPORCIONAL`): um revisor independente + CI verde no head empurrado do ramo, sem nova junta.

## PAUSA 2026-10-03 18:25Z — ordem do dono (P7, `D-PAUSA-GRAVA-E-PARA`)

Ordem do dono: *"o codex parou e só volta às 22:00, por isso vamos pausar as atividades, só assim o pc é reiniciado"*.
Decisões do dono no dia, a registrar em `decisoes.md` no próximo PR de registro: Fable só em bloco de dinheiro (manhã),
depois **Fable suspenso até o reinício do limite semanal**; **Codex habilitado** neste projeto, rodado pelo orquestrador
por `codex exec` em janela visível; **padrão do Codex = GPT-5.6 Sol**, GPT-6 Astra só em demanda com dinheiro; a nuvem
foi **encerrada** (B-SAN3-05 saiu dela no commit `6edf21ee`). Cópia dos artefatos da sessão (fora do `%TEMP%`):
`~/erp-pausa-2026-10-03/`.

| frente | onde parou | retomada |
|---|---|---|
| **#393** B-GOV-MANDATO, ciclo 4, junta 4 (objeto `371b09b2`, CI 14/14) | C1⁗ **REPROVADO** (C1d-01 `bloqueia`: SHA fabricado depois de `:` sai PRE-VOO OK); C3⁗ **APROVADO** (0 bloqueia); C2⁗ (Opus) recebeu PAUSA no meio do voto | relançar a C2⁗ — mesma identidade, P3 sobre a seção `## PAUSA` do `VOTO-393-J4-C2.md`; maioria de 3: o voto dela decide. Depois: ata (esqueleto `ata-c4-esqueleto.md`), quedas (`quedas-pendentes-393.md` já no ramo) e merge ou ciclo 5 |
| **#401** B-SAN3-11, ciclo 2, junta 2 (head `3ec6f52b`, CI 14/14) | inspetor (Codex, sessão `01a102b0-…`) caiu por limite de uso às 18:14Z no baseline (parecer até 18:11Z); worktrees `w-insp401c`/`w-insp401clf` de pé | `run-codex-resume.ps1` com `resume-insp401c2.txt`, GPT-5.6 Sol; depois versionar o parecer e as 3 cadeiras (Codex, Sol, ≤2 por vez) |
| **B-SAN3-05** (ramo `fix/runtime-role-sem-bypass` @ `b7773898`, sem PR) | dev sucessor-2 (Codex, sessão `01a102bc-…`) caiu às 18:14Z; 3 commits empurrados; worktree `w-s05d` limpo; cluster `san3-05-s2-pg` (55405) | `run-codex-resume.ps1` com `resume-dev-s05.txt`, GPT-5.6 Sol; o dev abre o PR em rascunho no fim |
| **#404** (registro) | porteiro (Codex) **LIBERADO COM RESSALVA** (R404-1 a R404-4; R404-4 = disco < 10 GB) | versionar `PORTEIRO-404.md` neste ramo, com as ressalvas no registro |
| **#400** B-SAN3-09 | parado (inspetor e junta pendentes) | depois do #401 |
| **#389**, **#388** | parados | erratas dos corpos dos jurados e integração da `main` |
| **B-SAN3-06b** | plano e mandato prontos para dev no Codex | quando houver cota |

**Disco:** ~6,1 GB livres; limpeza profunda (`DEEP_CLEAN=1`) só com as juntas paradas — esta pausa é a janela.
**Incidentes do dia, declarados:** `core.autocrlf=false` na config comum 05:46Z–11:20Z (consertado); um `git merge`
meu rodou na árvore principal por `cd` falho (no-op, conferido pelo reflog); 4 quedas do Claude por limite de sessão e 2
do Codex por limite de uso.
- **18:30Z — terreno da C2⁗ do #393:** a cadeira gravou `## PAUSA 2026-10-03T18:25:23Z` no `VOTO-393-J4-C2.md` (voto ainda não
  emitido; feitos os itens 0–6 com comando e saída; achados em apuração: C2d-01, C2d-02). Os jobs locais dela (fila de
  guards das viáveis, drills de controle, H4, C3-OLD — ~40 processos) foram **parados pelo orquestrador**, filtrados pelo
  caminho `j4c2`/`w-j4c2`, porque o reinício do PC os mataria no meio de qualquer forma; a retomada re-executa os itens
  que estavam em voo (P3). Cópia de `scratchpad/j4c2` e do voto em `~/erp-pausa-2026-10-03/`. Nenhum agente
  vivo; nenhuma sessão do Codex viva; o relançamento agendado do Codex foi cancelado.

## RETOMADA 2026-10-03 22:25Z → 2026-10-04 — depois da PAUSA

- Limites resetados; Fable e Astra suspensos; Codex em `gpt-5.6-sol`; Claude em Opus só nas janelas sem Codex, uma tarefa
  por vez (`decisoes.md`, decisões de 03 e 04/10). A cota do Codex medida: janelas de 35–45 min a cada ~4h30.
- **#393** — junta 4 **REPROVADA 2×1** (C1d-01, C2d-02); ciclo 5 aberto: §16, §16-bis, §16-ter, corpos da junta 5, T5, T5b,
  S5a (`d07814b0`, 369/369 e 45/45); matriz E4 do ciclo 5 rodando pelo orquestrador.
- **#401** — junta 2 **REPROVADA** (veto da C2′: C2c2-F1, C2c2-F2); ciclo 3 aberto (planejador no Codex).
- **#405** — B-SAN3-05 em rascunho (head `e3cb269d`); CI `backend` vermelho no T8d (depende do `pg_hba` do ambiente); de volta
  ao dev no Codex.
- **#404** — porteiro LIBERADO COM RESSALVA; este PR versiona o parecer e trata a R404-1 (títulos do `kpis-history.md`) e a
  R404-3 (estado da decisão do cabeçalho em `decisoes.md`). A R404-2 (aceite dos planejadores para os donos de duas
  pendências) e a R404-4 (disco: 8–9 GB livres; limpeza profunda feita em parte) seguem abertas.

## 2026-10-04 — D-GOV-PROPORCIONAL

O dono aprovou a governança proporcional (§C7 item 8): junta completa só onde há dinheiro, segurança, permissão ou perda
de dado; teto de 2 ciclos; #393 congelado (a matriz de mutantes do ciclo 5 foi parada pelo orquestrador); Traccar depois
de sanar o que está em andamento; KPI congelado. #400 e #405 seguem com junta completa; #401 passa a um revisor + CI.

## 2026-10-08 — retomada depois da queda de energia

- **Medido na retomada (13:54Z):** `main` 749a5cf8 = `origin/main`; PRs #405, #400, #393 com head = remoto e check-runs
  verdes; nenhum `index.lock`; o único trabalho não commitado era o rascunho de 31 linhas do plano do ciclo 2 do #405
  (cópia em `~/erp-pausa-2026-10-03/`). Docker religado; `erp-postgres`/`erp-redis` (base viva) seguem
  desligados desde a queda — não são alvo de nada.
- **Decisões do dono** (em `controle/decisoes.md`): `D-OS-CABECALHO-PADRONIZADO` (opção C), `D-393-ESTACIONADO`,
  `D-FABLE-ASTRA-SO-DINHEIRO`, `D-CODEX-DISPONIVEL`.
- **Em voo (Codex, `gpt-5.6-sol`, janelas visíveis):** dev do ciclo 2 do #400 (§15 do plano, em `w-nuv09`) e planejador
  do ciclo 2 do #405 (em `w-o05`). Depois: cadeiras novas e junta 2 dos dois; plano e dev do `B-OS-FILTRAR-EXPORTAR`;
  porteiro do #401.

## B-SAN3-09 — bootstrap do 1º admin de plataforma — EM ANDAMENTO (2026-10-01, branch `feat/bootstrap-platform-admin`)

- **O que foi entregue:**
  - **E1** `scripts/bootstrap-platform-admin.ts` — 417 linhas, md5 `a5f5383dfbbabde9a63205bd40f64782`, `tsc --noEmit --strict` limpo. Script idempotente: trava `pg_advisory_xact_lock(20260909n)`, guard `ALLOW_PROD_BOOTSTRAP` strict-bool, senha nunca via argv, 8 passos com `setTenantRlsContext`, CE-G1 import allowlist.
  - **E2** `tests/san3-09-bootstrap-platform-admin.test.ts` — T1.1–T1.8, 23/23 pass. Doc-guard T1.8 verde após E4.
  - **E3** `tests/san3-09-bootstrap-platform-admin-db.test.ts` — T2.1–T2.10, 11/11 pass, banco de drill descartável (porta 54332). Papéis efêmeros NOSUPERUSER NOBYPASSRLS; RLS com GUC verificado; idempotência e concorrência.
  - **E4** `docs/deployment.md` Runbook B (linhas 169-185) — `ALLOW_PROD_BOOTSTRAP`, `--dry-run`, `--password-stdin`, `PRODUCTION_OPT_IN_MISSING`, `B-O6R-01`.
  - **E5** KPI + comando + pendências + este registro (2026-10-01T01:30Z–02:30Z aprox.).
- **Junta:** aguardando (`feat/bootstrap-platform-admin`, 10 commits à frente de `origin/main`).
- **KPI:** `blocks_completed` **168 → 169**; `backend_tests` **3052/3054 → 3080/3088** (reexecução real; +34 casos); smoke e Flutter carregados (§C3.3).
- **Pendências abertas:** `P-SAN3-09-ORG-PLATAFORMA-NO-CONSOLE`, `P-SAN3-09-ENV-EXAMPLE-BOOTSTRAP`, `P-SAN3-09-SCRIPTS-FORA-DO-TSCONFIG`.
- **P-SAN-PROD-BOOTSTRAP:** em andamento — script entregue; fecha somente com a execução em produção, ato do dono (§11 Ato 1); nem CI nem porteiro a fecham.

## 2026-10-08 (noite) — #400 e #409 mergeados; #405 em desenvolvimento

- **Mergeados:** #400 (`B-SAN3-09`, 1º admin de plataforma; junta 2 APROVADO 3×0; squash `026ff7b8`; porteiro LIBERADO COM
  RESSALVA) e #409 (`B-OS-FILTRAR-EXPORTAR`; revisor independente APROVADO; squash `fea93281`; porteiro LIBERADO COM RESSALVA).
- **#405 (`B-SAN3-05`):** plano do ciclo 2 completo; dev do ciclo 2 no Codex (`gpt-5.6-sol`), com duas paradas obrigatórias
  resolvidas (errata 1 do orquestrador e errata 2 por decisão do dono, `D-405-D4-NOME-DE-PAPEL`); retomada agendada para
  22:08 BRT depois do limite de uso do Codex.
- **Estacionados:** #388, #389, #393. **Traccar:** plano só depois do merge do #405 (`D-TRACCAR-PLANO-APOS-405`).
- **Disco:** ~12 GB livres; limpeza profunda antes da trilha do Traccar (ressalvas dos porteiros).
## B-SAN3-05 — ciclo 3 de desenvolvimento (2026-10-09)

- **Identidade:** `dev-ciclo3-b-san3-05`, Codex GPT-5.6 Sol, substituição declarada (§C7.6-bis); não achou, não planejou e não votou.
- **Escopo entregue:** A2/A3 — via `view` transitiva para `SELECT/INSERT/UPDATE/DELETE`, dono `rolsuper`/`rolbypassrls` em qualquer nó e matview como escape; T8e/T8f/T14d; documentação operacional.
- **Prova:** guarda DB 3 × 12/12; regressões 12/12 + 35/35 + 13/13 + 5/5; mutações M-D2a…e × trava/script = 10/10 vermelhas pelo comportamento; B7 mínima sem sentinela; suíte integral válida 3133/3135, 0 falhas, 2 skips; build/check/lint verdes.
- **Terreno:** `dev05c3-pg`, `dev05c3-node`, `dev05c3-redis` em rede própria, sem portas no host; `erp-postgres`/`erp-redis` não foram alvo.
- **Registro:** nove pendências novas e dois sub-itens; `P-SAN3-05-REGRA-EM-TABELA` permanece fora do ciclo 3, dona `B-SAN3-10`; KPI congelado e sem diff.
- **Próximo:** head final empurrado → check-runs concluídos/verdes → inspetor e junta 3; sem abrir/fechar/mergear PR pelo dev.

## B-SAN3-05 — ciclo 4 de desenvolvimento (2026-10-09)

- **Identidade:** `dev-ciclo4-b-san3-05`, Claude Opus 5.5, substituição declarada (§C7.6-bis); não achou, não planejou e não votou.
- **Escopo entregue:** `D-405-PROIBIR-VIEWS` — a trava `RUNTIME_ROLE_GUARD_SQL` e o MODO 6 recusam se existir qualquer view/matview cuja árvore alcance tabela FORCE, sem olhar dono nem privilégio (sai o `view_escape`); `docs/deployment.md` com a regra operacional; T8c/T8d/T8e/T8f/T14d reescritos (casos COL/COM/MAT/CTL); ratchet do arquivo de guarda 82 → 72.
- **Prova:** vermelho-controle no objeto (T8d, T8e·COL, T8f, T14d·COL); guard-db 3 × 12/12 e sem psql fail-closed; bootstrap 12 · acessos 35 · leituras 13 · catalog-guard 5; mutações M4a/M4b/M4c × trava/script = 6/6 vermelhas pelo caso; B7 mínima sem sentinela; suíte integral 3135 · 3133 pass · 0 fail · 2 skips; check/lint/build verdes.
- **Terreno:** `dev05c4-pg`, `dev05c4-node`, `dev05c4-redis` em rede própria, sem portas no host; `erp-postgres`/`erp-redis` não foram alvo. KPI congelado e sem diff.
- **Relatório:** `agent-orchestration/omega/juntas/votos/B-SAN3-05/ciclo4/DEV-relatorio.md`. **Próximo:** check-runs do head concluídos/verdes → inspetor e junta 4; sem abrir/fechar/mergear PR pelo dev.

## B-SAN3-05 — junta 4 APROVADA (2026-10-09)

- **Veredito:** APROVADO 3 × 0 (C1 `jurado-san305-c4-catalogo-de-views`, C2 `jurado-san305-c4-credencial-arnes-escopo`, C3 `jurado-san305-c4-boot-e-suite`; Opus 5.5 por substituição declarada). **approved_head:** `84831ad9`. Ata: `agent-orchestration/omega/juntas/J-B-SAN3-05.md` § Ciclo 4.
- **Depois do voto:** `main` `a9bbde38` integrada por merge (só registro em conflito, união main→ramo; índice regenerado); delta de produto contra a `main` idêntico ao aprovado (patch-id).
- **Pendências novas (não graves):** `P-SAN3-05-VIEW-SOBRE-FUNCAO-INVOKER` (B-SAN3-10), `P-SAN3-05-SUITE-SEM-FORMAS-F1-F3` (B-SAN3-05T), `P-SAN3-05-T15-TETO-DE-RELOGIO` (B-ARNES-2), `P-SAN3-05-MENSAGEM-DA-RECUSA` (a nomear).
- **Próximo:** CI do head novo → `gh pr ready 405` → squash merge com `--match-head-commit` → porteiro → trilha do Traccar (plano).

## B-SAN3-06b — console da plataforma sem ficção — DESENVOLVIMENTO CONCLUÍDO (2026-10-09)

- Organizações e Visão Geral usam o resumo real; `platform` recebe selo de sistema e fica fora das métricas de clientes.
- Cloud Billing consome cinco leituras reais por período, sem cálculo ou ação monetária no frontend.
- Saúde consome readiness de Postgres, Redis e Worker; observabilidade complementar permanece pendência parcial.
- Auditoria Global, APIs e Credenciais, Planos e Módulos e Configurações são paradas honestas fora do menu.
- Cinco geradores e 45 testes T1–T45 cobrem fabricação, rotas, menu, contratos e controles negativos.
- KPI congelado: nenhum arquivo `Kpis/*` foi alterado. Aguarda revisor independente e CI; PR será aberto pelo orquestrador.
- **Sucessor (2026-10-09):** E8 fechada por `dev-b-san3-06b-sucessor` (Claude Opus 5.5) depois da queda do Codex; `test:smoke` 1313/1313, T1–T45 45/45, regressões 125/125, build e `check` verdes; relatório em `docs/revisoes/SAN3/B-SAN3-06b-DEV-relatorio.md`.

## Estado em 2026-10-10 (madrugada) — registro em dia

- **Mergeados:** #405 B-SAN3-05 (`a9fbe283`; junta 4 APROVADA 3 × 0; porteiro LIBERADO COM RESSALVA — `votos/B-SAN3-05/PORTEIRO-405.md`) · #412 KPI por marco (`8a79532f`; revisor APROVADO) · #411 B-SAN3-06b console da plataforma sem ficção (`a2937bad`; revisor APROVADO na re-revisão; porteiro LIBERADO COM RESSALVA — `votos/B-SAN3-06b/PORTEIRO-411.md`; 1317/1317 no smoke, 49 testes do bloco, 54 arquivos).
- **Em curso:** plano do Traccar no ramo `docs/plano-traccar` (`612d6650`, 7 blocos, B-TRC-01 detalhado) com a crítica r1 no Codex; plano de retomada do #389 (Fable).
- **Congelados:** esteira da API (`D-API-ESTEIRA-CONGELADA`), Linux (`D-LINUX-CONGELADO`), #393. **Estacionado:** #388.
- **Ordem do dono:** `D-ORDEM-NOITE-2026-10-10`.

## Estado em 2026-10-10 (tarde)

- **Mergeado:** #389 `B-O6R-04a` (`ab52ec50`) — junta do ciclo 3 APROVADA 3 × 0; fecha os críticos Ω6R-DAT-002 e Ω6R-DAT-003; porteiro LIBERADO COM RESSALVA (`votos/B-O6R-04a/PORTEIRO-389.md`).
- **Em curso:** `B-O6R-07c-a` (PR #414, rascunho; a `main` foi integrada e o CI do head integrado estava em curso, com o T15 do #405 derrubando o job `backend` uma vez) — a fábrica escreve as 3 cadeiras novas; depois inspetor e junta de permissão.
- **Esperando o dono:** Traccar 1–6 (`P-TRC-*`), D1/D2/D3 do 07c, e o censo de duplicatas do estoque antes de qualquer deploy (`P-O6R-B04-CENSO-DUPLICATAS-STAGING-PROD`).
- **Regra de modelos:** `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`. **Formato do estado:** `agent-orchestration/docs/formato-do-estado.md`.

## Estado em 2026-10-13 (07:00, Brasília) — relatório da noite de 12 → 13/10

Relatório visual para o dono: `~/erp-pausa-2026-10-03/relatorio-2026-10-13/index.html` (fora do repositório, com as imagens das maquetes).

**Feito:**
- **#428 mergeado** (`bdd7c3b5`): `D-PADRAO-BLOCOS-CLICAVEIS`, `D-TELAS-TRES-OPCOES` e `D-INFRA-PROVIDER-AWS`.
- **Traccar (#426):**
  - conserto do 503 fechado (Gemini 3.8 Flash), com os dois testes que a pré-revisão da API pediu; as mutações ficaram vermelhas;
  - CI 14/14 em `e38b47ea`;
  - mandatos da junta de segurança regerados, com pré-voo OK nos 4: o objeto agora é `5abdf83b`, também com CI 14/14.
- **Maquetes, fora do repositório, todas aprovadas no verificador:** as 3 opções das 5 telas padronizadas e a simulação navegável do app de campo (37 telas, 53 endpoints, 10 fluxos, 18 ideias, análise).
- **API v3:** o Claude da API, cercado num container. Construída; as cercas de rede (E1) e do lançador (E2) foram provadas. O ataque às cercas (E3) não foi feito: a trava de segurança interrompeu duas vezes. Está **congelada** pelo dono.
- **Máquina:**
  - o disco caiu para 0,1 GB porque a paginação do Windows cresceu sob falta de RAM;
  - foi recuperado para 22 GB com limpeza de caches e temporários, a compactação do Docker (−5,4 GB) e a remoção do `gradle-cache-erp` pelo dono;
  - agora há um monitor de memória e disco com semáforo, e as filas só lançam no verde.

**Alertas:**
- **Capacidade do Codex nas juntas:** cada janela curta rende uns 20 minutos de jurado, e cada substituto refaz por P3 os itens do anterior. A C1 do 03a refez os itens 1 e 2 três vezes e não chegou ao item 3. Decisão D2 do relatório.
- **O #425 está em conflito com a `main`** (registros). Na hora do merge, a `main` entra no ramo por merge, sem conteúdo próprio.
- **Janelas de execução morreram sem rastro** 4 vezes. A hipótese é o terminal PowerShell da ferramenta; com execuções vivas, o orquestrador passou a usar só o Bash.

**Decisões que esperam o dono:**
- D1: escolher as opções das 5 telas.
- D2: capacidade de jurados. Créditos ou Pro do Codex (recomendado), a v3 só para o 03a, cadeiras no Claude, ou esperar.
- D3: tirar o #388 do estacionamento.
- D4: reiniciar com a paginação fixa em 8 GB.
- D5: limite de gasto no Console da Anthropic.
- D6: a v3 continua congelada (recomendado).
- D7: teto diário da API.
- D8: estudo de migração para a AWS.
- D9: as ideias novas do app de campo.

## Estado em 2026-10-18 — #440 e #426 mergeados; P0 = 0 no papel

- **Mergeado:** #440 `B-O6R-07c-b1` (`40c3651f`). A junta do ciclo 2 foi APROVADA 3 × 0 (`J-B-O6R-07c-b1-ciclo2.md`), e o porteiro deu LIBERADO COM RESSALVA (`votos/B-O6R-07c-b1-ciclo2/porteiro-440-parecer.md`).
- **Mergeado:** #426 `B-TRC-01` (`c1485c94`), com o Traccar em dev, a ingestão privada e a quarentena. A junta do ciclo 3 foi APROVADA 3 × 0 (`J-B-TRC-01-ciclo3.md`), e o porteiro deu LIBERADO COM RESSALVA (`votos/B-TRC-01-ciclo3/porteiro-426-parecer.md`). Nada disso autoriza staging nem produção.
- **P0 = 0 no papel, por este PR de registro:**
  - `Ω6R-SEC-002` passou a `fechado` em `docs/revisoes/O6R/achados.jsonl:9`, e os 17 P0 do arquivo estão fechados;
  - foram fechadas `P-O6R-SUBRECURSO-OBJECT-SCOPE`, `P-O6R-07CB-EMENDA-DECISOES` e `P-CONFLITO-INICIO-ATENDIMENTO`;
  - `P-O6R-B07` continua aberta só pelo `Ω6R-SEC-004`.
  - O `p0_abertos` do KPI (congelado) fica para o marco.
- **Registro:**
  - as pendências do §4 do plano do ciclo 3 do Traccar, o (c″)-F1 e as do C3c2-A2 do #440, mais CA6/CA7, foram gravadas por APPEND;
  - foi criado o `R-B-O6R-07c-b1-1.md`;
  - a ata do ciclo 2 do 07c-b1 ganhou uma errata;
  - entraram as decisões `D-TRC01-C3-SO-A-C`, `D-GEMINI-TETO-MENSAL-MAIS-10` e `D-KPI-ANTES-DA-DEMO`.
  - Relatório: `docs/revisoes/REGISTRO-2026-10-18.md`.
- **Em andamento:** a medição realista do gate da versão vendável (`D-KPI-ANTES-DA-DEMO`). O marco de KPI pelo loop vem antes da demonstração.

## Estado em 2026-10-24 — B-SAN3-20 em PR #456

- `B-SAN3-20` implementado no ramo `fix/cheque-x-baixa`: cheque pode se vincular a título; compensação liquida e devolução restaura na mesma unidade.
- A decisão do dono é `D-SAN3-20-CHEQUE-SO-PELA-COMPENSACAO`: ***"A: só pela compensação (Recomendado)"***.
- Migração `20260881000000_cheque_title_link` é aditiva e transacional; as três novas suítes PostgreSQL estão na lista curada da CI.
- KPI permanece congelado e `Kpis/**` não foi alterado. A junta do PR é a próxima etapa; este registro não é voto do DEV.
- Dev: Codex `gpt-5.6-sol` até 18:15Z (caiu por limite de uso); Claude Opus (`dev-san320-opus`, nível menor) cobriu e fechou a bateria.

## Estado em 2026-10-30 — registro de 28 a 30/10

- **B-SAN3-12b:** PR #469 mergeado; as quatro pendências de produto/teste da ata já estavam registradas na `origin/main` como `P-SAN3-12B-KPI-PRESSED-COM-CONTA`, `P-SAN3-12B-PERFIL-SEM-ENTRIES-READ-VAZIO`, `P-SAN3-12B-PAGER-ROTULO-FILTRADO` e `P-SAN3-12B-R4B-TRAVA-RODADA-SEM-TESTE`. Este registro acrescenta a lacuna de processo `P-C2R-01-ROLE-PERMS-NO-ROTEIRO`, sem duplicar as quatro.
- **B-SAN3-12c:** PR #474 aberto no head `33bde2ee`; o dono disse em 29/10: *"o visual vai ser refeito amanha com vc quando seu limite voltar, o codex nao tem a manha para fazer o visual."*. O plano E5 e o desenvolvimento feitos pelo Codex permanecem registrados como fato histórico.
- **B-SAN3-24:** o dono disse em 29/10: *"o 	Plano do B-SAN3-24 tambem nao confio no codex, fica para vc amanha"*.
- **KPI de 28/10:** adiado pelo dono; PR #473 permanece em rascunho e é tratado junto da sequência do 12c.
- **Operação:** duas contas do Codex podem executar uma tarefa cada em paralelo; ClamAV em container foi autorizado para a varredura de evidência do item 27.
- **Comunicação:** horários apresentados ao dono usam São Paulo (UTC−3); timestamps técnicos canônicos permanecem no formato exigido pela evidência.
- **Kryos e mwapi:** o dono disse *"esqueça kryos, mwapi"*; ambos saem das decisões pendentes.
- **Demo:** continua congelada; os PRs #465–#468 e #470 permanecem abertos, sem revisão, conforme a fonte do registro.
- **Fluxo rápido:** o dono aprovou os três níveis, uma votação e um conserto sem loop (`D-JUNTA-FLUXO-RAPIDO`). A varredura de segurança sistêmica final fica com `B-SAN3-10` antes do portão vendável.
- **Distribuição:** o dono priorizou as duas contas do Codex para tarefas que não requeiram Claude; telas devem ser feitas no Claude Design (`D-CODEX-PRIMEIRO-TELAS-E-PLANOS-NO-CLAUDE`).

## Estado em 2026-10-31 — B-AV-REAL (DEV F8/F9/F10/F12)

- Ramo `feat/evidence-clamav-scanner`: clamd real provado localmente (limpo, EICAR, pane, recuperação,
  saturação, limites e HTTP mobile 201/422); containers próprios removidos e volumes de assinaturas preservados.
- Job `antivirus` do run `41207885759` ~~verde em 57 s no head `023b565a`, 8/8 e zero pulo~~: run `41207885759` (head `023b565a`) teve **7/8** (`not ok 8 - HTTP real mobile…`, sem cliente Prisma) e ficou `success` por `tee` sem `pipefail`; `bf24bb2b` tornou o job vermelho, `b407692a` e `9bad1f7e` seguiram vermelhos, verde em `2746eb60` (runs `41242348719` e `41242344243`, `conclusion=success`).
- Implementação entregue; ativação AWS/ambiente alvo continua ato do dono. `Kpis/**` permanece congelado.

## 2026-10-31 — B-AV-REAL · conserto pós-junta (E1–E13)

- Executor/modelo: `fix-avreal-argon` (Gemini 4 Argon pelo Antigravity, nível menor declarado; não achou os defeitos, não planejou nem revisou).
- D1 (clamd morria em 1800 s por socket não declarado) achado pela revisão da emenda, fora da triagem; E13 (clamd não-root) medido e incluído.
- Fatias E1–E13 entregues no ramo `feat/evidence-clamav-scanner`: healthcheck `127.0.0.1` + `LocalSocket /tmp/clamd.sock` (E1), `User clamav` (E13), overlay em dois containers `clamav` + `clamav-freshclam` com `SelfCheck 120` e runbook (E2), guards de topologia (E10), privacidade medida no processo real e 5 vias HTTP (E3), `scanReason` no log pino (E7), default 72 h em produção (E4), censo de imports (E5), prazos de conexão/VERSION/DNS/reset/EPIPE (E6), EICAR em duas metades + guard (E8), contagem obrigatória de 8 casos reais na integração/CI (E9), correções de registro, F11 (`M-R7`), emenda da junta e 7 pendências residuais (E11), bateria final e job `antivirus` (E12).

## Estado em 2026-11-17 — registro de 16/11 tarde a 17/11 manhã

- O registro leva ao repositório as decisões do dono de 16/11 (o DeepSeek faz tudo; a decisão em artefato; a regra fixa do `SUITES=`; o app só de guincho; o escopo do guincho; o prestador-guincheiro; as respostas P1 a P8; a decisão H; o DeepSeek terminando no pico) e a retomada de 17/11 (`D-DONO-1711-RETOMADA-APROVA-TUDO`). O item 5 do portão fecha no #580 (squash `00e46347`, porteiro `dp-porteiro-580` LIBERADO), e os itens 69 e 70 (a organização no app, decisão F (a) do dono) entram no portão, que passa de 68 para 70 itens. O item 44 não fecha: a F9 v13 passou, e faltam o 44-B3 (o Op-10 depois do #580 e o Op-8 depois do #588) e a linha F4. O plano do app guincho ganhou a Emenda 1 (22 blocos firmes, ~250 h), as maquetes da 1ª onda foram aprovadas nas 3 opções, e os conflitos `C-GUI-PADRAO-DO-SELETOR`, `C-GUI-G1-DEPOIS-DAS-TELAS` e `C-GUI-PLACA-NA-LISTA` ficam registrados. As atas J-580 e J-581 entram no repositório.


## Estado em 2026-11-18 — registro de 17/11 tarde a 18/11 manhã

O registro leva ao repositório os fechamentos do portão: o item 68 (sessão do app) fecha no #588 (squash `054d5939`, porteiro `porteiro-588-cl` LIBERADO COM RESSALVA), o item 67 (aprovações duráveis) no #586 (squash `89cf79fe`, porteiro `porteiro-586-cl`), o item 44 (roteiro de demonstração e operação) no #599 (`de00d1fc`, porteiro `porteiro-599-cl`) e o item 31 (estoque do app) no #582 (`3fa7fc1b`, porteiro `porteiro-582-cl`); o item 71 (a leitura de OS alheias pelo técnico, `B-WO-LEITURA-TECNICO`) entra no portão, e o item 72 (o administrador da plataforma mexendo em dinheiro sem permissão) fica fora do portão pela decisão do dono (`P-PLATAFORMA-PERMISSAO-IGNORADA`, ALTA), com pré-requisito explícito para a Fase 6 da AWS (`D-AWS-13`). Entram as atas J-588, J-586, J-597, J-596 e J-582. As decisões do dono do período ficam registradas em `decisoes.md` (canal do artefato, Fable de volta e suspenso, item 72 fora do portão, roteiro AWS pelo CloudShell, Traccar e antivírus já, banco próprio do Traccar e a porta com os devidos cuidados, o painel por permissão do superior e o gestor que concede, a "mesma regra" em todas as leituras, a migração autorizada, as Q1–Q4 do app de organização e o Claude com uma tarefa até sexta), junto das emendas 2.2 do B-GUI-02, 1.2 do B-GUI-D1 e 7 do B-ASS-08c2.

## Estado em 2026-11-20 — registro de 20/11

- **Na `main`, em 20/11** (horas de SP, pelo `mergedAt` do `gh pr view`):
  - #609, registro de 19/11: squash `ebdcf62f` às 10:47;
  - #610 (`B-PLAT-PERMISSAO`, o antigo item 72, fora do portão): squash `3b7351e7` às 14:26, ata `J-610-b-plat-permissao`, porteiro `porteiro-610-cl` LIBERADO COM RESSALVA;
  - #611, marco de KPI de 20/11: squash `23006599` às 16:41;
  - #608 (`B-ASS-08c3`, item 60): squash `769f29d6` às 19:23, ata `J-608-b-ass-08c3`, porteiro `porteiro-608` LIBERADO COM RESSALVA.
- **Portão:** o item 60 fecha, pronto e DESLIGADO (ligar o canal é ato do dono). O portão vai a **65/71**. Fecham `P-ASS-CANAL-DESLIGADO` e `P-PLATAFORMA-PERMISSAO-IGNORADA`.
- **Abertos, em rascunho:**
  - #612, a tela de operação da cobrança (`B-ASS-10c-OPERACAO`), com a ressalva R5 do porteiro do #608;
  - #613, escolher e trocar de organização no app (`B-APP-ORG`, itens 69 e 70);
  - #614, a Visão da organização (`B-USERS-CONCESSAO-PAINEL`).
- **Planos do dia, fora do repositório:**
  - `B-COMISSAO-MOTOR` (Fable) com as Emendas 1, 1.1, 1.2 e 1.3. A 1ª crítica deu VOLTA, e as decisões do dono estão em `decisoes.md`;
  - `B-USERS-ACESSO-POR-MODULO`.
- **Reinício do Windows às 19:44 SP** (atualização do sistema). A retomada seguiu o roteiro do P8: o porteiro do #608 foi retomado pelo P3, e o orquestrador limpou os resíduos do bloco.
- **Junta J-608:** as 3 cadeiras do Codex caíram por limite às 16:03–16:09 SP, e a C1 do Argon travou antes. Os sucessores tinham identidade nova (ata `J-608-b-ass-08c3`).

## Estado em 2026-11-21 — registro de 20/11 (fim da noite) e 21/11, às 22:00 SP

- **Na `main`, desde o registro de 20/11** (horas de SP, pelo `mergedAt` do `gh pr view`):
  - #616, as divergências do roteiro AWS do Traccar: squash `038a49b8` em 20/11 às 22:49;
  - #617, os acentos do app: squash `dbe61a7c` em 20/11 às 23:10, porteiro `porteiro-617` LIBERADO COM RESSALVA;
  - #618, a regra do lote com uma tela só (`D-DONO-2011-UMA-TELA-POR-LOTE`) no contrato: squash `87cbc138` em 20/11 às 23:32;
  - #613 (`B-APP-ORG`): squash `38442d94` em 21/11 às 00:33, porteiro `porteiro-613` LIBERADO COM RESSALVA. Os itens 69 e 70 **não fecham** com ele: o dono mudou a regra (`C-APP-ORG-69-70-SENTIDO-MUDOU`), e eles passaram ao `B-APP-ORG-2` (app) e ao `B-APP-ORG-2S` (servidor). A ata da J-613 ainda não foi redigida;
  - #612 (`B-ASS-10c-OPERACAO`, a tela de operação da cobrança): squash `36b5586d` em 21/11 às 12:21, ata `J-612-b-ass-10c-operacao`, porteiro `porteiro-612` LIBERADO COM RESSALVA. O CI da `main` nesse merge está concluído e verde (ressalva (b) do porteiro conferida neste registro).
- **Portão:** segue em 65/71. Os bloqueantes que faltam são os itens 69 e 70 (`D-DONO-2111-BLOQUEANTES-PRIMEIRO`).
- **Itens 69 e 70, às 22:00 de 21/11:**
  - **PR #619 (`B-APP-ORG-2`, o app), em junta.** Objeto `cf781a48`, CI 18/18 verde. A junta J-APP tem inspetor e 4 cadeiras: a C4 nasceu às 20:18, quando o inspetor bloqueou porque a fatia A4 e a Emenda 1.8.3.14 entraram depois do briefing. O inspetor liberou com ressalva às 20:40. Votos: C1 APROVADO (nota C1-01); C2 REPROVADO só pelo C2-01, não grave (`Colors.white` literal na tela de Comissões); C3 APROVA COM RESSALVAS NÃO GRAVES (11 notas de registro, 21:57); C4 REPROVADO pelo sucessor `jc4-app-dp-suc` (a conta 5 do Codex caiu por limite às 21:04), com 6 achados que bloqueiam, um deles grave: o C4-05, a falta de um teste que pegue pátios misturados; o sucessor mediu que o produto não mistura. Próximo passo: a triagem única do item 10(3), o conserto único e a conferência.
  - **O servidor (`B-APP-ORG-2S`), na integração, ainda sem PR.** O ramo de integração é o `feat/app-org-2s-int`. A parte 1 (S1, S2a, S2e e S3) está em `b23b9e6c`. A parte 2 (o merge da S2p com o conserto da Emenda 1.8.3.13, o botão de 38 px da `D-DONO-2111-BOTAO-38` e os artefatos gerados pela Emenda 1.8.3.10) segue em curso. A verificação do conserto do servidor deu origem e senha CONFERIDOS e o CI NÃO CONFERIDO; os três pontos de CI estão no Adendo 1 da 1.8.3.13, sem nada grave. A fatia `B-APP-ORG-2S-c` (a saída do grupo, SC) vem depois do 2S.
  - **Fatias conferidas por outra casa:** S2a (com o R2S2A-01, grave, consertado na 1.8.3.13), S2e (com o Argon como segundo revisor, sem achado), S3, S2p (com as 3 paradas levadas à 1.8.3.13) e SC, no servidor; A1, A2, A3-dados, A3-tela, o conserto de sessão da 1.8.3.9 com os Adendos 1 e 2, e a A4 (no produto), no app. O S1 deu NÃO CONFERIDO só por forma (2 linhas em branco e um arquivo fora do PERMITIDO), e isso foi corrigido na integração.
  - **Meta (`D-DONO-2111-RITMO-69-70`):** todo o dev até domingo 22/11 à noite, as juntas na segunda 23, o conserto na terça 24, e os merges e as provas E-69 e E-70 na quarta 25. O 69 e o 70 em 25 e 26/11. A prova cria os 2 pátios por script num banco descartável (`D-DONO-2111-E1`).
- **Planos prontos para o dev, fora do repositório:** `B-GRUPO-GESTOR` (o Painel do gestor do grupo, `P-GRUPO-GESTOR-PAINEL`) e `B-COMISSAO-MOTOR` (Emenda 1.5.1). Os dois esperam os bloqueantes.
- **MVP mínimo:** o recorte está nas `D-DONO-2111-RECORTE-MVP` e `D-DONO-2111-RECORTE-MVP-RESPOSTAS` (o app de campo, o mapa operacional com a rota e o pátio a 100%, mais o push, o pagamento on-line e a rota de rua). O Traccar sai do mínimo. O prazo passou para cerca da metade de dezembro, a replanejar depois dos bloqueantes. A conta AWS segue em verificação.
- **Regra nova no contrato:** `D-DONO-2111-DECISAO-E-LIMITE` (§A2 do `CLAUDE.md` e do `AGENTS.md`): a decisão do dono é limite do plano.
- **Falha do orquestrador, declarada:** entre ~19:12 e 19:52 SP não havia vigia ligado, e 3 eventos ficaram sem reação por até 61 min. A lição é religar o vigia no mesmo passo de toda conclusão.

## Estado em 2026-11-22 — servidor, Painel do grupo e fechamento dos itens 69/70

- **Quatro merges do recorte:** #622 (`B-APP-ORG-2S`, squash `c572a937`), #623 (`B-GRUPO-GESTOR-1a`, `c8fbd91a`), #624 (`B-PATIO-LIVRO-VAZIO`, `6235b894e`) e #625 (`B-APP-ORG-2S-c`, `833dc7e1`). O #626, ajuste documental do comentário SLA, também fechou `P-GRUPO-COMENTARIO-SLA` no mesmo dia.
- **Juntas:** J-622 aprovou 5/5 com 30 notas não graves; J-623 teve quatro bloqueantes não graves, todos fechados no conserto único; J-625 teve um bloqueante de registro não grave, também fechado. As três atas e os pareceres pós-merge estão em `agent-orchestration/omega/juntas/`.
- **Portão SAN3:** os itens 69 e 70 estão FECHADOS COM RESSALVA. PRs #619, #622 e #625 na `main`, provas automáticas verdes e ensaio E-69/E-70 com 11/11 passos. O critério das linhas 177–178 foi substituído pelo da Emenda 1.8.1 §6 + D7 (`C-APP-ORG-69-70-SENTIDO-MUDOU`). O portão passa de **65/71 para 67/71**.
- **Ressalvas:** as bordas A1/A2 do item 70 e as dívidas não graves das juntas têm pendência e dono em `controle/pendencias.md`. KPI permanece congelado.

## Estado de 2026-11-22 à noite a 2026-11-23 de manhã

- **Marco de KPI:** o PR #629 foi mergeado em `41b04d0b1`; registra 273 blocos concluídos e MVP vendável em 94%. O portão está em **67/71**; faltam os quatro itens da AWS.
- **Leilão:** `B-PATIO-LEILAO-DIARIAS` está em conserto. A pré-revisão oficial deu **VOLTA** com dois achados graves, um de dinheiro/dado e outro de permissão; o bloco ainda precisa de conferência e junta completa.
- **MVP:** a revenda após inadimplência entra por `B-LEILAO-REVENDA`, e o motor de comissão começa depois que o leilão estiver na `main` (`D-DONO-2311-REVENDA-NO-MVP` e `D-DONO-2311-COMISSAO-DEPOIS-DO-LEILAO`).
- **Continuidade:** a execução foi pausada a pedido do dono em 23/11 às 00:57 SP e retomada após o reinício, às 08:05 SP.
- **Lição de mandato:** a tabela de fatias do mandato cita toda emenda do plano. Se uma emenda move trabalho entre fatias, a tabela é reescrita no mesmo passo. Origem: achado grave A-02 da pré-revisão do leilão, causado por uma tabela que não citava a Emenda 9.

## Estado de 2026-11-23 (tarde e noite)

- **Leilão:** a J-631 aprovou o `B-PATIO-LEILAO-DIARIAS` por unanimidade de 3, sem nenhum grave (inspetor LIBERADO; C1 sem achado; C2 e C3 com 2 não graves cada). A triagem levou ao conserto único `75daccf12` (o drill de `auction:reclaim` e a linha `SUITES=`), com conferência CONFERIDO pelo Azure. Ata em `agent-orchestration/omega/juntas/J-631-b-patio-leilao-diarias.md`; o PR #631 segue para o merge.
- **Antivírus:** o #633 (`ba99eb41`) fechou `P-CLAMAV-BASE-VELHA-NA-SUBIDA` e `P-CLAMAV-IMAGEM-1-4-7`: imagem 1.4.7 por digest, com o `clamd` só iniciando com a base em dia. Na AWS, a receita nova do antivírus foi aplicada e o antivírus responde em dia, sem recarga manual.
- **AWS:** as fases 0 a 2 do roteiro foram concluídas com autorização do dono a cada passo: acesso e sessão; a rede privada de produção com 4 sub-redes, em duas zonas, com o portão de internet, as rotas, os grupos de segurança e a NAT; o repositório de imagens com espelho e os segredos da API; o banco, o cache, as migrações, os papéis e permissões e o papel de runtime, com o ensaio de restauração. A API foi testada lá dentro, com a trava do papel de runtime verde. O resto (o certificado da API e o envio real de um arquivo) espera o DNS.
- **Banco legado:** fica só em análise, fora do repositório, até o dono mandar (`D-DONO-2311-LEGADO-SO-ANALISE`); o redesenho de campos e a migração também ficam fora do repositório.

## Estado de 2026-11-24 (manhã e tarde)

- **Retomada e `main`:** a execução foi retomada depois do desligamento autorizado. Entraram o #634 (registro de 23/11), o #635 (marco de KPI) e o #636 (limpeza estável dos testes de banco).
- **AWS:** ocorreu o primeiro ciclo completo de desligar e religar: banco, NAT e antivírus voltaram e foram conferidos. A continuação do roteiro ainda espera a troca dos servidores de nome e a validação do DNS.
- **Revenda:** o `B-LEILAO-REVENDA` está no PR #637, aberto e em junta completa; a ata e o resultado da J-637 ficam para o próximo registro.
- **Comissão:** o `B-COMISSAO-MOTOR` segue em desenvolvimento, em paralelo à revenda e com revisão própria.
- **Leilão sem venda:** o `B-LEILAO-DESERTO` foi planejado como bloco curto para depois da revenda, com retorno do veículo ao pátio e retomada da diária dentro do teto total.

## Estado de 2026-11-24 (tarde e noite)

- **API no ar:** a API está em produção na internet, com a saúde pronta, a trava do papel de runtime sem bypass verde e o TLS conferido. O balanceador, o serviço e o caminho do antivírus foram concluídos com autorização do dono a cada passo; a Fase 3 do roteiro da AWS fechou.
- **Incidente de DNS:** na troca de servidores de nome, a zona nova só tinha NS, SOA e o CNAME de validação, e o site e o e-mail do cliente ficaram fora por cerca de 7 minutos. Causa: a cópia dos registros de e-mail e do site não foi feita antes da troca. Lição registrada: copiar a zona inteira em vigor para a zona nova e conferir registro por registro antes de trocar os servidores de nome, e vigiar qualquer mudança de servidor de nome. A restauração copiou 17 registros e o certificado saiu.
- **Comissão na `main`:** o #639 (`B-COMISSAO-MOTOR`, PR1) passou pela J-639 unânime e mergou; a ata em `agent-orchestration/omega/juntas/J-639-b-comissao-motor.md`, e o porteiro deu LIBERADO COM RESSALVA.
- **Revenda na `main`:** o #637 (`B-LEILAO-REVENDA`) passou pela J-637, pelo defeito grave achado pelo revisor de telas, pelo conserto único, pela conferência e pela revotação unânime, e mergou; ata em `agent-orchestration/omega/juntas/J-637-b-leilao-revenda.md`.
- **Portão:** os itens 9, 10 e 43 fecharam com a evidência da AWS (a API no ar, o login e a leitura da plataforma respondendo 200, e o 1º administrador de plataforma criado pelo script de bootstrap). O item 27 segue aberto, à espera da 1ª organização real.
- **Organização real:** o bloco `B-PLAT-ORG-REAL` foi aprovado pelo dono, com plano pronto em 24/11 e respostas às perguntas; o grupo é a matriz das filiais, e cada filial é uma organização. O dev do PR-a começou às 20:09, com as respostas do dono; a Emenda 1.2 (a tela) foi escrita às 20:35.
- **Porteiro do #637:** LIBERADO às 20:05 — o `B-PLAT-ORG-REAL` (PR-a) e o `B-LEILAO-DESERTO` podem iniciar.
- **Leilão sem venda:** o `B-LEILAO-DESERTO` começa às 20:44, depois do porteiro do #637.
- **Antigravity:** a cota de terceiros do Antigravity (Claude/GPT) acabou de novo; o Antigravity fica só com os Gemini, sem valor nem identificador.

## Estado de 2026-11-25

- **App web no ar:** o endereço do app está no ar, com TLS válido, servido pelo CloudFront (o bucket privado e a API como origens), pela escolha do dono (`D-DONO-2511-APP-WEB-CLOUDFRONT`). O build saiu da `main` sem mocks, 129 arquivos foram publicados e o registro do app no domínio do cliente foi criado. A Fase 4 do roteiro da AWS fechou (os passos 4.6, 4.7, 4.8 e 5.5), com o "pode" do dono a cada passo; a `P-AWS-CLOUDFRONT-CONTA-VERIFICADA` foi aberta em 24/11 e fechada em 25/11 no mesmo registro.
- **Login sem organização ativo em produção:** o passo 6.8 do roteiro foi executado pelo túnel, só o necessário e com o "pode" do dono. O login do administrador de plataforma sem organização respondeu 200, e o dono entrou pelo app web no celular — o 1º login real de um usuário em produção pelo navegador. A saúde ainda diz que o login sem organização está inativo, e a divergência virou a `P-AUTH-HEALTH-LOGIN-SEM-ORG-INATIVO`. O plano do bloco `B-AUTH-LOGIN-PLATAFORMA` está escrito (a causa provada: a concessão de execução da função de candidatos ao login nunca tinha sido feita em produção) e voltou da crítica, com 2 achados altos; a emenda espera planejador.
- **Leilão sem venda na `main`:** o #641 (`B-LEILAO-DESERTO`) mergou em `44a64521e`, com 0 falhas no CI. A J-641 fechou unânime depois de 3 sucessões pelo P3 (as cadeiras caíram porque a DeepSeek ficou indisponível) e da exceção do dono (`D-DONO-2511-JUNTA-641-CODEX6`); o revisor de telas foi parado por ordem do dono e ficou SEM PARECER. Os 2 achados não graves foram fechados no conserto único e conferidos. Ata em `agent-orchestration/omega/juntas/J-641-b-leilao-deserto.md`. O porteiro pós-merge deu **LIBERADO COM RESSALVA** para o `B-PLAT-ORG-REAL` (PR #642), e a ressalva de registro é atendida neste PR: a ata gravada e as pendências `P-LEILAO-DESERTO-DEPOIS-DO-LOTE` e `P-LEILAO-LOTE-RODADA-COM-RESULTADO` marcadas FECHADAS pelo #641.
- **Organização real (#642):** o PR-a do `B-PLAT-ORG-REAL` passou pela pré-revisão (SEGUE, sem achado) e pela J-642, que **REPROVOU** (C1 e C2 aprovam, C3 reprova) com um achado grave: criar uma filial com o 1º administrador falhava no banco da cadeira. **A auditoria do topo reclassificou o achado: é artefato do ambiente da sonda**, não defeito do produto — o banco da cadeira tinha só as migrações, com os papéis globais vazios; eles nascem do provisionamento no deploy e do seed no CI, nunca de migração. Provado por execução: com o provisionamento feito, a criação com administrador deu 201, a senha provisória saiu e o login respondeu 200. A lacuna real é de cobertura. A Emenda 1.4 refaz só a C3, com arnês hermético para os papéis globais, 11 testes nomeados e 9 mutações. Medido em produção, só leitura: os papéis globais existem, e o risco de a 1ª organização real falhar por falta de papel não existe.
- **Decisão do dono:** cadastro de usuário só com papel definido, na mesma transação; sem papel, recusa sem gravar (`D-DONO-2511-USUARIO-COM-PAPEL`).
- **Qwen como braço novo:** o Qwen entrou como braço de trabalho por assinatura (nível menor declarado), com limite de 2 a 3 tarefas em paralelo por decisão do dono (`D-DONO-2511-QWEN-BRACO-2-3`) — exceção à regra de uma tarefa por braço. Estreou na auditoria do achado grave da J-642 e nas críticas do plano do `B-AUTH-LOGIN-PLATAFORMA` e da Emenda 1.2 (a tela do PR-b, que voltou com 13 achados). O painel do orquestrador passou a mostrá-lo no padrão das outras IAs.
- **Pausa e retomada:** a execução foi desligada a pedido do dono em 24/11 à noite, com a infra parada, e retomada em 25/11 de manhã; a infra foi religada e conferida (banco disponível, rede de saída em execução, antivírus e API com 1 tarefa cada e a saúde pronta respondendo 200). O app web e a API ficaram no ar juntos pela primeira vez.
- **Portão:** segue em 70/71; o item 27 continua aberto, à espera da 1ª organização real (o PR-a do `B-PLAT-ORG-REAL`).

## Estado de 2026-11-25 — noite

- **Marca nova — Pátio Sul ERP:** o nome do sistema passa a ser **Pátio Sul ERP** e as cores passam a seguir os logos da marca (`D-DONO-2511-MARCA-PATIOSUL`). Decisões do dono na mesma noite: as 3 aparências de cor valem para o sistema todo, como preferência pessoal em Configurações (`D-DONO-2511-MARCA-CORES-NO-SISTEMA-TODO`); as telas que já têm as 3 aparências em azul passam para a marca nova pela base de cores, sem refazer o desenho (`D-DONO-2511-MARCA-TELAS-AZUIS-PELOS-TOKENS`); a aparência de fábrica é a C, Grafite (`D-DONO-2511-MARCA-APARENCIA-PADRAO-C`), com o cartão do formulário grafite na web e no celular (`D-DONO-2511-MARCA-C-CARTAO-GRAFITE`); o botão do login diz "Entrar" (`D-DONO-2511-MARCA-BOTAO-ENTRAR`); a abertura do app usa o ícone (`D-DONO-2511-MARCA-ABERTURA-ICONE`); pedir à marca o logo horizontal sem a linha do site (`D-DONO-2511-MARCA-LOGO-SEM-SITE`, pendência `P-MARCA-LOGO-SEM-SITE`); "Conta bloqueada" só depois da escolha da organização (`D-DONO-2511-CONTA-BLOQUEADA-DEPOIS-DA-ORG`); e, no login, o servidor resolve a organização — o guincheiro nunca vê escolha de organização (`D-DONO-2511-LOGIN-ORG-PELO-SERVIDOR`). A base de design (`DESIGN_SYSTEM.md`, `COMPONENT_LIBRARY.md` e a skill de UI/UX) ainda descreve a paleta antiga ("azul industrial"): conflito §A2 registrado, não consolidado, e emenda pendente num bloco próprio (`P-MARCA-DESIGN-SYSTEM`).
- **Maquetes do login (web e celular):** montadas pelo Qwen por exceção do dono (`D-DONO-2511-QWEN-MAQUETE-LOGIN`), como HTML estático fora do repositório, com as 3 aparências (A clara, B preta, C grafite), sem o botão "Entrar com Google" e usando como referência a página pública de login do sistema que o cliente usa hoje (contexto passado pelo dono). O ajuste às decisões do dono terminou às 22:49 (as duas abrem na C, cartão grafite na C da web, celular sem o estado de escolha de organização, alvos de toque com 44 px ou mais); a conferência do orquestrador, na fase 0 de 27/11, aprovou.
- **#643 na `main`:** o registro de 25/11 (squash `9f41a456d`, CI 18/18 verde). A revisão simples achou 2 graves de repositório público (linhas que diziam saldo/custo de fornecedor); o conserto trocou 5 linhas por forma neutra e a conferência validou. Registro sem porteiro (§C7 item 8(3)).
- **#642 (organização real) APROVADO:** o conserto único das Emendas 1.4 e 1.4.1 foi entregue às 21:12 (head `b75619fc2`, só os 5 caminhos de `tests/`, zero `src/**`), a conferência deu CONFERIDO e a C3 refeita (outra casa, identidade nova) deu APROVA sem achado, com 21/21 mutações mortas. Ata em `agent-orchestration/omega/juntas/J-642-b-plat-org-real.md`. Merge a seguir: em 27/11 o ramo foi atualizado pelo GitHub (head `55fd48a47`) e o merge sai com o CI verde.
- **Leitura de produção, só leitura (21:51):** autorizada pelo dono (`D-DONO-2511-AUTH-E1-RESPOSTA-A`, resposta A: só as 2 consultas do pré-voo). Medido: a trava de isolamento ESTÁ ligada em produção (tabelas de autenticação com segurança de linha ligada e forçada, dono administrativo; runtime não é dono nem membro do dono) e a conexão do app tem o contexto de organização vazio. A hipótese "tabelas sem a trava forçada" não vale para a produção; a causa da saúde "inativo" segue em apuração (`P-AUTH-HEALTH-LOGIN-SEM-ORG-INATIVO`). Os passos seguintes do pré-voo, também só leitura, esperam um novo "pode" do dono.
- **#644 aberto (`B-AUTH-LOGIN-PLATAFORMA`):** o PR de produto com os 5 caminhos da Emenda 1 do plano (head inicial `f225f850`). O 1º CI falhou em 1 teste da guarda G3 (contagem de instanciações diretas do cliente de banco fora do helper dos testes); o dev consertou e empurrou `fd9da8864` (CI 18/18 verde, 5 de 5 mutações mortas). O ato de produção da emenda (a dona dedicada da função) NÃO entra no PR: espera o "pode" do dono.
- **Cobrança da plataforma:** o dono agendou, sem data, ligar o canal de cobrança e os 2 quadros que ainda não vêm do servidor (`D-DONO-2511-COBRANCA-AGENDADA`); a pendência nova é a `P-COBRANCA-DEMONSTRATIVOS-POR-MES`.

## Estado de 2026-11-26

- **Dia sem execução:** o orquestrador caiu na noite de 25/11 e ficou indisponível; em 26/11 nada foi lançado, nenhum PR mergou e nenhuma decisão foi gravada. A máquina religou de manhã. A retomada só aconteceu em 27/11, por ordem do dono.

## Estado de 2026-11-27

- **Retomada por ordem do dono (09:43):** o dono pediu um plano e proibiu começar sem autorização (*"Faça um plano e me retorne. Não comece nada sem minha [autorização]."*). Medido às 09:43–09:47: nenhum agente vivo; #642 com a C3 refeita APROVA (0 achado), conferência CONFERIDO e CI 18/18 verde, pronto para o merge; #644 consertado e verde; as maquetes ajustadas, esperando a conferência; o app respondia 200 e a saúde pronta da API respondia 503 vindo do próprio balanceador (nenhuma tarefa da API saudável — a infra não tinha sido desligada na noite de 25/11; religar a API e saber por que caiu entrou na lista do roteiro).
- **Fase 0 (09:58–10:04):** *"pomece a fase 0"* — conferência das maquetes do login (aprovadas: as duas abrem na C, cartão grafite, celular sem escolha de organização, nenhum alvo abaixo de 44 px), limpeza da rodada (bancos descartáveis e worktrees mortos, ~700 MB), checklist do roteiro AWS e o artefato de estado atualizados (portão em 70 de 71; itens 9, 10 e 43 fechados; o 27 é o último).
- **Plano de retomada aprovado (12:10):** o dono aprovou as fases 1 a 4 (*"aprovo"* — `D-DONO-2711-PLANO-RETOMADA-APROVADO`). Em seguida, 3 tarefas lançadas em paralelo: a pré-revisão do #644 (roteiro fixo do §C7 item 11(5), banco próprio, nada em produção), este registro (25/11 noite a 27/11) e a proposta do marco de KPI dos PRs depois do #635 (o KPI segue congelado, `D-GOV-PROPORCIONAL`, com marco próprio).
- **#642:** o ramo foi atualizado pelo GitHub às 12:11 (`gh pr update-branch`, sem trabalho local; o único arquivo em comum com a `main` era o do CI); head `55fd48a47`; o merge sai com o CI verde, com vigia ligado.

## Estado de 2026-11-27 — noite (o que valia às 00:30 de 2026-11-28)

> **Corte declarado (F10 da revisão `rev-654-cl`):** este estado diz o que valia às **00:30 de 28/11**. A fonte é o registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`), da **l.5960 à l.6591** — a última entrada antes do corte, de 00:29 de 28/11. O que aconteceu depois da l.6591 NÃO está aqui. A 1ª redação deste PR parava na l.6539 sem declarar o corte; o conserto (`reg-2711b-fix-qw`) alargou até a l.6591 e passou a dizer onde para.

- **PORTÃO: 71 de 71 (100%), com a origem da contagem declarada.** O número vem do registro do orquestrador da noite (l.6520 da fonte, fora do repositório: *"o portão fica em 71 de 71"*), e **NÃO da tabela do §4.1 do `PLANO_SAN3.md`**: medida no head `41abc1320`, a tabela tem 71 linhas numeradas e **61** com marca de fechamento (`✓` ou FECHADO); as **10 sem marca nenhuma** são os itens 1, 2, 4, 8, 11, 13, 17, 19, 39 e 45 — as mesmas da base `f657162be`, menos o item 27, que este PR marcou. A divergência é pré-existente e virou a pendência **`P-PLANO-SAN3-TABELA-41-SEM-MARCA`**.
- **Item 27 PROVADO em produção (22:47 às 23:10 SP).** O item 27 (`Ω6R-SEC-004` residual) — o último que faltava na tabela — foi provado com o "pode" do dono (22:51 para o passo p1, 22:52 para o2 e o3, e 22:58 "pode pra rodada"). As **5 partes do critério escrito** (C6 do roteiro da noite) estão provadas por comando: o antivírus responde no ambiente (C0), o upload deixou de dar 503 (o3, m1, m2), a 1ª organização real existe e foi lida no banco (p0, p1, C5), o filtro recusa em produção (o4, m3, C3) e a foto do app sobrevive à troca do contêiner no armazenamento durável (C1, C2, C4). A linha do item no `docs/revisoes/SAN3/PLANO_SAN3.md` traz os PRs, o SHA publicado, as rodadas de CI e as horas.
- **A `P-O6R-B07B-SCANNER-AV-REAL` segue ABERTA (§A2).** O critério escrito na pendência é mais largo que o do item 27 do portão: ela só fecha com o daemon respondendo no ambiente alvo, ato do dono, rede privada, digest/config/VERSION registrados e as provas **201/422/503/limite/recuperação**. O item 27 está provado; o que o item 27 provou e o que ainda falta pelo critério dela estão nomeados no apenso da entrada, junto com os 4 residuais da C6 que seguem sem prova em produção.
- **As 4 divergências do fechamento estão declaradas (§A2), não consolidadas em silêncio, em `D-ITEM27-DIVERGENCIAS-2711`:** (a) 422 × 415 no EICAR pela API, (b) a data da base do antivírus, (c) o `freshclam` só no boot e (d) a trilha da organização sem ator. Delas nascem **`P-CLAMAV-FRESHCLAM-SO-NO-BOOT` (ALTA)** e `P-ITEM27-TRILHA-ORG-SEM-ATOR` (BAIXA).
- **PRAZO EM PRODUÇÃO, do "upload deixou de dar 503" (F03 da revisão).** Há medição e há recusa: `src/modules/evidence/clamav-scanner.ts:153-180` lê a data da base no `zVERSION` antes de cada envio (cache de 60 s) e devolve `signatures_stale` quando a idade passa de `CLAMAV_MAX_DB_AGE_HOURS`, que tem padrão **72 h** em produção (`src/config/env.ts:909-910`); `src/modules/evidence/upload-gate.ts` traduz a falha em `scanner_unavailable`, que vira **503**. Com a base **28194 de 25/11 06:26:59 UTC**, todo upload em produção passa a falhar fechado por volta das **03:27 de 28/11 (São Paulo)**, se a base não mudar — e, pela própria pendência, ela só muda com o reinício do contêiner. Suposições declaradas: o relógio do contêiner em UTC e a receita em uso com os mesmos 72 h da anterior.
- **Os atos que só o dono pratica (§4.2 do `PLANO_SAN3.md`) — leitura do redator, corrigida.** **Leitura do redator (`reg-2711b-qw`), declarada (§A6) e corrigida no conserto do #654:** fechados os 71 bloqueantes, a DECLARAÇÃO do gate da versão vendável ainda depende dos atos do §4.2 — mas **nem todos estão pendentes**. Já estão feitos: o **provedor** (decidido AWS, 2026-10-13, `D-INFRA-PROVIDER-AWS`, dito na própria tabela); o **antivírus no ambiente** (provisionado/ativado na AWS em **23/11**, com PONG na receita do serviço); o **papel de banco da produção** (itens 9 e 10, marcados FECHADOS em 24/11 na §4.1) e o **1º admin real** (item 43, FECHADO em 24/11). Seguem pendentes o **go-live** (R1/R2 no ambiente real, staging verde, smoke autenticado e a junta que revoga `deploy_bloqueado`) e a decisão sobre o **portal público** (`Ω6R-PERF-003`).
- **Versão no ar:** `d906d1a7b` (o squash do #649), na **receita nova da API**, desde **22:41** — serviço estável às 22:41:28, rollout `COMPLETED` às 22:45:45 com 1 tarefa e 1 alvo saudável, e `/health/ready` 200 `ready`. A trava de boot `G-STORAGE-DURAVEL` aceitou o armazenamento durável. A publicação teve os 3 "pode" do dono (22:21, 22:24 e 22:27): nada a migrar, a importação da imagem no registro de contêineres com o digest igual ao do CI (190 MB), a receita nova da API (só a imagem muda em relação à receita anterior) e a troca do serviço. À tarde, a versão `690beca84` já tinha ido ao ar na receita anterior, com 3 migrações aditivas em transação e o provisionamento de papéis convergido (212 permissões, 12 papéis, 938 concessões, 0 a criar, 0 revogações).
- **PRs que entraram na `main` nesta noite (e na 1ª hora de 28/11):**
  - **#648** (`B-PLANOS-MODULOS`) — squash `862e1b230`, merge às 21:08:33. A plataforma liga e desliga módulo de organização SEM assinatura, com trilha; 409 só com assinatura em vigor. Junta completa **J-648: 3 a 0, APROVA, sem achado** (ata `J-648-b-planos-modulos`); porteiro `porteiro-648-qd` **LIBERADO COM RESSALVA** — a ressalva era o ramo remoto, corrigida às 21:39:29. Fecha a `P-SAN3-18-PORTA-DE-MODULO-POR-ORG`. CI do merge `46086293734`, `success`.
  - **#649** (`B-EVIDENCIA-DURAVEL`) — squash `d906d1a7b`, merge às 22:09:32. A foto do app grava no armazenamento durável, e produção não sobe sem ele. Junta completa **J-649: 3 a 0, APROVA**, com conserto único conferido por identidade que não consertou (ata `J-649-b-evidencia-duravel`); porteiro `porteiro-649-cx1` **LIBERADO, sem ressalva**. Fecha a `P-UPLOAD-ARMAZENAMENTO-EFEMERO` (GRAVE). CI da `main` no SHA publicado `46091669701`, `success`.
  - **#644** (`B-AUTH-LOGIN-PLATAFORMA`) — squash `f657162be`, merge às 23:11:19. O bootstrap vincula a identidade do administrador e o login web fala "organização". Junta completa **J-644: 3 a 0, APROVA, sem achado** (ata `J-644-b-auth-login-plataforma`). **Porteiro: LIBERADO.** O `porteiro-644-cx1` foi lançado às 23:12:13, de uma casa diferente da do dev e da junta, mas a conta 1 do Codex bateu o limite às 23:4x; o sucessor **`porteiro-644-cx2`** (lançado às 23:49:33, por P3) deu **LIBERADO às 23:53:15** (visto às 00:00): a rodada oficial `46096821779` do merge `f657162be` está `success` no SHA certo, nenhum achado novo, e nada bloqueia o #646, o #647, o #650 nem o #651.
  - **#647** (marca, fatia G — a emenda do contrato e do `DESIGN_SYSTEM.md`) — squash `599cdd6548d`, merge às **00:18:52 de 28/11**. O CI do head `278fdf147` fechou verde às 00:18:25 nas duas rodadas (`46100153292` e `46100157698`), em todos os jobs. `rev-647-qw` **APROVA** (20:47), sem ALTO e sem MÉDIO; o único vermelho era o RV16, provado pré-existente e alheio ao PR. Entrou com o "pode tudo" do dono (23:28) para as **4 emendas do contrato**, nos dois espelhos (`CLAUDE.md` e `AGENTS.md`): a sidebar sem barra de cima e com a pele do vídeo, o item ativo em faixa amarela, o "Custo da nuvem" e a referência nova do login; o `DESIGN_SYSTEM.md` ganha os tokens `--ps-*`. É PR de governança, sem porteiro (`D-GOV-PROPORCIONAL` (3)).
- **PRs abertos:**
  - **#646** (`B-PLAT-ORG-REAL`, PR-b) — rascunho, head `139cdfdda`. A Emenda 1.6 foi entregue às 21:27 (5 commits, 40 caminhos no diff, 0 fora do permitido); a crítica `crit-e16-qw` (corpo do `critico-adversarial`, worktree próprio, por execução) deu **SEGUE** às 21:44 (0 ALTO, 2 MEDIO, 4 BAIXO, nenhum mudando código), o que fechou o desvio de ordem sem retrabalho. **A pré-revisão `prerev-646` (4 lentes, 33 agentes Claude) fechou às 23:29 com VOLTA:** 15 ALTO e 10 MEDIO dentro do bloco, cada um reproduzido por identidade nova (`repro-646-P646-NN`), nenhum existente na base `8719cf045`. **Os 4 graves:** o P646-01 perde dado (o perfil some ao salvar com o GET lento ou com falha); o P646-02 e o P646-03 erram dinheiro (a seção Plano troca o plano cobrado e apaga o preço negociado, o vencimento e a nota; e a data em UTC faz o plano nascer no dia seguinte entre 21:00 e 23:59); o P646-04 quebra permissão (mostra ações sem a permissão). A lente de completude achou 16 lacunas, 2 delas ALTO: o CI do objeto final e a criação de organização ponta a ponta pela tela. **O plano de conserto está no Fable:** o fluxo `plano-conserto-646` foi lançado às 23:55 — o `plan-646-e17` (planejador-mestre, Fable, porque é defeito grave) escreve a Emenda 1.7, o plano do conserto, e o `cob-646-e17` confere a cobertura dos 25 achados, dos 6 BAIXO e das 16 lacunas.
  - **#650** (marca, fatia L — o login web) — head `57b69bae`; `rev-650-qw` **APROVA** (20:47, revisão reforçada): as 7 mutações da Emenda 2.6 morreram no teste indicado, executadas pelo revisor, e os 21 testes estão verdes; frontend 2150/2150. Recebe a `main` (com o #647) pelo `juncao-650-qw`, lançado às 00:19:37.
  - **#651** (marca, fatia S3 — "Custo da nuvem") — head `12d1957c`; `rev-651-qw` **APROVA** (20:43), sem ALTO e sem MÉDIO, com 3 BAIXO de redação.
  - **#653** (`B-EVIDENCIA-INDICE`, F3 — o upload ligado ao recibo) — **rascunho**, commit `29c340192` (4 arquivos, +793/-20; U1 a U10; as mutações da F3 todas mortas e restauradas por hash), entregue às 23:16:39. **CI VERMELHO nas duas rodadas:** `46097083040` (`pull_request`, `failure` nos jobs `backend` e `backend-postgres`) e `46096937635` (`push`, `failure` no job `backend`), terminadas às 23:45 e 23:34 SP, antes do head deste registro. **A F1 (a migração `mobile_evidences`) está destravada:** o dono autorizou por nome às 22:06:35 (`indice-migracao` = autorizo), resposta que o orquestrador só leu às 23:21.
- **As 18 respostas do dono na página de decisões, até 16:50 — elas NÃO estão na fila do que se espera dele (F01 da revisão):** *"respondi às perguntas lá no artefato. Vamos deixar o banco legado por fora. Vamos tratar esses assuntos primeiro."* **Login:** `login-v2-aprova` = **as-duas** (16:46 — a aparência Branca e a Preta **aprovadas**), `q1` = sem (16:46), `q2` = pretas (16:10) e `q3` = inteiro (16:10; afeta só o app). **Sidebar:** `sb-01` = A, `sb-02` = esconder com a nota "mostrar um seletor para a e b", `sb-03` = amarelo, `sb-04` = sidebar, `sb-05` = topo, `sb-06` = os 4 contadores, `sb-07` = flutua, `sb-08` = custo e `sb-09` = print, dadas de **16:11 a 16:14**. **Outras:** `kpi-636` = a, `item-27` = api, `auth-e1-p2` = a e `plat-org-quem` = codex. **`critica-legado` = a (16:08)** ficou superada pelo adiamento do legado (16:2x). As 13 respostas do login e da sidebar entraram na **Emenda 1 do plano `B-MARCA-LOGIN-SIDEBAR`** (16:51–16:53), no lugar dos PENDENTES e sem pergunta nova ao dono.
- **O que espera o dono:**
  - a **ordem seguinte** depois do "concluído" (`D-DONO-2711-CONCLUIR-E-AVISAR-ANTES-DE-EMENDAR`): a migração do banco legado segue adiada (`D-DONO-2711-LEGADO-ADIADO`) e nenhum bloco `B-LEG` começa sem ordem dele;
  - o **go-live** do §4.2 (R1/R2 no ambiente real, staging verde, smoke autenticado e a junta que revoga `deploy_bloqueado`) e a decisão sobre o **portal público** (`Ω6R-PERF-003`) — os únicos atos do §4.2 que seguem pendentes;
  - **o "pode tudo" das 23:28 tirou 3 cartões da fila do dono** (`D-DONO-2711-PODE-TUDO`, leitura declarada do orquestrador): o `c13-publicacao` (o "pode" a cada passo da publicação do login novo já está dado, sem junta de 5), o `sb-02-seletor` (na recomendação: cada usuário escolhe entre esconder e "Em breve") e o comando do KPI (o orquestrador tenta **UMA vez**, com a `main` parada; se o modo automático barrar de novo, não contorna e devolve ao dono). O KPI segue congelado (`D-GOV-PROPORCIONAL`).
  - o **conflito §A2 `C-SIDEBAR-MODELO-2711`** (o modelo aprovado em vídeo troca o azul-marinho do `CLAUDE.md` §4 e o azul sólido do §11 item 7) **foi consolidado pelo #647**, mergeado às 00:18:52 de 28/11 com o "pode tudo" do dono: a emenda do contrato nos dois espelhos e os tokens `--ps-*` no `DESIGN_SYSTEM.md` entraram na `main`.
- **Braços (diretrizes do dia):** o Qwen é o padrão no qwen3.8-max, e o 4 Max só para tarefa extrema, com o motivo no registro a cada uso (`D-DONO-2711-QWEN-38-PADRAO`); o teto é de 5 tarefas vivas somando os braços `QW` e `QD` (`D-DONO-2711-QWEN-TETO-5`); a proporção alvo é ~70% Qwen e ~30% DeepSeek, com o cruzamento de casas ANTES da proporção (`D-DONO-2711-PROPORCAO-QWEN-DEEPSEEK`); leitura no banco de produção está liberada, informando depois (`D-DONO-2711-LEITURA-PRODUCAO-LIBERADA`). **Atualização de 00:29 de 28/11:** o dono estendeu a liberação para **verificar na AWS** — *"Você precisar de autorização para verificar alguma coisa na AWS, você tem."* Describe, list, get, logs, S3 só list/head, saúde e túnel para ler não pedem mais o "pode": faz e informa depois. **Mudança na AWS continua com o "pode".**
- **2 desvios do orquestrador, registrados (`D-ORQUESTRADOR-DESVIOS-2711`):** o dev do #646 lançado antes da crítica da emenda (remediado pela `crit-e16-qw`, que deu SEGUE) e o ramo remoto do #648 que o merge não apagou (apagado às 21:39:29, com `ls-remote` = 0). **Só o desvio 2 tem lição gravada na fonte**, aplicada no mesmo dia, no #649; o desvio 1 tem o achado e o remédio, sem lição (F08 da revisão).

## Estado de 2026-11-28 — madrugada (o que valia às 06:43)

> **Corte declarado:** este estado diz o que valia às **06:43 de 28/11**. A fonte é o registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`), da **l.6592 ao fim (l.7013)** — o PR de registro anterior (#654) cobriu até a l.6591, e nada depois dela estava na `main` por construção. O roteiro do que faltava registrar é a §2 da conferência de completude da manhã (`revisoes/manha-2811/completude.md`, 26 itens com fonte). As horas e os SHAs de merge foram **remedidos neste PR** pelo `mergedAt` do GitHub (convertido de UTC para São Paulo) e pelo `git log` da `main` `201c50389`.

- **PORTÃO: 71 de 71 (100%).** O item 27 foi provado em produção em 27/11 (22:47 às 23:10) e **marcado no repositório pelo #654** (`docs/revisoes/SAN3/PLANO_SAN3.md:158`, "✓ … ITEM 27 PROVADO"). O vendável no painel de KPI está em 100% desde o marco do #658. A origem da contagem e a ressalva sobre a tabela do §4.1 seguem declaradas na seção anterior e na `P-PLANO-SAN3-TABELA-41-SEM-MARCA` (10 das 71 linhas da tabela não têm marca própria de fechamento).
- **Os 9 PRs que entraram na `main` desde as 21:00 de 27/11** (hora de São Paulo; os 4 primeiros já estão descritos na seção anterior):
  - **#648** (`B-PLANOS-MODULOS`) — **21:08:33 de 27/11**, squash `862e1b230`: a plataforma liga módulo de organização sem assinatura. Junta completa J-648, 3 a 0; porteiro LIBERADO COM RESSALVA (o ramo remoto, corrigida às 21:39:29).
  - **#649** (`B-EVIDENCIA-DURAVEL`) — **22:09:32 de 27/11**, squash `d906d1a7b`: a foto do app no armazenamento durável, e produção não sobe sem ele. Junta completa J-649, 3 a 0; porteiro LIBERADO sem ressalva.
  - **#644** (`B-AUTH-LOGIN-PLATAFORMA`) — **23:11:19 de 27/11**, squash `f657162be`: o bootstrap vincula a identidade do administrador e o login web fala "organização". Junta completa J-644, 3 a 0; porteiro LIBERADO (o `-cx2`, depois de a conta 1 cair às 23:4x).
  - **#647** (marca, fatia G) — **00:18:52**, squash `599cdd654`: as decisões de 27/11 no contrato, nos dois espelhos, os tokens `--ps-*` no `DESIGN_SYSTEM.md` e a referência do login. Entrou com o "pode tudo" das 23:28.
  - **#655** (marca, fatia L) — **01:51:05**, squash `cbd08e3e0`: **o login novo da marca, nas 3 aparências de cor**. Foi aberto às 01:16 no lugar do #650, que o GitHub fechou quando o merge do #647 apagou o ramo-base. CI do head verde nas 2 rodadas (`46103809072` e `46106746299`) antes do merge; 0 PR dependente conferido antes.
  - **#656** (marca, fatia S3) — **02:37:30**, squash `06862e28d`: o rótulo **"Custo da nuvem"** no lugar do nome técnico. Aberto às 01:16 no lugar do #651, pelo mesmo motivo. CI verde nas 2 rodadas (`46110916195` push e `46110921108` PR); trava de risco SEM GATILHO.
  - **#654** (registro) — **03:39:22**, squash `87d0a9586`: o registro da noite de 27/11, com o **item 27 marcado no portão**. Deu VOLTA na revisão (26 achados: 8 ALTO, 5 MEDIO, 13 BAIXO) e VOLTA de novo na 1ª re-revisão (1 MEDIO: nome de recurso de nuvem no diff, o `R654-NEW-01`); a 2ª re-revisão deu **SEGUE com 0 achado**. Sem porteiro (é registro, §C7 item 8(3)).
  - **#657** (`B-SEC-LOG-H4G`) — **05:14:37**, squash `549d5803d`: os ids aleatórios dos testes de trilha **deixam de conter as sentinelas numéricas**, e o H4g para de oscilar (o H4f, da mesma classe, foi junto; o censo achou 27 sorteios de id). Só teste, sem porteiro. O merge saiu pela ordem certa depois de o PR ter sido **recusado por `BEHIND`** às 04:45 (o worktree e o ramo tinham sido removidos antes).
  - **#658** (marco de KPI) — **06:35:40**, squash `201c50389`: o **marco de 24 a 28/11**, com **285 blocos** e o vendável em **100% (71 de 71)**. Deu VOLTA na revisão independente (12 achados: 5 MEDIO e 7 BAIXO — **os números estavam certos; as fontes e a forma, não**), o conserto saiu às 06:09 e a re-checagem deu **SEGUE** às 06:35, com os 11 itens fechados por execução e 4 BAIXO novos (`P-KPI-CARTOES-LINGUAGEM-DE-DONO`). **O loop de KPI (`D-KPI-LOOP-NAO-ESQUECER`) está em dia: o último marco é o de 28/11.**
- **Porteiros pós-merge:** o do **#655** (`porteiro-655-cx3`, 02:16) deu **BLOQUEADO para a fatia P** — a promessa do PR conferia inteira (os 19 arquivos da Emenda 2.6, o PROIBIDO intocado, a lógica de autenticação fora do diff, 21/21 testes), mas a rodada de push da `main` no merge `cbd08e3e` (`46109434399`) tinha **1 vermelho**, o H4g instável, e o P0a da publicação exige rodada verde da `main`. Esse bloqueio gerou o #657 e a decisão `D-ORQUESTRADOR-2811-RERUN-655-UMA-VEZ`. O do **#656** (`porteiro-656-cx2`, 03:04:36) deu **LIBERADO** e com ele o **P0a ficou cumprido**: a rodada `46112953854` da `main` no `06862e28d` fechou verde nos 9 jobs. Para o **#654**, o **#657** e o **#658** a fonte não registra porteiro — os dois primeiros pelos §C7 item 8(3) (registro e conserto só de teste).
- **Publicação do login novo: PRONTA para ir ao ar, esperando só o `aws login` do dono.**
  - **P0a cumprido** pelo porteiro do #656 (rodada verde da `main` no SHA vigente); **P0b cumprido** por leitura pública do endereço no ar — o caminho é armazenamento de objetos com rede de distribuição na frente, borda GRU3, com o artefato publicado em 25/11 (passo 4.7) e o título antigo; **P0c cumprido** pelo "pode tudo" das 23:28 (sem junta de 5: o "pode" a cada passo já está dado).
  - **P1 feito às 03:09:55:** o build do roteiro (passo 4.7, como está escrito) numa cópia limpa da `main` `06862e28d`, com 0 arquivo modificado; instalação e build em 9,99 s. O aviso de pacote acima de 500 kB já existia.
  - **P2 feito às 03:11:49** (a conferência visual é do orquestrador): o `dist/index.html` tem o título **"Pátio Sul ERP"**; os 2 PNG do logo estão nos assets; o código traz a URL da API de produção e o modo sem dublês ligado. Captura nas **3 cores** e nos **2 tamanhos** (web 1298×777 e celular 390×844): o tema aplicado é o certo em todas, a Branca mostra o logo de letras pretas e a Grafite e a Preta o amarelo, **não há rolagem lateral nem o termo técnico "Tenant"**, e o lado a lado com as capturas aprovadas da fatia L bate. **1 erro de console**, um 404 no ícone da aba, que já existia e o porteiro do #655 tinha visto; nenhum arquivo do login quebrado.
  - **P3 a P6 esperam o `aws login`:** a sessão expirou às **00:46** de 28/11. O `dist` está pronto; se a `main` andar só com testes ou registro, o `dist` do `06862e28d` continua valendo.
- **Antivírus de produção: o portão fechou pela conta às ~03:27 e espera a decisão do dono (cartão `antivirus-idade`, URGENTE).**
  - **A causa é externa:** o fornecedor parou de publicar a base diária depois da versão **28194**, de 25/11. Medido às **02:40** em 3 fontes públicas dele (o registro DNS, o cabeçalho do arquivo da base no servidor de download e o 404 do diferencial seguinte) e confirmado por pesquisa com 47 fatos — 44 confirmados, 2 derrubados e 1 sem acesso —, mais relatos de outros sistemas desde 27/11 e um chamado aberto no projeto do antivírus em 28/11 às 03:07 UTC, sem resposta da equipe. **Reiniciar o contêiner não resolve**, e a base em uso é a mais nova que existe.
  - **O portão mede a idade desde a PUBLICAÇÃO** (`src/modules/evidence/clamav-scanner.ts:153-180`, limite de 72 h em `src/config/env.ts:909-910`): com a base de 25/11, todo envio de arquivo em produção passa a ser recusado com falha fechada por volta das **03:27** — hora por **cálculo, não medida**, porque medir pediria um envio de teste em produção, que é escrita.
  - **Não há perda de dado (LIDO no código da `origin/main`, não medido em produção):** o portão responde 503; o app preserva a foto no aparelho e reenvia depois (B-108); no portal o usuário vê a recusa e continua com o arquivo. Nas duas opções do dono não há perda; na que deixa fechado, o trabalho espera.
  - **A troca do limite pede 2 atos do dono:** o `aws login` e o "pode" para mudar a infraestrutura na nuvem (a opção A leva uma receita nova do serviço). O pedido foi dito no chat às **00:48** e por aviso no celular às **01:45**. O conserto do critério de idade virou a pendência `P-CLAMAV-IDADE-PELA-PUBLICACAO`, e o registro PD da pesquisa entrou em `docs/omega-pd.md` (`PD-ANTIVIRUS-BASE-PARADA-2026-11-28`).
- **Os 3 PRs abertos e a fase de cada um** (medido neste PR com `gh pr view`: os 3 estão `OPEN` e em **rascunho**):
  - **#646** (`B-PLAT-ORG-REAL`, PR-b — a tela de organizações da plataforma): **fase de conserto da Emenda 1.7, fatia por fatia.** A J0 (a junção da `main`) foi feita antes da queda do dev às 03:58 (commit `5e077d227`, 0 linha perdida por multiconjunto). Essa queda está gravada FORA do repositório, em 3 lugares: o registro de agentes do orquestrador (`~/erp-pausa-2026-10-03/ferramentas/agentes-vivos.tsv` l.2514), a crônica (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md` l.6846-6847) e o diário do sucessor, que mediu e guardou o parcial do caído (`~/erp-pausa-2026-10-03/revisoes/plat-org/dev-plat-org-b-e17-cx5.md` l.1 e l.10). Ela **não vai para a série de quedas das juntas** (`agent-orchestration/omega/juntas/votos/<JUNTA>/00-quedas.md`), porque é a queda de um dev pelo limite de uso da conta, não a de uma junta — leitura do orquestrador, declarada como tal (§A6), no item 3 de `D-ORQUESTRADOR-LEITURAS-2811`. A **F1** (os 4 graves C04, C03, C01 e C02) saiu às 04:21:53 num commit só (`386c14426`), porque o parcial herdado entrelaçava os 4 — e trouxe o **achado de que o parcial do antecessor tinha uma mutação ATIVA no código** (`MU-C01e`), resto de um vermelho-controle não restaurado antes de o limite cortar; o sucessor a pegou pelo teste vermelho e consertou. A **F2** (as guardas C07, C08, C09 e C10) saiu às 05:15:29 em **4 commits, um por conserto**, com as 11 mutações vermelhas e restauradas. A **F3** (a lista, 7 consertos) parou no limite às 05:22:34 com **3 de 7** feitos e com push (C18 `49c05df04`, C17 `3465419ee`, C20 `c7bed526e`); faltam C12, C15, C13/C14 e C21, e a continuação espera a conta voltar. O plano tem 1759 linhas depois da Revisão 2.2, e a 2ª e última rodada da crítica deu **SEGUE** (0 ALTO, 1 MEDIO, 1 BAIXO, os 2 fechados por emenda). Estimativa: **49 a 64 h de trabalho de agente — o #646 não entra hoje.**
  - **#653** (`B-EVIDENCIA-INDICE`): **fase de emenda, à espera da decisão do dono.** A F1 (a migração `mobile_evidences`, autorizada por nome às 22:06 de 27/11) e a F2b (o repositório com isolamento forçado) saíram à 01:13; as guardas de contagem foram consertadas às 02:38; a **F4** (as 2 rotas de leitura, o serviço, o DTO, os L1 a L10 e os censos) saiu às 05:08 **com parada certa** — o dev parou antes de mexer num arquivo PROIBIDO, como manda a lição nova; e a **E3** foi aplicada às 06:34 (head `54a364bae`, 230/230 com os 22 subtestes das rotas novas sob papel sem bypass, e as 2 mutações vermelhas e desfeitas pelo hash). **O PR não sai do rascunho até o dono responder o cartão `indice-rateio`**: a Emenda E2, com as duas saídas escritas, aceite e mutações, está pronta para a decisão, e o desvio de escopo que a originou está registrado em `D-ORQUESTRADOR-DESVIOS-2811` (erro 6).
  - **#659** (`B-ARNES-LEILAO-TEARDOWN`): **em rascunho**, braço lançado às 04:47:58, só de teste (PERMITIDO: `tests/leilao-revenda-db.test.ts`). Troca o `teardown` pelo `sweepTenant` de `tests/helpers/sweep-tenant.ts`, que já filtra o tipo `uuid` e tolera a tabela sumida, como outros 6 arquivos. Fecha a `P-PLANOS-MODULOS-LEILAO-REVENDA-TEARDOWN-TEXT` pelos **2 modos** — o `42883` (RV16) e o `42P01` (RV17), este medido no CI da F1 do #646. Medido neste PR: `OPEN`, rascunho, head `cd16ddc27`; **não entrou na `main`**, então a pendência segue ABERTA, com o apenso do 2º modo registrado neste PR.
- **Os 5 cartões abertos ao dono:** `antivirus-idade` (**URGENTE**), `indice-rateio`, `plano-troca-tela`, `admin-quando` e `esc-dialogos`. O que cada um segura, as opções, a **recomendação (rotulada como recomendação, não como decisão)** e o que vale até a resposta estão em **`D-ORQUESTRADOR-2811-CARTOES-ABERTOS`**. **Nenhum está respondido**, e nenhum foi respondido por leitura declarada do orquestrador: pela regra das lições dos braços de 21/11, decisão do dono é limite, e o trecho de código que depende dela espera.
- **O que este PR de registro levou ao repositório** (a §2 da conferência de completude, 26 itens com fonte): em `controle/pendencias.md`, **12 pendências novas e 1 apenso**; em `controle/decisoes.md`, a fala do dono que destravou o marco de KPI, a decisão de re-executar uma vez a rodada do #655 com a `main` parada, as **5 leituras declaradas** do orquestrador, os **5 cartões abertos** e os **10 itens restantes dos desvios da madrugada** (9 erros — 7 com a lição, 2 sem lição escrita na fonte — e 1 fato sem rótulo de erro); em `docs/omega-pd.md`, o **`PD-ANTIVIRUS-BASE-PARADA-2026-11-28`** (643 linhas, sem alteração); e o índice de pendências regenerado pelo script.

## Estado de 2026-11-28 — manhã (o que valia às 12:33)

> **Corte declarado:** este estado diz o que valia às **12:33 de 28/11**. A fonte é o registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`), da **l.7025 à l.7235 — o FIM do arquivo nesta data**; a última linha usada é a **l.7235 (12:33)**, o lançamento dos 2 braços do Qwen. **Nada da fonte até essa linha ficou de fora deste estado** — é o conserto do achado **R661-02** da revisão `rev-661-cx2`: a 1ª versão cortava na l.7178, às 11:26. **Os heads de PR citados aqui são os do recorte** (o que a fonte registrava até as 12:33); depois dele os braços seguiram empurrando, e o que vale agora se mede por comando (`gh pr view <n> --json headRefOid`). Nenhum nome de recurso de nuvem entra nesta seção (repositório PÚBLICO — Parte B §2 item 8 e `P-REPO-NOMES-DE-RECURSO-NA-MAIN`): dizem-se "a receita da API", "o serviço da API", "a distribuição" e "o armazenamento".

- **O LOGIN NOVO ESTÁ NO AR desde 07:28.** A sessão de nuvem voltou às **07:25:30** (o dono entrou pelo navegador depois do disparo das 07:24:41; a leitura de identidade respondeu sem erro e sem mostrar a conta). A publicação teve 6 passos: **P0** (leitura, 07:26:04 — 1 distribuição com o alias `app.`, `Deployed`, com origem no armazenamento; **129 arquivos**, e o `index.html` de 25/11 às 11:52, o passo 4.7); **P3** (07:26:20 — os **129 arquivos do site antigo**, 4,3 MB, título "ERP Techsolutions", copiados para a **base da volta**, fora do repositório); **P4–P6** (escrita, 07:28, autorizados pelo "pode tudo" de `D-DONO-2711-PODE-TUDO` — a sincronização do `dist` da `main` `06862e28d` sem o `index.html` e com `--delete`, ec 0 às 07:28:00; o `index.html` com `no-cache`, ec 0; a invalidação `/*`, `InProgress` às 07:28:13). **07:28:23 — o site no ar serve o título "Pátio Sul ERP"** (`Last-Modified` 10:28:05 GMT). O dono perguntou ~07:29 (*"o login ta pronto?"*): sim, no ar desde 07:28, conferido nas 3 cores.
- **A conferência no ar (P7, 07:28:51)** rodou navegador sem interface **nas 3 cores, web e celular**: os **6 casos estão certos** (o título, o `data-tema`, o logo certo em cada cor, sem rolagem lateral, sem "Tenant" e 0 pedido falho), e **o único erro de console é um 403 no `favicon.ico`** — o site não tem ícone, desde antes do login novo. Virou a pendência **`P-WEB-FAVICON-AUSENTE` (BAIXA)**, registrada neste PR. **A volta, se precisar, são os mesmos 3 comandos apontando para a base da volta** (que segue inteira: 129 arquivos, 4,3 MB). Limpeza: o worktree da publicação (307 MB, sem processo usando) foi removido às 08:00.
- **O ANTIVÍRUS PROVISÓRIO está em produção desde 07:30 (`D-DONO-2811-ANTIVIRUS-168H-PROVISORIO`).** O dono autorizou a **opção A** do cartão `antivirus-idade` às ~07:26 (literal, sem correção editorial: *"podde fazer a provisorio"*): o limite de idade da base subiu de **72 h para 168 h**, de forma provisória e com volta. Aplicação medida: **07:27:27** a revisão 6 da receita da API (exatamente **1 diferença** para a revisão 5, a variável em 168), **07:27:40** o serviço da API na revisão 6, **07:30:20** estável (1 implantação `COMPLETED`; a tarefa nova `RUNNING` e `HEALTHY` desde 07:28:31; **API 200 às 07:29 e às 07:30**). **Impacto da noite, medido nos logs desde 03:00: 0 eventos** de `signatures_stale`, `evidence_scan_failed`, `scanner_unavailable`, `evidence/upload` e `attachments` — ninguém tentou enviar arquivo enquanto o portão esteve fechado. **A base do fornecedor NÃO mudou:** às 08:16–08:19 o DNS tinha sido atualizado às 08:00, mas a daily **segue em 28194**. **A volta é a pendência `P-CLAMAV-VOLTA-72H`**, registrada neste PR: volta à revisão 5 com o "pode" do dono quando o fornecedor publicar base acima da 28194 e o antivírus a carregar.
- **#660 NA MAIN (o registro da madrugada de 28/11).** Merge às **11:24** (medido neste PR: `gh pr view 660 --json mergedAt` → `2026-11-28T14:24:02Z`), squash **`80e9fc4ba`**. Antes do merge foi conferido: estado **`CLEAN`**, não rascunho; **CI verde nas 2 rodadas** (46140582964 e 46140588189) com o **TAP lido** — frontend **2150/2150**, backend **8026 de 8028** com 2 pulados, `backend-postgres` **1489/1489**; **nenhum PR dependente** e a **trava SEM GATILHO**; merge com `--match-head-commit`. **A árvore do squash é idêntica à do head conferido** (`0454f2efa471`, com o pai igual à base do PR), em **5 arquivos** — o `verifica-juncao.sh` **não serve para squash** (espera 2 pais e deu falso alarme; erro 4 de `D-ORQUESTRADOR-DESVIOS-2811-MANHA`). Às **11:19** a re-revisão `rerev-660-qd2` deu **SEGUE sem achado nenhum**: os 5 consertos conferem. **11:25** — o worktree e os 2 ramos foram removidos e a limpeza pós-merge rodou (nada a remover, disco com **123 GB livres**).
- **Os 3 PRs abertos e a fase de cada um** (medidos neste PR com `gh pr view`: os 3 estão `OPEN` e em **rascunho**):
  - **#646** (`B-PLAT-ORG-REAL`, PR-b — head `0926b0f3a` às 12:10): **F3, F4, F5 e a junção feitas; a referência C24 conferida (SEGUE); a F6 parcial.**
    - **F3 terminada às 07:44** (`dev-plat-org-b-e17-f3b-cx3`, ENTREGA-CONCLUIDA): **C12 `cead52408`, C15 `b53a80bc5`, C13/C14 `50db6097e`, C21 `ed457ab5e`**; a lista em **7 de 7**, com a rodada **46134467351 verde** (frontend 2226/2226, backend 8025 com 2 pulados, `backend-postgres` 1489/1489). **MU-C13, MU-C14-css e MU-C21d** são de navegador e ficam com a `conf-646-ui-cl` (E1.7.11).
    - **Junção da `main` (J0′ `908343f7a`) e F5 (os módulos, `3b247d8d6`) feitas.** O PR estava `DIRTY` e o `git merge-tree` mostrava conflito só nos 3 registros; o ramo só acrescentou linhas (+2 em `decisoes.md`, +9 em `pendencias.md`), e o #646 **deixou de estar `DIRTY`**. A F5 terminou às **08:19** (`dev-plat-org-b-e17-f5b-cx5`): regressão da F3 **52/52**, módulos e permissão **17/17**, check e build verdes; mutações **MU-C32 a MU-C32i e MU-C04e/PM4** mortas com o blob conferido depois; escopo **43 caminhos, todos no PERMITIDO, e `^src/` = 0**. **CI do head verde às 08:37** (push 46138712757 e pull_request 46138716255, 9 jobs `success` em cada): frontend **2234/2234**; backend **8028 testes, 8026 passam, 0 falha, 2 pulados**; `backend-postgres` **1489/1489** mais a latência isolada 1/1; **0 `not ok`**; o RV16 não oscilou nesta rodada.
    - **F4 terminada às 11:24:** lançada às 08:14 (`dev-plat-org-b-e17-f4-cx1` — C05, C06, C11, C19 e C31, com FS4, DP4 e DP5), **parou no limite da conta 1 às 08:43** com os 5 consertos commitados **LOCAIS, sem push** (C05 `423bdbba7`, C06 `5284f410e`, C11 `eef6b5988`, C19 `02dd3bce3`, C31 `8e13d450f`), worktree limpo e pacote verificado guardado fora do repositório; o sucessor `dev-plat-org-b-e17-f4b-cx5` **também bateu no limite às 08:55** (re-executou e confirmou C05, C06, C11 e C19 (P3), e parou no começo do C31; nada empurrado, worktree limpo em `8e13d450f`). **11:08 — a F4 seguiu no Codex 2** (`dev-plat-org-b-e17-f4c-cx2`), conta livre desde 09:52 e ociosa pela espera da pergunta ao dono. **11:24 — a F4 TERMINOU** (`dev-plat-org-b-e17-f4c-cx2`): fez o **C31** e a validação final e empurrou **`3b247d8d6..3565ca23c`**. O commit a mais, **`3565ca23c`**, só troca o rótulo esperado no PM2/PM3 de "Alterar situação" para **"Suspender"** — **1 asserção sai e 1 entra, com o mesmo número**; é o rótulo que a tabela do C04 pede para `platform:tenants:suspend` e que o C06 implementou. O worktree `w-plat-org-b-f4` e o ramo `f4-local` foram removidos pelo dev. **11:52 — o CI da F4 ficou VERDE nas 2 rodadas** (46154021960 `pull_request` e a de push): frontend **2249/2249** (eram 2234 na F5), backend **8026 de 8028** com 2 pulados, `backend-postgres` **1489/1489** mais **1/1**, **0 `not ok`**.
    - **Referência C24 conferida às 11:49 (a conferência deu SEGUE, sem achado):** o C24 foi às 07:54 para `ref-646-cl` (**subagente Claude Opus — tela é só do Claude**), em worktree próprio destacado em `ed457ab5e`, sem commit nem push; **entregue às 08:43** com hash `286f01903ae19c5c6a040dec7e009107f63d972c` e autoconferência verde em 1440×900 e em 390×844 (0 erro de console, diálogo fechado na carga, abrir, Fechar e Esc, `scrollWidth` 390, o passo 4 dentro do diálogo; leitura do autor, declarada: o passo 4 é `li[data-step="4"]`, "Etapa 4 de 4 · Administrador"). A **conferência por comando** foi às 08:46 para `conf-ref-646-qw`, encerrada às 09:36 **com só o esqueleto do parecer**, e às **11:11** o sucessor **`conf-ref-646-qw2`** assumiu. **11:49 — a conferência deu SEGUE, sem achado:** os rótulos das **4 etapas** batem com o app e o hash `286f01903ae19c5c6a040dec7e009107f63d972c` foi conferido; o **passo 8c** (o dev grava o arquivo **sem mudar um byte**, 11.5 da Emenda 1.7) **entrou no mandato da F6**. Medido pelo orquestrador: o arquivo tem **CRLF**, como as outras referências do repositório, e o Git daqui **não converte** (`core.autocrlf=false`, sem regra de atributos, `cr-at-eol`).
    - **F6 PARCIAL (12:10, `dev-plat-org-b-e17-f6-cx3`, ENTREGA-PARCIAL — e parou certo):** o **C25** (a linha inerte global), o **C33** (a tabela estreita) e o **C24** (a referência) foram **feitos, validados e empurrados**; o commit do C24, **`0926b0f3a`**, mantém o hash `286f0190` **igual antes e depois**. O **C28 espera o texto do orquestrador** — o arquivo de registros da E17 ainda não existia quando a fatia terminou; o texto foi gravado às **12:12** (59 KB) e a conferência dele roda no mesmo fluxo. O CI do head `0926b0f3a` ficou com o orquestrador, com uma espera em segundo plano.
  - **#653** (`B-EVIDENCIA-INDICE` — head `3a38dbba69b7`): **a F5 está feita** (`dev-indice-f5-qw`, `3a38dbba6`). O CI dela tem o **push verde** e o **pull_request vermelho só no RV16** (o 42883 do `teardown`, o modo conhecido que o #659 conserta), com **1535 testes e 1 falha**; a rodada é a **46140186141** (medida neste PR: `conclusion: failure`, `event: pull_request`). **Segue em rascunho**: como registrado no estado anterior, o PR não sai do rascunho até o dono responder o cartão `indice-rateio`. **11:28 — a F6 foi para `dev-indice-f6-qw`** (Qwen): os **documentos** (contratos, matriz e docs), o **registro** e a **bateria inteira**; ela **deixa de fora o que depende do cartão `indice-rateio`**, e a **trava da §E2.3 continua**.
  - **#659** (`B-ARNES-LEILAO-TEARDOWN` — head `5c3a822715e4`): **o ajuste por savepoint está feito e com o CI verde** (`5c3a82271`; rodadas 46140088544 push e 46140091852 pull_request). Levou **VOLTA na revisão reforçada das 07:41** (1 MEDIO e 2 BAIXO) e **ganhou o ajuste**; **faltava o passo 10** — o corpo do PR não citava o savepoint. **Não está na `main`**, então `P-PLANOS-MODULOS-LEILAO-REVENDA-TEARDOWN-TEXT` **segue ABERTA**, com o apenso da manhã registrado neste PR, e **a `main` segue vermelha no RV16 no modo 42883** (rodada 46131204697, depois do #658) até o #659 entrar. **11:31 — o passo 10 foi feito:** `dev-teardown-sp2-qw` publicou o **corpo do PR** (ENTREGA-CONCLUIDA) — o corpo **cita o savepoint**, **não atribui à tolerância** o fechamento do 42883 e do 42P01 que o CI viu, e diz que o `npm run check` **não cobre o arquivo**. O sucessor apontou **2 lacunas do antecessor**: o cluster dele **ficou no disco (292 MB)** — apagado pelo orquestrador às **11:39**, depois de conferir 0 processo usando e nenhum `postmaster.pid`, junto do log e de 1 temporário do dev — e **o tempo do `teardown` nunca foi medido**, embora o mandato mandasse; isso vai para a conferência. **11:39 — a conferência do ajuste foi para `conf-659-qd`** (DeepSeek V4 Pro pelo plano do Qwen, **cruzamento** com o dev Qwen).
- **A fatia S1 da marca (a sidebar no shell da organização): pré-voo e referência feitos, Emenda 3 escrita às 11:24, crítica deu VOLTA às 12:22 e revisão 1 lançada às 12:33.** Ela **não tinha começado** na ordem da noite (não havia ramo `feat/web-marca-sidebar-*` no remoto) e começou às **08:24 pelos 2 passos que o plano põe antes do código** (fluxo `wm0ngzt12`, Claude Opus, nível menor declarado — tela é só do Claude, `D-DESIGN-SO-CLAUDE`): `s1-prevoo-cl` (o baseline do `test:smoke` e as telas do shell sem título próprio), `ref-s1-cl` (a referência entregue **fora do repositório**, com os grupos reais do `buildSidebarNav` e as respostas sb-01 a sb-09 aplicadas) e `conf-ref-s1-cl` (a conferência por comando; **não há cruzamento de modelo, declarado** — tela e conferência de tela são só do Claude). **09:29 — a 1ª etapa terminou:** o pré-voo deu **LISTA-NAO-VAZIA**, com **2 rotas sem título visível de nível 1** (`/approvals` e `/operations/map`); a execução desenhou **15 das 53 rotas** (o perfil de demonstração tem 26 permissões e a guarda negou as outras 38 — **53 de 53 coerentes**), e a leitura achou o `h1` nessas 38; a referência saiu com hash **`373f4612`**, **7 grupos e 52 itens**, com **21 desvios da maquete declarados**, cada um com o motivo; a conferência deu **SEGUE com 5 BAIXO** (o contraste do contador, a área exclusiva de 44 px, o anel de foco cortado, o ponto do avatar e o sentido do painel de Aparência) e **a conferência visual do orquestrador bate com o modelo aprovado**. **A EMENDA 3 FOI ESCRITA às 11:24** pelo sucessor **`emenda3-marca-s1-q4b`** (Qwen 4, **topo por decisão do dono**) — o 1º (`emenda3-marca-s1-q4`) foi encerrado às 09:36 **sem nada escrito** e sem tocar o plano da marca (não há `.antes-emenda3`), e as leituras do orquestrador sobre os 5 BAIXO já estavam escritas no mandato. O plano foi de **1299 para 1395 linhas** (md5 `da0fee62`), com o **`.antes-emenda3` guardado**. Ela traz: **as 2 rotas** — em `/approvals` o `div` vira `h1` com o mesmo desenho, e em `/operations/map` o `h1` **deixa de ser oculto**, com o mesmo estilo compacto (são os testes **T-S13** e **T-S14** e as mutações **M-S6** e **M-S7**, com o PERMITIDO **só na linha do título**); **as 38 rotas confirmadas por execução**, com a sessão semeada; **as 5 leituras do orquestrador no aceite**; **a reemissão da referência por uma identidade Claude**, com um verificador novo; **a contagem** (S1 com **14 testes e 7 mutações**); e **2 pendências novas de título**. **Ponto de atenção do orquestrador, levado à crítica:** o título do mapa leva a cor literal `#0F172A` em estilo em linha, **sem token**, e pode sumir se o conteúdo ficar escuro em alguma aparência. **11:32 — a crítica de outra casa (Claude) foi lançada**, com **2 lentes em paralelo** (as premissas por execução; o sistema de design e as aparências) e uma síntese. **12:22 — a crítica deu VOLTA: 1 ALTO, 5 MEDIO e alguns BAIXO.** O **ALTO**: com a linha literal, o título do mapa fica **sem recuo** (x **236** e y **60**, contra **24/24** nas Aprovações) e, no shell da S1, **cai no canto do cartão e sob a área do botão "Recolher menu"**; a emenda também **não citou a `D-MAPA-PIXEL`** (`controle/decisoes.md` l.1111, item 3: *page-heading … saem*). Os **5 MEDIO**: a cor literal `#0F172A` contra a **J-002**, quando o token `var(--text-primary)` existe; as cores **Branca e Preta sem medida na sidebar**; **3 perdas de alvo de clique, e não 1**; o **hash da referência reemitida sem dono**; e **a trava que não sobe por diferenciar maiúsculas**. **12:33 — a revisão 1 da Emenda 3 foi lançada** (`emenda3r1-marca-s1-q4`, o **topo**), com **a decisão do dono sobre o mapa** e **cada achado da crítica decidido**.
- **A COTA DO QWEN esgotou às 09:37 e o dono comprou cota nova (~11:08) — `D-DONO-2811-QWEN-COTA-NOVA`.** Medido por chamada mínima: **HTTP 429 `Throttling.AllocationQuota`**, com volta prevista para **26/12 às 13:00 SP**; o serviço responde, mas recusava todo modelo do plano (Qwen 3.8, Qwen 4 e o DeepSeek pelo plano). **Os 5 braços do plano pararam por volta das 08:52** e o orquestrador só viu às **09:32**, 40 minutos depois (erro 1 de `D-ORQUESTRADOR-DESVIOS-2811-MANHA`, com a lição e o conserto do vigia, que ganhou o **alarme de braço travado**: acorda quando um braço ainda em `inicio` fica 25 min ou mais sem mexer no log). Os 5 foram encerrados às **09:36** com o parcial medido (o #653 e o #659 empurrados; a re-revisão do #660 sem nada medido; a conferência do C24 só com o esqueleto; a Emenda 3 sem nada escrito). **~11:08 — o dono escolheu "Comprar mais cota" e mandou uma chave nova**; a chave fica **FORA do repositório, na máquina do orquestrador**, e o valor nunca foi impresso nem gravado em arquivo (teste mínimo: **HTTP 200** no qwen3.8-max e no qwen4-max). **11:11 — os 4 sucessores lançados com identidade nova** (`rerev-660-qd2`, `conf-ref-646-qw2`, `emenda3-marca-s1-q4b`, `dev-teardown-sp2-qw`); às 11:16 os 4 escreviam no log, sem erro. **Entre 09:37 e ~11:08 a decisão do topo não rodou** (o Qwen 4 estava sem cota) e valeu a leitura declarada às 08:08: **o topo caiu para o Opus, declarado**.
- **O TOPO mudou de modelo às ~08:07 (`D-DONO-2811-TOPO-QWEN4`).** Nas palavras do dono: *"economizar fable, trocar  por qwen4"* — o papel de topo do §C7.6 sai do **Fable** e vai para o **Qwen 4 Max** (braço `Q4`), pelo braço externo, cobrindo o plano de bloco novo, a emenda com decisão de desenho e a auditoria do topo depois de junta (§C7 item 10(5)); **o Fable fica guardado**. As **4 leituras declaradas** do orquestrador (o cruzamento continua; tela continua no Claude; se o Qwen 4 faltar o topo cai para o Opus, declarado; o `planejador-mestre` não é invocado, e o corpo dele serve de base ao mandato do Q4) estão na decisão e entraram no contrato (`CLAUDE.md` e `AGENTS.md`, §C7 item 6) **neste PR**.
- **Os 4 cartões abertos ao dono:** `indice-rateio`, `plano-troca-tela`, `admin-quanto` e `esc-dialogos`. **O 5º, `antivirus-idade`, saiu da fila** às 07:56–07:59 como **"respondido no chat"**, com aviso no topo (a resposta é `D-DONO-2811-ANTIVIRUS-168H-PROVISORIO`), e **ficaram 4 abertos**. **Leitura do redator deste estado, declarada (§A6):** os 4 nomes são os 5 de `D-ORQUESTRADOR-2811-CARTOES-ABERTOS` menos o `antivirus-idade` — a fonte da manhã dá a contagem (4) e não repete a lista. O que cada um segura, as opções e o que vale até a resposta seguem naquela entrada. **Nenhum foi respondido por leitura declarada do orquestrador:** decisão do dono é limite, não sugestão (lição dos braços de 21/11), e o trecho de código que depende dela espera.
- **Os artefatos foram republicados com a manhã (07:56–07:59, fora do repositório):** o **estado v306** (o login no ar, o antivírus resolvido e as fatias em curso — **os nomes de recurso da nuvem que ainda estavam na linha "AWS" saíram**, porque o artefato é aberto a quem tem o link); as **decisões v19** (o cartão `antivirus-idade` fora da fila e 4 abertos); o **plano v14** (a linha do tempo das 03:00 às 09:30, as entregas e o que espera o dono). As respostas das páginas foram lidas: **nada novo desde 22:08 de 27/11**.
- **O DONO DECIDIU O MAPA (entre 12:28 e 12:30) — `D-DONO-2811-MAPA-SEM-TITULO`.** A pergunta foi feita **com o desenho de cada opção**, e o **conflito `D-MAPA-PIXEL` × `sb-04` foi registrado ANTES** dela (§A2, sem consolidação silenciosa). Nas palavras do dono: *"Sem título, como o seu desenho"* — **a opção que ele escolheu**. **O Mapa Operacional fica SEM título visível**, como no desenho de agosto; **o item amarelo na sidebar mostra onde a pessoa está**, e o **`h1` para leitor de tela continua**. Registrada em `controle/decisoes.md` neste PR, com os 2 lados do conflito.
- **A TRAVA DE RISCO foi consertada (entre 12:23 e 12:28; o comando não mediu a hora).** Os **2 filtros** passaram a **ignorar maiúsculas**. Medido com o padrão real da linha: `PermissionGuard.tsx`, `AuthProvider.tsx` e `TenantProvider.tsx` agora dão **JUNTA**; as páginas de Aprovações e do mapa e um doc dão **sem gatilho**. **Efeito declarado:** caminhos com "Tenant" maiúsculo — como as páginas de organização do #646 — **passam a subir**, que é o **lado seguro**. A ferramenta fica **fora do repositório**, com backup `.bak-2811`.
- **A LEITURA DAS CONTAS DE PRODUÇÃO (12:00, liberada, SÓ LEITURA, pelo túnel — sem ler senha nem hash; túnel fechado às 12:00:56):** há **2 contas** — a da **plataforma** e a da **organização de teste**; as **2 estão ativas, com senha e sem troca obrigatória**. A evidência ficou **fora do repositório**. (Repositório PÚBLICO: não entram aqui e-mail, nome de pessoa nem identificador de conta.)
- **A REVISÃO DESTE PR (#661) deu VOLTA às 12:23 — 0 ALTO, 4 MEDIO, 0 BAIXO** (`rev-661-cx2`, Codex, **cruzamento**): **R661-01** a fala do antivírus não estava literal; **R661-02** o estado parava em 11:26, quando a fonte já tinha mais; **R661-03** o contrato não dizia que a decisão nova prevalece sobre as regras antigas do Fable (no item 6 e no 6-bis); **R661-04** faltavam os links oficiais. **Os 4 foram consertados pelo sucessor `reg-2811-manha-fix-qw`** (lançado às 12:33), no **commit de conserto deste PR** — fato **posterior ao recorte das 12:33**, declarado aqui porque é fato deste próprio PR. A revisão mediu **sem achado**: o escopo (os 6 arquivos), o filtro de repositório público (**0**), o espelho `CLAUDE.md` × `AGENTS.md` (idêntico, SHA-256 igual), o gerador do índice 2× sem diff, `git diff --check` limpo e a guarda de caminho local (**3 testes, 3 pass, 0 fail**). **2 das 4 causas eram erro do orquestrador na fonte**, consertados por ele: a fala do antivírus corrigida em vez de literal (**12:15**) e a ausência dos links oficiais (**12:31**) — os 2 entram em `D-ORQUESTRADOR-DESVIOS-2811-MANHA`.
- **O DONO PEDIU A ARQUITETURA DE USO DO DEEPSEEK E DO QWEN (entre 12:30 e 12:31).** Nas palavras dele: *"Claude, vamos arquitetar o uso do DeepSeek e do qwen, Analise a documentação online de cada um para nós vermos os pontos fortes e fracos para definir o uso de cada."* **12:31 — o fluxo foi lançado**: as **fontes oficiais** do Qwen e do DeepSeek e o **histórico medido no projeto**, em paralelo; depois a síntese e a checagem adversarial. **Nada está decidido aqui:** o uso de cada plano segue como está até o dono decidir.
- **12:33 — 2 lançamentos no Qwen:** `reg-2811-manha-fix-qw` (**o conserto dos 4 achados do #661**, com a fonte carregada até o fim e a frase de prevalência no contrato) e `emenda3r1-marca-s1-q4` (**o topo**: a revisão 1 da Emenda 3, com a decisão do dono sobre o mapa e cada achado da crítica decidido).
- **O que este PR de registro levou ao repositório:** em `controle/decisoes.md`, **6 entradas** — as **4 decisões do dono** da manhã (`D-DONO-2811-ANTIVIRUS-168H-PROVISORIO`, `D-DONO-2811-TOPO-QWEN4`, `D-DONO-2811-QWEN-COTA-NOVA` e `D-DONO-2811-MAPA-SEM-TITULO`), o registro de fato dos horários e termos do plano **com os 4 links oficiais** (`D-ORQUESTRADOR-2811-PLANO-QWEN-TERMOS`) e os **6 erros** do orquestrador da manhã com a lição como a fonte a escreve (`D-ORQUESTRADOR-DESVIOS-2811-MANHA`); em `controle/pendencias.md`, **2 pendências novas** (`P-CLAMAV-VOLTA-72H`, `P-WEB-FAVICON-AUSENTE`) e **1 apenso** (`P-PLANOS-MODULOS-LEILAO-REVENDA-TEARDOWN-TEXT`); em `docs/status-geral.md`, **esta seção**, com a fonte carregada **até a l.7235, o fim do arquivo**; no contrato, **`CLAUDE.md` e `AGENTS.md` espelhados** no §C7 item 6 (o topo no Qwen 4 Max **e a frase de prevalência sobre o texto antigo do Fable**, sem apagar o que valia antes); e o **índice de pendências regenerado** por `controle/gerar-indice-pendencias.py`.

## 2026-12-12 — B-LEG-M10-04a em PR #862

A fatia 04a de reconciliação transacional do legado M02 está implementada no branch `feat/leg-m10-04a`: vistoria e mídia histórica são relidas no mesmo contexto RLS antes do commit, com erro sem conteúdo da origem. T04A-01 a T04A-10 e M04A-01 a M04A-03 foram medidos; o CI do PR ainda será conferido antes da entrega do dev. As fatias 04b e 04c aguardam as dependências do plano e não integram este PR.
