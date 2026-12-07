const SVG = 'http://www.w3.org/2000/svg';

type Shape = [tag: 'rect' | 'path', attrs: Record<string, string>];

/** A window outline with the docked edge filled in, as browser tools draw it. */
const FRAME: Shape = ['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }];
const ICONS = {
  'dock-bottom': [FRAME, ['rect', { x: '2', y: '9.5', width: '12', height: '4', rx: '1', fill: 'currentColor' }]],
  'dock-right': [FRAME, ['rect', { x: '10', y: '2.5', width: '4', height: '11', rx: '1', fill: 'currentColor' }]],
  // The page, pushed up against a line: the panel's edge.
  push: [
    ['path', { d: 'M12.5 2.5v11', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' }],
    ['path', { d: 'M2.5 8h6.5M6.5 5.5L9 8l-2.5 2.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }],
  ],
  close: [['path', { d: 'M4 4l8 8M12 4l-8 8', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' }]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

/**
 * One of the panel's icons, drawn here so the package needs no image files
 * and nothing is fetched. It is decoration: the button it sits in carries
 * the name.
 */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: '16', height: '16', 'aria-hidden': 'true', focusable: 'false', 'data-icon': name })) svg.setAttribute(key, value);
  for (const [tag, attrs] of ICONS[name] as Shape[]) {
    const shape = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    svg.append(shape);
  }
  return svg;
}
