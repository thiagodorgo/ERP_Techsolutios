import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../campo/campo_test_support.dart' show temasCampo;

typedef _Modelo = ({String id, String tipo, String campo, List<String> fotos});

const _modelos = <_Modelo>[
  (
    id: 'modelo-carro',
    tipo: 'carro',
    campo: 'Estado do para-choque',
    fotos: ['Traseira do carro'],
  ),
  (
    id: 'modelo-moto',
    tipo: 'moto',
    campo: 'Estado do guidão',
    fotos: ['Painel da moto', 'Carenagem da moto'],
  ),
  (
    id: 'modelo-caminhao',
    tipo: 'caminhão',
    campo: 'Estado da cabine',
    fotos: ['Cabine do caminhão', 'Eixos do caminhão', 'Baú do caminhão'],
  ),
  (
    id: 'modelo-reboque',
    tipo: 'reboque',
    campo: 'Estado do engate',
    fotos: [
      'Engate do reboque',
      'Lança do reboque',
      'Lanternas do reboque',
      'Plataforma do reboque',
    ],
  ),
];

const _abrirColeta = 'Abrir vistoria de coleta';

class _ServidorVistoria extends PendingBackendChecklistRemoteApi {
  _ServidorVistoria(this.os);

  final WorkOrder os;

  @override
  Future<List<RemoteChecklistRun>> fetchRunsForWorkOrder(
    String workOrderId, {
    String? checklistId,
  }) async => [
    if (workOrderId == os.serverId &&
        (checklistId == null || checklistId == os.checklistId))
      RemoteChecklistRun(
        id: 'execucao-${os.checklistId}',
        checklistId: os.checklistId!,
        kind: MobileChecklistRunKind.collection,
        status: 'in_progress',
      ),
  ];

  @override
  Future<MobileChecklistSchema> fetchChecklistRender(String checklistId) async {
    final modelo = _modelos.singleWhere((m) => m.id == checklistId);
    return MobileChecklistSchema(
      id: 'schema-${modelo.id}',
      checklistId: modelo.id,
      version: '1',
      title: 'Vistoria de ${modelo.tipo}',
      fields: [
        MobileChecklistField(
          id: '${modelo.id}-estado',
          type: MobileChecklistFieldType.text,
          label: modelo.campo,
          required: true,
          order: 0,
        ),
        for (final (index, foto) in modelo.fotos.indexed)
          MobileChecklistField(
            id: '${modelo.id}-foto-$index',
            type: MobileChecklistFieldType.photoUpload,
            label: foto,
            required: true,
            order: index + 1,
          ),
      ],
    );
  }
}

Future<void> _abrirAtendimento(
  WidgetTester tester,
  _Modelo modelo,
  ThemeData tema, {
  bool podeAtender = true,
}) async {
  final sessao = BootstrapSession(
    activeTenant: const TenantContext(
      tenantId: 'org-guincho',
      displayName: 'Operação de guincho',
    ),
    enabledModules: const [],
    permissions: PermissionSet({
      'work_orders:read',
      if (podeAtender) 'work_orders:status',
    }),
  );
  final os = WorkOrder(
    localId: 'os-${modelo.id}',
    serverId: 'os-${modelo.id}',
    tenantId: sessao.activeTenant.tenantId,
    code: 'OS-107',
    title: 'Serviço de guincho',
    customerName: 'Cliente de teste',
    serviceAddress: 'Local de coleta',
    status: WorkOrderStatus.inService,
    priority: WorkOrderPriority.normal,
    syncStatus: SyncStatus.synced,
    createdAt: DateTime.utc(2026, 12, 28),
    serviceType: WorkOrderServiceType.tow,
    checklistId: modelo.id,
  );
  final fila = InMemorySyncQueueRepository();
  final acoes = SyncActionFactory();
  final ordens = WorkOrderRepository(
    session: sessao,
    syncQueue: fila,
    actionFactory: acoes,
    localStore: InMemoryWorkOrderLocalStore([os]),
  );
  final vistorias = ChecklistRepository(
    session: sessao,
    syncQueue: fila,
    actionFactory: acoes,
    localStore: InMemoryChecklistLocalStore(),
    remoteApi: _ServidorVistoria(os),
  );
  final router = GoRouter(
    initialLocation: '/work-orders/${os.localId}/execute',
    routes: [
      GoRoute(
        path: '/work-orders/:workOrderId/execute',
        builder: (_, state) => WorkOrderExecuteScreen(
          workOrderId: state.pathParameters['workOrderId']!,
        ),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run',
        builder: (_, state) => ChecklistRunScreen(
          checklistId: state.pathParameters['checklistId']!,
          workOrderId: state.uri.queryParameters['workOrderId']!,
          kind: MobileChecklistRunKind.fromLegacyApiValue(
            state.uri.queryParameters['kind'],
          ),
        ),
      ),
    ],
  );
  addTearDown(router.dispose);
  addTearDown(ordens.dispose);
  addTearDown(vistorias.dispose);
  tester.view.physicalSize = const Size(390, 812);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        bootstrapSessionProvider.overrideWith((_) async => sessao),
        mobileScreenAccessProvider.overrideWithValue(
          MobileScreenAccess.fromFields(
            towAllowed: true,
            home: 'mobile.workOrders',
            screens: [
              'mobile.workOrders',
              if (podeAtender) ...[
                'mobile.towExecution',
                'mobile.towInspection',
              ],
            ],
          ),
        ),
        workOrderRepositoryProvider.overrideWithValue(ordens),
        checklistRepositoryProvider.overrideWithValue(vistorias),
      ],
      child: MaterialApp.router(theme: tema, routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  for (final tema in temasCampo.entries) {
    for (final modelo in _modelos) {
      testWidgets('T-07C-01 · ${modelo.tipo} · ${tema.key}', (tester) async {
        await _abrirAtendimento(tester, modelo, tema.value());
        final total = 1 + modelo.fotos.length;
        final abrir = find.widgetWithText(OutlinedButton, _abrirColeta);
        await tester.scrollUntilVisible(abrir, 240);
        await Scrollable.ensureVisible(tester.element(abrir), alignment: 0.5);
        await tester.pumpAndSettle();
        expect(abrir.hitTestable(), findsOneWidget);
        expect(
          find.text('Vistoria de ${modelo.tipo}\n0 de $total obrigatórios'),
          findsOneWidget,
        );

        await tester.tap(abrir);
        await tester.pumpAndSettle();

        expect(find.text('Vistoria de coleta'), findsOneWidget);
        expect(find.text('1 de 2 · Veículo'), findsOneWidget);
        expect(find.text(modelo.campo), findsOneWidget);
        expect(
          find.bySemanticsLabel(RegExp('0 de $total obrigatórios')),
          findsOneWidget,
        );
        // Km e combustível do veículo recolhido vêm antes e não são
        // obrigatórios (D-DONO-2812-KM-COMBUSTIVEL-NA-ENTRADA).
        expect(find.text('Km no hodômetro'), findsOneWidget);
        final estado = find.descendant(
          of: find.ancestor(
            of: find.text(modelo.campo),
            matching: find.byType(Card),
          ),
          matching: find.byType(TextField),
        );
        await tester.ensureVisible(estado);
        await tester.enterText(estado, 'Conferido na coleta');
        await tester.pumpAndSettle();
        expect(
          find.bySemanticsLabel(RegExp('1 de $total obrigatórios')),
          findsOneWidget,
        );

        await tester.tap(find.text('Tirar as fotos'));
        await tester.pumpAndSettle();
        expect(find.text('2 de 2 · Fotos'), findsOneWidget);
        expect(
          find.bySemanticsLabel(RegExp('1 de $total obrigatórios')),
          findsOneWidget,
        );
        for (final foto in modelo.fotos) {
          final campo = find.text(foto);
          await tester.scrollUntilVisible(
            campo,
            160,
            scrollable: find
                .descendant(
                  of: find.byKey(const ValueKey('vistoria-parte-1')),
                  matching: find.byType(Scrollable),
                )
                .first,
          );
          await Scrollable.ensureVisible(tester.element(campo), alignment: 0.5);
          await tester.pumpAndSettle();
          expect(campo.hitTestable(), findsOneWidget);
        }
      });
    }
  }

  testWidgets('T-07C-01 · sem permissão, oculta a entrada da vistoria', (
    tester,
  ) async {
    await _abrirAtendimento(
      tester,
      _modelos.first,
      temasCampo['claro']!(),
      podeAtender: false,
    );

    expect(find.text('Ação não permitida'), findsOneWidget);
    expect(find.text('Vistorias'), findsNothing);
    expect(find.text(_abrirColeta), findsNothing);
    expect(find.byType(ChecklistRunScreen), findsNothing);
  });
}
