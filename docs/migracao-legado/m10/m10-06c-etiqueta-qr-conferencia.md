# M10-06c — Conferência da etiqueta QR (fecho por prova)

Emenda 28/12 22:38 · D-DONO-2712-APP-NAVEGADOR-AVISOS-QR, item 4 (P-ETIQUETA-TOKEN-OPACO = A).

A fatia 06c deixou de criar token aleatório/tabela de hash/revogação. O QR da etiqueta do veículo continua
sendo o **código assinado** de B-PATIO-ETIQUETA-QR; a etiqueta já impressa continua valendo e a leitura exige
login, permissão e acesso ao pátio. Este documento apenas **confere** o que já foi entregue, com prova `arquivo:linha`.

## 1. O que B-PATIO-ETIQUETA-QR já entrega

| Entrega | Prova |
|---|---|
| Emissão: `GET /impound-processes/:processId/qr-label`, só com `impound:read` | `src/modules/impound/impound.routes.ts:889-895` |
| Resolução: `GET /impound-qr/:code`, só com `impound:read` | `src/modules/impound/impound.routes.ts:896-901` |
| Assinatura HMAC-SHA256; subchave derivada do `PORTAL_LOG_SECRET` existente (nenhum segredo novo) | `src/modules/impound/impound.qr-code.ts:20-22,54-58` |
| Verificação com `timingSafeEqual`; código adulterado ou de outro servidor → `undefined` → 404 | `src/modules/impound/impound.qr-code.ts:60-82` |
| Escopo: emissão e resolução passam por `requireScopedProcess` (cross-tenant → 404, sem vazar existência) | `src/modules/impound/impound.document.service.ts:539-550` |
| Leitura de campo (app): mesmo verificação escopada à OS atribuída do ator | `src/modules/work-orders/work-order-field-qr.ts:35-48` |
| Testes: 5 suítes frontend + 3 suítes backend (app-read-only, field-db, scope-db) | `frontend/tests/b-patio-etiqueta-qr-{adapter,format,imprimir,test}.test.tsx`, `tests/b-patio-etiqueta-qr-{app-read-only,field-db,scope-db}.test.ts` |

## 2. O QR NÃO carrega placa, documento, nome nem organização (prova)

O código impresso é o literal `v1.<base64url(processId)>.<base64url(hmac)>` — apenas o UUID opaco do processo
e uma assinatura que prova emissão pelo servidor. Nenhum dado de negócio entra no payload:

- Comentário de invariante: *"o código impresso na etiqueta NUNCA carrega placa, Renavam, nome, tenant_id,
  path, token nem dado pessoal"* — `src/modules/impound/impound.qr-code.ts:3-5`.
- `signImpoundQrCode` monta o código com `processId` + HMAC, e nada mais — `src/modules/impound/impound.qr-code.ts:54-58`.
- `verifyImpoundQrCode` só aceita `processId` que seja UUID após decodificar base64url; qualquer outro conteúdo é rejeitado — `src/modules/impound/impound.qr-code.ts:60-72`.
- O rótulo impresso (TEXTO ao lado do QR) pode mostrar a placa — `frontend/src/modules/patios/processes/qr-label/format-qr-vehicle-label.ts:1-11` — mas isso é o campo legível da etiqueta, não o código QR.

Prova funcional independente: o ensaio `T-06G-01` assere que o código gerado NÃO contém placa (`E2E1A11`),
documento (`12345678901`) nem Renavam (`98765432109`), resolve ao mesmo processo e é recusado sob outra chave —
`tests/b-leg-m10-06g-e2e.test.ts` (verde na máquina, branch `feat/af-provas-finais`).

## 3. Veredito

**CONFERIDO.** B-PATIO-ETIQUETA-QR já entrega o fluxo assinado/opaco exigido pela decisão; o QR não carrega
placa, documento, nome nem organização. A 06c fecha **sem código novo**.