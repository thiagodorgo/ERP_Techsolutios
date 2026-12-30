// B-PADRAO-MOBILE CA-15: todo aviso colorido se lê nos três temas. O tom sai de
// `PsCores`, e a letra e o ícone têm contraste com o fundo em que estão.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_comparison_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/tow_intake_draft.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/detalhe_os_view.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/field_dispatch_decision_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/tow_intake_form.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_stepper.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart' show loadRoboto;
import '../../support/contraste_test_support.dart';

const _org = 'org-tons';
const _os = '11111111-2222-4333-8444-555555555555';
final _dia = DateTime.utc(2026, 12, 30);

const _sessao = BootstrapSession(
  activeTenant: TenantContext(tenantId: _org, displayName: 'Organização'),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:status',
    'checklist_runs:read',
    'checklist_runs:update',
  }),
);

final _temas = {
  'claro': ErpMobileTheme.light(),
  'escuro': ErpMobileTheme.dark(),
  'alto contraste': ErpMobileTheme.highContrast(),
};

SyncAction _conflito() => SyncAction(
  clientActionId: 'c1',
  tenantId: _org,
  userId: _sessao.user.userId,
  type: WorkOrderSyncActionTypes.statusUpdate,
  payload: const {
    'local_id': _os,
    'server_id': 'srv-1',
    'new_status': 'dispatched',
    'previous_status': 'scheduled',
  },
  status: SyncStatus.conflict,
  createdAt: _dia,
  lastErrorCode: 'REMOTE_CONFLICT',
  lastSafeError: 'A central mudou esta OS.',
);

WorkOrder _ordem() => WorkOrder(
  localId: _os,
  serverId: 'srv-1',
  tenantId: _org,
  code: 'OS-1',
  title: 'Guincho',
  customerName: 'Cliente',
  serviceAddress: 'Rua 1',
  status: WorkOrderStatus.scheduled,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.conflict,
  createdAt: _dia,
  scheduledAt: _dia,
);

InMemoryChecklistLocalStore _vistoriasIguais() => InMemoryChecklistLocalStore(
  templates: const [
    MobileChecklistTemplate(
      id: 'v1',
      tenantId: _org,
      title: 'Vistoria',
      isRequired: false,
      schemaVersion: 'v1',
      status: 'active',
    ),
  ],
  schemas: const [
    MobileChecklistSchema(
      id: 's1',
      checklistId: 'v1',
      version: 'v1',
      title: 'Vistoria',
      fields: [],
    ),
  ],
);

MobileChecklistRun _vistoria(MobileChecklistRunKind fase) => MobileChecklistRun(
  localId: fase.name,
  tenantId: _org,
  checklistId: 'v1',
  workOrderId: _os,
  schemaVersion: 'v1',
  status: MobileChecklistRunStatus.completed,
  kind: fase,
  executedByUserId: _sessao.user.userId,
  startedAt: _dia,
  syncStatus: SyncStatus.synced,
  answers: const {},
);

Future<void> _abrir(
  WidgetTester tester,
  ThemeData tema,
  Widget tela, {
  List<Override> overrides = const [],
}) async {
  tester.view.physicalSize = const Size(780, 1688);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        bootstrapSessionProvider.overrideWith((_) async => _sessao),
        currentSyncUserIdProvider.overrideWithValue(_sessao.user.userId),
        ...overrides,
      ],
      child: RepaintBoundary(
        key: const Key('captura'),
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: tema,
          routerConfig: GoRouter(
            routes: [GoRoute(path: '/', builder: (_, _) => tela)],
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

/// Com `ERP_CAPTURAS_DIR`, grava a tela em PNG fora do repositório.
Future<void> _captura(WidgetTester tester, String nome) async {
  final pasta = Platform.environment['ERP_CAPTURAS_DIR'];
  if (pasta == null || pasta.isEmpty) return;
  final area = tester.renderObject<RenderRepaintBoundary>(
    find.byKey(const Key('captura')),
  );
  await tester.runAsync(() async {
    final imagem = await area.toImage(pixelRatio: 2);
    final bytes = await imagem.toByteData(format: ui.ImageByteFormat.png);
    File('$pasta/${nome.replaceAll(' ', '-')}.png')
      ..parent.createSync(recursive: true)
      ..writeAsBytesSync(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(loadRoboto);

  for (final MapEntry(key: nome, value: tema) in _temas.entries) {
    group('no tema $nome', () {
      testWidgets('comparação sem divergências', (tester) async {
        final store = _vistoriasIguais();
        await store.saveRun(_vistoria(MobileChecklistRunKind.collection));
        await store.saveRun(_vistoria(MobileChecklistRunKind.delivery));
        await _abrir(
          tester,
          tema,
          const ChecklistComparisonScreen(checklistId: 'v1', workOrderId: _os),
          overrides: [
            checklistLocalStoreProvider.overrideWithValue(store),
            syncQueueRepositoryProvider.overrideWithValue(
              InMemorySyncQueueRepository(),
            ),
          ],
        );
        await _captura(tester, 'comparacao-$nome');
        final cartao = find.ancestor(
          of: find.text('Sem divergências'),
          matching: find.byType(Card),
        );
        expect(ilegiveis(tester, cartao), isEmpty);
      });

      testWidgets('detalhe da OS', (tester) async {
        await _abrir(
          tester,
          tema,
          Scaffold(
            body: DetalheOsView(
              props: DetalheOsViewProps(
                wo: _ordem(),
                now: _dia,
                slaDueAt: _dia.add(const Duration(hours: 1)),
                onBack: () {},
                onMap: () {},
                acao: DetalheOsAcao.iniciar,
                historico: const [],
                localizacao: const SizedBox.shrink(),
                gpsEntrega: true,
              ),
            ),
          ),
        );
        await _captura(tester, 'detalhe-os-$nome');
        expect(find.byKey(const Key('detalhe-os-janela')), findsOneWidget);
        expect(ilegiveis(tester, find.byType(DetalheOsView)), isEmpty);
      });

      testWidgets('cartão de conflito da OS', (tester) async {
        final fila = InMemorySyncQueueRepository();
        await fila.enqueue(_conflito());
        final store = InMemoryWorkOrderLocalStore([_ordem()]);
        await _abrir(
          tester,
          tema,
          Scaffold(
            body: WorkOrderConflictResolutionPanel(
              workOrder: _ordem(),
              repository: WorkOrderRepository(
                session: _sessao,
                syncQueue: fila,
                actionFactory: SyncActionFactory(),
                localStore: store,
              ),
            ),
          ),
          overrides: [
            workOrderConflictResolutionServiceProvider.overrideWithValue(
              WorkOrderConflictResolutionService(queue: fila, store: store),
            ),
          ],
        );
        await _captura(tester, 'conflito-os-$nome');
        expect(
          ilegiveis(
            tester,
            find.byKey(const Key('work-order-conflict-resolution-card')),
          ),
          isEmpty,
        );
      });

      testWidgets('cartão de conflito da fila de envio', (tester) async {
        final fila = InMemorySyncQueueRepository();
        await fila.enqueue(_conflito());
        await _abrir(
          tester,
          tema,
          const SyncScreen(),
          overrides: [
            syncQueueRepositoryProvider.overrideWithValue(fila),
            workOrderLocalStoreProvider.overrideWithValue(
              InMemoryWorkOrderLocalStore(),
            ),
          ],
        );
        await _captura(tester, 'conflito-envio-$nome');
        expect(
          ilegiveis(tester, find.byKey(const Key('conflict-card-c1'))),
          isEmpty,
        );
      });

      testWidgets('aviso da pré-entrada e etapa concluída', (tester) async {
        await _abrir(
          tester,
          tema,
          Scaffold(
            body: Column(
              children: [
                const WorkOrderStepper(
                  serviceType: null,
                  status: WorkOrderStatus.completed,
                ),
                Expanded(
                  child: TowIntakeForm(
                    workOrderCode: 'OS-1',
                    draft: const TowIntakeDraft.empty(),
                    onChanged: (_) {},
                    onSubmit: () {},
                    offline: false,
                    pendingSync: false,
                    busy: false,
                  ),
                ),
              ],
            ),
          ),
        );
        expect(ilegiveis(tester, find.byType(WorkOrderStepper)), isEmpty);
        final aviso = find.byKey(const Key('tow-intake-required'));
        await tester.scrollUntilVisible(
          aviso,
          200,
          scrollable: find.byType(Scrollable).first,
        );
        expect(ilegiveis(tester, aviso), isEmpty);
      });

      testWidgets('"Não foi possível iniciar" e "Recusar OS"', (tester) async {
        await _abrir(
          tester,
          tema,
          Builder(
            builder: (context) => TextButton(
              onPressed: () =>
                  showUnableToStartSheet(context, onSubmit: (_, _) async {}),
              child: const Text('abrir'),
            ),
          ),
        );
        await tester.tap(find.text('abrir'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Condições de segurança'));
        await tester.enterText(find.byType(TextField), 'Via interditada');
        await tester.pumpAndSettle();
        await _captura(tester, 'nao-iniciar-$nome');
        expect(
          ilegiveis(tester, find.byKey(const Key('block-submit'))),
          isEmpty,
        );
        expect(
          ilegiveis(
            tester,
            find
                .ancestor(
                  of: find.byIcon(Icons.warning_amber_outlined),
                  matching: find.byType(Container),
                )
                .first,
          ),
          isEmpty,
        );

        await _abrir(
          tester,
          tema,
          const Scaffold(body: FieldDispatchDeclineSheet()),
        );
        expect(
          ilegiveis(tester, find.byKey(const Key('dispatch-decline-confirm'))),
          isEmpty,
        );
      });

      testWidgets('faixa com botão em todos os tons', (tester) async {
        await _abrir(
          tester,
          tema,
          Scaffold(
            body: Column(
              children: [
                for (final tom in CampoTom.values)
                  CampoFaixa(
                    key: ValueKey(tom),
                    tom: tom,
                    icone: Icons.info_outline,
                    texto: 'Aviso',
                    acao: 'Abrir',
                    onAcao: () {},
                  ),
              ],
            ),
          ),
        );
        for (final tom in CampoTom.values) {
          expect(
            ilegiveis(tester, find.byKey(ValueKey(tom))),
            isEmpty,
            reason: '$tom',
          );
        }
      });
    });
  }
}
