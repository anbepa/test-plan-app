import { backendMessage } from './azure-test-plans.service';

describe('backendMessage', () => {
  it('usa el mensaje del backend', () => {
    expect(backendMessage({ status: 400, error: { message: 'Falta el proyecto.' } })).toBe('Falta el proyecto.');
  });

  it('cuando corta el servidor, no muestra el objeto de su error', () => {
    const cut = { status: 504, error: { error: { code: '504', message: 'An error occurred' } } };
    expect(backendMessage(cut)).toBe('Azure DevOps tardó demasiado en responder.');
    expect(backendMessage({ status: 500, error: { error: { code: '500' } } })).not.toContain('object');
  });
});
