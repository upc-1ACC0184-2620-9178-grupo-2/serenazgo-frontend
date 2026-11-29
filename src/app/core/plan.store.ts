import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';
import { DespachoStore } from './despacho.store';
import {
  Cambio, Comparacion, PlanEvento, PlanSerenazgo, PlanTarea, PlanVista, Prioridad, Redistribucion, ResultadoSi,
} from './models';
import { ToastService } from './toast.service';

const PRIORIDAD_TXT = { A: 'Alta', M: 'Media', B: 'Baja' } as const;

export interface SimulacionPendiente { tipo: 'cancelar_evento' | 'baja_serenazgo'; evento_id?: number; serenazgo_id?: number }

/** Estado de la pantalla "Plan de turno" (signals). */
@Injectable({ providedIn: 'root' })
export class PlanStore {
  private api = inject(ApiService);
  readonly base = inject(DespachoStore);
  readonly toast = inject(ToastService);

  readonly vista = signal<PlanVista | null>(null);
  readonly cargando = signal(false);
  readonly sel = signal<number | null>(null);               // serenazgo seleccionado
  readonly selEvento = signal<number | null>(null);
  readonly ruta = signal<number[][]>([]);                   // recorrido por calles del serenazgo seleccionado
  readonly redistribucion = signal<Redistribucion | null>(null);
  readonly simulacion = signal<{ r: ResultadoSi; aplicar: SimulacionPendiente } | null>(null);
  readonly comparacion = signal<Record<string, Comparacion> | null>(null);
  readonly cambios = signal<{ titulo: string; lista: Cambio[] } | null>(null);
  readonly modoAgregar = signal(false);
  readonly prioridadNueva = signal<Prioridad>('A');
  readonly filtro = signal<string>('todos');
  readonly mostrarTodos = signal(false);
  readonly error = signal<string | null>(null);
  readonly ahoraMin = signal(0);                            // minuto de turno actual (con fracción, avanza cada segundo)
  readonly horaViva = signal('');                           // HH:MM:SS que avanza cada segundo

  private t0 = Date.now();                                  // cuándo llegó la última vista
  private vistos = new Map<number, string>();               // evento → último estado visto
  private cargaInicial = true;
  private ocupado = false;
  private reloj?: ReturnType<typeof setInterval>;
  private sondeo?: ReturnType<typeof setInterval>;

  readonly eventosPorId = computed(() => new Map((this.vista()?.eventos ?? []).map((e) => [e.id, e])));
  readonly serenazgosPorId = computed(() => new Map((this.vista()?.serenazgos ?? []).map((s) => [s.id, s])));
  readonly serenazgoSel = computed<PlanSerenazgo | null>(() => this.serenazgosPorId().get(this.sel() ?? -1) ?? null);
  readonly eventoSel = computed<PlanEvento | null>(() => this.eventosPorId().get(this.selEvento() ?? -1) ?? null);
  readonly agenda = computed(() => [...(this.vista()?.serenazgos ?? [])].sort((a, b) =>
    b.eventos.length - a.eventos.length || a.id - b.id));
  readonly eventosFiltrados = computed(() => {
    const f = this.filtro();
    return (this.vista()?.eventos ?? []).filter((e) => f === 'todos' || e.estado === f);
  });


  // ---- historial: qué es cada evento y cuánto lleva / tardó ----
  private pad(n: number): string { return String(n).padStart(2, '0'); }
  /** Duración legible. En vivo muestra segundos para que se vea correr el contador. */
  durar(min: number, vivo = false): string {
    const s = Math.max(0, Math.round(min * 60)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), seg = s % 60;
    if (h) return `${h} h ${this.pad(m)} min`;
    return vivo ? `${m} min ${this.pad(seg)} s` : `${Math.round(min)} min`;
  }
  tareaDe(e: PlanEvento): PlanTarea | undefined {
    const s = e.serenazgo_id != null ? this.serenazgosPorId().get(e.serenazgo_id) : undefined;
    return s?.tareas.find((t) => t.tipo === 'evento' && t.evento_id === e.id);
  }
  /** Texto de tiempo según el estado del evento (usa el reloj vivo). */
  tiempoEvento(e: PlanEvento): { texto: string; atrasado: boolean } {
    const ahora = this.ahoraMin(), t = this.tareaDe(e);
    switch (e.estado) {
      case 'atendido':
        return { texto: `Llegó a los ${e.respuesta ?? '—'} min · atención ${e.duracion_min} min`, atrasado: (e.retraso ?? 0) > 0 };
      case 'atendiendo': {
        const lleva = ahora - (e.inicio ?? ahora);
        return { texto: `Atendiendo ${this.durar(lleva, true)} de ${e.duracion_min} min`, atrasado: lleva > e.duracion_min };
      }
      case 'en_camino': {
        const lleva = ahora - (t?.salida ?? ahora), falta = (t?.llegada ?? ahora) - ahora;
        return { texto: `En camino ${this.durar(lleva, true)} · llega en ${this.durar(Math.max(0, falta), true)}`, atrasado: (e.retraso ?? 0) > 0 };
      }
      case 'asignado': {
        if (e.reportado_min > ahora) return { texto: `Agendado ${this.hora(e.reportado_min)} · faltan ${this.durar(e.reportado_min - ahora)}`, atrasado: false };
        return { texto: `Esperando salida ${this.durar(ahora - e.reportado_min, true)}`, atrasado: ahora - e.reportado_min > e.plazo_min };
      }
      case 'sin_cobertura':
        return { texto: `Sin unidad · lleva ${this.durar(Math.max(0, ahora - e.reportado_min), true)}`, atrasado: true };
      default:
        return { texto: 'Cancelado', atrasado: false };
    }
  }
  /** Historial: lo más reciente primero, con filtro de estado reutilizado. */
  readonly historial = computed(() => [...this.eventosFiltrados()].sort((a, b) => b.reportado_min - a.reportado_min));

  hora(minutos: number): string {
    const v = this.vista();
    if (!v) return '';
    const total = Math.round(+v.turno.inicio.slice(11, 13) * 60 + +v.turno.inicio.slice(14, 16) + minutos);
    const h = Math.floor(total / 60) % 24, m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  etiqueta(sid: number | null): string {
    return sid == null ? 'sin unidad' : (this.serenazgosPorId().get(sid)?.etiqueta ?? `#${sid}`);
  }

  private msg(e: unknown): string {
    const err = e as { error?: { detail?: unknown }; message?: string; status?: number };
    if (err?.status === 0) return 'No hay conexión con el backend.';
    const d = err?.error?.detail;
    return typeof d === 'string' ? d : (err?.message ?? 'Error inesperado.');
  }
  private async tarea(fn: () => Promise<void>): Promise<void> {
    this.cargando.set(true);
    try { await fn(); this.error.set(null); }
    catch (e) { this.error.set(this.msg(e)); this.toast.mostrar(this.msg(e), true); }
    finally { this.cargando.set(false); }
  }

  async cargar(): Promise<void> {
    await this.tarea(async () => {
      if (!this.base.red()) await this.base.cargarRed();
      await this.refrescar();
    });
  }
  async refrescar(): Promise<void> {
    this.aplicar(await firstValueFrom(this.api.plan()), false);
    const s = this.sel();
    if (s != null && this.serenazgosPorId().has(s)) await this.cargarRuta(s); else this.ruta.set([]);
  }
  /** Guarda la vista y, si llegaron eventos o cancelaciones nuevas, avisa (solo en el sondeo automático). */
  private aplicar(v: PlanVista, avisar: boolean): void {
    if (avisar && !this.cargaInicial) {
      const nuevos = v.eventos.filter((e) => !this.vistos.has(e.id) && !e.programado);
      const cancelados = v.eventos.filter((e) => e.estado === 'cancelado' && this.vistos.has(e.id) && this.vistos.get(e.id) !== 'cancelado');
      const etq = (id: number | null) => (id == null ? 'sin unidad' : (v.serenazgos.find((s) => s.id === id)?.etiqueta ?? `#${id}`));
      if (nuevos.length === 1) {
        const e = nuevos[0];
        this.toast.mostrar(`Nuevo: #${e.id} ${e.tipologia} (${PRIORIDAD_TXT[e.prioridad]}) → ${etq(e.serenazgo_id)}`, e.estado === 'sin_cobertura');
      } else if (nuevos.length > 1) {
        const altas = nuevos.filter((e) => e.prioridad === 'A').length;
        this.toast.mostrar(`${nuevos.length} eventos nuevos (${altas} de prioridad alta)`);
      } else if (cancelados.length) {
        this.toast.mostrar(`Evento ${cancelados[0].id} cancelado y reasignado`);
      }
    }
    v.eventos.forEach((e) => this.vistos.set(e.id, e.estado));
    this.cargaInicial = false;
    this.t0 = Date.now();
    this.vista.set(v);
    this.tick();
  }

  // ---- reloj y sondeo en vivo ----
  iniciarVivo(): void {
    this.detenerVivo();
    this.reloj = setInterval(() => this.tick(), 1000);
    this.sondeo = setInterval(() => this.sondear(), 4000);
  }
  detenerVivo(): void {
    clearInterval(this.reloj); clearInterval(this.sondeo);
    this.reloj = this.sondeo = undefined;
  }
  private tick(): void {
    const v = this.vista();
    if (!v) return;
    const extra = v.turno.tiempo_real ? (Date.now() - this.t0) / 60000 * v.turno.velocidad : 0;
    const base = +v.turno.inicio.slice(11, 13) * 3600 + +v.turno.inicio.slice(14, 16) * 60;
    this.ahoraMin.set(v.turno.ahora_min + extra);
    const tot = Math.floor(base + (v.turno.ahora_min + extra) * 60);
    const f = (n: number) => String(n).padStart(2, '0');
    this.horaViva.set(`${f(Math.floor(tot / 3600) % 24)}:${f(Math.floor(tot % 3600 / 60))}:${f(tot % 60)}`);
  }
  /** En tiempo real pide el plan cada pocos segundos: llegan los eventos nuevos y se reasigna solo. */
  private async sondear(): Promise<void> {
    const v = this.vista();
    if (!v?.turno.tiempo_real || this.ocupado || this.cargando()) return;
    this.ocupado = true;
    try {
      this.aplicar(await firstValueFrom(this.api.plan()), true);
      const s = this.sel();
      if (s != null && this.serenazgosPorId().has(s)) await this.cargarRuta(s);
      this.error.set(null);
    } catch (e) { this.error.set(this.msg(e)); }
    finally { this.ocupado = false; }
  }

  private async cargarRuta(sid: number): Promise<void> {
    this.ruta.set((await firstValueFrom(this.api.planRuta(sid))).ruta);
  }
  private mostrarCambios(titulo: string, lista: Cambio[]): void {
    this.cambios.set({ titulo, lista });
    this.toast.mostrar(`${titulo} · reasignados: ${lista.length}`);
  }

  seleccionarSerenazgo(id: number | null): void {
    this.sel.set(id);
    if (id == null) { this.ruta.set([]); return; }
    this.tarea(() => this.cargarRuta(id));
  }
  seleccionarEvento(id: number | null): void { this.selEvento.set(id); }

  nuevoEscenario(n_serenazgos: number, n_eventos: number, pct: number, tiempoReal = true, eventosPorHora = 40): Promise<void> {
    return this.tarea(async () => {
      this.cargaInicial = true; this.vistos.clear();
      this.aplicar(await firstValueFrom(this.api.planEscenario({
        n_serenazgos, n_eventos, tiempo_real: tiempoReal, eventos_por_hora: eventosPorHora,
        ...(tiempoReal ? {} : { pct_programados: pct / 100 }), semilla: Math.floor(Math.random() * 1000) })), false);
      this.sel.set(null); this.ruta.set([]); this.simulacion.set(null); this.comparacion.set(null);
      this.redistribucion.set(null); this.cambios.set(null);
      this.toast.mostrar('Nuevo escenario generado.');
    });
  }
  cambiarVelocidad(velocidad: number): Promise<void> {
    return this.tarea(async () => {
      await firstValueFrom(this.api.planVelocidad(velocidad));
      await this.refrescar();
      this.toast.mostrar(velocidad === 1 ? 'Reloj en hora real.' : `Demo acelerada ×${velocidad}.`);
    });
  }
  avanzar(minutos: number): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planReloj(minutos));
      await this.refrescar();
      this.mostrarCambios(`Reloj ${r.hora}`, r.reasignados);
    });
  }
  cancelarEvento(id: number): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planCancelar(id));
      this.simulacion.set(null);
      await this.refrescar();
      this.mostrarCambios(`Evento ${id} cancelado`, r.reasignados);
    });
  }
  bajaSerenazgo(id: number): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planBaja(id));
      this.simulacion.set(null);
      await this.refrescar();
      this.mostrarCambios(`${this.etiqueta(id)} fuera de servicio`, r.reasignados);
    });
  }
  optimizar(): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planOptimizar());
      await this.refrescar();
      this.mostrarCambios(`Optimización (${r.mejoras} mejoras)`, r.reasignados);
    });
  }
  cambiarEstrategia(nombre: string): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planEstrategia(nombre));
      await this.refrescar();
      this.mostrarCambios(`Estrategia ${nombre}`, r.reasignados);
    });
  }
  redistribuir(): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planRedistribuir());
      this.redistribucion.set(r);
      await this.refrescar();
      this.toast.mostrar(`Redistribuidos ${r.movimientos.length} de ${r.libres} serenazgos libres.`);
    });
  }
  simular(a: SimulacionPendiente): Promise<void> {
    return this.tarea(async () => {
      this.simulacion.set({ r: await firstValueFrom(this.api.planQueSi(a)), aplicar: a });
    });
  }
  aplicarSimulacion(): Promise<void> {
    const s = this.simulacion();
    if (!s) return Promise.resolve();
    return s.aplicar.tipo === 'cancelar_evento' ? this.cancelarEvento(s.aplicar.evento_id!) : this.bajaSerenazgo(s.aplicar.serenazgo_id!);
  }
  comparar(): Promise<void> {
    return this.tarea(async () => { this.comparacion.set(await firstValueFrom(this.api.planComparar())); });
  }
  agregarEvento(x: number, y: number): Promise<void> {
    return this.tarea(async () => {
      const r = await firstValueFrom(this.api.planEvento({
        tipologia: 'Robo en vía pública', direccion: 'Reportado desde el mapa',
        prioridad: this.prioridadNueva(), x: +x.toFixed(3), y: +y.toFixed(3) }));
      this.modoAgregar.set(false);
      await this.refrescar();
      this.selEvento.set(r.evento_id);
      this.toast.mostrar(r.serenazgo_id ? `Evento ${r.evento_id} → ${this.etiqueta(r.serenazgo_id)}` : `Evento ${r.evento_id} sin cobertura`, !r.serenazgo_id);
    });
  }
}
