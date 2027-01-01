import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/network/connectivity_bridge.dart';
import 'field_web_access.dart';
import 'guincho/field_tow_web_home_screen.dart';

/// Liga a operação do guincho à casca: um único acesso ao servidor enquanto a
/// sessão e as permissões forem as mesmas, para não descartar formulário aberto.
class FieldWebTowDestination extends ConsumerStatefulWidget {
  const FieldWebTowDestination({
    super.key,
    required this.client,
    required this.access,
  });

  final Dio client;
  final FieldWebAccess access;

  @override
  ConsumerState<FieldWebTowDestination> createState() =>
      _FieldWebTowDestinationState();
}

class _FieldWebTowDestinationState
    extends ConsumerState<FieldWebTowDestination> {
  FieldTowWebApi? _api;

  FieldTowWebApi? _currentApi() {
    final bootstrap = widget.access.bootstrap;
    if (!widget.access.tow || bootstrap == null) return _api = null;
    final connectivity = ref.watch(connectivitySourceProvider);
    final current = _api;
    if (current != null &&
        identical(current.client, widget.client) &&
        identical(current.connectivity, connectivity) &&
        current.session == bootstrap) {
      return current;
    }
    return _api = FieldTowWebApi(widget.client, connectivity, bootstrap);
  }

  @override
  Widget build(BuildContext context) =>
      FieldTowWebHomeScreen(api: _currentApi());
}
