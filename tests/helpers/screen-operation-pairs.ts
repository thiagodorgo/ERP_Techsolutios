import { screensForOperation } from "../../src/modules/navigation/screen-access.registry.js";

export type ResolvedScreenOperationCall = {
  readonly screenId: string;
  readonly method: string;
  readonly routeTemplate: string;
  readonly sourceFile: string;
};

export type ScreenOperationPairException = ResolvedScreenOperationCall & {
  readonly reason: string;
};

type OperationScreens = (
  method: string,
  routeTemplate: string,
) => readonly { readonly id: string }[];

function callKey(call: ResolvedScreenOperationCall): string {
  return JSON.stringify([call.screenId, call.method, call.routeTemplate, call.sourceFile]);
}

function describeCall(call: ResolvedScreenOperationCall): string {
  return `${call.screenId} · ${call.method} ${call.routeTemplate} · ${call.sourceFile}`;
}

export function screenOperationPairErrors(
  calls: readonly ResolvedScreenOperationCall[],
  exceptions: readonly ScreenOperationPairException[],
  operationScreens: OperationScreens = (method, routeTemplate) =>
    screensForOperation(method, routeTemplate, { routeTemplate: true }),
): string[] {
  const errors: string[] = [];
  const exceptionIndexes = new Map(exceptions.map((exception, index) => [callKey(exception), index]));
  const usedExceptions = new Set<number>();

  for (const call of calls) {
    const screens = operationScreens(call.method, call.routeTemplate);
    if (screens.length === 0 || screens.some((screen) => screen.id === call.screenId)) continue;

    const index = exceptionIndexes.get(callKey(call));
    if (index === undefined) {
      errors.push(`Ligação de tela ausente: ${describeCall(call)}`);
      continue;
    }

    usedExceptions.add(index);
    if (exceptions[index].reason.trim() === "") {
      errors.push(`Exceção sem motivo: ${describeCall(call)}`);
    }
  }

  for (const [index, exception] of exceptions.entries()) {
    if (!usedExceptions.has(index)) {
      errors.push(`Exceção sem uso: ${describeCall(exception)}`);
    }
  }

  return errors;
}
