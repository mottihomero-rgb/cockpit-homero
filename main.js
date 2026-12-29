const { app, BrowserWindow, ipcMain, dialog, Menu, shell, clipboard, powerSaveBlocker, Notification, nativeTheme } = require('electron');
const catalogoModelos = require('./catalogo-modelos');
const Registro = require('./registro');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const codexProtocol = require('./codex-protocol');

const plataforma = require('./plataforma');
const nomesConversa = require('./nomes-conversa');   // nome das conversas: instrucao e validacao
const nomesAgentes = require('./nomes-agentes');     // nome simples de cada agente do time
const maisDetalhes = require('./mais-detalhes');
const lousaMotor = require('./lousa-motor');   // o quadro onde ele edita o texto da IA (renderer/lousa.js)
const { erroDeConta } = require('./erro-conta');
const { EH_WIN, acharBin, spawnBin, abrirPty, temBin, matarProcesso } = plataforma;
/* Cockpit da Equipe (equipe-main.js): o MESMO motor, sem janela, só servindo o navegador do time. */
const EH_EQUIPE = process.env.COCKPIT_EQUIPE === '1';

/* R1-006: 2a copia do processo (app instalado + uma dev rodando por cima, por exemplo)
   escreveria no MESMO arquivo temporario fixo do indice de busca (compactarTexto, mais
   abaixo) e corromperia o indice-texto.ndjson. So uma instancia segura essa trava; a 2a se
   fecha sozinha antes de abrir janela. O "typeof" e' de proposito: o harness de teste (VM,
   sem Electron de verdade) nao simula essa API — sem a checagem QUALQUER teste que carrega
   este arquivo quebraria na hora. */
if (typeof app.requestSingleInstanceLock === 'function' && !app.requestSingleInstanceLock()) {
  app.quit();
}

const HOME = os.homedir();
/* O que é só do dono DESTA máquina (servidor, vault, robôs, nome) mora fora do código, em
   ~/.cockpit/pessoal.json. O app é mandado para outras pessoas: nada de nome, servidor ou pasta
   de ninguém pode vir cravado aqui. Sem o arquivo, tudo isso fica desligado. */
const PESSOAL = (() => {
  try { const j = JSON.parse(fs.readFileSync(path.join(HOME, '.cockpit', 'pessoal.json'), 'utf8')); return j && typeof j === 'object' ? j : {}; }
  catch { return {}; }
})();
const listaPessoal = (k) => (Array.isArray(PESSOAL[k]) ? PESSOAL[k].filter((x) => typeof x === 'string' && x) : []);
/* 07/12/2026: link http(s) abre no navegador e no perfil escolhidos em ~/.cockpit/pessoal.json →
   "navegadorLinks": {"app": "Google Chrome", "perfil": "Profile 18"}. Sem isso, vale o navegador padrão.
   Motivo: com mais de um Chrome aberto (robôs com outro --user-data-dir), o macOS mandava o link
   para a instância errada. Chamar o binário com --profile-directory entrega o link ao Chrome do dia
   a dia, no perfil certo. Lido a cada clique: trocar o perfil não pede reiniciar. */
function abrirLinkExterno(url, opts) {
  try {
    const u = String(url || '');
    if (process.platform === 'darwin' && /^https?:\/\//i.test(u)) {
      const j = JSON.parse(fs.readFileSync(path.join(HOME, '.cockpit', 'pessoal.json'), 'utf8'));
      const nav = j && j.navegadorLinks;
      if (nav && typeof nav.perfil === 'string' && nav.perfil) {
        const nomeApp = typeof nav.app === 'string' && nav.app ? nav.app : 'Google Chrome';
        const bin = '/Applications/' + nomeApp + '.app/Contents/MacOS/' + nomeApp;
        if (fs.existsSync(bin)) {
          const filho = require('child_process').spawn(bin, ['--profile-directory=' + nav.perfil, u], { detached: true, stdio: 'ignore' });
          filho.on('error', () => { try { shell['openExternal'](u, opts); } catch {} });
          filho.unref();
          return Promise.resolve();
        }
      }
    }
  } catch {}
  return shell['openExternal'](url, opts);
}
const contasCli = require('./contas-cli').criarContasCli({ HOME, pastaDados: () => app.getPath('userData'), acharBin, temBin,
  buildEnv: () => plataforma.buildEnv(), ehWindows: EH_WIN });
/* DeepSeek, MiMo e Muse Spark: chave de API, motor é o Claude Code apontado para outro endereço */
const provedoresMod = require('./provedores');
/* Jus IA (05/11): sem API. A ponte local (jusia.js) fala com o chat do site pelo login da conta */
const jusia = require('./jusia').criarJusia({ HOME, buildEnv: () => plataforma.buildEnv() });
const provedores = provedoresMod.criarProvedores({ HOME, buildEnv: () => plataforma.buildEnv(), jusia });
const ehProvedor = provedoresMod.ehProvedor;
// no Mac o Claude mora sempre no mesmo lugar; no Windows a gente procura
let CLAUDE_BIN = EH_WIN ? acharBin('claude') : path.join(HOME, '.local/bin/claude');

/* ---------- por que existe uma copia do Claude aqui dentro ----------
   O macOS guarda a permissao (Acesso Total ao Disco, Documentos, Mesa) pelo CAMINHO do
   programa. O Claude Code se atualiza sozinho e cada versao mora num caminho novo
   (~/.local/share/claude/versions/2.1.226, depois 2.1.227...). Resultado: a cada atualizacao
   o Mac pedia tudo de novo, e a tela de Ajustes mostrava "claude" JA LIGADO — que era a versao
   velha. Dava para liberar a vida inteira sem nunca ficar liberado.

   A permissao que o Mac grava nao esta presa a versao, e sim a assinatura da Anthropic
   (identifier "com.anthropic.claude-code", equipe Q6L2SF6YDW) — conferido no banco do TCC.
   Entao basta o CAMINHO parar de mudar: mantemos uma copia em ~/.cockpit/bin/claude, sempre
   igual a versao atual. Ele libera uma vez e acabou. A copia preserva a assinatura original. */
const CLAUDE_FIXO = path.join(HOME, '.cockpit', 'bin', 'claude');
/* 15/12/2026: a partir do 2.1.347 o Claude vem dentro de um PACOTE
   (.../claude.app/Contents/MacOS/claude) e a assinatura amarra o Info.plist do pacote.
   Copiar so o arquivo de dentro quebrava o lacre e o macOS matava o motor na hora (codigo 137):
   todo chat mostrava "o motor nao estava no ar" e "caiu de novo logo depois de religar".
   Agora, quando ha pacote, copiamos o claude.app INTEIRO para ~/.cockpit/bin/claude.app (guardando
   lacre e datas) e ~/.cockpit/bin/claude vira atalho para o arquivo de dentro: o caminho
   fixo continua o mesmo de sempre. E a copia tem que abrir (--version, sem travar a tela);
   se nao abrir, o Cockpit volta para o Claude original em vez de derrubar todos os chats. */
const PACOTE_FIXO = path.join(HOME, '.cockpit', 'bin', 'claude.app');
const CLAUDE_ORIGINAL = path.join(HOME, '.local/bin/claude');
const pacoteDoClaude = (real) => { const m = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(real); return m ? m[1] : null; };
const precisaCopiar = (atual, nova, pacote, ehAtalho) =>
  !atual || atual.size !== nova.size || Math.round(atual.mtimeMs) !== Math.round(nova.mtimeMs) ||
  (pacote && !ehAtalho);   // copia solta antiga do arquivo de dentro do pacote = a quebrada
const COPIA_DO_PACOTE = { recursive: true, preserveTimestamps: true, verbatimSymlinks: true };   // lacre e datas iguais
async function conferirMotorFixo() {
  try {
    await require('util').promisify(require('child_process').execFile)(CLAUDE_FIXO, ['--version'], { timeout: 15000 });
    return true;
  } catch (e) {
    if (CLAUDE_BIN === CLAUDE_FIXO) CLAUDE_BIN = CLAUDE_ORIGINAL;
    anota('a copia fixa do Claude nao abre; sigo com o original', e.message);
    return false;
  }
}
function usarClaudeDeCaminhoFixo() {
  if (EH_WIN) return;
  try {
    const real = fs.realpathSync(CLAUDE_ORIGINAL);
    const nova = fs.statSync(real);
    const pacote = pacoteDoClaude(real);
    let atual = null, ehAtalho = false;
    try { atual = fs.statSync(CLAUDE_FIXO); ehAtalho = fs.lstatSync(CLAUDE_FIXO).isSymbolicLink(); } catch {}
    if (precisaCopiar(atual, nova, pacote, ehAtalho)) {
      fs.mkdirSync(path.dirname(CLAUDE_FIXO), { recursive: true });
      if (pacote) {
        const meio = PACOTE_FIXO + '.novo', velho = PACOTE_FIXO + '.velho', lnk = CLAUDE_FIXO + '.lnk';
        fs.rmSync(meio, { recursive: true, force: true });
        fs.cpSync(pacote, meio, COPIA_DO_PACOTE);
        fs.rmSync(velho, { recursive: true, force: true });   // a de duas versoes atras
        try { fs.renameSync(PACOTE_FIXO, velho); } catch {}    // a anterior fica: chat rodando nela nao cai
        fs.renameSync(meio, PACOTE_FIXO);
        try { fs.unlinkSync(lnk); } catch {}
        fs.symlinkSync(path.join(PACOTE_FIXO, 'Contents', 'MacOS', path.basename(real)), lnk);
        fs.renameSync(lnk, CLAUDE_FIXO);                       // troca atomica do atalho
      } else {
        const meio = CLAUDE_FIXO + '.novo';
        fs.copyFileSync(real, meio);
        fs.chmodSync(meio, 0o755);
        fs.utimesSync(meio, nova.atime, nova.mtime);   // a data igual e o que diz "ja copiei esta"
        fs.renameSync(meio, CLAUDE_FIXO);              // troca atomica: quem esta rodando nao cai
      }
      anota('copiei o Claude para o caminho fixo', real, pacote ? '(pacote inteiro)' : '');
    }
    CLAUDE_BIN = CLAUDE_FIXO;
    conferirMotorFixo();   // 15 ms, em paralelo: se a copia nao abrir, volta pro original
  } catch (e) {
    CLAUDE_BIN = CLAUDE_ORIGINAL;
    anota('nao consegui usar o caminho fixo do Claude; sigo com o original', e.message);
  }
}
/* R2-031: mesma coisa, mas assincrona (fs.promises), pra nao travar o loop principal do
   Electron (todos os paineis, nao so o Claude) durante a copia do binario. So usada na
   auto-atualizacao (roda em background, 6/6h); o boot continua com a versao sincrona acima,
   de proposito, porque roda antes da janela existir. */
async function usarClaudeDeCaminhoFixoAsync() {
  if (EH_WIN) return;
  try {
    const real = await fs.promises.realpath(CLAUDE_ORIGINAL);
    const nova = await fs.promises.stat(real);
    const pacote = pacoteDoClaude(real);
    let atual = null, ehAtalho = false;
    try { atual = await fs.promises.stat(CLAUDE_FIXO); ehAtalho = (await fs.promises.lstat(CLAUDE_FIXO)).isSymbolicLink(); } catch {}
    if (precisaCopiar(atual, nova, pacote, ehAtalho)) {
      await fs.promises.mkdir(path.dirname(CLAUDE_FIXO), { recursive: true });
      if (pacote) {
        const meio = PACOTE_FIXO + '.novo', velho = PACOTE_FIXO + '.velho', lnk = CLAUDE_FIXO + '.lnk';
        await fs.promises.rm(meio, { recursive: true, force: true });
        await fs.promises.cp(pacote, meio, COPIA_DO_PACOTE);
        await fs.promises.rm(velho, { recursive: true, force: true });
        try { await fs.promises.rename(PACOTE_FIXO, velho); } catch {}
        await fs.promises.rename(meio, PACOTE_FIXO);
        try { await fs.promises.unlink(lnk); } catch {}
        await fs.promises.symlink(path.join(PACOTE_FIXO, 'Contents', 'MacOS', path.basename(real)), lnk);
        await fs.promises.rename(lnk, CLAUDE_FIXO);
      } else {
        const meio = CLAUDE_FIXO + '.novo';
        await fs.promises.copyFile(real, meio);
        await fs.promises.chmod(meio, 0o755);
        await fs.promises.utimes(meio, nova.atime, nova.mtime);   // a data igual e o que diz "ja copiei esta"
        await fs.promises.rename(meio, CLAUDE_FIXO);              // troca atomica: quem esta rodando nao cai
      }
      anota('copiei o Claude para o caminho fixo', real, pacote ? '(pacote inteiro)' : '');
    }
    CLAUDE_BIN = CLAUDE_FIXO;
    await conferirMotorFixo();
  } catch (e) {
    CLAUDE_BIN = CLAUDE_ORIGINAL;
    anota('nao consegui usar o caminho fixo do Claude; sigo com o original', e.message);
  }
}
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'config.json');
const LOG = () => path.join(app.getPath('userData'), 'cockpit.log');
function anota(...partes) {
  // 22/12: senha e chave não vão para o registro, e passando de 2 MB ele vira cockpit.log.1
  const linha = new Date().toISOString() + '  ' + Registro.mascarar(partes.map(x => (x && x.stack) || (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')) + '\n';
  try { Registro.girar(LOG()); fs.appendFileSync(LOG(), linha); } catch {}
  try { console.log(linha.trim()); } catch {}
}

/* Rede de seguranca do processo principal. Sem isto, qualquer erro nao tratado em qualquer
   canto do main mata o Electron na hora: a janela some da tela, todas as abas e todos os
   chats morrem juntos, e o log nao registra nada. Aqui o erro vira uma linha no cockpit.log
   e um aviso na tela, e o app continua de pe. */
process.on('uncaughtException', (e) => {
  try { anota('ERRO NAO TRATADO no main:', e); } catch {}
  try {
    if (win && !win.isDestroyed()) {
      enviarATodas('app:erro', { texto: 'Um erro interno aconteceu, mas o Cockpit continua aberto.' });   // o detalhe está no cockpit.log
    }
  } catch {}
});
process.on('unhandledRejection', (e) => {
  try { anota('PROMESSA REJEITADA sem tratamento no main:', e); } catch {}
});

let win = null;
/* ======================= varias janelas (09/10) =======================
   Janela principal = `win` (a de sempre, dona do config.json e do que roda sozinho). Janelas extras
   (Dock > Nova janela, ou arrastar um chat/aba para fora) nascem com ?j=N: la os ids de chat e
   terminal ganham o prefixo "jN_" (j2_p1, j2_t1), e e por esse prefixo que o main sabe QUAL janela
   recebe cada evento. As abas das extras moram no janelas.json: fechou a principal no X (ou o Mac
   reiniciou), elas voltam junto. Das preferencias, a extra grava so o que ELA mudou, e as outras
   janelas passam a usar na hora (janelas.js). */
const janelas = require('./janelas');
const falaPerdida = require('./fala-perdida'), { linhaComoFala } = falaPerdida;
const JANELAS_PATH = () => path.join(app.getPath('userData'), 'janelas.json');
const janelasExtras = new Map();        // n -> BrowserWindow
const estadoDaJanela = new Map();       // webContents.id -> { abas, abaAberta }
const prefsDaJanela = new Map();        // webContents.id da extra -> retrato das preferencias que ela tem agora
let proximaJanela = 2, fechandoTudo = false, janelasNoDisco = '';
const janelaViva = (w) => !!(w && !w.isDestroyed());
function todasAsJanelas() { return [win, ...janelasExtras.values()].filter(janelaViva); }
function janelaDoId(id) {
  const m = /^j(\d+)_/.exec(String(id || ''));
  if (m) { const w = janelasExtras.get(Number(m[1])); return janelaViva(w) ? w : null; }
  return janelaViva(win) ? win : null;
}
function enviarAoDono(id, canal, payload) { const w = janelaDoId(id); if (w) w.webContents.send(canal, payload); }
function enviarATodas(canal, payload) { for (const w of todasAsJanelas()) w.webContents.send(canal, payload); }
// atalho do menu vale para a janela em foco (e na principal se nenhuma estiver)
function enviarMenu(acao) {
  const f = BrowserWindow.getFocusedWindow();
  const alvo = (f && todasAsJanelas().includes(f)) ? f : win;
  if (janelaViva(alvo)) alvo.webContents.send('menu', acao);
}
function mostrarJanelaDoChat(paneId, acao) {
  const w = janelaDoId(paneId) || win;
  if (!janelaViva(w)) return;
  if (w.isMinimized()) w.restore();
  w.show(); w.focus();
  w.webContents.send('menu', acao);
}
const ehJanelaExtra = (e) => !!(e && e.sender) && [...janelasExtras.values()].some((w) => janelaViva(w) && w.webContents === e.sender);
const lerJanelas = () => { try { return janelas.ler(fs.readFileSync(JANELAS_PATH(), 'utf8')); } catch { return []; } };
function guardarJanelas() {
  if (fechandoTudo) return;   // a principal já fechou: vale a lista de quando ela fechou
  const txt = janelas.texto([...janelasExtras].filter(([, w]) => janelaViva(w))
    .map(([n, w]) => ({ n, limites: w.getNormalBounds(), ...estadoDaJanela.get(w.webContents.id) })));
  if (txt !== janelasNoDisco && gravarSeguro(JANELAS_PATH(), txt)) janelasNoDisco = txt;
}
function voltarJanelas() {
  for (const j of lerJanelas()) if (!janelasExtras.has(j.n)) criarJanelaExtra(j, j);
  if (janelasExtras.size) guardarJanelas();
}
/* A extra mandou o config dela: entra no disco e nas outras janelas so o que mudou NELA. A principal, avisada, grava
   o arquivo inteiro logo depois (e quem segura as abas), entao um retrato antigo dela nao desfaz a mudanca. */
function somarPrefs(quem, c) {
  const antes = prefsDaJanela.get(quem.id), agora = janelas.retrato(c, CHAVES_DO_MAIN), m = antes && janelas.mudou(antes, agora);
  if (!m) return { ok: true };
  const d = loadConfig();
  for (const k of m.tira) delete d[k];
  if (Object.keys(d).length && saveConfig(Object.assign(d, m.poe)) < 0) return { ok: false, error: 'Não consegui salvar no disco.' };
  prefsDaJanela.set(quem.id, agora);
  if (m.poe.tema) aplicarAparenciaNativa(m.poe.tema);
  for (const w of todasAsJanelas()) {
    const id = w.webContents.id, dela = prefsDaJanela.get(id);
    if (id === quem.id) continue;
    if (dela) prefsDaJanela.set(id, janelas.juntar(dela, m));
    w.webContents.send('config:mudou', m);
  }
  return { ok: true };
}
// a principal gravou: o que mudou nela vale na hora nas extras
function avisarExtras(cfg) {
  if (!janelasExtras.size) return;
  const agora = janelas.retrato(cfg, CHAVES_DO_MAIN);
  for (const w of janelasExtras.values()) {
    const antes = janelaViva(w) && prefsDaJanela.get(w.webContents.id), m = antes && janelas.mudou(antes, agora);
    if (m) { prefsDaJanela.set(w.webContents.id, agora); w.webContents.send('config:mudou', m); }
  }
}
const HANDLERS = {};                    // os mesmos comandos, tambem servidos pelo Wi-Fi
/* A tela chama o DeepSeek/MiMo/Muse de "engine" próprio (logo, conta, limite), mas por baixo é o
   Claude Code: aqui, na porta de entrada, o pedido vira engine 'claude' + provedor. Só os canais
   de chat e de histórico passam por isso; conta e limite recebem o id e resolvem sozinhos. */
const CANAIS_DE_PROVEDOR = /^(pane:|sessions:(history|titulo|tempo|buscar)|sessao:|mcp:|skills:)/;
function comProvedor(nome, fn) {
  if (!CANAIS_DE_PROVEDOR.test(nome)) return fn;
  return (e, data, ...resto) => {
    if (data && typeof data === 'object' && ehProvedor(data.engine)) data = { ...data, provedor: data.engine, engine: 'claude' };
    else if (typeof data === 'string' && ehProvedor(data)) data = 'claude';
    return fn(e, data, ...resto);
  };
}
function handle(nome, fn) { const f = comProvedor(nome, fn); HANDLERS[nome] = f; ipcMain.handle(nome, f); }

/* ======================= util ======================= */
/* Gravar direto no arquivo final e perigoso: o config tem 2,3 MB (a foto em base64 sozinha
   ocupa quase tudo) e e reescrito dezenas de vezes por dia. Se o app morrer no meio de uma
   dessas gravacoes, o arquivo fica pela metade, o JSON.parse falha e TODAS as abas e chats
   somem de uma vez. Gravando num temporario e trocando o nome, o rename e atomico: ou entra
   o arquivo novo inteiro, ou fica o antigo inteiro. Nunca um pedaco. */
function gravarSeguro(alvo, texto) {
  const tmp = alvo + '.tmp';
  try {
    fs.writeFileSync(tmp, texto);
    fs.renameSync(tmp, alvo);
    return true;
  } catch (e) {
    anota('nao consegui gravar', alvo, e);
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH(), 'utf8')); }
  catch (e) {
    // se o arquivo estiver corrompido, guarda uma copia antes de comecar do zero:
    // assim da pra resgatar as abas na mao em vez de perder tudo calado
    try {
      if (fs.existsSync(CONFIG_PATH())) {
        fs.copyFileSync(CONFIG_PATH(), CONFIG_PATH() + '.quebrado');
        anota('config ilegivel, copia salva em config.json.quebrado:', e && e.message);
      }
    } catch {}
    return {};
  }
}
/* Rede contra perder aba sem perceber: quando a gravacao nova traz MENOS abas do que a
   anterior, guarda o retrato de antes como config.json.anterior. Se uma restauracao falhar no
   meio (ou qualquer outra coisa comer abas), da pra voltar.
   So guardar a copia nao adiantava: o log tinha 108 perdas em poucos dias e ele perdia as abas
   do mesmo jeito. Agora a perda e BARRADA. Quem grava diz de onde a gravacao veio: a tela so
   marca `origem.fechou` quando o dono fechou a aba com as proprias maos (o X da aba, o ⌘W no
   ultimo chat dela, ou arrastar o ultimo chat pra outra aba). Gravacao sem essa marca —
   boot, restauracao que falhou no meio, retrato velho da tela — nao pode mais comer aba:
   as que faltam voltam pro que vai ao disco e a tela recebe o recado.
   COMO A ABA E RECONHECIDA: pelo numero das conversas que estao dentro dela (`sessao`), nunca
   pela pasta. A pasta muda sozinha — quando o app agrupa por cliente, `Projetos/X/demanda`
   vira `Projetos/X` — e casar por pasta fazia a trava nao reconhecer as abas e devolver
   copia de todas, virando aba repetida. Numero de conversa nao muda. Aba nova, ainda sem
   conversa nenhuma, cai no criterio antigo da pasta.
   A contagem fica na MEMORIA de proposito: reler e reinterpretar o arquivo de 2,2 MB a cada
   gravacao — e o savePanes grava a cada chat aberto, fechado ou redimensionado — custaria
   mais caro do que o problema que estamos evitando. So o caminho da perda (raro) le o disco. */
let abasNoDisco = -1;
/* R3-003: saveConfig roda em ~37 pontos do app.js (trocar de aba, redimensionar coluna, mudar
   modelo...) e antes chamava podarPorPasta(cfg) TODA VEZ — uma rodada de fs.existsSync sincrono
   por chave de cfg.porPasta, no processo principal que atende todos os paineis. Com centenas de
   chaves acumuladas em meses de uso, isso travava a interface inteira a cada clique. Agora a
   poda so roda a cada PODA_A_CADA gravacoes; a limpeza em si (podarPorPasta) continua igual, so
   fica mais rara — efeito cosmetico, ja que so remove entrada ausente ha 3 dias seguidos. */
const PODA_A_CADA = 20;
let saveConfigCount = 0;
const listaDeAbas = (d) => (Array.isArray(d && d.abas) ? d.abas : []);
/* R2-040: cfg.porPasta guarda modelo/esforco por PASTA COMPLETA e ninguem nunca podava — o
   proprio jeito dele trabalhar (CLAUDE.md: "demanda nova = subpasta do cliente") cria uma
   pasta local nova quase todo dia, e cada escolha de modelo vira uma chave permanente em
   config.json, o arquivo mais gravado do app. So' poda quando a pasta ja sumiu do disco HA'
   DIAS seguidos: no primeiro boot sem ela (HD externo desligado, pasta do Drive ainda nao
   montada) so' anota a ausencia, nao apaga a preferencia. Pasta da VPS (ehRemoto) nunca conta
   como ausente: fs.existsSync não enxerga o disco remoto. */
const PODA_PASTA_APOS_MS = 3 * 24 * 60 * 60 * 1000;   // 3 dias seguidos sumida
function podarPorPasta(cfg) {
  if (!cfg || !cfg.porPasta || typeof cfg.porPasta !== 'object') return;
  const agora = Date.now();
  const antes = (cfg.porPastaAusenteDesde && typeof cfg.porPastaAusenteDesde === 'object') ? cfg.porPastaAusenteDesde : {};
  const depois = {};
  for (const chave of Object.keys(cfg.porPasta)) {
    const pasta = chave.split('|')[0];
    if (!pasta || ehRemoto(pasta) || fs.existsSync(pasta)) continue;   // existe (ou e' da VPS): nada a podar
    const desde = antes[chave] || agora;
    if (agora - desde >= PODA_PASTA_APOS_MS) delete cfg.porPasta[chave];
    else depois[chave] = desde;
  }
  cfg.porPastaAusenteDesde = depois;
}
function saveConfig(cfg, origem) {
  saveConfigCount++;
  if (saveConfigCount % PODA_A_CADA === 0) podarPorPasta(cfg);   // R3-003: so de vez em quando, nao a cada save
  const nAgora = listaDeAbas(cfg).length;
  if (abasNoDisco < 0) abasNoDisco = listaDeAbas(loadConfig()).length;
  let aGravar = cfg, devolvidas = 0;
  if (abasNoDisco > 0 && nAgora < abasNoDisco) {
    // a rede de seguranca continua: o retrato de antes fica guardado nos dois casos
    try { fs.copyFileSync(CONFIG_PATH(), CONFIG_PATH() + '.anterior'); } catch {}
    if (origem && origem.fechou) {
      anota('abas caindo de ' + abasNoDisco + ' para ' + nAgora + ' (ele fechou): guardei config.json.anterior');
    } else if (origem && origem.agrupou) {
      // nao foi clique dele: no boot, duas abas do mesmo cliente se fundiram numa so (agruparPorCliente)
      anota('abas caindo de ' + abasNoDisco + ' para ' + nAgora + ' (agrupou no boot): guardei config.json.anterior');
    } else {
      // numeros de conversa que o retrato novo trouxe, de todas as abas juntas
      const idsDaAba = (a) => (Array.isArray(a && a.chats) ? a.chats : [])
        .map(c => String((c && (c.sessao || c.arquivo)) || '')).filter(Boolean);
      const tenhoIds = new Set(listaDeAbas(cfg).flatMap(idsDaAba));
      const tenhoPastas = new Set(listaDeAbas(cfg).map(a => String((a && a.cwd) || '')));
      const sumiu = (a) => {
        const ids = idsDaAba(a);
        // aba com conversa: so sumiu se NENHUMA das conversas dela aparece no retrato novo
        if (ids.length) return !ids.some(id => tenhoIds.has(id));
        // aba vazia (sem conversa ainda): so resta comparar a pasta
        return !tenhoPastas.has(String((a && a.cwd) || ''));
      };
      const faltando = listaDeAbas(loadConfig()).filter(sumiu);
      if (faltando.length) {
        // as abas que sumiram do retrato voltam no fim da fila: assim o numero de cada aba
        // que VEIO no retrato nao muda e o cfg.abaAberta continua apontando pra aba certa
        aGravar = { ...cfg, abas: listaDeAbas(cfg).concat(faltando) };
        devolvidas = faltando.length;
        anota('barrei perda de aba: o retrato trazia ' + nAgora + ', devolvi ' + devolvidas + ' do disco');
      }
    }
  }
  if (!gravarSeguro(CONFIG_PATH(), JSON.stringify(aGravar, null, 2))) return -1;
  abasNoDisco = listaDeAbas(aGravar).length;
  return devolvidas;
}
/* 04/10: fechar no X e encerrar o app nao sao a mesma coisa. No X o app segue no Dock e a
   janela volta com as abas e os chats de antes. Encerrar de vez (botao direito no Dock, ⌘Q,
   menu) deixa esta marca, e a proxima abertura comeca sem aba nenhuma. So as abas abertas
   saem: historico das conversas, login, contas e ajustes ficam onde estao.
   A marca e um arquivo a parte, e nao uma chave do config, de proposito: a tela ainda grava o
   config durante a saida e levaria a chave embora. O esvaziamento fica para o boot pelo mesmo
   motivo. Quem NAO marca: app que caiu, Mac desligando ou reiniciando, e a 2a copia barrada
   pela trava la em cima (essa nunca abriu janela) — nesses casos tudo volta como estava. */
const MARCA_ABRIR_LIMPO = () => path.join(app.getPath('userData'), 'abrir-limpo');
let janelaJaAbriu = false;
let macDesligando = false;
function marcarAbrirLimpo() {
  if (!janelaJaAbriu || macDesligando) return;
  try { fs.writeFileSync(MARCA_ABRIR_LIMPO(), new Date().toISOString()); }
  catch (e) { anota('nao consegui marcar a abertura limpa:', e && e.message); }
}
function abrirLimpoSeEncerrou() {
  try {
    if (!fs.existsSync(MARCA_ABRIR_LIMPO())) return false;
    fs.unlinkSync(MARCA_ABRIR_LIMPO());
    const cfg = loadConfig();
    const tinha = listaDeAbas(cfg).length;
    // 22/12: encerrou para entrar a versao nova: as abas voltam, como no X
    if (pacoteMudou()) { if (tinha) anota('versao nova: abri com as ' + tinha + ' abas de antes'); return false; }
    try { fs.unlinkSync(JANELAS_PATH()); } catch {}   // as janelas extras que estavam abertas (se tinha)
    if (!tinha) return false;
    cfg.abas = []; cfg.abaAberta = 0;
    // `fechou`: foi ele quem mandou encerrar, entao esta gravacao pode diminuir a lista de abas
    // (e o retrato de antes fica em config.json.anterior, como em qualquer aba fechada)
    if (saveConfig(cfg, { fechou: true }) < 0) return false;
    anota('app tinha sido encerrado de vez: abri limpo, sem as ' + tinha + ' abas de antes');
    return true;
  } catch (e) { anota('nao consegui abrir limpo:', e && e.message); return false; }
}

// app GUI nao herda o PATH do shell: monta um PATH completo (ver plataforma.js)
const buildEnv = plataforma.buildEnv;

const somConclusao = require('./som-conclusao').criarSomConclusao({
  spawn,
  arquivo: app.isPackaged ? path.join(process.resourcesPath, 'codex-notification.wav') : path.join(__dirname, 'assets', 'codex-notification.wav'),
  registrarErro: e => anota('Não consegui tocar o som de conclusão:', e && e.message),
});
const ouvintesWeb = new Set();
/* g3-debate — debate entre motores (cockpit-debate.js): cada fala do Codex roda numa thread
   propria, presa a um painel de mentira ('debate-<uuid>') que nao existe na tela. O que o Codex
   manda pra esse painel vai so' pro debate: nao toca o som de conclusao, nao vai pra janela nem
   pro celular. Painel de verdade nunca tem ouvinte aqui, entao nada muda para eles. */
const debateListeners = new Map();   // paneId do debate -> funcao que recebe o evento
function emit(paneId, kind, data) {
  // g6-automacao — a nota de erro de limite de uso leva a hora em que libera (a tela espera e manda "continue")
  if (kind === 'note' && data && data.error && !data.limite) data = g6LimiteNaNota(data);
  // qualquer evento que nao seja pedaco de texto tem de sair DEPOIS do texto que ja estava
  // acumulado, senao o "texto final" chega antes do fim do rascunho e a resposta duplica
  if (kind !== 'text-delta') despejarDelta(paneId);
  // Pedido de permissao de um turno que acabou nao pode continuar respondivel: alem de sobrar
  // chave velha guardada a sessao inteira, responder "sim" ali escrevia num processo morto e
  // fazia aparecer "a conexao caiu" num chat que estava vivo.
  if (kind === 'engine-down') ultimoContexto.delete(paneId);
  if (kind === 'turn-end' || kind === 'engine-down') {
    for (const [k, a] of pendingApprovals) {
      // `ajudante`: quem espera a resposta é um agente em segundo plano, que segue trabalhando depois do fim da resposta principal
      const continua = a && (a.ajudante || a.kind === 'async' || a.kind === 'elicitation' || a.kind === 'input' && a.isBlocking === false);
      if (a && a.paneId === paneId && (kind === 'engine-down' || !continua)) pendingApprovals.delete(k);
    }
  }
  /* g3-debate — painel de debate: o evento vai so' pro ouvinte dele e para aqui. Aviso geral do
     Codex (globalEvent: conta, aprovacao orfa) nao e' da fala e nao pode derruba-la. */
  const ouvinteDebate = debateListeners.get(paneId);
  if (ouvinteDebate) {
    if (!(data && data.globalEvent)) { try { ouvinteDebate({ paneId, kind, ...data }); } catch (e) { anota('debate: evento do motor falhou', e && e.message); } }
    return;
  }
  somConclusao.evento(paneId, kind, data);
  const msg = { paneId, kind, ...data };
  enviarAoDono(paneId, 'pane:event', msg);
  /* PRINT NAO TRAFEGA PELO WI-FI. O send acima ja serializou a mensagem inteira (com as
     imagens) para a janela do Mac; daqui pra baixo elas saem do objeto. Sem isto, cada print
     que o agente tira (ate 3 MB de base64, ate 4 por passo) seria empurrado para o iPhone a
     cada turno, so' para caber numa tela de 6 polegadas.
     A ORDEM DESTA LINHA IMPORTA: ela tem de ficar DEPOIS do send do Mac e ANTES do laco do
     Wi-Fi. Quem mexer aqui, nao mova. */
  if (msg.imagens) { msg.prints = msg.imagens.length; delete msg.imagens; }
  for (const ws of ouvintesWeb) { try { ws.send(JSON.stringify({ tipo: 'evento', canal: 'pane:event', dados: msg })); } catch {} }
}

/* O claude roda com --include-partial-messages: chega um pedacinho de texto a cada poucos
   caracteres. Cada um virava um envio para a tela, e a tela reprocessava o markdown da
   resposta INTEIRA a cada pedacinho — o custo cresce ao quadrado, e por isso resposta longa
   ia deixando o Cockpit pesado (rolar travava, digitar no outro chat engasgava).
   Aqui os pedacinhos sao juntados e mandados no maximo 20 vezes por segundo. Nada se perde:
   o texto final reescreve o bloco completo no fim do turno. */
const filaDelta = new Map();   // paneId -> { id, texto, timer }
function despejarDelta(paneId) {
  const f = filaDelta.get(paneId);
  if (!f) return;
  clearTimeout(f.timer);
  filaDelta.delete(paneId);
  if (f.texto) emit(paneId, 'text-delta', { id: f.id, text: f.texto });
}
function emitDelta(paneId, id, texto) {
  let f = filaDelta.get(paneId);
  if (f && f.id !== id) { despejarDelta(paneId); f = null; }
  if (!f) { f = { id, texto: '', timer: null }; filaDelta.set(paneId, f); }
  f.texto += texto;
  if (!f.timer) f.timer = setTimeout(() => despejarDelta(paneId), 50);
}
/* 26/09: a resposta aparecia DUAS vezes quando o Claude pensava antes de falar. O pedacinho ao
   vivo leva o numero do bloco na mensagem inteira (pensamento = 0, texto = 1: 'b1'), mas o CLI
   manda a mensagem final picada, um bloco por envio, e ali o texto e o item 0 ('b0'). Numeros
   diferentes = a tela abria um 2o bloco com o mesmo texto. Aqui o texto final herda o numero que
   o ao vivo usou: por mensagem (message.id), o 1o texto final pega o 1o bloco de texto que chegou
   ao vivo, o 2o pega o 2o, e assim por diante. */
const blocosAoVivo = new Map();
const streamMsgId = new Map();   // paneId -> message.id da mensagem que esta chegando ao vivo   // paneId -> Map(message.id -> { ids: ['b1', ...], usados })
function blocoAoVivo(paneId, msgId, id) {
  if (!msgId) return;
  let porMsg = blocosAoVivo.get(paneId);
  if (!porMsg) { porMsg = new Map(); blocosAoVivo.set(paneId, porMsg); }
  let r = porMsg.get(msgId);
  if (!r) { r = { ids: [], usados: 0 }; porMsg.set(msgId, r); }
  if (!r.ids.includes(id)) r.ids.push(id);
}
function idDoTextoFinal(paneId, msgId, i) {
  const r = msgId && blocosAoVivo.has(paneId) && blocosAoVivo.get(paneId).get(msgId);
  if (r && r.usados < r.ids.length) return r.ids[r.usados++];
  return 'b' + i;
}
function avisarWeb(canal, dados) {
  for (const ws of ouvintesWeb) { try { ws.send(JSON.stringify({ tipo: 'evento', canal, dados })); } catch {} }
}

/* ======================= espelho Mac <-> celular (16/11) =======================
   A janela principal (renderer/espelho.js) manda o retrato dos chats em pedacos com chave; aqui
   fica a ultima copia de cada pedaco com o numero da versao em que mudou. O celular que volta
   do fundo pede "desde a versao N" e recebe so o que mudou. Pedido do celular (enviar, parar,
   clique repassado...) vai para a janela do Mac, que faz como se ele tivesse clicado ali. */
const espelho = { ativo: false, v: 0, meta: null, metaV: 0, panes: new Map(), esperandoTudo: [], semCelularDesde: 0, pedidos: new Map(), seq: 0 };
function espelhoAoMac(c) { if (janelaViva(win)) { try { win.webContents.send('espelho:cmd', c); } catch {} } }
// sem celular olhando por 30 min: para de copiar (economiza memoria); volta no 1o pedido.
// O relogio so nasce quando o espelho liga: nada de timer rodando so por abrir o app.
let espelhoRelogio = null;
function espelhoLigar() {
  espelho.ativo = true; espelhoAoMac({ tipo: 'ligar' });
  if (!espelhoRelogio) {
    espelhoRelogio = setInterval(() => {
      if (ouvintesWeb.size) { espelho.semCelularDesde = 0; return; }
      if (!espelho.semCelularDesde) espelho.semCelularDesde = Date.now();
      else if (Date.now() - espelho.semCelularDesde > 30 * 60 * 1000) espelhoDesligar();
    }, 5000);
    if (espelhoRelogio && espelhoRelogio.unref) espelhoRelogio.unref();
  }
}
function espelhoDesligar() {
  espelho.ativo = false; espelho.meta = null; espelho.panes.clear(); espelho.semCelularDesde = 0;
  if (espelhoRelogio) { clearInterval(espelhoRelogio); espelhoRelogio = null; }
  espelhoAoMac({ tipo: 'desligar' });
}
// pelo handle (e nao ipcMain.on) como o resto do app; o celular nao alcanca: fora do PERMITIDOS
handle('espelho:mac', (e, lote) => {
  if (!e || !janelaViva(win) || e.sender !== win.webContents || !lote || typeof lote !== 'object') return false;
  if (lote.ola) { if (espelho.ativo) espelhoLigar(); return true; }     // tela recarregada: liga de novo
  if (!espelho.ativo) return false;
  const antes = espelho.v, v = ++espelho.v;
  if (lote.tudo) espelho.panes.clear();
  if (lote.meta && typeof lote.meta === 'object') {
    espelho.meta = lote.meta; espelho.metaV = v;
    const vivos = new Set(Object.keys(lote.meta.panes || {}));
    for (const id of [...espelho.panes.keys()]) if (!vivos.has(id)) espelho.panes.delete(id);
  }
  for (const z of Array.isArray(lote.zonas) ? lote.zonas : []) {
    if (!z || typeof z.paneId !== 'string' || (z.zona !== 'chat' && z.zona !== 'pilha') || !Array.isArray(z.ordem)) continue;
    let p = espelho.panes.get(z.paneId);
    if (!p) { p = { chat: { ordem: [], ordemV: v, itens: new Map() }, pilha: { ordem: [], ordemV: v, itens: new Map() } }; espelho.panes.set(z.paneId, p); }   // v: a zona que voltou vazia tambem vai na diferenca
    const zz = p[z.zona], ordem = z.ordem.map(String);
    if (ordem.join('\u0001') !== zz.ordem.join('\u0001')) { zz.ordem = ordem; zz.ordemV = v; }
    const vivos = new Set(ordem);
    for (const [k, h] of Object.entries(z.html || {})) if (vivos.has(k) && typeof h === 'string') zz.itens.set(k, { html: h, v });
    for (const k of [...zz.itens.keys()]) if (!vivos.has(k)) zz.itens.delete(k);
  }
  if (lote.tudo && espelho.meta) espelho.esperandoTudo.splice(0).forEach(f => f());
  // o retrato inteiro cada celular pede quando precisa: mandado aqui tambem, ia duas vezes na abertura
  if (ouvintesWeb.size) avisarWeb('espelho', lote.tudo ? { v, antes: -1 } : { ...lote, v, antes });
  return true;
});
handle('espelho:resposta', (e, msg) => {
  if (!e || !janelaViva(win) || e.sender !== win.webContents || !msg) return false;
  const f = espelho.pedidos.get(msg.id);
  if (f) { espelho.pedidos.delete(msg.id); f(msg.r && typeof msg.r === 'object' ? msg.r : { ok: true }); }
  return true;
});
handle('espelho:estado', async (_e, arg = {}) => {
  arg = arg && typeof arg === 'object' ? arg : {};
  if (arg.sonda) return { ok: true };
  if (!janelaViva(win)) return { error: 'A janela do Cockpit no Mac está fechada.' };
  if (!espelho.ativo || !espelho.meta) {
    const chegou = new Promise(ok => {
      const t = setTimeout(ok, 6000);
      espelho.esperandoTudo.push(() => { clearTimeout(t); ok(); });
    });
    if (!espelho.ativo) espelhoLigar();
    await chegou;
    if (!espelho.meta) return { error: 'O Mac não mandou os chats a tempo.' };
  }
  let desde = Number(arg.desde) || 0;
  if (desde > espelho.v) desde = 0;               // o Mac reabriu e a contagem recomecou
  const r = { v: espelho.v, zonas: [], tudo: !desde };
  if (!desde || espelho.metaV > desde) r.meta = espelho.meta;
  for (const [paneId, p] of espelho.panes) for (const zona of ['chat', 'pilha']) {
    const zz = p[zona], html = {};
    for (const [k, it] of zz.itens) if (!desde || it.v > desde) html[k] = it.html;
    if (!desde || zz.ordemV > desde || Object.keys(html).length) r.zonas.push({ paneId, zona, ordem: zz.ordem, html });
  }
  return r;
});
const ESPELHO_PEDIDOS = new Set(['enviar', 'rascunho', 'clique', 'valor', 'tecla', 'parar', 'fechar', 'motor', 'ajuste', 'novoChat', 'abrirSessao', 'contas', 'usarConta', 'pegar']);
handle('espelho:cmd', async (_e, c = {}) => {
  if (!c || typeof c !== 'object' || !ESPELHO_PEDIDOS.has(c.tipo)) return { error: 'Pedido desconhecido.' };
  if (!janelaViva(win)) return { error: 'A janela do Cockpit no Mac está fechada.' };
  const id = ++espelho.seq;
  const prazo = ['enviar', 'novoChat', 'abrirSessao', 'fechar', 'motor', 'usarConta', 'pegar'].includes(c.tipo) ? 90000 : 15000;
  return await new Promise(ok => {
    const t = setTimeout(() => { espelho.pedidos.delete(id); ok({ error: 'O Mac não respondeu.' }); }, prazo);
    espelho.pedidos.set(id, (r) => { clearTimeout(t); ok(r); });
    espelhoAoMac({ ...c, id });
  });
});


/* ======================= motor CODEX =======================
   Um `codex app-server` por DESTINO: um no Mac e um dentro da VPS (por SSH).
   Cada painel e uma thread, e o painel lembra em qual destino ele vive. */
const codexConns = new Map();     // destino ('local' | 'vps') -> conexao
const codexPaneDest = new Map();  // paneId -> destino
const codexPaneBilling = new Map(); // paneId -> 'plan' | 'api'
const codexPaneSettings = new Map(); // escolhas efetivas por conversa, nunca configuração global
const codexPaneIdentity = new Map(); // distingue duas aberturas da mesma thread no mesmo painel
const codexPaneAgents = new Map();
const codexAgentOwners = new Map(); // thread de agente -> painel pai, sem misturar turnos
const codexSettingsRevision = new Map();
const codexSettingsQueue = new Map(); // aplica escolhas na ordem; resposta lenta não vence escolha nova
const codexPendingSettings = new Map(); // escolhas que só serão efetivas no próximo turn/start
const codexTurnRevision = new Map();
const codexReconectando = new Map();   // painel → turno em que já dissemos "Reconectando"
const codexProcessPanes = new Map();
const codexPlanText = new Map();
const codexApiCortado = new Set();  // evita mandar varios pedidos de parada pelo mesmo teto
const codex = {
  threadToPane: new Map(),   // threadId -> paneId
  paneToThread: new Map(),   // paneId -> threadId
  paneTurn: new Map(),       // paneId -> turnId em andamento
};

/* O Astra por creditos usa a API sem trocar o login normal do Codex. A chave fica no
   Chaveiro do Mac e o app-server pede ao proprio macOS quando realmente precisar dela. */
const ASTRA_API_MODEL = 'gpt-6-astra';
const ASTRA_PROVIDER = 'cockpit_api';
const ASTRA_KEYCHAIN_SERVICE = 'com.adsure.cockpit.openai-api';
const ASTRA_KEYCHAIN_ACCOUNT = os.userInfo().username;
function codexProviderAstra() {
  const q = (v) => JSON.stringify(String(v));
  return 'model_providers.' + ASTRA_PROVIDER + '={'
    + 'name="OpenAI API por creditos",'
    + 'base_url="https://api.openai.com/v1",'
    + 'wire_api="responses",'
    + 'auth={command="/usr/bin/security",args=['
    + ['find-generic-password', '-a', ASTRA_KEYCHAIN_ACCOUNT, '-s', ASTRA_KEYCHAIN_SERVICE, '-w'].map(q).join(',')
    + '],refresh_interval_ms=0,timeout_ms=5000}}';
}

const destinoDoCwd = (cwd) => (ehRemoto(cwd) ? String(cwd).split(':')[0] : 'local');
const destinoDoPane = (paneId) => codexPaneDest.get(paneId) || 'local';

function conexaoCodex(destino) {
  let c = codexConns.get(destino);
  if (!c) { c = { destino, proc: null, buf: '', id: 0, pend: new Map(), ready: null }; codexConns.set(destino, c); }
  return c;
}

function limparPaineisCodex(destino, avisar = true) {
  for (const [paneId, d] of codexPaneDest) {
    if (d !== destino) continue;
    // com função, é troca de conta: o chat parado fica sabendo sem recado na conversa (a próxima mensagem continua dela)
    const daTroca = typeof avisar === 'function';
    // g3-debate — sem aviso (troca de conta) o debate precisa saber, senao a fala esperava o prazo inteiro
    if (avisar !== true && debateListeners.has(paneId)) emit(paneId, 'engine-down', { deProposito: true, tipo: 'proposito' });
    else if (daTroca ? avisar(paneId) : avisar) emit(paneId, 'engine-down', daTroca && !codex.paneTurn.has(paneId) ? { calado: true } : {});
    const tid = codex.paneToThread.get(paneId);
    if (tid) codex.threadToPane.delete(tid);
    codex.paneToThread.delete(paneId);
    codexPaneIdentity.delete(paneId);
    codex.paneTurn.delete(paneId);
    codexApiCortado.delete(paneId);
    codexPendingSettings.delete(paneId);
    codexPaneAgents.delete(paneId);
    paneStarts.delete(paneId);
    soltarFio(paneId);
    const delta = filaDelta.get(paneId);
    if (delta) { clearTimeout(delta.timer); filaDelta.delete(paneId); }
    for (const [key, approval] of pendingApprovals) if (approval.paneId === paneId) pendingApprovals.delete(key);
    for (const [thread, owner] of codexAgentOwners) if (owner === paneId) codexAgentOwners.delete(thread);
    for (const [key, owner] of codexProcessPanes) if (owner === paneId) codexProcessPanes.delete(key);
    codexPaneDest.delete(paneId);
    codexPaneBilling.delete(paneId);
  }
}

function codexStart(destino = 'local') {
  const c = conexaoCodex(destino);
  if (c.ready) return c.ready;
  let processoDaTentativa;
  const tentativa = new Promise((resolve, reject) => {
    let p;
    try {
      // detached: o Codex roda com sandbox de acesso total e pode disparar comando de sistema
      // como filho DELE; sem isto o kill so' atinge o "codex app-server" e o filho fica orfao
      if (destino === 'local') {
        p = spawnBin('codex', ['-c', codexProviderAstra(), 'app-server'], { cwd: HOME, env: buildEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: !EH_WIN });
      } else {
        const r = partesRemoto(destino + ':/');
        if (!r) return reject(new Error('servidor desconhecido: ' + destino));
        p = spawn('ssh', argsSsh(r, 'codex app-server'), { env: buildEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: !EH_WIN });
      }
    } catch (e) { return reject(e); }
    c.proc = p; processoDaTentativa = p; c.buf = '';
    const decoder = new StringDecoder('utf8');

    p.stdout.on('data', (chunk) => {
      if (c.proc !== p) return;
      c.buf += decoder.write(chunk);
      let i;
      while ((i = c.buf.indexOf('\n')) >= 0) {
        const line = c.buf.slice(0, i).trim();
        c.buf = c.buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        codexIncoming(destino, m);
      }
    });
    p.stderr.on('data', () => {});   // logs do rust, ruido
    // escrever no stdin de um codex ja morto emite 'error' no stream; sem ouvinte isso
    // derruba o Electron inteiro
    p.stdin.on('error', (e) => { anota('stdin do codex caiu:', e && e.message); });
    p.on('close', () => {
      if (c.proc !== p) return;
      c.proc = null; c.ready = null;
      // quem estava esperando resposta precisa saber que caiu. Sem isto a promessa nunca
      // resolve e o chat fica em "Ligando o Codex..." para sempre, sem erro nenhum.
      for (const [, pend] of c.pend) { try { pend.reject(new Error('o Codex caiu no meio')); } catch {} }
      c.pend.clear();
      limparPaineisCodex(destino);
    });
    p.on('error', (e) => { if (c.proc === p) reject(e); });

    codexReq(destino, 'initialize', { clientInfo: { name: 'cockpit', version: '1.0.0', title: 'Cockpit' }, capabilities: { experimentalApi: true } })
      .then(() => { codexNote(destino, 'initialized', {}); resolve(true); })
      .catch(reject);
  });
  c.ready = tentativa;
  // Se ligar o Codex falhar, esquecer a tentativa. Antes o erro ficava guardado em c.ready e
  // TODA chamada seguinte recebia o mesmo erro velho: o Codex ficava morto ate reiniciar o app.
  tentativa.catch(() => {
    if (c.ready !== tentativa) return;
    c.ready = null;
    if (processoDaTentativa && c.proc === processoDaTentativa) {
      c.proc = null; c.buf = '';
      for (const [, pend] of c.pend) pend.reject(new Error('Não consegui iniciar o Codex.'));
      c.pend.clear();
      limparPaineisCodex(destino);
      try { processoDaTentativa.kill('SIGTERM'); } catch {}
    }
  });
  return c.ready;
}

// escrita protegida: o processo pode ter morrido entre o "if (c.proc)" e o write
function escreverCodex(c, obj) {
  if (!c.proc || !c.proc.stdin || c.proc.stdin.destroyed || !c.proc.stdin.writable) return false;
  try { c.proc.stdin.write(JSON.stringify(obj) + '\n'); return true; }
  catch (e) { anota('nao consegui falar com o codex:', e && e.message); return false; }
}

function codexReq(destino, method, params, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const c = conexaoCodex(destino);
    if (!c.proc) return reject(new Error('codex fora do ar' + (destino !== 'local' ? ' na ' + destino : '')));
    const id = ++c.id;
    const timer = setTimeout(() => { c.pend.delete(id); reject(new Error('O Codex não respondeu a ' + method + ' a tempo.')); }, timeoutMs);
    c.pend.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    if (!escreverCodex(c, { jsonrpc: '2.0', id, method, params })) {
      c.pend.delete(id); clearTimeout(timer);
      reject(new Error('o Codex caiu antes de receber o pedido'));
    }
  });
}
function codexNote(destino, method, params) {
  escreverCodex(conexaoCodex(destino), { jsonrpc: '2.0', method, params });
}
function codexReply(destino, id, result) {
  return escreverCodex(conexaoCodex(destino), { jsonrpc: '2.0', id, result });
}

const pendingApprovals = new Map();  // approvalKey -> {rpcId, type}

function codexIncoming(destino, m) {
  const c = conexaoCodex(destino);
  // resposta a uma chamada nossa
  if (m.id !== undefined && m.method === undefined) {
    const p = c.pend.get(m.id);
    if (p) { c.pend.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'erro')) : p.resolve(m.result); }
    return;
  }
  // servidor pedindo algo (aprovacao)
  if (m.id !== undefined && m.method) { codexServerRequest(destino, m); return; }
  // notificacao
  if (m.method) codexNotification(m.method, m.params || {}, destino);
}

function paneOf(params) {
  const tid = params.threadId || params.thread_id || params.conversationId || (params.thread && params.thread.id);
  return tid ? (codex.threadToPane.get(tid) ?? codexAgentOwners.get(tid)) : undefined;
}

function codexServerRequest(destino, m) {
  const params = m.params || {};
  const pane = paneOf(params);
  const meth = m.method;
  const key = 'ap_' + destino + '_' + m.id;
  if (meth === 'currentTime/read') { codexReply(destino, m.id, { currentTimeAt: new Date().toISOString() }); return; }
  if (pane === undefined && ['item/commandExecution/requestApproval', 'execCommandApproval', 'item/fileChange/requestApproval', 'applyPatchApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request'].includes(meth)) {
    escreverCodex(conexaoCodex(destino), { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Não foi possível relacionar este pedido a um chat aberto.' } });
    codexGlobal(destino, 'note', { text: 'Um pedido do Codex não encontrou o chat de origem. Nenhum acesso foi concedido.', error: true });
    return;
  }
  const base = { rpcId: m.id, destino, paneId: pane, threadId: params.threadId, turnId: params.turnId };
  const motivoTravaG4 = motivoTravaCodexG4(meth, params);   // g4-seguranca: o motivo da lista de ações perigosas (se casar)
  if (meth === 'item/commandExecution/requestApproval' || meth === 'execCommandApproval') {
    // guarda o MESMO payload que vai no emit: e o que o celular pede de volta no reconnect (pane:estado)
    const dadosEvento = { key,
      title: destino === 'local' ? 'Rodar comando no seu Mac' : 'Rodar comando na ' + destino.toUpperCase(),
      detail: (Array.isArray(params.command) ? params.command.join(' ') : params.command || '') + (params.cwd ? '\nem ' + params.cwd : ''),
      reason: params.reason || '',
      // o Codex aceita "acceptForSession" (legado: approved_for_session): o mesmo comando não
      // pergunta de novo nesta conversa. É o "Sempre permitir" do cartão.
      allowAlways: true,
    };
    marcarCartaoCodexG4(meth, dadosEvento, motivoTravaG4);   // g4-seguranca
    pendingApprovals.set(key, { ...base, kind: 'cmd', legacy: meth === 'execCommandApproval', evento: { tipo: 'approval', dados: dadosEvento } });
    emit(pane, 'approval', dadosEvento);
    return;
  }
  if (meth === 'item/fileChange/requestApproval' || meth === 'applyPatchApproval') {
    const dadosEvento = { key, title: 'Alterar arquivos', detail: params.grantRoot ? 'em ' + params.grantRoot : '', reason: params.reason || '', allowAlways: true };
    pendingApprovals.set(key, { ...base, kind: 'file', legacy: meth === 'applyPatchApproval', evento: { tipo: 'approval', dados: dadosEvento } });
    emit(pane, 'approval', dadosEvento);
    return;
  }
  if (meth === 'item/permissions/requestApproval') {
    const dadosEvento = { key, title: 'Permitir acesso adicional neste trabalho',
      detail: JSON.stringify(params.permissions || {}, null, 2), reason: params.reason || '',
      allowAlways: true };   // "sempre" = scope "session" em vez de "turn" (codex-protocol.js)
    pendingApprovals.set(key, { ...base, kind: 'perm', permissions: params.permissions || {}, evento: { tipo: 'approval', dados: dadosEvento } });
    emit(pane, 'approval', dadosEvento);
    return;
  }
  if (meth === 'item/tool/requestUserInput') {
    const dadosEvento = { key, questionKind: 'requestUserInput', questions: params.questions || [], isBlocking: params.isBlocking !== false };
    pendingApprovals.set(key, { ...base, kind: 'input', questions: params.questions || [], isBlocking: params.isBlocking !== false, evento: { tipo: 'question', dados: dadosEvento } });
    emit(pane, 'question', dadosEvento);
    return;
  }
  if (meth === 'mcpServer/elicitation/request') {
    const dadosEvento = { key, questionKind: 'elicitation', message: params.message || '', serverName: params.serverName,
      schema: params.requestedSchema || null, mode: params.mode, url: params.url || '', isBlocking: true };
    marcarCartaoCodexG4(meth, dadosEvento, motivoTravaG4);   // g4-seguranca
    pendingApprovals.set(key, { ...base, kind: 'elicitation', mode: params.mode, schema: params.requestedSchema, evento: { tipo: 'question', dados: dadosEvento } });
    emit(pane, 'question', dadosEvento);
    return;
  }
  // Não responder {}: isso parecia aprovação e descartava perguntas. Ferramentas
  // não implementadas recebem erro explícito, sem executar nem conceder acesso.
  escreverCodex(conexaoCodex(destino), { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'O Cockpit não implementa este pedido: ' + meth } });
  const text = meth === 'account/chatgptAuthTokens/refresh' ? 'O Codex precisa renovar o login. Abra Conta para entrar novamente.' : 'O motor pediu um recurso ainda indisponível: ' + meth;
  if (pane !== undefined) emit(pane, 'note', { text, error: true });
  else codexGlobal(destino, 'note', { text, error: true });
}

function codexGlobal(destino, kind, data) {
  // Eventos de conta/conectores não carregam threadId. Distribuir só ao destino
  // correto e também pelo canal global para quando nenhum chat estiver aberto.
  const payload = { destino, kind, ...data };
  enviarATodas('codex:event', payload);
  avisarWeb('codex:event', payload);
  for (const [paneId, d] of codexPaneDest) if (d === destino) emit(paneId, kind, { ...data, globalEvent: true });
}

function codexEffectiveSettings(pane, server = {}) {
  const previous = codexPaneSettings.get(pane) || {};
  const settings = codexProtocol.normalizeSettings(previous, {
    ...server,
    effort: server.effort !== undefined ? server.effort : server.reasoningEffort,
    serviceTier: Object.prototype.hasOwnProperty.call(server, 'serviceTier') && server.serviceTier === null ? 'default' : server.serviceTier,
  });
  codexPaneSettings.set(pane, settings);
  codexSettingsRevision.set(pane, (codexSettingsRevision.get(pane) || 0) + 1);
  const requested = codexPendingSettings.get(pane);
  const pending = requested && ['model', 'effort', 'serviceTier', 'collaborationMode'].some(key => requested[key] && requested[key] !== settings[key]);
  if (requested && !pending) codexPendingSettings.delete(pane);
  emit(pane, 'settings', { ...settings, effective: true, pending: !!pending,
    ...(pending ? { requestedSettings: requested } : {}),
    approvalPolicy: server.approvalPolicy, sandboxPolicy: server.sandboxPolicy || server.sandbox });
  return settings;
}

function codexAgentItem(pane, item) {
  let agents = codexPaneAgents.get(pane);
  if (!agents) { agents = new Map(); codexPaneAgents.set(pane, agents); }
  const ids = item.type === 'subAgentActivity' ? [item.agentThreadId] : [...new Set([...(item.receiverThreadIds || []), ...Object.keys(item.agentsStates || {})])];
  for (const id of ids) {
    codexAgentOwners.set(id, pane);
    const state = (item.agentsStates || {})[id] || {};
    const status = state.status || (item.kind === 'completed' ? 'completed' : item.kind === 'interrupted' ? 'interrupted' : 'running');
    if (!agents.has(id)) {
      emit(pane, 'agentes', { ev: 'inicio', id, toolId: item.id, desc: item.agentPath || item.prompt || 'Agente Codex',
        tipo: item.model || 'Codex', classe: 'local_agent', prompt: item.prompt || '', em: Date.now() });
    }
    if (['completed', 'errored', 'shutdown', 'notFound', 'interrupted'].includes(status)) {
      emit(pane, 'agentes', { ev: 'fim', id, estado: status === 'errored' || status === 'notFound' ? 'failed' : status,
        resumo: state.message || '', em: Date.now() });
    } else emit(pane, 'agentes', { ev: 'andamento', id, desc: item.prompt || item.agentPath || '', resumo: state.message || '', ferramenta: item.tool || '', em: Date.now() });
    agents.set(id, status);
  }
}

function codexRichItem(pane, item, complete) {
  if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') { codexAgentItem(pane, item); return true; }
  if (item.type === 'plan') {
    if (complete) { codexPlanText.delete(item.id); emit(pane, 'plan', { id: item.id, text: item.text || '', complete: true }); }
    return true;
  }
  if (item.type === 'sleep') {
    emit(pane, 'waiting', { id: item.id, status: complete ? 'completed' : 'waiting', duration: item.durationMs, until: complete ? null : Date.now() + item.durationMs, message: complete ? 'Espera encerrada' : 'Aguardando para continuar' });
    return true;
  }
  if (item.type === 'imageGeneration') {
    if (complete) emit(pane, 'generated-image', codexProtocol.imageData(item));
    else emit(pane, 'tool-start', { id: item.id, name: 'Criando imagem', arg: item.revisedPrompt || '' });
    if (complete) emit(pane, 'tool-end', { id: item.id, output: item.savedPath || (item.failure ? shortJson(item.failure) : 'Imagem criada'), error: !!item.failure });
    return true;
  }
  if (item.type === 'contextCompaction') {
    emit(pane, complete ? 'compactou' : 'waiting', complete ? {} : { status: 'compacting', message: 'Organizando o contexto da conversa' });
    return true;
  }
  return false;
}

function codexNotification(method, params, destino = 'local') {
  if (['account/updated', 'account/rateLimits/updated', 'account/login/completed', 'mcpServer/startupStatus/updated', 'mcpServer/oauthLogin/completed', 'app/list/updated'].includes(method)) {
    codexGlobal(destino, method.startsWith('account/') ? 'account' : 'connectors', { method, ...params });
    return;
  }
  if (method === 'command/exec/outputDelta' || method === 'process/outputDelta') {
    const pane = codexProcessPanes.get(destino + ':' + params.processId) ?? paneOf(params);
    const data = { id: params.itemId || params.processId || params.callId, text: codexProtocol.decodeOutput(params.deltaBase64 ?? params.chunk ?? params.delta, params.deltaBase64 !== undefined || params.chunk !== undefined), stream: params.stream };
    if (pane !== undefined) emit(pane, 'tool-output', data);
    else codexGlobalProcess(destino, data);
    return;
  }
  if (['warning', 'configWarning', 'guardianWarning', 'deprecationNotice'].includes(method)) {
    const data = { text: params.message || params.summary || params.details || 'Aviso do Codex' };
    const target = paneOf(params);
    if (target !== undefined) emit(target, 'note', data); else codexGlobal(destino, 'note', data);
    return;
  }
  if (method === 'serverRequest/resolved') {
    const key = 'ap_' + destino + '_' + params.requestId;
    const pending = pendingApprovals.get(key); pendingApprovals.delete(key);
    if (pending) emit(pending.paneId, 'question-resolved', { key });
    return;
  }
  if (method === 'thread/started') {
    return; // o paneamento e feito no thread/start
  }
  const pane = paneOf(params);
  if (pane === undefined) return;
  const sourceThread = params.threadId || params.thread && params.thread.id;
  if (codexAgentOwners.has(sourceThread) && !codex.threadToPane.has(sourceThread)) {
    // O turno do filho não é o turno do pai. Mostrar progresso no time sem
    // encerrar o chat pai nem trocar seu identificador de interrupção.
    const item = params.item || {};
    if (method === 'turn/completed' || (method === 'error' && !params.willRetry)) {
      emit(pane, 'agentes', { ev: 'fim', id: sourceThread, estado: method === 'error' ? 'failed' : 'completed', resumo: params.error && params.error.message || '', em: Date.now() });
    } else if (method === 'item/completed' && item.type === 'agentMessage') {
      emit(pane, 'agentes', { ev: 'andamento', id: sourceThread, resumo: (item.text || '').slice(0, 600), em: Date.now() });
    } else if (method === 'item/started') {
      if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') codexAgentItem(pane, item);
      else emit(pane, 'agentes', { ev: 'andamento', id: sourceThread, ferramenta: item.tool || item.type || '', em: Date.now() });
    }
    return;
  }

  switch (method) {
    case 'turn/started':
      codexTurnRevision.set(pane, (codexTurnRevision.get(pane) || 0) + 1);
      codexApiCortado.delete(pane);
      codex.paneTurn.set(pane, params.turnId || (params.turn && params.turn.id));
      emit(pane, 'busy', { turnId: codex.paneTurn.get(pane) });
      break;

    case 'item/agentMessage/delta':
      emitDelta(pane, params.itemId || 'msg', params.delta || '');
      break;

    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta':
      emit(pane, 'think-delta', { text: params.delta || '' });
      break;

    case 'item/started': {
      const it = params.item || {};
      if (codexRichItem(pane, it, false)) break;
      if (it.processId) codexProcessPanes.set(destino + ':' + it.processId, pane);
      if (it.type === 'commandExecution') emit(pane, 'tool-start', { id: it.id, name: 'Terminal', arg: it.command || '' });
      else if (it.type === 'fileChange') emit(pane, 'tool-start', { id: it.id, name: 'Editando arquivo', arg: fileChangeArg(it), edicao: edicaoDoCodex(it) });
      else if (it.type === 'mcpToolCall') emit(pane, 'tool-start', { id: it.id, name: mcpName(it), arg: shortJson(it.arguments) });
      else if (it.type === 'dynamicToolCall') emit(pane, 'tool-start', { id: it.id, name: it.tool || 'Ferramenta', arg: shortJson(it.arguments) });
      else if (it.type === 'webSearch') emit(pane, 'tool-start', { id: it.id, name: 'Pesquisando na web', arg: it.query || '' });
      break;
    }

    case 'item/commandExecution/outputDelta': {
      const txt = codexProtocol.decodeOutput(params.delta ?? params.chunk ?? params.data, params.delta === undefined && params.chunk !== undefined);
      if (txt) emit(pane, 'tool-output', { id: params.itemId || params.callId, text: txt });
      break;
    }

    case 'item/completed': {
      const it = params.item || {};
      if (codexRichItem(pane, it, true)) break;
      if (it.type === 'agentMessage') {
        emit(pane, 'text-final', { id: it.id, text: it.text || '', phase: it.phase || '' });
        if (it.delivery === 'async' && it.questions && it.questions.length) {
          const key = 'async_' + destino + '_' + it.id;
          const questions = it.questions.map((q, i) => ({ id: q.id || 'q' + i, header: 'Pergunta ' + (i + 1), question: q.title || q.question || '', options: (q.options || []).map(o => typeof o === 'string' ? { label: o, description: '' } : o) }));
          // guarda o MESMO payload do emit: e o que 'pane:estado' devolve pro celular reconectar sem perder a pergunta
          const dadosEvento = { key, questionKind: 'async', questions, isBlocking: false };
          pendingApprovals.set(key, { kind: 'async', paneId: pane, destino, questions, threadId: params.threadId, itemId: it.id, evento: { tipo: 'question', dados: dadosEvento } });
          emit(pane, 'question', dadosEvento);
        }
      } else if (it.type === 'commandExecution') {
        emit(pane, 'tool-end', {
          id: it.id,
          output: it.aggregatedOutput || it.output || '',
          error: (it.exitCode != null && it.exitCode !== 0) || it.status === 'failed',
        });
        // comando acabou: solta o registro. Sem isto o mapa cresce pra sempre (app fica dias
        // no ar) e, se o processId for reaproveitado, a saida de um comando novo iria pro
        // painel velho por engano.
        if (it.processId) codexProcessPanes.delete(destino + ':' + it.processId);
      } else if (it.type === 'fileChange') {
        emit(pane, 'tool-end', { id: it.id, output: fileChangeSummary(it), error: it.status === 'failed' });
      /* O resultado do MCP trouxe imagem (print). Ate aqui o shortJson transformava o base64
         em texto: um paredao de megabytes dentro do passo, e a imagem ninguem via. Agora sai
         como imagem, e o texto vira a contagem. Os dois ramos originais seguem intocados
         logo abaixo, para todo resultado que NAO tem imagem. */
      } else if (it.type === 'mcpToolCall' || it.type === 'dynamicToolCall') {
        const imagens = imagensDoResultado(it.type === 'mcpToolCall' ? (it.result ?? it.output) : it.contentItems);
        if (imagens.length || imagens.descartadas) {
          // antes, imagem grande demais (>3MB base64) sumia calada; agora entra no texto
          const partes = [];
          if (imagens.length) partes.push(imagens.length === 1 ? '1 imagem' : imagens.length + ' imagens');
          if (imagens.descartadas) partes.push((imagens.descartadas === 1 ? '1 imagem' : imagens.descartadas + ' imagens') + ' grande(s) demais para mostrar');
          emit(pane, 'tool-end', {
            id: it.id,
            output: '(' + partes.join(', ') + ')',
            error: it.status === 'failed' || it.success === false,
            ...(imagens.length ? { imagens } : {}),
          });
        } else if (it.type === 'mcpToolCall') {
          emit(pane, 'tool-end', { id: it.id, output: shortJson(it.result ?? it.output), error: it.status === 'failed' });
        } else {
          emit(pane, 'tool-end', { id: it.id, output: shortJson(it.contentItems), error: it.success === false || it.status === 'failed' });
        }
      } else if (it.type === 'webSearch') {
        emit(pane, 'tool-end', { id: it.id, output: it.query || '', error: false });
      } else if (it.type === 'error') {
        emit(pane, 'note', { text: it.message || 'erro', error: true });
      }
      break;
    }

    case 'turn/completed': {
      const turnId = params.turnId || params.turn && params.turn.id || codex.paneTurn.get(pane);
      const sucesso = params.turn && params.turn.status === 'completed' && !params.turn.error;
      codexTurnRevision.set(pane, (codexTurnRevision.get(pane) || 0) + 1);
      codex.paneTurn.delete(pane);
      emit(pane, 'waiting', { status: 'completed', message: '' });
      if (params.turn && params.turn.error) emit(pane, 'note', { text: params.turn.error.message || shortJson(params.turn.error), error: true });
      emit(pane, 'turn-end', { turnId, resultado: sucesso ? 'sucesso' : 'erro' });
      break;
    }

    case 'turn/failed':
    case 'error': {
      const turnId = params.turnId || params.turn && params.turn.id || codex.paneTurn.get(pane);
      // willRetry: o motor vai tentar de novo. O turno segue vivo (e o Parar também); avisa uma vez só.
      if (params.willRetry) {
        if (codexReconectando.get(pane) !== turnId) { codexReconectando.set(pane, turnId); emit(pane, 'note', { text: 'Reconectando', reconectando: true }); }
        break;
      }
      codexTurnRevision.set(pane, (codexTurnRevision.get(pane) || 0) + 1);
      codex.paneTurn.delete(pane);
      // o erro pode vir como texto ou como objeto {message, codexErrorInfo}
      const e = params.error;
      // R2-005: codexErrorInfo e objeto estruturado, nao texto — sem shortJson virava '[object Object]' na tela
      const texto = params.message
        || (typeof e === 'string' ? e : (e && (e.message || shortJson(e.codexErrorInfo))))
        || 'erro no Codex';
      const remoto = destinoDoPane(pane) !== 'local';
      const precisaEntrar = /revoked|unauthorized|log out and sign in|not logged in/i.test(texto);
      emit(pane, 'note', {
        text: texto + (precisaEntrar && remoto ? ' — use o menu / → Conta → trocar conta para entrar de novo na VPS.' : ''),
        error: true,
      });
      emit(pane, 'turn-end', { turnId, resultado: 'erro' });
      break;
    }

    case 'thread/tokenUsage/updated': {
      const tu = params.tokenUsage || {};
      // "last" e o tamanho da conversa agora; "total" seria o gasto acumulado
      const atual = (tu.last && tu.last.totalTokens) || (tu.total && tu.total.totalTokens) || 0;
      emit(pane, 'tokens', { total: atual, janela: tu.modelContextWindow || undefined });
      if (codexPaneBilling.get(pane) === 'api' && tu.total) {
        const tid = params.threadId || codex.paneToThread.get(pane);
        const uso = registrarUsoAstra(tid, tu.total);
        emit(pane, 'api-usage', uso);
        const turno = codex.paneTurn.get(pane);
        if (uso.remainingUsd <= 0 && tid && turno && !codexApiCortado.has(pane)) {
          codexApiCortado.add(pane);
          emit(pane, 'note', { text: 'O limite mensal dos créditos foi atingido. Parei este trabalho.', error: true });
          codexReq(destinoDoPane(pane), 'turn/interrupt', { threadId: tid, turnId: turno }).catch(() => {});
        }
      }
      break;
    }

    /* diff agregado do turno, pronto do lado do motor: alimenta o "ver mudanças" do carimbo
       de fim de turno. O Codex manda isto de verdade (esta na lista de notificacoes do CLI). */
    case 'turn/diff/updated':
      emit(pane, 'diff-turno', { diff: String(params.diff || '').slice(0, 300000) });
      break;

    /* consumo DESTE turno, separado do total da conversa (que continua saindo pelo
       'thread/tokenUsage/updated', intocado logo acima).
       ATENCAO: o codex-cli 0.153.4 ainda NAO emite este aviso — conferi a lista de
       notificacoes dentro do binario. Fica pronto para quando ele passar a emitir; ate la o
       carimbo do Codex mostra o tempo e as mudancas, sem a conta de tokens. */
    case 'turn/tokenUsage/updated': {
      const tuTurno = (params.tokenUsage && (params.tokenUsage.last || params.tokenUsage.total)) || params.tokenUsage || {};
      const entradaDoTurno = tuTurno.inputTokens || tuTurno.input_tokens || 0;
      const saidaDoTurno = tuTurno.outputTokens || tuTurno.output_tokens || 0;
      if (entradaDoTurno || saidaDoTurno) emit(pane, 'turno-uso', { entrada: entradaDoTurno, saida: saidaDoTurno });
      break;
    }

    case 'turn/plan/updated':
      emit(pane, 'plan', { steps: params.plan || [], plan: params.plan || [], explanation: params.explanation || '' });
      break;
    case 'item/plan/delta': {
      const text = (codexPlanText.get(params.itemId) || '') + (params.delta || '');
      codexPlanText.set(params.itemId, text); emit(pane, 'plan', { id: params.itemId, text, complete: false });
      break;
    }
    case 'thread/goal/updated':
      emit(pane, 'goal', { ...(params.goal || {}), goal: params.goal });
      break;
    case 'thread/goal/cleared':
      emit(pane, 'goal', { status: 'cleared', objective: '', goal: null });
      break;
    case 'thread/settings/updated':
      codexEffectiveSettings(pane, params.threadSettings || {});
      break;
    case 'model/rerouted':
      codexEffectiveSettings(pane, { model: params.toModel });
      emit(pane, 'note', { text: 'O motor mudou de ' + (params.fromModel || 'modelo') + ' para ' + (params.toModel || 'outro modelo') + (params.reason ? ': ' + params.reason : '.') });
      break;
    case 'thread/compacted':
      emit(pane, 'compactou', {});
      break;

    case 'thread/status/changed':
      if (params.status && params.status.type === 'idle') {
        codexTurnRevision.set(pane, (codexTurnRevision.get(pane) || 0) + 1);
        codex.paneTurn.delete(pane);
        emit(pane, 'turn-end', {});
      }
      break;
  }
}

function codexGlobalProcess(destino, data) {
  const payload = { destino, kind: 'process-output', ...data };
  enviarATodas('codex:event', payload);
  avisarWeb('codex:event', payload);
}
function mcpName(it) { return (it.server ? it.server + ' · ' : '') + (it.tool || 'MCP'); }
function shortJson(v) { if (v == null) return ''; try { return typeof v === 'string' ? v : JSON.stringify(v); } catch { return String(v); } }
function fileChangeArg(it) {
  const ch = it.changes || it.fileChanges || [];
  if (Array.isArray(ch) && ch.length) return ch.map(c => c.path || c.file || '').filter(Boolean).join(', ');
  return it.path || '';
}
/* O Codex manda a mudanca ja mastigada, e o formato varia conforme a versao: as vezes vem um
   patch unificado pronto, as vezes o par antes/depois. Pega o que houver. */
function edicaoDoCodex(it) {
  const ch = it.changes || it.fileChanges || [];
  const lista = Array.isArray(ch) ? ch : [];
  if (!lista.length) return null;
  const c = lista[0];
  const arquivo = c.path || c.file || it.path || '';
  if (!arquivo) return null;
  const pronto = c.unified_diff || c.unifiedDiff || c.diff || c.patch;
  if (typeof pronto === 'string' && pronto) return { arquivo, patch: pronto.slice(0, 40000) };
  const antes = c.old_content ?? c.oldContent ?? c.before ?? c.old_string;
  const depois = c.new_content ?? c.newContent ?? c.after ?? c.new_string;
  if (typeof depois === 'string') return { arquivo, partes: [{ antes: String(antes || ''), depois: String(depois) }] };
  return null;
}

function fileChangeSummary(it) {
  const ch = it.changes || it.fileChanges || [];
  if (Array.isArray(ch) && ch.length) return ch.map(c => (c.kind || c.type || 'alterado') + '  ' + (c.path || c.file || '')).join('\n');
  return shortJson(it);
}

/* O app-server nao aplica sozinho o ~/.codex/AGENTS.md, entao mandamos as regras da casa
   junto com cada conversa nova. Se o arquivo existir, ele manda; senao, vai o basico. */
function instrucoesCasa() {
  // só o idioma: quem é a pessoa e como ela quer a resposta vem do AGENTS.md DELA, logo abaixo
  const base = 'Responda SEMPRE em português do Brasil, nunca em inglês.';
  try {
    const f = path.join(HOME, '.codex/AGENTS.md');
    const txt = fs.readFileSync(f, 'utf8');
    if (txt.trim()) return base + '\n\n--- regras da casa (~/.codex/AGENTS.md) ---\n' + txt.slice(0, 12000);
  } catch {}
  return base;
}

const CODEX_MODE = {
  plan:        { policy: 'on-request', sandbox: 'read-only' },
  manual:      { policy: 'untrusted',  sandbox: 'workspace-write' },
  'auto-edit': { policy: 'on-request', sandbox: 'workspace-write' },
  auto:        { policy: 'on-request', sandbox: 'workspace-write' },
  /* "revisado" manda o pedido de permissao pra um revisor AUTOMATICO do proprio Codex
     (approvalsReviewer: auto_review), ainda dentro do sandbox de escrita na pasta:
     degrau entre Auto e "sem pedir permissao" — nao interrompe, mas nao e' cego. */
  revisado:    { policy: 'on-request', sandbox: 'workspace-write', reviewer: 'auto_review' },
  bypass:      { policy: 'never',      sandbox: 'danger-full-access' },
};
const CLAUDE_MODE = { manual: 'manual', 'auto-edit': 'acceptEdits', plan: 'plan', auto: 'auto', bypass: 'bypassPermissions' };

/* O settings.json do usuario tem defaultMode: bypassPermissions, que atropela qualquer
   --permission-mode. Para Manual e Auto funcionarem, escrevemos uma copia sem essa linha
   e carregamos ela por --settings, tirando o global do --setting-sources.            */
function claudeSettingsSemBypass() {
  try {
    const src = path.join(HOME, '.claude/settings.json');
    const d = JSON.parse(fs.readFileSync(src, 'utf8'));
    delete d.defaultMode;                       // existe tambem na raiz
    if (d.permissions) {
      delete d.permissions.defaultMode;
      delete d.permissions.additionalDirectories;  // isso liberava a home inteira sem perguntar
    }
    const out = path.join(app.getPath('userData'), 'claude-settings-sem-bypass.json');
    fs.writeFileSync(out, JSON.stringify(d));
    return out;
  } catch { return null; }
}

/* ---------- uma conversa, um dono so ----------
   O Mac e o iPhone falam com ESTE mesmo processo, e cada tela batiza os paineis de um jeito
   ("p1" no Mac, "w7k3p1" no telefone) para uma nao desligar o chat da outra. So que o NUMERO
   da conversa e o mesmo nos dois. Sem esta trava, escrever pelo celular numa conversa ja
   aberta no Mac subia um SEGUNDO agente no mesmo historico e na mesma pasta: os dois editando
   arquivo ao mesmo tempo, cada tela vendo so metade. Agora quem chega depois ouve que a
   conversa ja esta aberta, em vez de subir por cima. */
const donoDoFio = new Map();   // numero da conversa -> { paneId, engine } que esta com ela
const insistiuNoFio = new Map();  // painel -> conversa que ele ja tentou abrir uma vez
const paneStarts = new Map();    // reserva durante a abertura assíncrona; fechar invalida a resposta

// painel com motor de pe. E o que separa "aberta agora" de "sobrou de uma janela que fechou".
const paneVivo = (paneId) => paneStarts.has(paneId) || claudePanes.has(paneId) || codex.paneToThread.has(paneId)
  || cli.vivo(paneId) || acp.vivo(paneId) || adormecidos.has(paneId);

// de que tela e o painel: o telefone poe um "w" na frente dos ids (renderer/app.js:11)
const telaDoPane = (paneId) => (/^w/.test(String(paneId || '')) ? 'celular' : 'Mac');

/* Recarregar a tela (⌘R ou a tela viva) renumera os chats (p1, p2...) mas NAO desliga os agentes que
   rodavam com os numeros antigos. A conversa continuava "aberta" num painel que ja nao existe, e a
   1a mensagem do chat novo era recusada ("ja esta aberta em outro chat desta tela"); so a 2a passava.
   Cada painel guarda em que "geracao" da tela nasceu: dono de geracao anterior e fantasma, e quem
   chega assume a conversa na hora, sem recusar. Painel do celular (prefixo w) nao depende da tela. */
const geracaoDaTela = new WeakMap();
const geracaoDe = (w) => (w && geracaoDaTela.get(w)) || 0;
const subirGeracaoDaTela = (w) => { if (w) geracaoDaTela.set(w, geracaoDe(w) + 1); };
const geracaoDoPane = new Map();   // paneId -> geracao da tela quando assumiu a conversa
const donoOrfao = (dono) => !!dono && !/^w/.test(String(dono.paneId))
  && geracaoDoPane.has(dono.paneId) && geracaoDoPane.get(dono.paneId) < geracaoDe(janelaDoId(dono.paneId));

/* Quem esta com esta conversa, se nao for o proprio painel que pergunta. Dono que ja morreu
   (janela fechada, motor derrubado) sai do mapa na hora: trava nao pode virar cadeado. */
function outroDonoDoFio(fio, paneId) {
  const chave = String(fio || '');
  const dono = chave ? donoDoFio.get(chave) : null;
  if (!dono || dono.paneId === paneId) return null;
  if (!paneVivo(dono.paneId)) { donoDoFio.delete(chave); return null; }
  return dono;
}

// o painel larga a conversa que era dele (fechou o chat, trocou de pasta, abriu outra)
function soltarFio(paneId) {
  for (const [fio, dono] of donoDoFio) if (dono.paneId === paneId) donoDoFio.delete(fio);
  insistiuNoFio.delete(paneId);
  geracaoDoPane.delete(paneId);
}

// guarda quem esta com a conversa; um painel so pode estar em uma por vez
function marcarDonoDoFio(paneId, fio, engine) {
  if (!fio) return;
  const antes = donoDoFio.get(String(fio));
  soltarFio(paneId);
  donoDoFio.set(String(fio), { paneId, engine: engine || (antes && antes.engine) || 'claude' });
  geracaoDoPane.set(paneId, geracaoDe(janelaDoId(paneId)));
}

/* ======================= motor CLAUDE ======================= */
/* um processo `claude` por painel, protocolo stream-json */
const claudePanes = new Map();
let claudeGeracao = 0;  // paneId -> {proc, buf, blocks}
const avisoSinteticoAnterior = new Map();  // R3-013: paneId -> ultimo texto de erro sintetico avisado, evita nota repetida

/* 29/10: chat parado ADORMECE. Cada `claude` aberto segura de 350 a 500 MB mesmo sem fazer nada.
   Depois de 1 h sem uso (o cache do prompt ja venceu, entao religar nao gasta token a mais) o
   processo e encerrado em silencio e o painel continua igual na tela. A proxima mensagem religa
   na MESMA conversa (--resume), o mesmo caminho do religarSeContaMudou. Nunca adormece com turno
   rodando, tarefa em segundo plano, pergunta ou aprovacao aberta, despertador agendado
   (ScheduleWakeup/CronCreate/Monitor), worktree ou VPS. COCKPIT_ADORMECER_MIN muda o prazo (teste). */
const ADORMECER_MS = (Number(process.env.COCKPIT_ADORMECER_MIN) || 60) * 60 * 1000;
const FERRAMENTA_DESPERTADOR = /^(ScheduleWakeup|CronCreate|Monitor|RemoteTrigger)$/;
const adormecidos = new Map();   // paneId -> opts para religar a mesma conversa
const sonoTimer = new Map();     // paneId -> relogio do sono
function cancelarSono(paneId) {
  const t = sonoTimer.get(paneId);
  if (t) { clearTimeout(t); sonoTimer.delete(paneId); }
}
function agendarSono(paneId) {
  cancelarSono(paneId);
  const t = setTimeout(() => { sonoTimer.delete(paneId); adormecer(paneId); }, ADORMECER_MS);
  if (t.unref) t.unref();
  sonoTimer.set(paneId, t);
}
/* Há trabalho em andamento neste chat? Um turno (o dele, o que o Claude começa sozinho quando um
   ajudante termina, ou o Resumir) ou ajudante em segundo plano. Servidor ligado não conta.
   É a regra única de quem pergunta "posso fechar/interromper isto?". */
function claudeTrabalhando(st) { return !!(st && (st.rodando || st.ajudantes)); }
function podeAdormecer(paneId, st) {
  if (!st || claudePanes.get(paneId) !== st || st.parandoDeProposito) return false;
  if (st.rodando || st.fundo || st.bashFundo || st.despertador) return false;
  if (!st.sessionId || !st.opts || st.opts.worktree || ehRemoto(st.opts.cwd)) return false;
  for (const a of pendingApprovals.values()) if (a && a.paneId === paneId) return false;
  return true;
}
function adormecer(paneId) {
  const st = claudePanes.get(paneId);
  if (!st) return;
  // ainda ocupado (tarefa em segundo plano, pergunta aberta): olha de novo mais tarde
  if (!podeAdormecer(paneId, st)) { agendarSono(paneId); return; }
  const opts = { ...st.opts, resumeId: st.sessionId, fork: undefined };
  claudeStop(paneId);
  adormecidos.set(paneId, opts);
  anota('chat adormeceu depois de', Math.round(ADORMECER_MS / 60000), 'min parado:', paneId);
}
// religa o chat adormecido na mesma conversa; devolve true se subiu um processo
function acordar(paneId) {
  const opts = adormecidos.get(paneId);
  if (!opts || claudePanes.has(paneId)) return false;
  adormecidos.delete(paneId);
  anota('chat acordou:', paneId);
  return claudeStart(paneId, opts);
}

const claudeCwd = new Map();
/* O Claude Code nomeia a pasta da sessao trocando TODO caractere que nao e letra nem numero
   por traco. Aqui so trocava "/" e ".", entao pasta com espaco ou acento gerava um caminho
   que nao existe no disco e a conversa nunca voltava. Conferido: a pasta real do cliente
   "Maria Silva" e "-Users-...-Projetos-Maria-Silva", e a de "Meu Vault"
   e "-Users-...-Meu-Vault" (o "c cedilha" tambem vira traco). */
function caminhoReal(dir) {
  // O Claude Code resolve o atalho (realpath) ANTES de montar o nome da pasta da conversa.
  // A home do usuário tem varios atalhos (~/cockpit, ~/maquina-sites, ~/mcp-servers...)
  // apontando para ~/Documents/Sistemas/. Sem resolver aqui, o nome que montamos
  // aponta para uma pasta que nao existe no disco e a conversa volta vazia.
  try { return fs.realpathSync(String(dir)); } catch { return String(dir); }
}
function encodeCwd(dir) { return caminhoReal(dir).replace(/[^a-zA-Z0-9]/g, '-'); }

// texto oficial do modo ultracode do proprio Claude Code (o mesmo que a versao de terminal injeta)
const ULTRACODE_SP = 'Ultracode is on: optimize for the most exhaustive, correct answer — not the fastest or cheapest. Use the Workflow tool on every substantive task; token cost is not a constraint. See the Workflow tool\'s **Ultracode** section and quality patterns. Solo only on conversational/trivial turns.';

/* ---------- leva 10.5: worktree (branch isolada dentro da pasta do painel) ----------
   O CLI so aceita -w dentro de repositorio git: fora dele morre na hora, a cada mensagem, com
   erro em ingles. Por isso a conferencia acontece ANTES de subir o processo.
   R7 (a VPS, que o fork de origem nao tem): "vps:/opt/x" passaria por path.resolve virando
   "<pasta do app>/vps:/opt/x", o laco subiria ate a raiz do MAC e acharia um .git por engano.
   Entao pasta remota sai FALSO na primeira linha — a decisao de recusar o worktree remoto e
   de quem chama, nao deste laco. */
function dentroDeGit(dir) {
  if (!dir || ehRemoto(dir)) return false;
  let d = path.resolve(dir);
  for (let i = 0; i < 40; i++) {
    try { if (fs.existsSync(path.join(d, '.git'))) return true; } catch {}
    const acima = path.dirname(d);
    if (acima === d) return false;
    d = acima;
  }
  return false;
}
// nome que o git aceita como branch: sem "..", sem ".lock" no fim, sem ponto no fim
const nomeDeWorktree = (n) => {
  const t = String(n || '');
  return (/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(t) && !/\.\.|\.lock$|\.$/.test(t)) ? t : '';
};

// herdadas: tarefas de segundo plano do processo de antes, que acabou o limite da conta (religarSeContaMudou)
function claudeStart(paneId, opts, herdadas) {
  /* worktree invalido tem de ser recusado ANTES de matar o motor que ja estava rodando: o
     claudeStop() abaixo apaga o registro do painel, e se a validacao falhasse depois disso o
     motor antigo morria e nenhum novo subia, sem nenhum 'engine-down' pra destravar a tela
     (o guard do 'close' ve que o registro ja trocou e sai calado). */
  const nomeWtPedido = (!ehRemoto(opts.cwd) && opts.worktree) ? String(opts.worktree) : '';
  if (nomeWtPedido && !dentroDeGit(opts.cwd || HOME)) {
    emit(paneId, 'note', { text: 'A pasta deste chat não é um repositório git, e o worktree "' + nomeWtPedido + '" só funciona dentro de um. Use "Sair do worktree" no menu / do chat, ou troque a pasta.', error: true });
    return false;
  }
  if (nomeWtPedido && !nomeDeWorktree(nomeWtPedido)) {
    emit(paneId, 'note', { text: 'O nome de worktree "' + nomeWtPedido + '" não é aceito pelo git (não pode terminar em ponto nem em ".lock", nem ter ".." no meio). Use "Sair do worktree" no menu / do chat e entre de novo com outro nome.', error: true });
    return false;
  }
  claudeStop(paneId, !!herdadas);
  claudeCwd.set(paneId, opts.cwd || HOME);
  const args = [
    '--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--include-partial-messages',
    '--permission-mode', CLAUDE_MODE[opts.approval] || 'bypassPermissions',
  ];
  if (opts.sugestoes !== false && !ehRemoto(opts.cwd)) args.push('--prompt-suggestions');
  const modo = opts.approval || 'bypass';
  /* 26/09: o canal de pergunta (stdio) vai em TODO modo. No "sem pedir permissão" nenhuma
     ferramenta passa por ele (testado: Bash e Write seguem direto), só o que PRECISA de você —
     as perguntas do AskUserQuestion (a janelinha, como no VS Code) e o plano pronto do Plano. */
  args.push('--permission-prompt-tool', 'stdio');
  if (modo === 'bypass') {
    args.push('--dangerously-skip-permissions');
  } else {
    /* deixa o "sem pedir permissão" DISPONÍVEL (sem ligar): aprovar o plano volta para o modo
       de antes, e se ele era esse, o Claude precisa poder trocar para ele na mesma conversa */
    args.push('--allow-dangerously-skip-permissions');
    const sf = claudeSettingsSemBypass();
    if (sf) { args.push('--setting-sources', 'project,local'); args.push('--settings', sf); }
    if (sf && !ehRemoto(opts.cwd)) acrescentarTravaNoSettingsG4(sf);   // g4-seguranca: a trava de segurança entra no mesmo --settings
  }
  // g4-seguranca: no "sem pedir permissão" a trava de segurança vai como hook só deste chat (nunca no settings global)
  if (modo === 'bypass' && !ehRemoto(opts.cwd)) { const tf = settingsDaTravaClaudeG4(); if (tf) args.push('--settings', tf); }
  const provedor = opts.provedor && ehProvedor(opts.provedor) ? opts.provedor : '';
  // modelo de fora não conhece "esforço" nem o modo ultracode da Anthropic
  if (opts.effort && !provedor) args.push('--effort', opts.effort);
  // no esforco Maximo o painel vira "ultracode": ele passa a usar workflows (varios agentes
  // em paralelo) por conta propria. Em --print o CLI nasce com a regra contraria, entao alem
  // deste texto o renderer ainda manda a autorizacao junto da primeira mensagem.
  if (opts.effort === 'max' && !provedor) args.push('--append-system-prompt', ULTRACODE_SP);
  if (herdadas && herdadas.length) {
    const i = args.indexOf('--append-system-prompt'), texto = recadoDasHerdadas(herdadas);
    if (i >= 0) args[i + 1] += '\n\n' + texto; else args.push('--append-system-prompt', texto);
  }
  if (!provedor && typeof estudoNoArgsDoClaude === 'function') estudoNoArgsDoClaude(paneId, args);   // g2-estudar: o pane do Estudar leva a instrução de estudo no mesmo texto de sistema
  if (opts.model) args.push('--model', opts.model);
  if (opts.resumeId) args.push('--resume', opts.resumeId);
  // g6-automacao — modelo reserva (Opus caiu → Sonnet na mesma resposta). Só no Mac; desligável nos Ajustes
  { const cadeia = g6CadeiaReserva(opts, provedor); if (cadeia) args.push('--fallback-model', cadeia); }
  /* RAMIFICAR de verdade: --resume + --fork-session abre uma conversa NOVA levando o historico
     INTEIRO da antiga, e a de origem fica intacta. Linha nova, logo depois do --resume, para o
     argv sair na mesma ordem do fork de origem. Sem opts.fork nada muda: e o caminho de sempre. */
  if (opts.resumeId && opts.fork) args.push('--fork-session');
  // acesso amplo de saida so no modo que nao pergunta; nos outros ele pede na hora
  if (modo === 'bypass' && opts.cwd && opts.cwd !== HOME && !ehRemoto(opts.cwd)) args.push('--add-dir', HOME);

  /* leva 10.5 — worktree: branch isolada em .claude/worktrees/<nome>, que o proprio CLI cria
     (ou reaproveita) e onde ele trabalha. Fork de CODIGO, completando o de conversa.
     TODAS as linhas conferem ehRemoto: no painel da VPS o -w nem e cogitado. Sem opts.worktree
     nada aqui roda e o argv sai exatamente igual ao de sempre. */
  // validado no topo da funcao, antes do claudeStop; aqui so' usa o resultado
  const nomeWt = nomeWtPedido;
  if (nomeWt) args.push('-w', nomeDeWorktree(nomeWt));
  /* com -w o CLI entra em .claude/worktrees/<nome> ANTES de resolver a sessao: o .jsonl nasce
     na pasta do worktree, e o caminho que emitimos tem de ser esse (senao a conversa nao volta).
     A trava do args.includes e obrigatoria: nome recusado pelo git nao vira pasta nenhuma. */
  if (nomeWt && args.includes('-w')) claudeCwd.set(paneId, path.join(opts.cwd || HOME, '.claude', 'worktrees', nomeDeWorktree(nomeWt)));

  /* IA de chave = modelo pequeno ou barato. Medido em 07/10 com o Muse Glimmer: o pedido saía com 84 mil
     tokens (conectores MCP, lista de skills, hooks pessoais) e o 1º "oi" levou 8 minutos; sem isso são
     17 mil e 1,5 s. Então: sem MCP, sem skills, sem hooks/ajustes pessoais (o CLAUDE.md fica) e sem as
     sugestões automáticas, que gastam mais um pedido por resposta. */
  if (provedor) {
    const i = args.indexOf('--prompt-suggestions');
    if (i >= 0) args.splice(i, 1);
    if (!args.includes('--strict-mcp-config')) args.push('--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}');
    if (!args.includes('--disable-slash-commands')) args.push('--disable-slash-commands');
    if (!args.includes('--setting-sources')) args.push('--setting-sources', 'project,local');
  }
  /* g1-conversa — respostas visuais: o aviso do que a tela desenha (gráfico, diagrama, mini página)
     vai junto do --append-system-prompt. IA de chave (modelo pequeno) não recebe. */
  if (!provedor) juntarInstrucaoVisual(args);
  g6NegarConectores(paneId, opts, args, provedor);   // g6-automacao (conectores por aba)
  let proc;
  let contaId = '';   // conta do Claude em que ESTE processo nasce (fica fixa até ele morrer)
  if (ehRemoto(opts.cwd) && opts.provedor && ehProvedor(opts.provedor)) {
    emit(paneId, 'note', { text: 'O ' + provedoresMod.PROVEDORES[opts.provedor].nome + ' roda numa pasta do Mac, não na VPS. Escolha uma pasta do Mac neste chat.', error: true });
    claudePanes.delete(paneId);
    return false;
  }
  if (ehRemoto(opts.cwd)) {
    // roda o Claude DENTRO da VPS: o mesmo fluxo de stream-json vem pelo SSH
    const r = partesRemoto(opts.cwd);
    const semLocal = args.filter((a, i) => {
      if (a === '--settings' || a === '--setting-sources') return false;
      const antes = args[i - 1];
      return antes !== '--settings' && antes !== '--setting-sources';
    });
    const comando = 'cd ' + aspaSh(r.caminho) + ' && claude ' + semLocal.map(aspaSh).join(' ');
    // detached: o Claude pode ter filho seu (MCP server); sem isto o filho fica orfao vivo
    // quando o painel fecha, porque o kill so' atinge o processo principal (ver matarGrupoExtra)
    proc = spawn('ssh', argsSsh(r, comando), { env: buildEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: !EH_WIN });
  } else {
    let env = buildEnv();
    if (provedor) {
      try { env = provedores.ambiente(provedor, opts.model, env); }
      catch (e) { emit(paneId, 'note', { text: String(e && e.message || e), error: true }); return false; }
    } else {
      const ca = contasClaude.contaAtiva();
      contaId = ca.id;
      contasClaude.juntarConectores();   // o que o Claude instalou num chat de outra conta vale neste também
      if (ca.dir) { contasClaude.prepararDir(ca); env = contasClaude.envDaConta(ca, env); }
    }
    /* COCKPIT DA EQUIPE: a regra por pessoa reescreve os argumentos e o ambiente (equipe-servidor.js). No Mac isto não existe. */
    if (globalThis.__equipeArgs) {
      let r;
      try { r = globalThis.__equipeArgs(paneId, opts, args, env); }
      catch (e) { r = { error: 'Não consegui preparar esta conversa: ' + (e && e.message || e) }; }
      if (!r || r.error) { emit(paneId, 'note', { text: (r && r.error) || 'Conversa recusada.', error: true }); claudePanes.delete(paneId); emit(paneId, 'engine-down', {}); return false; }
      if (r.env) env = r.env;
      if (r.cwd) { opts.cwd = r.cwd; claudeCwd.set(paneId, r.cwd); }
    }
    proc = spawnBin(CLAUDE_BIN, args, { cwd: opts.cwd || HOME, env, stdio: ['pipe', 'pipe', 'pipe'], detached: !EH_WIN });
  }
  // modo guardado no motor: o pedido de aceite que chega no "sem pedir permissão" é aprovado aqui
  const st = { proc, buf: '', geracao: ++claudeGeracao, modo, provedor, conta: contaId, opts: { ...opts } };
  const decoder = new StringDecoder('utf8');
  claudePanes.set(paneId, st);

  proc.stdout.on('data', (chunk) => {
    if (claudePanes.get(paneId) !== st || st.parandoDeProposito) return;
    st.buf += decoder.write(chunk);
    let i;
    while ((i = st.buf.indexOf('\n')) >= 0) {
      const line = st.buf.slice(0, i).trim(); st.buf = st.buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      claudeMessage(paneId, m);
    }
  });
  proc.stderr.on('data', (c) => {
    if (claudePanes.get(paneId) !== st || st.parandoDeProposito) return;
    const t = String(c).trim();
    // ruido normal do ssh nao vira aviso; erro de verdade sim
    if (!t || /Warning: Permanently added|Pseudo-terminal/i.test(t)) return;
    // Antes, tudo que o Claude local escrevia aqui era jogado fora, e o chat so dizia
    // "A conexao caiu" — sem nunca mostrar a frase em que o proprio CLI explica o problema
    // (conta vencida, conversa que nao existe mais, modelo invalido). Agora fica guardado.
    st.erro = ((st.erro || '') + t + '\n').slice(-1000);
    if (ehRemoto(opts.cwd)) emit(paneId, 'note', { text: 'VPS: ' + t.slice(0, 300), error: true });
  });
  // Se o processo do claude ja morreu e alguem escreve no stdin dele, o Node emite 'error'
  // no stream. Evento 'error' sem ouvinte = excecao nao tratada = o Electron inteiro fecha,
  // levando junto todas as abas e todos os chats. Este ouvinte e o que impede isso.
  proc.stdin.on('error', (e) => {
    anota('stdin do claude caiu:', e && e.message);
    quedaDoClaude(paneId, st);
  });
  // handshake que liga o canal de permissao (e devolve a lista de skills)
  try { proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'init-' + paneId, request: { subtype: 'initialize', hooks: {} } }) + '\n'); } catch {}
  proc.on('close', (code) => {
    // so apaga se o registro ainda for DESTE processo. Se o painel ja subiu um claude novo
    // (troca de modelo, de modo, de esforco), apagar aqui mataria o registro do novo: o chat
    // ficaria com "a conexao caiu" mentindo e sobraria um processo orfao rodando escondido.
    if (claudePanes.get(paneId) !== st) return;
    claudePanes.delete(paneId);
    if (st.parandoDeProposito) return;
    // diz o MOTIVO, em vez de so "a conexao caiu"
    if (st.erro) emit(paneId, 'note', { text: st.erro.trim().slice(-400), error: true, ...g6ErroDeConta(paneId, st.erro, st) });
    else if (code) emit(paneId, 'note', { text: 'O Claude saiu com erro (código ' + code + ').', error: true });
    // UNICO caso em que o fio da conversa deve ser solto: o proprio Claude avisa que aquela
    // conversa nao existe mais. Em toda outra queda (limite de uso, internet, ssh) o id
    // continua valendo e a proxima mensagem TEM de voltar para ela.
    if (st.erro && /No conversation found with session ID/i.test(st.erro)) emit(paneId, 'sessao-sumiu', {});
    else guardarFalasPerdidas(paneId, st);
    emit(paneId, 'engine-down', {});
  });
  proc.on('error', (e) => {
    const meu = claudePanes.get(paneId) === st;
    if (!meu || st.parandoDeProposito) return;
    if (meu) claudePanes.delete(paneId);
    guardarFalasPerdidas(paneId, st);
    emit(paneId, 'note', { text: 'Erro: ' + e.message, error: true });
    // o 'close' que vem em seguida sai calado (a guarda ve que o registro ja nao e deste
    // processo), entao o aviso que DESTRAVA a tela precisa sair daqui: sem ele o chat fica
    // girando "trabalhando..." para sempre quando o claude nem consegue abrir
    if (meu && !st.parandoDeProposito) emit(paneId, 'engine-down', {});
  });
  return true;
}

/* 22/12: escrever num Claude que acabou de morrer dava só "A conexão caiu", sem o motivo. Quem sabe o
   motivo é o 'close' do processo, que chega logo atrás com a última frase que ele escreveu: apagar o
   registro aqui calava o 'close'. Agora ele cuida da queda; se em 2 s não vier, vale o aviso simples. */
const ESPERA_DO_MOTIVO_MS = 2000;
function quedaDoClaude(paneId, st) {
  if (claudePanes.get(paneId) !== st || st.caindo) return;
  st.caindo = setTimeout(() => {
    if (claudePanes.get(paneId) !== st) return;
    claudePanes.delete(paneId);
    if (st.parandoDeProposito) return;
    guardarFalasPerdidas(paneId, st);
    emit(paneId, 'engine-down', {});
  }, ESPERA_DO_MOTIVO_MS);
}

/* 22/12: a mensagem mandada no instante em que ele morre fica na tela como entregue, mas não chegou. Ela espera
   aqui e vai na frente da próxima, se a conversa gravada mostrar que não chegou mesmo (fala-perdida.js). */
const falasPerdidas = new Map();   // conversa -> { paneId, em, falas }
const sessaoDoClaude = (st) => st.sessionId || (st.opts.fork ? '' : st.opts.resumeId) || '';
// pela conversa, e não pelo número do chat: no time, religar troca o número. Lá ele começa pela pessoa (ana~m1), e a perdida de uma não sai na fala de outra
const chaveDaPerdida = (paneId, st) => sessaoDoClaude(st) && (/^.+?~|$/.exec(String(paneId))[0] + sessaoDoClaude(st));
function conversaGravada(paneId, sessao) {   // onde está e quanto tem; {} = sem como conferir
  const cwd = claudeCwd.get(paneId) || HOME;
  if (!sessao || ehRemoto(cwd)) return {};
  const arq = path.join(CLAUDE_PROJ, encodeCwd(cwd), sessao + '.jsonl');
  try { return { arq, total: fs.statSync(arq).size }; } catch { return {}; }
}
const mandouParaClaude = (paneId, st, content, meio) => falaPerdida.mandou(st, content, meio, conversaGravada(paneId, sessaoDoClaude(st)).total);
function guardarFalasPerdidas(paneId, st) {
  const falas = falaPerdida.semResposta(st), chave = chaveDaPerdida(paneId, st);
  if (!falas.length || !chave) return;
  const antes = falasPerdidas.get(chave);   // a que ainda esperava a próxima (depois dela só foi um comando)
  falasPerdidas.delete(chave);
  falasPerdidas.set(chave, { paneId, em: Date.now(), falas: [...(antes ? antes.falas : []), ...falas] });
  if (falasPerdidas.size > 20) falasPerdidas.delete(falasPerdidas.keys().next().value);   // conversa que ficou sem próxima mensagem
}
const PERDIDA_NOUTRO_CHAT_MS = 3600000;   // aberta de novo dias depois, ele já não espera por ela (nem a vê na tela)
function comAsPerdidas(paneId, content) {
  const st = claudePanes.get(paneId), p = st && falasPerdidas.get(chaveDaPerdida(paneId, st));
  if (!p || (p.paneId !== paneId && Date.now() - p.em > PERDIDA_NOUTRO_CHAT_MS)) return content;
  // lê desde que a primeira saiu: numa resposta longa passam muitos MB depois dela
  const { arq, total } = conversaGravada(paneId, sessaoDoClaude(st)), desde = Math.min(...p.falas.map((f) => f.de || 0));
  const gravado = arq ? tailRead(arq, total >= desde ? total - desde : total) : null;
  const igual = JSON.stringify(content);   // ele mesmo mandou de novo: vai uma vez só
  const faltam = p.falas.filter((f) => JSON.stringify(f.content) !== igual && falaPerdida.faltou(f, gravado));
  if (faltam.length) anota('mensagem que não tinha chegado vai junto com a de agora:', paneId, faltam.length);
  return falaPerdida.juntar(faltam, content);
}

function descartarPendenciasClaude(paneId) {
  for (const [key, a] of pendingApprovals) {
    if (a.paneId === paneId && /^claude(?:-|$)/.test(a.kind)) pendingApprovals.delete(key);
  }
}
/* 22/12: o Claude retirou um pedido que tinha feito (parou o ajudante, ou a resposta já não serve).
   O cartão sai da tela: responder a ele não chegaria a ninguém. */
function pedidoRetiradoClaude(paneId, reqId) {
  for (const [key, a] of [...pendingApprovals]) {
    if (!a || a.paneId !== paneId || a.reqId !== reqId || !/^claude(?:-|$)/.test(a.kind)) continue;
    pendingApprovals.delete(key);
    emit(paneId, a.kind === 'claude-perguntas' ? 'question-resolved' : 'pedido-respondido', { key });
  }
}
function pedidoClaudeAtual(a) {
  return !!(a && a.processo && claudePanes.get(a.paneId) === a.processo && !a.processo.parandoDeProposito);
}

/* A conta acabou o limite com tarefa em segundo plano: o chat renasce na outra conta e o comando segue vivo.
   Cada comando de fundo tem o próprio grupo de processos e grava a saída em arquivo; quem o derruba é o Claude,
   quando fecha com educação (SIGTERM). Morto de uma vez, o comando continua (testado no Claude real em 24/12).
   No Windows não há como separar: o comando para junto. */
function soltarClaude(proc) {
  if (!EH_WIN && proc && Number.isInteger(proc.pid) && proc.pid > 1) { try { process.kill(proc.pid, 'SIGKILL'); } catch {} }
  return matarGrupoExtra(proc);   // os conectores (MCP) ficaram no grupo dele: fecham aqui
}
// o Claude novo recebe do CLI que a tarefa "não terminou": sem isto ele refaz um comando que ainda está rodando
function recadoDasHerdadas(tarefas) {
  const ehAjudante = (t) => /agent|workflow|teammate/i.test(String(t.task_type || ''));
  const linha = (t) => '- ' + (ehAjudante(t) ? 'ajudante' : 'comando') + ' ' + String(t.task_id || t.id || '') + ': ' + String(t.description || 'sem descrição').replace(/\s+/g, ' ').slice(0, 200);
  return '[Cockpit] A conta do Claude desta conversa ficou sem limite e a conversa reabriu em outra conta. Na hora, isto estava em segundo plano:\n'
    + tarefas.slice(0, 20).map(linha).join('\n') + '\n'
    + (EH_WIN ? 'Tudo isso parou.' : 'Os comandos NÃO foram interrompidos, mesmo que apareçam como parados, e você não será avisado quando terminarem. Os ajudantes pararam.')
    + ' Antes de refazer qualquer um, confira se ele ainda roda e leia a saída que já existe.';
}

function claudeStop(paneId, soltar) {
  somConclusao.cancelar(paneId);
  cancelarSono(paneId); adormecidos.delete(paneId);
  const st = claudePanes.get(paneId);
  let matando = Promise.resolve();
  if (st) {
    st.parandoDeProposito = true;
    claudePanes.delete(paneId);
    // mata o GRUPO, nao so' o processo: filho que o Claude tenha disparado (MCP server) senao
    // fica orfao rodando escondido (precisa do spawn com detached: !EH_WIN acima)
    matando = soltar ? soltarClaude(st.proc) : matarGrupoExtra(st.proc);
  }
  const delta = filaDelta.get(paneId);
  if (delta) { clearTimeout(delta.timer); filaDelta.delete(paneId); }
  blocosAoVivo.delete(paneId); streamMsgId.delete(paneId);
  descartarPendenciasClaude(paneId);
  ultimoContexto.delete(paneId);
  claudeCwd.delete(paneId);   // R2-036: senao fica crescendo pra sempre, um chat fechado atras do outro
  avisoSinteticoAnterior.delete(paneId);   // R3-013: mesma razao, senao cresce pra sempre
  return matando;   // R2-034: shutdown() espera este SIGKILL de garantia antes de fechar o app
}

/* Unico lugar que fala com o claude. Antes cada comando escrevia direto no stdin, e escrever
   num processo que acabou de morrer derrubava o app inteiro. Aqui a escrita e sempre
   protegida, e quando falha o painel recebe "engine-down" em vez de ficar pendurado. */
function escreverClaude(paneId, obj) {
  if (!claudePanes.has(paneId) && adormecidos.has(paneId)) {
    if (!(obj && obj.type === 'user')) return true;
    acordar(paneId);
  }
  const st = claudePanes.get(paneId);
  if (!st || !st.proc || !st.proc.stdin || st.proc.stdin.destroyed || !st.proc.stdin.writable) {
    // Nao basta devolver false: sem o 'engine-down' a tela mantem "ja esta ligado" e o envio
    // seguinte pula o religar. O chat repetia "manda de novo que ele religa" para sempre.
    if (st) quedaDoClaude(paneId, st);
    else if (!paneStarts.has(paneId)) emit(paneId, 'engine-down', {});   // Parar com ele ainda ligando: nada caiu
    return false;
  }
  try {
    st.proc.stdin.write(JSON.stringify(obj) + '\n');
    return true;
  } catch (e) {
    anota('nao consegui falar com o claude:', e && e.message);
    quedaDoClaude(paneId, st);
    return false;
  }
}

/* ---------- print que o agente tirou ----------
   Imagem dentro do RESULTADO de uma ferramenta. Ate aqui era jogada fora (no Claude) ou virava
   um paredao de base64 no texto do passo (no Codex). Dois formatos:
     Claude    -> { type:'image', source:{ type:'base64', media_type, data } }
     MCP/Codex -> { type:'image', mimeType, data }
   Teto por imagem e por resultado: e' pra ver o print, nao pra guardar um filme na tela. */
const LIM_IMG_PASSO = 3 * 1024 * 1024;   // em base64 (~2,2 MB de png)
const MAX_IMG_PASSO = 4;
function imagensDoResultado(content) {
  const lista = Array.isArray(content) ? content
    : (content && Array.isArray(content.content) ? content.content : []);
  const out = [];
  // conta quantas sumiram por tamanho, pra quem chama poder avisar em vez de sumir calado
  out.descartadas = 0;
  for (const x of lista) {
    if (!x || x.type !== 'image') continue;
    const dados = (x.source && x.source.type === 'base64' && x.source.data) || x.data || '';
    if (!dados || typeof dados !== 'string') continue;
    if (dados.length > LIM_IMG_PASSO) { out.descartadas++; continue; }
    out.push({ mime: (x.source && x.source.media_type) || x.mimeType || 'image/png', dados });
    if (out.length >= MAX_IMG_PASSO) break;
  }
  return out;
}

const ultimoContexto = new Map();   // paneId → { total, modelo } da última chamada do chat principal
function claudeMessage(paneId, m) {
  if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
    const stSono = claudePanes.get(paneId);
    if (stSono) for (const c of m.message.content) {
      if (!c || c.type !== 'tool_use') continue;
      if (FERRAMENTA_DESPERTADOR.test(String(c.name || ''))) stSono.despertador = true;
      if (c.name === 'Bash' && c.input && c.input.run_in_background) stSono.bashFundo = true;
    }
  }
  if (m.type === 'prompt_suggestion') {
    const raw = m.suggestion ?? m.prompt ?? m.text ?? m.value;
    const itens = [...new Set((Array.isArray(raw) ? raw : [raw]).map(x =>
      typeof x === 'string' ? x : x && typeof x === 'object' ? (x.text || x.prompt || x.suggestion || '') : '')
      .filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 4000)))].slice(0, 2);
    if (itens.length) emit(paneId, 'sugestao', { itens });
    return;
  }

  if (m.type === 'control_response' && g6RespostaDeControle(paneId, m)) return;   // g6-automacao (diagnóstico dos conectores)
  if (m.type === 'control_response') return;
  if (m.type === 'control_cancel_request') { pedidoRetiradoClaude(paneId, m.request_id); return; }
  if (m.type === 'control_request' && m.request && m.request.subtype === 'can_use_tool') {
    const atual = claudePanes.get(paneId);
    const key = 'cl_' + paneId + '_' + (atual ? atual.geracao : 'encerrado') + '_' + m.request_id;
    /* 26/09 — como no VS Code: pergunta da IA vira a janelinha de opções, e o plano pronto do
       modo Plano vira o cartão "Executar". Os dois não são pedido de permissão: a resposta
       volta por pane:perguntas / pane:plano (as respostas vão em updatedInput.answers). */
    if (m.request.tool_name === 'AskUserQuestion' && m.request.input && Array.isArray(m.request.input.questions)) {
      const dados = { key, questions: m.request.input.questions };
      pendingApprovals.set(key, { kind: 'claude-perguntas', paneId, processo: claudePanes.get(paneId), reqId: m.request_id, input: m.request.input, evento: { tipo: 'perguntas', dados } });
      emit(paneId, 'perguntas', dados);
      return;
    }
    if (m.request.tool_name === 'ExitPlanMode') {
      const inp = m.request.input || {};
      const dados = { key, plano: String(inp.plan || ''), arquivo: String(inp.planFilePath || '') };
      pendingApprovals.set(key, { kind: 'claude-plano', paneId, processo: claudePanes.get(paneId), reqId: m.request_id, input: inp, evento: { tipo: 'plano-pronto', dados } });
      emit(paneId, 'plano-pronto', dados);
      return;
    }
    /* 29/09: no "sem pedir permissão" o Claude principal não pergunta, mas os AJUDANTES em segundo
       plano (Agent e Workflow do ULTRACODE) ainda pedem aceite para apagar pasta (rm -rf com curinga
       ou variável). Antes de 26/09 isso era negado calado; com o canal aberto em todo modo virou
       cartão que ficava a noite inteira esperando. Neste modo o Cockpit aprova sozinho. */
    // g4-seguranca: ação da lista de perigosas não é aprovada sozinha: vira o cartão travado (sem "sempre", sem Enter)
    if (cartaoDaTravaClaudeG4(paneId, key, m)) return;
    if (atual && atual.modo === 'bypass') {
      anota('aceite automatico (sem pedir permissao):', paneId, m.request.tool_name || '', Registro.resumoDoPedido(m.request.input));
      escreverClaude(paneId, { type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { behavior: 'allow', updatedInput: m.request.input || {} } } });
      return;
    }
    /* tool + mudanca: o cartão de autorização do redesenho mostra o antes/depois do que ele vai
       permitir (README, "Pedido de autorização"). O ACP já mandava; o Claude saía sem diff. É o
       MESMO dado que o passo de edição usa (dadosDaEdicao), só que antes de ele permitir. */
    const dadosEvento = {
      key, title: 'Claude quer usar: ' + (m.request.tool_name || 'ferramenta'),
      detail: claudeToolArg(m.request.tool_name, m.request.input), reason: '',
      tool: m.request.tool_name || '', mudanca: dadosDaEdicao(m.request.tool_name, m.request.input),
    };
    // o antes/depois do cartão ganha o número da linha quando dá para saber (arquivo no Mac)
    if (dadosEvento.mudanca && !ehRemoto(claudeCwd.get(paneId))) numerarPedidoDeEdicao(m.request.tool_name, m.request.input, dadosEvento.mudanca);
    /* "Sempre permitir" (README, "Pedido de autorização"): o botão só aparece quando o PRÓPRIO
       Claude oferece a regra (permission_suggestions) e não pediu para esconder
       (suppress_always_allow_rule). A resposta "sempre" devolve essas mesmas sugestões em
       updatedPermissions: quem decide o alcance da regra é o Claude, igual ao terminal dele. */
    const sugestoes = Array.isArray(m.request.permission_suggestions) ? m.request.permission_suggestions.filter(s => s && typeof s === 'object') : [];
    const podeSempre = sugestoes.length > 0 && m.request.suppress_always_allow_rule !== true;
    dadosEvento.allowAlways = podeSempre;
    // "não aprovável por uma tecla perdida": o Enter não permite este pedido, só o clique
    if (m.request.default_to_no === true) dadosEvento.semEnter = true;
    /* a sugestão de "editar sem perguntar nesta sessão" é uma troca de modo: a tela precisa
       saber, senão o botão de permissão continuava dizendo "Manual" com o Claude editando sozinho */
    const trocaModo = podeSempre && sugestoes.find(s => s.type === 'setMode' && typeof s.mode === 'string');
    const modoDaTela = trocaModo && Object.keys(CLAUDE_MODE).find(k => CLAUDE_MODE[k] === trocaModo.mode);
    if (modoDaTela) dadosEvento.sempreModo = modoDaTela;
    if (m.request.agent_id) dadosEvento.ajudante = true;   // o cartão fica quando a resposta principal termina
    // evento guardado igual ao emit: e o que 'pane:estado' devolve pro celular reconectar sem perder a tarja
    pendingApprovals.set(key, { kind: 'claude', paneId, ajudante: !!m.request.agent_id, processo: claudePanes.get(paneId), reqId: m.request_id, input: m.request.input, sugestoes: podeSempre ? sugestoes : null, evento: { tipo: 'approval', dados: dadosEvento } });
    emit(paneId, 'approval', dadosEvento);
    return;
  }
  if (m.type === 'stream_event' && m.event) {
    const ev = m.event;
    // o que um agente escreve e pensa é a conversa DELE com o Claude: aparecia como resposta e sumia ao reabrir o chat
    if (m.parent_tool_use_id) return;
    if (ev.type === 'message_start') {
      somConclusao.evento(paneId, 'turn-activity');
      const st = claudePanes.get(paneId);
      if (st) { if (!st.rodando) st.desde = Date.now(); st.rodando = true; cancelarSono(paneId); falaPerdida.respondendo(st); }   // vale também para o turno que ele começa sozinho
    }
    if (ev.type === 'message_start' && ev.message && ev.message.id) streamMsgId.set(paneId, ev.message.id);
    if (ev.type === 'content_block_delta') {
      const d = ev.delta || {};
      if (d.type === 'text_delta') {
        blocoAoVivo(paneId, streamMsgId.get(paneId), 'b' + ev.index);
        emitDelta(paneId, 'b' + ev.index, d.text || '');
      }
      else if (d.type === 'thinking_delta') emit(paneId, 'think-delta', { text: d.thinking || '' });
    }
    return;
  }
  /* tamanho da conversa = o que a ÚLTIMA chamada do chat principal mandou e recebeu (entrada +
     cache criado + cache lido + saída). Mensagem de agente (parent_tool_use_id) é outra conversa. */
  if (m.type === 'assistant' && m.message && m.message.usage && !m.parent_tool_use_id && m.message.model !== '<synthetic>') {
    const us = m.message.usage;
    const total = (us.input_tokens || 0) + (us.cache_creation_input_tokens || 0) + (us.cache_read_input_tokens || 0) + (us.output_tokens || 0);
    if (total) ultimoContexto.set(paneId, { total, modelo: String(m.message.model || '') });
  }
  if (m.type === 'assistant' && m.message) {
    (m.message.content || []).forEach((c, i) => {
      if (c.type === 'text' && m.parent_tool_use_id && m.message.model !== '<synthetic>') return;
      if (c.type === 'text') {
        emit(paneId, 'text-final', { id: idDoTextoFinal(paneId, m.message.id, i), text: c.text || '',
          ...(m.message.model === '<synthetic>' ? g6ErroDeConta(paneId, c.text) : {}) });
        /* R3-013: quando a API recusa por limite de sessao (ou outro erro sintetico: 529,
           sem internet, deslogado), o CLI nao cai — devolve isso como texto de assistente
           comum (m.message.model === '<synthetic>'). Sem checagem nenhuma, o Cockpit tratava
           igual resposta de verdade: nao avisava nada, e cada 'Continue' so duplicava a mesma
           instrucao no historico, sem nenhum trabalho acontecendo. Reaproveita o canal 'note'
           (generico, ja chega no Mac e no iPhone) com o texto ORIGINAL do CLI — nao inventa
           frase fixa de 'limite de sessao' porque o mesmo caminho cobre outros erros sinteticos
           tambem. Dedupe: so avisa de novo se o texto mudar, senao cada retentativa ('Continue')
           enche a tela com o mesmo aviso repetido. */
        if (m.message.model === '<synthetic>') {
          if (c.text && avisoSinteticoAnterior.get(paneId) !== c.text) {
            avisoSinteticoAnterior.set(paneId, c.text);
            emit(paneId, 'note', { text: c.text, error: true, ...g6ErroDeConta(paneId, c.text) });
          }
          // fora do "já avisei": o mesmo erro pela 2ª vez também tem de trocar de conta
          if (c.text) trocarSeAContaFalhou(paneId, c.text);
        }
        // R4-003: texto de modelo DE VERDADE no meio da conversa prova que o episodio de erro
        // sintetico passou. Limpa o dedupe aqui, senao o MESMO aviso (ex.: limite semanal fixo)
        // que bater de novo mais tarde na mesma conversa fica engolido pra sempre.
        else if (c.text) avisoSinteticoAnterior.delete(paneId);
      }
      /* O agente te chamou (PushNotification). Sem terminal, o CLI descarta a notificacao e
         responde "not sent": a chamada passa por aqui ANTES disso e o Cockpit entrega ele
         mesmo — tambem quando vem de um sub-agente, porque quem chamou foi ele do mesmo jeito.
         O ramo generico de tool_use logo abaixo segue intocado. */
      else if (c.type === 'tool_use' && c.name === 'PushNotification') {
        const texto = [c.input && c.input.title, c.input && c.input.message]
          .filter(Boolean).join(': ').replace(/\s+/g, ' ').trim().slice(0, 300);
        if (texto) emit(paneId, 'aviso-agente', { texto });
        emit(paneId, 'tool-start', { id: c.id, name: c.name, arg: texto, edicao: null, tarefas: null });
      }
      else if (c.type === 'tool_use') emit(paneId, 'tool-start', {
        id: c.id, name: c.name, arg: claudeToolArg(c.name, c.input),
        edicao: dadosDaEdicao(c.name, c.input),
        tarefas: c.name === 'TodoWrite' && c.input ? c.input.todos : null,
      });
    });
    return;
  }
  if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
    for (const c of m.message.content) {
      if (c.type === 'tool_result') {
        let txt = '';
        if (typeof c.content === 'string') txt = c.content;
        else if (Array.isArray(c.content)) txt = c.content.map(x => x && x.type === 'text' ? x.text : '').join('\n');
        const imagens = imagensDoResultado(c.content);
        // imagem grande demais (>3MB base64) sumia sem nenhum aviso; agora entra no texto
        if (imagens.descartadas) txt = (txt ? txt + '\n' : '') + '(' + (imagens.descartadas === 1 ? '1 imagem' : imagens.descartadas + ' imagens') + ' grande(s) demais para mostrar)';
        emit(paneId, 'tool-end', { id: c.tool_use_id, output: txt, error: !!c.is_error, ...(imagens.length ? { imagens } : {}) });
      }
    }
    return;
  }
  // 26/09: o Claude resumiu a conversa (sozinho, quando encheu, ou pelo Resumir): a faixa "Conversa resumida"
  if (m.type === 'system' && m.subtype === 'status' && m.status === 'compacting') { emit(paneId, 'compacting', {}); return; }
  // g6-automacao — modelo reserva: o principal caiu e o CLI seguiu no reserva NA MESMA resposta
  if (m.type === 'system' && m.subtype === 'model_fallback') { g6AvisarReserva(paneId, m); return; }
  if (m.type === 'system' && m.subtype === 'compact_boundary') { emit(paneId, 'compactou', {}); return; }
  if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
    g6AnotarConectoresVistos(paneId, m);   // g6-automacao (conectores por aba)
    // o numero REAL da conversa so aparece aqui (ao ramificar ele nasce diferente do pedido)
    marcarDonoDoFio(paneId, m.session_id, 'claude');
    { const st1 = claudePanes.get(paneId); if (st1) st1.sessionId = m.session_id; }
    { const st0 = claudePanes.get(paneId); if (st0 && st0.provedor) lembrarProvedorDaConversa(m.session_id, st0.provedor); }
    emit(paneId, 'sessao', { id: m.session_id, file: path.join(CLAUDE_PROJ, encodeCwd(claudeCwd.get(paneId) || HOME), m.session_id + '.jsonl') });
    return;
  }
  /* ---------- o time de agentes ----------
     Quando ele lanca subagente (ferramenta Agent) ou um workflow, o CLI ja conta TUDO por aqui:
     quem comecou, em que fase esta, que ferramenta cada um esta usando agora e quando terminou.
     Nada disso ia para a tela — o app so via o "tool_use" da chamada, uma linha igual a de um
     Read. Estes quatro avisos sao o que alimenta o painel de agentes; nao precisa de flag nova
     no CLI nem de ler arquivo no disco. */
  if (m.type === 'system' && m.subtype === 'task_started') {
    emit(paneId, 'agentes', { ev: 'inicio', id: m.task_id, toolId: m.tool_use_id,
      desc: m.description || '', tipo: m.subagent_type || '', classe: m.task_type || '',
      workflow: m.workflow_name || '', fundo: !!m.is_backgrounded, nivel: m.spawn_depth || 1,
      prompt: String(m.prompt || '').slice(0, 400), em: Date.now() });
    return;
  }
  if (m.type === 'system' && m.subtype === 'task_progress') {
    emit(paneId, 'agentes', { ev: 'andamento', id: m.task_id, desc: m.description || '',
      ferramenta: m.last_tool_name || '', resumo: String(m.summary || '').slice(0, 200),
      uso: m.usage || null, fluxo: Array.isArray(m.workflow_progress) ? m.workflow_progress : null,
      em: Date.now() });
    return;
  }
  if (m.type === 'system' && m.subtype === 'task_updated') {
    emit(paneId, 'agentes', { ev: 'mudou', id: m.task_id, patch: m.patch || {}, em: Date.now() });
    return;
  }
  if (m.type === 'system' && m.subtype === 'task_notification') {
    if (m.reason === 'unfinished_at_resume') { const st1 = claudePanes.get(paneId); if (st1) st1.sobraAoReabrir = true; }
    emit(paneId, 'agentes', { ev: 'fim', id: m.task_id, estado: m.status || 'completed',
      resumo: String(m.summary || '').slice(0, 300), uso: m.usage || null, em: Date.now() });
    return;
  }
  if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
    { const st2 = claudePanes.get(paneId);
      if (st2) {
        const abertas = (Array.isArray(m.tasks) ? m.tasks : []).filter(x => x && !/^(completed|failed|killed|stopped|cancelled)$/i.test(String(x.status || '')));
        st2.fundo = abertas.length;
        st2.fundoLista = abertas;
        st2.ajudantes = abertas.filter(x => !x.ambient && /agent|workflow|teammate/i.test(String(x.task_type || ''))).length;   // mesma régua da bolinha da aba
        st2.bashFundo = false;   // a lista do CLI ja conta o comando em segundo plano
      } }
    emit(paneId, 'agentes', { ev: 'lista', tarefas: Array.isArray(m.tasks) ? m.tasks : [], em: Date.now() });
    return;
  }
  if (m.type === 'result') {
    /* conversa reaberta com tarefa de fundo inacabada: o CLI fecha um turno vazio só para contar isso, ANTES de
       responder. Tratado como fim, o chat dizia "terminou" com o Claude ainda começando. */
    { const st1 = claudePanes.get(paneId);
      if (st1 && st1.sobraAoReabrir) {
        st1.sobraAoReabrir = false;
        if (!m.is_error && !m.result && !m.num_turns && st1.rodando) return;
      } }
    blocosAoVivo.delete(paneId);   // turno fechado: os numeros do ao vivo nao servem ao proximo
    const u = m.usage || {};
    /* 26/09: a bolinha do contexto vivia vermelha. O usage do 'result' SOMA todas as chamadas do
       turno — e o cache_read relê a conversa inteira a cada passo: 20 passos numa conversa de
       100 mil davam "2 milhões" contra uma janela de 200 mil. O tamanho da conversa é o da
       ÚLTIMA chamada do chat principal (guardado em ultimoContexto, no 'assistant'). E a janela
       é a do modelo principal, não a do primeiro da lista (o Haiku dos bastidores vinha antes). */
    const ult = ultimoContexto.get(paneId);
    let janela = 0;
    try {
      const mu = m.modelUsage || {};
      const principal = ult && ult.modelo && Object.keys(mu).find(k => k === ult.modelo || k.startsWith(ult.modelo) || ult.modelo.startsWith(k));
      if (principal) janela = mu[principal].contextWindow || 0;
      else janela = Math.max(0, ...Object.values(mu).map(x => (x && x.contextWindow) || 0));
    } catch {}
    if (ult && ult.total) emit(paneId, 'tokens', { total: ult.total, janela: janela || undefined });
    const st = claudePanes.get(paneId);
    const parado = !!(st && st.interrompido && m.subtype === 'error_during_execution');
    if (st) st.interrompido = false;
    if (m.is_error && !parado) {
      emit(paneId, 'note', { text: String(m.result || m.subtype), error: true, ...g6ErroDeConta(paneId, m.result) });
      if (m.result) trocarSeAContaFalhou(paneId, String(m.result));
    }
    /* quanto o TURNO consumiu (nao o tamanho da conversa, que ja saiu no 'tokens' acima): vai
       pro carimbo de fim de turno. cache_read fica de fora — e' releitura, nao consumo novo.
       Nomes proprios porque o 'u' deste escopo ja e' o m.usage. */
    const entradaDoTurno = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    const saidaDoTurno = u.output_tokens || 0;
    if (entradaDoTurno || saidaDoTurno) emit(paneId, 'turno-uso', { entrada: entradaDoTurno, saida: saidaDoTurno });
    if (st) { st.rodando = false; falaPerdida.terminou(st); agendarSono(paneId); }   // acabou: some do aviso de fechar
    emit(paneId, 'turn-end', { turnId: st && st.somTurno,
      resultado: !m.is_error && (m.is_error === false || m.subtype === 'success') ? 'sucesso' : 'erro' });
    if (st && st.trocaConta) {
      const pendente = st.trocaConta;
      pendente.then(() => { st.trocaConta = null; seguirNaOutraConta(paneId, st); });
    } else if (st && st.conta && m.is_error === false) {
      st.continuou = false; st.contaParou = false;
      contasClaude.desmarcar(st.conta);   // respondeu: a conta está viva
    }
  }
}

/* O erro do Claude diz que a conta do chat encheu, foi suspensa ou pede login: o contas-claude marca e,
   se for a em uso, passa para outra. No fim do turno o chat segue sozinho (conta-continuar). */
function trocarSeAContaFalhou(paneId, texto) {
  const st = claudePanes.get(paneId);
  if (!st || !st.conta || st.trocaConta) return;
  const erro = erroDeConta(texto);
  if (!erro) return;
  st.contaParou = true;
  st.trocaConta = (erro.tipo === 'limite' ? contasClaude.limiteBateu(st.conta) : contasClaude.contaCaiu(st.conta, erro.tipo)).catch(() => null);
}
/* por que o processo deste chat não pode renascer em outra conta. Tarefa em segundo plano só segura enquanto a
   conta de antes responde: sem limite, o chat ficava preso nela até a tarefa acabar, e nem trocar na mão resolvia. */
const presoNaConta = (st) => st.fundo && !st.contaParou ? 'há uma tarefa em segundo plano' : st.opts && st.opts.worktree ? 'ele trabalha numa cópia à parte' : '';
// o chat parou porque a conta dele acabou (ou caiu) e já existe outra em uso: segue o trabalho sozinho nela
function seguirNaOutraConta(paneId, st) {
  if (claudePanes.get(paneId) !== st || st.rodando || st.trocaConta || !st.contaParou) return;
  const ativa = contasClaude.contaAtiva().id;
  if (ativa === st.conta || contasClaude.marcaDe(ativa)) return;
  const preso = presoNaConta(st);
  if (preso) {
    if (!st.avisouPreso) emit(paneId, 'note', { text: 'Este chat continua na conta de antes: ' + preso + '.', error: true });
    st.avisouPreso = true;
    return;
  }
  if (st.continuou) return;   // já mandou seguir e o processo não mudou de conta: não insiste
  st.continuou = true;
  emit(paneId, 'conta-continuar', {});
}

function claudeToolArg(name, inp) {
  if (!inp) return '';
  const v = inp.command || inp.file_path || inp.pattern || inp.query || inp.url || inp.description || inp.skill || inp.notebook_path;
  if (v) return String(v);
  try { return JSON.stringify(inp).slice(0, 160); } catch { return ''; }
}

/* ---------- o antes e o depois de cada edicao ----------
   A tela mostrava so "Editando arquivo.js" e o texto cru do resultado. Quem e visual nao le
   patch em texto. Aqui sai o par (antes, depois) de cada pedaco mexido, para o outro lado
   pintar de verde e vermelho — e para dar de desfazer depois. */
const PEDACO_MAX = 40000;               // nao adianta mandar arquivo gigante pelo cano do IPC
const CORTADO_MARCA = '\n… (cortado)';  // sufixo de corte: usado tambem no desfazer pra saber que o texto nao e' literal
const corta = (s) => { s = String(s == null ? '' : s); return s.length > PEDACO_MAX ? s.slice(0, PEDACO_MAX) + CORTADO_MARCA : s; };

function dadosDaEdicao(name, inp) {
  if (!inp) return null;
  const arquivo = inp.file_path || inp.notebook_path || '';
  if (!arquivo) return null;
  if ((name === 'Edit' || name === 'NotebookEdit') && typeof inp.old_string === 'string') {
    return { arquivo, partes: [{ antes: corta(inp.old_string), depois: corta(inp.new_string) }] };
  }
  if (name === 'MultiEdit' && Array.isArray(inp.edits)) {
    return { arquivo, partes: inp.edits.slice(0, 30).map(e => ({ antes: corta(e.old_string), depois: corta(e.new_string) })) };
  }
  if (name === 'Write' && typeof inp.content === 'string') {
    // le o arquivo ANTES de o motor gravar por cima: e o unico momento em que o "antes" existe
    let antes = '';
    let existia = false;
    try { antes = fs.readFileSync(arquivo, 'utf8'); existia = true; } catch {}
    return { arquivo, novo: !existia, partes: [{ antes: corta(antes), depois: corta(inp.content) }] };
  }
  return null;
}

/* Número da linha no antes/depois do PEDIDO de autorização (o diff do desenho tem a coluna do
   número). O Claude não manda a linha; mas no pedido o arquivo ainda está como era, então dá
   para achar o trecho nele. Só numera quando a conta é certa: o Write mostra o arquivo inteiro
   (começa na 1) e o Edit acha o trecho UMA vez só. Trecho repetido, arquivo grande, texto
   cortado ou MultiEdit (cada troca mexe no arquivo da seguinte): fica sem número, que é melhor
   do que um número que não é o do arquivo. Mexe só no objeto do cartão, nunca no passo. */
const NUMERAR_ATE = 2 * 1024 * 1024;
function numerarPedidoDeEdicao(name, inp, mudanca) {
  try {
    const p = mudanca && mudanca.partes && mudanca.partes.length === 1 ? mudanca.partes[0] : null;
    if (!p) return;
    if (name === 'Write') { p.linha = 1; return; }
    if (name !== 'Edit' || typeof inp.old_string !== 'string' || !inp.old_string || p.antes.endsWith(CORTADO_MARCA)) return;
    const st = fs.statSync(mudanca.arquivo);
    if (!st.isFile() || st.size > NUMERAR_ATE) return;
    const texto = fs.readFileSync(mudanca.arquivo, 'utf8');
    const i = texto.indexOf(inp.old_string);
    if (i < 0 || texto.indexOf(inp.old_string, i + 1) >= 0) return;
    p.linha = texto.slice(0, i).split('\n').length;
  } catch {}
}

/* desfazer uma edicao: troca de volta o pedaco novo pelo antigo, no arquivo de verdade */
handle('arquivo:desfazer', (_e, { arquivo, antes, depois }) => {
  try {
    if (!arquivo) return { error: 'sem arquivo' };
    const antesStr = String(antes == null ? '' : antes);
    const novo = String(depois == null ? '' : depois);
    // texto cortado (edicao grande) nunca existe literal no arquivo: desfazer aqui so recusaria com
    // mensagem falsa ("arquivo mudou") ou, pior, cortaria o arquivo de verdade - bloqueia direto e honesto
    if (novo.endsWith(CORTADO_MARCA) || antesStr.endsWith(CORTADO_MARCA)) {
      return { error: 'edição grande demais para desfazer automaticamente' };
    }
    const atual = fs.readFileSync(arquivo, 'utf8');
    if (!novo) return { error: 'não sei o que tirar' };
    const onde = atual.indexOf(novo);
    if (onde < 0) return { error: 'o arquivo mudou depois dessa edição — desfazer aqui ia estragar' };
    if (atual.indexOf(novo, onde + 1) >= 0) return { error: 'esse trecho aparece mais de uma vez no arquivo' };
    fs.writeFileSync(arquivo, atual.slice(0, onde) + antesStr + atual.slice(onde + novo.length), 'utf8');
    return { ok: true };
  } catch (e) { return { error: e.message }; }
});

/* ======================= arvore de arquivos ======================= */
const IGNORE = new Set(['node_modules', '.git', '.DS_Store', 'dist', 'build', '__pycache__', '.venv', 'venv', '.next', '.cache', 'Library']);
function listDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { error: e.message }; }
  const out = [];
  for (const e of entries) {
    if (e.name.startsWith('.') && !['.claude', '.codex', '.env.example'].includes(e.name)) continue;
    if (IGNORE.has(e.name)) continue;
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) { try { isDir = fs.statSync(path.join(dir, e.name)).isDirectory(); } catch { continue; } }
    out.push({ name: e.name, dir: isDir, path: path.join(dir, e.name) });
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { entries: out.slice(0, 800) };
}


/* ======================= trabalhar direto na VPS =======================
   Uma pasta remota vem escrita como "vps:/caminho/na/vps". Tudo que fala com
   pasta (motor, arvore de arquivos, visor) passa por aqui e vira comando por SSH.
   O Claude/Codex rodam LA, entao e a conta e o disco da VPS que valem. */
const SERVIDORES = {};
if (PESSOAL.vps && typeof PESSOAL.vps.host === 'string' && PESSOAL.vps.host) {
  SERVIDORES.vps = { host: PESSOAL.vps.host, usuario: PESSOAL.vps.usuario || '', nome: PESSOAL.vps.nome || 'Servidor' };
}
const ehRemoto = (cwd) => /^[a-z0-9_-]+:\//i.test(String(cwd || '')) && !!SERVIDORES[String(cwd).split(':')[0]];
function partesRemoto(cwd) {
  const txt = String(cwd || '');
  const chave = txt.slice(0, txt.indexOf(':'));
  const srv = SERVIDORES[chave];
  if (!srv) return null;
  return { chave, ...srv, caminho: txt.slice(chave.length + 1) || '/' };
}
// aspas de shell: o unico jeito seguro de mandar texto com espaco, acento e quebra de linha
const aspaSh = (t) => "'" + String(t).replace(/'/g, "'\\''") + "'";

function linhaNoServidor(r, comando) {
  const dentro = 'bash -lc ' + aspaSh(comando);
  return r.usuario ? 'sudo -u ' + r.usuario + ' -H ' + dentro : dentro;
}
/* O ServerAliveInterval sozinho pergunta de 20 em 20 segundos, mas o ssh desiste na 3a
   pergunta sem resposta: 60s de silencio e a conversa da VPS caia no meio do trabalho.
   Com CountMax=6 a espera vai pra 120s (o dobro), e o TCPKeepAlive faz o proprio sistema
   segurar a tomada quando o roteador de casa tenta fechar a porta por inatividade. */
function argsSsh(r, comando) {
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=6', '-o', 'TCPKeepAlive=yes', r.host, linhaNoServidor(r, comando)];
}
// roda um comando na VPS e devolve a saida (para listar pasta, ler arquivo, etc.)
function noServidor(r, comando, ms = 20000) {
  return new Promise((res) => {
    const p = spawn('ssh', argsSsh(r, comando), { env: buildEnv() });
    let out = '', erro = '';
    const t = setTimeout(() => { try { p.kill(); } catch {} res({ error: 'a VPS demorou demais para responder' }); }, ms);
    p.stdout.on('data', (c) => { out += c.toString('utf8'); });
    p.stderr.on('data', (c) => { erro += c.toString('utf8'); });
    p.on('error', (e) => { clearTimeout(t); res({ error: e.message }); });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code !== 0) return res({ error: (erro || out || 'a VPS respondeu com erro ' + code).trim().slice(0, 300) });
      // varias ferramentas (o codex, por exemplo) escrevem o status no stderr mesmo dando certo
      res({ out: out || erro });
    });
  });
}

async function listDirRemoto(cwd) {
  const r = partesRemoto(cwd);
  if (!r) return { error: 'servidor desconhecido' };
  // "-p" poe barra no fim das pastas: e assim que sei quem e pasta sem outra chamada
  const rr = await noServidor(r, 'ls -1Ap -- ' + aspaSh(r.caminho));
  if (rr.error) return { error: rr.error };
  const out = [];
  for (const linha of rr.out.split('\n')) {
    const nome0 = linha.replace(/\r$/, '');
    if (!nome0) continue;
    const dir = nome0.endsWith('/');
    const nome = dir ? nome0.slice(0, -1) : nome0;
    if (nome.startsWith('.') && !['.claude', '.codex', '.env.example'].includes(nome)) continue;
    if (IGNORE.has(nome)) continue;
    const base = r.caminho.endsWith('/') ? r.caminho : r.caminho + '/';
    out.push({ name: nome, dir, path: r.chave + ':' + base + nome });
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { entries: out.slice(0, 800) };
}

async function lerArquivoRemoto(f) {
  const r = partesRemoto(f);
  if (!r) return { error: 'servidor desconhecido' };
  const rr = await noServidor(r, 'if [ $(stat -c%s -- ' + aspaSh(r.caminho) + ') -gt 512000 ]; then echo GRANDE_DEMAIS >&2; exit 1; fi; cat -- ' + aspaSh(r.caminho));
  if (rr.error) return { error: /GRANDE_DEMAIS/.test(rr.error) ? 'Arquivo grande demais para ver aqui.' : rr.error };
  return { content: rr.out };
}

/* ============ SSH: por que falhou, e conexao reaproveitada (bloco NOVO) ============
   Nada aqui encosta no noServidor nem no argsSsh de cima: aqueles servem o visor, o seletor
   de pasta e — o argsSsh — os spawns LONGOS do Claude e do Codex rodando na VPS. Funcionam
   hoje e ficam como estao. O que entra por aqui e o caminho NOVO (arvore de arquivos, visor
   remoto, lista de conversas da VPS), que e justamente o que dispara muitas idas seguidas
   ao servidor e paga caro por isso.                                                       */

/* O ssh explica a falha no stderr, em ingles e no jargao dele. Aqui isso vira uma frase que
   diz o que houve e o que fazer — antes tudo virava lista vazia, que na tela e indistinguivel
   de "essa pasta nao tem nada".
   No fork de origem as frases mandavam "conferir em Editar aba"; aqui nao existe essa tela:
   o endereco da VPS mora no SERVIDORES e no ~/.ssh/config do Mac. */
function motivoDoSsh(txt, r) {
  const s = String(txt || '');
  const host = (r && r.host) || 'vps';
  const onde = ' (' + host + ')';
  const noConfig = ' Confira o host "' + host + '" no seu ~/.ssh/config.';
  if (/Permission denied|denied \(publickey/i.test(s))
    return 'O servidor' + onde + ' recusou a chave.' + noConfig;
  if (/no such identity|could not open user config|Load key.*No such file/i.test(s))
    return 'Não achei o arquivo da chave aqui no Mac.' + noConfig;
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(s))
    return 'A identidade do servidor' + onde + ' mudou (foi reinstalado?). Por segurança o ssh recusou — limpe a linha dele no ~/.ssh/known_hosts.';
  if (/Connection refused/i.test(s))
    return 'O servidor' + onde + ' recusou a conexão. O SSH está no ar? A porta é a 22?';
  if (/Connection timed out|Operation timed out|No route to host/i.test(s))
    return 'Não alcancei o servidor' + onde + '. Ele está no ar e liberado para o seu IP?';
  if (/Could not resolve hostname|Name or service not known/i.test(s))
    return 'Não achei o endereço' + onde + '.' + noConfig;
  if (/ssh_exchange_identification/i.test(s))
    return 'O servidor' + onde + ' está recusando conexões novas agora (muitas de uma vez). Tente de novo em instantes.';
  const linha = s.split('\n').map(x => x.trim()).filter(x => x && !/^Warning: Permanently added/i.test(x))[0];
  return linha ? ('O servidor' + onde + ' respondeu: ' + linha.slice(0, 160)) : '';
}

/* ---------- conexao reaproveitada (ControlMaster) ----------
   Abrir a arvore de uma pasta na VPS custa uma conexao SSH NOVA por pasta expandida: medido
   ~0,47s cada. Pior: o sshd padrao (MaxStartups 10:30:100) comeca a RECUSAR quando sao muitas
   de uma vez, e a frase de "muitas conexoes de uma vez" viraria rotina.
   Com ControlMaster a primeira conexao fica guardada num socket e as seguintes entram por
   dentro dela: 0,47s -> 0,09s.
   O OpenSSH do macOS multiplexa de verdade (o do Windows nao — por isso o fork de origem tem
   uma sonda inteira que aqui nao faz falta). Mesmo assim nada e prometido: se a ida COM socket
   falhar, o noServidorSsh tenta UMA vez sem ele; se ai der certo, o multiplexing sai de cena
   pelo resto da sessao e tudo segue funcionando do jeito de sempre. */
let muxLigado = true;      // fica sempre ligado; socket preso se descarta sozinho, nao se desiste dele
const sockUsados = new Set();   // sockets que ESTE app abriu — so nesses o "-O exit" pode mandar

function pastaSsh() {
  const dir = path.join(app.getPath('userData'), 'ssh');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}
/* Socket de dominio Unix tem teto de ~104 caracteres no caminho INTEIRO. Por isso o nome e
   curto e so [a-z0-9-]: "cm-" + 16 do sha1. Da 78 caracteres aqui, com folga.
   Sha1 do HOST (nao de usuario@host): quem conecta e sempre o mesmo usuario do ~/.ssh/config;
   o "usuario" do SERVIDORES e para quem o sudo troca DEPOIS, ja dentro da maquina. */
function caminhoDoSocket(r) {
  const nome = 'cm-' + crypto.createHash('sha1').update(String((r && r.host) || '')).digest('hex').slice(0, 16);
  const p = path.join(pastaSsh(), nome);
  /* Aspa dupla ou quebra de linha no caminho quebrariam o proprio -o do ssh (ver opSock).
     Se a pasta do usuario tiver alguma delas, o multiplexing simplesmente nao entra. */
  if (/["\r\n]/.test(p)) return '';
  /* Socket de dominio Unix tem teto DURO de 104 bytes no caminho inteiro; o proprio ssh
     recusa com "ControlPath too long" e sai 255. Na maquina dele da 78 e passa folgado, mas
     numa userData mais funda (ja aconteceu num teste, com 151) e melhor nem tentar do que
     gastar uma chamada perdida antes de cair no modo simples. */
  return Buffer.byteLength(p) >= 104 ? '' : p;
}
/* MEDIDO NA MAQUINA DELE (08/09/2026, e o teste pegou isto): o caminho do socket TEM espaco
   — a userData no Mac e ".../Library/Application Support/Cockpit". Sem aspas, o proprio ssh
   recusa a opcao com "keyword controlpath extra arguments at end of line", devolve 255 em
   ~10ms e TODA chamada da arvore falharia. As aspas duplas sao lidas pelo parser de opcoes
   do ssh e nao entram no nome do arquivo. */
const opSock = (sock) => 'ControlPath="' + sock + '"';
/* Os MESMOS argumentos do argsSsh (que nao se toca) mais as tres opcoes do multiplexing.
   Usado so nas idas CURTAS: a conversa do motor nunca troca de linha de comando. */
function argsSshMux(r, comando, sock) {
  const a = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=6', '-o', 'TCPKeepAlive=yes'];
  if (sock) a.push('-o', 'ControlMaster=auto', '-o', opSock(sock), '-o', 'ControlPersist=120');
  a.push(r.host, linhaNoServidor(r, comando));
  return a;
}
/* O mestre do ControlPersist segue vivo em segundo plano depois da ultima chamada (ate 120s),
   segurando uma conexao aberta. Fechar o Cockpit pede pra ele sair AGORA, em vez de deixar
   processo e conexao pendurados. Se o pedido nao chegar, ele morre sozinho no tempo dele.
   So manda o "-O exit" em socket DESTA pasta: existe outro ControlMaster nesta casa (o robo
   espelho-vps), e derrubar o mestre dele quebraria um robo que nao e nosso. */
function fecharMestresSsh() {
  const nossa = pastaSsh();
  for (const sock of [...sockUsados]) {
    if (path.dirname(sock) !== nossa) continue;   // nao nasceu aqui: nao encosta
    try {
      // com o ControlPath explicito o nome do host nao serve pra nada, mas o ssh exige um
      const p = spawn('ssh', ['-O', 'exit', '-o', opSock(sock), 'cockpit'],
        { env: buildEnv(), stdio: 'ignore' });
      p.on('error', () => {});
      p.unref();
    } catch {}
  }
  sockUsados.clear();
}

/* Uma ida ao servidor. NUNCA rejeita: devolve {code,out,errout}, mais {falhou} quando nem
   chegou a chamar o ssh e {estourou} quando passou do tempo. */
function sshUmaVez(r, comando, ms, sock) {
  return new Promise((res) => {
    let p;
    try { p = spawn('ssh', argsSshMux(r, comando, sock), { env: buildEnv(), stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return res({ code: -1, out: '', errout: String((e && e.message) || e), falhou: true }); }
    if (sock) sockUsados.add(sock);
    let out = '', errout = '', acabou = false;
    const fim = (x) => { if (acabou) return; acabou = true; clearTimeout(t); res(x); };
    const t = setTimeout(() => { try { p.kill(); } catch {} fim({ code: -1, out, errout, estourou: true }); }, ms || 20000);
    // 48 MB de folga: o teto de imagem do visor (25 MB) vira ~34 MB depois do base64
    p.stdout.on('data', (d) => { if (out.length < 48 * 1024 * 1024) out += d.toString('utf8'); });
    p.stderr.on('data', (d) => { if (errout.length < 8000) errout += d.toString('utf8'); });
    p.on('error', (e) => fim({ code: -1, out, errout: String((e && e.message) || e), falhou: true }));
    /* o normal e o 'close' chegar logo depois do 'exit'. Mas o ssh que fica de MESTRE
       (ControlPersist) segue vivo em segundo plano, e se ele segurar o cano de saida o
       'close' nunca vem — por isso o 'exit' tambem fecha, com um respiro para terminar de
       ler o que ja chegou. */
    p.on('exit', (code) => { setTimeout(() => fim({ code, out, errout }), 250); });
    p.on('close', (code) => fim({ code, out, errout }));
  });
}

/* Uma ida ao servidor para as chamadas CURTAS (arvore, visor, conversas da VPS).
   Diferente do noServidor, devolve o CODIGO DE SAIDA: comando remoto que sai 1 — um find que
   nao achou nada, por exemplo — e RESPOSTA, nao falha de conexao. So o 255 e do proprio ssh,
   e so nele entra a frase do motivoDoSsh. Nunca rejeita. */
async function noServidorSsh(r, comando, ms) {
  if (!r || !r.host) return { code: -1, error: 'servidor desconhecido' };
  const sock = muxLigado ? caminhoDoSocket(r) : '';
  let x = await sshUmaVez(r, comando, ms, sock);
  // R2-044: aqui marcava numa variavel de controle que so era ESCRITA, nunca lida — tirada
  if (sock && (x.falhou || x.estourou || x.code === 255)) {
    /* R1-008: a 1a tentativa (com socket) ja gastou ate' 'ms' inteiro. Repetir do zero com o
       MESMO teto dobrava a espera de cada clique quando a VPS esta fora do ar (o log real ja
       mostra ETIMEDOUT). Se ela ESTOUROU o tempo, o host esta inacessivel: tentar de novo nao
       muda o resultado, entao pula a 2a rodada. Nas outras falhas (recusa do socket, sai 255)
       da' um teto curto (8s) pra 2a tentativa em vez do 'ms' inteiro — piso decente pra' nao
       cortar uma recuperacao real que so' precisava de mais um instante. */
    if (x.estourou) return { code: -1, out: x.out, errout: x.errout, error: 'a VPS demorou demais para responder' };
    const y = await sshUmaVez(r, comando, Math.min(ms || 20000, 8000), '');
    if (!y.falhou && !y.estourou && y.code === 0) {
      fecharMestresSsh();
      try { fs.unlinkSync(sock); } catch {}
      return { code: 0, out: y.out, errout: y.errout };
    }
    x = y;
  }
  if (x.estourou) return { code: -1, out: x.out, errout: x.errout, error: 'a VPS demorou demais para responder' };
  if (x.falhou) return { code: -1, out: '', errout: x.errout, error: 'não consegui chamar o ssh: ' + String(x.errout).slice(0, 200) };
  const res = { code: x.code, out: x.out, errout: x.errout };
  if (x.code === 255) res.error = motivoDoSsh(x.errout, r) || ('Não consegui falar com o servidor (' + r.host + ').');
  return res;
}

/* ---------- listagem remota robusta ----------
   "find -printf" e "base64 -w0" sao do GNU. Num BusyBox/Alpine ou num BSD o find nem entende a
   opcao: ele falha, o 2>/dev/null engole o motivo, e o codigo de saida do cano e o do ULTIMO
   comando (o base64, que sai 0 com entrada vazia). Sem a sonda abaixo isso chegaria aqui como
   lista vazia e a tela diria "pasta vazia" — erro virando resultado.
   A sonda custa nada e vai no MESMO comando (nenhuma ida a mais ao servidor). A VPS dele e
   Ubuntu, entao hoje ela nunca dispara — fica pro dia em que ele abrir uma aba num Alpine. */
const SONDA_GNU = "find . -maxdepth 0 -printf '' >/dev/null 2>&1 || { echo COCKPIT_FIND_SEM_PRINTF; exit 0; }; "
  + "printf '' | base64 -w0 >/dev/null 2>&1 || { echo COCKPIT_SEM_BASE64; exit 0; }; ";
const AVISO_SEM_GNU = 'Este servidor não tem o find e o base64 do GNU (é Alpine/BusyBox ou BSD?). '
  + 'O Cockpit ainda não sabe listar arquivos aí — não é que a pasta esteja vazia.';
const erroDaSondaGnu = (bruto) => (/^COCKPIT_(FIND_SEM_PRINTF|SEM_BASE64)/.test(String(bruto || '')) ? AVISO_SEM_GNU : '');

/* desempacota a resposta em base64 de um "-printf ... \0". O ultimo pedaco tem que ser vazio
   (todo registro termina em NUL); quando nao e, o "head -c" cortou no meio de um nome e
   aquele pedaco vai fora em vez de virar um item torto na tela. */
function registrosNul(b64) {
  if (!b64) return { itens: [] };
  /* Buffer.from(...,'base64') NAO reclama de lixo: ele descarta o que nao for base64 e devolve
     bytes sem sentido, que viram lista vazia — erro do servidor virando "pasta vazia" de novo,
     agora calado. O "base64 -w0" nunca quebra linha, entao resposta com qualquer outro
     caractere e RECADO do servidor (banner, aviso de perfil), nao dado. */
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return { error: 'A resposta do servidor veio embaralhada: ' + b64.slice(0, 120) };
  }
  let texto = '';
  try { texto = Buffer.from(b64, 'base64').toString('utf8'); }
  catch { return { error: 'A resposta do servidor veio corrompida.' }; }
  const partes = texto.split('\0');
  if (partes.length && partes[partes.length - 1] !== '') partes.pop();
  return { itens: partes.filter(Boolean) };
}

/* A mesma pasta da arvore, dentro do servidor — versao NOVA, AO LADO da antiga (que continua
   servindo o seletor de pasta da VPS, intocada). Conserta tres buracos reais do "ls -1Ap":
   - nome com quebra de linha virava DOIS itens: aqui os campos vao separados por NUL e o
     pacote inteiro volta em base64, entao espaco, acento e quebra de linha chegam inteiros;
   - "%Y" (maiusculo) e o tipo DEPOIS de seguir o atalho, entao link-para-pasta aparece como
     pasta, igual ao ramo local ja faz com o statSync — com o "ls -p" os dois discordavam;
   - "head -c" poe teto na tragada: pasta com 200 mil arquivos nao vira resposta gigante.
   A peneira e a ordem sao feitas AQUI, com o mesmo IGNORE e a mesma comparacao do ramo local. */
async function listDirRemotoV2(cwd) {
  const r = partesRemoto(cwd);
  if (!r) return { error: 'servidor desconhecido' };
  const alvo = r.caminho;
  const script = 'cd -- ' + aspaSh(alvo) + ' 2>/dev/null || { echo COCKPIT_SEM_PASTA; exit 0; }; '
    + SONDA_GNU
    + "find . -mindepth 1 -maxdepth 1 -printf '%Y\\t%f\\0' 2>/dev/null | head -c 400000 | base64 -w0";
  const rr = await noServidorSsh(r, script, 20000);
  if (rr.error) return { error: rr.error };
  /* Comando remoto que morreu SEM dizer nada nao pode virar "pasta vazia" na tela. O
     noServidorSsh so preenche `error` no 255 (que e do proprio ssh); saida != 0 com stdout
     vazio — "set -o pipefail" no perfil do servidor, disco cheio, sudo negado, bash ausente —
     chegava aqui como lista vazia e a arvore desenhava a pasta VAZIA, calada. O noServidor
     antigo transformava qualquer codigo != 0 em recado, e esta linha devolve esse aviso.
     Exige stdout vazio de proposito: com pipefail, uma pasta enorme cortada pelo "head" sai
     141 COM lista boa, e isso e resultado, nao falha. */
  if (rr.code !== 0 && !String(rr.out || '').trim()) {
    return { error: String(rr.errout || '').trim().slice(0, 300)
      || ('A VPS respondeu com erro (código ' + rr.code + ') e não mandou a lista desta pasta.') };
  }
  const bruto = String(rr.out || '').trim();
  if (bruto.startsWith('COCKPIT_SEM_PASTA')) {
    return { error: 'Não consegui abrir a pasta ' + alvo + ' no servidor. Ela existe e você tem acesso a ela?' };
  }
  const semGnu = erroDaSondaGnu(bruto);
  if (semGnu) return { error: semGnu };
  const regs = registrosNul(bruto);
  if (regs.error) return regs;
  const base = alvo.endsWith('/') ? alvo : alvo + '/';
  const out = [];
  for (const rec of regs.itens) {
    const t = rec.indexOf('\t');
    if (t < 0) continue;                     // pedaco cortado pelo head: descarta
    const nome = rec.slice(t + 1);
    if (!nome) continue;
    if (nome.startsWith('.') && !['.claude', '.codex', '.env.example'].includes(nome)) continue;
    if (IGNORE.has(nome)) continue;
    out.push({ name: nome, dir: rec.slice(0, t) === 'd', path: r.chave + ':' + base + nome });
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { entries: out.slice(0, 800) };
}

/* ============== completar caminho de arquivo com "@" no campo ==============
   Lista os arquivos da pasta do painel para o menu do "@". Guarda em memoria por 30s: sem
   isso cada tecla digitada varreria o disco de novo (e, na VPS, abriria uma conexao por
   letra). Os arquivos escondidos seguem a MESMA peneira da arvore (listDir): so passam os
   tres de sempre. */
const PONTO_OK = ['.claude', '.codex', '.env.example'];
const BUSCA_TETO = 20000;        // quantos caminhos ficam guardados por pasta
const BUSCA_PROF = 8;            // o mesmo teto do -maxdepth do ramo remoto
/* A pasta do painel PODE ser a home inteira, e ali sao milhares de pastas: varrer fundo
   travaria o processo principal e guardaria dezenas de MB de texto por 30s. Na home a
   varredura e rasa de proposito — quem trabalha na home nao esta procurando arquivo em
   nivel 8, esta so' anexando algo que ve na frente. */
const BUSCA_PROF_HOME = 2;
const BUSCA_TETO_HOME = 3000;
const cacheArquivos = new Map();   // "vps|/caminho" (ou "local|/caminho") -> { quando, lista }

/* A varredura NUNCA roda no processo principal: pasta no iCloud (ou disco de rede) pode levar
   minutos para responder um readdirSync, e com ele o app inteiro congelava. No Mac/Linux vai
   para um /usr/bin/find separado, encerrado com SIGKILL no prazo; vale o que ele ja achou. */
const BUSCA_PRAZO_MS = 1500;
const buscasEmCurso = new Map();   // raiz -> promessa (nao roda duas buscas na mesma pasta)

function varrerArquivos(raiz, limite) {
  // R7: pasta remota nao se le daqui. Sem esta linha o erro seria calado e a lista
  // vazia entraria no cache, envenenando o "@" daquele painel por 30 segundos.
  if (!raiz || ehRemoto(raiz)) return Promise.resolve([]);
  if (buscasEmCurso.has(raiz)) return buscasEmCurso.get(raiz);
  let naHome = false;
  try { naHome = path.resolve(raiz) === path.resolve(HOME); } catch {}
  const fundo = naHome ? BUSCA_PROF_HOME : BUSCA_PROF;
  const teto = Math.min(limite || BUSCA_TETO, naHome ? BUSCA_TETO_HOME : BUSCA_TETO);
  const busca = process.platform === 'win32' ? varrerArquivosWin(raiz, fundo, teto)
                                              : varrerArquivosFind(raiz, fundo, teto);
  const p = busca.catch(() => []).finally(() => buscasEmCurso.delete(raiz));
  buscasEmCurso.set(raiz, p);
  return p;
}

function varrerArquivosFind(raiz, fundo, teto) {
  return new Promise((resolve) => {
    const poda = [...IGNORE].filter((n) => !n.startsWith('.')).flatMap((n) => ['-o', '-name', n]);
    const args = [raiz, '-mindepth', '1', '-maxdepth', String(fundo),
      '(', '(', '-name', '.*', ...PONTO_OK.flatMap((n) => ['!', '-name', n]), ')', ...poda, ')', '-prune',
      '-o', '-type', 'f', '-print0'];
    const achados = [];
    let resto = '';
    let fim = false;
    let filho = null;
    const terminar = () => {
      if (fim) return;
      fim = true;
      clearTimeout(relogio);
      try { filho && filho.kill('SIGKILL'); } catch {}
      resolve(achados.slice(0, teto));   // o pedaco final, cortado pelo SIGKILL, fica de fora
    };
    const relogio = setTimeout(terminar, BUSCA_PRAZO_MS);
    try { filho = spawn('/usr/bin/find', args, { stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return terminar(); }
    filho.stdout.setEncoding('utf8');
    filho.stdout.on('data', (txt) => {
      const partes = (resto + txt).split('\0');
      resto = partes.pop();
      for (const p of partes) if (p) achados.push(p);
      if (achados.length >= teto) terminar();
    });
    filho.on('error', terminar);
    filho.on('close', terminar);
  });
}

// Windows: sem find. readdir assincrono em largura, com o mesmo prazo de 1,5 s.
async function varrerArquivosWin(raiz, fundo, teto) {
  const fim = Date.now() + BUSCA_PRAZO_MS;
  const achados = [];
  const fila = [{ dir: raiz, prof: 0 }];
  while (fila.length && achados.length < teto && Date.now() < fim) {
    const { dir, prof } = fila.shift();
    let itens;
    try {
      itens = await Promise.race([
        fs.promises.readdir(dir, { withFileTypes: true }),
        new Promise((_, no) => setTimeout(no, Math.max(1, fim - Date.now()))),
      ]);
    } catch { continue; }
    for (const e of itens) {
      if (e.name.startsWith('.') && !PONTO_OK.includes(e.name)) continue;
      if (IGNORE.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (prof + 1 < fundo && fila.length < 2000) fila.push({ dir: p, prof: prof + 1 }); }
      else { achados.push(p); if (achados.length >= teto) break; }
    }
  }
  return achados;
}

/* A mesma varredura, dentro do servidor, num comando so'. As podas do find saem do MESMO
   IGNORE e do MESMO PONTO_OK do ramo local — e a mesma peneira, escrita em shell. O
   -maxdepth segura o custo, o "head -c" segura a tragada, e o base64 traz nome com espaco,
   acento e ate quebra de linha inteiro. Roda UMA vez a cada 30s (o cache la' de cima).
   O caminho volta COM o prefixo do servidor ("vps:/opt/..."): sem ele o "@" colaria
   "/opt/x.js" e o motor, o visor e o link do chat iriam procurar isso aqui no Mac. */
async function varrerArquivosRemoto(cwd, limite) {
  const r = partesRemoto(cwd);
  if (!r) return { error: 'servidor desconhecido' };
  const alvo = r.caminho || '/';
  const podas = [...IGNORE].filter((n) => !n.startsWith('.')).map((n) => '-name ' + aspaSh(n)).join(' -o ');
  const semPonto = "-name '.*' " + PONTO_OK.map((n) => '! -name ' + aspaSh(n)).join(' ');
  /* termina em "; exit 0": um servidor sem o CLI (ou um find que nao achou nada) sairia com
     codigo 1 e a tela mostraria isso como erro vermelho, quando e resposta. */
  const script = 'cd -- ' + aspaSh(alvo) + ' 2>/dev/null || { echo COCKPIT_SEM_PASTA; exit 0; }; '
    + SONDA_GNU
    + 'find . -mindepth 1 -maxdepth ' + BUSCA_PROF + ' \\( \\( ' + semPonto + ' \\)'
    + (podas ? ' -o ' + podas : '') + ' \\) -prune -o '
    + "-type f -printf '%p\\0' 2>/dev/null | head -c 2000000 | base64 -w0; exit 0";
  const rr = await noServidorSsh(r, script, 30000);
  if (rr.error) return { error: rr.error };
  // erro do servidor NAO pode virar "essa pasta nao tem arquivo nenhum" (a licao da leva 7)
  if (rr.code !== 0 && !String(rr.out || '').trim()) {
    return { error: String(rr.errout || '').trim().slice(0, 300)
      || ('A VPS respondeu com erro (código ' + rr.code + ') e não mandou a lista de arquivos.') };
  }
  const bruto = String(rr.out || '').trim();
  if (bruto.startsWith('COCKPIT_SEM_PASTA')) {
    return { error: 'Não consegui abrir a pasta ' + alvo + ' no servidor. Ela existe e você tem acesso a ela?' };
  }
  const semGnu = erroDaSondaGnu(bruto);
  if (semGnu) return { error: semGnu };
  const regs = registrosNul(bruto);
  if (regs.error) return regs;
  const lista = [];
  for (const p of regs.itens) {
    if (!p.startsWith('./')) continue;                                  // pedaco cortado pelo head
    lista.push(r.chave + ':' + path.posix.join(alvo, p.slice(2)));      // POSIX: la e Linux
    if (lista.length >= (limite || BUSCA_TETO)) break;
  }
  return { lista };
}

/* pontuacao do "@": nome igual > comeca com > contem > o caminho contem.
   O basename muda de dialeto conforme o alvo: caminho da VPS e sempre POSIX. */
function pontuarArquivos(lista, termo, remoto) {
  const pb = remoto ? path.posix : path;
  const base = (p) => pb.basename(String(p).replace(/^[a-z0-9_-]+:/i, ''));
  const alvo = String(termo || '').toLowerCase();
  if (!alvo) return lista.slice(0, 40).map((p) => ({ path: p, nome: base(p) }));
  const pontua = (p) => {
    const nome = base(p).toLowerCase();
    if (nome === alvo) return 0;
    if (nome.startsWith(alvo)) return 1;
    if (nome.includes(alvo)) return 2;
    if (String(p).toLowerCase().includes(alvo)) return 3;
    return 99;
  };
  return lista.map((p) => ({ p, s: pontua(p) })).filter((x) => x.s < 99)
    .sort((a, b) => a.s - b.s || a.p.length - b.p.length).slice(0, 40)
    .map((x) => ({ path: x.p, nome: base(x.p) }));
}

/* RESPOSTA de duas formas, de proposito: pasta do Mac devolve a LISTA crua; pasta da VPS
   devolve { itens, error } — falha de rede nao pode virar "essa pasta nao tem arquivo". */
handle('fs:buscarArquivos', async (_e, d) => {
  const o = (d && typeof d === 'object') ? d : {};
  const raiz = o.cwd || HOME;
  const rem = ehRemoto(raiz) ? partesRemoto(raiz) : null;
  const agora = Date.now();
  const chave = (rem ? rem.chave : 'local') + '|' + raiz;
  let c = cacheArquivos.get(chave);
  if (!c || (agora - c.quando) > 30000) {
    let lista;
    if (rem) {
      const r = await varrerArquivosRemoto(raiz, BUSCA_TETO);
      if (r.error) return { itens: [], error: r.error };   // falha NAO entra no cache
      lista = r.lista;
    } else {
      lista = await varrerArquivos(raiz, BUSCA_TETO);
    }
    c = { quando: agora, lista };
    cacheArquivos.set(chave, c);
    if (cacheArquivos.size > 8) cacheArquivos.delete(cacheArquivos.keys().next().value);
  }
  const achados = pontuarArquivos(c.lista, o.termo, !!rem);
  return rem ? { itens: achados } : achados;
});

/* ======================= conversas recentes ======================= */
const CLAUDE_PROJ = path.join(HOME, '.claude/projects');
const NOMES_PATH = () => path.join(app.getPath('userData'), 'nomes.json');
function lerNomes() { try { return JSON.parse(fs.readFileSync(NOMES_PATH(), 'utf8')); } catch { return {}; } }
function salvarNomes(o) { return gravarSeguro(NOMES_PATH(), JSON.stringify(o)); }

function pastasDasConversas(lista) {
  return require('./pastas-conversas').organizarPastas(lista, { home: HOME, dados: app.getPath('userData') });
}

/* ======================= ligacoes entre conversas (troca de IA) =======================
   Trocar de IA no meio de um chat faz o motor novo abrir OUTRA conversa, no armazenamento
   DELE (o Claude em ~/.claude/projects, o Codex em ~/.codex/sessions...). Sem nada ligando os
   dois pedacos, a conversa virava duas metades em listas diferentes e reabrir uma mostrava so
   aquela metade. Este arquivo guarda, para cada conversa que nasceu de uma troca, qual era a
   parte anterior. Formato:
     { "v": 1, "ligacoes": { "<motor>:<id da nova>": { engine, id, file, cwd, quando,
                                                        anterior: { engine, id, file, cwd } } } }
   A chave e so motor+id (sem o arquivo): a parte nova e uma conversa so, e o Codex pode gravar
   o mesmo id em mais de uma .jsonl. Quem ve a lista monta a cadeia andando de anterior em
   anterior. Gravacao atomica pelo gravarSeguro, igual ao nomes.json. */
const LIGACOES_PATH = () => path.join(app.getPath('userData'), 'ligacoes.json');
function parteDaLigacao(p) {
  if (!p || typeof p !== 'object') return null;
  const engine = String(p.engine || ''), id = String(p.id || '');
  // motor e sempre uma palavra curta; id vazio ou gigante e lixo (arquivo editado na mao)
  if (!/^[a-z]{2,12}$/.test(engine) || !id || id.length > 200) return null;
  return {
    engine, id,
    file: typeof p.file === 'string' ? p.file.slice(0, 2000) : '',
    cwd: typeof p.cwd === 'string' ? p.cwd.slice(0, 2000) : '',
  };
}
function lerLigacoes() {
  let bruto = null;
  try { bruto = JSON.parse(fs.readFileSync(LIGACOES_PATH(), 'utf8')); }
  catch (e) {
    /* arquivo corrompido: guarda uma copia antes de a proxima gravacao escrever por cima, o
       mesmo cuidado do config.json. As conversas em si nao correm risco — so a costura. */
    try {
      if (fs.existsSync(LIGACOES_PATH())) {
        fs.copyFileSync(LIGACOES_PATH(), LIGACOES_PATH() + '.quebrado');
        anota('ligacoes.json ilegivel, copia em ligacoes.json.quebrado:', e && e.message);
      }
    } catch {}
    return {};
  }
  const lig = bruto && typeof bruto === 'object' ? bruto.ligacoes : null;
  if (!lig || typeof lig !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(lig)) {
    const nova = parteDaLigacao(v), anterior = parteDaLigacao(v && v.anterior);
    if (!nova || !anterior) continue;
    if (k !== nova.engine + ':' + nova.id) continue;                        // chave que nao bate: lixo
    if (anterior.engine === nova.engine && anterior.id === nova.id) continue;   // conversa ligada nela mesma
    out[k] = { ...nova, anterior, quando: Number(v.quando) || 0 };
  }
  return out;
}
function salvarLigacoes(o) { return gravarSeguro(LIGACOES_PATH(), JSON.stringify({ v: 1, ligacoes: o })); }
// tira tudo que aponta para esta conversa: a ligacao em que ela e a nova e as em que e a anterior
function esquecerLigacoesDe(engine, id) {
  if (!engine || !id) return;
  const todas = lerLigacoes();
  let mudou = false;
  for (const [k, v] of Object.entries(todas)) {
    if ((v.engine === engine && v.id === id) || (v.anterior.engine === engine && v.anterior.id === id)) {
      delete todas[k]; mudou = true;
    }
  }
  if (mudou) salvarLigacoes(todas);
}
/* A lista lateral le as ligacoes junto com os nomes que ele deu as partes: o titulo da cadeia
   e o nome salvo de qualquer parte (da mais nova para a mais velha). Os nomes do Gemini e do
   Grok nao passam pelo nomes.json na lista deles, entao a tela nao teria como saber. */
handle('ligacoes:ler', () => {
  const ligacoes = lerLigacoes();
  const nomes = lerNomes(), deles = {};
  for (const l of Object.values(ligacoes)) {
    for (const p of [l, l.anterior]) if (nomes[p.id]) deles[p.id] = nomes[p.id];
  }
  for (const l of Object.values(ligacoes)) {
    l.cwd = pastasDasConversas([l])[0].cwd;
    l.anterior.cwd = pastasDasConversas([l.anterior])[0].cwd;
  }
  return { ligacoes, nomes: deles };
});
/* Poe a ligacao nova -> anterior em `todas` (sem gravar), ou diz por que nao pode. Separado do
   handler porque a costura das conversas antigas (aqui embaixo) passa pelas MESMAS recusas. */
function juntarLigacao(todas, nova, anterior) {
  if (!nova || !anterior) return 'ligação incompleta';
  if (nova.engine === anterior.engine && nova.id === anterior.id) return 'uma conversa não continua ela mesma';
  /* Ciclo (A continua B que continua A) faria a cadeia andar em roda. Se a anterior ja
     descende da nova, a ligacao e recusada: a tela so perde a costura, nunca trava. */
  let k = anterior.engine + ':' + anterior.id;
  for (let passos = 0; todas[k] && passos < 200; passos++) {
    const a = todas[k].anterior;
    if (a.engine === nova.engine && a.id === nova.id) return 'ligação em círculo';
    k = a.engine + ':' + a.id;
  }
  todas[nova.engine + ':' + nova.id] = { ...nova, anterior, quando: Date.now() };
  return '';
}
// Vai pelo handle(): trocar de IA no iPhone tambem costura a conversa, e nao apaga nada.
handle('ligacoes:gravar', (_e, dados) => {
  const nova = parteDaLigacao(dados && dados.nova), anterior = parteDaLigacao(dados && dados.anterior);
  const todas = lerLigacoes();
  const erro = juntarLigacao(todas, nova, anterior);
  if (erro) return { error: erro };
  return salvarLigacoes(todas) ? { ok: true } : { error: 'Não consegui gravar a ligação.' };
});

/* ======================= costura das conversas ANTIGAS (25/09) =======================
   A costura so nasce nas trocas de IA feitas depois que ela existe: as conversas partidas antes
   continuavam em dois pedacos soltos na lista. So que cada pedaco novo guarda a prova da troca:
   a 1a fala dele e o contexto que o app colou ("Estou continuando uma conversa que vinha sendo
   tocada por outro assistente…", montarContexto no app.js), com o nome da IA que respondia antes
   e as ultimas falas. UMA vez so (marcada em costura-antiga.json), le o comeco de cada conversa,
   acha as que nasceram assim e liga cada uma na conversa daquela IA, na mesma pasta, terminada
   antes dela E que tem dentro a mesma ultima fala. Sem essa prova nao liga nada: dois pedacos
   soltos sao melhores que uma conversa costurada na errada. So le; nenhuma conversa e mexida. */
const MARCA_DA_TROCA = 'Estou continuando uma conversa que vinha sendo tocada por outro assistente';
const MOTOR_PELO_NOME = { Claude: 'claude', Codex: 'codex', ACP: 'acp', Gemini: 'gemini', Grok: 'grok' };
const COSTURA_ANTIGA_PATH = () => path.join(app.getPath('userData'), 'costura-antiga.json');

/* O texto colado, tirado do comeco CRU do arquivo (o JSONL de qualquer motor). A fala tem de
   COMECAR pela marca — a string JSON abre logo antes dela, ou vem logo depois do "---" que
   separa o recado do esforço máximo (ULTRACODE_MSG, que o app cola na frente de tudo). Uma
   conversa que so fala da frase (codigo do Cockpit, um print colado) tem a marca no meio de
   outra string, e fica de fora. */
function contextoColadoNoInicio(bruto) {
  bruto = String(bruto || '');
  const abre = (i) => (bruto[i - 1] === '"' && bruto[i - 2] !== '\\') || bruto.slice(Math.max(0, i - 7), i) === '---\\n\\n';
  let i = bruto.indexOf(MARCA_DA_TROCA);
  while (i > 0 && !abre(i)) i = bruto.indexOf(MARCA_DA_TROCA, i + 1);
  if (i <= 0) return '';
  let j = i;
  for (; j < bruto.length; j++) {
    if (bruto[j] === '\\') { j++; continue; }
    if (bruto[j] === '"') break;
  }
  if (j >= bruto.length) return '';          // a fala nao coube no pedaco lido: melhor nao adivinhar
  try { return JSON.parse('"' + bruto.slice(i, j) + '"'); } catch { return ''; }
}
/* Do contexto colado: a IA que respondia por ultimo (o "### Claude:" mais de baixo) e as
   ultimas falas, que sao a prova para achar a conversa de antes. So nomes de IA conhecidos
   contam como cabecalho: um "### Titulo:" dentro de uma fala nao engana. */
function lerContextoColado(texto) {
  texto = String(texto || '');
  const ABRE = '--- conversa até aqui ---', FECHA = '--- fim da conversa anterior ---';
  const ini = texto.indexOf(ABRE), fim = texto.lastIndexOf(FECHA);
  if (!texto.startsWith(MARCA_DA_TROCA) || ini < 0 || fim <= ini) return null;
  const corpo = texto.slice(ini + ABRE.length, fim);
  const cab = /^### (Você|Claude|Codex|ACP|Gemini|Grok):$/gm;
  const blocos = [];
  for (let m; (m = cab.exec(corpo));) {
    if (blocos.length) blocos[blocos.length - 1].fim = m.index;
    blocos.push({ quem: m[1], ini: m.index + m[0].length, fim: corpo.length });
  }
  for (const b of blocos) b.texto = corpo.slice(b.ini, b.fim).trim();
  const daIa = blocos.filter(b => b.quem !== 'Você');
  const suas = blocos.filter(b => b.quem === 'Você' && b.texto);
  if (!daIa.length) return null;
  return { motor: MOTOR_PELO_NOME[daIa[daIa.length - 1].quem],
    fala: suas.length ? suas[suas.length - 1].texto : '', resposta: daIa[daIa.length - 1].texto };
}
/* A prova: a 1a linha com corpo da ultima fala dele (e da ultima resposta), do jeito que ela
   aparece escrita no arquivo (escapada como JSON). Corta por letra, nao por byte, para um
   emoji partido nao virar um \ud83d que nunca bate. */
function provasDaTroca(ctx) {
  const limpar = (t) => semAcento(String(t || '')).toLowerCase().replace(/\s+/g, ' ').trim();
  return { fala: limpar(ctx.fala).slice(0, 600), resposta: limpar(ctx.resposta).slice(0, 600) };
}
/* Evidência humana específica é obrigatória. Recência não desempata duas conversas com o
   mesmo pedido; uma resposta suficientemente específica pode confirmar, nunca substituir. */
function acharParteAntiga(nova, ctx, lista, lerTexto) {
  const provas = provasDaTroca(ctx);
  if (!ctx.motor || provas.fala.length < 20 || provas.fala.split(' ').length < 4) return null;
  const pasta = (c) => String(c || '').replace(/\/+$/, '');
  const limite = (nova.nasceu || nova.when || 0) + 120000;
  const candidatas = lista.filter(s => s && s.file && s.engine === ctx.motor && !(s.engine === nova.engine && s.id === nova.id)
      && (!nova.cwd || !s.cwd || pasta(s.cwd) === pasta(nova.cwd)) && (s.when || 0) <= limite)
    .sort((a, b) => (b.when || 0) - (a.when || 0)).slice(0, 6);
  const bateu = [];
  for (const s of candidatas) {
    const bruto = String(lerTexto(s) || '');
    // Decodifica só strings JSON de conteúdo: aspas, quebras e acentos não mudam a prova.
    const textos = [];
    for (const m of bruto.matchAll(/"(?:text|content)"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
      try { textos.push(JSON.parse(m[1])); } catch {}
    }
    const texto = semAcento(textos.join(' ')).toLowerCase().replace(/\s+/g, ' ').trim();
    if (!texto.includes(provas.fala)) continue;
    const score = 1 + (provas.resposta.length >= 80 && texto.includes(provas.resposta) ? 1 : 0);
    bateu.push({ s, score });
  }
  bateu.sort((a, b) => b.score - a.score);
  if (!bateu.length || bateu[1] && bateu[1].score === bateu[0].score) return null;
  return bateu[0].s;
}
async function costurarConversasAntigas() {
  try { if (JSON.parse(fs.readFileSync(COSTURA_ANTIGA_PATH(), 'utf8')).v === 2) return { feito: true, novas: 0 }; } catch {}
  // Versão 2 reexamina apenas conversas ainda sem ligação; nunca reescreve costuras existentes.
  const lista = [];
  try { lista.push(...claudeSessions(5000, false)); } catch {}
  try { lista.push(...codexSessions(false, {})); } catch {}
  try { lista.push(...cli.sessoes()); } catch {}
  try { for (const s of (acp.sessoes() || [])) lista.push(ehSessaoGrok(s) ? { ...s, engine: 'grok' } : s); } catch {}
  const jaLigadas = lerLigacoes();
  const achadas = new Map();
  let vistas = 0;
  for (let n = 0; n < lista.length; n++) {
    // de 40 em 40 arquivos devolve a vez: o app continua respondendo enquanto isto roda
    if (n % 40 === 39) await new Promise(r => setImmediate(r));
    const x = lista[n];
    if (!x || !x.file || jaLigadas[x.engine + ':' + x.id]) continue;
    // o Codex abre o arquivo com as instrucoes da sessao (AGENTS.md…) antes da 1a fala
    const colado = contextoColadoNoInicio(headRead(x.file, (x.engine === 'codex' ? 192 : 64) * 1024));
    const ctx = lerContextoColado(colado);
    if (!ctx) continue;
    vistas++;
    let nasceu = 0;
    try { nasceu = fs.statSync(x.file).birthtimeMs || 0; } catch {}
    const anterior = acharParteAntiga({ ...x, nasceu }, ctx, lista, (s) => tailRead(s.file, 8 * 1024 * 1024));
    if (!anterior) continue;
    /* O ramo (fork) de uma conversa que nasceu da troca copia a 1a fala dela, com o MESMO
       contexto colado: medido no Mac dele, ate 5 conversas do Codex comecando igual. So a que
       nasceu primeiro e a continuacao; os ramos nao herdam a costura (a mesma regra da troca
       ao vivo), senao a lista ganhava 5 itens com o nome da conversa de antes. */
    const chave = anterior.engine + ':' + anterior.id + '\n' + colado;
    const ja = achadas.get(chave), idade = nasceu || x.when || 0;
    if (!ja || idade < ja.idade) achadas.set(chave, { nova: parteDaLigacao(x), anterior: parteDaLigacao(anterior), idade });
  }
  /* rele na hora de gravar: uma troca de IA feita enquanto isto rodava gravou o arquivo, e
     gravar a copia do comeco apagaria a costura dela */
  const todas = lerLigacoes();
  let novas = 0;
  for (const { nova, anterior } of achadas.values()) {
    if (nova && !todas[nova.engine + ':' + nova.id] && !juntarLigacao(todas, nova, anterior)) novas++;
  }
  if (novas && !salvarLigacoes(todas)) return { error: 'Não consegui gravar a costura das conversas antigas.' };
  gravarSeguro(COSTURA_ANTIGA_PATH(), JSON.stringify({ v: 2, feito: Date.now(), vistas, novas }));
  return { feito: true, novas };
}
let costurandoAntigas = null;
handle('ligacoes:antigas', () => costurandoAntigas || (costurandoAntigas = costurarConversasAntigas()
  .catch((e) => ({ error: String((e && e.message) || e) }))
  .finally(() => { costurandoAntigas = null; })));

/* Junto com o nome fica QUEM deu (_origem[id]: 'manual' ou 'auto'). Sem a marca, o app nao sabia
   separar o nome que ele deu do nome velho da IA ("Criacao Dupla"): na duvida nao mexia em nenhum,
   e toda conversa que ja existia ficava para sempre com o nome antigo. Sem origem = 'manual' (quem
   chamava antes de existir a marca eram so os lapis dele). */
handle('sessao:renomear', async (_e, { engine, id, nome, origem, anterior } = {}) => {
  if (typeof id !== 'string' || !id || id.length > 256 || ['__proto__', 'constructor', 'prototype', '_origem'].includes(id)
    || typeof nome !== 'string' || nome.length > 240) return { ok: false, error: 'Nome ou conversa inválidos.' };
  const todos = lerNomes();
  const marcas = (todos._origem && typeof todos._origem === 'object') ? todos._origem : {};
  const salvo = typeof todos[id] === 'string' ? todos[id] : '';
  if (origem === 'auto' && (nomesConversa.donoDoNome(todos, id, salvo) === 'manual'
    || anterior !== undefined && (typeof anterior !== 'string' || anterior !== salvo))) {
    return { ok: false, conflito: true, error: 'O nome já foi atualizado. Mantive o nome salvo.',
      nome: salvo, origem: nomesConversa.donoDoNome(todos, id, salvo) === 'manual' ? 'manual' : marcas[id] || '' };
  }
  if (origem === 'auto' && !nome.trim()) return { ok: false, error: 'O nome automático está vazio.' };
  if (nome && nome.trim()) { todos[id] = nome.trim(); marcas[id] = origem === 'auto' ? 'auto' : 'manual'; }
  else { delete todos[id]; delete marcas[id]; }
  todos._origem = marcas;
  if (!salvarNomes(todos)) return { ok: false, error: 'Não consegui salvar o nome da conversa.' };
  if (origem !== 'auto') cancelarNomesConversa(engine, id);
  if (engine === 'codex' && id) {
    try {
      await codexStart();
      // A conexão pode demorar; não envie ao Codex um nome que já perdeu no disco.
      const recentes = lerNomes(), confirmado = typeof recentes[id] === 'string' ? recentes[id] : '';
      const dono = nomesConversa.donoDoNome(recentes, id, confirmado);
      if (confirmado !== nome.trim() || origem === 'auto' && dono === 'manual') {
        return { ok: false, conflito: true, error: 'O nome já foi atualizado. Mantive o nome salvo.',
          nome: confirmado, origem: dono === 'manual' ? 'manual' : recentes._origem?.[id] || '' };
      }
      await codexReq('local', 'thread/name/set', { threadId: id, name: nome.trim() || null });
    } catch {}
  }
  // trocado no celular (ou em outra janela): quem está com a conversa aberta troca o nome do topo também
  if (origem !== 'auto' && nome.trim()) { const d = { engine, id, nome: nome.trim() }; enviarATodas('sessao:renomeada', d); avisarWeb('sessao:renomeada', d); }
  return true;
});

/* Uma geração por conteúdo/conversa, compartilhada entre Mac e celular. A revisão da
   tela continua sendo verificada pelo renderer; o backend protege a gravação manual/CAS. */
const nomesAtivos = new Map();
const MAX_NOMES_ATIVOS = 4;
function cancelarNomeAtivo(controle) {
  controle.cancelado = true;
  return controle.cancelar ? controle.cancelar() : Promise.resolve();
}
function cancelarNomesConversa(engine, id) {
  const esperas = [];
  for (const controle of nomesAtivos.values()) if (controle.engine === engine && controle.id === id) esperas.push(cancelarNomeAtivo(controle));
  return Promise.all(esperas);
}
function cancelarNomesPainel(paneId) {
  const esperas = [];
  for (const controle of nomesAtivos.values()) if (controle.paneId != null && String(controle.paneId) === String(paneId)) esperas.push(cancelarNomeAtivo(controle));
  return Promise.all(esperas);
}

/* O nome usa a cota do login Claude, nunca uma chave de API herdada. Mantém a resposta
   string por compatibilidade: indisponível/cancelado/limite deixa o nome anterior na tela. */
handle('sessao:nomeCurto', async (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  if (saindoDoApp) return '';
  if (d.mensagens != null && (!Array.isArray(d.mensagens) || d.mensagens.length > 128)
    || d.respostas != null && (!Array.isArray(d.respostas) || d.respostas.length > 128)) return '';
  let brutas = Array.isArray(d.mensagens) && d.mensagens.length ? d.mensagens : [d.texto || ''];
  const respostasBrutas = d.respostas || [];
  if ([...brutas, ...respostasBrutas].some(t => typeof t !== 'string')) return '';
  if ([...brutas, ...respostasBrutas].reduce((n, t) => n + t.length, 0) > 512000) return '';
  const limpa = (t) => { const x = tiraBlocos(t); return x && !ehTecnico(x) ? (semContexto(x) || x) : ''; };
  if (brutas.length > 12) brutas = [brutas[0], ...brutas.slice(-11)];
  const mensagens = brutas.map(limpa);
  const respostas = respostasBrutas.slice(-2).map(t => tiraBlocos(t));
  const atual = typeof d.atual === 'string' ? d.atual.slice(0, 240) : '';
  const pedido = nomesConversa.montarPedido({ mensagens, respostas, atual, total: Number(d.total) || 0,
    pasta: typeof d.pasta === 'string' ? d.pasta.slice(0, 4096) : '' });
  if (!pedido || !fs.existsSync(CLAUDE_BIN)) return '';
  const engine = typeof d.engine === 'string' ? d.engine.slice(0, 32) : '';
  const id = typeof d.id === 'string' ? d.id.slice(0, 256) : '';
  if (id && nomesConversa.donoDoNome(lerNomes(), id) === 'manual') return '';
  const identidade = id ? engine + ':' + id : d.paneId != null ? 'painel:' + String(d.paneId) : '';
  const chave = crypto.createHash('sha256').update(JSON.stringify([identidade, pedido])).digest('hex');
  const repetido = nomesAtivos.get(chave);
  if (repetido && !repetido.cancelado) return repetido.promessa;
  const anteriores = [];
  if (identidade) for (const c of nomesAtivos.values()) if (c.identidade === identidade) anteriores.push(cancelarNomeAtivo(c));
  if ([...nomesAtivos.values()].filter(c => !c.cancelado).length >= MAX_NOMES_ATIVOS) return '';
  const controle = { cancelado: false, identidade, engine, id, paneId: d.paneId };
  nomesAtivos.set(chave, controle);
  controle.promessa = (async () => {
    try {
      await Promise.all(anteriores);
      if (controle.cancelado || saindoDoApp) return '';
      const env = ambienteDaContaEmUso();
      if (!(await contaEmUsoEhAssinatura(env, controle)) || controle.cancelado) return '';
      const args = nomesConversa.argsDoNome(pedido).slice();
      // O prompt privado vai em stdin, fora da lista pública de argumentos do processo.
      if (args[args.length - 1] === pedido) args.pop();
      const settings = args.indexOf('--settings');
      const config = settings >= 0 ? JSON.parse(args[settings + 1] || '{}') : {};
      config.forceLoginMethod = 'claudeai';
      if (settings >= 0) args[settings + 1] = JSON.stringify(config);
      else args.push('--settings', JSON.stringify(config));
      const r = await rodar(CLAUDE_BIN, args, 60000, { env, cwd: HOME, entrada: pedido, controle });
      if (controle.cancelado || r.err || id && nomesConversa.donoDoNome(lerNomes(), id) === 'manual') return '';
      return nomesConversa.interpretarSaida(r.out, atual);
    } catch { return ''; }
    finally { if (nomesAtivos.get(chave) === controle) nomesAtivos.delete(chave); }
  })();
  return controle.promessa;
});

/* Nome simples dos agentes do time (26/09): 2 palavras e uma linha curta em portugues de gente
   ("Revisando página" / "confere se os botões levam ao checkout") no lugar do nome tecnico do motor
   ("code-reviewer-1", "Explore codebase for auth flow"). O app manda UM lote com os agentes que
   acabaram de nascer; aqui vai uma chamada so ao Haiku, com instrucao e validacao do
   nomes-agentes.js. Qualquer falha (sem Claude, prazo estourado, resposta que nao e JSON) devolve
   {}: o cartao fica com o nome local e ninguem tenta de novo. 45 s de prazo: o Haiku sem raciocinio
   responde em uns 5 s para 6 agentes (medido em 26/09). */
/* "Mais detalhes" de um trecho (26/09): pergunta avulsa ao Claude, em paralelo ao chat (mais-detalhes.js) */
const detalhesAtivos = new Map();
const origemDetalhe = (e) => e && e.remoto ? 'web:' + e.conexaoId : 'app:' + (e && e.sender && e.sender.id || 'local');
handle('detalhe:cancelar', async (e, { requestId } = {}) => {
  const d = detalhesAtivos.get(requestId);
  if (!d || d.origem !== origemDetalhe(e)) return { ok: true };
  d.cancelado = true;
  if (d.cancelar) await d.cancelar();
  return { ok: true };
});
handle('detalhe:perguntar', async (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  if (saindoDoApp) return { cancelado: true };
  if (typeof d.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(d.requestId)) return { error: 'O pedido de detalhes não tem um identificador válido.' };
  if (detalhesAtivos.has(d.requestId)) return { error: 'Este pedido de detalhes já está em andamento.' };
  if (detalhesAtivos.size >= 4) return { error: 'Já existem quatro pedidos de detalhes em andamento. Aguarde ou feche um deles.' };
  // a lousa troca um trecho do texto pela mesma chamada avulsa (e o mesmo cancelar)
  const L = d.lousa ? lousaMotor : null;
  const invalido = L ? L.validar(d.lousa) : maisDetalhes.validarEntrada(d);
  if (invalido) return { error: invalido };
  const pedido = L ? L.montarPedido(d.lousa) : maisDetalhes.montarPedido(d);
  if (!pedido) return { error: 'Sem trecho.' };
  if (!fs.existsSync(CLAUDE_BIN)) return { error: 'O Claude não está instalado neste Mac.' };
  const controle = { origem: origemDetalhe(_e), cancelado: false };
  detalhesAtivos.set(d.requestId, controle);
  try {
    const env = ambienteDaContaEmUso();
    const daAssinatura = await contaEmUsoEhAssinatura(env, controle);
    if (controle.cancelado) return { cancelado: true };
    if (!daAssinatura) return { error: 'Entre no Claude com sua assinatura para usar ' + (L ? 'a edição por trecho' : 'Mais detalhes') + '. Esta função não usa créditos de API.' };
    const r = await rodar(CLAUDE_BIN, L ? L.args() : maisDetalhes.argsDoDetalhe(), 150000, { env, cwd: HOME, entrada: pedido, controle });
    if (controle.cancelado) return { cancelado: true };
    const texto = String(r.out || '').trim();
    /* 02/12: o CLI escreve o aviso de limite no stdout, não no stderr: mostrar ele em vez de "código 1". */
    if (r.err || !texto) return { error: String(r.errout || '').trim().split('\n').pop() || (r.err && texto ? texto.split('\n').pop() : '') || (r.err && r.err.message) || 'Não veio resposta.' };
    return { texto: L ? L.lerResposta(texto, d.lousa.trecho) : texto };
  } finally { if (detalhesAtivos.get(d.requestId) === controle) detalhesAtivos.delete(d.requestId); }
});

// o texto da lousa, guardado só quando ele mexe. No time cada pessoa tem a pasta dela (o login vem do servidor, não da tela)
const pastaDasLousas = (e) => path.join(app.getPath('userData'), 'lousas', ...(EH_EQUIPE ? [String(e && e.conexaoId || 'local').replace(/[^\w.-]/g, '_')] : []));
handle('lousa:ler', async (e, o) => {
  for (const id of (o && Array.isArray(o.ids) ? o.ids : []).slice(0, 4)) { const L = lousaMotor.lerLousa(pastaDasLousas(e), id); if (L) return L; }
  return null;
});
handle('lousa:gravar', async (e, o) => {
  const r = lousaMotor.gravarLousa(pastaDasLousas(e), o && o.lousa);
  if (r.ok && !EH_EQUIPE) {   // outra janela ou o celular com a mesma lousa aberta
    const aviso = { origem: String(o.origem || ''), lousa: r.lousa };
    enviarATodas('lousa:mudou', aviso); avisarWeb('lousa:mudou', aviso);
  }
  return r.ok ? { ok: true } : r;
});

/* Ambiente da conta do Claude EM USO, para os pedidos avulsos (nome da conversa e dos agentes, sugestões,
   "Mais detalhes"). 02/12: indo sempre na principal ~/.claude, que podia estar no limite, falhavam calados.
   No time leva a chave da conta (envDaConta). */
function ambienteDaContaEmUso() {
  let base = buildEnv();
  try { const ca = contasClaude.contaAtiva(); if (ca) { contasClaude.prepararDir(ca); base = contasClaude.envDaConta(ca, base); } } catch {}
  return maisDetalhes.ambienteDoDetalhe(base);
}
/* Esses pedidos só usam assinatura, nunca crédito de API. No time a chave em arquivo já é de assinatura (o ambiente
   saiu sem chave de API) e o "auth status" não a chama de claude.ai: não pergunta. */
async function contaEmUsoEhAssinatura(env, controle, prazo = 25000) {
  if (EH_EQUIPE && env.CLAUDE_CODE_OAUTH_TOKEN) return true;
  const auth = await rodar(CLAUDE_BIN, ['auth', 'status'], prazo, { env, cwd: HOME, controle });
  let conta; try { conta = JSON.parse(auth.out); } catch {}
  return !auth.err && maisDetalhes.contaDeAssinatura(conta);
}

handle('agentes:nomes', async (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  const lista = (Array.isArray(d.agentes) ? d.agentes : [])
    .filter(a => a && typeof a === 'object' && a.id)
    .slice(0, nomesAgentes.MAX_AGENTES)
    .map(a => ({ id: String(a.id), desc: String(a.desc || ''), tipo: String(a.tipo || ''),
      workflow: String(a.workflow || ''), prompt: String(a.prompt || '').slice(0, nomesAgentes.MAX_INSTRUCAO) }));
  // conversa reaberta: o nome que a IA já deu volta do disco; sem nome guardado fica o local, sem gastar de novo
  if (d.guardados) { const g = lerNomesDosAgentes(); return Object.fromEntries(lista.filter(a => g[a.id]).map(a => [a.id, g[a.id]])); }
  if (!lista.length || !fs.existsSync(CLAUDE_BIN)) return {};
  const pedido = nomesAgentes.montarPedidoAgentes(lista);
  if (!pedido) return {};
  const r = await rodar(CLAUDE_BIN, nomesAgentes.argsDosAgentes(pedido), 45000, { env: ambienteDaContaEmUso() });
  if (r.err) return {};
  const nomes = nomesAgentes.interpretarAgentes(r.out, lista);
  if (nomes && Object.keys(nomes).length) {
    try { fs.mkdirSync(path.dirname(NOMES_DOS_AGENTES), { recursive: true }); } catch {}
    gravarSeguro(NOMES_DOS_AGENTES, JSON.stringify(Object.fromEntries(Object.entries({ ...lerNomesDosAgentes(), ...nomes }).slice(-3000))));
  }
  return nomes;
});
const NOMES_DOS_AGENTES = path.join(HOME, '.cockpit', 'registros', 'nomes-agentes.json');
function lerNomesDosAgentes() { try { return JSON.parse(fs.readFileSync(NOMES_DOS_AGENTES, 'utf8')) || {}; } catch { return {}; } }

/* De quem e o nome da conversa (ver donoDoNome no nomes-conversa.js): o app pergunta ao abrir uma
   conversa da lista e ao reabrir as abas, para a IA voltar a acompanhar o nome que e dela. */
handle('sessao:donoNome', (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  if (!d.id) return '';
  return nomesConversa.donoDoNome(lerNomes(), String(d.id), typeof d.titulo === 'string' ? d.titulo : '');
});

/* ---------- indice de busca ----------
   Buscar abria conversa por conversa (mais de 600 arquivos, varios GB) e desistia em 4
   segundos dizendo "olhei so as mais recentes". Agora cada conversa e lida UMA vez e o texto
   limpo fica guardado no disco, em DOIS arquivos — e essa separacao e o coracao da coisa:

   - indice-carimbos.json: so a data e o tamanho de cada conversa, uns 100 bytes por conversa.
     E o que responde "ja indexei essa e ela nao mudou?". Cabe folgado na memoria.
   - indice-texto.ndjson: o texto, UMA CONVERSA POR LINHA. Nunca entra inteiro na memoria: a
     busca passa por ele em pedacos de 256 KB, olha e joga fora, e devolve o controle para o
     app entre um pedaco e outro. Conversa nova e ACRESCENTADA no fim, sem reescrever o resto.

   Antes era um JSON unico: cada busca lia, montava e (4 s depois) regravava os 168 MB inteiros
   dentro do processo que desenha a janela — o app parava e a memoria subia 1 GB. Agora o custo
   nao depende mais do tamanho do indice, entao ele pode crescer a vontade. */
const IND_CARIMBOS = path.join(HOME, '.cockpit', 'indice-carimbos.json');
const IND_TEXTO = path.join(HOME, '.cockpit', 'indice-texto.ndjson');
const IND_VELHO = path.join(HOME, '.cockpit', 'indice-busca.json');   // formato antigo, so para converter
/* Teto de texto guardado por conversa. Era 40 mil e, com 2769 conversas, isso dava 110 MB de
   indice. Continua valendo: guardar a conversa inteira nao paga, o comeco dela ja acha. */
const IND_VERSAO = 2;              // somente conversa, sem instruções de system/developer
const IND_MAX = 12000;              // caracteres de texto guardados por conversa
const IND_PEDACO = 256 * 1024;      // quanto do arquivo de texto e lido por vez
let indCarimbos = null, carimbosSujos = false, carimbosTimer = null;

/* Os carimbos sao miudos, entao ficam na memoria o tempo todo: e o que deixa a pergunta
   "essa conversa mudou?" ser instantanea sem precisar abrir o arquivo de texto. */
function lerCarimbos() {
  if (indCarimbos) return indCarimbos;
  try { indCarimbos = JSON.parse(fs.readFileSync(IND_CARIMBOS, 'utf8')); } catch { indCarimbos = null; }
  if (!indCarimbos) { indCarimbos = {}; converterIndiceVelho(); }
  return indCarimbos;
}
function gravarCarimbosDepois() {
  carimbosSujos = true;
  clearTimeout(carimbosTimer);
  carimbosTimer = setTimeout(() => {
    if (!carimbosSujos) return;
    try {
      fs.mkdirSync(path.dirname(IND_CARIMBOS), { recursive: true });
      // R3-021: gravarSeguro devolve false quando a gravacao falha (disco cheio, sem
      // permissao) em vez de lancar excecao — so zera a flag quando gravou de verdade,
      // senao o app achava que estava salvo e o indice ficava desatualizado em disco
      if (gravarSeguro(IND_CARIMBOS, JSON.stringify(indCarimbos))) carimbosSujos = false;
    } catch {}
  }, 4000);
}
/* uma conversa por linha; o texto ja entra cortado no teto */
function montarLinha(f, m, t, x, v = IND_VERSAO) {
  const texto = typeof x === 'string' ? (x.length > IND_MAX ? x.slice(0, IND_MAX) : x) : '';
  return JSON.stringify({ f, m, t, v, x: texto }) + '\n';
}

/* Mudanca de casa, uma vez na vida: pega o indice antigo (aquele JSON unico) e espalha cada
   conversa numa linha do arquivo novo. Sem isto o indice teria de ser remontado do zero,
   relendo as 2750 conversas. Convertido, o arquivo velho e apagado e nunca mais e lido. */
function converterIndiceVelho() {
  let velho;
  try { velho = JSON.parse(fs.readFileSync(IND_VELHO, 'utf8')); } catch { return; }
  const linhas = [];
  for (const f of Object.keys(velho)) {
    const e = velho[f];
    if (!e || typeof e.x !== 'string') continue;
    const linha = montarLinha(f, e.m, e.t, e.x, 0);
    indCarimbos[f] = { m: e.m, t: e.t, b: Buffer.byteLength(linha) };
    linhas.push(linha);
  }
  try {
    fs.mkdirSync(path.dirname(IND_TEXTO), { recursive: true });
    /* carimbo sem linha e pior que nao ter carimbo: ele diria "essa ja esta indexada" e a
       conversa sumiria da busca para sempre. Nao gravou o texto, joga os carimbos fora. */
    if (!gravarSeguro(IND_TEXTO, linhas.join(''))) { indCarimbos = {}; return; }
    try { fs.unlinkSync(IND_VELHO); } catch {}
  } catch { indCarimbos = {}; return; }
  gravarCarimbosDepois();
}

/* Conversa nova ou que mudou entra ACRESCENTANDO uma linha no fim. A linha velha dela fica
   para tras virando lixo, e o lixo some na faxina (compactarTexto). Antes, qualquer
   mudancinha mandava regravar o arquivo inteiro. */
function guardarTexto(file, m, t, texto) {
  /* de proposito ANTES de escrever: se o indice velho ainda nao tiver sido convertido, a
     conversao regrava o arquivo de texto inteiro e levaria junto a linha recem-acrescentada */
  const carim = lerCarimbos();
  const linha = montarLinha(file, m, t, texto);
  try {
    fs.mkdirSync(path.dirname(IND_TEXTO), { recursive: true });
    fs.appendFileSync(IND_TEXTO, linha);
  } catch { return null; }
  const c = { m, t, v: IND_VERSAO, b: Buffer.byteLength(linha) };
  carim[file] = c;
  gravarCarimbosDepois();
  return c;
}
/* Garante que a conversa esta no indice e devolve o carimbo dela (null se o arquivo sumiu).
   O texto NAO volta junto de proposito: quem precisa dele le do disco, de passagem. */
function indexarSePreciso(file) {
  const carim = lerCarimbos();
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const e = carim[file];
  if (e && e.v === IND_VERSAO && e.m === st.mtimeMs && e.t === st.size) return e;
  return guardarTexto(file, st.mtimeMs, st.size, textoLegivel(file));
}

/* Passa pelo arquivo de texto de pedaco em pedaco e entrega uma LINHA por vez. So o pedaco
   atual fica na memoria, e entre um pedaco e outro o app respira — e por isso que a janela
   nao trava mais, nem se o indice virar centenas de MB. Devolver false para parar na hora. */
async function varrerTexto(aCadaLinha) {
  let fd = null;
  try { fd = fs.openSync(IND_TEXTO, 'r'); } catch { return; }
  try {
    const tam = fs.fstatSync(fd).size;
    let sobra = null, pos = 0;
    while (pos < tam) {
      const buf = Buffer.alloc(Math.min(IND_PEDACO, tam - pos));
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const dados = sobra ? Buffer.concat([sobra, buf.subarray(0, n)]) : buf.subarray(0, n);
      let ini = 0, q;
      while ((q = dados.indexOf(10, ini)) >= 0) {
        if (q > ini && aCadaLinha(dados.toString('utf8', ini, q)) === false) return;
        ini = q + 1;
      }
      sobra = ini < dados.length ? Buffer.from(dados.subarray(ini)) : null;
      await new Promise(r => setImmediate(r));
    }
    if (sobra && sobra.length) aCadaLinha(sobra.toString('utf8'));
  } catch {} finally { try { fs.closeSync(fd); } catch {} }
}

/* Faxina do arquivo de texto. Tira duas sujeiras: a linha da conversa que foi apagada e a
   linha velha daquela que mudou. Roda no fundo e so quando o lixo ja passou da metade — nao
   adianta reescrever 30 MB a toa. */
async function compactarTexto() {
  let tam = 0;
  try { tam = fs.statSync(IND_TEXTO).size; } catch { return false; }
  const carim = lerCarimbos();
  let vivos = 0;
  for (const k of Object.keys(carim)) vivos += (carim[k] && carim[k].b) || 0;
  if (tam < 4 * 1024 * 1024 || tam < vivos * 1.5) return false;
  // R1-006: nome fixo colidia com uma 2a copia do processo rodando por cima (reforco: a
  // trava acima ja evita isso na maioria dos casos, mas o PID nao custa nada)
  const tmp = IND_TEXTO + '.faxina.' + process.pid;
  try { fs.writeFileSync(tmp, ''); } catch { return false; }
  const feitos = new Set();
  let balde = [], baldeTam = 0, deuRuim = false;
  const despejar = () => {
    if (!balde.length) return true;
    try { fs.appendFileSync(tmp, balde.join('')); } catch { deuRuim = true; return false; }
    balde = []; baldeTam = 0;
    return true;
  };
  await varrerTexto((linha) => {
    let d;
    try { d = JSON.parse(linha); } catch { return; }
    const c = d && d.f ? carim[d.f] : null;
    if (!c || c.v !== IND_VERSAO || d.v !== c.v || c.m !== d.m || c.t !== d.t || feitos.has(d.f)) return;   // apagada, velha ou repetida
    feitos.add(d.f);
    balde.push(linha + '\n'); baldeTam += linha.length + 1;
    if (baldeTam >= IND_PEDACO && !despejar()) return false;
  });
  if (!despejar() || deuRuim) { try { fs.unlinkSync(tmp); } catch {} return false; }
  /* enquanto a faxina rodava, uma busca pode ter acrescentado conversa no fim do arquivo
     velho. Esse pedacinho vai junto para o novo, senao ele se perderia na troca. */
  try {
    const agora = fs.statSync(IND_TEXTO).size;
    if (agora > tam) fs.appendFileSync(tmp, tailRead(IND_TEXTO, agora - tam));
  } catch { try { fs.unlinkSync(tmp); } catch {} return false; }
  try { fs.renameSync(tmp, IND_TEXTO); } catch { try { fs.unlinkSync(tmp); } catch {} return false; }
  return true;
}
/* tira do .jsonl so o que e texto de gente ou do motor: o resto e encanamento */
function textoLegivel(file) {
  let dados;
  try {
    const st = fs.statSync(file);
    dados = st.size > 8 * 1024 * 1024 ? tailRead(file, 8 * 1024 * 1024) : fs.readFileSync(file, 'utf8');
  } catch { return ''; }
  const pega = (c) => typeof c === 'string' ? c
    : Array.isArray(c) ? c.map(x => x && (x.text || x.thinking || '')).filter(Boolean).join(' ') : '';
  const partes = [];
  let tam = 0;
  for (const linha of dados.split('\n')) {
    if (!linha || linha[0] !== '{') continue;
    let t = '';
    try {
      const d = linhaComoFala(JSON.parse(linha));
      /* 3a alternativa (leva 12.5): a transcrição do ACP é {role, text} solto. Sem esta linha
         a conversa do ACP indexava VAZIA — e o índice guarda o vazio em cache, então ela nunca
         mais seria achada pela busca, mesmo depois de arrumar. */
      const msg = d.message || d.payload || d;
      const role = msg.role || d.role || d.type;
      if (!['user', 'assistant', 'bot'].includes(role) || d.isMeta || d.isSidechain || d.isCompactSummary) continue;
      t = pega(msg.content) || (typeof msg.text === 'string' ? msg.text : '');
      t = tiraBlocos(t);
      if (ehTecnico(t)) continue;
      if (role === 'user') t = semContexto(t) || t;
    } catch { continue; }
    t = String(t).replace(/\s+/g, ' ').trim();
    if (!t) continue;
    /* CORTA o pedaco antes de guardar. Antes ele entrava inteiro e so depois o codigo via se
       tinha passado do teto: uma unica mensagem gigante (um arquivo colado no chat, um log)
       entrava toda. Era por isso que o indice tinha entrada de 476 KB num teto de 40 mil. */
    const cabe = IND_MAX - tam - 1;
    if (cabe <= 0) break;
    if (t.length > cabe) t = t.slice(0, cabe);
    partes.push(t); tam += t.length + 1;
    if (tam >= IND_MAX) break;
  }
  return partes.join('\n');
}
// R2-011: tira acento pra comparar — sem isso 'codigo' não achava 'código' e vice-versa
function semAcento(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function trechoDoIndice(texto, alvo) {
  const j = semAcento(texto.toLowerCase()).indexOf(alvo);
  if (j < 0) return null;
  const de = Math.max(0, j - 45);
  return (de > 0 ? '…' : '') + texto.slice(de, de + 150).replace(/\s+/g, ' ').trim() + '…';
}

handle('sessions:buscar', async (_e, { engine, termo, itens }) => {
  const alvo = semAcento(String(termo || '').toLowerCase().trim());
  if (!alvo) return [];
  const lista = itens || [];
  // teto largo: so entra em acao na primeira busca, quando o indice ainda esta sendo montado
  const ateQuando = Date.now() + 20000;
  const querido = new Map();          // caminho da conversa -> id dela na tela
  let vistos = 0, cortou = false;
  for (const it of lista) {
    vistos++;
    if (!it.file) continue;
    if (indexarSePreciso(it.file)) querido.set(it.file, it.id);
    if (Date.now() > ateQuando) { cortou = true; break; }
    if (vistos % 25 === 0) await new Promise(r => setImmediate(r));
  }
  /* O termo e procurado na linha CRUA antes de desmontar o JSON: assim so o punhado de linhas
     que realmente casa paga o desmonte. Aspas e barra invertida viram escape dentro do JSON,
     entao com elas o atalho e desligado — melhor gastar um pouco mais do que deixar de achar. */
  const atalho = !/["\\]/.test(alvo);
  const carim = lerCarimbos();
  const achou = new Map();            // id da conversa -> trecho para mostrar
  await varrerTexto((linha) => {
    if (atalho && !semAcento(linha.toLowerCase()).includes(alvo)) return;
    let d;
    try { d = JSON.parse(linha); } catch { return; }
    const id = d && d.f ? querido.get(d.f) : undefined;
    if (id === undefined || achou.has(id)) return;
    const c = carim[d.f];
    if (!c || c.v !== IND_VERSAO || d.v !== c.v || c.m !== d.m || c.t !== d.t) return;   // linha velha da mesma conversa nao vale
    const t = trechoDoIndice(d.x || '', alvo);
    if (t) achou.set(id, t);
  });
  // a ordem da tela e a da lista que chegou (mais nova primeiro), nao a ordem do arquivo
  const achados = [];
  for (const it of lista) {
    const t = achou.get(it.id);
    if (t) achados.push({ id: it.id, trecho: t });
    if (achados.length >= 40) break;
  }
  // o corte por tempo nao pode ser silencioso: se sobrou conversa sem olhar, a tela avisa
  return { achados, parcial: cortou ? { vistos, total: lista.length } : null };
});

/* Montar o indice ANTES de ele precisar: passados 20s de app aberto, indexa devagarinho,
   um arquivo por vez, deixando o processador respirar entre eles. */
function montarIndiceDeFundo() {
  setTimeout(async () => {
    try {
      const listas = [claudeSessions(5000, true) || [], codexSessions(true, {}) || []];
      const arquivos = listas.flat().map(s => s && s.file).filter(Boolean);
      for (const f of arquivos) {
        indexarSePreciso(f);
        await new Promise(r => setTimeout(r, 12));   // devagar de proposito: nada de travar a tela
      }
      // conversa apagada nao pode ficar ocupando o indice para sempre
      const carim = lerCarimbos();
      const vivos = new Set(arquivos);
      let tirou = 0;
      for (const f of Object.keys(carim)) if (!vivos.has(f) && !fs.existsSync(f)) { delete carim[f]; tirou++; }
      if (tirou) gravarCarimbosDepois();
      // R2-039: indice-conversas.json (titulo/pasta/entrypoint) e irmao do carim, mas so era
      // podado pelo botao "Apagar conversa". Arquivo que some sem passar por ali (Finder,
      // terminal, pasta do projeto apagada depois do Drive) ficava com ficha presa pra sempre.
      const ind = lerIndice();
      let tirouInd = 0;
      for (const f of Object.keys(ind)) if (!vivos.has(f) && !fs.existsSync(f)) { delete ind[f]; tirouInd++; }
      if (tirouInd) gravarIndice();
      await compactarTexto();   // e, ja que estamos no fundo, tira o lixo do arquivo de texto
    } catch {}
  }, 20000);
}

function tailRead(file, bytes) {
  try {
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}
function headRead(file, bytes) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    fs.closeSync(fd);
    return buf.toString('utf8', 0, n);
  } catch { return ''; }
}

const ENTRADAS_DE_GENTE = ['claude-vscode', 'cockpit', 'cli', 'claude-code'];
// pastas de conversa que são só de robô (o observador do claude-mem grava uma conversa por anotação)
const CONVERSA_DE_ROBO = /[\/\\]-Users-[^\/\\]*-claude-mem-observer-sessions[\/\\]/;
/* e as que rodam em pasta de robô: a pasta temporária (testes de script, "responda apenas: ok") e a do
   robô que lê o chat do webinário ao vivo (46 conversas iguais na lista em 26/09) */
const PASTA_DE_ROBO = /^(?:\/private)?\/tmp(?:\/|$)|chat[- ]ao[- ]vivo(?:[- ]do)?[- ]zoom/i;
/* 26/11: robô que roda `claude -p` na pasta temporária com um pedido gigante (triagem de 67 conversas de
   leads) tem a 1ª linha maior que o pedaço lido do arquivo: o cwd não era achado, a conversa caía no
   "Mac inteiro" e enchia a lista de JSON. A pasta do arquivo já diz que é da pasta temporária. */
const ARQUIVO_DE_ROBO = /[\/\\]projects[\/\\]-(?:private-)?tmp-/;

const INDICE_PATH = () => path.join(app.getPath('userData'), 'indice-conversas.json');
let indice = null;
function lerIndice() { if (indice) return indice; try { indice = JSON.parse(fs.readFileSync(INDICE_PATH(), 'utf8')); } catch { indice = {}; } return indice; }
function gravarIndice() { gravarSeguro(INDICE_PATH(), JSON.stringify(indice || {})); }

const PULAR_PASTA = new Set(['subagents', 'workflows']);

function varrerConversas(dir, achados, nivel) {
  let itens = [];
  try { itens = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of itens) {
    const p2 = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (PULAR_PASTA.has(e.name) || nivel > 4) continue;   // agentes internos nao sao conversa sua
      varrerConversas(p2, achados, nivel + 1);
    } else if (e.name.endsWith('.jsonl')) {
      try { const st = fs.statSync(p2); if (st.size > 300) achados.push({ f: p2, mtime: st.mtimeMs, size: st.size, id: e.name.replace('.jsonl', '') }); } catch {}
    }
  }
}

/* le titulo/pasta/entrada de um arquivo, guardando em indice para nao reler toda vez */
function fichaConversa(it) {
  const ind = lerIndice();
  const salvo = ind[it.f];
  // 26/09: ficha sem a hora da última fala (índice de antes) é lida de novo, uma vez
  if (salvo && salvo.mtime === it.mtime && salvo.size === it.size && salvo.ultima !== undefined) return salvo;

  const head = headRead(it.f, 64 * 1024);
  const em = head.match(/"entrypoint":"([^"]*)"/);
  const entrada = em ? em[1] : '';

  const tail = tailRead(it.f, 96 * 1024);
  let title = '';
  const tm = [...tail.matchAll(/"aiTitle":"((?:[^"\\]|\\.)*)"/g)];
  if (tm.length) { try { title = JSON.parse('"' + tm[tm.length - 1][1] + '"'); } catch { title = tm[tm.length - 1][1]; } }

  let cwd = '';
  const cm = head.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
  if (cm) { try { cwd = JSON.parse('"' + cm[1] + '"'); } catch { cwd = cm[1]; } }

  if (!title) {
    for (const linha of head.split('\n')) {
      if (!linha.includes('"type":"user"')) continue;
      try {
        const d = JSON.parse(linha);
        if (d.isMeta || d.isCompactSummary) continue;
        const c = d.message && d.message.content;
        const bruto = typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x && x.text || '').join(' ') : '';
        const t = semResumoDaSessao(tiraBlocos(bruto));
        if (t && !ehTecnico(t)) { title = limparTitulo(t).slice(0, 90); break; }
      } catch {}
    }
  }
  const ficha = { mtime: it.mtime, size: it.size, title, cwd, entrada, ultima: horaDaUltimaFala(it.f, it.mtime, head.slice(0, 4096) + '\n' + tail) };
  ind[it.f] = ficha;
  return ficha;
}

function claudeSessions(limit, incluirRobos) {
  const achados = [];
  varrerConversas(CLAUDE_PROJ, achados, 0);
  achados.sort((a, b) => b.mtime - a.mtime);

  const nomesMeus = lerNomes();
  const alvo = limit || 5000;
  const out = [];
  let lidos = 0;
  for (const it of achados) {
    if (out.length >= alvo) break;
    const fi = fichaConversa(it);
    lidos++;
    if (!incluirRobos && fi.entrada && !ENTRADAS_DE_GENTE.includes(fi.entrada)) continue;
    /* 26/09: as ~600 conversas do robô de memória (claude-mem, desligado em 24/09: "Condense the tool
       payload…") não têm entrypoint gravado e passavam pelo filtro de cima — eram metade da lista. */
    if (!incluirRobos && (CONVERSA_DE_ROBO.test(it.f) || ARQUIVO_DE_ROBO.test(it.f) || PASTA_DE_ROBO.test(fi.cwd || ''))) continue;
    let title = nomesMeus[it.id] || fi.title;
    if (!title) continue;
    // 26/09: a hora da última fala, não a da última gravação do arquivo (ver hora-da-fala.js)
    out.push({ engine: 'claude', id: it.id, title, cwd: fi.cwd || HOME, when: fi.ultima || it.mtime, file: it.f, entrada: fi.entrada });
  }
  if (lidos) gravarIndice();
  out.sort((a, b) => b.when - a.when);
  return pastasDasConversas(out);
}

/* ---- quanto da conversa volta para a tela ----
   Antes era um `slice(-60)` cru sobre TUDO, e cada Edit, Bash ou Read conta como item. Numa
   conversa de trabalho as ferramentas comem as 60 vagas sozinhas: medido em 03/09/2026, uma
   conversa de 10 falas do usuário + 59 respostas + 363 ferramentas voltava com 4 falas e 11
   respostas. Ou seja, o que sumia era justamente a CONVERSA — e ela ainda alimenta o P.hist,
   de onde sai o contexto quando o chat volta sem o fio. Agora quem manda no corte e a fala:
   elas voltam todas (ate maxFalas) e so as ferramentas mais ANTIGAS sao podadas, ate maxTools. */
function cortarHistorico(msgs, maxFalas, maxTools) {
  let falas = 0, ini = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role !== 'user' && msgs[i].role !== 'bot') continue;
    if (++falas > maxFalas) { ini = i + 1; break; }
  }
  const trecho = msgs.slice(ini);
  let sobra = trecho.filter(m => m.role === 'tool').length - (maxTools || 250);
  if (sobra <= 0) return trecho;
  return trecho.filter(m => !(m.role === 'tool' && sobra-- > 0));
}

/* Leitura em blocos: nenhuma sessão vira uma string gigante no processo principal.
   Devolve o controle entre blocos e durante lotes de linhas; uma linha dividida em blocos
   é juntada uma única vez (concatenação repetida de base64 grande era quadrática). */
async function varrerLinhasSessao(file, visitar) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const tamanho = fs.fstatSync(fd).size;
    let pos = 0, partes = [], linhaDe = 0, desdeYield = Date.now();
    while (pos < tamanho) {
      const buf = Buffer.allocUnsafe(Math.min(256 * 1024, tamanho - pos));
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      const base = pos;
      pos += n;
      let ini = 0, fim;
      while ((fim = buf.indexOf(10, ini)) >= 0 && fim < n) {
        const pedaco = buf.subarray(ini, fim), bruto = partes.length ? Buffer.concat([...partes, pedaco]) : pedaco;
        partes = []; ini = fim + 1;
        visitar(bruto.toString('utf8'), linhaDe, bruto.length);   // onde a linha mora no arquivo: é por aí que o passo aberto é lido depois
        linhaDe = base + ini;
        if (Date.now() - desdeYield >= 8) { await new Promise(r => setImmediate(r)); desdeYield = Date.now(); }
      }
      if (ini < n) partes.push(buf.subarray(ini, n));
      await new Promise(r => setImmediate(r)); desdeYield = Date.now();
    }
    if (partes.length) { const bruto = Buffer.concat(partes); visitar(bruto.toString('utf8'), linhaDe, bruto.length); }
    return true;
  } catch (e) { anota('leitura da conversa:', e && e.message); return false; }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch {} } }
}
/* 22/12: a conversa do Claude volta como estava ao vivo (historico-claude.js). Um leitor para as três telas e para a VPS. */
const historicoClaude = require('./historico-claude');
const caderno = require('./caderno-turnos').criarCaderno({ fs, pasta: path.join(HOME, '.cockpit', 'registros'), anota });
const leitorDaConversa = (arquivo) => ({
  falas: (texto, hora) => {
    const t = semResumoDaSessao(tiraBlocos(texto));
    return t && !ehTecnico(t) ? falaPerdida.separar(t).map(x => falaComAnexos(x, hora)) : [];
  },
  // erro de conta gravado pelo Claude (fala <synthetic>): o mesmo cartão do ao vivo, nunca resposta em inglês
  erroDeConta: (lista, d) => g6FalaDeConta(lista, d, arquivo),
  imagens: imagensDoResultado, argumento: claudeToolArg, edicao: dadosDaEdicao, corta,
});
const passosNoDisco = new Map();   // arquivo da conversa -> { tam, onde: número do passo -> [arquivo, começo, tamanho] do pedido e do resultado }
async function lerParaOLeitor(file, L) {
  await varrerLinhasSessao(file, (line, de, tam) => {
    if (!line.startsWith('{') || line.startsWith('{"type":"api-request-blob"')) return;
    let d; try { d = JSON.parse(line); } catch { return; }
    L.linha(d, [file, de, tam]);
  });
  return L.fechar();
}
// os arquivos dos agentes de uma conversa, do que nasceu primeiro ao último
function arquivosDosAjudantes(file) {
  const dir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  let nomes = []; try { nomes = fs.readdirSync(dir).filter(n => /^agent-.*\.jsonl$/.test(n)); } catch {}
  return nomes.map(n => { const f = path.join(dir, n); try { const s = fs.statSync(f); return { f, size: s.size, nasceu: s.birthtimeMs || 0 }; } catch { return null; } })
    .filter(Boolean).sort((a, b) => a.nasceu - b.nasceu);
}
function tamanhoDaConversa(file, ajudantes) {
  let tam = 0; try { tam = fs.statSync(file).size; } catch { return 0; }
  return ajudantes.reduce((s, a) => s + a.size, tam);
}
async function claudeHistory(file, maxFalas, maxTools, vivo) {
  const conversa = path.basename(file, '.jsonl'), pasta = path.join(path.dirname(file), conversa), ajudantes = arquivosDosAjudantes(file);
  const tam = tamanhoDaConversa(file, ajudantes);
  const L = historicoClaude.criarLeitor(leitorDaConversa(file)), onde = L.onde;
  let itens = await lerParaOLeitor(file, L);
  // ao vivo, o comando que um agente roda entra na conta do grupo: eles moram num arquivo por agente
  const dosAgentes = [];
  for (const a of ajudantes) {
    const A = historicoClaude.criarLeitor({ imagens: imagensDoResultado }, { ajudante: true });
    // o agente que nasce como cópia da conversa traz os comandos dela no arquivo dele: vale o primeiro
    for (const it of await lerParaOLeitor(a.f, A)) if (!onde.has(it.toolId || it.id)) dosAgentes.push(it);
    for (const [id, o] of A.onde) if (!onde.has(id)) onde.set(id, o);
  }
  itens = historicoClaude.comCaderno(historicoClaude.encaixar(itens, dosAgentes), caderno.ler(conversa));
  passosNoDisco.delete(file); passosNoDisco.set(file, { tam, onde });
  while (passosNoDisco.size > 80) passosNoDisco.delete(passosNoDisco.keys().next().value);
  const workflow = (r) => { try { return JSON.parse(fs.readFileSync(path.join(pasta, 'workflows', path.basename(r) + '.json'), 'utf8')); } catch { return null; } };
  return cortarHistorico(historicoClaude.montar(itens, { conversa, workflow, vivo: !!vivo }), maxFalas || 600, maxTools);
}
/* O grupo foi aberto na tela: só agora o conteúdo dele sai do disco. `prints` traz as imagens de cada passo. */
async function passosDaConversa(file, ids, prints) {
  let g = passosNoDisco.get(file);
  if (!fs.existsSync(file)) return [];
  const inteiro = (id) => { const o = g && g.onde.get(id); return !!o && (!!o.r || o.i !== undefined && id.startsWith('p:')); };
  // faltou o resultado de algum: pode ter chegado depois, até só no arquivo do agente
  if (!g || (!ids.every(inteiro) && g.tam !== tamanhoDaConversa(file, arquivosDosAjudantes(file)))) { await claudeHistory(file); g = passosNoDisco.get(file); }
  const abertos = new Map(), saida = [], dep = leitorDaConversa(file);
  const linha = (ref) => {
    if (!ref) return null;
    if (!abertos.has(ref[0])) abertos.set(ref[0], fs.openSync(ref[0], 'r'));
    const buf = Buffer.allocUnsafe(ref[2]);
    return JSON.parse(buf.toString('utf8', 0, fs.readSync(abertos.get(ref[0]), buf, 0, ref[2], ref[1])));
  };
  try {
    for (const id of ids) {
      const o = g && g.onde.get(id);
      if (!o) continue;
      try {
        const u = linha(o.u), x = id.startsWith('p:') ? { id, texto: historicoClaude.pensamento(u, o.i) } : historicoClaude.detalhe(id, u, linha(o.r), dep, prints);
        if (x) saida.push(prints ? { id, imagens: x } : x);
      } catch (e) { anota('passo da conversa:', e && e.message); }
      await new Promise(r => setImmediate(r));
    }
  } finally { for (const fd of abertos.values()) { try { fs.closeSync(fd); } catch {} } }
  return saida;
}

async function codexHistory(file, maxFalas, maxTools) {
  const msgs = [];
  const calls = new Map();
  let antes = 0, contexto = null;
  await varrerLinhasSessao(file, (line) => {
    if (!line.startsWith('{')) return;
    let d; try { d = JSON.parse(line); } catch { return; }
    const p = d.payload || {}, em = Date.parse(d.timestamp || '') || antes, desde = antes;
    antes = em;
    // o fim da resposta e o tempo que ela levou, como na linha do ao vivo
    if (d.type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) { msgs.push({ role: 'fim', ts: em, em, levou: Number(p.duration_ms) || undefined, parou: p.type === 'turn_aborted' }); return; }
    if (p.type === 'token_count' && p.info && p.info.last_token_usage) contexto = { role: 'contexto', em, total: p.info.last_token_usage.total_tokens || 0, janela: p.info.model_context_window || 0 };
    if (d.type !== 'response_item') return;
    if (p.type === 'reasoning') {
      const texto = (p.summary || []).map(x => x && x.text || '').filter(Boolean).join('\n\n');
      if (texto) msgs.push({ role: 'think', em, ms: Math.max(0, em - desde), texto });
      return;
    }
    if (p.type === 'message') {
      if (p.role === 'developer' || p.role === 'system') return;
      const t = tiraBlocos((p.content || []).map(c => c.text || '').join('\n'));
      const attachments = (p.content || []).filter(c => ['input_image', 'image'].includes(c.type)).map(c => ({ url: c.image_url || c.url || '', nome: 'Imagem anexada' }));
      if (!t && !attachments.length) return;
      if (t && (ehTecnico(t) || t.includes('<workspace_roots>'))) return;
      msgs.push({ role: p.role === 'user' ? 'user' : 'bot', text: p.role === 'user' ? (semContexto(t) || t) : t, attachments, anexos: attachments, ts: d.timestamp, em });
    } else if (['function_call', 'local_shell_call', 'custom_tool_call'].includes(p.type)) {
      let arg = '';
      const raw = p.input !== undefined ? p.input : p.arguments;
      try {
        const a = typeof raw === 'string' ? JSON.parse(raw) : (p.action || raw || {});
        arg = a.command ? (Array.isArray(a.command) ? a.command.join(' ') : a.command) : a.cmd || (typeof raw === 'string' ? raw : JSON.stringify(a));
      } catch { arg = String(raw || ''); }
      const msg = { role: 'tool', name: p.name === 'shell' || p.type === 'local_shell_call' ? 'Terminal' : (p.name || 'Ferramenta'), arg, id: p.call_id || p.id, em, de: em, ate: em };
      msgs.push(msg); if (msg.id) calls.set(msg.id, msg);
    } else if (['function_call_output', 'custom_tool_call_output', 'local_shell_call_output'].includes(p.type)) {
      const call = calls.get(p.call_id || p.id);
      const output = typeof p.output === 'string' ? p.output : shortJson(p.output);
      if (call) { call.output = output; call.ate = em; }
      else msgs.push({ role: 'tool', name: p.name || 'Resultado de ferramenta', arg: '', output });
    } else if (p.type === 'image_generation_call') {
      msgs.push({ role: 'image', kind: 'generated-image', ...codexProtocol.imageData({ ...p, savedPath: p.saved_path || p.savedPath }) });
    } else {
      const msg = codexProtocol.historyItem(p);
      if (msg) msgs.push(msg);
    }
  });
  if (contexto && contexto.total) msgs.push(contexto);
  const sid = (path.basename(file).match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/) || [])[1];
  return cortarHistorico(historicoClaude.comCaderno(msgs, sid ? caderno.ler(sid) : []).map(({ em, ...m }) => m), maxFalas || 600, maxTools);
}

function codexHistoryMessages(items) {
  const messages = items.map(item => codexProtocol.historyItem(item)).filter(Boolean);
  return messages.filter(message => {
    if (message.role !== 'user') return true;
    if (!message.text) return !!(message.attachments && message.attachments.length);
    message.text = tiraBlocos(message.text);
    if (ehTecnico(message.text) || message.text.includes('<workspace_roots>')) return false;
    message.text = semContexto(message.text) || message.text;
    return true;
  });
}
async function codexOfficialHistory(id, destino) {
  await codexStart(destino);
  let readError;
  try {
    const result = await codexReq(destino, 'thread/read', { threadId: id, includeTurns: true }, 12000);
    const thread = result && result.thread;
    if (thread && Array.isArray(thread.turns) && thread.turns.length && thread.turns.every(turn => !turn.itemsView || turn.itemsView === 'full')) {
      return codexHistoryMessages(thread.turns.flatMap(turn => turn.items || []));
    }
  } catch (e) { readError = e; }
  // Conversas novas podem usar histórico paginado. O servidor é a fonte de
  // verdade, inclusive quando o arquivo não existe no disco do Mac (VPS).
  const items = [];
  let cursor = null;
  const seen = new Set();
  for (let page = 0; page < 100; page++) {
    let response;
    try { response = await codexReq(destino, 'thread/items/list', { threadId: id, limit: 100, sortDirection: 'desc', ...(cursor ? { cursor } : {}) }, 12000); }
    catch (error) { if (!items.length) throw readError || error; break; }
    const data = response && response.data || [];
    items.push(...data.map(entry => entry.item || entry));
    if (!response.nextCursor || seen.has(response.nextCursor)) break;
    cursor = response.nextCursor; seen.add(cursor);
  }
  return codexHistoryMessages(items.reverse());
}

/* Conversa do DeepSeek/MiMo/Muse mora na mesma pasta do Claude Code (~/.claude/projects). Quem diz de
   qual IA ela é: este arquivo, gravado quando o motor anuncia o número da conversa. */
const PROV_CONVERSAS = () => path.join(HOME, '.cockpit', 'provedores-conversas.json');
let provConversasCache = null;
function provConversas() {
  if (provConversasCache) return provConversasCache;
  try { provConversasCache = JSON.parse(fs.readFileSync(PROV_CONVERSAS(), 'utf8')) || {}; } catch { provConversasCache = {}; }
  return provConversasCache;
}
function lembrarProvedorDaConversa(id, provedor) {
  if (!id || !provedor) return;
  const mapa = provConversas();
  if (mapa[id] === provedor) return;
  mapa[id] = provedor;
  try { gravarSeguro(PROV_CONVERSAS(), JSON.stringify(mapa)); } catch {}
}
function rotularProvedores(lista) {
  const mapa = provConversas();
  if (!Array.isArray(lista) || !Object.keys(mapa).length) return lista;
  return lista.map((s) => (s && s.engine === 'claude' && mapa[s.id] && ehProvedor(mapa[s.id]) ? { ...s, engine: mapa[s.id] } : s));
}
handle('sessions:claude', (_e, incluirRobos) => rotularProvedores(claudeSessions(5000, incluirRobos)));
const CODEX_SESS = path.join(HOME, '.codex/sessions');
const ORIGENS_DE_GENTE = ['cockpit', 'codex-tui', 'codex_tui', 'codex_vscode', 'codex-vscode', 'codex_app', 'codex-app', 'vscode'];

const TECNICO = /<recommended_plugins>|<environment_context>|<user_instructions>|<system-reminder>|<available_tools>|<plugins>|<task-notification>|<command-name>|<local-command-stdout>|<bash-input>|<function_results>|^Caveat:|^\[Request interrupted|^\[Image: original|^<[a-z_-]+>/i;
const ehTecnico = (t) => !t || TECNICO.test(t.trim().slice(0, 400));

/* O que o Claude Code injeta na conversa NAO e fala do usuário, mas fica gravado no mesmo lugar
   e com o mesmo "role: user". Antes so era barrado o que comecava com a tag — o que vinha
   colado DEPOIS da fala dele (lembrete de sistema, contexto de hook, aviso de tarefa que
   terminou) passava batido e reaparecia na tela ao reabrir o app, misturado com a conversa.
   Aqui esses pedacos saem do texto onde quer que estejam; se nao sobrar nada, a mensagem some. */
const BLOCOS_TECNICOS = [
  'system-reminder', 'task-notification', 'command-name', 'command-message', 'command-args',
  'local-command-stdout', 'local-command-stderr', 'bash-input', 'bash-stdout', 'bash-stderr',
  'user-prompt-submit-hook', 'function_results', 'recommended_plugins', 'environment_context',
  'user_instructions', 'available_tools', 'plugins', 'workspace_roots', 'EXTREMELY_IMPORTANT',
  'ide_selection', 'ide_opened_file', 'ide_diagnostics',
];
function tiraBlocos(t) {
  let s = String(t || '');
  for (const tag of BLOCOS_TECNICOS) {
    s = s.replace(new RegExp('<' + tag + '>[\\s\\S]*?<\\/' + tag + '>', 'gi'), '');
    // bloco aberto e nunca fechado (arquivo cortado no meio): corta dali ate o fim
    s = s.replace(new RegExp('<' + tag + '>[\\s\\S]*$', 'i'), '');
  }
  // contexto que o harness cola sem tag nenhuma, sempre no fim da mensagem
  s = s.replace(/(^|\n)[^\n]{0,80}hook additional context:[\s\S]*$/i, '');
  s = s.replace(/^\[Image: original[^\]]*\]$/gim, '');
  s = s.replace(/^\[Request interrupted[^\]]*\]$/gim, '');
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

function semContexto(t) {
  if (!t) return t;
  t = lousaMotor.semLousa(t);
  const i = t.indexOf('Agora, o novo pedido:');
  if (i >= 0) return t.slice(i + 'Agora, o novo pedido:'.length).trim();
  const j = t.indexOf('Arquivos que anexei');
  if (j > 0) return t.slice(0, j).trim();
  return t;
}
const limparTitulo = (t) => (semContexto(t) || '').slice(0, 90);
/* Os arquivos que ele anexa vão escritos no fim da fala (montarEnvio, na tela). Reabrindo a conversa eles voltam
   como ficha, igual na hora do envio: antes a foto sumia, e print sem texto virava o caminho cru no balão. */
function falaComAnexos(t, ts) {
  t = lousaMotor.semLousa(t);
  const pedido = t.indexOf('Agora, o novo pedido:'), s = pedido >= 0 ? t.slice(pedido + 'Agora, o novo pedido:'.length) : t;
  const i = s.search(/(?:^|\n)Arquivos (?:que anexei|anexados pelo usuário)[^\n]*:\r?\n\s*- /);
  const vistos = new Set(), anexos = [];
  for (const l of i < 0 ? [] : s.slice(i).split('\n')) {
    const c = (/^\s*- ((?:\/|[a-z]:[\\/]).*\S)/i.exec(l) || [])[1];
    if (!c || vistos.has(barraReta(c))) continue;
    const nome = barraReta(c).split('/').pop();
    vistos.add(barraReta(c)); anexos.push({ path: c, nome, ext: path.extname(nome).slice(1).toLowerCase() });
  }
  return { role: 'user', text: anexos.length ? s.slice(0, i).trim() : semContexto(t) || t, ...(anexos.length ? { attachments: anexos, anexos } : {}), ts };
}

/* 26/09 (ele perguntou "por que fica dessa forma?"): quando a conversa enche, o Claude Code resume
   tudo num texto em inglês ("This session is being continued from a previous conversation...") e
   grava esse resumo como se fosse fala dele (isCompactSummary). Na tela virava um balão "Você"
   gigante, e o texto chegou a ir de novo junto com a pergunta seguinte. Agora o resumo vira a faixa
   "Conversa resumida"; e, se ele veio colado na frente de uma fala, sobra só a fala. */
const RESUMO_DA_SESSAO = /^This session is being continued from a previous conversation/;
const FIM_DO_RESUMO = 'Pick up the last task as if the break never happened.';
function semResumoDaSessao(t) {
  const s = String(t || '');
  if (!RESUMO_DA_SESSAO.test(s.trim())) return s;
  const i = s.indexOf(FIM_DO_RESUMO);
  return i >= 0 ? s.slice(i + FIM_DO_RESUMO.length).trim() : '';
}

function fichaCodex(it) {
  const ind = lerIndice();
  const salvo = ind[it.f];
  if (salvo && salvo.mtime === it.mtime && salvo.size === it.size && salvo.v === 2 && salvo.ultima !== undefined) return salvo;

  let head = headRead(it.f, 96 * 1024);
  let id = '', cwd = '', origem = '', title = '', doAssistente = '', sub = false;
  const varrer = (texto) => {
  for (const linha of texto.split('\n')) {
    if (!linha.startsWith('{')) continue;
    let d; try { d = JSON.parse(linha); } catch { continue; }
    if (d.type === 'session_meta') {
      const p2 = d.payload || {};
      id = p2.id || p2.session_id || '';
      cwd = p2.cwd || '';
      origem = p2.originator || p2.source || '';
      // ajudante (subagente) que o Codex abre sozinho: nao e conversa dele, nao entra na lista
      sub = p2.thread_source === 'subagent' || !!(p2.source && typeof p2.source === 'object' && p2.source.subagent);
      continue;
    }
    if (!title && d.type === 'response_item') {
      const p2 = d.payload || {};
      if (p2.type === 'message') {
        const t = (p2.content || []).map(c => c.text || '').join(' ').trim();
        if (p2.role === 'user' && t && !ehTecnico(t)) title = limparTitulo(t).slice(0, 90);
        else if (p2.role === 'assistant' && t && !doAssistente) doAssistente = t.slice(0, 90);
      }
    }
    if (title && id) return true;
  }
  return false;
  };
  if (!varrer(head) && it.size > 96 * 1024) varrer(fs.readFileSync(it.f, 'utf8'));   // arquivo grande: le tudo
  if (!title) title = doAssistente;                       // ao menos a primeira resposta
  if (!title) title = 'Conversa de ' + new Date(it.mtime).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const ficha = { mtime: it.mtime, size: it.size, title, cwd, entrada: origem, sid: id, sub, v: 2, ultima: horaDaUltimaFala(it.f, it.mtime) };
  ind[it.f] = ficha;
  return ficha;
}

function codexSessions(incluirRobos, nomesDoApp) {
  const achados = [];
  varrerConversas(CODEX_SESS, achados, 0);
  achados.sort((a, b) => b.mtime - a.mtime);
  const meus = lerNomes();
  const out = [];
  let lidos = 0;
  for (const it of achados) {
    const fi = fichaCodex(it);
    lidos++;
    if (!incluirRobos && fi.entrada && !ORIGENS_DE_GENTE.includes(fi.entrada)) continue;
    if (!incluirRobos && fi.sub) continue;
    if (!incluirRobos && PASTA_DE_ROBO.test(fi.cwd || '')) continue;
    const id = fi.sid || it.id;
    const title = meus[id] || (nomesDoApp && nomesDoApp[id]) || fi.title;
    if (!title) continue;
    out.push({ engine: 'codex', id, title: title.slice(0, 120), cwd: fi.cwd || HOME, when: fi.ultima || it.mtime, file: it.f, entrada: fi.entrada });
  }
  if (lidos) gravarIndice();
  out.sort((a, b) => b.when - a.when);
  return pastasDasConversas(out);
}

handle('sessions:codex', async (_e, incluirRobos) => {
  // nomes que o proprio Codex guarda (renomeadas por lá)
  const nomesDoApp = {};
  try {
    await codexStart();
    const r = await codexReq('local', 'thread/list', { pageSize: 500 });
    for (const t of ((r && (r.data || r.threads)) || [])) if (t.name) nomesDoApp[t.id] = t.name;
  } catch {}
  try { return codexSessions(incluirRobos, nomesDoApp); }
  catch (e) { return { error: e.message }; }
});

handle('sessions:titulo', (_e, { engine, file, id }) => {
  try {
    if (engine !== 'claude') return '';
    // nome dado por ele ou pelo nome curto ganha do titulo que o Claude inventa
    const meu = id && lerNomes()[id]; if (meu) return meu;
    let f = file;
    if ((!f || !fs.existsSync(f)) && id) {
      const achados = [];
      varrerConversas(CLAUDE_PROJ, achados, 0);
      const it = achados.find(a => a.id === id);
      if (it) f = it.f;
    }
    if (!f || !fs.existsSync(f)) return '';
    const tail = tailRead(f, 96 * 1024);
    const m = [...tail.matchAll(/"aiTitle":"((?:[^"\\]|\\.)*)"/g)];
    if (!m.length) return '';
    try { return JSON.parse('"' + m[m.length - 1][1] + '"'); } catch { return m[m.length - 1][1]; }
  } catch { return ''; }
});

/* Acha o arquivo de uma conversa do Claude pelo id.
   Primeiro tenta a pasta da aba, que e o caso normal. Se nao achar, varre TODAS as pastas de
   projeto: a conversa pode ter comecado com o chat apontando para outra pasta (a home, por
   exemplo) e so depois a aba ter mudado de pasta. Sem esta segunda tentativa, a conversa
   existia inteira no disco e o chat voltava vazio. Medido: varrer as 162 pastas leva 0,3 ms. */
function acharConversaClaude(id, cwd) {
  if (!id) return '';
  try {
    const perto = path.join(CLAUDE_PROJ, encodeCwd(cwd || HOME), id + '.jsonl');
    if (fs.existsSync(perto)) return perto;
  } catch {}
  try {
    for (const pasta of fs.readdirSync(CLAUDE_PROJ)) {
      const f = path.join(CLAUDE_PROJ, pasta, id + '.jsonl');
      if (fs.existsSync(f)) return f;
    }
  } catch {}
  return '';
}

/* ---- tempo total de trabalho de uma conversa (26/09, pedido dele) ----
   A soma do tempo em que a IA esteve de fato trabalhando, lida do próprio arquivo da conversa:
   de cada fala dele até o último registro antes da fala seguinte. Só contam os intervalos
   curtos entre um registro e o próximo (< 10 min): parada longa no meio (esperando ele aprovar,
   o Mac dormindo) não é trabalho. Fala dele zera o relógio (o tempo entre a resposta e a próxima
   pergunta é dele, não da IA). Claude e Codex têm o carimbo de hora em cada linha; nos outros
   motores o app soma só o tempo ao vivo. Guardado por arquivo+tamanho: reabrir não relê. */
const TEMPO_PAUSA_MAX = 10 * 60 * 1000;
const tempoCache = new Map();
function falaDeGenteClaude(o) {
  if (!o || o.type !== 'user' || o.isMeta || o.isSidechain) return false;
  const c = o.message && o.message.content;
  if (typeof c === 'string') return !!c.trim() && !/^<(command-|local-command)/.test(c.trim());
  return Array.isArray(c) && c.some(x => x && x.type === 'text' && String(x.text || '').trim()) && !c.some(x => x && x.type === 'tool_result');
}
async function tempoDeTrabalho(engine, file) {
  let st; try { st = fs.statSync(file); } catch { return 0; }
  const chave = engine + '|' + file;
  const c = tempoCache.get(chave);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.total;
  let total = 0, ultimo = 0, emTurno = false;
  const lido = await varrerLinhasSessao(file, (linha) => {
    if (!linha || linha.indexOf('"timestamp"') < 0) return;
    let o; try { o = JSON.parse(linha); } catch { return; }
    const ts = Date.parse(o.timestamp || '');
    if (!ts) return;
    // Codex: cada resposta vem marcada (task_started … task_complete); Claude: a fala dele abre
    const tipoCodex = engine === 'codex' && o.type === 'event_msg' && o.payload ? o.payload.type : '';
    const deGente = engine === 'codex' ? (tipoCodex === 'task_started' || tipoCodex === 'user_message') : falaDeGenteClaude(o);
    if (deGente) { if (!(emTurno && tipoCodex === 'user_message')) ultimo = ts; emTurno = true; return; }
    if (!emTurno) return;
    const passo = ts - ultimo;
    if (passo > 0 && passo < TEMPO_PAUSA_MAX) total += passo;
    if (passo > 0) ultimo = ts;
    if (tipoCodex === 'task_complete' || tipoCodex === 'turn_aborted') emTurno = false;
  });
  if (!lido) return 0;
  if (tempoCache.size >= 256) tempoCache.delete(tempoCache.keys().next().value);
  tempoCache.set(chave, { size: st.size, mtime: st.mtimeMs, total });
  return total;
}
handle('sessions:tempo', async (_e, { engine, file, id, cwd } = {}) => {
  if (!['claude', 'codex'].includes(engine) || ehRemoto(cwd)) return 0;
  let alvo = file && fs.existsSync(file) ? file : '';
  if (!alvo && engine === 'claude') alvo = acharConversaClaude(id, cwd) || '';
  if (!alvo && engine === 'codex' && id) { try { const s = codexSessions(true, {}).find(x => x.id === id); if (s) alvo = s.file; } catch {} }
  return alvo ? tempoDeTrabalho(engine, alvo) : 0;
});

handle('sessions:history', async (_e, { engine, file, id, cwd }) => {
  let alvo = file && fs.existsSync(file) ? file : '';
  /* a 1a fala depois de uma troca de IA leva o contexto colado pelo app ("Estou continuando uma
     conversa... Agora, o novo pedido:"). O Claude, o Codex e o ACP ja tiravam; o Gemini
     mostrava a meia pagina de contexto na bolha dele ao reabrir a conversa. */
  if (engine === 'gemini') {
    return cortarHistorico(cli.historico(alvo)
      .map((m) => (m.role === 'user' && m.text ? { ...m, text: semContexto(m.text) || m.text } : m)), 600, 250);
  }
  /* leva 12.5 — o ACP: o corte é o mesmo dos outros dois motores (600 falas / 250 passos),
     e NÃO o corte de 60 do acp.js, que é o default de quem chama sem dizer nada. Com 60 a
     conversa voltava só com o fim, que é exatamente o bug que a leva do histórico consertou.
     Se o arquivo veio de outra máquina (caminho de lá), o id acha o arquivo daqui. */
  if (motorAcp(engine)) {
    try {
      const f = alvo || acp.arquivoDe(id);
      if (!f || !fs.existsSync(f)) return [];
      // mesma limpeza que o Claude faz: o balão da sua fala não repete o aviso de contexto
      const msgs = acp.historico(id, f, 5000)
        .map((m) => (m.role === 'user' ? { ...m, text: semContexto(m.text) || m.text } : m));
      return cortarHistorico(msgs, 600, 250);
    } catch { return []; }
  }
  if (engine === 'claude') {
    if (!alvo) alvo = acharConversaClaude(id, cwd);
    if (!alvo) return [];
    const sid = path.basename(alvo, '.jsonl'), vivo = [...claudePanes.values()].some(st => st.sessionId === sid && (st.rodando || st.ajudantes));
    return claudeHistory(alvo, 600, 250, vivo);
  }
  // R2-009: se ja sabemos o ARQUIVO clicado (alvo), ele manda — o app-server responde pelo
  // id da thread, que pode ser o mesmo em mais de uma conversa (arquivos diferentes). Buscar
  // pelo id primeiro trazia o estado errado quando duas linhas da lista compartilham id.
  if (alvo) return codexHistory(alvo, 600, 250);
  if (id) {
    try {
      const messages = await codexOfficialHistory(id, destinoDoCwd(cwd));
      if (messages.length) return cortarHistorico(messages, 600, 250);
    } catch (e) { anota('histórico oficial indisponível, usando arquivo local:', e.message); }
    try { const session = codexSessions(true, {}).find(x => x.id === id); if (session) alvo = session.file; } catch {}
  }
  return alvo ? codexHistory(alvo, 600, 250) : [];
});

// a conversa vem pelo número dela, e os passos também: a tela nunca diz qual arquivo ler
handle('sessions:passos', async (_e, { id, cwd, ids, prints } = {}) => {
  const sid = String(id || ''), pedidos = (Array.isArray(ids) ? ids : []).filter(x => typeof x === 'string').slice(0, 5000);
  if (!/^[\w-]+$/.test(sid) || !pedidos.length) return [];
  const alvo = [...passosNoDisco.keys()].find(f => path.basename(f, '.jsonl') === sid && fs.existsSync(f)) || acharConversaClaude(sid, cwd);
  return alvo ? passosDaConversa(alvo, pedidos, !!prints) : [];
});
handle('registro:anotar', (_e, o) => {
  if (!o || typeof o !== 'object') return false;
  const st = claudePanes.get(o.paneId);
  return caderno.anotar((st && st.sessionId) || o.sessao, o);
});

/* ============ conversas do Claude que rodaram DENTRO da VPS ============
   Elas gravam o .jsonl LA, nao aqui: nao adianta olhar o disco do Mac. Um comando so traz
   tudo (caminho + data + tamanho + a cabeca e a cauda de cada conversa recente, em base64),
   pra nao abrir uma conexao SSH por arquivo. */

/* o mesmo que a fichaConversa le do arquivo, mas a partir do texto que veio do servidor */
function fichaDoTexto(head, tail) {
  const em = head.match(/"entrypoint":"([^"]*)"/);
  const entrada = em ? em[1] : '';
  let title = '';
  const tm = [...tail.matchAll(/"aiTitle":"((?:[^"\\]|\\.)*)"/g)];
  if (tm.length) { try { title = JSON.parse('"' + tm[tm.length - 1][1] + '"'); } catch { title = tm[tm.length - 1][1]; } }
  let cwd = '';
  const cm = head.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
  if (cm) { try { cwd = JSON.parse('"' + cm[1] + '"'); } catch { cwd = cm[1]; } }
  if (!title) {
    for (const linha of head.split('\n')) {
      if (!linha.includes('"type":"user"')) continue;
      try {
        const d = JSON.parse(linha);
        if (d.isMeta || d.isCompactSummary) continue;
        const c = d.message && d.message.content;
        const bruto = typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && x.text) || '').join(' ') : '';
        const t = semResumoDaSessao(tiraBlocos(bruto));
        if (t && !ehTecnico(t)) { title = limparTitulo(t).slice(0, 90); break; }
      } catch {}
    }
  }
  return { title, cwd, entrada };
}

async function claudeSessionsRemoto(incluirRobos) {
  const r = partesRemoto('vps:/');
  if (!r) return { error: 'servidor desconhecido' };
  const script = "cd ~/.claude/projects 2>/dev/null || exit 0; "
    + "find . -name '*.jsonl' -not -path '*/subagents/*' -not -path '*/workflows/*' "
    + "-printf '%T@ %s %p\\n' 2>/dev/null | sort -rn | head -80 "
    + "| while IFS=' ' read -r mtime tam arq; do "
    + "tb=$(tail -c 65536 \"$arq\" 2>/dev/null | base64 -w0); "
    + "hb=$(head -c 65536 \"$arq\" 2>/dev/null | base64 -w0); "
    + "printf '%s|~|%s|~|%s|~|%s|~|%s\\n' \"$arq\" \"$mtime\" \"$tam\" \"$tb\" \"$hb\"; done; exit 0";
  const rr = await noServidorSsh(r, script, 30000);
  if (rr.error) return { error: rr.error };
  // mesmo cuidado da arvore: erro sem uma palavra viraria "nenhuma conversa na VPS"
  if (rr.code !== 0 && !String(rr.out || '').trim()) {
    return { error: String(rr.errout || '').trim().slice(0, 300)
      || ('A VPS respondeu com erro (código ' + rr.code + ') ao procurar as conversas.') };
  }
  const nomesMeus = lerNomes();
  const out = [];
  for (const linha of String(rr.out || '').split('\n')) {
    if (!linha) continue;
    const partes = linha.split('|~|');
    if (partes.length < 5) continue;
    const [rel, mtimeStr, tamStr, tailB64, headB64] = partes;
    if ((Number(tamStr) || 0) < 300) continue;
    let tail = '', head = '';
    try { tail = Buffer.from(tailB64, 'base64').toString('utf8'); } catch {}
    try { head = Buffer.from(headB64, 'base64').toString('utf8'); } catch {}
    const fi = fichaDoTexto(head, tail);
    if (!incluirRobos && fi.entrada && !ENTRADAS_DE_GENTE.includes(fi.entrada)) continue;
    const id = (rel.split('/').pop() || rel).replace(/\.jsonl$/, '');
    const title = nomesMeus[id] || fi.title;
    if (!title) continue;
    /* O prefixo "vps:" e OBRIGATORIO. Sem ele o filtro de pasta da coluna lateral esvazia a
       lista (a pasta da VPS nao existe no Mac) E o clique abre uma aba LOCAL apontando para
       um caminho que nao existe aqui. */
    out.push({
      engine: 'claude', id, title, cwd: 'vps:' + (fi.cwd || '/'),
      when: Math.round((parseFloat(mtimeStr) || 0) * 1000), file: '', entrada: fi.entrada, remoto: true,
    });
  }
  out.sort((a, b) => b.when - a.when);
  return out;
}

/* O mesmo leitor, mas a partir do TEXTO que veio do servidor (la o arquivo nao existe no disco daqui): o conteudo
   dos passos vai junto, porque depois nao ha arquivo para ler. */
function claudeHistoryTexto(data, maxFalas, maxTools, conversa) {
  const dep = leitorDaConversa(''), L = historicoClaude.criarLeitor(dep);
  for (const line of String(data || '').split('\n')) {
    if (!line.startsWith('{')) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    L.linha(d, d);
  }
  const doPasso = (id) => { const o = L.onde.get(id) || {}; return historicoClaude.detalhe(id, o.u, o.r, dep) || { id, name: '', arg: '' }; };
  const msgs = historicoClaude.montar(historicoClaude.comCaderno(L.fechar(), conversa ? caderno.ler(conversa) : []), { inline: doPasso });
  for (const m of msgs) if (m.role === 'think' && m.tem) { const o = L.onde.get(m.id); m.texto = historicoClaude.pensamento(o.u, o.i); }
  return cortarHistorico(msgs, maxFalas || 600, maxTools);
}

/* A tela percorre a resposta com `for (const m of msgs)`: devolver {error} ali estoura um
   TypeError e o painel fica MUDO, sem nem dizer o que houve. Como item de lista com role
   'note', a frase aparece na conversa em vermelho (renderizarHistorico entende 'note'). */
const notaDeErro = (texto) => [{ role: 'note', text: texto, error: true }];

/* le o .jsonl de uma conversa que rodou na VPS: procura pelo id em ~/.claude/projects e traz o
   conteudo em base64, numa conexao so. Sem isto, clicar na conversa abria um chat vazio. */
async function claudeHistoryRemoto(id) {
  const r = partesRemoto('vps:/');
  if (!r) return notaDeErro('Não consegui trazer esta conversa: servidor desconhecido.');
  const seguro = String(id || '').replace(/[^\w-]/g, '');
  if (!seguro) return [];
  const script = 'f=$(find ~/.claude/projects -name ' + aspaSh(seguro + '.jsonl') + ' -print -quit 2>/dev/null); '
    + '[ -n "$f" ] && tail -c 6000000 "$f" | base64 -w0; exit 0';
  const rr = await noServidorSsh(r, script, 30000);
  if (rr.error) return notaDeErro('Não consegui trazer esta conversa da VPS: ' + rr.error);
  const b64 = String(rr.out || '').trim();
  // erro sem uma palavra viraria conversa vazia, como se ela nunca tivesse existido
  if (rr.code !== 0 && !b64) {
    return notaDeErro('A VPS respondeu com erro (código ' + rr.code + ') ao ler esta conversa. '
      + String(rr.errout || '').trim().slice(0, 200));
  }
  if (!b64) return [];   // nao esta mais la: isso e resposta, nao falha de conexao
  let texto = '';
  try { texto = Buffer.from(b64, 'base64').toString('utf8'); }
  catch { return notaDeErro('A resposta do servidor veio corrompida.'); }
  // o corte e o DAQUI (600 falas / 250 ferramentas), nao os 60 itens do fork de origem
  return claudeHistoryTexto(texto, 600, 250, seguro);
}

handle('sessions:claudeRemoto', (_e, incluirRobos) => claudeSessionsRemoto(incluirRobos));
handle('sessions:historyRemoto', (_e, o) => claudeHistoryRemoto(o && o.id));

/* ============ apagar conversa e ramificar de verdade (leva 8) ============ */

/* Trava obrigatoria: so e "arquivo de conversa" o .jsonl que mora DENTRO das pastas de sessao
   do Claude ou do Codex. Sem ela, um caminho qualquer guardado na ficha do painel iria para a
   Lixeira ao clicar em "Apagar conversa". */
function ehArquivoDeConversa(f) {
  try {
    const p = path.resolve(String(f || ''));
    const extras = [path.join(app.getPath('userData'), 'acp'), path.join(app.getPath('userData'), 'gemini'), path.join(HOME, '.gemini', 'tmp')];
    if (/\.jsonl?$/i.test(p) && extras.some(r => p.startsWith(path.resolve(r) + path.sep))) return true;
    if (!/\.jsonl$/i.test(p)) return false;
    const raizes = [CLAUDE_PROJ, CODEX_SESS].filter(Boolean).map((r) => path.resolve(r));
    return raizes.some((r) => p === r || p.startsWith(r + path.sep));
  } catch { return false; }
}

/* ipcMain.handle DIRETO, fora do mapa HANDLERS (R1): apagar e destrutivo, e o iPhone nao pode
   mandar arquivo do Mac para a Lixeira pelo Wi-Fi. Vai para a Lixeira, nunca unlink: da para
   voltar atras se ele mudar de ideia. */
ipcMain.handle('sessao:apagar', async (_e, dados) => {
  const { id, file, engine } = dados || {};
  try {
    let f = ehArquivoDeConversa(file) ? path.resolve(String(file)) : null;
    /* rede de seguranca so para o Claude: la o nome do arquivo E o numero da conversa. No Codex
       o id vem de dentro do arquivo (fi.sid), entao procurar pelo nome pegaria o arquivo errado
       — ali vale so o caminho que a lista mandou. */
    if ((!f || !fs.existsSync(f)) && id && engine === 'claude') {
      const achados = [];
      varrerConversas(CLAUDE_PROJ, achados, 0);
      const it = achados.find((a) => a.id === id);
      if (it && ehArquivoDeConversa(it.f)) f = it.f;
    }
    if (!f || !fs.existsSync(f)) return { error: 'Não achei o arquivo desta conversa.' };
    try { await shell.trashItem(f); }
    catch (e) { return { error: 'Não consegui mandar para a Lixeira: ' + String(e && e.message || e) }; }
    /* o indice de busca do local guarda o TEXTO de cada conversa. Sem tirar o carimbo daqui,
       a conversa apagada continuaria aparecendo na busca da coluna lateral. */
    try { const c = lerCarimbos(); if (c && c[f]) { delete c[f]; gravarCarimbosDepois(); } } catch {}
    if (id) caderno.apagar(id);
    // e o apelido que ele deu para ela
    try {
      const nomes = lerNomes();
      if (id && nomes[id]) { delete nomes[id]; if (nomes._origem) delete nomes._origem[id]; salvarNomes(nomes); }
    } catch {}
    // e a costura com as outras partes: ligacao apontando para arquivo na Lixeira so faria a
    // lista procurar uma parte que nao existe mais
    try { esquecerLigacoesDe(engine, id); } catch {}
    // o indice de titulos tambem aponta para o arquivo que acabou de sumir
    try { const ind2 = lerIndice(); if (ind2 && ind2[f]) { delete ind2[f]; gravarIndice(); } } catch {}
    return { ok: true };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

/* Ramificar de verdade. O Claude ramifica no PROPRIO start (--resume + --fork-session), entao
   nem passa por aqui; o Codex tem thread/fork nativo (conferido no binario 0.153.4). Entra por
   handle() de proposito: nao apaga nada, so CRIA uma conversa nova — e assim o iPhone, que roda
   o mesmo app.js, ramifica igual ao Mac. */
handle('sessao:fork', async (_e, dados) => {
  const { engine, id } = dados || {};
  try {
    if (!id) return { error: 'esta conversa ainda não tem número' };
    if (engine !== 'codex') return { error: 'Este motor não ramifica por aqui.' };
    await codexStart('local');
    const f = await codexReq('local', 'thread/fork', { threadId: id });
    const nid = f && (f.threadId || (f.thread && f.thread.id));
    return nid ? { id: nid } : { error: 'O Codex não devolveu a conversa nova.' };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

/* ======================= comandos e skills ======================= */
function readSkillDirs(dirs) {
  const out = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of names) {
      if (e.isDirectory()) {
        const f = path.join(d, e.name, 'SKILL.md');
        if (fs.existsSync(f)) out.push({ name: e.name, desc: skillDesc(f) });
      } else if (e.name.endsWith('.md')) {
        out.push({ name: e.name.replace(/\.md$/, ''), desc: skillDesc(path.join(d, e.name)) });
      }
    }
  }
  return out;
}
function skillDesc(file) {
  const head = headRead(file, 1600);
  const m = head.match(/^description:\s*(.+)$/m);
  if (m) return m[1].replace(/^["']|["']$/g, '').slice(0, 140);
  const t = head.split('\n').find(l => l.trim() && !l.startsWith('---') && !l.startsWith('name:'));
  return (t || '').replace(/^#+\s*/, '').slice(0, 140);
}

/* ---------- skills nativas do Codex (skills/list do app-server) ----------
   Quem sabe as skills de verdade no Codex e' o proprio app-server: ele resolve escopo
   (pessoal, projeto, plugin), respeita o que esta desligado e enxerga a PASTA do painel. A
   varredura de disco continua sendo a base — e' ela quem acha ~/.codex/prompts — e tambem a
   rede de seguranca quando a chamada nativa falha.

   Cache PROPRIO, por pasta e com validade: o skillCache de baixo e' eterno e por MOTOR. Isso
   serve para o Claude (as skills dele nao mudam com a pasta), mas aqui daria dois defeitos —
   a pasta do painel B veria a lista do painel A, e skill nova so' apareceria reabrindo o app. */
const skillsCodexCache = new Map();     // cwd -> { quando, lista }
const SKILL_CODEX_VALE = 60 * 1000;     // um minuto: skill nova aparece sem reabrir o app
const SKILL_CODEX_MAX = 12;             // uma chave por pasta aberta; a mais velha sai

// mesma leitura do protocolo, com os campos que o menu "/" usa
function normalizarSkillsNativas(resposta, cwd) {
  const entradas = resposta && Array.isArray(resposta.data) ? resposta.data : [];
  const querido = String(cwd || '').toLowerCase();
  const entrada = entradas.find((x) => String((x && x.cwd) || '').toLowerCase() === querido) || entradas[0];
  if (!entrada || !Array.isArray(entrada.skills)) return [];
  return entrada.skills.filter((s) => s && s.enabled !== false).map((s) => ({
    name: String(s.name || ''),
    desc: String((s.interface && s.interface.shortDescription) || s.shortDescription || s.description || '').slice(0, 240),
    displayName: String((s.interface && s.interface.displayName) || s.name || ''),
    path: String(s.path || ''),
    scope: String(s.scope || ''),
    source: 'native',
  })).filter((s) => s.name);
}

async function skillsNativasDoCodex(cwd) {
  // R7: painel da VPS roda o app-server DE LA. Perguntar as skills de "vps:/opt/..." ao Codex
  // do Mac devolveria a lista da pasta errada; melhor devolver nada e deixar so' o disco.
  if (!cwd || ehRemoto(cwd)) return null;
  const c = skillsCodexCache.get(cwd);
  if (c && Date.now() - c.quando < SKILL_CODEX_VALE) return c.lista;
  /* so' pergunta se o app-server JA esta de pe. Esperar o codexStart aqui segurava o menu "/"
     por ate' 45s na primeira abertura (30s do initialize + 15s da chamada) — o menu tem de
     abrir na hora, com o que houver, e as nativas entram na proxima abertura. */
  if (!conexaoCodex('local').proc) { codexStart('local').catch(() => {}); return null; }
  try {
    const r = await codexReq('local', 'skills/list', { cwds: [cwd] }, 6000);
    const lista = normalizarSkillsNativas(r, cwd);
    skillsCodexCache.delete(cwd);        // reinsere no fim: a mais velha a sair e' a menos usada
    skillsCodexCache.set(cwd, { quando: Date.now(), lista });
    if (skillsCodexCache.size > SKILL_CODEX_MAX) skillsCodexCache.delete(skillsCodexCache.keys().next().value);
    return lista;
  } catch { return null; }   // nao virou cache: na proxima abertura pergunta de novo
}

// a nativa vale mais que a do disco quando as duas tem o mesmo nome
function juntarSkills(nativas, disco) {
  const vistas = new Set(); const out = [];
  for (const lista of [nativas || [], disco || []]) {
    for (const s of lista) { if (!s || !s.name || vistas.has(s.name)) continue; vistas.add(s.name); out.push(s); }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// a varredura de disco de sempre, chamada pelo nome: assim a parte nova reaproveita o codigo
// antigo sem copiar nem mexer nele
const skillsDoDisco = (engine) => HANDLERS['skills:list'](null, engine);

// R1-010: guarda {quando, lista} em vez da lista crua, com a mesma validade (SKILL_CODEX_VALE)
// do cache de skills nativas do Codex — sem prazo, skill nova so aparecia reabrindo o app
let skillCache = { claude: null, codex: null };
handle('skills:list', (_e, engine) => {
  /* NOVO: o painel passou a mandar { engine, cwd }. A forma antiga — so' a string do motor —
     continua valendo, e e' a que o iPhone manda e a que a varredura de disco usa aqui embaixo. */
  if (engine && typeof engine === 'object') {
    const ped = engine;
    engine = ped.engine;
    // painel ACP: os comandos "/" são os que o agente DAQUELE painel anunciou, não skills de disco
    if (motorAcp(engine)) return acp.comandos(ped.paneId) || [];
    if (engine === 'codex') return skillsNativasDoCodex(ped.cwd).then((n) => juntarSkills(n, skillsDoDisco('codex')));
  }
  /* forma antiga (só a string do motor, que é a que o iPhone manda): sem o painel não dá para
     saber de qual agente são os comandos. Sem esta linha o ACP caía no "senão" lá embaixo e
     listava as skills do Codex, que ele não tem como usar. */
  if (motorAcp(engine)) return [];
  if (engine === 'gemini') return cli.comandos();
  const cacheAtual = skillCache[engine];
  if (cacheAtual && Date.now() - cacheAtual.quando < SKILL_CODEX_VALE) return cacheAtual.lista;
  let dirs;
  if (engine === 'claude') {
    dirs = [path.join(HOME, '.claude/skills'), path.join(HOME, '.claude/commands')];
    // skills que vem de plugins
    const pc = path.join(HOME, '.claude/plugins/cache');
    try {
      for (const owner of fs.readdirSync(pc)) {
        const od = path.join(pc, owner);
        for (const plug of fs.readdirSync(od)) {
          const pd = path.join(od, plug);
          for (const ver of fs.readdirSync(pd)) {
            const sd = path.join(pd, ver, 'skills');
            if (fs.existsSync(sd)) dirs.push(sd);
          }
        }
      }
    } catch {}
  } else {
    dirs = [path.join(HOME, '.codex/skills'), path.join(HOME, '.codex/prompts'), path.join(HOME, '.agents/skills')];
  }
  const seen = new Set(); const out = [];
  for (const s of readSkillDirs(dirs)) { if (seen.has(s.name)) continue; seen.add(s.name); out.push(s); }
  out.sort((a, b) => a.name.localeCompare(b.name));
  skillCache[engine] = { quando: Date.now(), lista: out };
  return out;
});

/* ---------- conectores (MCP) ---------- */
function rodar(bin, args, timeout, opcoes = {}) {
  return new Promise((res) => {
    let out = '', errout = '', acabou = false, t;
    let p;
    if (opcoes.controle && opcoes.controle.cancelado) { res({ err: new Error('Pedido cancelado.'), out, errout }); return; }
    try { p = spawnBin(bin, args, { env: opcoes.env || buildEnv(), ...(opcoes.cwd ? { cwd: opcoes.cwd } : {}), stdio: [opcoes.entrada !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: !EH_WIN }); }
    catch (err) { res({ err, out, errout }); return; }
    const saida = new StringDecoder('utf8'), erroSaida = new StringDecoder('utf8');
    const dados = (d) => { if (!acabou && out.length < 4 * 1024 * 1024) out += saida.write(d); };
    const erros = (d) => { if (!acabou && errout.length < 4 * 1024 * 1024) errout += erroSaida.write(d); };
    const fim = (err) => {
      if (acabou) return;
      acabou = true; clearTimeout(t);
      out += saida.end(); errout += erroSaida.end();
      p.stdout.removeListener('data', dados); p.stderr.removeListener('data', erros);
      res({ err, out, errout });
    };
    if (opcoes.controle) opcoes.controle.cancelar = () => {
      opcoes.controle.cancelado = true;
      if (acabou) return Promise.resolve();
      fim(new Error('Pedido cancelado.'));
      return matarGrupoExtra(p);
    };
    t = setTimeout(() => {
      const err = new Error('O comando excedeu o prazo de ' + (timeout || 60000) + ' ms.');
      err.code = 'ETIMEDOUT'; fim(err);
      // Mantém o ouvinte de error: uma falha tardia do filho não derruba o Electron.
      matarGrupoExtra(p);
    }, timeout || 60000);
    p.stdout.on('data', dados); p.stderr.on('data', erros);
    p.on('error', (e) => fim(e));
    p.on('close', (code) => fim(code === 0 ? null : new Error('saiu com código ' + code)));
    if (opcoes.entrada !== undefined) {
      p.stdin.on('error', (e) => { fim(e); matarGrupoExtra(p); });
      try { p.stdin.end(opcoes.entrada); } catch (e) { fim(e); matarGrupoExtra(p); }
    }
  });
}

/* ---------- GPT-6 Astra pela API, com trava de gasto ---------- */
const USO_ASTRA_PATH = () => path.join(app.getPath('userData'), 'openai-api-uso.json');
let usoAstraCache = null;
let chaveAstraCache = null;
let testeAstra = { estado: 'nao-testado', mensagem: 'Chave ainda não testada.', quando: 0 };

function mesAstra() { return new Date().toISOString().slice(0, 7); }
function lerUsoAstra() {
  if (usoAstraCache) return usoAstraCache;
  try { usoAstraCache = JSON.parse(fs.readFileSync(USO_ASTRA_PATH(), 'utf8')); } catch { usoAstraCache = {}; }
  usoAstraCache.version = 1;
  usoAstraCache.months = usoAstraCache.months || {};
  usoAstraCache.threads = usoAstraCache.threads || {};
  return usoAstraCache;
}
function gastoAstraMicros() {
  const d = lerUsoAstra();
  return Number((d.months[mesAstra()] || {}).usdMicros || 0);
}
function configAstra() {
  const c = loadConfig();
  const cap = Number(c.codexApiCapUsd);
  return {
    enabled: !!c.codexApiEnabled,
    capUsd: Number.isFinite(cap) && cap > 0 ? Math.min(10000, cap) : 10,
  };
}
async function lerChaveAstra() {
  if (process.platform !== 'darwin') return '';
  const r = await rodar('/usr/bin/security', ['find-generic-password', '-a', ASTRA_KEYCHAIN_ACCOUNT,
    '-s', ASTRA_KEYCHAIN_SERVICE, '-w'], 8000);
  return r.err ? '' : String(r.out || '').trim();
}
async function temChaveAstra(denovo) {
  if (denovo || chaveAstraCache === null) chaveAstraCache = !!(await lerChaveAstra());
  return chaveAstraCache;
}
async function guardarChaveAstra(chave) {
  if (process.platform !== 'darwin') return { error: 'A chave segura está disponível somente no Mac.' };
  const limpa = String(chave || '').trim();
  if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(limpa)) return { error: 'Essa chave não parece uma chave da OpenAI.' };
  const r = await rodar('/usr/bin/security', ['add-generic-password', '-U', '-a', ASTRA_KEYCHAIN_ACCOUNT,
    '-s', ASTRA_KEYCHAIN_SERVICE, '-w', limpa], 10000);
  if (r.err) return { error: 'Não consegui guardar a chave no Chaveiro do Mac.' };
  chaveAstraCache = true;
  testeAstra = { estado: 'nao-testado', mensagem: 'Chave guardada. Falta testar o acesso ao Astra.', quando: 0 };
  return { ok: true };
}
async function testarAstra() {
  const chave = await lerChaveAstra();
  if (!chave) {
    chaveAstraCache = false;
    testeAstra = { estado: 'sem-chave', mensagem: 'Nenhuma chave da OpenAI foi guardada.', quando: Date.now() };
    return testeAstra;
  }
  chaveAstraCache = true;
  try {
    // Consultar os dados do modelo não gera texto e não consome tokens pagos.
    const r = await fetch('https://api.openai.com/v1/models/' + ASTRA_API_MODEL, {
      headers: { Authorization: 'Bearer ' + chave },
    });
    if (r.ok) testeAstra = { estado: 'pronto', mensagem: 'A API desta chave já tem acesso ao Astra.', quando: Date.now() };
    else if (r.status === 401) testeAstra = { estado: 'erro', mensagem: 'A chave é inválida ou foi cancelada.', quando: Date.now() };
    else if (r.status === 403 || r.status === 404) testeAstra = { estado: 'aguardando', mensagem: 'A chave funciona, mas este projeto ainda não recebeu o Astra.', quando: Date.now() };
    else testeAstra = { estado: 'erro', mensagem: 'A OpenAI respondeu com erro ' + r.status + '.', quando: Date.now() };
  } catch {
    testeAstra = { estado: 'erro', mensagem: 'Não consegui falar com a OpenAI. Confira a internet.', quando: Date.now() };
  }
  return testeAstra;
}
async function estadoAstra() {
  const c = configAstra();
  const gasto = gastoAstraMicros() / 1000000;
  return {
    configured: await temChaveAstra(false), enabled: c.enabled, capUsd: c.capUsd,
    spentUsd: gasto, remainingUsd: Math.max(0, c.capUsd - gasto),
    testStatus: testeAstra.estado, testMessage: testeAstra.mensagem, testedAt: testeAstra.quando,
  };
}
async function validarUsoAstra() {
  if (process.platform !== 'darwin') throw new Error('O Astra por créditos está preparado somente no Mac.');
  const c = configAstra();
  if (!c.enabled) throw new Error('O uso por créditos está desligado nos Ajustes.');
  if (!(await temChaveAstra(false))) throw new Error('Guarde uma chave da OpenAI nos Ajustes antes de usar créditos.');
  if (gastoAstraMicros() >= Math.round(c.capUsd * 1000000)) {
    throw new Error('O limite mensal do Astra por créditos foi atingido. Aumente o teto nos Ajustes para continuar.');
  }
}
function custoAstraMicros(tokens) {
  const entrada = Math.max(0, Number(tokens.inputTokens || 0));
  const cache = Math.max(0, Number(tokens.cachedInputTokens || 0));
  const cacheGravado = Math.max(0, Number(tokens.cacheWriteInputTokens || 0));
  const normal = Math.max(0, entrada - cache - cacheGravado);
  const saida = Math.max(0, Number(tokens.outputTokens || 0));
  // Preços oficiais em dólares por milhão. O resultado abaixo já fica em milionésimos de dólar.
  return Math.max(0, Math.round(normal * 10 + cache * 1 + cacheGravado * 12.5 + saida * 50));
}
function registrarUsoAstra(threadId, tokens) {
  const d = lerUsoAstra();
  const id = String(threadId || 'sem-id');
  const total = custoAstraMicros(tokens);
  const anterior = Number((d.threads[id] || {}).usdMicros || 0);
  const delta = Math.max(0, total - anterior);
  d.threads[id] = { usdMicros: Math.max(anterior, total), updatedAt: Date.now() };
  const mes = mesAstra();
  const m = d.months[mes] || { usdMicros: 0 };
  m.usdMicros = Number(m.usdMicros || 0) + delta;
  d.months[mes] = m;
  if (delta) gravarSeguro(USO_ASTRA_PATH(), JSON.stringify(d, null, 2));
  const c = configAstra();
  const gasto = m.usdMicros / 1000000;
  return { spentUsd: gasto, capUsd: c.capUsd, remainingUsd: Math.max(0, c.capUsd - gasto) };
}
/* ---------- terminal embutido: roda no app, sem abrir o Terminal do sistema ----------
   Dá um terminal de verdade (pty) ao comando, assim as telinhas interativas
   (login, colar codigo) funcionam dentro do Cockpit. No Mac quem faz isso é o
   ptybridge.py; no Windows é o ConPTY. Quem escolhe é o plataforma.js.        */
const terms = new Map();
const PTY_BRIDGE = app.isPackaged
  ? path.join(process.resourcesPath, 'ptybridge.py')
  : path.join(__dirname, 'ptybridge.py');

function termEnviar(id, kind, data) {
  enviarAoDono(id, 'term:event', { id, kind, ...data }); avisarWeb('term:event', { id, kind, ...data });
}

function termRodar({ id, linha, cols, rows }) {
  if (!id || !linha) return { error: 'faltou o comando' };
  termMatar(id);
  const c = Math.max(40, Math.min(400, Number(cols) || 100));
  const r = Math.max(10, Math.min(200, Number(rows) || 30));
  let p;
  try {
    p = abrirPty({
      linha, cols: c, rows: r, cwd: HOME, ptyBridge: PTY_BRIDGE,
      env: { ...buildEnv(), TERM: 'xterm-256color', COLUMNS: String(c), LINES: String(r) },
    });
  } catch (e) { return { error: e.message }; }
  terms.set(id, p);
  p.onData((d) => { if (terms.get(id) === p) termEnviar(id, 'data', { data: d }); });
  p.onErro((e) => { if (terms.get(id) === p) termEnviar(id, 'data', { data: '\r\n[erro: ' + e.message + ']\r\n' }); });
  p.onFim((code) => { if (terms.get(id) !== p) return; terms.delete(id); termEnviar(id, 'exit', { code }); });
  return { ok: true };
}

function termMatar(id) {
  const p = terms.get(id);
  if (!p) return { ok: true };
  terms.delete(id);
  p.matar();
  return { ok: true };
}

handle('term:run', (_e, o) => termRodar(o || {}));
handle('term:input', (_e, { id, data }) => {
  const p = terms.get(id);
  if (!p) return { error: 'esse terminal já fechou' };
  try { p.escrever(data); } catch (e) { return { error: e.message }; }
  return { ok: true };
});
handle('term:resize', (_e, { id, cols, rows }) => {
  const p = terms.get(id);
  if (!p) return { ok: true };
  p.redimensionar(Math.round(cols), Math.round(rows));
  return { ok: true };
});
handle('term:kill', (_e, { id }) => termMatar(id));

// R3-009: este before-quit rodava ANTES do de shutdown() (registrado mais abaixo) e ja
// esvaziava `terms` sem esperar nada — o laco de terminais dentro de shutdown() achava o
// mapa vazio e o Promise.all nunca chegava a esperar o pty morrer de verdade. Removido:
// shutdown() agora mata e espera os terminais sozinho (ver mais abaixo).

function alvoDoTransporte(t) {
  if (!t) return '';
  if (t.url) return t.url;
  const c = t.command;
  if (Array.isArray(c)) return c.join(' ');
  if (typeof c === 'string') return c + (Array.isArray(t.args) ? ' ' + t.args.join(' ') : '');
  return t.type || '';
}

// a janela de conectores trabalha na conta EM USO, a mesma dos chats (antes ia sempre na principal)
function g6EnvDosConectores() {
  const ca = contasClaude.contaAtiva();
  contasClaude.juntarConectores();
  if (ca.dir) contasClaude.prepararDir(ca);
  return contasClaude.envDaConta(ca, buildEnv());
}
handle('mcp:list', async (_e, engine) => {
  // resposta honesta: o Cockpit não configura os conectores de um agente que ele só conversa
  if (motorAcp(engine) || engine === 'gemini') return { error: 'Os conectores do agente ACP se configuram no próprio agente, pelo terminal dele (ex.: "gemini mcp").' };
  if (engine === 'codex') {
    const r = await rodar('codex', ['mcp', 'list', '--json'], 45000);
    try {
      const arr = JSON.parse(r.out);
      return arr.map(m => ({
        nome: m.name,
        alvo: alvoDoTransporte(m.transport),
        ligado: m.enabled !== false,
        precisaEntrar: m.auth_status === 'not_logged_in' && (m.transport || {}).type !== 'stdio',
        status: m.auth_status === 'logged_in' ? 'conectado'
          : m.auth_status === 'not_logged_in' ? 'precisa entrar' : (m.disabled_reason || 'ok'),
      }));
    } catch (e) { return { error: 'não consegui ler a lista do Codex: ' + String(e.message).slice(0, 160) }; }
  }
  const r = await rodar(CLAUDE_BIN, ['mcp', 'list'], 90000, { env: g6EnvDosConectores() });
  const linhas = (r.out + '\n' + r.errout).split('\n').map(l => l.trim()).filter(Boolean);
  const out = [];
  for (const l of linhas) {
    /* o alvo tem espaço quando é comando ("uv run --script x", "npx pacote") ou "(HTTP)": o \S+ de
       antes só casava URL pura e a lista inteira sumia, sobrando 1 conector. O estado sempre vem
       depois de " - " e começa com o sinal (✔ ✘ ! ⏸). */
    const m = l.match(/^(.+?):\s+(.+?)\s+-\s+([✔✘✗!⏸].*)$/);
    if (!m) continue;
    const st = m[3];
    const falhou = /Failed/i.test(st);
    out.push({
      nome: m[1], alvo: m[2].replace(/([?&]secret=)[^&\s]+/g, '$1…'),
      ligado: !falhou,
      precisaEntrar: /authentication|auth/i.test(st),
      status: /Connected/i.test(st) ? 'conectado' : /authentication/i.test(st) ? 'precisa entrar' : falhou ? 'não conectou' : st.replace(/[✔✘✗!⏸]/g, '').trim(),
    });
  }
  return out;
});

handle('mcp:acao', async (_e, { engine, acao, nome, url, comando }) => {
  // R1-045: diferente dos outros canais sensiveis deste arquivo, faltava a trava de origem.
  // Adicionar conector por COMANDO local roda um executavel qualquer no Mac com acesso total
  // (RCE) — o celular so pode adicionar conector por URL remota, nunca por comando local.
  if (souRemoto(_e) && acao === 'add' && comando) return { error: 'Conector local só pode ser adicionado no Mac.' };
  if (motorAcp(engine) || engine === 'gemini') return { error: 'Adicione pelo terminal do próprio agente ACP.' };
  const bin = engine === 'claude' ? CLAUDE_BIN : 'codex';
  const cru = engine === 'claude' ? CLAUDE_BIN : acharBin('codex');
  // Esta linha vai para o /bin/sh. O JSON.stringify() de antes so poe aspas DUPLAS, e dentro
  // delas o sh ainda expande $(...) e crase: um nome de conector com isso dentro (vem do
  // formulario e do ~/.claude.json, que qualquer programa escreve) rodava comando escondido.
  // Aspas SIMPLES nao expandem nada.
  const aspas = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const nomeBin = aspas(cru);
  if (acao === 'login' || acao === 'logout') {
    // roda no terminal embutido do Cockpit, sem abrir o Terminal do Mac
    // o terminal nasce na conta principal (buildEnv): numa extra, a pasta dela vai na própria linha
    const pasta = engine === 'claude' && g6EnvDosConectores().CLAUDE_CONFIG_DIR;
    return { terminal: (pasta ? 'CLAUDE_CONFIG_DIR=' + aspas(pasta) + ' ' : '') + nomeBin + ' mcp ' + acao + ' ' + aspas(nome),
             titulo: (acao === 'login' ? 'Entrar no conector ' : 'Sair do conector ') + nome };
  }
  if (acao === 'remove') {
    if (engine === 'claude') contasClaude.juntarConectores();
    const r = await rodar(bin, ['mcp', 'remove', nome], 30000);
    if (engine === 'claude') contasClaude.juntarConectores();
    return r.err ? { error: (r.errout || r.err.message).slice(0, 300) } : { ok: true };
  }
  if (acao === 'add') {
    if (!nome) return { error: 'falta o nome' };
    let args;
    if (url) {
      args = engine === 'claude' ? ['mcp', 'add', '--scope', 'user', '--transport', 'http', nome, url] : ['mcp', 'add', nome, '--url', url];
    } else if (comando) {
      const partes = comando.split(/\s+/).filter(Boolean);
      // --scope user: vale em todos os chats; sem ele o conector ficava preso à pasta /
      args = engine === 'claude' ? ['mcp', 'add', '--scope', 'user', nome, '--', ...partes] : ['mcp', 'add', nome, '--', ...partes];
    } else return { error: 'informe o endereço ou o comando' };
    const r = await rodar(bin, args, 45000);
    if (engine === 'claude') contasClaude.juntarConectores();
    return r.err ? { error: (r.errout || r.out || r.err.message).slice(0, 300) } : { ok: true };
  }
  return { error: 'ação desconhecida' };
});

/* ---------- conta e limite de uso ---------- */
// Mac: Chaveiro. Windows: arquivo de credenciais. Detalhe em plataforma.js
/* Várias contas do Claude (contas-claude.js): a faixa de uso lê o token da conta EM USO, e cada
   chat novo abre nela. A principal segue sendo a de sempre (Chaveiro, ~/.claude). */
const contasClaude = require('./contas-claude').criarContasClaude({
  HOME, pastaDados: () => app.getPath('userData'), EH_WIN, claudeBin: CLAUDE_BIN,
  buildEnv: () => plataforma.buildEnv(), anota,
  rodarCli: (args, o = {}) => rodar(CLAUDE_BIN, args, o.timeout || 60000, { env: o.env, cwd: o.cwd }),
});
const tokenDoClaude = () => contasClaude.tokenDaAtiva(plataforma.tokenClaude);

// fica guardado na memoria: assim o Chaveiro so e consultado uma vez por sessao do app,
// em vez de a cada leitura da faixa de uso
let credGuardada = null, credQuando = 0;
// R2-017: tokenDoClaude agora e assincrono (plataforma.js), entao credClaude precisa esperar
// por ele — sem o await, a Promise (sempre "verdadeira") vira o token, e a leitura de uso
// quebra em silencio.
async function credClaude(denovo) {
  if (denovo) { credGuardada = null; credQuando = 0; }
  // R1-049: token BOM continua em cache pra sessao inteira, como antes (um so achado no
  // Chaveiro). So o "nao achei" ganha prazo de 90s — sem isso, Chaveiro bloqueado/trancado
  // repetia a chamada de leitura a cada leitura de uso.
  if (!credGuardada && Date.now() - credQuando > 90000) {
    credGuardada = await tokenDoClaude();
    credQuando = Date.now();
  }
  return credGuardada;
}

/* UMA leitura do limite do Claude para todo mundo: faixa, cartao da conta, janela da conta e
   celular. Antes cada um perguntava por conta propria (a coluna aberta de 2 em 2 min, o fim de
   cada resposta de cada chat, o celular...). Com varios chats trabalhando, a Anthropic
   respondia 429 e a tela APAGAVA os numeros que ja tinha, ficando so com "—".
   Agora: a leitura vale 90s, pedidos ao mesmo tempo viram um so, no 429 espera o prazo que
   ela manda (retry-after) e, enquanto isso, devolve o ultimo numero bom com a hora dele. */
const USO_VALE_MS = 90 * 1000;
// R3-018: geracao sobe a cada troca de conta (esquecerUso); uma leitura que comecou ANTES da
// troca so grava no cache se a geracao ainda for a mesma — senao e numero da conta que saiu.
const usoClaude = { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null, geracao: 0 };
const ultimoBomClaude = () => {
  if (usoClaude.dados) return { ...usoClaude.dados, velho: usoClaude.quando };
  // app recém-aberto com a consulta segurada: vale o que foi guardado para ESTA conta
  const g = typeof contasClaude !== 'undefined' && contasClaude.ultimoUso ? contasClaude.ultimoUso(contasClaude.contaAtiva().id) : null;
  return g ? { ...g.dados, velho: g.quando } : null;
};

async function usoDoClaude() {
  const agora = Date.now();
  if (usoClaude.dados && agora - usoClaude.quando < USO_VALE_MS) return usoClaude.dados;
  if (agora < usoClaude.pausaAte) return ultimoBomClaude() || { limitado: true, voltaEm: usoClaude.pausaAte };
  if (!usoClaude.voando) usoClaude.voando = buscarUsoDoClaude().finally(() => { usoClaude.voando = null; });
  return usoClaude.voando;
}

async function buscarUsoDoClaude(segundaTentativa) {
  // R3-018: guarda a geracao de ANTES do fetch. Se a conta trocar enquanto isso viaja, essa
  // leitura e da conta velha e nao pode sujar o cache (que ja e da conta nova).
  const minhaGeracao = usoClaude.geracao;
  const t = await credClaude(false);
  if (!t) return null;
  try {
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: 'Bearer ' + t, 'anthropic-beta': 'oauth-2025-04-20' },
    });
    // vencida: descarta a guardada e tenta mais uma vez com a atual
    if ((r.status === 401 || r.status === 403) && !segundaTentativa) { await credClaude(true); return buscarUsoDoClaude(true); }
    // 429 e "muita consulta em pouco tempo", nao e conta com problema. Espera o que ela
    // mandar; sem prazo, dobra a espera a cada 429 seguido (2, 4, 8... ate 15 min)
    if (r.status === 429) {
      const pediu = Number(r.headers.get('retry-after')) * 1000;
      usoClaude.pausa = Math.min(15 * 60000, Math.max(60000, pediu > 0 ? pediu : (usoClaude.pausa * 2 || 120000)));
      usoClaude.pausaAte = Date.now() + usoClaude.pausa;
      return ultimoBomClaude() || { limitado: true, voltaEm: usoClaude.pausaAte };
    }
    if (!r.ok) return ultimoBomClaude();
    const j = await r.json();
    if (usoClaude.geracao === minhaGeracao) Object.assign(usoClaude, { dados: j, quando: Date.now(), pausa: 0, pausaAte: 0 });
    return j;
  } catch { return ultimoBomClaude(); }
}

/* Janela do Claude na forma que a tela usa. Numero ANTIGO de uma janela que ja virou nao vale
   mais (o 97% da sessao de ontem nao e o de agora): vira "sem dado". */
function janelaClaude(x, velho) {
  if (!x) return null;
  // R3-020: data que o Date.parse nao entende vira NaN sem o '|| 0' — igual ao janelasDoGemini
  const reseta = (x.resets_at && Date.parse(x.resets_at)) || 0;
  if (velho && reseta && reseta < Date.now()) return null;
  return { pct: Math.round(x.utilization || 0), reseta };
}

/* Limite do Codex, com o mesmo ultimo-numero-bom do Claude. O plano Pro de hoje so tem a
   janela da SEMANA (primary de 10080 min, secondary vazio): a "Sessão" vazia e verdade, nao
   defeito, e a tela precisa saber disso (semSessao) para nao mostrar "—" como se tivesse falhado. */
// R3-019: mesmo padrao de cache/single-flight dos outros 3 motores (ver comentario da UMA
// leitura, acima) — antes cada painel do Codex pedia account/rateLimits/read direto, sem
// aproveitar leitura recente nem juntar pedidos simultaneos num so.
const usoCodex = { dados: null, quando: 0, voando: null, geracao: 0 };
// trocou de conta: o ultimo numero bom era da conta ANTERIOR e nao pode aparecer como desta.
// R3-018: sobe a geracao e zera 'voando' — sem isso uma leitura ja em voo da conta antiga
// podia terminar DEPOIS da troca e gravar o numero errado por cima do cache da conta nova.
// R4-001: R3-018 tinha ficado incompleto no Codex (so' os outros 3 motores subiam geracao).
function esquecerUso(engine) {
  if (engine === 'claude') { credGuardada = null; credQuando = 0; usoClaude.geracao++; Object.assign(usoClaude, { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null }); }
  if (engine === 'codex') { usoCodex.geracao++; Object.assign(usoCodex, { dados: null, quando: 0, voando: null }); }
  if (engine === 'grok') { usoGrok.geracao++; Object.assign(usoGrok, { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null }); }
  if (engine === 'gemini') { usoGemini.geracao++; Object.assign(usoGemini, { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null }); }
}
async function limitesDoCodex() {
  const agora = Date.now();
  if (usoCodex.dados && agora - usoCodex.quando < USO_VALE_MS) return { rl: usoCodex.dados, velho: 0 };
  // R4-001: guarda a geracao de ANTES do fetch, mesmo padrao do buscarUsoDoClaude — se a conta
  // trocar enquanto isso viaja, essa leitura e da conta velha e nao pode sujar o cache da nova.
  const minhaGeracao = usoCodex.geracao;
  if (!usoCodex.voando) usoCodex.voando = (async () => {
    try {
      await codexStart();
      const lim = await codexReq('local', 'account/rateLimits/read', {});
      const rl = (lim && lim.rateLimits) || null;
      if (!rl) throw new Error('sem rateLimits');
      if (usoCodex.geracao === minhaGeracao) Object.assign(usoCodex, { dados: rl, quando: Date.now() });
      return { rl, velho: 0 };
    } catch {
      return usoCodex.dados ? { rl: usoCodex.dados, velho: usoCodex.quando } : { rl: null, velho: 0 };
    }
  })().finally(() => { usoCodex.voando = null; });
  return usoCodex.voando;
}
function janelasDoCodex(rl, velho) {
  const jan = (x) => {
    if (!x) return null;
    const reseta = (x.resetsAt || 0) * 1000;
    if (velho && reseta && reseta < Date.now()) return null;
    return { pct: Math.round(x.usedPercent || 0), reseta, mins: x.windowDurationMins || 0 };
  };
  const cru = [rl && rl.primary, rl && rl.secondary].filter(Boolean);
  const curta = (x) => x.windowDurationMins && x.windowDurationMins <= 1440;
  const a = jan(rl && rl.primary), b = jan(rl && rl.secondary);
  return {
    sessao: [a, b].find(x => x && x.mins && x.mins <= 1440) || null,
    semana: [a, b].find(x => x && x.mins && x.mins > 1440) || null,
    // pela resposta CRUA: so veio a janela da semana, entao o plano nao tem limite de sessao
    semSessao: cru.length > 0 && !cru.some(curta),
  };
}

/* Limite do Grok: o mesmo backend do `/usage` no terminal. Semana no SuperGrok;
   a "Sessão" vazia é o plano, não falha. Token só neste processo. */
const usoGrok = { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null, geracao: 0 };
const ultimoBomGrok = () => (usoGrok.dados ? { ...usoGrok.dados, velho: usoGrok.quando } : null);
function nomePlanoGrok(tier) {
  if (!tier) return '';
  return ({ SuperGrokLite: 'SuperGrok Lite', SuperGrokPlus: 'SuperGrok Plus', SuperGrokHeavy: 'SuperGrok Heavy', SuperGrok: 'SuperGrok' })[tier]
    || String(tier).replace(/([a-z])([A-Z])/g, '$1 $2');
}
function pctDoGrok(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  if (Number.isFinite(cfg.creditUsagePercent)) return cfg.creditUsagePercent;
  const produtos = Array.isArray(cfg.productUsage) ? cfg.productUsage : [];
  const build = produtos.find(p => p && p.product === 'GrokBuild' && Number.isFinite(p.usagePercent));
  if (build) return build.usagePercent;
  const cap = cfg.onDemandCap && Number(cfg.onDemandCap.val);
  const used = cfg.onDemandUsed && Number(cfg.onDemandUsed.val);
  if (cap > 0 && Number.isFinite(used)) return used / cap * 100;
  /* 26/09: com a semana aberta e nada gasto ainda, o Grok manda o período e nenhum número de
     uso (sem creditUsagePercent). O anel sumia do topo; o Codenotch lê o mesmo endereço e mostra
     0%. Período de uso aberto sem número = nada usado nele. */
  if (cfg.currentPeriod && cfg.currentPeriod.end) return 0;
  return null;
}
function janelasDoGrok(cfg, velho) {
  if (!cfg) return { sessao: null, semana: null, semSessao: false };
  const fim = Date.parse((cfg.currentPeriod && cfg.currentPeriod.end) || cfg.billingPeriodEnd || '') || 0;
  const ini = Date.parse((cfg.currentPeriod && cfg.currentPeriod.start) || cfg.billingPeriodStart || '') || 0;
  if (velho && fim && fim < Date.now()) return { sessao: null, semana: null, semSessao: false };
  const pct = pctDoGrok(cfg);
  if (pct == null) return { sessao: null, semana: null, semSessao: false };
  const jan = { pct: Math.round(Math.min(100, Math.max(0, pct))), reseta: fim || 0 };
  const tipo = String((cfg.currentPeriod && cfg.currentPeriod.type) || '');
  const mins = ini && fim && fim > ini ? Math.round((fim - ini) / 60000) : 0;
  const daSemana = /WEEKLY|MONTHLY/i.test(tipo) || mins > 1440 || (!tipo && !mins);
  if (daSemana) return { sessao: null, semana: jan, semSessao: true };
  return { sessao: jan, semana: null, semSessao: false };
}
async function usoDoGrok() {
  const agora = Date.now();
  if (usoGrok.dados && agora - usoGrok.quando < USO_VALE_MS) return usoGrok.dados;
  if (agora < usoGrok.pausaAte) return ultimoBomGrok() || { limitado: true, voltaEm: usoGrok.pausaAte };
  if (!usoGrok.voando) usoGrok.voando = buscarUsoDoGrok().finally(() => { usoGrok.voando = null; });
  return usoGrok.voando;
}
/* 26/09: o token do ~/.grok/auth.json vence em poucas horas e quem renova e o proprio CLI,
   quando roda. Sem conversa de Grok aberta ninguem renovava: o billing dava 401 e o anel do
   topo sumia. `grok models` so lista os modelos (nao gasta nada) e renova o token no caminho. */
let renovandoGrok = null, renovouGrokEm = 0;
function renovarLoginDoGrok() {
  if (renovandoGrok) return renovandoGrok;
  if (Date.now() - renovouGrokEm < 5 * 60000 || !temBin('grok')) return Promise.resolve(false);
  renovouGrokEm = Date.now();
  renovandoGrok = new Promise((ok) => {
    let filho;
    try { filho = spawn(acharBin('grok'), ['models'], { env: buildEnv(), stdio: 'ignore' }); } catch { ok(false); return; }
    const corte = setTimeout(() => { try { filho.kill('SIGKILL'); } catch {} ok(false); }, 30000);
    filho.on('error', () => { clearTimeout(corte); ok(false); });
    filho.on('exit', () => { clearTimeout(corte); ok(true); });
  }).finally(() => { renovandoGrok = null; });
  return renovandoGrok;
}
function grokVenceu() {
  try {
    const todas = JSON.parse(fs.readFileSync(path.join(HOME, '.grok', 'auth.json'), 'utf8'));
    const conta = (todas.auth_mode ? [todas] : Object.values(todas)).find(c => c && c.key);
    const vence = conta && Date.parse(conta.expires_at || '');
    return !!vence && vence < Date.now() + 60000;
  } catch { return false; }
}
async function buscarUsoDoGrok(jaRenovou) {
  // R3-018: mesma guarda de geracao do Claude, ver comentario em buscarUsoDoClaude
  const minhaGeracao = usoGrok.geracao;
  if (!jaRenovou && grokVenceu()) { await renovarLoginDoGrok(); jaRenovou = true; }
  const t = contasCli.tokenGrok ? contasCli.tokenGrok() : '';
  if (!t) return null;
  const headers = { Authorization: 'Bearer ' + t, Accept: 'application/json', 'x-xai-token-auth': 'xai-grok-cli' };
  try {
    const r = await fetch('https://cli-chat-proxy.grok.com/v1/billing?format=credits', { headers });
    if ((r.status === 401 || r.status === 403) && !jaRenovou && await renovarLoginDoGrok()) return buscarUsoDoGrok(true);
    if (r.status === 429) {
      const pediu = Number(r.headers.get('retry-after')) * 1000;
      usoGrok.pausa = Math.min(15 * 60000, Math.max(60000, pediu > 0 ? pediu : (usoGrok.pausa * 2 || 120000)));
      usoGrok.pausaAte = Date.now() + usoGrok.pausa;
      return ultimoBomGrok() || { limitado: true, voltaEm: usoGrok.pausaAte };
    }
    if (!r.ok) return ultimoBomGrok();
    const j = await r.json();
    const cfg = (j && j.config) || j || {};
    let plano = nomePlanoGrok(cfg.subscriptionTier || j.subscriptionTier);
    try {
      const u = await fetch('https://cli-chat-proxy.grok.com/v1/user?include=subscription', { headers });
      if (u.ok) {
        const user = await u.json();
        if (user && user.subscriptionTier) plano = nomePlanoGrok(user.subscriptionTier);
      }
    } catch {}
    const dados = { cfg, plano };
    if (usoGrok.geracao === minhaGeracao) Object.assign(usoGrok, { dados, quando: Date.now(), pausa: 0, pausaAte: 0 });
    return dados;
  } catch { return ultimoBomGrok(); }
}

/* Limite do Gemini: o mesmo `/usage` do Antigravity (agy -p /usage --output-format json).
   Só aceita resposta com command.name === "usage" — senão seria um prompt cobrado. */
const usoGemini = { dados: null, quando: 0, pausaAte: 0, pausa: 0, voando: null, versao: null, geracao: 0 };
const ultimoBomGemini = () => (usoGemini.dados ? { ...usoGemini.dados, velho: usoGemini.quando } : null);
function fracRestanteGemini(b) {
  if (!b || typeof b !== 'object') return null;
  const n = b.remaining_fraction != null ? b.remaining_fraction : b.remainingFraction;
  return Number.isFinite(n) ? n : null;
}
function janelasDoGemini(dados, velho) {
  const grupos = dados && Array.isArray(dados.groups) ? dados.groups : [];
  const gemini = grupos.find(g => g && /gemini/i.test(String(g.name || ''))) || grupos[0];
  const buckets = gemini && Array.isArray(gemini.buckets) ? gemini.buckets : [];
  const jan = (b) => {
    const rest = fracRestanteGemini(b);
    if (rest == null) return null;
    const reseta = Date.parse(b.reset_time || b.resetTime || '') || 0;
    if (velho && reseta && reseta < Date.now()) return null;
    return { pct: Math.round(Math.min(100, Math.max(0, (1 - rest) * 100))), reseta };
  };
  const chave = (b) => String((b && (b.window || '')) + ' ' + (b && (b.id || '')) + ' ' + (b && (b.name || ''))).toLowerCase();
  const sessao = jan(buckets.find(b => /5h|five.?hour|session/.test(chave(b))));
  const semana = jan(buckets.find(b => /week/.test(chave(b))));
  return { sessao, semana, semSessao: !sessao && !!semana };
}
async function usoDoGemini() {
  return null; // 10/11/2026: Gemini removido (a consulta falhava a cada 6 min)
  const agora = Date.now();
  if (usoGemini.dados && agora - usoGemini.quando < USO_VALE_MS) return usoGemini.dados;
  if (agora < usoGemini.pausaAte) return ultimoBomGemini() || { limitado: true, voltaEm: usoGemini.pausaAte };
  if (!usoGemini.voando) usoGemini.voando = buscarUsoDoGemini().finally(() => { usoGemini.voando = null; });
  return usoGemini.voando;
}
async function versaoDoAgy() {
  if (usoGemini.versao != null) return usoGemini.versao;
  if (!temBin('agy')) { usoGemini.versao = 0; return 0; }
  const r = await rodar(acharBin('agy'), ['--version'], 8000);
  const m = String((r && r.out) || '').trim().match(/(\d+)\.(\d+)\.(\d+)/);
  usoGemini.versao = m ? (+m[1] * 10000 + +m[2] * 100 + +m[3]) : 0;
  return usoGemini.versao;
}
function pastaUsoAgy() {
  const dir = path.join(app.getPath('userData'), 'contas-cli', 'agy-uso');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}
function rodarUsoAgy() {
  return new Promise((res) => {
    let out = '', errout = '', acabou = false;
    const p = spawnBin(acharBin('agy'), ['-p', '/usage', '--output-format', 'json', '--print-timeout', '90s'], {
      cwd: pastaUsoAgy(), env: contasCli.ambiente('gemini'), stdio: ['ignore', 'pipe', 'pipe'],
    });
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 95000);
    const fim = (err) => { if (acabou) return; acabou = true; clearTimeout(t); res({ err, out, errout }); };
    p.stdout.on('data', (d) => { if (out.length < 1024 * 1024) out += d.toString('utf8'); });
    p.stderr.on('data', (d) => { if (errout.length < 8000) errout += d.toString('utf8'); });
    p.on('error', (e) => fim(e));
    p.on('close', (code) => fim(code === 0 ? null : new Error('saiu com código ' + code)));
  });
}
async function buscarUsoDoGemini() {
  if (!temBin('agy')) return null;
  // R3-018: mesma guarda de geracao do Claude, ver comentario em buscarUsoDoClaude
  const minhaGeracao = usoGemini.geracao;
  try {
    // 1.1.11 passou a devolver /usage em JSON; antes o agy mandava o texto pro modelo e cobrava
    if (await versaoDoAgy() < 10111) return ultimoBomGemini();
    const r = await rodarUsoAgy();
    if (!r || r.err || !r.out) return ultimoBomGemini();
    let j;
    try { j = JSON.parse(r.out); } catch { return ultimoBomGemini(); }
    const cmd = j && j.command;
    if (!cmd || cmd.name !== 'usage' || !cmd.data) return ultimoBomGemini();
    const groups = cmd.data.groups;
    if (!Array.isArray(groups) || !groups.length) return ultimoBomGemini();
    const dados = { groups };
    if (usoGemini.geracao === minhaGeracao) Object.assign(usoGemini, { dados, quando: Date.now(), pausa: 0, pausaAte: 0 });
    return dados;
  } catch { return ultimoBomGemini(); }
}

/* ---- IAs de chave (DeepSeek, MiMo, Muse Spark): conta = chave guardada; "limite" = saldo ---- */
const usoProv = {};   // id -> { dados, quando }
async function saldoDoProvedor(id, forcar) {
  const u = usoProv[id] || (usoProv[id] = { dados: null, quando: 0, voando: null });
  if (!forcar && u.dados && Date.now() - u.quando < 90000) return u.dados;
  if (!u.voando) u.voando = provedores.saldo(id).then((d) => { if (d && !d.erro) { u.dados = d; u.quando = Date.now(); } return u.dados; }).finally(() => { u.voando = null; });
  return u.voando;
}
/* Rota grátis (NVIDIA pelo OmniRoute): não existe saldo nem teto de tokens, só o limite de ritmo da NVIDIA,
   40 pedidos por minuto. O número vem do diário do próprio OmniRoute (~/.omniroute/call_logs/<dia UTC>/),
   um arquivinho por pedido; "hoje" conta os pedidos e os tokens do dia. */
const RPM_NVIDIA = 40;
const diarioOmni = new Map();   // nome do arquivo -> { provedor, tokens } (cada arquivo só é lido uma vez)
function usoDaRotaGratis() {
  const agora = Date.now();
  let min = 0, hoje = 0, tokens = 0;
  const dias = [new Date(agora).toISOString().slice(0, 10)];
  if (new Date(agora).getUTCHours() === 0) dias.push(new Date(agora - 86400000).toISOString().slice(0, 10));
  for (const dia of dias) {
    const dir = path.join(HOME, '.omniroute', 'call_logs', dia);
    let nomes = [];
    try { nomes = fs.readdirSync(dir); } catch { continue; }
    for (const nome of nomes.slice(-4000)) {
      const t = Number((nome.match(/_(\d{13})-/) || [])[1]);
      if (!t) continue;
      let ficha = diarioOmni.get(nome);
      if (!ficha) {
        try {
          const sm = JSON.parse(fs.readFileSync(path.join(dir, nome), 'utf8')).summary || {};
          ficha = { provedor: sm.provider || '', ok: Number(sm.status) < 400, tokens: ((sm.tokens && sm.tokens.in) || 0) + ((sm.tokens && sm.tokens.out) || 0) };
        } catch { ficha = { provedor: '', ok: false, tokens: 0 }; }
        diarioOmni.set(nome, ficha);
        if (diarioOmni.size > 20000) diarioOmni.delete(diarioOmni.keys().next().value);
      }
      if (ficha.provedor !== 'nvidia') continue;
      if (t >= agora - 86400000 && dia === dias[0]) { hoje++; tokens += ficha.tokens; }
      if (t >= agora - 60000) min++;
    }
  }
  return { min, hoje, tokens };
}
const mil = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + ' mi' : n >= 1000 ? Math.round(n / 1000) + ' mil' : String(n));
function janelasDoProvedor(s) {
  // rota grátis: o anel é o ritmo (pedidos no último minuto / 40 da NVIDIA)
  if (s && s.rota === 'gratis') return { sessao: { pct: Math.min(100, Math.round(s.min / RPM_NVIDIA * 100)), reseta: 0 }, semana: null, semSessao: false };
  // sem teto (DeepSeek) não há porcentagem para o anel: só o saldo em texto
  if (!s || s.pct == null) return { sessao: null, semana: null, semSessao: true };
  // reseta = quando o período do plano vence (MiMo); 0 = a IA não disse
  return { sessao: null, semana: { pct: Math.round(s.pct), reseta: s.reseta || 0 }, semSessao: true };
}
async function contaDoProvedor(id, forcar) {
  const conta = provedores.ler(id);
  if (!conta.entrou) return conta;
  const s = await saldoDoProvedor(id, forcar);
  // sem chave e só com a rota grátis: o "limite" é o ritmo da NVIDIA e o "saldo" é o gasto de hoje
  const soGratis = !conta.comChave && conta.gratis;
  if (soGratis) {
    const u = { rota: 'gratis', ...usoDaRotaGratis() };
    return { ...conta, ...janelasDoProvedor(u), limitado: false, voltaEm: 0, velho: 0,
      saldoTexto: 'Hoje: ' + u.hoje + ' pedidos · ' + mil(u.tokens) + ' tokens', saldoCurto: '', semSaldo: false };
  }
  return { ...conta, ...janelasDoProvedor(s), limitado: !!(s && s.semSaldo), voltaEm: 0, velho: 0,
    saldoTexto: s ? s.texto : '', saldoCurto: s ? s.curto : '', semSaldo: !!(s && s.semSaldo),
    plano: (s && s.plano) || conta.plano || '' };
}
handle('provedor:salvar', async (_e, { engine, chave, base } = {}) => {
  if (souRemoto(_e)) return { error: 'Colar a chave só funciona no Mac.' };
  if (!ehProvedor(engine)) return { error: 'IA desconhecida.' };
  // Jus IA: "Entrar" = reler o login do site no Chrome da conta e conferir (sem chave)
  if (engine === 'jusia') {
    const r = await jusia.entrar();
    if (!r.ok) return { error: r.erro || 'Não consegui entrar na Jus IA.' };
    delete usoProv[engine];
    return { ok: true, conta: await contaDoProvedor(engine, true) };
  }
  const c = String(chave || '').trim();
  try { provedores.validar(engine, { chave: c, base }); } catch (e) { return { error: String(e && e.message || e) }; }
  const t = await provedores.testar(engine, { chave: c, base });
  if (t.ok === false) return { error: t.erro || 'A chave não funcionou.' };
  try { provedores.salvar(engine, { chave: c, base }); } catch (e) { return { error: String(e && e.message || e) }; }
  delete usoProv[engine];
  return { ok: true, aviso: t.aviso || (t.ok === null ? t.erro + ' A chave ficou salva; confira ao conversar.' : ''), conta: await contaDoProvedor(engine, true) };
});
handle('provedor:remover', (_e, engine) => {
  if (souRemoto(_e)) return { error: 'Remover a chave só funciona no Mac.' };
  if (!ehProvedor(engine)) return { error: 'IA desconhecida.' };
  provedores.remover(engine);
  delete usoProv[engine];
  return { ok: true };
});
handle('conta:ler', async (_e, engine) => {
  if (ehProvedor(engine)) return contaDoProvedor(engine);
  if (engine === 'gemini') {
    const conta = contasCli.ler('gemini');
    const u = await usoDoGemini();
    const velho = (u && u.velho) || 0;
    const j = (u && !u.limitado) ? janelasDoGemini(u, velho) : { sessao: null, semana: null, semSessao: false };
    const tem = !!(j.sessao || j.semana);
    return {
      ...conta,
      entrou: tem ? true : conta.entrou,
      limitado: !!(u && u.limitado),
      voltaEm: (u && u.voltaEm) || 0,
      velho,
      sessao: j.sessao, semana: j.semana, semSessao: !!j.semSessao,
    };
  }
  if (engine === 'grok') {
    const conta = contasCli.ler('grok');
    if (!conta.entrou) return conta;
    const u = await usoDoGrok();
    const velho = (u && u.velho) || 0;
    const j = (u && !u.limitado) ? janelasDoGrok(u.cfg, velho) : { sessao: null, semana: null, semSessao: false };
    const cap = u && u.cfg && u.cfg.onDemandCap && Number(u.cfg.onDemandCap.val);
    const usado = u && u.cfg && u.cfg.onDemandUsed && Number(u.cfg.onDemandUsed.val);
    return {
      ...conta,
      plano: (u && u.plano) || conta.plano || '',
      limitado: !!(u && u.limitado),
      voltaEm: (u && u.voltaEm) || 0,
      velho,
      sessao: j.sessao, semana: j.semana, semSessao: !!j.semSessao,
      extra: cap > 0 ? { ligado: true, usado: Number.isFinite(usado) ? usado : 0, teto: cap, moeda: 'créditos' } : null,
    };
  }
  /* resposta HONESTA em vez de "não consegui ler": a conta é a do próprio agente, configurada
     no terminal dele. O Cockpit não tem como conferir daqui — se ele pedir login, aparece no
     painel, com o recado que o acp.js monta a partir dos authMethods anunciados. */
  if (motorAcp(engine)) {
    return { entrou: null, email: '', nome: 'Agente ACP', plano: '', via: '', sessao: null, semana: null, extra: null,
      motivo: 'A conta é a do próprio agente ACP, configurada no terminal dele; o Cockpit não confere daqui. Se ele pedir login, aparece no painel.' };
  }
  if (engine === 'claude') {
    let conta = {};
    try {
      const ca = contasClaude.contaAtiva();
      conta = JSON.parse((await rodar(CLAUDE_BIN, ['auth', 'status'], 25000, ca.dir ? { env: contasClaude.envDaConta(ca, buildEnv()) } : {})).out || '{}');
    } catch {}
    // conta suspensa ou sem login: a tela mostra o estado, sem número de uso
    let caida = null;
    try { caida = contasClaude.estado().contas.find((c) => c.ativa && c.estado); } catch {}
    if (caida) {
      return { entrou: true, email: caida.email || conta.email || '', nome: caida.email || '', plano: conta.subscriptionType || '', via: conta.authMethod || '',
        suspensa: caida.suspensa, precisaEntrar: caida.precisaEntrar, contaPrincipal: !!caida.principal, sessao: null, semana: null, extra: null };
    }
    const u = await usoDoClaude();
    const velho = (u && u.velho) || 0;
    return {
      entrou: !!conta.loggedIn,
      email: conta.email || '',
      nome: (conta.orgName || '').replace(/'s Organization$/, '') || conta.email || '',
      plano: conta.subscriptionType || '',
      via: conta.authMethod || '',
      // 429 do endpoint de uso = muita consulta em pouco tempo. Nao e conta com problema,
      // entao a tela diz isso em vez de "nao consegui ler"
      limitado: !!(u && u.limitado),
      voltaEm: (u && u.voltaEm) || 0,
      velho,
      sessao: (u && !u.limitado) ? janelaClaude(u.five_hour, velho) : null,
      semana: (u && !u.limitado) ? janelaClaude(u.seven_day, velho) : null,
      extra: u && u.extra_usage ? {
        ligado: !!u.extra_usage.is_enabled,
        usado: u.extra_usage.used_credits || 0,
        teto: u.extra_usage.monthly_limit || 0,
        moeda: u.extra_usage.currency || '',
      } : null,
    };
  }

  // sem este try, quando o Codex nao sobe a promessa rejeita, o renderer morre na linha do
  // await e o painel fica girando em "Vendo a conta..." para sempre, sem erro nenhum
  try { await codexStart(); }
  catch (e) {
    return {
      entrou: false, email: '', nome: '', plano: '', via: '',
      sessao: null, semana: null, extra: null,
      erro: 'não consegui falar com o Codex: ' + String((e && e.message) || e),
    };
  }
  let conta = {};
  try { conta = await codexReq('local', 'account/read', {}); } catch {}
  const { rl: rlLido, velho } = await limitesDoCodex();
  const rl = rlLido || {};
  const { sessao, semana, semSessao } = janelasDoCodex(rlLido, velho);
  const c = (conta && conta.account) || {};
  return {
    entrou: !!c.email,
    email: c.email || '',
    nome: c.email || '',
    plano: c.planType || rl.planType || '',
    via: c.type || '',
    sessao, semana, semSessao, velho,
    extra: rl.credits ? {
      ligado: !!rl.credits.hasCredits,
      usado: 0,
      teto: rl.credits.unlimited ? -1 : Number(rl.credits.balance || 0),
      moeda: 'créditos',
    } : null,
  };
});

/* so os percentuais do plano, para a faixa em cima da caixa de texto.
   Diferente do conta:ler, nao chama o CLI: e leve o bastante para repetir de minuto em minuto. */
handle('uso:ler', async (_e, engine) => {
  if (ehProvedor(engine)) {
    if (!provedores.chaveDe(engine)) {
      const c = provedores.ler(engine);
      return c.gratis ? { ...janelasDoProvedor({ rota: 'gratis', ...usoDaRotaGratis() }), velho: 0 } : null;
    }
    const sd = await saldoDoProvedor(engine);
    return sd && sd.pct != null ? { ...janelasDoProvedor(sd), velho: 0 } : null;
  }
  if (engine === 'gemini') {
    const u = await usoDoGemini();
    if (!u) return null;
    if (u.limitado) return { limitado: true, voltaEm: u.voltaEm || 0, sessao: null, semana: null };
    const velho = u.velho || 0;
    const j = janelasDoGemini(u, velho);
    if (!j.sessao && !j.semana) return velho ? { ...j, velho } : null;
    return { ...j, velho };
  }
  // grok ANTES do motorAcp: o Grok usa ACP no chat, mas o limite é da conta, não do Codex
  if (engine === 'grok') {
    const u = await usoDoGrok();
    if (!u) return null;
    if (u.limitado) return { limitado: true, voltaEm: u.voltaEm || 0, sessao: null, semana: null };
    const velho = u.velho || 0;
    return { ...janelasDoGrok(u.cfg, velho), velho };
  }
  // o ACP não tem cota que o Cockpit possa ler: sem esta linha ele subia o Codex à toa
  if (motorAcp(engine)) return null;
  if (engine === 'claude') {
    const u = await usoDoClaude();
    if (!u) return null;
    if (u.limitado) return { limitado: true, voltaEm: u.voltaEm || 0, sessao: null, semana: null };
    const velho = u.velho || 0;
    return { sessao: janelaClaude(u.five_hour, velho), semana: janelaClaude(u.seven_day, velho), velho };
  }
  const { rl, velho } = await limitesDoCodex();
  if (!rl) return null;
  return { ...janelasDoCodex(rl, velho), velho };
});

handle('auth:acao', async (_e, { engine, acao, cwd }) => {
  if (ehProvedor(engine)) {
    // chave não tem "entrar" por terminal: a tela abre a janelinha de colar. Aqui só sair/conferir.
    if (acao === 'logout') { if (souRemoto(_e)) return SO_NO_MAC; provedores.remover(engine); delete usoProv[engine]; return { ok: true }; }
    if (acao === 'status') return { ok: true, saida: provedores.ler(engine).entrou ? 'Chave guardada.' : 'Sem chave.' };
    return { error: 'Para usar o ' + provedoresMod.PROVEDORES[engine].nome + ', cole a chave em Ajustes › Contas.' };
  }
  if (engine === 'gemini' || engine === 'grok') {
    esquecerUso(engine);
    return contasCli.acao({ engine, acao, cwd });
  }
  if (motorAcp(engine)) return { error: 'A conta do agente ACP se resolve no terminal: rode o comando dele e entre por lá.' };
  const ehClaude = engine === 'claude';
  const naVps = ehRemoto(cwd);
  const alvo = naVps ? (ehClaude ? 'claude' : 'codex') : (ehClaude ? CLAUDE_BIN : acharBin('codex'));
  const bin = (/[ ()]/.test(alvo) ? '"' + alvo + '"' : alvo);
  // na VPS tudo roda por SSH, dentro do usuario que tem a conta
  const naMaquina = (comando) => {
    if (!naVps) return null;
    const r = partesRemoto(cwd);
    return 'ssh -o BatchMode=yes -o ConnectTimeout=12 ' + r.host + ' ' + JSON.stringify(linhaNoServidor(r, comando));
  };
  const CMD = ehClaude
    ? { login: 'auth login', logout: 'auth logout', status: 'auth status', codigo: 'auth login' }
    : { login: 'login', logout: 'logout', status: 'login status', codigo: 'login --device-auth' };

  if (acao === 'status') {
    // o app confere a conta logo depois de entrar ou trocar: a leitura de uso guardada era da outra
    if (!naVps) esquecerUso(engine);
    if (naVps) {
      const r2 = await noServidor(partesRemoto(cwd), bin + ' ' + CMD.status, 25000);
      return { texto: String(r2.out || r2.error || '').trim().slice(0, 800) };
    }
    const r = await rodar(alvo, CMD.status.split(' '), 25000);
    return { texto: String(r.out || r.errout || (r.err && r.err.message) || '').trim().slice(0, 800) };
  }

  // entrar, trocar ou sair da conta principal: o que se sabia do login dela não vale mais
  if (ehClaude && !naVps && ['login', 'logout', 'trocar', 'trocarCodigo'].includes(acao)) contasClaude.desmarcar(contasClaude.PRINCIPAL);

  // TROCAR de conta: sai da atual e entra na nova numa tacada so.
  // Sem o logout antes, o CLI ve que ja tem sessao e nao troca nada — era o que quebrava.
  const ondeDiz = naVps ? ' na VPS' : '';
  if (acao === 'trocar' || acao === 'trocarCodigo') {
    // na VPS o navegador nao existe: o caminho que funciona e o codigo (device auth)
    const entrar = (acao === 'trocarCodigo' || naVps) ? CMD.codigo : CMD.login;
    const linha = bin + ' ' + CMD.logout + ' ; ' + bin + ' ' + entrar;
    return {
      terminal: naMaquina(linha) || linha,
      titulo: 'Trocar a conta do ' + (ehClaude ? 'Claude' : 'Codex') + ondeDiz,
      esperaLink: true, confereDepois: true, naVps,
    };
  }

  const cmd = CMD[acao];
  if (!cmd) return { error: 'ação desconhecida' };
  const linha = bin + ' ' + cmd;
  return { terminal: naMaquina(linha) || linha,
           titulo: (acao === 'logout' ? 'Sair da conta do ' : 'Entrar na conta do ') + (ehClaude ? 'Claude' : 'Codex') + ondeDiz,
           esperaLink: acao !== 'logout', confereDepois: acao !== 'logout', naVps };
});

/* Um toque no iPhone NUNCA pode abrir janela do sistema no Mac: no macOS ela nasce presa a
   janela (modal) e trava o Cockpit inteiro para quem esta na frente do computador. O servidor
   do telefone ja marca a chamada com { remoto: true }; faltava alguem olhar. */
const souRemoto = (e) => !!(e && e.remoto);

/* ---------- notas do popup (renderer/notas.js) ----------
   Um arquivo só, notas.json na pasta de dados do app. Gravação atômica + uma cópia (.bak) da versão
   anterior: é texto que ele escreveu, não pode se perder. Quem grava avisa as OUTRAS janelas. */
const NOTAS_PATH = () => path.join(app.getPath('userData'), 'notas.json');
function notasValidas(lista) {
  if (!Array.isArray(lista)) return null;
  return lista.slice(0, 5000).filter((n) => n && typeof n.id === 'string' && Array.isArray(n.linhas)).map((n) => ({
    id: n.id.slice(0, 40),
    chat: typeof n.chat === 'string' ? n.chat.slice(0, 120) : '',   // de qual CONVERSA é a nota
    c: Number(n.c) || Date.now(),
    m: Number(n.m) || Date.now(),
    linhas: n.linhas.slice(0, 5000).map((l) => ({ c: l && l.c ? 1 : 0, f: l && l.f ? 1 : 0, t: String((l && l.t) || '').slice(0, 20000) })),
  }));
}
handle('notas:ler', async () => {
  try { return notasValidas(JSON.parse(fs.readFileSync(NOTAS_PATH(), 'utf8'))) || []; } catch { return []; }
});
// a conversa ganhou o número de verdade (1ª mensagem): as notas dela mudam de chave junto
handle('notas:mover', async (_e, dados) => {
  const de = String((dados && dados.de) || ''), para = String((dados && dados.para) || '');
  if (!de || !para || de === para) return { ok: true };
  let lista = [];
  try { lista = notasValidas(JSON.parse(fs.readFileSync(NOTAS_PATH(), 'utf8'))) || []; } catch { return { ok: true }; }
  let mudou = false;
  for (const n of lista) if (n.chat === de) { n.chat = para; mudou = true; }
  if (!mudou) return { ok: true };
  try {
    const arq = NOTAS_PATH(), tmp = arq + '.' + process.pid + '.tmp';
    try { fs.copyFileSync(arq, arq + '.bak'); } catch {}
    fs.writeFileSync(tmp, JSON.stringify(lista));
    fs.renameSync(tmp, arq);
  } catch (e) { anota('não consegui mover as notas da conversa:', e && e.message); return { error: 'Não consegui mover as notas.' }; }
  enviarATodas('notas:mudou', { origem: dados.origem || '', notas: lista });
  return { ok: true };
});
handle('notas:salvar', async (_e, dados) => {
  const lista = notasValidas(dados && dados.notas);
  if (!lista) return { error: 'Notas inválidas.' };
  try {
    const arq = NOTAS_PATH();
    fs.mkdirSync(path.dirname(arq), { recursive: true });
    try { if (fs.existsSync(arq)) fs.copyFileSync(arq, arq + '.bak'); } catch {}
    const tmp = arq + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(lista));
    fs.renameSync(tmp, arq);
  } catch (e) { anota('não consegui gravar as notas:', e && e.message); return { error: 'Não consegui gravar as notas.' }; }
  enviarATodas('notas:mudou', { origem: dados.origem || '', notas: lista });
  return { ok: true };
});

/* ---------- várias contas do Claude (contas-claude.js) ---------- */
handle('contasClaude:estado', async (_e, atualizar) => atualizar ? contasClaude.atualizarTudo() : contasClaude.estado());
handle('contasClaude:usar', async (_e, id) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  return contasClaude.usar(String(id || ''));
});
handle('contasClaude:auto', async (_e, ligado) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  return contasClaude.ligarAuto(!!ligado);
});
handle('contasClaude:nova', async (_e) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  return contasClaude.nova(CLAUDE_BIN);
});
handle('contasClaude:confirmar', async (_e, id) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const r = await contasClaude.confirmar(String(id || ''));
  if (r && r.ok) enviarATodas('contas-claude:mudou', {});
  return r;
});
handle('contasClaude:cancelar', async (_e, id) => { if (souRemoto(_e)) return SO_NO_MAC; return contasClaude.cancelar(String(id || '')); });
handle('contasClaude:remover', async (_e, id) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  // chat trabalhando (ou preso) nessa conta: tirar a pasta no meio cortaria a conversa dele
  const nela = [...claudePanes].filter(([, st]) => st && st.conta === String(id || '') && !st.provedor);
  if (nela.some(([paneId, st]) => st.sessionId && !podeAdormecer(paneId, st))) return { error: 'Tem um chat trabalhando nessa conta. Espere terminar ou feche o chat.' };
  for (const [paneId, st] of nela) if (st.sessionId) adormecer(paneId);   // parado: dorme e acorda na conta nova
  const r = await contasClaude.remover(String(id || ''));
  esquecerUso('claude'); enviarATodas('contas-claude:mudou', {});
  return r;
});
function iniciarContasClaude() {
  contasClaude.iniciar({
    usoDaAtiva: usoDoClaude,
    aoTrocar: ({ de, para, paraEmail, motivo }) => {
      esquecerUso('claude');
      // no time o aviso não diz de qual conta: e-mail de conta não aparece na tela da equipe
      const deEmail = EH_EQUIPE ? '' : contasClaude.emailDaConta(de);
      const porque = motivo === 'perto-do-limite' ? ' (a anterior passou de 90%)' : motivo === 'limite-batido' ? ' (a anterior bateu o limite)' : motivo === 'conta-caiu' ? ' (a anterior parou de responder)' : '';
      anota('conta do Claude trocada:', de, '->', para, motivo);
      if (motivo !== 'manual') {
        for (const [paneId, st] of claudePanes) {
          if (!st || !st.conta || st.provedor) continue;
          const preso = presoNaConta(st);
          emit(paneId, 'note', { text: 'Claude: troquei' + (deEmail ? ' de ' + deEmail : '') + ' para ' + ((!EH_EQUIPE && paraEmail) || 'outra conta') + porque + '. '
            + (preso ? 'Este chat fica na conta de antes: ' + preso + '.' : 'Chats parados passam para a conta nova na próxima mensagem; o que está rodando termina na conta de antes.') });
        }
      }
      enviarATodas('contas-claude:mudou', { de, para, motivo });
      // os chats que já estavam parados por falta de limite seguem na conta nova, também quando ele escolheu na mão
      for (const [paneId, st] of [...claudePanes]) {
        if (!st || !st.conta || st.provedor) continue;
        if (motivo === 'manual') st.continuou = false;
        seguirNaOutraConta(paneId, st);
      }
    },
    aoMudarEstado: () => enviarATodas('contas-claude:mudou', {}),
  });
}

handle('codex:api-status', async () => estadoAstra());
handle('codex:api-key:set', async (_e, chave) => {
  if (souRemoto(_e)) return { error: 'A chave só pode ser guardada no Mac.' };
  const r = await guardarChaveAstra(chave);
  return r.error ? r : { ...(await estadoAstra()), ok: true };
});
handle('codex:api-test', async (_e) => {
  if (souRemoto(_e)) return { error: 'O teste da chave só pode ser feito no Mac.' };
  await testarAstra();
  return estadoAstra();
});
handle('codex:api-config:set', async (_e, dados) => {
  if (souRemoto(_e)) return { error: 'O uso por créditos só pode ser alterado no Mac.' };
  const mudaEnabled = dados && Object.prototype.hasOwnProperty.call(dados, 'enabled');
  if (mudaEnabled && dados.enabled && !(await temChaveAstra(false))) return { error: 'Guarde a chave da OpenAI antes de ligar os créditos.' };
  const c = loadConfig();
  const cap = Number(dados && dados.capUsd);
  c.codexApiCapUsd = Number.isFinite(cap) && cap > 0 ? Math.min(10000, cap) : 10;
  if (mudaEnabled) c.codexApiEnabled = !!dados.enabled;
  if (saveConfig(c) < 0) return { error: 'Não consegui salvar a configuração dos créditos.' };
  anotarChaveDoMain('codexApiCapUsd', c.codexApiCapUsd);
  anotarChaveDoMain('codexApiEnabled', !!c.codexApiEnabled);
  // Desligar significa parar também um trabalho pago que já esteja rodando, não só o próximo.
  if (!c.codexApiEnabled) {
    for (const [paneId, origem] of codexPaneBilling) {
      if (origem !== 'api') continue;
      const threadId = codex.paneToThread.get(paneId), turnId = codex.paneTurn.get(paneId);
      if (threadId && turnId) codexReq(destinoDoPane(paneId), 'turn/interrupt', { threadId, turnId }).catch(() => {});
    }
  }
  return estadoAstra();
});

handle('user:pickPhoto', async (_e) => {
  if (souRemoto(_e)) return { error: 'Trocar a foto só funciona no Mac.' };
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: HOME,
    filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  try {
    const f = r.filePaths[0];
    const ext = path.extname(f).slice(1).toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    const b = fs.readFileSync(f);
    if (b.length > 3 * 1024 * 1024) return { error: 'Imagem muito pesada. Use uma menor que 3 MB.' };
    return { dataUrl: 'data:image/' + mime + ';base64,' + b.toString('base64') };
  } catch (e) { return { error: e.message }; }
});

/* ================= contas guardadas: trocar sem refazer login =================
   Cada motor guarda a credencial num arquivo. Guardando uma copia por apelido, da' pra
   alternar entre duas contas ja' logadas so' trocando o arquivo de volta.

   No MAC a credencial do Claude NAO e' arquivo: mora no Chaveiro. Por isso a lista dele fica
   vazia — e a chave continua aqui, vazia, de proposito: quem ler sabe que a ausencia foi
   decidida e nao esquecida. Gravar um ~/.claude/.credentials.json que nunca existiu faria o
   CLI passar a acreditar num token que o Chaveiro nao conhece. */
const CAMINHOS_CRED = {
  claude: [],
  codex: [path.join(HOME, '.codex', 'auth.json')],
};
function arqCred(engine) {
  const lista = CAMINHOS_CRED[engine] || [];
  for (const p of lista) { try { if (fs.existsSync(p)) return p; } catch {} }
  return lista[0];
}
/* Por que este motor NAO troca de conta por arquivo, em portugues. Vale para os quatro
   (listar, salvar, trocar, esquecer): sem barrar tambem o "trocar", um clique solto criaria o
   arquivo do Claude com o token de outra conta. */
function contaSemArquivo(engine) {
  if (motorAcp(engine)) return 'Este painel usa a conta do próprio agente ACP.';
  const caminhos = CAMINHOS_CRED[engine];
  if (!caminhos) return 'Não conheço as contas deste motor.';
  if (!EH_WIN && engine === 'claude') return 'No Mac a conta do Claude fica no Chaveiro, não num arquivo. Use “Trocar de conta” na janela da Conta.';
  // lista de caminhos vazia = de proposito, este motor nao guarda a conta em arquivo. Sem esta
  // linha o motor passava pela peneira e so' era barrado la na frente, com um recado seco.
  if (!caminhos.length) return 'Este motor não guarda a conta num arquivo que eu possa copiar.';
  return '';
}
function trocaDeContaDisponivel(engine) {
  if (contaSemArquivo(engine)) return false;
  const p = arqCred(engine);
  if (!p) return false;
  try { return fs.existsSync(p); } catch { return false; }
}
const PASTA_CONTAS = () => path.join(app.getPath('userData'), 'contas');
function lerCredencial(engine) {
  const p = arqCred(engine);
  if (!p) return null;
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}
function credencialValida(texto) {
  try { const o = JSON.parse(texto); return !!o && typeof o === 'object' && Object.keys(o).length > 0; }
  catch { return false; }
}
/* R1: estes cinco entram por handle(), entao o iPhone tambem os alcanca pelo Wi-Fi. Trocar a
   conta do Mac por um toque no telefone e' exatamente o que nao pode acontecer. */
const SO_NO_MAC = { error: 'Trocar de conta só funciona no Mac.' };

handle('contas:disponivel', (_e, engine) => {
  if (souRemoto(_e)) return { ok: false, motivo: SO_NO_MAC.error };
  const motivo = contaSemArquivo(engine);
  if (motivo) return { ok: false, motivo };
  return trocaDeContaDisponivel(engine)
    ? { ok: true }
    : { ok: false, motivo: 'Não achei uma conta do ' + (engine === 'codex' ? 'Codex' : engine) + ' logada agora para guardar.' };
});

handle('contas:listar', (_e, engine) => {
  if (souRemoto(_e)) return [];
  if (contaSemArquivo(engine)) return [];
  const dir = PASTA_CONTAS();
  const out = [];
  const atualTxt = lerCredencial(engine);
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(engine + '__') || !f.endsWith('.json')) continue;
      let apelido; try { apelido = decodeURIComponent(f.slice((engine + '__').length, -5)); } catch { continue; }
      let igualAtual = false;
      try { igualAtual = atualTxt !== null && fs.readFileSync(path.join(dir, f), 'utf8') === atualTxt; } catch {}
      out.push({ apelido, atual: igualAtual });
    }
  } catch {}
  out.sort((a, b) => a.apelido.localeCompare(b.apelido));
  return out;
});

handle('contas:salvar', (_e, { engine, apelido } = {}) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const motivo = contaSemArquivo(engine);
  if (motivo) return { error: motivo };
  const txt = lerCredencial(engine);
  if (!txt || !credencialValida(txt)) return { error: 'Não achei uma conta logada para guardar.' };
  const nome = String(apelido || '').trim().slice(0, 40);
  if (!nome) return { error: 'Dê um apelido para esta conta.' };
  try {
    const dir = PASTA_CONTAS();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, engine + '__' + encodeURIComponent(nome) + '.json'), txt, { mode: 0o600 });
    return { ok: true };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

handle('contas:trocar', (_e, { engine, apelido } = {}) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const motivo = contaSemArquivo(engine);
  if (motivo) return { error: motivo };
  const alvo = path.join(PASTA_CONTAS(), engine + '__' + encodeURIComponent(String(apelido || '')) + '.json');
  const destino = arqCred(engine);
  if (!destino) return { error: 'Não sei onde fica a credencial deste motor.' };
  try {
    if (!fs.existsSync(alvo)) return { error: 'Essa conta não está mais guardada.' };
    const txt = fs.readFileSync(alvo, 'utf8');
    if (!credencialValida(txt)) return { error: 'O arquivo desta conta está corrompido — não vou trocar.' };
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    /* grava em temporario e troca de uma vez: escrever direto podia pegar o CLI no meio de uma
       renovacao de token e deixar o arquivo pela metade. O backup de verdade e' a copia que
       continua guardada em PASTA_CONTAS — nao fica token solto no disco. */
    const tmp = destino + '.tmp';
    fs.writeFileSync(tmp, txt, { mode: 0o600 });
    try { fs.renameSync(tmp, destino); }
    catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      const cod = String(e && (e.code || e.message) || e);
      const porque = (cod === 'EBUSY' || cod === 'EPERM' || cod === 'EACCES') ? 'o arquivo está em uso' : cod;
      return { error: 'Não consegui trocar a credencial agora (' + porque + '). Tente de novo.' };
    }
    esquecerUso(engine);
    return { ok: true };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

handle('contas:esquecer', (_e, { engine, apelido } = {}) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const motivo = contaSemArquivo(engine);
  if (motivo) return { error: motivo };
  try {
    fs.unlinkSync(path.join(PASTA_CONTAS(), engine + '__' + encodeURIComponent(String(apelido || '')) + '.json'));
    return { ok: true };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

/* Trocar o arquivo da credencial nao adianta NADA com o app-server velho de pe: ele leu a
   conta quando subiu e segue respondendo por ela. Aqui o processo do destino LOCAL cai, para
   o proximo pedido subir outro ja com a conta nova. A VPS nao entra: la a conta e' do
   servidor, e derrubar o app-server de la nao troca conta nenhuma aqui. */
handle('codex:reiniciar', async (_e) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const c = conexaoCodex('local');
  const p = c.proc;
  /* limpa o estado do destino ANTES de matar, para o processo NOVO nascer limpo:
     - buf: meia linha de JSON do processo velho grudaria na primeira linha do novo;
     - pend: quem esperava resposta precisa saber que ela nunca vem. */
  c.proc = null; c.ready = null; c.buf = '';
  for (const [, pend] of c.pend) { try { pend.reject(new Error('o Codex foi reiniciado para trocar de conta')); } catch {} }
  c.pend.clear();
  /* pedido de permissao do processo VELHO: o rpcId dele nao existe no novo, e responder depois
     so' devolveria erro. Some junto com o processo. */
  for (const [k, a] of pendingApprovals) if (a && a.destino === 'local') pendingApprovals.delete(k);
  /* painel que vivia no processo velho perde a thread: a proxima mensagem abre outra. A janela que trocou a conta
     ja desligou os paineis dela; os das OUTRAS janelas, e quem ainda estava no meio de uma resposta, so ficam sabendo por aqui. */
  limparPaineisCodex('local', (paneId) => { const w = janelaDoId(paneId); return !!(w && _e && _e.sender && (w.webContents !== _e.sender || codex.paneTurn.has(paneId))); });
  if (!p) return { ok: true };
  /* O 'close' registrado no codexStart nao confere se quem caiu ainda e' o processo atual: se
     ele disparasse depois de o Codex NOVO ja estar de pe, apagaria o processo novo e o chat
     ficaria em "Ligando o Codex..." para sempre. Por isso o ouvinte sai ANTES de matar.
     Nao emito 'engine-down' de proposito: la a tela diz "a conexao caiu", e aqui a queda foi
     de proposito — quem chama ja desligou os paineis antes. */
  try { p.removeAllListeners('close'); } catch {}
  await new Promise((r) => {
    let feito = false;
    const fim = () => { if (feito) return; feito = true; clearTimeout(prazo); r(); };
    const prazo = setTimeout(fim, 4000);   // nao trava a tela se ele emperrar
    p.once('close', fim);
    matarGrupoExtra(p);   // mata o grupo: filho de comando/sandbox nao pode sobrar orfao
  });
  // pelo prazo pode ter escapado sem passar pelo 'close': solta o ouvinte do processo velho
  // pra ele nao continuar despejando resposta na fila do novo, e insiste na morte dele
  try { p.stdout.removeAllListeners('data'); } catch {}
  if (p.exitCode === null && p.signalCode === null) { try { p.kill('SIGKILL'); } catch {} }
  return { ok: true };
});

const EXT_IMG = ['png','jpg','jpeg','gif','webp','bmp','heic','svg'];
/* o que estiver na area de transferencia: arquivos copiados no Finder ou imagem/print */
function arquivosColados() {
  const achados = [];
  try {
    const buf = clipboard.readBuffer('NSFilenamesPboardType');
    if (buf && buf.length) {
      const txt = buf.toString('utf8');
      for (const m of txt.matchAll(/<string>([^<]+)<\/string>/g)) achados.push(m[1]);
    }
  } catch {}
  if (!achados.length) {
    for (const fmt of ['public.file-url', 'text/uri-list']) {
      try {
        const u = clipboard.read(fmt);
        if (u) for (const linha of String(u).split(/\r?\n/)) {
          const l = linha.trim();
          if (l.startsWith('file://')) achados.push(decodeURIComponent(l.replace(/^file:\/\//, '')));
        }
      } catch {}
    }
  }
  return [...new Set(achados)].filter(f => { try { return fs.existsSync(f); } catch { return false; } });
}

const EXT_VIS_IMG = ['png','jpg','jpeg','gif','webp','bmp','svg'];
const { criar: criarRevisao, motivo: motivoArquivo } = require('./revisao-arquivos');
const revisaoArquivos = criarRevisao();
handle('arquivo:revisar', (_e, file) => revisaoArquivos.abrir(file));
handle('arquivo:revisaoConferir', (_e, o) => revisaoArquivos.conferir(o));
// Canal interno do servidor HTTP; nao e um comando disponivel pelo WebSocket.
handle('arquivo:revisaoConteudo', (_e, o) => revisaoArquivos.conteudo(o));
handle('arquivo:ver', (_e, file) => {
  try {
    const st = fs.statSync(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    const base = { path: file, nome: path.basename(file), ext, bytes: st.size };
    if (EXT_VIS_IMG.includes(ext) && st.size <= 25 * 1024 * 1024) {
      const mime = ext === 'jpg' ? 'jpeg' : ext === 'svg' ? 'svg+xml' : ext;
      base.tipo = 'imagem';
      base.dados = 'data:image/' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
    } else if (st.size <= 600 * 1024 && /^(txt|md|json|js|ts|py|html|css|csv|log|sh|yml|yaml|toml|xml)$/.test(ext)) {
      base.tipo = 'texto';
      base.dados = fs.readFileSync(file, 'utf8');
    } else {
      base.tipo = 'outro';
    }
    return base;
  } catch (e) { return { erro: motivoArquivo(e), path: file, nome: path.basename(file) }; }
});

/* ---------- o mesmo visor, mas para arquivo que mora NA VPS ----------
   Um comando so: confere que existe, diz o tamanho e — so se couber no MESMO teto do ramo
   local — manda o conteudo em base64 (que serve pra imagem e pra texto, sem se preocupar com
   codificacao). Quem nao cabe, ou nao e de um tipo que a tela sabe abrir, volta como 'outro'
   sem gastar rede. O "exit 0" no fim e o que impede um "nao cabe" de virar codigo de erro e
   ser lido como falha de conexao.
   Handler NOVO de proposito: o lerArquivoRemoto devolve {content} e o visor espera
   {nome,bytes,tipo,dados} — plugado direto, o titulo sairia "undefined ·". */
async function verArquivoRemoto(f) {
  const r = partesRemoto(f);
  const nome = path.posix.basename(String(f || ''));
  if (!r) return { erro: 'servidor desconhecido', path: f, nome };
  const alvo = r.caminho;
  const ext = path.posix.extname(alvo).slice(1).toLowerCase();
  const ehImg = EXT_VIS_IMG.includes(ext);
  const teto = ehImg ? 25 * 1024 * 1024 : /^(txt|md|json|js|ts|py|html|css|csv|log|sh|yml|yaml|toml|xml)$/.test(ext) ? 600 * 1024 : 0;
  const q = aspaSh(alvo);
  const script = '[ -e ' + q + ' ] || { echo COCKPIT_SEM_ARQUIVO; exit 0; }; '
    + 't=$(stat -c %s -- ' + q + ' 2>/dev/null || echo -1); '
    + "printf 'COCKPIT_TAM %s\\n' \"$t\"; "
    + (teto > 0 ? '[ -f ' + q + ' ] && [ "$t" -ge 0 ] && [ "$t" -le ' + teto + ' ] && base64 -w0 -- ' + q + '; ' : '')
    + 'exit 0';
  // 60s, nao os 20s das outras: imagem de 25 MB vira ~34 MB em base64 e nao cabe no tempo curto
  const rr = await noServidorSsh(r, script, 60000);
  if (rr.error) return { erro: rr.error, path: f, nome };
  const bruto = String(rr.out || '');
  if (bruto.startsWith('COCKPIT_SEM_ARQUIVO')) return { erro: 'Não achei este arquivo no servidor.', path: f, nome };
  const quebra = bruto.indexOf('\n');
  const bytes = Number(((quebra >= 0 ? bruto.slice(0, quebra) : bruto).match(/^COCKPIT_TAM\s+(-?\d+)/) || [])[1]);
  if (!Number.isFinite(bytes) || bytes < 0) return { erro: 'Não consegui ler este arquivo no servidor.', path: f, nome };
  const b64 = quebra >= 0 ? bruto.slice(quebra + 1).trim() : '';
  const base = { path: f, nome, ext, bytes, remoto: true };
  if (!b64) { base.tipo = 'outro'; return base; }
  if (ehImg) {
    const mime = ext === 'jpg' ? 'jpeg' : ext === 'svg' ? 'svg+xml' : ext;
    base.tipo = 'imagem';
    base.dados = 'data:image/' + mime + ';base64,' + b64;
    return base;
  }
  base.tipo = 'texto';
  try { base.dados = Buffer.from(b64, 'base64').toString('utf8'); }
  catch { return { erro: 'A resposta do servidor veio corrompida.', path: f, nome }; }
  return base;
}
handle('arquivo:verVps', (_e, f) => (ehRemoto(f) ? verArquivoRemoto(f) : { erro: 'esse caminho não é da VPS', path: f, nome: String(f || '') }));

/* ---------- terminal embutido entrando na VPS ----------
   Host e usuario NAO saem do renderer: eles moram no SERVIDORES aqui do main, e e daqui que a
   linha e montada. O embrulho vai com aspas SIMPLES (aspaSh) e nao com JSON.stringify: com
   aspas duplas o $SHELL seria expandido AQUI no Mac e o comando mandaria "exec /bin/zsh" para
   um servidor cujo shell e o bash. */
handle('term:linhaShell', (_e, cwd) => {
  if (!ehRemoto(cwd)) return { error: 'essa pasta não é da VPS' };
  const r = partesRemoto(cwd);
  if (!r) return { error: 'servidor desconhecido' };
  const dir = aspaSh(r.caminho);
  /* Duas camadas, e a segunda foi MEDIDA na VPS dele em 08/09/2026: o ~/.bashrc de la tem um
     `cd /opt/app/trabalho` FIXO (linha 119), que roda depois do nosso cd e o desfazia — o
     terminal abria sempre na mesma pasta, fosse qual fosse o painel. O PROMPT_COMMAND roda
     DEPOIS do rc, pouco antes do primeiro prompt, e se apaga na mesma linha para nao repetir a
     cada comando. O `cd` de antes fica porque vale para shell que nao usa PROMPT_COMMAND.
     Pasta que sumiu nao pode deixar o terminal sem abrir: cai na home e avisa na propria tela. */
  const dentro = 'cd -- ' + dir + ' 2>/dev/null || echo "[essa pasta não existe aí — abrindo na home]"; '
    + 'exec env PROMPT_COMMAND=' + aspaSh('cd -- ' + dir + ' 2>/dev/null; unset PROMPT_COMMAND') + ' "$SHELL" -l';
  const linha = 'ssh -t -o BatchMode=yes -o ConnectTimeout=12 ' + r.host + ' ' + aspaSh(linhaNoServidor(r, dentro));
  return { linha, titulo: (r.nome || 'VPS') + ' — ' + (r.caminho.split('/').filter(Boolean).pop() || '/') };
});

handle('clipboard:anexos', () => {
  const arquivos = arquivosColados();
  if (arquivos.length) return { arquivos };
  try {
    const img = clipboard.readImage();
    if (img && !img.isEmpty()) {
      const dir = path.join(app.getPath('userData'), 'colados');
      fs.mkdirSync(dir, { recursive: true });
      const nome = 'colado-' + Date.now() + '.png';
      const destino = path.join(dir, nome);
      fs.writeFileSync(destino, img.toPNG());
      return { arquivos: [destino] };
    }
  } catch (e) {
    // R2-037: disco cheio ou pasta sem permissão não pode virar "nada pra colar" em silêncio
    return { arquivos: [], error: e.message };
  }
  return { arquivos: [] };
});

/* ---------- quadro branco: o desenho vira PNG + JSON aqui no Mac ----------
   O telefone TAMBEM salva: nao ha janela do sistema envolvida, so escrita numa pasta nossa.
   Em troca, nada do que chega vira caminho: o nome do arquivo e montado aqui dentro, e o
   conteudo e conferido byte a byte antes de virar arquivo. */
const PASTA_QUADROS = () => path.join(app.getPath('userData'), 'quadros');
const QUADRO_MAX_PNG = 12 * 1024 * 1024;   // ja decodificado
const QUADRO_MAX_CENA = 2 * 1024 * 1024;   // o JSON da cena, em texto
const SELO_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function carimboQuadro() {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate())
    + '_' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds());
}
function cenaEmTexto(cena) {
  const t = JSON.stringify(cena && typeof cena === 'object' && !Array.isArray(cena)
    ? cena : { v: 1, formas: [], setas: [] });
  return t.length > QUADRO_MAX_CENA ? null : t;
}

handle('quadro:salvar', (_e, { png, cena, notas } = {}) => {
  try {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(png || ''));
    if (!m) return { error: 'o desenho não veio como PNG' };
    const cru = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
    // a assinatura do PNG. Sem isto, qualquer base64 viraria um arquivo .png mentiroso
    if (cru.length < 8 || !cru.subarray(0, 8).equals(SELO_PNG)) return { error: 'o desenho não é um PNG' };
    if (cru.length > QUADRO_MAX_PNG) return { error: 'o desenho ficou grande demais' };
    const texto = cenaEmTexto(cena);
    if (texto == null) return { error: 'o desenho tem peças demais' };
    const dir = PASTA_QUADROS();
    fs.mkdirSync(dir, { recursive: true });
    let base = 'quadro-' + carimboQuadro(), n = 2;
    while (fs.existsSync(path.join(dir, base + '.png'))) base = 'quadro-' + carimboQuadro() + '-' + (n++);
    const alvoPng = path.join(dir, base + '.png');
    const alvoJson = path.join(dir, base + '.json');
    fs.writeFileSync(alvoPng, cru);
    fs.writeFileSync(alvoJson, texto, 'utf8');
    // o desenho em texto, que vai anexado ao chat junto da imagem
    let alvoNotas = '';
    if (typeof notas === 'string' && notas.trim()) fs.writeFileSync(alvoNotas = path.join(dir, base + '.md'), notas.slice(0, QUADRO_MAX_CENA), 'utf8');
    anota('quadro salvo', alvoPng);
    return { png: alvoPng, json: alvoJson, ...(alvoNotas ? { notas: alvoNotas } : {}) };
  } catch (e) { return { error: e.message }; }
});

handle('quadro:rascunhoGravar', (_e, { cena, enviadoEm } = {}) => {
  try {
    /* o carimbo "este desenho JA foi mandado pro chat" viaja junto com a cena.
       Sem ele o rascunho de ontem ressuscitava amanha e ia colado no fluxo novo. */
    const marca = Number(enviadoEm) || 0;
    const texto = cenaEmTexto(marca && cena && typeof cena === 'object' && !Array.isArray(cena)
      ? { ...cena, enviadoEm: marca } : cena);
    if (texto == null) return { error: 'o desenho tem peças demais' };
    const dir = PASTA_QUADROS();
    fs.mkdirSync(dir, { recursive: true });
    // gravarSeguro grava num .tmp e troca o nome: nunca fica meio arquivo
    return gravarSeguro(path.join(dir, 'rascunho.json'), texto) ? { ok: true } : { error: 'não consegui gravar o rascunho' };
  } catch (e) { return { error: e.message }; }
});

/* pedido do Claude pra abrir o quadro: a skill planejar-sistema grava o desenho no rascunho e
   cria o arquivo "pedido-abrir". Aqui o app manda o menu 'quadro' pro renderer e SO apaga o
   pedido quando o renderer confirma que abriu de verdade (handshake em quadro:abriuResultado,
   logo abaixo). Sem confirmacao — por exemplo sem nenhum painel em foco, focusPane null — o
   pedido fica vivo e tenta de novo no proximo ciclo. R2-025: antes apagava e logava sucesso
   mesmo quando nada abria na tela. */
const PEDIDO_QUADRO_TETO_MS = 5 * 60 * 1000;   // 5 min tentando: depois disso desiste e avisa no log
function vigiarPedidoDoQuadro() {
  setInterval(() => {
  try {
    const pedido = path.join(PASTA_QUADROS(), 'pedido-abrir');
    if (!fs.existsSync(pedido) || !win || win.isDestroyed()) return;
    const idade = Date.now() - fs.statSync(pedido).mtimeMs;
    if (idade > PEDIDO_QUADRO_TETO_MS) {
      // ninguem confirmou por 5 min (provavel nenhum painel em foco): desiste, nao fica tentando pra sempre
      fs.unlinkSync(pedido);
      anota('quadro NAO abriu a pedido do Claude (sem painel em foco por 5 min) — pedido descartado', pedido);
      return;
    }
    /* o pedido traz a conversa que desenhou: o quadro abre no chat dela, na janela em que ela esta.
       Pedido sem conversa conhecida: vale o chat em foco, como sempre foi. */
    const dono = donoDoFio.get(fs.readFileSync(pedido, 'utf8').trim());
    const w = dono && paneVivo(dono.paneId) && !/^w/.test(dono.paneId) ? janelaDoId(dono.paneId) : null;
    if (w) w.webContents.send('menu', 'quadro:' + dono.paneId); else win.webContents.send('menu', 'quadro');
  } catch {}
  }, 1500);
}

handle('quadro:abriuResultado', (_e, ok) => {
  if (!ok) return { ok: false };
  try {
    const pedido = path.join(PASTA_QUADROS(), 'pedido-abrir');
    if (fs.existsSync(pedido)) { fs.unlinkSync(pedido); anota('quadro aberto a pedido do Claude', pedido); }
  } catch {}
  return { ok: true };
});

handle('quadro:rascunhoLer', () => {
  try {
    const arq = path.join(PASTA_QUADROS(), 'rascunho.json');
    if (!fs.existsSync(arq)) return { cena: null };
    const c = JSON.parse(fs.readFileSync(arq, 'utf8'));
    const ok = c && typeof c === 'object' && !Array.isArray(c);
    // enviadoEm sai NO MESMO NIVEL de cena: e assim que o quadro.js le (r.enviadoEm)
    return { cena: ok ? c : null, enviadoEm: (ok && Number(c.enviadoEm)) || 0 };
  } catch { return { cena: null, enviadoEm: 0 }; }   // rascunho quebrado nunca derruba a abertura do quadro
});

/* ---------- imagem (ou video curto) que a TELA gerou vira arquivo em colados/ ----------
   Foto da webcam e recorte da tela nascem como base64 dentro da janela; aqui viram arquivo
   de verdade, no mesmo lugar do print colado (e com a mesma faxina de 7 dias).
   O telefone tambem pode gravar: nao ha janela do sistema envolvida, so escrita numa pasta
   nossa. Em troca, NADA do que chega vira caminho — o nome e montado aqui dentro — e o
   conteudo e conferido byte a byte, igual ao quadro:salvar. Sem essa conferencia qualquer
   base64 viraria um ".png" mentiroso.
   Os dois tetos saem do MESMO lugar: o quadro de 8 MB do WebSocket do telefone (o maxPayload
   em servidor-web.js). Tudo que o celular manda viaja dentro de UMA mensagem desse tamanho;
   passou disso, o ws corta a conexao ANTES de chegar aqui — ele ve o app reconectando e o
   anexo sumir, sem erro nenhum. Por isso o teto do texto e' o quadro menos uma folga para o
   resto do JSON (nome do comando, id, prefixo), e o teto dos bytes e' esse mesmo numero
   desfeito do base64 (que engorda um terco). Antes o teto do texto era 9 MB, MAIOR que o
   quadro: o arquivo entre 8 e 9 MB derrubava a conexao em vez de voltar com um erro legivel.
   Video grande nao passa por aqui: vai pela rota POST /upload do servidor-web.js, que grava
   em pedacos, sem base64. Este caminho continua sendo o da imagem colada e do arquivo pequeno. */
const WS_QUADRO = 8 * 1024 * 1024;                 // tem de bater com o maxPayload do servidor-web.js
const IMG_MAX_TXT = WS_QUADRO - 64 * 1024;         // o que sobra do quadro para o texto em base64
const IMG_MAX = Math.floor(IMG_MAX_TXT / 4) * 3;   // o mesmo teto, ja desfeito do base64 (~6 MB)
const ERRO_GRANDE = 'arquivo grande demais para mandar por aqui (o limite é ~6 MB)';
const SELO_JPG = Buffer.from([0xff, 0xd8, 0xff]);
const SELO_EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);   // inicio do webm (e do mkv)
/* Que tipo os BYTES dizem ser — nunca o que o texto promete. Imagem e video moram na mesma
   funcao porque o mp4, o mov do iPhone e a foto HEIC usam a MESMA caixa ("ftyp"): separar
   daria duas funcoes lendo os mesmos 12 primeiros bytes. */
function tipoDoAnexo(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(SELO_PNG)) return 'png';
  if (buf.length >= 3 && buf.subarray(0, 3).equals(SELO_JPG)) return 'jpg';
  if (buf.length >= 6 && ['GIF87a', 'GIF89a'].includes(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  // WEBP: "RIFF" ....(4 bytes de tamanho).... "WEBP"
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF'
    && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.length >= 4 && buf.subarray(0, 4).equals(SELO_EBML)) return 'webm';
  /* Caixa ISO: os bytes 4 a 8 sao "ftyp" e a marca logo depois diz qual e. "qt" e o video do
     iPhone (mov), heic/heix/mif1/msf1 e a foto do iPhone, o resto dessa caixa e mp4. */
  if (buf.length >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') {
    const marca = buf.subarray(8, 12).toString('latin1');
    if (marca.startsWith('qt')) return 'mov';
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(marca)) return 'heic';
    return 'mp4';
  }
  return '';
}
const TIPO_VIDEO = ['mp4', 'mov', 'webm'];
handle('imagem:salvar', (_e, { dados, prefixo } = {}) => {
  try {
    const cru = String(dados || '');
    if (cru.length > IMG_MAX_TXT) return { error: ERRO_GRANDE };
    const m = /^data:(image|video)\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(cru);
    if (!m) return { error: 'isso não chegou como imagem nem como vídeo' };
    const bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (bytes.length > IMG_MAX) return { error: ERRO_GRANDE };
    const tipo = tipoDoAnexo(bytes);
    /* O que o texto DIZ ser tem de bater com o que os bytes SAO — mas quem manda na extensao
       do arquivo e a leitura dos bytes, nunca o rotulo que veio de fora: o iPhone chama o
       mesmo .mov ora de video/quicktime, ora de video/mp4, e a foto ora de jpeg, ora de jpg. */
    const familia = tipo ? (TIPO_VIDEO.includes(tipo) ? 'video' : 'image') : '';
    if (familia !== m[1]) {
      return { error: m[1] === 'video' ? 'isso não é um vídeo de verdade' : 'isso não é uma imagem de verdade' };
    }
    const dir = path.join(app.getPath('userData'), 'colados');
    fs.mkdirSync(dir, { recursive: true });
    const base = String(prefixo || 'imagem').replace(/[^\w-]/g, '').slice(0, 24) || 'imagem';
    let carimbo = Date.now();
    let destino = path.join(dir, base + '-' + carimbo + '.' + tipo);
    while (fs.existsSync(destino)) destino = path.join(dir, base + '-' + (++carimbo) + '.' + tipo);
    fs.writeFileSync(destino, bytes, { flag: 'wx' });
    return { arquivo: destino };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

handle('anexo:ler', (_e, file) => {
  try {
    const st = fs.statSync(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    const base = { path: file, nome: path.basename(file), ext, bytes: st.size };
    if (EXT_IMG.includes(ext) && st.size <= 8 * 1024 * 1024) {
      const mime = ext === 'jpg' ? 'jpeg' : ext === 'svg' ? 'svg+xml' : ext;
      base.mini = 'data:image/' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
    }
    return base;
  } catch (e) { return { path: file, nome: path.basename(file), erro: e.message }; }
});

handle('dialog:pickFiles', async (_e, kind) => {
  if (souRemoto(_e)) return [];
  const opt = { properties: ['multiSelections'], defaultPath: HOME };
  if (kind === 'folder') opt.properties = ['openDirectory'];
  // 26/09: "Anexar arquivo" do + é uma janela só para tudo — arquivo, pasta, vídeo, vários juntos
  else if (kind === 'tudo') opt.properties.push('openFile', 'openDirectory');
  else opt.properties.push('openFile');
  if (kind === 'image') opt.filters = [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'] }];
  const r = await dialog.showOpenDialog(win, opt);
  return r.canceled ? [] : r.filePaths;
});

/* 26/09: "Recortar a tela" saiu do app (ele tira print com o atalho do Mac). */

/* ===================== texto que está DENTRO da imagem (OCR local) =====================
   Print de erro, foto de um papel, tabela num screenshot: em vez de ele redigitar, o texto
   sai da imagem e cai no campo, para editar antes de mandar.

   Reescrita, nao port: no fork de origem isto e' PowerShell chamando o Windows.Media.Ocr, que
   nao existe aqui. No Mac quem le e' a Vision da Apple, num binario Swift proprio
   (voz/ocr-vision.swift), compilado UMA vez e comitado — mesmo trato do ditado-vivo. Roda
   AQUI DENTRO: sem rede, sem conta, sem pacote de idioma para instalar, ~1 s.
   Tambem sai a reducao para 2600 px que o fork fazia: a Vision nao tem esse teto.

   Entra por handle(): e' leitura, e o telefone ja le arquivo deste Mac pelos canais que
   existem. R7: pasta/arquivo da VPS nao passa por aqui — quem le disco e' este Mac. */
const OCR_BIN = app.isPackaged
  ? path.join(process.resourcesPath, 'ocr-vision')
  : path.join(__dirname, 'voz', 'ocr-vision');
const OCR_MAX = 40 * 1024 * 1024;
handle('ocr:ler', async (_e, { arquivo } = {}) => {
  if (process.platform !== 'darwin') return { error: 'o OCR local só existe no Mac' };
  const f = String(arquivo || '');
  if (!f) return { error: 'sem arquivo' };
  if (ehRemoto(f)) return { error: 'esse arquivo está na VPS; o OCR lê imagem que está aqui no Mac' };
  const ext = path.extname(f).slice(1).toLowerCase();
  if (!EXT_IMG.includes(ext) || ext === 'svg') return { error: 'isso não é uma imagem que eu consiga ler' };
  if (!fs.existsSync(OCR_BIN)) return { error: 'falta o programa de OCR no app' };
  try {
    const st = fs.statSync(f);
    if (!st.isFile()) return { error: 'arquivo não encontrado' };
    if (st.size > OCR_MAX) return { error: 'imagem grande demais para o OCR' };
  } catch { return { error: 'arquivo não encontrado' }; }
  const r = await rodar(OCR_BIN, [f], 45000);
  const texto = String(r.out || '').replace(/\r/g, '').trim();
  if (texto) return { texto };
  const erro = String(r.errout || '').trim();
  // saiu 0 e sem uma palavra: a imagem simplesmente nao tem texto
  if (!r.err && !erro) return { error: 'não achei texto nessa imagem' };
  const motivo = /nao consegui abrir/i.test(erro) ? 'não consegui abrir essa imagem'
    : /a leitura falhou/i.test(erro) ? 'a leitura da imagem falhou'
    : erro ? 'o OCR falhou (' + erro.replace(/\s+/g, ' ').slice(0, 120) + ')'
    : 'o OCR não respondeu em 45 s';
  return { error: motivo };
});

/* ======================= aparência =======================
   Redesenho de 25/09: os temas Escuro/Claro/Jornal viraram Aparência: Automática / Clara /
   Escura (cfg.tema = 'auto' | 'clara' | 'escura'; o que estava salvo com o nome antigo vale
   pelo mais proximo, e o Jornal, que era claro, vira Clara). Quem pinta a tela e o renderer
   (aparencia.js). Aqui o que muda e o nativeTheme do Electron: com ele a barra de rolagem
   nativa, os semaforos, os menus do sistema e o prefers-color-scheme da pagina acompanham a
   escolha — Escura forca escuro mesmo com o Mac claro, Automatica devolve para o Mac. */
function aparenciaDe(t) {
  if (t === 'escura' || t === 'escuro') return 'escura';
  if (t === 'jornal') return 'jornal';
  if (t === 'clara' || t === 'claro') return 'clara';
  return 'auto';
}
const FONTE_DO_TEMA = { auto: 'system', clara: 'light', escura: 'dark', jornal: 'light' };
let temaDaJanela = 'auto';
function aplicarAparenciaNativa(t) {
  try {
    temaDaJanela = aparenciaDe(t);
    const fonte = FONTE_DO_TEMA[temaDaJanela];
    if (nativeTheme && nativeTheme.themeSource !== fonte) nativeTheme.themeSource = fonte;
  } catch (e) { anota('nao consegui acertar a aparencia do Mac:', e && e.message); }
}
/* O fundo que a janela mostra ANTES da pagina pintar (e nas bordas ao redimensionar): o mesmo
   --bg-content dos tokens do tema que vai abrir. Com o #1e1e1e fixo de antes, quem usa claro via
   um clarao escuro a cada abertura. */
function fundoDaJanela() {
  try { return nativeTheme && !nativeTheme.shouldUseDarkColors ? (temaDaJanela === 'jornal' ? '#F4ECD8' : '#FFFFFF') : '#161617'; } catch { return '#161617'; }
}

/* ======================= tela viva =======================
   A tela (pasta renderer) deixou de ser lida de dentro do app.asar: o pacote so e relido quando
   o app abre, entao qualquer ajuste de tela pedia fechar o Cockpit e derrubar as conversas.
   Agora ela e lida de uma copia em <dados>/tela-viva/renderer. Trocar um arquivo ali e
   recarregar a tela basta. O motor (este arquivo) e o preload continuam no pacote: mexeu neles,
   reinicia.

   O pacote continua sendo a UNICA verdade. A copia guarda o carimbo (tamanho + data) do app.asar
   de onde saiu; abriu o app com um pacote diferente (alguem publicou do jeito antigo), a copia
   e jogada fora e refeita a partir dele. Por isso quem publica tela a quente grava nos DOIS
   lugares (script publicar-tela.sh): so na copia, a mudanca sumiria no proximo build.

   Qualquer tropeco (disco cheio, copia pela metade) cai para a tela do pacote, como era antes. */
const TELA_VIVA_DIR = () => path.join(app.getPath('userData'), 'tela-viva');
let telaVivaPasta = null;                 // null = usa a tela do pacote
function carimboDoPacote() {
  try {
    const alvo = app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : path.join(__dirname, 'renderer', 'app.js');
    const st = require('original-fs').statSync(alvo);
    return st.size + '-' + Math.round(st.mtimeMs);
  } catch { return ''; }
}
// o pacote de agora nao e o da ultima vez que o app abriu (o carimbo da copia e de antes)
const usaTelaViva = () => app.isPackaged || process.env.COCKPIT_TELA_VIVA === '1';   // rodando da pasta do projeto: ja e a quente
const carimboDaCopia = () => { try { return fs.readFileSync(path.join(TELA_VIVA_DIR(), 'carimbo'), 'utf8').trim(); } catch { return ''; } };
const pacoteMudou = () => usaTelaViva() && !!carimboDaCopia() && carimboDaCopia() !== carimboDoPacote();
function copiarPasta(de, para) {
  fs.mkdirSync(para, { recursive: true });
  for (const item of fs.readdirSync(de, { withFileTypes: true })) {
    const a = path.join(de, item.name), b = path.join(para, item.name);
    if (item.isDirectory()) copiarPasta(a, b); else fs.writeFileSync(b, fs.readFileSync(a));
  }
}
function prepararTelaViva() {
  telaVivaPasta = null;
  if (!usaTelaViva()) return;
  try {
    const raiz = TELA_VIVA_DIR(), pasta = path.join(raiz, 'renderer');
    const carimbo = carimboDoPacote();
    if (!carimbo) return;
    if (carimboDaCopia() !== carimbo || !fs.existsSync(path.join(pasta, 'index.html'))) {
      const nova = raiz + '.nova';
      fs.rmSync(nova, { recursive: true, force: true });
      copiarPasta(path.join(__dirname, 'renderer'), path.join(nova, 'renderer'));
      fs.writeFileSync(path.join(nova, 'carimbo'), carimbo);
      fs.rmSync(raiz, { recursive: true, force: true });
      fs.renameSync(nova, raiz);
      anota('tela viva: copia refeita a partir do pacote', carimbo);
    }
    if (fs.existsSync(path.join(pasta, 'index.html')) && fs.existsSync(path.join(pasta, 'app.js'))) telaVivaPasta = pasta;
  } catch (e) { anota('tela viva: nao deu, uso a tela do pacote:', e); telaVivaPasta = null; }
}
const pastaDaTela = () => telaVivaPasta || path.join(__dirname, 'renderer');
/* Pedido de recarregar vindo de fora (o script de publicar encosta neste arquivo). Quem esta
   ditando ou com um terminal aberto nao e interrompido no meio de nada que se perca: a tela
   guarda os rascunhos antes, e as abas e os chats voltam do config. */
let esperandoRecarga = false;
function vigiarPedidoDeRecarregar() {
  if (!telaVivaPasta) return;
  const pedido = path.join(TELA_VIVA_DIR(), 'recarregar');
  try { if (!fs.existsSync(pedido)) fs.writeFileSync(pedido, ''); } catch {}
  try {
    fs.watchFile(pedido, { interval: 1000 }, (agora, antes) => {
      if (agora.mtimeMs === antes.mtimeMs) return;
      /* Recarregar com agente trabalhando corta o fio entre ele e a tela: o chat parece ter parado
         "do nada" (o agente segue la atras, sem ninguem ouvindo). Espera o turno acabar, ate 15 min. */
      if (esperandoRecarga) return;   // varios pedidos juntos viram uma recarga so
      esperandoRecarga = true;
      const limite = Date.now() + 15 * 60 * 1000;
      const aguardar = () => {
        let ocupado = false;
        try { for (const st of claudePanes.values()) if (st && st.rodando) { ocupado = true; break; } } catch {}
        try { if (codex.paneTurn.size) ocupado = true; } catch {}
        if (ocupado && Date.now() < limite) { setTimeout(aguardar, 3000); return; }
        esperandoRecarga = false;
        anota('tela viva: recarregando a pedido');
        recarregarTelas();
      };
      aguardar();
    });
  } catch (e) { anota('tela viva: nao consegui vigiar o pedido de recarregar:', e); }
}
function recarregarTelas() {
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (w.isDestroyed() || !/\/renderer\/index\.html/.test(w.webContents.getURL())) continue;
      w.webContents.executeJavaScript("try{window.dispatchEvent(new Event('cockpit:salvar-rascunhos'))}catch(e){}", true)
        .catch(() => {}).then(() => setTimeout(() => { try { if (!w.isDestroyed()) w.webContents.reloadIgnoringCache(); } catch {} }, 150));
    } catch {}
  }
}

/* ======================= janela ======================= */
/* menu do botao direito e links de uma janela (principal ou extra) */
function ligarMenuELinks(w) {
  // menu do botao direito: copiar, colar, procurar, etc. — o do sistema mesmo
  w.webContents.on('context-menu', (_ev, props) => {
    const itens = [];
    const temSelecao = !!(props.selectionText && props.selectionText.trim());
    const podeEditar = props.isEditable;

    if (props.linkURL) {
      itens.push({ label: 'Abrir link no navegador', click: () => abrirLinkExterno(props.linkURL) });
      itens.push({ label: 'Copiar o endereço do link', click: () => clipboard.writeText(props.linkURL) });
      itens.push({ type: 'separator' });
    }
    if (podeEditar) {
      itens.push({ role: 'undo', label: 'Desfazer' });
      itens.push({ role: 'redo', label: 'Refazer' });
      itens.push({ type: 'separator' });
      itens.push({ role: 'cut', label: 'Recortar' });
    }
    itens.push({ role: 'copy', label: 'Copiar', enabled: temSelecao });
    if (podeEditar) itens.push({ role: 'paste', label: 'Colar' });
    if (podeEditar) itens.push({ role: 'selectAll', label: 'Selecionar tudo' });
    else if (temSelecao) itens.push({ role: 'selectAll', label: 'Selecionar tudo' });

    if (temSelecao) {
      const t = props.selectionText.trim().slice(0, 120);
      itens.push({ type: 'separator' });
      itens.push({ label: 'Procurar no Google', click: () => abrirLinkExterno('https://www.google.com/search?q=' + encodeURIComponent(t)) });
      // se o que ele marcou parece um caminho de arquivo, deixo abrir no Finder
      if (/^[~/][^\n]{2,}$/.test(t)) {
        itens.push({ label: 'Mostrar no Finder', click: () => shell.showItemInFolder(t.replace(/^~/, HOME)) });
      }
    }
    itens.push({ type: 'separator' });
    itens.push({ label: 'Recarregar a tela', click: () => w.webContents.reload() });
    itens.push({ label: 'Ferramentas de desenvolvedor', click: () => w.webContents.toggleDevTools() });

    Menu.buildFromTemplate(itens).popup({ window: w });
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) abrirLinkExterno(url);
    return { action: 'deny' };
  });
  // clicar num link nunca troca a tela do app: abre no navegador.
  // O file:// ficava LIBERADO aqui, e era por isso que arrastar um arquivo e soltar fora da
  // caixa de texto fazia o Cockpit "sumir": a janela navegava para o arquivo e a interface
  // inteira era trocada pelo conteudo dele. Agora nada navega; arquivo abre no Finder.
  w.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (/^https?:/i.test(url)) { abrirLinkExterno(url); return; }
    if (url.startsWith('file://')) {
      try { shell.showItemInFolder(decodeURIComponent(url.replace('file://', ''))); } catch {}
    }
  });
}

function createWindow() {
  if (!saindoDoApp) somConclusao.reabrir();
  janelaJaAbriu = true;
  for (const w of [...janelasExtras.values()]) w.destroy();   // sobra da vez passada, se ainda estava fechando
  fechandoTudo = false;
  // antes da janela nascer: assim o prefers-color-scheme da pagina ja chega certo no 1o quadro
  try { aplicarAparenciaNativa(loadConfig().tema); } catch {}
  win = new BrowserWindow({
    width: 1500, height: 900, minWidth: 900, minHeight: 560,
    backgroundColor: fundoDaJanela(),
    titleBarStyle: 'hiddenInset',
    /* Os semaforos moram na barra do topo desde que a barra de titulo saiu (10/09). Redesenho
       (25/09): barra de 52pt, bolinhas de 12 a x=20, centradas na barra. O Electron posiciona o
       QUADRO do botao do Mac, nao a bolinha, e poe o topo dele em y. No macOS 26 o quadro mede
       14x14 (medido numa NSWindow escondida em 26/09: 9,9 / 32,9 / 55,9, todos 14x14), com a
       bolinha de 12 no meio: x=19 poe a bolinha em 20, e y=19 poe o centro em 19+7 = 26, o meio
       dos 52. O passo entre os tres (23) e do sistema: o trafficLightPosition so move o primeiro. */
    // 29/12: barra do topo de 28 (era 40) e a de ícones de 36: a primeira bolinha fica no meio das duas, 7 + 7 = 14 e 11 + 7 = 18
    trafficLightPosition: { x: 11, y: 7 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: true },
  });
  ligarNavegadorInterno(win);
  win.loadFile(path.join(pastaDaTela(), 'index.html'));
  // Automatica e o Mac trocou de claro para escuro (ou ele trocou nos Ajustes): o fundo de
  // reserva da janela acompanha. Um ouvinte por janela, solto quando ela fecha.
  if (nativeTheme && nativeTheme.on) {
    const fundoAcompanha = () => { try { if (win && !win.isDestroyed()) win.setBackgroundColor(fundoDaJanela()); } catch {} };
    nativeTheme.on('updated', fundoAcompanha);
    win.on('closed', () => { try { nativeTheme.removeListener('updated', fundoAcompanha); } catch {} });
  }
  win.on('focus', zerarBadge);   // voltou para a janela: o numero no Dock nao serve mais
  // o ditado precisa do microfone; a pagina e o proprio app, entao o pedido e liberado
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(true));

  /* leva 6 — caixa de entrada. Estes dois ficam AQUI, e nao dentro do ligarInbox(): no Mac o
     app.on('activate') recria a janela quando ele clica no Dock com tudo fechado, e a janela
     nova nasceria sem eles. A cada carga da tela (abertura e ⌘R) tudo que sobrou na caixa e
     anunciado de novo. */
  // ⌘R: a tela nova ainda nao ouve, e nao tem como fechar terminal que ja ficou pra tras (pty orfao)
  win.webContents.on('did-start-loading', () => { subirGeracaoDaTela(win); inboxOuvinte = false; for (const id of [...terms.keys()]) if (janelaDoId(id) === win) termMatar(id); });
  win.webContents.on('did-finish-load', () => { inboxVistos.clear(); });      // e o que sobrou volta a ser anunciado quando ela avisar
  win.webContents.once('did-finish-load', voltarJanelas);

  ligarMenuELinks(win);
  /* Fechar a janela mata na hora TODOS os agentes, sem perguntar: quem estava no meio de uma
     tarefa morre ali. E no Mac o app continua no Dock, entao reabrir traz a tela de volta com
     as conversas paradas e o trabalho perdido. Por isso o aviso: o 'close' ainda da para
     cancelar; o 'closed' logo abaixo ja e depois do estrago. Cmd+Q nao pergunta nada, que ai
     a ordem de sair e clara. Se qualquer coisa der errado aqui, a janela fecha normal: nunca
     prender o usuário dentro do app. */
  win.on('close', (e) => {
    if (saindoDoApp) return;
    let quantos = 0;
    try { quantos = agentesTrabalhando(); } catch { return; }
    if (!quantos) return;
    try {
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Não fechar', 'Fechar mesmo assim'],
        defaultId: 0, cancelId: 0,
        message: quantos === 1 ? '1 agente está trabalhando agora' : quantos + ' agentes estão trabalhando agora',
        detail: 'Fechar agora interrompe o trabalho no meio, e o que estava rodando não volta.',
      });
      if (r !== 1) e.preventDefault();
    } catch {}
  });
  win.on('closed', () => {
    win = null;
    guardarJanelas(); fechandoTudo = true;   // elas fecham junto, mas voltam com a principal
    for (const w of [...janelasExtras.values()]) {   // close, e não destroy: antes de ir, a tela delas guarda o que esperava na fila
      w._pronta = true; try { w.close(); } catch {}
      setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, 1500);
    }
    shutdown();
  });
}

/* quem esta no meio de uma tarefa AGORA: turno do Codex em andamento e painel do Claude que
   recebeu uma mensagem e ainda nao devolveu o fim do turno. Painel aberto e parado nao conta,
   senao o aviso apareceria toda vez que a janela fecha. */
function agentesTrabalhando() {
  let n = detalhesAtivos.size;
  try { n += codex.paneTurn.size; } catch {}
  try { for (const st of claudePanes.values()) if (claudeTrabalhando(st)) n++; } catch {}
  try { n += cli.trabalhando(); } catch {}
  try { n += acp.trabalhando(); } catch {}
  return n;
}
let saindoDoApp = false;

// quantos agentes DESTA janela extra estao no meio de uma tarefa
function agentesDaJanela(n) {
  const pref = 'j' + n + '_';
  let q = 0;
  try { for (const [id, st] of claudePanes) if (String(id).startsWith(pref) && claudeTrabalhando(st)) q++; } catch {}
  try { for (const id of codex.paneTurn.keys()) if (String(id).startsWith(pref)) q++; } catch {}
  return q;
}
// `volta`: a janela que estava aberta antes, no mesmo lugar, com o mesmo numero (o rascunho dela e guardado por numero) e sem tomar a frente
function criarJanelaExtra(inicial, volta) {
  if (!janelaViva(win)) return null;
  while (janelasExtras.has(proximaJanela)) proximaJanela++;
  const n = volta ? volta.n : proximaJanela++;
  const ref = (BrowserWindow.getFocusedWindow() && todasAsJanelas().includes(BrowserWindow.getFocusedWindow())) ? BrowserWindow.getFocusedWindow() : win;
  const b = ref.getBounds();
  const lugar = volta && janelas.cabe(volta.limites, require('electron').screen.getAllDisplays().map((t) => t.workArea)) ? volta.limites
    : { width: Math.min(b.width, 1400), height: Math.min(b.height, 900), x: b.x + 36, y: b.y + 36 };
  const w = new BrowserWindow({
    ...lugar, show: !volta,
    minWidth: 900, minHeight: 560, backgroundColor: fundoDaJanela(),
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 11, y: 7 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: true },
  });
  const wcId = w.webContents.id;
  janelasExtras.set(n, w);
  estadoDaJanela.set(wcId, inicial && typeof inicial === 'object' ? { abas: inicial.abas || [], abaAberta: inicial.abaAberta || 0 } : { abas: [], abaAberta: 0 });
  if (volta) w.once('ready-to-show', () => { if (w.isDestroyed()) return; w.showInactive(); if (janelaViva(win)) win.moveTop(); }); else guardarJanelas();
  ligarNavegadorInterno(w);
  ligarMenuELinks(w);
  w.loadFile(path.join(pastaDaTela(), 'index.html'), { query: { j: String(n) } });
  w.webContents.on('did-start-loading', () => { subirGeracaoDaTela(w); for (const id of [...terms.keys()]) if (janelaDoId(id) === w) termMatar(id); });
  w.on('focus', zerarBadge);
  /* Fechar uma janela extra: 1) pergunta se tem agente trabalhando nela; 2) pede a ela mesma para
     parar os chats e terminais (ela sabe o motor de cada um); 3) se nao responder em 4 s, fecha. */
  w.on('close', (e) => {
    if (saindoDoApp || w._pronta) return;
    e.preventDefault();
    if (w._fechando) return;
    const quantos = agentesDaJanela(n);
    if (quantos) {
      try {
        const r = dialog.showMessageBoxSync(w, {
          type: 'warning', buttons: ['Não fechar', 'Fechar mesmo assim'], defaultId: 0, cancelId: 0,
          message: quantos === 1 ? '1 agente está trabalhando nesta janela' : quantos + ' agentes estão trabalhando nesta janela',
          detail: 'Fechar agora interrompe o trabalho no meio, e o que estava rodando não volta.',
        });
        if (r !== 1) return;
      } catch {}
    }
    w._fechando = true;
    try { w.webContents.send('janela:encerrar'); } catch {}
    setTimeout(() => { w._pronta = true; if (!w.isDestroyed()) w.close(); }, 4000);
  });
  w.on('closed', () => {
    janelasExtras.delete(n); estadoDaJanela.delete(wcId); prefsDaJanela.delete(wcId);
    if (!saindoDoApp) guardarJanelas();   // ele fechou so esta: ela nao volta
  });
  return w;
}
handle('janela:nova', (e, payload) => {
  if (souRemoto(e)) return { ok: false, error: 'Nova janela só abre no Mac.' };
  const w = criarJanelaExtra(payload);
  return { ok: !!w };
});
handle('janela:inicial', (e) => (e && e.sender && estadoDaJanela.get(e.sender.id)) || null);
handle('janela:fecharAgora', (e) => {
  const w = e && e.sender ? [...janelasExtras.values()].find(x => !x.isDestroyed() && x.webContents.id === e.sender.id) : null;
  if (w) { w._pronta = true; w.close(); }
  return { ok: !!w };
});

// "Tela cheia" de uma peça aberta no visor: a janela entra junto, e só sai se foi a peça que pôs
const cheiaPelaPeca = new Set();
function janelaCheia(w, sim) {
  if (!w || w.isDestroyed()) return;
  if (!sim) { if (cheiaPelaPeca.delete(w.id)) w.setFullScreen(false); }
  else if (!w.isFullScreen()) { cheiaPelaPeca.add(w.id); w.setFullScreen(true); }
}
handle('janela:telaCheia', (e, sim) => { if (!souRemoto(e)) janelaCheia(BrowserWindow.fromWebContents(e.sender), !!sim); });

async function shutdown() {
  paneStarts.clear();
  // g3-debate: debate em andamento para junto (o Claude dele e' processo proprio; o Codex cai com o app-server)
  try { debates.stopAll(); } catch {}
  const espera = [somConclusao.fechar()];   // R2-034: promessas do SIGKILL de garantia de cada processo filho
  for (const d of detalhesAtivos.values()) { d.cancelado = true; if (d.cancelar) espera.push(d.cancelar()); }
  for (const controle of nomesAtivos.values()) espera.push(cancelarNomeAtivo(controle));
  espera.push(cli.fechar());   // R3-009: antes rodava solto (fire-and-forget), sem esperar Gemini morrer
  espera.push(acp.fechar());   // R3-009: idem para ACP/Grok
  fecharMestresSsh();   // o mestre do ControlPersist nao fica pendurado depois do app
  for (const id of [...claudePanes.keys()]) espera.push(claudeStop(id));
  for (const id of [...vozAtiva.keys()]) vozMatar(id);
  // R3-009: nao reusa termMatar aqui (so' devolve {ok:true} sincrono) — pega o pty direto
  // e empurra a Promise de matar() pra `espera`, senao o terminal nunca era aguardado
  for (const id of [...terms.keys()]) {
    const p = terms.get(id);
    terms.delete(id);
    if (p) espera.push(Promise.resolve(p.matar()));
  }
  for (const c of codexConns.values()) {
    const proc = c.proc;
    c.proc = null; c.ready = null; c.buf = '';
    for (const [, pending] of c.pend) pending.reject(new Error('A janela do Cockpit foi fechada.'));
    c.pend.clear();
    limparPaineisCodex(c.destino);
    if (proc) espera.push(matarGrupoExtra(proc));   // mata o grupo, nao so' o codex (filho de sandbox pode sobrar)
  }
  // so' agora, com tudo desligado: espera o SIGTERM/SIGKILL de cada processo terminar (ou o
  // teto de 1,5s de cada um) antes do 'before-quit' deixar o Electron fechar o app de vez.
  await Promise.all([...espera, ...gruposEncerrando]);
}

/* ======================= IPC ======================= */
/* A senha fixa do iPhone (senhaWeb) NAO vai junto. Este mesmo comando e servido pelo Wi-Fi
   e o app do celular chama ele assim que abre: quem entrou com a sessao de 8 horas lia ali a
   senha permanente e podia voltar para sempre, mesmo depois de trocar a sessao. A tela do Mac
   nao usa nenhuma destas chaves (quem mostra a senha e o web:estado), entao nada quebra.
   O disco continua com tudo; o que sai daqui e uma copia sem elas. */
handle('config:get', (_e) => {
  const d = { ...loadConfig() };
  for (const k of CHAVES_DO_MAIN) delete d[k];
  // espelho (16/11): o celular fica sabendo que este Mac espelha os chats sem pedir nada a mais
  if (_e && _e.remoto) d.espelhoDoMac = true;
  corrigirPastasSumidas(d);
  if (ehJanelaExtra(_e)) prefsDaJanela.set(_e.sender.id, janelas.retrato(d));
  return d;
});
/* 26/09: recupera somente a mudança conhecida de ~/Desktop/Projetos-claude para ~/Projetos.
   Outras pastas ausentes continuam salvas com o caminho escolhido: subir para um ancestral
   aqui faria o próximo pedido trabalhar silenciosamente em outro projeto. */
function corrigirPastasSumidas(o, fundo = 0) {
  if (!o || typeof o !== 'object' || fundo > 6) return;
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (k === 'cwd' && typeof v === 'string' && v && !/^vps:/.test(v)) o[k] = pastaQueExiste(v);
    else if (v && typeof v === 'object') corrigirPastasSumidas(v, fundo + 1);
  }
}
/* Estas tres chaves quem manda e o main (senha do iPhone e o liga/desliga do Wi-Fi). A tela
   trabalha com uma copia do config lida uma unica vez no boot, entao qualquer gravacao dela
   — e o savePanes() grava a cada chat aberto, fechado ou redimensionado — mandava de volta o
   valor VELHO e apagava a senha e o "ligado". Era por isso que o acesso pelo iPhone se
   desligava sozinho e a senha mudava. Agora estas tres vem sempre do disco. */
const CHAVES_DO_MAIN = ['senhaWeb', 'webLigado', 'webSeguroConfirmado', 'codexApiEnabled', 'codexApiCapUsd'];
/* Estas tres ficam na memoria do main. Antes eu relia o arquivo de 2,2 MB a cada gravacao so
   para busca-las — e o savePanes grava a cada chat aberto ou fechado. Quem escreve nelas e
   sempre o main (senhaDoTelefone e web:ligar), entao a copia na memoria esta sempre certa. */
let chavesDoMain = null;
function lerChavesDoMain() {
  if (chavesDoMain) return chavesDoMain;
  const d = loadConfig();
  chavesDoMain = {};
  for (const k of CHAVES_DO_MAIN) {
    if (Object.prototype.hasOwnProperty.call(d, k)) chavesDoMain[k] = d[k];
  }
  return chavesDoMain;
}
function anotarChaveDoMain(k, v) { lerChavesDoMain(); chavesDoMain[k] = v; }

handle('config:set', (_e, c, origem) => {
  /* o celular nao grava config. Ele trabalha com um retrato antigo da tela, e gravar por
     cima ja apagou as abas do Mac uma vez. O lado do celular ja nao pede mais, mas a trava
     tem de estar AQUI: uma aba velha do Safari em cache continuava conseguindo gravar.
     Responde "ok" e nao grava nada. */
  if (souRemoto(_e)) return true;
  if (ehJanelaExtra(_e)) {   // janela extra: as abas dela vao para o janelas.json; do resto, so o que ela mudou
    if (c && Array.isArray(c.abas)) { estadoDaJanela.set(_e.sender.id, { abas: c.abas, abaAberta: c.abaAberta || 0 }); guardarJanelas(); }
    return somarPrefs(_e.sender, c);
  }
  const novo = (c && typeof c === 'object') ? { ...c } : {};
  const donas = lerChavesDoMain();
  for (const k of CHAVES_DO_MAIN) {
    if (Object.prototype.hasOwnProperty.call(donas, k)) novo[k] = donas[k];
    else delete novo[k];
  }
  /* `origem` so vem de dentro do Mac (o preload passa). Sem ela, uma gravacao que perde aba
     e barrada. O numero de abas devolvidas volta pra tela poder dar o recado. */
  const devolvidas = saveConfig(novo, origem);
  if (devolvidas < 0) return { ok: false, error: 'Não consegui salvar as abas e preferências no disco. O arquivo anterior foi preservado.' };
  // a Aparencia escolhida nos Ajustes vale tambem para o que e nativo (so troca se mudou)
  aplicarAparenciaNativa(novo.tema);
  avisarExtras(novo);
  return { ok: true, abasDevolvidas: devolvidas };
});
handle('sys:home', () => HOME);
// o que a tela precisa do pessoal.json: se tem servidor, os atalhos de pasta dele e o nome no vault
// a versão sai do package.json ao lado do código: app.getVersion() devolve a do Electron quando o programa abre por um arquivo
const VERSAO_DO_APP = (() => { try { return String(require('./package.json').version || ''); } catch { return ''; } })();
handle('sys:pessoal', () => ({
  versao: VERSAO_DO_APP,
  servidor: !!SERVIDORES.vps,
  pastasServidor: SERVIDORES.vps ? listaPessoal('pastasServidor') : [],
  nome: typeof PESSOAL.nome === 'string' ? PESSOAL.nome : '',
  // o endereço com cadeado do celular (Tailscale): é de cada um, por isso não vai cravado no código
  ...(typeof PESSOAL.linkCelular === 'string' && /^https:\/\//.test(PESSOAL.linkCelular) ? { linkCelular: PESSOAL.linkCelular } : {}),
}));

/* Escolher pasta sem um ponto de partida cai na home, e de la sao 3 cliques ate os projetos.
   O padrao passa a ser a pasta dos projetos do Claude, que e de onde quase toda aba nasce. */
const PASTA_PROJETOS = path.join(HOME, 'Projetos');   // 26/09: a pasta saiu da Mesa (era ~/Desktop/Projetos-claude)
function pastaInicial(start) {
  if (start) return start;
  try { if (fs.statSync(PASTA_PROJETOS).isDirectory()) return PASTA_PROJETOS; } catch {}
  return HOME;
}
handle('dialog:pickFolder', async (_e, start) => {
  if (souRemoto(_e)) return null;
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: pastaInicial(start), title: 'Pasta de trabalho deste painel' });
  return r.canceled ? null : r.filePaths[0];
});
// so este desvio mudou: a arvore passou a usar a listagem NOVA (NUL + base64 + teto + sonda)
handle('fs:list', (_e, d) => (ehRemoto(d) ? listDirRemotoV2(d) : listDir(d)));
handle('fs:read', (_e, f) => {
  if (ehRemoto(f)) return lerArquivoRemoto(f);
  try {
    if (fs.statSync(f).size > 500 * 1024) return { error: 'Arquivo grande demais para ver aqui.' };
    return { content: fs.readFileSync(f, 'utf8') };
  } catch (e) { return { error: e.message }; }
});
// listar pastas da VPS para o seletor de pasta remoto
handle('vps:pastas', async (_e, cwd) => {
  const alvo = ehRemoto(cwd) ? cwd : 'vps:/';
  return listDirRemoto(alvo);
});
handle('vps:testar', async () => {
  const r = partesRemoto('vps:/');
  const rr = await noServidor(r, 'echo ok; claude --version 2>/dev/null | head -1', 15000);
  if (rr.error) return { error: rr.error };
  return { ok: true, versao: (rr.out || '').split('\n')[1] || '' };
});

/* ---------- prompts salvos com nome ----------
   Um json SEU, fora do app: ~/.claude/cockpit-prompts.json. Fica fora do config do Cockpit
   de proposito — assim reinstalar o app nao leva junto os pedidos longos que ele guardou,
   e da' para abrir o arquivo e editar na mao. */
const PROMPTS_PATH = () => path.join(HOME, '.claude', 'cockpit-prompts.json');
handle('prompts:ler', () => {
  try {
    const j = JSON.parse(fs.readFileSync(PROMPTS_PATH(), 'utf8'));
    return Array.isArray(j) ? j.filter((p) => p && p.nome && p.texto).slice(0, 200) : [];
  } catch { return []; }
});
handle('prompts:salvar', (_e, lista) => {
  try {
    const limpa = (Array.isArray(lista) ? lista : [])
      .filter((p) => p && String(p.nome || '').trim() && String(p.texto || '').trim())
      .map((p) => ({ nome: String(p.nome).trim().slice(0, 80), texto: String(p.texto).slice(0, 50000), quando: Number(p.quando) || Date.now() }))
      .slice(0, 200);
    // a pasta ~/.claude existe em toda maquina com o Claude instalado, mas nao custa garantir:
    // sem ela o gravarSeguro falharia calado e o prompt se perderia sem recado
    try { fs.mkdirSync(path.dirname(PROMPTS_PATH()), { recursive: true }); } catch {}
    if (!gravarSeguro(PROMPTS_PATH(), JSON.stringify(limpa, null, 2))) return { error: 'não consegui gravar o arquivo dos prompts' };
    return { ok: true };
  } catch (e) { return { error: String((e && e.message) || e) }; }
});

/* ---------- guardar a conversa no Obsidian ----------
   Regra da casa: texto mora no vault. Conversa de cliente vai para a pasta dele; o resto cai
   em "3 - Operação". O nome do cliente sai da pasta do chat (…/Projetos/<Cliente>/…). */
const VAULT = typeof PESSOAL.vault === 'string' ? PESSOAL.vault : '';
function pastaNoVault(cwd) {
  const m = String(cwd || '').match(/Projetos\/([^/]+)/);
  const cliente = m && m[1];
  const genericos = listaPessoal('vaultGenericos');
  if (cliente && !genericos.includes(cliente)) {
    const dele = path.join(VAULT, '2 - Clientes', cliente, '_Fontes');
    if (fs.existsSync(path.join(VAULT, '2 - Clientes', cliente))) return dele;
  }
  return path.join(VAULT, '3 - Operação', 'Conversas do Cockpit');
}
handle('vault:salvar', (_e, { titulo, cwd, motor, texto }) => {
  try {
    if (!VAULT || !fs.existsSync(VAULT)) return { error: 'não achei o vault do Obsidian' };
    const pasta = pastaNoVault(cwd);
    fs.mkdirSync(pasta, { recursive: true });
    const d = new Date();
    const dia = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const limpo = String(titulo || 'Conversa').replace(/[\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70);
    let arq = path.join(pasta, dia + ' - ' + limpo + '.md');
    let n = 2;
    while (fs.existsSync(arq)) arq = path.join(pasta, dia + ' - ' + limpo + ' (' + (n++) + ').md');
    const cab = '---\nfonte: Cockpit\nmotor: ' + (motor || '') + '\npasta: ' + (cwd || '') + '\ndata: ' + dia + '\n---\n\n# ' + limpo + '\n\n';
    fs.writeFileSync(arq, cab + (texto || ''), 'utf8');
    return { ok: true, caminho: arq, pasta, curto: arq.replace(VAULT + '/', '') };
  } catch (e) { return { error: e.message }; }
});

/* ---------- ditar: o audio vira texto aqui no Mac ----------
   whisper.cpp com o modelo small. Sem internet, sem conta, sem custo por minuto. */
const VOZ_MODELO = path.join(HOME, '.cockpit', 'modelos', 'ggml-small.bin');
// o microfone estilo WhatsApp só vale no Mac que consegue transcrever; sem isto, fica o ditado ao vivo
handle('voz:pronta', () => fs.existsSync(VOZ_MODELO) && !!acharBin('whisper-cli') && !!acharBin('ffmpeg'));
handle('voz:transcrever', async (_e, { audio }) => {
  try {
    // o audio do celular viaja no MESMO quadro de 8 MB do ws: mesmo teto do anexo
    if (String(audio || '').length > IMG_MAX_TXT) return { error: 'gravação longa demais (o limite é ~6 MB)' };
    if (!fs.existsSync(VOZ_MODELO)) return { error: 'falta o modelo de voz em ~/.cockpit/modelos' };
    const whisper = acharBin('whisper-cli');
    const ff = acharBin('ffmpeg');
    if (!whisper || !ff) return { error: 'falta o whisper-cli ou o ffmpeg' };
    // R1-011: so' o pid repetia por toda a vida do app; duas ditacoes ao mesmo tempo (dois
    // paineis, ou Mac + celular) escreviam/apagavam o MESMO arquivo temporario uma por cima
    // da outra e um chat recebia o texto ditado no outro. Um id por chamada resolve.
    const base = path.join(os.tmpdir(), 'ck-voz-' + process.pid + '-' + crypto.randomUUID());
    const saida = base + '.txt';
    // R3-023: limpeza em finally — antes, se o ffmpeg falhasse na conversao, o retorno antecipado
    // pulava o unlinkSync e o .webm ficava pra sempre em os.tmpdir() (ditado com audio ruim acumula lixo)
    const arquivos = [base + '.webm', base + '.wav', saida];
    try {
      fs.writeFileSync(base + '.webm', Buffer.from(audio, 'base64'));
      // o whisper so aceita wav de 16 kHz mono: o navegador grava em webm/opus
      const conv = await rodar(ff, ['-y', '-i', base + '.webm', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', base + '.wav'], 60000);
      if (!fs.existsSync(base + '.wav')) return { error: 'não converti o áudio' + (conv.errout ? ': ' + String(conv.errout).slice(-120) : '') };
      await rodar(whisper, ['-m', VOZ_MODELO, '-l', 'pt', '-nt', '-otxt', '-of', base, base + '.wav'], 180000);
      const texto = fs.existsSync(saida) ? fs.readFileSync(saida, 'utf8').trim() : '';
      if (!texto) return { error: 'não saiu texto nenhum' };
      return { texto };
    } finally {
      for (const f of arquivos) { try { fs.unlinkSync(f); } catch {} }
    }
  } catch (e) { return { error: e.message }; }
});

/* ---------- avisar que a resposta ficou pronta ----------
   Ele sai da frente do Mac enquanto o motor trabalha e voltava so para descobrir se ja tinha
   acabado. Agora chega recado do sistema e o icone no Dock ganha o numero de chats prontos.
   Clicar no recado traz a janela para a frente E abre o chat certo. */
/* ---------- ditado AO VIVO (motor de fala do proprio macOS) ----------
   O ditado antigo grava tudo, para, converte e so entao transcreve: ele fala 40 segundos
   olhando para uma tela muda. Aqui quem ouve e o motor nativo do Mac (SpeechAnalyzer, o mesmo
   do Eco), num programinha Swift que cospe uma linha JSON por evento — parcial enquanto fala,
   final quando fecha a frase, e para sozinho quando o silencio passa de N segundos.
   Nada de ffmpeg, nada de arquivo temporario, nada de modelo de 465 MB na memoria. */
const VOZ_BIN = app.isPackaged
  ? path.join(process.resourcesPath, 'ditado-vivo')
  : path.join(__dirname, 'voz', 'ditado-vivo');
const vozAtiva = new Map();     // paneId -> processo do ditado
function vozMatar(paneId) {
  const p = vozAtiva.get(paneId);
  if (!p) return;
  vozAtiva.delete(paneId);
  try { p.kill('SIGTERM'); } catch {}
}
handle('voz:vivo', (_e, { paneId, silencio, teto }) => {
  if (process.platform !== 'darwin') return { error: 'o ditado ao vivo só existe no Mac' };
  if (!fs.existsSync(VOZ_BIN)) return { error: 'falta o programa de ditado' };
  vozMatar(paneId);
  let proc;
  try {
    proc = spawn(VOZ_BIN, ['pt-BR', String(silencio || 1.8), String(teto || 180), '15'],
      { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) { return { error: String(e && e.message || e) }; }
  vozAtiva.set(paneId, proc);
  let buf = '';
  const decoder = new StringDecoder('utf8');
  proc.stdout.on('data', (d) => {
    if (vozAtiva.get(paneId) !== proc) return;
    buf += decoder.write(d);
    const linhas = buf.split('\n');
    buf = linhas.pop();
    for (const l of linhas) {
      const t = l.trim(); if (!t) continue;
      let m; try { m = JSON.parse(t); } catch { continue; }
      emit(paneId, 'voz', m);
    }
  });
  // stderr do Swift so interessa quando o programa morre sem dizer nada
  let erro = '';
  proc.stderr.on('data', (d) => { erro = (erro + d.toString()).slice(-500); });
  proc.on('close', () => {
    if (vozAtiva.get(paneId) !== proc) return;
    vozAtiva.delete(paneId);
    emit(paneId, 'voz', { type: 'status', msg: 'fim', erro: erro || undefined });
  });
  const falhou = (e) => {
    if (vozAtiva.get(paneId) !== proc) return;
    vozMatar(paneId);
    emit(paneId, 'voz', { type: 'error', msg: String(e && e.message || e) });
  };
  proc.on('error', falhou);
  proc.stdin.on('error', falhou);
  return { ok: true };
});
handle('voz:parar', (_e, { paneId, cancelar }) => {
  const p = vozAtiva.get(paneId);
  if (!p) return { ok: false };
  // "stop" fecha bonito e ainda devolve o texto final; cancelar mata na hora e joga fora
  if (cancelar) vozMatar(paneId);
  else { try { p.stdin.write('stop\n'); } catch { vozMatar(paneId); } }
  return { ok: true };
});
/* Fechar o app no meio do ditado deixava o programinha do microfone vivo — e a luz laranja
   acesa no Mac, sem nada na tela para desligar. Ouvinte proprio, alem dos que ja existem. */
app.on('before-quit', () => { for (const id of [...vozAtiva.keys()]) vozMatar(id); });

/* ---------- atalho global de voz ----------
   Ditar sem ir ate o Cockpit: aperta a tecla de onde estiver, a janela vem para a frente e o
   microfone liga no chat em foco. DESLIGADO por padrao: um atalho global ganha de TODO
   programa enquanto o Cockpit estiver aberto, e isso tem de ser escolha dele.
   So o atalho de DITAR: o par de recorte de tela do outro fork nao existe aqui.
   ⌃⌥Espaco esta livre neste Mac (conferido nos atalhos do sistema).
   R1: registrado com ipcMain.handle DIRETO, nunca com handle() — senao o iPhone ligaria e
   desligaria pelo Wi-Fi um atalho do teclado do Mac. */
const { globalShortcut } = require('electron');
const TECLA_DITAR = 'Control+Alt+Space';
const atalhosFalhos = [];
let criandoJanelaPeloAtalho = false;   // R2-026: trava contra aperto repetido antes da janela existir
function ligarAtalhosGlobais(ligado) {
  try { globalShortcut.unregisterAll(); } catch {}
  atalhosFalhos.length = 0;
  if (!ligado) return;
  // se outro programa ja tem a tecla, o register devolve false: fica so o caminho pelo menu
  try {
    const ok = globalShortcut.register(TECLA_DITAR, () => {
      // R2-026: janela fechada (botao vermelho) nao morre no Mac, so some — mas o atalho
      // fazia nada nesse caso. Recria pelo mesmo caminho do clique no Dock (activate).
      if (!win || win.isDestroyed()) {
        if (criandoJanelaPeloAtalho) return;
        criandoJanelaPeloAtalho = true;
        // R3-002: se a janela nunca terminar de carregar (erro ao criar, did-fail-load), a
        // flag ficava travada em true pra sempre e o atalho morria ate reiniciar o app.
        // Reseta nos dois eventos possiveis, no catch e num timeout de rede extra.
        const destravar = () => { criandoJanelaPeloAtalho = false; };
        const tempoExtra = setTimeout(destravar, 10000);
        try {
          createWindow();
          win.webContents.once('did-finish-load', () => {
            clearTimeout(tempoExtra);
            destravar();
            win.show(); win.focus();
            win.webContents.send('menu', 'ditar');
          });
          win.webContents.once('did-fail-load', () => { clearTimeout(tempoExtra); destravar(); });
        } catch {
          clearTimeout(tempoExtra);
          destravar();
        }
        return;
      }
      if (win.isMinimized()) win.restore();
      win.show(); win.focus();
      win.webContents.send('menu', 'ditar');
    });
    if (!ok) atalhosFalhos.push(TECLA_DITAR);
  } catch { atalhosFalhos.push(TECLA_DITAR); }
}
ipcMain.handle('atalhos:estado', () => ({ falhos: atalhosFalhos.slice() }));
ipcMain.handle('atalhos:ligar', (_e, o) => { ligarAtalhosGlobais(!!(o && o.ligado)); return { falhos: atalhosFalhos.slice() }; });
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch {} });

let prontosParados = 0;
handle('aviso:pronto', (_e, { paneId, titulo, texto }) => {
  if (!win || win.isFocused()) return { ok: false };
  prontosParados++;
  if (app.dock) app.dock.setBadge(String(prontosParados));
  if (Notification.isSupported()) {
    const n = new Notification({
      title: titulo || 'Terminou',
      body: (texto || '').slice(0, 220),
      silent: process.platform === 'darwin',
    });
    n.on('click', () => mostrarJanelaDoChat(paneId, 'ir:' + paneId));
    n.show();
  }
  return { ok: true };
});
function zerarBadge() {
  prontosParados = 0;
  if (app.dock) app.dock.setBadge('');
}

/* O AGENTE TE CHAMOU no meio do trabalho (PushNotification interceptada em claudeMessage).
   NAO reusa o 'aviso:pronto' de proposito: aquele conta "chats prontos" no badge do Dock, e
   aqui o chat NAO terminou — o numero do Dock passaria a mentir. Aqui e' so o aviso do
   sistema; o cartao na conversa e o piscar do painel sao da tela. */
handle('aviso:agente', (_e, { paneId, titulo, texto }) => {
  if (!Notification.isSupported()) return { ok: false };
  const n = new Notification({
    title: String(titulo || 'O agente te chamou').slice(0, 120),
    body: String(texto || '').slice(0, 220),
    silent: false,
  });
  n.on('click', () => mostrarJanelaDoChat(paneId, 'ir:' + paneId));
  n.show();
  return { ok: true };
});

handle('clipboard:copiar', (_e, txt) => { clipboard.writeText(String(txt || '')); return { ok: true }; });

/* ---------- puxar a aba que ele está olhando no navegador ----------
   Ele manda link o dia todo copiando e colando. Isto pergunta ao navegador qual e a aba da
   frente. Se o Mac ainda nao deu permissao de automacao, o proprio erro explica o caminho. */
handle('navegador:aba', async () => {
  const roteiros = [
    ['Google Chrome', 'tell application "Google Chrome" to return (URL of active tab of front window) & "\\n" & (title of active tab of front window)'],
    ['Safari', 'tell application "Safari" to return (URL of front document) & "\\n" & (name of front document)'],
  ];
  let algumAberto = false;
  for (const [nome, script] of roteiros) {
    // R1-012: "tell application" ABRE o app sozinho se ele nao estiver rodando; checar se o
    // processo ja existe antes evita abrir Chrome/Safari escondido so pra nao achar aba nenhuma.
    // R2-042: pgrep em vez de "System Events" — System Events pede permissao de Automacao
    // PROPRIA e separada; sem ela a checagem falhava calada e dizia "abra o navegador" com
    // o navegador aberto. pgrep e utilitario do macOS, nao pede permissao nenhuma.
    const check = await rodar('/usr/bin/pgrep', ['-x', nome], 3000);
    if (check.err) continue;
    algumAberto = true;
    const r = await rodar('/usr/bin/osascript', ['-e', script], 8000);
    const saida = String(r.out || '').trim();
    if (saida && /^https?:/i.test(saida)) {
      const [url, ...resto] = saida.split('\n');
      return { url, titulo: resto.join(' ').trim(), navegador: nome };
    }
    if (/not allowed|permitido|-1743/i.test(String(r.errout || ''))) {
      return { error: 'o Mac ainda não deixou o Cockpit falar com o ' + nome + '. Ajustes do Sistema › Privacidade › Automação › Cockpit' };
    }
  }
  if (!algumAberto) return { error: 'abra o Chrome ou o Safari primeiro' };
  return { error: 'não achei nenhuma aba aberta no Chrome nem no Safari' };
});

/* ---------- o que manda no comportamento do Claude ----------
   Só lê e mostra: memória (CLAUDE.md), agentes, hooks e permissões. Mexer nesses arquivos
   muda o comportamento de TODOS os projetos, então isso continua sendo decisão dele. */
handle('config:claude', () => {
  const casa = path.join(HOME, '.claude');
  const ler = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  const lista = (d) => { try { return fs.readdirSync(d).filter(x => !x.startsWith('.')); } catch { return []; } };
  let ajustes = {};
  try { ajustes = JSON.parse(ler(path.join(casa, 'settings.json')) || '{}'); } catch {}
  const perm = ajustes.permissions || {};
  return {
    memoria: {
      global: { caminho: path.join(casa, 'CLAUDE.md'), tamanho: (ler(path.join(casa, 'CLAUDE.md')) || '').length },
      casa: { caminho: path.join(HOME, 'CLAUDE.md'), tamanho: (ler(path.join(HOME, 'CLAUDE.md')) || '').length },
    },
    agentes: lista(path.join(casa, 'agents')).map(x => x.replace(/\.md$/, '')),
    skills: lista(path.join(casa, 'skills')).length,
    hooks: Object.keys(ajustes.hooks || {}),
    permissoes: {
      liberado: (perm.allow || []).length,
      negado: (perm.deny || []).length,
      pergunta: (perm.ask || []).length,
      modo: ajustes.defaultMode || perm.defaultMode || 'padrão',
    },
    arquivoAjustes: path.join(casa, 'settings.json'),
  };
});
/* R1-046: "Abrir no Mac" chamava shell.openPath sem checar nada. O caminho que chega aqui
   pode vir de QUALQUER texto do agente (linkarArquivos autolinka caminho solto na fala, sem
   precisar de sintaxe de link) — inclusive um .command criado por conteudo externo malicioso.
   Tipo que roda codigo (extensao conhecida OU bit de execucao ligado) pergunta antes de abrir;
   o resto (imagem, pdf, pasta, doc) continua abrindo direto, sem fricção nova. */
function rodaAoAbrir(p) {
  try { p = fs.realpathSync(p); } catch {}   // atalho: vale o arquivo para onde ele aponta, não o nome que ele tem
  const { decidirAbertura, extensaoDe, ehOfficeAntigoOuMacro, EXT_REVELAR } = require('./abrir-seguro');
  let st = null;
  try { st = fs.statSync(p); } catch {}
  if (st && st.isDirectory()) return decidirAbertura(p, { pasta: true, pacote: fs.existsSync(path.join(p, 'Contents', 'MacOS')) }) === 'revelar';
  if (ehOfficeAntigoOuMacro(p)) return false;   // o proprio Word/Excel pergunta da macro
  if (EXT_REVELAR.has(extensaoDe(p))) return true;
  return !!(st && st.mode & 0o111) && decidirAbertura(p, { executavel: true }) === 'revelar';   // foto e PDF de pen drive vem com o bit ligado e nao rodam nada
}
async function abrirComCuidado(p) {
  if (rodaAoAbrir(String(p || ''))) {
    // R2-043: dialogo em try PROPRIO — antes, se ele falhasse (janela fechando no meio),
    // caia no catch de fora e abria o arquivo perigoso direto, sem aviso nenhum.
    try {
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Cancelar', 'Abrir mesmo assim'],
        defaultId: 0, cancelId: 0,
        message: 'Este arquivo pode rodar um programa ao abrir.',
        detail: p,
      });
      if (r.response !== 1) return '';
    } catch { return ''; }
  }
  return shell.openPath(p);
}
handle('tela:erro', (_e, t) => { anota('erro na tela' + (souRemoto(_e) ? ' (celular)' : '') + ':', String(t || '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' | ').slice(0, 600)); return true; });
handle('shell:open', (_e, p) => abrirComCuidado(p));
handle('shell:link', (_e, url) => {
  if (/^https?:\/\//i.test(url)) return abrirLinkExterno(url);
  return abrirComCuidado(url);
});
handle('shell:openUrl', (_e, u) => {
  if (!/^https?:\/\//i.test(String(u || ''))) return { error: 'link inválido' };
  abrirLinkExterno(u); return { ok: true };
});

/* ======================= navegador interno (09/10) =======================
   Link de site pode abrir DENTRO do Cockpit, numa <webview> do visor (renderer). A pagina de
   fora roda isolada: sem Node, sem o preload do app, em uma sessao propria (login do site
   fica salvo, mas nada do Cockpit enxerga). Quem fala com a pagina e o site-preload.js
   (marcar texto/area e pedir alteracao). Tudo que nao for http(s) e negado. */
const PARTICAO_SITE = 'persist:cockpit-site';
function ligarNavegadorInterno(janela) {
  try {
    const sessaoSite = require('electron').session.fromPartition(PARTICAO_SITE);
    sessaoSite.setPermissionRequestHandler((_wc, perm, cb) => cb(['clipboard-sanitized-write', 'fullscreen'].includes(perm)));
  } catch {}
  janela.webContents.on('will-attach-webview', (e, prefs, params) => {
    const src = String(params.src || '');
    if (!/^https?:\/\//i.test(src)) { e.preventDefault(); return; }
    prefs.preload = path.join(__dirname, 'site-preload.js');
    prefs.nodeIntegration = false; prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true; prefs.sandbox = true; prefs.webSecurity = true;
    delete prefs.preloadURL;
    params.partition = PARTICAO_SITE;
    params.allowpopups = 'false';
  });
}
app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() !== 'webview') return;
  // janela nova (target=_blank, window.open): abre na MESMA pagina, nunca solta uma janela
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) setImmediate(() => { try { wc.loadURL(url); } catch {} });
    return { action: 'deny' };
  });
  wc.on('will-navigate', (ev, url) => { if (!/^https?:\/\//i.test(url)) ev.preventDefault(); });
});

/* ======================= uso do computador no topo (09/10) =======================
   CPU, memoria e disco em %, no mesmo desenho dos aneis de uso das IAs. CPU = diferenca dos
   tempos entre duas leituras (a tela pergunta de 3 em 3 s). Memoria = a conta do Monitor de
   Atividade (app + fixa + comprimida), nao o "livre" do os.freemem(), que no Mac conta o
   cache de arquivos como usado e vive em 95%. */
let cpuAnterior = null, cpuUltimo = 0;
function cpuTempos() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { const t = c.times; idle += t.idle; total += t.user + t.nice + t.sys + t.idle + t.irq; }
  return { idle, total };
}
function usoCpu() {
  const agora = cpuTempos(), ant = cpuAnterior; cpuAnterior = agora;
  if (!ant) return cpuUltimo;
  const dt = agora.total - ant.total, di = agora.idle - ant.idle;
  if (dt > 0) cpuUltimo = Math.max(0, Math.min(100, Math.round(100 * (1 - di / dt))));
  return cpuUltimo;
}
cpuTempos(); cpuAnterior = cpuTempos();
let ramCache = { em: 0, valor: null }, discoCache = { em: 0, valor: null };
function usoRam() {
  if (Date.now() - ramCache.em < 2500) return Promise.resolve(ramCache.valor);
  const total = os.totalmem();
  const por = (usado) => ({ pct: Math.max(0, Math.min(100, Math.round(100 * usado / total))), usado, total });
  return new Promise((ok) => {
    require('child_process').execFile('/usr/bin/vm_stat', { timeout: 2000 }, (err, out) => {
      let v;
      if (!err && out) {
        const pg = Number((/page size of (\d+) bytes/.exec(out) || [])[1]) || 16384;
        const n = (rot) => Number((new RegExp(rot + ':\\s+(\\d+)').exec(out) || [])[1]) || 0;
        const app = Math.max(0, n('Anonymous pages') - n('Pages purgeable'));
        v = por((app + n('Pages wired down') + n('Pages occupied by compressor')) * pg);
      } else v = por(total - os.freemem());
      ramCache = { em: Date.now(), valor: v }; ok(v);
    });
  });
}
function usoDisco() {
  if (Date.now() - discoCache.em < 30000) return discoCache.valor;
  let v = null;
  for (const raiz of ['/System/Volumes/Data', '/']) {
    try {
      const st = fs.statfsSync(raiz), total = st.blocks * st.bsize, livre = st.bavail * st.bsize;
      v = { pct: Math.round(100 * (total - livre) / total), usado: total - livre, total }; break;
    } catch {}
  }
  discoCache = { em: Date.now(), valor: v }; return v;
}
handle('sistema:uso', async () => ({ cpu: { pct: usoCpu(), nucleos: os.cpus().length }, ram: await usoRam(), disco: usoDisco() }));

/* Quem mais pesa (13/10): ao passar o mouse no anel, os 3 maiores de CPU, memoria e disco, com nome
   simples. CPU/memoria = `ps` agrupado por programa (Chrome e seus 30 ajudantes viram "Chrome").
   Disco = `du` em segundo plano e com prioridade minima (leva ~1 min), guardado em arquivo por 12 h. */
const NOMES_PROG = {
  'google chrome': 'Chrome', 'zoom.us': 'Zoom', 'visual studio code': 'VS Code', 'microsoft edge': 'Edge', 'windowserver': 'Tela do Mac',
  launchd: 'Sistema', kernel_task: 'Sistema', coreaudiod: 'Áudio do Mac', mds_stores: 'Busca do Mac', mds: 'Busca do Mac',
  mdworker_shared: 'Busca do Mac', corespotlightd: 'Busca do Mac', claude: 'Claude Code', node: 'Node', npm: 'Node', python: 'Python', python3: 'Python',
  codex: 'Codex', ffmpeg: 'Vídeo (ffmpeg)', syncthing: 'Sincronização', 'com.apple.webkit.webcontent': 'Páginas do Safari',
  'com.apple.webkit.networking': 'Páginas do Safari', 'com.apple.webkit.gpu': 'Páginas do Safari', 'cockpit helper': 'Cockpit',
};
function nomeDoProcesso(cmd) {
  const app = /\/([^/]+)\.app(?:\/|$)/.exec(cmd);
  let n = app ? app[1] : (cmd.split('/').pop() || cmd);
  if (!app && /^npm /.test(n)) n = 'npm';
  if (!app && /\/claude(\/|$)/.test(cmd)) n = 'claude';
  n = n.replace(/ Helper.*$/, '').replace(/ \(.*\)$/, '').trim() || cmd;
  return NOMES_PROG[n.toLowerCase()] || n;
}
let topProcCache = { em: 0, valor: null };
function topProcessos() {
  if (Date.now() - topProcCache.em < 2500 && topProcCache.valor) return Promise.resolve(topProcCache.valor);
  return new Promise((ok) => {
    require('child_process').execFile('/bin/ps', ['-Axo', 'pcpu=,rss=,comm='], { timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      const grupos = new Map();
      for (const l of String(out || '').split('\n')) {
        const m = /^\s*([\d.]+)\s+(\d+)\s+(.+)$/.exec(l); if (!m) continue;
        const nome = nomeDoProcesso(m[3]);
        const g = grupos.get(nome) || { nome, cpu: 0, bytes: 0 };
        g.cpu += parseFloat(m[1]) || 0; g.bytes += (parseInt(m[2], 10) || 0) * 1024; grupos.set(nome, g);
      }
      const lista = [...grupos.values()], nuc = os.cpus().length || 1;
      const v = {
        cpu: lista.map((g) => ({ nome: g.nome, pct: g.cpu / nuc })).sort((a, b) => b.pct - a.pct).slice(0, 3).map((g) => ({ nome: g.nome, pct: Math.max(1, Math.round(g.pct)) })),
        ram: lista.sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((g) => ({ nome: g.nome, bytes: g.bytes })),
      };
      topProcCache = { em: Date.now(), valor: v }; ok(v);
    });
  });
}
const NOMES_PASTA = {
  '.cache': 'Cache de programas', Projetos: 'Projetos', '.claude': 'Claude', '.android': 'Android', Documents: 'Documentos', '.nvm': 'Node',
  Robos: 'Robôs', '.codex': 'Codex', '.local': 'Programas locais', '.npm': 'Cache do npm', Downloads: 'Downloads', Desktop: 'Mesa',
  Movies: 'Vídeos', Pictures: 'Fotos', Music: 'Músicas', '.Trash': 'Lixeira', Entrada: 'Entrada',
  'Library/Application Support': 'Dados dos apps', 'Library/Containers': 'Dados dos apps', 'Library/Group Containers': 'Dados dos apps',
  'Library/Caches': 'Cache do Mac', 'Library/Developer': 'Xcode', 'Library/Mobile Documents': 'iCloud', 'Library/Logs': 'Registros do Mac',
};
const arqTopDisco = path.join(os.homedir(), '.cockpit', 'disco-top.json');
let topDisco = { em: 0, itens: null, calculando: false };
try { const j = JSON.parse(fs.readFileSync(arqTopDisco, 'utf8')); if (j && Array.isArray(j.itens)) topDisco = { em: j.em || 0, itens: j.itens, calculando: false }; } catch {}
function duLinhas(pasta) {
  return new Promise((ok) => {
    require('child_process').execFile('/usr/bin/nice', ['-n', '19', '/usr/bin/du', '-x', '-d', '1', '-k', '-I', 'CloudStorage', pasta],
      { timeout: 240000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => ok(String(out || '')));
  });
}
async function calcularTopDisco() {
  if (topDisco.calculando) return;
  topDisco.calculando = true;
  try {
    const casa = os.homedir(), soma = new Map();
    for (const raiz of [casa, path.join(casa, 'Library')]) {
      for (const l of (await duLinhas(raiz)).split('\n')) {
        const m = /^(\d+)\t(.+)$/.exec(l); if (!m) continue;
        const rel = path.relative(casa, m[2]);
        if (!rel || rel === 'Library' || rel === 'Drive') continue;
        const nome = NOMES_PASTA[rel] || path.basename(rel).replace(/^\./, '');
        soma.set(nome, (soma.get(nome) || 0) + parseInt(m[1], 10) * 1024);
      }
    }
    const itens = [...soma].map(([nome, bytes]) => ({ nome, bytes })).sort((a, b) => b.bytes - a.bytes).slice(0, 3);
    if (itens.length) {
      topDisco = { em: Date.now(), itens, calculando: false };
      try { fs.mkdirSync(path.dirname(arqTopDisco), { recursive: true }); fs.writeFileSync(arqTopDisco, JSON.stringify({ em: topDisco.em, itens })); } catch {}
    }
  } catch {}
  topDisco.calculando = false;
}
handle('sistema:top', async () => {
  if (!topDisco.calculando && Date.now() - topDisco.em > 12 * 3600 * 1000) calcularTopDisco();
  const p = await topProcessos();
  return { cpu: p.cpu, ram: p.ram, disco: { itens: topDisco.itens, calculando: topDisco.calculando } };
});

function codexSettingsFor(paneId, changes = {}) {
  const base = codexProtocol.normalizeSettings(codexPaneSettings.get(paneId) || {}, codexPendingSettings.get(paneId) || {});
  const settings = codexProtocol.normalizeSettings(base, changes);
  if (settings.cwd && ehRemoto(settings.cwd)) settings.cwd = partesRemoto(settings.cwd).caminho;
  return settings;
}
/* R2-013: no painel remoto (VPS) quem responde e' um Claude por SSH DENTRO da VPS — ele nao
   enxerga o disco do Mac. Antes, o anexo virava so' o caminho LOCAL escrito no texto, e o
   agente remoto nunca via a foto, sem nenhum erro explicando o motivo. Mesmo tratamento que
   codexProtocol.userInput ja da' pro Codex: imagem que a API do Claude aceita (formato em
   main.js:1156) vai embutida em base64; qualquer outro anexo remoto (heic da camera do
   iPhone, pdf etc.) vira erro claro no texto, nao o caminho cru que o processo remoto nao
   consegue abrir. */
const CLAUDE_IMG_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
// o mesmo caminho pode vir com / (da tela) ou com \\ (do Windows): para comparar, vale um só
const barraReta = (s) => String(s || '').replace(/\\/g, '/');
function claudeAttachmentContent(text, attachments, remoto) {
  const content = typeof text === 'string' ? text : '';
  const novos = (attachments || []).filter(file => file && typeof file.path === 'string' && !barraReta(content).includes(barraReta(file.path)));
  if (!remoto) {
    const paths = novos.map(file => '- ' + file.path);
    const texto = paths.length ? content + (content ? '\n\n' : '') + 'Arquivos anexados pelo usuário:\n' + paths.join('\n') : content;
    return [{ type: 'text', text: texto }];
  }
  const blocks = [];
  const avisos = [];
  for (const file of novos) {
    const ext = path.extname(file.path).slice(1).toLowerCase();
    const mime = CLAUDE_IMG_MIME[ext];
    if (codexProtocol.ehTextoDoQuadro(file.path)) {   // o texto do desenho vai embutido
      try { blocks.push({ type: 'text', text: fs.readFileSync(file.path, 'utf8') }); } catch { avisos.push('- ' + path.basename(file.path) + ': não encontrei este arquivo no Mac.'); }
      continue;
    }
    if (!mime) { avisos.push('- ' + path.basename(file.path) + ': este tipo de arquivo não pode ser enviado a um chat na VPS (o arquivo ficou só no Mac).'); continue; }
    try { blocks.push({ type: 'image', source: { type: 'base64', media_type: mime, data: fs.readFileSync(file.path).toString('base64') } }); }
    catch { avisos.push('- ' + path.basename(file.path) + ': não encontrei este arquivo no Mac.'); }
  }
  let texto = content;
  if (avisos.length) texto += (texto ? '\n\n' : '') + 'Anexo não pôde ser enviado à VPS:\n' + avisos.join('\n');
  if (texto) blocks.unshift({ type: 'text', text: texto });
  return blocks.length ? blocks : [{ type: 'text', text: '' }];
}
function codexThreadParams(settings, billing) {
  const policy = CODEX_MODE[settings.approval] || CODEX_MODE.bypass;
  return { cwd: settings.cwd || HOME, sandbox: policy.sandbox, approvalPolicy: policy.policy,
    // null explicito, e nao "some do objeto": o mesmo thread troca de modo por thread/resume,
    // e um campo ausente deixaria o revisor do modo anterior ligado
    approvalsReviewer: policy.reviewer || null,
    developerInstructions: instrucoesCasa(), ...(settings.model ? { model: settings.model } : {}),
    ...(billing === 'api' ? { serviceTier: 'default' } : settings.serviceTier ? { serviceTier: settings.serviceTier } : {}),
    modelProvider: billing === 'api' ? ASTRA_PROVIDER : 'openai',
    config: codexProtocol.threadConfig(settings),
  };
}
function attachCodexThread(paneId, threadId, response, settings) {
  const previous = codex.paneToThread.get(paneId);
  if (previous && previous !== threadId) codex.threadToPane.delete(previous);
  codex.threadToPane.set(threadId, paneId);
  codex.paneToThread.set(paneId, threadId);
  codexPaneIdentity.set(paneId, {});
  // Uma retomada substitui a ligação anterior, inclusive se o id da conversa for igual.
  codex.paneTurn.delete(paneId);
  codexApiCortado.delete(paneId);
  const previousMode = (codexPaneSettings.get(paneId) || {}).collaborationMode || 'default';
  codexPaneSettings.set(paneId, { ...settings, collaborationMode: previousMode });
  codexPendingSettings.set(paneId, settings);
  codexEffectiveSettings(paneId, response);
  marcarDonoDoFio(paneId, threadId, 'codex');   // esta conversa passa a ser deste painel
  emit(paneId, 'sessao', { id: threadId, file: response.thread && response.thread.path || '' });
}

/* ===================== LEVA 12 — MOTOR ACP (o terceiro motor) =====================
   ACP = Agent Client Protocol: um JSON-RPC por stdio que vários agentes de código já falam
   (Gemini CLI com "--acp", OpenCode, Qwen Code, e os adaptadores do Zed para Claude e Codex).
   Em vez de uma leva de adaptação por agente, o Cockpit fala o protocolo UMA vez e qualquer
   agente ACP entra pelo mesmo cano: basta o comando que sobe o processo.

   O protocolo e as traduções moram em acp.js (copiado sem alterar, e coberto pelos testes
   `npm run test:acp`). Aqui só o encaixe com esta tela: as aprovações e a COLA que converte
   os eventos do ACP nos eventos que o renderer já desenha — nada de cartão novo.

   AVISO HONESTO: nesta máquina não há nenhum agente ACP instalado hoje (nem gemini, nem qwen,
   nem opencode). O motor entra pronto; quando um deles for instalado, ele roda sem mais nada. */
const acpMod = require('./acp.js');
function motorAcp(engine) { return engine === 'acp' || engine === 'grok'; }
const gruposEncerrando = new Set();
const encerramentoPorProcesso = new WeakMap();
function matarGrupoExtra(proc) {
  if (proc && encerramentoPorProcesso.has(proc)) return encerramentoPorProcesso.get(proc);
  if (!proc) return Promise.resolve();
  if (!EH_WIN && Number.isInteger(proc.pid) && proc.pid > 1) {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill('SIGTERM'); } catch {} }
    // Exit do pai não prova fim dos MCPs/filhos. Só libera cedo se o grupo sumiu.
    const encerrando = new Promise((resolve) => {
      let feito = false, timer;
      const acabar = () => {
        if (feito) return;
        feito = true; clearTimeout(timer);
        if (proc.removeListener) proc.removeListener('exit', conferirGrupo);
        resolve();
      };
      const conferirGrupo = () => {
        try { process.kill(-proc.pid, 0); }
        catch (e) { if (e && e.code === 'ESRCH') acabar(); }
      };
      try { proc.once('exit', conferirGrupo); } catch {}
      timer = setTimeout(() => { try { process.kill(-proc.pid, 'SIGKILL'); } catch {} acabar(); }, 1500);
      if (timer.unref) timer.unref();
      if (proc.exitCode !== null && proc.exitCode !== undefined) conferirGrupo();
    });
    gruposEncerrando.add(encerrando); encerramentoPorProcesso.set(proc, encerrando);
    encerrando.finally(() => gruposEncerrando.delete(encerrando));
    return encerrando;
  }
  matarProcesso(proc);
  return Promise.resolve();
}
const { horaDaUltimaFala } = require('./hora-da-fala');
const cli = require('./cli-motors').criarCli({ HOME, emit: (paneId, kind, data) => {
  if (kind === 'sessao' && data && data.id) marcarDonoDoFio(paneId, data.id, 'gemini');
  emit(paneId, kind, data);
}, spawnBin, acharBin, temBin, buildEnv: () => contasCli.ambiente('gemini'),
  pastaDados: () => app.getPath('userData'), matarGrupo: matarGrupoExtra,
  aoConfirmarConta: () => contasCli.confirmar('gemini'), aoFalharConta: () => contasCli.invalidar('gemini') });
// o titulo do Gemini sai da 1a fala, como no ACP: depois de uma troca de IA ela comeca com o
// contexto colado, e o tituloAcp rele o arquivo so nesse caso para mostrar o pedido de verdade
/* a sessao do Grok roda pelo ACP (mesmo JSONL do Cockpit): quem diz que e dele e o comando */
const ehSessaoGrok = (s) => /(?:^|[\\/])grok(?:\s|$)/.test(String((s && s.comando) || ''));
/* 26/09 ("tem que servir para as 4 IAs"): o nome que o Cockpit deu (ou ele deu pelo lápis) vale
   também na lista do Gemini e do Grok — antes eles mostravam só o título do próprio motor. */
handle('sessions:cli', (_e, engine) => {
  const nomes = lerNomes();
  const titulo = (s) => (s && typeof nomes[s.id] === 'string' && nomes[s.id]) || tituloAcp(s);
  return pastasDasConversas(engine === 'gemini' ? cli.sessoes().map(s => ({ ...s, title: titulo(s) }))
    : engine === 'grok' ? acp.sessoes().filter(ehSessaoGrok).map(s => ({ ...s, engine: 'grok', title: titulo(s) })) : []);
});


/* Pedido de permissão do ACP que não vale mais: responde ao agente (senão ele fica esperando
   para sempre) e some da lista. Filtra por kind==='acp' DE PROPÓSITO — uma varredura cega
   mataria as perguntas async/elicitation que o Codex mantém vivas de propósito. */
function descartarPermissoesAcp(paneId) {
  for (const [k, a] of [...pendingApprovals]) {
    if (!a || a.paneId !== paneId || a.kind !== 'acp') continue;
    pendingApprovals.delete(k);
    try { acp.responderPermissao(a.paneId, a.rpcId, null); } catch {}
  }
}

/* o diff do ACP ({path, antes, depois}) no formato que esta tela já pinta: cartão de diff,
   botão "Desfazer esta mudança" e "voltar no tempo", tudo de graça. Teto de 40 KB, o mesmo
   do PEDACO_MAX que o Claude usa — não adianta empurrar arquivo gigante pelo cano do IPC. */
function edicaoDoAcp(m) {
  if (!m || !m.path) return null;
  return {
    arquivo: String(m.path),
    novo: m.tipo === 'write-novo',
    partes: [{ antes: corta(m.antes || ''), depois: corta(m.depois || '') }],
  };
}

/* A COLA. O acp.js fala a língua dele; esta função traduz para os eventos que o renderer já
   entende, sem inventar cartão novo nem mexer na assinatura de nada que o Claude e o Codex
   usam. Só três eventos precisam de tradução; o resto passa direto. */
function emitAcp(paneId, kind, data) {
  const d = data || {};
  if (kind === 'sessao' && d.id) marcarDonoDoFio(paneId, d.id, (paneStarts.get(paneId) || {}).engine || 'acp');
  if (kind === 'plano') {
    // o plano vivo do ACP entra no MESMO cartão do planoCodex, sem cartão novo
    const steps = (d.itens || []).map((i) => ({
      step: i.txt,
      status: i.estado === 'feito' ? 'completed' : i.estado === 'fazendo' ? 'in_progress' : 'pending',
    }));
    return emit(paneId, 'plan', { id: 'acp', steps, plan: steps });
  }
  if (kind === 'tool-start') {
    return emit(paneId, 'tool-start', { id: d.id, name: d.name, arg: d.arg, edicao: edicaoDoAcp(d.mudanca), tarefas: null });
  }
  if (kind === 'tool-mudanca') {
    // diff que só chegou DEPOIS do passo terminar: nasce como um passo próprio, senão o
    // toolStart de mesmo id trocaria o cartão que já está na tela por outro
    const ed = edicaoDoAcp(d.mudanca);
    if (!ed) return;
    return emit(paneId, 'tool-start', { id: String(d.id) + ':dif', name: 'Edit', arg: ed.arquivo, edicao: ed, tarefas: null });
  }
  return emit(paneId, kind, d);
}

const acp = acpMod.criarAcp({
  emit: emitAcp, spawnBin: (bin, args, opts) => spawnBin(acharBin(bin), args, { ...opts, detached: !EH_WIN }), buildEnv, matarProcesso: matarGrupoExtra, HOME,
  pastaDados: () => app.getPath('userData'),
  // autoLiberada de propósito omitida: o default é ()=>false, e o "sempre permitir" desta
  // tela é do Claude/Codex. Sem isto seria um segundo sistema de liberação, invisível.
  // pedido de permissão do agente vira o MESMO cartão Permitir/Negar que já existe
  aoPedirPermissao: (paneId, rpcId, info) => {
    const key = 'acp_' + paneId + '_' + rpcId;
    // guarda o MESMO payload do emit: e o que 'pane:estado' devolve pro celular reconectar sem perder o cartão
    const dadosEvento = {
      key, title: info.title || 'O agente quer usar uma ferramenta', detail: info.detail || '', reason: '',
      tool: info.tool || '', rotulo: info.rotulo || '', mudanca: edicaoDoAcp(info.mudanca),
      // o agente oferece allow_always entre as opções: é o "Sempre permitir" dele, não um segundo
      // sistema de liberação do Cockpit (a lembrança fica no agente, como no terminal dele)
      allowAlways: !!info.sempre,
    };
    pendingApprovals.set(key, { kind: 'acp', paneId, rpcId, evento: { tipo: 'approval', dados: dadosEvento } });
    emit(paneId, 'approval', dadosEvento);
  },
  aoCair: (paneId) => descartarPermissoesAcp(paneId),
  // turno acabou com pedido pendurado: mesmo caminho do 'result' do Claude
  aoFimDoTurno: (paneId) => descartarPermissoesAcp(paneId),
});

/* R1: leitura/ajuste do painel, sem nada destrutivo — vai pelo handle(), então o iPhone
   ganha de graça (o processo do agente roda sempre no Mac, seja quem for que peça). */
handle('acp:config', async (_e, { paneId, modelo } = {}) => {
  if (modelo) return acp.setModelo(paneId, modelo);
  return { error: 'nada a fazer' };
});

/* as conversas do ACP são as que o próprio Cockpit anotou (acp.js), num JSONL por sessão */
/* O título de uma conversa do ACP sai da 1a fala sua. Quando esta tela manda o contexto grudado
   na mensagem (chat sem fio, troca de motor), essa fala começa com um aviso de meia página — e o
   título virava "ATENÇÃO: esta conversa caiu…", igual em todas. O acp.js corta em 120 caracteres
   ANTES de qualquer limpeza, então o marcador "Agora, o novo pedido:" já não está no título: a
   1a fala é relida do arquivo e passada pelo MESMO semContexto que o Claude e o Codex usam.
   Só nesse caso, para não custar leitura à toa — e sem tocar uma linha do acp.js. */
const TITULO_COM_CONTEXTO = /^(ATENÇÃO: esta conversa|Estou continuando uma conversa)/;
function tituloAcp(s) {
  const bruto = String((s && s.title) || '');
  if (!s || !s.file || !TITULO_COM_CONTEXTO.test(bruto)) return bruto;
  let fd = null;
  try {
    fd = fs.openSync(s.file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const linha of buf.slice(0, n).toString('utf8').split('\n')) {
      if (linha[0] !== '{') continue;
      let d; try { d = JSON.parse(linha); } catch { continue; }
      if (d.role !== 'user' || !String(d.text || '').trim()) continue;
      return limparTitulo(String(d.text).replace(/\s+/g, ' ').trim()) || bruto;
    }
  } catch {} finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
  return bruto;
}

handle('sessions:acp', () => {
  /* 25/09: a lista lateral virou uma so, e le o ACP junto com o Grok. As sessoes do Grok ja
     entram pela lista dele (engine 'grok'): aqui repetidas como 'acp', a mesma conversa
     aparecia duas vezes, uma com o logo errado. */
  try { return pastasDasConversas((acp.sessoes() || []).filter((s) => !ehSessaoGrok(s)).map((s) => ({ ...s, title: tituloAcp(s) }))); }
  catch (e) { return { error: String(e && e.message || e) }; }
});

/* 26/09: o cwd antigo causava "spawn …/claude ENOENT". Só migra quando o destino EXATO da
   mudança conhecida existe como diretório. Sem isso, preserva o caminho para o pane:start
   explicar o problema e deixar o usuário escolher a pasta, sem trabalhar no lugar errado. */
function pastaQueExiste(cwd) {
  if (!cwd || typeof cwd !== 'string' || /^vps:/.test(cwd)) return cwd;
  try { if (fs.existsSync(cwd)) return cwd; } catch {}
  // só mexe no que é da pasta pessoal (disco externo desplugado ou caminho de outra máquina fica como está)
  if (!cwd.startsWith(HOME + path.sep)) return cwd;
  const velha = path.join(HOME, 'Desktop', 'Projetos-claude');
  if (cwd === velha || cwd.startsWith(velha + path.sep)) {
    const nova = path.join(PASTA_PROJETOS, cwd.slice(velha.length));
    try { if (fs.statSync(nova).isDirectory()) return nova; } catch {}
  }
  return cwd;
}

handle('pane:start', async (_e, data) => {
  const { paneId, engine, model, approval, resumeId, effort, billing } = data;
  let { cwd } = data;
  { const certa = pastaQueExiste(cwd);
    const alvo = certa == null || certa === '' ? HOME : certa;
    if (!ehRemoto(alvo)) {
      try {
        if (typeof alvo !== 'string' || !fs.statSync(alvo).isDirectory()) {
          return { error: 'O caminho deste chat não é uma pasta: ' + String(alvo) + '. Escolha a pasta pelo ícone de pasta do chat.' };
        }
      } catch {
        return { error: 'Não consegui abrir a pasta deste chat: ' + alvo + '. Ela pode ter sido movida ou removida. Escolha a pasta pelo ícone de pasta do chat.' };
      }
    }
    if (certa !== cwd) { data.cwd = cwd = certa; emit(paneId, 'pasta-movida', { cwd: certa }); } }
  /* Esta conversa ja esta aberta em outra tela (ou em outro chat)? Entao NAO sobe um segundo
     agente nela de cara: seriam dois mexendo no mesmo historico e na mesma pasta ao mesmo
     tempo, os dois sem pedir permissao.
     A primeira tentativa e recusada com o recado. Se ele MANDAR DE NOVO, e porque quer mesmo:
     o agente do outro lado e desligado de verdade e a conversa passa para ca. Avisar uma vez e
     obedecer na segunda evita o outro extremo — ficar preso sem conseguir escrever, que e o que
     aconteceria quando o dono fosse um processo esquecido de uma janela recarregada.
     Ramificar e a excecao, de proposito: o --fork-session abre uma conversa NOVA levando o
     historico junto, sem escrever dentro da de origem. */
  const donoAtual = data.fork ? null : outroDonoDoFio(resumeId, paneId);
  const donoFantasma = donoOrfao(donoAtual);   // sobrou de antes de a tela recarregar: assume sem recusar
  if (donoAtual && !donoFantasma && insistiuNoFio.get(paneId) !== String(resumeId)) {
    insistiuNoFio.set(paneId, String(resumeId));
    const onde = telaDoPane(donoAtual.paneId) === telaDoPane(paneId)
      ? 'em outro chat desta tela'
      : 'no ' + telaDoPane(donoAtual.paneId);
    return { jaAberta: true, onde, error: 'Esta conversa já está aberta ' + onde + '.' };
  }
  const abertura = { engine };
  paneStarts.set(paneId, abertura);
  const aberturaAtual = () => paneStarts.get(paneId) === abertura;
  try {
  if (donoAtual) {
    // ele mandou de novo: a conversa muda de dono e o agente que estava nela para de verdade
    try { await HANDLERS['pane:stop'](null, { paneId: donoAtual.paneId, engine: donoAtual.engine }); }
    catch (e) { anota('nao consegui desligar o dono anterior da conversa:', e && e.message); }
    if (!aberturaAtual()) return false;
    if (!donoFantasma) emit(donoAtual.paneId, 'note', { text: 'Esta conversa foi aberta ' + (EH_EQUIPE ? 'em outro aparelho' : telaDoPane(paneId) === 'Mac' ? 'no Mac' : 'no celular') + ' e passou para lá. Este chat parou.', error: true });
  }
  insistiuNoFio.delete(paneId);
  /* Daqui pra frente a conversa e deste painel. Se o motor nao subir, o paneVivo solta sozinho.
     No RAMO nao: la o resumeId e a conversa de ORIGEM, que continua sendo de quem a abriu —
     marcar aqui roubaria o dono dela e deixaria a de origem sem protecao nenhuma. O numero do
     ramo, que nasce novo, ganha dono quando o motor o anuncia. */
  if (!data.fork) marcarDonoDoFio(paneId, resumeId, engine);
  if (typeof estudoNoPaneStart === 'function') estudoNoPaneStart(paneId, engine, data);   // g2-estudar: marca o pane do Estudar e monta a instrução
  if (engine === 'gemini') {
    try { return cli.start(paneId, { cwd, model, approval, resumeId }); }
    catch (e) { emit(paneId, 'note', { text: e.message, error: true }); return false; }
  }
  /* leva 12.3 — painel ACP. Ramo NOVO na frente de tudo: sem engine==='acp' nada muda.
     Aqui o "model" é o COMANDO do agente (gemini --acp, npx …claude-code-acp…). */
  if (motorAcp(engine)) {
    if (ehRemoto(cwd)) { emit(paneId, 'note', { text: 'O agente ACP roda no Mac, não na VPS. Escolha uma pasta local neste chat.', error: true }); return false; }
    // cartão pendurado é do agente ANTERIOR deste painel
    descartarPermissoesAcp(paneId);
    /* quem limpa um start que falhou é o próprio acp.js, por identidade: um acp.parar(paneId)
       aqui derrubaria o SEGUNDO start (dois Enter durante o "Ligando…"). */
    try { return await acp.start(paneId, { comando: engine === 'grok' ? 'grok --no-auto-update agent stdio' : model, cwd, approval, resumeId, authMethod: engine === 'grok' ? 'cached_token' : undefined }); }
    catch (e) {
      emit(paneId, 'note', { text: 'Não consegui ligar o agente ACP: ' + String(e && e.message || e).slice(0, 300), error: true });
      return false;
    }
  }
  /* leva 10.5 — chat em worktree. Linha NOVA na FRENTE das duas de baixo, que ficaram intactas:
     sem data.worktree nada muda e o caminho continua sendo exatamente o de sempre. O fork vai
     junto porque um chat pode ser ramo E estar em worktree ao mesmo tempo. */
  /* DeepSeek / MiMo / Muse Spark: o pedido chegou como engine 'claude' + provedor (ver comProvedor).
     Sem worktree nem ramo: o endereço de fora só conversa; o resto é o Claude Code de sempre. */
  if (engine === 'claude' && data.provedor && ehProvedor(data.provedor)) {
    // modelo grátis = rota pelo OmniRoute: liga ele antes (se já estiver no ar, volta na hora)
    if (provedores.ehGratis(data.provedor, model)) {
      emit(paneId, 'note', { text: 'Ligando a rota grátis…' });
      if (!(await provedores.garantirOmni())) {
        emit(paneId, 'note', { text: 'Não consegui ligar o OmniRoute. Veja ~/.omniroute/server.log ou escolha o modelo com chave.', error: true });
        return false;
      }
    }
    // Jus IA: liga a ponte local antes (se já estiver de pé, volta na hora)
    if (data.provedor === 'jusia' && !(await jusia.garantir())) {
      emit(paneId, 'note', { text: 'Não consegui ligar a ponte da Jus IA (porta ' + jusia.PORTA + ' ocupada?).', error: true });
      return false;
    }
    return claudeStart(paneId, { cwd, model, approval, resumeId, effort, provedor: data.provedor, fork: data.fork ? true : undefined });
  }
  if (engine === 'claude' && data.worktree) return claudeStart(paneId, { cwd, model, approval, resumeId, effort, fork: data.fork || undefined, worktree: data.worktree });
  /* ramo do Claude: mesma chamada de sempre, so com o aviso de fork junto. Linha NOVA antes da
     de baixo (que ficou intacta) — sem data.fork o caminho continua sendo exatamente o antigo. */
  if (engine === 'claude' && data.fork) return claudeStart(paneId, { cwd, model, approval, resumeId, effort, fork: true });
  if (engine === 'claude') return claudeStart(paneId, { cwd, model, approval, resumeId, effort });
  const dest = destinoDoCwd(cwd);
  const porCreditos = billing === 'api';
  if (porCreditos) {
    if (dest !== 'local') throw new Error('O Astra por créditos funciona no Mac, não na VPS.');
    await validarUsoAstra();
    if (!aberturaAtual()) return false;
    if (data.experimentalContext) throw new Error('O contexto experimental exige login ChatGPT. Use a assinatura neste chat.');
  }
  const settings = codexSettingsFor(paneId, { ...data, cwd: cwd || HOME, ...(porCreditos ? { serviceTier: 'default' } : {}) });
  codexPaneDest.set(paneId, dest);
  codexPaneBilling.set(paneId, porCreditos ? 'api' : 'plan');
  await codexStart(dest);
  if (!aberturaAtual()) return false;
  const params = codexThreadParams(settings, porCreditos ? 'api' : 'plan');
  if (typeof estudoNasInstrucoesDoCodex === 'function') estudoNasInstrucoesDoCodex(paneId, params);   // g2-estudar
  if (dest === 'local') g6ConectoresNoCodex(params, settings.cwd);   // g6-automacao (conectores por aba)
  let fioInvalido = false;
  if (resumeId) {
    try {
      const r = await codexReq(dest, 'thread/resume', { threadId: resumeId, ...params });
      if (!aberturaAtual()) return false;
      const rid = r && (r.threadId || r.thread && r.thread.id) || resumeId;
      attachCodexThread(paneId, rid, r || {}, settings);
      return true;
    } catch (e) {
      if (!aberturaAtual()) return false;
      if (!/no rollout found for thread id/i.test(String(e && e.message || e))) throw e;
      fioInvalido = true;
    }
  }
  const res = await codexReq(dest, 'thread/start', params);
  if (!aberturaAtual()) return false;
  const tid = res && (res.threadId || res.thread && res.thread.id);
  if (!tid) throw new Error('Codex não devolveu a conversa');
  attachCodexThread(paneId, tid, res, settings);
  if (fioInvalido) emit(paneId, 'note', { text: 'O número antigo era de outro motor. Abri uma conversa nova no Codex e mantive o contexto desta tela.' });
  return fioInvalido ? { ok: true, nova: true } : true;
  } finally {
    if (aberturaAtual()) paneStarts.delete(paneId);
  }
});

function codexApplySettings(paneId, changes) {
  const identidade = codexPaneIdentity.get(paneId);
  const anterior = codexSettingsQueue.get(paneId);
  const fila = { identidade, promessa: null };
  const aplicar = () => {
    if (codexPaneIdentity.get(paneId) !== identidade) throw new Error('Esta conversa foi fechada enquanto as escolhas aguardavam.');
    return codexApplySettingsAgora(paneId, changes);
  };
  fila.promessa = anterior && anterior.identidade === identidade
    ? anterior.promessa.catch(() => {}).then(aplicar) : Promise.resolve().then(aplicar);
  codexSettingsQueue.set(paneId, fila);
  const limpar = () => { if (codexSettingsQueue.get(paneId) === fila) codexSettingsQueue.delete(paneId); };
  fila.promessa.then(limpar, limpar);
  return fila.promessa;
}

async function codexApplySettingsAgora(paneId, changes) {
  const tid = codex.paneToThread.get(paneId);
  if (!tid) throw new Error('Abra uma conversa primeiro.');
  const identidade = codexPaneIdentity.get(paneId);
  const settings = codexSettingsFor(paneId, changes);
  if (changes.cwd && destinoDoCwd(changes.cwd) !== destinoDoPane(paneId)) throw new Error('Troque a pasta pelo menu para mudar entre Mac e VPS.');
  if (codexPaneBilling.get(paneId) === 'api') {
    if (settings.experimentalContext) throw new Error('O contexto experimental exige login ChatGPT. Use a assinatura neste chat.');
    settings.serviceTier = 'default';
  }
  if (codex.paneTurn.has(paneId)) {
    codexPendingSettings.set(paneId, settings);
    return { ok: true, pending: true, settings: codexPaneSettings.get(paneId) || {}, requestedSettings: settings, message: 'As escolhas entram no próximo envio.' };
  }
  // Config não é campo de turn/start: reaplicar somente a esta conversa via resume.
  const response = await codexReq(destinoDoPane(paneId), 'thread/resume', (typeof estudoNasInstrucoesDoCodex === 'function' ? estudoNasInstrucoesDoCodex : (_id, x) => x)(paneId, { threadId: tid, ...codexThreadParams(settings, codexPaneBilling.get(paneId)) }));   // g2-estudar
  if (codex.paneToThread.get(paneId) !== tid || codexPaneIdentity.get(paneId) !== identidade) throw new Error('Esta conversa foi fechada enquanto as escolhas eram aplicadas.');
  const previousMode = (codexPaneSettings.get(paneId) || {}).collaborationMode || 'default';
  codexPaneSettings.set(paneId, { ...settings, collaborationMode: previousMode });
  codexPendingSettings.set(paneId, settings);
  const effective = codexEffectiveSettings(paneId, response || {});
  const pending = codexPendingSettings.has(paneId);
  return { ok: true, settings: effective, pending,
    ...(pending ? { requestedSettings: settings, message: 'A escolha será aplicada no próximo envio.' } : {}) };
}
handle('pane:settings', async (_e, data) => {
  if (motorAcp(data.engine) || data.engine === 'gemini') return { ok: false, error: 'Estes ajustes pertencem ao Codex.' };
  if (data.engine === 'claude') return { ok: false, error: 'Estes ajustes pertencem ao Codex.' };
  try { return await codexApplySettings(data.paneId, data); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/* A conta do Claude mudou (a de antes chegou perto do limite) e este chat está PARADO: o processo
   dele é refeito na conta nova, na MESMA conversa (--resume; o histórico é arquivo compartilhado).
   Chat trabalhando, com tarefa em segundo plano, em worktree ou na VPS fica como está: o processo
   vivo guarda o login e termina o que começou na conta antiga. */
function religarSeContaMudou(paneId) {
  const st = claudePanes.get(paneId);
  if (!st || !st.conta || st.rodando || st.provedor || !st.opts || presoNaConta(st)) return false;
  const ativa = contasClaude.contaAtiva();
  if (ativa.id === st.conta) return false;
  const de = EH_EQUIPE ? '' : contasClaude.emailDaConta(st.conta);
  const opts = { ...st.opts, resumeId: st.sessionId || st.opts.resumeId, fork: undefined };
  const herdadas = st.fundo ? st.fundoLista : null;
  if (!claudeStart(paneId, opts, herdadas)) return false;
  if (herdadas) emit(paneId, 'agentes', { ev: 'lista', tarefas: [], em: Date.now() });   // o contador era do processo de antes
  emit(paneId, 'note', { text: 'Conta do Claude trocada' + (de ? ' de ' + de : '') + ' para ' + ((!EH_EQUIPE && contasClaude.emailDaConta(ativa.id)) || 'outra conta') + '. A conversa continua de onde estava.' });
  return true;
}

handle('pane:send', async (_e, data) => {
  const { paneId, engine, text, attachments = data.anexos || [] } = data;
  if (engine === 'gemini') return cli.enviar(paneId, text, attachments);
  /* O ACP aceita objetos de anexo para preservar nome, miniatura e tamanho ao reabrir.
     A imagem vai como bloco do protocolo quando o agente anuncia que aceita; o resto vira
     lista de caminhos no fim do texto, feito pelo próprio acp.js. */
  if (motorAcp(engine)) return acp.enviar(paneId, text, attachments || []);
  if (engine === 'claude') {
    cancelarSono(paneId);
    acordar(paneId);
    religarSeContaMudou(paneId);
    modoDaVezClaudeG4(paneId, data.planejar === true);   // g4-seguranca: "Planejar primeiro" só nesta mensagem
    // No Mac a interface continua usando o texto com a lista de caminhos; na VPS a foto vai
    // embutida em base64 (R2-013), porque o processo remoto nao enxerga o disco do Mac.
    const daVez = claudeAttachmentContent(text, attachments, ehRemoto(claudeCwd.get(paneId)));
    const comando = /^\s*\//.test(String(text || ''));   // comando da barra só vale sozinho (a perdida espera a próxima), e o Claude não grava o texto dele
    const content = comando ? daVez : comAsPerdidas(paneId, daVez);
    const foi = escreverClaude(paneId, { type: 'user', message: { role: 'user', content } });
    // marca que este painel esta no meio de um turno: e isso que o aviso de fechar a janela le
    if (foi) {
      const st = claudePanes.get(paneId);
      if (st) {
        if (!comando) { falasPerdidas.delete(chaveDaPerdida(paneId, st)); mandouParaClaude(paneId, st, content); }
        if (!st.rodando) st.desde = Date.now();   // começo do turno: a tela que volta mostra o tempo certo
        st.rodando = true; st.interrompido = false; st.somTurno = crypto.randomUUID();
        somConclusao.iniciar(paneId, st.somTurno);
      }
    }
    return foi;
  }
  const tid = codex.paneToThread.get(paneId);
  if (!tid) return false;
  const identidade = codexPaneIdentity.get(paneId);
  const dest = destinoDoPane(paneId);
  const mesmoChat = () => codex.paneToThread.get(paneId) === tid && codexPaneIdentity.get(paneId) === identidade;
  if (codexPaneBilling.get(paneId) === 'api') await validarUsoAstra();
  if (!mesmoChat()) return false;
  const previous = codexPaneSettings.get(paneId) || {};
  let settings = codexSettingsFor(paneId, data);
  if (settings.experimentalContext !== previous.experimentalContext) {
    if (codex.paneTurn.has(paneId)) throw new Error('Espere o trabalho terminar para mudar o contexto.');
    const updated = await codexApplySettings(paneId, data);
    if (!mesmoChat()) return false;
    // resume pode devolver o esforço do turno anterior. O envio deve manter o
    // snapshot escolhido pelo usuário, sem confundir intenção com valor efetivo.
    settings = codexProtocol.normalizeSettings(updated.settings, settings);
  }
  if (data.cwd && destinoDoCwd(data.cwd) !== destinoDoPane(paneId)) throw new Error('Troque a pasta pelo menu para mudar entre Mac e VPS.');
  if (codexPaneBilling.get(paneId) === 'api') settings.serviceTier = 'default';
  const input = codexProtocol.userInput(text, attachments, { fs, destination: destinoDoPane(paneId) });
  const policy = CODEX_MODE[settings.approval] || CODEX_MODE.bypass;
  const revision = codexSettingsRevision.get(paneId) || 0;
  const turnRevision = codexTurnRevision.get(paneId) || 0;
  codexPendingSettings.set(paneId, settings);
  const response = await codexReq(dest, 'turn/start', { threadId: tid, input, ...codexProtocol.turnSettings(settings, policy) });
  if (!mesmoChat()) {
    // O servidor pode aceitar o envio depois do fechamento. Interromper ESTE turno,
    // sem escrever estado nem eventos no painel que já foi reutilizado.
    if (response && response.turn && response.turn.id && !['completed', 'failed', 'interrupted'].includes(response.turn.status)) {
      codexReq(dest, 'turn/interrupt', { threadId: tid, turnId: response.turn.id }).catch(() => {});
    }
    return false;
  }
  if ((codexSettingsRevision.get(paneId) || 0) === revision) {
    codexPaneSettings.set(paneId, settings);
    codexPendingSettings.delete(paneId);
    emit(paneId, 'settings', { ...settings, effective: true, pending: false });
  } else if (codexPendingSettings.has(paneId)) {
    // O servidor informou valores diferentes depois de aceitar o turno. Eles
    // vencem: não reanunciar o esforço escolhido como se tivesse sido aplicado.
    codexPendingSettings.delete(paneId);
    emit(paneId, 'settings', { ...(codexPaneSettings.get(paneId) || {}), effective: true, pending: false });
  }
  if (response && response.turn && response.turn.id && !['completed', 'failed', 'interrupted'].includes(response.turn.status) && (codexTurnRevision.get(paneId) || 0) === turnRevision) {
    codex.paneTurn.set(paneId, response.turn.id);
    somConclusao.iniciar(paneId, response.turn.id);
  }
  // Notificações thread/settings/updated são autoritativas; esta emissão confirma
  // que o servidor aceitou o pedido com as escolhas transmitidas.
  return true;
});

handle('pane:compactar', async (_e, { paneId, engine }) => {
  somConclusao.cancelar(paneId);
  if (engine === 'gemini') return { error: 'Comece uma conversa nova no Gemini quando ela ficar longa.' };
  if (motorAcp(engine)) return { error: 'O agente ACP não tem "compactar" por aqui. Comece uma conversa nova quando ela ficar longa.' };
  if (engine === 'claude') {
    cancelarSono(paneId);
    acordar(paneId);
    if (!escreverClaude(paneId, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/compact' }] } })) return { error: 'sessão fora do ar' };
    const st = claudePanes.get(paneId);
    if (st) { if (!st.rodando) st.desde = Date.now(); st.rodando = true; st.interrompido = false; }
    return { ok: true };
  }
  const tid = codex.paneToThread.get(paneId);
  if (!tid) return { error: 'nenhuma conversa aberta' };
  try { await codexReq(destinoDoPane(paneId), 'thread/compact/start', { threadId: tid }); return { ok: true }; }
  catch (e) { return { error: String(e && e.message || e) }; }
});

handle('pane:steer', async (_e, data) => {
  const { paneId, engine, text, attachments = data.anexos || [] } = data;
  if (engine === 'gemini') return { error: 'Espere o Gemini terminar ou clique em parar.' };
  if (motorAcp(engine)) return { error: 'Neste motor não dá para falar no meio do trabalho. Espere terminar ou clique em parar.' };
  if (engine === 'claude') {
    acordar(paneId);
    // Mesmo tratamento remoto do pane:send (R2-013): sem isso, steerar com foto na VPS
    // mandava o caminho local do Mac, que o Claude remoto nao consegue abrir.
    const content = claudeAttachmentContent(text, attachments, ehRemoto(claudeCwd.get(paneId)));
    if (!escreverClaude(paneId, { type: 'user', message: { role: 'user', content } })) return { error: 'sessão fora do ar' };
    const st = claudePanes.get(paneId);
    if (st) mandouParaClaude(paneId, st, content, true);
    return { ok: true };
  }
  const tid = codex.paneToThread.get(paneId);
  const turno = codex.paneTurn.get(paneId);
  if (!tid || !turno) return { error: 'nenhum trabalho em andamento' };
  try {
    const input = codexProtocol.userInput(text, attachments, { fs, destination: destinoDoPane(paneId) });
    await codexReq(destinoDoPane(paneId), 'turn/steer', { threadId: tid, expectedTurnId: turno, input });
    return { ok: true };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

handle('pane:interrupt', async (_e, { paneId, engine }) => {
  somConclusao.cancelar(paneId);
  if (engine === 'gemini') { cli.parar(paneId, true); return true; }
  // o ACP tem cancelamento de verdade (session/cancel): o turno termina com stopReason
  if (motorAcp(engine)) { acp.interromper(paneId); return true; }
  if (engine === 'claude') {
    const st = claudePanes.get(paneId);
    if (st && st.rodando) st.interrompido = true;   // o 'result' que vem a seguir não é erro: foi o Parar
    if (st) st.falas = [];   // parou: o que ele tinha mandado não volta sozinho
    escreverClaude(paneId, { type: 'control_request', request_id: 'i' + Date.now(), request: { subtype: 'interrupt' } });
    return true;
  }
  const tid = codex.paneToThread.get(paneId);
  const turn = codex.paneTurn.get(paneId);
  if (tid && turn) { try { await codexReq(destinoDoPane(paneId), 'turn/interrupt', { threadId: tid, turnId: turn }); } catch {} }
  return true;
});

handle('pane:stop', async (_e, { paneId, engine }) => {
  cancelarNomesPainel(paneId);
  somConclusao.cancelar(paneId);
  paneStarts.delete(paneId);
  const delta = filaDelta.get(paneId);
  if (delta) { clearTimeout(delta.timer); filaDelta.delete(paneId); }
  soltarFio(paneId);   // parou: a conversa fica livre para a outra tela abrir
  if (engine === 'gemini') { cli.parar(paneId); return true; }
  // ramo NOVO na frente: mata o processo do agente e devolve o "cancelled" a quem esperava
  if (motorAcp(engine)) { descartarPermissoesAcp(paneId); acp.parar(paneId); return true; }
  if (engine === 'claude') claudeStop(paneId);
  else {
    const tid = codex.paneToThread.get(paneId);
    const identidade = codexPaneIdentity.get(paneId);
    const turno = codex.paneTurn.get(paneId);
    // O codex app-server e um processo so, compartilhado por todos os chats. Fechar o chat
    // apenas esquecia o apontamento: o turno continuava vivo la dentro, rodando comando e
    // editando arquivo no Mac, sem aparecer em lugar nenhum e sem jeito de parar. Aqui a
    // gente manda parar de verdade — com limite de 1,5s pra nao travar quem fechou a aba.
    if (tid && turno) {
      try {
        await Promise.race([
          codexReq(destinoDoPane(paneId), 'turn/interrupt', { threadId: tid, turnId: turno }),
          new Promise(r => setTimeout(r, 1500)),
        ]);
      } catch {}
    }
    // Outro chat pode ter ocupado o mesmo painel enquanto a interrupção aguardava.
    // Nesse caso, a limpeza antiga não pode apagar destino, escolhas ou turno novos.
    if (paneStarts.has(paneId) || codex.paneToThread.get(paneId) !== tid || codexPaneIdentity.get(paneId) !== identidade) {
      if (tid && codex.paneToThread.get(paneId) !== tid && codex.threadToPane.get(tid) === paneId) codex.threadToPane.delete(tid);
      return true;
    }
    codex.paneTurn.delete(paneId);
    codexApiCortado.delete(paneId);
    if (tid) {
      codex.threadToPane.delete(tid);
      // So apaga o apontamento se ele ainda for para ESTA conversa. Durante a espera de 1,5s
      // do turn/interrupt o painel pode ter comecado uma conversa nova (arrastar o chat, trocar
      // a pasta) — apagar aqui mataria a nova. E a mesma guarda que o Claude ja tem no close.
      if (codex.paneToThread.get(paneId) === tid) codex.paneToThread.delete(paneId);
    }
    codexPaneDest.delete(paneId);
    codexPaneIdentity.delete(paneId);
    codexPaneBilling.delete(paneId);
    codexPaneSettings.delete(paneId);
    codexPaneAgents.delete(paneId);
    codexSettingsRevision.delete(paneId);
    codexPendingSettings.delete(paneId);
    codexTurnRevision.delete(paneId);
    for (const [thread, owner] of codexAgentOwners) if (owner === paneId) codexAgentOwners.delete(thread);
    for (const [key, pending] of pendingApprovals) if (pending.paneId === paneId) pendingApprovals.delete(key);
    for (const [key, owner] of codexProcessPanes) if (owner === paneId) codexProcessPanes.delete(key);
  }
  return true;
});

handle('pane:approve', (_e, { key, allow, paneId, sempre }) => {
  const a = pendingApprovals.get(key);
  if (!a || (paneId !== undefined && a.paneId !== paneId) || typeof allow !== 'boolean') return false;
  if (sempre !== undefined && typeof sempre !== 'boolean') return false;
  /* "Sempre permitir" só vale se ESTE pedido ofereceu (allowAlways no evento que foi para a
     tela): um "sempre" que chegasse para um pedido sem essa opção vira o permitir de uma vez. */
  const ehSempre = allow && sempre === true && !!(a.evento && a.evento.dados && a.evento.dados.allowAlways);
  /* leva 12.2 — OBRIGATÓRIO: sem este ramo o clique caía no caminho do Codex, o cartão sumia
     da tela e o agente ACP ficava pendurado esperando a resposta para sempre. */
  if (a.kind === 'acp') {
    const ok = acp.responderPermissao(a.paneId, a.rpcId, allow, ehSempre) !== false;
    if (ok) pendingApprovals.delete(key);
    return ok;
  }
  if (a.kind === 'claude') {
    if (!pedidoClaudeAtual(a)) { pendingApprovals.delete(key); return false; }
    // "sempre": devolve as regras que o próprio Claude sugeriu (é assim que o terminal dele faz)
    const permitir = { behavior: 'allow', updatedInput: a.input };
    if (ehSempre && Array.isArray(a.sugestoes) && a.sugestoes.length) permitir.updatedPermissions = a.sugestoes;
    const sent = escreverClaude(a.paneId, {
      type: 'control_response', response: { request_id: a.reqId, subtype: 'success',
        response: allow ? permitir : { behavior: 'deny', message: 'Negado por você' } },
    });
    if (sent) pendingApprovals.delete(key);
    return sent;
  }
  try {
    const result = codexProtocol.requestResponse(a, { allow, sempre: ehSempre });
    if (!codexReply(a.destino, a.rpcId, result)) return false;
    pendingApprovals.delete(key);
    return true;
  } catch { return false; }
});

/* R2-012: o celular reconecta depois de dormir e nao repunha nem o turno que terminou
   escondido nem a aprovacao pendente. So LEITURA do estado real do Mac (nada aqui muda nada),
   pra mobile.js decidir se pode reler o historico ou reexibir a tarja sem esperar recarregar
   a pagina inteira. */
function estadoPane(paneId) {
  const st = claudePanes.get(paneId);
  // R3-010: faltava Gemini (cli) e ACP/Grok (acp) — so' Claude e Codex eram vistos,
  // e o celular reconectava achando que o turno tinha acabado
  const busy = !!(st && st.rodando) || codex.paneTurn.has(paneId) || cli.ocupado(paneId) || acp.ocupado(paneId);
  let aprovacao = null;
  for (const a of pendingApprovals.values()) {
    if (/^claude(?:-|$)/.test(a.kind) && !pedidoClaudeAtual(a)) continue;
    if (a.paneId === paneId && a.evento) { aprovacao = a.evento; break; }
  }
  return { busy, aprovacao, ...(busy && st && st.desde ? { desde: st.desde } : {}) };
}
handle('pane:estado', (_e, { paneId }) => estadoPane(paneId));

/* 26/09: resposta da janelinha de perguntas do Claude (AskUserQuestion). answers = { "texto da
   pergunta": "opção escolhida" } (várias escolhas vão juntas, separadas por vírgula, como o
   terminal dele faz). pular = ele fechou sem responder: o Claude segue sem as respostas. */
handle('pane:perguntas', (_e, { key, paneId, answers, pular } = {}) => {
  const a = pendingApprovals.get(key);
  if (!a || a.kind !== 'claude-perguntas' || !pedidoClaudeAtual(a) || (paneId !== undefined && a.paneId !== paneId)) return { error: 'Esta pergunta já foi encerrada.' };
  let resposta;
  if (pular) resposta = { behavior: 'deny', message: 'O usuário fechou as perguntas sem responder. Siga com a melhor escolha e diga qual foi, ou pergunte de outro jeito.' };
  else {
    const limpas = {};
    for (const q of a.input.questions || []) {
      const v = answers && answers[q.question];
      if (typeof v === 'string' && v.trim()) limpas[q.question] = v.trim().slice(0, 4000);
    }
    if (!Object.keys(limpas).length) return { error: 'Escolha pelo menos uma resposta.' };
    resposta = { behavior: 'allow', updatedInput: { ...a.input, answers: limpas } };
  }
  const ok = escreverClaude(a.paneId, { type: 'control_response', response: { request_id: a.reqId, subtype: 'success', response: resposta } });
  if (!ok) return { error: 'O motor caiu. A resposta continua aqui para tentar de novo.' };
  pendingApprovals.delete(key);
  return { ok: true };
});
/* 26/09: o plano pronto do modo Plano. aprovar = "Executar": volta para o modo de antes (o
   Claude troca sozinho, na mesma conversa, pelo updatedPermissions). Sem aprovar, o que ele
   escreveu vai como ajuste e o Claude continua planejando. */
handle('pane:plano', (_e, { key, paneId, aprovar, modo, texto } = {}) => {
  const a = pendingApprovals.get(key);
  if (!a || a.kind !== 'claude-plano' || !pedidoClaudeAtual(a) || (paneId !== undefined && a.paneId !== paneId)) return { error: 'Este plano já foi respondido.' };
  let resposta;
  if (aprovar) {
    resposta = { behavior: 'allow', updatedInput: a.input };
    const alvo = CLAUDE_MODE[modo] || 'bypassPermissions';
    if (alvo !== 'plan') resposta.updatedPermissions = [{ type: 'setMode', mode: alvo, destination: 'session' }];
    // o motor nasceu em Plano: a partir daqui vale o modo de volta (o aceite automático depende disso)
    const motor = claudePanes.get(a.paneId);
    if (motor && alvo !== 'plan') motor.modo = Object.keys(CLAUDE_MODE).find(k => CLAUDE_MODE[k] === alvo) || 'bypass';
  } else {
    const t = String(texto || '').trim().slice(0, 4000);
    resposta = { behavior: 'deny', message: t ? 'O usuário quer ajustar o plano antes de executar: ' + t : 'O usuário ainda não aprovou. Continue planejando e apresente o plano de novo.' };
  }
  const ok = escreverClaude(a.paneId, { type: 'control_response', response: { request_id: a.reqId, subtype: 'success', response: resposta } });
  if (!ok) return { error: 'O motor caiu. Tente de novo.' };
  pendingApprovals.delete(key);
  return { ok: true };
});

handle('pane:respond', async (_e, data) => {
  const a = pendingApprovals.get(data.key);
  if (!a || a.paneId !== data.paneId) return { error: 'Esta pergunta já foi encerrada.' };
  // guarda da leva 12.2: pedido do ACP só sai pelo Permitir/Negar; aqui embaixo é o Codex
  if (a.kind === 'acp') return { error: 'Este pedido é do agente ACP: responda em Permitir ou Negar.' };
  try {
    if (a.kind === 'async') {
      if (data.action === 'cancel') { pendingApprovals.delete(data.key); return { ok: true }; }
      const answers = codexProtocol.answersFor(a.questions, data.answers);
      const text = 'Respostas às perguntas anteriores:\n' + a.questions.map(q => q.question + '\n' + answers[q.id].answers.join(', ')).join('\n\n');
      const turnId = codex.paneTurn.get(a.paneId);
      if (turnId) await codexReq(a.destino, 'turn/steer', { threadId: a.threadId, expectedTurnId: turnId, input: [{ type: 'text', text }] });
      else {
        // Resposta humana recebida depois do turno: mensagem nova na mesma conversa.
        // Reusa o envio normal para respeitar escolhas pendentes e limite de créditos.
        const sent = await HANDLERS['pane:send'](_e, { paneId: a.paneId, engine: 'codex', text });
        if (sent === false) throw new Error('A conversa precisa ser reaberta antes de responder.');
      }
    } else {
      const response = codexProtocol.requestResponse(a, data);
      if (!codexReply(a.destino, a.rpcId, response)) throw new Error('O motor caiu. A resposta continua aqui para tentar novamente.');
    }
    pendingApprovals.delete(data.key);
    emit(a.paneId, 'question-resolved', { key: data.key });
    return { ok: true };
  } catch (e) { return { error: String(e && e.message || e) }; }
});

async function buscarModelosCodex() {
  try {
    await codexStart();
    const r = await codexReq('local', 'model/list', {});
    const arr = (r && (r.data || r.models || r)) || [];
    return arr.filter(m => !m.hidden).map(m => ({
      id: m.id || m.model,
      nome: m.displayName || m.id,
      desc: m.description || '',
      efforts: (m.supportedReasoningEfforts || []).map(e => ({ id: e.reasoningEffort, desc: e.description || '' })),
      padraoEffort: m.defaultReasoningEffort || 'medium',
      padrao: !!m.isDefault,
      serviceTiers: m.serviceTiers || (m.additionalSpeedTiers || []).map(id => ({ id: id === 'fast' ? 'priority' : id, name: id, description: '' })),
      defaultServiceTier: m.defaultServiceTier || 'default',
      inputModalities: m.inputModalities || ['text', 'image'],
      multiAgentVersion: m.multiAgentVersion || null,
    }));
  } catch { return []; }
}
handle('codex:models', async () => catalogoModelos.ultimosModelosCodex(await buscarModelosCodex()));

/* O catálogo fica fora do config.json: o renderizador grava as abas com frequência e um
   retrato antigo da tela poderia apagar a data e os avisos novos. Um check por dia; a
   verificação também roda com o app aberto, sem iniciar conversa nem gastar créditos. */
const CAMINHO_CATALOGO = () => path.join(app.getPath('userData'), 'catalogo-modelos.json');
const UM_DIA = 24 * 60 * 60 * 1000;
let verificandoCatalogo = false;
function lerCatalogo() {
  try { return JSON.parse(fs.readFileSync(CAMINHO_CATALOGO(), 'utf8')); }
  catch { return { modelos: {}, checadoEm: {}, pendentes: [] }; }
}
function salvarCatalogo(estado) { gravarSeguro(CAMINHO_CATALOGO(), JSON.stringify(estado, null, 2)); }
function avisarCatalogo(estado) {
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) {
    enviarATodas('catalogo:atualizado', estado);
  }
  avisarWeb('catalogo:atualizado', estado);   // celular e time
}
handle('catalogo:estado', () => lerCatalogo());
handle('catalogo:visto', (_e, ids) => {
  const estado = lerCatalogo();
  const vistos = new Set(Array.isArray(ids) ? ids.filter(x => typeof x === 'string') : []);
  estado.pendentes = (estado.pendentes || []).filter(x => !vistos.has(x.engine + ':' + x.id));
  salvarCatalogo(estado);
  return { ok: true };
});
async function verificarCatalogo() {
  if (verificandoCatalogo) return;
  verificandoCatalogo = true;
  try {
    let estado = lerCatalogo();
    const agora = Date.now();
    const faltam = (EH_EQUIPE ? ['claude'] : ['claude', 'codex']).filter(e => agora - (estado.checadoEm?.[e] || 0) >= UM_DIA);
    if (!faltam.length) return;
    const resultados = await Promise.allSettled(faltam.map(async (engine) => {
      if (engine === 'claude') {
        // no time a conta vem por token na hora de cada conversa: a lista é pública, vai direto
        if (!EH_EQUIPE) {
          const auth = await rodar(CLAUDE_BIN, ['auth', 'status'], 25000);
          let conta = {}; try { conta = JSON.parse(auth.out || '{}'); } catch {}
          if (!conta.loggedIn) return null;
        }
        const resposta = await fetch('https://platform.claude.com/docs/en/models/overview.md',
          { signal: AbortSignal.timeout(20000) });
        if (!resposta.ok) throw new Error('Anthropic respondeu HTTP ' + resposta.status);
        const markdown = await resposta.text();
        if (markdown.length > 500000) throw new Error('Tabela da Anthropic grande demais');
        return catalogoModelos.modelosClaudeDoMarkdown(markdown);
      }
      const modelos = catalogoModelos.ultimosModelosCodex(await buscarModelosCodex());
      return modelos.length ? modelos : null;
    }));
    // O usuário pode ter fechado um aviso enquanto a rede respondia. Releia antes
    // de gravar para não trazer de volta um aviso que ele já dispensou.
    estado = lerCatalogo();
    let mudou = false;
    estado.diario ||= [];
    estado.mudancas ||= [];
    for (let i = 0; i < faltam.length; i++) {
      const engine = faltam[i], r = resultados[i];
      if (r.status !== 'fulfilled' || !r.value) {
        if (r.status === 'rejected') anota('catálogo de modelos indisponível:', engine, String(r.reason));
        estado.diario.push({ em: agora, engine, resultado: 'Sem lista válida; mantive os modelos anteriores.' });
        mudou = true;
        continue;
      }
      // Duas versões competem: a última validada e a lista nova da fonte oficial.
      // Só a lista completa e ligada à conta entra no menu; o revisor roda diariamente.
      const antes = estado.modelos?.[engine] || (engine === 'claude'
        ? catalogoModelos.VERSOES_ANTIGAS_CLAUDE : catalogoModelos.VERSOES_ANTIGAS_CODEX);
      const novos = catalogoModelos.novidades(antes, r.value);
      estado.modelos ||= {};
      estado.checadoEm ||= {};
      estado.pendentes ||= [];
      estado.modelos[engine] = r.value;
      estado.checadoEm[engine] = agora;
      for (const m of novos) if (!estado.pendentes.some(x => x.engine === engine && x.id === m.id)) {
        estado.pendentes.push({ engine, id: m.id, nome: m.nome });
        estado.mudancas.push({ em: agora, engine,
          texto: 'Incluí ' + m.nome + ' porque apareceu na lista oficial da conta ou do fornecedor.' });
      }
      estado.diario.push({ em: agora, engine,
        resultado: novos.length ? novos.length + ' modelo(s) novo(s); lista atualizada.' : 'Sem modelo novo; lista confirmada.' });
      mudou = true;
      if (novos.length) anota('modelos novos:', engine, novos.map(m => m.id).join(', '));
    }
    if (mudou) {
      estado.diario = estado.diario.slice(-180);
      estado.mudancas = estado.mudancas.slice(-120);
      salvarCatalogo(estado); avisarCatalogo(estado);
    }
  } catch (e) { anota('falha no radar de modelos:', e && e.message); }
  finally { verificandoCatalogo = false; }
}

/* Apps do ChatGPT (os conectores da CONTA, nao os MCP daqui do Mac).
   Duas chamadas: app/list diz o que existe na conta e app/installed diz o que ja esta ligado
   nesta maquina. A conta pode nao ter direito a isso — o app-server responde 403 — e nesse
   caso a tela mostra o recado em vez de ficar vazia. So o destino local: a conta da VPS e
   outra, e o "ligado nesta maquina" de la nao diz nada sobre este Mac. */
handle('codex:apps', async () => {
  try { await codexStart('local'); }
  catch (e) { return { error: 'O Codex não está no ar: ' + String((e && e.message) || e).slice(0, 160) }; }
  const [lista, instalados] = await Promise.all([
    codexReq('local', 'app/list', {}, 20000).catch((e) => ({ __erro: String((e && e.message) || e) })),
    codexReq('local', 'app/installed', {}, 20000).catch((e) => ({ __erro: String((e && e.message) || e) })),
  ]);
  /* o 403 do catalogo vem com uma pagina HTML inteira do Cloudflare junto: jogar isso na tela
     nao ajuda ninguem. Corta na primeira tag — mas se a mensagem COMECAR com "<" nao sobraria
     texto nenhum, e ai o recado sumia e a tela dizia "nenhum App", que e' mentira. */
  const limpa = (t) => {
    const cru = String(t || '').trim();
    const semTag = cru.split('<')[0].trim();
    return (semTag || cru.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || 'o Codex recusou o pedido').slice(0, 160);
  };
  /* o "sem acesso" tem de ser procurado no texto INTEIRO: cortado em 160 caracteres, o "403"
     da pagina do Cloudflare fica de fora e o recado amigavel virava sopa de HTML picotado */
  const semAcesso = (t) => /\b403\b|forbidden|not permitted|unauthorized/i.test(String(t || ''));
  const falhouLista = !!(lista && lista.__erro);
  const falhouInst = !!(instalados && instalados.__erro);
  const erroLista = falhouLista ? limpa(lista.__erro) : '';
  const erroInst = falhouInst ? limpa(instalados.__erro) : '';
  const apps = codexProtocol.mergeApps(falhouLista ? null : lista, falhouInst ? null : instalados);
  /* so' e' ERRO quando as DUAS falharam. Catalogo vazio com o installed fora do ar nao e'
     "nao consegui ler": e' que nao ha App nenhum mesmo. */
  if (!apps.length && falhouLista && falhouInst) {
    return { error: (semAcesso(lista.__erro) || semAcesso(instalados.__erro))
      ? 'Sua conta do ChatGPT ainda não libera a lista de Apps por aqui.'
      : ('Não consegui ler os Apps: ' + (erroLista || erroInst)) };
  }
  /* deu pra listar mesmo com uma das duas fora do ar. Mostra o que da' e diz qual metade esta
     faltando — senao a tela mente sem avisar. */
  const aviso = erroLista ? 'Só consegui ver o que já está instalado neste Mac.'
    : erroInst ? 'Não consegui ver quais já estão ligados aqui: o estado pode estar desatualizado.'
    : '';
  return { apps, aviso };
});

/* ===================== LEVA 10 — TORRE, GIT E RADAR DE VERSAO =====================
   Tres leituras, nenhuma delas destrutiva: quem esta trabalhando agora nesta maquina, o que
   mudou na pasta do chat, e se algum motor ficou para tras. Todas entram por handle() de
   proposito — sao LEITURA, e o iPhone roda o mesmo app.js, entao ele ganha as tres de graca
   sem nenhum poder novo (o telefone ja alcanca fs:read, arquivo:ver e term:run). */

/* ---- 10.1: sessoes do Claude vivas nesta maquina, dentro OU fora do Cockpit ----
   (VS Code, Terminal, robo agendado). SEMPRE pelo CLAUDE_BIN: no shell do dono a palavra
   "claude" e um APELIDO de ssh para a VPS, entao chamar pelo nome abriria uma conexao remota
   em vez de listar coisa nenhuma. Cache curto porque a Torre repinta de 4 em 4 segundos e o
   comando leva quase 1s. */
let cacheAgentes = { quando: 0, itens: [] };
handle('agentes:claude', async () => {
  if (Date.now() - cacheAgentes.quando < 15000) return { itens: cacheAgentes.itens };
  try {
    const r = await rodar(CLAUDE_BIN, ['agents', '--json'], 20000);
    /* rodar() nunca rejeita: falha e estouro de tempo chegam como {err} com saida vazia. Isso
       NAO pode virar "nenhuma sessao" nem apagar a lista boa de antes — a tela mentiria dizendo
       que nada esta rodando bem na hora em que o comando falhou. */
    if (r.err && !String(r.out || '').trim()) throw (r.err instanceof Error ? r.err : new Error(String(r.err)));
    const arr = JSON.parse(String(r.out || '').trim() || '[]');
    const itens = (Array.isArray(arr) ? arr : []).map((a) => ({
      pid: a.pid, cwd: String((a && a.cwd) || ''), kind: String((a && a.kind) || ''),
      startedAt: Number(a && a.startedAt) || 0,
      sessionId: String((a && a.sessionId) || ''), name: String((a && a.name) || ''),
    }));
    cacheAgentes = { quando: Date.now(), itens };
    return { itens };
  } catch (e) {
    return { itens: cacheAgentes.itens, velho: cacheAgentes.itens.length > 0, error: String((e && e.message) || e).slice(0, 200) };
  }
});

/* ---- 10.3: branch e arquivos mexidos da pasta do chat ----
   R7: pasta na VPS sai NULO. O git roda no Mac; apontar o -C para "vps:/opt/..." abriria um
   caminho que nao existe aqui e o chip mostraria a branch errada (ou nenhuma) sem avisar. */
/* O git CITA o caminho (formato do C, igual ao do JSON) sempre que ele tem espaco, aspas ou
   barra invertida — e o core.quotePath=false so resolve ACENTO, nao espaco. Sem desfazer as
   aspas aqui o nome sai com aspas na lista e o "git diff -- '\"a b.txt\"'" devolve VAZIO: o
   arquivo nunca abriria. Devolve '' quando NAO e um caminho citado inteiro, para o chamador
   conseguir distinguir "R antigo -> novo" de um nome que por acaso tem " -> " dentro. */
const gitCitado = (s) => {
  const t = String(s || '');
  if (t.length < 2 || t[0] !== '"' || t[t.length - 1] !== '"') return '';
  try { const v = JSON.parse(t); return typeof v === 'string' ? v : ''; } catch { return ''; }
};
handle('git:status', async (_e, o) => {
  const cwd = o && o.cwd;
  if (!cwd || ehRemoto(cwd)) return null;
  try { if (!fs.statSync(cwd).isDirectory()) return null; } catch { return null; }
  // -C sobe sozinho ate a raiz do repositorio: subpasta de projeto tambem mostra a branch
  const r = await rodar('git', ['-C', cwd, '-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-b'], 8000);
  if (r.err) return null;                       // pasta fora de repositorio: sem chip, sem recado
  const linhas = String(r.out || '').split('\n').filter(Boolean);
  let branch = '';
  const arquivos = [];
  for (const l of linhas) {
    // repositorio recem-criado responde "## No commits yet on main": sem esta linha o chip
    // do cabecalho escreveria "No" no lugar do nome da branch
    if (l.startsWith('## No commits yet on ')) { branch = l.slice(21).split('...')[0].split(' ')[0]; continue; }
    if (l.startsWith('## ')) { branch = l.slice(3).split('...')[0].split(' ')[0]; continue; }
    const estado = l.slice(0, 2).trim();
    let nome = l.slice(3).trim();
    // caminho unico entre aspas (inclusive um chamado literalmente "a -> b.txt")
    const inteiro = gitCitado(nome);
    // nome ANTIGO citado (porque tem espaco) pode ter ' -> ' DENTRO das aspas: procurar a
    // seta na string inteira acha essa primeiro e corta o nome no meio (bug real, git 2.54).
    // Por isso: se comeca com aspas, pula o nome citado inteiro antes de procurar a seta.
    const citado = nome[0] === '"' ? nome.match(/^"(?:[^"\\]|\\.)*"/) : null;
    const restoBusca = citado ? nome.slice(citado[0].length) : nome;
    // arquivo renomeado vem como "antigo -> novo": quem interessa e o novo
    const seta = restoBusca.indexOf(' -> ');
    if (seta >= 0) nome = restoBusca.slice(seta + 4);
    // tira as aspas do git: o nome inteiro citado ganha da seta; senao, tira do lado que sobrou
    nome = inteiro || gitCitado(nome) || nome;
    if (nome) arquivos.push({ estado, nome });
  }
  return { branch, arquivos };
});

/* O diff de UM arquivo. Tenta primeiro o que ainda nao entrou no commit; se nao houver nada
   ali (arquivo ja adicionado com "git add"), tenta o que esta em espera. Teto de 120 mil
   letras para um arquivo gigante nao travar a tela. */
handle('git:diff', async (_e, o) => {
  const cwd = o && o.cwd, arquivo = o && o.arquivo;
  if (!cwd || !arquivo || ehRemoto(cwd)) return '';
  const r = await rodar('git', ['-C', cwd, 'diff', '--no-color', '--', arquivo], 10000);
  const texto = String((r && r.out) || '');
  if (r.err || !texto.trim()) {
    const r2 = await rodar('git', ['-C', cwd, 'diff', '--no-color', '--cached', '--', arquivo], 10000);
    return r2.err ? (r.err ? '' : texto.slice(0, 120000)) : String(r2.out || '').slice(0, 120000);
  }
  return texto.slice(0, 120000);
});

/* ---- 12.5: quais motores existem NESTA maquina ----
   A tela usa isto pra nao oferecer um motor que nao esta instalado — e pra explicar como
   instalar, em vez de deixar o painel falhar depois que ele ja mandou a mensagem.
   R6: acharBin devolve o nome quando nao acha; quem responde "existe?" e o temBin. */
/* Modelos do Gemini = os que o Antigravity oferece AGORA (`agy models`). Modelo novo do Google
   (Gemini 4 Argon, quando sair) aparece no menu sozinho, sem atualizar o Cockpit. Só os "gemini-*":
   o Antigravity também lista Claude e GPT-OSS, que têm botão próprio. Guardado por 10 minutos. */
let modelosGeminiCache = { quando: 0, lista: null };
handle('gemini:modelos', async () => {
  if (modelosGeminiCache.lista && Date.now() - modelosGeminiCache.quando < 600000) return modelosGeminiCache.lista;
  if (!temBin('agy')) return [];
  const r = await rodar(acharBin('agy'), ['models'], 25000);
  const lista = String(r.out || '').split('\n').map((l) => l.split('\t')).filter((x) => /^gemini-[\w.-]+$/.test((x[0] || '').trim()) && (x[1] || '').trim())
    .map((x) => ({ id: x[0].trim(), nome: x[1].trim() }));
  if (lista.length) modelosGeminiCache = { quando: Date.now(), lista };
  return lista;
});
handle('motores:disponiveis', () => ({
  claude: fs.existsSync(CLAUDE_BIN) || temBin('claude'),
  // as IAs de chave usam o Claude Code como motor: existem onde ele existe
  deepseek: fs.existsSync(CLAUDE_BIN) || temBin('claude'), mimo: fs.existsSync(CLAUDE_BIN) || temBin('claude'),
  muse: fs.existsSync(CLAUDE_BIN) || temBin('claude'), jusia: false,
  codex: temBin('codex'),
  gemini: false, grok: temBin('grok'),
  // o comando do agente ACP e configuravel: "disponivel" = ha com que rodar o preset padrao
  // (gemini) ou com que baixar um adaptador (npx)
  acp: ['gemini', 'npx', 'opencode', 'qwen'].some((b) => temBin(b)),
  // e QUAL deles existe: sem isto a tela ofereceria o Gemini numa maquina que so tem o npx,
  // e o painel so falharia depois que ele ja tivesse escrito a mensagem
  acpBins: { gemini: temBin('gemini'), npx: temBin('npx'), opencode: temBin('opencode'), qwen: temBin('qwen') },
}));

/* ---- 10.6: versao instalada x ultima publicada de cada motor ----
   Este radar existe porque o Claude ficou 13 versoes para tras sem ninguem perceber.
   O que fica em cache e SO a pergunta ao npm (ela custa rede e a resposta muda pouco). A
   versao INSTALADA e lida na hora, toda vez: guardada, o aviso continuaria aparecendo 20h
   depois de ele ja ter atualizado. */
const VERSOES_PATH = () => path.join(app.getPath('userData'), 'versoes-motores.json');
const NPM_DOS_MOTORES = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
};
async function versoesDosMotores(forcarNpm) {
  const soVersao = (s) => { const m = String(s || '').match(/(\d+\.\d+\.\d+)/); return m ? m[1] : ''; };
  let npmCache = {};
  let fresco = false;
  let quandoAntigo = 0;
  /* forcarNpm: o robo de atualizacao pergunta ao npm de novo a cada volta. Sem isso ele
     herdaria o cache de 20 horas e uma versao lancada de manha so seria instalada a noite. */
  if (!forcarNpm) try {
    const c = JSON.parse(fs.readFileSync(VERSOES_PATH(), 'utf8'));
    if (c && c.quando && (Date.now() - c.quando) < 20 * 60 * 60 * 1000) { npmCache = c.npm || {}; fresco = true; quandoAntigo = c.quando; }
  } catch {}
  const dados = {};
  const npmNovo = { ...npmCache };
  for (const eng of Object.keys(NPM_DOS_MOTORES)) {
    // o Claude tem caminho proprio (a copia congelada); o Codex e procurado no PATH.
    // R6: acharBin devolve o nome quando nao acha, entao quem responde "existe?" e o temBin.
    const bin = eng === 'claude' ? CLAUDE_BIN : eng;
    if (eng === 'claude') { if (!fs.existsSync(CLAUDE_BIN) && !temBin('claude')) continue; }
    else if (!temBin(bin)) continue;             // motor que nao esta na maquina nao entra
    const instalada = soVersao(await rodar(bin, ['--version'], 15000).then((r) => r.out + ' ' + r.errout).catch(() => ''));
    if (!instalada) continue;
    if (!fresco || !npmNovo[eng]) {
      npmNovo[eng] = soVersao(await rodar('npm', ['view', NPM_DOS_MOTORES[eng], 'version'], 20000).then((r) => r.out).catch(() => '')) || npmNovo[eng] || '';
    }
    dados[eng] = { instalada, ultima: npmNovo[eng] || '' };
  }
  /* So grava quando conseguiu falar com o npm: guardar vazio calaria o radar por 20 horas.
     Com o cache ainda valido a DATA nao se renova — senao, abrir o app de hora em hora
     empurraria a validade para sempre e o npm nunca mais seria consultado. */
  if (Object.values(npmNovo).some(Boolean)) {
    try { gravarSeguro(VERSOES_PATH(), JSON.stringify({ quando: (fresco && quandoAntigo) || Date.now(), npm: npmNovo })); } catch {}
  }
  return dados;
}
handle('motores:versoes', versoesDosMotores);

/* ---- 12.9: o Cockpit atualiza os motores SOZINHO ----
   O radar de cima so avisava, e o aviso morria na tela: o Claude ficou 13 versoes para tras
   justamente porque ninguem larga o trabalho para ir ao Terminal. Agora o proprio Cockpit
   roda a atualizacao e refaz a copia congelada na hora.

   Por que nenhum chat aberto cai: usarClaudeDeCaminhoFixo troca o arquivo por rename, que no
   Unix e atomico — quem ja esta rodando continua no arquivo antigo ate terminar, e o proximo
   chat ja nasce na versao nova. Fechar e abrir o Cockpit deixou de ser necessario. */
const COMO_ATUALIZA_MOTOR = {
  claude: () => {
    const bin = path.join(HOME, '.local/bin/claude');
    // o instalador nativo se atualiza com "claude update"; quem instalou pelo npm nao tem esse caminho
    return fs.existsSync(bin) ? { bin, args: ['update'] } : { bin: 'npm', args: ['i', '-g', NPM_DOS_MOTORES.claude] };
  },
  codex: () => ({ bin: 'npm', args: ['i', '-g', NPM_DOS_MOTORES.codex] }),
};
const versaoAtras = (instalada, ultima) => {
  const a = String(instalada || '').split('.').map(Number), b = String(ultima || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((b[i] || 0) > (a[i] || 0)) return true;
    if ((b[i] || 0) < (a[i] || 0)) return false;
  }
  return false;
};
let atualizandoMotores = false;
async function atualizarMotoresSozinho(motivo) {
  if (EH_WIN || atualizandoMotores) return;
  // desligavel: basta gravar "autoAtualizarMotores": false no config.json
  try { if (loadConfig().autoAtualizarMotores === false) return; } catch {}
  atualizandoMotores = true;
  try {
    let vs = null;
    try { vs = await versoesDosMotores(true); } catch { return; }
    if (!vs) return;
    for (const eng of Object.keys(vs)) {
      const v = vs[eng] || {};
      if (!v.instalada || !v.ultima || !versaoAtras(v.instalada, v.ultima)) continue;
      const rec = COMO_ATUALIZA_MOTOR[eng]; if (!rec) continue;
      const { bin, args } = rec();
      anota('atualizando ' + eng + ' sozinho (' + (motivo || '') + '):', v.instalada, '->', v.ultima);
      const r = await rodar(bin, args, 15 * 60 * 1000);   // npm em rede ruim passa fácil de 1 minuto
      if (r && r.err) { anota('falhou ao atualizar ' + eng, r.err.message, String(r.errout || '').slice(-400)); continue; }
      /* Confere na fonte em vez de acreditar no comando: "update" as vezes sai com codigo 0
         sem ter trocado nada (sem rede, sem permissao de escrita na pasta da versao). */
      if (eng === 'claude') await usarClaudeDeCaminhoFixoAsync();   // R2-031: async aqui, nao trava os paineis
      const binLer = eng === 'claude' ? CLAUDE_BIN : eng;
      const lida = await rodar(binLer, ['--version'], 15000).then((x) => String(x.out + ' ' + x.errout).match(/(\d+\.\d+\.\d+)/)).catch(() => null);
      const agora = lida ? lida[1] : '';
      if (!agora || agora === v.instalada) { anota('rodei a atualizacao de ' + eng + ' mas a versao nao mudou', v.instalada, agora); continue; }
      anota('atualizei ' + eng, v.instalada, '->', agora);
      try {
        if (win && !win.isDestroyed()) enviarATodas('motores:atualizado', { engine: eng, de: v.instalada, para: agora });
      } catch {}
    }
  } finally { atualizandoMotores = false; }
}


/* ===================== LEVA 11 — ROTINAS: os robôs agendados deste Mac =====================
   As automações que rodam sozinhas nesta máquina (espelho da VPS, radar do painel, coletor do
   WhatsApp, vigia financeiro...). O buraco que isto tapa é o SILÊNCIO: quando uma para, ninguém
   fica sabendo. Por isso o que vale aqui é a FALHA, traduzida em português.

   NÃO é o port do fork do Hugo: lá isto é PowerShell + Agendador do Windows, e no Mac quem
   manda é o launchd. Backend escrito do zero, com as regras que os dados reais desta máquina
   exigiram (551 jobs carregados, 37 plists dele, 190 "falhas" aparentes que na verdade eram 2).

   Fontes, e por que cada uma:
   - UM `launchctl list`: dá PID e Status (o código de saída da ÚLTIMA execução) de tudo.
   - `~/Library/LaunchAgents/*.plist`: o que a lista não tem — horário, KeepAlive, log. Filtra
     SÓ `.plist`: a pasta tem dezenas de arquivos renomeados de propósito (`.disabled`,
     `.parado-17ago`, `.foi-pra-vps`) que NÃO devem virar rotina na tela.
   - `launchctl print-disabled`: a única fonte de "desativada". Ele lista os `enabled` junto, por
     isso o que importa é o VALOR depois do `=>`, não o nome estar na lista.
   - `launchctl print` de cada rotina DELE: o `runs` (quantas vezes já rodou). É o relógio que o
     launchd não tem — ver esse número mudar é como sabemos QUANDO ela rodou.

   As duas regras que separam vermelho de verde (sem elas 188 jobs da Apple ficam vermelhos):
   - Status POSITIVO (1..255) é código de erro. Status NEGATIVO é SINAL: -9 e -15 são parada
     normal (o Mac desligou o serviço), e só -4/-6/-8/-11 são quebra de verdade.
   - RESIDENTE (KeepAlive) x AGENDADA. Para a residente, "sem PID" É a falha — ela devia estar
     de pé agora. Para a agendada, estar sem PID é o normal, e PID presente manda no código
     velho: quem está trabalhando neste instante não pode sair como quebrada. */
const ROTINAS_RUNS_PATH = () => path.join(app.getPath('userData'), 'rotinas-runs.json');
const ROT_UID = () => String(typeof process.getuid === 'function' ? process.getuid() : 501);
// R1 do disparo e do print: label vem da tela, e vira caminho de domínio do launchctl
const ROT_LABEL_OK = /^[A-Za-z0-9._-]{1,200}$/;
const ROT_PREFIXOS = listaPessoal('rotinasPrefixos');
const ROT_SINAL_QUEBRA = new Set([-4, -6, -8, -11]);   // ILL, ABRT, FPE, SEGV
const ROT_CODIGOS = {
  1: 'o programa terminou com erro',
  2: 'erro de uso do comando',
  64: 'argumentos errados',
  65: 'os dados de entrada estavam errados',
  66: 'não achou um arquivo de que precisava',
  69: 'um serviço de que ela depende não respondeu',
  70: 'erro dentro do próprio programa',
  71: 'erro do sistema',
  72: 'faltou um arquivo do sistema',
  73: 'não conseguiu criar um arquivo',
  74: 'erro de leitura ou gravação',
  75: 'falhou por enquanto (pode voltar sozinha)',
  77: 'sem permissão',
  78: 'erro de configuração',
  126: 'o arquivo existe mas não é executável',
  127: 'não achou o programa (caminho errado ou PATH)',
  137: 'foi morta à força (falta de memória, normalmente)',
};
/* Lista-negra do disparo. Não é conservadorismo: cada uma destas derruba algo que está sendo
   usado NESTE instante.
   - com.adsure.cockpit é `open -a Cockpit.app`: dispará-la relança o próprio app por cima e
     mata a sessão de quem clicou. A segunda linha pega qualquer outra rotina que aponte para o
     Cockpit.app, venha ela com o nome que vier.
   - wa-ponte é o motor de WhatsApp de TODOS os robôs; executor-mac executa tarefa remota;
     tailscaled é a rede que segura o acesso à VPS.
   - com.adsure.cockpit SEM âncora de propósito: o macOS registra o app ABERTO como um job do
     runningboard chamado `application.com.adsure.cockpit.<números>`, que a versão ancorada
     deixava passar (e para esse label não existe plist nenhum, então a segunda trava também
     não pegava). Sem âncora ele cobre os três: o job do launchd, o app rodando agora e o
     com.adsure.cockpit-push, o robô que commita e dá push sozinho.
   - `application.*` é todo programa que o dono está com ABERTO agora (Chrome, Notes, Obsidian,
     WhatsApp, Terminal). Não é rotina: é app em uso. rotEhDele já trata esse prefixo como
     "não é dele". */
const ROT_NAO_DISPARAR = [/com\.adsure\.cockpit/, /^application\./, /tailscaled/]
  .concat(listaPessoal('rotinasNaoDisparar').map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))));

const ROT_SEP_DES = '===COCKPIT-ROT-DESLIGADOS===';
const ROT_SEP_PL = '===COCKPIT-ROT-PLISTS===';
const ROT_SEP_PS = '===COCKPIT-ROT-PS===';
const ROT_SEP_JOBS = '===COCKPIT-ROT-JOBS===';
const ROT_SEP_ITEM = '===COCKPIT-ROT-ITEM===';

/* Tudo o que não depende de nome nenhum sai num spawn só: num Mac de 16 GB, um processo por
   rotina (são centenas) seria o próprio app virando o problema que veio medir. */
const ROT_SH_LISTA = [
  '/bin/launchctl list 2>/dev/null',
  'echo "' + ROT_SEP_DES + '"',
  '/bin/launchctl print-disabled "gui/$(id -u)" 2>/dev/null',
  'echo "' + ROT_SEP_PL + '"',
  'for f in "$HOME"/Library/LaunchAgents/*.plist; do',
  '  [ -f "$f" ] || continue',
  '  echo "' + ROT_SEP_ITEM + ' $f"',
  '  /usr/bin/plutil -convert json -o - -- "$f" 2>/dev/null',
  '  echo',
  'done',
  'exit 0',
].join('\n');
/* Segundo spawn: os labels entram por ARGUMENTO ("$@"), nunca colados dentro do texto do
   script — é o que impede um nome de rotina de virar outro comando. */
const ROT_SH_DETALHE = [
  'u="$1"; pids="$2"; shift 2',
  'if [ -n "$pids" ]; then echo "' + ROT_SEP_PS + '"; /bin/ps -o pid=,etime= -p "$pids" 2>/dev/null; fi',
  'echo "' + ROT_SEP_JOBS + '"',
  'for l in "$@"; do',
  '  echo "' + ROT_SEP_ITEM + ' $l"',
  '  /bin/launchctl print "gui/$u/$l" 2>/dev/null',
  'done',
  'exit 0',
].join('\n');

const rotPartir = (txt, sep) => { const i = txt.indexOf(sep); return i < 0 ? [txt, ''] : [txt.slice(0, i), txt.slice(i + sep.length)]; };
const rotNum = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/* De quem é a rotina: dele ou do computador?
   Prefixo do label resolve as dele. As outras só entram se o programa morar numa pasta DELE —
   e ~/Library é a pasta que os PROGRAMAS instalados usam (Google, Zoom), não ele. Medido: sem
   este corte, GoogleUpdater e syncthing apareciam como rotina dele. */
function rotEhDele(label, p) {
  if (/^com\.apple\./.test(label) || /^application\./.test(label)) return false;
  if (ROT_PREFIXOS.some((x) => label.startsWith(x))) return true;
  if (!p) return false;
  const caminhos = [].concat(p.Program || [], Array.isArray(p.ProgramArguments) ? p.ProgramArguments : []);
  return caminhos.some((c) => typeof c === 'string' && c.startsWith(HOME + '/') && !c.startsWith(HOME + '/Library/'));
}

/* A próxima hora marcada, calculada do StartCalendarInterval — o launchd não conta pra ninguém
   quando vai rodar de novo. O dicionário pode vir SOZINHO ou dentro de uma LISTA (várias horas
   no dia), chave que falta é curinga ("todo dia", "toda hora"), e Weekday 0 e 7 são o MESMO
   domingo. Varre dia a dia porque o mês e o dia da semana podem não casar por semanas. */
function rotProximaDe(d, agora) {
  if (!d || typeof d !== 'object') return null;
  const mi = rotNum(d.Minute), ho = rotNum(d.Hour), di = rotNum(d.Day), se = rotNum(d.Weekday), me = rotNum(d.Month);
  const horas = ho === null ? Array.from({ length: 24 }, (_, k) => k) : [ho];
  const minutos = mi === null ? Array.from({ length: 60 }, (_, k) => k) : [mi];
  for (let i = 0; i <= 400; i++) {
    const base = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + i);
    if (me !== null && base.getMonth() + 1 !== me) continue;
    if (di !== null && base.getDate() !== di) continue;
    if (se !== null && (((se % 7) + 7) % 7) !== base.getDay()) continue;
    for (const h of horas) for (const m of minutos) {
      const t = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, 0, 0);
      if (t.getTime() > agora.getTime()) return t;
    }
  }
  return null;
}
function rotProxima(p) {
  const cal = p && p.StartCalendarInterval;
  if (!cal) return '';
  const agora = new Date();
  const lista = Array.isArray(cal) ? cal : [cal];
  let melhor = null;
  for (const d of lista) { const t = rotProximaDe(d, agora); if (t && (!melhor || t < melhor)) melhor = t; }
  return melhor ? melhor.toISOString() : '';
}
/* Rotina de intervalo (StartInterval) não tem "hora marcada", tem ritmo. E a que só reage a
   arquivo (WatchPaths) não tem nem ritmo: dizer "sem próxima marcada" nas duas seria contar
   como defeito o jeito normal delas funcionarem. */
function rotCadencia(p) {
  const s = rotNum(p && p.StartInterval);
  if (s !== null && s > 0) {
    if (s < 60) return 'a cada ' + s + 's';
    if (s < 3600) return 'a cada ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'a cada ' + String(Math.round(s / 360) / 10).replace('.', ',') + 'h';
    return 'a cada ' + String(Math.round(s / 8640) / 10).replace('.', ',') + ' dias';
  }
  if (Array.isArray(p && p.WatchPaths) && p.WatchPaths.length) return 'quando um arquivo mudar';
  if (Array.isArray(p && p.QueueDirectories) && p.QueueDirectories.length) return 'quando chegar arquivo na pasta';
  if (p && p.KeepAlive) return 'fica ligada o tempo todo';
  if (p && p.RunAtLoad) return 'quando o Mac liga';
  return '';
}
// o log só serve de relógio quando tem CONTEÚDO: arquivo de 0 byte guarda a data em que foi
// criado, e isso mentiria sobre robô que roda de minuto em minuto sem nunca escrever nada
function rotDataDoLog(p) {
  let melhor = 0;
  for (const k of ['StandardOutPath', 'StandardErrorPath']) {
    const f = p && p[k];
    if (!f || typeof f !== 'string') continue;
    try { const st = fs.statSync(f); if (st.size > 0 && st.mtimeMs > melhor) melhor = st.mtimeMs; } catch {}
  }
  return melhor ? new Date(melhor).toISOString() : '';
}
// "02-03:24:37" (2 dias) ou "07:42:32" ou "12:03": há quanto tempo o processo está de pé
function rotInicioPeloEtime(etime) {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(String(etime || ''));
  if (!m) return '';
  const seg = Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
  return new Date(Date.now() - seg * 1000).toISOString();
}
function rotMotivo(status, residente) {
  if (Number.isFinite(status) && status > 0) return (ROT_CODIGOS[status] || 'saiu com o código ' + status) + ' (' + status + ')';
  if (Number.isFinite(status) && ROT_SINAL_QUEBRA.has(status)) return 'o programa quebrou no meio (sinal ' + (-status) + ')';
  if (residente) return 'devia ficar sempre ligada, e não está';
  return 'motivo desconhecido';
}

let cacheRotinas = { quando: 0, itens: [] };
const ROT_NOMES = (PESSOAL.rotinasNomes && typeof PESSOAL.rotinasNomes === 'object') ? PESSOAL.rotinasNomes : {};
// os robôs fora do launchd (servidor e ganchos) e o "Rodar agora" de quem parou: robos-lista.js
const ROBOS_MAO_PATH = () => path.join(app.getPath('userData'), 'robos-manual.json');
const robosMao = {
  ler() { try { const o = JSON.parse(fs.readFileSync(ROBOS_MAO_PATH(), 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } },
  gravar(id, r) { try { gravarSeguro(ROBOS_MAO_PATH(), JSON.stringify({ ...this.ler(), [id]: r })); } catch {} },
};
let robosLista = null;
function robosModulo() {
  if (!robosLista) robosLista = require('./robos-lista').criar({ rodar, fs, home: HOME, conf: PESSOAL.robosLista, servidor: SERVIDORES.vps, manual: robosMao });
  return robosLista;
}
handle('robos:outros', () => robosModulo().listar());
/* A saúde das rotinas DELE: ao código de saída do launchd somam o erro que a última rodada deixou no
   log e a hora marcada que passou com o Mac desligado. Regras em robos-saude.js. */
const robosFalhaDesde = new Map();
async function aplicarSaudeDoMac(itens, crus, memoria, runs) {
  const conf = PESSOAL.robosLista;
  if (!conf || typeof conf !== 'object') return;
  const saude = require('./robos-saude'), { regraDe } = require('./robos-lista');
  const agora = Date.now(), fuso = -new Date().getTimezoneOffset(), mao = robosMao.ler();
  const u = await rodar('/bin/sh', ['-c', 'LC_ALL=C /usr/bin/last reboot; LC_ALL=C /usr/bin/last shutdown'], 8000);
  const desligado = saude.periodosDesligado(u && u.out, agora);
  const porNome = new Map(itens.map((t) => [t.nome, t]));
  for (const c of crus) {
    const t = c.dele && porNome.get(c.label);
    if (!t || t.estado !== 'parada') continue;
    const regra = regraDe(c.label, conf.saude);
    if (t.falhou && c.car && Array.isArray(regra.semFalha) && regra.semFalha.includes(c.car.status)) { t.falhou = false; t.motivo = ''; }
    const logs = [];
    const caminhos = [c.p.StandardOutPath, c.p.StandardErrorPath].concat(Array.isArray(regra.logs) ? regra.logs : []);
    for (const f of new Set(caminhos.filter((x) => typeof x === 'string').map((x) => x.replace(/^~(?=\/)/, HOME)))) {
      try {
        const st = fs.statSync(f);
        if (!st.isFile() || !st.size) continue;
        logs.push({ m: st.mtimeMs, fim: g6FimDoArquivo(f, 6000, 40).texto });
      } catch {}
    }
    const m = mao['mac:' + c.label];
    let motivo = saude.falhaDoMac({ plist: c.p, runs: runs.get(c.label) || 0, visto: Date.parse((memoria[c.label] || {}).quando || '') || 0,
      logs, regra: regra.falha, mao: m ? m.inicio : 0, agora, fuso, desligado });
    if (motivo && regra.motivo) motivo = String(regra.motivo);
    // quem roda de poucos em poucos minutos só fica vermelho com a falha de pé há 10 min (falha solta pisca)
    if (motivo && !saude.persiste(robosFalhaDesde, 'mac:' + c.label, c.p, agora)) motivo = '';
    if (!motivo) robosFalhaDesde.delete('mac:' + c.label);
    if (motivo) { t.falhou = true; t.motivo = motivo; }
  }
}
/* "Rodar agora" do cartão vermelho. ipcMain direto, como o disparar: o celular não alcança. Só roda
   quem está com problema na lista lida AQUI. A lista-negra do disparo protege o que está de pé; quem
   caiu precisa poder voltar, menos o que reabre o próprio Cockpit. O kickstart sem -k não mata nada. */
ipcMain.handle('robos:rodar', async (e, o) => {
  if (souRemoto(e)) return { error: 'Rodar robô só funciona no Mac.' };
  const id = String((o && o.id) || '');
  try {
    if (!id.startsWith('mac:')) return await robosModulo().rodarNaMao(id);
    const label = id.slice(4);
    if (!ROT_LABEL_OK.test(label) || /^application\./.test(label)) return { error: 'nome de robô inválido' };
    const t = cacheRotinas.itens.find((x) => x.nome === label);
    if (!t || !t.dele || !t.falhou) return { error: 'esse robô não está mais com problema: atualize a lista' };
    let cru = '';
    try { if (t.caminho) cru = fs.readFileSync(t.caminho, 'utf8'); } catch {}
    if (/Cockpit\.app/i.test(cru)) return { error: 'este robô reabre o próprio Cockpit: rodar daqui mataria esta janela' };
    const inicio = Date.now();
    const r = await rodar('/bin/launchctl', ['kickstart', 'gui/' + ROT_UID() + '/' + label], 30000);
    if (r.err) return { error: (String(r.errout || '') + String(r.out || '')).trim().slice(0, 160) || 'o launchd não confirmou' };
    robosMao.gravar(id, { inicio });
    cacheRotinas.quando = 0;
    anota('robô rodado na mão:', label);
    return { ok: true, rodando: true };
  } catch (err) { return { error: String((err && err.message) || err).slice(0, 200) }; }
});
handle('rotinas:listar', async () => {
  if (process.platform !== 'darwin') return { itens: [], error: 'As rotinas agendadas deste Cockpit são as do launchd, que só existe no Mac.' };
  if (Date.now() - cacheRotinas.quando < 15000) return { itens: cacheRotinas.itens };
  try {
    const r1 = await rodar('/bin/sh', ['-c', ROT_SH_LISTA], 30000);
    const bruto = String(r1.out || '');
    if (!bruto.trim()) throw new Error('o launchctl não respondeu');
    const [txtLista, resto] = rotPartir(bruto, ROT_SEP_DES);
    const [txtDes, txtPl] = rotPartir(resto, ROT_SEP_PL);

    // 1) o que está CARREGADO: "PID<tab>Status<tab>Label" (o "-" quer dizer "não tem")
    const carregados = new Map();
    for (const ln of txtLista.split('\n')) {
      const m = /^(\S+)\t(\S+)\t(.+)$/.exec(ln);
      if (!m || m[3] === 'Label') continue;
      carregados.set(m[3], {
        pid: /^\d+$/.test(m[1]) ? Number(m[1]) : null,
        status: /^-?\d+$/.test(m[2]) ? Number(m[2]) : null,
      });
    }
    // 2) desativadas: o comando devolve os ligados JUNTO, então o que decide é o valor do "=>"
    const desligados = new Set();
    for (const m of txtDes.matchAll(/"([^"]+)"\s*=>\s*(\w+)/g)) if (m[2] === 'disabled') desligados.add(m[1]);
    // 3) os plists da pasta dele (só os .plist: os renomeados ficam de fora de propósito)
    const plists = new Map();
    for (const bloco of txtPl.split(ROT_SEP_ITEM)) {
      const nl = bloco.indexOf('\n');
      if (nl < 0) continue;
      const arq = bloco.slice(0, nl).trim(), json = bloco.slice(nl + 1).trim();
      if (!arq || !json) continue;
      let p = null;
      try { p = JSON.parse(json); } catch { continue; }
      if (!p || typeof p !== 'object') continue;
      const label = String(p.Label || path.basename(arq).replace(/\.plist$/, ''));
      if (label) plists.set(label, { arq, p });
    }

    // 4) monta a lista crua e separa o que é dele — só as dele merecem o segundo spawn
    const labels = new Set([...carregados.keys(), ...plists.keys()]);
    const crus = [];
    for (const label of labels) {
      if (!label || !ROT_LABEL_OK.test(label)) continue;
      const pl = plists.get(label) || null;
      const p = (pl && pl.p) || {};
      crus.push({ label, arq: (pl && pl.arq) || '', p, car: carregados.get(label) || null, dele: rotEhDele(label, pl ? p : null) });
    }
    const meus = crus.filter((c) => c.dele);
    const pids = meus.map((c) => c.car && c.car.pid).filter(Boolean);

    // 5) segundo spawn: `runs` (o relógio das rotinas dele) e há quanto tempo as vivas estão de pé
    const runsAgora = new Map(), inicios = new Map();
    if (meus.length) {
      const r2 = await rodar('/bin/sh', ['-c', ROT_SH_DETALHE, 'sh', ROT_UID(), pids.join(','), ...meus.map((c) => c.label)], 30000);
      const t2 = String(r2.out || '');
      const [, depoisPs] = rotPartir(t2, ROT_SEP_PS);
      const [txtPs, txtJobs] = rotPartir(depoisPs || t2, ROT_SEP_JOBS);
      for (const ln of String(txtPs || '').split('\n')) {
        const m = /^\s*(\d+)\s+(\S+)\s*$/.exec(ln);
        if (m) inicios.set(Number(m[1]), rotInicioPeloEtime(m[2]));
      }
      for (const bloco of String(txtJobs || '').split(ROT_SEP_ITEM)) {
        const nl = bloco.indexOf('\n');
        if (nl < 0) continue;
        const label = bloco.slice(0, nl).trim();
        const m = /^\s*runs\s*=\s*(\d+)\s*$/m.exec(bloco.slice(nl + 1));
        if (label && m) runsAgora.set(label, Number(m[1]));
      }
    }

    /* 6) a data da última execução. O launchd NÃO guarda isso. O que guardamos é o `runs`: no
       dia em que ele muda, a rotina rodou AGORA. Enquanto o app nunca viu o número mudar, a
       data do log serve de aproximação — e só quando o log tem conteúdo. mtime como fonte
       principal mentiria: o espelho-vps tem 2 871 execuções e um log de 0 byte de 14/08, e
       apareceria "morto há três semanas". */
    const memoria = (() => { try { const o = JSON.parse(fs.readFileSync(ROTINAS_RUNS_PATH(), 'utf8')); return (o && typeof o === 'object') ? o : {}; } catch { return {}; } })();
    let mudouMemoria = false;
    const agoraIso = new Date().toISOString();
    for (const [label, runs] of runsAgora) {
      const antes = memoria[label];
      if (!antes || !Number.isFinite(Number(antes.runs))) { memoria[label] = { runs, quando: '' }; mudouMemoria = true; }
      // o número só cai quando o Mac reinicia: isso não é rodada, a data de antes continua valendo
      else if (runs < Number(antes.runs)) { memoria[label] = { runs, quando: antes.quando || '' }; mudouMemoria = true; }
      else if (Number(antes.runs) !== runs) { memoria[label] = { runs, quando: agoraIso }; mudouMemoria = true; }
    }
    if (mudouMemoria) { try { gravarSeguro(ROTINAS_RUNS_PATH(), JSON.stringify(memoria)); } catch {} }

    const itens = crus.map((c) => {
      const p = c.p, car = c.car;
      /* KeepAlive pode ser `true`, `false` OU um dicionário ({"SuccessfulExit":false}) — e o
         dicionário também é residente. `!!` acerta os três; `=== true` deixaria de fora metade
         dos serviços desta máquina. */
      const residente = !!(p && p.KeepAlive);
      // plist na pasta e ausente do launchctl list = descarregada; e o print-disabled é a fonte
      const desativada = desligados.has(c.label) || (!car && !!c.arq);
      const pid = car ? car.pid : null;
      const status = car ? car.status : null;
      const rodando = !!pid;
      let falhou = false;
      if (desativada || rodando) falhou = false;
      else if (Number.isFinite(status) && status > 0 && status <= 255) falhou = true;
      else if (Number.isFinite(status) && ROT_SINAL_QUEBRA.has(status)) falhou = true;
      else if (residente) falhou = true;
      const memo = memoria[c.label] || {};
      const ultima = rodando ? (inicios.get(pid) || memo.quando || '') : (memo.quando || rotDataDoLog(p));
      return {
        nome: c.label,
        titulo: String(ROT_NOMES[c.label] || ''),
        caminho: c.arq,
        estado: rodando ? 'rodando' : desativada ? 'desativada' : 'parada',
        residente,
        ultima,
        proxima: desativada ? '' : rotProxima(p),
        cadencia: rotCadencia(p),
        motivo: falhou ? rotMotivo(status, residente) : '',
        falhou,
        dele: c.dele,
        podeDisparar: !ROT_NAO_DISPARAR.some((re) => re.test(c.label)),
      };
    }).filter((t) => t.nome);
    try { await aplicarSaudeDoMac(itens, crus, memoria, runsAgora); } catch (e) { anota('saúde dos robôs:', e && e.message); }
    cacheRotinas = { quando: Date.now(), itens };
    return { itens };
  } catch (e) {
    // lista velha vale mais que tela vazia: `velho` avisa a tela que aquilo não é de agora
    return { itens: cacheRotinas.itens, velho: cacheRotinas.itens.length > 0, error: String((e && e.message) || e).slice(0, 200) };
  }
});

/* R1: ipcMain.handle DIRETO, fora do mapa HANDLERS. Disparar roda o robô DE VERDADE (manda
   e-mail, mexe em anúncio, escreve na VPS); um toque sem querer no iPhone não pode fazer isso.
   `kickstart` SEM `-k` de propósito: o `-k` mata a execução que estiver em andamento — clicar
   em "disparar" numa rotina que está no meio do trabalho a derrubaria em vez de rodá-la. */
ipcMain.handle('rotinas:disparar', async (_e, { nome } = {}) => {
  if (process.platform !== 'darwin') return { error: 'As rotinas do launchd só existem no Mac.' };
  const label = String(nome || '');
  if (!ROT_LABEL_OK.test(label)) return { error: 'nome de rotina inválido' };
  if (ROT_NAO_DISPARAR.some((re) => re.test(label))) return { error: 'esta rotina não pode ser disparada daqui: ela derrubaria algo que está em uso agora' };
  try {
    // a rotina que aponta para o próprio Cockpit fica de fora venha com o nome que vier
    const plist = path.join(HOME, 'Library/LaunchAgents', label + '.plist');
    const cru = fs.existsSync(plist) ? fs.readFileSync(plist, 'utf8') : '';
    if (/Cockpit\.app/i.test(cru)) return { error: 'esta rotina reabre o próprio Cockpit: disparar aqui mataria esta janela' };
  } catch {}
  try {
    const r = await rodar('/bin/launchctl', ['kickstart', 'gui/' + ROT_UID() + '/' + label], 30000);
    const saida = (String(r.out || '') + ' ' + String(r.errout || '')).trim();
    if (!r.err) { cacheRotinas.quando = 0; return { ok: true }; }
    const motivo = /No such process|not find|Could not find/i.test(saida) ? 'o launchd não achou essa rotina (ela pode estar desativada)'
      : /Operation not permitted|denied/i.test(saida) ? 'o Mac negou a permissão'
      : /Service is disabled/i.test(saida) ? 'a rotina está desativada: ligue-a antes'
      : saida ? saida.slice(0, 160)
      : 'o launchd não confirmou o disparo';
    return { error: motivo };
  } catch (e) { return { error: String((e && e.message) || e).slice(0, 200) }; }
});

/* ======================= menu ======================= */
function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'Painel', submenu: [
      { label: 'Nova janela', accelerator: 'CmdOrCtrl+N', click: () => criarJanelaExtra(null) },
      { label: 'Inicie um novo chat', accelerator: 'CmdOrCtrl+T', click: () => enviarMenu('newPane') },
      { label: 'Nova aba de projeto…', accelerator: 'CmdOrCtrl+Shift+T', click: () => enviarMenu('newTab') },
      { label: 'Fechar chat', accelerator: 'CmdOrCtrl+W', click: () => enviarMenu('closePane') },
      { label: 'Reabrir o último chat fechado', accelerator: 'CmdOrCtrl+Shift+W', click: () => enviarMenu('reabrirFechado') },
      { type: 'separator' },
      { label: 'Trocar a pasta deste chat…', accelerator: 'CmdOrCtrl+O', click: () => enviarMenu('pickFolder') },
      { label: 'Limpar a tela (a conversa continua)', accelerator: 'CmdOrCtrl+K', click: () => enviarMenu('clearPane') },
      { type: 'separator' },
      { label: 'Buscar nesta conversa', accelerator: 'CmdOrCtrl+F', click: () => enviarMenu('buscarNaConversa') },
      { label: 'Buscar conversa…', accelerator: 'CmdOrCtrl+P', click: () => enviarMenu('buscarConversa') },
      { label: 'Perguntar aos outros motores', accelerator: 'CmdOrCtrl+D', click: () => enviarMenu('perguntarAosDois') },
      { label: 'Ditar (segure para falar)', accelerator: 'CmdOrCtrl+Shift+D', click: () => enviarMenu('ditar') },
      { label: 'Desenhar um fluxo (quadro branco)', accelerator: 'CmdOrCtrl+Shift+E', click: () => enviarMenu('quadro') },
      // g5-tela — recorte de tela que já entra anexado no chat em foco (⌘⇧R estava livre)
      { label: 'Recortar a tela (anexa no chat)', accelerator: 'CmdOrCtrl+Shift+R', click: () => enviarMenu('recorte') },
      { type: 'separator' },
      { label: 'Salvar conversa no Obsidian', accelerator: 'CmdOrCtrl+S', click: () => enviarMenu('salvarVault') },
    ]},
    /* Menu Editar proprio, em portugues. Nao pode ser { role: 'editMenu' }: no macOS o menu do
       aplicativo fica com ⌘Z, ⌘⇧Z e ⌘A antes da pagina, e os papeis prontos so sabem desfazer
       dentro de um campo de texto — o quadro branco ficaria sem desfazer, que e o atalho mais
       usado de quem desenha. Aqui os tres avisam a tela, e o renderer decide o destino
       (quadro aberto -> pilha do quadro; senao -> o campo de texto em foco, como antes). */
    { label: 'Editar', submenu: [
      { label: 'Desfazer', accelerator: 'CmdOrCtrl+Z', click: () => enviarMenu('desfazer') },
      { label: 'Refazer', accelerator: 'Shift+CmdOrCtrl+Z', click: () => enviarMenu('refazer') },
      { type: 'separator' },
      { role: 'cut', label: 'Recortar' },
      { role: 'copy', label: 'Copiar' },
      { role: 'paste', label: 'Colar' },
      { role: 'pasteAndMatchStyle', label: 'Colar sem formatacao' },
      { role: 'delete', label: 'Apagar' },
      { type: 'separator' },
      { label: 'Selecionar tudo', accelerator: 'CmdOrCtrl+A', click: () => enviarMenu('selecionarTudo') },
      // o papel pronto trazia o "Falar" do macOS junto; sem isto ele sumiria da barra
      { type: 'separator' },
      { label: 'Falar', submenu: [
        { role: 'startSpeaking', label: 'Começar a falar' },
        { role: 'stopSpeaking', label: 'Parar de falar' },
      ]},
    ]},
    { label: 'Ver', submenu: [
      { label: 'Mostrar/ocultar a coluna de conversas', accelerator: 'CmdOrCtrl+B', click: () => enviarMenu('toggleSidebar') },
      { label: 'Modo foco (só pergunta e resposta)', accelerator: 'CmdOrCtrl+Shift+F', click: () => enviarMenu('foco') },
      { type: 'separator' },
      // ele nao lembra atalho de cor: sem esta lista, metade do "o app travou" e atalho que
      // existe e ele nao sabe. Fica no menu tambem, para achar sem saber a tecla.
      { label: 'Atalhos do teclado', accelerator: 'CmdOrCtrl+/', click: () => enviarMenu('atalhos') },
      { type: 'separator' },
      { role: 'resetZoom', label: 'Zoom normal' }, { role: 'zoomIn', label: 'Aumentar' }, { role: 'zoomOut', label: 'Diminuir' },
      { type: 'separator' },
      { role: 'toggleDevTools', label: 'Ferramentas de desenvolvedor' },
      /* Recarregar saiu do ⌘R: apertar sem querer apagava o rascunho que ainda nao foi enviado
         (as abas e os chats voltam do config; o texto do campo, nao). Ferramenta de programador
         fica em ⌘⌥R, que ninguem aperta por engano. */
      { role: 'reload', label: 'Recarregar', accelerator: 'CmdOrCtrl+Alt+R' },
    ]},
    { role: 'windowMenu', label: 'Janela' },
  ]));
}

/* ---------- Cockpit no telefone ---------- */
let web = null;
/* o macOS coloca o app para dormir quando fica sem foco, e ai o telefone
   conecta mas nunca recebe resposta. Enquanto o servidor estiver ligado,
   seguramos o app acordado. */
let travaSono = null, batimento = null;
function manterAcordado(ligar) {
  try {
    if (ligar) {
      if (travaSono === null || !powerSaveBlocker.isStarted(travaSono)) {
        travaSono = powerSaveBlocker.start('prevent-app-suspension');
      }
      // um tique de nada, so para o app nunca ficar totalmente parado:
      // parado, ele demora a perceber que o telefone chamou.
      if (!batimento) batimento = setInterval(() => {}, 1000);
    } else {
      if (travaSono !== null && powerSaveBlocker.isStarted(travaSono)) {
        powerSaveBlocker.stop(travaSono);
      }
      travaSono = null;
      if (batimento) { clearInterval(batimento); batimento = null; }
    }
  } catch (e) { anota('sono:', e); }
}
const sortearSenhaDoTelefone = () => crypto.randomBytes(8).toString('hex').match(/.{1,4}/g).join('-');
function senhaDoTelefone() {
  const cfg = loadConfig();
  if (!cfg.senhaWeb || !/^([a-f0-9]{4}-){3}[a-f0-9]{4}$/i.test(cfg.senhaWeb)) {
    cfg.senhaWeb = sortearSenhaDoTelefone();
    anotarChaveDoMain('senhaWeb', cfg.senhaWeb);
    saveConfig(cfg);
  }
  return cfg.senhaWeb;
}
/* Quem atende o telefone é o Tailscale, não o Cockpit: o servidor só escuta dentro do próprio
   Mac (127.0.0.1), de propósito, e quem leva a conexão de fora até ele é o "tailscale serve".
   Esta função montava "http://IP:7788" na mão, e ninguém atende nessa porta pelo Tailscale: o
   endereço escrito nos Ajustes só girava no Safari do iPhone até dar tempo esgotado. Agora
   perguntamos ao próprio Tailscale qual endereço ele está entregando para a porta 7788. */
// R1-013/R1-047: execFileSync trava o processo principal INTEIRO ate' o tailscale responder
// (ja' registrou ETIMEDOUT de verdade no log) — nenhum IPC, nenhuma janela pinta nesse tempo.
// rodar() e' o mesmo helper assincrono usado no resto do arquivo: nao bloqueia o event loop.
async function enderecoTailscale() {
  try {
    const bin = acharBin('tailscale');
    const socket = path.join(HOME, '.tailscale', 'tailscaled.sock');
    const pre = fs.existsSync(socket) ? ['--socket=' + socket] : [];
    const r = await rodar(bin, [...pre, 'serve', 'status', '--json'], 5000);
    if (r.err) throw r.err;
    const sv = JSON.parse(r.out);
    const web = (sv && sv.Web) || {};
    for (const alvo of Object.keys(web)) {
      const hs = (web[alvo] && web[alvo].Handlers) || {};
      // só vale o destino que aponta para a NOSSA porta
      if (!Object.keys(hs).some(k => String((hs[k] && hs[k].Proxy) || '').includes(':7788'))) continue;
      const m = String(alvo).match(/^(.*):(\d+)$/);
      const host = m ? m[1] : String(alvo);
      const porta = m ? m[2] : '443';
      if (porta === '443') return 'https://' + host;
      if (porta === '80') return 'http://' + host;
      return 'http://' + host + ':' + porta;
    }
    anota('tailscale serve: nada apontando para a porta 7788');
  } catch (e) { anota('tailscale:', e.message); }
  // nada de endereço inventado: se o Tailscale não está entregando, a tela diz isso
  return 'Sem endereço: o Tailscale não está servindo a porta 7788';
}
handle('web:estado', () => ({
  ligado: !!web,
  endereco: web ? web.endereco : '',
  senha: senhaDoTelefone(),
}));
let webDesejado = false;
let webTransicao = null;
let webPendente = null, webGeracao = 0;
/* "Desconectar aparelhos": senha nova, e quem entrou com a antiga sai. Só no Mac. */
handle('web:desconectar', (_e) => {
  if (souRemoto(_e)) return { error: 'Só no Mac.' };
  const cfg = loadConfig();
  cfg.senhaWeb = sortearSenhaDoTelefone();
  if (saveConfig(cfg) < 0) return { error: 'Não consegui gravar a senha nova.' };
  anotarChaveDoMain('senhaWeb', cfg.senhaWeb);
  for (const s of [webPendente, web]) if (s && s.trocarSenha) s.trocarSenha(cfg.senhaWeb);
  return HANDLERS['web:estado']();
});
function fecharWeb(instancia) {
  if (!instancia) return;
  try { if (instancia.fechar) instancia.fechar(); else instancia.servidor.close(); } catch {}
}
function salvarEstadoWeb(ligado) {
  const fresco = loadConfig();
  fresco.webLigado = ligado;
  if (ligado) fresco.webSeguroConfirmado = true;
  if (saveConfig(fresco) < 0) return false;
  anotarChaveDoMain('webLigado', ligado);
  if (ligado) anotarChaveDoMain('webSeguroConfirmado', true);
  return true;
}
/* Mac recém-ligado: o Tailscale responde segundos depois do Cockpit. Sem reler, o endereço ficava
   "Sem endereço" até reabrir o app e o login pelo celular era recusado (origem inválida). */
function reconferirEndereco(instancia, espera = 5000) {
  if (/^https?:/.test(String(instancia.endereco || ''))) return;
  const t = setTimeout(async () => {
    if (web !== instancia) return;
    const achado = await enderecoTailscale();
    if (web !== instancia) return;
    if (/^https?:/.test(achado)) { instancia.endereco = achado; anota('telefone: endereço achado', achado); }
    else reconferirEndereco(instancia, Math.min(espera * 2, 300000));
  }, espera);
  if (t && t.unref) t.unref();
}
async function reconciliarWeb() {
  while (webDesejado && !web) {
    let tentativa = null, geracao = webGeracao;
    try {
      const endereco = await enderecoTailscale();
      if (!webDesejado) break;
      geracao = webGeracao;
      tentativa = require('./servidor-web.js').criar({
        pastaRenderer: pastaDaTela(), handlers: HANDLERS, ouvintes: ouvintesWeb,
        rotas: { '/voz': (req, res, url) => vozEleven.servirHttp(req, res, url.searchParams.get('id'), url.searchParams.get('t')) },
        porta: Number(process.env.COCKPIT_PORTA_WEB) || 7788, senha: senhaDoTelefone(), somenteTailscale: true,
        endereco: process.env.COCKPIT_ENDERECO_WEB || endereco,
      });
      webPendente = tentativa;
      if (tentativa.pronto) await tentativa.pronto;
      if (!webDesejado || geracao !== webGeracao) { fecharWeb(tentativa); continue; }
      web = tentativa;
      if (!salvarEstadoWeb(true)) throw new Error('Não consegui salvar o acesso pelo celular.');
      manterAcordado(true);
      reconferirEndereco(tentativa);
    } catch (e) {
      fecharWeb(tentativa);
      if (web === tentativa) web = null;
      if (geracao !== webGeracao) continue;
      manterAcordado(!!web);
      anota('web:', e);
      return { ...HANDLERS['web:estado'](), error: e.message };
    } finally { if (webPendente === tentativa) webPendente = null; }
  }
  return HANDLERS['web:estado']();
}
handle('web:ligar', async (_e, ligar) => {
  if (saindoDoApp && ligar) return { ...HANDLERS['web:estado'](), error: 'O Cockpit está fechando.' };
  webDesejado = !!ligar;
  if (!webDesejado) {
    webGeracao++; fecharWeb(webPendente);
    fecharWeb(web); web = null; manterAcordado(false);
    const salvo = salvarEstadoWeb(false);
    return { ...HANDLERS['web:estado'](), ...(!salvo ? { error: 'O acesso foi fechado, mas não consegui salvar a preferência.' } : {}) };
  }
  if (web) return HANDLERS['web:estado']();
  // Uma única tentativa pode criar servidor. Os cliques durante os awaits mudam só o destino.
  if (!webTransicao) webTransicao = reconciliarWeb().finally(() => { webTransicao = null; });
  const resultado = await webTransicao;
  // Um novo ON pode chegar entre o cancelamento encerrar o laço e o finally limpar a
  // transição. Reavaliar depois do await cobre essa janela; erro real exige novo clique.
  if (webDesejado && !web && !resultado.error) return HANDLERS['web:ligar'](null, true);
  return resultado;
});

/* Todo print colado no chat vira arquivo em userData/colados e ficava la para sempre: 107
   arquivos e 30 MB em 20 dias, sem ninguem olhar. Depois de mandado, o print ja foi lido —
   o que passou de 7 dias sai na abertura do app. SO esta pasta: userData/quadros guarda
   desenho salvo e o rascunho.json, e nao pode ser varrida. */
function limparColadosAntigos() {
  try {
    const dir = path.join(app.getPath('userData'), 'colados');
    const limite = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try { if (fs.statSync(p).mtimeMs < limite) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}

/* ===================== CAIXA DE ENTRADA (leva 6) =====================
   Tudo que cair em userData/inbox vira uma tarja no topo da tela com o botao "usar":
   .txt/.md viram texto no campo de escrever, imagem vira anexo. E o contrato para o bot
   do celular (audio ja transcrito em .txt, foto em .png/.jpg) e para qualquer script:
   escrever o arquivo la basta, nao ha API para aprender.

   A pasta MUDA de nome conforme o app: rodando por `npm start` o Electron usa o campo
   "name" do package.json (~/Library/Application Support/cockpit/inbox, minusculo) e no app
   instalado usa o productName (.../Cockpit/inbox). Por isso nenhum script pode cravar o
   caminho: quem quiser escrever aqui pergunta em `inbox:pasta`, ou olha o caminho que os
   Ajustes mostram.

   R1: os TRES handlers entram por ipcMain.handle DIRETO, fora do mapa HANDLERS. Se o
   telefone pudesse chamar `inbox:ouvindo`, a bandeira ligaria antes de a janela do Mac ter
   registrado o `onInbox`, o `varrerInbox` mandaria o aviso para o vazio e o arquivo ficaria
   marcado como visto — a mensagem se perderia para sempre. */
const PASTA_INBOX = () => path.join(app.getPath('userData'), 'inbox');
const inboxVistos = new Set();
// R3-025: bases de .txt anunciado SOZINHO (a foto ainda nao tinha chegado). Quando a
// imagem chegar depois, usa isto pra avisar o renderer a trocar a tarja em vez de duplicar.
const inboxTextoSoltoBase = new Set();
let inboxOuvinte = false;   // a tela DESTA carga ja registrou o onInbox (senao o aviso vai pro vazio)
ipcMain.handle('inbox:ouvindo', () => { inboxOuvinte = true; setTimeout(varrerInbox, 100); return { ok: true }; });
function varrerInbox() {
  // a tela ainda carregando nao ouve: anunciar agora perderia o aviso pra sempre
  if (!inboxOuvinte || !win || win.isDestroyed() || win.webContents.isLoading()) return;
  let nomes = [];
  try { nomes = fs.readdirSync(PASTA_INBOX()); } catch { return; }
  const conjunto = new Set(nomes);
  for (const n of nomes) {
    const ext = path.extname(n).toLowerCase();
    if (!['.txt', '.md', '.png', '.jpg', '.jpeg', '.webp'].includes(ext)) continue;
    const f = path.join(PASTA_INBOX(), n);
    let st; try { st = fs.statSync(f); } catch { continue; }
    const idade = Date.now() - st.mtimeMs;
    // recem-escrito (ate 700 ms, inclusive uns ms "no futuro" por relogio do disco): espera
    // assentar; mtime muito no futuro (arquivo vindo de maquina com relogio errado) nao fica
    // preso para sempre
    if (!st.isFile() || (idade > -5000 && idade < 700)) continue;
    // visto = nome + hora de escrita: um "voz.txt" regravado e mensagem NOVA
    if (inboxVistos.has(n + ':' + Math.round(st.mtimeMs))) continue;
    const base = n.slice(0, -ext.length);
    const ehImagem = ext !== '.txt' && ext !== '.md';
    // texto que e LEGENDA de uma imagem (mesmo nome-base) vai junto com ela, num aviso so
    if (!ehImagem) {
      const img = ['.png', '.jpg', '.jpeg', '.webp'].find((e) => conjunto.has(base + e));
      if (img) {
        // a legenda pode chegar DEPOIS da imagem (carteiro que baixa a foto e so entao escreve
        // o texto). Ai a imagem JA foi anunciada, sem legenda, e o texto ficaria preso neste
        // continue para sempre, calado. Tirar a imagem dos vistos faz a volta seguinte anuncia-la
        // de novo, agora COM a legenda: mesmo id, a tarja e trocada no lugar. Anunciar o texto
        // solto nao serviria — o "usar" da imagem apaga base+.txt junto, e a tarja do texto
        // apontaria para arquivo que nao existe mais.
        for (const k of [...inboxVistos]) if (k.startsWith(base + img + ':')) inboxVistos.delete(k);
        continue;
      }
      // R3-025: legenda chegou ANTES da foto (ordem inversa do comentario acima). Vai ser
      // anunciada sozinha agora; guarda a marca pra, quando a imagem chegar, trocar a
      // tarja em vez de duplicar o mesmo texto na tela.
      inboxTextoSoltoBase.add(base);
    }
    inboxVistos.add(n + ':' + Math.round(st.mtimeMs));
    let texto = '';
    if (!ehImagem) { try { texto = fs.readFileSync(f, 'utf8').trim().slice(0, 20000); } catch {} }
    let legenda = '';
    let substituiuNome = '';
    if (ehImagem) {
      for (const e of ['.txt', '.md']) {
        if (!conjunto.has(base + e)) continue;
        try { legenda = fs.readFileSync(path.join(PASTA_INBOX(), base + e), 'utf8').trim().slice(0, 4000); } catch {}
        try { inboxVistos.add(base + e + ':' + Math.round(fs.statSync(path.join(PASTA_INBOX(), base + e)).mtimeMs)); } catch {}
        // R3-025: esse .txt ja tinha sido anunciado sozinho antes da foto chegar — avisa o
        // renderer a apagar aquela tarja (senao a mesma legenda fica duas vezes na tela)
        if (inboxTextoSoltoBase.has(base)) { substituiuNome = base + e; inboxTextoSoltoBase.delete(base); }
      }
    }
    win.webContents.send('inbox', { arquivo: f, nome: n, tipo: ehImagem ? 'imagem' : 'texto', texto, legenda, quando: st.mtimeMs, ...(substituiuNome ? { substituiuNome } : {}) });
  }
  // R1-014: limpar tudo de uma vez reabria como "novo" um arquivo que ainda esta pendente
  // na pasta (o usuário nao clicou "usar"). Poda so o que ja sumiu da pasta (`conjunto`).
  if (inboxVistos.size > 500) {
    for (const k of [...inboxVistos]) if (!conjunto.has(k.slice(0, k.lastIndexOf(':')))) inboxVistos.delete(k);
    // R3-025: mesma poda pro Set irmao, senao uma base que nunca ganha imagem fica presa pra sempre
    for (const base of [...inboxTextoSoltoBase]) if (!['.txt', '.md'].some((e) => conjunto.has(base + e))) inboxTextoSoltoBase.delete(base);
  }
}
function ligarInbox() {
  try { fs.mkdirSync(PASTA_INBOX(), { recursive: true }); } catch {}
  // pasta renomeada ou apagada nao pode derrubar o main: o watch so acelera, quem garante e o relogio
  try { fs.watch(PASTA_INBOX(), () => setTimeout(varrerInbox, 800)).on('error', () => {}); } catch {}
  setInterval(varrerInbox, 3000);
  limparInboxAntiga();
  anota('caixa de entrada em', PASTA_INBOX());
}
// o que ficou 7 dias na caixa sem ninguem usar nem descartar vai embora (igual a colados/)
function limparInboxAntiga() {
  try {
    const limite = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const n of fs.readdirSync(PASTA_INBOX())) {
      const f = path.join(PASTA_INBOX(), n);
      try { if (fs.statSync(f).mtimeMs < limite) fs.unlinkSync(f); } catch {}
    }
  } catch {}
}
// "usar": texto e consumido (some da caixa); imagem vai para colados/ e vira anexo
ipcMain.handle('inbox:consumir', (_e, { arquivo, apagar } = {}) => {
  try {
    const f = path.resolve(String(arquivo || ''));
    // tem de estar DENTRO da caixa (pasta IGUAL, nao "comeca com"): o startsWith em texto
    // deixava passar "inbox2/x" e "inbox-velha.txt"
    const raiz = path.resolve(PASTA_INBOX());
    const mesma = (a, b) => (EH_WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (!mesma(path.dirname(f), raiz)) return { error: 'fora da caixa de entrada' };
    const ext = path.extname(f).toLowerCase();
    // arquivo SEM extensao (README, .gitignore) tem ext = '' e f.slice(0, -0) devolve STRING
    // VAZIA: o laco de baixo apagaria './.txt' e './.md' relativos ao process.cwd(), FORA da
    // caixa. Nenhum arquivo assim e anunciado (a lista branca do varrerInbox tem 6 extensoes),
    // mas este e o unico ponto da leva que da unlink e ele e um handler IPC cru.
    if (!ext) return { error: 'arquivo sem extensão' };
    const base = f.slice(0, -ext.length);
    // legenda que veio junto da imagem some com ela
    for (const e of ['.txt', '.md']) { if (ext !== e && fs.existsSync(base + e)) { try { fs.unlinkSync(base + e); } catch {} } }
    if (apagar || ext === '.txt' || ext === '.md') { fs.unlinkSync(f); return { ok: true }; }
    const dir = path.join(app.getPath('userData'), 'colados');
    fs.mkdirSync(dir, { recursive: true });
    const destino = path.join(dir, 'celular-' + Date.now() + ext);
    fs.renameSync(f, destino);
    return { ok: true, arquivo: destino };
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('inbox:pasta', () => PASTA_INBOX());

/* COCKPIT DA EQUIPE: sem janela, sem atualizar motor, sem Codex, sem caixa de entrada. Só o servidor do time,
   que quem liga é o equipe-main.js (o app do Mac nem leva esse arquivo).
   donoDoFio: a mesma pessoa em outro aparelho assume a conversa · contasClaude: rodízio de contas e teto da fila */
function subirEquipe() {
  usarClaudeDeCaminhoFixo(); iniciarContasClaude(); limparColadosAntigos();
  try { montarIndiceDeFundo(); } catch (e) { anota('indice:', e); }
  globalThis.__cockpitInterno = { HANDLERS, ouvintesWeb, pastaDaTela, pendingApprovals, claudePanes, anota, emit, HOME, donoDoFio, contasClaude, claudeBin: () => CLAUDE_BIN, paneVivo, podeAdormecer, adormecidos };
  // 22/12: a lista de modelos também se atualiza no time (antes só no Mac)
  setTimeout(verificarCatalogo, 5000);
  setInterval(verificarCatalogo, 60 * 60 * 1000);
  try { globalThis.__equipeLigar(); } catch (e) { anota('EQUIPE nao subiu:', e); setTimeout(() => app.exit(3), 500); }
}

app.whenReady().then(() => { anota('app iniciou');
  if (EH_EQUIPE) return subirEquipe();
  usarClaudeDeCaminhoFixo(); menu();
  // clique direito no ícone do Dock: Nova janela (09/10)
  try { if (app.dock) app.dock.setMenu(Menu.buildFromTemplate([{ label: 'Nova janela', click: () => { if (janelaViva(win)) criarJanelaExtra(null); else createWindow(); } }])); } catch {}
  abrirLimpoSeEncerrou();   // antes da janela: a tela le o config uma vez so, no boot
  try { require('electron').powerMonitor.on('shutdown', () => { macDesligando = true; }); } catch {}
  iniciarContasClaude();
  prepararTelaViva(); createWindow(); vigiarPedidoDeRecarregar(); vigiarPedidoDoQuadro(); montarIndiceDeFundo();
  limparColadosAntigos();
  /* Atualiza os motores sozinho: 60s depois de abrir (para nao brigar com o arranque) e de
     6 em 6 horas, para quem deixa o Cockpit aberto a semana inteira. */
  setTimeout(() => atualizarMotoresSozinho('abriu o app'), 60000);
  setInterval(() => atualizarMotoresSozinho('a cada 6h'), 6 * 60 * 60 * 1000);
  setTimeout(verificarCatalogo, 5000);
  setInterval(verificarCatalogo, 60 * 60 * 1000);
  ligarInbox();   // leva 6: a caixa de entrada passa a ser varrida (a pasta nasce aqui)
  // atalho global de ditar, se ele tiver ligado nos Ajustes (desligado por padrao)
  try { ligarAtalhosGlobais(!!loadConfig().atalhosGlobais); } catch { ligarAtalhosGlobais(false); }
  try {
    const cfgInicial = loadConfig();
    // Quem já usava o iPhone não precisa caçar um novo botão após atualizar.
    // A migração só liga o servidor porque esta versão já obriga Tailscale.
    if (cfgInicial.webLigado && !Object.prototype.hasOwnProperty.call(cfgInicial, 'webSeguroConfirmado')) {
      cfgInicial.webSeguroConfirmado = true;
      saveConfig(cfgInicial);
    }
    if (cfgInicial.webLigado && cfgInicial.webSeguroConfirmado) {
      HANDLERS['web:ligar'](null, true).then((r) => {
        if (r.error) anota('NAO consegui abrir para o telefone:', r.error);
        else if (r.ligado) anota('telefone ligado em', r.endereco);
      }).catch((e) => anota('NAO consegui abrir para o telefone:', e && e.message));
    }
  } catch (e) { anota('NAO ABRIU para o telefone:', e); } setTimeout(() => codexStart().catch(() => {}), 1500); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); }); });
app.on('window-all-closed', () => { shutdown(); if (process.platform !== 'darwin') app.quit(); });
/* R2-034: antes, shutdown() rodava sem esperar nada e o Electron seguia fechando o processo
   logo depois — o SIGKILL de garantia de matarGrupoExtra (1,5s, timer unref'd de proposito)
   podia nunca chegar a disparar, e um processo filho preso (MCP server que ignora SIGTERM)
   sobrava rodando escondido mesmo com o Cockpit fechado. Agora segura o fechamento
   (preventDefault) ate' shutdown() terminar, e so' entao sai — com app.exit(), nao
   app.quit(), que reemitiria 'before-quit' e entraria em loop. */
app.on('before-quit', (event) => {
  if (saindoDoApp) return;   // ja' estamos no meio da saida (app.exit chamando de novo)
  saindoDoApp = true;
  webDesejado = false;
  marcarAbrirLimpo();
  try { guardarJanelas(); } catch {}
  event.preventDefault();
  shutdown().finally(() => {
    fecharWeb(webPendente); fecharWeb(web);
    app.exit();
  });
});

/* ======================= g3-debate — debate entre motores =======================
   Trazido do Cockpit de clientes (1.4.22). Um tema; Codex e Claude discutem em rodadas e LEEM o
   projeto do painel, so' leitura. Quem guarda, ordena e corta e' o cockpit-debate.js; quem fala
   com cada motor e' o cockpit-debate-adapters.js; o Codex le pelo leitura-mcp.js (o terminal
   dele fica desligado no debate). Pasta pessoal, raiz de disco, ~/.ssh, ~/Library/Keychains,
   contas dos motores e o ~/.cockpit rodam SEM leitura.
   Os motores sao os MESMOS dos paineis, por caminho proprio e sem tocar em painel nenhum: o
   Claude e' um processo novo do CLAUDE_BIN (na conta ativa), sem sessao gravada; o Codex e' uma
   thread efemera no app-server local que ja esta de pe, presa a um painel de mentira (ouvinte
   no emit, debateListeners).
   TODOS os canais com ipcMain.handle DIRETO, fora do HANDLERS: debate roda IA de verdade (gasta
   limite) e le arquivos do Mac. O celular nao alcanca nenhum. */
const { DebateManager } = require('./cockpit-debate');
const { createDebateRunner } = require('./cockpit-debate-adapters');
const { captureReview } = require('./cockpit-review');
/* o leitor roda como node dentro do proprio Electron. Empacotado, ele sai do .asar
   (package.json, asarUnpack): por fora nao depende do Electron saber abrir o pacote. */
const LEITOR_DEBATE = path.join(__dirname, 'leitura-mcp.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
function soltarPainelDeDebate(tid, paneId) {
  debateListeners.delete(paneId);
  for (const [key, pedido] of pendingApprovals) if (pedido && pedido.paneId === paneId) pendingApprovals.delete(key);
  if (codex.threadToPane.get(tid) === paneId) codex.threadToPane.delete(tid);
  codex.paneToThread.delete(paneId); codex.paneTurn.delete(paneId);
  codexPaneDest.delete(paneId); codexPaneSettings.delete(paneId); codexSettingsRevision.delete(paneId);
  codexTurnRevision.delete(paneId); codexPendingSettings.delete(paneId);
  const delta = filaDelta.get(paneId);
  if (delta) { clearTimeout(delta.timer); filaDelta.delete(paneId); }
}
function ambienteDoClaudeDoDebate() {
  let env = buildEnv();
  try { const ca = contasClaude.contaAtiva(); if (ca && ca.dir) { contasClaude.prepararDir(ca); env = contasClaude.envDaConta(ca, env); } } catch {}
  return env;
}
const debateRunner = createDebateRunner({
  codexReady: () => codexStart('local'),
  codexRequest: (method, params, timeoutMs) => codexReq('local', method, params, timeoutMs),
  subscribe: (paneId, listener) => { debateListeners.set(paneId, listener); return () => { if (debateListeners.get(paneId) === listener) debateListeners.delete(paneId); }; },
  /* codexPaneDest: com ele o painel de mentira entra no limparPaineisCodex e ouve o
     'engine-down' quando o app-server cai (sem isso a fala esperava o prazo inteiro) */
  bindThread: (tid, paneId) => { codex.threadToPane.set(tid, paneId); codex.paneToThread.set(paneId, tid); codexPaneDest.set(paneId, 'local'); },
  unbindThread: soltarPainelDeDebate,
  spawnClaude: (args, cwd) => spawnBin(CLAUDE_BIN, args, { cwd, env: ambienteDoClaudeDoDebate(), stdio: ['pipe', 'pipe', 'pipe'], detached: !EH_WIN }),
  stopProcess: matarGrupoExtra,   // o grupo inteiro: o Claude pode ter filho
  workspace: () => { const dir = path.join(app.getPath('userData'), 'debate-workspace'); fs.mkdirSync(dir, { recursive: true }); return dir; },
  leitor: (cwd) => ({ command: process.execPath, args: [LEITOR_DEBATE], env: { ELECTRON_RUN_AS_NODE: '1', COCKPIT_RAIZ: cwd } }),
});
const debates = new DebateManager({
  directory: () => path.join(app.getPath('userData'), 'debates'), runTurn: debateRunner,
  onUpdate: (state) => { enviarAoDono(state && state.paneId, 'debate:event', state); },   // a janela dona do painel do debate
});
const debateCall = (fn) => async (_e, input) => { try { return await fn(input); } catch (e) { return { error: String((e && e.message) || e).slice(0, 1500) }; } };
/* painel da VPS: o debate roda neste Mac e nao alcanca os arquivos de la'. Quem decide e' o
   main (ehRemoto), nao o aviso que a tela manda */
const remotoDoDebate = (input) => !!(input && (input.remoto || ehRemoto(input.cwd)));
ipcMain.handle('debate:start', debateCall((input) => debates.start({ ...(input || {}), remoto: remotoDoDebate(input) })));
ipcMain.handle('debate:get', debateCall((id) => debates.get(id)));
ipcMain.handle('debate:list', debateCall(() => debates.list()));
// a tela pergunta antes de montar a janela: a mesma regra que decide a leitura no start
ipcMain.handle('debate:leitura', debateCall((input) => { const l = debates.leituraDe({ cwd: input && input.cwd, remoto: remotoDoDebate(input) }); return { ...l, ampla: l.semLeitura === 'ampla' }; }));
ipcMain.handle('debate:continue', debateCall(async (input) => {
  const state = debates.get(input && input.id);
  // revisao de codigo: se o codigo mudou desde a revisao, continuar discutiria a versao velha
  if (state.review) {
    const atual = await captureReview(state.review.cwd);
    if (atual.hash !== state.review.hash) throw new Error('O código mudou desde a revisão. Inicie um novo debate para revisar a versão atual.');
  }
  return debates.continue(input);
}));
ipcMain.handle('debate:stop', debateCall((id) => debates.stop(id)));
ipcMain.handle('debate:review', debateCall((input) => {
  if (ehRemoto(input && input.cwd)) throw new Error('A revisão de código só funciona em chat de pasta deste Mac.');
  return captureReview(input && input.cwd);
}));

/* ======================= g3-debate — concurso de agentes =======================
   A mesma tarefa para o Claude e o Codex, cada um num worktree proprio criado a partir do mesmo
   commit; no fim, o Comparar mostra o que cada um mudou e "Ficar com este" apaga o outro lado
   (so' depois do OK na tela). As regras e as conferencias moram em concurso.js. Canais DIRETOS
   na janela do Mac, fora do HANDLERS: criar e apagar branch nao e' coisa do celular. */
const CONCURSOS_PATH = () => path.join(app.getPath('userData'), 'concursos.json');
const concurso = require('./concurso').criarConcurso({
  rodar: (bin, args, ms) => rodar(bin, args, ms),
  ehRemoto: (c) => ehRemoto(c),
  lerArquivo: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } },
  gravarArquivo: (f, t) => fs.writeFileSync(f, t),
  existe: (c) => fs.existsSync(c),
  lerRegistro: () => { try { return JSON.parse(fs.readFileSync(CONCURSOS_PATH(), 'utf8')); } catch { return []; } },
  gravarRegistro: (lista) => gravarSeguro(CONCURSOS_PATH(), JSON.stringify(lista)),
});
ipcMain.handle('concurso:criar', (_e, o) => concurso.criar(o || {}));
ipcMain.handle('concurso:resumo', (_e, o) => concurso.resumo(o || {}));
ipcMain.handle('concurso:descartar', (_e, o) => concurso.descartar(o || {}));
// fechar o chat de um lado e, na abertura, os lados que ninguem usa
ipcMain.handle('concurso:fecharLado', (_e, o) => concurso.fecharLado(o || {}));
/* a janela extra nao limpa (ela so' ve as abas dela e apagaria as copias da principal). Da
   principal, entram tambem as pastas e os numeros das abas das extras. Na duvida, guarda: errar
   para mais so' deixa uma pasta para depois; errar para menos apaga trabalho. */
ipcMain.handle('concurso:limparOrfaos', (_e, o) => {
  if (ehJanelaExtra(_e)) return { sobrou: [] };
  return concurso.limparOrfaos(somarAbasDasExtrasDoConcurso(o || {}));
});
function somarAbasDasExtrasDoConcurso(o) {
  const emUso = Array.isArray(o.emUso) ? o.emUso.slice() : [];
  const idsAtivos = Array.isArray(o.idsAtivos) ? o.idsAtivos.slice() : [];
  const pasta = (x) => { if (typeof x === 'string' && x) emUso.push(x); };
  const numero = (x) => { if (typeof x === 'string' && x) idsAtivos.push(x); };
  for (const st of [...estadoDaJanela.values(), ...lerJanelas()]) {
    for (const a of (st && Array.isArray(st.abas) ? st.abas : [])) {
      pasta(a && a.cwd);
      for (const c of (a && Array.isArray(a.chats) ? a.chats : [])) {
        if (!c) continue;
        pasta(c.cwd); pasta(c.worktree); pasta(c.concurso && c.concurso.caminho);
        numero(c.concurso && c.concurso.id);
      }
    }
  }
  return { ...o, emUso, idsAtivos };
}
ipcMain.handle('concurso:escolhido', (_e, o) => concurso.escolhido(o || {}));
/* ===================== g5-tela — recursos de TELA trazidos da versão de clientes =====================
   Três peças, cada uma num arquivo próprio (as regras e os porquês moram lá):
     1. "Ver como ficou"  → print-pagina.js  (canal print:pagina)
     2. Recorte de tela   → recorte-tela.js  (canais recorte:tirar e recorte:ajustes, ⌘⇧R no menu Painel)
     3. Áudio e vídeo do Mac tocando na conversa → midia-local.js (esquema cockpit-midia://, canal midia:chave)
   TODOS com ipcMain.handle DIRETO, fora do HANDLERS: tiram print da tela ou leem arquivo do disco, e
   o celular não alcança nenhum deles (o web.js do celular responde com recusa educada). Além disso,
   cada canal só atende a tela do próprio Cockpit (uma das janelas do app), nunca outro webContents. */
const ehTelaDoCockpit = (e) => !!(e && e.sender && todasAsJanelas().some((w) => w.webContents === e.sender));

/* ---- 1. "Ver como ficou": print da página LOCAL (arquivo .html da pasta do chat ou localhost) ----
   Computador (1440) e celular (390), numa janela escondida e trancada. O mesmo print pedido duas
   vezes ao mesmo tempo (dois cliques) vira UM print só. */
const printPaginaMod = require('./print-pagina');
let capturadorG5 = null;
function capturadorDoAppG5() {
  if (capturadorG5) return capturadorG5;
  const { nativeImage } = require('electron');
  capturadorG5 = printPaginaMod.criarCapturador({
    BrowserWindow, nativeImage, home: HOME,
    pastaPrints: () => path.join(app.getPath('userData'), 'prints'),
    log: (onde, e) => anota(onde, e),
    // a página vê um navegador comum, sem o "Electron/…" no nome
    agente: String(app.userAgentFallback || '').replace(/\s(?:Electron|cockpit|Cockpit)\/\S+/g, '') || undefined,
  });
  return capturadorG5;
}
const printsEmVooG5 = new Map();
ipcMain.handle('print:pagina', async (e, o) => {
  if (!ehTelaDoCockpit(e)) return { ok: false, error: 'Pedido fora da tela do Cockpit.' };
  const p = o && typeof o === 'object' ? o : {};
  if (typeof p.cwd !== 'string' || !p.cwd || ehRemoto(p.cwd) || /^vps:/i.test(p.cwd)) return { ok: false, error: 'Chat do remoto não tira print de página deste Mac.' };
  const tamanhos = Array.isArray(p.tamanhos) ? p.tamanhos.filter((t) => typeof t === 'string').slice(0, 2) : undefined;
  const chave = JSON.stringify([path.resolve(p.cwd), String(p.endereco || ''), tamanhos || null]);
  if (printsEmVooG5.has(chave)) return printsEmVooG5.get(chave);
  const voo = Promise.resolve().then(() => capturadorDoAppG5().capturar(String(p.endereco || ''), p.cwd, { tamanhos }))
    .finally(() => { printsEmVooG5.delete(chave); });
  printsEmVooG5.set(chave, voo);
  return voo;
});
/* fechar o app no meio de um print: a janela escondida sai junto, com o depurador solto. Ouvinte
   À PARTE e na frente (prependListener): o before-quit de sempre (o que segura a saída até o
   shutdown) continua o mesmo, sem nenhuma linha mudada. */
if (typeof app.prependListener === 'function') app.prependListener('before-quit', () => { if (capturadorG5) { try { capturadorG5.encerrar(); } catch {} } });

/* ---- 2. recorte de tela: ⌘⇧R (menu Painel › Recortar a tela) ----
   O screencapture do macOS desenha a seleção; o arquivo cai em colados/ (a faxina de 7 dias do
   limparColadosAntigos vale para ele) e a tela anexa no chat em foco. É atalho de DENTRO do app
   (item do menu), não global: não mexe no atalho global de ditar (⌃⌥Espaço) nem no ⌘⇧D. */
const recorteTelaMod = require('./recorte-tela');
const recorteTela = recorteTelaMod.criarRecorte({
  plataforma: process.platform,
  pasta: () => path.join(app.getPath('userData'), 'colados'),
  // pego na hora: no teste do main o child_process é de mentira e não tem execFile
  execFile: (...a) => require('child_process').execFile(...a),
  existe: (f) => fs.existsSync(f),
  tamanho: (f) => fs.statSync(f).size,
  criarPasta: (d) => fs.mkdirSync(d, { recursive: true }),
  statusTela: () => {
    const { systemPreferences } = require('electron');
    return systemPreferences && systemPreferences.getMediaAccessStatus ? systemPreferences.getMediaAccessStatus('screen') : '';
  },
});
ipcMain.handle('recorte:tirar', (e) => (ehTelaDoCockpit(e) ? recorteTela.tirar() : { error: 'Pedido fora da tela do Cockpit.' }));
// "Abrir Ajustes" do recado de permissão: endereço fixo, nada vem da tela
ipcMain.handle('recorte:ajustes', async (e) => {
  if (!ehTelaDoCockpit(e)) return { error: 'Pedido fora da tela do Cockpit.' };
  try { await abrirLinkExterno(recorteTelaMod.AJUSTES_GRAVACAO); return { ok: true }; }
  catch (err) { return { error: String((err && err.message) || err).slice(0, 200) }; }
});

/* ---- 3. áudio e vídeo do Mac tocando dentro da conversa (cockpit-midia://) ----
   A chave nasce a cada execução do app (nunca vai para disco) e entra no caminho de toda URL
   cockpit-midia://arquivo/<chave>/<caminho>. O esquema só é atendido na sessão PADRÃO (a das
   janelas do Cockpit); o navegador interno e o print moram em partições próprias, onde ele nem
   existe. A chave só sai pelo canal midia:chave, fora do HANDLERS (o celular não tem player).
   O registerSchemesAsPrivileged só aceita UMA chamada no app inteiro e tem de vir antes do ready:
   se outro recurso precisar de esquema próprio, entra no MESMO array daqui. */
const midiaLocal = require('./midia-local');
// o registro do cockpit-midia:// vai junto com o do cockpit-mini:// (uma chamada só, mais abaixo)
const CHAVE_MIDIA = crypto.randomBytes(32).toString('hex');
function ligarMidiaLocal() {
  try {
    const { session } = require('electron');
    const sessao = session && session.defaultSession;
    if (!sessao || !sessao.protocol || typeof sessao.protocol.handle !== 'function') return;
    sessao.protocol.handle(midiaLocal.ESQUEMA, midiaLocal.criarAtendente({ chave: CHAVE_MIDIA }));
  } catch (e) { anota('midia:esquema', e); }
}
if (!EH_EQUIPE) app.whenReady().then(ligarMidiaLocal);
ipcMain.handle('midia:chave', (e) => {
  try {
    if (!ehTelaDoCockpit(e)) return null;
    const { session } = require('electron');
    // de novo, a sessão onde o esquema existe (a tela do Cockpit, nunca uma página de fora)
    if (!session || !session.defaultSession || e.sender.session !== session.defaultSession) return null;
    return CHAVE_MIDIA;
  } catch { return null; }
});
/* ===================== fim g5-tela ===================== */
/* ======================= g1-conversa — recursos da conversa =======================
   Tudo aqui é acréscimo: nenhuma função de cima muda de comportamento quando estes recursos
   não são usados. Todos os canais são ipcMain.handle DIRETO (fora do HANDLERS do celular):
   fazem o Mac falar, gastam cota do Claude, gravam arquivo no Mac ou rodam JavaScript da IA.
   1. respostas visuais: o aviso às IAs do que a tela desenha (renderer/instrucao-visual.js),
      no --append-system-prompt do Claude (claudeStart chama juntarInstrucaoVisual) e nas
      instruções do Codex (codexThreadParams, embrulhado logo abaixo). Ajustes › Respostas visuais
      (cfg.respostasVisuais, ligado por padrão; só false desliga). IA de chave não recebe.
   2. mini página (```artefato): vista nativa trancada (mini-pagina.js explica as travas).
   3. copiar tabela da resposta para planilha (TSV + HTML só com texto).
   4. exportar a resposta em PNG/PDF (exportar-resposta.js), em ~/Downloads/Respostas Exportadas.
   5. ouvir a resposta com a voz do Mac (voz-resposta.js, o `say`). A leitura automática só sai
      com alguém no Mac (tela destravada e mexendo nos últimos 3 min: powerMonitor).
   6. sugestão do próximo passo (proximo-passo.js, o Haiku isolado), desligada por padrão. */
const instrucaoVisual = require('./renderer/instrucao-visual');
const vozResposta = require('./voz-resposta');
const proximoPasso = require('./proximo-passo');
const exportarRespostaMod = require('./exportar-resposta');
const miniPagina = require('./mini-pagina');

// 1. respostas visuais
function respostasVisuaisAgora() {
  let c = {};
  try { c = loadConfig(); } catch {}
  return instrucaoVisual.respostasVisuaisLigadas(c);
}
// junta o aviso ao --append-system-prompt que já existir (o do ultracode); sem ele, acrescenta um
function juntarInstrucaoVisual(args) {
  try {
    if (!Array.isArray(args) || !respostasVisuaisAgora()) return args;
    const texto = instrucaoVisual.instrucaoMotor();
    const i = args.indexOf('--append-system-prompt');
    if (i >= 0 && typeof args[i + 1] === 'string') args[i + 1] = args[i + 1] + '\n\n' + texto;
    else args.push('--append-system-prompt', texto);
  } catch (e) { anota('visual:claude', e); }
  return args;
}
{
  const paramsDoFioSemVisual = codexThreadParams;
  codexThreadParams = function (settings, billing) {
    const p = paramsDoFioSemVisual(settings, billing);
    try {
      if (p && respostasVisuaisAgora()) p.developerInstructions = String(p.developerInstructions || '') + '\n\n' + instrucaoVisual.instrucaoMotor();
    } catch (e) { anota('visual:codex', e); }
    return p;
  };
}

// 2. mini página. O esquema cockpit-mini:// é registrado ANTES do ready (exigência do Electron):
// este arquivo roda inteiro antes do app.whenReady.
try {
  const { protocol } = require('electron');
  // UMA chamada só no app inteiro: cockpit-mini:// (g1-conversa) e cockpit-midia:// (g5-tela)
  if (protocol && typeof protocol.registerSchemesAsPrivileged === 'function') protocol.registerSchemesAsPrivileged([miniPagina.privilegioDoEsquema(), midiaLocal.privilegioDoEsquema()]);
} catch (e) { anota('mini:esquema', e); }
let minis = null;
function minisDoApp() {
  if (minis) return minis;
  const el = require('electron');
  minis = miniPagina.criarMiniPaginas({
    WebContentsView: el.WebContentsView, BaseWindow: el.BaseWindow, session: el.session,
    getWindow: () => win,
    emitir: (d) => { try { if (win && !win.isDestroyed()) win.webContents.send('mini:evento', d); } catch {} },
    log: (onde, e) => anota(onde, e),
    revelar: (arquivo) => { if (process.env.COCKPIT_TESTE_SEM_FINDER === '1') return; try { shell.showItemInFolder(arquivo); } catch {} },   // teste: sem abrir o Finder
    home: HOME,
    pastaDados: app.getPath('userData'),
  });
  return minis;
}
ipcMain.handle('mini:pedido', miniPagina.canalDoPedido({ getWindow: () => win, minis: minisDoApp }));
// tela recarregada, janela fechada ou app saindo: a mini página não fica órfã
function fecharMinis() { if (minis) { try { minis.fecharTodos(); } catch (e) { anota('mini:fecharTodos', e); } } }
app.on('browser-window-created', (_e, w) => {
  // o "win" só recebe a janela depois do new BrowserWindow: confere no próximo giro
  setImmediate(() => {
    if (!w || w !== win || w.isDestroyed()) return;
    w.on('closed', fecharMinis);
    w.webContents.on('did-start-navigation', (d, _url, mesmoDoc, principal) => {
      const ehPrincipal = d && typeof d.isMainFrame === 'boolean' ? d.isMainFrame : principal;
      const mesmo = d && typeof d.isSameDocument === 'boolean' ? d.isSameDocument : mesmoDoc;
      if (ehPrincipal === false || mesmo) return;
      fecharMinis();
    });
  });
});
app.on('will-quit', fecharMinis);

// 3. copiar a tabela da resposta (TSV para o Excel/Sheets colarem em colunas, e a mesma tabela em HTML só com texto)
ipcMain.handle('clipboard:copiarTabela', (_e, o) => {
  const texto = o && typeof o.texto === 'string' ? o.texto.slice(0, 2 * 1024 * 1024) : '';
  const html = o && typeof o.html === 'string' && o.html.length <= 4 * 1024 * 1024 ? o.html : '';
  if (!texto) return { ok: false, error: 'tabela vazia' };
  clipboard.write(html ? { text: texto, html } : { text: texto });
  return { ok: true };
});

// 4. exportar a resposta em PNG/PDF (janela escondida e trancada, JavaScript desligado)
let exportador = null;
function exportadorDoApp() {
  if (exportador) return exportador;
  exportador = exportarRespostaMod.criarExportador({
    BrowserWindow,
    pastaSaida: () => path.join(HOME, 'Downloads', exportarRespostaMod.PASTA_NOME),
    revelar: (arquivo) => { if (process.env.COCKPIT_TESTE_SEM_FINDER === '1') return; try { shell.showItemInFolder(arquivo); } catch {} },   // teste: sem abrir o Finder
    log: (onde, e) => anota(onde, e),
  });
  return exportador;
}
ipcMain.handle('resposta:exportar', (_e, o) => exportadorDoApp().exportar(o));

// 5. ouvir a resposta (voz do Mac, de graça). Um áudio por vez.
const falador = vozResposta.criarFalador({
  spawn: (bin, args, o) => spawnBin(bin, args, o),
  aoAcabar: (id) => { try { enviarATodas('ouvir:fim', { id }); } catch {} },
});
// alguém no Mac: tela destravada e mexendo nos últimos 3 minutos
function alguemNoMac() {
  try { return require('electron').powerMonitor.getSystemIdleState(180) === 'active'; } catch { return false; }
}
let vozesCache = null;   // a lista pt-BR (o `say -v ?` não muda com o app aberto)
function vozesDoMac() {
  if (EH_WIN) return Promise.resolve([]);
  if (!vozesCache) {
    vozesCache = rodar(vozResposta.SAY_BIN, ['-v', '?'], 8000, { env: buildEnv() })
      .then((r) => { const v = r.err ? [] : vozResposta.vozesPtBr(r.out); if (!v.length) vozesCache = null; return v; })
      .catch(() => { vozesCache = null; return []; });
  }
  return vozesCache;
}
ipcMain.handle('ouvir:vozes', async () => {
  const vozes = await vozesDoMac();
  let c = {}; try { c = loadConfig(); } catch {}
  return { vozes, escolhida: vozResposta.escolherVoz(vozes, c.vozResposta) };
});
// 30/11/2026: a voz clonada do ElevenLabs (voz-eleven.js). Configurada no pessoal.json → vozEleven.
const vozEleven = require('./voz-eleven').criar({ pessoal: () => PESSOAL, home: HOME, log: (m) => anota(m) });
const tocadorEleven = require('./voz-eleven').criarTocador({
  voz: vozEleven, spawn: (bin, args, o) => spawnBin(bin, args, o), log: (m) => anota(m),
  aoAcabar: (id) => { try { enviarATodas('ouvir:fim', { id }); } catch {} },
});
// celular: o Mac prepara o áudio e devolve o endereço; quem toca é o próprio celular
handle('voz:estado', () => ({ eleven: vozEleven.disponivel() }));
handle('voz:celular', (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  if (typeof d.texto !== 'string' || !d.texto.trim()) return { ok: false, error: 'Sem texto.' };
  if (!vozEleven.disponivel()) return { ok: false, error: 'A voz do ElevenLabs não está configurada no Mac.' };
  const fala = vozResposta.limparParaFala(d.texto.slice(0, vozResposta.MAX_ENTRADA));
  if (!fala) return { ok: false, error: 'Não sobrou texto para ler (só código ou tabela).' };
  const r = vozEleven.pedir(fala);
  if (r.error) return { ok: false, error: r.error };
  vozEleven.apelidar(d.apelido, r.pedido.id);
  return { ok: true, url: '/voz?id=' + r.pedido.id };
});
ipcMain.handle('ouvir:falar', async (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  if (saindoDoApp) return { ok: false, error: 'O Cockpit está fechando.' };
  if (typeof d.texto !== 'string' || !d.texto.trim()) return { ok: false, error: 'Sem texto.' };
  if (d.texto.length > vozResposta.MAX_ENTRADA) d.texto = d.texto.slice(0, vozResposta.MAX_ENTRADA);
  let c = {}; try { c = loadConfig(); } catch {}
  if (d.auto === true) {
    if (c.lerRespostas !== true) return { ok: false, motivo: 'desligado' };
    if (!alguemNoMac()) return { ok: false, motivo: 'longe' };
    if (falador.falando() || tocadorEleven.falando()) return { ok: false, motivo: 'ocupado' };   // a leitura automática não corta outra
  }
  // a voz clonada primeiro; se o ElevenLabs falhar antes de tocar, cai na voz do Mac
  if (vozEleven.disponivel() && vozResposta.RE_ID.test(String(d.id || ''))) {
    const fala = vozResposta.limparParaFala(d.texto);
    if (!fala) return { ok: false, error: 'Não sobrou texto para ler (só código ou tabela).' };
    falador.parar();
    const r = await tocadorEleven.falar({ id: d.id, texto: fala });
    if (r && r.ok) return r;
    anota('voz eleven falhou, vai a voz do Mac: ' + ((r && r.error) || ''));
  }
  tocadorEleven.parar();
  const vozes = await vozesDoMac();
  return falador.falar({ texto: d.texto, id: d.id, voz: vozResposta.escolherVoz(vozes, c.vozResposta) });
});
ipcMain.handle('ouvir:parar', () => { const a = tocadorEleven.parar(); const b = falador.parar(); return { ok: true, parou: a || b }; });
app.on('will-quit', () => { try { falador.parar(); } catch {} try { tocadorEleven.parar(); } catch {} });

// 6. sugestão do próximo passo: só com a opção ligada (conferida no disco), uma por chat, até 3 juntas,
// prazo de 15 s, falha = lista vazia. Só com o login da assinatura (nunca chave de API herdada).
const sugestoesAtivas = new Map();   // paneId → controle do rodar
let contaSugestao = { ok: false, ate: 0 };
async function assinaturaParaSugestao(env, controle) {
  if (Date.now() < contaSugestao.ate) return contaSugestao.ok;
  const ok = await contaEmUsoEhAssinatura(env, controle, 10000);
  if (controle.cancelado) return false;
  contaSugestao = { ok, ate: Date.now() + (ok ? 10 : 2) * 60 * 1000 };
  return ok;
}
function cancelarSugestao(paneId) {
  const c = sugestoesAtivas.get(paneId);
  if (!c) return false;
  sugestoesAtivas.delete(paneId);
  c.cancelado = true;
  try { if (c.cancelar) c.cancelar(); } catch {}
  return true;
}
ipcMain.handle('proximo:cancelar', (_e, o) => ({ ok: true, cancelou: cancelarSugestao(String((o && o.paneId) || '')) }));
ipcMain.handle('proximo:sugerir', async (_e, o) => {
  const d = (o && typeof o === 'object') ? o : {};
  if (saindoDoApp || proximoPasso.validarEntrada(d)) return { itens: [] };
  let c = {}; try { c = loadConfig(); } catch {}
  if (c.sugestoesProximo !== true) return { itens: [], motivo: 'desligado' };
  const pedido = proximoPasso.montarPedido({ pedido: d.pedido, resposta: d.resposta });
  if (!pedido || !fs.existsSync(CLAUDE_BIN)) return { itens: [] };
  cancelarSugestao(d.paneId);
  if (sugestoesAtivas.size >= 3) return { itens: [] };
  const controle = { cancelado: false };
  sugestoesAtivas.set(d.paneId, controle);
  try {
    const env = ambienteDaContaEmUso();
    if (!(await assinaturaParaSugestao(env, controle)) || controle.cancelado) return { itens: [] };
    const r = await rodar(CLAUDE_BIN, proximoPasso.argsDaSugestao(), proximoPasso.PRAZO_MS, { env, cwd: os.tmpdir(), entrada: pedido, controle });
    if (controle.cancelado || r.err) return { itens: [] };
    return { itens: proximoPasso.interpretarSaida(r.out) };
  } catch { return { itens: [] }; }
  finally { if (sugestoesAtivas.get(d.paneId) === controle) sugestoesAtivas.delete(d.paneId); }
});
/* ======================= fim do g1-conversa ======================= */

/* ======================= g2-estudar — Estudar (registro, baralho, caderno) =======================
   O pop-up do Estudar é um pane de verdade; a tela manda `estudo: true` no pane:start. O módulo estudo.js tem a
   lógica (registro dos estudos em userData/estudos.json, baralho de cartões em userData/estudo-cartoes.json com o
   agendador FSRS, e o caderno em .md) e recebe fs/path daqui.
   - listar/gravar e o baralho (listar, guardar, responder) vão pelo handle(): o celular alcança (PERMITIDOS do
     servidor-web.js), com as mesmas travas do original (só grava sessão de estudo visto nascer; teto de cartões/hora).
   - apagar (estudo e cartão) e "Salvar no caderno" (grava arquivo no Mac e abre o Finder): ipcMain.handle direto, só o Mac.
   - o pane do Estudar não toca o som de conclusão; as sessões dele não aparecem na lista lateral de conversas. */
const InstrucaoEstudo = require('./renderer/instrucao-estudo');
const estudoModulo = require('./estudo');
const paineisDeEstudo = new Map();          // paneId → motor, dos panes do Estudar (pane:start com estudo)
const instrucaoEstudoDoPane = new Map();    // paneId → texto da instrução do estudo (vai no sistema do Claude e do Codex)
const sessoesDeEstudoVistas = new Set();    // números de conversa que nasceram de um pane do Estudar (o celular só grava estes)
function lembrarSessaoDeEstudo(id) {
  const s = String(id || '');
  if (!s) return;
  sessoesDeEstudoVistas.delete(s); sessoesDeEstudoVistas.add(s);
  if (sessoesDeEstudoVistas.size > 2000) sessoesDeEstudoVistas.delete(sessoesDeEstudoVistas.values().next().value);
}
function estudoNoPaneStart(paneId, engine, data) {
  if (data && data.estudo === true) {
    paineisDeEstudo.set(paneId, engine);
    let texto = '';
    try { texto = InstrucaoEstudo.instrucaoEstudo(loadConfig()).slice(0, InstrucaoEstudo.LIMITES.instrucao); } catch (e) { anota('estudo: não montei a instrução:', e && e.message); }
    if (texto) instrucaoEstudoDoPane.set(paneId, texto); else instrucaoEstudoDoPane.delete(paneId);
  } else { paineisDeEstudo.delete(paneId); instrucaoEstudoDoPane.delete(paneId); }
}
function estudoNoArgsDoClaude(paneId, args) {
  const texto = instrucaoEstudoDoPane.get(paneId);
  if (!texto) return;
  const i = args.indexOf('--append-system-prompt');
  if (i >= 0 && typeof args[i + 1] === 'string') args[i + 1] += '\n\n' + texto;
  else args.push('--append-system-prompt', texto);
}
function estudoNasInstrucoesDoCodex(paneId, params) {
  const texto = instrucaoEstudoDoPane.get(paneId);
  if (texto && params) params.developerInstructions = (params.developerInstructions ? params.developerInstructions + '\n\n' : '') + texto;
  return params;
}
// o som de conclusão não toca para o estudo, e o número da conversa dele fica lembrado (trava do celular)
{
  const eventoDoSom = somConclusao.evento, iniciarSom = somConclusao.iniciar;
  somConclusao.evento = (paneId, kind, data) => {
    if (paineisDeEstudo.has(paneId)) { if (kind === 'sessao' && data && data.id) lembrarSessaoDeEstudo(data.id); return; }
    return eventoDoSom(paneId, kind, data);
  };
  somConclusao.iniciar = (paneId, ...resto) => (paineisDeEstudo.has(paneId) ? undefined : iniciarSom(paneId, ...resto));
}
const estudos = estudoModulo.criarEstudos({ pasta: () => app.getPath('userData'), fs, path, log: (...a) => anota(...a) });
handle('estudo:listar', (_e, o) => estudos.listarEstudos(o));
handle('estudo:gravar', (_e, reg) => estudos.gravarEstudo(reg, souRemoto(_e) ? { aceitaSessao: (id) => sessoesDeEstudoVistas.has(String(id)) } : undefined));
ipcMain.handle('estudo:apagar', (_e, o) => estudos.apagarEstudo(o));
handle('cartoes:listar', () => estudos.listarCartoes());
const limiteCartoesDoCelular = estudoModulo.criarLimitePorHora({ max: 300 });
handle('cartoes:guardar', (_e, o) => {
  if (!souRemoto(_e)) return estudos.guardarCartoes(o);
  const pedidos = o && Array.isArray(o.cartoes) ? o.cartoes.length : 0;
  if (!limiteCartoesDoCelular.cabe(pedidos)) return { ok: false, erro: 'Já foram guardados muitos cartões pelo celular na última hora. Tente de novo mais tarde, ou guarde pelo Mac.' };
  const r = estudos.guardarCartoes(o);
  if (r && r.ok) limiteCartoesDoCelular.registrar(r.novos);
  return r;
});
handle('cartoes:responder', (_e, o) => estudos.responderCartao(o));
ipcMain.handle('cartoes:apagar', (_e, o) => estudos.apagarCartao(o));
ipcMain.handle('estudo:salvarNota', (_e, o) => estudoModulo.gravarNota(o, {
  cfg: loadConfig(), home: HOME, fs, path,
  revelar: (arquivo) => { try { shell.showItemInFolder(arquivo); } catch {} },
  log: (...a) => anota(...a),
}));
/* As sessões do Estudar saem da lista lateral: quem tem o id no registro de estudos OU o título abrindo com a marca
   do Estudar. Só as listas da tela passam por aqui; histórico, tempo e reabrir pelo id continuam achando todas. */
function semSessoesDeEstudo(lista) {
  if (!Array.isArray(lista)) return lista;
  let ids = null;
  try { ids = estudos.idsDeSessao(); } catch (e) { anota('estudos: não li o registro para a lista:', e && e.message); }
  return lista.filter(s => !estudoModulo.ehSessaoDeEstudo(s, ids));
}
/* Os canais que já existiam ganham o Estudar POR CIMA (o de antes continua sendo quem responde): o handle novo chama
   o antigo e só filtra ou completa o que sai. */
function estudoPorCima(nome, embrulho) {
  const antes = HANDLERS[nome];
  if (typeof antes !== 'function') return;
  try { if (typeof ipcMain.removeHandler === 'function') ipcMain.removeHandler(nome); handle(nome, embrulho(antes)); }
  catch (e) { anota('estudo: não consegui ligar o Estudar em', nome, e && e.message); }
}
for (const nome of ['sessions:claude', 'sessions:codex', 'sessions:claudeRemoto', 'sessions:cli', 'sessions:acp']) {
  // a resposta sai do mesmo jeito que saía (lista na hora, ou promessa): só passa pelo filtro
  estudoPorCima(nome, (antes) => (...a) => { const r = antes(...a); return r && typeof r.then === 'function' ? r.then(semSessoesDeEstudo) : semSessoesDeEstudo(r); });
}
// fork do Codex feito para o Estudar ({ estudo: true }) some da lista NA HORA (o 1º envio pode falhar e o fork já existe)
estudoPorCima('sessao:fork', (antes) => async (e, dados, ...resto) => {
  const r = await antes(e, dados, ...resto);
  if (dados && dados.estudo === true && r && r.id) {
    const h = estudos.esconderSessao(String(r.id));
    if (!h.ok) { anota('estudos: o fork', r.id, 'não foi escondido da lista:', h.erro); return { ...r, aviso: h.erro }; }
  }
  return r;
});
// o pane parou: deixa de ser "de estudo" (o mesmo pane pode voltar como chat comum)
estudoPorCima('pane:stop', (antes) => async (e, dados, ...resto) => {
  const r = await antes(e, dados, ...resto);
  if (dados && dados.paneId) { paineisDeEstudo.delete(dados.paneId); instrucaoEstudoDoPane.delete(dados.paneId); }
  return r;
});
/* ======================================================================================
   g4-seguranca (21/11/2026) — trava de segurança, caixa de revisão, aprovar de longe e
   "Planejar primeiro". Tudo que este grupo acrescenta no main mora AQUI (mais três linhas
   marcadas com "g4-seguranca" lá em cima: no claudeStart, no pedido de permissão do Claude e no
   do Codex, e uma no pane:send). Nada do que já existia muda de comportamento:
   - a trava só PARA o que casa com a lista de ações perigosas (trava-perigo.js); o resto segue o
     modo do chat (no "sem pedir permissão" continua aprovado sozinho). Chave para desligar em
     Ajustes › Segurança (seguranca.json na pasta de dados, separado do config.json);
   - os avisos de longe (iMessage e Telegram) nascem DESLIGADOS;
   - os canais que fazem o Mac agir (rodar ação de robô, abrir arquivo, mandar teste) são
     ipcMain.handle direto: o celular não alcança. O celular só VÊ a caixa (revisao:listar, sem
     comando nem caminho) e responde o pedido de um chat pelos mesmos pane:approve / pane:plano /
     pane:perguntas que ele já tinha, com a chave e o chat conferidos (longe:responder).
   ====================================================================================== */
const travaPerigo = require('./trava-perigo');
const revisaoMod = require('./revisao');
const avisoIMessage = require('./aviso-imessage');
const avisoTelegram = require('./aviso-telegram');
const aprovarLonge = require('./renderer/aprovar-longe');
const planoPrimeiro = require('./renderer/plano-primeiro');

/* ---------- os ajustes deste grupo (arquivo próprio: não briga com as gravações do config.json) ---------- */
const SEGURANCA_PATH = () => path.join(app.getPath('userData'), 'seguranca.json');
const SEGURANCA_PADRAO = Object.freeze({ trava: true, avisoIMessage: false, iMessageDestino: '', avisoTelegram: false, telegramPonte: '' });
let segurancaMemo = null;
function lerSeguranca() {
  if (segurancaMemo) return segurancaMemo;
  let d = {};
  try { const j = JSON.parse(fs.readFileSync(SEGURANCA_PATH(), 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) d = j; } catch {}
  segurancaMemo = {
    trava: d.trava !== false,
    avisoIMessage: d.avisoIMessage === true,
    iMessageDestino: typeof d.iMessageDestino === 'string' ? d.iMessageDestino.slice(0, 120) : '',
    avisoTelegram: d.avisoTelegram === true,
    telegramPonte: typeof d.telegramPonte === 'string' ? d.telegramPonte.slice(0, 1024) : '',
  };
  return segurancaMemo;
}
function gravarSegurancaG4(novo) {
  const atual = lerSeguranca();
  const n = novo && typeof novo === 'object' ? novo : {};
  const prox = { ...atual };
  if (typeof n.trava === 'boolean') prox.trava = n.trava;
  if (typeof n.avisoIMessage === 'boolean') prox.avisoIMessage = n.avisoIMessage;
  if (typeof n.iMessageDestino === 'string') prox.iMessageDestino = n.iMessageDestino.trim().slice(0, 120);
  if (typeof n.avisoTelegram === 'boolean') prox.avisoTelegram = n.avisoTelegram;
  if (typeof n.telegramPonte === 'string') prox.telegramPonte = n.telegramPonte.trim().slice(0, 1024);
  if (!gravarSeguro(SEGURANCA_PATH(), JSON.stringify(prox, null, 2))) return { ok: false, error: 'Não consegui gravar o ajuste no disco.' };
  segurancaMemo = prox;
  return { ok: true, ...prox };
}
// nasce DESLIGADA: ligada, ela mudaria o "sem pedir permissão" que ele já usa. Liga em Ajustes › Entrada.
const travaLigada = () => !EH_EQUIPE && lerSeguranca().trava === true;   // no time a pessoa pode tudo (ordem dele)

/* ---------- 1. trava de segurança ---------- */
let ultimoAvisoTravaG4 = '';
function motivoDaTravaG4(pedido) {
  if (!travaLigada()) return '';
  return travaPerigo.motivoDaTrava(pedido, { home: HOME, aoAvisar: (a) => {
    if (a === ultimoAvisoTravaG4) return;   // a mesma lista quebrada não enche o log a cada pedido
    ultimoAvisoTravaG4 = a; anota('trava de seguranca:', a);
  } });
}
// o cartão de um pedido travado: o motivo em português, nada de "sempre", Enter não aprova
function marcarTravadoG4(dados, motivo) {
  dados.reason = String(motivo || '');
  dados.trava = true;
  dados.allowAlways = false;
  dados.semEnter = true;
  return dados;
}
/* O Claude no "sem pedir permissão" não pergunta nada: quem segura a ação perigosa é um hook
   PreToolUse que só os chats DESTE Cockpit recebem (--settings, nunca o settings.json global).
   O hook é uma cópia do trava-perigo.js na pasta de dados, rodada pelo próprio Electron como Node
   (não depende de Node instalado). Casou com a lista → devolve "ask" e o Claude manda o pedido
   para o Cockpit (decision_reason_type 'hook'), que mostra o cartão Permitir/Negar.
   O matcher deixa de fora Read, Grep, Glob e afins: só o que pode casar com a lista paga o hook. */
const TRAVA_MATCHER = 'Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__.*';
const aspasShell = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
function comandoDoHookG4() {
  const dir = path.join(app.getPath('userData'), 'travas');
  const alvo = path.join(dir, 'trava-perigo.cjs');
  const fonte = fs.readFileSync(path.join(__dirname, 'trava-perigo.js'), 'utf8');
  let atual = null;
  try { atual = fs.readFileSync(alvo, 'utf8'); } catch {}
  if (atual !== fonte) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(alvo, fonte, { mode: 0o644 }); }
  return 'ELECTRON_RUN_AS_NODE=1 ' + aspasShell(process.execPath) + ' ' + aspasShell(alvo) + ' --hook claude';
}
const hookDaTravaG4 = (cmd) => ({ matcher: TRAVA_MATCHER, hooks: [{ type: 'command', command: cmd, timeout: 10 }] });
function settingsDaTravaClaudeG4() {
  if (!travaLigada() || EH_WIN) return null;
  try {
    const out = path.join(app.getPath('userData'), 'claude-settings-trava.json');
    fs.writeFileSync(out, JSON.stringify({ hooks: { PreToolUse: [hookDaTravaG4(comandoDoHookG4())] } }));
    return out;
  } catch (e) { anota('trava: nao preparei o hook do Claude:', e && e.message); return null; }
}
// Manual/Auto já mandam um --settings (a cópia sem o bypass): o hook entra nele, que o CLI aceita um só
function acrescentarTravaNoSettingsG4(arquivo) {
  if (!travaLigada() || EH_WIN || !arquivo) return;
  try {
    const d = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    const hooks = d.hooks && typeof d.hooks === 'object' && !Array.isArray(d.hooks) ? d.hooks : (d.hooks = {});
    const lista = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : (hooks.PreToolUse = []);
    lista.push(hookDaTravaG4(comandoDoHookG4()));
    fs.writeFileSync(arquivo, JSON.stringify(d));
  } catch (e) { anota('trava: nao acrescentei o hook no settings do chat:', e && e.message); }
}
/* O pedido de permissão do Claude (can_use_tool). Devolve true quando a trava parou o pedido e o
   cartão travado já foi mostrado; false = segue o caminho de sempre (inclusive o aceite automático). */
function cartaoDaTravaClaudeG4(paneId, key, m) {
  if (!travaLigada()) return false;
  const rq = m.request || {};
  const doHook = rq.decision_reason_type === 'hook' && typeof rq.decision_reason === 'string'
    && rq.decision_reason.indexOf(travaPerigo.PREFIXO_MOTIVO) >= 0 ? rq.decision_reason.slice(0, 600) : '';
  /* no "sem pedir permissão" vale só o que o hook parou: o pedido que chega sem ele (o ajudante em
     segundo plano, decisão de 29/09) continua aprovado sozinho, como sempre foi. Nos outros modos o
     pedido já ia virar cartão: a lista só o marca como travado (sem "sempre"). */
  const atual = claudePanes.get(paneId);
  const motivo = doHook || (atual && atual.modo === 'bypass' ? '' : motivoDaTravaG4({ ferramenta: rq.tool_name || '', entrada: rq.input, cwd: claudeCwd.get(paneId) }));
  if (!motivo) return false;
  anota('trava de seguranca parou (claude):', paneId, rq.tool_name || '', motivo);
  const dadosEvento = {
    key, title: 'Claude quer usar: ' + (rq.tool_name || 'ferramenta'),
    detail: claudeToolArg(rq.tool_name, rq.input), reason: '',
    tool: rq.tool_name || '', mudanca: dadosDaEdicao(rq.tool_name, rq.input),
  };
  if (dadosEvento.mudanca && !ehRemoto(claudeCwd.get(paneId))) numerarPedidoDeEdicao(rq.tool_name, rq.input, dadosEvento.mudanca);
  marcarTravadoG4(dadosEvento, motivo);
  if (rq.agent_id) dadosEvento.ajudante = true;
  pendingApprovals.set(key, { kind: 'claude', paneId, ajudante: !!rq.agent_id, processo: claudePanes.get(paneId), reqId: m.request_id, input: rq.input, sugestoes: null, evento: { tipo: 'approval', dados: dadosEvento } });
  emit(paneId, 'approval', dadosEvento);
  return true;
}
// nome da ferramenta MCP no pedido do Codex: o _meta não traz, só a frase "run tool \"x\""
function ferramentaMcpDoCodexG4(params) {
  const m = /run tool "([^"]+)"/.exec(String(params.message || ''));
  return 'mcp__' + String(params.serverName || '') + '__' + (m ? m[1] : '');
}
/* Codex: os pedidos que chegam ao Cockpit (Manual, Auto) — comando e ferramenta MCP. O cartão
   travado não tem "sempre". No "sem pedir permissão" o Codex roda com a política "never" e nada
   chega aqui (ver o relatório: mudar isso mudaria o modo que já existe). */
function motivoTravaCodexG4(meth, params) {
  const p = params || {};
  if (meth === 'item/commandExecution/requestApproval' || meth === 'execCommandApproval')
    return motivoDaTravaG4({ ferramenta: 'shell', entrada: { command: p.command }, cwd: p.cwd });
  if (meth === 'mcpServer/elicitation/request' && p._meta && p._meta.codex_approval_kind === 'mcp_tool_call')
    return motivoDaTravaG4({ ferramenta: ferramentaMcpDoCodexG4(p), entrada: p._meta.tool_params || {} });
  return '';
}
function marcarCartaoCodexG4(meth, dadosEvento, motivo) {
  if (!motivo || !dadosEvento) return;
  anota('trava de seguranca parou (codex):', meth, motivo);
  if (meth === 'mcpServer/elicitation/request') { dadosEvento.message = motivo + '\n\n' + (dadosEvento.message || ''); dadosEvento.trava = true; return; }
  marcarTravadoG4(dadosEvento, motivo);
}
ipcMain.handle('seguranca:ler', (e) => {
  if (souRemoto(e)) return {};
  const s = lerSeguranca();
  return { ...s, lista: travaPerigo.arquivoDaLista(HOME), telegramPasta: avisoTelegram.pastaDaPonte(s, HOME), celular: !!linkDoCelularG4() };
});
ipcMain.handle('seguranca:gravar', (e, novo) => {
  if (souRemoto(e)) return { ok: false };
  return gravarSegurancaG4(novo);
});
/* "Abrir a lista": sem a lista no disco, grava a padrão (a mesma que vale em memória) e abre no
   editor do Mac. Editar à mão vale na hora (a trava relê pela data do arquivo). */
ipcMain.handle('trava:abrirLista', async (e) => {
  if (souRemoto(e)) return { ok: false };
  const arq = travaPerigo.arquivoDaLista(HOME);
  try {
    if (!fs.existsSync(arq)) {
      fs.mkdirSync(path.dirname(arq), { recursive: true });
      fs.writeFileSync(arq, JSON.stringify(travaPerigo.LISTA_PADRAO, null, 2) + '\n', { flag: 'wx' });
    }
    const erro = await shell.openPath(arq);
    return erro ? { ok: false, error: String(erro), arquivo: arq } : { ok: true, arquivo: arq };
  } catch (err) { return { ok: false, error: String((err && err.message) || err).slice(0, 200), arquivo: arq }; }
});
// conferir um comando contra a lista (o "Testar" dos Ajustes): só texto, nada roda
ipcMain.handle('trava:conferir', (e, o) => {
  if (souRemoto(e)) return { motivo: '' };
  const cmd = String((o && o.comando) || '').slice(0, 4000);
  if (!cmd.trim()) return { motivo: '' };
  return { motivo: travaPerigo.motivoDaTrava({ ferramenta: 'Bash', entrada: { command: cmd }, cwd: HOME }, { home: HOME }) || '' };
});

/* ---------- 2. caixa de revisão ----------
   O que os robôs produziram ou onde falharam (revisao.js explica as fontes e as travas). A pasta
   aberta é ~/.cockpit/revisao/ (fixa: robô em Python ou shell sabe onde gravar sem perguntar). */
const PASTA_REVISAO = () => path.join(HOME, '.cockpit', 'revisao');
const revisaoSimulados = [];   // teste: as ações que TERIAM rodado (nada roda de verdade)
function executarRevisao(bin, args, o) {
  if (process.env.COCKPIT_REVISAO_SIMULADO === '1') {
    revisaoSimulados.push({ bin, args: args.slice(), cwd: o.cwd });
    return Promise.resolve({ codigo: 0, stdout: 'simulado: nada rodou', stderr: '' });
  }
  return new Promise((res) => {
    try {
      // execFile: lista de argumentos, sem shell — texto nenhum do item vira comando
      require('child_process').execFile(bin, args, { cwd: o.cwd, env: buildEnv(), timeout: o.timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        res({ codigo: err ? (typeof err.code === 'number' ? err.code : null) : 0, sinal: (err && err.signal) || '', stdout: String(stdout || ''), stderr: String(stderr || ''),
          erro: err && typeof err.code !== 'number' && !err.signal ? String(err.message || err) : '' });
      });
    } catch (e) { res({ codigo: null, stdout: '', stderr: '', erro: String((e && e.message) || e) }); }
  });
}
const caixaRevisao = revisaoMod.criarCaixa({
  fs, path, pasta: PASTA_REVISAO, casa: HOME,
  executar: executarRevisao,
  lerSqlite: null,   // o adaptador do robô do canal da referência fica quieto aqui
  // a mesma trava dos chats: o argv vira o "comando de terminal" que ela já sabe conferir
  motivoDaTrava: (argv, cwd) => motivoDaTravaG4({ ferramenta: 'Bash', entrada: { command: argv }, cwd }),
  // o "Permitir sempre para este robô" mora na pasta de dados, fora da pasta aberta
  arquivoPermitidos: () => path.join(app.getPath('userData'), 'revisao-permitidos.json'),
  lerRotinas: async () => {
    if (process.platform !== 'darwin' || !HANDLERS['rotinas:listar']) return [];
    const r = await HANDLERS['rotinas:listar'](null, {});
    return (r && Array.isArray(r.itens)) ? r.itens : [];
  },
  logDaRotina: () => '',
});
let revisaoVigia = null, revisaoAvisoMudou = null;
function revisaoVigiar() {
  if (revisaoVigia) return;
  try {
    revisaoVigia = fs.watch(PASTA_REVISAO(), { persistent: false }, () => {
      clearTimeout(revisaoAvisoMudou);
      revisaoAvisoMudou = setTimeout(() => { try { enviarATodas('revisao:mudou'); } catch {} }, 800);
    });
    if (revisaoVigia && typeof revisaoVigia.on === 'function') revisaoVigia.on('error', () => {});
  } catch { revisaoVigia = null; }
}
/* o celular só VÊ: sai o comando, o caminho dos arquivos, a pasta e o log */
function revisaoParaCelular(r) {
  if (!r || !Array.isArray(r.itens)) return r;
  return { itens: r.itens.map((it) => ({
    chave: it.chave, fonte: it.fonte, id: it.id, origem: it.origem, titulo: it.titulo, resumo: it.resumo, quando: it.quando, link: it.link,
    arquivos: it.arquivos.map((a) => ({ indice: a.indice, nome: a.nome, imagem: a.imagem, existe: a.existe })),
    acoes: it.acoes.map((a) => ({ indice: a.indice, rotulo: a.rotulo })),
    soVer: true,
  })), defeituosos: (r.defeituosos || []).length ? [{ nome: '', erro: r.defeituosos.length + ' com defeito' }] : [] };
}
let revisaoEmVoo = null;   // tela + celular pedindo juntos: uma leitura só
handle('revisao:listar', async (e) => {
  if (!revisaoEmVoo) {
    revisaoEmVoo = (async () => {
      try { const r = await caixaRevisao.listar(); revisaoVigiar(); return r; }
      catch (err) { return { itens: [], defeituosos: [], error: String((err && err.message) || err).slice(0, 200) }; }
    })().finally(() => { revisaoEmVoo = null; });
  }
  const r = await revisaoEmVoo;
  return souRemoto(e) ? revisaoParaCelular(r) : r;
});
ipcMain.handle('revisao:acao', async (e, o) => {
  if (souRemoto(e)) return { erro: 'Só no Mac.' };
  const p = o && typeof o === 'object' ? o : {};
  try {
    return await caixaRevisao.acao({ chave: String(p.chave || ''), indice: p.indice, texto: typeof p.texto === 'string' ? p.texto : '',
      confirmado: p.confirmado === true, assinatura: p.assinatura, permitirSempre: p.permitirSempre === true });
  } catch (err) { return { erro: String((err && err.message) || err).slice(0, 200) }; }
});
ipcMain.handle('revisao:concluir', async (e, o) => {
  if (souRemoto(e)) return { erro: 'Só no Mac.' };
  const p = o && typeof o === 'object' ? o : {};
  return caixaRevisao.concluir({ chave: String(p.chave || ''), como: p.como });
});
const REVISAO_TETO_IMAGEM = 40 * 1024 * 1024;
function imagemDaRevisao(o, miniatura) {
  const a = caixaRevisao.arquivoDe({ chave: String((o && o.chave) || ''), indice: o && o.indice });
  if (a.erro) return Promise.resolve({ erro: a.erro });
  if (!a.imagem) return Promise.resolve({ erro: 'não é uma imagem' });
  let real;
  try { real = fs.realpathSync(a.caminho); const st = fs.statSync(real); if (!st.isFile() || st.size > REVISAO_TETO_IMAGEM) return Promise.resolve({ erro: 'imagem grande demais ou inválida' }); }
  catch { return Promise.resolve({ erro: 'não achei a imagem' }); }
  const { nativeImage } = require('electron');
  const viraDados = (img) => {
    if (!img || img.isEmpty()) return { erro: 'não consegui ler a imagem' };
    const { width } = img.getSize();
    const teto = miniatura ? 320 : 2400;
    return { dados: (width > teto ? img.resize({ width: teto, quality: 'good' }) : img).toDataURL() };
  };
  if (miniatura && typeof nativeImage.createThumbnailFromPath === 'function') {
    return nativeImage.createThumbnailFromPath(real, { width: 320, height: 320 }).then(viraDados).catch(() => viraDados(nativeImage.createFromPath(real)));
  }
  try { return Promise.resolve(viraDados(nativeImage.createFromPath(real))); } catch { return Promise.resolve({ erro: 'não consegui ler a imagem' }); }
}
ipcMain.handle('revisao:miniatura', (e, o) => (souRemoto(e) ? { erro: 'Só no Mac.' } : imagemDaRevisao(o, true)));
ipcMain.handle('revisao:imagem', (e, o) => (souRemoto(e) ? { erro: 'Só no Mac.' } : imagemDaRevisao(o, false)));
// abrir o arquivo do item: só se existir, pelo mesmo "abrir com cuidado" do resto do app (pergunta antes de abrir o que roda código)
ipcMain.handle('revisao:abrir', async (e, o) => {
  if (souRemoto(e)) return { error: 'Só no Mac.' };
  const a = caixaRevisao.arquivoDe({ chave: String((o && o.chave) || ''), indice: o && o.indice });
  if (a.erro) return { error: a.erro };
  try { const erro = await abrirComCuidado(a.caminho); return erro ? { error: String(erro) } : { ok: true }; }
  catch (err) { return { error: String((err && err.message) || err).slice(0, 200) }; }
});
ipcMain.handle('revisao:link', async (e, o) => {
  if (souRemoto(e)) return { error: 'Só no Mac.' };
  const l = caixaRevisao.linkDe({ chave: String((o && o.chave) || '') });
  if (l.erro) return { error: l.erro };
  try { await abrirLinkExterno(l.link); return { ok: true }; } catch (err) { return { error: String((err && err.message) || err).slice(0, 200) }; }
});
ipcMain.handle('revisao:abrirPasta', async (e) => {
  if (souRemoto(e)) return { error: 'Só no Mac.' };
  try { fs.mkdirSync(PASTA_REVISAO(), { recursive: true }); const erro = await shell.openPath(PASTA_REVISAO()); return erro ? { error: String(erro) } : { ok: true }; }
  catch (err) { return { error: String((err && err.message) || err).slice(0, 200) }; }
});

/* ---------- 3. aprovar de longe ----------
   A tela do Mac manda um retrato pequeno dos chats (longe:retrato: quem espera você, quem
   trabalha, quem ficou pronto). Com ele longe do Mac (janela sem foco, tela bloqueada, Mac
   dormindo ou parado há 3 min), um chat esperando há 2 min vira aviso no iMessage e/ou no
   Telegram, com o link que abre no celular o chat certo e o cartão do pedido (aviso-imessage.js
   tem as regras e o antispam: um aviso por pedido, no máximo 6 por hora). */
const RE_ID_LONGE = /^[A-Za-z0-9_-]{1,80}$/;
const NOME_IA_G4 = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', acp: 'Agente' };
const nomeIAG4 = (e) => NOME_IA_G4[e] || 'IA';
// 'parado' não vira aviso: só dá ao longe:ver o nome e a conversa de um chat que não está esperando nada
function retratoVazioG4() { return { grupos: [{ id: 'espera', itens: [] }, { id: 'ocupado', itens: [] }, { id: 'pronta', itens: [] }, { id: 'parado', itens: [] }], vivos: [] }; }
let retratoLonge = retratoVazioG4();
const linhaG4 = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, n);
function normalizarRetratoG4(r) {
  const out = retratoVazioG4();
  const grupos = r && Array.isArray(r.grupos) ? r.grupos : [];
  for (const g of out.grupos) {
    const veio = grupos.find((x) => x && x.id === g.id);
    for (const it of (veio && Array.isArray(veio.itens) ? veio.itens : []).slice(0, 60)) {
      if (!it || !RE_ID_LONGE.test(String(it.id || ''))) continue;
      const item = { id: String(it.id), engine: linhaG4(it.engine, 20), titulo: linhaG4(it.titulo, 200), sessao: linhaG4(it.sessao, 120), cwd: linhaG4(it.cwd, 1024),
        desde: Number.isFinite(it.desde) ? it.desde : 0, voltaDoPlano: linhaG4(it.voltaDoPlano, 20) };
      if (it.pedido && typeof it.pedido === 'object' && /^[A-Za-z0-9_.:-]{1,200}$/.test(String(it.pedido.key || ''))) {
        item.pedido = { key: String(it.pedido.key), tipo: linhaG4(it.pedido.tipo, 20) || 'permissao', desde: Number.isFinite(it.pedido.desde) ? it.pedido.desde : 0 };
      }
      g.itens.push(item);
    }
  }
  out.vivos = (r && Array.isArray(r.vivos) ? r.vivos : []).map(String).filter((x) => RE_ID_LONGE.test(x)).slice(0, 200);
  return out;
}
ipcMain.handle('longe:retrato', (e, r) => {
  if (souRemoto(e) || (win && e && e.sender && e.sender !== win.webContents)) return { ok: true, ignorado: true };   // só a janela principal
  retratoLonge = normalizarRetratoG4(r);
  olharAvisosLonge();
  return { ok: true };
});
const linkDoCelularG4 = () => (web && /^https?:\/\//.test(String(web.endereco || '')) ? web.endereco : '');
function pedidoGuardadoG4(paneId, key) {
  const a = key ? pendingApprovals.get(key) : null;
  if (!a || a.paneId !== paneId || (/^claude(?:-|$)/.test(a.kind) && !pedidoClaudeAtual(a))) return null;
  return a;
}
function comODoPedidoG4(item) {
  const p = item && item.pedido;
  if (!p) return item;
  const a = pedidoGuardadoG4(item.id, p.key);
  const d = (a && a.evento && a.evento.dados) || {};
  const tipo = d.trava === true ? 'trava' : p.tipo;
  return { ...item, pedido: { ...p, tipo, title: String(d.title || ''), detail: String(d.detail || ''), tool: String(d.tool || ''), reason: String(d.reason || ''), trava: d.trava === true } };
}
function retratoComPedidosG4() {
  return { ...retratoLonge, grupos: retratoLonge.grupos.map((g) => (g.id === 'espera' ? { ...g, itens: g.itens.map(comODoPedidoG4) } : g)) };
}
function enviarIMessageG4(destino, texto) {
  if (process.env.COCKPIT_IMESSAGE_SIMULADO === '1') { anota('iMessage (simulado):', String(texto).slice(0, 200)); return Promise.resolve(); }
  return new Promise((ok, falha) => {
    require('child_process').execFile('/usr/bin/osascript', avisoIMessage.argsOsascript(destino, texto), { timeout: 15000 }, (err, _out, stderr) => {
      if (!err) return ok();
      falha(new Error(avisoIMessage.motivoDaFalha({ stderr: String(stderr || ''), message: err.message })));
    });
  });
}
const pastaTelegramG4 = () => avisoTelegram.pastaDaPonte(lerSeguranca(), HOME);
function enviarTelegramG4(texto) {
  if (process.env.COCKPIT_TELEGRAM_SIMULADO === '1') { anota('Telegram (simulado):', String(texto).slice(0, 200)); return Promise.resolve(); }
  return new Promise((ok, falha) => {
    const pasta = pastaTelegramG4();
    try { avisoTelegram.escreverAviso(pasta, texto); ok(); }
    catch (e) { falha(new Error(avisoTelegram.motivoDaFalha(e, avisoTelegram.estadoDaPonte(pasta)))); }
  });
}
let falhaIMessageEmG4 = 0, falhaTelegramEmG4 = 0;
const AVISOS_LONGE_PATH = () => path.join(app.getPath('userData'), 'avisos-longe.json');
const avisosLonge = avisoIMessage.criarAvisos({
  enviar: enviarIMessageG4,
  enviarTelegram: enviarTelegramG4,
  maquina: 'Mac',
  nomeIA: nomeIAG4,
  registrar: anota,
  lerEstado: () => { try { return JSON.parse(fs.readFileSync(AVISOS_LONGE_PATH(), 'utf8')); } catch { return null; } },
  gravarEstado: (estado) => gravarSeguro(AVISOS_LONGE_PATH(), JSON.stringify(estado)),
  // falhou: um recado discreto na tela (no máximo um a cada 30 min por canal) e uma linha no log
  aoFalhar: (e, canal) => {
    const tg = canal === 'telegram';
    anota((tg ? 'Telegram' : 'iMessage') + ' nao saiu:', e && e.message);
    if (Date.now() - (tg ? falhaTelegramEmG4 : falhaIMessageEmG4) < 30 * 60 * 1000) return;
    if (tg) falhaTelegramEmG4 = Date.now(); else falhaIMessageEmG4 = Date.now();
    const motivo = String((e && e.message) || (tg ? 'a ponte recusou' : 'o Mensagens recusou')).replace(/[.\s]+$/, '');
    const texto = 'Não consegui avisar no ' + (tg ? 'Telegram' : 'iPhone') + ': ' + motivo + '.';
    try { if (janelaViva(win)) win.webContents.send('seguranca:recado', { texto }); } catch {}
  },
});
let presencaG4 = null;
function presencaDoMacG4() {
  if (presencaG4) return presencaG4;
  let pm = null;
  try { pm = require('electron').powerMonitor; } catch { pm = null; }
  if (!pm || typeof pm.on !== 'function') return null;
  presencaG4 = avisoIMessage.criarPresenca(pm, { aoMudar: (m) => { if (m) olharAvisosLonge(); } });
  return presencaG4;
}
function olharAvisosLonge() {
  try {
    const s = lerSeguranca();
    if (!s.avisoIMessage && !s.avisoTelegram) return;
    const focado = todasAsJanelas().some((w) => { try { return w.isFocused() && !w.isMinimized() && w.isVisible(); } catch { return false; } });
    const pres = (appProntoG4() && presencaDoMacG4()) ? presencaG4.estado() : { longe: false, ultimoToque: null };
    avisosLonge.observar(retratoComPedidosG4(), { ligado: s.avisoIMessage && process.platform === 'darwin', focado, longe: pres.longe, ultimoToque: pres.ultimoToque,
      destino: s.iMessageDestino, telegram: s.avisoTelegram, link: linkDoCelularG4() });
  } catch (e) { anota('aviso de longe:', e); }
}
const appProntoG4 = () => { try { return typeof app.isReady === 'function' && app.isReady(); } catch { return false; } };
if (!EH_EQUIPE) app.whenReady().then(() => {
  try { presencaDoMacG4(); } catch {}
  // a espera de 2 min anda com o relógio, não só com mudança na tela
  const t = setInterval(olharAvisosLonge, 20000);
  if (t && t.unref) t.unref();
});
/* "Mandar teste": o destino sai do ajuste gravado, nunca do pedido (ninguém usa este canal para
   mandar mensagem a outra pessoa). Só a janela do Mac. */
ipcMain.handle('imessage:teste', async (e) => {
  if (souRemoto(e)) return { ok: false };
  if (process.platform !== 'darwin') return { ok: false, error: 'O iMessage só existe no Mac.' };
  return avisosLonge.testar({ destino: lerSeguranca().iMessageDestino, link: linkDoCelularG4() });
});
function estadoTelegramG4() {
  const pasta = pastaTelegramG4();
  return { pasta, ...avisoTelegram.estadoDaPonte(pasta), celular: !!linkDoCelularG4() };
}
ipcMain.handle('telegram:estado', (e) => (souRemoto(e) ? {} : estadoTelegramG4()));
ipcMain.handle('telegram:teste', async (e) => {
  if (souRemoto(e)) return { ok: false };
  const st = estadoTelegramG4();
  if (!st.existe && process.env.COCKPIT_TELEGRAM_SIMULADO !== '1') return { ok: false, error: avisoTelegram.motivoDaFalha(null, st), ...st };
  const r = await avisosLonge.testarTelegram({ link: linkDoCelularG4() });
  return { ...r, ...st };
});
/* longe:ver e longe:responder vão ao celular (handle + lista PERMITIDOS do servidor-web.js, com a
   senha e a sessão de sempre). O celular já respondia pedidos pelo pane:approve / pane:plano /
   pane:perguntas; estes dois só deixam ele achar e responder o pedido de um chat que roda NO MAC.
   Nada novo fica alcançável: ver é só leitura; responder passa pelos mesmos handlers, com a chave
   E o chat conferidos aqui (pedidoGuardadoG4). */
function chatNoRetratoG4(paneId) {
  for (const g of retratoLonge.grupos) for (const it of g.itens) if (it.id === paneId) return it;
  return null;
}
function cartaoDoPedidoG4(a, key) {
  const ev = a.evento || {};
  const d = ev.dados || {};
  const base = { key, title: String(d.title || '').slice(0, 300), detail: avisoIMessage.mascararSegredos(String(d.detail || '').slice(0, 4000)),
    tool: String(d.tool || '').slice(0, 120), reason: String(d.reason || '').slice(0, 400), trava: d.trava === true, pode: [] };
  if (ev.tipo === 'approval') return { ...base, tipo: d.trava === true ? 'trava' : 'permissao', pode: ['permitir', 'negar'] };
  if (a.kind === 'claude-plano') {
    const plano = a.input && typeof a.input.plan === 'string' ? a.input.plan.slice(0, 20000) : '';
    return { ...base, tipo: 'plano', plano, pode: ['executar'] };
  }
  if (a.kind === 'claude-perguntas') {
    const qs = (a.input && Array.isArray(a.input.questions) ? a.input.questions : []).slice(0, 6).map((q) => ({
      pergunta: String((q && q.question) || '').slice(0, 400), multipla: !!(q && q.multiSelect),
      opcoes: (q && Array.isArray(q.options) ? q.options : []).slice(0, 8).map((o) => ({ label: String((o && o.label) || '').slice(0, 120), descricao: String((o && o.description) || '').slice(0, 200) })).filter((o) => o.label),
    })).filter((q) => q.pergunta);
    return { ...base, tipo: 'pergunta', perguntas: qs, pode: qs.length && qs.every((q) => q.opcoes.length) ? ['responder'] : [] };
  }
  return { ...base, tipo: 'pergunta', pode: [] };
}
function cartaoDeLongeG4(paneId, it, pedidoDoLink) {
  const doRetrato = it && it.pedido;
  for (const k of [pedidoDoLink, doRetrato && doRetrato.key]) {
    const a = k && pedidoGuardadoG4(paneId, k);
    if (a && a.evento) return cartaoDoPedidoG4(a, k);
  }
  for (const [k, a] of pendingApprovals) {
    if (a && a.paneId === paneId && a.evento && pedidoGuardadoG4(paneId, k)) return cartaoDoPedidoG4(a, k);
  }
  return null;
}
handle('longe:ver', (_e, arg) => {
  const paneId = String((arg && arg.paneId) || '');
  const pedido = typeof (arg && arg.pedido) === 'string' ? arg.pedido.slice(0, 200) : '';
  if (!RE_ID_LONGE.test(paneId)) return { existe: false };
  const it = chatNoRetratoG4(paneId);
  if (!it && !retratoLonge.vivos.includes(paneId)) return { existe: false };
  const x = it || {};
  return { existe: true, paneId, engine: x.engine || '', ia: nomeIAG4(x.engine), titulo: x.titulo || '', sessao: x.sessao || '',
    cwd: x.cwd || '', cartao: cartaoDeLongeG4(paneId, x, pedido) };
});
handle('longe:responder', async (e, arg) => {
  const paneId = String((arg && arg.paneId) || '');
  const key = String((arg && arg.key) || '');
  const acao = String((arg && arg.acao) || '');
  if (!RE_ID_LONGE.test(paneId) || !key) return { ok: false, resolvido: true, error: 'Esse pedido já foi resolvido.' };
  const a = pedidoGuardadoG4(paneId, key);
  if (!a) return { ok: false, resolvido: true, error: 'Esse pedido já foi resolvido.' };
  const tipo = a.evento && a.evento.tipo;
  if (tipo === 'approval' && (acao === 'permitir' || acao === 'negar')) {
    const ok = await HANDLERS['pane:approve'](e, { key, allow: acao === 'permitir', paneId });
    if (ok) emit(paneId, 'pedido-respondido', { key, allow: acao === 'permitir' });   // a tela do Mac tira o cartão
    return ok ? { ok: true } : { ok: false, error: 'A resposta não chegou ao chat. Tente de novo.' };
  }
  if (a.kind === 'claude-plano' && acao === 'executar') {
    const st = claudePanes.get(paneId);
    const daTela = (chatNoRetratoG4(paneId) || {}).voltaDoPlano;
    const modo = planoDaVezG4.get(paneId)
      || (st && st.modo && st.modo !== 'plan' ? st.modo : (daTela && daTela !== 'plan' && CLAUDE_MODE[daTela] ? daTela : 'bypass'));
    const r = await HANDLERS['pane:plano'](e, { key, paneId, aprovar: true, modo });
    if (r && r.ok) { planoDaVezG4.delete(paneId); emit(paneId, 'plano-aprovado', { key, modo }); }
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'A resposta não chegou ao chat.' };
  }
  if (a.kind === 'claude-perguntas' && acao === 'responder') {
    const r = await HANDLERS['pane:perguntas'](e, { key, paneId, answers: arg && arg.respostas });
    if (r && r.ok) emit(paneId, 'pedido-respondido', { key, perguntas: true });
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'A resposta não chegou ao chat.' };
  }
  return { ok: false, error: 'Esse pedido se responde no Mac.' };
});

/* ---------- 4. "Planejar primeiro" ----------
   No Claude, a mensagem marcada (⌥↩ ou a dica "Planejar primeiro?") vai no modo Plano SÓ desta
   vez, sem trocar o modo do chat nem reiniciar o motor: o pedido de controle set_permission_mode
   sai antes da mensagem (o CLI lê o stdin em ordem). Enquanto planeja, o motor fica em 'plan':
   nada é aprovado sozinho. A próxima mensagem sem a marca devolve o modo do chat, se o plano não
   foi aprovado antes (o pane:plano já devolve o modo quando ele aperta Executar). */
const planoDaVezG4 = new Map();   // paneId -> modo do chat antes do plano da vez
function modoDaVezClaudeG4(paneId, planejar) {
  const st = claudePanes.get(paneId);
  if (!st || !st.proc) return;
  let alvo = '';
  if (planejar && st.modo !== 'plan') { planoDaVezG4.set(paneId, st.modo || 'bypass'); st.modo = 'plan'; alvo = 'plan'; }
  else if (!planejar && planoDaVezG4.has(paneId)) {
    const antes = planoDaVezG4.get(paneId); planoDaVezG4.delete(paneId);
    if (st.modo === 'plan') { st.modo = antes; alvo = CLAUDE_MODE[antes] || 'bypassPermissions'; }
  }
  if (!alvo) return;
  const ok = escreverClaude(paneId, { type: 'control_request', request_id: 'g4-modo-' + crypto.randomUUID(), request: { subtype: 'set_permission_mode', mode: alvo } });
  if (!ok && alvo === 'plan') { st.modo = planoDaVezG4.get(paneId) || st.modo; planoDaVezG4.delete(paneId); }
}
/* o plano aprovado fica guardado na pasta do projeto, em `.cockpit/planos/AAAA-MM-DD HHMM <Título>.md`.
   Só no Mac e só em pasta deste Mac. Nunca escreve por cima de outro plano. A pasta .cockpit ganha
   um .gitignore: o plano é anotação, não muda o git do projeto. */
ipcMain.handle('plano:guardar', async (e, o = {}) => {
  if (souRemoto(e)) return { ok: false };
  const op = o && typeof o === 'object' ? o : {};
  const cwd = typeof op.cwd === 'string' ? op.cwd : '';
  const texto = typeof op.texto === 'string' ? op.texto.slice(0, 200000) : '';
  if (!texto.trim() || !cwd || !path.isAbsolute(cwd) || ehRemoto(cwd)) return { ok: false };
  try {
    if (!fs.statSync(cwd).isDirectory()) return { ok: false };
    const raizCockpit = path.join(cwd, '.cockpit');
    const pasta = path.join(raizCockpit, 'planos');
    fs.mkdirSync(pasta, { recursive: true });
    const ignorar = path.join(raizCockpit, '.gitignore');
    if (!fs.existsSync(ignorar)) { try { fs.writeFileSync(ignorar, '# anotações do Cockpit (planos aprovados): fora do git\n*\n'); } catch {} }
    const quando = new Date();
    const nome = planoPrimeiro.nomeLivre(planoPrimeiro.nomeDoArquivo(texto, quando), (n) => fs.existsSync(path.join(pasta, n)));
    const caminho = path.join(pasta, nome);
    fs.writeFileSync(caminho, planoPrimeiro.conteudoDoArquivo({ texto, quando, motor: String(op.motor || '') }), { flag: 'wx' });
    return { ok: true, caminho };
  } catch (err) {
    anota('plano: nao guardei o arquivo:', (err && err.code) || (err && err.message));
    return { ok: false };
  }
});
/* ==================================== fim do g4-seguranca ==================================== */
/* =====================================================================================
   g6-automacao — recursos trazidos da versão para clientes (21/11/2026)
   Só ACRESCENTA: nada do que já existia acima muda de comportamento. Os ganchos de uma linha
   espalhados pelo arquivo (marcados "g6-automacao") chamam as funções daqui.
     1. Rotinas criadas pelo Cockpit (rotinas-cockpit.js + rotina-robo.js) e o painel dos
        funcionários (funcionarios.js). A lista e o disparo de sempre (rotinas:listar e
        rotinas:disparar) ficam como estão; aqui só entram os canais novos.
     2. Modelo reserva (modelo-reserva.js) e o limite de uso lido na nota (quedas.js).
     3. Conectores por aba (conectores-aba.js) e o diagnóstico do conector (mcp-diagnostico.js).
     4. Continuar no Terminal (continuar-terminal.js).
     5. Link cockpit:// e pasta solta no ícone do Dock (link-cockpit.js).
     6. Contas guardadas cifradas no Chaveiro (contas-guardadas.js), só se ele ligar nos Ajustes.
   Regra de segurança: todo canal que executa comando, abre janela/Terminal, mexe no launchd ou
   no Chaveiro entra por ipcMain.handle DIRETO (só o Mac), nunca pelo handle() do Wi-Fi.
   ===================================================================================== */
const g6Mod = (nome) => require('./' + nome);
const g6Erro = (e) => String((e && e.message) || e).slice(0, 200);

/* ---------------------------------------------------------------- 2. modelo reserva */
function g6CadeiaReserva(opts, provedor) {
  try {
    if (!opts || !opts.model || provedor || ehRemoto(opts.cwd)) return '';
    const mr = g6Mod('modelo-reserva');
    const cfgR = loadConfig();
    if (!mr.reservaLigada(cfgR)) return '';
    // no time a reserva vai pelo apelido (sonnet, haiku): o Claude de lá pode não conhecer o nome novo da lista
    return mr.cadeiaClaude(opts.model, EH_EQUIPE ? {} : lerCatalogo(), cfgR).join(',');
  } catch (e) { anota('modelo reserva:', g6Erro(e)); return ''; }
}
function g6AvisarReserva(paneId, m) {
  try {
    if (m.parent_tool_use_id) return;   // agente de dentro não conta
    const mr = g6Mod('modelo-reserva');
    const cat = lerCatalogo();
    emit(paneId, 'reserva', { texto: mr.avisoReserva(mr.nomeCurto(m.fallback_model, cat, 'claude')) });
  } catch (e) { anota('modelo reserva (aviso):', g6Erro(e)); }
}
/* erro de conta (limite, suspensa, login): a tela desenha UM cartão no lugar das três falas em inglês. Aqui só se
   marca o que é MOSTRADO (erro-conta.js); a espera e a troca de conta seguem como estão. GLM, Kimi e cia. têm chave
   própria: não é conta do Claude. */
const g6ArquivoErros = () => path.join(app.getPath('userData'), 'erros-de-conta.json');
let g6Erros = null;   // conversa -> conta que recusou: o histórico do Claude não diz qual era
function g6LerErros() {
  if (g6Erros) return g6Erros;
  try { g6Erros = JSON.parse(fs.readFileSync(g6ArquivoErros(), 'utf8')) || {}; } catch { g6Erros = {}; }
  return g6Erros;
}
function g6Cartao(e, dono, remoto) {
  return { tipo: e.tipo, titulo: e.titulo, ms: e.ms || 0, id: dono.id || '', email: EH_EQUIPE || e.tipo === 'limite' ? '' : dono.email || '',
    // na VPS a conta é a de lá; no time só há o que trocar quando existe outra conta
    trocar: !remoto && (!EH_EQUIPE || contasClaude.todas().length > 1) };
}
function g6ErroDeConta(paneId, texto, st = claudePanes.get(paneId)) {
  try {
    const e = st && !st.provedor && g6Mod('erro-conta').erroDeConta(texto);
    if (!e) return {};
    const remoto = !!(st.opts && ehRemoto(st.opts.cwd));
    const dono = remoto || !st.conta ? {} : { id: st.conta, email: contasClaude.emailDaConta(st.conta) || '' };
    const antes = st.sessionId && g6LerErros()[st.sessionId];
    if (dono.id && st.sessionId && (!antes || antes.id !== dono.id || antes.email !== dono.email)) {
      const t = g6LerErros(); t[st.sessionId] = dono;
      for (const k of Object.keys(t).slice(0, -200)) delete t[k];
      gravarSeguro(g6ArquivoErros(), JSON.stringify(t));
    }
    return { conta: g6Cartao(e, dono, remoto) };
  } catch (err) { anota('cartão de erro de conta:', g6Erro(err)); return {}; }
}
// no histórico: true = a fala era erro de conta e virou cartão (um só, mesmo que o Claude repita); arquivo '' = VPS
function g6FalaDeConta(msgs, d, arquivo) {
  const texto = (d.message.content || []).map(x => (x && x.type === 'text' ? x.text : '')).join('\n');
  const e = g6Mod('erro-conta').erroDeConta(texto, d.timestamp ? new Date(d.timestamp) : undefined);
  if (!e) return false;
  const dono = (arquivo && g6LerErros()[path.basename(arquivo, '.jsonl')]) || {};
  if ((msgs[msgs.length - 1] || {}).role !== 'conta') msgs.push({ role: 'conta', conta: g6Cartao(e, dono, !arquivo), ts: d.timestamp });
  return true;
}
/* quedas.js: a nota vermelha de limite de uso ganha { limite: { ms, quando, texto } }. Quem decide
   esperar e mandar "continue" é a tela (renderer/automacao.js), e só quando a troca de conta
   automática não resolveu. Só limite da CONTA (conversa cheia e afins ficam de fora). */
function g6LimiteNaNota(data) {
  try {
    const lim = g6Mod('quedas').limiteDeConta(data.text);
    return lim ? { ...data, limite: lim } : data;
  } catch { return data; }
}

/* ---------------------------------------------------------------- 3. conectores por aba
   A escolha mora em cfg.conectoresPorPasta = { [pasta da aba]: { desligados: [...] } }. O chat
   pega a escolha da pasta da aba que contém a pasta dele (a chave mais comprida que casa). */
function g6DesligadosDaPasta(cwd) {
  try {
    const mapa = loadConfig().conectoresPorPasta;
    if (!mapa || typeof mapa !== 'object' || typeof cwd !== 'string' || !cwd || ehRemoto(cwd)) return [];
    let melhor = '';
    for (const k of Object.keys(mapa)) if ((cwd === k || cwd.startsWith(k.replace(/\/+$/, '') + '/')) && k.length > melhor.length) melhor = k;
    return melhor ? g6Mod('conectores-aba').desligadosDaChave({ conectoresPorPasta: mapa }, melhor) : [];
  } catch { return []; }
}
function g6NegarConectores(paneId, opts, args, provedor) {
  try {
    if (!opts || provedor || ehRemoto(opts.cwd)) return;
    const ca = g6Mod('conectores-aba');
    const negar = ca.settingsClaude(g6DesligadosDaPasta(opts.cwd || HOME));
    if (!negar) return;
    const i = args.indexOf('--settings');
    if (i >= 0 && typeof args[i + 1] === 'string') {
      // o "sem bypass" já mandou um --settings (arquivo): uma cópia SÓ deste chat leva a negação junto
      const base = JSON.parse(fs.readFileSync(args[i + 1], 'utf8'));
      const arq = path.join(app.getPath('userData'), 'claude-settings-conectores-' + String(paneId).replace(/[^A-Za-z0-9_-]/g, '_') + '.json');
      fs.writeFileSync(arq, JSON.stringify(ca.juntarSettings(base, negar)));
      args[i + 1] = arq;
    } else args.push('--settings', JSON.stringify(negar));
  } catch (e) { anota('conectores da aba (Claude):', g6Erro(e)); }
}
const g6LerTexto = (arq) => { try { return fs.readFileSync(arq, 'utf8'); } catch { return null; } };
function g6CodexConectoresLocais() {
  const pasta = (buildEnv().CODEX_HOME) || path.join(HOME, '.codex');
  return g6Mod('conectores-aba').lerCodexToml(g6LerTexto(path.join(pasta, 'config.toml')) || '');
}
function g6ConectoresNoCodex(params, cwd) {
  try {
    const desl = g6DesligadosDaPasta(cwd);
    if (!desl.length || !params) return;
    const extra = g6Mod('conectores-aba').configCodex(desl, g6CodexConectoresLocais().nomes);
    if (Object.keys(extra).length) params.config = { ...(params.config || {}), ...extra };
  } catch (e) { anota('conectores da aba (Codex):', g6Erro(e)); }
}
let g6ConectoresVistos = null;
const g6ArquivoVistos = () => path.join(app.getPath('userData'), 'conectores-vistos.json');
function g6LerVistos() {
  if (g6ConectoresVistos) return g6ConectoresVistos;
  try { const v = JSON.parse(fs.readFileSync(g6ArquivoVistos(), 'utf8')); g6ConectoresVistos = Array.isArray(v) ? v : []; }
  catch { g6ConectoresVistos = []; }
  return g6ConectoresVistos;
}
function g6AnotarConectoresVistos(_paneId, init) {
  try {
    if (!init || !Array.isArray(init.mcp_servers)) return;
    const r = g6Mod('conectores-aba').registrarVistos(g6LerVistos(), init);
    g6ConectoresVistos = r.lista;
    if (r.mudou) gravarSeguro(g6ArquivoVistos(), JSON.stringify(r.lista));
  } catch (e) { anota('conectores vistos:', g6Erro(e)); }
}
let g6SemearVistos = null;
ipcMain.handle('conectores:lista', async (_e, o = {}) => {
  const op = o && typeof o === 'object' ? o : {};
  const ca = g6Mod('conectores-aba');
  const cwd = typeof op.cwd === 'string' && path.isAbsolute(op.cwd) && !ehRemoto(op.cwd) ? op.cwd : HOME;
  // nenhum chat do Claude abriu ainda: os da conta claude.ai só aparecem pelo `claude mcp list`
  if (!g6LerVistos().some((v) => /^claude\.ai\s/i.test(v.nome))) {
    if (!g6SemearVistos) {
      g6SemearVistos = rodar(CLAUDE_BIN, ['mcp', 'list'], 90000, { cwd: HOME, env: g6EnvDosConectores() }).then((r) => {
        const servidores = g6Mod('mcp-diagnostico').lerClaudeMcpList(r.out + '\n' + r.errout).map((x) => ({ name: x.nome }));
        if (servidores.length) g6AnotarConectoresVistos(null, { mcp_servers: servidores, tools: [] });
      }).catch(() => {}).finally(() => { g6SemearVistos = null; });
    }
    await g6SemearVistos;
  }
  let claudeJson = null, mcpJson = null;
  try { claudeJson = JSON.parse(g6LerTexto(path.join(HOME, '.claude.json')) || 'null'); } catch {}
  try { mcpJson = JSON.parse(g6LerTexto(path.join(cwd, '.mcp.json')) || 'null'); } catch {}
  const chave = typeof op.chave === 'string' ? op.chave : '';
  const desligados = ca.desligadosDaChave(loadConfig(), chave);
  const itens = ca.catalogo({
    vistos: g6LerVistos(),
    claudeLocais: ca.nomesClaudeLocais({ claudeJson, mcpJson, cwd }),
    codex: temBin('codex') ? g6CodexConectoresLocais() : null,
    desligados,
  });
  return { grupos: ca.GRUPOS, itens, desligados };
});
/* Religar os chats do Codex com a escolha nova: o app-server é UM processo para todos os chats
   dele e só lê os conectores ao abrir a conversa. Só com nenhum turno do Codex no meio. */
ipcMain.handle('conectores:religar-codex', async (_e) => {
  if (codex.paneTurn && codex.paneTurn.size) return { error: 'Tem chat do Codex trabalhando. Os do Codex religam quando todos estiverem parados.' };
  for (const a of pendingApprovals.values()) if (a && a.destino === 'local') return { error: 'Tem chat do Codex esperando você responder. Responda antes de religar.' };
  if (!HANDLERS['codex:reiniciar']) return { error: 'Não sei religar o Codex nesta versão.' };
  return HANDLERS['codex:reiniciar'](_e);
});

/* ---------------------------------------------------------------- 3b. diagnóstico do conector
   Abre cada conector de verdade (mcp-diagnostico.js) e diz por que ele não sobe. A tela manda só
   o NOME do motor e do conector: o comando sai da configuração lida aqui, na hora. */
const G6_MOTORES_MCP = ['claude', 'codex', 'gemini'];
let g6CodexMcpCache = { quando: 0, texto: null };
function g6PastaDoDiagnostico(paneId, cwd) {
  const c = (paneId != null && claudeCwd.get(paneId)) || cwd;
  if (typeof c !== 'string' || !path.isAbsolute(c) || ehRemoto(c)) return HOME;
  try { if (fs.statSync(c).isDirectory()) return c; } catch {}
  return HOME;
}
async function g6ConfigsMcp(motor, cwd) {
  const diag = g6Mod('mcp-diagnostico');
  const ambiente = buildEnv();
  if (motor === 'claude') return diag.lerClaude({ HOME, cwd, ler: g6LerTexto, ambiente });
  if (motor === 'gemini') {
    const r = diag.lerGemini({ HOME, cwd, ler: g6LerTexto, ambiente });
    if (!r.achou) r.avisos.push(temBin('gemini') ? 'Nenhum conector configurado no Gemini (~/.gemini/settings.json).' : 'O Gemini não está instalado neste Mac.');
    return r;
  }
  if (motor === 'codex') {
    if (!g6CodexMcpCache.texto || Date.now() - g6CodexMcpCache.quando > 10000) {
      if (!temBin('codex')) return { itens: [], avisos: ['O Codex não está instalado neste Mac.'] };
      const r = await rodar('codex', ['mcp', 'list', '--json'], 30000);
      if (r.err) return { itens: [], avisos: ['O Codex não devolveu a lista de conectores.'] };
      g6CodexMcpCache = { quando: Date.now(), texto: r.out };
    }
    return diag.lerCodexJson(g6CodexMcpCache.texto, ambiente);
  }
  return { itens: [], avisos: [] };
}
// pedido de controle ao Claude aberto no painel; a resposta volta como control_response
const g6ControlePend = new Map();
let g6ControleSeq = 0;
function g6ControleClaude(paneId, request, prazoMs = 15000) {
  return new Promise((resolve, reject) => {
    const id = 'g6diag-' + (++g6ControleSeq) + '-' + Date.now();
    const st = claudePanes.get(paneId);
    // sem processo vivo só recusa (nunca o engine-down falso que o escreverClaude soltaria)
    if (!st || !st.proc || !st.proc.stdin || st.proc.stdin.destroyed || !st.proc.stdin.writable) { reject(new Error('O Claude deste painel não está aberto.')); return; }
    const timer = setTimeout(() => { g6ControlePend.delete(id); reject(new Error('O Claude deste painel não respondeu a tempo.')); }, prazoMs);
    g6ControlePend.set(id, { paneId, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    try { st.proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n'); }
    catch (e) { g6ControlePend.delete(id); clearTimeout(timer); reject(new Error('O Claude deste painel não está aberto.')); }
  });
}
function g6RespostaDeControle(paneId, m) {
  const r = (m && m.response) || {};
  const p = g6ControlePend.get(r.request_id);
  if (!p || p.paneId !== paneId) return false;
  g6ControlePend.delete(r.request_id);
  if (r.subtype === 'error') p.reject(new Error(String(r.error || 'erro do Claude').slice(0, 200)));
  else p.resolve(r.response || {});
  return true;
}
function g6ResumoMcpDoPainel(s) {
  const diag = g6Mod('mcp-diagnostico');
  const lista = s && Array.isArray(s.mcpServers) ? s.mcpServers : [];
  return lista.map((x) => ({ nome: String(x.name || ''), status: String(x.status || ''),
    ferramentas: Array.isArray(x.tools) ? x.tools.length : null, erro: x.error ? diag.mascarar(String(x.error), []).slice(0, 200) : '' }));
}
ipcMain.handle('mcp:diagnostico', async (_e, o = {}) => {
  const diag = g6Mod('mcp-diagnostico');
  const op = o && typeof o === 'object' ? o : {};
  if (typeof op.cwd === 'string' && ehRemoto(op.cwd)) return { error: 'Este chat roda no servidor remoto: os conectores dele se conferem pelo terminal de lá.' };
  const cwd = g6PastaDoDiagnostico(op.paneId, op.cwd);
  const acao = op.acao || 'lista';
  if (acao === 'lista') {
    contasClaude.juntarConectores();
    const motores = await Promise.all(G6_MOTORES_MCP.map(async (m) => {
      try { const r = await g6ConfigsMcp(m, cwd); return { motor: m, itens: r.itens.map(diag.resumoParaTela), avisos: r.avisos || [] }; }
      catch (err) { return { motor: m, itens: [], avisos: ['Não consegui ler a configuração: ' + g6Erro(err).slice(0, 120)] }; }
    }));
    return { pasta: cwd, motores };
  }
  if (acao === 'testar') {
    const motor = String(op.motor || ''), nome = String(op.nome || '');
    if (!G6_MOTORES_MCP.includes(motor)) return { error: 'Motor desconhecido.' };
    const r = await g6ConfigsMcp(motor, cwd);
    const e = r.itens.find((x) => x.nome === nome);
    if (!e) return { motor, nome, estado: 'falha', motivo: 'Este conector não está mais na configuração.', fazer: 'Atualize a lista.' };
    try { return { motor, nome, ...(await diag.testar(e, { ambiente: buildEnv(), cwd })) }; }
    catch (err) { return { motor, nome, estado: 'falha', motivo: 'O teste quebrou: ' + diag.mascarar(g6Erro(err), diag.coletarSegredos(e)).slice(0, 160) }; }
  }
  if (acao === 'cli') {
    const r = await rodar(CLAUDE_BIN, ['mcp', 'list'], 60000, { cwd, env: g6EnvDosConectores() });
    const itens = diag.lerClaudeMcpList(r.out + '\n' + r.errout).map((x) => ({ ...x,
      alvo: /^https?:\/\//i.test(x.alvo) ? diag.urlSegura(x.alvo) : diag.alvoSeguro({ command: '', args: x.alvo.split(/\s+/) }),
      detalhe: diag.mascarar(x.detalhe, []).slice(0, 200) }));
    if (!itens.length && r.err) return { error: r.err.code === 'ETIMEDOUT' ? 'A verificação do Claude passou de 60 s.' : 'O Claude não devolveu a lista dele.' };
    return { itens };
  }
  if (acao === 'painel') {
    if (!claudePanes.get(op.paneId) || ehRemoto(claudeCwd.get(op.paneId))) return { itens: null };
    try { return { itens: g6ResumoMcpDoPainel(await g6ControleClaude(op.paneId, { subtype: 'mcp_status' }, 10000)) }; }
    catch (err) { return { itens: null, error: g6Erro(err).slice(0, 160) }; }
  }
  return { error: 'Ação desconhecida.' };
});
/* Recarregar sem perder a conversa: Codex relê a configuração (um processo para todos); Claude
   religa (mcp_reconnect) só o conector que caiu neste painel. */
ipcMain.handle('mcp:recarregar', async (_e, o = {}) => {
  const diag = g6Mod('mcp-diagnostico');
  const { engine, paneId } = o && typeof o === 'object' ? o : {};
  if (engine === 'codex') {
    if ((codexPaneDest.get(paneId) || 'local') !== 'local') return { error: 'Este chat roda no servidor remoto: reabra o painel para ele ler os conectores de lá.' };
    const c = codexConns.get('local');
    g6CodexMcpCache.quando = 0;
    if (!c || !c.proc) return { ok: true, aviso: 'O Codex não está aberto agora. A próxima conversa já lê a configuração nova.' };
    if (codex.paneTurn && codex.paneTurn.size) return { error: 'Espere os chats do Codex terminarem: os conectores dele são os mesmos para todos os painéis.' };
    try { await codexReq('local', 'config/mcpServer/reload', null, 30000); return { ok: true, aviso: 'O Codex releu os conectores. Vale a partir da próxima mensagem, sem perder a conversa.' }; }
    catch (err) { return { error: 'O Codex não confirmou a recarga: ' + g6Erro(err).slice(0, 160) }; }
  }
  if (engine === 'claude') {
    const st = claudePanes.get(paneId);
    if (!st) return { ok: true, aviso: 'Este painel ainda não abriu o Claude. A próxima mensagem já abre com a configuração nova.' };
    if (ehRemoto(claudeCwd.get(paneId))) return { error: 'Este chat roda no servidor remoto: reabra o painel para ele ler os conectores de lá.' };
    if (st.rodando) return { error: 'Espere o Claude terminar a resposta para religar os conectores.' };
    let antes;
    try { antes = g6ResumoMcpDoPainel(await g6ControleClaude(paneId, { subtype: 'mcp_status' }, 10000)); }
    catch (err) { return { error: g6Erro(err).slice(0, 160) }; }
    const caidos = antes.filter((x) => x.status === 'failed');
    const religados = [], falharam = [];
    for (const x of caidos) {
      try { await g6ControleClaude(paneId, { subtype: 'mcp_reconnect', serverName: x.nome }, 30000); religados.push(x.nome); }
      catch (err) { falharam.push({ nome: x.nome, erro: diag.mascarar(g6Erro(err), []).slice(0, 160) }); }
    }
    let depois = antes;
    if (caidos.length) { try { depois = g6ResumoMcpDoPainel(await g6ControleClaude(paneId, { subtype: 'mcp_status' }, 10000)); } catch {} }
    return { ok: true, religados, falharam, painel: depois,
      aviso: (caidos.length ? 'Religuei ' + religados.length + ' de ' + caidos.length + ' conector(es) que tinham caído neste painel.' : 'Nenhum conector caído neste painel.')
        + ' Conector novo ou removido na configuração só entra quando o painel reabrir.' };
  }
  return { error: 'Esta IA abre os conectores a cada conversa: a próxima já usa a configuração nova.' };
});

/* ---------------------------------------------------------------- 4. Continuar no Terminal
   Abre o Terminal.app na pasta do chat retomando a MESMA conversa (continuar-terminal.js monta a
   linha; o osascript recebe a linha só como ARGUMENTO). A tela para o motor do chat antes. */
const g6TerminalSimulado = () => process.env.COCKPIT_TERMINAL_SIMULADO === '1';
const g6TerminalSimulados = [];
function g6ExtrasDoTerminal(cwd) {
  const ca = g6Mod('conectores-aba');
  const desl = g6DesligadosDaPasta(cwd);
  return ({ engine, modo }) => {
    if (engine === 'claude') {
      const negar = ca.settingsClaude(desl);
      if (modo === 'bypass') return negar ? ['--settings', JSON.stringify(negar)] : [];
      const sf = claudeSettingsSemBypass();
      if (sf && negar) {
        try {
          const arq = path.join(app.getPath('userData'), 'claude-settings-terminal.json');
          fs.writeFileSync(arq, JSON.stringify(ca.juntarSettings(JSON.parse(fs.readFileSync(sf, 'utf8')), negar)));
          return ['--setting-sources', 'project,local', '--settings', arq];
        } catch {}
      }
      if (sf) return ['--setting-sources', 'project,local', '--settings', sf];
      return negar ? ['--settings', JSON.stringify(negar)] : [];
    }
    if (engine === 'codex') {
      const cfgCodex = ca.configCodex(desl, g6CodexConectoresLocais().nomes);
      return Object.entries(cfgCodex).flatMap(([k, v]) => ['-c', k + '=' + (typeof v === 'string' ? JSON.stringify(v) : String(v))]);
    }
    return [];
  };
}
function g6AbrirNoTerminal(linha) {
  const ct = g6Mod('continuar-terminal');
  const args = ct.argsOsascript(linha);
  if (g6TerminalSimulado()) { g6TerminalSimulados.push({ args }); return Promise.resolve(); }
  return new Promise((ok, falha) => {
    require('child_process').execFile('/usr/bin/osascript', args, { timeout: 15000 }, (err, _out, stderr) => {
      if (!err) return ok();
      falha(new Error(ct.motivoDaFalha({ stderr: String(stderr || ''), message: err.message })));
    });
  });
}
ipcMain.handle('terminal:continuar', async (_e, o) => {
  if (process.platform !== 'darwin') return { ok: false, error: 'Continuar no Terminal só existe no Mac.' };
  const p = o && typeof o === 'object' ? o : {};
  if (ehProvedor(p.engine)) return { ok: false, error: 'Chat de IA por chave abre só no Cockpit.' };
  const ct = g6Mod('continuar-terminal');
  const m = ct.montar(p, {
    windows: false, ehRemoto,
    ehPasta: (c) => { try { return fs.statSync(c).isDirectory(); } catch { return false; } },
    extras: g6ExtrasDoTerminal(typeof p.cwd === 'string' ? p.cwd : ''),
  });
  if (m.erro) return { ok: false, error: m.erro };
  // a conversa está aberta em OUTRO chat (do celular ou desta tela): dois escrevendo estragariam o histórico
  if (p.sessaoId) {
    const dono = outroDonoDoFio(String(p.sessaoId), p.paneId);
    if (dono) return { ok: false, error: 'Esta conversa está aberta em outro chat. Pare lá antes de levar ao Terminal.' };
  }
  if (p.engine === 'codex' && p.sessaoId) {
    try { await Promise.race([codexReq('local', 'thread/unsubscribe', { threadId: String(p.sessaoId) }, 3000), new Promise((r) => setTimeout(r, 1500))]); } catch {}
  }
  try { await g6AbrirNoTerminal(m.linha); } catch (e) { return { ok: false, error: g6Erro(e) }; }
  anota('continuar no Terminal:', p.engine, m.pasta);
  return { ok: true, pasta: m.pasta, nota: m.nota, comando: m.argv.join(' ') };
});
/* "Trazer de volta": a conversa ainda está aberta num claude/codex do Terminal? */
ipcMain.handle('terminal:aberto', async (_e, o) => {
  const id = String((o && o.sessaoId) || '');
  if (!id || process.platform !== 'darwin') return { aberto: false };
  return new Promise((ok) => {
    try {
      require('child_process').execFile('/bin/ps', ['-axo', 'pid=,command='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        ok({ aberto: !err && g6Mod('continuar-terminal').aindaNoTerminal(String(out || ''), id) });
      });
    } catch { ok({ aberto: false }); }
  });
});

/* ---------------------------------------------------------------- 5. cockpit:// e pasta no Dock
   cockpit://nova?pasta=…&texto=…&motor=…  abre um chat naquela pasta e ESCREVE o texto (nunca envia).
   cockpit://abrir?pasta=…                 só traz a aba daquela pasta.
   Pasta solta no ícone do Dock = chat novo nela. Tudo é conferido em link-cockpit.js; o que não
   passa vira recado. O menu do Dock (Nova janela) não é tocado. */
const g6FilaDeFora = g6Mod('link-cockpit').criarFila(5);
let g6TelaOuveDeFora = false;
const g6EhPastaLocal = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
function g6TrazerJanela() {
  try {
    if (!janelaViva(win)) return false;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    return true;
  } catch { return false; }
}
function g6LevarParaTela(acao) {
  if (!g6TelaOuveDeFora || !janelaViva(win) || win.webContents.isLoading()) { g6FilaDeFora.guardar(acao); return; }
  g6TrazerJanela();
  win.webContents.send('deFora:acao', acao);
}
function g6ReceberDeFora(r, origem) {
  anota(origem + ':', r.ok ? r.acao + ' em ' + r.pasta + (r.motor ? ' (' + r.motor + ')' : '') + (r.texto ? ' com texto de ' + r.texto.length + ' caracteres' : '') : 'recusado: ' + r.erro);
  g6LevarParaTela(r.ok ? { tipo: r.acao === 'abrir' ? 'abrirPasta' : 'novaEm', pasta: r.pasta, texto: r.texto, motor: r.motor } : { tipo: 'recado', texto: r.erro });
}
app.on('open-url', (ev, url) => {
  try { ev.preventDefault(); } catch {}
  g6ReceberDeFora(g6Mod('link-cockpit').lerLinkCockpit(url, { home: HOME, ehPasta: g6EhPastaLocal, windows: false }), 'link cockpit://');
});
app.on('open-file', (ev, caminho) => {
  try { ev.preventDefault(); } catch {}
  g6ReceberDeFora(g6Mod('link-cockpit').lerArquivoAberto(caminho, { home: HOME, ehPasta: g6EhPastaLocal, windows: false }), 'pasta no Dock');
});
// a tela desta carga avisa que já ouve: o que chegou antes (o link que abriu o app) sai agora
ipcMain.handle('deFora:pronto', (e) => {
  if (!janelaViva(win) || !e || e.sender !== win.webContents) return { ok: false };
  g6TelaOuveDeFora = true;
  for (const a of g6FilaDeFora.tirarTudo()) win.webContents.send('deFora:acao', a);
  return { ok: true };
});
/* O registro de verdade é o Info.plist (build.protocols no package.json). Isto só garante que o
   Cockpit INSTALADO em /Applications é o dono do cockpit://, nunca uma cópia de teste. */
if (!EH_EQUIPE && app && typeof app.whenReady === 'function') {
  try {
    app.whenReady().then(() => {
      try {
        if (!app.isPackaged || typeof app.setAsDefaultProtocolClient !== 'function') return;
        if (!String(app.getPath('exe') || '').startsWith('/Applications/')) return;
        if (!app.isDefaultProtocolClient || !app.isDefaultProtocolClient('cockpit')) app.setAsDefaultProtocolClient('cockpit');
      } catch (e) { anota('protocolo cockpit://:', g6Erro(e)); }
    });
  } catch {}
}

/* ---------------------------------------------------------------- 1. rotinas criadas pelo Cockpit
   "Nova rotina": .plist com.cockpit.rotina.<slug> em ~/Library/LaunchAgents e a pasta
   ~/.cockpit/rotinas/<Nome>/ com o robô. NASCE DESLIGADA: o .plist é gravado e o launchctl
   `disable` impede que ele suba sozinho (nem no próximo login). Só liga se ele marcar "Ligar
   agora" no formulário, ou depois, pelo botão Ligar. COCKPIT_ROTINAS_SIMULADO=1 não toca no launchd. */
const PASTA_ROTINAS_COCKPIT = () => path.join(HOME, '.cockpit', 'rotinas');
const G6_PASTA_AGENTS = () => path.join(HOME, 'Library', 'LaunchAgents');
const g6RotinasSimulado = () => process.env.COCKPIT_ROTINAS_SIMULADO === '1';
const g6RotinasSimuladas = [];
function g6Launchctl(args) {
  if (g6RotinasSimulado()) { g6RotinasSimuladas.push(args.slice()); return Promise.resolve({ err: null, out: '', errout: '' }); }
  return rodar('/bin/launchctl', args, 30000);
}
function g6DepsRotinas() {
  const rc = g6Mod('rotinas-cockpit');
  let PATH = '';
  try { PATH = String(buildEnv().PATH || ''); } catch {}
  const claude = [CLAUDE_FIXO, path.join(HOME, '.local/bin/claude'), CLAUDE_BIN].find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || '';
  const simulado = g6RotinasSimulado();
  return {
    fs, home: HOME, uid: ROT_UID(),
    pastaAgents: G6_PASTA_AGENTS(), pastaRotinas: PASTA_ROTINAS_COCKPIT(), pastaRevisao: path.join(HOME, '.cockpit', 'revisao'),
    runnerFonte: path.join(__dirname, 'rotina-robo.js'),
    node: rc.acharNode({ fs, home: HOME, path: PATH, windows: false }), claude,
    launchctl: g6Launchctl,
    lint: simulado ? null : (f) => rodar('/usr/bin/plutil', ['-lint', f], 15000),
    lixeira: simulado || !shell.trashItem ? null : (c) => shell.trashItem(c),
    windows: false,
  };
}
const g6RotinaMudou = () => { cacheRotinas.quando = 0; };
// criou e o launchd recusou: os arquivos que acabaram de nascer saem (nada fica pela metade)
function g6DesfazerRotina(r) {
  try { fs.unlinkSync(r.plist); } catch {}
  try { if (r.dir && r.dir.startsWith(PASTA_ROTINAS_COCKPIT() + '/')) fs.rmSync(r.dir, { recursive: true, force: true }); } catch {}
}
const g6ErroLaunchctl = (r, padrao) => { const s = (String((r && r.out) || '') + ' ' + String((r && r.errout) || '')).trim(); return s ? s.slice(0, 160) : padrao; };
ipcMain.handle('rotinas:criar', async (_e, pedido) => {
  if (process.platform !== 'darwin') return { error: 'As rotinas do launchd só existem no Mac.' };
  const rc = g6Mod('rotinas-cockpit');
  try {
    const deps = g6DepsRotinas();
    // carregar:false = o criar() só grava os arquivos; ligar ou não é decidido aqui
    const r = await rc.criar(pedido, { ...deps, carregar: false });
    if (!r || !r.ok) return r;
    const alvo = 'gui/' + deps.uid + '/' + r.label;
    const ligarAgora = !!(pedido && pedido.ligar === true);
    if (ligarAgora) {
      try { await deps.launchctl(['enable', alvo]); } catch {}
      const b = await deps.launchctl(['bootstrap', 'gui/' + deps.uid, r.plist]);
      if (b && b.err) { g6DesfazerRotina(r); return { error: 'O launchd não aceitou a rotina: ' + g6ErroLaunchctl(b, 'sem detalhe') }; }
    } else {
      const d = await deps.launchctl(['disable', alvo]);
      if (d && d.err) {
        // sem o disable ela subiria sozinha no próximo login: desfaz em vez de deixar ligada
        g6DesfazerRotina(r);
        return { error: 'Não consegui deixar a rotina desligada (o launchd recusou): nada foi criado.' };
      }
    }
    anota('rotina criada:', r.label, '(' + r.quando + ')', ligarAgora ? 'ligada' : 'desligada');
    g6RotinaMudou();
    return { ...r, ligada: ligarAgora };
  } catch (e) { return { error: g6Erro(e) }; }
});
ipcMain.handle('rotinas:apagar', async (_e, o) => {
  if (process.platform !== 'darwin') return { error: 'As rotinas do launchd só existem no Mac.' };
  const label = String((o && o.nome) || '');
  try {
    const r = await g6Mod('rotinas-cockpit').apagar(label, g6DepsRotinas());
    if (r && r.ok) { anota('rotina apagada:', label); g6RotinaMudou(); }
    return r;
  } catch (e) { return { error: g6Erro(e) }; }
});
// o que o formulário precisa: pasta de partida, modelos, o modelo pronto e as pastas protegidas
ipcMain.handle('rotinas:modelos', async () => {
  const rc = g6Mod('rotinas-cockpit');
  const deps = g6DepsRotinas();
  return { pastaPadrao: HOME, modelos: rc.MODELOS, resumoDaManha: rc.modeloResumoDaManha({ home: HOME, logCockpit: LOG(), windows: false }),
    temNode: !!deps.node, node: deps.node || '', pastasProtegidas: rc.pastasProtegidas(HOME, false) };
});
/* A lista das rotinas que o Cockpit criou (o registro em ~/.cockpit/rotinas) com o último
   resultado. Só leitura, mas leva caminhos: fica no Mac (o celular recebe vazio pelo web.js). */
ipcMain.handle('rotinas:doCockpit', async () => {
  const rc = g6Mod('rotinas-cockpit');
  const out = [];
  let reg;
  try { reg = rc.lerRegistro({ fs, pastaRotinas: PASTA_ROTINAS_COCKPIT() }); } catch { reg = new Map(); }
  for (const [label, r] of reg) {
    let ultimo = null;
    try {
      const pasta = path.join(r.dir, 'Resultados');
      const nomes = fs.readdirSync(pasta).filter((n) => /\.md$/.test(n)).sort();
      const n = nomes[nomes.length - 1];
      if (n) {
        const f = path.join(pasta, n);
        const txt = fs.readFileSync(f, 'utf8');
        ultimo = { quando: new Date(fs.statSync(f).mtimeMs).toISOString(), ok: !/^Não terminou:/m.test(txt.split('\n').slice(0, 4).join('\n')),
          texto: txt.split('\n').slice(2).join('\n').split('\n---\n')[0].trim().slice(0, 600), arquivo: f };
      }
    } catch {}
    out.push({ label, nome: r.nome, quando: r.gatilho ? rc.descreverGatilho(r.gatilho, (c) => String(c).replace(HOME, '~')) : '', modelo: r.modelo, pasta: r.pasta, dir: r.dir, ultimo });
  }
  return { itens: out };
});
// a rotina da lista do launchd (lida pelo rotinas:listar de sempre), só as DELE e da pasta dele
async function g6RotinaDoLaunchd(nome) {
  const label = String(nome || '');
  if (!ROT_LABEL_OK.test(label)) return { erro: 'nome de rotina inválido' };
  if (!cacheRotinas.itens.length || Date.now() - cacheRotinas.quando > 15000) { try { await HANDLERS['rotinas:listar'](null); } catch {} }
  const t = cacheRotinas.itens.find((x) => x.nome === label);
  if (!t) return { erro: 'não achei essa rotina: atualize a lista e tente de novo' };
  return { t, label };
}
/* Ligar/desligar: desligar NÃO apaga nada (disable + bootout); ligar é enable + bootstrap. Só
   rotina DELE, com o .plist direto na pasta LaunchAgents dele, fora da lista-negra. */
ipcMain.handle('rotinas:ligar', async (_e, { nome, ligar } = {}) => {
  if (process.platform !== 'darwin') return { error: 'As rotinas do launchd só existem no Mac.' };
  if (typeof ligar !== 'boolean') return { error: 'pedido inválido (ligar ou desligar?)' };
  const a = await g6RotinaDoLaunchd(nome);
  if (a.erro) return { error: a.erro };
  const { t, label } = a;
  if (ROT_NAO_DISPARAR.some((re) => re.test(label))) return { error: 'esta rotina não pode ser ligada nem desligada daqui: ela segura algo que está em uso agora' };
  const pasta = G6_PASTA_AGENTS() + '/';
  const arq = String(t.caminho || '');
  if (!t.dele || !arq.startsWith(pasta) || arq.slice(pasta.length).includes('/') || !arq.endsWith('.plist')) {
    return { error: 'só as suas rotinas (as da sua pasta LaunchAgents) podem ser ligadas ou desligadas daqui' };
  }
  const alvo = 'gui/' + ROT_UID() + '/' + label;
  try {
    if (ligar) {
      const rc = g6Mod('rotinas-cockpit');
      // a "ao ligar o Mac" do Cockpit: o bootstrap dispara o RunAtLoad na hora; o robô pula essa vez
      if (rc.ehDoCockpit(label)) { try { rc.adiarAoReligar(label, { fs, pastaRotinas: PASTA_ROTINAS_COCKPIT() }); } catch {} }
      const r1 = await g6Launchctl(['enable', alvo]);
      if (r1.err) return { error: g6ErroLaunchctl(r1, 'o launchd não confirmou que ligou') };
      const r2 = await g6Launchctl(['bootstrap', 'gui/' + ROT_UID(), arq]);
      if (r2.err) {
        const r3 = await g6Launchctl(['print', alvo]);   // já estava carregada: o bootstrap reclama, mas ela está de pé
        if (r3.err) return { error: g6ErroLaunchctl(r2, 'o launchd não confirmou que ligou') };
      }
    } else {
      const r1 = await g6Launchctl(['disable', alvo]);
      if (r1.err) return { error: g6ErroLaunchctl(r1, 'o launchd não confirmou que desligou') };
      const r2 = await g6Launchctl(['bootout', alvo]);
      const saida = String(r2.out || '') + ' ' + String(r2.errout || '');
      if (r2.err && !/No such process|not find|Could not find|not loaded|Boot-out failed: 3|Input\/output error/i.test(saida)) return { error: g6ErroLaunchctl(r2, 'o launchd não confirmou que desligou') };
    }
    g6RotinaMudou();
    anota('rotina', ligar ? 'ligada:' : 'desligada:', label);
    return { ok: true };
  } catch (e) { return { error: g6Erro(e) }; }
});
// as últimas linhas do log (o fim do arquivo, até 32 KB) que o .plist declara
function g6FimDoArquivo(f, bytes = 32768, linhas = 80) {
  const st = fs.statSync(f);
  if (st.isDirectory()) throw Object.assign(new Error('é uma pasta'), { code: 'EISDIR' });
  const ini = Math.max(0, st.size - bytes);
  const fd = fs.openSync(f, 'r');
  try {
    const buf = Buffer.alloc(st.size - ini);
    fs.readSync(fd, buf, 0, buf.length, ini);
    let txt = buf.toString('utf8').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n').replace(/\r/g, '');
    if (ini > 0) txt = txt.slice(txt.indexOf('\n') + 1);
    const ls = txt.split('\n');
    if (ls.length && ls[ls.length - 1] === '') ls.pop();
    return { texto: ls.slice(-linhas).join('\n'), tamanho: st.size, quando: new Date(st.mtimeMs).toISOString(), cortado: ini > 0 || ls.length > linhas };
  } finally { try { fs.closeSync(fd); } catch {} }
}
ipcMain.handle('rotinas:log', async (_e, { nome } = {}) => {
  const a = await g6RotinaDoLaunchd(nome);
  if (a.erro) return { error: a.erro };
  if (!a.t.caminho) return { arquivos: [], error: 'esta rotina não tem .plist na pasta dela' };
  let p = null;
  try { const r = await rodar('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', a.t.caminho], 15000); p = JSON.parse(r.out); } catch {}
  const logs = [...new Set([p && p.StandardOutPath, p && p.StandardErrorPath].filter((x) => typeof x === 'string' && x.startsWith('/')))];
  if (!logs.length) return { arquivos: [], error: 'esta rotina não grava log (o .plist não tem StandardOutPath nem StandardErrorPath)' };
  return { arquivos: logs.slice(0, 2).map((f) => {
    try { return { caminho: f, ...g6FimDoArquivo(f) }; } catch (e) {
      const c = e && e.code;
      return { caminho: f, erro: c === 'ENOENT' ? 'o arquivo ainda não existe (ela nunca escreveu nada)' : (c === 'EACCES' || c === 'EPERM') ? 'sem permissão para ler este arquivo' : 'não consegui ler este arquivo' };
    }
  }) };
});
ipcMain.handle('rotinas:finder', async (_e, { nome } = {}) => {
  const a = await g6RotinaDoLaunchd(nome);
  if (a.erro) return { error: a.erro };
  const alvo = [a.t.caminho].find((f) => typeof f === 'string' && f.startsWith('/') && fs.existsSync(f));
  if (!alvo) return { error: 'o arquivo desta rotina não está mais no disco' };
  try { shell.showItemInFolder(alvo); return { ok: true }; } catch (e) { return { error: g6Erro(e) }; }
});
// a pasta da rotina criada pelo Cockpit (Resultados, saida.log, rotina.json)
ipcMain.handle('rotinas:abrirPasta', async (_e, { nome } = {}) => {
  const rc = g6Mod('rotinas-cockpit');
  const reg = rc.lerRegistro({ fs, pastaRotinas: PASTA_ROTINAS_COCKPIT() }).get(String(nome || ''));
  if (!reg || !reg.dir) return { error: 'não achei a pasta desta rotina' };
  try { const erro = await shell.openPath(reg.dir); return erro ? { error: String(erro) } : { ok: true }; } catch (e) { return { error: g6Erro(e) }; }
});
ipcMain.handle('rotinas:itensDeInicio', async () => {
  if (process.platform !== 'darwin') return { error: 'Só existe no Mac.' };
  try { await abrirLinkExterno('x-apple.systempreferences:com.apple.LoginItems-Settings.extension'); return { ok: true }; }
  catch (e) { return { error: g6Erro(e) }; }
});

/* ---------------------------------------------------------------- 1b. funcionários
   Agentes que contam ao Cockpit o que fizeram pelo contrato <marca>-funcionario/1 (a ficha em
   ~/.cockpit/funcionarios/<Nome>.json). listar e resolvi vão também ao celular (sem caminho);
   abrir e link mandam ESTE Mac abrir alguma coisa: ipcMain direto. */
let g6Funcionarios = null;
const g6Fun = () => (g6Funcionarios || (g6Funcionarios = g6Mod('funcionarios').criar({ fs, path, home: HOME })));
handle('funcionarios:listar', async () => {
  try { return await g6Fun().listar(); } catch (e) { return { itens: [], error: g6Erro(e) }; }
});
handle('funcionarios:resolvi', async (_e, o) => {
  const p = o && typeof o === 'object' ? o : {};
  try { return await g6Fun().resolver({ nome: p.nome, id: p.id }); } catch (e) { return { erro: g6Erro(e) }; }
});
{
  // o celular recebe a lista SEM caminho nenhum (o Wi-Fi serve o HANDLERS; a janela do Mac usa o ipcMain)
  const listarNoMac = HANDLERS['funcionarios:listar'];
  HANDLERS['funcionarios:listar'] = async (e, o) => {
    const r = await listarNoMac(e, o);
    if (!r || !Array.isArray(r.itens)) return r;
    return { itens: r.itens.map((f) => ({ ...f, pendentes: (f.pendentes || []).map(({ caminho, ...resto }) => resto) })), ...(r.error ? { error: r.error } : {}) };
  };
}
async function g6AbrirNoMac(p) {
  const { decidirAbertura, ehOfficeAntigoOuMacro } = g6Mod('abrir-seguro');
  const s = String(p || '');
  if (!s || !path.isAbsolute(s)) return { error: 'Caminho inválido.' };
  let real, st;
  try { real = fs.realpathSync(s); st = fs.statSync(real); } catch { return { error: 'Não achei este arquivo no Mac.' }; }
  const pasta = st.isDirectory();
  let pacote = false;
  if (pasta) { try { pacote = fs.existsSync(path.join(real, 'Contents', 'MacOS')) || fs.existsSync(path.join(real, 'Contents', 'Info.plist')); } catch { pacote = true; } }
  const executavel = !pasta && !!((st.mode || 0) & 0o111);
  // programa, script e atalho nunca rodam: só aparecem selecionados na pasta
  if (decidirAbertura(real, { pasta, pacote, executavel }) === 'revelar') {
    try { shell.showItemInFolder(s); } catch (e) { return { error: g6Erro(e) }; }
    return { ok: true, revelado: true, ...(!pasta && ehOfficeAntigoOuMacro(real) ? { office: true } : {}) };
  }
  try { const erro = await shell.openPath(real); return erro ? { error: String(erro) } : { ok: true }; } catch (e) { return { error: g6Erro(e) }; }
}
ipcMain.handle('funcionarios:abrir', async (_e, o) => {
  const p = o && typeof o === 'object' ? o : {};
  const a = await g6Fun().alvo({ nome: p.nome, id: p.id, como: p.como });
  if (a.erro) return { error: a.erro };
  if (a.revelar) { try { shell.showItemInFolder(a.caminho); return { ok: true, revelado: true }; } catch (e) { return { error: g6Erro(e) }; } }
  return g6AbrirNoMac(a.caminho);
});
ipcMain.handle('funcionarios:link', async (_e, o) => {
  const p = o && typeof o === 'object' ? o : {};
  const l = await g6Fun().link({ nome: p.nome, id: p.id });
  if (l.erro) return { error: l.erro };
  try { await abrirLinkExterno(l.url); return { ok: true }; } catch (e) { return { error: g6Erro(e) }; }
});

/* ---------------------------------------------------------------- 6. contas guardadas cifradas
   OPÇÃO que ele liga nos Ajustes (cfg.contasCifradas === true). Desligada, os canais de sempre
   (contas:listar/salvar/trocar/esquecer) respondem exatamente como antes: o embrulho só passa
   adiante. Ligada, as cópias vão cifradas pelo Chaveiro do Mac (safeStorage); uma cópia antiga
   em texto puro só é convertida quando ele usar a lista com a opção ligada, e só é apagada
   depois de a versão cifrada ler de volta igual (contas-guardadas.js). Nada migra sozinho. */
let g6Cofre = null;
function g6CofreContas() {
  if (g6Cofre) return g6Cofre;
  let safeStorage = null;
  try { safeStorage = require('electron').safeStorage || null; } catch {}
  g6Cofre = g6Mod('contas-guardadas').criarContasGuardadas({ pasta: PASTA_CONTAS, safeStorage, valida: credencialValida, log: (c, d) => anota(c, d) });
  return g6Cofre;
}
const g6CifraLigada = () => { try { return loadConfig().contasCifradas === true; } catch { return false; } };
function g6Embrulhar(nome, novo) {
  const original = HANDLERS[nome];
  if (typeof original !== 'function') return;
  const f = async (e, a) => (g6CifraLigada() && process.platform === 'darwin' ? novo(e, a || {}, original) : original(e, a));
  HANDLERS[nome] = f;
  try { if (typeof ipcMain.removeHandler === 'function') { ipcMain.removeHandler(nome); ipcMain.handle(nome, f); } } catch (err) { anota('contas cifradas:', g6Erro(err)); }
}
g6Embrulhar('contas:listar', (_e, engine) => {
  if (souRemoto(_e) || contaSemArquivo(engine)) return [];
  const atualTxt = lerCredencial(engine);
  try { return g6CofreContas().listar(engine).map((c) => ({ apelido: c.apelido, atual: atualTxt !== null && c.texto === atualTxt })).sort((a, b) => a.apelido.localeCompare(b.apelido)); }
  catch { return []; }
});
g6Embrulhar('contas:salvar', (_e, { engine, apelido } = {}) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const motivo = contaSemArquivo(engine);
  if (motivo) return { error: motivo };
  const txt = lerCredencial(engine);
  if (!txt || !credencialValida(txt)) return { error: 'Não achei uma conta logada para guardar.' };
  const nome = String(apelido || '').trim().slice(0, 40);
  if (!nome) return { error: 'Dê um apelido para esta conta.' };
  try { g6CofreContas().gravar(engine, nome, txt); return { ok: true }; } catch (e) { return { error: g6Erro(e) }; }
});
g6Embrulhar('contas:trocar', (_e, { engine, apelido } = {}) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const motivo = contaSemArquivo(engine);
  if (motivo) return { error: motivo };
  const destino = arqCred(engine);
  if (!destino) return { error: 'Não sei onde fica a credencial deste motor.' };
  try {
    const cofre = g6CofreContas();
    if (!cofre.existe(engine, String(apelido || ''))) return { error: 'Essa conta não está mais guardada.' };
    const txt = cofre.ler(engine, String(apelido || ''));
    if (txt === null) return { error: 'Não consegui abrir a cópia guardada desta conta (o Chaveiro do Mac não liberou). Nada foi trocado.' };
    if (!credencialValida(txt)) return { error: 'O arquivo desta conta está corrompido — não vou trocar.' };
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    const tmp = destino + '.tmp';
    fs.writeFileSync(tmp, txt, { mode: 0o600 });
    try { fs.renameSync(tmp, destino); } catch (e) { try { fs.unlinkSync(tmp); } catch {} return { error: 'Não consegui trocar a credencial agora (' + String((e && e.code) || e) + '). Tente de novo.' }; }
    let aplicado = null;
    try { aplicado = fs.readFileSync(destino, 'utf8'); } catch {}
    if (aplicado !== txt) return { error: 'Não consegui confirmar a troca: a credencial ativa mudou durante a operação. Tente de novo.' };
    esquecerUso(engine);
    return { ok: true };
  } catch (e) { return { error: g6Erro(e) }; }
});
g6Embrulhar('contas:esquecer', (_e, { engine, apelido } = {}) => {
  if (souRemoto(_e)) return SO_NO_MAC;
  const motivo = contaSemArquivo(engine);
  if (motivo) return { error: motivo };
  try { g6CofreContas().esquecer(engine, String(apelido || '')); return { ok: true }; } catch (e) { return { error: g6Erro(e) }; }
});
// o Ajuste mostra se o Chaveiro está disponível para cifrar (só leitura, sem segredo)
ipcMain.handle('contas:cifraDisponivel', () => { try { return { ok: g6CofreContas().cifraDisponivel() }; } catch { return { ok: false }; } });
/* ===================== fim do g6-automacao ===================== */
