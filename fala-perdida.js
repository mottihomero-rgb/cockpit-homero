/* 22/12: a mensagem escrita num Claude que estava morrendo não chegava a ninguém: ele religava na mesma conversa e
   seguia sem ela. Quem diz se ela chegou é a conversa gravada, que é tudo o que o Claude novo lembra: a que não está
   lá vai na frente da próxima fala. Ao reabrir a conversa, cada uma volta a ser um balão (separar). */
'use strict';

const ABRE = 'A conexão caiu logo depois que mandei a mensagem abaixo, e ela pode não ter chegado a você:\n\n';
const FECHA = '\n\n--- e agora ---\n\n';
const FOLGA_MS = 5000;   // a do "Entra" que sobra no fim da resposta: o Claude abre outra resposta para ela na hora

const blocos = (c) => (Array.isArray(c) ? c.filter(Boolean) : [{ type: 'text', text: String(c || '') }]);
const textoDe = (c) => blocos(c).filter((b) => b.type === 'text').map((b) => b.text || '').join('\n').trim();

/* st = o Claude daquele chat. A fala normal só sai com ele parado, então começa a lista de novo.
   de = o tamanho da conversa gravada nesta hora: se ela chegar, está daí para a frente. */
function mandou(st, content, meio, de = 0) {
  const f = { content, em: Date.now(), meio: !!meio, de };
  st.falas = meio ? [...(st.falas || []), f] : [f];
}
// começou a responder: a normal chegou. A do "Entra" ele só pega entre um passo e outro
function respondendo(st) { st.falas = (st.falas || []).filter((f) => f.meio && !f.fim); }
function terminou(st) { st.falas = (st.falas || []).filter((f) => f.meio).map((f) => ({ ...f, fim: f.fim || Date.now() })); }
function semResposta(st) { return (st.falas || []).filter((f) => !f.fim || Date.now() - f.fim < FOLGA_MS); }

/* A mensagem do "Entra" (no meio do trabalho) o Claude Code grava como anexo da resposta em andamento, e não como
   fala dele. Reabrindo a conversa, ela sumia: 49 em 12 dias, em 14 conversas. O recado que outra sessão do Claude
   manda vem igual, com a origem: esse não é fala dele. */
function linhaComoFala(d) {
  const a = d.type === 'attachment' && d.attachment;
  return a && a.type === 'queued_command' && a.commandMode === 'prompt' && !a.isMeta && !a.origin ? { ...d, type: 'user', message: { role: 'user', content: a.prompt } } : d;
}
/* gravado = a conversa desde que a fala saiu; null = sem como conferir (chat da VPS, arquivo que não está lá): aí só a normal conta.
   Só fala dele vale: resultado de ferramenta também é "user", e um "para" ou "ok" está dentro de qualquer um. */
function faltou(f, gravado) {
  const t = textoDe(f.content);
  if (gravado === null || !t) return !f.meio;
  return !gravado.split('\n').some((l) => {
    let d; try { d = linhaComoFala(JSON.parse(l)); } catch { return false; }
    return d.type === 'user' && !d.isMeta && textoDe(d.message && d.message.content).includes(t)
      && !(Date.parse(d.timestamp) < f.em - 2000);   // o mesmo "ok" de ontem não vale
  });
}

function juntar(faltam, content) {
  if (!faltam.length) return content;
  const figuras = (c) => blocos(c).filter((b) => b.type !== 'text');
  return [{ type: 'text', text: ABRE + [...faltam.map((f) => f.content), content].map(textoDe).join(FECHA) },
    ...faltam.flatMap((f) => figuras(f.content)), ...figuras(content)];
}
function separar(t) {
  if (!String(t).startsWith(ABRE)) return [t];
  return t.split(FECHA).map((x) => { while (x.startsWith(ABRE)) x = x.slice(ABRE.length); return x.trim(); }).filter(Boolean);
}

module.exports = { mandou, respondendo, terminou, semResposta, faltou, juntar, separar, textoDe, linhaComoFala };
