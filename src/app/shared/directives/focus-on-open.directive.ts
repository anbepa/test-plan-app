import { AfterViewInit, Directive, ElementRef, inject } from '@angular/core';

/** Lleva el foco a un campo que aparece porque el usuario acaba de pedir editarlo. */
@Directive({ selector: '[appFocusOnOpen]' })
export class FocusOnOpenDirective implements AfterViewInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  ngAfterViewInit(): void {
    this.host.focus();
  }
}
