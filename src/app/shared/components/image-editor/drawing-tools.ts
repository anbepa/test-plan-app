import { FabricLibrary, FabricObject, Point } from './fabric';

export type ToolName = 'pen' | 'highlighter' | 'line' | 'arrow' | 'circle' | 'rectangle' | 'text' | 'eraser';

export interface Stroke {
  color: string;
  width: number;
}

/** Figura que se está dibujando: crece desde donde se pulsó hasta donde va el cursor. */
export interface Drawing {
  objects: FabricObject[];
  growTo(point: Point): void;
}

type StartDrawing = (fabric: FabricLibrary, from: Point, stroke: Stroke) => Drawing;

export const textSize = (stroke: Stroke) => Math.max(14, stroke.width * 6);

/** Color y grosor del trazo a mano alzada: el resaltador es más ancho y deja ver lo de abajo. */
export function brushStyle(tool: ToolName, { color, width }: Stroke): Stroke {
  if (tool !== 'highlighter') return { color, width };
  const [red, green, blue] = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
  return { color: `rgba(${red}, ${green}, ${blue}, 0.4)`, width: width * 4 };
}

const outline = ({ color, width }: Stroke) => ({ stroke: color, strokeWidth: width, selectable: false });

const createLine = (fabric: FabricLibrary, { x, y }: Point, stroke: Stroke) =>
  new fabric.Line([x, y, x, y], { ...outline(stroke), strokeLineCap: 'round' });

/** Herramientas que dibujan una figura arrastrando el cursor. */
export const DRAW: Partial<Record<ToolName, StartDrawing>> = {
  rectangle: (fabric, from, stroke) => {
    const rect = new fabric.Rect({
      left: from.x,
      top: from.y,
      width: 0,
      height: 0,
      fill: 'transparent',
      rx: 4,
      ry: 4,
      ...outline(stroke),
    });
    return {
      objects: [rect],
      growTo: ({ x, y }) =>
        rect.set({
          left: Math.min(x, from.x),
          top: Math.min(y, from.y),
          width: Math.abs(x - from.x),
          height: Math.abs(y - from.y),
        }),
    };
  },

  circle: (fabric, from, stroke) => {
    const circle = new fabric.Circle({
      left: from.x,
      top: from.y,
      radius: 0,
      fill: 'transparent',
      originX: 'center',
      originY: 'center',
      ...outline(stroke),
    });
    return {
      objects: [circle],
      growTo: ({ x, y }) => circle.set({ radius: Math.hypot(x - from.x, y - from.y) }),
    };
  },

  line: (fabric, from, stroke) => {
    const line = createLine(fabric, from, stroke);
    return { objects: [line], growTo: ({ x, y }) => line.set({ x2: x, y2: y }) };
  },

  arrow: (fabric, from, stroke) => {
    const line = createLine(fabric, from, stroke);
    const size = Math.max(12, stroke.width * 6);
    const head = new fabric.Triangle({
      left: from.x,
      top: from.y,
      width: size,
      height: size,
      fill: stroke.color,
      selectable: false,
      originX: 'center',
      originY: 'center',
    });
    return {
      objects: [line, head],
      growTo: ({ x, y }) => {
        line.set({ x2: x, y2: y });
        const angle = (Math.atan2(y - from.y, x - from.x) * 180) / Math.PI + 90;
        head.set({ left: x, top: y, angle });
      },
    };
  },
};
