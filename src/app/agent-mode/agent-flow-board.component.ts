import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, output } from '@angular/core';
import { Edge, Node, Vflow } from 'ngx-vflow';
import { AGENT_STEPS, AgentStepKey, AgentStepState, AgentStepStatus } from './agent-mode.model';

interface BoardNodeData {
  key: AgentStepKey;
  index: number;
  label: string;
  status: AgentStepStatus;
  summary: string;
  selected: boolean;
}

const NODE_H = 104;
const GAP_Y = 56;

interface BoardLayout { perRow: number; nodeW: number; gapX: number; height: number; width: number; }

const PAD = 20;

/** Escritorio: 4 nodos por fila. Celular: 2 por fila y más angostos, para no tener que mover el lienzo. */
function boardLayout(compact: boolean): BoardLayout {
  const perRow = compact ? 2 : 4;
  const rows = Math.ceil(AGENT_STEPS.length / perRow);
  return {
    perRow,
    nodeW: compact ? 138 : 200,
    gapX: compact ? 20 : 70,
    height: rows * NODE_H + (rows - 1) * GAP_Y + PAD * 2,
    width: perRow * (compact ? 138 : 200) + (perRow - 1) * (compact ? 20 : 70) + PAD * 2,
  };
}

function isCompactScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 720px)').matches;
}

const STATUS_LABEL: Record<AgentStepStatus, string> = {
  pending: 'Pendiente',
  running: 'En curso',
  done: 'Listo',
  failed: 'Error',
  skipped: 'Omitido',
  waiting: 'Esperando',
};

/**
 * Tablero estilo n8n del Modo agente (ngx-vflow, MIT). Solo se carga en la ruta
 * /agent: el resto de la app no descarga esta librería.
 */
@Component({
  selector: 'app-agent-flow-board',
  standalone: true,
  imports: [Vflow],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="board" [style.height.px]="layout.height" role="region" aria-label="Flujo del agente">
      <div class="canvas" [style.width.px]="layout.width" [style.height.px]="layout.height">
      <vflow [nodes]="nodes()" [edges]="edges()" [background]="{ type: 'dots', color: '#cbd5e1', gap: 18 }"
             [minZoom]="1" [maxZoom]="1" [view]="[layout.width, layout.height]">
        <ng-template let-ctx nodeHtml>
          <button type="button" class="node" [style.width.px]="layout.nodeW" [class]="'node status-' + ctx.node.data.status"
                  [class.is-selected]="ctx.node.data.selected"
                  (click)="stepSelected.emit(ctx.node.data.key)"
                  aria-haspopup="dialog" [attr.data-step]="ctx.node.data.key"
                  [attr.aria-label]="'Paso ' + ctx.node.data.index + ', ' + ctx.node.data.label + ': ' + statusLabel(ctx.node.data.status) + '. Abrir detalle'">
            <span class="node-head">
              <span class="node-index">{{ ctx.node.data.index }}</span>
              <span class="node-title">{{ ctx.node.data.label }}</span>
              <span class="node-dot" aria-hidden="true"></span>
            </span>
            <span class="node-status">{{ statusLabel(ctx.node.data.status) }}</span>
            @if (ctx.node.data.summary && ctx.node.data.status !== 'pending') {
              <span class="node-summary" [title]="ctx.node.data.summary">{{ ctx.node.data.summary }}</span>
            }
            <handle type="target" [position]="ctx.node.data.targetSide" />
            <handle type="source" [position]="ctx.node.data.sourceSide" />
          </button>
        </ng-template>
      </vflow>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; }
    .canvas { margin: 0 auto; }
    .board { max-height: 70vh; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background: #f8fafc; }
    .node { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 4px; height: ${NODE_H}px; overflow: hidden;
      padding: 10px 12px; border-radius: 10px; background: #fff; border: 1px solid #cbd5e1; box-shadow: 0 1px 3px rgba(15,23,42,.08);
      cursor: pointer; font: 500 13px/1.3 system-ui, sans-serif; color: #0f172a; border-left-width: 5px; }
    .node:hover { box-shadow: 0 2px 8px rgba(37,99,235,.25); border-color: #93c5fd; }
    .node:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    .node.is-selected { box-shadow: 0 0 0 2px #2563eb; }
    .node-head { display: flex; align-items: center; gap: 8px; }
    .node-index { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: #e2e8f0; font-size: 11px; }
    .node-title { flex: 1; font-weight: 600; }
    .node-dot { width: 10px; height: 10px; border-radius: 50%; background: #94a3b8; }
    .node-status { font-size: 11px; color: #475569; text-transform: uppercase; letter-spacing: .04em; }
    .node-summary { font-size: 12px; color: #334155; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .status-pending { border-left-color: #94a3b8; }
    .status-running { border-left-color: #2563eb; }
    .status-running .node-dot { background: #2563eb; animation: pulse 1s ease-in-out infinite; }
    .status-done { border-left-color: #16a34a; }
    .status-done .node-dot { background: #16a34a; }
    .status-failed { border-left-color: #dc2626; }
    .status-failed .node-dot { background: #dc2626; }
    .status-skipped { border-left-color: #a3a3a3; opacity: .8; }
    .status-waiting { border-left-color: #d97706; }
    .status-waiting .node-dot { background: #d97706; animation: pulse 1.4s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: .3; } }
    @media (prefers-reduced-motion: reduce) { .node-dot { animation: none !important; } }
  `],
})
export class AgentFlowBoardComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // Tablero FIJO: se cortan (en captura) los gestos que mueven o acercan el lienzo.
    // El clic sigue llegando a los nodos para seleccionar el paso.
    afterNextRender(() => {
      const stop = (e: Event) => e.stopPropagation();
      for (const type of ['wheel', 'mousedown', 'pointerdown', 'touchstart', 'dblclick']) {
        this.host.nativeElement.addEventListener(type, stop, { capture: true, passive: type !== 'wheel' ? true : false });
      }
    });
  }

  readonly steps = input.required<AgentStepState[]>();
  readonly selectedKey = input<AgentStepKey | null>(null);
  readonly stepSelected = output<AgentStepKey>();
  readonly layout = boardLayout(isCompactScreen());

  readonly nodes = computed<Node<BoardNodeData & { sourceSide: string; targetSide: string }>[]>(() => {
    const byKey = new Map(this.steps().map((s) => [s.key, s]));
    return AGENT_STEPS.map((def, i) => {
      const { perRow, nodeW, gapX } = this.layout;
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      // Serpentina: las filas impares van de derecha a izquierda.
      const x = PAD + (row % 2 === 0 ? col : perRow - 1 - col) * (nodeW + gapX);
      const y = PAD + row * (NODE_H + GAP_Y);
      const lastInRow = col === perRow - 1;
      const firstInRow = col === 0;
      const ltr = row % 2 === 0;
      const step = byKey.get(def.key);
      return {
        id: def.key,
        type: 'html-template' as const,
        point: { x, y },
        draggable: false,
        data: {
          key: def.key,
          index: i + 1,
          label: def.label,
          status: step?.status || 'pending',
          summary: step?.summary || '',
          selected: this.selectedKey() === def.key,
          targetSide: firstInRow && row > 0 ? 'top' : ltr ? 'left' : 'right',
          sourceSide: lastInRow ? 'bottom' : ltr ? 'right' : 'left',
        },
      };
    });
  });

  readonly edges = computed<Edge[]>(() => {
    const byKey = new Map(this.steps().map((s) => [s.key, s]));
    return AGENT_STEPS.slice(1).map((def, i) => {
      const source = AGENT_STEPS[i].key;
      const done = ['done', 'skipped'].includes(byKey.get(source)?.status || '');
      return {
        id: `${source}->${def.key}`,
        source,
        target: def.key,
        curve: 'smooth-step' as const,
        markers: { end: { type: 'arrow-closed' as const, color: done ? '#16a34a' : '#94a3b8' } },
      };
    });
  });

  statusLabel(status: AgentStepStatus): string {
    return STATUS_LABEL[status] || status;
  }
}
