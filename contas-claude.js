'use strict';

/* Várias contas do Claude no mesmo Mac, com troca automática perto do limite.

   A conta PRINCIPAL é a de sempre: pasta ~/.claude, item "Claude Code-credentials" do Chaveiro.
   Cada conta EXTRA ganha uma pasta de login própria (CLAUDE_CONFIG_DIR). O Claude Code guarda o
   login dela num item do Chaveiro com o nome da pasta ("Claude Code-credentials-<8 letras do
   hash da pasta>"), então as contas nunca se misturam, e cada uma renova o próprio login.
   O histórico (projects/), as configurações, as skills e os hooks são os MESMOS: a pasta extra
   só tem atalhos para os de ~/.claude. Por isso uma conversa abre em qualquer conta com --resume.

   Quem decide a conta é o Cockpit, na hora de ABRIR o processo do chat. Um processo que já está
   rodando guarda o login na memória e nunca muda de conta no meio: o trabalho em andamento não
   para. A troca vale para o próximo processo (a próxima mensagem de um chat parado). */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { erroDeConta } = require('./erro-conta.js');

const LIMITE_PADRAO = 90;
/* COCKPIT DA EQUIPE (Windows, sem Chaveiro): cada conta é um token de 1 ano em arquivo.
   principal = <COCKPIT_EQUIPE_BASE>/token-longo · extra = <pasta da conta>/token.
   COCKPIT_CONTAS_ARQUIVO=1 liga o modo (COCKPIT_ONDE=vps é a reserva em Linux, com wrapper do claude).
   Esse token não lê o % de uso (403): a troca acontece quando o Claude responde "limite", e a conta é
   testada antes de receber o trabalho. No Mac nada disto vale. */
const POR_ARQUIVO = process.env.COCKPIT_ONDE === 'vps' || process.env.COCKPIT_CONTAS_ARQUIVO === '1';
const BASE_ARQUIVO = process.env.COCKPIT_EQUIPE_BASE || '/var/lib/cockpit-equipe';
const arquivoDoToken = (c) => c && c.dir ? path.join(c.dir, 'token') : path.join(BASE_ARQUIVO, 'token-longo');
const USO_URL = 'https://api.anthropic.com/api/oauth/usage';
const PERFIL_URL = 'https://api.anthropic.com/api/oauth/profile';
const LEITURA_VALE_MS = 90 * 1000;
const RODADA_MS = 2 * 60 * 1000;
const ESGOTADA_MS = 15 * 60 * 1000;
const RENOVAR_ESPERA_MS = 30 * 60 * 1000;
const PENDENTE_VELHA_MS = 24 * 3600 * 1000;

// o que a pasta extra herda de ~/.claude (atalhos). Login, sessões vivas e caches NÃO entram.
const COMPARTILHADOS = ['CLAUDE.md', 'settings.json', 'settings.local.json', 'projects', 'agents', 'commands',
  'skills', 'hooks', 'plugins', 'output-styles', 'rules', 'keybindings.json', 'todos', 'file-history',
  'plans', 'history.jsonl', 'scripts', 'teams', 'tasks'];

// 07/12: renovação que falhou por falta de internet não é login morto (06/12 marcou 3 contas boas assim)
const SEM_REDE = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|can'?t reach|cannot reach|fetch failed|socket hang up|network|internet/i;
// o tipo do erro (erro-conta.js) vira o estado guardado da conta
const ESTADO_DO_ERRO = { suspensa: 'suspensa', login: 'precisa-entrar' };

const lerJson = (arq, padrao) => { try { return JSON.parse(fs.readFileSync(arq, 'utf8')); } catch { return padrao; } };
function gravarJson(arq, obj) {
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  const tmp = arq + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, arq);
}
// apaga a pasta da conta SEM seguir os atalhos: o que está atrás deles é o ~/.claude de verdade
function apagarDir(dir) {
  try {
    for (const nome of fs.readdirSync(dir)) {
      const f = path.join(dir, nome);
      if (fs.lstatSync(f).isSymbolicLink()) fs.unlinkSync(f);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* pasta já não existe */ }
}
const existe = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

function janela(x, agora) {
  if (!x) return null;
  const reseta = (x.resets_at && Date.parse(x.resets_at)) || 0;
  // janela que já virou: o número guardado era do ciclo passado
  if (reseta && reseta < agora) return { pct: 0, reseta };
  return { pct: Math.round(x.utilization || 0), reseta };
}

function criarContasClaude({ HOME, pastaDados, EH_WIN = process.platform === 'win32', claudeBin, buildEnv,
  usuario = (() => { try { return os.userInfo().username; } catch { return process.env.USER || ''; } })(),
  chaveiro, buscar = (...a) => fetch(...a), rodarCli, agora = () => Date.now(), anota = () => {} }) {

  const ARQ = () => path.join(pastaDados(), 'contas-claude.json');
  const RAIZ = path.join(HOME, '.cockpit', 'contas-claude');
  const PRINCIPAL = 'principal';

  /* ---------- registro das contas ---------- */
  function lerCfg() {
    const c = lerJson(ARQ(), {});
    return {
      auto: c.auto !== false,
      limite: Math.min(99, Math.max(50, Number(c.limite) || LIMITE_PADRAO)),
      ativa: typeof c.ativa === 'string' ? c.ativa : PRINCIPAL,
      extras: Array.isArray(c.extras) ? c.extras.filter(e => e && e.id && e.dir) : [],
      marcas: c.marcas && typeof c.marcas === 'object' && !Array.isArray(c.marcas) ? c.marcas : {},
      semPrincipal: c.semPrincipal === true,                                  // ele removeu a conta principal
      removidas: Array.isArray(c.removidas) ? c.removidas.map(String).slice(-30) : [],
    };
  }
  let cfg = lerCfg();
  // pasta de conta com login que ficou fora do registro (26/11): volta para a lista. "Tirar conta" apaga a pasta,
  // então pasta viva com e-mail é conta que o registro perdeu, não conta tirada de propósito.
  function adotarOrfas() {
    if (EH_WIN) return;
    let nomes = [];
    try { nomes = fs.readdirSync(RAIZ); } catch { return; }
    const conhecidas = new Set(cfg.extras.map(e => path.basename(e.dir)));
    let mudou = false;
    for (const nome of nomes) {
      if (conhecidas.has(nome) || !/^c[0-9a-f]{6,}$/.test(nome)) continue;
      // removida de propósito: um Claude que ainda fechava pode ter recriado a pasta. Não volta para a lista
      if (cfg.removidas.includes(nome)) { apagarDir(path.join(RAIZ, nome)); continue; }
      let dir = path.join(RAIZ, nome);
      try { dir = path.join(fs.realpathSync(RAIZ), nome); } catch {}
      const email = String(((lerJson(path.join(dir, '.claude.json'), {}).oauthAccount) || {}).emailAddress || '').trim();
      if (!email) continue;
      let criadaEm = 0; try { criadaEm = fs.statSync(dir).birthtimeMs || 0; } catch {}
      cfg.extras.push({ id: nome, dir, pendente: false, criadaEm, email });
      mudou = true;
    }
    if (mudou) salvarCfgCedo();
  }
  function salvarCfgCedo() { try { gravarJson(ARQ(), cfg); } catch {} }
  adotarOrfas();
  const salvarCfg = () => { try { gravarJson(ARQ(), cfg); } catch (e) { anota('contas-claude: não salvei o registro:', e && e.message); } };

  const extrasConfirmadas = () => cfg.extras.filter(e => !e.pendente);
  const principal = () => ({ id: PRINCIPAL, dir: null, principal: true });

  /* Token em arquivo (time): o dono entra na conta por fora e só o arquivo "token" aparece na pasta dela, em
     <base>/contas. A pasta que ganhou o token entra na lista sozinha, sem reiniciar; token trocado zera o que
     se sabia da conta (teste e "cheia" eram do token antigo). */
  const tokenVisto = new Map();   // id -> data do arquivo
  const temToken = (c) => { try { return fs.statSync(arquivoDoToken(c)).size > 0; } catch { return false; } };
  function adotarTokens() {
    const raiz = path.join(BASE_ARQUIVO, 'contas');
    let nomes = [], mudou = false;
    try { nomes = fs.readdirSync(raiz); } catch { /* sem contas extras */ }
    for (const nome of nomes) {
      const dir = path.join(raiz, nome);
      if (nome.toLowerCase() === PRINCIPAL || !temToken({ dir })) continue;
      // o Windows não diferencia maiúscula: a mesma pasta não entra duas vezes
      const ja = cfg.extras.find(e => path.basename(e.dir).toLowerCase() === nome.toLowerCase());
      if (!ja) { cfg.extras.push({ id: nome, dir, nome, pendente: false, criadaEm: agora() }); mudou = true; }
      else if (ja.pendente || !temToken(ja)) { ja.dir = dir; ja.pendente = false; mudou = true; }
    }
    if (mudou) salvarCfgCedo();
    for (const c of [principal(), ...extrasConfirmadas()]) {
      let m = 0; try { m = fs.statSync(arquivoDoToken(c)).mtimeMs; } catch { continue; }
      if (tokenVisto.has(c.id) && tokenVisto.get(c.id) !== m) { testadas.delete(c.id); esgotadas.delete(c.id); usos.delete(c.id); }
      tokenVisto.set(c.id, m);
      // conta marcada como caída com OUTRO token: entraram de novo (vale também se trocaram com o servidor desligado)
      if (cfg.marcas[c.id]) {
        let t = ''; try { t = fs.readFileSync(arquivoDoToken(c), 'utf8').trim(); } catch { continue; }
        if (cfg.marcas[c.id].chave !== digital({ accessToken: t })) desmarcar(c.id);
      }
    }
  }
  // a mesma conta logada em duas pastas (ex.: a principal foi trocada para uma conta que já era extra) aparece uma vez só:
  // a principal ganha; entre extras, a primeira. Repetida não é lida nem entra na troca (só gastaria consulta).
  const todas = () => {
    if (EH_WIN && !POR_ARQUIVO) return [principal()];
    if (POR_ARQUIVO) adotarTokens();
    const emailP = emailDe(principal()).toLowerCase();
    const vistos = new Set([emailP].filter(Boolean));
    const lista = [principal()];
    for (const e of extrasConfirmadas()) {
      if (POR_ARQUIVO && !temToken(e)) continue;   // pasta ainda sem token não entra na roda
      const em = String(emailDe(e) || e.email || '').toLowerCase();
      if (em && vistos.has(em)) continue;
      if (em) vistos.add(em);
      lista.push({ ...e, principal: false });
    }
    // principal removida: some da lista enquanto ninguém entrar nela de novo (e enquanto houver outra conta)
    if (cfg.semPrincipal && !emailP && lista.length > 1) lista.shift();
    return lista;
  };
  const achar = (id) => todas().find(c => c.id === id) || null;
  function contaAtiva() { return achar(cfg.ativa) || todas()[0]; }
  const idAtiva = () => contaAtiva().id;

  /* ---------- Chaveiro ---------- */
  const servicoDe = (c) => c.dir ? 'Claude Code-credentials-' + crypto.createHash('sha256').update(c.dir).digest('hex').slice(0, 8)
    : 'Claude Code-credentials';
  const lerChaveiro = chaveiro || ((servico, dono) => new Promise((res, rej) =>
    execFile('security', ['find-generic-password', '-s', servico, '-a', dono, '-w'], { encoding: 'utf8', timeout: 8000 },
      (err, out) => err ? rej(err) : res(out))));

  async function lerCredencial(c) {
    if (POR_ARQUIVO) {
      try { const t = fs.readFileSync(arquivoDoToken(c), 'utf8').trim(); return t ? { accessToken: t, expiresAt: 0 } : null; } catch { return null; }
    }
    if (EH_WIN) {
      const base = c.dir || path.join(HOME, '.claude');
      for (const f of [path.join(base, '.credentials.json'), path.join(HOME, '.config', 'claude', '.credentials.json')]) {
        const o = (lerJson(f, {}).claudeAiOauth) || {};
        if (o.accessToken) return o;
      }
      return null;
    }
    for (const dono of c.dir ? [usuario] : [usuario, 'unknown']) {
      try {
        const o = (JSON.parse(await lerChaveiro(servicoDe(c), dono)).claudeAiOauth) || {};
        if (o.accessToken) return o;
      } catch { /* tenta o próximo dono */ }
    }
    return null;
  }

  /* ---------- pasta da conta extra ---------- */
  /* conectores (MCP) moram no .claude.json da pasta: os de todo chat em mcpServers, os de uma pasta só em
     projects[pasta].mcpServers. A principal manda, mas o que NASCEU numa extra (o Claude instalou num chat) sobe para
     ela. Para separar o novo do que foi tirado de propósito, cada extra guarda os nomes da última cópia.
     Nunca anotar o conteúdo: tem chave dentro. */
  const lerConectores = (arq) => {
    try { return JSON.parse(fs.readFileSync(arq, 'utf8')); }
    // arquivo estragado ou pela metade: null = não mexe em nada
    catch (e) { if (e.code === 'ENOENT') return {}; anota('contas-claude: não li os conectores:', e.code || 'arquivo estragado'); return null; }
  };
  const porEscopo = (o) => {
    const m = { '': o.mcpServers || {} };
    for (const [pasta, p] of Object.entries(o.projects || {})) if (p && p.mcpServers) m[pasta] = p.mcpServers;
    return m;
  };
  const poeConectores = (o, escopo, lista) => {
    if (!escopo) o.mcpServers = lista;
    else o.projects = { ...o.projects, [escopo]: { ...(o.projects || {})[escopo], mcpServers: lista } };
  };
  function sincronizarMcp(dir) {
    const arqP = path.join(HOME, '.claude.json'), arq = path.join(dir, '.claude.json'), arqNomes = path.join(dir, 'cockpit-conectores.json');
    const princ = lerConectores(arqP), dela = lerConectores(arq);
    if (!princ || !dela) return;
    // primeira vez nesta extra: o que já está nela é a cópia antiga da principal, e o que falta lá foi tirado de propósito
    const primeira = !existe(arqNomes);
    const antes = !primeira ? lerJson(arqNomes, {}) : dela.hasCompletedOnboarding ? { '': Object.keys(dela.mcpServers || {}) } : {};
    const daPrincipal = porEscopo(princ), daExtra = porEscopo(dela), nomes = {};
    let mudouP = false, mudouE = !dela.hasCompletedOnboarding;
    for (const escopo of new Set([...Object.keys(daPrincipal), ...Object.keys(daExtra)])) {
      const juntos = { ...daPrincipal[escopo] };
      let subiu = false;
      for (const [nome, conf] of Object.entries(daExtra[escopo] || {}))
        if (!Object.hasOwn(juntos, nome) && !(antes[escopo] || []).includes(nome)) { juntos[nome] = conf; subiu = true; }
      nomes[escopo] = Object.keys(juntos);
      if (subiu) { poeConectores(princ, escopo, juntos); mudouP = true; }
      if (JSON.stringify(daExtra[escopo] || {}) !== JSON.stringify(juntos)) { poeConectores(dela, escopo, juntos); mudouE = true; }
    }
    try {
      // a principal primeiro: se falhar, os nomes não são guardados e a próxima vez tenta de novo
      if (mudouP) gravarJson(existe(arqP) ? fs.realpathSync(arqP) : arqP, princ);
      if (mudouE) gravarJson(arq, { ...dela, hasCompletedOnboarding: true });
      if (primeira || JSON.stringify(antes) !== JSON.stringify(nomes)) gravarJson(arqNomes, nomes);
    } catch (e) { anota('contas-claude: não sincronizei os conectores:', e.code || 'erro'); }
  }
  // o que foi instalado numa conta extra passa a valer em todas: cada chat novo e a janela de conectores chamam
  function juntarConectores() {
    if (POR_ARQUIVO || EH_WIN) return;
    for (const c of extrasConfirmadas()) if (existe(c.dir)) sincronizarMcp(c.dir);
  }
  function prepararDir(c) {
    if (!c || !c.dir || POR_ARQUIVO) return;
    try { fs.mkdirSync(c.dir, { recursive: true }); } catch (e) { anota('contas-claude: não criei a pasta da conta:', e && e.message); return; }
    const origem = path.join(HOME, '.claude');
    for (const nome of COMPARTILHADOS) {
      const de = path.join(origem, nome), para = path.join(c.dir, nome);
      if (!existe(de)) continue;
      try {
        const st = existe(para) ? fs.lstatSync(para) : null;
        if (st && st.isSymbolicLink()) continue;
        // pasta vazia que o CLI criou sozinho: troca pelo atalho. Com conteúdo, não mexe.
        if (st && st.isDirectory() && fs.readdirSync(para).length === 0) fs.rmdirSync(para);
        else if (st) continue;
        fs.symlinkSync(de, para);
      } catch (e) { anota('contas-claude: atalho de', nome, 'falhou:', e && e.message); }
    }
    sincronizarMcp(c.dir);
  }

  /* ---------- quem é cada conta ---------- */
  const cacheEmail = new Map();   // arquivo -> { mtime, email }: o .claude.json passa de 150 KB e todas() roda toda hora
  function emailDe(c) {
    const arq = c.dir ? path.join(c.dir, '.claude.json') : path.join(HOME, '.claude.json');
    let mt = 0; try { mt = fs.statSync(arq).mtimeMs; } catch { return ''; }
    const g = cacheEmail.get(arq);
    if (g && g.mtime === mt) return g.email;
    const o = lerJson(arq, {}).oauthAccount || {};
    const email = String(o.emailAddress || '').trim();
    cacheEmail.set(arq, { mtime: mt, email });
    return email;
  }
  async function emailPorStatus(c) {
    if (!rodarCli) return '';
    try {
      const env = envDaConta(c, buildEnv ? buildEnv() : process.env);
      const r = await rodarCli(['auth', 'status'], { env, timeout: 25000 });
      const j = JSON.parse(r.out || '{}');
      return j.loggedIn ? String(j.email || '') : '';
    } catch { return ''; }
  }

  // último recurso: o perfil da conta, pelo próprio login dela
  async function emailPorPerfil(c) {
    try {
      const cred = await lerCredencial(c);
      if (!cred) return '';
      const r = await buscar(PERFIL_URL, { headers: { Authorization: 'Bearer ' + cred.accessToken, 'anthropic-beta': 'oauth-2025-04-20' } });
      if (!r.ok) return '';
      const j = await r.json();
      return String((j && j.account && j.account.email) || '').trim();
    } catch { return ''; }
  }

  function envDaConta(c, base) {
    const env = { ...base };
    if (POR_ARQUIVO) {
      delete env.CLAUDE_CONFIG_DIR; env.COCKPIT_CONTA = (c && c.id) || PRINCIPAL;
      // no PC do time não há wrapper: o token da conta vai direto para o Claude
      if (process.env.COCKPIT_CONTAS_ARQUIVO === '1') {
        try { const t = fs.readFileSync(arquivoDoToken(c), 'utf8').trim(); if (t) { env.CLAUDE_CODE_OAUTH_TOKEN = t; delete env.ANTHROPIC_API_KEY; } } catch {}
      }
      return env;
    }
    if (c && c.dir) env.CLAUDE_CONFIG_DIR = c.dir; else delete env.CLAUDE_CONFIG_DIR;
    return env;
  }

  /* ---------- conta caída (suspensa ou pedindo login) ----------
     Fica no registro, para valer depois de reabrir. Conta marcada não é renovada nem recebe trabalho.
     `chave` é a digital do login de quando marcou: digital nova = entraram de novo. */
  const digital = (cred) => cred ? crypto.createHash('sha256').update(String(cred.refreshToken || cred.accessToken)).digest('hex').slice(0, 12) : '';
  const mudouEstado = [];   // quem quer saber que uma conta caiu ou voltou (a tela repinta)
  const avisarEstado = () => { for (const f of mudouEstado) { try { f(); } catch (e) { anota('contas-claude: ouvinte falhou:', e && e.message); } } };
  function marcaDe(id) {
    const m = cfg.marcas[id];
    if (!m) return '';
    // a principal trocou de pessoa por fora do app: a marca era da outra
    const agoraE = id === PRINCIPAL && m.email ? emailDe(principal()).toLowerCase() : '';
    return agoraE && agoraE !== m.email ? '' : m.estado;
  }
  async function marcar(c, estadoNovo) {
    if (marcaDe(c.id) === estadoNovo) return;
    const cred = await lerCredencial(c).catch(() => null);
    cfg.marcas[c.id] = { estado: estadoNovo, chave: digital(cred), email: String(emailDe(c) || '').toLowerCase(), quando: agora() };
    salvarCfg();
    anota('contas-claude: a conta', c.id, estadoNovo === 'suspensa' ? 'está suspensa' : 'precisa entrar de novo');
    avisarEstado();
  }
  function desmarcar(id) {
    if (!cfg.marcas[id]) return;
    delete cfg.marcas[id];
    testadas.delete(id);
    const u = usos.get(id); if (u) { u.erro = ''; u.renovadoEm = 0; }
    salvarCfg(); avisarEstado();
  }
  const estadoDe = (c) => marcaDe(c.id) || (!c.principal && (usos.get(c.id) || {}).erro === 'precisa-entrar' ? 'precisa-entrar' : '');

  /* ---------- uso de cada conta ---------- */
  const usos = new Map();       // id -> { dados, quando, pausaAte, pausa, voando, erro, renovadoEm }
  const esgotadas = new Map();  // id -> até quando vale "bateu o limite"
  const ARQ_USO = () => path.join(pastaDados(), 'ultimo-uso-claude.json');
  // o último número bom de cada conta fica no disco: abrir o app com a consulta segurada (429) não deixa o anel em "—"
  function ultimoUso(id) { const r = lerJson(ARQ_USO(), {})[id]; return r && r.dados && r.quando ? r : null; }
  function guardarUso(id, dados, quando) {
    try { const t = lerJson(ARQ_USO(), {}); t[id] = { dados: { five_hour: dados.five_hour, seven_day: dados.seven_day }, quando }; gravarJson(ARQ_USO(), t); }
    catch (e) { anota('contas-claude: não guardei o último uso:', e && e.message); }
  }
  const usoDe = (id) => { let u = usos.get(id); if (!u) { u = { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null, erro: '', renovadoEm: 0 }; const g = ultimoUso(id); if (g) { u.dados = g.dados; u.quando = g.quando; u.erro = 'leitura-antiga'; } usos.set(id, u); } return u; };

  async function renovarLogin(c) {
    // um processo curto do próprio CLI renova o login (e grava no Chaveiro). No máximo 1 vez a cada 30 min.
    const u = usoDe(c.id);
    if (!rodarCli || marcaDe(c.id) || agora() - u.renovadoEm < RENOVAR_ESPERA_MS) return false;
    u.renovadoEm = agora();
    let saida = null;
    try {
      const cwd = path.join(os.tmpdir(), 'cockpit-renovar-login');
      fs.mkdirSync(cwd, { recursive: true });
      saida = await rodarCli(['-p', 'ok', '--model', 'haiku', '--max-turns', '1', '--output-format', 'json', '--no-session-persistence',
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--setting-sources', 'project,local'],
      { env: envDaConta(c, buildEnv ? buildEnv() : process.env), timeout: 120000, cwd });
    } catch (e) { saida = { err: e, out: '', errout: String((e && e.message) || e) }; anota('contas-claude: não consegui renovar o login de', c.id, e && e.message); }
    const texto = saida ? String(saida.out || '') + ' ' + String(saida.errout || '') + ' ' + String((saida.err && saida.err.message) || '') : '';
    const falhou = !!(saida && saida.err) || /"is_error"\s*:\s*true/.test(String((saida && saida.out) || ''));
    // 07/12: sem internet (ou o comando nem rodou) não é login morto: fica "vencido" e tenta de novo em 30 min.
    const erro = falhou && !SEM_REDE.test(texto) ? erroDeConta(texto, agora()) : null;
    // conta suspensa renova o token e mesmo assim não responde: a frase vale mais que o token novo
    if (erro && erro.tipo !== 'limite') { await marcar(c, ESTADO_DO_ERRO[erro.tipo]); return false; }
    const cred = await lerCredencial(c).catch(() => null);
    if (cred && !(cred.expiresAt && cred.expiresAt - agora() < 60000)) return true;
    if (SEM_REDE.test(texto) || (saida && saida.err) || erro) {
      anota('contas-claude: renovação de', c.id, 'falhou sem resposta do servidor; tento de novo depois');
      return false;
    }
    // o comando "deu certo" e o login continua vencido: pede para entrar de novo (só até reabrir)
    if (c.dir) { u.erro = 'precisa-entrar'; anota('contas-claude: login de', c.id, 'venceu de vez, precisa entrar de novo'); }
    return false;
  }

  async function lerUsoDaConta(c, forcar) {
    const u = usoDe(c.id), t = agora();
    const marca = marcaDe(c.id);
    if (marca) {
      // conta caída não é consultada. Login novo (digital diferente) tira a marca de "entrar de novo"
      const cred = marca === 'precisa-entrar' ? await lerCredencial(c).catch(() => null) : null;
      if (!cred || !cfg.marcas[c.id] || digital(cred) === cfg.marcas[c.id].chave) return u;   // a marca pode sair durante a leitura
      desmarcar(c.id);
    }
    if (!forcar && u.dados && !u.erro && t - u.quando < LEITURA_VALE_MS) return u;
    if (t < u.pausaAte) return u;
    if (u.voando) return u.voando;
    u.voando = (async () => {
      try {
        let cred = await lerCredencial(c);
        if (!cred) { u.erro = c.dir ? 'precisa-entrar' : 'sem-login'; return u; }
        // 'precisa-entrar' fica até um login novo: o CLI já disse que este não renova mais
        if (cred.expiresAt && cred.expiresAt - agora() < 60000) { u.erro = u.erro === 'precisa-entrar' ? 'precisa-entrar' : 'vencido'; return u; }
        let r = await buscar(USO_URL, { headers: { Authorization: 'Bearer ' + cred.accessToken, 'anthropic-beta': 'oauth-2025-04-20' } });
        if (POR_ARQUIVO && r.status === 403) { u.erro = ''; return u; }   // token de 1 ano não lê o uso: sem número, mas vivo
        if (r.status === 401 || r.status === 403) { u.erro = u.erro === 'precisa-entrar' ? 'precisa-entrar' : 'vencido'; return u; }
        if (r.status === 429) {
          const pediu = Number(r.headers && r.headers.get && r.headers.get('retry-after')) * 1000;
          u.pausa = Math.min(15 * 60000, Math.max(60000, pediu > 0 ? pediu : (u.pausa * 2 || 120000)));
          u.pausaAte = agora() + u.pausa; u.erro = 'muita-consulta';
          return u;
        }
        if (!r.ok) { u.erro = 'http-' + r.status; return u; }
        u.dados = await r.json(); u.quando = agora(); u.erro = ''; u.pausa = 0; u.pausaAte = 0;
        guardarUso(c.id, u.dados, u.quando);
        return u;
      } catch (e) { u.erro = 'falhou'; return u; }
      finally { u.voando = null; }
    })();
    return u.voando;
  }

  // número usado nas decisões: o maior entre sessão e semana. null = não sei.
  function resumoDe(id) {
    const u = usos.get(id), t = agora();
    if (!u || !u.dados) return { sessao: null, semana: null, quando: 0, erro: (u && u.erro) || '' };
    return { sessao: janela(u.dados.five_hour, t), semana: janela(u.dados.seven_day, t), quando: u.quando, erro: u.erro };
  }
  function pctDe(id) {
    if ((esgotadas.get(id) || 0) > agora()) return 100;
    const r = resumoDe(id);
    const v = [r.sessao, r.semana].filter(Boolean).map(j => j.pct);
    return v.length ? Math.max(...v) : null;
  }

  /* ---------- a troca ---------- */
  const ouvintes = [];
  let trocarEmAndamento = null;

  function definirAtiva(id, motivo, de) {
    cfg.ativa = id; salvarCfg();
    const para = achar(id);
    for (const f of ouvintes) { try { f({ de, para: id, paraEmail: para ? emailDe(para) : '', motivo }); } catch (e) { anota('contas-claude: ouvinte falhou:', e && e.message); } }
  }

  // pergunta curta para saber se a conta responde. Suspensa ou login morto ficam marcados
  async function testar(c, prazo = 90000) {
    let ok = false, texto = '';
    try {
      const cwd = path.join(os.tmpdir(), 'cockpit-testar-conta'); fs.mkdirSync(cwd, { recursive: true });
      const r = await rodarCli(['-p', 'responda so a palavra: pronto', '--model', 'haiku', '--max-turns', '1', '--output-format', 'json',
        '--no-session-persistence', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', 'project'],
      { env: envDaConta(c, buildEnv ? buildEnv() : process.env), timeout: prazo, cwd }) || {};
      let j = null; try { j = JSON.parse(r.out || ''); } catch {}
      ok = !!j && !j.is_error && /pronto/i.test(String(j.result || ''));
      texto = [j ? j.result : r.out, r.errout, r.err && r.err.message].filter(Boolean).join(' ');
    } catch (e) { texto = String((e && e.message) || e); }
    const erro = ok || SEM_REDE.test(texto) ? null : erroDeConta(texto, agora());
    if (ok) desmarcar(c.id);
    else {
      anota('contas-claude: a conta', c.id, 'não respondeu:', texto.slice(0, 160));
      if (erro && erro.tipo !== 'limite') await marcar(c, ESTADO_DO_ERRO[erro.tipo]);
    }
    return { ok, tipo: erro ? erro.tipo : '' };
  }

  // token em arquivo: sem Chaveiro nem leitura de uso, a conta prova que responde antes de receber a troca (vale 10 min)
  const testadas = new Map();
  async function contaResponde(c) {
    const t = testadas.get(c.id);
    if (t && agora() - t.quando < 10 * 60000) return t.ok;
    const { ok } = await testar(c);
    testadas.set(c.id, { ok, quando: agora() });
    return ok;
  }

  // garante que a conta responde (login vivo) antes de mandar o trabalho para ela
  async function prepararParaUso(c) {
    if (marcaDe(c.id)) { await lerUsoDaConta(c, true); if (marcaDe(c.id)) return false; }
    if (POR_ARQUIVO) {
      if (!(await lerCredencial(c))) return false;
      await lerUsoDaConta(c, true);
      return contaResponde(c);
    }
    prepararDir(c);
    const u = usoDe(c.id);
    await lerUsoDaConta(c, true);
    if (u.erro === 'vencido') {
      await renovarLogin(c);
      await lerUsoDaConta(c, true);
    }
    // login morto não recebe o trabalho: o chat cairia em "Failed to authenticate" e ficaria parado
    return !marcaDe(c.id) && !['vencido', 'sem-login', 'precisa-entrar'].includes(u.erro);
  }

  async function avaliar(motivo = 'perto-do-limite') {
    if (!cfg.auto || trocarEmAndamento) return null;
    const lista = todas();
    if (lista.length < 2) return null;
    const atual = contaAtiva();
    const pAtual = pctDe(atual.id);
    const caiu = !!marcaDe(atual.id);   // suspensa ou sem login: sai dela, gaste quanto for
    if (!caiu && (pAtual == null || pAtual < cfg.limite)) return null;
    if (caiu) motivo = 'conta-caiu';
    /* 07/12: a marca de "troca em andamento" só é tirada por quem a pôs, DEPOIS de a escolha terminar.
       Antes, com todas as outras contas cheias, a escolha acabava sem nenhum await: o finally limpava a
       marca e logo em seguida ela recebia a promessa já resolvida, que nunca mais saía. A troca
       automática morria até reabrir o Cockpit (04/12 e 07/12 ele trocou na mão). */
    const tarefa = escolherOutra(lista, atual, pAtual, motivo);
    trocarEmAndamento = tarefa;
    try { return await tarefa; } finally { if (trocarEmAndamento === tarefa) trocarEmAndamento = null; }
  }
  let semSaidaEm = 0;
  async function escolherOutra(lista, atual, pAtual, motivo) {
    // a atual caiu: qualquer outra viva que ainda não encheu é melhor do que ficar nela
    const teto = marcaDe(atual.id) ? 100 : cfg.limite;
    const candidatas = lista.filter(c => c.id !== atual.id && !marcaDe(c.id))
      .map(c => ({ c, p: pctDe(c.id) }))
      .filter(x => x.p == null || x.p < teto)
      .sort((a, b) => (a.p == null ? 50 : a.p) - (b.p == null ? 50 : b.p));
    for (const { c } of candidatas) {
      // o dado de uso pode estar velho ou faltando: confere agora, só da candidata
      if (!(await prepararParaUso(c))) continue;
      const p = pctDe(c.id);
      if (p != null && p >= teto) continue;
      definirAtiva(c.id, motivo, atual.id);
      return { de: atual.id, para: c.id, pctDe: pAtual, pctPara: p };
    }
    // fica registrado por que não trocou (no máximo 1 linha a cada 30 min)
    if (agora() - semSaidaEm > RENOVAR_ESPERA_MS) {
      semSaidaEm = agora();
      anota('contas-claude:', atual.id, 'em', pAtual + '%, sem outra conta livre:',
        lista.filter(c => c.id !== atual.id).map(c => c.id + '=' + (pctDe(c.id) == null ? '?' : pctDe(c.id) + '%') + (marcaDe(c.id) || usoDe(c.id).erro ? '/' + (marcaDe(c.id) || usoDe(c.id).erro) : '')).join(' '));
    }
    return null;
  }

  // o CLI relatou "limite batido" numa conversa: a conta está cheia, não importa o que a leitura diz
  async function limiteBateu(id) {
    esgotadas.set(id, agora() + ESGOTADA_MS);
    if (trocarEmAndamento) await trocarEmAndamento.catch(() => null);   // outro chat já pediu a troca: espera e segue junto
    if (id !== idAtiva()) return null;
    return avaliar('limite-batido');
  }

  // o chat relatou conta suspensa ou sem login: marca e, se for a em uso, passa para outra viva
  async function contaCaiu(id, tipo) {
    const c = achar(id);
    if (!c || !ESTADO_DO_ERRO[tipo]) return null;
    await marcar(c, ESTADO_DO_ERRO[tipo]);
    if (trocarEmAndamento) await trocarEmAndamento.catch(() => null);
    if (id !== idAtiva()) return null;
    return avaliar('conta-caiu');
  }

  /* ---------- rodada de leitura ---------- */
  function receberDaAtiva(id, d) {
    const u = usoDe(id);
    u.dados = d; u.quando = d.velho || agora(); u.erro = d.velho ? 'muita-consulta' : '';
    if (!d.velho) guardarUso(id, d, u.quando);
  }
  // ninguém avisa quando a suspensão acaba: pergunta de novo a cada 6 h (testar tira a marca se ela responder)
  async function conferirSuspensa(c) {
    const m = cfg.marcas[c.id];
    if (!m || m.estado !== 'suspensa' || agora() - (m.testada || m.quando || 0) < 6 * 3600000) return;
    m.testada = agora(); salvarCfg();
    await testar(c);
  }
  let usoDaAtivaFn = null, timer = null, primeiro = null;
  async function rodada() {
    const lista = todas();
    for (const c of lista) {
      try {
        if (cfg.marcas[c.id]) { await lerUsoDaConta(c, false); await conferirSuspensa(c); }   // só confere se entraram de novo (não renova)
        else if (c.id === idAtiva() && usoDaAtivaFn) {
          // a conta em uso é lida pelo mesmo caminho da faixa de uso do app (uma leitura só)
          const d = await usoDaAtivaFn();
          if (d && !d.limitado) receberDaAtiva(c.id, d);
        } else await lerUsoDaConta(c, false);
      } catch (e) { anota('contas-claude: leitura falhou:', e && e.message); }
    }
    // perto de bater: aquece as outras (renova login vencido) para a troca ser instantânea
    const pAtual = pctDe(idAtiva());
    if (pAtual != null && pAtual >= cfg.limite - 10) {
      for (const c of lista) if (c.id !== idAtiva() && usoDe(c.id).erro === 'vencido') await renovarLogin(c);
    }
    await avaliar();
    // o topo mostra o limite de cada conta: extra parada com login vencido renova (no máx. 1 vez a cada
    // 30 min). Vem por último para não atrasar a troca de quem está perto do limite.
    for (const c of lista) {
      if (c.dir && c.id !== idAtiva() && usoDe(c.id).erro === 'vencido' && await renovarLogin(c)) await lerUsoDaConta(c, true);
    }
  }
  function iniciar({ usoDaAtiva, aoTrocar, aoMudarEstado } = {}) {
    usoDaAtivaFn = usoDaAtiva || null;
    if (aoTrocar) ouvintes.push(aoTrocar);
    if (aoMudarEstado) mudouEstado.push(aoMudarEstado);
    if (timer || EH_WIN) return;
    limparPendentes();
    primeiro = setTimeout(() => { rodada().catch(() => {}); }, 20000);
    timer = setInterval(() => { rodada().catch(() => {}); }, RODADA_MS);
    if (primeiro.unref) primeiro.unref();
    if (timer.unref) timer.unref();
  }
  function parar() { clearTimeout(primeiro); clearInterval(timer); timer = null; }

  /* ---------- adicionar e tirar conta ---------- */
  function limparPendentes() {
    const antes = cfg.extras.length;
    cfg.extras = cfg.extras.filter(e => {
      if (!e.pendente) return true;
      if (agora() - (e.criadaEm || 0) < PENDENTE_VELHA_MS) return true;
      apagarDir(e.dir);
      return false;
    });
    if (cfg.extras.length !== antes) salvarCfg();
  }

  function nova(bin) {
    if (EH_WIN) return { error: 'Várias contas do Claude por aqui só no Mac.' };
    // só existe um login em andamento por vez: o que ficou pela metade é jogado fora
    for (const velha of cfg.extras.filter(e => e.pendente)) cancelar(velha.id);
    const id = 'c' + crypto.randomBytes(4).toString('hex');
    fs.mkdirSync(RAIZ, { recursive: true });
    const dir = path.join(fs.realpathSync(RAIZ), id);
    fs.mkdirSync(dir, { recursive: true });
    const c = { id, dir, pendente: true, criadaEm: agora() };
    prepararDir(c);
    cfg.extras.push(c); salvarCfg();
    const aspas = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'";
    return { id, dir, terminal: 'CLAUDE_CONFIG_DIR=' + aspas(dir) + ' ' + aspas(bin || claudeBin) + ' auth login' };
  }

  async function confirmar(id) {
    const e = cfg.extras.find(x => x.id === id);
    if (!e) return { error: 'Essa conta não está mais na lista.' };
    let email = emailDe(e);
    if (!email) email = await emailPorStatus(e);
    if (!email) email = await emailPorPerfil(e);
    if (!email) { return { error: 'O login não terminou. Tente de novo.' }; }
    const mesmo = (x) => String(x || '').toLowerCase() === email.toLowerCase();
    if (mesmo(emailDe(principal()))) {
      cancelar(id);
      return { error: 'O navegador entrou com ' + email + ', que já é a conta principal. No claude.ai, saia dessa conta (ou abra o link numa janela anônima), entre com a outra e vincule de novo.' };
    }
    // a mesma conta já era extra: é "entrar de novo" (login vencido). A pasta nova assume o lugar da velha.
    const velhas = cfg.extras.filter(x => x.id !== id && !x.pendente && (mesmo(emailDe(x)) || mesmo(x.email)));
    const eraAtiva = velhas.some(x => x.id === cfg.ativa);
    for (const v of velhas) {
      try { await new Promise((res) => execFile('security', ['delete-generic-password', '-s', servicoDe(v), '-a', usuario], () => res())); } catch {}
      cfg.extras = cfg.extras.filter(x => x.id !== v.id);
      apagarDir(v.dir); usos.delete(v.id); esgotadas.delete(v.id); delete cfg.marcas[v.id];
    }
    e.pendente = false; e.email = email;
    if (eraAtiva) cfg.ativa = id;
    salvarCfg();
    return { ok: true, id, email, deNovo: velhas.length > 0 };
  }
  function cancelar(id) {
    const e = cfg.extras.find(x => x.id === id);
    if (!e) return { ok: true };
    cfg.extras = cfg.extras.filter(x => x.id !== id);
    if (cfg.ativa === id) cfg.ativa = PRINCIPAL;
    delete cfg.marcas[id];
    salvarCfg();
    apagarDir(e.dir);
    usos.delete(id); esgotadas.delete(id);
    return { ok: true };
  }
  /* Remover: tira o login desta conta do Cockpit. A conta em si e as conversas continuam.
     O mesmo e-mail guardado em outra pasta sai junto, senão a conta reaparecia pela cópia. */
  async function remover(id) {
    const c = achar(id) || cfg.extras.find(x => x.id === id);
    if (!c) return { error: 'Conta não encontrada.' };
    if (c.principal && (POR_ARQUIVO || EH_WIN || !rodarCli)) return { error: 'Essa conta não sai por aqui.' };
    if (trocarEmAndamento) await trocarEmAndamento.catch(() => null);
    const email = String(emailDe(c) || c.email || '').toLowerCase();
    const sai = (x) => x.id === id || (!!email && String(emailDe(x) || x.email || '').toLowerCase() === email);
    const outras = todas().filter(x => !sai(x));
    const eraAtiva = sai(contaAtiva());
    if (c.principal) {
      try { await rodarCli(['auth', 'logout'], { env: envDaConta(c, buildEnv ? buildEnv() : process.env), timeout: 25000 }); } catch {}
      cacheEmail.clear();
      if (emailDe(c)) return { error: 'O Claude não saiu dessa conta. Tente de novo.' };
      delete cfg.marcas[PRINCIPAL]; usos.delete(PRINCIPAL); esgotadas.delete(PRINCIPAL);
      cfg.semPrincipal = true;
    }
    // era a em uso: passa para a que responde e está mais vazia ANTES de a pasta sumir
    if (eraAtiva) {
      const nota = (x) => (marcaDe(x.id) ? 1000 : 0) + (pctDe(x.id) == null ? 50 : pctDe(x.id));
      const nova = outras.sort((a, b) => nota(a) - nota(b))[0];
      definirAtiva(nova ? nova.id : PRINCIPAL, 'removida', id);
    }
    for (const e of cfg.extras.filter(sai)) {
      // sai do Chaveiro também: a pasta apagada deixaria o login órfão lá
      try { await new Promise((res) => execFile('security', ['delete-generic-password', '-s', servicoDe(e), '-a', usuario], () => res())); } catch {}
      cfg.removidas = [...cfg.removidas.filter(x => x !== e.id), e.id].slice(-30);
      cancelar(e.id);
    }
    salvarCfg();
    return { ok: true, email };
  }

  /* ---------- o que a tela e o motor consultam ---------- */
  // "Usar": só troca se a conta responder agora. Cheia responde (com o aviso de limite) e pode ser escolhida
  async function usar(id) {
    const c = achar(id);
    if (!c) return { error: 'Conta não encontrada.' };
    if (idAtiva() === id) return { ok: true };
    prepararDir(c);
    if (rodarCli) {
      const r = await testar(c, 60000);
      if (!r.ok && r.tipo !== 'limite') {
        return { error: r.tipo === 'suspensa' ? 'Conta suspensa.' : r.tipo === 'login' ? 'Essa conta precisa entrar de novo.' : 'A conta não respondeu.' };
      }
    }
    if (!achar(id)) return { error: 'Conta não encontrada.' };
    definirAtiva(id, 'manual', idAtiva());
    return { ok: true };
  }
  function ligarAuto(v) { cfg.auto = !!v; salvarCfg(); return { ok: true, auto: cfg.auto }; }

  function estado() {
    return {
      auto: cfg.auto, limite: cfg.limite, ativa: idAtiva(), mac: !EH_WIN,
      contas: todas().map(c => {
        const r = resumoDe(c.id);
        const e = estadoDe(c);
        // conta caída não mostra número. Nem a leitura vencida de janela que já virou: viraria "0%" numa conta que não respondeu
        const num = (j) => e || (j && r.erro === 'vencido' && j.reseta && j.reseta < agora()) ? null : j;
        return { id: c.id, principal: !!c.principal, email: c.principal ? emailDe(c) : (emailDe(c) || c.email),
          ativa: c.id === idAtiva(), sessao: num(r.sessao), semana: num(r.semana), quando: r.quando, erro: r.erro,
          estado: e, precisaEntrar: e === 'precisa-entrar', suspensa: e === 'suspensa',
          cheia: (esgotadas.get(c.id) || 0) > agora() };
      }),
    };
  }
  async function atualizarTudo() {
    for (const c of todas()) {
      if (cfg.marcas[c.id]) await lerUsoDaConta(c, false);
      else if (c.id === idAtiva() && usoDaAtivaFn) { try { const d = await usoDaAtivaFn(); if (d && !d.limitado) receberDaAtiva(c.id, d); } catch {} }
      else await lerUsoDaConta(c, false);
    }
    return estado();
  }

  // token da conta em uso, para a faixa de uso do app
  async function tokenDaAtiva(tokenPrincipal) {
    const c = contaAtiva();
    if (c.principal) return tokenPrincipal();
    const cred = await lerCredencial(c);
    return cred ? cred.accessToken : null;
  }

  return {
    PRINCIPAL,
    contaAtiva, achar, todas, envDaConta, prepararDir, juntarConectores, servicoDe, estado, atualizarTudo, tokenDaAtiva,
    ultimoUso,
    nova, confirmar, cancelar, remover, usar, ligarAuto, avaliar, limiteBateu, contaCaiu, marcaDe, desmarcar, iniciar, parar, rodada,
    emailDaConta: (id) => { const c = achar(id); return c ? (c.principal ? emailDe(c) : (c.email || emailDe(c))) : ''; },
    _: { usos, esgotadas, get cfg() { return cfg; }, recarregar() { cfg = lerCfg(); }, lerUsoDaConta, pctDe, lerCredencial, emailDe },
  };
}

module.exports = { criarContasClaude, COMPARTILHADOS };
