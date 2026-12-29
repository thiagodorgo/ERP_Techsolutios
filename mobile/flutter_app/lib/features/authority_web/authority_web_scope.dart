import 'package:flutter_riverpod/misc.dart' show Override;

import '../../core/evidence/evidence_picker.dart';
import '../../core/theme/theme_mode_notifier.dart';
import '../../core/theme/theme_mode_store.dart';
import '../authority/data/authority_removal_store.dart';
import '../authority/domain/authority_pow.dart';
import '../authority/state/authority_auth_notifier.dart';
import '../authority/state/authority_removals_controller.dart';
import 'authority_web_auth_notifier.dart';
import 'authority_web_photo.dart';
import 'authority_web_removals_controller.dart';
import 'authority_web_session.dart';

List<Override> authorityWebOverrides({
  EvidencePickerService photoPicker = const AuthorityWebPhotoPicker(),
}) => [
  authorityWebSessionStorageOverride(),
  evidencePickerProvider.overrideWithValue(photoPicker),
  themeModeStoreProvider.overrideWith((ref) => InMemoryThemeModeStore()),
  authorityOfflineQueueProvider.overrideWithValue(false),
  authorityRemovalStoreProvider.overrideWith(
    (ref) => InMemoryAuthorityRemovalStore(),
  ),
  authorityAuthStateProvider.overrideWith(AuthorityWebAuthNotifier.new),
  authorityRemovalsProvider.overrideWith(AuthorityWebRemovalsController.new),
  authorityChallengeSolverProvider.overrideWithValue(
    authoritySolveChallengeSliced,
  ),
];
