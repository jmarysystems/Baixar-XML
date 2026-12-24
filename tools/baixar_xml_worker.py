"""Worker do GitHub Actions: baixa XML da SEFAZ SEM manifestar.

Só distribuição DF-e (distNSU/consChNFe): grava resumos (resNFe) e XML
completos (procNFe) já disponíveis em xml_baixados. Nenhum evento de
ciência/confirmação/operação não realizada é enviado; pedidos antigos
com acao manifestar/negar são recusados sem chamar a SEFAZ.

Regras:
  • configuração e NSU por loja (xml_config_lojas); o certificado da
    Loja 01 serve às 4 lojas da mesma raiz de CNPJ;
  • trava de raiz: certificado de outra raiz não é usado;
  • cStat 137/656 ou fim da fila: próxima consulta só em 1 hora;
  • deduplicação por CNPJ+chave+schema e CNPJ+NSU; o resumo é
    substituído pelo XML completo quando ele chega.
"""

from __future__ import annotations

import base64
import gzip
import json
import os
import re
import ssl
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    pkcs12,
)

SUPA = os.environ.get("SUPABASE_URL", "https://cowbpaaaguylhlvnlaac.supabase.co")
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
ENDPOINT = "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx"

LOTES_POR_EXECUCAO = 3      # lotes de até 50 documentos por pedido/rodada
ESPERA_ENTRE_LOTES = 45     # segundos entre lotes em cadeia
TRAVA_SEGUNDOS = 3600       # 1 hora após 137/656/fim da fila

# Raiz ICP-Brasil v10 (ITI), mesma do worker CCG: o bundle padrão do
# GitHub Actions não a inclui. Hostname e cadeia continuam verificados.
ICP_BRASIL_V10_PEM = """-----BEGIN CERTIFICATE-----
MIIGrDCCBJSgAwIBAgIJANLVi0S/gZNCMA0GCSqGSIb3DQEBDQUAMIGYMQswCQYD
VQQGEwJCUjETMBEGA1UECgwKSUNQLUJyYXNpbDE9MDsGA1UECww0SW5zdGl0dXRv
IE5hY2lvbmFsIGRlIFRlY25vbG9naWEgZGEgSW5mb3JtYWNhbyAtIElUSTE1MDMG
A1UEAwwsQXV0b3JpZGFkZSBDZXJ0aWZpY2Fkb3JhIFJhaXogQnJhc2lsZWlyYSB2
MTAwHhcNMTkwNzAxMTkxNTU5WhcNMzIwNzAxMTIwMDU5WjCBmDELMAkGA1UEBhMC
QlIxEzARBgNVBAoMCklDUC1CcmFzaWwxPTA7BgNVBAsMNEluc3RpdHV0byBOYWNp
b25hbCBkZSBUZWNub2xvZ2lhIGRhIEluZm9ybWFjYW8gLSBJVEkxNTAzBgNVBAMM
LEF1dG9yaWRhZGUgQ2VydGlmaWNhZG9yYSBSYWl6IEJyYXNpbGVpcmEgdjEwMIIC
IjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAk3AxKl1ZtP0pNyjChqO7qNkn
+/sClZeqiV/Kd7KnnbkDbI2y3VWcUG7feCE/deIxot6GH6JXncRG794UZl+4doD0
D0/cEwBd4DvrDSZm0RT40xhmYYOTxZDJxv+coTHdmsT5aNmSkktfjzYX4HQHh/7M
em+kTOpT/3E4K6B7KVs9HkOT7nXx5yU1qYbVWqI0qpJM9mOTSFx8C9HiKcHvLCvt
1ioXKPAmFuHPkayOcXP2MXeb+VRNjWKU4E+L2t5uZPKVx1M/9i1DztlLb4K8OfYg
GaPDUSF1sxnoGk5qZHLleO6KjCpmuQepmgsBvxi2YNO7X2YUwQQx1AXNSolgtkAR
5gt+1WzxhbFUhItQqlhqxgWHefLmiT5T/Ctz/P2v+zSO4efkkIzsi1iwD+ypZvM2
lnIvB24RcSN6jzmCahLPX4CwjwIK6JsSoMVxIhpZHCguUP4LXqP8IWUZ6WgS/4zB
7B9E0EICl2rM1PRy+6ulv+ZOW256e8a0pijUB+hXM1msUq9L92476FAAX8va3sP7
+Uut94+bGHmubcTLImWUPrxNT7QyrvE3FyHicfiHioeFL2oV4cXTLZrEq2wS8R4P
KPdSzNn5Z9e2uMEGYQaSNO+OwvVycpIhOBOqrm12wJ9ZhWKtM5UOo34/o37r5ZBI
TYXAGbhqQDB9mWXwH+0CAwEAAaOB9jCB8zBOBgNVHSAERzBFMEMGBWBMAQEAMDow
OAYIKwYBBQUHAgEWLGh0dHA6Ly9hY3JhaXouaWNwYnJhc2lsLmdvdi5ici9EUENh
Y3JhaXoucGRmMEAGA1UdHwQ5MDcwNaAzoDGGL2h0dHA6Ly9hY3JhaXouaWNwYnJh
c2lsLmdvdi5ici9MQ1JhY3JhaXp2MTAuY3JsMB8GA1UdIwQYMBaAFHTzfv/8n1N6
8Xzrqz6kptoYukVjMB0GA1UdDgQWBBR0837//J9TevF866s+pKbaGLpFYzAPBgNV
HRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjANBgkqhkiG9w0BAQ0FAAOCAgEA
eCNhBSuy/Ih/T+1VOtAJju85SrtoE3vET1qXASpmjQllDHG/ph7VFNRAkC+gha+B
CbjoA5oJ/8wwl+Qdp1KGz6nXXFTLx3osU+kjm0srmBf9nyXHPqvFyvBeB0A7sYb7
TmII9GKD20oCxsdkccR/oE/JuTaNnGq0GYZ2aDb5v62uLi21Y6P9UBiTxZqQ4ojW
ET6kXNjlK238jpXv17FR8Sg3VusCvX7Q8eJkavvHHZDeWck2fSA+ycAc2JeL2Z0B
MSxGWpH32WM9J8+6XqCJUXHiWEV0zCE8wDYiYC+047pTxQI/gB/FcU7jvylh98DJ
kQPHd/Tp6Og3ynlDA9n9uBbxYHVRZs9vsZ/7xTFaxRe+zk8dhgKgZ/3RrcMFB570
2t8LFbyuUE/kQVY6rZ0QJ9qMWQ7VPLRwRhiMeU3k8WDJb/tBbOXHBqldTbWyQ+mp
MEDWhbrzE/IED82wAuO23Tb05cYk2xC7+Izef8fSc3XdJDuPSbcDpWukzyCDtSEH
isLiGEtIbYRiPsF3czlQPsnIEVoTTCWxHCH1zYR6zScSv18Qh69qVe2J40K5jZoP
GEOhq/oKhVJQAdvAFW5Odp7mF3Tk9nivjjsctJSxY26LFiV5GRV+07SSse4ti0aO
jO5PLg5SWjfcOtBG2rz02EIvQAmLcb0kGBtfdj0lW/w=
-----END CERTIFICATE-----"""

CABECALHO = """<?xml version="1.0" encoding="utf-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                 xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                 xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">
      <nfeDadosMsg>
{dados}
      </nfeDadosMsg>
    </nfeDistDFeInteresse>
  </soap12:Body>
</soap12:Envelope>"""

MOLDE_CHAVE = """        <distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
          <tpAmb>{tp_amb}</tpAmb>
          <cUFAutor>{cuf}</cUFAutor>
          <CNPJ>{cnpj}</CNPJ>
          <consChNFe><chNFe>{chave}</chNFe></consChNFe>
        </distDFeInt>"""

MOLDE_NSU = """        <distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
          <tpAmb>{tp_amb}</tpAmb>
          <cUFAutor>{cuf}</cUFAutor>
          <CNPJ>{cnpj}</CNPJ>
          <distNSU><ultNSU>{ult_nsu}</ultNSU></distNSU>
        </distDFeInt>"""


def agora_dt():
    return datetime.now(timezone.utc)


def agora():
    return agora_dt().strftime("%Y-%m-%dT%H:%M:%SZ")


def daqui_a_1h():
    return (agora_dt() + timedelta(seconds=TRAVA_SEGUNDOS)).strftime("%Y-%m-%dT%H:%M:%SZ")


def api(caminho, metodo="GET", corpo=None, bruto=False, cabecalhos=None):
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(
        SUPA + caminho, data=dados, method=metodo,
        headers={"apikey": SERVICE, "Authorization": f"Bearer {SERVICE}",
                 "Content-Type": "application/json",
                 "Prefer": "return=representation", **(cabecalhos or {})})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            conteudo = resp.read()
            if bruto:
                return resp.status, conteudo
            texto = conteudo.decode()
            return resp.status, (json.loads(texto) if texto else None)
    except urllib.error.HTTPError as exc:
        texto = exc.read().decode()
        try:
            return exc.code, json.loads(texto)
        except json.JSONDecodeError:
            return exc.code, texto


def api_tudo(caminho):
    """Lê paginando de 1000 em 1000 (teto do PostgREST)."""
    linhas, inicio = [], 0
    while True:
        st, r = api(caminho, cabecalhos={"Range-Unit": "items",
                                         "Range": f"{inicio}-{inicio + 999}"})
        if st not in (200, 206) or not r:
            return linhas
        linhas.extend(r)
        if len(r) < 1000:
            return linhas
        inicio += 1000


# ------------------------------------------------------------ configuração

def ler_configs():
    """Configuração por loja; [] enquanto o SQL não foi rodado."""
    st, r = api("/rest/v1/xml_config_lojas?select=*&order=cnpj")
    if st == 200 and r:
        return r
    if st != 200:
        print(f"xml_config_lojas indisponível ({st}) — rode o SQL de configuração")
    return []


def config_do_cnpj(cnpj):
    for cfg in ler_configs():
        if cfg.get("cnpj") == cnpj:
            return cfg
    return None


def salvar_config_loja(cnpj, **campos):
    campos["atualizado_em"] = agora()
    st, _ = api(f"/rest/v1/xml_config_lojas?cnpj=eq.{cnpj}", "PATCH", campos)
    return st < 300


def agendar_automaticos():
    """Cria pedido auto por loja ligada e fora da trava de 1 hora."""
    criados = 0
    for cfg in ler_configs():
        if not cfg.get("automatico"):
            continue
        proxima = cfg.get("proxima_consulta_em")
        if proxima and proxima > agora():
            print(f"  {cfg['cnpj']}: trava até {proxima}")
            continue
        st, ativos = api("/rest/v1/xml_pedidos?status=in.(pendente,processando)"
                         f"&origem=eq.auto&cnpj=eq.{cfg['cnpj']}&limit=1")
        if st == 200 and ativos:
            continue
        corpo = [{
            "loja_id": cfg["loja_id"],
            "cnpj": cfg["cnpj"],
            "ult_nsu": cfg.get("ult_nsu") or "0",
            "tp_amb": cfg.get("tp_amb", "1"),
            "cuf": cfg.get("cuf", "23"),
            "origem": "auto",
            "acao": "baixar",
            "status": "pendente",
        }]
        st, _ = api("/rest/v1/xml_pedidos", "POST", corpo)
        if st < 300:
            criados += 1
            print(f"  pedido automático {cfg['cnpj']} (NSU {corpo[0]['ult_nsu']})")
    return criados


# ------------------------------------------------------------------- fila

def pegar_pendente(ja_processados):
    st, r = api("/rest/v1/xml_pedidos?status=eq.pendente&order=criado_em&limit=20")
    if st == 200 and r:
        r = [p for p in r if p["id"] not in ja_processados]
        if not r:
            return None
        pedido = r[0]
        st2, _ = api(f"/rest/v1/xml_pedidos?id=eq.{pedido['id']}",
                     "PATCH", {"status": "processando", "iniciado_em": agora()})
        if st2 < 300:
            return pedido
    return None


def atualizar_pedido(pedido_id, **campos):
    campos.setdefault("fim_em", agora())
    api(f"/rest/v1/xml_pedidos?id=eq.{pedido_id}", "PATCH", campos)


def usuario_para(pedido_id):
    st, r = api(f"/rest/v1/xml_pedidos?select=criado_por&id=eq.{pedido_id}")
    if st == 200 and r:
        return r[0].get("criado_por")
    return None


# ------------------------------------------------------------- certificado

def baixar_certificado(loja_id, cnpj_destino=None):
    st, loja = api("/rest/v1/arm_lojas?select=certificado_caminho,certificado_nome"
                   f"&id=eq.{loja_id}")
    if st != 200 or not loja:
        raise RuntimeError("estabelecimento do certificado não encontrado")
    caminho = loja[0].get("certificado_caminho")
    if not caminho:
        raise RuntimeError("estabelecimento sem certificado digital")
    if cnpj_destino:
        achados = re.findall(r"\d{14}", loja[0].get("certificado_nome") or "")
        destino = re.sub(r"\D", "", cnpj_destino)
        if achados and achados[-1][:8] != destino[:8]:
            raise RuntimeError(
                f"certificado cadastrado é do CNPJ {achados[-1]}, de outra raiz; "
                f"não baixa o CNPJ {destino}. Cadastre o A1 da raiz "
                f"{destino[:8]} na Loja 01.")

    st, conteudo = api(f"/storage/v1/object/certificados/{caminho}", bruto=True)
    if st != 200:
        raise RuntimeError(f"certificado indisponível ({st})")

    st, senha = api("/rest/v1/rpc/certificado_senha_ler", "POST", {"p_loja_id": loja_id})
    if st != 200 or not senha:
        raise RuntimeError("senha do certificado não está no cofre")
    return conteudo, senha


def contexto_tls(pfx: bytes, senha: str) -> ssl.SSLContext:
    chave, cert, extras = pkcs12.load_key_and_certificates(pfx, senha.encode())
    if chave is None or cert is None:
        raise RuntimeError("certificado inválido")

    cadeia = [cert] + list(extras or [])
    with tempfile.TemporaryDirectory() as tmp:
        cert_path = Path(tmp) / "cert.pem"
        key_path = Path(tmp) / "key.pem"
        cert_path.write_text(
            "".join(c.public_bytes(Encoding.PEM).decode() for c in cadeia),
            encoding="utf-8")
        key_path.write_text(
            chave.private_bytes(
                Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode(),
            encoding="utf-8")

        ctx = ssl.create_default_context()
        ctx.load_verify_locations(cadata=ICP_BRASIL_V10_PEM)
        ctx.verify_mode = ssl.CERT_REQUIRED
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    return ctx


# ------------------------------------------------------------------ SEFAZ

def consultar(ctx, cnpj, ult_nsu, tp_amb, cuf, chave=None):
    if chave:
        dados = MOLDE_CHAVE.format(tp_amb=tp_amb, cuf=cuf, cnpj=cnpj, chave=chave)
    else:
        dados = MOLDE_NSU.format(tp_amb=tp_amb, cuf=cuf, cnpj=cnpj,
                                 ult_nsu=str(ult_nsu).zfill(15))
    corpo = CABECALHO.format(dados=dados).encode()
    req = urllib.request.Request(
        ENDPOINT, data=corpo, method="POST",
        headers={"Content-Type": "application/soap+xml; charset=utf-8",
                 "SOAPAction":
                     "http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse"})
    with urllib.request.urlopen(req, context=ctx, timeout=90) as resp:
        return resp.read().decode("utf-8", "replace")


def extrair(resposta):
    docs = []
    for bloco in re.findall(r"<docZip[^>]*>[^<]+</docZip>", resposta):
        nsu = re.search(r'NSU="(\d+)"', bloco)
        schema = re.search(r'schema="([^"]+)"', bloco)
        conteudo = re.sub(r"<[^>]+>", "", bloco).strip()
        try:
            xml = gzip.decompress(base64.b64decode(conteudo)).decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            continue
        chave = (re.search(r'Id="NFe(\d{44})"', xml)
                 or re.search(r"<chNFe>(\d{44})</chNFe>", xml))
        emitida = re.search(r"<dhEmi>([^<]+)</dhEmi>", xml)
        emitente = (re.search(r"<emit>(?:.|\n)*?<CNPJ>(\d{14})</CNPJ>", xml)
                    or re.search(r"<CNPJ>(\d{14})</CNPJ>", xml))
        emitente_nome = (re.search(r"<emit>(?:.|\n)*?<xNome>([^<]+)</xNome>", xml)
                         or re.search(r"<xNome>([^<]+)</xNome>", xml))
        esquema = schema.group(1) if schema else None
        docs.append({
            "nsu": nsu.group(1) if nsu else None,
            "schema": esquema,
            "chave": chave.group(1) if chave else None,
            "emitida_em": emitida.group(1) if emitida else None,
            "emitente_cnpj": emitente.group(1) if emitente else None,
            "emitente_nome": emitente_nome.group(1) if emitente_nome else None,
            "tipo": "NF-e" if (esquema or "").startswith("procNFe")
                    else (esquema or "documento"),
            "xml": xml,
        })
    return docs


# --------------------------------------------------------------- gravação

def existentes(cnpj):
    """Índice do que já está no Radar para o CNPJ (paginado)."""
    linhas = api_tudo("/rest/v1/xml_baixados?select=id,chave,schema,nsu"
                      f"&cnpj=eq.{cnpj}&order=id")
    por_chave_schema, por_nsu, resumo_por_chave = {}, set(), {}
    for linha in linhas:
        if linha.get("nsu"):
            por_nsu.add(str(linha["nsu"]).zfill(15))
        if linha.get("chave"):
            por_chave_schema[(linha["chave"], linha.get("schema"))] = linha["id"]
            if (linha.get("schema") or "").startswith("resNFe"):
                resumo_por_chave[linha["chave"]] = linha["id"]
    return por_chave_schema, por_nsu, resumo_por_chave


def gravar(loja_id, cnpj, docs, indice, criado_por):
    """Insere novos, substitui resumo por completo, nunca duplica."""
    por_chave_schema, por_nsu, resumo_por_chave = indice
    gravados = 0
    for doc in docs:
        nsu = str(doc["nsu"]).zfill(15) if doc.get("nsu") else None
        chave, esquema = doc.get("chave"), doc.get("schema")
        if nsu and nsu in por_nsu:
            continue
        if chave and (chave, esquema) in por_chave_schema:
            continue
        corpo = {"loja_id": loja_id, "cnpj": cnpj, "criado_por": criado_por,
                 **doc, "nsu": nsu}
        # XML completo substitui o resumo da mesma chave, na mesma linha.
        if chave and (esquema or "").startswith("procNFe") \
                and chave in resumo_por_chave:
            st, _ = api(f"/rest/v1/xml_baixados?id=eq.{resumo_por_chave[chave]}",
                        "PATCH", corpo)
            if st < 300:
                gravados += 1
                por_chave_schema[(chave, esquema)] = resumo_por_chave.pop(chave)
                if nsu:
                    por_nsu.add(nsu)
            continue
        # Resumo de nota que já tem XML completo não entra.
        if chave and (esquema or "").startswith("resNFe") and any(
                k[0] == chave and (k[1] or "").startswith("procNFe")
                for k in por_chave_schema):
            continue
        st, r = api("/rest/v1/xml_baixados", "POST", [corpo])
        if st >= 300:
            print(f"    falha ao gravar NSU {nsu}: {st}")
            continue
        gravados += 1
        if nsu:
            por_nsu.add(nsu)
        if chave:
            novo_id = r[0]["id"] if isinstance(r, list) and r else None
            por_chave_schema[(chave, esquema)] = novo_id
            if (esquema or "").startswith("resNFe"):
                resumo_por_chave[chave] = novo_id
    return gravados


def registrar_consulta(cnpj, cstat, ult=None, maximo=None, travar=False):
    campos = {"ultimo_cstat": cstat, "ultima_consulta_em": agora()}
    if ult:
        campos["ult_nsu"] = str(ult).lstrip("0") or "0"
    if maximo:
        campos["max_nsu"] = str(maximo).lstrip("0") or "0"
    if travar:
        campos["proxima_consulta_em"] = daqui_a_1h()
    salvar_config_loja(cnpj, **campos)


# -------------------------------------------------------------- processar

def processar(pedido):
    cnpj = re.sub(r"\D", "", pedido.get("cnpj") or "")
    cfg = config_do_cnpj(cnpj)
    cert_loja_id = (cfg or {}).get("certificado_loja_id") or pedido["loja_id"]
    pfx, senha = baixar_certificado(cert_loja_id, cnpj_destino=cnpj)
    ctx = contexto_tls(pfx, senha)

    indice = existentes(cnpj)
    criado_por = usuario_para(pedido["id"])
    tp_amb, cuf = pedido.get("tp_amb", "1"), pedido.get("cuf", "23")

    chave_pedido = (pedido.get("chave") or "").strip() or None
    if chave_pedido:
        resposta = consultar(ctx, cnpj, "0", tp_amb, cuf, chave_pedido)
        cstat = (re.search(r"<cStat>(\d+)</cStat>", resposta) or [None, "?"])[1]
        motivo = re.search(r"<xMotivo>([^<]+)</xMotivo>", resposta)
        registrar_consulta(cnpj, cstat, travar=(cstat == "656"))
        if cstat == "656":
            atualizar_pedido(pedido["id"], status="pendente",
                             mensagem="Aguardando o limite da SEFAZ liberar (1h)")
            return 0, True
        docs = extrair(resposta)
        gravados = gravar(pedido["loja_id"], cnpj, docs, indice, criado_por)
        print(f"  chave: {len(docs)} documento(s), {gravados} novo(s) "
              f"(cStat {cstat}{' - ' + motivo.group(1) if motivo else ''})")
        return gravados, False

    ult = str(pedido.get("ult_nsu") or "0").zfill(15)
    if ult == "0" * 15 and cfg and str(cfg.get("ult_nsu") or "0") != "0":
        ult = str(cfg["ult_nsu"]).zfill(15)
        print(f"  retomando do NSU {ult} da configuração da loja")

    total = 0
    for lote in range(1, LOTES_POR_EXECUCAO + 1):
        resposta = consultar(ctx, cnpj, ult, tp_amb, cuf)
        cstat = (re.search(r"<cStat>(\d+)</cStat>", resposta) or [None, "?"])[1]
        motivo = re.search(r"<xMotivo>([^<]+)</xMotivo>", resposta)
        novo = re.search(r"<ultNSU>(\d+)</ultNSU>", resposta)
        maximo = re.search(r"<maxNSU>(\d+)</maxNSU>", resposta)
        ult_resposta = novo.group(1) if novo else ult
        max_resposta = maximo.group(1) if maximo else None

        if cstat == "656":
            registrar_consulta(cnpj, cstat, ult, max_resposta, travar=True)
            atualizar_pedido(pedido["id"], status="pendente", ult_nsu=ult,
                             mensagem="SEFAZ bloqueou (656); nova consulta em 1h")
            return total, True

        docs = extrair(resposta)
        if docs:
            gravados = gravar(pedido["loja_id"], cnpj, docs, indice, criado_por)
            total += gravados
            print(f"  lote {lote}: {len(docs)} recebidos, {gravados} novos "
                  f"(total {total})")

        esgotou = (cstat == "137" or not docs
                   or (max_resposta and ult_resposta == max_resposta))
        registrar_consulta(cnpj, cstat, ult_resposta, max_resposta,
                           travar=bool(esgotou))
        ult = ult_resposta
        atualizar_pedido(pedido["id"], ult_nsu=ult, status="processando",
                         documentos=total,
                         mensagem=f"em andamento ({total} documentos)")

        if esgotou:
            print(f"  fim da fila (cStat {cstat}"
                  f"{' - ' + motivo.group(1) if motivo else ''}); "
                  "próxima consulta em 1h")
            return total, False
        if lote < LOTES_POR_EXECUCAO:
            print(f"  aguardando {ESPERA_ENTRE_LOTES}s…")
            time.sleep(ESPERA_ENTRE_LOTES)

    atualizar_pedido(pedido["id"], status="pendente", ult_nsu=ult,
                     documentos=total,
                     mensagem=f"continua na próxima execução ({total} até agora)")
    return total, True


def main():
    agendar_automaticos()
    processados, vistos = 0, set()
    for _ in range(8):  # até 2 pedidos por loja na mesma rodada
        pedido = pegar_pendente(vistos)
        if not pedido:
            break
        vistos.add(pedido["id"])
        acao = pedido.get("acao") or "baixar"
        print(f"pedido {pedido['id']} | CNPJ {pedido.get('cnpj')} | ação {acao}")
        if acao != "baixar":
            atualizar_pedido(
                pedido["id"], status="erro",
                mensagem="Manifestação desativada: o Radar só baixa XML, "
                         "sem ciência/confirmação.")
            print("  recusado: manifestação desativada, SEFAZ não chamada")
            processados += 1
            continue
        try:
            total, continua = processar(pedido)
            if not continua:
                atualizar_pedido(pedido["id"], status="concluido",
                                 documentos=total,
                                 mensagem=f"{total} documento(s) baixado(s) "
                                          "sem manifestação")
            print(f"  fim: {total} documentos | continua={continua}")
        except Exception as exc:  # noqa: BLE001
            atualizar_pedido(pedido["id"], status="erro", mensagem=str(exc))
            print(f"  erro: {exc}")
        processados += 1
    print(f"pedidos processados: {processados}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
