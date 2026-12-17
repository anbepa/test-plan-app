// Tipos de las secciones generales del plan (antes en el componente general-sections, ya eliminado).
export type StaticSectionName = 'repositoryLink' | 'outOfScope' | 'strategy' | 'limitations' | 'assumptions' | 'team';

export interface RiskStrategyData {
    probabilidadDe: string;
    puedeOcurrir: string;
    loQuePodriaOcasionar: string;
    impacto: string;
    probabilidad: string;
    positiveScenarios: string[];
    alternateScenarios: string[];
}
