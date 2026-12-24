/**
 * `fetch` de los núcleos del agente de código (Azure Repos y GitHub).
 *
 * Un solo punto de acceso a la red para que las pruebas lo reemplacen: corren en
 * el navegador (Karma), donde no se puede llamar a los servicios reales. Los módulos
 * llaman siempre a `http.fetch(...)` (a través del objeto) para que el reemplazo aplique.
 */
import nodeFetch, { RequestInit, Response } from 'node-fetch';

export const http = {
  fetch: (url: string, init?: RequestInit): Promise<Response> => nodeFetch(url, init),
};
