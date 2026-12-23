import { FAKE_USER } from './session.mock';

export const SECTIONS_PLAN_ID = '00000000-0000-4000-9000-000000000003';

export const SECTIONS_PLAN = {
  id: SECTIONS_PLAN_ID,
  user_id: FAKE_USER.id,
  title: 'Reporte mensual',
  created_at: '2026-03-10T15:00:00Z',
  updated_at: '2026-03-10T15:00:00Z',
  out_of_scope: 'Pruebas de carga y de seguridad.',
  strategy: 'Pruebas funcionales manuales sobre el ambiente de certificación.',
  limitations: 'Sin datos reales de clientes.',
  assumptions: 'El servicio de reportes está disponible.',
  user_stories: [],
};

export const NEW_STRATEGY = 'Pruebas funcionales y de regresión automatizadas.';
