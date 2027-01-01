import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/evidence/evidence_picker.dart';
import '../../core/sync/sync_providers.dart';

/// Um aviso só para todas as telas que abrem a câmera: a recusa do aparelho
/// chega de [cameraBlockedProvider] e a pessoa vai direto às configurações.
class CameraBlockedNotice extends ConsumerStatefulWidget {
  const CameraBlockedNotice({
    required this.navigatorKey,
    required this.child,
    super.key,
  });
  final GlobalKey<NavigatorState> navigatorKey;
  final Widget child;
  @override
  ConsumerState<CameraBlockedNotice> createState() =>
      _CameraBlockedNoticeState();
}

class _CameraBlockedNoticeState extends ConsumerState<CameraBlockedNotice> {
  bool _open = false;

  Future<void> _show() async {
    final context = widget.navigatorKey.currentContext;
    if (_open || context == null) return;
    _open = true;
    try {
      final settings = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Câmera bloqueada'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Fechar'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Abrir configurações'),
            ),
          ],
        ),
      );
      if (settings == true && mounted) {
        await ref.read(geolocatorLocationPortProvider).openAppSettings();
      }
    } finally {
      _open = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(cameraBlockedProvider, (_, _) => unawaited(_show()));
    return widget.child;
  }
}
