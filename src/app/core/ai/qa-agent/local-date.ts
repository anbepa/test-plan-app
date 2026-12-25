/** Fechas para el modelo, siempre en la hora del usuario: las de la base de datos y de Azure vienen en UTC. */

const two = (value: number) => String(value).padStart(2, '0');

/** AAAA-MM-DD en la hora local; vacío si no hay fecha o no es válida. */
export function localDate(value: string | number | Date | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** AAAA-MM-DD HH:mm en la hora local. */
export function localDateTime(value: string | number | Date | undefined): string {
  const day = localDate(value);
  if (!day) return '';
  const date = new Date(value!);
  return `${day} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** «viernes, 2026-12-25»: con el día de la semana el modelo resuelve «ayer» o «el lunes». */
export function todayLabel(now = new Date()): string {
  return `${now.toLocaleDateString('es-CO', { weekday: 'long' })}, ${localDate(now)}`;
}
