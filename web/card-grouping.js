// Personal display preference only. Card relationships stay on the server.
window.cardGrouping = (() => {
  const key = id => 'trellolite.card-grouping.v1:' + id;
  const valid = id => Number.isSafeInteger(id) && id > 0;
  return {
    enabled(id) {
      try { return valid(id) && localStorage.getItem(key(id)) === 'on'; } catch { return false; }
    },
    save(id, on) {
      if (!valid(id)) return false;
      try {
        if (on) localStorage.setItem(key(id), 'on');
        else localStorage.removeItem(key(id));
        return true;
      } catch { return false; }
    }
  };
})();
