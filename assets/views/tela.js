import { listar, criar } from '../api.js?v=20261221a';
import { sb } from '../api.js?v=20261221a';
import * as ui from '../ui.js?v=20261221a';

export async function render(raiz, ctx) {
  ctx.setTitulo('Radar XML');

  const podeBaixar = ctx.pode('xml', 'cadastrar');
  const podeExcluir = ctx.pode('xml', 'excluir');

  const lojas = await listar('arm_lojas', { ordem: 'nome' });
  const lojasClaeck = lojas.filter((l) =>
    (l.cnpj_cpf || '').replace(/\D/g, '').startsWith('08207869'));
  const comCertificado = lojas.filter((l) => l.certificado_caminho);
  const certNome = comCertificado[0]?.certificado_nome || '';
  const certCnpj = (certNome.match(/\d{14}/g) || []).pop() || '';
  const certRaizOk = certCnpj.startsWith('08207869');

  // Sem a coluna xml na lista: são 200 documentos e o XML inteiro de cada
  // um pesava a abertura; o conteúdo é buscado só ao clicar em Ver XML.
  const baixados = await listar('xml_baixados', {
    select: 'id, loja_id, cnpj, emitente_cnpj, emitente_nome, chave, tipo, '
      + 'schema, emitida_em, manifestacao, nsu, baixado_em, arm_lojas(nome)',
    ordem: 'baixado_em',
    asc: false,
    limite: 200,
  });

  const pedidos = await listar('xml_pedidos', { ordem: 'criado_em', asc: false, limite: 10 });

  let configs = [];
  let configErro = '';
  try {
    const { data, error } = await sb.from('xml_config_lojas')
      .select('*').order('cnpj');
    if (error) throw error;
    configs = data || [];
  } catch (erro) {
    configErro = 'Configuração por loja ainda não criada no banco '
      + '(rode o SQL sefaz-xml-4-lojas-sem-manifestar.sql).';
  }
  const configDaLoja = (lojaId) => configs.find((c) => c.loja_id === lojaId) || {};

  const opcoesLoja = lojasClaeck.map((l) => `<option value="${ui.esc(l.id)}"
      data-cnpj="${ui.esc(l.cnpj_cpf || '')}"
      data-cuf="${ui.esc((l.codigo_ibge_estado || '').padStart(2, '0'))}">
      ${ui.esc(l.nome)}</option>`).join('');

  raiz.innerHTML = `
    <div class="cartao">
      <div class="cartao-topo"><h2>Radar XML da SEFAZ</h2></div>
      <p class="sub">Baixa resumos e XML completos já disponíveis na SEFAZ,
        <strong>sem manifestar</strong> (sem ciência/confirmação).
        O certificado da Loja 01 serve às 4 lojas da mesma raiz de CNPJ.</p>
      ${certCnpj && !certRaizOk ? `<p class="sub" style="color:#8c1d18">
        ⚠️ O certificado cadastrado é do CNPJ ${ui.esc(certCnpj)}, de outra raiz,
        e não baixa as lojas 08207869. Cadastre o A1 da raiz 08207869 na Loja 01.</p>` : ''}

      <div class="abas" id="abas">
        <button type="button" class="aba ativa" data-aba="nsu">Por NSU</button>
        <button type="button" class="aba" data-aba="chave">Por Chave da NF-e</button>
      </div>

      <form id="form-nsu" data-painel="nsu" class="grade grade-2">
        <label class="campo"><span>Estabelecimento</span>
          <select name="loja_id" class="loja" required>
            <option value="">—</option>${opcoesLoja}
          </select></label>
        <label class="campo"><span>CNPJ</span>
          <input name="cnpj" class="cnpj" placeholder="somente números" required></label>
        <label class="campo"><span>Último NSU</span>
          <input name="ult_nsu" value="0"></label>
        <label class="campo"><span>Ambiente</span>
          <select name="tp_amb">
            <option value="1">1 - Produção</option>
            <option value="2">2 - Homologação</option>
          </select></label>
        ${podeBaixar ? `<div class="linha-acoes campo-largo">
          <button type="submit" class="botao-primario">Baixar por NSU</button>
        </div>` : ''}
      </form>

      <form id="form-chave" data-painel="chave" class="grade grade-2" hidden>
        <label class="campo"><span>Estabelecimento</span>
          <select name="loja_id" class="loja" required>
            <option value="">—</option>${opcoesLoja}
          </select></label>
        <label class="campo"><span>CNPJ</span>
          <input name="cnpj" class="cnpj" placeholder="somente números" required></label>
        <label class="campo campo-largo"><span>Chave da NF-e (44 dígitos)</span>
          <input name="chave" maxlength="44" placeholder="ex.: 23260853622664000159550010000002171300002300" required></label>
        <label class="campo"><span>Ambiente</span>
          <select name="tp_amb">
            <option value="1">1 - Produção</option>
            <option value="2">2 - Homologação</option>
          </select></label>
        ${podeBaixar ? `<div class="linha-acoes campo-largo">
          <button type="submit" class="botao-primario">Baixar pela chave</button>
        </div>` : ''}
      </form>

      <div id="status-linha" class="sub" style="margin-top:8px"></div>
    </div>

    <div class="cartao">
      <div class="cartao-topo"><h2>Download automático por loja (sem manifestar)</h2></div>
      <p class="sub">Cada loja tem seu NSU. Ao esgotar a fila (ou cStat 137/656),
        a próxima consulta só acontece 1 hora depois, como a SEFAZ exige.</p>
      ${configErro ? `<p class="sub" style="color:#8c1d18">⚠️ ${ui.esc(configErro)}</p>` : ''}
      <div class="tabela-rolagem"><table>
        <thead><tr><th>Loja</th><th>CNPJ</th><th>Automático</th><th>Último NSU</th>
          <th>cStat</th><th>Próxima consulta</th></tr></thead>
        <tbody>
          ${lojasClaeck.map((l) => {
            const c = configDaLoja(l.id);
            return `<tr>
              <td>${ui.esc(l.nome)}</td>
              <td class="mono">${ui.esc((l.cnpj_cpf || '').replace(/\D/g, ''))}</td>
              <td><input type="checkbox" class="auto-loja" data-loja="${ui.esc(l.id)}"
                    data-cnpj="${ui.esc((l.cnpj_cpf || '').replace(/\D/g, ''))}"
                    ${c.automatico ? 'checked' : ''} style="width:18px;height:18px"></td>
              <td class="mono">${ui.esc(c.ult_nsu || '0')}</td>
              <td>${ui.esc(c.ultimo_cstat || '—')}</td>
              <td>${c.proxima_consulta_em ? ui.dataHoraBR(c.proxima_consulta_em) : '—'}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
      <div class="linha-acoes" style="margin-top:12px">
        <button type="button" class="botao-pequeno" id="salvar-auto">Salvar configuração</button>
        <span class="sub" id="auto-status"></span>
      </div>
    </div>

    <div id="andamento"></div>

    <div class="cartao">
      <div class="cartao-topo"><h2><span id="contador">${baixados.length}</span> documento(s) baixado(s)</h2></div>
      <div class="grade grade-2" style="max-width:720px">
        <label class="campo"><span>Pesquisar</span>
          <input type="search" id="busca-docs"
                 placeholder="NSU, chave, CNPJ do emitente ou destinatário, nome ou tipo"></label>
      </div>

      ${baixados.length ? `<div class="tabela-rolagem"><table>
        <thead><tr><th>CNPJ</th><th>Emitente</th><th>Chave</th><th>Tipo</th><th>Emissão</th>
          <th>Documento</th><th>NSU</th>
          <th>Estabelecimento</th><th>Baixado em</th><th></th></tr></thead>
        <tbody>
          ${baixados.map((d) => `<tr data-id="${ui.esc(d.id)}" data-busca="${ui.esc(
            `${d.nsu || ''} ${d.chave || ''} ${d.cnpj || ''} ${d.tipo || ''} ` +
            `${d.emitente_cnpj || ''} ${d.emitente_nome || ''} ${d.schema || ''}`
              .toLowerCase())}">
            <td class="mono">${ui.esc(d.cnpj)}</td>
            <td class="mono">${ui.esc(d.emitente_cnpj || '—')}${
              d.emitente_nome
                ? `<br><small class="sub" style="font-size:11px">${ui.esc(d.emitente_nome)}</small>`
                : ''}</td>
            <td class="mono">${ui.esc(d.chave || '—')}</td>
            <td>${ui.esc(d.tipo || d.schema || '—')}</td>
            <td>${d.emitida_em ? ui.dataBR(d.emitida_em) : '—'}</td>
            <td>${(d.tipo || '').startsWith('resNFe')
              ? '<span class="badge badge-amarelo">resumo</span>'
              : '<span class="badge badge-ok">completa</span>'}</td>
            <td class="mono">${ui.esc(d.nsu || '—')}</td>
            <td>${ui.esc(d.arm_lojas?.nome || '—')}</td>
            <td>${ui.dataHoraBR(d.baixado_em)}</td>
            <td class="acoes">
              <button type="button" class="botao-pequeno" data-ver="${ui.esc(d.id)}">Ver XML</button>
              ${podeExcluir ? `<button type="button" class="botao-pequeno botao-perigo"
                data-excluir="${ui.esc(d.id)}">Excluir</button>` : ''}
            </td>
          </tr>`).join('')}
        </tbody>
      </table></div>` : ui.vazio('Nenhum XML baixado ainda.')}
    </div>`;

  // ---------------------------------------------------------------- abas
  const abas = raiz.querySelectorAll('#abas .aba');
  for (const aba of abas) {
    aba.addEventListener('click', () => {
      for (const a of abas) a.classList.toggle('ativa', a === aba);
      for (const painel of raiz.querySelectorAll('[data-painel]')) {
        painel.hidden = painel.dataset.painel !== aba.dataset.aba;
      }
    });
  }

  // ------------------------------------------------- CNPJ automático
  for (const form of raiz.querySelectorAll('form[data-painel]')) {
    const selLoja = form.querySelector('.loja');
    const campoCnpj = form.querySelector('.cnpj');
    selLoja.addEventListener('change', () => {
      const cnpj = (selLoja.selectedOptions[0]?.dataset.cnpj || '').replace(/\D/g, '');
      if (cnpj) campoCnpj.value = cnpj;
    });
  }

  const andamento = raiz.querySelector('#andamento');
  const statusLinha = raiz.querySelector('#status-linha');
  let intervalo = null;

  function acompanhar(pedidoId) {
    if (intervalo) clearInterval(intervalo);
    intervalo = setInterval(async () => {
      const { data } = await sb.from('xml_pedidos').select('*').eq('id', pedidoId).maybeSingle();
      if (!data) return;

      if (data.status === 'concluido') {
        clearInterval(intervalo);
        andamento.innerHTML = `<div class="cartao" style="border-color:#bfe3cd">
          <strong>✅ Concluído</strong> — ${ui.esc(data.mensagem || '')}</div>`;
        statusLinha.textContent = '';
        setTimeout(() => ctx.recarregar(), 1200);
      } else if (data.status === 'erro') {
        clearInterval(intervalo);
        andamento.innerHTML = `<div class="cartao" style="border-color:#f3c6c2">
          <strong>⚠️ Não foi possível baixar</strong> — ${ui.esc(data.mensagem || 'erro')}</div>`;
        statusLinha.textContent = '';
        liberarBotoes();
      } else if (data.status === 'pendente' && data.mensagem) {
        andamento.innerHTML = `<div class="cartao">
          <strong>⏳ Na fila</strong> — ${ui.esc(data.mensagem)}.
          O sistema tenta de novo automaticamente.</div>`;
      } else {
        andamento.innerHTML = `<div class="cartao">
          <strong>⏳ Processando…</strong> — buscando os documentos na SEFAZ.</div>`;
      }
    }, 5000);
  }

  function liberarBotoes() {
    for (const b of raiz.querySelectorAll('button[type="submit"]')) {
      b.disabled = false;
      b.textContent = b.dataset.rotulo;
    }
  }

  for (const b of raiz.querySelectorAll('button[type="submit"]')) {
    b.dataset.rotulo = b.textContent;
  }

  // ------------------------------------------------------------ envio
  async function enviar(ev, porChave) {
    ev.preventDefault();
    const form = ev.target;
    const dados = new FormData(form);
    const lojaId = dados.get('loja_id');
    const cnpj = String(dados.get('cnpj') || '').replace(/\D/g, '');
    const tpAmb = String(dados.get('tp_amb') || '1');
    const cuf = (form.querySelector('.loja').selectedOptions[0]?.dataset.cuf || '23').slice(0, 2);
    const chave = porChave ? String(dados.get('chave') || '').replace(/\D/g, '') : null;

    if (!lojaId) { ui.toast('Escolha o estabelecimento.', 'erro'); return; }
    if (cnpj.length !== 14) { ui.toast('Informe um CNPJ com 14 dígitos.', 'erro'); return; }
    if (porChave && chave.length !== 44) {
      ui.toast('A chave da NF-e tem 44 dígitos.', 'erro');
      return;
    }

    const botao = form.querySelector('button[type="submit"]');
    botao.disabled = true;
    botao.textContent = 'Enviando…';

    try {
      const pedido = await criar('xml_pedidos', {
        loja_id: lojaId,
        cnpj,
        chave,
        ult_nsu: porChave ? '0' : (String(dados.get('ult_nsu') || '0').replace(/\D/g, '') || '0'),
        tp_amb: tpAmb,
        cuf,
        origem: 'manual',
        acao: 'baixar',
        criado_por: ctx.perfil?.id || null,
      });

      andamento.innerHTML = `<div class="cartao">
        <strong>⏳ Processando…</strong> — buscando na SEFAZ sem manifestar. Pode levar alguns minutos.</div>`;
      statusLinha.textContent = porChave ? 'pedido pela chave enviado' : 'pedido por NSU enviado';
      botao.textContent = 'Aguarde…';
      acompanhar(pedido.id);
    } catch (erro) {
      ui.toast(erro.message, 'erro');
      botao.disabled = false;
      botao.textContent = botao.dataset.rotulo;
    }
  }

  raiz.querySelector('#form-nsu').addEventListener('submit', (ev) => enviar(ev, false));
  raiz.querySelector('#form-chave').addEventListener('submit', (ev) => enviar(ev, true));

  // ------------------------------------------------------- visualizar
  for (const b of raiz.querySelectorAll('[data-ver]')) {
    b.addEventListener('click', async () => {
      const doc = baixados.find((d) => d.id === b.dataset.ver);
      if (!doc) return;
      if (doc.xml == null) {
        b.disabled = true;
        const { data, error } = await sb.from('xml_baixados')
          .select('xml').eq('id', doc.id).maybeSingle();
        b.disabled = false;
        if (error || !data) {
          ui.toast('Não foi possível carregar o XML deste documento.', 'erro');
          return;
        }
        doc.xml = data.xml || '';
      }
      const { corpo } = ui.modal({
        titulo: `XML — ${doc.chave || doc.nsu || ''}`,
        largura: '900px',
        corpo: `<pre style="max-height:60vh;overflow:auto;font-size:12px;white-space:pre-wrap">${
          ui.esc(doc.xml.slice(0, 20000))}</pre>
          <div class="linha-acoes"><button type="button" class="botao-pequeno" id="baixar-arquivo">
            Baixar arquivo</button></div>`,
      });
      corpo.querySelector('#baixar-arquivo').addEventListener('click', () => {
        const blob = new Blob([doc.xml], { type: 'application/xml' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${doc.chave || doc.nsu || 'documento'}.xml`;
        a.click();
        URL.revokeObjectURL(a.href);
      });
    });
  }

  for (const b of raiz.querySelectorAll('[data-excluir]')) {
    b.addEventListener('click', async () => {
      if (!window.confirm('Excluir este XML?')) return;
      try {
        await sb.from('xml_baixados').delete().eq('id', b.dataset.excluir);
        ui.toast('XML excluído.');
        ctx.recarregar();
      } catch (erro) { ui.toast(erro.message, 'erro'); }
    });
  }

  // --------------------------------------------- pesquisa nos baixados
  const buscaDocs = raiz.querySelector('#busca-docs');
  const contador = raiz.querySelector('#contador');

  function aplicarFiltros() {
    const termo = (buscaDocs?.value || '').trim().toLowerCase();
    let visiveis = 0;

    for (const tr of raiz.querySelectorAll('tr[data-busca]')) {
      const mostra = !termo || tr.dataset.busca.includes(termo);

      tr.hidden = !mostra;
      if (mostra) visiveis += 1;
    }

    if (contador) {
      const filtrando = !!termo;
      contador.textContent = filtrando ? `${visiveis} de ${baixados.length}` : baixados.length;
    }
  }

  buscaDocs?.addEventListener('input', aplicarFiltros);

  // ------------------------------------------------- download automático
  raiz.querySelector('#salvar-auto')?.addEventListener('click', async () => {
    const botao = raiz.querySelector('#salvar-auto');
    const status = raiz.querySelector('#auto-status');
    botao.disabled = true;
    try {
      const certLojaId = lojasClaeck.find((l) =>
        (l.cnpj_cpf || '').replace(/\D/g, '') === '08207869000113')?.id || null;
      for (const caixa of raiz.querySelectorAll('.auto-loja')) {
        const { error } = await sb.from('xml_config_lojas').upsert({
          loja_id: caixa.dataset.loja,
          cnpj: caixa.dataset.cnpj,
          certificado_loja_id: certLojaId,
          automatico: caixa.checked,
          tp_amb: '1',
          cuf: '23',
          atualizado_em: new Date().toISOString(),
          atualizado_por: ctx.perfil?.id || null,
        }, { onConflict: 'loja_id' });
        if (error) throw error;
      }
      if (status) status.textContent = 'configuração salva';
      ui.toast('Download automático por loja salvo (sem manifestação).');
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    } finally {
      botao.disabled = false;
    }
  });

  const ativo = pedidos.find((p) => p.status === 'pendente' || p.status === 'processando');
  if (ativo) {
    andamento.innerHTML = `<div class="cartao"><strong>⏳ Em andamento</strong>
      — pedido de ${ui.dataHoraBR(ativo.criado_em)}${ativo.chave ? ' (por chave)' : ' (por NSU)'}.</div>`;
    acompanhar(ativo.id);
  }
}
