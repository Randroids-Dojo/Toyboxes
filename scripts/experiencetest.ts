// Room 1 as it is saved: the kart track built from its first sketchbook page,
// and the casino area built from its second. The casino (The Golden Paddle)
// was taken out of the town on 2026-12-14, but the room keeps that area in
// storage, so this checks it stays hidden: the room saves, shows only the
// kart door, the old casino API is gone, and a spot saved inside the casino
// (an arcade trip or an update refresh) lands safely in the room. Then it
// visits the kart track (scripts/karttest.ts plays it in full).
//
//   npx tsx scripts/experiencetest.ts [outDir] [url]
//   PHONE=1 npx tsx scripts/experiencetest.ts   (touch controls at 390x844)
//
// The track is the Toybox Grand Prix circuit, as published for room 1.

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { requireLocalPlaytest } from './autobuild/safety';
import { grandPrixTrack } from '../src/shared/circuits';
import { ROOM } from '../src/shared/model';

const out = process.argv[2] ?? '/tmp/toyboxes-exp';
const base = process.argv[3] ?? 'http://localhost:5207/';
requireLocalPlaytest(base);
mkdirSync(out, { recursive: true });
const pages = JSON.parse(readFileSync(new URL('../tests/fixtures/randroid-pages.json', import.meta.url), 'utf8')).pages as { text: string; sketch: { c: number; w: number; p: number[] }[] }[];

async function api(path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(new URL(path, base), { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, headers: r.headers, json: (await r.json()) as Record<string, any> };
}

// A room with the two real pages.
const world = await api('/api/world');
const free = (world.json.slots as { slot: number; roomId: string | null }[]).find((s) => !s.roomId)!;
const claim = await api('/api/room', { action: 'claim', slot: free.slot, name: 'Randroid', pin: '4321', pinConfirm: '4321', browserId: `exp-owner-${Date.now()}-abc` });
const roomId = claim.json.room.id as string;
const pageIds: string[] = [];
for (const p of pages) {
  const r = await api('/api/pages', { roomId, text: p.text, sketch: p.sketch }, { 'x-room-token': claim.json.token });
  pageIds.push(r.json.page.id);
}
// Publish the kart circuit for page 1 and keep room 1's saved casino area for page 2.
const H = { 'x-toyboxes-admin': '1' };
const login = await fetch(new URL('/api/admin', base), { method: 'POST', headers: { 'content-type': 'application/json', ...H }, body: JSON.stringify({ action: 'login', password: process.env.ADMIN_PASSWORD ?? 'toyboxes-dev' }) });
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const track = grandPrixTrack();
const content = {
  rev: 0,
  areas: [
    { id: 'kart', name: 'Kart track', theme: { wall: 0, floor: 0, trim: 0 }, props: [], published: true, experience: { kind: 'kart', track, laps: 3 }, pages: [pageIds[0]] },
    { id: 'casino', name: 'Casino', theme: { wall: 0, floor: 0, trim: 5 }, props: [], published: true, experience: { kind: 'casino' }, pages: [pageIds[1]] },
  ],
  exhibits: [],
};
const saved = await api('/api/admin', { action: 'saveContent', roomId, content }, { ...H, cookie });
if (saved.status !== 200) throw new Error(`A room that still has the casino area should save: ${JSON.stringify(saved.json)}`);
// Visitors never get the casino area, its boards or its API.
const visible = await api(`/api/room?id=${roomId}`);
const areaIds = (visible.json.room.content.areas as { id: string }[]).map((a) => a.id);
if (areaIds.join() !== 'kart') throw new Error(`Only the kart track should show, not ${areaIds.join()}`);
const board = await api(`/api/scores?roomId=${roomId}&areaId=casino`);
if (board.status !== 404) throw new Error(`The casino board answered ${board.status}`);
const casinoApi = await fetch(new URL('/api/casino', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'refill', roomId, areaId: 'casino' }) });
if (casinoApi.status !== 404) throw new Error(`The casino API answered ${casinoApi.status}`);
const spin = await api('/api/scores', { action: 'spin', roomId, areaId: 'casino', browserId: 'exp-player-browser-000001', name: 'Racer', bet: 10 });
if (spin.status !== 400) throw new Error(`The old spin action answered ${spin.status}`);

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const phone = process.env.PHONE === '1';
const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(() => localStorage.setItem('toyboxes.identity', JSON.stringify({ browserId: 'exp-player-browser-000001', name: 'Racer' })));
const page = await ctx.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
let shot = 0;
/** Interact and kick with the on-screen buttons on a phone, keys elsewhere. */
const act = (what: 'interact' | 'kick') => (phone ? page.locator(what === 'interact' ? '.tbtn-action' : '.tbtn-kick').tap() : page.keyboard.press(what === 'interact' ? 'KeyE' : 'KeyF'));
const snap = async (n: string) => {
  shot++;
  await page.screenshot({ path: join(out, `${String(shot).padStart(2, '0')}-${n}.png`) });
  console.log('shot', n);
};
type G = { toyboxes: { debug: Record<string, (...a: any[]) => any> } };
const dbg = <T>(fn: string, ...args: unknown[]) => page.evaluate(([f, a]) => (window as unknown as G).toyboxes.debug[f as string](...(a as unknown[])), [fn, args] as const) as Promise<T>;
const state = () => dbg<Record<string, any>>('state');
async function until(check: (s: Record<string, any>) => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check(await state())) return;
    await page.waitForTimeout(150);
  }
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(await state())}`);
}

await page.goto(new URL(`/?room=${roomId}`, base).toString());
await page.waitForSelector('body.ready');
await until((s) => s.space === 'room', 'the room');
await page.waitForTimeout(800);
await snap('room-with-the-kart-door');
const doors = (await dbg<{ areaDoors: { name: string }[] }>('spots')).areaDoors.map((d) => d.name);
if (doors.join() !== 'Kart track') throw new Error(`The room should have only the kart door, not ${doors.join()}`);

// ---- Kart track: just a visit here; scripts/karttest.ts plays the Toybox Grand Prix in full.
const spots = await dbg<{ areaDoors: { x: number; z: number; name: string }[] }>('spots');
const kartDoor = spots.areaDoors.find((d) => d.name === 'Kart track')!;
await dbg('teleport', kartDoor.x, kartDoor.z + 0.3, Math.PI);
await page.waitForTimeout(300);
await act('interact');
await until((s) => s.space === 'area', 'the kart track');
await page.waitForTimeout(1500);
const kartInfo = await dbg<{ circuit: string; circuits: string[] }>('experience');
if (kartInfo.circuit !== 'blocktown' || kartInfo.circuits.length !== 4) throw new Error(`Room 1's track should open on Block Town with four circuits: ${JSON.stringify(kartInfo)}`);
await snap('track-arrival');
// Close the first-visit card, then back to the room through the menu.
if (phone) await page.locator('.modal.in .btn.primary').tap();
else await page.keyboard.press('Enter');
await page.waitForTimeout(400);
if (phone) await page.locator('.tbtn-menu').tap();
else await page.keyboard.press('Escape');
await page.waitForTimeout(300);
if (phone) await page.getByRole('button', { name: /Back to Randroid/ }).tap();
else await page.getByRole('button', { name: /Back to Randroid/ }).click();
await until((s) => s.space === 'room', 'back in the room');

// ---- A spot saved inside the casino lands at the room's door instead.
await page.evaluate((roomId) => localStorage.setItem('toyboxes.return', JSON.stringify({ space: 'area', roomId, areaId: 'casino', x: 9, z: -24, yaw: 0, at: Date.now() })), roomId);
await page.goto(new URL('/', base).toString());
await page.waitForSelector('body.ready');
await until((s) => s.space === 'room' && s.room === roomId, 'the room from a spot saved in the casino');
await page.waitForTimeout(800);
const landed = await state();
if (Math.abs(landed.x) > ROOM.halfW || Math.abs(landed.z) > ROOM.halfD) throw new Error(`Landed outside the room at ${landed.x.toFixed(1)}, ${landed.z.toFixed(1)}`);
await snap('back-from-the-casino-spot');

if (errors.length) {
  console.log('ERRORS', errors);
  process.exitCode = 1;
}
console.log('done', out, 'room', roomId);
await browser.close();
