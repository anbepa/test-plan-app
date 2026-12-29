// src/app/services/ai/ai-providers.service.ts
import { Injectable } from '@angular/core';
import { BehaviorSubject, distinctUntilChanged, map } from 'rxjs';
import { logWarning } from '@shared/utils/log-error';

/**
 * Interface para proveedores de IA
 */
export interface AiProvider {
  id: string;
  name: string;
  displayName: string;
  endpointUrl: string;
  defaultModel: string | null;
  isActive: boolean;
  hasApiKey: boolean;
  metadata?: Record<string, unknown>;
}

const SYNC_LIMIT_MS = 8_000;

/**
 * Servicio simplificado para gestionar proveedores de IA
 * Usa localStorage para persistir la configuración
 */
@Injectable({
  providedIn: 'root',
})
export class AiProvidersService {
  private readonly STORAGE_KEY = 'active_ai_provider';

  // Proveedores disponibles (hardcoded)
  private readonly availableProviders: AiProvider[] = [
    {
      id: 'gemini',
      name: 'gemini',
      displayName: 'Google Gemini',
      endpointUrl: 'https://generativelanguage.googleapis.com/v1/models/',
      defaultModel: 'gemini-2.5-flash-lite',
      isActive: false, // Desactivado (alcanzó cuota)
      hasApiKey: true,
      metadata: { tier: 'free', rateLimit: '20/day' },
    },
    {
      id: 'github-models',
      name: 'github-models',
      displayName: 'GitHub Models (Copilot)',
      endpointUrl: 'https://api.githubcopilot.com/chat/completions',
      defaultModel: 'gpt-4o',
      isActive: false, // Opcional: se activa desde Configuración → Conexión
      hasApiKey: false, // El PAT/OAuth se gestiona en el backend, no aquí
      metadata: { tier: 'copilot', requiresBackendProxy: true, fallbackTo: 'deepseek' },
    },
    {
      id: 'deepseek',
      name: 'deepseek',
      displayName: 'DeepSeek',
      endpointUrl: 'https://api.deepseek.com/chat/completions',
      defaultModel: 'deepseek-flash',
      isActive: true, // ACTIVO POR DEFECTO (y fallback global)
      hasApiKey: true,
      metadata: { tier: 'paid', rateLimit: 'varies' },
    },
  ];

  // Estado reactivo de proveedores
  private providersSubject = new BehaviorSubject<AiProvider[]>(this.availableProviders);
  /** Avisa cuando cambia el proveedor activo (al ingresar o en Configuración). */
  readonly activeProviderId$ = this.providersSubject.pipe(
    map((providers) => providers.find((p) => p.isActive)?.id ?? 'deepseek'),
    distinctUntilChanged(),
  );

  constructor() {
    // Cargar proveedor activo desde localStorage
    this.loadActiveProviderFromStorage();
  }

  /**
   * Cargar el proveedor activo desde localStorage
   */
  private loadActiveProviderFromStorage(): void {
    const savedProviderId = localStorage.getItem(this.STORAGE_KEY);

    if (savedProviderId) {
      this.setActiveProvider(savedProviderId);
    }
  }

  /** Consulta en curso del proveedor guardado en la cuenta. */
  private syncing: Promise<unknown> = Promise.resolve();

  /** Registra la consulta del proveedor guardado, para que nadie llame a la IA con el equivocado. */
  syncWith(task: Promise<unknown>): void {
    this.syncing = task.catch(() => undefined);
  }

  /**
   * Espera a saber qué proveedor eligió el usuario. En un navegador nuevo, lo que se preguntaba en los primeros
   * segundos salía por DeepSeek aunque tuviera Copilot. Si la consulta tarda, sigue con el que haya.
   */
  async ready(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, SYNC_LIMIT_MS)));
    await Promise.race([this.syncing, limit]);
    clearTimeout(timer);
  }

  /**
   * Activar un proveedor específico
   */
  setActiveProvider(providerId: string): void {
    const providers = this.availableProviders.map((p) => ({
      ...p,
      isActive: p.id === providerId,
    }));

    this.providersSubject.next(providers);

    // Guardar en localStorage
    localStorage.setItem(this.STORAGE_KEY, providerId);
  }

  /**
   * Obtener el proveedor activo actual
   */
  getActiveProvider(): AiProvider | null {
    const providers = this.providersSubject.getValue();
    const activeProvider = providers.find((p) => p.isActive);

    if (!activeProvider) {
      logWarning('[AI Providers] No hay proveedor activo, usando DeepSeek por defecto');
      return providers.find((p) => p.id === 'deepseek') || null;
    }

    return activeProvider;
  }

  /**
   * Obtener ID del proveedor activo
   */
  getActiveProviderId(): string {
    return this.getActiveProvider()?.id || 'deepseek';
  }
}
