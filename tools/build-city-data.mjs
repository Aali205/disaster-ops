#!/usr/bin/env node
// Converts the synthetic city package (GeoJSON, lon/lat) into one compact JSON in local metres
// (x east, y north, origin at the south-west corner), which is what the map and the mock engines use.
//
// The lon/lat -> local transform is fitted from the road nodes, which carry both `localXY` and
// coordinates. The package says the geographic placement is approximate and for drawing only,
// so the local metres stay the source of truth; the fit is checked against every node below.
//
// Usage: node tools/build-city-data.mjs [inputDir] [outputFile]

import fs from "node:fs";
import path from "node:path";

const inDir = process.argv[2] || "data/academic-city";
const outFile = process.argv[3] || "public/data/city.json";
const read = (f) => JSON.parse(fs.readFileSync(path.join(inDir, f), "utf8"));
const feats = (f) => read(f).features;

// ---- fit lon = a + b*x, lat = c + d*y from nodes ----
const nodesRaw = feats("nodes.geojson");
function fit(pairs) {
  const n = pairs.length;
  const mx = pairs.reduce((s, p) => s + p[0], 0) / n;
  const my = pairs.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0, sxx = 0;
  for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
  const slope = sxy / sxx;
  return { intercept: my - slope * mx, slope };
}
const fx = fit(nodesRaw.map((f) => [f.properties.localXY[0], f.geometry.coordinates[0]]));
const fy = fit(nodesRaw.map((f) => [f.properties.localXY[1], f.geometry.coordinates[1]]));
const toLocal = ([lon, lat]) => [
  Math.round(((lon - fx.intercept) / fx.slope) * 10) / 10,
  Math.round(((lat - fy.intercept) / fy.slope) * 10) / 10,
];
let maxErr = 0;
for (const f of nodesRaw) {
  const [x, y] = toLocal(f.geometry.coordinates);
  maxErr = Math.max(maxErr, Math.hypot(x - f.properties.localXY[0], y - f.properties.localXY[1]));
}
if (maxErr > 1) throw new Error(`Transform fit is off by ${maxErr} m; refusing to write data.`);

const ring = (geom) => geom.coordinates[0].map(toLocal);

// ---- layers ----
const config = read("config.json");
const manifest = read("manifest.json");

const nodes = nodesRaw.map((f) => ({ id: f.properties.id, x: f.properties.localXY[0], y: f.properties.localXY[1] }));

const roads = feats("roads.geojson").map((f) => {
  const p = f.properties;
  return {
    id: p.id, name: p.nameAr, from: p.fromNodeId, to: p.toNodeId,
    length: p.lengthMeters, speed: p.speedLimitKph, oneWay: p.oneWay,
    cls: p.roadClass, width: p.widthMeters, status: p.status,
    path: f.geometry.coordinates.map(toLocal),
  };
});

const landcover = feats("landcover.geojson").map((f) => ({
  id: f.properties.id, use: f.properties.landUse, fuel: f.properties.relativeFuelIndex, ring: ring(f.geometry),
}));

const buildings = feats("buildings.geojson").map((f) => {
  const p = f.properties;
  return {
    id: p.id, use: p.use, floors: p.floors, material: p.constructionMaterial,
    vuln: p.seismicVulnerabilityClass, cond: p.constructionCondition,
    occ: p.occupantEstimate, cell: p.terrainCellId, x: p.localXY[0], y: p.localXY[1],
    ring: ring(f.geometry),
  };
});

// 60 x 60 grids, index = row * cols + col, row 0 = south. IDs are "<kind>-<col>-<row>".
const terrainF = feats("terrain-grid.geojson");
const fuelF = feats("fuel-grid.geojson");
const cols = Math.round(config.widthMeters / config.cellSizeMeters);
const rows = Math.round(config.heightMeters / config.cellSizeMeters);
const N = cols * rows;
const grid = {
  cols, rows, cellSize: config.cellSizeMeters,
  elevation: new Array(N), soil: new Array(N), amplification: new Array(N),
  infiltration: new Array(N), drainage: new Array(N), roughness: new Array(N),
  fuel: new Array(N), landUse: new Array(N),
};
for (const f of terrainF) {
  const p = f.properties;
  const i = p.rowIndex * cols + p.columnIndex;
  grid.elevation[i] = p.elevationMeters;
  grid.soil[i] = p.soilClass === "soft-alluvium" ? 1 : 0;
  grid.amplification[i] = p.shakingAmplificationRelative;
  grid.infiltration[i] = p.infiltrationMillimetersPerHour;
  grid.drainage[i] = p.drainageMillimetersPerHour;
  grid.roughness[i] = p.surfaceRoughnessRelative;
}
const uses = ["residential", "commercial", "industrial", "park", "woodland"];
for (const f of fuelF) {
  const p = f.properties;
  const col = Math.floor(p.localXY[0] / config.cellSizeMeters);
  const row = Math.floor(p.localXY[1] / config.cellSizeMeters);
  const i = row * cols + col;
  grid.fuel[i] = p.relativeFuelIndex;
  grid.landUse[i] = Math.max(0, uses.indexOf(p.landUse));
}
for (const k of ["elevation", "fuel"]) if (grid[k].some((v) => v === undefined)) throw new Error(`Grid ${k} has gaps`);

const facility = (kind, unit) => (f) => {
  const p = f.properties;
  return {
    id: p.id, kind, name: p.nameAr, x: p.localXY[0], y: p.localXY[1],
    entrance: p.entranceNodeId, accessDistance: p.accessDistanceMeters,
    access: p.accessLinkCoordinates.map(toLocal),
    capacity: p.capacity, occupancy: p.occupancy, capacityUnit: unit, status: p.status,
    cell: p.terrainCellId, vuln: p.seismicVulnerabilityClass, capabilities: p.capabilities,
  };
};
const facilities = [
  ...feats("hospitals.geojson").map(facility("hospital", "beds")),
  ...feats("shelters.geojson").map(facility("shelter", "people")),
  ...feats("stations.geojson").map(facility("station", "units")),
];

const units = feats("units.geojson").map((f) => {
  const p = f.properties;
  return {
    id: p.id, name: p.nameAr, specialty: p.specialty, crew: p.crewCount, station: p.stationId,
    status: p.status, node: p.currentNodeId, x: p.localXY[0], y: p.localXY[1],
    patientCapacity: p.capacity, capabilities: p.capabilities,
  };
});

const wc = feats("watercourses.geojson")[0].properties;
const watercourses = [{
  id: wc.id, name: wc.nameAr, width: wc.widthMeters, bankfullDepth: wc.bankfullDepthMeters,
  bed: wc.bedElevationProfileMeters, path: wc.localCoordinates, outlet: wc.outletBoundary,
}];

const scenarios = read("scenarios.json").map((s) => ({
  id: s.id, name: s.nameAr, type: s.incidentType, x: s.localXY[0], y: s.localXY[1],
  landcover: s.landcoverId, parameters: s.parameters, schemaVersion: s.parameterSchemaVersion,
  blockedRoads: s.blockedRoadIds, duration: s.simulationDurationSeconds, step: s.timeStepSeconds,
}));

const out = {
  meta: {
    id: config.id, name: config.nameAr, seed: config.seed, width: config.widthMeters, height: config.heightMeters,
    schemaVersion: manifest.schemaVersion, warning: config.warningAr, isSynthetic: true,
    transform: { lon0: fx.intercept, lonPerMetre: fx.slope, lat0: fy.intercept, latPerMetre: fy.slope, maxFitErrorMetres: maxErr },
  },
  nodes, roads, landcover, buildings, grid, facilities, units, watercourses, scenarios,
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(out));
console.log(`Wrote ${outFile} (${(fs.statSync(outFile).size / 1024).toFixed(0)} KB). Fit error ${maxErr.toFixed(3)} m.`);
console.log(`nodes ${nodes.length}, roads ${roads.length}, landcover ${landcover.length}, buildings ${buildings.length}, cells ${N}, facilities ${facilities.length}, units ${units.length}, scenarios ${scenarios.length}`);
