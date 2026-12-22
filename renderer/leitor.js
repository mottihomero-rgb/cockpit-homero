/* Fatia do app.js — leva 17 (29/10/2026): o LEITOR EM TELA CHEIA.

   "Esse tipo de arquivo que ocupa a tela inteira, como foi feito com o navegador interno, e lá dentro também ter as
   funções de estudar, porque daí eu consigo produzir um texto longo de pesquisa e ler lá dentro."

   - Nada abre sozinho. A resposta longa ganha, no fim do turno, um cartão "Documento · N min de leitura · Ler em tela
     cheia" (leitorAoFimDoTurno); toda resposta ganha a ação na barrinha dela (botaoLeitor); arquivo .md ganha o botão no
     visor (leitorBotaoNoVisor) e um botãozinho depois do link na conversa (leitorLinksMd).
   - O Leitor é HTML desta tela (não página nativa): um .p-leitor DENTRO do .pane dono (como o visor), solto por cima da
     área dos chats com position:fixed no retângulo do #panes. z-index 370: abaixo do visor (380), do pop-up do estudo
     (450), da faixa de avisos (que fica fora do #panes) e de tudo que é global. Assim a seleção, a barrinha, o Estudar e
     as marcas funcionam como no resto (ORIGENS_DA_SELECAO tem a origem 'leitor'; selecaoDoLeitor monta o pedido).
   - Resposta: o estudo feito no Leitor é o MESMO da resposta (a mesma fala, fonte, fonteId e pedido; só a âncora sai do
     texto do Leitor). As marcas das duas superfícies são achadas separadamente (estudar-marcas.js, grupos).
   - Arquivo: origem 'arquivo' com o caminho; fonte = o texto do arquivo.
   - O markdown passa pelo marked GLOBAL, com o markdownSeguro do app.js (HTML cru some, link só http(s) ou arquivo).
     ```grafico e ```mermaid desenham como na conversa; ```artefato (mini página, página nativa que subiria por cima do
     Leitor) fica como código.
   - Extras: índice flutuante (≥ 3 títulos), A−/A+ (localStorage, como a posição do pop-up do estudo), barra fina de
     progresso (sem animação), copiar tudo, exportar PDF (só no Mac, pelo exportar-resposta.js).

   REGRA CENTRAL (auditoria R2, 30/10/2026): ENQUANTO O LEITOR ESTÁ ABERTO, ELE É O DONO DO TECLADO E NADA AGE NO QUE ELE
   COBRE. O Leitor tapa a área dos chats inteira, então é uma camada como o quadro, o Ampliar e o Revisar. Na prática:
   - ir a um chat coberto tira o Leitor da frente: o setFocus de qualquer outro chat fecha o Leitor (leitorAoFocar), e
     vale para todo caminho de hoje e de amanhã (aviso da faixa, ⌘N, ⌘⌥n, lista de conversas, Torre). Ir ao PRÓPRIO dono
     é pedido explícito (leitorSairSeCobre, no irAoChat e irmãos). Campo coberto que ganha o foco SEM esse pedido (o foco
     devolvido ao voltar à janela, um timer de chat que acabou de nascer) não fecha nada: o foco volta ao texto
     (leitorFocoEntrou), e a caixa não vira chat em foco (o ouvinte de foco dela pergunta ao leitorCobre);
   - ação de menu que agiria no chat coberto passa pelo porteiro (leitorNoMenu, no acaoDeMenu): ⌘W fecha só o Leitor (como
     a página do navegador interno), ⌘K e os outros não fazem nada; ⌘F vira a busca no documento (abrirBuscaConversa);
   - Tab fica preso no Leitor; tecla com o foco num elemento coberto é engolida; pedido coberto não aprova pelo teclado
     (leitorCobre no teclaDoPedido); menu aberto num chat coberto fecha o Leitor (novoMenu);
   - pedido que nasce num chat coberto NÃO fecha o Leitor (ninguém perde a leitura por um evento de fundo): ele vira aviso
     na faixa, que fica à vista, e o clique nele cai na primeira regra. É a diferença para a mini página, que dá passagem:
     a página nativa tapa a própria faixa; o Leitor não.
   - o pop-up do estudo e o visor ficam POR CIMA: o Esc e o ⌘W fecham primeiro o que está em cima. Devolver o foco depois de
     fechar ou minimizar um estudo NÃO é ir a um chat: com o Leitor aberto ele volta ao Leitor (leitorReceberFoco);
   - nada entra num chat coberto: abrir o Leitor solta o ditado, o comando de voz não envia, colar e soltar não anexam, e o
     clique na árvore de arquivos (que escreve o caminho na caixa) é ida ao chat: tira o Leitor antes.

   Carrega antes do app.js e só define funções e constantes: quem chama é o app.js (com typeof). Usa do app.js na hora:
   $, ico, panes, focusPane, setFocus, textoDaResposta, temRotuloAcima, barraDeAcoes, copiarTexto, botaoCopiar,
   linguagemProvavel, linkarArquivos, marcarLinksWeb, lerParaVisor, caminhoDoPainel, fecharVisor, shortPath, SEP_LOCAL,
   avisoTemp. Do estudar*.js: fonteDaFala, perguntaDaFonte, indiceDaFalaNoHist, registrosDoPane, reabrirEstudo,
   marcasAgendar, marcasPorPane, nomeDoEstudoNoMenu, quandoDoEstudo, estudoVisivel. Decisões: .superpowers/leva17/PLANO.md. */

const LEITOR_LONGO = 5000;            // letras do markdown da resposta inteira
const LEITOR_TITULOS = 3;             // ... ou tantos títulos
const LEITOR_TITULOS_MIN = 1500;      // ... num texto de pelo menos isto (3 títulos em 600 letras é lista, não documento)
const LEITOR_PPM = 200;               // palavras por minuto (leitura atenta, português)
const LEITOR_LETRA_CHAVE = 'cockpit.leitor.letra';
const LEITOR_LETRA = { padrao: 17, min: 14, max: 24 };
const LEITOR_EXT_MD = /\.(md|markdown)$/i;
const LEITOR_EXT_TXT = /\.txt$/i;

// um pedaço opcional do desenho (gráfico, tabela, link) não derruba o Leitor, mas a falha aparece no console
function leitorTenta(nome, fazer) {
  try { return fazer(); } catch (e) { console.error('[Leitor] ' + nome + ':', e); return undefined; }
}

/* ---------------- o que é "longo" ---------------- */
/* Tira os blocos de código, linha a linha, como o markdown: a cerca que abre (3+ crases ou til) só fecha com a mesma letra,
   no mínimo do mesmo tamanho e sem texto depois. Cerca sem fim vai até o fim do texto. */
function leitorSemCodigo(md) {
  const fora = [];
  let cerca = '';
  for (const linha of String(md || '').split(/\r?\n/)) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(linha);
    if (cerca) {
      if (m && m[1][0] === cerca[0] && m[1].length >= cerca.length && !m[2].trim()) cerca = '';
      continue;
    }
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) { cerca = m[1]; continue; }
    fora.push(linha);
  }
  return fora.join('\n');
}
function leitorContarTitulos(md) { return (leitorSemCodigo(md).match(/^ {0,3}#{1,6}[ \t]+\S/gm) || []).length; }
function leitorEhLongo(md) {
  const t = String(md || '');
  return t.length >= LEITOR_LONGO || (t.length >= LEITOR_TITULOS_MIN && leitorContarTitulos(t) >= LEITOR_TITULOS);
}
function leitorMinutos(md) {
  const palavras = String(md || '').replace(/[#>*_`|[\]()-]+/g, ' ').split(/\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p)).length;
  return Math.max(1, Math.ceil(palavras / LEITOR_PPM));
}
const leitorTempoTxt = (min) => min + ' min de leitura';

/* ---------------- quem pode ter Leitor ---------------- */
function leitorPaneDe(el) {
  const pe = el && el.closest ? el.closest('.pane') : null;
  return pe && typeof panes !== 'undefined' ? panes.get(pe.dataset.id) || null : null;
}
/* A ação e o cartão nascem em toda resposta de chat da faixa, mesmo com o chat solto: a resposta dada na janela separada
   volta para a principal com eles (na filha o CSS os esconde). Abrir é que não vale na filha: lá não há Estudar. O estudo
   mora no pop-up (outra camada): sem Leitor. */
function leitorPodeOferecer(P) { return !!P && !!P.el && !P.estudo && typeof marked !== 'undefined'; }
function leitorDisponivel(P) { return leitorPodeOferecer(P) && !P.solta; }
function leitorAberto(P) { const L = P && P._leitor; return !!(L && L.el && L.el.isConnected && !L.el.classList.contains('hidden')); }

/* ---------------- a regra central: o Leitor é o dono do teclado ---------------- */
// o chat dono do Leitor à vista agora (na aba da frente, nesta janela) ou null
function leitorDono() {
  if (typeof panes === 'undefined') return null;
  for (const P of panes.values()) {
    if (leitorAberto(P) && P.el.ownerDocument === document && !P.el.closest('.espaco.oculta')) return P;
  }
  return null;
}
// o Leitor está na frente? Não quando o pop-up do estudo, que fica por cima dele, tem o foco
function leitorNaFrente() {
  const D = leitorDono();
  if (!D) return null;
  return focusPane && focusPane.estudo && typeof estudoVisivel === 'function' && estudoVisivel(focusPane) ? null : D;
}
// o chat está tapado pelo Leitor? (todos os da aba da frente; o estudo mora em cima e o chat solto, em outra janela)
function leitorCobre(P) {
  const D = leitorDono();
  return !!D && !!P && !P.estudo && !P.solta && abaDe(P) === abaDe(D);
}
// o elemento está embaixo do Leitor? Dentro de um chat, fora do que fica por cima dele
function leitorElCoberto(el) {
  if (!el || !el.closest || !el.closest('.pane')) return false;
  return !el.closest('.p-leitor, .p-visor, .p-modal:not(.como-menu), #estudoPop');
}
// setFocus: foi para OUTRO chat da faixa, a pessoa foi para lá. O próprio dono não fecha: ele volta a ter o foco quando o
// estudo minimiza, com o Leitor aberto
function leitorAoFocar(Q) {
  const D = leitorDaAba(Q);
  if (D && Q !== D && !Q.estudo && !Q.solta) fecharLeitor(D);
}
// "leva até este chat", de propósito (aviso da faixa, recado do sistema, Torre, ⌘⌥n, lista de conversas): vale também para o dono
function leitorSairSeCobre(P) {
  const D = leitorDaAba(P);
  if (D && !P.estudo && !P.solta) fecharLeitor(D);
}
// o chat dono do Leitor aberto na aba de Q, MESMO com a aba em segundo plano: quem vem de outra aba e vai a um chat dela
// chegaria com o Leitor por cima
function leitorDaAba(Q) {
  if (!Q || !Q.el || typeof panes === 'undefined') return null;
  const A = abaDe(Q);
  if (!A) return null;
  for (const P of panes.values()) if (leitorAberto(P) && P.el.ownerDocument === document && abaDe(P) === A) return P;
  return null;
}
// o foco que sobra de um estudo que fechou ou minimizou: com o Leitor à vista, ele é quem recebe. Devolve true se recebeu.
function leitorReceberFoco() {
  const D = leitorDono();
  if (!D) return false;
  setFocus(D);
  D._leitor.rolo.focus({ preventScroll: true });
  return true;
}
// abrir o Leitor cobre o chat que está sendo ditado: o microfone solta (o que já foi falado fica escrito), como na troca de aba
function leitorSoltarDitado() {
  if (typeof VIVO === 'undefined' || typeof DITADO === 'undefined' || typeof vozSoltar !== 'function') return;
  for (const Q of [VIVO.P, DITADO.P]) if (Q && leitorCobre(Q)) vozSoltar(Q, { guardarTexto: true });
  if (window.AudioZap) for (const Q of panes.values()) if (leitorCobre(Q)) window.AudioZap.soltar(Q, { guardarAudio: true });
}
// recado curto no cabeçalho do Leitor (o que iria para o chat coberto não seria visto)
function leitorAvisar(D, texto) { $('.lt-aviso', D._leitor.el).textContent = texto; }
// O foco entrou em algo coberto sem o setFocus: um timer, o foco que volta com a janela, o Tab vindo da lateral. Ninguém
// pediu para ir lá (quem pede passa pelo setFocus antes): o foco volta ao texto.
function leitorFocoEntrou(e) {
  const D = leitorDono();
  if (D && leitorElCoberto(e.target)) D._leitor.rolo.focus({ preventScroll: true });
}
function leitorFocaveis(L) {
  return [...L.el.querySelectorAll('button, a[href], input, .lt-rolo')].filter((x) => !x.disabled && !x.hidden && x.getClientRects().length);
}
function leitorTeclaGuarda(e) {
  const D = leitorDono();
  if (!D || e.defaultPrevented) return;
  const L = D._leitor, at = document.activeElement;
  if (e.key === 'Tab') {
    if (at && at.closest && at.closest('#estudoPop, #maisDetalhes, .p-visor, .p-modal:not(.como-menu)')) return;   // o que está por cima tem o Tab dele
    if (at && at !== document.body && !L.el.contains(at) && !leitorElCoberto(at)) return;   // a lateral: se o Tab cair num chat, o focusin devolve
    e.preventDefault();
    const lista = leitorFocaveis(L);
    if (!lista.length) return;
    const i = lista.indexOf(at);
    const prox = i < 0 ? (e.shiftKey ? lista.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + lista.length) % lista.length;
    lista[prox].focus({ preventScroll: lista[prox] === L.rolo });
    return;
  }
  /* janela sem foco não dispara focusin: um foco posto num chat coberto só aparece aqui. A tecla morre e o foco volta ao
     Leitor: nada digitado às cegas chega ao chat de baixo. */
  const escreve = e.key === 'Enter' || (e.key.length === 1 && !e.metaKey && !e.ctrlKey);   // ⌘↩ envia; ⌘C não mexe em nada
  if (leitorElCoberto(at) && escreve) {
    e.preventDefault(); e.stopPropagation();
    L.rolo.focus({ preventScroll: true });
  }
}
let leitorGuardasLigadas = false;
function leitorLigarGuardas() {
  if (leitorGuardasLigadas) return;
  leitorGuardasLigadas = true;
  document.addEventListener('focusin', leitorFocoEntrou, true);
  document.addEventListener('keydown', leitorTeclaGuarda, true);
}
/* O porteiro do acaoDeMenu. Devolve true quando a ação acabou aqui. O que tem janelinha aberta por cima (terminal, conta)
   segue o caminho de sempre. Ficam de fora, de propósito: ⌘N, ⌘T, reabrir e a busca de conversas (chegam ao setFocus ou
   abrem por cima) e o que não mexe no chat (lateral, modo foco). */
const LEITOR_ACOES_BARRADAS = ['clearPane', 'perguntarAosDois', 'ditar', 'salvarVault', 'recorte', 'pickFolder'];
function leitorNoMenu(a, D) {
  if (!D) return false;
  const m = $('.p-modal', D.el);
  if (m && !m.classList.contains('hidden') && !m.classList.contains('como-menu')) return false;
  if (a === 'ditar' && (VIVO.P || DITADO.P)) { vozSoltar(VIVO.P || DITADO.P, { guardarTexto: true }); return true; }   // ditado ligado sempre desliga
  if (a === 'closePane') {
    const v = $('.p-visor', D.el);
    if (v && !v.classList.contains('hidden')) { fecharVisor(D); return true; }
    if (typeof estudoVisivelAgora === 'function' && estudoVisivelAgora()) { minimizarEstudo(estudoAberto); return true; }
    fecharLeitor(D);
    return true;
  }
  return LEITOR_ACOES_BARRADAS.includes(a);
}
// ⌘F com o Leitor cobrindo o chat: a busca do documento, salvo se algo está por cima do próprio Leitor (ela nasceria coberta)
function leitorBuscaDoMenu() {
  const D = leitorDono();
  if (!D) return;
  const coberto = (sel) => { const el = $(sel, D.el); return !!el && !el.classList.contains('hidden'); };
  if (coberto('.p-visor') || coberto('.p-modal:not(.como-menu)')) return;
  leitorAbrirBusca(D._leitor);
}
// a fala da IA que começa a resposta (a do rótulo): as sem rótulo depois dela são a mesma resposta
function leitorComecoDaResposta(msg) { return !!msg && msg.classList.contains('bot') && !(msg.classList.contains('emenda') && typeof temRotuloAcima === 'function' && temRotuloAcima(msg)); }
function leitorFalas(msg) {
  const falas = [msg];
  for (let e = msg.nextElementSibling; e; e = e.nextElementSibling) {
    if (!e.classList || !e.classList.contains('msg')) continue;
    if (!e.classList.contains('emenda') || !e.classList.contains('bot')) break;
    falas.push(e);
  }
  return falas;
}
function leitorTituloDaResposta(msg) {
  if (window.ExportarResposta && typeof window.ExportarResposta.tituloDaResposta === 'function') {
    return leitorTenta('título', () => window.ExportarResposta.tituloDaResposta(leitorFalas(msg))) || 'Resposta';
  }
  return 'Resposta';
}

/* o celular espelho abre o Leitor nele mesmo, mas so tem o desenho: o texto original vai daqui */
function leitorParaCelular(msg) { return { md: textoDaResposta(msg), titulo: leitorTituloDaResposta(msg) }; }

/* ---------------- as portas ---------------- */
// na barrinha da resposta (botoesDeCopia, só a primeira fala dela)
function botaoLeitor(msg) {
  if (!msg || !msg.classList || $('.bt-leitor', msg)) return null;
  const P = leitorPaneDe(msg);
  if (!leitorPodeOferecer(P)) return null;
  const bt = document.createElement('button');
  bt.type = 'button'; bt.className = 'bt-leitor';
  bt.innerHTML = ico('fit');
  bt.title = 'Ler em tela cheia';
  bt.setAttribute('aria-label', 'Ler em tela cheia');
  bt.addEventListener('click', (e) => { e.stopPropagation(); abrirLeitorDaResposta(msg); });
  bt.paraCelular = () => leitorParaCelular(msg);
  barraDeAcoes(msg).appendChild(bt);
  return bt;
}
/* Fim do turno (turn-end e turno que segue, app.js): as respostas do turno que acabou, ou seja, as que vêm depois da fala
   "Você" que antecede a ÚLTIMA fala da IA. Mensagem na fila (.esperando, ou a que o CLI já engoliu) fica depois da
   resposta e não pode tirá-la da conta. A resposta longa ganha o cartão logo depois da ÚLTIMA fala dela; um turno novo
   sem fala minha que continua a mesma resposta leva o cartão para o fim e refaz o tempo de leitura. Irmão das falas,
   nunca .msg: quem anda pelas falas pula ele. */
function leitorRespostasDoTurno(P) {
  const filhos = [...P.chat.children];
  const ehMsg = (el, tipo) => el.classList.contains('msg') && el.classList.contains(tipo);
  let fim = filhos.length - 1;
  while (fim >= 0 && !ehMsg(filhos[fim], 'bot')) fim--;
  if (fim < 0) return [];
  let ini = fim;
  while (ini > 0 && !ehMsg(filhos[ini - 1], 'user')) ini--;
  return filhos.slice(ini, fim + 1).filter((el) => ehMsg(el, 'bot') && leitorComecoDaResposta(el));
}
function leitorAoFimDoTurno(P) {
  if (!leitorPodeOferecer(P) || !P.chat) return [];
  const feitos = [];
  for (const el of leitorRespostasDoTurno(P)) {
    const md = textoDaResposta(el);
    if (!leitorEhLongo(md)) continue;
    const falas = leitorFalas(el);
    if (falas.some((f) => f.querySelector('.vb-lousa'))) continue;   // o texto grande já está na lousa
    let c = el._ltCartao && el._ltCartao.isConnected ? el._ltCartao : null;
    if (!c) {
      c = document.createElement('div');
      c.className = 'lt-cartao';
      c.innerHTML = '<span class="ltc-ic" aria-hidden="true">' + ico('doc-text') + '</span><span class="ltc-txt"><span class="ltc-nome">Documento</span>'
        + '<span class="ltc-meta"></span></span><button type="button" class="ltc-ler">' + ico('fit') + '<span>Ler em tela cheia</span></button>';
      $('.ltc-ler', c).addEventListener('click', (e) => { e.stopPropagation(); abrirLeitorDaResposta(el); });
      $('.ltc-ler', c).paraCelular = () => leitorParaCelular(el);
      el._ltCartao = c;
    }
    $('.ltc-meta', c).textContent = ' · ' + leitorTempoTxt(leitorMinutos(md));
    c.title = leitorTituloDaResposta(el);
    const ultima = falas[falas.length - 1];
    if (ultima.nextElementSibling !== c) ultima.after(c);
    feitos.push(c);
  }
  // quem estava lendo o fim da conversa continua vendo o fim (com o cartão)
  if (feitos.length) scroll(P);
  return feitos;
}
// arquivo no visor: .md/.markdown sempre; .txt só longo. Sem `a` (antes de ler), só tira o botão de antes.
function leitorBotaoNoVisor(P, v, caminho, a) {
  if (!v) return null;
  const velho = $('.visor-leitor', v); if (velho) velho.remove();
  if (!a || a.tipo !== 'texto' || !leitorDisponivel(P)) return null;
  const nome = String(caminho || '');
  if (!LEITOR_EXT_MD.test(nome) && !(LEITOR_EXT_TXT.test(nome) && String(a.dados || '').length >= LEITOR_LONGO)) return null;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'visor-leitor';
  b.title = 'Ler em tela cheia, com o Estudar';
  b.innerHTML = ico('fit') + '<span>Ler em tela cheia</span>';
  b.onclick = (e) => { e.stopPropagation(); abrirLeitorDeArquivo(P, caminho, a); };
  const abrir = $('.visor-abrir', v);
  if (abrir && abrir.parentNode) abrir.parentNode.insertBefore(b, abrir);
  return b;
}
/* link de .md na conversa: o clique no link continua abrindo no app do Mac (regra da casa); o botãozinho do lado é a
   oferta de ler aqui. Só ícone (sem letra): o texto da fala (innerText, âncoras das marcas) não muda. */
function leitorLinksMd(P, el) {
  if (!el || !el.querySelectorAll || !leitorPodeOferecer(P)) return 0;
  let n = 0;
  for (const a of el.querySelectorAll('a.arquivo')) {
    const bruto = a.dataset.caminho || a.title || a.textContent || '';
    if (!LEITOR_EXT_MD.test(bruto)) continue;
    if (a.nextElementSibling && a.nextElementSibling.classList.contains('lt-ler-md')) continue;
    const caminho = typeof caminhoDoPainel === 'function' ? caminhoDoPainel(P, bruto) : bruto;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'lt-ler-md';
    b.dataset.ler = caminho;
    b.title = 'Ler em tela cheia'; b.setAttribute('aria-label', 'Ler ' + bruto.split(typeof SEP_LOCAL !== 'undefined' ? SEP_LOCAL : '/').pop() + ' em tela cheia');
    b.innerHTML = ico('fit');
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); abrirLeitorDeArquivo(P, caminho); });
    a.after(b);
    n++;
  }
  return n;
}

/* ---------------- abrir ---------------- */
function abrirLeitorDaResposta(msg) {
  const P = leitorPaneDe(msg);
  if (!leitorDisponivel(P) || !msg.isConnected) return null;
  const md = typeof textoDaResposta === 'function' ? textoDaResposta(msg) : (msg.innerText || '');
  return montarLeitor(P, { tipo: 'resposta', md, msgEl: msg, titulo: leitorTituloDaResposta(msg) });
}
// o main só devolve texto até o teto do visor (main.js, arquivo:ver); acima disso vem tipo 'outro', que não quer dizer "não é texto"
const LEITOR_TETO_ARQUIVO = 600 * 1024;
function leitorPorQueNaoAbriu(caminho, a) {
  if (a && a.erro) return 'Não consegui abrir no Leitor: ' + a.erro;
  const texto = LEITOR_EXT_MD.test(String(caminho)) || LEITOR_EXT_TXT.test(String(caminho));
  if (texto && a && a.bytes > LEITOR_TETO_ARQUIVO) {
    return 'Este arquivo tem ' + (a.bytes / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' MB. O Leitor abre até 600 KB: use o link para abrir no ' + (typeof MAQUINA === 'string' ? MAQUINA : 'Mac') + '.';
  }
  return 'Não consegui abrir no Leitor: este tipo de arquivo não é de texto.';
}
async function abrirLeitorDeArquivo(P, caminho, lido) {
  if (!leitorDisponivel(P) || !caminho) return null;
  let a = lido && lido.tipo === 'texto' ? lido : null;
  if (!a) {
    try { a = await lerParaVisor(caminho); } catch (e) { a = { erro: (e && e.message) || String(e) }; }
    if (!a || a.erro || a.tipo !== 'texto') {
      avisoTemp(P, leitorPorQueNaoAbriu(caminho, a), true);
      return null;
    }
    if (panes.get(P.id) !== P) return null;
  }
  const nome = a.nome || String(caminho).split(typeof SEP_LOCAL !== 'undefined' ? SEP_LOCAL : '/').pop();
  const ehMd = LEITOR_EXT_MD.test(String(caminho));
  return montarLeitor(P, { tipo: 'arquivo', md: String(a.dados || ''), caminho, titulo: nome, textoPuro: !ehMd });
}

// o Leitor do pane, criado uma vez e reaproveitado
function leitorElemento(P) {
  if (P._leitor && P._leitor.el && P.el.contains(P._leitor.el)) return P._leitor;
  const el = document.createElement('div');
  el.className = 'p-leitor hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Leitor');
  el.innerHTML = '<div class="lt-progresso" aria-hidden="true"><span class="lt-progresso-barra"></span></div>'
    + '<header class="lt-cab"><span class="lt-ic" aria-hidden="true">' + ico('doc-text') + '</span>'
    + '<div class="lt-tit-cx"><span class="lt-tit"></span><span class="lt-meta"></span></div>'
    + '<span class="lt-aviso" aria-live="polite"></span>'
    + '<div class="lt-busca" role="search" hidden><input type="text" class="lt-bu-in" placeholder="Buscar no texto" aria-label="Buscar no texto" spellcheck="false">'
    + '<span class="lt-bu-n" aria-live="polite"></span>'
    + '<button type="button" class="lt-bt lt-bu-ant" title="Anterior (⇧↩)" aria-label="Achado anterior">' + ico('chevron-up') + '</button>'
    + '<button type="button" class="lt-bt lt-bu-prox" title="Próximo (↩)" aria-label="Próximo achado">' + ico('chevron-down') + '</button>'
    + '<button type="button" class="lt-bt lt-bu-x" title="Fechar a busca (Esc)" aria-label="Fechar a busca">' + ico('x') + '</button></div>'
    + '<div class="lt-acoes">'
    + '<button type="button" class="lt-bt lt-bt-busca" title="Buscar no texto (⌘F)" aria-label="Buscar no texto">' + ico('search') + '</button>'
    + '<button type="button" class="lt-bt lt-bt-indice" title="Sumário" aria-label="Mostrar ou esconder o sumário" hidden>' + ico('text') + '<span>Sumário</span></button>'
    + '<button type="button" class="lt-bt lt-bt-estudos" title="Estudos deste texto" hidden>' + ico('book') + '<span class="lt-est-n"></span></button>'
    + '<span class="lt-letra" role="group" aria-label="Tamanho da letra">'
    + '<button type="button" class="lt-bt lt-menos" title="Letra menor" aria-label="Letra menor">A−</button>'
    + '<button type="button" class="lt-bt lt-mais" title="Letra maior" aria-label="Letra maior">A+</button></span>'
    + '<button type="button" class="lt-bt lt-copiar" title="Copiar o texto todo" aria-label="Copiar o texto todo">' + ico('copy') + '</button>'
    + '<button type="button" class="lt-bt lt-pdf" title="Exportar em PDF" aria-label="Exportar em PDF" hidden>' + ico('download') + '<span>PDF</span></button>'
    + '<button type="button" class="lt-bt lt-fechar" title="Fechar o Leitor (Esc)" aria-label="Fechar o Leitor">' + ico('x') + '</button>'
    + '</div></header>'
    + '<div class="lt-rolo" tabindex="-1"><article class="msg-body lt-texto"></article></div>'
    + '<nav class="lt-indice" aria-label="Sumário" hidden><button type="button" class="lt-ind-cab" aria-expanded="true">'
    + '<span>Sumário</span>' + ico('chevron-down') + '</button><ol class="lt-ind-lista"></ol></nav>'
    + '<div class="lt-menu" role="menu" hidden></div>';
  P.el.appendChild(el);
  const L = { el, P, texto: $('.lt-texto', el), rolo: $('.lt-rolo', el), tipo: '', md: '', msgEl: null, caminho: '', titulo: '' };
  P._leitor = L;
  P.fecharLeitor = () => fecharLeitor(P);
  $('.lt-fechar', el).onclick = () => fecharLeitor(P);
  $('.lt-menos', el).onclick = () => leitorMudarLetra(L, -1);
  $('.lt-mais', el).onclick = () => leitorMudarLetra(L, +1);
  $('.lt-copiar', el).onclick = (e) => { if (typeof copiarTexto === 'function') copiarTexto(L.md, e.currentTarget); };
  $('.lt-pdf', el).onclick = (e) => leitorExportarPdf(L, e.currentTarget);
  $('.lt-bt-indice', el).onclick = () => leitorAlternarIndice(L);
  $('.lt-ind-cab', el).onclick = () => leitorAlternarIndice(L);
  $('.lt-bt-estudos', el).onclick = (e) => { e.stopPropagation(); leitorMenuDeEstudos(L, e.currentTarget); };
  $('.lt-bt-busca', el).onclick = () => leitorAbrirBusca(L);
  $('.lt-bu-x', el).onclick = () => leitorFecharBusca(L, true);
  $('.lt-bu-ant', el).onclick = () => leitorIrAoAchado(L, -1);
  $('.lt-bu-prox', el).onclick = () => leitorIrAoAchado(L, +1);
  const campoBusca = $('.lt-bu-in', el);
  campoBusca.addEventListener('input', () => leitorBuscar(L));
  campoBusca.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); leitorIrAoAchado(L, e.shiftKey ? -1 : +1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); leitorFecharBusca(L, true); }
  });
  // o clique fora do menu fecha o menu (dentro do Leitor; o resto da tela está por baixo dele)
  el.addEventListener('mousedown', (e) => { const m = $('.lt-menu', el); if (!m.hidden && !m.contains(e.target) && !e.target.closest('.lt-bt-estudos')) m.hidden = true; });
  // progresso e título atual do índice: uma conta por quadro, nada animado
  let quadro = 0;
  L.rolo.addEventListener('scroll', () => { if (!quadro) quadro = requestAnimationFrame(() => { quadro = 0; leitorProgresso(L); }); }, { passive: true });
  return L;
}

function montarLeitor(P, d) {
  if ($('.p-visor', P.el) && !$('.p-visor', P.el).classList.contains('hidden')) fecharVisor(P);
  const L = leitorElemento(P);
  const { el, texto } = L;
  leitorLigarGuardas();
  leitorFecharBusca(L, false);
  leitorTenta('limpar os visuais', () => destruirVisuais(texto));
  Object.assign(L, { tipo: d.tipo, md: d.md, msgEl: d.msgEl || null, caminho: d.caminho || '', titulo: d.titulo || '' });
  el.dataset.tipo = d.tipo;
  if (d.caminho) el.dataset.caminho = d.caminho; else delete el.dataset.caminho;
  $('.lt-tit', el).textContent = L.titulo;
  $('.lt-tit', el).title = d.caminho || L.titulo;
  const pasta = d.caminho ? String(d.caminho).replace(/\/[^/]*$/, '') : '';
  $('.lt-meta', el).textContent = leitorTempoTxt(leitorMinutos(d.md)) + (pasta && typeof shortPath === 'function' ? ' · ' + shortPath(pasta) : '');
  $('.lt-aviso', el).textContent = '';
  $('.lt-menu', el).hidden = true;
  $('.lt-pdf', el).hidden = !(window.ExportarResposta && window.ExportarResposta.exportarDisponivel && window.ExportarResposta.exportarDisponivel());
  leitorDesenharTexto(L, d.textoPuro);
  leitorAplicarLetra(L);
  leitorPosicionar(L);
  leitorVigiarArea();
  el.classList.remove('hidden');
  leitorMontarIndice(L);   // com o Leitor à vista: ele mede a coluna de verdade para decidir aberto ou recolhido
  // o mesmo texto reaberto volta ao ponto de leitura (agora o Leitor também fecha sozinho, quando a pessoa vai a um chat)
  const chave = L.msgEl || L.caminho;
  L.rolo.scrollTop = chave && L.lugar && L.lugar.chave === chave ? L.lugar.topo : 0;
  leitorProgresso(L);
  if (typeof setFocus === 'function') setFocus(P);
  L.rolo.focus({ preventScroll: true });
  leitorPintarEstudos(P);
  if (typeof marcasAgendar === 'function') marcasAgendar(P, 0);
  if (typeof avisarQuemEspera === 'function') avisarQuemEspera();   // o pedido deste chat que estava à vista agora ficou coberto: vai para a faixa
  leitorSoltarDitado();
  return L;
}

/* o texto: o mesmo marked (e a mesma higienização) das respostas */
function leitorDesenharTexto(L, textoPuro) {
  const t = L.texto;
  if (textoPuro) {
    // .txt: parágrafos por linha em branco, sem markdown nenhum (textContent, nada vira HTML)
    t.innerHTML = '';
    for (const bloco of String(L.md).split(/\n\s*\n/)) {
      if (!bloco.trim()) continue;
      const p = document.createElement('p'); p.textContent = bloco.replace(/\n/g, ' ').trim();
      t.appendChild(p);
    }
  } else {
    // arquivo de fora pode ter de tudo: se o markdown falhar, o texto cru (textContent) ainda dá para ler
    const html = leitorTenta('markdown', () => marked.parse(String(L.md)));
    if (html) t.innerHTML = html; else t.textContent = String(L.md);
  }
  // mini página (```artefato) fica como código: a página nativa dela subiria por cima do Leitor e do estudo
  for (const c of [...t.querySelectorAll('.vb[data-vb="artefato"]')]) {
    const pre = document.createElement('pre'), code = document.createElement('code');
    code.className = 'language-artefato';
    const f = c.querySelector('.vb-fonte code'); code.textContent = f ? f.textContent : '';
    pre.appendChild(code); c.replaceWith(pre);
  }
  if (typeof desenharVisuais === 'function') leitorTenta('visuais', () => desenharVisuais(t));
  leitorTenta('links de arquivo', () => linkarArquivos(L.P, t));
  leitorTenta('links de site', () => marcarLinksWeb(t));
  if (typeof prepararTabelas === 'function') leitorTenta('tabelas', () => prepararTabelas(t));
  // o copiar de cada bloco de código, como na conversa
  for (const pre of t.querySelectorAll('pre')) {
    if (/(^|\s)vb-fonte(\s|$)/.test(pre.className || '') || $('.bt-copiar', pre) || typeof botaoCopiar !== 'function') continue;
    pre.classList.add('com-copia');
    const cod = pre.querySelector('code');
    const lang = cod && /(?:^|\s)language-([\w+#.-]+)/.exec(cod.className);
    pre.dataset.lang = lang ? lang[1] : (typeof linguagemProvavel === 'function' ? linguagemProvavel((cod || pre).textContent) : 'texto');
    pre.appendChild(botaoCopiar('Copiar o código', () => (pre.querySelector('code') || pre).innerText));
  }
  // no celular o visor mora DENTRO do chat (abaixo do Leitor): o arquivo clicado aqui fecha o Leitor antes
  if (window.SEM_ELECTRON) {
    for (const a of t.querySelectorAll('a.arquivo')) {
      const orig = a.onclick;
      a.onclick = (e) => { fecharLeitor(L.P); if (typeof orig === 'function') orig.call(a, e); };
    }
  }
}

function fecharLeitor(P) {
  const L = P && P._leitor;
  if (!L || !L.el) return false;
  const estava = !L.el.classList.contains('hidden');
  if (estava) L.lugar = { chave: L.msgEl || L.caminho, topo: L.rolo.scrollTop };
  L.el.classList.add('hidden');
  $('.lt-menu', L.el).hidden = true;
  leitorFecharBusca(L, false);
  leitorTenta('limpar os visuais', () => destruirVisuais(L.texto));
  // leva 18: o player do Leitor (o mesmo podcast do chat, maior) para junto com ele
  if (typeof pausarPlayersEm === 'function') leitorTenta('parar o player', () => pausarPlayersEm(L.texto));
  L.texto.innerHTML = '';
  L.md = ''; L.msgEl = null;
  if (P.chat && panes.get(P.id) === P && typeof marcasAgendar === 'function') marcasAgendar(P, 0);
  if (estava && typeof avisarQuemEspera === 'function') avisarQuemEspera();   // o pedido deste chat voltou a estar à vista: sai da faixa
  return estava;
}
/* A escada do Esc (app.js, escDoDocumento), depois do visor e dos menus. Sempre o que está POR CIMA primeiro: Esc já gasto
   no "Mais detalhes", depois a busca e o menu do Leitor, depois o pop-up do estudo (mesmo com o foco no texto do Leitor),
   e só então o Leitor. Cada Esc fecha uma camada só. O que fecha a última camada arma os 700 ms da escada: o Esc de dedo
   nervoso logo depois não pode parar a IA do chat que acabou de aparecer. */
function leitorNoEsc(e, daqui) {
  const P = leitorDono();
  if (!P || (daqui && !daqui(P))) return false;
  if (e && e.__escGastoNoDetalhe) return true;
  const L = P._leitor;
  if (!$('.lt-busca', L.el).hidden) { leitorFecharBusca(L, true); return true; }
  const menu = $('.lt-menu', L.el);
  if (!menu.hidden) { menu.hidden = true; return true; }
  if (typeof estudoVisivelAgora === 'function' && estudoVisivelAgora()) {
    if (focusPane === estudoAberto) return false;   // o degrau do estudo, logo abaixo na escada, minimiza
    minimizarEstudo(estudoAberto);
    escMinimizouEstudoEm = Date.now(); escMinimizouEstudoOrigem = P.id;
    return true;
  }
  if (Date.now() - escMinimizouEstudoEm < 700) return true;
  if (e && e.repeat) return true;
  fecharLeitor(P);
  escMinimizouEstudoEm = Date.now(); escMinimizouEstudoOrigem = P.id;
  return true;
}

/* ---------------- lugar na tela ---------------- */
// o retângulo da área dos chats (#panes): a faixa de avisos e a barra do topo ficam fora, à vista
function leitorPosicionar(L) {
  const area = document.getElementById('panes');
  if (!area) return;
  const r = area.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const s = L.el.style;
  s.setProperty('--lt-x', Math.round(r.left) + 'px');
  s.setProperty('--lt-y', Math.round(r.top) + 'px');
  s.setProperty('--lt-w', Math.round(r.width) + 'px');
  s.setProperty('--lt-h', Math.round(r.height) + 'px');
}
let leitorObservador = null;
function leitorVigiarArea() {
  if (leitorObservador || typeof ResizeObserver !== 'function') return;
  const area = document.getElementById('panes');
  if (!area) return;
  const refazer = () => {
    if (typeof panes === 'undefined') return;
    for (const P of panes.values()) {
      if (!leitorAberto(P)) continue;
      const L = P._leitor;
      leitorPosicionar(L);
      leitorReverIndice(L);
      leitorProgresso(L);
    }
  };
  leitorObservador = new ResizeObserver(refazer);
  leitorObservador.observe(area);
  window.addEventListener('resize', refazer, { passive: true });
}

/* ---------------- letra ---------------- */
function leitorLetraGuardada() {
  let n = NaN;
  try { n = Number(localStorage.getItem(LEITOR_LETRA_CHAVE)); } catch (_) {}   // gaveta bloqueada: vale o padrão
  return Number.isFinite(n) && n >= LEITOR_LETRA.min && n <= LEITOR_LETRA.max ? n : LEITOR_LETRA.padrao;
}
function leitorAplicarLetra(L) {
  const n = leitorLetraGuardada();
  L.el.style.setProperty('--lt-letra', n + 'px');
  $('.lt-menos', L.el).disabled = n <= LEITOR_LETRA.min;
  $('.lt-mais', L.el).disabled = n >= LEITOR_LETRA.max;
  return n;
}
function leitorMudarLetra(L, passo) {
  const n = Math.max(LEITOR_LETRA.min, Math.min(LEITOR_LETRA.max, leitorLetraGuardada() + passo));
  try { localStorage.setItem(LEITOR_LETRA_CHAVE, String(n)); } catch (_) {}   // gaveta bloqueada: vale até fechar
  // a mesma posição de leitura (em proporção) depois de a letra mudar
  const r = L.rolo, prop = r.scrollHeight > r.clientHeight ? r.scrollTop / (r.scrollHeight - r.clientHeight) : 0;
  leitorAplicarLetra(L);
  r.scrollTop = prop * Math.max(0, r.scrollHeight - r.clientHeight);
  leitorReverIndice(L);   // a coluna cresce com a letra: o índice aberto pode ter passado a tapar o texto
  leitorProgresso(L);
  return n;
}

/* ---------------- índice e progresso ---------------- */
function leitorMontarIndice(L) {
  const nav = $('.lt-indice', L.el), lista = $('.lt-ind-lista', nav), bt = $('.lt-bt-indice', L.el);
  lista.innerHTML = '';
  const titulos = [...L.texto.querySelectorAll('h1, h2, h3')].filter((h) => (h.textContent || '').trim());
  L.titulos = titulos;
  const tem = titulos.length >= LEITOR_TITULOS;
  nav.hidden = !tem; bt.hidden = !tem;
  if (!tem) return 0;
  titulos.forEach((h, i) => {
    h.id = 'lt-h-' + L.P.id + '-' + i;
    const li = document.createElement('li');
    li.className = 'lt-ind-' + h.tagName.toLowerCase();
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = h.textContent.trim(); b.title = b.textContent;
    b.onclick = () => { L.rolo.scrollTop = Math.max(0, h.getBoundingClientRect().top - L.rolo.getBoundingClientRect().top + L.rolo.scrollTop - 16); leitorProgresso(L); };
    li.appendChild(b); lista.appendChild(li);
  });
  // aberto com espaço dos lados da coluna de leitura; recolhido em janela estreita (não tapa o texto)
  L.largo = leitorLargo(L);
  leitorIndiceAberto(L, L.largo && !window.SEM_ELECTRON);
  return titulos.length;
}
/* Sobra espaço do lado da coluna de leitura para o índice aberto? A conta é com a coluna de VERDADE, que cresce com a letra
   (35em): 250 do índice + 16 da borda + 16 de folga até o texto. */
const LEITOR_ESPACO_INDICE = 282;
function leitorLargo(L) {
  const r = L.rolo.getBoundingClientRect(), t = L.texto.getBoundingClientRect();
  const fimDoTexto = t.right - (parseFloat(getComputedStyle(L.texto).paddingRight) || 0);
  return r.right - fimDoTexto >= LEITOR_ESPACO_INDICE;
}
// a coluna ou a janela mudou: o índice aberto que passou a tapar o texto recolhe (só ao cruzar o limite: abrir de novo é com a pessoa)
function leitorReverIndice(L) {
  if (!L.titulos || L.titulos.length < LEITOR_TITULOS) return;
  const largo = leitorLargo(L);
  if (L.largo && !largo) leitorIndiceAberto(L, false);
  L.largo = largo;
}
function leitorIndiceAberto(L, aberto) {
  const nav = $('.lt-indice', L.el);
  nav.classList.toggle('recolhido', !aberto);
  $('.lt-ind-cab', nav).setAttribute('aria-expanded', aberto ? 'true' : 'false');
  $('.lt-bt-indice', L.el).setAttribute('aria-pressed', aberto ? 'true' : 'false');
}
function leitorAlternarIndice(L) { leitorIndiceAberto(L, $('.lt-indice', L.el).classList.contains('recolhido')); }
function leitorProgresso(L) {
  if (!L || !L.rolo) return 0;
  const r = L.rolo, max = r.scrollHeight - r.clientHeight;
  const p = max > 0 ? Math.min(1, Math.max(0, r.scrollTop / max)) : 1;
  $('.lt-progresso-barra', L.el).style.width = (p * 100).toFixed(1) + '%';
  L.el.dataset.progresso = String(Math.round(p * 100));
  // o título em que a leitura está fica marcado no índice
  if (L.titulos && L.titulos.length >= LEITOR_TITULOS) {
    const topo = r.getBoundingClientRect().top + 24;
    let atual = 0;
    L.titulos.forEach((h, i) => { if (h.getBoundingClientRect().top <= topo) atual = i; });
    $$('.lt-ind-lista li', L.el).forEach((li, i) => li.classList.toggle('on', i === atual));
  }
  return p;
}

/* ---------------- ⌘F: buscar no documento ---------------- */
/* A busca da conversa mora no chat, embaixo do Leitor. Aqui é a do documento: ignora maiúscula e acento ("acao" acha "ação"),
   marca os achados com a mesma Highlight API das marcas de estudo, ↩ vai ao próximo, ⇧↩ ao anterior, Esc fecha. */
const LEITOR_BUSCA_MAX = 2000;
const LEITOR_HL_TODOS = 'leitor-busca', LEITOR_HL_ATUAL = 'leitor-busca-atual';
// mesma quantidade de letras do original: a posição achada vale direto no mapa do texto
function leitorDobrar(t) {
  let s = '';
  for (const c of String(t || '').split('')) {
    const d = c.normalize('NFD')[0].toLowerCase();
    s += d.length === 1 ? d : c;
  }
  return s;
}
function leitorLimparDestaques() {
  if (typeof CSS === 'undefined' || !CSS.highlights) return;
  CSS.highlights.delete(LEITOR_HL_TODOS);
  CSS.highlights.delete(LEITOR_HL_ATUAL);
}
function leitorAbrirBusca(L) {
  const cx = $('.lt-busca', L.el), inp = $('.lt-bu-in', L.el);
  cx.hidden = false;
  inp.focus();
  inp.select();
  if (inp.value.trim()) leitorBuscar(L);
}
function leitorFecharBusca(L, devolverFoco) {
  const cx = $('.lt-busca', L.el);
  L.achados = []; L.achadoAtual = -1;
  leitorLimparDestaques();
  $('.lt-bu-n', L.el).textContent = '';
  cx.hidden = true;
  if (devolverFoco) L.rolo.focus({ preventScroll: true });
}
function leitorBuscar(L) {
  const q = String($('.lt-bu-in', L.el).value || '').replace(/\s+/g, ' ').trim();
  L.achados = []; L.achadoAtual = -1;
  leitorLimparDestaques();
  const n = $('.lt-bu-n', L.el);
  if (!q) { n.textContent = ''; return 0; }
  const m = (typeof mapaDoTexto === 'function' ? mapaDoTexto : leitorMapaDoTexto)(L.texto), alvo = leitorDobrar(q), base = leitorDobrar(m.texto);
  for (let i = base.indexOf(alvo); i >= 0 && L.achados.length < LEITOR_BUSCA_MAX; i = base.indexOf(alvo, i + alvo.length)) {
    const fim = i + alvo.length - 1;
    if (m.pos[i] < 0 || m.pos[fim] < 0) continue;
    const r = document.createRange();
    r.setStart(m.nos[i], m.pos[i]);
    r.setEnd(m.nos[fim], m.pos[fim] + 1);
    L.achados.push(r);
  }
  if (!L.achados.length) { n.textContent = 'nada'; return 0; }
  if (typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights) CSS.highlights.set(LEITOR_HL_TODOS, new Highlight(...L.achados));
  leitorIrAoAchado(L, +1);
  return L.achados.length;
}
function leitorIrAoAchado(L, passo) {
  const total = (L.achados || []).length;
  if (!total) return;
  L.achadoAtual = L.achadoAtual < 0 ? 0 : (L.achadoAtual + passo + total) % total;
  const r = L.achados[L.achadoAtual];
  $('.lt-bu-n', L.el).textContent = (L.achadoAtual + 1) + ' de ' + total;
  if (typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights) {
    const h = new Highlight(r);
    h.priority = 1;
    CSS.highlights.set(LEITOR_HL_ATUAL, h);
  }
  const q = r.getBoundingClientRect(), caixa = L.rolo.getBoundingClientRect();
  if (q.top < caixa.top + 16 || q.bottom > caixa.bottom - 16) L.rolo.scrollTop += q.top - caixa.top - caixa.height / 3;
  leitorProgresso(L);
}

/* sem o Estudar (estudar-marcas.js, mapaDoTexto): o mapa do texto do Leitor, letra por letra. texto[i] mora em nos[i],
   na posição pos[i] (mesmo formato do original, sem a normalização de espaços dele) */
function leitorMapaDoTexto(raiz) {
  const partes = [], nos = [], pos = [];
  const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    const d = n.data;
    if (!d) continue;
    for (let i = 0; i < d.length; i++) { partes.push(d[i]); nos.push(n); pos.push(i); }
  }
  return { texto: partes.join(''), nos, pos };
}

/* ---------------- exportar PDF ---------------- */
async function leitorExportarPdf(L, bt) {
  const X = window.ExportarResposta;
  if (!X || !X.exportarDisponivel || !X.exportarDisponivel()) return null;
  const aviso = $('.lt-aviso', L.el);
  if (L.tipo === 'resposta' && L.msgEl && L.msgEl.isConnected) {
    const r = await X.exportarResposta(L.msgEl, 'pdf', bt);
    if (aviso) aviso.textContent = r && r.ok ? 'PDF salvo: ' + (r.nome || r.arquivo || '') : 'Não consegui exportar o PDF.';
    return r;
  }
  if (bt) bt.disabled = true;
  try {
    if (window.VisualBlocos && typeof window.VisualBlocos.esperarDesenhos === 'function') await window.VisualBlocos.esperarDesenhos(L.texto);
    const folha = document.createElement('div'); folha.className = 'exp-folha';
    const casca = document.createElement('div'); casca.className = 'msg bot';
    casca.appendChild(X.cloneDaFala ? X.cloneDaFala(L.texto) : L.texto.cloneNode(true));
    folha.appendChild(casca);
    const fundo = getComputedStyle(L.el).backgroundColor || '#ffffff';
    const pedido = { corpo: folha.outerHTML, css: typeof cssDaTela === 'function' ? cssDaTela() : '', fundo,
      tema: document.documentElement.getAttribute('data-theme') || '', classeHtml: document.documentElement.className || '',
      classeBody: document.body.className || '', titulo: L.titulo.replace(/\.(md|markdown|txt)$/i, ''), formato: 'pdf' };
    let r;
    try { r = await window.api.exportarResposta(pedido); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    if (r && r.ok && X.avisarExportado) X.avisarExportado(L.P, r);
    if (aviso) aviso.textContent = r && r.ok ? 'PDF salvo: ' + (r.nome || r.arquivo || '') : 'Não consegui exportar: ' + ((r && r.error) || 'erro desconhecido');
    return r;
  } finally { if (bt) bt.disabled = false; }
}

/* ---------------- Estudar dentro do Leitor ---------------- */
// a fala da resposta que contém o trecho (a resposta pode ter várias); sem achar, a primeira
function leitorFalaDoTrecho(msg, trecho) {
  const alvo = String(trecho || '').replace(/\s+/g, '');
  const falas = leitorFalas(msg);
  if (alvo) for (const f of falas) { const c = f.querySelector('.msg-body') || f; if (String(c.textContent || '').replace(/\s+/g, '').includes(alvo)) return f; }
  return falas[0];
}
/* A seleção dentro do Leitor (selecaoNaResposta, origem 'leitor'). `base` = { P, texto, caixa, range, … }.
   Resposta: o estudo é o da fala do chat (fonte, fonteId e pedido iguais); a âncora sai do texto do Leitor (raiz).
   Arquivo: origem 'arquivo' com o caminho; fonte = o texto do arquivo. */
function selecaoDoLeitor(base, origem) {
  const P = base && base.P, L = P && P._leitor;
  if (!L || !leitorAberto(P)) return null;
  const raiz = origem && origem.corpo ? origem.corpo : L.texto;
  if (L.tipo === 'resposta' && L.msgEl && L.msgEl.isConnected && typeof fonteDaFala === 'function') {
    const fala = leitorFalaDoTrecho(L.msgEl, base.texto);
    const resposta = (fala.innerText || '').trim();
    const g = fonteDaFala(P, base.texto, resposta, fala);
    const pergunta = typeof perguntaDaFonte === 'function' ? perguntaDaFonte(P, fala, typeof indiceDaFalaNoHist === 'function' ? indiceDaFalaNoHist(P, base.texto, fala) : -1) : '';
    return { ...base, msgEl: null, raiz, fonte: g.fonte, pergunta, resposta, origem: { tipo: 'resposta', detalhe: '' }, doLeitor: true };
  }
  const detalhe = L.caminho || L.titulo || '';
  return { ...base, msgEl: null, raiz, fonte: L.md || String(raiz.innerText || '').trim(),
    resposta: '[Arquivo aberto no Leitor' + (detalhe ? ': ' + detalhe : '') + ']\n' + String(raiz.innerText || '').trim(),
    origem: { tipo: L.tipo === 'arquivo' ? 'arquivo' : 'resposta', detalhe: L.tipo === 'arquivo' ? detalhe : '' }, doLeitor: true };
}
// os estudos do chat cujo trecho está no texto do Leitor (marcados ou não)
function leitorEstudosDoTexto(P) {
  const L = P && P._leitor;
  if (!leitorAberto(P) || typeof registrosDoPane !== 'function') return [];
  const texto = String(L.texto.textContent || '').replace(/\s+/g, '');
  return registrosDoPane(P).filter((r) => r.trechos.some((a) => { const q = String(a.quote || '').replace(/\s+/g, ''); return !!q && texto.includes(q); }));
}
// chamado ao abrir e a cada conta das marcas do chat (marcasRecalcular)
function leitorPintarEstudos(P) {
  if (!leitorAberto(P)) return 0;
  const bt = $('.lt-bt-estudos', P._leitor.el);
  const n = leitorEstudosDoTexto(P).length;
  bt.hidden = !n;
  // só escreve se mudou: esta função roda dentro da conta das marcas, e mexer na tela à toa é o que reacende o observador dela
  const txt = 'Estudos (' + n + ')';
  if ($('.lt-est-n', bt).textContent !== txt) {
    $('.lt-est-n', bt).textContent = txt;
    bt.title = 'Estudos deste texto: ' + n;
    bt.setAttribute('aria-label', bt.title);
  }
  return n;
}
function leitorMenuDeEstudos(L, bt) {
  const m = $('.lt-menu', L.el);
  if (!m.hidden) { m.hidden = true; return null; }
  m.innerHTML = '';
  const regs = leitorEstudosDoTexto(L.P);
  const cab = document.createElement('div'); cab.className = 'lt-menu-cab'; cab.textContent = 'Estudos deste texto';
  m.appendChild(cab);
  if (!regs.length) { const v = document.createElement('div'); v.className = 'lt-menu-vazio'; v.textContent = 'Nenhum estudo neste texto.'; m.appendChild(v); }
  const marcas = (typeof marcasPorPane !== 'undefined' && marcasPorPane.get(L.P.id)) || [];
  for (const r of regs) {
    const it = document.createElement('button');
    it.type = 'button'; it.className = 'lt-menu-it'; it.setAttribute('role', 'menuitem'); it.dataset.estudo = r.id;
    const nome = document.createElement('span'); nome.className = 'lt-mi-nome';
    nome.textContent = typeof nomeDoEstudoNoMenu === 'function' ? nomeDoEstudoNoMenu(r) : (r.titulo || 'Estudo');
    const q = document.createElement('span'); q.className = 'lt-mi-quando';
    q.textContent = typeof quandoDoEstudo === 'function' ? quandoDoEstudo(r.usadoEm) : '';
    it.append(nome, q);
    it.onclick = (e) => {
      e.stopPropagation(); m.hidden = true;
      const mk = marcas.find((x) => x.reg.id === r.id && L.el.contains(x.range.startContainer));
      if (typeof reabrirEstudo === 'function') reabrirEstudo(r, mk ? mk.range : undefined);
    };
    m.appendChild(it);
  }
  const rb = bt.getBoundingClientRect(), re = L.el.getBoundingClientRect();
  m.style.top = Math.round(rb.bottom - re.top + 6) + 'px';
  m.style.right = Math.max(8, Math.round(re.right - rb.right)) + 'px';
  m.hidden = false;
  const primeiro = m.querySelector('.lt-menu-it'); if (primeiro) primeiro.focus();
  return m;
}

window.Leitor = { leitorEhLongo, leitorContarTitulos, leitorMinutos, abrirLeitorDaResposta, abrirLeitorDeArquivo, fecharLeitor, leitorAberto,
  leitorAoFimDoTurno, botaoLeitor, leitorBotaoNoVisor, leitorLinksMd, selecaoDoLeitor, leitorMudarLetra, leitorProgresso, leitorDono, leitorNaFrente,
  leitorCobre, leitorAbrirBusca, leitorBuscar, LEITOR_LETRA };
