/**
 * Etapa 8 · Validación previa de una automatización (Serenity BDD + Screenplay + Cucumber) antes de
 * subirla: así el pipeline de estabilización no se gasta en errores de sintaxis, pasos sin step
 * definition o cambios que rompan lo que ya funciona. Funciones puras (sin red), probadas en Karma.
 */
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator } from '@cucumber/messages';
import {
  CucumberExpression,
  ParameterTypeRegistry,
  RegularExpression,
  type Expression,
} from '@cucumber/cucumber-expressions';
import { parse as parseJava } from 'java-parser';

export interface AutomationFile {
  path: string;
  content: string;
}

export interface IndexedStep {
  keyword: string;
  expression: string;
  file: string;
  method?: string;
}

export interface ValidationBase {
  root: string;
  /** Archivos que ya existen en la rama base (trunk). */
  files: string[];
  steps: IndexedStep[];
  classes: { fqn: string; file: string }[];
  features: { file: string; tags: string[]; scenarios: { name: string; tags: string[] }[] }[];
  runners: { file: string; resource: string }[];
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  summary: { files: number; features: number; scenarios: number; steps: number; newStepDefinitions: number };
}

const MAX_FILES = 25;
const MAX_FILE_CHARS = 200_000;
const ALLOWED_EXT = /\.(java|feature|sql|json|properties|csv|txt|md)$/;
const STEP_ANNOTATION =
  /@(Given|When|Then|And|But)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:void|[\w<>]+)\s+(\w+)/g;
const PROJECT_IMPORT = /^\s*import\s+(static\s+)?(co\.com\.bancolombia\.[\w.]+?)(\.\*)?\s*;/gm;

/** Rama de automatización: feature/<idHU>_<FuncionCamelCase>. */
export const AUTOMATION_BRANCH = /^feature\/(\d{5,10})_([A-Z][A-Za-z0-9]{2,60})$/;

export function automationBranchName(huId: number, functionName: string): string {
  const camel = functionName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('')
    .slice(0, 60);
  const name = `feature/${huId}_${camel}`;
  if (!AUTOMATION_BRANCH.test(name)) throw new Error(`Nombre de rama no válido: ${name}`);
  return name;
}

/** Pasos (@Given/@When/…) declarados en Java, con la expresión sin escapes de Java. */
export function stepDefinitionsIn(source: string, file: string): IndexedStep[] {
  return [...source.matchAll(STEP_ANNOTATION)].map((m) => ({
    keyword: m[1],
    expression: m[2].replace(/\\(.)/g, '$1'),
    file,
    method: m[3],
  }));
}

function toExpression(text: string, registry: ParameterTypeRegistry): Expression {
  return text.startsWith('^') || text.endsWith('$')
    ? new RegularExpression(new RegExp(text), registry)
    : new CucumberExpression(text, registry);
}

function javaPackage(source: string): string | undefined {
  return /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1];
}

function javaTypeName(source: string): string | undefined {
  return /(?:public\s+)?(?:abstract\s+|final\s+)*(?:class|interface|enum|record)\s+(\w+)/.exec(source)?.[1];
}

/** Valida los archivos nuevos de una automatización contra lo que ya existe en la rama base. */
export function validateAutomation(
  input: AutomationFile[],
  base: ValidationBase,
  options: { huId?: number } = {},
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const files = input.slice(0, MAX_FILES);
  if (input.length > MAX_FILES) errors.push(`Máximo ${MAX_FILES} archivos por automatización.`);
  if (!files.length) errors.push('No hay archivos para validar.');
  const existing = new Set(base.files);
  const root = `${base.root}/`;

  // 1) Rutas: dentro del proyecto, extensiones conocidas y solo archivos NUEVOS.
  for (const f of files) {
    if (!f.path.startsWith(root) || f.path.split('/').some((s) => s === '..' || !s)) {
      errors.push(`${f.path}: debe quedar dentro de ${base.root}/.`);
    } else if (!ALLOWED_EXT.test(f.path)) {
      errors.push(`${f.path}: tipo de archivo no permitido.`);
    }
    if (existing.has(f.path)) {
      errors.push(`${f.path}: ya existe en la rama base; no se modifican archivos que funcionan (crea uno nuevo).`);
    }
    if (f.content.length > MAX_FILE_CHARS) errors.push(`${f.path}: supera ${MAX_FILE_CHARS} caracteres.`);
    if (/(password|passwd|secret|token|api[-_]?key)\s*[:=]\s*["'][^"'#{]{6,}["']/i.test(f.content)) {
      errors.push(`${f.path}: parece tener una credencial escrita; usa los tokens #{...}# del release.`);
    }
  }

  const javaFiles = files.filter((f) => f.path.endsWith('.java'));
  const featureFiles = files.filter((f) => f.path.endsWith('.feature'));

  // 2) Java: sintaxis, paquete = carpeta, clase = archivo, imports del proyecto existentes, reglas Screenplay.
  const newClasses = new Set<string>();
  for (const f of javaFiles) {
    const pkg = javaPackage(f.content);
    const type = javaTypeName(f.content);
    if (pkg && type) newClasses.add(`${pkg}.${type}`);
  }
  const knownClasses = new Set([...base.classes.map((c) => c.fqn), ...newClasses]);
  const isKnown = (fqn: string) => {
    const parts = fqn.split('.');
    for (let i = parts.length; i > 0; i--) if (knownClasses.has(parts.slice(0, i).join('.'))) return true;
    return false;
  };
  for (const f of javaFiles) {
    try {
      parseJava(f.content);
    } catch (error: unknown) {
      errors.push(
        `${f.path}: error de sintaxis Java — ${String((error as Error).message)
          .split('\n')[0]
          .replace(/^Sad sad panda, parsing errors detected in /i, '')}`,
      );
      continue;
    }
    const pkg = javaPackage(f.content);
    const type = javaTypeName(f.content);
    const dir = f.path.slice(0, f.path.lastIndexOf('/'));
    const srcRoot = /\/src\/(main|test)\/java\//.exec(f.path);
    if (!srcRoot) errors.push(`${f.path}: las clases van en src/main/java o src/test/java.`);
    else if (pkg && dir.slice(dir.indexOf(srcRoot[0]) + srcRoot[0].length).replace(/\//g, '.') !== pkg) {
      errors.push(`${f.path}: el package ${pkg} no coincide con la carpeta.`);
    }
    if (!pkg) errors.push(`${f.path}: falta la declaración package.`);
    const fileName = f.path
      .split('/')
      .pop()!
      .replace(/\.java$/, '');
    if (type && type !== fileName)
      errors.push(`${f.path}: la clase ${type} debe llamarse como el archivo (${fileName}).`);
    for (const m of f.content.matchAll(PROJECT_IMPORT)) {
      const target = m[1] && !m[3] ? m[2].slice(0, m[2].lastIndexOf('.')) : m[2];
      if (!isKnown(target))
        errors.push(`${f.path}: importa ${m[2]}, que no existe en el proyecto ni en los archivos nuevos.`);
    }
    if (/Thread\.sleep\s*\(/.test(f.content)) {
      errors.push(`${f.path}: no uses Thread.sleep; usa la interacción WaitFor o una espera por condición.`);
    }
    if (/DriverManager\.getConnection|java\.sql\.Connection\b/.test(f.content) && !/\/abilities\//.test(f.path)) {
      errors.push(`${f.path}: a la BD solo se accede con la habilidad QueryTheDatabase.`);
    }
    if (/System\.(out|err)\.print/.test(f.content))
      warnings.push(`${f.path}: evita System.out; usa @Step o el logger.`);
    if (/@Disabled|@Ignore\b/.test(f.content)) errors.push(`${f.path}: no se deshabilitan pruebas.`);
    if (/\/stepdefinitions\//.test(f.path)) {
      if (/"\s*(SELECT|INSERT|UPDATE|DELETE)\s/i.test(f.content)) {
        warnings.push(`${f.path}: los step definitions solo orquestan; las consultas van en questions/tasks.`);
      }
      // Un hook sin etiqueta corre en TODOS los escenarios del proyecto: impacta lo que ya funciona.
      for (const hook of f.content.matchAll(/@(Before|After|BeforeStep|AfterStep)(\s*\(([^)]*)\))?/g)) {
        if (!/value\s*=\s*"@|^\s*"@/.test(hook[3] ?? '')) {
          errors.push(
            `${f.path}: el hook @${hook[1]} debe llevar la etiqueta del escenario nuevo (p. ej. @${hook[1]}("@MiEscenario")) para no correr en los demás.`,
          );
        }
      }
    }
  }

  // 3) Pasos: cada paso Gherkin debe tener exactamente un step definition (existente o nuevo).
  const registry = new ParameterTypeRegistry();
  const newSteps = javaFiles
    .filter((f) => /\/stepdefinitions\//.test(f.path))
    .flatMap((f) => stepDefinitionsIn(f.content, f.path));
  const allSteps = [...base.steps.filter((s) => /\/stepdefinitions\//.test(s.file)), ...newSteps];
  const compiled: { step: IndexedStep; expression?: Expression }[] = allSteps.map((step) => {
    try {
      return { step, expression: toExpression(step.expression, registry) };
    } catch (error: unknown) {
      if (newSteps.includes(step))
        errors.push(`${step.file}: expresión de paso no válida «${step.expression}» — ${(error as Error).message}`);
      return { step };
    }
  });
  for (const s of newSteps) {
    const twin = base.steps.find((b) => b.expression === s.expression);
    if (twin)
      errors.push(
        `${s.file}: el paso «${s.expression}» ya existe en ${twin.file.split('/').pop()}; reutilízalo (Cucumber falla con pasos duplicados).`,
      );
  }

  // 4) Features: Gherkin válido, etiquetas propias por escenario, runner que la ejecute y pasos enlazados.
  const usedTags = new Set(base.features.flatMap((f) => [...f.tags, ...f.scenarios.flatMap((s) => s.tags)]));
  let scenarioCount = 0;
  let stepCount = 0;
  for (const f of featureFiles) {
    let doc: ReturnType<Parser<unknown>['parse']> | undefined;
    try {
      const parser = new Parser(new AstBuilder(IdGenerator.incrementing()), new GherkinClassicTokenMatcher());
      doc = parser.parse(f.content) as ReturnType<Parser<unknown>['parse']>;
    } catch (error: unknown) {
      errors.push(`${f.path}: Gherkin no válido — ${String((error as Error).message).split('\n')[0]}`);
      continue;
    }
    const feature = (doc as { feature?: GherkinFeature }).feature;
    if (!feature) {
      errors.push(`${f.path}: no tiene Feature.`);
      continue;
    }
    if (!/\/src\/test\/resources\/features\//.test(f.path))
      errors.push(`${f.path}: los .feature van en src/test/resources/features/.`);
    const featureTags = feature.tags.map((t) => t.name);
    if (options.huId && ![...featureTags].some((t) => t.includes(String(options.huId)))) {
      errors.push(`${f.path}: la Feature debe llevar la etiqueta de la HU (@HU${options.huId}).`);
    }
    if (feature.language !== 'en') warnings.push(`${f.path}: el proyecto escribe los .feature en inglés.`);
    const resource = f.path.slice(f.path.indexOf('/src/test/resources/') + '/src/test/resources/'.length);
    const newRunners = javaFiles
      .filter((j) => /\/runners\//.test(j.path))
      .map((j) => /@SelectClasspathResource\(\s*"([^"]+)"\s*\)/.exec(j.content)?.[1]);
    if (!base.runners.some((r) => r.resource === resource) && !newRunners.includes(resource)) {
      errors.push(
        `${f.path}: falta un runner nuevo con @SelectClasspathResource("${resource}"); sin él no se ejecuta.`,
      );
    }
    for (const child of feature.children) {
      const sc = child.scenario;
      const steps = [...(child.background?.steps ?? []), ...(sc?.steps ?? [])];
      if (sc) {
        scenarioCount++;
        const tags = sc.tags.map((t) => t.name);
        if (!tags.length)
          errors.push(
            `${f.path}: el escenario «${sc.name}» necesita su etiqueta (es la llave de sus datos en tbl_e2e_data).`,
          );
        for (const t of tags) {
          if (usedTags.has(t))
            errors.push(`${f.path}: la etiqueta ${t} ya la usa otra feature; usa una propia para no mezclar datos.`);
        }
      }
      for (const step of steps) {
        stepCount++;
        const matches = compiled.filter((c) => {
          try {
            return !!c.expression?.match(step.text);
          } catch {
            return false;
          }
        });
        if (!matches.length) errors.push(`${f.path}: «${step.keyword.trim()} ${step.text}» no tiene step definition.`);
        else if (matches.length > 1) {
          errors.push(`${f.path}: «${step.text}» es ambiguo (${matches.map((m) => m.step.method).join(', ')}).`);
        }
      }
    }
  }
  if (featureFiles.length === 0) warnings.push('No hay .feature nuevo: ¿la automatización no agrega escenarios?');
  if (!files.some((f) => f.path.endsWith('.sql')) && featureFiles.length) {
    warnings.push('Recuerda los datos del escenario en schsaf.tbl_e2e_data (agrega un .sql de semilla nuevo).');
  }
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    summary: {
      files: files.length,
      features: featureFiles.length,
      scenarios: scenarioCount,
      steps: stepCount,
      newStepDefinitions: newSteps.length,
    },
  };
}

interface GherkinStep {
  keyword: string;
  text: string;
}

interface GherkinFeature {
  language: string;
  tags: { name: string }[];
  children: {
    background?: { steps: GherkinStep[] };
    scenario?: { name: string; tags: { name: string }[]; steps: GherkinStep[] };
  }[];
}
