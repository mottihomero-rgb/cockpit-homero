'use strict';

/* ================= 30/11/2026: ouvir a resposta com a voz clonada do ElevenLabs =================
   Liga só com ~/.cockpit/pessoal.json → "vozEleven": { "voz": "<voice_id>", "modelo"?, "chave"? }
   e a chave de API no arquivo (padrão ~/.elevenlabs_api_key). Sem isso, tudo segue na voz do Mac.

   - Um "pedido" por texto: o áudio vem do ElevenLabs em pedaços (stream) e já vai tocando. Os pedaços
     ficam guardados na memória: tocar a mesma resposta de novo (ou o iPhone pedir o arquivo duas
     vezes, como ele faz) não gasta crédito de novo. Guarda os últimos 30 pedidos / 60 MB.
   - Mac: o ffplay toca lendo os pedaços pela entrada padrão (começa em ~1 s).
   - Celular: o servidor do telefone serve /voz?id=… (audio/mpeg) com os mesmos pedaços.
   A chave nunca sai do Mac. */

const crypto = require('crypto');
const fsPadrao = require('fs');
const pathPadrao = require('path');
const httpsPadrao = require('https');

const MODELO_PADRAO = 'eleven_multilingual_v2';   // o melhor para clone em português (medido 30/11: 1º som em ~0,7 s)
const RE_VOZ = /^[A-Za-z0-9]{10,40}$/;
const RE_MODELO = /^[a-z0-9_]{3,60}$/;
const MAX_PEDIDOS = 30;
const MAX_BYTES = 60 * 1024 * 1024;
const MAX_TEXTO = 9500;   // o multilingual_v2 aceita até 10 mil letras por pedido

function criar(opts = {}) {
  const fs = opts.fs || fsPadrao;
  const path = opts.path || pathPadrao;
  const https = opts.https || httpsPadrao;
  const home = opts.home || require('os').homedir();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const lerPessoal = typeof opts.pessoal === 'function' ? opts.pessoal : () => opts.pessoal || {};
  const pedidos = new Map();   // id → pedido (ordem = mais antigo primeiro)

  function conf() {
    const p = lerPessoal() || {};
    const v = p.vozEleven && typeof p.vozEleven === 'object' ? p.vozEleven : null;
    if (!v || !RE_VOZ.test(String(v.voz || ''))) return null;
    const modelo = RE_MODELO.test(String(v.modelo || '')) ? v.modelo : MODELO_PADRAO;
    let arq = typeof v.chave === 'string' && v.chave ? v.chave : '~/.elevenlabs_api_key';
    if (arq.startsWith('~')) arq = path.join(home, arq.slice(1));
    let chave = '';
    try { chave = fs.readFileSync(arq, 'utf8').trim(); } catch { return null; }
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(chave)) return null;
    return { voz: v.voz, modelo, chave };
  }
  const disponivel = () => !!conf();

  function aparar() {
    let total = 0;
    for (const p of pedidos.values()) total += p.bytes;
    for (const [id, p] of pedidos) {
      if (pedidos.size <= MAX_PEDIDOS && total <= MAX_BYTES) break;
      if (!p.fim) continue;   // não joga fora o que ainda está chegando
      pedidos.delete(id); total -= p.bytes;
    }
  }

  function avisar(p) {
    for (const f of [...p.ouvintes]) { try { f(); } catch {} }
  }

  // devolve o pedido (novo ou o mesmo de antes, se o texto for igual e não deu erro)
  function pedir(texto) {
    const c = conf();
    if (!c) return { error: 'A voz do ElevenLabs não está configurada.' };
    let t = String(texto || '').trim();
    if (!t) return { error: 'Sem texto.' };
    if (t.length > MAX_TEXTO) {
      const corte = t.slice(0, MAX_TEXTO);
      const fim = Math.max(corte.lastIndexOf('. '), corte.lastIndexOf('\n'));
      t = (fim > MAX_TEXTO / 2 ? corte.slice(0, fim + 1) : corte) + '\nO resto está na tela.';
    }
    const id = crypto.createHash('sha256').update(c.voz + '|' + c.modelo + '|' + t).digest('hex').slice(0, 32);
    const velho = pedidos.get(id);
    if (velho && !velho.erro) { pedidos.delete(id); pedidos.set(id, velho); return { pedido: velho }; }
    const p = { id, pedacos: [], bytes: 0, fim: false, erro: '', ouvintes: new Set(), inicio: Date.now(), primeiro: 0, req: null };
    pedidos.set(id, p);
    const corpo = JSON.stringify({ text: t, model_id: c.modelo });
    let req;
    try {
      req = https.request({
        method: 'POST', hostname: 'api.elevenlabs.io',
        path: '/v1/text-to-speech/' + c.voz + '/stream?output_format=mp3_44100_128',
        headers: { 'xi-api-key': c.chave, 'Content-Type': 'application/json', Accept: 'audio/mpeg', 'Content-Length': Buffer.byteLength(corpo) },
        timeout: 30000,
      }, (res) => {
        if (res.statusCode !== 200) {
          let txt = '';
          res.on('data', (d) => { if (txt.length < 2000) txt += d; });
          res.on('end', () => {
            let msg = 'ElevenLabs recusou (' + res.statusCode + ')';
            try { const j = JSON.parse(txt); const d = j.detail || {}; if (d.message || typeof d === 'string') msg += ': ' + (d.message || d); } catch {}
            if (res.statusCode === 401) msg = 'A chave do ElevenLabs não vale mais.';
            if (/quota|credits/i.test(txt)) msg = 'Acabaram os créditos do ElevenLabs.';
            p.erro = msg; p.fim = true; log('voz eleven: ' + msg); avisar(p);
          });
          return;
        }
        res.on('data', (d) => {
          if (!p.primeiro) p.primeiro = Date.now() - p.inicio;
          p.pedacos.push(d); p.bytes += d.length; avisar(p);
        });
        res.on('end', () => { p.fim = true; avisar(p); aparar(); });
        res.on('error', (e) => { p.erro = String(e.message || e); p.fim = true; avisar(p); });
      });
    } catch (e) {
      p.erro = String((e && e.message) || e); p.fim = true;
      return { pedido: p };
    }
    p.req = req;
    req.on('timeout', () => { try { req.destroy(new Error('ElevenLabs demorou demais.')); } catch {} });
    req.on('error', (e) => { if (!p.fim) { p.erro = String(e.message || e); p.fim = true; log('voz eleven: ' + p.erro); avisar(p); } });
    req.end(corpo);
    aparar();
    return { pedido: p };
  }

  /* lê o pedido do começo: entrega cada pedaço (os que já chegaram e os que vierem) e depois
     aoFim(erro). Devolve a função de desligar. */
  function ler(p, aoPedaco, aoFim) {
    let i = 0, vivo = true;
    const andar = () => {
      if (!vivo) return;
      while (i < p.pedacos.length) { const d = p.pedacos[i++]; try { aoPedaco(d); } catch {} if (!vivo) return; }
      if (p.fim) { vivo = false; p.ouvintes.delete(andar); try { aoFim(p.erro || ''); } catch {} }
    };
    p.ouvintes.add(andar);
    andar();
    return () => { vivo = false; p.ouvintes.delete(andar); };
  }

  /* Celular: o iPhone só deixa tocar som dentro do toque. Então o celular inventa um apelido, já põe
     /voz?t=<apelido> no player e dá o play no mesmo instante; o texto vai junto pelo canal de sempre
     (voz:celular). Quem chega antes espera o outro até 10 s. */
  const RE_APELIDO = /^[a-z0-9]{16,40}$/;
  const apelidos = new Map();   // apelido → id do pedido
  const esperas = new Map();    // apelido → [funções que esperam]
  function apelidar(t, id) {
    if (!RE_APELIDO.test(String(t || ''))) return false;
    apelidos.set(t, id);
    while (apelidos.size > 300) apelidos.delete(apelidos.keys().next().value);
    const fila = esperas.get(t) || []; esperas.delete(t);
    for (const f of fila) { try { f(); } catch {} }
    return true;
  }

  // o servidor do celular: GET /voz?id=… ou /voz?t=<apelido>
  function servirHttp(req, res, id, apelido) {
    if (!id && RE_APELIDO.test(String(apelido || ''))) {
      if (apelidos.has(apelido)) return servirHttp(req, res, apelidos.get(apelido));
      const fila = esperas.get(apelido) || [];
      let feito = false;
      const seguir = () => { if (feito) return; feito = true; clearTimeout(tempo); servirHttp(req, res, apelidos.get(apelido) || 'x'); };
      const tempo = setTimeout(() => { if (feito) return; feito = true; res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); }, 10000);
      fila.push(seguir); esperas.set(apelido, fila);
      res.on('close', () => { feito = true; clearTimeout(tempo); });
      return;
    }
    const p = /^[a-f0-9]{32}$/.test(String(id || '')) ? pedidos.get(id) : null;
    if (!p) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); }
    if (p.erro && !p.bytes) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(p.erro); }
    const base = { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=3600', 'Accept-Ranges': p.fim ? 'bytes' : 'none' };
    // pronto: arquivo inteiro, com pedaço (Range) se o iPhone pedir
    if (p.fim) {
      const tudo = Buffer.concat(p.pedacos);
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
      if (m && (m[1] || m[2])) {
        let ini = m[1] ? Number(m[1]) : Math.max(0, tudo.length - Number(m[2]));
        let fim = m[1] && m[2] ? Number(m[2]) : tudo.length - 1;
        fim = Math.min(fim, tudo.length - 1);
        if (ini > fim || ini >= tudo.length) { res.writeHead(416, { 'Content-Range': 'bytes */' + tudo.length }); return res.end(); }
        res.writeHead(206, { ...base, 'Content-Range': 'bytes ' + ini + '-' + fim + '/' + tudo.length, 'Content-Length': fim - ini + 1 });
        return res.end(req.method === 'HEAD' ? undefined : tudo.subarray(ini, fim + 1));
      }
      res.writeHead(200, { ...base, 'Content-Length': tudo.length });
      return res.end(req.method === 'HEAD' ? undefined : tudo);
    }
    // ainda chegando: manda o que tem e segue mandando (como rádio na internet)
    res.writeHead(200, base);
    if (req.method === 'HEAD') return res.end();
    const desligar = ler(p, (d) => res.write(d), () => res.end());
    res.on('close', desligar);
  }

  return { disponivel, conf, pedir, ler, servirHttp, apelidar, _pedidos: pedidos };
}

/* O tocador do Mac: ffplay lendo da entrada padrão. Um áudio por vez; parar mata o ffplay.
   aoAcabar(id) avisa a tela quando termina (ou é morto). */
const FFPLAY = ['/opt/homebrew/bin/ffplay', '/usr/local/bin/ffplay'];
function acharFfplay(fs = fsPadrao) {
  for (const f of FFPLAY) { try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {} }
  return '';
}
function criarTocador({ voz, spawn, aoAcabar, fs = fsPadrao, log = () => {} }) {
  let atual = null;   // { id, proc, desligar, fim }
  const bin = () => acharFfplay(fs);
  function encerrar(reg) {
    if (!reg || reg.fim) return;
    reg.fim = true;
    if (atual === reg) atual = null;
    try { reg.desligar && reg.desligar(); } catch {}
    try { aoAcabar(reg.id); } catch {}
  }
  function parar() {
    const reg = atual;
    if (!reg) return false;
    try { reg.proc.kill('SIGTERM'); } catch {}
    encerrar(reg);
    return true;
  }
  /* toca o texto (já limpo). Devolve uma promessa: { ok } quando o 1º som chegou, ou { ok:false, error }
     se o ElevenLabs falhou antes de tocar qualquer coisa (aí quem chamou cai na voz do Mac). */
  function falar({ id, texto }) {
    const b = bin();
    if (!b) return Promise.resolve({ ok: false, error: 'ffplay não instalado' });
    const r = voz.pedir(texto);
    if (r.error) return Promise.resolve({ ok: false, error: r.error });
    parar();
    const p = r.pedido;
    let proc;
    try {
      proc = spawn(b, ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-probesize', '32768', '-analyzeduration', '0', '-i', 'pipe:0'],
        { stdio: ['pipe', 'ignore', 'ignore'] });
    } catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }); }
    const reg = { id: String(id), proc, fim: false, desligar: null };
    atual = reg;
    proc.on('error', () => encerrar(reg));
    proc.on('close', () => encerrar(reg));
    if (proc.stdin) proc.stdin.on('error', () => {});
    return new Promise((resolve) => {
      let tocou = false;
      reg.desligar = voz.ler(p, (d) => {
        if (!tocou) { tocou = true; resolve({ ok: true, id: reg.id, eleven: true }); }
        try { proc.stdin.write(d); } catch {}
      }, (erro) => {
        try { proc.stdin.end(); } catch {}
        if (!tocou) {
          try { proc.kill('SIGTERM'); } catch {}
          reg.fim = true; if (atual === reg) atual = null;   // sem aoAcabar: quem chamou ainda vai tentar a voz do Mac com o mesmo id
          log('voz eleven: ' + (erro || 'sem áudio'));
          resolve({ ok: false, error: erro || 'O ElevenLabs não mandou áudio.' });
        }
      });
    });
  }
  const falando = () => (atual ? atual.id : null);
  return { falar, parar, falando };
}

module.exports = { criar, criarTocador, acharFfplay, MODELO_PADRAO };
