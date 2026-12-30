/**
 * Blickrichtung (Grad, 0 = Nord) aus den Lagesensor-Winkeln des Geräts.
 * Liefert die Richtung der Geräterückseite (W3C-Formel). Das passt zu einem Handy,
 * das aufrecht am Lenker steckt: Rückseite zeigt in Fahrtrichtung.
 * Liegt das Gerät flach, ist die Rückseite nach unten gerichtet, dann gilt die Richtung der Oberkante.
 */
export function compassHeading(alpha: number, beta: number, gamma: number): number {
  const rad = Math.PI / 180;
  const x = beta * rad;
  const y = gamma * rad;
  const z = alpha * rad;
  const cY = Math.cos(y);
  const cZ = Math.cos(z);
  const sX = Math.sin(x);
  const sY = Math.sin(y);
  const sZ = Math.sin(z);
  const vx = -cZ * sY - sZ * sX * cY;
  const vy = -sZ * sY + cZ * sX * cY;

  if (Math.hypot(vx, vy) < 0.15) return (360 - alpha + 360) % 360; // Gerät liegt flach
  let h = Math.atan(vx / vy);
  if (vy < 0) h += Math.PI;
  else if (vx < 0) h += 2 * Math.PI;
  return (h / rad) % 360;
}

/** Mittelt Winkel (Grad) mit exponentieller Glättung, ohne am 0/360-Sprung zu springen. */
export function smoothAngle(prev: number | null, next: number, weight = 0.25): number {
  if (prev === null) return next;
  const diff = ((next - prev + 540) % 360) - 180;
  return (prev + diff * weight + 360) % 360;
}
