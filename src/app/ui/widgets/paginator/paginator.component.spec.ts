import { TestBed } from '@angular/core/testing';
import { PaginatorComponent } from './paginator.component';

describe('PaginatorComponent', () => {
  it('marca la página actual, muestra "..." y avisa la página elegida', () => {
    const fixture = TestBed.createComponent(PaginatorComponent);
    fixture.componentRef.setInput('currentPage', 1);
    fixture.componentRef.setInput('totalPages', 9);
    fixture.componentRef.setInput('pages', [1, 2, -1, 9]);
    const chosen: number[] = [];
    fixture.componentInstance.pageChange.subscribe((page) => chosen.push(page));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const numbers = Array.from(root.querySelectorAll<HTMLButtonElement>('.pagination-number'));
    expect(numbers.map((button) => button.textContent?.trim())).toEqual(['1', '2', '9']);
    expect(numbers[0].classList.contains('active')).toBeTrue();
    expect(root.querySelector('.pagination-ellipsis')).not.toBeNull();
    expect(root.querySelector<HTMLButtonElement>('.pagination-prev')!.disabled).toBeTrue();

    numbers[2].click();
    expect(chosen).toEqual([9]);
  });
});
