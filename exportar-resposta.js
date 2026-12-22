'use strict';
/* ======================= leva 13, G2 (item 6): exportar a resposta =======================
   A pessoa manda a resposta (com gráfico, diagrama, tabela, imagem) pelo WhatsApp. Este arquivo
   transforma o INSTANTÂNEO que a tela montou (renderer/exportar-resposta.js: o balão clonado, os
   gráficos já desenhados viraram <img>, sem botões, com o CSS da tela e a cor do fundo) em PNG ou
   PDF, e salva em ~/Downloads/Respostas Exportadas/ com o nome "AAAA-MM-DD Título.png".

   Por que a pasta Downloads (e não a pasta do projeto da aba): a resposta exportada é para mandar
   para alguém, não é arquivo do projeto (a pasta do projeto costuma ser um repositório git e o
   arquivo entraria como mudança), chat da VPS nem tem pasta neste Mac, e um lugar só, sempre o
   mesmo, é onde ele acha o arquivo para arrastar para o WhatsApp.

   Tamanho: 540 de largura com escala 2 = imagem de 1080 px (a largura que o WhatsApp mostra sem
   amassar e que lê bem no celular). PDF: uma folha da mesma largura e da altura da resposta (até
   190 polegadas por folha; mais comprido continua em outra folha).

   A janela que desenha é trancada como a do print da leva 11 (print-pagina.js), e mais:
     - escondida, partição própria SEM disco ('exportar-resposta'), sem preload, sem Node, sandbox;
     - JAVASCRIPT DESLIGADO: o conteúdo veio da IA (já passou pelo markdown seguro e pelo mermaid
       estrito, mas aqui nem precisaria): nada roda dentro dela;
     - a CSP da página só deixa imagem data: e estilo embutido; a sessão recusa toda requisição
       que não seja o próprio arquivo temporário ou data: (nada de internet, nada de outro arquivo
       do Mac), não navega, não abre janela, não baixa, nega toda permissão.
   O depurador (para medir a altura e tirar o print da página inteira) só entra depois da
   about:blank, como no print-pagina (preso numa janela que ainda não navegou, o Electron cai).

   Sem require('electron'): o main injeta BrowserWindow e o "revelar" (Finder). Quem chama é o
   canal 'resposta:exportar' do main.js, FORA do HANDLERS: o celular não grava arquivo
   no Mac nem abre o Finder. */

const pathPadrao = require('path');
const fsPadrao = require('fs');
const osPadrao = require('os');
const { pathToFileURL } = require('url');

const LARGURA = 540;                 // CSS px da folha
const ESCALA = 2;                    // 540 × 2 = 1080 px no PNG
const TETO_PNG = 8000;               // CSS px de altura (16.000 px): mais que isso o PNG é cortado
const TETO_FOLHA_PDF = 190 * 96;     // altura máxima de uma folha do PDF (CSS px)
const TETO_HTML = 60 * 1024 * 1024;  // o balão com imagens grandes em data: cabe com folga
const TETO_CSS = 4 * 1024 * 1024;
const PARTICAO = 'exportar-resposta';
const FORMATOS = ['png', 'pdf'];
const PASTA_NOME = 'Respostas Exportadas';

/* "Faturamento: março/2026 ✓" → "Faturamento março-2026 ✓" (nome de arquivo: espaço e
   acento ficam; o que o Finder não aceita sai) */
/* auditoria rodada 2 (20/10): caractere de controle de DIREÇÃO e invisível sai também — um
   "Fatura ‮gpj.exe" (U+202E) aparecia no Finder como "Fatura exe.jpg". Controle (C0, C1,
   separador de linha/parágrafo) vira espaço; marca de direção, isolante, espaço de largura zero,
   hífen invisível e BOM somem. O ZWJ (U+200D) fica: é o que junta emoji como 👨‍👩‍👧. */
const RE_CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const RE_INVISIVEL = /[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;
const semInvisiveis = (t) => String(t == null ? '' : t).replace(RE_CONTROLE, ' ').replace(RE_INVISIVEL, '');
function limparTitulo(t) {
  let s = semInvisiveis(t)
    .replace(/[\\/]+/g, '-')
    .replace(/[:*?"<>|#`]+/g, ' ')
    .replace(/[*_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s-]+$/, '');
  if (s.length > 60) {
    const corte = s.slice(0, 60);
    const esp = corte.lastIndexOf(' ');
    /* leva 14 auditoria (28b): corte seco que cai no meio de um emoji (par substituto) recua um caractere,
       senão o nome do arquivo sai com "�" no fim */
    s = (esp > 30 ? corte.slice(0, esp) : corte.replace(/[\ud800-\udbff]$/, '')).replace(/[\s,.;-]+$/, '');
  }
  return s || 'Resposta';
}

const dd = (n) => String(n).padStart(2, '0');
function dataDoNome(quando) {
  const d = new Date(quando);
  return d.getFullYear() + '-' + dd(d.getMonth() + 1) + '-' + dd(d.getDate());
}

/* "AAAA-MM-DD Título.png"; se já existe, "AAAA-MM-DD Título (2).png", (3)… */
function nomeDoArquivo(titulo, quando, ext, existe = () => false) {
  const base = dataDoNome(quando) + ' ' + limparTitulo(titulo);
  let nome = base + '.' + ext;
  for (let i = 2; existe(nome) && i < 1000; i++) nome = base + ' (' + i + ').' + ext;
  return nome;
}

const COR_OK = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)|rgb\(\s*[\d.]+\s+[\d.]+\s+[\d.]+(\s*\/\s*[\d.]+%?)?\s*\))$/i;
const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* O que fica por cima do CSS da tela: as "cascas" (os elementos de fora do balão: painel, coluna
   do chat) viram blocos soltos, sem altura fixa nem rolagem; a folha tem a largura do PNG; nada
   de botão, animação ou rolagem que cortaria um pedaço. */
function cssDaFolha(fundo) {
  return [
    'html,body{margin:0!important;padding:0!important;width:' + LARGURA + 'px!important;min-width:0!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;background:' + fundo + '!important}',
    '.exp-casca{position:static!important;display:block!important;width:auto!important;max-width:none!important;min-width:0!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;margin:0!important;padding:0!important;border:0!important;transform:none!important;flex:none!important;inset:auto!important;box-shadow:none!important;background:transparent!important;opacity:1!important;visibility:visible!important;contain:none!important;gap:0!important}',
    '.exp-folha{display:block;padding:28px 24px 32px;background:' + fundo + '}',
    '.exp-folha .msg{max-width:none!important;width:auto!important;margin:0 0 6px!important;padding:0!important;opacity:1!important}',
    '.exp-folha .msg-body{max-width:none!important}',
    '.exp-folha .msg-acoes,.exp-folha button,.exp-folha .tv-barra,.exp-folha .tv-seta,.exp-folha .vb-barra,.exp-folha .vb-marcador{display:none!important}',
    '.exp-folha .vb-desenho{overflow:visible!important;min-height:0!important}',
    '.exp-folha img.exp-canvas{display:block;width:100%;height:auto;max-width:100%}',
    '.exp-folha .msg-body table{display:table!important;width:100%!important;overflow:visible!important}',
    '.exp-folha .msg-body :is(th,td){white-space:normal!important}',
    '.exp-folha pre,.exp-folha code{white-space:pre-wrap!important;overflow-wrap:anywhere!important}',
    '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}',
    '@page{margin:0}',
  ].join('\n');
}

/* a página que a janela trancada desenha. corpo/css vêm da tela; o resto é daqui. */
function montarPagina({ corpo, css, fundo, tema, classeHtml, classeBody } = {}) {
  const cor = typeof fundo === 'string' && COR_OK.test(fundo.trim()) ? fundo.trim() : '#ffffff';
  const temaOk = typeof tema === 'string' && /^[\w-]{1,20}$/.test(tema) ? tema : '';
  const classe = (v) => (typeof v === 'string' ? v.replace(/[^\w -]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : '');
  const estilo = String(css || '').replace(/<\/style/gi, '<\\/style');
  return '<!doctype html><html lang="pt-BR"' + (temaOk ? ' data-theme="' + escAttr(temaOk) + '"' : '') + ' class="' + escAttr(classe(classeHtml)) + '"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; font-src data:">'
    + '<style>' + estilo + '</style><style>' + cssDaFolha(cor) + '</style></head>'
    + '<body class="' + escAttr(classe(classeBody)) + '">' + String(corpo || '') + '</body></html>';
}

/* confere o pedido da tela; devolve { ok, ... } ou { ok: false, error } */
function conferirPedido(o) {
  const p = o && typeof o === 'object' ? o : {};
  if (!FORMATOS.includes(p.formato)) return { ok: false, error: 'Formato desconhecido (só PNG ou PDF).' };
  if (typeof p.corpo !== 'string' || !p.corpo.trim()) return { ok: false, error: 'A resposta está vazia.' };
  if (p.corpo.length > TETO_HTML) return { ok: false, error: 'A resposta é grande demais para exportar (imagens demais?).' };
  if (p.css != null && (typeof p.css !== 'string' || p.css.length > TETO_CSS)) return { ok: false, error: 'O estilo da tela veio errado.' };
  return { ok: true, formato: p.formato, titulo: typeof p.titulo === 'string' ? p.titulo.slice(0, 300) : '' };
}

function criarExportador(dep) {
  const {
    BrowserWindow, pastaSaida = () => '', revelar = () => {}, log = () => {},
    fs = fsPadrao, path = pathPadrao, os = osPadrao, agora = () => Date.now(), espera = 250, tempoMax = 20000,
  } = dep || {};
  let fila = Promise.resolve();
  const vivas = new Set();
  const anotar = (onde, e) => { try { log(onde, e); } catch {} };
  const comTempo = (p, ms, oque) => {
    let t;
    return Promise.race([p, new Promise((_, f) => { t = setTimeout(() => f(new Error(oque)), ms); })]).finally(() => clearTimeout(t));
  };
  const PRAZO_CDP = dep && dep.prazoCdp || 15000;
  const cdp = (wc, metodo, params) => comTempo(wc.debugger.sendCommand(metodo, params), PRAZO_CDP, 'A janela da exportação parou de responder (' + metodo + ').');

  function trancar(w, urlPagina) {
    const wc = w.webContents;
    const ses = wc.session;
    if (ses && !ses.__cockpitExportar) {
      ses.__cockpitExportar = true;
      try { ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false)); } catch {}
      try { ses.setPermissionCheckHandler(() => false); } catch {}
      try { ses.on('will-download', (e) => e.preventDefault()); } catch {}
    }
    if (ses && ses.webRequest && typeof ses.webRequest.onBeforeRequest === 'function') {
      try { ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url === urlPagina || d.url === 'about:blank' || /^data:/i.test(d.url)) })); } catch {}
    }
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const barrar = (e, url) => { if (url !== urlPagina && url !== 'about:blank') e.preventDefault(); };
    wc.on('will-navigate', barrar);
    wc.on('will-redirect', barrar);
  }

  function fecharJanela(w) {
    vivas.delete(w);
    try { if (!w.isDestroyed() && w.webContents.debugger.isAttached()) w.webContents.debugger.detach(); } catch {}
    try { if (!w.isDestroyed()) w.destroy(); } catch {}
  }
  function encerrar() { for (const w of [...vivas]) fecharJanela(w); }

  async function exportarAgora(pedido, conferido) {
    const pasta = pastaSaida();
    if (!pasta) throw new Error('Sem pasta para salvar.');
    fs.mkdirSync(pasta, { recursive: true });
    const temp = path.join(os.tmpdir(), 'cockpit-exportar-' + process.pid + '-' + agora() + '-' + Math.random().toString(36).slice(2, 8) + '.html');
    fs.writeFileSync(temp, montarPagina(pedido), { mode: 0o600 });
    const urlPagina = pathToFileURL(temp).href;
    const w = new BrowserWindow({
      show: false, width: LARGURA, height: 900, useContentSize: true, paintWhenInitiallyHidden: true,
      frame: false, skipTaskbar: true, focusable: false,
      webPreferences: {
        partition: PARTICAO, javascript: false, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
        webviewTag: false, spellcheck: false, backgroundThrottling: false, safeDialogs: true, disableDialogs: true,
      },
    });
    vivas.add(w);
    try {
      w.webContents.setAudioMuted(true);
      trancar(w, urlPagina);
      await comTempo(w.loadURL('about:blank'), 5000, 'A janela da exportação não abriu.');
      if (w.isDestroyed()) throw new Error('O Cockpit está fechando.');
      const wc = w.webContents;
      wc.debugger.attach('1.3');
      await cdp(wc, 'Emulation.setDeviceMetricsOverride', { width: LARGURA, height: 900, deviceScaleFactor: ESCALA, mobile: false });
      try { await comTempo(w.loadURL(urlPagina), tempoMax, 'A resposta demorou demais para desenhar.'); }
      catch (e) { if (!/ERR_ABORTED/.test(String(e && e.message || e))) throw e; }
      await new Promise((r) => setTimeout(r, espera));   // imagens data: decodificam
      const m = await cdp(wc, 'Page.getLayoutMetrics');
      const tam = m.cssContentSize || m.contentSize || {};
      // a página nunca mede menos que a janela (900): em resposta curta quem diz a altura é a própria folha
      let altura = Math.max(80, Math.ceil(Number(tam.height) || 0));
      if (altura <= 900) try {
        const { root } = await cdp(wc, 'DOM.getDocument', { depth: 1 });
        const { nodeId } = await cdp(wc, 'DOM.querySelector', { nodeId: root.nodeId, selector: '.exp-folha' });
        const { model } = await cdp(wc, 'DOM.getBoxModel', { nodeId });
        altura = Math.max(80, Math.ceil(Math.max(model.border[5], model.border[7])));
      } catch {}
      const quando = agora();
      const arquivo = path.join(pasta, nomeDoArquivo(conferido.titulo, quando, conferido.formato, (n) => fs.existsSync(path.join(pasta, n))));
      let saida = { altura, cortado: false };
      if (conferido.formato === 'png') {
        const alto = Math.min(altura, TETO_PNG);
        const shot = await cdp(wc, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: LARGURA, height: alto, scale: 1 } });
        fs.writeFileSync(arquivo, Buffer.from(shot.data, 'base64'));
        saida = { largura: LARGURA * ESCALA, altura: alto * ESCALA, cortado: altura > TETO_PNG };
      } else {
        const folha = Math.min(altura + 24, TETO_FOLHA_PDF);
        const pdf = await comTempo(wc.printToPDF({
          printBackground: true, preferCSSPageSize: false, margins: { marginType: 'none' },
          pageSize: { width: LARGURA / 96, height: folha / 96 },
        }), tempoMax, 'O PDF demorou demais.');
        fs.writeFileSync(arquivo, pdf);
        saida = { largura: LARGURA, altura, cortado: false, folhas: Math.max(1, Math.ceil((altura + 24) / TETO_FOLHA_PDF)) };
      }
      if (!pedido.semRevelar) try { revelar(arquivo); } catch (e) { anotar('exportar:revelar', e); }
      return { ok: true, arquivo, nome: path.basename(arquivo), formato: conferido.formato, ...saida };
    } finally {
      fecharJanela(w);
      try { fs.unlinkSync(temp); } catch {}
    }
  }

  /* exportar({ corpo, css, fundo, tema, classeHtml, classeBody, titulo, formato }) → { ok, arquivo, … } */
  function exportar(pedido) {
    const conferido = conferirPedido(pedido);
    if (!conferido.ok) return Promise.resolve(conferido);
    const vez = fila.then(() => exportarAgora(pedido, conferido));
    fila = vez.catch(() => {});
    return vez.catch((e) => { anotar('exportar:resposta', e); return { ok: false, error: String((e && e.message) || e) }; });
  }

  return { exportar, encerrar, abertas: () => vivas.size };
}

module.exports = { LARGURA, ESCALA, TETO_PNG, PASTA_NOME, PARTICAO, limparTitulo, semInvisiveis, nomeDoArquivo, montarPagina, conferirPedido, cssDaFolha, criarExportador };
