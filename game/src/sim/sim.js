/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Deterministic Bonhomme simulation (no DOM, no three.js): the same seed and the same inputs always give
// the same run. Upstream, a server re-simulates every run from its inputs; here it runs in the browser only.
//
// Determinism rules: fixed 60 Hz step, seeded integer PRNG, only IEEE basic operations
// (+ - * / sqrt floor min max). No Math.sin/cos/pow/exp/hypot (they may differ between
// JS engines by one ulp) — see dsin/dcos below. The world is a pure function of
// (seed, world tick), see « the shared world » below.
//
// Ported and adapted from the 2014 Ludum Dare 31 game (github.com/gre/bonhomme, GPL v3).

import { crossingSpec, makeCrossing, crossingPickups, crossCars, carOverlap, onCrossRoad, centreAt, MOUND } from './crossroads.js';
import { trackRocks, trackDensity, ROCK_CORE, TRACK_ROCK_RULES, ROCK_CRUSH_LIFE, ROCK_CRUSH_COST, ROCK_HOP_R } from './rock-track.js';
import {
  ITEM_RULES,
  ACT_SHIFT,
  ACT_MAX,
  itemsInit,
  itemsStep,
  calmChunk,
  rollMove,
  speedMult,
  springAir,
  springNext,
  flakeReach,
  wreckCar,
  derailTrain,
  stepWrecks,
} from './items.js';

export const W = 320; // play field width (world units)
export const H = 480; // reference view height
export const CHUNK = 500;
export const ROAD_H = 60;
export const TICK_MS = 1000 / 60;
export const DIRS = 32; // input: 0 = idle, 1..32 = direction (angle (i-1)*2π/32, y down)
export const MAX_TICKS = 60 * 60 * 20; // 20 minutes
export const TRACK_EVERY = 4; // ghost track: one sample every 4 ticks
export const START_LIFE = 201;
export const MAX_LIFE = 999;
export const MAX_MOVE_BACK = 120;

const MOVE_SPEED = 0.25; // px/ms
const MELT = 0.0025; // life/ms once the run has started
const CAR_DAMAGE = 100;
const CAR_DAMAGE_FRAC = 0.55; // rules ≥ 43: proportional car damage so 2 hits = KO regardless of size
const CAR_DAMAGE_MIN = 250; // rules ≥ CAR_KILL_RULES: a car takes at least this much: one hit kills, unless very big
const CAR_HW = 33.6; // car hit box half width (84 * 0.8 / 2)
const CAR_HH = 22;
const CAR_ROOF_HW = 14; // rules ≥ 11: while jumping, only the cabin (doors and roof) hits; hood and trunk pass under
const BALL_LIFE = 6000;
// dash / roll: a short burst that costs snow (life), with a cooldown
const DASH_COST = 15; // life (≈ 6 s of melting)
const DASH_TICKS = 12; // 0.2 s
const DASH_COOLDOWN = 54; // ticks between two dashes (from the start of the previous one)
const DASH_SPEED = 0.62; // px/ms
const DASH_MIN_LIFE = 40; // too small to roll
const BREAK_LIFE = 260; // a dash this big breaks a barrier
const UP_DIR = 25; // direction index of -π/2 (up the map)

// ── rules versions ──────────────────────────────────────────────────────────
// Every run is simulated with the rules it was started with (the server records it), so a run,
// a record or an echo always replays with its original rules.
//   1: dash + barriers
//   2: pickups: golden snowflakes (currency), 3 golden carrots per map, magic scarf, snow magnet, hot chocolate
//   3: small jump (JUMP input bit), fresh snow grows you / packed snow (your own trail) gives nothing
//   4: map pieces: frozen lake, sled run, river and bridges, pine forest, village, railway crossing
//   5: hazards: snowplough (snow wave + big hit), salt spreader (salt strip melts), neighbour's dog, sun patches
//   6: balance: roomier traffic (cars ≥ 1.6 car lengths apart), fire hurts more (×1.5 and a short burn),
//      the dash costs 20 snow
//   7: slalom gate posts are flexible (never trap a giant snowman); roll travels ~3× further, grants full
//      invulnerability & passes through everything (cars, trains, barriers, houses, trees, hazards), costs
//      half of current size (life /= 2) and is disabled when too small (life ≤ 80)
//   8: free backtracking into the passed zone (slightly slower at 0.78×), subtle continuous movement
//      acceleration (up to +14% over 6 s)
//   9: biomes: Santa's workshop (conveyor belts carry the snowman), lava field (melts fast, rock islands
//      are safe, vents spit sparks), small snow mounds (refill), the daily scoreboard is solid
//  10: snow mounds are rarer: only past 800 m, where snow is scarce (no snowball spawner in this chunk
//      nor the previous one), and one at the exit of a lava field (no more at its entry)
//  11: jumping clears the hood and the trunk of a car: in the air only the cabin (doors, roof) hits
//  12: the « Bienvenue à » sign stands on two solid posts on the track, further ahead (every mode)
//  13: a real town sign on the right side of the track instead (two thin solid posts near the edge)
//  14: every workshop has its own layout of conveyor belts
//  16: the hidden « Village d'essai » below the start (see ESSAI): a fixed practice ground, nothing counts there
//  18: the bigger, the longer and higher the jump (×0.85 small … ×1.75 big, landing cooldown 0.65 × airtime); in the air he clears the snow fences
//      (hay bales, houses, trees, elves, posts, the board stay solid); the half-barrier arms of a railway
//      crossing are solid while lowered (a jump clears them, a roll goes through)
//  19: workshop has a single continuous winding conveyor belt entering under one side fence and exiting
//      under the opposite fence (no dead-ends, gifts transit from one side to the other)
//  20: the magic scarf lasts 11 s (was 6 s); the town sign stands more toward the middle of the track;
//      no more sun patches (another hazard instead, the practice village drops its sun station)
//  21: a cannon has 8 directions at most (the fans of up to ~40 barrels in the blizzard become 8)
//  22: rivers wind (curved banks, sometimes wide, a wide one may hold a safe island) and flow sideways:
//      falling in costs 25 snow at once, the water melts ×15 and the current pushes him along; the
//      snowplough leaves piles of snow beside its lane (+15 each) until its next pass; some snow fences
//      stand at an angle, some chunks hold a small maze of fences; a small snowman (life < 150) can no
//      longer jump over a fence; the practice village starts with its village street (and a showcase of
//      the decor, drawn only), its stations one chunk lower, with a maze of fences and a wide river
//  23: road crossings (carrefour.js): about one chunk in ten (from 300 m) is a crossing instead of the
//      usual content: a roundabout (its middle a snow mound that slows the climb, a Christmas tree, a
//      frozen fountain or a giant snowman statue), traffic lights or stops, straight or slanted. Cars
//      drive any heading (rotated hit boxes); a car waiting at its line is solid but does not hurt
//  24: the snowplough's piles stay (retour 29): each pass pushes its snow to one side of the lane, the next
//      one to the other side; a pile grows to two layers at most (+12 per layer), three per side with
//      their own sizes, and is gone only once taken (it builds up again as the plough comes back)
//      The practice village shows what came after it (ESSAI_PLUS): the road crossings, a narrow river…
//      One river in three has a single bridge (retour 30).
//  25: another branch (taken)
//  26: past the crossing, each road of a crossing chooses its curve (back to level, a slant or winding,
//      carrefour.js SHAPE_RULES); lanes a little apart, stop lines a little earlier, same timetables
//  27, 28, 29: other branches (taken)
//  30: the roll recharges for 30 s (retour 46): after a roll, no other one before 30 s (DASH_CD_LONG)
//  31: the merchant and his objects (items.js, retours 48–50): golden snowflakes fill a purse that only
//      buys objects at the merchant's stall (every 800 m ± 400 m); three pockets (input bits 8..10: use a
//      pocket / buy); snow bucket, rocket, golden magnet, spring, endless roll, stone (invincible: cars
//      break on him, trains derail)
//  32: luge à prendre (sled to ride, retour 38): the sled run is longer (440), one slalom (never two runs
//      within 4 chunks), its gates alternate left / right, and a sled waits at its start: going over it, he
//      rides it (forward speed, left / right only, sliding); a gate passed on the sled gives snow and a
//      boost; past the run the sled slows down to a stop in the decor, or he jumps off (jump button);
//      bumping into something solid stops it too. Then he walks again. Each player has his own sled (each
//      simulation its own). Not while on the endless roll (he rolls past the sled; rolling gets him off).
//  33: hay bales roll when pushed, mostly along their rolling direction, turning a little; some lie at
//      an angle (retour 39); a roll wrecks the houses, the market chalets and a roundabout's statue it
//      goes through, for the run (chimneys go out), and slows down (×0.7; ×0.85 through a fence or a hay
//      bale) (retour 41). Written as rules 27 / 28 on another branch, renumbered at the merge. The practice
//      village gets the stations « Tout casser » and « Les bottes de paille » (ESSAI_PLUS)
//  34: the game's own trigonometry in the rules (RULES_DTRIG): rivers' banks, fences and hay bales at an
//      angle (also when pushed), the merchants' calm zones; no Math.sin / cos / tan / hypot any more
//  35: hay bales block snowballs and fireballs (retour 62); merchant prices doubled (B11, retour 53);
//      pushed hay bales persist across chunks for the whole run and a fallen roundabout statue leaves a
//      persistent pushable giant snowball (B13, retours 55 & 60); the magnet vacuums ground snow in a wider
//      radius, capped at ×2 normal walking (B17, retour 59); the spring launches 4 decreasing bounces, the
//      first flying over everything, steerable left/right (B18, retour 61)
//  36: bobsleigh sled run, persistent derailed trains & solid wagons, pushed car wrecks
//  37: wrecked houses (with chimneys and chalets) never respawn during the run (retour 70); stone lasts 10 s (retour 71)
//  38: UFO flamethrower hazard (rare, past ~1.2 km, sweeps over the map projecting a downward flame cone)
//  39: sled run is visually curved (concave half-pipe trough, no lateral side oscillation); practice village
//      refactored (ESSAI.v3: 18 chunks, zero duplicates, complete coverage including UFO, merchant near start,
//      fauna, reactive decor & steam, snowstorm)
//  40: the UFO's flame leaves fire on the ground, like a molotov (retour #80, Kanban #95): a patch is left
//      every UFO_DROP ms where the flame hit the ground, burns UFO_FIRE_LIFE ms while shrinking and melts
//      a snowman walking in it (not while jumping, rolling, as a stone or with the magic scarf)
//  41: rocket removed from merchant offers & practice village (Kanban #120); fallen roundabout statue splits
//      into 3 persistent pushable/collidable pieces (body, head, snow chunk) and crossing car wrecks are
//      pushed by moving cars & snowman (Kanban #122)
//  42: magnet ground-snow vacuum strongly boosted (Kanban #132): wider radius (half + 3), up to ×6.5 fresh
//      snow gain (clear visible growth well above melting), works while standing still until local snow is
//      packed, and also works in the practice village when testing the magnet
//  43: Kanban #148 (retour #94): merchant magnet also pulls snowballs and both magnets vacuum ground snow
//      in a 2D radius (even standing still or near roads/packed trails); fireballs use swept segment collision
//      and a hitbox matching their visual core; cars deal proportional damage (>= 55% of pre-hit life, 2 hits = KO)
//  44: no cannon in a village (Kanban #179, retour #116): the snow and fire cannons of a chunk that stand in
//      a village street or less than VILLAGE_CANNON_GAP from its edges go away (the chimneys stay), and its
//      houses fill the street as if they had never been there; everything else in the chunk is unchanged
//      (Kanban #181) when the tall bobsleigh of the chunk below takes a village (or a lava field) away, its
//      chimneys (vents) go with it
//  45: rocks on the field (Kanban #183, rochers-piste.js): in about one rocky stretch in two (from chunk 6),
//      solid rocks gather on the field in ridges, clumps and corridors around a winding path that is always
//      free (wide enough for a snowman of ROCK_CRUSH_LIFE, checked by a search on a grid). He slides along
//      them like along a pine (no damage); a jump clears the small stones, a roll, the stone and the
//      spring go through; from ROCK_CRUSH_LIFE of snow he crushes them (ROCK_CRUSH_COST snow each).
//      Chunks get { rocks, rockPath } only when they have some: the others are the same as under rules 44.
//      The practice village gets a 19th chunk, « Le biome rocheux », before its end
//  46: one simulation on every engine (RULES_DMATH, for runs replayed by the server): the size of the rocks
//      on the field no longer uses Math.pow (r ** 1.5 → r × sqrt(r), sqrt being exact everywhere), the last
//      call of the rules whose result could differ by a bit between V8, JavaScriptCore and SpiderMonkey.
//      Same map otherwise (a rock may be one unit wider or narrower where the last bit rounded the other way)
//  47: the fence closing the start area can no longer be passed with a roll (START_FLOOR_RULES): before the
//      run, the snowman stops above the rail (his body never reaches it), as when walking. Before, a roll
//      down took his centre onto the rail, the rail then pushed him out below it, and he was stuck there
//  48: a car hurts more (CAR_KILL_RULES): at least CAR_DAMAGE_MIN of snow, still at least 55% of the life
//      before the first hit. A snowman of 250 or less (about 7 hits in 10 for the attract bot) melts at the
//      first hit; a bigger one survives it, not the next
//  49: a hay bale he pushed onto a road, the rails or a truck's lane bursts under the first car, train,
//      snowplough or salt spreader that reaches it (BALE_FLAT_RULES), and lies flat there for the rest of
//      the run: it no longer blocks him, the snowballs or the other bales. Before, the vehicles went
//      through it and it stayed solid. The bales of the map never lie on a road, so only a pushed one can
//      meet a vehicle: the runs where no bale reaches a road are the same as under rules 48
//  50: he goes as far left and right as the fence along the track (EDGE_RULES): his body touches its posts,
//      small or big. Before, his centre stayed half his width from the field's edge, a gap of a quarter of
//      his width plus the posts' distance to the field (more when he is big)
//  51: the neighbour's dog keeps biting (DOG_GNAW_RULES): once on him, he bites DOG_NIP of snow every
//      DOG_NIP_GAP while they touch and hangs on (DOG_LATCH_V, a bit slower than a walking snowman), until
//      he gets away (walks off, jumps, rolls, the stone) or the dog has had enough (DOG_HOLD after the first
//      bite, and still DOG_CHASE after he saw him). Before, a single bite of DOG_BITE and the dog went home
//  52: a grizzly sleeps in some pine forests (GRIZZLY_RULES, grizzlyDen): when the snowman comes near, he
//      stands up and roars (GRIZ_REAR, the tell), then charges (GRIZ_V, faster than a walk, slower than a
//      roll); a swipe takes GRIZ_MAUL of snow and throws the snowman back; he pauses (GRIZ_CD), charges
//      again, two swipes at most, then walks back to his den. A roll or the stone into him: no swipe, he
//      pauses. Drawn from a stream of its own, after the rest of the chunk: the rest of the map is the same
export const RULES = 52;
/** Rules ≥ GRIZZLY_RULES: a grizzly in some pine forests (see 52 above). */
export const GRIZZLY_RULES = 52;
/** Rules ≥ DOG_GNAW_RULES: the dog keeps biting while he is on him (see 51 above). */
export const DOG_GNAW_RULES = 51;
/** Rules ≥ EDGE_RULES: his body goes up to the fence along the track (see 50 above, edgeHalf). */
export const EDGE_RULES = 50;
/** Rules ≥ BALE_FLAT_RULES: a vehicle flattens a hay bale (see 49 above). */
export const BALE_FLAT_RULES = 49;
/** Rules ≥ CAR_KILL_RULES: a car takes at least CAR_DAMAGE_MIN (see 48 above). */
export const CAR_KILL_RULES = 48;
/** Rules ≥ START_FLOOR_RULES: the floor of the start area keeps his body above the start rail. */
export const START_FLOOR_RULES = 47;
/** Rules ≥ RULES_DMATH: nothing but + − × ÷ sqrt floor round min max in the rules (see 46 above). */
export const RULES_DMATH = 46;
export { TRACK_ROCK_RULES };
export const RULES_43 = 43;
export const VILLAGE_CANNON_RULES = 44;
export const VILLAGE_CANNON_GAP = 50;
/** Rules ≥ ZONE_GONE_RULES (Kanban #181): when the tall bobsleigh of the chunk below takes a map piece away,
 *  its chimneys (village) or vents (lava) go too (before: they stayed, spitting sparks without a house). */
export const ZONE_GONE_RULES = 44;
/** Rules ≥ VILLAGE_CANNON_RULES: a cannon (not a car, not a chimney) standing in this village or near its edge. */
export const cannonInVillage = (sp, z) => sp.kind !== 'car' && !sp.chimney && sp.y > z.y0 - VILLAGE_CANNON_GAP && sp.y < z.y1 + VILLAGE_CANNON_GAP;
export const MAGNET_SNOW_RULES = 42;
export const UFO_RULES = 38;
export const UFO_FIRE_RULES = 40;
export const UFO_MIN_CHUNK = 24; // ~1.2 km (24 * 50 m)
// RULES_DTRIG: the game's own trigonometry everywhere in the rules (rivers' banks, fences at an angle, the
// merchants' calm zones: dsin / dcos and a plain sqrt instead of Math.sin / cos / tan / hypot, whose last
// bit may differ between browsers and the server). The chunks then carry `dt: 1` on their river shapes and
// angled fences; older rules keep Math's, so their runs replay exactly as before.
export const RULES_DTRIG = 34;
export const CROSS_RULES = 23;
/** The low fence closing the start area at the bottom (rules ≥ START_GATE.rules): a rail the snowman
 *  cannot cross (upstream jeux had a gap there leading down to a practice village; not in this version). */
export const START_GATE = { rules: 16, y: 520 };
const START_GATE_H = 6; // the rail's thickness (a solid)
const CAR_SPREAD = 1.7; // rules ≥ 6: distance between two cars of a row ×1.7 (holes shortened to keep the rhythm)
const FIRE_MULT = 1.5; // rules ≥ 6: fireball damage
const BURN_TICKS = 90; // rules ≥ 6: 1.5 s of burning after a fireball…
const BURN_MELT = 2; // …melting 2× more on top of the usual melting
const dashCost = (rules) => (rules >= 6 ? 20 : DASH_COST);
export const dashMin = (rules = RULES) => (rules >= 7 ? 80 : rules >= 6 ? 50 : DASH_MIN_LIFE);
export const dashTicks = (rules = RULES) => (rules >= 7 ? 34 : DASH_TICKS);
const DASH_CD_LONG = 1800; // rules ≥ 30: 30 s between two rolls (60 ticks a second)
/** Ticks between two rolls (from the start of the previous one); the HUD shows p.dashCd / dashCooldown(). */
export const dashCooldown = (rules = RULES) => (rules >= 30 ? DASH_CD_LONG : rules >= 7 ? 56 : DASH_COOLDOWN);
const dashSpeed = (rules) => (rules >= 7 ? 0.78 : DASH_SPEED);
// hazards (rules ≥ 5)
const PLOW_V = 0.14; // px/ms
const PLOW_LEN = 74; // body
const PLOW_WAVE = 46; // snow wave in front of the blade
const PLOW_DAMAGE = 110;
const WAVE_GAIN = 2.4; // life per tick in the wave…
const WAVE_MAX = 60; // …up to this much per pass
const SALT_V = 0.2;
const SALT_LEN = 60;
const SALT_TIME = 10000; // ms the salt keeps melting the snow after the truck went by
const SALT_MELT = 3; // × melting on salt
const SALT_HIT = 40;
const DOG_V = 0.2; // px/ms (a walking snowman is a bit faster: 0.25)
const DOG_SEE = 230; // he starts chasing when the snowman comes that close
const DOG_CHASE = 8000; // ms, then he gives up
const DOG_BITE = 12; // snow he steals
// rules ≥ DOG_GNAW_RULES: he keeps biting
export const DOG_NIP = 5; // snow per bite…
export const DOG_NIP_GAP = 450; // …one bite every 0.45 s while they touch
export const DOG_HOLD = 3200; // ms after the first bite, then he has had enough (8 bites at most: 40 snow)
const DOG_LATCH_V = 0.23; // px/ms once he has bitten: he hangs on (a walking snowman, 0.25, slowly gets away)
// rules ≥ GRIZZLY_RULES: the grizzly of the forest
export const GRIZ_SEE = 150; // he wakes when the snowman comes that close to him
export const GRIZ_REAR = 900; // ms standing on his hind legs, roaring, before he charges (the tell)
export const GRIZ_V = 0.33; // px/ms charging (a walk: 0.25 to 0.29, a roll: about 0.6 to 0.9)
export const GRIZ_CHASE = 5000; // ms after the charge started, then he goes back to his den
export const GRIZ_MAUL = 50; // snow a swipe takes
export const GRIZ_MAULS = 2; // swipes at most
export const GRIZ_KNOCK = 30; // px a swipe throws him, away from the bear
export const GRIZ_CD = 1100; // ms he pauses after a swipe (or a roll into him) before he charges again
export const GRIZ_REACH = 14; // a swipe reaches that far past the snowman's body (pw)
const GRIZ_HOME_V = 0.06; // px/ms walking back to his den
const GRIZ_PROB = 0.45; // a pine forest from GRIZ_MIN_CHUNK has its grizzly…
const GRIZ_MIN_CHUNK = 6;
const SUN_MELT = 1.5; // extra × melting in a sun patch
const SUN_V = 0.025; // px/ms (the clouds drift)
const UFO_MELT = 26; // extra × melting inside a UFO's downward flame cone (rules ≥ 38)
const UFO_R = 26; // ground flame circle radius
// rules ≥ UFO_FIRE_RULES: fire left on the ground by the UFO's flame (molotov)
export const UFO_DROP = 250; // ms between two fire patches left on the ground
export const UFO_FIRE_LIFE = 3500; // ms a patch keeps burning
const UFO_FIRE_MELT = 10; // extra × melting inside a burning patch (the flame cone itself: UFO_MELT)
// map pieces (rules ≥ 4)
const ZONE_H = { lake: 190, sled: 300, river: 46, forest: 280, village: 270, train: 44, workshop: 280, lava: 250 };
const ICE_GRIP = 0.035; // on the lake, the velocity follows the stick slowly (he slides)
const SLED_PUSH = 0.16; // px/ms pulled forward on the sled run
const GATE_GIFT = 14; // snow for passing between two flags
// rules ≥ SLED.rules: the sled waiting at the start of the run (retour 38)
export const SLED = { rules: 32, len: 440, launch: 0.38, min: 0.36, max: 0.66, boost: 0.07, decel: 0.0003, stop: 0.06, steer: 0.36, grip: 0.14, w: 20, h: 30 };

/** B14 (rules ≥ 36): curved bobsleigh centre X at world y (smooth S-curve with zero offset at entry and exit). */
export function sledCenterX(z, y) {
  if (!z?.curve) return W / 2;
  const span = Math.max(1, z.y1 - z.y0);
  const u = Math.max(0, Math.min(1, (z.y1 - y) / span));
  const env = dsin(Math.PI * u);
  return W / 2 + z.curve.amp * env * dsin(z.curve.freq * Math.PI * u + z.curve.phase);
}

/** B14 (rules ≥ 36): half-width of the sled channel (walls stay strictly inside [14, W - 14]). */
export function sledHalfW(z) {
  return z?.curve ? z.curve.hw : W / 2 - 15;
}

/** Deterministic bobsleigh length for chunk i (400..899 px) in rules ≥ 36. */
function bobsleighSpec(seed, i) {
  const rb = rng(`${seed}:bob:${i}`);
  const len = 400 + Math.floor(rb() * 500);
  const sign = rb() < 0.5 ? 1 : -1;
  const amp = sign * (22 + Math.floor(rb() * 24));
  const freq = 1 + Math.floor(rb() * 2);
  const phase = rb() * Math.PI;
  const hw = Math.max(106, Math.floor(W / 2 - 18 - Math.abs(amp)));
  return { len, curve: { amp, freq, phase, hw } };
}
const WATER_MELT = 6; // × melting in the river (and half speed)
const WATER_MELT_22 = 15; // rules ≥ 22
const RIVER_WIDE = 120; // rules ≥ 22: one river in three is at least that wide (else about ZONE_H.river)
const RIVER_DUNK = 25; // rules ≥ 22: snow lost at once when falling in
const RIVER_CURRENT = 0.09; // rules ≥ 22: px/ms sideways in the water
const PILE_GAIN = 15; // rules ≥ 22: snow in a pile left by the plough
const PILE_N = 4;
const ONE_BRIDGE = 1 / 3; // rules ≥ 24: rivers with a single bridge
const STACK_N = 3; // rules ≥ 24: piles on each side of the lane
const STACK_GAIN = 12; // rules ≥ 24: snow per layer of a pile (two layers at most)
// rules ≥ 33 (retour 39): hay bales roll when pushed, along their rolling direction (across their axis)
const BALE_PUSH = 0.014; // px/ms of speed per tick of pushing
const BALE_VMAX = 0.26; // px/ms (a walking snowman: 0.25)
const BALE_DRAG = 0.00028; // px/ms²: rolling friction (from full speed: stops after ~0.9 s, ~120 px)
const BALE_TURN = 0.01; // rad per tick of pushing off-centre: a push at an angle turns it a little
const BALE_TURN_MAX = 0.6; // rad: it never turns further than that from where it lay
// rules ≥ 33 (retour 41): a roll wrecks the houses and the market chalets it goes through (they stay
// down for the run) and loses some of its momentum each time (the rest of the roll × WRECK_KEEP)
const WRECK_KEEP = 0.7;
const BREAK_KEEP = 0.85; // a fence or a hay bale: a lighter knock
const FENCE_JUMP_LIFE = 150; // rules ≥ 22: smaller than that, he cannot jump over a fence
const TREE_GIFT = 12; // snow dropped by a pine the first time he bumps it
const TRAIN_V = 0.9; // px/ms
const TRAIN_LEN = 720;
const TRAIN_WARN = 3000; // ms of bell and red light before the train
const TRAIN_DAMAGE = 120;
// small jump: over the shots (snow and fire), never over cars; shorter when big (rules ≤ 14),
// longer when big and over the fences (rules ≥ 18)
const JUMP_COOLDOWN = 18; // ticks on the ground before the next jump
const jumpTicksOld = (life) => Math.floor(Math.max(14, Math.min(32, 40 - life * 0.06)));
// rules ≥ 18: the bigger, the longer (and higher) the jump, of the jump at the start (27 ticks): ×0.85 small
// (life ≤ 60), ×1 at the start (201), up to ×1.75 big (life ≥ 800); a longer jump also needs a longer
// landing (cooldown 0.65 × the airtime, at least 18 ticks). In the air he clears the fences.
export const JUMP_REF_TICKS = 27;
const JUMP_BIG_LIFE = 800;
export const jumpFactor = (life) =>
  life < START_LIFE
    ? 0.85 + 0.15 * Math.max(0, Math.min(1, (life - 60) / (START_LIFE - 60)))
    : 1 + 0.75 * Math.min(1, (life - START_LIFE) / (JUMP_BIG_LIFE - START_LIFE));
export const jumpTicks = (life, rules = RULES) => (rules >= 18 ? Math.floor(JUMP_REF_TICKS * jumpFactor(life)) : jumpTicksOld(life));
export const jumpCooldown = (airMax, rules = RULES) => (rules >= 18 ? Math.max(JUMP_COOLDOWN, Math.round(airMax * 0.65)) : JUMP_COOLDOWN);
/** Height of the drawn jump arc relative to the old one (rules ≥ 18: grows faster than the airtime,
 *  ×0.81 small … ×2.07 big). */
export const jumpLiftScale = (airMax, rules = RULES) => (rules >= 18 ? Math.max(0.8, Math.min(2.1, Math.pow(airMax / JUMP_REF_TICKS, 1.3))) : 1);
/** Drawn jump lift scale of the player (rules ≥ 35: uses the spring bounce's own height). */
export const airLiftScale = (p, rules = RULES) => (rules >= 35 && p.hop > 0 && p.springLift > 0 ? p.springLift : jumpLiftScale(p.airMax, rules));
// fresh snow: walking on untouched snow slowly grows the snowman; his own trail is packed
const CELL = 16; // world units per snow cell
const FRESH_GAIN = 0.0016; // life/ms on fresh snow (melting is 0.0025)
const PACK_DELAY = 24; // ticks before the snow he walked on counts as packed (not under his own feet)
const SCARF_TICKS = 360; // 6 s: fireballs bounce off (rules ≤ 19)
const SCARF_TICKS_20 = 660; // rules ≥ 20: 11 s (6 s was over before the fire zone was crossed)
/** Duration of a power-up in ticks, for these rules (the HUD gauge). */
export const powerTicks = (kind, rules = RULES) =>
  kind === 'scarf' ? (rules >= 20 ? SCARF_TICKS_20 : SCARF_TICKS) : kind === 'magnet' ? MAGNET_TICKS : COCOA_TICKS;
const MAGNET_TICKS = 480; // 8 s: nearby snowballs are pulled in
const COCOA_TICKS = 240; // 4 s of speed…
const COCOA_COST = 10; // …for a bit of melting
const COCOA_SPEED = 1.5;
const MAGNET_R = 130;
const MAGNET_R_43 = 160; // rules ≥ 43: wider snowball pull radius for merchant golden magnet
const MAGNET_PULL = 0.16; // px/ms at contact
const MAGNET_PULL_43 = 0.22; // rules ≥ 43: stronger snowball pull
const MAGNET_CELL_GAIN = 0.42; // rules ≥ 43: life gained per vacuumed 2D ground-snow cell (60/s -> +25.2 life/s gross)
export const PICKUP_R = { flake: 9, gold: 13, scarf: 14, magnet: 14, cocoa: 14, mound: 15 };
// rules ≥ 9: biomes
const MOUND_GIFT = 22; // snow of a small snow mound (≈ 9 s of melting)
const LAVA_MELT = 7; // × melting on the lava (islands are safe)
const LAVA_SLOW = 0.85; // thick ground
export const BELT_V = 0.11; // px/ms along a conveyor belt (walking is 0.25)
/** The « Classement du jour » chalkboard at the start of a daily run (rules ≥ 9): a solid easel left
 *  of the starting spot. Its place is fixed (never depends on the screen), so the server knows it. */
export function startSolids(seed, rules = RULES) {
  const out = rules >= 9 && String(seed).startsWith('jour:') ? [{ kind: 'board', id: 9, x: 62, y: 312, w: 112, h: 66 }] : [];
  // rules ≥ 12: the two posts of the « Bienvenue à » sign, on the track
  if (rules === 12)
    for (const [k, x] of [
      [1, ARCH.x0],
      [2, ARCH.x1],
    ])
      out.push({ kind: 'post', id: k, x, y: ARCH.y, w: 9, h: 9 });
  // rules ≥ 13: the town sign on the right side
  if (rules >= 13) {
    const ts = townSign(rules);
    for (const [k, x] of [
      [1, ts.x0],
      [2, ts.x1],
    ])
      out.push({ kind: 'post', id: k, x, y: ts.y, w: 5, h: 5 });
  }
  // the low fence closing the start area (render3d/start-fence.js)
  if (rules >= START_GATE.rules) out.push({ kind: 'rail', id: 3, x: W / 2, y: START_GATE.y, w: W, h: START_GATE_H });
  return out;
}
/** The « Bienvenue à » sign over the track (rules ≥ 12; drawn by the renderers). */
export const ARCH = { y: 40, x0: 160 - 78, x1: 160 + 78 };
/** The town sign (rules ≥ 20): white with a red border, like the real ones, right of the middle of the
 *  track (the left post stays clear of a starting snowman walking straight up from x = 160). Rules 13 to 19: near
 *  the right edge (TOWN_SIGN_19), hard to see on a phone. */
export const TOWN_SIGN = { y: 60, x0: 200, x1: 278 };
const TOWN_SIGN_19 = { y: 60, x0: 320 - 94, x1: 320 - 16 };
export const townSign = (rules = RULES) => (rules >= 20 ? TOWN_SIGN : TOWN_SIGN_19);
const PI = 3.141592653589793;
const TWO_PI = 6.283185307179586;
const HALF_PI = 1.5707963267948966;

// ── deterministic math ──────────────────────────────────────────────────────
export function dsin(x) {
  x -= TWO_PI * Math.floor(x / TWO_PI + 0.5); // [-π, π]
  if (x > HALF_PI) x = PI - x;
  else if (x < -HALF_PI) x = -PI - x;
  const x2 = x * x;
  return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 / 6227020800))))));
}
export function dcos(x) {
  return dsin(x + HALF_PI);
}
// Trig of the rules: dt (rules ≥ RULES_DTRIG) → the game's own, else Math's (older rules, as they were).
// An angle of 0 gives exactly 1 / 0 either way.
export const tcos = (a, dt) => (!a ? 1 : dt ? dcos(a) : Math.cos(a));
export const tsin = (a, dt) => (!a ? 0 : dt ? dsin(a) : Math.sin(a));
export const ttan = (a, dt) => (!a ? 0 : dt ? dsin(a) / dcos(a) : Math.tan(a));
export const DIR_X = new Float64Array(DIRS + 1);
export const DIR_Y = new Float64Array(DIRS + 1);
for (let i = 1; i <= DIRS; i++) {
  DIR_X[i] = dcos(((i - 1) * TWO_PI) / DIRS);
  DIR_Y[i] = dsin(((i - 1) * TWO_PI) / DIRS);
}
export const mix = (a, b, x) => x * b + (1 - x) * a;
export function smoothstep(e0, e1, x) {
  let t = (x - e0) / (e1 - e0);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

// ── seeded random ───────────────────────────────────────────────────────────
export function hashStr(s) {
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}
export function rngInt(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const rng = (s) => rngInt(hashStr(s));

// ── map generation (v2 of the original, almost verbatim) ────────────────────
const ROAD_DIST = ROAD_H;
const range = (n) => {
  const a = [];
  for (let i = 0; i < n; i++) a.push(i);
  return a;
};

function listDistribution(random, split, n) {
  const list = new Array(split).fill(1);
  const toDistrib = n - split;
  for (let j = 0; j < toDistrib; ++j) list[~~(split * random())]++;
  return list;
}
function rotatingHolesPattern(n, holesIndex) {
  const pattern = [];
  let plus = 0;
  let minus = 0;
  for (let i = 0; i < n; ++i) {
    const p = !holesIndex.includes(i);
    if (p && minus) (pattern.push(minus), (minus = 0));
    if (!p && plus) (pattern.push(plus), (plus = 0));
    if (p) plus++;
    else minus--;
  }
  if (plus) pattern.push(plus);
  if (minus) pattern.push(minus);
  return pattern;
}
const floorPattern = (a) => a.map((v) => ~~v);
const multPattern = (a, x) => a.map((y) => x * y);
function dotPattern(a, b) {
  const pattern = [];
  for (const n of b) {
    if (n < 0) pattern.push(n * a.length);
    else for (let k = 0; k < n; ++k) for (const v of a) pattern.push(v);
  }
  return pattern;
}
function genRepeatPatterns(random) {
  const i = ~~(3 * random());
  if (i === 0) return floorPattern(multPattern([0.2 + 0.8 * random(), -random(), 0.2 + 0.8 * random(), -1 - random()], 20 + 20 * random()));
  if (i === 1) return floorPattern(multPattern([0.5 + 0.5 * random(), -0.5 - 2 * random()], 80));
  return floorPattern(multPattern([1, -1], 30 + 50 * random()));
}
function nSpawner(scale, pos, n, offset, speed, seq, vel, diverge) {
  return { scale, pos, vel, rot: (offset + TWO_PI) / n, speed, count: n, pattern: seq, life: BALL_LIFE, ang: 0, randAng: diverge || 0, randVel: diverge || 0 };
}
function road(random, y, leftToRight, vel, maxFollowing, maxHole, spacing) {
  const seq = [];
  for (let i = 0; i < 6; ++i) seq.push((i % 2 ? -1 : 1) * ~~(1 + ((i % 2 ? maxHole : maxFollowing) - 1) * random()));
  return { y, leftToRight, vel, speed: (80 * (1 + (spacing || 0))) / vel, seq };
}
function roads(nb, createRoad) {
  return range(nb).map((j) => {
    const r = createRoad(j * ROAD_DIST, j);
    r.first = j === nb - 1;
    r.last = j === 0;
    return r;
  });
}
function roadGen(random, yBase, difficulty, maxRoad) {
  const roadCount = ~~Math.min(0.8 + random() + 5 * difficulty * random(), maxRoad);
  if (roadCount <= 0) return [];
  const perRoadDifficulty = 1 - 1 / roadCount;
  let leftToRight = random() < 0.5;
  return roads(roadCount, (y) => {
    const vel = 0.08 + 0.5 * mix(random(), 1 - perRoadDifficulty, 0.8) * mix(random(), difficulty, 0.5);
    const maxFollowing = 3 + perRoadDifficulty * random() + 6 * random() * difficulty;
    const maxHole = 9 - 5 * mix(smoothstep(0, 20, difficulty * perRoadDifficulty), random(), 0.5);
    const spacing = 0.2 + 0.2 * (1 - difficulty);
    return road(random, yBase + y, (leftToRight = !leftToRight), vel, maxFollowing, maxHole, spacing);
  });
}
const emptyChunk = () => ({ roads: [], snowballs: [], fireballs: [] });

function hellChunk(random, difficulty) {
  const chunk = emptyChunk();
  const fireballScale = (r) => 0.3 + 0.8 * r();
  const nb = ~~(1.6 + 1 * difficulty + 2 * difficulty * random());
  const totalCols = nb * (1 + 1.2 * random() * random() + 3 * difficulty * random());
  const distribCols = listDistribution(random, nb, totalCols);
  const border = mix(30, W / 2 - 30, random() * random()) | 0;
  const yspace = mix(100, 200, random()) | 0;
  for (let j = 0; j < nb; ++j) {
    const col = distribCols[j];
    const pos = [j % 2 ? border : W - border, 80 + yspace * ((j / 2) | 0)];
    const offset = (random() < 0.5 ? 1 : -1) * ((0.01 + 0.01 * difficulty) * random() * random());
    const speed = 90 - 40 * random() - 30 * difficulty;
    const holes = range(Math.min(col * (0.2 * (1 - difficulty) + 0.4 * random() * random()), col - 1));
    const repeatPattern = genRepeatPatterns(random);
    const pattern = dotPattern(rotatingHolesPattern(col, holes), repeatPattern);
    chunk.fireballs.push(nSpawner(fireballScale, pos, col, offset, speed, pattern, 0.2));
  }
  return chunk;
}
function blizzardChunk(random, difficulty) {
  const chunk = emptyChunk();
  const snowballScale = (r) => 0.2 + 0.2 * r();
  const moreCols = mix(difficulty, random(), 0.5);
  const nb = ~~(1.8 + 4 * difficulty * difficulty * mix(difficulty, random(), 0.5));
  const totalCols = nb * 2 + 40 * moreCols;
  const border = mix(50, W / 2 - 50, 1 - random() * random()) | 0;
  const distribCols = listDistribution(random, nb, totalCols);
  for (let j = 0; j < nb; ++j) {
    const pos = [j % 2 ? border : W - border, 100 + ~~(j / 2) * 60];
    const offset = (random() < 0.5 ? 1 : -1) * (0.05 * random() + 0.2 * random() * difficulty);
    const speed = 300 - 280 * random() * difficulty * moreCols;
    const col = distribCols[j];
    const holes = range(Math.min(col * (0.2 * (1 - difficulty) + 0.4 * random() * random()), col - 1));
    const pattern = random() < 0.2 ? genRepeatPatterns(random) : rotatingHolesPattern(col, holes);
    chunk.snowballs.push(nSpawner(snowballScale, pos, col, offset, speed, pattern, 0.25, 0.1));
  }
  return chunk;
}
function doubleRoadChunk(random, difficulty) {
  const diffs = random() < 0.5 ? [difficulty / 2, difficulty] : [difficulty, difficulty / 2];
  const roads1 = roadGen(random, 0, diffs[0], 5);
  const dist = 160 - 80 * random() - 60 * difficulty * random();
  const ystart = roads1.length * ROAD_DIST;
  const yend = roads1.length * ROAD_DIST + dist;
  const remaining = ~~((CHUNK - yend) / ROAD_DIST);
  const roads2 = roadGen(random, yend, diffs[1], remaining);
  const snowballs = [];
  if (random() > mix(random(), difficulty, 0.8)) {
    snowballs.push({
      scale: () => 0.5,
      pos: [5, ystart + dist * 0.5],
      vel: 0.1 + 0.1 * random(),
      ang: 0,
      randAng: 0.8 * random(),
      speed: 500 + 1000 * random(),
      life: BALL_LIFE,
      edge: true,
    });
  }
  return { roads: roads1.concat(roads2), snowballs, fireballs: [] };
}
function standardChunk(random, difficulty, i) {
  const chunk = emptyChunk();
  const fireballScaleMaker = (genSize) => (r) => genSize * (0.8 + 0.4 * r());
  const snowballScale = (r) => 0.3 + 0.3 * r() * r();
  const maxRoad = 6;
  if (i > 0) chunk.roads = roadGen(random, 0, difficulty, maxRoad);
  const roadCount = chunk.roads.length;
  const roadHeight = ROAD_DIST * roadCount;
  const maxRoadVel = Math.max(...chunk.roads.map((r) => r.vel));
  const roadDifficulty = !roadCount ? 0 : Math.max(0, Math.min((roadCount / maxRoad) * (roadCount / maxRoad) + 2 * (maxRoadVel - 0.05), 1));
  const gridx = 6;
  const gridy = 5;
  const spawnyfrom = roadHeight;
  const spawnheight = CHUNK - roadHeight;
  const xRange = range(gridx - 1).map((k) => Math.floor(((k + 1) * W) / gridx));
  const yRange = range(gridy - 1).map((k) => Math.floor(spawnyfrom + ((k + 1) * spawnheight) / gridy));
  const spawnerSpots = [];
  for (const px of xRange) for (const py of yRange) spawnerSpots.push([px, py]);
  let nb, n, offset, speed, a, pos;
  if (i > 1 && random() < 0.9) {
    nb = 2 * random() * random();
    for (let j = 0; j < nb; ++j) {
      pos = spawnerSpots.splice(~~(random() * spawnerSpots.length), 1)[0];
      n = 1 + ~~(random() * random() + 5 * random() * random() * random());
      offset = random() * (random() * 0.3 + (0.1 * (i % 24)) / 24);
      a = random() * random();
      speed = (1.1 - a) * mix(600, 200, roadDifficulty);
      chunk.snowballs.push(nSpawner(snowballScale, pos, n, offset, speed, random() < a ? genRepeatPatterns(random) : null, 0.22, 0.05));
    }
  }
  if (i > 4 && random() < 0.9) {
    nb = 3 * (1 - roadDifficulty) * random() * random();
    for (let j = 0; j < nb; ++j) {
      pos = spawnerSpots.splice(~~(random() * spawnerSpots.length), 1)[0];
      n = 1 + ~~(random() * random() + 5 * random() * random() * random());
      offset = random() * random() * 0.3;
      a = random() * random();
      speed = (1.1 - a) * mix(100, 600, roadDifficulty);
      chunk.fireballs.push(
        nSpawner(
          fireballScaleMaker(0.4 + 0.3 * difficulty + 2 * random() * (1 - a) * (1 - a)),
          pos,
          n,
          offset,
          speed,
          random() * random() > a ? genRepeatPatterns(random) : [~~(10 + 50 * random()), -1],
          0.25 - 0.2 * random() * a,
        ),
      );
    }
  }
  return chunk;
}
function passageChunk(random, difficulty) {
  const chunk = emptyChunk();
  const holesNb = (3 * random()) | 0;
  const div = (holesNb + 2 + 1 * random() + (3 + 3 * random()) * difficulty) | 0;
  const holes = [];
  for (let h = holesNb; h >= 0; --h) {
    const hn = (div * random()) | 0;
    if (!holes.includes(hn)) holes.push(hn);
  }
  const fireballScale = (r) => 0.2 * difficulty + 0.4 + 0.3 * r() + 0.2 * difficulty * r();
  const snowballScale = (r) => 0.3 * difficulty + 0.2 + 0.3 * r() * r();
  for (let i = 1; i < div; ++i) {
    if (holes.includes(i)) continue;
    const left = random() < 0.5;
    const snow = random() < 0.5 * (1 - difficulty) + 0.2 * random();
    const speed = 40 + 50 * random() + 30 * (1 - difficulty);
    const pattern = genRepeatPatterns(random);
    (snow ? chunk.snowballs : chunk.fireballs).push({
      scale: snow ? snowballScale : fireballScale,
      pos: [left ? 0 : W, Math.floor((i * CHUNK) / div)],
      vel: 0.2 + 0.1 * random(),
      ang: left ? 0 : PI,
      speed,
      pattern,
      life: BALL_LIFE,
      edge: true,
    });
  }
  let n;
  if (random() < difficulty) {
    n = ~~(2 + random() + 2 * random() * difficulty);
    chunk.fireballs.push({
      scale: fireballScale,
      pos: [random() * W, random() < 0.5 ? 30 : CHUNK - 30],
      vel: 0.2,
      rot: (0.02 * random() + TWO_PI) / n,
      count: n,
      speed: 100,
      pattern: genRepeatPatterns(random),
      life: BALL_LIFE,
    });
  }
  if (random() < 0.2) {
    n = ~~(1 + 2 * random() + 4 * random() * random());
    chunk.snowballs.push({
      scale: snowballScale,
      pos: [random() * W, random() < 0.5 ? 30 : CHUNK - 30],
      vel: 0.2,
      rot: (0.04 * random() + TWO_PI) / n,
      count: n,
      speed: 10 + 100 * random(),
      pattern: [100, -200],
      life: BALL_LIFE,
    });
  }
  return chunk;
}
const GENERATORS = { hell: hellChunk, blizzard: blizzardChunk, standard: standardChunk, double: doubleRoadChunk, passage: passageChunk };

function expandPattern(p) {
  if (!p || !p.length) return null;
  const out = [];
  for (const v of p) {
    const n = Math.min(Math.abs(v), 20000);
    for (let i = 0; i < n && out.length < 20000; i++) out.push(v > 0 ? 1 : 0);
  }
  if (!out.length) return null;
  if (!out.includes(1)) return new Uint8Array(1); // never fires
  return Uint8Array.from(out);
}

/** Chunk i covers world y ∈ [-i*CHUNK, -i*CHUNK + CHUNK]. Chunk 0 is the start area (empty). */
export function generateChunk(seed, i, rules = RULES, noRocks = false) {
  if (i < 1) return { i, type: 'home', difficulty: 0, roads: [], spawners: [], barriers: [], pickups: [] };
  if (rules >= CROSS_RULES) {
    // rules ≥ 23: a road crossing fills the whole chunk (own random stream per block of chunks; never
    // on a chunk with a golden carrot)
    const spec = crossingSpec(rng(seed + '-carref-' + Math.floor(i / 5)), i, rules); // (rules ≥ 26: shaped roads)
    if (spec && !goldChunks(seed).includes(i)) {
      const zone = makeCrossing(spec, i);
      const difficulty = 0.2 * ((i / 16) % 1) + 0.5 * ((i / 32) % 1) + 0.3 * (i / 64);
      return { i, type: 'carrefour', difficulty, roads: [], spawners: [], barriers: [], pickups: crossingPickups(zone, spec, i), zone, hazards: [] };
    }
  }
  const random = rng(seed + '-' + i);
  const difficulty = 0.2 * ((i / 16) % 1) + 0.5 * ((i / 32) % 1) + 0.3 * (i / 64) + 0.8 * random() * random() * random();
  let g = 'standard';
  if (random() < 0.08 * smoothstep(0, 8, i)) g = 'blizzard';
  if (random() < 0.15 * smoothstep(0, 8, i)) g = 'hell';
  if (random() < 0.3 * smoothstep(0, 4, i)) g = 'passage';
  if (random() < 0.2 * smoothstep(0, 4, i)) g = 'double';
  const raw = GENERATORS[g](random, difficulty, i);
  const y0 = -i * CHUNK;
  const roads = raw.roads.map((r, j) => ({ id: i * 100 + j, y: y0 + r.y, ltr: r.leftToRight, first: r.first, last: r.last }));
  const spawners = [];
  let k = 0;
  const base = hashStr(seed + ':' + i);
  raw.roads.forEach((r, j) => {
    const life = (W + 200) / r.vel;
    // rules ≥ 6: the same rows of cars, spread out (bumper-to-bumper rows read badly); the holes are
    // shortened so that the time between two rows stays about the same
    const roomy = rules >= 6;
    const seq = roomy ? r.seq.map((v) => (v < 0 ? Math.min(-1, Math.round(v / CAR_SPREAD)) : v)) : r.seq;
    spawners.push({
      kind: 'car',
      x: r.leftToRight ? -100 : W + 100,
      y: y0 + r.y + ROAD_H / 2,
      ang: r.leftToRight ? 0 : PI,
      rot: 0,
      speed: roomy ? r.speed * CAR_SPREAD : r.speed,
      vel: r.vel,
      pat: expandPattern(seq),
      count: 1,
      life,
      randAng: 0,
      randVel: 0,
      front: 0,
      scale: null,
      seed: (base + 7919 * ++k) >>> 0,
      road: roads[j],
    });
  });
  const add = (kind, s) => {
    // rules ≥ 21: at most 8 directions per cannon (feedback 25): the same slow drift of the head, its
    // step spread over 8 barrels instead of n (rot = (offset + 2π) / n → (offset + 2π) / 8)
    if (rules >= 21 && (s.count || 1) > 8) s = { ...s, rot: (s.rot * s.count) / 8, count: 8 };
    spawners.push({
      kind,
      x: s.pos[0],
      y: y0 + s.pos[1],
      ang: s.ang || 0,
      rot: s.rot || 0,
      speed: Math.max(10, s.speed),
      vel: s.vel,
      pat: expandPattern(s.pattern),
      count: s.count || 1,
      life: s.life || BALL_LIFE,
      randAng: s.randAng || 0,
      randVel: s.randVel || 0,
      front: kind === 'snow' ? 40 : 20,
      scale: s.scale,
      seed: (base + 7919 * ++k) >>> 0,
      edge: Boolean(s.edge),
    });
  };
  raw.snowballs.forEach((s) => add('snow', s));
  raw.fireballs.forEach((s) => add('fire', s));
  const barriers = genBarriers(seed, i, y0, roads, spawners, rules);
  let pickups = rules >= 2 ? genPickups(seed, i, y0, g, roads, spawners, barriers) : [];
  let zone = null;
  let bars = barriers;
  if (rules >= 4) {
    zone = genZone(seed, i, y0, difficulty, roads, spawners, pickups, rules);
    if (!zone && rules >= 9) zone = genBiome(seed, i, y0, difficulty, roads, spawners, pickups, barriers, rules);
    if (zone) {
      // what lies in the river / on the rails / inside a house goes away
      const blocked = (x, y, rad) => zoneBlocks(zone, x, y, rad);
      bars = barriers.filter(
        (b) =>
          !b.maze &&
          !blocked(b.x, b.y, Math.max(b.w, b.h) / 2) &&
          !(zone.kind === 'workshop' && b.y + barExt(b)[1] > zone.y0 - 10 && b.y - barExt(b)[1] < zone.y1 + 10),
      );
      pickups = pickups.filter((it) => !blocked(it.x, it.y, PICKUP_R[it.kind]));
      // rules ≥ 44 (Kanban #179): no cannon in a village street (genZone already laid the houses without them)
      if (villageClearsCannons(seed, i, y0, zone, rules)) {
        for (let j = spawners.length - 1; j >= 0; j--) if (cannonInVillage(spawners[j], zone)) spawners.splice(j, 1);
      }
      for (const c of zone.chimneys || []) spawners.push(c);
    }
  }
  let hazards = [];
  if (rules >= 5) {
    hazards = genHazards(seed, i, y0, roads, spawners, zone, rules);
    for (const h of hazards)
      if (h.kind === 'plow' || h.kind === 'salt')
        bars = bars.filter((b) => !(b.y + barExt(b)[1] > h.y - h.h / 2 - 8 && b.y - barExt(b)[1] < h.y + h.h / 2 + 8));
    if (bars.some((b) => b.maze) && bars.filter((b) => b.maze).length < barriers.filter((b) => b.maze).length) bars = bars.filter((b) => !b.maze); // a maze stays whole or goes
  }
  if (rules >= 9) pickups = pickups.concat(genMounds(seed, i, y0, roads, spawners, bars, pickups, zone, hazards, rules));
  // B14 (rules ≥ 36): if the chunk below has a tall curved bobsleigh extending into this chunk,
  // clear overlapping roads, car spawners, barriers, zone and hazards so the track stays clear.
  let outRoads = roads;
  let outSpawners = spawners;
  let outZone = zone;
  if (rules >= 36 && i > 3 && drawnKind(seed, i - 1) === 'sled') {
    const prevBob = bobsleighSpec(seed, i - 1);
    if (prevBob.len > CHUNK - 24) {
      const prev = generateChunk(seed, i - 1, rules, true); // (its zone only: never its rocks)
      if (prev.zone?.kind === 'sled' && prev.zone.y0 < y0 + CHUNK) {
        const top = prev.zone.y0 - 30;
        const hitRoadIds = new Set(outRoads.filter((rd) => rd.y + ROAD_H > top).map((rd) => rd.id));
        if (hitRoadIds.size) {
          outRoads = outRoads.filter((rd) => !hitRoadIds.has(rd.id));
          outSpawners = outSpawners.filter((sp) => !sp.road || !hitRoadIds.has(sp.road.id));
        }
        bars = bars.filter((b) => b.y + barExt(b)[1] <= top);
        if (outZone && outZone.y1 > top) {
          outZone = null;
          // rules ≥ 44 (Kanban #181): the chimneys (village) or vents (lava) of the piece go with it
          if (rules >= ZONE_GONE_RULES && zone.chimneys?.length) outSpawners = outSpawners.filter((sp) => !zone.chimneys.includes(sp));
        }
        hazards = hazards.filter((h) => h.y == null || h.y + (h.h || 30) / 2 <= top);
      }
    }
  }
  // rules ≥ GRIZZLY_RULES: the grizzly of a pine forest (its own stream, drawn last: nothing else moves)
  const den = rules >= GRIZZLY_RULES ? grizzlyDen(seed, i, outZone) : null;
  if (den) hazards = hazards.concat(den);
  const out = { i, type: g, difficulty, roads: outRoads, spawners: outSpawners, barriers: bars, pickups, zone: outZone, hazards };
  if (rules >= TRACK_ROCK_RULES && i >= 2 && !noRocks) {
    // rules ≥ 45 (Kanban #183): rocks on the field in some rocky stretches (rochers-piste.js); in the heart
    // of the stretch (a scree of mountain), no road crosses it any more (nor a snowplough's lane), and no fence
    // nor hay bale stands there
    if (trackDensity(seed, y0 + CHUNK / 2) >= ROCK_CORE && (out.roads.length || hazards.some((h) => h.h) || bars.length)) {
      out.roads = [];
      out.spawners = out.spawners.filter((sp) => sp.kind !== 'car');
      out.hazards = hazards.filter((h) => !h.h);
      out.barriers = [];
    }
    const tr = trackRocks(seed, out, {
      rules,
      bobTop: () => bobTopOver(seed, i, y0, rules),
      // the barriers of the chunks next to it (a fence just past the edge: the rocks leave room to go around it)
      near: () => [i - 1, i + 1].flatMap((k) => generateChunk(seed, k, rules, true).barriers),
    });
    if (tr) ((out.rocks = tr.rocks), (out.rockPath = tr.path));
  }
  return out;
}

/** Rules ≥ VILLAGE_CANNON_RULES: this village street has no cannon (genZone lays its houses without them,
 *  generateChunk removes them), unless the tall bobsleigh of the chunk below takes the street away: then
 *  everything stays as before. */
function villageClearsCannons(seed, i, y0, z, rules) {
  return z.kind === 'village' && rules >= VILLAGE_CANNON_RULES && !(z.y1 > (bobTopOver(seed, i, y0, rules) ?? Infinity));
}

/** Rules ≥ 36: the top (minus its margin) of the tall bobsleigh of chunk i - 1 when it reaches into chunk i
 *  (what is above it in chunk i stays, the rest is cleared, see generateChunk), else null. */
function bobTopOver(seed, i, y0, rules) {
  if (!(rules >= 36 && i > 3 && drawnKind(seed, i - 1) === 'sled') || !(bobsleighSpec(seed, i - 1).len > CHUNK - 24)) return null;
  const prev = generateChunk(seed, i - 1, rules, true); // (its zone only: never its rocks)
  return prev.zone?.kind === 'sled' && prev.zone.y0 < y0 + CHUNK ? prev.zone.y0 - 30 : null;
}

/** Rules ≥ GRIZZLY_RULES: the grizzly's den in the pine forest z of chunk i, or null. From GRIZ_MIN_CHUNK,
 *  GRIZ_PROB of the forests: he sleeps at the edge of the field, along the forest, clear of its trees. */
export function grizzlyDen(seed, i, z) {
  if (i < GRIZ_MIN_CHUNK || z?.kind !== 'forest') return null;
  const r = rng(seed + '-grizzly-' + i);
  if (r() >= GRIZ_PROB) return null;
  const x = r() < 0.5 ? 20 : W - 20;
  for (let t = 0; t < 8; t++) {
    const y = Math.floor(z.y0 + 60 + r() * (z.y1 - z.y0 - 120));
    if ((z.solids || []).some((o) => Math.abs(o.x - x) < 40 && Math.abs(o.y - y) < 40)) continue;
    return { kind: 'grizzly', id: i * 100 + 97, x, y };
  }
  return null;
}

/** Hazards of a chunk (rules ≥ 5): a snowplough or a salt spreader on a lane of the field, a dog in
 *  its kennel, or sun patches. Functions of the seed and of the world time, like the cars. */
function genHazards(seed, i, y0, roads, spawners, zone, rules = RULES) {
  if (i < 4) return [];
  const base = genBaseHazards(seed, i, y0, roads, spawners, zone, rules);
  if (base.length) return base;
  if (rules >= UFO_RULES && i >= UFO_MIN_CHUNK) {
    const ru = rng(seed + '-ufo-' + i);
    const prob = i >= 40 ? 0.16 : 0.1;
    if (ru() < prob) {
      const id = i * 100 + 98;
      for (let t = 0; t < 6; t++) {
        const y = y0 + 110 + Math.floor(ru() * (CHUNK - 220));
        if (zone && y > zone.y0 - 40 && y < zone.y1 + 40) continue;
        return [
          {
            kind: 'ufo',
            id,
            y,
            r: UFO_R,
            ampX: 98 + Math.floor(ru() * 26),
            ampY: 42 + Math.floor(ru() * 34),
            periodX: 5600 + Math.floor(ru() * 3200),
            periodY: 4200 + Math.floor(ru() * 2800),
            phaseX: ru() * TWO_PI,
            phaseY: ru() * TWO_PI,
          },
        ];
      }
    }
  }
  return [];
}

function genBaseHazards(seed, i, y0, roads, spawners, zone, rules = RULES) {
  const r = rng(seed + '-haz-' + i);
  if (r() > 0.34) return [];
  let kind = ['plow', 'salt', 'dog', 'sun'][Math.floor(r() * 4)];
  // rules ≥ 20: no more sun patches (lights drifting on the snow, « pas intéressant »): another hazard instead
  if (kind === 'sun' && rules >= 20) kind = ['plow', 'salt', 'dog'][Math.floor(r() * 3)];
  const id = i * 100 + 98;
  const busy = (a, b) =>
    roads.some((rd) => b > rd.y - 30 && a < rd.y + ROAD_H + 30) ||
    (zone && b > zone.y0 - 30 && a < zone.y1 + 30) ||
    spawners.some((sp) => sp.kind !== 'car' && sp.y > a - 30 && sp.y < b + 30);
  if (kind === 'plow' || kind === 'salt') {
    const h = kind === 'plow' ? 40 : 30;
    for (let t = 0; t < 12; t++) {
      const y = y0 + 40 + Math.floor(r() * (CHUNK - 80));
      if (busy(y - h / 2, y + h / 2)) continue;
      return [{ kind, id, y, h, dir: r() < 0.5 ? 1 : -1, period: (kind === 'plow' ? 15000 : 13000) + Math.floor(r() * 7000), offset: Math.floor(r() * 12000) }];
    }
    return [];
  }
  if (kind === 'dog') {
    for (let t = 0; t < 12; t++) {
      const y = y0 + 60 + Math.floor(r() * (CHUNK - 120));
      if (busy(y - 30, y + 30)) continue;
      const left = r() < 0.5;
      return [{ kind, id, x: left ? 22 : W - 22, y }];
    }
    return [];
  }
  // sun patches drifting across the chunk
  const patches = [];
  const n = 2 + Math.floor(r() * 2);
  for (let k = 0; k < n; k++)
    patches.push({ x0: Math.floor(r() * (W + 200)), y: y0 + 60 + Math.floor(((k + r() * 0.8) * (CHUNK - 120)) / n), r: 48 + Math.floor(r() * 26) });
  return [{ kind: 'sun', id, patches, dir: r() < 0.5 ? 1 : -1 }];
}

/** Snowplough / salt spreader on its lane at time t: { k, on, x0, x1, front } (pure). */
export function laneAt(h, t) {
  const v = h.kind === 'plow' ? PLOW_V : SALT_V;
  const len = h.kind === 'plow' ? PLOW_LEN : SALT_LEN;
  const pass = (W + 400 + len) / v;
  const k = Math.floor((t - h.offset) / h.period);
  const dt = t - (k * h.period + h.offset);
  if (dt < 0 || dt >= pass) return { k, on: false, x0: 0, x1: 0, front: 0, dt, v };
  const front = h.dir > 0 ? -200 + v * dt : W + 200 - v * dt;
  return { k, on: true, x0: h.dir > 0 ? front - len : front, x1: h.dir > 0 ? front : front + len, front, dt, v };
}

/** Drawing only (retour 29): where the passes of a lane's truck are at time t, also before it enters
 *  and after it leaves (ext beyond the lane's ends), so that it comes in and goes away out of sight
 *  on a wide screen: [{ k, front }] (at most two). */
export function laneFronts(h, t, ext) {
  const v = h.kind === 'plow' ? PLOW_V : SALT_V;
  const len = h.kind === 'plow' ? PLOW_LEN : SALT_LEN;
  const k0 = Math.floor((t - h.offset) / h.period);
  const out = [];
  for (let k = k0 - 2; k <= k0 + 2; k++) {
    const dt = t - (k * h.period + h.offset);
    const d = -200 + v * dt; // distance from the lane's start
    if (d < -ext || d > W + 400 + len + ext) continue;
    out.push({ k, front: h.dir > 0 ? d : W - d });
  }
  return out.slice(-2);
}

/** The salty part of a lane at time t: [xa, xb] or null (the truck salts behind itself for SALT_TIME). */
export function saltStrip(h, t) {
  for (const back of [0, 1]) {
    const k = Math.floor((t - h.offset) / h.period) - back;
    const dt = t - (k * h.period + h.offset);
    const head = Math.min(dt, (W + 400) / SALT_V); // how far the truck went
    const tail = dt - SALT_TIME; // salt older than that is gone
    if (head <= 0 || tail >= head) continue;
    const at = (d) => (h.dir > 0 ? -200 + SALT_V * d : W + 200 - SALT_V * d);
    const a = at(Math.max(0, tail));
    const b = at(head);
    return [Math.min(a, b), Math.max(a, b)];
  }
  return null;
}

/** Sun patches of a chunk at time t: [{ x, y, r }] (pure). */
export function sunPatches(h, t) {
  const span = W + 400;
  return h.patches.map((p) => ({ x: -200 + ((((p.x0 + h.dir * SUN_V * t) % span) + span) % span), y: p.y, r: p.r }));
}

/** UFO flamethrower position and ground flame radius at time t: { x, y, r } (pure, deterministic). */
export function ufoAt(h, t) {
  const x = W / 2 + h.ampX * dsin((TWO_PI * t) / h.periodX + h.phaseX);
  const y = h.y + h.ampY * dcos((TWO_PI * t) / h.periodY + h.phaseY);
  return { x, y, r: h.r };
}

/** Rules ≥ UFO_FIRE_RULES: the patches of fire the UFO's flame left on the ground at time t, youngest
 *  first: [{ x, y, r, age, k }] (pure: patch k was dropped at k * UFO_DROP where the flame hit the ground,
 *  burns UFO_FIRE_LIFE ms and shrinks from 0.8 to 0.5 of the flame's radius). */
export function ufoFires(h, t) {
  const out = [];
  const k0 = Math.floor(t / UFO_DROP);
  for (let k = k0; k > k0 - UFO_FIRE_LIFE / UFO_DROP - 1; k--) {
    const td = k * UFO_DROP;
    const age = t - td;
    if (age >= UFO_FIRE_LIFE) break;
    if (td < 0) break;
    const u = ufoAt(h, td);
    out.push({ x: u.x, y: u.y, r: h.r * (0.8 - (0.3 * age) / UFO_FIRE_LIFE), age, k });
  }
  return out;
}

/** Rules ≥ 22: the winding course of a river, drawn from the zone stream (mid is set once placed). */
function riverShape(r) {
  const wide = r() < 1 / 3;
  const hw = (wide ? RIVER_WIDE + r() * 50 : ZONE_H.river + r() * 14) / 2; // a wide one: 120 … 170
  const a1 = Math.floor((10 + r() * 20) * (wide ? 0.5 : 1)); // a wide one winds less
  const a2 = 3 + Math.floor(r() * 6);
  const k1 = (Math.PI * 2) / (480 + r() * 520);
  const k2 = (Math.PI * 2) / (190 + r() * 120);
  const k3 = (Math.PI * 2) / (700 + r() * 500); // the width changes slowly: both banks follow the same course
  const p1 = r() * 6.283,
    p2 = r() * 6.283,
    p3 = r() * 6.283;
  return { wide, hw, a1, a2, k1, k2, k3, p1, p2, p3, mid: 0, box: Math.ceil(2 * (a1 + a2 + hw * 1.05)) };
}

/** The two banks of a river at x: [top, bottom] in y (pure; straight before rules 22). */
export function riverEdges(z, x) {
  const s = z.shape;
  if (!s) return [z.y0, z.y1];
  const sin = s.dt ? dsin : Math.sin; // rules ≥ RULES_DTRIG: the game's own
  const c = s.mid + s.a1 * sin(x * s.k1 + s.p1) + s.a2 * sin(x * s.k2 + s.p2);
  const hw = s.hw * (1 + 0.05 * sin(x * s.k3 + s.p3));
  return [c - hw, c + hw];
}

/** True if (x, y) is in the water of a river (not on its island; bridges are not checked here). */
export function inRiver(z, x, y) {
  const [a, b] = riverEdges(z, x);
  if (y < a || y > b) return false;
  const il = z.island;
  if (il) {
    const dx = (x - il.x) / il.rx;
    const dy = (y - il.y) / il.ry;
    if (dx * dx + dy * dy < 1) return false;
  }
  return true;
}

/** Rules ≥ 22: the piles of snow a snowplough left beside its lane at time t: [{ j, k, x, y }] (pure). */
export function plowPiles(h, t) {
  const rd = plowRidge(h, t);
  if (!rd) return [];
  const r = rng(h.id + '-pile-' + rd.k);
  r(); // the side (plowRidge)
  const out = [];
  for (let j = 0; j < PILE_N; j++) {
    const x = Math.floor(((j + 0.5) * W) / PILE_N + (r() - 0.5) * 44);
    const at = (h.dir > 0 ? x + 200 : W + 200 - x) / PLOW_V; // when the blade reaches x
    if (rd.dt >= at) out.push({ j, k: rd.k, x, y: rd.y });
  }
  return out;
}

/** Rules ≥ 22: the ridge of snow the plough pushes aside, on one side of its lane, from where it came
 *  in to its blade (or across the whole lane once gone), until its next pass (pure). */
export function plowRidge(h, t) {
  if (h.kind !== 'plow') return null;
  const k = Math.floor((t - h.offset) / h.period);
  const dt = t - (k * h.period + h.offset);
  if (dt < 0) return null;
  const side = rng(h.id + '-pile-' + k)() < 0.5 ? 1 : -1;
  const front = Math.min(dt * PLOW_V, W + 400);
  const x0 = h.dir > 0 ? -200 : W + 200 - front;
  const x1 = h.dir > 0 ? -200 + front : W + 200;
  return { k, dt, side, x0, x1, y: h.y + side * (h.h / 2 + 15) };
}

/** Rules ≥ 24: the side of its lane where a pass of the plough pushes its snow (one side, then the other). */
export const passSide = (h, k) => ((k + h.id) & 1 ? 1 : -1);

/** Rules ≥ 24: the piles of snow beside a plough lane at time t, three on each side, which stay: for each,
 *  the latest pass that left snow there (k) and its place and size. Its layers (0 to 2) depend on what
 *  the snowman took: stackLayers (pure). */
export function plowStacks(h, t) {
  if (h.kind !== 'plow') return [];
  const k = Math.floor((t - h.offset) / h.period);
  const dt = t - (k * h.period + h.offset);
  const out = [];
  for (const side of [-1, 1]) {
    const r = rng(h.id + '-stack-' + side);
    for (let j = 0; j < STACK_N; j++) {
      const x = Math.floor(((j + 0.5) * W) / STACK_N + (r() - 0.5) * 60);
      const size = 0.8 + r() * 0.45;
      const at = (h.dir > 0 ? x + 200 : W + 200 - x) / PLOW_V; // when the blade reaches x
      const kd = passSide(h, k) === side ? (dt >= at ? k : k - 2) : k - 1;
      out.push({ j, side, k: kd, x, y: h.y + side * (h.h / 2 + 15), size });
    }
  }
  return out;
}

/** The key of a pile of plowStacks for this pass in Sim.piles (taken ones). */
export const stackKey = (h, pl, k = pl.k) => `${h.id}:${k}:${pl.side}:${pl.j}`;
/** Layers of a pile (rules ≥ 24): 2, 1 if the one before was taken (only the newest snow is left), 0 if taken. */
export const stackLayers = (taken, h, pl) => (taken.has(stackKey(h, pl)) ? 0 : taken.has(stackKey(h, pl, pl.k - 2)) ? 1 : 2);

/** The key of a plough pile in Sim.piles (taken ones). */
export const pileKey = (h, pl) => h.id * 1e4 + pl.k * 10 + pl.j;

/** True if a thing at (x, y) of radius rad would sit in the water, on the rails or in a solid. */
function zoneBlocks(z, x, y, rad) {
  if ((z.kind === 'river' || z.kind === 'train' || z.kind === 'lava') && y + rad > z.y0 - 6 && y - rad < z.y1 + 6) return true;
  if ((z.belts || []).some((b) => x + rad > b.x0 && x - rad < b.x1 && y + rad > b.y0 && y - rad < b.y1)) return true;
  return (z.solids || []).some((o) => Math.abs(o.x - x) < o.w / 2 + rad + 6 && Math.abs(o.y - y) < o.h / 2 + rad + 6);
}

/** The kind of map piece drawn for chunk i (before placement: it may still not fit). */
function drawnKind(seed, i) {
  if (i < 3) return null;
  const r = rng(seed + '-zone-' + i);
  if (r() > 0.42) return null;
  return ['lake', 'sled', 'river', 'forest', 'village', 'train'][Math.floor(r() * 6)];
}

/** A map piece for some chunks (rules ≥ 4), from its own random stream. Never on a road, never
 *  over a golden carrot; there is always a way through (alleys, gaps between trees, bridges). */
function genZone(seed, i, y0, difficulty, roads, spawners, pickups, rules = RULES) {
  if (i < 3) return null;
  const r = rng(seed + '-zone-' + i);
  if (r() > 0.42) return null;
  const kinds = ['lake', 'sled', 'river', 'forest', 'village', 'train'];
  const kind = kinds[Math.floor(r() * kinds.length)];
  const shape = kind === 'river' && rules >= 22 ? riverShape(r) : null;
  // rules ≥ SLED.rules: one sled run at a time (none if one was drawn in the 4 chunks below), and longer
  if (kind === 'sled' && rules >= SLED.rules && [1, 2, 3, 4].some((k) => drawnKind(seed, i - k) === 'sled')) return null;
  const bob = kind === 'sled' && rules >= 36 ? bobsleighSpec(seed, i) : null;
  const h = shape ? shape.box : bob ? bob.len : kind === 'sled' && rules >= SLED.rules ? SLED.len : ZONE_H[kind];
  let a = null;
  if (bob) {
    // B14 (rules ≥ 36): variable-length bobsleigh (400..900 px). Place bottom inside chunk i and verify roads/gold clear.
    const c = y0 + CHUNK - 24 - h;
    const clearRoads = !roads.some((rd) => c + h > rd.y - 36 && c < rd.y + ROAD_H + 36);
    const clearGold = !pickups.some((it) => it.kind === 'gold' && it.y > c - 30 && it.y < c + h + 30);
    if (clearRoads && clearGold) a = c;
  } else {
    for (let t = 0; t < 12 && a == null; t++) {
      const c = y0 + 24 + Math.floor(r() * (CHUNK - 48 - h));
      const clearRoads = !roads.some((rd) => c + h > rd.y - 36 && c < rd.y + ROAD_H + 36);
      const clearGold = !pickups.some((it) => it.kind === 'gold' && it.y > c - 30 && it.y < c + h + 30);
      const clearCannons = kind !== 'river' && kind !== 'train' ? true : !spawners.some((sp) => sp.kind !== 'car' && sp.y > c - 34 && sp.y < c + h + 34);
      if (clearRoads && clearGold && clearCannons) a = c;
    }
  }
  if (a == null) return null;
  const z = { kind, y0: a, y1: a + h, id: i * 100 + 99 };
  if (bob && rules < 39) z.curve = bob.curve;
  if (shape) ((z.shape = shape), (shape.mid = a + h / 2), (z.flow = r() < 0.5 ? 1 : -1));
  if (shape && rules >= RULES_DTRIG) shape.dt = 1;
  // rules ≥ 44: the cannons of a village street go away (generateChunk), its houses no longer leave room for them
  const clear = villageClearsCannons(seed, i, y0, z, rules);
  const cannons = spawners.filter((sp) => sp.kind !== 'car' && !(clear && cannonInVillage(sp, z)));
  const nearCannon = (x, y, d) => cannons.some((sp) => Math.abs(sp.x - x) < d && Math.abs(sp.y - y) < d);
  if (kind === 'sled') {
    // flag gates down the run; the two posts are solid
    z.gates = [];
    z.solids = [];
    const sled = rules >= SLED.rules;
    const n = bob ? Math.max(4, Math.round(h / 115)) : sled ? 4 : 3 + Math.floor(r() * 2);
    const side = sled && r() < 0.5 ? 1 : 0; // (rules < SLED.rules: no draw, the stream stays as it was)
    if (sled) z.sled = { x: sledCenterX(z, a + h - 34), y: a + h - 34 };
    for (let g = 0; g < n; g++) {
      // rules ≥ SLED.rules: after the waiting sled, gates alternately on the left and on the right
      const gy = sled ? a + h - 110 - Math.floor((g * (h - 150)) / (n - 1)) : a + h - 40 - Math.floor((g * (h - 70)) / (n - 1));
      const cx = sledCenterX(z, gy);
      const hw = sledHalfW(z);
      const gap = rules >= 7 ? 104 : 84;
      const gx =
        bob && rules < 39
          ? Math.max(
              cx - hw + gap / 2 + 8,
              Math.min(
                cx + hw - gap / 2 - 8,
                cx +
                  ((g + side) % 2 ? Math.min(36, Math.max(12, hw - gap / 2 - 14)) : -Math.min(36, Math.max(12, hw - gap / 2 - 14))) +
                  Math.floor((r() - 0.5) * 16),
              ),
            )
          : sled
            ? W / 2 + ((g + side) % 2 ? 52 : -52) + Math.floor((r() - 0.5) * 20)
            : 70 + Math.floor(r() * (W - 140));
      z.gates.push({ id: z.id * 10 + g, x: gx, y: gy, gap });
      z.solids.push({ kind: 'post', x: gx - gap / 2, y: gy, w: 8, h: 8, color: g % 2 }, { kind: 'post', x: gx + gap / 2, y: gy, w: 8, h: 8, color: g % 2 });
    }
  } else if (kind === 'river') {
    // two or three bridges, never at the same place
    z.bridges = [];
    const n = 2 + Math.floor(r() * 2);
    for (let b = 0; b < n; b++) {
      const w = 58 + Math.floor(r() * 18);
      const lo = (b * W) / n + w / 2 + 6;
      const hi = ((b + 1) * W) / n - w / 2 - 6;
      z.bridges.push({ x: Math.floor(lo + r() * Math.max(1, hi - lo)), w });
    }
    // rules ≥ 24 (retour 30): one river in three has a single bridge, the only way across (unless he
    // jumps a narrow one); drawn from a stream of its own, so that the rest of the chunk does not move
    if (rules >= 24) {
      const rb = rng(seed + '-pont-' + i);
      if (rb() < ONE_BRIDGE) z.bridges = [z.bridges[Math.floor(rb() * z.bridges.length)]];
    }
    // rules ≥ 22: a wide river may hold an island in the widest stretch between two bridges
    if (shape && shape.wide && r() < 0.6) {
      const ends = [0, ...z.bridges.flatMap((b) => [b.x - b.w / 2, b.x + b.w / 2]), W];
      let best = null;
      for (let k = 0; k < ends.length; k += 2) if (!best || ends[k + 1] - ends[k] > best[1] - best[0]) best = [ends[k], ends[k + 1]];
      const rx = Math.min(64, Math.floor((best[1] - best[0]) / 2 - 18));
      if (rx >= 22) {
        const ix = Math.floor((best[0] + best[1]) / 2);
        z.island = { x: ix, y: riverEdges(z, ix).reduce((u, v) => u + v) / 2, rx, ry: Math.floor(shape.hw * 0.4) };
      }
    }
  } else if (kind === 'forest') {
    z.solids = [];
    const n = 5 + Math.floor(r() * 4);
    for (let t = 0; t < 40 && z.solids.length < n; t++) {
      const x = 30 + Math.floor(r() * (W - 60));
      const y = a + 30 + Math.floor(r() * (h - 60));
      const rad = 13 + Math.floor(r() * 5);
      if (nearCannon(x, y, 50)) continue;
      // wide gaps between trees at about the same height: a way through for a big snowman
      if (z.solids.some((o) => Math.abs(o.y - y) < 60 && Math.abs(o.x - x) < 120)) continue;
      z.solids.push({ kind: 'tree', id: z.id * 10 + z.solids.length, x, y, w: rad * 1.6, h: rad * 1.6, r: rad });
    }
  } else if (kind === 'village') {
    // two rows of houses with alleys, a market stall in between; chimneys throw sparks (fire)
    z.solids = [];
    z.chimneys = [];
    const base = hashStr(seed + ':village:' + i);
    for (const [row, ry] of [
      [0, a + 50],
      [1, a + h - 50],
    ]) {
      let x = 8 + Math.floor(r() * 30);
      while (x < W - 50) {
        const w = 58 + Math.floor(r() * 30);
        if (x + w > W - 4) break;
        const cx = x + w / 2;
        if (nearCannon(cx, ry, w / 2 + 40)) {
          x += w + 66; // a little square around the cannon
          continue;
        }
        z.solids.push({ kind: 'house', x: cx, y: ry, w, h: 46, color: Math.floor(r() * 4), row });
        if (r() < 0.55) {
          z.chimneys.push({
            kind: 'fire',
            chimney: true,
            x: cx + w * 0.22,
            y: ry - 8,
            ang: r() * TWO_PI,
            rot: 2.4,
            speed: 900 + Math.floor(r() * 500),
            vel: 0.08,
            pat: expandPattern([1, -1]),
            count: 1,
            life: 1700,
            randAng: 1.2,
            randVel: 0.3,
            front: 6,
            scale: (q) => 0.3 + 0.3 * q(),
            seed: (base + 7919 * (z.chimneys.length + 1)) >>> 0,
            edge: false,
          });
        }
        x += w + 66 + Math.floor(r() * 30); // an alley wide enough
      }
    }
    // the Christmas market on the square between the two rows (decoration: never in the way)
    z.market = [0, 1, 2].map((k) => ({ x: 40 + k * 120 + Math.floor(r() * 30), y: a + h / 2 + Math.floor((r() - 0.5) * 30), color: Math.floor(r() * 3) }));
  } else if (kind === 'train') {
    z.train = { dir: r() < 0.5 ? 1 : -1, period: 9000 + Math.floor(r() * 6000), offset: Math.floor(r() * 9000) };
  }
  return z;
}

/** A biome for a chunk without map piece (rules ≥ 9), from its own random stream: Santa's workshop
 *  (conveyor belts) from the 4th chunk, the lava field later (from the 10th, more and more often).
 *  Never on a road, a cannon or a golden carrot. */
function genBiome(seed, i, y0, difficulty, roads, spawners, pickups, barriers, rules = RULES) {
  if (i < 4) return null;
  const r = rng(seed + '-biome-' + i);
  const u = r();
  const lavaP = i >= 10 ? 0.08 + 0.17 * smoothstep(10, 24, i) : 0;
  // rules 17: the workshop is rarer (a treat, not a routine)
  const kind = u < lavaP ? 'lava' : u < lavaP + (rules >= 17 ? 0.08 : 0.17) ? 'workshop' : null;
  if (!kind) return null;
  const h = ZONE_H[kind];
  let a = null;
  for (let t = 0; t < 12 && a == null; t++) {
    const c = y0 + 24 + Math.floor(r() * (CHUNK - 48 - h));
    const clearRoads = !roads.some((rd) => c + h > rd.y - 36 && c < rd.y + ROAD_H + 36);
    const clearGold = !pickups.some((it) => it.kind === 'gold' && it.y > c - 30 && it.y < c + h + 30);
    if (clearRoads && clearGold) a = c;
  }
  if (a == null) return null;
  // the biome replaces the cannons that stood there (the belts and the lava are the challenge)
  for (let k = spawners.length - 1; k >= 0; k--) if (spawners[k].kind !== 'car' && spawners[k].y > a - 34 && spawners[k].y < a + h + 34) spawners.splice(k, 1);
  const b = a + h;
  const z = { kind, y0: a, y1: b, id: i * 100 + 99, solids: [] };
  if (kind === 'workshop' && rules >= 14) {
    // rules 14: every workshop is laid out differently (the user found them all the same)
    z.belts =
      rules >= 19
        ? beltContinuousPath(rng(seed + '-belts19-' + i), a, b)
        : rules >= 17
          ? beltPaths(rng(seed + '-belts17-' + i), a, b)
          : workshopBelts(rng(seed + '-belts-' + i), a, b);
    // elves at their benches on the edges, where no belt runs
    for (const [x, sd] of [
      [20, -1],
      [W - 20, 1],
    ]) {
      for (let t = 0; t < 30; t++) {
        const y = a + 40 + Math.floor(r() * (h - 80));
        if (z.belts.some((bt) => x + 14 > bt.x0 && x - 14 < bt.x1 && y + 14 > bt.y0 && y - 14 < bt.y1)) continue;
        z.solids.push({ kind: 'elf', x, y, w: 16, h: 16, side: sd, look: Math.floor(r() * 4) });
        break;
      }
    }
  } else if (kind === 'workshop') {
    // two sideways belts (opposite ways) around three columns: one carries you up, one down, one either
    const d = r() < 0.5 ? 1 : -1;
    const sv = 0.13;
    z.belts = [
      { id: 0, x0: 12, x1: W - 12, y0: b - 80, y1: b - 36, vx: d * sv, vy: 0 },
      { id: 1, x0: 12, x1: W - 12, y0: a + 36, y1: a + 80, vx: -d * sv, vy: 0 },
    ];
    const ways = [-1, 1, r() < 0.6 ? -1 : 1];
    for (let k = 2; k > 0; k--) {
      const j = Math.floor(r() * (k + 1));
      [ways[k], ways[j]] = [ways[j], ways[k]];
    }
    [62, 160, 258].forEach((cx, k) =>
      z.belts.push({ id: 2 + k, x0: cx - 25, x1: cx + 25, y0: a + 92, y1: b - 92, vx: 0, vy: ways[k] < 0 ? -BELT_V * 1.2 : BELT_V }),
    );
    // elves at their small workbenches, at the edges of the middle part (solid, like the gift sacks)
    for (const [x, side] of [
      [20, -1],
      [W - 20, 1],
    ])
      z.solids.push({ kind: 'elf', x, y: a + 104 + Math.floor(r() * (h - 208)), w: 16, h: 16, side, look: Math.floor(r() * 4) });
  } else {
    // a chain of rock islands from shore to shore (a careful snowman hops from one to the next),
    // plus a few loose ones; vents spit sparks (slow fireballs, like the village chimneys)
    z.islands = [];
    let x = 40 + Math.floor(r() * (W - 80));
    const isl = (ix, iy, rad) => z.islands.push({ x: ix, y: iy, r: rad });
    const steps = Math.ceil((h - 68) / 66);
    for (let k = 0; k <= steps; k++) {
      isl(x, Math.round(b - 34 - ((h - 68) * k) / steps), Math.floor(26 + r() * 9 - 5 * difficulty));
      x = Math.max(34, Math.min(W - 34, x + Math.floor((r() - 0.5) * 160)));
    }
    for (let t = 0, n = 2 + Math.floor(r() * 2); t < 20 && n > 0; t++) {
      const ix = 30 + Math.floor(r() * (W - 60));
      const iy = a + 40 + Math.floor(r() * (h - 80));
      if (z.islands.some((o) => Math.abs(o.x - ix) < 70 && Math.abs(o.y - iy) < 60)) continue;
      isl(ix, iy, Math.floor(18 + r() * 8));
      n--;
    }
    z.chimneys = [];
    const base = hashStr(seed + ':lava:' + i);
    const nv = 1 + (r() < 0.35 + 0.5 * difficulty ? 1 : 0);
    for (let t = 0; t < 30 && z.chimneys.length < nv; t++) {
      const vx = 30 + Math.floor(r() * (W - 60));
      const vy = a + 40 + Math.floor(r() * (h - 80));
      if (z.islands.some((o) => (o.x - vx) * (o.x - vx) + (o.y - vy) * (o.y - vy) < (o.r + 34) * (o.r + 34))) continue;
      if (z.chimneys.some((o) => Math.abs(o.x - vx) < 90 && Math.abs(o.y - vy) < 70)) continue;
      z.chimneys.push({
        kind: 'fire',
        chimney: true,
        vent: true,
        x: vx,
        y: vy,
        ang: r() * TWO_PI,
        rot: 2.4,
        speed: 760 + Math.floor(r() * 500),
        vel: 0.07,
        pat: expandPattern([1, -1]),
        count: 1,
        life: 1800,
        randAng: 1.4,
        randVel: 0.4,
        front: 4,
        scale: (q) => 0.28 + 0.25 * q(),
        seed: (base + 7919 * (z.chimneys.length + 1)) >>> 0,
        edge: false,
      });
    }
  }
  return z;
}

/** Small snow mounds (rules ≥ 9, own random stream): one now and then on open snow, and one before
 *  and after a lava field. Taking one gives MOUND_GIFT of snow. */
function genMounds(seed, i, y0, roads, spawners, bars, pickups, zone, hazards, rules) {
  if (i < 2) return [];
  if (rules >= 10) return genMoundsScarce(seed, i, y0, roads, spawners, bars, pickups, zone, hazards);
  const r = rng(seed + '-mound-' + i);
  const out = [];
  const R = PICKUP_R.mound;
  const free = (x, y) =>
    x > R + 8 &&
    x < W - R - 8 &&
    !roads.some((rd) => y + R > rd.y - 10 && y - R < rd.y + ROAD_H + 10) &&
    !bars.some((o) => Math.abs(o.x - x) < barExt(o)[0] + R + 12 && Math.abs(o.y - y) < barExt(o)[1] + R + 12) &&
    !spawners.some((sp) => sp.kind !== 'car' && Math.abs(sp.x - x) < R + 36 && Math.abs(sp.y - y) < R + 36) &&
    !pickups.concat(out).some((o) => Math.abs(o.x - x) < R + 18 && Math.abs(o.y - y) < R + 18) &&
    !(zone && y + R > zone.y0 - 12 && y - R < zone.y1 + 12) &&
    !hazards.some(
      (hz) =>
        ((hz.kind === 'plow' || hz.kind === 'salt') && Math.abs(hz.y - y) < hz.h / 2 + R + 10) ||
        (hz.kind === 'dog' && Math.abs(hz.x - x) < 50 && Math.abs(hz.y - y) < 50),
    );
  const want = [];
  if (zone?.kind === 'lava') want.push(zone.y1 + 40, zone.y0 - 40);
  if (r() < 0.3) want.push(null);
  if (r() < 0.1) want.push(null);
  want.forEach((wy, k) => {
    for (let t = 0; t < 10; t++) {
      const x = 30 + r() * (W - 60);
      const y = wy != null ? wy + (r() - 0.5) * 24 : y0 + 50 + r() * (CHUNK - 100);
      if (y < y0 + R || y > y0 + CHUNK - R) continue;
      if (!free(x, y)) continue;
      out.push({ id: i * 100 + 90 + k, kind: 'mound', x: Math.round(x), y: Math.round(y) });
      break;
    }
  });
  return out;
}

/** rules ≥ 10: mounds only where snow is scarce, far enough (≥ 800 m), plus one after a lava field. */
const MOUND_FROM = 16; // chunk index (50 m per chunk)
function genMoundsScarce(seed, i, y0, roads, spawners, bars, pickups, zone, hazards) {
  const lava = zone?.kind === 'lava';
  if (i < MOUND_FROM && !lava) return [];
  const r = rng(seed + '-mound-' + i);
  const dryHere = !spawners.some((sp) => sp.kind === 'snow');
  // previous chunk: same seeded generator, spawners only (no recursion into mounds)
  const dryBefore = dryHere && i >= MOUND_FROM && !rawSnowSpawners(seed, i - 1);
  const want = [];
  if (lava) want.push(zone.y0 - 40);
  else if (dryHere && dryBefore && r() < 0.4) want.push(null);
  if (!want.length) return [];
  const R = PICKUP_R.mound;
  const out = [];
  const free = (x, y) =>
    x > R + 8 &&
    x < W - R - 8 &&
    !roads.some((rd) => y + R > rd.y - 10 && y - R < rd.y + ROAD_H + 10) &&
    !bars.some((o) => Math.abs(o.x - x) < barExt(o)[0] + R + 12 && Math.abs(o.y - y) < barExt(o)[1] + R + 12) &&
    !spawners.some((sp) => sp.kind !== 'car' && Math.abs(sp.x - x) < R + 36 && Math.abs(sp.y - y) < R + 36) &&
    !pickups.some((o) => Math.abs(o.x - x) < R + 18 && Math.abs(o.y - y) < R + 18) &&
    !(zone && y + R > zone.y0 - 12 && y - R < zone.y1 + 12) &&
    !hazards.some(
      (hz) =>
        ((hz.kind === 'plow' || hz.kind === 'salt') && Math.abs(hz.y - y) < hz.h / 2 + R + 10) ||
        (hz.kind === 'dog' && Math.abs(hz.x - x) < 50 && Math.abs(hz.y - y) < 50),
    );
  want.forEach((wy, k) => {
    for (let t = 0; t < 12; t++) {
      const x = 30 + r() * (W - 60);
      const y = wy != null ? wy + (r() - 0.5) * 24 : y0 + 50 + r() * (CHUNK - 100);
      if (y < y0 + R || y > y0 + CHUNK - R) continue;
      if (!free(x, y)) continue;
      out.push({ id: i * 100 + 90 + k, kind: 'mound', x: Math.round(x), y: Math.round(y) });
      break;
    }
  });
  return out;
}

/** Number of snowball spawners chunk i would have (same draws as generateChunk, before zones). */
function rawSnowSpawners(seed, i) {
  if (i < 1) return 0;
  const random = rng(seed + '-' + i);
  const difficulty = 0.2 * ((i / 16) % 1) + 0.5 * ((i / 32) % 1) + 0.3 * (i / 64) + 0.8 * random() * random() * random();
  let g = 'standard';
  if (random() < 0.08 * smoothstep(0, 8, i)) g = 'blizzard';
  if (random() < 0.15 * smoothstep(0, 8, i)) g = 'hell';
  if (random() < 0.3 * smoothstep(0, 4, i)) g = 'passage';
  if (random() < 0.2 * smoothstep(0, 4, i)) g = 'double';
  return GENERATORS[g](random, difficulty, i).snowballs.length;
}

/** Rules-19 workshop: a single continuous winding conveyor belt entering under one side fence
 *  (extLeft/extRight) and exiting under the opposite fence, with 6 smooth 90° bends and all 4 directions. */
function beltContinuousPath(r, a, b) {
  const BW = 38 + Math.floor(r() * 5); // 38..42 px
  const speed = (0.95 + r() * 0.25) * BELT_V;
  const yTop = a + 16 + Math.floor(r() * 14);
  const yMid = a + 114 + Math.floor(r() * 16);
  const yBot = b - 16 - BW - Math.floor(r() * 14);
  const yExit = r() < 0.5 ? yTop + Math.floor(r() * 14) : yMid - 8 - Math.floor(r() * 12);
  const xA = 36 + Math.floor(r() * 22);
  const xB = 132 + Math.floor(r() * 20);
  const xC = 226 + Math.floor(r() * 22);

  let segs = [
    { x0: 0, x1: xB, y0: yTop, y1: yTop + BW, vx: speed, vy: 0, extLeft: true },
    { x0: xB, x1: xB + BW, y0: yTop, y1: yMid, vx: 0, vy: speed },
    { x0: xA + BW, x1: xB + BW, y0: yMid, y1: yMid + BW, vx: -speed, vy: 0 },
    { x0: xA, x1: xA + BW, y0: yMid, y1: yBot, vx: 0, vy: speed },
    { x0: xA, x1: xC, y0: yBot, y1: yBot + BW, vx: speed, vy: 0 },
    { x0: xC, x1: xC + BW, y0: yExit + BW, y1: yBot + BW, vx: 0, vy: -speed },
    { x0: xC, x1: W, y0: yExit, y1: yExit + BW, vx: speed, vy: 0, extRight: true },
  ];

  const flipX = r() < 0.5;
  const flipY = r() < 0.5;
  segs = segs.map((s, id) => {
    let { x0, x1, y0, y1, vx, vy, extLeft, extRight } = s;
    if (flipX) {
      [x0, x1] = [W - x1, W - x0];
      vx = -vx;
      [extLeft, extRight] = [extRight, extLeft];
    }
    if (flipY) {
      [y0, y1] = [a + b - y1, a + b - y0];
      vy = -vy;
    }
    return {
      id,
      x0: Math.round(x0),
      x1: Math.round(x1),
      y0: Math.round(y0),
      y1: Math.round(y1),
      vx,
      vy,
      short: true,
      ...(extLeft ? { extLeft: true } : {}),
      ...(extRight ? { extRight: true } : {}),
    };
  });
  return segs;
}

/** Belts of a rules-17 workshop: two or three long paths of belts that run on and sometimes turn
 *  (segments end to end, each one 90° from the previous), never overlapping, with the four ways. */
function beltPaths(r, a, b) {
  const out = [];
  const L = 18;
  const BW = 40 + Math.floor(r() * 8); // belt width
  const sp = (k = 1) => (0.9 + r() * 0.35) * BELT_V * k;
  const X0 = L + 10;
  const X1 = W - L - 10;
  const Y0 = a + 20;
  const Y1 = b - 20;
  const clash = (x0, x1, y0, y1, own) =>
    out.some((o) => !own.includes(o) && x0 < o.x1 + 8 && x1 > o.x0 - 8 && y0 < o.y1 + 8 && y1 > o.y0 - 8) ||
    own.some((o) => o !== own[own.length - 1] && x0 < o.x1 && x1 > o.x0 && y0 < o.y1 && y1 > o.y0);
  const DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  /** One path: from (x, y) (corner of the head square), heading d, segments of random lengths. */
  const path = (x, y, d, nSeg) => {
    const own = [];
    let cx = x;
    let cy = y;
    for (let k = 0; k < nSeg; k++) {
      let seg = null;
      // try the way chosen, then the other turn (a path does not stop at the first obstacle)
      for (const alt of k ? [d, [-d[0], -d[1]]] : [d]) {
        if (seg) break;
        d = alt;
        const [dx, dy] = d;
        let len = 120 + Math.floor(r() * 150); // along the way, in px
        for (; len >= 70 && !seg; len -= 20) {
          // the head square (cx, cy)-(cx+BW, cy+BW) is where this segment starts
          const x0 = dx > 0 ? cx : dx < 0 ? cx + BW - len : cx;
          const x1 = dx > 0 ? cx + len : dx < 0 ? cx + BW : cx + BW;
          const y0 = dy > 0 ? cy : dy < 0 ? cy + BW - len : cy;
          const y1 = dy > 0 ? cy + len : dy < 0 ? cy + BW : cy + BW;
          if (x0 < X0 || x1 > X1 || y0 < Y0 || y1 > Y1 || clash(x0, x1, y0, y1, own)) continue;
          seg = { x0, x1, y0, y1 };
        }
      }
      if (!seg) break;
      const [dx2, dy2] = d;
      const b2 = { id: out.length, ...seg, vx: dx2 ? dx2 * sp(1.1) : 0, vy: dy2 ? (dy2 < 0 ? -sp(1.2) : sp()) : 0, ...(dx2 ? { short: true } : {}) };
      // trim the tail square: the next segment starts there (no overlap between consecutive belts)
      const turn = k < nSeg - 1 && r() < 0.9;
      if (turn) {
        if (dx2 > 0) b2.x1 -= BW;
        else if (dx2 < 0) b2.x0 += BW;
        else if (dy2 > 0) b2.y1 -= BW;
        else b2.y0 += BW;
      }
      if (b2.x1 - b2.x0 < 30 || b2.y1 - b2.y0 < 30) break;
      out.push(b2);
      own.push(b2);
      if (!turn) break;
      // next head square = the trimmed tail square; turn left or right
      cx = dx2 > 0 ? b2.x1 : dx2 < 0 ? b2.x0 - BW : b2.x0;
      cy = dy2 > 0 ? b2.y1 : dy2 < 0 ? b2.y0 - BW : b2.y0;
      const side = r() < 0.5 ? 1 : -1;
      d = [-dy2 * side, dx2 * side];
    }
    return own.length;
  };
  const n = 2 + Math.floor(r() * 2);
  for (let k = 0, t = 0; k < n && t < 30; t++) {
    const d = DIRS[Math.floor(r() * 4)];
    const x = X0 + Math.floor(r() * (X1 - X0 - BW));
    const y = Y0 + Math.floor(r() * (Y1 - Y0 - BW));
    if (clash(x, x + BW, y, y + BW, [])) continue;
    if (path(x, y, d, 3 + Math.floor(r() * 3))) k++;
  }
  // the four ways, always: add a short belt for what is missing
  for (const [dx, dy] of DIRS.filter(([dx, dy]) => !out.some((o) => Math.sign(o.vx) === dx && Math.sign(o.vy) === dy))) {
    for (let t = 0; t < 400; t++) {
      const k = 1 - t / 500; // smaller and smaller until it fits
      const w = dx ? Math.max(36, (60 + r() * 50) * k) : Math.max(34, BW * k);
      const h = dx ? Math.max(34, BW * k) : Math.max(36, (60 + r() * 50) * k);
      const x = X0 + r() * (X1 - X0 - w);
      const y = Y0 + r() * (Y1 - Y0 - h);
      if (clash(x, x + w, y, y + h, [])) continue;
      out.push({
        id: out.length,
        x0: Math.round(x),
        x1: Math.round(x + w),
        y0: Math.round(y),
        y1: Math.round(y + h),
        vx: dx ? dx * sp(1.1) : 0,
        vy: dy ? (dy < 0 ? -sp(1.2) : sp()) : 0,
        ...(dx ? { short: true } : {}),
      });
      break;
    }
  }
  for (const o of out) for (const k of ['x0', 'x1', 'y0', 'y1']) o[k] = Math.round(o[k]);
  return out;
}

/** Belts of a rules-14 workshop between a and b: one of several layouts, with random places, sizes,
 *  speeds and ways, never overlapping, always with belts going up, down, left and right. Full-width
 *  sideways belts run into the gift machines; `short` sideways belts stop inside the field. */
function workshopBelts(r, a, b) {
  const out = [];
  const L = 18; // keep clear of the elves' benches at the field edges
  const sp = (k = 1) => (0.85 + r() * 0.5) * BELT_V * k;
  const free = (x0, x1, y0, y1) =>
    x0 >= 0 && x1 <= W && y0 >= a + 20 && y1 <= b - 20 && !out.some((o) => x0 < o.x1 + 8 && x1 > o.x0 - 8 && y0 < o.y1 + 8 && y1 > o.y0 - 8);
  const put = (x0, x1, y0, y1, vx, vy, short = false) => {
    ((x0 = Math.round(x0)), (x1 = Math.round(x1)), (y0 = Math.round(y0)), (y1 = Math.round(y1)));
    if (x1 - x0 < 30 || y1 - y0 < 30 || !free(x0, x1, y0, y1)) return false;
    out.push({ id: out.length, x0, x1, y0, y1, vx, vy, ...(short ? { short: true } : {}) });
    return true;
  };
  const way = () => (r() < 0.5 ? 1 : -1);
  const vert = (d) => (d < 0 ? -sp(1.2) : sp());
  // free bands between the full-width belts, for the columns
  const bands = () => {
    const full = out.filter((o) => !o.vy && !o.short).sort((p, q) => p.y0 - q.y0);
    const res = [];
    let y = a + 20;
    for (const o of full) (o.y0 - 8 - y >= 60 && res.push([y, o.y0 - 8]), (y = o.y1 + 8));
    if (b - 20 - y >= 60) res.push([y, b - 20]);
    return res;
  };
  const column = (dir, minLen = 60, maxLen = 190) => {
    for (let t = 0; t < 40; t++) {
      const bs = bands();
      if (!bs.length) return false;
      const [y0, y1] = bs[Math.floor(r() * bs.length)];
      const w = 36 + Math.floor(r() * 26);
      const x = L + 20 + r() * (W - 2 * L - 40 - w);
      const len = Math.min(y1 - y0, minLen + r() * (maxLen - minLen));
      const y = y0 + r() * (y1 - y0 - len);
      if (put(x, x + w, y, y + len, 0, vert(dir))) return true;
    }
    return false;
  };
  const layout = Math.floor(r() * 4);
  if (layout === 0) {
    // one or two full sideways belts somewhere, columns of random lengths in the free bands
    const d = way();
    const two = r() < 0.6;
    const bw = 34 + Math.floor(r() * 14);
    const y1 = two ? a + 24 + Math.floor(r() * 30) : a + 90 + Math.floor(r() * 60);
    put(12, W - 12, y1, y1 + bw, d * sp(1.15), 0);
    if (two) {
      const y2 = b - 24 - bw - Math.floor(r() * 30);
      put(12, W - 12, y2, y2 + bw, -d * sp(1.15), 0);
    }
    const n = 2 + Math.floor(r() * 3);
    for (let k = 0; k < n; k++) column(k === 0 ? -1 : k === 1 ? 1 : way());
  } else if (layout === 1) {
    // two long lanes (one up, one down) and a staircase of short sideways belts between them, ways alternating
    const lw = 40 + Math.floor(r() * 10);
    const la = L + 14 + Math.floor(r() * 50);
    const lb = W - L - 14 - lw - Math.floor(r() * 50);
    const ld = way();
    put(la, la + lw, a + 30 + r() * 40, b - 30 - r() * 40, 0, vert(ld));
    put(lb, lb + lw, a + 30 + r() * 40, b - 30 - r() * 40, 0, vert(-ld));
    const rows = 3 + Math.floor(r() * 2);
    let d = way();
    const span = lb - 12 - (la + lw + 12);
    for (let k = 0; k < rows; k++) {
      const y = a + 30 + ((b - a - 94) * k) / (rows - 1) + (r() - 0.5) * 10;
      const len = span * (0.55 + r() * 0.45);
      const x = la + lw + 12 + r() * (span - len);
      put(x, x + len, y, y + 34, d * sp(1.1), 0, true);
      d = -d;
    }
  } else if (layout === 2) {
    // a chequerboard of square pads, each one its own way
    const cols = 3 + Math.floor(r() * 2);
    const rows = 3;
    const cw = (W - 2 * L - 20) / cols;
    const rh = (b - a - 40) / rows;
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    const cells = [];
    for (let row = 0; row < rows; row++) for (let c = 0; c < cols; c++) cells.push([row, c]);
    // shuffle, so the four ways land anywhere
    for (let k = cells.length - 1; k > 0; k--) {
      const j = Math.floor(r() * (k + 1));
      [cells[k], cells[j]] = [cells[j], cells[k]];
    }
    let k = 0;
    for (const [row, c] of cells) {
      if (k >= 4 && r() < 0.25) continue;
      const sz = 44 + r() * (Math.min(cw, rh) - 56);
      const x = L + 10 + c * cw + (cw - sz) * r();
      const y = a + 20 + row * rh + (rh - sz) * r();
      const [dx, dy] = dirs[k < 4 ? k : Math.floor(r() * 4)];
      if (put(x, x + sz, y, y + sz, dx * sp(1.1), dy ? vert(dy) : 0, Boolean(dx))) k++;
    }
  } else {
    // the river of belts: one wide sideways belt in the middle, short columns feeding it from both sides
    const d = way();
    const bw = 48 + Math.floor(r() * 16);
    const y = Math.round((a + b) / 2 - bw / 2 + (r() - 0.5) * 40);
    put(12, W - 12, y, y + bw, d * sp(1.3), 0);
    const n = 2 + Math.floor(r() * 3);
    for (let k = 0; k < n; k++) column(k === 0 ? -1 : k === 1 ? 1 : way(), 50, 110);
  }
  // always the four ways (the challenge: pick the right belt): add what is missing where it fits
  const need = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ].filter(([dx, dy]) => !out.some((o) => Math.sign(o.vx) === dx && Math.sign(o.vy) === dy));
  for (const [dx, dy] of need) {
    for (let t = 0; t < 200; t++) {
      const k = 1 - t / 250; // smaller and smaller
      const w = dx ? (60 + r() * 60) * k : 34;
      const h = dx ? 32 : (60 + r() * 50) * k;
      const x = L + 10 + r() * (W - 2 * L - 20 - w);
      const y = a + 20 + r() * (b - a - 40 - h);
      if (put(x, x + Math.max(w, 34), y, y + Math.max(h, 32), dx * sp(1.1), dy ? vert(dy) : 0, Boolean(dx))) break;
    }
  }
  return out;
}

/** Conveyor belt under (x, y) in a workshop, or null. */
export function beltAt(z, x, y) {
  for (const b of z.belts || []) if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) return b;
  return null;
}
/** On the lava (not on a rock island)? */
export function onLava(z, x, y) {
  if (z.kind !== 'lava' || y <= z.y0 || y >= z.y1) return false;
  for (const o of z.islands) if ((x - o.x) * (x - o.x) + (y - o.y) * (y - o.y) < o.r * o.r) return false;
  return true;
}

/** Railway crossing: is a train passing at time t (ms)? Returns { k, x0, x1, warn } (pure). */
export function trainAt(z, t) {
  const tr = z.train;
  const pass = (W + 400 + TRAIN_LEN) / TRAIN_V; // from entering the view to leaving it
  const k = Math.floor((t - tr.offset + TRAIN_WARN) / tr.period);
  const t0 = k * tr.period + tr.offset; // front enters (x = -200 or W + 200)
  const dt = t - t0;
  const warn = dt >= -TRAIN_WARN && dt < pass;
  if (dt < 0 || dt >= pass) return { k, x0: 0, x1: 0, warn, on: false, front: 0 };
  const front = tr.dir > 0 ? -200 + TRAIN_V * dt : W + 200 - TRAIN_V * dt;
  const x0 = tr.dir > 0 ? front - TRAIN_LEN : front;
  const x1 = tr.dir > 0 ? front : front + TRAIN_LEN;
  return { k, x0, x1, warn, on: true, front };
}

/** Drawing only: the arms of a railway crossing at time t (ms, pure): going down since the warning started
 *  (down, since ms), or going up since the train left. Same moment on every device (world clock). */
export function trainArmsPhase(z, t) {
  const tr = z.train;
  const pass = (W + 400 + TRAIN_LEN) / TRAIN_V;
  const k = Math.floor((t - tr.offset + TRAIN_WARN) / tr.period);
  const since = t - (k * tr.period + tr.offset - TRAIN_WARN);
  return since < TRAIN_WARN + pass ? { down: true, since } : { down: false, since: since - TRAIN_WARN - pass };
}

/** Rules ≥ 18: the two half-barrier arms of a railway crossing, solid while they are down (from the
 *  warning until the train has passed). Same geometry as drawn (gfx2.js: post at x -18 / W + 18,
 *  pivot 9 further in, 5 in front of the post, arm 150 long): near side (below the rails) from the left
 *  edge, far side (above) from the right edge. Low arms: a jump clears them, a roll goes through. */
export const ARM_LEN = 150;
export function crossingArms(z) {
  return [
    { side: 0, x: -9 + ARM_LEN / 2, y: z.y1 + 19, w: ARM_LEN, h: 5 },
    { side: 1, x: W + 9 - ARM_LEN / 2, y: z.y0 - 9, w: ARM_LEN, h: 5 },
  ];
}

/** The three chunks of a map that hide a golden carrot (spread over the first ~1 200 m). */
export function goldChunks(seed) {
  const r = rng(seed + '-gold');
  return [3 + Math.floor(r() * 5), 8 + Math.floor(r() * 6), 14 + Math.floor(r() * 9)];
}

/** Pickups of a chunk (rules ≥ 2): golden snowflakes, power-ups, golden carrots. Own random stream. */
function genPickups(seed, i, y0, type, roads, spawners, barriers) {
  const out = [];
  if (i < 2) return out;
  const r = rng(seed + '-pick-' + i);
  let k = 0;
  const free = (x, y, rad, cannonGap = 28) =>
    x > rad + 4 &&
    x < W - rad - 4 &&
    !roads.some((rd) => y + rad > rd.y - 8 && y - rad < rd.y + ROAD_H + 8) &&
    !barriers.some((b) => Math.abs(b.x - x) < barExt(b)[0] + rad + 10 && Math.abs(b.y - y) < barExt(b)[1] + rad + 10) &&
    !spawners.some((s) => s.kind !== 'car' && Math.abs(s.x - x) < rad + cannonGap && Math.abs(s.y - y) < rad + cannonGap) &&
    !out.some((o) => Math.abs(o.x - x) < rad + 14 && Math.abs(o.y - y) < rad + 14);
  const add = (kind, x, y) => out.push({ id: i * 100 + 70 + k++, kind, x: Math.round(x), y: Math.round(y) });
  // golden snowflakes: short lines of 3 to 5
  const groups = Math.floor(r() * 2.6);
  for (let g = 0; g < groups; g++) {
    const n = 3 + Math.floor(r() * 3);
    const x0 = 30 + r() * (W - 60);
    const yy = y0 + 60 + r() * (CHUNK - 120);
    const dx = (r() - 0.5) * 50;
    for (let j = 0; j < n; j++) {
      const x = x0 + dx * (j - n / 2) * 0.6;
      const y = yy - j * 26;
      if (free(x, y, PICKUP_R.flake)) add('flake', x, y);
    }
  }
  // a power-up now and then (the magic scarf more often in « hell » chunks)
  if (r() < 0.3) {
    const kind = type === 'hell' && r() < 0.6 ? 'scarf' : ['scarf', 'magnet', 'cocoa'][Math.floor(r() * 3)];
    for (let t = 0; t < 8; t++) {
      const x = 30 + r() * (W - 60);
      const y = y0 + 50 + r() * (CHUNK - 100);
      if (free(x, y, PICKUP_R[kind])) {
        add(kind, x, y);
        break;
      }
    }
  }
  // golden carrot: next to a fire cannon when there is one (risky), else anywhere free
  if (goldChunks(seed).includes(i)) {
    const fires = spawners.filter((s) => s.kind === 'fire');
    let done = false;
    for (let t = 0; t < 16 && !done; t++) {
      const f = fires.length ? fires[Math.floor(r() * fires.length)] : null;
      const a = r() * 6.283185307179586;
      const x = f ? f.x + dcos(a) * 46 : 30 + r() * (W - 60);
      const y = f ? f.y + dsin(a) * 46 : y0 + 50 + r() * (CHUNK - 100);
      if (free(x, y, PICKUP_R.gold, f ? 20 : 28)) {
        add('gold', x, y);
        done = true;
      }
    }
    for (let t = 0; t < 30 && !done; t++) {
      const x = 30 + r() * (W - 60);
      const y = y0 + 50 + r() * (CHUNK - 100);
      if (free(x, y, PICKUP_R.gold)) {
        add('gold', x, y);
        done = true;
      }
    }
  }
  return out;
}

/** Obstacles of a chunk: snow fences and hay bales. Never on a road, never on a cannon, never two
 *  at the same height (there is always a way around: at least 190 of the 320 units stay open). */
function genBarriers(seed, i, y0, roads, spawners, rules = RULES) {
  const out = [];
  if (i < 2) return out;
  const r = rng(seed + '-bar-' + i);
  const n = Math.floor(r() * (1.6 + 1.6 * smoothstep(2, 14, i)));
  const clear = (x, y, hw, hh) =>
    !roads.some((rd) => y + hh > rd.y - 45 && y - hh < rd.y + ROAD_H + 45) &&
    !spawners.some((s) => s.kind !== 'car' && Math.abs(s.x - x) < hw + 45 && Math.abs(s.y - y) < hh + 45);
  for (let j = 0, tries = 0; out.length < n && tries < 12; tries++) {
    const fence = r() < 0.6;
    const w = fence ? 96 + Math.floor(r() * 34) : 40;
    const h = fence ? 12 : 30;
    const x = w / 2 + 6 + Math.floor(r() * (W - w - 12));
    const y = y0 + 50 + Math.floor(r() * (CHUNK - 100));
    if (!clear(x, y, w / 2, h / 2)) continue;
    if (out.some((b) => Math.abs(b.y - y) < 80)) continue;
    out.push({ id: i * 100 + 50 + j++, kind: fence ? 'fence' : 'bale', x, y, w, h });
  }
  const dt = rules >= RULES_DTRIG ? 1 : 0; // (trigonometry of the angled ones: the game's own from RULES_DTRIG)
  if (rules >= 33) {
    // rules ≥ 33 (retour 39, own random stream): some hay bales lie at an angle
    const rb = rng(seed + '-bale-angle-' + i);
    for (const b of out) {
      if (b.kind !== 'bale' || rb() > 0.4) continue;
      const a = (rb() < 0.5 ? -1 : 1) * (0.3 + rb() * 0.5);
      const [hw, hh] = barExt({ ...b, a, dt });
      if (b.x - hw > 2 && b.x + hw < W - 2 && clear(b.x, b.y, hw, hh)) ((b.a = a), dt && (b.dt = 1));
    }
  }
  if (rules < 22) return out;
  // rules ≥ 22 (own random streams, the fences above stay where they were): some fences at an angle…
  const ra = rng(seed + '-bar-angle-' + i);
  for (const b of out) {
    if (b.kind !== 'fence' || ra() > 0.45) continue;
    const a = (ra() < 0.5 ? -1 : 1) * (0.3 + ra() * 0.35);
    const [hw, hh] = barExt({ ...b, a, dt });
    if (b.x - hw > 2 && b.x + hw < W - 2 && clear(b.x, b.y, hw, hh)) ((b.a = a), dt && (b.dt = 1));
  }
  // …and now and then a small maze: rows of fences with a gap that moves from row to row
  const rm = rng(seed + '-maze-' + i);
  if (i < 4 || rm() > 0.3) return out;
  const rows = 3 + Math.floor(rm() * 2);
  const GAP = 104;
  const STEP = 84;
  const CLEAR = 64; // free corridor between two rows, measured along the whole width (a 300-life snowman walks through)
  let yc = null;
  for (let t = 0; t < 8 && yc == null; t++) {
    const c = y0 + 50 + Math.floor(rm() * (CHUNK - 100 - (rows - 1) * STEP));
    if (clear(W / 2, c + ((rows - 1) * STEP) / 2, W / 2, ((rows - 1) * STEP) / 2 + 20)) yc = c;
  }
  if (yc == null) return out;
  const mz = [];
  let side = rm() < 0.5 ? 0 : 2; // gap on the left (0), in the middle (1) or on the right (2)
  let id = i * 100 + 60;
  // the rows share one slant (as if laid along the same line), each one a little off, as by hand
  const slant = rm() < 0.3 ? 0 : (rm() < 0.5 ? -1 : 1) * (0.05 + rm() * 0.1);
  const jit = (d) => (rm() - 0.5) * 2 * d;
  // where a row's fences reach at x: [top, bottom] of the fence boards, or null where there is none
  const reach = (row, x) => {
    let top = Infinity,
      bot = -Infinity;
    for (const b of row) {
      const c = tcos(b.a, b.dt),
        t = ttan(b.a, b.dt);
      if (Math.abs(x - b.x) > (b.w / 2) * c) continue;
      const yy = b.y + (x - b.x) * t;
      const hh = b.h / 2 / c;
      top = Math.min(top, yy - hh);
      bot = Math.max(bot, yy + hh);
    }
    return top === Infinity ? null : [top, bot];
  };
  let prev = null;
  for (let k = 0; k < rows; k++) {
    const row = [];
    const y = Math.round(yc + k * STEP + jit(6));
    const a = slant + jit(0.03);
    const gap = 100 + Math.floor(rm() * 30);
    const gx = side === 0 ? 8 + gap / 2 : side === 2 ? W - 8 - gap / 2 : W / 2 + Math.floor(jit(50));
    // fences from the side walls to the gap; a long stretch is often two fences of different lengths,
    // overlapping a little (no hole), the second slightly behind
    for (const [x0, x1] of [
      [4 + Math.floor(rm() * 8), gx - gap / 2],
      [gx + gap / 2, W - 4 - Math.floor(rm() * 8)],
    ]) {
      if (x1 - x0 < 40) continue;
      if (x1 - x0 > 150 && rm() < 0.6) {
        const cut = x0 + (x1 - x0) * (0.35 + rm() * 0.3);
        // two fences of different lengths end to end, on the same slanted line
        row.push({
          id: id++,
          kind: 'fence',
          x: (x0 + cut) / 2,
          y: Math.round(y + ((x0 + cut) / 2 - (x0 + x1) / 2) * ttan(a, dt)),
          w: cut - x0,
          h: 12,
          a,
          maze: i,
          row: k,
        });
        row.push({
          id: id++,
          kind: 'fence',
          x: (cut + x1) / 2,
          y: Math.round(y + ((cut + x1) / 2 - (x0 + x1) / 2) * ttan(a, dt)),
          w: x1 - cut,
          h: 12,
          a,
          maze: i,
          row: k,
        });
      } else row.push({ id: id++, kind: 'fence', x: (x0 + x1) / 2, y, w: x1 - x0, h: 12, a, maze: i, row: k });
      if (dt) for (const b of row) if (b.a) b.dt = 1;
    }
    // never closer than CLEAR to the row before, anywhere along the width (the row moves down if needed)
    if (prev) {
      let need = 0;
      for (let x = 0; x <= W; x += 6) {
        const a0 = reach(prev, x),
          a1 = reach(row, x);
        if (a0 && a1) need = Math.max(need, a0[1] + CLEAR - a1[0]);
      }
      if (need > 0) for (const b of row) b.y += Math.ceil(need);
    }
    mz.push(...row);
    prev = row;
    side = side === 1 ? (rm() < 0.5 ? 0 : 2) : rm() < 0.6 ? 2 - side : 1; // never twice in the same place
  }
  const yEnd = Math.max(...mz.map((b) => b.y + barExt(b)[1]));
  if (yEnd > y0 + CHUNK - 20 || !clear(W / 2, (yc + yEnd) / 2, W / 2, (yEnd - yc) / 2 + 20)) return out;
  const kept = out.filter((b) => b.y + barExt(b)[1] < yc - 70 || b.y - barExt(b)[1] > yEnd + 70);
  return kept.concat(mz);
}

/** Half extents of a barrier's axis-aligned box (a fence may stand at an angle a since rules 22). */
export function barExt(b) {
  if (!b.a) return [b.w / 2, b.h / 2];
  const c = Math.abs(tcos(b.a, b.dt));
  const s = Math.abs(tsin(b.a, b.dt));
  return [(c * b.w + s * b.h) / 2, (s * b.w + c * b.h) / 2];
}

/** True if spawner s fires on beat k. */
export function spawnerFires(s, k) {
  if (!s.pat) return true;
  const L = s.pat.length;
  return s.pat[((k % L) + L) % L] === 1;
}

// ── the shared world ─────────────────────────────────────────────────────────
// The world (cars, cannon shots) is a pure function of (seed, world tick): everybody
// playing the same seed sees exactly the same thing at the same world tick, whatever
// the moment they started. World tick 0 is the epoch of the seed (given by the server).
//  - cars: analytic (spawned on beat k at k*speed, straight line, fixed life);
//  - shots: each chunk owns a small world simulation (shots move, die, explode on cars).
//    When a chunk becomes active at tick T it is simulated from T - BALL_WARM with no shot
//    alive: every shot alive at T was born after that, so the state at T does not depend
//    on when the chunk was activated (only on seed and T).
// What a player does (balls he eats, snow he loses) only changes his own copy.

export const BALL_WARM = Math.ceil(BALL_LIFE / TICK_MS) + 1;
export const PAUSE = DIRS + 1; // input value: the snowman is frozen (pause menu), the world goes on
export const DASH = 64; // input flag (added to the direction): start a dash / roll this tick
export const JUMP = 128; // input flag: small jump (rules ≥ 3)

export function playerSize(life) {
  const scale = 0.6 + life / 150;
  return { w: 50 * scale, h: 40 * scale };
}
/** The posts of the fence along the track stand FENCE_X outside the field (render3d: at -FENCE_X and
 *  W + FENCE_X), FENCE_IN for their inner side (posts 2.2 thick, planted a little off the line). */
export const FENCE_X = 9;
const FENCE_IN = 7;
/** How close to the field's edge his centre goes, for a snowman w wide: rules ≥ EDGE_RULES, his body
 *  (radius w / 4, as drawn and as it hits things) touches the fence; before, half his width inside. */
export const edgeHalf = (w, rules = RULES) => (rules >= EDGE_RULES ? w * 0.25 - FENCE_IN : w / 2);
export const toMeters = (maxProgress) => Math.floor(Math.max(0, -maxProgress) / 10);
export function ballHalf(b) {
  return (b.kind === 0 ? 19.2 : 9.6) * b.scale;
}

/** Cars of the road spawners of a chunk alive at world time t (ms). Pure. */
export function carsAt(chunk, t, out = []) {
  for (const s of chunk.spawners) {
    if (s.kind !== 'car') continue;
    const vx = s.ang === 0 ? s.vel : -s.vel;
    const k1 = Math.floor(t / s.speed);
    for (let k = Math.floor((t - s.life) / s.speed); k <= k1; k++) {
      const born = k * s.speed;
      if (born > t || t >= born + s.life || !spawnerFires(s, k)) continue;
      out.push({
        key: s.seed + ':' + k,
        k,
        x: s.x + vx * (t - born),
        y: s.y,
        vx,
        look: (rngInt(s.seed ^ Math.imul(k, 0x9e3779b1))() * 1e9) >>> 0,
        road: s.road.id,
      });
    }
  }
  // rules ≥ 23: the cars of a road crossing (any heading, carrefour.js)
  if (chunk.zone?.kind === 'carrefour') crossCars(chunk.zone, t, out, true);
  return out;
}

/** Shots of one chunk. state at world tick w is a pure function of (seed, chunk, w), minus what a player removed. */
class ChunkWorld {
  constructor(sim, chunk, w) {
    this.sim = sim;
    this.chunk = chunk;
    this.balls = [];
    this.w = w - BALL_WARM;
    const t0 = this.w * TICK_MS;
    this.last = chunk.spawners.map((s) => (s.kind === 'car' ? 0 : Math.floor(t0 / s.speed)));
    this.nearChunks = [chunk.i - 1, chunk.i, chunk.i + 1].map((i) => sim.chunk(i));
    this.near = this.nearChunks.filter((c) => c.roads.length || c.zone?.kind === 'carrefour');
    this.events = null; // warm-up: no events
    while (this.w < w) this.step();
  }

  step() {
    this.w++;
    const t = this.w * TICK_MS;
    const dt = TICK_MS;
    // move, grow, die
    const kept = [];
    for (const b of this.balls) {
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.kind === 1 && b.scale < b.target) b.scale = Math.min((t - b.born) * 0.005, b.target);
      if (t < b.die && b.x > -60 && b.x < W + 60) kept.push(b);
    }
    this.balls = kept;
    // new shots (beats of this tick)
    const wr = this.sim.wrecked;
    this.chunk.spawners.forEach((s, si) => {
      if (s.kind === 'car') return;
      if (s.chimney && wr?.size && wr.has(`c:${this.chunk.zone.id}:${this.chunk.zone.chimneys.indexOf(s)}`)) return (this.last[si] = Math.floor(t / s.speed)); // rules ≥ 33: its house was wrecked
      const kNow = Math.floor(t / s.speed);
      for (let k = Math.max(this.last[si] + 1, kNow - 400); k <= kNow; k++) if (spawnerFires(s, k)) this.#shoot(s, si, k, t);
      this.last[si] = kNow;
    });
    // shots hitting cars explode (cars are analytic); rules ≥ 35: hay bales obstruct shots too (retour #62)
    if (this.balls.length) {
      const cars = [];
      for (const c of this.near) carsAt(c, t, cars);
      if (cars.length) this.balls = this.balls.filter((b) => !hitsCar(b, cars, this.events));
      if (this.sim.rules >= 35 && this.balls.length) this.balls = this.balls.filter((b) => !hitsBale(b, this.sim, this.nearChunks, this.events));
    }
  }

  #shoot(s, si, k, t) {
    const r = rngInt(s.seed ^ Math.imul(k, 0x9e3779b1));
    const age = t - k * s.speed;
    const a = s.ang + s.rot * k + (s.randAng ? (r() - 0.5) * s.randAng : 0);
    const v = s.vel * (1 + (s.randVel ? (r() - 0.5) * s.randVel : 0));
    const ca = dcos(a);
    const sa = dsin(a);
    const x = s.x + s.front * ca + v * ca * age;
    const y = s.y + s.front * sa + v * sa * age;
    if (x < -60 || x > W + 60) return;
    const scale = s.scale(r);
    const kind = s.kind === 'snow' ? 0 : 1;
    this.balls.push({
      id: `${this.chunk.i}:${si}:${k}`,
      kind,
      x,
      y,
      vx: v * ca,
      vy: v * sa,
      scale: kind === 1 ? Math.min(age * 0.005, scale) : scale,
      target: scale,
      born: t - age,
      die: t - age + s.life,
      spin: r(),
    });
  }
}

function hitsCar(b, cars, events) {
  const h = ballHalf(b);
  for (const c of cars) {
    if (c.cross ? carHit(c, b.x, b.y, h, h, CAR_HW) : Math.abs(b.y - c.y) < h + CAR_HH && Math.abs(b.x - c.x) < h + CAR_HW) {
      if (events) events.push({ k: 'pop', kind: b.kind, x: b.x, y: b.y, s: b.scale });
      return true;
    }
  }
  return false;
}

/** Rules ≥ 35 (retour #62): a hay bale blocks snowballs and fireballs (circle vs rotated box). */
function ballHitsOBB(bx, by, r, x, y, w, h, a) {
  const dx = bx - x;
  const dy = by - y;
  const lim = (w > h ? w : h) * 0.72 + r;
  if (Math.abs(dx) > lim || Math.abs(dy) > lim) return false;
  let lu = dx;
  let lv = dy;
  if (a) {
    const ca = dcos(a);
    const sa = dsin(a);
    lu = dx * ca + dy * sa;
    lv = -dx * sa + dy * ca;
  }
  const hw = w / 2;
  const hh = h / 2;
  const cx = lu < -hw ? -hw : lu > hw ? hw : lu;
  const cy = lv < -hh ? -hh : lv > hh ? hh : lv;
  const ex = lu - cx;
  const ey = lv - cy;
  return ex * ex + ey * ey < r * r;
}

function hitsBale(b, sim, chunks, events) {
  const h = ballHalf(b);
  const broken = sim.broken;
  const bales = sim.bales;
  for (const c of chunks) {
    for (const bar of c.barriers || []) {
      if (bar.kind !== 'bale' || broken?.has(bar.id) || bales?.has(bar.id)) continue;
      if (ballHitsOBB(b.x, b.y, h, bar.x, bar.y, bar.w, bar.h, bar.a || 0)) {
        if (events) events.push({ k: 'pop', kind: b.kind, x: b.x, y: b.y, s: b.scale });
        return true;
      }
    }
  }
  if (bales?.size) {
    for (const [id, st] of bales) {
      if (broken?.has(id)) continue;
      if (ballHitsOBB(b.x, b.y, h, st.x, st.y, st.w || 40, st.h || 30, st.a || 0)) {
        if (events) events.push({ k: 'pop', kind: b.kind, x: b.x, y: b.y, s: b.scale });
        return true;
      }
    }
  }
  return false;
}

/** A box (half sizes hx, hy) at (x, y) touches a car of a crossing (rotated hit box, half length hl). */
function carHit(c, x, y, hx, hy, hl) {
  const o = carOverlap(c, x, y, hx, hy, hl, CAR_HH);
  return o[0] > 0 && o[1] > 0;
}

/** Deterministic slab intersection: does relative segment (sx, sy) -> (ex, ey) intersect [-rx, rx] x [-ry, ry]? */
function segHitsBox(sx, sy, ex, ey, rx, ry) {
  if (Math.abs(ex) < rx && Math.abs(ey) < ry) return true;
  if (Math.abs(sx) < rx && Math.abs(sy) < ry) return true;
  const dx = ex - sx;
  const dy = ey - sy;
  let t0 = 0;
  let t1 = 1;
  if (Math.abs(dx) < 1e-9) {
    if (Math.abs(sx) >= rx) return false;
  } else {
    let a = (-rx - sx) / dx;
    let b = (rx - sx) / dx;
    if (a > b) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (Math.abs(sy) >= ry) return false;
  } else {
    let a = (-ry - sy) / dy;
    let b = (ry - sy) / dy;
    if (a > b) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return false;
  }
  return t0 <= t1;
}

// ── a run ──────────────────────────────────────────────────────────────────
export class Sim {
  /** startTick: world tick of the start of the run (given by the server). */
  constructor(seed, { track = false, startTick = 0, rules = RULES } = {}) {
    this.seed = String(seed);
    this.rules = Math.max(1, Math.min(RULES, Math.floor(rules) || RULES));
    this.startTick = Math.floor(startTick) || 0;
    this.tick = 0;
    this.w = this.startTick; // world tick
    this.t = this.w * TICK_MS;
    this.chunkCache = new Map();
    this.active = new Map(); // chunk i -> ChunkWorld
    /** The menu's camera (y): the chunks alive are around it rather than around him. Never set in a run. */
    this.watchY = null;
    this.cars = [];
    this.own = []; // snow lost by this snowman (car hits): his own balls
    this.events = [];
    this.prng = rng(this.seed + ':player');
    this.p = {
      x: W / 2,
      y: H - 50,
      life: START_LIFE,
      maxProgress: H - MAX_MOVE_BACK - 25,
      moving: 0,
      dir: 0,
      vx: 0,
      vy: 0,
      dead: false,
      paused: false,
      w: 0,
      h: 0,
      dash: 0,
      dashCd: 0,
      dashDir: UP_DIR,
      bump: 0,
      scarf: 0,
      magnet: 0,
      cocoa: 0,
      air: 0,
      airMax: 0,
      jumpCd: 0,
      fresh: 0,
      zone: null,
      wet: 0,
      burn: 0,
      belt: 0,
      lava: 0,
      sled: 0,
      svx: 0,
      ufo: 0,
      carHitRef: 0,
    };
    Object.assign(this.p, playerSize(START_LIFE));
    this.stats = {
      snow: 0,
      fire: 0,
      cars: 0,
      roads: 0,
      maxLife: START_LIFE,
      dashes: 0,
      breaks: 0,
      flakes: 0,
      gold: 0,
      deflected: 0,
      powers: 0,
      magnetSnow: 0,
      dry: 0,
      jumps: 0,
      fresh: 0,
      gates: 0,
      trains: 0,
      splash: 0,
      waves: 0,
      plows: 0,
      salt: 0,
      dogs: 0,
      sun: 0,
      mounds: 0,
      belts: 0,
      lava: 0,
    };
    if (this.rules >= UFO_RULES) this.stats.ufo = 0;
    if (this.rules >= GRIZZLY_RULES) this.stats.grizzly = 0;
    this.packed = new Set(); // snow cells he already walked on (rules ≥ 3)
    this.packQueue = []; // [tick when it becomes packed, cell key]
    this.broken = new Set(); // barriers this snowman broke
    this.bales = new Map(); // rules ≥ 33: hay bales he pushed: id -> { id, x, y, w, h, a, v, roll, a0 }
    this.pushBalls = new Map(); // rules ≥ 35 (B13): giant snowballs left on the ground (fallen statue), pushable and persistent
    this.wrecked = new Set(); // rules ≥ 33: what a roll wrecked: 'h:<zone>:<i>' houses, 'm:<zone>:<k>' chalets, 'c:<zone>:<j>' their chimneys, 's:<zone>:<i>' statues
    this.taken = new Set(); // pickups this snowman took
    this.gates = new Set(); // sled gates passed
    this.sleds = new Set(); // rules ≥ SLED.rules: sled runs whose sled he took
    this.loose = null; // the sled he left (drawn only): { x, y, v, vx, z } sliding to a stop
    this.shaken = new Set(); // pines that dropped their snow
    this.trainHits = new Set(); // trains that hit him (once each)
    this.laneHits = new Set(); // plough / salt truck passes that hit him
    this.waves = new Map(); // plough pass → snow taken from its wave
    this.piles = new Set(); // rules ≥ 22: piles of snow left by a plough, taken
    this.tinyTold = new Set(); // rules ≥ 22: fences he was told he is too small to jump
    this.dogs = new Map(); // dog id → { x, y, mode: 'home' | 'chase' | 'done', since, bites, bit0, bit (rules ≥ 51) }
    this.bears = new Map(); // rules ≥ GRIZZLY_RULES: grizzly id → { x, y, mode, since, c0, mauls, hx, hy, fx, fy }
    this.snowMark = this.p.maxProgress; // where he last ate snow (longest stretch without snow)
    this.hitCars = new Set();
    this.summits = new Set(); // rules ≥ 23: roundabout mounds climbed (+10 once)
    this.rollSmashed = new Set(); // obstacles/cars already given a snow burst during the current roll
    this.crossed = new Set();
    this.lastCause = { cause: 'melt', vx: 0 };
    this.track = track ? [] : null;
    this.startSolids = startSolids(this.seed, this.rules);
    this.nextId = 1;
    if (this.rules >= ITEM_RULES) itemsInit(this); // rules ≥ 31: purse, pockets, merchants (items.js)
    this.#manageChunks();
    this.#refreshCars();
  }

  get score() {
    return toMeters(this.p.maxProgress);
  }

  /** The stats of the run. */
  get runStats() {
    return this.stats;
  }

  /** All shots currently simulated (active chunks + own). */
  get balls() {
    const out = [...this.own];
    for (const cw of this.active.values()) for (const b of cw.balls) out.push(b);
    return out;
  }

  chunk(i) {
    let c = this.chunkCache.get(i);
    if (!c) {
      c = generateChunk(this.seed, i, this.rules);
      if (this.shops && i >= 2) c = calmChunk(this, c); // rules ≥ 31: no cannon fires into a merchant's zone
      this.chunkCache.set(i, c);
      if (this.chunkCache.size > 64) this.chunkCache.delete(this.chunkCache.keys().next().value);
    }
    return c;
  }

  /** Advance one world tick with input (0 idle, 1..DIRS direction, PAUSE frozen; + DASH to roll). */
  step(input) {
    const p = this.p;
    this.events.length = 0;
    input = input | 0;
    // rules ≥ 31: bits 8..10 carry one action of the pockets / the merchant (items.js)
    let act = 0;
    if (input > 255 && this.rules >= ITEM_RULES && input >> ACT_SHIFT <= ACT_MAX) ((act = input >> ACT_SHIFT), (input &= 255));
    let dir = input & ~(DASH | JUMP);
    let dash = (input & DASH) !== 0;
    let jump = (input & JUMP) !== 0 && this.rules >= 3;
    if (input < 0 || input > 255 || dir > PAUSE) ((dir = 0), (dash = false), (jump = false));
    if (p.dead) ((dir = 0), (dash = false), (jump = false));
    if (p.sled) dash = false; // on the sled: no roll
    this.tick++;
    this.w++;
    this.t = this.w * TICK_MS;
    const dt = TICK_MS;
    p.paused = dir === PAUSE;
    const life0 = p.life;
    const px0 = p.x;
    const py0 = p.y;

    if (!p.dead && !p.paused) {
      if (this.shops) itemsStep(this, act);
      if (this.rules >= 35 && p.hop > 0 && p.air > 0 && p.sled) this.#sledOff('jump'); // spring launched while on sled
      if (p.dashCd > 0) p.dashCd--;
      if (dash && !p.roll && !p.dash && !p.dashCd && !(this.rules >= 35 && p.hop > 0 && p.air > 0) && p.life > dashMin(this.rules)) {
        if (this.rules >= 7) {
          p.life *= 0.5;
          this.rollSmashed.clear();
        } else {
          p.life -= dashCost(this.rules);
        }
        p.dash = dashTicks(this.rules);
        p.dashCd = dashCooldown(this.rules);
        p.dashDir = dir || p.dir || UP_DIR;
        this.stats.dashes++;
        this.events.push({ k: 'dash', x: p.x, y: p.y, dir: p.dashDir });
      }
      if (jump && !p.air && !p.jumpCd) {
        const oldSpring = this.rules < 35 && p.ressort > 0;
        p.air = p.airMax = oldSpring ? springAir(jumpTicks(p.life, this.rules)) : jumpTicks(p.life, this.rules);
        if (this.shops) p.hop = oldSpring ? 1 : 0; // rules 31..34: a spring jump clears cars, trains and hay bales
        this.stats.jumps++;
        this.events.push({ k: 'jump', x: p.x, y: p.y });
        if (p.sled) this.#sledOff('jump');
      }
      if (p.roll > 0) {
        if (p.sled) this.#sledOff('jump'); // rules ≥ SLED.rules: the endless roll gets him off the sled
        rollMove(this, dir, DIR_X, DIR_Y); // rules ≥ 31: the endless roll, steered (items.js)
      } else if (this.rules >= 35 && p.hop > 0 && p.air > 0) {
        // rules ≥ 35 (B18): spring multi-bounce, flies forward while steering left/right
        p.moving++;
        p.vx = dir ? DIR_X[dir] * 0.28 : 0;
        p.vy = -p.springV;
        if (dir) p.dir = dir;
      } else if (p.sled) {
        // riding the sled (rules ≥ SLED.rules): it goes forward by itself, the stick only steers (sliding)
        p.svx += ((dir ? DIR_X[dir] : 0) * SLED.steer - p.svx) * SLED.grip;
        p.moving++;
        p.vx = p.svx;
        p.vy = -p.sled;
      } else if (p.dash > 0) {
        // rolling: committed to its direction, fast (in rules ≥ 7: punchy launch tapering smoothly)
        const spd = this.rules >= 7 ? dashSpeed(this.rules) * mix(0.65, 1.15, p.dash / dashTicks(this.rules)) : dashSpeed(this.rules);
        p.dash--;
        p.moving++;
        p.vx = DIR_X[p.dashDir] * spd;
        p.vy = DIR_Y[p.dashDir] * spd;
      } else if (dir) {
        const momentum = this.rules >= 8 ? mix(1, 1.14, smoothstep(200, 6200, p.moving * dt)) : 1;
        const backMult = this.rules >= 8 && (DIR_Y[dir] > 0.25 || p.y > p.maxProgress + 20) ? 0.78 : 1;
        const speed =
          MOVE_SPEED * mix(0.5, 1, smoothstep(0, 200, p.moving * dt)) * momentum * backMult * (p.cocoa > 0 ? COCOA_SPEED : 1) * (this.shops ? speedMult(p) : 1);
        p.moving++;
        p.vx = DIR_X[dir] * speed;
        p.vy = DIR_Y[dir] * speed;
        p.dir = dir;
      } else {
        p.moving = 0;
        p.vx = p.vy = 0;
      }
      if (this.rules >= 4) this.#zoneMove(dt);
      if (p.sled) this.#sledMove(dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y < p.maxProgress) p.maxProgress = p.y;
      if (p.maxProgress < 0) p.life -= dt * MELT;
      if (this.rules >= 8) {
        // rules ≥ START_GATE.rules: before the run starts, he may walk down to the fence closing the start area
        // (rules ≥ START_FLOOR_RULES: his body stays above the rail, START_GATE_H high, as #collidePlayer sees it)
        const floor =
          this.rules >= START_GATE.rules && p.maxProgress >= 0
            ? this.rules >= START_FLOOR_RULES
              ? START_GATE.y - START_GATE_H / 2 - p.h * 0.3 - 1
              : START_GATE.y
            : H - 20;
        if (p.y > floor) p.y = floor;
      } else if (p.y > p.maxProgress + MAX_MOVE_BACK) {
        p.y = p.maxProgress + MAX_MOVE_BACK;
      }
      if (p.air > 0) {
        p.air--;
        if (!p.air) {
          this.events.push({ k: 'land', x: p.x, y: p.y, w: p.w });
          if (this.rules >= 35 && p.hop > 0) {
            if (!springNext(this)) p.jumpCd = jumpCooldown(p.airMax, this.rules);
          } else {
            p.hop = 0;
            p.jumpCd = jumpCooldown(p.airMax, this.rules);
          }
        }
      } else if (p.jumpCd > 0) p.jumpCd--;
      if (this.rules >= 5) this.#hazardMelt(dt);
      const freshAllowed = p.maxProgress < 0 || (this.rules >= RULES_43 && (p.aimant > 0 || p.magnet > 0));
      if (
        this.rules >= 3 &&
        !p.sled &&
        freshAllowed &&
        p.zone !== 'lake' &&
        (p.zone !== 'river' || (this.rules >= 22 && !p.wet)) &&
        p.zone !== 'workshop' &&
        p.zone !== 'lava' &&
        !p.sun &&
        !p.salt
      )
        this.#freshSnow(dt);
      else p.fresh = 0;
      if (p.wet && !p.air) p.life -= dt * MELT * ((this.rules >= 22 ? WATER_MELT_22 : WATER_MELT) - 1);
      if (p.lava) {
        p.life -= dt * MELT * (LAVA_MELT - 1);
        if (p.life <= 0) this.lastCause = { cause: 'fire', vx: 0 };
      }
      if (p.burn > 0) {
        p.burn--;
        p.life -= dt * MELT * BURN_MELT;
        if (p.life <= 0) this.lastCause = { cause: 'fire', vx: 0 };
      }
      if (p.scarf > 0) p.scarf--;
      if (p.magnet > 0) p.magnet--;
      if (p.cocoa > 0) p.cocoa--;
      if (this.snowMark - p.maxProgress > this.stats.dry) this.stats.dry = this.snowMark - p.maxProgress;
      this.#resize();
    } else {
      p.moving = 0;
      p.vx = p.vy = 0;
    }

    if (this.loose && this.loose.v > 0) {
      const l = this.loose;
      l.v = Math.max(0, l.v - SLED.decel * 1.6 * dt);
      l.vx *= 0.96;
      l.y -= l.v * dt;
      l.x = Math.max(12, Math.min(W - 12, l.x + l.vx * dt));
    }
    this.#manageChunks();
    for (const cw of this.active.values()) {
      cw.events = this.events;
      while (cw.w < this.w) cw.step();
    }
    this.#refreshCars();
    this.#stepOwn();

    if (p.dead || p.paused) return;
    if (p.magnet > 0 || (this.rules >= RULES_43 && p.aimant > 0)) this.#magnet();
    if (this.rules >= 33 && this.bales.size) this.#rollBales(dt);
    if (this.rules >= 35 && this.pushBalls.size) this.#stepPushBalls(dt);
    if (this.rules >= BALE_FLAT_RULES && this.bales.size) this.#flattenBales();
    this.#collidePlayer(px0, py0);
    this.#roadsCrossed();
    if (p.stone > 0 && p.life < life0) ((p.life = life0), this.#resize()); // rules ≥ 31: a stone loses no snow
    if (this.rules >= RULES_43 && p.carHitRef > 0 && p.life >= p.carHitRef) p.carHitRef = 0;
    if (p.life > this.stats.maxLife) this.stats.maxLife = p.life;
    if (p.life <= 0) {
      p.life = 0;
      p.dead = true;
      // vy, pvx, pvy: for the render only (the vehicle's and his own velocity, where his pieces fly)
      const c = this.lastCause;
      this.events.push({ k: 'die', x: p.x, y: p.y, cause: c.cause, vx: c.vx, vy: c.vy || 0, pvx: p.vx, pvy: p.vy });
    }
    if (this.track && this.tick % TRACK_EVERY === 0) this.track.push(Math.round(p.x), Math.round(p.y), Math.round(p.life));
  }

  /** Salt strips and sun patches make him melt faster (rules ≥ 5). Sets p.salt / p.sun. */
  #hazardMelt(dt) {
    const p = this.p;
    const was = { salt: p.salt, sun: p.sun };
    p.salt = p.sun = 0;
    if (p.air || (this.rules >= 7 && p.dash > 0)) return;
    for (const cw of this.active.values()) {
      for (const h of cw.chunk.hazards || []) {
        if (h.kind === 'salt' && Math.abs(p.y - h.y) < h.h / 2) {
          const st = saltStrip(h, this.t);
          if (st && p.x > st[0] && p.x < st[1]) p.salt = 1;
        } else if (h.kind === 'sun') {
          for (const s of sunPatches(h, this.t)) if ((p.x - s.x) * (p.x - s.x) + (p.y - s.y) * (p.y - s.y) < s.r * s.r) p.sun = 1;
        }
      }
    }
    if (p.salt) {
      p.life -= dt * MELT * (SALT_MELT - 1);
      if (!was.salt) (this.stats.salt++, this.events.push({ k: 'salt', x: p.x, y: p.y }));
    }
    if (p.sun) {
      p.life -= dt * MELT * SUN_MELT;
      if (!was.sun) (this.stats.sun++, this.events.push({ k: 'sun', x: p.x, y: p.y }));
    }
  }

  /** Snowplough, salt truck, dog and UFO flamethrower (rules ≥ 5 / 38). */
  #hazards(pw, ph) {
    const p = this.p;
    const t = this.t;
    const wasUfo = p.ufo;
    p.ufo = 0;
    for (const cw of this.active.values()) {
      for (const h of cw.chunk.hazards || []) {
        if (h.kind === 'plow' && this.rules >= 24 && !p.air && Math.abs(p.y - h.y) < ph + h.h / 2 + 30) {
          for (const pl of plowStacks(h, t)) {
            if (Math.abs(p.x - pl.x) > pw + 10 || Math.abs(p.y - pl.y) > ph + 8) continue;
            const n = stackLayers(this.piles, h, pl);
            if (!n) continue;
            this.piles.add(stackKey(h, pl));
            p.life = Math.min(MAX_LIFE, p.life + STACK_GAIN * n);
            this.stats.waves++;
            this.events.push({ k: 'pile', x: pl.x, y: pl.y });
          }
        } else if (h.kind === 'plow' && this.rules >= 22 && !p.air && Math.abs(p.y - h.y) < ph + h.h / 2 + 30) {
          for (const pl of plowPiles(h, t)) {
            const pk = pileKey(h, pl);
            if (this.piles.has(pk) || Math.abs(p.x - pl.x) > pw + 10 || Math.abs(p.y - pl.y) > ph + 8) continue;
            this.piles.add(pk);
            p.life = Math.min(MAX_LIFE, p.life + PILE_GAIN);
            this.stats.waves++;
            this.events.push({ k: 'pile', x: pl.x, y: pl.y });
          }
        }
        if (h.kind === 'plow' || h.kind === 'salt') {
          const L = laneAt(h, t);
          if (!L.on || Math.abs(p.y - h.y) > ph + h.h / 2) continue;
          const key = h.id * 1000 + L.k;
          // the snow wave in front of the plough blade: a big gift
          if (h.kind === 'plow' && !p.air) {
            const wa = h.dir > 0 ? L.front : L.front - PLOW_WAVE;
            const wb = h.dir > 0 ? L.front + PLOW_WAVE : L.front;
            const got = this.waves.get(key) || 0;
            if (p.x + pw > wa && p.x - pw < wb && got < WAVE_MAX) {
              const v = Math.min(WAVE_GAIN, WAVE_MAX - got);
              p.life = Math.min(MAX_LIFE, p.life + v);
              this.waves.set(key, got + v);
              if (!got) (this.stats.waves++, this.events.push({ k: 'wave', x: p.x, y: p.y }));
            }
          }
          if (!this.laneHits.has(key) && p.x + pw > L.x0 && p.x - pw < L.x1) {
            if (this.rules >= 35 && p.hop > 0 && p.air > 0) continue; // rules ≥ 35 (B18): spring flies over plough / salt truck
            if ((this.rules >= 7 && p.dash > 0) || p.stone > 0) {
              const sk = 'l:' + key;
              if (!this.rollSmashed.has(sk)) {
                this.rollSmashed.add(sk);
                this.events.push({ k: 'rollSmash', what: h.kind, x: p.x, y: p.y });
              }
            } else {
              this.laneHits.add(key);
              const dmg = h.kind === 'plow' ? PLOW_DAMAGE : SALT_HIT;
              p.life -= dmg;
              if (h.kind === 'plow') this.stats.plows++;
              p.y = p.y < h.y ? h.y - h.h / 2 - ph - 6 : h.y + h.h / 2 + ph + 6; // thrown off the lane
              p.dash = 0;
              this.lastCause = { cause: h.kind === 'plow' ? 'plow' : 'car', vx: h.dir * L.v };
              this.events.push({ k: h.kind === 'plow' ? 'plow' : 'truck', x: p.x, y: p.y, life: p.life });
            }
          }
        } else if (h.kind === 'dog') {
          let d = this.dogs.get(h.id);
          if (!d) this.dogs.set(h.id, (d = { id: h.id, x: h.x, y: h.y, mode: 'home', since: 0, hx: h.x, hy: h.y }));
          const dx = p.x - d.x;
          const dy = p.y - d.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (d.mode === 'home' && dist < DOG_SEE) {
            d.mode = 'chase';
            d.since = t;
            this.events.push({ k: 'woof', x: d.x, y: d.y });
          }
          if (d.mode !== 'chase') continue;
          if (t - d.since > DOG_CHASE) {
            d.mode = 'done';
            continue;
          }
          const gnaw = this.rules >= DOG_GNAW_RULES;
          if (gnaw && d.bites && t - d.bit0 > DOG_HOLD) {
            d.mode = 'done';
            continue;
          }
          if (dist < pw + 10 && !p.air) {
            if ((this.rules >= 7 && p.dash > 0) || p.stone > 0) {
              d.mode = 'done';
              this.events.push({ k: 'rollSmash', what: 'dog', x: d.x, y: d.y });
              continue;
            }
            if (!gnaw) {
              p.life -= DOG_BITE;
              this.stats.dogs++;
              d.mode = 'done';
              this.events.push({ k: 'dog', x: p.x, y: p.y, v: -DOG_BITE });
              continue;
            }
            if (!d.bites || t - d.bit >= DOG_NIP_GAP) {
              if (!d.bites) (this.stats.dogs++, (d.bit0 = t));
              d.bites = (d.bites || 0) + 1;
              d.bit = t;
              p.life -= DOG_NIP;
              this.lastCause = { cause: 'melt', vx: 0 };
              this.events.push({ k: 'dog', x: p.x, y: p.y, v: -DOG_NIP, n: d.bites });
            }
          }
          // rules ≥ DOG_GNAW_RULES: he stays at his side (not on top of him), faster once he has bitten
          const step = gnaw ? Math.min((d.bites ? DOG_LATCH_V : DOG_V) * TICK_MS, Math.max(0, dist - pw)) : DOG_V * TICK_MS;
          if (dist > 1 && step > 0) {
            const nx = d.x + (dx / dist) * step;
            const ny = d.y + (dy / dist) * step;
            // he never runs onto a road (cross one to lose him)
            const road = (y) =>
              cw.chunk.roads.some((rd) => y > rd.y - 8 && y < rd.y + ROAD_H + 8) ||
              [...this.active.values()].some((c) => c.chunk.roads.some((rd) => y > rd.y - 8 && y < rd.y + ROAD_H + 8));
            d.x = Math.max(8, Math.min(W - 8, nx));
            if (!road(ny)) d.y = ny;
          }
        } else if (h.kind === 'grizzly' && this.rules >= GRIZZLY_RULES) {
          this.#grizzly(h, cw, pw);
        } else if (h.kind === 'ufo' && this.rules >= UFO_RULES) {
          if ((this.rules >= 7 && p.dash > 0) || p.stone > 0 || p.scarf > 0) continue;
          const u = ufoAt(h, t);
          const dx = p.x - u.x;
          const dy = p.y - u.y;
          const hitR = u.r + pw * 0.65;
          const inCone = dx * dx + dy * dy < hitR * hitR;
          if (!inCone && this.rules >= UFO_FIRE_RULES && !p.air && !p.ufo && Math.abs(p.y - h.y) < h.ampY + h.r + ph + 4) {
            // rules ≥ 40: the fire left on the ground keeps burning (molotov)
            for (const f of ufoFires(h, t)) {
              const fx = p.x - f.x;
              const fy = p.y - f.y;
              const fr = f.r + pw * 0.4;
              if (fx * fx + fy * fy >= fr * fr) continue;
              p.ufo = 2;
              p.life -= TICK_MS * MELT * UFO_FIRE_MELT;
              this.lastCause = { cause: 'fire', vx: 0 };
              if (wasUfo !== 2) this.events.push({ k: 'ufoGround', x: p.x, y: p.y });
              break;
            }
          }
          if (inCone) {
            p.ufo = 1;
            p.life -= TICK_MS * MELT * UFO_MELT;
            if (this.rules >= 6) p.burn = Math.max(p.burn, Math.floor(BURN_TICKS * 0.5));
            this.lastCause = { cause: 'fire', vx: 0 };
            if (wasUfo !== 1) {
              this.stats.ufo++;
              this.events.push({ k: 'ufoFire', x: p.x, y: p.y });
            }
          }
        }
      }
    }
  }

  /** Rules ≥ GRIZZLY_RULES: the grizzly of a pine forest. 'home' asleep at his den → 'rear' (he stands up
   *  and roars, GRIZ_REAR) → 'charge' → a swipe (GRIZ_MAUL, thrown GRIZ_KNOCK) or a roll into him → 'stun'
   *  (GRIZ_CD) → 'charge' again… → 'back' to his den (GRIZ_MAULS swipes, or GRIZ_CHASE after the charge
   *  started) → 'done', asleep for good. A swipe misses him in the air. He never steps onto a road. */
  #grizzly(h, cw, pw) {
    const p = this.p;
    const t = this.t;
    let b = this.bears.get(h.id);
    if (!b) this.bears.set(h.id, (b = { id: h.id, x: h.x, y: h.y, hx: h.x, hy: h.y, mode: 'home', since: 0, c0: 0, mauls: 0, fx: 0, fy: 1 }));
    if (b.mode === 'done') return;
    const dx = p.x - b.x;
    const dy = p.y - b.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (b.mode === 'home') {
      if (dist >= GRIZ_SEE) return;
      b.mode = 'rear';
      b.since = t;
      if (dist > 1) ((b.fx = dx / dist), (b.fy = dy / dist));
      this.events.push({ k: 'roar', x: b.x, y: b.y });
      return;
    }
    if (b.mode === 'rear' || b.mode === 'stun') {
      if (dist > 1) ((b.fx = dx / dist), (b.fy = dy / dist)); // he keeps facing him
      if (t - b.since < (b.mode === 'rear' ? GRIZ_REAR : GRIZ_CD)) return;
      if (b.mode === 'rear') b.c0 = t;
      b.mode = b.mauls >= GRIZ_MAULS || t - b.c0 > GRIZ_CHASE ? 'back' : 'charge';
      b.since = t;
      return;
    }
    // he never steps onto a road (cross one to lose him)
    const road = (y) => [...this.active.values()].some((c) => c.chunk.roads.some((rd) => y > rd.y - 8 && y < rd.y + ROAD_H + 8));
    const walk = (ux, uy, step) => {
      b.x = Math.max(8, Math.min(W - 8, b.x + ux * step));
      const ny = b.y + uy * step;
      if (!road(ny)) b.y = ny;
    };
    if (b.mode === 'back') {
      const hx = b.hx - b.x;
      const hy = b.hy - b.y;
      const hd = Math.sqrt(hx * hx + hy * hy);
      const step = GRIZ_HOME_V * TICK_MS;
      if (hd <= step) ((b.x = b.hx), (b.y = b.hy), (b.mode = 'done'));
      else ((b.fx = hx / hd), (b.fy = hy / hd), walk(b.fx, b.fy, step));
      return;
    }
    // charge
    if (t - b.c0 > GRIZ_CHASE) {
      b.mode = 'back';
      b.since = t;
      return;
    }
    if (dist > 1) ((b.fx = dx / dist), (b.fy = dy / dist));
    if (dist < pw + GRIZ_REACH && !p.air) {
      b.mode = 'stun';
      b.since = t;
      if ((this.rules >= 7 && p.dash > 0) || p.stone > 0) {
        this.events.push({ k: 'rollSmash', what: 'grizzly', x: b.x, y: b.y });
        return;
      }
      b.mauls++;
      this.stats.grizzly++;
      p.life -= GRIZ_MAUL;
      const ew = edgeHalf(p.w, this.rules);
      p.x = Math.max(ew, Math.min(W - ew, p.x + b.fx * GRIZ_KNOCK));
      p.y += Math.max(0, b.fy) * GRIZ_KNOCK; // aside or back, never forward: a swipe gains him no distance
      this.lastCause = { cause: 'plow', vx: b.fx * GRIZ_V, vy: b.fy * GRIZ_V }; // thrown like by a vehicle
      this.events.push({ k: 'maul', x: p.x, y: p.y, v: -GRIZ_MAUL, n: b.mauls, bx: b.x, by: b.y });
      return;
    }
    // he stops at arm's length (not on top of him)
    walk(b.fx, b.fy, Math.min(GRIZ_V * TICK_MS, Math.max(0, dist - pw - GRIZ_REACH / 2)));
  }

  /** The map piece under him (rules ≥ 4): ice, sled run, water. Sets p.zone / p.wet, adjusts velocity. */
  #zoneMove(dt) {
    const p = this.p;
    let z = null;
    for (const cw of this.active.values()) {
      const zz = cw.chunk.zone;
      if (zz && p.y > zz.y0 && p.y < zz.y1) z = zz;
    }
    if (z && z.kind !== p.zone) this.events.push({ k: 'zone', kind: z.kind, x: p.x, y: p.y });
    p.zone = z ? z.kind : null;
    const wasWet = p.wet;
    const wasLava = p.lava;
    const wasBelt = p.belt;
    p.wet = 0;
    p.lava = 0;
    p.belt = 0;
    if (!z) {
      p.ice = 0;
      return;
    }
    if (z.kind === 'workshop' && !p.air) {
      // a conveyor belt carries him along (on top of his own walking)
      const b = beltAt(z, p.x, p.y);
      if (b) {
        p.vx += b.vx;
        p.vy += b.vy;
        p.belt = b.id + 1;
        if (wasBelt !== p.belt) (this.stats.belts++, this.events.push({ k: 'belt', x: p.x, y: p.y, vx: b.vx, vy: b.vy }));
      }
    } else if (z.kind === 'lava' && !p.air && !(this.rules >= 7 && p.dash > 0) && onLava(z, p.x, p.y)) {
      p.lava = 1;
      p.vx *= LAVA_SLOW;
      p.vy *= LAVA_SLOW;
      if (!wasLava) (this.stats.lava++, this.events.push({ k: 'lava', x: p.x, y: p.y }));
    }
    let ice = z.kind === 'lake';
    if (z.kind === 'carrefour') {
      // rules ≥ 23: the middle of a roundabout
      const at = centreAt(z, p.x, p.y);
      if (at === 'ice') ice = true;
      else if (at === 'mound' && !p.air && !p.dash) this.#mound(z);
    }
    if (ice && !p.dash && !(this.rules >= 35 && p.hop > 0 && p.air > 0)) {
      // sliding: the velocity follows the wanted one slowly
      p.ivx = (p.ivx ?? p.vx) + (p.vx - (p.ivx ?? p.vx)) * ICE_GRIP;
      p.ivy = (p.ivy ?? p.vy) + (p.vy - (p.ivy ?? p.vy)) * ICE_GRIP;
      if (!p.ice) ((p.ivx = p.vx * 0.5), (p.ivy = p.vy * 0.5));
      p.ice = 1;
      p.vx = p.ivx;
      p.vy = p.ivy;
      return;
    }
    p.ice = 0;
    p.ivx = p.vx;
    p.ivy = p.vy;
    if (z.kind === 'sled') {
      if (!p.sled && !(this.rules >= 35 && p.hop > 0 && p.air > 0)) p.vy -= SLED_PUSH;
      if (z.curve && !p.air) {
        // B14: curved bobsleigh walls gently guide the snowman/sled inward along the curve
        const cx = sledCenterX(z, p.y);
        const hw = sledHalfW(z);
        const margin = p.w * 0.25 + 6;
        const lo = cx - hw + margin;
        const hi = cx + hw - margin;
        if (p.x < lo) {
          p.x = lo;
          if (p.sled && p.svx < 0) p.svx = Math.max(0.06, -p.svx * 0.35);
        } else if (p.x > hi) {
          p.x = hi;
          if (p.sled && p.svx > 0) p.svx = Math.min(-0.06, -p.svx * 0.35);
        }
      }
    } else if (
      z.kind === 'river' &&
      !p.air &&
      !(this.rules >= 7 && p.dash > 0) &&
      inRiver(z, p.x, p.y) &&
      !z.bridges.some((b) => Math.abs(p.x - b.x) < b.w / 2)
    ) {
      p.wet = 1;
      p.vx *= 0.5;
      p.vy *= 0.5;
      if (this.rules >= 22) p.vx += (z.flow || 1) * RIVER_CURRENT;
      if (!wasWet) {
        this.stats.splash++;
        this.events.push({ k: 'splash', x: p.x, y: p.y });
        if (this.rules >= 22) ((p.life -= RIVER_DUNK), (this.lastCause = { cause: 'melt', vx: 0 }));
      }
    }
  }

  /** On the sled (rules ≥ SLED.rules): it keeps its speed on the run, slows down past it, stops. */
  #sledMove(dt) {
    const p = this.p;
    if (p.zone === 'sled') p.sled = Math.max(p.sled, SLED.min);
    else {
      p.sled -= SLED.decel * dt;
      if (p.sled <= SLED.stop) {
        this.#sledOff('stop');
        p.vx = p.vy = 0;
      }
    }
  }

  /** He gets off the sled (stopped, jumped off, or bumped into something): it stays (sliding on if he jumped). */
  #sledOff(why) {
    const p = this.p;
    const v = why === 'jump' ? p.sled : 0;
    const vx = why === 'jump' ? p.svx : 0;
    this.loose = { x: p.x, y: p.y, v, vx, t: this.tick };
    this.events.push({ k: 'sledOff', x: p.x, y: p.y, why, v, vx });
    p.sled = 0;
    p.svx = 0;
    p.moving = 0;
  }

  /** The snow mound in the middle of a roundabout (rules ≥ 23): climbing ×0.5, going down a bit faster,
   *  +10 of snow once at the top. */
  #mound(z) {
    const p = this.p;
    const ox = p.x - z.cx;
    const oy = p.y - z.cy;
    const d = Math.sqrt(ox * ox + oy * oy);
    const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
    if (d > 1e-6 && sp > 1e-9) {
      const c = (p.vx * ox + p.vy * oy) / (d * sp); // > 0: going down (away from the top)
      const f = c < 0 ? 1 + (1 - MOUND.climb) * c : 1 + (MOUND.down - 1) * c;
      p.vx *= f;
      p.vy *= f;
    }
    if (d < 18 && !this.summits.has(z.id)) {
      this.summits.add(z.id);
      p.life = Math.min(MAX_LIFE, p.life + MOUND.gift);
      this.stats.mounds++;
      this.snowMark = p.maxProgress;
      this.events.push({ k: 'summit', x: z.cx, y: z.cy, v: MOUND.gift });
    }
  }

  /** Fresh / packed snow: gains a little on untouched snow, nothing on his own trail or on a road. */
  #freshSnow(dt) {
    const p = this.p;
    while (this.packQueue.length && this.packQueue[0][0] <= this.tick) this.packed.add(this.packQueue.shift()[1]);
    p.fresh = 0;
    const mag = this.rules >= 35 && (p.aimant > 0 || p.magnet > 0);
    if (p.air || (!p.moving && !(this.rules >= MAGNET_SNOW_RULES && mag))) return;
    const cy = Math.floor(p.y / CELL);
    const half = Math.max(1, Math.floor((p.w * 0.22) / CELL));
    const cx = Math.floor(p.x / CELL);
    let onRoad = false;
    for (const cw of this.active.values()) {
      for (const r of cw.chunk.roads) if (p.y > r.y && p.y < r.y + ROAD_H) onRoad = true;
      const z = cw.chunk.zone; // rules ≥ 23: the roads of a crossing, the ice of a frozen fountain
      if (z?.kind === 'carrefour' && (p.ice || onCrossRoad(z, p.x, p.y))) onRoad = true;
    }
    const cellXY = (x, y) => (x + 64) * 1e6 + (y + 500000);
    const cell = (x) => cellXY(x, cy);
    const key = cell(cx);
    if (mag && this.rules >= RULES_43) {
      // rules ≥ 43 (Kanban #148): 2D ground-snow vacuum around the snowman (works standing still,
      // on packed trails, and reaches off-road snow banks beside roads; packs each vacuumed cell
      // progressively so standing still gives a clear burst without infinite AFK snow)
      if (!(p.ice || p.wet || p.lava)) {
        const magR = Math.max(6, half + 5);
        const r2Max = magR * magR;
        const cellOnRoad = (x, y) => {
          const wx = (x + 0.5) * CELL;
          if (wx < 0 || wx > W) return true;
          const wy = (y + 0.5) * CELL;
          for (const cw of this.active.values()) {
            for (const r of cw.chunk.roads) if (wy > r.y && wy < r.y + ROAD_H) return true;
            const z = cw.chunk.zone;
            if (z?.kind === 'carrefour' && onCrossRoad(z, wx, wy)) return true;
          }
          return false;
        };
        let bestD2 = Infinity;
        let bestKey = -1;
        for (let dy = -magR; dy <= magR; dy++) {
          for (let dx = -magR; dx <= magR; dx++) {
            const d2 = dx * dx + dy * dy;
            if (d2 > r2Max || d2 >= bestD2) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            const kk = cellXY(nx, ny);
            if (this.packed.has(kk) || cellOnRoad(nx, ny)) continue;
            bestD2 = d2;
            bestKey = kk;
          }
        }
        if (bestKey >= 0) {
          this.packed.add(bestKey);
          p.life = Math.min(MAX_LIFE, p.life + MAGNET_CELL_GAIN);
          this.stats.fresh += MAGNET_CELL_GAIN;
          p.fresh = 2;
        }
      }
      // also pack the player's own footsteps when walking
      if (p.moving && !onRoad) {
        for (let k = -half; k <= half; k++) {
          const kk = cell(cx + k);
          if (!this.packed.has(kk)) this.packQueue.push([this.tick + PACK_DELAY, kk]);
        }
      }
    } else if (mag) {
      // rules ≥ 42 (Kanban #132): stronger ground-snow vacuum in a wider radius (up to ×6.5 fresh gain,
      // well above melting so the snowman visibly grows); rules 35..41 kept at ×2 for historical replays
      const strong = this.rules >= MAGNET_SNOW_RULES;
      const magHalf = half + (strong ? 3 : 2);
      const blocked = onRoad || (strong && (p.ice || p.wet || p.lava));
      if (!blocked) {
        const centerFresh = !this.packed.has(key);
        let sideFresh = 0;
        for (let k = -magHalf; k <= magHalf; k++) if (k !== 0 && !this.packed.has(cell(cx + k))) sideFresh++;
        const mult = strong ? Math.min(6.5, (centerFresh ? 1.5 : 0) + sideFresh * 0.65) : Math.min(2, (centerFresh ? 1 : 0) + sideFresh * 0.35);
        if (mult > 0) {
          const gain = FRESH_GAIN * mult * dt;
          p.life = Math.min(MAX_LIFE, p.life + gain);
          this.stats.fresh += gain;
          p.fresh = sideFresh > 0 ? 2 : 1;
        }
      }
      for (let k = -magHalf; k <= magHalf; k++) {
        const kk = cell(cx + k);
        if (!this.packed.has(kk)) this.packQueue.push([this.tick + PACK_DELAY, kk]);
      }
    } else {
      if (!onRoad && !this.packed.has(key)) {
        p.life = Math.min(MAX_LIFE, p.life + FRESH_GAIN * dt);
        this.stats.fresh += FRESH_GAIN * dt;
        p.fresh = 1;
      }
      // what he walks on becomes packed a moment later (as wide as his body)
      for (let k = -half; k <= half; k++) {
        const kk = cell(cx + k);
        if (!this.packed.has(kk)) this.packQueue.push([this.tick + PACK_DELAY, kk]);
      }
    }
    if (this.packed.size > 6000) {
      // forget the snow far behind (he can never go back there)
      const limit = Math.floor((p.maxProgress + MAX_MOVE_BACK + 64) / CELL);
      for (const kk of this.packed) if ((kk % 1e6) - 500000 > limit) this.packed.delete(kk);
    }
  }

  /** Snow magnet: nearby snowballs (his own copy of the world) drift towards him. */
  #magnet() {
    const p = this.p;
    const rad = this.rules >= RULES_43 && p.aimant > 0 ? MAGNET_R_43 : MAGNET_R;
    const pullSpd = this.rules >= RULES_43 ? MAGNET_PULL_43 : MAGNET_PULL;
    const pull = (b) => {
      if (b.kind !== 0) return;
      const dx = p.x - b.x;
      const dy = p.y - b.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= rad || d < 1) return;
      const step = Math.min(d, pullSpd * (1 - d / rad) * TICK_MS + 0.6);
      b.x += (dx / d) * step;
      b.y += (dy / d) * step;
      b.pulled = true;
    };
    for (const b of this.own) pull(b);
    for (const cw of this.active.values()) for (const b of cw.balls) pull(b);
  }

  #refreshCars() {
    const cars = [];
    for (const cw of this.active.values()) carsAt(cw.chunk, this.t, cars);
    this.cars = this.wrecks?.size ? cars.filter((c) => !this.wrecks.has(c.key)) : cars; // rules ≥ 31: broken on a stone
  }

  #stepOwn() {
    if (!this.own.length) return;
    const t = this.t;
    const chunks = this.rules >= 35 ? [...this.active.values()].map((cw) => cw.chunk) : null;
    const kept = [];
    for (const b of this.own) {
      b.x += b.vx * TICK_MS;
      b.y += b.vy * TICK_MS;
      if (t < b.die && b.x > -60 && b.x < W + 60 && !hitsCar(b, this.cars, this.events) && (!chunks || !hitsBale(b, this, chunks, this.events))) kept.push(b);
    }
    this.own = kept;
  }

  #resize() {
    const p = this.p;
    const s = playerSize(p.life);
    p.w = s.w;
    p.h = s.h;
    const hw = edgeHalf(p.w, this.rules);
    p.x = Math.max(hw, Math.min(p.x, W - hw));
  }

  #manageChunks() {
    // watchY (the menu's camera only, never a run): the world is alive around that point instead of him
    const watch = this.watchY;
    const pMax = watch != null ? -watch : -this.p.maxProgress;
    const pCur = watch != null ? -watch : this.rules >= 8 ? -this.p.y : pMax;
    const lo = Math.max(1, Math.floor((Math.min(pMax, pCur) - MAX_MOVE_BACK - 700) / CHUNK) + 1);
    const hi = Math.floor((Math.max(pMax, pCur) + 1000) / CHUNK) + 1;
    for (const i of [...this.active.keys()]) if (i < lo || i > hi) this.active.delete(i);
    for (let i = lo; i <= hi; i++) if (!this.active.has(i)) this.active.set(i, new ChunkWorld(this, this.chunk(i), this.w - 1));
  }

  /** Rules ≥ 33 (retour 41): a roll wrecks a house (tag 'h'), a market chalet ('m') or a roundabout's statue ('s') of zone z: down for
   *  the run (the practice village's come back), with the chimneys standing on it; the roll slows down. */
  #wreck(z, tag, i, o) {
    const p = this.p;
    this.wrecked.add(`${tag}:${z.id}:${i}`);
    if (tag === 'h') (z.chimneys || []).forEach((c, j) => Math.abs(c.x - o.x) < o.w / 2 && Math.abs(c.y - o.y) < o.h / 2 && this.wrecked.add(`c:${z.id}:${j}`));
    let ux = 0;
    let uy = -1;
    if (this.rules >= 35 && tag === 's') {
      const dx = DIR_X[p.dashDir] || 0;
      const dy = DIR_Y[p.dashDir] || -1;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      ux = dx / d;
      uy = dy / d;
      if (this.rules >= 41) {
        // rules ≥ 41 (Kanban #122): the fallen giant snowman breaks into 3 persistent colliding pieces (body, head, chunk)
        const base = `sb:${z.id}:${i}`;
        const pieces = [
          { suf: ':0', part: 'body', r: 26, along: (o.r || 34) + 26 + 4, side: 0, sp: 0.14, sv: 0 },
          { suf: ':1', part: 'head', r: 20, along: (o.r || 34) + 78, side: 0, sp: 0.18, sv: 0 },
          { suf: ':2', part: 'chunk', r: 14, along: (o.r || 34) + 52, side: 32, sp: 0.12, sv: 0.05 },
        ];
        for (const pc of pieces) {
          const sx = Math.max(pc.r + 2, Math.min(W - pc.r - 2, o.x + ux * pc.along - uy * pc.side));
          const sy = o.y + uy * pc.along + ux * pc.side;
          this.pushBalls.set(base + pc.suf, {
            id: base + pc.suf,
            part: pc.part,
            x: sx,
            y: sy,
            r: pc.r,
            vx: ux * pc.sp - uy * pc.sv,
            vy: uy * pc.sp + ux * pc.sv,
            rx: 0,
            rz: 0,
            pushed: false,
            t: this.t,
          });
        }
      } else {
        // rules 35..40 (B13, retour #60): the fallen giant snowman leaves a single persistent pushable giant snowball
        const r = 24;
        const off = (o.r || 34) + r + 4;
        const sx = Math.max(r + 2, Math.min(W - r - 2, o.x + ux * off));
        const sy = o.y + uy * off;
        const id = `sb:${z.id}:${i}`;
        this.pushBalls.set(id, { id, x: sx, y: sy, r, vx: ux * 0.16, vy: uy * 0.16, rx: 0, rz: 0, pushed: false });
      }
    }
    p.dash = Math.max(1, Math.floor(p.dash * WRECK_KEEP));
    this.stats.breaks++;
    this.events.push({ k: 'collapse', what: o.kind, x: o.x, y: o.y, w: o.w, h: o.h, color: o.color, row: o.row ? 1 : 0, zone: z.id, i, tag, ux, uy });
    if (tag !== 's') this.events.push({ k: 'rollSmash', what: o.kind, x: o.x, y: o.y }); // the others see the snow burst
  }

  /** Rules ≥ 33 (retour 39): the hay bales he pushed roll on, slow down, stop against what is solid
   *  (the edges of the field, the other barriers, houses, trees, posts…). Rules ≥ 35 (B13): iterate
   *  this.bales directly so a bale pushed into another chunk keeps rolling and persists for the run. */
  #rollBales(dt) {
    const tr = this.rules >= RULES_DTRIG ? 1 : 0; // (rules ≥ RULES_DTRIG: the game's own trigonometry)
    const stepOne = (id, st, bw, bh) => {
      if (!st || !st.v || this.broken.has(id)) return;
      const ca = tcos(st.a, tr);
      const sa = tsin(st.a, tr);
      const nx = st.x + ca * st.v * dt;
      const ny = st.y + sa * st.v * dt;
      const [hw, hh] = barExt({ w: bw, h: bh, a: st.a, dt: tr });
      let hit = nx - hw < 0 || nx + hw > W;
      for (const cw2 of this.active.values()) {
        if (hit) break;
        for (const o of cw2.chunk.barriers) {
          if (o.id === id || this.broken.has(o.id) || (this.rules >= 35 && this.bales.has(o.id))) continue;
          const so = o.kind === 'bale' ? this.bales.get(o.id) : null;
          const [ow, oh] = barExt(so ? { w: o.w, h: o.h, a: so.a, dt: tr } : o);
          if (Math.abs((so ? so.x : o.x) - nx) < ow + hw && Math.abs((so ? so.y : o.y) - ny) < oh + hh) hit = true;
        }
        for (const o of cw2.chunk.zone?.solids || []) {
          if (hit) break;
          if (o.kind === 'house' && this.rules >= 33 && this.wrecked.has(`h:${cw2.chunk.zone.id}:${cw2.chunk.zone.solids.indexOf(o)}`)) continue;
          if (Math.abs(o.x - nx) < o.w / 2 + hw && Math.abs(o.y - ny) < o.h / 2 + hh) hit = true;
        }
        for (const o of cw2.chunk.rocks || []) if (Math.abs(o.x - nx) < o.r + hw && Math.abs(o.y - ny) < o.r + hh) hit = true; // rules ≥ 45
      }
      if (!hit && this.rules >= 35) {
        for (const [oid, so] of this.bales) {
          if (oid === id || this.broken.has(oid)) continue;
          const [ow, oh] = barExt({ w: so.w || 40, h: so.h || 30, a: so.a, dt: tr });
          if (Math.abs(so.x - nx) < ow + hw && Math.abs(so.y - ny) < oh + hh) hit = true;
        }
        for (const sb of this.pushBalls.values()) {
          if (this.rules >= 41 && sb.t != null && this.t - sb.t < 900) continue;
          if (Math.abs(sb.x - nx) < sb.r + hw && Math.abs(sb.y - ny) < sb.r + hh) hit = true;
        }
      }
      if (hit) {
        st.v = -st.v * 0.25; // a small bounce back
        if (Math.abs(st.v) < 0.02) st.v = 0;
        this.events.push({ k: 'baleHit', x: st.x, y: st.y, id });
        return;
      }
      st.x = nx;
      st.y = ny;
      st.roll += (st.v * dt) / 15; // its radius: drawing only
      const slow = BALE_DRAG * dt;
      st.v = Math.abs(st.v) <= slow ? 0 : st.v - Math.sign(st.v) * slow;
      if (!st.v) st.pushed = false;
    };
    if (this.rules >= 35) {
      for (const [id, st] of this.bales) stepOne(id, st, st.w || 40, st.h || 30);
    } else {
      for (const cw of this.active.values()) for (const b of cw.chunk.barriers) stepOne(b.id, this.bales.get(b.id), b.w, b.h);
    }
  }

  /** Rules ≥ BALE_FLAT_RULES: a hay bale he pushed bursts under the first vehicle that reaches it (a car,
   *  a train, a snowplough, a salt spreader) and lies flat for the rest of the run: broken, so no longer
   *  solid, still in this.bales (st.flat: when) so that it is drawn flat where it burst. */
  #flattenBales() {
    const tr = this.rules >= RULES_DTRIG ? 1 : 0;
    for (const [id, st] of this.bales) {
      if (this.broken.has(id)) continue;
      const [hw, hh] = barExt({ w: st.w || 40, h: st.h || 30, a: st.a, dt: tr });
      let by = null;
      for (const c of this.cars) {
        if (c.cross ? carHit(c, st.x, st.y, hw, hh, CAR_HW) : Math.abs(st.x - c.x) < hw + CAR_HW && Math.abs(st.y - c.y) < hh + CAR_HH) {
          by = 'car';
          break;
        }
      }
      for (const cw of this.active.values()) {
        if (by) break;
        const z = cw.chunk.zone;
        if (z?.kind === 'train' && !this.derailedZones?.has(z.id) && st.y + hh > z.y0 && st.y - hh < z.y1) {
          const tn = trainAt(z, this.t);
          if (tn.on && st.x + hw > tn.x0 && st.x - hw < tn.x1) by = 'train';
        }
        for (const h of cw.chunk.hazards || []) {
          if (by || (h.kind !== 'plow' && h.kind !== 'salt') || Math.abs(st.y - h.y) >= hh + h.h / 2) continue;
          const L = laneAt(h, this.t);
          if (L.on && st.x + hw > L.x0 && st.x - hw < L.x1) by = h.kind;
        }
      }
      if (!by) continue;
      this.broken.add(id);
      st.v = 0;
      st.pushed = false;
      st.flat = this.t;
      this.events.push({ k: 'baleFlat', x: st.x, y: st.y, id, by });
    }
  }

  /** Rules ≥ 35 (B13, retour #60): persistent pushable giant snowballs (from fallen roundabout statues).
   *  They roll with friction, bounce off solids/edges, and are pushed along by moving cars. */
  #stepPushBalls(dt) {
    for (const sb of this.pushBalls.values()) {
      // rules ≥ 41 (#122): stay dormant while the statue topples (first 900 ms) so no invisible hit occurs mid-fall
      if (this.rules >= 41 && sb.t != null && this.t - sb.t < 900) continue;
      // moving cars push a snowball sitting on the road
      for (const c of this.cars) {
        if (c.cross && !c.moving) continue;
        const hit = c.cross ? carHit(c, sb.x, sb.y, sb.r, sb.r, CAR_HW) : Math.abs(sb.x - c.x) < sb.r + CAR_HW && Math.abs(sb.y - c.y) < sb.r + CAR_HH;
        if (!hit) continue;
        const cvx = c.cross ? c.v * c.ca : c.vx;
        const cvy = c.cross ? c.v * c.sa : 0;
        sb.vx = cvx * 0.9;
        sb.vy = cvy * 0.9;
        sb.x = Math.max(sb.r, Math.min(W - sb.r, sb.x + cvx * dt * 1.4));
        sb.y += cvy * dt * 1.4;
      }
      const sp = Math.sqrt(sb.vx * sb.vx + sb.vy * sb.vy);
      if (sp < 1e-6) continue;
      const nx = sb.x + sb.vx * dt;
      const ny = sb.y + sb.vy * dt;
      let hit = nx - sb.r < 0 || nx + sb.r > W;
      for (const cw of this.active.values()) {
        if (hit) break;
        for (const o of cw.chunk.barriers) {
          if (this.broken.has(o.id) || this.bales.has(o.id)) continue;
          const [ow, oh] = barExt(o);
          if (Math.abs(o.x - nx) < ow + sb.r && Math.abs(o.y - ny) < oh + sb.r) hit = true;
        }
        for (const o of cw.chunk.zone?.solids || []) {
          if (hit) break;
          if (o.kind === 'house' && this.wrecked.has(`h:${cw.chunk.zone.id}:${cw.chunk.zone.solids.indexOf(o)}`)) continue;
          if (o.round) {
            const dx = nx - o.x;
            const dy = ny - o.y;
            if (dx * dx + dy * dy < (o.r + sb.r) * (o.r + sb.r)) hit = true;
          } else if (Math.abs(o.x - nx) < o.w / 2 + sb.r && Math.abs(o.y - ny) < o.h / 2 + sb.r) hit = true;
        }
        for (const o of cw.chunk.rocks || []) if ((nx - o.x) * (nx - o.x) + (ny - o.y) * (ny - o.y) < (o.r + sb.r) * (o.r + sb.r)) hit = true; // rules ≥ 45
      }
      if (!hit) {
        for (const [oid, so] of this.bales) {
          if (this.broken.has(oid)) continue;
          const [ow, oh] = barExt({ w: so.w || 40, h: so.h || 30, a: so.a, dt: 1 });
          if (Math.abs(so.x - nx) < ow + sb.r && Math.abs(so.y - ny) < oh + sb.r) hit = true;
        }
        for (const other of this.pushBalls.values()) {
          if (other === sb) continue;
          if (this.rules >= 41 && other.t != null && this.t - other.t < 900) continue;
          const dx = nx - other.x;
          const dy = ny - other.y;
          const minD = sb.r + other.r;
          if (dx * dx + dy * dy < minD * minD) {
            hit = true;
            if (this.rules >= 41) {
              // transfer some momentum to the struck snowball so pieces knock each other around
              const d = Math.sqrt(dx * dx + dy * dy) || 1;
              const nxu = -dx / d;
              const nyu = -dy / d;
              const imp = Math.max(0.06, (sb.vx * nxu + sb.vy * nyu) * 0.75);
              other.vx += nxu * imp;
              other.vy += nyu * imp;
              other.pushed = true;
            }
            break;
          }
        }
      }
      if (hit) {
        sb.vx = -sb.vx * 0.25;
        sb.vy = -sb.vy * 0.25;
        if (Math.sqrt(sb.vx * sb.vx + sb.vy * sb.vy) < 0.02) ((sb.vx = 0), (sb.vy = 0));
        this.events.push({ k: 'baleHit', x: sb.x, y: sb.y });
        continue;
      }
      sb.x = nx;
      sb.y = ny;
      sb.rx += (sb.vy * dt) / sb.r;
      sb.rz -= (sb.vx * dt) / sb.r;
      const slow = BALE_DRAG * dt;
      if (sp <= slow) {
        sb.vx = sb.vy = 0;
        sb.pushed = false;
      } else {
        const k = (sp - slow) / sp;
        sb.vx *= k;
        sb.vy *= k;
      }
    }
  }

  #collidePlayer(px0 = this.p.x, py0 = this.p.y) {
    const p = this.p;
    const t = this.t;
    const pw = p.w * 0.25;
    const ph = p.h * 0.3;
    const springHigh = this.rules >= 35 && p.hop > 0 && p.air > 0; // rules ≥ 35 (B18): spring flies over everything
    // barriers: solid (pushed out along the smallest overlap), broken by a big rolling snowman
    let bumped = false;
    const hitBarrier = (b, st) => {
      if (this.broken.has(b.id)) return;
      if (this.rules >= 18 && p.air > 0 && b.kind === 'fence' && !(this.rules >= 22 && p.life < FENCE_JUMP_LIFE)) return; // jumps over a low fence (not a hay bale; rules 22: not when small)
      if (p.hop && p.air > 0) return; // rules ≥ 31: a spring jump clears hay bales too
      const bx = st ? st.x : b.x;
      const by = st ? st.y : b.y;
      const ba = st ? st.a : b.a || 0;
      const bw = st ? st.w || b.w : b.w;
      const bh = st ? st.h || b.h : b.h;
      // in the barrier's own frame (a fence may stand at an angle since rules 22)
      const dtr = this.rules >= RULES_DTRIG; // (rules ≥ RULES_DTRIG: the game's own trigonometry)
      const ca = tcos(ba, dtr);
      const sa = tsin(ba, dtr);
      const dx = p.x - bx;
      const dy = p.y - by;
      const lu = dx * ca + dy * sa;
      const lv = -dx * sa + dy * ca;
      const ox = pw * Math.abs(ca) + ph * Math.abs(sa) + bw / 2 - Math.abs(lu);
      const oy = pw * Math.abs(sa) + ph * Math.abs(ca) + bh / 2 - Math.abs(lv);
      if (ox <= 0 || oy <= 0) return;
      if ((p.dash > 0 && (this.rules >= 7 || p.life >= BREAK_LIFE)) || p.stone > 0) {
        this.broken.add(b.id);
        this.stats.breaks++;
        this.events.push({ k: 'break', x: bx, y: by, kind: b.kind, id: b.id });
        if (this.rules >= 33) p.dash = Math.max(1, Math.floor(p.dash * BREAK_KEEP)); // retour 41: it slows the roll a little
        return;
      }
      if (this.rules >= 22 && p.air > 0 && b.kind === 'fence' && !this.tinyTold.has(b.id))
        (this.tinyTold.add(b.id), this.events.push({ k: 'tiny', x: p.x, y: p.y })); // rules 22: too small to jump it
      if (ba) {
        // pushed out along the fence's own axes
        const u = ox < oy ? lu + (lu < 0 ? -ox : ox) : lu;
        const v = ox < oy ? lv : lv + (lv < 0 ? -oy : oy);
        p.x = bx + u * ca - v * sa;
        p.y = by + u * sa + v * ca;
      } else if (ox < oy) p.x += p.x < bx ? -ox : ox;
      else p.y += p.y < by ? -oy : oy;
      p.dash = 0;
      bumped = true;
      if (this.rules >= 33 && b.kind === 'bale' && !(p.air > 0)) {
        // retour 39: he pushes it; it rolls along its rolling direction (its own x), away from him,
        // and turns a little when pushed off-centre
        const s0 = st || { id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, a: b.a || 0, a0: b.a || 0, v: 0, roll: 0 };
        if (!st) this.bales.set(b.id, s0);
        const d = Math.sqrt(lu * lu + lv * lv) || 1;
        const along = -lu / d; // from him to the bale, on its rolling direction
        if (Math.abs(along) > 0.25) {
          const dir = along > 0 ? 1 : -1;
          s0.v = Math.max(-BALE_VMAX, Math.min(BALE_VMAX, s0.v + dir * BALE_PUSH));
          const turn = Math.max(-1, Math.min(1, (-lv / d) * 2)) * BALE_TURN * dir;
          s0.a = Math.max(s0.a0 - BALE_TURN_MAX, Math.min(s0.a0 + BALE_TURN_MAX, s0.a + turn));
          if (!s0.pushed) ((s0.pushed = true), this.events.push({ k: 'bale', x: s0.x, y: s0.y, id: b.id }));
        }
      }
    };
    for (const cw of this.active.values()) {
      for (const b of cw.chunk.barriers) {
        if (this.rules >= 35 && b.kind === 'bale' && this.bales.has(b.id)) continue; // handled below (persists across chunks)
        const st = b.kind === 'bale' && this.rules >= 33 ? this.bales.get(b.id) : null;
        hitBarrier(b, st);
      }
    }
    if (this.rules >= 35 && this.bales.size) {
      for (const [id, st] of this.bales) hitBarrier({ id, kind: 'bale', x: st.x, y: st.y, w: st.w || 40, h: st.h || 30, a: st.a }, st);
    }
    // rules ≥ 35 (B13, retour #60): persistent pushable giant snowballs (fallen roundabout statue)
    if (this.rules >= 35 && this.pushBalls.size && !springHigh) {
      for (const sb of this.pushBalls.values()) {
        if (this.rules >= 41 && sb.t != null && this.t - sb.t < 900) continue;
        const cx = sb.x < p.x - pw ? p.x - pw : sb.x > p.x + pw ? p.x + pw : sb.x;
        const cy = sb.y < p.y - ph ? p.y - ph : sb.y > p.y + ph ? p.y + ph : sb.y;
        const dx = cx - sb.x;
        const dy = cy - sb.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= sb.r * sb.r) continue;
        const ndx = sb.x - p.x;
        const ndy = sb.y - p.y;
        const nd = Math.sqrt(ndx * ndx + ndy * ndy) || 1;
        if (p.dash > 0 || p.stone > 0) {
          // rolling or stone shoves the giant snowball hard without destroying it
          sb.vx = (ndx / nd) * 0.3;
          sb.vy = (ndy / nd) * 0.3;
          if (!sb.pushed) ((sb.pushed = true), this.events.push({ k: 'bale', x: sb.x, y: sb.y }));
          continue;
        }
        if (d2 > 1e-6) {
          const d = Math.sqrt(d2);
          p.x += (dx / d) * (sb.r - d);
          p.y += (dy / d) * (sb.r - d);
        } else p.y = sb.y + (p.y < sb.y ? -1 : 1) * (ph + sb.r);
        p.dash = 0;
        bumped = true;
        if (!(p.air > 0)) {
          sb.vx += (ndx / nd) * BALE_PUSH;
          sb.vy += (ndy / nd) * BALE_PUSH;
          const sp = Math.sqrt(sb.vx * sb.vx + sb.vy * sb.vy);
          if (sp > BALE_VMAX) {
            sb.vx = (sb.vx / sp) * BALE_VMAX;
            sb.vy = (sb.vy / sp) * BALE_VMAX;
          }
          if (!sb.pushed) ((sb.pushed = true), this.events.push({ k: 'bale', x: sb.x, y: sb.y }));
        }
      }
    }
    // rules ≥ 18: the half-barrier arms of a railway crossing, while lowered (a jump clears them)
    if (this.rules >= 18 && !(p.air > 0)) {
      for (const cw of this.active.values()) {
        const z = cw.chunk.zone;
        if (!z || z.kind !== 'train') continue;
        const tr = trainAt(z, t);
        if (!tr.warn) continue;
        for (const o of crossingArms(z)) {
          const ox = pw + o.w / 2 - Math.abs(p.x - o.x);
          const oy = ph + o.h / 2 - Math.abs(p.y - o.y);
          if (ox <= 0 || oy <= 0) continue;
          if (p.dash > 0 || p.stone > 0) {
            const sk = 'arm:' + z.id + ':' + tr.k + ':' + o.side;
            if (!this.rollSmashed.has(sk)) (this.rollSmashed.add(sk), this.events.push({ k: 'rollSmash', what: 'arm', x: p.x, y: o.y }));
            continue;
          }
          if (ox < oy) p.x += p.x < o.x ? -ox : ox;
          else p.y += p.y < o.y ? -oy : oy;
          bumped = true;
        }
      }
    }
    if (!springHigh)
      for (const o of this.startSolids) {
        // the daily chalkboard (rules ≥ 9): solid, a roll goes through it like through a house
        const ox = pw + o.w / 2 - Math.abs(p.x - o.x);
        const oy = ph + o.h / 2 - Math.abs(p.y - o.y);
        if (ox <= 0 || oy <= 0) continue;
        if (p.dash > 0 && this.rules >= 7) {
          const sk = o.kind === 'board' ? 'board' : 'post' + o.id;
          if (!this.rollSmashed.has(sk)) (this.rollSmashed.add(sk), this.events.push({ k: 'rollSmash', what: o.kind, x: o.x, y: o.y }));
          continue;
        }
        if (ox < oy) p.x += p.x < o.x ? -ox : ox;
        else p.y += p.y < o.y ? -oy : oy;
        p.dash = 0;
        bumped = true;
      }
    if (this.rules >= 4) {
      for (const cw of this.active.values()) {
        const z = cw.chunk.zone;
        if (!z) continue;
        if (this.rules >= 33 && p.dash > 0 && z.market) {
          // rules ≥ 33: a roll wrecks the market chalets too (otherwise only decoration, never in the way)
          z.market.forEach((m, k) => {
            if (p.dash > 0 && Math.abs(p.x - m.x) < pw + 15 && Math.abs(p.y - m.y) < ph + 7 && !this.wrecked.has(`m:${z.id}:${k}`))
              this.#wreck(z, 'm', k, { x: m.x, y: m.y, w: 30, h: 14, color: m.color, kind: 'chalet' });
          });
        }
        if (!springHigh)
          for (const o of z.solids || []) {
            if (o.kind === 'house' && this.rules >= 33 && this.wrecked.size && this.wrecked.has(`h:${z.id}:${z.solids.indexOf(o)}`)) continue;
            if (o.round) {
              // rules ≥ 23: round solids (the Christmas tree and the statue of a roundabout, the fountain's column)
              const dx = (o.x < p.x - pw ? p.x - pw : o.x > p.x + pw ? p.x + pw : o.x) - o.x;
              const dy = (o.y < p.y - ph ? p.y - ph : o.y > p.y + ph ? p.y + ph : o.y) - o.y;
              const d2 = dx * dx + dy * dy;
              if (d2 >= o.r * o.r) continue;
              if (p.dash > 0) {
                // rules ≥ 33 (retour 41): a roll knocks the statue's snowman off its plinth (the plinth stays)
                if (this.rules >= 33 && o.kind === 'statue' && !this.wrecked.has(`s:${z.id}:${z.solids.indexOf(o)}`))
                  this.#wreck(z, 's', z.solids.indexOf(o), o);
                const sk = 's:' + o.x + ':' + o.y;
                if (!this.rollSmashed.has(sk)) (this.rollSmashed.add(sk), this.events.push({ k: 'rollSmash', what: o.kind, x: o.x, y: o.y }));
                continue;
              }
              if (d2 > 1e-6) {
                const d = Math.sqrt(d2);
                p.x += (dx / d) * (o.r - d);
                p.y += (dy / d) * (o.r - d);
              } else p.y = o.y + (p.y < o.y ? -1 : 1) * (ph + o.r);
              p.dash = 0;
              bumped = true;
              continue;
            }
            const ox = pw + o.w / 2 - Math.abs(p.x - o.x);
            const oy = ph + o.h / 2 - Math.abs(p.y - o.y);
            if (ox <= 0 || oy <= 0) continue;
            // rules ≥ 7: slalom gate posts are flexible flags (never trap a giant snowman)
            if (o.kind === 'post' && this.rules >= 7) {
              if (p.dash > 0) {
                const sk = 'p:' + o.x + ':' + o.y;
                if (!this.rollSmashed.has(sk)) {
                  this.rollSmashed.add(sk);
                  this.events.push({ k: 'rollSmash', what: 'post', x: o.x, y: o.y });
                }
              }
              continue;
            }
            if (this.rules >= 33 && p.dash > 0 && o.kind === 'house') {
              this.#wreck(z, 'h', z.solids.indexOf(o), o);
              continue;
            }
            // rules ≥ 7: rolling passes straight through trees & houses with a snow burst
            if (this.rules >= 7 && p.dash > 0) {
              const sk = 's:' + o.x + ':' + o.y;
              if (!this.rollSmashed.has(sk)) {
                this.rollSmashed.add(sk);
                this.events.push({ k: 'rollSmash', what: o.kind, x: o.x, y: o.y });
              }
              if (o.kind === 'tree' && !this.shaken.has(o.id)) {
                this.shaken.add(o.id);
                p.life = Math.min(MAX_LIFE, p.life + TREE_GIFT);
                this.events.push({ k: 'treeSnow', x: o.x, y: o.y, v: TREE_GIFT });
              }
              continue;
            }
            if (ox < oy) p.x += p.x < o.x ? -ox : ox;
            else p.y += p.y < o.y ? -oy : oy;
            p.dash = 0;
            bumped = true;
            if (o.kind === 'tree' && !this.shaken.has(o.id)) {
              // the pine shakes off a pack of snow on him
              this.shaken.add(o.id);
              p.life = Math.min(MAX_LIFE, p.life + TREE_GIFT);
              this.events.push({ k: 'treeSnow', x: o.x, y: o.y, v: TREE_GIFT });
            }
          }
        if (
          z.sled &&
          !p.sled &&
          !p.air &&
          !p.roll &&
          !this.sleds.has(z.id) &&
          Math.abs(p.x - z.sled.x) < pw + SLED.w / 2 &&
          Math.abs(p.y - z.sled.y) < ph + SLED.h / 2
        ) {
          // rules ≥ SLED.rules: he climbs on the waiting sled, off he goes
          this.sleds.add(z.id);
          p.sled = SLED.launch;
          p.svx = 0;
          p.dash = 0;
          this.loose = null;
          this.events.push({ k: 'sledOn', x: p.x, y: p.y });
        }
        for (const g of z.gates || []) {
          if (this.gates.has(g.id) || p.y > g.y || p.y < g.y - (p.sled ? 40 : 30)) continue;
          // he just went past the line of the gate: between the flags?
          if (Math.abs(p.x - g.x) < g.gap / 2) {
            this.gates.add(g.id);
            this.stats.gates++;
            p.life = Math.min(MAX_LIFE, p.life + GATE_GIFT);
            if (p.sled) p.sled = Math.min(SLED.max, p.sled + SLED.boost); // and a boost
            this.events.push({ k: 'gate', x: g.x, y: g.y, v: GATE_GIFT, boost: p.sled ? 1 : 0 });
          } else this.gates.add(g.id);
        }
        if (z.kind === 'train' && !(this.rules >= 36 && this.derailedZones?.has(z.id)) && Math.abs(p.y - (z.y0 + z.y1) / 2) < ph + (z.y1 - z.y0) / 2 - 6) {
          const tr = trainAt(z, t);
          const key = z.id * 1000 + tr.k;
          if (tr.on && !this.trainHits.has(key) && p.x + pw > tr.x0 && p.x - pw < tr.x1 && !(p.hop && p.air > 0)) {
            if (this.#crushes()) derailTrain(this, z, tr, key); // rules ≥ 31: the train derails on the stone (rules ≥ 33: on a roll too)
            else if (this.rules >= 7 && p.dash > 0) {
              const sk = 'tr:' + key;
              if (!this.rollSmashed.has(sk)) {
                this.rollSmashed.add(sk);
                this.events.push({ k: 'rollSmash', what: 'train', x: p.x, y: p.y });
              }
            } else {
              this.trainHits.add(key);
              this.stats.trains++;
              p.life -= TRAIN_DAMAGE;
              p.y = z.y1 + ph + 8; // thrown back off the rails
              p.dash = 0;
              this.lastCause = { cause: 'train', vx: z.train.dir * TRAIN_V };
              this.events.push({ k: 'train', x: p.x, y: p.y, life: p.life });
            }
          }
        }
      }
    }
    // rules ≥ 45 (Kanban #183): the rocks on the field: round and solid, he slides along them (no damage);
    // a jump clears the small stones; a roll, the stone (and the spring, flying) go through with a burst of
    // snow; from ROCK_CRUSH_LIFE he is big enough to crush them, for a little snow each
    if (this.rules >= TRACK_ROCK_RULES && !springHigh) {
      const giant = p.life >= ROCK_CRUSH_LIFE;
      for (const cw of this.active.values()) {
        const rocks = cw.chunk.rocks;
        if (!rocks) continue;
        for (const o of rocks) {
          if (Math.abs(o.y - p.y) >= o.r + ph || Math.abs(o.x - p.x) >= o.r + pw) continue;
          const dx = (o.x < p.x - pw ? p.x - pw : o.x > p.x + pw ? p.x + pw : o.x) - o.x;
          const dy = (o.y < p.y - ph ? p.y - ph : o.y > p.y + ph ? p.y + ph : o.y) - o.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= o.r * o.r) continue;
          if (p.dash > 0 || p.stone > 0 || giant) {
            const sk = 'rk:' + o.id;
            if (!this.rollSmashed.has(sk)) {
              this.rollSmashed.add(sk);
              if (giant && !(p.dash > 0 || p.stone > 0)) p.life -= ROCK_CRUSH_COST;
              this.events.push({ k: 'rollSmash', what: 'rock', x: o.x, y: o.y });
            }
            continue;
          }
          if (p.air > 0 && o.r <= ROCK_HOP_R) continue;
          if (d2 > 1e-6) {
            const d = Math.sqrt(d2);
            p.x += (dx / d) * (o.r - d);
            p.y += (dy / d) * (o.r - d);
          } else if (Math.abs(p.x - o.x) * ph > Math.abs(p.y - o.y) * pw) p.x = o.x + (p.x < o.x ? -1 : 1) * (pw + o.r);
          else p.y = o.y + (p.y < o.y ? -1 : 1) * (ph + o.r);
          bumped = true;
        }
      }
    }
    // rules ≥ 36 (B15): overturned wagons from derailed trains are solid (jumpable, breakable by roll/stone)
    if (this.rules >= 36 && this.trainWrecks?.length) {
      for (const w of this.trainWrecks) {
        if (w.broken || p.air > 0) continue;
        const ox = pw + w.hw - Math.abs(p.x - w.x);
        const oy = ph + w.hh - Math.abs(p.y - w.y);
        if (ox <= 0 || oy <= 0) continue;
        if (this.#crushes()) {
          w.broken = true;
          this.stats.breaks++;
          this.events.push({ k: 'break', x: w.x, y: w.y, what: 'wagon' });
        } else {
          if (ox < oy) p.x += p.x < w.x ? -ox : ox;
          else p.y += p.y < w.y ? -oy : oy;
          const ew = this.rules >= EDGE_RULES ? edgeHalf(p.w, this.rules) : pw;
          p.x = Math.max(ew, Math.min(W - ew, p.x));
        }
      }
    }
    // rules ≥ 36 (B16): following cars push wrecked cars along their lane
    if (this.rules >= 36) stepWrecks(this, TICK_MS, pw, ph, this.#crushes());
    // rules ≥ 23: a car waiting at its line (stop, red light, give way) is solid but does not hurt
    for (const c of this.cars) {
      if (!c.cross || c.moving || (p.hop && p.air > 0)) continue;
      const hl = this.rules >= 11 && p.air > 0 ? CAR_ROOF_HW : CAR_HW;
      const [ox, oy, lu, lv] = carOverlap(c, p.x, p.y, pw, ph, hl, CAR_HH);
      if (ox <= 0 || oy <= 0) continue;
      if (this.#crushes()) {
        wreckCar(this, c, (p.x + c.x) / 2, (p.y + c.y) / 2); // rules ≥ 31 (rules ≥ 33: a roll too)
        continue;
      }
      if (this.rules >= 7 && p.dash > 0) {
        const sk = 'c:' + c.key;
        if (!this.rollSmashed.has(sk))
          (this.rollSmashed.add(sk), this.events.push({ k: 'rollSmash', what: 'car', x: (p.x + c.x) / 2, y: (p.y + c.y) / 2, vx: 0 }));
        continue;
      }
      const u = ox < oy ? lu + (lu < 0 ? -ox : ox) : lu;
      const v = ox < oy ? lv : lv + (lv < 0 ? -oy : oy);
      p.x = c.x + u * c.ca - v * c.sa;
      p.y = c.y + u * c.sa + v * c.ca;
      bumped = true;
    }
    if (this.rules >= 5) this.#hazards(pw, ph);
    if (bumped && !p.bump) this.events.push({ k: 'bump', x: p.x, y: p.y });
    if (bumped && p.sled) this.#sledOff('bump'); // the sled stops against it
    p.bump = bumped ? 1 : 0;
    // pickups
    for (const cw of this.active.values()) {
      for (const it of cw.chunk.pickups) {
        if (this.taken.has(it.id)) continue;
        const rad = PICKUP_R[it.kind] + (it.kind === 'flake' && p.aimant > 0 ? flakeReach(p) : 0);
        if (Math.abs(p.x - it.x) >= pw + rad || Math.abs(p.y - it.y) >= ph + rad) continue;
        this.taken.add(it.id);
        if (it.kind === 'flake') this.stats.flakes++;
        else if (it.kind === 'gold') this.stats.gold++;
        else if (it.kind === 'mound') {
          p.life = Math.min(MAX_LIFE, p.life + MOUND_GIFT);
          this.stats.mounds++;
          this.snowMark = p.maxProgress;
        } else {
          this.stats.powers++;
          if (it.kind === 'scarf') p.scarf = powerTicks('scarf', this.rules);
          else if (it.kind === 'magnet') p.magnet = MAGNET_TICKS;
          else if (it.kind === 'cocoa') {
            p.cocoa = COCOA_TICKS;
            p.life -= COCOA_COST;
          }
        }
        this.events.push({ k: 'pick', kind: it.kind, x: it.x, y: it.y, id: it.id, v: it.kind === 'mound' ? MOUND_GIFT : 0 });
      }
    }
    // cars (each car hits once; in rules ≥ 7 rolling passes straight through invulnerably)
    for (const c of this.cars) {
      if (this.hitCars.has(c.key) || (p.hop && p.air > 0)) continue; // rules ≥ 31: a spring jump flies over cars
      const hw = this.rules >= 11 && p.air > 0 ? CAR_ROOF_HW : CAR_HW;
      if (c.cross) {
        // rules ≥ 23: a car of a road crossing, any heading (its hit box turned with it)
        if (c.moving && carHit(c, p.x, p.y, pw, ph, hw)) this.#crossCarHit(c, t);
        continue;
      }
      if (Math.abs(p.x - c.x) < pw + hw && Math.abs(p.y - c.y) < ph + CAR_HH) {
        const ix = (Math.max(p.x - pw, c.x - hw) + Math.min(p.x + pw, c.x + hw)) / 2;
        const iy = (Math.max(p.y - ph, c.y - CAR_HH) + Math.min(p.y + ph, c.y + CAR_HH)) / 2;
        if (this.#crushes()) {
          wreckCar(this, c, ix, iy); // rules ≥ 31: the car breaks on the stone (rules ≥ 33: on a roll too)
          continue;
        }
        if (this.rules >= 7 && p.dash > 0) {
          const sk = 'c:' + c.key;
          if (!this.rollSmashed.has(sk)) {
            this.rollSmashed.add(sk);
            this.events.push({ k: 'rollSmash', what: 'car', x: ix, y: iy, vx: c.vx });
          }
          continue;
        }
        this.hitCars.add(c.key);
        p.life -= this.#carDamage();
        this.stats.cars++;
        p.x += (8000 / p.w) * c.vx;
        this.lastCause = { cause: 'car', vx: c.vx };
        this.events.push({ k: 'car', x: ix, y: iy, vx: c.vx, life: p.life });
        if (p.life > 0) {
          const scale = 0.2 + p.life / 2000;
          const n = ~~(5 / scale);
          const off = this.prng() * TWO_PI;
          const front = 4 + p.w / 2;
          for (let j = 0; j < n; j++) {
            const a = off + (j * TWO_PI) / n;
            const ca = dcos(a);
            const sa = dsin(a);
            this.own.push({
              id: 'own' + this.nextId++,
              kind: 0,
              x: ix + front * ca,
              y: iy + front * sa,
              vx: 0.1 * ca,
              vy: 0.1 * sa,
              scale,
              target: scale,
              born: t,
              die: t + BALL_LIFE,
              spin: this.prng(),
            });
          }
        }
        this.#resize();
      }
    }
    // shots
    const eat = (b) => {
      if (p.air > 0) return false; // jumping: the shots pass under him
      if (this.rules >= RULES_43 && b.kind === 1) {
        // rules ≥ 43 (Kanban #148): match fireball hitbox to its visual core (1.4 × 9.6 × scale,
        // avoiding near-zero radius right after spawn) and use swept relative-segment collision
        // so fast fireballs never tunnel past the snowman
        const h = 13.44 * Math.max(b.scale, b.target * 0.7);
        const rx = p.w * 0.3 + h;
        const ry = p.h * 0.34 + h;
        const bdt = Math.min(TICK_MS, Math.max(0, t - b.born));
        const bx0 = b.x - b.vx * bdt;
        const by0 = b.y - b.vy * bdt;
        if (!segHitsBox(bx0 - px0, by0 - py0, b.x - p.x, b.y - p.y, rx, ry)) return false;
      } else {
        const h = ballHalf(b);
        if (!(Math.abs(p.x - b.x) < pw + h && Math.abs(p.y - b.y) < ph + h)) return false;
      }
      const bw = (b.kind === 0 ? 64 : 32) * b.scale;
      const knock = 4 + (100 * bw) / p.w;
      let v;
      if (b.kind === 0) {
        v = 20 * b.scale;
        p.life = Math.min(p.life + v, MAX_LIFE);
        this.stats.snow++;
        if (p.magnet > 0 || (this.rules >= RULES_43 && p.aimant > 0)) this.stats.magnetSnow++;
        this.snowMark = p.maxProgress;
      } else {
        if (p.dash > 0) {
          if (this.rules >= 7) {
            this.events.push({ k: 'rollSmash', what: 'fire', x: b.x, y: b.y });
            return true;
          }
          return false; // rolling through the fire: it does not catch
        }
        if (p.scarf > 0 || p.stone > 0) {
          // the magic scarf (rules ≥ 31: and the stone): the fireball bounces off (and is gone)
          this.stats.deflected++;
          this.events.push({ k: 'deflect', x: b.x, y: b.y, vx: -b.vx, vy: -b.vy, s: b.scale });
          return true;
        }
        v = -30 * b.target * (this.rules >= 6 ? FIRE_MULT : 1);
        if (this.rules >= 6) p.burn = BURN_TICKS;
        p.life += v;
        this.lastCause = { cause: 'fire', vx: 0 };
        this.stats.fire++;
      }
      if (!(p.stone > 0)) ((p.x += knock * b.vx), (p.y += knock * b.vy)); // rules ≥ 31: a stone does not budge
      this.events.push({ k: b.kind === 0 ? 'snow' : 'fire', x: b.x, y: b.y, v, s: b.scale });
      return true;
    };
    this.own = this.own.filter((b) => !eat(b));
    for (const cw of this.active.values()) cw.balls = cw.balls.filter((b) => !eat(b));
    this.#resize();
  }

  /** What the stone breaks (rules ≥ 31: cars, trains), a roll breaks too in rules ≥ 33 (the dash, the
   *  endless roll of the merchant: rollMove keeps p.dash on), and he goes through unhurt. */
  #crushes() {
    return this.p.stone > 0 || (this.rules >= 33 && this.p.dash > 0 && Boolean(this.shops));
  }

  /** Rules ≥ 43 (Kanban #148): car hit deals >= 55% of pre-hit life (memorised across hits) so 2 hits = KO at any size;
   *  rules ≥ 48: and at least CAR_DAMAGE_MIN (one hit kills most snowmen). */
  #carDamage() {
    if (this.rules < RULES_43) return CAR_DAMAGE;
    const p = this.p;
    const ref = Math.max(p.life, p.carHitRef || 0);
    p.carHitRef = ref;
    const d = Math.ceil(ref * CAR_DAMAGE_FRAC);
    return this.rules >= CAR_KILL_RULES ? Math.max(d, CAR_DAMAGE_MIN) : d;
  }

  /** Hit by a moving car of a road crossing (rules ≥ 23): like a car of a road, thrown along its way. */
  #crossCarHit(c, t) {
    const p = this.p;
    const ix = (p.x + c.x) / 2;
    const iy = (p.y + c.y) / 2;
    const vx = c.v * c.ca;
    const vy = c.v * c.sa;
    if (this.#crushes()) return wreckCar(this, c, ix, iy); // rules ≥ 31 (rules ≥ 33: a roll too)
    if (this.rules >= 7 && p.dash > 0) {
      const sk = 'c:' + c.key;
      if (!this.rollSmashed.has(sk)) (this.rollSmashed.add(sk), this.events.push({ k: 'rollSmash', what: 'car', x: ix, y: iy, vx }));
      return;
    }
    this.hitCars.add(c.key);
    p.life -= this.#carDamage();
    this.stats.cars++;
    p.x += (8000 / p.w) * vx;
    p.y += (8000 / p.w) * vy;
    this.lastCause = { cause: 'car', vx, vy };
    this.events.push({ k: 'car', x: ix, y: iy, vx, vy, life: p.life });
    if (p.life > 0) {
      const scale = 0.2 + p.life / 2000;
      const n = ~~(5 / scale);
      const off = this.prng() * TWO_PI;
      const front = 4 + p.w / 2;
      for (let j = 0; j < n; j++) {
        const a = off + (j * TWO_PI) / n;
        const ca = dcos(a);
        const sa = dsin(a);
        this.own.push({
          id: 'own' + this.nextId++,
          kind: 0,
          x: ix + front * ca,
          y: iy + front * sa,
          vx: 0.1 * ca,
          vy: 0.1 * sa,
          scale,
          target: scale,
          born: t,
          die: t + BALL_LIFE,
          spin: this.prng(),
        });
      }
    }
    this.#resize();
  }

  #roadsCrossed() {
    const p = this.p;
    const bottom = p.y + p.h * 0.3;
    for (const cw of this.active.values()) {
      if (cw.chunk.i < 0) continue; // the practice village's road does not count
      for (const r of cw.chunk.roads) {
        if (bottom < r.y && !this.crossed.has(r.id)) {
          this.crossed.add(r.id);
          this.stats.roads++;
          this.events.push({ k: 'road' });
        }
      }
      // rules ≥ 23: a road crossing counts as one road, once past its middle
      const z = cw.chunk.zone;
      if (z?.kind === 'carrefour' && bottom < z.cy - 60 && !this.crossed.has(z.id)) {
        this.crossed.add(z.id);
        this.stats.roads++;
        this.events.push({ k: 'road' });
      }
    }
  }
}

/** The pure world at world tick w for the given chunks (renderer, tests): { cars, balls }. */
export function worldAt(seed, chunkIndexes, w, cache = new Map(), rules = RULES) {
  const fake = { rules, chunk: (i) => cache.get(i) || (cache.set(i, generateChunk(seed, i, rules)), cache.get(i)) };
  const cars = [];
  const balls = [];
  for (const i of chunkIndexes) {
    const c = fake.chunk(i);
    carsAt(c, w * TICK_MS, cars);
    balls.push(...new ChunkWorld(fake, c, w).balls);
  }
  return { cars, balls };
}

// ── inputs encoding (run-length) ───────────────────────────────────────────
/** [d0, n0, d1, n1, …] → flat Uint8 list of inputs appended to out. */
export function decodeRle(rle, out = [], max = MAX_TICKS, maxLen = max * 2) {
  if (!Array.isArray(rle) || max <= 0) return out;
  const end = Math.min(rle.length, maxLen);
  for (let i = 0; i + 1 < end && out.length < max; i += 2) {
    const d = rle[i] | 0;
    let n = rle[i + 1] | 0;
    if (d < 0 || d >> ACT_SHIFT > ACT_MAX || (d & 255 & ~(DASH | JUMP)) > DIRS + 1 || n <= 0) continue; // bits 8..10: rules ≥ 31 actions
    while (n-- > 0 && out.length < max) out.push(d);
  }
  return out;
}
export function encodeRle(list, from = 0, to = list.length) {
  const out = [];
  for (let i = from; i < to; i++) {
    const d = list[i];
    if (out.length && out[out.length - 2] === d) out[out.length - 1]++;
    else out.push(d, 1);
  }
  return out;
}

// ── day / village names ────────────────────────────────────────────────────
// Village names (only shown, never used by the simulation): an order-2 letter chain learnt from real
// mountain villages of the Alps, the Jura, the Vosges and the Pyrenees invents names that sound real but
// don't exist (« Vautrolin », « Chamoussy »), sometimes with a « Saint- » or « Val- » and a wintry tail.
const REAL_VILLAGES =
  'chamonix morzine avoriaz courchevel méribel tignes megève flaine samoëns valloire valmorel peisey chamrousse autrans villard corrençon gresse méaudre abondance châtel morillon sixt passy combloux cordon arêches beaufort hauteluce bessans bonneval lanslebourg termignon pralognan champagny montchavin vallandry montvalezan villaroger bozel brides valfréjus aussois orelle albiez montrond jarrier toussuire corbier allemont vaujany auris venosc mizoën clavans chantemerle monêtier névache vallouise pelvoux ceillac molines abriès aiguilles arvieux orcières ancelle chaillol barcelonnette allos seyne valberg auron isola limone gavarnie barèges luchon peyragudes cauterets formiguères bolquère mijanès mouthe métabief jougne bellefontaine lamoura prémanon lajoux bellecombe gérardmer bussang ventron xonrupt markstein murol lioran chastreix picherande chalmazel champoussin grimentz zinal evolène arolla nendaz verbier champéry morgins leysin saanen zermatt ernen vercorin thyon anzère ovronnaz chandolin vissoie'.split(
    ' ',
  );
let villageChain = null;
const VILLAGE_TAILS = [
  '-les-Neiges',
  '-sur-Glace',
  '-le-Haut',
  '-en-Neige',
  '-les-Sapins',
  '-la-Gelée',
  '-des-Marmottes',
  '-d’en-Haut',
  '-les-Luges',
  '-sous-Bise',
  '-la-Poudreuse',
  '-les-Grands-Froids',
  '-du-Col',
  '-les-Moufles',
  '-le-Givré',
];
function villageWord(r) {
  if (!villageChain) {
    villageChain = new Map();
    for (const w of REAL_VILLAGES) {
      const t = '^^' + w + '$';
      for (let i = 2; i < t.length; i++) {
        const k = t.slice(i - 2, i);
        if (!villageChain.has(k)) villageChain.set(k, []);
        villageChain.get(k).push(t[i]);
      }
    }
  }
  const real = new Set(REAL_VILLAGES);
  for (let tries = 0; tries < 80; tries++) {
    let k = '^^';
    let w = '';
    while (w.length < 14) {
      const next = villageChain.get(k);
      const c = next[Math.floor(r() * next.length)];
      if (c === '$') break;
      w += c;
      k = k[1] + c;
    }
    if (w.length < 5 || w.length > 11 || real.has(w)) continue;
    if (/[^aeiouyéèêëàâîïôûü]{4}/.test(w) || /(.)\1\1/.test(w) || /x[^aeiouyé]/.test(w)) continue;
    return w[0].toUpperCase() + w.slice(1);
  }
  return 'Flocon';
}
export function villageName(seed) {
  const r = rng('village:' + seed);
  let n = villageWord(r);
  const x = r();
  if (x < 0.12) n = 'Saint-' + n;
  else if (x < 0.2) n = /^[AEIOUYÉÈÊÂÎ]/.test(n) ? 'L’' + n : 'Le ' + n;
  else if (x < 0.26) n = 'Val-' + n;
  if (r() < 0.38) {
    const tail = VILLAGE_TAILS[Math.floor(r() * VILLAGE_TAILS.length)];
    if ((n + tail).length <= 24) n += tail;
  }
  return n;
}
/** Altitude of the village (for the sign): 900 to 2 300 m, by 10 m. */
export function villageAltitude(seed) {
  const r = rng('altitude:' + seed);
  return 900 + Math.floor(r() * 141) * 10;
}
export const dailySeed = (day) => 'jour:' + day;
/** World tick 0 of the daily village (server ms): 02:00 UTC the day before, so ticks stay positive all day. */
export const dayEpoch = (day) => Date.parse(day + 'T00:00:00Z') - 22 * 3600_000;
