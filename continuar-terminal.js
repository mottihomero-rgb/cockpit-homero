'use strict';
/* ======================= leva 11 (4): Continuar no Terminal (15/10) =======================
   O controle da tela (o Claude mexendo no mouse e no teclado) não funciona dentro do Cockpit,
   só no Terminal. Este arquivo monta o comando que abre o Terminal.app NA PASTA do chat e
   retoma A MESMA conversa:
     - Claude: claude --resume <id> --model <o do chat> e o mesmo modo ("sem pedir permissão"
       vira --dangerously-skip-permissions; a trava global continua valendo, ela é um hook);
     - Codex:  codex resume <id> -m <o do chat>. No Terminal a trava de segurança NÃO alcança o
       Codex (quem para o perigoso nele é o Cockpit), então ele nunca vai sem pedir permissão:
       "sem pedir permissão" e "revisado" viram o Auto (pasta liberada, pergunta o arriscado).
   Chat que ainda não conversou: abre só "claude" (ou "codex") na pasta.

   Como sai: osascript com o roteiro FIXO abaixo e a linha do shell como ARGUMENTO (on run argv),
   igual ao aviso do iMessage. Nada do caminho entra no AppleScript. Na linha do shell cada
   pedaço vai entre aspas simples (a aspa simples de dentro vira '\''), então pasta com espaço,
   acento, aspas, $, ` ou ; ("~/Projetos/1. Clientes/Pedro Quadrado") chega inteira e nada roda
   além do comando montado aqui.

   Sem require('electron'): o main injeta o executor (ou o simulado do teste).

   Windows (21/10/2026): o mesmo comando abre no Windows Terminal (wt.exe) com o PowerShell — ou,
   sem o wt, numa janela do PowerShell. A linha é a do PowerShell (linha-terminal.js: & 'programa'
   'arg', aspas simples dobradas, JSON íntegro) e a pasta vai por Set-Location literal; as mesmas
   regras de cima (Codex nunca sem pedir permissão, conectores da aba, settings sem bypass).
   Quem escolhe é dep.windows (padrão: o sistema em que roda); os testes do Mac conferem os dois. */

const pathPadrao = require('path');
const linhaTerminal = require('./linha-terminal');

const ROTEIRO = [
  'on run argv',
  'set linha to item 1 of argv',
  'tell application "Terminal"',
  'activate',
  'do script linha',
  'end tell',
  'end run',
];
const MOTORES = new Set(['claude', 'codex']);
const RE_SESSAO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// claude-opus-5-5, claude-sonnet-5[1m], gpt-6-astra, o3 … nada de espaço, aspas ou $
const RE_MODELO = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
const RE_WORKTREE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MODO_CLAUDE = { manual: 'manual', 'auto-edit': 'acceptEdits', plan: 'plan', auto: 'auto' };
const ESFORCO_CLAUDE = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const ESFORCO_CODEX = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
// Codex no Terminal: [sandbox, quando pergunta]
const MODO_CODEX = {
  plan: ['read-only', 'on-request'],
  manual: ['workspace-write', 'untrusted'],
  'auto-edit': ['workspace-write', 'on-request'],
  auto: ['workspace-write', 'on-request'],
  revisado: ['workspace-write', 'on-request'],
  writes: ['read-only', 'on-request'],   // leva 12 (11): lê livre, pede para escrever
  bypass: ['workspace-write', 'on-request'],   // sem a trava no Terminal: nunca "sem pedir"
};

// auditoria leva 12 (5): o "Pede para escrever" vai igual ao Terminal (o main junta os -c dos conectores)
const NOTA_WRITES = 'No Terminal o Codex segue no "Pede para escrever": lê livre e pergunta antes de escrever arquivo, rodar comando ou usar conector para mudar algo.';
const NOTA_WRITES_SEM_CONECTORES = 'No Terminal o Codex segue no "Pede para escrever" para arquivos e comandos. Este Codex é antigo e não sabe fazer os conectores pedirem: lá eles agem sem perguntar.';

/* aspas de shell: só o que é letra, número e . _ / : = @ % + , - sai cru; o resto vai entre
   aspas simples. Texto vazio vira '' (um argumento vazio, não some). */
function aspas(s) {
  const t = String(s == null ? '' : s);
  if (t && /^[A-Za-z0-9._/:=@%+,-]+$/.test(t)) return t;
  return "'" + t.replace(/'/g, "'\\''") + "'";
}

/* O comando da IA (sem o cd). Devolve { argv, nota } ou { erro }. */
function comandoDaIA(o) {
  const p = o || {};
  const engine = String(p.engine || '');
  if (!MOTORES.has(engine)) return { erro: 'Só o Claude e o Codex continuam no Terminal.' };
  const sessao = p.sessaoId ? String(p.sessaoId) : '';
  if (sessao && !RE_SESSAO.test(sessao)) return { erro: 'O número desta conversa não parece válido.' };
  const modelo = p.model ? String(p.model) : '';
  if (modelo && !RE_MODELO.test(modelo)) return { erro: 'O nome do modelo deste chat não parece válido.' };
  const modo = String(p.approval || 'bypass');
  const esforco = p.effort ? String(p.effort) : '';
  if (engine === 'claude') {
    const argv = ['claude'];
    if (sessao) argv.push('--resume', sessao);
    if (modelo) argv.push('--model', modelo);
    if (modo === 'bypass') argv.push('--dangerously-skip-permissions');
    else argv.push('--permission-mode', MODO_CLAUDE[modo] || 'manual');
    if (ESFORCO_CLAUDE.has(esforco)) argv.push('--effort', esforco);
    return { argv, nota: '' };
  }
  const argv = sessao ? ['codex', 'resume', sessao] : ['codex'];
  if (modelo) argv.push('-m', modelo);
  const [sandbox, pergunta] = MODO_CODEX[modo] || MODO_CODEX.auto;
  argv.push('-s', sandbox, '-a', pergunta);
  if (ESFORCO_CODEX.has(esforco)) argv.push('-c', 'model_reasoning_effort="' + esforco + '"');
  const nota = (modo === 'bypass' || modo === 'revisado')
    ? 'No Terminal o Codex vai no Auto: lá a trava de segurança não alcança ele, então ele pergunta o que for arriscado.'
    : modo === 'writes' ? NOTA_WRITES   // auditoria leva 12 (5)
    : '';
  return { argv, nota };
}

/* A pasta onde a conversa mora. Claude num worktree (leva 10.5) trabalha em
   .claude/worktrees/<nome>: é lá que o --resume acha a conversa. */
function pastaDoComando(cwd, engine, worktree, path = pathPadrao) {
  const base = String(cwd || '');
  if (engine === 'claude' && worktree && RE_WORKTREE.test(String(worktree))) return path.join(base, '.claude', 'worktrees', String(worktree));
  return base;
}

/* Confere o pedido que vem da tela e devolve { linha, pasta, argv, nota } ou { erro }.
   dep.ehPasta(c) diz se a pasta existe neste Mac; dep.ehRemoto(c) se é da VPS. */
function montar(pedido, dep = {}) {
  const p = pedido || {};
  const windows = dep.windows === undefined ? process.platform === 'win32' : !!dep.windows;
  const path = dep.path || (windows ? pathPadrao.win32 : pathPadrao);
  const cwd = typeof p.cwd === 'string' ? p.cwd : '';
  if (dep.ehRemoto && dep.ehRemoto(cwd)) return { erro: 'Chat do remoto não abre no Terminal do Mac.' };
  if (!cwd || !path.isAbsolute(cwd) || cwd.length > 1024 || /[\u0000-\u001f\u007f]/.test(cwd)) return { erro: 'A pasta deste chat não é uma pasta deste Mac.' };
  const ia = comandoDaIA(p);
  if (ia.erro) return ia;
  /* auditoria leva 11: o que o motor do Cockpit leva e o Terminal perdia — os conectores que a aba
     desligou (Claude: --settings com deniedMcpServers; Codex: -c mcp_servers.X.enabled=false) e,
     no Claude fora do "sem pedir permissão", o settings SEM o defaultMode de bypass (sem ele o
     settings.json do dono passava por cima do --permission-mode e o Manual virava "sem pedir").
     O main monta (dep.extras); aqui só entram texto e lista, cada pedaço com aspas na linha. */
  if (typeof dep.extras === 'function') {
    const extra = dep.extras({ engine: p.engine, modo: String(p.approval || 'bypass') }) || [];
    if (!Array.isArray(extra) || extra.some((x) => typeof x !== 'string' || /[\u0000-\u001f\u007f]/.test(x))) return { erro: 'Não consegui montar os ajustes deste chat para o Terminal.' };
    ia.argv.push(...extra);
  }
  let pasta = pastaDoComando(path.resolve(cwd), p.engine, p.worktree, path);
  if (dep.ehPasta && !dep.ehPasta(pasta)) {
    if (pasta !== path.resolve(cwd) && dep.ehPasta(path.resolve(cwd))) pasta = path.resolve(cwd);
    else return { erro: 'A pasta deste chat não existe mais: ' + cwd };
  }
  if (windows) {
    /* o programa vai pelo caminho achado aqui (o Windows Terminal pode já estar aberto com outro
       PATH); sem achar, vai o nome e o PowerShell procura */
    const bin = typeof dep.acharBin === 'function' ? (dep.acharBin(ia.argv[0]) || ia.argv[0]) : ia.argv[0];
    const linha = linhaTerminal.comandoPs([bin, ...ia.argv.slice(1)]);
    return { linha, pasta, argv: ia.argv, nota: ia.nota, windows: true };
  }
  const linha = 'cd ' + aspas(pasta) + ' && ' + ia.argv.map(aspas).join(' ');
  return { linha, pasta, argv: ia.argv, nota: ia.nota };
}

/* osascript -e … -- linha. O "--" fecha as opções: nada da linha vira opção do osascript. */
function argsOsascript(linha) {
  const a = [];
  for (const l of ROTEIRO) a.push('-e', l);
  a.push('--', String(linha));
  return a;
}

/* Windows: o programa e os argumentos que abrem a janela. Com o Windows Terminal (wt.exe): uma
   janela nova, aba com o título, na pasta (-d só quando a pasta não tem ';', que o wt lê como
   separador de comandos dele) e o PowerShell rodando o roteiro codificado (-EncodedCommand: nada
   do caminho ou do JSON passa pela linha do wt). Sem wt: o PowerShell numa janela própria. */
function abrirNoWindows(m, dep = {}) {
  const ps = dep.powershell || 'powershell.exe';
  const titulo = 'Cockpit — ' + String(m.argv && m.argv[0] || 'IA') + ' em ' + String(m.pasta || '').split(/[\\/]/).filter(Boolean).pop();
  const script = linhaTerminal.scriptPs({ linha: m.linha, pasta: m.pasta, titulo, interativo: true });
  const argsPs = linhaTerminal.argsPs(script, { interativo: true });
  if (dep.wt) {
    const args = ['-w', 'new', 'new-tab', '--title', titulo.replace(/;/g, ','), ...(m.pasta && !m.pasta.includes(';') ? ['-d', m.pasta] : []), ps, ...argsPs];
    return { bin: dep.wt, args, via: 'wt' };
  }
  /* Sem wt: o PowerShell numa janela de console PRÓPRIA. Chamar o powershell.exe direto com
     detached não serve: o Node cria o processo sem console (DETACHED_PROCESS) e a janela não
     aparece; sem detached, ele morre junto com o Cockpit. O `start` do cmd.exe é o jeito padrão do
     Windows de abrir um console novo e solto. A linha vai crua (windowsVerbatimArguments): só leva
     o caminho do PowerShell entre aspas e argumentos sem espaço nem aspas (o roteiro vai em
     base64), então nada dela é interpretado pelo cmd. */
  const comspec = dep.comspec || 'cmd.exe';
  let linha = linhaStart(ps, argsPs);
  /* 22/10/2026: o cmd.exe recusa linha acima de 8191 caracteres ("A linha de comando é muito
     longa") e o -EncodedCommand incha o roteiro 2,7 vezes: com uns 45 conectores desligados
     (--settings/-c de cada um) o clique não abria nada, calado, com o motor do chat já parado.
     Passou de LIMITE_LINHA_CMD: o roteiro vai num .ps1 (o main grava na pasta de dados do app,
     com BOM) e o PowerShell abre com -File. Sem quem grave, ou se a gravação falhar, fica a linha
     de antes. O wt aguenta 32767 e não passa por aqui. */
  if (linha.length > LIMITE_LINHA_CMD && typeof dep.gravarRoteiro === 'function') {
    let arq = '';
    try { arq = dep.gravarRoteiro(script); } catch { arq = ''; }
    if (typeof arq === 'string' && arq && !/["\r\n]/.test(arq)) {
      linha = linhaStart(ps, ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', '"' + arq + '"']);
    }
  }
  return { bin: comspec, args: ['/d', '/c', linha], verbatim: true, via: 'powershell', powershell: ps };
}
// folga abaixo dos 8191 do cmd.exe (o "cmd.exe /d /c " e o caminho do ComSpec entram na conta)
const LIMITE_LINHA_CMD = 7000;

/* O roteiro do "Continuar no Terminal" num .ps1 (ver abrirNoWindows). UTF-8 COM BOM: sem ele o
   PowerShell 5.1 lê o arquivo na página de código ANSI e "João" vira "JoÃ£o" (no Set-Location e
   nos argumentos). Nome único por clique; antes de gravar, apaga os .ps1 desta pasta com mais de
   uma hora (o PowerShell lê o arquivo ao abrir, segundos depois; uma hora é folga para antivírus
   lento). Só mexe em arquivos com o prefixo daqui. Devolve o caminho. */
const PREFIXO_ROTEIRO = 'continuar-';
function gravarRoteiroPs(pasta, script, dep = {}) {
  const fs = dep.fs || require('fs');
  const path = dep.path || pathPadrao;
  const agora = typeof dep.agora === 'function' ? dep.agora() : Date.now();
  fs.mkdirSync(pasta, { recursive: true });
  let nomes = [];
  try { nomes = fs.readdirSync(pasta); } catch {}
  for (const n of nomes) {
    if (!n.startsWith(PREFIXO_ROTEIRO) || !n.endsWith('.ps1')) continue;
    const f = path.join(pasta, n);
    try { if (agora - fs.statSync(f).mtimeMs > 60 * 60 * 1000) fs.unlinkSync(f); } catch {}
  }
  const arq = path.join(pasta, PREFIXO_ROTEIRO + agora + '-' + Math.random().toString(36).slice(2, 10) + '.ps1');
  fs.writeFileSync(arq, '\uFEFF' + String(script), 'utf8');
  return arq;
}
/* A linha do `start` (ver acima). Exportada para o teste do Windows rodar de verdade. */
function linhaStart(ps, args) {
  return 'start "Cockpit" "' + String(ps).replace(/"/g, '') + '" ' + args.join(' ');
}

/* O erro do osascript em português. -1743: o Mac não deu ao Cockpit a permissão de mandar no
   Terminal (Automação). */
function motivoDaFalha(err) {
  const t = String((err && (err.stderr || err.message)) || err || '');
  if (/ENOENT|não é reconhecido|not recognized/i.test(t)) return 'Não achei o PowerShell neste computador para abrir o terminal.';
  if (/-1743|not authori[sz]ed|não autoriz/i.test(t)) {
    return 'O Mac não deixou o Cockpit abrir o Terminal. Libere em Ajustes do Sistema › Privacidade e Segurança › Automação › Cockpit › Terminal e tente de novo.';
  }
  return 'Não consegui abrir o Terminal' + (t ? ': ' + t.trim().split('\n').pop().slice(0, 200) : '.');
}

/* "Trazer de volta": a conversa ainda está aberta num processo do Terminal? Lê a saída do
   `ps -axo pid=,command=` e procura um claude/codex com o número desta conversa. O próprio
   Cockpit (motor dele) já foi parado; ignora quem tem --input-format (é o motor do Cockpit). */
function aindaNoTerminal(saidaPs, sessaoId) {
  const id = String(sessaoId || '');
  if (!id || !RE_SESSAO.test(id)) return false;
  for (const linha of String(saidaPs || '').split(/\r?\n/)) {
    if (!linha.includes(id)) continue;
    if (/--input-format|app-server/.test(linha)) continue;
    if (RE_IA.test(linha)) return true;
  }
  return false;
}

/* Auditoria leva 11: a cópia separada (worktree) de um chat que foi FECHADO enquanto estava no
   Terminal só sai quando nenhum claude/codex de fora do Cockpit trabalha nela. A conferência é
   leve: o `ps` acha os claude/codex de fora (o motor do Cockpit tem --input-format/app-server e
   fica de fora) e o `lsof -a -d cwd -Fn -p <pids>` diz a pasta de cada um. */
/* no Windows a linha vem com o caminho entre aspas e a extensão: "C:\…\claude.exe" --resume … */
const RE_IA = /(?:^|[\s/\\"])(?:claude|codex)(?:\.exe|\.cmd)?(?:["\s]|$)|node[^\n]*(?:claude|codex)/;
function processosDoTerminal(saidaPs) {
  const pids = [];
  for (const linha of String(saidaPs || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(linha);
    if (!m || /--input-format|app-server/.test(m[2]) || !RE_IA.test(m[2])) continue;
    pids.push(Number(m[1]));
  }
  return pids.slice(0, 200);
}
// a saída do `lsof -Fn` com -d cwd: uma linha "n<caminho>" por processo
function pastasDoLsof(saida) {
  return String(saida || '').split('\n').filter((l) => l.startsWith('n/')).map((l) => l.slice(1));
}
/* algum desses processos está DENTRO da pasta (a própria ou uma subpasta)? `alvo` pode ser uma
   lista: o caminho como o Cockpit guardou e o real (o lsof dá o real: /private/var… no lugar de /var…) */
function pastaEmUso(pastas, alvo, path = pathPadrao) {
  const alvos = (Array.isArray(alvo) ? alvo : [alvo]).filter((x) => typeof x === 'string' && x).map((x) => path.resolve(x));
  if (!alvos.length) return false;
  return (pastas || []).some((c) => { const r = path.resolve(String(c)); return alvos.some((a) => r === a || r.startsWith(a + path.sep)); });
}

module.exports = { ROTEIRO, NOTA_WRITES, NOTA_WRITES_SEM_CONECTORES, aspas, comandoDaIA, pastaDoComando, montar, argsOsascript, abrirNoWindows, motivoDaFalha, aindaNoTerminal,
  processosDoTerminal, pastasDoLsof, pastaEmUso, MODO_CODEX, linhaStart, gravarRoteiroPs, LIMITE_LINHA_CMD };
