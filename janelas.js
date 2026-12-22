'use strict';
/* Janelas extras (Dock › Nova janela, ou chat e aba arrastados para fora): o que delas fica no disco (janelas.json)
   e o que uma janela mudou nas preferências. Só regra: quem lê, grava e abre janela é o main.js. */

const temChat = (j) => (Array.isArray(j.abas) ? j.abas : []).some((a) => a && Array.isArray(a.chats) && a.chats.length);

// o que voltou do disco: só janela com conversa dentro, uma por número
function ler(txt) {
  let lista = [];
  try { lista = JSON.parse(txt); } catch { return []; }
  const vistas = new Set();
  return (Array.isArray(lista) ? lista : []).filter((j) => {
    if (!j || !Number.isInteger(j.n) || j.n < 2 || vistas.has(j.n) || !temChat(j)) return false;
    vistas.add(j.n);
    return true;
  });
}
// o texto digitado que viaja na mudança de janela não vai para o disco (o rascunho tem o lugar dele)
const texto = (lista) => JSON.stringify(lista.filter(temChat), (k, v) => (k === 'rascunho' ? undefined : v));

// a barra de cima da janela aparece em alguma tela? (o monitor de antes pode não estar mais ligado)
function cabe(l, telas) {
  if (!l || ![l.x, l.y, l.width, l.height].every(Number.isFinite)) return false;
  return telas.some((t) => Math.min(l.x + l.width, t.x + t.width) - Math.max(l.x, t.x) >= 200 && l.y >= t.y - 1 && l.y <= t.y + t.height - 80);
}

/* ---------- preferências ----------
   Cada janela trabalha com a própria cópia do config. `retrato` guarda essa cópia (chave → texto) e `mudou` diz o
   que é diferente entre duas, para gravar e avisar só isso, sem levar valor velho por cima do novo. */
const SO_DA_JANELA = ['abas', 'abaAberta', 'panes', 'grupos', 'foco'];
function retrato(cfg, fora = []) {
  const r = new Map();
  for (const [k, v] of Object.entries(cfg || {})) {
    const t = SO_DA_JANELA.includes(k) || fora.includes(k) ? undefined : JSON.stringify(v);
    if (t !== undefined) r.set(k, t);
  }
  return r;
}
function mudou(antes, agora) {
  const poe = {}, tira = [];
  for (const [k, t] of agora) if (antes.get(k) !== t) poe[k] = JSON.parse(t);
  for (const k of antes.keys()) if (!agora.has(k)) tira.push(k);
  return Object.keys(poe).length || tira.length ? { poe, tira } : null;
}
// a mudança m vista por outro retrato
function juntar(antes, m) {
  const r = new Map(antes);
  for (const [k, v] of Object.entries(m.poe)) r.set(k, JSON.stringify(v));
  for (const k of m.tira) r.delete(k);
  return r;
}

module.exports = { ler, texto, cabe, retrato, mudou, juntar };
