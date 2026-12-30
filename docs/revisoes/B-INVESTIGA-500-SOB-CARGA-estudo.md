# B-INVESTIGA-500-SOB-CARGA — estudo rastreado

**Bloco:** P-500-AUTHORIZATION-CONTEXT-SOB-CARGA → B-INVESTIGA-500-SOB-CARGA.
**Ordem do dono:** SÓ INVESTIGAR o erro 500 ao conferir permissão com o servidor cheio, 2–4 h. O conserto pede nova autorização (`decisoes-dono.md:2844`, item 3 de `D-DONO-2312-MAIS-QUATRO-AUTORIZACOES`, 23/12 14:43 SP).
**Origem operacional:** `pendencias-por-bloco.md:1946,1966`.

## Contexto do sintoma

Com o servidor sob carga, a rota que confere permissão respondia 500 no ponto em que o
contexto de permissão (RBAC persistente) é resolvido. O 500 era tratado pelo cliente como
erro definitivo.

## Causa provada (23/12 17:03, registro operacional)

Transação de permissão espera ~2 s por conexão e dura ~5 s; o pool único de 10 conexões
satura sob carga. A causa é de ESTRANGULAMENTO (servidor ocupado), não de defeito de
lógica nem de corrupção de estado.

## Decisão do dono

Somente investigar. O conserto virou bloco sucessor `B-500-SERVIDOR-CHEIO`, que pediu nova
autorização e foi implementado no PR #1169.

## Conserto do sucessor — código na main

`src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts:108-115` converte
falha TRANSITÓRIA do banco (P2028, P2034, P2024, 40P01, 40001, 55P03) em `503` com
`Retry-After: 2`, em vez de 500:

- a resposta 503 não é tratada como erro definitivo pelo cliente;
- o servidor apenas sinaliza "tente de novo".

## Prova

- **P4-01** — transitórios viram 503 com `Retry-After`, inclusive o caso `53300`; registrada
  no trem Z (#1196, #1290). Fonte: `censo3-2912.md:8`.
- **Conserto** — `persistent-rbac-context.middleware.ts:108-115` (commit `57023d090`),
  creditado ao B-500-SERVIDOR-CHEIO (#1169).

## Fecho

Investigação ENCERRADA com causa provada e conserto entregue no bloco sucessor autorizado.
Este estudo é o artefato rastreado que falta para o crédito Git do bloco.