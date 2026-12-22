export function roundedRectPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): string {
  const w = width - 2 * radius;
  const h = height - 2 * radius;
  const arc = `a${radius} ${radius} 0 0 1 `;
  return `M${x + radius} ${y}h${w}${arc}${radius} ${radius}v${h}${arc}${-radius} ${radius}h${-w}${arc}${-radius} ${-radius}v${-h}${arc}${radius} ${-radius}z`;
}
