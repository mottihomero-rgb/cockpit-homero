'use strict';
/* Diagnóstico dos conectores (MCP), de verdade.

   A lista de conectores que o app já mostrava repete o que o CLI de cada motor diz
   ("conectado", "precisa entrar"). Isso não responde a pergunta que importa quando um conector
   some do chat: POR QUE ele não sobe. Aqui cada conector configurado é testado como o motor
   testaria: o de programa local (stdio) é aberto com o comando, os argumentos e as variáveis
   da própria configuração, recebe o aperto de mão do protocolo (initialize) e a pergunta
   "quais ferramentas você tem?" (tools/list), e é fechado em seguida — ele e TODOS os filhos.
   O de endereço (http/sse) recebe o mesmo initialize por POST, e a resposta separa "precisa
   autorizar" (401/403) de "fora do ar", "endereço errado", "não é MCP" e "demorou demais".

   Nada aqui chama ferramenta nenhuma: initialize e tools/list só leem. Nada aqui gasta IA.

   Módulo puro (sem Electron): a leitura das configurações recebe o texto dos arquivos, e o
   teste recebe o ambiente. Assim os testes rodam com servidores MCP falsos, sem tocar na
   configuração de ninguém. */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const PRAZO_PADRAO = 15000;
const EH_WIN = process.platform === 'win32';
const PROTOCOLO = '2025-06-18';
const CLIENTE = { name: 'cockpit-diagnostico', version: '1.0.0' };
const LINHAS_STDERR = 8;

/* ======================= segredos =======================
   O resultado vai para a tela (e a tela pode estar sendo compartilhada, gravada, mandada em
   print). Token em variável de ambiente, chave na URL, "Authorization" no cabeçalho e o que o
   servidor imprimir no stderr passam por aqui antes de sair. Duas camadas: os valores que A
   PRÓPRIA configuração declara (sabemos exatamente quais são) e um pente genérico para o que
   o servidor inventar de imprimir. */
const NOME_SECRETO = /(token|secret|senha|password|passwd|pwd|key|auth|bearer|cookie|session|credential|private)/i;
const PARECE_TOKEN = (s) => typeof s === 'string' && s.length >= 20 && /^[A-Za-z0-9_\-.~+/=]+$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s);

function segredosDaUrl(u) {
  const out = [];
  try {
    const url = new URL(u);
    if (url.username) out.push(url.username);
    if (url.password) out.push(url.password);
    for (const [, v] of url.searchParams) if (v && v.length >= 4) out.push(v);
    for (const seg of url.pathname.split('/')) if (PARECE_TOKEN(seg)) out.push(seg);
  } catch {}
  return out;
}

function coletarSegredos(e) {
  const s = [];
  const pega = (v) => { if (typeof v === 'string' && v.length >= 4) s.push(v); };
  // TODO valor de variável que a configuração passa ao servidor é tratado como segredo: o nome
  // nem sempre avisa ("NOTION" = token do Notion), e mostrar "valor escondido" não custa nada.
  for (const v of Object.values(e.env || {})) pega(String(v));
  for (const v of Object.values(e.headers || {})) {
    pega(String(v));
    const m = String(v).match(/^\s*(?:Bearer|Basic|Token)\s+(.+)$/i);
    if (m) pega(m[1]);
  }
  if (e.url) segredosDaUrl(e.url).forEach(pega);
  const args = Array.isArray(e.args) ? e.args.map(String) : [];
  args.forEach((a, i) => {
    const kv = a.match(/^--?([\w.-]+)=(.+)$/);
    if (kv && NOME_SECRETO.test(kv[1])) pega(kv[2]);
    if (/^--?[\w.-]+$/.test(a) && NOME_SECRETO.test(a) && args[i + 1]) pega(args[i + 1]);
    if (PARECE_TOKEN(a)) pega(a);
    if (/^https?:\/\//i.test(a)) segredosDaUrl(a).forEach(pega);
  });
  return [...new Set(s)].sort((a, b) => b.length - a.length);
}

function mascarar(texto, segredos) {
  let t = String(texto == null ? '' : texto);
  for (const s of segredos || []) if (s && s.length >= 4) t = t.split(s).join('•••');
  return t
    .replace(/(authorization|proxy-authorization|x-api-key|api[-_]?key|cookie)(["']?\s*[:=]\s*["']?)([^\s"',;]+(?:\s+[^\s"',;]+)?)/gi, '$1$2•••')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g, '$1 •••')
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|SENHA)[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/gi, '$1=•••')
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '$1-•••')
    .replace(/\b(gh[pousr]|glpat|xox[abprs])[-_][A-Za-z0-9_-]{10,}/g, '$1-•••')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '•••')
    .replace(/([?&][^=&\s]+=)[^&\s#"']+/g, '$1•••');
}

function urlSegura(u) {
  try {
    const url = new URL(u);
    url.username = ''; url.password = '';
    for (const k of [...url.searchParams.keys()]) url.searchParams.set(k, '•••');
    url.pathname = url.pathname.split('/').map(seg => (PARECE_TOKEN(seg) ? '•••' : seg)).join('/');
    return decodeURI(url.toString());
  } catch { return mascarar(u, []); }
}

function alvoSeguro(e) {
  if (e.url) return urlSegura(e.url);
  const linha = [e.command, ...(Array.isArray(e.args) ? e.args : [])].filter(x => x != null && x !== '').join(' ');
  return mascarar(linha, coletarSegredos(e));
}

/* ======================= variáveis ${X} =======================
   O Claude expande ${VAR} e ${VAR:-padrão} no comando, nos argumentos, nas variáveis, na URL e
   nos cabeçalhos. O Gemini aceita $VAR e ${VAR}. Variável que não existe vira texto vazio — e
   esse é um dos motivos mais comuns de conector que "não sobe": a chave nunca chegou. Por isso
   o nome de cada variável que faltou é guardado e vira o motivo, em vez de um erro genérico. */
function expandir(valor, ambiente, faltando, estilo) {
  if (typeof valor !== 'string') return valor;
  const re = estilo === 'gemini' ? /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g
    : /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
  return valor.replace(re, (_m, a, b) => {
    const nome = a || (estilo === 'gemini' ? b : a);
    const padrao = estilo === 'gemini' ? undefined : b;
    const v = ambiente[nome];
    if (v !== undefined && v !== '') return v;
    if (padrao !== undefined) return padrao;
    faltando.add(nome);
    return '';
  });
}

function expandirTudo(e, ambiente, estilo) {
  const faltando = new Set();
  const x = (v) => expandir(v, ambiente, faltando, estilo);
  const out = { ...e };
  if (e.command) out.command = x(e.command);
  if (Array.isArray(e.args)) out.args = e.args.map(a => x(String(a)));
  if (e.env) out.env = Object.fromEntries(Object.entries(e.env).map(([k, v]) => [k, x(String(v))]));
  if (e.url) out.url = x(e.url);
  if (e.headers) out.headers = Object.fromEntries(Object.entries(e.headers).map(([k, v]) => [k, x(String(v))]));
  if (e.cwd) out.cwd = x(e.cwd);
  out.faltando = [...new Set([...(e.faltando || []), ...faltando])];
  return out;
}

/* variável declarada na configuração, mas vazia: o servidor sobe sem a chave e cai depois */
function variaveisVazias(e) {
  return Object.entries(e.env || {}).filter(([, v]) => v === '' || v == null).map(([k]) => k);
}

/* ======================= ler as configurações ======================= */
function lerJson(ler, arquivo) {
  const t = ler(arquivo);
  if (t == null) return { ok: false };
  try { const j = JSON.parse(t); return { ok: true, j: j && typeof j === 'object' ? j : {} }; }
  catch (err) { return { ok: false, erro: 'não consegui ler ' + arquivo + ': ' + String(err.message).slice(0, 120) }; }
}

function tipoDe(cfg, estilo) {
  const t = String(cfg.type || cfg.transport || '').toLowerCase();
  if (estilo === 'gemini') {
    if (cfg.httpUrl) return 'http';
    if (cfg.url) return t === 'http' ? 'http' : 'sse';
    return 'stdio';
  }
  if (t === 'sse') return 'sse';
  if (t === 'http' || t === 'streamable_http' || t === 'streamable-http') return 'http';
  if (t === 'stdio') return 'stdio';
  if (cfg.url) return 'http';
  return 'stdio';
}

function normalizar(motor, nome, cfg, origem, estilo) {
  const tipo = tipoDe(cfg, estilo);
  const e = { motor, nome, origem, tipo };
  if (tipo === 'stdio') {
    e.command = typeof cfg.command === 'string' ? cfg.command : '';
    e.args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
    if (cfg.cwd) e.cwd = String(cfg.cwd);
  } else {
    e.url = String(cfg.httpUrl || cfg.url || '');
  }
  if (cfg.env && typeof cfg.env === 'object') e.env = Object.fromEntries(Object.entries(cfg.env).map(([k, v]) => [k, v == null ? '' : String(v)]));
  if (cfg.headers && typeof cfg.headers === 'object') e.headers = Object.fromEntries(Object.entries(cfg.headers).map(([k, v]) => [k, String(v)]));
  if (Number(cfg.timeout) > 0) e.prazoMs = Math.min(60000, Number(cfg.timeout));
  return e;
}

/* Windows: D:/Pasta/X e d:\pasta\x\ são a mesma pasta (barra e caixa não contam). */
function formaWin(p) { return String(p || '').replace(/\//g, '\\').toLowerCase(); }
function mesmaPasta(a, b) { return formaWin(a).replace(/\\+$/, '') === formaWin(b).replace(/\\+$/, ''); }

/* Claude: três lugares, e o mais perto da pasta ganha (igual ao CLI):
   - "local"   → ~/.claude.json, projects[pasta].mcpServers
   - "projeto" → .mcp.json da pasta (ou da pasta-mãe mais próxima)
   - "usuário" → ~/.claude.json, mcpServers
   O do projeto vem de um arquivo que qualquer repositório clonado pode trazer: o Claude só
   o roda depois de você aprovar. Aqui também — sem aprovação ele aparece, mas NÃO é aberto. */
function lerClaude({ HOME, cwd, ler, ambiente }) {
  const avisos = [];
  const geral = lerJson(ler, path.join(HOME, '.claude.json'));
  if (geral.erro) avisos.push(geral.erro);
  const j = geral.j || {};
  const projetos = j.projects && typeof j.projects === 'object' ? j.projects : {};
  /* No Windows o Claude grava a chave da pasta com "/" (D:/Pasta/proj) e a caixa das letras
     não importa: procura pela grafia exata e, não achando, pela comparação do Windows. */
  const proj = (cwd && (projetos[cwd] || (EH_WIN && Object.entries(projetos).find(([k]) => mesmaPasta(k, cwd))?.[1]))) || {};
  const porNome = new Map();
  const por = (cfgs, origem) => {
    for (const [nome, cfg] of Object.entries(cfgs || {})) {
      if (!cfg || typeof cfg !== 'object') continue;
      porNome.set(nome, { cfg, origem });
    }
  };
  por(j.mcpServers, 'usuário');
  // .mcp.json: da pasta do chat subindo até a home (ou a raiz)
  let mcpJson = null;
  if (cwd) {
    let d = cwd;
    for (let i = 0; i < 40; i++) {
      const r = lerJson(ler, path.join(d, '.mcp.json'));
      if (r.erro) avisos.push(r.erro);
      if (r.ok) { mcpJson = { dir: d, j: r.j }; break; }
      const cima = path.dirname(d);
      if (cima === d || d === HOME || (EH_WIN && mesmaPasta(d, HOME))) break;
      d = cima;
    }
  }
  const aprovados = new Set(Array.isArray(proj.enabledMcpjsonServers) ? proj.enabledMcpjsonServers : []);
  const recusados = new Set(Array.isArray(proj.disabledMcpjsonServers) ? proj.disabledMcpjsonServers : []);
  const todosAprovados = proj.enableAllProjectMcpServers === true;
  if (mcpJson) por(mcpJson.j.mcpServers, 'projeto');
  por(proj.mcpServers, 'local');
  const desligados = new Set(Array.isArray(proj.disabledMcpServers) ? proj.disabledMcpServers : []);
  const itens = [];
  for (const [nome, { cfg, origem }] of porNome) {
    let e = expandirTudo(normalizar('claude', nome, cfg, origem, 'claude'), ambiente, 'claude');
    if (desligados.has(nome)) { e.desligado = true; e.porque = 'Desligado neste projeto (no /mcp do Claude).'; }
    if (origem === 'projeto') {
      if (recusados.has(nome)) { e.desligado = true; e.porque = 'Você recusou este conector do .mcp.json do projeto.'; }
      else if (!todosAprovados && !aprovados.has(nome)) {
        e.desligado = true; e.naoAprovado = true;
        e.porque = 'Veio do .mcp.json do projeto e ainda não foi aprovado: o Claude pergunta antes de abrir. Por segurança, o teste também não abre.';
      }
    }
    itens.push(e);
  }
  return { itens, avisos };
}

/* Gemini: ~/.gemini/settings.json e o .gemini/settings.json da pasta (este ganha).
   "mcp.excluded" desliga pelo nome; "mcp.allowed", quando existe, só deixa os da lista. */
function lerGemini({ HOME, cwd, ler, ambiente }) {
  const avisos = [];
  const fontes = [[path.join(HOME, '.gemini', 'settings.json'), 'usuário']];
  if (cwd && cwd !== HOME) fontes.push([path.join(cwd, '.gemini', 'settings.json'), 'projeto']);
  const porNome = new Map();
  let excluidos = new Set(), permitidos = null, achou = false;
  for (const [arq, origem] of fontes) {
    const r = lerJson(ler, arq);
    if (r.erro) avisos.push(r.erro);
    if (!r.ok) continue;
    achou = true;
    for (const [nome, cfg] of Object.entries(r.j.mcpServers || {})) if (cfg && typeof cfg === 'object') porNome.set(nome, { cfg, origem });
    const m = r.j.mcp || {};
    if (Array.isArray(m.excluded)) excluidos = new Set([...excluidos, ...m.excluded]);
    if (Array.isArray(m.allowed)) permitidos = new Set(m.allowed);
  }
  /* o .gemini/settings.json da pasta vem com o repositório, como o .mcp.json do Claude: só
     abre programa dele se a pasta for confiável para o Gemini (~/.gemini/trustedFolders.json) */
  const confia = (() => {
    const t = lerJson(ler, path.join(HOME, '.gemini', 'trustedFolders.json'));
    if (!t.ok || !cwd) return false;
    return Object.entries(t.j).some(([pasta, nivel]) => (nivel === 'TRUST_FOLDER' && (cwd === pasta || (EH_WIN && mesmaPasta(cwd, pasta))))
      || ((nivel === 'TRUST_FOLDER' || nivel === 'TRUST_PARENT') && (cwd.startsWith(pasta.replace(/\/+$/, '') + '/')
        || (EH_WIN && formaWin(cwd).startsWith(formaWin(pasta).replace(/\\+$/, '') + '\\')))));
  })();
  const itens = [];
  for (const [nome, { cfg, origem }] of porNome) {
    const e = expandirTudo(normalizar('gemini', nome, cfg, origem, 'gemini'), ambiente, 'gemini');
    if (excluidos.has(nome) || (permitidos && !permitidos.has(nome))) { e.desligado = true; e.porque = 'Desligado na configuração do Gemini (mcp.excluded / mcp.allowed).'; }
    else if (origem === 'projeto' && e.tipo === 'stdio' && !confia) {
      e.desligado = true; e.naoAprovado = true;
      e.porque = 'Veio do .gemini/settings.json da pasta, que não está entre as confiáveis do Gemini. Por segurança, o teste não abre.';
    }
    itens.push(e);
  }
  return { itens, avisos, achou };
}

/* Codex: em vez de ler o config.toml na mão, usa o que o próprio Codex resolve
   (`codex mcp list --json`): ele já junta perfil, projeto e padrões, e devolve o transporte
   inteiro — comando, variáveis, cabeçalhos e se há login guardado. */
function lerCodexJson(texto, ambiente) {
  let arr;
  try { arr = JSON.parse(texto); } catch (err) { return { itens: [], avisos: ['não consegui ler a lista do Codex: ' + String(err.message).slice(0, 120)] }; }
  if (!Array.isArray(arr)) return { itens: [], avisos: ['a lista do Codex veio num formato que eu não conheço'] };
  const itens = [];
  for (const m of arr) {
    if (!m || typeof m !== 'object' || !m.name) continue;
    const t = m.transport || {};
    const e = { motor: 'codex', nome: String(m.name), origem: 'config.toml', tipo: t.type === 'stdio' ? 'stdio' : (t.type === 'sse' ? 'sse' : 'http') };
    const faltando = new Set();
    if (e.tipo === 'stdio') {
      e.command = String(t.command || '');
      e.args = Array.isArray(t.args) ? t.args.map(String) : [];
      if (t.cwd) e.cwd = String(t.cwd);
      e.env = {};
      for (const [k, v] of Object.entries(t.env || {})) e.env[k] = v == null ? '' : String(v);
      // env_vars: o Codex repassa estas do ambiente dele. Se o app não tem, o servidor também não.
      for (const k of Array.isArray(t.env_vars) ? t.env_vars : []) {
        const nome = typeof k === 'string' ? k : (k && k.name);
        if (!nome) continue;
        if (ambiente[nome] === undefined || ambiente[nome] === '') (e.repasseAusente = e.repasseAusente || []).push(nome);
        else e.env[nome] = ambiente[nome];
      }
    } else {
      e.url = String(t.url || '');
      e.headers = {};
      for (const [k, v] of Object.entries(t.http_headers || {})) e.headers[k] = String(v);
      for (const [k, nomeVar] of Object.entries(t.env_http_headers || {})) {
        if (ambiente[nomeVar]) e.headers[k] = ambiente[nomeVar]; else faltando.add(nomeVar);
      }
      if (t.bearer_token_env_var) {
        const v = ambiente[t.bearer_token_env_var];
        if (v) e.headers.Authorization = 'Bearer ' + v; else faltando.add(t.bearer_token_env_var);
      }
      e.loginGuardado = m.auth_status === 'logged_in';
      e.temOauth = m.auth_status === 'logged_in' || m.auth_status === 'not_logged_in';
    }
    if (Number(m.startup_timeout_sec) > 0) e.prazoMs = Math.min(60000, Number(m.startup_timeout_sec) * 1000);
    e.faltando = [...faltando];
    if (m.enabled === false) { e.desligado = true; e.porque = m.disabled_reason ? String(m.disabled_reason) : 'Desligado no config.toml (enabled = false).'; }
    itens.push(e);
  }
  return { itens, avisos: [] };
}

/* `claude mcp list`: a fonte que enxerga o que o arquivo não mostra — os conectores da conta
   claude.ai e os que vêm de plugin. Ele mesmo testa cada um (sem IA). Formato das linhas:
     "nome: alvo - ✔ Connected" / "- ! Needs authentication" / "- ✘ Failed to connect — motivo"
   O alvo pode ter espaço (comando com argumentos), então o corte é no ÚLTIMO " - " seguido
   do símbolo de estado, e não no primeiro. */
function lerClaudeMcpList(texto) {
  const out = [];
  for (const cru of String(texto || '').split('\n')) {
    const l = cru.trim();
    const m = l.match(/^(.+?):\s+(.*)\s+-\s+([✔✓✘✗!⏸]\s*.*|Connected.*|Failed.*|Needs.*)$/);
    if (!m) continue;
    const st = m[3].replace(/^[✔✓✘✗!⏸]\s*/, '').trim();
    const estado = /^Connected/i.test(st) ? 'ok' : /auth/i.test(st) ? 'auth' : /disabled|pending/i.test(st) ? 'desligado' : 'falha';
    const nome = m[1].trim();
    out.push({
      nome,
      alvo: m[2].trim(),
      estado,
      detalhe: st,
      origem: /^claude\.ai\s/i.test(nome) ? 'claude.ai' : /^plugin:/i.test(nome) ? 'plugin' : '',
    });
  }
  return out;
}

/* ======================= processos =======================
   Matar só o processo aberto não basta: `npx` abre o node, que abre o servidor, que às vezes
   abre um vigia em OUTRO grupo (o chrome-devtools-mcp faz isso — conferido nesta máquina).
   Então, antes de matar, é tirada a foto da árvore inteira de descendentes (ps), e todos levam
   SIGTERM: o grupo e cada um pelo número. Quem não saiu em 1,5 s leva SIGKILL. */
function listarProcessos() {
  /* Windows: não há ps. A tabela vem do CIM (Win32_Process), pelo PowerShell que todo Windows 10/11 tem. */
  if (EH_WIN) {
    return new Promise((res) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
      { timeout: 8000, windowsHide: true }, (err, out) => {
        if (err) return res([]);
        res(String(out).split(/\r?\n/).map(l => l.trim().split(/\s+/).map(Number)).filter(p => p.length === 2 && p[0] > 4));
      });
    });
  }
  return new Promise((res) => {
    execFile('/bin/ps', ['-axo', 'pid=,ppid='], { timeout: 5000 }, (err, out) => {
      if (err) return res([]);
      res(String(out).split('\n').map(l => l.trim().split(/\s+/).map(Number)).filter(p => p.length === 2 && p[0] > 1));
    });
  });
}

async function descendentes(pid) {
  const tabela = await listarProcessos();
  const filhos = new Map();
  for (const [p, pai] of tabela) { if (!filhos.has(pai)) filhos.set(pai, []); filhos.get(pai).push(p); }
  const out = [], fila = [pid];
  while (fila.length) {
    const p = fila.shift();
    for (const f of filhos.get(p) || []) if (!out.includes(f) && f !== process.pid) { out.push(f); fila.push(f); }
  }
  return out;
}

const vivo = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const esperar = (ms) => new Promise(r => setTimeout(r, ms));

async function encerrarArvore(proc) {
  if (!proc || !Number.isInteger(proc.pid)) return;
  const pid = proc.pid;
  let todos = [];
  try { todos = await descendentes(pid); } catch {}
  try { proc.stdin && proc.stdin.destroy(); } catch {}
  /* Windows: não há grupo nem SIGTERM de verdade (o Node mata na hora com qualquer sinal). O
     taskkill /T /F derruba a árvore inteira pelo pai; os da foto entram um a um, para o neto
     que já perdeu o pai (servidor que se separa) não ficar para trás. */
  if (EH_WIN) {
    const matar = (p) => new Promise((ok) => {
      execFile('taskkill', ['/pid', String(p), '/T', '/F'], { windowsHide: true, timeout: 8000 }, () => ok());
    });
    await matar(pid);
    for (const p of todos) if (vivo(p)) await matar(p);
    try { proc.kill(); } catch {}
    const ate = Date.now() + 1500;
    while (Date.now() < ate) {
      if (!vivo(pid) && todos.every(p => !vivo(p))) return;
      await esperar(60);
    }
    return;
  }
  const sinal = (s) => {
    try { process.kill(-pid, s); } catch {}
    try { process.kill(pid, s); } catch {}
    for (const p of todos) { try { process.kill(p, s); } catch {} }
  };
  sinal('SIGTERM');
  const ate = Date.now() + 1500;
  while (Date.now() < ate) {
    if (!vivo(pid) && todos.every(p => !vivo(p))) return;
    await esperar(60);
  }
  // quem nasceu depois da foto (o filho que estava abrindo bem na hora) também entra
  try { for (const p of await descendentes(pid)) if (!todos.includes(p)) todos.push(p); } catch {}
  sinal('SIGKILL');
}

/* os testes que estão rodando: o app fecha no meio de um diagnóstico e ninguém fica para trás */
const abertos = new Set();
async function encerrarTodos() { await Promise.all([...abertos].map(p => encerrarArvore(p))); }

/* ======================= motivo em português ======================= */
function caminhoDeWindows(c) { return /^[A-Za-z]:[\\/]/.test(c) || /\\/.test(c) || /\.(exe|cmd|bat|ps1)$/i.test(c); }
/* O caminho que denuncia "configuração copiada de outra máquina" depende de onde o app roda:
   no Mac é o do Windows (C:\...); no Windows é o do Mac/Linux (/Users/..., /opt/homebrew/...). */
function caminhoDeUnix(c) { return /^\/(Users|home|opt|usr|Applications|Volumes|private|var|etc|bin|sbin|tmp)\//.test(c) || c === '/' ; }
function caminhoDeOutraMaquina(c) { return EH_WIN ? caminhoDeUnix(c) : caminhoDeWindows(c); }
const NOME_DESTE = EH_WIN ? 'Windows' : 'Mac';
const NOME_OUTRO = EH_WIN ? 'do Mac' : 'do Windows';

/* .cmd/.bat (npx.cmd, uvx.cmd…) não abrem por spawn direto desde o Node 20 no Windows: passam
   pelo cmd.exe com a linha montada e escapada (o mesmo jeito do plataforma.js). */
function spawnDiagnostico(real, args, opts) {
  if (EH_WIN && /\.(cmd|bat)$/i.test(real)) {
    /* a linha vem do linha-terminal.js (22/10/2026): a cópia daqui não dobrava a barra do fim, e um
       conector com "C:\Users\João\Documentos\" engolia o argumento seguinte (falso "falhou") */
    const linha = require('./linha-terminal').linhaCmd(real, args);
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', linha], { ...opts, windowsVerbatimArguments: true });
  }
  return spawn(real, args, opts);
}

function acharNoPath(cmd, envPath) {
  if (!cmd) return null;
  if (cmd.includes('/') || (EH_WIN && (cmd.includes('\\') || /^[A-Za-z]:/.test(cmd)))) return cmd;
  /* Windows: separador ";" e o programa pode vir sem extensão (npx → npx.cmd, node → node.exe) */
  const exts = EH_WIN ? (path.extname(cmd) ? [''] : String(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).concat([''])) : [''];
  for (const d of String(envPath || '').split(EH_WIN ? ';' : ':')) {
    if (!d) continue;
    for (const ext of exts) {
      const p = path.join(d, cmd + ext);
      try { if (fs.statSync(p).isFile()) { fs.accessSync(p, fs.constants.X_OK); return p; } } catch {}
    }
  }
  return null;
}

function dicaDoStderr(txt) {
  const t = String(txt || '');
  if (/Cannot find module|MODULE_NOT_FOUND/.test(t)) return 'O arquivo do servidor (ou uma dependência dele) não existe nesta máquina. Confira o caminho ou reinstale o pacote.';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(t)) return 'O servidor tentou acessar a internet e não achou o endereço. Confira a conexão.';
  if (/E404|404 Not Found|not in this registry|No matching version/i.test(t)) return 'O pacote não existe no npm com esse nome ou versão. Confira o nome no comando.';
  if (/EACCES|permission denied/i.test(t)) return 'Faltou permissão para abrir algum arquivo. Confira as permissões da pasta do servidor.';
  if (/EADDRINUSE|address already in use/i.test(t)) return 'A porta que ele usa já está ocupada por outro programa (talvez outra cópia dele).';
  if (/command not found|No such file or directory/i.test(t)) return 'Um programa que o servidor chama não existe neste ' + NOME_DESTE + '.';
  if (/unauthori[sz]ed|invalid.{0,20}(token|key)|api[_ -]?key|401|403|forbidden/i.test(t)) return 'Parece faltar (ou estar vencida) a chave de acesso do serviço. Confira as variáveis do conector.';
  if (/python|pip|uv(x)?\b/i.test(t) && /not found|No module named/i.test(t)) return 'Falta um pacote Python que o servidor usa.';
  return '';
}

function rabo(txt, segredos) {
  return mascarar(String(txt || ''), segredos).split('\n').map(l => l.replace(/\s+$/, '')).filter(Boolean).slice(-LINHAS_STDERR).map(l => l.slice(0, 300));
}

/* ======================= teste do conector local (stdio) ======================= */
function testarStdio(e, op = {}) {
  const prazoMs = op.prazoMs || e.prazoMs || PRAZO_PADRAO;
  const envBase = op.ambiente || process.env;
  const segredos = coletarSegredos(e);
  const inicio = Date.now();
  const falha = (motivo, fazer, extra = {}) => ({ estado: 'falha', motivo, fazer, ms: Date.now() - inicio, ...extra });
  /* Variável que a configuração usa como ${X} e não existe é aviso sempre. Variável vazia de
     propósito ("") e a lista de repasse do Codex (env_vars, quase todas opcionais) só entram no
     motivo quando o servidor FALHA: num conector que funciona, seria só ruído. */
  const avisoVars = (falhou, porPrazo) => {
    // servidor que só demorou (npx baixando o pacote) não tem nada a ver com variável opcional
    const vazias = falhou && !porPrazo ? [...(e.faltando || []), ...(e.repasseAusente || []), ...variaveisVazias(e)] : (e.faltando || []);
    return vazias.length ? 'Variável vazia: ' + [...new Set(vazias)].join(', ') + '.' : '';
  };

  const cmd = String(e.command || '');
  if (!cmd) return Promise.resolve(falha('A configuração não diz qual programa abrir (campo "command" vazio).', 'Edite o conector e informe o comando.'));
  if (caminhoDeOutraMaquina(cmd)) {
    return Promise.resolve(falha('O comando é um caminho ' + NOME_OUTRO + ' ("' + mascarar(cmd, segredos).slice(0, 80) + '"): esta configuração veio de outra máquina.',
      'Remova este conector ou adicione de novo com o comando do ' + NOME_DESTE + '.'));
  }
  const env = { ...envBase, ...(e.env || {}) };
  // no Windows a variável costuma vir escrita "Path"
  const envPath = EH_WIN ? (env[Object.keys(env).find(k => k.toLowerCase() === 'path')] || '') : env.PATH;
  const real = acharNoPath(cmd, envPath);
  if (!real) {
    return Promise.resolve(falha('O comando "' + cmd + '" não foi encontrado no PATH do app.',
      cmd === 'npx' || cmd === 'node' ? (EH_WIN ? 'Instale o Node (nodejs.org, versão LTS) e abra o Cockpit de novo, ou use o caminho completo do comando.' : 'Instale o Node (brew install node) ou use o caminho completo do comando.')
        : cmd === 'uvx' || cmd === 'uv' ? (EH_WIN ? 'Instale o uv (winget install astral-sh.uv) e abra o Cockpit de novo, ou use o caminho completo do comando.' : 'Instale o uv (brew install uv) ou use o caminho completo do comando.')
          : 'Instale o programa ou use o caminho completo dele no conector.'));
  }
  if (cmd.includes('/') || (EH_WIN && real === cmd)) {
    try { fs.accessSync(cmd, fs.constants.X_OK); }
    catch (err) {
      return Promise.resolve(err.code === 'ENOENT'
        ? falha('O arquivo "' + mascarar(cmd, segredos) + '" não existe neste ' + NOME_DESTE + '.', 'Confira o caminho do comando no conector.')
        : falha('O arquivo "' + mascarar(cmd, segredos) + '" existe, mas não pode ser executado.', 'Dê permissão de execução (chmod +x) ou chame pelo interpretador.'));
    }
  }
  if (e.cwd) {
    let ok = false;
    try { ok = fs.statSync(e.cwd).isDirectory(); } catch {}
    if (!ok) return Promise.resolve(falha('A pasta de trabalho do conector ("' + e.cwd + '") não existe.', 'Corrija o "cwd" do conector.'));
  }

  return new Promise((resolve) => {
    let proc, acabou = false, fase = 'abrir', buf = '', errTxt = '', lixo = 0, servidor = null, ferramentas = [], cursorPagina = 0;
    let timer;
    const terminar = async (r) => {
      if (acabou) return;
      acabou = true; clearTimeout(timer);
      const resultado = { ms: Date.now() - inicio, stderr: rabo(errTxt, segredos), ...r };
      if (servidor) resultado.servidor = { nome: String(servidor.name || '').slice(0, 80), versao: String(servidor.version || '').slice(0, 40) };
      const av = avisoVars(resultado.estado === 'falha', !!resultado.porPrazo);
      if (av && resultado.estado !== 'falha') resultado.aviso = av;
      if (av && resultado.estado === 'falha') resultado.motivo += ' ' + av;
      if (resultado.estado === 'falha' && !resultado.dica) {
        // argumento com caminho de outra máquina (C:\... no Mac; /Users/... no Windows): é a causa, não o stderr
        const argWin = (e.args || []).find(a => EH_WIN ? caminhoDeUnix(String(a)) : /^[A-Za-z]:[\\/]/.test(a));
        const d = argWin ? 'Um dos argumentos é um caminho ' + NOME_OUTRO + ' ("' + mascarar(argWin, segredos).slice(0, 80) + '"): esta configuração veio de outra máquina. Adicione de novo com o caminho do ' + NOME_DESTE + '.' : dicaDoStderr(errTxt);
        if (d) resultado.dica = d;
      }
      try { await encerrarArvore(proc); } finally { abertos.delete(proc); }
      if (op.aoEncerrar) { try { op.aoEncerrar(proc && proc.pid); } catch {} }
      resolve(resultado);
    };
    try {
      // detached no Windows abriria uma janela de console por servidor testado: lá a árvore cai pelo taskkill
      proc = spawnDiagnostico(real, e.args || [], { cwd: e.cwd || op.cwd || undefined, env, stdio: ['pipe', 'pipe', 'pipe'], detached: !EH_WIN, windowsHide: true });
    } catch (err) {
      resolve(falha('Não consegui abrir o programa: ' + mascarar(err.message, segredos), 'Confira o comando do conector.'));
      return;
    }
    abertos.add(proc);
    if (op.aoAbrir) { try { op.aoAbrir(proc.pid); } catch {} }
    const enviar = (obj) => { try { if (proc.stdin.writable) proc.stdin.write(JSON.stringify(obj) + '\n'); } catch {} };
    const pedirFerramentas = (cursor) => { fase = 'tools/list'; enviar({ jsonrpc: '2.0', id: 2 + cursorPagina, method: 'tools/list', params: cursor ? { cursor } : {} }); };
    proc.stdin.on('error', () => {});
    proc.stdout.on('data', (d) => {
      if (acabou) return;
      buf += d.toString('utf8');
      if (buf.length > 4 * 1024 * 1024) buf = buf.slice(-1024 * 1024);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const linha = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!linha) continue;
        let m; try { m = JSON.parse(linha); } catch { lixo++; continue; }
        if (!m || typeof m !== 'object') { lixo++; continue; }
        // pedido do servidor para nós (ping, roots/list): responde para ele não ficar travado
        if (m.method && m.id !== undefined) {
          if (m.method === 'ping') enviar({ jsonrpc: '2.0', id: m.id, result: {} });
          else if (m.method === 'roots/list') enviar({ jsonrpc: '2.0', id: m.id, result: { roots: [] } });
          else enviar({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'não suportado no diagnóstico' } });
          continue;
        }
        if (m.id === 1) {
          if (m.error) { terminar({ estado: 'falha', fase: 'initialize', motivo: 'O servidor recusou o aperto de mão: ' + mascarar(String(m.error.message || m.error.code || 'erro'), segredos).slice(0, 200), fazer: 'Veja a mensagem do servidor abaixo.' }); return; }
          servidor = (m.result && m.result.serverInfo) || {};
          enviar({ jsonrpc: '2.0', method: 'notifications/initialized' });
          const temFerramentas = !m.result || !m.result.capabilities || m.result.capabilities.tools !== undefined;
          if (!temFerramentas) { terminar({ estado: 'ok', ferramentas: 0, nota: 'Este servidor não oferece ferramentas (só recursos ou prompts).' }); return; }
          pedirFerramentas();
        } else if (typeof m.id === 'number' && m.id >= 2) {
          if (m.error) { terminar({ estado: 'ok', ferramentas: null, nota: 'Abriu e respondeu, mas não listou as ferramentas: ' + mascarar(String(m.error.message || ''), segredos).slice(0, 160) }); return; }
          const lista = (m.result && Array.isArray(m.result.tools)) ? m.result.tools : [];
          ferramentas.push(...lista.map(t => String(t && t.name || '')).filter(Boolean));
          const prox = m.result && m.result.nextCursor;
          if (prox && cursorPagina < 9) { cursorPagina++; pedirFerramentas(prox); return; }
          terminar({ estado: 'ok', ferramentas: ferramentas.length, nomesFerramentas: ferramentas.slice(0, 40) });
        }
      }
    });
    proc.stderr.on('data', (d) => { if (!acabou) { errTxt += d.toString('utf8'); if (errTxt.length > 16384) errTxt = errTxt.slice(-8192); } });
    proc.on('error', (err) => {
      if (err && err.code === 'ENOENT') terminar({ estado: 'falha', fase, motivo: 'O comando "' + cmd + '" não foi encontrado.', fazer: 'Instale o programa ou use o caminho completo dele no conector.' });
      else if (err && err.code === 'EACCES') terminar({ estado: 'falha', fase, motivo: 'Sem permissão para executar "' + cmd + '".', fazer: 'Dê permissão de execução ao arquivo.' });
      else terminar({ estado: 'falha', fase, motivo: 'Não consegui abrir o programa: ' + mascarar(String(err && err.message), segredos), fazer: 'Confira o comando do conector.' });
    });
    proc.on('exit', (code, sinal) => {
      if (acabou) return;
      // deixa o resto do stderr chegar antes de montar o motivo
      setTimeout(() => terminar({
        estado: 'falha', fase,
        motivo: 'O servidor fechou logo ao abrir' + (code != null ? ' (código ' + code + ')' : sinal ? ' (sinal ' + sinal + ')' : '') + (fase === 'tools/list' ? ', depois do aperto de mão' : '') + '.',
        fazer: errTxt.trim() ? 'Veja a mensagem dele abaixo.' : 'Ele não disse o motivo. Rode o comando no Terminal para ver.',
      }), 80);
    });
    fase = 'initialize';
    enviar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOLO, capabilities: {}, clientInfo: CLIENTE } });
    timer = setTimeout(() => {
      const s = Math.round(prazoMs / 1000);
      terminar({
        estado: 'falha', fase, porPrazo: true,
        motivo: fase === 'tools/list' ? 'Respondeu ao aperto de mão, mas não listou as ferramentas em ' + s + ' s.'
          : lixo ? 'Em ' + s + ' s ele só escreveu texto que não é do protocolo MCP (' + lixo + ' linha' + (lixo > 1 ? 's' : '') + ') na saída.'
            : 'Demorou mais de ' + s + ' s para responder ao aperto de mão.',
        fazer: lixo && fase !== 'tools/list' ? 'O servidor deve escrever só MCP na saída padrão; log tem de ir para o stderr. Confira os argumentos (às vezes falta "--stdio").'
          : /^(npx|uvx|bunx|pnpm)$/.test(path.basename(cmd)) ? 'Na primeira vez o ' + path.basename(cmd) + ' baixa o pacote e demora. Teste de novo; se repetir, rode o comando no Terminal.'
            : 'Teste de novo. Se repetir, rode o comando no Terminal para ver onde ele trava.',
      });
    }, prazoMs);
  });
}

/* ======================= teste do conector por endereço (http/sse) ======================= */
function motivoDeRede(err, prazoMs) {
  const c = (err && (err.cause && (err.cause.code || err.cause.name))) || (err && (err.code || err.name)) || '';
  const msg = String((err && err.cause && err.cause.message) || (err && err.message) || '');
  if (c === 'AbortError' || c === 'TimeoutError' || /aborted|timeout/i.test(msg) && !/ECONN/.test(c)) return { motivo: 'Demorou mais de ' + Math.round(prazoMs / 1000) + ' s para responder.', fazer: 'O servidor pode estar lento ou fora do ar. Teste de novo daqui a pouco.' };
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME/.test(c) || /getaddrinfo/.test(msg)) return { motivo: 'Não achei esse endereço (DNS): o nome do servidor não existe ou a internet caiu.', fazer: 'Confira a URL e a conexão.' };
  if (/ECONNREFUSED/.test(c)) return { motivo: 'Conexão recusada: não há servidor ouvindo nesse endereço.', fazer: 'Confira se o serviço está no ar e se a porta está certa.' };
  if (/ECONNRESET|UND_ERR_SOCKET|EPIPE/.test(c)) return { motivo: 'A conexão caiu no meio da resposta.', fazer: 'Teste de novo. Se repetir, o servidor está instável.' };
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(c + ' ' + msg)) return { motivo: 'O certificado de segurança (HTTPS) do servidor é inválido.', fazer: 'Confira a URL (http x https) ou fale com quem mantém o serviço.' };
  if (/ENETUNREACH|EHOSTUNREACH/.test(c)) return { motivo: 'Sem rota até o servidor (rede inacessível).', fazer: 'Confira a internet ou a VPN.' };
  return { motivo: 'Erro de rede: ' + (c || msg || 'desconhecido') + '.', fazer: 'Confira a URL e a conexão.' };
}

/* lê um corpo SSE até achar a mensagem JSON-RPC com o id pedido */
async function lerSse(resposta, idQuero, sinalAbortar) {
  const leitor = resposta.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      if (sinalAbortar && sinalAbortar.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const { value, done } = await leitor.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const bloco = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        const dados = bloco.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (!dados) continue;
        let m; try { m = JSON.parse(dados); } catch { continue; }
        if (m && m.id === idQuero) return m;
      }
    }
  } finally { try { leitor.cancel(); } catch {} }
  return null;
}

async function lerRespostaRpc(r, id, sinal) {
  const tipo = String(r.headers.get('content-type') || '').toLowerCase();
  if (tipo.includes('text/event-stream')) return { m: await lerSse(r, id, sinal) };
  const texto = await r.text();
  if (/^\s*</.test(texto) || tipo.includes('text/html')) return { html: true };
  try { const j = JSON.parse(texto); return { m: Array.isArray(j) ? j.find(x => x && x.id === id) : j }; }
  catch { return { naoJson: true, amostra: texto.slice(0, 120) }; }
}

async function testarHttp(e, op = {}) {
  const prazoMs = op.prazoMs || e.prazoMs || PRAZO_PADRAO;
  const buscar = op.fetch || globalThis.fetch;
  const segredos = coletarSegredos(e);
  const inicio = Date.now();
  const fim = (r) => {
    const out = { ms: Date.now() - inicio, ...r };
    if (out.motivo) out.motivo = mascarar(out.motivo, segredos);
    const vazias = e.faltando || [];
    if (vazias.length) {
      const av = 'Variável vazia: ' + vazias.join(', ') + '.';
      if (out.estado === 'falha' || out.estado === 'auth') out.motivo += ' ' + av; else out.aviso = av;
    }
    return out;
  };
  if (!e.url) return fim({ estado: 'falha', motivo: 'A configuração não tem endereço (URL).', fazer: 'Edite o conector e informe a URL.' });
  let url;
  try { url = new URL(e.url); if (!/^https?:$/.test(url.protocol)) throw new Error('protocolo'); }
  catch { return fim({ estado: 'falha', motivo: 'O endereço do conector não é uma URL válida.', fazer: 'Confira a URL (precisa começar com https://).' }); }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), prazoMs);
  const base = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOLO, ...(e.headers || {}) };
  const corpoInit = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOLO, capabilities: {}, clientInfo: CLIENTE } });
  const precisaAutorizar = (status) => {
    if (e.loginGuardado) return { estado: 'ok', ferramentas: null, nota: 'O servidor está no ar e pede login (' + status + '). O ' + nomeMotor(e.motor) + ' tem um login guardado para ele; o teste direto não usa esse login, então não contei as ferramentas.' };
    return { estado: 'auth', status, motivo: 'O servidor está no ar e pede autorização (' + status + ').', fazer: e.headers && Object.keys(e.headers).some(k => /authorization|api|token|key/i.test(k))
      ? 'A chave enviada no cabeçalho foi recusada. Confira se ela ainda vale.'
      : 'Use "Entrar" na lista de conectores para fazer o login.' };
  };
  try {
    if (e.tipo === 'sse') return fim(await testarSseLegado(e, url, base, ctl, buscar, prazoMs, precisaAutorizar));
    let r;
    try { r = await buscar(url, { method: 'POST', headers: base, body: corpoInit, signal: ctl.signal, redirect: 'follow' }); }
    catch (err) { return fim({ estado: 'falha', ...motivoDeRede(err, prazoMs) }); }
    if (r.status === 401 || r.status === 403) { try { await r.body?.cancel(); } catch {} return fim(precisaAutorizar(r.status)); }
    if (r.status === 404 || r.status === 405) {
      try { await r.body?.cancel(); } catch {}
      // servidor no formato antigo (SSE) responde 404/405 ao POST: tenta o jeito antigo antes de culpar a URL
      const velho = await testarSseLegado(e, url, base, ctl, buscar, prazoMs, precisaAutorizar).catch(() => null);
      if (velho && velho.estado !== 'falha') return fim({ ...velho, nota: [velho.nota, 'Servidor no formato antigo (SSE).'].filter(Boolean).join(' ') });
      return fim({ estado: 'falha', status: r.status, motivo: r.status === 404 ? 'Endereço não encontrado (404): não há conector MCP nesse caminho.' : 'O servidor não aceita conexão MCP nesse endereço (405).', fazer: 'Confira a URL (muitas terminam em /mcp).' });
    }
    if (r.status >= 500) { try { await r.body?.cancel(); } catch {} return fim({ estado: 'falha', status: r.status, motivo: 'O servidor do conector está com erro (' + r.status + ').', fazer: 'O problema é do lado do serviço. Teste de novo mais tarde.' }); }
    if (r.status >= 400) { try { await r.body?.cancel(); } catch {} return fim({ estado: 'falha', status: r.status, motivo: 'O servidor recusou o pedido (' + r.status + ').', fazer: 'Confira a URL e os cabeçalhos do conector.' }); }
    const sessao = r.headers.get('mcp-session-id');
    const lido = await lerRespostaRpc(r, 1, ctl.signal);
    if (lido.html) return fim({ estado: 'falha', motivo: 'A resposta não é de um conector MCP: veio uma página da web.', fazer: 'Confira a URL: ela deve apontar para o conector (muitas terminam em /mcp), não para o site.' });
    if (lido.naoJson || !lido.m || (lido.m.jsonrpc !== '2.0' && !lido.m.result && !lido.m.error)) return fim({ estado: 'falha', motivo: 'A resposta não é do protocolo MCP.', fazer: 'Confira a URL do conector.' });
    if (lido.m.error) {
      const msg = String(lido.m.error.message || '');
      if (/unauthori[sz]ed|auth|token|forbidden/i.test(msg)) return fim(precisaAutorizar('recusado'));
      return fim({ estado: 'falha', motivo: 'O servidor recusou o aperto de mão: ' + msg.slice(0, 200), fazer: 'Veja a mensagem do servidor.' });
    }
    const servidor = (lido.m.result && lido.m.result.serverInfo) || {};
    const h2 = { ...base, ...(sessao ? { 'mcp-session-id': sessao } : {}) };
    let ferramentas = null, nota = '';
    try {
      const n = await buscar(url, { method: 'POST', headers: h2, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: ctl.signal });
      try { await n.body?.cancel(); } catch {}
      const t = await buscar(url, { method: 'POST', headers: h2, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }), signal: ctl.signal });
      if (t.status === 401 || t.status === 403) { try { await t.body?.cancel(); } catch {} return fim({ ...precisaAutorizar(t.status), servidor: info(servidor) }); }
      const lt = await lerRespostaRpc(t, 2, ctl.signal);
      if (lt.m && lt.m.result && Array.isArray(lt.m.result.tools)) ferramentas = lt.m.result.tools.length;
      else nota = 'Abriu, mas não listou as ferramentas.';
    } catch (err) { nota = 'Abriu, mas não listou as ferramentas (' + motivoDeRede(err, prazoMs).motivo.replace(/\.$/, '') + ').'; }
    // encerra a sessão por educação; se o servidor não suportar, tanto faz
    if (sessao) buscar(url, { method: 'DELETE', headers: h2, signal: AbortSignal.timeout(2000) }).then(x => x.body?.cancel()).catch(() => {});
    return fim({ estado: 'ok', ferramentas, servidor: info(servidor), ...(nota ? { nota } : {}) });
  } finally { clearTimeout(timer); ctl.abort(); }
}

function info(s) { return { nome: String((s && s.name) || '').slice(0, 80), versao: String((s && s.version) || '').slice(0, 40) }; }
function nomeMotor(m) { return ({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' })[m] || 'motor'; }

/* SSE antigo: GET abre o canal, a 1ª mensagem ("endpoint") diz para onde mandar os pedidos,
   e as respostas voltam pelo canal aberto. */
async function testarSseLegado(e, url, base, ctl, buscar, prazoMs, precisaAutorizar) {
  const cab = { ...base, accept: 'text/event-stream' };
  delete cab['content-type'];
  let r;
  try { r = await buscar(url, { method: 'GET', headers: cab, signal: ctl.signal }); }
  catch (err) { return { estado: 'falha', ...motivoDeRede(err, prazoMs) }; }
  if (r.status === 401 || r.status === 403) { try { await r.body?.cancel(); } catch {} return precisaAutorizar(r.status); }
  const tipo = String(r.headers.get('content-type') || '');
  if (!r.ok || !tipo.includes('text/event-stream')) {
    try { await r.body?.cancel(); } catch {}
    return { estado: 'falha', status: r.status, motivo: r.ok ? 'A resposta não é um canal MCP (SSE).' : 'O servidor respondeu ' + r.status + ' ao abrir o canal SSE.', fazer: 'Confira a URL do conector.' };
  }
  const leitor = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', endpoint = null;
  const pendentes = new Map();
  const proximoEvento = async () => {
    for (;;) {
      let i;
      if ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const bloco = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        const ev = (bloco.match(/^event:\s*(.*)$/m) || [])[1] || 'message';
        const dados = bloco.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        return { ev, dados };
      }
      const { value, done } = await leitor.read();
      if (done) return null;
      buf += dec.decode(value, { stream: true });
    }
  };
  const esperarId = async (id) => {
    if (pendentes.has(id)) return pendentes.get(id);
    for (;;) {
      const x = await proximoEvento();
      if (!x) return null;
      let m; try { m = JSON.parse(x.dados); } catch { continue; }
      if (m && m.id === id) return m;
      if (m && m.id !== undefined) pendentes.set(m.id, m);
    }
  };
  try {
    for (;;) {
      const x = await proximoEvento();
      if (!x) return { estado: 'falha', motivo: 'O canal SSE fechou antes de dizer o endereço dos pedidos.', fazer: 'Confira a URL do conector.' };
      if (x.ev === 'endpoint') { endpoint = new URL(x.dados.trim(), url); break; }
    }
    const post = (corpo) => buscar(endpoint, { method: 'POST', headers: base, body: JSON.stringify(corpo), signal: ctl.signal }).then(p => { p.body?.cancel().catch(() => {}); return p; });
    const p1 = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: CLIENTE } });
    if (p1.status === 401 || p1.status === 403) return precisaAutorizar(p1.status);
    const m1 = await esperarId(1);
    if (!m1) return { estado: 'falha', motivo: 'O canal SSE fechou sem responder ao aperto de mão.', fazer: 'Teste de novo.' };
    if (m1.error) return { estado: 'falha', motivo: 'O servidor recusou o aperto de mão: ' + String(m1.error.message || '').slice(0, 200), fazer: 'Veja a mensagem do servidor.' };
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const m2 = await esperarId(2);
    const ferramentas = m2 && m2.result && Array.isArray(m2.result.tools) ? m2.result.tools.length : null;
    return { estado: 'ok', ferramentas, servidor: info(m1.result && m1.result.serverInfo), ...(ferramentas == null ? { nota: 'Abriu, mas não listou as ferramentas.' } : {}) };
  } catch (err) {
    return { estado: 'falha', ...motivoDeRede(err, prazoMs) };
  } finally { try { await leitor.cancel(); } catch {} }
}

/* ======================= juntar tudo ======================= */
/* fila: no máximo N testes ao mesmo tempo, no app inteiro (cada stdio é um processo de verdade) */
function criarFila(maximo) {
  let rodando = 0; const espera = [];
  const proximo = () => {
    if (rodando >= maximo || !espera.length) return;
    const { fn, res, rej } = espera.shift();
    rodando++;
    Promise.resolve().then(fn).then(res, rej).finally(() => { rodando--; proximo(); });
  };
  return (fn) => new Promise((res, rej) => { espera.push({ fn, res, rej }); proximo(); });
}
const fila = criarFila(4);

async function testar(e, op = {}) {
  if (e.desligado) return { estado: 'desligado', motivo: e.porque || 'Desligado na configuração.', ms: 0 };
  return fila(() => (e.tipo === 'stdio' ? testarStdio(e, op) : testarHttp(e, op)));
}

/* o que vai para a tela: sem comando cru, sem variável, sem cabeçalho */
function resumoParaTela(e) {
  return {
    motor: e.motor, nome: e.nome, origem: e.origem, tipo: e.tipo,
    alvo: alvoSeguro(e),
    desligado: !!e.desligado, porque: e.porque || '',
    variaveis: Object.keys(e.env || {}),
    faltando: e.faltando || [],
  };
}

/* O Claude guarda o login OAuth dos conectores http fora da configuração (no Chaveiro), então
   o teste direto recebe 401 de um conector que, para o Claude, está entrando. O `claude mcp
   list` é quem sabe: quando ele diz "Connected", o 401 do teste vira "ok, com o login do
   Claude". O contrário (o teste passou e o CLI diz que falhou) também aparece, como nota. */
function juntarComCli(resultado, doCli) {
  if (!doCli || !resultado) return resultado;
  const r = { ...resultado, cli: { estado: doCli.estado, detalhe: doCli.detalhe } };
  if (r.estado === 'auth' && doCli.estado === 'ok') {
    r.estado = 'ok'; r.ferramentas = null;
    r.nota = 'O servidor pede login, e o Claude entra com o login que ele guardou. O teste direto não usa esse login.';
    delete r.fazer;
  } else if (r.estado === 'ok' && doCli.estado === 'falha') {
    r.nota = [r.nota, 'O Claude, na verificação dele, não conseguiu conectar: ' + doCli.detalhe].filter(Boolean).join(' ');
  } else if (r.estado === 'ok' && doCli.estado === 'auth') {
    r.nota = [r.nota, 'O Claude diz que precisa entrar de novo neste conector.'].filter(Boolean).join(' ');
  }
  return r;
}

module.exports = {
  PRAZO_PADRAO,
  coletarSegredos, mascarar, urlSegura, alvoSeguro,
  expandir, expandirTudo,
  lerClaude, lerGemini, lerCodexJson, lerClaudeMcpList,
  testarStdio, testarHttp, testar, resumoParaTela, juntarComCli,
  encerrarArvore, encerrarTodos, descendentes, vivo, spawnDiagnostico,
  _abertos: abertos,
};
