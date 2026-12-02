'use strict';
/* ======================= leva 11 (1): "Ver como ficou" (15/10) =======================
   Quem usa vê o RESULTADO como imagem e comenta em cima, sem ler código. Este arquivo tira o
   print de uma página LOCAL em duas larguras: computador (1440) e celular (390, com cara de
   iPhone), a página inteira (até um teto de altura).

   O que pode virar print (enderecoCapturavel):
     - arquivo .html/.htm DENTRO da pasta do chat (o caminho real, sem atalho que escape dela);
     - http(s)://localhost, 127.0.0.1 ou [::1], em qualquer porta (o site que ele está fazendo).
   Endereço de fora (google.com, o site publicado) NÃO: esse abre no navegador interno normal,
   sem print automático.

   A janela do print é trancada como a do navegador interno, e mais um pouco:
     - escondida (nunca aparece na tela), partição própria SEM disco ('print-pagina');
     - sem preload nenhum, sem Node, sandbox e contextIsolation: o window.api não existe nela;
     - não navega para fora do que pode (link, redirecionamento), não abre janela, não baixa,
       e toda permissão (câmera, microfone, notificação…) é negada;
     - arquivo file:// que a página pede de FORA da pasta do chat não carrega.
   O tamanho (largura de celular, página inteira) é feito pelo protocolo de depuração do próprio
   Chromium (o mesmo que o Playwright usa): a janela não muda de tamanho e "100vh" continua
   sendo uma tela.

   Sem require('electron'): o main injeta BrowserWindow e nativeImage (o teste usa os de mentira). */

const pathPadrao = require('path');
const fsPadrao = require('fs');
const { pathToFileURL, fileURLToPath } = require('url');
/* g5-tela — o original pega esta regra do abrir-seguro.js, que este app não tem. Aqui a
   mesma regra, só do lado do Mac: \\servidor, //servidor e file:// são caminho de REDE (o realpath
   abaixo já mandaria o Mac falar com o servidor). */
const ehCaminhoDeRede = (c) => { const s = String(c == null ? '' : c).trim().replace(/^"+/, ''); return /^(\\\\|\/\/|file:)/i.test(s); };

const TAMANHOS = Object.freeze({
  computador: { largura: 1440, altura: 900, escala: 1, celular: false, teto: 12000 },
  celular: { largura: 390, altura: 844, escala: 2, celular: true, teto: 8000 },
});
const HOSTS_LOCAIS = new Set(['localhost', '127.0.0.1', '[::1]']);
const AGENTE_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const AGENTE_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const PARTICAO = 'print-pagina';   // sem "persist:": nada da página fica no disco
const MAX_ENDERECO = 4096;
const GUARDAR_DIAS = 7;

const dentroDe = (pasta, alvo, path) => {
  const rel = path.relative(pasta, alvo);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/* http(s) local? Devolve a URL normalizada ou ''. */
function urlLocal(valor) {
  let u;
  try { u = new URL(valor); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  return HOSTS_LOCAIS.has(u.hostname.toLowerCase()) ? u.href : '';
}

/* O que a tela (ou o celular) pede pode virar print? valor: URL local, file:// ou caminho
   (absoluto, ~/…, ou relativo à pasta do chat). Devolve
   { ok: true, url, tipo: 'local'|'arquivo', arquivo? } ou { ok: false, motivo, externo? }. */
function enderecoCapturavel(valor, pastaDoChat, dep = {}) {
  const fs = dep.fs || fsPadrao, path = dep.path || pathPadrao, home = dep.home || '';
  const s = typeof valor === 'string' ? valor.trim() : '';
  if (!s || s.length > MAX_ENDERECO || /[\u0000-\u001f\u007f]/.test(s)) return { ok: false, motivo: 'Endereço vazio ou inválido.' };
  if (/^https?:\/\//i.test(s)) {
    const url = urlLocal(s);
    if (url) return { ok: true, url, tipo: 'local' };
    return { ok: false, externo: true, motivo: 'Só tiro print de página deste Mac (localhost ou arquivo da pasta do chat). Site de fora abre no navegador.' };
  }
  let caminho;
  if (/^file:/i.test(s)) { try { caminho = fileURLToPath(s); } catch { return { ok: false, motivo: 'Endereço de arquivo inválido.' }; } }
  /* Windows: "C:\\pasta\\pagina.html" começa com "C:" e parecia um endereço "c:" de outro tipo — o
     caminho absoluto do Windows era recusado. Letra de disco + barra é caminho, não esquema. */
  else if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !(path.sep === '\\' && /^[a-z]:[\\/]/i.test(s))) return { ok: false, motivo: 'Esse tipo de endereço não vira print.' };
  else if ((s.startsWith('~/') || (path.sep === '\\' && s.startsWith('~\\'))) && home) caminho = path.join(home, s.slice(2));
  else caminho = s;
  const pasta = typeof pastaDoChat === 'string' && path.isAbsolute(pastaDoChat) ? pastaDoChat : '';
  if (!pasta) return { ok: false, motivo: 'Este chat não tem uma pasta deste Mac.' };
  if (!path.isAbsolute(caminho)) caminho = path.resolve(pasta, caminho);
  // \\servidor\x.html (ou file://servidor/x.html, que o fileURLToPath vira UNC no Windows): o realpath abaixo já falaria com o servidor
  if (ehCaminhoDeRede(caminho) || ehCaminhoDeRede(pasta)) return { ok: false, motivo: 'Caminho de rede: o Cockpit não abre daqui.' };
  if (!/\.html?$/i.test(caminho)) return { ok: false, motivo: 'Só página .html vira print.' };
  let real, pastaReal;
  try { real = fs.realpathSync(caminho); pastaReal = fs.realpathSync(pasta); } catch { return { ok: false, motivo: 'Não achei a página: ' + caminho }; }
  if (!dentroDe(pastaReal, real, path)) return { ok: false, motivo: 'Essa página está fora da pasta do chat.' };
  try { if (!fs.statSync(real).isFile()) return { ok: false, motivo: 'Isso não é um arquivo.' }; } catch { return { ok: false, motivo: 'Não achei a página: ' + caminho }; }
  return { ok: true, url: pathToFileURL(real).href, tipo: 'arquivo', arquivo: real, pasta: pastaReal };
}

/* A janela do print pode ir para este endereço? (link clicado, redirecionamento, sub-recurso
   file://). Página local: só local. Página de arquivo: arquivo da mesma pasta (e localhost).
   Auditoria leva 11: o caminho do sub-recurso é o REAL (realpath), como o da página: um atalho
   dentro da pasta ("site/docs" → ~/.ssh) num <iframe> mostraria no print um arquivo de fora.
   Sub-recurso que não existe não carrega mesmo: recusar não muda nada. */
function podeIr(url, alvo, path = pathPadrao, fs = fsPadrao) {
  if (urlLocal(url)) return true;
  if (!alvo || alvo.tipo !== 'arquivo') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'file:') return false;
    const c = fs.realpathSync(path.resolve(fileURLToPath(u)));
    return c === alvo.arquivo || dentroDe(alvo.pasta, c, path);
  } catch { return false; }
}

/* Antes de a página rodar: nada de caixa de diálogo nem de janela de impressão. A janela do print
   é escondida: um alert() abriria uma caixa no meio da tela de quem usa (o macOS mostra o aviso de
   janela invisível como janela solta e segura o app até alguém clicar) e o window.print() a
   janela de impressão. O disableDialogs da janela já cala alert/confirm/prompt; isto cobre o
   print() e as molduras (iframe) da mesma página. */
const SEM_DIALOGO = '(() => { const nada = () => undefined; try { for (const k of ["alert", "confirm", "prompt", "print"]) '
  + 'Object.defineProperty(window, k, { value: nada, writable: false, configurable: false }); } catch (e) {} })();';

/* nome do arquivo do print: AAAA-MM-DD HHMMSS <tamanho>.png (data e hora na frente, como os outros arquivos do app) */
function nomeDoPrint(quando, tamanho) {
  const d = new Date(quando);
  const dd = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + dd(d.getMonth() + 1) + '-' + dd(d.getDate()) + ' '
    + dd(d.getHours()) + dd(d.getMinutes()) + dd(d.getSeconds()) + ' ' + tamanho + '.png';
}

function criarCapturador(dep) {
  const {
    BrowserWindow, nativeImage, pastaPrints = () => '', log = () => {},
    fs = fsPadrao, path = pathPadrao, agora = () => Date.now(), espera = 500, tempoMax = 20000,
  } = dep || {};
  let fila = Promise.resolve();   // um print de cada vez: duas janelas escondidas não brigam pela memória
  const vivas = new Set();        // as janelas de print abertas agora (o encerrar() do fim do app fecha)
  const anotar = (onde, e) => { try { log(onde, e); } catch {} };
  const comTempo = (p, ms, oque) => {
    let t;
    return Promise.race([p, new Promise((_, f) => { t = setTimeout(() => f(new Error(oque)), ms); })]).finally(() => clearTimeout(t));
  };
  /* Auditoria leva 11: TODA conversa com o depurador tem prazo. Página que trava o próprio
     processo (um laço infinito no script) não responde ao getLayoutMetrics nem ao print: sem
     prazo, a fila dos prints parava para sempre e a janela escondida ficava gastando CPU. */
  const PRAZO_CDP = dep.prazoCdp || 15000;
  const cdp = (wc, metodo, params) => comTempo(wc.debugger.sendCommand(metodo, params), PRAZO_CDP, 'A página parou de responder (' + metodo + ').');

  function limparVelhos(pasta) {
    try {
      const limite = agora() - GUARDAR_DIAS * 86400000;
      for (const n of fs.readdirSync(pasta)) {
        if (!n.endsWith('.png')) continue;
        const c = path.join(pasta, n);
        try { if (fs.statSync(c).mtimeMs < limite) fs.unlinkSync(c); } catch {}
      }
    } catch {}
  }

  function trancar(w, alvo) {
    const wc = w.webContents;
    const ses = wc.session;
    if (ses && !ses.__cockpitPrint) {
      ses.__cockpitPrint = true;
      try { ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false)); } catch {}
      try { ses.setPermissionCheckHandler(() => false); } catch {}
      try { ses.on('will-download', (e) => e.preventDefault()); } catch {}
    }
    // sub-recurso file:// de fora da pasta (uma <img src="file:///Users/…/.ssh/…">) não carrega
    if (ses && ses.webRequest && typeof ses.webRequest.onBeforeRequest === 'function') {
      try {
        ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^file:/i.test(d.url) && !podeIr(d.url, alvo, path, fs) }));
      } catch {}
    }
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const barrar = (e, url) => { if (!podeIr(url, alvo, path, fs)) e.preventDefault(); };
    wc.on('will-navigate', barrar);
    wc.on('will-redirect', barrar);
  }

  async function tirarUm(w, alvo, nome, t, pasta, quando) {
    const wc = w.webContents;
    await cdp(wc, 'Emulation.setDeviceMetricsOverride', { width: t.largura, height: t.altura, deviceScaleFactor: t.escala, mobile: t.celular });
    await cdp(wc, 'Emulation.setTouchEmulationEnabled', { enabled: t.celular });
    await cdp(wc, 'Emulation.setUserAgentOverride', { userAgent: t.celular ? AGENTE_IPHONE : (dep.agente || AGENTE_MAC) });
    try { await comTempo(w.loadURL(alvo.url), tempoMax, 'A página demorou demais para abrir.'); }
    catch (e) {
      const m = String(e && e.message || e);
      if (/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE/.test(m)) throw new Error('O endereço ' + alvo.url + ' não respondeu. O servidor local está ligado?');
      if (!/ERR_ABORTED/.test(m)) throw new Error('Não consegui abrir a página: ' + m.split('\n')[0].slice(0, 200));
    }
    // letras e imagens terminam de chegar; animação de entrada assenta
    try { await comTempo(wc.executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => 1) : 1', true), 3000, 'fontes'); } catch {}
    await new Promise((r) => setTimeout(r, espera));
    const m = await cdp(wc, 'Page.getLayoutMetrics');
    const tam = m.cssContentSize || m.contentSize || {};
    const alturaPagina = Math.max(t.altura, Math.ceil(Number(tam.height) || t.altura));
    const altura = Math.min(alturaPagina, t.teto);
    const shot = await cdp(wc, 'Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: t.largura, height: altura, scale: 1 },
    });
    const png = Buffer.from(shot.data, 'base64');
    const arquivo = path.join(pasta, nomeDoPrint(quando, nome));
    fs.writeFileSync(arquivo, png);
    /* miniatura: o começo da página (a primeira tela), não a página inteira espremida */
    let mini = '';
    try {
      const img = nativeImage.createFromBuffer(png);
      const { width: lw, height: lh } = img.getSize();
      const corte = img.crop({ x: 0, y: 0, width: lw, height: Math.min(lh, Math.round(t.altura * t.escala)) });
      mini = corte.resize({ width: t.celular ? 180 : 360, quality: 'good' }).toDataURL();
    } catch (e) { anotar('print:miniatura', e); }
    return { tamanho: nome, arquivo, mini, largura: t.largura, altura, alturaPagina, cortado: alturaPagina > altura };
  }

  async function capturarAgora(alvo, quais) {
    const pasta = pastaPrints();
    if (!pasta) throw new Error('Sem pasta para guardar o print.');
    fs.mkdirSync(pasta, { recursive: true });
    limparVelhos(pasta);
    const w = new BrowserWindow({
      show: false, width: 1440, height: 900, useContentSize: true, paintWhenInitiallyHidden: true,
      frame: false, skipTaskbar: true, focusable: false,
      webPreferences: {
        partition: PARTICAO, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
        webviewTag: false, spellcheck: false, backgroundThrottling: false, safeDialogs: true, disableDialogs: true,
      },
    });
    vivas.add(w);
    try {
      w.webContents.setAudioMuted(true);
      trancar(w, alvo);
      /* o depurador só entra DEPOIS da primeira página (about:blank) carregar: preso numa janela
         que ainda não navegou, o Electron 43 cai com SIGSEGV (foi o protótipo das 09:03 de 15/10) */
      await comTempo(w.loadURL('about:blank'), 5000, 'A janela do print não abriu.');
      if (w.isDestroyed()) throw new Error('O Cockpit está fechando.');
      w.webContents.debugger.attach('1.3');
      // o script de "antes da página" só vale com o domínio Page ligado
      try { await cdp(w.webContents, 'Page.enable'); await cdp(w.webContents, 'Page.addScriptToEvaluateOnNewDocument', { source: SEM_DIALOGO }); } catch (e) { anotar('print:sem-dialogo', e); }
      const quando = agora();
      const prints = [];
      for (const nome of quais) {
        if (w.isDestroyed()) throw new Error('O Cockpit está fechando.');
        prints.push(await tirarUm(w, alvo, nome, TAMANHOS[nome], pasta, quando));
      }
      return prints;
    } finally {
      fecharJanela(w);
    }
  }

  // solta o depurador ANTES de destruir: nunca sai do app com ele preso numa janela viva
  function fecharJanela(w) {
    vivas.delete(w);
    try { if (!w.isDestroyed() && w.webContents.debugger.isAttached()) w.webContents.debugger.detach(); } catch {}
    try { if (!w.isDestroyed()) w.destroy(); } catch {}
  }
  /* o fim do app (shutdown do main) chama antes do app.exit(): print no meio é cancelado limpo */
  function encerrar() { for (const w of [...vivas]) fecharJanela(w); }

  /* capturar(endereço, pasta do chat) → { ok, url, tipo, prints: [{ tamanho, arquivo, mini, … }] } */
  function capturar(valor, pastaDoChat, opcoes = {}) {
    const alvo = enderecoCapturavel(valor, pastaDoChat, { fs, path, home: dep.home });
    if (!alvo.ok) return Promise.resolve({ ok: false, error: alvo.motivo, externo: !!alvo.externo });
    const quais = (Array.isArray(opcoes.tamanhos) ? opcoes.tamanhos : ['computador', 'celular']).filter((n) => TAMANHOS[n]);
    if (!quais.length) return Promise.resolve({ ok: false, error: 'Tamanho de tela desconhecido.' });
    const vez = fila.then(() => capturarAgora(alvo, quais));
    fila = vez.catch(() => {});
    return vez.then((prints) => ({ ok: true, url: alvo.url, tipo: alvo.tipo, prints }),
      (e) => { anotar('print:pagina', e); return { ok: false, error: String((e && e.message) || e) }; });
  }

  return { capturar, encerrar, abertas: () => vivas.size };
}

module.exports = { TAMANHOS, HOSTS_LOCAIS, urlLocal, enderecoCapturavel, podeIr, nomeDoPrint, criarCapturador, SEM_DIALOGO };
