import type { AzureRepository, RepoCommit } from '@domain/models/code-agent.model';
import { localDateTime } from './local-date';

/**
 * Elegir un repo por nombre (sin HU): el Agente de QA abre el código de un repo del aplicativo
 * que el usuario nombra, aunque no esté vinculado a ninguna HU.
 */
export interface RepoPick {
  repo: AzureRepository | null;
  /** Repos parecidos (para que el modelo elija o se los muestre al usuario). */
  candidates: AzureRepository[];
}

const norm = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Nombre limpio: acepta URL de GitHub, "owner/repo" o el nombre. */
export function cleanRepoName(text: string): string {
  const raw = String(text || '')
    .trim()
    .replace(/[?#].*$/, '');
  const path = /github\.com\//i.test(raw) ? raw.replace(/^.*github\.com\/[^/]+\//i, '') : raw.replace(/^[^/\s]+\//, '');
  return path.replace(/\/.*$/, '').replace(/\.git$/i, '');
}

export function pickRepo(name: string, repos: readonly AzureRepository[]): RepoPick {
  const wanted = cleanRepoName(name);
  const key = norm(wanted);
  if (!key) return { repo: null, candidates: [...repos] };
  const exact = repos.find((repo) => repo.name.toLowerCase() === wanted.toLowerCase() || norm(repo.name) === key);
  if (exact) return { repo: exact, candidates: [exact] };
  // «reportes» también es ms_report: se busca el nombre sin la terminación del plural.
  const containing = (text: string) => repos.filter((repo) => norm(repo.name).includes(text));
  const exactPart = containing(key);
  const partial = exactPart.length || key.length < 6 ? exactPart : containing(key.replace(/(es|s)$/, ''));
  if (partial.length === 1) return { repo: partial[0], candidates: partial };
  if (partial.length) return { repo: null, candidates: partial };
  // Palabras sueltas ("ms maintenance"): todas deben aparecer en el nombre.
  const words = wanted
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1);
  const byWords = words.length
    ? repos.filter((repo) => words.every((word) => repo.name.toLowerCase().includes(word)))
    : [];
  return byWords.length === 1 ? { repo: byWords[0], candidates: byWords } : { repo: null, candidates: byWords };
}

/** Historial del repo para el modelo, con las fechas en la hora del usuario. */
export function describeCommits(repo: string, branch: string, commits: readonly RepoCommit[]): string {
  if (!commits.length) return `${repo} (${branch}) no tiene commits.`;
  return [
    `Últimos ${commits.length} commits de ${repo}, rama ${branch} (hay más si preguntas por una fecha anterior al último):`,
    '| Fecha | Autor | Commit | Mensaje |',
    '|---|---|---|---|',
    ...commits.map((c) => `| ${localDateTime(c.date)} | ${c.author} | ${c.id} | ${c.message.replace(/\|/g, '/')} |`),
  ].join('\n');
}

/** Nombre de repo de un aplicativo mencionado en el pedido (p. ej. NU0139001_SAF_ms_maintenance). */
export function mentionedRepo(text: string): string | undefined {
  const match = /(?:^|[^\w])([A-Za-z]{1,6}\d{4,}_[A-Za-z0-9][\w.-]*[A-Za-z0-9])/.exec(text);
  return match ? match[1] : undefined;
}
