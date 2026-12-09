// world.mjs: the SIMULATED schools, buses and routes used for the demo.
// None of these are real schools. Swap in real ones (with permission) later.
//
// A route is a list of basemap node names the bus drives through, in order,
// ending at its school. Pick-up areas are where the route starts.

export const SCHOOLS = [
  { id: 'SCH-A', name: 'School A', area: 'Gunjur',              lat: 12.9236, lng: 77.7362, start_time: '08:00' },
  { id: 'SCH-B', name: 'School B', area: 'Dommasandra',         lat: 12.8862, lng: 77.7478, start_time: '08:10' },
  { id: 'SCH-C', name: 'School C', area: 'Chikkabellandur',     lat: 12.9003, lng: 77.7205, start_time: '08:00' },
  { id: 'SCH-D', name: 'School D', area: 'Varthur',             lat: 12.9392, lng: 77.7443, start_time: '07:50' },
  { id: 'SCH-E', name: 'School E', area: 'Carmelaram',          lat: 12.9078, lng: 77.7072, start_time: '08:15' },
  { id: 'SCH-F', name: 'School F', area: 'Chikkanayakanahalli', lat: 12.9028, lng: 77.7432, start_time: '08:00' },
];

// capacity = seats, students = how many ride each morning
export const BUSES = [
  { id: 'BUS-A1', school_id: 'SCH-A', label: 'A1', capacity: 40, students: 24, from: 'Harlur',        via: ['HARL', 'KASA', 'KAIK', 'DKAN', 'CARM', 'HSID', 'CG1', 'GUNJ'] },
  { id: 'BUS-A2', school_id: 'SCH-A', label: 'A2', capacity: 50, students: 30, from: 'Marathahalli',  via: ['MARA', 'SPICE', 'VKODI', 'VR1', 'VART', 'WSR1', 'GUNJ'] },
  { id: 'BUS-B1', school_id: 'SCH-B', label: 'B1', capacity: 50, students: 38, from: 'Iblur',         via: ['IBLUR', 'SR1', 'WIPRO', 'KAIK', 'DKAN', 'CARM', 'SR2', 'CBEL', 'KODG', 'SR3', 'MUTH', 'DOMM'] },
  { id: 'BUS-B2', school_id: 'SCH-B', label: 'B2', capacity: 40, students: 16, from: 'Hope Farm',     via: ['HOPE', 'WF1', 'SIDD', 'VART', 'WSR1', 'GUNJ', 'WSR2', 'CNH', 'VENUE', 'DOMM'] },
  { id: 'BUS-C1', school_id: 'SCH-C', label: 'C1', capacity: 40, students: 18, from: 'Harlur',        via: ['HARL', 'KASA', 'KAIK', 'DKAN', 'CARM', 'SR2', 'CBEL'] },
  { id: 'BUS-C2', school_id: 'SCH-C', label: 'C2', capacity: 40, students: 22, from: 'Bellandur',     via: ['BELL', 'IBLUR', 'SR1', 'WIPRO', 'KAIK', 'DKAN', 'CARM', 'SR2', 'CBEL'] },
  { id: 'BUS-D1', school_id: 'SCH-D', label: 'D1', capacity: 40, students: 20, from: 'Hope Farm',     via: ['HOPE', 'WF1', 'SIDD', 'VART'] },
  { id: 'BUS-D2', school_id: 'SCH-D', label: 'D2', capacity: 26, students: 14, from: 'Marathahalli',  via: ['MARA', 'SPICE', 'VKODI', 'VR1', 'VART'] },
  { id: 'BUS-E1', school_id: 'SCH-E', label: 'E1', capacity: 40, students: 17, from: 'Iblur',         via: ['IBLUR', 'SR1', 'WIPRO', 'KAIK', 'DKAN', 'CARM'] },
  { id: 'BUS-E2', school_id: 'SCH-E', label: 'E2', capacity: 40, students: 28, from: 'Sarjapur',      via: ['SARJ', 'SR5', 'SR4', 'DOMM', 'MUTH', 'SR3', 'KODG', 'CBEL', 'SR2', 'CARM'] },
  { id: 'BUS-F1', school_id: 'SCH-F', label: 'F1', capacity: 40, students: 26, from: 'Kadubeesanahalli', via: ['KADB', 'PANA', 'BALA', 'BG1', 'GUNJ', 'WSR2', 'CNH'] },
  { id: 'BUS-F2', school_id: 'SCH-F', label: 'F2', capacity: 40, students: 24, from: 'Hope Farm',     via: ['HOPE', 'WF1', 'SIDD', 'VART', 'WSR1', 'GUNJ', 'WSR2', 'CNH'] },
];

// Places where traffic crawls in the morning rush. minKmh = typical speed at the worst point.
export const HOTSPOTS = [
  { at: 'IBLUR', r: 500, minKmh: 5 }, { at: 'WIPRO', r: 400, minKmh: 6 }, { at: 'KAIK', r: 250, minKmh: 11 },
  { at: 'DKAN', r: 300, minKmh: 9 },  { at: 'CARM', r: 450, minKmh: 4 }, { at: 'CBEL', r: 350, minKmh: 7 },
  { at: 'DOMM', r: 500, minKmh: 5 },  { at: 'MARA', r: 600, minKmh: 4 }, { at: 'KADB', r: 400, minKmh: 7 },
  { at: 'VART', r: 500, minKmh: 5 },  { at: 'GUNJ', r: 300, minKmh: 8 }, { at: 'HOPE', r: 400, minKmh: 6 },
];

export const FREE_FLOW_KMH = 30; // speed on an empty road
export const SCHOOL_DAYS = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];
export const POTHOLE_COUNT = 42;
