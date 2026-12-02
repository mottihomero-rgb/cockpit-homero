/* Leva 12 (ideia 4) — sugestão do próximo passo.
   Ajustes › Geral › "Sugerir o próximo passo" (cfg.sugestoesProximo, DESLIGADA por padrão: cada
   resposta gasta um pouco da cota do Claude). Ligada, quando um turno termina o main pede ao Haiku
   (proximo-passo.js, chamada isolada: sem ferramentas, sem MCP, sem memória, 15 s de prazo) até 2
   mensagens bem curtas que ele mandaria em seguida. Viram os mesmos botões das sugestões do Claude
   (.p-sugs, layout-hugo.js), embaixo da resposta; clicar só PREENCHE a caixa, nunca envia.
   Vale para qualquer motor (Claude, Codex, ACP), menos ajudante do Time, concurso e chat de robô
   (chatSemExtras, ouvir-resposta.js). Falha = nada aparece. Mensagem nova, outro turno ou trocar a
   conversa cancelam o pedido (o main mata o processo).
   Carrega antes do app.js e só define funções: quem chama é o app.js (turn-end, comecarTurno,
   invalidarConversa e o boot). Usa do app.js: $, cfg, panes, limparSugestoes, chatSemExtras. */

let sugProximoSeq = 0;
const SUG_MAX = 2;
const SUG_LETRAS = 22;   // o mesmo MAX_SUGESTAO do proximo-passo.js: duas cabem numa linha
const sugestaoProximoDisponivel = () => !window.SEM_ELECTRON && !!(window.api && window.api.proximoSugerir);

function cancelarSugestaoProximo(P) {
  if (!P || !P.sugProximo) return false;
  P.sugProximo = null;
  try { const r = window.api.proximoCancelar({ paneId: String(P.id) }); if (r && r.catch) r.catch(() => {}); } catch (_) {}
  return true;
}

/* Fim do turno (antes do P.blocks.clear): o último pedido dele e a resposta final. A conta de
   ~4000 caracteres é do main. A resposta que chega tarde só aparece se nada mudou no chat. */
function pedirSugestaoProximo(P) {
  if (!sugestaoProximoDisponivel() || cfg.sugestoesProximo !== true) return false;
  if (typeof chatSemExtras === 'function' && chatSemExtras(P)) return false;
  const b = P.blocks && P.blocks.get('resp');
  const resposta = b && typeof b.raw === 'string' ? b.raw : '';
  if (!resposta.trim()) return false;
  const pedido = (P.pedidoTurno && typeof P.pedidoTurno.texto === 'string') ? P.pedidoTurno.texto : '';
  cancelarSugestaoProximo(P);
  const vez = { n: ++sugProximoSeq };
  P.sugProximo = vez;
  const revisao = P.revisaoConversa || 0;
  Promise.resolve().then(() => window.api.proximoSugerir({ paneId: String(P.id), pedido, resposta }))
    .then((r) => {
      if (P.sugProximo !== vez) return;
      P.sugProximo = null;
      if (panes.get(P.id) !== P || P.busy || (P.revisaoConversa || 0) !== revisao) return;
      const itens = r && Array.isArray(r.itens) ? r.itens.filter((t) => typeof t === 'string') : [];
      if (!itens.length) return;
      // as do próprio Claude (se vieram) ficam na frente; o total é 2
      const naTela = [...P.el.querySelectorAll('.p-sugs .sug-chip')].map((x) => x.textContent);
      mostrarSugestoesProximo(P, [...naTela, ...itens], SUG_MAX);
    })
    .catch(() => { if (P.sugProximo === vez) P.sugProximo = null; });
  return true;
}

/* Os botões (.p-sugs/.sug-chip, os mesmos das sugestões do Claude, layout-hugo.js). O mostrarSugestoes de lá fica como
   está (até 2 e respeita a chave "sugestoes"); aqui é a mesma tela com até `max` e sem olhar aquela chave: quem liga
   esta é a "Sugerir o próximo passo". Clicar só PREENCHE a caixa (o rascunho que já estava nunca some). */
function mostrarSugestoesProximo(P, itens, max) {
  if (typeof limparSugestoes === 'function') limparSugestoes(P);
  const lista = [...new Set((Array.isArray(itens) ? itens : []).filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()).filter((t) => t.length <= SUG_LETRAS))].slice(0, max || SUG_MAX);
  if (!lista.length || !P || !P.el) return;
  const topo = $('.cmp-top', P.el);
  if (!topo) return;
  const box = document.createElement('div'); box.className = 'p-sugs';
  box.setAttribute('aria-label', 'Sugestões de próxima mensagem');
  for (const texto of lista) {
    const b = document.createElement('button'); b.className = 'sug-chip'; b.textContent = texto;
    b.title = texto + '\nClique para colocar no campo de mensagem.';
    b.onclick = () => {
      const campo = $('.p-input', P.el);
      campo.value = campo.value.trim() ? campo.value.replace(/\s+$/, '') + '\n' + texto : texto;
      if (typeof limparSugestoes === 'function') limparSugestoes(P); else box.remove();
      campo.dispatchEvent(new Event('input', { bubbles: true })); campo.focus();
      campo.setSelectionRange(campo.value.length, campo.value.length);
    };
    box.appendChild(b);
  }
  topo.before(box);
}

function pintarAjusteSugestao() {
  const bloco = $('#sugProximoBloco');
  if (!bloco) return;
  if (!sugestaoProximoDisponivel()) { bloco.classList.add('hidden'); return; }
  const chk = $('#chkSugestoesProximo');
  if (chk) chk.checked = cfg.sugestoesProximo === true;
}
function ligarAjusteSugestao() {
  const chk = $('#chkSugestoesProximo');
  if (chk) chk.addEventListener('change', async (e) => {
    cfg.sugestoesProximo = !!e.target.checked;
    if (!cfg.sugestoesProximo && typeof panes !== 'undefined') for (const P of panes.values()) cancelarSugestaoProximo(P);
    await window.api.setConfig(cfg);
  });
}
