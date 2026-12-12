import type { APIRoute } from 'astro';

// Public, indexable pages only. /pedido* and /admin* stay out of the sitemap.
const publicPaths = ['/', '/kits/', '/armar/', '/terminos/'];

export const GET: APIRoute = ({ site }) => {
  const base = site ?? new URL('https://amikit.pages.dev');
  const urls = publicPaths
    .map((path) => `  <url><loc>${new URL(path, base).href}</loc></url>`)
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
