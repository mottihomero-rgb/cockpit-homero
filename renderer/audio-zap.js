/* audio-zap.js — microfone do CELULAR no jeito do áudio do WhatsApp (19/11/2026).
   Antes: tocar no microfone, falar, tocar de novo, esperar o texto cair na caixa e tocar em
   enviar (4 toques e o texto parado no meio). Agora: toca no microfone, fala, toca em enviar.
   O Mac transcreve (whisper, ~1 s) e a mensagem já sai. A lixeira descarta.
   Só liga no telefone (window.SEM_ELECTRON); no Mac o ditado continua como era. */
(function () {
  if (!window.SEM_ELECTRON) return;

  const css = `
  .pane-cmp{position:relative}
  .zap{position:absolute;inset:0;z-index:40;display:flex;align-items:center;gap:10px;padding:0 10px;
    border-radius:inherit;background:var(--bg-flutua,var(--bg2,#1c1c1e));color:var(--fg,#eee)}
  .zap button{flex:none;width:44px;height:44px;border-radius:50%;border:0;display:grid;place-items:center;
    padding:0;font:inherit;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
  .zap .zap-lixo{background:transparent;color:var(--fg-dim,#999)}
  .zap .zap-enviar{background:var(--accent,#2F55FF);color:var(--sobre-accent,#fff)}
  .zap button svg{width:22px;height:22px}
  .zap-meio{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:10px}
  .zap-ponto{flex:none;width:10px;height:10px;border-radius:50%;background:var(--red,#ff3b30);animation:zap-pisca 1s ease-in-out infinite}
  .zap-tempo{flex:none;font-size:15px;font-variant-numeric:tabular-nums}
  .zap-onda{flex:1 1 auto;min-width:0;height:28px;display:flex;align-items:center;justify-content:flex-end;gap:2px;overflow:hidden}
  .zap-onda i{flex:none;width:3px;border-radius:2px;background:var(--fg-dim,#999);min-height:3px}
  .zap-txt{font-size:15px;color:var(--fg-dim,#999);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .zap.zap-pensando .zap-enviar{opacity:.5;pointer-events:none}
  .zap-roda{flex:none;width:18px;height:18px;border-radius:50%;border:2px solid var(--fg-dim,#999);border-top-color:transparent;animation:zap-gira .8s linear infinite}
  @keyframes zap-pisca{50%{opacity:.25}}
  @keyframes zap-gira{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.zap-ponto,.zap-roda{animation:none}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const SVG_LIXO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
  const SVG_ENVIAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  const SVG_DENOVO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/></svg>';
  const TETO_S = 10 * 60;          // 10 min: o áudio viaja num quadro de ~6 MB

  const Z = { P: null, rec: null, fluxo: null, pedacos: [], t0: 0, relogio: 0, cancelado: false,
              ctx: null, an: null, raf: 0, barra: null, ultimo: null };

  const qs = (s, el) => (el || document).querySelector(s);
  const aviso = (P, t) => { try { avisoEnvio(P, t); } catch { try { avisoTemp(P, t, true); } catch {} } };
  const vibra = (ms) => { try { navigator.vibrate && navigator.vibrate(ms); } catch {} };

  function tipoGravacao() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    for (const t of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']) if (MediaRecorder.isTypeSupported(t)) return t;
    return '';
  }
  const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  function tirarBarra() {
    cancelAnimationFrame(Z.raf); Z.raf = 0;
    clearInterval(Z.relogio); Z.relogio = 0;
    if (Z.barra) { try { Z.barra.remove(); } catch {} }
    Z.barra = null;
  }
  function soltarMic() {
    try { Z.fluxo && Z.fluxo.getTracks().forEach(t => t.stop()); } catch {}
    try { Z.ctx && Z.ctx.close(); } catch {}
    Z.fluxo = null; Z.ctx = null; Z.an = null;
  }

  function montarBarra(P) {
    tirarBarra();
    const cmp = qs('.pane-cmp', P.el);
    if (!cmp) return null;
    const b = document.createElement('div');
    b.className = 'zap';
    b.innerHTML = '<button class="zap-lixo" type="button" aria-label="Apagar áudio">' + SVG_LIXO + '</button>'
      + '<div class="zap-meio"><span class="zap-ponto"></span><span class="zap-tempo">0:00</span><div class="zap-onda"></div></div>'
      + '<button class="zap-enviar" type="button" aria-label="Enviar áudio">' + SVG_ENVIAR + '</button>';
    // nada do toque na barra pode vazar pro chat (foco, menu, teclado)
    b.addEventListener('click', (e) => e.stopPropagation());
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    qs('.zap-lixo', b).addEventListener('click', () => descartar());
    qs('.zap-enviar', b).addEventListener('click', () => terminar());
    cmp.appendChild(b);
    Z.barra = b;
    return b;
  }

  function animarOnda() {
    const onda = Z.barra && qs('.zap-onda', Z.barra);
    if (!onda || !Z.an) return;
    const buf = new Uint8Array(Z.an.fftSize);
    let ultimo = 0;
    const passo = (t) => {
      if (!Z.an || !Z.barra) return;
      if (t - ultimo > 90) {
        ultimo = t;
        Z.an.getByteTimeDomainData(buf);
        let pico = 0;
        for (let i = 0; i < buf.length; i++) pico = Math.max(pico, Math.abs(buf[i] - 128));
        const h = Math.max(3, Math.min(28, Math.round((pico / 128) * 28 * 2.2)));
        const i = document.createElement('i'); i.style.height = h + 'px';
        onda.appendChild(i);
        while (onda.children.length > 80) onda.firstChild.remove();
      }
      Z.raf = requestAnimationFrame(passo);
    };
    Z.raf = requestAnimationFrame(passo);
  }

  async function comecar(P) {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      aviso(P, 'No celular o áudio só funciona pelo link com cadeado' + (window.LINK_CELULAR ? ': ' + window.LINK_CELULAR : ' (https) do Tailscale.')); return;
    }
    // o AudioContext tem de nascer DENTRO do toque, senão o iPhone o deixa mudo
    let ctx = null;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
    let fluxo;
    try {
      fluxo = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      try { ctx && ctx.close(); } catch {}
      aviso(P, e && e.name === 'NotAllowedError'
        ? 'O celular não deixou usar o microfone. Toque no "aA" da barra do Safari › Ajustes do site › Microfone › Permitir.'
        : 'Não consegui abrir o microfone: ' + ((e && e.message) || 'erro'));
      return;
    }
    const tipo = tipoGravacao();
    let rec;
    // 22/12: voz a 32 kbit/s. Em 10 minutos sao 2,4 MB, bem abaixo dos 6 MB que o motor aceita
    try { rec = new MediaRecorder(fluxo, { ...(tipo ? { mimeType: tipo } : {}), audioBitsPerSecond: 32000 }); }
    catch (e) {
      try { fluxo.getTracks().forEach(t => t.stop()); ctx && ctx.close(); } catch {}
      aviso(P, 'Não consegui gravar o áudio: ' + ((e && e.message) || 'erro')); return;
    }
    Z.P = P; Z.rec = rec; Z.fluxo = fluxo; Z.ctx = ctx; Z.pedacos = []; Z.cancelado = false; Z.pausou = false; Z.ultimo = null;
    if (ctx) {
      try {
        await ctx.resume();
        const an = ctx.createAnalyser(); an.fftSize = 512;
        ctx.createMediaStreamSource(fluxo).connect(an);
        Z.an = an;
      } catch { Z.an = null; }
    }
    rec.ondataavailable = (e) => { if (e.data && e.data.size) Z.pedacos.push(e.data); };
    rec.onstop = () => aoParar(P, rec.mimeType || tipo || 'audio/webm');
    try { rec.start(1000); }
    catch (e) { soltarMic(); Z.rec = null; Z.P = null; aviso(P, 'Não consegui começar a gravar: ' + ((e && e.message) || 'erro')); return; }

    try { document.activeElement && document.activeElement.blur(); } catch {}
    montarBarra(P);
    animarOnda();
    Z.t0 = Date.now();
    const tempo = Z.barra && qs('.zap-tempo', Z.barra);
    Z.relogio = setInterval(() => {
      const s = (Date.now() - Z.t0) / 1000;
      if (tempo) tempo.textContent = mmss(s);
      if (s >= TETO_S) terminar();
    }, 250);
    vibra(25);
  }

  function descartar() {
    Z.cancelado = true;
    if (Z.rec && Z.rec.state !== 'inactive') { try { Z.rec.stop(); } catch {} }
    else { soltarMic(); tirarBarra(); Z.rec = null; Z.P = null; }
    vibra(15);
  }
  function terminar() {
    if (Z.rec && Z.rec.state !== 'inactive') { try { Z.rec.stop(); } catch {} }
  }

  async function aoParar(P, tipo) {
    const durou = (Date.now() - Z.t0) / 1000;
    const pedacos = Z.pedacos;
    Z.rec = null; Z.pedacos = [];
    soltarMic();
    clearInterval(Z.relogio); Z.relogio = 0;
    cancelAnimationFrame(Z.raf); Z.raf = 0;
    if (Z.cancelado) { tirarBarra(); Z.P = null; return; }
    const blob = new Blob(pedacos, { type: tipo });
    if (durou < 0.8 || blob.size < 1500) {
      tirarBarra(); Z.P = null;
      try { avisoTemp(P, 'Áudio curto demais. Toque no microfone, fale e toque na seta.'); } catch {}
      return;
    }
    Z.ultimo = blob;
    // saiu do app no meio: o iPhone cortou o microfone. Não manda sozinho, espera o toque.
    if (Z.pausou) { Z.pausou = false; estadoErro(P, 'Áudio de ' + mmss(durou) + ' guardado. Enviar?', true); return; }
    await transcreverEMandar(P, blob);
  }

  function estadoPensando(P) {
    const b = Z.barra || montarBarra(P);
    if (!b) return;
    b.classList.add('zap-pensando');
    qs('.zap-meio', b).innerHTML = '<span class="zap-roda"></span><span class="zap-txt">Transcrevendo…</span>';
  }
  function estadoErro(P, msg, comoEnviar) {
    const b = Z.barra || montarBarra(P);
    if (!b) { aviso(P, msg); return; }
    b.classList.remove('zap-pensando');
    qs('.zap-meio', b).innerHTML = '<span class="zap-txt"></span>';
    qs('.zap-txt', b).textContent = msg;
    const env = qs('.zap-enviar', b);
    env.innerHTML = comoEnviar ? SVG_ENVIAR : SVG_DENOVO; env.setAttribute('aria-label', comoEnviar ? 'Enviar áudio' : 'Tentar de novo');
    const novo = env.cloneNode(true); env.replaceWith(novo);
    novo.addEventListener('click', () => { if (Z.ultimo) transcreverEMandar(P, Z.ultimo); });
    const lixo = qs('.zap-lixo', b); const lixoNovo = lixo.cloneNode(true); lixo.replaceWith(lixoNovo);
    lixoNovo.addEventListener('click', () => { Z.ultimo = null; tirarBarra(); Z.P = null; });
  }

  async function transcreverEMandar(P, blob) {
    estadoPensando(P);
    const b64 = await new Promise(ok => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result).split(',')[1] || '');
      fr.onerror = () => ok('');
      fr.readAsDataURL(blob);
    });
    let r = null;
    try { r = await window.api.ditar({ audio: b64 }); }
    catch (e) { r = { error: String((e && e.message) || e) }; }
    const texto = (r && r.texto || '').trim();
    if (!texto) {
      const porque = (r && r.error) || '';
      estadoErro(P, /texto nenhum/i.test(porque) ? 'Não ouvi nada. Tente de novo.' : 'Não transcrevi: ' + (porque || 'sem resposta do Mac'));
      return;
    }
    // o que ele já tinha digitado vai junto, na frente do áudio; anexos pendurados também
    const inp = qs('.p-input', P.el);
    if (inp) {
      inp.value = (inp.value.trim() ? inp.value.replace(/\s*$/, ' ') : '') + texto;
      inp.dispatchEvent(new Event('input'));
    }
    Z.ultimo = null;
    tirarBarra(); Z.P = null;
    vibra(15);
    try { await (inp ? window.send(P) : window.send(P, texto)); }
    catch (e) { aviso(P, 'Não consegui mandar: ' + ((e && e.message) || 'erro')); }
  }

  // o botão do microfone chama alternarDitado(P): no telefone ele passa a ser o gravador acima
  const original = window.alternarDitado;
  window.alternarDitado = function (P) {
    if (!P) return original && original.apply(this, arguments);
    if (P.vozEm) { if (Z.rec) descartar(); return original && original.apply(this, arguments); }   // na janelinha de ajuste a fala vira texto ali mesmo
    if (Z.rec && Z.P === P) { terminar(); return; }        // tocar no microfone de novo = enviar
    if (Z.rec) descartar();                                 // estava gravando em outro chat
    if (Z.barra && Z.P !== P) { tirarBarra(); }
    comecar(P);
  };

  // app no fundo (trocou de app, bloqueou a tela): o iPhone corta o microfone. Guarda o que deu.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && Z.rec && Z.rec.state !== 'inactive') { Z.pausou = true; terminar(); }
  });
})();
