import { DRAW, brushStyle, textSize } from './drawing-tools';
import { FabricLibrary } from './fabric';

/** Figura de fabric.js que solo guarda sus valores. */
class ShapeFake {
  constructor(private readonly values: Record<string, unknown>) {}
  set(values: Record<string, unknown>): void {
    Object.assign(this.values, values);
  }
}

describe('Herramientas del editor de imágenes', () => {
  const stroke = { color: '#FF8000', width: 4 };
  const fabric = {
    Rect: ShapeFake,
    Circle: ShapeFake,
    Triangle: ShapeFake,
    Line: class extends ShapeFake {
      constructor(points: number[], options: Record<string, unknown>) {
        super({ ...options, points });
      }
    },
  } as unknown as FabricLibrary;

  function drag(tool: 'rectangle' | 'circle' | 'line' | 'arrow', ...path: [number, number][]) {
    const drawing = DRAW[tool]!(fabric, { x: 100, y: 100 }, stroke);
    path.forEach(([x, y]) => drawing.growTo({ x, y }));
    return drawing.objects.map((object) => (object as unknown as { values: Record<string, unknown> }).values);
  }

  it('el rectángulo sigue al cursor en cualquier dirección, también si se devuelve', () => {
    expect(drag('rectangle', [150, 130])[0]).toEqual(
      jasmine.objectContaining({ left: 100, top: 100, width: 50, height: 30, stroke: '#FF8000', strokeWidth: 4 }),
    );
    expect(drag('rectangle', [40, 60])[0]).toEqual(
      jasmine.objectContaining({ left: 40, top: 60, width: 60, height: 40 }),
    );
    expect(drag('rectangle', [40, 60], [120, 110])[0]).toEqual(
      jasmine.objectContaining({ left: 100, top: 100, width: 20, height: 10 }),
    );
  });

  it('el círculo crece desde el centro y la línea termina en el cursor', () => {
    expect(drag('circle', [103, 104])[0]).toEqual(jasmine.objectContaining({ left: 100, top: 100, radius: 5 }));
    expect(drag('line', [180, 90])[0]).toEqual(
      jasmine.objectContaining({ points: [100, 100, 100, 100], x2: 180, y2: 90 }),
    );
  });

  it('la flecha lleva la punta al cursor y la orienta', () => {
    const [line, head] = drag('arrow', [200, 100]);
    expect(line).toEqual(jasmine.objectContaining({ x2: 200, y2: 100 }));
    expect(head).toEqual(jasmine.objectContaining({ left: 200, top: 100, angle: 90, fill: '#FF8000', width: 24 }));
  });

  it('el resaltador es más ancho y transparente que el bolígrafo', () => {
    expect(brushStyle('pen', stroke)).toEqual({ color: '#FF8000', width: 4 });
    expect(brushStyle('highlighter', stroke)).toEqual({ color: 'rgba(255, 128, 0, 0.4)', width: 16 });
  });

  it('el texto crece con el grosor, sin bajar de un tamaño legible', () => {
    expect(textSize({ color: '#000000', width: 1 })).toBe(14);
    expect(textSize({ color: '#000000', width: 5 })).toBe(30);
  });
});
