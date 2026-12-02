/* ================= leva 11 (1): revisar por print — as peças puras (15/10/2026) =================
   Só texto e conta: nada de tela, disco ou motor. O app.js chama na hora de desenhar; o teste
   (tests/revisar-print.test.cjs) carrega este arquivo sozinho no node. Carrega também no
   celular (index-web.html).
     - paginasNoTexto: a resposta falou de uma página local? (localhost ou um .html)
     - imagemGerada: o passo de uma ferramenta salvou/tirou uma imagem? (Write de .png, print do
       Playwright ou do chrome-devtools com nome de arquivo)
     - regiaoDasMarcas: o pedaço da imagem que vai para o chat (a faixa em volta das marcas)
     - textoDoEnvio: a mensagem que acompanha a imagem marcada
   A regra de SEGURANÇA (o que pode virar print) mora no main (print-pagina.js): aqui é só a
   peneira de "parece uma página", o main confere de novo. */
(function (raiz) {
  'use strict';

  const RE_URL_LOCAL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#][^\s"'<>()[\]`]*)?/gi;
  // .html sem espaço no meio (index.html, site/index.html, /Users/…/pagina.html, file:///…)
  const RE_HTML_SOLTO = /(?:^|[\s"'(=:[])((?:file:\/\/)?(?:~\/|\/|\.{1,2}\/)?[^\s"'<>()[\]`|*]{0,400}?\.html?)(?=$|[\s"'<>()[\]`.,;:!?*])/gi;
  // entre crases ou em link de markdown pode ter espaço ("1. Clientes/Pedro Quadrado/index.html")
  const RE_HTML_CRASE = /`([^`\n]{1,400}\.html?)`/gi;
  const RE_HTML_LINK = /\]\(([^)\n]{1,400}\.html?)\)/gi;
  // caminho absoluto do Mac com espaço entre palavras (o mesmo jeito do linkarArquivos do app)
  const RE_HTML_MAC = /(\/(?:Users|tmp|private|Volumes)\/(?:[^\s"'<>)`]|\s(?=[^\s"'<>)`])){1,400}?\.html?)(?![A-Za-z0-9])/gi;
  // o mesmo no Windows: "C:\\Users\\João\\Meus Projetos\\site\\index.html" (letra do disco + \\)
  const RE_HTML_WIN = /\b([A-Za-z]:\\(?:[^\s"'<>)`]|\s(?=[^\s"'<>)`])){1,400}?\.html?)(?![A-Za-z0-9])/gi;
  const limparFim = (s) => String(s).replace(/[.,;:!?]+$/, '');

  /* Os endereços de página local que o texto cita, na ordem em que aparecem, sem repetir.
     O app usa o ÚLTIMO (a resposta costuma fechar com "abra em …"). Teto de 8. */
  /* leva 13, G3: o bloco ```artefato (mini página) é CÓDIGO de uma página, não "abra em …".
     Um endereço local dentro dele (fetch, <img>, link) não pode virar print sozinho: o print
     abriria esse endereço de verdade, fora da caixa trancada da mini página. Sai antes da busca
     (bloco aberto, ainda chegando, também). */
  const RE_BLOCO_ARTEFATO = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[ \t]*(?:artefato|artifact|cart[oõ]es)\b[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[`~]*[ \t]*(?=\n|$)|$)/gi;
  const semArtefatos = (t) => String(t).replace(RE_BLOCO_ARTEFATO, '$1');
  function paginasNoTexto(texto) {
    const t = semArtefatos(String(texto || '').slice(0, 400000)).slice(0, 60000);
    const achados = [];
    const por = (re, grupo) => {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(t))) {
        const v = limparFim(m[grupo]);
        // o caminho com espaço não atravessa OUTRO arquivo ("salvei /Users/…/a.png e abra b.html")
        if ((re === RE_HTML_MAC || re === RE_HTML_WIN) && /\.[A-Za-z0-9]{1,6}\s/.test(v)) continue;
        const i = m.index + m[0].indexOf(m[grupo]);
        achados.push({ i, f: i + v.length, v });
      }
    };
    por(RE_URL_LOCAL, 0);
    por(RE_HTML_CRASE, 1);
    por(RE_HTML_LINK, 1);
    por(RE_HTML_MAC, 1);
    por(RE_HTML_WIN, 1);
    por(RE_HTML_SOLTO, 1);
    // quem começa antes e é mais comprido ganha: o pedaço "Quadrado/index.html" de um caminho
    // com espaço não vira uma página à parte
    achados.sort((a, b) => a.i - b.i || b.f - a.f);
    const semSobra = [];
    for (const a of achados) { const u = semSobra[semSobra.length - 1]; if (!u || a.i >= u.f) semSobra.push(a); }
    achados.length = 0; achados.push(...semSobra);
    const vistos = new Set(), lista = [];
    for (const a of achados) {
      const v = a.v.trim();
      if (!v || /^https?:\/\/(?!localhost|127\.0\.0\.1|\[::1\])/i.test(v)) continue;
      // um .html que é pedaço de URL de fora (https://site.com/a.html) não é página local
      if (/^\/\//.test(v)) continue;
      const antes = t.slice(Math.max(0, a.i - 12), a.i + 1);
      if (!/^https?:/i.test(v) && /https?:\/\/[^\s]*$/i.test(antes)) continue;
      if (vistos.has(v)) continue;
      vistos.add(v); lista.push(v);
      if (lista.length >= 8) break;
    }
    return lista;
  }

  const EXT_IMAGEM = /\.(png|jpe?g|webp|gif)$/i;
  const FERRAMENTAS_DE_ESCRITA = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'create_file']);
  /* print do agente salvo em arquivo: Playwright (browser_take_screenshot {filename}),
     chrome-devtools (take_screenshot {filePath}) e parecidos */
  const RE_FERR_PRINT = /(?:take_screenshot|screenshot)$/i;
  function juntar(pasta, c) {
    const s = String(c || '');
    if (!s) return '';
    if (s.startsWith('/')) return s;
    if (!pasta || !String(pasta).startsWith('/')) return '';
    const partes = String(pasta).replace(/\/+$/, '').split('/');
    for (const p of s.replace(/^\.\//, '').split('/')) {
      if (p === '..') partes.pop(); else if (p && p !== '.') partes.push(p);
    }
    return partes.join('/') || '/';
  }
  /* O passo de uma ferramenta deixou uma IMAGEM no disco? Devolve o caminho absoluto ou ''. */
  function imagemGerada(ferramenta, entrada, pasta) {
    const nome = String(ferramenta || '').replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
    const e = entrada && typeof entrada === 'object' ? entrada : {};
    let c = '';
    if (FERRAMENTAS_DE_ESCRITA.has(nome)) c = e.file_path || e.path || e.notebook_path || '';
    else if (RE_FERR_PRINT.test(nome)) c = e.filename || e.filePath || e.path || '';
    if (!c || !EXT_IMAGEM.test(String(c))) return '';
    return juntar(pasta, c);
  }

  /* A faixa da imagem que vai para o chat. Página longa (um print de 7800 px) inteira vira uma
     tira ilegível: com marcas, vai a faixa em volta delas (com margem e pelo menos uma tela
     de altura); sem marca, vai a imagem toda. marcas: [{ x, y, w, h }] em px da imagem. */
  function regiaoDasMarcas(marcas, largura, altura, opcoes) {
    const o = opcoes || {};
    const L = Math.max(1, Math.round(largura)), A = Math.max(1, Math.round(altura));
    const lista = (marcas || []).filter((m) => m && [m.x, m.y, m.w, m.h].every((n) => Number.isFinite(n)));
    if (!lista.length) return { x: 0, y: 0, w: L, h: A, inteira: true };
    const margem = o.margem != null ? o.margem : Math.round(L * 0.35);
    const minimo = Math.min(A, o.minimo != null ? o.minimo : Math.round(L * 0.65));
    let topo = Math.min(...lista.map((m) => m.y)), base = Math.max(...lista.map((m) => m.y + m.h));
    topo = Math.max(0, Math.floor(topo - margem));
    base = Math.min(A, Math.ceil(base + margem));
    if (base - topo < minimo) {
      const falta = minimo - (base - topo);
      topo = Math.max(0, topo - Math.ceil(falta / 2));
      base = Math.min(A, topo + minimo);
      topo = Math.max(0, base - minimo);
    }
    return { x: 0, y: topo, w: L, h: base - topo, inteira: topo === 0 && base === A };
  }

  /* Encolhe (x, y) para o lado maior caber em `teto` (a IA recusa imagem enorme). */
  function escalaParaCaber(w, h, teto) {
    const maior = Math.max(w, h, 1);
    return maior > teto ? teto / maior : 1;
  }

  const NOME_TAMANHO = { computador: 'no computador', celular: 'no celular' };
  /* A mensagem que acompanha a imagem marcada. comentario: o que ele escreveu. origem: o
     endereço da página (ou o nome da imagem). recorte: a faixa (para dizer onde fica na página). */
  function textoDoEnvio(o) {
    const p = o || {};
    const comentario = String(p.comentario || '').trim();
    const partes = [];
    if (p.origem) {
      let onde = 'Print de ' + p.origem + (NOME_TAMANHO[p.tamanho] ? ' ' + NOME_TAMANHO[p.tamanho] : '');
      if (p.recorte && !p.recorte.inteira && p.alturaTotal) onde += ', só o trecho de ' + p.recorte.y + ' a ' + (p.recorte.y + p.recorte.h) + ' px do topo (a página tem ' + p.alturaTotal + ' px)';
      partes.push(onde + '.');
    }
    if (p.marcou) partes.push('Marquei em cima da imagem o que quero mudar.');
    const rodape = partes.join(' ');
    if (!comentario) return rodape || 'Olhe a imagem anexada.';
    return comentario + (rodape ? '\n\n(' + rodape + ')' : '');
  }

  /* "Ver como ficou" existe neste chat? Só Claude/Codex/Gemini/ACP rodando NESTE Mac: a página
     local de um chat da VPS está lá, não aqui. */
  function podeVerComoFicou(chat) {
    const c = chat || {};
    return !c.vps && !!c.cwd && String(c.cwd).startsWith('/');
  }
  /* "Continuar no Terminal" existe neste chat? Só Claude e Codex (o Gemini e os agentes ACP não
     têm como retomar a mesma conversa no Terminal) e só neste Mac (VPS: o botão some). */
  function podeContinuarNoTerminal(chat) {
    const c = chat || {};
    return (c.engine === 'claude' || c.engine === 'codex') && !c.vps;
  }

  const api = { paginasNoTexto, imagemGerada, regiaoDasMarcas, escalaParaCaber, textoDoEnvio, podeVerComoFicou, podeContinuarNoTerminal, EXT_IMAGEM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (raiz) raiz.RevisarPrint = api;
})(typeof window !== 'undefined' ? window : null);
