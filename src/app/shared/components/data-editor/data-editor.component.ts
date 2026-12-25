import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  linkedSignal,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TableCellStyle, TableFormat } from '@domain/models/hu-data.model';
import { tableView } from '@shared/utils/table-view';

const ROW_HEIGHT = 32;
const NO_COLOR = 'transparent';
/** Alto que se supone mientras la tabla aún no está en pantalla. */
const DEFAULT_VIEWPORT_PX = 500;
/** Filas de más que se pintan arriba y abajo de lo visible. */
const EXTRA_ROWS = 10;

/** Editor de una tabla (CSV o Excel). Solo pinta las filas visibles: los archivos pueden ser muy largos. */
@Component({
  selector: 'app-data-editor',
  imports: [FormsModule],
  templateUrl: './data-editor.component.html',
  styleUrls: ['./data-editor.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        flex: 1;
        height: 100%;
        min-height: 0;
        width: 100%;
      }
    `,
  ],
})
export class DataEditorComponent {
  readonly data = input<unknown[][]>([]);
  readonly hasHeader = model<boolean>(true);
  readonly rowColors = input<string[]>();
  /** Formato del Excel del que viene la tabla. */
  readonly tableFormat = input<TableFormat>();
  readonly save = output<{ data: unknown[][]; hasHeader: boolean; rowColors?: string[] }>();
  readonly cancelled = output<void>();

  /** Copia que edita el usuario: la original no cambia hasta guardar. */
  private readonly rows = linkedSignal(() => JSON.parse(JSON.stringify(this.data())) as unknown[][]);
  protected readonly colors = linkedSignal(() => {
    const total = this.data().length;
    const colors = this.rowColors();
    return colors?.length === total ? [...colors] : Array.from({ length: total }, () => NO_COLOR);
  });

  protected readonly highlightColors = [
    { name: 'Ninguno', value: NO_COLOR },
    { name: 'Amarillo', value: '#fef08a' },
    { name: 'Rojo', value: '#fee2e2' },
    { name: 'Verde', value: '#dcfce7' },
    { name: 'Azul', value: '#dbeafe' },
    { name: 'Gris', value: '#f1f5f9' },
  ];
  protected readonly selectedColor = signal('#fef08a');

  // ── Filas visibles ──

  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly viewportHeight = signal(DEFAULT_VIEWPORT_PX);
  /** Primera fila que se pinta; cambia por filas completas para no repintar en cada píxel. */
  private readonly firstRow = signal(0);
  protected readonly topOffset = computed(() => this.firstRow() * ROW_HEIGHT);
  protected readonly totalHeight = computed(() => this.rows().length * ROW_HEIGHT);
  protected readonly visibleRows = computed(() => {
    const first = this.firstRow();
    const cellsOf = tableView({ tabularData: this.rows(), tableFormat: this.tableFormat() });
    const count = Math.ceil(this.viewportHeight() / ROW_HEIGHT) + EXTRA_ROWS * 2;
    return this.rows()
      .slice(first, first + count)
      .map((_, offset) => ({ cells: cellsOf(first + offset), index: first + offset }));
  });

  /** Columnas con solo números en las primeras filas: se alinean a la derecha. */
  private readonly numericColumns = computed(() => {
    const start = this.hasHeader() ? 1 : 0;
    const sample = this.rows().slice(start, start + 10);
    const columns = Math.max(0, ...sample.map((row) => row.length));
    return Array.from({ length: columns }, (_, column) =>
      sample.every((row) => {
        const value = (row[column] ?? '').toString().trim();
        return value === '' || !isNaN(Number(value.replace(/[,.]/g, '')));
      }),
    );
  });

  constructor() {
    effect((onCleanup) => {
      const { nativeElement } = this.viewport();
      const observer = new ResizeObserver(() =>
        this.viewportHeight.set(nativeElement.clientHeight || DEFAULT_VIEWPORT_PX),
      );
      observer.observe(nativeElement);
      onCleanup(() => observer.disconnect());
    });
  }

  protected onScroll(): void {
    const { scrollTop } = this.viewport().nativeElement;
    this.firstRow.set(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - EXTRA_ROWS));
  }

  protected isHeader(row: number): boolean {
    return this.hasHeader() && row === 0;
  }

  /** Lo que pintó el usuario se ve por encima del color que trae el Excel. */
  protected fillOf(row: number, { fill }: TableCellStyle): string | null {
    const painted = this.colors()[row] !== NO_COLOR;
    return painted || this.isHeader(row) ? null : (fill ?? null);
  }

  protected isNumeric(row: number, column: number): boolean {
    return !this.tableFormat() && !this.isHeader(row) && (this.numericColumns()[column] ?? true);
  }

  // ── Cambios ──

  protected setCell(row: number, column: number, value: string): void {
    this.rows.update((rows) => replaceAt(rows, row, replaceAt(rows[row], column, value)));
  }

  protected applyColorToRow(row: number): void {
    this.colors.update((colors) => replaceAt(colors, row, this.selectedColor()));
  }

  protected onSave(): void {
    this.save.emit({ data: this.rows(), hasHeader: this.hasHeader(), rowColors: this.colors() });
  }
}

function replaceAt<T>(items: T[], index: number, item: T): T[] {
  const copy = items.slice();
  copy[index] = item;
  return copy;
}
