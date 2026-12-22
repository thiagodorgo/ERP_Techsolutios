import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/registry_options_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/registry_options.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/registry_assignment_section.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final class _VehiclesDeniedApi implements RegistryOptionsApi {
  bool teamsRequested = false;

  @override
  Future<List<VehicleOption>> fetchVehicles() async {
    throw const ApiForbiddenError();
  }

  @override
  Future<List<TeamOption>> fetchTeams() async {
    teamsRequested = true;
    return const [TeamOption(id: 'team-1', name: 'Equipe Alpha')];
  }
}

WorkOrder _workOrder() => WorkOrder(
  localId: 'wo-t10',
  serverId: 'srv-wo-t10',
  tenantId: 'tenant-t10',
  code: 'OS-T10',
  title: 'OS de teste',
  customerName: 'Cliente',
  serviceAddress: 'Rua Teste, 1',
  status: WorkOrderStatus.dispatched,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 22),
  assignedUserId: 'operator-t10',
);

void main() {
  testWidgets('T-10 recusa das viaturas mantém as equipes', (tester) async {
    final api = _VehiclesDeniedApi();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [registryOptionsApiProvider.overrideWithValue(api)],
        child: MaterialApp(
          home: Scaffold(
            body: RegistryAssignmentSection(workOrder: _workOrder()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(api.teamsRequested, isTrue);
    expect(
      find.text(
        'Você não tem acesso às viaturas. '
        'Peça ao administrador da organização.',
      ),
      findsOneWidget,
    );
    expect(find.byKey(const Key('registry-assignment-team')), findsOneWidget);

    await tester.tap(find.byKey(const Key('registry-assignment-team')));
    await tester.pumpAndSettle();
    expect(find.text('Equipe Alpha'), findsOneWidget);
  });
}
