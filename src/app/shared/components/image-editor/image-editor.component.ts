import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DRAW, Drawing, Stroke, ToolName, brushStyle, textSize } from './drawing-tools';
import { FabricCanvas, FabricEvent, FabricLibrary, FabricObject, loadFabric } from './fabric';

const MIN_ZOOM = 0.01;
const MAX_ZOOM = 20;

/** Dibuja anotaciones sobre una evidencia; al guardar entrega la imagen y el estado para seguir editándola. */
@Component({
  selector: 'app-image-editor',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './image-editor.component.html',
  styleUrls: ['./image-editor.component.scss'],
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class ImageEditorComponent {
  readonly imageBase64 = input<string>('');
  /** Imagen sin anotaciones: a la que vuelve «Limpiar». */
  readonly clearBase64 = input<string>('');
  /** Anotaciones de la última vez que se guardó. */
  readonly editorStateJson = input<string>();
  readonly imageSaved = output<{ base64: string; stateJson: string }>();

  protected readonly presetColors = ['#FF0000', '#FFBE00', '#22c55e', '#3b82f6', '#000000', '#FFFFFF'];

  readonly tool = signal<ToolName>('pen');
  readonly color = signal('#FF0000');
  readonly width = signal(3);
  readonly zoom = signal(1);
  private readonly stroke = computed<Stroke>(() => ({ color: this.color(), width: this.width() }));

  private readonly container = viewChild.required<ElementRef<HTMLElement>>('canvasContainer');
  private readonly canvasElement = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly canvas = signal<FabricCanvas | null>(null);
  private fabric!: FabricLibrary;
  private drawing: Drawing | null = null;
  private isDestroyed = false;

  constructor() {
    afterNextRender(() => void this.start());
    effect(() => {
      const canvas = this.canvas();
      if (canvas) this.applyTool(canvas);
    });
    inject(DestroyRef).onDestroy(() => {
      this.isDestroyed = true;
      this.canvas()?.dispose();
    });
  }

  private async start(): Promise<void> {
    // fabric.js solo se descarga cuando se abre el editor.
    this.fabric = await loadFabric();
    if (this.isDestroyed) return;
    const canvas = new this.fabric.Canvas(this.canvasElement().nativeElement, {
      selection: false,
      preserveObjectStacking: true,
    });
    canvas.on('mouse:down', (event) => this.startDrawing(canvas, event));
    canvas.on('mouse:move', ({ e }) => {
      if (!this.drawing) return;
      this.drawing.growTo(canvas.getPointer(e));
      canvas.renderAll();
    });
    canvas.on('mouse:up', () => {
      this.drawing?.objects.forEach((object) => object.setCoords());
      this.drawing = null;
    });
    canvas.on('mouse:wheel', ({ e }) => {
      if (!canvas.backgroundImage) return;
      this.zoomAround(canvas, canvas.getZoom() * 0.999 ** e.deltaY, e);
      e.preventDefault();
      e.stopPropagation();
    });
    this.canvas.set(canvas);

    if (this.imageBase64()) {
      this.loadImage(canvas, this.imageBase64(), this.editorStateJson());
    } else {
      canvas.setWidth(800);
      canvas.setHeight(600);
      canvas.backgroundColor = '#ffffff';
      canvas.renderAll();
    }
  }

  private loadImage(canvas: FabricCanvas, base64: string, annotations?: string): void {
    this.fabric.Image.fromURL(base64, (image) => {
      canvas.setBackgroundImage(image, () => canvas.renderAll());
      this.zoomTo(canvas, this.fittingZoom(image));
      if (annotations) canvas.loadFromJSON(annotations, () => canvas.renderAll());
    });
  }

  /** La imagen completa a la vista: a lo ancho del editor y hasta el 60 % del alto de la pantalla. */
  private fittingZoom({ width, height }: FabricObject): number {
    const maxWidth = this.container().nativeElement.clientWidth || 800;
    const maxHeight = window.innerHeight * 0.6;
    if (width <= maxWidth && height <= maxHeight) return 1;
    return Math.min((maxWidth - 40) / width, maxHeight / height);
  }

  changeZoom(step: number): void {
    const canvas = this.canvas();
    if (canvas?.backgroundImage) this.zoomTo(canvas, this.zoom() + step);
  }

  /**
   * Acerca o aleja dejando quieto el punto bajo el cursor. Se mueve la barra de desplazamiento, no el
   * dibujo dentro del lienzo: si no, parte de la imagen quedaría por fuera y no se guardaría.
   */
  private zoomAround(canvas: FabricCanvas, value: number, { clientX, clientY }: WheelEvent): void {
    const element = this.canvasElement().nativeElement;
    const before = element.getBoundingClientRect();
    this.zoomTo(canvas, value);
    const after = element.getBoundingClientRect();
    const growth = after.width / before.width;
    this.container().nativeElement.scrollBy(
      after.left + (clientX - before.left) * growth - clientX,
      after.top + (clientY - before.top) * growth - clientY,
    );
  }

  private zoomTo(canvas: FabricCanvas, value: number): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
    this.zoom.set(zoom);
    canvas.setZoom(zoom);
    canvas.setWidth(canvas.backgroundImage!.width * zoom);
    canvas.setHeight(canvas.backgroundImage!.height * zoom);
    canvas.renderAll();
  }

  // ── Herramientas ──

  private applyTool(canvas: FabricCanvas): void {
    const tool = this.tool();
    canvas.isDrawingMode = tool === 'pen' || tool === 'highlighter';
    if (canvas.isDrawingMode) {
      canvas.freeDrawingBrush = Object.assign(new this.fabric.PencilBrush(canvas), brushStyle(tool, this.stroke()));
    }
    // Solo «Editar / Borrar» permite seleccionar lo dibujado; con «Texto» se puede seguir escribiendo.
    const isEditing = tool === 'eraser';
    canvas.selection = isEditing;
    canvas.defaultCursor = isEditing ? 'default' : 'crosshair';
    canvas.forEachObject((object) => {
      if (tool === 'text' && object.type === 'i-text') return;
      object.selectable = isEditing;
      object.evented = isEditing;
    });
  }

  private startDrawing(canvas: FabricCanvas, { e, target }: FabricEvent): void {
    const tool = this.tool();
    const draw = DRAW[tool];
    if (!draw && tool !== 'text') return;
    canvas.discardActiveObject();
    const from = canvas.getPointer(e);
    if (draw) {
      this.drawing = draw(this.fabric, from, this.stroke());
      canvas.add(...this.drawing.objects);
    } else if (target?.type !== 'i-text') {
      this.addText(canvas, from);
    }
  }

  private addText(canvas: FabricCanvas, { x, y }: { x: number; y: number }): void {
    const text = new this.fabric.IText('Texto', {
      left: x,
      top: y,
      fill: this.color(),
      fontSize: textSize(this.stroke()),
      fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
    });
    canvas.add(text);
    canvas.setActiveObject(text);
    text.enterEditing();
    text.selectAll();
  }

  setColor(color: string): void {
    this.color.set(color);
    this.restyleSelection((isText) => (isText ? { fill: color } : { stroke: color }));
  }

  /** Al soltar el control de grosor. */
  applyWidth(): void {
    const stroke = this.stroke();
    this.restyleSelection((isText) => (isText ? { fontSize: textSize(stroke) } : { strokeWidth: stroke.width }));
  }

  private restyleSelection(styleFor: (isText: boolean) => Record<string, unknown>): void {
    const canvas = this.canvas();
    if (!canvas || this.tool() !== 'eraser') return;
    canvas.getActiveObjects().forEach((object) => object.set(styleFor(object.type === 'i-text')));
    canvas.renderAll();
  }

  /** Suprimir borra lo seleccionado, salvo mientras se escribe en un texto. */
  onKeydown({ key }: KeyboardEvent): void {
    const canvas = this.canvas();
    if (!canvas || this.tool() !== 'eraser' || !['Delete', 'Backspace'].includes(key)) return;
    if (canvas.getActiveObject()?.isEditing) return;
    canvas.remove(...canvas.getActiveObjects());
    canvas.discardActiveObject();
    canvas.renderAll();
  }

  // ── Acciones ──

  clear(): void {
    const canvas = this.canvas();
    if (!canvas) return;
    canvas.clear();
    const original = backgroundIn(this.editorStateJson()) || this.clearBase64() || this.imageBase64();
    if (original) this.loadImage(canvas, original);
    else canvas.backgroundColor = '#ffffff';
  }

  async save(): Promise<void> {
    const canvas = this.canvas();
    if (!canvas) return;
    const base64 = this.exportPng(canvas);
    const state = canvas.toJSON();
    // El estado guarda la imagen original de fondo para poder seguir editando.
    // Se recomprime a WebP: en PNG/base64 el .meta.json pesaba más que la imagen.
    if (state.backgroundImage?.src) state.backgroundImage.src = await toWebp(state.backgroundImage.src);
    this.imageSaved.emit({ base64, stateJson: JSON.stringify(state) });
  }

  download(): void {
    const canvas = this.canvas();
    if (!canvas) return;
    const link = document.createElement('a');
    link.href = this.exportPng(canvas);
    link.download = `evidencia_${Date.now()}.png`;
    link.click();
  }

  /** La imagen completa y a su tamaño real, sin importar cuánto se haya acercado. */
  private exportPng(canvas: FabricCanvas): string {
    canvas.discardActiveObject();
    const zoom = this.zoom();
    if (canvas.backgroundImage) this.zoomTo(canvas, 1);
    const png = canvas.toDataURL({ format: 'png', quality: 1, multiplier: 1 });
    if (canvas.backgroundImage) this.zoomTo(canvas, zoom);
    return png;
  }
}

/** Imagen original dentro del estado guardado: la evidencia que se descarga ya trae las anotaciones encima. */
export function backgroundIn(stateJson?: string): string | undefined {
  if (!stateJson) return undefined;
  try {
    return (JSON.parse(stateJson) as { backgroundImage?: { src?: string } }).backgroundImage?.src;
  } catch {
    return undefined;
  }
}

/** Recomprime una imagen a WebP; si no pesa menos o no se puede, la deja igual. */
async function toWebp(src: string): Promise<string> {
  if (!src.startsWith('data:image/') || src.startsWith('data:image/webp')) return src;
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    const webp = canvas.toDataURL('image/webp', 0.9);
    return webp.startsWith('data:image/webp') && webp.length < src.length ? webp : src;
  } catch {
    return src;
  }
}
