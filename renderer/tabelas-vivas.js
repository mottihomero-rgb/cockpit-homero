/* Leva 13, G2 (item 4, 20/10/2026): tabelas da resposta que FAZEM coisas.

   Toda tabela da resposta (do markdown, com 2 linhas ou mais) ganha:
   - ordenar: clicar no cabeçalho ordena pela coluna; clicar de novo inverte. Números em pt-BR
     ("1.234,56", "R$ 1.234,56", "-3,5%", "(1.200)"), datas ("20/10/2026", "20/10/26", "2026-10-20",
     "10/2026", "out/26", "outubro de 2026") e texto (com acento e número no meio, "Item 2" antes de
     "Item 10") ficam na ordem certa. Célula vazia vai sempre para o fim. A ordem original é guardada:
     o empate fica como veio.
   - copiar para Excel/Sheets: TSV (uma coluna por tabulação) na área de transferência, com a tabela
     em HTML junto quando o Mac deixa (colar no Sheets/Excel já sai em colunas, com cabeçalho).
   - virar gráfico: as colunas numéricas viram séries e a 1ª coluna de texto (ou de data) vira os
     rótulos; monta um spec do G1 (visual-blocos.js) e mostra o gráfico logo abaixo da tabela. O
     botão alterna mostrar/esconder; reordenar a tabela redesenha o gráfico na ordem nova.
   Tabela de 1 linha (ou só cabeçalho) não ganha nada.

   Só a resposta INTEIRA ganha os botões: quem chama é o botoesDeCopia do app.js, que roda no texto
   final e na conversa reaberta, nunca na ponta que ainda está chegando (não reordena no meio do
   streaming). Carrega antes do app.js e só define funções. Usa do app.js (na hora do clique, com
   typeof): ico, copiarTexto. Do visual-blocos.js: VisualBlocos.validarGrafico, criarCartao,
   desenharVisuais. Do main: window.api.copiarTabela (clipboard:copiarTabela, fora do HANDLERS; no
   celular não existe e o copiar vai só como texto).

   Para os testes (vm, sem tela): window.TabelasVivas = { numeroBR, dataBR, tipoDaColuna,
   compararValores, matrizParaTsv, matrizParaHtml, specDaTabela, prepararTabelas, ordenarTabela,
   matrizDaTabela }. */

const TV_VAZIO = /^(|-|—|–|n\/?d|n\/?a|s\/?d)$/i;
const TV_MOEDAS = /^(R\$|US\$|U\$|\$|€|£)/i;

/* "1.234,56" / "R$ -1.234,56" / "12,5%" / "(300)" / "1,234.56" → { valor, unidade } ou null */
function numeroBR(txt) {
  let s = String(txt == null ? '' : txt).replace(/[   ]/g, ' ').replace(/−/g, '-').trim();
  if (!s || s.length > 40) return null;
  let neg = false, unidade = '';
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
  if (/^[+-]/.test(s)) { if (s[0] === '-') neg = !neg; s = s.slice(1).trim(); }
  const moeda = TV_MOEDAS.exec(s);
  if (moeda) { unidade = moeda[1].toUpperCase() === 'U$' ? 'US$' : moeda[1].toUpperCase(); if (unidade === '$') unidade = 'US$'; s = s.slice(moeda[0].length).trim(); }
  if (/^[+-]/.test(s)) { if (s[0] === '-') neg = !neg; s = s.slice(1).trim(); }
  if (s.endsWith('%')) { if (unidade) return null; unidade = '%'; s = s.slice(0, -1).trim(); }
  if (!/^\d/.test(s)) return null;
  const semEspaco = s.replace(/ (?=\d{3}(\D|$))/g, '');
  let n;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(semEspaco)) n = Number(semEspaco.replace(/\./g, '').replace(',', '.'));    // 1.234,56 / 1.234
  else if (/^\d+(,\d+)?$/.test(semEspaco)) n = Number(semEspaco.replace(',', '.'));                                // 1234,56 / 1234
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(semEspaco)) n = Number(semEspaco.replace(/,/g, ''));                  // 1,234.56 (inglês)
  else if (/^\d+\.\d+$/.test(semEspaco)) n = Number(semEspaco);                                                    // 3.14 (inglês)
  else return null;
  if (!Number.isFinite(n)) return null;
  return { valor: neg ? -n : n, unidade };
}

const TV_MESES = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12,
  janeiro: 1, fevereiro: 2, 'março': 3, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  feb: 2, apr: 4, may: 5, aug: 8, sep: 9, oct: 10, dec: 12 };
const tvAno = (a) => { const n = Number(a); return a.length === 2 ? 2000 + n : n; };
const tvValida = (a, m, d) => a >= 1000 && a <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31;
/* "20/10/2026", "20/10/26", "20-10-2026 14:30", "2026-10-20", "10/2026", "out/26", "outubro de 2026" → número que ordena, ou null */
function dataBR(txt) {
  const s = String(txt == null ? '' : txt).replace(/[  ]/g, ' ').trim().toLowerCase();
  if (!s || s.length > 40) return null;
  let m, a, me, d = 1, h = 0, mi = 0;
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[ ,]+(?:às\s*)?(\d{1,2})[:h](\d{2}))?$/.exec(s))) { d = +m[1]; me = +m[2]; a = tvAno(m[3]); h = +(m[4] || 0); mi = +(m[5] || 0); }
  else if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{2}):(\d{2}))?/.exec(s))) { a = +m[1]; me = +m[2]; d = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); }
  else if ((m = /^(\d{1,2})\/(\d{4})$/.exec(s))) { me = +m[1]; a = +m[2]; }
  else if ((m = /^([a-zç]{3,9})\.?(?:\s*(?:\/|-|de)?\s*(\d{4}|\d{2}))?$/.exec(s)) && TV_MESES[m[1]]) { me = TV_MESES[m[1]]; a = m[2] ? tvAno(m[2]) : 2000; }
  else if ((m = /^(\d{1,2})\s+de\s+([a-zç]{3,9})(?:\s+de\s+(\d{4}))?$/.exec(s)) && TV_MESES[m[2]]) { d = +m[1]; me = TV_MESES[m[2]]; a = m[3] ? +m[3] : 2000; }
  else return null;
  if (!tvValida(a, me, d) || h > 23 || mi > 59) return null;
  return ((((a * 13 + me) * 32 + d) * 24 + h) * 60) + mi;
}

const tvVazio = (t) => TV_VAZIO.test(String(t == null ? '' : t).trim());
/* a coluna inteira (sem as vazias) é número? data? senão, texto */
function tipoDaColuna(valores) {
  const cheios = (valores || []).filter((v) => !tvVazio(v));
  if (!cheios.length) return 'texto';
  if (cheios.every((v) => numeroBR(v))) return 'numero';
  if (cheios.every((v) => dataBR(v) !== null)) return 'data';
  return 'texto';
}

let tvColador = null;
const tvColar = () => tvColador || (tvColador = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }));
/* compara dois textos de célula pelo tipo da coluna; vazio sempre no fim (nas duas direções) */
function compararValores(a, b, tipo, dir = 1) {
  const va = tvVazio(a), vb = tvVazio(b);
  if (va || vb) return va === vb ? 0 : va ? 1 : -1;
  let r;
  if (tipo === 'numero') r = numeroBR(a).valor - numeroBR(b).valor;
  else if (tipo === 'data') r = dataBR(a) - dataBR(b);
  else r = tvColar().compare(String(a).trim(), String(b).trim());
  return r === 0 ? 0 : (r < 0 ? -1 : 1) * dir;
}

/* ---------- área de transferência ---------- */
const tvCelula = (t) => String(t == null ? '' : t).replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
/* auditoria rodada 2 (20/10): o texto veio da IA (que pode ter lido coisa de terceiros). Colado no
   Excel/Sheets, célula que começa com =, +, -, @ (ou tab/CR, que o tvCelula já tira) vira FÓRMULA
   (=HYPERLINK(...) leva dado para fora, =cmd|... no Excel antigo).
   Checagem das correções (20/10): quem precisa de proteção —
     - começa com = ou @: sempre;
     - começa com + ou -: só se o resto NÃO for número/moeda/porcentagem válidos ("-10", "-R$ 10,00",
       "+3,5%" ficam) e não for traço de lista: "-" sozinho e "- item" (sinal + espaço + texto) ficam
       como estão; "- SOMA(" (sinal + espaço + nome + parêntese) é chamada de função e é protegido.
   Como protege: no TSV ganha o ' na frente; no HTML (é o que o Excel e o Sheets usam ao colar) vai o
   texto ORIGINAL, sem apóstrofo, e a célula é marcada como texto (mso-number-format:'\@'). */
function tvViraFormula(c) {
  const s = tvCelula(c);
  if (/^[=@]/.test(s)) return true;
  if (!/^[+-]/.test(s)) return false;
  if (s.length === 1 || numeroBR(s)) return false;
  if (/^[+-]\s/.test(s)) return /^[+-]\s*[A-Za-zÀ-ÿ_][\w.À-ÿ]*\s*\(/.test(s);
  return true;
}
function tvSemFormula(c) {
  const s = tvCelula(c);
  return tvViraFormula(s) ? "'" + s : s;
}
function matrizParaTsv(matriz) {
  return (matriz || []).map((linha) => linha.map(tvSemFormula).join('\t')).join('\n');
}
const tvEsc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TV_TEXTO = ' style="mso-number-format:\'\\@\'"';
/* tabela em HTML SÓ com texto (nada do que veio da IA passa como marcação) */
function matrizParaHtml(matriz) {
  const [cab, ...linhas] = matriz || [];
  const td = (c, tag) => { const s = tvCelula(c); return '<' + tag + (tvViraFormula(s) ? TV_TEXTO : '') + '>' + tvEsc(s) + '</' + tag + '>'; };
  const tr = (l, tag) => '<tr>' + l.map((c) => td(c, tag)).join('') + '</tr>';
  return '<meta charset="utf-8"><table>' + (cab ? '<thead>' + tr(cab, 'th') + '</thead>' : '') + '<tbody>' + linhas.map((l) => tr(l, 'td')).join('') + '</tbody></table>';
}

/* ---------- tabela → spec do gráfico (G1) ---------- */
const tvCorta = (t, n) => { const s = tvCelula(t); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
/* cab: ['Mês', 'Receita', ...]; linhas: [['Jan', 'R$ 1.200,00', ...], ...] → spec ou null (nada numérico) */
function specDaTabela(cab, linhas, limites) {
  const L = limites || (typeof window !== 'undefined' && window.VisualBlocos && window.VisualBlocos.LIMITES) || { series: 8, pontos: 500, rotulo: 80, nome: 60, titulo: 120, eixo: 60 };
  const rows = (linhas || []).slice(0, L.pontos);
  const ncol = Math.max((cab || []).length, ...rows.map((r) => r.length), 0);
  if (!rows.length || !ncol) return null;
  const col = (i) => rows.map((r) => r[i]);
  const tipos = Array.from({ length: ncol }, (_, i) => tipoDaColuna(col(i)));
  let iRot = tipos.findIndex((t) => t !== 'numero');
  const numericas = tipos.map((t, i) => (t === 'numero' ? i : -1)).filter((i) => i >= 0);
  // tudo número (ex.: Ano | Vendas): a 1ª coluna vira o rótulo se tiver outra para desenhar
  if (iRot < 0 && numericas.length >= 2) iRot = 0;
  /* colunas de unidades diferentes (R$ e %) no mesmo gráfico: a de % vira um risco no chão.
     Vale a unidade da 1ª coluna de número; as outras unidades ficam de fora. */
  const unidadeDe = (i) => { const v = col(i).find((x) => !tvVazio(x)); const n = v ? numeroBR(v) : null; return n ? n.unidade : ''; };
  const candidatas = numericas.filter((i) => i !== iRot && col(i).some((v) => !tvVazio(v)));
  const base = candidatas.length ? unidadeDe(candidatas[0]) : '';
  const series = candidatas.filter((i) => col(i).every((v) => tvVazio(v) || numeroBR(v).unidade === base)).slice(0, L.series);
  if (!series.length) return null;
  const rotulos = iRot >= 0 ? col(iRot).map((v, k) => tvCorta(tvVazio(v) ? '—' : v, L.rotulo) || String(k + 1)) : rows.map((_, k) => String(k + 1));
  const nomeDe = (i) => tvCorta((cab || [])[i] || 'Coluna ' + (i + 1), L.nome);
  const unidades = new Set();
  const spec = {
    tipo: (iRot >= 0 && tipos[iRot] === 'data') || rows.length > 30 ? 'linha' : 'barra',
    rotulos,
    series: series.map((i) => ({ nome: nomeDe(i), valores: col(i).map((v) => { const n = tvVazio(v) ? null : numeroBR(v); if (n) unidades.add(n.unidade); return n ? n.valor : null; }) })),
  };
  if (unidades.size === 1) { const u = [...unidades][0]; if (u) spec.unidade = u; }
  const titulo = spec.series.length === 1 ? spec.series[0].nome : spec.series.slice(0, -1).map((s) => s.nome).join(', ') + ' e ' + spec.series[spec.series.length - 1].nome;
  spec.titulo = tvCorta(titulo, L.titulo);
  if (iRot >= 0 && (cab || [])[iRot]) spec.eixoX = tvCorta(cab[iRot], L.eixo);
  return spec;
}

/* ---------- na tela ---------- */
// o texto da célula (sem a setinha de ordenar que o cabeçalho ganhou)
const tvTexto = (celula) => {
  if (!celula) return '';
  if (!celula.querySelector || !celula.querySelector('.tv-seta')) return tvCelula(celula.textContent);
  return tvCelula([...celula.childNodes].filter((n) => !(n.classList && n.classList.contains('tv-seta'))).map((n) => n.textContent).join(''));
};
const tvLinhas = (tabela) => [...tabela.querySelectorAll(':scope > tbody > tr')];
function matrizDaTabela(tabela) {
  const cab = [...tabela.querySelectorAll(':scope > thead > tr > th, :scope > thead > tr > td')].map(tvTexto);
  return [cab, ...tvLinhas(tabela).map((tr) => [...tr.children].map(tvTexto))];
}
const tvIco = (n, reserva) => (typeof ico === 'function' ? ico(n) : reserva || '');
const TV_ICO_GRAFICO = '<svg viewBox="0 0 16 16" class="ic" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5"/></svg>';
const TV_ICO_TABELA = '<svg viewBox="0 0 16 16" class="ic" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.75" width="12" height="10.5" rx="1.5"/><path d="M2 6.25h12M2 9.75h12M6.5 6.25v7"/></svg>';

/* ordena a tabela pela coluna (dir 1 = crescente, -1 = decrescente) e marca o cabeçalho */
function ordenarTabela(tabela, coluna, dir) {
  const corpo = tabela.querySelector(':scope > tbody');
  if (!corpo) return;
  const linhas = tvLinhas(tabela);
  linhas.forEach((tr, i) => { if (tr.dataset.tvOrdem == null) tr.dataset.tvOrdem = String(i); });
  const tipo = tipoDaColuna(linhas.map((tr) => tvTexto(tr.children[coluna])));
  const ordenadas = linhas.slice().sort((x, y) => compararValores(tvTexto(x.children[coluna]), tvTexto(y.children[coluna]), tipo, dir)
    || Number(x.dataset.tvOrdem) - Number(y.dataset.tvOrdem));
  corpo.append(...ordenadas);
  tabela.dataset.tvColuna = String(coluna); tabela.dataset.tvDir = String(dir);
  [...tabela.querySelectorAll(':scope > thead > tr > th')].forEach((th, i) => {
    const ativo = i === coluna;
    th.setAttribute('aria-sort', ativo ? (dir > 0 ? 'ascending' : 'descending') : 'none');
    th.classList.toggle('tv-ativa', ativo);
    const seta = th.querySelector('.tv-seta');
    if (seta) seta.innerHTML = ativo ? tvIco(dir > 0 ? 'chevron-up' : 'chevron-down', dir > 0 ? '▲' : '▼') : tvIco('updown', '↕');
  });
}

function tvBotao(classe, html, titulo) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'tv-bt ' + classe; b.innerHTML = html; b.title = titulo;
  b.setAttribute('aria-label', titulo);
  return b;
}

async function tvCopiar(tabela, botao) {
  const matriz = matrizDaTabela(tabela);
  const texto = matrizParaTsv(matriz);
  let deu = false;
  if (!window.SEM_ELECTRON && window.api && typeof window.api.copiarTabela === 'function') {
    try { const r = await window.api.copiarTabela({ texto, html: matrizParaHtml(matriz) }); deu = !!(r && r.ok); } catch (_) { deu = false; }
  }
  if (deu) {
    const antes = botao.innerHTML;
    botao.innerHTML = tvIco('check', '✓') + '<span>Copiado</span>'; botao.classList.add('copiou');
    setTimeout(() => { botao.innerHTML = antes; botao.classList.remove('copiou'); }, 1400);
    return true;
  }
  if (typeof copiarTexto === 'function') return copiarTexto(texto, null).then((ok) => {
    if (ok) { const antes = botao.innerHTML; botao.innerHTML = tvIco('check', '✓') + '<span>Copiado</span>'; botao.classList.add('copiou'); setTimeout(() => { botao.innerHTML = antes; botao.classList.remove('copiou'); }, 1400); }
    return ok;
  });
  try { await navigator.clipboard.writeText(texto); return true; } catch (_) { return false; }
}

/* mostra (ou refaz) o gráfico da tabela logo abaixo dela */
function tvDesenharGrafico(caixa, tabela) {
  const VB = window.VisualBlocos;
  const velho = caixa.querySelector(':scope > .vb');
  if (velho) { if (VB && VB.destruirVisuais) VB.destruirVisuais(velho); velho.remove(); }   // auditoria: sem isto, 1 instância do Chart.js a mais por ordenação
  const [cab, ...linhas] = matrizDaTabela(tabela);
  const spec = specDaTabela(cab, linhas);
  const v = spec && VB ? VB.validarGrafico(spec) : { ok: false };
  if (!v.ok) return null;
  const cartao = VB.criarCartao('grafico', v.spec);
  if (!cartao) return null;
  cartao.classList.add('tv-grafico');
  caixa.appendChild(cartao);
  VB.desenharVisuais(cartao);
  return cartao;
}

/* liga as tabelas de um pedaço da resposta (já inteiro). Devolve quantas ganharam botões. */
function prepararTabelas(el) {
  if (!el || !el.querySelectorAll) return 0;
  let n = 0;
  for (const tabela of [...el.querySelectorAll('table')]) {
    if (tabela.closest('.tv, .vb, .chegando') || tabela.dataset.tvPronta) continue;
    const linhas = tvLinhas(tabela);
    const ths = [...tabela.querySelectorAll(':scope > thead > tr > th')];
    if (linhas.length < 2 || !ths.length) continue;
    tabela.dataset.tvPronta = '1';
    const caixa = document.createElement('div');
    caixa.className = 'tv';
    tabela.before(caixa);
    const barra = document.createElement('div');
    barra.className = 'tv-barra';
    const copiar = tvBotao('tv-copiar', tvIco('copy', '⧉') + '<span>Copiar</span>', 'Copiar a tabela (cola no Excel ou no Sheets em colunas)');
    copiar.addEventListener('click', (e) => { e.stopPropagation(); tvCopiar(tabela, copiar); });
    barra.appendChild(copiar);
    const [cab, ...corpo] = matrizDaTabela(tabela);
    if (specDaTabela(cab, corpo) && window.VisualBlocos) {
      const graf = tvBotao('tv-virar', TV_ICO_GRAFICO + '<span>Gráfico</span>', 'Virar gráfico (as colunas de número viram barras ou linhas)');
      graf.setAttribute('aria-pressed', 'false');
      graf.addEventListener('click', (e) => {
        e.stopPropagation();
        const aberto = graf.getAttribute('aria-pressed') === 'true';
        if (aberto) {
          const c = caixa.querySelector(':scope > .vb'); if (c) c.hidden = true;
          graf.setAttribute('aria-pressed', 'false'); graf.innerHTML = TV_ICO_GRAFICO + '<span>Gráfico</span>'; graf.title = 'Virar gráfico (as colunas de número viram barras ou linhas)';
          return;
        }
        let c = caixa.querySelector(':scope > .vb');
        if (c && c.dataset.tvVelho === '1') { if (window.VisualBlocos.destruirVisuais) window.VisualBlocos.destruirVisuais(c); c.remove(); c = null; }
        if (c) c.hidden = false; else c = tvDesenharGrafico(caixa, tabela);
        if (!c) return;
        graf.setAttribute('aria-pressed', 'true'); graf.innerHTML = TV_ICO_TABELA + '<span>Esconder gráfico</span>'; graf.title = 'Esconder o gráfico (a tabela fica)';
      });
      barra.appendChild(graf);
    }
    caixa.append(barra, tabela);
    // coluna de número: alinhada à direita e sem quebrar "R$ 1.234,56" no meio
    ths.forEach((_, i) => {
      if (tipoDaColuna(linhas.map((tr) => tvTexto(tr.children[i]))) !== 'numero') return;
      ths[i].classList.add('tv-num');
      for (const tr of linhas) if (tr.children[i]) tr.children[i].classList.add('tv-num');
    });
    ths.forEach((th, i) => {
      th.classList.add('tv-ord');
      th.tabIndex = 0;
      th.setAttribute('aria-sort', 'none');
      th.title = 'Ordenar por esta coluna (clique de novo inverte)';
      const seta = document.createElement('span');
      seta.className = 'tv-seta'; seta.setAttribute('aria-hidden', 'true'); seta.innerHTML = tvIco('updown', '↕');
      th.appendChild(seta);
      const ordenar = () => {
        const dir = tabela.dataset.tvColuna === String(i) && tabela.dataset.tvDir === '1' ? -1 : 1;
        ordenarTabela(tabela, i, dir);
        // gráfico aberto acompanha a ordem nova; escondido, é refeito na próxima vez que abrir
        const c = caixa.querySelector(':scope > .vb');
        if (c && !c.hidden) tvDesenharGrafico(caixa, tabela);
        else if (c) c.dataset.tvVelho = '1';
      };
      th.addEventListener('click', (e) => { if (e.target.closest('a')) return; ordenar(); });
      th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ordenar(); } });
    });
    n++;
  }
  return n;
}

window.TabelasVivas = { numeroBR, dataBR, tipoDaColuna, compararValores, matrizParaTsv, matrizParaHtml, tvSemFormula, tvViraFormula, specDaTabela, prepararTabelas, ordenarTabela, matrizDaTabela };
