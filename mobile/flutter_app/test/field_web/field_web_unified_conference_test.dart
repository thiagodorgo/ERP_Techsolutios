import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_access.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_authority.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:flutter_test/flutter_test.dart';

import 'field_web_unified_test.dart' show UnifiedTab;
import 'field_web_session_test.dart' show Transport;

class PausedBootstrap implements HttpClientAdapter {
  final delegate = Transport();
  final reached = Completer<void>();
  final release = Completer<void>();

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? stream,
    Future<void>? cancelFuture,
  ) async {
    if (options.path == '/api/v1/mobile/bootstrap') {
      reached.complete();
      await release.future;
    }
    return delegate.fetch(options, stream, cancelFuture);
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  test('C01-01 cada subrota corresponde à capacidade exata do servidor', () {
    const routes = {
      'request_removal': '/authority/request-removal',
      'my_requests': '/authority/my-requests',
      'profile': '/authority/profile',
    };
    for (final capability in routes.keys) {
      final access = FieldWebAccess(authorityCapabilities: {capability});
      expect(access.home, '/authority', reason: capability);
      for (final entry in routes.entries) {
        expect(
          access.allows(entry.value),
          entry.key == capability,
          reason: '$capability -> ${entry.value}',
        );
      }
      expect(access.allows('/authority/unknown'), isFalse);
    }
  });

  test(
    'C01-02 retirar sessão da autoridade preserva só acesso ERP vigente',
    () async {
      final tab = UnifiedTab(authority: true, yard: true);
      await tab.enter();
      expect(tab.session.access!.hasChoice, isTrue);
      await tab.bridge.logout();
      expect(tab.session.authenticated, isTrue);
      expect(tab.session.access!.home, '/patio');
      expect(tab.session.access!.authorityCapabilities, isEmpty);
      expect(tab.session.access!.allows('/authority/profile'), isFalse);
      expect(tab.session.access!.yard, isTrue);
    },
  );

  test(
    'C01-03 login recusado após outra conta não conserva capacidades anteriores',
    () async {
      final tab = UnifiedTab(authority: true);
      await tab.enter();
      expect(tab.session.access!.authority, isTrue);
      tab.grantsAuthority = false;
      await expectLater(
        tab.session.login(email: 'recusado', password: 'test-only'),
        throwsA(isA<ApiError>()),
      );
      expect(tab.session.authenticated, isFalse);
      expect(tab.session.access, isNull);
      expect(tab.bridge.capabilities, isEmpty);
      expect(tab.principal, isNull);
    },
  );
  test(
    'C01-04 sair oculta capacidades antes de a revogação terminar',
    () async {
      AuthoritySession? principal;
      final pending = Completer<void>();
      var holdLogout = false;
      final bridge = FieldWebAuthority(
        read: () => principal,
        enter: (_, _) async {
          principal = const AuthoritySession(
            token: 'test-only',
            authorityName: 'Órgão teste',
            locationNoticeRequired: false,
            capabilities: {'profile'},
          );
        },
        leave: () async {
          if (holdLogout) await pending.future;
          principal = null;
        },
      );
      addTearDown(bridge.dispose);
      await bridge.login('teste', 'test-only');
      expect(bridge.authenticated, isTrue);
      holdLogout = true;
      final leaving = bridge.logout();
      try {
        expect(bridge.authenticated, isFalse);
        expect(bridge.session, isNull);
        expect(bridge.capabilities, isEmpty);
      } finally {
        pending.complete();
        await leaving;
      }
      expect(principal, isNull);
    },
  );
  for (final mfa in [false, true]) {
    testWidgets(
      mfa
          ? 'C01-06 confirmar segundo fator termina após desmontar os campos'
          : 'C01-05 login pelo formulário termina após desmontar os campos',
      (tester) async {
        final (transport, session) = (await tester.runAsync(() async {
          final transport = PausedBootstrap();
          transport.delegate.mfa = mfa;
          final session = FieldWebSession(
            config: const ApiConfig(baseUrl: 'https://api.example.invalid'),
            isOnline: () => true,
            adapter: transport,
          );
          return (transport, session);
        }))!;
        addTearDown(session.dispose);
        if (mfa) {
          await tester.runAsync(
            () => expectLater(
              session.login(
                email: 'test@example.invalid',
                password: 'test-only',
              ),
              throwsA(isA<SecondFactorRequiredError>()),
            ),
          );
          expect(session.challenge, isNotNull);
        }
        final connectivity = ManualConnectivitySource();
        addTearDown(connectivity.dispose);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              fieldWebSessionProvider.overrideWithValue(session),
              connectivitySourceProvider.overrideWithValue(connectivity),
              fieldYardWebDestinationProvider.overrideWithValue(
                (_, _, _) => const Text('Destino confirmado'),
              ),
            ],
            child: const FieldWebApp(),
          ),
        );
        await tester.pumpAndSettle();
        if (mfa) {
          await tester.enterText(find.byKey(const Key('field-mfa')), '123456');
        } else {
          await tester.enterText(
            find.byKey(const Key('field-email')),
            'test@example.invalid',
          );
          expect(find.byTooltip('Mostrar senha'), findsOneWidget);
          await tester.enterText(
            find.byKey(const Key('field-password')),
            'test-only',
          );
        }
        await tester.runAsync(() async {
          await tester.tap(
            mfa
                ? find.text('Confirmar código')
                : find.byKey(const Key('field-enter')),
          );
          await transport.reached.future;
        });
        // O bootstrap está pendente e a barra de progresso é contínua.
        // Avança a navegação e a montagem, sem aguardar a animação terminar.
        await tester.pump();
        await tester.pump();
        expect(
          find.byKey(Key(mfa ? 'field-mfa' : 'field-password')),
          findsNothing,
        );
        final completed = (await tester.runAsync(
          () async => Completer<void>(),
        ))!;
        void listener() {
          if (!session.busy && !completed.isCompleted) completed.complete();
        }

        session.addListener(listener);
        try {
          await tester.runAsync(() async {
            transport.release.complete();
            await completed.future;
          });
          await tester.pumpAndSettle();
          expect(find.text('Destino confirmado'), findsOneWidget);
          expect(tester.takeException(), isNull);
        } finally {
          session.removeListener(listener);
        }
      },
    );
  }
}
