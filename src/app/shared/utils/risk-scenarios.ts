/** Mínimo que se necesita de una HU para listar sus escenarios (lo comparten el modo manual y el agente). */
export interface RiskScenarioSource {
  id: string;
  detailedTestCases?: { title?: string }[];
  generatedTestCaseTitles?: string;
}

/** Escenarios ("HU - título") que se ofrecen a la IA al generar riesgos. */
export function buildScenarioOptionsForRisk(huList: RiskScenarioSource[]): string[] {
  const scenarios = huList
    .flatMap((hu) => {
      const detailed = (hu.detailedTestCases || [])
        .map((tc) => tc.title?.trim())
        .filter((title): title is string => Boolean(title));

      if (detailed.length > 0) {
        return detailed.map((title) => `${hu.id} - ${title}`);
      }

      return (hu.generatedTestCaseTitles || '')
        .split(/\r?\n|\|/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((title) => `${hu.id} - ${title}`);
    })
    .filter(Boolean);

  return Array.from(new Set(scenarios)).slice(0, 40);
}
