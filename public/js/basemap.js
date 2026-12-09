// basemap.js: a hand-drawn sketch of the main roads around Whitefield and Sarjapur.
// Coordinates are APPROXIMATE (good to a few hundred metres). They are used to
// (1) build the simulated bus routes and (2) draw a simple road map when map
// tiles cannot load. Replace them with real GPS from your own rides when you can.

export const NODES = {
  // Sarjapur Road, west to east
  IBLUR: [12.9213, 77.6626], SR1: [12.9196, 77.6700], WIPRO: [12.9163, 77.6773],
  KAIK: [12.9135, 77.6860], DKAN: [12.9108, 77.6950], CARM: [12.9062, 77.7055],
  SR2: [12.9020, 77.7120], CBEL: [12.8985, 77.7190], KODG: [12.8950, 77.7265],
  SR3: [12.8905, 77.7350], MUTH: [12.8875, 77.7420], DOMM: [12.8840, 77.7505],
  SR4: [12.8760, 77.7620], SR5: [12.8670, 77.7740], SARJ: [12.8600, 77.7860],
  // Outer Ring Road
  BELL: [12.9265, 77.6760], KADB: [12.9370, 77.6950], MARA: [12.9560, 77.7010],
  // Harlur Road
  HARL: [12.9090, 77.6560], KASA: [12.9085, 77.6745],
  // Varthur Road
  SPICE: [12.9545, 77.7110], VKODI: [12.9548, 77.7285], VR1: [12.9470, 77.7400], VART: [12.9410, 77.7465],
  // Whitefield to Varthur
  HOPE: [12.9845, 77.7520], WF1: [12.9720, 77.7530], SIDD: [12.9600, 77.7505],
  // Whitefield-Sarjapur Road (Varthur, Gunjur, Dommasandra)
  WSR1: [12.9330, 77.7420], GUNJ: [12.9255, 77.7385], WSR2: [12.9140, 77.7400],
  CNH: [12.9040, 77.7415], VENUE: [12.8955, 77.7440],
  // Carmelaram to Gunjur
  HSID: [12.9120, 77.7175], CG1: [12.9200, 77.7290],
  // Panathur and Balagere
  PANA: [12.9375, 77.7060], BALA: [12.9365, 77.7230], BG1: [12.9310, 77.7320],
};

export const ROADS = [
  { name: 'Sarjapur Road', nodes: ['IBLUR', 'SR1', 'WIPRO', 'KAIK', 'DKAN', 'CARM', 'SR2', 'CBEL', 'KODG', 'SR3', 'MUTH', 'DOMM', 'SR4', 'SR5', 'SARJ'] },
  { name: 'Outer Ring Road', nodes: ['IBLUR', 'BELL', 'KADB', 'MARA'] },
  { name: 'Harlur Road', nodes: ['HARL', 'KASA', 'KAIK'] },
  { name: 'Varthur Road', nodes: ['MARA', 'SPICE', 'VKODI', 'VR1', 'VART'] },
  { name: 'Whitefield Main Road', nodes: ['HOPE', 'WF1', 'SIDD', 'VART'] },
  { name: 'Whitefield-Sarjapur Road', nodes: ['VART', 'WSR1', 'GUNJ', 'WSR2', 'CNH', 'VENUE', 'DOMM'] },
  { name: 'Carmelaram-Gunjur Road', nodes: ['CARM', 'HSID', 'CG1', 'GUNJ'] },
  { name: 'Panathur Road', nodes: ['KADB', 'PANA', 'BALA', 'BG1', 'GUNJ'] },
];

// Named places, used for labels and to name shared stretches ("Kaikondrahalli to Carmelaram")
export const PLACES = {
  IBLUR: 'Iblur', WIPRO: 'Wipro Jn', KAIK: 'Kaikondrahalli', DKAN: 'Doddakannelli', CARM: 'Carmelaram',
  CBEL: 'Chikkabellandur', KODG: 'Kodathi Gate', MUTH: 'Muthanallur Cross', DOMM: 'Dommasandra Circle',
  SARJ: 'Sarjapur', BELL: 'Bellandur', KADB: 'Kadubeesanahalli', MARA: 'Marathahalli', HARL: 'Harlur',
  KASA: 'Kasavanahalli', VKODI: 'Varthur Kodi', VART: 'Varthur', HOPE: 'Hope Farm', SIDD: 'Siddapura',
  GUNJ: 'Gunjur', CNH: 'Chikkanayakanahalli', HSID: 'Hadosiddapura', PANA: 'Panathur', BALA: 'Balagere',
  VENUE: 'Hackathon venue (approx.)',
};

/** Road name that a node belongs to (first match). */
export function roadOf(nodeA, nodeB) {
  const r = ROADS.find((rd) => rd.nodes.includes(nodeA) && rd.nodes.includes(nodeB));
  return r ? r.name : '';
}
