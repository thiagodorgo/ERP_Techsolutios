import { ShieldAlert, ShieldCheck } from "lucide-react";
import type { CSSProperties } from "react";

import { formatDateTime, truncateHash } from "../processes.adapter";
import type { VerifyResult } from "../processes.types";
// Selo de integridade (I2) — a UI expõe a verificação da cadeia de hash do backend (GET /verify). NÃO recomputa:
// valid → verde "Cadeia íntegra (N eventos)"; inválido → vermelho "Adulteração detectada no evento #brokenAt".
// §2.8: headHash é PROVA (exibido truncado, não é segredo).


export function IntegritySeal({ verify, loading }: { readonly verify: VerifyResult | null; readonly loading?: boolean }) {
  if (loading && !verify) {
    return (
      <div className="ondas-integrityseal-1"  aria-busy="true">
        <ShieldCheck size={18} aria-hidden />
        <div>
          <strong>Verificando a integridade da cadeia…</strong>
        </div>
      </div>
    );
  }

  if (!verify) {
    return (
      <div className="ondas-integrityseal-1" >
        <ShieldCheck size={18} aria-hidden />
        <div>
          <strong>Verificação de integridade indisponível no momento.</strong>
        </div>
      </div>
    );
  }

  // A atualização automática não refaz a conferência: o selo diz de quando ela é.
  const checked = verify.checkedAt ? ` · Conferida em ${formatDateTime(verify.checkedAt)}` : "";
  const plural = (n: number) => (n === 1 ? "evento" : "eventos");

  if (verify.valid) {
    return (
      <div className="ondas-integrityseal-2"  role="status">
        <ShieldCheck size={18} aria-hidden />
        <div>
          <strong>{`Cadeia íntegra (${verify.eventCount} ${plural(verify.eventCount)})`}</strong>
          <div className="ondas-integrityseal-3" >{`Selo: ${truncateHash(verify.headHash)}${checked}`}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="ondas-integrityseal-4"  role="alert">
      <ShieldAlert size={18} aria-hidden />
      <div>
        <strong>{verify.brokenAt != null ? `Adulteração detectada no evento #${verify.brokenAt}` : "Adulteração detectada"}</strong>
        <div className="ondas-integrityseal-3" >{`Cadeia verificada em ${verify.eventCount} ${plural(verify.eventCount)} · Selo: ${truncateHash(verify.headHash)}${checked}`}</div>
      </div>
    </div>
  );
}

export default IntegritySeal;
