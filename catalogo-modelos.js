'use strict';
const fs = require('fs');
const path = require('path');

// O menu do Cockpit usa o catálogo do motor conectado. A Anthropic publica a
// lista atual em Markdown; o Codex entrega a lista da conta pelo app-server.
const FAMILIAS_CLAUDE = ['opus', 'fable', 'sonnet', 'haiku'];
const VERSOES_ANTIGAS_CLAUDE = [
  'claude-opus-5-5[1m]', 'claude-opus-5-5', 'claude-opus-5[1m]',
  'claude-fable-5-1[1m]', 'claude-fable-5', 'claude-opus-5',
  'claude-sonnet-5', 'claude-haiku-4-5-20251001',
];
// os modelos de hoje: servem de lista enquanto a oficial não chegou
const CLAUDE_DE_HOJE = ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-haiku-5-5',
  'claude-opus-5-5', 'claude-sonnet-5-5'];
const VERSOES_ANTIGAS_CODEX = [
  'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol',
  'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5',
];

function versao(id) {
  const m = String(id).match(/(?:^|[-.])(\d+)(?:[-.](\d+))?(?=-|\[|$)/);
  return m ? [Number(m[1]), Number(m[2] || 0)] : [0, 0];
}
function maisNovo(a, b) {
  const x = versao(a), y = versao(b);
  return x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1];
}
function celulas(linha) {
  return String(linha || '').split('|').slice(1, -1).map(x => x.trim());
}
function modelosClaudeDoMarkdown(markdown) {
  const linhas = String(markdown || '').split(/\r?\n/);
  const cab = linhas.find(l => /^\|\s*Feature\s*\|/.test(l));
  const ids = linhas.find(l => /^\|\s*Claude API ID\s*\|/.test(l));
  const contexto = linhas.find(l => /^\|\s*\[Context window\]/.test(l));
  if (!cab || !ids || !contexto) throw new Error('Tabela de modelos do Claude mudou de formato');
  const nomes = celulas(cab).slice(1), codigos = celulas(ids).slice(1), janelas = celulas(contexto).slice(1);
  const ultimos = new Map();
  for (let i = 0; i < codigos.length; i++) {
    const id = (codigos[i].match(/`(claude-(?:opus|fable|sonnet|haiku)-[\w-]+)`/) || [])[1];
    if (!id) continue;
    const familia = (id.match(/^claude-(opus|fable|sonnet|haiku)-/) || [])[1];
    if (!familia) continue;
    const atual = ultimos.get(familia);
    if (!atual || maisNovo(id, atual.id)) ultimos.set(familia, { id, contexto: janelas[i] || '', nomeFonte: nomes[i] || '' });
  }
  if (FAMILIAS_CLAUDE.some(f => !ultimos.has(f))) throw new Error('Catálogo do Claude incompleto');
  const saida = [];
  for (const familia of FAMILIAS_CLAUDE) {
    const m = ultimos.get(familia);
    const v = versao(m.id);
    const nome = familia[0].toUpperCase() + familia.slice(1) + ' ' + v[0] + (v[1] ? '.' + v[1] : '');
    const efforts = familia === 'haiku' ? ['low', 'medium', 'high'] : ['low', 'medium', 'high', 'xhigh', 'max'];
    const comum = { nome, desc: familia === 'haiku' ? 'Rápido e econômico' : 'Versão atual do Claude', efforts,
      padraoEffort: familia === 'haiku' ? 'high' : 'xhigh' };
    saida.push({ ...comum, id: m.id, ...(familia === 'opus' ? { padrao: true } : {}) });
    if (familia === 'opus' && /\b1M\b/i.test(m.contexto)) {
      saida.push({ ...comum, id: m.id + '[1m]', nome: nome + ' (1M)', desc: 'Memória de até 1 milhão de tokens' });
    }
  }
  return saida;
}

function familiaCodex(id) {
  const m = String(id || '').match(/^gpt-\d+(?:[.-]\d+)?(?:-([a-z][\w-]*))?$/i);
  return m ? (m[1] || 'gpt') : String(id || '');
}
function ultimosModelosCodex(modelos) {
  const escolhidos = new Map();
  for (const m of Array.isArray(modelos) ? modelos : []) {
    if (!m || m.hidden || !m.id) continue;
    const familia = familiaCodex(m.id);
    const anterior = escolhidos.get(familia);
    if (!anterior || maisNovo(m.id, anterior.id)) escolhidos.set(familia, m);
  }
  // Mantém a prioridade da lista da própria conta, trocando só gerações antigas.
  return [...escolhidos.values()].sort((a, b) => modelos.indexOf(a) - modelos.indexOf(b));
}

function novidades(antes, depois) {
  const antigos = new Set((antes || []).map(x => typeof x === 'string' ? x : x.id));
  return (depois || []).filter(m => !antigos.has(m.id));
}

/* 22/12 (item 37): modelo novo com Claude velho é recusado pela Anthropic. O programa do Claude instalado
   traz dentro dele o nome de cada modelo que conhece: dá para perguntar ao próprio arquivo, sem gastar nada
   (conferido: o 2.1.353 não tem o claude-opus-5-6; o 2.1.354 tem). Devolve null quando não dá para saber. */
const MARCA = 'claude-opus-';   // todo Claude tem isto dentro; sem isto o arquivo é só um atalho
async function procurarNoArquivo(arquivo, ids) {
  const achou = new Set(), falta = new Set([...ids, MARCA]);
  const fd = await fs.promises.open(arquivo, 'r');
  try {
    // em pedaços e sem travar o motor (o programa passa de 300 MB); 64 bytes repetem entre um e outro
    const PEDACO = 4 * 1024 * 1024, buf = Buffer.alloc(PEDACO + 64);
    let sobra = 0;
    while (falta.size) {
      const { bytesRead } = await fd.read(buf, sobra, PEDACO, null);
      const b = buf.subarray(0, sobra + bytesRead);
      for (const id of falta) {
        for (let i = b.indexOf(id); i >= 0; i = b.indexOf(id, i + 1)) {
          // "claude-opus-5" não vale por "claude-opus-5-6"
          if (id !== MARCA && /^(\d|-\d)/.test(b.toString('latin1', i + id.length, i + id.length + 2))) continue;
          if (id !== MARCA && bytesRead && i + id.length + 2 > b.length) break;   // o resto vem no próximo pedaço
          achou.add(id); falta.delete(id); break;
        }
      }
      if (!bytesRead) break;
      sobra = Math.min(64, b.length);
      b.copy(buf, 0, b.length - sobra);
    }
  } finally { await fd.close(); }
  return achou;
}
const jaVisto = new Map();   // arquivo + data + tamanho + lista -> Set
async function conhecidosPeloClaude(bin, ids) {
  let real = bin;
  try { real = fs.realpathSync(bin); } catch {}
  // instalado pelo npm no Windows, o claude.cmd só chama o programa que mora ao lado
  const npm = path.join(path.dirname(real), 'node_modules', '@anthropic-ai', 'claude-code');
  for (const arquivo of [real, path.join(npm, 'bin', 'claude.exe'), path.join(npm, 'cli.js')]) {
    try {
      const st = await fs.promises.stat(arquivo);
      const chave = [arquivo, st.mtimeMs, st.size, ids.join()].join('|');
      if (!jaVisto.has(chave)) jaVisto.set(chave, procurarNoArquivo(arquivo, ids));
      const achou = await jaVisto.get(chave);
      if (achou.has(MARCA)) return new Set(ids.filter((id) => achou.has(id)));
    } catch {}
  }
  return null;
}
const maisNovoDe = (familia, ids) => [...ids].filter((id) => new RegExp('^claude-' + familia + '-\\d[\\d-]*$').test(id)).reduce((a, b) => (!a || maisNovo(b, a) ? b : a), '');
const opusMaisNovo = (ids) => maisNovoDe('opus', ids);
// o que o Claude de lá não conhece sai da lista, mas a família não some: entra o mais novo dela que ele conhece
function soOsConhecidos(lista, conhece) {
  return lista.flatMap((m) => {
    const [, id, janela = ''] = String(m.id).match(/^([^\[]*)(\[.*)?$/);
    if (conhece.has(id)) return [m];
    const familia = id.split('-')[1], antes = maisNovoDe(familia, conhece), v = versao(antes);
    const nome = familia[0].toUpperCase() + familia.slice(1) + ' ' + v[0] + (v[1] ? '.' + v[1] : '') + (janela ? ' (1M)' : '');
    return antes ? [{ ...m, id: antes + janela, nome }] : [];
  });
}

module.exports = { modelosClaudeDoMarkdown, ultimosModelosCodex, novidades,
  VERSOES_ANTIGAS_CLAUDE, VERSOES_ANTIGAS_CODEX, CLAUDE_DE_HOJE, conhecidosPeloClaude, opusMaisNovo, soOsConhecidos };
