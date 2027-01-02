import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/local_db/database_provider.dart';
import '../../core/local_db/local_form_draft.dart';

/// Placas da lista do pátio guardada no aparelho, por processo. Sem a lista,
/// fica vazio.
final yardPlatesProvider = FutureProvider.autoDispose<Map<String, String>>((
  ref,
) async {
  final session = await ref.watch(bootstrapSessionProvider.future);
  try {
    final saved = await LocalFormDraft(
      ref.read(appDatabaseProvider),
      session,
      form: 'yard_operation',
      recordId: 'arrivals',
      fieldId: 'list',
    ).load();
    return {
      for (final page in saved.values)
        for (final item in (jsonDecode(page) as Map)['items'] as List)
          if (item case {
            'process_id': final String id,
            'vehicle_plate': final String plate,
          })
            id: plate,
    };
  } catch (_) {
    return const {};
  }
});
