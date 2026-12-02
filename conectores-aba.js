'use strict';
/* ===================== CONECTORES POR ABA (leva 10, bloco B, 14/10/2026) =====================
   O dono tem uns 40 conectores (os da conta claude.ai e os deste Mac). Toda aba carregava todos:
   a IA nascia com mais de mil ferramentas para escolher, errava mais e gastava contexto. Agora
   cada aba escolhe quais conectores os chats dela carregam. O padrão continua sendo TODOS.

   Onde mora a escolha: cfg.conectoresPorPasta = { [chave da aba]: { desligados: [nomes] } }.
   A chave é a mesma da aba (clienteDe na tela): um apelido ou o agrupamento por cliente valem
   igual, e a escolha volta quando a aba é fechada e aberta de novo. Lista vazia = sem entrada.

   Como é aplicada, POR CHAT, na hora de subir o motor (nada de mexer na configuração global):
   - Claude: "deniedMcpServers" num --settings do próprio processo. Provado ao vivo no CLI
     2.1.300 em 14/10: o conector negado nem é aberto (some do mcp_servers do system/init, junto
     com as ferramentas), vale para os da conta claude.ai ("claude.ai Gmail"), os de plugin
     ("plugin:episodic-memory:episodic-memory") e o embutido ("claude-in-chrome"), também com
     --setting-sources project,local. O --disallowedTools só escondia as ferramentas (o conector
     subia igual) e o --strict-mcp-config derruba TODOS os da conta claude.ai — os dois ficaram
     de fora. Conversa retomada que já chamou ferramenta de um conector agora negado abre normal.
   - Codex: "mcp_servers.<nome>.enabled = false" no config da conversa (thread/start e
     thread/resume) e "features.apps = false" para os Apps da conta ChatGPT. Só para nome que
     existe no ~/.codex/config.toml: um nome que não está lá vira tabela sem transporte e o
     Codex recusa a conversa inteira ("invalid transport").
   - Gemini/ACP: o Cockpit não mexe nos conectores deles (hoje não há nenhum configurado).

   Módulo puro: recebe o texto dos arquivos e devolve objetos. Os testes rodam sem disco. */

const TETO_LISTA = 300;
const TETO_NOME = 200;
const ID_APPS_CHATGPT = 'codex:apps';
// nome que pode virar pedaço de chave do config do Codex (mcp_servers.<nome>.enabled)
const NOME_CODEX_SEGURO = /^[A-Za-z0-9_-]{1,80}$/;
const PRAZO_VISTO_MS = 30 * 24 * 60 * 60 * 1000;   // conector que sumiu há 30 dias sai da lista

const GRUPOS = Object.freeze([
  { id: 'conta', titulo: 'Da conta Claude' },
  { id: 'mac', titulo: 'Deste Mac' },
  { id: 'chatgpt', titulo: 'Da conta ChatGPT' },
]);

const EMBUTIDOS = { 'claude-in-chrome': 'Claude no Chrome', [ID_APPS_CHATGPT]: 'Apps do ChatGPT' };

/* "Só o essencial": o que ele usa em quase todo trabalho. O navegador é o Chrome (memória:
   "Navegador é sempre o Chrome"), a memória das conversas, o Google do dia a dia e o ClickUp.
   O resto (anúncios, design, bancos, robôs…) liga na aba que precisa. */
const ESSENCIAIS = [
  /^claude-in-chrome$/,
  /episodic-memory$/,
  /^claude\.ai (Gmail|Google Drive|Google Calendar|Google Docs|Google Sheets|ClickUp)$/,
];

const temChave = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/* lista de nomes limpa: texto, sem espaço sobrando, sem repetir, tamanho com teto */
function normalizarLista(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const visto = new Set();
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const n = x.trim();
    if (!n || n.length > TETO_NOME || visto.has(n)) continue;
    visto.add(n); out.push(n);
    if (out.length >= TETO_LISTA) break;
  }
  return out;
}

function desligadosDaChave(cfg, chave) {
  if (typeof chave !== 'string' || !chave) return [];
  const mapa = cfg && cfg.conectoresPorPasta;
  if (!temChave(mapa, chave)) return [];
  const e = mapa[chave];
  return normalizarLista(e && e.desligados);
}

/* devolve o mapa novo (não mexe no de entrada). Lista vazia apaga a entrada da aba. */
function gravarEscolha(mapa, chave, desligados) {
  const novo = (mapa && typeof mapa === 'object' && !Array.isArray(mapa)) ? { ...mapa } : {};
  if (typeof chave !== 'string' || !chave) return novo;
  const lista = normalizarLista(desligados);
  if (lista.length) novo[chave] = { desligados: lista };
  else delete novo[chave];
  return novo;
}

/* ---------------- Claude ---------------- */
function settingsClaude(desligados) {
  const nomes = normalizarLista(desligados).filter((n) => n !== ID_APPS_CHATGPT);
  if (!nomes.length) return null;
  return { deniedMcpServers: nomes.map((serverName) => ({ serverName })) };
}
/* junta a negação a um settings que já existe (o "sem bypass" é uma cópia do settings.json
   dele): o que já estava negado continua, sem repetir */
function juntarSettings(base, extra) {
  const b = (base && typeof base === 'object') ? { ...base } : {};
  if (!extra || !Array.isArray(extra.deniedMcpServers)) return b;
  const antes = Array.isArray(b.deniedMcpServers) ? b.deniedMcpServers.slice() : [];
  const ja = new Set(antes.map((x) => x && x.serverName).filter(Boolean));
  for (const x of extra.deniedMcpServers) if (x && x.serverName && !ja.has(x.serverName)) { antes.push(x); ja.add(x.serverName); }
  b.deniedMcpServers = antes;
  return b;
}
/* o CLI avisa no stderr cada conector da conta que ficou de fora. Não é erro: não pode virar
   recado vermelho nem entrar no motivo de uma queda. */
const RE_AVISO_NEGADO = /MCP server blocked by enterprise policy|blocked by enterprise policy \(allowedMcpServers\/deniedMcpServers\)/i;
function semAvisoDeNegado(texto) {
  return String(texto || '').split('\n').filter((l) => !RE_AVISO_NEGADO.test(l)).join('\n');
}

/* ---------------- Codex ---------------- */
/* nomes dos [mcp_servers.<nome>] do config.toml. Subtabela ([mcp_servers.x.env]) não é
   conector; nome entre aspas só entra se for seguro como pedaço de chave. "enabled = false"
   na própria tabela marca o que já está desligado na configuração dele. */
function lerCodexToml(texto) {
  const nomes = [];
  const desligadosNaConfig = new Set();
  let atual = null;
  for (const linhaCrua of String(texto || '').split('\n')) {
    const linha = linhaCrua.replace(/\s+#.*$/, '').trim();
    if (!linha || linha.startsWith('#')) continue;
    const tab = /^\[\s*([^\]]+?)\s*\]$/.exec(linha);
    if (tab) {
      atual = null;
      const m = /^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))$/.exec(tab[1]);
      if (m) {
        const nome = m[1] || m[2] || m[3];
        if (NOME_CODEX_SEGURO.test(nome) && !nomes.includes(nome)) nomes.push(nome);
        atual = nome;
      }
      continue;
    }
    if (atual && /^enabled\s*=\s*false$/.test(linha)) desligadosNaConfig.add(atual);
  }
  return { nomes, desligadosNaConfig: [...desligadosNaConfig] };
}
function configCodex(desligados, nomesCodex) {
  const existe = new Set(Array.isArray(nomesCodex) ? nomesCodex : []);
  const out = {};
  for (const n of normalizarLista(desligados)) {
    if (n === ID_APPS_CHATGPT) out['features.apps'] = false;
    else if (NOME_CODEX_SEGURO.test(n) && existe.has(n)) out['mcp_servers.' + n + '.enabled'] = false;
  }
  return out;
}

/* ---------------- o que existe (o catálogo da janelinha) ---------------- */
/* o nome do conector dentro do nome da ferramenta: mcp__<nome com tudo que não é letra,
   número, _ ou - trocado por _>__<ferramenta> ("claude.ai Gmail" → mcp__claude_ai_Gmail__…) */
const prefixoFerramenta = (nome) => 'mcp__' + String(nome).replace(/[^A-Za-z0-9_-]/g, '_') + '__';

function nomeAmigavel(id) {
  const s = String(id || '');
  if (temChave(EMBUTIDOS, s)) return EMBUTIDOS[s];
  if (/^claude\.ai\s+/i.test(s)) return s.replace(/^claude\.ai\s+/i, '');
  const pl = /^plugin:([^:]+):(.+)$/.exec(s);
  if (pl) return pl[2];
  return s;
}
function grupoDe(id) {
  const s = String(id || '');
  if (s === ID_APPS_CHATGPT) return 'chatgpt';
  if (/^claude\.ai\s/i.test(s)) return 'conta';
  return 'mac';
}
const essencial = (id) => ESSENCIAIS.some((re) => re.test(String(id || '')));

/* junta os conectores que um system/init do Claude mostrou à lista guardada. Conector negado
   numa aba não aparece no init dela, então a lista só cresce; o que não aparece em nenhum init
   há 30 dias sai. Ferramentas: conector ainda conectando ("pending") chega com zero, e aí vale
   a contagem anterior. */
function registrarVistos(antigos, init, agora = Date.now()) {
  const mapa = new Map();
  for (const v of Array.isArray(antigos) ? antigos : []) {
    if (v && typeof v.nome === 'string' && v.nome && v.nome.length <= TETO_NOME && agora - (Number(v.quando) || 0) < PRAZO_VISTO_MS) {
      mapa.set(v.nome, { nome: v.nome, ferramentas: Number(v.ferramentas) || 0, quando: Number(v.quando) || 0 });
    }
  }
  const antes = JSON.stringify([...mapa.values()].map((v) => [v.nome, v.ferramentas]));
  const servidores = init && Array.isArray(init.mcp_servers) ? init.mcp_servers : [];
  const ferramentas = init && Array.isArray(init.tools) ? init.tools.map(String) : [];
  for (const s of servidores.slice(0, TETO_LISTA)) {
    const nome = s && typeof s.name === 'string' ? s.name.trim() : '';
    if (!nome || nome.length > TETO_NOME) continue;
    const pre = prefixoFerramenta(nome);
    const n = ferramentas.filter((t) => t.startsWith(pre)).length;
    const velho = mapa.get(nome);
    mapa.set(nome, { nome, ferramentas: n || (velho ? velho.ferramentas : 0), quando: agora });
  }
  const lista = [...mapa.values()];
  const mudou = antes !== JSON.stringify(lista.map((v) => [v.nome, v.ferramentas]));
  return { lista, mudou };
}

/* Os nomes que valem para o Claude nesta pasta: os globais e os do projeto no ~/.claude.json
   e os do .mcp.json da pasta. Os da conta claude.ai, de plugin e o embutido só aparecem no
   system/init (lista "vistos"). */
function nomesClaudeLocais({ claudeJson, mcpJson, cwd } = {}) {
  const out = new Set();
  const pega = (o) => { if (o && typeof o === 'object') for (const k of Object.keys(o)) if (k && k.length <= TETO_NOME) out.add(k); };
  if (claudeJson && typeof claudeJson === 'object') {
    pega(claudeJson.mcpServers);
    if (cwd && claudeJson.projects && temChave(claudeJson.projects, cwd)) pega((claudeJson.projects[cwd] || {}).mcpServers);
  }
  if (mcpJson && typeof mcpJson === 'object') pega(mcpJson.mcpServers);
  return [...out];
}

/* O catálogo da janelinha: um item por conector, com o nome amigável, o grupo, os motores que
   ele alcança e se entra no "Só o essencial". Desligado na escolha, mas que sumiu da
   configuração, continua na lista (como desligado) para poder ser religado. */
function catalogo({ vistos = [], claudeLocais = [], codex = null, desligados = [] } = {}) {
  const itens = new Map();
  const add = (id, motor, ferramentas) => {
    if (typeof id !== 'string' || !id || id.length > TETO_NOME) return;
    const it = itens.get(id) || { id, nome: nomeAmigavel(id), grupo: grupoDe(id), motores: [], ferramentas: 0, essencial: essencial(id) };
    if (motor && !it.motores.includes(motor)) it.motores.push(motor);
    if (ferramentas > it.ferramentas) it.ferramentas = ferramentas;
    itens.set(id, it);
  };
  for (const v of Array.isArray(vistos) ? vistos : []) if (v && v.nome) add(v.nome, 'claude', Number(v.ferramentas) || 0);
  for (const n of Array.isArray(claudeLocais) ? claudeLocais : []) add(n, 'claude', 0);
  if (codex && Array.isArray(codex.nomes)) {
    const off = new Set(codex.desligadosNaConfig || []);
    for (const n of codex.nomes) if (!off.has(n)) add(n, 'codex', 0);
    add(ID_APPS_CHATGPT, 'codex', 0);
  }
  for (const n of normalizarLista(desligados)) if (!itens.has(n)) add(n, '', 0);
  const ordemGrupo = (g) => GRUPOS.findIndex((x) => x.id === g);
  return [...itens.values()].sort((a, b) => (ordemGrupo(a.grupo) - ordemGrupo(b.grupo))
    || a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
}

/* o "Só o essencial" de um catálogo: desliga tudo que não é essencial */
function desligadosDoEssencial(itens) {
  return (Array.isArray(itens) ? itens : []).filter((it) => it && !it.essencial).map((it) => it.id);
}

module.exports = {
  ID_APPS_CHATGPT, GRUPOS, ESSENCIAIS, TETO_LISTA,
  normalizarLista, desligadosDaChave, gravarEscolha,
  settingsClaude, juntarSettings, semAvisoDeNegado,
  lerCodexToml, configCodex,
  prefixoFerramenta, nomeAmigavel, grupoDe, essencial, registrarVistos, nomesClaudeLocais, catalogo, desligadosDoEssencial,
};
