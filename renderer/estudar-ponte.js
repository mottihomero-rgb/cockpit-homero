/* g2-estudar — a ponte do ESTUDAR com o app.js desta casa.

   As fatias do Estudar (estudar.js, estudar-didatica.js, estudar-marcas.js, estudo-revisar.js) vieram de outro
   Cockpit, onde o app.js já tinha algumas peças que este não tem. Elas moram aqui, com nome próprio, sem mexer em
   nada do app.js. Carrega ANTES do app.js (só há const, let e function: nada roda na carga, a não ser o ouvinte do
   Esc, que só lê o que existe na hora da tecla).

   - CITACAO_ESTUDO_ABRE: no pop-up do estudo a citação diz "deste trecho do texto" (o que se estuda pode nem ser
     uma resposta). O separarCitacao do app.js lê os dois prefixos.
   - estudosOcupadosDe: os estudos que estão trabalhando e são do chat (ou da aba) `de`.
   - estudoNomeDaPasta: o último pedaço de um caminho (o "Caderno de Estudos" dos Ajustes).
   - o Esc que fecha o "Mais detalhes" não minimiza também o pop-up do estudo (marca no evento). */

const CITACAO_ESTUDO_ABRE = 'Sobre este trecho do texto:\n';

// a hora em que o Esc minimizou o pop-up do estudo, e o chat que recebeu o foco de volta (o 2º Esc
// de dedo nervoso logo depois não para a IA daquele chat)
let escMinimizouEstudoEm = 0;
let escMinimizouEstudoOrigem = '';

/* Estudo TRABALHANDO conta como trabalho de quem o abriu. `de` = o chat de origem (pela raiz da árvore de
   estudos) ou, com porAba, a aba. */
function estudosOcupadosDe(de, porAba) {
  if (!de || typeof panes === 'undefined') return [];
  const ocupado = (q) => !!(q.busy || (typeof agTrabalhando === 'function' && agTrabalhando(q)));
  return [...panes.values()].filter((q) => q.estudo
    && (porAba ? q.aid === de.id : (q.estudo.raizId || q.estudo.origemId) === de.id) && ocupado(q));
}

function estudoNomeDaPasta(p) {
  const s = String(p || '');
  if (!s) return '—';
  if (typeof HOME === 'string' && s === HOME) return '~';
  return s.split(/[\\/]+/).filter(Boolean).slice(-1).join('/') || s;
}

/* O "Mais detalhes" fecha no Esc por um ouvinte do app.js. Este ouvinte roda ANTES dele (fase de captura) e só
   marca o evento: a escada do Esc, no ramo do estudo, vê a marca e não minimiza o pop-up com a mesma tecla. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  try {
    if (typeof detalheAberto !== 'undefined' && detalheAberto && detalheAberto.el && !detalheAberto.el.contains(e.target)) e.__escGastoNoDetalhe = true;
  } catch (_) {}
}, true);
