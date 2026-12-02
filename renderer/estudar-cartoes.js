/* g2-estudar — o baralho do bloco ```cartoes (cartões de revisão do Estudar).

   O botão "Cartões" do Estudar pede à IA um bloco de código com a linguagem cartoes e, dentro, só um JSON:
      ```cartoes
      {"titulo":"Prazos do recurso","cartoes":[{"pergunta":"Qual o prazo?","resposta":"30 dias."}]}
      ```
   Aqui o bloco (que o markdown desenha como <pre><code class="language-cartoes">) vira um baralho: título e
   contagem, cada cartão mostra a PERGUNTA e vira para a RESPOSTA no clique (é um botão com aria-pressed), e
   "Guardar no baralho" leva todos para o baralho de revisão (window.api.cartoesGuardar). Quem revisa depois é o
   painel "Revisar cartões" (estudo-revisar.js), pelo botão Revisar da seção Estudos da lateral.

   Vale em qualquer chat. Só monta depois que o chat parou de escrever (o bloco pode estar pela metade); JSON torto
   ou fora da regra (InstrucaoEstudo.validarCartoes) deixa o código como estava. O texto da IA entra sempre por
   textContent. Classes com o prefixo "ec-" (não mexem em nada que já existe). */

const EC_SELETOR = 'pre > code.language-cartoes, pre > code.language-cartões';
let ecPedido = 0;

const ecNo = (tag, classe, texto) => {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (texto != null) n.textContent = texto;
  return n;
};
const ecPlural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
const ecIco = (nome) => (typeof ico === 'function' ? ico(nome) : '');

function ecPaneDe(el) {
  try {
    const pe = el.closest && el.closest('.pane');
    return pe && typeof panes !== 'undefined' ? panes.get(pe.dataset.id) || null : null;
  } catch (_) { return null; }
}
// de qual conversa vieram os cartões: o título do chat (no pop-up do Estudar, o do chat de origem)
function ecOrigem(el) {
  const P = ecPaneDe(el);
  return String((P && ((P.estudo && P.estudo.tituloOrigem) || P.titulo)) || '').slice(0, 200);
}

async function ecGuardar(caixa, spec, bt, recado) {
  if (caixa.dataset.guardado === '1' || bt.disabled) return;
  const api = window.api;
  if (!api || typeof api.cartoesGuardar !== 'function') { recado.textContent = 'Guardar só funciona no Mac.'; return; }
  bt.disabled = true; bt.setAttribute('aria-busy', 'true');
  recado.textContent = 'Guardando…';
  let r;
  try { r = await api.cartoesGuardar({ titulo: spec.titulo, origem: ecOrigem(caixa), cartoes: spec.cartoes }); }
  catch (e) { r = { ok: false, erro: (e && e.message) || String(e) }; }
  bt.removeAttribute('aria-busy');
  if (r && r.ok) {
    caixa.dataset.guardado = '1';
    bt.innerHTML = ecIco('check') + '<span>Guardado</span>';
    const n = Math.max(0, Number(r.novos) || 0), rep = Math.max(0, Number(r.repetidos) || 0);
    recado.textContent = (n ? ecPlural(n, 'guardado', 'guardados') : 'Nenhum guardado') + (rep ? ', ' + ecPlural(rep, 'já estava', 'já estavam') : '');
    if (typeof avisarBaralhoMudou === 'function') { try { avisarBaralhoMudou(r); } catch (_) {} }   // estudo-revisar.js: repinta a lateral
    return;
  }
  bt.disabled = false;
  recado.textContent = 'Não consegui guardar: ' + String((r && (r.erro || r.error)) || 'erro desconhecido').replace(/[.\s]+$/, '') + '.';
}

// o Espaço num botão do baralho age na descida (senão o app manda a "letra solta" para o campo do chat)
function ecEspacoClica(botao) {
  botao.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat) botao.click();
  });
}

function ecMontar(code) {
  const pre = code.parentElement;
  if (!pre || pre.dataset.ecVisto === '1') return;
  const IE = window.InstrucaoEstudo;
  if (!IE || typeof IE.validarCartoes !== 'function') return;
  const v = IE.validarCartoes(code.textContent || '');
  pre.dataset.ecVisto = '1';
  if (!v.ok) { pre.title = 'Cartões: ' + String(v.erro || 'não deu para montar'); return; }
  const spec = v.spec;
  const caixa = ecNo('div', 'ec-baralho');
  const cab = ecNo('div', 'ec-cab');
  cab.append(ecNo('strong', 'ec-titulo', spec.titulo || 'Cartões de revisão'), ecNo('span', 'ec-conta', ecPlural(spec.cartoes.length, 'cartão', 'cartões')));
  const lista = ecNo('ol', 'ec-lista');
  spec.cartoes.forEach((c, i) => {
    const li = ecNo('li', 'ec-item');
    const b = ecNo('button', 'ec-cartao');
    b.type = 'button'; b.setAttribute('aria-pressed', 'false');
    const frente = ecNo('span', 'ec-lado');
    frente.append(ecNo('span', 'ec-rot', 'Pergunta ' + (i + 1)), ecNo('span', 'ec-txt', c.pergunta), ecNo('span', 'ec-vire', 'ver a resposta'));
    const verso = ecNo('span', 'ec-lado ec-verso');
    verso.append(ecNo('span', 'ec-rot', 'Resposta'), ecNo('span', 'ec-txt', c.resposta));
    b.append(frente, verso);
    b.addEventListener('click', (e) => { e.stopPropagation(); b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); });
    ecEspacoClica(b);
    li.appendChild(b); lista.appendChild(li);
  });
  const rodape = ecNo('div', 'ec-rodape');
  const guardar = ecNo('button', 'ec-guardar');
  guardar.type = 'button';
  guardar.innerHTML = ecIco('book') + '<span>Guardar no baralho</span>';
  guardar.title = 'Leva todos os cartões para o baralho de revisão';
  const recado = ecNo('span', 'ec-recado');
  recado.setAttribute('role', 'status'); recado.setAttribute('aria-live', 'polite');
  guardar.addEventListener('click', (e) => { e.stopPropagation(); ecGuardar(caixa, spec, guardar, recado); });
  ecEspacoClica(guardar);
  rodape.append(guardar, recado);
  caixa.append(cab, lista, rodape);
  pre.hidden = true;                       // o código fica no DOM (copiar a resposta inteira continua levando o JSON)
  pre.insertAdjacentElement('afterend', caixa);
}

function ecVarrer() {
  ecPedido = 0;
  // com as respostas visuais (visual-blocos.js, g1-conversa) presentes, o baralho é desenhado por elas: um desenho só
  if (window.VisualBlocos) return;
  let espera = false;
  for (const code of document.querySelectorAll(EC_SELETOR)) {
    const pre = code.parentElement;
    if (!pre || pre.dataset.ecVisto === '1') continue;
    const P = ecPaneDe(pre);
    if (P && P.busy) { espera = true; continue; }   // a resposta ainda está chegando: o bloco pode estar pela metade
    try { ecMontar(code); } catch (e) { console.warn('cartões: não montei o baralho', e); }
  }
  if (espera) setTimeout(ecAgendar, 900);
}
function ecAgendar() {
  if (ecPedido) return;
  ecPedido = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16))(ecVarrer);
}
if (typeof MutationObserver === 'function' && document.body) {
  new MutationObserver((lista) => {
    for (const m of lista) for (const n of m.addedNodes) {
      if (n.nodeType === 1 && (n.matches && (n.matches('pre, code') || n.querySelector('pre > code')))) { ecAgendar(); return; }
    }
  }).observe(document.body, { childList: true, subtree: true });
  ecAgendar();
}
