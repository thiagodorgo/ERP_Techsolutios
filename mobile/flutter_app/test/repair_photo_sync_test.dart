// B-RAP-REPARO-REAPRESENTACAO (F3) — a fila offline das fotos de reparo:
// o que apaga o arquivo, de quem é a fila, o reenvio idempotente e a recusa de
// PDF antes do envio. Contrato real passa pelo dio de verdade.
import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photo_sync.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_api.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_repository.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/domain/repair_photo_models.dart';
import 'package:flutter_test/flutter_test.dart';

const _ana = (tenantId: 'org-1', userId: 'ana');
const _bia = (tenantId: 'org-1', userId: 'bia');
const _anaOutraOrg = (tenantId: 'org-2', userId: 'ana');
const _apresentacao = RepairPresentation(
  id: 'ap-1',
  processId: 'proc-1',
  state: 'OPEN',
  overdue: false,
);
final _hora = DateTime.utc(2026, 12, 29, 12);

enum _Falha { timeOut, semRede }

/// Servidor falso na porta HTTP: o contrato real passa pelo cliente de verdade.
class _Servidor extends Interceptor {
  final pedidos = <RequestOptions>[];
  Object envio = (201, _foto('stored'));
  FutureOr<void> Function()? antesDeResponder;

  List<Map<String, String>> get enviados => [
    for (final pedido in pedidos)
      if (pedido.path.endsWith('/photos'))
        Map.fromEntries((pedido.data as FormData).fields),
  ];

  List<MultipartFile> get arquivos => [
    for (final pedido in pedidos)
      if (pedido.path.endsWith('/photos'))
        ...(pedido.data as FormData).files.map((arquivo) => arquivo.value),
  ];

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    pedidos.add(options);
    Object resposta;
    if (options.path.endsWith('/photos')) {
      await antesDeResponder?.call();
      resposta = envio;
    } else {
      // GET /impound-presentations: lista vazia.
      resposta = (200, const <String, Object?>{'items': <Object?>[]});
    }
    switch (resposta) {
      case (final int codigo, final Object? corpo):
        final response = Response<Object?>(
          requestOptions: options,
          statusCode: codigo,
          data: corpo,
        );
        if (codigo < 300) {
          handler.resolve(response);
        } else {
          handler.reject(
            DioException(
              requestOptions: options,
              response: response,
              type: DioExceptionType.badResponse,
            ),
          );
        }
      case final _Falha falha:
        handler.reject(
          DioException(
            requestOptions: options,
            type: falha == _Falha.timeOut
                ? DioExceptionType.receiveTimeout
                : DioExceptionType.connectionError,
          ),
        );
    }
  }
}

Map<String, Object?> _foto(String status) => {
  'data': {'id': 'foto-remota', 'status': status},
};
Map<String, Object?> _recusa(String motivo) => {
  'error': {'reason': motivo},
};

EvidencePickerResult _imagem(int conteudo) => EvidencePickerResult(
  fileName: 'reparo.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 2,
  sha256: 'resumo-$conteudo',
  captureSource: EvidenceCaptureSource.camera,
  bytes: Uint8List.fromList([conteudo, 9]),
);

EvidencePickerResult _pdf() => EvidencePickerResult(
  fileName: 'reparo.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 2,
  sha256: 'resumo-pdf',
  captureSource: EvidenceCaptureSource.gallery,
  bytes: Uint8List.fromList([1, 2]),
);

class _Aparelho {
  _Aparelho({RepairPhotoStore? store, EvidenceBlobStore? blobs})
    : store = store ?? InMemoryRepairPhotoStore(),
      blobs = blobs ?? InMemoryEvidenceBlobStore();

  final RepairPhotoStore store;
  final EvidenceBlobStore blobs;
  final servidor = _Servidor();
  bool sessaoViva = true;

  late final _api = DioRepairPhotosApi(
    Dio(BaseOptions(baseUrl: 'http://servidor'))..interceptors.add(servidor),
  );

  RepairPhotosRepository repositorio([RepairPhotoOwner? dono = _ana]) =>
      RepairPhotosRepository(
        store: store,
        blobStore: blobs,
        api: _api,
        owner: dono,
        isCurrentSession: () => sessaoViva,
        clock: () => _hora,
      );

  RepairPhotoSyncService servico([RepairPhotoOwner? dono = _ana]) =>
      RepairPhotoSyncService(repository: repositorio(dono));

  Future<RepairPhotoDraft> captura(
    EvidencePickerResult picked, {
    RepairPhotoOwner dono = _ana,
    String position = 'PHOTO_01',
  }) => repositorio(
    dono,
  ).capture(presentation: _apresentacao, position: position, picked: picked);
}

void main() {
  test(
    'SQLite reabre arquivo, recupera captura e repete a chave até stored',
    () async {
      final dir = Directory.systemTemp.createTempSync(
        'd22reparo-2812-restart-',
      );
      addTearDown(() => dir.delete(recursive: true));
      final file = File('${dir.path}/erp.sqlite');
      // Montar o schema de teste não precisa sincronizar cada DDL com o SSD.
      // O banco e os blobs continuam em arquivos reabertos com outro executor.
      final db = AppDatabase(
        NativeDatabase(
          file,
          setup: (db) => db.execute('PRAGMA synchronous = OFF'),
        ),
      );
      final providers = ProviderContainer(
        overrides: [appDatabaseProvider.overrideWithValue(db)],
      );
      final old = _Aparelho(
        store: providers.read(repairPhotoStoreProvider),
        blobs: FileEvidenceBlobStore(rootPath: dir.path),
      );
      late final RepairPhotoDraft captured;
      try {
        captured = await old.captura(_imagem(7));
        // App interrompido depois da gravação atômica do arquivo.
        await old.store.update(
          captured.copyWith(status: RepairPhotoStatus.saving),
        );
      } finally {
        providers.dispose();
        await db.close();
      }

      final reopened = AppDatabase(NativeDatabase(file));
      addTearDown(reopened.close);
      final newProviders = ProviderContainer(
        overrides: [appDatabaseProvider.overrideWithValue(reopened)],
      );
      addTearDown(newProviders.dispose);
      final app = _Aparelho(
        store: newProviders.read(repairPhotoStoreProvider),
        blobs: FileEvidenceBlobStore(rootPath: dir.path),
      );
      final sync = app.servico();

      for (final otherOwner in [_bia, _anaOutraOrg]) {
        final other = app.repositorio(otherOwner);
        final otherSync = app.servico(otherOwner);
        expect(await other.loadDrafts(_apresentacao.id), isEmpty);
        expect(await otherSync.pendingCount(otherOwner.tenantId), 0);
        await otherSync.uploadTenant(otherOwner.tenantId);
      }
      expect(app.servidor.enviados, isEmpty);
      expect(await sync.hasPendingUpload(_ana.tenantId), isTrue);
      final drafts = await app.repositorio().loadDrafts(_apresentacao.id);
      expect(drafts.single.status, RepairPhotoStatus.pending);
      expect(drafts.single.clientActionId, captured.clientActionId);
      expect(await app.blobs.load(captured.localBlobRef!), [7, 9]);

      app.servidor.envio = _Falha.timeOut;
      await sync.uploadTenant(_ana.tenantId);
      expect(await app.blobs.load(captured.localBlobRef!), [7, 9]);
      app.servidor.envio = (201, _foto('stored'));
      await sync.uploadTenant(_ana.tenantId);
      await sync.uploadTenant(_ana.tenantId);
      expect(
        app.servidor.enviados.map((request) => request['client_action_id']),
        [captured.clientActionId, captured.clientActionId],
      );
      final stored = await app.repositorio().loadDrafts(_apresentacao.id);
      expect(stored.single.status, RepairPhotoStatus.stored);
      expect(stored.single.localBlobRef, isNull);
      expect(await app.blobs.load(captured.localBlobRef!), isNull);
    },
  );
  test(
    'G3: só "stored" apaga o arquivo; rejected, scan_failed, pending_review, '
    '409, erro, 404, 503, 401, timeout e sem rede preservam',
    () async {
      final casos = <(String, Object, RepairPhotoStatus)>[
        ('rejected', (201, _foto('rejected')), RepairPhotoStatus.rejected),
        (
          'scan_failed',
          (201, _foto('scan_failed')),
          RepairPhotoStatus.scanFailed,
        ),
        (
          'pending_review',
          (201, _foto('pending_review')),
          RepairPhotoStatus.pendingReview,
        ),
        (
          'invalidated',
          (201, _foto('invalidated')),
          RepairPhotoStatus.rejected,
        ),
        ('situação nova', (201, _foto('outra')), RepairPhotoStatus.failed),
        (
          'sem situação',
          (
            201,
            {
              'data': {'id': 'x'},
            },
          ),
          RepairPhotoStatus.failed,
        ),
        ('403', (403, _recusa('forbidden')), RepairPhotoStatus.forbidden),
        (
          '409',
          (409, _recusa('repair_presentation_closed')),
          RepairPhotoStatus.conflict,
        ),
        (
          '404',
          (404, _recusa('repair_presentation_not_found')),
          RepairPhotoStatus.rejected,
        ),
        ('422', (422, _recusa('x')), RepairPhotoStatus.rejected),
        ('500', (500, null), RepairPhotoStatus.failed),
        ('503', (503, null), RepairPhotoStatus.scanFailed),
        ('401', (401, null), RepairPhotoStatus.pending),
        ('timeout', _Falha.timeOut, RepairPhotoStatus.failed),
        ('sem rede', _Falha.semRede, RepairPhotoStatus.pending),
      ];
      for (final (nome, resposta, esperado) in casos) {
        final aparelho = _Aparelho();
        final servico = aparelho.servico();
        await aparelho.captura(_imagem(1));
        final rascunho = (await aparelho.store.loadForPresentation(
          _ana,
          'ap-1',
        )).single;
        final ref = rascunho.localBlobRef!;
        aparelho.servidor.envio = resposta;

        await servico.uploadTenant('org-1');

        final depois = (await aparelho.store.loadForPresentation(
          _ana,
          'ap-1',
        )).single;
        expect(depois.status, esperado, reason: nome);
        expect(depois.localBlobRef, ref, reason: nome);
        expect(await aparelho.blobs.load(ref), [1, 9], reason: nome);
        expect(aparelho.servidor.enviados, hasLength(1), reason: nome);
      }

      // Confirmado: apaga o arquivo e limpa a referência.
      final aparelho = _Aparelho();
      final servico = aparelho.servico();
      await aparelho.captura(_imagem(1));
      final ref = (await aparelho.store.loadForPresentation(
        _ana,
        'ap-1',
      )).single.localBlobRef!;
      await servico.uploadTenant('org-1');
      final depois = (await aparelho.store.loadForPresentation(
        _ana,
        'ap-1',
      )).single;
      expect(depois.status, RepairPhotoStatus.stored);
      expect(depois.localBlobRef, isNull);
      expect(await aparelho.blobs.load(ref), isNull);
      expect(aparelho.servidor.enviados, hasLength(1));
    },
  );

  test('G2: client_action_id é da captura (reenvio não duplica), e a fila é do '
      'usuário e da organização (G4)', () async {
    final aparelho = _Aparelho();
    final servico = aparelho.servico();
    await aparelho.captura(_imagem(1));
    final chave = (await aparelho.store.loadForPresentation(
      _ana,
      'ap-1',
    )).single.clientActionId;
    expect(chave, isNotEmpty);

    aparelho.servidor.envio = _Falha.timeOut;
    await servico.uploadTenant('org-1');

    // Outra pessoa e a mesma pessoa em outra organização: não veem nem enviam.
    for (final outro in [_bia, _anaOutraOrg]) {
      final dela = aparelho.servico(outro);
      expect(await aparelho.repositorio(outro).loadDrafts('ap-1'), isEmpty);
      expect(await dela.hasPendingUpload(outro.tenantId), isFalse);
      await dela.uploadTenant(outro.tenantId);
    }
    expect(aparelho.servidor.enviados, hasLength(1));

    // Reenvio com a MESMA chave: idempotente, não duplica.
    aparelho.servidor.envio = (201, _foto('stored'));
    await servico.uploadTenant('org-1');
    expect(aparelho.servidor.enviados, [
      for (var i = 0; i < 2; i++)
        {
          'stage': 'REPAIRS',
          'position': 'PHOTO_01',
          'presentation_id': 'ap-1',
          'client_action_id': chave,
        },
    ]);
    expect(
      (await aparelho.store.loadForPresentation(_ana, 'ap-1')).single.status,
      RepairPhotoStatus.stored,
    );

    // Uma NOVA captura gera outra chave (nunca reusa a antiga).
    await aparelho.captura(_imagem(2), position: 'PHOTO_02');
    final outraChave = (await aparelho.store.loadForPresentation(
      _ana,
      'ap-1',
    )).singleWhere((d) => d.position == 'PHOTO_02').clientActionId;
    expect(outraChave, isNot(chave));
  });

  test('G1: posição fora das 18 é recusada fechada na captura', () async {
    final aparelho = _Aparelho();
    await expectLater(
      aparelho.captura(_imagem(1), position: 'PHOTO_99'),
      throwsA(isA<ArgumentError>()),
    );
    expect(await aparelho.store.loadForPresentation(_ana, 'ap-1'), isEmpty);
    expect(aparelho.servidor.pedidos, isEmpty);
  });

  test('G5: PDF é recusado antes de enviar; nada vai ao servidor', () async {
    final aparelho = _Aparelho();
    await expectLater(aparelho.captura(_pdf()), throwsA(isA<ArgumentError>()));
    expect(await aparelho.store.loadForPresentation(_ana, 'ap-1'), isEmpty);
    expect(aparelho.servidor.pedidos, isEmpty);
  });

  test(
    'G4: a sessão muda durante o envio e a foto não é entregue nem mexe',
    () async {
      final aparelho = _Aparelho();
      final servico = aparelho.servico();
      await aparelho.captura(_imagem(1));
      aparelho.servidor.antesDeResponder = () => aparelho.sessaoViva = false;
      await servico.uploadTenant('org-1');

      expect(aparelho.servidor.enviados, hasLength(1));
      final depois = (await aparelho.store.loadForPresentation(
        _ana,
        'ap-1',
      )).single;
      expect(depois.status, RepairPhotoStatus.pending);
      expect(depois.localBlobRef, isNotNull);
      expect(await aparelho.blobs.load(depois.localBlobRef!), [1, 9]);
    },
  );

  test('uma foto gravada no servidor nunca volta a outra situação', () async {
    final aparelho = _Aparelho();
    final servico = aparelho.servico();
    await aparelho.captura(_imagem(1));
    await servico.uploadTenant('org-1');
    final antes = (await aparelho.store.loadForPresentation(
      _ana,
      'ap-1',
    )).single;
    expect(antes.status, RepairPhotoStatus.stored);

    await aparelho.store.update(
      antes.copyWith(status: RepairPhotoStatus.failed),
    );
    expect(
      (await aparelho.store.loadForPresentation(_ana, 'ap-1')).single.status,
      RepairPhotoStatus.stored,
    );
  });
}
