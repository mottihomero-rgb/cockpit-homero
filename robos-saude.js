'use strict';
/* A saúde dos robôs: quem parou e por quê. Regra de ouro: vermelho só com PROVA.
     - o processo caiu, reinicia em laço ou a última rodada saiu com código de erro;
     - a última linha que a última rodada escreveu no log dela é um erro;
     - a hora marcada passou com o computador desligado e nada rodou depois.
   O cron não guarda código de saída, por isso lá a prova é o log. A linha do cron e o log podem ter
   dado sensível: não saem do main; para a tela vai só o motivo, curto e limpo. */

const FOLGA_MS = 90 * 1000;        // uma rodada leva um tempo até escrever o erro dela
const MIN = 60000;

/* ---------- quando foi a última hora marcada ---------- */
function campo(txt, de, ate) {
  const s = new Set();
  for (const parte of String(txt).split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(parte);
    if (!m) return null;
    const passo = Number(m[4] || 1);
    if (!passo) return null;
    const a = m[1] === '*' ? de : Number(m[2]);
    const b = m[1] === '*' ? ate : m[3] !== undefined ? Number(m[3]) : (m[4] ? ate : a);
    for (let i = a; i <= b && i <= ate; i += passo) s.add(i);
  }
  return s.size ? s : null;
}
// a última hora marcada até `ate` (ms), no fuso de quem agenda (minutos a leste de Greenwich); 0 = não sei
function ultimoSlot(campos, ate, fuso) {
  if (!Array.isArray(campos) || campos.length < 5) return 0;
  const [mi, ho, di, me, se] = [campo(campos[0], 0, 59), campo(campos[1], 0, 23), campo(campos[2], 1, 31), campo(campos[3], 1, 12), campo(campos[4], 0, 7)];
  if (!mi || !ho || !di || !me || !se) return 0;
  if (se.has(7)) se.add(0);
  const horas = [...ho].sort((a, b) => b - a), minutos = [...mi].sort((a, b) => b - a);
  const local = new Date(ate + fuso * MIN);
  const dia0 = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const limite = ate + fuso * MIN;
  for (let i = 0; i <= 400; i++) {
    const dia = dia0 - i * 86400000, d = new Date(dia);
    if (!me.has(d.getUTCMonth() + 1)) continue;
    const noDia = di.has(d.getUTCDate()), naSemana = se.has(d.getUTCDay());
    // regra do cron: com os dois restritos vale um OU outro
    const bate = campos[2] !== '*' && campos[4] !== '*' ? noDia || naSemana : noDia && naSemana;
    if (!bate) continue;
    for (const h of horas) {
      if (dia + h * 3600000 > limite) continue;
      for (const m of minutos) { const t = dia + (h * 60 + m) * MIN; if (t <= limite) return t - fuso * MIN; }
    }
  }
  return 0;
}
// StartCalendarInterval (um ou vários) no formato de campos do cron
function camposDoCalendario(cal) {
  return [].concat(cal || []).filter((d) => d && typeof d === 'object')
    .map((d) => ['Minute', 'Hour', 'Day', 'Month', 'Weekday'].map((k) => (d[k] === undefined || d[k] === null ? '*' : String(d[k]))));
}

/* ---------- o fim do log é um erro? ---------- */
const semHora = (l) => String(l).trim()
  .replace(/^\[[\d/:. T+Z-]+\]\s*/, '')
  .replace(/^\d[\d/:.T+Z-]*(?:\s+\d[\d/:.T+Z-]*)*\s+(?:[·|-]\s*)?/, '');
const ERROS = [
  /^(?:[A-Za-z_]\w*\.)*\w*(?:Error|Exception|TimeoutExpired|ReadTimeout|ConnectTimeout|RemoteDisconnected)(?::|$)/,
  /^Traceback \(most recent call last\)/,
  /^(?:Terminated|Killed|Segmentation fault)\b/,
  /^(?:ERRO|ERROR|FATAL|FALHOU|FALHA|erro|falhou|fatal)\b(?!\s*s?\s*[:=]?\s*0\b)(?:\s+[^:]{0,80})?:/,
  /^ERRO\s/,
  /\bnão respondeu$/,
  /(?:command not found|No such file or directory|Permission denied)$/,
  /can't open file/,
];
function regraPropria(txt) { try { return txt ? new RegExp(txt) : null; } catch { return null; } }
function linhasDe(txt) { return String(txt || '').split('\n').filter((l) => l.trim()); }
// a linha do erro, ou '' se o fim do log está em ordem
function erroNoFim(txt, propria) {
  const ls = linhasDe(txt);
  if (!ls.length) return '';
  const ultima = semHora(ls[ls.length - 1]);
  const p = regraPropria(propria);
  return ERROS.some((re) => re.test(ultima)) || (p && p.test(ultima)) ? ultima : '';
}

const FRASES = [
  [/daemon não respondeu/, 'O motor de WhatsApp não respondeu'],
  [/name resolution|nodename nor servname|RemoteDisconnected|Connection (?:refused|reset)|ConnectionError|ConnectionResetError|URLError/i, 'Ficou sem conexão'],
  [/time(?:d )?out|TimeoutExpired|ReadTimeout|ConnectTimeout/i, 'A conexão demorou demais'],
  [/Operation not permitted|Permission denied|PermissionError/i, 'Sem permissão'],
  [/command not found|No such file|FileNotFoundError|ModuleNotFoundError/i, 'Faltou um arquivo ou programa'],
  [/\b401\b|unauthori[sz]ed|invalid_grant|expired|expirad/i, 'Login vencido'],
  [/\b50[0234]\b|fora do ar/i, 'O serviço que ele usa está fora do ar'],
  [/^Terminated|^Killed/, 'Foi interrompido no meio'],
];
function motivoCurto(linha) {
  const l = String(linha || '');
  for (const [re, frase] of FRASES) if (re.test(l)) return frase;
  const limpa = l.replace(/https?:\/\/\S+/g, '(endereço)').replace(/[\w.+-]+@[\w.-]+/g, '(e-mail)')
    .replace(/((?:token|key|senha|secret|password|bearer)["']?\s*[=: ]\s*)\S+/gi, '$1***').replace(/R\$\s*[\d.,]+/g, 'R$ •••').replace(/\d{6,}/g, '•••');
  return limpa.length > 90 ? limpa.slice(0, 89) + '…' : limpa;
}

/* ---------- cron ---------- */
// crons: [{ id, campos, alvo, logs: [caminho], regra }]; devolve Map id -> motivo
function falhasDoCron(crons, { arquivos, manuais, agora, fuso }) {
  const out = new Map();
  const slot = new Map(crons.map((c) => [c.id, ultimoSlot(c.campos, agora - FOLGA_MS, fuso)]));
  for (const c of crons) {
    const desde = slot.get(c.id);
    const mao = manuais[c.id];
    const naMao = mao && mao.fim && mao.fim >= desde ? mao : null;
    if (naMao && naMao.codigo) {
      // o erro de quem escreve no log fica no log, não na saída
      const doLog = c.logs.map((f) => arquivos[f]).filter((a) => a && a.m >= naMao.inicio).map((a) => erroNoFim(a.fim, c.regra)).find(Boolean);
      out.set(c.id, motivoCurto(doLog || erroNoFim(naMao.cauda, c.regra) || linhasDe(naMao.cauda).pop() || 'Saiu com erro (' + naMao.codigo + ')'));
      continue;
    }
    const piso = Math.max(desde, naMao ? naMao.inicio : 0);
    if (!desde) continue;
    let motivo = '';
    for (const f of c.logs) {
      const a = arquivos[f];
      if (!a || a.m < piso) continue;
      const erro = erroNoFim(a.fim, c.regra);
      if (!erro) continue;
      const donos = crons.filter((x) => x.logs.includes(f));
      if (donos.length > 1) {
        // log dividido: é de quem o traceback cita; sem citar, de quem rodou por último antes da escrita
        const cauda = linhasDe(a.fim).slice(-25).join('\n');
        const citados = donos.filter((x) => x.alvo && cauda.includes(x.alvo.split('/').pop()));
        const dono = citados.length ? citados[0]
          : donos.map((x) => ({ x, t: ultimoSlot(x.campos, a.m, fuso) })).sort((p, q) => q.t - p.t)[0].x;
        if (dono.id !== c.id) continue;
      }
      motivo = motivoCurto(erro);
      break;
    }
    if (motivo) out.set(c.id, motivo);
  }
  return out;
}

/* ---------- systemd e contêiner ---------- */
function falhaDaUnidade(u, servico, agora) {
  if (u.SubState === 'auto-restart') return 'Cai e reinicia sem parar';
  if (u.ActiveState !== 'active') return 'O serviço parou';
  if (Number(u.NRestarts) > 2 && u.inicio && agora - u.inicio < 5 * MIN) return 'Caiu e reiniciou ' + Number(u.NRestarts) + ' vezes';
  if (servico && servico !== u && servico.Result && servico.Result !== 'success') return 'A última rodada deu erro';
  return '';
}

/* ---------- launchd ---------- */
// os trechos em que o computador ficou desligado, pelo `last` (shutdown até o reboot seguinte)
function periodosDesligado(txt, agora) {
  const ev = [], ano = new Date(agora).getFullYear();
  for (const l of String(txt || '').split('\n')) {
    const m = /^(reboot|shutdown)\s+time\s+\w{3}\s+(\w{3})\s+(\d+)\s+(\d\d):(\d\d)/.exec(l);
    if (!m) continue;
    const mes = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[2]);
    if (mes < 0) continue;
    let t = new Date(ano, mes, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
    if (t > agora + 86400000) t = new Date(ano - 1, mes, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
    ev.push({ tipo: m[1], t });
  }
  ev.sort((a, b) => a.t - b.t);
  const out = [];
  for (let i = 0; i < ev.length - 1; i++) if (ev[i].tipo === 'shutdown' && ev[i + 1].tipo === 'reboot') out.push([ev[i].t, ev[i + 1].t]);
  return out;
}
/* plist: o plist; runs: rodadas desde que o Mac ligou; visto: quando o app viu rodar pela última vez (ms);
   logs: [{ m, fim }] já lidos; mao: quando rodaram na mão (ms). */
function falhaDoMac({ plist, runs, visto, logs, regra, mao, agora, fuso, desligado }) {
  const p = plist || {};
  if (p.KeepAlive) return '';     // residente: quem diz é o processo (o launchd já cobre)
  const cal = camposDoCalendario(p.StartCalendarInterval), cada = Number(p.StartInterval) || 0;
  let desde = 0;
  if (cal.length) desde = Math.max(...cal.map((c) => ultimoSlot(c, agora - FOLGA_MS, fuso)));
  else if (cada) desde = agora - cada * 1000 - FOLGA_MS;
  if (!desde) return '';
  const piso = Math.max(desde, mao || 0);
  for (const a of logs) {
    if (a.m < piso) continue;
    const erro = erroNoFim(a.fim, regra);
    if (!erro) continue;
    // um agendado que voltou a rodar DEPOIS de escrever o erro, e calado, já se recuperou. O `visto` só vale
    // com rodada desde que o Mac ligou: o reinício zera a contagem e parecia uma rodada
    if (runs > 0 && visto && visto - a.m > 15 * MIN && visto > piso) continue;
    return motivoCurto(erro);
  }
  if (cal.length) {
    const fora = (desligado || []).find(([de, ate]) => desde >= de && desde <= ate);
    const provou = runs > 0 || (visto && visto >= desde && runs > 0) || (mao && mao >= desde) || logs.some((a) => a.m >= desde);
    if (fora && !provou) return 'Não rodou: o computador estava desligado na hora';
  }
  return '';
}

/* Falha solta de quem roda a cada poucos minutos (até 15) pisca: só conta depois de 10 min de pé.
   desde: Map id -> quando a falha foi vista primeiro; agenda: campos do cron ou o plist. */
function frequente(agenda) {
  if (Array.isArray(agenda)) {
    const [m, h] = agenda;
    if (h !== '*') return false;
    if (m === '*') return true;
    const p = /^\*\/(\d+)$/.exec(m);
    return !!p && Number(p[1]) <= 15;
  }
  const s = Number(agenda && agenda.StartInterval) || 0;
  return s > 0 && s <= 900;
}
function persiste(desde, id, agenda, agora) {
  if (!frequente(agenda)) return true;
  if (!desde.has(id)) desde.set(id, agora);
  return agora - desde.get(id) >= 10 * MIN;
}

/* ---------- o que roda no servidor (python3 -I -, pedido pela entrada) ---------- */
const COMUM = String.raw`
import json, os, re, glob, subprocess, hashlib, time, fcntl, sys
DIR = P.get('dir') or '/var/lib/cockpit-robos'
PASTA_UNIDADES = P.get('unidades') or '/etc/systemd/system'
USUARIO = re.compile(r'^[a-z_][a-z0-9_-]{0,31}$')
def sh(*a):
    try: return subprocess.run(a, capture_output=True, text=True, timeout=20).stdout
    except Exception: return ''
def casa(u): return os.path.expanduser('~' + u)
def linhas_cron():
    for u in P.get('usuarios', []):
        if not USUARIO.match(u): continue
        amb = {}
        for l in sh('crontab', '-l', '-u', u).split('\n'):
            s = l.strip()
            if not s or s.startswith('#'): continue
            m = re.match(r'^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$', s)
            if m:
                amb[m.group(1)] = m.group(2).strip('"\'')
                continue
            especial = s.startswith('@')
            p = s.split(None, 1 if especial else 5)
            if len(p) < (2 if especial else 6): continue
            yield {'id': 'cron:' + hashlib.sha1((u + '\n' + s).encode()).hexdigest()[:16], 'usuario': u,
                   'campos': [] if especial else p[:5], 'cmd': p[1 if especial else 5], 'amb': dict(amb)}
def base_de(c):
    m = re.search(r'(?:^|&&\s*)cd\s+(\S+)', c['cmd'])
    return m.group(1) if m else casa(c['usuario'])
`;
const COLETAR = COMUM + String.raw`
def fim_de(f):
    try:
        if not os.path.isfile(f): return None
        s = os.stat(f)
        with open(f, 'rb') as h:
            h.seek(max(0, s.st_size - 6000))
            return {'m': int(s.st_mtime * 1000), 'fim': h.read(6000).decode('utf8', 'replace')}
    except OSError: return None
crons = []
for c in linhas_cron():
    b = base_de(c); logs = []
    for x in re.findall(r'(?:\d|&)?>>?\s*([^\s;&|>]+)', c['cmd']):
        if x != '/dev/null': logs.append(x if x.startswith('/') else os.path.join(b, x))
    c['logs'] = list(dict.fromkeys(logs)); c.pop('amb')
    crons.append(c)
arquivos = {}
for f in set([f for c in crons for f in c['logs']] + list(P.get('arquivos', []))):
    a = fim_de(f)
    if a: arquivos[f] = a
try: ligado = float(open('/proc/uptime').read().split()[0])
except OSError: ligado = 0
agora = time.time()
nomes = [os.path.basename(f) for f in sorted(glob.glob(PASTA_UNIDADES + '/*.service') + glob.glob(PASTA_UNIDADES + '/*.timer')) if os.path.isfile(f) and not os.path.islink(f)]
unidades = []
if nomes:
    for b in re.split(r'\n\s*\n', sh('systemctl', 'show', *nomes, '-p', 'Id,UnitFileState,ActiveState,SubState,Result,User,NRestarts,ExecMainStartTimestampMonotonic').strip()):
        u = dict(l.split('=', 1) for l in b.split('\n') if '=' in l)
        if not u.get('Id'): continue
        try: mono = int(u.pop('ExecMainStartTimestampMonotonic', 0) or 0)
        except ValueError: mono = 0
        if mono and ligado: u['inicio'] = int((agora - ligado + mono / 1e6) * 1000)
        unidades.append(u)
manuais = {}
for f in glob.glob(DIR + '/*.json'):
    try:
        r = json.load(open(f))
        if not r.get('fim'):
            try: os.kill(int(r['pid']), 0)
            except Exception: r.update(fim=r.get('inicio', 0) + 1, codigo=137, cauda='Terminated')
        manuais[r['id']] = r
    except Exception: pass
print(json.dumps({'agora': int(agora * 1000), 'fuso': int(time.localtime().tm_gmtoff / 60), 'boot': int((agora - ligado) * 1000) if ligado else 0,
    'cronAtivo': sh('systemctl', 'is-active', 'cron').strip() == 'active', 'crons': crons, 'arquivos': arquivos,
    'unidades': unidades, 'conteineres': sh('docker', 'ps', '--format', '{{.Names}}').split(), 'manuais': manuais}))
`;
// roda de fundo, com trava, e deixa o código de saída gravado: a lista lê de lá
const RODAR = COMUM + String.raw`
EMBRULHO = r'''
import json, os, sys, time, fcntl, subprocess
J = json.load(sys.stdin)
t = open(J['res'] + '.lock', 'w')
try: fcntl.flock(t, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError: sys.exit(0)
r = {'id': J['id'], 'pedido': J['pedido'], 'inicio': int(time.time() * 1000), 'pid': os.getpid()}
def grava():
    with open(J['res'] + '.tmp', 'w') as h: json.dump(r, h)
    os.replace(J['res'] + '.tmp', J['res'])
grava()
try:
    p = subprocess.run(J['argv'], cwd=J['cwd'], env=J['env'], stdin=subprocess.DEVNULL, capture_output=True, timeout=7200)
    r.update(codigo=p.returncode, cauda=(p.stdout + p.stderr).decode('utf8', 'replace')[-1500:])
except Exception as e:
    r.update(codigo=1, cauda=type(e).__name__ + ': ' + str(e)[:200])
r['fim'] = int(time.time() * 1000)
grava()
'''
def sai(**r):
    print(json.dumps(r)); sys.exit(0)
def ja_rodando(cmd, base):
    pedacos = [x for x in re.split(r'\s+', re.split(r'\s(?:\d?>>?|#)\s*', cmd)[0]) if re.search(r'\.(py|sh|js|mjs)$', x)]
    if not pedacos: return False
    alvo = os.path.normpath(os.path.join(base, pedacos[0]))
    for d in glob.glob('/proc/[0-9]*'):
        try:
            cwd = os.readlink(d + '/cwd')
            for a in open(d + '/cmdline', 'rb').read().decode('utf8', 'replace').split('\0')[:6]:
                if a.endswith(os.path.basename(alvo)) and os.path.normpath(os.path.join(cwd, a)) == alvo: return True
        except OSError: continue
    return False
alvo = str(P.get('id', ''))
tipo, _, nome = alvo.partition(':')
cwd, env = '/', dict(os.environ)
if tipo == 'cron':
    c = next((x for x in linhas_cron() if x['id'] == alvo), None)
    if not c: sai(erro='esse robô mudou: atualize a lista')
    if re.search(r'(?<!\\)%', c['cmd']): sai(erro='esse comando do cron não pode ser rodado daqui')
    if ja_rodando(c['cmd'], base_de(c)): sai(erro='ele já está rodando agora')
    u, cwd = c['usuario'], casa(c['usuario'])
    env = {'HOME': cwd, 'LOGNAME': u, 'USER': u, 'SHELL': '/bin/sh', 'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'}
    env.update(c['amb'])
    cmd = c['cmd'].replace('\\%', '%')
    # o cron usa /bin/sh; quem não é o dono do ssh entra pelo runuser, como o cron faria
    import pwd
    argv = [c['amb'].get('SHELL', '/bin/sh'), '-c', cmd]
    if pwd.getpwuid(os.getuid()).pw_name != u: argv = ['runuser', '-u', u, '--', 'env', 'PATH=' + env['PATH']] + argv
elif tipo == 'unidade':
    if not re.match(r'^[A-Za-z0-9_.-]+\.(service|timer)$', nome) or nome in P.get('proibidas', []): sai(erro='esse serviço não pode ser rodado daqui')
    f = os.path.join(PASTA_UNIDADES, nome)
    if not os.path.isfile(f) or os.path.islink(f): sai(erro='não achei esse serviço')
    if nome.endswith('.timer'):
        serv = nome[:-6] + '.service'
        argv = ['/bin/sh', '-c', 'systemctl start "$1" && systemctl start "$2"', 'sh', nome, serv]
    else:
        argv = ['/bin/sh', '-c', 'systemctl reset-failed "$1"; systemctl restart "$1" && sleep 4 && systemctl is-active "$1"', 'sh', nome]
elif tipo == 'conteiner':
    if nome not in P.get('conteineres', []): sai(erro='esse contêiner não está na sua lista')
    argv = ['docker', 'service', 'update', '--force', '--quiet', nome]
else:
    sai(erro='pedido inválido')
os.makedirs(DIR, 0o700, exist_ok=True)
res = os.path.join(DIR, hashlib.sha1(alvo.encode()).hexdigest()[:20] + '.json')
try:
    with open(res + '.lock', 'w') as t: fcntl.flock(t, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError: sai(erro='ele já está rodando agora')
pedido = os.urandom(8).hex()
p = subprocess.Popen([sys.executable, '-I', '-c', EMBRULHO], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
p.stdin.write(json.dumps({'id': alvo, 'pedido': pedido, 'res': res, 'argv': argv, 'cwd': cwd, 'env': env}).encode()); p.stdin.close()
fim = time.time() + (P.get('espera') or 20)
while time.time() < fim:
    time.sleep(0.4)
    try: r = json.load(open(res))
    except Exception: continue
    if r.get('pedido') == pedido and r.get('fim'): sai(ok=r['codigo'] == 0, codigo=r['codigo'], cauda=r.get('cauda', '')[-600:])
sai(ok=True, rodando=True)
`;
// o pedido entra como JSON dentro do programa, nunca colado no comando do ssh
function programa(qual, pedido) {
  return 'P = __import__("json").loads(' + JSON.stringify(JSON.stringify(pedido)) + ')\n' + (qual === 'rodar' ? RODAR : COLETAR);
}

module.exports = { persiste, frequente, ultimoSlot, camposDoCalendario, erroNoFim, motivoCurto, falhasDoCron, falhaDaUnidade, periodosDesligado, falhaDoMac, programa };
