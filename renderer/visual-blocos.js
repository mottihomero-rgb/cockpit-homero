/* Leva 13, G1 (20/10/2026): respostas que DESENHAM. Gráfico e diagrama no meio da conversa.

   A IA escreve um bloco de código com a linguagem certa e o Cockpit desenha no lugar dele:

   1. GRÁFICO — bloco ```grafico com JSON SÓ DE DADOS (nada de função, nada de código):

      ```grafico
      {
        "tipo": "barra",
        "titulo": "Faturamento por mês",
        "rotulos": ["Jan", "Fev", "Mar"],
        "series": [
          { "nome": "2025", "valores": [12000, 15500.5, 9800] },
          { "nome": "2026", "valores": [14000, 17250, null] }
        ],
        "unidade": "R$"
      }
      ```

      tipo ........ "barra" | "barra-horizontal" | "linha" | "area" | "pizza" | "rosca" | "dispersao"
                    (também aceita os nomes em inglês e com acento: bar, line, pie, doughnut,
                    scatter, "área", "dispersão")
      titulo ...... texto curto (opcional, até 120 letras)
      rotulos ..... os nomes do eixo X (barra/linha/area) ou das fatias (pizza/rosca); até 500
      series ...... até 8 séries; cada uma { "nome": "...", "valores": [número ou null, ...] }
                    com um valor por rótulo (null = sem dado). Pizza/rosca: UMA série só, sem
                    negativos; mais de 8 fatias juntam as menores em "Outros".
                    Dispersão: { "nome": "...", "pontos": [[x, y], ...] } (até 500 pontos).
      unidade ..... "R$" (vira R$ 1.234,56), "US$", "€", "%" (12,5 vira 12,5%) ou um texto
                    curto que vai depois do número ("leads" → 1.234 leads). Opcional.
      casas ....... casas decimais fixas, de 0 a 4 (opcional)
      eixoX/eixoY . nome dos eixos (opcional)
      empilhado ... true empilha as barras ou as áreas (opcional)
      Chave desconhecida é ignorada. Valor que não é número (ex.: "1.234,56" entre aspas)
      reprova o bloco: ele aparece como código, com um aviso discreto.

   2. DIAGRAMA — bloco ```mermaid (fluxograma, sequência, linha do tempo, gantt, organograma,
      pizza, estados...). Desenha em modo estrito: sem HTML vindo da IA (htmlLabels desligado),
      sem clique, sem link para fora; as linhas %%{init}%% e o cabeçalho "---" de configuração
      são descartados (a IA não muda o tema nem a segurança).

   Como chega na tela (quem chama é o app.js, sempre com typeof … === 'function'):
   - prepararMarkedVisual(marked, renderer): o marked passa a devolver, para esses dois blocos,
     um cartão .vb com o marcador "desenhando…" e o código guardado num <pre> escondido.
   - desenharVisuais(nós, { guardados }): desenha os cartões que ainda não foram desenhados.
     O app.js só chama isso no texto que JÁ FECHOU (a parte fixa do streaming, o texto final e
     a conversa reaberta). A ponta que ainda está chegando é refeita a cada pedaço e nunca é
     desenhada: ali o cartão fica no "desenhando…" — nada de redesenhar a cada token.
   - guardarVisuais(el) antes do innerHTML do texto final: o desenho que já estava pronto é
     reaproveitado (mesma fonte → mesmo nó), então o fim do turno não pisca nem pula a rolagem.
   - Bibliotecas locais (vendor/chart.umd.min.js e vendor/mermaid.min.js), carregadas só na
     primeira vez que aparece um bloco: o app abre tão rápido quanto antes. Funcionam com a CSP
     script-src 'self' (sem eval) — tests/leva13-electron.cjs confere no Electron de verdade.

   Para os próximos grupos (G2 "virar gráfico"/exportar, G4 instrução para a IA) o que vale é o
   objeto window.VisualBlocos no fim do arquivo: validarGrafico, blocoDeGrafico, criarCartao,
   desenharVisuais, esperarDesenhos, formatarValor, textoFormatoGrafico, textoFormatoMermaid,
   instrucaoParaIA. */

const VB_TIPOS_GRAFICO = ['barra', 'barra-horizontal', 'linha', 'area', 'pizza', 'rosca', 'dispersao'];
const VB_APELIDOS = {
  barra: 'barra', linha: 'linha',
  bar: 'barra', barras: 'barra', coluna: 'barra', colunas: 'barra',
  'barra-horizontal': 'barra-horizontal', 'barras-horizontais': 'barra-horizontal', horizontal: 'barra-horizontal', 'bar-horizontal': 'barra-horizontal',
  line: 'linha', linhas: 'linha', area: 'area', areas: 'area',
  pie: 'pizza', pizza: 'pizza', torta: 'pizza', rosca: 'rosca', doughnut: 'rosca', donut: 'rosca',
  scatter: 'dispersao', dispersao: 'dispersao', pontos: 'dispersao',
};
const VB_LIMITES = { fonte: 100000, series: 8, pontos: 500, rotulo: 80, titulo: 120, nome: 60, unidade: 20, eixo: 60, fatias: 8, mermaid: 50000 };
const VB_LINGUAS = { grafico: 'grafico', 'gráfico': 'grafico', chart: 'grafico', mermaid: 'mermaid' };
const VB_ABERTO = 'cockpit-aberto';   // marca que o walkTokens põe no bloco que não fechou
/* G3: outros tipos de bloco que entram pelo mesmo caminho (hoje só a mini página, ```artefato,
   do mini-pagina.js). Cada um traz { linguas, html(codigo, aberto), montar(cartao), texto() }:
   o cartão nasce com o marcador, só é montado quando o bloco fecha, e o guardarVisuais
   reaproveita o cartão pela fonte, como no gráfico. */
const VB_EXTRAS = {};
function registrarTipo(tipo, def) {
  if (!tipo || !def || typeof def.html !== 'function' || typeof def.montar !== 'function') return false;
  VB_EXTRAS[tipo] = def;
  for (const l of def.linguas || [tipo]) VB_LINGUAS[String(l).toLowerCase()] = tipo;
  return true;
}

/* paleta categórica validada (skill dataviz: 8 posições em ordem fixa, claro e escuro) */
const VB_PALETA = {
  claro: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
  escuro: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'],
};

const vbSemAcento = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const vbEscapar = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const vbTexto = (v, max) => {
  if (v == null) return '';
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
};
const vbNumero = (v) => typeof v === 'number' && Number.isFinite(v);

/* ---------------- validação do JSON do gráfico ----------------
   Recebe o texto do bloco (ou um objeto já pronto, que é o caminho do G2) e devolve
   { ok: true, spec } com tudo normalizado, ou { ok: false, erro } com uma frase curta. */
function validarGrafico(entrada) {
  let d = entrada;
  if (typeof entrada === 'string') {
    if (entrada.length > VB_LIMITES.fonte) return { ok: false, erro: 'o gráfico é grande demais' };
    try { d = JSON.parse(entrada); } catch { return { ok: false, erro: 'o JSON do gráfico está mal escrito' }; }
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, erro: 'o gráfico precisa ser um objeto { … }' };
  const tipo = VB_APELIDOS[vbSemAcento(d.tipo).replace(/\s+/g, '-')];
  if (!tipo) return { ok: false, erro: 'tipo de gráfico desconhecido (use ' + VB_TIPOS_GRAFICO.join(', ') + ')' };
  const spec = { tipo };
  const titulo = vbTexto(d.titulo, VB_LIMITES.titulo);
  if (titulo === null) return { ok: false, erro: 'o título precisa ser texto' };
  if (titulo) spec.titulo = titulo;
  for (const [k, max] of [['unidade', VB_LIMITES.unidade], ['eixoX', VB_LIMITES.eixo], ['eixoY', VB_LIMITES.eixo]]) {
    const t = vbTexto(d[k], max);
    if (t === null) return { ok: false, erro: k + ' precisa ser texto' };
    if (t) spec[k] = t;
  }
  if (d.casas != null) {
    if (!Number.isInteger(d.casas) || d.casas < 0 || d.casas > 4) return { ok: false, erro: 'casas vai de 0 a 4' };
    spec.casas = d.casas;
  }
  if (d.empilhado != null && typeof d.empilhado !== 'boolean') return { ok: false, erro: 'empilhado é true ou false' };
  spec.empilhado = d.empilhado === true && ['barra', 'barra-horizontal', 'area'].includes(tipo);
  if (!Array.isArray(d.series) || !d.series.length) return { ok: false, erro: 'falta a lista "series"' };
  if (d.series.length > VB_LIMITES.series) return { ok: false, erro: 'no máximo ' + VB_LIMITES.series + ' séries' };

  if (tipo === 'dispersao') {
    spec.series = [];
    for (let i = 0; i < d.series.length; i++) {
      const s = d.series[i];
      if (!s || typeof s !== 'object') return { ok: false, erro: 'série ' + (i + 1) + ' inválida' };
      const nome = vbTexto(s.nome, VB_LIMITES.nome);
      if (nome === null) return { ok: false, erro: 'o nome da série ' + (i + 1) + ' precisa ser texto' };
      const crus = Array.isArray(s.pontos) ? s.pontos : Array.isArray(s.valores) ? s.valores : null;
      if (!crus || !crus.length) return { ok: false, erro: 'a série ' + (i + 1) + ' não tem pontos' };
      if (crus.length > VB_LIMITES.pontos) return { ok: false, erro: 'no máximo ' + VB_LIMITES.pontos + ' pontos por série' };
      const pontos = [];
      for (const p of crus) {
        const x = Array.isArray(p) ? p[0] : p && p.x, y = Array.isArray(p) ? p[1] : p && p.y;
        if (!vbNumero(x) || !vbNumero(y)) return { ok: false, erro: 'ponto que não é número na série ' + (i + 1) };
        pontos.push([x, y]);
      }
      spec.series.push({ nome: nome || 'Série ' + (i + 1), pontos });
    }
    return { ok: true, spec };
  }

  if (!Array.isArray(d.rotulos) || !d.rotulos.length) return { ok: false, erro: 'falta a lista "rotulos"' };
  if (d.rotulos.length > VB_LIMITES.pontos) return { ok: false, erro: 'no máximo ' + VB_LIMITES.pontos + ' rótulos' };
  const rotulos = [];
  for (const r of d.rotulos) {
    const t = vbTexto(r, VB_LIMITES.rotulo);
    if (t === null) return { ok: false, erro: 'rótulo que não é texto' };
    rotulos.push(t);
  }
  const pizza = tipo === 'pizza' || tipo === 'rosca';
  if (pizza && d.series.length !== 1) return { ok: false, erro: 'pizza e rosca usam uma série só' };
  spec.rotulos = rotulos;
  spec.series = [];
  for (let i = 0; i < d.series.length; i++) {
    const s = d.series[i];
    if (!s || typeof s !== 'object' || !Array.isArray(s.valores)) return { ok: false, erro: 'a série ' + (i + 1) + ' precisa de "valores"' };
    const nome = vbTexto(s.nome, VB_LIMITES.nome);
    if (nome === null) return { ok: false, erro: 'o nome da série ' + (i + 1) + ' precisa ser texto' };
    if (s.valores.length > rotulos.length) return { ok: false, erro: 'a série ' + (i + 1) + ' tem mais valores que rótulos' };
    const valores = [];
    for (let j = 0; j < rotulos.length; j++) {
      const v = j < s.valores.length ? s.valores[j] : null;
      if (v === null) { if (pizza) return { ok: false, erro: 'pizza sem valor numa fatia' }; valores.push(null); continue; }
      if (!vbNumero(v)) return { ok: false, erro: 'valor que não é número na série ' + (i + 1) };
      if (pizza && v < 0) return { ok: false, erro: 'pizza não aceita valor negativo' };
      valores.push(v);
    }
    spec.series.push({ nome: nome || (d.series.length > 1 ? 'Série ' + (i + 1) : (spec.titulo || 'Valores')), valores });
  }
  // pizza com fatia demais: as maiores ficam, as menores juntam em "Outros" (a paleta tem 8 cores)
  if (pizza && rotulos.length > VB_LIMITES.fatias) {
    const pares = rotulos.map((r, j) => [r, spec.series[0].valores[j]]).sort((a, b) => b[1] - a[1]);
    const ficam = pares.slice(0, VB_LIMITES.fatias - 1);
    const resto = pares.slice(VB_LIMITES.fatias - 1).reduce((t, p) => t + p[1], 0);
    spec.rotulos = ficam.map((p) => p[0]).concat('Outros');
    spec.series[0].valores = ficam.map((p) => p[1]).concat(resto);
  }
  return { ok: true, spec };
}

/* ---------------- números em pt-BR ----------------
   formatarValor(1234.56, 'R$') → "R$ 1.234,56"; (12.5, '%') → "12,5%"; (1234, 'leads') → "1.234 leads".
   compacto: true → "R$ 1,2 mil" a partir de 10 mil; 'sempre' → compacto até no 8 mil (eixos). */
const VB_MOEDAS = { 'R$': 'BRL', 'US$': 'USD', '$': 'USD', 'U$': 'USD', '€': 'EUR' };
function formatarValor(v, unidade, casas, compacto) {
  if (!vbNumero(v)) return '—';
  const u = String(unidade || '').trim();
  const opc = {};
  if (compacto === 'sempre' || (compacto && Math.abs(v) >= 10000)) { opc.notation = 'compact'; opc.maximumFractionDigits = 1; opc.minimumFractionDigits = 0; } // minFrac 0: "18 mil" e não "18,0 mil" (ICU do Node 22 x 24)
  else if (Number.isInteger(casas)) { opc.minimumFractionDigits = casas; opc.maximumFractionDigits = casas; }
  const moeda = VB_MOEDAS[u];
  let txt;
  try {
    if (moeda) {
      if (!opc.notation && !Number.isInteger(casas)) { opc.minimumFractionDigits = compacto && Number.isInteger(v) ? 0 : 2; opc.maximumFractionDigits = 2; }
      txt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: moeda, ...opc }).format(v);
    } else {
      if (!opc.notation && !Number.isInteger(casas)) opc.maximumFractionDigits = 2;
      txt = new Intl.NumberFormat('pt-BR', opc).format(v);
      if (u === '%') txt += '%';
      else if (u) txt += ' ' + u;
    }
  } catch { txt = String(v); }
  return txt.replace(/ | /g, ' ');
}

/* ---------------- o texto que vai para a IA ----------------
   G4: os textos moram no renderer/instrucao-visual.js (window.InstrucaoVisual), o mesmo arquivo
   que o main lê para avisar o Claude e o Codex. Aqui só repassa (sem ele, texto vazio). */
const vbTextos = () => (typeof window !== 'undefined' && window.InstrucaoVisual) || {};
function textoFormatoGrafico() { return typeof vbTextos().textoFormatoGrafico === 'function' ? vbTextos().textoFormatoGrafico() : ''; }
function textoFormatoMermaid() { return typeof vbTextos().textoFormatoMermaid === 'function' ? vbTextos().textoFormatoMermaid() : ''; }
function instrucaoParaIA() {
  const extras = Object.values(VB_EXTRAS).filter((d) => typeof d.texto === 'function').map((d) => d.texto());
  const nomes = ['', '', 'dois', 'três', 'quatro'][2 + extras.length] || String(2 + extras.length);
  return 'O Cockpit desenha ' + nomes + ' tipos de bloco na resposta. Use só quando o visual ajudar de verdade; '
    + 'resposta simples continua em texto.\n' + [textoFormatoGrafico(), textoFormatoMermaid(), ...extras].join('\n');
}

/* ---------------- o cartão (o que o marked devolve) ---------------- */
const VB_ICONES = {
  grafico: '<path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5"/>',
  mermaid: '<rect x="1.75" y="2" width="4.5" height="3.5" rx=".8"/><rect x="9.75" y="10.5" width="4.5" height="3.5" rx=".8"/><path d="M4 5.5v3.25a1 1 0 0 0 1 1h4.75"/>',
  codigo: '<path d="M5.25 4.5L1.75 8l3.5 3.5M10.75 4.5L14.25 8l-3.5 3.5M9.25 3l-2.5 10"/>',
  desenho: '<path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z"/><circle cx="8" cy="8" r="2"/>',
  copiar: '<rect x="5.25" y="5.25" width="8" height="8" rx="1.5"/><path d="M10.75 5.25V3.5a1.25 1.25 0 0 0-1.25-1.25h-6A1.25 1.25 0 0 0 2.25 3.5v6a1.25 1.25 0 0 0 1.25 1.25h1.75"/>',
  cartoes: '<rect x="1.75" y="4.75" width="9.5" height="8.5" rx="1.5"/><path d="M4.25 4.75V4A1.25 1.25 0 0 1 5.5 2.75h7.25A1.25 1.25 0 0 1 14 4v6.5a1.25 1.25 0 0 1-1.25 1.25h-1.5"/>',
  certo: '<path d="M3.5 8.5l3 3 6-6.5"/>',
  // Ampliar (27/10/2026): ⤢, os botões de zoom e o fechar da camada grande
  ampliar: '<path d="M9.5 2.5h4v4M13.5 2.5L9.25 6.75M6.5 13.5h-4v-4M2.5 13.5l4.25-4.25"/>',
  mais: '<path d="M8 3.5v9M3.5 8h9"/>',
  menos: '<path d="M3.5 8h9"/>',
  ajustar: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>',
  fechar: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
};
const vbIco = (n) => '<svg viewBox="0 0 16 16" class="ic" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (VB_ICONES[n] || '') + '</svg>';
const VB_NOME = { grafico: 'Gráfico', mermaid: 'Diagrama' };

/* lingua do bloco → 'grafico' | 'mermaid' | '' ; e se ele ficou aberto (sem a cerca de fechar) */
function vbLinguaDe(info) {
  const partes = String(info || '').trim().split(/\s+/);
  return { tipo: VB_LINGUAS[partes[0].toLowerCase()] || '', aberto: partes.includes(VB_ABERTO) };
}

function htmlBlocoVisual(codigo, info) {
  const { tipo, aberto } = vbLinguaDe(info);
  if (!tipo) return '';
  if (VB_EXTRAS[tipo]) return VB_EXTRAS[tipo].html(String(codigo || '').replace(/\n$/, ''), aberto, info);
  return '<div class="vb vb-' + tipo + (aberto ? ' vb-aberto' : '') + '" data-vb="' + tipo + '">'
    + '<div class="vb-barra"><span class="vb-nome">' + vbIco(tipo) + '<span>' + VB_NOME[tipo] + '</span></span><span class="vb-acoes"></span></div>'
    + '<div class="vb-desenho"><span class="vb-marcador">' + vbIco(tipo) + '<span>desenhando…</span></span></div>'
    + '<pre class="vb-fonte"><code class="language-' + tipo + '">' + vbEscapar(String(codigo || '').replace(/\n$/, '')) + '</code></pre>'
    + '</div>';
}

/* G2: um cartão pronto (ex.: "virar gráfico" de uma tabela). Desenhe com desenharVisuais(el). */
function criarCartao(tipo, fonte) {
  const t = VB_LINGUAS[tipo] || '';
  if (!t) return null;
  const caixa = document.createElement('div');
  caixa.innerHTML = htmlBlocoVisual(typeof fonte === 'string' ? fonte : JSON.stringify(fonte, null, 2), t);
  return caixa.firstChild;
}
function blocoDeGrafico(spec) {
  return '```grafico\n' + JSON.stringify(spec, null, 2) + '\n```';
}

/* liga no marked do app.js: o renderer.code passa a fazer o cartão para grafico/mermaid e o
   walkTokens marca o bloco que ainda não fechou (o resto do código segue no renderer de sempre) */
function prepararMarkedVisual(mk, renderer) {
  if (!mk || !renderer || renderer.__visual) return;
  const padrao = renderer.code.bind(renderer);
  renderer.code = (codigo, info, escapado) => htmlBlocoVisual(codigo, info) || padrao(codigo, info, escapado);
  renderer.__visual = true;
  mk.use({
    walkTokens(t) {
      if (t.type !== 'code' || !t.lang || !vbLinguaDe(t.lang).tipo) return;
      const linhas = String(t.raw || '').replace(/\s+$/, '').split('\n');
      const abre = /^ {0,3}(`{3,}|~{3,})/.exec(linhas[0] || '');
      const fecha = linhas.length > 1 && /^ {0,3}(`{3,}|~{3,})\s*$/.exec(linhas[linhas.length - 1]);
      if (!abre || !fecha || fecha[1][0] !== abre[1][0] || fecha[1].length < abre[1].length) t.lang += ' ' + VB_ABERTO;
    },
  });
}

/* ---------------- carregar as bibliotecas sob demanda ---------------- */
const vbScripts = {};
function vbCarregar(arquivo, global) {
  if (window[global]) return Promise.resolve(window[global]);
  if (!vbScripts[arquivo]) {
    vbScripts[arquivo] = new Promise((ok, falha) => {
      const s = document.createElement('script');
      s.src = arquivo; s.async = true;
      s.onload = () => (window[global] ? ok(window[global]) : falha(new Error('biblioteca vazia')));
      s.onerror = () => { delete vbScripts[arquivo]; falha(new Error('não carregou ' + arquivo)); };
      document.head.appendChild(s);
    });
  }
  return vbScripts[arquivo];
}

const vbEscuro = () => /^dark/.test(document.documentElement.getAttribute('data-theme') || '');
const vbCor = (nome, reserva) => {
  try { return getComputedStyle(document.documentElement).getPropertyValue(nome).trim() || reserva; } catch { return reserva; }
};
const vbAlfa = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
};

/* ---------------- gráfico (Chart.js) ---------------- */
const vbEstado = new WeakMap();   // cartão → { promessa, chart, spec }

function vbAlturaGrafico(spec) {
  if (spec.tipo === 'barra-horizontal') {
    const porLinha = spec.empilhado ? 28 : 28 * Math.max(1, spec.series.length * 0.7);
    return Math.round(Math.max(220, Math.min(560, porLinha * spec.rotulos.length + 90)));
  }
  return spec.tipo === 'pizza' || spec.tipo === 'rosca' ? 300 : 290;
}

function configDoGrafico(spec) {
  const escuro = vbEscuro();
  const cores = escuro ? VB_PALETA.escuro : VB_PALETA.claro;
  const tinta1 = vbCor('--label-1', escuro ? '#f0efec' : '#0b0b0b');
  const tinta2 = vbCor('--label-2', escuro ? '#c3c2b7' : '#52514e');
  const grade = vbCor('--separator', escuro ? '#2c2c2a' : '#e1e0d9');
  const fundo = vbCor('--code-bg', escuro ? '#1a1a19' : '#fcfcfb');
  const fonte = vbCor('--font-sans', '-apple-system, BlinkMacSystemFont, sans-serif');
  const u = spec.unidade, casas = spec.casas;
  const fmt = (v) => formatarValor(v, u, casas);
  const pizza = spec.tipo === 'pizza' || spec.tipo === 'rosca';
  const horizontal = spec.tipo === 'barra-horizontal';
  const area = spec.tipo === 'area';
  const linha = spec.tipo === 'linha' || area;
  const muitos = spec.rotulos && spec.rotulos.length > 40;
  // eixo de um gráfico com números grandes fala tudo em "mil"/"mi" (nada de R$ 18 mil ao lado de R$ 8.000)
  const maior = Math.max(0, ...spec.series.flatMap((s) => (s.valores || (s.pontos || []).map((p) => p[1])).map((v) => Math.abs(v || 0))));
  const modoEixo = maior >= 10000 ? 'sempre' : true;
  let type = { barra: 'bar', 'barra-horizontal': 'bar', linha: 'line', area: 'line', pizza: 'pie', rosca: 'doughnut', dispersao: 'scatter' }[spec.tipo];
  let datasets;
  if (pizza) {
    datasets = [{ label: spec.series[0].nome, data: spec.series[0].valores, backgroundColor: spec.rotulos.map((_, i) => cores[i % cores.length]),
      borderColor: fundo, borderWidth: 2, hoverOffset: 4 }];
  } else if (spec.tipo === 'dispersao') {
    datasets = spec.series.map((s, i) => ({ label: s.nome, data: s.pontos.map(([x, y]) => ({ x, y })), backgroundColor: cores[i], borderColor: fundo,
      borderWidth: 1, pointRadius: 4, pointHoverRadius: 6 }));
  } else {
    datasets = spec.series.map((s, i) => {
      const c = cores[i];
      if (linha) {
        return { label: s.nome, data: s.valores, borderColor: c, backgroundColor: area ? vbAlfa(c, spec.empilhado ? 0.55 : 0.18) : c,
          fill: area ? (spec.empilhado && i > 0 ? '-1' : 'origin') : false, borderWidth: 2, tension: 0,
          pointRadius: muitos ? 0 : 4, pointHoverRadius: 5, pointBackgroundColor: c, pointBorderColor: fundo, pointBorderWidth: 1.5, spanGaps: false };
      }
      return { label: s.nome, data: s.valores, backgroundColor: c, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 44,
        categoryPercentage: 0.72, barPercentage: 0.9 };
    });
  }
  const eixoValor = {
    beginAtZero: !linha || spec.series.every((s) => (s.valores || []).every((v) => v == null || v >= 0)),
    stacked: spec.empilhado,
    grid: { color: grade, drawTicks: false }, border: { display: false },
    ticks: { color: tinta2, padding: 6, callback: (v) => formatarValor(Number(v), u, undefined, modoEixo) },
  };
  const eixoCategoria = { stacked: spec.empilhado, grid: { display: false }, border: { color: grade },
    ticks: { color: tinta2, autoSkip: true, maxRotation: 0, autoSkipPadding: 8 } };
  const tituloEixo = (t) => (t ? { display: true, text: t, color: tinta2, font: { size: 11 } } : { display: false });
  let scales;
  if (pizza) scales = {};
  else if (spec.tipo === 'dispersao') {
    scales = {
      x: { type: 'linear', grid: { color: grade }, border: { display: false }, ticks: { color: tinta2, callback: (v) => formatarValor(Number(v), '', undefined, true) }, title: tituloEixo(spec.eixoX) },
      y: { ...eixoValor, beginAtZero: false, title: tituloEixo(spec.eixoY) },
    };
  } else if (horizontal) scales = { x: { ...eixoValor, title: tituloEixo(spec.eixoY) }, y: { ...eixoCategoria, title: tituloEixo(spec.eixoX) } };
  else scales = { x: { ...eixoCategoria, title: tituloEixo(spec.eixoX) }, y: { ...eixoValor, title: tituloEixo(spec.eixoY) } };

  const legenda = pizza || datasets.length > 1;
  return {
    type,
    data: { labels: spec.tipo === 'dispersao' ? undefined : spec.rotulos, datasets },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, locale: 'pt-BR',
      indexAxis: horizontal ? 'y' : 'x',
      interaction: pizza || spec.tipo === 'dispersao' ? { mode: 'nearest', intersect: true } : { mode: 'index', intersect: false },
      cutout: spec.tipo === 'rosca' ? '58%' : undefined,
      layout: { padding: { top: 4, right: 8, bottom: 2, left: 2 } },
      scales,
      plugins: {
        title: spec.titulo ? { display: true, text: spec.titulo, color: tinta1, align: 'start', font: { family: fonte, size: 13, weight: '600' }, padding: { bottom: 10 } } : { display: false },
        legend: { display: legenda, position: 'bottom', labels: { color: tinta2, usePointStyle: true, pointStyle: 'circle', boxWidth: 8, boxHeight: 8, padding: 14, font: { family: fonte, size: 11.5 } } },
        tooltip: {
          backgroundColor: escuro ? 'rgba(40,40,38,.96)' : 'rgba(255,255,255,.98)', titleColor: tinta1, bodyColor: tinta1,
          borderColor: grade, borderWidth: 1, padding: 8, cornerRadius: 6, boxPadding: 4, usePointStyle: true,
          titleFont: { family: fonte, weight: '600' }, bodyFont: { family: fonte },
          callbacks: {
            label: (ctx) => {
              if (pizza) {
                const total = ctx.dataset.data.reduce((t, v) => t + (v || 0), 0);
                const pct = total ? ' (' + formatarValor(ctx.parsed / total * 100, '%', 1) + ')' : '';
                return ' ' + ctx.label + ': ' + fmt(ctx.parsed) + pct;
              }
              if (spec.tipo === 'dispersao') return ' ' + ctx.dataset.label + ': ' + formatarValor(ctx.parsed.x, '') + ' · ' + fmt(ctx.parsed.y);
              const v = horizontal ? ctx.parsed.x : ctx.parsed.y;
              return ' ' + ctx.dataset.label + ': ' + fmt(v);
            },
          },
        },
      },
    },
  };
}

async function desenharGraficoEm(cartao, spec) {
  const Chart = await vbCarregar('vendor/chart.umd.min.js', 'Chart');
  Chart.defaults.font.family = vbCor('--font-sans', Chart.defaults.font.family);
  const lugar = cartao.querySelector('.vb-desenho');
  const est = vbEstado.get(cartao) || {};
  if (est.chart) { try { est.chart.destroy(); } catch {} }
  lugar.innerHTML = '';
  lugar.style.height = vbAlturaGrafico(spec) + 'px';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', (spec.titulo ? spec.titulo + '. ' : '') + 'Gráfico de ' + spec.tipo.replace('-', ' ') + ' com ' + spec.series.length + (spec.series.length > 1 ? ' séries.' : ' série.'));
  lugar.appendChild(canvas);
  const chart = new Chart(canvas, configDoGrafico(spec));
  vbEstado.set(cartao, { ...est, chart, spec });
  return chart;
}

/* foto do grafico para o celular espelho (o canvas nao viaja no HTML). E um desenho proprio, do tamanho
   de um celular: o da tela depende da janela do Mac e, numa aba escondida, mede zero. Vai com o fundo do
   cartao (as letras seguem o tema do Mac). Guardada no canvas: redesenhou, e canvas novo e foto nova. */
const vbFotos = new WeakMap();
function fotoDoGrafico(canvas) {
  if (vbFotos.has(canvas)) return vbFotos.get(canvas);
  const cartao = canvas.closest('.vb'), est = cartao && vbEstado.get(cartao);
  if (!est || !est.spec || !window.Chart) return '';
  const folha = document.createElement('canvas');
  folha.width = 360; folha.height = vbAlturaGrafico(est.spec);
  const cfg = configDoGrafico(est.spec);
  Object.assign(cfg.options, { responsive: false, devicePixelRatio: 3 });
  let chart = null, url = '';
  try {
    chart = new window.Chart(folha, cfg);
    const pronta = document.createElement('canvas'); pronta.width = folha.width; pronta.height = folha.height;
    const g = pronta.getContext('2d');
    g.fillStyle = vbCor('--code-bg', vbEscuro() ? '#1a1a19' : '#fcfcfb');
    g.fillRect(0, 0, pronta.width, pronta.height);
    g.drawImage(folha, 0, 0);
    url = pronta.toDataURL('image/png');
  } catch (e) { console.warn('[visual] foto do grafico', e); }
  finally { if (chart) chart.destroy(); }
  if (url) vbFotos.set(canvas, url);
  return url;
}

/* ---------------- diagrama (mermaid) ---------------- */
let vbFilaMermaid = Promise.resolve();
let vbContaMermaid = 0;
const VB_SEGURO = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'htmlLabels', 'flowchart',
  'theme', 'themeVariables', 'themeCSS', 'fontFamily', 'dompurifyConfig', 'suppressErrorRendering', 'look', 'darkMode'];

// tira o que a IA poderia usar para mudar configuração: %%{init: …}%% e o cabeçalho --- … ---
function limparFonteMermaid(src) {
  return String(src || '').replace(/^﻿/, '').replace(/^\s*---\n[\s\S]*?\n---\s*\n/, '').replace(/%%\{[\s\S]*?\}%%/g, '').trim();
}

/* O SVG do mermaid passa por mais uma limpeza antes de entrar na tela: sem <script>, sem
   atributo on…, sem link (o <a> vira só o conteúdo), href só interno (#…), e no foreignObject só
   marcação de texto simples. A CSP já barra script e rede; isto é a segunda tranca. */
const VB_TAGS_HTML_OK = new Set(['div', 'span', 'p', 'br', 'b', 'i', 'strong', 'em', 'code', 'small', 'sub', 'sup']);
const VB_TAGS_FORA = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'input', 'button', 'textarea', 'select', 'audio', 'video', 'image', 'img', 'animate', 'set', 'animatemotion', 'animatetransform', 'handler', 'listener']);
function limparSvg(texto) {
  // leitor de HTML num documento à parte (inerte: nada roda, nada carrega). O de XML recusava o SVG
  // do mermaid quando o rótulo trazia marcação ("<b>…</b>" vira texto que não é XML válido)
  let doc;
  try { doc = new DOMParser().parseFromString('<!doctype html><html><body>' + String(texto || ''), 'text/html'); } catch { return null; }
  const svg = doc && doc.body && doc.body.firstElementChild;
  if (!svg || svg.localName.toLowerCase() !== 'svg') return null;
  const limpar = (no, dentroHtml) => {
    if (!no || no.nodeType !== 1) return;
    const nome = no.localName.toLowerCase();
    if (VB_TAGS_FORA.has(nome)) { no.remove(); return; }
    // <a> (e, dentro do foreignObject, toda marcação fora da lista) vira só o conteúdo dele
    if (nome === 'a' || (dentroHtml && !VB_TAGS_HTML_OK.has(nome))) {
      const resto = [...no.childNodes];
      no.replaceWith(...resto);
      resto.forEach((n) => limpar(n, dentroHtml));
      return;
    }
    for (const at of [...no.attributes]) {
      const n = at.name.toLowerCase(), v = at.value.trim();
      if (n.startsWith('on')) no.removeAttribute(at.name);
      else if ((n === 'href' || n === 'xlink:href' || n === 'src' || n === 'action' || n === 'formaction') && !v.startsWith('#')) no.removeAttribute(at.name);
      else if (n === 'style' && /url\s*\(\s*['"]?(?!#)/i.test(v)) no.removeAttribute(at.name);
    }
    const dentro = dentroHtml || nome === 'foreignobject';
    [...no.childNodes].forEach((n) => limpar(n, dentro));
  };
  limpar(svg, false);
  return document.importNode(svg, true);
}

function desenharMermaidEm(cartao, fonte) {
  const vez = vbFilaMermaid.then(async () => {
    const mermaid = await vbCarregar('vendor/mermaid.min.js', 'mermaid');
    const src = limparFonteMermaid(fonte);
    if (!src) throw new Error('o diagrama está vazio');
    if (src.length > VB_LIMITES.mermaid) throw new Error('o diagrama é grande demais');
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: vbEscuro() ? 'dark' : 'default',
      htmlLabels: false, flowchart: { htmlLabels: false, useMaxWidth: true }, suppressErrorRendering: true,
      maxTextSize: VB_LIMITES.mermaid, maxEdges: 500, secure: VB_SEGURO,
      fontFamily: vbCor('--font-sans', '-apple-system, BlinkMacSystemFont, sans-serif'),
      themeVariables: { fontSize: '13px' },
    });
    const id = 'vb-mermaid-' + (++vbContaMermaid);
    let svgTexto;
    try { svgTexto = (await mermaid.render(id, src)).svg; }
    finally { for (const resto of document.querySelectorAll('#' + id + ', #d' + id)) resto.remove(); }
    const svg = limparSvg(svgTexto);
    if (!svg) throw new Error('o desenho saiu vazio');
    svg.removeAttribute('height');
    svg.setAttribute('role', 'img');
    const lugar = cartao.querySelector('.vb-desenho');
    lugar.innerHTML = '';
    lugar.style.height = '';
    lugar.appendChild(svg);
    return svg;
  });
  vbFilaMermaid = vez.catch(() => {});
  return vez;
}

/* mensagem do mermaid → frase curta (a primeira linha, sem o texto inteiro da IA de volta) */
function vbMotivo(e, tipo) {
  const m = String((e && (e.message || e.str)) || '');
  if (/carreg/.test(m)) return 'não deu para carregar o desenho';
  if (tipo === 'mermaid') {
    const linha = /line (\d+)/i.exec(m);
    return 'o diagrama tem erro de escrita' + (linha ? ' (linha ' + linha[1] + ')' : '');
  }
  return m.slice(0, 120) || 'não deu para desenhar';
}

/* ---------------- botões, troca desenho/código, aviso ---------------- */
const vbFonte = (cartao) => { const c = cartao.querySelector('.vb-fonte code'); return c ? c.textContent : ''; };

function vbPintarAlternar(cartao, botao) {
  const codigo = cartao.classList.contains('vb-ver-codigo');
  botao.innerHTML = codigo ? vbIco('desenho') + '<span>Desenho</span>' : vbIco('codigo') + '<span>Código</span>';
  botao.title = codigo ? 'Ver o desenho' : 'Ver o código-fonte';
}

function vbBotoes(cartao) {
  const acoes = cartao.querySelector('.vb-acoes');
  if (!acoes || acoes.childNodes.length) return;
  const alternar = document.createElement('button');
  alternar.type = 'button'; alternar.className = 'vb-bt vb-alternar';
  alternar.addEventListener('click', (e) => { e.stopPropagation(); cartao.classList.toggle('vb-ver-codigo'); vbPintarAlternar(cartao, alternar); });
  vbPintarAlternar(cartao, alternar);
  const copiar = document.createElement('button');
  copiar.type = 'button'; copiar.className = 'vb-bt vb-copiar bt-copiar'; copiar.title = 'Copiar o código';
  copiar.innerHTML = vbIco('copiar');
  copiar.addEventListener('click', (e) => {
    e.stopPropagation();
    if (typeof copiarTexto === 'function') copiarTexto(vbFonte(cartao), copiar);
    else if (navigator.clipboard) navigator.clipboard.writeText(vbFonte(cartao)).catch(() => {});
  });
  // Ampliar (27/10/2026: "às vezes fica pequeno pra ler só dentro da sessão")
  const ampliar = document.createElement('button');
  ampliar.type = 'button'; ampliar.className = 'vb-bt vb-ampliar'; ampliar.title = 'Abrir no Cockpit inteiro';
  ampliar.setAttribute('aria-label', 'Abrir no Cockpit inteiro');
  ampliar.innerHTML = vbIco('ampliar') + '<span>Ampliar</span>';
  ampliar.addEventListener('click', (e) => { e.stopPropagation(); ampliarVisual(cartao); });
  if (cartao.classList.contains('vb-erro')) { alternar.hidden = true; ampliar.hidden = true; }
  acoes.append(ampliar, alternar, copiar);
}

function vbFalhou(cartao, motivo) {
  cartao.classList.remove('vb-pronto');
  cartao.classList.add('vb-erro');
  const lugar = cartao.querySelector('.vb-desenho');
  if (lugar) { lugar.innerHTML = ''; lugar.style.height = ''; }
  let aviso = cartao.querySelector('.vb-aviso');
  if (!aviso) { aviso = document.createElement('div'); aviso.className = 'vb-aviso'; cartao.insertBefore(aviso, cartao.querySelector('.vb-fonte')); }
  aviso.textContent = '⚠︎ ' + motivo + '. Mostrando o código.';
  const alt = cartao.querySelector('.vb-alternar'); if (alt) alt.hidden = true;
  const amp = cartao.querySelector('.vb-ampliar'); if (amp) amp.hidden = true;   // sem desenho, nada a ampliar
}

/* rolagem: quem estava no fim da conversa continua no fim depois que o desenho cresce;
   quem rolou para cima não é puxado (o Chromium segura o resto com o scroll anchoring) */
const vbRolador = (el) => el.closest && el.closest('.pane-chat, .md-corpo, .p-chat');
const vbNoFundo = (r, folga = 100) => !!r && r.scrollHeight - r.scrollTop - r.clientHeight < folga;

function desenharUm(cartao) {
  const tipo = cartao.dataset.vb;
  // G3: tipo de fora (mini página) se monta sozinho; aqui só não deixa o erro dele escapar
  if (VB_EXTRAS[tipo]) return Promise.resolve().then(() => VB_EXTRAS[tipo].montar(cartao)).catch(() => false);
  const rolador = vbRolador(cartao);
  vbBotoes(cartao);
  if (cartao.classList.contains('vb-aberto')) {
    // o texto acabou com o bloco aberto (resposta cortada): não adivinha o que faltou
    vbFalhou(cartao, 'o bloco ficou sem fechar');
    return Promise.resolve(false);
  }
  // subiu para ler enquanto o desenho carregava: fica onde está
  let noFundo = vbNoFundo(rolador);
  const olha = () => { noFundo = vbNoFundo(rolador, 2); };
  if (rolador) rolador.addEventListener('scroll', olha, { passive: true });
  const fim = () => { if (!rolador) return; rolador.removeEventListener('scroll', olha); if (noFundo) rolador.scrollTop = rolador.scrollHeight; };
  let trabalho;
  if (tipo === 'grafico') {
    const v = validarGrafico(vbFonte(cartao));
    if (!v.ok) { vbFalhou(cartao, v.erro); fim(); return Promise.resolve(false); }
    trabalho = desenharGraficoEm(cartao, v.spec);
  } else trabalho = desenharMermaidEm(cartao, vbFonte(cartao));
  return trabalho.then(() => {
    cartao.classList.remove('vb-erro'); cartao.classList.add('vb-pronto');
    const amp = cartao.querySelector('.vb-ampliar'); if (amp) amp.hidden = false;
    fim();
    return true;
  }, (e) => { vbFalhou(cartao, vbMotivo(e, tipo)); fim(); return false; });
}

const vbChave = (cartao) => cartao.dataset.vb + '\n' + vbFonte(cartao);

/* antes de refazer o innerHTML do texto final: guarda os cartões já desenhados (ou desenhando),
   pela fonte — o mesmo nó volta para o lugar, com o desenho (ou a promessa) dele */
function guardarVisuais(el) {
  const mapa = new Map();
  if (!el || !el.querySelectorAll) return mapa;
  for (const c of el.querySelectorAll('.vb[data-vb-feito]')) {
    const k = vbChave(c);
    if (!mapa.has(k)) mapa.set(k, []);
    mapa.get(k).push(c);
  }
  return mapa;
}

/* desenha os cartões que ainda não foram desenhados em "alvo" (um elemento, ou uma lista de nós).
   opcoes.guardados: o que o guardarVisuais pegou — cartão com a mesma fonte é reaproveitado. */
function desenharVisuais(alvo, opcoes = {}) {
  const nos = !alvo ? [] : (alvo.nodeType ? [alvo] : [...alvo]);
  const cartoes = [];
  for (const n of nos) {
    if (!n || n.nodeType !== 1) continue;
    if (n.classList.contains('vb')) cartoes.push(n);
    cartoes.push(...n.querySelectorAll('.vb'));
  }
  const promessas = [];
  for (const c of cartoes) {
    if (c.dataset.vbFeito) { const e = vbEstado.get(c); if (e && e.promessa) promessas.push(e.promessa); continue; }
    // texto parcial (ACP reenvia tudo a cada pedaço): o bloco ainda aberto fica no "desenhando…"
    if (opcoes.parcial && c.classList.contains('vb-aberto')) continue;
    const lista = opcoes.guardados && opcoes.guardados.get(vbChave(c));
    if (lista && lista.length) {
      const velho = lista.shift();
      c.replaceWith(velho);
      const e = vbEstado.get(velho);
      if (e && e.promessa) promessas.push(e.promessa);
      continue;
    }
    c.dataset.vbFeito = '1';
    const promessa = desenharUm(c);
    vbEstado.set(c, { ...(vbEstado.get(c) || {}), promessa });
    promessas.push(promessa);
  }
  // depois das trocas acima (o cartão guardado já voltou para o lugar): o que ficou fora é lixo
  limparGraficosSoltos();
  return Promise.all(promessas);
}

/* auditoria rodada 2 (20/10): o Chart.js guarda TODA instância em Chart.instances (com o canvas,
   os dados e o observador de tamanho) até alguém chamar destroy(). Ordenar uma tabela 10 vezes
   deixava 11 vivas; cada resposta apagada, mais uma. Quem tira gráfico da tela chama
   destruirVisuais(raiz) antes (tabela, fechar chat, fechar aba, limpar ou refazer a conversa);
   a rede de segurança é limparGraficosSoltos(), que roda a cada desenharVisuais e destrói o que
   tem o canvas fora do documento (o que saiu por um caminho que ninguém avisou). */
function destruirVisuais(raiz) {
  if (!raiz || raiz.nodeType !== 1) return 0;
  const cartoes = raiz.classList && raiz.classList.contains('vb') ? [raiz] : [];
  cartoes.push(...raiz.querySelectorAll('.vb'));
  let n = 0;
  for (const c of cartoes) {
    const est = vbEstado.get(c);
    if (!est || !est.chart) continue;
    try { est.chart.destroy(); } catch {}
    vbEstado.set(c, { ...est, chart: null });
    n++;
  }
  return n;
}
function limparGraficosSoltos() {
  const C = typeof window !== 'undefined' ? window.Chart : null;
  if (!C || !C.instances) return 0;
  let n = 0;
  for (const ch of Object.values(C.instances)) {
    const cv = ch && ch.canvas;
    if (cv && cv.isConnected) continue;
    try { ch.destroy(); } catch {}
    n++;
  }
  return n;
}

/* G2 (exportar PNG/PDF): espera todos os desenhos de um pedaço da tela terminarem */
function esperarDesenhos(raiz) {
  const cartoes = raiz && raiz.querySelectorAll ? [...raiz.querySelectorAll('.vb')] : [];
  return Promise.all(cartoes.map((c) => (vbEstado.get(c) || {}).promessa || Promise.resolve(false)));
}

/* o tema mudou (Ajustes ou o Mac trocou claro/escuro): redesenha com as cores novas */
function redesenharVisuais() {
  // janela separada (27/10/2026): o chat solto mora em outro documento; os cartões dele trocam de tema também
  const raizes = [document];
  try { if (typeof panes !== 'undefined') for (const P of panes.values()) if (P && P.solta && P.el) raizes.push(P.el); } catch {}
  for (const c of raizes.flatMap((r) => [...r.querySelectorAll('.vb.vb-pronto')])) {
    if (VB_EXTRAS[c.dataset.vb]) continue;   // mini página não tem desenho de tema para refazer
    if (c.closest('.pane.espelho .pane-chat')) continue;   // celular: o desenho vem pronto do Mac
    const est = vbEstado.get(c) || {};
    const promessa = c.dataset.vb === 'grafico' && est.spec ? desenharGraficoEm(c, est.spec).catch(() => {}) : desenharMermaidEm(c, vbFonte(c)).catch(() => {});
    vbEstado.set(c, { ...vbEstado.get(c), promessa });
  }
}
/* janela separada (27/10/2026, auditoria 2): o Chart.js perde a medida quando o canvas muda de
   documento (fica com largura 0 na janela separada, e de novo a cada ida e volta). Quem muda o chat de
   janela chama isto: os gráficos prontos dele são destruídos e desenhados de novo no lugar novo. */
function redesenharGraficosEm(raiz) {
  if (!raiz || !raiz.querySelectorAll) return 0;
  let n = 0;
  for (const c of raiz.querySelectorAll('.vb-grafico.vb-pronto')) {
    const est = vbEstado.get(c) || {};
    if (!est.spec) continue;
    // falhou ao refazer (biblioteca, tamanho): o cartão mostra o código e o aviso, como qualquer cartão que falha
    const promessa = desenharGraficoEm(c, est.spec).then(() => true, (e) => { vbFalhou(c, vbMotivo(e, 'grafico')); return false; });
    vbEstado.set(c, { ...vbEstado.get(c), promessa });
    n++;
  }
  return n;
}
/* e o vigia de tamanho do Chart.js é da principal: na janela separada quem avisa que ela mudou de
   tamanho é a própria janela (janela-separada.js chama isto no resize dela) */
function ajustarGraficos(raiz) {
  if (!raiz || !raiz.querySelectorAll) return 0;
  let n = 0;
  for (const c of raiz.querySelectorAll('.vb-grafico.vb-pronto')) {
    const est = vbEstado.get(c);
    if (est && est.chart) { try { est.chart.resize(); n++; } catch {} }
  }
  return n;
}
try {
  let temaAntes = vbEscuro();
  new MutationObserver(() => { const agora = vbEscuro(); if (agora !== temaAntes) { temaAntes = agora; redesenharVisuais(); } })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
} catch {}


/* ---------------- Ampliar: o desenho no Cockpit inteiro (27/10/2026) ----------------
   "Quando for abrir um gráfico ou painel, colocar um botão para abrir no Cockpit inteiro, pois às
   vezes fica pequeno pra ler só dentro da sessão." O ⤢ Ampliar do cartão (gráfico e diagrama; o gráfico
   que a tabela viva gera é um cartão igual e ganha o botão junto) abre uma
   camada por cima da JANELA em que a sessão está — a principal ou a janela separada: é o documento do
   próprio cartão (ownerDocument) — com o título, os botões e o desenho REFEITO grande:
   - gráfico: uma instância NOVA do Chart.js no tamanho da camada, com letras maiores; a do cartão não
     é tocada; a nova é destruída ao fechar;
   - diagrama: o SVG do cartão (já limpo pelo limparSvg, desenhado em modo estrito) copiado e
     ajustado para caber; é vetor, então ampliar não borra. Zoom por −/+/Ajustar, ⌘/Ctrl + roda ou
     pinça, e arrastar (ou rolar com dois dedos) para mover.
   A tabela comum ficou de fora: a barrinha dela (Copiar/Gráfico) é conferida botão a botão pelo
   leva13-g2-ui, e para ler grande ela já vira gráfico, que amplia.
   Fecha no ×, no Esc (que para AQUI: não desce até "parar a IA" do chat de trás), no clique fora e
   no ⌘W (acaoDeMenu). Nada de rede nem de script novo: tudo já estava na tela. Uma camada por vez. */
let vbAmplo = null;   // { veu, doc, jan, chart, sair, zoom, tipo }
let vbContaAmplo = 0;
/* a cópia do SVG do mermaid ganha ids próprios: com os mesmos ids, url(#seta) e o <style> escopado por
   #id achavam o ORIGINAL — escondido no modo "Código", e a cópia ficava sem setas (auditoria 2) */
function vbRenomearIds(svg, sufixo) {
  const mapa = new Map();
  for (const el of [svg, ...svg.querySelectorAll('[id]')]) {
    const id = el.getAttribute('id'); if (!id) continue;
    mapa.set(id, id + sufixo); el.setAttribute('id', id + sufixo);
  }
  if (!mapa.size) return;
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const troca = (txt) => { let t = txt; for (const [de, para] of mapa) t = t.replace(new RegExp('#' + esc(de) + '(?![\\w-])', 'g'), '#' + para); return t; };
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const at of [...el.attributes]) {
      if (at.name === 'id' || at.value.indexOf('#') < 0) continue;
      const novo = troca(at.value);
      if (novo !== at.value) el.setAttribute(at.name, novo);
    }
  }
  for (const st of svg.querySelectorAll('style')) st.textContent = troca(st.textContent);
}
const VB_ZOOM = { min: 0.1, max: 12, passo: 1.25 };
function vbAmploAberto() { return !!(vbAmplo && vbAmplo.veu && vbAmplo.veu.isConnected); }
// fecha a camada SÓ se ela for de um cartão dentro de `raiz` (o chat que está mudando de janela)
function fecharAmpliadoSeDentro(raiz) {
  const a = vbAmplo;
  if (!a || !raiz || !a.alvo || !raiz.contains(a.alvo)) return false;
  return fecharAmpliado();
}
function fecharAmpliado() {
  const a = vbAmplo; if (!a) return false;
  vbAmplo = null;
  try { if (a.sair) a.sair(); } catch {}
  if (a.chart) { try { a.chart.destroy(); } catch {} a.chart = null; }
  try { a.veu.remove(); } catch {}
  try { if (a.volta && a.volta.isConnected && a.volta.focus) a.volta.focus({ preventScroll: true }); } catch {}
  return true;
}
// letras maiores no gráfico grande (a config é nova a cada chamada: a do cartão não muda)
function vbFontesGrandes(cfg, fator) {
  const andar = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if ((k === 'font' || k === 'titleFont' || k === 'bodyFont') && v && typeof v === 'object') v.size = Math.round((v.size || 12) * fator * 10) / 10;
      else if (v && typeof v === 'object' && !Array.isArray(v) && typeof v !== 'function') andar(v);
    }
  };
  andar(cfg.options);
  for (const eixo of Object.values((cfg.options && cfg.options.scales) || {})) {
    if (!eixo || typeof eixo !== 'object') continue;
    eixo.ticks = eixo.ticks || {};
    if (!eixo.ticks.font) eixo.ticks.font = { size: Math.round(12 * fator) };
  }
  return cfg;
}
function vbTituloAmpliado(alvo, tipo) {
  if (tipo === 'grafico') { const e = vbEstado.get(alvo); return (e && e.spec && e.spec.titulo) || 'Gráfico'; }
  return 'Diagrama';
}
// alvo: o cartão .vb pronto (grafico/mermaid). Devolve a camada (ou null).
function ampliarVisual(alvo) {
  if (!alvo || !alvo.ownerDocument || !alvo.dataset) return null;
  const tipo = alvo.dataset.vb;
  if (!['grafico', 'mermaid'].includes(tipo) || !alvo.classList.contains('vb-pronto')) return null;
  fecharAmpliado();
  if (typeof limparDestaque === 'function') limparDestaque();
  const doc = alvo.ownerDocument, jan = doc.defaultView || window;
  const veu = doc.createElement('div');
  veu.className = 'vb-amplo'; veu.dataset.tipo = tipo;   // (não 'vb-amplo-grafico': esse é o lugar do canvas)
  veu.setAttribute('role', 'dialog'); veu.setAttribute('aria-modal', 'true');
  const titulo = vbTituloAmpliado(alvo, tipo);
  veu.setAttribute('aria-label', titulo);
  veu.innerHTML = '<div class="vb-amplo-cx"><div class="vb-amplo-barra"><span class="vb-amplo-nome">' + vbIco(tipo)
    + '<span></span></span><span class="vb-amplo-acoes"></span></div><div class="vb-amplo-corpo"></div></div>';
  veu.querySelector('.vb-amplo-nome > span').textContent = titulo;
  const acoes = veu.querySelector('.vb-amplo-acoes'), corpo = veu.querySelector('.vb-amplo-corpo');
  const botao = (classe, icone, rotulo, fazer) => {
    const b = doc.createElement('button');
    b.type = 'button'; b.className = 'vb-bt ' + classe; b.title = rotulo; b.setAttribute('aria-label', rotulo);
    b.innerHTML = vbIco(icone);
    b.addEventListener('click', (e) => { e.stopPropagation(); fazer(); });
    acoes.appendChild(b);
    return b;
  };
  const a = { veu, doc, jan, alvo, chart: null, sair: null, zoom: null, tipo, volta: doc.activeElement };
  if (tipo === 'mermaid') {
    botao('vb-amplo-menos', 'menos', 'Diminuir (−)', () => a.zoom && a.zoom.por(1 / VB_ZOOM.passo));
    const pct = doc.createElement('span'); pct.className = 'vb-amplo-pct'; acoes.appendChild(pct); a.pct = pct;
    botao('vb-amplo-mais', 'mais', 'Aumentar (+)', () => a.zoom && a.zoom.por(VB_ZOOM.passo));
    botao('vb-amplo-ajustar', 'ajustar', 'Ajustar à tela (0)', () => a.zoom && a.zoom.ajustar());
  }
  const fechar = botao('vb-amplo-fechar', 'fechar', 'Fechar (Esc)', () => fecharAmpliado());
  doc.body.appendChild(veu);
  vbAmplo = a;

  if (tipo === 'grafico') {
    const est = vbEstado.get(alvo) || {};
    const v = est.spec ? { ok: true, spec: est.spec } : validarGrafico(vbFonte(alvo));
    const C = window.Chart;
    if (!v.ok || !C) { fecharAmpliado(); return null; }
    const lugar = doc.createElement('div'); lugar.className = 'vb-amplo-grafico';
    const canvas = doc.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', (v.spec.titulo ? v.spec.titulo + '. ' : '') + 'Gráfico ampliado');
    lugar.appendChild(canvas); corpo.appendChild(lugar);
    a.chart = new C(canvas, vbFontesGrandes(configDoGrafico(v.spec), 1.35));
  } else if (tipo === 'mermaid') {
    const original = alvo.querySelector('.vb-desenho > svg');
    if (!original) { fecharAmpliado(); return null; }
    const svg = original.cloneNode(true);
    vbRenomearIds(svg, '-amplo' + (++vbContaAmplo));   // as setas (marker) apontariam para o original (escondido no modo Código)
    const caixaVb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const r0 = original.getBoundingClientRect();
    const w = caixaVb.length === 4 && caixaVb[2] > 0 ? caixaVb[2] : (r0.width || 400);
    const h = caixaVb.length === 4 && caixaVb[3] > 0 ? caixaVb[3] : (r0.height || 300);
    svg.removeAttribute('style');   // o max-width do useMaxWidth do mermaid prenderia o tamanho
    svg.setAttribute('width', String(w)); svg.setAttribute('height', String(h));
    const palco = doc.createElement('div'); palco.className = 'vb-amplo-palco';
    palco.appendChild(svg); corpo.appendChild(palco);
    a.zoom = vbZoom(corpo, palco, w, h, a);
  }

  // Esc fecha AQUI e para (não desce até "parar a IA"); as outras teclas não vão para a conversa de trás
  const tecla = (e) => {
    if (vbAmplo !== a) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); fecharAmpliado(); return; }
    /* a camada é um diálogo: o Tab roda só entre os botões dela (checagem: o Tab ia até o campo de
       texto do chat, por trás, e o "+ − 0" digitado ali virava zoom) */
    if (e.key === 'Tab') {
      e.preventDefault(); e.stopImmediatePropagation();
      const bts = [...veu.querySelectorAll('button')].filter((b) => !b.hidden);
      if (bts.length) {
        const i = bts.indexOf(doc.activeElement);
        // foco fora da camada: Tab vai ao primeiro botão, Shift+Tab ao último
        const prox = i < 0 ? (e.shiftKey ? bts.length - 1 : 0) : (i + (e.shiftKey ? bts.length - 1 : 1)) % bts.length;
        bts[prox].focus();
      }
      return;
    }
    // tecla dada num campo de texto (não deveria acontecer com o Tab preso, mas na dúvida): é do campo
    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    /* auditoria 2: ⌘+/⌘− são do menu do app (zoom da janela inteira) e nem chegam aqui no Mac; o zoom
       do diagrama é + / − / 0 sem modificador (e os botões, a roda com ⌘/Ctrl e a pinça) */
    const z = a.zoom, solto = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (z && solto && (e.key === '+' || e.key === '=')) { e.preventDefault(); z.por(VB_ZOOM.passo); }
    else if (z && solto && (e.key === '-' || e.key === '−')) { e.preventDefault(); z.por(1 / VB_ZOOM.passo); }
    else if (z && solto && e.key === '0') { e.preventDefault(); z.ajustar(); }
    e.stopImmediatePropagation();
  };
  // clique fora (no véu, fora da caixa) fecha
  const fora = (e) => { if (e.target === veu) fecharAmpliado(); };
  // a janela dona mudou de tamanho: o diagrama reajusta e o gráfico redimensiona (na janela separada o
  // vigia de tamanho do Chart.js, que é da principal, não mede nada — auditoria 2)
  const mudou = () => {
    if (a.zoom && a.zoom.ajustado) a.zoom.ajustar();
    if (a.chart) { try { a.chart.resize(); } catch {} }
  };
  const saiu = () => fecharAmpliado();
  doc.addEventListener('keydown', tecla, true);
  veu.addEventListener('mousedown', fora);
  jan.addEventListener('resize', mudou);
  jan.addEventListener('pagehide', saiu);
  a.sair = () => {
    doc.removeEventListener('keydown', tecla, true);
    jan.removeEventListener('resize', mudou);
    jan.removeEventListener('pagehide', saiu);
  };
  if (a.zoom) a.zoom.ajustar();
  try { fechar.focus({ preventScroll: true }); } catch {}
  return veu;
}

/* zoom e arrastar do diagrama: transform no palco (translate + scale); o SVG fica no tamanho natural */
function vbZoom(corpo, palco, w, h, a) {
  const z = { s: 1, x: 0, y: 0, ajustado: true };
  const aplicar = () => {
    palco.style.transform = 'translate(' + Math.round(z.x) + 'px,' + Math.round(z.y) + 'px) scale(' + z.s + ')';
    if (a.pct) a.pct.textContent = Math.round(z.s * 100) + '%';
  };
  z.ajustar = () => {
    const W = corpo.clientWidth, H = corpo.clientHeight, folga = 32;
    if (!W || !H) return;
    // cabe inteiro; diagrama pequeno cresce até 3x (legível sem virar um cartaz)
    z.s = Math.max(VB_ZOOM.min, Math.min((W - folga) / w, (H - folga) / h, 3));
    z.x = (W - w * z.s) / 2; z.y = (H - h * z.s) / 2; z.ajustado = true;
    aplicar();
  };
  // fator em volta de um ponto (cx, cy) do corpo; sem ponto, o meio
  z.por = (f, cx, cy) => {
    const novo = Math.max(VB_ZOOM.min, Math.min(VB_ZOOM.max, z.s * f));
    const px = cx == null ? corpo.clientWidth / 2 : cx, py = cy == null ? corpo.clientHeight / 2 : cy;
    z.x = px - (px - z.x) * (novo / z.s); z.y = py - (py - z.y) * (novo / z.s);
    z.s = novo; z.ajustado = false;
    aplicar();
  };
  corpo.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = corpo.getBoundingClientRect();
    // pinça no trackpad chega como roda com Ctrl (Mac e Windows); ⌘/Ctrl + roda também; a roda sozinha move
    if (e.ctrlKey || e.metaKey) z.por(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else { z.x -= e.deltaX; z.y -= e.deltaY; z.ajustado = false; aplicar(); }
  }, { passive: false });
  let arrasto = null;
  corpo.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    arrasto = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: z.x, y0: z.y };
    try { corpo.setPointerCapture(e.pointerId); } catch {}
    corpo.classList.add('arrastando');
  });
  corpo.addEventListener('pointermove', (e) => {
    if (!arrasto || e.pointerId !== arrasto.id) return;
    z.x = arrasto.x0 + e.clientX - arrasto.x; z.y = arrasto.y0 + e.clientY - arrasto.y; z.ajustado = false;
    aplicar();
  });
  const soltar = () => { arrasto = null; corpo.classList.remove('arrastando'); };
  corpo.addEventListener('pointerup', soltar);
  corpo.addEventListener('pointercancel', soltar);
  return z;
}

/* ---------------- cartões de revisão (```cartoes) — leva 14, T5 (25/10/2026) ----------------
   Em QUALQUER chat (não só no pop-up do Estudar), a IA pode devolver cartões de revisão num bloco:

      ```cartoes
      {"titulo":"Prazos do recurso","cartoes":[{"pergunta":"Qual o prazo de apelação?","resposta":"15 dias úteis."}]}
      ```

   O Cockpit desenha um baralho: título e contagem, cada cartão mostra a PERGUNTA e vira para a
   RESPOSTA no clique (ou Enter/Espaço: é um botão com aria-pressed), e "Guardar no baralho" leva
   todos para userData/estudo-cartoes.json (window.api.cartoesGuardar). Quem revisa depois é o
   painel "Revisar cartões" (renderer/estudo-revisar.js).
   Entra pelo MESMO caminho da mini página (registrarTipo): nasce com "montando cartões…", só é
   montado quando o bloco fecha, e JSON torto cai no vbFalhou (código + aviso discreto), sem quebrar
   o chat. A validação é SÓ a do InstrucaoEstudo.validarCartoes (mesmo teto do main). O texto da IA
   entra sempre por textContent. No celular o baralho mostra e vira; o Guardar avisa que só
   funciona no Mac. */
const VB_CT_LINGUAS = ['cartoes', 'cartões'];

function htmlCartoes(codigo, aberto) {
  return '<div class="vb vb-cartoes' + (aberto ? ' vb-aberto' : '') + '" data-vb="cartoes">'
    + '<div class="vb-barra"><span class="vb-nome">' + vbIco('cartoes') + '<span>Cartões</span></span><span class="vb-acoes"></span></div>'
    + '<div class="vb-desenho ct-mesa"><span class="vb-marcador">' + vbIco('cartoes') + '<span>montando cartões…</span></span></div>'
    + '<pre class="vb-fonte"><code class="language-cartoes">' + vbEscapar(String(codigo || '').replace(/\n$/, '')) + '</code></pre>'
    + '</div>';
}

// "O bloco de cartões não é um JSON válido." → "o bloco de cartões não é um JSON válido" (o vbFalhou põe o ponto)
const vbMotivoCartoes = (erro) => {
  const t = String(erro || '').replace(/[.\s]+$/, '');
  return t ? t.charAt(0).toLowerCase() + t.slice(1) : 'não deu para montar os cartões';
};

const vbNo = (tag, classe, texto) => {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null) n.textContent = texto;
  return n;
};

/* O Espaço num botão do baralho: o app joga a "letra solta" (inclusive o espaço) para o campo do chat
   assim que a tecla desce, e o clique do botão (que só vem quando a tecla sobe) nunca chegava. Aqui o
   Espaço age na descida e some da cadeia, como o Enter, que já funciona. Sem isso o cartão virava só
   com Enter e o mouse, e "Enter ou Espaço" é o que o botão com aria-pressed promete. */
function vbEspacoClica(botao) {
  botao.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat) botao.click();
  });
  botao.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); e.stopPropagation(); }
  });
}

// de qual conversa vieram os cartões: o título do chat (no pop-up do Estudar, o do chat de origem)
function vbOrigemDosCartoes(cartao) {
  try {
    const pe = cartao.closest && cartao.closest('.pane');
    const P = pe && typeof panes !== 'undefined' ? panes.get(pe.dataset.id) : null;
    const t = P && ((P.estudo && P.estudo.tituloOrigem) || P.titulo);
    return String(t || '').slice(0, 200);
  } catch { return ''; }
}

const vbPlural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
// o recado depois de guardar: "3 guardados" · "2 guardados, 1 já estava" · "Nenhum guardado, 3 já estavam"
function recadoDeGuardados(novos, repetidos) {
  const n = Math.max(0, Number(novos) || 0), r = Math.max(0, Number(repetidos) || 0);
  const guardados = n ? vbPlural(n, 'guardado', 'guardados') : 'Nenhum guardado';
  return guardados + (r ? ', ' + vbPlural(r, 'já estava', 'já estavam') : '');
}

async function guardarCartoesDoBloco(cartao, spec, bt, recado) {
  if (cartao.dataset.ctGuardado === '1' || bt.disabled) return;
  const api = typeof window !== 'undefined' ? window.api : null;
  /* o baralho mora no Mac. Leva 15 (E1): o celular guarda também, pelo mesmo cano (web.js: cartoesGuardar); só sem o
     canal (tela antiga ou de teste) o recado diz que é no Mac */
  if (!api || typeof api.cartoesGuardar !== 'function') { recado.textContent = 'Guardar só funciona no Mac.'; return; }
  bt.disabled = true; bt.setAttribute('aria-busy', 'true');
  recado.textContent = 'Guardando…';
  let r;
  try { r = await api.cartoesGuardar({ titulo: spec.titulo, origem: vbOrigemDosCartoes(cartao), cartoes: spec.cartoes }); }
  catch (e) { r = { ok: false, erro: (e && e.message) || String(e) }; }
  bt.removeAttribute('aria-busy');
  if (r && r.ok) {
    cartao.dataset.ctGuardado = '1';                  // o cartão reaproveitado pelo guardarVisuais leva isto junto
    bt.innerHTML = vbIco('certo') + '<span>Guardado</span>';
    bt.title = 'Estes cartões já estão no baralho';
    recado.textContent = recadoDeGuardados(r.novos, r.repetidos);
    if (typeof avisarBaralhoMudou === 'function') { try { avisarBaralhoMudou(r); } catch {} }   // estudo-revisar.js: repinta a lateral
    return;
  }
  bt.disabled = false;
  recado.textContent = 'Não consegui guardar: ' + String((r && (r.erro || r.error)) || 'erro desconhecido').replace(/[.\s]+$/, '') + '.';
}

/* monta o baralho do bloco que FECHOU (desenharUm chama isto pelo registrarTipo) */
function montarCartoes(cartao) {
  if (!cartao) return false;
  if (cartao.dataset.ctMontado) return true;
  vbBotoes(cartao);                                   // Código + copiar (o vbFalhou também precisa deles)
  if (cartao.classList.contains('vb-aberto')) { vbFalhou(cartao, 'o bloco de cartões ficou sem fechar'); return false; }
  const IE = typeof window !== 'undefined' ? window.InstrucaoEstudo : null;
  if (!IE || typeof IE.validarCartoes !== 'function') { vbFalhou(cartao, 'não deu para conferir os cartões'); return false; }
  const v = IE.validarCartoes(vbFonte(cartao));
  if (!v.ok) { vbFalhou(cartao, vbMotivoCartoes(v.erro)); return false; }
  const spec = v.spec;
  cartao.dataset.ctMontado = '1';
  const lugar = cartao.querySelector('.vb-desenho');
  lugar.innerHTML = ''; lugar.style.height = '';

  const cab = vbNo('div', 'ct-cab');
  cab.append(vbNo('strong', 'ct-titulo', spec.titulo || 'Cartões de revisão'),
    vbNo('span', 'ct-conta', vbPlural(spec.cartoes.length, 'cartão', 'cartões')));
  const lista = vbNo('ol', 'ct-lista');
  spec.cartoes.forEach((c, i) => {
    const li = vbNo('li', 'ct-item');
    const b = vbNo('button', 'ct-cartao');
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    const frente = vbNo('span', 'ct-lado ct-frente');
    frente.append(vbNo('span', 'ct-rot', 'Pergunta ' + (i + 1)), vbNo('span', 'ct-txt', c.pergunta));
    const vire = vbNo('span', 'ct-vire', 'ver a resposta');
    vire.setAttribute('aria-hidden', 'true');
    frente.appendChild(vire);
    const verso = vbNo('span', 'ct-lado ct-verso');
    verso.append(vbNo('span', 'ct-rot', 'Resposta'), vbNo('span', 'ct-txt', c.resposta));
    b.append(frente, verso);
    b.addEventListener('click', (e) => { e.stopPropagation(); b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); });
    vbEspacoClica(b);
    li.appendChild(b);
    lista.appendChild(li);
  });
  const rodape = vbNo('div', 'ct-rodape');
  const guardar = vbNo('button', 'ct-guardar');
  guardar.type = 'button';
  guardar.innerHTML = vbIco('cartoes') + '<span>Guardar no baralho</span>';
  guardar.title = 'Leva todos os cartões para o baralho de revisão';
  const recado = vbNo('span', 'ct-recado');
  recado.setAttribute('role', 'status'); recado.setAttribute('aria-live', 'polite');
  guardar.addEventListener('click', (e) => { e.stopPropagation(); guardarCartoesDoBloco(cartao, spec, guardar, recado); });
  vbEspacoClica(guardar);
  if (cartao.dataset.ctGuardado === '1') { guardar.disabled = true; guardar.innerHTML = vbIco('certo') + '<span>Guardado</span>'; }
  rodape.append(guardar, recado);
  lugar.append(cab, lista, rodape);
  cartao.classList.remove('vb-erro'); cartao.classList.add('vb-pronto');
  return true;
}
// sem `texto`: a instrução dos cartões só vai quando a pessoa pede (botão do Estudar), não em todo chat
registrarTipo('cartoes', { linguas: VB_CT_LINGUAS, html: htmlCartoes, montar: montarCartoes });

window.VisualBlocos = {
  validarGrafico, formatarValor, blocoDeGrafico, criarCartao, desenharVisuais, guardarVisuais, esperarDesenhos,
  redesenharVisuais, destruirVisuais, limparGraficosSoltos, limparSvg, limparFonteMermaid, htmlBlocoVisual, prepararMarkedVisual,
  textoFormatoGrafico, textoFormatoMermaid, instrucaoParaIA, LIMITES: VB_LIMITES, TIPOS: VB_TIPOS_GRAFICO,
  registrarTipo, recadoDeGuardados,
  ampliar: ampliarVisual, fecharAmpliado, fecharAmpliadoSeDentro, ampliadoAberto: vbAmploAberto,   // Ampliar (27/10/2026)
  redesenharGraficosEm, ajustarGraficos,   // janela separada (auditoria 2)
};
