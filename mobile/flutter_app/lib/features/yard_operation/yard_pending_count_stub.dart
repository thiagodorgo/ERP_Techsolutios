import 'package:flutter_riverpod/flutter_riverpod.dart';

final pendingCountForActiveSessionProvider = FutureProvider<int>(
  (_) async => 0,
);

/// Sem fila no navegador, nunca muda.
final yardSentSignalProvider = Provider.autoDispose<int>((_) => 0);
