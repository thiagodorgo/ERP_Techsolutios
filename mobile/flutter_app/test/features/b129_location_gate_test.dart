// @dart=3.11

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final routerSource = File('lib/app/router.dart').readAsStringSync();
  final appSource = File('lib/app/app.dart').readAsStringSync();

  test(
    'T18 rotas protegidas usam allowlist fechada e incluem rota parametrizada real',
    () {
      expect(
        routerSource,
        contains('kRotasForaDoPortao'),
        reason: 'o roteador precisa ter uma única allowlist pública',
      );
      expect(
        routerSource,
        contains("'/location-gate'"),
        reason: 'o portão precisa ser uma das quatro rotas públicas',
      );
      expect(
        routerSource,
        contains("'/work-orders/:workOrderId'"),
        reason: 'a propriedade inclui a rota parametrizada real de uma OS',
      );
    },
  );

  test(
    'T20 sessão carregando falha fechada antes de montar rota protegida',
    () {
      expect(
        routerSource,
        isNot(contains('if (authAsync.isLoading) return null;')),
        reason: 'loading não pode entregar a rota protegida pedida',
      );
      expect(
        routerSource,
        contains('authAsync.isLoading'),
        reason: 'o estado carregando precisa ser tratado explicitamente',
      );
      expect(
        routerSource,
        contains("return '/location-gate';"),
        reason: 'rota protegida deve cair na forma neutra do portão',
      );
    },
  );

  test('T27 o aplicativo de produção monta o roteador protegido', () {
    expect(appSource, contains('ref.watch(appRouterProvider)'));
    expect(
      RegExp(r'\bappRouter\b').allMatches(appSource),
      isEmpty,
      reason: 'o app de produção não pode usar o roteador sem redirect',
    );
  });
}
