(() => {
  'use strict';
  if (window !== window.top) return;
  const { protocol, host } = window.location;
  if (!((protocol === 'https:' && host === 'atlas.localhost')
    || (protocol === 'atlas:' && host === 'localhost'))) return;

  async function request(path, body) {
    // WKURLSchemeHandler receives Blob uploads without a request body on macOS.
    // A byte buffer survives the custom-scheme handoff without base64 expansion.
    if (body instanceof Blob) body = await body.arrayBuffer();
    const response = await fetch('/_desktop/' + path, {
      method: 'POST', headers: { 'X-PlanetPhase': '1' }, body,
    });
    return response.json();
  }

  Object.defineProperty(window, 'planetsDesktop', {
    value: Object.freeze({
      changeSource: (operation, planet) => request('source', JSON.stringify({ operation, planet })),
      savePNG: (name, blob) => request('png?' + name, blob),
      saveTags: blob => request('tags', blob),
    }),
  });
})();
