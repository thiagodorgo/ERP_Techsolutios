// B-GRAVE-LOC-GATE-AUTORIDADE — o "aviso de localização" do authority-portal. Texto E versão moram JUNTOS neste
// arquivo: o BFF expõe os dois na consulta GET /location-notice, o aceite grava a versão vigente (comparada contra
// esta) e o censo 403 compara a versão aceita na credencial contra a vigente. Mudar o texto/regra ⇒ BUMPAR a versão
// (o aviso reabre para todas as credenciais sem migração — a coluna já gravou a versão ANTERIOR, que passa a diferir).

export const AUTHORITY_LOCATION_NOTICE_VERSION = "2026-12-14.v1";

export const AUTHORITY_LOCATION_NOTICE_TEXT = [
  "As operações realizadas neste portal são registradas e auditadas em nome da autoridade de trânsito credenciada.",
  "Ao acessar, você confirma que está atuando na unidade e na jurisdição vinculadas à credencial em uso e que as",
  "informações consultadas e as decisões tomadas refletem as condições verificadas no local da operação.",
].join(" ");