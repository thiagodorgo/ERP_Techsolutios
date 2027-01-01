import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_access.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import 'package:erp_techsolutions_mobile/field_web/guincho/field_tow_web_home_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

FieldWebAccess _access({bool tow = true, Set<String> permissions = const {}}) =>
    FieldWebAccess(
      tow: tow,
      permissions: permissions,
      bootstrap: BootstrapSession(
        activeTenant: const TenantContext(
          tenantId: 'org-1',
          displayName: 'Organização',
        ),
        enabledModules: const [],
        permissions: PermissionSet(permissions),
      ),
    );

void main() {
  testWidgets(
    'K01-1 guincho ligado: mesma sessão mantém a operação; permissão nova troca',
    (tester) async {
      final client = Dio();
      final source = ManualConnectivitySource();
      addTearDown(client.close);
      addTearDown(source.dispose);
      final container = ProviderContainer(
        overrides: [connectivitySourceProvider.overrideWithValue(source)],
      );
      addTearDown(container.dispose);
      final destination = container.read(fieldTowWebDestinationProvider)!;
      Future<FieldTowWebApi?> pump(FieldWebAccess access) async {
        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp(home: destination(client, access, () => true)),
          ),
        );
        return tester
            .widget<FieldTowWebHomeScreen>(find.byType(FieldTowWebHomeScreen))
            .api;
      }

      final first = await pump(_access());
      expect(first!.client, same(client));
      expect(await pump(_access()), same(first));
      final changed = await pump(_access(permissions: {'work_orders:read'}));
      expect(changed, isNot(same(first)));
      expect(changed!.session.permissions.contains('work_orders:read'), isTrue);
      expect(await pump(_access(tow: false)), isNull);
      expect(find.text('Sem acesso à operação de guincho.'), findsOneWidget);
    },
  );
}
