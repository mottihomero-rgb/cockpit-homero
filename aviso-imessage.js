'use strict';
/* Aviso no iPhone por iMessage para ele mesmo (leva 9, 4d). Desligado por padrão: ele liga em
   Ajustes › Entrada e escreve o próprio número ou e-mail do iMessage.

   Leva 10 (bloco D, "aprovar de longe"): este arquivo virou a regra ÚNICA dos avisos de longe.
   O Telegram (aviso-telegram.js, pela caixa de saída de uma ponte do Telegram) entra aqui como segundo
   canal: mesma olhada, mesmas regras de quando avisar, o MESMO antispam (um aviso por pedido e o
   teto por hora contam o acontecimento, não o canal) e o mesmo arquivo imessage-avisos.json.
   O texto diz o que o chat pede ("quer rodar git push origin main", "tem um plano para você
   aprovar"; a trava sai como ação perigosa com o motivo) e leva o link direto que abre no
   celular o chat certo com o cartão em destaque (renderer/aprovar-longe.js).

   Quando avisa (sempre com ele LONGE: a janela do Cockpit sem foco, ou — leva 10, ajuste final —
   a tela bloqueada, o Mac dormindo ou ele parado há 3 min, ver criarPresenca; com ele usando o
   Mac, nada sai):
     - espera: um chat está em "Precisa de você" há mais de ESPERA_MS (2 min);
     - fim: um chat que trabalhou mais de TURNO_LONGO_MS (5 min) acabou e está "Pronto";
     - limite: o limite de uso voltou e o Cockpit religou o chat sozinho.
   O estado vem do MESMO retrato da barra de menus (menus-mac.js), que é a conta da torre.

   Antispam: um aviso por chat por acontecimento (a chave leva o momento em que ele começou: o
   mesmo pedido parado não avisa duas vezes; um pedido novo do mesmo chat avisa) e no máximo
   TETO_HORA avisos por hora, somando tudo. As duas memórias moram num arquivo pequeno na pasta
   de dados (imessage-avisos.json, via lerEstado/gravarEstado): reabrir o app não zera o teto
   nem repete o aviso de um acontecimento já avisado. Entrada com mais de 24 h sai.

   Como sai: osascript com o roteiro FIXO abaixo e o destino e o texto como ARGUMENTOS (on run
   argv). Nada do texto (que leva o nome da conversa, escrito pelo motor) entra no roteiro: não
   há aspas para escapar nem como injetar AppleScript. O destino é só o que ele escreveu no
   ajuste — quem envia lê do config, nunca de um pedido que chega pelo IPC.

   A trava de segurança (trava-perigo.js) barra "osascript … Messages … send" quando é um AGENTE
   que pede. Este aviso não passa por agente nem por shell: é o próprio Cockpit chamando o
   execFile, com os argumentos separados. Um agente não alcança este caminho: o canal do teste
   só existe na janela do Mac (fora do mapa do celular) e não recebe destino nem texto. */

const longe = require('./renderer/aprovar-longe');
const { semMarcacao } = require('./aviso-telegram');
/* auditoria leva 10: o aviso agora leva o COMANDO ("quer rodar curl -H 'Authorization: Bearer …'")
   e vai para o Mensagens e para o Telegram (servidor de fora). Passa pela mesma máscara do
   cockpit.log: o valor do segredo vira *** e o começo fica para ainda dar para entender. */
/* g4-seguranca: a máscara do log da referência (log-cockpit.js), trazida para cá para não depender
   de outro arquivo: o valor do segredo vira *** e o começo fica, para ainda dar para entender. */
// ordem importa: os formatos com prefixo conhecido primeiro, os genéricos (NOME=valor) depois
const REGRAS = [
  // senha dentro de URL: https://usuario:senha@host → https://usuario:***@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@'"]+):([^\s@/'"]+)@/gi, '$1$2:***@'],
  // cabeçalho de autorização: Bearer/Basic/token <valor>
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g, '$1 ***'],
  [/(authorization["']?\s*[:=]\s*["']?)(?:token\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  // chaves com prefixo conhecido
  [/\b(sk-(?:ant-|proj-|live-|test-)?)[A-Za-z0-9_-]{12,}/g, '$1***'],          // OpenAI, Anthropic, Stripe
  [/\b(gh[pousr]_)[A-Za-z0-9]{16,}/g, '$1***'],                                // GitHub
  [/\b(github_pat_)[A-Za-z0-9_]{16,}/g, '$1***'],
  [/\b(xox[abprse]-)[A-Za-z0-9-]{8,}/g, '$1***'],                              // Slack
  [/\b(AIza)[0-9A-Za-z_-]{30,}/g, '$1***'],                                    // Google
  [/\b(AKIA)[0-9A-Z]{16}\b/g, '$1***'],                                        // AWS
  [/\b(glpat-)[A-Za-z0-9_-]{16,}/g, '$1***'],                                  // GitLab
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'eyJ***'], // JWT
  // opção de linha de comando: --token=x, --api-key x, --password=x, -p? (não: curto demais)
  [/(--?[A-Za-z0-9-]*(?:token|api-?key|secret|password|passwd|senha)[A-Za-z0-9-]*)(=|\s+)(?!-)("[^"]*"|'[^']*'|\S+)/gi, '$1$2***'],
  // variável de ambiente: API_KEY=x, GITHUB_TOKEN="x", DB_PASSWORD='x'. Auditoria 2 da leva 9:
  // também o .env colado com nomes curtos (STRIPE_KEY, NOTION_KEY, DB_PASS, MYSQL_PWD)
  [/\b([A-Za-z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|SENHA|ACCESS_?KEY|PRIVATE_?KEY|_KEY|_PASS|_PWD)[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s"';&|]+)/gi, '$1=***'],
  // senha colada na opção curta: mysql -pSENHA (o "-p SENHA" do mysql é o nome do banco),
  // sshpass -p SENHA, curl -u usuario:SENHA
  [/(\bmysql(?:dump|admin)?\b[^\n;&|]*?\s-p)(?=\S)(\S+)/g, '$1***'],
  [/(\bsshpass\b[^\n;&|]*?\s-p\s*)(\S+)/g, '$1***'],
  [/(\s(?:-u|--user)[\s=]+)([^\s:'"]+):([^\s'"]+)/g, '$1$2:***'],
  // JSON: "token": "x", "apiKey": "x", "senha": "x"
  [/("[A-Za-z0-9_-]*(?:token|secret|password|passwd|senha|api_?key|apikey)[A-Za-z0-9_-]*"\s*:\s*)"[^"]*"/gi, '$1"***"'],
];
function mascararSegredos(texto) {
  let s = String(texto == null ? '' : texto);
  for (const [re, troca] of REGRAS) s = s.replace(re, troca);
  return s;
}

const ESPERA_MS = 2 * 60 * 1000;
const OCIOSO_MS = 3 * 60 * 1000;
const TURNO_LONGO_MS = 5 * 60 * 1000;
const TETO_HORA = 6;
const HORA = 60 * 60 * 1000;

const ROTEIRO = [
  'on run argv',
  'set alvo to item 1 of argv',
  'set texto to item 2 of argv',
  'tell application "Messages"',
  'set servico to 1st account whose service type = iMessage',
  'send texto to participant alvo of servico',
  'end tell',
  'end run',
];
/* osascript -e … -e … -- destino texto. O "--" fecha as opções: nem um destino começando com
   "-" seria lido como opção (e o destino já é validado antes). */
function argsOsascript(destino, texto) {
  const a = [];
  for (const linha of ROTEIRO) a.push('-e', linha);
  a.push('--', String(destino), String(texto));
  return a;
}

/* Telefone (+55 11 99999-0000, com ou sem espaço, traço e parênteses) ou e-mail. Devolve o
   destino limpo (telefone só com + e dígitos) ou o motivo da recusa. */
function validarDestino(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return { ok: false, erro: 'Escreva o seu número ou e-mail do iMessage.' };
  if (t.length > 120 || /[\u0000-\u001f\u007f]/.test(t)) return { ok: false, erro: 'Esse destino não parece um número nem um e-mail.' };
  if (/^[^\s@,;<>"'()]+@[^\s@,;<>"'()]+\.[^\s@,;<>"'()]{2,}$/.test(t)) return { ok: true, destino: t.toLowerCase() };
  if (/^\+?[\d\s().-]+$/.test(t)) {
    const so = t.replace(/[^\d+]/g, '');
    const digitos = so.replace(/\+/g, '');
    if (so.indexOf('+') > 0 || digitos.length < 8 || digitos.length > 15) return { ok: false, erro: 'O número precisa ter de 8 a 15 dígitos (ex.: +55 11 99999-0000).' };
    return { ok: true, destino: (so.startsWith('+') ? '+' : '') + digitos };
  }
  return { ok: false, erro: 'Esse destino não parece um número nem um e-mail.' };
}

const linhaCurta = (s, teto) => {
  const t = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > teto ? t.slice(0, teto - 1).trimEnd() + '…' : t;
};
const FRASE = {
  espera: 'está esperando você',
  fim: 'terminou',
  limite: 'o limite de uso voltou e ele continuou',
};
/* "🔔 Cockpit · Claude · Nome do chat: quer rodar git push origin main" + o motivo (só a trava) +
   o link direto do chat no celular, quando o acesso pelo celular está ligado (senão "Abra o
   Cockpit no Mac."). canal 'telegram': o que vem de fora perde os sinais de markdown e o link vai
   no formato [texto](url), que a ponte transforma em link tocável. */
function textoDoAviso({ tipo, ia, titulo, link, pede, motivo, canal, maquina }) {
  const tg = canal === 'telegram';
  /* Windows (canal 'windows'): o aviso nativo aparece no PRÓPRIO computador e o clique abre o
     chat; link do celular e "Abra o Cockpit no …" não fazem sentido ali */
  const nativo = canal === 'windows';
  const limpo = (x) => (tg ? semMarcacao(mascararSegredos(x)) : mascararSegredos(x));
  const l = typeof link === 'string' && /^https?:\/\/[^\s()<>]+$/.test(link) ? link : '';
  const linhas = [];
  if (tipo === 'teste') linhas.push('🔔 Cockpit: teste do aviso ' + (tg ? 'no Telegram' : nativo ? 'do Windows' : 'no iPhone'));
  // leva 12 (ideia 2): robô do Cockpit terminou — "🔔 Cockpit · Rotina · Resumo da manhã: Resumo da manhã · pronto"
  else if (tipo === 'robo') linhas.push('🔔 Cockpit · ' + limpo(linhaCurta(ia, 60) || 'Rotina') + ': ' + limpo(linhaCurta(titulo, 120) || 'terminou') + ' (em Rotinas › Para revisar)');   // leva 18: a caixa mora no painel Rotinas
  else {
    const nome = linhaCurta(titulo, 60) || 'chat';
    const frase = tipo === 'espera' && pede ? linhaCurta(pede, 140) : (FRASE[tipo] || FRASE.espera);
    linhas.push('🔔 Cockpit · ' + limpo(linhaCurta(ia, 20)) + ' · ' + limpo(nome) + ': ' + limpo(frase));
    const m = tipo === 'espera' ? linhaCurta(motivo, 120) : '';
    if (m) linhas.push('Motivo: ' + limpo(m));
  }
  if (nativo) return linhas.join('\n');
  if (l) linhas.push(tg ? '👉 [Abrir no celular](' + l + ')' : l);
  else if (tipo !== 'teste') linhas.push('Abra o Cockpit no ' + (maquina || 'Mac') + '.');
  return linhas.join('\n');
}

/* o que vai para o disco: { avisados: { chave: quando }, enviados: [quando] }. Lixo, número
   estranho ou entrada velha (> 24 h) não volta; teto de 500 chaves para o arquivo não crescer. */
function estadoLimpo(bruto, t) {
  const b = bruto && typeof bruto === 'object' ? bruto : {};
  const vale = (x) => typeof x === 'number' && isFinite(x) && x <= t + 60 * 1000 && t - x <= 24 * HORA;
  const avisados = new Map();
  const a = b.avisados && typeof b.avisados === 'object' && !Array.isArray(b.avisados) ? b.avisados : {};
  for (const k of Object.keys(a).slice(-500)) if (typeof k === 'string' && k.length <= 300 && vale(a[k])) avisados.set(k, a[k]);
  const enviados = (Array.isArray(b.enviados) ? b.enviados : []).filter((x) => vale(x) && t - x < HORA).slice(-TETO_HORA * 2);
  return { avisados, enviados };
}

/* opts: { enviar(destino, texto) -> Promise, nomeIA(engine), agora(), aoFalhar(erro, canal), registrar(...),
   lerEstado() -> objeto|null, gravarEstado(objeto), enviarTelegram(texto) -> Promise } — lerEstado
   e gravarEstado guardam o antispam no disco; enviarTelegram é o segundo canal (leva 10, D).
   observar(retrato, { focado, longe, ultimoToque, ligado, destino, link, telegram }) olha o retrato
   da torre e manda o que for preciso: ligado/destino = iMessage, telegram = true liga o Telegram,
   link = o endereço do celular (o link direto de cada chat sai dele); longe/ultimoToque vêm da
   presença (criarPresenca). Devolve a lista do que mandou (testes e log). */
function criarAvisos(opts) {
  const o = opts || {};
  const agora = o.agora || Date.now;
  /* Windows: o 3º canal é o aviso nativo do sistema (enviarNotificacao(texto, { paneId })), no
     lugar do iMessage, que não existe lá. maquina: 'computador' no Windows ("Abra o Cockpit no …"). */
  const maquina = o.maquina || 'Mac';
  const temNativo = typeof o.enviarNotificacao === 'function';
  const nomeIA = o.nomeIA || ((e) => e || 'IA');
  // chave -> quando avisou (a chave já diz qual acontecimento) e os horários dos últimos envios,
  // para o teto por hora. Começam do disco (na primeira olhada, não ao carregar o módulo): reabrir
  // o app não zera nenhum dos dois.
  let avisados = new Map();
  let enviados = [];
  let lido = false, mudou = false;
  function lerDoDisco() {
    if (lido) return;
    lido = true;
    try { if (o.lerEstado) { const e = estadoLimpo(o.lerEstado(), agora()); avisados = e.avisados; enviados = e.enviados; } } catch {}
  }
  function guardar() {
    if (!mudou || !o.gravarEstado) return;
    mudou = false;
    const a = {};
    for (const [k, v] of [...avisados].slice(-500)) a[k] = v;
    try { o.gravarEstado({ avisados: a, enviados: enviados.slice() }); } catch {}
  }
  let ocupadosAntes = new Map();      // id -> { desde } da olhada anterior
  let limitesVistos = new Map();      // id -> voltouDoLimiteEm já conhecido
  let primeiraOlhada = true;
  let tetoAnotado = 0;

  function cabeNoTeto(t) {
    enviados = enviados.filter((x) => t - x < HORA);
    return enviados.length < TETO_HORA;
  }
  // um acontecimento = um envio no teto, saia por um canal ou pelos dois
  function mandar(saidas, t) {
    enviados.push(t);
    mudou = true;
    for (const s of saidas) {
      Promise.resolve()
        .then(() => s.enviar())
        .catch((e) => { try { if (o.aoFalhar) o.aoFalhar(e, s.canal); } catch {} });
    }
  }

  function observar(retrato, estado) {
    lerDoDisco();
    const st = estado || {};
    const t = agora();
    const grupos = (retrato && retrato.grupos) || [];
    const itensDe = (id) => (grupos.find((g) => g.id === id) || { itens: [] }).itens;
    const espera = itensDe('espera'), ocupado = itensDe('ocupado'), pronta = itensDe('pronta');

    // o que aconteceu nesta olhada (mesmo que não dê para avisar agora)
    const candidatos = [];
    /* leva 10 (D): um aviso POR PEDIDO. O chat que responde um pedido e já cai no próximo sem
       sair de "Precisa de você" (dois comandos seguidos) avisa de novo: a chave leva a chave do
       pedido, e os 2 min contam de quando ESTE pedido chegou. Sem pedido conhecido, vale o de
       antes (o começo da espera). */
    for (const it of espera) {
      const p = it.pedido && it.pedido.key ? it.pedido : null;
      const desde = (p && p.desde) || it.desde;
      if (desde && t - desde >= ESPERA_MS) candidatos.push({ chave: 'espera:' + it.id + ':' + (p ? p.key : it.desde), tipo: 'espera', it, desde });
    }
    /* Turno que acabou: o chat estava em "Trabalhando" na olhada anterior e agora não está nem
       trabalhando nem esperando você, mas continua aberto (em "Pronto", ou parado sem a marca
       de novo — o chat que estava em foco quando ele saiu do Mac não ganha a marca). O turno
       conta do começo dele até agora. Chat fechado não avisa. */
    const idsOcupado = new Set(ocupado.map((it) => it.id));
    const idsEspera = new Set(espera.map((it) => it.id));
    const vivos = new Set([...((retrato && retrato.vivos) || []), ...espera.map((it) => it.id), ...ocupado.map((it) => it.id), ...pronta.map((it) => it.id)]);
    for (const [id, antes] of ocupadosAntes) {
      if (idsOcupado.has(id) || idsEspera.has(id) || !vivos.has(id)) continue;
      if (antes.desde && t - antes.desde >= TURNO_LONGO_MS) {
        const it = pronta.find((x) => x.id === id) || { id, engine: antes.engine, titulo: antes.titulo };
        candidatos.push({ chave: 'fim:' + id + ':' + antes.desde, tipo: 'fim', it });
      }
    }
    const todos = [...espera, ...ocupado, ...pronta];
    for (const it of todos) {
      const v = it.voltouDoLimiteEm || 0;
      const conhecido = limitesVistos.get(it.id) || 0;
      // na primeira olhada (app abrindo) o que já estava lá é passado: não avisa
      if (v > conhecido && !primeiraOlhada) candidatos.push({ chave: 'limite:' + it.id + ':' + v, tipo: 'limite', it });
    }

    // a memória da próxima olhada anda sempre, avisando ou não: o turno que acabou com ele
    // olhando a tela não vira aviso atrasado quando a janela perder o foco depois
    const novosOcupados = new Map();
    for (const it of ocupado) {
      const antes = ocupadosAntes.get(it.id) || {};
      novosOcupados.set(it.id, { desde: it.desde || antes.desde || 0, engine: it.engine, titulo: it.titulo });
    }
    ocupadosAntes = novosOcupados;
    const novosLimites = new Map();
    for (const it of todos) novosLimites.set(it.id, Math.max(it.voltouDoLimiteEm || 0, limitesVistos.get(it.id) || 0));
    limitesVistos = novosLimites;
    primeiraOlhada = false;
    for (const [k, quando] of avisados) if (t - quando > 24 * HORA) { avisados.delete(k); mudou = true; }

    const feitos = [];
    const algumLigado = st.ligado === true || st.telegram === true || (st.notificacao === true && temNativo);
    /* perto = a janela na frente E ele de fato no Mac. Com a tela bloqueada, o Mac dormindo ou
       ele parado há 3 min (st.longe, da presença), a janela na frente não segura mais o aviso. */
    const perto = st.focado === true && st.longe !== true;
    if (!algumLigado || perto) {
      /* ligado e perto: quem já estava esperando conta como visto (ele está na frente do Mac).
         Só conta se ele mexeu no Mac DEPOIS que o pedido chegou (ultimoToque): o pedido que
         chegou com ele já parado na frente da janela não foi visto, e avisa quando ele passar
         dos 3 min parado. Sem ultimoToque (presença desconhecida), vale como antes. */
      const viu = (c) => typeof st.ultimoToque !== 'number' || !c.desde || st.ultimoToque >= c.desde;
      if (algumLigado) for (const c of candidatos) if (!avisados.has(c.chave) && viu(c)) { avisados.set(c.chave, t); mudou = true; }
      guardar();
      return feitos;
    }
    const v = st.ligado === true ? validarDestino(st.destino) : { ok: false };
    const tg = st.telegram === true && typeof o.enviarTelegram === 'function';
    const nt = st.notificacao === true && temNativo;
    if (!v.ok && !tg && !nt) { guardar(); return feitos; }
    for (const c of candidatos) {
      if (avisados.has(c.chave)) continue;
      if (!cabeNoTeto(t)) {
        // uma linha no log por hora, não uma por olhada
        if (o.registrar && t - tetoAnotado > HORA) { tetoAnotado = t; o.registrar('iMessage: teto de ' + TETO_HORA + ' avisos por hora, segurei o resto'); }
        break;
      }
      avisados.set(c.chave, t);
      mudou = true;
      const cru = c.tipo === 'espera' && c.it.pedido ? c.it.pedido : null;
      // mascara ANTES de cortar a frase: segredo cortado no meio escaparia da máscara
      const p = cru ? { ...cru, detail: mascararSegredos(cru.detail), reason: mascararSegredos(cru.reason) } : null;
      const base = { tipo: c.tipo, ia: nomeIA(c.it.engine), titulo: c.it.titulo,
        link: longe.linkDireto(st.link, c.it.id, p && p.key), pede: p ? longe.oQuePede(p) : '', motivo: p ? longe.motivoDaTrava(p) : '' };
      const texto = textoDoAviso({ ...base, maquina });
      const textoTelegram = textoDoAviso({ ...base, canal: 'telegram', maquina });
      const textoNativo = textoDoAviso({ ...base, canal: 'windows' });
      const saidas = [];
      if (v.ok) saidas.push({ canal: 'imessage', enviar: () => o.enviar(v.destino, texto) });
      if (tg) saidas.push({ canal: 'telegram', enviar: () => o.enviarTelegram(textoTelegram) });
      if (nt) saidas.push({ canal: 'windows', enviar: () => o.enviarNotificacao(textoNativo, { paneId: c.it.id }) });
      feitos.push({ chave: c.chave, tipo: c.tipo, texto: v.ok ? texto : tg ? textoTelegram : textoNativo, textoTelegram, canais: saidas.map((x) => x.canal) });
      mandar(saidas, t);
    }
    guardar();
    return feitos;
  }

  /* o botão "Mandar teste" dos Ajustes: mesmo caminho, sem antispam (é ele que aperta) */
  async function testar(estado) {
    const st = estado || {};
    const v = validarDestino(st.destino);
    if (!v.ok) return { ok: false, error: v.erro };
    try { await o.enviar(v.destino, textoDoAviso({ tipo: 'teste', link: st.link })); return { ok: true }; }
    catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  }
  // o "Mandar teste" do Telegram (leva 10, D): o link é o do Cockpit no celular, sem chat
  async function testarTelegram(estado) {
    const st = estado || {};
    if (typeof o.enviarTelegram !== 'function') return { ok: false, error: 'o Telegram não está disponível aqui' };
    const l = /^https?:\/\/[^\s/?#]+\/?$/.test(String(st.link || '')) ? String(st.link).replace(/\/$/, '') + '/' : '';
    try { await o.enviarTelegram(textoDoAviso({ tipo: 'teste', canal: 'telegram', link: l })); return { ok: true }; }
    catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  }

  // o "Mandar teste" do aviso do Windows: o mesmo texto de teste, pelo aviso nativo
  async function testarNotificacao() {
    if (!temNativo) return { ok: false, error: 'o aviso do Windows não está disponível aqui' };
    try { await o.enviarNotificacao(textoDoAviso({ tipo: 'teste', canal: 'windows' }), {}); return { ok: true }; }
    catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  }

  /* leva 12 (ideia 2): um robô do Cockpit terminou e pediu aviso. Mesmas regras do observar: um
     aviso por acontecimento (a chave, guardada no disco 24 h), o teto por hora, nada com ele perto
     do Mac (aí só conta como visto: a caixa da tela já mostra). O link abre a caixa no celular. */
  function avisarRobo(robo, estado) {
    lerDoDisco();
    const st = estado || {};
    const t = agora();
    const chave = String((robo && robo.chave) || '').slice(0, 200);
    const feitos = [];
    if (!chave || avisados.has(chave)) return feitos;
    const algumLigado = st.ligado === true || st.telegram === true || (st.notificacao === true && temNativo);
    if (!algumLigado) return feitos;
    if (st.focado === true && st.longe !== true) { avisados.set(chave, t); mudou = true; guardar(); return feitos; }
    const v = st.ligado === true ? validarDestino(st.destino) : { ok: false };
    const tg = st.telegram === true && typeof o.enviarTelegram === 'function';
    const nt = st.notificacao === true && temNativo;
    if (!v.ok && !tg && !nt) return feitos;
    if (!cabeNoTeto(t)) {
      if (o.registrar && t - tetoAnotado > HORA) { tetoAnotado = t; o.registrar('iMessage: teto de ' + TETO_HORA + ' avisos por hora, segurei o resto'); }
      return feitos;
    }
    avisados.set(chave, t);
    mudou = true;
    const m = /^(https?:\/\/[^\s/?#]+)\/?$/.exec(String(st.link || ''));
    const base = { tipo: 'robo', ia: robo.origem, titulo: robo.titulo, link: m ? m[1] + '/#revisao' : '' };
    const texto = textoDoAviso({ ...base, maquina });
    const textoTelegram = textoDoAviso({ ...base, canal: 'telegram', maquina });
    const textoNativo = textoDoAviso({ ...base, canal: 'windows' });
    const saidas = [];
    if (v.ok) saidas.push({ canal: 'imessage', enviar: () => o.enviar(v.destino, texto) });
    if (tg) saidas.push({ canal: 'telegram', enviar: () => o.enviarTelegram(textoTelegram) });
    if (nt) saidas.push({ canal: 'windows', enviar: () => o.enviarNotificacao(textoNativo, { revisao: true }) });
    feitos.push({ chave, tipo: 'robo', texto: v.ok ? texto : tg ? textoTelegram : textoNativo, textoTelegram, canais: saidas.map((x) => x.canal) });
    mandar(saidas, t);
    guardar();
    return feitos;
  }

  return { observar, testar, testarTelegram, testarNotificacao, avisarRobo };
}

/* ---------- leva 10 (ajuste final, 14/10): ele está longe? ----------
   Antes só a janela do Cockpit sem foco contava como "longe": se ele saía com o Cockpit na
   frente, nada chegava no iPhone, nem com a tela bloqueada. Agora também contam:
     - tela bloqueada: powerMonitor 'lock-screen' / 'unlock-screen' (e o getSystemIdleState
       'locked', que cobre o app que abriu com a tela já bloqueada);
     - Mac dormindo: 'suspend'; ao acordar ('resume') ele continua longe até mexer no Mac
       (o último toque é depois do acordar) ou desbloquear a tela;
     - outra conta na frente (troca rápida de usuário): 'user-did-resign-active' / '…-become-active';
     - parado há OCIOSO_MS (3 min) sem teclado nem mouse: getSystemIdleTime(). A tela apagada
       por economia vem sempre depois disso (o Mac apaga a tela por tempo parado).
   Voltar (desbloquear ou mexer) tira o "longe" na hora: a próxima olhada já não avisa.
   pm = o powerMonitor do Electron (nos testes, um simulado). opts.aoMudar(motivo) é chamado
   quando a tela bloqueia (o main olha os avisos na hora, sem esperar o relógio de 20 s).
   estado() → { longe, motivo: 'bloqueada'|'outra-conta'|'dormindo'|'parado'|'', ultimoToque }
   (ultimoToque = quando ele mexeu no Mac pela última vez, em ms; null se o Mac não diz). */
function criarPresenca(pm, opts) {
  const o = opts || {};
  const agora = o.agora || Date.now;
  let bloqueada = false, outraConta = false, dormiuEm = 0, acordouEm = 0;
  const avisar = (m) => { try { if (o.aoMudar) o.aoMudar(m); } catch {} };
  const ouvir = (ev, fn) => { try { pm.on(ev, fn); } catch {} };
  if (pm && typeof pm.on === 'function') {
    ouvir('lock-screen', () => { bloqueada = true; avisar('bloqueada'); });
    ouvir('unlock-screen', () => { bloqueada = false; dormiuEm = 0; acordouEm = 0; avisar(''); });
    ouvir('suspend', () => { dormiuEm = agora(); acordouEm = 0; });
    ouvir('resume', () => { if (dormiuEm) acordouEm = agora(); });
    ouvir('user-did-resign-active', () => { outraConta = true; avisar('outra-conta'); });
    ouvir('user-did-become-active', () => { outraConta = false; avisar(''); });
  }
  function ociosoMs() {
    try {
      const s = pm && typeof pm.getSystemIdleTime === 'function' ? pm.getSystemIdleTime() : null;
      return typeof s === 'number' && isFinite(s) && s >= 0 ? s * 1000 : null;
    } catch { return null; }
  }
  function travadaPeloSistema() {
    try { return !!(pm && typeof pm.getSystemIdleState === 'function' && pm.getSystemIdleState(Math.round(OCIOSO_MS / 1000)) === 'locked'); }
    catch { return false; }
  }
  function estado() {
    const t = agora();
    const ocioso = ociosoMs();
    const ultimoToque = ocioso == null ? null : t - ocioso;
    /* dormiu e acordou: volta quando ele mexe DEPOIS de acordar. O segundo de folga é para o
       contador do Mac, que conta em segundos inteiros e pode zerar no próprio acordar. */
    if (dormiuEm && acordouEm && ultimoToque != null && ultimoToque > acordouEm + 1000) { dormiuEm = 0; acordouEm = 0; }
    let motivo = '';
    if (bloqueada || travadaPeloSistema()) motivo = 'bloqueada';
    else if (outraConta) motivo = 'outra-conta';
    else if (dormiuEm) motivo = 'dormindo';
    else if (ocioso != null && ocioso >= OCIOSO_MS) motivo = 'parado';
    return { longe: !!motivo, motivo, ultimoToque };
  }
  return { estado };
}

/* Explicação em português do erro do osascript (o Mensagens fechado sem conta, a permissão de
   Automação negada). Vai para o recado discreto na tela. */
function motivoDaFalha(e) {
  const m = String((e && (e.stderr || e.message)) || e || '');
  if (/-1743|not authori[sz]ed|não autorizad/i.test(m)) return 'o Mac não deu permissão: Ajustes do Sistema › Privacidade e Segurança › Automação › Cockpit › Mensagens';
  if (/-1728|Can.t get account|participant/i.test(m)) return 'o Mensagens não tem uma conta do iMessage ligada (ou o destino não usa iMessage)';
  if (/ETIMEDOUT|timed? ?out|SIGTERM/i.test(m)) return 'o Mensagens demorou demais para responder';
  return 'o Mensagens recusou o envio';
}

module.exports = { mascararSegredos, criarAvisos, criarPresenca, OCIOSO_MS, estadoLimpo, argsOsascript, validarDestino, textoDoAviso, motivoDaFalha, ROTEIRO, ESPERA_MS, TURNO_LONGO_MS, TETO_HORA };
