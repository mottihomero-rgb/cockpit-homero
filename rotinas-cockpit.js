'use strict';
/* ================= Leva 12 (ideia 1 + 2): rotinas criadas pelo Cockpit (19/10/2026) =================
   O painel Rotinas só via e mexia no que já existia. Agora ele CRIA: "Nova rotina" pede nome, pasta,
   o que pedir, modelo e gatilho, e daqui sai
     ~/Library/LaunchAgents/com.cockpit.rotina.<slug>.plist     (o launchd chama na hora certa)
     ~/.cockpit/rotinas/<Nome da Rotina>/rotina.json                  (o que pedir, pasta, modelo…)
     ~/.cockpit/rotinas/<Nome da Rotina>/rodar.cjs                    (cópia do rotina-robo.js)
     ~/.cockpit/rotinas/<Nome da Rotina>/saida.log  e  Resultados/    (o que ele fez)
   O resultado de cada execução cai na Caixa de revisão (rotina-robo.js explica).
   A pasta leva o nome do jeito de sempre ("Resumo da Manhã"); o label leva o slug (sem espaço nem
   acento), porque é ele que vira caminho de domínio no launchctl.

   Os três gatilhos e a chave do launchd de cada um:
     horário        → StartCalendarInterval (todo dia em HH:MM, ou só nos dias marcados). O Mac
                      dormindo na hora roda quando acordar (é o launchd que faz isso);
     arquivo novo   → WatchPaths, e NÃO QueueDirectories. O QueueDirectories mantém o robô sendo
                      chamado ENQUANTO a pasta não estiver vazia — serve para fila que o robô esvazia.
                      A pasta dele (Downloads, a pasta de um cliente) não é fila: os arquivos ficam
                      lá, e o QueueDirectories viraria um laço sem fim, gastando a cota. O WatchPaths
                      chama uma vez por mudança; quem separa "arquivo novo" de "mudou outra coisa" é o
                      rodar.cjs (lista vistos.json = o retrato de antes do Claude; o que o robô grava
                      vai para Resultados/, e vigiar a pasta das rotinas ou uma acima dela é
                      recusado, como vigiar a pasta de trabalho, uma dentro dela ou uma acima;
                      3 rodadas seguidas só pelo que chegou durante a anterior = "possível laço"). ThrottleInterval de 30 s junta as rajadas (copiar 20 arquivos de
                      uma vez = um disparo só). Mesa, Documentos, Downloads e disco externo pedem
                      Acesso Total ao Disco para o node (o formulário avisa; sem ele a falha cai na
                      caixa e acende o selo);
     ao ligar o Mac → RunAtLoad (sobe no login). Carregar agora também dispararia: o rotina.json
                      leva "pularAte" (1 min) e a primeira vez de verdade é o próximo login. Religar
                      pelo painel (rotinas:ligar) também carrega: regrava o pularAte antes.

   Apagar só mexe no que é do Cockpit: label com o prefixo, .plist na pasta LaunchAgents DELE. O
   bootout tira da memória, o .plist e a pasta da rotina vão para a Lixeira (dá para voltar).

   Sem require('electron'): o main injeta disco, launchctl, lint e lixeira (o teste usa os seus, e
   nunca carrega nada no launchd de verdade). */

const pathPadrao = require('path');

const PREFIXO = 'com.cockpit.rotina.';
const RE_LABEL = /^com\.cockpit\.rotina\.[a-z0-9][a-z0-9-]{0,39}$/;
const MODELOS = [
  { id: 'sonnet', nome: 'Sonnet (padrão)' },
  { id: 'opus', nome: 'Opus' },
  { id: 'haiku', nome: 'Haiku' },
];
const TETO = Object.freeze({ nome: 60, prompt: 8000, caminho: 1024 });
const CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONECTIVOS = new Set(['de', 'do', 'da', 'dos', 'das', 'e', 'em', 'no', 'na', 'nos', 'nas', 'a', 'o', 'as', 'os', 'para', 'com', 'por', 'ao', 'à']);
const PULAR_AO_CARREGAR_MS = 60 * 1000;
// Windows: o Agendador não vigia pasta; a tarefa roda a cada N min e o robô confere o que é novo
const INTERVALO_PASTA_MIN = 2;

const ehDoCockpit = (label) => RE_LABEL.test(String(label || ''));

/* Windows (21/10/2026): as mesmas regras, com o Agendador de Tarefas no lugar do launchd (o
   agendador em si mora em rotinas-windows.js). Aqui só o que é comum: caminho com "\\" e sem
   diferença de maiúscula, a pasta do sistema (AppData no lugar de ~/Library) e os textos sem
   "Mac". Quem decide é o separador do path (o harness do main simula o Mac com path.posix) ou
   deps.windows, quando vem. No Mac nada muda: os ramos "Mac" abaixo são o código de antes. */
const ehWin = (deps) => (deps && typeof deps.windows === 'boolean' ? deps.windows : pathPadrao.sep === '\\');
// c é a própria base ou mora dentro dela (Windows: \ e sem diferença de maiúscula)
function dentroDe(base, c, win) {
  if (!win) return c === base || c.startsWith(base + '/');
  // o Windows aceita "/" e "\\" no mesmo caminho: compara tudo com "\\"
  const norm = (p) => String(p).toLowerCase().replace(/\//g, '\\');
  const b = norm(base).replace(/\\+$/, ''), x = norm(c);
  return x === b || x.startsWith(b + '\\');
}
const raizDoDisco = (c) => { try { return pathPadrao.parse(c).root === c; } catch { return false; } };

/* "Resumo da manhã!" → "resumo-da-manha" (o label: só a-z, 0-9 e hífen, até 40) */
function slugDe(nome) {
  return String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
}
/* "resumo da manhã" → "Resumo da Manhã" (regra de nome de pasta: cada palavra com maiúscula,
   conectivo curto minúsculo, sigla fica como está). Tira / : e o que o Finder não aceita bem. */
function nomeDePasta(nome) {
  const limpo = String(nome || '').replace(/[\/\\:*?"<>|]+/g, ' ').replace(CONTROLE, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return limpo.split(' ').map((w, i) => {
    if (!w) return w;
    if (w.length > 1 && w === w.toUpperCase() && /[A-ZÀ-Ý]/.test(w)) return w;   // sigla: IA, TSE, PAQ
    const m = w.toLowerCase();
    if (i > 0 && CONECTIVOS.has(m)) return m;
    if (w !== m && w.slice(1) !== w.slice(1).toLowerCase()) return w;           // marca: WhatsApp, ClickUp
    return m.charAt(0).toUpperCase() + m.slice(1);
  }).join(' ').slice(0, TETO.nome);
}

const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
function lerHora(h) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(h || '').trim());
  return m ? { hora: Number(m[1]), minuto: Number(m[2]) } : null;
}
function diasLimpos(d) {
  if (!Array.isArray(d)) return [];
  const s = [...new Set(d.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
  return s.length === 7 ? [] : s;   // os sete = todo dia
}
// "todo dia às 07:30" / "segunda, quarta às 09:00" / "quando chegar arquivo novo em X" / "ao ligar o Mac"
// (Windows: "ao entrar no Windows"; a pasta é conferida a cada INTERVALO_PASTA_MIN min, sem WatchPaths)
function descreverGatilho(g, comTil, win) {
  if (!g) return '';
  if (g.tipo === 'horario') {
    const hm = String(g.hora).padStart(2, '0') + ':' + String(g.minuto).padStart(2, '0');
    const dias = diasLimpos(g.dias);
    return (dias.length ? dias.map((x) => DIAS[x]).join(', ') : 'todo dia') + ' às ' + hm;
  }
  if (g.tipo === 'pasta') return 'quando chegar arquivo novo em ' + (comTil ? comTil(g.vigiar) : g.vigiar) + (win ? ' (confere a cada ' + INTERVALO_PASTA_MIN + ' min)' : '');
  if (g.tipo === 'ligar') return win ? 'ao entrar no Windows' : 'ao ligar o Mac';
  return '';
}

/* ---------------------------------------------------------------- conferir o pedido da tela
   Devolve { ok, rotina } ou { erro } em português. Tudo o que vem da tela é conferido aqui. */
function validarPedido(p0, deps) {
  const p = p0 && typeof p0 === 'object' ? p0 : {};
  const home = deps.home;
  const win = ehWin(deps);
  const maquina = win ? 'computador' : 'Mac';
  const dentroW = (base, c) => dentroDe(base, c, win);
  const ehPasta = (c) => { try { return deps.fs.statSync(c).isDirectory(); } catch { return false; } };
  const caminhoBom = (c) => typeof c === 'string' && pathPadrao.isAbsolute(c) && c.length <= TETO.caminho && !CONTROLE.test(c);
  const nome = String(p.nome || '').replace(CONTROLE, ' ').replace(/\s+/g, ' ').trim();
  if (nome.length < 2) return { erro: 'Dê um nome para a rotina (ex.: Resumo da manhã).' };
  if (nome.length > TETO.nome) return { erro: 'Nome comprido demais (até ' + TETO.nome + ' letras).' };
  const slug = slugDe(nome);
  if (!slug) return { erro: 'O nome precisa ter pelo menos uma letra ou número.' };
  const pasta = typeof p.pasta === 'string' ? pathPadrao.resolve(p.pasta) : '';
  if (!caminhoBom(pasta) || pasta === '/' || (win && raizDoDisco(pasta)) || !ehPasta(pasta)) return { erro: 'Escolha uma pasta que exista neste ' + maquina + ' para o robô trabalhar.' };
  const prompt = String(p.prompt || '').replace(/\r\n?/g, '\n').trim();
  if (!prompt) return { erro: 'Escreva o que o robô deve fazer.' };
  if (prompt.length > TETO.prompt) return { erro: 'O pedido passou de ' + TETO.prompt + ' letras.' };
  const modelo = MODELOS.some((m) => m.id === p.modelo) ? p.modelo : 'sonnet';
  const g0 = p.gatilho && typeof p.gatilho === 'object' ? p.gatilho : {};
  let gatilho;
  if (g0.tipo === 'horario') {
    const h = lerHora(g0.hora);
    if (!h) return { erro: 'Hora inválida: use HH:MM (ex.: 07:30).' };
    gatilho = { tipo: 'horario', hora: h.hora, minuto: h.minuto, dias: diasLimpos(g0.dias) };
  } else if (g0.tipo === 'pasta') {
    const v = typeof g0.vigiar === 'string' ? pathPadrao.resolve(g0.vigiar) : '';
    if (!caminhoBom(v) || !ehPasta(v)) return { erro: 'Escolha a pasta que o robô vai vigiar.' };
    const dentro = (base) => dentroW(base, v);
    if (v === '/' || v === home || (win && (raizDoDisco(v) || dentroW(home, v) && dentroW(v, home)))) return { erro: 'Vigiar a pasta pessoal inteira dispararia o tempo todo: escolha uma pasta mais específica.' };
    /* auditoria leva 12 (2): a pasta Resultados/ de cada rotina (onde o robô grava) mora dentro da
       pasta das rotinas: vigiar ela, ou uma pasta acima dela, faria cada resultado disparar de novo */
    if (deps.pastaRotinas) {
      const pr = pathPadrao.resolve(deps.pastaRotinas);
      if (dentro(pr) || (win ? dentroW(v, pr) : pr.startsWith(v + '/'))) return { erro: 'Essa pasta guarda os Resultados das rotinas (o que o robô grava): vigiar ela, ou uma pasta acima dela, faria cada resultado disparar a rotina de novo. Escolha outra.' };
    }
    /* checagem da auditoria leva 12 (1): o Claude roda DENTRO da pasta de trabalho e pode gravar em
       qualquer lugar dela. Se a pasta vigiada for a mesma, estiver dentro dela ou acima dela, o que o
       robô gravar (um .md ao lado de cada PDF) vira "arquivo novo" e dispara a rotina de novo: laço. */
    const real = (c) => { try { return deps.fs.realpathSync(c); } catch { return c; } };
    const vr = real(v), pt = real(pasta);
    const igual = win ? dentroW(vr, pt) && dentroW(pt, vr) : vr === pt;
    const vDentro = win ? dentroW(pt, vr) : vr.startsWith(pt + '/');
    if (igual || vDentro || (win ? dentroW(vr, pt) : pt.startsWith(vr + '/'))) {
      return { erro: igual ? 'A pasta vigiada não pode ser a mesma pasta onde o robô trabalha: o que ele gravar lá viraria "arquivo novo" e dispararia a rotina sem parar. Escolha pastas separadas.'
        : vDentro ? 'A pasta vigiada fica dentro da pasta onde o robô trabalha: o que ele gravar ali viraria "arquivo novo" e dispararia a rotina sem parar. Escolha uma pasta de trabalho que não contenha a vigiada.'
          : 'A pasta vigiada fica acima da pasta onde o robô trabalha: o que ele gravar viraria "arquivo novo" e dispararia a rotina sem parar. Escolha uma pasta vigiada fora da pasta de trabalho.' };
    }
    if (dentro(pathPadrao.join(home, '.cockpit')) || dentro(pathPadrao.join(home, win ? 'AppData' : 'Library'))) {
      return { erro: 'Essa pasta é do sistema ou do próprio Cockpit (o robô grava lá): escolha outra.' };
    }
    gatilho = { tipo: 'pasta', vigiar: v };
  } else if (g0.tipo === 'ligar') {
    gatilho = { tipo: 'ligar' };
  } else return { erro: 'Escolha quando a rotina roda.' };
  return { ok: true, rotina: { nome, slug, label: PREFIXO + slug, pastaNome: nomeDePasta(nome) || slug, pasta, prompt, modelo, gatilho, avisarCelular: p.avisarCelular === true } };
}

/* auditoria leva 12 (3): as pastas que o macOS protege (TCC). O launchd roda o node sem as
   permissões do Cockpit: vigiar uma delas precisa de Acesso Total ao Disco para o node. */
function pastasProtegidas(home, win) {
  // Windows: não há o "Acesso Total ao Disco"; o robô roda com o mesmo usuário e enxerga o que ele enxerga
  if (win === undefined ? pathPadrao.sep === '\\' : win) return [];
  return [
    { caminho: pathPadrao.join(home, 'Desktop'), nome: 'Mesa' },
    { caminho: pathPadrao.join(home, 'Documents'), nome: 'Documentos' },
    { caminho: pathPadrao.join(home, 'Downloads'), nome: 'Downloads' },
    { caminho: '/Volumes', nome: 'disco externo ou de rede' },
  ];
}
function pastaProtegida(caminho, home) {
  const c = String(caminho || '');
  return pastasProtegidas(home).find((p) => c === p.caminho || c.startsWith(p.caminho + '/')) || null;
}

/* ---------------------------------------------------------------- o .plist (XML na mão) */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function xmlDe(v, ind) {
  const i = '\t'.repeat(ind);
  if (v === true) return i + '<true/>';
  if (v === false) return i + '<false/>';
  if (typeof v === 'number' && Number.isInteger(v)) return i + '<integer>' + v + '</integer>';
  if (typeof v === 'string') return i + '<string>' + esc(v) + '</string>';
  if (Array.isArray(v)) return i + '<array>\n' + v.map((x) => xmlDe(x, ind + 1)).join('\n') + '\n' + i + '</array>';
  if (v && typeof v === 'object') {
    return i + '<dict>\n' + Object.keys(v).map((k) => i + '\t<key>' + esc(k) + '</key>\n' + xmlDe(v[k], ind + 1)).join('\n') + '\n' + i + '</dict>';
  }
  throw new Error('valor que não cabe no plist: ' + typeof v);
}
function dicionarioDoPlist(r, o) {
  const d = {
    Label: r.label,
    ProgramArguments: [o.node, o.runner],
    WorkingDirectory: r.pasta,
    // o launchd dá um PATH mínimo (/usr/bin:/bin:/usr/sbin:/sbin): o node e o claude vão por
    // caminho absoluto, e o PATH daqui serve para o que o Claude rodar no Bash
    EnvironmentVariables: { PATH: o.path, HOME: o.home },
    StandardOutPath: o.log,
    StandardErrorPath: o.log,
    ProcessType: 'Standard',
  };
  const g = r.gatilho;
  if (g.tipo === 'horario') {
    const dias = diasLimpos(g.dias);
    d.StartCalendarInterval = dias.length
      ? dias.map((w) => ({ Weekday: w, Hour: g.hora, Minute: g.minuto }))
      : [{ Hour: g.hora, Minute: g.minuto }];
  } else if (g.tipo === 'pasta') {
    d.WatchPaths = [g.vigiar];
    d.ThrottleInterval = 30;
  } else if (g.tipo === 'ligar') {
    d.RunAtLoad = true;
  }
  return d;
}
function plistDe(r, o) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + '<plist version="1.0">\n' + xmlDe(dicionarioDoPlist(r, o), 0) + '\n</plist>\n';
}

/* o PATH que o robô leva: o do node e o do claude primeiro, depois o de sempre do Mac */
function pathDoRobo(node, claude, extra, win) {
  if (win === undefined ? pathPadrao.sep === '\\' : win) {
    // Windows: ";" separa, e "C:" faz parte do caminho (o filtro do ":" abaixo apagaria tudo)
    const sistema = (extra && extra.sistema) || 'C:\\Windows';
    const pw = pathPadrao.win32 || pathPadrao;   // só texto: vale montar o PATH do Windows em qualquer máquina
    const dirsW = [pw.dirname(node), pw.dirname(claude), ...((extra && extra.pastas) || (Array.isArray(extra) ? extra : [])),
      pw.join(sistema, 'System32'), sistema, pw.join(sistema, 'System32', 'Wbem'), pw.join(sistema, 'System32', 'WindowsPowerShell', 'v1.0')];
    const vistos = new Set();
    return dirsW.filter((d) => {
      if (!d || !pw.isAbsolute(d) || d.includes(';')) return false;
      const k = d.toLowerCase(); if (vistos.has(k)) return false; vistos.add(k); return true;
    }).join(';');
  }
  const dirs = [pathPadrao.dirname(node), pathPadrao.dirname(claude), ...(extra || []), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set(dirs.filter((d) => d && pathPadrao.isAbsolute(d) && !d.includes(':')))].join(':');
}

/* o node de caminho absoluto, na hora de criar: o do PATH dele (shell de login) ou os lugares de
   sempre. Fica o link (~/.local/bin/node), não o destino: atualizar o node troca o destino e o link
   continua valendo. */
function acharNode({ fs, home, path: PATH, env, windows }) {
  if (windows === undefined ? pathPadrao.sep === '\\' : windows) return acharNodeWindows({ fs, home, path: PATH, env: env || {} });
  const cands = [];
  for (const d of String(PATH || '').split(':')) if (d && pathPadrao.isAbsolute(d)) cands.push(pathPadrao.join(d, 'node'));
  cands.push(pathPadrao.join(home, '.local/bin/node'), '/opt/homebrew/bin/node', '/usr/local/bin/node');
  for (const c of cands) {
    try { const st = fs.statSync(c); if (st.isFile() && (st.mode === undefined || (st.mode & 0o111))) return c; } catch {}
  }
  return '';
}

/* Windows: o node.exe do PATH (";") ou dos lugares do instalador oficial, do nvm-windows, do Volta
   e do Scoop. Fica o caminho por onde ele foi achado (o "link" do nvm, não a versão de dentro). */
function acharNodeWindows({ fs, home, path: PATH, env }) {
  const cands = [];
  for (const d of String(PATH || '').split(';')) if (d && pathPadrao.isAbsolute(d)) cands.push(pathPadrao.join(d, 'node.exe'));
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const local = env.LOCALAPPDATA || pathPadrao.join(home, 'AppData', 'Local');
  if (env.NVM_SYMLINK) cands.push(pathPadrao.join(env.NVM_SYMLINK, 'node.exe'));
  cands.push(pathPadrao.join(pf, 'nodejs', 'node.exe'), pathPadrao.join(local, 'Programs', 'nodejs', 'node.exe'),
    pathPadrao.join(local, 'Volta', 'bin', 'node.exe'), pathPadrao.join(home, 'scoop', 'apps', 'nodejs', 'current', 'node.exe'),
    pathPadrao.join(home, 'scoop', 'apps', 'nodejs-lts', 'current', 'node.exe'), pathPadrao.join(home, '.local', 'bin', 'node.exe'));
  for (const c of cands) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return '';
}

/* ---------------------------------------------------------------- as rotinas que já existem
   Lê ~/.cockpit/rotinas/<Nome>/rotina.json de cada pasta. label → { dir, nome, gatilho, ... } */
function lerRegistro({ fs, pastaRotinas }) {
  const mapa = new Map();
  let nomes = [];
  try { nomes = fs.readdirSync(pastaRotinas); } catch { return mapa; }
  for (const n of nomes) {
    if (n.startsWith('.')) continue;
    const dir = pathPadrao.join(pastaRotinas, n);
    try {
      const j = JSON.parse(fs.readFileSync(pathPadrao.join(dir, 'rotina.json'), 'utf8'));
      if (j && ehDoCockpit(j.label)) mapa.set(j.label, { dir, nome: String(j.nome || ''), gatilho: j.gatilho || null, modelo: j.modelo || '', pasta: j.pasta || '', avisarCelular: j.avisarCelular === true });
    } catch {}
  }
  return mapa;
}

/* ---------------------------------------------------------------- criar
   deps: { fs, home, uid, pastaAgents, pastaRotinas, pastaRevisao, runnerFonte, node, claude, pathExtra,
           launchctl(args) -> {err,out,errout}, lint(arquivo) -> {err,out}, agora(), carregar } */
async function criar(pedido, deps) {
  const fs = deps.fs;
  const v = validarPedido(pedido, deps);
  if (!v.ok) return { error: v.erro };
  const r = v.rotina;
  if (!deps.node) return { error: 'Não achei o node neste Mac: o robô precisa dele para rodar.' };
  if (!deps.claude) return { error: 'Não achei o Claude neste Mac.' };
  const plist = pathPadrao.join(deps.pastaAgents, r.label + '.plist');
  if (fs.existsSync(plist)) return { error: 'Já existe uma rotina chamada "' + r.nome + '". Escolha outro nome ou apague a antiga.' };
  const dir = pathPadrao.join(deps.pastaRotinas, r.pastaNome);
  if (fs.existsSync(dir)) {
    let dono = '';
    try { dono = JSON.parse(fs.readFileSync(pathPadrao.join(dir, 'rotina.json'), 'utf8')).label; } catch {}
    if (dono !== r.label || fs.existsSync(pathPadrao.join(dir, 'rodar.cjs'))) return { error: 'Já existe a pasta "' + r.pastaNome + '" em ~/.cockpit/rotinas. Escolha outro nome.' };
  }
  const runner = pathPadrao.join(dir, 'rodar.cjs');
  const log = pathPadrao.join(dir, 'saida.log');
  const PATH = pathDoRobo(deps.node, deps.claude, deps.pathExtra);
  const agora = (deps.agora || Date.now)();
  const cfg = {
    versao: 1, criadaEm: new Date(agora).toISOString(), label: r.label, slug: r.slug, nome: r.nome, pasta: r.pasta,
    prompt: r.prompt, modelo: r.modelo, gatilho: r.gatilho, avisarCelular: r.avisarCelular,
    claude: deps.claude, path: PATH, home: deps.home, revisao: deps.pastaRevisao, esperaMaxMin: 30, tetoMin: 90,
    ...(r.gatilho.tipo === 'ligar' ? { pularAte: agora + PULAR_AO_CARREGAR_MS } : {}),
  };
  const desfazer = () => {
    try { fs.unlinkSync(plist); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  try {
    fs.mkdirSync(pathPadrao.join(dir, 'Resultados'), { recursive: true });
    fs.writeFileSync(runner, fs.readFileSync(deps.runnerFonte));
    try { fs.writeFileSync(pathPadrao.join(dir, 'registro.js'), fs.readFileSync(pathPadrao.join(pathPadrao.dirname(deps.runnerFonte), 'registro.js'))); } catch {}   // a máscara do saida.log
    try { fs.chmodSync(runner, 0o755); } catch {}
    fs.writeFileSync(pathPadrao.join(dir, 'rotina.json'), JSON.stringify(cfg, null, 2) + '\n');
    // pasta vigiada: o que já está lá agora não é "novo"
    if (r.gatilho.tipo === 'pasta') {
      const robo = require(deps.runnerFonte);
      fs.writeFileSync(pathPadrao.join(dir, 'vistos.json'), JSON.stringify({ nomes: robo.fotoDaPasta(r.gatilho.vigiar, fs) }, null, 2));
    }
    fs.mkdirSync(deps.pastaAgents, { recursive: true });
    const tmp = plist + '.tmp';
    fs.writeFileSync(tmp, plistDe(r, { node: deps.node, runner, path: PATH, home: deps.home, log }));
    if (deps.lint) {
      const l = await deps.lint(tmp);
      if (l && l.err) { try { fs.unlinkSync(tmp); } catch {} desfazer(); return { error: 'O arquivo da rotina saiu com defeito (plutil recusou).' }; }
    }
    fs.renameSync(tmp, plist);
  } catch (e) {
    desfazer();
    return { error: 'Não consegui gravar a rotina: ' + String((e && e.message) || e).slice(0, 160) };
  }
  if (deps.carregar !== false && deps.launchctl) {
    const alvo = 'gui/' + deps.uid + '/' + r.label;
    // uma rotina antiga com o mesmo nome pode ter ficado "desligada" no launchd: liga antes
    try { await deps.launchctl(['enable', alvo]); } catch {}
    const b = await deps.launchctl(['bootstrap', 'gui/' + deps.uid, plist]);
    if (b && b.err) {
      desfazer();
      const s = (String(b.out || '') + ' ' + String(b.errout || '')).trim();
      return { error: 'O launchd não aceitou a rotina' + (s ? ': ' + s.slice(0, 160) : '.') };
    }
  }
  return { ok: true, label: r.label, nome: r.nome, dir, plist, quando: descreverGatilho(r.gatilho) };
}

/* ---------------------------------------------------------------- religar e "rodar agora"
   auditoria leva 12 (7): religar pelo painel faz bootstrap, e o RunAtLoad dispara na hora (gasta
   cota). A rotina "ao ligar o Mac" ganha de novo o pularAte (1 min) antes. Devolve true se gravou. */
function adiarAoReligar(label, { fs, pastaRotinas, agora }) {
  const reg = lerRegistro({ fs, pastaRotinas }).get(String(label || ''));
  if (!reg || !reg.gatilho || reg.gatilho.tipo !== 'ligar') return false;
  const arq = pathPadrao.join(reg.dir, 'rotina.json');
  const j = JSON.parse(fs.readFileSync(arq, 'utf8'));
  j.pularAte = (agora || Date.now)() + PULAR_AO_CARREGAR_MS;
  const tmp = arq + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n');
  fs.renameSync(tmp, arq);
  return true;
}
/* auditoria leva 12 (8): "Rodar agora" numa rotina de pasta sem arquivo novo não fazia nada e
   não dizia. true = é rotina de pasta e a pasta não tem nome que o robô ainda não viu (aí a tela
   diz "nada novo na pasta"). Sem vistos.json ou sem leitura: false (o robô decide e avisa). */
function nadaNovoNaPasta(label, { fs, pastaRotinas, robo }) {
  const reg = lerRegistro({ fs, pastaRotinas }).get(String(label || ''));
  if (!reg || !reg.gatilho || reg.gatilho.tipo !== 'pasta' || !reg.gatilho.vigiar) return false;
  let vistos;
  try { vistos = JSON.parse(fs.readFileSync(pathPadrao.join(reg.dir, 'vistos.json'), 'utf8')).nomes; } catch { return false; }
  if (!Array.isArray(vistos)) return false;
  let agora;
  try { agora = robo.fotoDaPasta(reg.gatilho.vigiar, fs); } catch { return false; }
  return robo.novosArquivos(vistos, agora).length === 0;
}

/* ---------------------------------------------------------------- apagar
   deps: { fs, uid, pastaAgents, pastaRotinas, launchctl, lixeira(caminho) -> Promise } */
async function apagar(label, deps) {
  const fs = deps.fs;
  const l = String(label || '');
  if (!ehDoCockpit(l)) return { error: 'Só dá para apagar daqui as rotinas que o Cockpit criou.' };
  const plist = pathPadrao.join(deps.pastaAgents, l + '.plist');
  const reg = lerRegistro(deps).get(l) || null;
  if (!fs.existsSync(plist) && !reg) return { error: 'Não achei essa rotina: atualize a lista.' };
  if (deps.launchctl) {
    const r = await deps.launchctl(['bootout', 'gui/' + deps.uid + '/' + l]);
    const s = String((r && r.out) || '') + ' ' + String((r && r.errout) || '');
    if (r && r.err && !/No such process|not find|Could not find|not loaded|Boot-out failed: 3|Input\/output error/i.test(s)) {
      return { error: 'O launchd não deixou tirar a rotina: ' + s.trim().slice(0, 160) };
    }
  }
  const tirar = async (c) => {
    if (!fs.existsSync(c)) return;
    if (deps.lixeira) { try { await deps.lixeira(c); return; } catch {} }
    let pasta = false;
    try { pasta = fs.statSync(c).isDirectory(); } catch {}
    if (pasta) fs.rmSync(c, { recursive: true, force: true }); else fs.unlinkSync(c);
  };
  try {
    await tirar(plist);
    if (reg && reg.dir && (pathPadrao.sep === '/' ? reg.dir.startsWith(deps.pastaRotinas + '/') : dentroDe(deps.pastaRotinas, reg.dir, true) && reg.dir.length > deps.pastaRotinas.length)) await tirar(reg.dir);
  } catch (e) { return { error: 'Tirei do launchd, mas não consegui apagar os arquivos: ' + String((e && e.message) || e).slice(0, 160) }; }
  return { ok: true };
}

/* ---------------------------------------------------------------- ideia 2: o modelo "Resumo da manhã"
   Só LÊ: a caixa de revisão, o log do Cockpit, as conversas mexidas desde ontem e os logs das
   rotinas. Nada sai do Mac. O resultado cai na caixa e, com o aviso ligado, vai um aviso curto. */
function modeloResumoDaManha({ home, logCockpit, windows }) {
  // o modelo do Mac é sempre com "/" (no Mac é o mesmo path; o teste do Windows também confere este texto)
  const h = (c) => (pathPadrao.posix || pathPadrao).join(home, c);
  if (windows === undefined ? pathPadrao.sep === '\\' : windows) return modeloResumoDaManhaWindows({ home, logCockpit });
  const prompt = [
    'Monte o resumo da manhã: o que aconteceu neste Mac desde ontem nesta mesma hora.',
    '',
    'Leia (só leia: não mude, não mova e não apague nada):',
    '1. A Caixa de revisão: os arquivos .json em ' + h('.cockpit/revisao') + ' (ignore a subpasta "arquivo"). Cada um é algo que um robô produziu ou onde falhou e que ainda espera decisão.',
    '2. O log do Cockpit: ' + logCockpit + ' (as últimas 400 linhas; ele mostra chats, turnos, rotinas e erros).',
    '3. As conversas do Claude mexidas nas últimas 24 horas: os .jsonl em ' + h('.claude/projects') + ' (find -mtime -1). Leia só o começo e o fim de cada um: o assunto e onde parou.',
    '4. O que as rotinas fizeram: ' + h('.cockpit/rotinas') + '/*/saida.log (as últimas linhas de cada).',
    '',
    'Responda em português simples, curto, em tópicos:',
    '- O que foi feito (um chat ou robô por linha)',
    '- O que falhou ou parou',
    '- Pendências da Caixa de revisão (o que espera decisão)',
    '- O primeiro passo que eu sugiro para hoje',
    '',
    'Regras: NÃO envie mensagem, e-mail, WhatsApp, Telegram nem publique nada; não chame serviço de fora. '
      + 'Só leia e responda aqui. Se algo não der para ler, diga o quê e siga com o resto.',
  ].join('\n');
  return { nome: 'Resumo da manhã', pasta: home, prompt, modelo: 'sonnet', gatilho: { tipo: 'horario', hora: '07:30', dias: [] }, avisarCelular: true };
}

// o mesmo modelo no Windows: caminhos com "\\", sem "Mac" e sem o find do Unix
function modeloResumoDaManhaWindows({ home, logCockpit }) {
  const h = (...c) => pathPadrao.join(home, ...c);
  const prompt = [
    'Monte o resumo da manhã: o que aconteceu neste computador desde ontem nesta mesma hora.',
    '',
    'Leia (só leia: não mude, não mova e não apague nada):',
    '1. A Caixa de revisão: os arquivos .json em ' + h('.cockpit', 'revisao') + ' (ignore a subpasta "arquivo"). Cada um é algo que um robô produziu ou onde falhou e que ainda espera decisão.',
    '2. O log do Cockpit: ' + logCockpit + ' (as últimas 400 linhas; ele mostra chats, turnos, rotinas e erros).',
    '3. As conversas do Claude mexidas nas últimas 24 horas: os .jsonl em ' + h('.claude', 'projects') + ' (os modificados nas últimas 24 horas). Leia só o começo e o fim de cada um: o assunto e onde parou.',
    '4. O que as rotinas fizeram: o saida.log de cada pasta em ' + h('.cockpit', 'rotinas') + ' (as últimas linhas de cada).',
    '',
    'Responda em português simples, curto, em tópicos:',
    '- O que foi feito (um chat ou robô por linha)',
    '- O que falhou ou parou',
    '- Pendências da Caixa de revisão (o que espera decisão)',
    '- O primeiro passo que eu sugiro para hoje',
    '',
    'Regras: NÃO envie mensagem, e-mail, WhatsApp, Telegram nem publique nada; não chame serviço de fora. '
      + 'Só leia e responda aqui. Se algo não der para ler, diga o quê e siga com o resto.',
  ].join('\n');
  return { nome: 'Resumo da manhã', pasta: home, prompt, modelo: 'sonnet', gatilho: { tipo: 'horario', hora: '07:30', dias: [] }, avisarCelular: true };
}

module.exports = { PREFIXO, RE_LABEL, MODELOS, ehDoCockpit, slugDe, nomeDePasta, lerHora, descreverGatilho, validarPedido,
  dicionarioDoPlist, plistDe, pathDoRobo, acharNode, lerRegistro, criar, apagar, modeloResumoDaManha,
  pastasProtegidas, pastaProtegida, adiarAoReligar, nadaNovoNaPasta,
  // Windows (rotinas-windows.js usa)
  ehWin, dentroDe, diasLimpos, PULAR_AO_CARREGAR_MS, INTERVALO_PASTA_MIN, acharNodeWindows };
