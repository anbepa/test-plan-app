import { DbTestPlanWithRelations } from '@domain/models/database.model';
import { HUData } from '@domain/models/hu-data.model';

export interface PlanPreview {
  plan: DbTestPlanWithRelations;
  huList: HUData[];
  repositoryLink: string;
  teamContent: string;
}

/** Documento del plan que se ve en la vista previa y se envía a Azure DevOps. */
export function planPreviewHtml({ plan, huList, repositoryLink, teamContent }: PlanPreview): string {
  return [
    `<h1>Plan de Pruebas: ${plan.title}</h1>\n\n`,
    `<p><strong>Repositorio:</strong> ${repositoryLink || 'No especificado'}</p>\n\n`,
    `<h2>1. ALCANCE</h2>\n`,
    ...huList.map(scopeHtml),
    section('2. Fuera de Alcance', plan.out_of_scope || 'No especificado'),
    section('3. Estrategia', plan.strategy || 'No especificada'),
    `<h2>4. Casos de Prueba</h2>\n`,
    ...huList.map(testCasesHtml),
    section('5. Limitaciones', plan.limitations || 'No especificadas'),
    section('6. Supuestos', plan.assumptions || 'No especificados'),
    `<h2>7. Equipo de trabajo</h2>\n`,
    teamTableHtml(teamContent),
  ].join('');
}

function section(title: string, content: string): string {
  return `<h2>${title}</h2>\n<p>${content}</p>\n\n`;
}

/**
 * data-azure-hu: al enviar a Azure DevOps el backend lo convierte en
 * mención de work item (#ID), que Azure muestra como ficha con título y estado.
 */
function scopeHtml(hu: HUData): string {
  return (
    `<p><strong>HU <span data-azure-hu="${hu.id}">${hu.id}</span></strong></p>\n` +
    `<p>${hu.generatedScope || 'No se generó alcance para esta HU.'}</p>\n\n`
  );
}

function testCasesHtml(hu: HUData): string {
  const cases = hu.detailedTestCases ?? [];
  const list = cases.length
    ? `<ul>\n${cases.map((tc) => `<li>${tc.title}</li>\n`).join('')}</ul>\n`
    : `<p>No hay casos de prueba para esta HU.</p>\n`;
  return `<h3><span data-azure-hu="${hu.id}">ID ${hu.id}: ${hu.title}</span></h3>\n${list}\n`;
}

/**
 * Convierte el contenido del equipo (una persona por línea con formato
 * "Rol – Empresa: Nombre") en una tabla de dos columnas (Rol | Nombre).
 * Si una línea no tiene el separador esperado, se muestra completa en la
 * columna de rol para no perder información.
 */
function teamTableHtml(content: string): string {
  const raw = (content || '').trim();
  if (!raw) {
    return `<p>No especificado</p>\n\n`;
  }

  const rows = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      // Separar por el ÚLTIMO ": " para que "Rol – Empresa" quede completo a la izquierda.
      const idx = line.lastIndexOf(':');
      if (idx === -1) {
        return { role: line, name: '' };
      }
      const role = line.slice(0, idx).trim();
      const name = line.slice(idx + 1).trim();
      return { role, name };
    });

  let table = `<table class="team-table" border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;width:100%;">\n`;
  table += `<thead><tr><th style="border:1px solid #000;padding:6px 10px;text-align:left;">Rol</th><th style="border:1px solid #000;padding:6px 10px;text-align:left;">Nombre</th></tr></thead>\n`;
  table += `<tbody>\n`;
  for (const r of rows) {
    table += `<tr><td style="border:1px solid #000;padding:6px 10px;">${r.role}</td><td style="border:1px solid #000;padding:6px 10px;">${r.name}</td></tr>\n`;
  }
  table += `</tbody>\n</table>\n\n`;
  return table;
}
