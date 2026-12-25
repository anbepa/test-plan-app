// src/app/services/core/local-storage.service.ts
import { Injectable } from '@angular/core';
import { HUData } from '@domain/models/hu-data.model';
import { logError } from '@shared/utils/log-error';

export interface TestPlanState {
  testPlanTitle: string;
  huList: HUData[];
  repositoryLink: string;
  outOfScopeContent: string;
  strategyContent: string;
  limitationsContent: string;
  assumptionsContent: string;
  teamContent: string;
  lastUpdated: string;
}

@Injectable({
  providedIn: 'root',
})
export class LocalStorageService {
  private readonly STORAGE_KEY = 'testPlanState';

  /**
   * Guarda el estado en localStorage (auto-save)
   */
  autoSaveTestPlanState(state: TestPlanState): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }

    try {
      const stateWithTimestamp = {
        ...state,
        lastUpdated: new Date().toISOString(),
      };
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(stateWithTimestamp));
    } catch (error) {
      logError('Error al guardar el estado en localStorage', error);
    }
  }
}
