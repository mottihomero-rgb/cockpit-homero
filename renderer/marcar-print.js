/* ============================================================================
   leva 11 (1): "Marcar e comentar" — circular, riscar e escrever em cima de um print.

   Quem usa vê o resultado como imagem (o print da página, o print que o agente tirou, a imagem
   que ele gerou), marca em cima o que quer mudar e manda ao chat com uma frase ("aumenta esse
   título", "tira isso"). Ele não precisa ler código.

   Por que não dentro do quadro branco: o quadro é de FLUXOGRAMA — tem rascunho guardado, o
   desenho que o Claude devolve e a leitura em texto das caixas e setas. Uma foto lá dentro
   misturaria tudo isso. Aqui é uma camada simples por cima da imagem, com a MESMA cara do
   quadro (as classes .qd-* do quadro.css: janela, ferramentas, cores, rodapé), e só o que um
   revisor usa: caneta, caixa, círculo, seta, as cores, desfazer e limpar.

   As marcas guardam a posição em px da IMAGEM (não da tela): ampliar ou rolar não as desloca,
   e na hora de mandar elas são pintadas em cima da imagem no tamanho original.
   Página comprida (um print de 7800 px de altura): vai só a faixa em volta das marcas
   (RevisarPrint.regiaoDasMarcas), senão a IA receberia uma tira ilegível.

   Carrega ANTES do app.js e não usa nada de lá. Uma porta só:
     window.MarcarPrint.abrir({ src, titulo, sub, escala, aoMandar(png, info) })
   aoMandar recebe o PNG (data URL) e { comentario, marcou, recorte, largura, altura } e devolve
   uma Promise: deu certo, a janela fecha; deu erro, a mensagem aparece e nada se perde.
   ========================================================================== */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const CORES = ['#FF453A', '#FF9F0A', '#34C759', '#0A84FF'];
  const FERRAMENTAS = [
    { f: 'caneta', ic: 'scribble', t: 'Caneta (P)' },
    { f: 'caixa', ic: 'rect', t: 'Caixa em volta (R)' },
    { f: 'circulo', ic: 'circle', t: 'Círculo em volta (O)' },
    { f: 'seta', ic: 'arrow', t: 'Seta (A)' },
    { f: 'mao', ic: 'move', t: 'Rolar a imagem (H)' },
  ];
  const TECLAS = { p: 'caneta', r: 'caixa', o: 'circulo', a: 'seta', h: 'mao' };
  const TETO_LADO = 4000;          // lado maior do que vai para o chat
  const TETO_DADOS = 5.5e6;        // data URL maior que isso vira JPEG (o celular corta em 8 MB)

  const ic = (n) => '<svg viewBox="0 0 16 16" class="ic" fill="none" stroke="currentColor" stroke-width="1.4" '
    + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ((window.CK_ICONES || {})[n] || '') + '</svg>';

  const M = {
    aberto: false, el: null, img: null, tinta: null, palco: null, folha: null, texto: null,
    mandar: null, aviso: null, marcas: [], gesto: null, ferramenta: 'caneta', cor: CORES[0],
    opcoes: null, escalaTela: 1, ocupado: false,
  };

  function caixa() {
    if (M.el) return M.el;
    const el = document.createElement('div');
    el.id = 'mpPainel';
    el.className = 'qd-painel mp-painel hidden';
    el.innerHTML = '<div class="qd-cx mp-cx" role="dialog" aria-modal="true" aria-label="Marcar e comentar">'
      + '<div class="qd-top"><span class="qd-tit">Marcar e comentar</span><span class="qd-sub mp-sub"></span>'
      + '<span class="qd-gap"></span>'
      + '<button class="qd-mini mp-desfazer" title="Desfazer (⌘Z)">' + ic('rewind') + '</button>'
      + '<button class="qd-mini mp-limpar" title="Apagar as marcas">' + ic('trash') + '</button>'
      + '<button class="qd-mini qd-x mp-x" title="Fechar (Esc)">' + ic('xmark') + '</button></div>'
      + '<div class="qd-corpo"><div class="qd-ferramentas mp-ferramentas"></div>'
      + '<div class="mp-palco"><div class="mp-folha"><img class="mp-img" alt=""><canvas class="mp-tinta"></canvas></div></div></div>'
      + '<div class="qd-rodape mp-rodape"><textarea class="mp-texto" rows="1" placeholder="O que mudar? Ex.: aumenta esse título, tira isso"></textarea>'
      + '<span class="mp-aviso" role="status"></span>'
      + '<button class="qd-bt qd-mandar mp-mandar" title="Mandar a imagem marcada e o texto para o chat (⌘↩)">' + ic('arrow-up') + '<span>Mandar</span></button></div>'
      + '</div>';
    document.body.appendChild(el);
    M.el = el;
    M.img = el.querySelector('.mp-img');
    M.tinta = el.querySelector('.mp-tinta');
    M.palco = el.querySelector('.mp-palco');
    M.folha = el.querySelector('.mp-folha');
    M.texto = el.querySelector('.mp-texto');
    M.mandar = el.querySelector('.mp-mandar');
    M.aviso = el.querySelector('.mp-aviso');

    const barra = el.querySelector('.mp-ferramentas');
    for (const f of FERRAMENTAS) {
      const b = document.createElement('button');
      b.className = 'qd-fer mp-fer'; b.dataset.f = f.f; b.title = f.t; b.setAttribute('aria-label', f.t);
      b.innerHTML = ic(f.ic);
      b.onclick = () => escolher(f.f);
      barra.appendChild(b);
    }
    const sep = document.createElement('span'); sep.className = 'qd-sep'; barra.appendChild(sep);
    const cores = document.createElement('div'); cores.className = 'qd-cores';
    for (const c of CORES) {
      const b = document.createElement('button');
      b.className = 'qd-cor mp-cor'; b.dataset.cor = c; b.style.background = c; b.title = 'Cor da marca';
      b.setAttribute('aria-label', 'Cor ' + c);
      b.onclick = () => { M.cor = c; pintarBarra(); };
      cores.appendChild(b);
    }
    barra.appendChild(cores);

    el.querySelector('.mp-x').onclick = () => fechar();
    el.querySelector('.mp-desfazer').onclick = () => { M.marcas.pop(); redesenhar(); pintarBarra(); };
    el.querySelector('.mp-limpar').onclick = () => { M.marcas = []; redesenhar(); pintarBarra(); };
    M.mandar.onclick = () => mandar();
    el.addEventListener('click', (e) => { if (e.target === el) fechar(); });
    M.texto.addEventListener('input', () => {
      M.texto.style.height = 'auto';
      M.texto.style.height = Math.min(120, M.texto.scrollHeight) + 'px';
    });

    M.tinta.addEventListener('pointerdown', aoApertar);
    M.tinta.addEventListener('pointermove', aoMover);
    M.tinta.addEventListener('pointerup', aoSoltar);
    M.tinta.addEventListener('pointercancel', aoSoltar);
    M.img.addEventListener('load', () => ajustarTamanho());
    if (window.ResizeObserver) new ResizeObserver(() => { if (M.aberto) ajustarTamanho(); }).observe(M.palco);
    return el;
  }

  function pintarBarra() {
    if (!M.el) return;
    for (const b of M.el.querySelectorAll('.mp-fer')) b.classList.toggle('ativa', b.dataset.f === M.ferramenta);
    for (const b of M.el.querySelectorAll('.mp-cor')) b.classList.toggle('ativa', b.dataset.cor === M.cor);
    M.el.querySelector('.mp-desfazer').disabled = !M.marcas.length;
    M.el.querySelector('.mp-limpar').disabled = !M.marcas.length;
    M.folha.classList.toggle('rolando', M.ferramenta === 'mao');
  }
  function escolher(f) { M.ferramenta = f; pintarBarra(); }

  /* a imagem cabe na largura do palco (e nunca passa do tamanho dela, dividido pela escala:
     o print do celular é tirado em 2x e aparece com a largura de um iPhone) */
  function ajustarTamanho() {
    const nw = M.img.naturalWidth, nh = M.img.naturalHeight;
    if (!nw || !nh) return;
    const escala = Math.max(1, Number(M.opcoes && M.opcoes.escala) || 1);
    const disponivel = Math.max(120, M.palco.clientWidth - 32);
    const largura = Math.min(nw / escala, disponivel);
    M.escalaTela = largura / nw;
    const altura = nh * M.escalaTela;
    M.folha.style.width = largura + 'px';
    M.folha.style.height = altura + 'px';
    const dpr = window.devicePixelRatio || 1;
    M.tinta.width = Math.round(largura * dpr);
    M.tinta.height = Math.round(altura * dpr);
    M.tinta.style.width = largura + 'px';
    M.tinta.style.height = altura + 'px';
    redesenhar();
  }

  // posição do ponteiro em px da IMAGEM
  function ponto(e) {
    const r = M.tinta.getBoundingClientRect();
    return { x: (e.clientX - r.left) / M.escalaTela, y: (e.clientY - r.top) / M.escalaTela };
  }
  const espessura = () => Math.max(3, Math.round((M.img.naturalWidth || 1000) / 260));

  function aoApertar(e) {
    if (M.ferramenta === 'mao' || e.button > 0) return;
    e.preventDefault();
    try { M.tinta.setPointerCapture(e.pointerId); } catch {}
    const p = ponto(e);
    M.gesto = { tipo: M.ferramenta, cor: M.cor, esp: espessura(), a: p, b: p, pontos: [p] };
    redesenhar();
  }
  function aoMover(e) {
    if (!M.gesto) return;
    const p = ponto(e);
    M.gesto.b = p;
    if (M.gesto.tipo === 'caneta') M.gesto.pontos.push(p);
    redesenhar();
  }
  function aoSoltar() {
    const g = M.gesto;
    M.gesto = null;
    if (!g) return;
    const caixaG = limites(g);
    // clique sem arrastar não vira marca (um ponto solto só sujaria a imagem)
    if (caixaG.w + caixaG.h > 4) M.marcas.push(g);
    redesenhar(); pintarBarra();
  }

  function limites(m) {
    const pts = m.tipo === 'caneta' ? m.pontos : [m.a, m.b];
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    const folga = (m.esp || 3) * 3;   // a ponta da seta e a grossura do traço
    return { x: x - folga, y: y - folga, w: Math.max(...xs) - x + folga * 2, h: Math.max(...ys) - y + folga * 2 };
  }

  /* pinta uma marca num contexto já na escala certa (coordenadas da imagem) */
  function pintarMarca(ctx, m) {
    ctx.save();
    ctx.strokeStyle = m.cor; ctx.fillStyle = m.cor;
    ctx.lineWidth = m.esp; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const { a, b } = m;
    ctx.beginPath();
    if (m.tipo === 'caneta') {
      const p = m.pontos;
      ctx.moveTo(p[0].x, p[0].y);
      for (let i = 1; i < p.length; i++) ctx.lineTo(p[i].x, p[i].y);
      ctx.stroke();
    } else if (m.tipo === 'caixa') {
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    } else if (m.tipo === 'circulo') {
      ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.max(1, Math.abs(b.x - a.x) / 2), Math.max(1, Math.abs(b.y - a.y) / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (m.tipo === 'seta') {
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      const ang = Math.atan2(b.y - a.y, b.x - a.x), t = m.esp * 4.5;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - t * Math.cos(ang - 0.45), b.y - t * Math.sin(ang - 0.45));
      ctx.lineTo(b.x - t * Math.cos(ang + 0.45), b.y - t * Math.sin(ang + 0.45));
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  function redesenhar() {
    const ctx = M.tinta.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, M.tinta.width, M.tinta.height);
    ctx.setTransform(M.escalaTela * dpr, 0, 0, M.escalaTela * dpr, 0, 0);
    for (const m of M.marcas) pintarMarca(ctx, m);
    if (M.gesto) pintarMarca(ctx, M.gesto);
  }

  /* a imagem que vai: a faixa em volta das marcas (ou tudo), com as marcas, no tamanho original
     (encolhida só se passar do teto) */
  function exportar() {
    const nw = M.img.naturalWidth, nh = M.img.naturalHeight;
    const R = window.RevisarPrint;
    const reg = R ? R.regiaoDasMarcas(M.marcas.map(limites), nw, nh) : { x: 0, y: 0, w: nw, h: nh, inteira: true };
    const k = R ? R.escalaParaCaber(reg.w, reg.h, TETO_LADO) : 1;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(reg.w * k)); c.height = Math.max(1, Math.round(reg.h * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.setTransform(k, 0, 0, k, -reg.x * k, -reg.y * k);
    ctx.drawImage(M.img, 0, 0);
    for (const m of M.marcas) pintarMarca(ctx, m);
    let png = c.toDataURL('image/png');
    if (png.length > TETO_DADOS) png = c.toDataURL('image/jpeg', 0.86);
    return { png, recorte: reg, largura: nw, altura: nh };
  }

  function avisar(txt, erro) {
    if (!M.aviso) return;
    M.aviso.textContent = txt || '';
    M.aviso.classList.toggle('erro', !!erro);
  }

  async function mandar() {
    if (M.ocupado || !M.opcoes) return;
    const comentario = M.texto.value.trim();
    if (!comentario && !M.marcas.length) { avisar('Marque em cima ou escreva o que mudar.', true); M.texto.focus(); return; }
    M.ocupado = true; M.mandar.disabled = true; M.mandar.classList.add('ocupado');
    avisar('Mandando…');
    try {
      const { png, recorte, largura, altura } = exportar();
      const r = await M.opcoes.aoMandar(png, { comentario, marcou: M.marcas.length > 0, recorte, largura, altura });
      if (r && r.error) throw new Error(r.error);
      fechar(true);
    } catch (e) {
      avisar('Não deu para mandar: ' + ((e && e.message) || e), true);
    } finally {
      M.ocupado = false;
      if (M.mandar) { M.mandar.disabled = false; M.mandar.classList.remove('ocupado'); }
    }
  }

  function aoTeclar(e) {
    if (!M.aberto) return;
    const noTexto = e.target === M.texto;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(); return; }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); mandar(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !noTexto) {
      e.preventDefault(); e.stopPropagation(); M.marcas.pop(); redesenhar(); pintarBarra(); return;
    }
    if (!noTexto && !e.metaKey && !e.ctrlKey && !e.altKey && TECLAS[e.key.toLowerCase()]) {
      e.preventDefault(); e.stopPropagation(); escolher(TECLAS[e.key.toLowerCase()]);
    }
  }

  /* abrir({ src, titulo, sub, escala, aoMandar }) */
  function abrir(opcoes) {
    const o = opcoes || {};
    if (!o.src || typeof o.aoMandar !== 'function') return false;
    caixa();
    M.opcoes = o;
    M.marcas = []; M.gesto = null; M.ferramenta = 'caneta'; M.cor = CORES[0];
    M.texto.value = o.texto || ''; M.texto.style.height = 'auto';
    avisar('');
    M.el.querySelector('.mp-sub').textContent = o.sub || '';
    M.el.querySelector('.qd-tit').textContent = o.titulo || 'Marcar e comentar';
    M.folha.style.width = ''; M.folha.style.height = '';
    M.img.src = o.src;
    M.el.classList.remove('hidden');
    M.aberto = true;
    document.addEventListener('keydown', aoTeclar, true);
    pintarBarra();
    if (M.img.complete) ajustarTamanho();
    M.palco.scrollTop = Math.max(0, Number(o.rolarPara) || 0);
    setTimeout(() => { try { M.texto.focus(); } catch {} }, 30);
    return true;
  }

  function fechar(mandou) {
    if (!M.aberto) return;
    // marcou e escreveu e fechou sem mandar: pergunta uma vez (Esc sem querer perdia tudo)
    if (!mandou && (M.marcas.length || M.texto.value.trim()) && !window.confirm('Fechar sem mandar? As marcas e o texto se perdem.')) return;
    M.aberto = false;
    M.el.classList.add('hidden');
    M.img.removeAttribute('src');
    M.marcas = []; M.gesto = null; M.opcoes = null;
    document.removeEventListener('keydown', aoTeclar, true);
  }

  window.MarcarPrint = { abrir, fechar, aberto: () => M.aberto, _estado: () => ({ marcas: M.marcas.length, ferramenta: M.ferramenta, cor: M.cor }) };
})();
