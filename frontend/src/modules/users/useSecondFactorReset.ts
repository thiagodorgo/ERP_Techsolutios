import { useCallback, useRef, useState } from "react";

import { interpretSecondFactorResetError } from "./users.adapter";
import { resetUserSecondFactor } from "./users.service";
import type { UsersApiContext } from "./users.types";

// B-GRAVE-M11-2FA-RESET — o estado da redefinição do 2º fator. Espelha `usePasswordReset`, com uma
// diferença de fundo: aqui NÃO existe valor secreto a revelar. O `done` carrega só contagens; o
// autenticador novo é cadastrado pela própria pessoa no próximo acesso (cadastro forçado do 05F).
export type SecondFactorResetState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "done"; readonly revokedEnrollments: number; readonly revokedSessions: number; readonly affectedPatios: number }
  | { readonly status: "error"; readonly message: string };

const IDLE: SecondFactorResetState = { status: "idle" };

export function useSecondFactorReset(context: UsersApiContext) {
  const [state, setState] = useState<SecondFactorResetState>(IDLE);
  // Trava de pedido em voo: um clique duplo não dispara dois resets (o segundo seria idempotente, mas
  // reportaria contagens zeradas e confundiria quem operou).
  const inFlight = useRef(false);
  // Guarda de pedido velho: a resposta que chega depois do `dismiss()` não reabre o diálogo nem
  // reaparece na tela.
  const generation = useRef(0);

  const reset = useCallback(
    async (userId: string) => {
      if (inFlight.current) return;
      inFlight.current = true;
      const current = ++generation.current;
      setState({ status: "loading" });
      try {
        const result = await resetUserSecondFactor(context, userId);
        if (current !== generation.current) return;
        setState({
          status: "done",
          revokedEnrollments: result.revokedEnrollments,
          revokedSessions: result.revokedSessions,
          affectedPatios: result.affectedPatios,
        });
      } catch (error) {
        if (current !== generation.current) return;
        setState({ status: "error", message: interpretSecondFactorResetError(error) });
      } finally {
        inFlight.current = false;
      }
    },
    [context],
  );

  const dismiss = useCallback(() => {
    generation.current += 1;
    setState(IDLE);
  }, []);

  return { state, reset, dismiss };
}
