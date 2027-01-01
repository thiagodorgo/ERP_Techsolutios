import 'package:flutter_riverpod/flutter_riverpod.dart';

final pendingCountForActiveSessionProvider = FutureProvider<int>(
  (_) async => 0,
);
