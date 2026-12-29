// B-LEG-M02-04b — camada de DADOS da vistoria de SAÍDA do pátio (T-11).
// Sem tela: prova modelos, fila offline, envio idempotente (client_action_id),
// assinatura/recusa de quem retira e a comparação entrada × saída lida do
// servidor. Os três mandatos nomeados: nada se perde sem internet, replay não
// duplica e recusa sem assinatura exige motivo.

import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_comparison.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_signature_answer.dart';
import 'package:flutter_test/flutter_test.dart';

/// Fake de rede da SAÍDA: disponibilidade (`?phase=exit`), comparação do
/// servidor e criação idempotente — sem provedor real.
class _YardExitRemote extends PendingBackendChecklistRemoteApi
    implements YardChecklistRemoteApi {
  _YardExitRemote();

  String? createdId = 'server-yard-exit-run';
  bool offline = false;
  int availabilityCalls = 0;
  final List<String> sentCreateIds = [];

  // `implements` exige implementar TODO membro da interface; os dois da
  // entrada ficam como stub (o fluxo de saída não os usa).
  @override
  Future<YardChecklistAvailability> fetchYardAvailability(String processId) =>
      Future.error(const ApiNetworkError());

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<YardChecklistAvailability> fetchYardExitAvailability(
    String processId,
  ) async {
    availabilityCalls++;
    return YardChecklistAvailability(
      processId: processId,
      template: const MobileChecklistTemplate(
        id: 'car-exit-template',
        tenantId: '',
        title: 'Vistoria de saída',
        isRequired: false,
        schemaVersion: '1',
        status: 'active',
      ),
      schema: const MobileChecklistSchema(
        id: 'car-exit-template',
        checklistId: 'car-exit-template',
        version: '1',
        title: 'Vistoria de saída',
        fields: [
          MobileChecklistField(
            id: 'f-assinatura-responsavel',
            type: MobileChecklistFieldType.signature,
            label: 'Assinatura de quem retira',
            required: true,
            order: 1,
          ),
          MobileChecklistField(
            id: 'f-km',
            type: MobileChecklistFieldType.number,
            label: 'Quilometragem',
            required: true,
            order: 2,
          ),
        ],
      ),
    );
  }

  @override
  Future<YardExitComparison> fetchYardExitComparison(String processId) async {
    return YardExitComparison.fromJson({
      'entryRunId': 'entry-run',
      'exitRunId': 'exit-run',
      'entryStatus': 'completed',
      'exitStatus': 'completed_with_divergence',
      'state': 'comparable',
      'differences': [
        {
          'componentKey': 'km',
          'label': 'Quilometragem',
          'entryValue': '100',
          'exitValue': '150',
        },
      ],
      'acknowledgementStatus': 'pending',
      'releaseId': 'release-1',
      'recipientPartyId': 'party-1',
      'recipientName': 'Quem retira',
      'recipientVersion': 0,
      'exitProofStatus': 'acknowledgement_pending',
    }, processId: processId);
  }

  @override
  Future<String> createYardExitRun({
    required String processId,
    required String clientActionId,
  }) async {
    sentCreateIds.add(clientActionId);
    if (offline) throw const ApiTimeoutError();
    return createdId!;
  }
}

class _UploadApi implements ChecklistAttachmentUploadApi {
  String status = 'pending_review';

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async => ChecklistAttachmentUploadResponse(
    attachmentId: 'attachment-1',
    status: status,
  );
}

void main() {
  test('kind: custody_exit vira a fase de saída do pátio', () {
    expect(
      MobileChecklistRunKind.fromApiValue('custody_exit'),
      MobileChecklistRunKind.yardExit,
    );
    expect(MobileChecklistRunKind.yardExit.apiValue, 'custody_exit');
    expect(
      MobileChecklistRunKind.fromServerRole('custody_exit'),
      MobileChecklistRunKind.yardExit,
    );
    expect(MobileChecklistRunKind.yardExit.label, 'Saída do pátio');
  });

  test('criação da saída envia somente processo e fase exit', () {
    final action = SyncAction(
      clientActionId: 'yard-exit-action-1',
      tenantId: devBootstrapSession.activeTenant.tenantId,
      userId: devBootstrapSession.user.userId,
      type: 'checklist.yard_run_create',
      payload: const {
        'process_id': 'process-1',
        'phase': 'exit',
        'local_run_id': 'clrun-x_1',
      },
      status: SyncStatus.pending,
      createdAt: DateTime.utc(2026, 12, 29),
    );

    final encoded = const ChecklistSyncCodec().encodeRequest([action]);
    final item = (encoded['actions'] as List).single as Map;
    expect(item['type'], 'checklist.yard_run_create');
    expect(item['payload'], {'process_id': 'process-1', 'phase': 'exit'});
  });

  test('comparação entrada × saída é lida do servidor (parse)', () async {
    final repo = ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: InMemorySyncQueueRepository(),
      actionFactory: SyncActionFactory(),
      localStore: InMemoryChecklistLocalStore(),
      remoteApi: _YardExitRemote(),
    );
    final comparison = await repo.fetchYardExitComparison('process-exit');
    expect(comparison.hasDivergence, isTrue);
    expect(comparison.state, 'comparable');
    expect(comparison.differences.single.componentKey, 'km');
    expect(comparison.recipientPartyId, 'party-1');
    expect(comparison.recipientName, 'Quem retira');
    expect(comparison.recipientVersion, 0);
    expect(comparison.exitProofStatus, 'acknowledgement_pending');
    expect(comparison.hasActiveRelease, isTrue);
  });

  test('nada se perde sem internet: criação, respostas e foto ficam', () async {
    final tenant = devBootstrapSession.activeTenant.tenantId;
    final store = InMemoryChecklistLocalStore();
    final queue = InMemorySyncQueueRepository();
    final blobs = InMemoryEvidenceBlobStore();
    final remote = _YardExitRemote();
    final repo = ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: store,
      remoteApi: remote,
      blobStore: blobs,
    );
    await repo.cacheYardExitAvailability('process-exit');
    final run = await repo.startYardExitRun('process-exit');
    expect(run.kind, MobileChecklistRunKind.yardExit);
    expect(run.serverId, isNull);

    await repo.saveAnswer(
      runId: run.localId,
      answer: MobileChecklistAnswer(
        fieldId: 'f-km',
        numberValue: 150,
        answeredAt: DateTime.utc(2026, 12, 29),
      ),
    );
    await repo.saveAnswer(
      runId: run.localId,
      answer: MobileChecklistAnswer(
        fieldId: 'f-assinatura-responsavel',
        textValue: MobileChecklistSignatureAnswer(
          status: 'signed',
          role: 'responsible',
          name: 'Quem retira',
          attachmentId: 'attachment-1',
        ).encode(),
        answeredAt: DateTime.utc(2026, 12, 29),
      ),
    );
    final att = await repo.addAttachment(
      runId: run.localId,
      fieldId: 'foto-saida',
      fileName: 'saida.jpg',
      mimeType: 'image/jpeg',
      bytes: Uint8List.fromList([1, 2, 3]),
    );
    final blobRef = att.localBlobRef!;

    remote.offline = true;
    await repo.downloadPendingRuns();
    // Sem rede nada some: serverId continua vazio, respostas e blob intactos.
    expect((await store.loadRun(run.localId))!.serverId, isNull);
    expect(
      (await store.loadRun(run.localId))!.answers['f-km']!.numberValue,
      150,
    );
    expect(await blobs.load(blobRef), isNotNull);
    expect(
      (await queue.pendingForTenant(tenant)).length,
      greaterThanOrEqualTo(3),
    );

    remote.offline = false;
    await repo.downloadPendingRuns();
    expect(
      (await store.loadRun(run.localId))!.serverId,
      'server-yard-exit-run',
    );
    expect(
      (await store.loadRun(run.localId))!.answers['f-km']!.numberValue,
      150,
    );
    // O MESMO client_action_id foi reenviado (offline e online) — idempotente.
    expect(remote.sentCreateIds, [
      remote.sentCreateIds.first,
      remote.sentCreateIds.first,
    ]);
  });

  test('replay não duplica: uma só criação por run, mesmo id reusado', () async {
    final tenant = devBootstrapSession.activeTenant.tenantId;
    final queue = InMemorySyncQueueRepository();
    final remote = _YardExitRemote();
    final repo = ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: InMemoryChecklistLocalStore(),
      remoteApi: remote,
    );
    await repo.cacheYardExitAvailability('process-exit');
    await repo.startYardExitRun('process-exit');
    final criadas = (await queue.actionsForTenant(
      tenant,
    )).where((a) => a.type == 'checklist.yard_run_create').toList();
    expect(criadas.length, 1);
    expect(criadas.single.payload['phase'], 'exit');
    final clientActionId = criadas.single.clientActionId;

    // Reenvio da criação NÃO cria segunda ação nem segunda run local; o mesmo
    // client_action_id é reusado (o servidor devolve a MESMA run `already_applied`).
    await repo.downloadPendingRuns();
    await repo.downloadPendingRuns();
    final criadasDepois = (await queue.actionsForTenant(
      tenant,
    )).where((a) => a.type == 'checklist.yard_run_create').toList();
    expect(criadasDepois.length, 1);
    expect(remote.sentCreateIds, [clientActionId]);
    final runLocais = await repo.getRunsForWorkOrder('process-exit');
    expect(
      runLocais.where((r) => r.kind == MobileChecklistRunKind.yardExit).length,
      1,
    );
  });

  test(
    'recusa sem assinatura exige motivo (e testemunhas) antes de enfileirar',
    () async {
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: InMemorySyncQueueRepository(),
        actionFactory: SyncActionFactory(),
        localStore: InMemoryChecklistLocalStore(),
        remoteApi: _YardExitRemote(),
      );
      expect(
        () => repo.acknowledgeYardExit(
          runId: 'run-1',
          acknowledgedByName: 'Quem retira',
          acknowledgedByRole: 'responsible',
          recipientPartyId: 'party-1',
          recipientVersion: 0,
          refused: true,
          refusalReason: '',
        ),
        throwsA(
          isA<ArgumentError>().having(
            (e) => e.message,
            'message',
            contains('motivo'),
          ),
        ),
      );
      // Com motivo e duas testemunhas distintas, enfileira sem erro.
      final ack = await repo.acknowledgeYardExit(
        runId: 'run-1',
        acknowledgedByName: 'Quem retira',
        acknowledgedByRole: 'responsible',
        recipientPartyId: 'party-1',
        recipientVersion: 0,
        refused: true,
        refusalReason: 'Não concorda com o estado do veículo',
        witnesses: const ['Testemunha A', 'Testemunha B'],
      );
      expect(ack.confirmed, isFalse);
    },
  );

  test(
    'foto da saída preserva até stored; rejeições e análise preservam',
    () async {
      final tenant = devBootstrapSession.activeTenant.tenantId;
      final store = InMemoryChecklistLocalStore();
      final blobs = InMemoryEvidenceBlobStore();
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: InMemorySyncQueueRepository(),
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: _YardExitRemote(),
        blobStore: blobs,
      );
      await repo.cacheYardExitAvailability('process-exit');
      final run = await repo.startYardExitRun('process-exit');
      final att = await repo.addAttachment(
        runId: run.localId,
        fieldId: 'foto-saida',
        fileName: 'saida.jpg',
        mimeType: 'image/jpeg',
        bytes: Uint8List.fromList([7, 8, 9]),
      );
      final ref = att.localBlobRef!;
      final api = _UploadApi();
      final uploader = ChecklistAttachmentUploadService(
        store: store,
        blobStore: blobs,
        api: api,
      );
      await repo.downloadPendingRuns();
      // rejeitada, erro (scan_failed) e em análise (pending_review) preservam.
      for (final status in ['pending_review', 'rejected', 'scan_failed']) {
        api.status = status;
        await uploader.uploadTenant(tenant);
        expect(await blobs.load(ref), isNotNull, reason: status);
      }
      // `stored` (enviada) libera o blob do aparelho.
      api.status = 'stored';
      await uploader.uploadTenant(tenant);
      expect(await blobs.load(ref), isNull);
    },
  );
}
