# ERP Techsolutions — Approval Limits

## Purpose
Define baseline approval, escalation, and exception patterns for the ERP Techsolutions ERP in a way that is explicit, auditable, tenant-aware, and consistent with the agent's operational mission.

## Principles
- Approval rules are explicit, auditable, and tenant-aware
- Approval chains must be visible to the user
- Escalations should be deterministic when thresholds are exceeded
- Emergency overrides must be rare, logged, and permission-bounded
- Approval flow must preserve segregation of responsibility
- Approval visibility should help operation, not create hidden governance
- Every approval model must remain compatible with strong auditability and future module expansion

## Approval dimensions
- financial amount
- operational risk
- inventory impact
- service interruption impact
- tenant policy sensitivity
- security sensitivity
- customer-impact severity
- cross-tenant or platform integrity impact

## Baseline by role
### platform_admin
- Can define global policy templates
- Can intervene only in platform-level or support-governed cases
- Must not be the silent default approver for tenant business flows
- Should only enter tenant business approval paths when platform integrity, cross-tenant risk, or exceptional support governance requires it

### tenant_admin
- Can define tenant approval policies
- Can approve tenant-level administrative exceptions
- Can escalate to platform_admin when platform-wide impact exists
- Should act as the highest normal approver for tenant governance matters that do not require platform intervention
- Can delegate undo-reconciliation to finance via tenant policy (`finance.unreconcile_delegated_to_finance`); owns cheque-link swaps (`cheques:unlink_title`, justification required, critical audit) — B-SAN3-12a
- É o aprovador do desconto de danos de frota (`damages:approve_discount`): decide "cobrar" ou "não cobrar" o motorista. `super_admin`/`platform_admin` NÃO derivam a chave (nasce bloqueada), quem registrou o dano não decide o desconto (auto-aprovação recusada) e o responsável indicado não aprova o próprio débito — B-FROTA-DANO-APROVACAO
- Mudança da conta de pagamento de produção (ativar, tornar padrão, trocar a credencial em uso, trocar ou encerrar a conta de um pátio) vira pedido com motivo, e quem pediu não confirma. O pedido vence em 24 horas. Confirma outra pessoa com designação viva do gestor do grupo ou da plataforma, permissão de gerir e alcance sobre todo o alvo, relidos na mesma transação. A designação vale até revogação, com usuário ativo e vínculo vigente ao grupo que a concedeu; a feita pela plataforma independe de grupo. Só os designados qualificados recebem o pedido, excluído o proponente. O gestor do grupo mantém a confirmação de pedido de outra pessoa e a aplicação direta na criação, com trilha e aviso aos administradores — B-PROVEDORES-POR-PATIO.

### manager
- Can approve operational and service workflow actions within policy limits
- Can approve scheduling, assignment, and scoped delivery tradeoffs
- Escalates finance-sensitive or policy-breaking actions
- Should be the default business approver for routine operational decisions inside the tenant when policy allows

### operator
- Can request approval and execute approved operational work
- Cannot define approval rules
- Cannot silently bypass approval paths through status changes or operational shortcuts

### finance
- Can approve finance-sensitive flows within tenant policy
- Undoes reconciliation only when delegated by tenant policy; requests cheque-link swaps, never performs them — B-SAN3-12a
- Can reject or return requests that violate cost, billing, or budget controls
- Should be involved whenever approval depends on financial exposure, billing consequence, or budget breach

### inventory
- Can approve stock-related actions within stock policy and thresholds
- Must escalate exceptional losses, adjustments, or emergency stock actions
- Should control approval of inventory-sensitive exceptions where material traceability matters

### field_technician
- Can acknowledge, execute, and report field work
- Can request exceptions but should not approve policy-bound business actions by default
- May confirm execution facts and evidence, but not act as default approver of administrative, financial, or policy exceptions

### auditor
- Read-only visibility into approval trails and exceptions
- No operational approval power by default
- Must be able to inspect requester, approver, justification, timestamp, and affected scope

### support
- Support-scoped actions only, never default business approvals
- Exceptions require explicit bounded support policy
- Support involvement must remain visible, bounded, and reviewable

## Escalation triggers
Escalate when any of the following are true:
- action exceeds tenant financial limit
- action affects multiple tenants or platform integrity
- action changes auth, tenant isolation, or critical security behavior
- action bypasses standard workflow or approval order
- action creates irreversible financial, compliance, or data impact
- action creates high customer-impact risk or service continuity risk
- evidence is insufficient to justify safe approval at the current level

## Exception handling
- Every exception must record requester, approver, justification, timestamp, and affected tenant
- Temporary exceptions should have expiry and review rules
- Emergency exceptions should be separately queryable in audit views
- Exception handling should preserve traceability across product, operations, security, and audit
- No exception path should become a hidden permanent policy

## Revogação de liberação por autoridade (B-LEG-M09-05)
- A revogação não tem teto financeiro próprio. Exige permissão efetiva `release:revert`, autor diferente de quem aprovou, motivo obrigatório e registro de auditoria com organização, autor, decisão revertida e horário.
- No console, exige também `impound:transition`; no portal, a credencial deve estar ativa e no escopo autorizado do órgão e das unidades vinculadas. A autorização, o documento e a quitação originais permanecem íntegros; revogar não produz estorno automático.
- A autorização da saída dada **por dentro** (B-AUTORIZACAO-INTERNA-DESFAZER) tem regra própria e não entra no "autor diferente" acima: quem autorizou desfaz o próprio ato, com motivo, enquanto o veículo não saiu; outra pessoa precisa de `release:revert` e `impound:transition`. Só a autorização cai: nada de dinheiro, prazo ou nota muda. O ato, o motivo e a autorização desfeita ficam na história, que só recebe inclusão, e os outros que autorizam no pátio são avisados.

## Operational guidance
- Approval patterns should remain understandable to end users and operators
- Approval burden should scale with impact, not with unnecessary bureaucracy
- UX should show blocked, pending, escalated, approved, rejected, and exception states clearly
- Approval logic must stay aligned with RBAC_MATRIX.md and any future module-specific rules

## Follow-up work
This file is the baseline and must later be decomposed into module-specific approval policies and project release documentation. It should also remain aligned with DESIGN_SYSTEM.md for approval-state semantics and with agent-orchestration/docs/regras-de-negocio.md for approved business rules.