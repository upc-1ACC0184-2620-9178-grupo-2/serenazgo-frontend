import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withFetch } from '@angular/common/http';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { crearGeo } from './core/geo';
import { DespachoStore } from './core/despacho.store';
import { PlanStore } from './core/plan.store';
import { routes } from './app.routes';

/** Prueba de integración: requiere el backend corriendo en http://127.0.0.1:8000 */
describe('Aplicativo de despacho (integración con el backend)', () => {
  const esperar = async (fx: { detectChanges(): void; nativeElement: HTMLElement }, css: string) => {
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 100));
      fx.detectChanges();
      if (fx.nativeElement.querySelector(css)) return;
    }
    throw new Error('No apareció ' + css + ' | alerta: ' + fx.nativeElement.querySelector('[role=alert]')?.textContent + ' | html: ' + fx.nativeElement.innerHTML.slice(0, 400));
  };

  it('muestra el despacho, selecciona, confirma y navega', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withFetch()), provideRouter(routes)] });
    const fx = TestBed.createComponent(App);
    const el: HTMLElement = fx.nativeElement;
    fx.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/despacho');
    await esperar(fx, '.auto-card');                                              // la asignación automática ya corrió
    for (let i = 0; i < 60 && el.querySelectorAll('.item').length >= 50; i++) { await new Promise((r) => setTimeout(r, 100)); fx.detectChanges(); }

    // asignación automática: se asignó solo, sin aceptar nada
    expect(el.querySelectorAll('.auto-li').length).toBeGreaterThan(20);
    expect(el.querySelectorAll('.item').length).toBe(50 - el.querySelectorAll('.auto-li').length);   // quedan solo los sin cobertura
    expect([...el.querySelectorAll('button')].some((b) => b.textContent?.includes('Confirmar'))).toBe(false);
    expect(el.querySelector('.auto-nota')?.textContent).toContain('automática');
    console.log('AUTO:', el.querySelectorAll('.auto-li').length, 'asignadas | quedan', el.querySelectorAll('.item').length);

    // modo manual: nuevo ciclo con la asignación automática apagada
    await TestBed.inject(DespachoStore).setAuto(false);
    ([...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Nuevo ciclo')) as HTMLElement).click();
    for (let i = 0; i < 60 && el.querySelectorAll('.item').length !== 50; i++) { await new Promise((r) => setTimeout(r, 100)); fx.detectChanges(); }

    expect(el.querySelectorAll('.item').length).toBe(50);
    expect(el.querySelectorAll('.base-card').length).toBe(3);
    expect(el.querySelectorAll('#mapa .leaflet-container').length).toBe(1);   // mapa real (Leaflet)
    expect(el.querySelectorAll('#mapa .ev').length).toBe(50);                   // un marcador por incidente
    expect(el.querySelector('.chip')?.textContent).toContain('1503');
    console.log('STATS:', el.querySelector('.stats')?.textContent?.replace(/\s+/g, ' '));

    // clic en una base → muestra cuántas unidades tiene a cargo
    (el.querySelector('#mapa .base-ico') as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 200)); fx.detectChanges();
    expect(el.querySelector('#mapa .leaflet-popup-content')?.textContent).toMatch(/\d+ serenazgos a cargo/);
    console.log('POPUP:', el.querySelector('#mapa .leaflet-popup-content')?.textContent);

    // nada puede salir de Ventanilla: red vial, bases e incidentes quedan dentro del contorno del distrito
    const st = TestBed.inject(DespachoStore);
    const geo = crearGeo(st.red()!);
    expect(geo.distrito!.length).toBeGreaterThan(100);
    expect(geo.dentro(-11.8636, -77.0746)).toBe(false);                            // centro de Puente Piedra
    expect(geo.dentro(-11.878, -77.127)).toBe(true);                               // Ciudad Satélite
    const puntos = [...st.red()!.nodos.map(([x, y]) => [x, y]), ...st.red()!.bases.map((b) => [b.x, b.y]),
      ...st.incidentes().map((i) => [i.x, i.y])];
    const mar = puntos.filter(([x, y]) => { const [la, lo] = geo.aLatLng(x, y); return !geo.dentro(la, lo); });
    expect(puntos.length).toBeGreaterThan(900);
    expect(mar.length).toBe(0);

    const antes = el.querySelector('.sel-inc .id')?.textContent;
    (el.querySelectorAll('.item')[3] as HTMLElement).click();
    fx.detectChanges();
    expect(el.querySelector('.sel-inc .id')?.textContent).not.toBe(antes);

    (el.querySelector('.btn.primario.ancho') as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 1500));
    fx.detectChanges();
    console.log('TOAST:', el.querySelector('.toast')?.textContent);
    expect(el.querySelector('.toast')?.textContent).toContain('confirmada');

    const router = TestBed.inject(Router);
    await router.navigateByUrl('/unidades');
    fx.detectChanges();
    expect(el.querySelectorAll('tbody tr').length).toBe(94);
    await router.navigateByUrl('/reportes');
    await new Promise((r) => setTimeout(r, 800));
    fx.detectChanges();
    expect(el.querySelectorAll('.kpi').length).toBe(4);
    expect(el.querySelector('h1')?.textContent).toBe('Reportes');
  }, 40000);
});

describe('Plan de turno (integración con el backend)', () => {
  const esperar = async (fx: { detectChanges(): void; nativeElement: HTMLElement }, css: string, ms = 12000) => {
    for (let i = 0; i < ms / 100; i++) {
      await new Promise((r) => setTimeout(r, 100));
      fx.detectChanges();
      if (fx.nativeElement.querySelector(css)) return;
    }
    throw new Error('No apareció ' + css + ' | ' + fx.nativeElement.querySelector('main')?.textContent?.slice(0, 200));
  };
  const pausa = async (fx: { detectChanges(): void }, ms = 1500) => { await new Promise((r) => setTimeout(r, ms)); fx.detectChanges(); };

  it('avanza el reloj, selecciona, cancela, redistribuye y compara estrategias', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withFetch()), provideRouter(routes)] });
    const fx = TestBed.createComponent(App);
    const el: HTMLElement = fx.nativeElement;
    fx.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/plan');
    await esperar(fx, '.plan-kpis');

    expect(el.querySelector('h1')?.textContent).toBe('Plan de turno');
    expect(el.querySelector('.reloj .eyebrow')?.textContent).toContain('8 horas');

    // por defecto el turno sigue la hora real de Lima y avanza solo
    const lima = new Date(Date.now() - 5 * 3600 * 1000);                          // UTC-5
    const minLima = lima.getUTCHours() * 60 + lima.getUTCMinutes();
    const txt = el.querySelector('.reloj .hora')?.textContent ?? '';
    expect(txt).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    const [hh, mm] = txt.split(':').map(Number);
    expect(Math.min(Math.abs(hh * 60 + mm - minLima), 1440 - Math.abs(hh * 60 + mm - minLima))).toBeLessThanOrEqual(2);
    expect(el.querySelector('.modo')?.textContent).toContain('EN VIVO');
    await new Promise((r) => setTimeout(r, 2200)); fx.detectChanges();
    expect(el.querySelector('.reloj .hora')?.textContent).not.toBe(txt);           // el reloj corre cada segundo
    expect(el.querySelector('.actividad')).toBeTruthy();
    expect(el.querySelector('.trafico')?.textContent).toContain('Tráfico');                    // tráfico por horarios
    expect(el.querySelector('.traf-chart')).toBeTruthy();                                       // curva del tráfico del turno
    expect(el.querySelector('app-plan-mapa-geo .leaflet-control-layers')?.textContent).toContain('Tráfico por horarios');
    expect(el.querySelectorAll('app-plan-mapa-geo .leaflet-overlay-pane path').length).toBeGreaterThan(2);   // capa de tráfico dibujada
    expect(el.querySelector('app-plan-mapa-geo .leaflet-control-layers')?.textContent).toContain('Salidas desde las bases');
    expect(TestBed.inject(PlanStore).vista()!.serenazgos.filter((s) => s.puesto).length).toBeGreaterThan(90);   // salieron a patrullar
    console.log('EN VIVO:', txt, '->', el.querySelector('.reloj .hora')?.textContent, '|', el.querySelector('.modo')?.textContent);

    // simulación manual para el resto de la prueba
    await TestBed.inject(PlanStore).nuevoEscenario(100, 300, 50, false, 40);
    await pausa(fx, 500);
    expect(el.querySelector('.modo')?.textContent).toContain('SIMULADO');
    expect(el.querySelectorAll('.agenda .item').length).toBeGreaterThan(10);
    expect(el.querySelectorAll('app-plan-mapa-geo .leaflet-container').length).toBe(1);
    expect(el.querySelectorAll('app-plan-mapa-geo .ev').length).toBeGreaterThan(50);                 // eventos
    expect(el.querySelectorAll('app-plan-mapa-geo path.leaflet-interactive').length).toBeGreaterThanOrEqual(100);   // 100 serenazgos (+ sus puestos)
    expect(el.querySelectorAll('app-plan-timeline .fila').length).toBeGreaterThan(5);
    (el.querySelector('app-plan-mapa-geo .base-ico') as HTMLElement).click();
    await pausa(fx, 300);
    expect(el.querySelector('app-plan-mapa-geo .leaflet-popup-content')?.textContent).toMatch(/\d+ serenazgos a cargo/);
    console.log('POPUP PLAN:', el.querySelector('app-plan-mapa-geo .leaflet-popup-content')?.textContent);
    const ps = TestBed.inject(PlanStore), g2 = crearGeo(TestBed.inject(DespachoStore).red()!);
    const enMar = [...ps.vista()!.eventos.map((e) => [e.x, e.y]), ...ps.vista()!.serenazgos.map((s) => [s.x, s.y])]
      .filter(([x, y]) => { const [la, lo] = g2.aLatLng(x, y); return !g2.dentro(la, lo); });
    expect(enMar.length).toBe(0);
    const hora0 = el.querySelector('.reloj .hora')?.textContent;

    const btn = (txt: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(txt)) as HTMLElement;
    btn('+60 min').click();
    await pausa(fx);
    expect(el.querySelector('.reloj .hora')?.textContent).not.toBe(hora0);
    console.log('HORA:', hora0, '->', el.querySelector('.reloj .hora')?.textContent, '| KPIS:', el.querySelector('.plan-kpis')?.textContent?.replace(/\s+/g, ' '));

    (el.querySelector('.agenda .item') as HTMLElement).click();
    await pausa(fx, 800);
    expect(el.querySelector('.detalle-ser h3')).toBeTruthy();

    const cancelar = [...el.querySelectorAll('tbody button')].find((b) => b.textContent?.includes('Cancelar y reasignar')) as HTMLElement;
    cancelar.click();
    await pausa(fx);
    console.log('TOAST:', el.querySelector('.toast')?.textContent);
    expect(el.querySelector('.toast')?.textContent).toContain('cancelado');

    btn('Redistribuir').click();
    await pausa(fx);
    expect(el.querySelector('.nota')?.textContent).toContain('Redistribución');

    btn('Comparar estrategias').click();
    await esperar(fx, '.sim', 20000);                    // compara 3 estrategias: tarda unos segundos
    expect(el.querySelector('.sim')?.textContent).toContain('concentrada');
  }, 60000);
});
