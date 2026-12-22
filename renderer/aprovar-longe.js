/* ================= aprovar de longe (leva 10, bloco D — 14/10/2026) =================
   Só conta e texto: nada de tela, disco, rede ou motor. Quem usa:
     - main.js e aviso-imessage.js: o "o que pede" do aviso (iMessage e Telegram) e o link direto;
     - renderer/longe-celular.js (só no celular): ler o link que abriu a página;
     - tests/aprovar-longe.test.cjs carrega este arquivo sozinho no node.
   O recurso: quando um chat precisa do OK dele e ele não está no Mac, chega um aviso com um
   link que abre no celular o chat certo, com o cartão do pedido em destaque, e ele aprova dali. */
(function (raiz) {
  'use strict';

  const linhaCurta = (s, teto) => {
    const t = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > teto ? t.slice(0, teto - 1).trimEnd() + '…' : t;
  };

  /* ---------- 1. o que o pedido pede, numa frase curta ----------
     pedido: { tipo: 'permissao'|'trava'|'pergunta'|'plano', title, detail, tool, reason, trava }.
     title/detail/tool/reason são os do evento de autorização que o main guarda (o mesmo que vai
     para o cartão). Ex.: "quer rodar git push origin main", "quer editar app.js",
     "tem um plano para você aprovar". A trava ganha "⚠️ ação perigosa:" na frente. */
  const VERBO = {
    Bash: 'quer rodar', Edit: 'quer editar', MultiEdit: 'quer editar', NotebookEdit: 'quer editar',
    Write: 'quer escrever', Read: 'quer ler', WebFetch: 'quer abrir', WebSearch: 'quer pesquisar',
    Glob: 'quer procurar arquivos', Grep: 'quer procurar no código', Task: 'quer chamar um agente',
  };
  const SEM_OBJETO = new Set(['Glob', 'Grep', 'Task']);
  const ehTrava = (p) => !!p && (p.tipo === 'trava' || p.trava === true);
  function oQuePede(p) {
    const x = p && typeof p === 'object' ? p : {};
    if (x.tipo === 'plano') return 'tem um plano para você aprovar';
    if (x.tipo === 'pergunta') return 'tem uma pergunta para você';
    const titulo = String(x.title || '');
    const ferramenta = String(x.tool || (/quer usar:\s*(\S+)/.exec(titulo) || [])[1] || '');
    // o Codex manda "comando\nem /pasta": a pasta não entra na frase
    const linhas = String(x.detail || '').split('\n');
    if (/^em \S/.test(linhas[linhas.length - 1])) linhas.pop();
    let obj = linhas.join(' ').trim();
    // um caminho de arquivo inteiro vira só o nome dele
    if (obj && !/\s/.test(obj) && obj.includes('/') && !/^https?:/i.test(obj)) obj = obj.slice(obj.lastIndexOf('/') + 1) || obj;
    obj = linhaCurta(obj, 90);
    let frase;
    if (VERBO[ferramenta]) frase = VERBO[ferramenta] + (obj && !SEM_OBJETO.has(ferramenta) ? ' ' + obj : '');
    else if (/^Rodar comando/i.test(titulo)) frase = 'quer rodar' + (obj ? ' ' + obj : ' um comando') + (/ (no remoto|na VPS)/i.test(titulo) ? ' no remoto' : '');
    else if (/^mcp__/.test(ferramenta)) frase = 'quer usar ' + ferramenta.split('__').slice(2).join('__').replace(/_/g, ' ') + (obj ? ': ' + obj : '');
    else {
      const t = linhaCurta(titulo.replace(/^Claude quer usar:\s*/i, ''), 50);
      frase = 'pede autorização' + (t ? ': ' + t.charAt(0).toLowerCase() + t.slice(1) : '') + (obj ? ' — ' + obj : '');
    }
    const doAgente = nomeDoAgente(x.agente);
    return (ehTrava(x) ? '⚠️ ação perigosa: ' : '') + linhaCurta(frase, 140) + (doAgente ? ' (agente: ' + doAgente + ')' : '');
  }
  /* leva 12 (5): o pedido veio de um subagente (agente: { tipo, desc } do main). O nome curto
     para o aviso e para o cartão do celular: a descrição que o agente recebeu, ou o tipo. */
  const TIPO_AGENTE = { 'general-purpose': 'Pesquisador geral', Explore: 'Explorador', Plan: 'Arquiteto', 'workflow-subagent': 'Agente do workflow' };
  function nomeDoAgente(a) {
    if (!a || typeof a !== 'object') return '';
    const desc = linhaCurta(a.desc || '', 50);
    if (desc) return desc;
    const tipo = String(a.tipo || '');
    return linhaCurta(TIPO_AGENTE[tipo] || tipo.replace(/[-_:]+/g, ' '), 40) || 'um agente';
  }
  // o motivo da lista de ações perigosas (só a trava tem; o "reason" do Codex comum não entra)
  const motivoDaTrava = (p) => (ehTrava(p) ? linhaCurta(p.reason || p.motivo || '', 120) : '');

  /* ---------- 2. o link direto ----------
     https://<endereço do Mac>/#chat=<id do chat no Mac>&pedido=<chave do pedido>. Vai no #trecho: o
     trecho nunca sai do celular (nem para o servidor nem para log de rede), e a página que abre
     é a de sempre, com a senha e a sessão de sempre. Sem endereço http(s) do celular, sem link. */
  const RE_ID = /^[A-Za-z0-9_-]{1,80}$/;
  const RE_PEDIDO = /^[A-Za-z0-9_.:-]{1,200}$/;
  function linkDireto(base, paneId, pedido) {
    const b = String(base == null ? '' : base).trim();
    const m = /^(https?:\/\/[^\s/?#]+)\/?$/.exec(b);
    if (!m || !RE_ID.test(String(paneId || ''))) return '';
    let l = m[1] + '/#chat=' + encodeURIComponent(paneId);
    if (pedido && RE_PEDIDO.test(String(pedido))) l += '&pedido=' + encodeURIComponent(pedido);
    return l;
  }
  /* "#chat=p3&pedido=cl_p3_1_r9" → { chat: 'p3', pedido: 'cl_p3_1_r9' }. Qualquer outra coisa
     (sem chat, id estranho, lixo) → null: a página abre normal, sem cartão. */
  function lerLinkDireto(trecho) {
    const t = String(trecho == null ? '' : trecho).replace(/^#/, '');
    if (!t || t.length > 400) return null;
    let q;
    try { q = new URLSearchParams(t); } catch (_) { return null; }
    const chat = q.get('chat') || '';
    if (!RE_ID.test(chat)) return null;
    const pedido = q.get('pedido') || '';
    return { chat, pedido: RE_PEDIDO.test(pedido) ? pedido : '' };
  }

  /* ---------- 3. o cartão do celular ----------
     O que o main devolve no longe:ver vira o que a folha mostra. Pura para dar para testar:
     estado 'fechado' (o chat não existe mais), 'resolvido' (nada esperando, ou o pedido do link
     já foi respondido e não há outro), 'pedido' (tem o que aprovar). */
  function estadoDoCartao(r, pedidoDoLink) {
    if (!r || r.existe === false) return { estado: 'fechado', titulo: 'Esse chat foi fechado no Mac', texto: 'Não tem mais nada esperando você nele.' };
    const c = r.cartao;
    if (!c || !c.key) return { estado: 'resolvido', titulo: 'Já resolvido', texto: pedidoDoLink ? 'Esse pedido já foi respondido.' : 'Nada esperando você neste chat.' };
    const outro = !!pedidoDoLink && c.key !== pedidoDoLink;
    return { estado: 'pedido', outro, tipo: c.tipo, pede: oQuePede({ ...c, agente: null }), motivo: motivoDaTrava(c), agente: nomeDoAgente(c.agente) };
  }

  const api = { oQuePede, motivoDaTrava, linkDireto, lerLinkDireto, estadoDoCartao, linhaCurta, nomeDoAgente };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (raiz) raiz.AprovarLonge = api;
})(typeof window !== 'undefined' ? window : null);
