import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConversationListComponent } from './conversation-list.component';

describe('ConversationListComponent', () => {
  let fixture: ComponentFixture<ConversationListComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(ConversationListComponent);
    fixture.componentRef.setInput('conversations', [
      { id: 'a', title: 'Planes de la HU 81', updatedAt: '2026-12-18T10:00:00Z' },
      { id: 'b', title: 'Test Plan 5', updatedAt: '2026-12-17T10:00:00Z' },
    ]);
    fixture.componentRef.setInput('activeId', 'b');
    fixture.detectChanges();
    el = fixture.nativeElement;
  });

  it('muestra las conversaciones y marca la activa', () => {
    const items = el.querySelectorAll('.item');
    expect(items.length).toBe(2);
    expect(items[1].classList).toContain('active');
    expect(items[1].querySelector('.open')?.getAttribute('aria-current')).toBe('true');
  });

  it('emite selected y created', () => {
    const selected: string[] = [];
    let created = 0;
    fixture.componentInstance.selected.subscribe((id) => selected.push(id));
    fixture.componentInstance.created.subscribe(() => created++);
    (el.querySelector('.open') as HTMLButtonElement).click();
    (el.querySelector('.new-button') as HTMLButtonElement).click();
    expect(selected).toEqual(['a']);
    expect(created).toBe(1);
  });

  it('eliminar pide confirmación antes de emitir deleted', () => {
    const deleted: string[] = [];
    fixture.componentInstance.deleted.subscribe((id) => deleted.push(id));
    (el.querySelector('.delete') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(deleted).toEqual([]);
    expect(el.querySelector('[role="alertdialog"]')?.textContent).toContain('«Planes de la HU 81»');
    (el.querySelector('.danger') as HTMLButtonElement).click();
    expect(deleted).toEqual(['a']);
  });

  it('cancelar vuelve a la lista sin emitir deleted', () => {
    const deleted: string[] = [];
    fixture.componentInstance.deleted.subscribe((id) => deleted.push(id));
    (el.querySelector('.delete') as HTMLButtonElement).click();
    fixture.detectChanges();
    (el.querySelector('.cancel') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(deleted).toEqual([]);
    expect(el.querySelector('[role="alertdialog"]')).toBeNull();
    expect(el.querySelector('.delete svg')).not.toBeNull();
  });

  it('muestra el estado vacío y el error', () => {
    fixture.componentRef.setInput('conversations', []);
    fixture.componentRef.setInput('error', 'falló');
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('falló');
  });
});
