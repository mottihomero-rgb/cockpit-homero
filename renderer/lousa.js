/* LOUSA (22/12/2026, pedido dele: "quando o GPT produzia um texto grande abria uma louza que eu podia editar na mão,
   ou selecionar o texto e pedir pra alterar numa janelinha flutuante, só aquele texto selecionado").

   A IA escreve o texto num bloco ````lousa Título (instrucao-visual.js). Aqui:
   - na conversa o bloco vira um cartão; o texto abre na lousa sozinho e vai aparecendo lá enquanto ela escreve, sem tirar
     o cursor de onde ele está. Chat largo: ao lado da conversa. Estreito: por cima dela, com a caixa de escrever à vista.
     Conversa reaberta não abre nada sozinha: é só tocar no cartão;
   - ele escreve direto no texto (contenteditable). O que vale é o markdown: lsParaMd lê a tela de volta;
   - selecionou, aparece a caixinha (a mesma do ajuste em arquivo). O pedido leva o trecho marcado e o texto em volta, e só
     o pedaço devolvido troca (canal detalhe:perguntar com `lousa`, regras no lousa-motor.js);
   - ⌘Z anda nas versões, sejam dele ou da IA. O que ele mexeu fica guardado no Mac (lousa:gravar) e volta ao reabrir;
   - o texto como está agora vai junto da próxima mensagem quando a IA ainda não viu a mudança (lousaParaEnviar); na
     conversa isso não aparece. Bloco novo com o mesmo título é a versão nova da mesma lousa.

   Carrega antes do app.js e só define funções (o app.js chama com typeof). Usa do app.js na hora: $, ico, panes, marked,
   setFocus, copiarTexto, avisoTemp, vozDoAjuste, pintarPonta. */

const LS_LARGO = 900, LS_VERSOES = 40, LS_JANELA = Math.random().toString(36).slice(2, 10);
const LS_MARCA = '\n\n[Lousa do Cockpit: o texto como está agora]\n';   // igual à do lousa-motor.js, que tira isto da tela
const LS_A = '\u2045', LS_B = '\u2046';                                 // ⁅ ⁆ em volta do trecho
const LS_CERCA = /(^|\n)[ ]{0,3}(`{3,}|~{3,})[ \t]*lousa\b[^\n]*\n([\s\S]*?)(?:\n[ ]{0,3}\2[`~]*[ \t]*(?=\n|$)|$)/gi;
const lsEsc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const lsAtual = (L) => L.versoes[L.i];
const lsChave = (t) => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');
function lsHash(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 'l' + (a >>> 0).toString(36).padStart(7, '0') + (b >>> 0).toString(36).padStart(7, '0') + s.length.toString(36);
}
// a resposta sem a cerca da lousa: é o que o copiar, o Leitor e a leitura em voz alta usam
const lousaSemCerca = (md) => String(md || '').replace(LS_CERCA, (_t, ini, _c, corpo) => ini + corpo);

/* ================= a tela de volta para markdown ================= */
const LS_BLOCO = /^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|HR|TABLE|SECTION|ARTICLE|HEADER|FOOTER|MAIN|FIGURE|DL|DT|DD)$/;
const LS_FORMATO = { STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~', STRIKE: '~~' };
const LS_FORA = /^(STYLE|SCRIPT|META|LINK|TITLE|TEMPLATE|BUTTON|SVG|HEAD)$/i;
const lsEhBloco = (n) => n.nodeType === 1 && (LS_BLOCO.test(n.tagName) || n.classList.contains('vb'));
// só o que o markdown leria como marcação ganha barra: o texto que vai para a IA continua limpo
const lsTexto = (s) => s.replace(/[\s\u00a0]+/g, ' ').replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\').replace(/[*`]/g, (c, i, t) => (c === '`' || /\S/.test(t[i - 1] || '') || /\S/.test(t[i + 1] || '') ? '\\' + c : c))
  .replace(/(^|[^\p{L}\p{N}])(_+)(?=\S)|(\S)(_+)(?=$|[^\p{L}\p{N}_])/gu, (t, a, b, c, d) => (b ? a + b.replace(/_/g, '\\_') : c + d.replace(/_/g, '\\_')))
  .replace(/~(?=\S)|(?<=\S)~/g, '\\~').replace(/\](?=\()/g, '\\]').replace(/<(?=[a-z/!?])/gi, '\\<').replace(/&(?=#?\w+;)/g, '\\&');
const lsInicio = (s) => s.split('\n').map((l) => l.replace(/^(\s*)([-+>]|#{1,6})(?=\s|$)/, '$1\\$2').replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2').replace(/^(\s*)(-{2,}|={2,})(\s*)$/, '$1\\$2$3')).join('\n');
function lsLinha(no) {
  let s = '';
  for (const n of no.childNodes) {
    if (n.nodeType === 3) { s += lsTexto(n.data); continue; }
    if (n.nodeType !== 1 || LS_FORA.test(n.tagName)) continue;
    const t = n.tagName;
    if (t === 'BR') { s = s.replace(/ +$/, '') + '\n'; continue; }
    if (t === 'INPUT') continue;
    if (t === 'IMG') { const src = n.getAttribute('src') || ''; if (/^(https?:|\/)/i.test(src)) s += '![' + (n.alt || '') + '](' + src + ')'; continue; }
    if (t === 'CODE' || t === 'KBD' || t === 'TT') {
      const c = n.textContent.replace(/\s+/g, ' '); if (!c.trim()) { s += c; continue; }
      const q = '`'.repeat(1 + Math.max(0, ...(c.match(/`+/g) || []).map((x) => x.length)));
      s += q + (/^`|`$/.test(c) ? ' ' + c + ' ' : c) + q; continue;
    }
    const d = lsEhBloco(n) ? '\n' + lsLinha(n).trim() + '\n' : lsLinha(n);
    if (t === 'A') {
      let h = n.dataset.caminho ? n.dataset.caminho.replace(/^rel:/, '') : n.getAttribute('href') || '';
      if (!h || h === '#' || /^javascript:/i.test(h) || !d.trim()) { s += d; continue; }
      const puro = n.textContent.replace(/[⁅⁆]/g, '');
      if (!n.dataset.caminho && (h === puro || h === 'http://' + puro || h === 'mailto:' + puro)) { s += n.textContent; continue; }
      if (/[\s()<>]/.test(h)) h = '<' + h.replace(/[<>]/g, encodeURIComponent) + '>';
      s += (n.dataset.img ? '!' : '') + '[' + d.replace(/\n/g, ' ') + '](' + h + ')'; continue;
    }
    const f = LS_FORMATO[t] || (/^(bold|[6-9]00)$/.test(n.style && n.style.fontWeight) ? '**' : '');
    if (!f || !d.trim()) { s += d; continue; }
    // espaço na beirada do negrito fica fora dele, e a linha quebrada fecha e abre de novo
    s += d.split('\n').map((l) => { const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(l); return m[2] ? m[1] + f + m[2] + f + m[3] : l; }).join('\n');
  }
  return s;
}
function lsBlocos(no) {
  const fora = []; let corrida = null;
  const fecha = () => { if (!corrida) return; const t = lsLinha(corrida).split('\n').map((l) => l.trim()).join('\n').trim(); if (t) fora.push(lsInicio(t)); corrida = null; };
  for (const n of [...no.childNodes]) {
    if (n.nodeType === 1 && (LS_FORA.test(n.tagName) || n.tagName === 'INPUT')) continue;
    if (!lsEhBloco(n)) {
      if (n.nodeType === 1 && n.querySelector && [...n.children].some(lsEhBloco)) { fecha(); fora.push(...lsBlocos(n)); continue; }   // <span> ou <b> em volta de parágrafos (colado do Docs)
      (corrida = corrida || n.ownerDocument.createDocumentFragment()).appendChild(n.cloneNode(true)); continue;
    }
    fecha(); fora.push(...lsBloco(n));
  }
  fecha();
  return fora;
}
function lsBloco(n) {
  const t = n.tagName, recua = (s, p) => s.split('\n').map((l, i) => (i && l ? p : '') + l).join('\n');
  if (n.classList.contains('vb')) { const c = n.querySelector('pre.vb-fonte code'); return c ? ['```' + n.dataset.vb + '\n' + c.textContent + '\n```'] : []; }
  if (/^H[1-6]$/.test(t)) { const s = lsLinha(n).replace(/\s*\n\s*/g, ' ').trim(); return s ? ['#'.repeat(+t[1]) + ' ' + s] : []; }
  if (t === 'HR') return ['---'];
  if (t === 'PRE') {
    const c = n.querySelector('code') || n, lingua = (/language-([\w+#-]+)/.exec(c.className) || [])[1] || '', txt = c.textContent.replace(/\n$/, '');
    const q = '`'.repeat(Math.max(3, 1 + Math.max(0, ...(txt.match(/`{3,}/g) || []).map((x) => x.length))));
    return [q + lingua + '\n' + txt + '\n' + q];
  }
  if (t === 'BLOCKQUOTE') { const s = lsBlocos(n).join('\n\n'); return s ? [s.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')] : []; }
  if (t === 'UL' || t === 'OL') {
    let k = (Number(n.getAttribute('start')) || 1) - 1; const itens = []; let solta = false;
    for (const li of n.children) {
      if (li.tagName !== 'LI') { const b = lsBlocos(li.tagName === 'UL' || li.tagName === 'OL' ? { childNodes: [li] } : li).join('\n'); if (b) itens.push(itens.length ? '  ' + recua(b, '  ') : b); continue; }
      const m = t === 'OL' ? ++k + '. ' : '- ', cx = li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
      const partes = lsBlocos(li), p = li.querySelectorAll(':scope > p').length; if (p) solta = true;
      const corpo = partes.join(p ? '\n\n' : '\n');
      itens.push(m + (cx ? (cx.checked ? '[x] ' : '[ ] ') : '') + recua(corpo, ' '.repeat(m.length)));
    }
    return itens.length ? [itens.join(solta ? '\n\n' : '\n')] : [];
  }
  if (t === 'TABLE') {
    const linhas = [...n.rows].map((r) => [...r.cells]); if (!linhas.length) return [];
    const cel = (c) => lsLinha(c).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim(), col = Math.max(...linhas.map((l) => l.length));
    const lin = (l) => '| ' + Array.from({ length: col }, (_, i) => (l[i] ? cel(l[i]) : '')).join(' | ') + ' |';
    const al = '| ' + Array.from({ length: col }, (_, i) => { const a = linhas[0][i] && (linhas[0][i].getAttribute('align') || linhas[0][i].style.textAlign); return a === 'center' ? ':-:' : a === 'right' ? '--:' : '---'; }).join(' | ') + ' |';
    return [[lin(linhas[0]), al, ...linhas.slice(1).map(lin)].join('\n')];
  }
  return lsBlocos(n);
}
const lsParaMd = (raiz) => lsBlocos(raiz).join('\n\n');

/* o texto partido em antes, trecho e depois, em markdown. A seleção que pega meio negrito ou meio link cresce até a
   beirada dele (senão sobrava "**" solto), e o clique triplo, que o navegador estica até o parágrafo de baixo, volta. */
function lsPartes(raiz, faixa) {
  const nos = [], w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const n = w.currentNode; if (faixa.intersectsNode(n) && !(n.parentElement.closest('.vb'))) nos.push(n); }
  const pedaco = (n) => n.data.slice(n === faixa.startContainer ? faixa.startOffset : 0, n === faixa.endContainer ? faixa.endOffset : undefined);
  while (nos.length && !pedaco(nos[0]).trim()) nos.shift();
  while (nos.length && !pedaco(nos[nos.length - 1]).trim()) nos.pop();
  if (!nos.length) return null;
  const a = nos[0], b = nos[nos.length - 1];
  let ini = [a, a === faixa.startContainer ? faixa.startOffset : 0], fim = [b, b === faixa.endContainer ? faixa.endOffset : b.data.length];
  const inline = (n) => n && n !== raiz && !lsEhBloco(n) && !/^(TD|TH|TR|TBODY|THEAD)$/.test(n.tagName) && n.tagName !== 'SPAN';
  const onde = (n) => [n.parentNode, [...n.parentNode.childNodes].indexOf(n)];
  const inteiro = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.toString().trim(); };
  let x = a.parentElement; while (inline(x)) { if (!x.contains(b)) ini = onde(x); x = x.parentElement; }
  x = b.parentElement; while (inline(x)) { if (!x.contains(a)) { fim = onde(x); fim[1]++; } x = x.parentElement; }
  const dentro = () => { const r = document.createRange(); r.setStart(...ini); r.setEnd(...fim); return r; };
  // pegou o negrito (ou o link) inteiro: ele vai junto, para a IA poder tirar ou mudar
  x = dentro().commonAncestorContainer; if (x.nodeType === 3) x = x.parentElement;
  while (inline(x)) { if (dentro().toString().trim() !== inteiro(x)) break; ini = onde(x); fim = onde(x); fim[1]++; x = x.parentElement; }
  const r = dentro(), texto = r.toString();
  const poe = (lugar, marca) => { const m = document.createRange(); m.setStart(...lugar); m.collapse(true); const no = document.createTextNode(marca); m.insertNode(no); return no; };
  // as marcas entram na própria tela e saem na mesma hora: nada é redesenhado no meio
  const mb = poe(fim, LS_B), ma = poe(ini, LS_A), md = lsParaMd(raiz);
  const pais = [ma.parentNode, mb.parentNode]; ma.remove(); mb.remove(); for (const p of pais) p.normalize();
  const i = md.indexOf(LS_A), j = md.indexOf(LS_B);
  if (i < 0 || j < i) return null;
  const miolo = md.slice(i + 1, j), so = miolo.trim(); if (!so) return null;
  const k = miolo.indexOf(so);
  return { antes: md.slice(0, i) + miolo.slice(0, k), trecho: so, depois: miolo.slice(k + so.length) + md.slice(j + 1), texto };
}

/* ================= as lousas de um chat ================= */
function lsPaneDe(el) { const p = el && el.closest && el.closest('.pane'); return p && typeof panes !== 'undefined' ? [...panes.values()].find((P) => P.el === p) || null : null; }
function lsVersao(L, md, junta) {
  if (md === lsAtual(L)) return false;
  L.versoes.length = L.i + 1;
  if (junta && L.i > 0) L.versoes[L.i] = md; else { L.versoes.push(md); L.i++; }
  while (L.versoes.length > LS_VERSOES) { L.versoes.shift(); L.i--; }
  return true;
}
function lsGuardar(P, L, ja) {
  L.guardada = true; clearTimeout(L.relogio);
  const vai = () => {
    L.relogio = 0;
    const { id, titulo, versoes, i, blocos, ultima, vista } = L, s = P.sessaoId || P.resumeId, apelidos = s ? blocos.map((h) => lsHash(h + '|' + s)) : [];
    Promise.resolve(window.api.lousaGravar({ origem: LS_JANELA, lousa: { id, titulo, versoes, i, blocos, apelidos, ultima, vista } }))
      .then((r) => { if (!r || r.error) throw new Error((r && r.error) || ''); }).catch((e) => avisoTemp(P, (e && e.message) || 'Não consegui guardar o texto da lousa.', true));
  };
  if (ja) vai(); else L.relogio = setTimeout(vai, 500);
}
// qual lousa é a deste cartão. Um por vez, na ordem da conversa: o segundo com o mesmo título é versão nova do primeiro
async function lsRegistrar(P, c, titulo, md, aoVivo) {
  const h = lsHash(md), lista = P.lousas = P.lousas || [], rev = P.revisaoConversa || 0;
  const depois = (L) => !L.cartao || !P.chat.contains(L.cartao) || !!(L.cartao.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
  let L = lista.find((x) => x.blocos.includes(h)), nova = false;
  // a IA mandou de novo um texto que já tinha mandado, e o da lousa hoje é outro: volta como versão nova
  if (L && aoVivo && lsAtual(L) !== md) { lsVersao(L, md); L.ultima = L.vista = md; L.deMao = false; if (L.guardada) lsGuardar(P, L); }
  if (!L) {
    L = lista.find((x) => lsChave(x.titulo) === lsChave(titulo));
    if (L) {
      L.blocos.push(h); nova = depois(L);
      if (nova) { if (P.lsTela && P.lsTela.L === L) lsFirmar(P.lsTela); lsVersao(L, md); L.ultima = L.vista = md; L.deMao = false; if (L.guardada) lsGuardar(P, L); }
    } else {
      // escrita agora é lousa nova, mesmo que o texto seja igual ao de outra conversa
      const s = P.sessaoId || P.resumeId, g = aoVivo ? null : await Promise.resolve(window.api.lousaLer({ ids: [...(s ? [lsHash(h + '|' + s)] : []), h] })).catch(() => null);
      if ((P.revisaoConversa || 0) !== rev) return null;
      L = g && Array.isArray(g.versoes) ? { ...g, titulo, guardada: true } : { id: lsHash(h + Date.now() + Math.random()), titulo, versoes: [md], i: 0, blocos: [h], ultima: md, vista: md };
      if (!L.blocos.includes(h)) L.blocos.push(h);
      lista.push(L);
    }
  }
  if (depois(L)) L.cartao = c;
  return L;
}

/* ================= o cartão na conversa ================= */
function lsCartaoHtml(codigo, aberto, info) {
  const cru = String(info || '').replace(/\s*cockpit-aberto\s*$/, '').replace(/^\S+\s*/, '').trim();
  const titulo = (cru || (/^\s*#{1,6}\s+(.+)$/m.exec(codigo) || [])[1] || 'Texto').replace(/[*_`]/g, '').slice(0, 120);
  return '<div class="vb vb-lousa' + (aberto ? ' vb-aberto' : '') + '" data-vb="lousa" data-titulo="' + lsEsc(titulo) + '"><button type="button" class="ls-cartao">' + ico('doc-text')
    + '<span class="ls-nome">' + lsEsc(titulo) + '</span>' + ico('chevron-right') + '</button><pre class="vb-fonte"><code class="language-lousa">' + lsEsc(codigo) + '</code></pre></div>';
}
const lsFonte = (c) => { const k = c.querySelector('pre.vb-fonte code'); return k ? k.textContent : ''; };
function lsMontar(c) {
  const P = lsPaneDe(c), md = lsFonte(c).trim();
  if (!P || !md) return false;
  const aoVivo = !!P.busy && !P.voltando && !P.carregandoHistorico, viva = aoVivo ? P.lsViva : null, h = lsHash(md) + (P.comecouEm || '');   // uma vez por turno
  if (viva) P.lsViva = null;
  c.classList.remove('vb-aberto');
  const vez = P.lsVez = (P.lsVez || Promise.resolve()).then(() => lsRegistrar(P, c, c.dataset.titulo, md, aoVivo)).catch((e) => { console.error('[lousa]', e); return null; });
  const bt = c.querySelector('.ls-cartao');
  bt.onclick = async (e) => { e.stopPropagation(); const L = await vez; if (L) { setFocus(P); lousaAbrir(P, L); } };
  bt.paraCelular = async () => { const L = await vez; if (!L) return null; if (P.lsTela && P.lsTela.L === L) lsFirmar(P.lsTela); const { cartao, relogio, ...dados } = L; return dados; };
  return vez.then((L) => {
    if (!L || !aoVivo || L.abriu === h) return true;
    L.abriu = h;
    if (viva && viva.fechada) return true;
    lousaAbrir(P, L);
    return true;
  });
}
if (typeof registrarTipo === 'function') registrarTipo('lousa', { linguas: ['lousa'], html: lsCartaoHtml, montar: lsMontar });

/* enquanto a IA escreve: o bloco ainda aberto na ponta da resposta vai aparecendo na lousa (o app.js chama a cada pedaço) */
function lousaPonta(P, b) {
  const c = b && b.el && b.el.querySelector(':scope > .vb-lousa.vb-aberto');
  if (!c) return;
  if (!P.lsViva || P.lsViva.bloco !== b) P.lsViva = { bloco: b, fechada: false };
  const txt = lsFonte(c);
  if (P.lsViva.fechada || !txt.trim()) return;
  let V = P.lsTela;
  if (!V || V.viva !== P.lsViva) {
    V = V || lsTela(P); if (V.L) lsFirmar(V);
    lsSoltarTrecho(V); V.L = null; V.viva = P.lsViva; V.pinta = { el: V.texto, raw: '', corte: 0, fixos: 0 };
    V.texto.replaceChildren(); V.texto.contentEditable = 'false'; $('.ls-titulo', V.el).textContent = c.dataset.titulo; V.el.classList.add('ls-escrevendo'); lsBotoes(V);
  }
  const r = V.rolo, noFim = r.scrollHeight - r.scrollTop - r.clientHeight < 60;
  V.pinta.raw = txt; pintarPonta(V.pinta);
  if (noFim) r.scrollTop = r.scrollHeight;
}
// o turno acabou com o bloco pela metade (ele apertou Parar): o que veio vira a lousa
function lousaFimDoTurno(P) {
  const v = P && P.lsViva; if (!v) return;
  const c = v.bloco.el && v.bloco.el.querySelector('.vb-lousa.vb-aberto');
  if (c && !c.dataset.vbFeito && typeof desenharVisuais === 'function') { const antes = P.busy; P.busy = true; desenharVisuais(c); P.busy = antes; }
  P.lsViva = null;
  if (P.lsTela && P.lsTela.viva === v && !c) lousaFechar(P);
}

/* ================= a lousa ================= */
function lsTela(P) {
  const el = document.createElement('section');
  el.className = 'p-lousa'; el.setAttribute('aria-label', 'Lousa');
  const bt = (cl, ic, nome) => '<button type="button" class="ls-bt ' + cl + '" title="' + nome + '" aria-label="' + nome + '">' + ico(ic) + '</button>';
  el.innerHTML = '<header class="ls-topo">' + ico('file-text') + '<span class="ls-titulo"></span>' + bt('ls-volta', 'rewind', 'Desfazer (⌘Z)') + bt('ls-refaz', 'redo', 'Refazer (⇧⌘Z)') + bt('ls-copia', 'copy', 'Copiar tudo') + bt('ls-expande', 'expandir', 'Expandir') + bt('ls-fecha', 'x', 'Fechar') + '</header>'
    + '<div class="ls-rolo"><div class="ls-texto msg-body" role="textbox" aria-multiline="true" aria-label="Texto da lousa" spellcheck="true" lang="pt-BR"></div></div>';
  const V = P.lsTela = { P, el, L: null, texto: $('.ls-texto', el), rolo: $('.ls-rolo', el), suja: false, ultimaMao: 0, cheia: false, calma: !!focusPane && focusPane !== P };
  lsCaixa(V); P.el.appendChild(el);
  $('.ls-volta', el).onclick = () => lsAndar(V, -1);
  $('.ls-refaz', el).onclick = () => lsAndar(V, 1);
  $('.ls-expande', el).onclick = () => lsExpandir(V, !V.cheia);
  $('.ls-fecha', el).onclick = () => lousaFechar(P, true);
  $('.ls-copia', el).onclick = (e) => { lsFirmar(V); lsCopiar(V.texto.innerHTML, V.texto.innerText, e.currentTarget); };
  const T = V.texto;
  T.addEventListener('input', (e) => { if (e.isComposing) return; V.suja = true; lsSoltarTrecho(V); clearTimeout(V.relogio); V.relogio = setTimeout(() => lsFirmar(V), 400); });
  T.addEventListener('beforeinput', (e) => { const n = { historyUndo: -1, historyRedo: 1 }[e.inputType]; if (n) { e.preventDefault(); lsAndar(V, n); } });
  T.addEventListener('focus', () => { try { document.execCommand('defaultParagraphSeparator', false, 'p'); document.execCommand('styleWithCSS', false, false); } catch {} });
  T.addEventListener('click', (e) => { if (e.target.closest('a')) e.preventDefault(); });
  T.addEventListener('paste', (e) => {
    const d = e.clipboardData; e.stopPropagation(); e.preventDefault(); if (!d) return;
    const html = d.getData('text/html'), txt = d.getData('text/plain');
    // de site, Docs ou Word entra o conteúdo com a formatação daqui, sem cor nem fonte de fora
    const md = html ? lsParaMd(new DOMParser().parseFromString(html, 'text/html').body) : '';
    if (!md) { if (txt) document.execCommand('insertText', false, txt); return; }
    const limpo = marked.parse(md), um = /^\s*<p>([\s\S]*)<\/p>\s*$/.exec(limpo);
    document.execCommand('insertHTML', false, um && !/<p>/.test(um[1]) ? um[1] : limpo);
  });
  const leva = (e) => {
    const s = getSelection(); if (!e.clipboardData || !s.rangeCount || s.isCollapsed) return;
    const cx = document.createElement('div'); cx.appendChild(s.getRangeAt(0).cloneContents());
    e.clipboardData.setData('text/plain', s.toString()); e.clipboardData.setData('text/html', lsHtmlLimpo(cx.innerHTML));
    e.preventDefault(); e.stopPropagation(); if (e.type === 'cut' && T.isContentEditable) document.execCommand('delete');
  };
  T.addEventListener('copy', leva); T.addEventListener('cut', leva);
  T.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) e.preventDefault(); });
  T.addEventListener('pointerdown', () => { V.apertado = true; });
  V.soltou = () => { if (V.apertado) { V.apertado = false; setTimeout(() => lsOlharSelecao(V), 0); } };
  V.mudou = () => { if (V.apertado) return; clearTimeout(V.olha); V.olha = setTimeout(() => lsOlharSelecao(V), 120); };
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, V.soltou, true);
  document.addEventListener('selectionchange', V.mudou);
  V.rolo.addEventListener('scroll', () => lsPosicionar(V), { passive: true });
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault(); e.stopPropagation();
    if (V.trecho) lsCancelar(V, true); else if (V.cheia) lsExpandir(V, false); else lousaFechar(P, true);
  });
  V.rolou = () => lsCaber(V); V.ro = new ResizeObserver(V.rolou); V.ro.observe(P.el); V.ro.observe(P.chat);
  const area = P.el.closest('#panes'); if (area) V.ro.observe(area); lsCaber(V);
  return V;
}
/* onde ela fica. Com chats vizinhos, solta por cima deles (o retângulo do #panes, como o Leitor), com a conversa dona à vista;
   sozinha num chat largo, ao lado da conversa; sem lugar, por cima da própria conversa. Expandida, por cima de tudo.
   V.calma: ele está em outro chat que ela taparia, então ela espera dentro do dela */
const LS_FOLGA = 14, LS_MIN = 560, LS_MAX = 820;
function lsCaber(V) {
  const P = V.P, p = P.el, s = V.el.style, q = p.getBoundingClientRect(); if (!q.width) return;
  const area = p.closest('#panes') || p, a = area.getBoundingClientRect(), topo = a.top + LS_FOLGA, alto = a.height - 2 * LS_FOLGA;
  if (V.faixa !== p.closest('.espaco')) { if (V.faixa) V.faixa.removeEventListener('scroll', V.rolou); V.faixa = p.closest('.espaco'); if (V.faixa) V.faixa.addEventListener('scroll', V.rolou, { passive: true }); }
  const c = P.chat, base = q.top + c.offsetTop + c.offsetHeight - 6, livreD = a.right - q.right, livreE = q.left - a.left, naDireita = livreD >= livreE - 40, livre = Math.max(livreD, livreE, 0) - LS_FOLGA - 8;
  const vizinhos = !V.calma && a.width - q.width > 200, largo = q.width >= LS_LARGO;
  let fixa = null, lado = false, cobre = false;
  if (V.cheia) fixa = [a.left + LS_FOLGA, topo, a.width - 2 * LS_FOLGA, alto];
  else if (vizinhos && (livre >= LS_MIN || !largo)) {
    const w = Math.min(LS_MAX, Math.max(Math.min(LS_MIN, a.width - 2 * LS_FOLGA), livre)), x = naDireita ? Math.min(q.right + 8, a.right - LS_FOLGA - w) : Math.max(q.left - 8 - w, a.left + LS_FOLGA);
    const sobra = naDireita ? x - q.left : q.right - x - w, invade = sobra < q.width;
    cobre = sobra < 220;   // sobrou pouco da conversa
    // entrou no chat dela: para antes da caixa de escrever
    fixa = [x, topo, w, invade && base - topo >= 320 ? base - topo : alto];
  } else if (largo) {
    lado = true; const w = Math.round(Math.min(q.width * 0.58, q.width - 380)); p.style.setProperty('--ls-w', w + 'px');
    if (!V.calma && q.height < a.height * 0.75) fixa = [q.right - LS_FOLGA - (w - 22), topo, w - 22, alto];   // chats empilhados
  } else cobre = true;
  V.lado = lado; V.cobre = cobre;
  p.classList.toggle('ls-lado', lado); p.classList.toggle('ls-cobre', cobre); V.el.classList.toggle('ls-fixa', !!fixa); V.el.classList.toggle('ls-cheia', !!V.cheia);
  s.left = s.right = s.top = s.bottom = s.width = s.height = '';
  if (fixa) { ['left', 'top', 'width', 'height'].forEach((k, i) => { s[k] = Math.round(fixa[i]) + 'px'; }); s.right = s.bottom = 'auto'; }
  else if (cobre) { s.top = c.offsetTop + 4 + 'px'; s.bottom = Math.max(0, p.clientHeight - c.offsetTop - c.offsetHeight) + 6 + 'px'; }
  lsPosicionar(V);
}
function lsExpandir(V, sim) {
  V.cheia = sim; const b = $('.ls-expande', V.el), nome = sim ? 'Voltar ao tamanho de antes' : 'Expandir';
  b.innerHTML = ico(sim ? 'recolher' : 'expandir'); b.title = nome; b.setAttribute('aria-label', nome); lsCaber(V);
}
// ele foi para outro chat (o setFocus do app.js avisa): se a lousa tapa esse chat, ela volta para dentro do dela
function lousaFoco() {
  for (const P of panes.values()) {
    const V = P.lsTela; if (!V) continue;
    if (P === focusPane) V.calma = false;
    else { const a = V.el.getBoundingClientRect(), b = focusPane.el.getBoundingClientRect(); if (a.width && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 40 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 40) { V.calma = true; if (V.cheia) { lsExpandir(V, false); continue; } } }
    lsCaber(V);
  }
}
function lsPintar(V) {
  V.suja = false; V.texto.innerHTML = marked.parse(lsAtual(V.L)) || '<p><br></p>';
  for (const c of V.texto.querySelectorAll('.vb')) c.contentEditable = 'false';
  if (typeof desenharVisuais === 'function') desenharVisuais(V.texto);
  lsBotoes(V);
}
function lsBotoes(V) { const L = V.L; $('.ls-volta', V.el).disabled = !L || V.pedindo || L.i === 0; $('.ls-refaz', V.el).disabled = !L || V.pedindo || L.i >= L.versoes.length - 1; $('.ls-copia', V.el).disabled = !L; }
function lousaAbrir(P, L) {
  const V = P.lsTela || lsTela(P);
  if (V.L && V.L !== L) lsFirmar(V);
  if (V.L === L && !V.viva && V.pintada === lsAtual(L)) return V;   // já está na tela: não mexe no cursor nem na rolagem dele
  const mesma = V.L === L || !!V.viva, y = V.rolo.scrollTop;
  if (V.pedindo) lsCancelar(V, true);
  lsSoltarTrecho(V); V.viva = V.pinta = null; V.L = L; V.el.classList.remove('ls-escrevendo');
  $('.ls-titulo', V.el).textContent = L.titulo; V.texto.contentEditable = 'true';
  lsPintar(V); V.pintada = lsAtual(L); V.rolo.scrollTop = mesma ? y : 0;
  return V;
}
function lousaFechar(P, porEle) {
  const V = P && P.lsTela; if (!V) return;
  if (porEle && P.lsViva) P.lsViva.fechada = true;
  if (V.pedindo) lsCancelar(V, true);
  lsSoltarTrecho(V); if (V.L) lsFirmar(V);
  if (V.L && V.L.relogio) lsGuardar(P, V.L, true);
  for (const ev of ['pointerup', 'pointercancel']) document.removeEventListener(ev, V.soltou, true);
  document.removeEventListener('selectionchange', V.mudou); clearTimeout(V.olha); V.ro.disconnect(); if (V.faixa) V.faixa.removeEventListener('scroll', V.rolou);
  V.el.remove(); P.lsTela = null; P.el.classList.remove('ls-lado', 'ls-cobre'); P.el.style.removeProperty('--ls-w');
}
// ela está por cima da própria conversa: ele mandou mensagem, a conversa volta à vista (a versão nova abre a lousa de novo)
function lousaAoMandar(P) { if (P && P.lsTela && P.lsTela.cobre) lousaFechar(P, true); }
function lousaConversaMudou(P) { lousaFechar(P); P.lousas = null; P.lsViva = null; P.lsVez = null; }

/* ---- a mão dele ---- */
function lsFirmar(V) {
  clearTimeout(V.relogio); if (!V.suja || !V.L) return;
  V.suja = false; const L = V.L, agora = Date.now();
  if (lsVersao(L, lsParaMd(V.texto), L.deMao && agora - V.ultimaMao < 4000)) { L.deMao = true; lsGuardar(V.P, L); }
  V.ultimaMao = agora; V.pintada = lsAtual(L); lsBotoes(V);
}
function lsAndar(V, n) {
  if (!V.L || V.pedindo) return; lsFirmar(V);
  const L = V.L, i = L.i + n; if (i < 0 || i >= L.versoes.length) return;
  lsSoltarTrecho(V); const antes = V.texto.textContent; L.i = i; L.deMao = false; lsPintar(V); V.pintada = lsAtual(L); lsGuardar(V.P, L);
  let k = 0; const t = V.texto.textContent; while (k < t.length && t[k] === antes[k]) k++;
  lsCursor(V, k);
}
// o cursor na letra k do texto, e ela à vista
function lsCursor(V, k) {
  const r = lsFaixa(V.texto, k, k); if (!r) return;
  V.texto.focus({ preventScroll: true }); const s = getSelection(); s.removeAllRanges(); s.addRange(r); lsAVista(V, r);
}
function lsFaixa(raiz, a, b) {
  const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT), r = document.createRange(); let n = 0, ult = null, abriu = false;
  while (w.nextNode()) {
    const t = w.currentNode, f = n + t.data.length; ult = t;
    if (!abriu && (a < f || (a === b && a <= f))) { r.setStart(t, a - n); abriu = true; }
    if (abriu && b <= f) { r.setEnd(t, b - n); return r; }
    n = f;
  }
  if (!ult) return null;
  if (!abriu) r.setStart(ult, ult.data.length); r.setEnd(ult, ult.data.length); return r;
}
function lsAVista(V, r) {
  let q = r.getBoundingClientRect(); const v = V.rolo.getBoundingClientRect();
  if (!q.height && r.startContainer.parentElement) q = r.startContainer.parentElement.getBoundingClientRect();
  if (q.top < v.top + 8 || q.top > v.bottom - 40) V.rolo.scrollTop += q.top - v.top - v.height / 3;
}
// ⌘Z e ⇧⌘Z do menu, com o cursor no texto da lousa
function lousaDesfazer(acao) {
  const a = document.activeElement, t = a && a.closest && a.closest('.ls-texto'), P = t && lsPaneDe(t), n = { desfazer: -1, refazer: 1 }[acao];
  if (!P || !P.lsTela || !n) return false;
  lsAndar(P.lsTela, n); return true;
}
// ⌘W com o cursor na lousa fecha só ela
function lousaNoMenu(a) {
  const el = document.activeElement, P = a === 'closePane' && el && el.closest && el.closest('.p-lousa') && lsPaneDe(el);
  if (!P || !P.lsTela) return false; lousaFechar(P, true); return true;
}
function lsHtmlLimpo(html) {
  const cx = new DOMParser().parseFromString(html, 'text/html').body;
  for (const v of cx.querySelectorAll('.vb')) { const p = document.createElement('pre'); p.textContent = (v.querySelector('pre.vb-fonte') || v).textContent; v.replaceWith(p); }
  for (const n of cx.querySelectorAll('*')) for (const at of [...n.attributes]) if (!/^(href|src|alt|start|type|checked|align|colspan|rowspan)$/.test(at.name)) n.removeAttribute(at.name);
  return cx.innerHTML;
}
async function lsCopiar(html, txt, botao) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([txt], { type: 'text/plain' }), 'text/html': new Blob([lsHtmlLimpo(html)], { type: 'text/html' }) })]);
  } catch { copiarTexto(txt, botao); return; }
  const ic = botao.innerHTML; botao.innerHTML = ico('check'); setTimeout(() => { botao.innerHTML = ic; }, 1200);
}

/* ---- a janelinha do trecho ---- */
function lsCaixa(V) {
  const f = V.caixa = document.createElement('form'); f.className = 'rev-editor rev-editor-solta ls-caixa'; f.hidden = true; f.setAttribute('aria-label', 'Mudar o trecho');
  f.innerHTML = '<div class="rev-campo"><textarea class="rev-pedido" rows="1" maxlength="12000" placeholder="O que mudar aqui?" aria-label="O que mudar aqui?"></textarea></div><div class="rev-editor-aviso" role="status"></div>'
    + '<div class="rev-editor-acoes"><button type="button" class="rev-mic" title="Ditar" aria-label="Ditar">' + ico('mic') + '</button><span class="rev-gap"></span><button type="button" class="rev-cancelar">Cancelar</button><button type="submit" class="rev-salvar">Mudar</button></div>';
  V.pedido = $('.rev-pedido', f); V.aviso = $('.rev-editor-aviso', f);
  V.voz = typeof vozDoAjuste === 'function' ? vozDoAjuste(V.P) : null;
  let mandar = false;
  V.lugar = { caixa: f, inp: V.pedido, mic: $('.rev-mic', f), topo: $('.rev-campo', f), avisar: (s) => { V.aviso.textContent = s; }, mandar: () => f.requestSubmit(), fim: () => { if (mandar) { mandar = false; if (!f.hidden) f.requestSubmit(); } } };
  $('.rev-mic', f).hidden = !V.voz;
  $('.rev-mic', f).onclick = () => { V.aviso.textContent = ''; mandar = false; V.voz.alternar(V.lugar); V.pedido.focus(); };
  $('.rev-cancelar', f).onclick = () => lsCancelar(V, true);
  V.pedido.addEventListener('input', () => { V.pedido.style.height = 'auto'; V.pedido.style.height = Math.min(V.pedido.scrollHeight, 190) + 'px'; });
  V.pedido.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); f.requestSubmit(); } });
  // colar print ou arquivo aqui não anexa no chat de trás
  f.addEventListener('paste', (e) => e.stopPropagation());
  f.addEventListener('submit', (e) => { e.preventDefault(); if (V.pedindo) return; if (V.voz && V.voz.falta(V.lugar)) { mandar = true; return; } lsMudar(V); });
  new ResizeObserver(() => lsPosicionar(V)).observe(f);
  // selecionou: aparece só o ícone; a janelinha abre quando ele clica (o mousedown não pode tirar a seleção)
  const i = V.icone = document.createElement('button'); i.type = 'button'; i.className = 'ls-pedir'; i.hidden = true; i.title = 'Pedir mudança'; i.setAttribute('aria-label', 'Pedir mudança neste trecho'); i.innerHTML = ico('chat');
  i.addEventListener('mousedown', (e) => e.preventDefault());
  i.onclick = () => {
    if (!V.trecho) return;
    i.hidden = true; f.hidden = false; V.pedido.value = ''; V.pedido.style.height = ''; V.aviso.textContent = '';
    lsLuz('ls-trecho', V.trecho); lsPosicionar(V); V.pedido.focus({ preventScroll: true });
  };
  V.el.append(f, i);
}
const lsLuz = (nome, r) => { try { if (r) CSS.highlights.set(nome, new Highlight(r)); else CSS.highlights.delete(nome); } catch {} };
function lsOlharSelecao(V) {
  if (!V.el.isConnected || !V.L || V.pedindo || V.caixa.contains(document.activeElement)) return;
  const s = getSelection(), r = s && s.rangeCount ? s.getRangeAt(0) : null;
  if (!r || !V.texto.contains(r.commonAncestorContainer)) { if (V.trecho && (!V.icone.hidden || document.activeElement === V.texto)) lsSoltarTrecho(V); return; }
  if (r.collapsed || !s.toString().trim()) { lsSoltarTrecho(V); return; }
  V.trecho = r.cloneRange(); if (V.caixa.hidden) V.icone.hidden = false; else lsLuz('ls-trecho', V.trecho);
  lsPosicionar(V);
}
function lsPosicionar(V) {
  const so = V.icone && !V.icone.hidden, f = so ? V.icone : V.caixa; if (!f || f.hidden || !V.trecho) return;
  const W = V.el.clientWidth, H = V.el.clientHeight, baixo = !so && W < 480; f.classList.toggle('ls-baixo', baixo);
  if (baixo) { f.style.left = f.style.top = ''; return; }
  const o = V.el.getBoundingClientRect(), qs = [...V.trecho.getClientRects()].filter((q) => q.width > 0.5); if (!qs.length) return;
  const a = qs[0], b = qs[qs.length - 1], w = f.offsetWidth, h = f.offsetHeight, topo = V.rolo.offsetTop + 4;
  const x = Math.max(8, Math.min((so ? b.right : Math.min(...qs.map((q) => q.left))) - o.left, W - w - 8));
  let y = b.bottom - o.top + 8; if (y + h > H - 8) { const acima = a.top - o.top - h - 8; y = acima >= topo ? acima : H - h - 8; }
  f.style.left = Math.round(x) + 'px'; f.style.top = Math.round(Math.max(topo, y)) + 'px';
}
function lsSoltarTrecho(V) {
  if (V.caixa.hidden && V.icone.hidden) return;
  V.voz && V.voz.soltar(V.lugar); V.caixa.hidden = V.icone.hidden = true; V.trecho = null; V.pedido.value = ''; V.aviso.textContent = ''; lsLuz('ls-trecho');
}
function lsPedindo(V, sim) {
  V.pedindo = sim; const f = V.caixa; f.classList.toggle('ls-pedindo', !!sim); V.pedido.readOnly = !!sim; $('.rev-salvar', f).disabled = !!sim; $('.rev-salvar', f).textContent = sim ? 'Mudando…' : 'Mudar'; $('.rev-mic', f).disabled = !!sim;
  V.texto.contentEditable = sim ? 'false' : 'true'; lsBotoes(V);
}
function lsCancelar(V, focar) {
  if (V.pedindo) { const id = V.pedindo; lsPedindo(V, null); window.api.detalheCancelar({ requestId: id }).catch(() => {}); }
  const r = V.trecho; lsSoltarTrecho(V);
  if (focar && r && V.el.isConnected) { V.texto.focus({ preventScroll: true }); try { const s = getSelection(); s.removeAllRanges(); r.collapse(false); s.addRange(r); } catch {} }
}
async function lsMudar(V) {
  const pedido = V.pedido.value.trim(); if (!pedido || !V.trecho || !V.L) { V.pedido.focus(); return; }
  V.voz && V.voz.soltar(V.lugar); lsFirmar(V);
  const L = V.L, p = lsPartes(V.texto, V.trecho);
  if (!p) { V.aviso.textContent = 'Não achei este trecho. Selecione de novo.'; return; }
  const requestId = 'lousa-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const conversa = (V.P.hist || []).slice(-6).map((h) => (h.quem === 'Você' ? 'Pessoa: ' : 'IA: ') + lousaSemCerca(h.texto).slice(0, 1200)).join('\n\n');
  V.aviso.textContent = ''; lsPedindo(V, requestId);
  let r; try { r = await window.api.detalhePerguntar({ requestId, lousa: { antes: p.antes, trecho: p.trecho, depois: p.depois, pedido, conversa } }); } catch (e) { r = { error: (e && e.message) || 'Não consegui mudar agora.' }; }
  if (V.pedindo !== requestId) return;   // ele cancelou, fechou ou a IA trouxe outra versão
  lsPedindo(V, null);
  if (!r || r.error || typeof r.texto !== 'string') { V.aviso.textContent = /hit your .*limit/i.test((r && r.error) || '') ? 'O limite desta conta do Claude acabou por agora.' : (r && r.error) || 'Não veio resposta. Tente de novo.'; V.pedido.focus(); return; }
  const novo = r.texto;
  // apagou o item (ou o título) inteiro: a marca dele, sozinha na linha, sai junto
  if (!novo && /^\s*(\n|$)/.test(p.depois)) p.antes = p.antes.replace(/(^|\n)[ \t]*(?:[-*+]|\d+[.)]|#{1,6}|>)[ \t]*(?:\[[ xX]\][ \t]*)?$/, '');
  const md = (p.antes + novo + p.depois).replace(/\n{3,}/g, '\n\n').trim(), y = V.rolo.scrollTop;
  lsSoltarTrecho(V); L.deMao = false; if (lsVersao(L, md)) lsGuardar(V.P, L);
  lsPintar(V); V.pintada = md; V.rolo.scrollTop = y;
  // acende o pedaço novo por um instante: as marcas são lidas num desenho à parte, a tela não leva nada
  const teste = document.createElement('div'), pre = /^(?:\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?))*/.exec(novo)[0];
  teste.innerHTML = marked.parse(p.antes + pre + LS_A + novo.slice(pre.length) + LS_B + p.depois);
  const t = teste.textContent, i = t.indexOf(LS_A), j = t.indexOf(LS_B), certo = i >= 0 && j > i && t.replace(/[⁅⁆]/g, '') === V.texto.textContent;
  const faixa = certo && novo ? lsFaixa(V.texto, i, j - 1) : null;
  if (faixa) { lsLuz('ls-novo', faixa); clearTimeout(V.apaga); V.apaga = setTimeout(() => lsLuz('ls-novo'), 2200); }
  if (certo) lsCursor(V, j - 1); else V.texto.focus({ preventScroll: true });
}

/* ================= o que a IA precisa saber ================= */
/* o texto das lousas que ele mexeu e a IA ainda não viu, para colar no fim da mensagem. novaIA: quem vai ler só conhece
   o bloco da conversa (trocou de IA). foi() = a mensagem chegou: a IA já sabe. */
function lousaParaEnviar(P, texto, novaIA) {
  if (!P || !P.lousas || !P.lousas.length || P.estudo || /^\s*\//.test(String(texto || ''))) return null;
  if (P.lsTela && P.lsTela.L) lsFirmar(P.lsTela);
  const vao = P.lousas.filter((L) => lsAtual(L) !== (novaIA ? L.ultima : L.vista)).slice(-3).map((L) => ({ L, md: lsAtual(L) }));
  if (!vao.length) return null;
  return {
    texto: LS_MARCA + 'Eu mexi no texto da lousa. É esta versão que vale. Se eu pedir mudança nele, escreva o bloco lousa inteiro de novo, com o mesmo título.\n\n'
      + vao.map(({ L, md }) => { const q = '`'.repeat(Math.max(4, 1 + Math.max(0, ...(md.match(/`{3,}/g) || []).map((x) => x.length)))); return q + 'lousa ' + L.titulo + '\n' + md + '\n' + q; }).join('\n\n'),
    foi() { for (const { L, md } of vao) { L.vista = md; if (L.guardada) lsGuardar(P, L); } },
  };
}

/* ================= outra janela e o celular ================= */
function lousaChegou(d) {
  const N = d && d.lousa; if (!N || d.origem === LS_JANELA || typeof panes === 'undefined') return;
  for (const P of panes.values()) for (const L of P.lousas || []) {
    if (L.id !== N.id) continue;
    const V = P.lsTela && P.lsTela.L === L ? P.lsTela : null;
    if (V && (V.suja || V.pedindo)) continue;   // ele está mexendo aqui: esta tela grava por último
    Object.assign(L, { versoes: N.versoes, i: N.i, blocos: N.blocos, ultima: N.ultima, vista: N.vista, guardada: true, deMao: false });
    if (V && V.pintada !== lsAtual(L)) { const y = V.rolo.scrollTop; lsSoltarTrecho(V); lsPintar(V); V.pintada = lsAtual(L); V.rolo.scrollTop = y; } else if (V) lsBotoes(V);
  }
}
// no celular a conversa é o desenho do Mac: o cartão pede a lousa a ele e ela abre aqui
function lousaDoCelular(P, dados) {
  if (!dados || !Array.isArray(dados.versoes)) return;
  const lista = P.lousas = P.lousas || []; let L = lista.find((x) => x.id === dados.id);
  if (L) Object.assign(L, dados); else lista.push(L = dados);
  lousaAbrir(P, L);
}
if (typeof window !== 'undefined') window.Lousa = { paraMd: lsParaMd, partes: lsPartes, hash: lsHash, MARCA: LS_MARCA };
