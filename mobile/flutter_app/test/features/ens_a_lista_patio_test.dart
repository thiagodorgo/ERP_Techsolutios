// A lista do pátio: comparação, situação do carro e filtro.
import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/pending_count_provider.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_http.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> _run(String id, String role) => {
  'id': id,
  'role': role,
  'supersededByRunId': null,
  'currentRunId': null,
};

/// O servidor das vistorias do processo: a lista vem em `items`, na raiz.
Dio _server(List<Map<String, Object?>> runs) => Dio()
  ..interceptors.add(
    InterceptorsWrapper(
      onRequest: (request, handler) => handler.resolve(
        Response(
          requestOptions: request,
          statusCode: 200,
          data: request.path.endsWith('/checklist-runs')
              ? {'items': runs}
              : {
                  'data': {
                    'template': {
                      'components': [
                        {
                          'id': 'c1',
                          'type': 'number',
                          'componentKey': 'km',
                          'label': 'Quilometragem',
                        },
                      ],
                    },
                    'answers': [
                      {
                        'componentId': 'c1',
                        'value': request.path.contains('coleta') ? 100 : 102,
                      },
                    ],
                  },
                },
        ),
      ),
    ),
  );

Future<List<YardCollectionValue>?> _compare(List<Map<String, Object?>> runs) =>
    DioYardOperationBackend(
      _server(runs),
      permissions: const {'impound:read', 'checklist_runs:read'},
      isOnline: () => true,
    ).compare('processo-1');

class _Backend extends YardOperationBackend {
  Object? failure;
  List<YardProcessItem> items = const [
    YardProcessItem(
      processId: 'processo-1',
      vehiclePlate: 'ABC1D23',
      yardName: 'Pátio Sul',
      status: 'RECEPTION',
    ),
  ];
  final searches = <String>[];

  @override
  bool get onlineOnly => false;
  @override
  bool get canCompare => true;

  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async {
    searches.add(search);
    return YardOperationPage(items);
  }

  @override
  Future<List<YardCollectionValue>?> compare(String processId) async =>
      failure == null ? null : throw failure!;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<ProviderContainer> _open(WidgetTester tester, _Backend backend) async {
  final container = ProviderContainer(
    overrides: [
      pendingCountForActiveSessionProvider.overrideWith((_) async => 0),
      yardOperationAccessProvider.overrideWithValue(
        const YardOperationAccess(enabled: true),
      ),
      yardOperationBackendProvider.overrideWithValue(backend),
    ],
  );
  addTearDown(container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: YardOperationHomeScreen()),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

Future<void> _compareFromCard(WidgetTester tester) async {
  await tester.tap(find.text('ABC1D23'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('Comparar coleta'));
  // A barra de progresso gira atrás da janela: o quadro nunca assenta.
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _find(WidgetTester tester, String plate) async {
  await tester.tap(find.byTooltip('Open navigation menu'));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField), plate);
  await tester.tap(find.text('Buscar'));
  await tester.pumpAndSettle();
}

void main() {
  group('comparar com a coleta', () {
    test('lê a lista que o servidor manda na raiz', () async {
      final values = await _compare([
        _run('coleta', 'collection'),
        _run('chegada', 'custody_yard'),
      ]);
      expect(values!.single.collection, '100');
      expect(values.single.arrival, '102');
    });

    test('sem coleta não é falha', () async {
      expect(await _compare([]), isNull);
    });

    test('sem a vistoria de chegada é situação própria', () async {
      await expectLater(
        _compare([_run('coleta', 'collection')]),
        throwsA(isA<YardArrivalMissing>()),
      );
    });

    testWidgets('sem coleta, sem chegada, sem internet e falha: cada uma diz '
        'o que é', (tester) async {
      final backend = _Backend();
      final container = await _open(tester, backend);
      await _compareFromCard(tester);
      expect(find.text('Sem vistoria de coleta'), findsOneWidget);
      await tester.tap(find.text('Fechar'));
      await tester.pumpAndSettle();

      backend.failure = const YardArrivalMissing();
      await _compareFromCard(tester);
      expect(find.text('Sem vistoria de chegada'), findsOneWidget);
      await tester.tap(find.text('Fechar'));
      await tester.pumpAndSettle();

      backend.failure = const ApiServerError(statusCode: 500);
      await _compareFromCard(tester);
      expect(
        find.text('Comparação indisponível. Tente de novo.'),
        findsOneWidget,
      );
      expect(find.textContaining('internet'), findsNothing);

      // O aviso sai quando a pessoa parte para outra ação.
      await tester.tap(find.text('ABC1D23'));
      await tester.pumpAndSettle();
      expect(find.textContaining('indisponível'), findsNothing);
      await tester.tap(find.text('Fechar'));
      await tester.pumpAndSettle();

      container.read(networkStatusProvider.notifier).setOffline();
      await tester.pumpAndSettle();
      await _compareFromCard(tester);
      expect(find.text('Comparação precisa de internet.'), findsOneWidget);
    });

    testWidgets('o aviso de falha sai ao buscar outra placa', (tester) async {
      final backend = _Backend()
        ..failure = const ApiServerError(statusCode: 500);
      await _open(tester, backend);
      await _compareFromCard(tester);
      expect(find.textContaining('indisponível'), findsOneWidget);
      await _find(tester, 'ABC');
      expect(find.textContaining('indisponível'), findsNothing);
    });
  });

  group('a situação do carro', () {
    for (final (status, inspection, label) in [
      ('ACTIVE_CUSTODY', null, 'No pátio'),
      ('RELEASE_IN_PROGRESS', null, 'No pátio'),
      ('ACTIVE_CUSTODY', 'completed', 'No pátio'),
      ('ACTIVE_CUSTODY', 'in_progress', 'No pátio · Vistoria em andamento'),
      ('IN_REMOVAL', null, 'A caminho: registre a chegada no site'),
      ('RECEPTION', null, 'A vistoriar'),
      ('RECEPTION', 'in_progress', 'Em andamento'),
      ('RECEPTION', 'completed', 'Concluída'),
      ('RELEASED', null, 'Liberado'),
      // Lista guardada por versão antiga, sem a situação do carro.
      (null, null, 'A vistoriar'),
    ]) {
      testWidgets('$status com vistoria $inspection: $label', (tester) async {
        final backend = _Backend()
          ..items = [
            YardProcessItem(
              processId: 'processo-1',
              vehiclePlate: 'ABC1D23',
              yardName: 'Pátio Sul',
              status: status,
              entryInspectionStatus: inspection,
            ),
          ];
        await _open(tester, backend);
        expect(find.text('Pátio Sul · $label'), findsOneWidget);
      });
    }
  });

  testWidgets('a lista filtrada mostra a placa buscada e volta inteira', (
    tester,
  ) async {
    final backend = _Backend();
    await _open(tester, backend);
    expect(find.text('Limpar'), findsNothing);
    await _find(tester, ' abc ');
    expect(backend.searches.last, 'ABC');
    expect(find.text('Placa: ABC'), findsOneWidget);
    await tester.tap(find.text('Limpar'));
    await tester.pumpAndSettle();
    expect(backend.searches.last, '');
    expect(find.text('Limpar'), findsNothing);
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    expect(find.text('ABC'), findsNothing);
  });
}
