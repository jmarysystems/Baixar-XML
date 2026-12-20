"""Consulta CCG (ccgConsGTIN/SVRS) reutilizando o certificado do Baixar XML.

Mesma comunicação já existente: o workflow usa o secret já cadastrado
SUPABASE_SERVICE_ROLE_KEY; o .pfx vem do bucket privado `certificados`
(arm_lojas.certificado_caminho) e a senha do Vault via RPC
certificado_senha_ler. Nenhum valor de certificado/senha é impresso.
"""
import json, os, re, ssl, sys, tempfile, urllib.error, urllib.request
from datetime import datetime, timezone
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.serialization import pkcs12

SUPA = os.environ.get("SUPABASE_URL", "https://cowbpaaaguylhlvnlaac.supabase.co")
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
GTIN = re.sub(r"\D", "", os.environ.get("GTIN", "")).zfill(14)
CNPJ = re.sub(r"\D", "", os.environ.get("CNPJ", ""))
LOJA_ID = os.environ.get("LOJA_ID", "").strip()
REQUEST_ID = os.environ.get("REQUEST_ID", "")
ENDPOINT = "https://dfe-servico.svrs.rs.gov.br/ws/ccgConsGTIN/ccgConsGTIN.asmx"
# Raiz ICP-Brasil v10 (ITI), obtida da AC Raiz oficial. O bundle padrao do
# Ubuntu/GitHub Actions nao a inclui, embora os webservices SEFAZ/SVRS usem
# certificados dessa cadeia. Fingerprint conferido antes de confiar nela;
# hostname e cadeia continuam verificados.
ICP_BRASIL_V10_SHA256 = "6e0bff069a26994c15de2c4888cc54af84882e5495b7fbf66be9ccffec7489f6"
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

def api(caminho, metodo="GET", corpo=None, bruto=False):
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(SUPA + caminho, data=dados, method=metodo,
        headers={"apikey": SERVICE, "Authorization": f"Bearer {SERVICE}",
                 "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            conteudo = resp.read()
            if bruto: return resp.status, conteudo
            texto = conteudo.decode()
            return resp.status, (json.loads(texto) if texto else None)
    except urllib.error.HTTPError as exc:
        texto = exc.read().decode()
        try: return exc.code, json.loads(texto)
        except json.JSONDecodeError: return exc.code, texto

def baixar_certificado(loja_id):
    if loja_id:
        st, loja = api(f"/rest/v1/arm_lojas?select=id,certificado_caminho&id=eq.{loja_id}")
    else:
        st, loja = api("/rest/v1/arm_lojas?select=id,certificado_caminho"
                       "&certificado_caminho=not.is.null&limit=1")
    if st != 200 or not loja: raise RuntimeError("estabelecimento com certificado não encontrado")
    loja_id = loja[0]["id"]; caminho = loja[0].get("certificado_caminho")
    if not caminho: raise RuntimeError("estabelecimento sem certificado digital")
    st, conteudo = api(f"/storage/v1/object/certificados/{caminho}", bruto=True)
    if st != 200: raise RuntimeError(f"certificado indisponível ({st})")
    st, senha = api("/rest/v1/rpc/certificado_senha_ler", "POST", {"p_loja_id": loja_id})
    if st != 200 or not senha: raise RuntimeError("senha do certificado não está no cofre")
    return conteudo, senha

def contexto_tls(pfx, senha):
    chave, cert, extras = pkcs12.load_key_and_certificates(pfx, senha.encode())
    if chave is None or cert is None: raise RuntimeError("certificado inválido")
    cert_pem = "".join(c.public_bytes(serialization.Encoding.PEM).decode()
                       for c in [cert] + list(extras or []))
    chave_pem = chave.private_bytes(serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    raiz = x509.load_pem_x509_certificate(ICP_BRASIL_V10_PEM.encode())
    if raiz.fingerprint(hashes.SHA256()).hex() != ICP_BRASIL_V10_SHA256:
        raise RuntimeError("raiz ICP-Brasil v10 divergente")
    ctx = ssl.create_default_context()
    ctx.load_verify_locations(cadata=ICP_BRASIL_V10_PEM)
    ctx.check_hostname = True
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    with tempfile.TemporaryDirectory() as tmp:
        cp, kp = Path(tmp)/"cert.pem", Path(tmp)/"key.pem"
        cp.write_text(cert_pem); kp.write_text(chave_pem)
        ctx.load_cert_chain(certfile=str(cp), keyfile=str(kp))
    return ctx

def main():
    if not re.fullmatch(r"\d{14}", GTIN): raise RuntimeError("GTIN inválido")
    pfx, senha = baixar_certificado(LOJA_ID)
    # Leiaute consGTIN_v1.00 (NT 2022.001): raiz versao="1.00" e SOMENTE
    # <GTIN> — tpAmb/verAplic/CNPJ não existem neste serviço (o CNPJ vai
    # no certificado). Envelope: Body > ccgConsGTIN (namespace
    # .../wsdl/ccgConsGtin) > nfeDadosMsg > consGTIN, com SOAPAction.
    cons = ('<consGTIN xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">'
            f"<GTIN>{GTIN}</GTIN></consGTIN>")
    envelope = ('<?xml version="1.0" encoding="utf-8"?>'
        '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xmlns:xsd="http://www.w3.org/2001/XMLSchema" '
        'xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>'
        '<ccgConsGTIN xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/ccgConsGtin">'
        f"<nfeDadosMsg>{cons}</nfeDadosMsg></ccgConsGTIN>"
        "</soap12:Body></soap12:Envelope>").encode()
    req = urllib.request.Request(ENDPOINT, data=envelope, method="POST",
        headers={"Content-Type": 'application/soap+xml; charset=utf-8; '
                 'action="http://www.portalfiscal.inf.br/nfe/wsdl/ccgConsGtin/ccgConsGTIN"'})
    http_status, xml = 200, ""
    try:
        with urllib.request.urlopen(req, timeout=120, context=contexto_tls(pfx, senha)) as resp:
            http_status = resp.status
            xml = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        # SOAP Fault vem com HTTP 500: capturar o corpo (não perder o erro).
        http_status = exc.code
        xml = exc.read().decode("utf-8", "replace")
        print(f"::error::SVRS HTTP {http_status}: {xml[:2000]}")
    def tag(n):
        m = re.search(rf"<(?:\w+:)?{n}>([\s\S]*?)</(?:\w+:)?{n}>", xml)
        return (m.group(1).replace("&lt;", "<").replace("&gt;", ">")
                .replace("&amp;", "&").strip() if m else None)
    def tags(n):
        return [m.strip() for m in re.findall(rf"<(?:\w+:)?{n}>([\s\S]*?)</(?:\w+:)?{n}>", xml)]
    retorno = {"request_id": REQUEST_ID, "gtin": GTIN, "cnpj": CNPJ,
        "http_status": http_status,
        "erro": (None if http_status == 200 else
                 tag("Text") or tag("faultstring") or xml[:2000]),
        "consultado_em": datetime.now(timezone.utc).isoformat(),
        "cStat": tag("cStat"), "xMotivo": tag("xMotivo"), "GTIN": tag("GTIN"),
        "tpGTIN": tag("tpGTIN"), "marca": tag("marca"), "xProd": tag("xProd"),
        "tpProd": tag("tpProd"), "prefixGS1": tag("prefixGS1"),
        "prefixEmp": tag("prefixEmp"), "CNPJ": tag("CNPJ"), "CPF": tag("CPF"),
        "imgURL": tag("imgURL"), "xOrigem": tag("xOrigem"),
        "xDestino": tag("xDestino"), "NCM": tag("NCM"), "CEST": tags("CEST"),
        "sitGTIN": tag("sitGTIN"), "dSit": tag("dSit"), "pesoB": tag("pesoB"),
        "unidPesoB": tag("unidPesoB"), "pesoL": tag("pesoL"),
        "unidPesoL": tag("unidPesoL"), "indNaoAutoriza": tag("indNaoAutoriza"),
        "xml": xml}
    Path("ccg-resultados").mkdir(exist_ok=True)
    Path(f"ccg-resultados/{GTIN.lstrip('0') or '0'}.json").write_text(
        json.dumps(retorno, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"cStat={retorno['cStat']} xMotivo={retorno['xMotivo']}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
