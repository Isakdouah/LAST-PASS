// Minneapolis in 3D, in local metres (x east, y up, z south; origin at the map centre).
// Far away: one big ground picture with every building footprint, road and lake, plus
// the crowd as dots computed on the graphics card from the city numbers.
// Close up: sharper ground tiles and real extruded buildings near the camera only,
// the simulated people as little figures, bullets as tracers, blood, fire and smoke.
import * as THREE from 'three';
import { det, GW, GH, CELL_X, CELL_Y, Session, places, blocked, roadNet, setSolidProps } from '../game/session';
import { lampSpots, nearOtherRoad, paved, treeSpotsJob } from './props';
import { buildLamps, buildTrees, propMaterial, TileTrees } from './propMeshes';
import { nearestRoad, pointAt } from '../sim/roadnet';
import { CAR_COLOURS, CAR_STYLES, carLightsGeometry, SIZE, VEHICLE_SCALE, vehicleGeometry, VKind } from './vehicles';
import { HEROES } from '../game/heroes';
import { dressingGeometry, dressingSpots } from './dressing';
import { bridgeGeometry, deckAt } from './bridges';
import { Rig } from './rig';
import { LightField, LIGHT_PARS, litBasic, MovingLight } from './lightfield';
import { heightAt, lifted, terrainUniforms, TERRAIN_PARS } from './terrain';
import { addHouse, box as hbox, Buf, fitHouse, K as HK } from './houses';
import { query, Shapes, TILE } from '../map/detail';
import { Kind, Role, Street } from '../sim/street';
import { Blaze, BURN } from '../sim/blaze';
import { asleepShare, outsideShare } from '../sim/outbreak';
import { drizzle } from '../game/weather';

const HALF_W = (GW * CELL_X) / 2;
const HALF_H = (GH * CELL_Y) / 2;
export const cellToLocal = (x: number, y: number, out = new THREE.Vector3(), up = 0) =>
  out.set(x * CELL_X - HALF_W, up, y * CELL_Y - HALF_H);
export const localToCell = (v: THREE.Vector3) => ({ x: (v.x + HALF_W) / CELL_X, y: (v.z + HALF_H) / CELL_Y });

const LOG_V = /* glsl */ `#include <common>
#include <logdepthbuf_pars_vertex>`;
const LOG_F = /* glsl */ `#include <common>
#include <logdepthbuf_pars_fragment>`;
const HASH = /* glsl */ `
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
`;

// ---------- the ground ----------
const GROUND_V = /* glsl */ `${LOG_V}
varying vec2 vUv; varying vec3 vW; varying float vTy;
${TERRAIN_PARS}
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
  vTy = terrH(w.xz);
  w.y += vTy;
  gl_Position = projectionMatrix * viewMatrix * w;
  #include <logdepthbuf_vertex>
}`;
const GROUND_F = /* glsl */ `${LOG_F}
uniform sampler2D map; uniform sampler2D over; uniform sampler2D overS;
uniform vec2 grid; uniform vec2 cellM; uniform float time; uniform float alpha; uniform float dots; uniform float thermal; uniform float areaFire;
uniform float edgeFade; uniform float deadView;
varying vec2 vUv; varying vec3 vW; varying float vTy;
${TERRAIN_PARS}
${HASH}
${LIGHT_PARS}
void main() {
  #include <logdepthbuf_fragment>
  vec2 cp = vec2(vW.x / cellM.x + grid.x * 0.5, vW.z / cellM.y + grid.y * 0.5);
  vec4 o = texture2D(over, (floor(cp) + 0.5) / grid);
  vec4 os = texture2D(overS, cp / grid);
  vec3 col = texture2D(map, vUv).rgb;
  // Hill shading: moonlight from the north-west on the real slopes, in hard steps.
  {
    float e = 14.0;
    float hx = terrH(vW.xz + vec2(e, 0.0)) - terrH(vW.xz - vec2(e, 0.0));
    float hz = terrH(vW.xz + vec2(0.0, e)) - terrH(vW.xz - vec2(0.0, e));
    vec3 n = normalize(vec3(-hx, 2.0 * e, -hz));
    float lit = dot(n, normalize(vec3(-0.6, 0.55, -0.6))) - 0.55 * 0.9;
    float sh = clamp(1.0 + lit * 2.2, 0.55, 1.35);
    sh = floor(sh * 8.0 + 0.5) / 8.0;
    if (terrOn > 0.5) col *= sh;
  }
  float dark = smoothstep(0.2, 0.8, os.a);
  // Water: a sky sheen toward the horizon and city light broken into ripples, the reflection
  // of lamps pulled toward you in long streaks.
  {
    vec3 tex0 = col;
    float water = step(0.09, tex0.b) * step(tex0.r * 1.9, tex0.b) * step(tex0.g * 1.3, tex0.b);
    if (water > 0.5 && thermal < 0.5) {
      vec3 vd = normalize(cameraPosition - vec3(vW.x, vTy, vW.z));
      float fres = pow(1.0 - clamp(vd.y, 0.0, 1.0), 3.0);
      col = mix(col, vec3(0.09, 0.11, 0.19), fres * 0.8);
      // A lamp's reflection is a streak running from it toward the viewer.
      vec2 dir = normalize(vd.xz + 1e-4);
      float lamp = 0.0;
      for (int k = 0; k < 6; k++) {
        vec2 luv = (vW.xz - dir * (6.0 + float(k) * 9.0) - lightBox.xy) / lightBox.zw;
        if (luv.x > 0.0 && luv.y > 0.0 && luv.x < 1.0 && luv.y < 1.0) lamp = max(lamp, texture2D(lampTex, luv).r * (1.0 - float(k) * 0.12));
      }
      lamp = lamp * lamp * (1.0 - dark) * 1.4;
      // Ripples: short bright dashes across the streak, drifting with the current.
      vec2 side = vec2(-dir.y, dir.x);
      float across = dot(vW.xz, side), along = dot(vW.xz, dir);
      float rip = step(0.55, h21(vec2(floor(along * 0.8 + time * 0.7), floor(across * 0.35))));
      col += vec3(1.0, 0.62, 0.30) * lamp * (0.25 + 0.9 * rip);
      col += vec3(0.5, 0.55, 0.7) * step(0.985, h21(floor(vW.xz * 0.7) + floor(time * 2.0))) * 0.08;
    }
  }
  // Power out: the sodium light is gone, only starlight.
  float warm = max(0.0, col.r - col.b);
  vec3 off = col - vec3(warm * 0.85, warm * 0.55, 0.0);
  col = mix(col, off * vec3(0.7, 0.75, 1.0), dark);
  // Fire light on the ground.
  // (Only from high up: close in, each burning building lights its own surroundings.)
  float f = os.r * areaFire;
  float flick = 0.8 + 0.2 * sin(time * 9.0 + cp.x * 3.0) * sin(time * 6.1 + cp.y * 2.0);
  col += vec3(0.9, 0.32, 0.06) * f * f * flick * 0.6;
  // Headlights and flashes on the ground (the lamp pools are painted in already).
  {
    vec2 luv = (vW.xz - lightBox.xy) / lightBox.zw;
    if (luv.x > 0.0 && luv.y > 0.0 && luv.x < 1.0 && luv.y < 1.0) {
      vec4 dt = texture2D(dynTex, luv);
      float dyn = floor(dt.r * 4.0 + 0.35) / 4.0;
      float fl = floor(dt.b * 4.0 + 0.35) / 4.0;
      col += vec3(1.0, 0.95, 0.82) * dyn * (0.12 + col * 2.5);
      col += vec3(1.0, 0.42, 0.12) * fl * (0.10 + col * 2.2);
    }
  }
  // The crowd as dots (where people are not simulated one by one).
  if (dots > 0.01) {
    vec2 sp = cp * 7.0;
    vec2 si = floor(sp);
    float h = h21(si), h2 = h21(si + 17.3);
    vec2 jit = vec2(sin(time * (1.0 + h * 2.0) + h * 30.0), cos(time * (1.3 + h2) + h2 * 30.0)) * 0.18;
    float r = length(fract(sp) - 0.5 - jit);
    float inDot = step(r, 0.2);
    float pDead = clamp(o.g * 2.2, 0.0, 0.9);
    float pLive = clamp(o.b * 1.6, 0.0, 0.9);
    vec3 dc = vec3(0.0); float a = 0.0;
    if (h < pDead) { dc = vec3(0.44, 0.86, 0.31); a = 1.0; }
    else if (h2 < pLive) { dc = vec3(0.88, 0.88, 0.84); a = 1.0; }
    col = mix(col, dc, inDot * a * dots);
  }
  // The spread, from high up: the dead as a green stain over the blocks they hold, brighter
  // where there are more of them, broken into a coarse shimmer so it reads as a crowd moving.
  if (deadView > 0.01 && thermal < 0.5) {
    float zn = os.g * 127.5; // the dead in this cell (smoothed)
    float a = clamp(sqrt(zn / 50.0), 0.0, 0.9);
    vec2 sp = floor(cp * 2.0);
    float sh = step(0.35, h21(sp + floor(time * 3.0 + h21(sp) * 3.0)));
    a *= 0.55 + 0.45 * sh;
    a = floor(a * 4.0 + 0.5) / 4.0; // hard steps, no smooth gradient (art rules)
    col = mix(col, vec3(0.38, 0.95, 0.27), a * deadView * step(0.4, zn));
  }
  if (thermal > 0.5) {
    col = vec3(0.06) + vec3(0.25) * f;
  }
  // Fade out at the map edge so the city melts into the globe.
  float e = min(min(cp.x, grid.x - cp.x), min(cp.y, grid.y - cp.y));
  float fade = mix(1.0, smoothstep(0.0, 14.0, e), edgeFade);
  if (thermal < 0.5) col = haze(col, vW);
  gl_FragColor = vec4(col, alpha * fade);
}`;

// ---------- buildings ----------
const BLD_V = /* glsl */ `${LOG_V}
attribute float aU; attribute float aSeed; attribute float aH; attribute float aK; attribute float aLift; attribute float aBid;
varying vec3 vW; varying vec3 vN; varying float vU; varying float vSeed; varying float vH; varying float vK; varying vec4 vBurn; varying float vY; varying vec4 vHold;
uniform float terrOn; uniform sampler2D burnTex; uniform sampler2D holdTex; uniform float burnW;
void main() {
  vU = aU; vSeed = aSeed; vH = aH; vN = normal; vK = aK;
  // This building's fire (blaze.ts): r heat, g char, b fallen in, a gutted shell.
  float bid = floor(aBid + 0.5);
  vBurn = texelFetch(burnTex, ivec2(int(mod(bid, burnW)), int(floor(bid / burnW))), 0);
  // A holdout (holdouts.ts): r lights on, g floors the dead hold (/32), b fighting, a = 1.
  vHold = texelFetch(holdTex, ivec2(int(mod(bid, burnW)), int(floor(bid / burnW))), 0);
  vec3 p = position;
  vY = p.y;
  if (vBurn.b > 0.0) {
    // Fallen in: a low heap of what it was, a bit askew.
    float j = fract(sin(dot(floor(p.xz * 0.7), vec2(12.9898, 78.233))) * 43758.5453);
    p.y = p.y * mix(1.0, 0.1 + 0.08 * j, vBurn.b);
    p.xz += (vec2(j, fract(j * 7.31)) - 0.5) * 0.8 * vBurn.b * step(0.3, position.y);
  }
  vec4 w = modelMatrix * vec4(p, 1.0); vW = w.xyz;
  // One lift per building (its lowest corner), walls carried 4 m into the ground on slopes.
  w.y += (aLift - (position.y < 0.01 ? 4.0 : 0.0)) * terrOn;
  gl_Position = projectionMatrix * viewMatrix * w;
  #include <logdepthbuf_vertex>
}`;
const BLD_F = /* glsl */ `${LOG_F}
uniform sampler2D over; uniform sampler2D overS; uniform vec2 grid; uniform vec2 cellM; uniform float time; uniform float thermal; uniform float areaFire;
varying vec3 vW; varying vec3 vN; varying float vU; varying float vSeed; varying float vH; varying float vK; varying vec4 vBurn; varying float vY; varying vec4 vHold;
${HASH}
${LIGHT_PARS}
void main() {
  #include <logdepthbuf_fragment>
  // The building's number, snapped so every pixel of a wall gets exactly the same value
  // (tiny interpolation errors, blown up by the hash, made windows sparkle).
  float seed = floor(vSeed * 1024.0 + 0.5) / 1024.0;
  vec2 cp = vec2(vW.x / cellM.x + grid.x * 0.5, vW.z / cellM.y + grid.y * 0.5);
  vec4 o = texture2D(over, (floor(cp) + 0.5) / grid);
  vec4 os = texture2D(overS, cp / grid);
  float dark = smoothstep(0.2, 0.8, os.a), fire = vBurn.r, glow = os.r * areaFire;
  float charv = vBurn.g, fallen = vBurn.b, shell = vBurn.a;
  float flick = 0.7 + 0.3 * sin(time * 11.0 + seed * 50.0) * sin(time * 7.3 + vW.y);
  // Building colours: brick, concrete, painted wood, by building.
  float k = fract(seed * 7.13);
  vec3 base = k < 0.33 ? vec3(0.42, 0.26, 0.20) : k < 0.66 ? vec3(0.46, 0.45, 0.43) : vec3(0.52, 0.47, 0.38);
  base *= 0.75 + 0.5 * fract(seed * 13.7);
  int kind = int(vK + 0.5);
  bool house = kind == 6;
  if (house || kind == 1 || kind == 2 || kind == 4) {
    // Houses: painted wood siding in Minneapolis colours, some brick.
    float j = fract(seed * 5.31);
    base = j < 0.18 ? vec3(0.46, 0.27, 0.20) : j < 0.34 ? vec3(0.80, 0.78, 0.72) : j < 0.46 ? vec3(0.80, 0.72, 0.50)
      : j < 0.58 ? vec3(0.56, 0.63, 0.70) : j < 0.70 ? vec3(0.55, 0.60, 0.48) : j < 0.80 ? vec3(0.64, 0.55, 0.43)
      : j < 0.90 ? vec3(0.32, 0.40, 0.33) : vec3(0.60, 0.60, 0.58);
  }
  vec3 col;
  bool roof = vN.y > 0.5 && kind != 2 && kind != 3 && kind != 4 && kind != 5;
  float side = 0.55 + 0.45 * max(0.0, dot(vN, normalize(vec3(-0.6, 0.0, -0.8))));
  float street = exp(-vW.y / 9.0) * (1.0 - dark);
  // Lamps, headlights: the light field up close; the old height-only glow further out.
  vec3 lightW = 0.26 * side + mix(0.8 * street * vec3(1.0, 0.68, 0.38), fieldLight(vW, dark) * 0.9, inField(vW));
  if (kind == 1) {
    // Shingles: rows every 30 cm, each a slightly different shade.
    float j = fract(seed * 9.17);
    vec3 sh = j < 0.3 ? vec3(0.30, 0.30, 0.32) : j < 0.55 ? vec3(0.36, 0.26, 0.20) : j < 0.8 ? vec3(0.27, 0.32, 0.28) : vec3(0.20, 0.20, 0.22);
    float row = floor(vW.y / 0.3);
    float tab = h21(vec2(row, floor((vW.x + vW.z) / 0.9 + row * 0.5)));
    col = sh * (0.8 + 0.25 * tab) * (step(0.12, fract(vW.y / 0.3)) * 0.25 + 0.75);
    col *= 0.45 + 0.12 * (1.0 - dark) + 0.35 * max(0.0, dot(vN, normalize(vec3(-0.6, 0.7, -0.8))));
  } else if (kind == 2) {
    col = vec3(0.78, 0.76, 0.70) * lightW; // white painted porch
  } else if (kind == 3) {
    col = vec3(0.40, 0.22, 0.17) * (0.8 + 0.2 * step(0.15, fract(vW.y / 0.25))) * (vN.y < -0.5 ? 0.25 : 1.0) * lightW;
  } else if (kind == 4) {
    float j = fract(seed * 3.7);
    col = (j < 0.3 ? vec3(0.45, 0.12, 0.10) : j < 0.55 ? vec3(0.12, 0.22, 0.16) : j < 0.75 ? vec3(0.12, 0.15, 0.28) : vec3(0.30, 0.20, 0.12)) * lightW * 1.3;
  } else if (kind == 5) {
    float awake = o.a < 0.19 ? o.a / 0.177 : 0.0;
    col = mix(vec3(0.15, 0.14, 0.12), vec3(1.0, 0.82, 0.5) * 1.4, step(h21(vec2(seed * 31.0, 1.0)), 0.25 + 0.6 * awake) * (1.0 - dark));
  } else if (roof) {
    // Flat roofs: grey gravel and tar seams, a little lit by the street glow.
    vec3 rb = mix(vec3(0.36, 0.35, 0.34), base, 0.35);
    float grit = h21(floor(vW.xz * 2.0));
    vec2 sm = abs(fract(vW.xz / 7.0) - 0.5);
    col = rb * (0.85 + 0.25 * grit) * (min(sm.x, sm.y) < 0.03 ? 0.7 : 1.0);
    col *= 0.36 + 0.08 * (1.0 - dark) + 0.25 * inField(vW) * dot(fieldLight(vW, dark), vec3(0.33));
  } else {
    // Light: dark-blue sky, sodium street light from below, a little side shading.
    // Faint skylight from the north-west so each face of a building reads differently.
    col = base * lightW;
    if (house) {
      // Lap siding (light lines every 25 cm) and a concrete foundation.
      col *= 0.86 + 0.14 * step(0.18, fract(vW.y / 0.25));
      if (vW.y < 0.55) col = vec3(0.36, 0.35, 0.33) * lightW;
    }
    // Windows on a grid: floors every 3.2 m (houses 2.9), columns every 2.8 m.
    float fh = vH < 9.0 ? 2.9 : 3.2;
    float cw = vH < 9.0 ? 3.6 : 2.8;
    float fl = floor(vW.y / fh), cl = floor(vU / cw);
    vec2 f = vec2(fract(vU / cw), fract(vW.y / fh));
    float win = step(0.28, f.x) * step(f.x, 0.72) * step(0.35, f.y) * step(f.y, 0.82) * step(1.0, vW.y) * step(vW.y, vH - 0.7);
    bool shop = false;
    if (!house && vH > 0.5) {
      // Bigger buildings: brick courses or concrete panels, a band at every floor, a
      // cornice at the top; about half have shop fronts on the ground floor.
      if (k < 0.33) col *= 0.88 + 0.12 * step(0.2, fract(vW.y / 0.3 + step(0.5, fract(vU / 0.9)) * 0.5));
      else col *= 0.92 + 0.08 * step(0.04, fract(vU / 3.0));
      if (fract(vW.y / fh) < 0.06 && vW.y > 2.0) col *= 0.75;
      if (vW.y > vH - 0.6) col = col * 1.3 + 0.02;
      shop = fract(seed * 3.31) < 0.5 && vH < 20.0;
      if (shop && vW.y < 3.6) {
        float sc = fract(vU / 4.2);
        win = step(0.08, sc) * step(sc, 0.92) * step(0.45, vW.y) * step(vW.y, 2.9);
        float door = step(0.9, h21(vec2(floor(vU / 4.2), seed)));
        if (door > 0.5) win *= step(sc, 0.4) + step(0.65, sc);
        if (vW.y > 2.9 && vW.y < 3.5) col = mix(vec3(0.5, 0.1, 0.08), vec3(0.1, 0.25, 0.4), step(0.5, fract(seed * 7.7))) * lightW * 1.4; // awning / sign band
      }
    }
    float r = h21(vec2(fl * 7.0 + seed * 91.0, cl));
    // Lit windows follow who is awake: houses wake up one by one as the news spreads.
    float awake = o.a < 0.19 ? o.a / 0.177 : 0.0;
    float lit = step(r, (0.06 + 0.5 * awake) * (1.0 - dark));
    if (shop && vW.y < 3.0) lit = step(0.35, h21(vec2(floor(vU / 4.2), seed * 3.0))) * (1.0 - dark); // shops leave lights on
    float flash = 0.0;
    if (vHold.a > 0.5) {
      // A holdout: most windows lit, or all dark when they hide. The floors the dead hold
      // are dark; on the floor they are fighting for, muzzle flashes window to window.
      float lost = floor(vHold.g * 32.0 + 0.5);
      float hf = floor(vW.y / fh);
      lit = vHold.r > 0.5 ? step(r, 0.7) * (1.0 - dark * 0.7) : 0.0;
      if (hf < lost) lit = 0.0;
      float tf = floor(time * 9.0);
      if (abs(hf - lost) < 0.5 || (vHold.b > 0.6 && abs(hf - lost - 1.0) < 0.5))
        flash = step(1.0 - 0.22 * vHold.b, h21(vec2(cl * 3.1 + hf * 17.0 + seed * 40.0, tf)));
    }
    vec3 glass = vec3(0.05, 0.06, 0.10);
    vec3 lamp = mix(vec3(1.0, 0.78, 0.42), vec3(0.75, 0.85, 1.0), step(0.85, h21(vec2(cl, fl + seed))));
    vec3 wc = mix(glass, lamp * (0.7 + 0.3 * r), lit);
    wc = mix(wc, vec3(1.0, 0.9, 0.55) * 1.8, flash); // muzzle flash: hot yellow-white
    // Burnt: the glass is gone, black holes. Burning: windows glow and flicker orange,
    // more of them as the fire takes the building (floor by floor, from the bottom).
    wc = mix(wc, vec3(0.02, 0.018, 0.016), step(0.35, charv));
    float reachUp = fire * (vH + 3.0) * 1.4;
    wc = mix(wc, vec3(1.0, 0.45, 0.1) * flick * (1.0 + 0.5 * fire), step(0.05, fire) * step(r, 0.25 + 0.75 * fire) * step(vW.y, reachUp + 1.0));
    if (house) {
      // White trim round each window.
      float trim = step(0.22, f.x) * step(f.x, 0.78) * step(0.29, f.y) * step(f.y, 0.88) * step(1.0, vW.y) * step(vW.y, vH - 0.6);
      col = mix(col, vec3(0.80, 0.78, 0.72) * lightW, trim * (1.0 - win));
    }
    col = mix(col, wc, win);
  }
  col += vec3(0.9, 0.3, 0.05) * glow * flick * (roof ? 0.4 : 0.5) * exp(-vW.y / 30.0);
  // Soot: walls go black from the windows up as it burns; a gutted shell has no roof left
  // (only a dark hole); a fallen house is a black heap with embers.
  float soot = clamp(charv * 1.3, 0.0, 1.0);
  col = mix(col, vec3(0.045, 0.04, 0.036) * (0.8 + 0.4 * h21(floor(vW.xz * 1.5) + floor(vW.y * 1.5))), soot * 0.9);
  if (shell > 0.5 && roof) col = vec3(0.015, 0.013, 0.012);
  if (fallen > 0.0) {
    float em = step(0.93, h21(floor(vW.xz * 2.0) + floor(time * 0.7 + h21(floor(vW.xz * 2.0)) * 5.0)));
    col = vec3(0.05, 0.045, 0.04) * (0.7 + 0.6 * h21(floor(vW.xz * 3.0))) + vec3(1.0, 0.35, 0.06) * em * 0.8;
  }
  // Its own fire lights the lower walls a little (the flames themselves are drawn as points).
  if (!roof) col += vec3(1.0, 0.4, 0.08) * fire * flick * 0.1 * exp(-vY / 8.0);
  if (thermal > 0.5) col = vec3(0.08 + 0.05 * float(roof)) + vec3(0.6) * fire;
  if (thermal < 0.5) col = haze(col, vW);
  gl_FragColor = vec4(col, 1.0);
}`;

// ---------- soft round points (smoke, flames, flashes) ----------
const PTS_V = /* glsl */ `${LOG_V}
attribute float aSize; attribute vec4 aCol;
varying vec4 vCol; varying float vSmoke; varying float vSeed; uniform float scale;
${TERRAIN_PARS}
void main() {
  vCol = aCol;
  // Smoke puffs come with a negative size (they are drawn as pixel billows, not soft dots).
  vSmoke = aSize < 0.0 ? 1.0 : 0.0;
  vSeed = fract(abs(aSize) * 7.13 + position.x * 0.37);
  float aSize = abs(aSize);
  vec4 pw = modelMatrix * vec4(position, 1.0);
  pw.y += terrH(pw.xz);
  vec4 mv = viewMatrix * pw;
  gl_PointSize = clamp(aSize * scale / -mv.z, 1.0, 96.0);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;
const PTS_F = /* glsl */ `${LOG_F}
varying vec4 vCol; varying float vSmoke; varying float vSeed;
float bayer2(vec2 p) { vec2 q = mod(floor(p), 2.0); return (q.x * 2.0 + abs(q.y * 3.0 - q.x * 2.0)) / 4.0; }
float bayer4(vec2 p) { return bayer2(p) * 0.25 + bayer2(floor(p * 0.5)); }
void main() {
  #include <logdepthbuf_fragment>
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c) * 2.0;
  if (vSmoke > 0.5) {
    // A billow: lumpy edge, darker underside, solid pixels that dissolve (dithered) as it thins.
    float ang = atan(c.y, c.x);
    float lump = 1.0 + 0.18 * sin(ang * 5.0 + vSeed * 40.0) + 0.1 * sin(ang * 9.0 - vSeed * 23.0);
    float rr = r * lump;
    if (rr > 1.0) discard;
    // One flat, hard-edged blob per puff (pixel art): where puffs overlap, the smoke is thicker.
    gl_FragColor = vec4(vCol.rgb, vCol.a);
    return;
  }
  if (vCol.a > 1.5) {
    // A flame tongue: hard-edged, narrow at the top, yellow core.
    float w = 0.5 * (0.35 + 0.65 * (1.0 - gl_PointCoord.y));
    if (abs(c.x) > w * 0.9 || gl_PointCoord.y < 0.05) discard;
    float core = step(abs(c.x), w * 0.35) * step(0.45, gl_PointCoord.y);
    gl_FragColor = vec4(mix(vCol.rgb, vec3(1.0, 0.92, 0.55), core), min(1.0, vCol.a - 2.0));
    return;
  }
  float a = vCol.a * (1.0 - smoothstep(0.6, 1.0, r));
  if (a < 0.02) discard;
  gl_FragColor = vec4(vCol.rgb, a);
}`;

function hash(n: number) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Tallest building per cell (metres), for flames on roofs. */
const cellHeight = (() => {
  const h = new Float32Array(GW * GH);
  const s = det.buildings;
  for (let k = 0; k < s.count; k++) {
    const cx = Math.floor((s.box[k * 4] + s.box[k * 4 + 2]) / 2), cy = Math.floor((s.box[k * 4 + 1] + s.box[k * 4 + 3]) / 2);
    if (cx >= 0 && cy >= 0 && cx < GW && cy < GH) h[cy * GW + cx] = Math.max(h[cy * GW + cx], s.meta[k]);
  }
  return h;
})();

interface Tile {
  key: number;
  /** Sharp ground: built only when the tile is close enough to need it. */
  ground: THREE.Mesh | null;
  /** Buildings (made a slice at a time, see bldJob). */
  bld: THREE.Group;
  bldDone: boolean;
  /** The job being worked on for this square, a slice per call. */
  gen: Generator<void, void> | null;
  genKind: string;
  cars: THREE.Mesh | null;
  carsDone: boolean;
  lampsDone: boolean;
  /** Bridge decks and piers (shown whenever the tile's buildings are). */
  bridges: THREE.Mesh | null;
  lamps: THREE.InstancedMesh | null;
  /** Built a moment after the tile (they take a few hundredths of a second). */
  trees: TileTrees | null;
  used: number;
}
const vehicleMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true });
const parkedMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true });
const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false, depthTest: false });

export interface CarSpot {
  x: number; // map cells
  y: number;
  angle: number; // radians about the up axis (model faces +z)
  /** Body style (see CAR_STYLES). */
  style: number;
  kind: VKind;
  colour: number;
}
/** Where parked cars stand along the kerbs of ordinary streets in a tile (not on freeways).
 *  A car is only placed if its whole footprint is clear of buildings (see vehicles.test.ts). */
export function parkedCarSpots(x0: number, y0: number): CarSpot[] {
  const s = det.roads;
  const out: CarSpot[] = [];
  for (const k of query(s, x0, y0, x0 + TILE, y0 + TILE)) {
    const wm = s.meta[k];
    if (wm < 7 || wm >= 15 || det.bridgeRoads.has(k)) continue;
    const o = s.off[k], n = s.off[k + 1] - o;
    for (let j = 0; j + 1 < n; j++) {
      const ax = s.xy[(o + j) * 2], ay = s.xy[(o + j) * 2 + 1];
      const bx = s.xy[(o + j + 1) * 2], by = s.xy[(o + j + 1) * 2 + 1];
      const lx = (bx - ax) * CELL_X, ly = (by - ay) * CELL_Y;
      const len = Math.hypot(lx, ly);
      if (len < 10) continue;
      const ux = lx / len, uy = ly / len;
      for (let d = 6; d < len - 6; d += 8.5) {
        for (const side of [-1, 1]) {
          const h = hash(k * 131 + j * 17 + Math.floor(d) * 7 + (side > 0 ? 3 : 0));
          if (h > 0.32) continue;
          const off = (wm / 2 - 1.3) * side;
          const cx = ax + (ux * d - uy * off) / CELL_X, cy = ay + (uy * d + ux * off) / CELL_Y;
          if (cx < x0 || cy < y0 || cx >= x0 + TILE || cy >= y0 + TILE) continue;
          const kind: VKind = h < 0.05 ? 'pickup' : 'car';
          const hl = (SIZE[kind].l * VEHICLE_SCALE) / 2, hw = (SIZE[kind].w * VEHICLE_SCALE) / 2;
          let clear = true;
          for (const [a, b] of [[hl, hw], [hl, -hw], [-hl, hw], [-hl, -hw], [0, 0]])
            if (blocked(cx + (ux * a - uy * b) / CELL_X, cy + (uy * a + ux * b) / CELL_Y)) clear = false;
          if (!clear) continue;
          // Not in a junction or on a crosswalk: keep clear of every other street.
          if (nearOtherRoad(k, cx, cy, 8.5)) continue;
          out.push({ x: cx, y: cy, angle: Math.atan2(ux, uy) + (h < 0.16 ? Math.PI : 0), kind, style: Math.floor(hash(k * 7 + j * 13 + d * 3) * CAR_STYLES), colour: CAR_COLOURS[Math.floor(hash(k * 3 + j * 11 + d) * CAR_COLOURS.length)] });
        }
      }
    }
  }
  return out;
}

// Parked cars are solid to people and bullets: a 10 m bucket map of their footprints, filled
// one map tile (and its neighbours) at a time on first use.
const parkedDone = new Set<number>();
const parkedB = new Map<number, { x: number; y: number; ux: number; uy: number; hl: number; hw: number }[]>();
const PB = 8; // buckets per cell (about 10 m)
export function parkedAt(x: number, y: number): boolean {
  const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const key = (ty + j) * 10000 + tx + i;
      if (parkedDone.has(key)) continue;
      parkedDone.add(key);
      for (const c of parkedCarSpots((tx + i) * TILE, (ty + j) * TILE)) {
        const sp = { x: c.x, y: c.y, ux: Math.sin(c.angle), uy: Math.cos(c.angle), hl: (SIZE[c.kind].l * VEHICLE_SCALE) / 2, hw: (SIZE[c.kind].w * VEHICLE_SCALE) / 2 };
        const r = (sp.hl + 0.5) / CELL_X;
        for (let by = Math.floor((c.y - r) * PB); by <= Math.floor((c.y + r) * PB); by++)
          for (let bx = Math.floor((c.x - r) * PB); bx <= Math.floor((c.x + r) * PB); bx++) {
            const k = by * 100000 + bx;
            (parkedB.get(k) ?? parkedB.set(k, []).get(k)!).push(sp);
          }
      }
    }
  const list = parkedB.get(Math.floor(y * PB) * 100000 + Math.floor(x * PB));
  if (!list) return false;
  for (const c of list) {
    const dx = (x - c.x) * CELL_X, dy = (y - c.y) * CELL_Y;
    if (Math.abs(dx * c.ux + dy * c.uy) < c.hl && Math.abs(-dx * c.uy + dy * c.ux) < c.hw) return true;
  }
  return false;
}
setSolidProps(parkedAt);

/** Run a step-by-step job to the end in one go. */
/** Width of the per-building fire picture (one texel per building). */
const BURN_W = 1024;
export function drain<T>(g: Generator<void, T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
const carCache = new Map<string, THREE.BufferGeometry>();
/** Parked cars for a tile, merged into one mesh with their shadows. */
function* parkedCars(x0: number, y0: number): Generator<void, THREE.BufferGeometry | null> {
  const spots = parkedCarSpots(x0, y0);
  yield;
  const dress = dressingSpots(x0, y0);
  yield;
  const list: THREE.BufferGeometry[] = [];
  for (let k = 0; k < dress.length; k += 8) {
    for (const g of dressingGeometry(dress, (x, y, o) => cellToLocal(x, y, o), k, Math.min(dress.length, k + 8))) list.push(g);
    yield;
  }
  if (!spots.length && !list.length) return null;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(VEHICLE_SCALE, VEHICLE_SCALE, VEHICLE_SCALE);
  const y = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  const shadow = new THREE.PlaneGeometry(SIZE.car.w * VEHICLE_SCALE * 1.15, SIZE.car.l * VEHICLE_SCALE * 1.05);
  shadow.rotateX(-Math.PI / 2);
  shadow.deleteAttribute('uv');
  shadow.deleteAttribute('normal');
  shadow.setAttribute('color', new THREE.BufferAttribute(new Float32Array(shadow.attributes.position.count * 3).fill(0.02), 3));
  let count = 0;
  for (const c of spots) {
    if (++count % 12 === 0) yield;
    q.setFromAxisAngle(y, c.angle);
    cellToLocal(c.x, c.y, p);
    const sh = shadow.clone();
    m.compose(new THREE.Vector3(p.x + 0.6, 0.04, p.z + 0.6), q, one);
    sh.applyMatrix4(m);
    list.unshift(sh);
    const key = c.kind + c.colour + '/' + c.style;
    if (!carCache.has(key)) carCache.set(key, vehicleGeometry(c.kind, c.colour, c.style));
    const g = carCache.get(key)!.clone();
    m.compose(p, q, sc);
    g.applyMatrix4(m);
    list.push(g);
  }
  yield;
  return mergeColoured(list);
}

function mergeColoured(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let nv = 0, ni = 0;
  for (const g of list) (nv += g.attributes.position.count), (ni += g.index ? g.index.count : g.attributes.position.count);
  const P = new Float32Array(nv * 3), C = new Float32Array(nv * 3), I = new Uint32Array(ni);
  let v = 0, i = 0;
  for (const g of list) {
    const p = g.attributes.position as THREE.BufferAttribute, c = g.attributes.color as THREE.BufferAttribute;
    if (p.itemSize === 3 && c.itemSize === 3 && p.array.length === p.count * 3 && c.array.length === c.count * 3 && !(p as any).isInterleavedBufferAttribute) {
      P.set(p.array as Float32Array, v * 3);
      C.set(c.array as Float32Array, v * 3);
    } else
      for (let k = 0; k < p.count; k++) {
        P[(v + k) * 3] = p.getX(k), P[(v + k) * 3 + 1] = p.getY(k), P[(v + k) * 3 + 2] = p.getZ(k);
        C[(v + k) * 3] = c.getX(k), C[(v + k) * 3 + 1] = c.getY(k), C[(v + k) * 3 + 2] = c.getZ(k);
      }
    if (g.index) for (let k = 0; k < g.index.count; k++) I[i++] = v + g.index.getX(k);
    else for (let k = 0; k < p.count; k++) I[i++] = v + k;
    v += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('color', new THREE.BufferAttribute(C, 3));
  out.setIndex(new THREE.BufferAttribute(I, 1));
  return out;
}

/** Thermal camera: the living glow, the dead are as cold as the street. */
const THERM = { warm: new THREE.Color(1, 1, 0.95), cold: new THREE.Color(0.1, 0.12, 0.2), cool: new THREE.Color(0.3, 0.3, 0.32) };
const COL = {
  living: new THREE.Color(0.88, 0.88, 0.84),
  scared: new THREE.Color(1.0, 0.72, 0.4),
  armed: new THREE.Color(0.38, 0.62, 1.0),
  police: new THREE.Color(0.2, 0.38, 0.95),
  dead: new THREE.Color(0.44, 0.86, 0.31),
  downed: new THREE.Color(0.3, 0.6, 0.22),
  sick: new THREE.Color(0.78, 0.86, 0.7), // bitten, hiding it: grey-green, shaking
  fallen: new THREE.Color(0.45, 0.08, 0.08),
};

export class CityLayer {
  scene = new THREE.Scene();
  overTex: THREE.DataTexture;
  private overSmooth: THREE.DataTexture;
  private over: Uint8Array;
  private burnTex: THREE.DataTexture;
  private burnData: Uint8Array;
  /** Buildings that have burnt (their state is copied into burnData). */
  private burnSeen = new Set<number>();
  private burnOf: Blaze | null = null;
  private burnT = 0;
  private holdTex: THREE.DataTexture;
  private holdData: Uint8Array;
  private holdT = 0;
  private shared: Record<string, THREE.IUniform>;
  private base: THREE.Mesh;
  private baseMat: THREE.ShaderMaterial;
  private bldMat: THREE.ShaderMaterial;
  private propMat: THREE.ShaderMaterial;
  /** Trees and lamps (1 = all; the auto quality may lower it). */
  treeDensity = 1;
  private tiles = new Map<number, Tile>();
  /** Sharper ground (about 3 px a metre) in a 3 x 3 cell patch round where we look, up close. */
  private nearGround: THREE.Mesh | null = null;
  private nearKey = '';
  private frameNo = 0;
  private agents: THREE.InstancedMesh;
  private rig: Rig | null = null;
  readonly light: LightField;
  /** Set each frame from the session: how far between street steps. */
  streetAlpha = 1;
  private litFrame = 0;
  private agentsB: THREE.InstancedMesh;
  private shadows: THREE.InstancedMesh;
  /** Cars people are driving away in (street level). */
  private cars: THREE.InstancedMesh[];
  /** Lit head- and taillights of cars on the move. */
  private carLights: THREE.InstancedMesh;
  private heroVeh = new Map<string, THREE.Mesh>();
  /** Squad cars, fire engines, ambulances (responders.ts), and their flashing light bars. */
  private unitIM = new Map<string, THREE.InstancedMesh>();
  private unitLights!: THREE.InstancedMesh;
  private heroFig = new Map<string, THREE.Mesh>();
  private selBox: THREE.LineSegments;
  /** The hero whose ID card is open (gets a thin box round them). */
  selected = '';
  private blood: THREE.InstancedMesh;
  private tracers: THREE.LineSegments;
  /** Patched heroes: where they are going (dashes on the ground). */
  private routeLine: THREE.LineSegments;
  private pts: THREE.Points;
  private ptsMat: THREE.ShaderMaterial;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3();
  /** Fade for the whole city (0 = invisible, high above). */
  alpha = 1;

  constructor() {
    this.over = new Uint8Array(GW * GH * 4);
    this.overTex = new THREE.DataTexture(this.over, GW, GH, THREE.RGBAFormat);
    this.overTex.magFilter = THREE.NearestFilter;
    this.overTex.minFilter = THREE.NearestFilter;
    this.overTex.flipY = false;
    this.overTex.needsUpdate = true;
    // The same numbers, smoothly blended between cells: for fire glow and power cuts.
    this.overSmooth = new THREE.DataTexture(this.over, GW, GH, THREE.RGBAFormat);
    this.overSmooth.magFilter = THREE.LinearFilter;
    this.overSmooth.minFilter = THREE.LinearFilter;
    this.overSmooth.flipY = false;
    this.overSmooth.needsUpdate = true;
    // Fire state per building (see BLD_V), uploaded a few times a second while things burn.
    this.burnData = new Uint8Array(BURN_W * Math.ceil(det.buildings.count / BURN_W) * 4);
    this.burnTex = new THREE.DataTexture(this.burnData, BURN_W, Math.ceil(det.buildings.count / BURN_W), THREE.RGBAFormat);
    this.burnTex.magFilter = this.burnTex.minFilter = THREE.NearestFilter;
    this.burnTex.flipY = false;
    this.burnTex.needsUpdate = true;
    this.holdData = new Uint8Array(this.burnData.length);
    this.holdTex = new THREE.DataTexture(this.holdData, BURN_W, Math.ceil(det.buildings.count / BURN_W), THREE.RGBAFormat);
    this.holdTex.magFilter = this.holdTex.minFilter = THREE.NearestFilter;
    this.holdTex.flipY = false;
    this.holdTex.needsUpdate = true;
    this.light = new LightField();
    this.shared = {
      ...this.light.uniforms(),
      over: { value: this.overTex },
      overS: { value: this.overSmooth },
      grid: { value: new THREE.Vector2(GW, GH) },
      cellM: { value: new THREE.Vector2(CELL_X, CELL_Y) },
      time: { value: 0 },
      thermal: { value: 0 },
      deadView: { value: 0 },
      areaFire: { value: 1 },
      burnTex: { value: this.burnTex },
      holdTex: { value: this.holdTex },
      burnW: { value: BURN_W },
      ...terrainUniforms(HALF_W, HALF_H),
    };
    // Whole-city ground picture, about 10 m per pixel.
    const c = document.createElement('canvas');
    c.width = GW * 8;
    c.height = GH * 8;
    drawGround(c.getContext('2d')!, 0, 0, GW, GH, 8);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 4;
    this.baseMat = this.groundMat(tex, 1);
    const g = new THREE.PlaneGeometry(GW * CELL_X, GH * CELL_Y, GW, GH); // a vertex every cell, lifted onto the ground
    g.rotateX(-Math.PI / 2); // lie flat; uv v=1 is north (top of the picture)
    this.base = new THREE.Mesh(g, this.baseMat);
    this.base.renderOrder = -10;
    this.scene.add(this.base);
    // Everything in the city is in the 'transparent' list so draw order is just renderOrder:
    // ground first (no depth), then buildings, people, tracers, smoke.
    this.bldMat = new THREE.ShaderMaterial({ vertexShader: BLD_V, fragmentShader: BLD_F, uniforms: this.shared, transparent: true });
    this.propMat = propMaterial(this.shared);
    // People: a little figure (body + head), lit from above by vertex shading.
    const mk = (geo: THREE.BufferGeometry) => {
      const im = new THREE.InstancedMesh(geo, litBasic(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true }), this.shared, 0.75), 2600);
      im.renderOrder = 1;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(2600 * 3), 3);
      im.frustumCulled = false;
      im.count = 0;
      this.scene.add(im);
      return im;
    };
    // Two poses, mid-step one way and the other: walkers flip between them.
    this.agents = mk(figureGeometry(1));
    this.agentsB = mk(figureGeometry(-1));
    const sg = new THREE.CircleGeometry(0.42, 8);
    sg.rotateX(-Math.PI / 2);
    this.shadows = new THREE.InstancedMesh(sg, shadowMat, 2600);
    this.shadows.renderOrder = -4;
    this.shadows.frustumCulled = false;
    this.shadows.count = 0;
    this.scene.add(this.shadows);
    // Cars on the move: one shape, many paint colours (multiplied in).
    litBasic(vehicleMat, this.shared, 0.5);
    litBasic(parkedMat, this.shared, 0.5, true); // parked cars and street furniture: every point on the ground
    lifted(shadowMat, this.shared);
    this.cars = [];
    for (let st = 0; st < CAR_STYLES; st++) {
      const im = new THREE.InstancedMesh(vehicleGeometry('car', 0xffffff, st), vehicleMat, 900);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(900 * 3), 3);
      im.frustumCulled = false;
      im.renderOrder = 0.6;
      im.count = 0;
      this.scene.add(im);
      this.cars.push(im);
    }
    this.carLights = new THREE.InstancedMesh(carLightsGeometry(), lifted(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true }), this.shared), 900);
    this.carLights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.carLights.frustumCulled = false;
    this.carLights.renderOrder = 0.65;
    this.carLights.count = 0;
    this.scene.add(this.carLights);
    // Responders: one instanced shape per kind, plus flashing lights on top.
    for (const [kind, vk, col] of [['police', 'squad', 0xffffff], ['fire', 'engine', 0xffffff], ['ems', 'ambulance', 0xf4f2ea]] as const) {
      const im = new THREE.InstancedMesh(vehicleGeometry(vk, col), vehicleMat, 120);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(120 * 3).fill(1), 3);
      im.frustumCulled = false;
      im.renderOrder = 0.6;
      im.count = 0;
      this.scene.add(im);
      this.unitIM.set(kind, im);
    }
    this.unitLights = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), lifted(new THREE.MeshBasicMaterial({ color: 0xffffff }), this.shared), 600);
    this.unitLights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.unitLights.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(600 * 3), 3);
    this.unitLights.frustumCulled = false;
    this.unitLights.renderOrder = 0.7;
    this.unitLights.count = 0;
    this.scene.add(this.unitLights);
    // Heroes: their vehicle and themselves, and a thin selection box.
    for (const h of HEROES) {
      const v = new THREE.Mesh(vehicleGeometry(h.vehicle.kind, h.vehicle.colour), vehicleMat);
      v.scale.setScalar(VEHICLE_SCALE);
      v.renderOrder = 0.6;
      v.visible = false;
      this.scene.add(v);
      this.heroVeh.set(h.id, v);
      const f = new THREE.Mesh(figureGeometry(0), lifted(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, color: 0xffe08a }), this.shared));
      f.scale.setScalar(2.0);
      f.renderOrder = 1;
      f.visible = false;
      this.scene.add(f);
      this.heroFig.set(h.id, f);
    }
    this.selBox = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), lifted(new THREE.LineBasicMaterial({ color: 0xffd640, transparent: true, depthTest: false }), this.shared));
    this.selBox.renderOrder = 6;
    this.selBox.visible = false;
    this.scene.add(this.selBox);
    const bg = new THREE.CircleGeometry(1, 6);
    bg.rotateX(-Math.PI / 2);
    this.blood = new THREE.InstancedMesh(bg, lifted(new THREE.MeshBasicMaterial({ color: 0x5a0e10, depthWrite: false, depthTest: false }), this.shared), 4000);
    this.blood.renderOrder = -5;
    this.blood.frustumCulled = false;
    this.blood.count = 0;
    this.scene.add(this.blood);
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4000 * 6), 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(4000 * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.tracers = new THREE.LineSegments(tg, lifted(new THREE.LineBasicMaterial({ vertexColors: true, transparent: true }), this.shared, true));
    this.tracers.renderOrder = 2;
    this.tracers.frustumCulled = false;
    this.scene.add(this.tracers);
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6000 * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.routeLine = new THREE.LineSegments(rg, lifted(new THREE.LineBasicMaterial({ color: 0xffd640, transparent: true, opacity: 0.9, depthTest: false }), this.shared, true));
    this.routeLine.renderOrder = 6;
    this.routeLine.frustumCulled = false;
    this.scene.add(this.routeLine);
    const pg = new THREE.BufferGeometry();
    const NP = 6000;
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NP * 3), 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(NP), 1).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('aCol', new THREE.BufferAttribute(new Float32Array(NP * 4), 4).setUsage(THREE.DynamicDrawUsage));
    this.ptsMat = new THREE.ShaderMaterial({
      vertexShader: PTS_V,
      fragmentShader: PTS_F,
      uniforms: { scale: { value: 300 }, ...terrainUniforms(HALF_W, HALF_H) },
      transparent: true,
      depthWrite: false,
      // Colour blends as usual; the picture's alpha is thinned where smoke and flames are,
      // so the outline pass (pixel.ts) draws no hard lines through the smoke.
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.pts = new THREE.Points(pg, this.ptsMat);
    this.pts.frustumCulled = false;
    this.pts.renderOrder = 5;
    this.scene.add(this.pts);
    const amb = places; // keep places import used for labels elsewhere
    void amb;
  }

  private groundMat(map: THREE.Texture, edgeFade: number) {
    return new THREE.ShaderMaterial({
      vertexShader: GROUND_V,
      fragmentShader: GROUND_F,
      uniforms: {
        ...this.shared,
        map: { value: map },
        alpha: { value: 1 },
        dots: { value: 0 },
        edgeFade: { value: edgeFade },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
  }

  /** Copy each building's fire into the picture (a few times a second while anything burns). */
  private updateBurn(s: Session, time: number) {
    const B = s.blaze;
    if (B !== this.burnOf) {
      this.burnOf = B;
      this.burnData.fill(0);
      this.burnSeen.clear();
      this.burnTex.needsUpdate = true;
    }
    if (!B.dirty || time - this.burnT < 0.25) return;
    this.burnT = time;
    B.dirty = false;
    for (const k of B.active) this.burnSeen.add(k);
    const d = this.burnData;
    for (const k of this.burnSeen) {
      d[k * 4] = Math.round(B.heat[k] * 255);
      d[k * 4 + 1] = Math.round(B.char[k] * 255);
      d[k * 4 + 2] = B.state[k] === BURN.fallen ? 255 : 0;
      d[k * 4 + 3] = B.state[k] === BURN.shell ? 255 : 0;
    }
    this.burnTex.needsUpdate = true;
  }

  /** Copy each holdout's lights, lost floors and fighting into the picture (4 times a second). */
  private updateHolds(s: Session, time: number) {
    if (time - this.holdT < 0.25 && time >= this.holdT) return;
    this.holdT = time;
    const d = this.holdData;
    let any = false;
    for (const h of s.holds.list) {
      const k = h.bid ?? -1;
      if (k < 0) continue;
      const j = k * 4;
      const v = h.state === 'fallen' || h.people < 1
        ? [0, 0, 0, 0]
        : [Math.round((h.lights ?? 1) * 255), Math.min(255, (h.lostFloors ?? 0) * 8), Math.round(Math.min(1, h.fight ?? 0) * 255), 255];
      if (d[j] !== v[0] || d[j + 1] !== v[1] || d[j + 2] !== v[2] || d[j + 3] !== v[3]) {
        d[j] = v[0], d[j + 1] = v[1], d[j + 2] = v[2], d[j + 3] = v[3];
        any = true;
      }
    }
    if (any) this.holdTex.needsUpdate = true;
  }

  /** Copy the city numbers into the overlay picture (fire, dead, living, power). */
  updateOverlay(s: Session) {
    const w = s.world, f = s.fires.fire, o = this.over;
    const asleep = asleepShare(s.env().hour);
    const outside = outsideShare(s.env().hour);
    for (let i = 0; i < GW * GH; i++) {
      const j = i * 4;
      o[j] = Math.min(255, f[i] * 255);
      o[j + 1] = Math.min(255, w.infected[i] * 2);
      // Living dots: only people outside (indoors you would not see them).
      o[j + 2] = Math.min(255, (w.healthy[i] * outside + w.moving[i]) * 1.2);
      // Alpha: 255 = power out; small values = how many windows are lit (people awake).
      const aware = w.aware[i];
      o[j + 3] = s.isDark(i) ? 255 : Math.round(45 * (1 - asleep * (1 - aware)));
    }
    const st = s.street;
    if (st)
      for (let li = 0; li < st.aware.length; li++) {
        const i = (st.y0 + Math.floor(li / st.w)) * GW + st.x0 + (li % st.w);
        if (o[i * 4 + 3] < 255) o[i * 4 + 3] = Math.round(45 * (1 - asleep * (1 - st.aware[li])));
      }
    this.overTex.needsUpdate = true;
    this.overSmooth.needsUpdate = true;
  }

  /**
   * Per frame. `camLocal` = camera position in local metres, `look` = ground point (cells)
   * the camera looks at, `d` = camera distance (km).
   */
  update(s: Session, camLocal: THREE.Vector3, look: { x: number; y: number }, d: number, time: number, screenH: number, fovDeg: number) {
    this.frameNo++;
    this.shared.time.value = time;
    this.updateBurn(s, time);
    this.updateHolds(s, time);
    // From high up a burning block shows as a glow; close in, only the buildings burn.
    this.shared.areaFire.value = THREE.MathUtils.smoothstep(d, 2.0, 4.0);
    this.baseMat.uniforms.alpha.value = this.alpha;
    // White dots (people outside) only fairly close; from higher up, the green spread.
    const dots = THREE.MathUtils.clamp((2.5 - d) / 1.5, 0, 1);
    this.shared.deadView.value = THREE.MathUtils.smoothstep(d, 1.0, 2.5);
    this.baseMat.uniforms.dots.value = dots;
    // Near tiles: sharper ground and real buildings within a radius that grows with height.
    const near = d < 7;
    const want = new Set<number>();
    const wantGround = new Set<number>();
    if (near) {
      const radiusM = THREE.MathUtils.clamp(d * 1000 * 1.6, 700, 4200);
      const tw = TILE * CELL_X, th = TILE * CELL_Y;
      // Centre between camera and look point, biased toward where we look.
      const cxm = look.x * CELL_X - HALF_W, czm = look.y * CELL_Y - HALF_H;
      const t0x = Math.floor((cxm - radiusM + HALF_W) / tw), t1x = Math.floor((cxm + radiusM + HALF_W) / tw);
      const t0y = Math.floor((czm - radiusM + HALF_H) / th), t1y = Math.floor((czm + radiusM + HALF_H) / th);
      const list: [number, number][] = [];
      for (let ty = Math.max(0, t0y); ty <= Math.min(Math.ceil(GH / TILE) - 1, t1y); ty++)
        for (let tx = Math.max(0, t0x); tx <= Math.min(Math.ceil(GW / TILE) - 1, t1x); tx++) {
          const mx = (tx + 0.5) * tw - HALF_W, mz = (ty + 0.5) * th - HALF_H;
          const dist = Math.hypot(mx - cxm, mz - czm);
          if (dist < radiusM + tw) list.push([ty * 1000 + tx, dist]);
        }
      list.sort((a, b) => a[1] - b[1]);
      const groundR = THREE.MathUtils.clamp(d * 1000 * 0.9, 500, 1600);
      // Building map squares is slow (a tenth of a second for some). Do the nearest first and
      // stop when this frame's share of time is used: the picture keeps moving while it loads.
      const t0 = performance.now();
      const budget = 6; // ms per frame
      let jobs = 0;
      const more = () => jobs === 0 || performance.now() - t0 < budget;
      for (const [key, dist] of list) {
        want.add(key);
        const close = dist < groundR + tw;
        if (close) wantGround.add(key);
        let tile = this.tiles.get(key);
        if (!tile && more()) {
          tile = this.buildTile(key);
          jobs++;
        }
        if (!tile) continue;
        tile.used = this.frameNo;
        // Each part of a square is a job done a slice at a time (one slice is a few ms).
        const work = (kind: string, cat: 'ground' | 'bld' | 'cars' | 'lamps' | 'trees', make: () => Generator<void, void>): boolean => {
          if (tile!.genKind !== kind) (tile!.gen = make()), (tile!.genKind = kind);
          while (more()) {
            jobs++;
            this.lapT = performance.now();
            const r = tile!.gen!.next();
            this.lap(cat);
            if (r.done) {
              tile!.gen = null;
              tile!.genKind = '';
              return true;
            }
          }
          return false;
        };
        if (!tile.bldDone && !work('bld', 'bld', () => this.bldJob(tile!))) continue;
        if (!close || d >= 3.5) {
          if (close && !tile.ground) work('ground', 'ground', () => this.groundJob(tile!));
          continue;
        }
        if (!tile.ground && !work('ground', 'ground', () => this.groundJob(tile!))) continue;
        if (!tile.carsDone && !work('cars', 'cars', () => this.carsJob(tile!))) continue;
        if (!tile.lampsDone && !work('lamps', 'lamps', () => this.lampsJob(tile!))) continue;
        if (!tile.trees && d < 3 && !work('trees', 'trees', () => this.treesJob(tile!))) continue;
      }
      this.tileJobs = jobs;
    }
    for (const [key, tile] of this.tiles) {
      const vis = want.has(key);
      if (tile.ground) tile.ground.visible = wantGround.has(key);
      tile.bld.visible = vis;
      if (tile.cars) tile.cars.visible = vis && d < 3;
      if (tile.bridges) tile.bridges.visible = vis;
      if (tile.lamps) tile.lamps.visible = vis && d < 3;
      if (tile.trees) for (const m of tile.trees.meshes) m.visible = vis && d < 3;
      if (tile.ground) {
        (tile.ground.material as THREE.ShaderMaterial).uniforms.dots.value = dots;
        (tile.ground.material as THREE.ShaderMaterial).uniforms.alpha.value = this.alpha;
      }
      if (!vis && this.frameNo - tile.used > 600) this.dropTile(tile);
    }
    this.propMat.uniforms.alpha.value = this.alpha;
    // Real light near where we look: lamps (when the field moves) and moving lights.
    if (d < 3) {
      const lv = cellToLocal(look.x, look.y, new THREE.Vector3());
      this.light.centre(lv.x, lv.z, (x0, z0, x1, z1) => {
        const a = localToCell(new THREE.Vector3(x0, 0, z0)), b = localToCell(new THREE.Vector3(x1, 0, z1));
        const out: { x: number; z: number }[] = [];
        const v = new THREE.Vector3();
        for (const l of lampSpots(a.x, a.y, b.x, b.y)) {
          cellToLocal(l.x, l.y, v);
          out.push({ x: v.x + Math.cos(l.arm) * 1.6, z: v.z + Math.sin(l.arm) * 1.6 });
        }
        return out;
      });
      if (++this.litFrame % 2 === 0) {
        const list: MovingLight[] = [];
        const st = s.street, v = new THREE.Vector3();
        if (st)
          for (const a of st.agents) {
            if (a.gone) continue;
            if (a.car === 1 && a.kind === Kind.Living) {
              cellToLocal(a.x, a.y, v);
              list.push({ x: v.x, z: v.z, dir: a.face, power: 0.95, reach: 28 });
            } else if (a.flash > 0) {
              cellToLocal(a.x, a.y, v);
              list.push({ x: v.x, z: v.z, dir: NaN, power: 1, reach: 8 });
            }
          }
        // Each burning building lights the street round it, flickering.
        const B = s.blaze, sh = det.buildings;
        for (const k of B.active) {
          const h = B.heat[k];
          if (h < 0.1) continue;
          const cx = (sh.box[k * 4] + sh.box[k * 4 + 2]) / 2, cy = (sh.box[k * 4 + 1] + sh.box[k * 4 + 3]) / 2;
          if (Math.abs(cx - look.x) > 4 || Math.abs(cy - look.y) > 4) continue;
          cellToLocal(cx, cy, v);
          const size = Math.max((sh.box[k * 4 + 2] - sh.box[k * 4]) * CELL_X, (sh.box[k * 4 + 3] - sh.box[k * 4 + 1]) * CELL_Y);
          const fl = 0.8 + 0.2 * Math.sin(time * 9 + k) * Math.sin(time * 5.3 + k * 0.7);
          list.push({ x: v.x, z: v.z, dir: NaN, power: Math.min(0.85, h) * fl, reach: 10 + Math.min(size, 40) * 0.45 + 10 * h, fire: true });
        }
        this.light.moving(list);
      }
    }
    // Haze beyond where we look (only near the ground; from high up the city stays clear).
    {
      const lv = cellToLocal(look.x, look.y, new THREE.Vector3());
      const D = camLocal.distanceTo(lv);
      this.light.hazeR.set(D * 1.05, D * 3.5, THREE.MathUtils.clamp((3 - d) / 2, 0, 1) * 0.6);
    }
    this.updateNearGround(look, d, dots);
    this.streetAlpha = s.streetAlpha;
    this.updateStreet(s.street, time, look, d);
    if (this.frameNo % 3 === 0) this.updateCanopy(s); // a third of frames is plenty for a fade
    this.updateHeroes(s, d, time);
    this.updateUnits(s, d, time);
    this.updateRoute(s, d, time);
    this.updatePoints(s, look, d, time);
    this.ptsMat.uniforms.scale.value = screenH / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
    void camLocal;
  }

  /** Where a hero is right now (local metres), for clicking and labels. null = not drawn. */
  heroPos(id: string): THREE.Vector3 | null {
    const f = this.heroFig.get(id), v = this.heroVeh.get(id);
    const lift = (p: THREE.Vector3) => {
      const c = localToCell(p);
      return p.clone().setY(2 + heightAt(c.x, c.y));
    };
    if (f && f.visible) return lift(f.position);
    if (v && v.visible) return lift(v.position);
    return null;
  }

  /** Dashed lines along the patched heroes' way: to the meeting point, then out of the city.
   *  The dashes crawl toward where they are going. */
  private updateRoute(s: Session, d: number, time: number) {
    const pos = this.routeLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const dash = Math.max(6, d * 14); // metres
    let n = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const line of s.linkLines()) {
      let phase = -((time * dash) % (dash * 2));
      for (let i = 1; i < line.length && n < 5990; i++) {
        cellToLocal(line[i - 1].x, line[i - 1].y, a, 3);
        cellToLocal(line[i].x, line[i].y, b, 3);
        const len = a.distanceTo(b);
        let t = phase;
        while (t < len && n < 5990) {
          const t0 = Math.max(0, t), t1 = Math.min(len, t + dash);
          if (t1 > t0) {
            arr.set([a.x + ((b.x - a.x) * t0) / len, 3, a.z + ((b.z - a.z) * t0) / len, a.x + ((b.x - a.x) * t1) / len, 3, a.z + ((b.z - a.z) * t1) / len], n * 6);
            n++;
          }
          t += dash * 2;
        }
        phase = t - len;
      }
    }
    this.routeLine.geometry.setDrawRange(0, n * 2);
    pos.needsUpdate = true;
  }

  /** Responders on the streets: the vehicle, and its lights flashing while it is working. */
  private updateUnits(s: Session, d: number, time: number) {
    const close = d < 6 && this.alpha > 0.3;
    const counts = new Map<string, number>();
    const L = this.unitLights;
    let nl = 0;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(VEHICLE_SCALE, VEHICLE_SCALE, VEHICLE_SCALE);
    const up = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color();
    if (close)
      for (const u of s.resp.units) {
        if (u.state === 'lost' && u.crew > 0) continue;
        const im = this.unitIM.get(u.kind)!;
        const k = counts.get(u.kind) ?? 0;
        if (k >= 120) continue;
        cellToLocal(u.x, u.y, v);
        // Model faces +z (south); angle is from +x (east) toward +y (south).
        q.setFromAxisAngle(up, Math.PI / 2 - u.face);
        m.compose(v, q, sc);
        im.setMatrixAt(k, m);
        // A lost unit stays where it stopped, dark.
        im.setColorAt(k, c.setScalar(u.state === 'lost' ? 0.45 : 1));
        counts.set(u.kind, k + 1);
        const working = u.state === 'out' || u.state === 'scene' || u.state === 'back';
        if (!working || nl > 590) continue;
        // Two lamps on the bar, alternating (police red/blue; fire and medics red/white).
        const top = u.kind === 'fire' ? 2.6 : u.kind === 'ems' ? 2.95 : 1.62;
        const fwd = u.kind === 'fire' ? 4.6 : u.kind === 'ems' ? 2.6 : -0.1;
        const phase = Math.floor(time * 6 + u.id) % 2;
        for (const side of [-1, 1]) {
          const on = (side < 0) === (phase === 0);
          const off = new THREE.Vector3(side * 0.35, top, fwd).applyQuaternion(q).multiplyScalar(VEHICLE_SCALE).add(v);
          m.compose(off, q, new THREE.Vector3(0.5, 0.25, 0.35).multiplyScalar(VEHICLE_SCALE));
          L.setMatrixAt(nl, m);
          if (u.kind === 'police') c.setHex(side < 0 ? 0xff2018 : 0x2a50ff);
          else c.setHex(side < 0 ? 0xff2018 : 0xfff4e0);
          if (!on) c.multiplyScalar(0.15);
          L.setColorAt(nl++, c);
        }
      }
    for (const [kind, im] of this.unitIM) {
      im.count = counts.get(kind) ?? 0;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    L.count = nl;
    L.instanceMatrix.needsUpdate = true;
    if (L.instanceColor) L.instanceColor.needsUpdate = true;
  }

  private updateHeroes(s: Session, d: number, time: number) {
    const close = d < 4 && this.alpha > 0.3;
    const y = new THREE.Vector3(0, 1, 0);
    let sel: THREE.Object3D | null = null;
    for (const h of HEROES) {
      const hs = s.heroState(h.id);
      const v = this.heroVeh.get(h.id)!, f = this.heroFig.get(h.id)!;
      if (!hs || !close) {
        v.visible = f.visible = false;
        continue;
      }
      const at = s.heroWhere(h.id, s.acc);
      cellToLocal(at.x, at.y, v.position);
      // Model faces +z (south); route angle is from +x (east) toward +y (south).
      v.quaternion.setFromAxisAngle(y, Math.PI / 2 - at.face);
      // Mai has no vehicle until the stranger's pickup stops for her.
      v.visible = !hs.out && !hs.riding && !(h.id === 'dorms' && (hs.escapeStart < 0 || hs.link));
      const onRoad = at.moving;
      f.visible = !hs.dead && !onRoad && !hs.out && !hs.riding;
      if (f.visible) {
        // Stand beside the vehicle door (or on the spot).
        const side = new THREE.Vector3(1, 0, 0).applyQuaternion(v.quaternion).multiplyScalar(v.visible ? 2.6 : 0);
        f.position.copy(v.position).add(side);
        f.quaternion.copy(v.quaternion);
        f.position.y = Math.abs(Math.sin(time * 2)) * 0.05;
      }
      if (this.thermal) (f.material as THREE.MeshBasicMaterial).color.setRGB(1, 1, 0.95);
      else (f.material as THREE.MeshBasicMaterial).color.setHex(0xffe08a);
      if (h.id === this.selected) sel = f.visible ? f : v.visible ? v : null;
    }
    // The selection box: thin, round the hero (or their vehicle on the road).
    this.selBox.visible = !!sel;
    if (sel) {
      const b = new THREE.Box3().setFromObject(sel);
      if (sel === this.heroFig.get(this.selected)) {
        const veh = this.heroVeh.get(this.selected)!;
        if (veh.visible) b.union(new THREE.Box3().setFromObject(veh));
      }
      b.expandByScalar(1.2);
      b.getCenter(this.selBox.position);
      b.getSize(this.selBox.scale);
      this.selBox.quaternion.identity();
      (this.selBox.material as THREE.LineBasicMaterial).opacity = 0.65 + 0.35 * Math.sin(time * 4);
    }
  }

  private updateNearGround(look: { x: number; y: number }, d: number, dots: number) {
    const on = d < 0.6;
    if (this.nearGround) this.nearGround.visible = on;
    if (!on) return;
    const NC = 3, PPC = 256;
    const x0 = Math.floor(look.x) - 1, y0 = Math.floor(look.y) - 1;
    const key = x0 + ',' + y0;
    if (!this.nearGround) {
      const c = document.createElement('canvas');
      c.width = c.height = NC * PPC;
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.NoColorSpace;
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.anisotropy = 4;
      const g = new THREE.PlaneGeometry(NC * CELL_X, NC * CELL_Y, NC * 12, NC * 12);
      g.rotateX(-Math.PI / 2);
      this.nearGround = new THREE.Mesh(g, this.groundMat(tex, 1));
      this.nearGround.renderOrder = -8;
      this.scene.add(this.nearGround);
    }
    const mat = this.nearGround.material as THREE.ShaderMaterial;
    mat.uniforms.dots.value = dots;
    mat.uniforms.alpha.value = this.alpha;
    if (key === this.nearKey) return;
    this.nearKey = key;
    const tex = mat.uniforms.map.value as THREE.CanvasTexture;
    const c = tex.image as HTMLCanvasElement;
    drawGround(c.getContext('2d')!, x0, y0, NC, NC, PPC);
    tex.needsUpdate = true;
    cellToLocal(x0 + NC / 2, y0 + NC / 2, this.nearGround.position);
  }

  /** Test bot: time spent building map squares, by part (ms, summed). */
  tileMs = { ground: 0, tex: 0, bld: 0, cars: 0, bridges: 0, lamps: 0, trees: 0, n: 0 };
  /** Map-square jobs done last frame. */
  tileJobs = 0;
  private lapT = 0;
  private lap(k: 'ground' | 'tex' | 'bld' | 'cars' | 'bridges' | 'lamps' | 'trees') {
    const t1 = performance.now();
    this.tileMs[k] += t1 - this.lapT;
    this.lapT = t1;
  }
  /** A map square's buildings and bridges (the ground, cars and lamps come when needed). */
  private buildTile(key: number): Tile {
    this.lapT = performance.now();
    this.tileMs.n++;
    const tx = key % 1000, ty = Math.floor(key / 1000);
    const x0 = tx * TILE, y0 = ty * TILE;
    const bld = new THREE.Group();
    this.scene.add(bld);
    this.lap('bld');
    const bgeo = bridgeGeometry(x0, y0, (x, y, o) => cellToLocal(x, y, o));
    let bridges: THREE.Mesh | null = null;
    if (bgeo) {
      bridges = new THREE.Mesh(bgeo, parkedMat);
      bridges.renderOrder = 0.3;
      this.scene.add(bridges);
    }
    this.lap('bridges');
    const tile: Tile = { key, ground: null, bld, bldDone: false, gen: null, genKind: '', cars: null, carsDone: false, bridges, lamps: null, lampsDone: false, trees: null, used: this.frameNo };
    this.tiles.set(key, tile);
    return tile;
  }
  /** A square's buildings, a few at a time, into one mesh (one draw call per square). */
  private *bldJob(tile: Tile): Generator<void, void> {
    const acc = newBldAcc();
    yield* addBuildings(acc, det.buildings, (tile.key % 1000) * TILE, Math.floor(tile.key / 1000) * TILE, TILE, TILE);
    yield;
    const bg = yield* bldGeometryJob(acc);
    if (bg) {
      const m = new THREE.Mesh(bg, this.bldMat);
      m.renderOrder = 0;
      tile.bld.add(m);
    }
    tile.bldDone = true;
  }
  /** Sharp ground painted at about 1 m per pixel, a sixteenth of the square per slice. */
  private *groundJob(tile: Tile): Generator<void, void> {
    const x0 = (tile.key % 1000) * TILE, y0 = Math.floor(tile.key / 1000) * TILE;
    const PPC = 80; // pixels per cell: about 1 m per pixel
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = TILE * PPC;
    const g = canvas.getContext('2d')!;
    const n = 4, part = TILE / n;
    for (let q = 0; q < n * n; q++) {
      const qx = (q % n) * part, qy = Math.floor(q / n) * part;
      g.save();
      g.beginPath();
      g.rect(qx * PPC, qy * PPC, part * PPC, part * PPC);
      g.clip();
      g.translate(qx * PPC, qy * PPC);
      drawGround(g, x0 + qx, y0 + qy, part, part, PPC);
      g.restore();
      yield;
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 4;
    tex.magFilter = THREE.NearestFilter; // crisp texels up close: pixel art, not blur
    const pg = new THREE.PlaneGeometry(TILE * CELL_X, TILE * CELL_Y, TILE * 6, TILE * 6);
    pg.rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(pg, this.groundMat(tex, 1));
    cellToLocal(x0 + TILE / 2, y0 + TILE / 2, ground.position);
    ground.renderOrder = -9;
    ground.visible = false;
    this.scene.add(ground);
    tile.ground = ground;
  }
  private *carsJob(tile: Tile): Generator<void, void> {
    const cg = yield* parkedCars((tile.key % 1000) * TILE, Math.floor(tile.key / 1000) * TILE);
    tile.carsDone = true;
    if (cg) {
      tile.cars = new THREE.Mesh(cg, parkedMat);
      tile.cars.renderOrder = 0.5;
      tile.cars.visible = false;
      this.scene.add(tile.cars);
    }
  }
  private *lampsJob(tile: Tile): Generator<void, void> {
    const x0 = (tile.key % 1000) * TILE, y0 = Math.floor(tile.key / 1000) * TILE;
    tile.lamps = buildLamps(lampSpots(x0, y0), this.propMat, (x, y, o) => cellToLocal(x, y, o));
    tile.lampsDone = true;
    if (tile.lamps) (tile.lamps.visible = false), this.scene.add(tile.lamps);
  }
  private *treesJob(tile: Tile): Generator<void, void> {
    const spots = yield* treeSpotsJob(tile.key % 1000 * TILE, Math.floor(tile.key / 1000) * TILE, this.treeDensity);
    yield;
    tile.trees = buildTrees(spots, this.propMat, (x, y, o) => cellToLocal(x, y, o));
    for (const m of tile.trees.meshes) this.scene.add(m);
  }

  private dropTile(t: Tile) {
    if (t.ground) {
      this.scene.remove(t.ground);
      t.ground.geometry.dispose();
      const m = t.ground.material as THREE.ShaderMaterial;
      m.uniforms.map.value.dispose();
      m.dispose();
    }
    {
      this.scene.remove(t.bld);
      for (const m of t.bld.children) (m as THREE.Mesh).geometry.dispose();
    }
    if (t.bridges) {
      this.scene.remove(t.bridges);
      t.bridges.geometry.dispose();
    }
    if (t.cars) {
      this.scene.remove(t.cars);
      t.cars.geometry.dispose();
    }
    if (t.lamps) {
      this.scene.remove(t.lamps);
      t.lamps.geometry.dispose();
      t.lamps.dispose();
    }
    if (t.trees)
      for (const m of t.trees.meshes) {
        this.scene.remove(m);
        m.geometry.dispose();
        m.dispose();
      }
    this.tiles.delete(t.key);
  }

  private updateStreet(st: Street | null, time: number, look: { x: number; y: number }, d: number) {
    const A = this.agents, A2 = this.agentsB, SH = this.shadows;
    if (!this.rig) this.rig = new Rig(this.scene, this.shared);
    const rig = this.rig;
    rig.begin();
    if (!st) {
      rig.end();
      A.count = 0;
      A2.count = 0;
      SH.count = 0;
      for (const im of this.cars) im.count = 0;
      this.carLights.count = 0;
      this.blood.count = 0;
      (this.tracers.geometry as THREE.BufferGeometry).setDrawRange(0, 0);
      return;
    }
    // People drawn bigger than life so you can read them from far; closer to true size up close.
    const FIG = THREE.MathUtils.clamp(1.6 + d * 1.6, 1.6, 2.0);
    // Up close everyone within this ring is built from moving parts (see rig.ts).
    const rigR = d < 0.35 ? Math.min(150, d * 1000) : 0;
    let n = 0, n2 = 0, ns = 0;
    const m = this.tmpM, q = this.tmpQ, p = this.tmpV, sc = this.tmpS;
    const one = new THREE.Vector3(1, 1, 1), sp = new THREE.Vector3(), q0 = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0), xAxis = new THREE.Vector3(1, 0, 0);
    const ncs = new Array(CAR_STYLES).fill(0);
    let nc = 0, nl = 0;
    const cc = new THREE.Color();
    const putCar = (uid: number, mat: THREE.Matrix4, col: THREE.Color) => {
      const st = Math.floor(hash(uid * 131 + 7) * CAR_STYLES), im = this.cars[st];
      im.setMatrixAt(ncs[st], mat);
      im.setColorAt(ncs[st], col);
      ncs[st]++;
      nc++;
    };
    const al = this.streetAlpha;
    for (let k = 0; k < st.agents.length && n + n2 < 2600; k++) {
      const a = st.agents[k];
      // Between the last two steps (big jumps, like getting in a car, are not slid).
      const jx = a.x - a.px, jy = a.y - a.py;
      if (jx * jx + jy * jy < 0.003) cellToLocal(a.px + jx * al, a.py + jy * al, p);
      else cellToLocal(a.x, a.y, p);
      // On a bridge deck: raise them from the ground (under it) up to the deck.
      const car = a.car === 1;
      const dk = deckAt(a.x, a.y, car ? Math.cos(a.face) : a.vx, car ? Math.sin(a.face) : a.vy);
      const dl = dk === null ? 0 : dk - heightAt(a.x, a.y);
      if (a.kind === Kind.Living && a.car === 1) {
        // Driving away: a car, facing the way it goes.
        if (nc < 900) {
          q.setFromAxisAngle(yAxis, -a.face + Math.PI / 2);
          p.y = (0) + dl;
          m.compose(p, q, sc.set(VEHICLE_SCALE, VEHICLE_SCALE, VEHICLE_SCALE));
          cc.setHex(CAR_COLOURS[Math.floor(hash(a.uid * 977) * CAR_COLOURS.length)]);
          putCar(a.uid, m, this.thermal ? THERM.warm : cc);
          if (!this.thermal) this.carLights.setMatrixAt(nl++, m);
        }
        continue;
      }
      if (rigR > 0 && !rig.full && Math.hypot((a.x - look.x) * CELL_X, (a.y - look.y) * CELL_Y) < rigR) {
        if (ns < 2600 && a.kind !== Kind.Fallen) {
          sp.set(p.x + 0.4, 0.03 + dl, p.z + 0.4);
          m.compose(sp, q0, one.set(FIG * 0.8, 1, FIG * 0.8));
          SH.setMatrixAt(ns++, m);
        }
        p.y = (0) + dl;
        const th = this.thermal ? (a.kind === Kind.Living ? THERM.warm : a.kind === Kind.Dead ? THERM.cold : THERM.cool) : null;
        rig.add(a, p, -a.face + Math.PI / 2, FIG, time, th);
        continue;
      }
      let c = COL.living;
      let flip = false;
      const lying = a.kind === Kind.Fallen || (a.kind === Kind.Dead && a.down > 0) || (a.kind === Kind.Living && (a.turn >= 0 || a.held > 0)) || (a.kind === Kind.Dead && !!a.hold);
      if (lying) {
        q.setFromAxisAngle(yAxis, a.face);
        q.multiply(new THREE.Quaternion().setFromAxisAngle(xAxis, Math.PI / 2));
        p.y = (0.25) + dl;
        c = a.kind === Kind.Fallen ? COL.fallen : a.kind === Kind.Living ? (a.turn >= 0 ? COL.sick : COL.living) : a.hold ? COL.dead : COL.downed;
      } else {
        // Face where they are going (sim angles: x east, y south, same as our x and z).
        q.setFromAxisAngle(yAxis, -a.face + Math.PI / 2);
        const moving = Math.hypot(a.vx, a.vy) > 0.0001;
        p.y = (moving ? Math.abs(Math.sin(time * 14 + k)) * 0.12 : 0) + dl;
        // Walkers alternate between the two stride poses; the dead run faster and wilder.
        flip = moving && Math.floor(time * (a.kind === Kind.Dead ? 9 : 6) + hash(k) * 2) % 2 === 1;
        if (ns < 2600) {
          sp.set(p.x + 0.5, 0.03 + dl, p.z + 0.5);
          m.compose(sp, q0, one.set(FIG * 0.9, 1, FIG * 0.9));
          SH.setMatrixAt(ns++, m);
        }
        if (a.kind === Kind.Dead && a.lunge > 0) {
          // Leaping: thrown forward.
          q.multiply(new THREE.Quaternion().setFromAxisAngle(xAxis, 0.8));
          p.y = (0.4) + dl;
          flip = true;
        } else if (a.kind === Kind.Dead && a.crawl) {
          // Crawling: low to the ground, dragging itself.
          q.multiply(new THREE.Quaternion().setFromAxisAngle(xAxis, 1.25));
          p.y = (0.2) + dl;
          flip = false;
        }
        if (a.kind === Kind.Dead) c = COL.dead;
        else if (a.turn >= 0) c = COL.sick;
        else if (a.role === Role.Police) c = COL.police;
        else if (a.armed && a.ammo > 0) c = COL.armed;
        else if (a.fear > 0.5) c = COL.scared;
      }
      if (this.thermal) c = a.kind === Kind.Living ? THERM.warm : a.kind === Kind.Dead ? THERM.cold : THERM.cool;
      sc.set(FIG, FIG, FIG);
      m.compose(p, q, sc);
      if (flip) {
        A2.setMatrixAt(n2, m);
        A2.setColorAt(n2, c);
        n2++;
      } else {
        A.setMatrixAt(n, m);
        A.setColorAt(n, c);
        n++;
      }
    }
    for (const M of [A, A2]) {
      M.count = M === A ? n : n2;
      M.instanceMatrix.needsUpdate = true;
      if (M.instanceColor) M.instanceColor.needsUpdate = true;
    }
    SH.count = ns;
    SH.instanceMatrix.needsUpdate = true;
    rig.end();
    // Wrecks: crashed cars burnt dark and knocked askew, abandoned ones dimmed, all where they stopped.
    for (const w of st.wrecks) {
      if (nc >= 900) break;
      cellToLocal(w.x, w.y, p);
      p.y = 0;
      q.setFromAxisAngle(yAxis, -w.face + Math.PI / 2 + (w.crashed ? (hash(w.uid) - 0.5) * 0.9 : 0));
      m.compose(p, q, sc.set(VEHICLE_SCALE, VEHICLE_SCALE, VEHICLE_SCALE));
      if (this.thermal) cc.copy(w.burn > 0 ? THERM.warm : THERM.cool);
      else if (w.crashed) cc.setHex(w.burn > 0 ? 0x3a2a20 : 0x2a2622);
      else cc.setHex(CAR_COLOURS[Math.floor(hash(w.uid * 977) * CAR_COLOURS.length)]).multiplyScalar(0.55);
      putCar(w.uid, m, cc);
    }
    this.cars.forEach((im, i) => {
      im.count = ncs[i];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });
    this.carLights.count = nl;
    this.carLights.instanceMatrix.needsUpdate = true;
    // Blood on the ground.
    const B = this.blood;
    const nb = Math.min(4000, st.blood.length);
    for (let k = 0; k < nb; k++) {
      const b = st.blood[st.blood.length - nb + k];
      cellToLocal(b.x, b.y, p);
      p.y = 0.05;
      const r = 0.8 + hash(k * 7 + 3) * 1.2;
      sc.set(r, 1, r * (0.6 + hash(k) * 0.6));
      q.setFromAxisAngle(yAxis, hash(k * 13) * 6.28);
      m.compose(p, q, sc);
      B.setMatrixAt(k, m);
    }
    B.count = nb;
    B.instanceMatrix.needsUpdate = true;
    // Tracers: from where the bullet was to where it is, a bit longer so you see it.
    const tg = this.tracers.geometry as THREE.BufferGeometry;
    const pos = tg.attributes.position as THREE.BufferAttribute;
    const col = tg.attributes.color as THREE.BufferAttribute;
    let nt = 0;
    for (const b of st.bullets) {
      if (nt >= 4000) break;
      const ax = b.x - (b.x - b.px) * 2.5, ay = b.y - (b.y - b.py) * 2.5;
      cellToLocal(ax, ay, p);
      pos.setXYZ(nt * 2, p.x, 1.4 * FIG * 0.8, p.z);
      cellToLocal(b.x, b.y, p);
      pos.setXYZ(nt * 2 + 1, p.x, 1.4 * FIG * 0.8, p.z);
      col.setXYZ(nt * 2, 0.6, 0.4, 0.1);
      col.setXYZ(nt * 2 + 1, 1.0, 0.95, 0.6);
      nt++;
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    tg.setDrawRange(0, nt * 2);
  }

  /** Smoke, flames, muzzle flashes and bullet puffs as soft points. */
  private updatePoints(s: Session, look: { x: number; y: number }, d: number, time: number) {
    const g = this.pts.geometry as THREE.BufferGeometry;
    const pos = g.attributes.position as THREE.BufferAttribute;
    const size = g.attributes.aSize as THREE.BufferAttribute;
    const col = g.attributes.aCol as THREE.BufferAttribute;
    const max = pos.count;
    let n = 0;
    const p = this.tmpV;
    const add = (x: number, y: number, z: number, sz: number, r: number, gg: number, b: number, a: number) => {
      if (n >= max) return;
      pos.setXYZ(n, x, y, z);
      size.setX(n, sz);
      col.setXYZ(n, r, gg, b);
      col.setW(n, a);
      n++;
    };
    if (this.alpha > 0.05) {
      // Smoke plumes from the sim (near the camera).
      for (const sm of s.smoke) {
        cellToLocal(sm.x, sm.y, p);
        const life = sm.age / sm.life;
        const fade = Math.min(1, sm.age / 3) * (1 - life * life);
        const shade = 0.2 + 0.1 * hash(Math.floor(sm.x * 1000) + Math.floor(sm.y * 1000) * 7);
        // Fire light from below on young smoke; old smoke is ash grey-brown.
        const lit = Math.max(0, 1 - (sm.alt - 4) / (12 + 22 * sm.heat)) * sm.heat;
        add(p.x, sm.alt, p.z, -(6 + sm.age * 0.9 + 6 * sm.heat), shade * 1.1 + lit * 0.5, shade * 1.02 + lit * 0.17, shade * 0.95 + lit * 0.03, 0.55 * fade * this.alpha);
      }
      // Gunfire inside a holdout: flashes in the windows of the floor being fought for.
      for (const h of s.holds.list) {
        const f = h.fight ?? 0;
        if (f < 0.2 || h.state === 'fallen' || (h.bid ?? -1) < 0) continue;
        if (Math.hypot(h.x - look.x, h.y - look.y) > Math.max(6, d * 10)) continue;
        const sh = det.buildings, k = h.bid!;
        const x0 = sh.box[k * 4], y0 = sh.box[k * 4 + 1], x1 = sh.box[k * 4 + 2], y1 = sh.box[k * 4 + 3];
        const fh = sh.meta[k] < 9 ? 2.9 : 3.2;
        const fl = Math.min(h.lostFloors ?? 0, Math.max(0, Math.floor(sh.meta[k] / fh) - 1));
        const shots = Math.round(f * 5);
        for (let j = 0; j < shots; j++) {
          if (Math.random() > 0.5) continue;
          // A point on the outline of the building, at that floor.
          const u = Math.random(), side = Math.floor(Math.random() * 4);
          const cx = side === 0 ? x0 + (x1 - x0) * u : side === 1 ? x1 : side === 2 ? x0 + (x1 - x0) * u : x0;
          const cy = side === 0 ? y0 : side === 1 ? y0 + (y1 - y0) * u : side === 2 ? y1 : y0 + (y1 - y0) * u;
          cellToLocal(cx, cy, p);
          add(p.x, fl * fh + 1.6, p.z, 2.2, 1.0, 0.92, 0.6, 1.0);
          add(p.x, fl * fh + 1.6, p.z, 5, 1.0, 0.8, 0.4, 0.3);
        }
      }
      // SOS from a holdout roof: a flashlight, dot dot dot, dash dash dash, dot dot dot.
      const SOS = '10101000111011101110001010100000000';
      const on = SOS[Math.floor(time / 0.22) % SOS.length] === '1';
      for (const h of s.holds.list) {
        if (!h.sos || h.state === 'fallen' || (h.bid ?? -1) < 0 || !on) continue;
        if (Math.hypot(h.x - look.x, h.y - look.y) > Math.max(8, d * 12)) continue;
        const sh = det.buildings, k = h.bid!;
        cellToLocal((sh.box[k * 4] + sh.box[k * 4 + 2]) / 2, (sh.box[k * 4 + 1] + sh.box[k * 4 + 3]) / 2, p);
        add(p.x, sh.meta[k] + 1.6, p.z, Math.max(3, d * 10), 1.0, 1.0, 0.92, 1.0);
        add(p.x, sh.meta[k] + 1.6, p.z, Math.max(12, d * 40), 1.0, 0.95, 0.8, 0.22);
      }
      // Flames on each burning building near where we look: out of the windows while it
      // takes hold, through the roof when it is flat out.
      const R = THREE.MathUtils.clamp(d * 14, 6, 40);
      const B = s.blaze, sh = det.buildings;
      for (const k of B.active) {
        const h = B.heat[k];
        if (h < 0.08) continue;
        const bx0 = sh.box[k * 4], by0 = sh.box[k * 4 + 1], bx1 = sh.box[k * 4 + 2], by1 = sh.box[k * 4 + 3];
        const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
        if (Math.abs(cx - look.x) > R || Math.abs(cy - look.y) > R) continue;
        const ht = Math.max(3, sh.meta[k]);
        const size = Math.sqrt(Math.max(1, (bx1 - bx0) * CELL_X * (by1 - by0) * CELL_Y));
        // From higher up, a soft glow over each burning building so a fire still reads.
        if (d > 1.2) {
          cellToLocal(cx, cy, p);
          add(p.x, ht + 2, p.z, (5 + size * 0.5) * h * Math.min(2, d * 0.5), 1.0, 0.42, 0.08, Math.min(0.45, 0.13 * d) * h * this.alpha);
        }
        // Trees right beside a house flat out catch too: flames in the crown.
        if (h > 0.6 && d < 1.2) {
          const tt = this.tiles.get(Math.floor(cy / TILE) * 1000 + Math.floor(cx / TILE))?.trees;
          if (tt)
            for (const tr of tt.list) {
              const gx = Math.max(0, bx0 - tr.x, tr.x - bx1) * CELL_X, gy = Math.max(0, by0 - tr.y, tr.y - by1) * CELL_Y;
              if (gx * gx + gy * gy > 36) continue;
              cellToLocal(tr.x, tr.y, p);
              for (let q = 0; q < 5; q++) {
                const h1 = hash(tr.i * 13 + q + k), h2 = hash(tr.i * 7 + q * 3);
                const ph = (time * (1 + h1) + h2) % 1, hot = 1 - ph;
                add(p.x + (h1 - 0.5) * 4, 5 + h2 * 4 + ph * 4, p.z + (h2 - 0.5) * 4, 2.2 * (1 - ph * 0.5), 1.0, 0.25 + 0.5 * hot * hot, 0.05, 2 + hot * this.alpha);
              }
            }
        }
        const nf = Math.min(40, Math.ceil(h * (3 + size * 0.5)));
        for (let q = 0; q < nf; q++) {
          const h1 = hash(k * 31 + q), h2 = hash(k * 17 + q * 5), h3 = hash(k * 7 + q * 11);
          const ph = (time * (0.9 + h1 * 1.4) + h2) % 1;
          cellToLocal(bx0 + (bx1 - bx0) * (0.1 + 0.8 * h1), by0 + (by1 - by0) * (0.1 + 0.8 * h2), p);
          const hot = 1 - ph;
          // Low fire: from the windows (part way up); flat out: above the roof.
          const base = h > 0.6 ? ht * (0.85 + 0.15 * h3) : ht * (0.2 + 0.6 * h3);
          add(p.x + (h3 - 0.5) * 2 * ph, base + ph * (1.5 + 5 * h * h), p.z, (1.2 + 2.6 * h) * (1 - ph * 0.5),
            1.0, 0.2 + 0.55 * hot * hot, 0.04 + 0.15 * hot * hot * hot, 2 + (0.3 + 0.7 * hot) * this.alpha);
        }
      }
    }
    // Drizzle near the camera (16 Oct 2009 had a little; the hours are a guess).
    const rain = drizzle(s.env().hour);
    if (rain > 0 && d < 1.2 && this.alpha > 0.5) {
      const nr = Math.floor(900 * rain);
      for (let k = 0; k < nr; k++) {
        const h1 = hash(k * 7 + 1), h2 = hash(k * 13 + 5), h3 = hash(k * 29 + 3);
        const fall = (time * (0.9 + h3 * 0.3) + h1) % 1;
        cellToLocal(look.x + (h1 - 0.5) * 10 * d, look.y + (h2 - 0.5) * 10 * d, p);
        add(p.x, 40 * (1 - fall), p.z, 1.2, 0.6, 0.66, 0.78, 0.35);
      }
    }
    const st = s.street;
    if (st) {
      for (const a of st.agents)
        if (a.flash > 0) {
          cellToLocal(a.x, a.y, p);
          add(p.x, 1.8, p.z, 4, 1.0, 0.95, 0.7, 1);
        }
      // Headlights ahead of every car on the move; brake lights when it is stuck in a jam.
      for (const a of st.agents) {
        if (a.kind !== Kind.Living || a.car !== 1) continue;
        const fx = Math.cos(a.face), fy = Math.sin(a.face);
        const L = (SIZE.car.l * VEHICLE_SCALE) / 2 / CELL_X;
        const side = (0.6 * VEHICLE_SCALE) / CELL_X;
        for (const sgn of [-1, 1]) {
          cellToLocal(a.x + fx * L - fy * side * sgn, a.y + fy * L + fx * side * sgn, p);
          add(p.x, 0.9, p.z, 3, 1.0, 0.95, 0.8, 0.95);
          if (a.stuck > 0.5) {
            cellToLocal(a.x - fx * L - fy * side * sgn, a.y - fy * L + fx * side * sgn, p);
            add(p.x, 0.9, p.z, 2.5, 1.0, 0.15, 0.1, 0.9);
          }
        }
        // The beam on the road.
        cellToLocal(a.x + fx * L * 3, a.y + fy * L * 3, p);
        add(p.x, 0.3, p.z, 8, 0.9, 0.85, 0.6, 0.12);
      }
      // A burning wreck: flames, and orange light on the road around it.
      for (const w of st.wrecks) {
        if (w.burn <= 0) continue;
        cellToLocal(w.x, w.y, p);
        const fl = 0.75 + 0.25 * Math.sin(time * 17 + w.uid);
        add(p.x, 1.6, p.z, 5 * fl, 1.0, 0.55, 0.15, 0.9);
        add(p.x, 0.4, p.z, 14, 1.0, 0.45, 0.1, 0.18 * fl);
      }
      // Hazard lights blinking on cars left in the jam.
      for (const w of st.wrecks) {
        if (w.crashed || Math.floor(time * 1.6 + hash(w.uid)) % 2) continue;
        cellToLocal(w.x, w.y, p);
        add(p.x, 0.9, p.z, 2.5, 1.0, 0.6, 0.1, 0.9);
      }
      for (const pf of st.puffs) {
        cellToLocal(pf.x, pf.y, p);
        add(p.x, 0.8, p.z, 2.5, 0.75, 0.7, 0.6, Math.min(1, pf.t * 3));
      }
    }
    pos.needsUpdate = size.needsUpdate = col.needsUpdate = true;
    g.setDrawRange(0, n);
  }

  /** Treetops dissolve where people are underneath (and around the heroes), so the
   *  trees never hide what happens on the ground. */
  private updateCanopy(s: Session) {
    const st = s.street;
    const G = 5 / CELL_X; // 5 m squares
    const occ = new Set<number>();
    const mark = (x: number, y: number) => occ.add(Math.floor(y / G) * 100000 + Math.floor(x / G));
    if (st) for (const a of st.agents) if (a.kind !== Kind.Fallen && !a.gone) mark(a.x, a.y);
    for (const [, f] of this.heroFig) if (f.visible) {
      const c = localToCell(f.position);
      mark(c.x, c.y);
    }
    for (const [, v] of this.heroVeh) if (v.visible) {
      const c = localToCell(v.position);
      mark(c.x, c.y);
    }
    for (const t of this.tiles.values()) {
      if (!t.trees) continue;
      const tx = (t.key % 1000) * TILE, ty = Math.floor(t.key / 1000) * TILE;
      const overlaps = occ.size > 0 && (!st || (tx < st.x0 + st.w + 1 && tx + TILE > st.x0 - 1 && ty < st.y0 + st.h + 1 && ty + TILE > st.y0 - 1));
      if (!overlaps && !t.trees.faded) continue;
      t.trees.faded = false;
      const touched = new Set<number>();
      for (const tr of t.trees.list) {
        let near = false;
        if (occ.size) {
          const gx = Math.floor(tr.x / G), gy = Math.floor(tr.y / G);
          for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1 && !near; dx++) if (occ.has((gy + dy) * 100000 + gx + dx)) near = true;
        }
        const target = near ? 0.85 : 0;
        if (target > 0 || tr.fade > 0) t.trees.faded = true;
        if (Math.abs(target - tr.fade) < 0.01) continue;
        tr.fade += (target - tr.fade) * 0.4;
        if (Math.abs(target - tr.fade) < 0.02) tr.fade = target;
        const at = t.trees.meshes[tr.m].geometry.attributes.aFade as THREE.InstancedBufferAttribute;
        at.setX(tr.i, tr.fade);
        touched.add(tr.m);
      }
      for (const m of touched) t.trees.meshes[m].geometry.attributes.aFade.needsUpdate = true;
    }
  }

  private thermal = false;
  setThermal(on: boolean) {
    this.thermal = on;
    this.shared.thermal.value = on ? 1 : 0;
  }
  /** Height of the tallest building in a cell (metres). */
  heightAt(x: number, y: number) {
    const i = Math.floor(y) * GW + Math.floor(x);
    return i >= 0 && i < cellHeight.length ? cellHeight[i] : 0;
  }
}

// ---------- drawing the ground pictures ----------
function path(g: CanvasRenderingContext2D, s: Shapes, k: number, x0: number, y0: number, ppc: number) {
  const o = s.off[k];
  const n = s.off[k + 1] - o;
  g.beginPath();
  for (let j = 0; j < n; j++) g.lineTo((s.xy[(o + j) * 2] - x0) * ppc, (s.xy[(o + j) * 2 + 1] - y0) * ppc);
}

/** Night ground: dark earth, parks, lakes and the river, asphalt with sodium light pools,
 *  lane paint on big roads, and dark building footprints (roofs are drawn in 3D up close). */
export function drawGround(g: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, ppc: number) {
  if (ppc >= 32) return drawStreetGround(g, x0, y0, w, h, ppc);
  const x1 = x0 + w, y1 = y0 + h;
  const mpp = CELL_X / ppc; // metres per pixel
  g.fillStyle = '#16171d';
  g.fillRect(0, 0, w * ppc, h * ppc);
  // Grain, so big areas are not flat.
  if (ppc >= 32) {
    for (let k = 0; k < w * h * 40; k++) {
      const v = 18 + Math.floor(hash(k * 7 + x0 * 131 + y0 * 977) * 10);
      g.fillStyle = `rgb(${v},${v + 1},${v + 6})`;
      g.fillRect(hash(k * 3 + x0) * w * ppc, hash(k * 5 + y0) * h * ppc, 2, 2);
    }
  }
  g.fillStyle = '#16251b';
  for (const k of query(det.parks, x0, y0, x1, y1)) if (!det.parks.meta[k]) (path(g, det.parks, k, x0, y0, ppc), g.fill());
  const water = query(det.water, x0, y0, x1, y1);
  g.fillStyle = '#0b1a33';
  for (const k of water) if (!det.water.meta[k]) (path(g, det.water, k, x0, y0, ppc), g.fill());
  g.fillStyle = '#16171d';
  for (const k of water) if (det.water.meta[k]) (path(g, det.water, k, x0, y0, ppc), g.fill());
  const roads = query(det.roads, x0, y0, x1, y1).sort((a, b) => det.roads.meta[a] - det.roads.meta[b]);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  // Sidewalk edge, then asphalt.
  for (const k of roads) {
    const wm = det.roads.meta[k];
    g.strokeStyle = '#2e2d32';
    g.lineWidth = Math.max(1, (wm + 4) / mpp);
    path(g, det.roads, k, x0, y0, ppc);
    g.stroke();
  }
  for (const k of roads) {
    const wm = det.roads.meta[k];
    g.strokeStyle = wm >= 15 ? '#2a2a31' : '#25252c';
    g.lineWidth = Math.max(1, wm / mpp);
    path(g, det.roads, k, x0, y0, ppc);
    g.stroke();
  }
  if (ppc >= 32) {
    // Lane paint on big roads: dashed, faded.
    g.setLineDash([3 / mpp, 6 / mpp]);
    g.strokeStyle = 'rgba(190,170,110,0.35)';
    g.lineWidth = Math.max(1, 0.25 / mpp);
    for (const k of roads)
      if (det.roads.meta[k] >= 11) {
        path(g, det.roads, k, x0, y0, ppc);
        g.stroke();
      }
    g.setLineDash([]);
  }
  // Street lights: sodium pools about every 40 m along roads.
  g.globalCompositeOperation = 'lighter';
  const s = det.roads;
  const rad = 16 / mpp;
  for (const k of roads) {
    const o = s.off[k];
    const n = s.off[k + 1] - o;
    let carry = hash(k) * 40;
    for (let j = 0; j + 1 < n; j++) {
      const ax = s.xy[(o + j) * 2], ay = s.xy[(o + j) * 2 + 1];
      const bx = s.xy[(o + j + 1) * 2], by = s.xy[(o + j + 1) * 2 + 1];
      const len = Math.hypot((bx - ax) * CELL_X, (by - ay) * CELL_Y);
      while (carry < len) {
        const f = carry / len;
        const px = (ax + (bx - ax) * f - x0) * ppc, py = (ay + (by - ay) * f - y0) * ppc;
        if (ppc >= 32) {
          const gr = g.createRadialGradient(px, py, 0, px, py, rad);
          gr.addColorStop(0, 'rgba(120,70,22,0.42)');
          gr.addColorStop(1, 'rgba(120,70,22,0)');
          g.fillStyle = gr;
          g.fillRect(px - rad, py - rad, rad * 2, rad * 2);
        } else {
          g.fillStyle = 'rgba(110,64,20,0.5)';
          g.fillRect(px - 1, py - 1, 2, 2);
        }
        carry += 40;
      }
      carry -= len;
    }
  }
  g.globalCompositeOperation = 'source-over';
  // Building footprints: dark (in 3D the roof sits on top); seen from high up they read
  // as the city's texture, roofs a little lighter than streets.
  const b = det.buildings;
  for (const k of query(b, x0, y0, x1, y1)) {
    const v = 30 + Math.floor(hash(k) * 14);
    g.fillStyle = ppc >= 32 ? '#0e0f13' : `rgb(${v + 6},${v + 2},${v})`;
    path(g, b, k, x0, y0, ppc);
    g.fill();
  }
}

/** Extruded buildings whose centre is in tile (x0,y0): walls with an along-wall coordinate
 *  for windows, and a flat roof. Returns null when the tile has none. */
const PARAPET = 0.9;
export function buildingGeometry(s: Shapes, x0: number, y0: number, qw = TILE, qh = TILE): THREE.BufferGeometry | null {
  const acc = newBldAcc();
  drain(addBuildings(acc, s, x0, y0, qw, qh));
  return bldGeometry(acc);
}
export interface BldAcc {
  B: Buf;
  L: number[];
  D: number[];
}
export const newBldAcc = (): BldAcc => ({ B: { P: [], N: [], U: [], S: [], H: [], K: [], I: [] }, L: [], D: [] });
/** Add the buildings whose centres are in this box to an accumulator (built a part at a time). */
export function* addBuildings(acc: BldAcc, s: Shapes, x0: number, y0: number, qw = TILE, qh = TILE): Generator<void, void> {
  const B = acc.B;
  const { P, N, U, S, H, I } = B;
  const L = acc.L; // lift per vertex: each building's lowest ground
  let lift = 0, bid = 0;
  const D = acc.D; // building number per vertex (fire state is looked up by it)
  const fillLift = () => {
    while (L.length < P.length / 3) L.push(lift);
    while (D.length < P.length / 3) D.push(bid);
  };
  const v = new THREE.Vector3();
  const rp = { x: 0, y: 0, tx: 1, ty: 0 };
  let count = 0;
  for (const k of query(s, x0, y0, x0 + qw, y0 + qh)) {
    if (++count % 6 === 0) yield; // a few buildings at a time (the loader spreads them over frames)
    const cx = (s.box[k * 4] + s.box[k * 4 + 2]) / 2, cy = (s.box[k * 4 + 1] + s.box[k * 4 + 3]) / 2;
    if (cx < x0 || cy < y0 || cx >= x0 + qw || cy >= y0 + qh) continue;
    const o = s.off[k];
    let n = s.off[k + 1] - o;
    if (n < 3) continue;
    const xs = (j: number) => s.xy[(o + j) * 2], ys = (j: number) => s.xy[(o + j) * 2 + 1];
    if (xs(0) === xs(n - 1) && ys(0) === ys(n - 1)) n--;
    if (n < 3) continue;
    const h = Math.max(3, s.meta[k]);
    const seed = hash(k + 1);
    // Ring in local metres; orientation from signed area.
    const ring: THREE.Vector2[] = [];
    let area = 0;
    for (let j = 0; j < n; j++) {
      cellToLocal(xs(j), ys(j), v);
      ring.push(new THREE.Vector2(v.x, v.z));
    }
    for (let j = 0; j < n; j++) {
      const a = ring[j], b = ring[(j + 1) % n];
      area += a.x * b.y - b.x * a.y;
    }
    const sign = area > 0 ? 1 : -1;
    fillLift();
    bid = k;
    lift = Infinity;
    for (let j = 0; j < n; j++) lift = Math.min(lift, heightAt(xs(j), ys(j)));
    const house = fitHouse(ring, h);
    const wallKind = house ? HK.house : HK.wall;
    let u = 0;
    for (let j = 0; j < n; j++) {
      const a = ring[j], b = ring[(j + 1) % n];
      const len = a.distanceTo(b);
      if (len < 0.05) continue;
      // Outward normal in x/z.
      // (A counter-clockwise ring has its inside on the left of each edge, so outward is to the right.)
      const nx = ((b.y - a.y) / len) * sign, nz = ((a.x - b.x) / len) * sign;
      const base = P.length / 3;
      const top = house ? h : h + PARAPET; // flat roofs get a low wall round the edge
      // OSM often draws a building and its parts with the same front wall: nudge each
      // building's walls out by its own few centimetres so two never fight (flicker).
      const ox = nx * (0.02 + 0.08 * seed), oz = nz * (0.02 + 0.08 * seed);
      P.push(a.x + ox, 0, a.y + oz, b.x + ox, 0, b.y + oz, b.x + ox, top, b.y + oz, a.x + ox, top, a.y + oz);
      for (let q = 0; q < 4; q++) N.push(nx, 0, nz), S.push(seed), H.push(h), B.K.push(wallKind);
      U.push(u, u + len, u + len, u);
      u += len;
      // Wind each wall so its front faces outward (back faces are skipped when drawing).
      if (sign > 0) I.push(base, base + 2, base + 1, base, base + 3, base + 2);
      else I.push(base, base + 1, base + 2, base, base + 2, base + 3);
      if (!house) {
        // Inside face of the parapet (seen from above), facing in.
        const ib = P.length / 3;
        P.push(a.x, h, a.y, b.x, h, b.y, b.x, top, b.y, a.x, top, a.y);
        for (let q = 0; q < 4; q++) N.push(-nx, 0, -nz), S.push(seed), H.push(0), B.K.push(HK.trim), U.push(0);
        if (sign > 0) I.push(ib, ib + 1, ib + 2, ib, ib + 2, ib + 3);
        else I.push(ib, ib + 2, ib + 1, ib, ib + 3, ib + 2);
      }
    }
    if (house) {
      // A house: pitched roof, chimney, porch and door toward the nearest street.
      let front: [number, number] | null = null;
      const net = roadNet();
      const hit = net ? nearestRoad(net, cx, cy, 0.6) : null;
      if (hit) {
        pointAt(net!, hit.edge, hit.along, rp);
        const fx = (rp.x - cx) * CELL_X, fz = (rp.y - cy) * CELL_Y, fl = Math.hypot(fx, fz);
        if (fl > 1) front = [fx / fl, fz / fl];
      }
      addHouse(B, house, h, seed, front);
      continue;
    }
    const tris = THREE.ShapeUtils.triangulateShape(ring, []);
    const base = P.length / 3;
    for (const r of ring) {
      P.push(r.x, h + 0.05 * seed, r.y);
      N.push(0, 1, 0);
      U.push(0);
      S.push(seed);
      H.push(h);
      B.K.push(HK.wall);
    }
    for (const t of tris) {
      // Roof triangles face up: (p1 - p0) x (p2 - p0) must point to +y.
      const a = ring[t[0]], b = ring[t[1]], c = ring[t[2]];
      const up = (c.x - a.x) * (b.y - a.y) - (b.x - a.x) * (c.y - a.y);
      if (up > 0) I.push(base + t[0], base + t[1], base + t[2]);
      else I.push(base + t[0], base + t[2], base + t[1]);
    }
    // Flat roofs: air-conditioning units, vents, and a stair house on tall buildings,
    // placed only where they land inside the outline.
    const A = Math.abs(area) / 2;
    if (A > 150 && h > 5) {
      let mx = 0, mz = 0;
      for (const r of ring) (mx += r.x), (mz += r.y);
      mx /= n;
      mz /= n;
      const rad = Math.sqrt(A) * 0.35;
      const inside = (x: number, z: number) => {
        let c = false;
        for (let j = 0, i = n - 1; j < n; i = j++) {
          const xi = ring[i].x, zi = ring[i].y, xj = ring[j].x, zj = ring[j].y;
          if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
        }
        return c;
      };
      // Line the units up with the longest wall.
      let best = 0, ax = 1, az = 0;
      for (let j = 0; j < n; j++) {
        const a = ring[j], b = ring[(j + 1) % n], l = a.distanceTo(b);
        if (l > best) (best = l), (ax = (b.x - a.x) / l), (az = (b.y - a.y) / l);
      }
      const units = Math.min(8, 1 + Math.floor(A / 300));
      for (let q = 0; q < units; q++) {
        const ox = (hash(k * 7 + q) - 0.5) * 2 * rad, oz = (hash(k * 11 + q) - 0.5) * 2 * rad;
        const x = mx + ox, z = mz + oz;
        if (!inside(x, z)) continue;
        const big = hash(k * 13 + q) > 0.6;
        hbox(B, x, h, z, ax, az, big ? 1.4 : 0.6, big ? 1.0 : 0.6, big ? 0.7 : 0.4, seed, HK.trim);
      }
      if (h > 14 && inside(mx, mz)) hbox(B, mx, h, mz, ax, az, 2.4, 1.8, 1.6, seed, HK.wall);
    }
  }
  fillLift();
}
export function bldGeometry(acc: BldAcc): THREE.BufferGeometry | null {
  return drain(bldGeometryJob(acc));
}
/** The mesh from the accumulated parts, an attribute per slice (a big square is a lot of numbers). */
export function* bldGeometryJob(acc: BldAcc): Generator<void, THREE.BufferGeometry | null> {
  const { P, N, U, S, H, I } = acc.B, L = acc.L, B = acc.B;
  if (!P.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  yield;
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  yield;
  g.setAttribute('aU', new THREE.Float32BufferAttribute(U, 1));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(S, 1));
  g.setAttribute('aH', new THREE.Float32BufferAttribute(H, 1));
  yield;
  g.setAttribute('aK', new THREE.Float32BufferAttribute(B.K, 1));
  g.setAttribute('aLift', new THREE.Float32BufferAttribute(L, 1));
  g.setAttribute('aBid', new THREE.Float32BufferAttribute(acc.D, 1));
  yield;
  g.setIndex(I);
  yield;
  g.computeBoundingSphere();
  return g;
}

/** A blocky person, 1.8 m: legs, arms, body, head; vertex colours give simple top light.
 *  stride 0 = standing, +1 / -1 = mid-step (legs and arms swing opposite ways). */
function figureGeometry(stride = 0): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, d: number, y: number, x = 0, z = 0, tilt = 0) => {
    const b = new THREE.BoxGeometry(w, h, d);
    b.translate(0, -h / 2, 0); // swing from the top (hip or shoulder)
    if (tilt) b.rotateX(tilt);
    b.translate(x, y + h, z);
    parts.push(b);
  };
  const a = stride * 0.45;
  box(0.22, 0.82, 0.24, 0.0, -0.13, 0, a); // legs
  box(0.22, 0.82, 0.24, 0.0, 0.13, 0, -a);
  box(0.56, 0.66, 0.32, 0.8); // body
  box(0.14, 0.62, 0.16, 0.84, -0.36, 0, -a * 0.8); // arms
  box(0.14, 0.62, 0.16, 0.84, 0.36, 0, a * 0.8);
  box(0.3, 0.3, 0.3, 1.47); // head
  const merged = mergeGeoms(parts);
  const n = merged.attributes.normal as THREE.BufferAttribute;
  const p = merged.attributes.position as THREE.BufferAttribute;
  const c = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) {
    const shade = n.getY(i) > 0.5 ? 1.0 : n.getY(i) < -0.5 ? 0.4 : 0.62 + 0.12 * n.getX(i);
    const legs = p.getY(i) < 0.8 ? 0.62 : 1;
    c.set([shade * legs, shade * legs, shade * legs], i * 3);
  }
  merged.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return merged;
}

function mergeGeoms(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const P: number[] = [], N: number[] = [], I: number[] = [];
  for (const g of list) {
    const base = P.length / 3;
    const p = g.attributes.position as THREE.BufferAttribute, n = g.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) P.push(p.getX(i), p.getY(i), p.getZ(i)), N.push(n.getX(i), n.getY(i), n.getZ(i));
    const idx = g.index!;
    for (let i = 0; i < idx.count; i++) I.push(base + idx.getX(i));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  out.setIndex(I);
  return out;
}

/** Up close (about 1 m per pixel): lawns and paved squares, boulevard grass and
 *  sidewalks with kerbs, asphalt, lane paint, crosswalks at busy junctions, fallen
 *  leaves, and the orange pools under each street lamp. Footprints stay dark (the 3D
 *  buildings stand on them). */
function drawStreetGround(g: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, ppc: number) {
  const x1 = x0 + w, y1 = y0 + h;
  const mpp = CELL_X / ppc; // metres per pixel
  const W = w * ppc, H = h * ppc;
  // 1. Ground: lawns where houses stand, concrete where the city is dense.
  for (let cy = y0; cy < y1; cy++)
    for (let cx = x0; cx < x1; cx++) {
      g.fillStyle = paved(cx + 0.5, cy + 0.5) ? '#232328' : '#17221a';
      g.fillRect((cx - x0) * ppc, (cy - y0) * ppc, ppc + 1, ppc + 1);
    }
  // Grain: grass tufts and stains, in 2 px blocks so it stays pixel art.
  for (let k = 0, nk = w * h * 90 * Math.max(1, (ppc / 80) ** 2); k < nk; k++) {
    const px = Math.floor(hash(k * 3 + x0) * W), py = Math.floor(hash(k * 5 + y0) * H);
    const pv = paved(x0 + px / ppc, y0 + py / ppc);
    const v = hash(k * 7 + x0 * 131 + y0 * 977);
    g.fillStyle = pv ? `rgb(${30 + v * 10},${30 + v * 10},${35 + v * 10})` : `rgb(${18 + v * 14},${30 + v * 16},${20 + v * 8})`;
    g.fillRect(px & ~1, py & ~1, 2, 2);
  }
  g.fillStyle = '#15281a';
  for (const k of query(det.parks, x0, y0, x1, y1)) if (!det.parks.meta[k]) (path(g, det.parks, k, x0, y0, ppc), g.fill());
  const water = query(det.water, x0, y0, x1, y1);
  g.fillStyle = '#0b1a33';
  for (const k of water) if (!det.water.meta[k]) (path(g, det.water, k, x0, y0, ppc), g.fill());
  g.fillStyle = '#17221a';
  for (const k of water) if (det.water.meta[k]) (path(g, det.water, k, x0, y0, ppc), g.fill());
  // 2. Streets, in layers so crossings join cleanly: sidewalk, boulevard grass, kerb, asphalt.
  const R = det.roads;
  // Bridges are built as decks, not painted on the ground (it would run down into the river).
  const roads = query(R, x0 - 0.3, y0 - 0.3, x1 + 0.3, y1 + 0.3).filter((k) => !det.bridgeRoads.has(k)).sort((a, b) => R.meta[a] - R.meta[b]);
  const freeway = (wm: number) => wm === 22 || wm === 18 || wm === 9; // motorways, trunks, ramps
  const boulevard = (k: number) => {
    const wm = R.meta[k];
    if (wm >= 15 || freeway(wm)) return false;
    const o = R.off[k], mid = o + ((R.off[k + 1] - o) >> 1);
    return !paved(R.xy[mid * 2], R.xy[mid * 2 + 1]);
  };
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const stroke = (k: number, widthM: number, style: string) => {
    g.strokeStyle = style;
    g.lineWidth = Math.max(1, widthM / mpp);
    path(g, R, k, x0, y0, ppc);
    g.stroke();
  };
  for (const k of roads) {
    const wm = R.meta[k];
    if (freeway(wm)) stroke(k, wm + 3, '#1d1d22'); // gravel shoulder
    else stroke(k, wm + (boulevard(k) ? 9.8 : 7), '#3a3a40'); // sidewalk
  }
  for (const k of roads) if (boulevard(k)) stroke(k, R.meta[k] + 6.2, '#1b2a1d'); // grass strip
  for (const k of roads) if (!freeway(R.meta[k])) stroke(k, R.meta[k] + 0.9, '#55555c'); // kerb
  for (const k of roads) stroke(k, R.meta[k], R.meta[k] >= 15 ? '#2a2a31' : '#25252c');
  // Sidewalk joints every few metres (pale lines across), only on the sidewalk band.
  // 3. Lane paint.
  const dash = (k: number, off: number, on: number, gap: number, style: string, wid = 0.2) => {
    g.setLineDash(on ? [on / mpp, gap / mpp] : []);
    g.strokeStyle = style;
    g.lineWidth = Math.max(1, wid / mpp);
    const o = R.off[k], n = R.off[k + 1] - o;
    g.beginPath();
    for (let j = 0; j < n; j++) {
      // Offset sideways by `off` metres (perpendicular of the local direction).
      const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1);
      const dx = (R.xy[(o + b) * 2] - R.xy[(o + a) * 2]) * CELL_X, dy = (R.xy[(o + b) * 2 + 1] - R.xy[(o + a) * 2 + 1]) * CELL_Y;
      const l = Math.hypot(dx, dy) || 1;
      const px = (R.xy[(o + j) * 2] - x0) * ppc + ((-dy / l) * off) / mpp, py = (R.xy[(o + j) * 2 + 1] - y0) * ppc + ((dx / l) * off) / mpp;
      g.lineTo(px, py);
    }
    g.stroke();
  };
  for (const k of roads) {
    const wm = R.meta[k];
    if (wm === 22 || wm === 18) {
      // Freeway: white lane dashes and solid edge lines.
      dash(k, wm / 2 - 1, 0, 0, 'rgba(200,200,190,0.45)');
      dash(k, -wm / 2 + 1, 0, 0, 'rgba(200,200,190,0.45)');
      dash(k, wm / 4, 3, 9, 'rgba(200,200,190,0.4)');
      dash(k, -wm / 4, 3, 9, 'rgba(200,200,190,0.4)');
    } else if (wm >= 15) {
      // Double yellow down the middle.
      dash(k, 0.25, 0, 0, 'rgba(210,170,60,0.55)', 0.15);
      dash(k, -0.25, 0, 0, 'rgba(210,170,60,0.55)', 0.15);
    } else if (wm >= 11) dash(k, 0, 3, 6, 'rgba(210,170,60,0.45)');
  }
  g.setLineDash([]);
  // 4. Crosswalks: zebra stripes across each street at junctions of bigger streets.
  const net = roadNet();
  const nodes = new Set<number>();
  for (const k of roads) {
    const o = R.off[k], n = R.off[k + 1] - o;
    for (let j = 0; j < n; j++) {
      const x = R.xy[(o + j) * 2], y = R.xy[(o + j) * 2 + 1];
      if (x < x0 || y < y0 || x >= x1 || y >= y1) continue;
      const hit = nearestRoad(net, x, y, 0.02);
      if (hit) nodes.add(hit.along < 0.5 ? net.ea[hit.edge] : net.elen[hit.edge] - hit.along < 0.5 ? net.eb[hit.edge] : -1);
    }
  }
  g.fillStyle = 'rgba(205,205,195,0.5)';
  for (const nd of nodes) {
    if (nd < 0) continue;
    const es = net.adj[nd];
    if (es.length < 3) continue;
    let big = 0, maxW = 0;
    for (const e of es) (big = Math.max(big, net.ewid[e])), (maxW = Math.max(maxW, net.ewid[e]));
    if (big < 11 || maxW >= 18) continue;
    const nx = net.nodeX[nd], ny = net.nodeY[nd];
    for (const e of es) {
      const fromStart = net.ea[e] === nd;
      const L = net.elen[e];
      const at = Math.min(L * 0.45, maxW / 2 + 2.5);
      const p = pointAt(net, e, fromStart ? at : L - at);
      const dx = (p.x - nx) * CELL_X, dy = (p.y - ny) * CELL_Y, l = Math.hypot(dx, dy) || 1;
      const ux = dx / l, uy = dy / l; // along the street, away from the junction
      const half = net.ewid[e] / 2;
      g.save();
      g.translate((p.x - x0) * ppc, (p.y - y0) * ppc);
      g.rotate(Math.atan2(uy, ux));
      for (let s2 = -half + 0.4; s2 < half - 0.4; s2 += 1.2) g.fillRect(-1.5 / mpp, s2 / mpp, 3 / mpp, Math.max(1, 0.6 / mpp));
      g.restore();
    }
  }
  // 5. Fallen leaves on grass and sidewalks (16 October): orange, gold and brown specks.
  const LEAF = ['#7a3a14', '#8a6418', '#5a2a14', '#6e4a1a'];
  for (let k = 0; k < w * h * 160; k++) {
    const px = Math.floor(hash(k * 11 + x0 * 7) * W), py = Math.floor(hash(k * 13 + y0 * 3) * H);
    const cx = x0 + px / ppc, cy = y0 + py / ppc;
    if (paved(cx, cy)) continue;
    // Drifts: thicker in some patches.
    if (hash(k * 17) > 0.35 + 0.5 * Math.sin(cx * 9.1) * Math.sin(cy * 7.7)) continue;
    g.fillStyle = LEAF[Math.floor(hash(k * 19) * LEAF.length)];
    g.fillRect(px, py, 1, 1);
  }
  // 6. Street lights: an orange pool under each lamp, a little out over the road.
  g.globalCompositeOperation = 'lighter';
  const rad = 15 / mpp;
  for (const l of lampSpots(x0 - 0.3, y0 - 0.3, x1 + 0.3, y1 + 0.3)) {
    const px = (l.x - x0) * ppc + (Math.cos(l.arm) * 2) / mpp, py = (l.y - y0) * ppc + (Math.sin(l.arm) * 2) / mpp;
    const gr = g.createRadialGradient(px, py, 0, px, py, rad);
    gr.addColorStop(0, 'rgba(150,88,28,0.55)');
    gr.addColorStop(0.5, 'rgba(110,62,20,0.22)');
    gr.addColorStop(1, 'rgba(110,62,20,0)');
    g.fillStyle = gr;
    g.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }
  g.globalCompositeOperation = 'source-over';
  // 7. Building footprints: dark (the 3D building stands on top).
  const b = det.buildings;
  g.fillStyle = '#0e0f13';
  for (const k of query(b, x0, y0, x1, y1)) (path(g, b, k, x0, y0, ppc), g.fill());
}
