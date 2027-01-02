import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/sync/auto_sync_coordinator.dart';
import '../../core/sync/pending_count_provider.dart';

export '../../core/sync/pending_count_provider.dart'
    show pendingCountForActiveSessionProvider;

/// Muda quando um envio termina e deixou menos coisas no aparelho: as telas do
/// pátio releem a situação.
class YardSentSignal extends Notifier<int> {
  bool _sent = false;

  void _settle() {
    if (!_sent || ref.read(autoSyncCoordinatorProvider).isRunning) return;
    _sent = false;
    state++;
  }

  @override
  int build() {
    ref.listen(pendingCountForActiveSessionProvider, (before, now) {
      final (had, has) = (before?.value, now.value);
      if (had == null || has == null || has >= had) return;
      _sent = true;
      _settle();
    });
    ref.listen(
      autoSyncCoordinatorProvider.select((sync) => sync.isRunning),
      (_, _) => _settle(),
    );
    return 0;
  }
}

final yardSentSignalProvider =
    NotifierProvider.autoDispose<YardSentSignal, int>(YardSentSignal.new);
