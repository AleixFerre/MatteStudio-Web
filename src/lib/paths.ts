// Addresses of files in public/, with the site's base path (e.g. /MatteStudio-Web/icon.svg).
export function asset(file: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/+$/, '');
  return `${base}/${file.replace(/^\/+/, '')}`;
}
