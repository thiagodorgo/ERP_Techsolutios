import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'field_web_session_test.dart' show Transport, enter;

void main() {
  Future<FieldWebSession> prepare(
    WidgetTester tester,
    Transport transport, {
    bool logout = false,
  }) async => (await tester.runAsync(() async {
    final session = await enter(transport);
    if (logout) await session.logout();
    return session;
  }))!;

  Future<ProviderContainer> mount(
    WidgetTester tester,
    FieldWebSession session,
  ) async {
    tester.view.physicalSize = const Size(390, 812);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final source = ManualConnectivitySource();
    addTearDown(source.dispose);
    final container = ProviderContainer(
      overrides: [
        fieldWebSessionProvider.overrideWithValue(session),
        connectivitySourceProvider.overrideWithValue(source),
        fieldYardWebDestinationProvider.overrideWithValue(
          (client, access, online) => const Text('Operação do pátio de teste'),
        ),
        fieldTowWebDestinationProvider.overrideWithValue(
          (client, access, online) =>
              const Text('Operação do guincho de teste'),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const FieldWebApp(),
      ),
    );
    await tester.pumpAndSettle();
    return container;
  }

  testWidgets('T-13 endereço de operação sem sessão retorna a Entrar', (
    tester,
  ) async {
    final session = await prepare(tester, Transport(), logout: true);
    final container = await mount(tester, session);
    container.read(fieldWebRouterProvider).go('/patio');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('field-enter')), findsOneWidget);
    expect(find.text('Operação do pátio de teste'), findsNothing);
    // Calendário, copiar e colar saem em português também na página web.
    expect(
      MaterialLocalizations.of(
        tester.element(find.byKey(const Key('field-enter'))),
      ).cancelButtonLabel,
      'Cancelar',
    );
    expect(tester.takeException(), isNull);
  });
  testWidgets(
    'T-14 pátio abre destino; guincho sem permissão fica oculto e recusado',
    (tester) async {
      final session = await prepare(tester, Transport());
      final container = await mount(tester, session);
      expect(find.text('Operação do pátio de teste'), findsOneWidget);
      expect(find.text('Guincho'), findsNothing);
      container.read(fieldWebRouterProvider).go('/guincho');
      await tester.pumpAndSettle();
      expect(find.text('Operação do pátio de teste'), findsNothing);
      expect(
        find.text('Sua conta não tem acesso a esta operação.'),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('Sair'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('field-enter')), findsOneWidget);
      container.read(fieldWebRouterProvider).go('/patio');
      await tester.pumpAndSettle();
      expect(find.text('Operação do pátio de teste'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
  testWidgets('T-15 indisponibilidade da frente permanece fechada', (
    tester,
  ) async {
    final session = await prepare(tester, Transport());
    final source = ManualConnectivitySource();
    addTearDown(source.dispose);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          fieldWebSessionProvider.overrideWithValue(session),
          connectivitySourceProvider.overrideWithValue(source),
          fieldYardWebDestinationProvider.overrideWithValue(null),
          fieldTowWebDestinationProvider.overrideWithValue(null),
        ],
        child: const FieldWebApp(),
      ),
    );
    await tester.pumpAndSettle();
    expect(
      find.text('Esta operação ainda não está disponível neste endereço.'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });
  testWidgets('T-23 os dois canais mostram escolha e abrem o destino correto', (
    tester,
  ) async {
    final session = await prepare(tester, Transport()..tow = true);
    final container = await mount(tester, session);
    expect(find.text('Escolha sua operação'), findsOneWidget);
    await tester.tap(find.text('Guincho'));
    await tester.pumpAndSettle();
    expect(find.text('Operação do guincho de teste'), findsOneWidget);
    container.read(fieldWebRouterProvider).go('/operacoes');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Pátio'));
    await tester.pumpAndSettle();
    expect(find.text('Operação do pátio de teste'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
  testWidgets(
    'T-26 e-mail usa textarea como a autoridade, sem preenchimento automático',
    (tester) async {
      final session = FieldWebSession(
        config: const ApiConfig(),
        isOnline: () => true,
      );
      addTearDown(session.dispose);
      await mount(tester, session);
      final input = tester.widget<TextField>(
        find.byKey(const Key('field-email')),
      );
      expect(input.keyboardType, TextInputType.multiline);
      expect(input.autofillHints, isNull);
      expect(input.enableSuggestions, isFalse);
    },
  );
}
