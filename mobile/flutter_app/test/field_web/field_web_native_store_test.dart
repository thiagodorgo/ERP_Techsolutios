import 'dart:io';

import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final action = SyncAction(
    clientActionId: 'test-action',
    tenantId: 'test-org',
    userId: 'test-user',
    type: 'test-only',
    payload: const {'value': 'preserved'},
    status: SyncStatus.pending,
    createdAt: DateTime.utc(2027),
  );
  test('W3-09 export nativo preserva arquivo e codec da fila do app', () async {
    final directory = await Directory.systemTemp.createTemp('web3-store-sync-');
    final file = File('${directory.path}/sync.json');
    await JsonFileSyncActionStore.file(file).save([action]);
    final restored = await JsonFileSyncActionStore.file(file).load();
    expect(restored, [action]);
    expect(
      SyncActionCodec.toJson(restored.single),
      SyncActionCodec.toJson(action),
    );
  });
  test('W3-10 export nativo preserva fila e retratos da autoridade', () async {
    final directory = await Directory.systemTemp.createTemp(
      'web3-store-authority-',
    );
    FileAuthorityRemovalStore open() =>
        FileAuthorityRemovalStore(directory: () async => directory);
    await open().saveQueue([action]);
    expect(await open().loadQueue(), [action]);
    final snapshot = AuthoritySnapshot(
      updatedAt: DateTime.utc(2027),
      items: const [],
    );
    await open().writeSnapshot('test-owner', snapshot);
    expect(
      (await open().readSnapshot('test-owner'))!.updatedAt,
      snapshot.updatedAt,
    );
    expect(await open().readSnapshot('other-owner'), isNull);
    await open().clearSnapshot('test-owner');
    expect(await open().readSnapshot('test-owner'), isNull);
    expect(await open().loadQueue(), [action]);
  });
}
