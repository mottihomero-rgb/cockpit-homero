/* O caderno de cada conversa (~/.cockpit/registros/<conversa>.jsonl): o que a tela mediu ou mostrou e o arquivo do
   Claude não guarda. Quem lê é o historico-claude.js, para a conversa reaberta voltar igual.
     turno       { em, dur, levou, detalhe, janela, pensou: [[hora, ms], …] }
     print       { em, id, alvo, r }      o cartão "Como ficou"
     print-saiu  { id }                   tirou de novo: o de antes sai
     linha       { em, texto }            "Conta trocada · mandei continue"
   Uma linha por acontecimento, só acrescentando: fechar no meio perde no máximo a última. */
'use strict';
const path = require('path');

const TETO = 32 * 1024 * 1024;          // conversa que passa disso para de anotar (nunca apaga o que já tem)
const MINI = 400 * 1024;
const texto = (s, n) => String(s == null ? '' : s).slice(0, n);
const numero = (n, max) => Math.min(max, Math.max(0, Math.round(Number(n) || 0)));
const DIA = 24 * 3600 * 1000;

/* A tela diz há quanto tempo foi (`ha`), nunca a hora: no time o relógio do navegador é o de outro computador. */
function limpar(o, agora) {
  const em = agora - numero(o && o.ha, DIA);
  if (!o) return null;
  if (o.k === 'turno') {
    const pensou = (Array.isArray(o.pensou) ? o.pensou : []).slice(0, 500).map((x) => [agora - numero(x && x[0], 30 * DIA), numero(x && x[1], DIA)]);
    return { k: 'turno', em, dur: numero(o.dur, 30 * DIA), levou: numero(o.levou, 30 * DIA), detalhe: texto(o.detalhe, 200), janela: numero(o.janela, 1e8) || undefined, pensou };
  }
  if (o.k === 'linha') return texto(o.texto, 300) ? { k: 'linha', em, texto: texto(o.texto, 300) } : null;
  if (o.k === 'print-saiu') return o.id ? { k: 'print-saiu', id: texto(o.id, 60) } : null;
  if (o.k === 'print' && o.id && o.r && Array.isArray(o.r.prints)) {
    const prints = o.r.prints.slice(0, 2).map((p) => ({ tamanho: texto(p.tamanho, 20), arquivo: texto(p.arquivo, 1000),
      mini: /^data:image\//.test(p.mini || '') && p.mini.length <= MINI ? p.mini : '', cortado: !!p.cortado, altura: numero(p.altura, 1e6), largura: numero(p.largura, 1e5) }));
    return { k: 'print', em, id: texto(o.id, 60), alvo: texto(o.alvo, 2000), r: { ok: true, prints } };
  }
  return null;
}

function criarCaderno({ fs, pasta, anota = () => {}, agora = () => Date.now() }) {
  const arquivo = (sessao) => (/^[\w-]{6,80}$/.test(String(sessao || '')) ? path.join(pasta, sessao + '.jsonl') : '');
  function anotar(sessao, o) {
    const f = arquivo(sessao), l = limpar(o, agora());
    if (!f || !l) return false;
    try {
      fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
      let tam = 0; try { tam = fs.statSync(f).size; } catch {}
      if (tam > TETO) return false;
      fs.appendFileSync(f, JSON.stringify(l) + '\n', { mode: 0o600 });
      return true;
    } catch (e) { anota('caderno da conversa:', e && e.message); return false; }
  }
  function ler(sessao) {
    const f = arquivo(sessao);
    if (!f) return [];
    let t; try { t = fs.readFileSync(f, 'utf8'); } catch { return []; }
    return String(t).split('\n').map((l) => { try { return l ? JSON.parse(l) : null; } catch { return null; } }).filter(Boolean);
  }
  function apagar(sessao) { const f = arquivo(sessao); if (f) { try { fs.unlinkSync(f); } catch {} } }
  return { anotar, ler, apagar };
}
module.exports = { criarCaderno, limpar };
