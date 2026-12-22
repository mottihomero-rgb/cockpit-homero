'use strict';
/* O que vai para registro em disco (cockpit.log, motores.log, o do time e o do robô) passa por aqui
   (22/12): senha, chave e token viram *** e o arquivo não cresce sem fim.
   Só texto e um renomear. Este arquivo vai junto para a pasta de cada robô (rotinas-cockpit.js). */
const fs = require('fs');

const X = '***';
const TETO = 2 * 1024 * 1024;

/* passou do teto: vira .1 (o .1 anterior sai) e o próximo começa vazio. Só olha o tamanho, não lê. */
function girar(arquivo, teto = TETO) {
  try { if (fs.statSync(arquivo).size >= teto) fs.renameSync(arquivo, arquivo + '.1'); } catch {}
}

// nomes que dizem "o que vem junto é segredo"
const NOME = '(?:senha|password|passwd|passphrase|(?<![a-z])pwd|(?<![a-z])pw(?![a-z])|secret|segredo|token|api[_-]?key|'
  + 'private[_-]?key|access[_-]?key|authorization|credential|cookie|(?<![a-z])pass(?![a-z])|chave[_-]?(?:api|secreta|privada))';
const CAMPO = '(?:senha|password|passwd|passphrase|(?<![a-z])pwd|(?<![a-z])pass(?![a-z])|secret|token|api[_-]?key)';
const RE_CAMPO = new RegExp(CAMPO, 'i');

// chaves e tokens que se reconhecem sozinhos, sem nome do lado
const SOLTOS = [
  /\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, /\bAIza[A-Za-z0-9_-]{30,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bya29\.[\w-]{20,}/g,
  /\beyJ[\w-]{6,}\.eyJ[\w-]{6,}\.[\w-]{6,}/g, /\bEAA[A-Za-z0-9]{40,}/g,
  /\b(?:sbp|sb_secret|whsec|vcp|shpat)_[A-Za-z0-9_-]{20,}/g, /\b(?:npm|hf)_[A-Za-z0-9]{30,}/g,
  /\bre_(?=[A-Za-z0-9_]*\d)[A-Za-z0-9_]{24,}/g, /\$aact_[\w=:-]{20,}/g, /\b\d{8,11}:AA[\w-]{30,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];

/* nome=valor, "nome": "valor", nome: valor. Grupos: nome, aspa do nome, separador, aspa do valor, valor entre aspas,
   fecho e valor solto */
const ATRIB = new RegExp('(?<![\\w.-])(-{0,2}[\\w.-]*' + NOME + '[\\w.-]*)(\\\\?["\'])?([ \\t]*(?:=>|=|:)[ \\t]*)'
  + '(?:(\\\\?["\'`])((?:(?!\\4)[^\\n])*)(\\4|(?=\\n)|$)|([^\\s"\'`&;,|<>(){}\\[\\]]+))', 'gi');
// o nome fala de ONDE está ou de QUANTO é, não do segredo em si
const NAO_E_SEGREDO = /(?:tokens|file|path|dir|arquivo|pasta|url|uri|name|nome|type|tipo|len|length|count|max|min|limit|ttl|env|expir\w*|policy|field|campo|regex|pattern)$/i;
function trocaAtrib(tudo, nome, q1, sep, q, dentro, fecha, solto, pos, texto) {
  const v = q ? dentro : solto;
  const n = nome.replace(/^-+/, '');
  if (!v || /^(PWD|OLDPWD)$/.test(n) || NAO_E_SEGREDO.test(n)) return tudo;
  if (/^(?:\*+$|\$\{?\(?[A-Za-z_]|%\w+%$|[<=]|(?:true|false|null|none|undefined|nil)$)/i.test(v)) return tudo;
  if (!q) {
    if (/^(?:process\.env|os\.environ|import\.meta|env\.)/.test(v) || /^[([]/.test(texto.slice(pos + tudo.length))) return tudo;   // código, não valor
    if (/^(?:~|\.{1,2})?\/.*(?:\/|\.\w{1,5}$)/.test(v)) return tudo;                                                        // caminho de arquivo
    // "senha: obrigatória" é texto comum: sem aspas e depois de ":", só vale o que tem cara de segredo
    if (sep.trim() === ':' && !q1 && (/\.\w{1,4}$/.test(n) || texto.slice(pos - 2, pos) === '//'
      || v.length < 4 || (v.length < 20 && !/\d|[^\p{L}\p{N}.!?]/u.test(v)))) return tudo;
  }
  return nome + (q1 || '') + sep + (q ? q + X + fecha : X);
}

// um texto entre aspas que fala em senha (o seletor do campo), e o valor digitado nele
const campoEntreAspas = (n) => '(["\'`])(?:(?!\\' + n + ')[^\\n]){0,80}?' + CAMPO + '(?:(?!\\' + n + ')[^\\n]){0,80}\\' + n;
const valorEntreAspas = (n) => '(["\'`])((?:(?!\\' + n + ')[^\\n])*)\\' + n;
const DIGITAR = '(?:fill|type|pressSequentially|press_sequentially|send_keys|sendKeys|insertText)';
const PREENCHER = [
  // fill('#senha', 'x')
  new RegExp('(' + DIGITAR + '\\s*\\(\\s*' + campoEntreAspas(2) + '\\s*,\\s*)' + valorEntreAspas(3), 'gi'),
  // locator('#senha').fill('x'), el.value = 'x'
  new RegExp('(' + campoEntreAspas(2) + '[^\\n;]{0,60}?(?:\\.' + DIGITAR + '\\s*\\(|\\.value\\s*=)\\s*)' + valorEntreAspas(3), 'gi'),
  // fill '#senha' 'x' (linha de comando)
  new RegExp('(\\b(?:fill|type)\\s+' + campoEntreAspas(2) + '\\s+)' + valorEntreAspas(3), 'gi'),
];

/* "-p" só é senha em alguns programas: olha cada pedaço do comando separado, para não mexer no mkdir -p */
function menosP(t) {
  return t.split(/(\n|;|&&|\|\|?)/).map((s) => {
    const sshpass = /(?:^|[\s/])sshpass\s/.test(s);
    const banco = /(?:^|[\s/])(?:mysql|mysqldump|mariadb|mongosh?|sqlcmd|smbclient)\s/.test(s);
    const entra = /\blogin\b|\s-u[ \t]+\S/.test(s) && !/(?:^|\s)(?:mkdir|cp|rsync|scp|ssh|lsof|grep|claude|ps|tmux|run|git)\s/.test(s);
    if (!sshpass && !banco && !entra) return s;
    let feito = false;
    return s.replace(banco ? /(\s-p[ \t]*)("[^"]*"|'[^']*'|[^\s"'-][^\s"']*)/g : /(\s-p[ \t]+)("[^"]*"|'[^']*'|[^\s"']+)/g, (tudo, antes, v) => {
      if (sshpass ? feito : /^["']?(?:[-$/~.]|\d+(?::\d+)*["']?$)/.test(v)) return tudo;   // porta e pasta ficam
      feito = true; return antes + X;
    });
  }).join('');
}

function mascarar(texto) {
  let t = String(texto == null ? '' : texto);
  if (t.length > 20000) t = t.slice(0, 20000) + '…';
  for (const re of SOLTOS) t = t.replace(re, X);
  t = t.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]*:)[^\s/@'"$]+@/gi, '$1' + X + '@');   // https://usuario:senha@
  // cabeçalhos: o valor inteiro, inclusive o "Bearer" ou "Basic" na frente
  t = t.replace(/\b((?:proxy-)?authorization[ \t]*:[ \t]*(?:(?:bearer|basic|token|apikey|bot)[ \t]+)?)(?!\$|\*)(?=[^\s'"]*[\d._~+/=-])[^\s'"]{6,}/gi, '$1' + X);
  t = t.replace(/\b((?:set-)?cookie[ \t]*:[ \t]*)(?!\$)[^'"\n]*=[^'"\n]*/gi, '$1' + X);
  t = t.replace(/\b(bearer[ \t]+)(?=[A-Za-z0-9._~+/=-]*[\d._~+/=]|[A-Za-z0-9-]{20})[A-Za-z0-9._~+/=-]{8,}/gi, '$1' + X);
  for (const re of PREENCHER) t = t.replace(re, (tudo, antes, _a, aspa, v) => (v && v !== X ? antes + aspa + X + aspa : tudo));
  t = t.replace(ATRIB, trocaAtrib);
  // --password x (com "=" já caiu na regra de cima)
  t = t.replace(/(?<![\w-])(--(?:password|passwd|senha|passphrase|token|secret|api-?key|client-secret|access-token|auth-token|pass)(?![\w-])[ \t]+)("[^"\n]*"|'[^'\n]*'|(?![-$*])[^\s"';|&]+)/gi, '$1' + X);
  t = t.replace(/(\s(?:-u|--user)(?:[ \t]+|=)["']?[^\s:"']+:)(?!\$|\d+\b)[^\s"']+/g, '$1' + X);   // curl -u nome:senha
  // echo senha | sudo -S   e   ... | docker login --password-stdin
  t = t.replace(/\b((?:echo|printf)(?:[ \t]+-\w+|[ \t]+'%s[^']*')?[ \t]+)("[^"\n]*"|'[^'\n]*'|[^\s|"'$-][^\s|"']*)(?=[^\n|]*\|[ \t]*(?:sudo[ \t]+(?:-\w+[ \t]+)*-\w*S|[^\n|]*--password-stdin))/g, '$1' + X);
  return menosP(t);
}

// entrada de ferramenta sem comando (o preenchimento do navegador): o texto digitado num campo de senha sai
function limpar(v, fundo = 0) {
  if (!v || typeof v !== 'object' || fundo > 4) return v;
  if (Array.isArray(v)) return v.map((x) => limpar(x, fundo + 1));
  const deSenha = ['element', 'name', 'label', 'selector', 'target', 'field', 'id', 'ref', 'placeholder'].some((k) => typeof v[k] === 'string' && RE_CAMPO.test(v[k]));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deSenha && /^(text|value)$/.test(k) && typeof x !== 'object' ? X : limpar(x, fundo + 1)]));
}

/* Pedido de ferramenta no registro: só o começo, já mascarado. Mascara ANTES de cortar, senão a senha
   cortada ao meio passaria. */
function resumoDoPedido(entrada, teto = 120) {
  if (!entrada) return '';
  const v = entrada.command || entrada.file_path || entrada.pattern || entrada.query || entrada.url || entrada.description || entrada.skill || entrada.notebook_path;
  let t;
  try { t = v ? String(v) : JSON.stringify(limpar(entrada)); } catch { return ''; }
  t = mascarar(t).replace(/\s+/g, ' ').trim();
  return t.length > teto ? t.slice(0, teto) + '…' : t;
}

module.exports = { mascarar, resumoDoPedido, girar, TETO };
