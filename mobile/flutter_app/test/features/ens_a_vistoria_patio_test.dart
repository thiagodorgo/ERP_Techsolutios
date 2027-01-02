// A vistoria de chegada abre por cima da lista do pátio, fora das rotas do app.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-patio';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({
    'impound:read',
    'impound:record_entry_inspection',
  }),
);

const _fields = [
  MobileChecklistField(
    id: 'f-km',
    type: MobileChecklistFieldType.text,
    label: 'Quilometragem',
    required: false,
    order: 1,
  ),
  MobileChecklistField(
    id: 'f-obs',
    type: MobileChecklistFieldType.text,
    label: 'Estado dos pneus',
    required: false,
    order: 2,
  ),
];

Widget _app() => ProviderScope(
  overrides: [
    bootstrapSessionProvider.overrideWith((_) async => _session),
    checklistLocalStoreProvider.overrideWithValue(
      InMemoryChecklistLocalStore(
        templates: const [
          MobileChecklistTemplate(
            id: 'cl-patio',
            tenantId: _tenant,
            title: 'Vistoria de chegada',
            isRequired: true,
            schemaVersion: 'v1',
            status: 'active',
          ),
        ],
        schemas: const [
          MobileChecklistSchema(
            id: 'schema-patio',
            checklistId: 'cl-patio',
            version: 'v1',
            title: 'Vistoria de chegada',
            fields: _fields,
          ),
        ],
      ),
    ),
    syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    workOrderLocalStoreProvider.overrideWithValue(
      InMemoryWorkOrderLocalStore([]),
    ),
  ],
  child: MaterialApp.router(
    routerConfig: GoRouter(
      initialLocation: '/yard-operation',
      routes: [
        GoRoute(
          path: '/yard-operation',
          builder: (context, _) => Scaffold(
            body: TextButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => const ChecklistRunScreen(
                    checklistId: 'cl-patio',
                    workOrderId: 'processo-1',
                    kind: MobileChecklistRunKind.yardEntry,
                  ),
                ),
              ),
              child: const Text('Vistoriar'),
            ),
          ),
        ),
      ],
    ),
  ),
);

void main() {
  testWidgets('a vistoria aberta por cima da lista mostra os itens e volta', (
    tester,
  ) async {
    await tester.pumpWidget(_app());
    await tester.pumpAndSettle();
    await tester.tap(find.text('Vistoriar'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.textContaining('Quilometragem'), findsOneWidget);
    expect(find.textContaining('Estado dos pneus'), findsOneWidget);
    // Sem a barra de baixo, não há toque que troque de tela no meio dela.
    expect(find.byType(MobileBottomNav), findsNothing);
    await tester.tap(find.byTooltip('Voltar'));
    await tester.pumpAndSettle();
    expect(find.text('Vistoriar'), findsOneWidget);
  });
}
