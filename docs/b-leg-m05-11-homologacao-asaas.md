# B-LEG-M05-11 · F0 — Dossiê de homologação do provedor de split (Asaas)

> **Atualização F2 (2026-12-18):** este dossiê permanece como registro histórico da F0, mas o desenho executável foi
> substituído pela decisão do dono de usar **uma única conta Stripe**, sem Stripe Connect e sem split nativo. A divisão
> YARD/MANAGER/PLATFORM_MARGIN passa a ser ledger interno do ERP. As fontes oficiais e o contrato vigente estão em
> `docs/b-leg-m05-11-stripe-conta-unica.md`. Nada neste documento habilita Asaas ou split nativo.

> Entrega da fatia F0 do bloco B-LEG-M05-11 (split de cobrança do pátio no provedor de pagamento). Dinheiro de
> terceiros + superfície externa → **fail-closed em tudo**. Este dossiê é a porta de entrada do bloco: nenhum código de
> adaptador (F2) ou execução de sandbox (F5) começa antes de as capacidades estarem **provadas por documentação oficial
> + sandbox**. O dossiê é entrega do PR **mesmo quando o resultado é PARE** (plano §4.4).

## 0. Veredito desta fatia: **PARE — pré-requisito operacional ausente**

A homologação **não foi comprovada** nesta fatia porque o pré-requisito operacional **credencial de sandbox do
provedor** (e, se exigida pela conta, a **habilitação comercial de split**) **não foi fornecido a este dev**, e a
política do bloco **proíbe qualquer chamada a serviço externo** sem essa credencial e sem junta. Logo, a coluna
"sandbox" de todas as capacidades abaixo está **NÃO PROVADA**, e a regra de **reprovação automática** do plano (§4.3)
se aplica: sem prova de uma capacidade, o Asaas está **reprovado para este bloco até prova em contrário**.

Isto **não** reprova o provedor em definitivo — apenas registra que a prova **ainda não pôde ser produzida**. A
escalada é a do plano (R2.2): a pergunta ao dono é **A** trocar pelo provedor do catálogo fechado que comprove todas as
capacidades (recomendação, após dossiê oficial + sandbox), ou **B** suspender M05-11 e os dependentes (02/04/10 e
M04-05) até haver provedor apto. **Nenhuma opção entra por silêncio; até a resposta, F2–F5 ficam paradas.** Não se
propõe repasse posterior (D2 proíbe).

**O que esta fatia entregou mesmo assim:** o contrato da porta irmã (F1), os erros fail-closed e os testes de contrato
contra um fake — a camada que **não depende** da homologação para ser definida e provada. O que depende do provedor real
(adaptador, execução sandbox) fica bloqueado e declarado.

## 1. Escopo da prova e fonte

- Catálogo fechado do repositório (`src/modules/subscription-billing/providers/provider.catalog.ts`): pagamento =
  `asaas`, `iugu`, `mercadopago`. Hosts por ambiente já registrados; sandbox e produção são **contas e hosts
  separados** no Asaas. **Nenhum host de produção é usado aqui.**
- A prova de cada capacidade exige **documentação oficial** (com data, URL e versão consultadas) **+** sandbox (conta de
  teste, credencial do cofre, nunca dado real — CPF/placa/nome/valor real nunca em sandbox).
- Este dev **não consultou o painel/documentação autenticada** nem o sandbox: sem credencial e sem autorização de
  chamada externa, qualquer linha "provado" seria falsa. As linhas abaixo ficam **A CONFIRMAR** (documentação) e **NÃO
  PROVADO** (sandbox), para que F2/F5 as preencham com evidência real.

## 2. Matriz capacidade × evidência (6 capacidades obrigatórias do contrato — plano §5 / `PLANO/M05.md:558`)

| # | Capacidade (método do contrato irmão) | Documentação oficial | Sandbox | Situação |
|---|---|---|---|---|
| C1 | Criar cobrança com **split por recebedor** (`createSplitCharge`) | A CONFIRMAR em F2/F5 | NÃO PROVADO | pendente |
| C2 | **Confirmar crédito por recebedor** (`getSplitStatus`; `paid` global ≠ crédito individual) | A CONFIRMAR | NÃO PROVADO | pendente |
| C3 | **Transferência entre recebedores** (acerto D3 gestora→pátio, `transferBetweenRecipients`) | A CONFIRMAR | NÃO PROVADO | pendente |
| C4 | **Estorno/reversão proporcional por recebedor** com referência da conta do destino (`refundSplit`) | A CONFIRMAR | NÃO PROVADO | pendente |
| C5 | **Webhook assinado** com evento **por recebedor** (crédito/estorno/transferência) + reconsulta (`verifyWebhook` + `getSplitStatus`) | A CONFIRMAR | NÃO PROVADO | pendente |
| C6 | **Tarifa real** por transação devolvida pelo provedor (transportada em `providerFeeCents`, campo próprio, nunca recalculada; distinta da margem da plataforma, que é destino `PLATFORM_MARGIN`) | A CONFIRMAR | NÃO PROVADO | pendente |

Nenhuma linha por hipótese: toda célula "A CONFIRMAR"/"NÃO PROVADO" é um item que F2/F5 têm de fechar com evidência
(doc datada + corpo de sandbox), ou o bloco PARA (§4.3).

## 3. Os 9 cenários de aceite de homologação (sandbox — plano §11 / `PLANO/M05.md:561`)

Todos **NÃO PROVADOS** nesta fatia (sem credencial de sandbox). Cada um exige leitura de valores por destino
**antes/depois** da operação:

1. Parcial recebido **sem** nenhum crédito/distribuição aos recebedores. — NÃO PROVADO
2. Quitação criando/confirmando o split **uma única vez**. — NÃO PROVADO
3. Crédito individual por recebedor. — NÃO PROVADO
4. Acerto só para conta **apta** (ACTIVE). — NÃO PROVADO
5. Estorno parcial **proporcional**. — NÃO PROVADO
6. **Chargeback** por recebedor. — NÃO PROVADO
7. Redução/cancelamento do **hold** ainda não liberado. — NÃO PROVADO
8. **Margem** em destino próprio (2,5% × R$100,00 → pago R$102,50; PLATFORM_MARGIN 2,50; pátio/gestora iguais ao caso
   sem fatia; percentual vazio/zero = sem fatia). — NÃO PROVADO
9. Reenvio **idempotente** (mesmo estorno/release 2× → um único evento, um único valor, referência estável). — NÃO
   PROVADO

> Observação sobre o cenário 8 — DOIS carregadores distintos (EM-PR894-A1A2, conserto de A1; revoga a leitura única
> E-3): a **tarifa real do provedor** e a **margem da plataforma** nunca compartilham campo. A tarifa viaja em
> `providerFeeCents` (campo próprio, inteiro ≥ 0, o corte do provedor — não é recebedor). A margem é destino
> **`PLATFORM_MARGIN`** em `destinations`, com `recipientRef` da conta de split **própria da plataforma** (não do
> tenant). O invariante de entrada é `Σ(destinos, inclusive PLATFORM_MARGIN) + providerFeeCents === valor`, contando
> tarifa e margem **uma única vez cada** e sem os confundir. O destino PLATFORM_MARGIN é **isento** da checagem de
> propriedade do tenant (a conta é da plataforma); a titularidade é garantida pelo servidor (F3). A **base** da margem
> é o **valor devido** (YARD + MANAGER), decidida pelo dono (P-894): `roundHalfUp(valor devido × percentual/100)`, com
> percentual em string decimal de 0 a 100 (≤ 6 casas, sem float); vazio/nulo/0 → margem 0 e o pagador é o único a somar
> a fatia. O sandbox tem de comprovar que o provedor sustenta esse desenho (margem em destino próprio da plataforma,
> tarifa real devolvida à parte) sem embutir a margem em parte alheia.

## 4. Pré-requisitos operacionais (do dono/orquestrador, não deste dev)

- Credencial de **sandbox** do Asaas no cofre (`src/modules/subscription-billing/vault/`), por ambiente; nunca de
  produção, nunca em arquivo versionado, nunca em log/payload público.
- Se a conta Asaas exigir **habilitação comercial de split**, isso é pré-requisito operacional registrado — não decisão
  técnica do dev.
- Enquanto o pré-requisito não chega, **F5 não roda** e o bloco **não homologa** (plano §16).

## 5. O que cabe à próxima fatia (quando a credencial existir)

- F2: adaptador homologado implementa a porta irmã e, para **cada** linha da matriz §2, grava a evidência de sandbox
  (corpo de requisição/resposta, sem segredo, com referência opaca por destino).
- F5: executa os 9 cenários §3 em sandbox, com leitura antes/depois por destino, e versiona o dossiê final.
- Qualquer capacidade da matriz que **não** feche com prova → **PARE** e pergunta ao dono (A/B acima); a pergunta fica
  **parada**, o trecho que depende dela **espera**.

## 6. Comparativo documental do catálogo fechado (A3 / plano §4.1/4.3)

> Fontes **públicas (não autenticadas)** da documentação de desenvolvedor de cada provedor do catálogo fechado,
> consultadas em **2026-12-14** (UTC). Isto **completa a coluna "documentação" da matriz §2 no nível do que a doc
> pública afirma**; **não substitui** a prova de sandbox (credencial + corpo de resposta), que segue **NÃO PROVADA**
> (§0/§2) até F2/F5. Nenhum valor/tarifa real, segredo ou dado pessoal aqui — só o que a doc pública descreve.

| Capacidade | Asaas (doc pública) | iugu (doc pública) | Mercado Pago (doc pública) |
|---|---|---|---|
| Split por recebedor | Sim — por `walletId`, `fixedValue` ou `percentualValue`, combináveis numa cobrança | Sim — array `splits` com `recipient_account_id`, `cents` ou `percent` (por meio: boleto/cartão/Pix) | Sim — divisão do valor da transação entre as partes (mecânica não detalhada na landing) |
| Transferência entre recebedores | **Não documentado** na página de split (resíduo fica com o criador) | Não documentado nesta página (guia de split à parte) | Não detalhado na landing |
| Estorno proporcional por recebedor | Estorno da cobrança **estorna as transferências vinculadas**; proporcional/parcial não descrito | Não descrito nesta página | **Não coberto** no conteúdo da landing |
| Webhook por recebedor | Sim — evento `PAYMENT_SPLIT_DONE` por split liquidado, com `additionalInfo.splitId` | Não descrito nesta página (há seção de webhooks à parte) | Webhooks/IPN listados na navegação; conteúdo não detalhado |
| Tarifa real do provedor (campo próprio) | Split calculado sobre `netValue` (líquido após tarifas); alocação da tarifa entre destinos não explicada | `commission_cents`/`commission` e `permit_aggregated` (percentual+fixo) citados sem detalhar quem arca | Plataforma trata "taxas, impostos e divisão de comissões"; configuração não detalhada |

**Fontes (URLs públicas):**
- Asaas — Split de pagamentos: `https://docs.asaas.com/docs/split-de-pagamentos` (consultado 2026-12-14).
- iugu — referência da API, criação de fatura com `splits`: `https://dev.iugu.com/reference/criar-fatura` (consultado 2026-12-14).
- Mercado Pago — Split de pagamentos (landing): `https://www.mercadopago.com.br/developers/pt/docs/split-payments/landing` (consultado 2026-12-14).

**Leitura para a decisão do dono (A/B do §0), declarada como tal:** as três docs públicas afirmam **split por
recebedor**, mas **nenhuma comprova na página pública** o conjunto completo que o bloco exige — em especial
**estorno proporcional por recebedor** e **transferência entre recebedores** (C3/C4) e a **tarifa real devolvida à
parte** (C6). Isso **não decide** provedor: a prova vinculante continua sendo doc oficial datada **+ sandbox** por
capacidade (§2/§3), que exige a credencial ausente. O comparativo apenas registra o ponto de partida documental.
