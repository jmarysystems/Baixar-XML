"""Consulta CCG (ccgConsGTIN/SVRS) reutilizando o certificado do Baixar XML.

Mesma comunicação já existente: o workflow usa o secret já cadastrado
SUPABASE_SERVICE_ROLE_KEY; o .pfx vem do bucket privado `certificados`
(arm_lojas.certificado_caminho) e a senha do Vault via RPC
certificado_senha_ler. Nenhum valor de certificado/senha é impresso.
"""
import json, os, re, ssl, sys, tempfile, urllib.error, urllib.request
from datetime import datetime, timezone
from pathlib import Path
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs12

SUPA = os.environ.get("SUPABASE_URL", "https://cowbpaaaguylhlvnlaac.supabase.co")
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
GTIN = re.sub(r"\D", "", os.environ.get("GTIN", "")).zfill(14)
CNPJ = re.sub(r"\D", "", os.environ.get("CNPJ", ""))
LOJA_ID = os.environ.get("LOJA_ID", "").strip()
REQUEST_ID = os.environ.get("REQUEST_ID", "")
ENDPOINT = "https://dfe-servico.svrs.rs.gov.br/ws/ccgConsGTIN/ccgConsGTIN.asmx"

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
    ctx = ssl.create_default_context(); ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    with tempfile.TemporaryDirectory() as tmp:
        cp, kp = Path(tmp)/"cert.pem", Path(tmp)/"key.pem"
        cp.write_text(cert_pem); kp.write_text(chave_pem)
        ctx.load_cert_chain(certfile=str(cp), keyfile=str(kp))
    return ctx

def main():
    if not re.fullmatch(r"\d{14}", GTIN): raise RuntimeError("GTIN inválido")
    pfx, senha = baixar_certificado(LOJA_ID)
    cons = ('<consGTIN xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">'
            f"<tpAmb>1</tpAmb><verAplic>JMarySystems</verAplic>"
            + (f"<CNPJ>{CNPJ}</CNPJ>" if CNPJ else "")
            + f"<GTIN>{GTIN}</GTIN></consGTIN>")
    envelope = ('<?xml version="1.0" encoding="utf-8"?>'
        '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xmlns:xsd="http://www.w3.org/2001/XMLSchema" '
        'xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>'
        '<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/CCGConsGTIN">'
        f"{cons}</nfeDadosMsg></soap12:Body></soap12:Envelope>").encode()
    req = urllib.request.Request(ENDPOINT, data=envelope, method="POST",
        headers={"Content-Type": "application/soap+xml; charset=utf-8"})
    with urllib.request.urlopen(req, timeout=120, context=contexto_tls(pfx, senha)) as resp:
        xml = resp.read().decode("utf-8", "replace")
    def tag(n):
        m = re.search(rf"<(?:\w+:)?{n}>([\s\S]*?)</(?:\w+:)?{n}>", xml)
        return (m.group(1).replace("&lt;", "<").replace("&gt;", ">")
                .replace("&amp;", "&").strip() if m else None)
    def tags(n):
        return [m.strip() for m in re.findall(rf"<(?:\w+:)?{n}>([\s\S]*?)</(?:\w+:)?{n}>", xml)]
    retorno = {"request_id": REQUEST_ID, "gtin": GTIN, "cnpj": CNPJ,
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
