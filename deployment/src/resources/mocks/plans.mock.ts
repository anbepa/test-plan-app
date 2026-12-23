import { FAKE_USER } from './session.mock';

const plan = (n: number, title: string) => ({
  id: `00000000-0000-4000-9000-00000000000${n}`,
  user_id: FAKE_USER.id,
  title,
  created_at: `2026-0${n}-10T15:00:00Z`,
  main_sprint: `Sprint ${n}`,
  user_stories_count: n,
  test_cases_count: n * 5,
});

export const PLANS_LIST = [plan(1, 'Carga de archivos'), plan(2, 'Consulta de saldos'), plan(3, 'Reporte mensual')];
