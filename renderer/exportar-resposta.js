/* Leva 13, G2 (item 6, 20/10/2026): exportar a resposta como imagem (PNG) ou PDF.

   Botão na barrinha da resposta (ao lado do copiar e do ouvir) → menu "Imagem (PNG)" / "PDF".
   A tela espera os gráficos e diagramas terminarem de desenhar (VisualBlocos.esperarDesenhos) e
   as imagens carregarem, e monta o INSTANTÂNEO da resposta (a primeira fala e as falas sem rótulo
   que vêm depois, como o copiar): o balão clonado, cada <canvas> virando <img> (o canvas do
   Chart.js é transparente: quem pinta o fundo é a folha do main), sem botões, barras, setinhas
   nem o código escondido; as "cascas" de fora (painel, coluna do chat) vão só com as classes,
   para o CSS da tela continuar valendo. Junto vai o CSS da tela (as folhas locais), a cor do
   fundo e o tema.
   Quem desenha e salva é o main (exportar-resposta.js da raiz: janela escondida, JavaScript
   desligado, 1080 px de largura), em ~/Downloads/Respostas Exportadas/ "AAAA-MM-DD Título.png",
   e o Finder mostra o arquivo. Aqui, depois, entra uma linha na conversa com o caminho como link
   de arquivo (clicar abre).
   Só no Mac: no celular (sem window.api.exportarResposta) o botão não nasce.

   Carrega antes do app.js e só define funções: quem chama é o botoesDeCopia (botaoExportar). Usa
   do app.js na hora do clique: $, ico, barraDeAcoes, abrirArquivo, avisoTemp, clearEmpty, scroll,
   panes. Do visual-blocos.js: VisualBlocos.esperarDesenhos. */

const exportarDisponivel = () => !window.SEM_ELECTRON && !!(window.api && typeof window.api.exportarResposta === 'function');

// a primeira fala da resposta e as falas sem rótulo que vêm depois (passos e avisos no meio não)
function falasDaResposta(msg) {
  const falas = [msg];
  for (let e = msg.nextElementSibling; e; e = e.nextElementSibling) {
    if (!e.classList || !e.classList.contains('msg')) continue;
    if (!e.classList.contains('emenda') || !e.classList.contains('bot')) break;
    falas.push(e);
  }
  return falas;
}

// o título do arquivo: o 1º título da resposta, senão a 1ª linha de texto
function tituloDaResposta(falas) {
  for (const f of falas) {
    const h = f.querySelector('.msg-body :is(h1,h2,h3,h4)');
    if (h && h.textContent.trim()) return h.textContent.trim();
  }
  for (const f of falas) {
    const corpo = f.querySelector('.msg-body');
    const linha = corpo && (corpo.innerText || corpo.textContent || '').split('\n').map((l) => l.trim()).find((l) => l.length > 2);
    if (linha) return linha.replace(/[:.]+$/, '');
  }
  return 'Resposta';
}

// o CSS da tela: as folhas locais (as de fora não existem; a CSP só deixa 'self')
function cssDaTela() {
  const partes = [];
  for (const folha of [...document.styleSheets]) {
    let regras;
    try { regras = folha.cssRules; } catch (_) { continue; }
    if (!regras) continue;
    for (const r of regras) partes.push(r.cssText);
  }
  return partes.join('\n');
}

// cor do fundo de verdade do chat (subindo até achar uma que não seja transparente)
function fundoDe(el) {
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (c && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(c)) return c;
  }
  return getComputedStyle(document.body).backgroundColor || '#ffffff';
}

/* o clone de uma fala, pronto para a folha */
function cloneDaFala(fala) {
  const copia = fala.cloneNode(true);
  // canvas não clona o desenho: vira a imagem do canvas original (mesma ordem)
  const originais = [...fala.querySelectorAll('canvas')];
  [...copia.querySelectorAll('canvas')].forEach((c, i) => {
    const o = originais[i];
    let dados = '';
    // gráfico de uma aba escondida mede zero (o celular pede de lá): vai a foto dele
    try { dados = o && o.width && o.height ? o.toDataURL('image/png') : o && typeof fotoDoGrafico === 'function' ? fotoDoGrafico(o) : ''; } catch (_) { dados = ''; }
    if (!dados) { c.remove(); return; }
    const img = document.createElement('img');
    img.className = 'exp-canvas'; img.alt = ''; img.src = dados;
    c.replaceWith(img);
  });
  /* leva 14 (T5): o baralho (```cartoes) sai com a pergunta E a resposta abertas: na tela a resposta só
     aparece no clique, e na imagem/PDF não há clique. O botão de cada cartão vira um bloco igual
     (.ct-aberto) ANTES da limpeza abaixo, que apaga todo <button>; o "Guardar" e o recado saem. */
  copia.querySelectorAll('.vb-cartoes .ct-cartao').forEach((b) => {
    const aberto = document.createElement('div');
    aberto.className = 'ct-cartao ct-aberto';
    aberto.append(...b.childNodes);
    b.replaceWith(aberto);
  });
  copia.querySelectorAll('.vb-cartoes .ct-rodape').forEach((n) => n.remove());
  // a lousa sai com o texto, não com o cartão
  copia.querySelectorAll('.vb-lousa').forEach((n) => { const d = document.createElement('div'); d.innerHTML = marked.parse((n.querySelector('.vb-fonte') || n).textContent); n.replaceWith(...d.childNodes); });
  // a interface sai: botões, barras, setinhas, marcador, o código escondido do desenho pronto
  // (leva 18: o player de áudio/vídeo também; na folha não toca e o endereço dele leva a chave da execução)
  copia.querySelectorAll('.msg-acoes, button, .tv-barra, .tv-seta, .vb-barra, .vb-marcador, [hidden], .entrega-img:empty, .entrega-midia, audio, video, script, style:not(svg style), iframe, object, embed').forEach((n) => n.remove());
  copia.querySelectorAll('.vb.vb-pronto:not(.vb-ver-codigo) .vb-fonte').forEach((n) => n.remove());
  copia.querySelectorAll('.vb.vb-ver-codigo .vb-desenho').forEach((n) => n.remove());
  // a altura fixa do desenho é a da tela larga: na folha o gráfico encolhe e sobrava um vão
  copia.querySelectorAll('.vb-desenho').forEach((n) => { n.style.height = ''; n.style.minHeight = ''; });
  // só o que é desenho: nada de evento, foco, edição nem link clicável
  for (const n of [copia, ...copia.querySelectorAll('*')]) {
    for (const at of [...n.attributes]) {
      const nome = at.name.toLowerCase();
      if (nome.startsWith('on') || nome === 'contenteditable' || nome === 'tabindex' || nome === 'title' || nome === 'data-caminho') n.removeAttribute(at.name);
      else if ((nome === 'href' || nome === 'xlink:href') && !String(at.value).startsWith('#')) n.removeAttribute(at.name);
      else if (nome === 'src' && n.tagName !== 'IMG') n.removeAttribute(at.name);
      else if (nome === 'src' && !/^data:image\//i.test(at.value)) n.removeAttribute(at.name);
    }
  }
  copia.classList.remove('chegando');
  return copia;
}

/* o instantâneo da resposta: { corpo, css, fundo, tema, classeHtml, classeBody, titulo } */
function instantaneoDaResposta(falas) {
  const primeira = falas[0];
  const folha = document.createElement('div');
  folha.className = 'exp-folha';
  for (const f of falas) folha.appendChild(cloneDaFala(f));
  // as cascas (de dentro para fora) até o <body>: só a etiqueta e as classes
  let dentro = folha;
  for (let e = primeira.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    const casca = document.createElement(/^(div|section|main|article|aside)$/i.test(e.tagName) ? e.tagName.toLowerCase() : 'div');
    /* o "focus" do chat em foco sai: aqui ele desenha o contorno azul do painel em volta da altura da janela, que na
       folha virava uma moldura cortando a resposta no meio */
    casca.className = (typeof e.className === 'string' ? e.className : '').replace(/(^|\s)focus(?=\s|$)/g, ' ').trim() + ' exp-casca';
    casca.appendChild(dentro);
    dentro = casca;
  }
  return {
    corpo: dentro.outerHTML,
    css: cssDaTela(),
    fundo: fundoDe(primeira),
    tema: document.documentElement.getAttribute('data-theme') || '',
    classeHtml: document.documentElement.className || '',
    classeBody: document.body.className || '',
    titulo: tituloDaResposta(falas),
  };
}

// espera os desenhos e as imagens da resposta
async function esperarResposta(falas) {
  const VB = window.VisualBlocos;
  const espera = [];
  for (const f of falas) {
    if (VB && typeof VB.esperarDesenhos === 'function') espera.push(VB.esperarDesenhos(f));
    for (const img of f.querySelectorAll('img')) if (!img.complete && img.decode) espera.push(img.decode().catch(() => {}));
  }
  let t;
  await Promise.race([Promise.all(espera), new Promise((r) => { t = setTimeout(r, 15000); })]);
  clearTimeout(t);
}

function chatDaResposta(msg) {
  const el = msg && msg.closest('.pane');
  return el && el.dataset && typeof panes !== 'undefined' ? panes.get(el.dataset.id) || null : null;
}

// a linha na conversa com o caminho do arquivo (clicar abre)
function avisarExportado(P, r) {
  if (!P || !P.chat) return null;
  if (typeof clearEmpty === 'function') clearEmpty(P);
  const d = document.createElement('div');
  d.className = 'note exp-feito';
  const ic = document.createElement('span');
  ic.className = 'exp-ic';
  ic.innerHTML = typeof ico === 'function' ? ico(r.formato === 'pdf' ? 'doc' : 'photo') : '';
  const a = document.createElement('a');
  a.className = 'arquivo'; a.href = '#'; a.textContent = r.arquivo; a.title = r.arquivo;
  a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (typeof abrirArquivo === 'function') abrirArquivo(P, r.arquivo); };
  d.append(ic, document.createTextNode((r.formato === 'pdf' ? 'PDF' : 'Imagem') + ' salva: '), a);
  if (r.cortado) d.appendChild(document.createTextNode(' (a resposta é muito comprida: a imagem parou no meio; o PDF leva ela inteira)'));
  P.chat.appendChild(d);
  if (typeof scroll === 'function') scroll(P, true);
  return d;
}

// doCelular: pedido do celular espelho: nada aparece no Mac (sem abrir o Finder, sem linha na conversa)
async function exportarResposta(msg, formato, botao, doCelular) {
  if (!exportarDisponivel() || !msg) return null;
  const P = chatDaResposta(msg);
  if (botao) { botao.disabled = true; botao.classList.add('exportando'); }
  try {
    const falas = falasDaResposta(msg);
    await esperarResposta(falas);
    const pedido = { ...instantaneoDaResposta(falas), formato, semRevelar: !!doCelular };
    let r;
    try { r = await window.api.exportarResposta(pedido); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    if (doCelular) return r;
    if (r && r.ok) avisarExportado(P, r);
    else if (P && typeof avisoTemp === 'function') avisoTemp(P, 'Não consegui exportar: ' + ((r && r.error) || 'erro desconhecido'), true);
    return r;
  } finally {
    if (botao) { botao.disabled = false; botao.classList.remove('exportando'); }
  }
}

/* ---------- o botão e o menu ---------- */
let expMenuAberto = null;
function fecharMenuExportar() {
  if (!expMenuAberto) return;
  const { menu, fora, tecla, doc } = expMenuAberto;
  expMenuAberto = null;
  menu.remove();
  doc.removeEventListener('mousedown', fora, true);
  doc.removeEventListener('keydown', tecla, true);
}
function abrirMenuExportar(msg, bt, fazer = exportarResposta) {   // fazer: o celular pede o arquivo ao Mac
  fecharMenuExportar();
  // janela separada (27/10/2026): o menu abre no documento do botão (a janela separada, se o chat estiver solto)
  const doc = (bt && bt.ownerDocument) || document, janela = doc.defaultView || window;
  const menu = document.createElement('div');
  menu.className = 'exp-menu';
  menu.setAttribute('role', 'menu');
  const item = (formato, icone, texto) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'exp-item'; b.setAttribute('role', 'menuitem'); b.dataset.formato = formato;
    b.innerHTML = (typeof ico === 'function' ? ico(icone) : '') + '<span>' + texto + '</span>';
    b.addEventListener('click', (e) => { e.stopPropagation(); fecharMenuExportar(); fazer(msg, formato, bt); });
    return b;
  };
  menu.append(item('png', 'photo', 'Imagem (PNG)'), item('pdf', 'doc', 'PDF'));
  doc.body.appendChild(menu);
  const r = bt.getBoundingClientRect();
  const largura = menu.offsetWidth || 160;
  menu.style.left = Math.max(8, Math.min(r.left, janela.innerWidth - largura - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, janela.innerHeight - (menu.offsetHeight || 70) - 8) + 'px';
  const fora = (e) => { if (!menu.contains(e.target) && e.target !== bt && !bt.contains(e.target)) fecharMenuExportar(); };
  const tecla = (e) => { if (e.key === 'Escape') { e.stopPropagation(); fecharMenuExportar(); bt.focus(); } };
  doc.addEventListener('mousedown', fora, true);
  doc.addEventListener('keydown', tecla, true);
  expMenuAberto = { menu, fora, tecla, bt, doc };
  const primeiro = menu.querySelector('.exp-item');
  if (primeiro) primeiro.focus();
  return menu;
}

// o botão nasce junto com o copiar da resposta (botoesDeCopia, no app.js)
function botaoExportar(msg) {
  if (!exportarDisponivel() || !msg || $('.bt-exportar', msg)) return null;
  const bt = document.createElement('button');
  bt.type = 'button';
  bt.className = 'bt-exportar';
  bt.innerHTML = typeof ico === 'function' ? ico('download') : '';
  bt.title = 'Exportar a resposta (imagem ou PDF, para mandar no WhatsApp)';
  bt.setAttribute('aria-label', bt.title);
  bt.setAttribute('aria-haspopup', 'menu');
  bt.addEventListener('click', (e) => {
    e.stopPropagation();
    if (expMenuAberto && expMenuAberto.bt === bt) { fecharMenuExportar(); return; }
    abrirMenuExportar(msg, bt);
  });
  bt.paraCelular = (formato) => exportarResposta(msg, formato, null, true);
  barraDeAcoes(msg).appendChild(bt);
  return bt;
}

window.ExportarResposta = { exportarDisponivel, falasDaResposta, tituloDaResposta, instantaneoDaResposta, cloneDaFala, exportarResposta, botaoExportar, avisarExportado };
