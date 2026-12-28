import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../sync/sync_providers.dart';

String? themeOwner(Ref ref) => ref.watch(currentSyncUserIdProvider);
