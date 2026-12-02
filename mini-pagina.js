'use strict';
/* ======================= leva 13, G3 (item 5): mini página =======================
   A IA escreve um bloco ```artefato com UM documento HTML (CSS e JavaScript dentro dele) e o
   Cockpit roda essa página — uma calculadora, um simulador, um mini jogo — como os artifacts do
   Claude. É a parte mais sensível da leva: é JavaScript escrito pela IA, e a IA pode ter lido
   conteúdo de terceiros (prompt injection). Por isso a página roda TRANCADA:

   ONDE RODA. Um WebContentsView (o mesmo tipo de vista do navegador interno), em processo
   próprio, posto em cima do visor do painel; o "⤢ tela grande" leva a MESMA vista (com o estado
   dela) para uma janela própria (BaseWindow). NÃO é iframe: o iframe srcdoc herdaria a CSP da
   tela (script-src 'self', o script da IA nem rodaria) e dividiria o processo com o Cockpit.
     - sem preload NENHUM (a chave nem aparece), sem Node, sandbox e contextIsolation ligados: o
       window.api e o IPC do Cockpit não existem lá dentro;
     - sessão própria 'mini-pagina' SEM "persist:" (só na memória, nada vai para o disco): não
       enxerga cookie nem armazenamento do Cockpit (sessão padrão) nem do navegador interno
       ('persist:navegador');
     - a mini página SALVA reaberta no Cockpit (REABRIR, abaixo) usa uma partição persistente só
       dela, 'persist:mini-<id>', trancada pela MESMA função (trancarSessao).

   COMO A PÁGINA CHEGA. Por um esquema próprio, cockpit-mini://<ficha>/, atendido SÓ dentro da
   sessão da mini página (session.protocol.handle; na sessão do Cockpit o esquema nem existe). A
   ficha é aleatória a cada abertura e o atendente só entrega o HTML da página aberta agora, para
   aquela ficha exata; o resto é 404. Por que não data: URL: a data: tem origem opaca (o
   localStorage que muita página usa dá erro e ela quebra), não leva cabeçalho (a CSP iria só por
   <meta>, que o HTML da IA poderia preceder) e põe o documento inteiro na URL. Com o esquema
   próprio a CSP vai no CABEÇALHO desde o primeiro byte (e também num <meta> no começo, que vale
   para o arquivo salvo), cada página tem uma origem só dela, e o atendente é a única fonte.
   O esquema é "standard + secure" (registerSchemesAsPrivileged no main, antes do ready): sem
   isso a origem seria opaca, como a data:. Fetch e CORS do esquema ficam desligados.

   O QUE ELA NÃO PODE (cada camada sozinha já barra; o teste tests/leva13-g3-electron.cjs prova):
     1. CSP: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
        img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'. Sem eval.
     2. rede: a sessão cancela TODA requisição que não seja a própria página (ou data:/blob:), e
        o proxy dela é um endereço morto (socks5://127.0.0.1:9, sem exceção para o 127.0.0.1):
        o que escapasse do filtro não teria por onde sair. WebRTC só pelo proxy (e ele é morto):
        nada de UDP direto (STUN), que a CSP não cobre;
     3. navegar: will-navigate, will-frame-navigate e will-redirect sempre recusados (location=,
        top.location=, form, link); window.open/target=_blank: negado, nenhuma janela nasce;
        download: cancelado; <webview>: recusado;
     4. permissões: câmera, microfone, tela, localização, notificação, área de transferência
        (ler), MIDI, USB, serial, HID, bluetooth: todas negadas, pedido e consulta;
     5. diálogos (alert/confirm/prompt) desligados: a página não prende a janela do Cockpit.

   PESO. Uma mini página por vez na janela: abrir outra fecha a de antes (o processo morre).
   Fecha ao fechar o visor, o chat ou a aba, ao trocar de aba, ao recarregar a tela e ao fechar
   o app (fecharTodos no shutdown).

   SALVAR. "💾 Salvar" grava em <pasta do projeto da aba>/Mini Páginas/AAAA-MM-DD Título.html
   (nunca sobrescreve: "(2)", "(3)"…). Chat da VPS, pasta fora da home ou a própria home:
   ~/Downloads/Mini Páginas/. Mostra no Finder. Aberto depois no Safari ou no Chrome, NENHUMA das
   travas acima existe (são da sessão do Cockpit) — e só a CSP não basta: location.href na própria
   página não é coberto por CSP e levava o que foi digitado na URL (auditoria rodada 2). Por isso o
   arquivo é uma CASCA (cascaParaSalvar): documento sem script nenhum, com a CSP restrita, que
   ocupa a janela com um <iframe sandbox="allow-scripts" srcdoc="…"> — a página da IA, escapada,
   com a CSP dela no começo. O que isso garante fora do Cockpit:
     - o quadro não troca a aba (sem allow-top-navigation), não abre janela (sem allow-popups),
       não envia formulário (sem allow-forms) nem baixa arquivo, e tem origem opaca (sem
       allow-same-origin: não lê nada do disco nem cookie). Nessa origem o localStorage e o
       sessionStorage dão SecurityError e o script da página morria logo ao abrir: a casca põe no
       começo do srcdoc substitutos só na memória (ARMAZENAMENTO_NA_MEMORIA). No arquivo salvo, o
       que a página guarda some ao fechar;
     - o quadro não navega a si mesmo para fora: o frame-src 'none' da casca vale para ele
       (location.href, <meta refresh>, link);
     - fetch, XHR, WebSocket, imagem, script e estilo de fora: barrados pela CSP (o srcdoc herda
       a da casca e ainda tem a dele).
   O que NÃO garante: WebRTC e pré-busca de DNS ficam a cargo do navegador (a CSP não os cobre);
   dentro do Cockpit o proxy morto cuida disso, no Safari não. Para rodar de verdade: o Cockpit.

   REABRIR (20/10). O arquivo salvo, clicado na conversa, volta para a MESMA caixa
   (nunca file://, nunca o navegador interno): o main lê o arquivo (lerArquivoDeMini: .html comum
   dentro da home pelo caminho real, até TETO_ARQUIVO), confere a marca e tira o HTML original do
   srcdoc (extrairDaCasca: só vale se a casca montada de novo der o arquivo idêntico). A diferença
   é a MEMÓRIA: partição persistente 'persist:mini-<id>' e host estável cockpit-mini://f<id>/ (id =
   16 hex do sha256 do caminho real; a origem não muda, então o localStorage e o IndexedDB ficam
   entre as aberturas — o sessionStorage não, é de cada abertura). Até 50 guardadas (registro em
   <dados>/mini-paginas-memoria.json; a usada há mais tempo sai). A mini página nova da IA continua
   só na memória. Todas as travas da sessão vêm do trancarSessao, igual para as duas.

   Sem require('electron'): o main injeta WebContentsView, BaseWindow e session (como o
   navegador-interno.js). Quem chama é o canal 'mini:pedido' do main.js, FORA do HANDLERS: o
   celular não abre JavaScript no Mac nem grava arquivo. */

const pathPadrao = require('path');
const fsPadrao = require('fs');
const crypto = require('crypto');
const { semInvisiveis, nomeDoArquivo } = require('./exportar-resposta');
/* painelValido e retangulo moravam no navegador-interno.js (que este Cockpit não tem): a mesma regra, aqui */
function painelValido(id) {
  const s = typeof id === 'string' ? id : '';
  return /^[\w.:-]{1,100}$/.test(s) ? s : '';
}
function retangulo(r) {
  if (!r || typeof r !== 'object') return null;
  const { x, y, width, height } = r;
  for (const n of [x, y, width, height]) if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 100000) return null;
  if (width < 0 || height < 0) return null;
  return { x, y, width, height };
}

const ESQUEMA = 'cockpit-mini';
const PARTICAO = 'mini-pagina';            // sem "persist:": só na memória
const TETO_BYTES = 300 * 1024;
const PASTA_NOME = 'Mini Páginas';
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";
const META_CSP = '<meta http-equiv="Content-Security-Policy" content="' + CSP + '">';
const PERMISSOES_FORA = 'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), payment=(), publickey-credentials-get=(), screen-wake-lock=()';
const PROXY_MORTO = 'socks5://127.0.0.1:9';
const RAIO_DO_VISOR = 14;
const TECLAS_CALADAS = new Set(['f', 'k', 'o', 'd', 's', 'l', 'n', 't', 'p', 'e', 'j', 'b', 'g']);
// o que a página pode ser. Sem a chave preload: nada do app entra nela.
const PREFERENCIAS = Object.freeze({
  partition: PARTICAO,
  sandbox: true, contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false,
  nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
  webviewTag: false, devTools: false, spellcheck: false, enableWebSQL: false, navigateOnDragDrop: false,
  disableDialogs: true, safeDialogs: true,
  autoplayPolicy: 'document-user-activation-required',
});

/* o esquema da página: standard (origem própria, localStorage funciona) e secure (crypto.subtle
   e randomUUID funcionam); fetch, CORS e service worker do esquema desligados */
function privilegioDoEsquema() {
  return { scheme: ESQUEMA, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, bypassCSP: false, allowServiceWorkers: false, stream: false, codeCache: false } };
}

/* <title> do HTML → texto limpo (entidades básicas decodificadas). '' se não tem. */
function tituloDoHtml(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(String(html || ''));
  if (!m) return '';
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  let s = m[1].replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d{1,7});/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => { const c = parseInt(n, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; })
    .replace(/&([a-z]+);/gi, (t, n) => (Object.prototype.hasOwnProperty.call(ent, n.toLowerCase()) ? ent[n.toLowerCase()] : t));
  s = semInvisiveis(s).replace(/\s+/g, ' ').trim();   // auditoria: direção/invisível também (o nome do arquivo e o título da casca)
  if (s.length > 80) s = s.slice(0, 79) + '…';
  return s;
}

/* confere o HTML que veio da conversa: { ok, html, bytes, titulo } ou { ok: false, erro } */
function conferirHtml(texto) {
  if (typeof texto !== 'string' || !texto.trim()) return { ok: false, erro: 'A mini página está vazia.' };
  const bytes = Buffer.byteLength(texto, 'utf8');
  if (bytes > TETO_BYTES) return { ok: false, erro: 'A mini página passa de 300 KB (tem ' + Math.ceil(bytes / 1024) + ' KB).' };
  if (texto.includes('\u0000')) return { ok: false, erro: 'A mini página tem caractere inválido.' };
  if (!/<[a-z!]/i.test(texto)) return { ok: false, erro: 'O bloco não parece uma página HTML.' };
  return { ok: true, html: texto, bytes, titulo: tituloDoHtml(texto) || 'Mini página' };
}

/* o <meta> da CSP entra no COMEÇO do documento (logo depois do <!doctype>, se houver): o
   navegador cria o <head> sozinho e põe o <meta> antes de qualquer coisa da IA — nenhum script
   dela roda antes da regra. Os atributos do <html> que vem depois continuam valendo. */
function comCsp(html, depoisDaCsp = '') {
  const s = String(html || '');
  const d = /^﻿?\s*<!doctype[^>]*>/i.exec(s);
  if (d) return s.slice(0, d[0].length) + META_CSP + depoisDaCsp + s.slice(d[0].length);
  return META_CSP + depoisDaCsp + s;
}

/* o arquivo salvo (ver SALVAR no topo): casca sem script + quadro trancado com a página dentro */
const CSP_CASCA = CSP + "; frame-src 'none'; child-src 'none'";
/* checagem das correções: no quadro de origem opaca, ler window.localStorage/sessionStorage lança
   SecurityError. Este script (o primeiro do srcdoc, logo depois da CSP) testa o acesso e, se lançar,
   põe no window um substituto só na memória com a mesma cara (getItem, setItem, removeItem, clear,
   key, length). Onde o acesso funciona (dentro do Cockpit nem passa por aqui) não troca nada. */
const ARMAZENAMENTO_NA_MEMORIA = '<script>(function(){'
  + 'function mem(){var d=Object.create(null),s={'
  + 'getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},'
  + 'setItem:function(k,v){d[String(k)]=String(v)},'
  + 'removeItem:function(k){delete d[String(k)]},'
  + 'clear:function(){d=Object.create(null)},'
  + 'key:function(i){var c=Object.keys(d);i=Number(i);return i>=0&&i<c.length?c[i]:null}};'
  + 'Object.defineProperty(s,"length",{get:function(){return Object.keys(d).length}});return s}'
  + '["localStorage","sessionStorage"].forEach(function(n){'
  + 'try{var a=window[n];if(a&&typeof a.getItem==="function")return}catch(e){}'
  + 'try{Object.defineProperty(window,n,{value:mem(),configurable:true,writable:true})}catch(e){}'
  + '})})();</script>';
const escAtributo = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// o contrário EXATO do escAtributo (o &amp; por último: "&amp;lt;" volta a ser "&lt;", não "<")
const desfazerAtributo = (s) => String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/* REABRIR NO COCKPIT (20/10): a casca leva uma MARCA explícita, e só arquivo com
   a marca (ou a casca antiga, sem marca, com a estrutura idêntica) abre na caixa da mini página.
   A versão no content permite mudar a casca no futuro sem confundir as antigas. */
const MARCA_META = '<meta name="cockpit-mini-pagina" content="1">';
function cascaParaSalvar(html, titulo) { return montarCasca(html, titulo, VARIANTES_DA_CASCA[0]); }
/* as cascas que o Cockpit já gravou, da mais nova para a mais velha:
   1. com a marca e o substituto do localStorage (atual);
   2. sem a marca, com o substituto (checagem das correções, 4e7552a);
   3. sem a marca e sem o substituto (auditoria rodada 2, e5d7713). */
const VARIANTES_DA_CASCA = Object.freeze([
  Object.freeze({ nome: 'v1', marca: true, memoria: true }),
  Object.freeze({ nome: 'sem-marca', marca: false, memoria: true }),
  Object.freeze({ nome: 'primeira', marca: false, memoria: false }),
]);
function montarCasca(html, titulo, variante) {
  const t = escAtributo(titulo || 'Mini página');
  return '<!doctype html>\n<html lang="pt-BR"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + CSP_CASCA + '">'
    + (variante.marca ? MARCA_META : '')
    + '<meta name="referrer" content="no-referrer">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>' + t + '</title>'
    + '<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>'
    + '</head><body>\n'
    + '<!-- Mini página salva pelo Cockpit. Roda trancada neste quadro: não navega, não abre janela, não envia formulário e não carrega nada de fora. O código original da página está no srcdoc. -->\n'
    + '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="' + t + '" srcdoc="' + escAtributo(comCsp(html, variante.memoria ? ARMAZENAMENTO_NA_MEMORIA : '')) + '"></iframe>\n'
    + '</body></html>\n';
}

/* tira o que o comCsp pôs no começo (o <meta> da CSP e, se for o caso, o substituto). null se o
   começo não é o que o Cockpit escreve. */
function semCsp(s, depoisDaCsp) {
  const prefixo = META_CSP + depoisDaCsp;
  const d = /^﻿?\s*<!doctype[^>]*>/i.exec(s);
  if (d && s.startsWith(prefixo, d[0].length)) return s.slice(0, d[0].length) + s.slice(d[0].length + prefixo.length);
  if (s.startsWith(prefixo)) return s.slice(prefixo.length);
  return null;
}
/* o arquivo é uma mini página salva? { ok, html, titulo, variante } ou { ok: false, naoEMini, erro }.
   Regra estrita: tira o srcdoc, desfaz o escape, e MONTA a casca de novo com o HTML que saiu — só
   vale se der o arquivo idêntico, byte a byte. Assim um .html qualquer (ou uma casca editada à mão)
   nunca é confundido com mini página; e o HTML que volta é exatamente o que foi salvo. */
const RE_SRCDOC = /<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="[^"]*" srcdoc="([^"]*)"><\/iframe>\n<\/body><\/html>\n$/;
function extrairDaCasca(texto) {
  const nao = { ok: false, naoEMini: true, erro: 'Este .html não é uma mini página salva pelo Cockpit.' };
  if (typeof texto !== 'string' || !texto.startsWith(INICIO_DA_CASCA)) return nao;
  const m = RE_SRCDOC.exec(texto);
  if (!m) return nao;
  const srcdoc = desfazerAtributo(m[1]);
  for (const variante of VARIANTES_DA_CASCA) {
    if (variante.marca !== texto.includes(MARCA_META)) continue;
    const html = semCsp(srcdoc, variante.memoria ? ARMAZENAMENTO_NA_MEMORIA : '');
    if (html == null) continue;
    const v = conferirHtml(html);
    if (!v.ok) return { ok: false, erro: v.erro };
    if (montarCasca(v.html, v.titulo, variante) === texto) return { ok: true, html: v.html, titulo: v.titulo, variante: variante.nome };
  }
  return nao;
}

/* o arquivo no disco: { ok, real, html, titulo, id } ou { ok: false, erro, naoEMini? }.
   Lido AQUI, no main (nunca file:// na vista). Só arquivo comum .html/.htm DENTRO da home (pelo
   caminho real: atalho que aponta para fora é recusado), de até TETO_ARQUIVO. O teto é o pior caso
   da casca de uma página de 300 KB (cada " do HTML vira &quot;, 6 vezes maior) mais a folga da casca;
   o HTML que sai dela ainda passa pelo conferirHtml (300 KB). */
const TETO_ARQUIVO = TETO_BYTES * 6 + 32 * 1024;
/* caminho de rede (\\servidor, //servidor, file:) nunca é lido: a regra do abrir-seguro.js, aqui, só a parte que vale no Mac */
const RECADO_REDE = 'Caminho de rede: o Cockpit não abre daqui.';
function ehCaminhoDeRede(caminho) {
  const s = String(caminho == null ? '' : caminho).trim().replace(/^"+/, '');
  if (/^(\\\\|\/\/|\\\?\?\\)/.test(s)) return true;
  if (/^file:/i.test(s)) return true;
  if (/^[A-Za-z]:[\\/]/.test(s)) return s.indexOf(':', 2) >= 0;
  return false;
}
const NAO_ACHEI = process.platform === 'win32' ? 'Não achei este arquivo neste computador.' : 'Não achei este arquivo no Mac.';
const EXT_HTML = /\.html?$/i;
/* auditoria do acréscimo (achado 5): o caminho REAL na grafia do DISCO. O realpathSync comum (o de
   JavaScript) devolve a caixa e a forma Unicode de quem pediu: no Mac o disco não diferencia
   "Mini Páginas" de "mini páginas", nem "á" composto (NFC) do decomposto (NFD) — e o mesmo arquivo
   ganhava 3 memórias diferentes; "/users/<nome>/..." era recusado como fora da home. O nativo
   (realpath(3)) devolve o nome como está gravado. Vale para o arquivo E para a casa. */
const realNoDisco = (fs, p) => (fs.realpathSync && typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p));
// só leitura, sem seguir atalho e sem esperar (um cano aberto assim não prende quem abre)
const flagsDeLeitura = (fs) => { const k = (fs && fs.constants) || fsPadrao.constants; return k.O_RDONLY | (k.O_NOFOLLOW || 0) | (k.O_NONBLOCK || 0); };
function lerArquivoDeMini(caminho, { home, fs = fsPadrao, path = pathPadrao } = {}) {
  const c = typeof caminho === 'string' ? caminho : '';
  if (!c || !path.isAbsolute(c) || /[\u0000-\u001f]/.test(c) || /^vps:/i.test(c)) return { ok: false, erro: 'Caminho inválido.' };
  if (ehCaminhoDeRede(c) || ehCaminhoDeRede(home)) return { ok: false, erro: RECADO_REDE };   // antes do realpath: tocar em \\servidor já entrega o login do Windows
  if (!EXT_HTML.test(c)) return { ok: false, naoEMini: true, erro: 'Só arquivo .html abre como mini página.' };
  if (!home) return { ok: false, erro: 'Sem a pasta pessoal.' };
  let real, casa;
  try { real = realNoDisco(fs, c); casa = realNoDisco(fs, home); } catch { return { ok: false, erro: NAO_ACHEI }; }
  if (real === casa || !real.startsWith(casa + path.sep)) return { ok: false, erro: 'Só abro mini página que está dentro da sua pasta pessoal.' };
  if (!EXT_HTML.test(real)) return { ok: false, naoEMini: true, erro: 'Só arquivo .html abre como mini página.' };
  /* auditoria do acréscimo (achado 1): um .html que é um CANO (mkfifo) ou um aparelho prendia o
     openSync para sempre — e com ele o main inteiro. Agora: (a) olha o tipo ANTES de abrir; (b) abre
     com O_NONBLOCK (se trocarem por um cano entre o olhar e o abrir, o open volta na hora em vez de
     esperar alguém escrever); (c) o fstat do que foi aberto confere de novo (tipo e tamanho). */
  try { if (!fs.lstatSync(real).isFile()) return { ok: false, erro: 'Não é um arquivo comum.' }; } catch { return { ok: false, erro: NAO_ACHEI }; }
  let fd = null;
  try {
    fd = fs.openSync(real, flagsDeLeitura(fs));   // o real não tem atalho; o NOFOLLOW cobre a troca no meio
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, erro: 'Não é um arquivo comum.' };
    if (st.size > TETO_ARQUIVO) return { ok: false, erro: 'O arquivo é grande demais para uma mini página (' + Math.ceil(st.size / 1024) + ' KB).' };
    const buf = Buffer.alloc(st.size + 1);
    let lidos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, lidos, buf.length - lidos, lidos);
      if (!n) break;
      lidos += n;
      if (lidos > st.size) return { ok: false, erro: 'O arquivo mudou enquanto eu lia.' };
    }
    const r = extrairDaCasca(buf.subarray(0, lidos).toString('utf8'));
    if (!r.ok) return r;
    return { ok: true, real, html: r.html, titulo: r.titulo, variante: r.variante, id: idDaMemoria(real) };
  } catch (e) {
    return { ok: false, erro: e && e.code === 'ELOOP' ? 'O arquivo é um atalho.' : 'Não consegui ler o arquivo (' + String((e && e.code) || (e && e.message) || e) + ').' };
  } finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
}
/* ---------- a checagem do CLIQUE (auditoria do acréscimo, achado 6) ----------
   O main pergunta "é mini página salva?" a cada clique num .html da conversa. Antes lia o arquivo
   INTEIRO, síncrono: num .html do iCloud ou do Google Drive sem cópia no Mac, a leitura esperava o
   download e a tela inteira travava. Agora, tudo assíncrono (fs.promises, fora do laço de eventos):
     1. arquivo em ~/Library/CloudStorage ou ~/Library/Mobile Documents que NÃO está baixado (tamanho
        > 0 e nenhum bloco no disco: é assim que o macOS mostra um arquivo só na nuvem) → nem abre:
        "não é mini página", e ele segue para o app padrão, como sempre;
     2. lê só os primeiros BYTES_DO_COMECO (512) e compara com o começo fixo da casca. Um .html comum
        para aqui, sem ler o resto;
     3. só a casca de verdade é lida inteira (até o TETO_ARQUIVO) e conferida pelo extrairDaCasca;
     4. tudo com prazo (PRAZO_DA_CHECAGEM): se o disco demorar, a resposta é "não é mini página" e o
        clique abre como sempre — nunca espera.
   Devolve o mesmo formato do lerArquivoDeMini. */
const INICIO_DA_CASCA = '<!doctype html>\n<html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + CSP_CASCA + '">';
const BYTES_DO_COMECO = 512;
const PRAZO_DA_CHECAGEM = 2000;
/* Windows: a nuvem mora em pastas da própria casa (OneDrive — inclusive "OneDrive - Empresa", que
   vem nas variáveis OneDrive/OneDriveCommercial/OneDriveConsumer —, iCloudDrive, Dropbox, Google
   Drive). Arquivo "só online" do OneDrive (Arquivos Sob Demanda) também não ocupa espaço no disco:
   o Node conta os blocos pelo AllocationSize do NTFS, então a mesma regra (tamanho > 0 e nenhum
   bloco) vale. Arquivo pequeno guardado dentro da tabela do NTFS (< 1 KB) também tem 0 blocos, mas
   nunca é uma casca (a menor tem ~1,9 KB): a resposta seria "não é mini página" de qualquer jeito.
   O Google Drive de disco virtual (G:) fica fora da casa e já é recusado. O prazo cobre o resto. */
const EH_WIN = process.platform === 'win32';
const PASTAS_DA_NUVEM = Object.freeze(EH_WIN ? ['OneDrive', 'iCloudDrive', 'Dropbox', 'Google Drive'] : ['Library/CloudStorage', 'Library/Mobile Documents']);
const nuvemDoAmbiente = () => (EH_WIN ? ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer'].map((k) => process.env[k]).filter((v) => typeof v === 'string' && v) : []);
const naNuvem = (real, casa, path) => PASTAS_DA_NUVEM.some((p) => real.startsWith(path.join(casa, p) + path.sep))
  || nuvemDoAmbiente().some((p) => { const rel = path.relative(p, real); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); });
const soNaNuvem = (st) => !!st && st.size > 0 && st.blocks === 0;
async function conferirArquivoDeMini(caminho, { home, fs = fsPadrao, path = pathPadrao, prazo = PRAZO_DA_CHECAGEM } = {}) {
  let timer;
  const demorou = new Promise((ok) => { timer = setTimeout(() => ok({ ok: false, naoEMini: true, demorou: true, erro: 'O arquivo demorou para responder.' }), prazo); });
  try { return await Promise.race([lerComecoECasca(caminho, { home, fs, path }), demorou]); }
  finally { clearTimeout(timer); }
}
async function lerComecoECasca(caminho, { home, fs, path }) {
  const c = typeof caminho === 'string' ? caminho : '';
  if (!c || !path.isAbsolute(c) || /[\u0000-\u001f]/.test(c) || /^vps:/i.test(c)) return { ok: false, erro: 'Caminho inválido.' };
  if (ehCaminhoDeRede(c) || ehCaminhoDeRede(home)) return { ok: false, erro: RECADO_REDE };   // antes do realpath (ver lerArquivoDeMini)
  if (!EXT_HTML.test(c)) return { ok: false, naoEMini: true, erro: 'Só arquivo .html abre como mini página.' };
  if (!home) return { ok: false, erro: 'Sem a pasta pessoal.' };
  const fsp = fs.promises || fsPadrao.promises;
  let real, casa, st;
  try { real = await fsp.realpath(c); casa = await fsp.realpath(home); st = await fsp.lstat(real); } catch { return { ok: false, erro: NAO_ACHEI }; }
  if (real === casa || !real.startsWith(casa + path.sep)) return { ok: false, erro: 'Só abro mini página que está dentro da sua pasta pessoal.' };
  if (!EXT_HTML.test(real)) return { ok: false, naoEMini: true, erro: 'Só arquivo .html abre como mini página.' };
  if (!st.isFile()) return { ok: false, erro: 'Não é um arquivo comum.' };
  if (naNuvem(real, casa, path) && soNaNuvem(st)) return { ok: false, naoEMini: true, naoBaixado: true, erro: 'O arquivo está só na nuvem (não baixado).' };
  if (st.size > TETO_ARQUIVO) return { ok: false, erro: 'O arquivo é grande demais para uma mini página (' + Math.ceil(st.size / 1024) + ' KB).' };
  const inicio = Buffer.from(INICIO_DA_CASCA, 'utf8');
  if (st.size < inicio.length) return { ok: false, naoEMini: true, erro: 'Este .html não é uma mini página salva pelo Cockpit.' };
  let fh = null;
  try {
    fh = await fsp.open(real, flagsDeLeitura(fs));
    const fst = await fh.stat();
    if (!fst.isFile()) return { ok: false, erro: 'Não é um arquivo comum.' };
    if (fst.size > TETO_ARQUIVO) return { ok: false, erro: 'O arquivo é grande demais para uma mini página (' + Math.ceil(fst.size / 1024) + ' KB).' };
    const buf = Buffer.alloc(fst.size + 1);
    // 1º: só o começo
    let lidos = 0;
    while (lidos < Math.min(BYTES_DO_COMECO, buf.length)) {
      const { bytesRead } = await fh.read(buf, lidos, Math.min(BYTES_DO_COMECO, buf.length) - lidos, lidos);
      if (!bytesRead) break;
      lidos += bytesRead;
    }
    if (lidos < inicio.length || !buf.subarray(0, inicio.length).equals(inicio)) return { ok: false, naoEMini: true, erro: 'Este .html não é uma mini página salva pelo Cockpit.' };
    // 2º: é a casca — o resto
    for (;;) {
      const { bytesRead } = await fh.read(buf, lidos, buf.length - lidos, lidos);
      if (!bytesRead) break;
      lidos += bytesRead;
      if (lidos > fst.size) return { ok: false, erro: 'O arquivo mudou enquanto eu lia.' };
    }
    const r = extrairDaCasca(buf.subarray(0, lidos).toString('utf8'));
    if (!r.ok) return r;
    return { ok: true, real, html: r.html, titulo: r.titulo, variante: r.variante, id: idDaMemoria(real) };
  } catch (e) {
    return { ok: false, erro: e && e.code === 'ELOOP' ? 'O arquivo é um atalho.' : 'Não consegui ler o arquivo (' + String((e && e.code) || (e && e.message) || e) + ').' };
  } finally { if (fh) { try { await fh.close(); } catch {} } }
}

/* a memória de cada arquivo: partição persistente própria e host estável no esquema (a origem não
   muda entre aberturas, senão o localStorage some). Pelo caminho REAL: o mesmo arquivo aberto por
   um atalho dentro da home dá a mesma memória. 16 letras de hex = 64 bits, curto e sem colisão. */
const idDaMemoria = (real) => crypto.createHash('sha256').update(String(real)).digest('hex').slice(0, 16);
const PREFIXO_PARTICAO_ARQUIVO = 'persist:mini-';
const particaoDoArquivo = (id) => PREFIXO_PARTICAO_ARQUIVO + id;
const hostDoArquivo = (id) => 'f' + id;
const ID_DA_MEMORIA = /^[0-9a-f]{16}$/;

/* onde salvar: <pasta do chat>/Mini Páginas se a pasta é uma pasta de verdade DENTRO da home
   (não a home em si); senão ~/Downloads/Mini Páginas. A pasta vem da tela: conferida aqui. */
function pastaDeSalvar(cwd, { home, fs = fsPadrao, path = pathPadrao } = {}) {
  const reserva = { pasta: path.join(home || '', 'Downloads', PASTA_NOME), doProjeto: false };
  const c = typeof cwd === 'string' ? cwd : '';
  if (!home || !c || /^vps:/i.test(c) || !path.isAbsolute(c) || /[\u0000-\u001f]/.test(c)) return reserva;
  try {
    const real = realNoDisco(fs, c), casa = realNoDisco(fs, home);
    if (real !== casa && real.startsWith(casa + path.sep) && fs.statSync(real).isDirectory()) return { pasta: path.join(real, PASTA_NOME), doProjeto: true };
  } catch { /* pasta que não existe mais: Downloads */ }
  return reserva;
}

/* ---------- as travas da SESSÃO, num lugar só ----------
   Vale para a sessão da memória ('mini-pagina', a mini página que veio da IA) e para CADA partição
   persistente de mini página reaberta de arquivo ('persist:mini-<id>'). Uma função, as mesmas
   travas, na mesma ordem: o teste (tests/leva13-g3-arquivo*.cjs) compara as duas listas e roda o
   ataque inteiro nas duas. Devolve { pronta, travas } — pronta resolve com a sessão depois do proxy.
   dep: atender(req) responde o esquema; permitido(url) diz o que a rede deixa passar; bloquear(tipo, url)
   anota o que foi barrado; anotar(onde, e) registra erro. */
const TRAVAS_DA_SESSAO = Object.freeze(['permissao-pedido', 'permissao-consulta', 'permissao-aparelho', 'hid', 'usb', 'serial', 'download', 'rede', 'esquema', 'corretor', 'proxy']);
function trancarSessao(s, { atender, permitido, bloquear = () => {}, anotar = () => {} }) {
  const travas = [];
  const feito = (nome) => travas.push(nome);
  s.setPermissionRequestHandler((_wc, perm, responderPedido) => { bloquear('permissao', perm); responderPedido(false); });
  feito('permissao-pedido');
  s.setPermissionCheckHandler(() => false);
  feito('permissao-consulta');
  if (typeof s.setDevicePermissionHandler === 'function') s.setDevicePermissionHandler(() => false);
  feito('permissao-aparelho');
  s.on('select-hid-device', (e, _d, cb) => { e.preventDefault(); bloquear('aparelho', 'hid'); try { cb(); } catch {} });
  feito('hid');
  s.on('select-usb-device', (e, _d, cb) => { e.preventDefault(); bloquear('aparelho', 'usb'); try { cb(); } catch {} });
  feito('usb');
  s.on('select-serial-port', (e, _l, _wc, cb) => { e.preventDefault(); bloquear('aparelho', 'serial'); try { cb(''); } catch {} });
  feito('serial');
  s.on('will-download', (e, item) => { bloquear('download', item && typeof item.getURL === 'function' ? item.getURL() : ''); try { e.preventDefault(); } catch {} });
  feito('download');
  s.webRequest.onBeforeRequest((d, cb) => {
    const ok = permitido(d && d.url);
    if (!ok) bloquear('rede', d && d.url);
    cb({ cancel: !ok });
  });
  feito('rede');
  s.protocol.handle(ESQUEMA, atender);   // o esquema só existe DENTRO desta sessão
  feito('esquema');
  if (typeof s.setSpellCheckerEnabled === 'function') { try { s.setSpellCheckerEnabled(false); } catch {} }
  feito('corretor');
  const proxy = typeof s.setProxy === 'function' ? s.setProxy({ proxyRules: PROXY_MORTO, proxyBypassRules: '<-loopback>' }) : null;
  feito('proxy');
  const pronta = Promise.resolve(proxy).then(() => s, (e) => { anotar('mini:proxy', e); return s; });
  return { pronta, travas: Object.freeze(travas) };
}

/* ---------- as memórias guardadas (uma partição por arquivo) ----------
   Registro em <dados>/mini-paginas-memoria.json: { versao: 1, itens: { <id>: { usado, nome } } }.
   No máximo `max` (50): ao passar, a usada há mais tempo é APAGADA (dados da partição). Partição
   que nem foi carregada nesta abertura do app some do disco (a pasta Partitions/mini-<id>); a
   carregada é limpa pelo clearStorageData (apagar a pasta debaixo de uma sessão viva quebraria).
   Pasta mini-<id> que sobrou sem registro (o app caiu no meio) é apagada no primeiro uso.
   carregada(id) → a sessão se ela já foi aberta nesta execução, senão null. */
const ARQUIVO_REGISTRO = 'mini-paginas-memoria.json';
const MAX_MEMORIAS = 50;
function criarRegistroDeMemorias({ pasta, max = MAX_MEMORIAS, fs = fsPadrao, path = pathPadrao, agora = () => Date.now(), carregada = () => null, anotar = () => {} } = {}) {
  const arquivo = pasta ? path.join(pasta, ARQUIVO_REGISTRO) : '';
  const particoes = pasta ? path.join(pasta, 'Partitions') : '';
  let itens = null;
  /* as pastas mini-<id> que existem em Partitions: [{ id, usado (mtime da pasta) }] */
  function pastasNoDisco() {
    const r = [];
    let nomes = [];
    try { nomes = fs.readdirSync(particoes); } catch { return r; }   // sem Partitions ainda
    for (const n of nomes) {
      const m = /^mini-([0-9a-f]{16})$/.exec(n);
      if (!m) continue;
      let usado = 0;
      try { usado = fs.statSync(path.join(particoes, n)).mtimeMs; } catch {}
      r.push({ id: m[1], usado: Number.isFinite(usado) ? usado : 0 });
    }
    return r;
  }
  /* auditoria do acréscimo (achado 2): o registro corrompido, ilegível ou sumido virava "registro
     vazio" e a varredura de sobras apagava TODAS as memórias. Agora a varredura só roda quando o
     registro foi LIDO direito. Se ele não abre: o arquivo ruim é guardado ao lado
     (.corrompido-<data>) e o registro é refeito pelas pastas que existem (usado = mtime da pasta),
     sem apagar nada. Sem arquivo (ENOENT) e com pastas mini-*: também refaz, sem apagar. */
  function ler() {
    if (itens) return itens;
    itens = Object.create(null);
    if (!arquivo) return itens;
    let lido = false, sumiu = false;
    try {
      const j = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      if (!j || typeof j !== 'object' || !j.itens || typeof j.itens !== 'object' || Array.isArray(j.itens)) throw new Error('registro sem itens');
      for (const [id, v] of Object.entries(j.itens)) if (ID_DA_MEMORIA.test(id) && v && Number.isFinite(v.usado)) itens[id] = { usado: v.usado, nome: String(v.nome || '').slice(0, 200) };
      lido = true;
    } catch (e) {
      sumiu = !!(e && e.code === 'ENOENT');
      if (!sumiu) anotar('mini:registro-ruim', e);
    }
    const noDisco = pastasNoDisco();
    if (lido) {
      // sobras: pasta mini-<id> sem registro e que não está carregada (o app caiu no meio)
      for (const p of noDisco) if (!itens[p.id] && !carregada(p.id)) apagarPasta(p.id);
      return itens;
    }
    if (sumiu && !noDisco.length) return itens;   // primeiro uso de verdade: nada a refazer
    if (!sumiu) {
      const quando = new Date(agora()).toISOString().replace(/[:.]/g, '-');
      try { fs.renameSync(arquivo, arquivo + '.corrompido-' + quando); } catch (e) { anotar('mini:registro-guardar', e); }
    }
    for (const p of noDisco) itens[p.id] = { usado: p.usado, nome: '' };
    gravar();
    return itens;
  }
  /* atômico: escreve num temporário, força para o disco e só então troca pelo nome certo. Uma queda
     no meio deixa o registro antigo inteiro (ou o novo inteiro), nunca um pedaço. */
  function gravar() {
    if (!arquivo) return;
    const tmp = arquivo + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    let fd = null;
    try {
      fs.mkdirSync(pasta, { recursive: true });
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeSync(fd, JSON.stringify({ versao: 1, itens }, null, 1));
      try { fs.fsyncSync(fd); } catch {}
      fs.closeSync(fd); fd = null;
      fs.renameSync(tmp, arquivo);
    } catch (e) {
      anotar('mini:registro', e);
      if (fd != null) { try { fs.closeSync(fd); } catch {} }
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  }
  function apagarPasta(id) {
    if (!particoes || !ID_DA_MEMORIA.test(id)) return;
    try { fs.rmSync(path.join(particoes, 'mini-' + id), { recursive: true, force: true }); } catch (e) { anotar('mini:apagar-pasta', e); }
  }
  /* esquece um id: tira do registro e apaga o que a página guardou */
  function esquecer(id) { esquecerSemGravar(id); gravar(); }
  function esquecerSemGravar(id) {
    const it = ler();
    delete it[id];
    const ses = carregada(id);
    if (ses) {
      try { const p = ses.clearStorageData(); if (p && p.catch) p.catch(() => {}); } catch (e) { anotar('mini:esquecer', e); }
      try { const p = ses.clearCache && ses.clearCache(); if (p && p.catch) p.catch(() => {}); } catch {}
    } else apagarPasta(id);
  }
  /* abriu agora: marca o uso e, se passou do teto, esquece as mais velhas (nunca a de agora) */
  function usar(id, nome) {
    if (!ID_DA_MEMORIA.test(id)) return [];
    const it = ler();
    it[id] = { usado: agora(), nome: String(nome || '').slice(0, 200) };
    const fora = [];
    const ids = Object.keys(it).filter((k) => k !== id).sort((a, b) => it[a].usado - it[b].usado);
    while (ids.length + 1 > max) { const velho = ids.shift(); fora.push(velho); esquecerSemGravar(velho); }
    gravar();
    return fora;
  }
  return Object.freeze({ usar, esquecer, lista: () => ({ ...ler() }), arquivo, max });
}

function criarMiniPaginas(dep) {
  const {
    WebContentsView, BaseWindow, session, getWindow,
    emitir = () => {}, log = () => {}, revelar = () => {}, home = '', semJanela = false,
    fs = fsPadrao, path = pathPadrao, agora = () => Date.now(), atrasoMiniatura = 700,
    pastaDados = '', maxMemorias = MAX_MEMORIAS,
  } = dep || {};
  /* uma sessão por partição: 'mini-pagina' (memória, a da IA) e 'persist:mini-<id>' (uma por
     arquivo reaberto). Todas trancadas pelo MESMO trancarSessao. */
  const sessoes = new Map();  // partição -> { ses, pronta, travas, persistente }
  const limpezas = new Map();  // partição -> a promessa do "apagar memória" em curso nela
  let atual = null;           // a única mini página aberta: { paneId, chave, ficha, url, html, view, wc, ses, onde, grande, ... }
  const bloqueios = [];       // o que foi barrado (as últimas 200): para o log e para o teste
  /* auditoria do acréscimo (achado 3): fechar o visor (cartão de aprovação, trocar de aba) DURANTE a
     espera da sessão na 1ª abertura deixava a vista nascer depois, órfã e visível por cima do app.
     Geração por painel: fechar(paneId) sobe a do painel; fecharTodos (e fechar sem painel) sobe a
     geral; cada abertura nova sobe a sequência (a mais nova ganha). abrirVista anota as três antes
     da espera e, se alguma mudou, desiste sem criar nem mostrar nada: { ok: false, cancelado }. */
  const geracoes = new Map();  // paneId -> número
  let geracaoGeral = 0, sequencia = 0;
  const marcarGeracao = (k) => ({ k, painel: geracoes.get(k) || 0, geral: geracaoGeral, seq: ++sequencia });
  const cancelada = (g) => (geracoes.get(g.k) || 0) !== g.painel || geracaoGeral !== g.geral || sequencia !== g.seq;
  const CANCELADO = Object.freeze({ ok: false, erro: 'cancelado', cancelado: true });

  const anotar = (onde, e) => { try { log(onde, e); } catch { /* registrar não pode derrubar */ } };
  const avisar = (dados) => { try { emitir(dados); } catch (e) { anotar('mini:avisar', e); } };
  const viva = (w) => (w && !w.isDestroyed() ? w : null);
  // janela do app que serve ao painel (F3: cada janela tem os seus paineis). Um getWindow que ignora
  // o argumento continua entregando a janela unica de sempre.
  const janelaDoPainel = (paneId) => { try { return viva(getWindow && getWindow(paneId)); } catch (e) { anotar('mini:janela', e); return null; } };
  // a janela em que esta mini abriu; se ela sumiu, pergunta de novo a quem manda
  const janelaDe = (rec) => (rec && viva(rec.janela)) || janelaDoPainel(rec && rec.paneId);
  const vivo = (rec) => !!rec && !!rec.wc && !rec.wc.isDestroyed();
  const bloquear = (tipo, url) => {
    bloqueios.push({ tipo, url: String(url == null ? '' : url).slice(0, 300) });
    if (bloqueios.length > 200) bloqueios.shift();
  };

  /* só a página aberta agora (a URL exata dela, e só na sessão dela) e o que não sai do processo
     (data:, blob:). ses ausente = não confere a sessão (para quem pergunta de fora). */
  function permitido(url, ses) {
    const u = String(url || '');
    if (atual && u === atual.url && (!ses || atual.ses === ses)) return true;
    return /^(data|blob):/i.test(u) || /^about:(blank|srcdoc)$/i.test(u);
  }

  function responder(req, ses) {
    const u = String((req && req.url) || '');
    if (atual && atual.ses === ses && u === atual.url && (!req.method || req.method === 'GET')) {
      return new Response(atual.html, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': CSP,
          'permissions-policy': PERMISSOES_FORA,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'x-dns-prefetch-control': 'off',   // sem pré-busca de DNS (o nome de um site não sai nem como consulta)
          'cache-control': 'no-store',
        },
      });
    }
    bloquear('esquema', u);
    return new Response('', { status: 404, headers: { 'content-type': 'text/plain' } });
  }

  /* ---------- as sessões: montadas no primeiro uso (o Electron só entrega depois do ready) ---------- */
  function sessaoDe(particao) {
    const ja = sessoes.get(particao);
    if (ja) return ja;
    const s = session.fromPartition(particao);
    const t = trancarSessao(s, { atender: (req) => responder(req, s), permitido: (url) => permitido(url, s), bloquear, anotar });
    const rec = { ses: s, pronta: t.pronta, travas: t.travas, persistente: particao.startsWith('persist:') };
    sessoes.set(particao, rec);
    return rec;
  }
  const sessaoDaMini = () => sessaoDe(PARTICAO).pronta;
  // a partição persistente de um id, se já foi aberta nesta execução (o registro não carrega nada à toa)
  const carregada = (id) => { const r = sessoes.get(particaoDoArquivo(id)); return r ? r.ses : null; };
  const registro = criarRegistroDeMemorias({ pasta: pastaDados, max: maxMemorias, fs, path, agora, carregada, anotar });

  /* ---------- a vista ---------- */
  function aplicar(rec) {
    if (!vivo(rec) || rec.onde !== 'visor') return;
    const mostrar = !!(rec.querVisivel && rec.rect && !rec.erro);
    if (rec.rect) {
      let z = 1;
      try { const w = janelaDe(rec); z = (w && w.webContents.getZoomFactor()) || 1; } catch {}
      const r = rec.rect;
      rec.view.setBounds({ x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.max(0, Math.round(r.width * z)), height: Math.max(0, Math.round(r.height * z)) });
      if (typeof rec.view.setBorderRadius === 'function') { try { rec.view.setBorderRadius(Math.round(RAIO_DO_VISOR * z)); } catch {} }
    }
    if (mostrar !== rec.mostrando) {
      rec.mostrando = mostrar;
      try { rec.view.setVisible(mostrar); } catch (e) { anotar('mini:visivel', e); }
      if (!mostrar) devolverFoco(rec);
    }
  }
  function devolverFoco(rec) {
    try {
      const w = janelaDe(rec);
      if (w && vivo(rec) && rec.wc.isFocused() && w.webContents) w.webContents.focus();
    } catch (e) { anotar('mini:foco', e); }
  }

  function travar(rec) {
    const wc = rec.wc;
    const recusar = (tipo) => (ev, url) => { try { ev.preventDefault(); } catch {} bloquear(tipo, (ev && ev.url) || url); };
    wc.on('will-navigate', recusar('navegar'));
    wc.on('will-redirect', recusar('navegar'));
    wc.on('will-frame-navigate', (ev) => {
      const url = String((ev && ev.url) || '');
      if (ev && !ev.isMainFrame && /^about:(blank|srcdoc)$/i.test(url)) return;
      try { ev.preventDefault(); } catch {}
      bloquear('navegar', url);
    });
    wc.setWindowOpenHandler((d) => { bloquear('janela', d && d.url); return { action: 'deny' }; });
    wc.on('will-attach-webview', (ev) => { ev.preventDefault(); bloquear('webview', ''); });
    wc.on('will-prevent-unload', (ev) => ev.preventDefault());   // "quer mesmo sair?" não segura o fechar
    wc.on('select-bluetooth-device', (ev, _l, cb) => { ev.preventDefault(); bloquear('aparelho', 'bluetooth'); try { cb(''); } catch {} });
    try { wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); } catch (e) { anotar('mini:webrtc', e); }
  }

  function ligarEventos(rec) {
    const wc = rec.wc;
    travar(rec);
    wc.on('did-finish-load', () => {
      if (atual !== rec || rec.apagando) return;
      rec.erro = '';
      clearTimeout(rec.tMiniatura);
      rec.tMiniatura = setTimeout(() => miniatura(rec), atrasoMiniatura);
    });
    wc.on('did-fail-load', (_ev, codigo, descricao, _url, principal) => {
      if (!principal || codigo === -3 || atual !== rec || rec.apagando) return;
      rec.erro = String(descricao || 'ERR_FAILED');
      aplicar(rec);
      avisar({ tipo: 'erro', paneId: rec.paneId, chave: rec.chave, ficha: rec.ficha, erro: 'A mini página não abriu (' + rec.erro + ').' });
    });
    wc.on('render-process-gone', () => {
      if (atual !== rec) return;
      rec.erro = 'parou';
      aplicar(rec);
      avisar({ tipo: 'erro', paneId: rec.paneId, chave: rec.chave, ficha: rec.ficha, erro: 'A mini página parou de responder. Use ↻ para recarregar.' });
    });
    /* teclado com o foco na página: os atalhos do menu do Cockpit agiriam na TELA (⌘W fecharia o
       chat de trás, ⌘⌥R recarregaria o Cockpit). O before-input-event vem antes do menu. */
    wc.on('before-input-event', (ev, t) => {
      if (!t || t.type !== 'keyDown' || !t.meta || t.control) return;
      const k = String(t.key || '').toLowerCase();
      let feito = true;
      if (k === 'w' && !t.shift && !t.alt) {
        if (!t.isAutoRepeat) {
          if (rec.onde === 'grande') setImmediate(() => { if (atual === rec) descartar(rec, true); });
          else avisar({ tipo: 'tecla', tecla: 'fechar', paneId: rec.paneId, chave: rec.chave, ficha: rec.ficha });
        }
      } else if (k === 'r' || k === '®') { recarregarRec(rec); }
      else if (k === 'a' && !t.shift && !t.alt) wc.selectAll();
      else if (k === 'z' && !t.alt) { if (t.shift) wc.redo(); else wc.undo(); }
      else if (TECLAS_CALADAS.has(k)) { /* nada: só não deixa chegar na conversa */ }
      else feito = false;
      if (feito) ev.preventDefault();
    });
  }

  // a "fotinha" da página para o cartão da conversa (uma vez por carga, se a vista apareceu)
  function miniatura(rec) {
    if (atual !== rec || !vivo(rec) || rec.miniaturaFeita || !rec.mostrando) return;
    let p;
    try { p = rec.wc.capturePage(); } catch (e) { anotar('mini:miniatura', e); return; }
    Promise.resolve(p).then((img) => {
      if (atual !== rec || !img || img.isEmpty()) return;
      const t = img.getSize();
      const menor = t.width > 640 ? img.resize({ width: 640, quality: 'good' }) : img;
      rec.miniaturaFeita = true;
      avisar({ tipo: 'miniatura', paneId: rec.paneId, chave: rec.chave, ficha: rec.ficha, imagem: menor.toDataURL() });
    }).catch((e) => anotar('mini:miniatura', e));
  }

  function carregar(rec) {
    rec.erro = '';
    rec.miniaturaFeita = false;
    try {
      const p = rec.wc.loadURL(rec.url);
      if (p && typeof p.catch === 'function') p.catch(() => {});   // o did-fail-load já conta
    } catch (e) { anotar('mini:carregar', e); }
  }
  function recarregarRec(rec) {
    if (!vivo(rec)) return;
    rec.miniaturaFeita = false;
    if (rec.erro) { carregar(rec); aplicar(rec); } else rec.wc.reload();
  }

  /* leva a vista para uma janela própria, grande. A mesma vista: o estado da página continua. */
  function irParaGrande(rec) {
    if (!BaseWindow) return false;
    const w = janelaDe(rec);
    if (w && rec.onde === 'visor') { devolverFoco(rec); try { w.contentView.removeChildView(rec.view); } catch (e) { anotar('mini:soltar', e); } }
    let bw;
    try {
      bw = new BaseWindow({ width: 1180, height: 820, minWidth: 360, minHeight: 300, show: false, title: rec.titulo + ' · Mini página', backgroundColor: '#ffffff' });
    } catch (e) { anotar('mini:grande', e); return false; }
    rec.grande = bw;
    rec.onde = 'grande';
    bw.contentView.addChildView(rec.view);
    const ajustar = () => {
      if (bw.isDestroyed()) return;
      const b = bw.getContentBounds();
      try { rec.view.setBounds({ x: 0, y: 0, width: b.width, height: b.height }); } catch {}
    };
    bw.on('resize', ajustar);
    ajustar();
    if (typeof rec.view.setBorderRadius === 'function') { try { rec.view.setBorderRadius(0); } catch {} }
    try { rec.view.setVisible(true); } catch {}
    rec.mostrando = true;
    bw.on('closed', () => { if (atual === rec) descartar(rec, true); });
    if (!semJanela) { try { bw.show(); bw.focus(); } catch {} }
    try { rec.wc.focus(); } catch {}
    return true;
  }

  // tira da janela e DESTRÓI: cada mini página é um processo
  function descartar(rec, avisarTela) {
    if (!rec) return;
    if (atual === rec) atual = null;
    clearTimeout(rec.tMiniatura);
    const w = janelaDe(rec);
    if (rec.onde === 'visor' && w) {
      devolverFoco(rec);
      try { w.contentView.removeChildView(rec.view); } catch (e) { anotar('mini:remover', e); }
    }
    const bw = rec.grande;
    rec.grande = null;
    if (bw && !bw.isDestroyed()) {
      try { bw.contentView.removeChildView(rec.view); } catch {}
      try { bw.destroy(); } catch (e) { anotar('mini:grande-fechar', e); }
    }
    try { if (rec.wc && !rec.wc.isDestroyed()) rec.wc.close(); } catch (e) { anotar('mini:fechar', e); }
    if (rec.persistente) {
      // mini página de arquivo: a memória FICA (é o pedido), e vai para o disco agora, não daqui a pouco
      try { if (rec.ses && typeof rec.ses.flushStorageData === 'function') rec.ses.flushStorageData(); } catch (e) { anotar('mini:guardar', e); }
    } else if (rec.ses && typeof rec.ses.clearStorageData === 'function') {
      // a da IA: o que a página guardou (localStorage, IndexedDB) sai junto, nada sobra na memória
      try { const p = rec.ses.clearStorageData({ origin: rec.url.replace(/\/$/, '') }); if (p && p.catch) p.catch(() => {}); } catch {}
    }
    if (avisarTela) avisar({ tipo: 'fechou', paneId: rec.paneId, chave: rec.chave, ficha: rec.ficha });
  }

  /* ---------- a API (a tela chama pelo main, sempre com o id do painel) ---------- */
  /* a mini página que veio da IA: sessão da memória, host aleatório a cada abertura */
  async function abrir(paneId, d) {
    const k = painelValido(paneId);
    if (!k) return { ok: false, erro: 'Painel inválido.' };
    const v = conferirHtml(d.html);
    if (!v.ok) return v;
    const chave = typeof d.chave === 'string' && /^[\w-]{1,64}$/.test(d.chave) ? d.chave : '';
    const ficha = 'm' + crypto.randomBytes(12).toString('hex');
    return abrirVista(k, d, { html: v.html, titulo: v.titulo, chave, ficha, host: ficha, particao: PARTICAO });
  }

  /* a mini página SALVA, reaberta do arquivo: o main lê e confere (lerArquivoDeMini), a partição
     é persistente e só dela, o host é estável. A memória fica entre as aberturas.
     Checagem das correções (20/10): a tela já tirou o visor da anterior quando pede; se a leitura
     falhasse (o arquivo mudou entre o clique e aqui), a anterior ficava viva por cima do chat, sem
     visor. Por isso a anterior sai ANTES de ler, e a sequência sobe (uma abertura ainda esperando
     a sessão também desiste: a vez é desta). */
  async function abrirArquivo(paneId, d) {
    const k = painelValido(paneId);
    if (!k) return { ok: false, erro: 'Painel inválido.' };
    ++sequencia;
    if (atual) descartar(atual, true);
    const a = lerArquivoDeMini(d.caminho, { home, fs, path });
    if (!a.ok) return { ok: false, erro: a.erro, naoEMini: !!a.naoEMini };
    const ficha = 'a' + crypto.randomBytes(12).toString('hex');   // esta abertura (os avisos); o host é o do arquivo
    const r = await abrirVista(k, d, {
      html: a.html, titulo: a.titulo, chave: hostDoArquivo(a.id), ficha, host: hostDoArquivo(a.id),
      particao: particaoDoArquivo(a.id), caminho: a.real, id: a.id,
    });
    if (r.ok) {
      registro.usar(a.id, path.basename(a.real));
      Object.assign(r, { chave: hostDoArquivo(a.id), caminho: a.real, html: a.html, deArquivo: true });
    }
    return r;
  }

  // paineis com abertura esperando (sessao, limpeza): fecharTodos(filtro) precisa saber quais cancelar
  const emAndamento = new Map();   // paneId -> quantas aberturas
  async function abrirVista(k, d, spec) {
    const g = marcarGeracao(k);
    emAndamento.set(k, (emAndamento.get(k) || 0) + 1);
    try {
      return await abrirVistaNaJanela(k, d, spec, g);
    } finally {
      const n = (emAndamento.get(k) || 1) - 1;
      if (n > 0) emAndamento.set(k, n); else emAndamento.delete(k);
    }
  }
  async function abrirVistaNaJanela(k, d, spec, g) {
    const grande = d.grande === true && !!BaseWindow;
    if (!janelaDoPainel(k)) return { ok: false, erro: 'A janela do Cockpit não está pronta.' };
    // uma por vez: a de antes sai (e a tela dela é avisada) antes da nova nascer
    if (atual) descartar(atual, true);
    const sr = sessaoDe(spec.particao);
    await sr.pronta;
    /* checagem das correções (20/10): reabrir o mesmo arquivo durante o "apagar memória" fazia a
       limpeza atingir a página NOVA (mesma partição), que tinha lido o valor velho e o gravava de
       novo. A abertura espera a limpeza daquela partição terminar; só então a página nasce. */
    for (let l = limpezas.get(spec.particao); l; l = limpezas.get(spec.particao)) {
      await l;
      if (cancelada(g)) return { ...CANCELADO };
    }
    // fecharam o visor (ou abriram outra) enquanto a sessão se armava: nada nasce
    if (cancelada(g)) return { ...CANCELADO };
    const w = janelaDoPainel(k);
    if (!w) return { ok: false, erro: 'A janela do Cockpit não está pronta.' };
    if (atual) descartar(atual, true);   // defesa: a vez é desta
    let view;
    try {
      view = new WebContentsView({ webPreferences: { ...PREFERENCIAS, partition: spec.particao } });
    } catch (e) { anotar('mini:abrir', e); return { ok: false, erro: 'Não consegui abrir a mini página.' }; }
    const rec = {
      paneId: k, janela: w, chave: spec.chave, ficha: spec.ficha, url: ESQUEMA + '://' + spec.host + '/', html: comCsp(spec.html), titulo: spec.titulo,
      ses: sr.ses, persistente: sr.persistente, caminho: spec.caminho || '', id: spec.id || '',
      view, wc: view.webContents, rect: null, querVisivel: false, mostrando: true, onde: 'visor', grande: null, erro: '',
      particao: spec.particao,
    };
    atual = rec;
    try {
      try { view.setBackgroundColor('#ffffff'); } catch {}
      ligarEventos(rec);
      if (!grande || !irParaGrande(rec)) {
        rec.onde = 'visor';
        w.contentView.addChildView(view);
        const r = retangulo(d.rect);
        if (r) rec.rect = r;
        rec.querVisivel = d.visivel !== false;
        aplicar(rec);
      }
      carregar(rec);
      if (rec.onde === 'visor' && rec.mostrando) { try { rec.wc.focus(); } catch {} }
    } catch (e) {
      anotar('mini:abrir', e);
      descartar(rec, false);
      return { ok: false, erro: 'Não consegui abrir a mini página.' };
    }
    return { ok: true, ficha: spec.ficha, titulo: spec.titulo, onde: rec.onde };
  }

  /* "apagar memória desta mini página": tudo o que ela guardou (localStorage, IndexedDB, cache) sai,
     e ela recarrega do zero. Só a de arquivo (a da IA já não guarda nada).
     Auditoria do acréscimo (achado 4): limpar com a página VIVA não adiantava — o pagehide e um
     setInterval dela gravavam de novo logo depois. Por isso: (1) a página sai (about:blank, e
     espera: o pagehide roda aqui, ANTES da limpeza; os relógios dela morrem); (2) limpa TODOS os
     tipos (clearStorageData sem filtro) e o cache; (3) só então carrega de novo. */
  const PRAZO_BRANCO = 3000;
  function irParaBranco(rec) {
    if (!vivo(rec)) return Promise.resolve();   // já fechada (fechar no meio): nada a tirar da frente
    return new Promise((ok) => {
      let feito = false;
      const fim = () => { if (!feito) { feito = true; clearTimeout(t); ok(); } };
      const t = setTimeout(fim, PRAZO_BRANCO);   // não prende o "apagar" se o about:blank não responder
      try {
        const p = rec.wc.loadURL('about:blank');
        if (p && typeof p.then === 'function') p.then(fim, fim); else fim();
      } catch (e) { anotar('mini:apagar-branco', e); fim(); }
    });
  }
  async function apagarMemoria(paneId) {
    const rec = doPainel(paneId);   // no visor ou na tela grande
    if (!rec || !rec.persistente) return { ok: false, erro: 'Esta mini página não guarda memória.' };
    // a abertura nova desta partição (fechar e reabrir no meio) espera esta promessa (abrirVista)
    const limpeza = limparMemoria(rec);
    const pendente = limpeza.then(() => {}, () => {});
    limpezas.set(rec.particao, pendente);
    try { return await limpeza; } finally { if (limpezas.get(rec.particao) === pendente) limpezas.delete(rec.particao); }
  }
  async function limparMemoria(rec) {
    rec.apagando = true;   // o did-finish-load do about:blank não conta (nem miniatura, nem erro)
    clearTimeout(rec.tMiniatura);
    try {
      await irParaBranco(rec);
      await new Promise((r) => setTimeout(r, 50));   // o que o pagehide mandou chega ao armazenamento antes da limpeza
      await rec.ses.clearStorageData();   // sem filtro = todos os tipos (localStorage, IndexedDB, cookies, cache storage, service worker...)
      if (typeof rec.ses.clearCache === 'function') await rec.ses.clearCache();
    } catch (e) {
      anotar('mini:apagar-memoria', e);
      rec.apagando = false;
      if (atual === rec && vivo(rec)) { carregar(rec); aplicar(rec); }   // a página volta, mesmo sem apagar
      return { ok: false, erro: 'Não consegui apagar a memória.' };
    }
    rec.apagando = false;
    if (atual === rec && vivo(rec)) { rec.miniaturaFeita = false; carregar(rec); aplicar(rec); }
    return { ok: true };
  }
  // "mostrar no Finder" da mini página de arquivo: o caminho é o que o main leu, nunca o da tela
  function mostrarNoFinder(paneId) {
    const rec = doPainel(paneId);
    if (!rec || !rec.caminho) return { ok: false, erro: 'Esta mini página não veio de um arquivo.' };
    try { revelar(rec.caminho); } catch (e) { anotar('mini:revelar', e); return { ok: false, erro: 'Não consegui mostrar no Finder.' }; }
    return { ok: true };
  }

  const doPainel = (paneId) => { const k = painelValido(paneId); return k && atual && atual.paneId === k && vivo(atual) ? atual : null; };

  function posicionar(paneId, rect, visivel) {
    const rec = doPainel(paneId);
    if (!rec || rec.onde !== 'visor') return { ok: false };
    const r = retangulo(rect);
    if (r) rec.rect = r;
    rec.querVisivel = !!visivel;
    aplicar(rec);
    return { ok: true };
  }
  function recarregar(paneId) {
    const rec = doPainel(paneId);
    if (!rec) return { ok: false };
    recarregarRec(rec);
    return { ok: true };
  }
  function telaGrande(paneId) {
    const rec = doPainel(paneId);
    if (!rec) return { ok: false, erro: 'A mini página não está aberta.' };
    if (rec.onde === 'grande') { if (rec.grande && !semJanela) { try { rec.grande.focus(); } catch {} } return { ok: true, onde: 'grande' }; }
    return irParaGrande(rec) ? { ok: true, onde: 'grande' } : { ok: false, erro: 'Não consegui abrir a tela grande.' };
  }
  function fechar(paneId) {
    const k = painelValido(paneId);
    if (k) geracoes.set(k, (geracoes.get(k) || 0) + 1); else geracaoGeral++;   // a abertura em curso deste painel desiste
    if (atual && (!k || atual.paneId === k)) descartar(atual, false);
    return { ok: true };
  }
  /* sem filtro: fecha tudo (como sempre). Com filtro(paneId) -> bool (F3: fechar uma janela extra):
     fecha `atual` so se o painel dela passa, e as aberturas ainda esperando desses paineis desistem
     (sobe a geracao de cada um); as dos outros paineis seguem. */
  function fecharTodos(filtro) {
    if (typeof filtro !== 'function') { geracaoGeral++; if (atual) descartar(atual, false); return; }
    const passa = (k) => { try { return !!filtro(k); } catch (e) { anotar('mini:filtro', e); return false; } };
    for (const k of [...emAndamento.keys()]) if (passa(k)) geracoes.set(k, (geracoes.get(k) || 0) + 1);
    if (atual && passa(atual.paneId)) descartar(atual, false);
  }

  function salvar(d) {
    const v = conferirHtml(d.html);
    if (!v.ok) return v;
    const { pasta, doProjeto } = pastaDeSalvar(d.cwd, { home, fs, path });
    try {
      fs.mkdirSync(pasta, { recursive: true });
      const st = fs.lstatSync(pasta);
      if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, erro: 'A pasta "' + PASTA_NOME + '" não é uma pasta comum.' };
      const titulo = typeof d.titulo === 'string' && d.titulo.trim() ? d.titulo.slice(0, 200) : v.titulo;
      const conteudo = cascaParaSalvar(v.html, v.titulo);
      for (let tentativa = 0; tentativa < 5; tentativa++) {
        const nome = nomeDoArquivo(titulo, agora(), 'html', (n) => fs.existsSync(path.join(pasta, n)));
        const arquivo = path.join(pasta, nome);
        try {
          fs.writeFileSync(arquivo, conteudo, { flag: 'wx', mode: 0o644 });   // wx: nunca pisa em arquivo que já existe
        } catch (e) { if (e && e.code === 'EEXIST') continue; throw e; }
        try { revelar(arquivo); } catch (e) { anotar('mini:revelar', e); }
        return { ok: true, arquivo, nome, pasta, doProjeto };
      }
      return { ok: false, erro: 'Não achei um nome livre para o arquivo.' };
    } catch (e) {
      anotar('mini:salvar', e);
      return { ok: false, erro: 'Não consegui salvar (' + String((e && e.code) || (e && e.message) || e) + ').' };
    }
  }

  /* porta única do IPC: ação + painel + dados. Ação desconhecida não faz nada. */
  function pedido(acao, paneId, dados) {
    const d = dados && typeof dados === 'object' ? dados : {};
    switch (acao) {
      case 'abrir': return abrir(paneId, d).catch((e) => { anotar('mini:abrir', e); return { ok: false, erro: 'Não consegui abrir a mini página.' }; });
      case 'abrirArquivo': return abrirArquivo(paneId, d).catch((e) => { anotar('mini:abrir', e); return { ok: false, erro: 'Não consegui abrir a mini página.' }; });
      case 'apagarMemoria': return apagarMemoria(paneId).catch((e) => { anotar('mini:apagar-memoria', e); return { ok: false, erro: 'Não consegui apagar a memória.' }; });
      case 'mostrarNoFinder': return mostrarNoFinder(paneId);
      case 'posicionar': return posicionar(paneId, d.rect, d.visivel);
      case 'recarregar': return recarregar(paneId);
      case 'grande': return telaGrande(paneId);
      case 'fechar': return fechar(paneId);
      case 'salvar': return salvar(d);
      default: return { ok: false, erro: 'Pedido desconhecido.' };
    }
  }

  return Object.freeze({
    pedido, abrir, abrirArquivo, posicionar, recarregar, telaGrande, fechar, fecharTodos, salvar, apagarMemoria, mostrarNoFinder,
    estado: () => ({ aberta: !!atual, onde: atual ? atual.onde : '', url: atual ? atual.url : '', titulo: atual ? atual.titulo : '', paneId: atual ? atual.paneId : '', persistente: !!(atual && atual.persistente), caminho: atual ? atual.caminho : '', bloqueios: bloqueios.slice() }),
    webContentsAtual: () => (vivo(atual) ? atual.wc : null),
    // para o teste: as travas que cada sessão recebeu (a mesma lista, sempre)
    travas: () => Object.fromEntries([...sessoes].map(([p, r]) => [p, r.travas.slice()])),
    memorias: () => registro.lista(),
    permitido,
  });
}

/* o canal 'mini:pedido' do main: só a TELA do Cockpit (o webContents da janela principal) é
   atendida. Outro remetente — a própria mini página, o navegador interno, uma janela de print —
   recebe recusa e o pedido nem chega no criarMiniPaginas. (A guarda do seguranca-ipc.js já barra
   antes; esta é a segunda tranca, e a que o teste de unidade prova.) */
function canalDoPedido({ getWindowDoPainel, getWindow, minis }) {
  return function atender(e, acao, paneId, dados) {
    /* F3: com getWindowDoPainel, so a janela DONA do painel e atendida (a de outra janela do app,
       nao). Sem ele, a janela unica de hoje. */
    let w = null;
    try {
      if (typeof getWindowDoPainel === 'function') w = getWindowDoPainel(paneId);
      else if (typeof getWindow === 'function') w = getWindow();
    } catch { w = null; }
    if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed()) || !e || !e.sender || e.sender !== w.webContents) return { ok: false, erro: 'Pedido fora da tela do Cockpit.' };
    const m = typeof minis === 'function' ? minis() : minis;
    return m.pedido(String(acao || ''), paneId, dados);
  };
}

module.exports = {
  canalDoPedido,
  ESQUEMA, PARTICAO, TETO_BYTES, PASTA_NOME, CSP, META_CSP, PREFERENCIAS, PROXY_MORTO,
  privilegioDoEsquema, tituloDoHtml, conferirHtml, comCsp, cascaParaSalvar, CSP_CASCA, ARMAZENAMENTO_NA_MEMORIA, pastaDeSalvar, criarMiniPaginas,
  // reabrir no Cockpit (memória guardada)
  MARCA_META, VARIANTES_DA_CASCA, montarCasca, extrairDaCasca, lerArquivoDeMini, TETO_ARQUIVO, idDaMemoria,
  conferirArquivoDeMini, INICIO_DA_CASCA, BYTES_DO_COMECO, PASTAS_DA_NUVEM,
  particaoDoArquivo, hostDoArquivo, PREFIXO_PARTICAO_ARQUIVO, trancarSessao, TRAVAS_DA_SESSAO, criarRegistroDeMemorias, MAX_MEMORIAS, ARQUIVO_REGISTRO,
};
