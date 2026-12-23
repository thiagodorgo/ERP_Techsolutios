# B-LEG-M05-11 · F2 — Stripe em conta única e ledger do ERP

## Decisão executada

O MVP cobra o valor integral em uma única conta Stripe da plataforma. O ERP mantém um snapshot imutável das partes
YARD, MANAGER e PLATFORM_MARGIN e da tarifa esperada. Stripe Connect, contas conectadas, split nativo e repasse
automático ao parceiro ficam desligados. Todos os métodos da porta de split falham com
`native_split_disabled_mvp` antes da rede.

O cliente não envia conta, `recipientRef`, organização, pátio, tarifa, margem ou partes. Organização e usuário vêm do
ator autenticado; o pátio e os destinatários são resolvidos no servidor a partir da intenção. A referência externa é
opaca e derivada do fingerprint persistido. Esta regra fecha `P-894-RECIPIENTREF-SERVIDOR`.

## Fontes oficiais consultadas

Consulta documental em 2026-12-18 UTC, sem credencial e sem chamada externa:

- Payment Intents API: `https://docs.stripe.com/api/payment_intents` — documentação contínua, sem versão editorial
  declarada na página; a integração usa `POST /v1/payment_intents` form-encoded e chave `Idempotency-Key` estável.
- Idempotent requests: `https://docs.stripe.com/api/idempotent_requests` — documentação contínua, sem versão editorial
  declarada; reenvio da mesma operação conserva a mesma chave.
- Balance transaction object: `https://docs.stripe.com/api/balance_transactions/object` — documentação contínua, sem
  versão editorial declarada; o campo `fee` é a tarifa efetiva reconsultada pelo servidor.
- Webhooks/signatures: `https://docs.stripe.com/webhooks/signature` — documentação contínua, sem versão editorial
  declarada; pertence à F4, que tratará o webhook somente como sinal e reconsultará a API antes da baixa.

As páginas públicas não declaram uma versão editorial estática. A versão da API da conta é uma configuração
operacional externa e deve ser fixada no ambiente antes da homologação; não é inventada nem gravada neste repositório.
Com isso, `P-894-DOSSIE-F0-FONTES` fica fechada quanto a data, URL e estado de versão, sem alegar sandbox executado.

## Tarifa global versionada

`BillingProviderTariff` é global da plataforma, append-only e sem seed de preço. Só
`platform:billing-providers:manage` lista ou cria versões. Dimensões: Stripe/BRL, Pix, boleto ou cartão; cartão exige
região e 1–12 parcelas. Sem versão vigente, a cobrança falha antes de ledger, outbox ou rede.

O gross-up usa somente inteiros: `fee(gross) = fixed + ceil(gross × rate / 100000000)` e escolhe o menor bruto cujo
líquido cobre `serviceDue + platformMargin`. O snapshot conserva versão, dimensões, valores e fingerprint; replay nunca
relê a tarifa vigente.

## Reconciliação

Tarifa efetiva ausente ou diferente abre uma única `BillingProviderReconciliation` por ledger, sem liquidar, recobrar
ou alterar pagador, total ou partes. `platform:billing:read` consulta; `platform:billing:settle` registra uma decisão
filha imutável e fecha OPEN→CLOSED sem efeito monetário automático. A fila de reconciliação é global e sem RLS,
como `billing_statement_refs`; somente as rotas do Console da Plataforma a expõem.

## Travas do adaptador antes de ligar o Stripe

Consulta documental em 2026-12-23, sem credencial e sem chamada à API:

- **Tarifa efetiva:** `latest_charge` vem como id e é nulo até a primeira tentativa de confirmação; por isso `getCharge`
  pede `expand[]=latest_charge.balance_transaction`. O `balance_transaction` também pode ser nulo (captura assíncrona).
  Tarifa ausente, inválida ou em moeda diferente de BRL fica ausente e segue para a reconciliação; nunca vira zero.
- **Reembolso:** antes do POST, o adaptador relê a cobrança com `expand[]=latest_charge`. Exige BRL, `amount_received`
  positivo e `amount_refunded` conhecido, e recusa o valor que passar de `amount_received - amount_refunded`. Assim,
  vários parciais somados não passam do recebido. Em toda recusa não há POST. Entre a leitura e o POST, o Stripe é a
  autoridade: ele também recusa reembolso acima do saldo restante.
- **Busca por referência:** página sem lista, ou com qualquer valor ausente, zero, negativo, fracionário ou inseguro,
  falha inteira. Não sai lista parcial nem candidato de valor zero.

Fontes: `https://docs.stripe.com/api/payment_intents/object`, `https://docs.stripe.com/api/charges/object`,
`https://docs.stripe.com/api/refunds/create`, `https://docs.stripe.com/api/expanding_objects` e
`https://docs.stripe.com/api/balance_transactions/object`.

O item `balance_transaction_refetch_for_fee` sai da lista pendente do adaptador; `confirmation_event_delay` continua
pendente de homologação. O Stripe segue desligado: nenhuma destas travas o liga.

Limites conhecidos, a resolver antes de ligar:

- O reembolso não envia chave de idempotência, porque a porta comum não a
  recebe. Se a resposta de um parcial se perder e ele for repetido, o segundo parcial é aceito enquanto couber no saldo.
- A busca por referência usa a API de busca do Stripe, que não garante ver uma cobrança recém-criada
  (`https://docs.stripe.com/search`, atualização dos dados). Lista vazia logo depois de um POST não prova ausência.
