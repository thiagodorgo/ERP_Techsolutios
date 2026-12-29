import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart';
import '../support/location_gate_test_support.dart';

void main() {
  setUpAll(loadRoboto);

  for (final size in const [Size(360, 640), Size(390, 812), Size(390, 844)]) {
    for (final scale in const [1.0, 1.3, 2.0]) {
      testWidgets('T-06 · login $size $scale', (t) async {
        final world = GateWorld();
        world.auth.complete(
          const AuthState(status: AuthStatus.unauthenticated),
        );
        await pumpGateApp(t, world);
        fixarTela(t, size);
        t.platformDispatcher.textScaleFactorTestValue = scale;
        addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
        await settleGate(t);

        expect(find.byType(LoginScreen), findsOneWidget);
        expect(find.byType(TextField), findsNWidgets(2));
        expect(t.takeException(), isNull);
      });
    }
  }
}
