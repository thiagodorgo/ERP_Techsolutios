# B-LOC-GATE-APP — localização é condição para entrar no app de guincho

## Decisão

P1–P6 = alternativa (a), conforme `D-DONO-0412-LOCALIZACAO-PRE-REQUISITO`.

## Escopo

- Gate local para pessoas com `field_location:send`.
- Aviso `2026-12.b-loc-gate.v1`, permissão durante o uso, precisão exata e localização do aparelho ligada.
- Rotas públicas fechadas: `/splash`, `/login`, `/change-password`, `/location-gate`.
- Sem localização em segundo plano, dependência, migração ou mudança backend.

## Validação

- Flutter: formato, análise e suíte no job `flutter` do GitHub.
- Backend: TB1–TB4 em memória; TB1-db/TB2-db/TB4-db em PostgreSQL, sem skip.
- Mutações do plano e bateria do CI registradas no diário externo do executor.
