/* Leva 12 (ideia 3) — ouvir a resposta em voz alta, com a voz do Mac (de graça, sem ElevenLabs).
   - Botão de alto-falante na barrinha de cada resposta (ao lado do copiar): lê o mesmo texto que
     o copiar copia. Clicar de novo para. Só no Mac: no celular o botão não nasce.
   - Ajustes › Geral › "Ler respostas em voz alta" (cfg.lerRespostas, DESLIGADA por padrão):
     no fim do turno lê a resposta final sozinho. Quem confere se ele está NO Mac é o main (a
     mesma presença da leva 10: tela travada, Mac dormindo ou parado há 3 min = não fala).
   - Um áudio por vez (o main mata o anterior); trocar de chat ou mandar mensagem para a fala.
   - A limpeza do texto (código, tabela, URL comprida, markdown, "Use: …") é do main
     (voz-resposta.js); daqui vai o texto cru.
   Carrega antes do app.js e só define funções: quem chama é o app.js (botoesDeCopia, turn-end,
   send, setFocus e o boot, que liga o ouvinte do 'ouvir:fim'). Usa do app.js: $, ico, cfg, panes,
   barraDeAcoes, textoDaResposta, temRotuloAcima, ehAjudanteDoTime, avisoTemp. */

const OUVIR = { id: '', paneId: null, botao: null, auto: false };
let ouvirSeq = 0;

const ouvirDisponivel = () => (window.SEM_ELECTRON ? !!window.VOZ_CELULAR : !!(window.api && window.api.ouvirFalar));

/* Chats que não ganham a leitura automática nem a sugestão do próximo passo: ajudante do Time
   (quem lê é o líder), os dois lados de um concurso e chat de robô/rotina. Auditoria leva 12 (4):
   e o turno do líder que é só o aviso nativo do Time ("Inscrito", "Parte N pronta"). */
function chatSemExtras(P) {
  return !P || !!P.concurso || !!P.robo || !!P.rotina || !!P._turnoAvisoTime || !!P.estudo   // leva 14: o estudo não lê em voz alta nem sugere sozinho
    || (typeof ehAjudanteDoTime === 'function' && ehAjudanteDoTime(P));
}

function pintarBotaoOuvir(bt, falando) {
  if (!bt) return;
  bt.classList.toggle('falando', !!falando);
  const rotulo = bt.dataset && bt.dataset.rotulo;   // o "Testar" dos Ajustes tem palavra; o da resposta, só o ícone
  bt.innerHTML = ico(falando ? 'stop' : rotulo ? 'play' : 'speaker') + (rotulo ? '<span>' + (falando ? 'Parar' : rotulo) + '</span>' : '');
  bt.title = falando ? 'Parar de ler' : rotulo ? 'Ouvir uma frase com esta voz' : 'Ouvir a resposta';
  bt.setAttribute('aria-label', bt.title);
  bt.setAttribute('aria-pressed', String(!!falando));
}
function soltarOuvir() {
  if (OUVIR.botao) pintarBotaoOuvir(OUVIR.botao, false);
  OUVIR.id = ''; OUVIR.paneId = null; OUVIR.botao = null; OUVIR.auto = false;
}
// para a fala que estiver tocando (devolve true se tinha)
function pararFala() {
  if (window.SEM_ELECTRON) return pararNoCelular();
  if (!OUVIR.id) return false;
  soltarOuvir();
  try { const r = window.api.ouvirParar(); if (r && r.catch) r.catch(() => {}); } catch (_) {}
  return true;
}
// o main avisou que o say acabou (ou foi morto): só solta se for a fala de agora
function ouvirTerminou(ev) {
  if (ev && ev.id && ev.id === OUVIR.id) soltarOuvir();
}
async function falarTexto(P, texto, { botao = null, auto = false } = {}) {
  if (window.SEM_ELECTRON) return auto ? false : tocarNoCelular(P, texto, botao);
  if (!ouvirDisponivel() || !texto || !String(texto).trim()) return false;
  if (OUVIR.botao && OUVIR.botao !== botao) pintarBotaoOuvir(OUVIR.botao, false);
  const id = 'f' + Date.now().toString(36) + '-' + (++ouvirSeq);
  OUVIR.id = id; OUVIR.paneId = P ? P.id : null; OUVIR.botao = botao; OUVIR.auto = auto;
  pintarBotaoOuvir(botao, true);
  let r = null;
  try { r = await window.api.ouvirFalar({ id, texto: String(texto), auto }); } catch (_) {}
  if (r && r.ok) return true;
  if (OUVIR.id === id) soltarOuvir();
  // a leitura automática que não saiu (longe, desligada, outra fala) fica calada
  if (!auto && P && r && r.error && typeof avisoTemp === 'function') avisoTemp(P, r.error);
  return false;
}

// a primeira fala da resposta (a do rótulo), onde mora a barrinha com o copiar e o ouvir
function falaComRotulo(msg) {
  for (let e = msg; e; e = e.previousElementSibling) {
    if (!e.classList || !e.classList.contains('msg')) continue;
    if (!e.classList.contains('bot')) return null;
    if (!e.classList.contains('emenda')) return e;
  }
  return null;
}
function chatDaFala(msg) {
  const el = msg && msg.closest('.pane');
  return el && el.dataset && typeof panes !== 'undefined' ? panes.get(el.dataset.id) || null : null;
}
// o botão nasce junto com o copiar da resposta (botoesDeCopia, no app.js)
function botaoOuvir(msg) {
  if (!ouvirDisponivel() || !msg || $('.bt-ouvir', msg)) return null;
  const bt = document.createElement('button');
  bt.type = 'button';
  bt.className = 'bt-ouvir';
  pintarBotaoOuvir(bt, false);
  bt.addEventListener('click', (e) => {
    e.stopPropagation();
    if (OUVIR.botao === bt) { pararFala(); return; }
    falarTexto(chatDaFala(msg), textoDaResposta(msg), { botao: bt });
  });
  barraDeAcoes(msg).appendChild(bt);
  return bt;
}

/* Fim do turno (antes do P.blocks.clear): com a opção ligada, lê a resposta final — o último bloco
   de texto do turno, não as falas do meio ("vou olhar o arquivo…"). Não corta uma fala que já
   está tocando. */
function lerAoFimDoTurno(P) {
  if (window.SEM_ELECTRON) return false;
  if (!ouvirDisponivel() || cfg.lerRespostas !== true || chatSemExtras(P) || OUVIR.id) return false;
  const b = P.blocks && P.blocks.get('resp');
  if (!b || !b.raw || !b.raw.trim()) return false;
  const msg = b.el && b.el.closest('.msg');
  const rot = msg ? falaComRotulo(msg) : null;
  falarTexto(P, b.raw, { botao: rot ? $('.bt-ouvir', rot) : null, auto: true });
  return true;
}

// trocar de chat para a fala (menos quando ele vai justamente para o chat que está falando)
function ouvirTrocouDeChat(P) {
  if (OUVIR.id && (!P || OUVIR.paneId !== P.id)) pararFala();
}

/* Ajustes › Geral: a chave e a escolha da voz (só as pt-BR instaladas no Mac). "Testar" lê
   uma frase curta com a voz escolhida. */
async function pintarAjustesOuvir() {
  const bloco = $('#ouvirBloco');
  if (!bloco) return;
  if (window.SEM_ELECTRON || !ouvirDisponivel()) { bloco.classList.add('hidden'); return; }
  const chk = $('#chkLerRespostas');
  if (chk) chk.checked = cfg.lerRespostas === true;
  const teste = $('#btnVozTeste');
  if (teste && OUVIR.botao !== teste) pintarBotaoOuvir(teste, false);   // ▶ Testar (símbolo antes da palavra)
  const sel = $('#vozResposta');
  if (!sel || !window.api.ouvirVozes) return;
  let r = null;
  try { r = await window.api.ouvirVozes(); } catch (_) {}
  const vozes = (r && Array.isArray(r.vozes)) ? r.vozes : [];
  const noWindows = /^Win/.test(String((typeof navigator !== 'undefined' && navigator.platform) || ''));
  sel.replaceChildren(...vozes.map((v) => { const o = document.createElement('option'); o.value = v; o.textContent = v.replace(/\s*\(Português \(Brasil\)\)\s*$/, ''); return o; }));
  if (!vozes.length) { const o = document.createElement('option'); o.value = ''; o.textContent = noWindows ? 'Voz padrão do Windows' : 'Voz padrão do Mac'; sel.appendChild(o); }
  sel.value = (r && r.escolhida) || '';
  // Windows: a dica fala do Windows; sem voz pt-BR, a linha embaixo diz como instalar
  if (noWindows) {
    const info = $('.info', bloco);
    if (info) info.setAttribute('data-dica', 'Ligado, quando um chat termina a resposta final é lida pela voz do Windows, de graça. Só com você no computador (tela destravada e mexendo nos últimos 3 minutos). O alto-falante em cada resposta lê na hora; clique de novo para parar. Trocar de chat ou mandar mensagem também para. Código, tabelas e links compridos ficam de fora.');
    let aviso = $('#vozAviso', bloco);
    if (r && r.aviso) {
      if (!aviso) { aviso = document.createElement('p'); aviso.id = 'vozAviso'; aviso.style.cssText = 'flex-basis:100%;margin:6px 0 0;font-size:12px;line-height:1.4;opacity:.8'; bloco.appendChild(aviso); }
      aviso.textContent = r.aviso;
    } else if (aviso) aviso.remove();
  }
}
function ligarAjustesOuvir() {
  const chk = $('#chkLerRespostas');
  if (chk) chk.addEventListener('change', async (e) => {
    cfg.lerRespostas = !!e.target.checked;
    if (!cfg.lerRespostas) pararFala();
    await window.api.setConfig(cfg);
  });
  const sel = $('#vozResposta');
  if (sel) sel.addEventListener('change', async () => {
    cfg.vozResposta = sel.value || undefined;
    await window.api.setConfig(cfg);
  });
  const bt = $('#btnVozTeste');
  if (bt) bt.addEventListener('click', async () => {
    if (OUVIR.botao === bt) { pararFala(); return; }
    // grava a voz antes: quem escolhe a voz é o main, lendo do disco
    if (sel) { cfg.vozResposta = sel.value || undefined; await window.api.setConfig(cfg); }
    falarTexto(null, 'Olá. É assim que eu leio as respostas.', { botao: bt });
  });
}

/* ============ celular (30/11/2026): ouvir com a voz clonada do ElevenLabs ============
   O iPhone só deixa tocar som dentro do toque. Por isso o play acontece NA HORA do toque, num
   endereço com apelido (/voz?t=…), e o texto vai junto pelo canal de sempre: o Mac pede ao
   ElevenLabs e já vai mandando o áudio em pedaços. Clicar de novo para. Só liga se o Mac tem a
   voz configurada (voz:estado). */
const CEL = { audio: null, botao: null, texto: '' };
function soltarCelular() {
  if (CEL.botao) pintarBotaoOuvir(CEL.botao, false);
  CEL.botao = null; CEL.texto = '';
}
function pararNoCelular() {
  const tinha = !!CEL.texto;
  if (CEL.audio) { try { CEL.audio.pause(); CEL.audio.removeAttribute('src'); CEL.audio.load(); } catch (_) {} }
  soltarCelular();
  return tinha;
}
function apelidoNovo() {
  const b = new Uint8Array(12);
  try { crypto.getRandomValues(b); } catch (_) { for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); }
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function tocarNoCelular(P, texto, botao) {
  const t = String(texto || '').trim();
  if (!t || !window.VOZ_CELULAR || !window.api || !window.api.vozCelular) return false;
  if (CEL.texto && CEL.texto === t) { pararNoCelular(); return false; }   // o mesmo botão de novo = parar
  pararNoCelular();
  if (!CEL.audio) {
    CEL.audio = new Audio();
    CEL.audio.preload = 'auto';
    CEL.audio.setAttribute('playsinline', '');
    CEL.audio.addEventListener('ended', () => soltarCelular());
  }
  const a = CEL.audio;
  const apelido = apelidoNovo();
  CEL.texto = t; CEL.botao = botao || null;
  pintarBotaoOuvir(botao, true);
  const falhou = (msg) => {
    if (CEL.texto !== t) return;
    pararNoCelular();
    if (P && msg && typeof avisoTemp === 'function') avisoTemp(P, msg);
  };
  a.onerror = () => falhou('Não consegui tocar o áudio.');
  a.src = '/voz?t=' + apelido;
  const tocando = a.play();
  if (tocando && tocando.catch) tocando.catch((e) => { if (e && e.name === 'NotAllowedError') falhou('O celular barrou o som. Toque de novo.'); });
  Promise.resolve(window.api.vozCelular({ texto: t, apelido })).then((r) => {
    if (!r || !r.ok) falhou((r && r.error) || 'Não consegui gerar o áudio.');
  }).catch(() => falhou('Não consegui falar com o Mac.'));
  return true;
}
// o texto de uma resposta que veio do Mac (espelho): sem código, tabela, gráfico nem botões
function textoEspelhado(msg) {
  const partes = [];
  const pegar = (m) => {
    const corpo = m.querySelector('.msg-body') || m;
    const c = corpo.cloneNode(true);
    c.querySelectorAll('pre, table, svg, canvas, iframe, img, video, button, .msg-acoes, .msg-role, .visual, .grafico, .mermaid, .artefato, [aria-hidden="true"]').forEach((x) => x.remove());
    // fora da tela o innerText não quebra linha: cada parágrafo, item e título ganha a sua
    c.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, div, br, tr').forEach((x) => x.appendChild(document.createTextNode('\n')));
    const txt = (c.textContent || '').replace(/\n{2,}/g, '\n').trim();
    if (txt) partes.push(txt);
  };
  pegar(msg);
  for (let e = msg.nextElementSibling; e; e = e.nextElementSibling) {
    if (!e.classList || !e.classList.contains('msg')) continue;
    if (!e.classList.contains('emenda')) break;
    pegar(e);
  }
  return partes.join('\n\n');
}
window.ouvirNoCelular = (botao, P) => {
  const msg = botao && botao.closest('.msg');
  if (!msg) return false;
  return tocarNoCelular(P, textoEspelhado(msg), botao);
};
// ao abrir no celular: o Mac tem a voz clonada?
if (typeof window !== 'undefined' && window.SEM_ELECTRON) {
  const perguntar = (n) => {
    if (!window.api || !window.api.vozEstado) { if (n < 20) setTimeout(() => perguntar(n + 1), 500); return; }
    Promise.resolve(window.api.vozEstado()).then((r) => { window.VOZ_CELULAR = !!(r && r.eleven); })
      .catch(() => { if (n < 20) setTimeout(() => perguntar(n + 1), 1500); });
  };
  perguntar(0);
  window.addEventListener('cockpit:conectado', () => perguntar(20));
}

if (typeof module !== 'undefined' && module.exports) module.exports = { chatSemExtras, falaComRotulo };
