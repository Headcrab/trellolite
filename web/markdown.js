// The board preview and shared cards use the same small Markdown dialect.
// Match only source text. Never apply formatting regexes to generated tags or
// attributes, and escape every piece of user text exactly once.
function renderMarkdownSafe(source) {
  const escape = text => text.replace(/[&<>"']/g, ch => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[ch]);
  function inline(text) {
    const token = /`([^`]+)`|\[([^\[\]]+)\]\((https?:\/\/[^\s)<>"'`]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/gi;
    let html = '', offset = 0;
    for (const match of text.matchAll(token)) {
      const [raw, code, label, url, bold, italic] = match;
      html += escape(text.slice(offset, match.index));
      if (code) html += '<code>' + escape(code) + '</code>';
      else if (url) {
        try {
          const link = new URL(url);
          html += '<a href="' + escape(link.href) + '" target="_blank" rel="noopener noreferrer">' + escape(label) + '</a>';
        } catch { html += escape(raw); }
      } else if (bold) html += '<strong>' + escape(bold) + '</strong>';
      else html += '<em>' + escape(italic) + '</em>';
      offset = match.index + raw.length;
    }
    return html + escape(text.slice(offset));
  }

  const out = [];
  let group = '', code = null, lang = '';
  function setGroup(tag) {
    if (group === tag) return;
    if (group) out.push('</' + group + '>');
    if (tag) out.push('<' + tag + '>');
    group = tag;
  }
  function endCode() {
    const attr = lang ? ' class="lang-' + lang + '"' : '';
    out.push('<pre><code' + attr + '>' + escape(code.join('\n')) + '</code></pre>');
    code = null;
  }
  for (const line of (source || '').replace(/\r\n?/g, '\n').split('\n')) {
    const fence = line.match(/^\s*`{3}\s*([\w-]*)\s*$/);
    if (code) {
      if (fence && !fence[1]) endCode();
      else code.push(line);
      continue;
    }
    if (fence) {
      setGroup('');
      code = [];
      lang = fence[1];
      continue;
    }
    if (!line.trim()) { setGroup(''); continue; }
    if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      setGroup('');
      out.push('<hr>');
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (heading) {
      setGroup('');
      const tag = 'h' + heading[1].length;
      out.push('<' + tag + '>' + inline(heading[2]) + '</' + tag + '>');
      continue;
    }
    const item = line.match(/^\s*([-*]|\d+[.)])\s+(.+)$/);
    if (item) {
      setGroup(/^\d/.test(item[1]) ? 'ol' : 'ul');
      out.push('<li>' + inline(item[2]) + '</li>');
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      setGroup('blockquote');
      out.push('<p>' + inline(quote[1]) + '</p>');
      continue;
    }
    if (group === 'p') out.push('<br>');
    setGroup('p');
    out.push(inline(line));
  }
  if (code) endCode();
  setGroup('');
  return out.join('');
}
