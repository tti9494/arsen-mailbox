// Each fixture participant keeps its assigned slot through ON/OFF, reorder, and view changes.
export const types = [
  'chatgpt',
  'hark',
  'pickle',
  'muse',
  'cue',
  'claude',
  'gemini',
  'keyring',
  'instinct',
  'vooy',
];
export const zones = [
  { id: 'meeting', name: '대회의실', bounds: [-5.45, -8.5, 1.45, 3.35], floor: 'slate' },
  { id: 'west', name:'서쪽 작업실', bounds:[-13,-8.5,-5.45,3.35],floor:'oak' },
  { id: 'work', name: '업무 섬', bounds: [1.45, -8.5, 13, 3.35], floor: 'oak' },
  { id: 'command', name: '지휘실', bounds: [-13, 3.35, -2.65, 8.5], floor: 'walnut' },
  { id: 'cafe', name: '커피바 · 라운지', bounds: [-2.65, 3.35, 13, 8.5], floor: 'tile' },
];
export const seats = Array.from(
  { length: 20 },
  (_, i) => ({
    x: [-11.16,-7.52,3.36,7.13,10.90][i % 5],
    z: -6.40 + Math.floor(i / 5) * 2.72,
    accent: ['#408b86', '#6684a6', '#a77568', '#8d8d59'][Math.floor(i / 5)],
  }),
);
export const boardChairs = Array.from(
  { length: 10 },
  (_, i) => ({ x: i % 2 ? -.68 : -3.45, z: -5.0 + Math.floor(i / 2) * 1.6 }),
);
export const furniture = {
  windows: [-10.8, -7.7, -3.5, 0.5, 4.5, 8.5, 11.6],
  plants: [
    [-12.25, -7.25],
    [-6.95, -7.25],
    [-12.15, 2.50],
    [-6.98, 2.46],
    [12.20, -7.15],
    [12.23, 2.54],
    [-12.05, 7.66],
    [-3.55, 7.74],
    [-1.82, 7.68],
    [11.94, 7.72],
  ],
  sofas: [[.15, 4.55], [3.18, 4.55]],
  tables: [[.45, 6.12], [3.25, 6.12]],
};

export function portraitFor(person) {
  const name = (person.rawName || person.name).trim().normalize("NFC");
  const brand = {하크:"hark", 부이:"vooy", 피클:"pickle", 구름송이:"mascot"}[name] || person.type;
  const preset = types.indexOf(brand);
  return { tile: preset < 0 ? 10 : preset, identity: {솔비:3, 인디:4, 초록:5, 초록이:5}[name] || 0 };
}
