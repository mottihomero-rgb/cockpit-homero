/* audio-zap.js — o microfone no jeito do áudio do WhatsApp (celular 19/11/2026, Mac 22/12/2026, time 23/12/2026).
   Clica no microfone, fala o quanto quiser, clica de novo (ou na seta): o Mac transcreve (whisper, ~1 s
   para 8 s de fala) e a mensagem já sai. A lixeira descarta. Na janelinha de ajuste, "sair" é entrar na lista.
   No Mac sem o transcritor instalado, o ditado ao vivo do macOS continua valendo.
   No time quem transcreve é o PC do time: no computador a barra é a do Mac, no telefone é a do celular. */
(function () {
  const CELULAR = !!window.SEM_ELECTRON && (!EQUIPE || matchMedia(MQ_CELULAR).matches);   // time no computador: teclado e barra do Mac

  const css = `
  .pane-cmp:has(> .zap){position:relative}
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
  .zap.zap-mac button{width:32px;height:32px}
  .zap.zap-mac button svg{width:16px;height:16px}
  .zap.zap-mac .zap-lixo:hover{background:var(--hover);color:var(--fg)}
  .zap.zap-mac .zap-enviar:hover{filter:brightness(1.08)}
  .zap.zap-mac button:focus-visible{outline:none;box-shadow:var(--anel-foco,0 0 0 2px var(--accent))}
  .zap.zap-mac .zap-tempo,.zap.zap-mac .zap-txt{font-size:13px}
  @keyframes zap-pisca{50%{opacity:.25}}
  @keyframes zap-gira{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.zap-ponto,.zap-roda{animation:none}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const SVG_LIXO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
  const SVG_ENVIAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  const SVG_DENOVO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/></svg>';
  const TETO_S = 10 * 60;          // 10 min: o áudio viaja num quadro de ~6 MB

  /* Uma gravação = um G. Só uma grava por vez (atual); as outras podem estar transcrevendo ou guardadas,
     cada uma na sua barra. onde = null no chat, ou o lugar da janelinha de ajuste (P.vozEm).
     estado: abrindo > gravando > pensando, e "parado" quando espera ele decidir (guardado ou erro) */
  let atual = null; const vivas = new Set();

  const qs = (s, el) => (el || document).querySelector(s);
  const aviso = (P, t) => { try { vozAvisar(P, t); } catch { try { avisoTemp(P, t, true); } catch {} } };
  const vibra = (ms) => { try { navigator.vibrate && navigator.vibrate(ms); } catch {} };
  const casa = (P, onde) => (onde ? onde.caixa : qs('.pane-cmp', P.el));
  const daqui = (P) => [...vivas].find((G) => G.P === P && G.onde === (P.vozEm || null));

  function tipoGravacao() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    for (const t of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']) if (MediaRecorder.isTypeSupported(t)) return t;
    return '';
  }
  const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  function soltarMic(G) {
    cancelAnimationFrame(G.raf); clearInterval(G.relogio);
    try { G.fluxo && G.fluxo.getTracks().forEach(t => t.stop()); } catch {}
    try { G.ctx && G.ctx.close(); } catch {}
    G.fluxo = null; G.ctx = null; G.an = null;
    if (atual === G) atual = null;
  }
  // acabou de vez: apaga a luz do microfone, tira a barra e o que ainda chegar deste áudio é ignorado
  function encerrar(G) {
    const foco = !CELULAR && G.barra && G.barra.contains(document.activeElement);
    G.morto = true; vivas.delete(G);
    if (G.rec && G.rec.state !== 'inactive') { try { G.rec.stop(); } catch {} }
    soltarMic(G);
    if (G.barra) G.barra.remove();
    G.barra = null; G.blob = null;
    if (foco) (G.onde ? G.onde.inp : qs('.p-input', G.P.el))?.focus();
  }
  function descartar(G) { encerrar(G); vibra(15); }
  const terminar = (G) => { if (G.rec && G.rec.state !== 'inactive') { try { G.rec.stop(); } catch {} } };
  // o microfone para, mas nada sai sozinho: a barra fica perguntando
  function guardar(G) { if (G.estado === 'gravando') { G.guardar = true; terminar(G); } else if (G.estado === 'abrindo') encerrar(G); }
  // a seta: gravando = parar e mandar; guardado ou com erro = mandar de novo
  function seta(G) { if (G.estado === 'gravando') terminar(G); else if (G.estado === 'parado' && G.blob) transcreverEMandar(G); }

  function montarBarra(G) {
    const cx = casa(G.P, G.onde); if (!cx) return;
    const b = document.createElement('div');
    b.className = 'zap' + (CELULAR ? '' : ' zap-mac');
    b.innerHTML = '<button class="zap-lixo" type="button" aria-label="Apagar áudio">' + SVG_LIXO + '</button>'
      + '<div class="zap-meio"><span class="zap-ponto"></span><span class="zap-tempo">0:00</span><div class="zap-onda"></div></div>'
      + '<button class="zap-enviar" type="button" aria-label="Enviar áudio">' + SVG_ENVIAR + '</button>';
    // nada do toque na barra pode vazar pro chat (foco, menu, teclado)
    b.addEventListener('click', (e) => e.stopPropagation());
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    qs('.zap-lixo', b).addEventListener('click', () => descartar(G));
    qs('.zap-enviar', b).addEventListener('click', () => seta(G));
    cx.appendChild(b); G.barra = b;
    if (!CELULAR) qs('.zap-enviar', b).focus({ preventScroll: true });   // Enter manda, Esc apaga
  }

  function animarOnda(G) {
    const onda = G.barra && qs('.zap-onda', G.barra);
    if (!onda || !G.an) return;
    const buf = new Uint8Array(G.an.fftSize);
    let ultimo = 0;
    const passo = (t) => {
      if (!G.an || !G.barra) return;
      if (t - ultimo > 90) {
        ultimo = t;
        G.an.getByteTimeDomainData(buf);
        let pico = 0;
        for (let i = 0; i < buf.length; i++) pico = Math.max(pico, Math.abs(buf[i] - 128));
        const h = Math.max(3, Math.min(28, Math.round((pico / 128) * 28 * 2.2)));
        const i = document.createElement('i'); i.style.height = h + 'px';
        onda.appendChild(i);
        while (onda.children.length > (CELULAR ? 80 : 160)) onda.firstChild.remove();
      }
      G.raf = requestAnimationFrame(passo);
    };
    G.raf = requestAnimationFrame(passo);
  }

  async function comecar(P) {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      aviso(P, CELULAR && !EQUIPE ? 'No celular o áudio só funciona pelo link com cadeado' + (window.LINK_CELULAR ? ': ' + window.LINK_CELULAR : ' (https) do Tailscale.') : 'Não encontrei o microfone.'); return;
    }
    const G = { P, onde: P.vozEm || null, estado: 'abrindo', pedacos: [], raf: 0, relogio: 0 };
    atual = G; vivas.add(G);
    // o AudioContext tem de nascer DENTRO do toque, senão o iPhone o deixa mudo
    try { G.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
    const falhou = (txt) => { encerrar(G); aviso(P, txt); };
    try {
      G.fluxo = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      if (G.morto) return;
      falhou(e && e.name === 'NotAllowedError'
        ? (EQUIPE ? 'O navegador não deixou usar o microfone. Libere nas permissões do site.' : CELULAR ? 'O celular não deixou usar o microfone. Toque no "aA" da barra do Safari › Ajustes do site › Microfone › Permitir.'
          : 'O Mac não deixou usar o microfone. Libere em Ajustes do Sistema › Privacidade e Segurança › Microfone.')
        : 'Não consegui abrir o microfone: ' + ((e && e.message) || 'erro'));
      return;
    }
    if (G.morto) { soltarMic(G); return; }   // desistiu enquanto o microfone abria
    const tipo = tipoGravacao();
    // 22/12: voz a 32 kbit/s. Em 10 minutos sao 2,4 MB, bem abaixo dos 6 MB que o motor aceita
    try { G.rec = new MediaRecorder(G.fluxo, { ...(tipo ? { mimeType: tipo } : {}), audioBitsPerSecond: 32000 }); }
    catch (e) { falhou('Não consegui gravar o áudio: ' + ((e && e.message) || 'erro')); return; }
    if (G.ctx) {
      try {
        G.ctx.resume().catch(() => {});   // sem esperar: pelo atalho do menu esta promessa pode nunca responder
        const an = G.ctx.createAnalyser(); an.fftSize = 512;
        G.ctx.createMediaStreamSource(G.fluxo).connect(an);
        G.an = an;
      } catch { G.an = null; }
    }
    G.rec.ondataavailable = (e) => { if (e.data && e.data.size) G.pedacos.push(e.data); };
    G.rec.onstop = () => aoParar(G, G.rec.mimeType || tipo || 'audio/webm');
    try { G.rec.start(1000); }
    catch (e) { falhou('Não consegui começar a gravar: ' + ((e && e.message) || 'erro')); return; }
    G.estado = 'gravando'; G.t0 = Date.now();
    try { document.activeElement && document.activeElement.blur(); } catch {}
    montarBarra(G);
    animarOnda(G);
    const tempo = G.barra && qs('.zap-tempo', G.barra);
    G.relogio = setInterval(() => {
      const s = (Date.now() - G.t0) / 1000;
      if (tempo) tempo.textContent = mmss(s);
      if (s >= TETO_S) { if (CELULAR) terminar(G); else guardar(G); }   // no Mac pode ter sido esquecido ligado: não manda sozinho
    }, 250);
    vibra(25);
  }

  async function aoParar(G, tipo) {
    if (G.morto) return;
    const durou = (Date.now() - G.t0) / 1000;
    soltarMic(G);
    G.blob = new Blob(G.pedacos, { type: tipo }); G.pedacos = [];
    if (durou < 0.8 || G.blob.size < 1500) {
      encerrar(G); aviso(G.P, 'Áudio curto demais. ' + (CELULAR ? 'Toque no microfone, fale e toque na seta.' : 'Clique no microfone, fale e clique na seta.'));
      return;
    }
    // trocou de aba ou saiu do app no meio (o iPhone corta o microfone): não manda sozinho, espera o toque
    if (G.guardar) { G.guardar = false; parado(G, 'Áudio de ' + mmss(durou) + ' guardado. ' + (G.onde ? 'Adicionar?' : 'Enviar?'), true); return; }
    await transcreverEMandar(G);
  }

  function parado(G, msg, comoEnviar) {
    G.estado = 'parado';
    const b = G.barra; if (!b) { encerrar(G); aviso(G.P, msg); return; }
    b.classList.remove('zap-pensando');
    qs('.zap-meio', b).innerHTML = '<span class="zap-txt"></span>';
    qs('.zap-txt', b).textContent = msg; qs('.zap-txt', b).title = msg;
    const env = qs('.zap-enviar', b);
    env.innerHTML = comoEnviar ? SVG_ENVIAR : SVG_DENOVO; env.setAttribute('aria-label', comoEnviar ? 'Enviar áudio' : 'Tentar de novo');
  }

  async function transcreverEMandar(G) {
    const { P, onde } = G; G.estado = 'pensando';
    if (G.barra) { G.barra.classList.add('zap-pensando'); qs('.zap-meio', G.barra).innerHTML = '<span class="zap-roda"></span><span class="zap-txt">Transcrevendo…</span>'; }
    const b64 = await new Promise(ok => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result).split(',')[1] || '');
      fr.onerror = () => ok('');
      fr.readAsDataURL(G.blob);
    });
    let r = null;
    try { r = await window.api.ditar({ audio: b64 }); }
    catch (e) { r = { error: String((e && e.message) || e) }; }
    if (G.morto) return;   // apagou (ou fechou o chat) enquanto transcrevia
    const texto = (r && r.texto || '').trim();
    if (!texto) {
      const porque = (r && r.error) || '';
      parado(G, /texto nenhum/i.test(porque) ? 'Não ouvi nada. Tente de novo.' : 'Não transcrevi: ' + (porque || (EQUIPE ? 'sem resposta' : 'sem resposta do Mac')));
      return;
    }
    // o que ele já tinha digitado vai junto, na frente do áudio; anexos pendurados também
    const inp = onde ? onde.inp : qs('.p-input', P.el);
    if (inp) {
      inp.value = (inp.value.trim() ? inp.value.replace(/\s*$/, ' ') : '') + texto;
      inp.dispatchEvent(new Event('input'));
    }
    encerrar(G);
    vibra(15);
    if (onde) { onde.mandar(); return; }
    try { await (inp ? window.send(P) : window.send(P, texto)); }
    catch (e) { aviso(P, 'Não consegui mandar: ' + ((e && e.message) || 'erro')); }
  }

  // o botão do microfone (e o ⌘⇧D) chama alternarDitado(P): aqui ele vira o gravador acima
  const original = window.alternarDitado;
  window.alternarDitado = async function (P) {
    if (!P) return original && original.apply(this, arguments);
    const G = daqui(P); if (G) { seta(G); return; }         // de novo = enviar
    if (!CELULAR && !EQUIPE) {   // este Mac tem o transcritor?
      let pronto = false; try { pronto = !!(await window.api.vozPronta?.()); } catch {}
      if (!pronto) return original.call(this, P);
      if (daqui(P)) return;
    }
    if (atual) guardar(atual);                               // estava gravando em outro lugar: fica guardado lá
    return comecar(P);
  };

  // quem tira o chat da frente avisa por aqui (vozSoltar, no app.js)
  window.AudioZap = {
    em: (P) => [...vivas].some((G) => G.P === P),
    soltar(P, { guardarAudio, onde } = {}) {
      for (const G of [...vivas]) if ((!P || G.P === P) && (onde === undefined || G.onde === onde)) { if (guardarAudio) { if (G === atual) guardar(G); } else encerrar(G); }
    },
    // "Adicionar" com o áudio ainda gravando: para, e o ajuste entra com o texto
    falta(P, onde) { const G = [...vivas].find((x) => x.P === P && x.onde === onde); if (!G) return false; seta(G); return true; },
  };

  // no Mac, Esc apaga e Enter manda, sem parar a IA nem mexer no que está atrás
  if (!CELULAR) window.addEventListener('keydown', (e) => {
    const G = [...vivas].find((x) => x.barra && (x.barra.contains(e.target) || (x === atual && e.target === document.body)));
    if (!G || e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'Escape' && e.key !== 'Enter')) return;
    if (e.key === 'Enter' && e.target.closest?.('.zap-lixo')) return;   // Enter na lixeira apaga
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.key === 'Escape') descartar(G); else seta(G);
  }, true);

  // no celular, app no fundo (trocou de app, bloqueou a tela): o iPhone corta o microfone. Guarda o que deu.
  if (CELULAR) document.addEventListener('visibilitychange', () => { if (document.hidden && atual) guardar(atual); });
})();
