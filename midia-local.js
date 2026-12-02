'use strict';
/* Leva 18 (05/11/2026): áudio e vídeo do Mac tocando dentro da conversa.

   g5-tela (trazido da versão de clientes, só a parte dos arquivos DESTE Mac): o que o NotebookLM devolve (podcast em .m4a, vídeo em .mp4) aparece com um player
   logo abaixo da resposta, sem precisar clicar no link. A tela é uma página file:// e não pode
   apontar um <audio> direto para file:///Users/... (e nem deve: qualquer página que conseguisse
   isso leria o Mac inteiro). Então o main atende um esquema próprio, cockpit-midia://, só na
   sessão da janela do Cockpit, e só com a CHAVE desta execução no caminho:

     cockpit-midia://arquivo/<chave>/<encodeURIComponent(caminho absoluto)>

   Aqui mora só a REGRA, sem Electron (o teste roda com node puro):
   - o que serve: só áudio e vídeo da lista EXT_MIDIA, arquivo comum, caminho absoluto;
   - a chave é conferida em tempo constante (quem não tem a chave recebe 403 e nada mais);
   - pular para o meio do áudio: o player pede pedaços (Range: bytes=...) e recebe 206;
   - o arquivo nunca é lido inteiro na memória: o corpo é um fluxo (createReadStream) aberto
     só no pedaço pedido.
   A chave nasce no main a cada execução e só a tela do Cockpit recebe (canal midia:chave, fora do
   mapa do celular). Páginas de fora moram em outras sessões (navegador interno, mini página,
   print), onde o esquema nem existe. */

const path = require('path');
const crypto = require('crypto');
/* o original pega esta regra do abrir-seguro.js (que este app não tem): \\servidor, //servidor e
   file:// são caminho de REDE; recusar ANTES do realpath/stat, que já falariam com o servidor */
const ehCaminhoDeRede = (c) => { const s = String(c == null ? '' : c).trim().replace(/^"+/, ''); return /^(\\\\|\/\/|file:)/i.test(s); };

const ESQUEMA = 'cockpit-midia';
const HOST = 'arquivo';

// extensão (minúscula, sem o ponto) → tipo do player e Content-Type da resposta
const EXT_MIDIA = Object.freeze({
  mp3: Object.freeze({ tipo: 'audio', mime: 'audio/mpeg' }),
  m4a: Object.freeze({ tipo: 'audio', mime: 'audio/mp4' }),
  aac: Object.freeze({ tipo: 'audio', mime: 'audio/aac' }),
  wav: Object.freeze({ tipo: 'audio', mime: 'audio/wav' }),
  ogg: Object.freeze({ tipo: 'audio', mime: 'audio/ogg' }),
  opus: Object.freeze({ tipo: 'audio', mime: 'audio/ogg' }),
  mp4: Object.freeze({ tipo: 'video', mime: 'video/mp4' }),
  m4v: Object.freeze({ tipo: 'video', mime: 'video/mp4' }),
  mov: Object.freeze({ tipo: 'video', mime: 'video/quicktime' }),
  webm: Object.freeze({ tipo: 'video', mime: 'video/webm' }),
});

/* standard: URL com host e caminho de verdade; secure: conta como origem segura; stream: o <audio>
   e o <video> recebem o corpo aos pedaços; supportFetchAPI: o Response do protocol.handle.
   Sem bypassCSP: a tela libera o esquema na CSP dela (media-src) e nada mais. */
function privilegioDoEsquema() {
  return { scheme: ESQUEMA, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } };
}

function infoDaExtensao(caminho) {
  if (typeof caminho !== 'string' || !caminho) return null;
  const ext = path.extname(caminho).slice(1).toLowerCase();
  return ext && Object.prototype.hasOwnProperty.call(EXT_MIDIA, ext) ? EXT_MIDIA[ext] : null;
}

function tipoDaMidia(caminho) {
  const info = infoDaExtensao(caminho);
  return info ? info.tipo : null;
}

function urlDaMidia(chave, caminho) {
  return ESQUEMA + '://' + HOST + '/' + chave + '/' + encodeURIComponent(caminho);
}

/* Caminho absoluto de verdade. No Windows só "C:\..." (ou "C:/..."): "\\servidor\pasta" faria o
   Windows abrir conexão de rede (e mandar a identidade do usuário) só para tentar ler o arquivo. */
function caminhoAbsoluto(caminho, plataforma) {
  if (typeof caminho !== 'string' || !caminho || caminho.includes('\0')) return false;
  if (plataforma === 'win32') return /^[A-Za-z]:[\\/]/.test(caminho);
  return caminho.startsWith('/');
}

/* Range de um pedaço só. Devolve { inicio, fim } (fim incluso), null quando não veio Range,
   ou false quando o pedido é inválido ou cai fora do arquivo (vira 416). */
function lerRange(cabecalho, tamanho) {
  if (cabecalho === null || cabecalho === undefined) return null;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(String(cabecalho));
  if (!m || (m[1] === '' && m[2] === '')) return false;
  if (tamanho <= 0) return false;
  let inicio, fim;
  if (m[1] === '') {   // bytes=-n: os n últimos
    const n = Number(m[2]);
    if (!Number.isSafeInteger(n) || n <= 0) return false;
    inicio = Math.max(0, tamanho - n); fim = tamanho - 1;
  } else {
    inicio = Number(m[1]);
    fim = m[2] === '' ? tamanho - 1 : Number(m[2]);
    if (!Number.isSafeInteger(inicio) || !Number.isSafeInteger(fim)) return false;
    if (inicio >= tamanho || fim < inicio) return false;
    fim = Math.min(fim, tamanho - 1);
  }
  return { inicio, fim };
}

// a chave tem 32 bytes em hexa; o resumo iguala os tamanhos para o timingSafeEqual
function resumo(t) { return crypto.createHash('sha256').update(String(t), 'utf8').digest(); }

function resposta(status, extras) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...(extras || {}) } });
}

/* criarAtendente({ chave, fs?, plataforma? }) → async (request) => Response, para o
   protocol.handle(ESQUEMA, ...) da sessão da janela do Cockpit. fs e plataforma só para teste.
   A mídia que mora na VPS (host "vps" no original) NÃO veio: aqui qualquer outro host é 404. */
function criarAtendente({ chave, fs: fsOpcional, plataforma } = {}) {
  if (typeof chave !== 'string' || chave.length < 32) throw new Error('midia-local: chave ausente ou curta demais.');
  const resumoDaChave = resumo(chave);
  const plat = plataforma || process.platform;
  const caminhos = plat === 'win32' ? path.win32 : path.posix;

  const atender = async function atender(request) {
    try {
      const fs = fsOpcional || require('fs');
      let url;
      try { url = new URL(request.url); } catch { return resposta(400); }
      if (url.protocol !== ESQUEMA + ':' || url.hostname !== HOST) return resposta(404);
      const m = /^\/([^/]*)\/(.+)$/.exec(url.pathname);
      // sem a chave certa: 403 e mais nada (nem se o arquivo existe)
      if (!m || !crypto.timingSafeEqual(resumo(m[1]), resumoDaChave)) return resposta(403);
      const metodo = String(request.method || 'GET').toUpperCase();
      if (metodo !== 'GET' && metodo !== 'HEAD') return resposta(405, { Allow: 'GET, HEAD' });

      let caminho;
      try { caminho = decodeURIComponent(m[2]); } catch { return resposta(400); }
      /* caminho de REDE (\\servidor\x.mp4, //servidor/x.mp4, \\?\UNC\…, file://…): recusa ANTES do realpath/stat, que já
         mandariam o login do Windows (NTLM) ao servidor. O caminhoAbsoluto abaixo já barrava no Windows (só aceita "C:\…");
         esta é a mesma regra de todo o Cockpit (abrir-seguro.js), dita em voz alta, para não depender dele. Corpo em português. */
      if (ehCaminhoDeRede(caminho)) return new Response('Caminho de rede: o Cockpit não abre daqui.', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
      if (!caminhoAbsoluto(caminho, plat)) return resposta(400);
      caminho = caminhos.resolve(caminho);
      if (!infoDaExtensao(caminho)) return resposta(415);

      let real, st;
      try {
        real = await fs.promises.realpath(caminho);
        st = await fs.promises.stat(real);
      } catch { return resposta(404); }
      if (!st.isFile()) return resposta(404);
      // atalho (symlink) "podcast.mp3" que aponta para um arquivo que não é mídia: recusa também
      const info = infoDaExtensao(real);
      if (!info) return resposta(415);

      const tamanho = st.size;
      const base = { 'Accept-Ranges': 'bytes', 'Content-Type': info.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      const pedaco = lerRange(request.headers && request.headers.get ? request.headers.get('range') : null, tamanho);
      if (pedaco === false) return resposta(416, { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes */' + tamanho });

      const status = pedaco ? 206 : 200;
      const inicio = pedaco ? pedaco.inicio : 0;
      const fim = pedaco ? pedaco.fim : tamanho - 1;
      const headers = { ...base, 'Content-Length': String(tamanho ? fim - inicio + 1 : 0) };
      if (pedaco) headers['Content-Range'] = 'bytes ' + inicio + '-' + fim + '/' + tamanho;
      if (metodo === 'HEAD' || tamanho === 0) return new Response(null, { status, headers });

      // o arquivo vai aos pedaços (64 KB por vez), nunca inteiro na memória
      const { Readable } = require('stream');
      const fluxo = fs.createReadStream(real, { start: inicio, end: fim });
      return new Response(Readable.toWeb(fluxo), { status, headers });
    } catch {
      return resposta(500);
    }
  };
  atender.encerrar = () => {};
  return atender;
}

module.exports = {
  ESQUEMA, HOST, EXT_MIDIA,
  privilegioDoEsquema, tipoDaMidia, urlDaMidia, caminhoAbsoluto, lerRange, criarAtendente,
};
