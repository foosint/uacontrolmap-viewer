/**
 * GPU unit symbols for Play mode — a MapLibre *custom layer* (public, version-stable API),
 * drawn into the map's own WebGL2 context and layer stack.
 *
 * Why: updating a GeoJSON source every frame goes through MapLibre's worker (re-tiling +
 * symbol placement) and arrives 1–3 frames late and uneven → visible stutter. Here every frame
 * is one instanced draw call: per unit a textured quad (milsymbol icon from a texture atlas)
 * at its interpolated position with its own opacity. ~1500 units cost well under 1 ms.
 *
 * Precision: positions are uploaded relative to a reference point (map centre, Web-Mercator
 * 0..1 computed in float64 on the CPU) so float32 stays sub-pixel even at high zoom.
 */
import type * as maplibregl from 'maplibre-gl';
import ms from 'milsymbol';
import { symbolStyle } from './mapLayers';

export interface GLUnit { uid: number; lon: number; lat: number; sidc: string; op: number; parked: boolean }

const VS = `#version 300 es
precision highp float;
uniform mat4 u_matrix;     // mercator (relative to reference) -> clip
uniform vec2 u_viewport;   // drawing-buffer size in px
uniform float u_scale;     // icon canvas px -> drawing-buffer px
in vec2 a_corner;          // per vertex: unit square corner
in vec3 a_pos;             // per instance: mercator offset from the reference point (+ terrain z)
in vec4 a_uv;              // per instance: atlas rect u0,v0,u1,v1
in vec2 a_size;            // per instance: icon size in canvas px
in float a_op;             // per instance: opacity
out vec2 v_uv;
out float v_op;
void main() {
  vec4 p = u_matrix * vec4(a_pos, 1.0);
  vec2 off = (a_corner - 0.5) * a_size * u_scale;
  p.xy += vec2(off.x, -off.y) * 2.0 / u_viewport * p.w;
  gl_Position = p;
  v_uv = mix(a_uv.xy, a_uv.zw, a_corner);
  v_op = a_op;
}`;

const FS = `#version 300 es
precision mediump float;
uniform sampler2D u_tex;
in vec2 v_uv;
in float v_op;
out vec4 o;
void main() {
  vec4 c = texture(u_tex, v_uv) * v_op;   // premultiplied alpha (as MapLibre blends)
  if (c.a < 0.004) discard;
  o = c;
}`;

const ATLAS = 2048;
const STRIDE = 10; // pos3 uv4 size2 op1
const EARTH_CIRC = 40075016.686; // m (MapLibre's earth circumference)
const ELEV_CACHE_MS = 500; // re-sample the DEM this often (tiles load / exaggeration changes)

/** Same zoom curve as the MapLibre 'units' icon-size (5→0.35, 7→0.5, 9→0.8, 13→1.1). */
function iconScale(z: number): number {
  const s: [number, number][] = [[5, 0.35], [7, 0.5], [9, 0.8], [13, 1.1]];
  if (z <= s[0][0]) return s[0][1];
  for (let i = 1; i < s.length; i++) {
    if (z <= s[i][0]) { const [z0, v0] = s[i - 1], [z1, v1] = s[i]; return v0 + ((v1 - v0) * (z - z0)) / (z1 - z0); }
  }
  return s[s.length - 1][1];
}

const mercX = (lon: number) => (lon + 180) / 360;
const mercY = (lat: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

interface AtlasEntry { u0: number; v0: number; u1: number; v1: number; w: number; h: number }

export class UnitsGLLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'play-units-gl';
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;

  private map?: maplibregl.Map;
  private gl?: WebGL2RenderingContext;
  private prog?: WebGLProgram;
  private vao?: WebGLVertexArrayObject;
  private cornerBuf?: WebGLBuffer;
  private instBuf?: WebGLBuffer;
  private tex?: WebGLTexture;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private atlas = document.createElement('canvas');
  private actx: CanvasRenderingContext2D;
  private entries = new Map<string, AtlasEntry>();
  private shelfX = 0;
  private shelfY = 0;
  private shelfH = 0;
  private atlasDirty = true;

  private units: GLUnit[] = [];
  private n = 0;
  private data = new Float32Array(STRIDE * 2048);
  /** 3D terrain: ground elevation (m, incl. exaggeration) per ~100 m cell, refreshed periodically. */
  private elev = new Map<number, number>();
  private elevAt = 0;

  /** Mercator z of the ground under (lon, lat), 0 without terrain. */
  private groundZ(map: maplibregl.Map, lon: number, lat: number): number {
    const key = Math.round((lon + 180) * 1000) * 1e6 + Math.round((lat + 90) * 1000);
    let m = this.elev.get(key);
    if (m === undefined) {
      m = map.queryTerrainElevation([lon, lat]) ?? 0;
      this.elev.set(key, m);
    }
    // metres -> mercator units at this latitude (as MercatorCoordinate.fromLngLat)
    return m / (EARTH_CIRC * Math.cos((lat * Math.PI) / 180));
  }

  constructor(private isDark: () => boolean) {
    this.atlas.width = this.atlas.height = ATLAS;
    this.actx = this.atlas.getContext('2d')!;
  }

  /** Units to draw on the next frame (array is read, not copied — caller may reuse objects). */
  setUnits(units: GLUnit[], n: number): void {
    this.units = units;
    this.n = n;
    this.map?.triggerRepaint();
  }

  /** CPU hit-test (for clicks while playing): nearest unit within ~12 px of the point. */
  pick(point: { x: number; y: number }): number | null {
    if (!this.map) return null;
    let best: number | null = null, bd = 14 * 14;
    for (let i = 0; i < this.n; i++) {
      const u = this.units[i];
      if (u.op < 0.3) continue;
      const p = this.map.project([u.lon, u.lat]);
      const d = (p.x - point.x) ** 2 + (p.y - point.y) ** 2;
      if (d < bd) { bd = d; best = u.uid; }
    }
    return best;
  }

  private entry(sidc: string): AtlasEntry {
    const dark = this.isDark();
    const key = (dark ? 'd:' : 'l:') + sidc;
    let e = this.entries.get(key);
    if (e) return e;
    const c = new ms.Symbol(sidc, symbolStyle(dark)).asCanvas(2);
    const w = Math.ceil(c.width), h = Math.ceil(c.height);
    if (this.shelfX + w + 2 > ATLAS) { this.shelfX = 0; this.shelfY += this.shelfH + 2; this.shelfH = 0; }
    if (this.shelfY + h + 2 > ATLAS) { // atlas full: start over (rare; icons are re-added lazily)
      this.entries.clear();
      this.actx.clearRect(0, 0, ATLAS, ATLAS);
      this.shelfX = this.shelfY = this.shelfH = 0;
    }
    const x = this.shelfX + 1, y = this.shelfY + 1;
    this.actx.drawImage(c, x, y);
    this.shelfX += w + 2;
    this.shelfH = Math.max(this.shelfH, h);
    e = { u0: x / ATLAS, v0: y / ATLAS, u1: (x + w) / ATLAS, v1: (y + h) / ATLAS, w, h };
    this.entries.set(key, e);
    this.atlasDirty = true;
    return e;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    const g = gl as WebGL2RenderingContext;
    this.gl = g;
    const sh = (type: number, src: string) => {
      const s = g.createShader(type)!;
      g.shaderSource(s, src);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = g.createProgram()!;
    g.attachShader(p, sh(g.VERTEX_SHADER, VS));
    g.attachShader(p, sh(g.FRAGMENT_SHADER, FS));
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(p) ?? 'link');
    this.prog = p;
    for (const u of ['u_matrix', 'u_viewport', 'u_scale', 'u_tex']) this.loc[u] = g.getUniformLocation(p, u);

    this.vao = g.createVertexArray()!;
    g.bindVertexArray(this.vao);
    this.cornerBuf = g.createBuffer()!;
    g.bindBuffer(g.ARRAY_BUFFER, this.cornerBuf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), g.STATIC_DRAW);
    const aCorner = g.getAttribLocation(p, 'a_corner');
    g.enableVertexAttribArray(aCorner);
    g.vertexAttribPointer(aCorner, 2, g.FLOAT, false, 0, 0);

    this.instBuf = g.createBuffer()!;
    g.bindBuffer(g.ARRAY_BUFFER, this.instBuf);
    const attr = (name: string, size: number, offset: number) => {
      const l = g.getAttribLocation(p, name);
      g.enableVertexAttribArray(l);
      g.vertexAttribPointer(l, size, g.FLOAT, false, STRIDE * 4, offset * 4);
      g.vertexAttribDivisor(l, 1);
    };
    attr('a_pos', 3, 0);
    attr('a_uv', 4, 3);
    attr('a_size', 2, 7);
    attr('a_op', 1, 9);
    g.bindVertexArray(null);

    this.tex = g.createTexture()!;
    this.atlasDirty = true;
  }

  onRemove(): void {
    const g = this.gl;
    if (g) {
      if (this.prog) g.deleteProgram(this.prog);
      if (this.vao) g.deleteVertexArray(this.vao);
      if (this.cornerBuf) g.deleteBuffer(this.cornerBuf);
      if (this.instBuf) g.deleteBuffer(this.instBuf);
      if (this.tex) g.deleteTexture(this.tex);
    }
    this.gl = undefined;
    this.map = undefined;
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: maplibregl.CustomRenderMethodInput): void {
    const g = gl as WebGL2RenderingContext;
    const map = this.map;
    if (!map || !this.prog || this.n === 0) return;

    // reference point = map centre (float64), positions uploaded relative to it
    const c = map.getCenter();
    const rx = mercX(c.lng), ry = mercY(c.lat);
    if (this.data.length < this.n * STRIDE) this.data = new Float32Array(this.n * STRIDE * 2);
    const d = this.data;
    const terrain = !!map.getTerrain();
    if (!terrain) this.elev.clear();
    else if (performance.now() - this.elevAt > ELEV_CACHE_MS) { this.elev.clear(); this.elevAt = performance.now(); }
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      const u = this.units[i];
      const e = this.entry(u.sidc);
      d[k++] = mercX(u.lon) - rx; d[k++] = mercY(u.lat) - ry;
      d[k++] = terrain ? this.groundZ(map, u.lon, u.lat) : 0;
      d[k++] = e.u0; d[k++] = e.v0; d[k++] = e.u1; d[k++] = e.v1;
      d[k++] = e.w; d[k++] = e.h;
      d[k++] = u.op * (u.parked ? 0.45 : 1);
    }

    g.useProgram(this.prog);
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, this.tex!);
    if (this.atlasDirty) {
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, this.atlas);
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      this.atlasDirty = false;
    }

    // matrix · translate(rx, ry): only the 4th column changes
    const m = args.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>;
    const mat = new Float32Array(16);
    for (let i = 0; i < 16; i++) mat[i] = m[i];
    for (let r = 0; r < 4; r++) mat[12 + r] = m[r] * rx + m[4 + r] * ry + m[12 + r];
    g.uniformMatrix4fv(this.loc.u_matrix, false, mat);
    g.uniform2f(this.loc.u_viewport, g.drawingBufferWidth, g.drawingBufferHeight);
    // icon canvases are rendered at 2x; scale like the MapLibre layer, in drawing-buffer px
    g.uniform1f(this.loc.u_scale, (iconScale(map.getZoom()) / 2) * map.getPixelRatio());
    g.uniform1i(this.loc.u_tex, 0);

    g.bindVertexArray(this.vao!);
    g.bindBuffer(g.ARRAY_BUFFER, this.instBuf!);
    g.bufferData(g.ARRAY_BUFFER, d.subarray(0, this.n * STRIDE), g.DYNAMIC_DRAW);
    g.disable(g.DEPTH_TEST);
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, this.n);
    g.bindVertexArray(null);
  }
}
