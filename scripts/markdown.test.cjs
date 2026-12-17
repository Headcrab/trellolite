// Run with: node --test scripts/markdown.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../web/markdown.js'), 'utf8');
const md = vm.runInNewContext(source + '\nrenderMarkdownSafe', {URL});

test('help examples and adjacent block types', () => {
  const body = '# Header\n**bold** *italic* `code`\n- Item\n1. First\n> Quote';
  assert.equal(md(body), '<h1>Header</h1><p><strong>bold</strong> <em>italic</em> <code>code</code></p>' +
    '<ul><li>Item</li></ul><ol><li>First</li></ol><blockquote><p>Quote</p></blockquote>');
});

test('plain text and code keep line breaks; entities are escaped only once', () => {
  assert.equal(md('a & b\r\nx < y'), '<p>a &amp; b<br>x &lt; y</p>');
  assert.equal(md('- a & b\n- a & b'), '<ul><li>a &amp; b</li><li>a &amp; b</li></ul>');
  assert.equal(md('`**A**`'), '<p><code>**A**</code></p>');
  assert.equal(md('```go\nx < 3\n```'), '<pre><code class="lang-go">x &lt; 3</code></pre>');
  assert.equal(md('```\nunfinished'), '<pre><code>unfinished</code></pre>');
});

test('only explicit HTTP(S) URLs become links, never HTML or inline attributes', () => {
  const link = '[one](https://example.org/a_b?x=1&y=2)';
  assert.equal(md(link), '<p><a href="https://example.org/a_b?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">one</a></p>');
  for (const input of ['[x](data:text/html,hello)', '[x](javascript:void)', '[bad](https://)', '[x](https://example.org/"foo)', '<b>text</b>']) {
    assert.doesNotMatch(md(input), /<a |<b>/);
  }
  assert.equal(md('**<i>**'), '<p><strong>&lt;i&gt;</strong></p>');
});
