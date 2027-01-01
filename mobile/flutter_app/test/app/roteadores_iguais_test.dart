// O app monta o `appRouterProvider`; os testes de tela usam a cópia sem sessão
// (`appRouter`). Uma rota só na cópia passa nos testes e não abre no aparelho:
// foi o que aconteceu com a lista da vistoria de pátio.
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

/// Rotas que só existem com a sessão viva, então a cópia de teste não as tem.
const _soComSessao = {
  '/second-factor',
  '/location-gate',
  '/web-only',
  // D-DONO-0101: a navegação e a operação do pátio dependem do acesso vivo.
  '/work-orders/:workOrderId/navigate',
  '/field-operations',
  '/yard-operation',
  '/yard-operation/checklists/:checklistId/run/damage-map',
  '/yard-operation/checklists/:checklistId/run/acknowledgement',
};

List<String> _caminhos(List<RouteBase> rotas, [String pai = '']) => [
  for (final rota in rotas)
    if (rota is GoRoute) ...[
      _completo(pai, rota.path),
      ..._caminhos(rota.routes, _completo(pai, rota.path)),
    ] else
      ..._caminhos(rota.routes, pai),
];

String _completo(String pai, String caminho) =>
    caminho.startsWith('/') ? caminho : '$pai/$caminho';

void main() {
  test('o roteador do app e a cópia dos testes têm as mesmas rotas', () {
    TestWidgetsFlutterBinding.ensureInitialized();
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final doApp = _caminhos(
      container.read(appRouterProvider).configuration.routes,
    );
    final deTeste = _caminhos(appRouter.configuration.routes);

    expect(doApp, contains('/work-orders'), reason: 'controle positivo');
    expect(
      deTeste.toSet().difference(doApp.toSet()),
      isEmpty,
      reason: 'rota só na cópia dos testes: não abre no aparelho',
    );
    expect(doApp.toSet().difference(deTeste.toSet()), _soComSessao);
    expect(doApp.toSet().length, doApp.length, reason: 'rota repetida');
  });
}
