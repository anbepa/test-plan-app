/**
 * `fetch` de los núcleos del agente de código (Azure Repos y GitHub).
 *
 * Un solo punto de acceso a la red para que las pruebas lo reemplacen: corren en
 * el navegador (Karma), donde no se puede llamar a los servicios reales.
 */
const nodeFetch = require('node-fetch');

const http = {
  fetch: (url, init) => nodeFetch(url, init),
};

module.exports = http;
