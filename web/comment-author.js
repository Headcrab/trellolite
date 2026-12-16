/* Consistent, transparent attribution. Callers render the returned string as text. */
(() => {
  'use strict';
  const fallback = document.documentElement.lang.startsWith('ru')
    ? {commentAuthorAgent:'{author} (агент)',commentAuthorVia:'{author} (через агента {agent})',
       commentAuthorViaUnknown:'{author} (через агента)'}
    : {commentAuthorAgent:'{author} (agent)',commentAuthorVia:'{author} (via agent {agent})',
       commentAuthorViaUnknown:'{author} (via an agent)'};
  window.commentAuthorLabel = (comment, legacy = comment.author || '') => {
    if (comment.author_mode !== 'agent' && comment.author_mode !== 'owner') return legacy;
    const author = comment.author || legacy;
    const agent = comment.author_agent || '';
    const key = comment.author_mode === 'agent' ? 'commentAuthorAgent' :
      agent ? 'commentAuthorVia' : 'commentAuthorViaUnknown';
    const template = window.t?.('app.dialogs.card.' + key, null, true) || fallback[key];
    return template.replace(/\{(author|agent)\}/g, (_, name) => name === 'author' ? author : agent);
  };
})();
