import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../shared/theme/ps_cores.dart';

class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> {
  @override
  void initState() {
    super.initState();
    // O router redirect envia para /login ou / conforme o estado de auth.
    Future.delayed(const Duration(milliseconds: 2200), () {
      if (mounted) context.go('/');
    });
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: () => context.go('/'),
      child: Scaffold(
        backgroundColor: context.psCores.cabecalho,
        body: DecoratedBox(
          decoration: BoxDecoration(color: context.psCores.cabecalho),
          child: SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(28, 0, 28, 28),
              child: Column(
                children: [
                  const Spacer(),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(99),
                    child: LinearProgressIndicator(
                      minHeight: 4,
                      backgroundColor: context.psCores.superficie2,
                      valueColor: AlwaysStoppedAnimation(
                        context.psCores.sobreCabecalho,
                      ),
                    ),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: context.psCores.sobreCabecalho,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Text(
                        'Restaurando sessão…',
                        style: TextStyle(
                          color: context.psCores.sobreCabecalho,
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'TechSolutions ERP · Operação de campo',
                    style: TextStyle(
                      color: context.psCores.sobreCabecalho,
                      fontSize: 11,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
