/* ================= "Planejar primeiro" (leva 10, bloco C — 14/10/2026) =================
   Só conta e texto: nada de tela, disco ou motor. Quem usa:
     - app.js (tela do Mac e do celular): os passos do plano aprovado viram a lista do painel de
       passos, a dica "Planejar primeiro?" ao lado do enviar e o recado de "Plano aprovado";
     - main.js: o nome e o conteúdo do arquivo do plano guardado na pasta do projeto, e a
       instrução que vai junto quando o Claude recebe o "aprovado";
     - tests/plano-primeiro.test.cjs carrega este arquivo sozinho no node.
   Pedido (inspirado no Kiro): pedido → plano visível → ele aprova → execução acompanhada, sem ele
   precisar trocar o modo do chat antes e lembrar de trocar de volta depois. */
(function (raiz) {
  'use strict';

  /* ---------- 1. os passos de um plano escrito em markdown ----------
     Lista numerada do primeiro nível (1. / 1) ). Sem número nenhum, vale a de marcadores (- * +).
     Sem lista, títulos numerados ("### 2. Criar a tabela", "## Passo 3 — Testar"). O que está
     dentro de bloco de código não conta (é exemplo, não passo). Sub-itens (mais recuados) também
     não: viram detalhe do passo de cima. Devolve no formato que o painel de passos já entende
     ({ step, status }), sempre "a fazer": quem marca o andamento é o agente (TodoWrite /
     update_plan), que troca a lista inteira quando começa. */
  const TETO_PASSOS = 30;
  const TETO_TEXTO_PASSO = 200;
  const RE_ITEM = /^([ \t]*)(?:(\d{1,3})[.)]|[-*+])[ \t]+(.+)$/;
  const RE_TITULO_NUMERADO = /^#{2,4}[ \t]+(?:passo|etapa|step|fase)?[ \t]*\d{1,3}[ \t]*[.):\-–—]?[ \t]*(.+)$/i;

  function limparPasso(t) {
    let s = String(t || '')
      .replace(/^\[[ xX]\][ \t]*/, '')                 // caixinha de tarefa "- [ ] "
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')       // [texto](link) → texto
      .replace(/(\*\*|__)(.*?)\1/g, '$2')              // negrito
      .replace(/`([^`]*)`/g, '$1')                     // código no meio da frase
      .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,;:])/g, '$1$2')   // itálico
      .replace(/\s+/g, ' ').trim()
      .replace(/:$/, '').trim();
    if (s.length > TETO_TEXTO_PASSO) s = s.slice(0, TETO_TEXTO_PASSO - 1).replace(/\s+\S*$/, '') + '…';
    return s;
  }
  function recuo(espacos) { return String(espacos || '').replace(/\t/g, '    ').length; }
  function linhasForaDeCodigo(texto) {
    const fora = [];
    let cerca = '';
    for (const linha of String(texto || '').split(/\r?\n/)) {
      const m = /^[ \t]*(```|~~~)/.exec(linha);
      if (m) { if (!cerca) cerca = m[1]; else if (m[1] === cerca) cerca = ''; continue; }
      if (!cerca) fora.push(linha);
    }
    return fora;
  }
  function passosDoPlano(texto) {
    const linhas = linhasForaDeCodigo(texto);
    const itens = [];
    for (const l of linhas) {
      const m = RE_ITEM.exec(l);
      if (m) itens.push({ recuo: recuo(m[1]), numerado: m[2] !== undefined, texto: m[3] });
    }
    let escolhidos = [];
    if (itens.length) {
      const menor = Math.min(...itens.map((i) => i.recuo));
      const topo = itens.filter((i) => i.recuo <= menor + 1);
      const numerados = topo.filter((i) => i.numerado);
      escolhidos = (numerados.length ? numerados : topo).map((i) => i.texto);
    }
    if (!escolhidos.length) {
      for (const l of linhas) { const m = RE_TITULO_NUMERADO.exec(l.trim()); if (m) escolhidos.push(m[1]); }
    }
    return escolhidos.map(limparPasso).filter(Boolean).slice(0, TETO_PASSOS)
      .map((step) => ({ step, status: 'pending' }));
  }

  /* ---------- 2. o arquivo do plano guardado ----------
     `.cockpit/planos/AAAA-MM-DD HHMM <Título Curto>.md` na pasta do projeto. O título segue a
     regra de nomes que ele vê: palavras com a primeira letra maiúscula, acento certo,
     conectivos curtos em minúsculo, sigla e marca do jeito delas (IA, WhatsApp, calc.py). */
  const CONECTIVOS = new Set(['a', 'o', 'as', 'os', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
    'com', 'por', 'para', 'pra', 'ao', 'aos', 'à', 'às', 'um', 'uma', 'ou']);
  const TETO_TITULO = 48;
  function palavraDoTitulo(p, i) {
    if (!p) return p;
    const min = p.toLocaleLowerCase('pt-BR');
    if (i > 0 && CONECTIVOS.has(min.replace(/[.,;]+$/, ''))) return min;
    // sigla, marca (WhatsApp, iPhone), arquivo (calc.py), número: fica como veio
    if (/[A-ZÀ-Ý]/.test(p.slice(1)) || /[\d._]/.test(p)) return p;
    return p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1);
  }
  function tituloDoPlano(texto) {
    const linhas = linhasForaDeCodigo(texto).map((l) => l.trim()).filter(Boolean);
    let t = '';
    const titulo = linhas.find((l) => /^#{1,3}\s+\S/.test(l));
    if (titulo) t = titulo.replace(/^#{1,3}\s+/, '');
    else if (linhas.length) t = linhas[0].replace(/^(?:[-*+>]|\d{1,3}[.)])\s+/, '');
    t = t.replace(/^(?:o\s+)?(?:plano|plan)\s*(?:[:—–-]\s*|$)/i, '');
    t = limparPasso(t)
      .replace(/[\\/:*?"<>|#`[\]{}()!@$%^&=~+;]/g, ' ')
      .replace(/[\x00-\x1f]/g, '')
      .replace(/\s+,/g, ',').replace(/\s+/g, ' ').replace(/^[\s.,-]+|[\s.,-]+$/g, '');
    if (t.length > TETO_TITULO) t = t.slice(0, TETO_TITULO).replace(/\s+\S*$/, '').replace(/[\s.,-]+$/, '');
    const palavras = t.split(' ').filter(Boolean);
    // cortado no meio ("… e a IA do"): o conectivo solto no fim sai
    while (palavras.length > 1 && CONECTIVOS.has(palavras[palavras.length - 1].toLocaleLowerCase('pt-BR'))) palavras.pop();
    return palavras.map(palavraDoTitulo).join(' ') || 'Plano';
  }
  const dois = (n) => String(n).padStart(2, '0');
  function nomeDoArquivo(texto, quando) {
    const d = quando instanceof Date && !isNaN(quando) ? quando : new Date();
    const data = d.getFullYear() + '-' + dois(d.getMonth() + 1) + '-' + dois(d.getDate());
    return data + ' ' + dois(d.getHours()) + dois(d.getMinutes()) + ' ' + tituloDoPlano(texto) + '.md';
  }
  // com o nome já usado na mesma pasta (dois planos no mesmo minuto): " 2", " 3"…
  function nomeLivre(nome, existe) {
    if (!existe(nome)) return nome;
    const base = nome.replace(/\.md$/, '');
    for (let i = 2; i < 100; i++) { const n = base + ' ' + i + '.md'; if (!existe(n)) return n; }
    return base + ' ' + Date.now() + '.md';
  }
  const NOME_MOTOR = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', acp: 'agente ACP' };
  function conteudoDoArquivo({ texto, quando, motor } = {}) {
    const d = quando instanceof Date && !isNaN(quando) ? quando : new Date();
    const em = dois(d.getDate()) + '/' + dois(d.getMonth() + 1) + '/' + d.getFullYear() + ' às ' + dois(d.getHours()) + ':' + dois(d.getMinutes());
    const quem = NOME_MOTOR[motor] ? ' · ' + NOME_MOTOR[motor] : '';
    return '> Plano aprovado no Cockpit em ' + em + quem + '\n\n' + String(texto || '').trim() + '\n';
  }

  /* ---------- 3. a dica discreta "Planejar primeiro?" ----------
     Só no "Sem pedir permissão" (nos outros modos ele já vê cada passo antes), com a IA que sabe
     planejar e com o Planejar primeiro ainda desligado. Mensagem grande (mais de ~600 letras) ou
     com várias ordens numeradas (3 ou mais linhas "1. …"). Comando "/" não conta. */
  const LIMITE_SUGESTAO = 600;
  const MIN_ORDENS = 3;
  function deveSugerir({ texto, modo, podePlanejar, ligado } = {}) {
    if (!podePlanejar || ligado || modo !== 'bypass') return false;
    const t = String(texto || '').trim();
    if (!t || t.startsWith('/')) return false;
    if (t.length > LIMITE_SUGESTAO) return true;
    const ordens = t.split(/\r?\n/).filter((l) => /^\s*\d{1,2}[.)]\s+\S/.test(l)).length;
    return ordens >= MIN_ORDENS;
  }

  /* ---------- 4. o recado de aprovado ----------
     Vai junto com o "pode executar" para o agente seguir os passos e marcar o andamento na lista
     dele: é isso que faz o painel de passos andar. No Claude vai dentro da resposta do
     ExitPlanMode (testado ao vivo: o texto chega ao modelo como parte do plano aprovado). */
  function instrucaoAoAprovar(motor) {
    const lista = motor === 'claude' ? ' (TodoWrite)' : motor === 'codex' ? ' (update_plan)' : '';
    return 'Siga os passos do plano na ordem e vá marcando o andamento na sua lista de tarefas' + lista + '.';
  }
  function textoDeAprovar(motor) { return 'Plano aprovado. Pode executar. ' + instrucaoAoAprovar(motor); }

  const api = {
    TETO_PASSOS, passosDoPlano, limparPasso,
    tituloDoPlano, nomeDoArquivo, nomeLivre, conteudoDoArquivo,
    LIMITE_SUGESTAO, MIN_ORDENS, deveSugerir,
    instrucaoAoAprovar, textoDeAprovar,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (raiz) raiz.PlanoPrimeiro = api;
})(typeof window !== 'undefined' ? window : null);
