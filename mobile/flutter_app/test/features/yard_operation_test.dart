import 'package:erp_techsolutions_mobile/core/sync/pending_count_provider.dart';
import 'yard_l6_capture.dart';
import 'package:dio/dio.dart';
import 'dart:convert';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_codec.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/field_operation_choice_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_http.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/shared/ui/session_list_refresh.dart';

class _Backend extends YardOperationBackend {
  _Backend({this.web = false, this.receiveAllowed = false, this.item});
  final YardProcessItem? item;
  bool photosAllowed = false;
  bool comparisonAllowed = false;
  bool receptionPermitted = true;
  int comparisons = 0;
  @override
  bool get supportsArrivalPhotos => photosAllowed;
  @override
  bool get canCompare => comparisonAllowed;
  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async => const YardArrivalPhotos(requirements: []);
  final bool web;
  final bool receiveAllowed;
  int lists = 0;
  int inspections = 0;
  int receives = 0;
  String? search;
  bool fail = false;
  bool denied = false;
  bool empty = false;
  @override
  bool get canCreateInspection => true;
  @override
  bool get onlineOnly => web;
  @override
  bool get canReceive => receiveAllowed;
  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async {
    lists++;
    this.search = search;
    if (denied) throw const ApiForbiddenError();
    if (fail) throw StateError('offline');
    return YardOperationPage(
      empty
          ? const []
          : [
              item ??
                  const YardProcessItem(
                    processId: 'process',
                    vehiclePlate: 'ABC1D23',
                    yardName: 'Pátio',
                    status: 'RECEPTION',
                  ),
            ],
      cached: !online,
    );
  }

  @override
  Future<Widget> inspection(String processId) async {
    inspections++;
    return const Scaffold(body: Text('Motor existente'));
  }

  @override
  Future<List<YardCollectionValue>?> compare(String processId) async {
    comparisons++;
    return null;
  }

  @override
  Future<YardReception> reception(String processId) async =>
      YardReception(canReceive: receiveAllowed && receptionPermitted);
  @override
  Future<void> receive(String processId) async {
    receives++;
  }
}

class _VisualBackend extends _Backend {
  _VisualBackend() : super(receiveAllowed: true);
  @override
  bool get canCompare => true;
  @override
  bool get supportsArrivalPhotos => true;
}

Future<ProviderContainer> _open(
  WidgetTester tester,
  _Backend backend, {
  bool enabled = true,
  bool online = true,
  ThemeData? theme,
  VoidCallback? onOpenSync,
  double textScale = 1,
  int pending = 0,
  VoidCallback? onChooseOperation,
  VoidCallback? onLogout,
}) async {
  final container = ProviderContainer(
    overrides: [
      pendingCountForActiveSessionProvider.overrideWith((_) async => pending),
      yardOperationAccessProvider.overrideWithValue(
        YardOperationAccess(enabled: enabled),
      ),
      yardOperationBackendProvider.overrideWithValue(backend),
    ],
  );
  addTearDown(container.dispose);
  if (!online) container.read(networkStatusProvider.notifier).setOffline();
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        theme: theme,
        builder: (context, child) =>
            yardCaptureFrame(context, child!, textScale),
        home: YardOperationHomeScreen(
          onOpenSync: onOpenSync,
          onChooseOperation: onChooseOperation,
          onLogout: onLogout,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

Map<String, dynamic> _comparison(
  String value, {
  String type = 'text',
  String key = 'hodometro',
}) => {
  'template': {
    'components': [
      {'id': 'field', 'componentKey': key, 'type': type, 'label': 'Hodômetro'},
    ],
  },
  'answers': [
    {'componentId': 'field', 'value': value},
  ],
};

Future<ProviderContainer> _project(
  MobileScreenAccess access, {
  String answerKey = 'yard-session',
}) async {
  final container = ProviderContainer(
    overrides: [
      sessionKeyProvider.overrideWithValue('yard-session'),
      appEntryProvider.overrideWith(
        (_) => Stream<MobileAppEntry?>.value((
          key: answerKey,
          allowed: false,
          access: access,
        )),
      ),
    ],
  );
  addTearDown(container.dispose);
  final subscription = container.listen(appEntryProvider, (_, _) {});
  addTearDown(subscription.close);
  await container.read(appEntryProvider.future);
  return container;
}

void main() {
  test(
    'C01-T2 recepção exige as duas permissões mesmo com veredito positivo',
    () async {
      for (final grants in <Set<String>>[
        {'impound:receive'},
        {'impound:transition'},
      ]) {
        var requests = 0;
        final dio = Dio();
        dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (o, handler) {
              requests++;
              handler.resolve(
                Response(
                  requestOptions: o,
                  statusCode: 200,
                  data: {
                    'data': {
                      'canReceiveVehicle': true,
                      'status': 'ACTIVE_CUSTODY',
                    },
                  },
                ),
              );
            },
          ),
        );
        final backend = DioYardOperationBackend(
          dio,
          permissions: grants,
          isOnline: () => true,
        );
        expect(backend.canReceive, false, reason: '$grants');
        await expectLater(
          backend.receive('process'),
          throwsStateError,
          reason: '$grants',
        );
        expect(requests, 0, reason: '$grants');
      }
    },
  );
  for (final state in [
    'none',
    'in_progress',
    'completed',
    'pending_acknowledgement',
    'received',
  ]) {
    for (final receiveAllowed in [false, true]) {
      for (final online in [false, true]) {
        testWidgets(
          'L6-10 situação $state · recepção $receiveAllowed · internet $online',
          (tester) async {
            final received = state == 'received';
            final complete =
                received ||
                state == 'completed' ||
                state == 'pending_acknowledgement';
            final receiveVisible = !received && receiveAllowed && online;
            await _open(
              tester,
              _Backend(
                  receiveAllowed: receiveAllowed,
                  item: YardProcessItem(
                    processId: 'process',
                    vehiclePlate: 'ABC1D23',
                    status: received ? 'ACTIVE_CUSTODY' : 'RECEPTION',
                    entryInspectionStatus: received ? 'completed' : state,
                  ),
                )
                ..photosAllowed = true
                ..comparisonAllowed = true,
              online: online,
            );
            expect(
              find.byType(FilledButton),
              !received && (!complete || receiveVisible)
                  ? findsOneWidget
                  : findsNothing,
            );
            expect(find.text('Fotos da chegada'), findsNothing);
            expect(find.text('Comparar coleta'), findsNothing);
            expect(
              find.text('Vistoria de chegada'),
              !complete ? findsOneWidget : findsNothing,
            );
            expect(
              find.text('Conferir recepção'),
              complete && receiveVisible ? findsOneWidget : findsNothing,
            );
            expect(
              find.text('Falta vistoria'),
              !complete ? findsOneWidget : findsNothing,
            );
            await tester.tap(find.text('ABC1D23'));
            await tester.pumpAndSettle();
            expect(find.text('Fotos da chegada'), findsOneWidget);
            expect(find.text('Vistoria de chegada'), findsAtLeastNWidgets(1));
            expect(find.text('Comparar coleta'), findsOneWidget);
            expect(
              find.text('Conferir recepção'),
              receiveVisible ? findsAtLeastNWidgets(1) : findsNothing,
            );
          },
        );
      }
    }
  }
  testWidgets('L6-10 ações secundárias abrem fotos, comparação e vistoria', (
    tester,
  ) async {
    final backend = _Backend()
      ..photosAllowed = true
      ..comparisonAllowed = true;
    await _open(tester, backend);
    await tester.tap(find.text('ABC1D23'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Fotos da chegada'));
    await tester.pumpAndSettle();
    expect(find.text('Sem fotos obrigatórias'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.text('ABC1D23'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Comparar coleta'));
    await tester.pump();
    final comparisonRoute = ModalRoute.of(
      tester.element(find.text('Coleta e chegada')),
    )!;
    await tester.pump(comparisonRoute.transitionDuration);
    expect(find.text('Sem vistoria de coleta'), findsOneWidget);
    expect(backend.comparisons, 1);
    await tester.tap(
      find.descendant(
        of: find.widgetWithText(AlertDialog, 'Coleta e chegada'),
        matching: find.widgetWithText(TextButton, 'Fechar'),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('ABC1D23'));
    await tester.pumpAndSettle();
    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.text('Vistoria de chegada'),
      ),
    );
    await tester.pumpAndSettle();
    expect(backend.inspections, 1);
  });
  testWidgets('L6-10 cartão mantém ações restritas ocultas', (tester) async {
    await _open(tester, _Backend());
    await tester.tap(find.text('ABC1D23'));
    await tester.pumpAndSettle();
    expect(find.text('Fotos da chegada'), findsNothing);
    expect(find.text('Comparar coleta'), findsNothing);
    expect(find.text('Conferir recepção'), findsNothing);
  });
  testWidgets('L6-10 revogar acesso oculta também as ações abertas do cartão', (
    tester,
  ) async {
    final backend = _Backend()
      ..photosAllowed = true
      ..comparisonAllowed = true;
    final container = await _open(tester, backend);
    await tester.tap(find.text('ABC1D23'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
    container.updateOverrides([
      pendingCountForActiveSessionProvider.overrideWith((_) async => 0),
      yardOperationAccessProvider.overrideWithValue(
        const YardOperationAccess(),
      ),
      yardOperationBackendProvider.overrideWithValue(backend),
    ]);
    await tester.pumpAndSettle();
    expect(find.text('ABC1D23'), findsNothing);
    expect(find.text('Fotos da chegada'), findsNothing);
    expect(find.text('Comparar coleta'), findsNothing);
    expect(find.text('Sem acesso à operação do pátio.'), findsWidgets);
  });
  testWidgets('a lista se atualiza sozinha a cada 15 min', (tester) async {
    final backend = _Backend();
    final container = await _open(tester, backend);
    expect(backend.lists, 1);
    await tester.pump(workOrderListAutoRefresh);
    await tester.pump();
    expect(backend.lists, 2);
    expect(find.text('ABC1D23'), findsOneWidget);

    // Falha passageira não tira a lista da tela.
    backend.fail = true;
    await tester.pump(workOrderListAutoRefresh);
    await tester.pump();
    expect(backend.lists, 3);
    expect(find.text('ABC1D23'), findsOneWidget);
    backend.fail = false;

    // Sem internet o relógio para; a volta atualiza na hora.
    container.read(networkStatusProvider.notifier).setOffline();
    await tester.pump();
    await tester.pump(workOrderListAutoRefresh * 2);
    expect(backend.lists, 3);
    container.read(networkStatusProvider.notifier).setOnline();
    await tester.pump();
    await tester.pump();
    expect(backend.lists, 4);

    // Acesso retirado no servidor: a lista sai.
    backend.denied = true;
    await tester.pump(workOrderListAutoRefresh);
    await tester.pumpAndSettle();
    expect(find.text('ABC1D23'), findsNothing);
    expect(find.text('Não foi possível carregar os veículos.'), findsOneWidget);
  });
  testWidgets('a atualização sozinha não usa a placa ainda não buscada', (
    tester,
  ) async {
    final backend = _Backend();
    await _open(tester, backend);
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'XYZ');
    await tester.pump(workOrderListAutoRefresh);
    await tester.pump();
    expect(backend.lists, 2);
    expect(backend.search, '');
  });
  testWidgets('L6-11 Envios conta, menu troca e sai, lista atualiza ao puxar', (
    tester,
  ) async {
    var sync = 0, operation = 0, logout = 0;
    final backend = _Backend();
    await _open(
      tester,
      backend,
      pending: 3,
      onOpenSync: () => sync++,
      onChooseOperation: () => operation++,
      onLogout: () => logout++,
    );
    await tester.tap(find.text('Envios (3)'));
    expect(sync, 1);
    expect(find.byIcon(Icons.refresh), findsNothing);
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Trocar operação'));
    await tester.pumpAndSettle();
    expect(operation, 1);
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sair'));
    await tester.pumpAndSettle();
    expect(logout, 0);
    expect(find.text('Sair da conta?'), findsOneWidget);
    expect(find.text('Envios pendentes: 3'), findsOneWidget);
    await tester.tap(find.text('Cancelar'));
    await tester.pumpAndSettle();
    expect(logout, 0);
    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sair'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Sair'));
    await tester.pumpAndSettle();
    expect(logout, 1);
    final before = backend.lists;
    await tester.drag(find.byType(ListView).first, const Offset(0, 400));
    await tester.pumpAndSettle();
    expect(backend.lists, before + 1);
  });
  testWidgets(
    'L6-12 sem motivo na lista mantém conferência e bloqueio do servidor',
    (tester) async {
      final backend = _Backend(
        receiveAllowed: true,
        item: const YardProcessItem(
          processId: 'process',
          vehiclePlate: 'ABC1D23',
          status: 'RECEPTION',
          entryInspectionStatus: 'completed',
        ),
      )..receptionPermitted = false;
      await _open(tester, backend);
      expect(find.text('Faltam documentos'), findsNothing);
      await tester.tap(find.text('Conferir recepção'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Recepção bloqueada'), findsOneWidget);
      expect(find.text('Confirmar recepção'), findsNothing);
      expect(backend.receives, 0);
    },
  );

  setUpAll(loadYardCaptureFonts);
  for (final width in [360.0, 390.0]) {
    for (final scale in [1.0, 1.5]) {
      testWidgets('k01 título inteiro ao lado de Envios · $width · $scale', (
        tester,
      ) async {
        tester.view.physicalSize = Size(width, 812);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await _open(
          tester,
          _Backend(),
          pending: 12,
          theme: ErpMobileTheme.light(),
          textScale: scale,
          onOpenSync: () {},
          onChooseOperation: () {},
          onLogout: () {},
        );
        final paragraph = tester.renderObject<RenderParagraph>(
          find.descendant(
            of: find.text('Operação do pátio'),
            matching: find.byType(RichText),
          ),
        );
        expect(paragraph.didExceedMaxLines, isFalse);
        // Nenhuma palavra partida nem letra fora da caixa do título.
        for (final (start, end) in [(0, 8), (12, 17)]) {
          final boxes = paragraph.getBoxesForSelection(
            TextSelection(baseOffset: start, extentOffset: end),
          );
          expect({for (final b in boxes) b.top}, hasLength(1));
          expect(boxes.last.right, lessThanOrEqualTo(paragraph.size.width));
        }
        expect(
          tester.getRect(find.text('Operação do pátio')).bottom,
          lessThanOrEqualTo(tester.getRect(find.byType(AppBar)).bottom),
        );
        expect(find.text('Envios (12)').hitTestable(), findsOneWidget);
        expect(
          find.byType(PopupMenuButton<String>).hitTestable(),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
        await captureYardScreen(tester, 'titulo-${width.toInt()}-$scale');
      });
    }
  }
  for (final web in [false, true]) {
    testWidgets(
      'T-40 envios do aparelho ${web ? 'ocultos na web' : 'acessíveis no app'}',
      (tester) async {
        var opened = 0;
        await _open(tester, _Backend(web: web), onOpenSync: () => opened++);
        if (web) {
          expect(find.text('Envios (0)'), findsNothing);
        } else {
          await tester.tap(find.text('Envios (0)'));
          expect(opened, 1);
        }
      },
    );
  }
  test(
    'T-38 resposta remota reconhece pátio sem deduzir acesso pelo papel',
    () async {
      final user = devBootstrapSession.user;
      final decoded = bootstrapSessionFromJson({
        'user': {
          'sub': user.userId,
          'email': user.email,
          'tenantId': devBootstrapSession.activeTenant.tenantId,
          'tenantRole': user.tenantRole,
          'tenantRoles': user.tenantRoles,
        },
        'access': {
          'channel': {
            'mobile_app': {'allowed': true},
            'tow_app': {'allowed': false},
          },
          'home': null,
          'screens': <String>[],
          'yard': {'enabled': true, 'reason': null, 'yards': <Object>[]},
        },
      });
      final container = await _project(decoded.screenAccess);
      expect(container.read(yardOperationAccessProvider).enabled, true);
      expect(decoded.screenAccess.towAllowed, false);
    },
  );
  test('T-39 bootstrap antigo mantém operação do pátio fechada', () async {
    final decoded = BootstrapSessionCodec.decode(
      BootstrapSessionCodec.encode(devBootstrapSession),
    );
    final container = await _project(decoded.screenAccess);
    expect(container.read(yardOperationAccessProvider).enabled, false);
  });
  test(
    'T-37 access.yard do bootstrap guardado chega ao portão sem liberar guincho',
    () async {
      final json =
          jsonDecode(BootstrapSessionCodec.encode(devBootstrapSession))
              as Map<String, dynamic>;
      final access = json['access'] as Map<String, dynamic>;
      access['towAllowed'] = false;
      access['home'] = null;
      access['screens'] = <String>[];
      access['yard'] = {
        'enabled': true,
        'reason': null,
        'yards': [
          {'id': 'yard', 'name': 'Pátio de teste'},
        ],
      };
      final decoded = BootstrapSessionCodec.decode(jsonEncode(json));
      final container = await _project(decoded.screenAccess);
      final yard = container.read(yardOperationAccessProvider);
      expect(yard.enabled, true);
      expect(yard.yards.single, (id: 'yard', name: 'Pátio de teste'));
      expect(decoded.screenAccess.allows(MobileScreen.workOrders), false);
      final restored = BootstrapSessionCodec.decode(
        BootstrapSessionCodec.encode(decoded),
      );
      final again = await _project(restored.screenAccess);
      expect(again.read(yardOperationAccessProvider).enabled, true);
      final other = await _project(
        restored.screenAccess,
        answerKey: 'another-session',
      );
      expect(other.read(yardOperationAccessProvider).enabled, false);
    },
  );
  testWidgets('T-34 sem leitura de vistoria não oferece comparação', (
    tester,
  ) async {
    await _open(tester, _Backend());
    expect(find.text('Comparar coleta'), findsNothing);
  });
  test('T-33 fotos da recepção seguem exatamente as permissões da rota', () {
    for (final grants in <Set<String>>[
      {},
      {'impound:read'},
      {'impound:record_entry_inspection'},
      {'screen:patios:processo:fotos'},
    ]) {
      final api = DioYardOperationBackend(
        Dio(),
        permissions: grants,
        isOnline: () => true,
      );
      expect(
        api.supportsArrivalPhotos,
        grants.contains('impound:record_entry_inspection') ||
            grants.contains('screen:patios:processo:fotos'),
        reason: '$grants',
      );
    }
  });
  for (final variant in [
    ('claro', ErpMobileTheme.light()),
    ('escuro', ErpMobileTheme.dark()),
    ('alto contraste', ErpMobileTheme.highContrast()),
  ]) {
    testWidgets('T-31 390x812 sem overflow no tema ${variant.$1}', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 812);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
            pendingCountForActiveSessionProvider.overrideWith((_) async => 0),
            yardOperationBackendProvider.overrideWithValue(_VisualBackend()),
          ],
          child: MaterialApp(
            theme: variant.$2,
            builder: (context, child) => yardCaptureFrame(context, child!, 1.5),
            home: YardOperationHomeScreen(
              onOpenSync: () {},
              onChooseOperation: () {},
              onLogout: () {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await captureYardScreen(tester, 'inicio-${variant.$1}');
      expect(tester.takeException(), isNull);
      expect(
        tester
            .getSize(find.widgetWithText(FilledButton, 'Vistoria de chegada'))
            .height,
        greaterThanOrEqualTo(48),
      );
    });
  }
  testWidgets('T-32 lista vazia informa ausência de veículos', (tester) async {
    await _open(tester, _Backend()..empty = true);
    expect(find.text('Nenhum veículo encontrado.'), findsOneWidget);
    expect(find.text('Vistoria de chegada'), findsNothing);
  });
  test('T-01 acesso ausente, inválido e nome de papel não habilitam pátio', () {
    expect(YardOperationAccess.fromJson(null).enabled, false);
    expect(
      YardOperationAccess.fromJson({'role': 'yard_operator'}).enabled,
      false,
    );
    expect(YardOperationAccess.fromJson({'enabled': 'true'}).enabled, false);
    expect(YardOperationAccess.fromJson({'enabled': true}).enabled, true);
  });
  test('T-02 entrada cobre nenhuma, guincho, pátio e ambas operações', () {
    expect(fieldOperationHome(tow: false, yard: false), '/web-only');
    expect(fieldOperationHome(tow: true, yard: false), '/');
    expect(fieldOperationHome(tow: false, yard: true), '/yard-operation');
    expect(fieldOperationHome(tow: true, yard: true), '/field-operations');
  });
  testWidgets('T-03 sem acesso não consulta nem oferece ações', (tester) async {
    final backend = _Backend();
    await _open(tester, backend, enabled: false);
    expect(find.text('Sem acesso à operação do pátio.'), findsOneWidget);
    expect(backend.lists, 0);
    expect(find.text('Vistoria de chegada'), findsNothing);
  });
  testWidgets('T-04 lista abre o motor da vistoria existente', (tester) async {
    final backend = _Backend();
    await _open(tester, backend);
    await tester.tap(find.text('Vistoria de chegada'));
    await tester.pumpAndSettle();
    expect(find.text('Motor existente'), findsOneWidget);
    expect(backend.inspections, 1);
  });
  testWidgets('T-05 busca por placa fica na barra lateral', (tester) async {
    final backend = _Backend();
    await _open(tester, backend);
    expect(find.byType(TextField), findsNothing);
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'ABC1D23');
    await tester.tap(find.text('Buscar'));
    await tester.pumpAndSettle();
    expect(backend.search, 'ABC1D23');
  });
  testWidgets('T-06 recepção oculta sem permissão', (tester) async {
    await _open(tester, _Backend());
    expect(find.text('Conferir recepção'), findsNothing);
  });
  testWidgets('T-07 app offline mostra cache e mantém vistoria acessível', (
    tester,
  ) async {
    await _open(tester, _Backend(), online: false);
    expect(find.textContaining('Lista guardada'), findsOneWidget);
    expect(find.text('Vistoria de chegada'), findsOneWidget);
    expect(find.text('Conferir recepção'), findsNothing);
  });
  testWidgets('T-08 web offline não oferece edição nem sucesso', (
    tester,
  ) async {
    await _open(tester, _Backend(web: true), online: false);
    expect(find.text('Vistoria de chegada'), findsNothing);
    expect(find.text('Sem internet · nada é salvo aqui'), findsOneWidget);
  });
  testWidgets('T-09 erro da lista permite tentar novamente', (tester) async {
    final backend = _Backend()..fail = true;
    await _open(tester, backend);
    expect(find.text('Não foi possível carregar os veículos.'), findsOneWidget);
    backend.fail = false;
    await tester.tap(find.text('Tentar novamente'));
    await tester.pumpAndSettle();
    expect(find.text('ABC1D23'), findsOneWidget);
  });
  testWidgets('T-10 recepção só envia após confirmação explícita', (
    tester,
  ) async {
    final backend = _Backend(
      receiveAllowed: true,
      item: const YardProcessItem(
        processId: 'process',
        vehiclePlate: 'ABC1D23',
        status: 'RECEPTION',
        entryInspectionStatus: 'completed',
      ),
    );
    await _open(tester, backend);
    await tester.tap(find.text('Conferir recepção'));
    await tester.pumpAndSettle();
    expect(backend.receives, 0);
    await tester.tap(find.text('Confirmar recepção'));
    await tester.pumpAndSettle();
    expect(backend.receives, 1);
    expect(find.text('Recepção confirmada'), findsOneWidget);
  });
  testWidgets('T-11 revogar acesso oculta dados carregados', (tester) async {
    final backend = _Backend();
    final container = await _open(tester, backend);
    container.updateOverrides([
      pendingCountForActiveSessionProvider.overrideWith((_) async => 0),
      yardOperationAccessProvider.overrideWithValue(
        const YardOperationAccess(),
      ),
      yardOperationBackendProvider.overrideWithValue(backend),
    ]);
    await tester.pumpAndSettle();
    expect(find.text('ABC1D23'), findsNothing);
    expect(find.text('Sem acesso à operação do pátio.'), findsOneWidget);
  });
  testWidgets('T-12 escolha oculta operação não autorizada', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: FieldOperationChoiceScreen(
          tow: false,
          yard: true,
          onTow: () {},
          onYard: () {},
        ),
      ),
    );
    expect(find.text('Operação do guincho'), findsNothing);
    expect(find.text('Operação do pátio'), findsOneWidget);
  });
  test('T-13 comparação usa chave semântica e não fabrica igualdade', () {
    final values = compareYardCollection(
      _comparison('100'),
      _comparison('102'),
    );
    expect(values.single.collection, '100');
    expect(values.single.arrival, '102');
    final missing = compareYardCollection(
      _comparison('100'),
      _comparison('100', key: 'outro'),
    );
    expect(missing.length, 2);
    expect(missing.first.arrival, 'Sem campo correspondente');
  });
  test('T-14 comparação recusa chave ambígua e identifica tipo diferente', () {
    expect(
      compareYardCollection(
        _comparison('100'),
        _comparison('100', type: 'number'),
      ).single.arrival,
      contains('Tipo de resposta diferente'),
    );
    final duplicate = _comparison('100');
    final components = (duplicate['template'] as Map)['components'] as List;
    components.add(Map<String, String>.from(components.first as Map));
    expect(
      () => compareYardCollection(duplicate, _comparison('100')),
      throwsFormatException,
    );
  });
  for (final allowed in [false, true]) {
    test('T-15 servidor decide recepção: canReceiveVehicle=$allowed', () async {
      final calls = <RequestOptions>[];
      final dio = Dio();
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (o, h) {
            calls.add(o);
            h.resolve(
              Response(
                requestOptions: o,
                statusCode: 200,
                data: {
                  'data': {
                    'status': o.method == 'POST'
                        ? 'ACTIVE_CUSTODY'
                        : 'RECEPTION',
                    'canReceiveVehicle': allowed,
                  },
                },
              ),
            );
          },
        ),
      );
      final api = DioYardOperationBackend(
        dio,
        permissions: {'impound:receive', 'impound:transition'},
        isOnline: () => true,
      );
      if (allowed) {
        await api.receive('process');
      } else {
        await expectLater(api.receive('process'), throwsStateError);
      }
      expect(calls.where((c) => c.method == 'POST').length, allowed ? 1 : 0);
      if (allowed) expect(calls.last.data, {'to': 'ACTIVE_CUSTODY'});
      expect(
        calls.every((c) => !c.queryParameters.containsKey('yard_id')),
        true,
      );
    });
  }
  test('T-16 recepção sem permissões ou offline não envia', () async {
    final dio = Dio();
    var calls = 0;
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) {
          calls++;
          h.reject(DioException(requestOptions: o));
        },
      ),
    );
    final denied = DioYardOperationBackend(
      dio,
      permissions: {},
      isOnline: () => true,
    );
    await expectLater(denied.receive('process'), throwsStateError);
    final offline = DioYardOperationBackend(
      dio,
      permissions: {'impound:receive', 'impound:transition'},
      isOnline: () => false,
    );
    await expectLater(offline.receive('process'), throwsStateError);
    expect(calls, 0);
  });
  test('T-17 erro de transição não vira confirmação', () async {
    final dio = Dio();
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) {
          if (o.method == 'GET') {
            h.resolve(
              Response(
                requestOptions: o,
                statusCode: 200,
                data: {
                  'data': {'canReceiveVehicle': true},
                },
              ),
            );
          } else {
            h.reject(
              DioException(
                requestOptions: o,
                type: DioExceptionType.receiveTimeout,
              ),
            );
          }
        },
      ),
    );
    final api = DioYardOperationBackend(
      dio,
      permissions: {'impound:receive', 'impound:transition'},
      isOnline: () => true,
    );
    await expectLater(api.receive('process'), throwsA(isA<DioException>()));
  });
}
