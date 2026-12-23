import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * Controles de paginación: anterior, números y siguiente. En `pages`, `-1` es un "..." (como lo
 * calcula `getPageNumbers()` en las pantallas). El texto "Mostrando X de Y" queda en la pantalla.
 */
@Component({
  selector: 'app-paginator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pagination-controls">
      <button data-testid="paginator-btn-prev" class="pagination-button pagination-prev" [disabled]="currentPage() === 1" (click)="previous.emit()">
        ‹ Anterior
      </button>
      <div class="pagination-numbers">
        @for (page of pages(); track page) {
          @if (page > 0) {
            <button data-testid="paginator-btn-page" class="pagination-number" [class.active]="page === currentPage()" (click)="pageChange.emit(page)">
              {{ page }}
            </button>
          }
          @if (page === -1) {
            <span class="pagination-ellipsis">...</span>
          }
        }
      </div>
      <button data-testid="paginator-btn-next" class="pagination-button pagination-next" [disabled]="currentPage() === totalPages()" (click)="next.emit()">
        Siguiente ›
      </button>
    </div>
  `,
  styleUrl: './paginator.component.scss',
})
export class PaginatorComponent {
  readonly currentPage = input.required<number>();
  readonly totalPages = input.required<number>();
  readonly pages = input.required<number[]>();
  readonly previous = output<void>();
  readonly next = output<void>();
  readonly pageChange = output<number>();
}
