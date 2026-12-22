/* Lousa (22/12/2026, pedido dele: "igual à do ChatGPT"): o texto grande que a IA escreve abre num quadro que ele edita
   na mão, ou seleciona um pedaço e pede a mudança só daquele pedaço. A tela é o renderer/lousa.js. Aqui fica:
     - trocar UM trecho: a mesma chamada avulsa do "Mais detalhes" (sem ferramenta, sem sessão), com o texto em volta;
     - guardar: um arquivo por lousa em <dados do app>/lousas, só das que ele mexeu (o resto se refaz da conversa);
     - semLousa: o texto atual vai colado no fim da fala dele para a IA saber o que mudou; na tela não aparece. */
const fs = require('fs'), path = require('path');
const ID = /^[a-z0-9]{8,40}$/;
const MAX_TEXTO = 200000, MAX_TRECHO = 60000, MAX_PEDIDO = 12000, MAX_VERSOES = 40, MAX_ARQUIVO = 4000000;
const VOLTA = 12000;   // letras de cada lado do trecho que a IA recebe: chega para o tom, sem mandar um livro

const SISTEMA = 'Você edita UM trecho de um texto em markdown. O texto chega com o trecho entre ⁅ e ⁆; o que está fora '
  + 'é só contexto e não muda. Faça no trecho o que a pessoa pediu e devolva SÓ o trecho novo: sem ⁅ ⁆, sem aspas, sem '
  + 'explicação e sem repetir o que está em volta. Ele entra no mesmo lugar, então tem que emendar com o que vem antes e '
  + 'depois (maiúscula, pontuação, marca de lista ou de título que já está fora não se repete). Mantenha a língua, o tom '
  + 'e a formatação do texto; não invente fato, número nem nome. Não use travessão nem itálico que o texto não tenha. '
  + 'Se o pedido for apagar o trecho, responda só [APAGAR].';

function validar(d) {
  if (!d || typeof d !== 'object') return 'Sem trecho.';
  for (const k of ['antes', 'trecho', 'depois', 'pedido']) if (typeof d[k] !== 'string') return 'O pedido da lousa veio incompleto.';
  if (!d.trecho.trim()) return 'Sem trecho.';
  if (!d.pedido.trim()) return 'Diga o que mudar.';
  if (d.trecho.length > MAX_TRECHO) return 'O trecho é grande demais. Selecione um pedaço menor.';
  if (d.pedido.length > MAX_PEDIDO) return 'O pedido passou de 12.000 letras.';
  if (d.antes.length + d.depois.length > MAX_TEXTO * 2) return 'O texto é grande demais.';
  if (d.conversa != null && typeof d.conversa !== 'string') return 'O contexto veio com problema.';
  return '';
}
function montarPedido(d) {
  const conversa = String(d.conversa || '').trim().slice(-6000);
  return (conversa ? 'O fim da conversa de onde o texto saiu:\n' + conversa + '\n\n' : '')
    + 'O texto:\n' + (d.antes.length > VOLTA ? '…' : '') + d.antes.slice(-VOLTA) + '⁅' + d.trecho + '⁆' + d.depois.slice(0, VOLTA) + (d.depois.length > VOLTA ? '…' : '')
    + '\n\nO que mudar no trecho entre ⁅ e ⁆:\n' + d.pedido.trim();
}
// medido em 22/12: o Opus sem raciocínio troca um trecho em uns 3 s, mais rápido que o Sonnet e com texto melhor
function args() {
  return ['-p', '--model', 'opus', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--tools', '',
    '--settings', '{"alwaysThinkingEnabled":false,"forceLoginMethod":"claudeai"}', '--system-prompt', SISTEMA];
}
// o que a IA devolveu → o trecho novo ('' = apagar)
function lerResposta(saida, trecho) {
  let t = String(saida || '').trim().replace(/[⁅⁆]/g, '');
  if (/^\[APAGAR\]$/i.test(t)) return '';
  // embrulhou o texto inteiro numa cerca que o trecho não tinha
  const c = /^(`{3,})(?:markdown|md|text|texto)?\n([\s\S]*?)\n\1$/.exec(t);
  if (c && !/^\s*```/.test(trecho || '')) t = c[2].trim();
  return t;
}

/* ---- guardar ---- <id>.json é a lousa. Cada bloco que a IA escreveu nela tem dois atalhos ({ de: id }): um com o número
   da conversa e um sem, para quando a conversa ganha outro número (ramificada, trocada de IA). */
function lerLousa(pasta, id, salto) {
  if (!ID.test(String(id || ''))) return null;
  try {
    const o = JSON.parse(fs.readFileSync(path.join(pasta, id + '.json'), 'utf8'));
    if (o && o.de && !salto) return lerLousa(pasta, o.de, true);
    return o && Array.isArray(o.versoes) ? o : null;
  } catch { return null; }
}
function limpar(o) {
  if (!o || !ID.test(String(o.id || '')) || !Array.isArray(o.versoes) || !o.versoes.length) return null;
  const versoes = o.versoes.slice(-MAX_VERSOES).map((v) => String(v).slice(0, MAX_TEXTO));
  const corte = o.versoes.length - versoes.length;
  return { id: o.id, titulo: String(o.titulo || '').slice(0, 160), versoes,
    i: Math.max(0, Math.min(versoes.length - 1, (Number(o.i) || 0) - corte)),
    apelidos: (Array.isArray(o.apelidos) ? o.apelidos : []).filter((h) => ID.test(String(h))).slice(-100),
    blocos: (Array.isArray(o.blocos) ? o.blocos : []).filter((h) => ID.test(String(h))).slice(-100),
    ultima: String(o.ultima || '').slice(0, MAX_TEXTO), vista: String(o.vista || '').slice(0, MAX_TEXTO), quando: Date.now() };
}
function gravarLousa(pasta, bruto) {
  const o = limpar(bruto);
  if (!o) return { error: 'Lousa inválida.' };
  while (o.versoes.length > 2 && JSON.stringify(o).length > MAX_ARQUIVO) { o.versoes.shift(); o.i = Math.max(0, o.i - 1); }
  try {
    fs.mkdirSync(pasta, { recursive: true });
    const grava = (id, dado) => { const alvo = path.join(pasta, id + '.json'), tmp = alvo + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(dado)); fs.renameSync(tmp, alvo); };
    grava(o.id, o);
    for (const h of [...o.apelidos, ...o.blocos]) {
      if (h === o.id) continue;
      let ja = null; try { ja = JSON.parse(fs.readFileSync(path.join(pasta, h + '.json'), 'utf8')); } catch {}
      if (!ja || (ja.de && ja.de !== o.id)) grava(h, { de: o.id });
    }
    return { ok: true, lousa: o };
  } catch { return { error: 'Não consegui guardar o texto da lousa.' }; }
}

const MARCA = '\n\n[Lousa do Cockpit: o texto como está agora]\n';
const semLousa = (t) => { const s = String(t == null ? '' : t), i = s.indexOf(MARCA); return i < 0 ? t : s.slice(0, i); };

module.exports = { validar, montarPedido, args, lerResposta, lerLousa, gravarLousa, semLousa, MARCA, SISTEMA };
