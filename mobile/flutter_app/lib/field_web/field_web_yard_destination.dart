import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/yard_operation/yard_operation_access.dart';
import '../features/yard_operation/yard_operation_backend.dart';
import '../features/yard_operation/yard_operation_home_screen.dart';
import '../features/yard_operation/yard_operation_http.dart';
import 'field_web_access.dart';

/// Liga a operação do pátio à casca: o acesso e o cliente são os da sessão em
/// memória. O navegador próprio mantém vistoria e fotos dentro deste escopo;
/// no navegador raiz elas leriam o acesso fechado de fora.
class FieldWebYardDestination extends StatefulWidget {
  const FieldWebYardDestination({
    super.key,
    required this.client,
    required this.access,
    required this.isOnline,
  });

  final Dio client;
  final FieldWebAccess access;
  final bool Function() isOnline;

  @override
  State<FieldWebYardDestination> createState() =>
      _FieldWebYardDestinationState();
}

class _FieldWebYardDestinationState extends State<FieldWebYardDestination> {
  late DioYardOperationBackend _backend = _create();

  DioYardOperationBackend _create() => DioYardOperationBackend(
    widget.client,
    permissions: widget.access.permissions,
    isOnline: () => widget.isOnline(),
  );

  @override
  void didUpdateWidget(FieldWebYardDestination oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.client, widget.client) ||
        !setEquals(oldWidget.access.permissions, widget.access.permissions)) {
      _backend = _create();
    }
  }

  @override
  Widget build(BuildContext context) => ProviderScope(
    overrides: [
      yardOperationAccessProvider.overrideWithValue(
        YardOperationAccess(
          enabled: widget.access.yard,
          yards: widget.access.yards,
        ),
      ),
      yardOperationBackendProvider.overrideWithValue(_backend),
    ],
    child: Navigator(
      onGenerateRoute: (settings) => MaterialPageRoute<void>(
        settings: settings,
        builder: (_) => const YardOperationHomeScreen(),
      ),
    ),
  );
}
