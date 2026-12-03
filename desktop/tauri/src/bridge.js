(() => {
  'use strict';
  if (window !== window.top) return;
  const { protocol, host } = window.location;
  if (!((protocol === 'https:' && host === 'atlas.localhost')
    || (protocol === 'atlas:' && host === 'localhost'))) return;

  async function request(path, body) {
    const response = await fetch('/_desktop/' + path, {
      method: 'POST', headers: { 'X-PlanetPhase': '1' }, body,
    });
    return response.json();
  }

  Object.defineProperty(window, 'planetsDesktop', {
    value: Object.freeze({
      changeSource: (operation, planet) => request('source', JSON.stringify({ operation, planet })),
      savePNG: (name, blob) => request('png?' + name, blob),
    }),
  });
})();
