import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../shared/ui/ps_componentes.dart';

/// Endereço da página do portal, cujo login abre o aviso pendente.
/// PORTAL_BASE_URL é o BFF e não é um endereço de tela.
final authorityPortalPageProvider = Provider<Uri?>((ref) {
  const address = String.fromEnvironment('AUTHORITY_PORTAL_URL');
  final uri = Uri.tryParse(address);
  if (uri == null ||
      !{'https', 'http'}.contains(uri.scheme) ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty) {
    return null;
  }
  return uri;
});

final authorityPortalLauncherProvider = Provider<Future<bool> Function(Uri)>(
  (ref) =>
      (uri) => launchUrl(uri, mode: LaunchMode.externalApplication),
);

class AuthorityLocationNotice extends ConsumerStatefulWidget {
  const AuthorityLocationNotice({super.key});

  @override
  ConsumerState<AuthorityLocationNotice> createState() =>
      _AuthorityLocationNoticeState();
}

class _AuthorityLocationNoticeState
    extends ConsumerState<AuthorityLocationNotice> {
  bool _failed = false;

  Future<void> _open(Uri uri) async {
    var opened = false;
    try {
      opened = await ref.read(authorityPortalLauncherProvider)(uri);
    } catch (_) {
      opened = false;
    }
    if (mounted) setState(() => _failed = !opened);
  }

  @override
  Widget build(BuildContext context) {
    final uri = ref.watch(authorityPortalPageProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('Aviso de localização'),
        const SizedBox(height: 8),
        Text(uri == null ? 'Portal indisponível' : 'Aceite pendente'),
        if (uri != null) ...[
          const SizedBox(height: 12),
          PsSecondaryButton(
            label: 'Abrir o portal',
            onPressed: () => _open(uri),
          ),
        ],
        if (_failed) ...[
          const SizedBox(height: 8),
          Semantics(
            liveRegion: true,
            child: const Text('Não foi possível abrir o portal'),
          ),
        ],
      ],
    );
  }
}
