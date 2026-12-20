// Análise de Alteração de Preço de Venda.
import { sb, listar, criar, atualizar, excluir } from '../api.js?v=20261213c';
import * as ui from '../ui.js?v=20261205i';

const moeda = (v) => (Number(v) || 0).toLocaleString('pt-BR', {
  style: 'currency', currency: 'BRL',
});

const numero = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

const pct = (v) => (v === null || v === undefined || v === ''
  ? '—'
  : `${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);

/** Sigla da loja: "LOJA 04 - ARACAPÉ" -> "L4" (L1..L4). */
const siglaLoja = (loja) => {
  const n = String(loja || '').match(/LOJA\s*(\d+)/i)?.[1];
  return n ? `L${Number(n)}` : (loja || '—');
};

/** P. ON-LINE - CUST. ANT: preço on-line menos custo anterior, só quando
 * ambos são > 0; caso contrário null (a célula mostra "—"). */
const difOnAnt = (linha) => {
  const on = Number(linha.preco_online) || 0;
  const ant = Number(linha.custo_anterior) || 0;
  return on > 0 && ant > 0 ? on - ant : null;
};

/** Arredonda ao valor terminado em ,49/,59/,99 (regra 16/12/2026).
 * ,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99.
 * Exceção (16/12/2026): produto que NÃO é Curva A com centavos
 * ,55 a ,98 → ,99 (ou seja, ,55–,59 vira ,99 em vez de ,59).
 * Curva A: 80% do valor de venda de cada categoria no último mês
 * completo com valor (novembro/2026) — ver carregarReferencias(). */
function arredondar99(valor, curvaA = false) {
  const v = Number(valor) || 0;
  if (v <= 0) return 0;
  const base = Math.floor(v);
  const centavos = Math.round((v - base) * 100);
  if (!curvaA && centavos >= 55 && centavos <= 98) return base + 0.99;
  if (centavos <= 49) return base + 0.49;
  if (centavos <= 59) return base + 0.59;
  return base + 0.99;
}

/** Arredonda para cima: menor valor terminado em ,99 que seja >= valor. */
function arredondar99Cima(valor) {
  const v = Number(valor) || 0;
  if (v <= 0) return 0;

  const base = Math.floor(v);
  return base + 0.99 >= v - 1e-9 ? base + 0.99 : base + 1.99;
}

/** NOVO PREÇO + SUGESTÃO DIFERENÇA — regras 10/12/2026 (substituem as antigas).
 * Margens no sistema estão em percentual (ex.: 10,92 = 10,92%), por isso
 * as fórmulas dividem a margem por 100. Regras avaliadas na ordem 01→09;
 * vale a primeira que se aplicar. `anterior` não é mais usado no cálculo
 * (mantido na assinatura por compatibilidade com as chamadas existentes).
 * Retorna:
 *   sugestao: SUGESTÃO DIFERENÇA (valor bruto, sem arredondar)
 *   novo: NOVO PREÇO (arredondado ,99 normal; 0 quando igual ao on-line)
 *   cor/texto: cores das duas colunas (verde quando novo é 0, bege no resto)
 *   diagnostico: 'CUSTO > TABELADO' quando a regra 01 detecta custo atual
 *     acima do custo tabelado (ou null, e vale o diagnóstico normal).
 *   regra: número da regra aplicada (1–9; null sem custo atual). A tabela
 *     mostra esse número no botão da primeira coluna (no lugar do "+").
 * ctx: { categoria, familia, tabelado, curvaA } — ver contextoRegra().
 * Sem custo atual não há como calcular: sugestao e novo voltam null ("—"). */
function calcularNovoPreco(linha, anterior, atual, ctx = {}) {
  const online = Number(linha.preco_online) || 0;
  const praticada = Number(linha.margem_praticada) || 0; // em %
  const alvo = Number(linha.margem_lucro) || 0; // em %
  const codigo = String(linha.cod_fornecedor || '').trim();

  if (!atual || atual <= 0) {
    return { sugestao: null, novo: null, cor: null, texto: null, diagnostico: null, regra: null };
  }

  const precoPorMargem = (m) => ((m / 100) * atual) + atual;

  const categoria = String(ctx.categoria || '').trim().toUpperCase();
  const familia = String(ctx.familia || '').trim().toUpperCase();

  let sugestao = null;
  let temporario = null;
  let diagnostico = null;
  let regra = null;

  // Regra 01 — NORSA (14) com preço tabelado: preço de venda da tabela.
  // Sem preço tabelado, cai para a próxima regra.
  if (temporario === null && codigo === '14' && ctx.tabelado) {
    const vendaTabela = Number(ctx.tabelado.valor_venda) || 0;
    const custoTabela = Number(ctx.tabelado.valor_custo) || 0;
    if (vendaTabela > 0) {
      sugestao = vendaTabela;
      temporario = vendaTabela; // preço tabelado usado como está, sem arredondar
      regra = 1;
      if (custoTabela > 0 && atual > custoTabela) diagnostico = 'CUSTO > TABELADO';
    }
  }

  // Regra 02 — PERFUMARIA Curva A da categoria: custo + 40%.
  if (temporario === null && categoria === 'PERFUMARIA' && ctx.curvaA) {
    sugestao = precoPorMargem(40);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 2;
  }

  // Regra 03 — PERFUMARIA fora da Curva A: custo + 50%.
  if (temporario === null && categoria === 'PERFUMARIA') {
    sugestao = precoPorMargem(50);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 3;
  }

  // Regra 04 — família começa com IOG (cobre IOGURTE e IOG): custo + 40%.
  if (temporario === null && familia.startsWith('IOG')) {
    sugestao = precoPorMargem(40);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 4;
  }

  // Regra 05 — família começa com LEITE PASTEURIZAD (singular/plural): +20%.
  if (temporario === null && familia.startsWith('LEITE PASTEURIZAD')) {
    sugestao = precoPorMargem(20);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 5;
  }

  // Regra 06 — HORTIFRUTI: margem praticada, senão alvo, senão 45%.
  if (temporario === null && categoria === 'HORTIFRUTI') {
    const m = praticada > 0 ? praticada : (alvo > 0 ? alvo : 45);
    sugestao = precoPorMargem(m);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 6;
  }

  // Regra 07 — CEREAIS: margem praticada, senão alvo, senão 45%.
  if (temporario === null && categoria === 'CEREAIS') {
    const m = praticada > 0 ? praticada : (alvo > 0 ? alvo : 45);
    sugestao = precoPorMargem(m);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 7;
  }

  // Regra 08 — PEPSICO (385): igual às regras 06/07.
  if (temporario === null && codigo === '385') {
    const m = praticada > 0 ? praticada : (alvo > 0 ? alvo : 45);
    sugestao = precoPorMargem(m);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 8;
  }

  // Regra 09 — demais: margem alvo, senão praticada, senão 45%.
  if (temporario === null) {
    const m = alvo > 0 ? alvo : (praticada > 0 ? praticada : 45);
    sugestao = precoPorMargem(m);
    temporario = arredondar99(sugestao, ctx.curvaA);
    regra = 9;
  }

  // NOVO PREÇO = 0,00 (verde) quando igual ao preço on-line.
  const igualOnline = online > 0
    && Number(temporario.toFixed(2)) === Number(online.toFixed(2));
  return {
    sugestao,
    novo: igualOnline ? 0 : temporario,
    cor: igualOnline ? '#90EE90' : '#F5F5DC',
    texto: '#0f172a',
    diagnostico,
    regra,
  };
}

const dataBR = (v) => {
  if (!v) return '—';
  const [a, m, d] = String(v).slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
};

/** Margem praticada: (preço - custo atual) / preço */
function calcularMargem(custo, preco) {
  const c = Number(custo) || 0;
  const p = Number(preco) || 0;
  if (!p) return null;
  return ((p - c) / p) * 100;
}

/** Sugestão de preço: custo / (1 - margem%) */
function calcularSugestao(custo, margem) {
  const c = Number(custo) || 0;
  const m = Number(margem);
  if (!c || !Number.isFinite(m) || m >= 100) return null;
  return c / (1 - m / 100);
}

const CAMPOS_TEXTO = ['loja', 'cod_fornecedor', 'fornecedor', 'numero_nf',
  'serie_nf', 'sku', 'descricao'];

const CAMPOS_NUMERO = ['custo_anterior', 'margem_lucro', 'custo_atual',
  'custo_gerencial', 'preco_online', 'preco_offline'];

// Aba Regras: texto das regras 01 a 09 do NOVO PREÇO / SUGESTÃO DIFERENÇA
// (documento de regras revisado em 15/12/2026).
const REGRAS = [
  {
    numero: '01',
    titulo: 'Regra 01 — Produto do Produtos por Fornecedor 14 - NORSA REFRIGERANTES S.A',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b> = preço tabelado de venda (VENDA TABELA).</p>
      <p><b>VALOR_TEMPORARIO</b> = preço tabelado de venda (VENDA TABELA), sem arredondamento.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
        <li>Se o CUSTO ATUAL for maior que o CUSTO UNIT. do preço tabelado → na coluna
          DIAGNÓSTICO, fundo vermelho e texto branco: <b>CUSTO &gt; TABELADO</b>
          (o NOVO PREÇO continua sendo o preço tabelado).</li>
        <li>Se o produto não tiver preço tabelado → aplicar a próxima regra que se aplicar ao produto.</li>
      </ul>`,
  },
  {
    numero: '02',
    titulo: 'Regra 02 — Categoria PERFUMARIA, produtos da Curva A da categoria',
    corpo: `
      <p>Curva A: produtos que concentram 80% do valor de venda da categoria
        PERFUMARIA no último mês completo com valor (novembro/2026).</p>
      <p><b>SUGESTÃO DIFERENÇA</b> = ((40/100) × Custo Atual) + Custo Atual.</p>
      <p><b>VALOR_TEMPORARIO</b> = ((40/100) × Custo Atual) + Custo Atual,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '03',
    titulo: 'Regra 03 — Categoria PERFUMARIA, produtos que não fazem parte da Curva A da categoria',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b> = ((50/100) × Custo Atual) + Custo Atual.</p>
      <p><b>VALOR_TEMPORARIO</b> = ((50/100) × Custo Atual) + Custo Atual,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '04',
    titulo: 'Regra 04 — Produto de família que comece com IOG',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b> = ((40/100) × Custo Atual) + Custo Atual.</p>
      <p><b>VALOR_TEMPORARIO</b> = ((40/100) × Custo Atual) + Custo Atual,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '05',
    titulo: 'Regra 05 — Produto da família que comece com LEITE PASTEURIZAD',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b> = ((20/100) × Custo Atual) + Custo Atual.</p>
      <p><b>VALOR_TEMPORARIO</b> = ((20/100) × Custo Atual) + Custo Atual,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '06',
    titulo: 'Regra 06 — Produto da categoria HORTIFRUTI',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b>:</p>
      <ul>
        <li>Se MARGEM PRATICADA &gt; 0 → ((MARGEM PRATICADA / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão, se MARGEM ALVO &gt; 0 → ((MARGEM ALVO / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão → ((45/100) × Custo Atual) + Custo Atual.</li>
      </ul>
      <p><b>VALOR_TEMPORARIO</b> = mesmo cálculo da SUGESTÃO DIFERENÇA,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '07',
    titulo: 'Regra 07 — Produto da categoria CEREAIS',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b>:</p>
      <ul>
        <li>Se MARGEM PRATICADA &gt; 0 → ((MARGEM PRATICADA / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão, se MARGEM ALVO &gt; 0 → ((MARGEM ALVO / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão → ((45/100) × Custo Atual) + Custo Atual.</li>
      </ul>
      <p><b>VALOR_TEMPORARIO</b> = mesmo cálculo da SUGESTÃO DIFERENÇA,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '08',
    titulo: 'Regra 08 — Produto do fornecedor 385 - PEPSICO DO BRASIL LTDA',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b>:</p>
      <ul>
        <li>Se MARGEM PRATICADA &gt; 0 → ((MARGEM PRATICADA / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão, se MARGEM ALVO &gt; 0 → ((MARGEM ALVO / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão → ((45/100) × Custo Atual) + Custo Atual.</li>
      </ul>
      <p><b>VALOR_TEMPORARIO</b> = mesmo cálculo da SUGESTÃO DIFERENÇA,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
  {
    numero: '09',
    titulo: 'Regra 09 — Demais produtos (nenhuma regra anterior aplicada)',
    corpo: `
      <p><b>SUGESTÃO DIFERENÇA</b>:</p>
      <ul>
        <li>Se MARGEM ALVO &gt; 0 → ((MARGEM ALVO / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão, se MARGEM PRATICADA &gt; 0 → ((MARGEM PRATICADA / 100) × Custo Atual) + Custo Atual;</li>
        <li>Senão → ((45/100) × Custo Atual) + Custo Atual.</li>
      </ul>
      <p><b>VALOR_TEMPORARIO</b> = mesmo cálculo da SUGESTÃO DIFERENÇA,
        com arredondamento terminado em ,49/,59/,99 (,00 a ,48 → ,49; ,50 a ,58 → ,59; ,60 a ,98 → ,99).
        Produto que <b>não é Curva A</b> (Curva A = 80% do valor de venda de cada categoria
        em novembro/2026, último mês completo com valor): centavos de ,55 a ,98 → ,99.</p>
      <ul>
        <li>Se o PREÇO ON-LINE = VALOR_TEMPORARIO → <b>NOVO PREÇO = 0,00</b> (fundo verde claro, texto preto).</li>
        <li>Senão → <b>NOVO PREÇO = VALOR_TEMPORARIO</b> (fundo bege, texto preto).</li>
      </ul>`,
  },
];

const REGRAS_OBSERVACOES = `
  <ul>
    <li>As regras são avaliadas na ordem <b>01 → 09</b> e vale a <b>primeira regra
      que se aplicar</b> ao produto. A primeira coluna da tabela (REGRA) mostra o
      número da regra aplicada na linha.</li>
    <li><b>MARGEM PRATICADA e MARGEM ALVO estão em percentual</b> (ex.: 10,92 = 10,92%).
      Por isso, nas fórmulas, a margem é dividida por 100: (MARGEM / 100).</li>
    <li><b>Arredondamento terminado em 9</b> no VALOR_TEMPORARIO das regras 02 a 09:
      arredonda para cima ao valor terminado em ,19, ,29, ,39, ,49, ,59, ,69, ,79, ,89 ou ,99
      (ex.: 3,33 vira 3,39; 3,60 vira 3,69; ,09 vira ,19).
      Na regra 01 o preço tabelado é usado como está, sem arredondar.</li>
    <li><b>NOVO PREÇO = 0,00</b> significa "manter o preço on-line atual" (sem alteração),
      fundo verde claro. Nos demais casos, fundo bege. A SUGESTÃO DIFERENÇA usa as
      mesmas cores.</li>
    <li>Se o <b>CUSTO ATUAL for zero ou vazio</b>, NOVO PREÇO e SUGESTÃO DIFERENÇA
      mostram "—" (não é possível calcular) e nenhuma regra é aplicada.</li>
  </ul>`;

export async function render(raiz, ctx) {
  ctx.setTitulo('Análise de Alteração de Preço');

  const podeEditar = ctx.pode('preco', 'editar') || ctx.pode('preco', 'cadastrar');
  const podeExcluir = ctx.pode('preco', 'excluir') || ctx.pode('preco', 'editar');

  const lojas = await listar('arm_lojas', { ordem: 'nome' });

  let linhas = [];
  let skuFiltro = '';
  let descricaoFiltro = '';
  let fornecedorFiltro = '';
  let categoriaFiltro = '';
  let subcategoriaFiltro = '';
  let familiaFiltro = '';
  let lojaFiltro = '';
  let periodo = 'todos';   // todos | 30 | 90 | mes
  let dataFiltro = '';     // aaaa-mm-dd
  let variacao = '';       // '' | custo_maior | custo_menor | margem_*
  let ordenar = 'data';    // data | sku | margem
  let ocupado = false;
  // Paginação só da exibição: desenha 100 linhas por vez ("Carregar
  // mais"), sem mudar busca/filtros — o dia inteiro continua vindo do
  // servidor e impressão/exportação usam a lista filtrada completa.
  const PAGINA = 100;
  let exibidas = PAGINA;

  raiz.innerHTML = `
    <div class="abas-filtro" role="tablist" style="margin-bottom:16px">
      <button type="button" class="aba-filtro ativa" data-aba-principal="analise"
        role="tab" aria-selected="true">Análise de Preço</button>
      <button type="button" class="aba-filtro" data-aba-principal="regras"
        role="tab" aria-selected="false">Regras</button>
      <button type="button" class="aba-filtro" data-aba-principal="categorias"
        role="tab" aria-selected="false">Categorias</button>
      <button type="button" class="aba-filtro" data-aba-principal="vendas"
        role="tab" aria-selected="false">Resumo</button>
      <button type="button" class="aba-filtro" data-aba-principal="cadastro"
        role="tab" aria-selected="false">Cadastro</button>
      <button type="button" class="aba-filtro" data-aba-principal="historico"
        role="tab" aria-selected="false">Histórico de Custos</button>
      <button type="button" class="aba-filtro" data-aba-principal="compra-venda"
        role="tab" aria-selected="false">Compra X Venda</button>
      <button type="button" class="aba-filtro" data-aba-principal="web"
        role="tab" aria-selected="false">Web</button>
      <button type="button" class="aba-filtro" data-aba-principal="ccg"
        role="tab" aria-selected="false">CCG</button>
      <button type="button" id="alternar-filtros" title="Ocultar filtros"
        style="margin-left:auto;border:none;background:none;cursor:pointer;
          font-size:18px;line-height:1;padding:4px 10px;color:#334155">▲</button>
    </div>

    <div id="painel-analise">
    <div class="cartao" id="cartao-filtros" style="margin-bottom:16px">
      <div class="abas-filtro" role="tablist">
        <button type="button" class="aba-filtro ativa" data-aba="basicos"
          role="tab" aria-selected="true">Dados Básicos</button>
        <button type="button" class="aba-filtro" data-aba="complementos"
          role="tab" aria-selected="false">Complementos</button>
      </div>

      <div class="grade grade-3 painel-filtro" id="aba-basicos" style="max-width:1200px">
        <label class="campo"><span>SKU</span>
          <input type="search" id="filtro-sku" placeholder="Ex.: 4943"></label>
        <label class="campo"><span>Descrição do produto</span>
          <input type="search" id="filtro-descricao" placeholder="Ex.: ARROZ"></label>
        <label class="campo"><span>Variação</span>
          <select id="filtro-variacao">
            <option value="" selected>Todas</option>
            <option value="custo_maior">Custo atual maior que o anterior</option>
            <option value="custo_menor">Custo atual menor que o anterior</option>
            <option value="custo_divergente">Custo atual != Na mesma Data</option>
            <option value="prejuizo">Itens em Prejuízo Direto</option>
            <option value="margem_menor">Margem praticada menor que a cadastrada</option>
            <option value="margem_maior">Margem praticada maior que a cadastrada</option>
            <option value="margem_abaixo_10">Margem praticada abaixo de 10%</option>
            <option value="margem_10_20">Margem praticada abaixo de 20% &gt; 10%</option>
            <option value="margem_20_30">Margem praticada abaixo de 30% &gt; 20%</option>
            <option value="margem_abaixo_30">Margem praticada abaixo de 30%</option>
            <option value="margem_50_70">Margem praticada acima de 50% &lt; 70%</option>
            <option value="margem_70_90">Margem praticada acima de 70% &lt; 90%</option>
            <option value="margem_acima_90">Margem praticada acima de 90%</option>
            <option value="margem_acima_50">Margem praticada acima de 50%</option>
          </select></label>
        <label class="campo"><span>Data</span>
          <input type="date" id="filtro-data"></label>
<label class="campo"><span>Ordenar por</span>
          <select id="ordenar">
            <option value="data" selected>Data (mais recente)</option>
            <option value="diferenca">Difere. At-Ant. (maior)</option>
            <option value="variacao">Variação (%) maior</option>
            <option value="ordem_margem_menor">Margem Praticada (Menor)</option>
            <option value="ordem_margem_maior">Margem Praticada (Maior)</option>
            <option value="gerencial_dif">Custo Gerencial != Custo Atual</option>
            <option value="sku">SKU</option>
          </select></label>
      </div>

      <div class="grade grade-3 painel-filtro oculto" id="aba-complementos"
        style="max-width:1200px">
        <label class="campo"><span>Fornecedor</span>
          <input type="search" id="filtro-fornecedor" list="lista-fornecedores"
                 placeholder="Código ou nome">
          <datalist id="lista-fornecedores"></datalist></label>
        <label class="campo"><span>Loja</span>
          <select id="filtro-loja">
            <option value="">Todas</option>
            ${lojas.map((l) => `<option value="${ui.esc(l.nome)}">${ui.esc(l.nome)}</option>`).join('')}
          </select></label>
        <label class="campo"><span>Período</span>
          <select id="filtro-periodo">
            <option value="todos" selected>Todo o período</option>
            <option value="30">Últimos 30 dias</option>
            <option value="90">Últimos 90 dias</option>
            <option value="mes">Mês atual</option>
          </select></label>
        <label class="campo"><span>Categoria</span>
          <select id="filtro-categoria"><option value="">Todas</option></select></label>
        <label class="campo"><span>Subcategoria</span>
          <select id="filtro-subcategoria"><option value="">Todas</option></select></label>
        <label class="campo"><span>Família</span>
          <select id="filtro-familia"><option value="">Todas</option></select></label>
      </div>
    </div>

    <div class="cartao">
      <div class="cartao-topo">
        <h2>Análise de alteração de preço</h2>
        <div class="linha-acoes">
          <span class="sub" id="resumo"></span>
          ${podeEditar ? '<button type="button" class="botao-pequeno" id="adicionar">Adicionar linha</button>' : ''}
          ${podeEditar ? '<button type="button" class="botao-pequeno" id="importar">Importar lista</button>' : ''}
          <button type="button" class="botao-pequeno" id="analise-completa">Análise Completa</button>
          <button type="button" class="botao-pequeno" id="imprimir">Imprimir</button>
          <button type="button" class="botao-pequeno" id="exportar">Exportar Excel</button>
          <button type="button" class="botao-pequeno" id="exportar-resumo">Exportar Resumo</button>
        </div>
      </div>

      <input type="file" id="arquivo" accept=".xlsx,.xls,.csv,.tsv,.txt" hidden>
      <div id="tabela"></div>
      <div id="historico-custos-rodape" style="margin-top:10px;background:#e5e7eb;
           border:1px solid #d1d5db;border-radius:4px;padding:6px 10px;
           display:flex;align-items:stretch;gap:14px;overflow-x:auto">
        <div style="flex:0 0 auto;font-size:10px;font-weight:700;color:#6b7280;
             letter-spacing:.04em;line-height:1.5;padding-top:2px">VALOR<br>CUSTO</div>
        <div id="historico-custos-conteudo" class="sub" style="align-self:center">
          Clique em uma linha da tabela para ver os últimos custos do produto,
          do mais recente para o mais antigo.</div>
      </div>
    </div>
    </div>

    <div id="painel-regras" class="oculto">
      <div class="cartao">
        <div class="cartao-topo">
          <h2>Regras do NOVO PREÇO e da SUGESTÃO DIFERENÇA</h2>
        </div>
        <div class="linha-acoes" style="flex-wrap:wrap;margin-bottom:14px">
          <button type="button" class="botao-pequeno" data-regra="geral">Observações gerais</button>
          ${REGRAS.map((r) => `<button type="button" class="botao-pequeno"
            data-regra="${r.numero}">Regra ${r.numero}</button>`).join('')}
        </div>
        <div id="regra-conteudo"></div>
      </div>
    </div>

    <div id="painel-categorias" class="oculto">
      <div class="cartao" style="margin-bottom:16px">
        <div class="grade grade-3" style="max-width:1200px">
          <label class="campo"><span>Categoria</span>
            <select id="cat-filtro-categoria"><option value="">Todas</option></select></label>
          <label class="campo"><span>Subcategoria</span>
            <select id="cat-filtro-subcategoria"><option value="">Todas</option></select></label>
          <label class="campo"><span>Família</span>
            <input type="search" id="cat-filtro-familia" list="lista-familias"
                   placeholder="digite ou escolha">
            <datalist id="lista-familias"></datalist></label>
        </div>
        <p class="sub" style="margin:8px 2px 0">Estes filtros valem para a tabela da aba Análise de Preço.</p>
      </div>
      <div class="cartao">
        <div class="cartao-topo"><h2>Categorias</h2></div>
        <div id="categoria-info" class="sub" style="padding:6px 2px">
          Clique em uma linha da tabela Análise de alteração de preço para ver
          a categoria, a subcategoria e a família do produto.
        </div>
      </div>
    </div>

    <div id="painel-vendas" class="oculto">
      <div class="cartao">
        <div class="cartao-topo"><h2>Resumo</h2></div>
        <div id="vendas-info" class="sub" style="padding:6px 2px">
          Clique em uma linha da tabela Análise de alteração de preço para ver
          o estoque atual e as vendas mês a mês do produto.
        </div>
      </div>
    </div>

    <div id="painel-cadastro" class="oculto">
      <div class="cartao">
        <div class="cartao-topo">
          <h2>Cadastro</h2>
          <span class="sub" id="cadastro-resumo"></span>
        </div>
        <div id="cadastro-conteudo" class="sub" style="padding:6px 2px">
          Clique em uma linha da tabela Análise de alteração de preço para ver
          o cadastro do produto por loja.
        </div>
      </div>
    </div>

    <div id="painel-compra-venda" class="oculto">
      <div class="cartao">
        <div class="cartao-topo"><h2>Compra X Venda</h2></div>
        <div class="grade grade-3" style="max-width:900px;margin-bottom:14px">
          <label class="campo"><span>Loja</span>
            <select id="cv-loja"><option value="">Todas as lojas</option>
              ${lojas.map((l) => `<option value="${ui.esc(l.id)}|${ui.esc(l.nome)}">${ui.esc(l.nome)}</option>`).join('')}
            </select></label>
          <label class="campo"><span>Ano</span>
            <select id="cv-ano"><option value="2026" selected>2026</option></select></label>
          <label class="campo"><span>Mês</span>
            <select id="cv-mes"><option value="">Todos os meses</option>
              ${['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']
                .map((m, i) => `<option value="${i + 1}">${m}</option>`).join('')}
            </select></label>
        </div>
        <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:12px">
          <div id="cv-produto" style="font-weight:700"></div>
          <button type="button" class="botao-primario" id="cv-gerar">Gerar Cálculo</button>
        </div>
        <div id="cv-conteudo" class="sub">Clique na aba para carregar…</div>
      </div>
    </div>

    <div id="painel-web" class="oculto">
      <div class="cartao">
        <div class="cartao-topo">
          <h2>Web — pesquisa do produto</h2>
          <span class="sub" id="web-resumo"></span>
        </div>
        <div class="grade grade-3" style="max-width:1000px;margin-bottom:12px">
          <label class="campo"><span>EAN</span>
            <input type="search" id="web-ean" placeholder="Ex.: 7896041154016"></label>
          <label class="campo"><span>Descrição</span>
            <input type="search" id="web-descricao" placeholder="Ex.: ERVILHA ODERICH 200G"></label>
          <div style="display:flex;align-items:flex-end;gap:8px">
            <button type="button" class="botao-primario" id="web-pesquisar">Pesquisar na Web</button>
            <button type="button" class="botao-pequeno" id="web-atualizar"
              title="Ignora o cache de 12h e pesquisa de novo">Atualizar</button>
          </div>
        </div>
        <div id="web-conteudo" class="sub" style="padding:6px 2px">
          Clique em uma linha da tabela Análise de alteração de preço e volte
          nesta aba: a pesquisa é feita pelo EAN do cadastro (ou pela
          descrição, quando não há EAN), com imagem, melhor preço, preço
          médio de mercado e informações do produto.
        </div>
      </div>
    </div>

    <div id="painel-ccg" class="oculto">
      <div class="cartao">
        <div class="cartao-topo">
          <h2>CCG — Cadastro Centralizado de GTIN</h2>
          <span class="sub" id="ccg-resumo"></span>
        </div>
        <div class="grade grade-3" style="max-width:1000px;margin-bottom:12px">
          <label class="campo"><span>GTIN / EAN</span>
            <input type="search" id="ccg-gtin" placeholder="Ex.: 7896041154016"></label>
          <label class="campo"><span>Loja (certificado)</span>
            <select id="ccg-loja"></select></label>
          <div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap">
            <button type="button" class="botao-primario" id="ccg-consultar">Consultar no CCG</button>
            <a class="botao-pequeno" id="ccg-portal" target="_blank" rel="noopener"
               href="https://dfe-portal.svrs.rs.gov.br/Nfe/gtin"
               style="text-decoration:none">Consulta pública SVRS</a>
          </div>
        </div>
        <div id="ccg-conteudo" class="sub" style="padding:6px 2px">
          Clique em uma linha da tabela Análise de alteração de preço e volte
          nesta aba: aqui ficam os dados básicos do produto no nosso cadastro
          e os dados retornados pela consulta ao CCG (SVRS/GS1) pelo GTIN.
        </div>
      </div>
    </div>

    <div id="painel-historico" class="oculto">
      <div class="cartao">
        <div class="cartao-topo">
          <h2>Histórico de custos</h2>
          <span class="sub" id="historico-resumo"></span>
        </div>
        <div id="historico-conteudo" class="sub" style="padding:6px 2px">
          Clique em uma linha da tabela Análise de alteração de preço para ver
          o histórico de custo do produto.
        </div>
      </div>
    </div>`;

  const alvo = raiz.querySelector('#tabela');
  const resumo = raiz.querySelector('#resumo');
  const campoSku = raiz.querySelector('#filtro-sku');
  const campoDescricao = raiz.querySelector('#filtro-descricao');
  const campoFornecedor = raiz.querySelector('#filtro-fornecedor');
  const listaFornecedores = raiz.querySelector('#lista-fornecedores');
  const selLoja = raiz.querySelector('#filtro-loja');
  const selPeriodo = raiz.querySelector('#filtro-periodo');
  const campoData = raiz.querySelector('#filtro-data');
  const selVariacao = raiz.querySelector('#filtro-variacao');
  const selCategoria = raiz.querySelector('#filtro-categoria');
  const selSubcategoria = raiz.querySelector('#filtro-subcategoria');
  const selFamilia = raiz.querySelector('#filtro-familia');
  const catSelCategoria = raiz.querySelector('#cat-filtro-categoria');
  const catSelSubcategoria = raiz.querySelector('#cat-filtro-subcategoria');
  const catCampoFamilia = raiz.querySelector('#cat-filtro-familia');
  const listaFamilias = raiz.querySelector('#lista-familias');
  const selOrdenar = raiz.querySelector('#ordenar');

  // ---------------------------------------------------------- abas principais
  const painelAnalise = raiz.querySelector('#painel-analise');
  const painelRegras = raiz.querySelector('#painel-regras');
  const painelCategorias = raiz.querySelector('#painel-categorias');
  const painelVendas = raiz.querySelector('#painel-vendas');
  const painelHistorico = raiz.querySelector('#painel-historico');
  const painelCadastro = raiz.querySelector('#painel-cadastro');
  const painelCompraVenda = raiz.querySelector('#painel-compra-venda');
  const painelWeb = raiz.querySelector('#painel-web');
  const painelCcg = raiz.querySelector('#painel-ccg');
  const regraConteudo = raiz.querySelector('#regra-conteudo');

  function mostrarRegra(chave) {
    for (const b of raiz.querySelectorAll('[data-regra]')) {
      const ativa = b.dataset.regra === chave;
      b.classList.toggle('botao-primario', ativa);
      b.classList.toggle('botao-pequeno', !ativa);
    }
    if (chave === 'geral') {
      regraConteudo.innerHTML = `<h3>Observações gerais</h3>${REGRAS_OBSERVACOES}`;
      return;
    }
    const regra = REGRAS.find((r) => r.numero === chave);
    regraConteudo.innerHTML = regra ? `<h3>${ui.esc(regra.titulo)}</h3>${regra.corpo}` : '';
  }

  for (const b of raiz.querySelectorAll('[data-regra]')) {
    b.addEventListener('click', () => mostrarRegra(b.dataset.regra));
  }
  mostrarRegra('geral');

  function ativarAba(aba) {
    for (const b of raiz.querySelectorAll('[data-aba-principal]')) {
      const ativa = b.dataset.abaPrincipal === aba;
      b.classList.toggle('ativa', ativa);
      b.setAttribute('aria-selected', String(ativa));
    }
    painelAnalise.classList.toggle('oculto', aba !== 'analise');
    painelRegras.classList.toggle('oculto', aba !== 'regras');
    painelCategorias.classList.toggle('oculto', aba !== 'categorias');
    painelVendas.classList.toggle('oculto', aba !== 'vendas');
    painelHistorico.classList.toggle('oculto', aba !== 'historico');
    painelCadastro.classList.toggle('oculto', aba !== 'cadastro');
    painelCompraVenda.classList.toggle('oculto', aba !== 'compra-venda');
    painelWeb.classList.toggle('oculto', aba !== 'web');
    painelCcg.classList.toggle('oculto', aba !== 'ccg');
    if (aba === 'compra-venda') carregarCompraVenda();
    if (aba === 'web') carregarWebSePendente();
    if (aba === 'ccg') carregarCcgSePendente();
    // A seta só faz sentido na aba Análise de Preço (onde ficam os filtros).
    btnAlternarFiltros.style.display = aba === 'analise' ? '' : 'none';
  }

  for (const b of raiz.querySelectorAll('[data-aba-principal]')) {
    b.addEventListener('click', () => ativarAba(b.dataset.abaPrincipal));
  }

  const cartaoFiltros = raiz.querySelector('#cartao-filtros');
  const btnAlternarFiltros = raiz.querySelector('#alternar-filtros');
  btnAlternarFiltros.addEventListener('click', () => {
    const oculto = cartaoFiltros.classList.toggle('oculto');
    btnAlternarFiltros.textContent = oculto ? '▼' : '▲';
    btnAlternarFiltros.title = oculto ? 'Mostrar filtros' : 'Ocultar filtros';
  });


  // ------------------------------------------- aba Compra X Venda
  let cvDados = null;
  let cvCarregando = null;
  let cvProduto = null; // {sku, produtoId, descricao}
  let cvDadosProduto = null;
  let cvFonteProduto = false;

  function mostrarCompraVendaProduto(tr) {
    cvProduto = { sku: tr.dataset.sku, produtoId: tr.dataset.produto || '',
      descricao: tr.dataset.descricao || '' };
    cvDadosProduto = null;
    cvFonteProduto = false;
    const el = raiz.querySelector('#cv-produto');
    if (el) el.textContent = `${cvProduto.sku} — ${cvProduto.descricao}`;
  }
  const MESES_CV = ['JANEIRO','FEVEREIRO','MARÇO','ABRIL','MAIO','JUNHO','JULHO',
    'AGOSTO','SETEMBRO','OUTUBRO','NOVEMBRO','DEZEMBRO'];

  async function cvBuscar(tabela, select, aplicar, aoProgresso) {
    // 16 faixas de id em paralelo, páginas de 1000 por chave (sem offset).
    const faixas = Array.from({ length: 16 }, (_, i) => [
      `${i.toString(16)}0000000-0000-0000-0000-000000000000`,
      i === 15 ? null : `${(i + 1).toString(16)}0000000-0000-0000-0000-000000000000`,
    ]);
    const partes = await Promise.all(faixas.map(async ([lo, hi]) => {
      const linhas = [];
      let ultimo = null;
      for (;;) {
        let q = sb.from(tabela).select(select).order('id').limit(1000).gte('id', lo);
        if (hi) q = q.lt('id', hi);
        if (ultimo) q = q.gt('id', ultimo);
        q = aplicar(q);
        let data = null; let error = null;
        for (let tent = 0; tent < 4; tent += 1) {
          ({ data, error } = await q);
          if (!error) break;
          await new Promise((r) => { setTimeout(r, 800 * (tent + 1)); });
          let q2 = sb.from(tabela).select(select).order('id').limit(1000).gte('id', lo);
          if (hi) q2 = q2.lt('id', hi);
          if (ultimo) q2 = q2.gt('id', ultimo);
          q = aplicar(q2);
        }
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        linhas.push(...data);
        if (aoProgresso) aoProgresso(data.length);
        ultimo = data[data.length - 1].id;
        if (data.length < 1000) break;
      }
      return linhas;
    }));
    return partes.flat();
  }

  async function carregarCompraVenda() {
    const alvoCv = raiz.querySelector('#cv-conteudo');
    if (cvDados) { desenharCompraVenda(); return; }
    if (cvCarregando) return;
    let lidas = 0;
    const progresso = (n) => {
      lidas += n;
      alvoCv.textContent = `Carregando compra e venda de 2026… ${lidas.toLocaleString('pt-BR')} registros lidos`;
    };
    alvoCv.textContent = 'Carregando compra e venda de 2026…';
    cvCarregando = (async () => {
      const [vendas, compras] = await Promise.all([
        cvBuscar('produto_vendas_mensais', 'id,loja_id,mes,valor_venda',
          (q) => q.eq('ano', 2026).not('valor_venda', 'is', null), progresso),
        cvBuscar('preco_analises', 'id,loja,data,valor_compra',
          (q) => q.gte('data', '2026-01-01').lt('data', '2027-01-01')
            .not('valor_compra', 'is', null), progresso),
      ]);
      const venda = {}; const compra = {};
      for (const v of vendas) {
        const k = `${v.loja_id}|${v.mes}`;
        venda[k] = (venda[k] || 0) + (Number(v.valor_venda) || 0);
      }
      const idPorNome = new Map(lojas.map((l) => [l.nome, l.id]));
      for (const c of compras) {
        const mes = Number(String(c.data).slice(5, 7));
        const k = `${idPorNome.get(c.loja) || c.loja}|${mes}`;
        compra[k] = (compra[k] || 0) + (Number(c.valor_compra) || 0);
      }
      cvDados = { venda, compra };
    })();
    try {
      await cvCarregando;
      desenharCompraVenda();
    } catch (e) {
      alvoCv.textContent = `Não foi possível carregar: ${e.message || e}`;
    } finally {
      cvCarregando = null;
    }
  }

  function desenharCompraVenda() {
    const alvoCv = raiz.querySelector('#cv-conteudo');
    const selLojaCv = raiz.querySelector('#cv-loja');
    const selMesCv = raiz.querySelector('#cv-mes');
    const lojaId = selLojaCv.value ? selLojaCv.value.split('|')[0] : '';
    const mesSel = selMesCv.value ? Number(selMesCv.value) : 0;
    const meses = mesSel ? [mesSel] : [1,2,3,4,5,6,7,8,9,10,11,12];
    const fonte = cvFonteProduto && cvDadosProduto ? cvDadosProduto : cvDados;
    const soma = (mapa, mes) => Object.entries(mapa)
      .filter(([k]) => Number(k.split('|')[1]) === mes
        && (!lojaId || k.split('|')[0] === lojaId))
      .reduce((s2, [, v]) => s2 + v, 0);
    const dados = meses.map((mes) => ({
      mes, nome: MESES_CV[mes - 1],
      venda: soma(fonte.venda, mes), compra: soma(fonte.compra, mes),
    }));
    const totVenda = dados.reduce((s2, d) => s2 + d.venda, 0);
    const totCompra = dados.reduce((s2, d) => s2 + d.compra, 0);
    const dif = totVenda - totCompra;
    const pctTotal = totVenda ? totCompra / totVenda * 100 : 0;
    const maximo = Math.max(...dados.map((d) => Math.max(d.venda, d.compra)), 1);
    const H = 300;
    const pontos = dados.map((d, i) => {
      const x = dados.length === 1 ? 50 : 4 + i * (92 / (dados.length - 1));
      const y = 8 + (1 - d.venda / maximo) * 78;
      return { ...d, x, y };
    });
    const linha = pontos.map((p) => `${p.x},${p.y}`).join(' ');
    const card = (titulo, valor, fundo) => `<div style="flex:1;min-width:190px">
      <div style="background:linear-gradient(#e5e7eb,#f8fafc);text-align:center;font-weight:800;
        font-size:13px;padding:7px 4px;color:#111827">${titulo}</div>
      <div style="background:${fundo};text-align:center;font-weight:800;font-size:19px;
        padding:10px 4px;color:#111827">${valor}</div></div>`;
    alvoCv.innerHTML = `
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:20px">
        ${card('VALOR TOTAL VENDA', moeda(totVenda), '#cdeedd')}
        ${card('VALOR TOTAL COMPRA', moeda(totCompra), '#fbd9ce')}
        ${card('VALOR DIFERENÇA COMPRA X VENDA', moeda(dif), '#5ea9e6')}
        ${card('% COMPRA X VENDA', `${pctTotal.toLocaleString('pt-BR',
          { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`, '#5ea9e6')}
      </div>
      <div style="display:flex;gap:22px;flex-wrap:wrap;margin-bottom:8px;color:#111827">
        <span><i style="display:inline-block;width:22px;height:3px;background:#c0392b;vertical-align:middle"></i> VENDA R$</span>
        <span><i style="display:inline-block;width:16px;height:12px;background:#00a9b7;vertical-align:middle"></i> COMPRA R$</span>
        <span>— COMPRA SOBRE A VENDA (dentro da barra)</span>
      </div>
      <div style="position:relative;height:${H + 70}px">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none"
             style="position:absolute;inset:0 0 46px 0;width:100%;height:${H + 24}px;overflow:visible">
          <polyline points="${linha}" fill="none" stroke="#c0392b" stroke-width="0.35"
                    vector-effect="non-scaling-stroke"/>
          ${pontos.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="0.7" fill="#c0392b"/>`).join('')}
        </svg>
        ${pontos.map((p) => `<div style="position:absolute;left:${p.x}%;top:calc(${(p.y / 100) * (H + 24)}px - 24px);
            transform:translateX(-50%);font-size:12px;font-weight:600;color:#111827;white-space:nowrap">
            ${moeda(p.venda)}</div>`).join('')}
        <div style="position:absolute;left:0;right:0;bottom:46px;height:${H}px;
            display:flex;align-items:flex-end;gap:10px;padding:0 2%">
          ${dados.map((d) => {
            const h = Math.max(d.compra / maximo * H, d.compra ? 26 : 0);
            const pctMes = d.venda ? d.compra / d.venda * 100 : 0;
            return `<div style="flex:1;background:#00a9b7;height:${h}px;position:relative;color:#fff">
              <div style="text-align:center;font-weight:700;font-size:13px;padding:6px 2px">
                ${d.compra ? moeda(d.compra) : ''}</div>
              <div style="position:absolute;bottom:6px;left:0;right:0;text-align:center;
                font-weight:800;font-size:15px">${d.venda
                  ? `${pctMes.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
                  : ''}</div></div>`;
          }).join('')}
        </div>
        <div style="position:absolute;left:0;right:0;bottom:18px;display:flex;gap:10px;padding:0 2%">
          ${dados.map((d) => `<div style="flex:1;text-align:center;font-weight:700;
            color:#111827;font-size:13px">${d.nome}</div>`).join('')}
        </div>
      </div>
      <p class="sub">Venda: valor vendido no mês (vendas mensais). Compra: valor das notas
        de entrada do mês (valor de compra das entradas). Dezembro: venda ainda sem valor
        carregado e compra parcial até a última carga.</p>`;
  }
  raiz.querySelector('#cv-loja').addEventListener('change', () => cvDados && desenharCompraVenda());
  raiz.querySelector('#cv-mes').addEventListener('change', () => cvDados && desenharCompraVenda());
  raiz.querySelector('#cv-gerar').addEventListener('click', async () => {
    const alvoCv = raiz.querySelector('#cv-conteudo');
    if (!cvProduto) {
      cvFonteProduto = false;
      await carregarCompraVenda();
      return;
    }
    alvoCv.textContent = `Gerando cálculo de ${cvProduto.sku} — ${cvProduto.descricao}…`;
    try {
      let produtoId = cvProduto.produtoId;
      if (!produtoId) {
        const { data } = await sb.from('produtos').select('id')
          .eq('sku', cvProduto.sku).maybeSingle();
        produtoId = data?.id || '';
      }
      const [vendas, compras] = await Promise.all([
        produtoId ? cvBuscar('produto_vendas_mensais', 'id,loja_id,mes,valor_venda',
          (q) => q.eq('ano', 2026).eq('produto_id', produtoId)
            .not('valor_venda', 'is', null)) : Promise.resolve([]),
        cvBuscar('preco_analises', 'id,loja,data,valor_compra',
          (q) => q.eq('sku', cvProduto.sku)
            .gte('data', '2026-01-01').lt('data', '2027-01-01')
            .not('valor_compra', 'is', null)),
      ]);
      const venda = {}; const compra = {};
      for (const v of vendas) {
        const k = `${v.loja_id}|${v.mes}`;
        venda[k] = (venda[k] || 0) + (Number(v.valor_venda) || 0);
      }
      const idPorNome = new Map(lojas.map((l) => [l.nome, l.id]));
      for (const c of compras) {
        const mes = Number(String(c.data).slice(5, 7));
        const k = `${idPorNome.get(c.loja) || c.loja}|${mes}`;
        compra[k] = (compra[k] || 0) + (Number(c.valor_compra) || 0);
      }
      cvDadosProduto = { venda, compra };
      cvFonteProduto = true;
      if (!cvDados) cvDados = cvDadosProduto;
      desenharCompraVenda();
    } catch (e) {
      alvoCv.textContent = `Não foi possível gerar: ${e.message || e}`;
    }
  });

  // ------------------------------------------- aba Web
  // Pesquisa do produto clicado em fontes públicas sem chave:
  // imagem/informações no Open Food Facts (e irmãos Beauty/Products/
  // Pet Food Facts) pelo EAN; preços nas ofertas do Mercado Livre
  // (API pública de busca) e nos preços observados do Open Prices.
  // Cosmos/Google Shopping/Buscapé/Zoom entram como links (exigem
  // chave ou não têm API pública). A pesquisa pesada só roda ao abrir
  // a aba Web (ou no botão Pesquisar): clicar na linha só guarda o
  // produto, sem travar a tabela. Resultado em cache local por 12h.
  const webConteudo = raiz.querySelector('#web-conteudo');
  const webResumo = raiz.querySelector('#web-resumo');
  const webCampoEan = raiz.querySelector('#web-ean');
  const webCampoDescricao = raiz.querySelector('#web-descricao');
  let webProduto = null;   // {sku, produtoId, descricao, custoAtual, precoOnline, novoPreco}
  let webPendente = false; // linha clicada ainda não pesquisada
  let webPedido = 0;

  function mostrarWebProduto(tr) {
    webProduto = {
      sku: tr.dataset.sku || '',
      produtoId: tr.dataset.produto || '',
      descricao: tr.dataset.descricao || '',
      custoAtual: tr.dataset.custoAtual === '' ? null : Number(tr.dataset.custoAtual),
      precoOnline: tr.dataset.precoOnline === '' ? null : Number(tr.dataset.precoOnline),
      novoPreco: tr.dataset.novoPreco === '' ? null : Number(tr.dataset.novoPreco),
    };
    webPendente = true;
    webResumo.textContent = `${webProduto.sku} — ${webProduto.descricao}`;
    webCampoDescricao.value = webProduto.descricao;
    webCampoEan.value = '';
    if (!painelWeb.classList.contains('oculto')) carregarWebSePendente();
  }

  function carregarWebSePendente() {
    if (!webPendente || !webProduto) return;
    webPendente = false;
    pesquisarWeb({ ean: '', descricao: webProduto.descricao, doCadastro: true });
  }

  raiz.querySelector('#web-pesquisar').addEventListener('click', () => {
    webPendente = false;
    pesquisarWeb({
      ean: webCampoEan.value.replace(/\D/g, ''),
      descricao: webCampoDescricao.value.trim(),
      doCadastro: false,
    });
  });
  raiz.querySelector('#web-atualizar').addEventListener('click', () => {
    webPendente = false;
    pesquisarWeb({
      ean: webCampoEan.value.replace(/\D/g, ''),
      descricao: webCampoDescricao.value.trim(),
      doCadastro: !webCampoEan.value.trim(),
      forcar: true,
    });
  });
  for (const campo of [webCampoEan, webCampoDescricao]) {
    campo.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') raiz.querySelector('#web-pesquisar').click();
    });
  }

  async function webFetchJson(url, ms = 12000) {
    const controle = new AbortController();
    const relogio = setTimeout(() => controle.abort(), ms);
    try {
      const resp = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controle.signal,
      });
      let dados = null;
      try { dados = await resp.json(); } catch { /* corpo não-JSON */ }
      return { ok: resp.ok, status: resp.status, dados };
    } finally {
      clearTimeout(relogio);
    }
  }

  const webUrlSegura = (u) => {
    const s = String(u || '').replace(/^http:/i, 'https:');
    return /^https:\/\//i.test(s) ? s : '';
  };

  const WEB_BASES = [
    { nome: 'Open Food Facts', host: 'world.openfoodfacts.org', pagina: 'https://br.openfoodfacts.org/produto/' },
    { nome: 'Open Beauty Facts', host: 'world.openbeautyfacts.org', pagina: 'https://world.openbeautyfacts.org/product/' },
    { nome: 'Open Products Facts', host: 'world.openproductsfacts.org', pagina: 'https://world.openproductsfacts.org/product/' },
    { nome: 'Open Pet Food Facts', host: 'world.openpetfoodfacts.org', pagina: 'https://world.openpetfoodfacts.org/product/' },
  ];
  const WEB_CAMPOS = 'code,product_name,product_name_pt,generic_name,brands,quantity,'
    + 'image_front_url,image_url,categories,labels,ingredients_text_pt,ingredients_text,'
    + 'allergens,nutriscore_grade,nova_group,ecoscore_grade,countries,'
    + 'manufacturing_places,emb_codes,packaging,serving_size,nutriments,'
    + 'completeness,last_modified_t,link';

  async function webBuscarNasBases(ean) {
    for (const base of WEB_BASES) {
      try {
        const { dados } = await webFetchJson(
          `https://${base.host}/api/v2/product/${encodeURIComponent(ean)}.json?fields=${WEB_CAMPOS}`,
          9000);
        if (dados && Number(dados.status) === 1 && dados.product) {
          return { base, produto: dados.product };
        }
      } catch { /* base fora do ar: tenta a próxima */ }
    }
    return null;
  }

  async function webBuscarCandidatos(descricao) {
    try {
      const { dados } = await webFetchJson(
        'https://world.openfoodfacts.org/cgi/search.pl?search_simple=1&action=process&json=1'
        + `&page_size=8&fields=code,product_name,brands,quantity,image_front_small_url`
        + `&search_terms=${encodeURIComponent(descricao)}`, 12000);
      return (dados?.products || []).filter((p) => p.code);
    } catch {
      return [];
    }
  }

  async function webPrecosMercadoLivre(termo) {
    const { ok, status, dados } = await webFetchJson(
      `https://api.mercadolibre.com/sites/MLB/search?limit=30&q=${encodeURIComponent(termo)}`,
      12000);
    if (!ok) throw new Error(`Mercado Livre respondeu ${status}`);
    const vistos = new Set();
    const ofertas = [];
    for (const r of dados?.results || []) {
      const preco = Number(r.price) || 0;
      if (preco <= 0 || (r.currency_id && r.currency_id !== 'BRL')) continue;
      const chave = `${(r.title || '').toLowerCase()}|${preco}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      ofertas.push({
        titulo: r.title || '',
        preco,
        precoOriginal: Number(r.original_price) || null,
        link: webUrlSegura(r.permalink),
        imagem: webUrlSegura(r.thumbnail),
        vendedor: r.seller?.nickname || '',
        freteGratis: !!r.shipping?.free_shipping,
        vendidos: Number(r.sold_quantity) || 0,
        condicao: r.condition === 'used' ? 'usado' : 'novo',
      });
    }
    ofertas.sort((a, b) => a.preco - b.preco);
    return ofertas;
  }

  async function webPrecosOpenPrices(ean) {
    const { ok, status, dados } = await webFetchJson(
      `https://prices.openfoodfacts.org/api/v1/prices?size=50&product_code=${encodeURIComponent(ean)}`,
      12000);
    if (!ok) throw new Error(`Open Prices respondeu ${status}`);
    return (dados?.items || [])
      .filter((p) => Number(p.price) > 0 && (!p.currency || p.currency === 'BRL'))
      .map((p) => ({
        preco: Number(p.price),
        data: p.date || '',
        local: p.location?.osm_name || p.location?.osm_display_name || '',
        cidade: p.location?.osm_address_city || '',
      }))
      .sort((a, b) => a.preco - b.preco);
  }

  // Melhor/médio/mediana de uma lista de preços; o médio ignora
  // extremos (kit/caixa fechada e anúncio errado) fora de
  // 0,4×–2,5× a mediana, para não distorcer o preço de mercado.
  function webEstatisticas(precos) {
    const lista = [...precos].filter((p) => p > 0).sort((a, b) => a - b);
    if (!lista.length) return null;
    const meio = Math.floor(lista.length / 2);
    const mediana = lista.length % 2
      ? lista[meio] : (lista[meio - 1] + lista[meio]) / 2;
    const centrais = lista.filter((p) => p >= mediana * 0.4 && p <= mediana * 2.5);
    const base = centrais.length ? centrais : lista;
    return {
      quantidade: lista.length,
      melhor: lista[0],
      maior: lista[lista.length - 1],
      mediana,
      medio: base.reduce((s, p) => s + p, 0) / base.length,
      medioQuantidade: base.length,
    };
  }

  function webCacheLer(chave) {
    try {
      const tudo = JSON.parse(localStorage.getItem('web-cache-v1') || '{}');
      const item = tudo[chave];
      if (item && Date.now() - item.t < 12 * 3600 * 1000) return item.dados;
    } catch { /* cache ilegível: pesquisa de novo */ }
    return null;
  }

  function webCacheGravar(chave, dados) {
    try {
      const tudo = JSON.parse(localStorage.getItem('web-cache-v1') || '{}');
      tudo[chave] = { t: Date.now(), dados };
      const chaves = Object.keys(tudo);
      if (chaves.length > 60) {
        chaves.sort((a, b) => tudo[a].t - tudo[b].t)
          .slice(0, chaves.length - 60).forEach((c) => delete tudo[c]);
      }
      localStorage.setItem('web-cache-v1', JSON.stringify(tudo));
    } catch { /* sem espaço/permissão: segue sem cache */ }
  }

  async function pesquisarWeb({ ean, descricao, doCadastro, forcar = false }) {
    const pedido = ++webPedido;
    const titulo = webProduto && doCadastro
      ? `${webProduto.sku} — ${webProduto.descricao}`
      : (descricao || ean || '');
    if (!ean && !descricao && !doCadastro) {
      webConteudo.innerHTML = 'Informe o EAN ou a descrição para pesquisar.';
      return;
    }
    webConteudo.classList.add('sub');
    webConteudo.innerHTML = `Pesquisando na Web: <b>${ui.esc(titulo)}</b>…`;

    try {
      // Cadastro do produto clicado: EAN principal + secundários,
      // marca, NCM/CEST e imagem própria, quando existirem.
      let cadastro = null;
      let eans = ean ? [ean] : [];
      if (doCadastro && webProduto) {
        let q = sb.from('produtos').select(
          'id, sku, descricao, ean, unidade, marca_fabricante, ncm_codigo, '
          + 'cest_codigo, quantidade_por_embalagem, tabela_nutricional');
        q = webProduto.produtoId
          ? q.eq('id', webProduto.produtoId) : q.eq('sku', webProduto.sku);
        const { data: produto } = await q.maybeSingle();
        cadastro = produto || null;
        if (cadastro?.id) {
          const [{ data: secundarios }, { data: imagens }] = await Promise.all([
            sb.from('produto_eans').select('ean, principal')
              .eq('produto_id', cadastro.id)
              .order('principal', { ascending: false }).order('ean'),
            sb.from('produto_imagens').select('url').eq('produto_id', cadastro.id).limit(4),
          ]);
          cadastro.imagens = (imagens || []).map((i) => webUrlSegura(i.url)).filter(Boolean);
          const lista = [];
          const principal = String(cadastro.ean || '').replace(/\D/g, '');
          if (principal) lista.push(principal);
          for (const s of secundarios || []) {
            const digitos = String(s.ean || '').replace(/\D/g, '');
            if (digitos && !lista.includes(digitos)) lista.push(digitos);
          }
          eans = lista;
        } else if (cadastro?.ean) {
          eans = [String(cadastro.ean).replace(/\D/g, '')].filter(Boolean);
        }
      }
      const eanPrincipal = eans[0] || '';
      if (eanPrincipal && !webCampoEan.value) webCampoEan.value = eanPrincipal;
      const termoPreco = eanPrincipal || descricao;
      const chaveCache = eanPrincipal || `desc:${descricao.toLowerCase()}`;

      let resultado = forcar ? null : webCacheLer(chaveCache);
      const doCache = !!resultado;
      if (!resultado) {
        const [achado, ofertas, observados] = await Promise.all([
          eanPrincipal ? webBuscarNasBases(eanPrincipal) : Promise.resolve(null),
          webPrecosMercadoLivre(termoPreco)
            .then((o) => ({ ofertas: o, erro: '' }))
            .catch((e) => ({ ofertas: [], erro: e.message || String(e) })),
          eanPrincipal
            ? webPrecosOpenPrices(eanPrincipal)
              .then((o) => ({ observados: o, erro: '' }))
              .catch((e) => ({ observados: [], erro: e.message || String(e) }))
            : Promise.resolve({ observados: [], erro: '' }),
        ]);
        let candidatos = [];
        if (!achado && descricao) candidatos = await webBuscarCandidatos(descricao);
        resultado = {
          achado, candidatos,
          ofertas: ofertas.ofertas, erroOfertas: ofertas.erro,
          observados: observados.observados, erroObservados: observados.erro,
          consultadoEm: new Date().toISOString(),
        };
        webCacheGravar(chaveCache, resultado);
      }
      if (pedido !== webPedido) return;
      desenharWeb({ cadastro, eans, eanPrincipal, descricao, resultado, doCache });
    } catch (erro) {
      if (pedido !== webPedido) return;
      webConteudo.innerHTML =
        `<span style="color:#b3261e">Pesquisa Web: ${ui.esc(erro.message || erro)}</span>`;
    }
  }

  function desenharWeb({ cadastro, eans, eanPrincipal, descricao, resultado, doCache }) {
    const { achado, candidatos, ofertas, observados } = resultado;
    const produtoWeb = achado?.produto || null;
    const nomeWeb = produtoWeb?.product_name_pt || produtoWeb?.product_name
      || cadastro?.descricao || descricao || '';
    const statsOfertas = webEstatisticas(ofertas.map((o) => o.preco));
    const statsObservados = webEstatisticas(observados.map((o) => o.preco));
    const melhorGeral = [statsOfertas?.melhor, statsObservados?.melhor]
      .filter((v) => v > 0).sort((a, b) => a - b)[0] || null;
    const medioMercado = statsOfertas?.medio || statsObservados?.medio || null;

    const imagens = [];
    const imgWeb = webUrlSegura(produtoWeb?.image_front_url || produtoWeb?.image_url);
    if (imgWeb) imagens.push({ url: imgWeb, fonte: achado.base.nome });
    for (const url of cadastro?.imagens || []) {
      if (!imagens.some((i) => i.url === url)) imagens.push({ url, fonte: 'Cadastro' });
    }
    const imgOferta = ofertas.find((o) => o.imagem)?.imagem;
    if (!imagens.length && imgOferta) {
      imagens.push({ url: imgOferta, fonte: 'Mercado Livre' });
    }

    const card = (rotulo, valor, fundo = '#f1f5f9') => `
      <div style="flex:1;min-width:150px;background:${fundo};border-radius:6px;
                  padding:10px 12px">
        <div class="sub" style="font-size:11px;font-weight:700;letter-spacing:.03em">${rotulo}</div>
        <div style="font-size:19px;font-weight:800;color:#111827">${valor}</div>
      </div>`;
    const nosso = webProduto || {};
    const difOnline = nosso.precoOnline > 0 && medioMercado
      ? ((nosso.precoOnline - medioMercado) / medioMercado) * 100 : null;
    const margemMedio = nosso.custoAtual > 0 && medioMercado
      ? ((medioMercado - nosso.custoAtual) / medioMercado) * 100 : null;

    const info = (rotulo, valor) => (valor
      ? `<div><div class="sub">${rotulo}</div><b>${ui.esc(valor)}</b></div>` : '');
    const nutr = produtoWeb?.nutriments || {};
    const nutriLinhas = [
      ['Energia (kcal/100g)', nutr['energy-kcal_100g']],
      ['Proteínas (g/100g)', nutr.proteins_100g],
      ['Carboidratos (g/100g)', nutr.carbohydrates_100g],
      ['Açúcares (g/100g)', nutr.sugars_100g],
      ['Gorduras (g/100g)', nutr.fat_100g],
      ['Gorduras saturadas (g/100g)', nutr['saturated-fat_100g']],
      ['Fibras (g/100g)', nutr.fiber_100g],
      ['Sal (g/100g)', nutr.salt_100g],
    ].filter(([, v]) => v !== undefined && v !== null && v !== '');

    const termoLink = eanPrincipal || descricao;
    const q = encodeURIComponent(termoLink);
    const links = [
      eanPrincipal && achado
        ? [`${achado.base.nome}`, `${achado.base.pagina}${encodeURIComponent(eanPrincipal)}`] : null,
      eanPrincipal
        ? ['Cosmos (NCM/CEST)', `https://cosmos.bluesoft.com.br/produtos/${encodeURIComponent(eanPrincipal)}`] : null,
      ['Google Shopping', `https://www.google.com/search?tbm=shop&q=${q}`],
      ['Google Imagens', `https://www.google.com/search?tbm=isch&q=${q}`],
      ['Mercado Livre', `https://lista.mercadolivre.com.br/${encodeURIComponent(termoLink.replace(/\s+/g, '-'))}`],
      ['Buscapé', `https://www.buscape.com.br/search?q=${q}`],
      ['Zoom', `https://www.zoom.com.br/search?q=${q}`],
    ].filter(Boolean);

    webConteudo.classList.remove('sub');
    webConteudo.innerHTML = `
      <div style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start">
        <div style="flex:0 0 240px;text-align:center">
          ${imagens.length
            ? `<img id="web-imagem" src="${ui.esc(imagens[0].url)}" alt="${ui.esc(nomeWeb)}"
                 style="max-width:240px;max-height:240px;object-fit:contain;
                        border:1px solid #e5e7eb;border-radius:8px;background:#fff"
                 onerror="this.style.display='none'">
               <div class="sub" id="web-imagem-fonte">Imagem: ${ui.esc(imagens[0].fonte)}</div>
               ${imagens.length > 1 ? `<div style="display:flex;gap:6px;justify-content:center;margin-top:6px">
                 ${imagens.map((i) => `<img src="${ui.esc(i.url)}" data-web-thumb="${ui.esc(i.url)}"
                    data-web-fonte="${ui.esc(i.fonte)}" title="${ui.esc(i.fonte)}"
                    style="width:48px;height:48px;object-fit:contain;cursor:pointer;
                           border:1px solid #e5e7eb;border-radius:6px;background:#fff"
                    onerror="this.style.display='none'">`).join('')}</div>` : ''}`
            : `<div class="sub" style="border:1px dashed #d1d5db;border-radius:8px;
                    padding:36px 10px">Sem imagem nas fontes consultadas</div>`}
        </div>
        <div style="flex:1;min-width:300px">
          <div style="font-size:18px;font-weight:800;color:#111827">
            ${nosso.sku ? `${ui.esc(nosso.sku)} — ` : ''}${ui.esc(nomeWeb || 'Produto')}</div>
          <div class="sub" style="margin:4px 0 10px">
            ${cadastro?.descricao && cadastro.descricao !== nomeWeb
              ? `Cadastro: ${ui.esc(cadastro.descricao)} · ` : ''}
            ${eanPrincipal ? `EAN ${ui.esc(eanPrincipal)}` : 'Sem EAN no cadastro — pesquisa pela descrição'}
            ${eans.length > 1 ? ` · outros EANs: ${eans.slice(1).map((e) =>
              `<button type="button" class="botao-pequeno" data-web-ean="${ui.esc(e)}">${ui.esc(e)}</button>`).join(' ')}` : ''}
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">
            ${nosso.custoAtual > 0 ? card('NOSSO CUSTO ATUAL', moeda(nosso.custoAtual)) : ''}
            ${nosso.precoOnline > 0 ? card('NOSSO PREÇO ON-LINE', moeda(nosso.precoOnline)) : ''}
            ${nosso.novoPreco > 0 ? card('NOVO PREÇO SUGERIDO', moeda(nosso.novoPreco), '#fef3c7') : ''}
            ${melhorGeral ? card('MELHOR PREÇO NA WEB', moeda(melhorGeral), '#dcfce7') : ''}
            ${medioMercado ? card('PREÇO MÉDIO DE MERCADO', moeda(medioMercado), '#dbeafe') : ''}
            ${statsOfertas ? card('MEDIANA (MERCADO LIVRE)', moeda(statsOfertas.mediana)) : ''}
          </div>
          ${difOnline !== null || margemMedio !== null ? `<p class="sub" style="margin:0 0 10px">
            ${difOnline !== null ? `Nosso preço on-line está <b>${Math.abs(difOnline).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% ${difOnline >= 0 ? 'acima' : 'abaixo'}</b> do preço médio de mercado.` : ''}
            ${margemMedio !== null ? ` Vendendo pelo preço médio, a margem sobre o custo atual seria <b>${margemMedio.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%</b>.` : ''}
          </p>` : ''}
          <div style="display:flex;flex-wrap:wrap;gap:18px">
            ${info('Marca (Web)', produtoWeb?.brands)}
            ${info('Marca (cadastro)', cadastro?.marca_fabricante)}
            ${info('Quantidade', produtoWeb?.quantity)}
            ${info('Unidade (cadastro)', cadastro?.unidade)}
            ${info('Qtd. por embalagem', cadastro?.quantidade_por_embalagem)}
            ${info('Categorias', produtoWeb?.categories)}
            ${info('NCM (cadastro)', cadastro?.ncm_codigo)}
            ${info('CEST (cadastro)', cadastro?.cest_codigo)}
            ${info('Nutri-Score', produtoWeb?.nutriscore_grade
              ? String(produtoWeb.nutriscore_grade).toUpperCase() : '')}
            ${info('NOVA', produtoWeb?.nova_group)}
            ${info('Eco-Score', produtoWeb?.ecoscore_grade
              ? String(produtoWeb.ecoscore_grade).toUpperCase() : '')}
            ${info('Embalagem', produtoWeb?.packaging)}
            ${info('Países de venda', produtoWeb?.countries)}
            ${info('Fabricação', produtoWeb?.manufacturing_places)}
            ${info('Cód. embalador', produtoWeb?.emb_codes)}
          </div>
          ${produtoWeb?.ingredients_text_pt || produtoWeb?.ingredients_text
            ? `<p style="margin:12px 0 0"><span class="sub">Ingredientes:</span>
               ${ui.esc(produtoWeb.ingredients_text_pt || produtoWeb.ingredients_text)}</p>` : ''}
          ${produtoWeb?.allergens
            ? `<p style="margin:6px 0 0"><span class="sub">Alérgenos:</span>
               ${ui.esc(String(produtoWeb.allergens).replace(/en:/g, ''))}</p>` : ''}
          ${nutriLinhas.length ? `<div class="tabela-rolagem" style="margin-top:12px">
            <table class="tabela"><thead><tr><th>Informação nutricional</th>
            <th class="num">Por 100g</th></tr></thead><tbody>
            ${nutriLinhas.map(([rotulo, v]) => `<tr><td>${ui.esc(rotulo)}</td>
              <td class="num">${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}</td></tr>`).join('')}
            </tbody></table></div>` : ''}
          ${!produtoWeb ? `<p class="sub" style="margin:12px 0 0">
            ${eanPrincipal
              ? 'EAN não encontrado no Open Food Facts / Beauty / Products / Pet Food Facts.'
              : 'Sem EAN, a imagem e as informações vêm dos candidatos abaixo, quando houver.'}
            Veja também nos links ao final.</p>` : ''}
        </div>
      </div>

      ${candidatos.length ? `<h3 style="margin:20px 0 8px">Produtos parecidos no Open Food Facts</h3>
        <div style="display:flex;gap:12px;flex-wrap:wrap">
          ${candidatos.map((c) => `<button type="button" data-web-ean="${ui.esc(c.code)}"
              style="width:170px;text-align:left;background:#fff;border:1px solid #e5e7eb;
                     border-radius:8px;padding:10px;cursor:pointer">
            ${webUrlSegura(c.image_front_small_url)
              ? `<img src="${ui.esc(webUrlSegura(c.image_front_small_url))}" alt=""
                   style="width:100%;height:90px;object-fit:contain" onerror="this.style.display='none'">` : ''}
            <div style="font-weight:700;font-size:13px;color:#111827">${ui.esc(c.product_name || c.code)}</div>
            <div class="sub">${ui.esc([c.brands, c.quantity].filter(Boolean).join(' · '))}<br>EAN ${ui.esc(c.code)}</div>
          </button>`).join('')}
        </div>` : ''}

      <h3 style="margin:20px 0 8px">Preços na Web</h3>
      ${statsOfertas ? `<p class="sub" style="margin:0 0 8px">
        Mercado Livre: <b>${statsOfertas.quantidade} oferta(s)</b> · melhor
        <b>${moeda(statsOfertas.melhor)}</b> · médio <b>${moeda(statsOfertas.medio)}</b>
        (${statsOfertas.medioQuantidade} oferta(s), sem extremos) · mediana
        ${moeda(statsOfertas.mediana)} · maior ${moeda(statsOfertas.maior)}.
        Confira embalagem/quantidade e frete em cada anúncio.</p>
        <div class="tabela-rolagem"><table class="tabela">
          <thead><tr><th class="num">Preço</th><th>Anúncio</th><th>Vendedor</th>
          <th>Frete</th><th class="num">Vendidos</th></tr></thead>
          <tbody>${ofertas.slice(0, 10).map((o) => `<tr>
            <td class="num forte">${moeda(o.preco)}${o.precoOriginal > o.preco
              ? `<br><span class="sub" style="text-decoration:line-through">${moeda(o.precoOriginal)}</span>` : ''}</td>
            <td>${o.link ? `<a href="${ui.esc(o.link)}" target="_blank" rel="noopener">${ui.esc(o.titulo)}</a>`
              : ui.esc(o.titulo)}${o.condicao === 'usado' ? ' <span class="sub">(usado)</span>' : ''}</td>
            <td>${ui.esc(o.vendedor || '—')}</td>
            <td>${o.freteGratis ? 'Grátis' : '—'}</td>
            <td class="num">${o.vendidos || '—'}</td></tr>`).join('')}
          </tbody></table></div>`
        : `<p class="sub" style="margin:0 0 8px">Nenhuma oferta do Mercado Livre
           para “${ui.esc(termoLink)}”.${resultado.erroOfertas
             ? ` (${ui.esc(resultado.erroOfertas)})` : ''}</p>`}
      ${statsObservados ? `<p class="sub" style="margin:12px 0 8px">
        Open Prices (preços observados em lojas): <b>${statsObservados.quantidade} registro(s)</b>
        · melhor <b>${moeda(statsObservados.melhor)}</b> · médio
        <b>${moeda(statsObservados.medio)}</b> · mediana ${moeda(statsObservados.mediana)}.</p>
        <div class="tabela-rolagem"><table class="tabela">
          <thead><tr><th class="num">Preço</th><th>Data</th><th>Local</th></tr></thead>
          <tbody>${observados.slice(0, 10).map((o) => `<tr>
            <td class="num forte">${moeda(o.preco)}</td>
            <td>${o.data ? dataBR(o.data) : '—'}</td>
            <td>${ui.esc([o.local, o.cidade].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}
          </tbody></table></div>` : ''}
      ${!statsOfertas && !statsObservados ? `<p class="sub">
        Sem preço nas fontes automáticas — use os links abaixo para comparar
        no Google Shopping, Buscapé e Zoom.</p>` : ''}

      <h3 style="margin:20px 0 8px">Pesquisar também em</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${links.map(([rotulo, url]) => `<a class="botao-pequeno" style="text-decoration:none"
          href="${ui.esc(url)}" target="_blank" rel="noopener">${ui.esc(rotulo)}</a>`).join('')}
      </div>
      <p class="sub" style="margin-top:14px">Fontes públicas sem chave: Open Food
        Facts e irmãos (imagem/informações), Mercado Livre e Open Prices
        (preços). Consultado em ${new Date(resultado.consultadoEm).toLocaleString('pt-BR')}${doCache ? ' (cache de até 12h — botão Atualizar refaz)' : ''}.
        Preço de mercado é referência de anúncio/loja: confirme embalagem,
        quantidade e frete antes de precificar.</p>`;

    for (const b of webConteudo.querySelectorAll('[data-web-ean]')) {
      b.addEventListener('click', () => {
        webCampoEan.value = b.dataset.webEan;
        pesquisarWeb({ ean: b.dataset.webEan, descricao, doCadastro: false });
      });
    }
    for (const img of webConteudo.querySelectorAll('[data-web-thumb]')) {
      img.addEventListener('click', () => {
        const principal = webConteudo.querySelector('#web-imagem');
        const fonte = webConteudo.querySelector('#web-imagem-fonte');
        if (principal) { principal.src = img.dataset.webThumb; principal.style.display = ''; }
        if (fonte) fonte.textContent = `Imagem: ${img.dataset.webFonte}`;
      });
    }
  }

  // ------------------------------------------- aba Histórico de Custos
  const historicoConteudo = raiz.querySelector('#historico-conteudo');
  const historicoResumo = raiz.querySelector('#historico-resumo');
  const nomeLoja = new Map(lojas.map((l) => [l.id, l.nome]));
  let historicoSku = '';
  let historicoProduto = null;
  let historicoLinhas = [];
  let historicoTemMais = false;

  function desenharHistorico() {
    historicoResumo.textContent =
      `${ui.num(historicoLinhas.length, 0)} entrada(s) carregada(s)${historicoTemMais ? ' — há mais' : ''}`;
    const ean = historicoProduto?.ean || '—';
    const unidade = (historicoProduto?.unidade || '—').toUpperCase();
    historicoConteudo.classList.remove('sub');
    historicoConteudo.innerHTML = `
      <div class="tabela-rolagem"><table class="tabela">
        <thead><tr>
          <th>SKU</th><th>EAN</th><th>Descrição</th><th>Un.</th><th>Loja</th>
          <th class="num">Valor Custo</th><th>Data Entrada</th><th>Nº NF</th>
          <th>Série NF</th><th>Cód. Fornec.</th><th>Descrição Fornecedor</th>
          <th>Embal. Entrada</th><th class="num">Qtd NF Entrada</th>
        </tr></thead>
        <tbody>
          ${historicoLinhas.map((l) => `<tr>
            <td>${ui.esc(l.sku)}</td>
            <td>${ui.esc(ean)}</td>
            <td>${ui.esc(l.descricao || '—')}</td>
            <td>${ui.esc(unidade)}</td>
            <td>${ui.esc((nomeLoja.get(l.loja_id) || l.loja || '').replace(/^LOJA\s*/i, '') || '—')}</td>
            <td class="num">${ui.num(l.custo_atual, 2)}</td>
            <td>${ui.dataBR(l.data)}</td>
            <td>${ui.esc(l.numero_nf || '—')}</td>
            <td>${ui.esc(l.serie_nf || '—')}</td>
            <td>${ui.esc(l.cod_fornecedor || '—')}</td>
            <td>${ui.esc(l.fornecedor || '—')}</td>
            <td>${ui.esc(l.embal_entrada || '—')}</td>
            <td class="num">${l.qtd_nf_entrada == null ? '—' : ui.num(l.qtd_nf_entrada, 3)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      ${historicoTemMais ? `<div style="margin-top:12px">
        <button type="button" class="botao-pequeno" id="historico-mais">
          Carregar mais (${ui.num(historicoLinhas.length, 0)} carregadas)</button></div>` : ''}`;
    historicoConteudo.querySelector('#historico-mais')
      ?.addEventListener('click', () => carregarHistorico(false));
  }

  async function carregarHistorico(reiniciar) {
    if (reiniciar) historicoLinhas = [];
    const TAMANHO = 100;
    const { data, error } = await sb.from('preco_analises')
      .select('id, data, loja, loja_id, sku, descricao, custo_atual, numero_nf, '
        + 'serie_nf, cod_fornecedor, fornecedor, embal_entrada, qtd_nf_entrada')
      .eq('sku', historicoSku)
      .order('data', { ascending: false })
      .order('id', { ascending: false })
      .range(historicoLinhas.length, historicoLinhas.length + TAMANHO);
    if (error) throw error;
    historicoTemMais = (data || []).length > TAMANHO;
    historicoLinhas = historicoLinhas.concat((data || []).slice(0, TAMANHO));
    desenharHistorico();
  }

  // ------------------------------------------- aba Cadastro
  // Mesmos dados da aba Cadastro de Produtos por Estabelecimento: uma linha
  // por loja (Loja | Preço de Custo = custo_atual mais recente | Preço On-Line
  // | % Marckup Cadastro | % Margem Praticada),
  // valores da análise mais recente do produto em cada loja; só a loja da
  // linha clicada fica editável.
  const cadastroConteudo = raiz.querySelector('#cadastro-conteudo');
  const cadastroResumo = raiz.querySelector('#cadastro-resumo');


  // ------------------------------------------- aba CCG
  // CCG = Cadastro Centralizado de GTIN (SVRS/GS1), BT 2017.003 v2.10
  // + NT 2022.001 (consulta GTIN). A consulta oficial do contribuinte é
  // o Web Service SOAP https://dfe-servico.svrs.rs.gov.br/ws/
  // ccgConsGTIN/ccgConsGTIN.asmx, com autenticação mútua TLS 1.2 e
  // certificado digital ICP-Brasil (A1) do emitente de NF-e/NFC-e.
  // O navegador NÃO consegue usar o .pfx da loja: não há API de mTLS
  // com arquivo/senha em página web e o serviço não libera CORS.
  // Por isso a consulta precisa de um backend (ex.: Supabase Edge
  // Function) que guarde o certificado A1 + senha como segredo e faça
  // a chamada SOAP; esta aba já está pronta para consumir esse
  // backend: POST { gtin, cnpj } -> JSON com os campos do retorno
  // (cStat, xMotivo, GTIN, tpGTIN, marca, xProd, tpProd, prefixGS1,
  // prefixEmp, CNPJ/CPF, imgURL, xOrigem, xDestino, NCM, CEST[],
  // sitGTIN, dSit, GPC{cSeg,cFam,cClas,cBrick}, gPack/gKit, pesoB,
  // unidPesoB, pesoL, unidPesoL, indNaoAutoriza).
  // URL do backend: localStorage 'ccg-endpoint' (configurável na aba).
  // Sem backend, a aba mostra os dados básicos do cadastro, o XML da
  // consulta pronto e o link da consulta pública da SVRS.
  const ccgConteudo = raiz.querySelector('#ccg-conteudo');
  const ccgResumo = raiz.querySelector('#ccg-resumo');
  const ccgCampoGtin = raiz.querySelector('#ccg-gtin');
  const ccgSelLoja = raiz.querySelector('#ccg-loja');
  let ccgProduto = null; // {sku, produtoId, descricao, lojaId}
  let ccgPendente = false;
  let ccgPedido = 0;
  let ccgLojasCert = null; // arm_lojas: nome/cnpj/tipo/validade do cert.

  function mostrarCcgProduto(tr) {
    ccgProduto = {
      sku: tr.dataset.sku || '',
      produtoId: tr.dataset.produto || '',
      descricao: tr.dataset.descricao || '',
      lojaId: tr.dataset.loja || '',
    };
    ccgPendente = true;
    ccgResumo.textContent = `${ccgProduto.sku} — ${ccgProduto.descricao}`;
    ccgCampoGtin.value = '';
    if (!painelCcg.classList.contains('oculto')) carregarCcgSePendente();
  }

  function carregarCcgSePendente() {
    if (!ccgPendente) return;
    ccgPendente = false;
    carregarCcg();
  }

  raiz.querySelector('#ccg-consultar').addEventListener('click', () => {
    ccgPendente = false;
    carregarCcg(true);
  });
  ccgCampoGtin.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') raiz.querySelector('#ccg-consultar').click();
  });

  const ccgEsc = (v) => ui.esc(v == null || v === '' ? '—' : String(v));
  const ccgDigitos = (v) => String(v || '').replace(/\D/g, '');
  function ccgDigitoValido(gtin) {
    const d = ccgDigitos(gtin);
    if (![8, 12, 13, 14].includes(d.length) || /^0+$/.test(d)) return false;
    let soma = 0;
    for (let i = 0; i < d.length - 1; i++) {
      const pos = d.length - 1 - i; // distância do dígito verificador
      soma += Number(d[i]) * (pos % 2 === 1 ? 3 : 1);
    }
    return (10 - (soma % 10)) % 10 === Number(d[d.length - 1]);
  }
  const ccgSituacao = (v) => ({ 0: '0 — Inválido (desativado)',
    1: '1 — Válido', 9: '9 — Exclusão lógica' }[v] || ccgEsc(v));
  const ccgCStat = {
    9490: 'Consulta realizada com sucesso',
    9491: 'GTIN com dígito verificador inválido',
    9492: 'GTIN não possui prefixo 789 ou 790 (Brasil)',
    9493: 'CNPJ/CPF do certificado não é emitente de NF-e ou NFC-e',
    9494: 'GTIN inexistente no CCG',
    9495: 'GTIN existe no CCG com situação inválida — dono da marca deve falar com a GS1',
    9496: 'GTIN existe no CCG, mas o dono da marca não autorizou a publicação',
    9497: 'GTIN existe no CCG com NCM não informado',
    9498: 'GTIN existe no CCG com NCM inválido',
  };

  async function ccgCarregarLojasCert() {
    if (ccgLojasCert) return ccgLojasCert;
    const { data } = await sb.from('arm_lojas')
      .select('id, nome, cnpj_cpf, tipo_certificado, certificado_validade, certificado_enviado_em')
      .order('nome');
    ccgLojasCert = data || [];
    ccgSelLoja.innerHTML = ccgLojasCert.map((l) =>
      `<option value="${ui.esc(l.id)}">${ui.esc(l.nome)} — certificado ${
        l.certificado_enviado_em ? `${ui.esc(l.tipo_certificado || 'A1')} válido até ${
          ui.esc(String(l.certificado_validade || '').slice(0, 10).split('-').reverse().join('/'))}`
        : 'não cadastrado'}</option>`).join('');
    const comCert = ccgLojasCert.find((l) => l.certificado_enviado_em);
    if (ccgProduto?.lojaId
        && ccgLojasCert.some((l) => l.id === ccgProduto.lojaId
          && l.certificado_enviado_em)) {
      ccgSelLoja.value = ccgProduto.lojaId;
    } else if (comCert) {
      ccgSelLoja.value = comCert.id;
    }
    return ccgLojasCert;
  }

  function ccgXmlConsulta(gtin, cnpj) {
    const g = ccgDigitos(gtin).padStart(14, '0');
    return `<consGTIN xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">`
      + `<tpAmb>1</tpAmb><verAplic>JMarySystems</verAplic>`
      + (cnpj ? `<CNPJ>${ccgDigitos(cnpj)}</CNPJ>` : '')
      + `<GTIN>${g}</GTIN></consGTIN>`;
  }

  async function carregarCcg(consultar = false) {
    const pedido = ++ccgPedido;
    const gtinDigitado = ccgDigitos(ccgCampoGtin.value);
    ccgConteudo.classList.add('sub');
    ccgConteudo.innerHTML = 'Carregando dados básicos do produto…';
    try {
      const lojasCert = await ccgCarregarLojasCert();
      // Dados básicos do nosso cadastro (produto clicado).
      let cadastro = null;
      let eans = [];
      let vinculos = [];
      let nomesCat = {};
      if (ccgProduto && (ccgProduto.produtoId || ccgProduto.sku)) {
        let q = sb.from('produtos').select(
          'id, sku, descricao, descricao_reduzida, ean, unidade, '
          + 'unidade_medida, marca_fabricante, ncm_codigo, cest_codigo, '
          + 'quantidade_por_embalagem, categoria_id, subcategoria_id, '
          + 'familia_id, ativo, origem');
        q = ccgProduto.produtoId
          ? q.eq('id', ccgProduto.produtoId) : q.eq('sku', ccgProduto.sku);
        const { data } = await q.maybeSingle();
        cadastro = data || null;
      }
      if (cadastro?.id) {
        const nomeDe = async (tabela, id) => {
          if (!id) return '—';
          const { data } = await sb.from(tabela).select('descricao')
            .eq('id', id).maybeSingle();
          return data?.descricao || '—';
        };
        const [sec, vinc, categoria, subcategoria, familia] = await Promise.all([
          sb.from('produto_eans').select('ean, principal')
            .eq('produto_id', cadastro.id)
            .order('principal', { ascending: false }).order('ean'),
          sb.from('produto_por_estabelecimento')
            .select('loja_id, estoque, preco_online, custo_reposicao, custo_ultima_compra')
            .eq('produto_id', cadastro.id),
          nomeDe('arm_categorias', cadastro.categoria_id),
          nomeDe('arm_subcategorias', cadastro.subcategoria_id),
          nomeDe('arm_familias', cadastro.familia_id),
        ]);
        vinculos = vinc.data || [];
        nomesCat = { categoria, subcategoria, familia };
        const lista = [];
        const principal = ccgDigitos(cadastro.ean);
        if (principal) lista.push(principal);
        for (const s of sec.data || []) {
          const d = ccgDigitos(s.ean);
          if (d && !lista.includes(d)) lista.push(d);
        }
        eans = lista;
      }
      const gtin = gtinDigitado || eans[0] || '';
      if (gtin && !ccgCampoGtin.value) ccgCampoGtin.value = gtin;
      const lojaSel = lojasCert.find((l) => l.id === ccgSelLoja.value)
        || lojasCert[0] || null;

      // Consulta ao CCG pelo backend configurado (se existir).
      const endpoint = (localStorage.getItem('ccg-endpoint') || '').trim();
      let retorno = null;
      let erroConsulta = '';
      if (consultar && gtin && !endpoint) {
        // Via GitHub Actions (igual obtenção XML/relatório): dispara o
        // workflow ccg-consulta.yml, que usa o certificado A1 guardado
        // nos Secrets do repo e grava ccg-resultados/<gtin>.json.
        // Exige token (config_publicacao) com Actions:write + Contents:read
        // no repo Baixar-XML (mesma comunicação/certificado do XML); sem isso o dispatch falha.
        try {
          const { data: cfg } = await sb.from('config_publicacao')
            .select('github_token').eq('id', 1).maybeSingle();
          if (!cfg?.github_token) throw new Error('Token GitHub não configurado (config_publicacao)');
          const gh = { Authorization: `Bearer ${cfg.github_token}`,
            Accept: 'application/vnd.github+json' };
          const repo = 'https://api.github.com/repos/jmarysystems/Baixar-XML';
          const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          ccgConteudo.innerHTML = 'Consulta CCG enviada ao GitHub Actions… aguardando (pode levar 1–2 min).';
          const disp = await fetch(`${repo}/actions/workflows/ccg-consulta.yml/dispatches`, {
            method: 'POST', headers: gh,
            body: JSON.stringify({ ref: 'main', inputs: { gtin,
              cnpj: ccgDigitos(lojaSel?.cnpj_cpf), loja_id: lojaSel?.id || '', request_id: requestId } }) });
          if (!disp.ok) throw new Error(`GitHub dispatch HTTP ${disp.status} — token sem permissão Actions no repo ou workflow/secrets ainda não publicados`);
          for (let i = 0; i < 36 && pedido === ccgPedido; i++) {
            await new Promise((r) => setTimeout(r, 5000));
            const r = await fetch(`${repo}/contents/ccg-resultados/${gtin}.json?ref=main&t=${Date.now()}`, { headers: gh });
            if (!r.ok) continue;
            const dados = JSON.parse(decodeURIComponent(escape(atob((await r.json()).content.replace(/\n/g, '')))));
            if (dados.request_id === requestId) { retorno = dados; break; }
          }
          if (!retorno) throw new Error('Tempo esgotado aguardando o GitHub Actions — confira a aba Actions do repo (workflow ccg-consulta.yml no repo Baixar-XML)');
        } catch (e) { erroConsulta = e.message || String(e); }
      } else if (consultar && gtin && endpoint) {
        try {
          const resp = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gtin, cnpj: lojaSel?.cnpj_cpf || '' }),
          });
          const dados = await resp.json().catch(() => null);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          retorno = dados?.retorno || dados;
        } catch (e) {
          erroConsulta = e.message || String(e);
        }
      }
      if (pedido !== ccgPedido) return;
      desenharCcg({ cadastro, eans, gtin, vinculos, nomesCat, lojaSel,
        lojasCert, endpoint, retorno, erroConsulta, consultar });
    } catch (erro) {
      if (pedido !== ccgPedido) return;
      ccgConteudo.innerHTML =
        `<span style="color:#b3261e">CCG: ${ui.esc(erro.message || erro)}</span>`;
    }
  }

  function desenharCcg({ cadastro, eans, gtin, vinculos, nomesCat, lojaSel,
    endpoint, retorno, erroConsulta, consultar }) {
    const campo = (rotulo, valor) => `
      <div><div class="sub">${ui.esc(rotulo)}</div><b>${ccgEsc(valor)}</b></div>`;
    const grade = (itens) => `<div style="display:flex;flex-wrap:wrap;gap:18px 30px;align-items:flex-start">${itens.join('')}</div>`;
    const divergencia = (rotulo, nosso, ccg) => {
      if (!retorno || ccg == null || ccg === '') return '';
      const igual = String(nosso ?? '').trim().toUpperCase()
        === String(ccg).trim().toUpperCase();
      return `<div style="margin-top:4px;color:${igual ? '#15803d' : '#b45309'}">
        ${igual ? '✓' : '⚠'} ${ui.esc(rotulo)}: nosso cadastro “${ccgEsc(nosso)}”
        × CCG “${ccgEsc(ccg)}”</div>`;
    };

    const basicos = cadastro ? `
      <h3 style="margin:4px 0 10px">Dados básicos do produto (nosso cadastro)</h3>
      ${grade([
        campo('SKU', cadastro.sku),
        campo('Descrição', cadastro.descricao),
        campo('EAN principal', cadastro.ean),
        campo('Outros EANs', eans.slice(1).join(', ') || '—'),
        campo('Unidade', cadastro.unidade),
        campo('Marca/Fabricante', cadastro.marca_fabricante),
        campo('NCM', cadastro.ncm_codigo),
        campo('CEST', cadastro.cest_codigo),
        campo('Qtd. por embalagem', cadastro.quantidade_por_embalagem),
        campo('Categoria', nomesCat.categoria),
        campo('Subcategoria', nomesCat.subcategoria),
        campo('Família', nomesCat.familia),
        campo('Ativo', cadastro.ativo === false ? 'Não' : 'Sim'),
      ])}
      ${vinculos.length ? `<div style="margin-top:12px">${grade(vinculos.map((v) => {
        const loja = lojas.find((l) => l.id === v.loja_id);
        return campo(loja ? loja.nome : 'Loja',
          `estoque ${v.estoque ?? '—'} · on-line ${v.preco_online == null ? '—' : moeda(v.preco_online)}`
          + ` · custo reposição ${v.custo_reposicao == null ? '—' : moeda(v.custo_reposicao)}`
          + ` · última compra ${v.custo_ultima_compra == null ? '—' : moeda(v.custo_ultima_compra)}`);
      }))}</div>` : ''}`
      : '<p>Produto não localizado no cadastro — informe o GTIN acima e consulte.</p>';

    let consultaHtml = '';
    if (!gtin) {
      consultaHtml = '<p style="color:#b45309">Este produto não tem EAN/GTIN no cadastro. '
        + 'Informe o GTIN acima para consultar o CCG.</p>';
    } else if (!ccgDigitoValido(gtin)) {
      consultaHtml = `<p style="color:#b3261e">GTIN ${ui.esc(gtin)} com dígito verificador `
        + 'inválido (cStat 9491) — confira o código antes de consultar.</p>';
    } else if (!/^(789|790)/.test(gtin.padStart(14, '0').slice(1, 4))
        && !/^(789|790)/.test(gtin)) {
      consultaHtml = `<p style="color:#b45309">GTIN ${ui.esc(gtin)} sem prefixo 789/790 `
        + '(cStat 9492): o CCG só tem GTIN brasileiro.</p>';
    }
    if (retorno) {
      const r = retorno;
      const cests = [].concat(r.CEST || []).filter(Boolean).join(', ');
      consultaHtml += `
        <h3 style="margin:16px 0 10px">Dados retornados pelo CCG</h3>
        ${grade([
          campo('cStat', `${r.cStat ?? '—'} — ${r.xMotivo || ccgCStat[r.cStat] || ''}`),
          campo('GTIN', r.GTIN), campo('Tipo GTIN', r.tpGTIN),
          campo('Marca', r.marca), campo('Descrição (xProd)', r.xProd),
          campo('Tipo de produto', r.tpProd),
          campo('Prefixo GS1', r.prefixGS1), campo('Prefixo empresa', r.prefixEmp),
          campo('Dono da marca (CNPJ/CPF)', r.CNPJ || r.CPF),
          campo('País de origem', r.xOrigem), campo('Mercado de destino', r.xDestino),
          campo('NCM', r.NCM), campo('CEST', cests),
          campo('Situação do GTIN', ccgSituacao(r.sitGTIN)),
          campo('Data da situação', r.dSit),
          campo('GPC segmento/família/classe/brick',
            r.GPC ? [r.GPC.cSeg, r.GPC.cFam, r.GPC.cClas, r.GPC.cBrick].join(' / ') : '—'),
          campo('GTIN contido (pack)', r.gPack
            ? `${r.gPack.subGTIN} × ${r.gPack.qItensSubGTIN}` : '—'),
          campo('Peso bruto', r.pesoB ? `${r.pesoB} ${r.unidPesoB || ''}` : '—'),
          campo('Peso líquido', r.pesoL ? `${r.pesoL} ${r.unidPesoL || ''}` : '—'),
          campo('Não autoriza consulta pública', r.indNaoAutoriza),
        ])}
        ${r.imgURL ? `<div style="margin-top:10px"><img alt="Imagem do produto no CCG"
          src="${ui.esc(String(r.imgURL).replace(/^http:/i, 'https:'))}"
          style="max-width:220px;max-height:220px;border:1px solid #e5e7eb;border-radius:8px"></div>` : ''}
        ${divergencia('Descrição', cadastro?.descricao, r.xProd)}
        ${divergencia('Marca', cadastro?.marca_fabricante, r.marca)}
        ${divergencia('NCM', cadastro?.ncm_codigo, r.NCM)}
        ${divergencia('CEST', cadastro?.cest_codigo, cests)}`;
    } else if (gtin && ccgDigitoValido(gtin)) {
      consultaHtml += `
        <h3 style="margin:16px 0 10px">Consulta ao CCG</h3>
        ${erroConsulta ? `<p style="color:#b3261e">Falha na consulta: ${ui.esc(erroConsulta)}</p>` : ''}
        ${endpoint ? (consultar ? '' : '<p>Clique em <b>Consultar no CCG</b> para buscar os dados deste GTIN.</p>')
          : `<p>A consulta oficial (Web Service <b>ccgConsGTIN</b> da SVRS, NT 2022.001)
             roda no <b>GitHub Actions</b> do repo <b>Baixar-XML</b> (workflow ccg-consulta.yml), reutilizando a mesma comunicação do XML: certificado A1 da loja no bucket privado e senha no cofre — clique em
             <b>Consultar no CCG</b> e aguarde 1–2 min. ${lojaSel?.certificado_enviado_em
               ? `Certificado localizado: <b>${ui.esc(lojaSel.nome)}</b>, ${ui.esc(lojaSel.tipo_certificado || 'A1')},
                  válido até ${ui.esc(String(lojaSel.certificado_validade || '').slice(0, 10).split('-').reverse().join('/'))}
                  — clique em Consultar no CCG.`
               : 'Nenhuma loja tem certificado cadastrado na base.'}
             Enquanto isso, use a <b>Consulta pública SVRS</b> (botão acima) informando
             o GTIN <b>${ui.esc(gtin)}</b>.</p>
             <label class="campo" style="max-width:640px"><span>URL do backend de consulta CCG (quando existir)</span>
               <input type="url" id="ccg-endpoint" placeholder="https://…/functions/v1/ccg-consulta"
                 value="${ui.esc(endpoint)}"></label>
             <button type="button" class="botao-pequeno" id="ccg-salvar-endpoint"
               style="margin-top:8px">Salvar URL do backend</button>`}
        <p class="sub" style="margin-top:12px">XML da consulta (consGTIN) para este GTIN:</p>
        <pre style="background:#f1f5f9;border:1px solid #e5e7eb;border-radius:6px;
          padding:10px;overflow-x:auto;font-size:12px">${ui.esc(ccgXmlConsulta(gtin, lojaSel?.cnpj_cpf))}</pre>`;
    }

    ccgConteudo.classList.remove('sub');
    ccgConteudo.innerHTML = basicos + consultaHtml;
    ccgConteudo.querySelector('#ccg-salvar-endpoint')
      ?.addEventListener('click', () => {
        const url = ccgConteudo.querySelector('#ccg-endpoint').value.trim();
        if (url) localStorage.setItem('ccg-endpoint', url);
        else localStorage.removeItem('ccg-endpoint');
        carregarCcg(true);
      });
  }

  async function mostrarCadastro(tr) {
    const sku = tr.dataset.sku;
    const produtoId = tr.dataset.produto;
    const lojaClicada = tr.dataset.loja;
    const descricao = tr.dataset.descricao || '';
    if (!sku) return;

    cadastroResumo.textContent = `${sku} — ${descricao}`;
    cadastroConteudo.classList.add('sub');
    cadastroConteudo.innerHTML =
      `Consultando cadastro de <b>${ui.esc(sku)} — ${ui.esc(descricao)}</b>…`;

    try {
      let pid = produtoId;
      if (!pid) {
        const { data: produto } = await sb.from('produtos')
          .select('id').eq('sku', sku).maybeSingle();
        pid = produto?.id;
      }
      const { data: vinculos } = pid
        ? await sb.from('produto_por_estabelecimento')
          .select('id, loja_id, preco_online, estoque').eq('produto_id', pid)
        : { data: [] };
      const vinculoPorLoja = new Map((vinculos || []).map((v) => [v.loja_id, v]));

      const linhasCadastro = await Promise.all(lojas.map(async (loja) => {
        const { data } = await sb.from('preco_analises')
          .select('id, custo_atual, margem_lucro, margem_praticada, data, criado_em')
          .eq('loja_id', loja.id)
          .eq('sku', sku)
          .order('data', { ascending: false })
          .order('criado_em', { ascending: false })
          .limit(1)
          .maybeSingle();
        return { loja, linha: data || null, vinculo: vinculoPorLoja.get(loja.id) };
      }));

      const fmt = (v) => (v == null ? '—' : Number(v).toFixed(2).replace('.', ','));
      cadastroConteudo.classList.remove('sub');
      cadastroConteudo.innerHTML = `
        <div style="display:grid;grid-template-columns:1.2fr 1fr 1fr 1fr 1fr 1fr;gap:12px;
                    font-weight:600;margin-bottom:6px">
          <span>Loja</span><span>Estoque</span><span>Preço de Custo (R$)</span>
          <span>Preço On-Line (R$)</span>
          <span>% Marckup Cadastro</span><span>% Margem Praticada</span>
        </div>
        ${linhasCadastro.map(({ loja, linha, vinculo }) => {
          const selecionada = loja.id === lojaClicada;
          const estilo = 'background:#f1f5f9;font-weight:600';
          const estiloPreco = estilo;
          return `<div style="display:grid;grid-template-columns:1.2fr 1fr 1fr 1fr 1fr 1fr;
                      gap:12px;align-items:center;margin-bottom:8px">
            <span>${ui.esc(loja.nome)}${selecionada ? ' (selecionada)' : ''}</span>
            <input type="text" readonly
                   value="${vinculo?.estoque == null ? '—' : Number(vinculo.estoque).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}" style="${estilo}">
            <input type="text" readonly
                   value="${fmt(linha?.custo_atual)}" style="${estilo}">
            <input type="text" readonly
                   value="${fmt(vinculo?.preco_online)}" style="${estiloPreco}">
            <input type="text" readonly
                   value="${fmt(linha?.margem_lucro)}" style="${estilo}">
            <input type="text" readonly
                   value="${fmt(linha?.margem_praticada)}" style="${estilo}">
          </div>`;
        }).join('')}
        <p class="sub" style="margin-top:10px">Valores da linha mais recente da
          Análise de Preço de Venda para este produto em cada loja.</p>`;

    } catch (erro) {
      cadastroConteudo.innerHTML =
        `<span style="color:#b3261e">${ui.esc(erro.message)}</span>`;
    }
  }

  // Rodapé cinza abaixo da tabela (modelo do Cleilson, 19/12/2026):
  // últimos custos do produto clicado, do mais recente para o mais
  // antigo — data em cima, valor embaixo, loja pequena embaixo do valor.
  // Mesma fonte da aba Histórico de Custos: preco_analises por SKU,
  // todas as lojas.
  const rodapeCustos = raiz.querySelector('#historico-custos-conteudo');
  let rodapeCustosPedido = 0;

  async function mostrarHistoricoRodape(tr) {
    const sku = tr.dataset.sku;
    const descricao = tr.dataset.descricao || '';
    if (!sku || !rodapeCustos) return;
    const pedido = ++rodapeCustosPedido;
    rodapeCustos.classList.add('sub');
    rodapeCustos.innerHTML =
      `Consultando últimos custos de <b>${ui.esc(sku)} — ${ui.esc(descricao)}</b>…`;
    try {
      const { data, error } = await sb.from('preco_analises')
        .select('data, loja, custo_atual, numero_nf, cod_fornecedor, fornecedor')
        .eq('sku', sku)
        .order('data', { ascending: false })
        .order('id', { ascending: false })
        .limit(30);
      if (error) throw error;
      if (pedido !== rodapeCustosPedido) return;
      const linhas = data || [];
      rodapeCustos.classList.remove('sub');
      if (!linhas.length) {
        rodapeCustos.innerHTML =
          `<b>${ui.esc(sku)} — ${ui.esc(descricao)}</b> · nenhum custo encontrado.`;
        return;
      }
      rodapeCustos.innerHTML = `
        <div style="display:flex;gap:18px;align-items:flex-start">
          <div style="flex:0 0 auto;max-width:220px;font-size:11px;color:#374151">
            <b>${ui.esc(sku)}</b><br>${ui.esc(descricao)}</div>
          ${linhas.map((l) => `
            <div style="flex:0 0 auto;text-align:center"
                 title="${ui.esc(siglaLoja(l.loja))} · NF ${ui.esc(l.numero_nf || '—')} · ${
                   ui.esc(l.cod_fornecedor || '')} ${ui.esc(l.fornecedor || '')}">
              <div style="font-size:11px;color:#374151;white-space:nowrap">${dataBR(l.data)}</div>
              <div style="font-size:12px;font-weight:600;color:#111827;white-space:nowrap">${
                l.custo_atual == null ? '—'
                  : Number(l.custo_atual).toLocaleString('pt-BR',
                      { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
              <div style="font-size:10px;color:#6b7280">${ui.esc(siglaLoja(l.loja))}</div>
            </div>`).join('')}
        </div>`;
    } catch (erro) {
      if (pedido !== rodapeCustosPedido) return;
      rodapeCustos.innerHTML =
        `<span style="color:#b3261e">Últimos custos: ${ui.esc(erro.message)}</span>`;
    }
  }

  async function mostrarHistorico(tr) {
    const sku = tr.dataset.sku;
    const produtoId = tr.dataset.produto;
    const descricao = tr.dataset.descricao || '';
    if (!sku) return;

    historicoSku = sku;
    historicoProduto = null;
    historicoResumo.textContent = '';
    historicoConteudo.classList.add('sub');
    historicoConteudo.innerHTML =
      `Consultando histórico de custo de <b>${ui.esc(sku)} — ${ui.esc(descricao)}</b>…`;

    try {
      let q = sb.from('produtos').select('id, sku, descricao, ean, unidade');
      q = produtoId ? q.eq('id', produtoId) : q.eq('sku', sku);
      const { data: produto } = await q.maybeSingle();
      historicoProduto = produto;

      await carregarHistorico(true);
      if (!historicoLinhas.length) {
        historicoConteudo.classList.add('sub');
        historicoConteudo.innerHTML =
          `<b>${ui.esc(sku)} — ${ui.esc(descricao)}</b><br>Nenhuma entrada encontrada.`;
        historicoResumo.textContent = '0 entrada(s)';
      }
    } catch (erro) {
      historicoConteudo.innerHTML =
        `<span style="color:#b3261e">${ui.esc(erro.message)}</span>`;
    }
  }

  // ---------------------------------------------------------------- dados
  // O PostgREST devolve no máximo 1000 linhas por requisição: um
  // .limit(5000) sozinho só traz as 1000 mais recentes (um dia cheio) e o
  // filtro Data dos dias anteriores ficava vazio. Paginar com range().
  async function buscarAnalises(aplicar, maximo = Infinity) {
    const todas = [];
    for (let inicio = 0; todas.length < maximo; inicio += 1000) {
      const fim = Math.min(inicio + 999, maximo - 1);
      let q = sb.from('preco_analises').select('*')
        .order('data', { ascending: false })
        .order('id', { ascending: false })
        .range(inicio, fim);
      if (aplicar) q = aplicar(q);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      todas.push(...(data || []));
      if (!data || data.length < fim - inicio + 1) break;
    }
    return todas;
  }

  // Último dia com dados em preco_analises (uma linha só, barato).
  async function ultimoDiaComDados() {
    const { data, error } = await sb.from('preco_analises')
      .select('data')
      .order('data', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data?.data ? String(data.data).slice(0, 10) : '';
  }

  // A lista é sempre de um dia: o selecionado no filtro Data ou, ao
  // iniciar / sem dia selecionado, o último dia com dados (que também
  // preenche o campo, para ficar visível qual dia está listado).
  // Carrega TODOS os produtos do dia (buscarAnalises pagina de 1000
  // em 1000, sem teto); a exibição segue de 100 em 100.
  async function carregar() {
    if (!dataFiltro) {
      dataFiltro = await ultimoDiaComDados();
      campoData.value = dataFiltro;
    }
    linhas = dataFiltro
      ? await buscarAnalises((q) => q.eq('data', dataFiltro))
      : [];
    mapaDivergentes = null;
    await carregarReferencias();
    preencherFornecedores();
    preencherClassificacoes();
    desenhar();
  }

  // Troca de dia: buscar TODOS os produtos do dia no servidor e juntar
  // às linhas já carregadas (sem duplicar); dia já carregado só redesenha.
  async function carregarDia(dataAlvo) {
    const doDia = await buscarAnalises((q) => q.eq('data', dataAlvo));
    const ids = new Set(linhas.map((l) => l.id));
    const novas = doDia.filter((l) => !ids.has(l.id));
    if (novas.length) {
      linhas = [...linhas, ...novas];
      mapaDivergentes = null;
      await carregarReferencias();
      preencherFornecedores();
      preencherClassificacoes();
    }
    desenhar();
  }

  // ------------------------------------------- dados de apoio (regras 01–09)
  // categoria/família por SKU e preço tabelado da NORSA — carregados a
  // cada carga da tela. A Curva A é separada: a consulta antiga com embed
  // de produtos em produto_vendas_mensais estourava o statement timeout
  // (19/12/2026, aviso "dados de apoio não carregaram") e degradava as
  // regras 02/03 e o arredondamento. Agora ela é calculada sem embed,
  // em segundo plano (a tabela abre já e redesenha quando a curva chega),
  // uma vez por sessão e com cache no navegador por mês de referência.
  let referencias = null;
  let curvaAPromise = null;
  const CURVA_ANO = 2026;
  const CURVA_MES = 11; // novembro/2026, último mês completo com valor
  const CURVA_CACHE = `analise-curva-a-${CURVA_ANO}-${CURVA_MES}-v1`;

  async function emParalelo(itens, limite, fn) {
    const resultados = new Array(itens.length);
    let proximo = 0;
    async function trabalhador() {
      while (proximo < itens.length) {
        const i = proximo;
        proximo += 1;
        resultados[i] = await fn(itens[i], i);
      }
    }
    await Promise.all(Array.from(
      { length: Math.min(limite, itens.length) }, trabalhador));
    return resultados;
  }

  function lerCacheCurvaA() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CURVA_CACHE) || '[]');
      return Array.isArray(salvo) && salvo.length ? new Set(salvo.map(String)) : null;
    } catch {
      return null;
    }
  }

  // Curva A geral (todas as categorias): produtos que, ordenados pelo
  // valor de venda do mês de referência (soma das lojas por produto),
  // acumulam 80% do valor de venda da própria categoria. Conferido em
  // 19/12/2026 sem embed: 28.190 linhas de venda, 11.403 produtos,
  // 28 categorias, 3.358 SKUs na Curva A.
  async function buscarCurvaA() {
    const cache = lerCacheCurvaA();
    if (cache) return cache;

    // 1) vendas do mês SEM embed (o embed de produtos causava o timeout),
    // paginadas por chave em 16 partições pelo 1º dígito hexadecimal do
    // id, 4 partições em paralelo.
    const particoes = '0123456789abcdef'.split('');
    const limiteId = (d) => `${d}0000000-0000-0000-0000-000000000000`;
    const porParticao = await emParalelo(particoes, 4, async (d, i) => {
      const linhasVenda = [];
      let ultimoId = null;
      for (;;) {
        let q = sb.from('produto_vendas_mensais')
          .select('id, produto_id, valor_venda')
          .eq('ano', CURVA_ANO).eq('mes', CURVA_MES)
          .order('id').limit(1000);
        if (ultimoId) q = q.gt('id', ultimoId);
        else q = q.gte('id', limiteId(d));
        if (i < particoes.length - 1) q = q.lt('id', limiteId(particoes[i + 1]));
        const { data, error } = await q;
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        linhasVenda.push(...data);
        ultimoId = data[data.length - 1].id;
        if (data.length < 1000) break;
      }
      return linhasVenda;
    });
    const vendaPorProduto = new Map();
    for (const v of porParticao.flat()) {
      vendaPorProduto.set(v.produto_id,
        (vendaPorProduto.get(v.produto_id) || 0) + (Number(v.valor_venda) || 0));
    }

    // 2) sku/categoria dos produtos vendidos, em lotes de 200 ids.
    const ids = [...vendaPorProduto.keys()];
    const lotes = [];
    for (let i = 0; i < ids.length; i += 200) lotes.push(ids.slice(i, i + 200));
    const porLote = await emParalelo(lotes, 6, async (lote) => {
      const { data, error } = await sb.from('produtos')
        .select('id, sku, categoria_id')
        .in('id', lote);
      if (error) throw new Error(error.message);
      return data || [];
    });

    const porCategoria = new Map();
    for (const p of porLote.flat()) {
      const valor = vendaPorProduto.get(p.id) || 0;
      if (!p.categoria_id || !p.sku || valor <= 0) continue;
      if (!porCategoria.has(p.categoria_id)) porCategoria.set(p.categoria_id, []);
      porCategoria.get(p.categoria_id).push({ sku: String(p.sku), valor });
    }
    const curvaA = new Set();
    for (const itens of porCategoria.values()) {
      itens.sort((a, b) => b.valor - a.valor);
      const total = itens.reduce((soma, x) => soma + x.valor, 0);
      let acumulado = 0;
      for (const item of itens) {
        acumulado += item.valor;
        curvaA.add(item.sku);
        if (acumulado >= total * 0.8) break;
      }
    }
    try {
      localStorage.setItem(CURVA_CACHE, JSON.stringify([...curvaA]));
    } catch { /* cache é só aceleração; sem ele recalcula na próxima vez */ }
    return curvaA;
  }

  // Uma tentativa + uma repetição; falha não derruba a tabela, só avisa
  // que a Curva A ficou de fora (regras 02/03 e arredondamento).
  function carregarCurvaA() {
    if (!curvaAPromise) {
      curvaAPromise = buscarCurvaA()
        .catch(async () => {
          await new Promise((ok) => { setTimeout(ok, 1000); });
          return buscarCurvaA();
        })
        .catch((erro) => {
          curvaAPromise = null;
          ui.toast(`Aviso: Curva A não carregou (${erro.message}). `
            + 'Recarregue a página para tentar de novo.', 'erro');
          return new Set();
        });
    }
    return curvaAPromise;
  }

  // Imprimir/exportar/CP esperam a Curva A para não sair com regra errada.
  async function aguardarCurvaA() {
    const curvaA = await carregarCurvaA();
    if (curvaA.size && referencias) referencias.curvaA = curvaA;
  }

  async function carregarReferencias() {
    const refs = {
      porSku: new Map(), tabeladoPorProduto: new Map(), tabeladoPorSku: new Map(),
      curvaA: referencias?.curvaA?.size ? referencias.curvaA
        : (lerCacheCurvaA() || new Set()),
    };
    try {
      // 1) produtos dos SKUs da tela -> categoria_id / familia_id
      const skus = [...new Set(linhas
        .map((l) => String(l.sku || '').trim()).filter(Boolean))];
      const nomes = { categoria: new Map(), subcategoria: new Map(), familia: new Map() };
      const catIds = new Set();
      const famIds = new Set();
      const subIds = new Set();
      const lotesSku = [];
      for (let i = 0; i < skus.length; i += 200) lotesSku.push(skus.slice(i, i + 200));
      const porLoteSku = await emParalelo(lotesSku, 4, async (lote) => {
        const { data, error } = await sb.from('produtos')
          .select('sku, categoria_id, subcategoria_id, familia_id')
          .in('sku', lote);
        if (error) throw new Error(error.message);
        return data || [];
      });
      for (const p of porLoteSku.flat()) {
        refs.porSku.set(String(p.sku),
          { categoria_id: p.categoria_id, subcategoria_id: p.subcategoria_id, familia_id: p.familia_id });
        if (p.categoria_id) catIds.add(p.categoria_id);
        if (p.familia_id) famIds.add(p.familia_id);
        if (p.subcategoria_id) subIds.add(p.subcategoria_id);
      }
      for (const [tabela, ids, mapa] of [
        ['arm_categorias', [...catIds], nomes.categoria],
        ['arm_subcategorias', [...subIds], nomes.subcategoria],
        ['arm_familias', [...famIds], nomes.familia],
      ]) {
        for (let i = 0; i < ids.length; i += 200) {
          const { data, error } = await sb.from(tabela)
            .select('id, descricao')
            .in('id', ids.slice(i, i + 200));
          if (error) throw new Error(error.message);
          for (const r of data || []) mapa.set(r.id, r.descricao || '');
        }
      }
      for (const [sku, ids] of refs.porSku) {
        refs.porSku.set(sku, {
          categoria: nomes.categoria.get(ids.categoria_id) || '',
          subcategoria: nomes.subcategoria.get(ids.subcategoria_id) || '',
          familia: nomes.familia.get(ids.familia_id) || '',
        });
      }

      // 2) preço tabelado da NORSA (fornecedor código 14)
      const { data: forn } = await sb.from('fornecedores')
        .select('id')
        .eq('codigo_fornecedor', '14')
        .maybeSingle();
      let norsaId = forn?.id || null;
      if (!norsaId) {
        const { data: fornNome } = await sb.from('fornecedores')
          .select('id')
          .ilike('razao_social', '%NORSA%')
          .limit(1)
          .maybeSingle();
        norsaId = fornNome?.id || null;
      }
      if (norsaId) {
        const { data, error } = await sb.from('preco_tabelado')
          .select('produto_id, codigo_claeck, valor_custo, valor_venda')
          .eq('fornecedor_id', norsaId);
        if (error) throw new Error(error.message);
        for (const t of data || []) {
          const item = { valor_custo: t.valor_custo, valor_venda: t.valor_venda };
          if (t.produto_id) refs.tabeladoPorProduto.set(t.produto_id, item);
          if (t.codigo_claeck) refs.tabeladoPorSku.set(String(t.codigo_claeck), item);
        }
      }
    } catch (erro) {
      // sem os dados de apoio as regras degradam; a tabela continua.
      ui.toast(`Aviso: dados de apoio não carregaram (${erro.message}).`, 'erro');
    }
    referencias = refs;

    // 3) Curva A em segundo plano: quando chegar, redesenha mantendo a
    // quantidade exibida. Com cache ela já veio preenchida acima.
    if (!refs.curvaA.size) {
      carregarCurvaA().then((curvaA) => {
        if (curvaA.size && referencias === refs) {
          referencias.curvaA = curvaA;
          desenhar(true);
        }
      });
    }
  }

  function contextoRegra(l) {
    const refs = referencias || {
      porSku: new Map(), tabeladoPorProduto: new Map(), tabeladoPorSku: new Map(),
      curvaA: new Set(),
    };
    const prod = refs.porSku.get(String(l.sku || '')) || {};
    const tabelado = String(l.cod_fornecedor || '').trim() === '14'
      ? (refs.tabeladoPorProduto.get(l.produto_id)
        || refs.tabeladoPorSku.get(String(l.sku || '')) || null)
      : null;
    return { categoria: prod.categoria || '', familia: prod.familia || '', tabelado,
      curvaA: refs.curvaA.has(String(l.sku || '')) };
  }

  // opções de Categoria/Subcategoria/Família a partir dos produtos da tela;
  // subcategoria e família estreitam conforme a categoria escolhida
  function preencherClassificacoes() {
    const refs = referencias?.porSku || new Map();
    const cats = new Set(); const subs = new Set(); const fams = new Set();
    for (const l of linhas) {
      const p = refs.get(String(l.sku || '')) || {};
      if (p.categoria) cats.add(p.categoria);
      if (!categoriaFiltro || p.categoria === categoriaFiltro) {
        if (p.subcategoria) subs.add(p.subcategoria);
        if (p.familia) fams.add(p.familia);
      }
    }
    const preencher = (sel, valores, atual) => {
      if (!sel) return atual;
      const ordenados = [...valores].sort((a, b) => a.localeCompare(b, 'pt-BR'));
      sel.innerHTML = '<option value="">Todas</option>'
        + ordenados.map((v) => `<option value="${ui.esc(v)}">${ui.esc(v)}</option>`).join('');
      sel.value = ordenados.includes(atual) ? atual : '';
      return sel.value;
    };
    categoriaFiltro = preencher(selCategoria, cats, categoriaFiltro);
    subcategoriaFiltro = preencher(selSubcategoria, subs, subcategoriaFiltro);
    familiaFiltro = preencher(selFamilia, fams, familiaFiltro);
    preencher(catSelCategoria, cats, categoriaFiltro);
    preencher(catSelSubcategoria, subs, subcategoriaFiltro);
    if (listaFamilias) {
      listaFamilias.innerHTML = [...fams]
        .sort((a, b) => a.localeCompare(b, 'pt-BR'))
        .map((v) => `<option value="${ui.esc(v)}"></option>`).join('');
    }
    if (catCampoFamilia && document.activeElement !== catCampoFamilia) {
      catCampoFamilia.value = familiaFiltro;
    }
  }

  function preencherFornecedores() {
    if (!listaFornecedores) return;

    const mapa = new Map();
    for (const l of linhas) {
      const codigo = (l.cod_fornecedor || '').trim();
      const nome = (l.fornecedor || '').trim();
      if (!codigo && !nome) continue;
      const chave = codigo || nome;
      if (!mapa.has(chave)) {
        mapa.set(chave, codigo && nome ? `${codigo} - ${nome}` : (nome || codigo));
      }
    }

    const opcoes = Array.from(mapa.values())
      .sort((a, b) => a.localeCompare(b, 'pt-BR'))
      .map((texto) => `<option value="${ui.esc(texto)}"></option>`)
      .join('');

    listaFornecedores.innerHTML = opcoes;
  }

  function limitePeriodo() {
    if (periodo === 'todos') return null;
    const hoje = new Date();
    if (periodo === 'mes') {
      return new Date(hoje.getFullYear(), hoje.getMonth(), 1);
    }
    const dias = Number(periodo);
    return new Date(hoje.getTime() - dias * 86400000);
  }

  let mapaDivergentes = null;

  function chaveDataSku(l) {
    return `${String(l.data || '').slice(0, 10)}|${l.sku}`;
  }

  function calcularDivergentes() {
    if (mapaDivergentes) return mapaDivergentes;

    const grupos = new Map();
    for (const l of linhas) {
      const chave = chaveDataSku(l);
      if (!grupos.has(chave)) grupos.set(chave, new Set());
      grupos.get(chave).add((Number(l.custo_atual) || 0).toFixed(2));
    }

    mapaDivergentes = new Set();
    for (const [chave, custos] of grupos) {
      if (custos.size > 1) mapaDivergentes.add(chave);
    }

    return mapaDivergentes;
  }

  function passaNaVariacao(l) {
    const diferenca = (Number(l.custo_atual) || 0) - (Number(l.custo_anterior) || 0);
    const praticada = Number(l.margem_praticada) || 0;
    const cadastrada = Number(l.margem_lucro) || 0;

    if (variacao === 'prejuizo') return praticada < 0;
    if (variacao === 'custo_maior') return diferenca > 0;
    if (variacao === 'custo_menor') return diferenca < 0;
    if (variacao === 'custo_divergente') return calcularDivergentes().has(chaveDataSku(l));
    if (variacao === 'margem_menor') return praticada < cadastrada;
    if (variacao === 'margem_maior') return praticada > cadastrada;
    if (variacao === 'margem_abaixo_10') return praticada < 10;
    if (variacao === 'margem_10_20') return praticada >= 10 && praticada < 20;
    if (variacao === 'margem_20_30') return praticada >= 20 && praticada < 30;
    if (variacao === 'margem_abaixo_30') return praticada < 30;
    if (variacao === 'margem_50_70') return praticada > 50 && praticada < 70;
    if (variacao === 'margem_70_90') return praticada >= 70 && praticada < 90;
    if (variacao === 'margem_acima_90') return praticada >= 90;
    if (variacao === 'margem_acima_50') return praticada > 50;
    return true;
  }

  function filtradas() {
    const skuTexto = skuFiltro.trim().toLowerCase();
    const descTexto = descricaoFiltro.trim().toLowerCase();
    const fornTexto = fornecedorFiltro.trim().toLowerCase();
    const limite = limitePeriodo();

    const lista = linhas.filter((l) => {
      if (lojaFiltro && (l.loja || '') !== lojaFiltro) return false;

      if (dataFiltro && String(l.data || '').slice(0, 10) !== dataFiltro) return false;

      if (limite) {
        const d = new Date(`${String(l.data).slice(0, 10)}T00:00:00`);
        if (d < limite) return false;
      }

      if (variacao && !passaNaVariacao(l)) return false;

      if (categoriaFiltro || subcategoriaFiltro || familiaFiltro) {
        const p = referencias?.porSku.get(String(l.sku || '')) || {};
        if (categoriaFiltro && p.categoria !== categoriaFiltro) return false;
        if (subcategoriaFiltro && p.subcategoria !== subcategoriaFiltro) return false;
        if (familiaFiltro && !(p.familia || '').toLowerCase().includes(familiaFiltro.toLowerCase())) return false;
      }

      if (skuTexto && !String(l.sku || '').toLowerCase().includes(skuTexto)) return false;

      if (descTexto
        && !String(l.descricao || '').toLowerCase().includes(descTexto)) return false;

      if (fornTexto) {
        const codigo = String(l.cod_fornecedor || '').toLowerCase();
        const nome = String(l.fornecedor || '').toLowerCase();
        const combina = codigo.includes(fornTexto) || nome.includes(fornTexto)
          || `${codigo} - ${nome}`.includes(fornTexto);
        if (!combina) return false;
      }

      return true;
    });

    if (ordenar === 'gerencial_dif') {
      const diferente = (l) => {
        const gerencial = Number(l.custo_gerencial);
        if (!Number.isFinite(gerencial)) return false;
        const atual = Number(l.custo_atual) || 0;
        return Number(gerencial.toFixed(2)) !== Number(atual.toFixed(2));
      };

      return lista
        .filter(diferente)
        .sort((a, b) => Math.abs((Number(b.custo_gerencial) || 0)
          - (Number(b.custo_atual) || 0))
          - Math.abs((Number(a.custo_gerencial) || 0)
            - (Number(a.custo_atual) || 0)));
    }

    if (ordenar === 'sku') {
      return lista.sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
    }
    if (ordenar === 'ordem_margem_menor') {
      return lista.sort((a, b) => (Number(a.margem_praticada) || 0)
        - (Number(b.margem_praticada) || 0));
    }
    if (ordenar === 'ordem_margem_maior') {
      return lista.sort((a, b) => (Number(b.margem_praticada) || 0)
        - (Number(a.margem_praticada) || 0));
    }
    if (ordenar === 'diferenca') {
      const diferencaDe = (l) => (Number(l.custo_atual) || 0)
        - (Number(l.custo_anterior) || 0);
      return lista.sort((a, b) => diferencaDe(b) - diferencaDe(a));
    }
    if (ordenar === 'variacao') {
      const variacaoDe = (l) => {
        const anterior = Number(l.custo_anterior) || 0;
        const atual = Number(l.custo_atual) || 0;
        return anterior ? ((atual - anterior) / anterior) * 100 : -Infinity;
      };
      return lista.sort((a, b) => variacaoDe(b) - variacaoDe(a));
    }
    return lista;
  }

  // Toda chamada comum (filtro, carga, dia) volta para as primeiras 100;
  // só o botão "Carregar mais" mantém e amplia o que já está exibido.
  function desenhar(manterExibidas = false) {
    if (!manterExibidas) exibidas = PAGINA;
    const lista = filtradas();
    const visiveis = lista.slice(0, exibidas);
    resumo.textContent = `${ui.num(lista.length, 0)} linha(s)`;

    if (!lista.length) {
      alvo.innerHTML = ui.vazio('Nenhum registro. Use "Adicionar linha" ou "Importar lista".');
      return;
    }

    const partesFiltro = [
      skuFiltro ? `SKU “${skuFiltro}”` : '',
      descricaoFiltro ? `descrição “${descricaoFiltro}”` : '',
      fornecedorFiltro ? `fornecedor “${fornecedorFiltro}”` : '',
    ].filter(Boolean);

    const resumoFiltros = partesFiltro.length ? ` · filtro: ${partesFiltro.join(' · ')}` : '';

    const variacaoCusto = lista.reduce((s, l) => s + (
      (Number(l.custo_atual) || 0) - (Number(l.custo_anterior) || 0)), 0);

    alvo.innerHTML = `
      <div class="tabela-rolagem"><table class="tabela-relatorio">
        <thead>
          <tr>
            <th class="col-marcar">Regra</th>
            <th>Loja</th>
            <th>SKU</th>
            <th>Descrição do Produto</th>
            <th>Embal.<br>Entrada</th>
            <th class="num">Qtd NF<br>Entrada</th>
            <th class="num">Novo<br>Preço</th>
            <th class="num estreita col-dif">Sugestão<br>Diferença</th>
            <th class="num">Custo<br>gerencial</th>
            <th class="num">Custo<br>anterior</th>
            <th class="num">Custo<br>atual</th>
            <th class="num estreita col-dif">Difere.<br>At-Ant.</th>
            <th class="num estreita col-var">Variação<br>(%)</th>
            <th class="num estreita col-margem">Margem<br>alvo</th>
            <th class="num estreita col-margem">Margem<br>praticada</th>
            <th class="num">Sugestão<br>de preço</th>
                        <th class="num">Preço<br>on-line</th>
            <th class="num">P. on-line<br>- cust. ant.</th>
            <th class="num">Diagnóstico</th>
            <th class="estreita col-nf">Nº NF</th>
            <th>Série</th>
            <th class="estreita col-cod">Cód.<br>Fornec.</th>
            <th>Descrição fornecedor</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${visiveis.map((l) => {
            const anterior = Number(l.custo_anterior) || 0;
            const atual = Number(l.custo_atual) || 0;
            const variacaoPct = anterior ? ((atual - anterior) / anterior) * 100 : null;
            const praticada = Number(l.margem_praticada) || 0;
            const alvo = Number(l.margem_lucro) || 0;
            const preco = Number(l.preco_offline) || Number(l.preco_online) || 0;
            const prejuizo = praticada < 0 ? atual - preco : 0;
            const np = calcularNovoPreco(l, anterior, atual, contextoRegra(l));

            return `<tr class="${l.marcado ? 'linha-marcada' : ''}"
              data-produto="${ui.esc(l.produto_id || '')}"
              data-loja="${ui.esc(l.loja_id || '')}"
              data-sku="${ui.esc(l.sku || '')}"
              data-descricao="${ui.esc(l.descricao || '')}"
              data-custo-atual="${l.custo_atual ?? ''}"
              data-preco-online="${l.preco_online ?? ''}"
              data-novo-preco="${np.novo ?? ''}">
            <td class="col-marcar">${podeEditar
              ? `<button type="button" class="marcar ${l.marcado ? 'on' : ''}"
                   data-marcar="${ui.esc(l.id)}" title="Regra ${
                     np.regra === null ? '—' : String(np.regra).padStart(2, '0')} · ${
                     l.marcado ? 'Desmarcar linha' : 'Marcar linha em azul'}">${
                     np.regra === null ? '—' : String(np.regra).padStart(2, '0')}</button>`
              : ''}</td>
            <td>${ui.esc(siglaLoja(l.loja))}</td>
            <td class="mono">${ui.esc(l.sku || '')}</td>
            <td>${ui.esc(l.descricao || '')}</td>
            <td>${ui.esc(l.embal_entrada || '—')}
              <button type="button" class="marcar" data-copiar="${ui.esc(l.id)}"
                title="Copiar linha: SKU, descrição, custo atual, VENDA, novo preço">CP</button></td>
            <td class="num">${l.qtd_nf_entrada === null || l.qtd_nf_entrada === undefined
              ? '—' : Number(l.qtd_nf_entrada).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}</td>
            ${(() => {
              const fmt = (v) => (v === null ? '—' : moeda(v));
              const estilo = np.cor ? ` style="background:${np.cor};color:${np.texto}"` : '';
              return `<td class="num"${estilo}>${fmt(np.novo)}</td>`
                + `<td class="num"${estilo}>${fmt(np.sugestao)}</td>`;
            })()}
            <td class="num">${l.custo_gerencial === null ? '—' : moeda(l.custo_gerencial)}</td>
            <td class="num">${l.custo_anterior === null ? '—' : moeda(l.custo_anterior)}</td>
            <td class="num forte">${l.custo_atual === null ? '—' : moeda(l.custo_atual)}</td>
            <td class="num estreita col-dif">${l.custo_anterior === null || l.custo_atual === null ? '—'
              : (() => {
                const dif = atual - anterior;
                if (!dif) return '<span class="variacao">R$ 0,00</span>';
                const classe = dif < 0 ? 'alta' : 'baixa';
                const sinal = dif > 0 ? '+' : '−';
                return `<span class="variacao ${classe}">${sinal}${moeda(Math.abs(dif))}</span>`;
              })()}</td>
            <td class="num estreita col-var">${variacaoPct === null ? '—'
              : `<span class="variacao ${variacaoPct > 0 ? 'alta' : variacaoPct < 0 ? 'baixa' : ''}">${
                variacaoPct > 0 ? '+' : ''}${
                variacaoPct.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%</span>`}</td>
            <td class="num estreita col-margem">${pct(l.margem_lucro)}</td>
            <td class="num estreita col-margem ${praticada < alvo ? 'abaixo' : ''}">${
              pct(l.margem_praticada)}</td>
            <td class="num">${l.sugestao_preco === null ? '—' : moeda(l.sugestao_preco)}</td>
            <td class="num">${l.preco_online === null ? '—' : moeda(l.preco_online)}</td>
            <td class="num">${(() => { const d = difOnAnt(l); return d === null ? '—' : moeda(d); })()}</td>
            <td>${np.diagnostico
              ? `<span class="diag" style="background:#dc2626;color:#ffffff">${np.diagnostico}</span>`
              : praticada < 0
                ? `<span class="diag ruim">Prejuízo Direto (-${moeda(prejuizo)}/un)</span>`
                : praticada < alvo
                  ? '<span class="diag alerta">Abaixo da margem alvo</span>'
                  : '<span class="diag ok">Margem adequada</span>'}</td>
            <td class="mono estreita col-nf">${ui.esc(l.numero_nf || '—')}</td>
            <td class="mono">${ui.esc(l.serie_nf || '—')}</td>
            <td class="mono estreita col-cod">${ui.esc(l.cod_fornecedor || '—')}</td>
            <td>${ui.esc(l.fornecedor || '—')}</td>
            <td class="acoes">${podeEditar
              ? `<button type="button" class="botao-pequeno" data-editar="${ui.esc(l.id)}">Editar</button>
                 ${podeExcluir ? `<button type="button" class="botao-pequeno botao-perigo"
                   data-excluir="${ui.esc(l.id)}">Excluir</button>` : ''}`
              : ''}</td>
          </tr>`;
          }).join('')}
        </tbody>
        <tfoot><tr>
          <th colspan="11" class="num">Variação total de custo</th>
          <th colspan="13" class="num">${moeda(variacaoCusto)}</th>
        </tr></tfoot>
      </table></div>
      ${visiveis.length < lista.length ? `<div style="display:flex;justify-content:center;margin-top:12px">
        <button type="button" class="botao-pequeno" id="carregar-mais">
          Carregar mais (${visiveis.length} de ${lista.length})</button></div>` : ''}`;

    ligar();
  }

  // ---------------------------------------------------------------- formulário
  function abrirFormulario(registro) {
    const editando = !!registro.id;
    const campo = (rotulo, nome, valor, tipo = 'text', extra = '') => `
      <label class="campo"><span>${rotulo}</span>
        <input name="${nome}" type="${tipo}" value="${ui.esc(valor ?? '')}" ${extra}></label>`;

    const { fechar, corpo } = ui.modal({
      titulo: editando ? 'Editar linha' : 'Adicionar linha',
      largura: '980px',
      corpo: `
        <div class="grade grade-3">
          ${campo('Data', 'data', (registro.data || new Date().toISOString()).slice(0, 10), 'date')}
          <label class="campo"><span>Loja</span>
            <select name="loja">
              <option value="">—</option>
              ${lojas.map((l) => `<option value="${ui.esc(l.nome)}" ${
                l.nome === registro.loja ? 'selected' : ''}>${ui.esc(l.nome)}</option>`).join('')}
            </select></label>
          ${campo('Cód. fornecedor', 'cod_fornecedor', registro.cod_fornecedor)}
          ${campo('Descrição fornecedor', 'fornecedor', registro.fornecedor)}
          ${campo('Nº nota fiscal', 'numero_nf', registro.numero_nf)}
          ${campo('Série NF', 'serie_nf', registro.serie_nf)}
          ${campo('SKU', 'sku', registro.sku)}
          ${campo('Descrição', 'descricao', registro.descricao)}
          ${campo('Custo anterior', 'custo_anterior', registro.custo_anterior, 'number', 'step="0.0001"')}
          ${campo('Margem lucro (%)', 'margem_lucro', registro.margem_lucro, 'number', 'step="0.01"')}
          ${campo('Custo atual (NF)', 'custo_atual', registro.custo_atual, 'number', 'step="0.0001"')}
          ${campo('Custo gerencial', 'custo_gerencial', registro.custo_gerencial, 'number', 'step="0.0001"')}
          ${campo('Preço on-line', 'preco_online', registro.preco_online, 'number', 'step="0.01"')}
          ${campo('Preço off-line', 'preco_offline', registro.preco_offline, 'number', 'step="0.01"')}
        </div>
        <div class="sub" style="margin-top:8px">
          A <strong>margem praticada</strong> e a <strong>sugestão de preço</strong> são
          calculadas automaticamente.
        </div>
        <div class="linha-acoes" style="margin-top:12px">
          <button type="button" class="botao-primario" id="salvar">${
            editando ? 'Salvar' : 'Adicionar'}</button>
          <button type="button" id="cancelar">Cancelar</button>
        </div>
        <div class="sub" id="info" style="margin-top:8px"></div>`,
    });

    corpo.querySelector('#cancelar').addEventListener('click', fechar);

    corpo.querySelector('#salvar').addEventListener('click', async () => {
      const dados = {};
      for (const c of CAMPOS_TEXTO) {
        const el = corpo.querySelector(`[name="${c}"]`);
        dados[c] = el ? (el.value.trim() || null) : null;
      }
      for (const c of CAMPOS_NUMERO) {
        const el = corpo.querySelector(`[name="${c}"]`);
        dados[c] = el ? numero(el.value) : null;
      }
      dados.data = corpo.querySelector('[name="data"]').value || null;

      if (!dados.sku) { ui.toast('Informe o SKU.', 'erro'); return; }

      dados.margem_praticada = calcularMargem(
        dados.custo_atual,
        dados.preco_offline || dados.preco_online);
      dados.sugestao_preco = calcularSugestao(dados.custo_atual, dados.margem_lucro);

      const botao = corpo.querySelector('#salvar');
      botao.disabled = true;
      botao.textContent = 'Salvando…';

      try {
        if (editando) await atualizar('preco_analises', registro.id, dados);
        else {
          dados.criado_por = ctx.perfil?.id || null;
          await criar('preco_analises', dados);
        }
        ui.toast(editando ? 'Linha atualizada.' : 'Linha adicionada.');
        fechar();
        await carregar();
      } catch (erro) {
        ui.toast(erro.message, 'erro');
        botao.disabled = false;
        botao.textContent = editando ? 'Salvar' : 'Adicionar';
      }
    });
  }

  raiz.querySelector('#adicionar')?.addEventListener('click', () => abrirFormulario({}));


  const MESES_CURTOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun',
    'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  /**
   * Aba Resumo: apresentação do produto estilo dashboard.
   * KPIs, rosca de estoque por loja, tabela por loja (estoque, custo,
   * preço, cobertura, situação/oportunidade), compra x venda mês a mês
   * (compra das notas em preco_analises: qtd_nf_entrada/valor_compra;
   * venda de produto_vendas_mensais) e oportunidades (transferir, excesso,
   * ruptura, preço <= custo). Giro: venda set–nov/2026 ÷ 91 dias;
   * excesso > 45 dias, ruptura < 5 dias.
   */
  async function mostrarVendas(tr) {
    const alvo = raiz.querySelector('#vendas-info');
    if (!alvo) return;
    const produtoId = tr.dataset.produto;
    const lojaClicada = tr.dataset.loja;
    const sku = tr.dataset.sku;
    const descricao = tr.dataset.descricao || '';
    alvo.innerHTML = 'Consultando…';
    try {
      if (!produtoId || !sku) {
        alvo.innerHTML = `<b>${ui.esc(descricao)}</b><br>
          <span style="color:#b45309">Produto não vinculado ao cadastro — sem resumo.</span>`;
        return;
      }
      const hoje = new Date();
      const janela = [];
      for (let i = 0; i < 12; i++) {
        const d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1);
        janela.push({ ano: d.getFullYear(), mes: d.getMonth() + 1 });
      }
      const anos = [...new Set(janela.map((m) => m.ano))];
      const [ppeResp, vendasResp, notasResp, produtoResp] = await Promise.all([
        sb.from('produto_por_estabelecimento')
          .select('loja_id, estoque, preco_online, custo_reposicao, custo_ultima_compra')
          .eq('produto_id', produtoId),
        sb.from('produto_vendas_mensais')
          .select('loja_id, ano, mes, quantidade, valor_venda')
          .eq('produto_id', produtoId).in('ano', anos),
        sb.from('preco_analises')
          .select('loja_id, data, qtd_nf_entrada, valor_compra, custo_atual')
          .eq('sku', sku).order('data', { ascending: false }).limit(1000),
        sb.from('produtos').select('sku, descricao, unidade, ean')
          .eq('id', produtoId).maybeSingle(),
      ]);
      const ppe = ppeResp.data || [];
      const vendas = vendasResp.data || [];
      const notas = notasResp.data || [];
      const produto = produtoResp.data || {};
      const num = (v) => Number(v) || 0;
      const brl = (v) => num(v).toLocaleString('pt-BR',
        { style: 'currency', currency: 'BRL' });
      const nu = (v, d = 0) => num(v).toLocaleString('pt-BR',
        { minimumFractionDigits: d, maximumFractionDigits: d });
      const cobFmt = (c) => (c == null ? 'sem giro' : c > 999 ? '>999 d' : `${nu(c)} d`);

      // giro set–nov/2026 por loja
      const giro = new Map();
      for (const v of vendas) {
        if (v.ano === 2026 && v.mes >= 9 && v.mes <= 11) {
          giro.set(v.loja_id, (giro.get(v.loja_id) || 0) + num(v.quantidade));
        }
      }
      const porLoja = lojas.map((loja) => {
        const v = ppe.find((x) => x.loja_id === loja.id) || {};
        const estoque = num(v.estoque);
        // custo da ultima entrada (custo_atual mais recente da loja);
        // sem entrada, cai para custo reposicao/ultima compra
        const ultimaNota = notas.find((n) => n.loja_id === loja.id && num(n.custo_atual) > 0);
        const custo = ultimaNota ? num(ultimaNota.custo_atual)
          : num(v.custo_reposicao) || num(v.custo_ultima_compra);
        const preco = num(v.preco_online);
        const media = (giro.get(loja.id) || 0) / 91;
        const cobertura = media > 0 ? estoque / media : null;
        let situacao = 'Saudável', cor = '#059669';
        if (estoque < 0) { situacao = 'Estoque negativo'; cor = '#dc2626'; }
        else if (cobertura != null && cobertura < 5) { situacao = 'Ruptura'; cor = '#dc2626'; }
        else if (cobertura != null && cobertura > 45) { situacao = 'Excesso'; cor = '#d97706'; }
        else if (media <= 0 && estoque > 0) { situacao = 'Sem giro'; cor = '#64748b'; }
        return { loja, estoque, custo, preco, media, cobertura,
          valorEstoque: Math.max(estoque, 0) * custo, situacao, cor,
          margem: preco > 0 && custo > 0 ? (preco - custo) / preco * 100 : null };
      });
      const totalEstoque = porLoja.reduce((s, l) => s + l.estoque, 0);
      const totalValor = porLoja.reduce((s, l) => s + l.valorEstoque, 0);
      const mediaTotal = porLoja.reduce((s, l) => s + l.media, 0);
      const clicada = porLoja.find((l) => l.loja.id === lojaClicada) || porLoja[0];

      // oportunidades
      const oportunidades = [];
      const origens = porLoja.filter((l) => l.cobertura != null && l.cobertura > 45);
      const destinos = porLoja.filter((l) => l.cobertura != null && l.cobertura < 5);
      for (const d of destinos) {
        const necessidade = d.media * 5 - d.estoque;
        const origem = origens.filter((o) => o.loja.id !== d.loja.id)
          .sort((a, b) => (b.estoque - b.media * 30) - (a.estoque - a.media * 30))[0];
        if (origem) {
          const qtd = Math.min(necessidade, origem.estoque - origem.media * 30);
          if (qtd > 0) oportunidades.push(
            `Transferir ${nu(qtd, 3)} un de ${origem.loja.nome} (excesso, ${cobFmt(origem.cobertura)}) para ${d.loja.nome} (ruptura, ${cobFmt(d.cobertura)}) — resolve sem comprar.`);
        } else {
          oportunidades.push(
            `Comprar ${nu(necessidade, 3)} un para ${d.loja.nome} (ruptura, ${cobFmt(d.cobertura)}; sem excesso em outra loja) — ${brl(necessidade * d.custo)} a custo.`);
        }
      }
      for (const o of origens) {
        if (!destinos.length) oportunidades.push(
          `${o.loja.nome} em excesso: ${nu(o.estoque, 3)} un, ${cobFmt(o.cobertura)} de cobertura, ${brl((o.estoque - o.media * 45) * o.custo)} parados acima de 45 dias.`);
      }
      for (const l of porLoja) {
        if (l.estoque < 0) oportunidades.push(
          `${l.loja.nome} com estoque negativo (${nu(l.estoque, 3)} un) — conferir entrada/baixa.`);
        if (l.preco > 0 && l.custo > 0 && l.preco <= l.custo) oportunidades.push(
          `${l.loja.nome} vendendo no custo ou abaixo: preço ${brl(l.preco)} x custo ${brl(l.custo)} (margem ${nu(l.margem, 2)}%).`);
        if (l.preco <= 0 && l.estoque > 0) oportunidades.push(
          `${l.loja.nome} sem preço de venda com ${nu(l.estoque, 3)} un em estoque.`);
        if (l.media <= 0 && l.estoque > 0) oportunidades.push(
          `${l.loja.nome} sem giro set–nov com ${nu(l.estoque, 3)} un (${brl(l.valorEstoque)}) parados.`);
      }
      if (!oportunidades.length) oportunidades.push(
        'Nenhuma oportunidade imediata: cobertura saudável nas lojas, sem excesso, ruptura ou preço no custo.');

      // compra x venda por mês (todas as lojas)
      const compraQtd = new Map(), compraValor = new Map();
      for (const n of notas) {
        const d = new Date(`${n.data}T00:00:00`);
        const k = `${d.getFullYear()}-${d.getMonth() + 1}`;
        compraQtd.set(k, (compraQtd.get(k) || 0) + num(n.qtd_nf_entrada));
        compraValor.set(k, (compraValor.get(k) || 0) + num(n.valor_compra));
      }
      const vendaQtd = new Map(), vendaValor = new Map();
      for (const v of vendas) {
        const k = `${v.ano}-${v.mes}`;
        vendaQtd.set(k, (vendaQtd.get(k) || 0) + num(v.quantidade));
        vendaValor.set(k, (vendaValor.get(k) || 0) + num(v.valor_venda));
      }
      const serie = (mapa) => janela.map(({ ano, mes }) => mapa.get(`${ano}-${mes}`) || 0);
      const linhaTabela = (rotulo, valores, fmt) => {
        const total = valores.reduce((s, v) => s + v, 0);
        return `<tr><td style="text-align:left;white-space:nowrap">${rotulo}</td>`
          + valores.map((v) => `<td class="num ${v ? '' : 'zero-mensal'}">${fmt(v)}</td>`).join('')
          + `<td class="num"><b>${fmt(total)}</b></td>`
          + `<td class="num"><b>${fmt(total / valores.length)}</b></td></tr>`;
      };
      const fmtQtd = (v) => nu(v, 3);
      const fmtValor = (v) => nu(v, 2);

      // rosca estoque a custo por loja
      const CORES = ['#2563eb', '#7c3aed', '#0891b2', '#d97706'];
      let off = 0;
      const segs = porLoja.map((l, idx) => {
        const p = totalValor > 0 ? l.valorEstoque / totalValor * 100 : 0;
        const seg = p > 0 ? `<circle cx="21" cy="21" r="15.915" fill="none"
          stroke="${CORES[idx % 4]}" stroke-width="6"
          stroke-dasharray="${Math.max(p - 0.4, 0.1)} ${100 - p + 0.4}"
          stroke-dashoffset="${25 - off}"><title>${ui.esc(l.loja.nome)}: ${nu(p, 1)}%</title></circle>` : '';
        off += p;
        return seg;
      }).join('');

      const kpi = (rotulo, valor, sub, hl) => `<div style="flex:1;min-width:150px;
        border:1px solid #e2e8f0;border-radius:14px;padding:14px;
        ${hl ? 'background:linear-gradient(135deg,#2563eb,#7c3aed);color:#fff;border:0' : 'background:#fff'}">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.04em;opacity:.75">${rotulo}</div>
        <div style="font-size:22px;font-weight:800;margin:4px 0">${valor}</div>
        <div style="font-size:12px;opacity:.75">${sub}</div></div>`;

      alvo.innerHTML = `
        <div style="margin-bottom:10px">
          <b style="font-size:16px">${ui.esc(produto.sku || sku)} — ${ui.esc(produto.descricao || descricao)}</b>
          <span class="sub"> · ${ui.esc(produto.unidade || '')}${produto.ean ? ` · EAN ${ui.esc(produto.ean)}` : ''}</span>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px">
          ${kpi('Estoque total', `${nu(totalEstoque, 3)} un`, 'somando as 4 lojas', false)}
          ${kpi('Valor em estoque (custo)', brl(totalValor), 'estoque x custo por loja', true)}
          ${kpi('Preço de venda', brl(clicada?.preco), ui.esc(clicada?.loja.nome || ''), false)}
          ${kpi('Custo', brl(clicada?.custo), clicada?.margem != null ? `margem ${nu(clicada.margem, 2)}%` : 'sem margem', false)}
          ${kpi('Cobertura', cobFmt(clicada?.cobertura), ui.esc(clicada?.loja.nome || ''), false)}
          ${kpi('Venda média/dia', nu(mediaTotal, 3), 'set–nov/2026, 4 lojas', false)}
        </div>
        <div style="display:grid;grid-template-columns:minmax(260px,1fr) 2fr;gap:14px;margin-bottom:14px">
          <div style="border:1px solid #e2e8f0;border-radius:14px;padding:16px;background:#fff">
            <h3 style="margin:0 0 12px">Estoque a custo por loja</h3>
            <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
              <svg width="170" height="170" viewBox="0 0 42 42" role="img">
                <circle cx="21" cy="21" r="15.915" fill="none" stroke="#e8edf5" stroke-width="6"/>${segs}
                <text x="21" y="20.5" text-anchor="middle" font-size="3.2" font-weight="700" fill="#0f172a">${brl(totalValor)}</text>
                <text x="21" y="25" text-anchor="middle" font-size="2.2" fill="#64748b">estoque a custo</text>
              </svg>
              <div style="display:grid;gap:8px;font-size:13px;flex:1;min-width:150px">
                ${porLoja.map((l, idx) => `<div style="display:flex;gap:8px;align-items:center">
                  <i style="width:12px;height:12px;border-radius:3px;background:${CORES[idx % 4]};display:inline-block"></i>
                  ${ui.esc(l.loja.nome)}<b style="margin-left:auto">${totalValor > 0 ? nu(l.valorEstoque / totalValor * 100, 1) : '0,0'}%</b></div>`).join('')}
              </div>
            </div>
          </div>
          <div style="border:1px solid #e2e8f0;border-radius:14px;padding:16px;background:#fff;overflow-x:auto">
            <h3 style="margin:0 0 12px">Produto por estabelecimento</h3>
            <table class="tabela-relatorio">
              <thead><tr><th>Loja</th><th class="num">Estoque</th>
                <th class="num">Estoque a custo</th><th class="num">Custo</th>
                <th class="num">Preço venda</th><th class="num">Margem</th>
                <th class="num">Venda média/dia</th><th class="num">Cobertura</th>
                <th>Situação</th></tr></thead>
              <tbody>${porLoja.map((l) => `<tr>
                <td>${ui.esc(l.loja.nome)}${l.loja.id === lojaClicada ? ' (selecionada)' : ''}</td>
                <td class="num ${l.estoque < 0 ? '' : ''}" ${l.estoque < 0 ? 'style="color:#dc2626;font-weight:700"' : ''}>${nu(l.estoque, 3)}</td>
                <td class="num">${brl(l.valorEstoque)}</td>
                <td class="num">${brl(l.custo)}</td>
                <td class="num">${brl(l.preco)}</td>
                <td class="num">${l.margem == null ? '—' : `${nu(l.margem, 2)}%`}</td>
                <td class="num">${nu(l.media, 3)}</td>
                <td class="num">${cobFmt(l.cobertura)}</td>
                <td style="color:${l.cor};font-weight:700">${l.situacao}</td></tr>`).join('')}
              </tbody>
              <tfoot><tr><td><b>Total</b></td>
                <td class="num"><b>${nu(totalEstoque, 3)}</b></td>
                <td class="num"><b>${brl(totalValor)}</b></td>
                <td colspan="4"></td>
                <td class="num"><b>${nu(mediaTotal, 3)}</b></td>
                <td colspan="2"></td></tr></tfoot>
            </table>
          </div>
        </div>
        <div style="border:1px solid #e2e8f0;border-radius:14px;padding:16px;background:#fff;margin-bottom:14px">
          <h3 style="margin:0 0 10px">Oportunidades</h3>
          <ul style="margin:0;padding-left:18px;line-height:1.7">
            ${oportunidades.map((o) => `<li>${ui.esc(o)}</li>`).join('')}
          </ul>
        </div>
        <div style="border:1px solid #e2e8f0;border-radius:14px;padding:16px;background:#fff">
          <h3 style="margin:0 0 12px">Compra x Venda por mês (4 lojas)</h3>
          <div style="overflow:auto">
            <table class="tabela-relatorio tabela-vendas">
              <thead><tr><th></th>
                ${janela.map(({ ano, mes }) => `<th class="num">${MESES_CURTOS[mes - 1]}/${ano}</th>`).join('')}
                <th class="num">Total<br>Período</th><th class="num">Média<br>Período</th>
              </tr></thead>
              <tbody>
                ${linhaTabela('Quantidade de Compra', serie(compraQtd), fmtQtd)}
                ${linhaTabela('Quantidade de Venda', serie(vendaQtd), fmtQtd)}
                ${linhaTabela('Valor de Compra', serie(compraValor), fmtValor)}
                ${linhaTabela('Valor de Venda', serie(vendaValor), fmtValor)}
              </tbody>
            </table>
          </div>
          <div class="sub" style="margin-top:6px">Compra das notas de entrada
            (quantidade e valor por nota); venda mensal do produto.
            Giro/cobertura: venda set–nov/2026 ÷ 91 dias; excesso acima de
            45 dias, ruptura abaixo de 5 dias.</div>
        </div>`;
    } catch (erro) {
      alvo.innerHTML = `<span style="color:#b3261e">${ui.esc(erro.message)}</span>`;
    }
  }

  async function mostrarCategorias(tr) {
    const alvoInfo = raiz.querySelector('#categoria-info');
    if (!alvoInfo) return;

    const produtoId = tr.dataset.produto;
    const sku = tr.dataset.sku;
    const descricao = tr.dataset.descricao || '';

    alvoInfo.innerHTML = 'Consultando…';

    try {
      let produto = null;

      if (produtoId) {
        const { data } = await sb.from('produtos')
          .select('id, sku, descricao, categoria_id, subcategoria_id, familia_id')
          .eq('id', produtoId).maybeSingle();
        produto = data;
      }

      if (!produto && sku) {
        const { data } = await sb.from('produtos')
          .select('id, sku, descricao, categoria_id, subcategoria_id, familia_id')
          .eq('sku', sku).maybeSingle();
        produto = data;
      }

      if (!produto) {
        alvoInfo.innerHTML = `<b>${ui.esc(sku)}</b> — ${ui.esc(descricao)}<br>
          <span style="color:#b45309">Produto não localizado no cadastro.</span>`;
        return;
      }

      const nomes = async (tabela, id) => {
        if (!id) return '—';
        const { data } = await sb.from(tabela).select('descricao').eq('id', id).maybeSingle();
        return data?.descricao || '—';
      };

      const [categoria, subcategoria, familia] = await Promise.all([
        nomes('arm_categorias', produto.categoria_id),
        nomes('arm_subcategorias', produto.subcategoria_id),
        nomes('arm_familias', produto.familia_id),
      ]);

      alvoInfo.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:26px;align-items:flex-start">
          <div>
            <div class="sub">Produto</div>
            <b>${ui.esc(produto.sku)} — ${ui.esc(produto.descricao || descricao)}</b>
          </div>
          <div><div class="sub">Categoria</div><b>${ui.esc(categoria)}</b></div>
          <div><div class="sub">Subcategoria</div><b>${ui.esc(subcategoria)}</b></div>
          <div><div class="sub">Família</div><b>${ui.esc(familia)}</b></div>
        </div>`;
    } catch (erro) {
      alvoInfo.innerHTML = `<span style="color:#b3261e">${ui.esc(erro.message)}</span>`;
    }
  }

  function ligar() {
    alvo.querySelector('#carregar-mais')?.addEventListener('click', () => {
      exibidas += PAGINA;
      desenhar(true);
    });

    for (const tr of alvo.querySelectorAll('tbody tr')) {
      tr.style.cursor = 'pointer';
      tr.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        for (const outra of alvo.querySelectorAll('tbody tr.linha-selecionada')) {
          outra.classList.remove('linha-selecionada');
          outra.style.outline = '';
        }
        tr.classList.add('linha-selecionada');
        tr.style.outline = '2px solid #2563eb';
        tr.style.outlineOffset = '-2px';
        mostrarHistoricoRodape(tr);
        mostrarCategorias(tr);
        mostrarVendas(tr);
        mostrarCadastro(tr);
        mostrarHistorico(tr);
        mostrarCompraVendaProduto(tr);
        mostrarWebProduto(tr);
        mostrarCcgProduto(tr);
      });
    }

    // Botão CP (coluna Embal. Entrada): copia a linha separada por TAB,
    // pronta para colar em colunas do Excel:
    // SKU, DESCRIÇÃO, (coluna vazia), CUSTO ATUAL, VENDA, NOVO PREÇO.
    for (const b of alvo.querySelectorAll('[data-copiar]')) {
      b.addEventListener('click', async () => {
        const linha = linhas.find((x) => x.id === b.dataset.copiar);
        if (!linha) return;
        await aguardarCurvaA();

        const np = calcularNovoPreco(linha, Number(linha.custo_anterior) || 0,
          Number(linha.custo_atual) || 0, contextoRegra(linha));
        const texto = [
          linha.sku || '',
          linha.descricao || '',
          '',
          linha.custo_atual === null || linha.custo_atual === undefined
            ? '' : moeda(linha.custo_atual).replace(/\u00a0/g, ' '),
          'VENDA',
          np.novo === null ? '' : moeda(np.novo).replace(/\u00a0/g, ' '),
        ].join('\t');

        try {
          await navigator.clipboard.writeText(texto);
          ui.toast('Linha copiada.');
        } catch {
          // Sem permissão da área de transferência: caminho antigo.
          const area = document.createElement('textarea');
          area.value = texto;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          const copiou = document.execCommand('copy');
          area.remove();
          ui.toast(copiou ? 'Linha copiada.' : 'Não foi possível copiar.',
            copiou ? undefined : 'erro');
        }
      });
    }

    for (const b of alvo.querySelectorAll('[data-marcar]')) {
      b.addEventListener('click', async () => {
        const linha = linhas.find((x) => x.id === b.dataset.marcar);
        if (!linha) return;

        const novoValor = !linha.marcado;
        b.disabled = true;

        try {
          const { error } = await sb.from('preco_analises')
            .update({ marcado: novoValor }).eq('id', linha.id);
          if (error) throw new Error(error.message);

          linha.marcado = novoValor;

          // atualiza só a linha, sem redesenhar a tabela (não volta ao topo)
          const tr = b.closest('tr');
          if (tr) tr.classList.toggle('linha-marcada', novoValor);

          b.classList.toggle('on', novoValor);
          // o rótulo continua sendo o número da regra; só o estado muda
          b.title = `Regra ${b.textContent} · ${novoValor ? 'Desmarcar linha' : 'Marcar linha em azul'}`;
          b.disabled = false;
        } catch (erro) {
          ui.toast(erro.message, 'erro');
          b.disabled = false;
        }
      });
    }

    for (const b of alvo.querySelectorAll('[data-editar]')) {
      b.addEventListener('click', () => {
        const l = linhas.find((x) => x.id === b.dataset.editar);
        if (l) abrirFormulario(l);
      });
    }
    for (const b of alvo.querySelectorAll('[data-excluir]')) {
      b.addEventListener('click', async () => {
        if (!window.confirm('Excluir esta linha?')) return;
        try {
          await excluir('preco_analises', b.dataset.excluir);
          ui.toast('Linha excluída.');
          await carregar();
        } catch (erro) { ui.toast(erro.message, 'erro'); }
      });
    }
  }

  // ---------------------------------------------------------------- importar
  raiz.querySelector('#importar')?.addEventListener('click', () => {
    const { fechar, corpo } = ui.modal({
      titulo: 'Importar Lista',
      largura: '980px',
      corpo: `
        <div style="display:flex;justify-content:flex-end;margin-bottom:4px">
          <button type="button" id="cancelar-layout">Cancelar</button>
        </div>

        <h2 style="font-size:22px;margin:6px 0 14px;color:#111827">Layout de Importação</h2>

        <div class="tabela-rolagem"><table style="font-size:11.5px">
          <thead><tr>
            ${['DATA', 'LOJA', 'CÓD. FORNEC.', 'DESCRIÇÃO FORNECEDOR', 'Nº NF', 'SÉRIE NF',
              'SKU', 'DESCRIÇÃO', 'CUSTO ANTERIOR', 'MARGEM LUCRO', 'CUSTO ATUAL',
              'CUSTO GERENCIAL', 'PREÇO ON-LINE', 'PREÇO OFF-LINE']
              .map((c) => `<th style="padding:6px 8px;text-align:left;font-size:10px;
                color:#374151;border-bottom:1px solid #e5e7eb">${c}</th>`).join('')}
          </tr></thead>
        </table></div>

        <div style="margin-top:14px;padding:14px 16px;background:#f8fafc;
             border:1px solid #e5e7eb;border-radius:8px;color:#4b5563;font-size:13px;
             line-height:1.55">
          <p style="margin:0 0 8px">A <strong>primeira linha</strong> do arquivo deve conter
            estes títulos — a ordem pode variar, o sistema identifica pelo nome.</p>
          <ul style="margin:0;padding-left:18px">
            <li><strong>SKU</strong> — obrigatório</li>
            <li><strong>DATA</strong> — dd/mm/aaaa ou aaaa-mm-dd</li>
            <li><strong>LOJA</strong> — nome do estabelecimento</li>
            <li>Valores em reais podem usar vírgula (12,90)</li>
            <li>Formatos aceitos: <strong>.xlsx</strong>, <strong>.csv</strong> ou
              <strong>.tsv</strong></li>
          </ul>
          <p style="margin:10px 0 0">
            <strong>Calculados automaticamente:</strong>
            % margem praticada = (preço off-line − custo atual) ÷ preço off-line;
            sugestão de preço = custo atual ÷ (1 − margem lucro%).</p>
        </div>

        <div style="margin-top:16px">
          <button type="button" class="botao-primario" id="btn-importar">Importar lista</button>
        </div>`,
    });

    corpo.querySelector('#cancelar-layout').addEventListener('click', fechar);
    corpo.querySelector('#btn-importar').addEventListener('click', () => {
      fechar();
      raiz.querySelector('#arquivo').click();
    });
  });

  raiz.querySelector('#arquivo').addEventListener('change', async (ev) => {
    const arquivo = ev.target.files?.[0];
    if (!arquivo) return;

    try {
      ui.toast('Lendo arquivo…');
      const linhasArq = await lerArquivo(arquivo);
      if (!linhasArq.length) { ui.toast('Arquivo vazio.', 'erro'); return; }

      const cabecalho = linhasArq[0].map((c) => String(c || '').trim().toUpperCase());
      const acha = (opcoes) => cabecalho.findIndex(
        (h) => opcoes.some((o) => h === o || h.includes(o)));

      const mapa = {
        data: acha(['DATA']),
        loja: acha(['LOJA']),
        cod_fornecedor: acha(['CÓD', 'COD']),
        fornecedor: acha(['DESCRIÇÃO FORNECEDOR', 'DESCRICAO FORNECEDOR', 'FORNECEDOR']),
        numero_nf: acha(['Nº NF', 'N. NF', 'NOTA FISCAL', 'NF']),
        serie_nf: acha(['SÉRIE', 'SERIE']),
        sku: acha(['SKU']),
        descricao: acha(['DESCRIÇÃO', 'DESCRICAO']),
        custo_anterior: acha(['CUSTO ANTERIOR']),
        margem_lucro: acha(['MARGEM LUCRO', 'LUCRO CADASTRO', 'MARGEM']),
        custo_atual: acha(['CUSTO ATUAL', 'CUSTO DA NOTA']),
        custo_gerencial: acha(['CUSTO GERENCIAL']),
        preco_online: acha(['ON-LINE', 'ONLINE']),
        preco_offline: acha(['OFF-LINE', 'OFFLINE']),
      };

      const registros = [];
      for (const linha of linhasArq.slice(1)) {
        const pega = (campo) => (mapa[campo] >= 0 ? linha[mapa[campo]] : '');
        const sku = String(pega('sku') || '').trim();
        if (!sku) continue;

        const brutoData = String(pega('data') || '').trim();
        let data = null;
        const br = brutoData.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (br) data = `${br[3]}-${br[2]}-${br[1]}`;
        else if (/^\d{4}-\d{2}-\d{2}/.test(brutoData)) data = brutoData.slice(0, 10);

        const custo_atual = numero(pega('custo_atual'));
        const margem_lucro = numero(pega('margem_lucro'));
        const preco_offline = numero(pega('preco_offline'));
        const preco_online = numero(pega('preco_online'));

        registros.push({
          data: data || new Date().toISOString().slice(0, 10),
          loja: String(pega('loja') || '').trim() || null,
          cod_fornecedor: String(pega('cod_fornecedor') || '').trim() || null,
          fornecedor: String(pega('fornecedor') || '').trim() || null,
          numero_nf: String(pega('numero_nf') || '').trim() || null,
          serie_nf: String(pega('serie_nf') || '').trim() || null,
          sku,
          descricao: String(pega('descricao') || '').trim() || null,
          custo_anterior: numero(pega('custo_anterior')),
          margem_lucro,
          custo_atual,
          custo_gerencial: numero(pega('custo_gerencial')),
          preco_online,
          preco_offline,
          margem_praticada: calcularMargem(custo_atual, preco_offline || preco_online),
          sugestao_preco: calcularSugestao(custo_atual, margem_lucro),
        });
      }

      if (!registros.length) { ui.toast('Nenhuma linha válida (SKU).', 'erro'); return; }

      let inseridos = 0;
      for (let i = 0; i < registros.length; i += 100) {
        const lote = registros.slice(i, i + 100);
        const { error } = await sb.from('preco_analises').insert(lote);
        if (error) throw new Error(error.message);
        inseridos += lote.length;
      }

      ui.toast(`${inseridos} linha(s) importada(s).`);
      await carregar();
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    } finally {
      ev.target.value = '';
    }
  });

  // -------------------------------------------------------- análise completa
  raiz.querySelector('#analise-completa')?.addEventListener('click', async () => {
    if (!dataFiltro) {
      ui.toast('Selecione um dia no filtro Data para gerar a Análise Completa.', 'erro');
      campoData.focus();
      return;
    }

    if (ocupado) return;
    ocupado = true;
    const botao = raiz.querySelector('#analise-completa');
    const textoOriginal = botao.textContent;
    botao.disabled = true;
    botao.textContent = 'Gerando…';

    try {
      const data = await buscarAnalises((q) => q.eq('data', dataFiltro));
      if (!data?.length) {
        ui.toast('Nenhum movimento nesse dia.', 'erro');
        return;
      }

      const resposta = await fetch(`assets/relatorio.html?v=${Date.now()}`);
      const template = await resposta.text();

      const dia = Number(dataFiltro.slice(8, 10));
      const num = (x) => (x === null || x === undefined ? 0 : Number(x));

      const linhas = data.map((l) => {
        const empresa = Number((l.loja || '').match(/LOJA\s*(\d+)/i)?.[1] || 0);
        const nota = `${l.numero_nf || ''}/${l.serie_nf || ''}`;
        return `[${dia},${empresa},${JSON.stringify(String(l.sku || ''))},`
          + `${JSON.stringify(l.descricao || '')},${JSON.stringify(l.fornecedor || '')},`
          + `${JSON.stringify(nota)},${num(l.custo_anterior)},${num(l.margem_lucro)},`
          + `${num(l.custo_atual)},${num(l.margem_praticada)},${num(l.sugestao_preco)},`
          + `${num(l.custo_gerencial)},${num(l.preco_online)},${num(l.preco_offline)}]`;
      });

      const inicioArray = template.indexOf('[', template.indexOf('const D='));
      if (inicioArray < 0) throw new Error('Template do relatório inválido.');

      // percorre o array respeitando strings para achar o fechamento
      let nivel = 0;
      let emTexto = false;
      let escape = false;
      let fimArray = -1;

      for (let i = inicioArray; i < template.length; i += 1) {
        const ch = template[i];
        if (emTexto) {
          if (escape) escape = false;
          else if (ch === '\\') escape = true;
          else if (ch === '"') emTexto = false;
          continue;
        }
        if (ch === '"') emTexto = true;
        else if (ch === '[') nivel += 1;
        else if (ch === ']') {
          nivel -= 1;
          if (nivel === 0) { fimArray = i; break; }
        }
      }

      if (fimArray < 0) throw new Error('Template do relatório inválido.');

      let html = template.slice(0, inicioArray)
        + `[${linhas.join(',')}]`
        + template.slice(fimArray + 1);

      const br = dataFiltro.split('-');
      const rotuloDia = `${br[2]}/${br[1]}/${br[0]}`;
      html = html.replace(/<select id="fd">[\s\S]*?<\/select>/,
        `<select id="fd"><option value="${dia}">${rotuloDia}</option></select>`);

      const janela = window.open('', '_blank');
      if (!janela) { ui.toast('Libere pop-ups para ver o relatório.', 'erro'); return; }
      janela.document.write(html);
      janela.document.close();
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    } finally {
      ocupado = false;
      botao.disabled = false;
      botao.textContent = textoOriginal;
    }
  });

  // ---------------------------------------------------------------- impressão
  raiz.querySelector('#imprimir')?.addEventListener('click', async () => {
    if (ocupado) return;
    ocupado = true;
    const janela = window.open('', '_blank');
    if (!janela) { ocupado = false; ui.toast('Libere pop-ups para imprimir.', 'erro'); return; }

    try {
      await aguardarCurvaA();
      const lista = filtradas();
      if (!lista.length) { janela.close(); ui.toast('Nada para imprimir.', 'erro'); return; }

      const totalCusto = lista.reduce((s, l) => s + (Number(l.custo_atual) || 0), 0);
      const abaixo = lista.filter((l) => (Number(l.margem_praticada) || 0)
        < (Number(l.margem_lucro) || 0)).length;

      const linhasHtml = lista.map((l) => `<tr>
        <td>${dataBR(l.data)}</td>
        <td>${siglaLoja(l.loja)}</td>
        <td>${l.cod_fornecedor || ''}</td>
        <td>${l.fornecedor || ''}</td>
        <td class="mono">${l.sku || ''}</td>
        <td>${l.descricao || ''}</td>
        <td>${l.embal_entrada || ''}</td>
        <td class="num">${l.qtd_nf_entrada === null || l.qtd_nf_entrada === undefined ? ''
          : Number(l.qtd_nf_entrada).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}</td>
        ${(() => {
          const np = calcularNovoPreco(l, Number(l.custo_anterior) || 0,
            Number(l.custo_atual) || 0, contextoRegra(l));
          const fmt = (v) => (v === null ? '' : moeda(v));
          return `<td class="num">${fmt(np.novo)}</td><td class="num">${fmt(np.sugestao)}</td>`;
        })()}
        <td class="num">${l.custo_gerencial === null ? '' : moeda(l.custo_gerencial)}</td>
        <td class="num">${l.custo_anterior === null ? '' : moeda(l.custo_anterior)}</td>
        <td class="num">${l.custo_atual === null ? '' : moeda(l.custo_atual)}</td>
        <td class="num">${l.custo_anterior === null || l.custo_atual === null ? ''
          : moeda((Number(l.custo_atual) || 0) - (Number(l.custo_anterior) || 0))}</td>
        <td class="num">${(() => {
          const a = Number(l.custo_anterior) || 0;
          const b = Number(l.custo_atual) || 0;
          if (!a) return '';
          const p = ((b - a) / a) * 100;
          return `${p > 0 ? '+' : ''}${p.toFixed(2).replace('.', ',')}%`;
        })()}</td>
        <td class="num">${pct(l.margem_lucro)}</td>
        <td class="num ${(Number(l.margem_praticada) || 0) < (Number(l.margem_lucro) || 0)
          ? 'zero' : ''}">${pct(l.margem_praticada)}</td>
        <td class="num">${l.sugestao_preco === null ? '' : moeda(l.sugestao_preco)}</td>
        <td class="num">${l.preco_online === null ? '' : moeda(l.preco_online)}</td>
        <td class="num">${(() => { const d = difOnAnt(l); return d === null ? '' : moeda(d); })()}</td>
        <td>${l.numero_nf || ''}</td>
        <td>${l.serie_nf || ''}</td>
      </tr>`).join('');

      const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>Análise de Alteração de Preço de Venda</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:22px 24px;font-family:"Segoe UI",Arial,sans-serif;color:#111827;
       font-size:9.5px}
  h1{font-size:18px;margin:0 0 4px;color:#0f2744}
  .sub{color:#6b7280;font-size:9px}
  .topo{display:flex;justify-content:space-between;border-bottom:2px solid #0f2744;
        padding-bottom:8px;margin-bottom:12px}
  table{width:100%;border-collapse:collapse}
  th,td{border:1px solid #d1d5db;padding:3px 5px;text-align:left}
  th{background:#0f2744;color:#fff;font-size:8px;text-transform:uppercase}
  td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
  td.mono{font-family:ui-monospace,Consolas,monospace}
  td.zero{color:#b3261e;font-weight:700;background:#fdecea}
  tfoot td{background:#e5e7eb;font-weight:700}
  .rodape{margin-top:8px;font-size:8.5px;color:#6b7280}
  @page{size:A4 landscape;margin:8mm}
</style></head><body>
  <div class="topo">
    <div><h1>Análise de Alteração de Preço de Venda</h1>
      <div class="sub">${lista.length} linha(s)${lojaFiltro ? ` · ${lojaFiltro}` : ''}${
        resumoFiltros} · ${abaixo} abaixo da margem cadastrada</div></div>
    <div class="sub" style="text-align:right">Emissão: ${
      new Date().toLocaleDateString('pt-BR')}</div>
  </div>
  <table>
    <thead><tr>
      <th>Data</th><th>Loja</th><th>Cód. Forn.</th><th>Descrição fornecedor</th>
      <th>SKU</th><th>Descrição</th>
      <th>Embal. Entrada</th>
      <th class="num">Qtd NF Entrada</th>
      <th class="num">Novo Preço</th>
      <th class="num">Sugestão Diferença</th>
      <th class="num">Custo gerencial</th>
      <th class="num">Custo anterior</th><th class="num">Custo atual</th>
      <th class="num">Difere. At-Ant.</th>
      <th class="num">Variação (%)</th><th class="num">Margem alvo</th>
      <th class="num">Margem praticada</th>
      <th class="num">Sugestão</th>
      <th class="num">Preço on-line</th><th class="num">P. on-line - cust. ant.</th>
      <th>Nº NF</th><th>Série</th>
    </tr></thead>
    <tbody>${linhasHtml}</tbody>
    <tfoot><tr><td colspan="12">Custo atual total</td>
      <td class="num">${moeda(totalCusto)}</td>
      <td colspan="9"></td></tr></tfoot>
  </table>
  <div class="rodape">Gerado pelo sistema Análise de Preço de Venda em ${
    new Date().toLocaleString('pt-BR')}.</div>
  <script>window.onload = function () { window.print(); };<\/script>
</body></html>`;

      janela.document.write(html);
      janela.document.close();
    } finally {
      ocupado = false;
    }
  });

  // ---------------------------------------------------------------- excel
  raiz.querySelector('#exportar')?.addEventListener('click', async () => {
    if (ocupado) return;
    ocupado = true;

    try {
      await aguardarCurvaA();
      const lista = filtradas();
      if (!lista.length) { ui.toast('Nada para exportar.', 'erro'); return; }

      const dados = [['DATA', 'LOJA', 'CÓD. FORNEC.', 'DESCRIÇÃO FORNECEDOR',
        'SKU', 'DESCRIÇÃO', 'EMBAL. ENTRADA', 'QTD NF ENTRADA', 'NOVO PREÇO', 'SUGESTÃO DIFERENÇA',
        'CUSTO GERENCIAL', 'CUSTO ANTERIOR',
        'CUSTO ATUAL', 'DIFERE. AT-ANT.', 'VARIAÇÃO (%)', 'MARGEM ALVO (%)',
        '% MARGEM PRATICADA',
        'SUGESTÃO DE PREÇO', 'PREÇO ON-LINE', 'P. ON-LINE - CUST. ANT',
        'Nº NF', 'SÉRIE NF']];

      for (const l of lista) {
        const anterior = Number(l.custo_anterior) || 0;
        const atual = Number(l.custo_atual) || 0;
        const variacaoPct = anterior ? ((atual - anterior) / anterior) * 100 : 0;
        const dOnAnt = difOnAnt(l);
        const np = calcularNovoPreco(l, anterior, atual, contextoRegra(l));

        dados.push([
          dataBR(l.data), siglaLoja(l.loja), l.cod_fornecedor || '', l.fornecedor || '',
          l.sku || '', l.descricao || '',
          l.embal_entrada || '',
          l.qtd_nf_entrada === null || l.qtd_nf_entrada === undefined ? '' : Number(l.qtd_nf_entrada),
          np.novo === null ? '' : Number(np.novo.toFixed(2)),
          np.sugestao === null ? '' : Number(np.sugestao.toFixed(2)),
          Number(l.custo_gerencial) || 0, anterior, atual,
          Number((atual - anterior).toFixed(4)), Number(variacaoPct.toFixed(2)),
          Number(l.margem_lucro) || 0, Number(l.margem_praticada) || 0,
          Number(l.sugestao_preco) || 0,
          Number(l.preco_online) || 0, dOnAnt === null ? '' : Number(dOnAnt.toFixed(2)),
          l.numero_nf || '', l.serie_nf || '',
        ]);
      }

      const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
      const planilha = XLSX.utils.aoa_to_sheet(dados);
      planilha['!cols'] = [{ wch: 11 }, { wch: 8 }, { wch: 13 }, { wch: 30 },
        { wch: 10 }, { wch: 40 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 14 },
        { wch: 13 }, { wch: 13 }, { wch: 13 }, { wch: 15 }, { wch: 12 },
        { wch: 13 }, { wch: 16 }, { wch: 15 }, { wch: 13 }, { wch: 16 },
        { wch: 10 }, { wch: 8 }];

      const livro = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(livro, planilha, 'Análise de preço');

      const bytes = XLSX.write(livro, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `analise-preco-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);

      ui.toast(`${lista.length} linha(s) exportada(s).`);
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    } finally {
      ocupado = false;
    }
  });

  // ---------------------------------------------------------- exportar resumo
  // Planilha modelo "AJUSTE DE PREÇO - MODELO" (aba RESUMO), cópia em
  // assets/modelo-resumo.xlsx: preenche Loja (D), SKU (E), Descrição (F),
  // Custo = CUSTO ATUAL (H) e Preço de Venda = NOVO PREÇO (J) de todos os
  // produtos com NOVO PREÇO > 0 da data selecionada (linhas filtradas),
  // gera o Excel e publica no repositório temporario, abrindo o link.
  raiz.querySelector('#exportar-resumo')?.addEventListener('click', async () => {
    if (ocupado) return;
    ocupado = true;
    try {
      await aguardarCurvaA();
      const lista = filtradas()
        .map((l) => ({ l, np: calcularNovoPreco(l, Number(l.custo_anterior) || 0,
          Number(l.custo_atual) || 0, contextoRegra(l)) }))
        .filter(({ np }) => np.novo !== null && np.novo > 0);
      if (!lista.length) {
        ui.toast('Nenhum produto com NOVO PREÇO > 0 na data selecionada.', 'erro');
        return;
      }
      ui.toast(`Gerando resumo com ${lista.length} produto(s)…`);

      if (!window.ExcelJS) {
        await new Promise((ok, erro) => {
          const s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
          s.onload = ok; s.onerror = erro;
          document.head.appendChild(s);
        });
      }
      const modelo = await fetch('assets/modelo-resumo.xlsx?v=20261214a');
      if (!modelo.ok) throw new Error('Modelo do resumo não encontrado.');
      const livro = new window.ExcelJS.Workbook();
      await livro.xlsx.load(await modelo.arrayBuffer());
      livro.created = new Date();
      livro.modified = new Date();
      const ws = livro.getWorksheet('RESUMO') || livro.worksheets[0];

      const dataSel = raiz.querySelector('#filtro-data')?.value
        || lista.map(({ l }) => String(l.data).slice(0, 10)).sort().pop();
      if (dataSel) {
        const [a, m, d] = dataSel.split('-').map(Number);
        ws.getCell('B8').value = new Date(a, m - 1, d);
      }
      lista.forEach(({ l, np }, i) => {
        const r = 9 + i;
        ws.getCell(`D${r}`).value = siglaLoja(l.loja);
        ws.getCell(`E${r}`).value = Number(l.sku) || l.sku || '';
        ws.getCell(`F${r}`).value = l.descricao || '';
        ws.getCell(`H${r}`).value = Number(l.custo_atual) || 0;
        ws.getCell(`J${r}`).value = Number(np.novo.toFixed(2));
        ws.getCell(`L${r}`).value = { formula: `IFERROR(J${r}-H${r})` };
        ws.getCell(`N${r}`).value = { formula: `IFERROR((L${r}/J${r})*100)` };
        ws.getCell(`P${r}`).value = { formula: `IFERROR((L${r}/H${r})*100)` };
        ws.getCell(`X${r}`).value = { formula: `IFERROR(V${r}+H${r})` };
      });
      const bytes = await livro.xlsx.writeBuffer();

      const { data: cfg, error: erroCfg } = await sb.from('config_publicacao')
        .select('github_token').eq('id', 1).maybeSingle();
      if (erroCfg || !cfg?.github_token) {
        throw new Error('Token de publicação não configurado.');
      }
      const agora = new Date();
      const dois = (n) => String(n).padStart(2, '0');
      const carimbo = `${agora.getFullYear()}${dois(agora.getMonth() + 1)}${dois(agora.getDate())}`
        + `-${dois(agora.getHours())}${dois(agora.getMinutes())}${dois(agora.getSeconds())}`;
      const nome = `resumo-ajuste-preco-${carimbo}.xlsx`;
      const u8 = new Uint8Array(bytes);
      let binario = '';
      for (let i = 0; i < u8.length; i += 32768) {
        binario += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
      }
      const resposta = await fetch(
        `https://api.github.com/repos/jmarysystems/temporario/contents/${nome}`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${cfg.github_token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ message: `Resumo ajuste de preço ${nome}`,
            content: btoa(binario) }),
        });
      if (!resposta.ok) {
        const erro = await resposta.json().catch(() => ({}));
        throw new Error(erro.message || `GitHub ${resposta.status}`);
      }
      const url = `https://www.jmarysystems.com.br/temporario/${nome}`;
      ui.toast(`Resumo com ${lista.length} produto(s) publicado. Aguardando o link…`);
      // GitHub Pages leva alguns segundos para servir o arquivo novo;
      // espera responder 200 antes de abrir (senão abre 404).
      const limite = Date.now() + 180000;
      while (Date.now() < limite) {
        try {
          const r = await fetch(`${url}?v=${Date.now()}`, { cache: 'no-store' });
          if (r.ok) break;
        } catch { /* ainda publicando */ }
        await new Promise((ok) => { setTimeout(ok, 5000); });
      }
      // baixa direto do GitHub (temporario)
      ui.toast(`Resumo com ${lista.length} produto(s) pronto. Baixando…`);
      const a = document.createElement('a');
      a.href = url;
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    } finally {
      ocupado = false;
    }
  });

  // ---------------------------------------------------------------- filtros
  let temporizador = null;
  const aoDigitar = (campo, aplicar) => {
    campo.addEventListener('input', () => {
      clearTimeout(temporizador);
      temporizador = setTimeout(() => { aplicar(campo.value); desenhar(); }, 250);
    });
  };

  for (const aba of raiz.querySelectorAll('[data-aba]')) {
    aba.addEventListener('click', () => {
      for (const b of raiz.querySelectorAll('[data-aba]')) {
        const ativa = b === aba;
        b.classList.toggle('ativa', ativa);
        b.setAttribute('aria-selected', String(ativa));
      }
      raiz.querySelector('#aba-basicos')
        .classList.toggle('oculto', aba.dataset.aba !== 'basicos');
      raiz.querySelector('#aba-complementos')
        .classList.toggle('oculto', aba.dataset.aba !== 'complementos');
    });
  }

  aoDigitar(campoSku, (valor) => { skuFiltro = valor; });
  aoDigitar(campoDescricao, (valor) => { descricaoFiltro = valor; });
  aoDigitar(campoFornecedor, (valor) => { fornecedorFiltro = valor; });

  selLoja.addEventListener('change', () => { lojaFiltro = selLoja.value; desenhar(); });
  selCategoria?.addEventListener('change', () => {
    categoriaFiltro = selCategoria.value;
    preencherClassificacoes();
    desenhar();
  });
  selSubcategoria?.addEventListener('change', () => {
    subcategoriaFiltro = selSubcategoria.value; desenhar();
  });
  selFamilia?.addEventListener('change', () => {
    familiaFiltro = selFamilia.value; preencherClassificacoes(); desenhar();
  });
  catSelCategoria?.addEventListener('change', () => {
    categoriaFiltro = catSelCategoria.value;
    preencherClassificacoes();
    desenhar();
  });
  catSelSubcategoria?.addEventListener('change', () => {
    subcategoriaFiltro = catSelSubcategoria.value;
    preencherClassificacoes();
    desenhar();
  });
  catCampoFamilia?.addEventListener('change', () => {
    familiaFiltro = catCampoFamilia.value.trim();
    preencherClassificacoes();
    desenhar();
  });
  campoData.addEventListener('change', async () => {
    dataFiltro = campoData.value;
    try {
      // Sem dia selecionado volta para o último dia com dados.
      if (!dataFiltro) {
        dataFiltro = await ultimoDiaComDados();
        campoData.value = dataFiltro;
        if (!dataFiltro) { desenhar(); return; }
      }
      await carregarDia(dataFiltro);
    } catch (erro) {
      ui.toast(`Não foi possível carregar o dia: ${erro.message}`, 'erro');
      desenhar();
    }
  });
  selVariacao.addEventListener('change', () => { variacao = selVariacao.value; desenhar(); });
  selPeriodo.addEventListener('change', () => { periodo = selPeriodo.value; desenhar(); });
  selOrdenar.addEventListener('change', () => { ordenar = selOrdenar.value; desenhar(); });

  await carregar();
}

// ------------------------------------------------------------------ arquivo
async function lerArquivo(arquivo) {
  const nome = arquivo.name.toLowerCase();

  if (nome.endsWith('.xlsx') || nome.endsWith('.xls')) {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const buffer = await arquivo.arrayBuffer();
    const livro = XLSX.read(buffer, { type: 'array' });
    const planilha = livro.Sheets[livro.SheetNames[0]];
    return XLSX.utils.sheet_to_json(planilha, { header: 1, blankrows: false, raw: false });
  }

  const texto = await arquivo.text();
  return texto.split(/\r?\n/).filter((l) => l.trim()).map((linha) => {
    if (linha.includes('\t')) return linha.split('\t');
    if (linha.includes(';')) return linha.split(';');
    return linha.split(',');
  });
}
