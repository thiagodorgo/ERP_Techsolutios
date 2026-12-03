# B-CENSOS-DERIVADOS — contadores de censo derivados

Objetivo: derivar cardinalidades, seleção e artefatos sem enfraquecer expectativas independentes de permissão, RLS, T13, execução CI e medição financeira.

Escopo permitido: somente os caminhos enumerados em `plano-censos-0212.md`, reproduzidos no mandato externo do dev. `prisma/**`, regras de produto, cálculos financeiros, lockfiles, `.env*` e `Kpis/**` permanecem proibidos.

Aceite: typecheck específico dos testes; alvos pontuais verdes; testes PostgreSQL sem pulo no CI; descoberta sem perda da seleção-base; geração financeira determinística; build e import do módulo na imagem; M01–M14 vermelhas e imediatamente restauradas; CI inteiro verde. Não fazer merge.
