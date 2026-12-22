'use strict';
/* O que vai para o registro: senha, chave e token saem; texto comum fica igual (22/12, itens 27 e 41).
   Todos os valores aqui são inventados. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../registro.js');

// monta a chave falsa em pedaços, para o arquivo não parecer ter chave de verdade
const f = (a, b) => a + b;
const SEGREDO = 'Zq7Xk9Lm2';

const ESCONDE = [
  // preenchimento de campo de senha (o caso do registro do Mac)
  `await page.fill('#senha', '${SEGREDO}');`,
  `await page.fill("input[type=password]", "${SEGREDO}")`,
  `await page.fill('input[type="password"]', '${SEGREDO}')`,
  `page.locator('#senha').fill('${SEGREDO}')`,
  `await page.getByLabel('Senha').fill("${SEGREDO}");`,
  `driver.find_element(By.ID, "password").send_keys("${SEGREDO}")`,
  `document.querySelector('#password').value = '${SEGREDO}'`,
  `agent-browser fill '#senha' '${SEGREDO}'`,
  // nome=valor
  `senha=${SEGREDO}`, `curl -d 'usuario=fulano&senha=${SEGREDO}' https://exemplo.com.br/entrar`,
  `PASSWORD='${SEGREDO} com espaco' node x.js`, `export MINHA_SENHA="${SEGREDO}"`, `GITHUB_TOKEN=${SEGREDO} gh pr list`,
  `DB_PASS=${SEGREDO} ./x.sh`, `SMTP_PASS="${SEGREDO}"`, `PASS=${SEGREDO}`,
  `API_KEY=${SEGREDO}`, `--password=${SEGREDO}`, `const senha = '${SEGREDO}';`, `var pw='${SEGREDO}'`,
  `password: ${SEGREDO}`, `token: ${SEGREDO}`,
  // JSON com esses nomes, inclusive escapado e cortado no meio
  `{"usuario":"fulano","password":"${SEGREDO}"}`, `{"senha": "${SEGREDO}"}`, `{"access_token":"${SEGREDO}"}`,
  `-d "{\\"token\\":\\"${SEGREDO}\\"}"`, `{"client_secret":"${SEGREDO}`,
  // cabeçalhos
  `curl -H "Authorization: Bearer ${SEGREDO}" https://exemplo.com.br`, `-H 'Authorization: Basic ${SEGREDO}='`,
  `-H "x-api-key: ${SEGREDO}"`, `-H "Cookie: sessao=${SEGREDO}; a=1"`, `Bearer ${SEGREDO}`,
  // linha de comando
  `sshpass -p '${SEGREDO}' ssh root@10.0.0.1`, `sshpass -p ${SEGREDO} scp a.txt host:/tmp`,
  `mysql -u root -p${SEGREDO} banco`, `docker login -u fulano -p ${SEGREDO}`, `ferramenta -u admin -p ${SEGREDO}`,
  `vercel --token ${SEGREDO} deploy`, `zoom --password "${SEGREDO}"`,
  `curl -u fulano:${SEGREDO} https://exemplo.com.br`, `git clone https://fulano:${SEGREDO}@github.com/a/b.git`,
  `echo '${SEGREDO}' | sudo -S reboot`, `echo ${SEGREDO} | docker login -u x --password-stdin`,
];
const CHAVES = [
  f('sk-', 'ant-api03-Zq7Xk9Lm2Zq7Xk9Lm2Zq7'), f('sk-', 'proj-Zq7Xk9Lm2Zq7Xk9Lm2'), f('ghp_', 'Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9Lm2'),
  f('xoxb-', '1234567890-Zq7Xk9Lm2'), f('AIza', 'Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9'), f('AKIA', 'ABCDEFGHIJKLMNOP'),
  f('eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiIxMjM0NSJ9.Zq7Xk9Lm2Zq7Xk9Lm2'), f('EAA', 'Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9'),
  f('123456789:AA', 'Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9Lm2Zq7Xk9'),
];

test('senha, chave e token saem do texto', () => {
  for (const t of ESCONDE) {
    const s = R.mascarar(t);
    assert.ok(!s.includes(SEGREDO), 'passou: ' + t + '  =>  ' + s);
    assert.ok(s.includes('***'), 'sem marca: ' + t + '  =>  ' + s);
  }
  for (const k of CHAVES) assert.ok(!R.mascarar('rodei com ' + k + ' e deu certo').includes(k), 'passou: ' + k);
  assert.equal(R.mascarar('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- fim'), '*** fim');
});

const COMUM = [
  '/Users/fulano/Documents/senha/arquivo.txt', 'cat ~/.config/tokens/nomes.md', '/tmp/senhas do cliente/leia-me.txt',
  'grep -rn "senha" renderer/', 'sed -n 1,20p tests/password.test.cjs:12', 'conferir senha falhou', 'senha errada 10.0.0.1',
  'entrou fulano senha conferida em: arquivo', 'Senha: obrigatória', 'o campo password: required', 'Token: expirado',
  'aceite automatico (sem pedir permissao): p1 Bash', 'mkdir -p /tmp/a && cp -p a b', 'ssh -p 22 root@10.0.0.1',
  'claude -p "resuma o arquivo"', 'sudo -u www mkdir -p logs', 'docker run -p 8080:80 -u 1000:1000 nginx',
  'git push -u origin main', 'max_tokens=4000', '"input_tokens": 1234, "output_tokens": 640', '--max-tokens 100',
  'PWD=/Users/fulano/Projetos', 'TOKEN_FILE=/etc/x/token.txt', 'token=$TOKEN', 'curl -H "Authorization: Bearer $TOKEN" x',
  'const token = getToken();', 'const senha = process.env.SENHA;', 'if (password === "") {', 'password == null',
  'echo oi | grep o', 'npm run token-check', 'https://exemplo.com.br/esqueci-senha?origem=app', 'task-runner-configuracao-2026-12-21',
  'npm_config_user_agent=npm', "page.fill('#usuario', 'fulano')", "page.fill('#senha', senha)",
];

test('texto comum fica igual', () => {
  for (const t of COMUM) assert.equal(R.mascarar(t), t);
});

test('o pedido vai curto e sem segredo, com ou sem comando', () => {
  const longo = R.resumoDoPedido({ command: 'echo ' + 'a'.repeat(400) });
  assert.ok(longo.length <= 121 && longo.endsWith('…'));
  // a senha no corte não passa pela metade: mascara antes de cortar
  const noCorte = R.resumoDoPedido({ command: 'x'.repeat(108) + ` senha=${SEGREDO}` });
  assert.ok(!noCorte.includes('Zq7'), noCorte);
  for (const e of [
    { element: 'campo de senha', ref: 'e12', text: SEGREDO },
    { fields: [{ name: 'Senha', type: 'textbox', ref: 'e9', value: SEGREDO }] },
    { url: undefined, password: SEGREDO },
  ]) assert.ok(!R.resumoDoPedido(e).includes(SEGREDO), R.resumoDoPedido(e));
  assert.match(R.resumoDoPedido({ element: 'campo de nome', text: 'Fulano' }), /Fulano/);
});

test('texto enorme não trava a máscara', () => {
  const t0 = Date.now();
  R.mascarar('token'.repeat(20000)); R.mascarar('a'.repeat(200000)); R.mascarar('"senha '.repeat(5000));
  assert.ok(Date.now() - t0 < 3000, 'demorou ' + (Date.now() - t0) + ' ms');
});

test('passou de 2 MB vira .1 e o .1 antigo sai', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-')); const arq = path.join(dir, 'x.log');
  fs.writeFileSync(arq, 'pequeno'); R.girar(arq); assert.ok(fs.existsSync(arq));
  fs.writeFileSync(arq + '.1', 'velho'); fs.writeFileSync(arq, Buffer.alloc(R.TETO + 1, 'a')); R.girar(arq);
  assert.ok(!fs.existsSync(arq)); assert.equal(fs.statSync(arq + '.1').size, R.TETO + 1);
  R.girar(path.join(dir, 'nao-existe.log'));
  fs.unlinkSync(arq + '.1'); fs.rmdirSync(dir);
});

test('o registro das quedas também sai mascarado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const registrar = require('../quedas.js').criarRegistro(dir);
  const arq = registrar({ motor: 'claude', cauda: `falhou: curl -H "Authorization: Bearer ${SEGREDO}"` });
  const linha = fs.readFileSync(arq, 'utf8');
  assert.ok(!linha.includes(SEGREDO), linha); assert.equal(JSON.parse(linha).motor, 'claude');
  fs.unlinkSync(arq); fs.rmdirSync(path.join(dir, 'logs')); fs.rmdirSync(dir);
});
