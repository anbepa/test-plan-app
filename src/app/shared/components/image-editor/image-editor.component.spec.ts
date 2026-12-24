import { backgroundIn } from './image-editor.component';

describe('backgroundIn', () => {
  it('saca la imagen original del estado guardado', () => {
    expect(backgroundIn('{"objects":[],"backgroundImage":{"src":"data:image/webp;base64,AA"}}')).toBe(
      'data:image/webp;base64,AA',
    );
  });

  it('sin estado, sin fondo o con un estado dañado no hay original', () => {
    expect(backgroundIn(undefined)).toBeUndefined();
    expect(backgroundIn('{"objects":[]}')).toBeUndefined();
    expect(backgroundIn('{roto')).toBeUndefined();
  });
});
