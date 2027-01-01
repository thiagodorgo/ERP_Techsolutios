import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_online_inspection_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_access.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Dio _client(List<String> calls) => Dio()
  ..interceptors.add(
    InterceptorsWrapper(
      onRequest: (options, handler) {
        calls.add('${options.method} ${options.path}');
        handler.resolve(
          Response(
            requestOptions: options,
            statusCode: 200,
            data: options.path.endsWith('/available')
                ? {
                    'data': {
                      'process_id': 'process-1',
                      'template': {
                        'id': 'template',
                        'version': 1,
                        'name': 'Chegada',
                        'status': 'published',
                        'items': [
                          {
                            'id': 'text',
                            'type': 'text',
                            'label': 'Observação',
                            'required': true,
                            'order': 1,
                          },
                        ],
                      },
                    },
                  }
                : {
                    'data': {
                      'items': [
                        {
                          'id': 'process-1',
                          'process_id': 'process-1',
                          'status': 'RECEPTION',
                          'vehicle_plate': 'ABC1D23',
                          'yard_name': 'Pátio Norte',
                        },
                      ],
                      'total': 1,
                      'limit': 20,
                      'offset': 0,
                    },
                  },
          ),
        );
      },
    ),
  );

void main() {
  testWidgets(
    'K01-2 pátio ligado: lista e vistoria usam o acesso e o cliente da sessão',
    (tester) async {
      final calls = <String>[];
      final client = _client(calls);
      final source = ManualConnectivitySource();
      addTearDown(client.close);
      addTearDown(source.dispose);
      final container = ProviderContainer(
        overrides: [connectivitySourceProvider.overrideWithValue(source)],
      );
      addTearDown(container.dispose);
      final destination = container.read(fieldYardWebDestinationProvider)!;
      Future<void> pump(FieldWebAccess access) async {
        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp(home: destination(client, access, () => true)),
          ),
        );
        await tester.pumpAndSettle();
      }

      YardOperationBackend backend() => ProviderScope.containerOf(
        tester.element(find.text('Operação do pátio')),
      ).read(yardOperationBackendProvider);

      const open = FieldWebAccess(
        yard: true,
        permissions: {'impound:read', 'impound:yard_checklist_create'},
      );
      await pump(open);
      expect(find.text('ABC1D23'), findsOneWidget);
      // O acesso vale só dentro da operação; fora dela segue fechado.
      expect(container.read(yardOperationAccessProvider).enabled, isFalse);

      final first = backend();
      await pump(
        const FieldWebAccess(
          yard: true,
          permissions: {'impound:read', 'impound:yard_checklist_create'},
        ),
      );
      expect(backend(), same(first));

      await tester.tap(find.text('Vistoria de chegada'));
      await tester.pumpAndSettle();
      expect(find.byType(YardOnlineInspectionScreen), findsOneWidget);
      expect(find.text('Sem acesso à operação do pátio.'), findsNothing);
      expect(calls.any((call) => call.endsWith('/available')), isTrue);

      // Acesso retirado pelo servidor fecha também a tela já aberta.
      await pump(const FieldWebAccess(permissions: {'impound:read'}));
      expect(find.byType(YardOnlineInspectionScreen), findsNothing);
      expect(find.text('Sem acesso à operação do pátio.'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}
