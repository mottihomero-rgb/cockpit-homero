'use strict';
/* Caminho de REDE nunca é lido nem passado ao git pelo debate, pela revisão de código e pelo
   concurso (cockpit-debate.js, cockpit-review.js, concurso.js). É a mesma regra do
   abrir-seguro.js da versão de origem, só a parte que esses três usam, sem o resto daquele
   arquivo: \\servidor\…, //servidor/…, \\?\… e \??\… (aspas na frente também), file://… e o
   fluxo alternativo do NTFS (C:\a.exe:b.pdf). Regra pura: não toca no disco. */
const PARECE_WINDOWS = /^[A-Za-z]:[\\/]/;
const ehRedeUNC = (p) => /^\s*"*(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(String(p == null ? '' : p));

function ehCaminhoDeRede(caminho, ctx) {
  const win = ctx && typeof ctx.windows === 'boolean' ? ctx.windows : process.platform === 'win32';
  const s = String(caminho == null ? '' : caminho).trim();
  if (ehRedeUNC(s)) return true;
  if (/^file:/i.test(s)) return true;
  const sa = s.replace(/^"+/, '');
  if (PARECE_WINDOWS.test(sa)) return sa.indexOf(':', 2) >= 0;
  if (!win) return false;
  if (/^[a-z][a-z0-9+-]+:/i.test(sa)) return false;
  return sa.indexOf(':', 2) >= 0;
}

const RECADO_REDE_ARQUIVO = 'Caminho de rede: o Cockpit não abre daqui.';

module.exports = { ehCaminhoDeRede, RECADO_REDE_ARQUIVO };
