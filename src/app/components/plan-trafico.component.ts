import { Component, computed, inject } from '@angular/core';
import { PlanStore } from '../core/plan.store';
import { colorTrafico } from './plan-mapa-geo.component';

/** Curva del tráfico durante el turno (avenidas y calles locales) con la hora actual marcada. */
@Component({
  selector: 'app-plan-trafico',
  template: `
  @if (g(); as G) {
    <svg [attr.viewBox]="'0 0 ' + G.W + ' ' + G.H" class="traf-chart" role="img"
         aria-label="Curva del tráfico durante el turno: avenidas y calles locales, con la hora actual marcada">
      @for (y of G.ejes; track y.v) {
        <line [attr.x1]="G.L" [attr.x2]="G.W - 8" [attr.y1]="y.y" [attr.y2]="y.y" stroke="#E3E8F3" stroke-width="1"/>
        <text x="4" [attr.y]="y.y + 4" font-size="11" fill="#56627F">×{{ y.v }}</text>
      }
      @for (h of G.horas; track h.x) {
        <text [attr.x]="h.x" [attr.y]="G.H - 6" text-anchor="middle" font-size="11" fill="#56627F">{{ h.t }}</text>
      }
      <path [attr.d]="G.local" fill="none" stroke="#F2A71B" stroke-width="2.5"/>
      <path [attr.d]="G.arterial" fill="none" stroke="#C62839" stroke-width="3"/>
      <line [attr.x1]="G.ahora" [attr.x2]="G.ahora" y1="8" [attr.y2]="G.H - 20" stroke="#17254B" stroke-width="2" stroke-dasharray="4 3"/>
      <circle [attr.cx]="G.ahora" [attr.cy]="G.yAv" r="5" [attr.fill]="G.colAv" stroke="#fff" stroke-width="2"/>
      <circle [attr.cx]="G.ahora" [attr.cy]="G.yLo" r="4" [attr.fill]="G.colLo" stroke="#fff" stroke-width="2"/>
    </svg>
    <p class="sub"><span class="sw" style="background:#C62839"></span> Avenidas ×{{ G.actAv }}
      <span class="sw" style="background:#F2A71B"></span> Calles locales ×{{ G.actLo }} · la línea punteada es la hora actual.</p>
  }`,
})
export class PlanTraficoComponent {
  store = inject(PlanStore);

  g = computed(() => {
    const v = this.store.vista();
    if (!v?.trafico_turno?.length) return null;
    const W = 620, H = 170, L = 36, dur = v.turno.duracion_min, T = 10, B = 24;
    const X = (m: number) => L + (m / dur) * (W - L - 10);
    const Y = (f: number) => T + (1 - (f - 1) / 1.3) * (H - T - B);        // escala de ×1,0 a ×2,3
    const escalon = (clave: 'arterial' | 'local') => v.trafico_turno.map((p, i, a) => {
      const sig = a[i + 1];
      return `${i === 0 ? 'M' : 'L'}${X(p.min)} ${Y(p[clave])}` + (sig ? `H${X(sig.min)}` : '');
    }).join('');
    const horas = v.trafico_turno.filter((p) => p.min % 60 === 0).map((p) => ({ x: X(p.min), t: p.hora }));
    const t = v.turno.trafico;
    return { W, H, L, arterial: escalon('arterial'), local: escalon('local'), horas,
      ejes: [1, 1.5, 2].map((f) => ({ v: String(f).replace('.', ','), y: Y(f) })),
      ahora: X(v.turno.ahora_min), yAv: Y(t.arterial), yLo: Y(t.local),
      colAv: colorTrafico(t.arterial), colLo: colorTrafico(t.local), actAv: t.arterial, actLo: t.local };
  });
}
