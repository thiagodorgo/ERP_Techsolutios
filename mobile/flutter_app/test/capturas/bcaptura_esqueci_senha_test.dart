// B-FECHA-M11-05R (F3) — as capturas da folha "Esqueci minha senha" do app, nas 3
// aparências (claro, escuro, alto contraste), do formulário e do recado. As fontes
// Roboto e os ícones do Material são carregados ANTES da captura (sem isso o repaint
// sai com blocos no lugar das letras — o defeito das capturas anteriores). Não é
// golden: grava PNG fora do repositório na pasta de `ERP_CAPTURAS_DIR`; sem a
// variável, o teste é pulado (o CI e a suíte não gravam nada).
//
// Nome: `app-esqueci-<tema>-<form|recado|desligado>.png`, na pasta de `ERP_CAPTURAS_DIR`.
// O `desligado` é o mesmo envio, mas com `delivery_enabled: false` (recado de tom de atenção
// com ícone, avisando para pedir ao administrador).
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/location_gate_test_support.dart';
import 'captura_helper.dart';

const _email = 'marina.costa@techsolutions.example';
const _recoveryPath = '/api/v1/auth/password-recovery/request';

Map<String, dynamic> _resposta({bool delivery = true}) => {
  'data': {
    'accepted': true,
    'delivery_enabled': delivery,
    'message':
        'If the account is eligible, recovery instructions will be sent.',
  },
};

// ── Adaptador HTTP falso (sem rede real; a entrega está LIGADA para o recado) ──

class _Reply {
  const _Reply(this.status, this.body);
  final int status;
  final Map<String, dynamic> body;
}

class _RouteAdapter implements HttpClientAdapter {
  _RouteAdapter(this.replies);

  final Map<String, _Reply> replies;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final reply = replies[options.path] ?? const _Reply(404, {});
    return ResponseBody.fromString(
      jsonEncode(reply.body),
      reply.status,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Dio _dio(_RouteAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://teste.local'));
  dio.transformer = SyncTransformer();
  dio.httpClientAdapter = adapter;
  return dio;
}

class _RecordingSyncQueue implements SyncQueueRepository {
  @override
  Future<void> enqueue(SyncAction action) async {}

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async => [];

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) async => [];

  @override
  Future<void> update(SyncAction action) async {}
}

class _SpyTelemetry implements TelemetryCaptureService {
  @override
  Future<TelemetryEvent?> recordAppConnect({required String tenantId}) async =>
      null;

  @override
  Future<TelemetryEvent?> recordAppDisconnect({
    required String tenantId,
  }) async => null;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// Aplaca a Roboto do repositório nos botões (o estilo do botão usa outra
/// família de fonte e sem isso as capturas saem com tarjas no lugar das letras
/// — é reprovação), sem mudar nenhuma cor. Mesmo truque do `bmarca_capturas`.
ThemeData _comFonte(ThemeData base) {
  ButtonStyle fonte(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve(const {}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: fonte(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte(base.outlinedButtonTheme.style),
    ),
    textButtonTheme: TextButtonThemeData(
      style: fonte(base.textButtonTheme.style),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: fonte(base.elevatedButtonTheme.style),
    ),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: 'Roboto'),
    ),
  );
}

/// Monta o app de login com o adaptador [replies] e espera a abertura assentar.
Future<void> _pumpApp(
  WidgetTester t,
  ThemeData theme,
  Map<String, _Reply> replies,
) async {
  final repo = DioAuthRepository(
    client: _dio(_RouteAdapter(replies)),
    storage: InMemoryAuthTokenStorage(),
  );
  final container = ProviderContainer(
    overrides: [
      ...locationGateOpenOverrides,
      authRepositoryProvider.overrideWithValue(repo),
      syncQueueRepositoryProvider.overrideWithValue(_RecordingSyncQueue()),
      telemetryCaptureServiceProvider.overrideWithValue(_SpyTelemetry()),
    ],
  );
  addTearDown(container.dispose);

  await t.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: RepaintBoundary(
        key: capturaKey,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: _comFonte(theme),
          routerConfig: container.read(appRouterProvider),
        ),
      ),
    ),
  );
  await t.pump(const Duration(milliseconds: 2300));
  await t.pumpAndSettle();
  expect(find.byType(LoginScreen), findsOneWidget);
}

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final tema in AppThemeMode.values) {
    testWidgets(
      'app-esqueci-${tema.name}: formulário, enviado e envio desligado',
      skip: skip != null,
      (t) async {
        fixarTela(t, const Size(390, 812));

        // Entrega ligada: o formulário, depois o recado de "enviado".
        await _pumpApp(t, temaDe(tema), {
          _recoveryPath: _Reply(200, _resposta()),
        });
        await t.tap(find.widgetWithText(TextButton, 'Esqueci minha senha'));
        await t.pumpAndSettle();
        await capturar(t, 'app-esqueci-${tema.name}-form');

        await t.enterText(find.byKey(const Key('recuperar-email')), _email);
        await t.tap(find.byKey(const Key('recuperar-enviar')));
        await t.pumpAndSettle();
        await capturar(t, 'app-esqueci-${tema.name}-recado');

        // Entrega desligada: mesmo envio, recado de atenção com ícone.
        await _pumpApp(t, temaDe(tema), {
          _recoveryPath: _Reply(200, _resposta(delivery: false)),
        });
        await t.tap(find.widgetWithText(TextButton, 'Esqueci minha senha'));
        await t.pumpAndSettle();
        await t.enterText(find.byKey(const Key('recuperar-email')), _email);
        await t.tap(find.byKey(const Key('recuperar-enviar')));
        await t.pumpAndSettle();
        await capturar(t, 'app-esqueci-${tema.name}-desligado');
      },
    );
  }
}
