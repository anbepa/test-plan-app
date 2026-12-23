import { Component, Input } from '@angular/core';
import { HuDeliveryState } from '../state/hu-delivery.state';
import { UIHUData } from '../state/generator.types';

/** Previsualización de la HU generada: alcance, acciones y tabla de casos. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-generated-preview',
  standalone: true,
  imports: [],
  templateUrl: './generated-preview.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './generated-preview.component.scss'],
})
export class GeneratedPreviewComponent {
  @Input({ required: true }) vm!: HuDeliveryState;
  @Input({ required: true }) hu!: UIHUData;
}
