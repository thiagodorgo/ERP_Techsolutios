// B-CONFIGURACOES-USUARIO (d4) — os códigos de recuperação do segundo fator: a janela da situação e o passo que mostra os
// códigos uma única vez. Gerar novos NÃO está ligado: falta decidir o que pedir antes (senha, código do celular ou os dois).
// Pendência P-CONFIG-USUARIO-CODIGOS-NOVOS; quando a resposta vier, a confirmação entra aqui e termina no `RecoveryCodesStep`.
import { useState } from "react";

import { AccountDialog } from "./AccountDialog";

/** Os códigos na tela, só na memória: a janela só fecha depois que a pessoa diz que guardou, porque eles não aparecem de novo. */
export function RecoveryCodesStep({ codes, onDone }: { readonly codes: readonly string[]; readonly onDone: () => void }) {
  const [kept, setKept] = useState(false);
  const close = () => {
    if (kept) onDone();
  };
  return (
    <AccountDialog title="Guarde os códigos de recuperação" onClose={close}>
      <p>Cada código vale uma vez e serve para entrar se você ficar sem o celular. Eles não aparecem de novo.</p>
      <ul className="cfg-codigos">
        {codes.map((item) => (
          <li key={item}>
            <code>{item}</code>
          </li>
        ))}
      </ul>
      <label className="cfg-marcar">
        <input type="checkbox" data-foco="" checked={kept} onChange={(event) => setKept(event.target.checked)} />
        Guardei os códigos em um lugar seguro
      </label>
      <div className="cfg-janela__acoes">
        <button type="button" className="pat-btn pat-btn--primary" disabled={!kept} onClick={close}>Concluir</button>
      </div>
    </AccountDialog>
  );
}

const remainingLabel = (count: number) => (count === 0 ? "Nenhum" : count === 1 ? "1 código" : `${count} códigos`);

export function RecoveryCodesDialog({ remaining, onClose }: { readonly remaining: number; readonly onClose: () => void }) {
  return (
    <AccountDialog title="Códigos de recuperação" onClose={onClose}>
      <div className="cfg-janela__colunas">
        <dl className="cfg__dados">
          <dt>Ainda valem</dt>
          <dd>{remainingLabel(remaining)}</dd>
          <dt>Uso</dt>
          <dd>Cada um vale uma vez</dd>
        </dl>
        <div>
          <p>Servem para entrar quando você está sem o celular. Digite um deles no lugar do código do aplicativo.</p>
          <p>Eles só aparecem quando o segundo fator é ativado. Por segurança, não dá para ver de novo os que você já tem.</p>
        </div>
      </div>
      <p className="cfg__nota">Ainda não é possível gerar novos códigos por aqui. Se os seus acabarem ou se perderem, fale com quem administra os usuários.</p>
      <div className="cfg-janela__acoes">
        <button type="button" className="pat-btn" data-foco="" onClick={onClose}>Fechar</button>
      </div>
    </AccountDialog>
  );
}
