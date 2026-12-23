// Fixed SVG coordinates. No measurements or canvas allocations while a splash
// hides the webview. The positions read in the same order as the profile list.
const angles = [
  [],
  [-90],
  [-150, -30],
  [-90, 150, 30],
  [-150, -30, 150, 30],
  [-90, -162, -18, 126, 54],
  [-90, -150, -30, 150, 30, 90]
];

export function profileOrbit(count: number) {
  return (angles[count] ?? []).map((angle) => {
    const a = (angle * Math.PI) / 180;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const x = 200 + 154 * dx;
    const y = 200 + 154 * dy;
    const r = 75 - 29 * dy * dy;
    // A shallow curve from the badge to the mark.
    const path = `M${x} ${y} Q${200 + 95 * dx - 25 * dy} ${200 + 95 * dy + 25 * dx} ${200 + r * dx} ${200 + r * dy}`;
    return { x, y, path };
  });
}
