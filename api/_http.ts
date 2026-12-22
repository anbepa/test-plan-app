import nodeFetch, { RequestInit, Response } from 'node-fetch';

/**
 * `fetch` de las funciones en TypeScript. Un solo punto de acceso a la red para que las
 * pruebas lo reemplacen: corren en el navegador (Karma), sin llamar a los servicios reales.
 */
export const http = {
  fetch: (url: string, init?: RequestInit): Promise<Response> => nodeFetch(url, init),
};
