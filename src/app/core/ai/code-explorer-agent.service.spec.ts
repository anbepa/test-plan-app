import { isForcedToolUnsupported } from './code-explorer-agent.service';

describe('isForcedToolUnsupported', () => {
  it('reconoce el rechazo de tool_choice forzado de GitHub Models', () => {
    const error = {
      status: 502,
      error: {
        message:
          'GitHub Models devolvió un error: tool_choice: type "tool" and "any" are not supported for this model.',
      },
    };
    expect(isForcedToolUnsupported(error)).toBeTrue();
  });

  it('no confunde otros errores del proveedor', () => {
    expect(isForcedToolUnsupported({ status: 502, error: { message: 'HTTP 502' } })).toBeFalse();
    expect(isForcedToolUnsupported({ status: 0, message: 'Failed to fetch' })).toBeFalse();
    expect(isForcedToolUnsupported({ error: { message: 'tool_choice inválido para tools vacías' } })).toBeFalse();
  });
});
