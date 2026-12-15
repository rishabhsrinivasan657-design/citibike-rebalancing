// Small solid models for the replay: a rider on a Citi Bike and a van. x = forward, metres.

function model(parts) {
  const P = [], N = [];
  const tri = (a, b, c) => {
    const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]);
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n) || 1;
    n = n.map(v => v / l);
    for (const p of [a, b, c]) { P.push(...p); N.push(...n); }
  };
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  const bar = (a, b, t, tw = t) => { // a box from a to b, t thick in-plane, tw thick sideways
    const dx = b[0] - a[0], dz = b[2] - a[2], l = Math.hypot(dx, dz) || 1, nx = -dz / l * t / 2, nz = dx / l * t / 2, w = tw / 2;
    const c = (p, s, y) => [p[0] + nx * s, p[1] + y, p[2] + nz * s];
    const A = c(a, 1, w), B = c(b, 1, w), C = c(b, -1, w), D = c(a, -1, w), E = c(a, 1, -w), F = c(b, 1, -w), G = c(b, -1, -w), H = c(a, -1, -w);
    quad(D, C, B, A); quad(E, F, G, H); quad(A, B, F, E); quad(H, G, C, D); quad(B, C, G, F); quad(E, H, D, A);
  };
  const wheel = (x, z, r, t, tw, y = 0) => {
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6, b = a + Math.PI / 6;
      bar([x + r * Math.cos(a), y, z + r * Math.sin(a)], [x + r * Math.cos(b), y, z + r * Math.sin(b)], t, tw);
    }
  };
  parts(bar, wheel);
  return {
    positions: { value: new Float32Array(P), size: 3 },
    normals: { value: new Float32Array(N), size: 3 },
    texCoords: { value: new Float32Array(P.length / 3 * 2), size: 2 },
  };
}

export const BIKE = model((bar, wheel) => {
  wheel(-0.55, 0.36, 0.33, 0.07, 0.07); wheel(0.55, 0.36, 0.33, 0.07, 0.07);
  bar([-0.55, 0, 0.36], [-0.1, 0, 0.34], 0.07); bar([-0.1, 0, 0.34], [-0.22, 0, 0.92], 0.07);
  bar([-0.1, 0, 0.34], [0.4, 0, 0.8], 0.09); bar([0.55, 0, 0.36], [0.38, 0, 1.08], 0.07);
  bar([0.36, 0, 1.08], [0.44, 0, 1.08], 0.06, 0.6); bar([0.52, 0, 0.72], [0.84, 0, 0.72], 0.22, 0.34); // handlebar, front rack
  bar([-0.2, 0, 0.98], [0.08, 0, 1.5], 0.28, 0.36); bar([0.05, 0, 1.42], [0.4, 0, 1.1], 0.1, 0.5); // rider: back, arms
  bar([-0.2, 0, 0.98], [0.18, 0, 0.8], 0.15, 0.3); bar([0.18, 0, 0.8], [-0.04, 0, 0.3], 0.12, 0.28);
  bar([0.08, 0, 1.58], [0.1, 0, 1.84], 0.24, 0.22);
});

export const VAN = model((bar, wheel) => {
  bar([-2.9, 0, 1.6], [1.5, 0, 1.6], 2.3, 2.1); bar([1.5, 0, 1.05], [2.8, 0, 1.05], 1.25, 2); bar([1.45, 0, 2], [2.1, 0, 1.5], 0.9, 1.9);
  for (const y of [-1, 1]) { wheel(-1.9, 0.42, 0.3, 0.25, 0.25, y); wheel(1.9, 0.42, 0.3, 0.25, 0.25, y); }
});
