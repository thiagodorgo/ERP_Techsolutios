import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/auth/auth_notifier.dart';
import '../../core/bootstrap/app_entry_provider.dart';
import 'yard_operation_access.dart';

YardOperationAccess createYardOperationAccess(Ref ref) {
  final key = ref.watch(sessionKeyProvider);
  final answer = ref.watch(appEntryProvider).value;
  if (key == null || answer == null || answer.key != key) {
    return const YardOperationAccess();
  }
  final access = answer.access;
  if (access == null) return const YardOperationAccess();
  // D-DONO-0101 amplia o antigo canal só de guincho: o servidor libera o
  // operador por access.yard, sem dar acesso às telas do guincho.
  return YardOperationAccess(
    enabled: access.yardEnabled,
    reason: access.yardReason,
    yards: access.yards,
  );
}
