'use strict';
// 22/12/2026: a foto que a pessoa mandou sumia da conversa depois de recarregar ou reabrir, e no PC do time (Windows) o mesmo anexo ia escrito duas vezes.
const test = require('node:test'); const assert = require('node:assert/strict'); const { loadMain } = require('./main-harness.cjs');
const h = loadMain(); const fala = (t) => JSON.parse(h.evaluate('JSON.stringify(falaComAnexos(' + JSON.stringify(t) + ', 1))'));
const LISTA = 'Arquivos que anexei (abra cada um antes de responder):\n';

test('a fala volta só com o que a pessoa escreveu, e o arquivo vira ficha', () => {
  const m = fala('olha a página\n\n' + LISTA + '- /Users/fulano/colados/print 1.png\n- /Users/fulano/b.PDF');
  assert.equal(m.text, 'olha a página'); assert.deepEqual(m.attachments.map((a) => [a.path, a.nome, a.ext]), [['/Users/fulano/colados/print 1.png', 'print 1.png', 'png'], ['/Users/fulano/b.PDF', 'b.PDF', 'pdf']]);
  assert.deepEqual(m.anexos, m.attachments);
});
test('print mandado sem nenhuma palavra não vira caminho cru no balão', () => {
  const m = fala(LISTA + '- /Users/fulano/print.png'); assert.equal(m.text, ''); assert.equal(m.attachments.length, 1);
});
test('no Windows, o mesmo arquivo com barra virada conta uma vez só (conversas já gravadas)', () => {
  const m = fala('que palavra é essa?\n\n' + LISTA + '- C:/Users/fulano/_anexos/anexo-1797920520107-c5c4d58f-foto.png\n\nArquivos anexados pelo usuário:\n- C:\\Users\\fulano\\_anexos\\anexo-1797920520107-c5c4d58f-foto.png');
  assert.equal(m.text, 'que palavra é essa?'); assert.deepEqual(m.attachments.map((a) => a.nome), ['anexo-1797920520107-c5c4d58f-foto.png']);
});
test('com o contexto colado na frente, vale o pedido novo e os arquivos dele', () => {
  const m = fala('conversa de antes\nAgora, o novo pedido: resume isto\n\n' + LISTA + '- /tmp/a.txt'); assert.equal(m.text, 'resume isto'); assert.equal(m.attachments[0].path, '/tmp/a.txt');
});
test('quem só escreve a frase, sem arquivo, continua com o texto inteiro', () => {
  const t = 'o que quer dizer "Arquivos anexados pelo usuário:" na tela?\n- não entendi'; const m = fala(t); assert.equal(m.text, t); assert.equal(m.attachments, undefined);
});
test('ao enviar, o anexo que a tela já escreveu não entra de novo por causa da barra do Windows', () => {
  const txt = 'olha\n\n' + LISTA + '- C:/Users/fulano/foto.png'; const b = JSON.parse(h.evaluate('JSON.stringify(claudeAttachmentContent(' + JSON.stringify(txt) + ', [{ path: ' + JSON.stringify('C:\\Users\\fulano\\foto.png') + ' }], false))'));
  assert.equal(b[0].text, txt);
});
