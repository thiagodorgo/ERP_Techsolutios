-- B-LEG-M14-03 — prova de verificação da mídia do arquivo. O leitor só entrega anexo quando
-- a integridade foi verificada E a checagem de conteúdo foi aprovada (download só depois da
-- verificação, decisão do dono). As marcas são gravadas pelo bloco 07 (ingestão/verificação);
-- migração aditiva: não toca linhas existentes, que permanecem indisponíveis até serem verificadas.
ALTER TABLE "historical_attachments"
  ADD COLUMN "integrity_verified_at" TIMESTAMPTZ(6),
  ADD COLUMN "content_check_approved_at" TIMESTAMPTZ(6);
