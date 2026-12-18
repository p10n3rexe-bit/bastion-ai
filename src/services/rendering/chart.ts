import { z } from 'zod';

const point = z.object({ x:z.number().min(-1e9).max(1e9), y:z.number().min(-1e9).max(1e9) }).strict();
const schema = z.object({ type:z.enum(['line','bar']), title:z.string().max(120), points:z.array(point).min(1).max(60) }).strict();

export function chartMarkup(body: string, escape: (text: string) => string) {
  try {
    if (body.length > 7000) return undefined;
    const plot = schema.parse(JSON.parse(body));
    const width = 640;
    const height = 220;
    const left = 46;
    const base = 193;
    const y0 = Math.min(0,...plot.points.map(point => point.y));
    const y1 = Math.max(0,...plot.points.map(point => point.y));
    const points = plot.points.slice().sort((a,b) => a.x-b.x);
    const x0 = points[0].x;
    const x1 = points[points.length-1].x;
    const dx = (width-left-38)/(x1-x0 || 1);
    const dy = (base-28)/(y1-y0 || 1);
    const x = (n: number) => left + 14 + (n-x0)*dx;
    const y = (n: number) => base-(n-y0)*dy;
    const zero = y(0);
    const glyphs = plot.type === 'line'
      ? '<polyline fill="none" stroke="#2864c7" stroke-width="3" points="' +
        points.map(point => x(point.x) + ',' + y(point.y)).join(' ') + '"/>' +
        points.map(point => `<circle r="3" fill="#2864c7" cx="${x(point.x)}" cy="${y(point.y)}"/>`).join('')
      : points.map(point => `<rect fill="#2864c7" x="${x(point.x)-4}" y="${Math.min(zero,y(point.y))}" width="8" height="${Math.abs(zero-y(point.y))}"/>`).join('');
    return `<figure><figcaption>${escape(plot.title)}</figcaption>
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(plot.title)}">
      <path d="M${left} 24V${base}H620 M${left} ${zero}H620" fill="none" stroke="#71839e"/>
      <text x="4" y="33" font-size="12">${y1}</text><text x="4" y="192" font-size="12">${y0}</text>
      <text x="${left}" y="214" font-size="12">${x0}</text><text x="590" y="214" font-size="12">${x1}</text>
      ${glyphs}</svg></figure>`;
  } catch { return undefined; }
}
