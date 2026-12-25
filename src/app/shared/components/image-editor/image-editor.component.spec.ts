import { TestBed } from '@angular/core/testing';
import { backgroundIn, ImageEditorComponent } from './image-editor.component';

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

describe('ImageEditorComponent', () => {
  const saved = (window as unknown as { fabric?: unknown }).fabric;
  afterEach(() => ((window as unknown as { fabric?: unknown }).fabric = saved));

  it('acercar con la rueda no cambia lo que se guarda: la imagen completa, a su tamaño', async () => {
    let zoom = 1;
    let width = 0;
    const handlers: Record<string, (event: unknown) => void> = {};
    const image = { width: 400, height: 200 };
    const canvas = {
      backgroundImage: null as unknown,
      freeDrawingBrush: {},
      on: (name: string, handler: (event: unknown) => void) => (handlers[name] = handler),
      getZoom: () => zoom,
      setZoom: (value: number) => (zoom = value),
      setWidth: (value: number) => (width = value),
      setBackgroundImage: (background: unknown, done: () => void) => {
        canvas.backgroundImage = background;
        done();
      },
      toJSON: () => ({}),
      toDataURL: ({ multiplier }: { multiplier: number }) => `${width * multiplier}px a ${zoom}`,
    };
    const ignore = [
      'setHeight',
      'renderAll',
      'forEachObject',
      'discardActiveObject',
      'clear',
      'dispose',
      'loadFromJSON',
    ];
    ignore.forEach((method) => Object.assign(canvas, { [method]: () => undefined }));
    (window as unknown as { fabric: unknown }).fabric = {
      Canvas: function () {
        return canvas;
      },
      PencilBrush: function () {
        return {};
      },
      Image: { fromURL: (_: string, done: (object: unknown) => void) => done(image) },
    };
    // fabric.js se descarga de internet: aquí se da por descargado.
    const append = document.head.appendChild.bind(document.head);
    spyOn(document.head, 'appendChild').and.callFake(<T extends Node>(node: T): T => {
      if (!(node instanceof HTMLScriptElement)) return append(node);
      setTimeout(() => node.onload!(new Event('load')));
      return node;
    });
    const fixture = TestBed.createComponent(ImageEditorComponent);
    fixture.componentRef.setInput('imageBase64', 'data:image/png;base64,AA');
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(canvas.backgroundImage).toBe(image);
    const wheel = new WheelEvent('wheel', { deltaY: -500, cancelable: true });
    handlers['mouse:wheel']({ e: wheel });
    expect(zoom).toBeGreaterThan(1.5);
    const ampliado = zoom;
    const onSave = jasmine.createSpy('imageSaved');
    fixture.componentInstance.imageSaved.subscribe(onSave);
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-testid="image-btn-save"]')!.click();
    expect(onSave.calls.mostRecent().args[0].base64).toBe('400px a 1');
    // Y sigue viéndose tan cerca como estaba.
    expect(zoom).toBe(ampliado);
  });
});
