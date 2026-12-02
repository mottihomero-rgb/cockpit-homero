'use strict';
/* Robôs que não são do launchd: os do servidor (cron, systemd, contêiner) e os deste computador que
   disparam por gancho. Lê, diz quem parou (robos-saude.js) e roda na mão o que o dono pedir. O que é
   dele mora em ~/.cockpit/pessoal.json (robosLista); sem essa chave nada aqui roda. Para a tela vai
   só id opaco, nome, situação, motivo curto e horário: comando e log ficam aqui. */
const saude = require('./robos-saude');

const USUARIO_OK = /^[a-z_][a-z0-9_-]{0,31}$/;
const PASTA_GENERICA = new Set(['wa', 'bin', 'sbin', 'scripts', 'robos', 'root', 'opt', 'trabalho', '']);
const lista = (v) => (Array.isArray(v) ? v : []);
const bonito = (t) => { const s = String(t || '').replace(/\.(py|sh|js|mjs|service|timer)$/, '').replace(/[-_]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

function nomePara(id, nomes) {
  for (const par of lista(nomes)) if (Array.isArray(par) && par[0] && par[1] && id.includes(par[0])) return String(par[1]);
  return '';
}
// o que o dono disse sobre um robô: { logs: [..], falha: 'regex', semFalha: [códigos] }
function regraDe(id, regras) {
  for (const r of lista(regras)) if (r && typeof r.robo === 'string' && r.robo && id.includes(r.robo)) return r;
  return {};
}

function alvoDoCron(cmd) {
  const c = cmd.split(/\s(?:\d?>>?|#)\s*/)[0];
  const base = (/(?:^|&&\s*)cd\s+(\/\S+)/.exec(c) || [])[1] || '';
  const arq = c.split(/[\s;]+/).find((p) => /\.(py|sh|js|mjs)$/.test(p));
  if (arq) return arq.startsWith('/') || !base ? arq : base + '/' + arq;
  return c.split(/\s+/).find((p) => p.startsWith('/') && !/^\/(usr\/)?bin\/|^\/tmp\//.test(p)) || base || c.split(/\s+/)[0] || '';
}

function nomeDoAlvo(alvo) {
  const partes = alvo.split('/'), arq = partes.pop() || '', pasta = partes.pop() || '';
  return bonito(PASTA_GENERICA.has(pasta) ? arq : pasta);
}

// o cron fala no fuso do servidor; a tela, no deste computador (diferença em minutos)
function horario(campos, diferenca) {
  const [m, h, dia, mes, semana] = campos;
  if (dia !== '*' || mes !== '*') return '';
  if (h === '*' && semana === '*') {
    if (m === '*') return 'A cada minuto';
    const p = /^\*\/(\d+)$/.exec(m);
    if (p) return 'A cada ' + p[1] + ' min';
    if (/^\d+$/.test(m)) return 'De hora em hora';
  }
  if (!/^\d+$/.test(m) || !/^\d+(,\d+)*$/.test(h) || !/^(\*|[0-7])$/.test(semana)) return '';
  const horas = h.split(',').map((x) => {
    const t = Number(x) * 60 + Number(m) + diferenca, n = ((t % 1440) + 1440) % 1440;
    return { salto: Math.floor(t / 1440), n };
  }).sort((a, b) => a.n - b.n);
  const texto = horas.map((x) => String(Math.floor(x.n / 60)).padStart(2, '0') + ':' + String(x.n % 60).padStart(2, '0')).join(', ');
  if (semana === '*') return 'Todo dia ' + texto;
  return ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'][(Number(semana) + horas[0].salto + 7) % 7] + ' ' + texto;
}

function ler(saida) {
  try { const d = JSON.parse(String(saida || '').trim()); return d && Array.isArray(d.crons) && Array.isArray(d.unidades) && d.agora ? d : null; } catch { return null; }
}

// a resposta do servidor vira cartões. Várias linhas com o mesmo nome viram um: manda a pior.
function interpretar(d, conf, fusoAqui, desde = new Map()) {
  if (!d) return null;
  const diferenca = fusoAqui - (Number(d.fuso) || 0), manuais = d.manuais || {}, robos = new Map();
  const peso = { falhou: 4, executando: 3, rodando: 2, ligado: 1 };
  const juntar = (id, nome, estado, quando, motivo) => {
    const emCurso = manuais[id] && !manuais[id].fim && estado !== 'rodando';
    const novo = { id, nome, estado: emCurso ? 'executando' : estado, quando: quando || '', motivo: emCurso ? '' : motivo || '' };
    const r = robos.get(nome);
    if (!r) { robos.set(nome, novo); return; }
    if (peso[novo.estado] > peso[r.estado]) Object.assign(r, { id, estado: novo.estado, motivo: novo.motivo });
    if (!r.quando) r.quando = novo.quando;
  };

  const crons = [];
  for (const c of d.crons) {
    const alvo = alvoDoCron(String(c.cmd || ''));
    if (!alvo) continue;
    const regra = regraDe(alvo, conf.saude);
    crons.push({ id: c.id, alvo, campos: lista(c.campos), logs: lista(c.logs).concat(lista(regra.logs)), regra: regra.falha });
  }
  const falhas = saude.falhasDoCron(crons, { arquivos: d.arquivos || {}, manuais, agora: d.agora, fuso: Number(d.fuso) || 0, boot: d.boot || 0 });
  for (const c of crons) {
    let motivo = d.cronAtivo === false ? 'O agendador do servidor parou' : falhas.get(c.id) || '';
    if (motivo && regraDe(c.alvo, conf.saude).motivo) motivo = String(regraDe(c.alvo, conf.saude).motivo);
    if (motivo && d.cronAtivo !== false && !saude.persiste(desde, c.id, c.campos, d.agora)) motivo = '';
    if (!motivo) desde.delete(c.id);
    juntar(c.id, nomePara(c.alvo, conf.nomes) || nomeDoAlvo(c.alvo), motivo ? 'falhou' : 'ligado', c.campos.length ? horario(c.campos, diferenca) : '', motivo);
  }

  const unidades = new Map(d.unidades.map((u) => [u.Id, u]));
  for (const [id, u] of unidades) {
    if (u.UnitFileState !== 'enabled') continue;
    const timer = id.endsWith('.timer'), base = id.replace(/\.(service|timer)$/, '');
    if (!timer && unidades.has(base + '.timer')) continue;
    const servico = unidades.get(base + '.service') || u;
    if (lista(conf.ignorar).includes(base) || lista(conf.ignorarUsuarios).includes(servico.User)) continue;
    const motivo = saude.falhaDaUnidade(u, servico, d.agora);
    juntar('unidade:' + id, nomePara(id, conf.nomes) || bonito(base), motivo ? 'falhou' : timer ? 'ligado' : 'rodando', timer ? '' : 'Sempre ligado', motivo);
  }

  for (const c of lista(conf.conteineres)) {
    if (!Array.isArray(c) || !c[0] || !c[1]) continue;
    const de = lista(d.conteineres).some((n) => n === c[0] || n.startsWith(c[0] + '.'));
    juntar('conteiner:' + c[0], String(c[1]), de ? 'rodando' : 'falhou', 'Sempre ligado', de ? '' : 'O contêiner parou');
  }
  return [...robos.values()];
}

function criar({ rodar, conf, servidor, fs, home, agora = () => new Date(), manual = { ler: () => ({}), gravar() {} } }) {
  let cache = { quando: 0, itens: [] }, ganchos = [], emVoo = null;
  const desde = new Map();
  const correndo = new Set();
  const casa = (t) => String(t).replace(/^~(?=\/|$)/, home);
  const SSH = () => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', '--', servidor.host, 'python3 -I -'];
  const usuarios = () => lista(conf.usuarios).filter((u) => typeof u === 'string' && USUARIO_OK.test(u));

  function porGancho() {
    const t = agora().getTime(), mao = manual.ler();
    ganchos = lista(conf && conf.porGancho).filter((x) => x && x.nome).map((x) => {
      const id = 'gancho:' + x.nome;
      let ultima = '', m = 0, motivo = '';
      try {
        const f = casa(x.log), st = fs.statSync(f);
        m = st.mtime.getTime(); ultima = st.mtime.toISOString();
        // o gancho não tem agendador: a prova é o erro no fim do log do último dia
        if (st.isFile && st.isFile() && t - m < 26 * 3600000) {
          const erro = saude.erroNoFim(fs.readFileSync(f, 'utf8').slice(-6000), x.falha);
          if (erro) motivo = saude.motivoCurto(erro);
        }
      } catch {}
      const r = mao[id];
      if (r && r.fim && r.fim >= m) motivo = r.codigo ? 'Saiu com erro ao rodar na mão' : '';
      const estado = correndo.has(id) ? 'executando' : motivo ? 'falhou' : 'ligado';
      return { id, nome: String(x.nome), estado, motivo, quando: String(x.quando || ''), ultima, podeRodar: lista(x.comando).length > 0, comando: lista(x.comando) };
    });
    return ganchos.map(({ comando, ...r }) => r);
  }
  async function buscar() {
    const arquivos = lista(conf.saude).flatMap((r) => lista(r && r.logs)).filter((f) => typeof f === 'string' && f.startsWith('/'));
    const a = await rodar('ssh', SSH(), 30000, { entrada: saude.programa('coletar', { usuarios: usuarios(), arquivos }) });
    const itens = a.err ? null : interpretar(ler(a.out), conf, -agora().getTimezoneOffset(), desde);
    if (!itens) return { itens: cache.itens, erro: 'sem resposta' };
    cache = { quando: agora().getTime(), itens };
    return { itens };
  }
  async function listar() {
    if (!conf) return { aqui: [], servidor: null };
    const aqui = porGancho();
    if (!servidor || String(servidor.host).startsWith('-')) return { aqui, servidor: null };
    let r = { itens: cache.itens };
    if (!cache.quando || agora().getTime() - cache.quando > 55000) {
      if (!emVoo) emVoo = buscar().finally(() => { emVoo = null; });
      r = await emVoo;
    }
    return { aqui, servidor: { nome: servidor.nome, itens: r.itens.map((i) => ({ ...i, podeRodar: true })), erro: r.erro || '' } };
  }

  /* Rodar na mão. A tela manda só o id, e ele tem de estar com problema na última lista lida AQUI:
     um id inventado (ou um robô saudável) não roda nada. */
  async function rodarNaMao(id) {
    if (!conf || typeof id !== 'string') return { error: 'pedido inválido' };
    if (correndo.has(id)) return { error: 'ele já está rodando agora' };
    const g = ganchos.find((x) => x.id === id);
    const alvo = g || (servidor && !String(servidor.host).startsWith('-') ? cache.itens.find((x) => x.id === id) : null);
    if (!alvo || alvo.estado !== 'falhou') return { error: 'esse robô não está mais com problema: atualize a lista' };
    correndo.add(id);
    try {
      if (g) {
        if (!g.comando.length) return { error: 'esse robô não tem como rodar daqui' };
        const [bin, ...args] = g.comando.map(casa), inicio = agora().getTime();
        const r = await rodar(bin, args, 15 * 60000, {});
        manual.gravar(id, { inicio, fim: agora().getTime(), codigo: r.err ? 1 : 0 });
        return r.err ? { error: 'rodou e deu erro de novo' } : { ok: true };
      }
      const pedido = { id, usuarios: usuarios(), conteineres: lista(conf.conteineres).map((c) => c && c[0]).filter(Boolean),
        proibidas: lista(conf.ignorar).flatMap((b) => [b + '.service', b + '.timer']) };
      const a = await rodar('ssh', SSH(), 40000, { entrada: saude.programa('rodar', pedido) });
      cache.quando = 0;
      let r = null;
      try { r = JSON.parse(String(a.out || '').trim()); } catch {}
      if (!r) return { error: 'o servidor não respondeu: confira a lista antes de tentar de novo' };
      if (r.erro) return { error: r.erro };
      if (r.rodando) return { ok: true, rodando: true };
      const linha = String(r.cauda || '').trim().split('\n').pop();
      return r.ok ? { ok: true } : { error: 'rodou e deu erro de novo' + (linha ? ': ' + saude.motivoCurto(linha) : '') };
    } finally { correndo.delete(id); }
  }
  return { listar, rodarNaMao };
}

module.exports = { criar, interpretar, ler, horario, nomePara, regraDe };
