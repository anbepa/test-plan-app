/** Fecha y hora cortas: "05 ene 2026 14:30"; "—" si no hay fecha. */
export function formatDateTime(value: number | string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  const day = date.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
  return `${day} ${date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Tiempo transcurrido ("hace 5 min"); vacío si pasó más de un mes o la fecha no es válida. */
export function timeAgo(value: string): string {
  const seconds = Math.floor((Date.now() - new Date(value).getTime()) / 1000);
  if (!value || Number.isNaN(seconds) || seconds < 0) return '';
  if (seconds < 60) return 'hace unos segundos';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'ayer';
  return days < 30 ? `hace ${days} días` : '';
}
