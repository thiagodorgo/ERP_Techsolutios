// Analyzer já integra as dependências transitivas do pacote.
// ignore_for_file: depend_on_referenced_packages

import 'package:analyzer/dart/ast/ast.dart';
import 'package:analyzer/dart/ast/visitor.dart';
import 'package:analyzer/dart/analysis/utilities.dart';
import 'package:analyzer/source/line_info.dart';

class OcorrenciaLetra {
  const OcorrenciaLetra(this.linha, this.categoria);

  final int linha;
  final String categoria;
}

List<OcorrenciaLetra> analisarLetra(String fonte) {
  final resultado = parseString(content: fonte, throwIfDiagnostics: false);
  final constantes = _ConstantesMiudas();
  resultado.unit.accept(constantes);
  final visitante = _VisitanteLetra(
    resultado.lineInfo,
    constantes.nomes,
    constantes.numericas,
  );
  resultado.unit.accept(visitante);
  return visitante.ocorrencias;
}

class _Numeros extends RecursiveAstVisitor<void> {
  bool menorQueDoze = false;
  bool temNumero = false;

  @override
  void visitPrefixExpression(PrefixExpression node) {
    if (node.operator.lexeme == '-' &&
        (node.operand is IntegerLiteral || node.operand is DoubleLiteral)) {
      menorQueDoze = true;
    }
    super.visitPrefixExpression(node);
  }

  @override
  void visitIntegerLiteral(IntegerLiteral node) {
    temNumero = true;
    if (node.value != null && node.value! < 12) menorQueDoze = true;
  }

  @override
  void visitDoubleLiteral(DoubleLiteral node) {
    temNumero = true;
    if (node.value < 12) menorQueDoze = true;
  }
}

class _ConstantesMiudas extends RecursiveAstVisitor<void> {
  final nomes = <String>{};
  final numericas = <String>{};

  @override
  void visitVariableDeclarationList(VariableDeclarationList node) {
    if (node.isConst) {
      for (final variavel in node.variables) {
        final numeros = _Numeros();
        variavel.initializer?.accept(numeros);
        if (numeros.menorQueDoze) nomes.add(variavel.name.lexeme);
        if (numeros.temNumero) numericas.add(variavel.name.lexeme);
      }
    }
    super.visitVariableDeclarationList(node);
  }
}

class _VisitanteLetra extends RecursiveAstVisitor<void> {
  _VisitanteLetra(this.linhas, this.constantesMiudas, this.constantesNumericas);

  final Set<String> constantesMiudas;
  final Set<String> constantesNumericas;

  final LineInfo linhas;
  final ocorrencias = <OcorrenciaLetra>[];
  static const degraus = {
    'tituloTela',
    'tituloCartao',
    'corpo',
    'rotulo',
    'legenda',
  };

  void _declaracao(String? nome, int offset) {
    if (nome != null &&
        (nome.contains('fontSize') || nome.contains('FontSize'))) {
      ocorrencias.add(
        OcorrenciaLetra(linhas.getLocation(offset).lineNumber, 'L2'),
      );
    }
  }

  @override
  void visitNamedExpression(NamedExpression node) {
    if (node.parent is ArgumentList && node.name.label.name == 'fontSize') {
      final valor = node.expression;
      if (valor is! PrefixedIdentifier ||
          valor.prefix.name != 'PsLetra' ||
          !degraus.contains(valor.identifier.name)) {
        ocorrencias.add(
          OcorrenciaLetra(linhas.getLocation(node.offset).lineNumber, 'L1'),
        );
      }
    }
    if (node.parent is ArgumentList && node.name.label.name == 'fontSize') {
      final numeros = _Numeros();
      node.expression.accept(numeros);
      final valor = node.expression;
      if (numeros.menorQueDoze ||
          (valor is SimpleIdentifier &&
              constantesMiudas.contains(valor.name))) {
        ocorrencias.add(
          OcorrenciaLetra(linhas.getLocation(node.offset).lineNumber, 'L3'),
        );
      }
    }
    if (node.parent is ArgumentList &&
        node.name.label.name == 'textScaleFactor') {
      final numeros = _Numeros();
      node.expression.accept(numeros);
      if (numeros.temNumero ||
          (node.expression is SimpleIdentifier &&
              constantesNumericas.contains(
                (node.expression as SimpleIdentifier).name,
              ))) {
        ocorrencias.add(
          OcorrenciaLetra(linhas.getLocation(node.offset).lineNumber, 'L4'),
        );
      }
    }
    super.visitNamedExpression(node);
  }

  @override
  void visitPrefixedIdentifier(PrefixedIdentifier node) {
    if (node.prefix.name == 'TextScaler' &&
        node.identifier.name == 'noScaling') {
      ocorrencias.add(
        OcorrenciaLetra(linhas.getLocation(node.offset).lineNumber, 'L4'),
      );
    }
    super.visitPrefixedIdentifier(node);
  }

  @override
  void visitMethodInvocation(MethodInvocation node) {
    if (node.target?.toSource() == 'TextScaler' &&
        node.methodName.name == 'linear') {
      _escalaLinear(node.argumentList, node.offset);
    }
    super.visitMethodInvocation(node);
  }

  @override
  void visitInstanceCreationExpression(InstanceCreationExpression node) {
    final construtor = node.constructorName;
    final tipo = construtor.type;
    // Sem resolver imports, o parser pode ler TextScaler.linear como tipo qualificado.
    final nomeSeparado =
        tipo.name.lexeme == 'TextScaler' && construtor.name?.name == 'linear';
    final nomeNoTipo =
        tipo.importPrefix?.name.lexeme == 'TextScaler' &&
        tipo.name.lexeme == 'linear' &&
        construtor.name == null;
    if (nomeSeparado || nomeNoTipo) {
      _escalaLinear(node.argumentList, node.offset);
    }
    super.visitInstanceCreationExpression(node);
  }

  void _escalaLinear(ArgumentList argumentos, int offset) {
    final numeros = _Numeros();
    argumentos.accept(numeros);
    if (numeros.temNumero) {
      ocorrencias.add(
        OcorrenciaLetra(linhas.getLocation(offset).lineNumber, 'L4'),
      );
    }
  }

  @override
  void visitDeclaredVariablePattern(DeclaredVariablePattern node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitDeclaredVariablePattern(node);
  }

  @override
  void visitVariableDeclaration(VariableDeclaration node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitVariableDeclaration(node);
  }

  @override
  void visitSimpleFormalParameter(SimpleFormalParameter node) {
    _declaracao(node.name?.lexeme, node.name?.offset ?? node.offset);
    super.visitSimpleFormalParameter(node);
  }

  @override
  void visitFieldFormalParameter(FieldFormalParameter node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitFieldFormalParameter(node);
  }

  @override
  void visitSuperFormalParameter(SuperFormalParameter node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitSuperFormalParameter(node);
  }

  @override
  void visitFunctionTypedFormalParameter(FunctionTypedFormalParameter node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitFunctionTypedFormalParameter(node);
  }
}
