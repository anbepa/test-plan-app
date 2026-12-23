import { Injectable, inject } from '@angular/core';
import type { QaPlanDesk, QaPlanSections, QaRiskInput } from '@core/ai/qa-agent/qa-agent.models';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { ScenarioExportGateway } from '@domain/models/scenario-export/gateway/scenario-export.gateway';
import type { RiskStrategyData } from '@domain/models/general-sections.model';
import type { DbTestPlan } from '@domain/models/database.model';
import { normalizeRiskStrategy, riskStrategyMissing } from './risk-matrix';

/** Secciones que el agente puede cambiar → columna de `test_plans` y nombre visible. */
export const PLAN_SECTION_COLUMNS: Record<keyof QaPlanSections, { column: keyof DbTestPlan; label: string }> = {
  title: { column: 'title', label: 'Nombre del plan' },
  cell_name: { column: 'cell_name', label: 'Célula' },
  repository_link: { column: 'repository_link', label: 'Link del repositorio' },
  out_of_scope: { column: 'out_of_scope', label: 'Fuera de alcance' },
  strategy: { column: 'strategy', label: 'Estrategia' },
  limitations: { column: 'limitations', label: 'Limitaciones' },
  assumptions: { column: 'assumptions', label: 'Supuestos' },
  team: { column: 'team', label: 'Equipo' },
};

const short = (text: string, max = 160) => {
  const clean = (text || '').replace(/\s+/g, ' ').trim() || '(vacío)';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/**
 * Cambios al plan de la app para el Agente de QA: secciones generales, estrategia de riesgos y
 * exportación de escenarios. Usa los mismos servicios que las pantallas del plan.
 */
@Injectable()
export class QaPlanDeskService implements QaPlanDesk {
  private readonly database = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly exporter = inject(ScenarioExportGateway);

  async updateSections(planId: string, changes: QaPlanSections, dryRun = false): Promise<string[]> {
    const plan = await this.loadPlan(planId);
    const updates: Partial<DbTestPlan> = {};
    const lines: string[] = [];
    for (const [key, value] of Object.entries(changes) as [keyof QaPlanSections, string | undefined][]) {
      const target = PLAN_SECTION_COLUMNS[key];
      if (!target || value === undefined) continue;
      const before = String(plan[target.column] ?? '');
      const after = value.trim();
      if (after === before.trim()) continue;
      if (key === 'title' && !after) throw new Error('El plan no puede quedar sin nombre.');
      (updates as Record<string, string>)[target.column] = after;
      lines.push(`${target.label}: «${short(before)}» → «${short(after)}»`);
    }
    if (!lines.length) throw new Error('No hay cambios: los valores son iguales a los actuales.');
    if (!dryRun) {
      const ok = await this.database.updateTestPlan(planId, updates);
      if (!ok) throw new Error('No se pudo guardar el plan.');
    }
    return lines;
  }

  async updateRisk(planId: string, risk: QaRiskInput, dryRun = false): Promise<{ summary: string; missing: string[] }> {
    await this.loadPlan(planId);
    const saved = await this.database.getRiskStrategyByTestPlanId(planId);
    const current = normalizeRiskStrategy(saved?.risk_data);
    const merged: RiskStrategyData = {
      probabilidadDe: risk.probabilidad_de ?? current.probabilidadDe,
      puedeOcurrir: risk.puede_ocurrir ?? current.puedeOcurrir,
      loQuePodriaOcasionar: risk.lo_que_podria_ocasionar ?? current.loQuePodriaOcasionar,
      impacto: risk.impacto !== undefined ? String(risk.impacto) : current.impacto,
      probabilidad: risk.probabilidad !== undefined ? String(risk.probabilidad) : current.probabilidad,
      positiveScenarios: risk.escenarios_positivos ?? current.positiveScenarios,
      alternateScenarios: risk.escenarios_alternos ?? current.alternateScenarios,
    };
    const normalized = normalizeRiskStrategy(merged);
    const missing = riskStrategyMissing(normalized);
    if (!dryRun) {
      const ok = await this.database.upsertRiskStrategy(planId, normalized);
      if (!ok) throw new Error('No se pudo guardar la estrategia de riesgos.');
    }
    const list = (items: string[]) => items.filter((x) => x.trim()).join(' | ') || '(vacío)';
    const summary = [
      `Riesgo: probabilidad de ${short(normalized.probabilidadDe, 120)}, puede ocurrir ${short(normalized.puedeOcurrir, 120)}, lo que podría ocasionar ${short(normalized.loQuePodriaOcasionar, 120)}`,
      `Impacto ${normalized.impacto || '?'} · Probabilidad ${normalized.probabilidad || '?'}`,
      `Escenarios positivos: ${list(normalized.positiveScenarios)}`,
      `Escenarios alternos: ${list(normalized.alternateScenarios)}`,
    ].join('\n');
    return { summary, missing };
  }

  async exportScenarios(planId: string, huId: string, format: 'docx' | 'pdf' | 'csv'): Promise<string> {
    const plan = await this.loadPlan(planId);
    const key = huId.trim();
    const hu = this.mapper.mapDbTestPlanToHUList(plan).find((x) => x.id === key || x.dbUuid === key);
    if (!hu) throw new Error(`La HU ${huId} no está en el plan.`);
    if (!hu.detailedTestCases?.length) throw new Error(`La HU ${huId} no tiene escenarios para exportar.`);
    if (format === 'docx') await this.exporter.exportToDOCX(hu);
    else if (format === 'pdf') await this.exporter.exportScenariosToPDF(hu, plan.title);
    else this.exporter.exportToCSV(hu);
    return `Se descargó en tu navegador el archivo ${format.toUpperCase()} con ${hu.detailedTestCases.length} escenarios de la HU ${hu.id}.`;
  }

  private async loadPlan(planId: string) {
    const plan = await this.database.getTestPlanById(planId);
    if (!plan) throw new Error(`No existe el plan ${planId}.`);
    return plan;
  }
}
