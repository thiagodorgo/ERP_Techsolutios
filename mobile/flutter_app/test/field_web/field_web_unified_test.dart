import 'dart:async';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_authority.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority_web/authority_web_scope.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'field_web_session_test.dart' show Transport;
import '../features/authority_web/authority_web_envio_test.dart'
    show AuthorityWebTestTab;

class UnifiedTab {
  UnifiedTab({
    bool yard = false,
    bool tow = false,
    bool authority = false,
    Set<String> capabilities = const {'profile'},
  }) {
    grantsAuthority = authority;
    transport = Transport()
      ..yard = yard
      ..tow = tow
      ..loginStatus = (yard || tow) ? 200 : 401;
    bridge = FieldWebAuthority(
      read: () => principal,
      enter: (username, password) async {
        if (!grantsAuthority) throw const ApiUnauthorizedError();
        principal = AuthoritySession(
          token: 'test-only',
          authorityName: 'Órgão teste',
          locationNoticeRequired: false,
          capabilities: capabilities,
          credentialKey: username,
        );
      },
      leave: () async {
        principal = null;
      },
    );
    session = FieldWebSession(
      config: const ApiConfig(baseUrl: 'https://api.example.invalid'),
      isOnline: () => true,
      adapter: transport,
      authority: bridge,
    );
    addTearDown(() {
      session.dispose();
      bridge.dispose();
    });
  }
  late bool grantsAuthority;
  late final Transport transport;
  late final FieldWebAuthority bridge;
  late final FieldWebSession session;
  AuthoritySession? principal;
  Future<void> enter() => session.login(email: 'agente', password: 'test-only');
}

void main() {
  for (final target in ['authority', 'patio', 'guincho']) {
    test(
      'W3-02 login por servidor abre $target e recusa as outras partes',
      () async {
        final tab = UnifiedTab(
          authority: target == 'authority',
          yard: target == 'patio',
          tow: target == 'guincho',
        );
        await tab.enter();
        expect(tab.session.authenticated, isTrue);
        expect(tab.session.access!.home, '/$target');
        for (final other in [
          'authority',
          'patio',
          'guincho',
        ].where((v) => v != target)) {
          expect(tab.session.access!.allows('/$other'), isFalse);
        }
      },
    );
  }
  test('W3-03 autoridade com outro acesso oferece escolha', () async {
    for (final tow in [true, false]) {
      final tab = UnifiedTab(authority: true, yard: !tow, tow: tow);
      await tab.enter();
      expect(tab.session.access!.home, '/operacoes');
      expect(tab.session.access!.authorityCapabilities, {'profile'});
    }
  });
  test(
    'W3-04 sessão autenticada sem capacidades canônicas vê sem acesso',
    () async {
      final tab = UnifiedTab(authority: true, capabilities: {'unknown'});
      await tab.enter();
      expect(tab.session.authenticated, isTrue);
      expect(tab.session.access!.home, '/sem-acesso');
      expect(tab.session.access!.allows('/authority'), isFalse);
    },
  );
  test('W3-05 sair limpa ambos e outra conta não herda autoridade', () async {
    final tab = UnifiedTab(authority: true);
    await tab.enter();
    final leaving = tab.session.logout();
    expect(tab.session.authenticated, isFalse);
    expect(tab.session.access, isNull);
    expect(tab.bridge.capabilities, isEmpty);
    await leaving;
    tab.transport
      ..loginStatus = 200
      ..yard = true;
    tab.grantsAuthority = false;
    await tab.session.login(email: 'outro', password: 'other-only');
    expect(tab.session.access!.home, '/patio');
    expect(tab.session.access!.allows('/authority'), isFalse);
  });
  test('W3-08 sair durante login não reabre sessão antiga', () async {
    AuthoritySession? principal;
    final started = Completer<void>();
    final release = Completer<void>();
    final bridge = FieldWebAuthority(
      read: () => principal,
      enter: (_, _) async {
        started.complete();
        await release.future;
        principal = const AuthoritySession(
          token: 'old-only',
          authorityName: 'Anterior',
          locationNoticeRequired: false,
          capabilities: {'profile'},
        );
      },
      leave: () async {
        principal = null;
      },
    );
    addTearDown(bridge.dispose);
    final entering = bridge.login('anterior', 'test-only');
    await started.future;
    final leaving = bridge.logout();
    expect(bridge.authenticated, isFalse);
    release.complete();
    await entering;
    await leaving;
    expect(bridge.session, isNull);
    expect(principal, isNull);
  });
  test(
    'W3-06 adaptador usa login e bootstrap reais da autoridade em memória',
    () async {
      final tab = AuthorityWebTestTab();
      final bridge = tab.container.read(fieldWebAuthorityProvider);
      await bridge.login('agente', 'test-only');
      expect(bridge.authenticated, isTrue);
      expect(bridge.capabilities, contains('request_removal'));
      expect(
        tab.calls.map((r) => r.path),
        containsAllInOrder([
          '/portal/v1/authority-mobile/challenge',
          '/api/v1/auth/login',
          '/portal/v1/authority-mobile/bootstrap',
        ]),
      );
      final logout = bridge.logout();
      expect(bridge.session, isNull);
      await logout;
      expect(
        await tab.container.read(authoritySessionStorageProvider).read(),
        isNull,
      );
    },
  );
  testWidgets(
    'W3-07 URL alheia recusada; escolha da autoridade; sair e trocar conta',
    (tester) async {
      final tab = (await tester.runAsync(() async {
        final tab = UnifiedTab(authority: true, yard: true);
        await tab.enter();
        return tab;
      }))!;
      final source = ManualConnectivitySource();
      addTearDown(source.dispose);
      final container = ProviderContainer(
        overrides: [
          ...authorityWebOverrides(),
          connectivitySourceProvider.overrideWithValue(source),
          fieldWebSessionProvider.overrideWithValue(tab.session),
          fieldYardWebDestinationProvider.overrideWithValue(
            (_, _, _) => const Text('Pátio único teste'),
          ),
        ],
      );
      addTearDown(container.dispose);
      await tester.runAsync(() async {
        await container
            .read(authoritySessionStorageProvider)
            .write(tab.principal!);
        await container.read(authorityAuthStateProvider.future);
      });
      tester.view.physicalSize = const Size(390, 812);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const FieldWebApp(),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Escolha sua operação'), findsOneWidget);
      expect(find.text('Autoridade'), findsOneWidget);
      expect(find.text('Guincho'), findsNothing);
      await tester.tap(find.text('Autoridade'));
      await tester.pumpAndSettle();
      expect(
        container.read(fieldWebRouterProvider).state.uri.path,
        '/authority',
      );
      expect(find.text('Órgão teste'), findsOneWidget);
      expect(find.text('Pátio único teste'), findsNothing);
      container.read(fieldWebRouterProvider).go('/authority/request-removal');
      await tester.pumpAndSettle();
      expect(
        find.text('Sua conta não tem acesso a esta operação.'),
        findsOneWidget,
      );
      container.read(fieldWebRouterProvider).go('/guincho');
      await tester.pumpAndSettle();
      expect(
        container.read(fieldWebRouterProvider).state.uri.path,
        '/sem-acesso',
      );
      // O logout agenda a revogação no Dio. Ele deve usar a mesma zona
      // real dos logins: runAsync suspende os timers do relógio simulado.
      await tester.runAsync(() => tester.tap(find.byTooltip('Sair').first));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('field-enter')), findsOneWidget);
      container.read(fieldWebRouterProvider).go('/authority');
      await tester.pumpAndSettle();
      expect(container.read(fieldWebRouterProvider).state.uri.path, '/entrar');
      tab.grantsAuthority = false;
      tab.transport.loginStatus = 200;
      await tester.runAsync(
        () => tab.session.login(email: 'outro', password: 'other-only'),
      );
      await tester.pumpAndSettle();
      expect(find.text('Pátio único teste'), findsOneWidget);
      expect(find.text('Órgão teste'), findsNothing);
      container.read(fieldWebRouterProvider).go('/authority?perfil=authority');
      await tester.pumpAndSettle();
      expect(
        container.read(fieldWebRouterProvider).state.uri.path,
        '/sem-acesso',
      );
      expect(find.text('Órgão teste'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
}
