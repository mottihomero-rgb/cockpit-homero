'use strict';
/* ================= Leva 12 (2 + ideia 1): o robô de uma rotina criada pelo Cockpit =================
   Este arquivo NÃO roda dentro do Cockpit. Na hora de criar a rotina, o Cockpit copia ele para
   ~/.cockpit/rotinas/<Nome da Rotina>/rodar.cjs, ao lado do rotina.json (o que pedir, a pasta, o
   modelo). Quem chama é o launchd (o .plist em ~/Library/LaunchAgents), com o node de caminho
   absoluto: `node rodar.cjs`. Só usa o que vem com o node — a cópia tem de rodar sozinha, mesmo com
   o Cockpit fechado, atualizado ou apagado.

   "Robô sem ninguém" (item 2): o Claude roda em `claude -p` com
     --permission-prompts none          o que pediria permissão é NEGADO na hora (ninguém responde);
                                        o modo de permissão dele (settings) decide o resto;
     CLAUDE_CODE_RETRY_WATCHDOG=1       limite de uso ou sobrecarga (429/529) espera e tenta de novo,
     ..._MAX_WAIT_MS / _MAX_USAGE_LIMIT_WAIT_MS   com teto: se o limite só volta depois de N min
                                        (padrão 30), desiste em vez de ficar horas parado;
     CLAUDE_CODE_HOST_SCHEDULED_RUN=1   o CLI sabe que é execução agendada de um host local.
   A trava de segurança global (~/.claude/travas, hook PreToolUse no settings.json) continua
   valendo: hook roda no -p também (só o --bare pula hook, e aqui não tem --bare). Quando ela
   responde "perguntar", o --permission-prompts none transforma em "negado".

   No fim grava UM item na Caixa de revisão (~/.cockpit/revisao/cockpit-rotina-<slug>-<hora>.json)
   com o resultado ou o motivo da falha, e o texto inteiro em Resultados/<hora>.md. A saída do
   processo vai para saida.log (o .plist manda), que o painel Rotinas mostra no "Ver log".
   Sai SEMPRE com 0 quando o Claude falha: a falha já virou item na caixa, e um código de erro faria
   o Cockpit montar um SEGUNDO item igual ("rotina falhou"). Código ≠ 0 só quando este próprio
   arquivo quebra (sem rotina.json, por exemplo) — aí é o painel Rotinas que acusa — e quando a
   pasta vigiada não pode ser lida (77 = sem permissão do macOS, 66 = a pasta sumiu): o item na
   caixa sai daqui (no máximo um por dia por rotina, falha-leitura.json) e o código acende o selo
   de falha do painel; o main marca essa falha como "já na caixa" para não montar o segundo item.

   Gatilho "arquivo novo numa pasta" (WatchPaths): o launchd chama a cada mudança na pasta, e não diz
   o que mudou. Por isso aqui se guarda a lista de nomes (vistos.json) e só roda o Claude quando há
   NOME NOVO. Auditoria leva 12 (2): a lista gravada no fim é o retrato de ANTES do Claude (com os
   arquivos desta rodada), nunca um retrato novo — um arquivo que chegasse ENQUANTO o Claude
   trabalhava virava "visto" sem nunca ser processado. O que o robô grava vai para Resultados/
   (o pedido diz isso a ele), e o Cockpit não deixa vigiar a pasta das rotinas nem uma acima dela:
   é isso que impede o laço.
   Checagem da auditoria leva 12 (1): o Claude roda DENTRO da pasta de trabalho e pode gravar onde
   quiser; o formulário recusa a vigiada igual, dentro ou acima da de trabalho, mas o robô se defende
   também. No fim de cada rodada tira um retrato de DEPOIS: o que surgiu na pasta vigiada durante a
   rodada vai para vistos.json › durante (não vira "visto", é processado na próxima). Se a rodada
   seguinte foi disparada SÓ por arquivos dessa lista, conta uma "seguida"; passadas
   SEGUIDAS_SO_DURANTE seguidas, para: não roda o Claude, marca tudo como visto e publica na caixa
   "parei: possível laço". Um arquivo que chega fora de uma rodada zera a conta. */

const fsPadrao = require('fs');
const path = require('path');
const childProcess = require('child_process');
// a máscara do registro vai junto na pasta do robô; se faltar (pasta antiga), o robô roda igual
let mascarar = (t) => t;
try { mascarar = require(path.join(__dirname, 'registro.js')).mascarar; } catch {}

const VERSAO = 1;
const MIN = 60 * 1000;
// arquivo pela metade (download, editor) ou escondido não é "arquivo novo". 22/10/2026: o Windows
// tem os seus .DS_Store (desktop.ini quando a pasta é personalizada, Thumbs.db/ehthumbs.db de
// miniatura, que o Explorer ou o OneDrive criam DEPOIS do primeiro retrato) e os pela-metade do
// Opera (.opdownload) e do WinSCP/FileZilla (.filepart): sem isso, cada um gastava uma rodada do
// Claude. Sem diferenciar maiúscula (o Windows grava THUMBS.DB em pasta antiga).
const IGNORAR = /^\.|^~\$|^(?:desktop\.ini|thumbs\.db|ehthumbs\.db)$|\.(?:tmp|part|partial|crdownload|download|swp|icloud|opdownload|filepart)$/i;
const TETO_VISTOS = 5000;
const TETO_RESUMO = 1800;
const GUARDAR_NA_CAIXA = 10;     // itens desta rotina ainda abertos na caixa; os mais velhos vão para arquivo/
// pasta vigiada sem leitura: o código de saída que acende o selo de falha (EX_NOPERM / EX_NOINPUT)
const SAIDA_SEM_PERMISSAO = 77;
const SAIDA_SEM_PASTA = 66;
// rodadas seguidas disparadas só pelo que chegou DURANTE a rodada anterior (o próprio robô gravando?)
const SEGUIDAS_SO_DURANTE = 3;
const SEM_NINGUEM = 'Você está rodando sozinho, numa rotina agendada do Cockpit: ninguém vai ler perguntas nem aprovar nada agora. '
  + 'O que pedir permissão será negado. Não pergunte: faça o que der e, no fim, diga em português simples o que fez, o que não conseguiu e por quê.';

/* Windows (21/10/2026): quem chama é o Agendador de Tarefas (rotinas-windows.js), pelo rodar.vbs com a
   janela escondida. Muda pouco: o log é gravado daqui (o Agendador não tem StandardOutPath), o claude
   do npm (.cmd) passa pelo cmd.exe, o PATH vai na chave que o Windows já usa ("Path") e, na rotina de
   pasta (o Agendador chama a cada 2 min, "sondagem"), o "nada novo" não escreve no log nem na lista. */
const EH_WIN = process.platform === 'win32';

const agoraIso = (t) => new Date(t).toISOString();
function carimbo(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}
function linhaDeLog(t, txt) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return '[' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '] ' + txt;
}

/* ---------------------------------------------------------------- a pasta vigiada */
function fotoDaPasta(pasta, fs) {
  const nomes = [];
  for (const e of fs.readdirSync(pasta, { withFileTypes: true })) {
    if (!e.isFile() || IGNORAR.test(e.name)) continue;
    nomes.push(e.name);
    if (nomes.length >= TETO_VISTOS) break;
  }
  return nomes.sort();
}
const novosArquivos = (antes, agora) => { const a = new Set(antes || []); return (agora || []).filter((n) => !a.has(n)); };
function lerVistos(arq, fs) {
  try { const j = JSON.parse(fs.readFileSync(arq, 'utf8')); return Array.isArray(j.nomes) ? j.nomes.filter((x) => typeof x === 'string') : null; } catch { return null; }
}
// checagem da auditoria leva 12 (1): o que chegou durante a rodada anterior e quantas seguidas foram só disso
function lerLaco(arq, fs) {
  try {
    const j = JSON.parse(fs.readFileSync(arq, 'utf8'));
    return { durante: Array.isArray(j.durante) ? j.durante.filter((x) => typeof x === 'string') : [], seguidas: Math.max(0, Math.floor(Number(j.seguidas) || 0)) };
  } catch { return { durante: [], seguidas: 0 }; }
}
function gravarJson(arq, obj, fs) {
  const tmp = arq + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, arq);
}

/* ---------------------------------------------------------------- o pedido e o comando */
function montarPedido(cfg, novos, dir) {
  let t = String(cfg.prompt || '').trim();
  if (novos && novos.length) {
    t += '\n\nArquivos novos na pasta ' + cfg.gatilho.vigiar + ':\n' + novos.slice(0, 50).map((n) => '- ' + n).join('\n');
    if (novos.length > 50) t += '\n- …e mais ' + (novos.length - 50);
    // auditoria leva 12 (2): gravar na pasta vigiada dispararia a rotina de novo
    if (dir) t += '\n\nSe precisar gravar algum arquivo, grave em ' + path.join(dir, 'Resultados') + '. Nunca grave na pasta vigiada: o que aparece lá dispara esta rotina de novo.';
  }
  return t;
}
/* auditoria leva 12 (3): a pasta vigiada não pôde ser lida. O launchd roda o node sem as permissões
   do Cockpit: Mesa, Documentos, Downloads e disco externo pedem Acesso Total ao Disco para o node. */
function motivoSemLeitura(e, pasta) {
  const cod = e && e.code;
  if (cod === 'ENOENT' || cod === 'ENOTDIR') return { codigo: SAIDA_SEM_PASTA, motivo: 'a pasta vigiada não existe mais (' + pasta + ')' };
  if ((cod === 'EPERM' || cod === 'EACCES') && EH_WIN) {
    return { codigo: SAIDA_SEM_PERMISSAO, motivo: 'o Windows não deixou o robô ler a pasta vigiada (' + pasta + '). Confira se a pasta é sua e se ela não está num disco ou rede que pede senha' };
  }
  if (cod === 'EPERM' || cod === 'EACCES') {
    return { codigo: SAIDA_SEM_PERMISSAO, motivo: 'o macOS não deixou o robô ler a pasta vigiada (' + pasta + '). Dê Acesso Total ao Disco para o node em Ajustes do Sistema › Privacidade e Segurança › Acesso Total ao Disco' };
  }
  return { codigo: SAIDA_SEM_PERMISSAO, motivo: 'não consegui ler a pasta vigiada (' + pasta + ', ' + String(cod || (e && e.message) || e).slice(0, 40) + ')' };
}
const diaDe = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
function montarArgs(cfg) {
  // o pedido vai pela entrada (stdin), não pelo argv: não aparece no `ps` e não tem teto de tamanho
  return ['-p', '--output-format', 'json', '--permission-prompts', 'none',
    '--model', cfg.modelo || 'sonnet', '--name', ('Rotina · ' + cfg.nome).slice(0, 120),
    '--append-system-prompt', SEM_NINGUEM];
}
function montarAmbiente(cfg, base) {
  const env = {};
  // nada da sessão de quem criou (o Cockpit roda dentro de um Claude) vaza para o robô
  for (const [k, v] of Object.entries(base || {})) if (!/^CLAUDECODE$|^CLAUDE_CODE_|^CLAUDE_AGENT_|^CLAUDE_BG_/.test(k)) env[k] = v;
  if (cfg.path) {
    // Windows: a chave costuma ser "Path"; duas chaves (Path e PATH) deixariam o filho com qualquer uma
    if (EH_WIN) for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
    env.PATH = cfg.path;
  }
  if (cfg.home && !env.HOME) env.HOME = cfg.home;
  const espera = Math.max(1, Math.min(240, Math.round(Number(cfg.esperaMaxMin) || 30))) * MIN;
  env.CLAUDE_CODE_RETRY_WATCHDOG = '1';
  env.CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS = String(espera);
  env.CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS = String(espera);
  env.CLAUDE_CODE_HOST_SCHEDULED_RUN = '1';
  return env;
}

/* ---------------------------------------------------------------- o que o Claude devolveu */
function lerResultado(stdout) {
  const t = String(stdout || '').trim();
  if (!t) return null;
  const tenta = (s) => { try { const j = JSON.parse(s); return j && typeof j === 'object' ? j : null; } catch { return null; } };
  let j = tenta(t);
  if (Array.isArray(j)) j = j.filter((x) => x && x.type === 'result').pop() || null;
  if (j) return j;
  // stream-json ou texto antes do JSON: a última linha que é um "result"
  for (const l of t.split('\n').reverse()) { const x = tenta(l.trim()); if (x && x.type === 'result') return x; }
  return null;
}
// por que não terminou, em português, a partir do que se sabe (nunca o stderr cru: ele vai para o celular)
function motivoDaFalha({ res, codigo, sinal, estourou, stderr }) {
  const e = String(stderr || '') + ' ' + String((res && res.result) || '');
  if (estourou) return 'passou do tempo máximo e foi parado';
  if (/usage limit|rate.?limit|limite de uso|out of credits|spend limit/i.test(e)) return 'o limite de uso não voltou a tempo (o teto de espera venceu)';
  if (/not logged in|login|authenticat|invalid api key|OAuth/i.test(e)) return 'o Claude não está logado neste ' + (EH_WIN ? 'computador' : 'Mac');
  if (/ENOENT|not found|command not found/i.test(e) && !res) return 'não achou o programa do Claude (o caminho mudou)';
  if (res && res.subtype === 'error_max_turns') return 'chegou ao máximo de passos sem terminar';
  if (res && res.subtype && res.subtype !== 'success') return 'o Claude parou com erro (' + String(res.subtype).slice(0, 40) + ')';
  if (sinal) return 'foi interrompido (' + sinal + ')';
  if (codigo) return 'o Claude terminou com erro (código ' + codigo + ')';
  return 'o Claude não devolveu resposta';
}
const corta = (s, teto) => { const t = String(s || '').trim(); return t.length > teto ? t.slice(0, teto - 1).trimEnd() + '…' : t; };

function itemDaCaixa({ cfg, t, ok, res, motivo, novos, arquivoResultado, arquivoLog }) {
  const negadas = res && Array.isArray(res.permission_denials) ? res.permission_denials : [];
  const ferramentas = [...new Set(negadas.map((d) => String((d && d.tool_name) || '').slice(0, 40)).filter(Boolean))].slice(0, 5);
  const partes = [];
  if (ok) partes.push(corta(res && res.result, TETO_RESUMO) || '(sem texto na resposta)');
  else partes.push('Não terminou: ' + motivo + '.');
  if (negadas.length) partes.push('⚠️ ' + negadas.length + (negadas.length === 1 ? ' ação foi negada' : ' ações foram negadas') + ' (ninguém para aprovar)' + (ferramentas.length ? ': ' + ferramentas.join(', ') : '') + '.');
  if (novos && novos.length) partes.push('Disparou por ' + novos.length + (novos.length === 1 ? ' arquivo novo' : ' arquivos novos') + ' na pasta vigiada.');
  return {
    id: ('cockpit-rotina:' + cfg.slug + ':' + carimbo(t)).slice(0, 80),
    origem: corta('Rotina · ' + cfg.nome, 60),
    titulo: corta(cfg.nome + (ok ? ' · pronto' : ' · não terminou'), 160),
    resumo: partes.join('\n\n'),
    quando: agoraIso(t),
    arquivos: [arquivoResultado, arquivoLog].filter(Boolean),
    avisarCelular: cfg.avisarCelular === true,
    rotinaCockpit: { slug: cfg.slug, label: cfg.label, ok: !!ok },
  };
}
// grava o item como .tmp e renomeia (a caixa nunca lê pela metade); os mais velhos desta rotina saem da frente
function publicarNaCaixa(pastaRevisao, item, fs) {
  fs.mkdirSync(pastaRevisao, { recursive: true });
  const base = 'cockpit-rotina-' + item.rotinaCockpit.slug + '-';
  /* O nome tem a hora em segundos: duas execuções no mesmo segundo (o "rodar agora" e o horário, ou o
     Agendador do Windows logo depois de um teste) davam o mesmo nome e a segunda apagava a primeira
     (CI de 22/10/2026). O nome é reservado sem sobrescrever (o link falha se já existe) e o repetido
     ganha -2, -3... no nome e no id. Disco sem link: grava como antes. */
  const idBase = item.id;
  const tmp = path.join(pastaRevisao, '.' + base + process.pid + '.tmp');
  let nome = '';
  for (let i = 1; ; i++) {
    if (i > 1) item.id = idBase.slice(0, 80 - String(i).length - 1) + '-' + i;
    nome = base + item.id.split(':').pop() + '.json';
    fs.writeFileSync(tmp, JSON.stringify(item, null, 2));
    try { fs.linkSync(tmp, path.join(pastaRevisao, nome)); try { fs.unlinkSync(tmp); } catch {} break; }
    catch (e) {
      if (e && e.code === 'EEXIST' && i < 50) continue;
      try { fs.unlinkSync(tmp); } catch {}
      gravarJson(path.join(pastaRevisao, nome), item, fs);
      break;
    }
  }
  try {
    const meus = fs.readdirSync(pastaRevisao).filter((n) => n.startsWith(base) && n.endsWith('.json')).sort();
    const sobra = meus.slice(0, Math.max(0, meus.length - GUARDAR_NA_CAIXA));
    if (sobra.length) {
      const arq = path.join(pastaRevisao, 'arquivo');
      fs.mkdirSync(arq, { recursive: true });
      for (const n of sobra) { try { fs.renameSync(path.join(pastaRevisao, n), path.join(arq, n)); } catch {} }
    }
  } catch {}
  return nome;
}

/* Windows: o claude.exe (instalador oficial) roda direto; o do npm é um .cmd, que desde o Node 20 só
   roda pelo cmd.exe, com a linha inteira entre aspas (as aspas de dentro dobradas). O "%" sai: na
   linha do cmd não há como escapar ("%PATH%" no nome da rotina seria expandido). */
function spawnClaude(spawn, bin, args, opts) {
  if (EH_WIN && /\.(cmd|bat)$/i.test(String(bin))) {
    const q = (x) => '"' + String(x).replace(/"/g, '""').replace(/%/g, '') + '"';
    const linha = '"' + [bin, ...args].map(q).join(' ') + '"';
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', linha], { ...opts, windowsVerbatimArguments: true, windowsHide: true });
  }
  return spawn(bin, args, EH_WIN ? { ...opts, windowsHide: true } : opts);
}
// parar o Claude que passou do teto: no Windows a árvore inteira (o .cmd deixa o node como neto)
function matarClaude(p, forte) {
  if (EH_WIN && p && p.pid) {
    try { childProcess.spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return; } catch {}
  }
  try { p.kill(forte ? 'SIGKILL' : 'SIGTERM'); } catch {}
}

/* ---------------------------------------------------------------- uma execução
   deps (teste): { fs, spawn, agora, env, log, dir } */
function rodarClaude(cfg, pedido, deps) {
  return new Promise((res) => {
    let out = '', err = '', estourou = false, fim = false;
    let p;
    try {
      p = spawnClaude(deps.spawn, cfg.claude, montarArgs(cfg), { cwd: cfg.pasta, env: montarAmbiente(cfg, deps.env), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { res({ codigo: null, sinal: '', stdout: '', stderr: String((e && e.message) || e), estourou: false }); return; }
    const teto = Math.max(1, Math.min(24 * 60, Math.round(Number(cfg.tetoMin) || 90))) * MIN;
    const relogio = setTimeout(() => {
      estourou = true;
      matarClaude(p, false);
      setTimeout(() => { if (!fim) matarClaude(p, true); }, 10000).unref?.();
    }, teto);
    if (relogio.unref) relogio.unref();
    p.stdout.on('data', (d) => { if (out.length < 8 * 1024 * 1024) out += d; });
    p.stderr.on('data', (d) => { err += d; if (err.length > 64 * 1024) err = err.slice(-32 * 1024); });
    p.on('error', (e) => { err += '\n' + String((e && e.message) || e); });
    p.on('close', (codigo, sinal) => { fim = true; clearTimeout(relogio); res({ codigo, sinal: sinal || '', stdout: out, stderr: err, estourou }); });
    try { p.stdin.end(pedido); } catch {}
  });
}

async function executar(dir, deps0) {
  const deps = { fs: fsPadrao, spawn: childProcess.spawn, agora: Date.now, env: process.env, log: (l) => process.stdout.write(l + '\n'), ...(deps0 || {}) };
  const fs = deps.fs;
  const log = (txt) => deps.log(linhaDeLog(deps.agora(), mascarar(txt)));   // 22/12: o stderr do Claude pode trazer senha
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'rotina.json'), 'utf8'));
  const g = cfg.gatilho || {};
  if (cfg.pularAte && deps.agora() < Number(cfg.pularAte)) { log('acabou de ser criada ou religada: a primeira vez é no próximo login'); return { pulou: 'criada' }; }

  let novos = [];
  const arqVistos = path.join(dir, 'vistos.json');
  let fotoAntes = null;
  let laco = { durante: [], seguidas: 0 }, soDurante = false;
  if (g.tipo === 'pasta') {
    let agora;
    const arqFalha = path.join(dir, 'falha-leitura.json');
    try { agora = fotoDaPasta(g.vigiar, fs); } catch (e) {
      /* auditoria leva 12 (3): antes era só uma linha no log e saída 0 — a rotina ficava muda para
         sempre. Agora vira item "não terminou" na caixa (um por dia, não um por disparo) e o código
         de saída acende o selo de falha no painel Rotinas. */
      const { codigo, motivo } = motivoSemLeitura(e, g.vigiar);
      log('não consegui ler a pasta vigiada: ' + ((e && e.code) || e));
      const t = deps.agora();
      let ultimo = '';
      try { ultimo = String(JSON.parse(fs.readFileSync(arqFalha, 'utf8')).dia || ''); } catch {}
      let publicou = false;
      if (ultimo !== diaDe(t)) {
        const item = itemDaCaixa({ cfg, t, ok: false, res: null, motivo, novos: [], arquivoResultado: '', arquivoLog: path.join(dir, 'saida.log') });
        try { publicarNaCaixa(cfg.revisao, item, fs); publicou = true; gravarJson(arqFalha, { dia: diaDe(t), motivo }, fs); }
        catch (e2) { log('não consegui gravar na caixa de revisão: ' + ((e2 && e2.message) || e2)); }
      }
      return { pulou: 'sem-pasta', codigo, motivo, publicou };
    }
    try { fs.rmSync(arqFalha, { force: true }); } catch {}   // voltou a ler: a próxima falha avisa de novo
    fotoAntes = agora;
    const antes = lerVistos(arqVistos, fs);
    if (!antes) { gravarJson(arqVistos, { nomes: agora }, fs); log('primeira olhada na pasta: ' + agora.length + ' arquivos ficam como já vistos'); return { pulou: 'primeira' }; }
    novos = novosArquivos(antes, agora);
    laco = lerLaco(arqVistos, fs);
    if (!novos.length) {
      // Windows (sondagem a cada 2 min): nada mudou = nada a gravar nem a dizer (o log não vira um relógio)
      if (cfg.sondagem && agora.join('\n') === antes.join('\n')) return { pulou: 'nada-novo' };
      // a pasta mudou sem nome novo (apagou, renomeou, o próprio robô gravou): a lista anda, o Claude não roda
      // (a conta das seguidas fica: um evento de apagar no meio não quebra um laço)
      gravarJson(arqVistos, { nomes: agora, durante: laco.durante, seguidas: laco.seguidas }, fs);
      if (!cfg.sondagem) log('a pasta mudou, mas sem arquivo novo: nada a fazer');
      return { pulou: 'nada-novo' };
    }
    const doDurante = new Set(laco.durante);
    soDurante = novos.every((n) => doDurante.has(n));
    if (soDurante && laco.seguidas >= SEGUIDAS_SO_DURANTE) {
      // checagem da auditoria leva 12 (1): parar o laço. Tudo vira visto e a conta zera: só um
      // arquivo que chegar depois (fora de uma rodada) faz a rotina rodar de novo
      gravarJson(arqVistos, { nomes: agora, durante: [], seguidas: 0 }, fs);
      const t = deps.agora();
      const motivo = 'parei: possível laço. Foram ' + laco.seguidas + ' rodadas seguidas disparadas só por arquivos que apareceram na pasta vigiada enquanto o robô trabalhava '
        + '(talvez ele mesmo esteja gravando lá). ' + novos.length + (novos.length === 1 ? ' arquivo ficou' : ' arquivos ficaram') + ' sem processar: '
        + novos.slice(0, 5).join(', ') + (novos.length > 5 ? '…' : '') + '. A rotina volta a rodar quando chegar um arquivo novo';
      log(motivo);
      const item = itemDaCaixa({ cfg, t, ok: false, res: null, motivo, novos, arquivoResultado: '', arquivoLog: path.join(dir, 'saida.log') });
      item.titulo = corta(cfg.nome + ' · parei: possível laço', 160);
      let publicou = false;
      try { publicarNaCaixa(cfg.revisao, item, fs); publicou = true; } catch (e) { log('não consegui gravar na caixa de revisão: ' + ((e && e.message) || e)); }
      return { pulou: 'laco', novos, publicou };
    }
  }

  const t0 = deps.agora();
  log('começou (' + (g.tipo === 'pasta' ? novos.length + ' arquivo(s) novo(s)' : g.tipo === 'ligar' ? (EH_WIN ? 'ao entrar no Windows' : 'ao ligar o Mac') : 'horário') + ', modelo ' + (cfg.modelo || 'sonnet') + ')');
  const r = await rodarClaude(cfg, montarPedido(cfg, novos, dir), deps);
  const res = lerResultado(r.stdout);
  const ok = !!(res && !res.is_error && (res.subtype === 'success' || !res.subtype) && !r.estourou);
  const motivo = ok ? '' : motivoDaFalha({ res, codigo: r.codigo, sinal: r.sinal, estourou: r.estourou, stderr: r.stderr });
  if (r.stderr.trim()) log('saída de erro do Claude:\n' + r.stderr.trim().split('\n').slice(-20).join('\n'));

  // o texto inteiro vai para Resultados/<hora>.md (a caixa leva só o começo)
  const t = deps.agora();
  const pastaRes = path.join(dir, 'Resultados');
  let arquivoResultado = '';
  try {
    fs.mkdirSync(pastaRes, { recursive: true });
    arquivoResultado = path.join(pastaRes, carimbo(t) + '.md');
    const corpo = ['# ' + cfg.nome + ' · ' + new Date(t).toLocaleString('pt-BR'), '',
      ok ? String((res && res.result) || '') : 'Não terminou: ' + motivo + '.', '',
      '---', 'Pasta: ' + cfg.pasta, res && res.session_id ? 'Conversa: ' + res.session_id : '',
      res && Number.isFinite(res.total_cost_usd) ? 'Custo: US$ ' + res.total_cost_usd.toFixed(2) : ''].filter((x) => x !== null).join('\n');
    fs.writeFileSync(arquivoResultado, corpo + '\n');
  } catch { arquivoResultado = ''; }

  const item = itemDaCaixa({ cfg, t, ok, res, motivo, novos, arquivoResultado, arquivoLog: path.join(dir, 'saida.log') });
  try { publicarNaCaixa(cfg.revisao, item, fs); } catch (e) { log('não consegui gravar na caixa de revisão: ' + ((e && e.message) || e)); }

  // auditoria leva 12 (2): o retrato de ANTES + o que esta rodada processou (o que chegou durante fica para a próxima)
  // checagem (1): e o que chegou durante vai para a lista "durante", com a conta das seguidas
  let durante = [];
  if (g.tipo === 'pasta') {
    const vistos = [...new Set([...(fotoAntes || []), ...novos])].sort();
    try { durante = novosArquivos(vistos, fotoDaPasta(g.vigiar, fs)); } catch { durante = []; }
    try { gravarJson(arqVistos, { nomes: vistos, durante, seguidas: soDurante ? laco.seguidas + 1 : 0 }, fs); } catch {}
  }
  const seg = Math.round((t - t0) / 1000);
  log((ok ? 'terminou bem' : 'não terminou: ' + motivo) + ' em ' + (seg < 90 ? seg + ' s' : Math.round(seg / 60) + ' min')
    + (res && Number.isFinite(res.num_turns) ? ', ' + res.num_turns + ' passos' : '')
    + (res && Array.isArray(res.permission_denials) && res.permission_denials.length ? ', ' + res.permission_denials.length + ' ação(ões) negada(s)' : ''));
  return { ok, motivo, item, novos, durante };
}

module.exports = { logNoArquivo, spawnClaude, VERSAO, IGNORAR, SEM_NINGUEM, SAIDA_SEM_PERMISSAO, SAIDA_SEM_PASTA, SEGUIDAS_SO_DURANTE, fotoDaPasta, novosArquivos, montarPedido, montarArgs, montarAmbiente,
  lerResultado, motivoDaFalha, motivoSemLeitura, itemDaCaixa, publicarNaCaixa, executar, carimbo };

// Windows: o Agendador não guarda a saída de ninguém; o robô escreve o próprio saida.log
function logNoArquivo(dir, fs) {
  const arq = path.join(dir, 'saida.log');
  return (l) => {
    try {
      // passou de 1 MB: fica a metade mais nova (a rotina de pasta roda o dia todo)
      try { const st = fs.statSync(arq); if (st.size > 1024 * 1024) { const b = fs.readFileSync(arq); fs.writeFileSync(arq, b.subarray(b.length - 512 * 1024)); } } catch {}
      fs.appendFileSync(arq, l + '\r\n');
    } catch {}
  };
}

if (require.main === module && EH_WIN) {
  const log = logNoArquivo(__dirname, fsPadrao);
  executar(__dirname, { log }).then((r) => process.exit(r && Number.isInteger(r.codigo) ? r.codigo : 0), (e) => {
    log(linhaDeLog(Date.now(), 'o robô quebrou: ' + mascarar(String((e && e.stack) || e))));
    process.exit(1);
  });
} else if (require.main === module) {
  // código ≠ 0 só na pasta vigiada sem leitura (o selo do painel) — o resto já está na caixa
  executar(__dirname).then((r) => process.exit(r && Number.isInteger(r.codigo) ? r.codigo : 0), (e) => {
    process.stderr.write(linhaDeLog(Date.now(), 'o robô quebrou: ' + mascarar(String((e && e.stack) || e))) + '\n');
    process.exit(1);
  });
}
