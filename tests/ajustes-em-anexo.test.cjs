'use strict';
// O pedido de ajustes vai inteiro para a IA; a conversa lê de volta só o que ele escreveu (cartão "Ajustes em anexo").
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const c = { window: {}, document: { currentScript: { src: 'file:///x/renderer/revisar-arquivo.js' } }, URL, Map, Set, JSON };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'revisar-arquivo.js'), 'utf8'), c);
const R = c.window.RevisaoArquivo, igual = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
test('ajustes de página: volta o que ele pediu e o endereço', () => {
  const url = 'https://site.com.br/pagina/', ancora = { seletor: 'body > div', x: 0, y: 0, largura: 1, altura: 1 };
  const t = R.montarPedido({ tipo: 'site', path: 'site:https://site.com.br' }, [
    { tipo: 'area', url, contexto: 'Pedido: isto é da página', seletor: 'body > div', ancora, html: '<b>Pedido: também não</b>', pedido: 'Tira a logo\n\ne põe embaixo' },
    { tipo: 'texto', url, trecho: 'linha 1\nPedido: falso', pedido: 'Troca o título' }, { tipo: 'geral', url, pedido: 'Mais leve' }]);
  igual(R.lerPedido(t.trim()), { pedidos: ['Tira a logo\n\ne põe embaixo', 'Troca o título', 'Mais leve'], onde: 'site.com.br' });
});
test('ajustes de arquivo: volta o nome do arquivo, no Mac e no Windows', () => {
  for (const p of ['/Users/x/Meus Docs/Proposta final.pdf', 'C:\\Users\\x\\Proposta final.pdf'])
    igual(R.lerPedido(R.montarPedido({ tipo: 'pdf', path: p, hash: 'abc' }, [{ tipo: 'texto', pagina: 2, paginaFim: 3, trecho: 'a', pedido: 'Corrige o valor' }]).trim()), { pedidos: ['Corrige o valor'], onde: 'Proposta final.pdf' });
});
test('mensagem comum não vira cartão', () => {
  for (const t of ['', null, 'Aplique os ajustes', 'AJUSTE 1\nPedido: x', 'oi\nAplique os ajustes que marquei nesta página web']) assert.equal(R.lerPedido(t), null);
});
