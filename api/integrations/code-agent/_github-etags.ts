/**
 * Respuestas de GitHub ya leídas, para preguntar «¿cambió?» (If-None-Match) en vez de pedirlas de nuevo:
 * una respuesta 304 no gasta el cupo de 5.000 consultas por hora, que es de la persona y no del token.
 * Siempre se pregunta con el token de quien consulta y cada token tiene lo suyo: nadie recibe algo que
 * su cuenta no puede ver. Vive en la memoria de la función mientras la instancia siga activa.
 */
interface SavedReply {
  etag: string;
  body: string;
  /** Contenido de un commit fijo leído hace poco: no hace falta ni preguntar. */
  final?: boolean;
}

const MAX_CHARS = 40_000_000;
const MAX_REPLY_CHARS = 3_000_000;

const FINAL_TTL_MS = 10 * 60_000;

const saved = new Map<string, SavedReply & { at: number }>();
let chars = 0;

/** Las búsquedas y el usuario no se guardan: su límite es aparte o se leen sus cabeceras. */
const isCacheable = (path: string) => !path.startsWith('/search/') && path !== '/user';
/** Archivo, árbol, commit o comparación por SHA completo: ese contenido no cambia nunca. */
const SHA = '[0-9a-f]{40}';
const FIXED_COMMIT = new RegExp(
  `(\\?ref=${SHA}$|/git/trees/${SHA}\\?|/commits/${SHA}$|/compare/${SHA}\\.\\.\\.${SHA}\\b)`,
  'i',
);
const keyOf = (token: string, path: string, raw: boolean) => `${token}|${raw ? 'raw' : 'json'}|${path}`;

export function savedReply(token: string, path: string, raw: boolean): SavedReply | undefined {
  const key = keyOf(token, path, raw);
  const reply = saved.get(key);
  if (!reply) return undefined;
  // Lo recién usado pasa al final: se borra primero lo más viejo.
  saved.delete(key);
  saved.set(key, reply);
  return { ...reply, final: FIXED_COMMIT.test(path) && Date.now() - reply.at < FINAL_TTL_MS };
}

export function saveReply(token: string, path: string, raw: boolean, reply: { etag: string | null; body: string }) {
  if (!reply.etag || !isCacheable(path) || reply.body.length > MAX_REPLY_CHARS) return;
  const key = keyOf(token, path, raw);
  chars += reply.body.length - (saved.get(key)?.body.length || 0);
  saved.delete(key);
  saved.set(key, { etag: reply.etag, body: reply.body, at: Date.now() });
  for (const [oldest, { body }] of saved) {
    if (chars <= MAX_CHARS) break;
    saved.delete(oldest);
    chars -= body.length;
  }
}
