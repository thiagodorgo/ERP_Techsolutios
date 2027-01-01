import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/shared/ui/theme_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../support/location_gate_test_support.dart';

class EmptyYard extends YardOperationBackend {
  @override
  bool get canCreateInspection => false;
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
  testWidgets('D01-T6 pátio sem guincho escolhe os três temas', (t) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(
      t,
      world,
      extraOverrides: [
        yardOperationAccessProvider.overrideWithValue(
          const YardOperationAccess(enabled: true),
        ),
        yardOperationBackendProvider.overrideWithValue(EmptyYard()),
        appEntryKnownProvider.overrideWithValue(true),
        appWebOnlyProvider.overrideWithValue(false),
        mobileScreenAccessProvider.overrideWithValue(
          const MobileScreenAccess.closed(),
        ),
      ],
    );
    container.read(appRouterProvider).go('/yard-operation');
    await settleGate(t);
    expect(find.text('Aparência'), findsOneWidget);
    await t.tap(find.text('Aparência'));
    await t.pumpAndSettle();
    expect(find.byType(ThemeSelector), findsOneWidget);
    for (final mode in ['dark', 'highContrast', 'light']) {
      await t.tap(find.byKey(Key('theme-option-$mode')));
      await t.pumpAndSettle();
      expect(container.read(themeModeProvider).requireValue.mode.name, mode);
    }
    await t.pumpWidget(const SizedBox.shrink());
  });
}
