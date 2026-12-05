/* Jadwal - basemap.
 * Vector tiles from OpenFreeMap (free, no API key, no account) rendered by MapLibre GL inside Leaflet,
 * recoloured to an Apple-Maps-style dark palette with English labels.
 * If WebGL / the CDN / the style is unavailable, falls back to OSM raster tiles with a dark CSS filter.
 */
(function (root) {
  'use strict';
  const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
  const ATTRIB = '<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a> ' +
    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

  // Apple-Maps-like dark palette, by layer id of the OpenFreeMap "dark" style
  const FILL = {
    background: ['background-color', '#1c1d21'], water: ['fill-color', '#0d1b2c'],
    landuse_residential: ['fill-color', '#212329'], landcover_wood: ['fill-color', '#1a2921'],
    landuse_park: ['fill-color', '#1b2c22'], building: ['fill-color', '#2a2c32'],
    'aeroway-area': ['fill-color', '#25272c'], road_area_pier: ['fill-color', '#1c1d21'],
    landcover_ice_shelf: ['fill-color', '#1c1d21'], landcover_glacier: ['fill-color', '#1c1d21'],
  };
  const LINE = {
    waterway: '#0d1b2c', highway_path: '#2b2d33', highway_minor: '#34373e', road_pier: '#1c1d21',
    highway_major_casing: '#141519', highway_major_inner: '#4b4f58', highway_major_subtle: '#3b3e46',
    highway_motorway_casing: '#141519', highway_motorway_inner: '#6e6450', highway_motorway_subtle: '#4b4638',
    railway_transit: '#2b2d33', railway_minor: '#2b2d33', railway: '#2b2d33',
    railway_transit_dashline: '#1c1d21', railway_minor_dashline: '#1c1d21', railway_dashline: '#1c1d21',
    'aeroway-runway': '#3a3c42', 'aeroway-taxiway': '#2f3137', 'aeroway-runway-casing': 'rgba(0,0,0,0)',
    boundary_state: '#3a3b40', 'boundary_country_z0-4': '#3a3b40', 'boundary_country_z5-': '#3a3b40',
  };
  const LABEL_EN = ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];

  function restyle(style) {
    for (const l of style.layers) {
      l.paint = l.paint || {};
      if (FILL[l.id]) l.paint[FILL[l.id][0]] = FILL[l.id][1];
      if (LINE[l.id]) l.paint['line-color'] = LINE[l.id];
      delete l.paint['fill-pattern'];                        // patterned woods: a flat tint is cleaner
      if (l.layout && l.layout['icon-image'] && l.type === 'symbol' && !l.layout['text-field']) l.layout.visibility = 'none';
      if (l.type !== 'symbol' || !l.layout) continue;
      const tf = l.layout['text-field'];
      if (tf && JSON.stringify(tf).includes('name')) l.layout['text-field'] = LABEL_EN;  // English, no stacked Urdu
      if (l.id.startsWith('place_')) { l.paint['text-color'] = '#d8d8de'; l.paint['text-halo-color'] = 'rgba(20,21,24,0.85)'; l.paint['text-halo-width'] = 1.4; }
      else if (l.id === 'water_name') { l.paint['text-color'] = '#6a8db5'; l.paint['text-halo-color'] = 'rgba(13,27,44,0.8)'; }
      else if (l.id === 'highway_name_motorway') { l.paint['text-color'] = '#c4b58c'; }
      else if (l.id.startsWith('highway_name')) { l.paint['text-color'] = '#9d9fa6'; l.paint['text-halo-color'] = 'rgba(20,21,24,0.9)'; l.paint['text-halo-width'] = 1.2; }
    }
    return style;
  }

  function webglOK() {
    try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
  }
  function raster(map) {
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, className: 'tiles-dark-filter',
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
  }

  /** Adds the best available basemap. Resolves to 'vector' or 'raster'. */
  async function addBasemap(map) {
    if (root.maplibregl && L.maplibreGL && webglOK()) {
      try {
        const res = await fetch(STYLE_URL, { cache: 'no-cache' });
        if (!res.ok) throw new Error('style ' + res.status);
        const style = restyle(await res.json());
        L.maplibreGL({ style, attribution: ATTRIB, interactive: false }).addTo(map);
        return 'vector';
      } catch (e) { console.warn('Vector basemap unavailable, using raster fallback:', e); }
    }
    raster(map);
    return 'raster';
  }

  /** A fresh copy of the recoloured style, for a second map (the driving view). */
  let styleText = null;
  async function loadStyle() {
    if (!webglOK()) throw new Error('no WebGL');
    if (!styleText) {
      const res = await fetch(STYLE_URL);
      if (!res.ok) throw new Error('style ' + res.status);
      styleText = JSON.stringify(restyle(await res.json()));
    }
    return JSON.parse(styleText);
  }

  root.JadwalBasemap = { addBasemap, loadStyle };
})(typeof window !== 'undefined' ? window : globalThis);
