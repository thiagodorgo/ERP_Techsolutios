import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'evidence_blob_store_contract.dart';

final evidenceBlobStoreProvider = Provider<EvidenceBlobStore>((ref) {
  throw UnsupportedError('O navegador não usa o cofre de fotos do aparelho.');
});
