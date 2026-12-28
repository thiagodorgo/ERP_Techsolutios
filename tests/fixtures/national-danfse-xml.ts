export const fiscalAccessKey = "355030812000000000000010000000000042261200001ABCD0";

export const fiscalXml = `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">
  <infNFSe Id="NFS${fiscalAccessKey}">
    <xLocEmi>São Paulo</xLocEmi><xLocPrestacao>São Paulo</xLocPrestacao>
    <nNFSe>42</nNFSe><xTribNac>Serviço sintético</xTribNac>
    <verAplic>metadata-ignorada</verAplic><ambGer>1</ambGer><tpEmis>1</tpEmis>
    <cStat>100</cStat><dhProc>2026-12-26T09:04:05-03:00</dhProc><nDFSe>973</nDFSe>
    <emit>
      <CNPJ>00000000000001</CNPJ><IM>12345</IM><xNome>Emitente &amp; Serviços</xNome>
      <enderNac><xLgr>Rua Alfa</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><UF>SP</UF><CEP>01001000</CEP></enderNac>
    </emit>
    <valores><vBC>499.10</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>24.96</vISSQN><vTotalRet>32.10</vTotalRet><vLiq>467.00</vLiq></valores>
    <DPS versao="1.02">
      <infDPS Id="DPS355030820000000000000100001000000000000123">
        <tpAmb>2</tpAmb><dhEmi>2026-12-26T09:00:00-03:00</dhEmi><verAplic>metadata-ignorada</verAplic>
        <serie>1</serie><nDPS>123</nDPS><dCompet>2026-12-25</dCompet><tpEmit>1</tpEmit>
        <finNFSe>0</finNFSe><cLocEmi>3550308</cLocEmi>
        <prest><CNPJ>00000000000001</CNPJ><regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest>
        <toma>
          <CPF>00000000002</CPF><xNome>Tomador Sintético</xNome>
          <end><endNac><cMun>3550308</cMun><CEP>01002000</CEP></endNac>
            <xLgr>Rua Beta</xLgr><nro>20</nro><xCpl>Sala 1</xCpl><xBairro>Centro</xBairro>
          </end>
        </toma>
        <indDest>0</indDest>
        <serv>
          <locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest>
          <cServ><cTribNac>110101</cTribNac><cTribMun>101</cTribMun><xDescServ>Guarda &#x26; remoção</xDescServ></cServ>
        </serv>
        <valores>
          <vServPrest><vServ>499.10</vServ></vServPrest>
          <trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>2</tpRetISSQN><pAliq>4.00</pAliq></tribMun>
          <totTrib><indTotTrib>0</indTotTrib></totTrib></trib>
        </valores>
      </infDPS>
    </DPS>
  </infNFSe>
  <Signature xmlns="http://www.w3.org/2000/09/xmldsig#">
    <SignedInfo>
      <CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>
      <SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>
      <Reference URI="#NFS355030812000000000000010000000000042261200001ABCD0">
        <DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
        <DigestValue>c2ludGV0aWNv</DigestValue>
      </Reference>
    </SignedInfo>
    <SignatureValue>c2ludGV0aWNv</SignatureValue>
  </Signature>
</NFSe>`;
