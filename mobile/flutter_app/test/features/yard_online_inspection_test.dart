import 'yard_l6_capture.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'dart:convert';
import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/signature_pad.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_online_inspection_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_destinations.dart';
import '../field_web/field_web_session_test.dart' show Transport, enter;
import 'package:erp_techsolutions_mobile/shared/ui/pending_work.dart';

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
);

class _Picker extends EvidencePickerService {
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async =>
      EvidencePickerResult(
        fileName: 'foto.png',
        mimeType: 'image/png',
        sizeBytes: _png.length,
        captureSource: source,
        bytes: _png,
      );
}

class _Api {
  _Api({
    this.photo = false,
    this.signature = false,
    this.vehicle = false,
    this.savedPhoto = false,
  }) {
    dio.interceptors.add(InterceptorsWrapper(onRequest: _handle));
  }
  final dio = Dio();
  final bool photo;
  final bool signature;
  final bool vehicle;
  final bool savedPhoto;
  bool incompleteReceipt = false;
  final calls = <RequestOptions>[];
  bool refusePatch = false;
  bool refuseUpload = false;
  Map<String, dynamic>? patch;
  // O PATCH pode chegar em runAsync; não agende o sinal na zona fake de criação.
  final patchSeen = Completer<void>.sync();
  int get writes => calls.where((r) => r.method == 'PATCH').length;
  void _handle(RequestOptions o, RequestInterceptorHandler handler) {
    calls.add(o);
    Object data = <String, dynamic>{};
    if (o.path.endsWith('/available')) {
      data = {
        'process_id': 'process',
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
            if (photo)
              {
                'id': 'photo',
                'type': 'photo_upload',
                'label': 'Foto da chegada',
                'required': true,
                'order': 2,
              },
            if (signature)
              {
                'id': 'signature',
                'type': 'signature',
                'label': 'Assinatura do vistoriador',
                'required': true,
                'order': 3,
                'metadata': {'signatureRole': 'inspector'},
              },
            if (vehicle)
              {
                'id': 'vehicle',
                'type': 'vehicle_selector',
                'label': 'Tipo do veículo',
                'required': true,
                'order': 4,
              },
          ],
        },
      };
    } else if (o.path.endsWith('/sync/checklist-actions')) {
      data = {
        'accepted': [
          {'server_run_id': 'run'},
        ],
      };
    } else if (o.path.endsWith('/comparison')) {
      data = {
        'run': {'status': 'in_progress'},
        'answers': [
          if (savedPhoto)
            {
              'componentId': 'photo',
              'value': ['previous-photo'],
              'updatedAt': '2027-01-01T00:00:00.000Z',
            },
        ],
        'attachments': [],
      };
    } else if (o.path.endsWith('/attachments')) {
      if (refuseUpload) {
        handler.reject(
          DioException(
            requestOptions: o,
            type: DioExceptionType.receiveTimeout,
          ),
        );
        return;
      }
      data = incompleteReceipt
          ? {'id': 'attachment'}
          : {'id': 'attachment', 'status': 'stored'};
    } else if (o.method == 'PATCH') {
      patch = Map<String, dynamic>.from(o.data as Map);
      if (!patchSeen.isCompleted) patchSeen.complete();
      if (refusePatch) {
        handler.reject(
          DioException(
            requestOptions: o,
            type: DioExceptionType.receiveTimeout,
          ),
        );
        return;
      }
      data = {
        'answers': [
          for (final a in patch!['answers'] as List)
            {...a as Map, 'updatedAt': '2027-01-01T00:00:00.000Z'},
        ],
      };
    }
    handler.resolve(
      Response(requestOptions: o, statusCode: 200, data: {'data': data}),
    );
  }
}

Future<ProviderContainer> _mount(WidgetTester tester, _Api api) async {
  final container = ProviderContainer(
    overrides: [
      yardOperationAccessProvider.overrideWithValue(
        const YardOperationAccess(enabled: true),
      ),
      evidencePickerProvider.overrideWithValue(_Picker()),
    ],
  );
  addTearDown(container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        home: YardOnlineInspectionScreen(
          client: api.dio,
          processId: 'process',
          isOnline: () =>
              container.read(networkStatusProvider) == NetworkStatus.online,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

void main() {
  for (final photo in [true, false]) {
    testWidgets('G01 guarda inclui evidencia sem resposta textual $photo', (
      tester,
    ) async {
      final api = _Api(photo: photo, signature: !photo);
      final container = await _mount(tester, api);
      final guard = container.read(pendingWorkProvider);
      expect(guard.hasPending, isFalse);
      if (photo) {
        await tester.tap(find.text('Adicionar foto'));
        await tester.pumpAndSettle();
      } else {
        await tester.ensureVisible(find.byType(SignaturePad));
        await tester.pumpAndSettle();
        final gesture = await tester.startGesture(
          tester.getCenter(find.byType(SignaturePad)),
        );
        await gesture.moveBy(const Offset(60, 10));
        await gesture.up();
        await tester.pump();
      }
      expect(guard.hasPending, isTrue);
      expect(api.writes, 0);
      await tester.pumpWidget(const SizedBox.shrink());
      expect(guard.hasPending, isFalse);
      api.dio.close();
    });
  }
  for (final action in ['Sair', 'Escolher operação', 'Trocar organização']) {
    testWidgets('G01 vistoria preservada ao cancelar $action', (tester) async {
      final api = _Api();
      final session = (await tester.runAsync(
        () => enter(Transport()..tow = true),
      ))!;
      final source = ManualConnectivitySource();
      addTearDown(source.dispose);
      final container = ProviderContainer(
        overrides: [
          fieldWebSessionProvider.overrideWithValue(session),
          connectivitySourceProvider.overrideWithValue(source),
          yardOperationAccessProvider.overrideWithValue(
            const YardOperationAccess(enabled: true),
          ),
          fieldYardWebDestinationProvider.overrideWithValue(
            (_, _, _) => Navigator(
              onGenerateRoute: (_) => MaterialPageRoute<void>(
                builder: (_) => YardOnlineInspectionScreen(
                  client: api.dio,
                  processId: 'process',
                  isOnline: () => true,
                ),
              ),
            ),
          ),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const FieldWebApp(),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pátio'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'VISTORIA NÃO ENVIADA');
      if (action == 'Escolher operação') {
        await tester.tap(find.text(action));
      } else {
        await tester.tap(find.byTooltip(action));
        if (action == 'Trocar organização') {
          await tester.pumpAndSettle();
          await tester.tap(find.text('Outra organização'));
        }
      }
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsOneWidget);
      await tester.tap(find.text('Ficar aqui'));
      await tester.pumpAndSettle();
      expect(find.text('VISTORIA NÃO ENVIADA'), findsOneWidget);
      expect(api.writes, 0);
      expect(session.session?.user.tenantId, 'org-test');
      await tester.pumpWidget(const SizedBox.shrink());
      api.dio.close();
    });
  }
  testWidgets(
    'C01-T1 acrescentar foto preserva vínculos já salvos após reabrir',
    (tester) async {
      final api = _Api(photo: true, savedPhoto: true);
      await _mount(tester, api);
      await tester.tap(find.text('Adicionar foto'));
      await tester.pumpAndSettle();
      for (var attempt = 0; attempt < 2; attempt++) {
        await tester.ensureVisible(find.text('Salvar e continuar depois'));
        await tester.tap(find.text('Salvar e continuar depois'));
        await tester.pumpAndSettle();
        final answer = (api.patch!['answers'] as List).singleWhere(
          (a) => a['componentId'] == 'photo',
        );
        expect(answer['value'], ['previous-photo', 'attachment']);
      }
      expect(
        api.calls.where((r) => r.path.endsWith('/attachments')),
        hasLength(1),
      );
    },
  );
  testWidgets(
    'L6-14 concluir fixo chama conclusão; salvar só envia respostas',
    (tester) async {
      final api = _Api();
      await _mount(tester, api);
      await tester.enterText(find.byType(TextField), 'Chegada conferida');
      expect(
        find.widgetWithText(OutlinedButton, 'Salvar e continuar depois'),
        findsOneWidget,
      );
      expect(
        find.widgetWithText(FilledButton, 'Concluir vistoria'),
        findsOneWidget,
      );
      final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).last);
      expect(scaffold.bottomNavigationBar, isNotNull);
      expect(
        find.descendant(
          of: find.byWidget(scaffold.bottomNavigationBar!),
          matching: find.text('Concluir vistoria'),
        ),
        findsOneWidget,
      );
      final before = tester.getRect(
        find.widgetWithText(FilledButton, 'Concluir vistoria'),
      );
      await tester.drag(find.byType(ListView).first, const Offset(0, -200));
      await tester.pumpAndSettle();
      expect(
        tester.getRect(find.widgetWithText(FilledButton, 'Concluir vistoria')),
        before,
      );
      await tester.tap(find.text('Salvar e continuar depois'));
      await tester.pumpAndSettle();
      expect(api.writes, 1);
      expect(api.calls.where((o) => o.path.endsWith('/complete')), isEmpty);
      await tester.tap(find.text('Concluir vistoria'));
      await tester.pumpAndSettle();
      expect(api.writes, 2);
      expect(
        api.calls.where(
          (o) => o.method == 'POST' && o.path.endsWith('/complete'),
        ),
        hasLength(1),
      );
      expect(find.text('Vistoria concluída'), findsWidgets);
    },
  );
  testWidgets(
    'L6-15 sair com resposta pendente ainda pergunta e permite continuar',
    (tester) async {
      final api = _Api()..refusePatch = true;
      await _mount(tester, api);
      await tester.enterText(find.byType(TextField), 'Trabalho pendente');
      await tester.tap(find.text('Salvar e continuar depois'));
      await tester.pumpAndSettle();
      await Navigator.of(
        tester.element(find.byType(YardOnlineInspectionScreen)),
      ).maybePop();
      await tester.pumpAndSettle();
      expect(find.text('Descartar trabalho não enviado?'), findsOneWidget);
      expect(find.text('Descartar'), findsOneWidget);
      await tester.tap(find.text('Ficar aqui'));
      await tester.pumpAndSettle();
      expect(find.text('Trabalho pendente'), findsOneWidget);
      expect(find.text('Não enviado. Não feche esta página.'), findsOneWidget);
    },
  );

  setUpAll(loadYardCaptureFonts);
  for (final variant in [
    ('claro', ErpMobileTheme.light()),
    ('escuro', ErpMobileTheme.dark()),
    ('contraste', ErpMobileTheme.highContrast()),
  ]) {
    testWidgets('L6 captura vistoria ${variant.$1} 390x812 fonte 1.5', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 812);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = _Api();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
          ],
          child: MaterialApp(
            theme: variant.$2,
            builder: (context, child) => yardCaptureFrame(context, child!, 1.5),
            home: YardOnlineInspectionScreen(
              client: api.dio,
              processId: 'process',
              isOnline: () => true,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Observação *', findRichText: true), findsOneWidget);
      expect(tester.takeException(), isNull);
      await captureYardScreen(tester, 'vistoria-${variant.$1}');
    });
  }

  testWidgets(
    'T-35 seletor de veículo reutiliza as opções do motor existente',
    (tester) async {
      final api = _Api(vehicle: true);
      await _mount(tester, api);
      await tester.enterText(find.byType(TextField), 'Veículo conferido');
      expect(find.text('Sedan'), findsOneWidget);
      await tester.tap(find.text('Sedan'));
      await tester.ensureVisible(find.text('Salvar e continuar depois'));
      await tester.tap(find.text('Salvar e continuar depois'));
      await tester.pumpAndSettle();
      expect(
        (api.patch!['answers'] as List).singleWhere(
          (a) => a['componentId'] == 'vehicle',
        )['value'],
        'sedan',
      );
    },
  );
  testWidgets('T-36 recibo incompleto não confirma nem libera foto', (
    tester,
  ) async {
    final api = _Api(photo: true)..incompleteReceipt = true;
    await _mount(tester, api);
    await tester.enterText(
      find.byType(TextField),
      'Foto aguardando confirmação',
    );
    await tester.tap(find.text('Adicionar foto'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Salvar e continuar depois'));
    await tester.tap(find.text('Salvar e continuar depois'));
    await tester.pumpAndSettle();
    expect(api.writes, 0);
    expect(
      find.textContaining('Não enviado. Não feche esta página.'),
      findsOneWidget,
    );
    expect(find.byType(Image), findsOneWidget);
  });
  testWidgets(
    'T-20 web envia a estrutura REST real e só confirma após resposta',
    (tester) async {
      final api = _Api();
      await _mount(tester, api);
      await tester.enterText(find.byType(TextField), 'Chegada conferida');
      await tester.tap(find.text('Salvar e continuar depois'));
      await tester.pumpAndSettle();
      expect(api.patch!['answers'], [
        {
          'componentId': 'text',
          'value': 'Chegada conferida',
          'metadata': {},
          'expectedVersion': null,
        },
      ]);
      expect(find.text('Respostas salvas'), findsOneWidget);
    },
  );
  testWidgets('T-21 timeout preserva resposta e permite reenvio', (
    tester,
  ) async {
    final api = _Api()..refusePatch = true;
    await _mount(tester, api);
    await tester.enterText(
      find.byType(TextField),
      'Resposta que não pode sumir',
    );
    await tester.tap(find.text('Salvar e continuar depois'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Não enviado. Não feche esta página.'),
      findsOneWidget,
    );
    expect(find.text('Respostas salvas'), findsNothing);
    expect(find.text('Resposta que não pode sumir'), findsOneWidget);
    api.refusePatch = false;
    await tester.ensureVisible(find.text('Salvar e continuar depois'));
    await tester.tap(find.text('Salvar e continuar depois'));
    await tester.pumpAndSettle();
    expect(api.writes, 2);
    expect(
      (api.patch!['answers'] as List).single['value'],
      'Resposta que não pode sumir',
    );
  });
  testWidgets('T-22 queda de rede não envia e mantém edição na memória', (
    tester,
  ) async {
    final api = _Api();
    final container = await _mount(tester, api);
    await tester.enterText(find.byType(TextField), 'Aguardando conexão');
    container.read(networkStatusProvider.notifier).setOffline();
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Salvar e continuar depois'));
    expect(
      tester
          .widget<OutlinedButton>(
            find.widgetWithText(OutlinedButton, 'Salvar e continuar depois'),
          )
          .onPressed,
      isNull,
    );
    expect(api.writes, 0);
    expect(find.text('Aguardando conexão'), findsOneWidget);
  });
  testWidgets(
    'T-23 foto recusada permanece na faixa e o reenvio conserva os bytes',
    (tester) async {
      final api = _Api(photo: true)..refuseUpload = true;
      await _mount(tester, api);
      await tester.enterText(find.byType(TextField), 'Com foto');
      await tester.tap(find.text('Adicionar foto'));
      await tester.pumpAndSettle();
      expect(find.byType(Image), findsOneWidget);
      await tester.ensureVisible(find.text('Salvar e continuar depois'));
      await tester.tap(find.text('Salvar e continuar depois'));
      await tester.pumpAndSettle();
      expect(find.byType(Image), findsOneWidget);
      expect(api.writes, 0);
      api.refuseUpload = false;
      await tester.ensureVisible(find.text('Salvar e continuar depois'));
      await tester.tap(find.text('Salvar e continuar depois'));
      await tester.pumpAndSettle();
      final uploads = api.calls.where((r) => r.path.endsWith('/attachments'));
      expect(uploads.length, 2);
      for (final request in uploads) {
        final data = request.data as FormData;
        expect(Map.fromEntries(data.fields)['componentId'], 'photo');
        final actual = await data.files.single.value
            .finalize()
            .fold<BytesBuilder>(BytesBuilder(), (b, bytes) => b..add(bytes));
        expect(actual.takeBytes(), _png);
      }
      expect(
        (api.patch!['answers'] as List)
            .where((a) => a['componentId'] == 'photo')
            .single['value'],
        ['attachment'],
      );
    },
  );
  testWidgets('T-24 assinatura usa papel do modelo e envia PNG com metadados', (
    tester,
  ) async {
    final api = _Api(signature: true);
    await _mount(tester, api);
    await tester.enterText(find.byType(TextField).first, 'Vistoria assinada');
    await tester.enterText(find.byType(TextField).last, 'Vistoriador de teste');
    await tester.ensureVisible(find.byType(SignaturePad));
    await tester.pumpAndSettle();
    final start = tester.getCenter(find.byType(SignaturePad));
    final gesture = await tester.startGesture(start);
    // Ultrapassa o limiar de pan por toque (36 px); 30 x 10 não inicia traço.
    await gesture.moveBy(const Offset(60, 10));
    await gesture.up();
    await tester.pump();
    expect(
      tester
          .widget<SignaturePad>(find.byType(SignaturePad))
          .controller
          .isNotEmpty,
      true,
    );
    await tester.ensureVisible(find.text('Salvar e continuar depois'));
    await tester.pumpAndSettle();
    await tester.runAsync(() async {
      // Inicia o handler na zona real: PNG e Dio precisam do loop assíncrono,
      // enquanto o despacho de gestos do binding usa a zona fake do teste.
      tester
          .widget<OutlinedButton>(
            find.widgetWithText(OutlinedButton, 'Salvar e continuar depois'),
          )
          .onPressed!();
      await api.patchSeen.future.timeout(const Duration(seconds: 10));
    });
    await tester.pumpAndSettle();
    final request = api.calls.singleWhere(
      (r) => r.path.endsWith('/attachments'),
    );
    final form = request.data as FormData;
    final metadata =
        jsonDecode(form.fields.singleWhere((f) => f.key == 'metadata').value)
            as Map;
    expect(metadata['signatureRole'], 'inspector');
    expect(metadata['signatureStatus'], 'signed');
    expect(form.files.single.value.contentType!.mimeType, 'image/png');
    final png = await form.files.single.value.finalize().fold<BytesBuilder>(
      BytesBuilder(),
      (bytes, chunk) => bytes..add(chunk),
    );
    expect(png.takeBytes().take(8), [137, 80, 78, 71, 13, 10, 26, 10]);
    final answer = (api.patch!['answers'] as List).singleWhere(
      (a) => a['componentId'] == 'signature',
    );
    expect((answer['value'] as Map)['role'], 'inspector');
  });
}
