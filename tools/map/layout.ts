/** The hand-made part of the plan, in kilometres from the centre: +x east, +z south. */
export type Km = [number, number];

export const LAND: Km[][] = [
  [[-205, -120], [-170, -185], [-110, -205], [-50, -190], [-10, -215], [60, -210], [120, -188], [165, -205],
    [207, -160], [200, -100], [172, -65], [195, -20], [215, 40], [190, 95], [150, 110], [140, 150], [100, 195],
    [45, 207], [10, 180], [-20, 145], [-45, 165], [-70, 205], [-130, 212], [-178, 180], [-190, 125], [-160, 85],
    [-112, 66], [-150, 38], [-205, 20], [-222, -40]],
  [[195, 150], [222, 145], [228, 175], [208, 200], [186, 180]],
  [[-228, -200], [-208, -212], [-200, -192], [-218, -180]],
  [[-228, 60], [-212, 52], [-206, 72], [-220, 84]],
];

export const RANGES: { name: string; ridge: Km[]; width: number; height: number }[] = [
  { name: 'Skarn Mountains', ridge: [[-155, -130], [-95, -95], [-35, -72], [25, -62], [68, -25], [82, 32]], width: 36, height: 2700 },
  { name: 'Tarrow Peaks', ridge: [[128, -160], [150, -120], [138, -78]], width: 24, height: 1700 },
  { name: 'Bracken Hills', ridge: [[-150, 150], [-112, 136], [-84, 108]], width: 22, height: 950 },
  { name: 'Lowen Downs', ridge: [[48, 148], [82, 122], [118, 100]], width: 20, height: 750 },
];

export const CITIES: { id: string; name: string; role: string; code: string; airport: string; hint: Km; radius: number; port: boolean; population: number }[] = [
  { id: 'verrick', name: 'Port Verrick', role: 'Capital and main harbour', code: 'PVK', airport: 'Port Verrick International', hint: [-108, 58], radius: 9_000, port: true, population: 2_400_000 },
  { id: 'castrane', name: 'Castrane', role: 'Eastern beach and finance city', code: 'CST', airport: 'Castrane Bay Airport', hint: [196, 18], radius: 8_000, port: true, population: 1_500_000 },
  { id: 'halvorn', name: 'Halvorn', role: 'Northern industrial city', code: 'HLV', airport: 'Halvorn Airport', hint: [15, -150], radius: 7_000, port: false, population: 900_000 },
  { id: 'ostmere', name: 'Ostmere', role: 'Southern port and old town', code: 'OSM', airport: 'Ostmere Field', hint: [-10, 135], radius: 6_500, port: true, population: 650_000 },
];

export const MOTORWAYS: [ref: string, from: string, to: string, lanes: number][] = [
  ['M1', 'verrick', 'ostmere', 3], ['M1', 'ostmere', 'castrane', 3], ['M2', 'verrick', 'halvorn', 2], ['M3', 'halvorn', 'castrane', 2],
];
export const RAILWAYS: [name: string, from: string, to: string][] = [
  ['South Coast Line', 'verrick', 'ostmere'], ['Eastern Line', 'ostmere', 'castrane'],
  ['Northern Line', 'castrane', 'halvorn'], ['Western Line', 'halvorn', 'verrick'],
];
export const RIVER_NAMES = ['Arlen', 'Tessel', 'Morwyn', 'Kade', 'Isk', 'Vare', 'Ludd', 'Oress', 'Hesper', 'Brannoch', 'Sill', 'Corrow', 'Nevin', 'Dask', 'Elter', 'Ruell', 'Thale', 'Winnow', 'Garrick', 'Pell', 'Orrin', 'Fenn', 'Yarl', 'Mossel', 'Quill', 'Strand', 'Hask', 'Lorne', 'Averil', 'Teague', 'Umber', 'Rook'];
export const LAKE_NAMES = ['Lake Corrin', 'Lake Ashmar', 'Lake Selwin', 'Lake Dunnock', 'Lake Orla', 'Lake Vesk', 'Lake Tamsin', 'Lake Hollen', 'Lake Brisk', 'Lake Mirren', 'Lake Keld', 'Lake Sorrow'];
export const NAME_START = ['Ald', 'Bram', 'Corl', 'Dray', 'Elm', 'Fenn', 'Garr', 'Holl', 'Ivers', 'Kell', 'Lorn', 'Marl', 'Nether', 'Orl', 'Pell', 'Quen', 'Ross', 'Sel', 'Thorn', 'Ulver', 'Vast', 'Wend', 'Yarn', 'Zell', 'Ash', 'Birch', 'Crow', 'Dun', 'Hart', 'Raven'];
export const NAME_END = { coast: ['haven', 'quay', 'sands', 'mouth'], river: ['ford', 'bridge', 'water', 'mill'], high: ['fell', 'crag', 'tor', 'pass'], plain: ['wick', 'sted', 'combe', 'croft', 'den', 'field', 'holt', 'ley'] };
