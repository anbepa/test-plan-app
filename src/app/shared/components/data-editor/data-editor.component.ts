import {
  Component,
  OnInit,
  ElementRef,
  AfterViewInit,
  OnDestroy,
  NgZone,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  inject,
  input,
  output,
  model,
  viewChild
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-data-editor',
  standalone: true,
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
export class DataEditorComponent implements OnInit, AfterViewInit, OnDestroy {
  private ngZone = inject(NgZone);
  private cdr = inject(ChangeDetectorRef);

  readonly data = input<unknown[][]>([]);
  readonly hasHeader = model<boolean>(true);
  readonly rowColors = input<string[]>();
  readonly save = output<{
    data: unknown[][];
    hasHeader: boolean;
    rowColors?: string[];
  }>();
  readonly cancelled = output<void>();

  readonly tableScrollContainer = viewChild<ElementRef<HTMLDivElement>>('tableScrollContainer');

  localData: unknown[][] = [];
  virtualRows: { data: unknown[]; index: number }[] = [];
  topSpacerHeight: number = 0;
  bottomSpacerHeight: number = 0;
  localRowColors: string[] = [];
  isLoading: boolean = true;
  private resizeObserver!: ResizeObserver;

  selectedColor: string = '#fef08a'; // Default yellow highlight
  readonly ROW_HEIGHT = 32;

  highlightColors = [
    { name: 'Ninguno', value: 'transparent' },
    { name: 'Amarillo', value: '#fef08a' },
    { name: 'Rojo', value: '#fee2e2' },
    { name: 'Verde', value: '#dcfce7' },
    { name: 'Azul', value: '#dbeafe' },
    { name: 'Gris', value: '#f1f5f9' },
  ];

  ngOnInit() {
    try {
      const data = this.data();
      if (data && Array.isArray(data)) {
        this.localData = JSON.parse(JSON.stringify(data));
      } else {
        this.localData = [
          ['', ''],
          ['', ''],
        ];
      }

      // Initialize or copy row colors
      const rowColors = this.rowColors();
      if (rowColors && rowColors.length === this.localData.length) {
        this.localRowColors = [...rowColors];
      } else {
        this.localRowColors = new Array(this.localData.length).fill('transparent');
      }

      this.updateVirtualRows();
    } catch (e) {
      logError('Error parsing data in DataEditor', e);
      this.localData = [
        ['', ''],
        ['', ''],
      ];
      this.localRowColors = ['transparent', 'transparent'];
      this.updateVirtualRows();
    } finally {
      this.isLoading = false;
    }
  }

  ngAfterViewInit() {
    this.ngZone.runOutsideAngular(() => {
      this.resizeObserver = new ResizeObserver(() => {
        this.ngZone.run(() => {
          this.updateVirtualRows();
          this.cdr.detectChanges();
        });
      });

      const tableScrollContainer = this.tableScrollContainer();
      if (tableScrollContainer) {
        this.resizeObserver.observe(tableScrollContainer.nativeElement);
      }
    });

    setTimeout(() => {
      this.updateVirtualRows();
      this.cdr.detectChanges();
    }, 500);
  }

  ngOnDestroy() {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
  }

  onTableScroll() {
    this.updateVirtualRows();
  }

  private updateVirtualRows() {
    const tableScrollContainer = this.tableScrollContainer();
    if (!tableScrollContainer) return;
    const container = tableScrollContainer.nativeElement;
    const scrollTop = container.scrollTop;
    const viewportHeight = container.clientHeight || 500; // Fallback to 500 if 0

    const startIndex = Math.max(0, Math.floor(scrollTop / this.ROW_HEIGHT) - 10);
    const visibleCount = Math.ceil(viewportHeight / this.ROW_HEIGHT) + 20;
    const endIndex = Math.min(this.localData.length, startIndex + visibleCount);

    const newVirtualRows = [];
    for (let i = startIndex; i < endIndex; i++) {
      newVirtualRows.push({ data: this.localData[i], index: i });
    }

    this.virtualRows = newVirtualRows;
    this.topSpacerHeight = startIndex * this.ROW_HEIGHT;
    this.bottomSpacerHeight = (this.localData.length - endIndex) * this.ROW_HEIGHT;
    this.cdr.markForCheck();
  }

  applyColorToRow(index: number) {
    this.localRowColors[index] = this.selectedColor;
    this.cdr.markForCheck();
  }

  onSave() {
    this.save.emit({
      data: this.localData,
      hasHeader: this.hasHeader(),
      rowColors: this.localRowColors,
    });
  }

  onCancel() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelled.emit();
  }

  trackByFn(index: number, _item: unknown) {
    return index;
  }

  isNumericColumn(colIndex: number): boolean {
    // Check data rows (skip header row 0 if hasHeader)
    const startRow = this.hasHeader() ? 1 : 0;
    const sampleRows = this.localData.slice(startRow, startRow + 10);
    if (sampleRows.length === 0) return false;
    return sampleRows.every((row) => {
      const val = (row[colIndex] ?? '').toString().trim();
      return val === '' || !isNaN(Number(val.replace(/[,.]/g, '')));
    });
  }
}
