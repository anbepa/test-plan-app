import { API, apiBaseUrl, apiUrl, isOwnApiUrl } from './api-config';

describe('api-config', () => {
  it('usa /api como URL base por defecto', () => {
    expect(apiBaseUrl()).toBe('/api');
  });

  it('arma las URLs de la API igual que antes', () => {
    expect(apiUrl(API.ai.deepseek)).toBe('/api/deepseek-proxy');
    expect(apiUrl(API.ai.githubModelsChat)).toBe('/api/integrations/github-models/chat');
    expect(apiUrl(API.azureDevOps)).toBe('/api/integrations/azure-devops');
    expect(apiUrl(API.codeAgent)).toBe('/api/integrations/code-agent');
    expect(apiUrl(API.serenityAzure)).toBe('/api/serenity-report-azure');
    expect(apiUrl('sin-barra')).toBe('/api/sin-barra');
  });

  it('reconoce las URLs de la API propia y descarta las externas', () => {
    expect(isOwnApiUrl('/api/deepseek-proxy')).toBeTrue();
    expect(isOwnApiUrl(`${window.location.origin}/api/integrations/azure-devops/work-items`)).toBeTrue();
    expect(isOwnApiUrl('https://dev.azure.com/org/_apis/wit')).toBeFalse();
    expect(isOwnApiUrl('https://pcygnqzxryaqiyhqfosi.supabase.co/rest/v1/test_plans')).toBeFalse();
    expect(isOwnApiUrl('/apistatic/file.js')).toBeFalse();
  });
});
