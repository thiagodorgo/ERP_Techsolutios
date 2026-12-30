// B-FECHA-VISTORIA-FOTOS (F3a) — a fila local das fotos da entrada: o que apaga
// o arquivo, de quem é a fila, o reenvio e a migração do banco do aparelho.
import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

const _ana = (tenantId: 'org-1', userId: 'ana');
const _bia = (tenantId: 'org-1', userId: 'bia');
const _anaOutraOrg = (tenantId: 'org-2', userId: 'ana');
const _processo = 'processo-1';
final _hora = DateTime.utc(2026, 12, 28, 12);

/// Servidor falso na porta HTTP: o contrato real passa pelo cliente de verdade.
class _Servidor extends Interceptor {
  bool vistoriaExiste = true;
  final pedidos = <RequestOptions>[];

  /// Resposta do envio: (código, corpo) ou o tipo de falha da conexão.
  Object envio = (201, _foto('stored'));
  FutureOr<void> Function()? antesDeResponder;

  List<Map<String, String>> get enviados => [
    for (final pedido in pedidos)
      if (pedido.path.endsWith('/photos'))
        Map.fromEntries((pedido.data as FormData).fields),
  ];

  List<RequestOptions> get aberturas =>
      pedidos.where((pedido) => pedido.method == 'PUT').toList();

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
    } else if (options.method == 'PUT') {
      vistoriaExiste = true;
      resposta = (200, const <String, Object?>{});
    } else {
      resposta = vistoriaExiste
          ? (200, const {'photos': <Object?>[]})
          : (404, _recusa('inspection_not_found'));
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
      case final DioExceptionType tipo:
        handler.reject(DioException(requestOptions: options, type: tipo));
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
  fileName: 'frente.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 2,
  sha256: 'resumo-$conteudo',
  captureSource: EvidenceCaptureSource.camera,
  bytes: Uint8List.fromList([conteudo, 9]),
);

/// O app fecha durante a gravação do arquivo: antes dele ou logo depois.
class _CofreCortado extends FileEvidenceBlobStore {
  _CofreCortado(String pasta, {required this.gravou}) : super(rootPath: pasta);

  final bool gravou;

  @override
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  }) async {
    if (gravou) await super.save(bytes, contentType: contentType, ref: ref);
    throw StateError('o app fechou');
  }
}

class _Aparelho {
  _Aparelho(this.db);

  final AppDatabase db;
  final blobs = InMemoryEvidenceBlobStore();
  final servidor = _Servidor();
  bool sessaoViva = true;

  late final store = DriftYardEntryPhotoStore(db);
  late final _api = DioYardEntryPhotoApi(
    Dio(BaseOptions(baseUrl: 'http://servidor'))..interceptors.add(servidor),
  );

  YardEntryPhotoService servico([YardPhotoOwner? dono = _ana]) =>
      YardEntryPhotoService(
        store: store,
        blobStore: blobs,
        api: _api,
        owner: dono,
        isCurrentSession: () => sessaoViva,
        clock: () => _hora,
      );

  Future<YardEntryPhotoDraft> unica([YardPhotoOwner dono = _ana]) async =>
      (await store.loadForProcess(dono, _processo)).single;
}

_Aparelho _novo() {
  final db = AppDatabase.openInMemory();
  addTearDown(db.close);
  return _Aparelho(db);
}

class _ComRede extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

void main() {
  test(
    'T-FVF-03 fila de fotos da entrada: só stored apaga o arquivo; rejected, '
    'scan_failed, pending_review, 403, 409, erro e timeout preservam',
    () async {
      final casos = <(String, Object, YardEntryPhotoStatus)>[
        ('rejected', (201, _foto('rejected')), YardEntryPhotoStatus.rejected),
        (
          'scan_failed',
          (201, _foto('scan_failed')),
          YardEntryPhotoStatus.scanFailed,
        ),
        (
          'pending_review',
          (201, _foto('pending_review')),
          YardEntryPhotoStatus.pendingReview,
        ),
        (
          'invalidated',
          (201, _foto('invalidated')),
          YardEntryPhotoStatus.rejected,
        ),
        ('situação nova', (201, _foto('outra')), YardEntryPhotoStatus.failed),
        ('sem situação', (201, null), YardEntryPhotoStatus.failed),
        ('403', (403, _recusa('x')), YardEntryPhotoStatus.forbidden),
        (
          '409 conflito',
          (409, _recusa('photo_replay_conflict')),
          YardEntryPhotoStatus.conflict,
        ),
        (
          '409 sem vistoria',
          (409, _recusa('inspection_required')),
          YardEntryPhotoStatus.waitingInspection,
        ),
        ('422', (422, _recusa('x')), YardEntryPhotoStatus.rejected),
        ('500', (500, null), YardEntryPhotoStatus.failed),
        ('503', (503, null), YardEntryPhotoStatus.scanFailed),
        ('401', (401, null), YardEntryPhotoStatus.pending),
        (
          'timeout',
          DioExceptionType.receiveTimeout,
          YardEntryPhotoStatus.failed,
        ),
        (
          'sem conexão',
          DioExceptionType.connectionError,
          YardEntryPhotoStatus.pending,
        ),
      ];
      for (final (nome, resposta, esperado) in casos) {
        final aparelho = _novo();
        final servico = aparelho.servico();
        await servico.capture(
          processId: _processo,
          position: 'FRONT',
          picked: _imagem(1),
        );
        final ref = (await aparelho.unica()).localBlobRef!;
        aparelho.servidor.envio = resposta;

        await servico.uploadTenant('org-1');

        final depois = await aparelho.unica();
        expect(depois.status, esperado, reason: nome);
        expect(depois.localBlobRef, ref, reason: nome);
        expect(await aparelho.blobs.load(ref), [1, 9], reason: nome);
        expect(aparelho.servidor.enviados, hasLength(1), reason: nome);
      }

      final aparelho = _novo();
      final servico = aparelho.servico();
      await servico.capture(
        processId: _processo,
        position: 'FRONT',
        picked: _imagem(1),
      );
      final ref = (await aparelho.unica()).localBlobRef!;
      await servico.uploadTenant('org-1');
      final depois = await aparelho.unica();
      expect(depois.status, YardEntryPhotoStatus.stored);
      expect(depois.localBlobRef, isNull);
      expect(await aparelho.blobs.load(ref), isNull);
    },
  );

  test('T-FVF-04 fila de fotos da entrada: reenvio com o mesmo client_action_id, '
      'recorte por organização e usuário, requisitos do DTO', () async {
    final aparelho = _novo();
    final servico = aparelho.servico();
    await servico.capture(
      processId: _processo,
      position: 'FRONT',
      picked: _imagem(1),
    );
    final chave = (await aparelho.unica()).clientActionId;
    aparelho.servidor.envio = DioExceptionType.receiveTimeout;
    await servico.uploadTenant('org-1');

    // Outra pessoa, e a mesma pessoa em outra organização: não veem nem enviam.
    for (final outro in [_bia, _anaOutraOrg]) {
      final dela = aparelho.servico(outro);
      expect(await dela.loadDrafts(_processo), isEmpty);
      expect(await dela.hasPendingUpload(outro.tenantId), isFalse);
      await dela.uploadTenant(outro.tenantId);
      await dela.uploadTenant('org-1');
    }
    await aparelho.servico(null).uploadTenant('org-1');
    expect(aparelho.servidor.enviados, hasLength(1));

    aparelho.servidor.envio = (200, _foto('stored'));
    await servico.uploadTenant('org-1');
    expect(aparelho.servidor.enviados, [
      for (var i = 0; i < 2; i++)
        {'stage': 'ENTRY', 'position': 'FRONT', 'client_action_id': chave},
    ]);
    final arquivo =
        (aparelho.servidor.pedidos.last.data as FormData).files.single;
    expect(arquivo.key, 'file');
    expect(arquivo.value.contentType.toString(), 'image/jpeg');
    expect((await aparelho.unica()).status, YardEntryPhotoStatus.stored);

    // As posições vêm da resposta; outra etapa e item inválido ficam fora.
    final requisitos = YardPhotoRequirement.parseList([
      {
        'position': 'POSICAO_NOVA',
        'label': 'Posição nova',
        'stage': 'ENTRY',
        'how_to': 'De frente.',
        'required': true,
        'recommended': false,
      },
      {'position': 'SAIDA', 'label': 'Saída', 'stage': 'EXIT'},
      {'label': 'sem posição'},
    ]);
    await aparelho.store.savePlan(
      _ana,
      _processo,
      YardEntryPhotoPlan(
        requirements: requisitos,
        storedPositions: const {'POSICAO_NOVA'},
        fetchedAt: _hora,
      ),
    );
    final plano = (await servico.loadPlan(_processo))!;
    expect(plano.requirements.single.toJson(), requisitos.single.toJson());
    expect(plano.requirements.single.required, isTrue);
    expect(entryPhotoProgress(plano, const []), (done: 1, total: 1));
    expect(await aparelho.servico(_bia).loadPlan(_processo), isNull);
  });

  test('sem vistoria aberta: abre uma vez, sem sobrescrever a de outra pessoa, '
      'e envia todas as fotos', () async {
    final aparelho = _novo()..servidor.vistoriaExiste = false;
    final servico = aparelho.servico();
    for (final posicao in ['FRONT', 'REAR']) {
      await servico.capture(
        processId: _processo,
        position: posicao,
        picked: _imagem(1),
      );
    }
    await servico.uploadTenant('org-1');
    final corpo = aparelho.servidor.aberturas.single.data as Map;
    expect(corpo.keys, {'inspected_at', 'expected_draft_revision'});
    expect(corpo['inspected_at'], _hora.toIso8601String());
    expect(corpo['expected_draft_revision'], isNotEmpty);
    expect(aparelho.servidor.enviados, hasLength(2));
  });

  test('a sessão muda durante o envio: a resposta não mexe na foto, e o passe '
      'para', () async {
    final aparelho = _novo();
    final servico = aparelho.servico();
    for (final posicao in ['FRONT', 'REAR']) {
      await servico.capture(
        processId: _processo,
        position: posicao,
        picked: _imagem(1),
      );
    }
    aparelho.servidor.antesDeResponder = () => aparelho.sessaoViva = false;
    await servico.uploadTenant('org-1');

    expect(aparelho.servidor.enviados, hasLength(1));
    for (final foto in await aparelho.store.loadForProcess(_ana, _processo)) {
      expect(foto.status, YardEntryPhotoStatus.pending);
      expect(await aparelho.blobs.load(foto.localBlobRef!), [1, 9]);
    }
  });

  test('duas passadas ao mesmo tempo enviam cada foto uma vez, e uma foto '
      'gravada nunca volta atrás', () async {
    final aparelho = _novo();
    final servico = aparelho.servico();
    await servico.capture(
      processId: _processo,
      position: 'FRONT',
      picked: _imagem(1),
    );
    final antes = await aparelho.unica();
    await Future.wait([
      servico.uploadTenant('org-1'),
      servico.uploadTenant('org-1'),
    ]);
    expect(aparelho.servidor.enviados, hasLength(1));
    await aparelho.store.update(
      antes.copyWith(status: YardEntryPhotoStatus.failed),
    );
    expect((await aparelho.unica()).status, YardEntryPhotoStatus.stored);
  });

  test(
    'o app fecha com foto na fila: ao reabrir, a foto sai com a mesma chave, '
    'e a limpeza interrompida termina',
    () async {
      final pasta = await Directory.systemTemp.createTemp('erp_fvf');
      addTearDown(() => pasta.delete(recursive: true));
      final arquivo = File('${pasta.path}/app.sqlite');
      final blobs = FileEvidenceBlobStore(rootPath: pasta.path);

      final antes = _Aparelho(AppDatabase(NativeDatabase(arquivo)));
      final ref = await blobs.save(
        Uint8List.fromList([7]),
        contentType: 'image/jpeg',
      );
      YardEntryPhotoDraft foto(String chave, YardEntryPhotoStatus status) =>
          YardEntryPhotoDraft(
            owner: _ana,
            processId: _processo,
            clientActionId: chave,
            position: 'FRONT',
            fileName: 'frente.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 1,
            sha256: 'resumo',
            capturedAt: _hora,
            localBlobRef: ref,
            status: status,
          );
      await antes.store.add(foto('na-fila', YardEntryPhotoStatus.pending));
      await antes.db.close();

      final depois = _Aparelho(AppDatabase(NativeDatabase(arquivo)));
      addTearDown(depois.db.close);
      final servico = YardEntryPhotoService(
        store: depois.store,
        blobStore: blobs,
        api: depois._api,
        owner: _ana,
        isCurrentSession: () => true,
      );
      expect(await servico.hasPendingUpload('org-1'), isTrue);
      await servico.uploadTenant('org-1');
      expect(depois.servidor.enviados.single['client_action_id'], 'na-fila');
      expect(await blobs.load(ref), isNull);

      // Confirmada, mas o app fechou antes de apagar: apaga sem reenviar.
      final outro = _novo();
      final sobra = await outro.blobs.save(
        Uint8List.fromList([8]),
        contentType: 'image/jpeg',
      );
      await outro.store.add(
        YardEntryPhotoDraft(
          owner: _ana,
          processId: _processo,
          clientActionId: 'confirmada',
          position: 'REAR',
          fileName: 'traseira.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 1,
          sha256: 'resumo',
          capturedAt: _hora,
          localBlobRef: sobra,
          status: YardEntryPhotoStatus.stored,
        ),
      );
      await outro.servico().uploadTenant('org-1');
      expect(outro.servidor.pedidos, isEmpty);
      expect((await outro.unica()).localBlobRef, isNull);
      expect(await outro.blobs.load(sobra), isNull);
    },
  );

  for (final gravou in [true, false]) {
    test(
      'o app fecha entre as duas gravações da captura, com o arquivo '
      '${gravou ? 'já gravado: a foto entra na fila e sai' : 'por gravar: a posição pede outra foto'}',
      () async {
        final pasta = await Directory.systemTemp.createTemp('erp_fvf_corte');
        addTearDown(() => pasta.delete(recursive: true));
        final banco = File('${pasta.path}/app.sqlite');
        YardEntryPhotoService servico(
          _Aparelho aparelho,
          EvidenceBlobStore cofre, [
          YardPhotoOwner dono = _ana,
        ]) => YardEntryPhotoService(
          store: aparelho.store,
          blobStore: cofre,
          api: aparelho._api,
          owner: dono,
          isCurrentSession: () => true,
          clock: () => _hora,
        );

        final antes = _Aparelho(AppDatabase(NativeDatabase(banco)));
        await expectLater(
          servico(antes, _CofreCortado(pasta.path, gravou: gravou)).capture(
            processId: _processo,
            position: 'FRONT',
            picked: _imagem(1),
          ),
          throwsStateError,
        );
        await antes.db.close();

        final depois = _Aparelho(AppDatabase(NativeDatabase(banco)));
        addTearDown(depois.db.close);
        final cofre = FileEvidenceBlobStore(rootPath: pasta.path);
        // Quem entrar no lugar não vê nem recupera a foto.
        expect(
          await servico(depois, cofre, _bia).loadDrafts(_processo),
          isEmpty,
        );
        expect((await depois.unica()).status, YardEntryPhotoStatus.saving);

        final reaberto = servico(depois, cofre);
        expect(await reaberto.hasPendingUpload('org-1'), gravou);
        expect(await reaberto.pendingCount('org-1'), gravou ? 1 : 0);
        final foto = (await reaberto.loadDrafts(_processo)).single;
        expect(foto.position, 'FRONT');
        expect(foto.owner, _ana);
        await reaberto.uploadTenant('org-1');
        if (gravou) {
          expect(
            depois.servidor.enviados.single['client_action_id'],
            foto.clientActionId,
          );
          expect((await depois.unica()).status, YardEntryPhotoStatus.stored);
          expect(await cofre.load(foto.localBlobRef!), isNull);
        } else {
          expect(foto.status, YardEntryPhotoStatus.fileMissing);
          expect(depois.servidor.enviados, isEmpty);
        }
      },
    );
  }

  test('a sincronização do app envia as fotos da entrada da sessão viva, e só '
      'delas', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    final aparelho = _novo();
    final container = ProviderContainer(
      overrides: [
        authStateProvider.overrideWith(AparFakeAuth.new),
        bootstrapSessionProvider.overrideWith(
          (_) async => aparSession(send: false),
        ),
        appDatabaseProvider.overrideWithValue(aparelho.db),
        evidenceBlobStoreProvider.overrideWithValue(aparelho.blobs),
        yardEntryPhotoApiProvider.overrideWithValue(aparelho._api),
        networkStatusProvider.overrideWith(_ComRede.new),
      ],
    );
    addTearDown(container.dispose);
    await container.read(authStateProvider.future);
    await container.read(bootstrapSessionProvider.future);

    const dono = (tenantId: aparTenant, userId: aparUser);
    final deOutraPessoa = aparelho.servico((
      tenantId: aparTenant,
      userId: 'outra-pessoa',
    ));
    for (final servico in [
      container.read(yardEntryPhotoServiceProvider),
      deOutraPessoa,
    ]) {
      await servico.capture(
        processId: _processo,
        position: 'FRONT',
        picked: _imagem(1),
      );
    }
    expect((await aparelho.unica(dono)).status, YardEntryPhotoStatus.pending);

    // Só a foto está pendente: a passada de um minuto acorda por causa dela.
    await container.read(autoSyncCoordinatorProvider.notifier).syncIfPending();

    expect(
      aparelho.servidor.enviados.single['client_action_id'],
      (await aparelho.unica(dono)).clientActionId,
    );
    expect((await aparelho.unica(dono)).status, YardEntryPhotoStatus.stored);
  });

  for (final missing in ['expense_damage_draft', 'yard_reception_drafts']) {
    test('banco v26 sem $missing ganha as duas tabelas na v27', () async {
      final pasta = await Directory.systemTemp.createTemp('erp_fvf_v26');
      addTearDown(() => pasta.delete(recursive: true));
      final arquivo = File('${pasta.path}/app.sqlite');
      final antigo = AppDatabase(NativeDatabase(arquivo));
      await antigo.customStatement('DROP TABLE $missing');
      await antigo.customStatement('PRAGMA user_version = 26');
      await antigo.close();

      final novo = AppDatabase(NativeDatabase(arquivo));
      addTearDown(novo.close);
      final versao = await novo.customSelect('PRAGMA user_version').getSingle();
      expect(versao.read<int>('user_version'), 29);
      expect(
        await novo.customSelect('SELECT * FROM expense_damage_draft').get(),
        isEmpty,
      );
      expect(
        await novo.customSelect('SELECT * FROM yard_reception_drafts').get(),
        isEmpty,
      );
    });
  }

  test('aparelho na versão 24 do banco: ganha a fila de fotos e não perde a '
      'fila que já tinha', () async {
    final pasta = await Directory.systemTemp.createTemp('erp_fvf_v24');
    addTearDown(() => pasta.delete(recursive: true));
    final arquivo = File('${pasta.path}/app.sqlite');
    final antigo = AppDatabase(NativeDatabase(arquivo));
    for (final sql in [
      'DROP TABLE yard_entry_photo_drafts',
      'DROP TABLE yard_entry_photo_plans',
      'DROP TABLE yard_reception_drafts',
      'INSERT INTO sync_actions (tenant_id, user_id, type, '
          'payload_json, status, client_action_id, created_at, retry_count) VALUES '
          "('org-1', 'ana', 'x', '{}', 'pending', 'c1', 1, 0)",
      'PRAGMA user_version = 24',
    ]) {
      await antigo.customStatement(sql);
    }
    await antigo.close();

    final novo = AppDatabase(NativeDatabase(arquivo));
    addTearDown(novo.close);
    final fila = await novo
        .customSelect('SELECT client_action_id FROM sync_actions')
        .get();
    expect(fila.single.read<String>('client_action_id'), 'c1');
    final versao = await novo.customSelect('PRAGMA user_version').getSingle();
    expect(versao.read<int>('user_version'), 29);
    final receptionQueue = await novo
        .customSelect('SELECT id FROM yard_reception_drafts')
        .get();
    expect(receptionQueue, isEmpty);
    expect(await DriftYardEntryPhotoStore(novo).loadWithFile(_ana), isEmpty);
    expect(
      await DriftYardEntryPhotoStore(novo).loadPlan(_ana, _processo),
      isNull,
    );
  });
}
