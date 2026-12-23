/**
 * Servicio para crear y administrar archivos ZIP con evidencias Serenity
 * Maneja compresión, sanitización de nombres y limpieza de temporales
 */

import { Injectable } from '@angular/core';
import {
  ZipNameResolutionContext,
  ZipNameVariable,
  DEFAULT_SERENITY_ZIP_NAME_TEMPLATE,
} from '@domain/models/azure-devops-evidence.model';

@Injectable({
  providedIn: 'root',
})
export class EvidenceCompressionService {
  private readonly FORBIDDEN_CHARS_REGEX = /[<>:"|?*\\/]/g;
  private readonly MAX_SAFE_NAME_LENGTH = 200;

  /**
   * Resuelve la plantilla de nombre del ZIP usando variables disponibles
   */
  resolveZipName(context: ZipNameResolutionContext, template?: string): string {
    const finalTemplate = template || DEFAULT_SERENITY_ZIP_NAME_TEMPLATE;

    const resolved = finalTemplate
      .replace(`{{${ZipNameVariable.PLAN_ID}}}`, context.planId)
      .replace(`{{${ZipNameVariable.PLAN_TITLE}}}`, context.planTitle)
      .replace(`{{${ZipNameVariable.TIMESTAMP}}}`, context.timestamp)
      .replace(`{{${ZipNameVariable.EXECUTION_ID}}}`, context.executionId || 'unknown')
      .replace(`{{${ZipNameVariable.ENVIRONMENT}}}`, context.environment || 'default')
      .replace(`{{${ZipNameVariable.USER_STORY_ID}}}`, context.userStoryId || 'unknown');

    // Sanitizar
    const sanitized = this.sanitizeFileName(resolved);

    // Validar que no esté vacío
    if (!sanitized || sanitized.trim() === '') {
      return this.getFallbackName(context.planId);
    }

    // Asegurar extensión única
    if (!sanitized.toLowerCase().endsWith('.zip')) {
      return sanitized + '.zip';
    }

    return sanitized;
  }

  /**
   * Sanitiza nombres de archivo removiendo caracteres no permitidos
   */
  private sanitizeFileName(fileName: string): string {
    let sanitized = fileName
      .trim()
      // Remover caracteres prohibidos
      .replace(this.FORBIDDEN_CHARS_REGEX, '_')
      // Remover espacios múltiples
      .replace(/\s+/g, '_')
      // Remover caracteres de control y no-ASCII problemáticos
      .replace(/[^\x20-\x7E]/g, '_')
      // Remover puntos/guiones al inicio
      .replace(/^[.-]+/, '')
      // Remover puntos/guiones al final
      .replace(/[.-]+$/, '');

    // Limitar longitud (dejando espacio para .zip)
    if (sanitized.length > this.MAX_SAFE_NAME_LENGTH) {
      sanitized = sanitized.substring(0, this.MAX_SAFE_NAME_LENGTH);
    }

    return sanitized;
  }

  /**
   * Nombre fallback en caso de que la resolución falle
   */
  private getFallbackName(planId: string): string {
    return `Evidencia_Plan_${planId}_${Date.now()}.zip`;
  }

  /**
   * Crea un contexto de resolución con información disponible
   */
  createResolutionContext(
    planId: string,
    planTitle: string,
    executionId?: string,
    environment?: string,
    userStoryId?: string,
  ): ZipNameResolutionContext {
    const now = new Date();
    const timestamp = now.toISOString().replace(/[:-]/g, '').split('.')[0]; // YYYYMMDDTHHMMSS

    return {
      planId,
      planTitle: this.sanitizeFileName(planTitle),
      timestamp,
      executionId,
      environment,
      userStoryId,
    };
  }
}
