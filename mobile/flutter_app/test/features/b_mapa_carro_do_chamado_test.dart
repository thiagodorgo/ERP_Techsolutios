import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/field_dispatch_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/field_dispatch_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/field_dispatch_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/field_dispatch_decision_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'mapa-org';
const _user = 'cd010000-0000-4000-8000-000000000019';
const _dispatch = 'cd010000-0000-4000-8000-000000000020';

FieldDispatchSummary _summary({String? plate = 'AAA1A11'}) =>
    FieldDispatchSummary.fromJson({
      'id': _dispatch,
      'workOrderId': 'cd010000-0000-4000-8000-000000000021',
      'operatorUserId': _user,
      'status': 'assigned',
      'createdAt': '2027-01-01T00:00:00Z',
      'updatedAt': '2027-01-01T00:00:00Z',
      'towVehicle': plate == null
          ? null
          : {'id': 'car', 'plate': plate, 'model': 'Guincho', 'type': 'leve'},
    })!;

class _Remote implements FieldDispatchRemoteApi {
  _Remote(this.one);
  FieldDispatchSummary one;
  bool fail = false;
  @override
  Future<({List<FieldDispatchSummary> items, bool complete})>
  fetchMine() async {
    if (fail) throw const ApiNetworkError();
    return (items: [one], complete: true);
  }

  @override
  Future<FieldDispatchSummary?> fetchOne(String dispatchId) async {
    if (fail) throw const ApiNetworkError();
    return one;
  }
}

FieldDispatchRepository _repository(
  _Remote remote,
  InMemorySyncQueueRepository queue,
) => FieldDispatchRepository(
  tenantId: _tenant,
  userId: _user,
  queue: queue,
  actionFactory: SyncActionFactory(),
  workOrders: InMemoryWorkOrderLocalStore(),
  remote: remote,
);

Widget _app(
  FieldDispatchRepository repository,
  InMemorySyncQueueRepository queue,
) {
  final session = BootstrapSession(
    activeTenant: const TenantContext(
      tenantId: _tenant,
      displayName: 'Organização',
    ),
    enabledModules: const [],
    permissions: PermissionSet({
      'work_orders:read',
      'field_dispatch:read',
      'field_dispatch:update',
    }),
    user: const AuthenticatedUser(
      userId: _user,
      email: 'field@example.invalid',
      tenantRole: 'field_technician',
      tenantRoles: ['field_technician'],
      scope: 'tenant',
    ),
  );
  final router = GoRouter(
    initialLocation: '/test',
    routes: [
      GoRoute(
        path: '/test',
        builder: (_, _) =>
            const FieldDispatchDecisionScreen(dispatchId: _dispatch),
      ),
      GoRoute(path: '/work-orders', builder: (_, _) => const Text('Ordens')),
    ],
  );
  return ProviderScope(
    overrides: [
      bootstrapSessionProvider.overrideWith((_) async => session),
      fieldDispatchRepositoryProvider.overrideWithValue(repository),
      syncQueueRepositoryProvider.overrideWithValue(queue),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(),
      ),
      fieldDispatchSyncKickProvider.overrideWithValue(() {}),
    ],
    child: MaterialApp.router(
      theme: ErpMobileTheme.light(),
      routerConfig: router,
    ),
  );
}

void main() {
  testWidgets(
    'T-19 o cartão do chamado mostra o carro e mantém o último baixado sem rede',
    (tester) async {
      final remote = _Remote(_summary());
      final queue = InMemorySyncQueueRepository();
      final repository = _repository(remote, queue);
      await tester.pumpWidget(_app(repository, queue));
      await tester.pumpAndSettle();
      expect(find.text('Viatura: AAA1A11 · Guincho'), findsOneWidget);
      remote.fail = true;
      await tester.pump(fieldDispatchAutoRefresh);
      await tester.pumpAndSettle();
      expect(find.text('Viatura: AAA1A11 · Guincho'), findsOneWidget);
      expect(find.text('A OS pode ter mudado na central.'), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('CA-19 chamado sem carro não mostra viatura', (tester) async {
    final remote = _Remote(_summary(plate: null));
    final queue = InMemorySyncQueueRepository();
    await tester.pumpWidget(_app(_repository(remote, queue), queue));
    await tester.pumpAndSettle();
    // L1-11: campo vazio não ocupa a tela; a OS continua à mostra.
    expect(find.byKey(const Key('dispatch-tow-vehicle')), findsNothing);
    expect(find.textContaining('Viatura'), findsNothing);
    expect(find.byType(FieldDispatchDecisionScreen), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test(
    'CA-19 aceite guardado continua válido depois de a central trocar o carro',
    () async {
      final remote = _Remote(_summary());
      final queue = InMemorySyncQueueRepository();
      final repository = _repository(remote, queue);
      final before = await repository.loadView(_dispatch);
      await repository.decide(
        dispatch: before.dispatch!,
        decision: FieldDispatchDecision.accept,
      );
      remote.one = _summary(plate: 'BBB2B22');
      final after = await repository.loadView(_dispatch);
      expect(after.state, FieldDispatchViewState.queued);
    },
  );
}
