-- B-LEG-M12-09 — Departamento vira Equipe administrativa (decisao 8 = recomendacao A).
-- Aditivo: Team ganha o tipo operacional (padrao) ou administrativo. Sem carga de dados aqui.
ALTER TABLE "teams" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'operational';