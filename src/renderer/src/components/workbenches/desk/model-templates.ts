import type { SetTemplate } from '@shared/stage-tools';

export const recipes: Record<SetTemplate, string> = {
  station: `frame = box(3.8,0.34,3.2)
  | cut(box(1.62,0.6,2.56), at=[(0,0,-0.44)])
  | mat("blue", color=(0.22,0.34,0.52), metallic=0.38)
post1 = box(0.16,0.54,3.2) | move(-1.68,0,0)
post2 = box(0.16,0.54,3.2) | move(1.68,0,0)
light = box(1.48,0.48,0.11) | move(0,-0.04,1.24)
  | mat("ice", color=(0.46,0.9,1.0))`,
  room: `base = box(5.5,3.6,0.14)
back = box(5.5,0.15,2.7) | move(0,1.72,1.42)
side = box(0.12,3.6,2.7) | move(-2.69,0,1.42)
top = box(1.68,0.92,0.065) | move(0,0,0.815)
  | mat("oak", color=(0.78,0.57,0.37))
left = box(0.08,0.8,0.72) | move(-0.68,0,0.43)
right = box(0.08,0.8,0.72) | move(0.68,0,0.43)`,
  exhibit: `stage = cyl(1.3,0.14,segs=12)
column = cyl(0.72,0.86,segs=12) | on(stage)
  | mat("charcoal", color=(0.14,0.17,0.22))
shelf = cyl(0.85,0.13,segs=12) | on(column)
ring = cyl(0.48,0.12) | cut(cyl(0.35,0.3))
  | rot(90,0,0) | on(shelf)
  | mat("gold", color=(0.96,0.62,0.23), metallic=0.8)`,
  alley: `base = cyl(0.34,0.12)
mast = cyl(0.065,3.35) | on(base)
arm = box(1.22,0.13,0.1) | move(0.5,0,3.46)
shade = box(0.59,0.32,0.13) | move(0.87,0,3.35)
  | mat("neon",color=(0.42,0.88,1.0))
sign = box(0.58,0.12,1.1) | move(-0.35,0,2.3)
  | mat("rose",color=(1.0,0.14,0.44))`,
  garden: `stone = box(4.6,3.42,0.22)
south1 = cyl(0.11,2.65) | move(1.88,1.26,1.43)
south2 = cyl(0.11,2.65) | move(-1.88,1.26,1.43)
north1 = cyl(0.11,2.65) | move(1.88,-1.26,1.43)
north2 = cyl(0.11,2.65) | move(-1.88,-1.26,1.43)
lintel = box(4.6,3.44,0.2) | move(0,0,2.81)
roof = box(5.2,3.9,0.18) | on(lintel)
  | mat("tile", color=(0.1,0.22,0.25))
ridge = box(4.1,2.8,0.28) | on(roof)`,
};
