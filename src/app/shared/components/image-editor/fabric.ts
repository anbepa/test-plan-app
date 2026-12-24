import { FABRIC_CDN_URL, loadScript } from '@shared/utils/load-script';

/** Lo que el editor usa de fabric.js, que se descarga al abrirlo y no trae tipos. */
export interface FabricObject {
  type: string;
  width: number;
  height: number;
  selectable: boolean;
  evented: boolean;
  isEditing?: boolean;
  set(values: Record<string, unknown>): void;
  /** Recalcula dónde responde al clic después de cambiar de tamaño. */
  setCoords(): void;
}

export interface FabricText extends FabricObject {
  enterEditing(): void;
  selectAll(): void;
}

export interface FabricEvent<E extends Event = MouseEvent> {
  e: E;
  target?: FabricObject | null;
}

interface FabricEvents {
  'mouse:down': FabricEvent;
  'mouse:move': FabricEvent;
  'mouse:up': FabricEvent;
  'mouse:wheel': FabricEvent<WheelEvent>;
}

export interface Point {
  x: number;
  y: number;
}

export interface FabricCanvas {
  selection: boolean;
  isDrawingMode: boolean;
  defaultCursor: string;
  backgroundColor: string;
  backgroundImage: FabricObject | null;
  freeDrawingBrush: { color: string; width: number };
  on<K extends keyof FabricEvents>(event: K, handler: (event: FabricEvents[K]) => void): void;
  add(...objects: FabricObject[]): void;
  remove(...objects: FabricObject[]): void;
  forEachObject(callback: (object: FabricObject) => void): void;
  getActiveObject(): FabricObject | null;
  getActiveObjects(): FabricObject[];
  setActiveObject(object: FabricObject): void;
  discardActiveObject(): void;
  setBackgroundImage(image: FabricObject, callback: () => void): void;
  loadFromJSON(json: string, callback: () => void): void;
  toJSON(): { backgroundImage?: { src?: string } };
  toDataURL(options: { format: string; quality: number; multiplier: number }): string;
  getPointer(event: MouseEvent): Point;
  getZoom(): number;
  setZoom(zoom: number): void;
  zoomToPoint(point: Point, zoom: number): void;
  setWidth(width: number): void;
  setHeight(height: number): void;
  renderAll(): void;
  clear(): void;
  dispose(): void;
}

type ObjectConstructor<A extends unknown[], R = FabricObject> = new (...args: A) => R;

export interface FabricLibrary {
  Canvas: new (element: HTMLCanvasElement, options: Record<string, unknown>) => FabricCanvas;
  PencilBrush: new (canvas: FabricCanvas) => FabricCanvas['freeDrawingBrush'];
  IText: ObjectConstructor<[text: string, options: Record<string, unknown>], FabricText>;
  Rect: ObjectConstructor<[options: Record<string, unknown>]>;
  Circle: ObjectConstructor<[options: Record<string, unknown>]>;
  Triangle: ObjectConstructor<[options: Record<string, unknown>]>;
  Line: ObjectConstructor<[points: number[], options: Record<string, unknown>]>;
  Image: { fromURL(url: string, callback: (image: FabricObject) => void): void };
}

export async function loadFabric(): Promise<FabricLibrary> {
  await loadScript(FABRIC_CDN_URL);
  return (window as unknown as { fabric: FabricLibrary }).fabric;
}
