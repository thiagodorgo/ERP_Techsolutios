import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/field_operation_choice_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_http.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Backend extends YardOperationBackend {
  _Backend({this.web = false, this.receiveAllowed = false});
  final bool web;
  final bool receiveAllowed;
  int lists = 0;
  int inspections = 0;
  int receives = 0;
  String? search;
  bool fail = false;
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
    if (fail) throw StateError('offline');
    return YardOperationPage(const [
      YardProcessItem(
        processId: 'process',
        vehiclePlate: 'ABC1D23',
        yardName: 'Pátio',
        status: 'RECEPTION',
      ),
    ], cached: !online);
  }

  @override
  Future<Widget> inspection(String processId) async {
    inspections++;
    return const Scaffold(body: Text('Motor existente'));
  }

  @override
  Future<List<YardCollectionValue>?> compare(String processId) async => null;
  @override
  Future<YardReception> reception(String processId) async =>
      YardReception(canReceive: receiveAllowed);
  @override
  Future<void> receive(String processId) async {
    receives++;
  }
}

Future<ProviderContainer> _open(
  WidgetTester tester,
  _Backend backend, {
  bool enabled = true,
  bool online = true,
}) async {
  final container = ProviderContainer(
    overrides: [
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
      child: const MaterialApp(home: YardOperationHomeScreen()),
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

void main() {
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
    expect(find.textContaining('nada será salvo'), findsOneWidget);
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
    final backend = _Backend(receiveAllowed: true);
    await _open(tester, backend);
    await tester.tap(find.text('Conferir recepção'));
    await tester.pumpAndSettle();
    expect(backend.receives, 0);
    await tester.tap(find.text('Confirmar recepção'));
    await tester.pumpAndSettle();
    expect(backend.receives, 1);
    expect(find.text('Recepção confirmada pelo servidor.'), findsOneWidget);
  });
  testWidgets('T-11 revogar acesso oculta dados carregados', (tester) async {
    final container = await _open(tester, _Backend());
    container.updateOverrides([
      yardOperationAccessProvider.overrideWithValue(
        const YardOperationAccess(),
      ),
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
    components.add(Map.from(components.first as Map));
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
