// @ts-check
const eslint = require('@eslint/js');
const tseslint = require('typescript-eslint');
const angular = require('angular-eslint');
const prettier = require('eslint-config-prettier');

module.exports = tseslint.config(
  {
    files: ['src/**/*.ts'],
    extends: [eslint.configs.recommended, ...tseslint.configs.recommended, ...angular.configs.tsRecommended, prettier],
    processor: angular.processInlineTemplates,
    rules: {
      '@angular-eslint/directive-selector': ['warn', { type: 'attribute', prefix: 'app', style: 'camelCase' }],
      '@angular-eslint/component-selector': ['warn', { type: 'element', prefix: 'app', style: 'kebab-case' }],
      '@angular-eslint/prefer-on-push-component-change-detection': 'warn',
      '@angular-eslint/prefer-standalone': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['warn', { max: 60 }],
      complexity: ['warn', { max: 15 }],
      'max-params': ['warn', { max: 4 }],
      // Reglas que hoy fallan en código existente: en warn hasta limpiarlas.
      'prefer-const': ['warn', { destructuring: 'all' }],
      'no-useless-escape': 'warn',
      'no-empty': 'warn',
      'no-control-regex': 'warn',
      'no-self-assign': 'warn',
      '@typescript-eslint/no-wrapper-object-types': 'warn',
      '@angular-eslint/no-output-on-prefix': 'warn',
      '@angular-eslint/no-output-native': 'warn',
      '@angular-eslint/no-empty-lifecycle-method': 'warn',
    },
  },
  {
    files: ['src/app/modules/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@modules/*'],
              message:
                'Una feature no importa de otra: mueve lo común a @shared o @core (dentro de la feature usa rutas relativas).',
            },
            {
              group: ['@supabase/*', '@infrastructure/driven-adapters/supabase/*'],
              message:
                'Las features no usan Supabase directo: usa un contrato de @domain/models (gateway) o SessionService (preparación migración BFF).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/app/{shared,core,infrastructure,ui}/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['@modules/*'], message: 'shared/core no dependen de features.' }] },
      ],
    },
  },
  {
    // El dominio no conoce pantallas, infraestructura ni componentes visuales.
    files: ['src/app/domain/**/*.ts'],
    ignores: ['src/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@infrastructure/*', '@modules/*', '@ui/*', '@supabase/*', '**/infrastructure/**'],
              message: 'El dominio no depende de infraestructura ni de pantallas: usa un contrato de domain/models.',
            },
          ],
        },
      ],
    },
  },
  {
    // Agentes: la lógica (kit, grafo, herramientas) es TypeScript puro y no conoce pantallas.
    files: ['src/app/core/ai/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@modules/*'], message: 'shared/core no dependen de features.' },
            {
              group: ['@shared/components/*', '@shared/components/**'],
              message: 'core/ai no depende de componentes: los componentes usan core, no al revés.',
            },
          ],
        },
      ],
    },
  },
  {
    // Agente de QA: las pantallas hablan con el store/servicio, nunca con el grafo, LangChain ni Supabase.
    files: ['src/app/modules/qa-agent/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@modules/*'], message: 'Una feature no importa de otra.' },
            {
              group: ['@supabase/*', '@infrastructure/driven-adapters/supabase/*'],
              message: 'Las features no usan Supabase directo: usa un repositorio.',
            },
            {
              group: [
                '@langchain/*',
                '@core/ai/qa-agent/tools/*',
                '@core/ai/qa-agent/qa-agent-graph',
                '@core/ai/agent-kit/*',
              ],
              message: 'La pantalla del Agente de QA usa QaAgentService/QaAgentStore, no el grafo ni las herramientas.',
            },
          ],
        },
      ],
    },
  },
  {
    // Migración BFF: solo los adaptadores hablan con Supabase (fase 0: warn; fase 2: error).
    files: ['src/**/*.ts'],
    ignores: [
      'src/app/infrastructure/driven-adapters/supabase/**',
      'src/app/infrastructure/driven-adapters/supabase-auth/**',
      'src/**/*.spec.ts',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@supabase/supabase-js',
              message:
                'Supabase solo se usa en infrastructure/driven-adapters/supabase o infrastructure/driven-adapters/supabase-auth: inyecta un gateway.',
            },
          ],
          patterns: [
            {
              group: ['**/supabase-client.service'],
              message: 'SupabaseClientService solo se usa en los adaptadores: inyecta un gateway o AuthGateway.',
            },
          ],
        },
      ],
    },
  },
  {
    // Toda la app quedó sin `any` y con OnPush: no se admite de nuevo.
    files: ['src/app/**/*.ts'],
    ignores: ['src/**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@angular-eslint/prefer-on-push-component-change-detection': 'error',
    },
  },
  {
    files: ['src/app/modules/**/*.ts'],
    ignores: ['src/**/*.spec.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ClassDeclaration[superClass]',
          message: 'Las pantallas no heredan: divide en stores @Injectable() y usa inject().',
        },
      ],
    },
  },
  {
    // Los errores se escriben en un solo lugar: usa logError / logWarning.
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/app/shared/utils/log-error.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['src/**/*.spec.ts'],
    rules: {
      'max-lines': 'off',
      'max-lines-per-function': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@angular-eslint/prefer-on-push-component-change-detection': 'off',
    },
  },
  {
    files: ['src/**/*.html'],
    extends: [...angular.configs.templateRecommended, ...angular.configs.templateAccessibility],
    rules: {
      '@angular-eslint/template/prefer-control-flow': 'warn',
      '@angular-eslint/template/click-events-have-key-events': 'warn',
      '@angular-eslint/template/interactive-supports-focus': 'warn',
      '@angular-eslint/template/label-has-associated-control': 'warn',
      '@angular-eslint/template/elements-content': 'warn',
      '@angular-eslint/template/alt-text': 'warn',
      '@angular-eslint/template/no-autofocus': 'warn',
    },
  },
);
