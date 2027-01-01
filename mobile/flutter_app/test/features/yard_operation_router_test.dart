import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';

import '../support/location_gate_test_support.dart';

class _Yard extends YardOperationBackend {
  @override
  bool get canCreateInspection => true;
  @override
  bool get onlineOnly => false;
  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async => const YardOperationPage([]);
  @override
  Future<Widget> inspection(String processId) => throw UnimplementedError();
  @override
  Future<List<YardCollectionValue>?> compare(String processId) async => null;
  @override
  Future<YardReception> reception(String processId) async =>
      const YardReception();
  @override
  Future<void> receive(String processId) => throw UnimplementedError();
}

void main() {
  testWidgets('T-41 operador sem guincho acessa a fila existente', (
    tester,
  ) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(
      tester,
      world,
      extraOverrides: [
        yardOperationAccessProvider.overrideWithValue(
          const YardOperationAccess(enabled: true),
        ),
        yardOperationBackendProvider.overrideWithValue(_Yard()),
        appEntryKnownProvider.overrideWithValue(true),
        appWebOnlyProvider.overrideWithValue(false),
        mobileScreenAccessProvider.overrideWithValue(
          const MobileScreenAccess.closed(),
        ),
        checklistLocalStoreProvider.overrideWithValue(
          InMemoryChecklistLocalStore(),
        ),
      ],
    );
    container.read(appRouterProvider).go('/sync');
    await settleGate(tester);
    expect(
      container.read(appRouterProvider).routeInformationProvider.value.uri.path,
      '/sync',
    );
  });
  for (final tow in [false, true]) {
    testWidgets(
      'T-18 login abre ${tow ? 'escolha das duas operações' : 'operação do pátio'}',
      (tester) async {
        final world = GateWorld(accepted: true)..signIn();
        final container = await pumpGateApp(
          tester,
          world,
          extraOverrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
            yardOperationBackendProvider.overrideWithValue(_Yard()),
            appEntryKnownProvider.overrideWithValue(true),
            appWebOnlyProvider.overrideWithValue(false),
            mobileScreenAccessProvider.overrideWithValue(
              tow
                  ? MobileScreenAccess.fromFields(
                      towAllowed: true,
                      home: 'mobile.workOrders',
                      screens: ['mobile.workOrders'],
                    )
                  : const MobileScreenAccess.closed(),
            ),
          ],
        );
        await settleGate(tester, frames: 30);
        final path = container
            .read(appRouterProvider)
            .routeInformationProvider
            .value
            .uri
            .path;
        expect(path, tow ? '/field-operations' : '/yard-operation');
        expect(
          find.text(tow ? 'Escolha a operação' : 'Operação do pátio'),
          findsOneWidget,
        );
        if (tow) {
          await tester.tap(find.text('Operação do pátio'));
          await settleGate(tester);
          expect(
            container
                .read(appRouterProvider)
                .routeInformationProvider
                .value
                .uri
                .path,
            '/yard-operation',
          );
          await tester.tap(find.byType(PopupMenuButton<String>));
          await settleGate(tester);
          expect(find.text('Trocar operação'), findsOneWidget);
          await tester.tap(find.text('Trocar operação'));
          await settleGate(tester);
          expect(
            container
                .read(appRouterProvider)
                .routeInformationProvider
                .value
                .uri
                .path,
            '/field-operations',
          );
        }
      },
    );
  }
  testWidgets('T-19 endereço de pátio não libera sem access.yard', (
    tester,
  ) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(
      tester,
      world,
      extraOverrides: [
        appEntryKnownProvider.overrideWithValue(true),
        appWebOnlyProvider.overrideWithValue(false),
        mobileScreenAccessProvider.overrideWithValue(
          MobileScreenAccess.fromFields(
            towAllowed: true,
            home: 'mobile.workOrders',
            screens: ['mobile.workOrders'],
          ),
        ),
      ],
    );
    container.read(appRouterProvider).go('/yard-operation');
    await settleGate(tester);
    expect(
      container.read(appRouterProvider).routeInformationProvider.value.uri.path,
      isNot('/yard-operation'),
    );
    expect(find.text('Operação do pátio'), findsNothing);
  });
}
