import 'package:flutter/material.dart';

import '../../../shared/theme/erp_mobile_theme.dart';
import 'authority_layout.dart';

/// "Meus pedidos": estado vazio da fatia a (a lista real é de fatia posterior).
class AuthorityMyRequestsScreen extends StatelessWidget {
  const AuthorityMyRequestsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return AuthorityScaffold(
      title: 'Meus pedidos',
      child: const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text(
            'Você ainda não tem pedidos de remoção.',
            textAlign: TextAlign.center,
            style: TextStyle(color: ErpMobileTheme.inkMuted),
          ),
        ),
      ),
    );
  }
}
