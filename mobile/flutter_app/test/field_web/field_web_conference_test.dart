import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_access.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_login_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'field_web_session_test.dart' show Transport, enter;

class RefusingTransport extends Transport {
  @override
  Future<ResponseBody> fetch(options, stream, cancelFuture) async {
    if (options.path == '/operation') {
      return ResponseBody.fromString(
        '{"error":{"code":"permission_denied"}}',
        403,
        headers: {
          Headers.contentTypeHeader: ['application/json'],
        },
      );
    }
    return super.fetch(options, stream, cancelFuture);
  }
}

void main() {
  test('C01-T1 recusa 403 remove os acessos da operação', () async {
    final session = await enter(RefusingTransport());
    expect(session.access?.yard, isTrue);
    await expectLater(
      session.createClient().get('/operation'),
      throwsA(isA<DioException>()),
    );
    expect(session.access, isNull);
    expect(session.notice, contains('não tem acesso'));
  });

  test('C01-T2 bootstrap divergente descarta a projeção anterior', () async {
    final transport = Transport();
    final session = await enter(transport);
    expect(session.access?.yard, isTrue);
    transport.tenant = 'unexpected-org';
    await expectLater(session.reloadAccess(), throwsFormatException);
    expect(session.access, isNull);
    expect(session.session?.user.tenantId, 'org-test');
    expect(
      () => FieldWebAccess.fromBootstrap({
        'data': {
          'tenant': {'id': 'org-test'},
          'user': {'id': 'unexpected-user'},
          'access': {
            'yard': {'enabled': true},
          },
        },
      }, session.session!),
      throwsFormatException,
    );
  });

  testWidgets('C01-T3 login contém só campos, ações e avisos necessários', (
    tester,
  ) async {
    final session = await tester.runAsync(() => enter(Transport()));
    await tester.pumpWidget(
      MaterialApp(home: FieldWebLoginScreen(session: session!, online: true)),
    );
    expect(find.text('Entrar'), findsNWidgets(2));
    expect(
      find.textContaining('Use o mesmo acesso do aplicativo.'),
      findsNothing,
    );
    expect(find.textContaining('O acesso vale até você sair'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
