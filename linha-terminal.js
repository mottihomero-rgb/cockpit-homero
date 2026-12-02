'use strict';
/* Linha de terminal no Windows (PowerShell) — 21/10/2026.
   No Mac a linha do terminal embutido e do "Continuar no Terminal" é do /bin/sh, montada onde
   sempre foi (aspas simples, `;`, `&&`) — este arquivo NÃO mexe nela. No Windows o terminal é o
   PowerShell (o pwsh, se existir; senão o powershell.exe 5.1, que todo Windows tem), e a sintaxe
   é outra:
     - texto literal vai entre aspas simples, e a aspa simples de dentro é dobrada. O PowerShell
       também trata as aspas tipográficas ‘ ’ ‚ ‛ como aspa simples: dobradas do mesmo jeito
       ("d’Ávila" chega inteiro);
     - programa entre aspas precisa do `&` na frente: `& 'C:\Users\João\.local\bin\claude.exe' …`;
     - comandos em sequência vão separados por `;` (o 5.1 não conhece `&&`).
   O ponto difícil é o argumento que vai para programa NATIVO (claude.exe, codex.cmd, ssh.exe):
   o PowerShell monta a linha de comando do Windows e, no modo antigo ("Legacy", o único do 5.1),
   não protege a aspa dupla de dentro — um JSON como {"a":1} chegava como {a:1}. Por isso a linha
   liga sempre o modo Legacy (o pwsh 7.3+ obedece a $PSNativeCommandArgumentPassing; o 5.1 ignora
   a variável) e cada argumento que precisa de aspas já vai PRONTO, do jeito que o programa do
   Windows lê (regra do CRT da Microsoft desde 2008, a mesma do Rust, do Zig/Bun e do node:
   dentro de aspas, "" é uma aspa literal; barras antes de aspa dobram). Por que "" e não \":
   o Legacy conta TODAS as aspas e, se acha espaço depois de um número par delas, embrulha o
   argumento em aspas de novo — com \" o JSON {"serverName":"x y"} se partia em dois (visto no
   CI windows-latest, 21/10). Com "" a conta fica sempre ímpar dentro do argumento e ele passa
   cru; de quebra o cmd.exe (programa .cmd do npm) vê as aspas em pares e não lê & | < > ^ ali.
   Argumento vazio vira "" (o 5.1 sumia com ele).
   Limite conhecido: num .cmd (instalação pelo npm) o cmd.exe ainda expande %VARIAVEL% que exista.

   Sem require do Electron nem do plataforma.js: puro, roda em qualquer sistema (os testes do Mac
   conferem a montagem; os do Windows rodam a linha no PowerShell de verdade). */

const ASPA_SIMPLES_PS = /['\u2018\u2019\u201A\u201B]/g;

/* 'texto' literal do PowerShell: nada dentro é expandido ($, `, aspas duplas, ;). */
function literalPs(s) {
  return "'" + String(s == null ? '' : s).replace(ASPA_SIMPLES_PS, '$&$&') + "'";
}

/* O argumento do jeito que o programa do Windows lê (CRT). Só letra, número e . _ / \ : @ + -
   sai cru; o resto vai entre aspas duplas, aspa de dentro vira "" e as barras dobram antes de
   aspa e no fim. Também protege o que o cmd.exe interpreta fora de aspas (& | < > ^ ( ) etc.). */
function argNativo(s, { sempreAspas = false } = {}) {
  const t = String(s == null ? '' : s);
  if (!sempreAspas && t && /^[A-Za-z0-9._/\\:@+-]+$/.test(t)) return t;
  let r = '"', barras = 0;
  for (const ch of t) {
    if (ch === '\\') { barras++; continue; }
    if (ch === '"') { r += '\\'.repeat(barras * 2) + '""'; barras = 0; continue; }
    r += '\\'.repeat(barras) + ch; barras = 0;
  }
  return r + '\\'.repeat(barras * 2) + '"';
}

/* A linha que o cmd.exe roda para um .cmd/.bat (`cmd.exe /d /s /c "<linha>"`, com
   windowsVerbatimArguments): programa e argumentos SEMPRE entre aspas (o cmd.exe não lê & | < > ^
   dentro delas) e o todo embrulhado num par de aspas que o /s tira. Fonte única (22/10/2026): o
   spawnBin, o "Testar conector" (mcp-diagnostico.js) e a Caixa de revisão (main.js) tinham cada um
   a sua cópia, e as duas últimas não dobravam a barra do fim — "C:\Users\João\Documentos\"
   virava uma aspa literal e engolia o argumento seguinte. Limite que continua: o cmd.exe corta a
   linha na 1ª quebra (\n/\r) e expande %VARIAVEL% — por isso o spawnBin abre o shim do npm direto. */
function linhaCmd(bin, args) {
  return '"' + [bin, ...(args || [])].map((a) => argNativo(a, { sempreAspas: true })).join(' ') + '"';
}

/* Um comando: argv[0] é o programa (caminho ou nome), o resto são os argumentos. */
function comandoPs(argv) {
  const lista = Array.isArray(argv) ? argv : [];
  if (!lista.length) return '';
  const [bin, ...args] = lista;
  return '& ' + literalPs(bin) + args.map((a) => ' ' + literalPs(argNativo(a))).join('');
}

/* Comandos em sequência (o segundo roda mesmo se o primeiro falhar, igual ao ` ; ` do sh). */
function emSequencia(linhas) { return (linhas || []).filter(Boolean).join('; '); }

const NOME_VARIAVEL = /^[A-Za-z_][A-Za-z0-9_]*$/;
/* Tira variáveis do ambiente deste terminal e põe outras (só os NOMES vêm de fora; o valor vai literal). */
function ambientePs(tirar, por) {
  const out = [];
  for (const k of tirar || []) if (NOME_VARIAVEL.test(k)) out.push('Remove-Item -LiteralPath ' + literalPs('Env:' + k) + ' -ErrorAction SilentlyContinue');
  for (const [k, v] of Object.entries(por || {})) if (NOME_VARIAVEL.test(k)) out.push('$env:' + k + ' = ' + literalPs(v));
  return out;
}

/* O começo de toda linha: UTF-8 na tela e no teclado (acento não vira "?"), e o modo Legacy de
   passar argumento para programa nativo (ver o topo). */
const PRELUDIO = [
  "try { $u = New-Object System.Text.UTF8Encoding $false; [Console]::OutputEncoding = $u; [Console]::InputEncoding = $u; $OutputEncoding = $u } catch {}",
  "$PSNativeCommandArgumentPassing = 'Legacy'",
].join('\n');

/* O roteiro inteiro que o PowerShell roda: prelúdio, a pasta (Set-Location literal) e a linha.
   interativo = o PowerShell fica aberto depois (terminal "de verdade"); sem ele, sai com o código
   do último programa. */
function scriptPs({ linha = '', pasta = '', titulo = '', interativo = false } = {}) {
  const partes = [PRELUDIO];
  if (titulo) partes.push('try { $Host.UI.RawUI.WindowTitle = ' + literalPs(titulo) + ' } catch {}');
  if (pasta) partes.push('Set-Location -LiteralPath ' + literalPs(pasta));
  if (linha) partes.push(linha);
  if (!interativo) partes.push('if ($LASTEXITCODE -is [int]) { exit $LASTEXITCODE }');
  return partes.join('\n');
}

/* -EncodedCommand: o roteiro em UTF-16LE e base64. Nada do roteiro passa pela linha de comando
   do Windows (nem aspas, nem acento, nem ;), então não há segunda camada de aspas. */
function codificar(script) { return Buffer.from(String(script), 'utf16le').toString('base64'); }

function argsPs(script, { interativo = false } = {}) {
  return ['-NoLogo', ...(interativo ? ['-NoExit'] : ['-NoProfile']), '-ExecutionPolicy', 'Bypass', '-EncodedCommand', codificar(script)];
}

module.exports = { literalPs, argNativo, linhaCmd, comandoPs, emSequencia, ambientePs, scriptPs, codificar, argsPs, PRELUDIO };
