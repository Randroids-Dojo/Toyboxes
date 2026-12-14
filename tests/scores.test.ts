import { beforeEach, describe, expect, it } from 'vitest';
import adminApi from '../api/admin.js';
import roomApi from '../api/room.js';
import scoresApi from '../api/scores.js';
import { browserKey } from '../server/crypto.js';
import { MemoryStore, setStore } from '../server/store.js';
import { minLapMs, trackFromSketch, trackProblem } from '../src/shared/track';

async function call(handler: any, c: { method?: string; query?: Record<string, string>; body?: unknown; headers?: Record<string, string> } = {}) {
  const out: any = { status: 200, body: undefined, headers: {} };
  const res: any = {
    status: (code: number) => ((out.status = code), res),
    json: (b: unknown) => ((out.body = b), res),
    setHeader: (k: string, v: string) => (out.headers[k.toLowerCase()] = v),
    end: () => res,
  };
  await handler({ method: c.method ?? 'GET', query: c.query ?? {}, body: c.body, headers: { 'x-forwarded-for': '10.1.1.1', ...(c.headers ?? {}) } }, res);
  return out;
}

/** A hand-drawn-ish oval, as the sketchbook would store it. */
function ovalSketch() {
  const p: number[] = [];
  for (let i = 0; i <= 120; i++) {
    const a = (i / 120) * Math.PI * 2.05;
    p.push(Math.round(500 + Math.cos(a) * 320), Math.round(500 + Math.sin(a) * 220));
  }
  return [{ c: 0, w: 1, p }];
}

const track = trackFromSketch(ovalSketch())!;
let roomId = '';
let store: MemoryStore;
let adminCookie = '';
const alice = 'browser-alice-0000000000';
const bob = 'browser-bob-000000000000';

beforeEach(async () => {
  store = new MemoryStore();
  setStore(store);
  const claim = await call(roomApi, { method: 'POST', body: { action: 'claim', slot: 0, name: 'Randroid', pin: '1234', pinConfirm: '1234', browserId: 'owner-browser-00000000' } });
  roomId = claim.body.room.id;
  const H = { 'x-toyboxes-admin': '1' };
  const login = await call(adminApi, { method: 'POST', body: { action: 'login', password: 'toyboxes-dev' }, headers: H });
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  adminCookie = cookie;
  const content = {
    rev: 0,
    areas: [
      { id: 'kart', name: 'Kart track', theme: { wall: 0, floor: 0, trim: 0 }, props: [], published: true, experience: { kind: 'kart', track, laps: 3 }, pages: [] },
      // Room 1 keeps the area of the casino taken out of the town on 2026-12-14.
      { id: 'casino', name: 'Casino', theme: { wall: 0, floor: 0, trim: 0 }, props: [], published: true, experience: { kind: 'casino' } },
    ],
    exhibits: [],
  };
  const saved = await call(adminApi, { method: 'POST', body: { action: 'saveContent', roomId, content }, headers: { ...H, cookie } });
  expect(saved.status).toBe(200);
});

describe('tracks', () => {
  it('a drawn loop becomes a raceable track', () => {
    expect(track.length / 2).toBeGreaterThan(50);
    expect(trackProblem(track)).toBeNull();
  });

  it('a figure eight is refused', () => {
    const p: number[] = [];
    for (let i = 0; i <= 160; i++) {
      const a = (i / 160) * Math.PI * 2;
      p.push(Math.round(500 + Math.sin(a) * 350), Math.round(500 + Math.sin(a * 2) * 200));
    }
    const t = trackFromSketch([{ c: 0, w: 1, p }]);
    expect(t && trackProblem(t)).toBeTruthy();
  });
});

describe('laps', () => {
  it('keeps each player best lap and shows a board by name', async () => {
    const fast = minLapMs(track) + 4000;
    const lap = (browserId: string, name: string, ms: number) => call(scoresApi, { method: 'POST', body: { action: 'lap', roomId, areaId: 'kart', browserId, name, ms } });
    expect((await lap(alice, 'Alice', fast + 2000)).body).toMatchObject({ improved: true });
    expect((await lap(alice, 'Alice', fast + 5000)).body).toMatchObject({ improved: false, best: fast + 2000 });
    expect((await lap(bob, 'Bob', fast)).body).toMatchObject({ improved: true });
    const b = await call(scoresApi, { query: { roomId, areaId: 'kart' }, headers: { 'x-browser-id': alice } });
    expect(b.body.board.map((r: any) => [r.name, r.value, r.you])).toEqual([
      ['Bob', fast, false],
      ['Alice', fast + 2000, true],
    ]);
    expect(b.body.best).toBe(fast + 2000);
  });

  it('refuses impossible laps and closed tracks', async () => {
    const tooFast = await call(scoresApi, { method: 'POST', body: { action: 'lap', roomId, areaId: 'kart', browserId: alice, name: 'Alice', ms: minLapMs(track) - 1 } });
    expect(tooFast.status).toBe(400);
    const wrongKind = await call(scoresApi, { method: 'POST', body: { action: 'lap', roomId, areaId: 'casino', browserId: alice, name: 'Alice', ms: 60000 } });
    expect(wrongKind.status).toBe(404);
  });

  it('renaming moves the name on every board', async () => {
    await call(scoresApi, { method: 'POST', body: { action: 'lap', roomId, areaId: 'kart', browserId: alice, name: 'Alice', ms: 60000 } });
    await call(scoresApi, { method: 'POST', body: { action: 'name', browserId: alice, name: 'Ally' } });
    const b = await call(scoresApi, { query: { roomId, areaId: 'kart' } });
    expect(b.body.board[0].name).toBe('Ally');
  });
});

describe('the removed casino', () => {
  const H = () => ({ 'x-toyboxes-admin': '1', cookie: adminCookie });

  it('stays saved in the room but visitors never see it', async () => {
    const room = await call(roomApi, { query: { id: roomId } });
    expect(room.body.room.content.areas.map((a: { id: string }) => a.id)).toEqual(['kart']);
    const detail = await call(adminApi, { query: { view: 'room', id: roomId }, headers: H() });
    expect(detail.body.content.areas.map((a: { id: string }) => a.id)).toEqual(['kart', 'casino']);
  });

  it('has no board and refuses its old actions', async () => {
    expect((await call(scoresApi, { query: { roomId, areaId: 'casino' } })).status).toBe(404);
    for (const body of [
      { action: 'spin', roomId, areaId: 'casino', browserId: alice, name: 'Alice', bet: 10 },
      { action: 'refill', roomId, areaId: 'casino', browserId: alice, name: 'Alice' },
      { action: 'roulette', roomId, areaId: 'casino', browserId: alice, name: 'Alice', bet: 10, pick: { type: 'red' } },
      { action: 'blackjack', roomId, areaId: 'casino', browserId: alice, name: 'Alice', move: 'deal', bet: 10 },
    ]) {
      expect((await call(scoresApi, { method: 'POST', body })).status).toBe(400);
    }
  });

  it('clearing its scores leaves the saved credits in storage', async () => {
    const key = `casino:${roomId}:casino:${browserKey(alice)}`;
    await store.set(key, { rev: 3, balance: 1234 });
    const r = await call(adminApi, { method: 'POST', body: { action: 'clearScores', roomId, areaId: 'casino' }, headers: H() });
    expect(r.status).toBe(200);
    expect(await store.get(key)).toEqual({ rev: 3, balance: 1234 });
  });

  it('still refuses a world nobody has heard of', async () => {
    const content = {
      rev: 1,
      areas: [{ id: 'odd', name: 'Odd', theme: { wall: 0, floor: 0, trim: 0 }, props: [], published: true, experience: { kind: 'bowling' } }],
      exhibits: [],
    };
    expect((await call(adminApi, { method: 'POST', body: { action: 'saveContent', roomId, content }, headers: H() })).status).toBe(400);
  });
});

describe('black hole galaxy', () => {
  beforeEach(async () => {
    // The galaxy on its own, in place of the kart track and the casino area.
    const content = {
      rev: 1,
      areas: [{ id: 'galaxy', name: 'Black hole galaxy', theme: { wall: 0, floor: 0, trim: 0 }, props: [], published: true, experience: { kind: 'galaxy' } }],
      exhibits: [],
    };
    const r = await call(adminApi, { method: 'POST', body: { action: 'saveContent', roomId, content }, headers: { 'x-toyboxes-admin': '1', cookie: adminCookie } });
    expect(r.status).toBe(200);
  });

  const frenzy = (browserId: string, name: string, score: number) => call(scoresApi, { method: 'POST', body: { action: 'frenzy', roomId, areaId: 'galaxy', browserId, name, score } });

  it('keeps each player best frenzy and ranks the board', async () => {
    expect((await frenzy(alice, 'Alice', 12)).body).toMatchObject({ improved: true, best: 12 });
    expect((await frenzy(alice, 'Alice', 7)).body).toMatchObject({ improved: false, best: 12 });
    await frenzy(bob, 'Bob', 20);
    const b = await call(scoresApi, { query: { roomId, areaId: 'galaxy' }, headers: { 'x-browser-id': alice } });
    expect(b.body.kind).toBe('galaxy');
    expect(b.body.board.map((r: any) => [r.name, r.value])).toEqual([
      ['Bob', 20],
      ['Alice', 12],
    ]);
    expect(b.body.best).toBe(12);
  });

  it('refuses impossible scores and the wrong kind of area', async () => {
    expect((await frenzy(alice, 'Alice', 999)).status).toBe(400);
    expect((await frenzy(alice, 'Alice', -1)).status).toBe(400);
    const gone = await call(scoresApi, { method: 'POST', body: { action: 'frenzy', roomId, areaId: 'kart', browserId: alice, name: 'Alice', score: 3 } });
    expect(gone.status).toBe(404);
  });
});
