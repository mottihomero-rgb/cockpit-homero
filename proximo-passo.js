'use strict';

/* ================= leva 12 (ideia 4): sugestão do próximo passo =================
   Quando um turno termina (opção dos Ajustes, DESLIGADA por padrão: gasta um pouco da cota), o
   Cockpit pede ao Haiku até 2 mensagens bem curtas que a pessoa mandaria em seguida. Viram botões
   embaixo da resposta; clicar só PREENCHE a caixa de texto, nunca envia.
   Chamada barata e isolada, a mesma receita do nome da conversa (nomes-conversa.js), já medida:
     claude -p --model haiku --output-format json --no-session-persistence
       --setting-sources "" (sem ganchos, sem CLAUDE.md, sem memória)
       --strict-mcp-config (sem conector nenhum) --tools "" (sem ferramenta nenhuma)
       --system-prompt <instrução> (troca o prompt grande do Claude Code)
   Sonda real em 19/10/2026 (Claude Code 2.1.304): ~700 tokens de entrada, ~1,5 s, saída
   {"type":"result","subtype":"success","is_error":false,"result":"{\"sugestoes\":[…]}"}.
   Vai só o último pedido dele e o fim da resposta, cortados em ~4000 caracteres no total, pela
   entrada padrão (fora da lista de argumentos). Arquivo puro: o main.js chama, os testes rodam
   direto no node com a MESMA instrução e a MESMA validação. */

const MAX_TOTAL = 4000;
const MAX_PEDIDO = 1200;
const MAX_SUGESTOES = 2;
const MAX_SUGESTAO = 22;   // duas precisam caber na mesma linha, acima da caixa
const PRAZO_MS = 15000;

const SISTEMA = [
  'Você sugere o PRÓXIMO PASSO de uma conversa de trabalho entre uma pessoa e um assistente de IA.',
  'Você recebe o último pedido da pessoa e o fim da resposta do assistente.',
  'Escreva 4 mensagens MUITO curtas, a mais útil primeiro, que a PESSOA mandaria em seguida para o assistente, na voz dela: '
  + 'pedido direto, no imperativo ou pergunta, em português do Brasil. Cada uma tem de 1 a 3 palavras e no MÁXIMO 20 caracteres, contando os espaços '
  + '(ex.: "Testa no celular", "Sobe no ClickUp", "Por que caiu?"). Frase mais longa é descartada: '
  + 'troque por palavras mais curtas, tire o que sobra e nunca abrevie palavra.',
  'Nunca escreva na voz do assistente ("Quer que eu…", "Posso…", "Vou…"). Nada de agradecimento, '
  + 'elogio, "ok", "obrigado" ou repetição do que já foi feito. Se a resposta fez uma pergunta, uma das '
  + 'sugestões responde a pergunta. Se não houver próximo passo útil, devolva a lista vazia.',
  'Responda SÓ com JSON válido, sem texto antes ou depois e sem bloco de código: {"sugestoes":["…","…"]}',
].join('\n');

const corteFim = (t, n) => { const s = String(t || '').trim(); return s.length > n ? '…' + s.slice(-n) : s; };
const corteInicio = (t, n) => { const s = String(t || '').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

/* leva 13: o JSON de um ```grafico ou o texto de um ```mermaid comia os ~4000 caracteres do fim da
   resposta e o Haiku sugeria em cima de números soltos. Viram uma etiqueta curta: [gráfico: título]. */
/* auditoria rodada 2: a mini página (```artefato / ```artifact, até 300 KB de HTML) também — sem
   isto o Haiku recebia só o fim do HTML. Vira [mini página: título do <title>]. */
const RE_BLOCO_VISUAL = /(^|\n)[ \t]*(```|~~~)[ \t]*(gr[aá]fico|chart|mermaid|artefato|artifact|cart[oõ]es)\b[^\n]*\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/gi;
function tituloDaPagina(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (!m) return '';
  const t = m[1].replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f\u007f[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 79) + '…' : t;
}
/* leva 14 (T5): o título de um bloco ```cartoes (o JSON dele), limpo para ir numa etiqueta [cartões: título] */
function tituloDosCartoes(corpo) {
  let t = '';
  try { const o = JSON.parse(corpo); if (o && typeof o === 'object' && typeof o.titulo === 'string') t = o.titulo; } catch {}
  if (!t) { const m = /"titulo"\s*:\s*"([^"\n]{1,200})"/.exec(corpo); if (m) t = m[1]; }
  t = t.replace(/[\u0000-\u001f\u007f[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 79) + '…' : t;
}
function semBlocosVisuais(texto) {
  return String(texto || '').replace(RE_BLOCO_VISUAL, (_m, ini, _c, lang, corpo) => {
    if (/mermaid/i.test(lang)) return ini + '[diagrama]';
    if (/^cart/i.test(lang)) { const t = tituloDosCartoes(corpo); return ini + '[cartões' + (t ? ': ' + t : '') + ']'; }
    if (/^arte|^arti/i.test(lang)) { const t = tituloDaPagina(corpo); return ini + '[mini página' + (t ? ': ' + t : '') + ']'; }
    const t = /"titulo"\s*:\s*"([^"\n]{1,80})"/.exec(corpo);
    return ini + '[gráfico' + (t ? ': ' + t[1] : '') + ']';
  });
}

/* O pedido sem os anexos e lembretes que o Cockpit põe por dentro (bloco <<<…>>>, caminhos de
   colados/) e a resposta sem a linha do rodapé de modelo. */
function montarPedido({ pedido, resposta } = {}) {
  const p = corteInicio(String(pedido || '').replace(/<<<[\s\S]*?>>>/g, ' ').replace(/[ \t]+\n/g, '\n'), MAX_PEDIDO);
  const r0 = semBlocosVisuais(String(resposta || '')).replace(/\n?[ \t]*(?:[*_]{1,2})?Use:[^\n]*\s*$/u, '');
  if (!r0.trim()) return '';
  const r = corteFim(r0, Math.max(800, MAX_TOTAL - p.length - 60));
  return (p ? 'Último pedido da pessoa:\n' + p + '\n\n' : '') + 'Fim da resposta do assistente:\n' + r;
}

function argsDaSugestao() {
  return ['-p', '--model', 'haiku', '--output-format', 'json', '--no-session-persistence',
    '--setting-sources', '', '--strict-mcp-config', '--tools', '',
    '--settings', '{"alwaysThinkingEnabled":false,"forceLoginMethod":"claudeai"}',
    '--system-prompt', SISTEMA];
}

// cara de fala do assistente (o Haiku às vezes escorrega), agradecimento e "ok" não viram botão
const VOZ_DO_ASSISTENTE = /^(?:quer que eu|posso\b|vou\b|deseja\b|gostaria\b|precisa que eu|devo\b|eu\s)/iu;
const VAZIO = /^(?:ok|obrigad[oa]|valeu|perfeito|ótimo|show|beleza|top)\b[!.]*$/iu;

function limparSugestao(s) {
  const t = String(s == null ? '' : s).replace(/[\r\n]+/g, ' ')
    .replace(/^[\s"'“”‘’«»\-–—•*\d.)]+|[\s"'“”‘’«»]+$/g, '').replace(/\s{2,}/g, ' ').trim();
  if (!t || t.length > MAX_SUGESTAO || !/[\p{L}]/u.test(t)) return '';
  if (VOZ_DO_ASSISTENTE.test(t) || VAZIO.test(t)) return '';
  return t;
}

/* A saída do `--output-format json` é UM objeto com o texto do modelo em `result`. O texto deve
   ser {"sugestoes":[…]}; se vier uma lista solta ou o JSON dentro de cerca de código, também
   vale. Qualquer outra coisa (erro, limite, texto livre) devolve []. */
function interpretarSaida(out) {
  let envelope;
  try { envelope = JSON.parse(String(out || '').trim()); } catch { return []; }
  if (!envelope || typeof envelope !== 'object' || envelope.is_error === true
    || (envelope.subtype && envelope.subtype !== 'success') || typeof envelope.result !== 'string') return [];
  const txt = envelope.result.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let dados;
  try { dados = JSON.parse(txt); }
  catch {
    const m = /\{[\s\S]*\}|\[[\s\S]*\]/.exec(txt);
    if (!m) return [];
    try { dados = JSON.parse(m[0]); } catch { return []; }
  }
  const lista = Array.isArray(dados) ? dados : (dados && Array.isArray(dados.sugestoes) ? dados.sugestoes : []);
  const vistas = new Set();
  const saida = [];
  for (const item of lista) {
    const t = limparSugestao(typeof item === 'string' ? item : item && (item.texto || item.text));
    const chave = t.toLowerCase();
    if (!t || vistas.has(chave)) continue;
    vistas.add(chave); saida.push(t);
    if (saida.length >= MAX_SUGESTOES) break;
  }
  return saida;
}

function validarEntrada(d) {
  if (!d || typeof d !== 'object') return 'pedido inválido';
  if (typeof d.paneId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(d.paneId)) return 'chat inválido';
  if (d.pedido != null && typeof d.pedido !== 'string') return 'pedido inválido';
  if (typeof d.resposta !== 'string' || !d.resposta.trim()) return 'sem resposta';
  if (d.resposta.length > 512000 || (d.pedido || '').length > 512000) return 'grande demais';
  return '';
}

module.exports = { montarPedido, semBlocosVisuais, argsDaSugestao, interpretarSaida, limparSugestao, validarEntrada,
  SISTEMA, MAX_TOTAL, MAX_SUGESTOES, MAX_SUGESTAO, PRAZO_MS };
