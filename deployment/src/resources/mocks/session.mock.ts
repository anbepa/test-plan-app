const in2099 = 4_070_908_800;
const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

export const FAKE_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'pruebas@ejemplo.test',
  user_metadata: { full_name: 'Usuario de Pruebas' },
  app_metadata: {},
  created_at: '2026-01-01T00:00:00Z',
};

/** Sesión inventada: tiene la forma que espera la app, pero no sirve en ningún servicio real. */
export const FAKE_SESSION = {
  access_token: `${segment({ alg: 'HS256', typ: 'JWT' })}.${segment({ sub: FAKE_USER.id, exp: in2099 })}.firma`,
  refresh_token: 'simulado',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: in2099,
  user: FAKE_USER,
};
