/* Leva 13, G3 (20/10/2026): MINI PÁGINA na conversa, como os artifacts do Claude.

   A IA escreve UM documento HTML (CSS e JavaScript dentro dele) num bloco ```artefato e a
   conversa mostra um CARTÃO: título (do <title>), uma prévia e os botões
     ▶ Abrir · ⤢ Tela grande · ↻ Recarregar · ↓ Salvar · </> Código · copiar.
   ▶ abre a página no VISOR do painel (o mesmo painel por cima dos chats do arquivo e do
   navegador interno). Ela não é HTML desta tela: é uma vista nativa trancada que o main põe
   em cima do corpo do visor (mini-pagina.js na raiz explica as travas). Por isso:
     - a página nunca roda DENTRO da conversa (uma vista nativa por cima de um chat que rola
       seria frágil); a conversa só tem o cartão;
     - quando algo da tela abre por cima do visor (menu, sheet), a vista some e volta depois
       (a mesma conta do navegador interno: medirSite);
     - trocar de aba, fechar o visor (✕, Esc, ⌘W), fechar o chat ou a aba FECHA a página — o
       processo dela morre. Uma só por janela: abrir outra fecha a de antes.
   ⤢ leva a mesma página (com o estado dela) para uma janela própria, grande.
   ↓ Salvar grava "AAAA-MM-DD Título.html" (uma casca trancada com a página dentro: mini-pagina.js
   na raiz, SALVAR, diz o que ela garante fora do Cockpit) em <pasta do projeto>/Mini Páginas (o main confere a
   pasta e nunca sobrescreve) e põe o caminho na conversa.

   Streaming: o cartão nasce com "montando…" e só se monta quando o bloco FECHA (o mesmo
   caminho do gráfico: visual-blocos.js chama montar() só no texto que já fechou). Limite de
   300 KB. Celular (index-web.html): só o cartão, o código e "abra no Mac" — o JavaScript da IA
   nunca roda no telefone.

   Formato para a IA (G4): MiniPagina.textoFormatoArtefato(), que também entra no
   VisualBlocos.instrucaoParaIA().

   REABRIR NO COCKPIT (20/10). Link para uma mini página SALVA (o arquivo da casca,
   com a marca) abre na MESMA caixa, no visor: o main lê o arquivo, confere e tira o HTML do srcdoc
   (abrirArquivo no mini-pagina.js da raiz). A diferença é a memória: partição persistente só
   daquele arquivo, então o localStorage e o IndexedDB da página FICAM entre as aberturas.
   Barra do visor nesse modo: ↻ · </> Código · copiar · Finder (no lugar do Salvar: o arquivo já
   existe) · apagar memória · ⤢ · ✕. O "Abrir no Mac" de uma mini página salva oferece abrir aqui. */

const MP_TETO = 300 * 1024;
const MP_LINGUAS = ['artefato', 'artifact'];
const MP_ICONES = {
  pagina: '<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M2 5.75h12"/><path d="M5.5 8.5l-1.75 1.5 1.75 1.5M10.5 8.5l1.75 1.5-1.75 1.5"/>',
  abrir: '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor" stroke="none"/>',
  grande: '<path d="M9.5 2.5h4v4M13.5 2.5L9.25 6.75M6.5 13.5h-4v-4M2.5 13.5l4.25-4.25"/>',
  recarregar: '<path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71"/><path d="M13.25 2.5v3.25H10"/>',
  salvar: '<path d="M8 2.25v8.25M4.75 7.25L8 10.5l3.25-3.25M2.75 13.5h10.5"/>',
  codigo: '<path d="M5.25 4.5L1.75 8l3.5 3.5M10.75 4.5L14.25 8l-3.5 3.5M9.25 3l-2.5 10"/>',
  copiar: '<rect x="5.25" y="5.25" width="8" height="8" rx="1.5"/><path d="M10.75 5.25V3.5a1.25 1.25 0 0 0-1.25-1.25h-6A1.25 1.25 0 0 0 2.25 3.5v6a1.25 1.25 0 0 0 1.25 1.25h1.75"/>',
  desenho: '<path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z"/><circle cx="8" cy="8" r="2"/>',
  celular: '<rect x="4.5" y="1.75" width="7" height="12.5" rx="1.6"/><path d="M7.25 12h1.5"/>',
  fechar: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  finder: '<path d="M1.75 4.25a1 1 0 0 1 1-1h3.5l1.5 1.5h5.5a1 1 0 0 1 1 1v6.75a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z"/>',
  apagar: '<path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4 4.25l.6 8.6a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.6M6.75 6.75v4.5M9.25 6.75v4.5"/>',
};
const mpIco = (n) => '<svg viewBox="0 0 16 16" class="ic" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (MP_ICONES[n] || '') + '</svg>';
const mpEscapar = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mpBytes = (s) => { try { return new TextEncoder().encode(String(s)).length; } catch { return String(s).length * 3; } };

/* o mesmo <title> que o main lê (mini-pagina.js): texto limpo, até 80 letras */
function tituloDaMini(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(String(html || ''));
  if (!m) return '';
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  let s = m[1].replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d{1,7});/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => { const c = parseInt(n, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; })
    .replace(/&([a-z]+);/gi, (t, n) => (Object.prototype.hasOwnProperty.call(ent, n.toLowerCase()) ? ent[n.toLowerCase()] : t))
    // auditoria rodada 2: o mesmo corte do main (exportar-resposta.js, semInvisiveis): controle vira
    // espaço; marca de direção (U+202E…), isolante e invisível somem
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g, '')
    .replace(/\s+/g, ' ').trim();
  if (s.length > 80) s = s.slice(0, 79) + '…';
  return s;
}
/* confere antes de mostrar os botões (o main confere de novo): { ok, titulo, bytes } ou { ok:false, erro } */
function conferirMini(fonte) {
  const s = typeof fonte === 'string' ? fonte : '';
  if (!s.trim()) return { ok: false, erro: 'a mini página está vazia' };
  const bytes = mpBytes(s);
  if (bytes > MP_TETO) return { ok: false, erro: 'a mini página passa de 300 KB (tem ' + Math.ceil(bytes / 1024) + ' KB)' };
  if (!/<[a-z!]/i.test(s)) return { ok: false, erro: 'o bloco não parece uma página HTML' };
  return { ok: true, titulo: tituloDaMini(s) || 'Mini página', bytes };
}
const mpTamanho = (b) => (b < 1024 ? b + ' bytes' : Math.max(1, Math.round(b / 1024)) + ' KB');

/* ---------------- o texto que vai para a IA (G4) ----------------
   mora no renderer/instrucao-visual.js (window.InstrucaoVisual), lido também pelo main */
function textoFormatoArtefato() {
  const I = (typeof window !== 'undefined' && window.InstrucaoVisual) || {};
  return typeof I.textoFormatoArtefato === 'function' ? I.textoFormatoArtefato() : '';
}

/* ---------------- o cartão (o que o marked devolve) ---------------- */
function htmlCartaoMini(codigo, aberto) {
  return '<div class="vb vb-artefato' + (aberto ? ' vb-aberto' : '') + '" data-vb="artefato">'
    + '<div class="vb-barra"><span class="vb-nome">' + mpIco('pagina') + '<span>Mini página</span></span><span class="vb-acoes"></span></div>'
    + '<div class="vb-desenho mp-previa"><span class="vb-marcador">' + mpIco('pagina') + '<span>montando…</span></span></div>'
    + '<pre class="vb-fonte"><code class="language-artefato">' + mpEscapar(codigo) + '</code></pre>'
    + '</div>';
}

const mpDisponivel = () => !window.SEM_ELECTRON && !!window.api && typeof window.api.miniPedido === 'function';
const mpFonte = (cartao) => { const c = cartao && cartao.querySelector('.vb-fonte code'); return c ? c.textContent : ''; };
const mpPedir = (acao, paneId, dados) => {
  try { return Promise.resolve(window.api.miniPedido(acao, paneId, dados)).catch((e) => ({ ok: false, erro: String((e && e.message) || e) })); }
  catch (e) { return Promise.resolve({ ok: false, erro: String((e && e.message) || e) }); }
};
const mpPainel = (el) => {
  const pe = el && el.closest && el.closest('.pane');
  return pe && typeof panes !== 'undefined' ? panes.get(pe.dataset.id) || null : null;
};
const mpMiniaturas = new Map();   // id do cartão -> imagem (data:image/png) que o main mandou

let mpAberta = null;   // { P, chave, ficha, onde: 'visor'|'grande', ultimo }

function mpBotao(classe, icone, texto, titulo, acao) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'vb-bt ' + classe;
  b.innerHTML = mpIco(icone) + (texto ? '<span>' + texto + '</span>' : '');
  b.title = titulo; b.setAttribute('aria-label', titulo);
  b.addEventListener('click', (e) => { e.stopPropagation(); acao(b); });
  return b;
}

function mpAlternarCodigo(cartao, b) {
  cartao.classList.toggle('vb-ver-codigo');
  const ver = cartao.classList.contains('vb-ver-codigo');
  b.innerHTML = mpIco(ver ? 'desenho' : 'codigo') + '<span>' + (ver ? 'Prévia' : 'Código') + '</span>';
  b.title = ver ? 'Voltar para a prévia' : 'Ver o código da página';
  b.setAttribute('aria-pressed', ver ? 'true' : 'false');
}
function mpCopiar(cartao, b) {
  const t = mpFonte(cartao);
  if (typeof copiarTexto === 'function') copiarTexto(t, b);
  else if (navigator.clipboard) navigator.clipboard.writeText(t).catch(() => {});
}

function mpFalhou(cartao, motivo) {
  cartao.classList.remove('vb-pronto');
  cartao.classList.add('vb-erro');
  const lugar = cartao.querySelector('.vb-desenho'); if (lugar) lugar.innerHTML = '';
  let aviso = cartao.querySelector('.vb-aviso');
  if (!aviso) { aviso = document.createElement('div'); aviso.className = 'vb-aviso'; cartao.insertBefore(aviso, cartao.querySelector('.vb-fonte')); }
  aviso.textContent = '⚠︎ ' + motivo + '. Mostrando o código.';
  const acoes = cartao.querySelector('.vb-acoes');
  if (acoes && !acoes.childNodes.length) acoes.appendChild(mpBotao('vb-copiar bt-copiar', 'copiar', '', 'Copiar o código', (b) => mpCopiar(cartao, b)));
  return false;
}

/* monta o cartão que FECHOU: a prévia (título, tamanho, miniatura) e os botões */
function montarCartaoMini(cartao) {
  if (!cartao || cartao.dataset.mpMontado) return true;
  if (cartao.classList.contains('vb-aberto')) return mpFalhou(cartao, 'o bloco ficou sem fechar');
  const fonte = mpFonte(cartao);
  const v = conferirMini(fonte);
  if (!v.ok) return mpFalhou(cartao, v.erro);
  cartao.dataset.mpMontado = '1';
  if (!cartao.dataset.mpId) cartao.dataset.mpId = 'mp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  cartao.dataset.mpTitulo = v.titulo;
  const mac = mpDisponivel();
  /* Cockpit da Equipe (ordem 09, 11/12/2026): no navegador a mini página roda AQUI, num quadro trancado
     (iframe sandbox sem allow-same-origin + /mini-casca com CSP sem rede). Sem acesso ao site, aos cookies nem à internet. */
  const web = !mac && document.documentElement.classList.contains('ck-equipe');
  const nome = cartao.querySelector('.vb-nome span');
  if (nome) nome.textContent = 'Mini página';
  const previa = cartao.querySelector('.mp-previa');
  previa.innerHTML = '';
  const capa = document.createElement('div');
  capa.className = 'mp-capa';
  const foto = document.createElement('div');
  foto.className = 'mp-foto';
  foto.innerHTML = mpIco(mac ? 'pagina' : 'celular');
  const info = document.createElement('div');
  info.className = 'mp-info';
  const tit = document.createElement('strong');
  tit.className = 'mp-titulo'; tit.textContent = v.titulo; tit.title = v.titulo;
  const sub = document.createElement('span');
  sub.className = 'mp-sub';
  sub.textContent = (mac || web) ? 'Página interativa' : 'Página interativa · só o código';
  if (web) foto.innerHTML = mpIco('pagina');
  info.append(tit, sub);
  capa.append(foto, info);
  if (mac) {
    const abrir = document.createElement('button');
    abrir.type = 'button'; abrir.className = 'mp-principal';
    abrir.innerHTML = mpIco('abrir') + '<span>Abrir</span>';
    abrir.title = 'Abrir a mini página no painel';
    abrir.addEventListener('click', (e) => { e.stopPropagation(); abrirMini(cartao); });
    capa.appendChild(abrir);
    // clicar na prévia (fora dos botões) também abre
    previa.addEventListener('click', (e) => { if (!e.target.closest('button')) abrirMini(cartao); });
  }
  if (web) {
    const abrir = document.createElement('button');
    abrir.type = 'button'; abrir.className = 'mp-principal';
    abrir.innerHTML = mpIco('abrir') + '<span>Abrir</span>';
    abrir.title = 'Abrir a mini página aqui na conversa';
    abrir.addEventListener('click', (e) => { e.stopPropagation(); mpWebAbrir(cartao); });
    capa.appendChild(abrir);
  }
  previa.appendChild(capa);
  const acoes = cartao.querySelector('.vb-acoes');
  acoes.innerHTML = '';
  if (web) {
    acoes.append(
      mpBotao('mp-bt-abrir', 'abrir', 'Abrir', 'Abrir a mini página aqui na conversa', () => mpWebAbrir(cartao)),
      mpBotao('mp-bt-grande', 'grande', 'Tela grande', 'Abrir em tela grande', () => mpWebAbrir(cartao, true)),
      mpBotao('mp-bt-recarregar', 'recarregar', '', 'Recarregar a mini página', () => mpWebAbrir(cartao, null, true)),
    );
  }
  if (mac) {
    acoes.append(
      mpBotao('mp-bt-abrir', 'abrir', 'Abrir', 'Abrir a mini página no painel', () => abrirMini(cartao)),
      mpBotao('mp-bt-grande', 'grande', 'Tela grande', 'Abrir numa janela grande', () => abrirMini(cartao, { grande: true })),
      mpBotao('mp-bt-recarregar', 'recarregar', '', 'Recarregar a mini página', () => recarregarMini(cartao)),
      mpBotao('mp-bt-salvar', 'salvar', 'Salvar', 'Salvar como .html na pasta do projeto (Mini Páginas). Aberto fora do Cockpit, roda num quadro trancado: sem navegar, sem janela, sem formulário', (b) => salvarMini(cartao, b)),
    );
  }
  acoes.append(
    mpBotao('mp-bt-codigo', 'codigo', 'Código', 'Ver o código da página', (b) => mpAlternarCodigo(cartao, b)),
    mpBotao('vb-copiar bt-copiar', 'copiar', '', 'Copiar o código', (b) => mpCopiar(cartao, b)),
  );
  cartao.classList.remove('vb-erro');
  cartao.classList.add('vb-pronto');
  const img = mpMiniaturas.get(cartao.dataset.mpId);
  if (img) mpPorMiniatura(cartao, img);
  mpMarcarCartoes();
  return true;
}

function mpPorMiniatura(cartao, imagem) {
  const foto = cartao.querySelector('.mp-foto');
  if (!foto) return;
  foto.innerHTML = '';
  const img = document.createElement('img');
  img.alt = ''; img.src = imagem; img.draggable = false;
  foto.classList.add('com-foto');
  foto.appendChild(img);
}

// janela separada (27/10/2026, auditoria 2): os cartões do chat solto moram no documento da janela dele
const mpCartoes = (chave) => {
  const raizes = [document];
  try { if (typeof panes !== 'undefined') for (const P of panes.values()) if (P && P.solta && P.el) raizes.push(P.el); } catch {}
  return raizes.flatMap((r) => [...r.querySelectorAll('.vb-artefato[data-mp-id]')]).filter((c) => !chave || c.dataset.mpId === chave);
};
function mpMarcarCartoes() {
  for (const c of mpCartoes()) {
    const aberta = !!mpAberta && mpAberta.chave === c.dataset.mpId;
    c.classList.toggle('mp-aberta', aberta);
    for (const b of c.querySelectorAll('.mp-bt-abrir, .mp-principal')) {
      b.setAttribute('aria-pressed', aberta ? 'true' : 'false');
      const s = b.querySelector('span'); if (s) s.textContent = aberta ? 'Aberta' : 'Abrir';
    }
  }
}

/* ---------------- o visor no modo mini página ---------------- */
function mpVisor(P) { return P && P.el ? P.el.querySelector('.p-visor') : null; }

function mpPrepararVisor(P, titulo, modo = 'chat') {
  if (P.fecharSite) P.fecharSite();   // o visor é um só: um site aberto nele sai antes
  const v = mpVisor(P);
  v.pedidoArquivo = null;
  const marcar = v.querySelector('.visor-marcar'); if (marcar) marcar.remove();
  v.classList.add('com-mini');
  v.onclick = null;   // a margem não fecha: um clique torto perderia o que ele fez na página
  const ic = v.querySelector('.visor-ic'); if (ic) ic.innerHTML = mpIco('pagina');
  const nome = v.querySelector('.visor-nome'); if (nome) nome.textContent = titulo;
  const cam = v.querySelector('.visor-caminho');
  if (cam && modo === 'arquivo') { cam.textContent = 'mini página salva · memória guardada · sem internet'; cam.title = 'Roda isolada: sem internet, sem acesso ao ' + (typeof MAQUINA === 'string' ? MAQUINA : 'Mac') + ' nem ao Cockpit. O que ela guarda fica para a próxima vez.'; }   // Windows (22/10/2026): MAQUINA do app.js
  else if (cam) { cam.textContent = 'mini página · sem internet'; cam.title = 'Roda isolada: sem internet, sem acesso ao ' + (typeof MAQUINA === 'string' ? MAQUINA : 'Mac') + ' nem ao Cockpit'; }
  v.classList.remove('mp-vendo-codigo');
  let nav = v.querySelector('.mp-nav');
  if (nav && nav.dataset.modo !== modo) { nav.remove(); nav = null; }
  if (!nav) {
    nav = document.createElement('div');
    nav.className = 'mp-nav';
    nav.dataset.modo = modo;
    const bt = (classe, icone, texto, titulo2, acao) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'mp-nav-bt ' + classe;
      b.innerHTML = mpIco(icone) + '<span>' + texto + '</span>';
      b.title = titulo2; b.setAttribute('aria-label', titulo2);
      b.onclick = (e) => { e.stopPropagation(); acao(b); };
      nav.appendChild(b);
    };
    bt('mp-nv-recarregar', 'recarregar', 'Recarregar', 'Recarregar a mini página (⌘R)', () => { if (mpAberta) mpPedir('recarregar', mpAberta.P.id); });
    if (modo === 'arquivo') {
      // o arquivo já existe: no lugar do Salvar, o Finder; e a memória guardada pode ser apagada
      bt('mp-nv-codigo', 'codigo', 'Código', 'Ver o código da página', (b) => mpAlternarCodigoDoArquivo(b));
      bt('mp-nv-copiar', 'copiar', 'Copiar', 'Copiar o código da página', (b) => { const a = mpAberta; if (a && a.arquivo && a.arquivo.html && typeof copiarTexto === 'function') copiarTexto(a.arquivo.html, b); });
      bt('mp-nv-finder', 'finder', 'Finder', 'Mostrar o arquivo no Finder', () => { if (mpAberta) mpPedir('mostrarNoFinder', mpAberta.paneId); });
      bt('mp-nv-apagar', 'apagar', 'Apagar memória', 'Apagar a memória desta mini página (o que ela guardou some e ela recomeça do zero)', (b) => mpApagarMemoria(b));
    } else {
      bt('mp-nv-salvar', 'salvar', 'Salvar', 'Salvar como .html na pasta do projeto', (b) => { const c = mpAberta && mpCartoes(mpAberta.chave)[0]; if (c) salvarMini(c, b); });
    }
    v.querySelector('.visor-top').insertBefore(nav, v.querySelector('.visor-abrir'));
  }
  const grande = v.querySelector('.visor-abrir');
  grande.classList.remove('hidden');
  grande.innerHTML = mpIco('grande') + '<span>Tela grande</span>';
  grande.title = 'Levar a mini página para uma janela grande';
  grande.onclick = (e) => { e.stopPropagation(); mpIrParaGrande(); };
  const x = v.querySelector('.visor-x');
  x.innerHTML = mpIco('fechar');
  x.title = 'Fechar a mini página (⌘W)';
  x.onclick = () => (typeof fecharVisor === 'function' ? fecharVisor(P) : mpFecharDoPainel(P));
  v.querySelector('.visor-corpo').innerHTML = '';
  if (typeof posicionarVisor === 'function') posicionarVisor(v);
  v.classList.remove('hidden');
  // como o P.fecharSite: quem fecha o visor, o chat ou a aba só chama isto, se existir
  P.fecharMini = () => mpFecharDoPainel(P);
}

// devolve o visor ao jeito de arquivo (a barra da mini página sai). Não esconde: quem chama decide.
function mpLimparVisor(P) {
  if (!P) return;
  delete P.fecharMini;
  const v = mpVisor(P);
  if (!v) return;
  v.classList.remove('com-mini', 'mp-vendo-codigo');
  const nav = v.querySelector('.mp-nav'); if (nav) nav.remove();
  const x = v.querySelector('.visor-x'); if (x) x.title = 'Fechar (Esc)';
  const corpo = v.querySelector('.visor-corpo'); if (corpo && mpObsCorpo) { try { mpObsCorpo.unobserve(corpo); } catch {} }
}
/* auditoria rodada 2 (20/10): antes daqui era só o mpLimparVisor, que apaga o P.fecharMini — e o
   fecharVisor logo abaixo não achava mais quem pedisse ao main para fechar. Na troca de aba (ou
   aba oculta) a vista nativa ficava viva POR CIMA da outra aba e o ⌘W fechava um chat errado.
   Agora todo caminho que esconde o visor passa pelo mpFecharDoPainel: se a mini página ainda é
   deste visor, o main fecha a vista ANTES; se já saiu (abrir outra, ir para a tela grande, o
   main avisou que fechou), ele só limpa. */
function mpEsconderVisor(P) {
  mpFecharDoPainel(P);
  if (typeof fecharVisor === 'function') fecharVisor(P);
  else { const v = mpVisor(P); if (v) v.classList.add('hidden'); }
}

/* chamado pelo fecharVisor/fecharChat/fecharAba (P.fecharMini) e pelo ✕ */
function mpFecharDoPainel(P) {
  const era = mpAberta && mpAberta.P === P && mpAberta.onde === 'visor';
  mpLimparVisor(P);
  if (era) {
    mpAberta = null;
    mpPedir('fechar', P.id);
    mpMarcarCartoes();
  }
  mpDesligar();
}

/* ---------------- abrir, tela grande, recarregar, salvar ---------------- */
async function abrirMini(cartao, opcoes = {}) {
  if (!mpDisponivel() || !cartao) return false;
  const fonte = mpFonte(cartao);
  const v = conferirMini(fonte);
  const P = mpPainel(cartao);
  if (!v.ok) { if (P && typeof avisoTemp === 'function') avisoTemp(P, 'Não dá para abrir: ' + v.erro + '.', true); return false; }
  const chave = cartao.dataset.mpId;
  // janela separada (27/10/2026): o visor da filha não recebe a vista nativa (presa à principal): Tela grande + aviso
  const solta = !!(P && P.solta);
  const grande = opcoes.grande === true || !P || !mpVisor(P) || solta;
  if (solta && opcoes.grande !== true && typeof avisoNaJanelaSeparada === 'function') avisoNaJanelaSeparada(P, 'mini');
  if (mpAberta && mpAberta.chave === chave) {
    if (grande && mpAberta.onde === 'visor') return mpIrParaGrande();
    if (mpAberta.onde === 'grande') { mpPedir('grande', mpAberta.paneId); return true; }
    return true;   // já está no visor
  }
  // outra mini página aberta: a tela dela sai (o main fecha o processo antes de abrir a nova)
  if (mpAberta) { const velha = mpAberta; mpAberta = null; if (velha.onde === 'visor' && velha.P) mpEsconderVisor(velha.P); }
  const paneId = P ? P.id : (typeof ESTA_TELA === 'string' ? ESTA_TELA : '') + 'solta';
  mpAberta = { P, paneId, chave, ficha: null, onde: grande ? 'grande' : 'visor', ultimo: '' };
  const meu = mpAberta;   // a MESMA abertura (fechar e reabrir o mesmo cartão no meio dá a mesma chave)
  let m = { rect: null, visivel: false };
  if (!grande) {
    mpPrepararVisor(P, v.titulo);
    mpLigar(P);
    m = mpMedir(P);
    mpAberta.ultimo = JSON.stringify(m);
  }
  mpMarcarCartoes();
  const r = await mpPedir('abrir', paneId, { chave, html: fonte, rect: m.rect, visivel: m.visivel, grande });
  if (mpAberta !== meu) return false;   // trocou no meio
  if (!r || !r.ok) {
    const a = mpAberta; mpAberta = null;
    if (a.onde === 'visor' && a.P) mpEsconderVisor(a.P);
    mpMarcarCartoes();
    // cancelado = o main desistiu porque o visor fechou no meio (não é erro para mostrar)
    if (!(r && r.cancelado) && P && typeof avisoTemp === 'function') avisoTemp(P, 'Não consegui abrir a mini página: ' + ((r && r.erro) || 'erro desconhecido'), true);
    return false;
  }
  mpAberta.ficha = r.ficha;
  mpAberta.onde = r.onde === 'grande' ? 'grande' : 'visor';
  if (mpAberta.onde === 'grande' && !grande && P) mpEsconderVisor(P);
  mpAgendar();
  return true;
}

async function mpIrParaGrande() {
  const a = mpAberta;
  if (!a) return false;
  if (a.onde === 'grande') { mpPedir('grande', a.paneId); return true; }
  const r = await mpPedir('grande', a.paneId);
  if (!r || !r.ok) { if (a.P && typeof avisoTemp === 'function') avisoTemp(a.P, 'Não consegui abrir a tela grande: ' + ((r && r.erro) || 'erro'), true); return false; }
  if (mpAberta !== a) return false;
  a.onde = 'grande';
  if (a.P) mpEsconderVisor(a.P);
  mpDesligar();
  return true;
}

function recarregarMini(cartao) {
  if (mpAberta && mpAberta.chave === cartao.dataset.mpId) { mpPedir('recarregar', mpAberta.paneId); return true; }
  return abrirMini(cartao);
}

async function salvarMini(cartao, botao) {
  if (!mpDisponivel() || !cartao) return null;
  const P = mpPainel(cartao) || (mpAberta && mpAberta.P) || null;
  const fonte = mpFonte(cartao);
  if (botao) botao.disabled = true;
  try {
    const r = await mpPedir('salvar', P ? P.id : (typeof ESTA_TELA === 'string' ? ESTA_TELA : '') + 'solta', { cwd: P ? P.cwd || '' : '', titulo: cartao.dataset.mpTitulo || tituloDaMini(fonte), html: fonte });
    if (r && r.ok) mpAvisarSalvo(P, r);
    else if (P && typeof avisoTemp === 'function') avisoTemp(P, 'Não consegui salvar a mini página: ' + ((r && r.erro) || 'erro desconhecido'), true);
    return r;
  } finally { if (botao) botao.disabled = false; }
}

// a linha na conversa com o caminho do arquivo (clicar abre)
function mpAvisarSalvo(P, r) {
  if (!P || !P.chat) return null;
  if (typeof clearEmpty === 'function') clearEmpty(P);
  const d = document.createElement('div');
  d.className = 'note exp-feito mp-salva';
  const ic = document.createElement('span');
  ic.className = 'exp-ic';
  ic.innerHTML = mpIco('salvar');
  const a = document.createElement('a');
  a.className = 'arquivo'; a.href = '#'; a.textContent = r.arquivo; a.title = r.arquivo;
  a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (typeof abrirArquivo === 'function') abrirArquivo(P, r.arquivo); };
  d.append(ic, document.createTextNode('Mini página salva: '), a);
  if (!r.doProjeto) d.appendChild(document.createTextNode(' (este chat não tem pasta de projeto no ' + (typeof MAQUINA === 'string' ? MAQUINA : 'Mac') + ': foi para Downloads)'));
  P.chat.appendChild(d);
  if (typeof scroll === 'function') scroll(P, true);
  return d;
}

/* ---------------- reabrir a mini página SALVA (arquivo) ---------------- */
async function abrirDeArquivo(P, caminho, opcoes = {}) {
  if (!mpDisponivel() || typeof caminho !== 'string' || !caminho) return false;
  // janela separada (27/10/2026): idem ao abrirMini — no chat solto vai para a Tela grande, com aviso
  const solta = !!(P && P.solta);
  const grande = opcoes.grande === true || !P || !mpVisor(P) || solta;
  if (solta && opcoes.grande !== true && typeof avisoNaJanelaSeparada === 'function') avisoNaJanelaSeparada(P, 'mini');
  const a0 = mpAberta;
  if (a0 && a0.arquivo && a0.arquivo.caminho === caminho) {
    if (a0.onde === 'grande') { mpPedir('grande', a0.paneId); return true; }
    if (a0.P === P && !grande) return true;   // já está neste visor
  }
  if (mpAberta) { const velha = mpAberta; mpAberta = null; if (velha.onde === 'visor' && velha.P) mpEsconderVisor(velha.P); mpMarcarCartoes(); }
  const paneId = P ? P.id : (typeof ESTA_TELA === 'string' ? ESTA_TELA : '') + 'solta';
  const nome = caminho.split('/').pop().replace(/\.html?$/i, '');
  // a chave de verdade (o host do arquivo) vem do main; até lá, uma provisória para saber se trocou no meio
  const provisoria = 'arq-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  mpAberta = { P, paneId, chave: provisoria, ficha: null, onde: grande ? 'grande' : 'visor', ultimo: '', arquivo: { caminho, html: '', titulo: nome }, verCodigo: false };
  const meu = mpAberta;
  let m = { rect: null, visivel: false };
  if (!grande) {
    mpPrepararVisor(P, nome, 'arquivo');
    mpLigar(P);
    m = mpMedir(P);
    mpAberta.ultimo = JSON.stringify(m);
  }
  const r = await mpPedir('abrirArquivo', paneId, { caminho, rect: m.rect, visivel: m.visivel, grande });
  if (mpAberta !== meu || mpAberta.chave !== provisoria) return false;   // trocou no meio
  if (!r || !r.ok) {
    const a = mpAberta; mpAberta = null;
    if (a.onde === 'visor' && a.P) mpEsconderVisor(a.P);
    if (!(r && r.cancelado) && P && typeof avisoTemp === 'function') avisoTemp(P, 'Não consegui abrir a mini página salva: ' + ((r && r.erro) || 'erro desconhecido'), true);
    return false;
  }
  const a = mpAberta;
  a.chave = r.chave; a.ficha = r.ficha;
  a.arquivo = { caminho: String(r.caminho || caminho), html: String(r.html || ''), titulo: String(r.titulo || nome) };
  a.onde = r.onde === 'grande' ? 'grande' : 'visor';
  if (a.onde === 'visor' && P) {
    const v = mpVisor(P);
    const n = v && v.querySelector('.visor-nome'); if (n) { n.textContent = a.arquivo.titulo; n.title = a.arquivo.caminho; }
  }
  if (a.onde === 'grande' && !grande && P) mpEsconderVisor(P);
  mpAgendar();
  return true;
}

// </> no visor da mini página de arquivo: o código aparece no corpo e a vista nativa sai da frente
function mpAlternarCodigoDoArquivo(b) {
  const a = mpAberta;
  if (!a || a.onde !== 'visor' || !a.P || !a.arquivo) return;
  const v = mpVisor(a.P), corpo = v && v.querySelector('.visor-corpo');
  if (!corpo) return;
  a.verCodigo = !a.verCodigo;
  v.classList.toggle('mp-vendo-codigo', a.verCodigo);
  if (a.verCodigo) {
    corpo.innerHTML = '<div class="visor-codigo"><div class="visor-num" aria-hidden="true"></div><pre></pre></div>';
    const txt = a.arquivo.html;
    corpo.querySelector('pre').textContent = txt;
    const n = txt.split('\n').length - (txt.endsWith('\n') ? 1 : 0);
    corpo.querySelector('.visor-num').textContent = Array.from({ length: Math.max(1, n) }, (_, i) => i + 1).join('\n');
  } else corpo.innerHTML = '';
  if (b) {
    b.innerHTML = mpIco(a.verCodigo ? 'desenho' : 'codigo') + '<span>' + (a.verCodigo ? 'Página' : 'Código') + '</span>';
    b.title = a.verCodigo ? 'Voltar para a página' : 'Ver o código da página';
    b.setAttribute('aria-pressed', a.verCodigo ? 'true' : 'false');
  }
  a.ultimo = '';
  mpSincronizar();
}

async function mpApagarMemoria(b) {
  const a = mpAberta;
  if (!a || !a.arquivo) return false;
  if (typeof confirm === 'function' && !confirm('Apagar a memória desta mini página?\n\nO que ela guardou (contagens, anotações, preferências) some, e ela recomeça do zero. O arquivo continua.')) return false;
  if (b) b.disabled = true;
  try {
    const r = await mpPedir('apagarMemoria', a.paneId);
    if (a.P && typeof avisoTemp === 'function') avisoTemp(a.P, r && r.ok ? 'Memória da mini página apagada: ela recomeçou do zero.' : 'Não consegui apagar a memória: ' + ((r && r.erro) || 'erro'), !(r && r.ok));
    return !!(r && r.ok);
  } finally { if (b) b.disabled = false; }
}

/* "Abrir no Mac" de uma mini página salva: abriu no navegador (lá ela não guarda nada e não tem as
   travas do Cockpit). Uma linha na conversa oferece abrir aqui. */
function oferecerAbrirAqui(P, caminho) {
  if (!P || !P.chat || !mpDisponivel()) return null;
  if (typeof clearEmpty === 'function') clearEmpty(P);
  const d = document.createElement('div');
  d.className = 'note mp-oferta';
  d.appendChild(document.createTextNode('É uma mini página salva pelo Cockpit: no navegador ela não guarda o que você fizer. '));
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'mp-oferta-bt';
  b.innerHTML = mpIco('abrir') + '<span>Abrir aqui no Cockpit</span>';
  b.title = caminho;
  b.onclick = (e) => { e.stopPropagation(); d.remove(); abrirDeArquivo(P, caminho); };
  d.appendChild(b);
  P.chat.appendChild(d);
  if (typeof scroll === 'function') scroll(P, true);
  setTimeout(() => d.remove(), 30000);
  return d;
}

/* ---------------- acompanhar o visor (a vista nativa fica por cima do HTML) ---------------- */
function mpMedir(P) {
  const m = mpMedirCorpo(P);
  // vendo o código da mini página de arquivo: a vista nativa sai da frente (o texto fica no corpo)
  return mpAberta && mpAberta.P === P && mpAberta.verCodigo ? { rect: m.rect, visivel: false } : m;
}
function mpMedirCorpo(P) {
  if (typeof medirSite === 'function') return medirSite(P);
  const v = mpVisor(P), corpo = v && v.querySelector('.visor-corpo');
  if (!corpo || v.classList.contains('hidden')) return { rect: null, visivel: false };
  const r = corpo.getBoundingClientRect();
  let visivel = r.width > 4 && r.height > 4 && (typeof corpo.checkVisibility !== 'function' || corpo.checkVisibility());
  /* sem o navegador interno (medirSite) a conta de "algo da tela por cima" mora aqui: a página nativa
     fica acima de todo HTML, então menu, sheet ou janelinha que abre sobre o visor esconde ela */
  if (visivel) visivel = !mpCoberto(corpo, r);
  return { rect: { x: r.left, y: r.top, width: Math.max(0, r.width), height: Math.max(0, r.height) }, visivel };
}
// uma grade de pontos (bordas e meio) e o elementFromPoint de cada: se algum não é o corpo, tem algo por cima
function mpCoberto(corpo, r) {
  if (typeof document.elementFromPoint !== 'function') return false;
  const xs = [0.02, 0.2, 0.4, 0.6, 0.8, 0.98], ys = [0.02, 0.25, 0.5, 0.75, 0.98];
  for (const fx of xs) for (const fy of ys) {
    const el = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
    if (!el || (el !== corpo && !corpo.contains(el))) return true;
  }
  return false;
}
let mpQuadro = 0, mpObsCamadas = null, mpObsCorpo = null;
function mpAgendar() {
  if (mpQuadro || !mpAberta || mpAberta.onde !== 'visor') return;
  mpQuadro = requestAnimationFrame(() => { mpQuadro = 0; mpSincronizar(); });
}
function mpSincronizar() {
  const a = mpAberta;
  if (!a || a.onde !== 'visor') { mpDesligar(); return; }
  const P = a.P;
  // o chat saiu por qualquer caminho: solta a página
  if (!P || !P.el || !P.el.isConnected || (typeof panes !== 'undefined' && panes.get(P.id) !== P)) {
    mpAberta = null; mpPedir('fechar', a.paneId); mpDesligar(); mpMarcarCartoes(); return;
  }
  // trocou de aba: a mini página fecha (não fica um processo rodando escondido)
  if (P.el.closest('.espaco.oculta')) { mpEsconderVisor(P); return; }
  const v = mpVisor(P), area = document.getElementById('panes');
  if (v && area && typeof posicionarVisor === 'function' && v.style.getPropertyValue('--visor-x') !== Math.round(area.getBoundingClientRect().left) + 'px') posicionarVisor(v);
  const m = mpMedir(P);
  const chave = JSON.stringify(m);
  if (chave === a.ultimo) return;
  a.ultimo = chave;
  mpPedir('posicionar', a.paneId, m);
}
function mpLigar(P) {
  if (!mpObsCamadas && typeof MutationObserver === 'function') {
    mpObsCamadas = new MutationObserver(mpAgendar);
    mpObsCamadas.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
    window.addEventListener('resize', mpAgendar);
  }
  if (typeof ResizeObserver === 'function') {
    if (!mpObsCorpo) mpObsCorpo = new ResizeObserver(mpAgendar);
    const corpo = mpVisor(P) && mpVisor(P).querySelector('.visor-corpo');
    if (corpo) mpObsCorpo.observe(corpo);
  }
}
function mpDesligar() {
  if (mpAberta && mpAberta.onde === 'visor') return;
  try { if (mpObsCamadas) mpObsCamadas.disconnect(); if (mpObsCorpo) mpObsCorpo.disconnect(); } catch {}
  mpObsCamadas = mpObsCorpo = null;
  window.removeEventListener('resize', mpAgendar);
}

/* ---------------- o que o main avisa ---------------- */
function aoEventoDaMini(ev) {
  if (!ev || typeof ev !== 'object') return;
  const a = mpAberta;
  const minha = !!a && !!a.ficha && ev.ficha === a.ficha;
  if (ev.tipo === 'miniatura') {
    const img = typeof ev.imagem === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(ev.imagem) && ev.imagem.length < 4e6 ? ev.imagem : '';
    const chave = typeof ev.chave === 'string' ? ev.chave : '';
    if (!img || !chave) return;
    mpMiniaturas.set(chave, img);
    for (const c of mpCartoes(chave)) mpPorMiniatura(c, img);
  } else if (ev.tipo === 'fechou') {
    if (!minha) return;
    mpAberta = null;
    if (a.onde === 'visor' && a.P) mpEsconderVisor(a.P);
    mpDesligar();
    mpMarcarCartoes();
  } else if (ev.tipo === 'tecla') {
    if (minha && ev.tecla === 'fechar' && a.onde === 'visor' && a.P) { if (typeof fecharVisor === 'function') fecharVisor(a.P); else mpFecharDoPainel(a.P); }
  } else if (ev.tipo === 'erro') {
    if (!minha) return;
    const msg = String(ev.erro || 'A mini página parou.');
    if (a.onde === 'visor' && a.P) {
      const corpo = mpVisor(a.P) && mpVisor(a.P).querySelector('.visor-corpo');
      if (corpo) { corpo.innerHTML = ''; const d = document.createElement('div'); d.className = 'visor-vazio'; d.textContent = '⚠︎ ' + msg; corpo.appendChild(d); }
    } else if (a.P && typeof avisoTemp === 'function') avisoTemp(a.P, msg, true);
  }
}
if (mpDisponivel() && typeof window.api.onMini === 'function') window.api.onMini(aoEventoDaMini);

/* liga no visual-blocos.js: ```artefato entra pelo mesmo caminho do gráfico */
if (window.VisualBlocos && typeof window.VisualBlocos.registrarTipo === 'function') {
  window.VisualBlocos.registrarTipo('artefato', { linguas: MP_LINGUAS, html: htmlCartaoMini, montar: montarCartaoMini, texto: textoFormatoArtefato });
}

// o painel com a mini página na frente (visor aberto, aba da frente): o ⌘W do menu fecha ela
function mpPaneNaFrente() {
  const a = mpAberta;
  if (!a || a.onde !== 'visor' || !a.P || !a.P.el) return null;
  const v = mpVisor(a.P);
  return v && !v.classList.contains('hidden') && v.closest('.espaco:not(.oculta), #estudoPop:not(.hidden)') ? a.P : null;   // leva 14 auditoria (15): o visor do estudo mora no pop-up, fora do .espaco
}

/* auditoria rodada 2 (20/10): um chat da aba à vista pediu resposta (aprovação, pergunta, plano).
   O visor cobre todos os chats da aba e a vista nativa fica por cima até do HTML do Cockpit: o
   cartão nasceria escondido atrás da mini página. Ela dá passagem — fecha (o ▶ Abrir do cartão
   traz de volta) e um aviso diz por quê. Aba no fundo: nada (trocar de aba já fecha a mini). */
function mpDarPassagem(Q) {
  const a = mpAberta;
  if (!a || a.onde !== 'visor' || !a.P || !a.P.el || !Q || !Q.el) return false;
  const espaco = a.P.el.closest('.espaco');
  if (!espaco || espaco.classList.contains('oculta') || !espaco.contains(Q.el)) return false;
  const P = a.P;
  if (typeof fecharVisor === 'function') fecharVisor(P); else mpFecharDoPainel(P);
  if (typeof avisoTemp === 'function') avisoTemp(Q, 'A mini página fechou para você responder o pedido do chat. O ▶ Abrir no cartão traz ela de volta.');
  return true;
}

window.MiniPagina = {
  paneNaFrente: mpPaneNaFrente, darPassagem: mpDarPassagem,
  textoFormatoArtefato, tituloDaMini, conferirMini, htmlCartaoMini, montarCartaoMini,
  abrirMini, salvarMini, recarregarMini, abrirDeArquivo, oferecerAbrirAqui, disponivel: mpDisponivel,
  aberta: () => (mpAberta ? { chave: mpAberta.chave, onde: mpAberta.onde, ficha: mpAberta.ficha, deArquivo: !!mpAberta.arquivo, caminho: mpAberta.arquivo ? mpAberta.arquivo.caminho : '' } : null),
  TETO: MP_TETO, LINGUAS: MP_LINGUAS,
};


/* ---------------- Cockpit da Equipe (ordem 09): mini página no navegador ----------------
   O quadro aponta para /mini-casca (o servidor manda com CSP: sandbox allow-scripts, sem rede, sem
   formulário, sem quadro dentro). O iframe também é sandbox SEM allow-same-origin: origem opaca,
   sem cookie, sem localStorage do site, sem tocar na tela do Cockpit. O HTML vai por postMessage. */
function mpWebAbrir(cartao, grande, recarregar) {
  if (!cartao) return;
  const fonte = mpFonte(cartao);
  const v = conferirMini(fonte);
  if (!v.ok) return;
  let caixa = cartao.querySelector('.mp-web');
  if (caixa && !recarregar && grande == null) { caixa.remove(); cartao.classList.remove('mp-aberta'); mpWebBotoes(cartao, false); return; }
  if (caixa && grande != null && !recarregar) { mpWebGrande(caixa, true); return; }
  if (caixa) caixa.remove();
  caixa = document.createElement('div');
  caixa.className = 'mp-web';
  const barra = document.createElement('div'); barra.className = 'mp-web-barra';
  const t = document.createElement('span'); t.className = 'mp-web-tit'; t.textContent = v.titulo + ' · sem internet';
  const bg = document.createElement('button'); bg.type = 'button'; bg.className = 'mp-web-bt'; bg.innerHTML = mpIco('grande'); bg.title = 'Tela grande';
  bg.onclick = (e) => { e.stopPropagation(); mpWebGrande(caixa, !caixa.classList.contains('mp-web-grande')); };
  const bx = document.createElement('button'); bx.type = 'button'; bx.className = 'mp-web-bt'; bx.innerHTML = mpIco('fechar'); bx.title = 'Fechar a mini página';
  bx.onclick = (e) => { e.stopPropagation(); caixa.remove(); cartao.classList.remove('mp-aberta'); mpWebBotoes(cartao, false); };
  barra.append(t, bg, bx);
  const f = document.createElement('iframe');
  f.className = 'mp-web-quadro';
  f.setAttribute('sandbox', 'allow-scripts');
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.setAttribute('allow', '');
  f.title = v.titulo;
  f.src = '/mini-casca?v=1';
  f.addEventListener('load', () => { try { f.contentWindow.postMessage({ miniPagina: fonte }, '*'); } catch (_) {} }, { once: true });
  caixa.append(barra, f);
  const previa = cartao.querySelector('.mp-previa');
  (previa || cartao).after(caixa);
  cartao.classList.add('mp-aberta');
  mpWebBotoes(cartao, true);
  if (grande) mpWebGrande(caixa, true);
}
function mpWebBotoes(cartao, aberta) {
  for (const b of cartao.querySelectorAll('.mp-bt-abrir, .mp-principal')) {
    b.setAttribute('aria-pressed', aberta ? 'true' : 'false');
    const s = b.querySelector('span'); if (s) s.textContent = aberta ? 'Fechar' : 'Abrir';
  }
}
/* Tela grande: a caixa sobe para a camada de cima do navegador (popover) sem sair do lugar dela na conversa.
   Tirar do lugar recarregaria a página e perderia o que a pessoa digitou; só com z-index o X ficava atrás do topo do celular. */
function mpWebGrande(caixa, sim) {
  if (!!sim === caixa.classList.contains('mp-web-grande')) return;
  caixa.classList.toggle('mp-web-grande', !!sim);
  if (typeof caixa.showPopover === 'function') {
    if (sim) { caixa.setAttribute('popover', 'manual'); try { caixa.showPopover(); } catch { caixa.removeAttribute('popover'); } }
    else if (caixa.hasAttribute('popover')) { try { caixa.hidePopover(); } catch {} caixa.removeAttribute('popover'); }
  }
  if (sim) {
    const esc = (e) => { if (e.key !== 'Escape') return; document.removeEventListener('keydown', esc, true); if (!caixa.isConnected || !caixa.classList.contains('mp-web-grande')) return; e.preventDefault(); e.stopPropagation(); mpWebGrande(caixa, false); };
    document.addEventListener('keydown', esc, true);
  }
}
